import { useEffect, useMemo, useState } from "react";
import { FlowBar, InOutChart } from "../components/Charts";
import { Icon } from "../components/Icon";
import { Alert, Empty, Panel, Segmented, Stat, cx } from "../components/ui";
import { localDateTime, shopMonth, shopToday } from "../lib/api";
import { dateLocale, useT } from "../lib/i18n";
import { birr0 } from "../lib/money";
import { sellableUnits } from "../lib/pricing";
import { PAID_WITH, expenseLabel, type Expense as ExpenseRow } from "./Expenses";
import { useApi, useSync } from "../lib/session";

interface Bucket {
  period: string; sell: number; buy: number; purchases: number; payroll: number; other_expenses: number;
  medicine: number; cosmetic: number; gross_profit: number;
}
interface Overview { series: Bucket[]; totals: Bucket & { sales_count: number; net_after_expenses: number }; first_day?: string | null }
interface TaxMonth { channels: { cash: number; telebirr: number; cbe: number }; total_sales: number; output_vat: number }
interface Purchase { id: number; supplier_name: string | null; total: number; purchased_at: string; invoice_no: string | null }
interface SaleRow { id: number; receipt_no: string; sold_at: string; total: number; payment_method: string; status: string }

// How much the chart shows at once. Move back and forth with the arrows or the slider under it.
const RANGES = { daily: { group: "day", step: 1 }, weekly: { group: "week", step: 7 }, monthly: { group: "month", step: 30 } } as const;
const DAILY_DAYS = 14, WEEKS = 12, MONTHS = 12;
type Range = keyof typeof RANGES;
type Channel = "telebirr" | "cash" | "cbe";

