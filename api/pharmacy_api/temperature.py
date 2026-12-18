"""Storage temperature log and check reminders.

The drug shop standard (ES 7085:2024) keeps medicines that need a cold chain in a
fridge at 2-8 °C (5.1.4.12) and has the fridge temperature "monitored and
recorded twice daily (morning and early afternoon)" (5.1.4.15). The shop sets its
own check times; the default is 08:00 and 14:00.

Each check time is a slot. A slot's window opens an hour before the check time
and runs until the next slot's window opens (the last one until midnight), so a
reading always belongs to exactly one slot:

    upcoming  window not open yet
    soon      window open, before the check time (fine to record early)
    due       past the check time, no reading yet
    overdue   more than an hour past the check time, no reading yet
    missed    the window closed without a reading
    done      a fridge reading was recorded in the window

Readings are stored in tenths of a degree (4.5 °C -> 45), like money in santim.
"""
from __future__ import annotations

import re
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from .db import SHOP_TZ, Conn
from .services import ServiceError, audit, now_utc, parse_ts, setting

EARLY = timedelta(hours=1)      # a check can be recorded up to an hour early
LATE = timedelta(hours=1)       # after this, a due check is overdue
PLACES = ("fridge", "room")


def check_times(conn: Conn) -> list[time]:
    return parse_times(setting(conn, "temp_check_times"))


def parse_times(raw: Any) -> list[time]:
    items = raw if isinstance(raw, list) else str(raw or "").split(",")
    out = set()
    for item in items:
        s = str(item).strip()
        if not s:
            continue
        m = re.fullmatch(r"(\d{1,2}):(\d{2})", s)
        if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
            raise ServiceError("invalid_field", f"{s!r} is not a time like 08:00.")
        out.add(time(int(m.group(1)), int(m.group(2))))
    if len(out) > 6:
        raise ServiceError("invalid_field", "Up to 6 check times a day.")
    return sorted(out)


def ranges(conn: Conn) -> dict[str, dict[str, float]]:
    def num(key: str) -> float:
        try:
            return float(setting(conn, key))
        except ValueError:
            raise ServiceError("invalid_field", f"Setting {key} must be a number.")
    return {"fridge": {"min": num("fridge_min_c"), "max": num("fridge_max_c")},
            "room": {"min": num("room_min_c"), "max": num("room_max_c")}}


def _tenths(v: Any, field: str) -> int:
    try:
        d = Decimal(str(v).replace(",", ".").strip())
    except (InvalidOperation, ValueError):
        raise ServiceError("invalid_field", f"{field} must be a temperature like 4.5.")
    if not d.is_finite() or d < -30 or d > 60:
        raise ServiceError("invalid_field", f"{field} must be between -30 and 60 °C.")
    return int((d * 10).to_integral_value())


def record(conn: Conn, user: dict, data: dict) -> list[dict]:
    """{fridge: 4.5, room: 22, note: "..."}: at least one reading is required."""
    rng = ranges(conn)
    note = (data.get("note") or "").strip()[:500] or None
    rows = []
    ts = now_utc()
    with conn.transaction():
        for place in PLACES:
            v = data.get(place)
            if v in (None, ""):
                continue
            dc = _tenths(v, place)
            ok = rng[place]["min"] * 10 <= dc <= rng[place]["max"] * 10
            rid = conn.insert(
                "INSERT INTO temperature_logs (place, reading_dc, in_range, note, user_id, recorded_at) "
                "VALUES (?, ?, ?, ?, ?, ?)", (place, dc, ok, note, user["id"], ts))
            audit(conn, user, "temperature.record", "temperature_log", rid, place=place, reading_c=dc / 10,
                  in_range=ok)
            rows.append({"id": rid, "place": place, "reading_c": dc / 10, "in_range": ok})
    if not rows:
        raise ServiceError("invalid_field", "Enter the fridge temperature (and the room's, if you check it).")
    return rows


def set_schedule(conn: Conn, user: dict, times: Any) -> list[str]:
    parsed = parse_times(times)
    value = ",".join(t.strftime("%H:%M") for t in parsed)
    with conn.transaction():
        conn.execute("DELETE FROM settings WHERE key = ?", ("temp_check_times",))
        conn.execute("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)",
                     ("temp_check_times", value, now_utc()))
        audit(conn, user, "temperature.schedule", times=value)
    return [t.strftime("%H:%M") for t in parsed]


