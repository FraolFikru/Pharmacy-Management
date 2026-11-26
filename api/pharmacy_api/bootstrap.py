"""Startup checks that run before the API serves anything."""
from __future__ import annotations

import os

from .auth import hash_pin, secret_ok, verify_pin
from .db import Conn


def ensure_owner_from_env(conn: Conn) -> None:
    """Make sure the owner from OWNER_USERNAME / OWNER_PASSWORD (or OWNER_PIN) can sign in.

    Runs on app startup so a host without shell access (Render free plan) gets
    its owner login just by setting env vars. If that user already exists, its
    password / PIN is set to the env value and it is made an active owner again,
    so changing the env var is also how the owner gets back in. Idempotent and
    race-safe.
    """
    from .services import now_utc

    username = (os.environ.get("OWNER_USERNAME") or "").strip().lower()
    pin = (os.environ.get("OWNER_PASSWORD") or os.environ.get("OWNER_PIN") or "").strip()
    if not username or not secret_ok(pin):
        return
    try:
        existing = conn.one("SELECT id, pin_hash FROM users WHERE username = ?", (username,))
        if existing:
            if not verify_pin(pin, existing["pin_hash"]):
                with conn.transaction():
                    conn.execute(
                        "UPDATE users SET pin_hash = ?, role = ?, active = ?, failed_attempts = 0, "
                        "locked_until = NULL WHERE id = ?", (hash_pin(pin), "owner", True, existing["id"]))
            return
        with conn.transaction():
            conn.execute(
                "INSERT INTO users (username, full_name, role, pin_hash, active, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (username, os.environ.get("OWNER_NAME") or username.title(), "owner",
                 hash_pin(pin), True, now_utc()))
    except Exception:  # a parallel worker won the race, or schema not ready yet
        if conn.dialect == "postgres":
            conn.raw.rollback()


def has_schema(conn: Conn) -> bool:
    try:
        conn.scalar("SELECT COUNT(*) FROM settings")
        return True
    except Exception:
        if conn.dialect == "postgres":
            conn.raw.rollback()
        return False
