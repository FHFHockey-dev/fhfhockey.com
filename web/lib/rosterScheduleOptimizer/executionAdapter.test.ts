import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageChannel } from "node:worker_threads";
const yahooAuth = vi.hoisted(() => ({ session: vi.fn(), onAuth: vi.fn() }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: yahooAuth.session, onAuthStateChange: yahooAuth.onAuth } } }));
import { createRosterPlanningSession, requestRosterPlanning } from "../../hooks/rosterPlanningExecution";
import { executeRosterPlanning } from "./executionAdapter";
import { currentBridgeIsAuthorized, currentPlanningTime, PLANNING_READ_TIMEOUT_MS, planningMonotonicNow, withCurrentPlanningRead } from "./currentPlanningRead";
import * as policyModule from "../player-forecasts/rsoUsePolicy";
import * as candidates from "./candidatePlanMetrics";
import { defaultWorkspace } from "./workspace";
import { currentRsoUsePolicy, restrictRsoForecast } from "../player-forecasts/rsoUsePolicy";
import { expandBridgeForecasts, packPlanningSnapshots, PLANNING_RESPONSE_BYTE_BUDGET, PLANNING_STREAM_BYTE_LIMIT, unpackPlanningSnapshots } from "../rosterScheduleData/bridgeForecastWire";
import type { GameForecast, PlanningData, PlanningSnapshot } from "./planningTypes";

