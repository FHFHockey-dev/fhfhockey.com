import { describe, expect, it } from "vitest";
import { clamp, computeRate, finiteOrNull, safeNumber, safeStdDev } from "./number-utils";

describe("FORGE extracted numeric helper parity", () => {
  it("preserves finite values and treats absent/non-finite numbers as missing (CW4477)", () => {
    for (const missing of [null, undefined, NaN, Infinity, -Infinity]) {
      expect(safeNumber(missing, 17)).toBe(17);
      expect(finiteOrNull(missing)).toBeNull();
    }
    for (const known of [0, -2, 3.5]) {
      expect(safeNumber(known, 17)).toBe(known);
      expect(finiteOrNull(known)).toBe(known);
    }
  });

  it("keeps a true zero numerator but refuses non-positive or non-finite denominators (CW4477)", () => {
    expect(computeRate(6, 4, 17)).toBe(1.5);
    expect(computeRate(0, 4, 17)).toBe(0);
    for (const denominator of [0, -1, NaN, Infinity, -Infinity]) {
      expect(computeRate(6, denominator, 17)).toBe(17);
    }
    for (const numerator of [NaN, Infinity, -Infinity]) {
      expect(computeRate(numerator, 4, 17)).toBe(17);
    }
  });

  it("respects clamp endpoints and the existing sample-standard-deviation convention (CW4477)", () => {
    expect([-1, 0, 3, 5, 6].map((n) => clamp(n, 0, 5))).toEqual([0, 0, 3, 5, 5]);
    expect(safeStdDev([])).toBe(0);
    expect(safeStdDev([6])).toBe(0);
    expect(safeStdDev([2, 4, 6])).toBe(2);
  });
});
