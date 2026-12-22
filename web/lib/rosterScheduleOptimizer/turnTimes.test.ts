import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dayTurnText, weeklyLockNote } from "./turnTimes";
import { defaultRules } from "./workspace";

const NY = "America/New_York";
describe("when days and adds turn, in the viewer's own time (blueprint D1)", () => {
  it.each([
    [NY, "2026-12-21T17:00:00Z", "3:00 a.m. ET"], ["America/Toronto", "2026-12-21T17:00:00Z", "3:00 a.m. ET"],
    ["America/Los_Angeles", "2026-12-21T17:00:00Z", "3:00 a.m. ET (12:00 AM your time)"], ["Europe/Paris", "2026-12-21T17:00:00Z", "3:00 a.m. ET (9:00 AM your time)"],
    // Phoenix has no daylight time: the same cutoff is an hour earlier there in summer.
    ["America/Phoenix", "2026-12-21T17:00:00Z", "3:00 a.m. ET (1:00 AM your time)"], ["America/Phoenix", "2026-07-21T17:00:00Z", "3:00 a.m. ET (12:00 AM your time)"],
    // The night New York's clocks change and Paris's have not.
    ["Europe/Paris", "2027-03-14T17:00:00Z", "3:00 a.m. ET (8:00 AM your time)"], ["Not/A_Zone", "2026-12-21T17:00:00Z", "3:00 a.m. ET"],
  ])("in %s at %s", (zone, now, text) => { expect(dayTurnText(new Date(now), zone)).toBe(text); });
});

describe("the last time to add before a weekly lineup locks", () => {
  // Locks at Monday midnight ET, as typed. A next-day add counts from 3:00 a.m. ET, so it must be made before Sunday 3:00 a.m.
  const rules = (timing: "same_day" | "next_day", lockAt: string | null = "2026-12-21T05:00:00Z") => ({ ...defaultRules(), lineupMode: "weekly" as const, acquisitionTiming: timing,
    lineupPeriods: [{ id: "w", start: "2026-12-21T05:00:00Z", end: "2026-12-28T05:00:00Z", lockAt }] });
  const note = (now: string, zone = NY, timing: "same_day" | "next_day" = "next_day", lockAt?: string | null) => weeklyLockNote(rules(timing, lockAt), new Date(now), zone);
  it("Saturday 11:59 p.m. ET: still in time, and says until when", () => {
    expect(note("2026-12-20T04:59:00Z")).toEqual({ late: false, text: "The next weekly lineup locks Mon, Dec 21, 12:00 AM. Adds here count from the next 3:00 a.m. ET, so add by Sun, Dec 20, 3:00 AM to use a player in it." });
  });
  it.each(["2026-12-20T17:00:00Z", "2026-12-21T04:59:00Z"])("at %s (Sunday noon, Sunday 11:59 p.m. ET): too late, and says why", now => {
    expect(note(now)).toEqual({ late: true, text: "Too late for the weekly lineup that locks Mon, Dec 21, 12:00 AM: an add made now counts from Mon, Dec 21, 3:00 AM. The last time to add for it was Sun, Dec 20, 3:00 AM." });
  });
  it("uses the viewer's own time zone", () => {
    expect(note("2026-12-20T17:00:00Z", "America/Los_Angeles")!.text).toBe("Too late for the weekly lineup that locks Sun, Dec 20, 9:00 PM: an add made now counts from Mon, Dec 21, 12:00 AM. The last time to add for it was Sun, Dec 20, 12:00 AM.");
  });
  it("turns at the exact minute", () => {
    expect(note("2026-12-20T07:59:59Z")!.late).toBe(false);
    expect(note("2026-12-20T08:00:00Z")!.late).toBe(true);
  });
  it("says nothing for same-day adds, daily leagues, an unknown lock, or a lock already passed", () => {
    expect(note("2026-12-20T17:00:00Z", NY, "same_day")).toBeNull();
    expect(note("2026-12-20T17:00:00Z", NY, "next_day", null)).toBeNull();
    expect(note("2026-12-21T05:00:00Z")).toBeNull();
    expect(weeklyLockNote({ ...rules("next_day"), lineupMode: "daily" }, new Date("2026-12-20T17:00:00Z"), NY)).toBeNull();
  });
  it("allows until Monday 3:00 a.m. for a lock at Monday's first game", () => {
    expect(note("2026-12-21T04:59:00Z", NY, "next_day", "2026-12-22T00:00:00Z")).toMatchObject({ late: false, text: expect.stringContaining("add by Mon, Dec 21, 3:00 AM") });
  });
});

it("leaves no RSO text that ties the day, week or add reset to midnight or to the league's own zone", () => {
  const files = ["components/RosterScheduleOptimizer", "lib/rosterScheduleOptimizer"].flatMap(folder => readdirSync(folder).filter(name => /\.tsx?$/.test(name) && !/\.(test|fixture)\./.test(name)).map(name => join(folder, name)));
  const stale = files.concat("lib/integrations/yahoo/rosterPlanning.ts").flatMap(file => readFileSync(file, "utf8").split("\n")
    .filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).map(line => line.replace(/\s\/\/ .*$/, ""))
    .flatMap(line => (line.match(/["`>][^"`<>]*\b(midnight|day boundary)\b[^"`<>]*["`<]/gi) ?? []).map(text => `${file}: ${text}`)));
  expect(stale).toEqual([]);
});
