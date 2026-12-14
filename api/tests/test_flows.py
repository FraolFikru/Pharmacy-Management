"""End-to-end flow tests through the HTTP API (SQLite)."""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import STAFF, batches_of, client_for, day, login, new_uuid, scalar

from pharmacy_api import create_app, money

PANADOL, AMOXIL, VENTOLIN, NIVEA, COLGATE = 1, 2, 14, 17, 25
ROOT = Path(__file__).resolve().parents[2]


def stock_in(api, lines, **extra):
    r = api.post("/api/stock-in", {"supplier_id": 1, "invoice_no": "T-1", "payment_method": "cash",
                                   "lines": lines, **extra})
    assert r.status_code == 201, r.get_json()
    return r.get_json()


def sell(api, items, method="cash", **extra):
    return api.post("/api/sales", {"items": items, "payment_method": method, **extra})


def this_month():
    return day(0)[:7]


# ---------------------------------------------------------------------------
# Sale -> batch deduction (FEFO) -> finance / tax
# ---------------------------------------------------------------------------
def test_sale_uses_fefo_skips_expired_and_updates_tax(app, owner):
    stock_in(owner, [
        {"product_id": PANADOL, "qty": 1, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(400), "batch_no": "LATE"},
        {"product_id": PANADOL, "qty": 1, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(60), "batch_no": "SOON"},
        {"product_id": PANADOL, "qty": 1, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(-1), "batch_no": "EXPIRED"},
    ])
    before = owner.get(f"/api/finance/tax?month={this_month()}").get_json()

    r = sell(owner, [{"product_id": PANADOL, "sell_mode": "unit", "qty": 12}])
    assert r.status_code == 201, r.get_json()
    sale = r.get_json()

    by_no = {b["batch_no"]: b for b in batches_of(app, PANADOL)}
    assert by_no["SOON"]["qty_remaining"] == 0       # earliest valid expiry drained first
    assert by_no["LATE"]["qty_remaining"] == 8       # remainder from the next batch
    assert by_no["EXPIRED"]["qty_remaining"] == 10   # expired stock is never sold
    assert [i["batch_no"] for i in sale["items"]] == ["SOON", "LATE"]
    assert sale["total"] == 12 * 3500 and sale["exempt_total"] == 42000 and sale["vat_total"] == 0
    assert sale["cost_total"] == 12 * 2300

    after = owner.get(f"/api/finance/tax?month={this_month()}").get_json()
    assert after["vat_exempt_sales"] - before["vat_exempt_sales"] == 42000
    assert after["channels"]["cash"] - before["channels"]["cash"] == 42000
    assert after["sales_count"] == before["sales_count"] + 1

    ov = owner.get("/api/finance/overview").get_json()
    assert ov["totals"]["sell"] == 42000
    assert ov["totals"]["medicine"] == 42000
    assert ov["totals"]["purchases"] == 3 * 23000
    assert ov["totals"]["gross_profit"] == 42000 - 12 * 2300


def test_box_sale_deducts_strips_and_cosmetic_vat_is_inclusive(app, owner):
    stock_in(owner, [
        {"product_id": PANADOL, "qty": 2, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(300)},
        {"product_id": NIVEA, "qty": 5, "buy_price": 69000, "expiry_date": day(500)},
    ])
    r = sell(owner, [{"product_id": PANADOL, "sell_mode": "pack", "qty": 1},
                     {"product_id": NIVEA, "sell_mode": "unit", "qty": 2}], "telebirr", reference="TB123")
    sale = r.get_json()
    assert r.status_code == 201, sale
    assert sum(b["qty_remaining"] for b in batches_of(app, PANADOL)) == 10   # 20 strips - 1 box
    assert sale["exempt_total"] == 32000                                    # box price, not 10 x strip
    assert sale["taxable_total"] == 190000
    assert sale["vat_total"] == money.vat_from_inclusive(190000, 1500) == 24783
    assert sale["total"] == 222000
    tax = owner.get(f"/api/finance/tax?month={this_month()}").get_json()
    assert tax["output_vat"] == 24783
    assert tax["vat_taxable_sales_net"] == 190000 - 24783
    assert tax["by_kind"]["cosmetic"]["sales"] == 190000
    assert tax["channels"]["telebirr"] == 222000


def test_split_payment_must_add_up(app, owner):
    stock_in(owner, [{"product_id": NIVEA, "qty": 3, "buy_price": 69000, "expiry_date": day(500)}])
    bad = sell(owner, [{"product_id": NIVEA, "qty": 1}], "split",
               payments=[{"method": "cash", "amount": 50000}, {"method": "cbe", "amount": 40000}])
    assert bad.status_code == 400 and bad.get_json()["error"]["code"] == "payment_mismatch"
    assert sum(b["qty_remaining"] for b in batches_of(app, NIVEA)) == 3      # rolled back

    ok = sell(owner, [{"product_id": NIVEA, "qty": 1}], "split",
              payments=[{"method": "cash", "amount": 50000}, {"method": "cbe", "amount": 45000, "reference": "FT1"}])
    assert ok.status_code == 201 and ok.get_json()["payment_method"] == "split"
    ch = owner.get(f"/api/finance/tax?month={this_month()}").get_json()["channels"]
    assert ch == {"cash": 50000, "telebirr": 0, "cbe": 45000}


