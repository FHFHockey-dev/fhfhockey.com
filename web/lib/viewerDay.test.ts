import { describe, expect, it } from "vitest";
import { VIEWER_DAY_TURNS_AT_HOUR, viewerDay } from "./viewerDay";

describe("the day by the visitor's own clock (TJ #480)", () => {
  it("turns at 3:00 a.m.", () => expect(VIEWER_DAY_TURNS_AT_HOUR).toBe(3));
  // One game night, December 23 in New York: the day each city sees.
  it.each([
    ["6:30 p.m.", "2026-12-23T23:30:00Z", ["23", "23", "23", "24"]],
    ["7:30 p.m.", "2026-12-24T00:30:00Z", ["23", "23", "23", "24"]],
    ["11:30 p.m.", "2026-12-24T04:30:00Z", ["23", "23", "24", "24"]],
    ["1:30 a.m.", "2026-12-24T06:30:00Z", ["23", "23", "24", "24"]],
    ["2:30 a.m.", "2026-12-24T07:30:00Z", ["23", "23", "24", "24"]],
    ["3:30 a.m.", "2026-12-24T08:30:00Z", ["24", "23", "24", "24"]],
  ])("at %s New York time", (_time, now, days) => {
    expect(["America/New_York", "America/Los_Angeles", "Europe/Berlin", "Asia/Tokyo"].map((zone) => viewerDay(new Date(now), zone)))
      .toEqual(days.map((day) => `2026-12-${day}`));
  });
  it("reads the wall clock through both clock changes, a new month and a new year", () => {
    const newYork = (now: string) => viewerDay(new Date(now), "America/New_York");
    expect([newYork("2026-11-01T07:59:00Z"), newYork("2026-11-01T08:00:00Z")]).toEqual(["2026-10-31", "2026-11-01"]);
    // 2:00 a.m. does not exist on March 14, 2027: 1:59 is followed by 3:00.
    expect([newYork("2027-03-14T06:59:00Z"), newYork("2027-03-14T07:00:00Z")]).toEqual(["2027-03-13", "2027-03-14"]);
    expect(newYork("2027-01-01T06:00:00Z")).toBe("2026-12-31");
  });
  it("uses this machine's zone when none is given", () => {
    expect([viewerDay(new Date(2026, 11, 24, 2, 59)), viewerDay(new Date(2026, 11, 24, 3, 0))]).toEqual(["2026-12-23", "2026-12-24"]);
  });
});
