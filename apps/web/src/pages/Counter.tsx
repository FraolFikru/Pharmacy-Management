import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Badge, Button, Card, Empty, Input, KindBadge, Notice, cx } from "../components/ui";
import { api, localTime, shopToday } from "../lib/api";
import { birr, pct, toSantim } from "../lib/money";
import { enqueue, queuedOps } from "../lib/outbox";
import { daysUntil, nextBatch, priceCart, sellableUnits } from "../lib/pricing";
import type { CartTotals } from "../lib/pricing";
import { useSync } from "../lib/session";
import type { CartLine, OutboxOp, PayMethod, Product, SaleMethod } from "../lib/types";

const METHODS: { id: SaleMethod; label: string }[] = [
  { id: "cash", label: "Cash" },
  { id: "telebirr", label: "Telebirr" },
  { id: "cbe", label: "CBE Birr" },
  { id: "split", label: "Split" },
];

interface SaleRow {
  id: number | string;
  receipt_no: string | null;
  sold_at: string;
  total: number;
  payment_method: string;
  status: string;
  cashier?: string;
  queued?: boolean;
  stock_short?: boolean | number;
}

export default function Counter() {
  const sync = useSync();
  const catalog = sync.catalog;
  const today = catalog && catalog.today > shopToday() ? catalog.today : shopToday();
  const products = useMemo(() => new Map((catalog?.products ?? []).map((p) => [p.id, p])), [catalog]);

  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [method, setMethod] = useState<SaleMethod>("cash");
  const [reference, setReference] = useState("");
  const [tendered, setTendered] = useState("");
  const [splitCash, setSplitCash] = useState("");
  const [splitOther, setSplitOther] = useState<PayMethod>("telebirr");
  const [lastReceipt, setLastReceipt] = useState<{ totals: CartTotals; method: SaleMethod; at: string; queued: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return (catalog?.products ?? [])
      .filter((p) => p.name.toLowerCase().includes(q) || p.generic_name?.toLowerCase().includes(q) || p.barcode === q)
      .sort((a, b) => Number(sellableUnits(b, today) > 0) - Number(sellableUnits(a, today) > 0) || a.name.localeCompare(b.name))
      .slice(0, 14);
  }, [query, catalog, today]);

  const totals = useMemo(() => priceCart(cart, products, today), [cart, products, today]);

  function add(p: Product) {
    setCart((c) => {
      const mode: CartLine["sell_mode"] = "unit";
      const i = c.findIndex((l) => l.product_id === p.id && l.sell_mode === mode);
      if (i >= 0) return c.map((l, j) => (j === i ? { ...l, qty: l.qty + 1 } : l));
      return [...c, { product_id: p.id, sell_mode: mode, qty: 1 }];
    });
    setQuery("");
    setLastReceipt(null);
    searchRef.current?.focus();
  }

  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    const q = query.trim();
    const exact = catalog?.products.find((p) => p.barcode && p.barcode === q);
    if (exact) add(exact); // barcode scanners type the code and press Enter
    else if (results[0]) add(results[0]);
  }

  const update = (i: number, patch: Partial<CartLine>) =>
    setCart((c) => c.map((l, j) => (j === i ? { ...l, ...patch } : l)).filter((l) => l.qty > 0));

  const cashSantim = toSantim(splitCash || "0");
  const splitValid = method !== "split" || (cashSantim > 0 && cashSantim < totals.total);
  const blockedByStock = sync.online && totals.hasShort;
  const tenderedSantim = toSantim(tendered || "0");

  async function complete() {
    if (!cart.length || !splitValid || blockedByStock) return;
    setBusy(true);
    const payload: Record<string, unknown> = { items: cart, payment_method: method };
    if (method === "split") {
      payload.payments = [
        { method: "cash", amount: cashSantim },
        { method: splitOther, amount: totals.total - cashSantim, reference: reference || undefined },
      ];
    } else if (method !== "cash" && reference) {
      payload.reference = reference;
    }
    const n = cart.reduce((s, l) => s + l.qty, 0);
    await enqueue("sale", payload, `Sale · ${n} item${n > 1 ? "s" : ""} · ${birr(totals.total)} ETB`);
    setLastReceipt({ totals, method, at: new Date().toISOString(), queued: !sync.online });
    setCart([]);
    setReference("");
    setTendered("");
    setSplitCash("");
    setMethod("cash");
    setBusy(false);
    searchRef.current?.focus();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_440px]">
      <div className="space-y-4">
        <Card>
          <div className="p-3">
            <Input
              ref={searchRef}
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKey}
              placeholder="Search brand, generic name, or scan a barcode…"
              className="h-12 text-base"
            />
            {!catalog && <p className="mt-2 text-sm text-slate-500">Loading products…</p>}
          </div>
          {query && (
            <ul className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto border-t border-slate-100">
              {results.length === 0 && <Empty>No product matches “{query}”.</Empty>}
              {results.map((p) => <ResultRow key={p.id} p={p} today={today} onAdd={() => add(p)} />)}
            </ul>
          )}
        </Card>
        {!query && <TodaySales lastSync={sync.lastSync} pending={sync.pending} online={sync.online} />}
      </div>

      <div className="space-y-4 lg:sticky lg:top-16 lg:self-start">
        <Card title={`Cart${cart.length ? ` · ${cart.length}` : ""}`} actions={cart.length > 0 && (
          <button className="text-xs text-slate-500 hover:text-rose-600" onClick={() => setCart([])}>Clear</button>
        )}>
          {totals.lines.length === 0 ? (
            lastReceipt ? <Receipt r={lastReceipt} /> : <Empty>Search or scan to add items.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {totals.lines.map((l, i) => {
                const p = l.product;
                const pushed = l.parts.some((x) => x.pushed);
                return (
                  <li key={`${p.id}-${l.line.sell_mode}`} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{p.name}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-slate-500">
                          {birr(l.unitPrice)} / {l.line.sell_mode === "pack" ? p.pack_unit : p.base_unit}
                          {p.vat_rate_bp > 0 && <Badge tone="pink">VAT {pct(p.vat_rate_bp)} incl.</Badge>}
                          {pushed && <Badge tone="violet">Push −{birr(l.discount)}</Badge>}
                          {l.parts[0]?.batch?.expiry_date && <span>· exp {l.parts[0].batch.expiry_date}</span>}
                        </div>
                      </div>
                      <div className="text-right text-sm font-semibold tabular-nums">{birr(l.total)}</div>
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <div className="flex items-center rounded-lg ring-1 ring-slate-300">
                        <button className="h-8 w-8 text-lg" onClick={() => update(i, { qty: l.line.qty - 1 })}>−</button>
                        <input
                          className="h-8 w-10 border-x border-slate-300 text-center text-sm tabular-nums outline-none"
                          value={l.line.qty}
                          inputMode="numeric"
                          onChange={(e) => update(i, { qty: Math.max(0, parseInt(e.target.value || "0", 10) || 0) })}
                        />
                        <button className="h-8 w-8 text-lg" onClick={() => update(i, { qty: l.line.qty + 1 })}>+</button>
                      </div>
                      {p.units_per_pack > 1 && (
                        <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs">
                          {(["unit", "pack"] as const).map((m) => (
                            <button
                              key={m}
                              onClick={() => update(i, { sell_mode: m, qty: 1 })}
                              className={cx("rounded-md px-2 py-1 capitalize", l.line.sell_mode === m ? "bg-brand-700 font-medium text-white shadow-sm" : "text-slate-600 hover:text-slate-900")}
                            >
                              {m === "unit" ? p.base_unit : `${p.pack_unit} (${p.units_per_pack})`}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {l.short > 0 && (
                      <p className={cx("mt-1 text-xs", sync.online ? "text-rose-700" : "text-amber-700")}>
                        Only {l.available} {p.base_unit} in stock{sync.online ? "." : " — will be flagged for recount when synced."}
                      </p>
                    )}
                    {p.requires_rx && <p className="mt-1 text-xs text-sky-700">Prescription medicine — check the Rx.</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        {totals.lines.length > 0 && (
          <Card>
            <dl className="space-y-1 px-4 py-3 text-sm">
              <Row label="Medicines (VAT-exempt)" value={birr(totals.exempt)} />
              <Row label="Cosmetics (incl. 15% VAT)" value={birr(totals.taxable)} />
              {totals.discount > 0 && <Row label="Push discounts" value={`−${birr(totals.discount)}`} />}
              <Row label="VAT included" value={birr(totals.vat)} muted />
              <div className="flex items-baseline justify-between border-t border-slate-100 pt-2">
                <dt className="text-base font-semibold">Total</dt>
                <dd className="text-2xl font-bold tabular-nums">{birr(totals.total)} <span className="text-sm font-medium text-slate-500">ETB</span></dd>
              </div>
            </dl>
            <div className="space-y-3 border-t border-slate-100 px-4 py-3">
              <div className="grid grid-cols-4 gap-1.5">
                {METHODS.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => setMethod(m.id)}
                    className={cx("h-11 rounded-lg text-sm font-semibold ring-1", method === m.id ? "bg-brand-700 text-white ring-brand-700" : "bg-white text-slate-700 ring-slate-300 hover:bg-slate-50")}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              {method === "cash" && (
                <div className="flex items-center gap-2">
                  <Input inputMode="decimal" placeholder="Cash received" value={tendered} onChange={(e) => setTendered(e.target.value)} />
                  {tenderedSantim >= totals.total && tenderedSantim > 0 && (
                    <span className="whitespace-nowrap text-sm font-semibold text-emerald-700">Change {birr(tenderedSantim - totals.total)}</span>
                  )}
                </div>
              )}
              {(method === "telebirr" || method === "cbe") && (
                <Input placeholder={method === "telebirr" ? "Telebirr transaction ID (optional)" : "CBE Birr reference (optional)"} value={reference} onChange={(e) => setReference(e.target.value)} />
              )}
              {method === "split" && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <Input inputMode="decimal" placeholder="Cash part" value={splitCash} onChange={(e) => setSplitCash(e.target.value)} />
                    <div className="flex rounded-lg bg-slate-100 p-0.5 text-sm">
                      {(["telebirr", "cbe"] as const).map((m) => (
                        <button key={m} onClick={() => setSplitOther(m)} className={cx("flex-1 rounded-md", splitOther === m ? "bg-white shadow-sm" : "text-slate-500")}>
                          {m === "telebirr" ? "Telebirr" : "CBE"}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-xs text-slate-600">
                    {splitValid
                      ? <>Cash {birr(cashSantim)} + {splitOther === "telebirr" ? "Telebirr" : "CBE"} <b>{birr(totals.total - cashSantim)}</b></>
                      : "Enter the cash part (less than the total); the rest goes to mobile money."}
                  </p>
                  <Input placeholder="Mobile money reference (optional)" value={reference} onChange={(e) => setReference(e.target.value)} />
                </div>
              )}
              {blockedByStock && <Notice tone="red">Reduce quantities to what is in stock.</Notice>}
              <Button size="lg" className="w-full" disabled={busy || !splitValid || blockedByStock} onClick={() => void complete()}>
                Complete sale · {birr(totals.total)} ETB
              </Button>
              {!sync.online && <p className="text-center text-xs text-amber-700">Offline — the sale is saved here and syncs automatically.</p>}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className={cx("flex justify-between", muted && "text-xs text-slate-500")}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function ResultRow({ p, today, onAdd }: { p: Product; today: string; onAdd: () => void }) {
  const units = sellableUnits(p, today);
  const nb = nextBatch(p, today);
  const days = nb?.expiry_date ? daysUntil(nb.expiry_date, today) : null;
  return (
    <li>
      <button onClick={onAdd} disabled={units === 0 && navigator.onLine} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-brand-50 disabled:opacity-50">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{p.name}</span>
            <KindBadge kind={p.kind} />
            {p.requires_rx && <Badge tone="blue">Rx</Badge>}
            {nb?.push_active && <Badge tone="violet">Push to sell{nb.push_discount_bp ? ` −${pct(nb.push_discount_bp)}` : ""}</Badge>}
            {days !== null && days <= p.alert_window_days && !nb?.push_active && <Badge tone="amber">Exp. {days}d</Badge>}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {p.generic_name && <span>{p.generic_name} · </span>}
            {units > 0 ? (
              <span className={units <= p.reorder_level ? "text-amber-700" : ""}>
                {units} {p.base_unit}{p.units_per_pack > 1 && ` (${Math.floor(units / p.units_per_pack)} ${p.pack_unit})`} in stock
              </span>
            ) : (
              <span className="text-rose-700">Out of stock</span>
            )}
          </div>
        </div>
        <div className="text-right text-sm tabular-nums">
          <div className="font-semibold">{birr(p.sell_price_unit)}</div>
          {p.units_per_pack > 1 && <div className="text-xs text-slate-500">{birr(p.sell_price_pack)} / {p.pack_unit}</div>}
        </div>
      </button>
    </li>
  );
}

function Receipt({ r }: { r: { totals: CartTotals; method: SaleMethod; at: string; queued: boolean } }) {
  return (
    <div className="space-y-2 px-4 py-4 text-sm">
      <Notice tone={r.queued ? "amber" : "green"}>
        {r.queued ? "Sale saved offline — it will sync automatically." : "Sale complete."} {localTime(r.at)}
      </Notice>
      {r.totals.lines.map((l) => (
        <div key={`${l.product.id}-${l.line.sell_mode}`} className="flex justify-between">
          <span>{l.line.qty} × {l.product.name}</span>
          <span className="tabular-nums">{birr(l.total)}</span>
        </div>
      ))}
      <div className="flex justify-between border-t border-slate-100 pt-2 font-semibold">
        <span>Total · {METHODS.find((m) => m.id === r.method)?.label}</span>
        <span className="tabular-nums">{birr(r.totals.total)} ETB</span>
      </div>
      {r.totals.vat > 0 && <div className="text-xs text-slate-500">Includes VAT {birr(r.totals.vat)} ETB</div>}
    </div>
  );
}

function TodaySales({ lastSync, pending, online }: { lastSync: string | null; pending: number; online: boolean }) {
  const [rows, setRows] = useState<SaleRow[]>([]);
  const [summary, setSummary] = useState<{ count: number; total: number } | null>(null);
  const [queued, setQueued] = useState<OutboxOp[]>([]);

  useEffect(() => {
    void queuedOps().then((ops) => setQueued(ops.filter((o) => o.type === "sale" && o.status === "pending")));
    if (!online) return;
    api<{ sales: SaleRow[]; summary: { count: number; total: number } }>(`/sales?date=${shopToday()}`)
      .then((d) => { setRows(d.sales); setSummary(d.summary); })
      .catch(() => undefined);
  }, [lastSync, pending, online]);

  const all: SaleRow[] = [
    ...queued.map((o) => ({ id: o.client_uuid, receipt_no: null, sold_at: o.created_at, total: NaN, payment_method: String(o.payload.payment_method), status: "queued", queued: true })),
    ...rows,
  ];
  return (
    <Card title="Today's sales" actions={summary && <span className="text-sm font-semibold tabular-nums">{summary.count} sales · {birr(summary.total)} ETB</span>}>
      {all.length === 0 ? <Empty>No sales yet today.</Empty> : (
        <ul className="max-h-[50vh] divide-y divide-slate-100 overflow-y-auto">
          {all.slice(0, 60).map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-2 text-sm">
              <span className="w-12 text-xs text-slate-500 tabular-nums">{localTime(s.sold_at)}</span>
              <span className="flex-1 truncate">{s.receipt_no ?? "Waiting to sync"}{s.cashier && <span className="text-slate-500"> · {s.cashier}</span>}</span>
              {s.queued && <Badge tone="amber">Queued</Badge>}
              {s.status === "void" && <Badge tone="red">Void</Badge>}
              {!!s.stock_short && <Badge tone="amber">Recount</Badge>}
              <span className="w-16 text-xs capitalize text-slate-500">{s.payment_method === "cbe" ? "CBE" : s.payment_method}</span>
              <span className="w-24 text-right font-medium tabular-nums">{Number.isNaN(s.total) ? "—" : birr(s.total)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
