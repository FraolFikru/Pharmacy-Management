from __future__ import annotations

import os
import sys
import uuid
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pharmacy_api import create_app  # noqa: E402
from pharmacy_api.auth import hash_pin  # noqa: E402
from pharmacy_api.services import now_utc, shop_today  # noqa: E402

OWNER = ("owner1", "1111")
STAFF = ("staff1", "2222")


class _Response:
    """A TestClient response that also answers .get_json(), so the tests read the same as before."""

    def __init__(self, r):
        self._r = r
        self.status_code = r.status_code
        self.headers = r.headers
        self.text = r.text

    def get_json(self):
        return self._r.json()

    def get_data(self, as_text: bool = False):
        return self._r.text if as_text else self._r.content


class Client:
    """FastAPI's TestClient, returning _Response objects."""

    def __init__(self, app):
        self._c = TestClient(app)

    def get(self, url, **kw):
        return _Response(self._c.get(url, **kw))

    def post(self, url, **kw):
        return _Response(self._c.post(url, **kw))

    def patch(self, url, **kw):
        return _Response(self._c.patch(url, **kw))

    def delete(self, url, **kw):
        return _Response(self._c.request("DELETE", url, **kw))


def client_for(app) -> Client:
    return Client(app)


class Api:
    """A test client that sends a bearer token with every request."""

    def __init__(self, client, token: str):
        self.client = client
        self.h = {"Authorization": f"Bearer {token}"}

    def get(self, url, **kw):
        return self.client.get(url, headers=self.h, **kw)

    def post(self, url, json=None):
        return self.client.post(url, headers=self.h, json=json or {})

    def patch(self, url, json=None):
        return self.client.patch(url, headers=self.h, json=json or {})

    def delete(self, url):
        return self.client.delete(url, headers=self.h)


# Set TEST_DATABASE_URL (postgresql://...) to run every test on PostgreSQL, as in
# production (Neon). Each test starts from an empty schema. Unset: SQLite files.
PG_URL = os.environ.get("TEST_DATABASE_URL", "")


def _fresh_database(tmp_path) -> str:
    if not PG_URL:
        return f"sqlite:///{tmp_path / 'test.db'}"
    import psycopg
    with psycopg.connect(PG_URL, autocommit=True) as c:
        c.execute("DROP SCHEMA IF EXISTS public CASCADE")
        c.execute("CREATE SCHEMA public")
    return PG_URL


def _make_app(tmp_path, seeds):
    app = create_app(_fresh_database(tmp_path))
    db = app.state.db
    conn = db.connect()
    for s in seeds:
        db.run_seed(conn, s)
    with conn.transaction():
        for (u, pin), role in ((OWNER, "owner"), (STAFF, "staff")):
            if not conn.scalar("SELECT id FROM users WHERE username = ?", (u,)):
                conn.execute(
                    "INSERT INTO users (username, full_name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (u, u.title(), role, hash_pin(pin), True, now_utc()))
    conn.close()
    return app


@pytest.fixture
def app(tmp_path):
    return _make_app(tmp_path, ["010_reference.sql"])


@pytest.fixture
def demo_app(tmp_path):
    return _make_app(tmp_path, ["010_reference.sql", "020_demo.sql"])


def login(app, creds) -> Api:
    client = client_for(app)
    r = client.post("/api/auth/login", json={"username": creds[0], "pin": creds[1]})
    assert r.status_code == 200, r.get_json()
    return Api(client, r.get_json()["token"])


@pytest.fixture
def owner(app):
    return login(app, OWNER)


@pytest.fixture
def staff(app):
    return login(app, STAFF)


def day(offset: int) -> str:
    return (shop_today() + timedelta(days=offset)).isoformat()


def new_uuid() -> str:
    return str(uuid.uuid4())


def batches_of(app, product_id: int) -> list[dict]:
    conn = app.state.db.connect()
    try:
        return conn.all("SELECT * FROM batches WHERE product_id = ? ORDER BY id", (product_id,))
    finally:
        conn.close()


def scalar(app, sql, params=()):
    conn = app.state.db.connect()
    try:
        return conn.scalar(sql, params)
    finally:
        conn.close()