const now = "2026-10-22T12:00:00.000Z";
function fixture() {
  const workspace = defaultWorkspace(), revision = "forge-daily-bridge-v1:synthetic-run";
  const player = { id: "7", nhlId: 77, nhlTeamId: 1, rosterRevision: "roster-a", name: "Synthetic player",
    teamAbbreviation: "MIN", eligiblePositions: ["C"], playerClass: "skater" as const, eligibilityVerified: true,
    availability: "rostered" as const, ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] };
  const game = { id: "30", date: "2026-10-23", startsAt: "2026-10-23T20:00:00Z", teamAbbreviation: "MIN",
    opponent: "TOR", home: true, status: "scheduled" as const, scheduleRevision: "schedule-a" };
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Synthetic approved bridge fixture"],
    runs: [[revision, revision, "forge-daily-bridge-v1:fixture", now, now]],
    rows: [["7", "30", 0, "2026-10-24T00:00:00Z", { GOALS: 2 }, null, false, null]] };
  const data: PlanningData = { players: [player], games: [game], forecasts: [], baselineSources: [], participationSources: [],
    evidence: { schedule: { source: "synthetic complete schedule", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] },
      forecasts: { source: "synthetic bridge", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] } },
    forecastManifest: { version: "planning-forecasts-v1", id: "current-read", seasonId: 20262027, asOf: now,
      scheduleRevision: "schedule-a", rosterRevision: "roster-a", issuedRevisionIds: [revision], baselineChecksum: null,
      requiredOpportunities: 1, forecastedOpportunities: 1, exclusionCounts: {},
      rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } };
  const forecasts = expandBridgeForecasts(wire, data);
  const snapshot: PlanningSnapshot = { id: "private-saved-work", context: { provider: "manual", seasonId: 20262027,
    leagueId: "private-league", teamId: "private-team", startDate: game.date, endDate: game.date, timeZone: "UTC", asOf: now },
    players: [player], games: [game], forecasts, roster: [{ playerId: "7", position: "active" }],
    rules: { ...workspace.rules, lineupMode: "daily", rosterSlots: { C: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "p", start: now, end: "2026-10-25T00:00:00Z", remaining: 2, source: "manager" }],
      scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } },
    realized: { GOALS: 5 }, opponent: { roster: [], realized: { GOALS: 3 }, remaining: { GOALS: 1 } },
    lockedAssignments: [{ date: game.date, playerId: "7", slotId: "C#1", source: "manager" }],
    evidence: data.evidence, forecastManifest: data.forecastManifest };
  const body = { success: true, data, bridgeForecasts: wire };
  return { snapshot: structuredClone(snapshot), body, intent: workspace.intent };
}
function respond(body: unknown, readOverride?: unknown) {
  return { ok: true, json: async () => ({ ...structuredClone(body as object), read: readOverride === undefined ? {
    nonce: (vi.mocked(fetch).mock.lastCall?.[1]?.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now,
  } : readOverride }) } as Response;
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(now)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("fresh RSO execution authority", () => {
  it.each([
    ["no mark", null, now],
    ["client-created starting mark", true, now],
    ["old serialized nonstarting mark", false, "2010-01-01T00:00:00Z"],
  ] as const)("preserves current server bridge values for a Yahoo snapshot with %s", async (_label, mark, observedAt) => {
    const { snapshot, body } = fixture();
    snapshot.context.provider = "yahoo";
    snapshot.players[0].playerClass = "goalie";
    snapshot.players[0].eligiblePositions = ["G"];
    body.data.players = snapshot.players.map(player => ({ ...player }));
    if (mark !== null) snapshot.players[0].startingStatus = {
      source: "yahoo", date: snapshot.games[0].date, isStarting: mark, observedAt,
    };
    body.bridgeForecasts.rows = [];
    body.data.forecasts = [{ ...snapshot.forecasts[0], stats: { SAVES_GOALIE: 7.5 },
      conditionalStats: { SAVES_GOALIE: 25 }, startProbability: 0.3, confirmedStart: false }];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    const result = await withCurrentPlanningRead(JSON.parse(JSON.stringify(snapshot)), {}, currentRsoUsePolicy().revision,
      new AbortController().signal, (_input, data, readError) => {
        expect(readError).toBeNull(); expect(data).not.toBeNull();
        const row = restrictRsoForecast(data!.forecasts[0], data!.forecastManifest, now);
        return { probability: row.startProbability, saves: row.stats.SAVES_GOALIE, totals: row.allowedUses?.totals };
      });
    expect(result).toEqual({ probability: 0.3, saves: 7.5, totals: true });
  });
  it("uses an entered schedule without fetching or admitting saved game forecasts", async () => {
    const { snapshot } = fixture();
    const fetcher = vi.fn(() => { throw new Error("Unexpected live read"); });
    vi.stubGlobal("fetch", fetcher);
    await withCurrentPlanningRead(snapshot, { manualScheduleOnly: true }, currentRsoUsePolicy().revision, new AbortController().signal,
      (input, data, readError) => {
        expect(input.games).toEqual(snapshot.games);
        expect(input.lockedAssignments).toEqual(snapshot.lockedAssignments);
        expect(input.forecasts).toEqual([]);
        expect(input.evidence.forecasts?.limitations[0]).toMatch(/entered schedule/i);
        expect(data).toBeNull();
        expect(readError).toBeNull();
      });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("uses one current GET for planning, candidates and display, and ends authority before serialization", async () => {
    const { snapshot, body, intent } = fixture();
    const fetcher = vi.fn().mockResolvedValue(respond(body)); vi.stubGlobal("fetch", fetcher);
    const saved = JSON.stringify(snapshot), result = await executeRosterPlanning(snapshot, intent);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("/api/v1/roster-schedule-optimizer/data?seasonId=20262027&startDate=2026-10-23&endDate=2026-10-23&timeZone=UTC");
    expect(init).toMatchObject({ method: "GET", cache: "no-store", credentials: "same-origin" });
    expect(url).not.toContain("private");
    expect(result.result.selected).toMatchObject({ legal: true, activeGames: 1, projectedValue: 7 });
    expect(result.displaySnapshot.forecasts[0].stats.GOALS).toBe(2);
    expect(JSON.stringify(snapshot)).toBe(saved);
    const transported = JSON.parse(JSON.stringify(result.displaySnapshot));
    expect(restrictRsoForecast(transported.forecasts[0], transported.forecastManifest, now).allowedUses?.totals).toBe(false);
  });
  it("admits a verified envelope larger than the buffered response limit", async () => {
    const { snapshot, body, intent } = fixture();
    const envelope = { ...body, padding: "x".repeat(PLANNING_RESPONSE_BYTE_BUDGET) };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(envelope)));
    const planned = await executeRosterPlanning(snapshot, intent);
    expect(planned.readError).toBeNull();
    expect(planned.displaySnapshot.forecasts[0].stats.GOALS).toBe(2);
  });
  it("reuses one scoped public read across independent intents and candidate requests", async () => {
    const { snapshot, body, intent } = fixture();
    vi.stubGlobal("Worker", undefined);
    const fetcher = vi.fn().mockResolvedValue(respond(body)); vi.stubGlobal("fetch", fetcher);
    const session = createRosterPlanningSession(); session.retain();
    const first = requestRosterPlanning(snapshot, intent, {}, [], undefined, session);
    const candidate = requestRosterPlanning(snapshot, intent, {}, ["7"], undefined, session);
    const [plan, compared] = await Promise.all([first.promise, candidate.promise]);
    expect(compared.data).toBe(plan.data);
    expect(plan.result.selected.projectedValue).toBe(7);
    expect(fetcher).toHaveBeenCalledOnce();
    first.release(); candidate.release();
    vi.advanceTimersByTime(1000);
    const edited = requestRosterPlanning({ ...snapshot, id: "edited-roster" }, { ...intent, revision: 2 }, {}, [], undefined, session);
    const editResult = await edited.promise;
    expect(editResult.expiresAt).toBe(plan.expiresAt);
    expect(editResult.result.intentRevision).toBe(2);
    expect(editResult.displaySnapshot.forecasts[0].stats.GOALS).toBe(2);
    expect(fetcher).toHaveBeenCalledOnce();
    edited.release();

    const mismatched = requestRosterPlanning({ ...snapshot, context: { ...snapshot.context, teamId: "other" } }, intent, {}, [], undefined, session);
    expect((await mismatched.promise).data).toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
    mismatched.release(); session.release();
  });
  it.each(["mean", "participation", "bridge_claim", "binding", "retained", "packed"])("replaces the entire %s saved forecast graph", async kind => {
    const { snapshot, body, intent } = fixture();
    snapshot.forecasts[0].stats.GOALS = 999;
    if (kind === "participation") { snapshot.forecasts[0].startProbability = 1; snapshot.forecasts[0].confirmedStart = true; }
    if (kind === "bridge_claim") snapshot.forecastManifest!.rsoUsePolicy!.bridgeRevisionIds.push("native-claimed");
    if (kind === "binding") snapshot.forecasts[0].rsoTargetBindings = { GOALS: { component: "claim", modelMode: "candidate",
      codeVersion: "fake", configurationHash: "a".repeat(64), artifactHash: "b".repeat(64), targetKey: "GOALS", horizonGames: 1,
      conditioning: "conditional_playing", participationLineage: "claim", cutoffAt: now } };
    if (kind === "retained") snapshot.forecasts[0].contributions = { GOALS: { inputs: { detailed: { mean: 999 } },
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: true } } } as never;
    const saved = kind === "packed" ? unpackPlanningSnapshots(JSON.parse(JSON.stringify(packPlanningSnapshots(snapshot)))) : JSON.parse(JSON.stringify(snapshot));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    const result = await executeRosterPlanning(saved, intent);
    expect(result.result.selected.projectedValue).toBe(7);
    expect(result.displaySnapshot.forecasts[0].stats.GOALS).toBe(2);
    expect(result.displaySnapshot.forecasts[0].startProbability).toBeNull();
  });
  it.each(["failure", "suspended", "old", "future", "season", "policy", "range", "oversize"])("preserves manager capacity without old numerical fallback on %s read", async kind => {
    const { snapshot, body, intent } = fixture();
    if (kind === "old") body.data.forecastManifest!.asOf = "2026-10-22T11:59:59Z";
    if (kind === "future") body.data.forecastManifest!.asOf = "2026-10-22T12:00:01Z";
    if (kind === "season") body.data.forecastManifest!.seasonId = 20252026;
    if (kind === "policy") body.data.forecastManifest!.rsoUsePolicy!.revision = "revoked-policy";
    if (kind === "range") body.data.games[0].date = "2026-10-24";
    if (kind === "oversize") body.bridgeForecasts.limitations.push("x".repeat(PLANNING_STREAM_BYTE_LIMIT));
    const fetcher = kind === "failure" ? vi.fn().mockRejectedValue(new Error("offline")) : vi.fn().mockResolvedValue(respond(body));
    vi.stubGlobal("fetch", fetcher);
    const result = await executeRosterPlanning(snapshot, intent, { allowRead: kind !== "suspended" });
    expect(result.data).toBeNull(); expect(result.displaySnapshot.forecasts).toEqual([]);
    expect(result.displaySnapshot.baselineSources).toEqual([]); expect(result.displaySnapshot.participationSources).toEqual([]);
    expect(result.result.selected).toMatchObject({ legal: true, activeGames: 1, projectedValue: null, comparisonEligible: false });
    expect(result.result.selected.assignments[0].locked).toBe(true);
    expect(result.displaySnapshot.realized).toEqual({ GOALS: 5 }); expect(result.displaySnapshot.opponent).toEqual(snapshot.opponent);
    expect(fetcher).toHaveBeenCalledTimes(kind === "suspended" ? 0 : 1);
  });
  it("does not relabel retained game identity to make fresh evidence fit", async () => {
    const { snapshot, body, intent } = fixture(); snapshot.games[0].scheduleRevision = "older-schedule";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    const result = await executeRosterPlanning(snapshot, intent);
    expect(result.result.selected.projectedValue).toBeNull();
    expect(result.displaySnapshot.games[0].scheduleRevision).toBe("older-schedule");
  });
  it("rechecks revocation on the next generation with unchanged source counts", async () => {
    const { snapshot, body, intent } = fixture();
    const fetcher = vi.fn().mockResolvedValue(respond(body)); vi.stubGlobal("fetch", fetcher);
    expect((await executeRosterPlanning(snapshot, intent)).result.selected.projectedValue).toBe(7);
    body.data.forecastManifest!.rsoUsePolicy!.bridgeRevisionIds = [];
    fetcher.mockResolvedValue(respond(body));
    const revoked = await executeRosterPlanning(snapshot, intent);
    expect(revoked.result.selected.projectedValue).toBeNull();
    expect(revoked.displaySnapshot.forecasts[0].stats.GOALS).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("aborts obsolete reads and never publishes their result", async () => {
    const { snapshot, body, intent } = fixture(); let release!: (value: Response) => void;
    const fetcher = vi.fn().mockImplementation(() => new Promise<Response>(resolve => { release = resolve; })); vi.stubGlobal("fetch", fetcher);
    const controller = new AbortController();
    const work = executeRosterPlanning(snapshot, intent, {}, {}, controller.signal);
    controller.abort(); release(respond(body));
    await expect(work).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  });
  it("runs the actual worker through the same mocked GET boundary as fallback", async () => {
    const { snapshot, body, intent } = fixture(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    const fallback = await executeRosterPlanning(snapshot, intent);
    const worker = { onmessage: null as ((event: { data: unknown }) => Promise<void>) | null, postMessage: vi.fn() };
    vi.stubGlobal("self", worker); await import("../../hooks/rosterPlanning.worker");
    await worker.onmessage!({ data: { snapshot: structuredClone(snapshot), intent, options: {}, candidateOptions: {} } });
    expect(worker.postMessage).toHaveBeenCalledWith(fallback);
  });
  it("coalesces the actual no-worker fallback and keeps public capacity after a later failure", async () => {
    const { snapshot, body, intent } = fixture(); vi.stubGlobal("Worker", undefined);
    const fetcher = vi.fn().mockResolvedValue(respond(body)); vi.stubGlobal("fetch", fetcher);
    const first = requestRosterPlanning(snapshot, intent, { publicContext: true });
    const second = requestRosterPlanning(snapshot, intent, { publicContext: true });
    const result = await first.promise;
    expect(await second.promise).toBe(result); expect(fetcher).toHaveBeenCalledOnce();
    expect(result.result.selected.projectedValue).toBe(7);
    first.release(); second.release();
    fetcher.mockRejectedValue(new Error("offline"));
    const empty = { ...snapshot, games: [], forecasts: [] };
    const next = requestRosterPlanning(empty, { ...intent, revision: intent.revision + 1 }, { publicContext: true }, [], result.displaySnapshot);
    const failed = await next.promise; next.release();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(failed.result.selected).toMatchObject({ activeGames: 1, projectedValue: null });
    expect(failed.displaySnapshot.forecasts).toEqual([]);
    expect(failed.displaySnapshot.lockedAssignments).toEqual(snapshot.lockedAssignments);
    expect(failed.displaySnapshot.realized).toEqual(snapshot.realized);
  });
  it.each(["current", "expired", "crosses deadline", "unused"])("checks the retained Yahoo position receipt at publication (%s)", async mode => {
    const { snapshot, body, intent } = fixture(); snapshot.context.provider = "yahoo";
    if (mode !== "unused") {
      snapshot.players[0].eligiblePositions = []; snapshot.players[0].eligibilityVerified = false;
      body.data.players[0].eligiblePositions = []; body.data.players[0].eligibilityVerified = false;
    }
    snapshot.evidence.roster = { source: "retained", seasonId: 20262027, asOf: now, completeness: "partial", limitations: ["Verify provider"] };
    const deadline = "2026-10-23T08:40:00.000Z";
    if (mode === "crosses deadline") {
      const original = candidates.candidatePlanMetrics;
      vi.spyOn(candidates, "candidatePlanMetrics").mockImplementation((...args) => {
        const result = original(...args);
        vi.spyOn(performance, "now").mockReturnValue(Date.parse(deadline) - Date.parse(now) + 1);
        return result;
      });
    }
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    const result = await executeRosterPlanning(snapshot, intent, { publicContext: true, yahooEligibility: {
      seasonId: 20262027, source: "yahoo_players", scope: "Yahoo default positions", expiresAt: mode === "expired" ? "2026-10-22T08:40:00.000Z" : deadline,
      status: "ready", limitations: ["Stored default positions only"], players: [{ playerId: "7", nhlId: 77, providerId: "yahoo-7", positions: ["C"],
        playerClass: "skater", asOf: now }] } });
    const verified = mode === "current" || mode === "unused";
    expect(result.displaySnapshot.players[0]).toMatchObject({ availability: "unknown", canDrop: null, reserveEligibility: [],
      eligiblePositions: verified ? ["C"] : [], eligibilityVerified: verified });
    expect(result.displaySnapshot.evidence.roster?.limitations).toEqual(verified ? ["Verify provider", "Stored default positions only"] : ["Verify provider"]);
    // The day turns at 3:00 a.m. New York time (07:00Z), before the receipt or any forecast lapses; the plan ends a minute earlier.
    expect(result.boundary).toBe("day");
    if (mode === "crosses deadline") expect(result.expiresAtMonotonic!).toBeLessThan(planningMonotonicNow());
    else expect(new Date(result.expiresAt!).toISOString()).toBe("2026-10-23T06:59:00.000Z");
  });

  it.each([false, true])("bootstraps public identity only for a matching manual player/team (mismatch %s)", async mismatch => {
    const { snapshot, body, intent } = fixture();
    delete snapshot.players[0].nhlTeamId; delete snapshot.players[0].rosterRevision;
    if (mismatch) snapshot.players[0].teamAbbreviation = "BOS";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    const result = await executeRosterPlanning(snapshot, intent, { publicContext: true });
    expect(result.displaySnapshot.players[0].nhlTeamId).toBe(mismatch ? undefined : 1);
    expect(result.displaySnapshot.players[0].rosterRevision).toBe(mismatch ? undefined : "roster-a");
    // Complete calendar has no BOS opportunity: retain the five banked goals,
    // with zero future contribution rather than borrowing MIN's two goals.
    expect(result.result.selected.projectedValue).toBe(mismatch ? 5 : 7);
    expect(snapshot.players[0].rosterRevision).toBeUndefined();
  });

  it.each([-5000, 5000])("uses the server evaluation clock despite %sms browser skew", async skew => {
    const { snapshot, body, intent } = fixture();
    vi.setSystemTime(new Date(Date.parse(now) + skew)); snapshot.context.asOf = new Date().toISOString();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    const result = await executeRosterPlanning(snapshot, intent);
    expect(result.readError).toBeNull(); expect(result.result.selected.projectedValue).toBe(7);
    expect(result.displaySnapshot.context.asOf).toBe(now);
    expect(snapshot.context.asOf).toBe(new Date(Date.parse(now) + skew).toISOString());
    const remaining = Date.parse("2026-10-23T06:59:00Z") - Date.parse(now);
    expect(result.expiresAt! - Date.now()).toBe(remaining);
    expect(result.expiresAtMonotonic! - planningMonotonicNow()).toBe(remaining);
  });
  it.each([null, { nonce: "old-generation", evaluatedAt: now }, { nonce: "missing-clock" }])("rejects an absent or mismatched current-read receipt %j", async read => {
    const { snapshot, body, intent } = fixture(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body, read)));
    expect((await executeRosterPlanning(snapshot, intent)).result.selected.projectedValue).toBeNull();
  });
  it("does not let a backward device-clock correction extend server authority", async () => {
    const { snapshot, body } = fixture();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    await withCurrentPlanningRead(snapshot, {}, currentRsoUsePolicy().revision, new AbortController().signal, () => {
      expect(currentPlanningTime()).toBe(Date.parse(now));
      vi.setSystemTime(new Date(Date.parse(now) - 60_000));
      vi.spyOn(performance, "now").mockReturnValue(2000);
      expect(currentPlanningTime()).toBe(Date.parse(now) + 2000);
    });
  });
  it.each([45000, PLANNING_READ_TIMEOUT_MS + 1])("bounds the delivery and decoding window (%dms)", async elapsed => {
    const { snapshot, body, intent } = fixture();
    vi.stubGlobal("fetch", vi.fn(async () => { vi.spyOn(performance, "now").mockReturnValue(elapsed); return respond(body); }));
    expect((await executeRosterPlanning(snapshot, intent)).result.selected.projectedValue).toBe(elapsed > PLANNING_READ_TIMEOUT_MS ? null : 7);
  });
  it.each([-5000, 5000])("uses server time for positive review admission and clears all output when it expires during compute (skew %s)", async skew => {
    const { snapshot, body, intent } = fixture();
    vi.setSystemTime(new Date(Date.parse(now) + skew)); snapshot.context.asOf = new Date().toISOString();
    const binding = { component: "synthetic-only", modelMode: "baseline", codeVersion: "e1".repeat(32),
      configurationHash: "a".repeat(64), artifactHash: "b".repeat(64), targetKey: "GOALS", horizonGames: 1,
      conditioning: "conditional_playing", participationLineage: "fixture", cutoffAt: now };
    const { cutoffAt: _, ...scope } = binding;
    const policy = { ...currentRsoUsePolicy(), reviews: [{ id: "synthetic-positive", binding: scope,
      reviewedAt: "2026-10-21T00:00:00Z", expiresAt: "2026-10-22T12:00:01Z", inputCutoffFrom: now,
      inputCutoffUntil: "2026-10-23T00:00:00Z", allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false },
      prospectiveEvidenceRef: "fictional-evidence", ownerApprovalRef: "fictional-approval" }] };
    vi.spyOn(policyModule, "currentRsoUsePolicy").mockReturnValue(policy);
    body.data.forecasts = [{ ...snapshot.forecasts[0], revisionId: "native", modelVersion: "1".repeat(40), producerCodeVersion: binding.codeVersion,
      rsoTargetBindings: { GOALS: binding } }];
    body.data.forecastManifest!.issuedRevisionIds = ["native"]; body.data.forecastManifest!.rsoUsePolicy!.bridgeRevisionIds = [];
    body.bridgeForecasts.rows = [];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    const before = await executeRosterPlanning(snapshot, intent);
    expect(before.result.selected.projectedValue).toBe(7);
    expect(before.expiresAtMonotonic! - planningMonotonicNow()).toBe(1000);
    const original = candidates.candidatePlanMetrics;
    vi.spyOn(candidates, "candidatePlanMetrics").mockImplementation((...args) => {
      const result = original(...args); vi.spyOn(performance, "now").mockReturnValue(2000); return result;
    });
    const expired = await executeRosterPlanning(snapshot, intent);
    expect(expired.result.selected.projectedValue).toBeNull();
    expect(expired.result.selected.forecastInputs).toEqual([]); expect(expired.displaySnapshot.forecasts).toEqual([]);
    // What is left is a schedule-only plan, which still ends at the next day turn.
    expect(expired.boundary).toBe("day"); expect(expired.expiresAtMonotonic! - planningMonotonicNow()).toBe(Date.parse("2026-10-23T06:59:00Z") - Date.parse(now) - 2000);
  });

  it("uses the server evaluation cutoff even when delivery takes longer than a future source timestamp", async () => {
    const { snapshot, body, intent } = fixture();
    body.bridgeForecasts.runs[0][3] = "2026-10-22T12:00:00.001Z";
    body.bridgeForecasts.runs[0][4] = "2026-10-22T12:00:00.001Z";
    vi.stubGlobal("fetch", vi.fn(async () => { vi.spyOn(performance, "now").mockReturnValue(2); return respond(body); }));
    const result = await executeRosterPlanning(snapshot, intent);
    expect(result.displaySnapshot.context.asOf).toBe(now);
    expect(result.result.selected.projectedValue).toBeNull();
  });
  it("counts delivery time toward source expiry and creates a new nonce for each generation", async () => {
    const { snapshot, body, intent } = fixture();
    body.bridgeForecasts.rows[0][3] = "2026-10-22T12:00:01Z";
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => { vi.spyOn(performance, "now").mockReturnValue(2000); return respond(body); });
    vi.stubGlobal("fetch", fetcher);
    const result = await executeRosterPlanning(snapshot, intent);
    expect(result.result.selected.projectedValue).toBeNull(); expect(result.displaySnapshot.forecasts).toEqual([]);
    await executeRosterPlanning(snapshot, intent);
    const nonces = fetcher.mock.calls.map(args => (args[1] as RequestInit).headers as Record<string, string>);
    expect(nonces[0]["X-RSO-Read-Nonce"]).not.toBe(nonces[1]["X-RSO-Read-Nonce"]);
  });

});

