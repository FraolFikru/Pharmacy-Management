"""Read-only views: catalog, inventory, push queue, Buy/Sell charts, tax.

Date bucketing is done in Python (shop-local time, UTC+3) so the same SQL runs
on SQLite and Postgres. Volumes for a 2–3 person shop are small enough that
this is instant.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone

from .db import SHOP_TZ, Conn
from .services import parse_ts, setting_int, shop_today


def _local_day(ts) -> date:
    return parse_ts(ts).astimezone(SHOP_TZ).date()


def _utc_bounds(start: date, end: date) -> tuple[datetime, datetime]:
    """[start 00:00 local, end+1 00:00 local) as UTC datetimes."""
    lo = datetime.combine(start, time(), SHOP_TZ).astimezone(timezone.utc)
    hi = datetime.combine(end + timedelta(days=1), time(), SHOP_TZ).astimezone(timezone.utc)
    return lo, hi


# ---------------------------------------------------------------------------
# Catalog — the snapshot the counter caches for offline use
# ---------------------------------------------------------------------------
def catalog(conn: Conn) -> dict:
    today = shop_today()
    products = conn.all(
        "SELECT p.*, r.generic AS ref_generic, r.form AS ref_form, r.strengths AS ref_strengths, "
        "r.section AS ref_section, r.section_name AS ref_section_name, r.aware AS ref_aware, "
        "r.controlled AS ref_controlled FROM products p "
        "LEFT JOIN reference_medicines r ON r.id = p.reference_id WHERE p.active = ? ORDER BY p.name", (True,))
    batches = conn.all(
        "SELECT id, product_id, batch_no, expiry_date, qty_remaining, buy_price_unit, push_active, "
        "push_discount_bp FROM batches WHERE qty_remaining > 0 "
        "ORDER BY product_id, CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date, id")
    by_product: dict[int, list[dict]] = defaultdict(list)
    for b in batches:
        b["push_active"] = bool(b["push_active"])
        b["expired"] = bool(b["expiry_date"] and b["expiry_date"] < today.isoformat())
        by_product[b["product_id"]].append(b)
    for p in products:
        p["requires_rx"] = bool(p["requires_rx"])
        p["active"] = bool(p["active"])
        p["reference"] = _reference(p)
        bs = by_product.get(p["id"], [])
        p["batches"] = bs
        p["stock_units"] = sum(b["qty_remaining"] for b in bs if not b["expired"])
        p["expired_units"] = sum(b["qty_remaining"] for b in bs if b["expired"])
    return {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "today": today.isoformat(), "products": products}


def _reference(p: dict) -> dict | None:
    """The EFDA list entry a product is linked to (popped off the joined row)."""
    ref = {k[4:]: p.pop(k) for k in [k for k in p if k.startswith("ref_")]}
    if p.get("reference_id") is None:
        return None
    ref["id"] = p["reference_id"]
    ref["controlled"] = bool(ref["controlled"])
    return ref


# ---------------------------------------------------------------------------
# Inventory views
# ---------------------------------------------------------------------------
def inventory(conn: Conn) -> dict:
    today = shop_today()
    cat = catalog(conn)["products"]
    slow_days = setting_int(conn, "slow_mover_days")
    since = today - timedelta(days=slow_days)
    last_sale = {r["product_id"]: r["last_sold"] for r in conn.all(
        "SELECT si.product_id, MAX(s.sold_at) AS last_sold FROM sale_items si "
        "JOIN sales s ON s.id = si.sale_id WHERE s.status = 'completed' GROUP BY si.product_id")}
    oldest_stock = {r["product_id"]: r["oldest"] for r in conn.all(
        "SELECT product_id, MIN(created_at) AS oldest FROM batches WHERE qty_remaining > 0 GROUP BY product_id")}

    in_stock, low, slow = [], [], []
    for p in cat:
        row = {k: p[k] for k in ("id", "kind", "name", "generic_name", "category", "barcode", "base_unit",
                                 "pack_unit", "units_per_pack", "reorder_level", "stock_units",
                                 "expired_units", "alert_window_days", "sell_price_unit", "requires_rx",
                                 "reference")}
        last = last_sale.get(p["id"])
        row["last_sold"] = last
        row["last_buy_price_unit"] = p["batches"][-1]["buy_price_unit"] if p["batches"] else None
        if p["stock_units"] > 0:
            in_stock.append(row)
        # Only products the owner chose to watch (reorder level above 0) count as low or missing.
        if p["reorder_level"] > 0 and p["stock_units"] <= p["reorder_level"]:
            need = max(p["reorder_level"] * 2 - p["stock_units"], p["units_per_pack"])
            row["suggested_order_packs"] = -(-need // p["units_per_pack"])  # ceil
            row["status"] = "missing" if p["stock_units"] == 0 else "low"
            low.append(row)
        oldest = oldest_stock.get(p["id"])
        if p["stock_units"] > 0 and oldest and _local_day(oldest) <= since and (
                last is None or _local_day(last) <= since):
            row["days_unsold"] = (today - _local_day(last)).days if last else None
            slow.append(row)
    low.sort(key=lambda r: (r["status"] != "missing", r["name"]))
    return {"today": today.isoformat(), "slow_mover_days": slow_days,
            "in_stock": in_stock, "low": low, "slow": slow}


def supplier_order_text(conn: Conn) -> str:
    """Plain text the pharmacist can paste into Telegram / SMS to the supplier."""
    rows = inventory(conn)["low"]
    shop = conn.scalar("SELECT value FROM settings WHERE key = 'shop_name'") or "Pharmacy"
    lines = [f"Order — {shop} — {shop_today().isoformat()}", ""]
    for i, r in enumerate(rows, 1):
        label = f"{r['name']}" + (f" ({r['generic_name']})" if r["generic_name"] and r["generic_name"] != r["name"] else "")
        lines.append(f"{i}. {label} — {r['suggested_order_packs']} {r['pack_unit']}"
                     f"  [have {r['stock_units']} {r['base_unit']}]")
    return "\n".join(lines) + "\n"


def push_queue(conn: Conn) -> dict:
    """Batches inside their product's custom alert window, ranked by cash at risk."""
    today = shop_today()
    rows = conn.all(
        "SELECT b.id AS batch_id, b.batch_no, b.expiry_date, b.qty_remaining, b.buy_price_unit, "
        "b.push_active, b.push_discount_bp, p.id AS product_id, p.name, p.generic_name, p.kind, "
        "p.base_unit, p.sell_price_unit, p.alert_window_days "
        "FROM batches b JOIN products p ON p.id = b.product_id "
        "WHERE b.qty_remaining > 0 AND b.expiry_date IS NOT NULL")
    queue, expired = [], []
    for r in rows:
        exp = date.fromisoformat(r["expiry_date"][:10])
        r["days_left"] = (exp - today).days
        r["cash_at_risk"] = r["qty_remaining"] * r["buy_price_unit"]
        r["push_active"] = bool(r["push_active"])
        if r["days_left"] < 0:
            expired.append(r)
        elif r["days_left"] <= r["alert_window_days"]:
            queue.append(r)
    queue.sort(key=lambda r: (-r["cash_at_risk"], r["days_left"]))
    expired.sort(key=lambda r: -r["cash_at_risk"])
    return {"today": today.isoformat(), "queue": queue, "expired": expired,
            "cash_at_risk_total": sum(r["cash_at_risk"] for r in queue),
            "expired_loss_total": sum(r["cash_at_risk"] for r in expired)}


