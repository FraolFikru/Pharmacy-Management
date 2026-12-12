"""Route modules plus the dependencies they share (same pattern as SEER's routes package).

    conn: Conn = Depends(get_conn)             one database connection per request
    user: dict = Depends(current_user)         the signed-in user (401 if not)
    user: dict = Depends(need("finance.view")) signed in AND allowed (403 if not)
    data: dict = Depends(json_body)            the request's JSON object ({} if empty)

Routes stay thin: read the input, check the permission, call services/reports.
"""
from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from datetime import date

from fastapi import Depends, Request

from ..auth import require, user_from_token
from ..db import Conn
from ..services import ServiceError

__all__ = ["Conn", "Depends", "Request", "current_user", "date_arg", "get_conn", "json_body", "need"]


def get_conn(request: Request) -> Iterator[Conn]:
    """One connection per request, closed when the response is done.

    On a server for many pharmacies (pharmacies.py) it is the database of the
    pharmacy in the address (/p/{code}/api/...), or the default pharmacy's for /api/... .
    """
    directory = getattr(request.app.state, "directory", None)
    conn = request.app.state.db.connect() if directory is None else directory.connect(request.path_params.get("pharmacy"))
    try:
        yield conn
    finally:
        conn.close()


def current_user(request: Request, conn: Conn = Depends(get_conn)) -> dict:
    header = request.headers.get("Authorization", "")
    token = header[7:] if header.lower().startswith("bearer ") else None
    return user_from_token(conn, token)


def need(permission: str) -> Callable[..., dict]:
    """Route guard: `user: dict = Depends(need("inventory.view"))`."""

    def guard(user: dict = Depends(current_user)) -> dict:
        require(user, permission)
        return user

    return guard


async def json_body(request: Request) -> dict:
    raw = await request.body()
    if not raw.strip():
        return {}
    try:
        data = json.loads(raw)
    except ValueError:
        raise ServiceError("bad_json", "Request body must be JSON.")
    if not isinstance(data, dict):
        raise ServiceError("bad_json", "Request body must be a JSON object.")
    return data


def date_arg(request: Request, name: str, default: date) -> date:
    v = request.query_params.get(name)
    if not v:
        return default
    try:
        return date.fromisoformat(v)
    except ValueError:
        raise ServiceError("invalid_field", f"{name} must be YYYY-MM-DD.")