function shift(iso: string, days: number) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const monthEnd = (iso: string) => {
  const d = new Date(`${iso.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.toISOString().slice(0, 10);
};
const addMonths = (iso: string, n: number) => {
  const d = new Date(`${iso.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};

/** The first and last day the chart shows when it ends on `end`. */
function windowFor(range: Range, end: string): [string, string] {
  if (range === "daily") return [shift(end, -(DAILY_DAYS - 1)), end];
  if (range === "weekly") return [shift(end, -(WEEKS * 7 - 1)), end];
  return [addMonths(end, -(MONTHS - 1)), end];
}

/** One window back or forward (‹ ›), never past today. */
function step(range: Range, end: string, dir: -1 | 1, today: string): string {
  const next = range === "daily" ? shift(end, dir * DAILY_DAYS) : range === "weekly" ? shift(end, dir * WEEKS * 7)
    : monthEnd(addMonths(end, dir * MONTHS));
  return next > today ? today : next;
}

function change(cur: number, prev: number): { text: string; tone: "up" | "down" } | undefined {
  if (!prev) return undefined;
  const pctv = ((cur - prev) / Math.abs(prev)) * 100;
  return { text: `${pctv >= 0 ? "+" : ""}${pctv.toFixed(1)}%`, tone: pctv >= 0 ? "up" : "down" };
}

export default function Dashboard() {
  const t = useT();
  const { online, lastSync, catalog } = useSync();
  const [range, setRange] = useState<Range>("daily");
  const [channel, setChannel] = useState<Channel>("telebirr");
  const r = RANGES[range];
  const today = shopToday();
  // The last day on the chart. `draft` follows the slider while it moves; the chart reloads once it stops.
  const [end, setEnd] = useState(today);
  const [draft, setDraft] = useState(today);
  const [firstDay, setFirstDay] = useState<string | null>(null);
  useEffect(() => {
    if (draft === end) return;
    const id = setTimeout(() => setEnd(draft), 250);
    return () => clearTimeout(id);
  }, [draft, end]);
  const goTo = (d: string) => { setDraft(d); setEnd(d); };
  const [from, to] = windowFor(range, end);
  const [draftFrom] = windowFor(range, draft);
  const prevTo = shift(from, -1);
  const prevFrom = shift(prevTo, -daysBetween(from, to));
  const monthStart = `${shopMonth()}-01`;

  const cur = useApi<Overview>(online ? `/finance/overview?from=${from}&to=${to}&group=${r.group}` : null, [lastSync]);
  const prev = useApi<Overview>(online ? `/finance/overview?from=${prevFrom}&to=${prevTo}&group=month` : null, [lastSync]);
  const month = useApi<Overview>(online ? `/finance/overview?from=${monthStart}&to=${today}&group=month` : null, [lastSync]);
  const tax = useApi<TaxMonth>(online ? `/finance/tax?month=${shopMonth()}` : null, [lastSync]);
  const purchases = useApi<{ purchases: Purchase[] }>(online ? "/purchases" : null, [lastSync]);
  const sales = useApi<{ sales: SaleRow[] }>(online ? `/sales?date=${today}` : null, [lastSync]);
  const bills = useApi<{ expenses: ExpenseRow[] }>(online ? `/expenses?from=${shift(today, -60)}&to=${today}` : null, [lastSync]);

  useEffect(() => { if (cur.data?.first_day) setFirstDay(cur.data.first_day); }, [cur.data]);

  const outOfStock = useMemo(() => {
    if (!catalog) return 0;
    const d = catalog.today > today ? catalog.today : today;
    return catalog.products.filter((p) => sellableUnits(p, d) === 0).length;
  }, [catalog, today]);

  if (!online) return <Alert tone="info" icon="cloud-off">{t("Can't reach the server. The charts come back as soon as the connection does.")}</Alert>;
  if (cur.error) return <Alert tone="bad">{cur.error}</Alert>;

  const tt = cur.data?.totals;
  const pt = prev.data?.totals;
  const mt = month.data?.totals;
  const marginPct = tt && tt.sell ? (tt.gross_profit / tt.sell) * 100 : 0;
  const label = (p: string) => {
    if (r.group === "month") return new Date(`${p}-01T00:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", timeZone: "UTC" });
    if (r.group === "week") return `W${new Date(`${p}T00:00:00Z`).toLocaleDateString(dateLocale(), { day: "numeric", month: "short", timeZone: "UTC" })}`;
    return new Date(`${p}T00:00:00Z`).toLocaleDateString(dateLocale(), { day: "numeric", month: "short", timeZone: "UTC" });
  };
  const fullDate = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(dateLocale(), { ...opts, timeZone: "UTC" });
  const title = (p: string) => {
    if (r.group === "month") return fullDate(`${p}-01`, { month: "long", year: "numeric" });
    if (r.group === "week") return t("Week of {d}", { d: fullDate(p, { day: "numeric", month: "short", year: "numeric" }) });
    return fullDate(p, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  };
  const points = (cur.data?.series ?? []).map((b) => ({ label: label(b.period), title: title(b.period), inc: b.sell, exp: b.buy }));

  // Slider: from the first day the shop has data (or ~2 years back) to today, in days.
  const sliderStart = firstDay && firstDay < today ? firstDay : shift(today, -730);
  const sliderMax = Math.max(1, daysBetween(sliderStart, today));
  const sliderValue = Math.min(sliderMax, Math.max(0, daysBetween(sliderStart, draft)));
  const onSlide = (v: number) => {
    const d = shift(sliderStart, v);
    setDraft(range === "monthly" ? (monthEnd(d) > today ? today : monthEnd(d)) : d);
  };
  const rangeText = `${fullDate(draftFrom, { day: "numeric", month: "short", year: "numeric" })} – ${fullDate(draft, { day: "numeric", month: "short", year: "numeric" })}`;

  const ch = tax.data?.channels;
  const chTotal = ch ? ch.cash + ch.telebirr + ch.cbe : 0;
  const chValue = ch?.[channel] ?? 0;
  const moneyOut = mt ? mt.buy : 0;

  const activity = [
    ...(purchases.data?.purchases ?? []).slice(0, 4).map((p) => ({
      key: `p${p.id}`, at: p.purchased_at, in: false, title: p.supplier_name ?? t("Stock delivery"), sub: p.invoice_no ?? "", amount: p.total,
    })),
    // Rent, electricity, repairs… and Payroll's salary and pension rows: what it was for, then the note.
    ...(bills.data?.expenses ?? []).slice(0, 4).map((e) => ({
      key: `e${e.id}`, at: e.spent_at, in: false, title: t(expenseLabel(e)),
      sub: [e.note, e.payment_method ? t(PAID_WITH[e.payment_method] ?? e.payment_method) : ""].filter(Boolean).join(" · "), amount: e.amount,
    })),
    ...(sales.data?.sales ?? []).filter((s) => s.status === "completed").slice(0, 4).map((s) => ({
      key: `s${s.id}`, at: s.sold_at, in: true, title: t("Sale {r}", { r: s.receipt_no }), sub: s.payment_method === "cbe" ? "CBE Birr" : s.payment_method === "telebirr" ? "Telebirr" : t(s.payment_method === "split" ? "Split" : "Cash"), amount: s.total,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5);

  return (
    <div className="stack">
      {outOfStock > 0 && (
        <Alert>
          {t("{n} products are out of stock right now.", { n: outOfStock })}
        </Alert>
      )}

      <div className="two-col">
        <div className="stack">
          <div className="stats" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
            <Stat label={t("Sell (sales)")} value={tt ? `ETB ${birr0(tt.sell)}` : "…"} icon="trend-up" tone="up"
              foot={tt && t("{n} sales", { n: tt.sales_count })} delta={tt && pt ? change(tt.sell, pt.sell) : undefined} />
            <Stat label={t("Buy (stock + payroll + bills)")} value={tt ? `ETB ${birr0(tt.buy)}` : "…"} icon="trend-down" tone="down"
              foot={tt && t("stock {a} · payroll {b} · bills {c}", { a: birr0(tt.purchases), b: birr0(tt.payroll), c: birr0(tt.other_expenses) })}
              delta={tt && pt ? (() => { const c = change(tt.buy, pt.buy); return c && { ...c, tone: c.tone === "up" ? "down" as const : "up" as const }; })() : undefined} />
            <Stat label={t("Gross profit")} value={tt ? `ETB ${birr0(tt.gross_profit)}` : "…"} icon="wallet"
              foot={t("sales − VAT − cost of goods")} delta={tt && pt ? change(tt.gross_profit, pt.gross_profit) : undefined} />
            <Stat label={t("Profit Margin")} value={tt ? `${marginPct.toFixed(1)}%` : "…"} icon="percent"
              foot={tt && t("net after expenses ETB {v}", { v: birr0(tt.net_after_expenses) })}
              delta={tt ? { text: tt.net_after_expenses >= 0 ? t("in profit") : t("at a loss"), tone: tt.net_after_expenses >= 0 ? "up" : "down" } : undefined} />
          </div>

          <Panel title={t("Sell vs Buy")} icon="bars" tools={
            <Segmented value={range} onChange={setRange} items={[{ id: "daily", label: t("Daily") }, { id: "weekly", label: t("Weekly") }, { id: "monthly", label: t("Monthly") }]} />
          }>
            <div className="chart-nav">
              <button className="icon-btn sm" onClick={() => goTo(step(range, end, -1, today))} aria-label={t("Earlier")} title={t("Earlier")}>
                <Icon name="chevron-left" />
              </button>
              <strong className="chart-range">{rangeText}</strong>
              <button className="icon-btn sm" disabled={end >= today} onClick={() => goTo(step(range, end, 1, today))} aria-label={t("Later")} title={t("Later")}>
                <Icon name="chevron-right" />
              </button>
              {end < today && <button className="btn btn-ghost sm" onClick={() => goTo(today)}>{t("Today")}</button>}
            </div>
            {cur.data ? <InOutChart points={points} incLabel={t("Sell (sales)")} expLabel={t("Buy (stock + payroll + bills)")} />
              : <Empty icon="refresh" title={t("Loading…")} />}
            <div className="chart-scrub">
              <input type="range" min={0} max={sliderMax} step={RANGES[range].step} value={sliderValue}
                onChange={(e) => onSlide(Number(e.target.value))} aria-label={t("Move the chart to another date")} />
              <div className="chart-scrub-ends">
                <span>{fullDate(sliderStart, { month: "short", year: "numeric" })}</span>
                <span>{t("Drag to move back in time")}</span>
                <span>{t("Today")}</span>
              </div>
            </div>
          </Panel>
        </div>

        <Panel title={t("Payment Methods")}>
          <div className="payment-switch" role="tablist">
            {(["telebirr", "cash", "cbe"] as Channel[]).map((c) => (
              <button key={c} role="tab" className={cx(channel === c && "active")} onClick={() => setChannel(c)}>
                {c === "telebirr" ? "Telebirr" : c === "cash" ? t("Cash") : "CBE"}
              </button>
            ))}
          </div>
          <div className={cx("payment-visual", channel)}>
            <div className="pv-top">
              <span className="pv-brand">{channel === "telebirr" ? "Telebirr" : channel === "cash" ? t("Cash") : "CBE Birr"}</span>
              <Icon name={channel === "cash" ? "wallet" : "chip"} />
            </div>
            <div className="pv-sub">{t("Sales this month")}</div>
            <div className="pv-bottom">
              <div><small>{t("Received")}</small><strong>ETB {birr0(chValue)}</strong></div>
              <span className="pv-change">{chTotal ? `${Math.round((chValue / chTotal) * 100)}%` : "—"}</span>
            </div>
          </div>

          <div className="flow-head">
            <h3>{t("This month")}</h3>
            {mt && <span className={cx("flow-net", mt.sell - moneyOut >= 0 ? "up" : "down")}>{t("Net")} {mt.sell - moneyOut >= 0 ? "+" : ""}ETB {birr0(mt.sell - moneyOut)}</span>}
          </div>
          <div className="flow-nums">
            <div><small>{t("Money in")}</small><strong className="in">ETB {birr0(mt?.sell ?? 0)}</strong></div>
            <div><small>{t("Money out")}</small><strong className="out">ETB {birr0(moneyOut)}</strong></div>
          </div>
          <FlowBar a={mt?.sell ?? 0} b={moneyOut} aClass="in" bClass="out" />

          <div className="flow-head" style={{ marginTop: 22 }}><h3>{t("Revenue split")}</h3></div>
          <div className="flow-nums">
            <div><small>{t("Medicines")}</small><strong className="med">ETB {birr0(tt?.medicine ?? 0)}</strong></div>
            <div><small>{t("Cosmetics")}</small><strong className="cos">ETB {birr0(tt?.cosmetic ?? 0)}</strong></div>
          </div>
          <FlowBar a={tt?.medicine ?? 0} b={tt?.cosmetic ?? 0} aClass="med" bClass="cos" />

          <div className="flow-head" style={{ marginTop: 22, marginBottom: 4 }}><h3>{t("Latest activity (ETB)")}</h3></div>
          {activity.length === 0 ? <p className="muted">{t("No activity yet.")}</p> : (
            <ul className="activity">
              {activity.map((a) => (
                <li key={a.key}>
                  <span className={cx("act-icon", a.in ? "in" : "out")}><Icon name={a.in ? "arrow-down-left" : "arrow-up-right"} /></span>
                  <span className="act-text"><strong>{a.title}</strong><small>{localDateTime(a.at)}{a.sub && ` · ${a.sub}`}</small></span>
                  <span className={cx("act-amount", a.in && "in")}>{a.in ? "+" : "−"}{birr0(a.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
