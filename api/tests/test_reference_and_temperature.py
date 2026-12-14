"""EFDA medicine list (LMCP), product links, the temperature log and the upgrade of an existing database."""
from __future__ import annotations

import sqlite3
from datetime import datetime, time, timedelta
from pathlib import Path

from conftest import STAFF, client_for, day, login, scalar

from pharmacy_api import create_app, temperature
from pharmacy_api.db import SHOP_TZ

PANADOL, AMOXIL = 1, 2
HERE = Path(__file__).resolve().parent


# ---------------------------------------------------------------------------
# Upgrading a live database (old schema, real data) on start
# ---------------------------------------------------------------------------
def test_existing_database_is_upgraded_on_start(tmp_path):
    path = tmp_path / "live.db"
    raw = sqlite3.connect(path)
    raw.executescript((HERE / "fixtures" / "schema_v1_sqlite.sql").read_text(encoding="utf-8"))
    raw.execute("INSERT INTO products (kind, name, generic_name) VALUES ('medicine', 'Old Panadol', 'Paracetamol')")
    raw.commit()
    raw.close()

    app = create_app(f"sqlite:///{path}")
    assert scalar(app, "SELECT COUNT(*) FROM reference_medicines") > 2000
    assert scalar(app, "SELECT name FROM products WHERE reference_id IS NULL") == "Old Panadol"
    assert scalar(app, "SELECT COUNT(*) FROM temperature_logs") == 0

    # A second start changes nothing (the list is loaded once).
    n = scalar(app, "SELECT COUNT(*) FROM reference_medicines")
    create_app(f"sqlite:///{path}")
    assert scalar(app, "SELECT COUNT(*) FROM reference_medicines") == n


# ---------------------------------------------------------------------------
# The EFDA list
# ---------------------------------------------------------------------------
def test_search_the_efda_list(owner):
    r = owner.get("/api/reference-medicines?q=amoxicillin caps").get_json()
    assert r["total"] > 2000 and "5th edition" in r["source"]
    first = r["medicines"][0]
    assert first["generic"] == "Amoxicillin" and first["form"] == "Capsule"
    assert first["strengths"] == "250mg; 500mg" and first["aware"] == "Access" and first["controlled"] is False
    assert all("capsule" in m["form"].lower() for m in r["medicines"])

    diazepam = owner.get("/api/reference-medicines?q=diazepam").get_json()["medicines"]
    assert diazepam and all(m["controlled"] for m in diazepam if m["generic"] == "Diazepam")
    assert owner.get("/api/reference-medicines?q=zzzz-nothing").get_json()["medicines"] == []
    assert owner.get("/api/reference-medicines?limit=abc").status_code == 400


def _ref(api, q, form):
    return next(m for m in api.get(f"/api/reference-medicines?q={q}&limit=100").get_json()["medicines"]
                if m["form"] == form)


def test_new_medicine_linked_to_the_list_takes_its_category_and_rx(owner, staff):
    amox = _ref(owner, "amoxicillin", "Capsule")
    r = staff.post("/api/stock-in", {"supplier_id": 1, "invoice_no": "T-9", "payment_method": "cash", "lines": [{
        "product": {"kind": "medicine", "name": "Amoxa 500 caps", "units_per_pack": 10, "pack_unit": "box",
                    "base_unit": "strip", "requires_rx": True, "reference_id": amox["id"], "sell_price_unit": 9000},
        "qty": 2, "qty_mode": "pack", "buy_price": 60000, "expiry_date": day(300)}]})
    assert r.status_code == 201, r.get_json()
    p = next(p for p in owner.get("/api/catalog").get_json()["products"] if p["name"] == "Amoxa 500 caps")
    assert p["category"] == "Pencillins" and p["generic_name"] == "Amoxicillin" and p["requires_rx"] is True
    assert p["reference"]["form"] == "Capsule" and p["reference"]["aware"] == "Access"

    # A controlled medicine always needs a prescription, whatever the form said.
    diaz = _ref(owner, "diazepam", "Tablet")
    r = owner.post("/api/products", {"kind": "medicine", "name": "Valium 5", "requires_rx": False,
                                     "reference_id": diaz["id"]})
    assert r.status_code == 201 and r.get_json()["requires_rx"] in (True, 1)

    assert owner.post("/api/products", {"kind": "medicine", "name": "Ghost", "reference_id": 999999}).status_code == 400


