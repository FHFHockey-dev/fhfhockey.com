import { describe, expect, it } from "vitest";
import { localDate, planningDay, undatedGameCutoff, zonedMidnight } from "./planningDates";

const minute = 60000;
const before = (value: string) => new Date(Date.parse(value) - minute).toISOString();

describe("zonedMidnight (Astra PR6)", () => {
  it("returns the first instant of the local day, never a time on the day before", () => {
    for (const [date, zone] of [["2026-04-24", "Africa/Cairo"], ["2026-03-29", "Asia/Beirut"], ["2026-03-08", "America/Havana"],
      ["2026-03-08", "America/New_York"], ["2026-11-01", "America/New_York"], ["2026-10-26", "Europe/London"], ["2026-10-26", "UTC"]]) {
      const start = zonedMidnight(date, zone);
      expect(localDate(start, zone), `${zone} ${date}`).toBe(date);
      expect(localDate(before(start), zone) < date, `${zone} ${date}`).toBe(true);
    }
  });
  it("keeps ordinary midnights unchanged", () => {
    expect(zonedMidnight("2026-10-26", "America/New_York")).toBe("2026-10-26T04:00:00.000Z");
    expect(zonedMidnight("2026-03-08", "America/New_York")).toBe("2026-03-08T05:00:00.000Z");
    expect(zonedMidnight("2026-11-01", "America/New_York")).toBe("2026-11-01T04:00:00.000Z");
  });
  it("starts a day whose midnight is skipped at the first instant after the gap", () => {
    // Cairo springs forward at 00:00 on 2026-04-24: the day starts at 01:00 local (22:00 UTC the evening before).
    expect(zonedMidnight("2026-04-24", "Africa/Cairo")).toBe("2026-04-23T22:00:00.000Z");
  });
});

describe("planningDay: RSO's day turns at 3:00 a.m. New York time (TJ A04)", () => {
  // Expected dates are written out, never derived: a fixed three-hour subtraction is an hour wrong on both DST nights.
  it.each([
    ["an ordinary winter night, 11:59 p.m. EST", "2026-12-21T04:59:59Z", "2026-12-20"],
    ["12:00 a.m. EST", "2026-12-21T05:00:00Z", "2026-12-20"],
    ["2:59 a.m. EST", "2026-12-21T07:59:59Z", "2026-12-20"],
    ["3:00 a.m. EST", "2026-12-21T08:00:00Z", "2026-12-21"],
    ["12:00 a.m. EDT", "2026-10-19T04:00:00Z", "2026-10-18"],
    ["2:59 a.m. EDT", "2026-10-19T06:59:59Z", "2026-10-18"],
    ["3:00 a.m. EDT", "2026-10-19T07:00:00Z", "2026-10-19"],
    ["DST end, 12:30 a.m. EDT", "2026-11-01T04:30:00Z", "2026-10-31"],
    ["DST end, the first 1:30 a.m. (EDT)", "2026-11-01T05:30:00Z", "2026-10-31"],
    ["DST end, the second 1:30 a.m. (EST)", "2026-11-01T06:30:00Z", "2026-10-31"],
    ["DST end, 2:59 a.m. EST", "2026-11-01T07:59:59Z", "2026-10-31"],
    ["DST end, 3:00 a.m. EST", "2026-11-01T08:00:00Z", "2026-11-01"],
    ["the Monday after DST ends, 2:59 a.m. EST", "2026-11-02T07:59:59Z", "2026-11-01"],
    ["the Monday after DST ends, 3:00 a.m. EST", "2026-11-02T08:00:00Z", "2026-11-02"],
    ["DST start, 1:59 a.m. EST", "2027-03-14T06:59:59Z", "2027-03-13"],
    ["DST start, 3:00 a.m. EDT (2 a.m. is skipped)", "2027-03-14T07:00:00Z", "2027-03-14"],
    ["the Monday after DST starts, 2:59 a.m. EDT", "2027-03-15T06:59:59Z", "2027-03-14"],
    ["the Monday after DST starts, 3:00 a.m. EDT", "2027-03-15T07:00:00Z", "2027-03-15"],
    ["New Year's Day, 1 a.m. EST", "2027-01-01T06:00:00Z", "2026-12-31"],
  ])("%s", (_label, instant, day) => { expect(planningDay(instant)).toBe(day); });
  it("closes a game with no start time only once both the planning day and the league's date have reached it", () => {
    // 12:30 a.m. ET Tuesday: Monday is still the planning day. 11 p.m. in Alaska is 3 a.m. ET: it is still Monday there.
    expect(undatedGameCutoff("2026-12-22T05:30:00Z", "America/New_York")).toBe("2026-12-21");
    expect(undatedGameCutoff("2026-12-22T08:30:00Z", "America/Anchorage")).toBe("2026-12-21");
    expect(undatedGameCutoff("2026-12-22T09:30:00Z", "America/Anchorage")).toBe("2026-12-22");
  });
});
