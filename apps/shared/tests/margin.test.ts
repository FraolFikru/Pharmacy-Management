import { describe, expect, it } from "vitest";
import { lowestPrice, marginBp, priceRows } from "../../inventory/src/lib/margin";

describe("Stock-In price check (inventory)", () => {
  it("works out the margin on the price without VAT", () => {
    expect(marginBp(3500, 3000, 0)).toBe(1429); // 14.3 %
    expect(marginBp(30000, 30000, 0)).toBe(0);
  });
  it("finds the lowest price, in 0.50 steps, that reaches the minimum margin", () => {
    for (const [cost, vat] of [[3000, 0], [61234, 1500], [99, 0]] as const) {
      const p = lowestPrice(cost, 1000, vat);
      expect(p % 50).toBe(0);
      expect(marginBp(p, cost, vat)).toBeGreaterThanOrEqual(1000);
      expect(marginBp(p - 50, cost, vat)).toBeLessThan(1000);
    }
  });
  it("checks the strip and the box separately and shows the bulk discount", () => {
    const r = priceRows({
      upp: 10, vatBp: 0, floorBp: 1000, costUnit: 3000, costPack: 30000,
      current: { unit: 3500, pack: 32000 }, editing: false, draft: { unit: "", pack: "" },
    });
    expect(r.rows.map((x) => x.status)).toEqual(["ok", "low"]); // strip 14 %, box 6 %
    expect(r.bulkSaving).toBe(3000);
    expect(r.rows[1].lowest).toBe(33350); // 300.00 / 0.9 = 333.33, rounded up to 0.50
  });
});
