import { useState } from "react";
import { Alert, Badge, Button, Empty, Field, Input, Panel, Stat, Status, Table } from "../components/ui";
import { api, localDateTime, shopMonth } from "../lib/api";
import { useT } from "../lib/i18n";
import { birr, toSantim } from "../lib/money";
import { useApi, useSync } from "../lib/session";

interface Employee { id: number; full_name: string; position: string; gross_salary: number; active: boolean | number }
interface Run {
  id: number; employee_id: number; full_name: string; position: string; period: string; gross: number;
  employee_pension: number; employer_pension: number; paye: number; net_pay: number; status: "draft" | "paid"; paid_at: string | null;
}
interface Slip { gross: number; employee_pension: number; employer_pension: number; paye: number; net_pay: number; employer_cost: number }

export default function Payroll() {
  const t = useT();
  const { online } = useSync();
  const [period, setPeriod] = useState(shopMonth());
  const runs = useApi<{ runs: Run[] }>(online ? `/payroll?period=${period}` : null);
  const emps = useApi<{ employees: Employee[] }>(online ? "/employees" : null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (!online) return <Alert tone="info" icon="cloud-off">{t("Payroll needs a connection.")}</Alert>;

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ tone: "ok", text: ok }); runs.reload(); emps.reload(); }
    catch (e) { setMsg({ tone: "bad", text: (e as Error).message }); }
    finally { setBusy(false); }
  };

  const list = runs.data?.runs ?? [];
  const sum = (k: keyof Run) => list.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  const unpaid = list.filter((r) => r.status === "draft").length;

  return (
    <div className="stack">
      <div className="row wrap">
        <p className="page-intro grow">{t("PAYE per Proclamation 1395/2025 on gross salary (0–2,000 ETB exempt). Pension: 7% is deducted from the employee; the 11% employer share is paid by the shop on top of the salary. Marking a payslip paid adds it to expenses.")}</p>
        <Input type="month" style={{ width: 180 }} value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} aria-label={t("Month")} />
        <Button variant="primary" icon="refresh" disabled={busy} onClick={() => void act(() => api("/payroll/generate", { body: { period } }), t("Payslips prepared."))}>
          {list.length ? t("Refresh drafts") : t("Prepare payslips")}
        </Button>
      </div>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      {list.length > 0 && (
        <div className="stats">
          <Stat label={t("Gross salaries")} value={`ETB ${birr(sum("gross"))}`} icon="users" foot={t("{n} staff", { n: list.length })} />
          <Stat label={t("Net pay")} value={`ETB ${birr(sum("net_pay"))}`} icon="wallet" tone="up" foot={t("paid to staff")} />
          <Stat label={t("Income tax (PAYE)")} value={`ETB ${birr(sum("paye"))}`} icon="percent" tone="down" foot={t("to the tax office")} />
          <Stat label={t("Cost to the shop")} value={`ETB ${birr(sum("gross") + sum("employer_pension"))}`} icon="trend-down"
            foot={t("gross + 11% pension")} delta={unpaid ? { text: t("{n} unpaid", { n: unpaid }), tone: "warn" } : { text: t("All paid"), tone: "up" }} />
        </div>
      )}

      <Panel title={t("Payslips · {p}", { p: period })} icon="file">
        {list.length === 0 ? <Empty icon="file" title={t("No payslips for this month yet.")}>{t("Press “Prepare payslips”.")}</Empty> : (
          <Table head={[{ label: t("Employee") }, { label: t("Gross"), num: true }, { label: t("− Pension 7%"), num: true }, { label: t("− PAYE"), num: true },
            { label: t("= Net pay"), num: true },
            { label: <span className="shop-col">{t("Shop pays 11%")}<small>{t("not deducted")}</small></span>, num: true },
            { label: t("Total cost to shop"), num: true }, { label: t("Status") }, { label: "" }]}>
            {list.map((r) => (
              <tr key={r.id}>
                <td><div className="cell-title">{r.full_name}</div><div className="cell-sub">{r.position}</div></td>
                <td className="num">{birr(r.gross)}</td>
                <td className="num">{birr(r.employee_pension)}</td>
                <td className="num">{birr(r.paye)}</td>
                <td className="num" style={{ fontWeight: 600 }}>{birr(r.net_pay)}</td>
                <td className="num shop-split">{birr(r.employer_pension)}</td>
                <td className="num">{birr(r.gross + r.employer_pension)}</td>
                <td>{r.status === "paid" ? <Status tone="success">{t("Paid")}</Status> : <Status tone="pending">{t("Draft")}</Status>}
                  {r.paid_at && <div className="cell-sub">{localDateTime(r.paid_at)}</div>}</td>
                <td style={{ textAlign: "right" }}>
                  {r.status === "draft" && (
                    <Button size="sm" variant="primary" icon="check" disabled={busy}
                      onClick={() => void act(() => api(`/payroll/${r.id}/pay`, { method: "POST" }), t("{name} marked paid — added to expenses.", { name: r.full_name }))}>
                      {t("Mark paid")}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            <tr className="total-row">
              <td>{t("Total")}</td>
              <td className="num">{birr(sum("gross"))}</td>
              <td className="num">{birr(sum("employee_pension"))}</td>
              <td className="num">{birr(sum("paye"))}</td>
              <td className="num">{birr(sum("net_pay"))}</td>
              <td className="num shop-split">{birr(sum("employer_pension"))}</td>
              <td className="num">{birr(sum("gross") + sum("employer_pension"))}</td>
              <td colSpan={2} />
            </tr>
          </Table>
        )}
      </Panel>

      <div className="page-grid">
        <Employees list={emps.data?.employees ?? []} busy={busy} act={act} />
        <Calculator />
      </div>
    </div>
  );
}

function Employees({ list, busy, act }: { list: Employee[]; busy: boolean; act: (fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const t = useT();
  const [name, setName] = useState("");
  const [position, setPosition] = useState("");
  const [gross, setGross] = useState("");
  const [edit, setEdit] = useState<Record<number, string>>({});
  return (
    <Panel title={t("Staff on payroll")} icon="users">
      <ul className="activity">
        {list.map((e) => (
          <li key={e.id}>
            <span className="act-icon">{e.full_name.split(" ").map((w) => w[0]).slice(0, 2).join("")}</span>
            <span className="act-text"><strong>{e.full_name}{!e.active && <Badge className="ml">{t("Inactive")}</Badge>}</strong><small>{e.position}</small></span>
            <Input className="sm num" style={{ width: 110, textAlign: "right" }} inputMode="decimal" value={edit[e.id] ?? (e.gross_salary / 100).toFixed(0)}
              onChange={(ev) => setEdit((s) => ({ ...s, [e.id]: ev.target.value }))} aria-label={t("Gross")} />
            {edit[e.id] !== undefined && (
              <Button size="sm" disabled={busy} onClick={() => void act(async () => {
                await api(`/employees/${e.id}`, { method: "PATCH", body: { full_name: e.full_name, position: e.position, gross_salary: toSantim(edit[e.id]), active: !!e.active } });
                setEdit((s) => { const n = { ...s }; delete n[e.id]; return n; });
              }, t("Salary updated. Refresh drafts to apply it."))}>{t("Save")}</Button>
            )}
          </li>
        ))}
      </ul>
      <div className="form-grid" style={{ marginTop: 16 }}>
        <Field label={t("Full name")}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t("Position")}><Input value={position} onChange={(e) => setPosition(e.target.value)} placeholder={t("Pharmacist")} /></Field>
        <Field label={t("Gross (ETB)")}><Input className="num" inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} /></Field>
      </div>
      <div style={{ marginTop: 12 }}>
        <Button icon="plus" disabled={busy || !name || !gross} onClick={() => void act(async () => {
          await api("/employees", { body: { full_name: name, position: position || "Staff", gross_salary: toSantim(gross) } });
          setName(""); setPosition(""); setGross("");
        }, t("Employee added."))}>{t("Add employee")}</Button>
      </div>
    </Panel>
  );
}

function Calculator() {
  const t = useT();
  const [gross, setGross] = useState("10000");
  const g = toSantim(gross || "0");
  const { data } = useApi<Slip>(Number.isFinite(g) ? `/payroll/preview?gross=${g}` : null);
  return (
    <Panel title={t("Salary calculator")} icon="percent">
      <Field label={t("Gross monthly salary (ETB)")}><Input className="num" inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} /></Field>
      {data && (
        <dl className="kv" style={{ marginTop: 10 }}>
          <div><dt>{t("Employee pension 7%")}</dt><dd>−{birr(data.employee_pension)}</dd></div>
          <div><dt>{t("Income tax (PAYE)")}</dt><dd>−{birr(data.paye)}</dd></div>
          <div className="total"><dt>{t("Net pay")}</dt><dd>{birr(data.net_pay)}</dd></div>
        </dl>
      )}
      {data && (
        <>
          <p className="kv-caption">{t("Paid by the shop on top of the salary — not taken from the employee:")}</p>
          <dl className="kv">
            <div><dt>{t("Shop pays: employer pension 11%")}</dt><dd>+{birr(data.employer_pension)}</dd></div>
            <div className="total"><dt>{t("Total cost to the shop")}</dt><dd>{birr(data.employer_cost)}</dd></div>
          </dl>
        </>
      )}
    </Panel>
  );
}
