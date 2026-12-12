import { describe, expect, it } from "vitest";
import { priceCart } from "../src/lib/pricing";
import { receiptFromCart, receiptFromSale, receiptHtml } from "../src/lib/receipt";
import { TODAY, batch, nivea, panadol } from "./fixtures";

describe("receipts", () => {
  it("prints what was sold, VAT, the payment and the change", () => {
    const products = new Map([[1, panadol([batch(1, 30, "2027-01-15")])], [2, nivea()]]);
    const totals = priceCart([{ product_id: 1, sell_mode: "pack", qty: 1 }, { product_id: 2, sell_mode: "unit", qty: 1 }], products, TODAY);
    const r = receiptFromCart({ shop: "Betel Pharmacy", receiptNo: "R000042", at: `${TODAY}T10:05:00Z`, cashier: "Dawit",
      totals, method: "cash", tendered: 150000 });
    const html = receiptHtml(r, "80");
    expect(html).toContain("Betel Pharmacy");
    expect(html).toContain("R000042");
    expect(html).toContain("1 × box");
    expect(html).toContain("1,220.00"); // 320 + 900
    expect(html).toContain("117.39"); // VAT in the lotion
    expect(html).toContain("280.00"); // change from 1,500.00
    expect(html).toContain("width: 72mm");
    expect(html).not.toContain("auto;"); // no page size Chrome would ignore: the printer's roll sets the length
  });

  it("an offline sale says it has no number yet", () => {
    const totals = priceCart([{ product_id: 2, sell_mode: "unit", qty: 1 }], new Map([[2, nivea()]]), TODAY);
    const html = receiptHtml(receiptFromCart({ shop: "", receiptNo: null, offlineRef: "AB12CD34", at: `${TODAY}T10:05:00Z`,
      cashier: "", totals, method: "telebirr" }), "58");
    expect(html).toContain("Offline sale AB12CD34");
    expect(html).toContain("Telebirr");
    expect(html).toContain("width: 48mm");
  });

  it("a reprint joins a line that was taken from two batches", () => {
    const r = receiptFromSale({
      id: 7, receipt_no: "R000007", sold_at: `${TODAY}T09:00:00Z`, cashier: "Hana", total: 64000, vat_total: 0,
      discount_total: 0, exempt_total: 64000, taxable_total: 0, status: "completed",
      items: [
        { line_no: 1, product_name: "Panadol 500mg", sell_mode: "pack", qty_units: 12, line_total: 38400, discount: 0, vat_rate_bp: 0, vat_amount: 0, units_per_pack: 10, pack_unit: "box", base_unit: "strip" },
        { line_no: 1, product_name: "Panadol 500mg", sell_mode: "pack", qty_units: 8, line_total: 25600, discount: 0, vat_rate_bp: 0, vat_amount: 0, units_per_pack: 10, pack_unit: "box", base_unit: "strip" },
      ],
      payments: [{ method: "cash", amount: 64000 }],
    }, "Shop");
    expect(r.lines).toEqual([{ qty: 2, unit: "box", name: "Panadol 500mg", total: 64000, discount: 0 }]);
  });

  it("A4 sets the page size", () => {
    const totals = priceCart([{ product_id: 2, sell_mode: "unit", qty: 1 }], new Map([[2, nivea()]]), TODAY);
    const html = receiptHtml(receiptFromCart({ shop: "", receiptNo: "R1", at: `${TODAY}T10:05:00Z`, cashier: "", totals, method: "cash" }), "a4");
    expect(html).toContain("size: A4;");
  });

  it("never lets a product name break the page", () => {
    const totals = priceCart([{ product_id: 2, sell_mode: "unit", qty: 1 }], new Map([[2, { ...nivea(), name: "<b>x</b>" }]]), TODAY);
    const html = receiptHtml(receiptFromCart({ shop: "", receiptNo: "R1", at: `${TODAY}T10:05:00Z`, cashier: "", totals, method: "cash" }), "80");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});
