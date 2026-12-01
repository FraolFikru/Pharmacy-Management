import { useEffect, useMemo, useState } from "react";
import { Icon } from "../components/Icon";
import { RefBadges, RefLine, RefPicker } from "../components/RefPicker";
import { Alert, Badge, Button, Field, Input, KindBadge, Panel, SearchBox, Segmented, Select, cx } from "../components/ui";
import { api, shopToday } from "../lib/api";
import { useT } from "../lib/i18n";
import { birr, divRound, toSantim, vatFromInclusive } from "../lib/money";
import { send } from "../lib/live";
import { useSession, useSync } from "../lib/session";
import type { Kind, Product, RefMed } from "../lib/types";

interface Supplier { id: number; name: string }

interface NewProduct {
  kind: Kind; name: string; generic_name: string; barcode: string; units_per_pack: string;
  pack_unit: string; base_unit: string; reorder_level: string; alert_window_days: string;
  reference: RefMed | null; requires_rx: boolean;
}

interface Line {
  key: number; product: Product | null; newProduct: NewProduct | null;
  batch_no: string; expiry_date: string; qty: string; qty_mode: "pack" | "unit";
  buy_price: string; sell_price_unit: string; sell_price_pack: string;
}

const SUPPLIER_CACHE = "pm.suppliers";
let keySeq = 1;

const blankLine = (): Line => ({
  key: keySeq++, product: null, newProduct: null, batch_no: "", expiry_date: "", qty: "", qty_mode: "pack",
  buy_price: "", sell_price_unit: "", sell_price_pack: "",
});

const blankNew = (kind: Kind): NewProduct => ({
  kind, name: "", generic_name: "", barcode: "",
  units_per_pack: kind === "medicine" ? "10" : "1",
  pack_unit: kind === "medicine" ? "box" : "pc", base_unit: kind === "medicine" ? "strip" : "pc",
  reorder_level: kind === "medicine" ? "10" : "3", alert_window_days: kind === "medicine" ? "90" : "60",
  // ES 7085 5.1.1.1: every medicine needs a prescription unless it is over the counter.
  reference: null, requires_rx: kind === "medicine",
});

