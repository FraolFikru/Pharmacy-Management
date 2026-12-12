import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { Alert, Badge, Button, Empty, Input, Panel, SearchBox, Segmented, Stat, Status, Table, cx } from "../components/ui";
import { apiDownload, localDateTime, shopToday } from "../lib/api";
import { useT } from "../lib/i18n";
import { birr } from "../lib/money";
import { useApi, useSync } from "../lib/session";

type Kind = "all" | "sale" | "return" | "purchase" | "expense";
type StatusFilter = "all" | "completed" | "void" | "paid" | "credit" | "refunded";
type Range = "today" | "7" | "30" | "month" | "custom";

interface Txn {
  id: string; type: "sale" | "return" | "purchase" | "expense"; ref_id: number; at: string; category: string;
  description: string; amount: number; vat: number; payment: string | null; status: "completed" | "void" | "paid" | "credit" | "refunded"; by: string;
}
interface TxnList { start: string; end: string; rows: Txn[]; totals: { count: number; money_in: number; money_out: number; net: number } }

const PAGE = 15;
const CATEGORY: Record<string, string> = {
  sale: "Sale", return: "Customer return", stock_in: "Stock-in", payroll: "Payroll", pension: "Pension", rent: "Rent", utilities: "Utilities", other: "Other expense",
};
const STATUS: Record<Txn["status"], { label: string; tone: "success" | "pending" | "failed" | "neutral" }> = {
  completed: { label: "Completed", tone: "success" },
  paid: { label: "Paid", tone: "success" },
  credit: { label: "On credit", tone: "pending" },
  void: { label: "Voided", tone: "failed" },
  refunded: { label: "Refunded", tone: "neutral" },
};
const PAYMENT: Record<string, string> = { cash: "Cash", telebirr: "Telebirr", cbe: "CBE Birr", split: "Split", credit: "Credit", bank: "Bank transfer" };

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
function rangeDates(r: Range, from: string, to: string): [string, string] {
  const today = shopToday();
  if (r === "today") return [today, today];
  if (r === "7") return [addDays(today, -6), today];
  if (r === "30") return [addDays(today, -29), today];
  if (r === "month") return [`${today.slice(0, 7)}-01`, today];
  return [from || today, to || today];
}

