// @vitest-environment node
// V-08: gains in a points league that takes every goalie point away below a minimum. Every surface reads one difference.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { candidatePlanMetrics } from "./candidatePlanMetrics";
import { checkPlanSteps, evaluatePlan, planRoster } from "./planning";
import type { PlanIntent, PlanningSnapshot, PlanStep } from "./planningTypes";
import { comparablePointsDelta, gainIsConditional, goaliePointsOf, type WithGoaliePoints } from "./pointsComparison";
import { planFacts } from "./planFacts";
import type { StreamingChainDetail, StreamingPlanWithAlternatives } from "./streamingChain";
import { policy, week, WEEK, type Row, type Slots } from "./syntheticWeek.fixture";
import { todayRankings } from "./todayMoves";
import { defaultIntent } from "./workspace";

beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(policy); });
const league = (rows: Row[], required: number, credited: number | null, { slots = { C: 2, G: 1 } as Slots, bench = 2, rules = {} } = {}): PlanningSnapshot => {
  const snapshot = week(rows, slots, bench, 1, { rules });
  snapshot.rules.goalieMinimum = { ...snapshot.rules.goalieMinimum, required, credited, counts: "starts", penalty: "lose_goalie_points", periodStart: WEEK[0], periodEnd: "2026-11-02" }; return snapshot;
};
const intentFor = (goalieCoverage: "accept_risk" | "cover" = "accept_risk", keep: string[] = []) => ({ ...defaultIntent(), objective: "outcome", goalieCoverage, protectedPlayerIds: keep }) as PlanIntent;
const swap = (add: string, drop: string, at: string): PlanStep => ({ id: "x", type: "add", playerId: add, dropPlayerId: drop, at, effectiveAt: at, conditional: false, dependsOn: [] });

describe("a move that misses the goalie minimum", () => {
  // Five starts needed. Held, "gb" reaches them; without him every goalie point goes: the totals fall by 5, though the known points rise by 9.
  const rows: Row[] = [{ id: "ka", on: [0, 1, 3, 4, 5], value: 5, own: true, keep: true }, { id: "da", on: [3, 4, 5, 6], value: 5, own: true }, { id: "db", on: [1], value: 3, own: true }, { id: "ga", on: [4, 6], value: 4, own: true, goalie: true, chance: .4 },
    { id: "gb", on: [1, 2, 3, 4, 6], value: 1, own: true, goalie: true, chance: .8 }, { id: "fc", on: [1, 4, 6], value: 3 }, { id: "gd", on: [2, 6], value: 5, goalie: true, chance: .55 }];
  it("shows what it loses, never the known points it seems to win, and isn't offered", () => {
    const snapshot = league(rows, 5, 0, { rules: { acquisitionTiming: "next_day" } }), intent = intentFor("accept_risk", ["ka"]), result = planRoster(snapshot, intent), at = snapshot.context.asOf;
    const plan = evaluatePlan(snapshot, intent, "outcome", [{ ...swap("gd", "gb", at), effectiveAt: `${WEEK[1]}T07:00:00.000Z` }], false);
    // The page's own no-move plan couldn't check every bench choice, so the totals aren't compared directly.
    expect([result.baseline.comparisonEligible, result.baseline.projectedValue, plan.projectedValue]).toEqual([false, 53, 48]);
    expect(comparablePointsDelta(plan, result.baseline)).toBe(-5);
    const { matchup, tonight } = todayRankings(snapshot, intent, result).next!; expect([...matchup, ...tonight].filter(move => move.dropPlayerId === "gb")).toEqual([]);
    for (const move of matchup) expect(move.matchup.points).toBeCloseTo(evaluatePlan(snapshot, intent, "outcome", move.steps, false).projectedValue! - 53, 6);
  });
});

