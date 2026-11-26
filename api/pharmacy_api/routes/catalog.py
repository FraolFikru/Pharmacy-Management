"""Products, suppliers, stock-in and purchases."""
from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter

from .. import reports, services
from . import Conn, Depends, Request, current_user, date_arg, get_conn, json_body, need

router = APIRouter(tags=["catalog"])


@router.get("/catalog")
def catalog(_: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    return reports.catalog(conn)


@router.post("/products", status_code=201)
def product_create(user: dict = Depends(current_user), d: dict = Depends(json_body),
                   conn: Conn = Depends(get_conn)):
    with conn.transaction():
        return services.create_product(conn, user, d)


@router.patch("/products/{pid}")
def product_update(pid: int, user: dict = Depends(current_user), d: dict = Depends(json_body),
                   conn: Conn = Depends(get_conn)):
    return services.update_product(conn, user, pid, d)


@router.get("/suppliers")
def suppliers(_: dict = Depends(need("stock.receive")), conn: Conn = Depends(get_conn)):
    return {"suppliers": conn.all("SELECT * FROM suppliers ORDER BY name")}


@router.post("/stock-in", status_code=201)
def stock_in(user: dict = Depends(current_user), d: dict = Depends(json_body), conn: Conn = Depends(get_conn)):
    return services.receive_stock(conn, user, d, client_uuid=d.get("client_uuid"))


@router.get("/purchases")
def purchases(request: Request, _: dict = Depends(need("stock.receive")), conn: Conn = Depends(get_conn)):
    start = date_arg(request, "from", services.shop_today() - timedelta(days=30))
    end = date_arg(request, "to", services.shop_today())
    lo, hi = reports._utc_bounds(start, end)
    return {"purchases": conn.all(
        "SELECT pu.*, s.name AS supplier_name, u.full_name AS received_by FROM purchases pu "
        "LEFT JOIN suppliers s ON s.id = pu.supplier_id LEFT JOIN users u ON u.id = pu.user_id "
        "WHERE pu.purchased_at >= ? AND pu.purchased_at < ? ORDER BY pu.purchased_at DESC", (lo, hi))}
