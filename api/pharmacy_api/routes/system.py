"""Health check (the apps ping it to wake the server, and Render uses it)."""
from __future__ import annotations

from fastapi import APIRouter

from .. import services
from . import Conn, Depends, get_conn

router = APIRouter(tags=["system"])


@router.get("/health")
def health(conn: Conn = Depends(get_conn)):
    conn.scalar("SELECT 1")
    return {"ok": True, "dialect": conn.dialect, "today": services.shop_today().isoformat()}
