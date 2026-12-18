import { useEffect, useState } from "react";
import { Alert, Badge, Button, Empty, Field, Input, Panel, Select, Stat, Table } from "../components/ui";
import { api, shopMonth, shopToday } from "../lib/api";
import { useT } from "../lib/i18n";
import { birr, toSantim } from "../lib/money";
import { useApi, useSync } from "../lib/session";

/** What a shop pays for. The server files each one under rent, utilities or other for the reports. */
const ITEMS: { id: string; label: string; hint: string }[] = [
  { id: "rent", label: "Rent", hint: "e.g. December rent" },
  { id: "electricity", label: "Electricity", hint: "e.g. EEU bill, November" },
  { id: "water", label: "Water", hint: "e.g. AAWSA bill" },
  { id: "internet_phone", label: "Internet & phone", hint: "e.g. Ethio telecom package" },
  { id: "licence_fees", label: "Licence & EFDA fees", hint: "e.g. licence renewal" },
  { id: "repairs", label: "Repairs & maintenance", hint: "e.g. fridge repair" },
  { id: "transport", label: "Transport & delivery", hint: "e.g. taxi to the supplier" },
  { id: "cleaning_supplies", label: "Cleaning & supplies", hint: "e.g. bags, receipt paper" },
  { id: "bank_charges", label: "Bank charges", hint: "e.g. monthly account fee" },
  { id: "other", label: "Other", hint: "say what it was" },
];
const ITEM_LABEL: Record<string, string> = Object.fromEntries(ITEMS.map((i) => [i.id, i.label]));
export const PAID_WITH: Record<string, string> = { cash: "Cash", telebirr: "Telebirr", cbe: "CBE Birr", bank: "Bank transfer" };

export interface Expense {
  id: number; category: string; item: string | null; amount: number; note: string | null; payment_method: string | null;
  ref_type: string | null; spent_at: string; by_name: string | null;
}

/** Last day of a YYYY-MM month, but never after today. */
function monthRange(month: string): [string, string] {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const today = shopToday();
  return [`${month}-01`, last > today ? today : last];
}

const shopDay = (iso: string) => new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 10);

