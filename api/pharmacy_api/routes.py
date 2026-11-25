"""HTTP routes. Thin: parse input, check permission, call services/reports.

All money in requests and responses is integer santim (100 = 1 ETB).
"""
from __future__ import annotations

import csv
import io
from datetime import date, timedelta

from flask import Blueprint, Response, g, jsonify, request

from . import auth, reports, services
from .auth import require
from .services import ServiceError

bp = Blueprint("api", __name__)


def me() -> dict:
    from . import current_user

    return current_user()


def body() -> dict:
    data = request.get_json(silent=True)
    if data is None:
        if request.data:
            raise ServiceError("bad_json", "Request body must be JSON.")
        return {}
    if not isinstance(data, dict):
        raise ServiceError("bad_json", "Request body must be a JSON object.")
    return data


def _date_arg(name: str, default: date) -> date:
    v = request.args.get(name)
    if not v:
        return default
    try:
        return date.fromisoformat(v)
    except ValueError:
        raise ServiceError("invalid_field", f"{name} must be YYYY-MM-DD.")


@bp.route("/<path:_any>", methods=["OPTIONS"])
def _preflight(_any):
    return ("", 204)


@bp.get("/health")
def health():
    g.conn.scalar("SELECT 1")
    return {"ok": True, "dialect": g.conn.dialect, "today": services.shop_today().isoformat()}


# -- auth ----------------------------------------------------------------
@bp.post("/auth/login")
def login():
    data = body()
    # "password" or "pin": both are checked against the same stored secret.
    secret = data.get("password") if data.get("password") not in (None, "") else data.get("pin", "")
    return auth.login(g.conn, data.get("username", ""), str(secret))


@bp.post("/auth/logout")
def logout():
    header = request.headers.get("Authorization", "")
    if header.lower().startswith("bearer "):
        auth.logout(g.conn, header[7:])
    return {"ok": True}


@bp.get("/auth/me")
def whoami():
    return {"user": auth.public_user(me()), "login_required": True}


# -- users (owner) ---------------------------------------------------------
@bp.get("/users")
def users_list():
    require(me(), "users.manage")
    return {"users": g.conn.all("SELECT id, username, full_name, role, active FROM users ORDER BY id")}