# ---------------------------------------------------------------------------
# Push-to-Sell & expiry window
# ---------------------------------------------------------------------------
def test_push_queue_ranked_by_cash_at_risk_and_discount_at_counter(app, owner, staff):
    stock_in(owner, [
        {"product_id": NIVEA, "qty": 4, "buy_price": 69000, "expiry_date": day(30), "batch_no": "N-SOON"},
        {"product_id": NIVEA, "qty": 4, "buy_price": 69000, "expiry_date": day(600), "batch_no": "N-LATE"},
        {"product_id": AMOXIL, "qty": 20, "qty_mode": "pack", "buy_price": 62000, "expiry_date": day(70), "batch_no": "A-SOON"},
    ])
    q = staff.get("/api/inventory/push").get_json()["queue"]
    assert [r["batch_no"] for r in q] == ["A-SOON", "N-SOON"]     # 200 strips x 62 > 4 x 690
    assert q[0]["cash_at_risk"] == 200 * 6200

    # Custom window: Amoxil moves fast here, staff shrinks its window to 30 days.
    assert staff.patch(f"/api/products/{AMOXIL}", {"alert_window_days": 30}).status_code == 200
    q = staff.get("/api/inventory/push").get_json()["queue"]
    assert [r["batch_no"] for r in q] == ["N-SOON"]

    soon = next(b for b in batches_of(app, NIVEA) if b["batch_no"] == "N-SOON")
    too_much = staff.post(f"/api/batches/{soon['id']}/push", {"active": True, "discount_bp": 3000})
    assert too_much.status_code == 403
    assert staff.post(f"/api/batches/{soon['id']}/push", {"active": True, "discount_bp": 1000}).status_code == 200

    sale = sell(staff, [{"product_id": NIVEA, "qty": 1}]).get_json()
    assert sale["items"][0]["batch_no"] == "N-SOON" and sale["items"][0]["pushed"]
    assert sale["discount_total"] == 9500 and sale["total"] == 85500


# ---------------------------------------------------------------------------
# Offline sync
# ---------------------------------------------------------------------------
def test_sync_replay_is_idempotent(app, staff):
    stock_in(staff, [{"product_id": NIVEA, "qty": 5, "buy_price": 69000, "expiry_date": day(500)}])
    op = {"client_uuid": new_uuid(), "type": "sale",
          "payload": {"items": [{"product_id": NIVEA, "qty": 2}], "payment_method": "cash", "offline": True}}

    first = staff.post("/api/sync", {"ops": [op]}).get_json()["results"][0]
    again = staff.post("/api/sync", {"ops": [op, op]}).get_json()["results"]
    assert first["status"] == "applied"
    assert [r["status"] for r in again] == ["duplicate", "duplicate"]
    assert again[0]["result"]["sale_id"] == first["result"]["sale_id"]
    assert scalar(app, "SELECT COUNT(*) FROM sales") == 1
    assert sum(b["qty_remaining"] for b in batches_of(app, NIVEA)) == 3       # deducted once
    assert scalar(app, "SELECT offline FROM sales") == 1

    # The same UUID through the direct endpoint is also a no-op.
    direct = staff.post("/api/sales", {"client_uuid": op["client_uuid"], **op["payload"]})
    assert direct.get_json()["id"] == first["result"]["sale_id"]
    assert scalar(app, "SELECT COUNT(*) FROM sales") == 1


def test_sync_rejects_bad_ops_without_blocking_the_queue(app, staff):
    stock_in(staff, [{"product_id": NIVEA, "qty": 5, "buy_price": 69000, "expiry_date": day(500)}])
    bad = {"client_uuid": new_uuid(), "type": "sale",
           "payload": {"items": [{"product_id": NIVEA, "qty": 1, "unit_price": 1}], "payment_method": "cash"}}
    good = {"client_uuid": new_uuid(), "type": "sale",
            "payload": {"items": [{"product_id": NIVEA, "qty": 1}], "payment_method": "cbe"}}
    res = staff.post("/api/sync", {"ops": [bad, good]}).get_json()["results"]
    assert [r["status"] for r in res] == ["rejected", "applied"]
    assert res[0]["error"]["code"] == "price.override"
    replay = staff.post("/api/sync", {"ops": [bad]}).get_json()["results"][0]
    assert replay["status"] == "duplicate" and replay["original_status"] == "rejected"
    assert scalar(app, "SELECT COUNT(*) FROM sales") == 1


def test_offline_sale_without_stock_is_kept_and_flagged(app, staff):
    op = {"client_uuid": new_uuid(), "type": "sale",
          "payload": {"items": [{"product_id": COLGATE, "qty": 2}], "payment_method": "cash", "offline": True}}
    res = staff.post("/api/sync", {"ops": [op]}).get_json()["results"][0]
    assert res["status"] == "applied" and res["result"]["stock_short"] is True
    alerts = staff.get("/api/alerts").get_json()["alerts"]
    assert any(a["kind"] == "stock_short" and a["product_id"] == COLGATE for a in alerts)


# ---------------------------------------------------------------------------
# Roles
# ---------------------------------------------------------------------------
def test_staff_cannot_void_override_or_see_finance(app, owner, staff):
    stock_in(owner, [{"product_id": NIVEA, "qty": 2, "buy_price": 69000, "expiry_date": day(500)}])
    sale = sell(staff, [{"product_id": NIVEA, "qty": 1}]).get_json()

    assert staff.delete(f"/api/sales/{sale['id']}").status_code == 403
    assert staff.post(f"/api/sales/{sale['id']}/void", {"reason": "x"}).status_code == 403
    for url in ("/api/finance/overview", f"/api/finance/tax?month={this_month()}", "/api/payroll",
                "/api/employees", "/api/expenses"):
        assert staff.get(url).status_code == 403, url
    assert sell(staff, [{"product_id": NIVEA, "qty": 1, "discount": 1000}]).status_code == 403

    r = owner.post(f"/api/sales/{sale['id']}/void", {"reason": "Returned"})
    assert r.status_code == 200 and r.get_json()["status"] == "void"
    assert sum(b["qty_remaining"] for b in batches_of(app, NIVEA)) == 2        # stock restored
    assert owner.get("/api/finance/overview").get_json()["totals"]["sell"] == 0


