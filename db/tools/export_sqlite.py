#!/usr/bin/env python3
"""Generate db/sqlite/001_schema.sql from the PostgreSQL source schema.

The Postgres schema is written with a small set of conventions (see the header
of db/postgres/001_schema.sql) so this conversion stays a handful of mechanical
rewrites. Run it after every schema change and commit both files:

    python db/tools/export_sqlite.py          # write the file
    python db/tools/export_sqlite.py --check  # CI: fail if it is stale
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "postgres" / "001_schema.sql"
DST = ROOT / "sqlite" / "001_schema.sql"

REWRITES: list[tuple[str, str]] = [
    (r"\bBIGSERIAL PRIMARY KEY\b", "INTEGER PRIMARY KEY AUTOINCREMENT"),
    (r"\bTIMESTAMPTZ\b", "TEXT"),
    (r"\bDATE\b(?=[\s,)])", "TEXT"),
    (r"\bBIGINT\b", "INTEGER"),
]

HEADER = """-- =====================================================================
-- GENERATED FILE — do not edit by hand.
-- Source: db/postgres/001_schema.sql
-- Regenerate: python db/tools/export_sqlite.py
-- Timestamps are stored as ISO-8601 UTC text, dates as YYYY-MM-DD text.
-- The API always writes timestamps explicitly, so the CURRENT_TIMESTAMP
-- defaults below are only a fallback for hand-written SQL.
-- =====================================================================

PRAGMA foreign_keys = ON;
"""


def convert(sql: str) -> str:
    # Drop the Postgres header comment block; the export carries its own.
    body = re.sub(r"\A(--[^\n]*\n)+\n?", "", sql)
    for pattern, repl in REWRITES:
        body = re.sub(pattern, repl, body)
    return HEADER + "\n" + body


def main() -> int:
    out = convert(SRC.read_text(encoding="utf-8"))
    if "--check" in sys.argv:
        current = DST.read_text(encoding="utf-8") if DST.exists() else ""
        if current != out:
            print("db/sqlite/001_schema.sql is stale — run db/tools/export_sqlite.py", file=sys.stderr)
            return 1
        print("sqlite export is up to date")
        return 0
    DST.parent.mkdir(parents=True, exist_ok=True)
    DST.write_text(out, encoding="utf-8")
    print(f"wrote {DST.relative_to(ROOT.parent)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
