import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Icon } from "../components/Icon";
import { Alert, Badge, Button, Empty, Input, Panel, Segmented, Status, Table, cx } from "../components/ui";
import { api, localTime, shopToday } from "../lib/api";
import { itemsLabel, useT } from "../lib/i18n";
import { birr, pct, toSantim } from "../lib/money";
import { dismissFailed, isQueued, send, uuid } from "../lib/live";
import { daysUntil, nextBatch, priceCart, sellableUnits } from "../lib/pricing";
import type { CartTotals } from "../lib/pricing";
import { useSession, useSync } from "../lib/session";
import { useUnsavedWork } from "../lib/unsaved";
import { printReceipt, receiptFromCart, receiptFromSale, receiptPrefs, saveReceiptPrefs } from "../lib/receipt";
import type { Paper, ReceiptData, ServerSale } from "../lib/receipt";
import type { CartLine, PayMethod, Product, SaleMethod } from "../lib/types";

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
  payment_method: string; status: string; cashier?: string; stock_short?: boolean | number; returned_total?: number;
}
interface DaySummary { count: number; total: number; returns_count?: number; returns_total?: number; net?: number }
interface Receipt { totals: CartTotals; method: SaleMethod; at: string; queued?: boolean; data: ReceiptData }

export default function Counter() {
  const t = useT();
  const sync = useSync();
  const { session } = useSession();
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
  const [saleError, setSaleError] = useState<string | null>(null);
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
  useUnsavedWork("counter-cart", cart.length > 0);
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
  const blockedByStock = totals.hasShort;
  const tenderedSantim = toSantim(tendered || "0");
  const itemCount = cart.reduce((s, l) => s + l.qty, 0);

  async function charge() {
    if (!cart.length || !splitValid || blockedByStock || busy) return;
    setBusy(true);
    setSaleError(null);
    const payload: Record<string, unknown> = { items: cart, payment_method: method };
    if (method === "split") {
      payload.payments = [
        { method: "cash", amount: cashSantim },
        { method: splitOther, amount: totals.total - cashSantim, reference: reference || undefined },
      ];
    } else if (method !== "cash" && reference) payload.reference = reference;
    try {
      const summary = totals.lines.map((l) => `${l.line.qty} × ${l.product.name}`).join(", ");
      const res = await send("sale", payload, { total: totals.total, summary, cashier: session?.user.full_name ?? "" });
      const queued = isQueued(res);
      const at = new Date().toISOString();
      const data = receiptFromCart({
        shop: localStorage.getItem("pm.shop") ?? "", at, cashier: session?.user.full_name ?? "", totals, method,
        receiptNo: queued ? null : (res as { receipt_no?: string }).receipt_no ?? null,
        offlineRef: queued ? res.client_uuid.slice(0, 8).toUpperCase() : undefined,
        payments: method === "split" ? (payload.payments as { method: PayMethod; amount: number }[]) : undefined,
        tendered: method === "cash" && tenderedSantim > 0 ? tenderedSantim : undefined,
      });
      setReceipt({ totals, method, at, queued, data });
      if (receiptPrefs().auto) printReceipt(data, t);
      setCart([]); setReference(""); setTendered(""); setSplitCash(""); setMethod("cash");
      searchRef.current?.focus();
    } catch (e) {
      setSaleError(t("The sale was not saved: {why}", { why: (e as Error).message }));
    } finally {
      setBusy(false);
    }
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
              <Alert>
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
                  onAdd={() => add(p)} disabled={sellableUnits(p, today) === 0} />)}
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
                      <span className="line-warn bad">
                        {t("Only {n} {u} in stock.", { n: l.available, u: t(p.base_unit) })}
                      </span>
                    )}
                    {p.reference?.controlled ? (
                      <span className="line-controlled">{t("Controlled medicine — special prescription only, never to anyone under 18.")}</span>
                    ) : p.requires_rx && <span className="line-rx">{t("Prescription medicine — check the Rx.")}</span>}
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
          {saleError && <Alert tone="bad">{saleError}</Alert>}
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
        <span className={cx("item-stock", units === 0 ? "out" : p.reorder_level > 0 && units <= p.reorder_level && "low")}>
          {units > 0 ? `${units} ${t(p.base_unit)}` : t("Out of stock")}
        </span>
        <span className="item-price">{birr(p.sell_price_unit)}{p.units_per_pack > 1 && <small> /{t(p.base_unit)}</small>}</span>
      </div>
    </button>
  );
}

