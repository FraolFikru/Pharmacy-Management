import { describe, expect, it } from "vitest";
import { birr, divRound, splitProportional, toSantim, vatFromInclusive } from "../src/lib/money";

describe("money (same rounding as the server's money.py)", () => {
  it("rounds half away from zero", () => {
    expect(divRound(5, 2)).toBe(3);
    expect(divRound(-5, 2)).toBe(-3);
    expect(divRound(4, 3)).toBe(1);
  });
  it("takes 15 % VAT out of a price that includes it", () => {
    expect(vatFromInclusive(90000, 1500)).toBe(11739); // 900.00 ETB -> 117.39 VAT
    expect(vatFromInclusive(90000, 0)).toBe(0);
  });
  it("splits an amount without losing a santim", () => {
    const parts = splitProportional(1000, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1000);
    expect(parts).toEqual([333, 334, 333]);
    expect(splitProportional(100, [0, 0])).toEqual([0, 0]);
  });
  it("reads typed amounts", () => {
    expect(toSantim("12.5")).toBe(1250);
    expect(toSantim("1,234.56")).toBe(123456);
    expect(toSantim("abc")).toBeNaN();
    expect(birr(123456)).toBe("1,234.56");
  });
});