def test_customer_return_refunds_restocks_and_reports(app, owner, staff):
    stock_in(owner, [{"product_id": NIVEA, "qty": 3, "buy_price": 69000, "expiry_date": day(500)},
                     {"product_id": PANADOL, "qty": 1, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(300)}])
    sale = sell(staff, [{"product_id": NIVEA, "qty": 2}, {"product_id": PANADOL, "qty": 4}]).get_json()
    niv = next(i for i in sale["items"] if i["product_id"] == NIVEA)
    pan = next(i for i in sale["items"] if i["product_id"] == PANADOL)
    one_lotion, one_lotion_vat = money.div_round(niv["line_total"], 2), money.div_round(niv["vat_amount"], 2)
    tax0 = owner.get(f"/api/finance/tax?month={this_month()}").get_json()
    sell0 = owner.get("/api/finance/overview").get_json()["totals"]["sell"]

    # Staff takes back one lotion, refunded in cash, put back on the shelf.
    r = staff.post(f"/api/sales/{sale['id']}/return", {"lines": [{"line_no": niv["line_no"], "qty_units": 1}],
                                                        "reason": "Wrong size", "refund_method": "cash"})
    assert r.status_code == 200, r.get_json()
    s = r.get_json()
    assert s["returned_total"] == one_lotion and s["status"] == "completed"
    assert sum(b["qty_remaining"] for b in batches_of(app, NIVEA)) == 2        # 3 - 2 sold + 1 back
    tax1 = owner.get(f"/api/finance/tax?month={this_month()}").get_json()
    assert tax1["total_sales"] == tax0["total_sales"] - one_lotion
    assert tax1["output_vat"] == tax0["output_vat"] - one_lotion_vat
    assert tax1["channels"]["cash"] == tax0["channels"]["cash"] - one_lotion
    assert tax1["returns_count"] == 1
    assert owner.get("/api/finance/overview").get_json()["totals"]["sell"] == sell0 - one_lotion

    # The same return sent twice (a retry after a dropped connection) is done once.
    retry = {"lines": [{"line_no": pan["line_no"], "qty_units": 1}], "reason": "Retry test", "refund_method": "cash",
             "client_uuid": "ret-1"}
    first = staff.post(f"/api/sales/{sale['id']}/return", retry).get_json()
    again = staff.post(f"/api/sales/{sale['id']}/return", retry).get_json()
    assert first["returned_total"] == again["returned_total"] == one_lotion + money.div_round(pan["line_total"], 4)
    pan_left = pan["qty_units"] - 1

    # Not more than is left, and a reason is needed.
    too_many = staff.post(f"/api/sales/{sale['id']}/return", {"lines": [{"line_no": niv["line_no"], "qty_units": 2}],
                                                               "reason": "x", "refund_method": "cash"})
    assert too_many.status_code == 400 and too_many.get_json()["error"]["code"] == "too_many"
    assert staff.post(f"/api/sales/{sale['id']}/return", {"lines": [{"line_no": niv["line_no"], "qty_units": 1}],
                                                           "refund_method": "cash"}).status_code == 400

    # Thrown away (not back on the shelf): stock stays down, the refund still counts.
    r = owner.post(f"/api/sales/{sale['id']}/return", {"lines": [{"line_no": pan["line_no"], "qty_units": pan_left}],
                                                        "reason": "Damaged", "refund_method": "telebirr", "restock": False})
    assert r.status_code == 200
    assert sum(b["qty_remaining"] for b in batches_of(app, PANADOL)) == 6 + 1      # the retried strip went back once
    assert r.get_json()["returned_total"] == one_lotion + pan["line_total"]

    # The last lotion: everything the customer paid has now come back, to the santim, never more.
    r = staff.post(f"/api/sales/{sale['id']}/return", {"lines": [{"line_no": niv["line_no"], "qty_units": 1}],
                                                        "reason": "Changed mind", "refund_method": "cbe"})
    assert r.get_json()["returned_total"] == sale["total"]
    assert all(i["returned_units"] == i["qty_units"] for i in r.get_json()["items"])

    # A sale with returns can't also be voided (the money would be taken off twice).
    assert owner.post(f"/api/sales/{sale['id']}/void", {"reason": "x"}).status_code == 409
    # Returns are money out in Transactions, and today's list shows them.
    rows = owner.get("/api/finance/transactions?type=return").get_json()["rows"]
    assert len(rows) == 4 and all(x["amount"] < 0 and x["status"] == "refunded" for x in rows)
    assert sum(-x["amount"] for x in rows) == sale["total"]
    summary = staff.get("/api/sales").get_json()["summary"]
    assert summary["returns_total"] == sale["total"] and summary["net"] == summary["total"] - sale["total"]


def test_staff_can_only_take_back_todays_sales(app, owner, staff):
    stock_in(owner, [{"product_id": NIVEA, "qty": 2, "buy_price": 69000, "expiry_date": day(500)}])
    sale = sell(staff, [{"product_id": NIVEA, "qty": 1}]).get_json()
    conn = app.state.db.connect()
    with conn.transaction():   # pretend it was sold two days ago
        conn.execute("UPDATE sales SET sold_at = ? WHERE id = ?", (f"{day(-2)}T09:00:00+00:00", sale["id"]))
    conn.close()
    body = {"lines": [{"line_no": 1, "qty_units": 1}], "reason": "Expired at home", "refund_method": "cash"}
    assert staff.post(f"/api/sales/{sale['id']}/return", body).status_code == 403
    assert owner.post(f"/api/sales/{sale['id']}/return", body).status_code == 200