/** Every sale, stock-in and expense, with search, filters and an Excel download. */
export default function Transactions() {
  const t = useT();
  const { online, lastSync } = useSync();
  const [range, setRange] = useState<Range>("30");
  const [from, setFrom] = useState(addDays(shopToday(), -29));
  const [to, setTo] = useState(shopToday());
  const [kind, setKind] = useState<Kind>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filterOpen, setFilterOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const filterRef = useRef<HTMLDivElement>(null);

  const [start, end] = rangeDates(range, from, to);
  const params = new URLSearchParams({ from: start, to: end, type: kind, status });
  const { data, error, loading } = useApi<TxnList>(online && start <= end ? `/finance/transactions?${params}` : null, [lastSync]);

  // Close the filter when clicking elsewhere.
  useEffect(() => {
    if (!filterOpen) return;
    const close = (e: MouseEvent) => { if (!filterRef.current?.contains(e.target as Node)) setFilterOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [filterOpen]);
  useEffect(() => { setPage(1); setPicked(new Set()); }, [start, end, kind, status, q]);

  const rows = useMemo(() => {
    const all = data?.rows ?? [];
    const needle = q.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((r) => [r.id, r.description, r.by, r.payment ?? "", CATEGORY[r.category] ?? "", t(CATEGORY[r.category] ?? "")]
      .join(" ").toLowerCase().includes(needle));
  }, [data, q, t]);
  const totals = useMemo(() => {
    const counted = rows.filter((r) => r.status !== "void");
    const moneyIn = counted.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0);
    const moneyOut = -counted.filter((r) => r.amount < 0).reduce((s, r) => s + r.amount, 0);
    return { moneyIn, moneyOut, net: moneyIn - moneyOut, sales: counted.filter((r) => r.type === "sale").length };
  }, [rows]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const current = Math.min(page, pages);
  const shown = rows.slice((current - 1) * PAGE, current * PAGE);
  const allOnPage = shown.length > 0 && shown.every((r) => picked.has(r.id));
  const filtersOn = range !== "30" || kind !== "all" || status !== "all";

  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const togglePage = () => setPicked((s) => {
    const n = new Set(s);
    shown.forEach((r) => (allOnPage ? n.delete(r.id) : n.add(r.id)));
    return n;
  });

  async function download() {
    setDownloading(true); setMsg(null);
    const p = new URLSearchParams(params);
    if (picked.size) p.set("ids", [...picked].join(","));
    else if (q.trim()) p.set("q", q.trim());
    try {
      await apiDownload(`/finance/transactions/export?${p}`, `SEER-transactions-${start}-to-${end}.xlsx`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setDownloading(false);
    }
  }

  if (!online) return <Alert tone="info">{t("Transactions need a connection.")}</Alert>;

  return (
    <div className="stack">
      <div className="stats">
        <Stat label={t("Money in")} value={`ETB ${birr(totals.moneyIn)}`} icon="wallet" valueTone="up" foot={t("{n} sales", { n: totals.sales })} />
        <Stat label={t("Money out")} value={`ETB ${birr(totals.moneyOut)}`} icon="truck" foot={t("Stock-ins, expenses and refunds")} />
        <Stat label={t("Net")} value={`ETB ${birr(totals.net)}`} icon="bars" valueTone={totals.net < 0 ? "down" : undefined} foot={t("Money in minus money out")} />
        <Stat label={t("Transactions")} value={String(rows.length)} icon="receipt" foot={`${start} → ${end}`} />
      </div>

      <Panel title={t("All transactions")} icon="receipt"
        tools={
          <>
            <SearchBox placeholder={t("Search")} value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="txn-filter" ref={filterRef}>
              <Button icon="layers" className={cx(filtersOn && "on")} onClick={() => setFilterOpen((o) => !o)} aria-expanded={filterOpen}>
                {t("Filter")}{filtersOn && <span className="dot" />}
              </Button>
              {filterOpen && (
                <div className="popover txn-pop">
                  <p className="pop-label">{t("Dates")}</p>
                  <Segmented value={range} onChange={setRange} items={[
                    { id: "today", label: t("Today") }, { id: "7", label: t("7 days") }, { id: "30", label: t("30 days") },
                    { id: "month", label: t("This month") }, { id: "custom", label: t("Pick") },
                  ]} />
                  {range === "custom" && (
                    <div className="row" style={{ marginTop: 8 }}>
                      <Input type="date" value={from} max={to || shopToday()} onChange={(e) => setFrom(e.target.value)} aria-label={t("From")} />
                      <span className="muted">→</span>
                      <Input type="date" value={to} min={from} max={shopToday()} onChange={(e) => setTo(e.target.value)} aria-label={t("To")} />
                    </div>
                  )}
                  <p className="pop-label">{t("Type")}</p>
                  <Segmented value={kind} onChange={setKind} items={[
                    { id: "all", label: t("All") }, { id: "sale", label: t("Sales") }, { id: "return", label: t("Returns") }, { id: "purchase", label: t("Stock-ins") }, { id: "expense", label: t("Expenses") },
                  ]} />
                  <p className="pop-label">{t("Status")}</p>
                  <Segmented value={status} onChange={setStatus} items={[
                    { id: "all", label: t("All") }, { id: "completed", label: t("Completed") }, { id: "paid", label: t("Paid") },
                    { id: "credit", label: t("On credit") }, { id: "refunded", label: t("Refunded") }, { id: "void", label: t("Voided") },
                  ]} />
                  {filtersOn && (
                    <Button size="sm" variant="ghost" icon="x" style={{ marginTop: 12 }}
                      onClick={() => { setRange("30"); setKind("all"); setStatus("all"); }}>{t("Clear filters")}</Button>
                  )}
                </div>
              )}
            </div>
            <Button variant="primary" icon="download" disabled={downloading || rows.length === 0} onClick={() => void download()}>
              {downloading ? t("Preparing…") : picked.size ? t("Excel ({n} selected)", { n: picked.size }) : t("Download Excel")}
            </Button>
          </>
        }>
        {error && <Alert tone="bad">{error}</Alert>}
        {msg && <Alert tone="bad">{t("The Excel file could not be made: {why}", { why: msg })}</Alert>}
        {start > end ? <Alert>{t("The start date is after the end date.")}</Alert> : !data && loading ? <Empty icon="refresh" title={t("Loading…")} /> : (
          <>
            <Table head={[
              { label: <input type="checkbox" className="txn-check" checked={allOnPage} disabled={!shown.length} onChange={togglePage} aria-label={t("Select this page")} /> },
              { label: t("Transaction ID") }, { label: t("Description") }, { label: t("Category") }, { label: t("Date") },
              { label: t("Amount"), num: true }, { label: t("Status") },
            ]}>
              {shown.length === 0 ? (
                <tr><td colSpan={7}><Empty icon="search" title={t("No transactions match.")} /></td></tr>
              ) : shown.map((r) => (
                <tr key={r.id} className={cx(picked.has(r.id) && "picked", r.status === "void" && "voided")}>
                  <td><input type="checkbox" className="txn-check" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={r.id} /></td>
                  <td className="mono nowrap">{r.id}</td>
                  <td>
                    <div className="cell-title txn-desc">{r.description}</div>
                    <div className="cell-sub">{[r.by, r.payment ? t(PAYMENT[r.payment] ?? r.payment) : null].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td><Badge tone={r.type === "sale" ? "up" : r.type === "purchase" ? "info" : r.type === "return" ? "down" : undefined}>{t(CATEGORY[r.category] ?? r.category)}</Badge></td>
                  <td className="nowrap">{localDateTime(r.at)}</td>
                  <td className={cx("num nowrap", r.amount > 0 && r.status !== "void" && "pos", r.status === "void" && "struck")}>
                    {r.amount > 0 ? "+" : "−"}{birr(Math.abs(r.amount))}
                  </td>
                  <td><Status tone={STATUS[r.status].tone}>{t(STATUS[r.status].label)}</Status></td>
                </tr>
              ))}
            </Table>
            <div className="txn-foot">
              <span className="muted">
                {rows.length ? t("Showing {a}–{b} of {n}", { a: (current - 1) * PAGE + 1, b: (current - 1) * PAGE + shown.length, n: rows.length }) : t("Showing 0 of 0")}
                {picked.size > 0 && <> · {t("{n} selected", { n: picked.size })} <button className="link-btn" onClick={() => setPicked(new Set())}>{t("Clear")}</button></>}
              </span>
              <div className="row">
                <button className="icon-btn sm" disabled={current <= 1} onClick={() => setPage(current - 1)} aria-label={t("Previous page")}><Icon name="chevron-left" /></button>
                <span>{t("Page {p} of {n}", { p: current, n: pages })}</span>
                <button className="icon-btn sm" disabled={current >= pages} onClick={() => setPage(current + 1)} aria-label={t("Next page")}><Icon name="chevron-right" /></button>
              </div>
            </div>
            <p className="fine-print">{t("Voided sales are listed but not counted in the totals. The Excel file has the rows shown here (or only the ticked ones) and a summary sheet.")}</p>
          </>
        )}
      </Panel>
    </div>
  );
}