@bp.post("/users")
def users_create():
    require(me(), "users.manage")
    d = body()
    pin = str(d.get("password") or d.get("pin") or "")
    if not auth.secret_ok(pin):
        raise ServiceError("invalid_field", auth.SECRET_RULE)
    if d.get("role") not in ("owner", "staff"):
        raise ServiceError("invalid_field", "Role must be owner or staff.")
    username = (d.get("username") or "").strip().lower()
    if not username:
        raise ServiceError("invalid_field", "Username is required.")
    if g.conn.scalar("SELECT id FROM users WHERE username = ?", (username,)):
        raise ServiceError("duplicate", "That username is taken.", 409)
    with g.conn.transaction():
        uid = g.conn.insert(
            "INSERT INTO users (username, full_name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (username, d.get("full_name") or username, d["role"], auth.hash_pin(pin), True, services.now_utc()))
        services.audit(g.conn, me(), "user.create", "user", uid, username=username, role=d["role"])
    return {"id": uid}, 201


@bp.patch("/users/<int:uid>")
def users_update(uid: int):
    require(me(), "users.manage")
    d = body()
    with g.conn.transaction():
        if "pin" in d or "password" in d:
            pin = str(d.get("password") or d.get("pin") or "")
            if not auth.secret_ok(pin):
                raise ServiceError("invalid_field", auth.SECRET_RULE)
            g.conn.execute("UPDATE users SET pin_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?",
                           (auth.hash_pin(pin), uid))
        if "full_name" in d:
            name = (d.get("full_name") or "").strip()
            if not name:
                raise ServiceError("invalid_field", "Name is required.")
            g.conn.execute("UPDATE users SET full_name = ? WHERE id = ?", (name, uid))
        if "username" in d:
            username = (d.get("username") or "").strip().lower()
            if not username:
                raise ServiceError("invalid_field", "Username is required.")
            if g.conn.scalar("SELECT id FROM users WHERE username = ? AND id <> ?", (username, uid)):
                raise ServiceError("duplicate", "That username is taken.", 409)
            g.conn.execute("UPDATE users SET username = ? WHERE id = ?", (username, uid))
        if "role" in d:
            if d["role"] not in ("owner", "staff"):
                raise ServiceError("invalid_field", "Role must be owner or staff.")
            if uid == me()["id"] and d["role"] != "owner":
                raise ServiceError("invalid_field", "You cannot remove your own owner access.")
            g.conn.execute("UPDATE users SET role = ? WHERE id = ?", (d["role"], uid))
        if "active" in d:
            if uid == me()["id"] and not d["active"]:
                raise ServiceError("invalid_field", "You cannot deactivate yourself.")
            g.conn.execute("UPDATE users SET active = ? WHERE id = ?", (bool(d["active"]), uid))
            if not d["active"]:
                g.conn.execute("DELETE FROM sessions WHERE user_id = ?", (uid,))
        services.audit(g.conn, me(), "user.update", "user", uid, fields=sorted(d.keys()))
    return {"ok": True}


# -- settings ------------------------------------------------------------
@bp.get("/settings")
def settings_get():
    me()
    stored = {r["key"]: r["value"] for r in g.conn.all("SELECT key, value FROM settings")}
    return {"settings": {**services.DEFAULT_SETTINGS, **stored}}


@bp.patch("/settings")
def settings_patch():
    require(me(), "settings.manage")
    d = body()
    with g.conn.transaction():
        for k, v in d.items():
            if k not in services.DEFAULT_SETTINGS:
                raise ServiceError("invalid_field", f"Unknown setting {k}.")
            g.conn.execute("DELETE FROM settings WHERE key = ?", (k,))
            g.conn.execute("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)",
                           (k, str(v), services.now_utc()))
        services.audit(g.conn, me(), "settings.update", **{k: str(v) for k, v in d.items()})
    return settings_get()


# -- catalog, products, suppliers ----------------------------------------
@bp.get("/catalog")
def catalog():
    require(me(), "inventory.view")
    return reports.catalog(g.conn)


@bp.post("/products")
def product_create():
    with g.conn.transaction():
        return services.create_product(g.conn, me(), body()), 201


@bp.patch("/products/<int:pid>")
def product_update(pid: int):
    return services.update_product(g.conn, me(), pid, body())


@bp.get("/suppliers")
def suppliers():
    require(me(), "stock.receive")
    return {"suppliers": g.conn.all("SELECT * FROM suppliers ORDER BY name")}


# -- stock-in & purchases ------------------------------------------------
@bp.post("/stock-in")
def stock_in():
    d = body()
    return services.receive_stock(g.conn, me(), d, client_uuid=d.get("client_uuid")), 201


@bp.get("/purchases")
def purchases():
    require(me(), "stock.receive")
    start = _date_arg("from", services.shop_today() - timedelta(days=30))
    end = _date_arg("to", services.shop_today())
    lo, hi = reports._utc_bounds(start, end)
    return {"purchases": g.conn.all(
        "SELECT pu.*, s.name AS supplier_name, u.full_name AS received_by FROM purchases pu "
        "LEFT JOIN suppliers s ON s.id = pu.supplier_id LEFT JOIN users u ON u.id = pu.user_id "
        "WHERE pu.purchased_at >= ? AND pu.purchased_at < ? ORDER BY pu.purchased_at DESC", (lo, hi))}


# -- counter sales -------------------------------------------------------
@bp.post("/sales")
def sale_create():
    d = body()
    return services.record_sale(g.conn, me(), d, client_uuid=d.get("client_uuid")), 201


@bp.get("/sales")
def sales_list():
    user = me()
    require(user, "pos.sell")
    day = _date_arg("date", services.shop_today())
    lo, hi = reports._utc_bounds(day, day)
    rows = g.conn.all(
        "SELECT s.id, s.receipt_no, s.sold_at, s.total, s.vat_total, s.discount_total, s.payment_method, "
        "s.status, s.stock_short, s.offline, u.full_name AS cashier FROM sales s "
        "LEFT JOIN users u ON u.id = s.user_id WHERE s.sold_at >= ? AND s.sold_at < ? ORDER BY s.sold_at DESC",
        (lo, hi))
    completed = [r for r in rows if r["status"] == "completed"]
    return {"date": day.isoformat(), "sales": rows,
            "summary": {"count": len(completed), "total": sum(r["total"] for r in completed)}}


@bp.get("/sales/<int:sid>")
def sale_get(sid: int):
    require(me(), "pos.sell")
    return services.get_sale(g.conn, sid)


@bp.post("/sales/<int:sid>/void")
def sale_void(sid: int):
    return services.void_sale(g.conn, me(), sid, body().get("reason", ""))


@bp.delete("/sales/<int:sid>")
def sale_delete(sid: int):
    # Sales are never hard-deleted. DELETE is an owner void (and a 403 for staff).
    return services.void_sale(g.conn, me(), sid, request.args.get("reason") or body().get("reason") or "Deleted")


# -- inventory -------------------------------------------------------------
@bp.get("/inventory")
def inventory():
    require(me(), "inventory.view")
    return reports.inventory(g.conn)


@bp.get("/inventory/order-list")
def order_list():
    require(me(), "inventory.view")
    if request.args.get("format") == "csv":
        rows = reports.inventory(g.conn)["low"]
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["product", "generic_name", "status", "stock_units", "base_unit", "reorder_level",
                    "order_qty", "order_unit", "last_buy_price_etb"])
        for r in rows:
            w.writerow([r["name"], r["generic_name"] or "", r["status"], r["stock_units"], r["base_unit"],
                        r["reorder_level"], r["suggested_order_packs"], r["pack_unit"],
                        "" if r["last_buy_price_unit"] is None else f"{r['last_buy_price_unit'] * r['units_per_pack'] / 100:.2f}"])
        return Response(buf.getvalue(), mimetype="text/csv",
                        headers={"Content-Disposition": "attachment; filename=order-list.csv"})
    return {"text": reports.supplier_order_text(g.conn)}