# ---------------------------------------------------------------------------
# Finance (owner)
# ---------------------------------------------------------------------------
def _bucket(d: date, group: str) -> str:
    if group == "month":
        return d.strftime("%Y-%m")
    if group == "week":
        # Monday of that week
        monday = d - timedelta(days=d.weekday())
        return monday.isoformat()
    return d.isoformat()


def finance_overview(conn: Conn, start: date, end: date, group: str = "day") -> dict:
    lo, hi = _utc_bounds(start, end)
    sales = conn.all("SELECT id, sold_at, total, vat_total, cost_total FROM sales "
                     "WHERE status = 'completed' AND sold_at >= ? AND sold_at < ?", (lo, hi))
    split_rows = conn.all(
        "SELECT si.kind, s.sold_at, si.line_total FROM sale_items si JOIN sales s ON s.id = si.sale_id "
        "WHERE s.status = 'completed' AND s.sold_at >= ? AND s.sold_at < ?", (lo, hi))
    purchases = conn.all("SELECT purchased_at, total FROM purchases WHERE purchased_at >= ? AND purchased_at < ?",
                         (lo, hi))
    expenses = conn.all("SELECT category, amount, spent_at FROM expenses WHERE spent_at >= ? AND spent_at < ?",
                        (lo, hi))
    returns = conn.all("SELECT returned_at, total, vat_total, cost_total, exempt_total, taxable_total FROM sale_returns "
                       "WHERE returned_at >= ? AND returned_at < ?", (lo, hi))

    keys: list[str] = []
    # For week grouping, start from the Monday of the start-date's week so
    # every day in the range maps to a bucket that exists.
    d = start - timedelta(days=start.weekday()) if group == "week" else start
    while d <= end:
        k = _bucket(d, group)
        if not keys or keys[-1] != k:
            keys.append(k)
        d += timedelta(days=1)
    series = {k: {"period": k, "sell": 0, "purchases": 0, "payroll": 0, "other_expenses": 0,
                  "medicine": 0, "cosmetic": 0, "gross_profit": 0, "returns": 0} for k in keys}

    for s in sales:
        bk = _bucket(_local_day(s["sold_at"]), group)
        b = series.get(bk)
        if not b:
            continue
        b["sell"] += s["total"]
        b["gross_profit"] += s["total"] - s["vat_total"] - s["cost_total"]
    for r in split_rows:
        b = series.get(_bucket(_local_day(r["sold_at"]), group))
        if b:
            b[r["kind"]] += r["line_total"]
    for r in returns:   # customer returns come off the day they happen
        b = series.get(_bucket(_local_day(r["returned_at"]), group))
        if b:
            b["sell"] -= r["total"]
            b["gross_profit"] -= r["total"] - r["vat_total"] - r["cost_total"]
            b["medicine"] -= r["exempt_total"]
            b["cosmetic"] -= r["taxable_total"]
            b["returns"] += r["total"]
    for p in purchases:
        b = series.get(_bucket(_local_day(p["purchased_at"]), group))
        if b:
            b["purchases"] += p["total"]
    for e in expenses:
        b = series.get(_bucket(_local_day(e["spent_at"]), group))
        if b:
            key = "payroll" if e["category"] in ("payroll", "pension") else "other_expenses"
            b[key] += e["amount"]
    out = list(series.values())
    for b in out:
        # Everything the shop paid out: stock, staff (salary + 11% pension) and bills.
        b["buy"] = b["purchases"] + b["payroll"] + b["other_expenses"]

    totals = {k: sum(b[k] for b in out) for k in
              ("sell", "buy", "purchases", "payroll", "other_expenses", "medicine", "cosmetic", "gross_profit", "returns")}
    totals["sales_count"] = len(sales)
    totals["net_after_expenses"] = totals["gross_profit"] - totals["payroll"] - totals["other_expenses"]
    # The first day with any sale or stock-in: how far back the chart can be moved.
    firsts = [v for v in (conn.scalar("SELECT MIN(sold_at) FROM sales"),
                          conn.scalar("SELECT MIN(purchased_at) FROM purchases")) if v is not None]
    first_day = min(_local_day(v) for v in firsts).isoformat() if firsts else None
    return {"start": start.isoformat(), "end": end.isoformat(), "group": group, "series": out, "totals": totals,
            "first_day": first_day}


