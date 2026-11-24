import { useState } from "react";
import { Card, Input, Notice, Stat } from "../components/ui";
import { shopMonth } from "../lib/api";
import { birr } from "../lib/money";
import { useApi, useSync } from "../lib/session";

interface TaxMonth {
  period: string; sales_count: number; voided_count: number; total_sales: number; discounts: number;
  vat_exempt_sales: number; vat_taxable_sales_gross: number; vat_taxable_sales_net: number; output_vat: number;
  channels: { cash: number; telebirr: number; cbe: number };
  payroll: { paye: number; employee_pension: number; employer_pension: number };
}

export default function Tax() {
  const { online, lastSync } = useSync();
  const [month, setMonth] = useState(shopMonth());
  const { data: d, error } = useApi<TaxMonth>(online ? `/finance/tax?month=${month}` : null, [lastSync]);
  if (!online) return <Notice>The tax summary needs a connection.</Notice>;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Monthly tax summary</h1>
        <Input type="month" className="w-44" value={month} max={shopMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      </div>
      {error && <Notice tone="red">{error}</Notice>}
      {d && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Total sales" value={birr(d.total_sales)} sub={`${d.sales_count} sales · ${d.voided_count} voided`} />
            <Stat label="VAT-exempt (medicines)" value={birr(d.vat_exempt_sales)} sub="ETB" />
            <Stat label="15% VAT sales (cosmetics)" value={birr(d.vat_taxable_sales_gross)} sub={`net ${birr(d.vat_taxable_sales_net)}`} />
            <Stat label="Output VAT to declare" value={birr(d.output_vat)} sub="15/115 of VAT-inclusive cosmetic sales" tone="bad" />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Sales by payment channel">
              <dl className="divide-y divide-slate-100 text-sm">
                {([["Cash", d.channels.cash], ["Telebirr", d.channels.telebirr], ["CBE Birr", d.channels.cbe]] as const).map(([k, v]) => (
                  <div key={k} className="flex justify-between px-4 py-2.5"><dt>{k}</dt><dd className="font-medium tabular-nums">{birr(v)} ETB</dd></div>
                ))}
                <div className="flex justify-between px-4 py-2.5 font-semibold"><dt>Total</dt><dd className="tabular-nums">{birr(d.channels.cash + d.channels.telebirr + d.channels.cbe)} ETB</dd></div>
              </dl>
              <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">Split payments are counted in each channel they used. Match against your Telebirr and CBE statements.</p>
            </Card>
            <Card title="Payroll withholding (this month's payslips)">
              <dl className="divide-y divide-slate-100 text-sm">
                <div className="flex justify-between px-4 py-2.5"><dt>Employment income tax (PAYE)</dt><dd className="font-medium tabular-nums">{birr(d.payroll.paye)} ETB</dd></div>
                <div className="flex justify-between px-4 py-2.5"><dt>Employee pension 7%</dt><dd className="tabular-nums">{birr(d.payroll.employee_pension)} ETB</dd></div>
                <div className="flex justify-between px-4 py-2.5"><dt>Employer pension 11%</dt><dd className="tabular-nums">{birr(d.payroll.employer_pension)} ETB</dd></div>
                <div className="flex justify-between px-4 py-2.5 font-semibold"><dt>Pension to remit (18%)</dt><dd className="tabular-nums">{birr(d.payroll.employee_pension + d.payroll.employer_pension)} ETB</dd></div>
              </dl>
            </Card>
          </div>
          <p className="text-xs text-slate-500">
            A working summary for your accountant, not a filed return. Input VAT on cosmetic purchases is not deducted here; keep your supplier VAT invoices.
          </p>
        </>
      )}
    </div>
  );
}