def test_stock_count_records_differences_at_cost(app, owner, staff):
    stock_in(owner, [{"product_id": PANADOL, "qty": 2, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(300), "batch_no": "A"},
                     {"product_id": PANADOL, "qty": 1, "qty_mode": "pack", "buy_price": 25000, "expiry_date": day(500), "batch_no": "B"}])
    a, b = sorted(batches_of(app, PANADOL), key=lambda x: x["batch_no"])
    assert (a["qty_remaining"], b["qty_remaining"]) == (20, 10)

    # Staff counts the shelf: 3 strips of batch A are missing, and batch B has 2 more than recorded.
    r = staff.post(f"/api/products/{PANADOL}/count", {"counts": [{"batch_id": a["id"], "qty": 17}, {"batch_id": b["id"], "qty": 12}],
                                                      "reason": "count"})
    assert r.status_code == 200, r.get_json()
    res = r.get_json()
    assert sorted(x["diff"] for x in res["adjustments"]) == [-3, 2]
    assert res["value"] == -3 * 2300 + 2 * 2500
    a2, b2 = sorted(batches_of(app, PANADOL), key=lambda x: x["batch_no"])
    assert (a2["qty_remaining"], b2["qty_remaining"]) == (17, 12)

    # Counting again with the same numbers changes nothing.
    again = staff.post(f"/api/products/{PANADOL}/count", {"counts": [{"batch_id": a["id"], "qty": 17}], "reason": "count"})
    assert again.get_json()["adjustments"] == []

    # A batch of another product, or a reason "other" without a note, is refused.
    nivea = stock_in(owner, [{"product_id": NIVEA, "qty": 1, "buy_price": 69000, "expiry_date": day(500)}])
    nb = batches_of(app, NIVEA)[0]
    assert staff.post(f"/api/products/{PANADOL}/count", {"counts": [{"batch_id": nb["id"], "qty": 0}]}).status_code == 404
    assert staff.post(f"/api/products/{PANADOL}/count", {"counts": [{"batch_id": a["id"], "qty": 0}], "reason": "other"}).status_code == 400

    # The batches to count include empty ones, so items found can be put back.
    staff.post(f"/api/products/{PANADOL}/count", {"counts": [{"batch_id": b["id"], "qty": 0}], "reason": "damaged"})
    listed = staff.get(f"/api/products/{PANADOL}/batches").get_json()["batches"]
    assert {x["batch_no"]: x["qty_remaining"] for x in listed} == {"A": 17, "B": 0}

    # The owner sees the history and what was lost at cost.
    h = owner.get("/api/stock-adjustments").get_json()
    assert h["totals"]["lost"] == 3 * 2300 + 12 * 2500 and h["totals"]["found"] == 2 * 2500 and len(h["rows"]) == 3
    assert all(x["by_name"] for x in h["rows"])


def test_staff_margin_floor_on_price_changes(app, owner, staff):
    low = staff.post("/api/stock-in", {"supplier_id": 2, "lines": [
        {"product_id": NIVEA, "qty": 2, "buy_price": 69000, "expiry_date": day(400), "sell_price_unit": 72000}]})
    assert low.status_code == 403 and low.get_json()["error"]["code"] == "margin_below_minimum"
    assert batches_of(app, NIVEA) == []                                        # nothing received
    # Without a price change the goods are received and the owner is warned.
    stock_in(staff, [{"product_id": NIVEA, "qty": 2, "buy_price": 88000, "expiry_date": day(400)}])
    assert any(a["kind"] == "margin_low" for a in staff.get("/api/alerts").get_json()["alerts"])
    # The owner may set any price.
    stock_in(owner, [{"product_id": NIVEA, "qty": 1, "buy_price": 69000, "expiry_date": day(400),
                      "sell_price_unit": 72000}])


def test_box_price_has_its_own_margin_check(app, owner, staff):
    # Panadol: 1 box = 10 strips, shelf 35.00 / strip and 320.00 / box. A box bought at 300.00
    # leaves the strip at 14% but the box at only 6%: received, and the owner is told about the box.
    stock_in(staff, [{"product_id": PANADOL, "qty": 2, "qty_mode": "pack", "buy_price": 30000, "expiry_date": day(400)}])
    alert = next(a for a in staff.get("/api/alerts").get_json()["alerts"] if a["kind"] == "margin_low")
    assert alert["product_id"] == PANADOL and "on a box" in alert["message"] and "on a strip" not in alert["message"]

    # Staff can't set a box price under the floor, even when the strip price is fine.
    low = staff.post("/api/stock-in", {"supplier_id": 1, "lines": [
        {"product_id": PANADOL, "qty": 1, "qty_mode": "pack", "buy_price": 30000, "expiry_date": day(400),
         "sell_price_unit": 4000, "sell_price_pack": 31000}]})
    err = low.get_json()["error"]
    assert low.status_code == 403 and err["code"] == "margin_below_minimum" and "Box margin" in err["message"]

    # A strip-only change keeps the box in step (10 × strip) and both are checked.
    stock_in(staff, [{"product_id": PANADOL, "qty": 1, "qty_mode": "pack", "buy_price": 30000, "expiry_date": day(400),
                      "sell_price_unit": 4000}])
    p = next(p for p in staff.get("/api/catalog").get_json()["products"] if p["id"] == PANADOL)
    assert (p["sell_price_unit"], p["sell_price_pack"]) == (4000, 40000)

    # A box-only change leaves the strip price alone.
    stock_in(staff, [{"product_id": PANADOL, "qty": 1, "qty_mode": "pack", "buy_price": 30000, "expiry_date": day(400),
                      "sell_price_pack": 36000}])
    p = next(p for p in staff.get("/api/catalog").get_json()["products"] if p["id"] == PANADOL)
    assert (p["sell_price_unit"], p["sell_price_pack"]) == (4000, 36000)

    # Editing prices outside a delivery follows the same rule; the owner may go lower.
    r = staff.patch(f"/api/products/{PANADOL}", json={"sell_price_pack": 31000})
    assert r.status_code == 403 and r.get_json()["error"]["code"] == "margin_below_minimum"
    r = staff.patch(f"/api/products/{PANADOL}", json={"sell_price_unit": 4200, "sell_price_pack": 38000})
    assert r.status_code == 200 and (r.get_json()["sell_price_unit"], r.get_json()["sell_price_pack"]) == (4200, 38000)
    assert owner.patch(f"/api/products/{PANADOL}", json={"sell_price_pack": 31000}).status_code == 200


