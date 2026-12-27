import { beforeEach, describe, expect, it, vi } from "vitest";
import * as contributions from "../player-forecasts/planningContributions";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "../player-forecasts/rsoUsePolicy.fixtures";
import { RESERVE_FORECAST_NOTES } from "../rosterScheduleData/bridgeForecastWire";
import { evaluatePlan, evaluateScenarioPlan, forecastAllows, gameForecastPoints, LATER_IMPACT_USE } from "./planning";
import { netStarts, startCounts } from "./startCounts";
import type { PlanEvaluation, PlanIntent, PlanningPlayer, PlanningSnapshot } from "./planningTypes";

/** Astra J04: one goalie starts a team's game. Once he is confirmed, a teammate's start for it is a known 0, also without a
 * chance or a forecast row of his own. Made-up goalies only. */
beforeEach(() => { vi.restoreAllMocks(); vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixtureRsoPolicy(["fixture"], ["pts"])); });
const intent: PlanIntent = { revision: 1, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk", goalieWindow: "any", goalieSplit: "mon_thu", alternativeCount: 5 };
const day = (index: number) => `2026-10-0${5 + index}`;
type Chance = number | null | "confirmed" | "expired" | "no row";
/** [id, team, [day, chance, points]...]; `free` for a free agent. */
type Goalie = { id: string; team: string; free?: true; at?: "C"; games: Array<[number, Chance, number | null]> };
/** `numbers`: whether teammates share the NHL team number, as real players do ("same"), have different ones or none. */
type Numbers = "same" | "different" | "none";
function week(rows: Goalie[], { numbers = "same" as Numbers, slots = { G: 1, C: 1, BN: 3 } as Record<string, number>, locks = [] as Array<[number, string, string | null]>, minimum = {}, weekly = false } = {}): PlanningSnapshot {
  const asOf = "2026-10-04T12:00:00Z", cutoffAt = "2026-10-04T10:00:00Z", teams = [...new Set(rows.map(row => row.team))], number = (row: Goalie, index: number) => numbers === "none" ? null : numbers === "same" ? 50 + teams.indexOf(row.team) : index + 1;
  const players = rows.map((row, index) => ({ id: row.id, nhlId: index + 1, nhlTeamId: number(row, index), rosterRevision: "r", name: row.id, teamAbbreviation: row.team, eligiblePositions: [row.at ?? "G"],
    playerClass: row.at ? "skater" : "goalie", availability: row.free ? "free_agent" : "rostered", eligibilityVerified: true, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }) as unknown as PlanningPlayer);
  const at = (index: number) => `${day(index)}T23:00:00Z`, id = (row: Goalie, index: number) => `${row.team}-${index}`;
  const games = [...new Map(rows.flatMap(row => row.games.map(([index]) => [id(row, index), { id: id(row, index), scheduleRevision: "s", date: day(index), startsAt: at(index), teamAbbreviation: row.team, opponent: "X", home: true, status: "scheduled" as const }] as const))).values()];
  return { id: "s", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: day(0), endDate: day(2), timeZone: "UTC", asOf }, players,
    roster: players.filter(player => player.availability === "rostered").map(player => ({ playerId: player.id, position: "active" })), games,
    forecasts: rows.flatMap((row, order) => row.games.filter(([, chance]) => chance !== "no row").map(([index, chance, points]) => ({ playerId: row.id, gameId: id(row, index), ...fixtureRsoBound("fixture", cutoffAt, ["pts"]), stats: { pts: points }, conditioning: "unconditional" as const,
      sourceKind: "detailed" as const, sourceWatermark: "f", cutoffAt, issuedAt: cutoffAt, expiresAt: chance === "expired" ? "2026-10-04T11:00:00Z" : at(index), modelVersion: "fixture", revisionId: "r", issuedContext: { version: "forge-issued-context-v1" as const, playerId: row.id, gameId: id(row, index), nhlPlayerId: order + 1,
        teamId: number(row, order), seasonId: 20262027, scheduledAt: at(index), scheduleRevision: "s", rosterRevision: "r", observedAt: cutoffAt, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] },
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, startProbability: chance === "confirmed" || chance === "expired" ? 1 : chance, confirmedStart: chance === "confirmed" || chance === "expired", limitations: [] }))),
    rules: { lineupMode: weekly ? "weekly" : "daily", rosterSlots: slots, lineupPeriods: weekly ? [{ id: "w", start: "2026-10-05T04:00:00Z", end: "2026-10-12T04:00:00Z", lockAt: "2026-10-05T04:00:00Z" }] : [], acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "p", start: "2026-10-04T00:00:00Z", end: "2026-10-12T00:00:00Z", remaining: 1, source: "manager" }], scoring: { mode: "points", weights: { pts: 1 }, categories: [] },
      goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none", ...minimum }, unsupported: [] },
    lockedAssignments: locks.map(([index, playerId, slotId]) => ({ date: day(index), playerId, slotId })), realized: { pts: 0 }, opponent: null,
    evidence: { schedule: { source: "s", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } } as unknown as PlanningSnapshot;
}
type Goal = "agp" | "outcome";
const run = (data: PlanningSnapshot, objective: Goal = "agp", steps: PlanIntent["steps"] = [], coverage: PlanIntent["goalieCoverage"] = "accept_risk") => evaluatePlan(data, { ...intent, goalieCoverage: coverage }, objective, steps, false);
const swap = (id: string, out: string): PlanIntent["steps"] => [{ id: "swap", type: "add", playerId: id, dropPlayerId: out, at: "2026-10-04T13:00:00Z", effectiveAt: "2026-10-04T13:00:00Z", conditional: true, dependsOn: [] }];
const inGoal = (plan: PlanEvaluation) => plan.assignments.filter(row => row.slotId.startsWith("G#")).map(row => row.playerId).sort();
/** What a manager sees of it. */
const seen = (plan: PlanEvaluation) => ({ goalies: inGoal(plan), starts: startCounts(plan), minimum: plan.goalie, points: plan.projectedValue, inputs: plan.forecastInputs!.map(row => [row.playerId, row.startProbability, row.confirmedStart]) });
const starter = (more: Partial<Goalie> = {}): Goalie => ({ id: "one", team: "TOR", games: [[0, "confirmed", 4]], ...more }), mate = (chance: Chance, points: number | null = null): Goalie => ({ id: "two", team: "TOR", games: [[0, chance, points]] });
const other = (id: string, index: number, chance: Chance, points: number | null = 2, free?: true): Goalie => ({ id, team: id.toUpperCase(), games: [[index, chance, points]], ...(free ? { free } : {}) });
const window = { periodStart: day(0), periodEnd: day(3), counts: "starts" };
const goals = ["agp", "outcome"] as const, groups = ["same", "different"] as const, none = { confirmedStarts: 0, unknown: [] };

