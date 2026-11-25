import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { pageHref } from "../apps";
import { Icon } from "../components/Icon";
import { Alert, Badge, Button, Empty, Input, Panel, Segmented, Status, Table, cx } from "../components/ui";
import { api, localTime, shopToday } from "../lib/api";
import { itemsLabel, useT } from "../lib/i18n";
import { birr, pct, toSantim } from "../lib/money";
import { enqueue, queuedOps } from "../lib/outbox";
import { daysUntil, nextBatch, priceCart, sellableUnits } from "../lib/pricing";
import type { CartTotals } from "../lib/pricing";
import { useSync } from "../lib/session";
import type { CartLine, OutboxOp, PayMethod, Product, SaleMethod } from "../lib/types";

type Cat = "all" | "medicine" | "cosmetic" | "push";
type View = "sell" | "today";

const METHODS: { id: SaleMethod; label: string }[] = [
  { id: "cash", label: "Cash" },
  { id: "telebirr", label: "Telebirr" },
  { id: "cbe", label: "CBE Birr" },
  { id: "split", label: "Split" },
];

interface SaleRow {
  id: number | string; receipt_no: string | null; sold_at: string; total: number;
  payment_method: string; status: string; cashier?: string; queued?: boolean; stock_short?: boolean | number;
}
interface Receipt { totals: CartTotals; method: SaleMethod; at: string; queued: boolean }

