// Price check maths for Stock-In and Prices. Mirrors services.margin_bp, so the
// screen shows the same margin the server will check. All money is santim.
import { divRound, toSantim, vatFromInclusive } from "./money";

/** Gross margin on the net-of-VAT price, in basis points (prices include VAT). */
export function marginBp(sell: number, cost: number, vatBp: number): number {
  const net = sell - vatFromInclusive(sell, vatBp);
  if (net <= 0) return -10_000;
  return divRound((net - cost) * 10_000, net);
}

/** What the shop keeps from one sale after VAT and the buy cost. */
export const profitOf = (sell: number, cost: number, vatBp: number) => sell - vatFromInclusive(sell, vatBp) - cost;

/** Lowest shelf price, rounded up to 0.50 ETB, that reaches the margin floor. */
export function lowestPrice(cost: number, floorBp: number, vatBp: number): number {
  const net = Math.ceil((cost * 10_000) / Math.max(1, 10_000 - floorBp));
  let p = Math.ceil(Math.ceil((net * (10_000 + vatBp)) / 10_000) / 50) * 50;
  while (marginBp(p, cost, vatBp) < floorBp) p += 50;
  return p;
}

export type RowStatus = "ok" | "low" | "loss" | "unknown";

export interface PriceRow {
  key: "unit" | "pack";
  price: number;      // NaN when not set yet
  cost: number;       // NaN when unknown
  profit: number;     // NaN when price or cost is unknown
  marginBp: number | null;
  status: RowStatus;
  lowest: number | null; // only when status is low / loss
  changed: boolean;   // differs from the shelf price now
}

export interface PriceInput {
  upp: number;
  vatBp: number;
  floorBp: number;
  costUnit: number;  // buy cost of one strip (base unit), NaN if unknown
  costPack: number;  // buy cost of one box (pack), NaN if unknown
  current: { unit: number; pack: number } | null; // null for a new product
  editing: boolean;
  draft: { unit: string; pack: string };
}

/** The strip row and (when a box holds more than one) the box row of the price check. */
export function priceRows(i: PriceInput) {
  const draftUnit = i.draft.unit.trim() ? toSantim(i.draft.unit) : NaN;
  const unit = i.editing ? draftUnit : i.current?.unit ?? NaN;
  const draftPack = i.draft.pack.trim() ? toSantim(i.draft.pack) : Number.isFinite(unit) ? unit * i.upp : NaN;
  const pack = i.upp > 1 ? (i.editing ? draftPack : i.current?.pack ?? NaN) : unit;
  const row = (key: "unit" | "pack", price: number, cost: number, now: number | undefined): PriceRow => {
    const known = Number.isFinite(price) && price > 0 && Number.isFinite(cost);
    const m = known ? marginBp(price, cost, i.vatBp) : null;
    const status: RowStatus = m === null ? "unknown" : m < 0 ? "loss" : m < i.floorBp ? "low" : "ok";
    return {
      key, price, cost, marginBp: m, status,
      profit: known ? profitOf(price, cost, i.vatBp) : NaN,
      lowest: (status === "low" || status === "loss") ? lowestPrice(cost, i.floorBp, i.vatBp) : null,
      changed: now === undefined || price !== now,
    };
  };
  const rows = [row("unit", unit, i.costUnit, i.current?.unit)];
  if (i.upp > 1) rows.push(row("pack", pack, i.costPack, i.current?.pack));
  const anyChanged = i.editing && rows.some((r) => r.changed);
  // A box should cost less than (or the same as) its strips bought one by one.
  const bulkSaving = i.upp > 1 && Number.isFinite(unit) && Number.isFinite(pack) ? unit * i.upp - pack : null;
  return { rows, unit, pack, anyChanged, bulkSaving };
}
