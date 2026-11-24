import { useState } from "react";
import { GroupedBars, SplitBar } from "../components/Charts";
import { Card, Notice, Stat, Tabs } from "../components/ui";
import { shopToday } from "../lib/api";
import { birr0 } from "../lib/money";
import { useApi, useSync } from "../lib/session";

interface Bucket {
  period: string; sell: number; buy: number; purchases: number; payroll: number; other_expenses: number;
  medicine: number; cosmetic: number; gross_profit: number;
}
interface Overview { series: Bucket[]; totals: Bucket & { sales_count: number; net_after_expenses: number } }

const RANGES = { "30d": { days: 29, group: "day" }, "90d": { days: 89, group: "day" }, "12m": { days: 364, group: "month" } } as const;
type Range = keyof typeof RANGES;

function back(days: number) {
  const d = new Date(`${shopToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export default function Dashboard() {
  const { online, lastSync } = useSync();
  const [range, setRange] = useState<Range>("30d");
  const r = RANGES[range];
  const { data, error } = useApi<Overview>(online ? `/finance/overview?from=${back(r.days)}&to=${shopToday()}&group=${r.group}` : null, [lastSync]);

  if (!online) return <Notice>Charts need a connection. Sales made offline appear here after they sync.</Notice>;
  if (error) return <Notice tone="red">{error}</Notice>;
  const t = data?.totals;
  const label = (row: Record<string, number | string>) => {
    const p = String(row.period);
    return r.group === "month"
      ? new Date(`${p}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" })
      : new Date(`${p}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Buy vs Sell</h1>
        <Tabs value={range} onChange={setRange} items={[{ id: "30d", label: "30 days" }, { id: "90d", label: "90 days" }, { id: "12m", label: "12 months" }]} />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Sell (sales)" value={t ? `${birr0(t.sell)}` : "…"} sub={t && `${t.sales_count} sales · ETB`} />
        <Stat label="Buy (purchases + payroll)" value={t ? birr0(t.buy) : "…"} sub={t && `stock ${birr0(t.purchases)} · payroll ${birr0(t.payroll)}`} />
        <Stat label="Gross profit" value={t ? birr0(t.gross_profit) : "…"} sub="sales − VAT − cost of goods sold" tone="good" />
        <Stat label="Rent & other" value={t ? birr0(t.other_expenses) : "…"} sub="ETB" />
        <Stat label="Net after expenses" value={t ? birr0(t.net_after_expenses) : "…"} sub="gross profit − payroll − other"
          tone={t ? (t.net_after_expenses >= 0 ? "good" : "bad") : undefined} />
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <Card title="Money out vs money in">
          <div className="p-4">
            {data && (
              <GroupedBars
                data={data.series as unknown as Record<string, number | string>[]}
                labelOf={label}
                series={[
                  { key: "buy", label: "Buy (purchases + payroll)", color: "#f59e0b" },
                  { key: "sell", label: "Sell (sales)", color: "#0f766e" },
                ]}
              />
            )}
          </div>
        </Card>
        <Card title="Revenue split">
          <div className="p-4">
            {t && (
              <SplitBar parts={[
                { label: "Medicines (VAT-exempt)", value: t.medicine, color: "#0284c7" },
                { label: "Cosmetics & personal care", value: t.cosmetic, color: "#db2777" },
              ]} />
            )}
            <p className="mt-4 text-xs text-slate-500">
              Buy counts stock delivered (purchases) plus salaries and employer pension once marked paid. Stock bought is not yet
              stock sold — use gross profit to judge margins.
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
}
