import type { Batch, Catalog, Product } from "../src/lib/types";

export const TODAY = "2026-12-11";

export function batch(id: number, qty: number, expiry: string | null, extra: Partial<Batch> = {}): Batch {
  return {
    id, product_id: 1, batch_no: `B${id}`, expiry_date: expiry, qty_remaining: qty, buy_price_unit: 2000,
    push_active: false, push_discount_bp: 0, expired: false, ...extra,
  };
}

/** Panadol: 1 box = 10 strips, 35.00 a strip, 320.00 a box, VAT-exempt medicine. */
export function panadol(batches: Batch[]): Product {
  return {
    id: 1, kind: "medicine", name: "Panadol 500mg", generic_name: "Paracetamol", category: null, barcode: "111",
    pack_unit: "box", base_unit: "strip", units_per_pack: 10, sell_price_unit: 3500, sell_price_pack: 32000,
    vat_rate_bp: 0, reorder_level: 5, alert_window_days: 60, requires_rx: false, batches,
    stock_units: batches.reduce((s, b) => s + b.qty_remaining, 0), expired_units: 0,
  };
}

/** Nivea lotion: sold by the piece, 900.00, cosmetic with 15 % VAT included. */
export function nivea(qty = 9): Product {
  return {
    id: 2, kind: "cosmetic", name: "Nivea Body Lotion 400ml", generic_name: null, category: null, barcode: "222",
    pack_unit: "pc", base_unit: "pc", units_per_pack: 1, sell_price_unit: 90000, sell_price_pack: 90000,
    vat_rate_bp: 1500, reorder_level: 2, alert_window_days: 90, requires_rx: false,
    batches: [{ ...batch(20, qty, "2027-06-30"), product_id: 2, buy_price_unit: 60000 }], stock_units: qty, expired_units: 0,
  };
}

export const catalog = (products: Product[]): Catalog => ({ generated_at: `${TODAY}T08:00:00Z`, today: TODAY, products });
