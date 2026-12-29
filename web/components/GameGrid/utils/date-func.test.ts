import { describe, expect, it } from "vitest";
import { format } from "date-fns";
import { startAndEndOfWeek, gridToday, addDays, getDayStr, parseDateStr, parseGameGridDateRange } from "./date-func";

describe("Game Grid extended-day keys", () => {
  it.each(["2026-10-05", "2026-12-28", "2026-03-02", "2026-10-26"])(
    "matches the schedule keys across weeks, years, and DST from %s", (startDate) => {
      const start = parseDateStr(startDate);
      expect(Array.from({ length: 10 }, (_, i) => getDayStr(start, addDays(start, i))))
        .toEqual(["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN", "nMON", "nTUE", "nWED"]);
    }
  );
});

describe("Game Grid URL date ranges", () => {
  it.each([
    ["broken", "2026-10-08"],
    ["2026-02-30", "2026-03-08"],
    ["2026-13-01", "2027-01-08"],
    ["2026-10-08", "2026-10-01"],
    ["2026-10-01", undefined],
    [undefined, "2026-10-08"],
    [["2026-10-01", "2026-10-02"], "2026-10-08"]
  ])("rejects an unusable range %s / %s", (start, end) => {
    expect(parseGameGridDateRange(start, end)).toBeNull();
  });

  it("preserves local calendar dates and includes the whole last day", () => {
    const range = parseGameGridDateRange("2024-02-29", "2024-02-29")!;
    expect(format(new Date(range[0]), "yyyy-MM-dd HH:mm:ss.SSS")).toBe("2024-02-29 00:00:00.000");
    expect(format(new Date(range[1]), "yyyy-MM-dd HH:mm:ss.SSS")).toBe("2024-02-29 23:59:59.999");
  });
});

describe("Week Score follows the existing New York calendar and 3 a.m. reset", () => {
  it.each([
    ["2026-11-02T07:59:59Z", "2026-10-26", "2026-11-01"],
    ["2026-11-02T08:00:00Z", "2026-11-02", "2026-11-08"],
    ["2027-03-15T06:59:59Z", "2027-03-08", "2027-03-14"],
    ["2027-03-15T07:00:00Z", "2027-03-15", "2027-03-21"],
    ["2027-01-01T13:00:00Z", "2026-12-28", "2027-01-03"],
    ["2027-04-10T23:00:00Z", "2027-04-05", "2027-04-11"]
  ])("selects all seven official dates at %s", (instant, monday, sunday) => {
    const [start, end] = startAndEndOfWeek(gridToday(new Date(instant)));
    expect(format(new Date(start), "yyyy-MM-dd HH:mm")).toBe(monday + " 00:00");
    expect(format(new Date(end), "yyyy-MM-dd HH:mm")).toBe(sunday + " 23:59");
    expect(format(addDays(new Date(start), 6), "yyyy-MM-dd")).toBe(sunday);
  });
});