it.each([["accept_risk", 21], ["cover", 22]] as const)("every surface shows the difference of the two plans' own totals, on seeded weeks (%s)", (goalieCoverage, first) => {
  let seed: number = first; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }, pick = (count: number) => Math.floor(random() * count);
  const seen = { today: 0, week: 0, bestFit: 0, alternatives: 0, days: 0, notCompared: 0 };
  for (let round = 0; round < 40; round++) {
    const nights = (most: number) => [0, 1, 2, 3, 4, 5, 6].filter(() => pick(7) < most), goalie = (id: string, own: boolean): Row => ({ id, on: nights(3), value: pick(8) - 1 || 1, own, goalie: true, chance: round % 2 ? 1 : (1 + pick(19)) / 20 });
    const list: Row[] = [{ id: "ka", on: [...new Set([0, ...nights(2)])], value: 5, own: true, keep: true }, { id: "da", on: nights(4), value: 1 + pick(5), own: true }, { id: "db", on: nights(3), value: 1 + pick(5), own: true }, goalie("ga", true), goalie("gb", true),
      ...["fa", "fb"].map(id => ({ id, on: [...new Set([0, ...nights(3)])].sort(), value: 1 + pick(7) })), goalie("gc", false), goalie("gd", false)];
    const snapshot = league(list, 1 + pick(5), 0), intent = intentFor(goalieCoverage, ["ka"]), result = planRoster(snapshot, intent), hold = result.baseline, total = (steps: PlanStep[]) => evaluatePlan(snapshot, intent, "outcome", steps, false).projectedValue! - hold.projectedValue!;
    if (!hold.comparisonEligible) seen.notCompared++;
    const lists = todayRankings(snapshot, intent, result);
    for (const move of [lists.today, lists.next].flatMap(list => list ? [...list.matchup, ...list.tonight] : [])) { seen.today++; expect(move.matchup.points, `${round} Today`).toBeCloseTo(total(move.steps), 6); }
    for (const chain of [...result.streaming?.chains ?? [], ...(result.streaming as StreamingPlanWithAlternatives | undefined)?.alternatives ?? []]) { seen.week++; expect(chain.netPoints, `${round} week plan`).toBeCloseTo(chain.evaluation.projectedValue! - hold.projectedValue!, 6);
      // The running total by day ends at the plan's own difference.
      const days = (chain as StreamingChainDetail).facts!.days; seen.days++; expect(days.at(-1)!.totalPoints, `${round} days`).toBeCloseTo(chain.netPoints!, 6); }
    const outcome = evaluatePlan(snapshot, intent, "outcome", [], false);
    for (const { plans } of candidatePlanMetrics(snapshot, intent).candidates) for (const plan of plans) if (plan.objective === "outcome" && plan.netPoints !== null) { seen.bestFit++; expect(plan.netPoints, `${round} Best Fit`).toBeCloseTo(evaluatePlan(snapshot, intent, "outcome", plan.steps, false).projectedValue! - outcome.projectedValue!, 6); }
    for (const plan of result.alternatives) if (plan.objective === "outcome") { seen.alternatives++; expect(comparablePointsDelta(plan, hold), `${round} alternative`).toBeCloseTo(plan.projectedValue! - hold.projectedValue!, 6); }
  }
  for (const count of [seen.today, seen.week, seen.bestFit, seen.days]) expect(count).toBeGreaterThan(20); if (goalieCoverage === "accept_risk") expect(seen.notCompared).toBeGreaterThan(0);
}, 120_000);

it.each([["accept_risk", 909, 0], ["cover", 909, 10]] as const)("Today leads with the best single move by the plans' own totals, also where the no-move plan can't be compared (%s)", (goalieCoverage, first, atLeast) => {
  let seed: number = first; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }, pick = (count: number) => Math.floor(random() * count); let notCompared = 0;
  for (let round = 0; round < 120; round++) {
    const nights = (most: number) => [0, 1, 2, 3, 4, 5, 6].filter(() => pick(7) < most), goalie = (id: string, own: boolean): Row => ({ id, on: nights(4), value: pick(9) - 3 || 1, own, goalie: true, chance: round % 2 ? 1 : (1 + pick(19)) / 20 });
    const list: Row[] = [{ id: "ka", on: [...new Set([0, ...nights(2)])], value: 5, own: true, keep: true }, { id: "da", on: nights(4), value: 1 + pick(5), own: true }, { id: "db", on: nights(3), value: 1 + pick(5), own: true }, goalie("ga", true), goalie("gb", true),
      ...["fa", "fb"].map(id => ({ id, on: [...new Set([0, ...nights(3)])].sort(), value: 1 + pick(7) })), goalie("gc", false), goalie("gd", false)];
    const snapshot = league(list, 1 + pick(6), 0), intent = intentFor(goalieCoverage, ["ka"]), result = planRoster(snapshot, intent), hold = result.baseline; if (!hold.comparisonEligible) notCompared++;
    const total = (steps: PlanStep[]) => { const plan = evaluatePlan(snapshot, intent, "outcome", steps, false); return plan.legal ? plan.projectedValue! - hold.projectedValue! : -Infinity; };
    const best = Math.max(0, ...list.filter(row => !row.own && row.on.length).flatMap(add => ["da", "db", "ga", "gb"].map(drop => total([swap(add.id, drop, snapshot.context.asOf)])))), lead = todayRankings(snapshot, intent, result).today!.matchup[0];
    expect(lead ? total(lead.steps) : 0, `${round}`).toBeCloseTo(best, 6);
  }
  expect(notCompared).toBeGreaterThanOrEqual(atLeast);
}, 120_000);

