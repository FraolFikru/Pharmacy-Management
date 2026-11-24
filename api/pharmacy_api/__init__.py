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
        origin = os.environ.get("CORS_ORIGIN", "*")
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS"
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

    dist = Path(web_dist or os.environ.get("WEB_DIST") or REPO_ROOT / "apps" / "web" / "dist")
    if dist.is_dir():
        # Single-process shop install: the API also serves the built web app.
        @app.get("/", defaults={"path": ""})
        @app.get("/<path:path>")
        def _spa(path: str):
            target = dist / path
            if path and target.is_file():
                return send_from_directory(dist, path)
            return send_from_directory(dist, "index.html")

    return app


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