describe("current bridge row authority within one read", () => {
  const rev = () => currentRsoUsePolicy().revision;
  const valid = (row: GameForecast) => currentBridgeIsAuthorized(row, rev());
  const deepFrozen = (value: unknown, seen = new Set<object>()): boolean => {
    if (!value || typeof value !== "object" || seen.has(value)) return true;
    seen.add(value);
    return Object.isFrozen(value) && Object.values(value).every(item => deepFrozen(item, seen));
  };
  it("admits the exact deep-frozen row without re-fingerprinting it, and rechecks every copy", async () => {
    const { snapshot, body } = fixture();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    await withCurrentPlanningRead(snapshot, {}, rev(), new AbortController().signal, (input, data, error) => {
      expect(error).toBeNull();
      const row = input.forecasts[0];
      expect(row).toBe(data!.forecasts[0]);
      // The fast path is safe only because nothing reachable from an admitted row can change during the read.
      expect(data!.forecasts.every(item => deepFrozen(item))).toBe(true);
      const stringify = vi.spyOn(JSON, "stringify");
      expect(valid(row)).toBe(true);
      expect(stringify).not.toHaveBeenCalled();
      expect(valid({ ...row })).toBe(true);
      expect(stringify).toHaveBeenCalled();
      stringify.mockRestore();
      const before = JSON.stringify(row);
      expect(() => { (row.stats as Record<string, number>).GOALS = 99; }).toThrow(TypeError);
      expect(() => { (row as { expiresAt?: string }).expiresAt = "2030-01-01T00:00:00Z"; }).toThrow(TypeError);
      expect(() => { (row.issuedContext as { teamId: number }).teamId++; }).toThrow(TypeError);
      expect(JSON.stringify(row)).toBe(before);
      expect(valid(row)).toBe(true);
    });
  });
  it("rejects a row changed mid-request, a previous read's rows and any row once the read ends", async () => {
    const { snapshot, body } = fixture();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    let previous: GameForecast | undefined;
    for (let generation = 0; generation < 2; generation++) {
      const current = await withCurrentPlanningRead(snapshot, {}, rev(), new AbortController().signal, (input, _data, error) => {
        expect(error).toBeNull();
        const row = input.forecasts[0];
        expect(valid(row)).toBe(true);
        expect(currentBridgeIsAuthorized(row, "other-policy")).toBe(false);
        expect(valid(snapshot.forecasts[0])).toBe(false);
        if (previous) {
          expect(previous).not.toBe(row);
          expect(valid(previous)).toBe(false);
          expect(valid({ ...row, stats: previous.stats })).toBe(false);
        }
        expect(valid(structuredClone(row))).toBe(false);
        expect(valid({ ...row, stats: { ...row.stats } })).toBe(false);
        const copy = { ...row, issuedContext: { ...row.issuedContext! } };
        expect(valid(copy)).toBe(true);
        copy.issuedContext.teamId++;
        expect(valid(copy)).toBe(false);
        for (const altered of [
          { revisionId: "other" }, { expiresAt: "2030-01-01T00:00:00Z" }, { startProbability: 0.8 },
          { conditionalStats: { GOALS: 999 } }, { rsoTargetBindings: {} }, { limitations: ["changed"] },
        ]) expect(valid(Object.freeze({ ...row, ...altered }))).toBe(false);
        expect(valid(row)).toBe(true);
        return row;
      });
      expect(valid(current)).toBe(false);
      previous = current;
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("authenticated Yahoo generation through the real adapter", () => {
  function privateFixture(probability = 1) {
    const f = fixture(); f.snapshot.context.provider = "yahoo";
    f.snapshot.players[0].playerClass = "goalie"; f.snapshot.players[0].eligiblePositions = ["G"];
    f.snapshot.players[0].startingStatus = { source: "yahoo", date: f.snapshot.context.startDate, isStarting: probability === 0, observedAt: "2010-01-01T00:00:00Z" };
    f.body.data.players = structuredClone(f.snapshot.players); delete f.body.data.players[0].startingStatus;
    f.snapshot.rules.rosterSlots = { G: 1 }; f.snapshot.rules.scoring = { mode: "points", weights: { SAVES_GOALIE: 1 }, categories: [] };
    f.snapshot.realized = {}; f.snapshot.opponent = null; f.snapshot.lockedAssignments = [];
    f.body.bridgeForecasts.rows = [];
    f.body.data.forecasts = [{ ...f.snapshot.forecasts[0], stats: { SAVES_GOALIE: 25 * probability },
      conditionalStats: { SAVES_GOALIE: 25 }, startProbability: probability, confirmedStart: probability === 1 }];
    vi.stubGlobal("MessageChannel", MessageChannel); vi.stubGlobal("Worker", undefined);
    yahooAuth.session.mockResolvedValue({ data: { session: { access_token: "synthetic-only", user: { id: "owner" } } } });
    yahooAuth.onAuth.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
    const reply = (init: RequestInit) => ({ ...structuredClone(f.body), read: { ...JSON.parse(init.body as string),
      principalId: "owner", evaluatedAt: now, expiresAt: "2026-10-22T12:02:00Z" } });
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => ({ ok: true, json: async () => reply(init!) } as Response));
    vi.stubGlobal("fetch", fetcher);
    return { ...f, fetcher, reply, options: { yahooPrincipalId: "owner" } };
  }
  it.each([1, 0, .3])("uses verified current probability %s through both actual worker and no-worker fallback, ignoring contradictory saved labels", async probability => {
    const f = privateFixture(probability);
    const fallback = requestRosterPlanning(f.snapshot, f.intent, f.options);
    const same = requestRosterPlanning(f.snapshot, f.intent, f.options);
    const result = await fallback.promise;
    expect(await same.promise).toBe(result); expect(f.fetcher).toHaveBeenCalledOnce();
    expect(result.result.selected.projectedValue).toBe(25 * probability);
    expect(result.displaySnapshot.forecasts[0]).toMatchObject({ startProbability: probability,
      confirmedStart: probability === 1, stats: { SAVES_GOALIE: 25 * probability }, conditionalStats: { SAVES_GOALIE: 25 } });
    expect(result.expiresAtMonotonic! - planningMonotonicNow()).toBe(120000);
    // The two-minute Yahoo window, not a public input, ends this plan (a public-only stand-in may follow it).
    expect(result.privateLapsesFirst).toBe(true);
    expect(JSON.stringify(result)).not.toContain("synthetic-only");
    fallback.release(); same.release();
    const { runWorkerRequest } = await import("../../hooks/rosterPlanning.worker");
    let instance: { onmessage: ((event: { data: unknown }) => void) | null };
    const outgoing = vi.fn((data: unknown) => instance.onmessage?.({ data }));
    vi.stubGlobal("self", { postMessage: outgoing });
    class WorkerHarness {
      onmessage = null as ((event: { data: unknown }) => void) | null;
      onerror = null; terminate() {}
      constructor() { instance = this; }
      postMessage(data: Parameters<typeof runWorkerRequest>[0]["data"], ports: MessagePort[]) {
        void runWorkerRequest(new MessageEvent("message", { data, ports }));
      }
    }
    // Vite rewrites the worker URL to an origin-relative development URL. The
    // in-process harness has no worker document; resolve that URL locally only.
    const BrowserURL = URL;
    vi.stubGlobal("URL", class extends BrowserURL { constructor(url: string | URL, base?: string | URL) { super(url, base ?? "http://localhost"); } });
    vi.stubGlobal("Worker", WorkerHarness);
    const worker = requestRosterPlanning(f.snapshot, f.intent, f.options);
    const worked = await worker.promise; worker.release();
    expect(worked.result.selected.projectedValue).toBe(result.result.selected.projectedValue);
    expect(worked.displaySnapshot).toEqual(result.displaySnapshot); expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(outgoing).toHaveBeenCalledOnce();
    expect(restrictRsoForecast(JSON.parse(JSON.stringify(worked.displaySnapshot.forecasts[0])), worked.displaySnapshot.forecastManifest, now).allowedUses?.totals).toBe(false);
  });
  it("reuses private data only for the same elected principal before its original deadline", async () => {
    const f = privateFixture();
    const session = createRosterPlanningSession(); session.retain();
    const run = async (options: typeof f.options | { yahooReusePrincipalId?: string }, ids: string[] = []) => {
      const request = requestRosterPlanning(f.snapshot, f.intent, options, ids, undefined, session);
      try { return await request.promise; } finally { request.release(); }
    };
    const first = await run(f.options, ["7"]); // The candidate effect can arrive before the main plan.
    expect(first.data).not.toBeNull();
    expect((await run({ yahooReusePrincipalId: "owner" })).data).toBe(first.data);
    expect((await run({ yahooReusePrincipalId: "other" })).data).toBeNull();
    expect((await run({})).data).toBeNull();
    vi.advanceTimersByTime(120000);
    expect((await run({ yahooReusePrincipalId: "owner" })).data).toBeNull();
    expect(f.fetcher).toHaveBeenCalledOnce();
    session.release();
  });
  it.each(["principal", "team", "league", "season", "range", "nonce", "expired", "failure", "revoked"])("withdraws numeric forecasts for %s private receipts without public or old-provider fallback", async kind => {
    const f = privateFixture();
    f.fetcher.mockImplementation(async (_url, init) => {
      const body = f.reply(init!);
      if (kind === "principal") body.read.principalId = "other";
      if (kind === "team") body.read.teamId = "other";
      if (kind === "league") body.read.leagueId = "other";
      if (kind === "season") body.read.seasonId = 20252026;
      if (kind === "range") body.read.startDate = "2026-10-24";
      if (kind === "nonce") body.read.nonce = "replayed";
      if (kind === "expired") body.read.expiresAt = now;
      if (kind === "revoked") body.data.forecastManifest!.rsoUsePolicy!.revision = "revoked";
      return { ok: kind !== "failure", json: async () => body } as Response;
    });
    const request = requestRosterPlanning(f.snapshot, f.intent, f.options), result = await request.promise; request.release();
    expect(result.result.selected.projectedValue).toBeNull(); expect(result.displaySnapshot.forecasts).toEqual([]);
    expect(result.displaySnapshot.rules).toEqual(f.snapshot.rules); expect(result.displaySnapshot.roster).toEqual(f.snapshot.roster);
    expect(result.privateLapsesFirst).toBe(false);
    expect(f.fetcher).toHaveBeenCalledOnce();
  });
  it("reports a public input, not the Yahoo window, when a forecast expires first", async () => {
    const f = privateFixture();
    f.body.data.forecasts[0].expiresAt = "2026-10-22T12:01:00Z";
    const request = requestRosterPlanning(f.snapshot, f.intent, f.options), result = await request.promise; request.release();
    expect(result.expiresAt).not.toBeNull(); expect(result.privateLapsesFirst).toBe(false);
  });
  it("cannot mint private authority from options/worker request JSON without a runtime channel", async () => {
    const f = privateFixture();
    const result = await executeRosterPlanning(f.snapshot, f.intent, { ...f.options, response: f.body, privatePort: {}, trusted: true } as never);
    expect(result.result.selected.projectedValue).toBeNull(); expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("withdraws confirmation authority if its deadline expires during candidate computation", async () => {
    const f = privateFixture(), original = candidates.candidatePlanMetrics;
    vi.spyOn(candidates, "candidatePlanMetrics").mockImplementation((...args) => {
      const result = original(...args); vi.spyOn(performance, "now").mockReturnValue(120001); return result;
    });
    const request = requestRosterPlanning(f.snapshot, f.intent, f.options), result = await request.promise; request.release();
    expect(result.result.selected.projectedValue).toBeNull(); expect(result.displaySnapshot.forecasts).toEqual([]);
    expect(result.boundary).not.toBeNull(); expect(result.privateLapsesFirst).toBe(false);
  });
});

describe("a plan ends at every lock and at 3:00 a.m. New York time, with or without forecasts (TJ #309)", () => {
  /** One current read evaluated at `at`; `games` replaces the fixture game's day and start. */
  function planAt(at: string, options: { forecasts?: boolean; start?: string; lineupLockAt?: string; computeMs?: number; computedAt?: string } = {}) {
    const { snapshot, body, intent } = fixture(), start = options.start ?? "2026-10-23T20:00:00Z";
    vi.setSystemTime(new Date(at));
    const game = { ...snapshot.games[0], date: start.slice(0, 10), startsAt: start };
    const through = game.date > at.slice(0, 10) ? game.date : at.slice(0, 10);
    snapshot.context = { ...snapshot.context, startDate: "2026-10-19", endDate: through < "2026-10-25" ? "2026-10-25" : through, asOf: at };
    snapshot.games = [game]; body.data.games = [game]; snapshot.lockedAssignments = [];
    snapshot.rules.periods = [{ id: "season", start: "2026-10-01T07:00:00Z", end: "2027-04-20T07:00:00Z", remaining: 2, source: "manager" }];
    if (options.lineupLockAt) snapshot.rules.lineupPeriods = [{ id: "window", start: "2026-10-01T07:00:00Z", end: "2027-04-20T07:00:00Z", lockAt: options.lineupLockAt }];
    if (options.forecasts === false) { body.bridgeForecasts.rows = []; snapshot.forecasts = []; }
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (_url: string, init: { headers: Record<string, string> }) =>
      respond(body, { nonce: init.headers["X-RSO-Read-Nonce"], evaluatedAt: at })));
    if (options.computeMs) {
      const original = candidates.candidatePlanMetrics;
      vi.spyOn(candidates, "candidatePlanMetrics").mockImplementation((...args) => {
        const result = original(...args), before = Date.now();
        vi.setSystemTime(new Date(before + options.computeMs!)); vi.spyOn(performance, "now").mockReturnValue(performance.now() + options.computeMs!); return result;
      });
    }
    return executeRosterPlanning(snapshot, intent);
  }
  const ends = (run: Awaited<ReturnType<typeof planAt>>) => run.expiresAt === null ? null : new Date(run.expiresAt).toISOString();

  it.each([true, false])("ends a minute before the next puck drop (forecasts: %s)", async forecasts => {
    // The minute matches the planner's own timing: a move due "now" is timed a minute before the boundary.
    const run = await planAt("2026-10-23T12:00:00.000Z", { forecasts });
    expect(ends(run)).toBe("2026-10-23T19:59:00.000Z");
    expect(run).toMatchObject({ readExpired: false, boundary: "lock" });
  });
  it.each([
    ["an ordinary night", "2026-10-22T22:00:00.000Z", "2026-10-23T06:59:00.000Z"],
    ["the night clocks go back", "2026-11-01T02:00:00.000Z", "2026-11-01T07:59:00.000Z"],
    ["the day after clocks go back", "2026-11-01T12:00:00.000Z", "2026-11-02T07:59:00.000Z"],
    ["the night clocks go forward", "2027-03-14T02:00:00.000Z", "2027-03-14T06:59:00.000Z"],
  ])("ends at 3:00 a.m. New York time on %s when no game locks first", async (_label, at, end) => {
    const run = await planAt(at, { forecasts: false, start: "2027-04-01T20:00:00Z" });
    expect(ends(run)).toBe(end);
    expect(run.boundary).toBe("day");
  });
  it("ends at a weekly lineup lock before any game", async () => {
    const run = await planAt("2026-10-23T12:00:00.000Z", { forecasts: false, lineupLockAt: "2026-10-23T18:00:00Z" });
    expect(ends(run)).toBe("2026-10-23T17:59:00.000Z");
    expect(run.boundary).toBe("lock");
  });
  it.each([["a puck drop", "2026-10-23T19:58:59.000Z", "2026-10-23T20:00:00Z", "lock"], ["3:00 a.m. New York time", "2026-10-23T06:58:59.000Z", "2026-10-25T20:00:00Z", "day"]])(
    "arrives already out of date, with the plan still readable, when %s passes while it computes", async (_label, at, start, boundary) => {
    const run = await planAt(at, { forecasts: false, start, computeMs: 5000 });
    expect(run.expiresAt).toBeLessThanOrEqual(Date.now());
    expect(run).toMatchObject({ boundary, readExpired: false });
    expect(run.result.selected).toBeTruthy();
  });
  it("still allows a plan made inside the last minute, until the lock itself", async () => {
    expect(ends(await planAt("2026-10-23T19:59:30.000Z", { forecasts: false }))).toBe("2026-10-23T20:00:00.000Z");
  });
  it("is out of date at once when the read fails and the saved inputs are from before a boundary", async () => {
    const { snapshot, intent } = fixture();
    vi.setSystemTime(new Date("2026-10-25T15:00:00Z"));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    const run = await executeRosterPlanning(snapshot, intent);
    expect(run.readError).toBe("down");
    expect(run.expiresAt).toBeLessThanOrEqual(Date.now());
  });
  it("never ends a what-if made from an entered schedule by the clock", async () => {
    const { snapshot, intent } = fixture();
    vi.setSystemTime(new Date("2026-10-25T15:00:00Z"));
    const run = await executeRosterPlanning(snapshot, intent, { manualScheduleOnly: true });
    expect(run).toMatchObject({ expiresAt: null, boundary: null });
  });
  it("keeps earlier evidence deadlines ahead of the boundary", async () => {
    const { snapshot, body, intent } = fixture();
    body.bridgeForecasts.rows[0][3] = "2026-10-22T13:00:00Z";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(body)));
    const run = await executeRosterPlanning(snapshot, intent);
    expect(ends(run)).toBe("2026-10-22T13:00:00.000Z");
    expect(run.boundary).toBeNull();
  });
});