def test_stock_in_never_guesses_box_or_strip(app, owner, staff):
    # Panadol: 1 box = 10 strips. No box/strip choice: refused, nothing received.
    r = staff.post("/api/stock-in", {"supplier_id": 1, "lines": [
        {"product_id": PANADOL, "qty": 2, "buy_price": 2300, "expiry_date": day(300)}]})
    assert r.status_code == 400 and "per box or per strip" in r.get_json()["error"]["message"]
    assert batches_of(app, PANADOL) == []
    # 2 strips are 2 strips.
    stock_in(staff, [{"product_id": PANADOL, "qty": 2, "qty_mode": "unit", "buy_price": 2300, "expiry_date": day(300)}])
    assert sum(b["qty_remaining"] for b in batches_of(app, PANADOL)) == 2
    # A single item needs no choice.
    stock_in(staff, [{"product_id": NIVEA, "qty": 2, "buy_price": 69000, "expiry_date": day(500)}])
    assert sum(b["qty_remaining"] for b in batches_of(app, NIVEA)) == 2


def test_fixing_strips_per_box_keeps_stock_and_checks_the_box_price(app, owner, staff):
    stock_in(owner, [{"product_id": PANADOL, "qty": 2, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(300)}])
    before = sum(b["qty_remaining"] for b in batches_of(app, PANADOL))   # 20 strips
    # The box really holds 6 strips, not 10: the box price must cover 6 strips' cost (6 x 23.00).
    low = staff.patch(f"/api/products/{PANADOL}", json={"units_per_pack": 6, "sell_price_pack": 14000})
    assert low.status_code == 403 and low.get_json()["error"]["code"] == "margin_below_minimum"
    ok = staff.patch(f"/api/products/{PANADOL}", json={"units_per_pack": 6, "sell_price_pack": 18000})
    assert ok.status_code == 200 and ok.get_json()["units_per_pack"] == 6
    assert sum(b["qty_remaining"] for b in batches_of(app, PANADOL)) == before   # still 20 strips
    # Selling 1 box now takes 6 strips.
    sell(staff, [{"product_id": PANADOL, "qty": 1, "sell_mode": "pack"}])
    assert sum(b["qty_remaining"] for b in batches_of(app, PANADOL)) == before - 6


def test_stock_in_can_create_a_product(app, staff):
    res = stock_in(staff, [{"product": {"kind": "medicine", "name": "Mebendazole 100mg", "generic_name": "Mebendazole",
                                        "units_per_pack": 6, "sell_price_unit": 3000, "sell_price_pack": 17000},
                            "qty": 3, "qty_mode": "pack", "buy_price": 10800, "expiry_date": day(365)}])
    b = res["batches"][0]
    assert b["qty_received"] == 18 and b["buy_price_unit"] == 1800
    cat = staff.get("/api/catalog").get_json()["products"]
    p = next(p for p in cat if p["name"] == "Mebendazole 100mg")
    assert p["vat_rate_bp"] == 0 and p["stock_units"] == 18 and p["base_unit"] == "strip"


# ---------------------------------------------------------------------------
# Inventory views & hooks
# ---------------------------------------------------------------------------
def test_low_stock_alert_raised_by_sale_and_resolved_by_stock_in(app, owner):
    owner.patch(f"/api/products/{PANADOL}", json={"reorder_level": 20})              # the owner watches Panadol
    stock_in(owner, [{"product_id": PANADOL, "qty": 3, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(300)}])
    sell(owner, [{"product_id": PANADOL, "sell_mode": "unit", "qty": 11}])       # 30 -> 19 <= reorder 20
    alerts = owner.get("/api/alerts").get_json()["alerts"]
    assert [a["kind"] for a in alerts if a["product_id"] == PANADOL] == ["low_stock"]
    low = owner.get("/api/inventory").get_json()["low"]
    assert any(r["id"] == PANADOL and r["status"] == "low" for r in low)
    text = owner.get("/api/inventory/order-list").get_json()["text"]
    assert "Panadol 500mg (Paracetamol)" in text
    assert "Panadol" in owner.get("/api/inventory/order-list?format=csv").get_data(as_text=True)

    stock_in(owner, [{"product_id": PANADOL, "qty": 5, "qty_mode": "pack", "buy_price": 23000, "expiry_date": day(400)}])
    assert not [a for a in owner.get("/api/alerts").get_json()["alerts"] if a["product_id"] == PANADOL]


# ---------------------------------------------------------------------------
# Payroll
# ---------------------------------------------------------------------------
def test_paye_brackets():
    cases = {2_000: 0, 3_000: 150, 4_000: 300, 5_000: 500, 7_000: 900, 8_000: 1_150,
             10_000: 1_650, 12_000: 2_250, 14_000: 2_850, 20_000: 4_950}
    for gross, tax in cases.items():
        assert money.paye(money.etb(gross)) == money.etb(tax), gross
    slip = money.payslip(money.etb(14_500))
    assert (slip.employee_pension, slip.employer_pension, slip.paye, slip.net_pay) == (
        money.etb(1_015), money.etb(1_595), money.etb(3_025), money.etb(10_460))


