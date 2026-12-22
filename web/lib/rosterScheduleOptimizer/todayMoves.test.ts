// @vitest-environment node
// Today's two lists (blueprint D2, D3; TJ #334, #343).
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { planRoster } from "./planning";
import type { PlanIntent, PlanningSnapshot } from "./planningTypes";
import { policy, week, WEEK, type Row, type Slots } from "./syntheticWeek.fixture";
import { todayRankings, type DayMoves } from "./todayMoves";
import { defaultIntent } from "./workspace";

beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(policy); });
type Goal = "outcome" | "agp";
const goals = ["outcome", "agp"] as const;
const rank = (snapshot: PlanningSnapshot, goal: Goal, keep: string[] = []) => {
  const intent = { ...defaultIntent(), objective: goal, goalieCoverage: "accept_risk", protectedPlayerIds: keep } as PlanIntent;
  return todayRankings(snapshot, intent, planRoster(snapshot, intent));
};
const rows = (list: DayMoves["matchup"] | undefined) => list?.map(move => [move.playerId, move.dropPlayerId ?? move.reserve?.playerId ?? null, move.day.games, move.day.points, move.matchup.games, move.matchup.points]);
const core: Row = { id: "core", on: [0, 1, 2, 3, 4, 5, 6], value: 3, own: true, keep: true };
const A: Row = { id: "a", on: [0], value: 5 }, B: Row = { id: "b", on: [2, 4, 6], value: 4 };

