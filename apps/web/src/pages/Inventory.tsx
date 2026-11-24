import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, Empty, Input, KindBadge, Notice, Stat, Table, Tabs, cx } from "../components/ui";
import { api, shopToday } from "../lib/api";
import { birr, birr0, pct } from "../lib/money";
import { enqueue } from "../lib/outbox";
import { daysUntil, sellableUnits } from "../lib/pricing";
import { useApi, useSession, useSync } from "../lib/session";
import type { Batch, Product } from "../lib/types";

type Tab = "push" | "low" | "stock" | "slow";

interface SlowRow { id: number; name: string; kind: "medicine" | "cosmetic"; stock_units: number; base_unit: string; last_sold: string | null; days_unsold: number | null }

export default function Inventory() {
  const { catalog, online, lastSync } = useSync();
  const [tab, setTab] = useState<Tab>("push");
  const today = catalog && catalog.today > shopToday() ? catalog.today : shopToday();
  const products = catalog?.products ?? [];

  const low = useMemo(
    () => products
      .map((p) => ({ p, units: sellableUnits(p, today) }))
      .filter(({ p, units }) => units <= p.reorder_level)
      .sort((a, b) => Number(a.units > 0) - Number(b.units > 0) || a.p.name.localeCompare(b.p.name)),
    [products, today],
  );

  const push = useMemo(() => {
    const queue: { p: Product; b: Batch; days: number; risk: number }[] = [];
    const expired: typeof queue = [];
    for (const p of products) for (const b of p.batches) {
      if (!b.expiry_date || b.qty_remaining <= 0) continue;
      const days = daysUntil(b.expiry_date, today);
      const row = { p, b, days, risk: b.qty_remaining * b.buy_price_unit };
      if (days < 0) expired.push(row);
      else if (days <= p.alert_window_days) queue.push(row);
    }
    queue.sort((a, b) => b.risk - a.risk || a.days - b.days);
    expired.sort((a, b) => b.risk - a.risk);
    return { queue, expired, risk: queue.reduce((s, r) => s + r.risk, 0), lost: expired.reduce((s, r) => s + r.risk, 0) };
  }, [products, today]);

  const inStock = products.filter((p) => sellableUnits(p, today) > 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Cash at risk (in alert window)" value={`${birr0(push.risk)} ETB`} sub={`${push.queue.length} batches to push`} tone={push.risk ? "bad" : undefined} />
        <Stat label="Expired — remove from shelf" value={`${birr0(push.lost)} ETB`} sub={`${push.expired.length} batches`} tone={push.expired.length ? "bad" : undefined} />
        <Stat label="Low / missing" value={low.length} sub={`${low.filter((l) => l.units === 0).length} out of stock`} />
        <Stat label="Products in stock" value={inStock.length} sub={`of ${products.length} in catalog`} />
      </div>
      <Tabs value={tab} onChange={setTab} items={[
        { id: "push", label: `Expiry & Push (${push.queue.length})` },
        { id: "low", label: `Low / Missing (${low.length})` },
        { id: "stock", label: `In stock (${inStock.length})` },
        { id: "slow", label: "Slow movers" },
      ]} />
      {tab === "push" && <PushTab queue={push.queue} expired={push.expired} online={online} />}
      {tab === "low" && <LowTab rows={low} online={online} />}
      {tab === "stock" && <StockTab products={inStock} today={today} />}
      {tab === "slow" && <SlowTab online={online} lastSync={lastSync} />}
    </div>
  );
}