describe.each(groups)("a confirmed goalie settles his teammate (J04), team numbers %s: changed", numbers => {
  describe.each(goals)("%s", goal => {
    it.each([["no chance", null], ["no forecast row", "no row"]] as const)("a teammate with %s counts a known 0 when the starter sits on my bench or is a free agent", (_label, chance) => {
      const bench = run(week([starter(), mate(chance)], { numbers, locks: [[0, "one", null], [0, "two", "G#1"]] }), goal), free = run(week([starter({ free: true }), mate(chance)], { numbers }), goal);
      for (const plan of [bench, free]) { expect(inGoal(plan)).toEqual(["two"]); expect(startCounts(plan)).toEqual({ skaterGames: 0, goalieStarts: 0, ...none }); expect(plan.goalie.expectedStarts).toBe(0); }
    });
    it("keeps the team's one start known when both are in the lineup", () => {
      const plan = run(week([starter(), mate(null, 1)], { numbers, slots: { G: 2, BN: 1 } }), goal); expect(inGoal(plan)).toEqual(["one", "two"]);
      expect(startCounts(plan)).toEqual({ skaterGames: 0, goalieStarts: 1, confirmedStarts: 1, unknown: [] }); expect(plan.goalie.expectedStarts).toBe(1);
    });
    it("does the same over a weekly lineup", () => {
      const plan = run(week([starter({ free: true, games: [[1, "confirmed", 4]] }), { ...mate(null), games: [[1, null, null], [2, 0.4, 2]] }], { numbers, weekly: true }), goal);
      expect(startCounts(plan)).toEqual({ skaterGames: 0, goalieStarts: 0.4, ...none });
    });
  });
  it("settles only the game he is confirmed for", () => {
    const plan = run(week([starter({ free: true, games: [[1, "confirmed", 4]] }), mate(null)], { numbers })); expect(startCounts(plan)).toEqual({ skaterGames: 0, goalieStarts: 0, confirmedStarts: 0, unknown: ["two:TOR-0"] });
  });
  it("knows the goalie minimum again, and it isn't at risk because of him", () => {
    const plan = run(week([starter({ free: true }), mate(null), other("x", 1, 0.5), other("y", 2, 0.5)], { numbers, minimum: { ...window, required: 1, credited: 0 } }));
    expect(plan.goalie).toMatchObject({ projected: 1, expectedStarts: 1, risk: false });
  });
  it("gives a comparison with a third goalie at 20% its right sign, with nothing unknown", () => {
    const first = week([starter({ free: true }), mate(null), other("x", 0, 0.2, 2, true)], { numbers, slots: { G: 1 } }), gain = netStarts(run(first, "agp", swap("x", "two")), run(first));
    expect(gain).toMatchObject({ value: 0.2, unknownPlayerIds: [] }); expect(gain).not.toHaveProperty("range");
    const back = week([starter({ free: true }), { ...mate(null), free: true }, other("x", 0, 0.2)], { numbers, slots: { G: 1 } }), loss = netStarts(run(back, "agp", swap("two", "x")), run(back));
    expect(loss).toMatchObject({ value: -0.2, unknownPlayerIds: [] }); expect(loss).not.toHaveProperty("range");
  });
  it("takes goalie points away for a shortfall that is now known, in a league that does", () => {
    const rows = [starter({ free: true }), mate(null, 3), other("x", 1, 0.6, 4)], rule = { ...window, required: 3, credited: 0 };
    expect(run(week(rows, { numbers, minimum: { ...rule, penalty: "lose_goalie_points" } }), "outcome").projectedValue).toBe(0);
    expect(run(week(rows, { numbers, minimum: rule }), "outcome").projectedValue).toBe(7);
  });
  it("reads the same answer in the lineup step and in the minimum when the manager covers it", () => {
    const plan = run(week([starter({ free: true }), mate(null, 3), other("x", 1, 0.6, 4)], { numbers, minimum: { ...window, required: 3, credited: 0, penalty: "lose_goalie_points" } }), "outcome", [], "cover");
    expect(inGoal(plan)).toEqual(["two", "x"]); expect(plan.goalie).toMatchObject({ projected: 0.6, risk: true });
    expect(plan.limitations).not.toContain("Missing starter probabilities leave requested projected goalie coverage unresolved.");
  });
});