describe("Today's moves", () => {
  it.each(goals)("lead with the full matchup and name tonight's best, with both gains on each, under %s (TJ's +5 / +12 example)", goal => {
    const { today } = rank(week([core, A, B], { C: 2, G: 0 }, 0, 1), goal);
    expect(today).toMatchObject({ day: WEEK[0], goal: goal === "agp" ? "games" : "points" });
    expect(rows(today!.matchup)).toEqual([["b", null, 0, 0, 3, 12], ["a", null, 1, 5, 1, 5]]);
    expect(rows(today!.tonight)).toEqual([["a", null, 1, 5, 1, 5]]);
    // One add, before the lock, and usable.
    expect(today!.matchup[0]).toMatchObject({ budgetVerified: true, claim: false, reserve: null, steps: [{ type: "add", playerId: "b" }] });
    expect(Date.parse(today!.matchup[0].effectiveAt)).toBeLessThan(Date.parse(`${WEEK[0]}T23:00:00Z`));
  });
  it("charges the drop's lost starts to both gains", () => {
    const holder: Row = { id: "holder", on: [0, 3], value: 2, own: true };
    const { today } = rank(week([core, holder, A, B], { C: 2, G: 0 }, 0, 1), "outcome", ["core"]);
    expect(rows(today!.matchup)).toEqual([["b", "holder", -1, -2, 1, 8], ["a", "holder", 0, 3, -1, 1]]);
    expect(rows(today!.tonight)).toEqual([["a", "holder", 0, 3, -1, 1]]);
    // Most starts: A only swaps one start for another tonight and costs one later, so holding beats him.
    expect(rows(rank(week([core, holder, A, B], { C: 2, G: 0 }, 0, 1), "agp", ["core"]).today!.tonight)).toEqual([]);
  });
  it("offers nothing for today once a game has started, though a later one hasn't, and previews the next day instead", () => {
    const early: Row = { ...core, hour: 20 }, late: Row = { ...A, hour: 23 };
    const open = rank(week([early, late, B], { C: 2, G: 0 }, 0, 1, { asOf: `${WEEK[0]}T19:59:00Z` }), "outcome"), started = week([early, late, B], { C: 2, G: 0 }, 0, 1, { asOf: `${WEEK[0]}T20:00:00Z` });
    // The provider records who was in the lineup when the first game locked.
    started.lockedAssignments = [{ date: WEEK[0], playerId: "core", slotId: "C#1", source: "provider" }];
    const closed = rank(started, "outcome");
    expect(rows(open.today!.tonight)).toEqual([["a", null, 1, 5, 1, 5]]);
    expect(closed.today).toBeNull();
    // Tomorrow has no game for either pickup: B still leads the matchup, and A's game tonight isn't promised.
    expect(closed.next).toMatchObject({ day: WEEK[1], tonight: [] });
    expect(rows(closed.next!.matchup)).toEqual([["b", null, 0, 0, 3, 12]]);
  });
  it("previews the next day with games across an off-day gap", () => {
    const gap: Row[] = [{ ...core, on: [5, 6] }, { id: "sat", on: [5], value: 6 }, { id: "both", on: [5, 6], value: 4 }], result = rank(week(gap, { C: 2, G: 0 }, 0, 1), "outcome");
    expect(result.today).toBeNull();
    expect(result.next!.day).toBe(WEEK[5]);
    expect([rows(result.next!.matchup), rows(result.next!.tonight)]).toEqual([[["both", null, 1, 4, 2, 8], ["sat", null, 1, 6, 1, 6]], [["sat", null, 1, 6, 1, 6], ["both", null, 1, 4, 2, 8]]]);
  });
  it("has nothing for tonight in a next-day league, and times tomorrow's moves today", () => {
    const { today, next } = rank(week([core, A, { ...B, on: [1, 4, 6] }], { C: 2, G: 0 }, 0, 1, { rules: { acquisitionTiming: "next_day" } }), "outcome");
    expect(today).toBeNull();
    expect(rows(next!.matchup)).toEqual([["b", null, 1, 4, 3, 12]]);
    expect([next!.day, next!.matchup[0].effectiveAt]).toEqual([WEEK[1], `${WEEK[1]}T07:00:00.000Z`]);
    expect(Date.parse(next!.matchup[0].steps[0].at)).toBeLessThan(Date.parse(`${WEEK[1]}T07:00:00Z`));
  });
  it("takes a waiver player only when he clears before the first lock, marked as a claim", () => {
    const list = (clearsAt: string) => rank(week([core, { ...A, clearsAt }], { C: 2, G: 0 }, 0, 1, { rules: { waivers: { mode: "priority", remainingBudget: null } } }), "outcome").today!.tonight;
    const [claim] = list(`${WEEK[0]}T20:00:00Z`), counts = Date.parse(claim.effectiveAt);
    expect(claim).toMatchObject({ playerId: "a", claim: true, steps: [{ conditional: true }] });
    expect(counts >= Date.parse(`${WEEK[0]}T20:00:00Z`) && counts < Date.parse(`${WEEK[0]}T23:00:00Z`)).toBe(true);
    expect(list(`${WEEK[0]}T23:00:01Z`)).toEqual([]);
  });
  it("moves an injured-reserve player first when that makes room without a drop", () => {
    const hurt: Row = { id: "hurt", on: [], value: 1, own: true, reserve: ["IR"] }, snapshot = week([core, hurt, B], { C: 2, G: 0 }, 0, 1);
    snapshot.rules.rosterSlots = { ...snapshot.rules.rosterSlots, IR: 1 };
    expect(rank(snapshot, "outcome").today!.matchup[0]).toMatchObject({ playerId: "b", dropPlayerId: null, reserve: { playerId: "hurt", position: "IR" }, matchup: { points: 12 } });
  });
  it("shows a move whose adds left are unknown, but not as usable", () => {
    const snapshot = week([core, A], { C: 2, G: 0 }, 0, 1);
    snapshot.rules.periods = [{ ...snapshot.rules.periods[0], remaining: null, source: "unknown" }];
    expect(rank(snapshot, "outcome").today!.tonight).toMatchObject([{ playerId: "a", budgetVerified: false }]);
  });
  it("never ranks a missing projection as zero", () => {
    const ranked = rank(week([core, A, { ...B, unprojected: true }], { C: 2, G: 0 }, 0, 1), "outcome").today!;
    expect(rows(ranked.matchup)).toEqual([["a", null, 1, 5, 1, 5]]);
    expect(rows(rank(week([core, A, { ...B, unprojected: true }], { C: 2, G: 0 }, 0, 1), "agp").today!.matchup)![0]).toEqual(["b", null, 0, 0, 3, null]);
  });
  it("breaks an exact tie by the last 10, and leaves out moves that only match holding", () => {
    const twin = (id: string, form: number): Row => ({ id, on: [0, 2], value: 2, form }), useless: Row = { id: "idle", on: [], value: 9, own: true };
    expect(rows(rank(week([core, twin("p", 1), twin("q", 4)], { C: 2, G: 0 }, 0, 1), "outcome").today!.matchup)!.map(row => row[0])).toEqual(["q", "p"]);
    const full = rank(week([core, { ...useless, on: [0], value: 5 }, A], { C: 2, G: 0 }, 0, 1), "outcome", ["core"]).today!;
    expect([full.matchup, full.tonight]).toEqual([[], []]);
  });
  it("drops nobody the manager protects", () => {
    const holder: Row = { id: "holder", on: [], value: 1, own: true };
    expect(rank(week([core, holder, A], { C: 2, G: 0 }, 0, 1), "outcome", ["core", "holder"]).today!.matchup).toEqual([]);
  });
});

