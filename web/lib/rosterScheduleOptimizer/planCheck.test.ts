// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRosterPlanningSession, requestRosterPlanning } from "../../hooks/rosterPlanningExecution";
import { currentRsoUsePolicy } from "../player-forecasts/rsoUsePolicy";
import { evaluatePlan } from "./planning";
import type { PlanningData, PlanningSnapshot, PlanStep } from "./planningTypes";
import { defaultWorkspace } from "./workspace";

// Synthetic players. "keep" is dropped for "add", who plays both days; the only prices come from the mocked current read.
const now = "2026-10-22T12:00:00.000Z", revision = "forge-daily-bridge-v1:synthetic-run";
const evidence = { schedule: { source: "synthetic complete schedule", asOf: now, seasonId: 20262027, completeness: "complete" as const, limitations: [] },
  forecasts: { source: "synthetic bridge", asOf: now, seasonId: 20262027, completeness: "complete" as const, limitations: [] } };
function setup() {
  const workspace = defaultWorkspace();
  const player = (id: string, team: string, availability: "rostered" | "free_agent") => ({ id, nhlId: Number(id) + 70, nhlTeamId: Number(id), rosterRevision: "roster-a", name: `Synthetic ${id}`,
    teamAbbreviation: team, eligiblePositions: ["C"], playerClass: "skater" as const, eligibilityVerified: true, availability, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] });
  const game = (id: string, team: string, date: string) => ({ id, date, startsAt: `${date}T20:00:00Z`, teamAbbreviation: team, opponent: "TOR", home: true, status: "scheduled" as const, scheduleRevision: "schedule-a" });
  const players = [player("1", "MIN", "rostered"), player("2", "BOS", "free_agent")];
  const games = [game("30", "MIN", "2026-10-23"), game("31", "BOS", "2026-10-23"), game("32", "BOS", "2026-10-24")];
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Synthetic approved bridge fixture"], runs: [[revision, revision, "forge-daily-bridge-v1:fixture", now, now]],
    rows: [["1", "30", 0, "2026-10-25T00:00:00Z", { GOALS: 1 }, null, false, null], ["2", "31", 0, "2026-10-25T00:00:00Z", { GOALS: 2 }, null, false, null], ["2", "32", 0, "2026-10-25T00:00:00Z", { GOALS: 2 }, null, false, null]] };
  const data: PlanningData = { players, games, forecasts: [], baselineSources: [], participationSources: [], evidence,
    forecastManifest: { version: "planning-forecasts-v1", id: "current-read", seasonId: 20262027, asOf: now, scheduleRevision: "schedule-a", rosterRevision: "roster-a", issuedRevisionIds: [revision], baselineChecksum: null,
      requiredOpportunities: 3, forecastedOpportunities: 3, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } };
  const snapshot: PlanningSnapshot = { id: "check", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: "2026-10-23", endDate: "2026-10-24", timeZone: "UTC", asOf: now },
    players, games, forecasts: [], roster: [{ playerId: "1", position: "active" }], lockedAssignments: [], realized: {}, opponent: null, evidence,
    rules: { ...workspace.rules, lineupMode: "daily", rosterSlots: { C: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1, scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] },
      periods: [{ id: "p", start: now, end: "2026-10-25T00:00:00Z", remaining: 2, source: "manager" }] } };
  const respond = vi.fn(async (_url: string, init: RequestInit) => ({ ok: true, json: async () => ({ success: true, data: structuredClone(data), bridgeForecasts: wire,
    read: { nonce: (init.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now } }) }) as Response);
  vi.stubGlobal("fetch", respond);
  return { snapshot, intent: { ...workspace.intent, objective: "outcome" as const }, respond };
}
const swap = (id: string, playerId: string, dropPlayerId: string): PlanStep => ({ id, type: "add", playerId, dropPlayerId, at: "2026-10-23T00:00:00Z", effectiveAt: "2026-10-23T00:00:00Z", conditional: true, dependsOn: [] });
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(now)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("prices an edited plan in the plan's own read, without another request", async () => {
  const { snapshot, intent, respond } = setup(), session = createRosterPlanningSession();
  const request = requestRosterPlanning(snapshot, intent, {}, [], undefined, session), execution = await request.promise;
  expect(execution.readError).toBeNull();
  expect(execution.result.baseline).toMatchObject({ objective: "outcome", projectedValue: 1 });
  await expect(request.check!({ steps: [swap("s", "2", "1")], objective: "outcome" })).resolves.toMatchObject({ usable: true, reason: null, netGames: 1, netPoints: 3, meetsGoalieMinimum: true, keep: {},
    facts: { days: [{ date: "2026-10-23", netGames: 0, netPoints: 1 }, { date: "2026-10-24", netGames: 1, netPoints: 2 }], drops: { s: { playerId: "1", ownership: 5, widelyRostered: false } } } });
  await expect(request.check!({ steps: [swap("s", "2", "1"), { ...swap("t", "2", "2"), dependsOn: ["s"] }], objective: "outcome" })).resolves.toMatchObject({ usable: false });
  expect(respond).toHaveBeenCalledOnce();
  // Outside that read the same plan has no price, which is why the page can't check it itself.
  expect(evaluatePlan(execution.displaySnapshot, intent, "outcome", [swap("s", "2", "1")]).projectedValue).toBeNull();
});

it("gives no verdict once the plan's inputs are superseded, or when the read failed", async () => {
  const { snapshot, intent, respond } = setup(), session = createRosterPlanningSession();
  const request = requestRosterPlanning(snapshot, intent, {}, [], undefined, session);
  await request.promise; request.release();
  await expect(request.check!({ steps: [swap("s", "2", "1")], objective: "outcome" })).rejects.toThrow("Obsolete planning generation");
  respond.mockRejectedValue(new Error("offline"));
  const failed = requestRosterPlanning(snapshot, intent, { refreshKey: "again" }, [], undefined, createRosterPlanningSession());
  await failed.promise;
  await expect(failed.check!({ steps: [swap("s", "2", "1")], objective: "agp" })).resolves.toBeNull();
});
