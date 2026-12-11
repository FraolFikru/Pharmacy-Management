// GENERATED from apps/shared/src/lib/money.ts. Edit it there, then run: node apps/shared/sync.mjs
// Integer-santim maths, ported 1:1 from api/pharmacy_api/money.py so the
// counter shows exactly the totals the server will record.

export function divRound(n: number, d: number): number {
  const sign = (n >= 0) === (d > 0) ? 1 : -1;
  const an = Math.abs(n);
  const ad = Math.abs(d);
  let q = Math.floor(an / ad);
  const r = an - q * ad;
  if (2 * r >= ad) q += 1;
  return sign * q;
}

export const bpOf = (amount: number, bp: number) => divRound(amount * bp, 10_000);

export const vatFromInclusive = (gross: number, rateBp: number) =>
  rateBp <= 0 ? 0 : divRound(gross * rateBp, 10_000 + rateBp);

export function splitProportional(total: number, weights: number[]): number[] {
  const wsum = weights.reduce((a, b) => a + b, 0);
  if (wsum === 0) return weights.map(() => 0);
  const parts: number[] = [];
  let accW = 0;
  let accP = 0;
  for (const w of weights) {
    accW += w;
    const cum = divRound(total * accW, wsum);
    parts.push(cum - accP);
    accP = cum;
  }
  return parts;
}

const fmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** 123456 -> "1,234.56" */
export const birr = (santim: number) => fmt.format(santim / 100);
/** 123456 -> "1,235" (charts, big numbers) */
export const birr0 = (santim: number) => fmt0.format(Math.round(santim / 100));
/** "12.5" -> 1250 ; invalid -> NaN */
export const toSantim = (input: string | number) => {
  const n = typeof input === "number" ? input : Number(String(input).replace(/,/g, "").trim());
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};
/** 1500 -> "15%" */
export const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 1 : 0)}%`;
