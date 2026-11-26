"""Owner money views: Buy / Sell chart, tax, expenses."""
from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter

from .. import reports, services
from ..services import ServiceError
from . import Conn, Depends, Request, current_user, date_arg, get_conn, json_body, need

router = APIRouter(tags=["finance"])


@router.get("/finance/overview")
def finance_overview(request: Request, _: dict = Depends(need("finance.view")), conn: Conn = Depends(get_conn)):
    today = services.shop_today()
    group = request.query_params.get("group", "day")
    if group not in ("day", "week", "month"):
        raise ServiceError("invalid_field", "group must be day, week or month.")
    start = date_arg(request, "from", today - timedelta(days=29))
    end = date_arg(request, "to", today)
    if end < start or (end - start).days > 800:
        raise ServiceError("invalid_field", "Choose a range of up to ~2 years.")
    return reports.finance_overview(conn, start, end, group)


@router.get("/finance/tax")
def finance_tax(request: Request, _: dict = Depends(need("finance.view")), conn: Conn = Depends(get_conn)):
    period = request.query_params.get("month") or services.shop_today().strftime("%Y-%m")
    services._check_period(period)
    return reports.tax_month(conn, period)


@router.get("/expenses")
def expenses_list(request: Request, _: dict = Depends(need("finance.view")), conn: Conn = Depends(get_conn)):
    start = date_arg(request, "from", services.shop_today() - timedelta(days=30))
    end = date_arg(request, "to", services.shop_today())
    lo, hi = reports._utc_bounds(start, end)
    return {"expenses": conn.all(
        "SELECT * FROM expenses WHERE spent_at >= ? AND spent_at < ? ORDER BY spent_at DESC", (lo, hi))}


@router.post("/expenses", status_code=201)
def expenses_add(user: dict = Depends(current_user), d: dict = Depends(json_body), conn: Conn = Depends(get_conn)):
    return services.add_expense(conn, user, d)