def test_payroll_mark_paid_feeds_expenses_and_buy_chart(app, owner):
    owner.post("/api/employees", {"full_name": "Hana", "position": "Cashier", "gross_salary": money.etb(8_000)})
    owner.post("/api/employees", {"full_name": "Dawit", "position": "Pharmacist", "gross_salary": money.etb(14_500)})
    runs = owner.post("/api/payroll/generate", {"period": this_month()}).get_json()["runs"]
    assert {r["full_name"]: r["net_pay"] for r in runs} == {"Dawit": money.etb(10_460), "Hana": money.etb(6_290)}

    for r in runs:
        assert owner.post(f"/api/payroll/{r['id']}/pay").status_code == 200
    assert owner.post(f"/api/payroll/{runs[0]['id']}/pay").status_code == 409

    total_cost = money.etb(8_000 + 14_500) + money.etb(880 + 1_595)            # gross + 11 % employer pension
    ov = owner.get("/api/finance/overview").get_json()["totals"]
    assert ov["payroll"] == total_cost and ov["buy"] == total_cost
    tax = owner.get(f"/api/finance/tax?month={this_month()}").get_json()
    assert tax["payroll"]["paye"] == money.etb(1_150 + 3_025)


def test_owner_records_bills_and_they_reduce_profit(app, owner, staff):
    before = owner.get("/api/finance/overview").get_json()["totals"]
    rent = owner.post("/api/expenses", {"item": "rent", "amount": money.etb(25_000), "payment_method": "bank",
                                        "note": "December rent", "spent_at": day(-3)})
    assert rent.status_code == 201 and rent.get_json()["category"] == "rent"
    eeu = owner.post("/api/expenses", {"item": "electricity", "amount": money.etb(1_840), "payment_method": "telebirr"})
    assert eeu.get_json()["category"] == "utilities" and eeu.get_json()["item"] == "electricity"
    owner.post("/api/expenses", {"item": "repairs", "amount": money.etb(600)})

    after = owner.get("/api/finance/overview").get_json()["totals"]
    assert after["other_expenses"] - before["other_expenses"] == money.etb(25_000 + 1_840 + 600)
    assert before["net_after_expenses"] - after["net_after_expenses"] == money.etb(25_000 + 1_840 + 600)
    # Bills are money out: they show in Buy next to stock and payroll.
    assert after["buy"] - before["buy"] == money.etb(25_000 + 1_840 + 600)
    assert after["buy"] == after["purchases"] + after["payroll"] + after["other_expenses"]

    listed = owner.get("/api/expenses").get_json()["expenses"]
    assert [e["item"] for e in listed[:3]] == ["repairs", "electricity", "rent"]
    tx = owner.get("/api/finance/transactions?type=expense").get_json()["rows"]
    assert any(r["description"] == "Rent: December rent" and r["payment"] == "bank" for r in tx)

    # Bad input, staff, future dates
    assert owner.post("/api/expenses", {"item": "holiday", "amount": 100}).status_code == 400
    assert owner.post("/api/expenses", {"item": "water", "amount": 100, "spent_at": day(2)}).status_code == 400
    assert staff.post("/api/expenses", {"item": "water", "amount": 100}).status_code == 403

    # A mistake can be removed; payroll rows can't be removed from here.
    eid = rent.get_json()["id"]
    assert staff.delete(f"/api/expenses/{eid}").status_code == 403
    assert owner.delete(f"/api/expenses/{eid}").status_code == 200
    assert all(e["id"] != eid for e in owner.get("/api/expenses").get_json()["expenses"])
    owner.post("/api/employees", {"full_name": "Hana", "position": "Cashier", "gross_salary": money.etb(8_000)})
    run = owner.post("/api/payroll/generate", {"period": this_month()}).get_json()["runs"][0]
    owner.post(f"/api/payroll/{run['id']}/pay")
    pay_row = next(e for e in owner.get("/api/expenses").get_json()["expenses"] if e["category"] == "payroll")
    assert owner.delete(f"/api/expenses/{pay_row['id']}").status_code == 409


def test_only_watched_products_are_low_or_missing(app, owner, staff):
    CIPRO = 8
    inv = lambda: {r["id"]: r for r in owner.get("/api/inventory").get_json()["low"]}
    # Not watched (reorder level 0): never listed, even with nothing on the shelf.
    assert owner.patch(f"/api/products/{CIPRO}", json={"reorder_level": 0}).status_code == 200
    assert CIPRO not in inv()
    assert "Ciprobay" not in owner.get("/api/inventory/order-list").get_data(as_text=True)
    # The owner chooses to watch it: alert at 30 strips or fewer.
    assert owner.patch(f"/api/products/{CIPRO}", json={"reorder_level": 30}).get_json()["reorder_level"] == 30
    assert CIPRO in inv()
    # Stop watching again: gone from the list, and an empty value means the same as 0.
    assert owner.patch(f"/api/products/{CIPRO}", json={"reorder_level": ""}).get_json()["reorder_level"] == 0
    assert CIPRO not in inv()


# ---------------------------------------------------------------------------
# Auth, seeds, schema export
# ---------------------------------------------------------------------------
def test_login_lockout(app):
    client = client_for(app)
    for _ in range(5):
        assert client.post("/api/auth/login", json={"username": STAFF[0], "pin": "0000"}).status_code == 401
    r = client.post("/api/auth/login", json={"username": STAFF[0], "pin": STAFF[1]})
    assert r.status_code == 401 and "Too many" in r.get_json()["error"]["message"]


def test_staff_app_assignment(app, owner, staff):
    # The owner always opens all three apps; staff get Counter and Inventory by default.
    assert owner.get("/api/auth/me").get_json()["user"]["apps"] == ["counter", "inventory", "owner"]
    assert staff.get("/api/auth/me").get_json()["user"]["apps"] == ["counter", "inventory"]

    users = owner.get("/api/users").get_json()["users"]
    sid = next(u["id"] for u in users if u["username"] == STAFF[0])
    assert owner.patch(f"/api/users/{sid}", json={"apps": ["inventory", "owner"]}).status_code == 200
    assert staff.get("/api/auth/me").get_json()["user"]["apps"] == ["inventory"]   # "owner" is never given to staff
    assert owner.patch(f"/api/users/{sid}", json={"apps": []}).status_code == 400  # at least one app
    assert staff.patch(f"/api/users/{sid}", json={"apps": ["counter"]}).status_code == 403

    r = owner.post("/api/users", json={"username": "kidist", "full_name": "Kidist", "role": "staff",
                                       "password": "4321", "apps": ["counter"]})
    assert r.status_code == 201
    r = client_for(app).post("/api/auth/login", json={"username": "kidist", "password": "4321"})
    assert r.get_json()["user"]["apps"] == ["counter"]


