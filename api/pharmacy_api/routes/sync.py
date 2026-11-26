"""Idempotent batch of changes (kept for a future offline mode; the apps send changes one by one)."""
from __future__ import annotations

from fastapi import APIRouter

from .. import services
from ..services import ServiceError
from . import Conn, Depends, current_user, get_conn, json_body

router = APIRouter(tags=["sync"])


@router.post("/sync")
def sync(user: dict = Depends(current_user), d: dict = Depends(json_body), conn: Conn = Depends(get_conn)):
    ops = d.get("ops")
    if not isinstance(ops, list) or len(ops) > 500:
        raise ServiceError("invalid_field", "ops must be a list of up to 500 operations.")
    results = services.apply_sync(conn, user, ops)
    return {"results": results, "server_time": services.now_utc().isoformat(timespec="seconds")}