describe("against every single move", () => {
  /** One night, scored here: points fields only players worth something; starts fields all it can, the best first. A goalie
   * is worth his start chance, never a whole start (TJ #342). */
  const night = (list: Row[], slots: Slots, goal: Goal) => [false, true].reduce((sum, goalie) => {
    const start = (row: Row) => goalie ? row.chance ?? 1 : 1;
    const picked = list.filter(row => !!row.goalie === goalie && (goal === "agp" || row.value > 0)).sort((a, b) => goal === "agp" && start(b) - start(a) || b.value - a.value).slice(0, goalie ? slots.G : slots.C);
    return [sum[0] + picked.reduce((total, row) => total + start(row), 0), sum[1] + picked.reduce((total, row) => total + row.value, 0)];
  }, [0, 0]);
  it.each([["whole", 343], ["by chance", 342]] as const)("finds the best move for tonight and for the matchup, with the right numbers, on seeded weeks (goalie starts %s)", (kind, first) => {
    let seed: number = first; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }, pick = (count: number) => Math.floor(random() * count);
    const seen = { tonight: 0, matchup: 0, differ: 0 };
    for (let round = 0; round < 120; round++) {
      const nights = (most: number) => [0, 1, 2, 3, 4, 5, 6].filter(() => pick(7) < most), slots = { C: 2, G: 1 }, chance = () => kind === "whole" ? {} : { chance: (1 + pick(19)) / 20 };
      const list: Row[] = [{ id: "ka", on: [0, ...nights(3).filter(day => day)], value: 3 + pick(5), own: true, keep: true }, { id: "da", on: nights(4), value: 1 + pick(4), own: true }, { id: "db", on: nights(4), value: 1 + pick(4), own: true },
        { id: "ga", on: nights(3), value: pick(8) - 4 || 1, own: true, goalie: true, ...chance() }, ...["fa", "fb", "fc", "fd"].map(id => ({ id, on: nights(1 + pick(5)), value: 1 + pick(9) })), { id: "gb", on: nights(4), value: pick(9) - 4 || 1, goalie: true, ...chance() }, ...(kind === "whole" ? [] : [{ id: "gc", on: nights(5), value: pick(9) - 4 || 1, goalie: true, ...chance() }])];
      const own = list.filter(row => row.own), days = [0, 1, 2, 3, 4, 5, 6], open = round % 4 === 0;
      for (const goal of goals) {
        const totals = (roster: Row[]) => { const each = days.map(day => night(roster.filter(row => row.on.includes(day)), slots, goal)); return { day: each[0], matchup: each.reduce((sum, one) => [sum[0] + one[0], sum[1] + one[1]], [0, 0]) }; };
        const hold = totals(own), lead = goal === "agp" ? 0 : 1;
        const all = list.filter(row => !row.own).flatMap(add => (open ? [null] : own.filter(row => !row.keep)).map(drop => { const next = totals([...own.filter(row => row !== drop), add]);
          return { add: add.id, day: [next.day[0] - hold.day[0], next.day[1] - hold.day[1]], matchup: [next.matchup[0] - hold.matchup[0], next.matchup[1] - hold.matchup[1]] }; }));
        const { today } = rank(week(list, slots, open ? 2 : 1, 1), goal, ["ka"]);
        for (const [horizon, found] of [["day", today!.tonight], ["matchup", today!.matchup]] as const) {
          const best = Math.max(0, ...all.map(move => move[horizon][lead])), top = found[0]?.[horizon];
          const value = top ? goal === "agp" ? top.games : top.points! : 0;
          expect(value, `${round} ${goal} ${horizon}`).toBeCloseTo(best, 6);
          for (const move of found) {
            // Each number shown belongs to a real single move for that player.
            expect(all.some(one => one.add === move.playerId && Math.abs(one.day[0] - move.day.games) + Math.abs(one.day[1] - move.day.points!) + Math.abs(one.matchup[0] - move.matchup.games) + Math.abs(one.matchup[1] - move.matchup.points!) < 1e-6), `${round} ${goal} ${move.playerId}`).toBe(true);
            expect(goal === "agp" ? move[horizon].games : move[horizon].points!).toBeGreaterThan(0);
          }
          if (top) seen[horizon === "day" ? "tonight" : "matchup"]++;
        }
        if (today!.tonight[0] && today!.matchup[0] && today!.tonight[0].playerId !== today!.matchup[0].playerId) seen.differ++;
      }
    }
    expect(seen.tonight).toBeGreaterThan(80); expect(seen.matchup).toBeGreaterThan(150); expect(seen.differ).toBeGreaterThan(20);
  }, 120_000);
});