describe("a confirmed goalie settles his teammate (J04): unchanged", () => {
  const both = { slots: { G: 2, BN: 1 }, minimum: { ...window, required: 2, credited: 0 } };
  const cases: Array<[string, (numbers: Numbers) => PlanningSnapshot]> = [
    ["60 and 40%", numbers => week([starter({ games: [[0, 0.6, 4]] }), mate(0.4, 2)], { ...both, numbers, slots: { G: 1, BN: 2 } })],
    ["nobody confirmed and no chance", numbers => week([starter({ games: [[0, null, 4]] }), mate(null, 2)], { ...both, numbers })],
    ["80 and 70%", numbers => week([starter({ games: [[0, 0.8, 4]] }), mate(0.7, 2)], { ...both, numbers })],
    ["two confirmed", numbers => week([starter(), mate("confirmed", 2)], { ...both, numbers })],
    ["two confirmed and a third without a chance", numbers => week([starter(), mate("confirmed", 2), { id: "three", team: "TOR", games: [[0, null, null]] }], { ...both, numbers, slots: { G: 3, BN: 1 } })],
    ["one confirmed and a teammate at 30%", numbers => week([starter({ free: true }), mate(0.3, 2)], { ...both, numbers })],
    ["one confirmed, a teammate at 30% and one without a chance", numbers => week([starter({ free: true }), mate(0.3, 2), { id: "three", team: "TOR", games: [[0, null, null]] }], { ...both, numbers })],
    ["one confirmed on an expired row", numbers => week([starter({ free: true, games: [[0, "expired", 4]] }), mate(null, 2)], { ...both, numbers })],
    ["one confirmed on another team", numbers => week([other("x", 0, "confirmed", 4, true), mate(null, 2)], { ...both, numbers })],
    ["a leftover of 0.0001", numbers => week([starter({ free: true }), mate(0.0001, 2)], { ...both, numbers })],
    ["a locked goalie at 10%", numbers => week([other("lo", 0, 0.1, 0.5), other("hi", 0, 0.9, 4.5)], { ...both, numbers, slots: { G: 1, BN: 2 }, locks: [[0, "lo", "G#1"]] })],
  ];
  it.each(cases)("%s", (_label, build) => {
    expect(Object.fromEntries((["same", "different", "none"] as const).flatMap(numbers => goals.map(goal => [`${numbers} ${goal}`, JSON.stringify(seen(run(build(numbers), goal)))])))).toMatchSnapshot();
  });
  it("a covered minimum with nobody confirmed", () => {
    expect(Object.fromEntries((["same", "different", "none"] as const).flatMap(numbers => goals.map(goal => [`${numbers} ${goal}`, JSON.stringify(seen(run(week([starter({ free: true, games: [[0, 0.5, 4]] }), mate(null, 3), other("x", 1, 0.6, 4)],
      { numbers, minimum: { ...window, required: 3, credited: 0, penalty: "lose_goalie_points" } }), goal, [], "cover")))])))).toMatchSnapshot();
  });
  it("a later-impact scenario, where the step does nothing", () => {
    const data = week([starter({ free: true }), mate(null, 2)], both); data.forecasts = data.forecasts.map(row => ({ ...row, scenarioUse: LATER_IMPACT_USE }) as typeof row);
    const plan = evaluateScenarioPlan(data, intent, "agp", LATER_IMPACT_USE); expect(startCounts(plan)).toEqual({ skaterGames: 0, goalieStarts: 0, confirmedStarts: 0, unknown: ["two:TOR-0"] }); expect(plan.goalie.expectedStarts).toBeNull();
  });
  it("a leftover of 0.0001 flips no sign", () => {
    for (const numbers of groups) { const data = week([starter({ free: true }), mate(0.0001, 1), other("x", 0, 0.2, 2, true)], { numbers, slots: { G: 1 } }); expect(netStarts(run(data, "agp", swap("x", "two")), run(data)).value).toBeGreaterThan(0.19); }
  });
  it("the two functions the pregame collection uses give what they gave before", () => {
    const data = week([starter(), mate(0.4, 2), { id: "zero", team: "TOR", games: [[0, 0, 1]] }, { id: "blank", team: "TOR", games: [[0, null, 1]] }, { id: "sk", team: "TOR", at: "C", games: [[0, null, 2]] }]);
    data.forecasts.push({ ...data.forecasts.find(row => row.playerId === "sk")!, playerId: "reserve", limitations: [RESERVE_FORECAST_NOTES["skater:no_lineup_evidence"]], allowedUses: { assignment: false, totals: false, comparison: false, conditionalTieBreak: false }, targetAllowedUses: undefined, conditionalStats: { pts: 1.5 } } as never);
    data.players.push({ ...data.players.find(row => row.id === "sk")!, id: "reserve" });
    // Written down from the version before J04.
    const line = (expected: number | null, allows = [true, true, true, false]) => ({ points: { expected, ifStarts: null }, allows });
    const expected: Record<string, unknown> = { one: line(4), two: line(2), zero: line(1), blank: line(1), sk: line(2), reserve: { points: { expected: null, ifStarts: null, ifDresses: 1.5 }, allows: [false, false, false, false] } };
    expect(Object.fromEntries(data.forecasts.map(row => [row.playerId, { points: gameForecastPoints(data, row), allows: (["assignment", "totals", "comparison", "conditionalTieBreak"] as const).map(use => forecastAllows(row, "pts", use)) }]))).toEqual(expected);
  });
});