export default function StockIn() {
  const t = useT();
  const { catalog, online } = useSync();
  const { can } = useSession();
  const [suppliers, setSuppliers] = useState<Supplier[]>(() => {
    try { return JSON.parse(localStorage.getItem(SUPPLIER_CACHE) ?? "[]"); } catch { return []; }
  });
  const [minMarginBp, setMinMarginBp] = useState(1000);
  const [supplier, setSupplier] = useState("");
  const [newSupplier, setNewSupplier] = useState("");
  const [invoice, setInvoice] = useState("");
  const [payMethod, setPayMethod] = useState("cash");
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [done, setDone] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!online) return;
    api<{ suppliers: Supplier[] }>("/suppliers").then((d) => {
      setSuppliers(d.suppliers);
      try { localStorage.setItem(SUPPLIER_CACHE, JSON.stringify(d.suppliers)); } catch { /* ignore */ }
    }).catch(() => undefined);
    api<{ settings: Record<string, string> }>("/settings")
      .then((d) => setMinMarginBp(Number(d.settings.min_margin_bp)))
      .catch(() => undefined);
  }, [online]);

  const set = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = (key: number) => setLines((ls) => (ls.length > 1 ? ls.filter((l) => l.key !== key) : [blankLine()]));

  const prepared = lines.map((l) => ({ l, ...analyse(l, minMarginBp) }));
  const filled = prepared.filter((p) => p.l.product || p.l.newProduct);
  const invoiceTotal = filled.reduce((s, p) => s + (p.lineTotal || 0), 0);
  const problems = filled.flatMap((p) => p.errors);
  const marginBlocked = !can("margin.override") && filled.some((p) => p.marginBlocked);

  async function submit() {
    if (!filled.length || problems.length || marginBlocked || sending) return;
    const payload = {
      supplier_id: supplier && supplier !== "new" ? Number(supplier) : undefined,
      supplier_name: supplier === "new" ? newSupplier : undefined,
      invoice_no: invoice || undefined,
      payment_method: payMethod,
      purchased_at: new Date().toISOString(),
      lines: filled.map(({ l }) => {
        const upp = l.product?.units_per_pack ?? Number(l.newProduct!.units_per_pack);
        const sellUnit = l.sell_price_unit ? toSantim(l.sell_price_unit) : undefined;
        const sellPack = l.sell_price_pack ? toSantim(l.sell_price_pack) : sellUnit !== undefined && upp > 1 ? sellUnit * upp : undefined;
        return {
          ...(l.product ? { product_id: l.product.id } : {
            product: {
              kind: l.newProduct!.kind, name: l.newProduct!.name.trim(), generic_name: l.newProduct!.generic_name.trim() || undefined,
              barcode: l.newProduct!.barcode.trim() || undefined, units_per_pack: upp, pack_unit: l.newProduct!.pack_unit,
              base_unit: l.newProduct!.base_unit, reorder_level: Number(l.newProduct!.reorder_level) || 0,
              alert_window_days: Number(l.newProduct!.alert_window_days) || 90, sell_price_unit: sellUnit ?? 0, sell_price_pack: sellPack ?? 0,
              requires_rx: l.newProduct!.kind === "medicine" && (l.newProduct!.requires_rx || !!l.newProduct!.reference?.controlled),
              reference_id: l.newProduct!.kind === "medicine" ? l.newProduct!.reference?.id : undefined,
            },
          }),
          batch_no: l.batch_no.trim() || undefined,
          expiry_date: l.expiry_date || undefined,
          qty: Number(l.qty),
          qty_mode: upp > 1 ? l.qty_mode : "unit",
          buy_price: toSantim(l.buy_price),
          sell_price_unit: l.product ? sellUnit : undefined,
          sell_price_pack: l.product ? sellPack : undefined,
        };
      }),
    };
    setSending(true); setFailed(null); setDone(null);
    try {
      await send("stock_in", payload);
      setDone(t("Received {n} item(s) — {amt} ETB.", { n: filled.length, amt: birr(invoiceTotal) }));
      setLines([blankLine()]);
      setInvoice("");
    } catch (e) {
      setFailed(t("The delivery was not saved: {why}", { why: (e as Error).message }));
    } finally {
      setSending(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  return (
    <div className="stack">
      <p className="page-intro">{t("Record a supplier delivery. Each item becomes a batch with its own expiry date, so the counter can sell the earliest-expiring stock first.")}</p>

      <Panel title={t("Delivery")} icon="truck">
        <div className="form-grid">
          <Field label={t("Supplier")}>
            <Select value={supplier} onChange={(e) => setSupplier(e.target.value)}>
              <option value="">{t("Choose…")}</option>
              {suppliers.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
              <option value="new">{t("+ New supplier…")}</option>
            </Select>
          </Field>
          {supplier === "new" && (
            <Field label={t("New supplier name")}><Input value={newSupplier} onChange={(e) => setNewSupplier(e.target.value)} /></Field>
          )}
          <Field label={t("Invoice no.")}><Input value={invoice} onChange={(e) => setInvoice(e.target.value)} placeholder="APW-50112" /></Field>
          <Field label={t("Paid with")}>
            <Select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
              <option value="cash">{t("Cash")}</option>
              <option value="telebirr">Telebirr</option>
              <option value="cbe">CBE Birr</option>
              <option value="credit">{t("On credit")}</option>
            </Select>
          </Field>
        </div>
      </Panel>

      {done && <Alert tone="ok">{done}</Alert>}
      {failed && <Alert tone="bad">{failed}</Alert>}

      {prepared.map(({ l, ...a }, idx) => (
        <section key={l.key} className={cx("panel line-card", a.kind === "cosmetic" && "cosmetic")}>
          <div className="panel-head">
            <h2>
              {t("Item {n}", { n: idx + 1 })}
              {l.product && <KindBadge kind={l.product.kind} />}
              {l.newProduct && <Badge tone="up">{t("New product")}</Badge>}
            </h2>
            <Button size="sm" variant="ghost" icon="x" onClick={() => remove(l.key)}>{t("Remove")}</Button>
          </div>

          {!l.product && !l.newProduct ? (
            <ProductPicker products={catalog?.products ?? []} onPick={(p) => set(l.key, { product: p, qty_mode: p.units_per_pack > 1 ? "pack" : "unit" })}
              onNew={(kind) => set(l.key, { newProduct: blankNew(kind), qty_mode: kind === "medicine" ? "pack" : "unit" })} />
          ) : l.product ? (
            <div className="picked">
              <div>
                <strong>{l.product.name}</strong>
                <small>
                  {l.product.generic_name && `${l.product.generic_name} · `}
                  {l.product.units_per_pack > 1 ? t("1 {pack} = {n} {unit}", { pack: t(l.product.pack_unit), n: l.product.units_per_pack, unit: t(l.product.base_unit) }) : t("single item")}
                  {" · "}{t("now {p} / {u}", { p: birr(l.product.sell_price_unit), u: t(l.product.base_unit) })}{" · "}{t("{n} in stock", { n: l.product.stock_units })}
                </small>
              </div>
              <Button size="sm" onClick={() => set(l.key, { product: null })}>{t("Change")}</Button>
            </div>
          ) : (
            <NewProductForm value={l.newProduct!} onChange={(np) => set(l.key, { newProduct: np })} onCancel={() => set(l.key, { newProduct: null })} />
          )}

          {(l.product || l.newProduct) && (
            <div className="stack tight">
              <div className="form-grid">
                <Field label={t("Batch / lot no.")}><Input value={l.batch_no} onChange={(e) => set(l.key, { batch_no: e.target.value })} /></Field>
                <Field label={a.kind === "medicine" ? `${t("Expiry date")} *` : t("Expiry date")}>
                  <Input type="date" min={shopToday()} value={l.expiry_date} onChange={(e) => set(l.key, { expiry_date: e.target.value })} />
                </Field>
                <Field label={t("Quantity")} hint={a.units > 0 ? `= ${a.units} ${t(a.baseUnit)}` : undefined}>
                  <div className="row">
                    <Input className="num" inputMode="numeric" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value.replace(/\D/g, "") })} />
                    {a.upp > 1 && (
                      <Segmented value={l.qty_mode} onChange={(m) => set(l.key, { qty_mode: m })}
                        items={[{ id: "pack", label: t(a.packUnit) }, { id: "unit", label: t(a.baseUnit) }]} />
                    )}
                  </div>
                </Field>
                <Field label={t("Buy price per {u} (ETB)", { u: t(l.qty_mode === "pack" && a.upp > 1 ? a.packUnit : a.baseUnit) })} hint={a.lineTotal ? t("Line total {v}", { v: birr(a.lineTotal) }) : undefined}>
                  <Input className="num" inputMode="decimal" value={l.buy_price} onChange={(e) => set(l.key, { buy_price: e.target.value })} />
                </Field>
              </div>
              <div className="form-grid">
                <Field label={t("Sell price per {u} (ETB)", { u: t(a.baseUnit) })} hint={l.product ? t("Leave blank to keep the current price") : undefined}>
                  <Input className="num" inputMode="decimal" placeholder={l.product ? birr(l.product.sell_price_unit) : ""} value={l.sell_price_unit} onChange={(e) => set(l.key, { sell_price_unit: e.target.value })} />
                </Field>
                {a.upp > 1 && (
                  <Field label={t("Sell price per {u} (ETB)", { u: t(a.packUnit) })} hint={t("A box can be a little cheaper than its strips")}>
                    <Input className="num" inputMode="decimal" placeholder={l.product ? birr(l.product.sell_price_pack) : ""} value={l.sell_price_pack} onChange={(e) => set(l.key, { sell_price_pack: e.target.value })} />
                  </Field>
                )}
                <div className="field" style={{ justifyContent: "flex-end" }}>
                  {a.marginBp !== null && (
                    <span className={cx("margin-pill", a.marginBlocked ? "bad" : "ok")}>
                      <Icon name={a.marginBlocked ? "warning" : "trend-up"} />
                      {t("Margin {m}%", { m: (a.marginBp / 100).toFixed(1) })}{a.kind === "cosmetic" && ` ${t("after VAT")}`}
                      {a.marginBlocked && ` · ${can("margin.override") ? t("below your minimum") : t("below the {m}% minimum — ask the owner", { m: minMarginBp / 100 })}`}
                    </span>
                  )}
                </div>
              </div>
              {a.errors.length > 0 && (l.qty || l.buy_price || l.expiry_date || l.batch_no) && (
                <p className="field-error">{a.errors.map((e) => t(e)).join(" · ")}</p>
              )}
            </div>
          )}
        </section>
      ))}

      <div className="sticky-foot">
        <Button icon="plus" onClick={() => setLines((ls) => [...ls, blankLine()])}>{t("Add another item")}</Button>
        <div className="row">
          <span className="muted">{t("Invoice total")}</span>
          <strong className="num" style={{ fontSize: 18 }}>ETB {birr(invoiceTotal)}</strong>
          <Button variant="primary" size="lg" icon="check" disabled={!filled.length || problems.length > 0 || marginBlocked || sending} onClick={() => void submit()}>
            {t("Receive stock")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function analyse(l: Line, minMarginBp: number) {
  const kind: Kind = l.product?.kind ?? l.newProduct?.kind ?? "medicine";
  const upp = l.product?.units_per_pack ?? Math.max(1, Number(l.newProduct?.units_per_pack) || 1);
  const baseUnit = l.product?.base_unit ?? l.newProduct?.base_unit ?? "pc";
  const packUnit = l.product?.pack_unit ?? l.newProduct?.pack_unit ?? "pc";
  const qty = Number(l.qty) || 0;
  const mode = upp > 1 ? l.qty_mode : "unit";
  const units = mode === "pack" ? qty * upp : qty;
  const buy = toSantim(l.buy_price || "NaN");
  const buyUnit = Number.isFinite(buy) ? (mode === "pack" ? divRound(buy, upp) : buy) : NaN;
  const lineTotal = Number.isFinite(buy) ? buy * qty : 0;
  const sellUnit = l.sell_price_unit ? toSantim(l.sell_price_unit) : l.product?.sell_price_unit ?? NaN;
  const vatBp = kind === "cosmetic" ? 1500 : 0;
  let marginBp: number | null = null;
  if (Number.isFinite(sellUnit) && Number.isFinite(buyUnit) && sellUnit > 0) {
    const net = sellUnit - vatFromInclusive(sellUnit, vatBp);
    marginBp = divRound((net - buyUnit) * 10_000, net);
  }
  const settingPrice = !!l.sell_price_unit || !!l.newProduct;
  const errors: string[] = [];
  if (l.newProduct && !l.newProduct.name.trim()) errors.push("Name the new product");
  if (qty <= 0) errors.push("Enter a quantity");
  if (!Number.isFinite(buy)) errors.push("Enter the buy price");
  if (kind === "medicine" && !l.expiry_date) errors.push("Medicines need an expiry date");
  if (l.newProduct && !l.sell_price_unit) errors.push("Set a sell price");
  return { kind, upp, baseUnit, packUnit, units, lineTotal, marginBp, errors,
    marginBlocked: settingPrice && marginBp !== null && marginBp < minMarginBp };
}

function ProductPicker({ products, onPick, onNew }: { products: Product[]; onPick: (p: Product) => void; onNew: (k: Kind) => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return products.filter((p) => p.name.toLowerCase().includes(s) || p.generic_name?.toLowerCase().includes(s) || p.barcode === s).slice(0, 8);
  }, [q, products]);
  return (
    <div>
      <div className="row wrap">
        <SearchBox className="grow" autoFocus placeholder={t("Find product by name, generic or barcode…")} value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && results[0]) onPick(results[0]); }} />
        <Button icon="plus" onClick={() => onNew("medicine")}>{t("New medicine")}</Button>
        <Button icon="plus" onClick={() => onNew("cosmetic")}>{t("New cosmetic")}</Button>
      </div>
      {q && (
        <ul className="pick-list">
          {results.length === 0 && <li className="muted" style={{ padding: 10 }}>{t("Not in the catalog — add it as a new product.")}</li>}
          {results.map((p) => (
            <li key={p.id}>
              <button onClick={() => onPick(p)}>
                <span><strong style={{ fontWeight: 500 }}>{p.name}</strong>{p.generic_name && <span className="muted"> · {p.generic_name}</span>}</span>
                <KindBadge kind={p.kind} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewProductForm({ value: v, onChange, onCancel }: { value: NewProduct; onChange: (v: NewProduct) => void; onCancel: () => void }) {
  const t = useT();
  const set = (patch: Partial<NewProduct>) => onChange({ ...v, ...patch });
  return (
    <div className="picked" style={{ flexDirection: "column", alignItems: "stretch", gap: 14 }}>
      <div className="row">
        <strong className="grow">{v.kind === "medicine" ? t("New medicine (VAT-exempt)") : t("New cosmetic (15% VAT)")}</strong>
        <Button size="sm" variant="ghost" onClick={onCancel}>{t("Cancel")}</Button>
      </div>
      {v.kind === "medicine" && (
        <div className="stack tight">
          <span className="field-label">{t("Generic on the EFDA medicine list")}</span>
          {v.reference ? (
            <div className="picked">
              <div className="grow"><RefLine r={v.reference} /></div>
              <span className="row" style={{ gap: 6 }}><RefBadges r={v.reference} /></span>
              <Button size="sm" onClick={() => set({ reference: null })}>{t("Change")}</Button>
            </div>
          ) : (
            <RefPicker autoFocus={false} initialQuery={v.generic_name}
              onPick={(r) => set({ reference: r, generic_name: r.generic, requires_rx: v.requires_rx || r.controlled })} />
          )}
          {v.reference?.controlled && (
            <Alert tone="warn" icon="shield">
              {t("Controlled medicine: special prescription paper, dispensed by the technical manager, never to anyone under 18 (ES 7085, 5.1.2.15–17).")}
            </Alert>
          )}
          {!v.reference && v.name.trim() && (
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              {t("Not linked to the EFDA list. You can still save it and link it later in Inventory → EFDA list.")}
            </p>
          )}
        </div>
      )}
      <div className="form-grid">
        <Field label={`${t("Brand / product name")} *`}><Input value={v.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        {v.kind === "medicine" && <Field label={t("Generic name")}><Input value={v.generic_name} onChange={(e) => set({ generic_name: e.target.value })} /></Field>}
        <Field label={t("Barcode")}><Input value={v.barcode} onChange={(e) => set({ barcode: e.target.value })} placeholder={t("Scan")} /></Field>
      </div>
      <div className="form-grid">
        <Field label={t("Pack unit")}><Input value={v.pack_unit} onChange={(e) => set({ pack_unit: e.target.value })} /></Field>
        <Field label={t("Sells by")}><Input value={v.base_unit} onChange={(e) => set({ base_unit: e.target.value })} /></Field>
        <Field label={t("{u} per {p}", { u: t(v.base_unit || "pc"), p: t(v.pack_unit || "pc") })} hint={t("1 for single retail items")}>
          <Input className="num" inputMode="numeric" value={v.units_per_pack} onChange={(e) => set({ units_per_pack: e.target.value.replace(/\D/g, "") })} />
        </Field>
        <Field label={t("Reorder at ({u})", { u: t(v.base_unit || "pc") })}><Input className="num" inputMode="numeric" value={v.reorder_level} onChange={(e) => set({ reorder_level: e.target.value.replace(/\D/g, "") })} /></Field>
        <Field label={t("Expiry alert (days)")} hint={t("Shorter for fast movers")}><Input className="num" inputMode="numeric" value={v.alert_window_days} onChange={(e) => set({ alert_window_days: e.target.value.replace(/\D/g, "") })} /></Field>
      </div>
      {v.kind === "medicine" && (
        <label className="check-row">
          <input type="checkbox" checked={v.requires_rx || !!v.reference?.controlled} disabled={!!v.reference?.controlled}
            onChange={(e) => set({ requires_rx: e.target.checked })} />
          <span>
            <strong>{t("Needs a prescription")}</strong>
            <small>{t("Untick only for over-the-counter (OTC) medicines. The Counter reminds the pharmacist to check the Rx.")}</small>
          </span>
        </label>
      )}
    </div>
  );
}
