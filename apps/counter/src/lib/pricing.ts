// GENERATED from apps/shared/src/lib/pricing.ts. Edit it there, then run: node apps/shared/sync.mjs
// Cart pricing: a mirror of services.record_sale, so the counter can price a
// sale (FEFO batch, push discount, VAT) with no connection at all.
import { bpOf, splitProportional, vatFromInclusive } from "./money";
import type { Batch, CartLine, Product } from "./types";

export interface PricedPart {
  batch: Batch | null; // null = no stock on record (offline shortfall)
  units: number;
  gross: number;
  discount: number;
  total: number;
  vat: number;
  pushed: boolean;
}

export interface PricedLine {
  line: CartLine;
  product: Product;
  units: number;
  unitPrice: number;
  parts: PricedPart[];
  gross: number;
  discount: number;
  total: number;
  vat: number;
  available: number;
  short: number;
}

export interface CartTotals {
  lines: PricedLine[];
  exempt: number;
  taxable: number;
  vat: number;
  discount: number;
  total: number;
  hasShort: boolean;
}

export function sellableBatches(p: Product, today: string): Batch[] {
  return p.batches
    .filter((b) => b.qty_remaining > 0 && (!b.expiry_date || b.expiry_date >= today))
    .sort((a, b) => {
      if (!a.expiry_date !== !b.expiry_date) return a.expiry_date ? -1 : 1;
      if (a.expiry_date !== b.expiry_date) return (a.expiry_date ?? "") < (b.expiry_date ?? "") ? -1 : 1;
      return a.id - b.id;
    });
}

export function sellableUnits(p: Product, today: string) {
  return sellableBatches(p, today).reduce((s, b) => s + b.qty_remaining, 0);
}

/** The batch FEFO will sell next (used for the Push badge in search results). */
export const nextBatch = (p: Product, today: string) => sellableBatches(p, today)[0] ?? null;

export function priceLine(line: CartLine, p: Product, today: string, inclusive = true): PricedLine {
  const units = line.sell_mode === "pack" ? line.qty * p.units_per_pack : line.qty;
  const unitPrice = line.sell_mode === "pack" ? p.sell_price_pack : p.sell_price_unit;
  const gross = unitPrice * line.qty;
  const picks: { batch: Batch | null; units: number }[] = [];
  let need = units;
  for (const b of sellableBatches(p, today)) {
    if (need <= 0) break;
    const take = Math.min(need, b.qty_remaining);
    picks.push({ batch: b, units: take });
    need -= take;
  }
  if (need > 0) picks.push({ batch: null, units: need });
  const grossParts = splitProportional(gross, picks.map((x) => x.units));
  const parts: PricedPart[] = picks.map((pick, i) => {
    const pushed = !!pick.batch && pick.batch.push_active && pick.batch.push_discount_bp > 0;
    const g = grossParts[i];
    const discount = Math.min(g, pushed ? bpOf(g, pick.batch!.push_discount_bp) : 0);
    let total = g - discount;
    const vat = inclusive ? vatFromInclusive(total, p.vat_rate_bp) : bpOf(total, p.vat_rate_bp);
    if (!inclusive) total += vat;
    return { batch: pick.batch, units: pick.units, gross: g, discount, total, vat, pushed };
  });
  const sum = (k: "gross" | "discount" | "total" | "vat") => parts.reduce((s, x) => s + x[k], 0);
  return {
    line, product: p, units, unitPrice, parts,
    gross: sum("gross"), discount: sum("discount"), total: sum("total"), vat: sum("vat"),
    available: sellableUnits(p, today), short: need,
  };
}

export function priceCart(cart: CartLine[], products: Map<number, Product>, today: string): CartTotals {
  const lines = cart
    .filter((l) => products.has(l.product_id))
    .map((l) => priceLine(l, products.get(l.product_id)!, today));
  const t = { exempt: 0, taxable: 0, vat: 0, discount: 0, total: 0 };
  for (const l of lines) {
    if (l.product.vat_rate_bp > 0) t.taxable += l.total;
    else t.exempt += l.total;
    t.vat += l.vat;
    t.discount += l.discount;
    t.total += l.total;
  }
  return { lines, ...t, hasShort: lines.some((l) => l.short > 0) };
}

/** Apply a queued sale to the cached catalog so offline stock stays honest. */
export function deductLocally(products: Product[], cart: CartLine[], today: string): Product[] {
  const byId = new Map(products.map((p) => [p.id, structuredClone(p)]));
  for (const line of cart) {
    const p = byId.get(line.product_id);
    if (!p) continue;
    let need = line.sell_mode === "pack" ? line.qty * p.units_per_pack : line.qty;
    for (const b of sellableBatches(p, today)) {
      if (need <= 0) break;
      const take = Math.min(need, b.qty_remaining);
      b.qty_remaining -= take;
      need -= take;
    }
    p.stock_units = sellableUnits(p, today);
  }
  return products.map((p) => byId.get(p.id)!);
}

export function daysUntil(dateIso: string, today: string) {
  return Math.round((Date.parse(dateIso) - Date.parse(today)) / 86_400_000);
}
