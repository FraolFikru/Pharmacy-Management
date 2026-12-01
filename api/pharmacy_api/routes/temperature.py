"""Storage temperature log: record readings, see what's due, set the check times."""
from __future__ import annotations

from fastapi import APIRouter

from .. import temperature
from ..services import ServiceError
from . import Conn, Depends, Request, get_conn, json_body, need

router = APIRouter(prefix="/temperature", tags=["temperature"])


@router.get("/status")
def status(_: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    """Light: for the reminder banner in the Counter and Inventory apps."""
    return temperature.status(conn)


@router.get("")
def log(request: Request, _: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    try:
        days = max(1, min(int(request.query_params.get("days", 14)), 92))
    except ValueError:
        raise ServiceError("invalid_field", "days must be a number.")
    return {"status": temperature.status(conn), **temperature.history(conn, days)}


@router.post("", status_code=201)
def record(user: dict = Depends(need("inventory.view")), d: dict = Depends(json_body),
           conn: Conn = Depends(get_conn)):
    rows = temperature.record(conn, user, d)
    return {"recorded": rows, "status": temperature.status(conn)}


@router.patch("/schedule")
def schedule(user: dict = Depends(need("inventory.view")), d: dict = Depends(json_body),
             conn: Conn = Depends(get_conn)):
    """The pharmacist sets the shop's own check times, e.g. {"times": ["08:00", "14:00"]}."""
    times = temperature.set_schedule(conn, user, d.get("times"))
    return {"times": times, "status": temperature.status(conn)}