function ReceiptView({ r }: { r: Receipt }) {
  const t = useT();
  const [prefs, setPrefs] = useState(receiptPrefs);
  const change = (p: typeof prefs) => { setPrefs(p); saveReceiptPrefs(p); };
  return (
    <div className="receipt">
      <div className="print-bar">
        <Button size="sm" icon="receipt" onClick={() => printReceipt(r.data, t, prefs.paper)}>{t("Print receipt")}</Button>
        <select className="print-paper" value={prefs.paper} onChange={(e) => change({ ...prefs, paper: e.target.value as Paper })} aria-label={t("Paper")}>
          <option value="80">80 mm</option>
          <option value="58">58 mm</option>
          <option value="a4">A4</option>
        </select>
        <label className="print-auto"><input type="checkbox" checked={prefs.auto} onChange={(e) => change({ ...prefs, auto: e.target.checked })} />{t("Print after every sale")}</label>
      </div>
      {r.queued
        ? <Alert tone="info">{t("Sale saved on this computer · {time}. It will be sent to the server when the internet is back.", { time: localTime(r.at) })}</Alert>
        : <Alert tone="ok">{t("Sale complete.")} · {localTime(r.at)}</Alert>}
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
  const { lastSync, online, pending, failed } = useSync();
  const { can } = useSession();
  const owner = can("sale.void"); // the owner can look at (and take back items from) earlier days
  const [day, setDay] = useState(shopToday());
  const [rows, setRows] = useState<SaleRow[]>([]);
  const [summary, setSummary] = useState<DaySummary | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!online) return;
    api<{ sales: SaleRow[]; summary: DaySummary }>(`/sales?date=${day}`)
      .then((d) => { setRows(d.sales); setSummary(d.summary); })
      .catch(() => undefined);
  }, [lastSync, online, day, tick]);

  const all: SaleRow[] = rows;
  const waiting = pending.length + failed.length;
  const [openId, setOpenId] = useState<number | string | null>(null);
  const [detail, setDetail] = useState<ServerSale | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  useEffect(() => {
    setDetail(null); setDetailError(null);
    if (openId === null) return;
    api<ServerSale>(`/sales/${openId}`).then(setDetail).catch((e: Error) => setDetailError(e.message));
  }, [openId, lastSync, tick]);
  const label = (m: string) => (m === "cbe" ? "CBE Birr" : m === "telebirr" ? "Telebirr" : m === "split" ? t("Split") : t("Cash"));
  return (
    <Panel title={day === shopToday() ? t("Today's sales") : t("Sales on {d}", { d: day })} icon="receipt" tools={
      <div className="row">
        {owner && <Input type="date" className="day-pick" value={day} max={shopToday()} onChange={(e) => { if (e.target.value) { setDay(e.target.value); setOpenId(null); } }} aria-label={t("Day")} />}
        {summary && (
          <span className="num" style={{ fontWeight: 500 }}>
            {summary.count} · ETB {birr(summary.total)}
            {!!summary.returns_total && <span className="muted"> · {t("returns")} −{birr(summary.returns_total)}</span>}
          </span>
        )}
      </div>
    }>
      {failed.length > 0 && (
        <div className="stack tight" style={{ marginBottom: 14 }}>
          {failed.map((f) => (
            <Alert key={f.client_uuid} tone="bad" action={<Button size="sm" variant="ghost" onClick={() => dismissFailed(f.client_uuid)}>{t("Dismiss")}</Button>}>
              {t("A sale made offline at {time} was not accepted: {why}", { time: localTime(f.queued_at), why: f.error })}
              {" "}<span className="muted">({f.summary} · ETB {birr(f.total)})</span>
            </Alert>
          ))}
        </div>
      )}
      {pending.length > 0 && (
        <Table head={[{ label: t("Time") }, { label: t("Items") }, { label: t("Cashier") }, { label: t("Status") }, { label: t("Amount"), num: true }]}>
          {pending.map((o) => (
            <tr key={o.client_uuid}>
              <td className="num">{localTime(o.queued_at)}</td>
              <td className="txn-desc">{o.summary}</td>
              <td>{o.cashier || "—"}</td>
              <td><Status tone="pending">{t("Waiting to send")}</Status></td>
              <td className="num">{birr(o.total)}</td>
            </tr>
          ))}
        </Table>
      )}
      {all.length === 0 ? (waiting ? null : <Empty icon="receipt" title={t("No sales yet today.")} />) : (
        <Table head={[{ label: t("Time") }, { label: t("Receipt") }, { label: t("Cashier") }, { label: t("Paid with") }, { label: t("Status") }, { label: t("Amount"), num: true }]}>
          {all.slice(0, 80).map((s) => (
            <Fragment key={s.id}>
            <tr className={cx("clickable", openId === s.id && "editing")} onClick={() => setOpenId(openId === s.id ? null : s.id)}>
              <td className="num">{localTime(s.sold_at)}</td>
              <td className="mono">{s.receipt_no ?? "—"}</td>
              <td>{s.cashier ?? "—"}</td>
              <td>{label(s.payment_method)}</td>
              <td>
                {s.status === "void" ? <Status tone="failed">{t("Void")}</Status>
                  : s.returned_total ? <Status tone="pending">{s.returned_total >= s.total ? t("Returned") : t("Part returned")}</Status>
                  : s.stock_short ? <Status tone="pending">{t("Recount")}</Status>
                  : <Status tone="success">{t("Paid")}</Status>}
              </td>
              <td className="num">{birr(s.total)}</td>
            </tr>
            {openId === s.id && (
              <tr className="edit-row"><td colSpan={6}>
                {detailError ? <Alert tone="bad">{detailError}</Alert> : !detail ? <span className="muted">{t("Loading…")}</span> : (
                  <SaleDetail sale={detail} onChanged={() => setTick((x) => x + 1)} />
                )}
              </td></tr>
            )}
            </Fragment>
          ))}
        </Table>
      )}
    </Panel>
  );
}

