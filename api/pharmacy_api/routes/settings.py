"""Shop rules (Owner app → Settings)."""
from __future__ import annotations

from fastapi import APIRouter

from .. import services
from ..services import ServiceError
from . import Conn, Depends, current_user, get_conn, json_body, need

router = APIRouter(prefix="/settings", tags=["settings"])


def _all(conn: Conn) -> dict:
    stored = {r["key"]: r["value"] for r in conn.all("SELECT key, value FROM settings")}
    return {"settings": {**services.DEFAULT_SETTINGS, **stored}}


@router.get("")
def settings_get(_: dict = Depends(current_user), conn: Conn = Depends(get_conn)):
    return _all(conn)


@router.patch("")
def settings_patch(user: dict = Depends(need("settings.manage")), d: dict = Depends(json_body),
                   conn: Conn = Depends(get_conn)):
    with conn.transaction():
        for k, v in d.items():
            if k not in services.DEFAULT_SETTINGS:
                raise ServiceError("invalid_field", f"Unknown setting {k}.")
            conn.execute("DELETE FROM settings WHERE key = ?", (k,))
            conn.execute("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)",
                         (k, str(v), services.now_utc()))
        services.audit(conn, user, "settings.update", **{k: str(v) for k, v in d.items()})
    return _all(conn)