def _at(day: date, t: time) -> datetime:
    return datetime.combine(day, t, SHOP_TZ)


def day_slots(times: list[time], readings: list[dict], day: date, now: datetime) -> list[dict]:
    """The check slots of one shop day, given that day's fridge readings."""
    slots = []
    for i, t in enumerate(times):
        opens = _at(day, t) - EARLY
        closes = _at(day, times[i + 1]) - EARLY if i + 1 < len(times) else _at(day + timedelta(days=1), time(0))
        hit = next((r for r in readings if opens <= parse_ts(r["recorded_at"]).astimezone(SHOP_TZ) < closes), None)
        due = _at(day, t)
        if hit:
            state = "done"
        elif now >= closes:
            state = "missed"
        elif now < opens:
            state = "upcoming"
        elif now < due:
            state = "soon"
        elif now < due + LATE:
            state = "due"
        else:
            state = "overdue"
        slots.append({"time": t.strftime("%H:%M"), "state": state,
                      "reading_c": hit["reading_dc"] / 10 if hit else None,
                      "in_range": bool(hit["in_range"]) if hit else None})
    return slots


def _readings(conn: Conn, start: date, end: date) -> list[dict]:
    lo = _at(start, time(0)).astimezone(now_utc().tzinfo)
    hi = _at(end + timedelta(days=1), time(0)).astimezone(now_utc().tzinfo)
    rows = conn.all(
        "SELECT t.*, u.full_name AS recorded_by FROM temperature_logs t LEFT JOIN users u ON u.id = t.user_id "
        "WHERE t.recorded_at >= ? AND t.recorded_at < ? ORDER BY t.recorded_at DESC", (lo, hi))
    for r in rows:
        r["in_range"] = bool(r["in_range"])
        r["reading_c"] = r["reading_dc"] / 10
    return rows


def status(conn: Conn, now: datetime | None = None) -> dict:
    """Today's checks, what is due now, and whether the fridge is out of range."""
    now = (now or now_utc()).astimezone(SHOP_TZ)
    today = now.date()
    times = check_times(conn)
    fridge_today = [r for r in _readings(conn, today, today) if r["place"] == "fridge"]
    fridge_today.sort(key=lambda r: r["recorded_at"])
    slots = day_slots(times, fridge_today, today, now)
    last = conn.one("SELECT * FROM temperature_logs WHERE place = ? ORDER BY recorded_at DESC, id DESC LIMIT 1",
                    ("fridge",))
    if last:
        last = {"reading_c": last["reading_dc"] / 10, "in_range": bool(last["in_range"]),
                "recorded_at": last["recorded_at"]}
    pending = [s for s in slots if s["state"] in ("due", "overdue")]
    upcoming = [s for s in slots if s["state"] in ("upcoming", "soon")]
    return {
        "now": now.isoformat(timespec="minutes"),
        "times": [t.strftime("%H:%M") for t in times],
        "ranges": ranges(conn),
        "slots": slots,
        "due": pending[0] if pending else None,       # the check to do now
        "next": upcoming[0]["time"] if upcoming else None,
        "last_fridge": last,
        "out_of_range": bool(last and not last["in_range"]),
    }


def history(conn: Conn, days: int, now: datetime | None = None) -> dict:
    now = (now or now_utc()).astimezone(SHOP_TZ)
    today = now.date()
    start = today - timedelta(days=days - 1)
    times = check_times(conn)
    rows = _readings(conn, start, today)
    by_day: dict[date, list[dict]] = {}
    for r in rows:
        if r["place"] == "fridge":
            by_day.setdefault(parse_ts(r["recorded_at"]).astimezone(SHOP_TZ).date(), []).append(r)
    # Days before the first reading ever are left out: the shop had not started
    # keeping the log yet, so they are not "missed" checks.
    first = conn.one("SELECT MIN(recorded_at) AS at FROM temperature_logs")
    started = parse_ts(first["at"]).astimezone(SHOP_TZ).date() if first and first["at"] else today
    summary = []
    for i in range(days):
        d = today - timedelta(days=i)
        if d < started:
            break
        readings = sorted(by_day.get(d, []), key=lambda r: r["recorded_at"])
        summary.append({"date": d.isoformat(), "slots": day_slots(times, readings, d, now)})
    return {"readings": rows, "days": summary, "started": started.isoformat()}
