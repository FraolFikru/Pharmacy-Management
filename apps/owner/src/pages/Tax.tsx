import { useState } from "react";
import { FlowBar } from "../components/Charts";
import { Alert, Empty, Input, Panel, Stat } from "../components/ui";
import { shopMonth } from "../lib/api";
import { useT } from "../lib/i18n";
import { birr } from "../lib/money";
import { useApi, useSync } from "../lib/session";

interface TaxMonth {
  period: string; sales_count: number; voided_count: number; total_sales: number; discounts: number;
  returns_count?: number; returns_total?: number;
  vat_exempt_sales: number; vat_taxable_sales_gross: number; vat_taxable_sales_net: number; output_vat: number;
  channels: { cash: number; telebirr: number; cbe: number };
  payroll: { paye: number; employee_pension: number; employer_pension: number };
}

export default function Tax() {
  const t = useT();
  const { online, lastSync } = useSync();
  const [month, setMonth] = useState(shopMonth());
  const { data: d, error } = useApi<TaxMonth>(online ? `/finance/tax?month=${month}` : null, [lastSync]);
  if (!online) return <Alert tone="info" icon="cloud-off">{t("The tax summary needs a connection.")}</Alert>;

  return (
    <div className="stack">
      <div className="row wrap">
        <p className="page-intro grow">{t("A working summary for your accountant, not a filed return.")}</p>
        <Input type="month" style={{ width: 180 }} value={month} max={shopMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label={t("Month")} />
      </div>
      {error && <Alert tone="bad">{error}</Alert>}
      {!d ? <Empty icon="refresh" title={t("Loading…")} /> : (
        <>
          <div className="stats">
            <Stat label={t("Total sales")} value={`ETB ${birr(d.total_sales)}`} icon="receipt"
              foot={d.returns_count
                ? t("{n} sales · {v} voided · returns −{r}", { n: d.sales_count, v: d.voided_count, r: birr(d.returns_total ?? 0) })
                : t("{n} sales · {v} voided", { n: d.sales_count, v: d.voided_count })} />
            <Stat label={t("VAT-exempt (medicines)")} value={`ETB ${birr(d.vat_exempt_sales)}`} icon="pill" foot={t("no VAT charged")} />
            <Stat label={t("15% VAT sales (cosmetics)")} value={`ETB ${birr(d.vat_taxable_sales_gross)}`} icon="sparkles"
              foot={t("net {v}", { v: birr(d.vat_taxable_sales_net) })} />
            <Stat label={t("Output VAT to declare")} value={`ETB ${birr(d.output_vat)}`} icon="percent" tone="down" valueTone="down"
              foot={t("15/115 of cosmetic sales")} />
          </div>
          <div className="page-grid">
            <Panel title={t("Sales by payment channel")} icon="wallet">
              <dl className="kv">
                <div><dt>{t("Cash")}</dt><dd>{birr(d.channels.cash)}</dd></div>
                <div><dt>Telebirr</dt><dd>{birr(d.channels.telebirr)}</dd></div>
                <div><dt>CBE Birr</dt><dd>{birr(d.channels.cbe)}</dd></div>
                <div className="total"><dt>{t("Total")}</dt><dd>ETB {birr(d.channels.cash + d.channels.telebirr + d.channels.cbe)}</dd></div>
              </dl>
              <p className="fine-print">{t("Split payments are counted in each channel they used. Match against your Telebirr and CBE statements.")}</p>
            </Panel>
            <Panel title={t("Medicines vs cosmetics")} icon="layers">
              <div className="flow-nums">
                <div><small>{t("VAT-exempt")}</small><strong className="med">{birr(d.vat_exempt_sales)}</strong></div>
                <div><small>{t("With 15% VAT")}</small><strong className="cos">{birr(d.vat_taxable_sales_gross)}</strong></div>
              </div>
              <FlowBar a={d.vat_exempt_sales} b={d.vat_taxable_sales_gross} aClass="med" bClass="cos" />
              <dl className="kv" style={{ marginTop: 14 }}>
                <div><dt>{t("Cosmetic sales before VAT")}</dt><dd>{birr(d.vat_taxable_sales_net)}</dd></div>
                <div><dt>{t("VAT included")}</dt><dd>{birr(d.output_vat)}</dd></div>
                <div><dt>{t("Push discounts given")}</dt><dd>{birr(d.discounts)}</dd></div>
              </dl>
            </Panel>
            <Panel title={t("Payroll withholding")} icon="users" sub={t("This month's payslips")}>
              <dl className="kv">
                <div><dt>{t("Income tax (PAYE)")}</dt><dd>{birr(d.payroll.paye)}</dd></div>
                <div><dt>{t("Employee pension 7%")}</dt><dd>{birr(d.payroll.employee_pension)}</dd></div>
                <div><dt>{t("Employer pension 11%")}</dt><dd>{birr(d.payroll.employer_pension)}</dd></div>
                <div className="total"><dt>{t("Pension to remit (18%)")}</dt><dd>ETB {birr(d.payroll.employee_pension + d.payroll.employer_pension)}</dd></div>
              </dl>
            </Panel>
          </div>
          <p className="fine-print">{t("Input VAT on cosmetic purchases is not deducted here; keep your supplier VAT invoices.")}</p>
        </>
      )}
    </div>
  );
}
