"""Pharmacy + Cosmetics retail API."""
from __future__ import annotations

import os
from pathlib import Path

from flask import Flask, g, jsonify, request, send_from_directory

from .auth import AuthError, Forbidden, user_from_token
from .db import REPO_ROOT, Database
from .services import ServiceError

__all__ = ["create_app"]


def create_app(database_url: str | None = None, *, init: bool = True, web_dist: str | None = None) -> Flask:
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

    # Single-process install: the API also serves the built web app. Look for it
    # in several places so it works whether run from the repo (apps/web/dist) or
    # a trimmed deploy checkout — pharmacy_api/webapp ships inside the package and
    # is always present, so it is the reliable default on Render.
    pkg_dir = Path(__file__).resolve().parent
    candidates = [web_dist, os.environ.get("WEB_DIST"), pkg_dir / "webapp", REPO_ROOT / "apps" / "web" / "dist"]
    dist = next((Path(c) for c in candidates if c and Path(c).is_dir()), None)
    if dist is not None:
        @app.get("/", defaults={"path": ""})
        @app.get("/<path:path>")
        def _spa(path: str):
            target = dist / path
            if path and target.is_file():
                return send_from_directory(dist, path)
            return send_from_directory(dist, "index.html")

    return app


def ensure_owner_from_env(conn) -> None:
    """Create the first owner from OWNER_USERNAME / OWNER_PIN if it doesn't exist.

    Runs on app startup so a host without shell access (Render free plan) can get
    its first login just by setting env vars. Idempotent and race-safe.
    """
    from .auth import hash_pin
    from .services import now_utc

    username = (os.environ.get("OWNER_USERNAME") or "").strip().lower()
    pin = (os.environ.get("OWNER_PIN") or "").strip()
    if not username or not (pin.isdigit() and 4 <= len(pin) <= 8):
        return
    try:
        if conn.scalar("SELECT id FROM users WHERE username = ?", (username,)):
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


def auth_disabled() -> bool:
    """Login is OFF unless REQUIRE_LOGIN is set truthy. When off, every request
    runs as the shop owner, so the counter opens with no login screen."""
    return os.environ.get("REQUIRE_LOGIN", "").strip().lower() not in ("1", "true", "yes", "on")


def _ambient_owner(conn) -> dict:
    u = conn.one("SELECT * FROM users WHERE role = 'owner' AND active = ? ORDER BY id LIMIT 1", (True,))
    if u:
        return u
    from .auth import hash_pin
    from .services import now_utc
    import secrets
    try:
        with conn.transaction():
            conn.execute(
                "INSERT INTO users (username, full_name, role, pin_hash, active, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                ("owner", "Owner", "owner", hash_pin(secrets.token_hex(8)), True, now_utc()))
    except Exception:
        if conn.dialect == "postgres":
            conn.raw.rollback()
    return conn.one("SELECT * FROM users WHERE role = 'owner' AND active = ? ORDER BY id LIMIT 1", (True,))


def current_user() -> dict:
    if g.user is None:
        if auth_disabled():
            g.user = _ambient_owner(g.conn)
        else:
            header = request.headers.get("Authorization", "")
            token = header[7:] if header.lower().startswith("bearer ") else None
            g.user = user_from_token(g.conn, token)
    return g.user
