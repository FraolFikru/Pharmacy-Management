"""Many pharmacies on one server, each with its own database.

With only DATABASE_URL set, the server runs one pharmacy, exactly as before.
DIRECTORY_URL turns on "many pharmacies" mode:

  DIRECTORY_URL          the list of pharmacies on this server (a small database of its own)
  PHARMACY_DB_TEMPLATE   where a new pharmacy's database is made; {name} is its database name
                           postgresql://user:pass@host/{name}?sslmode=require
                           sqlite:///data/pharmacies/{name}.db
  PHARMACY_DB_ADMIN_URL  a PostgreSQL connection allowed to CREATE DATABASE
                           (default: DIRECTORY_URL, when that is PostgreSQL)
  CONTROL_TOKEN          the key seer-control uses for /internal/... (unset: no /internal)
  DEFAULT_PHARMACY       the pharmacy served on plain /api/... (the first pharmacy's existing
                           websites and PCs). If it isn't on the list yet and DATABASE_URL is
                           set, DATABASE_URL is registered as that pharmacy at start.

Every pharmacy is reached at /p/{code}/api/... . Its code is what its staff type
on a new PC, e.g. 7K2Q-9XMD (dashes, spaces and letter case don't matter).

The controller only ever gets totals and health from here (stats()), never single
sales, customers or patients: those stay in the pharmacy's own database.
"""
from __future__ import annotations

import os
import re
import secrets
import threading
import time
from collections.abc import Mapping
from datetime import date, datetime, time as dtime, timedelta, timezone
from typing import Any

from .auth import SECRET_RULE, hash_pin, secret_ok
from .db import SHOP_TZ, Conn, Database
from .migrate import migrate
from .services import ServiceError, now_utc, shop_today

TABLE = "seer_pharmacies"
STATUSES = ("active", "suspended")
# No 0/O or 1/I/L: a code is read out over the phone and typed on a shop PC.
CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
USERNAME = re.compile(r"[a-z0-9._-]{2,40}")
ENV_NAME = re.compile(r"[A-Z_][A-Z0-9_]{0,63}")


def normalize_code(raw: Any) -> str | None:
    """'7k2q-9xmd' -> '7K2Q9XMD'. None if it can't be a pharmacy code."""
    s = re.sub(r"[\s-]", "", str(raw or "")).upper()
    return s if re.fullmatch(r"[A-Z0-9]{4,20}", s) else None


def display_code(code: str) -> str:
    """'7K2Q9XMD' -> '7K2Q-9XMD' (how a code is shown and printed)."""
    return f"{code[:4]}-{code[4:]}" if len(code) == 8 else code


def new_code() -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))


def _utc_bounds(start: date, end: date) -> tuple[datetime, datetime]:
    lo = datetime.combine(start, dtime(), SHOP_TZ).astimezone(timezone.utc)
    hi = datetime.combine(end + timedelta(days=1), dtime(), SHOP_TZ).astimezone(timezone.utc)
    return lo, hi


