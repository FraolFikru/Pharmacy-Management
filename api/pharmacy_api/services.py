"""Service layer: the only place that changes business state.

Routes (HTTP) and the offline sync replayer both call these functions, so a
sale rung up online and a sale replayed from an offline outbox go through the
exact same code path.

Cross-module side effects are wired with a tiny in-process hook bus
(`on` / `emit`). Hooks run inside the caller's transaction, so a sale, its
batch deductions, low-stock alerts and push-flag clean-up commit or roll back
together. Event map:

    sale.completed   -> low-stock alerts, clear push on emptied batches,
                        stock-shortfall alert
    sale.voided      -> (stock already restored) resolve stale alerts
    stock.received   -> resolve low-stock alerts that are now covered
    payroll.paid     -> expense rows (gross salary + employer pension)
"""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Callable

from . import money
from .auth import Forbidden, can, require
from .db import SHOP_TZ, Conn, is_unique_violation


class ServiceError(Exception):
    """A business-rule violation the user can fix (HTTP 400/409)."""

    status = 400

    def __init__(self, code: str, message: str, status: int = 400, **extra: Any):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.extra = extra


# ---------------------------------------------------------------------------
# Hook bus
# ---------------------------------------------------------------------------
_HOOKS: dict[str, list[Callable[..., None]]] = defaultdict(list)


def on(event: str):
    def register(fn):
        _HOOKS[event].append(fn)
        return fn

    return register


def emit(conn: Conn, event: str, **payload: Any) -> None:
    for fn in _HOOKS[event]:
        fn(conn, **payload)


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------
PAYMENT_METHODS = ("cash", "telebirr", "cbe")

DEFAULT_SETTINGS = {
    "shop_name": "Pharmacy",
    "vat_rate_bp": "1500",
    "prices_include_vat": "1",
    "min_margin_bp": "1000",            # staff cannot set a sell price under 10 % margin
    "max_staff_push_discount_bp": "2000",
    "slow_mover_days": "60",
    "default_alert_window_days": "90",
    # Temperature log (drug shop standard ES 7085: fridge 2-8 °C, checked twice a day).
    "temp_check_times": "08:00,14:00",
    "fridge_min_c": "2",
    "fridge_max_c": "8",
    "room_min_c": "15",
    "room_max_c": "25",
}


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def shop_today() -> date:
    return now_utc().astimezone(SHOP_TZ).date()


def parse_ts(v: Any) -> datetime:
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    return datetime.fromisoformat(str(v).replace("Z", "+00:00"))


def parse_date(v: Any) -> date | None:
    if v in (None, ""):
        return None
    if isinstance(v, date):
        return v
    return date.fromisoformat(str(v)[:10])


def setting(conn: Conn, key: str) -> str:
    v = conn.scalar("SELECT value FROM settings WHERE key = ?", (key,))
    return v if v is not None else DEFAULT_SETTINGS[key]


def setting_int(conn: Conn, key: str) -> int:
    return int(setting(conn, key))


def audit(conn: Conn, user: dict | None, action: str, entity: str | None = None,
          entity_id: int | None = None, **details: Any) -> None:
    conn.execute(
        "INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (user["id"] if user else None, action, entity, entity_id,
         json.dumps(details, default=str) if details else None, now_utc()),
    )


def _int(v: Any, field: str, *, minimum: int | None = None) -> int:
    try:
        i = int(v)
    except (TypeError, ValueError):
        raise ServiceError("invalid_field", f"{field} must be a whole number.")
    if minimum is not None and i < minimum:
        raise ServiceError("invalid_field", f"{field} must be at least {minimum}.")
    return i


def get_product(conn: Conn, product_id: int) -> dict:
    p = conn.one("SELECT * FROM products WHERE id = ?", (product_id,))
    if not p:
        raise ServiceError("not_found", f"Product {product_id} not found.", 404)
    return p


def sellable_units(conn: Conn, product_id: int, on_day: date) -> int:
    return int(conn.scalar(
        "SELECT COALESCE(SUM(qty_remaining), 0) FROM batches WHERE product_id = ? "
        "AND qty_remaining > 0 AND (expiry_date IS NULL OR expiry_date >= ?)",
        (product_id, on_day),
    ))


def margin_bp(sell_price_unit: int, buy_price_unit: int, vat_rate_bp: int, inclusive: bool) -> int:
    """Gross margin on the net-of-VAT sell price, in basis points."""
    net = sell_price_unit - (money.vat_from_inclusive(sell_price_unit, vat_rate_bp) if inclusive else 0)
    if net <= 0:
        return -10_000
    return money.div_round((net - buy_price_unit) * 10_000, net)


# ---------------------------------------------------------------------------
# Products & suppliers
# ---------------------------------------------------------------------------
PRODUCT_BASIC_FIELDS = {"name", "generic_name", "category", "barcode", "pack_unit", "base_unit",
                        "reorder_level", "alert_window_days", "requires_rx", "reference_id"}


def get_reference(conn: Conn, reference_id: Any) -> dict | None:
    """An entry of the EFDA medicine list (LMCP), or None when reference_id is empty."""
    if reference_id in (None, "", 0):
        return None
    ref = conn.one("SELECT * FROM reference_medicines WHERE id = ?", (_int(reference_id, "reference_id"),))
    if not ref:
        raise ServiceError("invalid_field", "That medicine is not on the EFDA list.")
    ref["controlled"] = bool(ref["controlled"])
    return ref
PRODUCT_PRICE_FIELDS = {"sell_price_unit", "sell_price_pack", "units_per_pack"}


def create_product(conn: Conn, user: dict, data: dict) -> dict:
    require(user, "product.edit_basic")
    kind = data.get("kind")
    if kind not in ("medicine", "cosmetic"):
        raise ServiceError("invalid_field", "kind must be 'medicine' or 'cosmetic'.")
    name = (data.get("name") or "").strip()
    if not name:
        raise ServiceError("invalid_field", "Product name is required.")
    upp = _int(data.get("units_per_pack", 1), "units_per_pack", minimum=1)
    sell_unit = _int(data.get("sell_price_unit", 0), "sell_price_unit", minimum=0)
    sell_pack = _int(data.get("sell_price_pack") or sell_unit * upp, "sell_price_pack", minimum=0)
    vat = 0 if kind == "medicine" else setting_int(conn, "vat_rate_bp")
    ref = get_reference(conn, data.get("reference_id")) if kind == "medicine" else None
    requires_rx = bool(data.get("requires_rx", False)) or bool(ref and ref["controlled"])
    category = data.get("category") or (ref["section_name"] if ref else None)
    barcode = (data.get("barcode") or "").strip() or None
    if barcode and conn.scalar("SELECT id FROM products WHERE barcode = ?", (barcode,)):
        raise ServiceError("duplicate_barcode", f"Barcode {barcode} is already used.", 409)
    ts = now_utc()
    pid = conn.insert(
        "INSERT INTO products (kind, name, generic_name, category, barcode, pack_unit, base_unit, "
        "units_per_pack, sell_price_unit, sell_price_pack, vat_rate_bp, reorder_level, "
        "alert_window_days, requires_rx, reference_id, active, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (kind, name, (data.get("generic_name") or "").strip() or (ref["generic"] if ref else None), category,
         barcode, data.get("pack_unit") or ("box" if upp > 1 else "pc"),
         data.get("base_unit") or ("strip" if upp > 1 else "pc"), upp, sell_unit, sell_pack, vat,
         _int(data.get("reorder_level", 0), "reorder_level", minimum=0),
         _int(data.get("alert_window_days") or setting(conn, "default_alert_window_days"),
              "alert_window_days", minimum=1),
         requires_rx, ref["id"] if ref else None, True, ts, ts),
    )
    audit(conn, user, "product.create", "product", pid, name=name)
    return get_product(conn, pid)


