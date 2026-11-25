"""Pharmacy + Cosmetics retail API."""
from __future__ import annotations

import os

from flask import Flask, g, jsonify, request

from .auth import AuthError, Forbidden, user_from_token
from .db import REPO_ROOT, Database
from .services import ServiceError

__all__ = ["create_app"]


def create_app(database_url: str | None = None, *, init: bool = True) -> Flask:
    app = Flask(__name__, static_folder=None)
    url = database_url or os.environ.get("DATABASE_URL") or f"sqlite:///{REPO_ROOT / 'data' / 'pharmacy.db'}"
    db = Database(url)
    app.config["DB"] = db

    # A shared in-memory SQLite (tests) must keep one connection alive.
    keeper = db.connect() if "mode=memory" in url else None
    app.config["DB_KEEPER"] = keeper
    if init:
        conn = keeper or db.connect()
        if not _has_schema(conn):
            db.init_schema(conn)
        ensure_owner_from_env(conn)   # works even if the start command never runs init-db
        if conn is not keeper:
            conn.close()

    @app.before_request
    def _open():
        g.conn = db.connect()
        g.user = None

    @app.teardown_request
    def _close(_exc):
        conn = g.pop("conn", None)
        if conn is not None:
            conn.close()

    @app.after_request
    def _cors(resp):
        # CORS_ORIGIN can be a single origin, a comma list, or "*". An unset or
        # EMPTY value means "allow any" — an empty value must never block every
        # request (a common mistake when the deploy platform creates the var
        # blank). When a specific allow-list is given, reflect the request's
        # origin if it matches, so one server can serve several front-ends.
        configured = (os.environ.get("CORS_ORIGIN") or "*").strip()
        request_origin = request.headers.get("Origin")
        if configured == "*" or not request_origin:
            allow = configured or "*"
        else:
            allowed = {o.strip().rstrip("/") for o in configured.split(",")}
            allow = request_origin if request_origin.rstrip("/") in allowed else next(iter(allowed))
        resp.headers["Access-Control-Allow-Origin"] = allow
        resp.headers["Vary"] = "Origin"
        resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS"
        resp.headers["Access-Control-Max-Age"] = "86400"
        return resp

    @app.errorhandler(AuthError)
    def _auth_err(e):
        return jsonify(error={"code": "unauthorized", "message": str(e)}), 401

    @app.errorhandler(Forbidden)
    def _forbidden(e):
        return jsonify(error={"code": "forbidden", "permission": e.permission, "message": str(e)}), 403

    @app.errorhandler(ServiceError)
    def _service_err(e):
        return jsonify(error={"code": e.code, "message": e.message, **e.extra}), e.status

    from .routes import bp

    app.register_blueprint(bp, url_prefix="/api")

    return app


def ensure_owner_from_env(conn) -> None:
    """Make sure the owner from OWNER_USERNAME / OWNER_PASSWORD (or OWNER_PIN) can sign in.

    Runs on app startup so a host without shell access (Render free plan) gets
    its owner login just by setting env vars. If that user already exists, its
    password / PIN is set to the env value and it is made an active owner again,
    so changing the env var is also how the owner gets back in. Idempotent and
    race-safe.
    """
    from .auth import hash_pin, secret_ok
    from .services import now_utc

    username = (os.environ.get("OWNER_USERNAME") or "").strip().lower()
    pin = (os.environ.get("OWNER_PASSWORD") or os.environ.get("OWNER_PIN") or "").strip()
    if not username or not secret_ok(pin):
        return
    try:
        existing = conn.one("SELECT id, pin_hash FROM users WHERE username = ?", (username,))
        if existing:
            from .auth import verify_pin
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


def _has_schema(conn) -> bool:
    try:
        conn.scalar("SELECT COUNT(*) FROM settings")
        return True
    except Exception:
        if conn.dialect == "postgres":
            conn.raw.rollback()
        return False


def current_user() -> dict:
    if g.user is None:
        header = request.headers.get("Authorization", "")
        token = header[7:] if header.lower().startswith("bearer ") else None
        g.user = user_from_token(g.conn, token)
    return g.user
