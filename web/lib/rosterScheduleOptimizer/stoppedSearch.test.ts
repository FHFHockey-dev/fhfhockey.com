// @vitest-environment node
// Astra D13: when the 15-second stop cuts the full comparison short, the page keeps whichever plan surely gains more.
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentRsoUsePolicy } from "../player-forecasts/rsoUsePolicy";
import { createCurrentPlanningReadSession, planningMonotonicNow } from "./currentPlanningRead";
import { executeRosterPlanning } from "./executionAdapter";
import * as planning from "./planning";
import { leadsBy } from "./planSearch";
import type { LeagueRules, PlanIntent, PlanningData, PlanningResult, PlanningSnapshot } from "./planningTypes";
import { defaultWorkspace } from "./workspace";
const now = "2026-10-26T12:00:00.000Z", revision = "forge-daily-bridge-v1:synthetic-run";
const evidence = (source: string) => ({ source, asOf: now, seasonId: 20262027, completeness: "complete" as const, limitations: [] });
type G = [id: string, owned: boolean, games: Array<[day: number, chance: number | null]>];
function setup(rows0: G[], slots: Record<string, number>, adds: number) {
  const workspace = defaultWorkspace(), date = (day: number) => `2026-10-2${7 + day}`, expires = "2026-11-02T00:00:00Z";
  const players = rows0.map(([id, owned]) => ({ id, nhlId: Number(id) + 70, nhlTeamId: Number(id), rosterRevision: "roster-a", name: `Synthetic ${id}`, teamAbbreviation: `T${id}`, eligiblePositions: ["G"], playerClass: "goalie" as const, eligibilityVerified: true, availability: owned ? "rostered" as const : "free_agent" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const games = rows0.flatMap(([id, , list]) => list.map(([day]) => ({ id: `${Number(id) * 10 + day}`, date: date(day), startsAt: `${date(day)}T23:00:00Z`, teamAbbreviation: `T${id}`, opponent: "TOR", home: true, status: "scheduled" as const, scheduleRevision: "schedule-a" })));
  const rows = rows0.flatMap(([id, , list]) => list.map(([day, chance]) => [id, `${Number(id) * 10 + day}`, 0, expires, { SAVES_GOALIE: 20 * (chance ?? 1) }, chance, false, null]));
  const data: PlanningData = { players, games, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: evidence("synthetic schedule"), forecasts: evidence("synthetic bridge") },
    forecastManifest: { version: "planning-forecasts-v1", id: "current-read", seasonId: 20262027, asOf: now, scheduleRevision: "schedule-a", rosterRevision: "roster-a", issuedRevisionIds: [revision], baselineChecksum: null, requiredOpportunities: rows.length, forecastedOpportunities: rows.length, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } };
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Synthetic approved bridge fixture"], runs: [[revision, revision, "forge-daily-bridge-v1:fixture", now, now]], rows };
  const snapshot: PlanningSnapshot = { id: "d13", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: "2026-10-26", endDate: "2026-10-29", timeZone: "UTC", asOf: now }, players, games, forecasts: [], roster: players.filter(p => p.availability === "rostered").map(p => ({ playerId: p.id, position: "active" })), lockedAssignments: [], realized: {}, opponent: null, evidence: data.evidence,
    rules: { ...workspace.rules, lineupMode: "daily", rosterSlots: slots, acquisitionTiming: "same_day", acquisitionCost: 1, scoring: { mode: "points", weights: { SAVES_GOALIE: 0.1 }, categories: [] }, periods: [{ id: "p", start: "2026-10-26T00:00:00Z", end: "2026-11-02T00:00:00Z", remaining: adds, source: "manager" }] } };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => ({ ok: true, json: async () => ({ success: true, data: structuredClone(data), bridgeForecasts: wire, read: { nonce: (init.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now } }) }) as Response);
  return { snapshot, intent: { ...workspace.intent, objective: "agp" as const } };
}
const adds = (result: PlanningResult) => result.streaming?.chains[0]?.steps.map(step => step.playerId).join("+");
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// My goalie's chance is unknown on day 1. Goalie 3 is certain that night and 0.3 another: +1.3 as known, but surely only +0.3. Goalie 4 is +0.5 for sure.
const league: G[] = [["1", true, [[1, null]]], ["6", true, []], ["7", true, []], ["3", false, [[1, 1], [2, 0.3]]], ["4", false, [[0, 0.5]]]];
/** The first stage and the stopped full comparison each see only the goalies named, so their plans are known. */
async function stopped(first: string[], full: string[], { rows = league, minimum, coverage = "accept_risk" }: { rows?: G[]; minimum?: LeagueRules["goalieMinimum"]; coverage?: PlanIntent["goalieCoverage"] } = {}) {
  const input = setup(rows, { G: 1, BN: 2 }, 1), real = planning.planRoster, seen: PlanningResult[] = [];
  if (minimum) input.snapshot.rules.goalieMinimum = minimum;
  const intent = { ...input.intent, goalieCoverage: coverage };
  vi.spyOn(planning, "planRoster").mockImplementation((snapshot, intent, options) => { const names = seen.length ? full : first;
    const result = real({ ...snapshot, players: snapshot.players.filter(player => player.availability !== "free_agent" || names.includes(player.id)) }, intent, options);
    if (seen.length) result.streaming = { ...result.streaming!, stopped: true, bestFound: true } as never; seen.push(result); return result; });
  const done = await executeRosterPlanning(input.snapshot, intent, {}, {}, new AbortController().signal, undefined, createCurrentPlanningReadSession(), { startedAt: planningMonotonicNow(), onStage: () => {} });
  return { plans: seen.map(adds), page: adds(done.result) };
}
it("takes the stopped comparison's surer plan over the first stage's larger but unproven one", async () => {
  expect(await stopped(["3"], ["4"])).toEqual({ plans: ["3", "4"], page: "4" });
});
it.each([["the surer one", ["3"], "3"], ["the only one", [], undefined]] as const)("keeps the first stage's plan when that is %s", async (_label, full, plan) => {
  expect(await stopped(["4"], [...full])).toEqual({ plans: ["4", plan], page: "4" });
});

// Two starts needed. Goalie 8 likely starts twice (+1.02) and reaches it; goalie 9 is worth more starts (+1.4) but likely starts only once.
const short: G[] = [["1", true, []], ["6", true, []], ["7", true, []], ["8", false, [[0, 0.51], [2, 0.51]]], ["9", false, [[0, 1], [2, 0.4]]]];
const minimum = { required: 2, credited: 0, counts: "starts", penalty: "lose_goalie_points", periodStart: "2026-10-26", periodEnd: "2026-10-30" } as const;
describe("a goalie minimum when the search is cut short (TJ #542)", () => {
  it.each([["the first stage", ["8"], ["9"]], ["the stopped comparison", ["9"], ["8"]]])("keeps the plan from %s that reaches a minimum the manager covers, over one with more starts", async (_label, first, full) => {
    expect(await stopped(first, full, { rows: short, minimum, coverage: "cover" })).toEqual({ plans: [first[0], full[0]], page: "8" });
  });
  it.each([["the manager accepts the risk", minimum, "accept_risk"], ["missing it costs nothing", { ...minimum, penalty: "none" }, "cover"]] as const)("goes by starts as before when %s", async (_label, rule, coverage) => {
    for (const [first, full] of [["8", "9"], ["9", "8"]]) expect((await stopped([first], [full], { rows: short, minimum: rule, coverage })).page).toBe("9");
  });
  it("keeps a plan that reaches the minimum over holding a roster that misses it, and otherwise compares with holding as before", () => {
    const result = (met: boolean, plan?: { risk: boolean; netGames: number }) => ({ baseline: { objective: "agp" }, streaming: { goalieMinimum: { required: 2, baseline: 0, met, cover: true },
      chains: plan ? [{ netGames: plan.netGames, netPoints: 0, evaluation: { goalie: { risk: plan.risk } } }] : [] } }) as unknown as PlanningResult;
    const reaches = result(false, { risk: false, netGames: -0.5 }), misses = result(false, { risk: true, netGames: 1 });
    expect([leadsBy(reaches, result(false)), leadsBy(result(false), reaches)]).toEqual([true, false]);
    expect([leadsBy(misses, result(false)), leadsBy(result(false), misses)]).toEqual([true, false]);
    // A finished search also offers more starts to a manager whose own roster already reaches it.
    const already = result(true, { risk: true, netGames: 1 }); expect([leadsBy(already, result(true)), leadsBy(result(true), already)]).toEqual([true, false]);
  });
  describe("in a category league", () => {
    // My goalie starts once at a .920 save percentage and three starts are needed. Goalie 8 can bring the other two; goalie 9 is worth more starts at .950 but likely starts once.
    const twice: G = ["8", false, [[0, 0.51], [2, 0.51]]], once: G = ["9", false, [[0, 1], [2, 0.4]]];
    /** `first` and `full` name the goalie each stage sees, the second one cut short; without them one finished search sees everyone. */
    const search = async (eight: G, svOfEight: number, first?: string, full?: string, { mine = [[1, 1]] as G[2], others = [once], budget = 1 } = {}) => {
      vi.restoreAllMocks(); const saves: Record<string, number> = { 1: 0.92, 8: svOfEight, 9: 0.95, 5: 0.95 }, input = setup([["1", true, mine], ["6", true, []], ["7", true, []], eight, ...others], { G: 1, BN: 2 }, budget);
      const intent = { ...input.intent, goalieCoverage: "cover" as const }, read = globalThis.fetch, real = planning.planRoster; let calls = 0;
      input.snapshot.rules.goalieMinimum = { ...minimum, required: 3, penalty: "lose_goalie_categories" };
      input.snapshot.rules.scoring = { mode: "categories", weights: {}, categories: [{ key: "GAMES_STARTED", direction: "higher" }, { key: "SAVE_PERCENTAGE", direction: "higher", numerator: "SAVES_GOALIE", denominator: "SHOTS_AGAINST_GOALIE" }] };
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { const body = await (await read(url, init)).json();
        for (const row of body.bridgeForecasts.rows) row[4] = { SAVES_GOALIE: 30 * row[5] * saves[row[0]], SHOTS_AGAINST_GOALIE: 30 * row[5], GAMES_STARTED: row[5] };
        return { ok: true, json: async () => body } as Response; });
      vi.spyOn(planning, "planRoster").mockImplementation((snapshot, wanted, options) => { const only = calls++ ? full : first;
        const result = real(only ? { ...snapshot, players: snapshot.players.filter(player => player.availability !== "free_agent" || player.id === only) } : snapshot, wanted, options);
        if (full && calls > 1) result.streaming = { ...result.streaming!, stopped: true, bestFound: true } as never; return result; });
      const { result } = await executeRosterPlanning(input.snapshot, intent, {}, {}, new AbortController().signal, undefined, createCurrentPlanningReadSession(), { startedAt: planningMonotonicNow(), onStage: () => {} });
      const plan = result.streaming!.chains[0], ratio = (evaluation: typeof plan.evaluation) => Number(evaluation.categoryResults.find(row => row.key === "SAVE_PERCENTAGE")!.own!.toFixed(3));
      return { plan: adds(result), reaches: !plan.evaluation.goalie.risk, holding: ratio(result.baseline), withPlan: ratio(plan.evaluation), saysNone: result.streaming!.limitations.some(text => text.startsWith("No streaming chain reaches the goalie minimum")) };
    };
    const lower = { plan: "8", reaches: true, holding: 0.92, withPlan: 0.885, saysNone: false };
    it("keeps the plan that reaches the minimum when cut short, even when it lowers a ratio", async () => {
      expect(await search(twice, 0.85, "8", "9")).toEqual(lower); expect(await search(twice, 0.85, "9", "8")).toEqual(lower);
    });
    it("is found by a finished search when two likely starts reach the minimum though their chances add up to one (TJ #547)", async () => {
      expect(await search(twice, 0.97)).toMatchObject({ plan: "8", reaches: true, withPlan: 0.945 });
    });
    it("leads a finished search ahead of a plan with the better ratio (TJ #547)", async () => { expect(await search(twice, 0.85)).toEqual(lower); });
    it.each<[string, G[2], G, G[], number, string]>([
      ["my own goalie, who likely sits that day, holds the only place", [[0, 0.3], [1, 1]], ["8", false, [[0, 0.55], [2, 0.51]]], [once], 1, "8"],
      ["my own goalie's chance is unknown that day", [[0, null], [1, 1]], twice, [once], 1, "8"],
      ["the first pickup likely sits on the second one's day", [[0, 0.3]], ["8", false, [[0, 0.51], [1, 0.3], [2, 0.51]]], [["9", false, [[1, 0.51]]], ["5", false, [[0, 1], [1, 0.45]]]], 2, "8+9"],
    ])("is found when %s", async (_label, mine, eight, others, budget, plan) => {
      const found = await search(eight, 0.85, undefined, undefined, { mine, others, budget }); expect(found).toMatchObject({ reaches: true, saysNone: false }); expect(found.plan!.split("+").sort().join("+")).toBe(plan);
    });
    it("says so when no plan reaches it, and goes by the ratio and starts as before", async () => {
      expect(await search(["8", false, [[0, 0.51], [2, 0.45]]], 0.85)).toEqual({ plan: "9", reaches: false, holding: 0.92, withPlan: 0.938, saysNone: true });
    });
  });
});
