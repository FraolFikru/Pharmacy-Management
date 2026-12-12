"""Bring any database up to date. Safe to run on every start (like SEER's migrate.py).

    1. columns added to tables that already exist
    2. the schema file again (every statement is IF NOT EXISTS), for new tables
    3. reference data: the EFDA medicine list, loaded once

An empty database gets the whole schema in step 2.
"""
from __future__ import annotations

import json

from .db import DB_DIR, Conn, Database

LMCP_FILE = DB_DIR / "reference" / "lmcp.json"

# (table, column, type) added after the first release.
ADDED_COLUMNS: list[tuple[str, str, str]] = [
    ("products", "reference_id", "BIGINT"),
    ("users", "apps", "TEXT NOT NULL DEFAULT 'counter,inventory'"),
    ("expenses", "item", "TEXT"),
    ("expenses", "payment_method", "TEXT"),
]


def _columns(conn: Conn, table: str) -> set[str] | None:
    """Column names of a table, or None if the table doesn't exist."""
    if conn.dialect == "sqlite":
        rows = conn.all(f"PRAGMA table_info({table})")
        return {r["name"] for r in rows} if rows else None
    rows = conn.all("SELECT column_name FROM information_schema.columns WHERE table_name = ?", (table,))
    return {r["column_name"] for r in rows} if rows else None


def add_columns(conn: Conn) -> None:
    for table, column, kind in ADDED_COLUMNS:
        cols = _columns(conn, table)
        if cols is None or column in cols:
            continue
        sql_type = "INTEGER" if conn.dialect == "sqlite" and kind == "BIGINT" else kind
        with conn.transaction():
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}")


def load_reference_medicines(conn: Conn) -> int:
    """Load the LMCP once. Returns the number of rows added (0 if already there)."""
    if conn.scalar("SELECT COUNT(*) FROM reference_medicines"):
        return 0
    rows = json.loads(LMCP_FILE.read_text(encoding="utf-8"))["rows"]
    with conn.transaction():
        conn.executemany(
            "INSERT INTO reference_medicines (section, section_name, chapter, chapter_name, generic, form, "
            "strengths, aware, controlled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [(r["section"], r["section_name"], r["chapter"], r["chapter_name"], r["generic"], r["form"],
              r["strengths"], r["aware"], bool(r["controlled"])) for r in rows])
    return len(rows)


def migrate(conn: Conn, db: Database) -> None:
    add_columns(conn)
    db.init_schema(conn)
    load_reference_medicines(conn)
