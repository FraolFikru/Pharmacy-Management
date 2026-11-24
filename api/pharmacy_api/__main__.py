"""Command line: python -m pharmacy_api <command>

    init-db [--seed none|reference|demo]   create tables (+ seed data)
    create-user USERNAME "Full Name" owner|staff PIN
    serve [--host 0.0.0.0] [--port 8000]  run the API (and built web app)

DATABASE_URL picks the engine:
    sqlite:///data/pharmacy.db                (default, shop PC)
    postgresql://user:pass@host/dbname        (cloud, needs psycopg)
"""
from __future__ import annotations

import argparse
import os
import sys

from . import create_app
from .auth import hash_pin
from .db import REPO_ROOT, Database
from .services import now_utc


def _db() -> Database:
    return Database(os.environ.get("DATABASE_URL") or f"sqlite:///{REPO_ROOT / 'data' / 'pharmacy.db'}")


def _bootstrap_owner(conn) -> None:
    """Create the first owner from env vars, for hosts without shell access.

    Set OWNER_USERNAME and OWNER_PIN (4-8 digits). Runs on every boot but only
    creates the user when that username does not already exist, so it is safe to
    leave set. Change the PIN from Settings once you are in.
    """
    username = (os.environ.get("OWNER_USERNAME") or "").strip().lower()
    pin = (os.environ.get("OWNER_PIN") or "").strip()
    if not username or not pin:
        return
    if not (pin.isdigit() and 4 <= len(pin) <= 8):
        print("OWNER_PIN must be 4-8 digits; skipping owner bootstrap")
        return
    if conn.scalar("SELECT id FROM users WHERE username = ?", (username,)):
        print(f"owner '{username}' already exists")
        return
    with conn.transaction():
        conn.execute(
            "INSERT INTO users (username, full_name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (username, os.environ.get("OWNER_NAME") or username.title(), "owner", hash_pin(pin), True, now_utc()))
    print(f"created owner '{username}' from OWNER_USERNAME/OWNER_PIN")


def cmd_init(args) -> None:
    db = _db()
    conn = db.connect()
    db.init_schema(conn)
    if args.seed != "none" and conn.scalar("SELECT COUNT(*) FROM products"):
        # Safe to run on every deploy: never re-seed a database that has data.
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
    if not (args.pin.isdigit() and 4 <= len(args.pin) <= 8):
        sys.exit("PIN must be 4–8 digits")
    db = _db()
    conn = db.connect()
    with conn.transaction():
        conn.execute(
            "INSERT INTO users (username, full_name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (args.username.lower(), args.full_name, args.role, hash_pin(args.pin), True, now_utc()))
    conn.close()
    print(f"created {args.role} {args.username}")


def cmd_serve(args) -> None:
    app = create_app()
    app.run(host=args.host, port=args.port, debug=False)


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
    u.add_argument("pin")
    u.set_defaults(fn=cmd_create_user)
    s = sub.add_parser("serve")
    s.add_argument("--host", default="0.0.0.0")
    s.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8000)))
    s.set_defaults(fn=cmd_serve)
    args = p.parse_args(argv)
    args.fn(args)


if __name__ == "__main__":
    main()
