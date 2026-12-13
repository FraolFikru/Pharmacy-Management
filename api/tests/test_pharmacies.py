"""Many pharmacies on one server, each with its own database (pharmacies.py, routes/internal.py).

Runs on SQLite files; with TEST_DATABASE_URL it runs on PostgreSQL and really
creates (and afterwards drops) one database per pharmacy.
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from conftest import PG_URL, _fresh_database, client_for, day

from pharmacy_api import create_app
from pharmacy_api.db import Database
from pharmacy_api.migrate import migrate
from pharmacy_api.pharmacies import CODE_ALPHABET, Directory, display_code, normalize_code, set_owner

TOKEN = "test-control-token"
H = {"Authorization": f"Bearer {TOKEN}"}
PANADOL = 1


def _template(tmp_path) -> str:
    if not PG_URL:
        return f"sqlite:///{tmp_path / 'pharmacies' / '{name}.db'}"
    base, _, last = PG_URL.rpartition("/")          # postgresql://user:pw@host:5432/dbname?query
    _db, q, query = last.partition("?")
    return f"{base}/{{name}}" + (f"?{query}" if q else "")


def _directory_url(tmp_path) -> str:
    return _fresh_database(tmp_path) if PG_URL else f"sqlite:///{tmp_path / 'directory.db'}"


def _drop_pharmacy_databases(directory: Directory) -> None:
    if not PG_URL:
        return
    import psycopg
    from psycopg import sql
    with psycopg.connect(PG_URL, autocommit=True) as c:
        for row in directory.all():
            if row["db_name"]:
                c.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(row["db_name"])))


@pytest.fixture
def server(tmp_path):
    env: dict[str, str] = {}
    directory = Directory(_directory_url(tmp_path), _template(tmp_path), environ=env)
    app = create_app(directory=directory, control_token=TOKEN)
    yield SimpleNamespace(app=app, client=client_for(app), directory=directory, env=env, tmp=tmp_path)
    _drop_pharmacy_databases(directory)


def make(server, name="Abebe Pharmacy", username="owner", password="4321", **extra):
    r = server.client.post("/internal/pharmacies", headers=H, json={
        "name": name, "owner": {"username": username, "password": password, "full_name": f"{name} Owner"}, **extra})
    assert r.status_code == 201, r.get_json()
    return r.get_json()["pharmacy"]


class At:
    """A signed-in client for one pharmacy: /p/{code}/api/..."""

    def __init__(self, server, code, username="owner", password="4321", prefix=None):
        self.c = server.client
        self.base = prefix if prefix is not None else f"/p/{code}/api"
        r = self.c.post(f"{self.base}/auth/login", json={"username": username, "password": password})
        assert r.status_code == 200, r.get_json()
        self.token = r.get_json()["token"]
        self.h = {"Authorization": f"Bearer {self.token}"}

    def get(self, path):
        return self.c.get(self.base + path, headers=self.h)

    def post(self, path, body=None):
        return self.c.post(self.base + path, headers=self.h, json=body or {})


def sell_one(api: At) -> dict:
    r = api.post("/stock-in", {"supplier_id": 1, "invoice_no": "T-1", "payment_method": "cash", "lines": [
        {"product_id": PANADOL, "qty": 1, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(400), "batch_no": "B1"}]})
    assert r.status_code == 201, r.get_json()
    r = api.post("/sales", {"items": [{"product_id": PANADOL, "sell_mode": "unit", "qty": 2}], "payment_method": "cash"})
    assert r.status_code == 201, r.get_json()
    return r.get_json()


def panadol_stock(api: At) -> int:
    return next(p for p in api.get("/catalog").get_json()["products"] if p["id"] == PANADOL)["stock_units"]


# ---------------------------------------------------------------------------
def test_codes_are_easy_to_read_out_and_type():
    assert normalize_code("7k2q-9xmd") == "7K2Q9XMD"
    assert normalize_code(" 7K2Q 9XMD ") == "7K2Q9XMD"
    assert normalize_code("ab") is None and normalize_code("bad/code") is None
    assert display_code("7K2Q9XMD") == "7K2Q-9XMD"
    assert not set("01ILO") & set(CODE_ALPHABET)


def test_only_seer_control_may_use_internal(server):
    assert server.client.get("/internal/pharmacies").status_code == 401
    assert server.client.get("/internal/pharmacies", headers={"Authorization": "Bearer nope"}).status_code == 401
    assert server.client.get("/internal/pharmacies", headers=H).get_json() == {"pharmacies": []}


def test_no_internal_routes_without_a_control_token(tmp_path):
    directory = Directory(_directory_url(tmp_path), _template(tmp_path), environ={})
    app = create_app(directory=directory, control_token="")
    assert client_for(app).get("/internal/pharmacies", headers=H).status_code == 404


def test_each_pharmacy_has_its_own_database(server):
    a = make(server, "Abebe Pharmacy")
    b = make(server, "Betel Pharmacy & Beauty")
    assert a["code"] != b["code"] and len(a["code"]) == 8 and set(a["code"]) <= set(CODE_ALPHABET)
    assert a["display_code"] == f"{a['code'][:4]}-{a['code'][4:]}"
    assert a["database"] == f"pharmacy_{a['code'].lower()}"

    at_a, at_b = At(server, a["code"]), At(server, b["code"])
    assert at_a.get("/settings").get_json()["settings"]["shop_name"] == "Abebe Pharmacy"
    assert at_b.get("/settings").get_json()["settings"]["shop_name"] == "Betel Pharmacy & Beauty"
    assert len(at_b.get("/catalog").get_json()["products"]) > 0  # the starter catalog

    sale = sell_one(at_a)
    assert sale["total"] == 7000
    assert panadol_stock(at_a) == 8 and panadol_stock(at_b) == 0
    assert at_a.get("/sales").get_json()["summary"]["count"] == 1
    assert at_b.get("/sales").get_json()["summary"]["count"] == 0


def test_a_sign_in_works_only_at_its_own_pharmacy(server):
    a, b = make(server, "A", password="1111"), make(server, "B", password="2222")
    at_a = At(server, a["code"], password="1111")
    r = server.client.get(f"/p/{b['code']}/api/auth/me", headers=at_a.h)
    assert r.status_code == 401
    # the same username at two pharmacies: each password works only at its own
    assert server.client.post(f"/p/{b['code']}/api/auth/login", json={"username": "owner", "password": "1111"}).status_code == 401
    At(server, b["code"], password="2222")


def test_unknown_codes_and_any_spelling_of_a_code(server):
    a = make(server)
    r = server.client.get("/p/ZZZZ9999/api/health")
    assert r.status_code == 404 and r.get_json()["error"]["code"] == "unknown_pharmacy"
    r = server.client.get(f"/p/{a['display_code'].lower()}/api/health")
    assert r.status_code == 200 and r.get_json()["ok"] is True and r.get_json()["today"]  # what the desktop app checks
    assert r.get_json()["pharmacy"] == a["code"]  # and which pharmacy answered


def test_a_suspended_pharmacy_is_refused_until_reactivated(server):
    a, b = make(server, "A"), make(server, "B")
    at_a, at_b = At(server, a["code"]), At(server, b["code"])
    r = server.client.patch(f"/internal/pharmacies/{a['code']}", headers=H, json={"status": "suspended"})
    assert r.status_code == 200 and r.get_json()["pharmacy"]["status"] == "suspended"

    r = at_a.get("/catalog")
    assert r.status_code == 403 and r.get_json()["error"]["code"] == "pharmacy_suspended"
    r = server.client.post(f"/p/{a['code']}/api/auth/login", json={"username": "owner", "password": "4321"})
    assert r.status_code == 403
    assert at_b.get("/catalog").status_code == 200  # the others carry on

    server.client.patch(f"/internal/pharmacies/{a['code']}", headers=H, json={"status": "active"})
    assert at_a.get("/catalog").status_code == 200
    assert server.client.patch(f"/internal/pharmacies/{a['code']}", headers=H, json={"status": "gone"}).status_code == 400


def test_plain_api_is_the_default_pharmacy(server, tmp_path):
    a = make(server)
    # Without a default pharmacy, /api/... asks which pharmacy; health still answers (for the host's checks).
    r = server.client.post("/api/auth/login", json={"username": "owner", "password": "4321"})
    assert r.status_code == 404 and r.get_json()["error"]["code"] == "pharmacy_required"
    assert server.client.get("/api/health").get_json() == {"ok": True, "pharmacies": True}

    directory = Directory(server.directory.db.url, _template(tmp_path), default_code=a["display_code"], environ={})
    app = create_app(directory=directory, control_token=TOKEN)
    at = At(SimpleNamespace(client=client_for(app)), a["code"], prefix="/api")
    assert at.get("/settings").get_json()["settings"]["shop_name"] == "Abebe Pharmacy"
    # A PC set up with the plain address learns the pharmacy's code from the health check.
    assert client_for(app).get("/api/health").get_json()["pharmacy"] == a["code"]


def test_the_first_pharmacy_is_put_on_the_list_at_start(tmp_path, monkeypatch):
    # The live pharmacy today: one database (DATABASE_URL) with its data and owner.
    if PG_URL:
        import psycopg
        with psycopg.connect(PG_URL, autocommit=True) as c:
            c.execute("DROP DATABASE IF EXISTS pharmacy_first_test WITH (FORCE)")
            c.execute("CREATE DATABASE pharmacy_first_test")
        first_url = _template(tmp_path).replace("{name}", "pharmacy_first_test")
    else:
        first_url = f"sqlite:///{tmp_path / 'first.db'}"
    first = Database(first_url)
    conn = first.connect()
    migrate(conn, first)
    first.run_seed(conn, "010_reference.sql")
    set_owner(conn, "selam", "Selam", "482913")
    conn.close()

    monkeypatch.setenv("OWNER_USERNAME", "boss")   # the owner login from the host's settings keeps working
    monkeypatch.setenv("OWNER_PASSWORD", "boss-password")
    env = {"DATABASE_URL": first_url}
    directory = Directory(_directory_url(tmp_path), _template(tmp_path), default_code="BETEL-0001", environ=env)
    try:
        app = create_app(directory=directory, control_token=TOKEN)
        client = client_for(app)
        listed = client.get("/internal/pharmacies", headers=H).get_json()["pharmacies"]
        assert [(p["code"], p["name"], p["database"]) for p in listed] == [("BETEL0001", "Betel Pharmacy & Beauty", "env:DATABASE_URL")]

        server = SimpleNamespace(client=client)
        At(server, None, "selam", "482913", prefix="/api")             # its PCs and websites: nothing changes
        At(server, "BETEL0001", "selam", "482913")                      # and it has its own address too
        At(server, None, "boss", "boss-password", prefix="/api")

        # Putting it on the list again from the controller changes nothing.
        r = client.post("/internal/pharmacies/adopt", headers=H, json={"db_url_env": "DATABASE_URL", "code": "BETEL-0001"})
        assert r.status_code == 201 and r.get_json()["pharmacy"]["code"] == "BETEL0001"
        r = client.post("/internal/pharmacies/adopt", headers=H, json={"db_url_env": "DATABASE_URL", "code": "OTHER123"})
        assert r.status_code == 409
        r = client.post("/internal/pharmacies/adopt", headers=H, json={"db_url_env": "NOT_SET"})
        assert r.status_code == 400
    finally:
        if PG_URL:
            import psycopg
            with psycopg.connect(PG_URL, autocommit=True) as c:
                c.execute("DROP DATABASE IF EXISTS pharmacy_first_test WITH (FORCE)")


def test_stats_are_totals_only(server):
    a, b = make(server, "Abebe Pharmacy"), make(server, "Betel")
    sale = sell_one(At(server, a["code"]))

    r = server.client.get(f"/internal/pharmacies/{a['code']}/stats", headers=H)
    assert r.status_code == 200
    stats = r.get_json()["stats"]
    assert stats["today"] == {"count": 1, "total": sale["total"]}
    assert stats["month"] == {"count": 1, "total": sale["total"]}
    assert stats["last_sale_at"] and stats["last_sign_in_at"]
    assert stats["owners"] == 1 and stats["staff"] == 0 and stats["products"] > 0
    assert set(stats) == {"today", "month", "last_sale_at", "last_sign_in_at", "last_temperature_at", "offline_sales_today",
                          "refused_offline_sales_7d", "open_alerts", "products", "owners", "staff", "database_bytes"}
    text = json.dumps(r.get_json())
    assert "Panadol" not in text and "Owner" not in text and "owner" not in text.replace('"owners"', "")

    every = server.client.get("/internal/stats", headers=H).get_json()["pharmacies"]
    by_code = {p["pharmacy"]["code"]: p for p in every}
    assert by_code[a["code"]]["stats"]["today"]["count"] == 1
    assert by_code[b["code"]]["stats"]["today"]["count"] == 0


def test_a_locked_out_owner_gets_a_new_password(server):
    a = make(server)
    for _ in range(5):
        server.client.post(f"/p/{a['code']}/api/auth/login", json={"username": "owner", "password": "9999"})
    assert server.client.post(f"/p/{a['code']}/api/auth/login", json={"username": "owner", "password": "4321"}).status_code == 401

    r = server.client.post(f"/internal/pharmacies/{a['code']}/owner-password", headers=H, json={"password": "new-pass-1"})
    assert r.status_code == 200 and r.get_json()["username"] == "owner"
    At(server, a["code"], password="new-pass-1")
    assert server.client.post(f"/p/{a['code']}/api/auth/login", json={"username": "owner", "password": "4321"}).status_code == 401
    r = server.client.post(f"/internal/pharmacies/{a['code']}/owner-password", headers=H, json={"password": "12"})
    assert r.status_code == 400


def test_bad_requests_say_why(server):
    a = make(server, code="SHOP-0001")
    assert a["code"] == "SHOP0001"
    body = {"name": "Again", "owner": {"username": "owner", "password": "4321"}, "code": "shop0001"}
    assert server.client.post("/internal/pharmacies", headers=H, json=body).status_code == 409
    for bad in ({"name": "", "owner": {"username": "owner", "password": "4321"}},
                {"name": "X", "owner": {"username": "a b", "password": "4321"}},
                {"name": "X", "owner": {"username": "owner", "password": "12"}},
                {"name": "X", "owner": {"username": "owner", "password": "4321"}, "code": "x/"}):
        r = server.client.post("/internal/pharmacies", headers=H, json=bad)
        assert r.status_code == 400, (bad, r.get_json())
    assert server.client.get("/internal/pharmacies/NOPE1234/stats", headers=H).status_code == 404
    r = server.client.patch(f"/internal/pharmacies/{a['code']}", headers=H, json={"name": "Abebe Pharmacy 2"})
    assert r.get_json()["pharmacy"]["name"] == "Abebe Pharmacy 2"
