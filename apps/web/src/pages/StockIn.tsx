import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, Empty, Field, Input, KindBadge, Notice, Select, cx } from "../components/ui";
import { api, shopToday } from "../lib/api";
import { birr, divRound, toSantim, vatFromInclusive } from "../lib/money";
import { enqueue } from "../lib/outbox";
import { useSession, useSync } from "../lib/session";
import type { Kind, Product } from "../lib/types";

interface Supplier { id: number; name: string }

interface NewProduct {
  kind: Kind;
  name: string;
  generic_name: string;
  barcode: string;
  units_per_pack: string;
  pack_unit: string;
  base_unit: string;
  reorder_level: string;
  alert_window_days: string;
}

interface Line {
  key: number;
  product: Product | null;
  newProduct: NewProduct | null;
  batch_no: string;
  expiry_date: string;
  qty: string;
  qty_mode: "pack" | "unit";
  buy_price: string;
  sell_price_unit: string;
  sell_price_pack: string;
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
});

export default function StockIn() {
  const { catalog, online } = useSync();
  const { can } = useSession();
  const [suppliers, setSuppliers] = useState<Supplier[]>(() => {
    try { return JSON.parse(localStorage.getItem(SUPPLIER_CACHE) ?? "[]"); } catch { return []; }
  });
  const [minMarginBp, setMinMarginBp] = useState(1000);
  const [supplier, setSupplier] = useState<string>("");
  const [newSupplier, setNewSupplier] = useState("");
  const [invoice, setInvoice] = useState("");
  const [payMethod, setPayMethod] = useState("cash");
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (!online) return;
    api<{ suppliers: Supplier[] }>("/suppliers").then((d) => {
      setSuppliers(d.suppliers);
      localStorage.setItem(SUPPLIER_CACHE, JSON.stringify(d.suppliers));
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
    if (!filled.length || problems.length || marginBlocked) return;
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
    await enqueue("stock_in", payload, `Stock-in · ${filled.length} line${filled.length > 1 ? "s" : ""} · ${birr(invoiceTotal)} ETB`);
    setDone(`Received ${filled.length} item${filled.length > 1 ? "s" : ""} (${birr(invoiceTotal)} ETB).${online ? "" : " Saved offline — will sync."}`);
    setLines([blankLine()]);
    setInvoice("");
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Card title="Delivery">
        <div className="grid gap-3 p-4 sm:grid-cols-4">
          <Field label="Supplier">
            <Select value={supplier} onChange={(e) => setSupplier(e.target.value)}>
              <option value="">— choose —</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              <option value="new">+ New supplier…</option>
            </Select>
          </Field>
          {supplier === "new" && (
            <Field label="New supplier name"><Input value={newSupplier} onChange={(e) => setNewSupplier(e.target.value)} /></Field>
          )}
          <Field label="Invoice no."><Input value={invoice} onChange={(e) => setInvoice(e.target.value)} placeholder="e.g. APW-50112" /></Field>
          <Field label="Paid with">
            <Select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
              <option value="cash">Cash</option>
              <option value="telebirr">Telebirr</option>
              <option value="cbe">CBE Birr</option>
              <option value="credit">On credit</option>
            </Select>
          </Field>
        </div>
      </Card>

      {done && <Notice tone="green">{done}</Notice>}

      {prepared.map(({ l, ...a }, idx) => (
        <Card
          key={l.key}
          title={<span className="flex items-center gap-2">Item {idx + 1}{l.product && <KindBadge kind={l.product.kind} />}{l.newProduct && <Badge tone="green">New product</Badge>}</span>}
          actions={<button className="text-xs text-slate-500 hover:text-rose-600" onClick={() => remove(l.key)}>Remove</button>}
        >
          <div className="space-y-3 p-4">
            {!l.product && !l.newProduct ? (
              <ProductPicker products={catalog?.products ?? []} onPick={(p) => set(l.key, { product: p, qty_mode: p.units_per_pack > 1 ? "pack" : "unit" })}
                onNew={(kind) => set(l.key, { newProduct: blankNew(kind), qty_mode: kind === "medicine" ? "pack" : "unit" })} />
            ) : l.product ? (
              <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
                <div>
                  <div className="font-medium">{l.product.name}</div>
                  <div className="text-xs text-slate-500">
                    {l.product.generic_name && `${l.product.generic_name} · `}
                    {l.product.units_per_pack > 1 ? `1 ${l.product.pack_unit} = ${l.product.units_per_pack} ${l.product.base_unit}` : "single item"}
                    {" · "}now {birr(l.product.sell_price_unit)} / {l.product.base_unit} · {l.product.stock_units} in stock
                  </div>
                </div>
                <button className="text-xs text-brand-700" onClick={() => set(l.key, { product: null })}>Change</button>
              </div>
            ) : (
              <NewProductForm value={l.newProduct!} onChange={(np) => set(l.key, { newProduct: np })} onCancel={() => set(l.key, { newProduct: null })} />
            )}

            {(l.product || l.newProduct) && (
              <>
                <div className="grid gap-3 sm:grid-cols-4">
                  <Field label="Batch / lot no."><Input value={l.batch_no} onChange={(e) => set(l.key, { batch_no: e.target.value })} /></Field>
                  <Field label={`Expiry date${a.kind === "medicine" ? " *" : ""}`}>
                    <Input type="date" min={shopToday()} value={l.expiry_date} onChange={(e) => set(l.key, { expiry_date: e.target.value })} />
                  </Field>
                  <Field label="Quantity" hint={a.units > 0 ? `= ${a.units} ${a.baseUnit}` : undefined}>
                    <div className="flex gap-1">
                      <Input inputMode="numeric" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value.replace(/\D/g, "") })} />
                      {a.upp > 1 && (
                        <Select className="w-28" value={l.qty_mode} onChange={(e) => set(l.key, { qty_mode: e.target.value as "pack" | "unit" })}>
                          <option value="pack">{a.packUnit}</option>
                          <option value="unit">{a.baseUnit}</option>
                        </Select>
                      )}
                    </div>
                  </Field>
                  <Field label={`Buy price per ${l.qty_mode === "pack" && a.upp > 1 ? a.packUnit : a.baseUnit} (ETB)`} hint={a.lineTotal ? `Line total ${birr(a.lineTotal)}` : undefined}>
                    <Input inputMode="decimal" value={l.buy_price} onChange={(e) => set(l.key, { buy_price: e.target.value })} />
                  </Field>
                </div>
                <div className="grid gap-3 sm:grid-cols-4">
                  <Field label={`Sell price per ${a.baseUnit} (ETB)${l.product ? " — leave blank to keep" : ""}`}>
                    <Input inputMode="decimal" placeholder={l.product ? birr(l.product.sell_price_unit) : ""} value={l.sell_price_unit} onChange={(e) => set(l.key, { sell_price_unit: e.target.value })} />
                  </Field>
                  {a.upp > 1 && (
                    <Field label={`Sell price per ${a.packUnit} (ETB)`} hint="Box price can be a little cheaper than strips">
                      <Input inputMode="decimal" placeholder={l.product ? birr(l.product.sell_price_pack) : ""} value={l.sell_price_pack} onChange={(e) => set(l.key, { sell_price_pack: e.target.value })} />
                    </Field>
                  )}
                  <div className="flex items-end sm:col-span-2">
                    {a.marginBp !== null && (
                      <div className={cx("rounded-lg px-3 py-2 text-sm", a.marginBlocked ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800")}>
                        Margin {(a.marginBp / 100).toFixed(1)}%
                        {a.kind === "cosmetic" && " after VAT"}
                        {a.marginBlocked && (can("margin.override") ? " — below your minimum" : ` — below the ${minMarginBp / 100}% minimum, ask the owner`)}
                      </div>
                    )}
                  </div>
                </div>
                {a.errors.length > 0 && (l.qty || l.buy_price || l.expiry_date || l.batch_no) && (
                  <p className="text-xs text-rose-700">{a.errors.join(" · ")}</p>
                )}
              </>
            )}
          </div>
        </Card>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="secondary" onClick={() => setLines((ls) => [...ls, blankLine()])}>+ Add another item</Button>
        <div className="flex items-center gap-4">
          <span className="text-sm text-slate-600">Invoice total <b className="text-lg tabular-nums text-slate-900">{birr(invoiceTotal)}</b> ETB</span>
          <Button size="lg" disabled={!filled.length || problems.length > 0 || marginBlocked} onClick={() => void submit()}>Receive stock</Button>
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
  const [q, setQ] = useState("");
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return products.filter((p) => p.name.toLowerCase().includes(s) || p.generic_name?.toLowerCase().includes(s) || p.barcode === s).slice(0, 8);
  }, [q, products]);
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <Input autoFocus className="flex-1" placeholder="Find product by name, generic or barcode…" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && results[0]) onPick(results[0]); }} />
        <Button variant="secondary" onClick={() => onNew("medicine")}>+ New medicine</Button>
        <Button variant="secondary" onClick={() => onNew("cosmetic")}>+ New cosmetic</Button>
      </div>
      {q && (
        <ul className="mt-2 divide-y divide-slate-100 rounded-lg ring-1 ring-slate-200">
          {results.length === 0 && <Empty>Not in the catalog — add it as a new product.</Empty>}
          {results.map((p) => (
            <li key={p.id}>
              <button className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-brand-50" onClick={() => onPick(p)}>
                <span><span className="font-medium">{p.name}</span>{p.generic_name && <span className="text-slate-500"> · {p.generic_name}</span>}</span>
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
  const set = (patch: Partial<NewProduct>) => onChange({ ...v, ...patch });
  return (
    <div className="space-y-3 rounded-lg bg-slate-50 p-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">New {v.kind} {v.kind === "cosmetic" ? "(15% VAT)" : "(VAT-exempt)"}</span>
        <button className="text-xs text-slate-500" onClick={onCancel}>Cancel</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Brand / product name *"><Input value={v.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        {v.kind === "medicine" && <Field label="Generic name"><Input value={v.generic_name} onChange={(e) => set({ generic_name: e.target.value })} /></Field>}
        <Field label="Barcode"><Input value={v.barcode} onChange={(e) => set({ barcode: e.target.value })} placeholder="Scan" /></Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-5">
        <Field label="Pack unit"><Input value={v.pack_unit} onChange={(e) => set({ pack_unit: e.target.value })} /></Field>
        <Field label="Sells by"><Input value={v.base_unit} onChange={(e) => set({ base_unit: e.target.value })} /></Field>
        <Field label={`${v.base_unit || "units"} per ${v.pack_unit || "pack"}`} hint="1 for single retail items">
          <Input inputMode="numeric" value={v.units_per_pack} onChange={(e) => set({ units_per_pack: e.target.value.replace(/\D/g, "") })} />
        </Field>
        <Field label={`Reorder at (${v.base_unit})`}><Input inputMode="numeric" value={v.reorder_level} onChange={(e) => set({ reorder_level: e.target.value.replace(/\D/g, "") })} /></Field>
        <Field label="Expiry alert (days)" hint="Shorter for fast movers"><Input inputMode="numeric" value={v.alert_window_days} onChange={(e) => set({ alert_window_days: e.target.value.replace(/\D/g, "") })} /></Field>
      </div>
    </div>
  );
}
