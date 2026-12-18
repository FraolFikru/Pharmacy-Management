#!/usr/bin/env python3
"""Generate db/seeds/020_demo.sql by simulating ~11 weeks of shop activity.

Rather than hand-written rows (whose totals would drift), this script drives the
real service layer (stock-ins, FEFO counter sales, push discounts, payroll)
on a throwaway SQLite database with a simulated clock, then dumps the rows as
portable INSERT statements. Every timestamp/date is written as a relative
token ('{{T-3 10:15}}', '{{D+40}}', '{{M-1}}'), so the demo always looks
current: batches are near their alert windows on the day you load it.

    python db/tools/gen_demo_seed.py          # rewrite 020_demo.sql
"""
from __future__ import annotations

import random
import re
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "api"))

from pharmacy_api import money, services  # noqa: E402
from pharmacy_api.db import SHOP_TZ, Database  # noqa: E402

OUT = ROOT / "db" / "seeds" / "020_demo.sql"
ANCHOR = date(2026, 11, 24)  # any date works; output is relative to it
RNG = random.Random(20261124)

PINS = {  # username -> (full name, role, pin hash); the PINs are listed in the README
    "selam": ("Selam Tesfaye", "owner",
              "pbkdf2_sha256$120000$selam-demo-salt$12cc5920aa4fc1667316347927243c922ba155c497a54ff8663a0294a5ef82d9"),
    "dawit": ("Dawit Bekele", "staff",
              "pbkdf2_sha256$120000$dawit-demo-salt$5ca5b09e776fb3c00b05707169a828e3b1e011f54fb8ff7f1acb4af204f8bf35"),
    "hana": ("Hana Girma", "staff",
             "pbkdf2_sha256$120000$hana-demo-salt$c3a6236feae269c3a01974644a53c066b778840e43fb475c0e6a177367edb752"),
}

_clock: list[datetime] = [datetime.now(timezone.utc)]


def at(day_offset: int, hh: int, mm: int = 0) -> datetime:
    d = ANCHOR + timedelta(days=day_offset)
    _clock[0] = datetime.combine(d, time(hh, mm), SHOP_TZ).astimezone(timezone.utc)
    return _clock[0]


services.now_utc = lambda: _clock[0]  # simulated clock for the whole service layer


def D(offset: int) -> str:
    return (ANCHOR + timedelta(days=offset)).isoformat()


