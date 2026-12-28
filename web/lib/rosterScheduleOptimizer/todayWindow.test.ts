import { describe, expect, it } from "vitest";
import { todayWindow, windowChangesAt } from "./todayWindow";
import type { AcquisitionPeriod, PlanningGame } from "./planningTypes";

type Rules = Parameters<typeof todayWindow>[1];
const period = (start: string, end: string, remaining: number | null, source: AcquisitionPeriod["source"] = "provider"): AcquisitionPeriod => ({ id: `${start}-${end}`, start, end, remaining, source });
const rules = (over: Partial<Rules> = {}): Rules => ({ lineupMode: "daily", acquisitionTiming: "same_day", acquisitionCost: 1, periods: [period("2026-12-21T08:00:00Z", "2026-12-28T08:00:00Z", 2)], ...over });
const game = (id: string, startsAt: string | null, date = "2026-12-22", status: PlanningGame["status"] = "scheduled") => ({ id, date, startsAt, status });
// Tuesday: 7:00 and 10:00 p.m. ET. Nothing Wed Dec 23 to Fri Dec 25. Saturday from 1:00 p.m. ET.
const holiday = [game("t1", "2026-12-23T00:00:00Z"), game("t2", "2026-12-23T03:00:00Z"), game("s1", "2026-12-26T18:00:00Z", "2026-12-26"), game("s2", "2026-12-27T00:00:00Z", "2026-12-26")];
const at = (now: string, over?: Partial<Rules>, games = holiday, clears?: string[]) => todayWindow(games, rules(over), new Date(now), clears);

