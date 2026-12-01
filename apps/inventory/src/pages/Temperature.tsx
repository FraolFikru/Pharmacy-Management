import { useState } from "react";
import type { FormEvent } from "react";
import { Icon } from "../components/Icon";
import { Alert, Badge, Button, Empty, Field, Input, Panel, Segmented, Status, Table, cx } from "../components/ui";
import { api, localDateTime } from "../lib/api";
import { dateLocale, useT } from "../lib/i18n";
import { useApi, useSync } from "../lib/session";
import {
  askForNotifications, fmtC, notificationsOn, notificationsSupported, rangeText, recordTemperature, setTempStatus,
  useTempStatus,
} from "../lib/temperature";
import type { Range, Reading, Slot, TempStatus } from "../lib/temperature";

interface Log { status: TempStatus; readings: Reading[]; days: { date: string; slots: Slot[] }[] }

const STATE_LABEL: Record<Slot["state"], string> = {
  upcoming: "Later today", soon: "Can be done now", due: "Due now", overdue: "Overdue", missed: "Missed", done: "Done",
};

export default function Temperature() {
  const t = useT();
  const { online } = useSync();
  const status = useTempStatus(true);
  const [days, setDays] = useState<"7" | "14" | "30">("14");
  const [tick, setTick] = useState(0);
  const log = useApi<Log>(online ? `/temperature?days=${days}` : null, [tick, status?.last_fridge?.recorded_at, status?.times.join(",")]);
  const s = status ?? log.data?.status ?? null;

  if (!online && !s) return <Alert tone="info" icon="cloud-off">{t("The temperature log needs a connection.")}</Alert>;
  if (!s) return <Empty icon="refresh" title={t("Loading…")} />;

  return (
    <div className="stack">
      <div className="two-col">
        <div className="stack">
          <TodayPanel s={s} />
          <RecordPanel s={s} onSaved={() => setTick((n) => n + 1)} />
        </div>
        <SchedulePanel s={s} />
      </div>

      <Panel title={t("History")} icon="bars"
        sub={t("The drug shop standard (ES 7085:2024, 5.1.4.15) asks for the fridge temperature to be recorded twice a day and the records kept.")}
        tools={<Segmented value={days} onChange={setDays} items={[{ id: "7", label: t("7 days") }, { id: "14", label: t("14 days") }, { id: "30", label: t("30 days") }]} />}>
        {log.error ? <Alert tone="bad">{log.error}</Alert> : !log.data ? <Empty icon="refresh" title={t("Loading…")} /> : (
          <div className="stack">
            <TempChart readings={log.data.readings.filter((r) => r.place === "fridge")} range={s.ranges.fridge} days={Number(days)} />
            <DayGrid days={log.data.days} times={s.times} />
            <ReadingsTable readings={log.data.readings} />
          </div>
        )}
      </Panel>
    </div>
  );
}

function TodayPanel({ s }: { s: TempStatus }) {
  const t = useT();
  return (
    <Panel title={t("Today's fridge checks")} icon="thermometer"
      sub={t("Fridge range {range}. A check can be recorded up to an hour early.", { range: rangeText(s.ranges.fridge) })}>
      {s.slots.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>{t("No check times set, so there are no reminders. Add them under Check times.")}</p>
      ) : (
        <div className="slot-row">
          {s.slots.map((sl) => (
            <div key={sl.time} className={cx("slot", sl.state, sl.in_range === false && "out")}>
              <b>{sl.time}</b>
              <span>{sl.state === "done" && sl.reading_c !== null ? fmtC(sl.reading_c) : t(STATE_LABEL[sl.state])}</span>
            </div>
          ))}
        </div>
      )}
      {s.out_of_range && s.last_fridge && (
        <Alert tone="bad" icon="thermometer">
          {t("Last fridge reading {v} is outside {range}. Protect the cold-chain medicines and check again.", {
            v: fmtC(s.last_fridge.reading_c), range: rangeText(s.ranges.fridge) })}
        </Alert>
      )}
    </Panel>
  );
}