describe("while the starts made so far aren't known", () => {
  const rows: Row[] = [{ id: "m", on: [0, 2], value: 3, own: true }, { id: "n", on: [3], value: 1, own: true }, { id: "mg", on: [1, 4], value: 5, own: true, goalie: true }, { id: "f", on: [0, 5], value: 4 }, { id: "pg", on: [0, 2, 5], value: 6, goalie: true }];
  const snapshot = () => league(rows, 3, null, { slots: { C: 1, G: 1 }, bench: 1 }), at = (value: PlanningSnapshot) => value.context.asOf;
  it("a goalie coming or going changes points only if the minimum is reached, and says so; a skater for a skater doesn't depend on it", () => {
    const league = snapshot(), intent = intentFor(), result = planRoster(league, intent), change = (add: string, drop: string) => checkPlanSteps(league, intent, result.baseline, [swap(add, drop, at(league))]);
    // The numbers count every goalie point, as if the minimum were reached: "pg" plays three nights for 6, "mg" two for 5.
    const tried = [change("pg", "n"), change("pg", "mg"), change("f", "mg"), change("f", "n")];
    expect(tried.map(check => [check.netPoints, check.conditional ?? false])).toEqual([[18 - 1, true], [18 - 10, true], [8 - 3 - 10, true], [4, false]]);
    expect(tried.map(check => check.facts!.conditional ?? false)).toEqual([true, true, true, false]);
    // By day: any day on which either plan has a goalie game, for one plan may keep those points and the other lose them (V-09).
    expect(tried[0].facts!.days.map(day => [day.conditional ?? false, day.totalConditional ?? false])).toEqual([0, 1, 2, 3, 4, 5, 6].map(day => [[0, 1, 2, 4, 5].includes(day), true]));
    expect(tried[3].facts!.days.some(day => day.conditional || day.totalConditional)).toBe(false);
  });
  it("Today lists them apart, ranked among themselves, and keeps every one it had; Best Fit marks them", () => {
    const league = snapshot(), intent = intentFor(), result = planRoster(league, intent), today = todayRankings(league, intent, result).today!, brief = (moves: typeof today.matchup, own: "matchup" | "day" = "matchup") => moves.map(move => [move.playerId, move.dropPlayerId, move[own].points, move[own].conditional ?? false]);
    expect([brief(today.matchup), brief(today.conditional!.matchup)]).toEqual([[["f", "n", 4, false]], [["pg", "n", 17, true]]]);
    expect([brief(today.tonight, "day"), brief(today.conditional!.tonight, "day")]).toEqual([[["f", "n", 1, false]], [["pg", "n", 6, true]]]);
    const goalies = (steps: PlanStep[]) => evaluatePlan(league, intent, "outcome", steps, false).assignments.filter(row => row.slotId.startsWith("G#")).map(row => `${row.playerId}${row.date}`).sort().join();
    const plans = candidatePlanMetrics(league, intent).candidates.flatMap(row => row.plans).filter(plan => plan.objective === "outcome");
    expect(plans.length).toBeGreaterThan(3); for (const plan of plans) { expect(plan.netPoints).not.toBeNull(); expect(plan.conditional ?? false, JSON.stringify(plan.steps)).toBe(goalies(plan.steps) !== goalies([])); }
  });
  it("points unknown for another reason stay unknown, without the minimum's words", () => {
    const league = snapshot(); league.forecasts = league.forecasts.filter(row => row.playerId !== "pg"); const intent = intentFor(), result = planRoster(league, intent), check = checkPlanSteps(league, intent, result.baseline, [swap("pg", "n", at(league))]);
    expect([check.netPoints, check.conditional, check.facts!.conditional]).toEqual([null, undefined, undefined]); expect(check.facts!.days.some(day => day.conditional)).toBe(false);
    for (const { plans } of candidatePlanMetrics(league, intent).candidates) for (const plan of plans) if (plan.netPoints === null) expect(plan.conditional).toBeUndefined();
  });
  it("a gain is certain when the starts still to come reach the minimum in both plans, whatever was played so far", () => {
    const league = snapshot(); league.rules.goalieMinimum.required = 2; const intent = intentFor(), hold = planRoster(league, intent).baseline, change = (add: string, drop: string) => checkPlanSteps(league, intent, hold, [swap(add, drop, at(league))]);
    expect(goaliePointsOf(hold)!.state).toBe("kept"); expect([change("pg", "mg"), change("f", "mg")].map(check => [check.netPoints, check.conditional ?? false])).toEqual([[8, false], [-5, false]]);
  });
  it.each([[0, "lost"], [3, "kept"]] as const)("once %i starts are entered every gain is confirmed and ranked normally", (credited, state) => {
    const league = snapshot(); league.rules.goalieMinimum.credited = credited; const intent = intentFor(), result = planRoster(league, intent), { today } = todayRankings(league, intent, result);
    expect(goaliePointsOf(result.baseline)!.state).toBe(state); expect(today!.conditional).toBeUndefined(); for (const move of [...today!.matchup, ...today!.tonight]) expect([move.matchup.conditional, move.day.conditional]).toEqual([undefined, undefined]);
    expect(checkPlanSteps(league, intent, result.baseline, [swap("pg", "mg", at(league))])).toMatchObject({ netPoints: credited ? 8 : 18, meetsGoalieMinimum: true });
  });
});

