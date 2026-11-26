"""Employees and monthly payroll (Ethiopian PAYE + pension)."""
from __future__ import annotations

from fastapi import APIRouter

from .. import services
from ..money import payslip
from ..services import ServiceError
from . import Conn, Depends, Request, current_user, get_conn, json_body, need

router = APIRouter(tags=["payroll"])


@router.get("/employees")
def employees(_: dict = Depends(need("payroll.manage")), conn: Conn = Depends(get_conn)):
    return {"employees": conn.all("SELECT * FROM employees ORDER BY active DESC, full_name")}


@router.post("/employees", status_code=201)
def employee_create(user: dict = Depends(current_user), d: dict = Depends(json_body),
                    conn: Conn = Depends(get_conn)):
    return services.upsert_employee(conn, user, d)


@router.patch("/employees/{eid}")
def employee_update(eid: int, user: dict = Depends(current_user), d: dict = Depends(json_body),
                    conn: Conn = Depends(get_conn)):
    return services.upsert_employee(conn, user, d, eid)


@router.get("/payroll")
def payroll(request: Request, _: dict = Depends(need("payroll.manage")), conn: Conn = Depends(get_conn)):
    period = request.query_params.get("period") or services.shop_today().strftime("%Y-%m")
    services._check_period(period)
    return {"period": period, "runs": services.list_payroll(conn, period)}


@router.post("/payroll/generate")
def payroll_generate(user: dict = Depends(current_user), d: dict = Depends(json_body),
                     conn: Conn = Depends(get_conn)):
    period = d.get("period") or services.shop_today().strftime("%Y-%m")
    return {"period": period, "runs": services.generate_payroll(conn, user, period)}


@router.get("/payroll/preview")
def payroll_preview(request: Request, _: dict = Depends(need("payroll.manage"))):
    try:
        gross = int(request.query_params.get("gross", "0"))
    except ValueError:
        raise ServiceError("invalid_field", "gross must be santim.")
    return payslip(gross).as_dict()


@router.post("/payroll/{rid}/pay")
def payroll_pay(rid: int, user: dict = Depends(current_user), conn: Conn = Depends(get_conn)):
    return services.mark_payroll_paid(conn, user, rid)