def set_owner(conn: Conn, username: str, full_name: str | None, password: str) -> str:
    """Make `username` an active owner of this pharmacy with this password or PIN (creates it if needed)."""
    username = (username or "").strip().lower()
    if not USERNAME.fullmatch(username):
        raise ServiceError("invalid_field", "Username: 2–40 letters, digits, dots, dashes or underscores.")
    if not secret_ok(password or ""):
        raise ServiceError("invalid_field", SECRET_RULE)
    existing = conn.one("SELECT id FROM users WHERE username = ?", (username,))
    with conn.transaction():
        if existing:
            conn.execute(
                "UPDATE users SET pin_hash = ?, role = ?, active = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?",
                (hash_pin(password), "owner", True, existing["id"]))
        else:
            conn.execute(
                "INSERT INTO users (username, full_name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (username, (full_name or "").strip() or username.title(), "owner", hash_pin(password), True, now_utc()))
    return username


def pharmacy_stats(conn: Conn, url: str) -> dict:
    """How a pharmacy is doing, in totals only (money in santim). No names, no single sales."""
    today = shop_today()
    day_lo, day_hi = _utc_bounds(today, today)
    month_lo, _ = _utc_bounds(today.replace(day=1), today)
    week_ago = now_utc() - timedelta(days=7)

    def sales(lo: datetime, hi: datetime) -> dict:
        r = conn.one("SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS total FROM sales "
                     "WHERE status = 'completed' AND sold_at >= ? AND sold_at < ?", (lo, hi))
        returned = conn.scalar("SELECT COALESCE(SUM(total), 0) FROM sale_returns WHERE returned_at >= ? AND returned_at < ?",
                               (lo, hi))
        return {"count": int(r["n"]), "total": int(r["total"]) - int(returned or 0)}

    def latest(sql: str, params: tuple = ()) -> str | None:
        return conn.one(sql, params)["at"]

    users = {r["role"]: int(r["n"]) for r in conn.all(
        "SELECT role, COUNT(*) AS n FROM users WHERE active = ? GROUP BY role", (True,))}
    if conn.dialect == "postgres":
        size = conn.scalar("SELECT pg_database_size(current_database())")
    else:
        path = url[len("sqlite:///"):] if url.startswith("sqlite:///") else ""
        size = sum(os.path.getsize(p) for p in (path, f"{path}-wal") if p and os.path.exists(p)) or None
    return {
        "today": sales(day_lo, day_hi),
        "month": sales(month_lo, day_hi),
        "last_sale_at": latest("SELECT MAX(sold_at) AS at FROM sales WHERE status = 'completed'"),
        "last_sign_in_at": latest("SELECT MAX(created_at) AS at FROM sessions"),
        "last_temperature_at": latest("SELECT MAX(recorded_at) AS at FROM temperature_logs"),
        "offline_sales_today": int(conn.scalar(
            "SELECT COUNT(*) FROM sales WHERE offline = ? AND sold_at >= ? AND sold_at < ?", (True, day_lo, day_hi))),
        "refused_offline_sales_7d": int(conn.scalar(
            "SELECT COUNT(*) FROM sync_ops WHERE status = 'rejected' AND received_at >= ?", (week_ago,))),
        "open_alerts": int(conn.scalar("SELECT COUNT(*) FROM alerts WHERE resolved = ?", (False,))),
        "products": int(conn.scalar("SELECT COUNT(*) FROM products WHERE active = ?", (True,))),
        "owners": users.get("owner", 0),
        "staff": users.get("staff", 0),
        "database_bytes": int(size) if size is not None else None,
    }


class Directory:
    """The list of pharmacies on this server, and a connection to each one's database."""

    CACHE_SECONDS = 15  # how long a lookup is reused: a suspension takes effect within this

    def __init__(self, url: str, template: str | None = None, admin_url: str | None = None,
                 default_code: str | None = None, environ: Mapping[str, str] | None = None):
        self.db = Database(url)
        self.template = template or None
        self.admin_url = admin_url or (url if self.db.dialect == "postgres" else None)
        self.default_code = normalize_code(default_code) if default_code else None
        self.env = environ if environ is not None else os.environ
        self._rows: dict[str, tuple[float, dict | None]] = {}
        self._dbs: dict[str, Database] = {}
        self._lock = threading.RLock()
        conn = self.db.connect()
        try:
            ts = "TIMESTAMPTZ" if conn.dialect == "postgres" else "TEXT"
            conn.executescript(
                f"CREATE TABLE IF NOT EXISTS {TABLE} (\n"
                "    code        TEXT PRIMARY KEY,\n"
                "    name        TEXT NOT NULL,\n"
                "    db_name     TEXT,\n"
                "    db_url_env  TEXT,\n"
                "    status      TEXT NOT NULL DEFAULT 'active',\n"
                f"    created_at  {ts} NOT NULL\n"
                ");")
        finally:
            conn.close()

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None) -> "Directory":
        env = environ if environ is not None else os.environ
        return cls(env["DIRECTORY_URL"], env.get("PHARMACY_DB_TEMPLATE"), env.get("PHARMACY_DB_ADMIN_URL"),
                   env.get("DEFAULT_PHARMACY"), env)

    # ------------------------------------------------------------ the list
    def _query(self, sql: str, params: tuple = ()) -> list[dict]:
        conn = self.db.connect()
        try:
            return conn.all(sql, params)
        finally:
            conn.close()

    def all(self) -> list[dict]:
        return self._query(f"SELECT * FROM {TABLE} ORDER BY created_at, code")

    def find(self, code: Any, fresh: bool = False) -> dict | None:
        code = normalize_code(code)
        if not code:
            return None
        now = time.monotonic()
        hit = self._rows.get(code)
        if hit and not fresh and now - hit[0] < self.CACHE_SECONDS:
            return hit[1]
        rows = self._query(f"SELECT * FROM {TABLE} WHERE code = ?", (code,))
        row = rows[0] if rows else None
        self._rows[code] = (now, row)
        return row

    def require(self, code: Any) -> dict:
        row = self.find(code, fresh=True)
        if not row:
            raise ServiceError("unknown_pharmacy", "There is no pharmacy with this code.", 404)
        return row

    def ping(self) -> None:
        self._query("SELECT 1 AS ok")

    @staticmethod
    def public(row: dict) -> dict:
        return {
            "code": row["code"],
            "display_code": display_code(row["code"]),
            "name": row["name"],
            "status": row["status"],
            "created_at": row["created_at"],
            "database": row["db_name"] or f"env:{row['db_url_env']}",
        }

    def _insert(self, row: dict) -> None:
        conn = self.db.connect()
        try:
            with conn.transaction():
                conn.execute(f"INSERT INTO {TABLE} (code, name, db_name, db_url_env, status, created_at) "
                             "VALUES (?, ?, ?, ?, ?, ?)",
                             (row["code"], row["name"], row["db_name"], row["db_url_env"], "active", now_utc()))
        finally:
            conn.close()
        self._rows.pop(row["code"], None)

    def _update(self, code: str, **fields: Any) -> dict:
        conn = self.db.connect()
        try:
            with conn.transaction():
                for k, v in fields.items():
                    conn.execute(f"UPDATE {TABLE} SET {k} = ? WHERE code = ?", (v, code))
        finally:
            conn.close()
        self._rows.pop(code, None)
        return self.require(code)

    def _unused_code(self) -> str:
        for _ in range(20):
            code = new_code()
            if not self.find(code, fresh=True):
                return code
        raise ServiceError("code_failed", "Couldn't find a free pharmacy code. Try again.", 500)

    # ------------------------------------------------------------ databases
    def url_for(self, row: dict) -> str:
        if row.get("db_url_env"):
            url = self.env.get(row["db_url_env"])
            if not url:
                raise ServiceError("pharmacy_unavailable",
                                   f"This pharmacy's database setting ({row['db_url_env']}) is missing on the server.", 503)
            return url
        if not self.template:
            raise ServiceError("not_configured", "PHARMACY_DB_TEMPLATE is not set on this server.", 503)
        return self.template.replace("{name}", row["db_name"])

    def database(self, row: dict) -> Database:
        """The pharmacy's database, brought up to date the first time this server uses it."""
        code = row["code"]
        db = self._dbs.get(code)
        if db is not None:
            return db
        with self._lock:
            db = self._dbs.get(code)
            if db is None:
                db = Database(self.url_for(row))
                conn = db.connect()
                try:
                    migrate(conn, db)
                finally:
                    conn.close()
                self._dbs[code] = db
        return db

    def connect(self, code: Any) -> Conn:
        """A connection for one request: to the pharmacy in the address, or the default pharmacy."""
        wanted = normalize_code(code) if code else self.default_code
        if not wanted:
            raise ServiceError("pharmacy_required", "Which pharmacy? Use the pharmacy's own address (…/p/CODE/api).", 404)
        row = self.find(wanted)
        if not row:
            raise ServiceError("unknown_pharmacy", "There is no pharmacy with this code.", 404)
        if row["status"] != "active":
            raise ServiceError("pharmacy_suspended",
                               "This pharmacy's SEER account is suspended. Please contact SEER.", 403)
        return self.database(row).connect()

    def connect_any(self, code: Any) -> tuple[dict, Conn]:
        """For the controller: a connection even to a suspended pharmacy."""
        row = self.require(code)
        return row, self.database(row).connect()

    def _create_database(self, name: str) -> None:
        if not self.template:
            raise ServiceError("not_configured", "PHARMACY_DB_TEMPLATE is not set on this server.", 503)
        target = Database(self.template.replace("{name}", name))
        if target.dialect == "sqlite":
            return  # the file is made on the first connection
        import psycopg
        from psycopg import sql

        admin = self.admin_url or self.template.replace("{name}", "postgres")
        with psycopg.connect(admin, autocommit=True) as c:
            if not c.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone():
                c.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))

    # ------------------------------------------------------------ what the controller does
    def create(self, name: str, owner_username: str, owner_password: str, owner_full_name: str | None = None,
               code: Any = None) -> dict:
        """A new pharmacy: its own database with the starter catalog, its name, and its owner login."""
        name = (name or "").strip()
        if not name or len(name) > 120:
            raise ServiceError("invalid_field", "Give the pharmacy a name (up to 120 characters).")
        if not USERNAME.fullmatch((owner_username or "").strip().lower()):
            raise ServiceError("invalid_field", "Owner username: 2–40 letters, digits, dots, dashes or underscores.")
        if not secret_ok(owner_password or ""):
            raise ServiceError("invalid_field", SECRET_RULE)
        if code not in (None, ""):
            wanted = normalize_code(code)
            if not wanted:
                raise ServiceError("invalid_field", "A pharmacy code is 4–20 letters and digits.")
            if self.find(wanted, fresh=True):
                raise ServiceError("code_taken", "That code is already used by another pharmacy.", 409)
            code = wanted
        else:
            code = self._unused_code()
        row = {"code": code, "name": name, "db_name": f"pharmacy_{code.lower()}", "db_url_env": None}
        self._create_database(row["db_name"])
        db = Database(self.url_for(row))
        conn = db.connect()
        try:
            migrate(conn, db)
            if not conn.scalar("SELECT COUNT(*) FROM products"):
                db.run_seed(conn, "010_reference.sql")
            with conn.transaction():
                conn.execute("UPDATE settings SET value = ? WHERE key = 'shop_name'", (name,))
            set_owner(conn, owner_username, owner_full_name, owner_password)
        finally:
            conn.close()
        self._insert(row)
        with self._lock:
            self._dbs[code] = db
        return self.public(self.require(code))

    def adopt(self, db_url_env: str, code: Any = None, name: str | None = None) -> dict:
        """Put a pharmacy that already has a database (the first pharmacy) on the list."""
        env = (db_url_env or "").strip()
        if not ENV_NAME.fullmatch(env):
            raise ServiceError("invalid_field", "Give the server setting that holds the database address, e.g. DATABASE_URL.")
        if not self.env.get(env):
            raise ServiceError("invalid_field", f"{env} is not set on this server.")
        wanted = normalize_code(code) if code not in (None, "") else None
        if code not in (None, "") and not wanted:
            raise ServiceError("invalid_field", "A pharmacy code is 4–20 letters and digits.")
        for other in self.all():
            if other["db_url_env"] == env:
                if wanted in (None, other["code"]):
                    return self.public(other)  # already on the list (e.g. registered at start)
                raise ServiceError("already_listed", f"That database is already pharmacy {display_code(other['code'])}.", 409)
        if wanted and self.find(wanted, fresh=True):
            raise ServiceError("code_taken", "That code is already used by another pharmacy.", 409)
        db = Database(self.env[env])
        conn = db.connect()
        try:
            migrate(conn, db)
            shop = conn.scalar("SELECT value FROM settings WHERE key = 'shop_name'")
        finally:
            conn.close()
        row = {"code": wanted or self._unused_code(), "name": ((name or "").strip() or shop or "Pharmacy")[:120],
               "db_name": None, "db_url_env": env}
        self._insert(row)
        return self.public(self.require(row["code"]))

    def adopt_default_from_env(self) -> None:
        """At start: DEFAULT_PHARMACY + DATABASE_URL = the first pharmacy keeps working on /api/... ."""
        if not self.default_code or not self.env.get("DATABASE_URL") or self.find(self.default_code, fresh=True):
            return
        try:
            self.adopt("DATABASE_URL", self.default_code)
        except Exception:
            if not self.find(self.default_code, fresh=True):  # another worker may have just done it
                raise

    def set_status(self, code: Any, status: str) -> dict:
        row = self.require(code)
        if status not in STATUSES:
            raise ServiceError("invalid_field", "Status must be active or suspended.")
        return self.public(self._update(row["code"], status=status))

    def rename(self, code: Any, name: str) -> dict:
        row = self.require(code)
        name = (name or "").strip()
        if not name or len(name) > 120:
            raise ServiceError("invalid_field", "Give the pharmacy a name (up to 120 characters).")
        return self.public(self._update(row["code"], name=name))

    def set_owner_password(self, code: Any, password: str, username: str | None = None) -> dict:
        """Give the owner a new password or PIN (and unlock it), when they can't get in."""
        row, conn = self.connect_any(code)
        try:
            if not username:
                owner = conn.one("SELECT username FROM users WHERE role = 'owner' ORDER BY active DESC, id LIMIT 1")
                if not owner:
                    raise ServiceError("no_owner", "This pharmacy has no owner login yet: give a username.")
                username = owner["username"]
            return {"code": row["code"], "username": set_owner(conn, username, None, password)}
        finally:
            conn.close()

    def stats(self, code: Any) -> dict:
        row, conn = self.connect_any(code)
        try:
            return pharmacy_stats(conn, self.url_for(row))
        finally:
            conn.close()