def update_product(conn: Conn, user: dict, product_id: int, data: dict) -> dict:
    require(user, "product.edit_basic")
    with conn.transaction():
        p = get_product(conn, product_id)
        changes: dict[str, Any] = {}
        for f in PRODUCT_BASIC_FIELDS & data.keys():
            changes[f] = data[f]
        price_changes = PRODUCT_PRICE_FIELDS & data.keys()
        if price_changes:
            for f in price_changes:
                changes[f] = _int(data[f], f, minimum=1 if f == "units_per_pack" else 0)
            if {"sell_price_unit", "sell_price_pack"} & changes.keys() and not can(user, "margin.override"):
                last_buy = conn.scalar(
                    "SELECT buy_price_unit FROM batches WHERE product_id = ? ORDER BY id DESC LIMIT 1",
                    (product_id,))
                if last_buy is not None:
                    if "sell_price_unit" in changes:
                        _check_margin(conn, user, changes["sell_price_unit"], int(last_buy), p["vat_rate_bp"])
                    upp = changes.get("units_per_pack", p["units_per_pack"])
                    if "sell_price_pack" in changes and upp > 1:
                        _check_margin(conn, user, changes["sell_price_pack"], int(last_buy) * upp,
                                      p["vat_rate_bp"], unit=p["pack_unit"])
        if "reference_id" in changes:
            ref = get_reference(conn, changes["reference_id"])
            changes["reference_id"] = ref["id"] if ref else None
            if ref and not p.get("category"):
                changes["category"] = ref["section_name"]
            if ref and ref["controlled"]:
                changes["requires_rx"] = True       # controlled medicines always need a prescription
        if "reorder_level" in changes:   # 0 (or empty) = don't watch this product for low stock
            changes["reorder_level"] = _int(changes["reorder_level"] or 0, "reorder_level", minimum=0)
        if "alert_window_days" in changes:
            changes["alert_window_days"] = _int(changes["alert_window_days"], "alert_window_days", minimum=1)
        if not changes:
            return p
        cols = ", ".join(f"{k} = ?" for k in changes)
        conn.execute(f"UPDATE products SET {cols}, updated_at = ? WHERE id = ?",
                     (*changes.values(), now_utc(), product_id))
        audit(conn, user, "product.update", "product", product_id, **changes)
        if "reorder_level" in changes:   # no longer watched, or the new level is covered: close the alert
            _resolve_covered(conn, [product_id])
        return get_product(conn, product_id)


def _check_margin(conn: Conn, user: dict, sell: int, buy: int, vat_bp: int, *, unit: str | None = None) -> None:
    """Refuse a staff price whose margin is under the floor.

    sell and buy are for the same quantity: one strip, or one box when unit
    names the pack (a box is often cheaper than its strips, so it is checked
    on its own, not only through the strip price)."""
    if can(user, "margin.override"):
        return
    m = margin_bp(sell, buy, vat_bp, setting(conn, "prices_include_vat") == "1")
    floor = setting_int(conn, "min_margin_bp")
    if m < floor:
        what = f"{unit.capitalize()} margin" if unit else "Margin"
        raise ServiceError(
            "margin_below_minimum",
            f"{what} would be {m / 100:.1f}% — below the {floor / 100:.0f}% minimum. Ask the owner to set this price.",
            403, margin_bp=m, min_margin_bp=floor, price="pack" if unit else "unit",
        )


def get_or_create_supplier(conn: Conn, supplier_id: Any, name: str | None) -> int | None:
    if supplier_id:
        return int(supplier_id)
    name = (name or "").strip()
    if not name:
        return None
    sid = conn.scalar("SELECT id FROM suppliers WHERE LOWER(name) = ?", (name.lower(),))
    if sid:
        return int(sid)
    return conn.insert("INSERT INTO suppliers (name, created_at) VALUES (?, ?)", (name, now_utc()))


