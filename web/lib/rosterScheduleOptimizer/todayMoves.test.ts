// @vitest-environment node
// Today's two lists (blueprint D2, D3; TJ #334, #343).
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { evaluatePlan, planRoster } from "./planning";
import { localDate, planningDayStart } from "./planningDates";
import type { PlanIntent, PlanningSnapshot, PlanStep } from "./planningTypes";
import { policy, week, WEEK, type Row, type Slots } from "./syntheticWeek.fixture";
import { todayRankings, type DayMoves } from "./todayMoves";
import { comparablePointsDelta } from "./pointsComparison";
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
  it("previews the day the plan starts from, never an earlier one (F-042)", () => {
    const snapshot = week([core, A, { ...B, on: [2, 4] }, { id: "early", on: [1], value: 9 }], { C: 2, G: 0 }, 0, 1), from = (day: number) => rank({ ...snapshot, context: { ...snapshot.context, startDate: WEEK[day] } }, "outcome");
    expect(from(2).next).toMatchObject({ day: WEEK[2] }); expect(rows(from(2).next!.matchup)).toEqual([["b", null, 1, 4, 2, 8]]); expect(from(2).today).toBeNull();
    expect(from(0).today).toMatchObject({ day: WEEK[0] }); expect(from(0).next).toMatchObject({ day: WEEK[1] });
  });
  it("has nothing for tonight in a next-day league, and times tomorrow's moves today", () => {
    const { today, next } = rank(week([core, A, { ...B, on: [1, 4, 6] }], { C: 2, G: 0 }, 0, 1, { rules: { acquisitionTiming: "next_day" } }), "outcome");
    expect(today).toBeNull();
    expect(rows(next!.matchup)).toEqual([["b", null, 1, 4, 3, 12]]);
    expect([next!.day, next!.matchup[0].effectiveAt]).toEqual([WEEK[1], `${WEEK[1]}T07:00:00.000Z`]);
    expect(Date.parse(next!.matchup[0].steps[0].at)).toBeLessThan(Date.parse(`${WEEK[1]}T07:00:00Z`));
  });
  describe("in a next-day league, the dropped player stays until the pickup counts", () => {
    const next = (list: Row[], goal: Goal, keep: string[] = [], asOf?: string, change = (_: PlanningSnapshot) => {}) => {
      const snapshot = week(list, { C: 1, G: 0 }, 0, 1, { ...(asOf ? { asOf } : {}), rules: { acquisitionTiming: "next_day", waivers: { mode: "priority", remainingBudget: null } } }); change(snapshot);
      return rank(snapshot, goal, keep).next!;
    };
    const tonight: Row = { id: "tonight", on: [0], value: 6, own: true }, tomorrow: Row = { id: "tomorrow", on: [1], value: 4 }, found = [["tomorrow", "tonight", 1, 4, 1, 4]];
    describe("league midnight before the 3 a.m. Eastern add reset", () => {
      const idle: Row = { id: "idle", on: [2], value: 2, own: true };
      const late = (zone: string, early: string, goal: Goal, { reverse = false, bench = 0, out = "" } = {}) => {
        const date = (offset: number) => new Date(Date.parse(early) + offset * 86400000).toISOString().slice(0, 10);
        const list = [tonight, idle, tomorrow];
        return next(reverse ? list.reverse() : list, goal, ["idle"], `${date(-1)}T14:00:00Z`, snapshot => {
          Object.assign(snapshot.context, { timeZone: zone, startDate: date(-1), endDate: date(5) });
          snapshot.rules.rosterSlots = { C: 2 - bench, G: 0, BN: bench };
          Object.assign(snapshot.rules.periods[0], { start: planningDayStart(date(-1)), end: planningDayStart(date(6)) });
          for (const game of snapshot.games) {
            game.startsAt = game.id === "tonight-0" ? early : `${date(game.id === "idle-2" ? 1 : 0)}T23:00:00Z`;
            game.date = localDate(game.startsAt, zone);
            const forecast = snapshot.forecasts.find(row => row.gameId === game.id)!;
            forecast.expiresAt = forecast.issuedContext!.scheduledAt = game.startsAt;
            if (forecast.playerId === out) forecast.appearanceProbability = 0;
          }
        });
      };
      const nights = [
        ["America/St_Johns", "2026-10-27T02:30:00Z", "07"],
        ["America/Halifax", "2026-10-27T03:00:00Z", "07"],
        ["America/St_Johns", "2026-11-01T02:30:00Z", "08"],
        ["America/Halifax", "2026-11-01T03:00:00Z", "08"],
        ["America/St_Johns", "2027-03-14T03:30:00Z", "07"],
        ["America/Halifax", "2027-03-14T04:00:00Z", "07"],
      ] as const;
      for (const [zone, midnight, reset] of nights) {
        it.each(goals)(`keeps the earlier start around ${midnight} in ${zone} under %s, in either row order`, goal => {
          for (const ms of [-1, 0, 1]) for (const reverse of [false, true]) {
            const early = new Date(Date.parse(midnight) + ms).toISOString(), result = late(zone, early, goal, { reverse });
            const day = midnight.slice(0, 10);
            expect([result.day, rows(result.matchup), rows(result.tonight)], `${early} reversed=${reverse}`).toEqual([day, found, found]);
            for (const move of [...result.matchup, ...result.tonight]) expect(move.effectiveAt).toBe(`${day}T${reset}:00:00.000Z`);
          }
        });
      }
      it.each(goals)("keeps Eastern, lineup capacity and ruled-out skaters distinct under %s", goal => {
        const zone = "America/St_Johns", early = "2026-10-27T02:30:00Z";
        for (const result of [late("America/New_York", early, goal), late("America/New_York", "2026-10-27T03:00:00Z", goal), late(zone, early, goal, { out: "tonight" })])
          expect([rows(result.matchup), rows(result.tonight)]).toEqual([found, found]);
        for (const result of [late(zone, early, goal, { bench: 1 }), late(zone, early, goal, { out: "tomorrow" }), late(zone, "2026-10-27T07:00:00Z", goal)])
          expect([result.matchup, result.tonight]).toEqual([[], []]);
      });
    });
    describe("a pickup idle on the date of the reset", () => {
      const scheduled = (list: (Row & { hours: number[] })[], zone: string, slots: Slots, bench = 0, adds = 1) => {
        const snapshot = week(list, slots, bench, adds, { rules: { acquisitionTiming: "next_day", waivers: { mode: "priority", remainingBudget: null } } });
        snapshot.context.timeZone = zone;
        for (const row of list) row.on.forEach((day, index) => {
          const game = snapshot.games.find(item => item.id === `${row.id}-${day}`)!;
          game.startsAt = new Date(Date.parse(WEEK[day] + "T00:00:00Z") + row.hours[index] * 3600000).toISOString();
          game.date = localDate(game.startsAt, zone);
          const forecast = snapshot.forecasts.find(item => item.gameId === game.id)!;
          forecast.expiresAt = forecast.issuedContext!.scheduledAt = game.startsAt;
        });
        return snapshot;
      };
      const later = (hour: number, clearsAt?: string) => [
        { id: "Rowan", own: true, on: [0], hours: [hour], value: 6 },
        { id: "Lee", own: true, on: [1], hours: [23], value: 2 },
        { id: "Kit", on: [2], hours: [23], value: 4, clearsAt },
      ];
      it.each(goals)("keeps Rowan's start and adds Kit only to the matchup under %s", goal => {
        for (const [zone, hour] of [["America/St_Johns", 26.5], ["America/Halifax", 27], ["America/New_York", 26.5]] as const) {
          for (const ms of [-1, 0, 1]) for (const reverse of [false, true]) {
            const list = later(hour + ms / 3600000);
            const snapshot = scheduled(reverse ? list.reverse() : list, zone, { C: 2, G: 0 });
            const { today, next } = rank(snapshot, goal, ["Lee"]);
            expect(today).toBeNull();
            expect(next!.day).toBe(WEEK[1]);
            expect(rows(next!.matchup), `${zone} ${ms} ${reverse}`).toEqual([["Kit", "Rowan", 0, 0, 1, 4]]);
            expect(next!.tonight).toEqual([]);
            expect(next!.matchup[0]).toMatchObject({ budgetVerified: true, effectiveAt: "2026-10-27T07:00:00.000Z" });
          }
        }
      });
      it("keeps the actual claim time and refuses claims at or after Tuesday's first lock", () => {
        const claim = (at: string) => rank(scheduled(later(26.5, at), "America/St_Johns", { C: 2, G: 0 }), "outcome", ["Lee"]).next!;
        const clears = "2026-10-27T22:59:59.999Z";
        expect(claim(clears).matchup).toMatchObject([{ playerId: "Kit", dropPlayerId: "Rowan", claim: true, effectiveAt: clears, matchup: { games: 1, points: 4 } }]);
        for (const at of ["2026-10-27T23:00:00Z", "2026-10-27T23:00:00.001Z"])
          expect(claim(at)).toMatchObject({ tonight: [], matchup: [] });
      });
      it("compares a drop at reset even when the same player was tried on reserve at request time", () => {
        const [rowan, lee, kit] = later(26.5);
        const snapshot = scheduled([{ ...rowan, reserve: ["IR"] }, lee, { ...kit, value: 8 }], "America/St_Johns", { C: 2, G: 0, IR: 1 });
        const moves = rank(snapshot, "outcome", ["Lee"]).next!;
        // Reserve would lose six points at midnight. A drop at 07:00Z preserves all six.
        expect(moves.matchup).toMatchObject([{ playerId: "Kit", dropPlayerId: "Rowan", reserve: null, matchup: { games: 1, points: 8 } }]);
        expect(moves.tonight).toEqual([]);
      });
      it("keeps the better legal drop when the pickup first plays after local midnight on the next slate (London 35/206)", () => {
        // Hours past UTC midnight of each schedule day. Games beyond the league's last date are excluded.
        const snapshot = scheduled([
          { id: "own0", own: true, positions: ["C", "D"], on: [0, 1, 4, 5], hours: [26, 26.5, 23, 26.5], value: 3.7 },
          { id: "own1", own: true, positions: ["C", "D"], on: [0, 1, 3, 4, 6], hours: [23, 23, 26.5, 24, 17], value: 1.7, reserve: ["IR"] },
          { id: "own2", own: true, on: [1, 2, 3], hours: [26.5, 24, 24], value: 6.1 },
          { id: "own3", own: true, on: [1, 4], hours: [17, 26], value: 6.9 },
          { id: "own4", own: true, on: [2, 3, 4], hours: [23, 24, 27.5], value: 3.9 },
          { id: "free0", positions: ["D"], on: [0, 3, 5], hours: [26.5, 26, 17], value: 1.7 },
          { id: "free1", on: [0, 2, 4, 5], hours: [26, 17, 23, 26.5], value: 3.7 },
          { id: "free2", positions: ["C", "D"], on: [1, 5, 6], hours: [24, 17, 23], value: 4.6 },
          { id: "free3", on: [0, 6], hours: [17, 17], value: 4.7 },
          { id: "free4", on: [0, 3, 4], hours: [26.5, 23, 24], value: 4.2 },
          { id: "gown", own: true, goalie: true, on: [0, 3, 4, 5], hours: [27.5, 17, 27.5, 27], value: 3.4 },
          { id: "gfree", goalie: true, on: [3, 4], hours: [27, 27.5], value: 3.2 },
        ], "Europe/London", { C: 2, D: 1, G: 1 }, 2, 2);
        const moves = rank(snapshot, "agp").next!;
        for (const list of [moves.matchup, moves.tonight]) {
          expect(list).toMatchObject([{ playerId: "free2", dropPlayerId: "own4", day: { games: 1, points: 4.6 }, matchup: { games: 1 } }]);
          expect(list[0].matchup.points).toBeCloseTo(3.8, 8);
        }
      });
    });
    it.each(goals)("so his game tonight costs nothing, under %s", goal => {
      const { day, matchup, tonight: first } = next([tonight, tomorrow], goal);
      expect([day, rows(matchup), rows(first)]).toEqual([WEEK[1], found, found]);
      expect(matchup[0].effectiveAt).toBe(`${WEEK[1]}T07:00:00.000Z`);
    });
    it.each(goals)("but his game tomorrow does, under %s", goal => {
      expect(rows(next([{ ...tonight, on: [0, 1], value: 3 }, { ...tomorrow, on: [1, 2] }], goal).matchup)).toEqual([["tomorrow", "tonight", 0, 1, 1, 5]]);
    });
    it.each(goals)("also when his game tonight has begun and he is locked for it, under %s", goal => {
      const locked = next([tonight, tomorrow], goal, [], `${WEEK[0]}T23:30:00Z`, snapshot => { snapshot.lockedAssignments = [{ date: WEEK[0], playerId: "tonight", slotId: "C#1", source: "provider" }]; });
      expect(rows(locked.matchup)).toEqual(found);
    });
    it("and until a waiver claim clears", () => {
      const [claim] = next([tonight, { ...tomorrow, clearsAt: `${WEEK[1]}T17:00:00Z` }], "outcome").matchup;
      expect(rows([claim])).toEqual(found); expect(claim).toMatchObject({ claim: true, effectiveAt: `${WEEK[1]}T17:00:00Z` });
    });
    it.each([[0, null], [1, 4]] as const)("while a player moved to reserve leaves when the add is made (his games: day %i)", (day, points) => {
      // The spot has to be open when the add is requested, so a game tonight is lost with him.
      const hurt: Row = { ...tonight, on: day ? [] : [0], reserve: ["IR"] }, list = next([hurt, tomorrow], "outcome", ["tonight"], undefined, snapshot => { snapshot.rules.rosterSlots = { ...snapshot.rules.rosterSlots, IR: 1 }; });
      expect(list.matchup.map(move => [move.reserve?.playerId, move.matchup.points])).toEqual(points === null ? [] : [["tonight", points]]);
    });
  });
  it("takes a waiver player only when he clears before the first lock, marked as a claim", () => {
    const list = (clearsAt: string) => rank(week([core, { ...A, clearsAt }], { C: 2, G: 0 }, 0, 1, { rules: { waivers: { mode: "priority", remainingBudget: null } } }), "outcome").today!.tonight;
    const [claim] = list(`${WEEK[0]}T20:00:00Z`), counts = Date.parse(claim.effectiveAt);
    expect(claim).toMatchObject({ playerId: "a", claim: true, steps: [{ conditional: true }] });
    expect(counts >= Date.parse(`${WEEK[0]}T20:00:00Z`) && counts < Date.parse(`${WEEK[0]}T23:00:00Z`)).toBe(true);
    expect(list(`${WEEK[0]}T23:00:01Z`)).toEqual([]);
  });
  it.each(goals)("needs the claim to clear before the first lock, not at it, even for a later game that night, under %s", goal => {
    const adds = (clears: string) => rank(week([{ ...core, hour: 20 }, { ...A, hour: 23, clearsAt: `${WEEK[0]}T${clears}Z` }], { C: 2, G: 0 }, 0, 1, { rules: { waivers: { mode: "priority", remainingBudget: null } } }), goal).today!.tonight.map(move => move.playerId);
    expect([adds("19:59:59.999"), adds("20:00:00.000"), adds("20:00:00.001")]).toEqual([["a"], [], []]);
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

describe("beside the week plan's drop for the same pickup (TJ #533)", () => {
  /** Today's list when the week plan makes these moves. */
  const beside = (list: Row[], goal: Goal, plan: Array<[add: string, drop: string | null, day: number]>, keep = ["core"], slots: Slots = { C: 2, G: 0 }, bench = 1) => {
    const snapshot = week(list, slots, bench, 2), intent = { ...defaultIntent(), objective: goal, goalieCoverage: "accept_risk", protectedPlayerIds: keep } as PlanIntent, result = planRoster(snapshot, intent), chain = result.streaming!.chains[0];
    const steps = plan.map(([playerId, dropPlayerId, day], index) => ({ id: `plan:${index}`, type: "add" as const, playerId, ...(dropPlayerId ? { dropPlayerId } : {}), at: `${WEEK[day]}T07:00:00.000Z`, effectiveAt: `${WEEK[day]}T07:00:00.000Z`, conditional: true, dependsOn: [] }));
    return todayRankings(snapshot, intent, { ...result, streaming: { ...result.streaming!, chains: [{ ...chain, steps }] } }).today!;
  };
  // Dropping "early" costs nothing, as "late" plays that night anyway; dropping "late" costs 2 that night and 3 later.
  const idle = (id: string): Row => ({ id, on: [], value: 1, own: true }), early: Row = { id: "early", on: [1], value: 1, own: true }, late: Row = { id: "late", on: [1, 4], value: 3, own: true };
  it.each(goals)("takes it when the gain is the same, whichever of the two the plan names, under %s", goal => {
    for (const drop of ["one", "two"]) { const [move] = beside([core, idle("one"), idle("two"), A], goal, [["a", drop, 0]]).matchup; expect(move).toMatchObject({ playerId: "a", dropPlayerId: drop, steps: [{ dropPlayerId: drop }] }); expect(move.planDrop).toBeUndefined(); }
  });
  it.each(goals)("keeps its own when the plan's costs more today, and carries what that would give, under %s", goal => {
    const [move] = beside([core, early, late, { ...A, on: [0, 5] }], goal, [["a", "late", 5]]).matchup;
    expect(move).toMatchObject({ playerId: "a", dropPlayerId: "early", planDrop: { dropPlayerId: "late", span: "matchup" } });
    expect(move.planDrop!.gain[goal === "agp" ? "games" : "points"]!).toBeLessThan(move.matchup[goal === "agp" ? "games" : "points"]!); expect(move.planDrop!.gain.points).toBe(10 - 5);
  });
  it("doesn't take one that is level tonight but worse for the matchup", () => {
    const list = beside([core, early, late, A], "outcome", [["a", "late", 5]]).tonight; expect(list[0]).toMatchObject({ playerId: "a", dropPlayerId: "early", planDrop: { span: "matchup", gain: { points: 5 - 5 } } });
  });
  it("never drops somebody where nobody has to go", () => {
    const hurt: Row = { id: "hurt", on: [], value: 1, own: true, reserve: ["IR"] }, [move] = beside([core, hurt, idle("one"), B], "outcome", [["b", "one", 2]], ["core"], { C: 2, G: 0, IR: 1 }).matchup;
    expect(move).toMatchObject({ playerId: "b", dropPlayerId: null, reserve: { playerId: "hurt" } }); expect(move.planDrop).toBeUndefined();
  });
  it("leaves out a player the plan picks up first, or one the manager protects", () => {
    const [first] = beside([core, idle("one"), A, B], "outcome", [["a", "one", 0], ["b", "a", 1]], ["core"], { C: 2, G: 0 }, 0).matchup; expect(first).toMatchObject({ playerId: "b", dropPlayerId: "one" }); expect(first.planDrop).toBeUndefined();
    const [kept] = beside([core, idle("one"), idle("two"), A], "outcome", [["a", "two", 0]], ["core", "two"]).matchup; expect(kept).toMatchObject({ dropPlayerId: "one" }); expect(kept.planDrop).toBeUndefined();
  });
  it("says nothing where the plan has another pickup, or the same drop", () => {
    for (const plan of [[["b", "one", 0]], [["a", "one", 3]], []] as Array<Array<[string, string, number]>>) expect(beside([core, idle("one"), A, B], "outcome", plan, ["core"], { C: 2, G: 0 }, 0).tonight[0]).toMatchObject({ playerId: "a", dropPlayerId: "one" });
    expect(beside([core, idle("one"), A, B], "outcome", [["b", "one", 0]], ["core"], { C: 2, G: 0 }, 0).tonight[0].planDrop).toBeUndefined(); expect(beside([core, idle("one"), A], "outcome", [["a", "one", 3]], ["core"], { C: 2, G: 0 }, 0).matchup[0].planDrop).toBeUndefined();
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
  it.each([["whole", 343, "same_day"], ["by chance", 342, "same_day"], ["by chance", 341, "next_day"]] as const)("finds the best move for tonight and for the matchup, with the right numbers, on seeded weeks (goalie starts %s, seed %i, %s adds)", (kind, first, acquisitionTiming) => {
    // A next-day add counts from tomorrow: until then the roster is the one that was held.
    const starts = acquisitionTiming === "next_day" ? 1 : 0;
    let seed: number = first; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }, pick = (count: number) => Math.floor(random() * count);
    const seen = { tonight: 0, matchup: 0, differ: 0 };
    for (let round = 0; round < 120; round++) {
      const nights = (most: number) => [0, 1, 2, 3, 4, 5, 6].filter(() => pick(7) < most), slots = { C: 2, G: 1 }, chance = () => kind === "whole" ? {} : { chance: (1 + pick(19)) / 20 };
      const list: Row[] = [{ id: "ka", on: [...new Set([0, starts, ...nights(3).filter(day => day)])], value: 3 + pick(5), own: true, keep: true }, { id: "da", on: nights(4), value: 1 + pick(4), own: true }, { id: "db", on: nights(4), value: 1 + pick(4), own: true },
        { id: "ga", on: nights(3), value: pick(8) - 4 || 1, own: true, goalie: true, ...chance() }, ...["fa", "fb", "fc", "fd"].map(id => ({ id, on: nights(1 + pick(5)), value: 1 + pick(9) })), { id: "gb", on: nights(4), value: pick(9) - 4 || 1, goalie: true, ...chance() }, ...(kind === "whole" ? [] : [{ id: "gc", on: nights(5), value: pick(9) - 4 || 1, goalie: true, ...chance() }])];
      const own = list.filter(row => row.own), days = [0, 1, 2, 3, 4, 5, 6], open = round % 4 === 0;
      for (const goal of goals) {
        const totals = (roster: Row[]) => { const each = days.map(day => night((day < starts ? own : roster).filter(row => row.on.includes(day)), slots, goal)); return { day: each[starts], matchup: each.reduce((sum, one) => [sum[0] + one[0], sum[1] + one[1]], [0, 0]) }; };
        const hold = totals(own), lead = goal === "agp" ? 0 : 1;
        const all = list.filter(row => !row.own).flatMap(add => (open ? [null] : own.filter(row => !row.keep)).map(drop => { const next = totals([...own.filter(row => row !== drop), add]);
          return { add: add.id, day: [next.day[0] - hold.day[0], next.day[1] - hold.day[1]], matchup: [next.matchup[0] - hold.matchup[0], next.matchup[1] - hold.matchup[1]] }; }));
        const lists = rank(week(list, slots, open ? 2 : 1, 1, { rules: { acquisitionTiming } }), goal, ["ka"]), today = starts ? lists.next : lists.today;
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

describe("a points league that takes every goalie point away below a minimum (V-07)", () => {
  const minimum = (rows: Row[], required: number, slots: Slots, bench: number, rules: object = {}) => { const snapshot = week(rows, slots, bench, 1, { rules });
    snapshot.rules.goalieMinimum = { ...snapshot.rules.goalieMinimum, required, credited: 0, counts: "starts", penalty: "lose_goalie_points", periodStart: WEEK[0], periodEnd: "2026-11-02" }; return snapshot; };
  it.each([["same_day", 0], ["next_day", 1]] as const)("finds the goalie who reaches the minimum (%s adds)", (acquisitionTiming, day) => {
    // Held: 3 + 9, the goalie's 5 is lost. With "pg" for "m" the three starts are reached: 9 + 5 + 2.
    const snapshot = minimum([{ id: "m", on: [2], value: 3, own: true }, { id: "x", on: [3], value: 9, own: true }, { id: "mg", on: [4], value: 5, own: true, goalie: true }, { id: "pg", on: [day, 5], value: 1, goalie: true }], 3, { C: 1, G: 1 }, 1, { acquisitionTiming });
    const lists = rank(snapshot, "outcome"); expect(rows((lists.today ?? lists.next)!.matchup)).toEqual([["pg", "m", 1, 1, 1, 4]]);
  });
  it("doesn't charge a drop for goalie points that are lost anyway", () => {
    // Two starts at most, three needed: "mg" is worth nothing, "m" is worth 3.
    const snapshot = minimum([{ id: "m", on: [2], value: 3, own: true }, { id: "mg", on: [4, 5], value: 5, own: true, goalie: true }, { id: "f", on: [0, 1], value: 4 }], 3, { C: 1, G: 1 }, 0);
    expect(rows(rank(snapshot, "outcome").today!.matchup)).toEqual([["f", "mg", 1, 4, 0, 8]]);
  });
  it("charges the drop that would miss it", () => {
    const snapshot = minimum([{ id: "m", on: [2], value: 3, own: true }, { id: "mg", on: [4, 5], value: 1, own: true, goalie: true }, { id: "ng", on: [3], value: 6, own: true, goalie: true }, { id: "f", on: [0, 1], value: 2 }], 3, { C: 1, G: 1 }, 1);
    // Without "mg" his 2 points go, and the other goalie's 6 with them.
    expect(rows(rank(snapshot, "outcome").today!.matchup)).toEqual([["f", "m", 1, 2, 1, 1]]);
  });
  it.each([["accept_risk", "same_day", 11], ["accept_risk", "next_day", 12], ["cover", "same_day", 13]] as const)("leads with the best single move the evaluator knows, on seeded weeks (%s, %s)", (goalieCoverage, acquisitionTiming, first) => {
    let seed: number = first; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }, pick = (count: number) => Math.floor(random() * count), day = acquisitionTiming === "next_day" ? 1 : 0;
    const seen = { goalie: 0, dropped: 0, moves: 0 };
    for (let round = 0; round < 60; round++) {
      const nights = (most: number) => [1, 2, 3, 4, 5, 6].filter(() => pick(7) < most), goalie = (id: string, own: boolean): Row => ({ id, on: nights(3), value: pick(8) - 1 || 1, own, goalie: true, chance: round % 2 ? 1 : (1 + pick(19)) / 20 });
      const list: Row[] = [{ id: "ka", on: [...new Set([0, 1, ...nights(2)])], value: 5, own: true, keep: true }, { id: "da", on: nights(4), value: 1 + pick(5), own: true }, { id: "db", on: nights(3), value: 1 + pick(5), own: true }, goalie("ga", true), goalie("gb", true),
        ...["fa", "fb", "fc"].map(id => ({ id, on: [...new Set([day, ...nights(3)])].sort(), value: 1 + pick(7) })), goalie("gc", false), goalie("gd", false)];
      const snapshot = minimum(list, 1 + pick(5), { C: 2, G: 1 }, 2, { acquisitionTiming }), intent = { ...defaultIntent(), objective: "outcome", goalieCoverage, protectedPlayerIds: ["ka"] } as PlanIntent, result = planRoster(snapshot, intent), lists = todayRankings(snapshot, intent, result), found = (lists.today ?? lists.next)!.matchup;
      const hold = result.baseline, at = snapshot.context.asOf, effectiveAt = day ? `${WEEK[1]}T07:00:00.000Z` : at;
      const all = list.filter(row => !row.own && row.on.length).flatMap(add => ["da", "db", "ga", "gb"].map(drop => { const plan = evaluatePlan(snapshot, intent, "outcome", [{ id: "x", type: "add", playerId: add.id, dropPlayerId: drop, at, effectiveAt, conditional: false, dependsOn: [] }] as PlanStep[], false);
        return { add: add.id, drop, gain: plan.legal ? comparablePointsDelta(plan, hold)! : -Infinity }; })), best = Math.max(0, ...all.map(move => move.gain));
      expect(found[0]?.matchup.points ?? 0, `${round}`).toBeCloseTo(best, 6);
      // Every pickup stands there with his own best drop.
      for (const move of found) { seen.moves++; expect(move.matchup.points, `${round} ${move.playerId}`).toBeCloseTo(Math.max(...all.filter(one => one.add === move.playerId).map(one => one.gain)), 6); if (move.playerId.startsWith("g")) seen.goalie++; if (move.dropPlayerId?.startsWith("g")) seen.dropped++; }
    }
    expect(seen.moves).toBeGreaterThan(60); expect(seen.goalie).toBeGreaterThan(10); expect(seen.dropped).toBeGreaterThan(10);
  }, 60_000);
});
