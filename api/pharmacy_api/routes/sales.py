"""Counter sales."""
from __future__ import annotations

from fastapi import APIRouter

from .. import reports, services
from . import Conn, Depends, Request, current_user, date_arg, get_conn, json_body, need

router = APIRouter(prefix="/sales", tags=["sales"])


@router.post("", status_code=201)
def sale_create(user: dict = Depends(current_user), d: dict = Depends(json_body), conn: Conn = Depends(get_conn)):
    return services.record_sale(conn, user, d, client_uuid=d.get("client_uuid"))


@router.get("")
def sales_list(request: Request, _: dict = Depends(need("pos.sell")), conn: Conn = Depends(get_conn)):
    day = date_arg(request, "date", services.shop_today())
    lo, hi = reports._utc_bounds(day, day)
    rows = conn.all(
        "SELECT s.id, s.receipt_no, s.sold_at, s.total, s.vat_total, s.discount_total, s.payment_method, "
        "s.status, s.stock_short, s.offline, u.full_name AS cashier FROM sales s "
        "LEFT JOIN users u ON u.id = s.user_id WHERE s.sold_at >= ? AND s.sold_at < ? ORDER BY s.sold_at DESC",
        (lo, hi))
    completed = [r for r in rows if r["status"] == "completed"]
    return {"date": day.isoformat(), "sales": rows,
            "summary": {"count": len(completed), "total": sum(r["total"] for r in completed)}}


@router.get("/{sid}")
def sale_get(sid: int, _: dict = Depends(need("pos.sell")), conn: Conn = Depends(get_conn)):
    return services.get_sale(conn, sid)


@router.post("/{sid}/void")
def sale_void(sid: int, user: dict = Depends(current_user), d: dict = Depends(json_body),
              conn: Conn = Depends(get_conn)):
    return services.void_sale(conn, user, sid, d.get("reason", ""))


@router.delete("/{sid}")
def sale_delete(sid: int, request: Request, user: dict = Depends(current_user), d: dict = Depends(json_body),
                conn: Conn = Depends(get_conn)):
    # Sales are never hard-deleted. DELETE is an owner void (and a 403 for staff).
    reason = request.query_params.get("reason") or d.get("reason") or "Deleted"
    return services.void_sale(conn, user, sid, reason)