describe("a goalie who sits can be the one who reaches the minimum (V-09)", () => {
  const LINEUP = { slots: { C: 1, G: 1, IR: 1 } as Slots, bench: 2 }, by = (rows: Row[], required: number, steps: (at: string) => PlanStep[], coverage: "accept_risk" | "cover" = "accept_risk") => {
    const of = (credited: number | null) => { const snapshot = league(rows, required, credited, LINEUP), intent = intentFor(coverage), hold = evaluatePlan(snapshot, intent, "outcome", [], false), plan = evaluatePlan(snapshot, intent, "outcome", steps(snapshot.context.asOf), false); return { hold, plan, gain: comparablePointsDelta(plan, hold)! }; };
    return { ...of(null), exact: Array.from({ length: required + 2 }, (_, credited) => of(credited)) }; };
  const goalies = (plan: { assignments: Array<{ slotId: string; playerId: string; date: string }> }) => plan.assignments.filter(row => row.slotId.startsWith("G#")).map(row => row.playerId + row.date);
  it("dropping him is only a gain if the minimum is reached: +3 shown, really a loss when nobody has started yet", () => {
    // "gb" is projected below zero and sits, but he is the likely starter who can bring the one start "ga" may not.
    const { hold, plan, gain, exact } = by([{ id: "da", on: [0, 2, 3, 4, 5], value: 3, own: true }, { id: "db", on: [2, 4, 6], value: 1, own: true }, { id: "ga", on: [0, 1, 3], value: 2, own: true, goalie: true, chance: .2 }, { id: "gb", on: [2, 3], value: -1, own: true, goalie: true, chance: .9 }, { id: "fa", on: [0, 1, 2, 3, 4, 5], value: 3 }], 1, at => [swap("fa", "gb", at)]);
    expect(goalies(plan)).toEqual(goalies(hold)); expect([gain, gainIsConditional(plan, hold)]).toEqual([3, true]); expect(exact.map(one => [one.gain, gainIsConditional(one.plan, one.hold)])).toEqual([[-2, false], [3, false], [3, false]]);
  });
  it("the same for a move to reserve, and for a goalie added to sit", () => {
    const rows: Row[] = [{ id: "da", on: [2], value: 3, own: true }, { id: "db", on: [4], value: 1, own: true }, { id: "ga", on: [0, 1], value: 4, own: true, goalie: true }, { id: "gb", on: [3], value: -1, own: true, goalie: true, reserve: ["IR"] }, { id: "fa", on: [5], value: 2 }, { id: "gc", on: [5], value: -1, goalie: true }];
    const reserved = by(rows, 3, at => [{ id: "r", type: "reserve", playerId: "gb", reservePosition: "IR", at, effectiveAt: at, conditional: false, dependsOn: [] }, { ...swap("fa", "", at), dropPlayerId: undefined, dependsOn: ["r"] }]);
    expect([reserved.gain, gainIsConditional(reserved.plan, reserved.hold), reserved.exact.map(one => one.gain)]).toEqual([2, true, [-5, 2, 2, 2, 2].map((value, credited) => credited ? value : -5)]);
    const added = by(rows, 4, at => [swap("gc", "db", at)]); expect(goalies(added.plan)).toEqual(goalies(added.hold)); expect([added.gain, gainIsConditional(added.plan, added.hold)]).toEqual([-1, true]); expect(new Set(added.exact.map(one => one.gain)).size).toBeGreaterThan(1);
  });
  it.each([["accept_risk", 1], ["cover", 1], ["accept_risk", 6], ["cover", 6]] as const)("a gain without the words is the same for every number of starts so far, on seeded weeks (%s, goalies projected from -%i)", (coverage, low) => {
    let seed: number = 31 + low; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }, pick = (count: number) => Math.floor(random() * count), seen = { sure: 0, labelled: 0 };
    for (let round = 0; round < 40; round++) {
      const nights = (most: number) => [0, 1, 2, 3, 4, 5, 6].filter(() => pick(7) < most), goalie = (id: string, own: boolean): Row => ({ id, on: nights(3), value: pick(9) - low || 1, own, goalie: true, chance: round % 2 ? 1 : (1 + pick(19)) / 20 });
      const rows: Row[] = [{ id: "da", on: nights(4), value: 1 + pick(5), own: true }, { id: "db", on: nights(3), value: 1 + pick(5), own: true }, goalie("ga", true), goalie("gb", true), { id: "fa", on: nights(3), value: 1 + pick(7) }, goalie("gc", false)], required = 1 + pick(5);
      for (const add of ["fa", "gc"]) for (const drop of ["da", "ga", "gb"]) { const { hold, plan, gain, exact } = by(rows, required, at => [swap(add, drop, at)], coverage);
        if (gainIsConditional(plan, hold)) seen.labelled++; else { seen.sure++; for (const one of exact) expect(one.gain, `${round} ${add} for ${drop}`).toBeCloseTo(gain, 6); } }
    }
    expect(seen.sure).toBeGreaterThan(40); expect(seen.labelled).toBeGreaterThan(40);
  }, 60_000);
});

