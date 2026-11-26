"""Sign in / out. Everyone signs in with a username and a password or PIN."""
from __future__ import annotations

from fastapi import APIRouter

from .. import auth
from . import Conn, Depends, Request, current_user, get_conn, json_body

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/login")
def login(data: dict = Depends(json_body), conn: Conn = Depends(get_conn)):
    # "password" or "pin": both are checked against the same stored secret.
    secret = data.get("password") if data.get("password") not in (None, "") else data.get("pin", "")
    return auth.login(conn, data.get("username", ""), str(secret))


@router.post("/logout")
def logout(request: Request, conn: Conn = Depends(get_conn)):
    header = request.headers.get("Authorization", "")
    if header.lower().startswith("bearer "):
        auth.logout(conn, header[7:])
    return {"ok": True}


@router.get("/me")
def whoami(user: dict = Depends(current_user)):
    return {"user": auth.public_user(user), "login_required": True}
