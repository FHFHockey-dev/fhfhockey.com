import { beforeEach, describe, expect, it } from "vitest";
import { clearShownLineups, confirmAssumed, readShownLineups, recordShownLineup, shownLineupsKey, startedLineup } from "./shownLineups";
import { defaultContext } from "./workspace";
import type { PlanningAssignment, PlanningGame, PlanningPlayer, RosterEntry } from "./planningTypes";

const memory = () => { const map = new Map<string, string>(); return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); },
  removeItem: (key: string) => { map.delete(key); }, key: (index: number) => [...map.keys()][index] ?? null, get length() { return map.size; } }; };
const player = (id: string, team: string): PlanningPlayer => ({ id, nhlId: 1, name: id, teamAbbreviation: team, eligiblePositions: ["C"], playerClass: "skater", availability: "rostered", ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] });
const players = [player("early", "NJD"), player("late", "LAK"), player("bench", "NJD"), player("hurt", "NJD"), player("added", "LAK")];
const roster: RosterEntry[] = [{ playerId: "early", position: "active" }, { playerId: "late", position: "active" }, { playerId: "bench", position: "bench" }, { playerId: "hurt", position: "IR" }];
const game = (id: string, team: string, startsAt: string | null, extra: Partial<PlanningGame> = {}): PlanningGame => ({ id, date: "2026-12-22", startsAt, teamAbbreviation: team, opponent: "X", home: true, status: "scheduled", ...extra });
// Tuesday: New Jersey at 7:00 p.m. ET, Los Angeles at 10:30 p.m. ET.
const games = [game("e", "NJD", "2026-12-23T00:00:00Z"), game("l", "LAK", "2026-12-23T03:30:00Z")];
const seat = (playerId: string, gameId: string, slotId: string): PlanningAssignment => ({ date: "2026-12-22", playerId, gameId, slotId, locked: false });
const lineup = [seat("early", "e", "C#1"), seat("late", "l", "C#2")];
const DAY = "2026-12-22", KEY = "k", at = (value: string) => Date.parse(value);
let storage = memory();
beforeEach(() => { storage = memory(); });
const show = (shownAt: string, change: Partial<Parameters<typeof recordShownLineup>[2]> = {}) => recordShownLineup(storage, KEY, { shownAt, now: at(shownAt), roster, players, games, assignments: lineup, noMoveAssignments: change.assignments ?? lineup, ...change });
const evidence = (now: string, change: Partial<Parameters<typeof startedLineup>[1]> = {}) => Object.fromEntries(startedLineup(readShownLineups(storage, KEY), { day: DAY, now: at(now), roster, players, games, locks: [], ...change })
  .map(row => [row.playerId, row.state === "unknown" ? "unknown" : `${row.state}:${row.slotId ?? "sat"}`]));

