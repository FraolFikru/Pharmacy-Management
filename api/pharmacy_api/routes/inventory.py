"""Inventory & expiry: stock levels, order list, push-to-sell, alerts."""
from __future__ import annotations

import csv
import io
from datetime import timedelta

from fastapi import APIRouter
from fastapi.responses import Response

from .. import reports, services
from . import Conn, Depends, Request, current_user, date_arg, get_conn, json_body, need

router = APIRouter(tags=["inventory"])


@router.get("/inventory")
def inventory(_: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    return reports.inventory(conn)


@router.get("/inventory/order-list")
def order_list(request: Request, _: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    if request.query_params.get("format") == "csv":
        rows = reports.inventory(conn)["low"]
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["product", "generic_name", "status", "stock_units", "base_unit", "reorder_level",
                    "order_qty", "order_unit", "last_buy_price_etb"])
        for r in rows:
            w.writerow([r["name"], r["generic_name"] or "", r["status"], r["stock_units"], r["base_unit"],
                        r["reorder_level"], r["suggested_order_packs"], r["pack_unit"],
                        "" if r["last_buy_price_unit"] is None
                        else f"{r['last_buy_price_unit'] * r['units_per_pack'] / 100:.2f}"])
        return Response(buf.getvalue(), media_type="text/csv",
                        headers={"Content-Disposition": "attachment; filename=order-list.csv"})
    return {"text": reports.supplier_order_text(conn)}


@router.get("/inventory/push")
def push_queue(_: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    return reports.push_queue(conn)


@router.post("/batches/{bid}/push")
def batch_push(bid: int, user: dict = Depends(current_user), d: dict = Depends(json_body),
               conn: Conn = Depends(get_conn)):
    return services.set_push(conn, user, bid, bool(d.get("active")), d.get("discount_bp", 0))


@router.get("/alerts")
def alerts(_: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    return {"alerts": conn.all("SELECT * FROM alerts WHERE resolved = ? ORDER BY created_at DESC LIMIT 100",
                               (False,))}


@router.post("/alerts/{aid}/resolve")
def alert_resolve(aid: int, _: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    with conn.transaction():
        conn.execute("UPDATE alerts SET resolved = ? WHERE id = ?", (True, aid))
    return {"ok": True}


@router.post("/products/{pid}/count")
def product_count(pid: int, user: dict = Depends(current_user), d: dict = Depends(json_body),
                  conn: Conn = Depends(get_conn)):
    """Stock count: {counts: [{batch_id, qty}], reason, note?}."""
    return services.count_stock(conn, user, pid, d)


@router.get("/stock-adjustments")
def stock_adjustments(request: Request, _: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    today = services.shop_today()
    start = date_arg(request, "from", today - timedelta(days=29))
    end = date_arg(request, "to", today)
    if end < start or (end - start).days > 800:
        raise services.ServiceError("invalid_field", "Choose a range of up to ~2 years.")
    return services.stock_adjustments(conn, start, end)


@router.get("/products/{pid}/batches")
def product_batches(pid: int, _: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    """Batches to count: every batch with stock, and the three newest empty ones (for items found)."""
    services.get_product(conn, pid)
    rows = conn.all("SELECT id, batch_no, expiry_date, qty_remaining, buy_price_unit, created_at FROM batches "
                    "WHERE product_id = ? ORDER BY id DESC", (pid,))
    empty = [r for r in rows if r["qty_remaining"] == 0][:3]
    keep = [r for r in rows if r["qty_remaining"] > 0] + empty
    today = services.shop_today().isoformat()
    for r in keep:
        r["expired"] = bool(r["expiry_date"]) and str(r["expiry_date"])[:10] < today
    return {"batches": sorted(keep, key=lambda r: (r["expiry_date"] is None, str(r["expiry_date"] or ""), r["id"]))}