function PushTab({ queue, expired, online }: { queue: { p: Product; b: Batch; days: number; risk: number }[]; expired: { p: Product; b: Batch; days: number; risk: number }[]; online: boolean }) {
  const { can } = useSession();
  const [cap, setCap] = useState(2000);
  const [local, setLocal] = useState<Record<number, { active: boolean; bp: number }>>({});
  const [windows, setWindows] = useState<Record<number, string>>({});
  useEffect(() => {
    if (online) api<{ settings: Record<string, string> }>("/settings").then((d) => setCap(Number(d.settings.max_staff_push_discount_bp))).catch(() => undefined);
  }, [online]);
  const maxBp = can("margin.override") ? 5000 : cap;
  const chips = [0, 500, 1000, 1500, 2000, 3000, 5000].filter((x) => x <= maxBp);

  async function setPush(b: Batch, p: Product, active: boolean, bp: number) {
    setLocal((s) => ({ ...s, [b.id]: { active, bp } }));
    await enqueue("push", { batch_id: b.id, active, discount_bp: active ? bp : 0 },
      `${active ? "Push" : "Stop pushing"} ${p.name} (${b.batch_no})${active && bp ? ` −${pct(bp)}` : ""}`);
  }

  async function saveWindow(p: Product) {
    const days = Number(windows[p.id]);
    if (!days || days < 1) return;
    await enqueue("product_update", { product_id: p.id, changes: { alert_window_days: days } }, `${p.name}: alert ${days} days before expiry`);
    setWindows((w) => { const n = { ...w }; delete n[p.id]; return n; });
  }

  return (
    <div className="space-y-4">
      <Card title="Push-to-Sell queue — ranked by cash at risk" actions={<span className="text-xs text-slate-500">qty left × buy price · each product has its own alert window</span>}>
        {queue.length === 0 ? <Empty>Nothing is inside its expiry alert window. 🎉</Empty> : (
          <Table head={["Product / batch", "Expires", "Left", "Cash at risk", "Alert window", "Push at counter"]}>
            {queue.map(({ p, b, days, risk }) => {
              const st = local[b.id] ?? { active: b.push_active, bp: b.push_discount_bp };
              return (
                <tr key={b.id} className={cx(st.active && "bg-violet-50/50")}>
                  <td className="px-4 py-2">
                    <div className="font-medium">{p.name}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500"><KindBadge kind={p.kind} /> Batch {b.batch_no}</div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2">
                    <div className="tabular-nums">{b.expiry_date}</div>
                    <Badge tone={days <= 30 ? "red" : days <= 60 ? "amber" : "slate"}>{days} days</Badge>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 tabular-nums">{b.qty_remaining} {p.base_unit}</td>
                  <td className="whitespace-nowrap px-4 py-2 font-semibold tabular-nums">{birr(risk)}</td>
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-1">
                      <Input className="h-8 w-16" inputMode="numeric" value={windows[p.id] ?? String(p.alert_window_days)}
                        onChange={(e) => setWindows((w) => ({ ...w, [p.id]: e.target.value.replace(/\D/g, "") }))} />
                      <span className="text-xs text-slate-500">days</span>
                      {windows[p.id] !== undefined && Number(windows[p.id]) !== p.alert_window_days && (
                        <Button size="sm" variant="secondary" onClick={() => void saveWindow(p)}>Save</Button>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        onClick={() => void setPush(b, p, !st.active, st.active ? 0 : st.bp)}
                        className={cx("relative h-6 w-11 rounded-full transition-colors", st.active ? "bg-violet-600" : "bg-slate-300")}
                        aria-label="Push this batch"
                      >
                        <span className={cx("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all", st.active ? "left-[22px]" : "left-0.5")} />
                      </button>
                      {st.active && chips.map((bp) => (
                        <button key={bp} onClick={() => void setPush(b, p, true, bp)}
                          className={cx("rounded-md px-1.5 py-0.5 text-xs ring-1", st.bp === bp ? "bg-violet-600 text-white ring-violet-600" : "ring-slate-300 hover:bg-slate-50")}>
                          {bp ? `−${pct(bp)}` : "No discount"}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      {expired.length > 0 && (
        <Card title="Expired — take off the shelf (never sold at the counter)">
          <Table head={["Product", "Batch", "Expired", "Qty", "Loss at cost"]}>
            {expired.map(({ p, b, days, risk }) => (
              <tr key={b.id}>
                <td className="px-4 py-2 font-medium">{p.name}</td>
                <td className="px-4 py-2">{b.batch_no}</td>
                <td className="px-4 py-2 text-rose-700">{b.expiry_date} ({-days}d ago)</td>
                <td className="px-4 py-2 tabular-nums">{b.qty_remaining} {p.base_unit}</td>
                <td className="px-4 py-2 tabular-nums">{birr(risk)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  );
}

function LowTab({ rows, online }: { rows: { p: Product; units: number }[]; online: boolean }) {
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => {
    const lines = rows.map(({ p, units }, i) => {
      const need = Math.max(p.reorder_level * 2 - units, p.units_per_pack);
      const packs = Math.ceil(need / p.units_per_pack);
      return `${i + 1}. ${p.name}${p.generic_name && p.generic_name !== p.name ? ` (${p.generic_name})` : ""} — ${packs} ${p.pack_unit}  [have ${units} ${p.base_unit}]`;
    });
    return [`Order — ${shopToday()}`, "", ...lines].join("\n");
  }, [rows]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy the order list", text);
    }
  }

  async function downloadCsv() {
    const csv = await api<string>("/inventory/order-list?format=csv", { raw: true });
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `order-list-${shopToday()}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Card title="At or below reorder level">
        {rows.length === 0 ? <Empty>Everything is above its reorder level.</Empty> : (
          <Table head={["Product", "Status", "In stock", "Reorder at", "Suggested order"]}>
            {rows.map(({ p, units }) => (
              <tr key={p.id}>
                <td className="px-4 py-2"><div className="font-medium">{p.name}</div><div className="text-xs text-slate-500">{p.generic_name ?? p.category}</div></td>
                <td className="px-4 py-2">{units === 0 ? <Badge tone="red">Missing</Badge> : <Badge tone="amber">Low</Badge>}</td>
                <td className="px-4 py-2 tabular-nums">{units} {p.base_unit}</td>
                <td className="px-4 py-2 tabular-nums">{p.reorder_level}</td>
                <td className="px-4 py-2 tabular-nums">{Math.ceil(Math.max(p.reorder_level * 2 - units, p.units_per_pack) / p.units_per_pack)} {p.pack_unit}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card title="Supplier order list" actions={
        <>
          <Button size="sm" variant="secondary" onClick={() => void copy()} disabled={!rows.length}>{copied ? "Copied ✓" : "Copy"}</Button>
          <Button size="sm" variant="secondary" onClick={() => void downloadCsv()} disabled={!online || !rows.length}>CSV</Button>
        </>
      }>
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap p-4 text-xs leading-relaxed text-slate-700">{text}</pre>
        <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">Paste into Telegram or SMS to your supplier.</p>
      </Card>
    </div>
  );
}

function StockTab({ products, today }: { products: Product[]; today: string }) {
  const [q, setQ] = useState("");
  const rows = products.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()) || p.generic_name?.toLowerCase().includes(q.toLowerCase()));
  return (
    <Card title="In stock" actions={<Input className="h-8 w-56" placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} />}>
      <Table head={["Product", "Kind", "Stock", "Batches (FEFO order)", "Sell price"]}>
        {rows.map((p) => {
          const units = sellableUnits(p, today);
          return (
            <tr key={p.id}>
              <td className="px-4 py-2"><div className="font-medium">{p.name}</div><div className="text-xs text-slate-500">{p.generic_name}</div></td>
              <td className="px-4 py-2"><KindBadge kind={p.kind} /></td>
              <td className="px-4 py-2 tabular-nums">
                {units} {p.base_unit}
                {p.units_per_pack > 1 && <div className="text-xs text-slate-500">{Math.floor(units / p.units_per_pack)} {p.pack_unit} + {units % p.units_per_pack}</div>}
              </td>
              <td className="px-4 py-2 text-xs text-slate-600">
                {p.batches.filter((b) => !b.expired).map((b) => (
                  <div key={b.id}>{b.batch_no}: {b.qty_remaining} · exp {b.expiry_date ?? "—"}{b.push_active && <Badge tone="violet" className="ml-1">Push</Badge>}</div>
                ))}
              </td>
              <td className="px-4 py-2 tabular-nums">{birr(p.sell_price_unit)}{p.units_per_pack > 1 && <div className="text-xs text-slate-500">{birr(p.sell_price_pack)} / {p.pack_unit}</div>}</td>
            </tr>
          );
        })}
      </Table>
    </Card>
  );
}

function SlowTab({ online, lastSync }: { online: boolean; lastSync: string | null }) {
  const { data, error } = useApi<{ slow: SlowRow[]; slow_mover_days: number }>(online ? "/inventory" : null, [lastSync]);
  if (!online) return <Notice>Slow movers need the sales history from the server — connect to see them.</Notice>;
  if (error) return <Notice tone="red">{error}</Notice>;
  return (
    <Card title={`Not sold in the last ${data?.slow_mover_days ?? 60} days`}>
      {!data ? <Empty>Loading…</Empty> : data.slow.length === 0 ? <Empty>No slow movers.</Empty> : (
        <Table head={["Product", "Kind", "In stock", "Last sold"]}>
          {data.slow.map((r) => (
            <tr key={r.id}>
              <td className="px-4 py-2 font-medium">{r.name}</td>
              <td className="px-4 py-2"><KindBadge kind={r.kind} /></td>
              <td className="px-4 py-2 tabular-nums">{r.stock_units} {r.base_unit}</td>
              <td className="px-4 py-2">{r.last_sold ? `${r.days_unsold} days ago` : "Never sold"}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