def test_link_an_existing_product_and_unlink_it(owner, staff):
    para = _ref(owner, "acetaminophen/paracetamol", "Tablet")
    r = staff.patch(f"/api/products/{PANADOL}", {"reference_id": para["id"]})
    assert r.status_code == 200, r.get_json()
    p = next(p for p in owner.get("/api/catalog").get_json()["products"] if p["id"] == PANADOL)
    assert p["reference"]["id"] == para["id"] and p["reference"]["section"].startswith("NS")
    owner.patch(f"/api/products/{PANADOL}", {"reorder_level": 20})   # watched, so it is listed as missing
    inv = owner.get("/api/inventory").get_json()
    assert "reference" in inv["low"][0] or "reference" in (inv["in_stock"] or inv["low"])[0]

    staff.patch(f"/api/products/{PANADOL}", {"reference_id": None})
    p = next(p for p in owner.get("/api/catalog").get_json()["products"] if p["id"] == PANADOL)
    assert p["reference"] is None


# ---------------------------------------------------------------------------
# Temperature log
# ---------------------------------------------------------------------------
def test_record_readings_and_out_of_range_alert(owner, staff):
    s = staff.get("/api/temperature/status").get_json()
    assert s["times"] == ["08:00", "14:00"] and s["ranges"]["fridge"] == {"min": 2.0, "max": 8.0}
    assert s["last_fridge"] is None and s["out_of_range"] is False

    r = staff.post("/api/temperature", {"fridge": "4.5", "room": 22})
    assert r.status_code == 201, r.get_json()
    assert [x["in_range"] for x in r.get_json()["recorded"]] == [True, True]

    r = staff.post("/api/temperature", {"fridge": 9.5, "note": "Door left open; moved insulin to the back"})
    st = r.get_json()["status"]
    assert st["out_of_range"] is True and st["last_fridge"]["reading_c"] == 9.5

    log = owner.get("/api/temperature?days=7").get_json()
    assert [x["reading_c"] for x in log["readings"] if x["place"] == "fridge"] == [9.5, 4.5]
    assert log["readings"][0]["recorded_by"] and log["readings"][0]["note"].startswith("Door")
    # Only days since the first reading count; earlier days are not "missed".
    assert len(log["days"]) == 1 and log["started"] == log["days"][0]["date"]

    staff.post("/api/temperature", {"fridge": "5,0"})          # comma decimals work too
    assert staff.get("/api/temperature/status").get_json()["out_of_range"] is False

    assert staff.post("/api/temperature", {}).status_code == 400
    assert staff.post("/api/temperature", {"fridge": "warm"}).status_code == 400
    assert staff.post("/api/temperature", {"fridge": 99}).status_code == 400


def test_pharmacist_sets_the_check_times(staff):
    r = staff.patch("/api/temperature/schedule", {"times": ["14:30", "07:45", "14:30"]})
    assert r.status_code == 200 and r.get_json()["times"] == ["07:45", "14:30"]
    assert staff.patch("/api/temperature/schedule", {"times": ["25:00"]}).status_code == 400
    assert staff.patch("/api/temperature/schedule", {"times": ["8am"]}).status_code == 400
    # No check times = no reminders.
    assert staff.patch("/api/temperature/schedule", {"times": []}).get_json()["times"] == []


def test_temperature_needs_a_login(app):
    assert client_for(app).get("/api/temperature/status").status_code == 401


def _now(hh, mm, days_ago=0):
    d = datetime.now(SHOP_TZ).date() - timedelta(days=days_ago)
    return datetime.combine(d, time(hh, mm), SHOP_TZ)


def test_check_slots_go_due_overdue_and_missed():
    times = [time(8, 0), time(14, 0)]
    today = _now(0, 0).date()
    early = {"recorded_at": _now(7, 30).isoformat(), "reading_dc": 50, "in_range": True}

    # 07:30 reading counts for the 08:00 check (the window opens an hour early).
    slots = temperature.day_slots(times, [early], today, _now(13, 10))
    assert [s["state"] for s in slots] == ["done", "soon"] and slots[0]["reading_c"] == 5.0

    assert [s["state"] for s in temperature.day_slots(times, [early], today, _now(14, 20))] == ["done", "due"]
    assert [s["state"] for s in temperature.day_slots(times, [early], today, _now(15, 30))] == ["done", "overdue"]
    assert [s["state"] for s in temperature.day_slots(times, [], today, _now(6, 0))] == ["upcoming", "upcoming"]
    # The 08:00 window closes at 13:00 (an hour before the next check): missed.
    assert [s["state"] for s in temperature.day_slots(times, [], today, _now(13, 5))] == ["missed", "soon"]
    # A past day with no readings: everything missed.
    past = _now(0, 0, days_ago=1).date()
    assert [s["state"] for s in temperature.day_slots(times, [], past, _now(9, 0))] == ["missed", "missed"]
