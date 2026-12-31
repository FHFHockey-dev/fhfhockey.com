import { describe, expect, it } from "vitest";
import { clampHorizonGames, daysBetweenDates, parseDateOnly, toDayBoundsUtc, toUtcDateMs } from "./date-utils";

describe("FORGE extracted date and horizon helper parity (CW4233 / CW4325)", () => {
  it("preserves date-only extraction and exact UTC midnight/day-end bounds", () => {
    for (const missing of [null, undefined, "", "2028-02"]) {
      expect(parseDateOnly(missing)).toBeNull();
    }
    expect(parseDateOnly("2028-02-29")).toBe("2028-02-29");
    expect(parseDateOnly("2028-02-29T23:15:00-05:00")).toBe("2028-02-29");
    expect(toDayBoundsUtc("2028-02-29")).toEqual({
      startTs: "2028-02-29T00:00:00.000Z",
      endTs: "2028-02-29T23:59:59.999Z"
    });
    expect(toUtcDateMs("2028-02-29")).toBe(Date.UTC(2028, 1, 29));
  });

  it("uses signed UTC calendar days across boundaries and clamps finite supported horizons", () => {
    expect(daysBetweenDates("2028-03-01", "2028-02-28")).toBe(2);
    expect(daysBetweenDates("2028-02-28", "2028-03-01")).toBe(-2);
    expect(daysBetweenDates("2028-03-12", "2028-03-12")).toBe(0);
    // The US daylight-saving transition must not turn two UTC calendar days into a different count.
    expect(daysBetweenDates("2028-03-13", "2028-03-11")).toBe(2);
    expect(daysBetweenDates("invalid", "2028-03-11")).toBe(99);
    expect(daysBetweenDates("2028-03-11", "invalid")).toBe(99);
    for (const invalid of [NaN, Infinity, -Infinity, 0, -3]) {
      expect(clampHorizonGames(invalid)).toBe(1);
    }
    expect(clampHorizonGames(3.9)).toBe(3);
    expect(clampHorizonGames(10)).toBe(10);
    expect(clampHorizonGames(99)).toBe(10);
  });
});