def main() -> None:
    db = Database("sqlite://")
    conn = db.connect()
    db.init_schema(conn)
    db.run_seed(conn, "010_reference.sql", today=ANCHOR)

    at(-80, 9)
    users = {}
    for uname, (full, role, h) in PINS.items():
        users[uname] = conn.insert(
            "INSERT INTO users (username, full_name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (uname, full, role, h, True, _clock[0]))
    owner = conn.one("SELECT * FROM users WHERE username = 'selam'")
    dawit = conn.one("SELECT * FROM users WHERE username = 'dawit'")
    hana = conn.one("SELECT * FROM users WHERE username = 'hana'")

    for e in ({"user_id": users["dawit"], "full_name": "Dawit Bekele", "position": "Pharmacist", "gross_salary": money.etb(14_500)},
              {"user_id": users["hana"], "full_name": "Hana Girma", "position": "Cashier / Druggist", "gross_salary": money.etb(8_000)},
              {"full_name": "Meron Alemu", "position": "Cleaner (part-time)", "gross_salary": money.etb(3_200)}):
        services.upsert_employee(conn, owner, e)

    # ---- Stock-in: opening delivery, ~11 weeks ago ---------------------------
    def L(pid, qty, buy, expiry, batch, mode=None):
        line = {"product_id": pid, "qty": qty, "buy_price": money.etb(buy), "expiry_date": expiry, "batch_no": batch}
        if mode:
            line["qty_mode"] = mode
        return line

    at(-75, 10, 30)
    services.receive_stock(conn, owner, {"supplier_id": 1, "invoice_no": "APW-50112", "payment_method": "cbe", "lines": [
        L(1, 12, 230, D(420), "PAN2401"),
        L(2, 40, 620, D(70), "AMX2307"),          # big batch, expires inside its 90-day window -> push queue
        L(3, 14, 590, D(500), "AUG2405"),          # small -> goes low
        L(4, 14, 270, D(380), "BRU2402"),          # goes low
        L(5, 8, 400, D(450), "OMZ2403"),
        L(6, 8, 310, D(520), "GLU2406"),
        L(7, 8, 195, D(610), "AML2410"),
        L(8, 4, 500, D(330), "CIP2311"),
        L(9, 20, 190, D(-5), "SEP2302"),           # expired a few days ago -> remove from shelf
        L(10, 40, 30, D(700), "ZEN2409"),
        L(11, 300, 14, D(640), "ORS2408"),
        L(12, 45, 260, D(40), "VTC2312"),         # inside window -> push queue
        L(15, 6, 330, D(480), "ZYR2404"),
        L(16, 6, 150, D(560), "FER2407"),
    ]})
    at(-75, 11, 10)
    services.receive_stock(conn, owner, {"supplier_id": 3, "invoice_no": "BMS-1187", "payment_method": "telebirr", "lines": [
        L(13, 10, 300, D(300), "VOL2405"),
        L(14, 4, 470, D(410), "VEN2406"),          # never sold -> slow mover
    ]})
    at(-74, 9, 40)
    services.receive_stock(conn, dawit, {"supplier_id": 2, "invoice_no": "MBD-7731", "payment_method": "cash", "lines": [
        L(17, 70, 690, D(45), "NIV-L-0923"),       # lotion near its 60-day window -> pushed
        L(18, 15, 300, D(700), "VAS-0124"),
        L(19, 30, 340, D(600), "REX-0224"),
        L(20, 10, 275, D(600), "NRO-0224"),
        L(21, 10, 1250, D(900), "MOL-0624"),
        L(22, 6, 1480, D(900), "PAM-0624"),
        L(23, 8, 370, D(500), "JBO-0324"),
        L(24, 8, 500, D(700), "DET-0124"),
        L(25, 60, 150, D(400), "COL-0424"),
        L(26, 30, 120, D(800), "ALW-0524"),
        L(27, 55, 360, D(55), "NAL-0823"),         # inside 60-day window
        L(28, 6, 330, D(650), "SUN-0224"),         # never sold -> slow mover
        L(29, 8, 240, D(500), "SAN-0324"),
        L(30, 12, 270, D(520), "HUG-0424"),
    ]})

    # ---- Auto re-order -------------------------------------------------------
    # Most items are re-ordered when they run low (that is how the shop really
    # runs). A few are deliberately NOT re-ordered so the Low / Missing view has
    # something to show on the day the demo is loaded.
    restock_spec = {  # product_id: (supplier, packs, buy price per pack ETB)
        1: (1, 15, 235), 2: (1, 10, 620), 5: (1, 8, 400), 6: (1, 8, 310), 7: (1, 8, 195), 8: (1, 4, 500),
        9: (1, 6, 190), 10: (1, 40, 30), 12: (1, 10, 260), 13: (3, 8, 300), 15: (1, 6, 330),
        16: (1, 8, 150), 17: (2, 12, 690), 18: (2, 15, 300), 20: (2, 10, 275), 21: (2, 10, 1250),
        22: (2, 6, 1480), 23: (2, 8, 370), 24: (2, 8, 500), 26: (2, 30, 120), 27: (2, 10, 360),
        29: (2, 8, 240), 30: (2, 12, 270),
    }
    keep_low = {3, 4, 11, 19, 25}  # Augmentin, Brufen, ORS, Rexona, Colgate
    invoice_seq = [60000]

    def auto_restock(day: int) -> None:
        on_day = ANCHOR + timedelta(days=day)
        due: dict[int, list] = {}
        for pid, (sup, packs, buy) in restock_spec.items():
            p = services.get_product(conn, pid)
            if services.sellable_units(conn, pid, on_day) <= p["reorder_level"] * 1.5:
                exp = D(day + RNG.randint(420, 720))
                due.setdefault(sup, []).append(L(pid, packs, buy, exp, f"R{day + 100:03d}-{pid:02d}"))
        for sup, lines in due.items():
            at(day, 8, 15 + sup)
            invoice_seq[0] += RNG.randint(3, 40)
            prefix = {1: "APW", 2: "MBD", 3: "BMS"}[sup]
            services.receive_stock(conn, RNG.choice([dawit, owner]), {
                "supplier_id": sup, "invoice_no": f"{prefix}-{invoice_seq[0]}",
                "payment_method": RNG.choice(["cash", "cbe", "telebirr"]), "lines": lines})

    # ---- Counter sales ----------------------------------------------------------
    # (product_id, weight, unit|pack|mix)
    menu = [(1, 30, "mix"), (2, 14, "unit"), (3, 6, "unit"), (4, 14, "unit"), (5, 10, "unit"), (6, 8, "mix"),
            (7, 8, "mix"), (8, 4, "unit"), (9, 3, "unit"), (10, 6, "unit"), (11, 10, "unit"), (12, 1, "unit"),
            (13, 2, "unit"), (15, 6, "unit"), (16, 5, "unit"), (17, 2, "unit"), (18, 3, "unit"), (19, 2, "unit"),
            (20, 2, "unit"), (21, 2, "unit"), (22, 1, "unit"), (23, 1, "unit"), (24, 1, "unit"), (25, 4, "unit"),
            (26, 4, "unit"), (27, 1, "unit"), (29, 1, "unit"), (30, 2, "unit")]
    ids, weights = [m[0] for m in menu], [m[1] for m in menu]
    modes = {m[0]: m[2] for m in menu}
    cashiers = [dawit, hana, hana, dawit, owner]

    pushed_lotion = False
    for day in range(-60, 0):
        if day % 3 == 0:
            auto_restock(day)
        if day == -12 and not pushed_lotion:
            at(day, 8, 30)
            b = conn.one("SELECT id FROM batches WHERE batch_no = 'NIV-L-0923'")
            services.set_push(conn, dawit, b["id"], True, 1000)   # 10 % off to clear before expiry
            pushed_lotion = True
        weekday = (ANCHOR + timedelta(days=day)).weekday()
        n_sales = RNG.randint(22, 32) if weekday < 5 else RNG.randint(28, 38)
        if weekday == 6:
            n_sales = RNG.randint(10, 16)  # short Sunday hours
        minutes = sorted(RNG.sample(range(8 * 60 + 5, 20 * 60 + 30), n_sales))
        for mins in minutes:
            at(day, mins // 60, mins % 60)
            on_day = ANCHOR + timedelta(days=day)
            items, used = [], set()
            for _ in range(RNG.choice([1, 1, 1, 2, 2, 3])):
                pid = RNG.choices(ids, weights)[0]
                if pid in used:
                    continue
                p = services.get_product(conn, pid)
                mode = modes[pid]
                sell_mode = "pack" if mode == "mix" and RNG.random() < 0.2 else "unit"
                qty = 1 if sell_mode == "pack" else RNG.choice([1, 1, 1, 2, 2, 3])
                units = qty * (p["units_per_pack"] if sell_mode == "pack" else 1)
                if services.sellable_units(conn, pid, on_day) < units:
                    continue
                used.add(pid)
                items.append({"product_id": pid, "sell_mode": sell_mode, "qty": qty})
            if not items:
                continue
            draft_total = sum((services.get_product(conn, i["product_id"])["sell_price_pack"] if i["sell_mode"] == "pack"
                               else services.get_product(conn, i["product_id"])["sell_price_unit"]) * i["qty"] for i in items)
            r = RNG.random()
            user = RNG.choice(cashiers)
            payload = {"items": items}
            if r < 0.55:
                payload["payment_method"] = "cash"
            elif r < 0.83:
                payload["payment_method"] = "telebirr"
                payload["reference"] = f"TB{RNG.randint(10**9, 10**10 - 1)}"
            elif r < 0.95 or draft_total < money.etb(200):
                payload["payment_method"] = "cbe"
                payload["reference"] = f"FT{RNG.randint(10**8, 10**9 - 1)}"
            else:
                payload["payment_method"] = "split"
                payload["_split"] = True
            if payload.pop("_split", False):
                # Split cash + Telebirr. Push discounts change the total, so ask
                # the service: a mismatch error reports the real total.
                guess = draft_total
                for _ in range(2):
                    cash = (guess // 2 // 1000) * 1000 or guess // 2
                    payload["payments"] = [{"method": "cash", "amount": cash},
                                           {"method": "telebirr", "amount": guess - cash,
                                            "reference": f"TB{RNG.randint(10**9, 10**10 - 1)}"}]
                    try:
                        services.record_sale(conn, user, payload)
                        break
                    except services.ServiceError as exc:
                        guess = exc.extra["total"]
                continue
            services.record_sale(conn, user, payload)

    # One voided sale (owner) and one offline-synced sale replayed twice.
    at(-6, 18, 40)
    last = conn.one("SELECT id FROM sales WHERE status = 'completed' ORDER BY id DESC LIMIT 1")
    services.void_sale(conn, owner, last["id"], "Customer returned unopened item")
    at(-3, 13, 5)
    op = {"client_uuid": "3f6c2a7e-demo-4b1d-9a0e-offline00001", "type": "sale",
          "payload": {"items": [{"product_id": 11, "sell_mode": "unit", "qty": 4}], "payment_method": "cash",
                      "offline": True, "sold_at": at(-3, 11, 52).isoformat()}}
    at(-3, 13, 5)
    services.apply_sync(conn, hana, [op])
    services.apply_sync(conn, hana, [op])  # replay is a no-op

    # ---- Expenses & payroll -----------------------------------------------------
    first_this = ANCHOR.replace(day=1)
    first_prev = (first_this - timedelta(days=1)).replace(day=1)
    for first in (first_prev, first_this):
        off = (first - ANCHOR).days
        if off >= -75:
            at(off, 9, 0)
            services.add_expense(conn, owner, {"category": "rent", "amount": money.etb(15_000), "note": "Shop rent"})
            at(off + 4, 15, 0)
            services.add_expense(conn, owner, {"category": "utilities", "amount": money.etb(1_350),
                                               "note": "EEU electricity + water"})
    prev_period = first_prev.strftime("%Y-%m")
    this_period = first_this.strftime("%Y-%m")
    at((first_this - ANCHOR).days - 2, 17, 0)
    for run in services.generate_payroll(conn, owner, prev_period):
        services.mark_payroll_paid(conn, owner, run["id"])
    at(-1, 18, 0)
    services.generate_payroll(conn, owner, this_period)  # drafts for this month

    conn.raw.execute("DELETE FROM audit_log")
    write_sql(conn, prev_period, this_period)
    print(f"wrote {OUT.relative_to(ROOT)}")
    for t in ("sales", "sale_items", "batches", "purchases", "payroll_runs", "expenses", "alerts"):
        print(f"  {t}: {conn.scalar(f'SELECT COUNT(*) FROM {t}')}")


# -------------------------------------------------------------------------------
# Dump
# -------------------------------------------------------------------------------
TABLES = ["users", "employees", "purchases", "batches", "sales", "sale_items", "sale_payments",
          "expenses", "payroll_runs", "alerts", "sync_ops"]


def boolean_columns() -> dict[str, set[str]]:
    src = (ROOT / "db" / "postgres" / "001_schema.sql").read_text()
    out: dict[str, set[str]] = {}
    for m in re.finditer(r"CREATE TABLE IF NOT EXISTS (\w+) \((.*?)\n\);", src, re.S):
        out[m.group(1)] = set(re.findall(r"^\s+(\w+)\s+BOOLEAN", m.group(2), re.M))
    return out


def ts_token(v: str) -> str:
    dt = datetime.fromisoformat(v).astimezone(SHOP_TZ)
    off = (dt.date() - ANCHOR).days
    return "{{T%+d %02d:%02d}}" % (off, dt.hour, dt.minute)


def write_sql(conn, prev_period: str, this_period: str) -> None:
    bools = boolean_columns()
    months = {prev_period: "{{M-1}}", this_period: "{{M+0}}"}
    parts = [
        "-- =====================================================================",
        "-- 020_demo.sql — GENERATED by db/tools/gen_demo_seed.py; do not hand-edit.",
        "-- ~11 weeks of activity for a 3-person pharmacy + cosmetics shop: stock-ins,",
        "-- FEFO counter sales (Cash / Telebirr / CBE / split), a push-to-sell batch,",
        "-- an expired batch, low-stock items, slow movers, one voided sale, one",
        "-- offline-synced sale, rent/utilities and two months of payroll.",
        "-- Dates are relative tokens rendered at load time by the seed runner.",
        "-- Demo logins:  selam / 1234 (owner)   dawit / 2468 (staff)   hana / 1357 (staff)",
        "-- =====================================================================",
        "",
    ]
    for table in TABLES:
        rows = conn.all(f"SELECT * FROM {table} ORDER BY 1")
        if not rows:
            continue
        cols = list(rows[0].keys())
        parts.append(f"INSERT INTO {table} ({', '.join(cols)}) VALUES")
        vals = []
        for r in rows:
            out = []
            for c in cols:
                v = r[c]
                if v is None:
                    out.append("NULL")
                elif c in bools.get(table, set()):
                    out.append("TRUE" if v else "FALSE")
                elif isinstance(v, (int, float)):
                    out.append(str(v))
                elif c.endswith("_at") or c in ("locked_until",):
                    out.append(f"'{ts_token(v)}'")
                elif c == "expiry_date":
                    out.append("'{{D%+d}}'" % (date.fromisoformat(v) - ANCHOR).days)
                elif c == "period":
                    out.append(f"'{months[v]}'")
                else:
                    s = str(v)
                    for real, tok in months.items():
                        s = s.replace(real, tok)
                    out.append("'" + s.replace("'", "''") + "'")
            vals.append("  (" + ", ".join(out) + ")")
        parts.append(",\n".join(vals) + ";")
        parts.append("")
    OUT.write_text("\n".join(parts), encoding="utf-8")


if __name__ == "__main__":
    main()
