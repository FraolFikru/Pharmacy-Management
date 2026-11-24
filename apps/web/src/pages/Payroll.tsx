import { useState } from "react";
import { Badge, Button, Card, Empty, Field, Input, Notice, Table } from "../components/ui";
import { api, localDateTime, shopMonth } from "../lib/api";
import { birr, toSantim } from "../lib/money";
import { useApi, useSync } from "../lib/session";

interface Employee { id: number; full_name: string; position: string; gross_salary: number; active: boolean | number }
interface Run {
  id: number; employee_id: number; full_name: string; position: string; period: string; gross: number;
  employee_pension: number; employer_pension: number; paye: number; net_pay: number; status: "draft" | "paid"; paid_at: string | null;
}
interface Slip { gross: number; employee_pension: number; employer_pension: number; paye: number; net_pay: number; employer_cost: number }

export default function Payroll() {
  const { online } = useSync();
  const [period, setPeriod] = useState(shopMonth());
  const runs = useApi<{ runs: Run[] }>(online ? `/payroll?period=${period}` : null);
  const emps = useApi<{ employees: Employee[] }>(online ? "/employees" : null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!online) return <Notice>Payroll needs a connection.</Notice>;

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setMsg(null);
    try { await fn(); if (ok) setMsg(ok); runs.reload(); emps.reload(); }
    catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  };

  const list = runs.data?.runs ?? [];
  const sum = (k: keyof Run) => list.reduce((s, r) => s + (Number(r[k]) || 0), 0);

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">Payroll</h1>
        <div className="flex items-center gap-2">
          <Input type="month" className="w-44" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} />
          <Button disabled={busy} onClick={() => void act(() => api("/payroll/generate", { body: { period } }), "Payslips prepared.")}>
            {list.length ? "Refresh drafts" : "Prepare payslips"}
          </Button>
        </div>
      </div>
      {msg && <Notice tone="blue">{msg}</Notice>}
      <Card title={`Payslips · ${period}`}>
        {list.length === 0 ? <Empty>No payslips for this month yet — press “Prepare payslips”.</Empty> : (
          <Table head={["Employee", "Gross", "Pension 7%", "PAYE", "Net pay", "Employer 11%", ""]}>
            {list.map((r) => (
              <tr key={r.id}>
                <td className="px-4 py-2"><div className="font-medium">{r.full_name}</div><div className="text-xs text-slate-500">{r.position}</div></td>
                <td className="px-4 py-2 tabular-nums">{birr(r.gross)}</td>
                <td className="px-4 py-2 tabular-nums">{birr(r.employee_pension)}</td>
                <td className="px-4 py-2 tabular-nums">{birr(r.paye)}</td>
                <td className="px-4 py-2 font-semibold tabular-nums">{birr(r.net_pay)}</td>
                <td className="px-4 py-2 tabular-nums">{birr(r.employer_pension)}</td>
                <td className="px-4 py-2 text-right">
                  {r.status === "paid"
                    ? <Badge tone="green">Paid {r.paid_at ? localDateTime(r.paid_at) : ""}</Badge>
                    : <Button size="sm" disabled={busy} onClick={() => void act(() => api(`/payroll/${r.id}/pay`, { method: "POST" }), `${r.full_name} marked paid — added to expenses.`)}>Mark paid</Button>}
                </td>
              </tr>
            ))}
            <tr className="bg-slate-50 font-semibold">
              <td className="px-4 py-2">Total</td>
              <td className="px-4 py-2 tabular-nums">{birr(sum("gross"))}</td>
              <td className="px-4 py-2 tabular-nums">{birr(sum("employee_pension"))}</td>
              <td className="px-4 py-2 tabular-nums">{birr(sum("paye"))}</td>
              <td className="px-4 py-2 tabular-nums">{birr(sum("net_pay"))}</td>
              <td className="px-4 py-2 tabular-nums">{birr(sum("employer_pension"))}</td>
              <td className="px-4 py-2 text-right text-xs font-normal text-slate-500">Cost to shop {birr(sum("gross") + sum("employer_pension"))}</td>
            </tr>
          </Table>
        )}
        <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
          PAYE per Proclamation 1395/2025: 0–2,000 exempt · 15% · 20% · 25% · 30% · 35% over 14,000 ETB, on gross salary. Pension 7% employee + 11% employer.
        </p>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Employees list={emps.data?.employees ?? []} busy={busy} act={act} />
        <Calculator />
      </div>
    </div>
  );
}

function Employees({ list, busy, act }: { list: Employee[]; busy: boolean; act: (fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [position, setPosition] = useState("");
  const [gross, setGross] = useState("");
  const [edit, setEdit] = useState<Record<number, string>>({});
  return (
    <Card title="Staff on payroll">
      <ul className="divide-y divide-slate-100">
        {list.map((e) => (
          <li key={e.id} className="flex items-center gap-2 px-4 py-2 text-sm">
            <div className="flex-1"><div className="font-medium">{e.full_name}{!e.active && <Badge className="ml-1">inactive</Badge>}</div><div className="text-xs text-slate-500">{e.position}</div></div>
            <Input className="h-8 w-28 text-right" inputMode="decimal" value={edit[e.id] ?? (e.gross_salary / 100).toFixed(0)}
              onChange={(ev) => setEdit((s) => ({ ...s, [e.id]: ev.target.value }))} />
            {edit[e.id] !== undefined && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(async () => {
                await api(`/employees/${e.id}`, { method: "PATCH", body: { full_name: e.full_name, position: e.position, gross_salary: toSantim(edit[e.id]), active: !!e.active } });
                setEdit((s) => { const n = { ...s }; delete n[e.id]; return n; });
              }, "Salary updated. Refresh drafts to apply it.")}>Save</Button>
            )}
          </li>
        ))}
      </ul>
      <div className="grid gap-2 border-t border-slate-100 p-4 sm:grid-cols-[1fr_1fr_120px_auto]">
        <Input placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} />
        <Input placeholder="Position" value={position} onChange={(e) => setPosition(e.target.value)} />
        <Input placeholder="Gross ETB" inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} />
        <Button disabled={busy || !name || !gross} onClick={() => void act(async () => {
          await api("/employees", { body: { full_name: name, position: position || "Staff", gross_salary: toSantim(gross) } });
          setName(""); setPosition(""); setGross("");
        }, "Employee added.")}>Add</Button>
      </div>
    </Card>
  );
}

function Calculator() {
  const [gross, setGross] = useState("10000");
  const g = toSantim(gross || "0");
  const { data } = useApi<Slip>(Number.isFinite(g) ? `/payroll/preview?gross=${g}` : null);
  return (
    <Card title="Salary calculator">
      <div className="space-y-3 p-4">
        <Field label="Gross monthly salary (ETB)"><Input inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} /></Field>
        {data && (
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between"><dt>Employee pension 7%</dt><dd className="tabular-nums">−{birr(data.employee_pension)}</dd></div>
            <div className="flex justify-between"><dt>Income tax (PAYE)</dt><dd className="tabular-nums">−{birr(data.paye)}</dd></div>
            <div className="flex justify-between border-t border-slate-100 pt-1 font-semibold"><dt>Net pay</dt><dd className="tabular-nums">{birr(data.net_pay)}</dd></div>
            <div className="flex justify-between text-slate-500"><dt>Employer pension 11%</dt><dd className="tabular-nums">{birr(data.employer_pension)}</dd></div>
            <div className="flex justify-between text-slate-500"><dt>Total cost to the shop</dt><dd className="tabular-nums">{birr(data.employer_cost)}</dd></div>
          </dl>
        )}
      </div>
    </Card>
  );
}
