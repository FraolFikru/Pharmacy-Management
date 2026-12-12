// GENERATED from apps/shared/src/lib/receipt.ts. Edit it there, then run: node apps/shared/sync.mjs
// Printed receipts for the counter: after a sale, and again later from the
// sales list. Printed through a hidden frame with its own small layout, so the
// app's styles never get in the way, in a browser and in the desktop app.
//
// Paper: 80 mm and 58 mm receipt printers, or a normal A4 printer.
import type { CartTotals } from "./pricing";
import type { PayMethod, SaleMethod } from "./types";

export interface ReceiptLine { qty: number; unit: string; name: string; total: number; discount: number }
export interface ReceiptData {
  shop: string;
  receiptNo: string | null; // null while the sale waits to be sent (offline)
  offlineRef?: string; // short reference for an offline sale
  at: string; // ISO time
  cashier: string;
  lines: ReceiptLine[];
  exempt: number;
  taxable: number;
  vat: number;
  discount: number;
  total: number;
  payments: { method: PayMethod; amount: number }[];
  tendered?: number; // cash handed over, for the change line
  returned?: number; // amount refunded so far (customer returns)
}

export type Paper = "80" | "58" | "a4";
export interface ReceiptPrefs { paper: Paper; auto: boolean }
const KEY = "pm.receipt";

export function receiptPrefs(): ReceiptPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<ReceiptPrefs>;
    return { paper: p.paper === "58" || p.paper === "a4" ? p.paper : "80", auto: !!p.auto };
  } catch {
    return { paper: "80", auto: false };
  }
}
export function saveReceiptPrefs(p: ReceiptPrefs) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* ignore */ }
}

const METHOD: Record<string, string> = { cash: "Cash", telebirr: "Telebirr", cbe: "CBE Birr" };

/** A receipt for a sale just rung up at the counter. */
export function receiptFromCart(r: {
  shop: string; receiptNo: string | null; offlineRef?: string; at: string; cashier: string; totals: CartTotals;
  method: SaleMethod; payments?: { method: PayMethod; amount: number }[]; tendered?: number;
}): ReceiptData {
  const t = r.totals;
  return {
    shop: r.shop, receiptNo: r.receiptNo, offlineRef: r.offlineRef, at: r.at, cashier: r.cashier,
    lines: t.lines.map((l) => ({
      qty: l.line.qty, unit: l.line.sell_mode === "pack" ? l.product.pack_unit : l.product.base_unit,
      name: l.product.name, total: l.total, discount: l.discount,
    })),
    exempt: t.exempt, taxable: t.taxable, vat: t.vat, discount: t.discount, total: t.total,
    payments: r.method === "split" ? r.payments ?? [] : [{ method: r.method, amount: t.total }],
    tendered: r.tendered,
  };
}

interface SaleItem {
  line_no: number; product_name: string; sell_mode: "pack" | "unit"; qty_units: number; line_total: number;
  discount: number; vat_rate_bp: number; vat_amount: number; units_per_pack?: number; pack_unit?: string; base_unit?: string;
  returned_units?: number;
}
export interface ServerSale {
  id: number; receipt_no: string | null; sold_at: string; cashier?: string | null; total: number; vat_total: number;
  discount_total: number; exempt_total: number; taxable_total: number; status: string;
  items: SaleItem[]; payments: { method: PayMethod; amount: number }[]; returned_total?: number;
  returns?: { id: number; returned_at: string; reason: string; refund_method: PayMethod; restock: boolean | number; total: number; by_name?: string }[];
}

/** A receipt for a sale from the server (reprint). Lines split across batches are joined again. */
export function receiptFromSale(s: ServerSale, shop: string): ReceiptData {
  const byLine = new Map<number, ReceiptLine & { units: number; upp: number; mode: string }>();
  for (const it of s.items) {
    const cur = byLine.get(it.line_no);
    if (cur) {
      cur.units += it.qty_units; cur.total += it.line_total; cur.discount += it.discount;
    } else {
      byLine.set(it.line_no, {
        qty: 0, units: it.qty_units, upp: it.units_per_pack ?? 1, mode: it.sell_mode,
        unit: (it.sell_mode === "pack" ? it.pack_unit : it.base_unit) ?? "", name: it.product_name,
        total: it.line_total, discount: it.discount,
      });
    }
  }
  const lines = [...byLine.values()].map((l) => ({
    qty: l.mode === "pack" ? Math.round(l.units / Math.max(1, l.upp)) : l.units, unit: l.unit, name: l.name,
    total: l.total, discount: l.discount,
  }));
  return {
    shop, receiptNo: s.receipt_no, at: s.sold_at, cashier: s.cashier ?? "", lines,
    exempt: s.exempt_total, taxable: s.taxable_total, vat: s.vat_total, discount: s.discount_total, total: s.total,
    payments: s.payments, returned: s.returned_total || undefined,
  };
}

