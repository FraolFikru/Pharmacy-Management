"""Health check (the apps call it to wake the server; the host's health check uses it too)."""
from __future__ import annotations

from fastapi import APIRouter, Request

from .. import services
from ..pharmacies import normalize_code

router = APIRouter(tags=["system"])


@router.get("/health")
def health(request: Request):
    # A pharmacy's health: its database answers. The desktop app checks for "today"
    # before it keeps a server address, so only a pharmacy's address passes.
    directory = getattr(request.app.state, "directory", None)
    code = request.path_params.get("pharmacy")
    if directory is not None and not code and not directory.default_code:
        directory.ping()  # a server for many pharmacies, asked without a pharmacy
        return {"ok": True, "pharmacies": True}
    conn = request.app.state.db.connect() if directory is None else directory.connect(code)
    try:
        conn.scalar("SELECT 1")
        body = {"ok": True, "dialect": conn.dialect, "today": services.shop_today().isoformat()}
        if directory is not None:
            # Which pharmacy answered. A PC set up with this server's plain address
            # learns its pharmacy code from this, so it can follow the pharmacy if it moves.
            body["pharmacy"] = normalize_code(code) if code else directory.default_code
        return body
    finally:
        conn.close()