export default function Expenses() {
  const t = useT();
  const { online } = useSync();
  const [month, setMonth] = useState(shopMonth());
  const [from, to] = monthRange(month);
  const list = useApi<{ expenses: Expense[] }>(online ? `/expenses?from=${from}&to=${to}` : null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);

  // Add-expense form
  const [item, setItem] = useState("");
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(shopToday());
  const [paidWith, setPaidWith] = useState("cash");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (confirming === null) return;
    const id = setTimeout(() => setConfirming(null), 4000);
    return () => clearTimeout(id);
  }, [confirming]);

  if (!online) return <Alert tone="info" icon="cloud-off">{t("Expenses need a connection.")}</Alert>;

  const cents = toSantim(amount || "NaN");
  const errors: string[] = [];
  if (!item) errors.push(t("Choose what it was for"));
  if (!(cents > 0)) errors.push(t("Enter the amount"));
  if (item === "other" && !note.trim()) errors.push(t("Say what it was in the note"));
  if (!paidOn || paidOn > shopToday()) errors.push(t("The date can't be in the future"));

  async function add() {
    setTried(true);
    if (errors.length || busy) return;
    setBusy(true); setMsg(null);
    try {
      await api("/expenses", { body: { item, amount: cents, spent_at: paidOn, payment_method: paidWith, note: note.trim() || undefined } });
      setMsg({ tone: "ok", text: t("{what} — ETB {amt} added. It now counts in Buy / Sell and Transactions.", { what: t(ITEM_LABEL[item]), amt: birr(cents) }) });
      setItem(""); setAmount(""); setNote(""); setTried(false);
      if (paidOn.slice(0, 7) !== month) setMonth(paidOn.slice(0, 7)); else list.reload();
    } catch (e) {
      setMsg({ tone: "bad", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function remove(e: Expense) {
    setBusy(true); setMsg(null);
    try {
      await api(`/expenses/${e.id}`, { method: "DELETE" });
      setMsg({ tone: "ok", text: t("Deleted: {what}, ETB {amt}.", { what: t(expenseLabel(e)), amt: birr(e.amount) }) });
      list.reload();
    } catch (err) {
      setMsg({ tone: "bad", text: (err as Error).message });
    } finally {
      setBusy(false); setConfirming(null);
    }
  }

  const rows = list.data?.expenses ?? [];
  const fromPayroll = (e: Expense) => e.ref_type === "payroll_run";
  const total = rows.reduce((s, e) => s + e.amount, 0);
  const payroll = rows.filter(fromPayroll).reduce((s, e) => s + e.amount, 0);
  const byItem = new Map<string, number>();
  for (const e of rows) byItem.set(expenseLabel(e), (byItem.get(expenseLabel(e)) ?? 0) + e.amount);
  const breakdown = [...byItem.entries()].sort((a, b) => b[1] - a[1]);
  const hint = ITEMS.find((i) => i.id === item)?.hint;

  return (
    <div className="stack">
      <div className="row wrap">
        <p className="page-intro grow">{t("Record what the shop pays: rent, electricity, water, repairs and other bills. Salaries and the 11% pension are added here by themselves when you mark a payslip paid in Payroll.")}</p>
        <Input type="month" style={{ width: 180 }} value={month} max={shopMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label={t("Month")} />
      </div>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      <div className="stats three">
        <Stat label={t("Spent this month")} value={`ETB ${birr(total)}`} icon="wallet" tone="down" foot={t("{n} payment(s)", { n: rows.length })} />
        <Stat label={t("Bills")} value={`ETB ${birr(total - payroll)}`} icon="receipt" foot={t("rent, utilities and other")} />
        <Stat label={t("Salaries & pension")} value={`ETB ${birr(payroll)}`} icon="users" foot={t("from Payroll")} />
      </div>

      <div className="two-col">
        <Panel title={t("Add an expense")} icon="plus">
          <div className="stack tight">
            <div className="form-grid">
              <Field label={`${t("What was it for?")} *`}>
                <Select value={item} onChange={(e) => setItem(e.target.value)}>
                  <option value="">{t("Choose…")}</option>
                  {ITEMS.map((i) => <option key={i.id} value={i.id}>{t(i.label)}</option>)}
                </Select>
              </Field>
              <Field label={`${t("Amount (ETB)")} *`}>
                <Input className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
              </Field>
              <Field label={t("Date paid")}>
                <Input type="date" max={shopToday()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
              </Field>
              <Field label={t("Paid with")}>
                <Select value={paidWith} onChange={(e) => setPaidWith(e.target.value)}>
                  {Object.entries(PAID_WITH).map(([id, l]) => <option key={id} value={id}>{t(l)}</option>)}
                </Select>
              </Field>
            </div>
            <Field label={item === "other" ? `${t("Note")} *` : t("Note")} hint={hint ? t(hint) : t("Optional — who you paid, the receipt number…")}>
              <Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
            </Field>
            {tried && errors.length > 0 && <p className="field-error">{errors.join(" · ")}</p>}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <Button variant="primary" icon="check" disabled={busy} onClick={() => void add()}>{t("Add expense")}</Button>
            </div>
          </div>
        </Panel>

        <Panel title={t("Where the money went")} icon="bars">
          {breakdown.length === 0 ? <Empty icon="wallet" title={t("Nothing spent this month yet.")} /> : (
            <ul className="spend-list">
              {breakdown.map(([name, amt]) => (
                <li key={name}>
                  <div className="spend-row"><span>{t(name)}</span><span className="num">{birr(amt)}</span></div>
                  <div className="spend-bar"><span style={{ width: `${Math.max(2, (amt * 100) / breakdown[0][1])}%` }} /></div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title={t("Expenses · {m}", { m: month })} icon="receipt">
        {rows.length === 0 ? <Empty icon="receipt" title={t("No expenses for this month.")} /> : (
          <Table head={[{ label: t("Date") }, { label: t("What for") }, { label: t("Paid with") }, { label: t("Added by") }, { label: t("Amount"), num: true }, { label: "" }]}>
            {rows.map((e) => (
              <tr key={e.id}>
                <td className="nowrap">{shopDay(e.spent_at)}</td>
                <td>
                  <div className="cell-title">{t(expenseLabel(e))} {fromPayroll(e) && <Badge>{t("from Payroll")}</Badge>}</div>
                  {e.note && <div className="cell-sub">{e.note}</div>}
                </td>
                <td>{e.payment_method ? t(PAID_WITH[e.payment_method] ?? e.payment_method) : <span className="faint">—</span>}</td>
                <td>{e.by_name ?? <span className="faint">—</span>}</td>
                <td className="num">{birr(e.amount)}</td>
                <td style={{ textAlign: "right" }}>
                  {!fromPayroll(e) && (confirming === e.id
                    ? <Button size="sm" variant="danger" icon="x" disabled={busy} onClick={() => void remove(e)}>{t("Yes, delete")}</Button>
                    : <Button size="sm" variant="ghost" icon="x" disabled={busy} onClick={() => setConfirming(e.id)}>{t("Delete")}</Button>)}
                </td>
              </tr>
            ))}
            <tr className="total-row">
              <td colSpan={4}>{t("Total")}</td>
              <td className="num">{birr(total)}</td>
              <td />
            </tr>
          </Table>
        )}
      </Panel>
    </div>
  );
}

/** "Electricity", "Rent", "Salaries"… for a row of /expenses. */
export function expenseLabel(e: Expense): string {
  if (e.item) return ITEM_LABEL[e.item] ?? e.item;
  if (e.category === "payroll") return "Salaries";
  if (e.category === "pension") return "Employer pension 11%";
  return { rent: "Rent", utilities: "Utilities", other: "Other" }[e.category] ?? e.category;
}
