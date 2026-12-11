import { describe, expect, it } from "vitest";
import { deductLocally, priceCart, sellableUnits } from "../src/lib/pricing";
import { TODAY, batch, nivea, panadol } from "./fixtures";

const map = (...ps: ReturnType<typeof panadol>[]) => new Map(ps.map((p) => [p.id, p]));

describe("counter pricing (mirrors services.record_sale)", () => {
  it("never counts expired batches as stock", () => {
    const p = panadol([batch(1, 5, "2026-12-01"), batch(2, 7, "2027-03-01")]);
    expect(sellableUnits(p, TODAY)).toBe(7);
  });

  it("sells the batch that expires first, then the next one", () => {
    const p = panadol([batch(2, 3, "2027-05-01"), batch(1, 2, "2027-01-15"), batch(3, 10, null)]);
    const t = priceCart([{ product_id: 1, sell_mode: "unit", qty: 4 }], map(p), TODAY);
    expect(t.lines[0].parts.map((x) => [x.batch?.id, x.units])).toEqual([[1, 2], [2, 2]]);
    expect(t.total).toBe(4 * 3500);
    expect(t.exempt).toBe(14000);
    expect(t.vat).toBe(0);
  });

  it("prices a whole box at the box price", () => {
    const p = panadol([batch(1, 30, "2027-01-15")]);
    const t = priceCart([{ product_id: 1, sell_mode: "pack", qty: 2 }], map(p), TODAY);
    expect(t.lines[0].units).toBe(20);
    expect(t.total).toBe(64000);
  });

  it("gives the push-to-sell discount only on units from the pushed batch", () => {
    const p = panadol([batch(1, 1, "2027-01-15", { push_active: true, push_discount_bp: 2000 }), batch(2, 10, "2027-06-01")]);
    const t = priceCart([{ product_id: 1, sell_mode: "unit", qty: 2 }], map(p), TODAY);
    expect(t.discount).toBe(700); // 20 % of one strip
    expect(t.total).toBe(7000 - 700);
  });

  it("includes VAT for cosmetics", () => {
    const t = priceCart([{ product_id: 2, sell_mode: "unit", qty: 1 }], map(nivea()), TODAY);
    expect(t.total).toBe(90000);
    expect(t.taxable).toBe(90000);
    expect(t.vat).toBe(11739);
  });

  it("flags a cart that asks for more than is in stock", () => {
    const t = priceCart([{ product_id: 2, sell_mode: "unit", qty: 10 }], map(nivea(9)), TODAY);
    expect(t.hasShort).toBe(true);
    expect(t.lines[0].short).toBe(1);
  });

  it("takes a sale off the stock on screen, first-expiry first", () => {
    const p = panadol([batch(1, 2, "2027-01-15"), batch(2, 5, "2027-05-01")]);
    const [after] = deductLocally([p], [{ product_id: 1, sell_mode: "unit", qty: 3 }], TODAY);
    expect(after.batches.map((b) => b.qty_remaining)).toEqual([0, 4]);
    expect(after.stock_units).toBe(4);
    expect(p.batches[0].qty_remaining).toBe(2); // the original is not changed
  });
});