describe("the last lineup shown before each lock (TJ #312)", () => {
  it("keeps the last one shown before each game's own puck drop", () => {
    show("2026-12-22T20:00:00Z", { assignments: [seat("bench", "e", "C#1"), seat("late", "l", "C#2")] });
    show("2026-12-22T23:30:00Z");
    show("2026-12-23T01:00:00Z", { assignments: [seat("bench", "e", "C#1"), seat("late", "l", "C#1")] }); // after New Jersey started
    expect(evidence("2026-12-23T02:00:00Z")).toEqual({ early: "assumed:C#1", bench: "assumed:sat" });
    expect(evidence("2026-12-23T04:00:00Z")).toEqual({ early: "assumed:C#1", bench: "assumed:sat", late: "assumed:C#1" });
  });
  it("invents nothing: no lineup shown before the lock is not known, and a game with no start time is never recorded", () => {
    expect(evidence("2026-12-23T02:00:00Z")).toEqual({ early: "unknown", bench: "unknown" });
    show("2026-12-22T20:00:00Z", { games: [game("e", "NJD", null)] });
    expect(readShownLineups(storage, KEY).days).toEqual({});
  });
  it("1. records only the actual roster, and nothing whose spot depends on a move not made yet", () => {
    show("2026-12-22T20:00:00Z");
    // The plan adds someone at C#2 and moves early out of his spot: late and early differ from the no-move lineup; bench does not.
    show("2026-12-22T21:00:00Z", { assignments: [seat("added", "l", "C#2"), seat("early", "e", "UTIL#1")], noMoveAssignments: lineup });
    expect(evidence("2026-12-23T04:00:00Z")).toEqual({ early: "unknown", bench: "assumed:sat", late: "unknown" });
  });
  it("2. follows the current schedule: later opens again, another day or a postponement leaves nothing, earlier than shown is not known", () => {
    show("2026-12-22T23:30:00Z");
    const now = "2026-12-23T01:00:00Z", moved = (change: Partial<PlanningGame>) => evidence(now, { games: [{ ...games[0], ...change }, games[1]] });
    expect(moved({ startsAt: "2026-12-23T02:00:00Z" })).toEqual({});
    expect(moved({ startsAt: "2026-12-24T00:00:00Z", date: "2026-12-23" })).toEqual({});
    expect(evidence("2026-12-24T01:00:00Z", { day: "2026-12-23", games: [{ ...games[0], startsAt: "2026-12-24T00:00:00Z", date: "2026-12-23" }] })).toEqual({ early: "unknown", bench: "unknown" });
    expect(moved({ status: "postponed" })).toEqual({});
    expect(moved({ startsAt: "2026-12-22T23:00:00Z" })).toEqual({ early: "unknown", bench: "unknown" });
    // Moved later and shown again before the new start: the newer lineup is recorded.
    const later = [{ ...games[0], startsAt: "2026-12-23T02:00:00Z" }, games[1]];
    show("2026-12-23T01:30:00Z", { games: later, assignments: [seat("bench", "e", "C#1"), seat("late", "l", "C#2")] });
    expect(evidence("2026-12-23T02:30:00Z", { games: later })).toEqual({ early: "assumed:sat", bench: "assumed:C#1" });
  });
  it("3. keeps a late game with its night: the day turns at 3:00 a.m. New York time", () => {
    show("2026-12-22T23:30:00Z");
    expect(Object.keys(readShownLineups(storage, KEY).days)).toEqual([DAY]);
    const newfoundland = [game("l", "LAK", "2026-12-23T03:30:00Z", { date: "2026-12-23" })]; // 12:00 a.m. Wednesday there
    storage = memory(); show("2026-12-22T23:30:00Z", { games: newfoundland });
    expect(Object.keys(readShownLineups(storage, KEY).days)).toEqual([DAY]);
    expect(evidence("2026-12-23T04:00:00Z", { games: newfoundland })).toEqual({ late: "assumed:C#2" });
  });
  it("4. never lets an older tab replace what a newer one showed", () => {
    show("2026-12-22T23:30:00Z");
    recordShownLineup(storage, KEY, { shownAt: "2026-12-22T20:00:00Z", now: at("2026-12-22T23:45:00Z"), roster, players, games, assignments: [seat("bench", "e", "C#1")], noMoveAssignments: [seat("bench", "e", "C#1")] });
    expect(evidence("2026-12-23T04:00:00Z")).toEqual({ early: "assumed:C#1", bench: "assumed:sat", late: "assumed:C#2" });
  });
  it("5. a manager's own lock always wins, including one that says he sat; confirming writes only what was assumed", () => {
    show("2026-12-22T23:30:00Z");
    const sat = { date: DAY, playerId: "early", slotId: null, source: "manager" as const };
    expect(evidence("2026-12-23T02:00:00Z", { locks: [sat] })).toEqual({ early: "confirmed:sat", bench: "assumed:sat" });
    // The manager says bench played C#1 instead: early's assumed spot is gone, not doubled.
    expect(evidence("2026-12-23T02:00:00Z", { locks: [{ date: DAY, playerId: "bench", slotId: "C#1", source: "manager" }] })).toEqual({ early: "unknown", bench: "confirmed:C#1" });
    const rows = startedLineup(readShownLineups(storage, KEY), { day: DAY, now: at("2026-12-23T04:00:00Z"), roster, players, games, locks: [sat] });
    expect(confirmAssumed(rows, [sat])).toEqual([sat, { date: DAY, playerId: "late", slotId: "C#2", source: "manager" }, { date: DAY, playerId: "bench", slotId: null, source: "manager" }]);
  });
  it("clears with the roster, keeps each person and league apart, and stays small", () => {
    show("2026-12-22T23:30:00Z");
    clearShownLineups(storage, KEY, [roster[1]]);
    expect(evidence("2026-12-23T04:00:00Z")).toEqual({ early: "unknown", bench: "unknown", late: "assumed:C#2" });
    clearShownLineups(storage, KEY, []);
    expect(storage.getItem(KEY)).toBeNull();
    const context = defaultContext(new Date("2026-12-22T17:00:00Z"), "America/New_York");
    expect(shownLineupsKey(null, context)).not.toBe(shownLineupsKey("me", context));
    expect(shownLineupsKey("me", { ...context, leagueId: "a" })).not.toBe(shownLineupsKey("me", { ...context, leagueId: "b" }));
    expect(shownLineupsKey("me", { ...context, startDate: "2026-12-28", endDate: "2027-01-03" })).toBe(shownLineupsKey("me", context));
    for (let league = 0; league < 12; league++) recordShownLineup(storage, shownLineupsKey(null, { ...context, leagueId: `L${league}` }), { shownAt: `2026-12-22T1${league % 10}:00:0${league % 10}Z`, now: at("2026-12-22T10:00:00Z"), roster, players, games, assignments: lineup, noMoveAssignments: lineup });
    expect(storage.length).toBe(8);
    storage.setItem(KEY, "{broken");
    expect(readShownLineups(storage, KEY)).toEqual({ version: 1, days: {} });
  });
  it("carries on when storage is full", () => {
    const full = { ...memory(), setItem: () => { throw new Error("quota"); } };
    expect(() => recordShownLineup(full as never, KEY, { shownAt: "2026-12-22T20:00:00Z", now: at("2026-12-22T20:00:00Z"), roster, players, games, assignments: lineup, noMoveAssignments: lineup })).not.toThrow();
  });
});
