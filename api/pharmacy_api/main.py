"""SEER Pharmacy API — one backend for the Counter, Inventory and Owner apps.

    pip install -r api/requirements.txt
    DATABASE_URL=postgresql://…  uvicorn pharmacy_api.main:app --app-dir api
    # laptop / tests: DATABASE_URL defaults to sqlite:///data/pharmacy.db

All money in requests and responses is integer santim (100 = 1 ETB).
Errors always come back as {"error": {"code": …, "message": …}}.
"""
from __future__ import annotations

import os
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from .auth import AuthError, Forbidden
from .bootstrap import ensure_owner_from_env
from .migrate import migrate
from .db import REPO_ROOT, Database
from .pharmacies import Directory
from .routes import (auth_routes, catalog, finance, internal, inventory, payroll, reference, sales, settings, sync,
                     system, temperature, users)
from .services import ServiceError

ROUTERS = (system, auth_routes, users, settings, catalog, reference, sales, inventory, temperature, finance, payroll,
           sync)


def _error(status: int, code: str, message: str, **extra: Any) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message, **extra}})


def _cors_origins() -> list[str]:
    # CORS_ORIGIN can be "*", one address, or a comma list. Unset or EMPTY means
    # "allow any": an empty value must never block every request (a common
    # mistake when the host creates the variable blank). Auth is a Bearer token,
    # not cookies, so "*" is safe.
    configured = (os.environ.get("CORS_ORIGIN") or "*").strip() or "*"
    if configured == "*":
        return ["*"]
    return [o.strip().rstrip("/") for o in configured.split(",") if o.strip()]


def create_app(database_url: str | None = None, *, init: bool = True, directory: Directory | None = None,
               control_token: str | None = None) -> FastAPI:
    """One pharmacy (DATABASE_URL), or many pharmacies with a database each (DIRECTORY_URL, see pharmacies.py)."""
    if directory is None and database_url is None and os.environ.get("DIRECTORY_URL"):
        directory = Directory.from_env()

    app = FastAPI(title="SEER Pharmacy API", version="2.0.0")
    app.state.directory = directory
    app.state.db_keeper = None
    if directory is not None:
        app.state.db = None
        app.state.control_token = control_token if control_token is not None else (os.environ.get("CONTROL_TOKEN") or None)
        if init:
            directory.adopt_default_from_env()
            if directory.default_code and directory.find(directory.default_code, fresh=True):
                # OWNER_USERNAME / OWNER_PASSWORD keep working for the first pharmacy, as before
                conn = directory.connect(directory.default_code)
                try:
                    ensure_owner_from_env(conn)
                finally:
                    conn.close()
    else:
        url = database_url or os.environ.get("DATABASE_URL") or f"sqlite:///{REPO_ROOT / 'data' / 'pharmacy.db'}"
        db = Database(url)
        # A shared in-memory SQLite (tests) must keep one connection alive.
        keeper = db.connect() if "mode=memory" in url else None
        if init:
            conn = keeper or db.connect()
            migrate(conn, db)             # creates the schema on an empty database, then anything added since
            ensure_owner_from_env(conn)   # works even if the start command never runs init-db
            if conn is not keeper:
                conn.close()
        app.state.db = db
        app.state.db_keeper = keeper

    app.add_middleware(CORSMiddleware, allow_origins=_cors_origins(),
                       allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
                       allow_headers=["Authorization", "Content-Type"], max_age=86400)
    app.add_middleware(GZipMiddleware, minimum_size=2000)   # the catalog is the big one

    @app.exception_handler(AuthError)
    async def _auth_error(_: Request, exc: AuthError) -> JSONResponse:
        return _error(401, "unauthorized", str(exc))

    @app.exception_handler(Forbidden)
    async def _forbidden(_: Request, exc: Forbidden) -> JSONResponse:
        return _error(403, "forbidden", str(exc), permission=exc.permission)

    @app.exception_handler(ServiceError)
    async def _service_error(_: Request, exc: ServiceError) -> JSONResponse:
        return _error(exc.status, exc.code, exc.message, **exc.extra)

    @app.exception_handler(RequestValidationError)
    async def _bad_request(_: Request, exc: RequestValidationError) -> JSONResponse:
        # e.g. /api/sales/abc where a number is expected
        return _error(400, "invalid_field", "Some of the values sent are not valid.")

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "error")
        return _error(exc.status_code, code, str(exc.detail))

    @app.get("/", include_in_schema=False)
    def _docs_redirect():
        return RedirectResponse(url="/docs")

    for r in ROUTERS:
        app.include_router(r.router, prefix="/api")
    if directory is not None:
        # Every pharmacy at /p/{code}/api/...; plain /api/... is the default pharmacy (DEFAULT_PHARMACY).
        for r in ROUTERS:
            app.include_router(r.router, prefix="/p/{pharmacy}/api", include_in_schema=False)
        if app.state.control_token:
            app.include_router(internal.router)
    return app


_app: FastAPI | None = None


def __getattr__(name: str) -> Any:
    # `uvicorn pharmacy_api.main:app` builds the app on first use, so importing
    # this module (tests, the CLI) never touches the default database.
    global _app
    if name == "app":
        if _app is None:
            _app = create_app()
        return _app
    raise AttributeError(name)
