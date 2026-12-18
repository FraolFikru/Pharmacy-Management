"""Sign-in (username + password or PIN), bearer sessions and role permissions."""
from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone

from .db import Conn

PBKDF2_ITERATIONS = 120_000
SESSION_HOURS = 14          # one long shop day; staff sign in again each morning
MAX_FAILED = 5
LOCK_MINUTES = 5

# What each role may do. Routes and services check permissions, never roles,
# so adding e.g. a "senior pharmacist" later is a one-line change here.
PERMISSIONS: dict[str, set[str]] = {
    "staff": {
        "pos.sell",
        "sale.return",   # staff: today's sales only (services.return_sale)
        "stock.receive",
        "stock.count",
        "inventory.view",
        "push.manage",
        "product.edit_basic",
    },
}
PERMISSIONS["owner"] = PERMISSIONS["staff"] | {
    "sale.void",
    "price.override",
    "margin.override",
    "finance.view",
    "payroll.manage",
    "expense.manage",
    "users.manage",
    "settings.manage",
}


class AuthError(Exception):
    status = 401


class Forbidden(Exception):
    status = 403

    def __init__(self, permission: str, message: str | None = None):
        self.permission = permission
        super().__init__(message or f"Your role cannot do this ({permission}).")


def can(user: dict, permission: str) -> bool:
    return permission in PERMISSIONS.get(user["role"], set())


def require(user: dict, permission: str) -> None:
    if not can(user, permission):
        raise Forbidden(permission)


SECRET_RULE = "Use a PIN of 4–8 digits or a password of at least 6 characters."


def secret_ok(secret: str) -> bool:
    """A sign-in secret is a PIN (4–8 digits) or a password (6–72 characters, any kind)."""
    if secret.isdigit() and 4 <= len(secret) <= 8:
        return True
    return 6 <= len(secret) <= 72 and bool(secret.strip())


def hash_pin(pin: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode(), salt.encode(), PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${digest.hex()}"


def verify_pin(pin: str, stored: str) -> bool:
    try:
        _, iterations, salt, hexdigest = stored.split("$")
    except ValueError:
        return False
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode(), salt.encode(), int(iterations))
    return hmac.compare_digest(digest.hex(), hexdigest)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_ts(v) -> datetime | None:
    if v is None:
        return None
    return datetime.fromisoformat(str(v).replace("Z", "+00:00"))


# The apps a login can open. The owner always gets all three; staff get the
# ones the owner assigned (Owner app -> Settings -> Team logins).
ALL_APPS = ("counter", "inventory", "owner")
STAFF_APPS = ("counter", "inventory")


def parse_apps(raw) -> list[str]:
    """A list or comma string -> the staff apps it names, in a fixed order."""
    items = raw if isinstance(raw, (list, tuple)) else str(raw or "").split(",")
    wanted = {str(a).strip().lower() for a in items}
    return [a for a in STAFF_APPS if a in wanted]


def user_apps(u: dict) -> list[str]:
    if u["role"] == "owner":
        return list(ALL_APPS)
    raw = u["apps"] if "apps" in u.keys() else None
    return parse_apps(raw) if raw is not None else list(STAFF_APPS)


def public_user(u: dict) -> dict:
    return {
        "id": u["id"],
        "username": u["username"],
        "full_name": u["full_name"],
        "role": u["role"],
        "permissions": sorted(PERMISSIONS.get(u["role"], set())),
        "apps": user_apps(u),
    }


def login(conn: Conn, username: str, pin: str) -> dict:
    username = (username or "").strip().lower()
    user = conn.one("SELECT * FROM users WHERE username = ?", (username,))
    if not user or not user["active"]:
        raise AuthError("Wrong username or password.")
    locked = _parse_ts(user["locked_until"])
    if locked and locked > _now():
        raise AuthError("Too many wrong tries. Try again in a few minutes.")
    if not verify_pin(pin or "", user["pin_hash"]):
        failed = user["failed_attempts"] + 1
        lock = _now() + timedelta(minutes=LOCK_MINUTES) if failed >= MAX_FAILED else None
        with conn.transaction():  # commit the failed-attempt counter before refusing the sign-in
            conn.execute(
                "UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?",
                (0 if lock else failed, lock, user["id"]),
            )
        raise AuthError("Wrong username or password.")
    with conn.transaction():
        conn.execute(
            "UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?", (user["id"],)
        )
        token = secrets.token_urlsafe(32)
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
            (_token_hash(token), user["id"], _now(), _now() + timedelta(hours=SESSION_HOURS)),
        )
    return {"token": token, "user": public_user(user)}


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def user_from_token(conn: Conn, token: str | None) -> dict:
    if not token:
        raise AuthError("Please log in.")
    row = conn.one(
        "SELECT u.*, s.expires_at AS session_expires FROM sessions s "
        "JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
        (_token_hash(token),),
    )
    if not row or not row["active"] or _parse_ts(row["session_expires"]) < _now():
        raise AuthError("Session expired. Please log in again.")
    return row


def logout(conn: Conn, token: str) -> None:
    with conn.transaction():
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))