# ---------------------------------------------------------------------------
# Stock-In (Buy)
# ---------------------------------------------------------------------------
def receive_stock(conn: Conn, user: dict, data: dict, client_uuid: str | None = None) -> dict:
    """Record a supplier delivery. Each line creates one batch.

    line = {
      product_id | product: {kind, name, generic_name, units_per_pack, barcode, ...},
      batch_no, expiry_date, qty, qty_mode: 'pack'|'unit',
      buy_price,                  # per pack or per unit, matching qty_mode
      sell_price_unit?, sell_price_pack?   # optional price update
    }
    """
    require(user, "stock.receive")
    lines = data.get("lines") or []
    if not lines:
        raise ServiceError("empty", "Add at least one item to receive.")
    method = data.get("payment_method") or "cash"
    if method not in (*PAYMENT_METHODS, "credit"):
        raise ServiceError("invalid_field", "Unknown payment method.")
    with conn.transaction():
        if client_uuid:
            existing = conn.one("SELECT id FROM purchases WHERE client_uuid = ?", (client_uuid,))
            if existing:
                return get_purchase(conn, existing["id"])
        ts = _client_ts(data.get("purchased_at"))
        supplier_id = get_or_create_supplier(conn, data.get("supplier_id"), data.get("supplier_name"))
        purchase_id = conn.insert(
            "INSERT INTO purchases (client_uuid, supplier_id, invoice_no, payment_method, total, "
            "user_id, purchased_at) VALUES (?, ?, ?, ?, 0, ?, ?)",
            (client_uuid, supplier_id, data.get("invoice_no"), method, user["id"], ts),
        )
        total = 0
        received: list[int] = []
        for i, line in enumerate(lines, 1):
            created = False
            if line.get("product_id"):
                product = get_product(conn, int(line["product_id"]))
            elif line.get("product"):
                product = create_product(conn, user, line["product"])
                created = True
            else:
                raise ServiceError("invalid_line", f"Line {i}: choose a product.")
            upp = product["units_per_pack"]
            mode = line.get("qty_mode") or ("unit" if upp == 1 else None)
            if mode is None:   # never inferred: a guess could turn 2 strips into 2 boxes
                raise ServiceError("invalid_line", f"Line {i}: say whether the quantity is counted per "
                                   f"{product['pack_unit']} or per {product['base_unit']}.")
            qty = _int(line.get("qty"), f"Line {i} quantity", minimum=1)
            units = qty * upp if mode == "pack" else qty
            buy = _int(line.get("buy_price"), f"Line {i} buy price", minimum=0)
            buy_unit = money.div_round(buy, upp) if mode == "pack" else buy
            line_total = buy * qty
            expiry = parse_date(line.get("expiry_date"))
            if product["kind"] == "medicine" and not expiry:
                raise ServiceError("invalid_line", f"Line {i}: medicines need an expiry date.")
            batch_no = (line.get("batch_no") or "").strip() or f"P{purchase_id}-{i}"

            # Optional price update, guarded by the margin rule for staff. The
            # strip and the box are checked separately, each against what it
            # cost: a box is often sold cheaper than its strips.
            buy_pack = buy if mode == "pack" else buy * upp
            sell_unit = line.get("sell_price_unit")
            sell_pack = line.get("sell_price_pack")
            unit_given = sell_unit not in (None, "")
            pack_given = sell_pack not in (None, "")
            new_sell_unit = _int(sell_unit, "sell_price_unit", minimum=0) if unit_given else product["sell_price_unit"]
            new_sell_pack = (_int(sell_pack, "sell_price_pack", minimum=0) if pack_given else
                             new_sell_unit * upp if unit_given else product["sell_price_pack"])
            vat_bp = product["vat_rate_bp"]
            if unit_given or created:
                # Staff is setting a price now: enforce the margin floor.
                _check_margin(conn, user, new_sell_unit, buy_unit, vat_bp)
            if upp > 1 and (unit_given or pack_given or created):
                _check_margin(conn, user, new_sell_pack, buy_pack, vat_bp, unit=product["pack_unit"])
            if not created:
                # Supplier price went up but a shelf price didn't: still
                # receive the goods, and tell the owner the margin is thin.
                inclusive = setting(conn, "prices_include_vat") == "1"
                floor = setting_int(conn, "min_margin_bp")
                thin = []
                if not unit_given:
                    m = margin_bp(new_sell_unit, buy_unit, vat_bp, inclusive)
                    if m < floor:
                        thin.append(f"{m / 100:.1f}% on a {product['base_unit']}" if upp > 1 else f"{m / 100:.1f}%")
                if upp > 1 and not (unit_given or pack_given):
                    m = margin_bp(new_sell_pack, buy_pack, vat_bp, inclusive)
                    if m < floor:
                        thin.append(f"{m / 100:.1f}% on a {product['pack_unit']}")
                if thin and not _open_alert(conn, "margin_low", product["id"]):
                    conn.execute(
                        "INSERT INTO alerts (kind, product_id, message, resolved, created_at) VALUES (?, ?, ?, ?, ?)",
                        ("margin_low", product["id"],
                         f"{product['name']}: new buy price leaves {' and '.join(thin)} margin — review the sell price.",
                         False, now_utc()))
            if unit_given or pack_given:
                conn.execute(
                    "UPDATE products SET sell_price_unit = ?, sell_price_pack = ?, updated_at = ? WHERE id = ?",
                    (new_sell_unit, new_sell_pack, now_utc(), product["id"]),
                )
            conn.insert(
                "INSERT INTO batches (product_id, purchase_id, batch_no, expiry_date, qty_received, "
                "qty_remaining, buy_price_unit, push_active, push_discount_bp, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
                (product["id"], purchase_id, batch_no, expiry, units, units, buy_unit, False, ts),
            )
            received.append(product["id"])
            total += line_total
        conn.execute("UPDATE purchases SET total = ? WHERE id = ?", (total, purchase_id))
        emit(conn, "stock.received", purchase_id=purchase_id, product_ids=received)
        audit(conn, user, "stock.receive", "purchase", purchase_id, total=total, lines=len(lines))
        return get_purchase(conn, purchase_id)


def get_purchase(conn: Conn, purchase_id: int) -> dict:
    p = conn.one(
        "SELECT pu.*, s.name AS supplier_name FROM purchases pu "
        "LEFT JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?", (purchase_id,))
    if not p:
        raise ServiceError("not_found", "Purchase not found.", 404)
    p["batches"] = conn.all(
        "SELECT b.*, pr.name AS product_name FROM batches b JOIN products pr ON pr.id = b.product_id "
        "WHERE b.purchase_id = ? ORDER BY b.id", (purchase_id,))
    return p


# ---------------------------------------------------------------------------
# Counter (Sell)
# ---------------------------------------------------------------------------
def _client_ts(v: Any) -> datetime:
    """Use the device's timestamp for offline ops, within sane bounds."""
    now = now_utc()
    if not v:
        return now
    try:
        ts = parse_ts(v)
    except ValueError:
        return now
    if ts > now + timedelta(minutes=5) or ts < now - timedelta(days=30):
        return now
    return ts


def allocate_fefo(conn: Conn, product_id: int, units: int, on_day: date) -> tuple[list[tuple[dict, int]], int]:
    """First-Expiry-First-Out. Returns [(batch, units_taken)], shortfall_units.

    Expired batches are never sold. Batches without an expiry (some cosmetics)
    go last.
    """
    batches = conn.all(
        "SELECT * FROM batches WHERE product_id = ? AND qty_remaining > 0 "
        "AND (expiry_date IS NULL OR expiry_date >= ?) "
        "ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date, id" + conn.for_update,
        (product_id, on_day),
    )
    picks, need = [], units
    for b in batches:
        if need <= 0:
            break
        take = min(need, b["qty_remaining"])
        picks.append((b, take))
        need -= take
    return picks, need