def test_demo_seed_loads_and_views_work(demo_app):
    owner = login(demo_app, ("selam", "1234"))
    staff = login(demo_app, ("dawit", "2468"))
    assert staff.get("/api/auth/me").get_json()["user"]["role"] == "staff"
    inv = staff.get("/api/inventory").get_json()
    assert inv["low"] and inv["slow"] and inv["in_stock"]
    push = staff.get("/api/inventory/push").get_json()
    assert push["queue"] and push["expired"]
    assert any(r["push_active"] for r in push["queue"])
    ov = owner.get("/api/finance/overview?group=month").get_json()
    assert ov["totals"]["sell"] > 0 and ov["totals"]["payroll"] > 0
    assert ov["first_day"] and ov["first_day"] < ov["start"]   # the chart can be moved back to the first sale
    assert len(owner.get(f"/api/payroll?period={this_month()}").get_json()["runs"]) == 3
    # New rows after a seeded load must not collide with seeded ids.
    sale = sell(staff, [{"product_id": AMOXIL, "qty": 1}])
    assert sale.status_code == 201, sale.get_json()


def test_transactions_list_and_excel(demo_app):
    from io import BytesIO
    from openpyxl import load_workbook
    owner = login(demo_app, ("selam", "1234"))
    staff = login(demo_app, ("dawit", "2468"))
    sale = sell(staff, [{"product_id": AMOXIL, "qty": 1}]).get_json()
    start = day(-90)
    r = owner.get(f"/api/finance/transactions?from={start}&to={day(0)}").get_json()
    rows = r["rows"]
    kinds = {x["type"] for x in rows}
    assert kinds == {"sale", "purchase", "expense"}
    assert rows == sorted(rows, key=lambda x: x["at"], reverse=True)
    mine = next(x for x in rows if x["type"] == "sale" and x["ref_id"] == sale["id"])
    assert mine["amount"] == sale["total"] and mine["status"] == "completed" and "Amoxil" in mine["description"]
    assert all(x["amount"] < 0 for x in rows if x["type"] != "sale")
    assert any(x["status"] == "void" for x in rows)                     # the demo's voided sale is listed ...
    counted = [x for x in rows if x["status"] != "void"]                # ... but not counted
    assert r["totals"]["money_in"] == sum(x["amount"] for x in counted if x["amount"] > 0)
    assert r["totals"]["net"] == r["totals"]["money_in"] - r["totals"]["money_out"]

    only_sales = owner.get(f"/api/finance/transactions?from={start}&to={day(0)}&type=sale&status=void").get_json()["rows"]
    assert only_sales and all(x["type"] == "sale" and x["status"] == "void" for x in only_sales)
    found = owner.get(f"/api/finance/transactions?from={start}&to={day(0)}&q={mine['id']}").get_json()["rows"]
    assert [x["id"] for x in found] == [mine["id"]]
    assert staff.get("/api/finance/transactions").status_code == 403

    x = owner.get(f"/api/finance/transactions/export?from={start}&to={day(0)}")
    assert x.status_code == 200 and "spreadsheetml" in x.headers["content-type"]
    wb = load_workbook(BytesIO(x.get_data()))
    sheet = wb["Transactions"]
    assert [c.value for c in sheet[1]][:3] == ["Transaction ID", "Date", "Time"]
    assert sheet.max_row == len(rows) + 1
    assert wb["Summary"]["B5"].value == r["totals"]["money_in"] / 100

    # Text that looks like a formula stays text (a staff name typed as "=..." can't run in Excel).
    data = {"start": start, "end": day(0), "totals": r["totals"],
            "rows": [{**rows[0], "by": '=HYPERLINK("http://x","y")', "description": "=1+1"}]}
    from pharmacy_api import transactions as tx
    cells = load_workbook(BytesIO(tx.to_xlsx(data)))["Transactions"][2]
    assert all(c.data_type != "f" for c in cells)

    two = [rows[0]["id"], rows[1]["id"]]
    x = owner.get(f"/api/finance/transactions/export?from={start}&to={day(0)}&ids={','.join(two)}")
    sheet = load_workbook(BytesIO(x.get_data()))["Transactions"]
    assert sorted(c.value for c in sheet["A"][1:]) == sorted(two)


def test_sqlite_export_is_up_to_date():
    r = subprocess.run([sys.executable, str(ROOT / "db" / "tools" / "export_sqlite.py"), "--check"],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


def test_offline_split_with_stale_total_is_reconciled_not_lost(app, staff):
    stock_in(staff, [{"product_id": NIVEA, "qty": 2, "buy_price": 69000, "expiry_date": day(500)}])
    op = {"client_uuid": new_uuid(), "type": "sale",
          "payload": {"items": [{"product_id": NIVEA, "qty": 1}], "payment_method": "split", "offline": True,
                      "payments": [{"method": "cash", "amount": 50000}, {"method": "telebirr", "amount": 40000}]}}
    res = staff.post("/api/sync", {"ops": [op]}).get_json()["results"][0]
    assert res["status"] == "applied"
    assert scalar(app, "SELECT SUM(amount) FROM sale_payments") == 95000
    assert scalar(app, "SELECT COUNT(*) FROM audit_log WHERE action = 'sale.split_adjusted'") == 1


def test_login_is_always_required(app):
    client = client_for(app)
    assert client.get("/api/catalog").status_code == 401
    assert client.get("/api/auth/me").status_code == 401


def test_owner_env_creates_the_owner_and_resets_its_pin(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'env.db'}"
    monkeypatch.setenv("OWNER_USERNAME", "boss")
    monkeypatch.setenv("OWNER_PIN", "4321")
    app = create_app(url)
    client = client_for(app)
    r = client.post("/api/auth/login", json={"username": "boss", "pin": "4321"})
    assert r.status_code == 200, r.get_json()
    assert r.get_json()["user"]["role"] == "owner"

    # Changing OWNER_PIN on the host is how the owner gets back in.
    monkeypatch.setenv("OWNER_PIN", "98765")
    client = client_for(create_app(url))
    assert client.post("/api/auth/login", json={"username": "boss", "pin": "4321"}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "boss", "pin": "98765"}).status_code == 200


