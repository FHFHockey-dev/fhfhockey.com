// @vitest-environment node
// Astra D13: when the 15-second stop cuts the full comparison short, the page keeps whichever plan surely gains more.
import { afterEach, expect, it, vi } from "vitest";
import { currentRsoUsePolicy } from "../player-forecasts/rsoUsePolicy";
import { createCurrentPlanningReadSession, planningMonotonicNow } from "./currentPlanningRead";
import { executeRosterPlanning } from "./executionAdapter";
import * as planning from "./planning";
import type { PlanningData, PlanningResult, PlanningSnapshot } from "./planningTypes";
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
async function stopped(first: string[], full: string[]) {
  const input = setup(league, { G: 1, BN: 2 }, 1), real = planning.planRoster, seen: PlanningResult[] = [];
  vi.spyOn(planning, "planRoster").mockImplementation((snapshot, intent, options) => { const names = seen.length ? full : first;
    const result = real({ ...snapshot, players: snapshot.players.filter(player => player.availability !== "free_agent" || names.includes(player.id)) }, intent, options);
    if (seen.length) result.streaming = { ...result.streaming!, stopped: true, bestFound: true } as never; seen.push(result); return result; });
  const done = await executeRosterPlanning(input.snapshot, input.intent, {}, {}, new AbortController().signal, undefined, createCurrentPlanningReadSession(), { startedAt: planningMonotonicNow(), onStage: () => {} });
  return { plans: seen.map(adds), page: adds(done.result) };
}
it("takes the stopped comparison's surer plan over the first stage's larger but unproven one", async () => {
  expect(await stopped(["3"], ["4"])).toEqual({ plans: ["3", "4"], page: "4" });
});
it.each([["the surer one", ["3"], "3"], ["the only one", [], undefined]] as const)("keeps the first stage's plan when that is %s", async (_label, full, plan) => {
  expect(await stopped(["4"], [...full])).toEqual({ plans: ["4", plan], page: "4" });
});