def record_sale(conn: Conn, user: dict, data: dict, client_uuid: str | None = None,
                offline: bool = False) -> dict:
    """Ring up a counter sale.

    data = {
      items: [{product_id, sell_mode: 'pack'|'unit', qty, unit_price?, discount?}],
      payment_method: 'cash'|'telebirr'|'cbe'|'split',
      payments?: [{method, amount, reference?}],   # required for split
      sold_at?: ISO timestamp from the device (offline replay)
    }
    Shelf prices are VAT-inclusive for cosmetics; medicines are VAT-exempt.
    """
    require(user, "pos.sell")
    items = data.get("items") or []
    if not items:
        raise ServiceError("empty", "The cart is empty.")
    with conn.transaction():
        if client_uuid:
            existing = conn.scalar("SELECT id FROM sales WHERE client_uuid = ?", (client_uuid,))
            if existing:
                return get_sale(conn, int(existing))
        sold_at = _client_ts(data.get("sold_at"))
        on_day = sold_at.astimezone(SHOP_TZ).date()
        inclusive = setting(conn, "prices_include_vat") == "1"

        sale_id = conn.insert(
            "INSERT INTO sales (client_uuid, user_id, sold_at, payment_method, offline) VALUES (?, ?, ?, ?, ?)",
            (client_uuid, user["id"], sold_at, data.get("payment_method") or "cash", bool(offline)),
        )
        tot = defaultdict(int)
        short_products: list[tuple[int, int]] = []
        touched: set[int] = set()

        for line_no, item in enumerate(items, 1):
            product = get_product(conn, _int(item.get("product_id"), "product_id"))
            mode = item.get("sell_mode") or "unit"
            if mode not in ("pack", "unit"):
                raise ServiceError("invalid_line", f"Line {line_no}: sell_mode must be pack or unit.")
            qty = _int(item.get("qty"), f"Line {line_no} quantity", minimum=1)
            upp = product["units_per_pack"]
            units = qty * upp if mode == "pack" else qty
            list_price = product["sell_price_pack"] if mode == "pack" else product["sell_price_unit"]
            price = list_price
            if item.get("unit_price") not in (None, "") and int(item["unit_price"]) != list_price:
                if not can(user, "price.override"):
                    raise Forbidden("price.override", "Only the owner can change a price at the counter.")
                price = _int(item["unit_price"], "unit_price", minimum=0)
            manual_discount = _int(item.get("discount") or 0, "discount", minimum=0)
            if manual_discount and not can(user, "price.override"):
                raise Forbidden("price.override", "Only the owner can give a manual discount. Use Push-to-Sell instead.")
            gross = price * qty

            picks, short = allocate_fefo(conn, product["id"], units, on_day)
            weights = [take for _, take in picks] + ([short] if short else [])
            gross_parts = money.split_proportional(gross, weights)
            manual_parts = money.split_proportional(manual_discount, weights)

            rows = []
            for idx, (b, take) in enumerate(picks):
                push = bool(b["push_active"]) and b["push_discount_bp"] > 0
                disc = manual_parts[idx] + (money.bp_of(gross_parts[idx], b["push_discount_bp"]) if push else 0)
                rows.append((b["id"], take, gross_parts[idx], disc, take * b["buy_price_unit"], push))
                conn.execute("UPDATE batches SET qty_remaining = qty_remaining - ? WHERE id = ?", (take, b["id"]))
            if short:
                # Sold at the counter while offline, but the server has no stock
                # for it (miscount or unrecorded delivery). Keep the sale, since the
                # money was collected, and flag it for the owner.
                last_buy = conn.scalar(
                    "SELECT buy_price_unit FROM batches WHERE product_id = ? ORDER BY id DESC LIMIT 1",
                    (product["id"],)) or 0
                rows.append((None, short, gross_parts[-1], manual_parts[-1], short * int(last_buy), False))
                short_products.append((product["id"], short))

            for batch_id, take, g, disc, cost, pushed in rows:
                disc = min(disc, g)
                line_total = g - disc
                vat = money.vat_from_inclusive(line_total, product["vat_rate_bp"]) if inclusive \
                    else money.bp_of(line_total, product["vat_rate_bp"])
                if not inclusive:
                    line_total += vat
                conn.execute(
                    "INSERT INTO sale_items (sale_id, line_no, product_id, batch_id, kind, sell_mode, qty_units, "
                    "gross_amount, discount, line_total, vat_rate_bp, vat_amount, cost_total, pushed) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (sale_id, line_no, product["id"], batch_id, product["kind"], mode, take, g, disc,
                     line_total, product["vat_rate_bp"], vat, cost, pushed),
                )
                tot["discount"] += disc
                tot["total"] += line_total
                tot["vat"] += vat
                tot["cost"] += cost
                if product["vat_rate_bp"] > 0:
                    tot["taxable"] += line_total
                else:
                    tot["exempt"] += line_total
            touched.add(product["id"])

        payments = _resolve_payments(data, tot["total"], offline=bool(offline))
        adjusted = [p for p in payments if p.pop("_adjusted_by", 0)]
        if adjusted:
            audit(conn, user, "sale.split_adjusted", "sale", sale_id,
                  note="Offline split did not match server total; difference put on first payment.")
        for p in payments:
            conn.execute("INSERT INTO sale_payments (sale_id, method, amount, reference) VALUES (?, ?, ?, ?)",
                         (sale_id, p["method"], p["amount"], p.get("reference")))
        method = "split" if len(payments) > 1 else payments[0]["method"]
        receipt_no = f"R{sale_id:06d}"
        conn.execute(
            "UPDATE sales SET receipt_no = ?, exempt_total = ?, taxable_total = ?, vat_total = ?, "
            "discount_total = ?, total = ?, cost_total = ?, payment_method = ?, stock_short = ? WHERE id = ?",
            (receipt_no, tot["exempt"], tot["taxable"], tot["vat"], tot["discount"], tot["total"],
             tot["cost"], method, bool(short_products), sale_id),
        )
        emit(conn, "sale.completed", sale_id=sale_id, product_ids=sorted(touched),
             short=short_products, on_day=on_day, user=user)
        return get_sale(conn, sale_id)


def _resolve_payments(data: dict, total: int, offline: bool = False) -> list[dict]:
    method = data.get("payment_method") or "cash"
    if method == "split":
        parts = [p for p in (data.get("payments") or []) if int(p.get("amount") or 0) > 0]
        if len(parts) < 2:
            raise ServiceError("invalid_payment", "A split payment needs at least two methods.")
        for p in parts:
            if p.get("method") not in PAYMENT_METHODS:
                raise ServiceError("invalid_payment", f"Unknown payment method {p.get('method')!r}.")
            p["amount"] = int(p["amount"])
        paid = sum(p["amount"] for p in parts)
        if paid != total and offline and total - paid + parts[0]["amount"] > 0:
            # Replayed from a device whose cached prices were stale. The money
            # was collected, so keep the sale and put the difference on the first payment.
            parts[0]["amount"] += total - paid
            parts[0]["_adjusted_by"] = total - paid
            return parts
        if paid != total:
            raise ServiceError(
                "payment_mismatch",
                f"Split payments add up to {paid / 100:.2f} ETB but the sale total is {total / 100:.2f} ETB.",
                paid=paid, total=total)
        return parts
    if method not in PAYMENT_METHODS:
        raise ServiceError("invalid_payment", f"Unknown payment method {method!r}.")
    ref = (data.get("payments") or [{}])[0].get("reference") if data.get("payments") else data.get("reference")
    return [{"method": method, "amount": total, "reference": ref}]