describe("Today closes at the first lock (blueprint D3, TJ #343)", () => {
  it("is open one second before the first puck drop and closed at it, whatever plays later", () => {
    expect(at("2026-12-22T23:59:59Z")).toMatchObject({ state: "open", day: "2026-12-22", lockAt: "2026-12-23T00:00:00Z", next: { day: "2026-12-26" } });
    for (const now of ["2026-12-23T00:00:00Z", "2026-12-23T00:00:01Z", "2026-12-23T02:59:59Z"])
      expect(at(now)).toMatchObject({ state: "closed", lockAt: "2026-12-23T00:00:00Z", reopensAt: "2026-12-23T08:00:00.000Z", laterTonight: true });
    expect(at("2026-12-23T03:00:00Z")).toMatchObject({ state: "closed", laterTonight: false });
    expect(windowChangesAt(at("2026-12-22T20:00:00Z"))).toBe(Date.parse("2026-12-23T00:00:00Z"));
    expect(windowChangesAt(at("2026-12-23T01:00:00Z"))).toBe(Date.parse("2026-12-23T08:00:00Z"));
  });
  it("closes when a game is under way before its listed start, and ignores postponed and cancelled games", () => {
    expect(at("2026-12-22T23:00:00Z", {}, [{ ...holiday[0], status: "live" }, ...holiday.slice(1)]).state).toBe("closed");
    expect(at("2026-12-23T01:00:00Z", {}, [{ ...holiday[0], status: "postponed" }, ...holiday.slice(1)])).toMatchObject({ state: "open", lockAt: "2026-12-23T03:00:00Z" });
  });
  it("turns at 3:00 a.m. New York, not at midnight", () => {
    expect(at("2026-12-23T07:59:59Z")).toMatchObject({ state: "closed", day: "2026-12-22" });
    expect(at("2026-12-23T08:00:00Z")).toMatchObject({ state: "off", day: "2026-12-23" });
    // Daylight time: 3:00 a.m. is 07:00Z.
    expect(at("2026-10-20T06:59:59Z", {}, [])).toMatchObject({ day: "2026-10-19", reopensAt: "2026-10-20T07:00:00.000Z" });
  });
  it("names the next games through the holiday break", () => {
    for (const day of ["2026-12-23", "2026-12-24", "2026-12-25"]) expect(at(`${day}T17:00:00Z`)).toMatchObject({ state: "off", day, lockAt: null, next: { day: "2026-12-26", firstGameAt: "2026-12-26T18:00:00Z" }, addsEnd: null });
    expect(at("2026-12-26T17:59:59Z").state).toBe("open");
    expect(at("2026-12-27T17:00:00Z")).toMatchObject({ state: "off", next: null });
  });
  it("says when adds run out before the next game, and only when some are left", () => {
    // Sunday off; the adds period ends Monday 3:00 a.m. ET and the next game is Tuesday.
    const gap = [game("tue", "2026-12-30T00:00:00Z", "2026-12-29")], sunday = "2026-12-27T17:00:00Z";
    expect(at(sunday, {}, gap).addsEnd).toEqual({ at: "2026-12-28T08:00:00Z", remaining: 2 });
    expect(at(sunday, { acquisitionCost: 2 }, gap).addsEnd).toEqual({ at: "2026-12-28T08:00:00Z", remaining: 1 });
    expect(at(sunday, { periods: [period("2026-12-21T08:00:00Z", "2026-12-28T08:00:00Z", 0)] }, gap).addsEnd).toBeNull();
    expect(at(sunday, { periods: [period("2026-12-21T08:00:00Z", "2026-12-28T08:00:00Z", null, "unknown")] }, gap).addsEnd).toEqual({ at: "2026-12-28T08:00:00Z", remaining: null });
    expect(at(sunday, { periods: [{ ...period("2026-12-21T08:00:00Z", "2026-12-28T08:00:00Z", null), unlimited: true }] }, gap).addsEnd).toBeNull();
    // A period that outlasts the next game costs nothing, and while Today is open nothing is flagged.
    expect(at("2026-12-24T17:00:00Z").addsEnd).toBeNull();
    expect(at("2026-12-22T20:00:00Z").addsEnd).toBeNull();
  });
  it("gives a next-day league its last moment to add, and the first claim to clear before the next game", () => {
    expect(at("2026-12-24T17:00:00Z", { acquisitionTiming: "next_day" })).toMatchObject({ nextDayAdds: true, addBy: "2026-12-26T08:00:00.000Z" });
    expect(at("2026-12-24T17:00:00Z", {}, holiday, ["2026-12-24T10:00:00Z", "2026-12-26T10:00:00Z", "2026-12-25T10:00:00Z", "2026-12-28T10:00:00Z"]).waiversFrom).toBe("2026-12-25T10:00:00Z");
  });
  it("names no first game, and calls nothing due before it, on a day with a game that has no start time", () => {
    // The game without a time could be at 1:00 p.m. ET; a claim and a manager's own reset time fall at 2:00, before the known 3:00 one.
    const noon = "2026-12-24T17:00:00Z", known = game("s1", "2026-12-26T20:00:00Z", "2026-12-26"), untimed = game("s2", null, "2026-12-26"), two = "2026-12-26T19:00:00Z";
    const exact = { periods: [period("2026-12-21T08:00:00Z", two, 2, "manager")] };
    expect(at(noon, exact, [known], [two])).toMatchObject({ next: { firstGameAt: known.startsAt }, waiversFrom: two, addsEnd: { at: two, remaining: 2 } });
    for (const slate of [[known, untimed], [untimed]]) expect(at(noon, exact, slate, [two])).toMatchObject({ next: { day: "2026-12-26", firstGameAt: null }, waiversFrom: null, addsEnd: null });
    // What ends by that day's start is before any game on it: an earlier claim, and the usual 3:00 a.m. ET reset.
    const early = "2026-12-25T10:00:00Z", turn = "2026-12-26T08:00:00Z";
    expect(at(noon, { periods: [period("2026-12-21T08:00:00Z", turn, 2)] }, [known, untimed], [two, early])).toMatchObject({ waiversFrom: early, addsEnd: { at: turn, remaining: 2 } });
    // A game called off needs no time.
    expect(at(noon, exact, [known, { ...untimed, status: "postponed" }], [two])).toMatchObject({ next: { firstGameAt: known.startsAt }, waiversFrom: two });
  });
  it("follows a later plan day, and is today again when that day comes (F-042)", () => {
    const from = (planDay: string, now = "2026-12-22T17:00:00Z", over?: Partial<Rules>, games = holiday) => todayWindow(games, rules(over), new Date(now), ["2026-12-23T10:00:00Z"], planDay);
    expect(from("2026-12-26")).toMatchObject({ state: "ahead", isToday: false, day: "2026-12-26", games: 2, lockAt: "2026-12-26T18:00:00Z", next: { day: "2026-12-26" }, addsEnd: null, waiversFrom: null, addBy: null });
    expect(from("2026-12-24")).toMatchObject({ state: "off", isToday: false, day: "2026-12-24", games: 0, lockAt: null, next: { day: "2026-12-26" } });
    expect(from("2026-12-27")).toMatchObject({ state: "off", day: "2026-12-27", next: null });
    expect(from("2026-12-26", undefined, undefined, [...holiday, game("s3", null, "2026-12-26")])).toMatchObject({ state: "unknown", isToday: false, games: 3 });
    expect(from("2026-12-26", undefined, { acquisitionTiming: "next_day" })).toMatchObject({ state: "ahead", nextDayAdds: true, addBy: "2026-12-26T08:00:00.000Z" });
    expect(from("2026-12-26", undefined, { lineupMode: "weekly" }).state).toBe("weekly");
    // Another day never closes; it changes when RSO's day does.
    expect(windowChangesAt(from("2026-12-26"))).toBe(Date.parse("2026-12-23T08:00:00Z"));
    // Today itself, a day already past and the default read as before.
    for (const day of ["2026-12-22", "2026-12-21"]) expect(from(day)).toEqual({ ...at("2026-12-22T17:00:00Z", undefined, holiday, ["2026-12-23T10:00:00Z"]), isToday: true, games: 2 });
    expect(from("2026-12-26", "2026-12-26T08:00:00Z")).toMatchObject({ state: "open", isToday: true });
    // Two rows of one game are one game; a postponed one is none.
    expect(from("2026-12-26", undefined, undefined, [...holiday, { ...holiday[2] }, game("s3", "2026-12-27T01:00:00Z", "2026-12-26", "postponed")]).games).toBe(2);
  });
  it("doesn't guess a lock it can't know, and has no Today for weekly lineups", () => {
    expect(at("2026-12-22T20:00:00Z", {}, [...holiday, game("t3", null)]).state).toBe("unknown");
    expect(at("2026-12-23T00:30:00Z", {}, [...holiday, game("t3", null)]).state).toBe("closed");
    expect(at("2026-12-22T20:00:00Z", { lineupMode: "weekly" }).state).toBe("weekly");
  });
});