it("banked goalie points belong to no day, so where only one plan loses them no running total is shown", () => {
  const snapshot = league([{ id: "m", on: [2], value: 3, own: true }, { id: "mg", on: [1, 4], value: 2, own: true, goalie: true }, { id: "f", on: [0, 5], value: 4 }], 3, 1, { slots: { C: 1, G: 1 }, bench: 0 }), intent = intentFor(), steps = [swap("f", "mg", snapshot.context.asOf)];
  const hold = evaluatePlan(snapshot, intent, "outcome", [], false), plan = evaluatePlan(snapshot, intent, "outcome", steps, false), withBank = (one: typeof plan, banked: number): typeof plan & WithGoaliePoints => ({ ...one, goaliePoints: { ...goaliePointsOf(one)!, banked } }), days = (banked: number, one = plan) => planFacts(snapshot, withBank(hold, banked), withBank(one, banked), steps, (id, game) => id === "f" ? 4 : id === "m" ? 3 : game ? 2 : null).days.map(day => day.totalPoints);
  // One start banked and two planned reach three; without "mg" nobody does.
  expect([goaliePointsOf(hold)!.state, goaliePointsOf(plan)!.state, comparablePointsDelta(plan, hold)]).toEqual(["kept", "kept", 8 - 4]);
  const lost: typeof plan & WithGoaliePoints = { ...plan, goaliePoints: { state: "lost", banked: 0, plays: [] } };
  expect(days(0, lost).at(-1)).toBe(4); expect(days(7, lost)).toEqual(days(0).map(() => null)); expect(days(7).at(-1)).toBe(4);
});
it("a league that takes nothing away carries no mark and compares as before", () => {
  const snapshot = league([{ id: "m", on: [2], value: 3, own: true }, { id: "mg", on: [1], value: 5, own: true, goalie: true }, { id: "f", on: [0], value: 4 }], 3, 0, { slots: { C: 1, G: 1 }, bench: 0 }); snapshot.rules.goalieMinimum.penalty = "none";
  const hold = planRoster(snapshot, intentFor()).baseline, plan = evaluatePlan(snapshot, intentFor(), "outcome", [swap("f", "mg", snapshot.context.asOf)], false);
  expect([hold, plan].every(item => !("goaliePoints" in item))).toBe(true); expect(comparablePointsDelta(plan, hold)).toBe(-1);
});