def get_sale(conn: Conn, sale_id: int) -> dict:
    s = conn.one(
        "SELECT s.*, u.full_name AS cashier FROM sales s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = ?",
        (sale_id,))
    if not s:
        raise ServiceError("not_found", "Sale not found.", 404)
    s["items"] = conn.all(
        "SELECT si.*, p.name AS product_name, p.units_per_pack, p.pack_unit, p.base_unit, b.batch_no, b.expiry_date "
        "FROM sale_items si "
        "JOIN products p ON p.id = si.product_id LEFT JOIN batches b ON b.id = si.batch_id "
        "WHERE si.sale_id = ? ORDER BY si.line_no, si.id", (sale_id,))
    s["payments"] = conn.all("SELECT method, amount, reference FROM sale_payments WHERE sale_id = ?", (sale_id,))
    returned = {r["sale_item_id"]: int(r["qty"]) for r in conn.all(
        "SELECT ri.sale_item_id, SUM(ri.qty_units) AS qty FROM sale_return_items ri "
        "JOIN sale_returns r ON r.id = ri.return_id WHERE r.sale_id = ? GROUP BY ri.sale_item_id", (sale_id,))}
    for it in s["items"]:
        it["returned_units"] = returned.get(it["id"], 0)
    s["returns"] = conn.all(
        "SELECT r.id, r.returned_at, r.reason, r.refund_method, r.restock, r.total, u.full_name AS by_name "
        "FROM sale_returns r LEFT JOIN users u ON u.id = r.user_id WHERE r.sale_id = ? ORDER BY r.id", (sale_id,))
    s["returned_total"] = sum(r["total"] for r in s["returns"])
    return s


def return_sale(conn: Conn, user: dict, sale_id: int, data: dict) -> dict:
    """A customer brings items back.

    data = {lines: [{line_no, qty_units}], reason, refund_method: cash|telebirr|cbe,
            restock: bool (put back on the shelf; false = thrown away), client_uuid?}
    The money refunded is the share of what the customer paid for those units
    (discounts included), so a return never refunds more than was paid.
    Staff may return today's sales; the owner any sale.
    """
    require(user, "sale.return")
    reason = (data.get("reason") or "").strip()
    if not reason:
        raise ServiceError("invalid_field", "Give a reason for the return.")
    method = data.get("refund_method") or "cash"
    if method not in PAYMENT_METHODS:
        raise ServiceError("invalid_payment", f"Unknown refund method {method!r}.")
    restock = bool(data.get("restock", True))
    wanted: dict[int, int] = {}
    for ln in data.get("lines") or []:
        q = _int(ln.get("qty_units"), "qty_units", minimum=0)
        if q:
            wanted[_int(ln.get("line_no"), "line_no", minimum=1)] = wanted.get(int(ln["line_no"]), 0) + q
    if not wanted:
        raise ServiceError("empty", "Choose what is being returned.")
    uid = data.get("client_uuid")
    with conn.transaction():
        s = conn.one("SELECT * FROM sales WHERE id = ?" + conn.for_update, (sale_id,))   # one return at a time per sale
        if not s:
            raise ServiceError("not_found", "Sale not found.", 404)
        if uid and conn.scalar("SELECT id FROM sale_returns WHERE client_uuid = ?", (uid,)):
            return get_sale(conn, sale_id)   # a retried request: this return is already recorded
        if s["status"] == "void":
            raise ServiceError("already_void", "This sale was voided; there is nothing to return.", 409)
        if not can(user, "sale.void") and parse_ts(s["sold_at"]).astimezone(SHOP_TZ).date() != shop_today():
            raise Forbidden("sale.return", "Only the owner can take back items from an earlier day's sale.")
        sale = get_sale(conn, sale_id)
        now = now_utc()
        ret_id = conn.insert(
            "INSERT INTO sale_returns (client_uuid, sale_id, user_id, returned_at, reason, refund_method, restock) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)", (uid, sale_id, user["id"], now, reason, method, restock))
        tot = defaultdict(int)
        prev = {r["sale_item_id"]: r for r in conn.all(
            "SELECT ri.sale_item_id, SUM(ri.amount) AS amount, SUM(ri.vat_amount) AS vat, SUM(ri.cost) AS cost "
            "FROM sale_return_items ri JOIN sale_returns r ON r.id = ri.return_id WHERE r.sale_id = ? "
            "AND r.id <> ? GROUP BY ri.sale_item_id", (sale_id, ret_id))}
        for line_no, qty in sorted(wanted.items()):
            rows = [it for it in sale["items"] if it["line_no"] == line_no]
            if not rows:
                raise ServiceError("invalid_line", f"The sale has no line {line_no}.")
            left = sum(it["qty_units"] - it["returned_units"] for it in rows)
            if qty > left:
                raise ServiceError("too_many", f"{rows[0]['product_name']}: only {left} can still be returned.",
                                   left=left)
            need = qty
            for it in sorted(rows, key=lambda r: r["id"], reverse=True):   # the last batch drawn goes back first
                can_take = it["qty_units"] - it["returned_units"]
                take = min(need, can_take)
                if take <= 0:
                    continue
                if take == can_take:   # the last of this batch: exactly what is left, so nothing is lost to rounding
                    pv = prev.get(it["id"]) or {"amount": 0, "vat": 0, "cost": 0}
                    amount = it["line_total"] - int(pv["amount"] or 0)
                    vat = it["vat_amount"] - int(pv["vat"] or 0)
                    cost = it["cost_total"] - int(pv["cost"] or 0)
                else:
                    amount = money.div_round(it["line_total"] * take, it["qty_units"])
                    vat = money.div_round(it["vat_amount"] * take, it["qty_units"])
                    cost = money.div_round(it["cost_total"] * take, it["qty_units"])
                conn.execute("INSERT INTO sale_return_items (return_id, sale_item_id, qty_units, amount, vat_amount, cost) "
                             "VALUES (?, ?, ?, ?, ?, ?)", (ret_id, it["id"], take, amount, vat, cost))
                if restock and it["batch_id"]:
                    conn.execute("UPDATE batches SET qty_remaining = qty_remaining + ? WHERE id = ?", (take, it["batch_id"]))
                tot["total"] += amount
                tot["vat"] += vat
                tot["taxable" if it["vat_rate_bp"] > 0 else "exempt"] += amount
                tot["cost"] += cost if restock else 0   # not restocked: the goods are written off
                need -= take
                if need == 0:
                    break
        conn.execute("UPDATE sale_returns SET total = ?, vat_total = ?, exempt_total = ?, taxable_total = ?, cost_total = ? "
                     "WHERE id = ?", (tot["total"], tot["vat"], tot["exempt"], tot["taxable"], tot["cost"], ret_id))
        audit(conn, user, "sale.return", "sale", sale_id, return_id=ret_id, total=tot["total"], reason=reason,
              restock=restock)
        return get_sale(conn, sale_id)