/** One sale from the list: what was sold, a reprint, and taking items back. */
function SaleDetail({ sale, onChanged }: { sale: ServerSale; onChanged: () => void }) {
  const t = useT();
  const r = receiptFromSale(sale, localStorage.getItem("pm.shop") ?? "");
  const lines = returnableLines(sale);
  const canReturn = sale.status !== "void" && lines.some((l) => l.left > 0);
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState<PayMethod>("cash");
  const [restock, setRestock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One id per return until it goes through: pressing Refund again after a dropped
  // connection can't take the items back twice.
  const returnId = useRef<string | undefined>(undefined);
  const picked = lines.map((l) => ({ ...l, n: Math.min(l.left, Math.max(0, Math.floor(Number(qty[l.line_no] || 0)))) })).filter((l) => l.n > 0);
  const refund = picked.reduce((s, l) => s + Math.round((l.paid * l.n) / l.units), 0);

  async function confirm() {
    setBusy(true); setError(null);
    try {
      await api(`/sales/${sale.id}/return`, { body: {
        lines: picked.map((l) => ({ line_no: l.line_no, qty_units: l.n })), reason: reason.trim(), refund_method: method, restock,
        client_uuid: (returnId.current ??= uuid()),
      } });
      returnId.current = undefined;
      setOpen(false); setQty({}); setReason("");
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sale-detail">
      <div className="sale-lines">
        {r.lines.map((l, i) => (
          <div key={i} className="rline"><span>{l.qty} × {t(l.unit)} · {l.name}</span><span className="num">{birr(l.total)}</span></div>
        ))}
        {(sale.returns ?? []).map((x) => (
          <div key={x.id} className="rline returned">
            <span>{t("Returned {time} · {why}", { time: localTime(x.returned_at), why: x.reason })}{!x.restock && ` · ${t("not put back on the shelf")}`}</span>
            <span className="num">−{birr(x.total)}</span>
          </div>
        ))}
      </div>
      {!open ? (
        <div className="row" style={{ justifyContent: "flex-end" }}>
          {canReturn && <Button size="sm" variant="ghost" icon="refresh" onClick={() => setOpen(true)}>{t("Return items")}</Button>}
          <Button size="sm" icon="receipt" onClick={() => printReceipt(r, t)}>{t("Reprint receipt")}</Button>
        </div>
      ) : (
        <div className="return-form">
          <strong>{t("What is the customer bringing back?")}</strong>
          {lines.filter((l) => l.left > 0).map((l) => (
            <label key={l.line_no} className="return-line">
              <span>{l.name} <small className="muted">({t("{n} {u} can come back", { n: l.left, u: t(l.base_unit) })})</small></span>
              <Input className="num sm" inputMode="numeric" placeholder="0" value={qty[l.line_no] ?? ""}
                onChange={(e) => setQty({ ...qty, [l.line_no]: e.target.value.replace(/\D/g, "") })} aria-label={l.name} />
            </label>
          ))}
          <Input placeholder={t("Reason (e.g. wrong size, unopened, damaged)")} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="row wrap">
            <Segmented value={method} onChange={setMethod} items={[{ id: "cash", label: t("Cash") }, { id: "telebirr", label: "Telebirr" }, { id: "cbe", label: "CBE Birr" }]} />
            <label className="print-auto"><input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} />{t("Put back on the shelf")}</label>
          </div>
          {!restock && <span className="muted" style={{ fontSize: 12.5 }}>{t("Not back on the shelf: the item is written off (damaged, opened, cold chain broken).")}</span>}
          {error && <Alert tone="bad">{error}</Alert>}
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Button size="sm" variant="ghost" onClick={() => { setOpen(false); setError(null); }}>{t("Cancel")}</Button>
            <Button size="sm" variant="primary" icon="check" disabled={busy || !picked.length || !reason.trim()} onClick={() => void confirm()}>
              {picked.length ? t("Refund ETB {v}", { v: birr(refund) }) : t("Refund")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The sale's lines in base units, with how many can still come back and what was paid for them. */
function returnableLines(sale: ServerSale) {
  const by = new Map<number, { line_no: number; name: string; base_unit: string; units: number; left: number; paid: number }>();
  for (const it of sale.items) {
    const cur = by.get(it.line_no) ?? { line_no: it.line_no, name: it.product_name, base_unit: it.base_unit ?? "pc", units: 0, left: 0, paid: 0 };
    cur.units += it.qty_units;
    cur.left += it.qty_units - (it.returned_units ?? 0);
    cur.paid += it.line_total;
    by.set(it.line_no, cur);
  }
  return [...by.values()];
}