describe("the settled 0 stays inside the evaluation (J04)", () => {
  const freeze = <T,>(value: T): T => { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freeze); } return value; };
  const forced = () => week([starter(), mate(null, 1), other("x", 0, 0.2)], { slots: { G: 1, BN: 3 }, minimum: { ...window, required: 1, credited: 0 } });
  it("changes no input, and shows the chance as it was issued", () => {
    for (const chance of [null, "no row"] as const) {
      const data = week([starter({ free: true }), mate(chance, 1)]), before = structuredClone(data), plan = evaluatePlan(freeze(data), intent, "agp");
      expect(data).toEqual(before); expect(plan.forecastInputs!.find(row => row.playerId === "two")?.startProbability ?? null).toBeNull(); expect(JSON.stringify(plan.forecastInputs)).not.toContain("settled");
    }
  });
  it("gives the second evaluation, for a goalie put in the lineup, rows without it and with the same approval", () => {
    const resolve = vi.spyOn(contributions, "resolvePlanningContributions"), data = forced(), plan = evaluatePlan(data, intent, "outcome"); expect(inGoal(plan)).toEqual(["one"]);
    expect(resolve.mock.calls.length).toBeGreaterThan(1);
    const row = (rows: PlanningSnapshot["forecasts"]) => rows.find(item => item.playerId === "two")!, first = row(resolve.mock.results[0].value.forecasts);
    for (const [index, [given]] of resolve.mock.calls.entries()) {
      expect(row(given.forecasts).startProbability).toBeNull(); expect(row(given.forecasts)).not.toHaveProperty("settled");
      const answer = row(resolve.mock.results[index].value.forecasts); expect([answer.allowedUses, answer.contributions, answer.targetAllowedUses, answer.stats]).toEqual([first.allowedUses, first.contributions, first.targetAllowedUses, first.stats]);
    }
    // The approval as it was before J04: whole for the row's one target.
    const approval = (resolve.mock.results.at(-1)!.value as PlanningSnapshot).forecasts.map(item => [item.playerId, item.startProbability, item.confirmedStart, item.targetAllowedUses?.pts ?? null, item.contributions?.pts?.allowedUses ?? null]);
    const allowed = { assignment: true, comparison: true, conditionalTieBreak: false, totals: true };
    expect(approval).toEqual([["one", 1, true, allowed, null], ["two", null, false, allowed, null], ["x", 0.2, false, allowed, null]]);
  });
});