def void_sale(conn: Conn, user: dict, sale_id: int, reason: str) -> dict:
    """Sales are never deleted. The owner can void one; stock goes back to its batch."""
    require(user, "sale.void")
    if not (reason or "").strip():
        raise ServiceError("invalid_field", "Give a reason for voiding the sale.")
    with conn.transaction():
        s = conn.one("SELECT * FROM sales WHERE id = ?" + conn.for_update, (sale_id,))
        if not s:
            raise ServiceError("not_found", "Sale not found.", 404)
        if s["status"] == "void":
            raise ServiceError("already_void", "This sale is already void.", 409)
        if conn.scalar("SELECT COUNT(*) FROM sale_returns WHERE sale_id = ?", (sale_id,)):
            raise ServiceError("has_returns", "Items of this sale were returned. Return the rest instead of voiding it.", 409)
        for it in conn.all("SELECT * FROM sale_items WHERE sale_id = ?", (sale_id,)):
            if it["batch_id"]:
                conn.execute("UPDATE batches SET qty_remaining = qty_remaining + ? WHERE id = ?",
                             (it["qty_units"], it["batch_id"]))
        conn.execute("UPDATE sales SET status = 'void', voided_by = ?, void_reason = ?, voided_at = ? WHERE id = ?",
                     (user["id"], reason.strip(), now_utc(), sale_id))
        emit(conn, "sale.voided", sale_id=sale_id)
        audit(conn, user, "sale.void", "sale", sale_id, reason=reason.strip(), total=s["total"])
        return get_sale(conn, sale_id)


# ---------------------------------------------------------------------------
# Stock counts
# ---------------------------------------------------------------------------
ADJUST_REASONS = ("count", "damaged", "expired", "lost", "found", "other")


def count_stock(conn: Conn, user: dict, product_id: int, data: dict) -> dict:
    """Record what is really on the shelf.

    data = {counts: [{batch_id, qty}], reason: count|damaged|expired|lost|found|other, note?}
    qty is in the smallest unit (strips, pieces). Every batch that differs
    becomes one stock_adjustments row, valued at that batch's buy price, and
    the batch is set to the counted quantity. Open "stock short" alerts for
    the product are closed: the count settles them.
    """
    require(user, "stock.count")
    reason = data.get("reason") or "count"
    if reason not in ADJUST_REASONS:
        raise ServiceError("invalid_field", f"reason must be one of {', '.join(ADJUST_REASONS)}.")
    note = (data.get("note") or "").strip() or None
    if reason == "other" and not note:
        raise ServiceError("invalid_field", "Say what happened in the note.")
    counts = data.get("counts") or []
    if not counts:
        raise ServiceError("empty", "Enter the counted quantity.")
    with conn.transaction():
        product = get_product(conn, product_id)
        changed = []
        for c in counts:
            bid = _int(c.get("batch_id"), "batch_id", minimum=1)
            qty = _int(c.get("qty"), "qty", minimum=0)
            b = conn.one("SELECT * FROM batches WHERE id = ? AND product_id = ?" + conn.for_update, (bid, product_id))
            if not b:
                raise ServiceError("not_found", f"Batch {bid} is not a batch of {product['name']}.", 404)
            diff = qty - b["qty_remaining"]
            if diff == 0:
                continue
            conn.execute("UPDATE batches SET qty_remaining = ? WHERE id = ?", (qty, bid))
            aid = conn.insert(
                "INSERT INTO stock_adjustments (product_id, batch_id, qty_before, qty_after, diff, cost, reason, note, "
                "user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (product_id, bid, b["qty_remaining"], qty, diff, diff * b["buy_price_unit"], reason, note, user["id"],
                 now_utc()))
            changed.append({"id": aid, "batch_id": bid, "batch_no": b["batch_no"], "diff": diff,
                            "cost": diff * b["buy_price_unit"]})
        conn.execute("UPDATE alerts SET resolved = ? WHERE kind = 'stock_short' AND product_id = ? AND resolved = ?",
                     (True, product_id, False))
        if changed:
            audit(conn, user, "stock.count", "product", product_id, reason=reason, note=note,
                  changes=[{k: c[k] for k in ("batch_id", "diff")} for c in changed])
        return {"product_id": product_id, "adjustments": changed, "value": sum(c["cost"] for c in changed)}


def stock_adjustments(conn: Conn, start: date, end: date) -> dict:
    from .reports import _utc_bounds
    lo, hi = _utc_bounds(start, end)
    rows = conn.all(
        "SELECT a.*, p.name AS product_name, p.base_unit, b.batch_no, b.expiry_date, u.full_name AS by_name "
        "FROM stock_adjustments a JOIN products p ON p.id = a.product_id LEFT JOIN batches b ON b.id = a.batch_id "
        "LEFT JOIN users u ON u.id = a.user_id WHERE a.created_at >= ? AND a.created_at < ? ORDER BY a.created_at DESC",
        (lo, hi))
    lost = -sum(r["cost"] for r in rows if r["cost"] < 0)
    found = sum(r["cost"] for r in rows if r["cost"] > 0)
    return {"start": start.isoformat(), "end": end.isoformat(), "rows": rows,
            "totals": {"count": len(rows), "lost": lost, "found": found, "net": found - lost}}


# ---------------------------------------------------------------------------
# Push-to-Sell & expiry windows
# ---------------------------------------------------------------------------
def set_push(conn: Conn, user: dict, batch_id: int, active: bool, discount_bp: int = 0) -> dict:
    require(user, "push.manage")
    discount_bp = _int(discount_bp or 0, "discount", minimum=0)
    if discount_bp > 9000:
        raise ServiceError("invalid_field", "Discount cannot exceed 90%.")
    cap = setting_int(conn, "max_staff_push_discount_bp")
    if discount_bp > cap and not can(user, "margin.override"):
        raise ServiceError("discount_too_high",
                           f"Staff can push with up to {cap / 100:.0f}% off. Ask the owner for more.", 403)
    with conn.transaction():
        b = conn.one("SELECT * FROM batches WHERE id = ?", (batch_id,))
        if not b:
            raise ServiceError("not_found", "Batch not found.", 404)
        conn.execute("UPDATE batches SET push_active = ?, push_discount_bp = ?, push_set_by = ? WHERE id = ?",
                     (bool(active), discount_bp if active else 0, user["id"], batch_id))
        audit(conn, user, "push.set", "batch", batch_id, active=bool(active), discount_bp=discount_bp)
        return conn.one("SELECT * FROM batches WHERE id = ?", (batch_id,))


# ---------------------------------------------------------------------------
# Expenses & payroll
# ---------------------------------------------------------------------------
# What a shop pays for, and the report group (expenses.category) each one counts under.
EXPENSE_ITEMS: dict[str, str] = {
    "rent": "rent",
    "electricity": "utilities", "water": "utilities", "internet_phone": "utilities",
    "licence_fees": "other", "repairs": "other", "transport": "other", "cleaning_supplies": "other",
    "bank_charges": "other", "other": "other",
}
EXPENSE_PAYMENTS = ("cash", "telebirr", "cbe", "bank")


def _expense_day(v: Any) -> datetime:
    """The day a bill was paid (YYYY-MM-DD, shop time), up to ~13 months back; today if not given."""
    today = shop_today()
    if v in (None, ""):
        return now_utc()
    try:
        d = date.fromisoformat(str(v)[:10])
    except ValueError:
        raise ServiceError("invalid_field", "Date paid must be a date (YYYY-MM-DD).")
    if d > today:
        raise ServiceError("invalid_field", "Date paid can't be in the future.")
    if d < today - timedelta(days=400):
        raise ServiceError("invalid_field", "Date paid is more than a year ago.")
    if d == today:
        return now_utc()
    return datetime.combine(d, time(12), SHOP_TZ).astimezone(timezone.utc)