export default function Counter() {
  const t = useT();
  const sync = useSync();
  const catalog = sync.catalog;
  const today = catalog && catalog.today > shopToday() ? catalog.today : shopToday();
  const products = useMemo(() => new Map((catalog?.products ?? []).map((p) => [p.id, p])), [catalog]);

  const [view, setView] = useState<View>("sell");
  const [cat, setCat] = useState<Cat>("all");
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [method, setMethod] = useState<SaleMethod>("cash");
  const [reference, setReference] = useState("");
  const [tendered, setTendered] = useState("");
  const [splitCash, setSplitCash] = useState("");
  const [splitOther, setSplitOther] = useState<PayMethod>("telebirr");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [armedClear, setArmedClear] = useState(false);
  const [flash, setFlash] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [orderVisible, setOrderVisible] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const orderRef = useRef<HTMLElement>(null);

  const all = useMemo(() => catalog?.products ?? [], [catalog]);
  const pushIds = useMemo(() => new Set(all.filter((p) => nextBatch(p, today)?.push_active).map((p) => p.id)), [all, today]);
  const counts = {
    all: all.length,
    medicine: all.filter((p) => p.kind === "medicine").length,
    cosmetic: all.filter((p) => p.kind === "cosmetic").length,
    push: pushIds.size,
  };

  const tiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all
      .filter((p) => (cat === "all" ? true : cat === "push" ? pushIds.has(p.id) : p.kind === cat))
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.generic_name?.toLowerCase().includes(q) || p.barcode === q || p.category?.toLowerCase().includes(q))
      .sort((a, b) => Number(sellableUnits(b, today) > 0) - Number(sellableUnits(a, today) > 0) || a.name.localeCompare(b.name))
      .slice(0, 80);
  }, [all, cat, query, today, pushIds]);

  const totals = useMemo(() => priceCart(cart, products, today), [cart, products, today]);
  const inCart = useMemo(() => {
    const m = new Map<number, number>();
    for (const l of cart) m.set(l.product_id, (m.get(l.product_id) ?? 0) + l.qty);
    return m;
  }, [cart]);

  useEffect(() => {
    const el = orderRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setOrderVisible(e.isIntersecting), { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!armedClear) return;
    const id = setTimeout(() => setArmedClear(false), 2500);
    return () => clearTimeout(id);
  }, [armedClear]);

  function add(p: Product) {
    setCart((c) => {
      const i = c.findIndex((l) => l.product_id === p.id && l.sell_mode === "unit");
      if (i >= 0) return c.map((l, j) => (j === i ? { ...l, qty: l.qty + 1 } : l));
      return [...c, { product_id: p.id, sell_mode: "unit", qty: 1 }];
    });
    setReceipt(null);
    setFlash(p.id);
    setTimeout(() => setFlash((f) => (f === p.id ? null : f)), 450);
  }

  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    const q = query.trim();
    const exact = all.find((p) => p.barcode && p.barcode === q);
    if (exact) { add(exact); setQuery(""); } // barcode scanners type the code + Enter
    else if (tiles.length === 1) { add(tiles[0]); setQuery(""); }
  }

  const update = (i: number, patch: Partial<CartLine>) =>
    setCart((c) => c.map((l, j) => (j === i ? { ...l, ...patch } : l)).filter((l) => l.qty > 0));

  const cashSantim = toSantim(splitCash || "0");
  const splitValid = method !== "split" || (cashSantim > 0 && cashSantim < totals.total);
  const blockedByStock = sync.online && totals.hasShort;
  const tenderedSantim = toSantim(tendered || "0");
  const itemCount = cart.reduce((s, l) => s + l.qty, 0);

  async function charge() {
    if (!cart.length || !splitValid || blockedByStock || busy) return;
    setBusy(true);
    const payload: Record<string, unknown> = { items: cart, payment_method: method };
    if (method === "split") {
      payload.payments = [
        { method: "cash", amount: cashSantim },
        { method: splitOther, amount: totals.total - cashSantim, reference: reference || undefined },
      ];
    } else if (method !== "cash" && reference) payload.reference = reference;
    await enqueue("sale", payload, `${t("Sale")} · ${itemCount} · ${birr(totals.total)} ETB`);
    setReceipt({ totals, method, at: new Date().toISOString(), queued: !sync.online });
    setCart([]); setReference(""); setTendered(""); setSplitCash(""); setMethod("cash");
    setBusy(false);
    searchRef.current?.focus();
  }

  function clear() {
    if (!cart.length) return;
    if (!armedClear) return setArmedClear(true);
    setCart([]); setArmedClear(false);
  }

  return (
    <div className="pos-layout">
      <div className="pos-menu">
        <div className="row">
          <label className="search lg grow">
            <Icon name="search" />
            <input ref={searchRef} type="search" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onSearchKey}
              placeholder={t("Search brand, generic name, or scan a barcode…")} />
          </label>
          <Segmented className="lg" value={view} onChange={setView} items={[{ id: "sell", label: t("Sell") }, { id: "today", label: t("Today's sales") }]} />
        </div>

        {view === "today" ? (
          <TodaySales />
        ) : (
          <>
            <div className="cat-tabs" role="tablist">
              {([["all", "All"], ["medicine", "Medicines"], ["cosmetic", "Cosmetics"], ["push", "Push to sell"]] as const).map(([id, label]) => (
                <button key={id} role="tab" aria-selected={cat === id} className={cx("cat-tab", cat === id && "active")} onClick={() => setCat(id)}>
                  {t(label)}
                  <small>{itemsLabel(counts[id])}</small>
                </button>
              ))}
            </div>
            {catalog && all.length > 0 && all.every((p) => sellableUnits(p, today) === 0) && (
              <Alert action={pageHref("stock") && <a className="alert-btn" href={pageHref("stock")!}>{t("Receive stock")} <Icon name="arrow-right" /></a>}>
                {t("Nothing is in stock yet, so nothing can be sold. Receive stock in the Inventory app (Stock-In) first.")}
              </Alert>
            )}
            {!catalog ? (
              <Empty icon="refresh" title={t("Loading…")} />
            ) : tiles.length === 0 ? (
              <Empty icon="search" title={t("No product matches")}>{query && `“${query}”`}</Empty>
            ) : (
              <div className="item-grid">
                {tiles.map((p) => <Tile key={p.id} p={p} today={today} count={inCart.get(p.id) ?? 0} flash={flash === p.id}
                  onAdd={() => add(p)} disabled={sellableUnits(p, today) === 0 && sync.online} />)}
              </div>
            )}
          </>
        )}
      </div>

      <section ref={orderRef} className="panel order" aria-label={t("Current sale")}>
        <div className="order-head">
          <span className="order-title">{t("Current sale")}</span>
          <span className="order-count">{itemsLabel(itemCount)}</span>
        </div>

        <div className="order-body">
          {totals.lines.length === 0 ? (
            receipt ? <ReceiptView r={receipt} /> : (
              <div className="order-empty">
                <Icon name="receipt" />
                <strong>{t("No items yet")}</strong>
                <span>{t("Tap a product or scan a barcode")}</span>
              </div>
            )
          ) : (
            <ul className="lines">
              {totals.lines.map((l, i) => {
                const p = l.product;
                const pushed = l.parts.some((x) => x.pushed);
                const exp = l.parts[0]?.batch?.expiry_date;
                return (
                  <li key={`${p.id}-${l.line.sell_mode}`} className="line">
                    <div className="line-top">
                      <span className="line-name">{p.name}</span>
                      <span className="line-total">{birr(l.total)}</span>
                    </div>
                    <div className="line-meta">
                      <span className="num">{birr(l.unitPrice)}</span> / {t(l.line.sell_mode === "pack" ? p.pack_unit : p.base_unit)}
                      {p.vat_rate_bp > 0 && <Badge tone="cos">{t("VAT {p} incl.", { p: pct(p.vat_rate_bp) })}</Badge>}
                      {pushed && <Badge tone="push">{t("Push")} −{birr(l.discount)}</Badge>}
                      {exp && <span>· {t("exp {d}", { d: exp })}</span>}
                    </div>
                    <div className="line-bottom">
                      <div className="stepper">
                        <button onClick={() => update(i, { qty: l.line.qty - 1 })} aria-label={t("Less")}>−</button>
                        <input className="qty" value={l.line.qty} inputMode="numeric" aria-label={t("Qty")}
                          onChange={(e) => update(i, { qty: Math.max(0, parseInt(e.target.value || "0", 10) || 0) })} />
                        <button onClick={() => update(i, { qty: l.line.qty + 1 })} aria-label={t("More")}>+</button>
                      </div>
                      {p.units_per_pack > 1 && (
                        <Segmented value={l.line.sell_mode} onChange={(m) => update(i, { sell_mode: m, qty: 1 })}
                          items={[{ id: "unit", label: t(p.base_unit) }, { id: "pack", label: `${t(p.pack_unit)} (${p.units_per_pack})` }]} />
                      )}
                    </div>
                    {l.short > 0 && (
                      <span className={cx("line-warn", sync.online && "bad")}>
                        {sync.online ? t("Only {n} {u} in stock.", { n: l.available, u: t(p.base_unit) })
                          : t("Only {n} {u} in stock — it will be flagged for a recount when it syncs.", { n: l.available, u: t(p.base_unit) })}
                      </span>
                    )}
                    {p.requires_rx && <span className="line-rx">{t("Prescription medicine — check the Rx.")}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <dl className="totals">
          <div className="totals-row"><dt>{t("Medicines (VAT-exempt)")}</dt><dd>{birr(totals.exempt)}</dd></div>
          <div className="totals-row"><dt>{t("Cosmetics (incl. 15% VAT)")}</dt><dd>{birr(totals.taxable)}</dd></div>
          {totals.discount > 0 && <div className="totals-row"><dt>{t("Push discounts")}</dt><dd>−{birr(totals.discount)}</dd></div>}
          <div className="totals-row"><dt>{t("VAT included (15%)")}</dt><dd>{birr(totals.vat)}</dd></div>
          <div className="totals-row totals-total"><dt>{t("Total")}</dt><dd>ETB {birr(totals.total)}</dd></div>
        </dl>

        <div className="pay-box">
          <div className="pay-methods" role="radiogroup" aria-label={t("Payment method")}>
            {METHODS.map((m) => (
              <button key={m.id} role="radio" aria-checked={method === m.id} className={cx(method === m.id && "active")} onClick={() => setMethod(m.id)}>
                {t(m.label)}
              </button>
            ))}
          </div>
          {method === "cash" && totals.total > 0 && (
            <div className="row">
              <Input className="num" inputMode="decimal" placeholder={t("Cash received")} value={tendered} onChange={(e) => setTendered(e.target.value)} />
              {tenderedSantim >= totals.total && tenderedSantim > 0 && <span className="change-note">{t("Change due")} {birr(tenderedSantim - totals.total)}</span>}
            </div>
          )}
          {(method === "telebirr" || method === "cbe") && (
            <Input placeholder={method === "telebirr" ? t("Telebirr transaction ID (optional)") : t("CBE Birr reference (optional)")} value={reference} onChange={(e) => setReference(e.target.value)} />
          )}
          {method === "split" && (
            <>
              <div className="row">
                <Input className="num" inputMode="decimal" placeholder={t("Cash part")} value={splitCash} onChange={(e) => setSplitCash(e.target.value)} />
                <Segmented value={splitOther} onChange={setSplitOther} items={[{ id: "telebirr", label: "Telebirr" }, { id: "cbe", label: "CBE" }]} />
              </div>
              <span className="muted" style={{ fontSize: 12.5 }}>
                {splitValid
                  ? t("Cash {a} + {m} {b}", { a: birr(cashSantim), m: splitOther === "telebirr" ? "Telebirr" : "CBE", b: birr(totals.total - cashSantim) })
                  : t("Enter the cash part (less than the total); the rest goes to mobile money.")}
              </span>
              <Input placeholder={t("Mobile money reference (optional)")} value={reference} onChange={(e) => setReference(e.target.value)} />
            </>
          )}
          {blockedByStock && <Alert tone="bad">{t("Reduce quantities to what is in stock.")}</Alert>}
          <div className="order-actions">
            <Button className={cx(armedClear && "btn-danger")} onClick={clear} disabled={!cart.length}>
              {armedClear ? t("Tap again") : t("Clear")}
            </Button>
            <Button variant="primary" className="btn-charge" onClick={() => void charge()} disabled={!cart.length || busy || !splitValid || blockedByStock}>
              {t("Charge")} ETB {birr(totals.total)}
            </Button>
          </div>
          {!sync.online && <span className="muted" style={{ fontSize: 12, textAlign: "center" }}>{t("Offline — the sale is saved here and syncs automatically.")}</span>}
        </div>
      </section>

      {cart.length > 0 && !orderVisible && (
        <button className="btn btn-primary cart-fab" onClick={() => orderRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
          <span>{itemsLabel(itemCount)}</span>
          <span>{t("Charge")} ETB {birr(totals.total)} ↓</span>
        </button>
      )}
    </div>
  );
}

function Tile({ p, today, count, flash, onAdd, disabled }: { p: Product; today: string; count: number; flash: boolean; onAdd: () => void; disabled: boolean }) {
  const t = useT();
  const units = sellableUnits(p, today);
  const nb = nextBatch(p, today);
  const days = nb?.expiry_date ? daysUntil(nb.expiry_date, today) : null;
  return (
    <button className={cx("item-tile", p.kind, flash && "flash")} onClick={onAdd} disabled={disabled}>
      {count > 0 && <span className="badge-count">{count}</span>}
      <div>
        <div className="item-name">{p.name}</div>
        {p.generic_name && <div className="item-sub">{p.generic_name}</div>}
      </div>
      <div className="item-badges">
        {p.requires_rx && <Badge tone="info">Rx</Badge>}
        {nb?.push_active && <Badge tone="push" icon="tag">{nb.push_discount_bp ? `−${pct(nb.push_discount_bp)}` : t("Push")}</Badge>}
        {days !== null && days <= p.alert_window_days && !nb?.push_active && <Badge tone="warn">{t("{n}d", { n: days })}</Badge>}
      </div>
      <div className="item-foot">
        <span className={cx("item-stock", units === 0 ? "out" : units <= p.reorder_level && "low")}>
          {units > 0 ? `${units} ${t(p.base_unit)}` : t("Out of stock")}
        </span>
        <span className="item-price">{birr(p.sell_price_unit)}{p.units_per_pack > 1 && <small> /{t(p.base_unit)}</small>}</span>
      </div>
    </button>
  );
}

function ReceiptView({ r }: { r: Receipt }) {
  const t = useT();
  return (
    <div className="receipt">
      <Alert tone={r.queued ? "warn" : "ok"}>
        {r.queued ? t("Sale saved offline — it will sync automatically.") : t("Sale complete.")} · {localTime(r.at)}
      </Alert>
      {r.totals.lines.map((l) => (
        <div key={`${l.product.id}-${l.line.sell_mode}`} className="rline">
          <span>{l.line.qty} × {l.product.name}</span><span>{birr(l.total)}</span>
        </div>
      ))}
      <div className="rline rtotal">
        <span>{t("Total")} · {t(METHODS.find((m) => m.id === r.method)?.label ?? "")}</span>
        <span>ETB {birr(r.totals.total)}</span>
      </div>
      {r.totals.vat > 0 && <span className="muted" style={{ fontSize: 12 }}>{t("Includes VAT {v} ETB", { v: birr(r.totals.vat) })}</span>}
    </div>
  );
}

function TodaySales() {
  const t = useT();
  const { lastSync, pending, online } = useSync();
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
  const label = (m: string) => (m === "cbe" ? "CBE Birr" : m === "telebirr" ? "Telebirr" : m === "split" ? t("Split") : t("Cash"));
  return (
    <Panel title={t("Today's sales")} icon="receipt" tools={summary && <span className="num" style={{ fontWeight: 500 }}>{summary.count} · ETB {birr(summary.total)}</span>}>
      {all.length === 0 ? <Empty icon="receipt" title={t("No sales yet today.")} /> : (
        <Table head={[{ label: t("Time") }, { label: t("Receipt") }, { label: t("Cashier") }, { label: t("Paid with") }, { label: t("Status") }, { label: t("Amount"), num: true }]}>
          {all.slice(0, 80).map((s) => (
            <tr key={s.id}>
              <td className="num">{localTime(s.sold_at)}</td>
              <td className="mono">{s.receipt_no ?? t("Waiting to sync")}</td>
              <td>{s.cashier ?? "—"}</td>
              <td>{label(s.payment_method)}</td>
              <td>
                {s.queued ? <Status tone="pending">{t("Queued")}</Status>
                  : s.status === "void" ? <Status tone="failed">{t("Void")}</Status>
                  : s.stock_short ? <Status tone="pending">{t("Recount")}</Status>
                  : <Status tone="success">{t("Paid")}</Status>}
              </td>
              <td className="num">{Number.isNaN(s.total) ? "—" : birr(s.total)}</td>
            </tr>
          ))}
        </Table>
      )}
    </Panel>
  );
}
