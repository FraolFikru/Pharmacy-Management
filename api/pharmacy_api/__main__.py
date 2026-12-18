"""Command line: python -m pharmacy_api <command>

    init-db [--seed none|reference|demo]   create tables (+ seed data)
    create-user USERNAME "Full Name" owner|staff PASSWORD_OR_PIN
    serve [--host 0.0.0.0] [--port 8000]  run the API with uvicorn

DATABASE_URL picks the engine:
    sqlite:///data/pharmacy.db                (default, shop PC)
    postgresql://user:pass@host/dbname        (cloud, needs psycopg)
"""
from __future__ import annotations

import argparse
import os
import sys

from . import create_app
from .auth import SECRET_RULE, hash_pin, secret_ok
from .db import REPO_ROOT, Database
from .services import now_utc


def _db() -> Database:
    return Database(os.environ.get("DATABASE_URL") or f"sqlite:///{REPO_ROOT / 'data' / 'pharmacy.db'}")


def _bootstrap_owner(conn) -> None:
    """Owner from OWNER_USERNAME + OWNER_PASSWORD (or OWNER_PIN), for hosts
    without shell access. Same rule as the API's startup: create the owner, or
    set its password / PIN to the env value."""
    from .bootstrap import ensure_owner_from_env
    ensure_owner_from_env(conn)


def cmd_init(args) -> None:
    from .migrate import migrate

    db = _db()
    conn = db.connect()
    migrate(conn, db)
    if args.seed != "none" and conn.scalar("SELECT COUNT(*) FROM products"):
        # Safe on every deploy: a database that already has data is never re-seeded.
        _bootstrap_owner(conn)
        print(f"database ready ({db.dialect}); already has data, seeds skipped")
        conn.close()
        return
    if args.seed in ("reference", "demo"):
        db.run_seed(conn, "010_reference.sql")
    if args.seed == "demo":
        db.run_seed(conn, "020_demo.sql")
    _bootstrap_owner(conn)
    conn.close()
    print(f"database ready ({db.dialect}), seed={args.seed}")


def cmd_create_user(args) -> None:
    if args.role not in ("owner", "staff"):
        sys.exit("role must be owner or staff")
    if not secret_ok(args.pin):
        sys.exit(SECRET_RULE)
    db = _db()
    conn = db.connect()
    with conn.transaction():
        conn.execute(
            "INSERT INTO users (username, full_name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (args.username.lower(), args.full_name, args.role, hash_pin(args.pin), True, now_utc()))
    conn.close()
    print(f"created {args.role} {args.username}")


def cmd_serve(args) -> None:
    import uvicorn

    uvicorn.run(create_app(), host=args.host, port=args.port)


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="pharmacy_api")
    sub = p.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("init-db")
    i.add_argument("--seed", choices=["none", "reference", "demo"], default="reference")
    i.set_defaults(fn=cmd_init)
    u = sub.add_parser("create-user")
    u.add_argument("username")
    u.add_argument("full_name")
    u.add_argument("role")
    u.add_argument("pin", help="PIN (4–8 digits) or password (6+ characters)")
    u.set_defaults(fn=cmd_create_user)
    s = sub.add_parser("serve")
    s.add_argument("--host", default="0.0.0.0")
    s.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8000)))
    s.set_defaults(fn=cmd_serve)
    args = p.parse_args(argv)
    args.fn(args)


if __name__ == "__main__":
    main()