const money = (santim: number) =>
  (santim / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The receipt as a small HTML page (also used by the tests). `t` translates the fixed words. */
export function receiptHtml(r: ReceiptData, paper: Paper, t: (s: string) => string = (s) => s): string {
  const when = new Date(r.at).toLocaleString("en-GB", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Addis_Ababa",
  });
  const width = paper === "58" ? "48mm" : paper === "80" ? "72mm" : "90mm";
  // A4: the page size. Receipt printers: no size, so the printer's roll paper sets
  // the length (Chrome has no "80 mm wide, as long as needed"; "80mm auto" is ignored).
  const page = paper === "a4" ? "size: A4; " : "";
  const row = (a: string, b: string, cls = "") => `<div class="row ${cls}"><span>${a}</span><span>${b}</span></div>`;
  const cash = r.payments.find((p) => p.method === "cash");
  const change = r.tendered && cash && r.tendered > cash.amount ? r.tendered - cash.amount : 0;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.receiptNo ?? t("Receipt"))}</title><style>
@page { ${page}margin: ${paper === "a4" ? "15mm" : "3mm"}; }
* { box-sizing: border-box; }
body { margin: 0; font-family: "Nyala", "Noto Sans Ethiopic", "Segoe UI", Arial, sans-serif; font-size: ${paper === "58" ? "10.5px" : "12px"}; color: #000; }
.r { width: ${width}; }
h1 { font-size: 1.35em; text-align: center; margin: 0 0 2px; }
.c { text-align: center; }
.muted { color: #333; }
.row { display: flex; justify-content: space-between; gap: 8px; }
.row span:last-child { white-space: nowrap; font-variant-numeric: tabular-nums; }
.item { margin: 3px 0; }
.item .n { font-weight: 600; }
hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
.total { font-size: 1.3em; font-weight: 700; margin: 4px 0; }
.sm { font-size: 0.9em; }
</style></head><body><div class="r">
<h1>${esc(r.shop || "SEER Pharmacy")}</h1>
<div class="c muted">${esc(when)}</div>
<div class="c">${r.receiptNo ? `${t("Receipt")} ${esc(r.receiptNo)}` : `${t("Offline sale")} ${esc(r.offlineRef ?? "")}`}</div>
${r.cashier ? `<div class="c muted sm">${t("Served by")} ${esc(r.cashier)}</div>` : ""}
<hr>
${r.lines.map((l) => `<div class="item"><div class="n">${esc(l.name)}</div>${row(`${l.qty} × ${esc(t(l.unit))}`, money(l.total))}${l.discount ? `<div class="sm muted">${t("Discount")} −${money(l.discount)}</div>` : ""}</div>`).join("")}
<hr>
${r.exempt ? row(t("Medicines (VAT-exempt)"), money(r.exempt), "sm") : ""}
${r.taxable ? row(t("Cosmetics (incl. 15% VAT)"), money(r.taxable), "sm") : ""}
${r.vat ? row(t("VAT included (15%)"), money(r.vat), "sm") : ""}
${r.discount ? row(t("Discounts"), `−${money(r.discount)}`, "sm") : ""}
${row(`${t("Total")} (ETB)`, money(r.total), "total")}
${r.payments.map((p) => row(t(METHOD[p.method] ?? p.method), money(p.amount), "sm")).join("")}
${r.tendered && cash ? row(t("Cash received"), money(r.tendered), "sm") + row(t("Change"), money(change), "sm") : ""}
${r.returned ? row(t("Returned"), `−${money(r.returned)}`, "sm") : ""}
<hr>
<div class="c">${t("Thank you!")}</div>
${r.receiptNo ? "" : `<div class="c sm muted">${t("Saved offline. The receipt number comes when the sale is sent.")}</div>`}
</div></body></html>`;
}

/** Print a receipt (opens the printer dialog; the desktop app and browsers both support it). */
export function printReceipt(r: ReceiptData, t?: (s: string) => string, paper: Paper = receiptPrefs().paper) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(receiptHtml(r, paper, t));
  doc.close();
  const go = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  if (doc.readyState === "complete") setTimeout(go, 50);
  else frame.onload = go;
}