def tax_month(conn: Conn, period: str) -> dict:
    """Monthly VAT view: exempt medicine sales, 15 % cosmetic sales, channels."""
    y, m = (int(x) for x in period.split("-"))
    start = date(y, m, 1)
    end = (date(y + (m == 12), m % 12 + 1, 1) - timedelta(days=1))
    lo, hi = _utc_bounds(start, end)
    agg = conn.one(
        "SELECT COUNT(*) AS sales_count, COALESCE(SUM(exempt_total), 0) AS exempt, "
        "COALESCE(SUM(taxable_total), 0) AS taxable_gross, COALESCE(SUM(vat_total), 0) AS vat, "
        "COALESCE(SUM(total), 0) AS total, COALESCE(SUM(discount_total), 0) AS discounts "
        "FROM sales WHERE status = 'completed' AND sold_at >= ? AND sold_at < ?", (lo, hi))
    channels = {m: 0 for m in ("cash", "telebirr", "cbe")}
    for r in conn.all(
            "SELECT sp.method, SUM(sp.amount) AS amount FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id "
            "WHERE s.status = 'completed' AND s.sold_at >= ? AND s.sold_at < ? GROUP BY sp.method", (lo, hi)):
        channels[r["method"]] = int(r["amount"])
    by_kind = {r["kind"]: {"sales": int(r["sales"]), "vat": int(r["vat"])} for r in conn.all(
        "SELECT si.kind, SUM(si.line_total) AS sales, SUM(si.vat_amount) AS vat FROM sale_items si "
        "JOIN sales s ON s.id = si.sale_id WHERE s.status = 'completed' AND s.sold_at >= ? AND s.sold_at < ? "
        "GROUP BY si.kind", (lo, hi))}
    voided = conn.scalar("SELECT COUNT(*) FROM sales WHERE status = 'void' AND sold_at >= ? AND sold_at < ?", (lo, hi))
    # Customer returns in the month reduce sales, VAT and the channel they were refunded through.
    ret = conn.one("SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(vat_total), 0) AS vat, "
                   "COALESCE(SUM(exempt_total), 0) AS exempt, COALESCE(SUM(taxable_total), 0) AS taxable "
                   "FROM sale_returns WHERE returned_at >= ? AND returned_at < ?", (lo, hi))
    for r in conn.all("SELECT refund_method, SUM(total) AS amount FROM sale_returns WHERE returned_at >= ? AND "
                      "returned_at < ? GROUP BY refund_method", (lo, hi)):
        channels[r["refund_method"]] -= int(r["amount"])
    for r in conn.all(
            "SELECT si.kind, SUM(ri.amount) AS sales, SUM(ri.vat_amount) AS vat FROM sale_return_items ri "
            "JOIN sale_returns rt ON rt.id = ri.return_id JOIN sale_items si ON si.id = ri.sale_item_id "
            "WHERE rt.returned_at >= ? AND rt.returned_at < ? GROUP BY si.kind", (lo, hi)):
        k = by_kind.setdefault(r["kind"], {"sales": 0, "vat": 0})
        k["sales"] -= int(r["sales"])
        k["vat"] -= int(r["vat"])
    paye = conn.one("SELECT COALESCE(SUM(paye), 0) AS paye, COALESCE(SUM(employee_pension), 0) AS emp_p, "
                    "COALESCE(SUM(employer_pension), 0) AS er_p FROM payroll_runs WHERE period = ?", (period,))
    return {
        "period": period,
        "sales_count": int(agg["sales_count"]),
        "voided_count": int(voided or 0),
        "total_sales": int(agg["total"]) - int(ret["total"]),
        "returns_count": int(ret["n"]),
        "returns_total": int(ret["total"]),
        "discounts": int(agg["discounts"]),
        "vat_exempt_sales": int(agg["exempt"]) - int(ret["exempt"]),
        "vat_taxable_sales_gross": int(agg["taxable_gross"]) - int(ret["taxable"]),
        "vat_taxable_sales_net": int(agg["taxable_gross"]) - int(ret["taxable"]) - (int(agg["vat"]) - int(ret["vat"])),
        "output_vat": int(agg["vat"]) - int(ret["vat"]),
        "by_kind": {k: by_kind.get(k, {"sales": 0, "vat": 0}) for k in ("medicine", "cosmetic")},
        "channels": channels,
        "payroll": {"paye": int(paye["paye"]), "employee_pension": int(paye["emp_p"]),
                    "employer_pension": int(paye["er_p"])},
    }
