import { Fragment, useEffect, useMemo, useState } from "react";
import { Icon } from "../components/Icon";
import { PriceCheck, type PriceDraft } from "../components/PriceCheck";
import { RefBadges, RefLine, RefPicker } from "../components/RefPicker";
import { Alert, Badge, Button, Empty, Field, Input, KindBadge, Panel, SearchBox, Segmented, Select, Stat, Status, Table, cx } from "../components/ui";
import { api, localDateTime, shopToday } from "../lib/api";
import { batchesLabel, useT } from "../lib/i18n";
import { birr, birr0, pct } from "../lib/money";
import { loadCatalog, send } from "../lib/live";
import { priceRows } from "../lib/margin";
import { daysUntil, sellableUnits } from "../lib/pricing";
import { useApi, useSession, useSync } from "../lib/session";
import { useUnsavedWork } from "../lib/unsaved";
import type { Batch, Product } from "../lib/types";

type Tab = "push" | "low" | "stock" | "count" | "prices" | "slow" | "efda";
interface Risk { p: Product; b: Batch; days: number; risk: number }
interface SlowRow { id: number; name: string; kind: "medicine" | "cosmetic"; stock_units: number; base_unit: string; last_sold: string | null; days_unsold: number | null }

export default function Inventory() {
  const t = useT();
  const { catalog, online } = useSync();
  const [tab, setTab] = useState<Tab>("push");
  const today = catalog && catalog.today > shopToday() ? catalog.today : shopToday();
  const products = useMemo(() => catalog?.products ?? [], [catalog]);

  const low = useMemo(
    () => products
      .map((p) => ({ p, units: sellableUnits(p, today) }))
      .filter(({ p, units }) => p.reorder_level > 0 && units <= p.reorder_level)   // watched products only
      .sort((a, b) => Number(a.units > 0) - Number(b.units > 0) || a.units / Math.max(1, a.p.reorder_level) - b.units / Math.max(1, b.p.reorder_level)),
    [products, today],
  );

  const push = useMemo(() => {
    const queue: Risk[] = [];
    const expired: Risk[] = [];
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
  const medicines = products.filter((p) => p.kind === "medicine");
  const unlinked = medicines.filter((p) => !p.reference).length;
  const outCount = low.filter((l) => l.units === 0).length;

  return (
    <div className="stack">
      {push.expired.length > 0 && (
        <Alert tone="bad" action={<button className="alert-btn" onClick={() => setTab("push")}>{t("Review")}</button>}>
          {t("{n} expired batch(es) are still on the shelf — take them off. They are never sold at the counter.", { n: push.expired.length })}
        </Alert>
      )}

      <div className="stats">
        <Stat label={t("Cash at risk")} value={<>ETB {birr0(push.risk)}</>} icon="clock" tone="warn"
          foot={t("inside each product's alert window")} delta={{ text: batchesLabel(push.queue.length), tone: "warn" }} />
        <Stat label={t("Expired — remove from shelf")} value={<>ETB {birr0(push.lost)}</>} icon="warning" tone="down" valueTone={push.lost ? "down" : undefined}
          foot={t("loss at cost")} delta={{ text: batchesLabel(push.expired.length), tone: push.expired.length ? "down" : "up" }} />
        <Stat label={t("Low / missing")} value={low.length} icon="box" tone="warn"
          foot={t("watched items at or below their alert level")} delta={{ text: t("{n} out of stock", { n: outCount }), tone: outCount ? "down" : "up" }} />
        <Stat label={t("Products in stock")} value={inStock.length} icon="pill"
          foot={t("of {n} in the catalog", { n: products.length })} />
      </div>

      <Segmented className="lg" value={tab} onChange={setTab} items={[
        { id: "push", label: `${t("Expiry & Push")} · ${push.queue.length}` },
        { id: "low", label: `${t("Low / Missing")} · ${low.length}` },
        { id: "stock", label: `${t("In stock")} · ${inStock.length}` },
        { id: "count", label: t("Stock count") },
        { id: "prices", label: t("Prices") },
        { id: "slow", label: t("Slow movers") },
        { id: "efda", label: unlinked ? `${t("EFDA list")} · ${t("{n} not linked", { n: unlinked })}` : t("EFDA list") },
      ]} />

      {tab === "push" && <PushTab queue={push.queue} expired={push.expired} online={online} />}
      {tab === "low" && <LowTab rows={low} products={products} today={today} online={online} />}
      {tab === "stock" && <StockTab products={inStock} today={today} />}
      {tab === "count" && <CountTab products={products} online={online} />}
      {tab === "prices" && <PricesTab products={products} online={online} />}
      {tab === "slow" && <SlowTab online={online} />}
      {tab === "efda" && <EfdaTab medicines={medicines} online={online} />}
    </div>
  );
}

function PushTab({ queue, expired, online }: { queue: Risk[]; expired: Risk[]; online: boolean }) {
  const t = useT();
  const { can } = useSession();
  const [cap, setCap] = useState(2000);
  const [local, setLocal] = useState<Record<number, { active: boolean; bp: number }>>({});
  const [windows, setWindows] = useState<Record<number, string>>({});
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (online) api<{ settings: Record<string, string> }>("/settings").then((d) => setCap(Number(d.settings.max_staff_push_discount_bp))).catch(() => undefined);
  }, [online]);
  const maxBp = can("margin.override") ? 5000 : cap;
  const chips = [0, 500, 1000, 1500, 2000, 3000, 5000].filter((x) => x <= maxBp);

  async function setPush(b: Batch, p: Product, active: boolean, bp: number) {
    setLocal((s) => ({ ...s, [b.id]: { active, bp } }));
    setErr(null);
    try {
      await send("push", { batch_id: b.id, active, discount_bp: active ? bp : 0 });
    } catch (e) {
      setLocal((s) => { const n = { ...s }; delete n[b.id]; return n; });
      setErr(t("{name} was not changed: {why}", { name: p.name, why: (e as Error).message }));
    }
  }
  async function saveWindow(p: Product) {
    const days = Number(windows[p.id]);
    if (!days || days < 1) return;
    setErr(null);
    try {
      await send("product_update", { product_id: p.id, changes: { alert_window_days: days } });
      setWindows((w) => { const n = { ...w }; delete n[p.id]; return n; });
    } catch (e) {
      setErr(t("{name} was not changed: {why}", { name: p.name, why: (e as Error).message }));
    }
  }

  return (
    <div className="stack">
      {err && <Alert tone="bad">{err}</Alert>}
      <Panel title={t("Push-to-Sell queue")} icon="tag" sub={t("Ranked by cash at risk (quantity left × buy price). Each product has its own alert window — shorten it for fast movers.")}>
        {queue.length === 0 ? <Empty icon="check" title={t("Nothing is inside its expiry alert window.")} /> : (
          <Table head={[{ label: t("Product / batch") }, { label: t("Expires") }, { label: t("Left"), num: true }, { label: t("Cash at risk"), num: true }, { label: t("Alert window") }, { label: t("Push at counter") }]}>
            {queue.map(({ p, b, days, risk }) => {
              const st = local[b.id] ?? { active: b.push_active, bp: b.push_discount_bp };
              const dirty = windows[p.id] !== undefined && Number(windows[p.id]) !== p.alert_window_days;
              return (
                <tr key={b.id} className={cx(st.active && "pushed")}>
                  <td>
                    <div className="cell-title">{p.name}</div>
                    <div className="cell-sub"><KindBadge kind={p.kind} /><span className="mono">{b.batch_no}</span></div>
                  </td>
                  <td className="nowrap">
                    <div className="num">{b.expiry_date}</div>
                    <Status tone={days <= 30 ? "failed" : days <= 60 ? "pending" : "neutral"}>{t("{n} days", { n: days })}</Status>
                  </td>
                  <td className="num nowrap">{b.qty_remaining} {t(p.base_unit)}</td>
                  <td className="num nowrap" style={{ fontWeight: 500 }}>{birr(risk)}</td>
                  <td>
                    <div className="row">
                      <Input className="sm num" style={{ width: 64 }} inputMode="numeric" value={windows[p.id] ?? String(p.alert_window_days)}
                        onChange={(e) => setWindows((w) => ({ ...w, [p.id]: e.target.value.replace(/\D/g, "") }))} aria-label={t("Alert window")} />
                      <span className="faint">{t("days")}</span>
                      {dirty && <Button size="sm" onClick={() => void saveWindow(p)}>{t("Save")}</Button>}
                    </div>
                  </td>
                  <td>
                    <div className="push-cell">
                      <label className="switch" title={t("Push this batch")}>
                        <input type="checkbox" checked={st.active} onChange={() => void setPush(b, p, !st.active, st.active ? 0 : st.bp)} />
                        <span />
                      </label>
                      {st.active && (
                        <span className="chips">
                          {chips.map((bp) => (
                            <button key={bp} className={cx("chip", st.bp === bp && "active")} onClick={() => void setPush(b, p, true, bp)}>
                              {bp ? `−${pct(bp)}` : t("No discount")}
                            </button>
                          ))}
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Panel>

      {expired.length > 0 && (
        <Panel title={t("Expired — take off the shelf")} icon="warning" className="warn-head">
          <Table head={[{ label: t("Product") }, { label: t("Batch") }, { label: t("Expired") }, { label: t("Qty"), num: true }, { label: t("Loss at cost"), num: true }]}>
            {expired.map(({ p, b, days, risk }) => (
              <tr key={b.id}>
                <td className="cell-title">{p.name}</td>
                <td className="mono">{b.batch_no}</td>
                <td><Status tone="failed">{b.expiry_date} · {t("{n}d ago", { n: -days })}</Status></td>
                <td className="num">{b.qty_remaining} {t(p.base_unit)}</td>
                <td className="num">{birr(risk)}</td>
              </tr>
            ))}
          </Table>
        </Panel>
      )}
    </div>
  );
}

function LowTab({ rows, products, today, online }: { rows: { p: Product; units: number }[]; products: Product[]; today: string; online: boolean }) {
  const t = useT();
  const { can } = useSession();
  const canEdit = online && can("product.edit_basic");
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function setLevel(p: Product, level: number) {
    setBusy(p.id); setErr(null);
    try {
      await send("product_update", { product_id: p.id, changes: { reorder_level: level } });
      await loadCatalog();
    } catch (e) {
      setErr(t("{name} was not changed: {why}", { name: p.name, why: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  }
  const [copied, setCopied] = useState(false);
  const order = (p: Product, units: number) => Math.ceil(Math.max(p.reorder_level * 2 - units, p.units_per_pack) / p.units_per_pack);
  const text = useMemo(() => {
    const lines = rows.map(({ p, units }, i) =>
      `${i + 1}. ${p.name}${p.generic_name && p.generic_name !== p.name ? ` (${p.generic_name})` : ""} — ${order(p, units)} ${p.pack_unit}  [have ${units} ${p.base_unit}]`);
    return [`Order — ${shopToday()}`, "", ...lines].join("\n");
  }, [rows]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt(t("Copy the order list"), text);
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
    <div className="stack">
    {err && <Alert tone="bad">{err}</Alert>}
    <div className="two-col">
      <Panel title={t("Low stock warning")} icon="warning" className="warn-head"
        sub={t("{n} watched items at or below their alert level", { n: rows.length })}>
        {rows.length === 0 ? <Empty icon="check" title={t("Nothing you watch is low.")}>{t("Only products you pick in “Products to watch” below show here.")}</Empty> : (
          <ul className="low-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))" }}>
            {rows.map(({ p, units }) => {
              const lvl = units === 0 ? "out" : units <= p.reorder_level / 2 ? "critical" : "low";
              const fill = Math.min(100, Math.round((units / Math.max(1, p.reorder_level)) * 100));
              return (
                <li key={p.id} className={cx("low-item", `lvl-${lvl}`)}>
                  <div className="low-top">
                    <strong title={p.name}>{p.name}</strong>
                    <Badge tone={lvl === "low" ? "warn" : "down"}>{t(lvl === "out" ? "Out of stock" : lvl === "critical" ? "Critical" : "Low")}</Badge>
                  </div>
                  <div className="low-qty"><span className="num">{units} {t(p.base_unit)}</span><small>/ {t("reorder at {n}", { n: p.reorder_level })}</small></div>
                  <div className="low-track"><i style={{ width: `${fill}%` }} /></div>
                  <span className="low-sugg">{t("Order about {n} {u}", { n: order(p, units), u: t(p.pack_unit) })}</span>
                  {canEdit && (
                    <button className="low-unwatch" disabled={busy === p.id} onClick={() => void setLevel(p, 0)}>
                      <Icon name="x" />{t("Stop watching")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
      <Panel title={t("Supplier order list")} icon="file" tools={
        <>
          <Button size="sm" icon={copied ? "check" : "copy"} onClick={() => void copy()} disabled={!rows.length}>{copied ? t("Copied") : t("Copy")}</Button>
          <Button size="sm" icon="download" onClick={() => void downloadCsv()} disabled={!online || !rows.length}>CSV</Button>
        </>
      }>
        <pre className="order-text">{text}</pre>
        <p className="fine-print">{t("Paste into Telegram or SMS to your supplier.")}</p>
      </Panel>
    </div>
    <WatchList products={products} today={today} canEdit={canEdit} busy={busy} onSave={setLevel} />
    </div>
  );
}

/**
 * The owner picks which products to watch for low stock, and at what level.
 * A product with no level (0) is never listed as low or missing and never alerts.
 */
function WatchList({ products, today, canEdit, busy, onSave }: {
  products: Product[]; today: string; canEdit: boolean; busy: number | null; onSave: (p: Product, level: number) => Promise<void>;
}) {
  const t = useT();
  const [show, setShow] = useState<"watched" | "not">("watched");
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState<Record<number, string>>({});
  const watched = products.filter((p) => p.reorder_level > 0);
  const rows = (show === "watched" ? watched : products.filter((p) => p.reorder_level === 0))
    .filter((p) => !q || `${p.name} ${p.generic_name ?? ""}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));

  async function save(p: Product) {
    const v = Number(draft[p.id] ?? p.reorder_level) || 0;
    await onSave(p, v);
    setDraft((d) => { const n = { ...d }; delete n[p.id]; return n; });
  }

  return (
    <Panel title={t("Products to watch")} icon="bell"
      sub={t("Pick the products you want low-stock alerts for, and the level to be warned at. Products you don't watch never show as low or missing.")}
      tools={<SearchBox placeholder={t("Filter…")} value={q} onChange={(e) => setQ(e.target.value)} />}>
      <div className="stack">
        <Segmented value={show} onChange={setShow} items={[
          { id: "watched", label: `${t("Watched")} · ${watched.length}` },
          { id: "not", label: `${t("Not watched")} · ${products.length - watched.length}` },
        ]} />
        {rows.length === 0 ? (
          <Empty icon="bell" title={show === "watched" ? t("You're not watching any product yet.") : t("Every product is watched.")}>
            {show === "watched" && t("Open “Not watched”, type a level next to a product and tap Watch.")}
          </Empty>
        ) : (
          <Table head={[{ label: t("Product") }, { label: t("In stock"), num: true }, { label: t("Alert when at or below") }, { label: "" }]}>
            {rows.map((p) => {
              const units = sellableUnits(p, today);
              const value = draft[p.id] ?? (p.reorder_level > 0 ? String(p.reorder_level) : "");
              const level = Number(value) || 0;
              const changed = level !== p.reorder_level;
              return (
                <tr key={p.id}>
                  <td>
                    <div className="cell-title">{p.name}</div>
                    <div className="cell-sub"><KindBadge kind={p.kind} />{p.generic_name && <span>{p.generic_name}</span>}</div>
                  </td>
                  <td className="num nowrap">{units} {t(p.base_unit)}</td>
                  <td>
                    <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                      <Input className="sm num watch-input" inputMode="numeric" disabled={!canEdit} placeholder={p.units_per_pack > 1 ? String(p.units_per_pack) : "5"}
                        aria-label={t("Alert level for {name}", { name: p.name })} value={value}
                        onChange={(e) => setDraft((d) => ({ ...d, [p.id]: e.target.value.replace(/\D/g, "") }))}
                        onKeyDown={(e) => e.key === "Enter" && changed && level > 0 && void save(p)} />
                      <span className="muted">{t(p.base_unit)}</span>
                    </div>
                  </td>
                  <td style={{ textAlign: "right" }} className="nowrap">
                    {canEdit && (p.reorder_level === 0 ? (
                      <Button size="sm" icon="bell" disabled={busy === p.id || level === 0} onClick={() => void save(p)}>{t("Watch")}</Button>
                    ) : (
                      <div className="row" style={{ gap: 6, justifyContent: "flex-end", flexWrap: "nowrap" }}>
                        {changed && level > 0 && <Button size="sm" variant="primary" icon="check" disabled={busy === p.id} onClick={() => void save(p)}>{t("Save")}</Button>}
                        <Button size="sm" variant="ghost" icon="x" disabled={busy === p.id} onClick={() => void onSave(p, 0)}>{t("Stop watching")}</Button>
                      </div>
                    ))}
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </div>
    </Panel>
  );
}

function StockTab({ products, today }: { products: Product[]; today: string }) {
  const t = useT();
  const [q, setQ] = useState("");
  const rows = products.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()) || p.generic_name?.toLowerCase().includes(q.toLowerCase()));
  return (
    <Panel title={t("In stock")} icon="box" tools={<SearchBox placeholder={t("Filter…")} value={q} onChange={(e) => setQ(e.target.value)} />}>
      <Table head={[{ label: t("Product") }, { label: t("Kind") }, { label: t("Stock"), num: true }, { label: t("Batches (first to expire first)") }, { label: t("Sell price"), num: true }]}>
        {rows.map((p) => {
          const units = sellableUnits(p, today);
          return (
            <tr key={p.id}>
              <td><div className="cell-title">{p.name}</div><div className="cell-sub">{p.generic_name ?? p.category}</div></td>
              <td><KindBadge kind={p.kind} /></td>
              <td className="num nowrap">
                {units} {t(p.base_unit)}
                {p.units_per_pack > 1 && <div className="cell-sub" style={{ justifyContent: "flex-end" }}>{Math.floor(units / p.units_per_pack)} {t(p.pack_unit)} + {units % p.units_per_pack}</div>}
              </td>
              <td className="cell-sub" style={{ display: "table-cell" }}>
                {p.batches.filter((b) => !b.expired).map((b) => (
                  <div key={b.id} className="row" style={{ gap: 6 }}>
                    <span className="mono">{b.batch_no}</span> · {b.qty_remaining} · {t("exp {d}", { d: b.expiry_date ?? "—" })}
                    {b.push_active && <Badge tone="push">{t("Push")}</Badge>}
                  </div>
                ))}
              </td>
              <td className="num nowrap">{birr(p.sell_price_unit)}{p.units_per_pack > 1 && <div className="cell-sub" style={{ justifyContent: "flex-end" }}>{birr(p.sell_price_pack)} / {t(p.pack_unit)}</div>}</td>
            </tr>
          );
        })}
      </Table>
    </Panel>
  );
}

/** The newest batch's buy cost for one strip (base unit), or NaN when nothing is in stock. */
const lastCost = (p: Product) => {
  const b = p.batches.reduce<Batch | null>((m, x) => (!m || x.id > m.id ? x : m), null);
  return b ? b.buy_price_unit : NaN;
};
const plain = (santim: number) => (santim / 100).toFixed(2);

/**
 * Shelf prices outside a delivery: the owner (or staff, above the minimum
 * margin) changes the strip and box price here. Same price check as Stock-In.
 */
function PricesTab({ products, online }: { products: Product[]; online: boolean }) {
  const t = useT();
  const { can } = useSession();
  const canOverride = can("margin.override");
  const [floorBp, setFloorBp] = useState(1000);
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "low">("all");
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<PriceDraft>({ unit: "", pack: "" });
  const [uppDraft, setUppDraft] = useState(""); // strips (or pieces) in one box, as counted
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  useEffect(() => {
    if (online) api<{ settings: Record<string, string> }>("/settings").then((d) => setFloorBp(Number(d.settings.min_margin_bp))).catch(() => undefined);
  }, [online]);

  const rows = useMemo(() => products.map((p) => {
    const cost = lastCost(p);
    const check = priceRows({
      upp: p.units_per_pack, vatBp: p.vat_rate_bp, floorBp, costUnit: cost, costPack: cost * p.units_per_pack,
      current: { unit: p.sell_price_unit, pack: p.sell_price_pack }, editing: false, draft: { unit: "", pack: "" },
    });
    return { p, cost, check, low: check.rows.some((r) => r.status === "low" || r.status === "loss") };
  }), [products, floorBp]);
  const lowCount = rows.filter((r) => r.low).length;
  const shown = rows
    .filter((r) => show === "all" || r.low)
    .filter((r) => !q || `${r.p.name} ${r.p.generic_name ?? ""}`.toLowerCase().includes(q.toLowerCase()));

  function edit(p: Product) {
    setEditing(p.id);
    setMsg(null);
    setDraft({ unit: plain(p.sell_price_unit), pack: p.units_per_pack > 1 ? plain(p.sell_price_pack) : "" });
    setUppDraft(String(p.units_per_pack));
  }

  async function save(p: Product, check: ReturnType<typeof priceRows>, upp: number) {
    const changes: Record<string, number> = {};
    if (upp !== p.units_per_pack) changes.units_per_pack = upp;
    if (check.unit !== p.sell_price_unit) changes.sell_price_unit = check.unit;
    if (upp > 1 && check.pack !== p.sell_price_pack) changes.sell_price_pack = check.pack;
    if (upp === 1 && p.sell_price_pack !== check.unit) changes.sell_price_pack = check.unit; // no box any more: one price
    if (!Object.keys(changes).length) { setEditing(null); return; }
    setSaving(true); setMsg(null);
    try {
      await send("product_update", { product_id: p.id, changes });
      setEditing(null);
      setMsg({ tone: "ok", text: t("{name}: new prices saved. The counter uses them right away.", { name: p.name }) });
    } catch (e) {
      setMsg({ tone: "bad", text: t("{name} was not changed: {why}", { name: p.name, why: (e as Error).message }) });
    } finally {
      setSaving(false);
    }
  }

  const cell = (r: ReturnType<typeof priceRows>["rows"][number] | undefined, unit: string) => !r ? <span className="faint">—</span> : (
    <div className="price-cell">
      <span className="num">{birr(r.price)} <small className="faint">/ {t(unit)}</small></span>
      {r.marginBp !== null && (
        <span className={cx("margin-tag", r.status === "ok" ? "ok" : r.status === "low" ? "low" : "bad")}>
          {r.status !== "ok" && <Icon name="warning" />}{(r.marginBp / 100).toFixed(1)}%
        </span>
      )}
    </div>
  );

  return (
    <Panel title={t("Shelf prices")} icon="tag"
      sub={t("Margins use the cost of the newest stock on the shelf. A box can be sold cheaper than its strips — each has its own margin. \"Change\" also fixes how many strips are in one box. Prices for a new delivery can also be changed in Stock-In.")}
      tools={<SearchBox placeholder={t("Filter…")} value={q} onChange={(e) => setQ(e.target.value)} />}>
      <div className="stack">
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Segmented value={show} onChange={setShow} items={[
          { id: "all", label: `${t("All products")} · ${rows.length}` },
          { id: "low", label: `${t("Below {m}% margin", { m: floorBp / 100 })} · ${lowCount}` },
        ]} />
        {shown.length === 0 ? <Empty icon="check" title={show === "low" ? t("Every price is above the minimum margin.") : t("Nothing here.")} /> : (
          <Table head={[{ label: t("Product") }, { label: t("Cost (newest stock)"), num: true }, { label: t("Price · margin"), num: true }, { label: t("Pack price · margin"), num: true }, { label: "" }]}>
            {shown.map(({ p, cost, check }) => {
              const open = editing === p.id;
              const upp = open ? Number(uppDraft) || 0 : p.units_per_pack;
              const uppChanged = open && upp !== p.units_per_pack;
              const live = open ? priceRows({
                upp: Math.max(1, upp), vatBp: p.vat_rate_bp, floorBp, costUnit: cost, costPack: cost * Math.max(1, upp),
                current: { unit: p.sell_price_unit, pack: p.sell_price_pack }, editing: true, draft,
              }) : null;
              const changed = !!live && (live.anyChanged || uppChanged);
              const blocked = changed && !canOverride && !!live && live.rows.some((r) => r.status === "low" || r.status === "loss");
              const invalid = !!live && (upp < 1 || !(live.unit > 0) || (upp > 1 && !(live.pack > 0)));
              return (
                <Fragment key={p.id}>
                  <tr className={cx(open && "editing")}>
                    <td>
                      <div className="cell-title">{p.name}</div>
                      <div className="cell-sub"><KindBadge kind={p.kind} />{p.units_per_pack > 1 && <span>{t("1 {pack} = {n} {unit}", { pack: t(p.pack_unit), n: p.units_per_pack, unit: t(p.base_unit) })}</span>}</div>
                    </td>
                    <td className="num nowrap">
                      {Number.isFinite(cost) ? <>{birr(cost)}<div className="cell-sub" style={{ justifyContent: "flex-end" }}>/ {t(p.base_unit)}</div></> : <span className="faint" title={t("No stock on the shelf")}>—</span>}
                    </td>
                    <td className="num">{cell(check.rows[0], p.base_unit)}</td>
                    <td className="num">{p.units_per_pack > 1 ? cell(check.rows[1], p.pack_unit) : <span className="faint">—</span>}</td>
                    <td style={{ textAlign: "right" }}>
                      {!open && <Button size="sm" icon="pencil" disabled={!online || (editing !== null && !open)} onClick={() => edit(p)}>{t("Change")}</Button>}
                    </td>
                  </tr>
                  {open && live && (
                    <tr className="edit-row">
                      <td colSpan={5}>
                        <div className="stack tight">
                          <div className="row wrap upp-row">
                            <Field label={t("{u} in one {p}", { u: t(p.base_unit), p: t(p.pack_unit) })}
                              hint={uppChanged ? t("Was {n}. Stock stays the same number of {u}; only boxes and the box price change.", { n: p.units_per_pack, u: t(p.base_unit) }) : t("Count them in one box. 1 if it is sold only whole.")}>
                              <Input className="num sm upp-input" inputMode="numeric" value={uppDraft} onChange={(e) => setUppDraft(e.target.value.replace(/\D/g, ""))} />
                            </Field>
                          </div>
                          <PriceCheck rows={live.rows} upp={Math.max(1, upp)} baseUnit={p.base_unit} packUnit={p.pack_unit} vatBp={p.vat_rate_bp}
                            floorBp={floorBp} editing canOverride={canOverride} draft={draft} onDraft={setDraft}
                            current={{ unit: p.sell_price_unit, pack: p.sell_price_pack }} bulkSaving={live.bulkSaving} />
                          {blocked && <p className="field-error">{t("A new price is below the {m}% minimum. Raise it, or ask the owner to set it.", { m: floorBp / 100 })}</p>}
                          <div className="row" style={{ justifyContent: "flex-end" }}>
                            <Button variant="ghost" onClick={() => setEditing(null)}>{t("Cancel")}</Button>
                            <Button variant="primary" icon="check" disabled={saving || blocked || invalid || !changed} onClick={() => void save(p, live, upp)}>{t("Save")}</Button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </Table>
        )}
      </div>
    </Panel>
  );
}

interface CountBatch { id: number; batch_no: string; expiry_date: string | null; qty_remaining: number; buy_price_unit: number; expired: boolean }
interface Adjustment {
  id: number; product_name: string; base_unit: string; batch_no: string | null; expiry_date: string | null; qty_before: number;
  qty_after: number; diff: number; cost: number; reason: string; note: string | null; by_name: string | null; created_at: string;
}
const REASONS: { id: string; label: string }[] = [
  { id: "count", label: "Stock count" }, { id: "damaged", label: "Damaged" }, { id: "expired", label: "Expired, taken off the shelf" },
  { id: "lost", label: "Lost or stolen" }, { id: "found", label: "Found" }, { id: "other", label: "Other" },
];

/**
 * Stock count: count a product on the shelf, batch by batch. Every difference
 * is recorded with a reason, its value at cost, who counted and when.
 */
function CountTab({ products, online }: { products: Product[]; online: boolean }) {
  const t = useT();
  const { lastSync } = useSync();
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<Product | null>(null);
  const [batches, setBatches] = useState<CountBatch[] | null>(null);
  const [counted, setCounted] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("count");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [tick, setTick] = useState(0);
  const history = useApi<{ rows: Adjustment[]; totals: { count: number; lost: number; found: number; net: number } }>(
    online ? "/stock-adjustments" : null, [lastSync, tick]);
  useUnsavedWork("stock-count", !!pick && Object.keys(counted).length > 0);

  useEffect(() => {
    setBatches(null); setCounted({});
    if (!pick || !online) return;
    api<{ batches: CountBatch[] }>(`/products/${pick.id}/batches`).then((d) => setBatches(d.batches)).catch((e: Error) => setMsg({ tone: "bad", text: e.message }));
  }, [pick, online, tick]);

  const matches = q.trim()
    ? products.filter((p) => `${p.name} ${p.generic_name ?? ""} ${p.barcode ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8)
    : [];
  const rows = (batches ?? []).map((b) => {
    const raw = counted[b.id];
    const n = raw === undefined || raw === "" ? b.qty_remaining : Math.max(0, Math.floor(Number(raw)));
    return { b, n, diff: n - b.qty_remaining, value: (n - b.qty_remaining) * b.buy_price_unit };
  });
  const changed = rows.filter((r) => r.diff !== 0);
  const value = changed.reduce((s, r) => s + r.value, 0);

  async function save() {
    if (!pick || !changed.length) return;
    setBusy(true); setMsg(null);
    try {
      await api(`/products/${pick.id}/count`, { body: { counts: changed.map((r) => ({ batch_id: r.b.id, qty: r.n })), reason, note: note.trim() || undefined } });
      setMsg({ tone: "ok", text: t("{name}: count saved. Difference {v} ETB at cost.", { name: pick.name, v: birr(value) }) });
      setCounted({}); setNote(""); setTick((x) => x + 1);
      void loadCatalog();
    } catch (e) {
      setMsg({ tone: "bad", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  if (!online) return <Alert tone="info">{t("Stock counts need a connection.")}</Alert>;
  const h = history.data;
  return (
    <div className="stack">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Panel title={t("Count a product")} icon="box" sub={t("Count what is on the shelf, batch by batch. Only differences are saved, with their value at the buy price.")}>
        {!pick ? (
          <div className="stack tight">
            <SearchBox placeholder={t("Search a product or scan its barcode")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
            {matches.length > 0 && (
              <ul className="pick-list">
                {matches.map((p) => (
                  <li key={p.id}><button onClick={() => { setPick(p); setQ(""); setMsg(null); }}>
                    <span><strong>{p.name}</strong> <small className="muted">{p.generic_name}</small></span>
                    <span className="muted">{t("{n} in stock", { n: p.stock_units })} {t(p.base_unit)}</span>
                  </button></li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="stack">
            <div className="picked">
              <div><strong>{pick.name}</strong><small>{pick.units_per_pack > 1 ? t("1 {pack} = {n} {unit}", { pack: t(pick.pack_unit), n: pick.units_per_pack, unit: t(pick.base_unit) }) : t("single item")} · {t("count in {u}", { u: t(pick.base_unit) })}</small></div>
              <Button size="sm" onClick={() => { setPick(null); setMsg(null); }}>{t("Change")}</Button>
            </div>
            {!batches ? <Empty icon="refresh" title={t("Loading…")} /> : batches.length === 0 ? <Empty icon="box" title={t("No batches recorded for this product yet. Receive it in Stock-In first.")} /> : (
              <Table head={[{ label: t("Batch") }, { label: t("Expiry") }, { label: t("In the system"), num: true }, { label: t("Counted"), num: true }, { label: t("Difference"), num: true }, { label: t("Value at cost"), num: true }]}>
                {rows.map(({ b, diff, value: v }) => (
                  <tr key={b.id}>
                    <td className="mono">{b.batch_no}</td>
                    <td className="nowrap">{b.expiry_date ?? "—"}{b.expired && <Badge tone="down" className="ml">{t("Expired")}</Badge>}</td>
                    <td className="num">{b.qty_remaining}</td>
                    <td className="num"><Input className="num sm count-input" inputMode="numeric" value={counted[b.id] ?? String(b.qty_remaining)}
                      onChange={(e) => setCounted({ ...counted, [b.id]: e.target.value.replace(/\D/g, "") })} aria-label={`${t("Counted")} ${b.batch_no}`} /></td>
                    <td className={cx("num", diff < 0 && "neg", diff > 0 && "pos")}>{diff > 0 ? `+${diff}` : diff || "—"}</td>
                    <td className={cx("num", v < 0 && "neg")}>{diff ? birr(v) : "—"}</td>
                  </tr>
                ))}
              </Table>
            )}
            <div className="form-grid">
              <Field label={t("Reason")}>
                <Select value={reason} onChange={(e) => setReason(e.target.value)}>
                  {REASONS.map((r) => <option key={r.id} value={r.id}>{t(r.label)}</option>)}
                </Select>
              </Field>
              <Field label={reason === "other" ? `${t("Note")} *` : t("Note")}><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("Optional")} /></Field>
            </div>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              {changed.length > 0 && <span className={cx("num", value < 0 ? "neg" : "pos")}>{t("Difference {v} ETB at cost", { v: birr(value) })}</span>}
              <Button variant="primary" icon="check" disabled={busy || !changed.length || (reason === "other" && !note.trim())} onClick={() => void save()}>{t("Save count")}</Button>
            </div>
          </div>
        )}
      </Panel>

      <Panel title={t("Count history (30 days)")} icon="clock">
        {h && (
          <div className="stats three" style={{ marginBottom: 14 }}>
            <Stat label={t("Missing (at cost)")} value={`ETB ${birr(h.totals.lost)}`} icon="warning" tone="down" valueTone={h.totals.lost ? "down" : undefined} />
            <Stat label={t("Found (at cost)")} value={`ETB ${birr(h.totals.found)}`} icon="check" tone="up" />
            <Stat label={t("Corrections")} value={String(h.totals.count)} icon="box" />
          </div>
        )}
        {!h ? <Empty icon="refresh" title={t("Loading…")} /> : h.rows.length === 0 ? <Empty icon="check" title={t("No corrections in the last 30 days.")} /> : (
          <Table head={[{ label: t("When") }, { label: t("Product") }, { label: t("Batch") }, { label: t("Change"), num: true }, { label: t("Value at cost"), num: true }, { label: t("Reason") }, { label: t("By") }]}>
            {h.rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{localDateTime(r.created_at)}</td>
                <td className="cell-title">{r.product_name}</td>
                <td className="mono">{r.batch_no ?? "—"}</td>
                <td className={cx("num nowrap", r.diff < 0 ? "neg" : "pos")}>{r.qty_before} → {r.qty_after} ({r.diff > 0 ? "+" : ""}{r.diff})</td>
                <td className={cx("num", r.cost < 0 && "neg")}>{birr(r.cost)}</td>
                <td>{t(REASONS.find((x) => x.id === r.reason)?.label ?? r.reason)}{r.note && <div className="cell-sub">{r.note}</div>}</td>
                <td>{r.by_name ?? "—"}</td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </div>
  );
}

function SlowTab({ online }: { online: boolean }) {
  const t = useT();
  const { lastSync } = useSync();
  const { data, error } = useApi<{ slow: SlowRow[]; slow_mover_days: number }>(online ? "/inventory" : null, [lastSync]);
  if (!online) return <Alert tone="info">{t("Slow movers need the sales history from the server — connect to see them.")}</Alert>;
  if (error) return <Alert tone="bad">{error}</Alert>;
  return (
    <Panel title={t("Not sold in the last {n} days", { n: data?.slow_mover_days ?? 60 })} icon="clock">
      {!data ? <Empty icon="refresh" title={t("Loading…")} /> : data.slow.length === 0 ? <Empty icon="check" title={t("No slow movers.")} /> : (
        <Table head={[{ label: t("Product") }, { label: t("Kind") }, { label: t("In stock"), num: true }, { label: t("Last sold") }]}>
          {data.slow.map((r) => (
            <tr key={r.id}>
              <td className="cell-title">{r.name}</td>
              <td><KindBadge kind={r.kind} /></td>
              <td className="num">{r.stock_units} {t(r.base_unit)}</td>
              <td>{r.last_sold ? t("{n} days ago", { n: r.days_unsold ?? 0 }) : <Status tone="pending">{t("Never sold")}</Status>}</td>
            </tr>
          ))}
        </Table>
      )}
    </Panel>
  );
}


/** Link each medicine to its entry on the EFDA List of Medicines for Community Pharmacy. */
function EfdaTab({ medicines, online }: { medicines: Product[]; online: boolean }) {
  const t = useT();
  const [show, setShow] = useState<"all" | "unlinked" | "controlled">("all");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const linked = medicines.filter((p) => p.reference).length;
  const rows = medicines
    .filter((p) => show === "all" || (show === "unlinked" ? !p.reference : p.reference?.controlled))
    .filter((p) => !q || `${p.name} ${p.generic_name ?? ""} ${p.reference?.generic ?? ""}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(!!a.reference) - Number(!!b.reference) || a.name.localeCompare(b.name));

  async function link(p: Product, referenceId: number | null) {
    setErr(null);
    try {
      await send("product_update", { product_id: p.id, changes: { reference_id: referenceId } });
      setEditing(null);
    } catch (e) {
      setErr(t("{name} was not changed: {why}", { name: p.name, why: (e as Error).message }));
    }
  }

  return (
    <Panel title={t("EFDA medicine list")} icon="shield"
      sub={t("{a} of {b} medicines are linked to the EFDA List of Medicines for Community Pharmacy (5th edition, 2021). Linking sets the category, the Access / Watch / Reserve group of antibiotics, and flags controlled medicines.", { a: linked, b: medicines.length })}
      tools={<SearchBox placeholder={t("Filter…")} value={q} onChange={(e) => setQ(e.target.value)} />}>
      <div className="stack">
        {err && <Alert tone="bad">{err}</Alert>}
        <Segmented value={show} onChange={setShow} items={[
          { id: "all", label: `${t("All medicines")} · ${medicines.length}` },
          { id: "unlinked", label: `${t("Not linked")} · ${medicines.length - linked}` },
          { id: "controlled", label: t("Controlled") },
        ]} />
        {rows.length === 0 ? <Empty icon="check" title={show === "unlinked" ? t("Every medicine is linked.") : t("Nothing here.")} /> : (
          <Table head={[{ label: t("Product") }, { label: t("On the EFDA list as") }, { label: "" }]}>
            {rows.map((p) => (
              <tr key={p.id}>
                <td>
                  <div className="cell-title">{p.name}</div>
                  <div className="cell-sub">
                    {p.generic_name ?? "—"}
                    {p.requires_rx && <Badge tone="info">Rx</Badge>}
                  </div>
                </td>
                <td style={{ minWidth: 280 }}>
                  {editing === p.id ? (
                    <RefPicker initialQuery={p.generic_name ?? p.name} onPick={(r) => void link(p, r.id)} onCancel={() => setEditing(null)} />
                  ) : p.reference ? (
                    <div className="row" style={{ gap: 8, alignItems: "flex-start" }}>
                      <RefLine r={p.reference} />
                      <span className="row" style={{ gap: 6 }}><RefBadges r={p.reference} /></span>
                    </div>
                  ) : (
                    <Status tone="pending">{t("Not linked")}</Status>
                  )}
                </td>
                <td style={{ textAlign: "right" }}>
                  {editing !== p.id && (
                    <div className="row" style={{ justifyContent: "flex-end" }}>
                      <Button size="sm" variant={p.reference ? "ghost" : undefined} icon={p.reference ? "pencil" : "plus"} disabled={!online}
                        onClick={() => setEditing(p.id)}>{p.reference ? t("Change") : t("Link")}</Button>
                      {p.reference && (
                        <Button size="sm" variant="ghost" disabled={!online} onClick={() => void link(p, null)}>{t("Unlink")}</Button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </div>
    </Panel>
  );
}