function RecordPanel({ s, onSaved }: { s: TempStatus; onSaved: () => void }) {
  const t = useT();
  const [fridge, setFridge] = useState("");
  const [room, setRoom] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const out = (v: string, r: Range) => {
    const n = Number(v.replace(",", "."));
    return v.trim() !== "" && !Number.isNaN(n) && (n < r.min || n > r.max);
  };
  const fridgeOut = out(fridge, s.ranges.fridge);
  const roomOut = out(room, s.ranges.room);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!fridge.trim() && !room.trim()) return;
    setBusy(true); setMsg(null);
    try {
      await recordTemperature({ fridge: fridge || undefined, room: room || undefined, note: note || undefined });
      setMsg({ tone: "ok", text: t("Saved.") });
      setFridge(""); setRoom(""); setNote("");
      onSaved();
    } catch (ex) {
      setMsg({ tone: "bad", text: (ex as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title={t("Record a reading")} icon="pencil">
      <form className="stack tight" onSubmit={(e) => void save(e)}>
        <div className="form-grid">
          <Field label={`${t("Fridge")} (°C) *`} hint={rangeText(s.ranges.fridge)}>
            <Input className="num" inputMode="decimal" autoFocus value={fridge} placeholder="4.5"
              onChange={(e) => setFridge(e.target.value.replace(/[^\d.,-]/g, "").slice(0, 6))} />
          </Field>
          <Field label={`${t("Room")} (°C)`} hint={`${rangeText(s.ranges.room)} · ${t("optional")}`}>
            <Input className="num" inputMode="decimal" value={room} placeholder="22"
              onChange={(e) => setRoom(e.target.value.replace(/[^\d.,-]/g, "").slice(0, 6))} />
          </Field>
        </div>
        {(fridgeOut || roomOut) && (
          <Alert tone="bad" icon="thermometer">
            {fridgeOut
              ? t("Outside {range}. Write what you did: moved the medicines, adjusted the fridge, called a technician.", { range: rangeText(s.ranges.fridge) })
              : t("Room temperature outside {range}. Write what you did.", { range: rangeText(s.ranges.room) })}
          </Alert>
        )}
        <Field label={t("Note")} hint={fridgeOut || roomOut ? t("Recommended when a reading is out of range") : t("optional")}>
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <div className="row">
          <Button type="submit" variant="primary" icon="check" disabled={busy || (!fridge.trim() && !room.trim())}>
            {busy ? t("Saving…") : t("Save reading")}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function SchedulePanel({ s }: { s: TempStatus }) {
  const t = useT();
  const [times, setTimes] = useState<string[]>(s.times);
  const [add, setAdd] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [notify, setNotify] = useState(notificationsOn());
  const changed = times.join(",") !== s.times.join(",");

  function addTime() {
    if (!/^\d{2}:\d{2}$/.test(add) || times.includes(add)) return;
    setTimes([...times, add].sort());
    setAdd("");
  }

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const res = await api<{ times: string[]; status: TempStatus }>("/temperature/schedule", { method: "PATCH", body: { times } });
      setTimes(res.times);
      setTempStatus(res.status);
      setMsg({ tone: "ok", text: t("Check times saved.") });
    } catch (ex) {
      setMsg({ tone: "bad", text: (ex as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title={t("Check times")} icon="clock"
      sub={t("When the fridge should be checked each day. The standard asks for a morning and an early-afternoon check.")}>
      <div className="stack tight">
        <div className="time-chips">
          {times.length === 0 && <span className="muted">{t("No check times — no reminders.")}</span>}
          {times.map((tm) => (
            <span key={tm} className="time-chip">
              {tm}
              <button type="button" aria-label={t("Remove {time}", { time: tm })} onClick={() => setTimes(times.filter((x) => x !== tm))}>
                <Icon name="x" />
              </button>
            </span>
          ))}
        </div>
        <div className="row wrap">
          <Input type="time" value={add} onChange={(e) => setAdd(e.target.value)} style={{ maxWidth: 140 }} aria-label={t("Add a check time")} />
          <Button icon="plus" onClick={addTime} disabled={!add || times.length >= 6}>{t("Add")}</Button>
          <Button variant="primary" icon="check" onClick={() => void save()} disabled={!changed || busy}>{t("Save")}</Button>
        </div>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

        <div className="setting-row" style={{ marginTop: 8 }}>
          <div className="setting-text">
            <strong>{t("Reminders on this device")}</strong>
            <small>{t("A banner shows in the Counter and Inventory apps when a check is due. Turn this on to also get a desktop notification while the app is open.")}</small>
          </div>
          {!notificationsSupported() ? <Badge>{t("Not supported here")}</Badge>
            : notify ? <Status tone="success">{t("On")}</Status>
            : <Button size="sm" onClick={() => void askForNotifications().then(setNotify)}>{t("Turn on")}</Button>}
        </div>
      </div>
    </Panel>
  );
}

/** Fridge readings over the period, with the allowed range shaded. */
function TempChart({ readings, range, days }: { readings: Reading[]; range: Range; days: number }) {
  const t = useT();
  if (readings.length === 0) return <Empty icon="thermometer" title={t("No fridge readings in this period yet.")} />;
  const W = 720, H = 190, L = 34, R = 10, T = 10, B = 22;
  const end = Date.now();
  const start = end - days * 86_400_000;
  const vals = readings.map((r) => r.reading_c);
  const lo = Math.floor(Math.min(0, range.min - 2, ...vals)), hi = Math.ceil(Math.max(12, range.max + 2, ...vals) + 1);
  const x = (ms: number) => L + ((ms - start) / (end - start)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const pts = [...readings].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))
    .map((r) => ({ r, px: x(Date.parse(r.recorded_at)), py: y(r.reading_c) }));
  const ticks = Array.from({ length: Math.min(days, 7) + 1 }, (_, i) => start + (i * (end - start)) / Math.min(days, 7));
  return (
    <svg className="temp-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("Fridge temperature chart")}>
      <rect className="band" x={L} y={y(range.max)} width={W - L - R} height={y(range.min) - y(range.max)} />
      {[lo, range.min, range.max, hi].map((v) => (
        <g key={v}><line className={v === range.min || v === range.max ? "axis" : "axis faint"} x1={L} x2={W - R} y1={y(v)} y2={y(v)} /><text x={L - 6} y={y(v) + 3} textAnchor="end">{v}°</text></g>
      ))}
      <line className="axis" x1={L} x2={W - R} y1={H - B} y2={H - B} />
      {ticks.map((ms) => (
        <text key={ms} x={x(ms)} y={H - 6} textAnchor="middle">
          {new Date(ms).toLocaleDateString(dateLocale(), { day: "numeric", month: "short", timeZone: "Africa/Addis_Ababa" })}
        </text>
      ))}
      <polyline className="line" points={pts.map((p) => `${p.px},${p.py}`).join(" ")} />
      {pts.map(({ r, px, py }) => (
        <circle key={r.id} className={cx("pt", !r.in_range && "out")} cx={px} cy={py} r={3.5}>
          <title>{`${fmtC(r.reading_c)} · ${localDateTime(r.recorded_at)}`}</title>
        </circle>
      ))}
    </svg>
  );
}

/** One row per day: was each check done, and what did it read? */
function DayGrid({ days, times }: { days: { date: string; slots: Slot[] }[]; times: string[] }) {
  const t = useT();
  if (times.length === 0) return null;
  const done = days.reduce((n, d) => n + d.slots.filter((s) => s.state === "done").length, 0);
  const missed = days.reduce((n, d) => n + d.slots.filter((s) => s.state === "missed").length, 0);
  return (
    <div className="stack tight">
      <p className="muted" style={{ margin: 0 }}>
        {t("{done} checks done, {missed} missed in this period.", { done, missed })}
      </p>
      <div className="day-grid">
        <Table head={[{ label: t("Day") }, ...times.map((tm) => ({ label: tm }))]}>
          {days.map((d) => (
            <tr key={d.date}>
              <td className="nowrap">{new Date(`${d.date}T00:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}</td>
              {d.slots.map((sl) => (
                <td key={sl.time} className="slot-cell">
                  {sl.state === "done" ? <span className={sl.in_range ? "ok" : "no"}>✓ {sl.reading_c !== null && fmtC(sl.reading_c)}</span>
                    : sl.state === "missed" ? <span className="no">{t("Missed")}</span>
                    : <span className="muted">{t(STATE_LABEL[sl.state])}</span>}
                </td>
              ))}
            </tr>
          ))}
        </Table>
      </div>
    </div>
  );
}

function ReadingsTable({ readings }: { readings: Reading[] }) {
  const t = useT();
  if (readings.length === 0) return null;
  return (
    <Table head={[{ label: t("Time") }, { label: t("Where") }, { label: t("Reading"), num: true }, { label: t("Status") }, { label: t("Recorded by") }, { label: t("Note") }]}>
      {readings.slice(0, 120).map((r) => (
        <tr key={r.id}>
          <td className="nowrap">{localDateTime(r.recorded_at)}</td>
          <td>{r.place === "fridge" ? t("Fridge") : t("Room")}</td>
          <td className="num">{fmtC(r.reading_c)}</td>
          <td>{r.in_range ? <Status tone="success">{t("In range")}</Status> : <Status tone="failed">{t("Out of range")}</Status>}</td>
          <td>{r.recorded_by ?? "—"}</td>
          <td className="cell-sub" style={{ display: "table-cell" }}>{r.note ?? ""}</td>
        </tr>
      ))}
    </Table>
  );
}