def test_users_can_have_a_password_instead_of_a_pin(app, owner):
    # Owner adds a pharmacist with a password, then one with a PIN.
    assert owner.post("/api/users", json={"username": "abebe", "full_name": "Abebe", "role": "staff",
                                          "password": "Teff-2026!"}).status_code == 201
    assert owner.post("/api/users", json={"username": "liya", "full_name": "Liya", "role": "staff",
                                          "pin": "5555"}).status_code == 201
    client = client_for(app)
    ok = client.post("/api/auth/login", json={"username": "abebe", "password": "Teff-2026!"})
    assert ok.status_code == 200 and ok.get_json()["user"]["role"] == "staff"
    assert client.post("/api/auth/login", json={"username": "abebe", "password": "teff-2026!"}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "liya", "password": "5555"}).status_code == 200
    assert client.post("/api/auth/login", json={"username": "liya", "pin": "5555"}).status_code == 200

    # Too short to be either is refused, with the rule in the message.
    r = owner.post("/api/users", json={"username": "x", "role": "staff", "password": "abc"})
    assert r.status_code == 400 and "password" in r.get_json()["error"]["message"]
    assert owner.post("/api/users", json={"username": "y", "role": "staff", "pin": "12"}).status_code == 400

    # Switching someone from a PIN to a password.
    uid = scalar(app, "SELECT id FROM users WHERE username = 'liya'")
    assert owner.patch(f"/api/users/{uid}", json={"password": "Liya pharmacy"}).status_code == 200
    assert client.post("/api/auth/login", json={"username": "liya", "pin": "5555"}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "liya", "password": "Liya pharmacy"}).status_code == 200


def test_owner_env_accepts_a_password(tmp_path, monkeypatch):
    monkeypatch.setenv("OWNER_USERNAME", "mohammed")
    monkeypatch.setenv("OWNER_PASSWORD", "Betel pharmacy 1")
    monkeypatch.delenv("OWNER_PIN", raising=False)
    client = client_for(create_app(f"sqlite:///{tmp_path / 'pw.db'}"))
    r = client.post("/api/auth/login", json={"username": "mohammed", "password": "Betel pharmacy 1"})
    assert r.status_code == 200 and r.get_json()["user"]["role"] == "owner"


def test_owner_can_edit_a_user_name_username_and_role(app, owner):
    owner.post("/api/users", json={"username": "dann", "full_name": "Daniel", "role": "staff", "pin": "4321"})
    uid = scalar(app, "SELECT id FROM users WHERE username = 'dann'")

    # Rename, change the username, and promote to owner.
    r = owner.patch(f"/api/users/{uid}", json={"full_name": "Daniel Feyisa", "username": "daniel", "role": "owner"})
    assert r.status_code == 200, r.get_json()
    row = client_for(app)
    ok = row.post("/api/auth/login", json={"username": "daniel", "pin": "4321"})
    assert ok.status_code == 200 and ok.get_json()["user"]["role"] == "owner"

    # A taken username is refused.
    assert owner.patch(f"/api/users/{uid}", json={"username": "owner1"}).status_code == 409
    # The owner cannot strip their own owner role (last-owner safety).
    me_id = scalar(app, "SELECT id FROM users WHERE username = 'owner1'")
    assert owner.patch(f"/api/users/{me_id}", json={"role": "staff"}).status_code == 400


@pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="the race needs PostgreSQL (SQLite writes one at a time)")
def test_same_offline_sale_arriving_twice_at_once_is_recorded_once(app, owner):
    """A sale that timed out at the counter may still be on its way when the outbox
    sends it again. Both copies arriving at the same moment must give one sale and
    a clean answer for both (no server error)."""
    import threading
    from pharmacy_api import services as svc
    stock_in(owner, [{"product_id": NIVEA, "qty": 50, "buy_price": 69000, "expiry_date": day(500)}])
    db = app.state.db
    c0 = db.connect()
    user = c0.one("SELECT * FROM users WHERE role = 'staff'")
    c0.close()
    for _ in range(20):
        uid = new_uuid()
        op = {"client_uuid": uid, "type": "sale",
              "payload": {"items": [{"product_id": NIVEA, "sell_mode": "unit", "qty": 1}], "payment_method": "cash", "offline": True}}
        gate = threading.Barrier(2)
        out, errors = [], []

        def send():
            conn = db.connect()
            try:
                gate.wait()
                out.extend(svc.apply_sync(conn, dict(user), [op]))
            except Exception as exc:   # what the server would answer with a 500
                errors.append(repr(exc))
            finally:
                conn.close()

        threads = [threading.Thread(target=send) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert errors == []
        assert sorted(r["status"] for r in out) in (["applied", "duplicate"], ["applied", "applied"])
        c = db.connect()
        assert c.scalar("SELECT COUNT(*) FROM sales WHERE client_uuid = ?", (uid,)) == 1
        c.close()
