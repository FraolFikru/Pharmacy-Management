"""Team logins (Owner app → Settings): add, edit, reset password, disable."""
from __future__ import annotations

from fastapi import APIRouter

from .. import auth, services
from ..services import ServiceError
from . import Conn, Depends, get_conn, json_body, need

router = APIRouter(prefix="/users", tags=["users"])


@router.get("")
def users_list(_: dict = Depends(need("users.manage")), conn: Conn = Depends(get_conn)):
    rows = conn.all("SELECT id, username, full_name, role, active, apps FROM users ORDER BY id")
    return {"users": [{**dict(r), "apps": auth.user_apps(r)} for r in rows]}


def _staff_apps(raw) -> str:
    apps = auth.parse_apps(raw)
    if not apps:
        raise ServiceError("invalid_field", "Give this login at least one app: Counter or Inventory.")
    return ",".join(apps)


@router.post("", status_code=201)
def users_create(user: dict = Depends(need("users.manage")), d: dict = Depends(json_body),
                 conn: Conn = Depends(get_conn)):
    pin = str(d.get("password") or d.get("pin") or "")
    if not auth.secret_ok(pin):
        raise ServiceError("invalid_field", auth.SECRET_RULE)
    if d.get("role") not in ("owner", "staff"):
        raise ServiceError("invalid_field", "Role must be owner or staff.")
    username = (d.get("username") or "").strip().lower()
    if not username:
        raise ServiceError("invalid_field", "Username is required.")
    if conn.scalar("SELECT id FROM users WHERE username = ?", (username,)):
        raise ServiceError("duplicate", "That username is taken.", 409)
    apps = _staff_apps(d["apps"]) if d.get("apps") is not None else ",".join(auth.STAFF_APPS)
    with conn.transaction():
        uid = conn.insert(
            "INSERT INTO users (username, full_name, role, pin_hash, active, created_at, apps) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (username, d.get("full_name") or username, d["role"], auth.hash_pin(pin), True, services.now_utc(), apps))
        services.audit(conn, user, "user.create", "user", uid, username=username, role=d["role"], apps=apps)
    return {"id": uid}


@router.patch("/{uid}")
def users_update(uid: int, user: dict = Depends(need("users.manage")), d: dict = Depends(json_body),
                 conn: Conn = Depends(get_conn)):
    with conn.transaction():
        if "pin" in d or "password" in d:
            pin = str(d.get("password") or d.get("pin") or "")
            if not auth.secret_ok(pin):
                raise ServiceError("invalid_field", auth.SECRET_RULE)
            conn.execute("UPDATE users SET pin_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?",
                         (auth.hash_pin(pin), uid))
        if "full_name" in d:
            name = (d.get("full_name") or "").strip()
            if not name:
                raise ServiceError("invalid_field", "Name is required.")
            conn.execute("UPDATE users SET full_name = ? WHERE id = ?", (name, uid))
        if "username" in d:
            username = (d.get("username") or "").strip().lower()
            if not username:
                raise ServiceError("invalid_field", "Username is required.")
            if conn.scalar("SELECT id FROM users WHERE username = ? AND id <> ?", (username, uid)):
                raise ServiceError("duplicate", "That username is taken.", 409)
            conn.execute("UPDATE users SET username = ? WHERE id = ?", (username, uid))
        if "role" in d:
            if d["role"] not in ("owner", "staff"):
                raise ServiceError("invalid_field", "Role must be owner or staff.")
            if uid == user["id"] and d["role"] != "owner":
                raise ServiceError("invalid_field", "You cannot remove your own owner access.")
            conn.execute("UPDATE users SET role = ? WHERE id = ?", (d["role"], uid))
        if "apps" in d:
            conn.execute("UPDATE users SET apps = ? WHERE id = ?", (_staff_apps(d["apps"]), uid))
        if "active" in d:
            if uid == user["id"] and not d["active"]:
                raise ServiceError("invalid_field", "You cannot deactivate yourself.")
            conn.execute("UPDATE users SET active = ? WHERE id = ?", (bool(d["active"]), uid))
            if not d["active"]:
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (uid,))
        services.audit(conn, user, "user.update", "user", uid, fields=sorted(d.keys()))
    return {"ok": True}