def add_expense(conn: Conn, user: dict, data: dict) -> dict:
    """A bill the owner paid: rent, electricity, water, a repair... Salaries come from Payroll."""
    require(user, "expense.manage")
    item = data.get("item")
    if item in (None, ""):  # older clients sent only the report group
        item = {"rent": "rent", "utilities": "electricity"}.get(data.get("category") or "", "other")
    if item not in EXPENSE_ITEMS:
        raise ServiceError("invalid_field", "Choose what the expense was for.")
    method = data.get("payment_method") or "cash"
    if method not in EXPENSE_PAYMENTS:
        raise ServiceError("invalid_field", "Paid with must be cash, telebirr, cbe or bank.")
    note = (data.get("note") or "").strip()[:200] or None
    amount = _int(data.get("amount"), "amount", minimum=1)
    with conn.transaction():
        eid = conn.insert(
            "INSERT INTO expenses (category, item, amount, note, payment_method, user_id, spent_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (EXPENSE_ITEMS[item], item, amount, note, method, user["id"], _expense_day(data.get("spent_at"))))
        audit(conn, user, "expense.add", "expense", eid, item=item, amount=amount)
        return conn.one("SELECT * FROM expenses WHERE id = ?", (eid,))


def delete_expense(conn: Conn, user: dict, expense_id: int) -> None:
    """Remove a bill entered by mistake. Payroll and pension rows are changed from Payroll, not here."""
    require(user, "expense.manage")
    with conn.transaction():
        e = conn.one("SELECT * FROM expenses WHERE id = ?", (expense_id,))
        if not e:
            raise ServiceError("not_found", "That expense doesn't exist.", 404)
        if e["ref_type"]:
            raise ServiceError("locked", "Salary and pension costs come from Payroll and can't be deleted here.", 409)
        conn.execute("DELETE FROM expenses WHERE id = ?", (expense_id,))
        audit(conn, user, "expense.delete", "expense", expense_id, item=e["item"], amount=e["amount"],
              spent_at=e["spent_at"], note=e["note"])


def upsert_employee(conn: Conn, user: dict, data: dict, employee_id: int | None = None) -> dict:
    require(user, "payroll.manage")
    with conn.transaction():
        gross = _int(data.get("gross_salary"), "gross_salary", minimum=0)
        if employee_id:
            conn.execute("UPDATE employees SET full_name = ?, position = ?, gross_salary = ?, active = ? WHERE id = ?",
                         (data["full_name"], data.get("position") or "Staff", gross,
                          bool(data.get("active", True)), employee_id))
        else:
            employee_id = conn.insert(
                "INSERT INTO employees (user_id, full_name, position, gross_salary, active, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (data.get("user_id"), data["full_name"], data.get("position") or "Staff", gross, True, now_utc()))
        return conn.one("SELECT * FROM employees WHERE id = ?", (employee_id,))


def generate_payroll(conn: Conn, user: dict, period: str) -> list[dict]:
    """Create (or refresh) draft payslips for every active employee for YYYY-MM."""
    require(user, "payroll.manage")
    _check_period(period)
    with conn.transaction():
        for e in conn.all("SELECT * FROM employees WHERE active = ?", (True,)):
            slip = money.payslip(e["gross_salary"])
            existing = conn.one("SELECT * FROM payroll_runs WHERE employee_id = ? AND period = ?", (e["id"], period))
            vals = (slip.gross, slip.employee_pension, slip.employer_pension, slip.paye, slip.net_pay)
            if existing is None:
                conn.execute(
                    "INSERT INTO payroll_runs (employee_id, period, gross, employee_pension, employer_pension, "
                    "paye, net_pay, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft')", (e["id"], period, *vals))
            elif existing["status"] == "draft":
                conn.execute(
                    "UPDATE payroll_runs SET gross = ?, employee_pension = ?, employer_pension = ?, paye = ?, "
                    "net_pay = ? WHERE id = ?", (*vals, existing["id"]))
        return list_payroll(conn, period)


def list_payroll(conn: Conn, period: str) -> list[dict]:
    return conn.all(
        "SELECT r.*, e.full_name, e.position FROM payroll_runs r JOIN employees e ON e.id = r.employee_id "
        "WHERE r.period = ? ORDER BY e.full_name", (period,))


def mark_payroll_paid(conn: Conn, user: dict, run_id: int) -> dict:
    require(user, "payroll.manage")
    with conn.transaction():
        run = conn.one("SELECT * FROM payroll_runs WHERE id = ?" + conn.for_update, (run_id,))
        if not run:
            raise ServiceError("not_found", "Payslip not found.", 404)
        if run["status"] == "paid":
            raise ServiceError("already_paid", "This payslip is already paid.", 409)
        ts = now_utc()
        conn.execute("UPDATE payroll_runs SET status = 'paid', paid_at = ?, paid_by = ? WHERE id = ?",
                     (ts, user["id"], run_id))
        emit(conn, "payroll.paid", run=run, user=user, ts=ts)
        audit(conn, user, "payroll.paid", "payroll_run", run_id, net=run["net_pay"])
        return conn.one("SELECT * FROM payroll_runs WHERE id = ?", (run_id,))


def _check_period(period: str) -> None:
    try:
        datetime.strptime(period, "%Y-%m")
    except (TypeError, ValueError):
        raise ServiceError("invalid_field", "Period must look like 2026-11.")


# ---------------------------------------------------------------------------
# Offline sync: idempotent replay of the device outbox
# ---------------------------------------------------------------------------
SYNC_HANDLERS: dict[str, Callable[[Conn, dict, dict, str], dict]] = {
    "sale": lambda c, u, p, uid: record_sale(c, u, p, client_uuid=uid, offline=bool(p.get("offline"))),
    "stock_in": lambda c, u, p, uid: receive_stock(c, u, p, client_uuid=uid),
    "push": lambda c, u, p, uid: set_push(c, u, int(p["batch_id"]), bool(p.get("active")), p.get("discount_bp", 0)),
    "product_update": lambda c, u, p, uid: update_product(c, u, int(p["product_id"]), p.get("changes") or {}),
}


def apply_sync(conn: Conn, user: dict, ops: list[dict]) -> list[dict]:
    """Apply outbox operations in order. Safe to call any number of times.

    Each op = {client_uuid, type, payload}. An op already seen returns its
    stored result with status 'duplicate'. Business errors are recorded as
    'rejected' so the device stops retrying them and can show the reason.
    Each op commits on its own, so a bad op never blocks the ones after it.
    """
    results = []
    for op in ops:
        uid = str(op.get("client_uuid") or "").strip()
        op_type = op.get("type")
        if not uid or op_type not in SYNC_HANDLERS:
            results.append({"client_uuid": uid, "status": "rejected",
                            "error": {"code": "bad_op", "message": "Missing client_uuid or unknown type."}})
            continue
        seen = conn.one("SELECT status, result FROM sync_ops WHERE client_uuid = ?", (uid,))
        if seen:
            stored = json.loads(seen["result"]) if seen["result"] else None
            results.append({"client_uuid": uid, "status": "duplicate", "original_status": seen["status"],
                            **({"result": stored} if seen["status"] == "applied" else {"error": stored})})
            continue
        try:
            result = _apply_once(conn, user, op_type, op.get("payload") or {}, uid)
            results.append({"client_uuid": uid, "status": "applied", "result": _summary(op_type, result)})
        except _AlreadyThere as dup:
            results.append(dup.answer)
        except (ServiceError, Forbidden) as exc:
            err = {"code": getattr(exc, "code", None) or getattr(exc, "permission", "forbidden"),
                   "message": getattr(exc, "message", None) or str(exc)}
            with conn.transaction():
                conn.execute(
                    "INSERT INTO sync_ops (client_uuid, op_type, status, result, user_id, received_at) "
                    "VALUES (?, ?, 'rejected', ?, ?, ?)",
                    (uid, op_type, json.dumps(err), user["id"], now_utc()))
            results.append({"client_uuid": uid, "status": "rejected", "error": err})
    return results


class _AlreadyThere(Exception):
    def __init__(self, answer: dict):
        super().__init__("duplicate")
        self.answer = answer


def _apply_once(conn: Conn, user: dict, op_type: str, payload: dict, uid: str) -> dict:
    """Apply one outbox operation and remember it in sync_ops.

    The same operation can reach the server twice at the same moment (a sale that
    timed out at the counter is still on its way when the outbox sends it again).
    The database keeps one copy and refuses the other; that copy is then tried
    once more, finds the first, and is answered as a duplicate instead of a
    server error.
    """
    for attempt in (1, 2):
        try:
            with conn.transaction():
                result = SYNC_HANDLERS[op_type](conn, user, payload, uid)
                conn.execute(
                    "INSERT INTO sync_ops (client_uuid, op_type, status, result, user_id, received_at) "
                    "VALUES (?, ?, 'applied', ?, ?, ?)",
                    (uid, op_type, json.dumps(_summary(op_type, result), default=str), user["id"], now_utc()))
            return result
        except Exception as exc:
            if attempt == 2 or not is_unique_violation(exc):
                raise
            seen = conn.one("SELECT status, result FROM sync_ops WHERE client_uuid = ?", (uid,))
            if seen:
                stored = json.loads(seen["result"]) if seen["result"] else None
                raise _AlreadyThere({"client_uuid": uid, "status": "duplicate", "original_status": seen["status"],
                                     **({"result": stored} if seen["status"] == "applied" else {"error": stored})})
    raise AssertionError("unreachable")


def _summary(op_type: str, result: dict) -> dict:
    if op_type == "sale":
        return {"sale_id": result["id"], "receipt_no": result["receipt_no"], "total": result["total"],
                "stock_short": bool(result["stock_short"])}
    if op_type == "stock_in":
        return {"purchase_id": result["id"], "total": result["total"]}
    return {"id": result.get("id")}


# ---------------------------------------------------------------------------
# Hooks (cross-module side effects)
# ---------------------------------------------------------------------------
def _open_alert(conn: Conn, kind: str, product_id: int) -> bool:
    return bool(conn.scalar("SELECT id FROM alerts WHERE kind = ? AND product_id = ? AND resolved = ?",
                            (kind, product_id, False)))


@on("sale.completed")
def _hook_low_stock(conn: Conn, product_ids: list[int], on_day: date, **_: Any) -> None:
    for pid in product_ids:
        p = get_product(conn, pid)
        left = sellable_units(conn, pid, on_day)
        if p["reorder_level"] > 0 and left <= p["reorder_level"] and not _open_alert(conn, "low_stock", pid):
            conn.execute(
                "INSERT INTO alerts (kind, product_id, message, resolved, created_at) VALUES (?, ?, ?, ?, ?)",
                ("low_stock", pid, f"{p['name']}: {left} {p['base_unit']} left (reorder at {p['reorder_level']}).",
                 False, now_utc()))


@on("sale.completed")
def _hook_clear_empty_push(conn: Conn, product_ids: list[int], **_: Any) -> None:
    for pid in product_ids:
        conn.execute("UPDATE batches SET push_active = ?, push_discount_bp = 0 "
                     "WHERE product_id = ? AND qty_remaining = 0 AND push_active = ?", (False, pid, True))


@on("sale.completed")
def _hook_stock_short(conn: Conn, sale_id: int, short: list[tuple[int, int]], **_: Any) -> None:
    for pid, units in short:
        p = get_product(conn, pid)
        conn.execute(
            "INSERT INTO alerts (kind, product_id, message, resolved, created_at) VALUES (?, ?, ?, ?, ?)",
            ("stock_short", pid,
             f"Sale #{sale_id}: sold {units} {p['base_unit']} of {p['name']} with no stock on record — recount.",
             False, now_utc()))


def _resolve_covered(conn: Conn, product_ids: list[int]) -> None:
    today = shop_today()
    for pid in set(product_ids):
        p = get_product(conn, pid)
        if p["reorder_level"] == 0 or sellable_units(conn, pid, today) > p["reorder_level"]:
            conn.execute("UPDATE alerts SET resolved = ? WHERE kind = 'low_stock' AND product_id = ? AND resolved = ?",
                         (True, pid, False))


@on("stock.received")
def _hook_resolve_low_stock(conn: Conn, product_ids: list[int], **_: Any) -> None:
    _resolve_covered(conn, product_ids)


@on("sale.voided")
def _hook_void_resolve(conn: Conn, sale_id: int, **_: Any) -> None:
    pids = [r["product_id"] for r in conn.all("SELECT DISTINCT product_id FROM sale_items WHERE sale_id = ?", (sale_id,))]
    _resolve_covered(conn, pids)


@on("payroll.paid")
def _hook_payroll_expense(conn: Conn, run: dict, user: dict, ts: datetime, **_: Any) -> None:
    emp = conn.one("SELECT full_name FROM employees WHERE id = ?", (run["employee_id"],))
    name = emp["full_name"] if emp else f"employee {run['employee_id']}"
    conn.execute(
        "INSERT INTO expenses (category, amount, note, ref_type, ref_id, user_id, spent_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ("payroll", run["gross"], f"Salary {run['period']} — {name}", "payroll_run", run["id"], user["id"], ts))
    conn.execute(
        "INSERT INTO expenses (category, amount, note, ref_type, ref_id, user_id, spent_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ("pension", run["employer_pension"], f"Employer pension 11% {run['period']} — {name}", "payroll_run",
         run["id"], user["id"], ts))
