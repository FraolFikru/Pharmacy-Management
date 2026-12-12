"""Owner money views: Buy / Sell chart, tax, expenses."""
from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter
from fastapi.responses import Response

from .. import reports, services, transactions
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


def _transactions(request: Request, conn: Conn) -> dict:
    today = services.shop_today()
    start = date_arg(request, "from", today - timedelta(days=29))
    end = date_arg(request, "to", today)
    if end < start or (end - start).days > 800:
        raise ServiceError("invalid_field", "Choose a range of up to ~2 years.")
    kind = request.query_params.get("type", "all")
    status = request.query_params.get("status", "all")
    if kind not in ("all", *transactions.TYPES):
        raise ServiceError("invalid_field", "type must be all, sale, purchase or expense.")
    if status not in ("all", *transactions.STATUSES):
        raise ServiceError("invalid_field", "status must be all, completed, void, paid or credit.")
    return transactions.list_transactions(conn, start, end, kind=kind, status=status,
                                          q=request.query_params.get("q", ""))


@router.get("/finance/transactions")
def finance_transactions(request: Request, _: dict = Depends(need("finance.view")), conn: Conn = Depends(get_conn)):
    """Every sale, stock-in and expense in the range, newest first."""
    return _transactions(request, conn)


@router.get("/finance/transactions/export")
def finance_transactions_export(request: Request, _: dict = Depends(need("finance.view")),
                                conn: Conn = Depends(get_conn)):
    """The same list as an Excel file. `ids` (comma list) keeps only the rows ticked on screen."""
    data = _transactions(request, conn)
    ids = {i.strip() for i in request.query_params.get("ids", "").split(",") if i.strip()}
    if ids:
        data["rows"] = [r for r in data["rows"] if r["id"] in ids]
        data["totals"] = transactions.totals(data["rows"])
    name = f"SEER-transactions-{data['start']}-to-{data['end']}.xlsx"
    return Response(transactions.to_xlsx(data),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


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
    rows = conn.all(
        "SELECT e.*, u.full_name AS by_name FROM expenses e LEFT JOIN users u ON u.id = e.user_id "
        "WHERE e.spent_at >= ? AND e.spent_at < ? ORDER BY e.spent_at DESC, e.id DESC", (lo, hi))
    return {"expenses": rows, "items": services.EXPENSE_ITEMS, "start": start.isoformat(), "end": end.isoformat()}


@router.post("/expenses", status_code=201)
def expenses_add(user: dict = Depends(current_user), d: dict = Depends(json_body), conn: Conn = Depends(get_conn)):
    return services.add_expense(conn, user, d)


@router.delete("/expenses/{expense_id}")
def expenses_delete(expense_id: int, user: dict = Depends(current_user), conn: Conn = Depends(get_conn)):
    services.delete_expense(conn, user, expense_id)
    return {"ok": True}
