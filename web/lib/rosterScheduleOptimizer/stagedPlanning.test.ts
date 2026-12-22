// @vitest-environment node
// The staged run (TJ #322): each stage prices projections from one admitted read, and the last equals the unstaged run.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { currentRsoUsePolicy } from "../player-forecasts/rsoUsePolicy";
import { createCurrentPlanningReadSession, planningMonotonicNow } from "./currentPlanningRead";
import { executeRosterPlanning, type RosterPlanningExecution } from "./executionAdapter";
import type { PlanningData, PlanningSnapshot } from "./planningTypes";
import { defaultWorkspace } from "./workspace";

const now = "2026-10-22T12:00:00.000Z", revision = "forge-daily-bridge-v1:synthetic-run";
const evidence = (source: string) => ({ source, asOf: now, seasonId: 20262027, completeness: "complete" as const, limitations: [] });
/** Two idle holders and two pickups who play the same two nights, so the best plan needs both spots. */
function setup(expires = "2026-10-26T00:00:00Z") {
  const workspace = defaultWorkspace(), dates = ["2026-10-23", "2026-10-24"];
  const players = ["1", "2", "3", "4"].map((id, index) => ({ id, nhlId: Number(id) + 70, nhlTeamId: Number(id), rosterRevision: "roster-a", name: `Synthetic ${id}`, teamAbbreviation: `T${id}`,
    eligiblePositions: ["C"], playerClass: "skater" as const, eligibilityVerified: true, availability: index < 2 ? "rostered" as const : "free_agent" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const game = (id: string, team: string, date: string) => ({ id, date, startsAt: `${date}T20:00:00Z`, teamAbbreviation: team, opponent: "TOR", home: true, status: "scheduled" as const, scheduleRevision: "schedule-a" });
  const games = [game("30", "T1", "2026-10-25"), game("31", "T2", "2026-10-25"), ...["3", "4"].flatMap((id, index) => dates.map((date, day) => game(`${40 + index * 2 + day}`, `T${id}`, date)))];
  const rows = games.map(row => [row.teamAbbreviation.slice(1), row.id, 0, expires, { GOALS: 1 }, null, false, null]);
  const data: PlanningData = { players, games, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: evidence("synthetic schedule"), forecasts: evidence("synthetic bridge") },
    forecastManifest: { version: "planning-forecasts-v1", id: "current-read", seasonId: 20262027, asOf: now, scheduleRevision: "schedule-a", rosterRevision: "roster-a", issuedRevisionIds: [revision], baselineChecksum: null,
      requiredOpportunities: rows.length, forecastedOpportunities: rows.length, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } };
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Synthetic approved bridge fixture"], runs: [[revision, revision, "forge-daily-bridge-v1:fixture", now, now]], rows };
  const snapshot: PlanningSnapshot = { id: "staged", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: "2026-10-23", endDate: "2026-10-25", timeZone: "UTC", asOf: now },
    players, games, forecasts: [], roster: [{ playerId: "1", position: "active" }, { playerId: "2", position: "active" }], lockedAssignments: [], realized: {}, opponent: null, evidence: data.evidence,
    rules: { ...workspace.rules, lineupMode: "daily", rosterSlots: { C: 2 }, acquisitionTiming: "same_day", acquisitionCost: 1, scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] },
      periods: [{ id: "p", start: now, end: "2026-10-26T00:00:00Z", remaining: 2, source: "manager" }] } };
  const respond = vi.fn(async (_url: string, init: RequestInit) => ({ ok: true, json: async () => ({ success: true, data: structuredClone(data), bridgeForecasts: wire,
    read: { nonce: (init.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now } }) }) as Response);
  vi.stubGlobal("fetch", respond);
  return { snapshot, intent: { ...workspace.intent, objective: "outcome" as const }, respond };
}
const run = async (input: ReturnType<typeof setup>, startedAt: number, onStage?: (execution: RosterPlanningExecution) => void, controller = new AbortController()) => {
  const pending = executeRosterPlanning(input.snapshot, input.intent, {}, {}, controller.signal, undefined, createCurrentPlanningReadSession(), { startedAt, onStage });
  pending.catch(() => {});
  await vi.advanceTimersByTimeAsync(50);
  return pending;
};
const comparable = ({ result, metrics }: RosterPlanningExecution) => ({ result: { ...result, search: { ...result.search, elapsedMs: 0 } }, metrics });
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(now)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("answers in stages from one read: a priced one-spot plan, then the full comparison, then Best Fit", async () => {
  const input = setup(), stages: RosterPlanningExecution[] = [];
  const done = await run(input, planningMonotonicNow(), stage => stages.push(stage));
  expect(input.respond).toHaveBeenCalledOnce();
  expect(stages.map(row => [row.stage, row.stopped, row.readError, row.metrics === undefined])).toEqual([["first", false, null, true], ["plan", false, null, true]]);
  const top = (row: RosterPlanningExecution) => { const plan = row.result.streaming!.chains[0]; return [plan.spots, plan.netGames, plan.netPoints]; };
  expect(top(stages[0])).toEqual([1, 1, 1]);
  expect(top(stages[1])).toEqual([2, 2, 2]);
  expect(done).toMatchObject({ stage: "done", stopped: false });
  expect([done.result, done.displaySnapshot, done.data]).toEqual([stages[1].result, stages[0].displaySnapshot, stages[0].data]);
  // Stages change when answers arrive, not what they are.
  const whole = await executeRosterPlanning(input.snapshot, input.intent);
  expect(comparable(done)).toEqual(comparable(whole));
});