@bp.get("/inventory/push")
def push_queue():
    require(me(), "inventory.view")
    return reports.push_queue(g.conn)


@bp.post("/batches/<int:bid>/push")
def batch_push(bid: int):
    d = body()
    return services.set_push(g.conn, me(), bid, bool(d.get("active")), d.get("discount_bp", 0))


@bp.get("/alerts")
def alerts():
    require(me(), "inventory.view")
    return {"alerts": g.conn.all("SELECT * FROM alerts WHERE resolved = ? ORDER BY created_at DESC LIMIT 100",
                                 (False,))}


@bp.post("/alerts/<int:aid>/resolve")
def alert_resolve(aid: int):
    require(me(), "inventory.view")
    with g.conn.transaction():
        g.conn.execute("UPDATE alerts SET resolved = ? WHERE id = ?", (True, aid))
    return {"ok": True}


# -- finance (owner) -------------------------------------------------------
@bp.get("/finance/overview")
def finance_overview():
    require(me(), "finance.view")
    today = services.shop_today()
    group = request.args.get("group", "day")
    if group not in ("day", "week", "month"):
        raise ServiceError("invalid_field", "group must be day, week or month.")
    start = _date_arg("from", today - timedelta(days=29))
    end = _date_arg("to", today)
    if end < start or (end - start).days > 800:
        raise ServiceError("invalid_field", "Choose a range of up to ~2 years.")
    return reports.finance_overview(g.conn, start, end, group)


@bp.get("/finance/tax")
def finance_tax():
    require(me(), "finance.view")
    period = request.args.get("month") or services.shop_today().strftime("%Y-%m")
    services._check_period(period)
    return reports.tax_month(g.conn, period)


@bp.get("/expenses")
def expenses_list():
    require(me(), "finance.view")
    start = _date_arg("from", services.shop_today() - timedelta(days=30))
    end = _date_arg("to", services.shop_today())
    lo, hi = reports._utc_bounds(start, end)
    return {"expenses": g.conn.all("SELECT * FROM expenses WHERE spent_at >= ? AND spent_at < ? ORDER BY spent_at DESC",
                                   (lo, hi))}


@bp.post("/expenses")
def expenses_add():
    return services.add_expense(g.conn, me(), body()), 201


# -- payroll (owner) -------------------------------------------------------
@bp.get("/employees")
def employees():
    require(me(), "payroll.manage")
    return {"employees": g.conn.all("SELECT * FROM employees ORDER BY active DESC, full_name")}


@bp.post("/employees")
def employee_create():
    return services.upsert_employee(g.conn, me(), body()), 201


@bp.patch("/employees/<int:eid>")
def employee_update(eid: int):
    return services.upsert_employee(g.conn, me(), body(), eid)


@bp.get("/payroll")
def payroll():
    require(me(), "payroll.manage")
    period = request.args.get("period") or services.shop_today().strftime("%Y-%m")
    services._check_period(period)
    return {"period": period, "runs": services.list_payroll(g.conn, period)}


@bp.post("/payroll/generate")
def payroll_generate():
    period = body().get("period") or services.shop_today().strftime("%Y-%m")
    return {"period": period, "runs": services.generate_payroll(g.conn, me(), period)}


@bp.post("/payroll/<int:rid>/pay")
def payroll_pay(rid: int):
    return services.mark_payroll_paid(g.conn, me(), rid)


@bp.get("/payroll/preview")
def payroll_preview():
    require(me(), "payroll.manage")
    try:
        gross = int(request.args.get("gross", "0"))
    except ValueError:
        raise ServiceError("invalid_field", "gross must be santim.")
    from .money import payslip

    return payslip(gross).as_dict()


# -- offline sync ------------------------------------------------------------
@bp.post("/sync")
def sync():
    d = body()
    ops = d.get("ops")
    if not isinstance(ops, list) or len(ops) > 500:
        raise ServiceError("invalid_field", "ops must be a list of up to 500 operations.")
    results = services.apply_sync(g.conn, me(), ops)
    return jsonify(results=results, server_time=services.now_utc().isoformat(timespec="seconds"))