it("never says no plan helps before the full comparison", async () => {
  const input = setup(), stages: RosterPlanningExecution[] = [];
  // Each pickup plays once, as the player he would replace does: every swap only breaks even.
  input.snapshot.games = input.snapshot.games.filter(game => ["T1", "T2"].includes(game.teamAbbreviation) || game.date === "2026-10-23");
  const done = await run(input, planningMonotonicNow(), stage => stages.push(stage)), said = (row: RosterPlanningExecution) => row.result.streaming!.limitations.join(" ");
  expect([stages[0], done].map(row => row.result.streaming!.chains.length)).toEqual([0, 0]);
  expect(said(stages[0])).toContain("Two-spot plans haven't been compared yet.");
  expect(said(stages[0])).not.toContain("No streaming chain adds");
  expect(said(done)).toContain("No streaming chain adds");
});

it("compares asked-for players without repeating the plan search or Today", async () => {
  const input = setup(), stages: string[] = [], pending = executeRosterPlanning(input.snapshot, input.intent, {}, { requestedPlayerIds: ["4"] }, new AbortController().signal, undefined, createCurrentPlanningReadSession(), { startedAt: planningMonotonicNow(), fitOnly: true, onStage: stage => { stages.push(stage.stage); } });
  await vi.advanceTimersByTimeAsync(50);
  const only = await pending, whole = await executeRosterPlanning(input.snapshot, input.intent, {}, { requestedPlayerIds: ["4"] });
  expect([stages, only.stage, only.today, only.result.search.maxDepthReached]).toEqual([[], "done", undefined, 0]);
  expect(only.metrics).toEqual(whole.metrics);
});

it("stops between stages when the request is superseded", async () => {
  const controller = new AbortController(), stages: string[] = [];
  await expect(run(setup(), planningMonotonicNow(), stage => { stages.push(stage.stage); controller.abort(); }, controller)).rejects.toMatchObject({ name: "AbortError" });
  expect(stages).toEqual(["first"]);
});

it("counts the time already spent, and calls what it has the best found instead of finished", async () => {
  const stages: RosterPlanningExecution[] = [], done = await run(setup(), planningMonotonicNow() - 40_000, stage => stages.push(stage));
  expect(done).toMatchObject({ stage: "done", stopped: true, metrics: undefined });
  expect(done.result.baseline.legal).toBe(true);
  // The first plan always gets through, however late its data came.
  expect(done.result.streaming!.chains[0]).toMatchObject({ spots: 1, netPoints: 1 });
  expect((done.result.streaming as { bestFound?: boolean }).bestFound).toBe(true);
  expect(done.result.search.complete).toBe(false);
});

it("keeps the first stage's plan when the full comparison runs out of time before finding one", async () => {
  const stages: RosterPlanningExecution[] = [], input = setup(), real = Date.now.bind(Date);
  // The clock jumps past the limit as the second stage starts its own search.
  const done = await run(input, planningMonotonicNow(), stage => { stages.push(stage); if (stage.stage === "first") { const from = real(); let calls = 0; vi.spyOn(Date, "now").mockImplementation(() => from + (calls++ > 8 ? 60_000 : 0)); } });
  vi.mocked(Date.now).mockRestore();
  expect(done.stopped).toBe(true);
  expect(stages[0].result.streaming!.chains[0]).toMatchObject({ spots: 1, netPoints: 1 });
  expect(done.result.streaming!.chains[0].netPoints).toBeGreaterThanOrEqual(1);
});

it("withdraws every projected number when the evidence lapses between stages", async () => {
  const done = await run(setup("2026-10-22T12:00:01Z"), planningMonotonicNow(), () => { vi.setSystemTime(new Date("2026-10-22T12:00:02Z")); });
  expect(done).toMatchObject({ stage: "done", readExpired: true, data: null });
  expect(done.result.baseline.projectedValue).toBeNull();
  expect(done.metrics?.candidates.flatMap(row => row.plans).every(plan => plan.netPoints === null)).toBe(true);
});
