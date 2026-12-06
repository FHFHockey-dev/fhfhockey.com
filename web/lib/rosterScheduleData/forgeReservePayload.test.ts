import { describe, expect, it, vi } from "vitest";
import { calendarLeadDay, forecastCalendarPolicy } from "lib/player-forecasts/contributions";
import type { GameForecast, PlanningData, PlanningPlayer, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import { withCurrentPlanningRead } from "lib/rosterScheduleOptimizer/currentPlanningRead";
import { defaultWorkspace, prepareAccountWorkspaceSave, SHARED_FORECAST_SAVE_NOTE } from "lib/rosterScheduleOptimizer/workspace";
import { evaluatePlan } from "lib/rosterScheduleOptimizer/planning";
import { candidatePlanMetrics } from "lib/rosterScheduleOptimizer/candidatePlanMetrics";
import { saveWorkspaceSchema, WORKSPACE_SAVE_BYTE_BUDGET, WORKSPACE_SAVE_UNPACKED_BYTE_BUDGET } from "lib/in-season/workspaceSchema";
import { compactBridgeForecasts, expandBridgeForecasts, jsonUtf8Bytes, packPlanningSnapshots, PLANNING_RESPONSE_BYTE_BUDGET, reserveCodeOf } from "./bridgeForecastWire";
import { encodePlanningDataTransport } from "./planningDataTransport";
import { buildForgeDailyBridgeForecasts, type ForgeDailyBridgeInputs } from "./forgeDailyBridge";
import { league, now, seasonId, SKATERS, LINEUP, type Shape } from "./forgeReservePayload.fixture";

function measure(days: number, shape: Shape = "typical") {
  const { players, games, inputs } = league(days, shape);
  const policy = forecastCalendarPolicy(Math.min(21, Math.max(days + 1, 1)));
  const result = buildForgeDailyBridgeForecasts(inputs, players, games, now, seasonId, policy);
  const { wire, forecasts: uncompacted } = compactBridgeForecasts(result.forecasts, { players, games }, seasonId);
  const opportunities = players.filter(player => player.teamAbbreviation).reduce((sum, player) =>
    sum + games.filter(game => game.teamAbbreviation === player.teamAbbreviation).length, 0);
  const expanded = result.forecasts.reduce((sum, row) => sum + jsonUtf8Bytes(row) + 1, 0);
  const playersBytes = jsonUtf8Bytes(players), gamesBytes = jsonUtf8Bytes(games);
  const started = performance.now();
  const rebuilt = expandBridgeForecasts(wire, { players, games });
  const decodeMs = performance.now() - started;
  return { days, players, games, result, wire, uncompacted, rebuilt, opportunities, decodeMs,
    bytes: { expanded, wire: jsonUtf8Bytes(wire), players: playersBytes, games: gamesBytes,
      // The stored, validated snapshot is unpacked: every forecast plus players and games.
      snapshot: expanded + playersBytes + gamesBytes } };
}
/** The tightest unpacked ceiling: the preservation backup check (8 MiB), which holds the saved snapshot unpacked. */
const BACKUP_LIMIT = 8 * 1024 * 1024;
/** Kept free under that ceiling for workspace copies (local, history, journal), roster settings and selections. */
const HEADROOM = 1_500_000;

describe("FORGE reserve payload (full selected-horizon coverage)", () => {
  it("covers every rostered player-game in a typical week and fits workspace save and restore limits", () => {
    const week = measure(7);
    expect(week.result.forecasts.length).toBe(week.opportunities);
    const covered = new Set(week.result.forecasts.map(row => `${row.playerId}:${row.gameId}`));
    for (const player of week.players.filter(row => row.teamAbbreviation))
      for (const game of week.games.filter(row => row.teamAbbreviation === player.teamAbbreviation)) expect(covered.has(`${player.id}:${game.id}`)).toBe(true);
    expect(week.result.limitations.some(text => /withheld|trimmed/.test(text))).toBe(false);
    expect(week.result.forecasts.filter(row => reserveCodeOf(row)).length).toBe(week.games.length * (SKATERS - LINEUP + 2));
    // Lossless transport: everything compacts and rebuilds exactly.
    expect(week.uncompacted).toEqual([]);
    expect(week.rebuilt).toEqual(week.result.forecasts);
    expect(week.bytes.wire + week.bytes.players + week.bytes.games).toBeLessThan(PLANNING_RESPONSE_BYTE_BUDGET);
    expect(week.bytes.snapshot).toBeLessThan(BACKUP_LIMIT - HEADROOM);
  });

  it.each([[7, "maximal"], [14, "typical"], [21, "typical"]] as const)("keeps all eligible rows across %i days (%s)", (days, shape) => {
    const { players, games, inputs } = league(days, shape);
    const policy = forecastCalendarPolicy(Math.min(21, days + 1));
    const result = buildForgeDailyBridgeForecasts(inputs, players, games, now, seasonId, policy);
    const scored = games.filter(game => calendarLeadDay(game.startsAt!, now.toISOString(), policy, game.date) < policy.calendarDays);
    const expected = players.filter(player => player.teamAbbreviation).flatMap(player =>
      scored.filter(game => game.teamAbbreviation === player.teamAbbreviation).map(game => `${player.id}:${game.id}`));
    expect(result.forecasts).toHaveLength(expected.length);
    expect(new Set(result.forecasts.map(row => `${row.playerId}:${row.gameId}`))).toEqual(new Set(expected));
    expect(result.forecasts.filter(row => reserveCodeOf(row))).toHaveLength(scored.length * (SKATERS - LINEUP + 2));
  });

  it("reports the measurement", () => {
    const rows = ([[7, "typical"], [7, "maximal"], [14, "typical"], [21, "typical"]] as const).map(([days, shape]) => {
      const m = measure(days, shape);
      const reserves = m.result.forecasts.filter(row => reserveCodeOf(row));
      return { days, shape, gameCount: m.games.length / 2, opportunities: m.opportunities, forecasts: m.result.forecasts.length, reserveRows: reserves.length, ...m.bytes,
        expandedPerRow: Math.round(m.bytes.expanded / m.result.forecasts.length),
        reserveExpandedPerRow: Math.round(reserves.reduce((sum, row: GameForecast) => sum + jsonUtf8Bytes(row) + 1, 0) / reserves.length),
        decodeMs: Math.round(m.decodeMs) };
    });
    console.info(`FORGE_RESERVE_PAYLOAD ${JSON.stringify(rows)}`);
    expect(rows[0].forecasts).toBe(rows[0].opportunities);
  });

  it("saves a wider plan and reloads every issued forecast through the current reader on reopen", async () => {
    const { players, games, wire, result } = measure(14);
    const dates = games.map(game => game.date).sort();
    const workspace = defaultWorkspace(now);
    workspace.context = { provider: "yahoo", seasonId, leagueId: "fixture-league", teamId: "fixture-team",
      startDate: dates[0], endDate: dates.at(-1)!, timeZone: "UTC", asOf: now.toISOString() };
    const member = players.find(player => player.teamAbbreviation && player.playerClass === "skater")!;
    workspace.roster = [{ playerId: member.id, position: "active" }];
    workspace.intent.protectedPlayerIds = [member.id];
    workspace.realized = { GOALS: 2 };
    const revisionIds = [...new Set(result.forecasts.map(row => row.revisionId))];
    const data: PlanningData = { players, games, forecasts: [], evidence: {}, forecastManifest: {
      version: "planning-forecasts-v1", id: "wide-current-read", seasonId, asOf: now.toISOString(),
      scheduleRevision: "fixture", rosterRevision: "fixture", issuedRevisionIds: revisionIds, baselineChecksum: null,
      requiredOpportunities: result.forecasts.length, forecastedOpportunities: result.forecasts.length, exclusionCounts: {},
      rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: revisionIds },
    } };
    const snapshot: PlanningSnapshot = { id: "wide-fixture", context: workspace.context, players, games, forecasts: result.forecasts,
      roster: workspace.roster, rules: workspace.rules, lockedAssignments: [], realized: workspace.realized, opponent: null,
      forecastManifest: data.forecastManifest, evidence: { roster: { source: "Yahoo roster fixture", asOf: workspace.context.asOf,
        seasonId, completeness: "complete", limitations: [] } } };
    const original = { workspace, snapshot, expectedVersion: 2 };
    const normal = { ...original, snapshot: { ...snapshot, forecasts: snapshot.forecasts.slice(0, 1) } };
    expect(prepareAccountWorkspaceSave(normal)).toEqual({ body: JSON.stringify(packPlanningSnapshots(normal)), reloadsSharedForecasts: false });
    expect(jsonUtf8Bytes(packPlanningSnapshots(original))).toBeGreaterThan(WORKSPACE_SAVE_BYTE_BUDGET);
    const expandedOnly = { ...original, snapshot: { ...snapshot, forecasts: snapshot.forecasts.slice(150) } };
    expect(jsonUtf8Bytes(packPlanningSnapshots(expandedOnly))).toBeLessThan(WORKSPACE_SAVE_BYTE_BUDGET);
    expect(jsonUtf8Bytes(expandedOnly)).toBeGreaterThan(WORKSPACE_SAVE_UNPACKED_BYTE_BUDGET);
    expect(prepareAccountWorkspaceSave(expandedOnly).reloadsSharedForecasts).toBe(true);
    const serialized = prepareAccountWorkspaceSave(original);
    expect(serialized.reloadsSharedForecasts).toBe(true);
    const reopened = saveWorkspaceSchema.parse(JSON.parse(serialized.body));
    expect(reopened.workspace).toEqual(workspace);
    expect(reopened.snapshot).toMatchObject({ players, games, roster: snapshot.roster, realized: snapshot.realized, forecasts: [],
      evidence: { ...snapshot.evidence, sharedForecastSave: { limitations: [SHARED_FORECAST_SAVE_NOTE] } } });
    expect(original.snapshot.forecasts).toBe(result.forecasts);
    expect(original.snapshot.forecasts).toHaveLength(6392);

    // If the retained evidence alone is oversized, leave it intact and fail the preflight.
    const providerNotes = Array.from({ length: 1000 }, (_, index) => `${index} ${"private provider evidence ".repeat(35)}`);
    const providerEvidence = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`private-source-${index}`,
      { ...snapshot.evidence.roster, limitations: providerNotes }]));
    expect(() => prepareAccountWorkspaceSave({ ...original, snapshot: { ...snapshot, evidence: providerEvidence } }))
      .toThrow("This workspace is too large to save. Shorten the planning range. Your local plan is unchanged.");

    const transport = encodePlanningDataTransport(data);
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => ({ ok: true, json: async () => ({
      success: true, data: transport, bridgeForecasts: wire,
      read: { nonce: (init.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now.toISOString() },
    }) }) as Response);
    vi.stubGlobal("fetch", fetcher);
    try {
      const restored = await withCurrentPlanningRead(reopened.snapshot!, {}, currentRsoUsePolicy().revision, new AbortController().signal,
        (view, _data, error) => { expect(error).toBeNull(); return view; });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(restored.forecasts).toEqual(result.forecasts);
      expect(restored.players).toEqual(reopened.snapshot!.players);
    } finally { vi.unstubAllGlobals(); }
  }, 15000);

  it("with the reserve pass off, gives every rostered player a row so one scratched roster player no longer blanks every candidate", async () => {
    // P1 (2026-10-26): one rostered skater with no FORGE line used to null the roster baseline and every candidate's points.
    const { players: catalog, games, inputs } = league(7, "typical");
    const { reserves: _off, ...flagOff } = inputs;
    const built = buildForgeDailyBridgeForecasts(flagOff, catalog, games, now, seasonId, forecastCalendarPolicy(14));
    const teamed = catalog.filter(player => player.teamAbbreviation);
    const indexOf = (player: PlanningPlayer) => (player.nhlId! - 8470000) % 100;
    const lineupSkater = (player: PlanningPlayer) => player.playerClass === "skater" && indexOf(player) < LINEUP;
    // With the pass off, a real line or a labelled unknown covers every rostered player's games.
    const opportunities = teamed.reduce((sum, player) => sum + games.filter(game => game.teamAbbreviation === player.teamAbbreviation).length, 0);
    expect(built.forecasts).toHaveLength(opportunities);
    const roster = [...teamed.filter(lineupSkater).filter((_, index) => index % 30 === 0).slice(0, 17),
      ...teamed.filter(player => player.playerClass === "goalie" && indexOf(player) === SKATERS).slice(0, 2)];
    const scratched = teamed.find(player => player.playerClass === "skater" && indexOf(player) >= LINEUP && !roster.includes(player))!;
    expect(built.forecasts.filter(row => row.playerId === scratched.id).every(row => reserveCodeOf(row) === "skater:no_forge_line")).toBe(true);
    const others = teamed.filter(player => !roster.includes(player) && player !== scratched && player.playerClass === "skater" && indexOf(player) < LINEUP)
      .filter((_, index) => index % 2 === 0).slice(0, 242);
    const owned = new Set([...roster, scratched, ...others].map(player => player.id));
    const free = new Set(teamed.filter(player => !owned.has(player.id)).slice(0, 815).map(player => player.id));
    const players = catalog.map(player => ({ ...player, eligibilityVerified: owned.has(player.id) || free.has(player.id),
      canDrop: owned.has(player.id) ? true : player.canDrop,
      // A known low ownership, so the shared drop-safety cutoff (TJ, 2026-11-23) lets the roster be dropped.
      ownership: owned.has(player.id) ? 5 : player.ownership,
      availability: free.has(player.id) ? "free_agent" as const : owned.has(player.id) ? "rostered" as const : "unknown" as const }));
    const { wire } = compactBridgeForecasts(built.forecasts, { players, games }, seasonId);
    const revisions = [...new Set(built.forecasts.map(row => row.revisionId))].sort();
    const data: PlanningData = { players, games, forecasts: [], baselineSources: [], participationSources: [],
      evidence: { schedule: { source: "fixture", asOf: now.toISOString(), seasonId, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: "current-read", seasonId, asOf: now.toISOString(),
        scheduleRevision: "schedule", rosterRevision: "roster", issuedRevisionIds: revisions, baselineChecksum: null,
        requiredOpportunities: built.forecasts.length, forecastedOpportunities: built.forecasts.length, exclusionCounts: {},
        rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: revisions } } };
    const body = { success: true, data, bridgeForecasts: wire };
    const intent = { revision: 1, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk" as const,
      goalieWindow: "any" as const, goalieSplit: "mon_wed" as const, alternativeCount: 5 as const, objective: "outcome" as const };
    // Goalie wins need team-strength priors this fixture lacks, so the league scores skater heads and saves.
    const snapshot: PlanningSnapshot = { id: "snap",
      context: { provider: "manual", seasonId, leagueId: "l", teamId: "t", startDate: "2026-10-27", endDate: "2026-11-02", timeZone: "UTC", asOf: now.toISOString() },
      players, games, forecasts: [], roster: [...roster, scratched].map(player => ({ playerId: player.id, position: "active" as const })),
      lockedAssignments: [], realized: {}, opponent: null,
      rules: { lineupMode: "daily", rosterSlots: { C: 6, D: 4, UTIL: 1, G: 2, BN: 7 }, acquisitionTiming: "next_day", acquisitionCost: 1,
        periods: [{ id: "w", start: "2026-10-26T00:00:00.000Z", end: "2026-11-03T00:00:00.000Z", remaining: 4, source: "provider" }],
        scoring: { mode: "points", weights: { GOALS: 3, ASSISTS: 2, SHOTS_ON_GOAL: 0.4, HITS: 0.2, BLOCKED_SHOTS: 0.3, SAVES_GOALIE: 0.2 }, categories: [] },
        goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none" }, unsupported: [] },
      evidence: { schedule: { source: "fixture", asOf: now.toISOString(), seasonId, completeness: "complete", limitations: [] } } };
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => ({ ok: true, json: async () => JSON.parse(JSON.stringify({ ...body,
      read: { nonce: (init.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now.toISOString() } })) }) as Response));
    try {
      const result = await withCurrentPlanningRead(snapshot, {}, currentRsoUsePolicy().revision, new AbortController().signal, (input, _data, readError) => {
        expect(readError).toBeNull();
        return { baseline: evaluatePlan(input, intent, "outcome", [], false), metrics: candidatePlanMetrics(input, intent, { maxCandidates: 8, maxEvaluations: 24 }) };
      });
      // The scratched player is unknown (decisions 3, 47), so the lineup total is incomplete, not a fabricated 0 ...
      expect(result.baseline.comparisonEligible).toBe(false);
      expect(result.baseline.projectedValue).toBeNull();
      expect(result.baseline.knownComparison?.unknownPlayerIds).toEqual([scratched.id]);
      expect(result.baseline.knownComparison!.knownValue).toBeGreaterThan(0);
      // ... yet his unchanged games cancel (TJ, 2026-11-12, difference-based), so every evaluated candidate still gets
      // net points (bounded here to keep the test fast; production evaluates 40).
      expect(result.metrics.search.candidates).toBe(8);
      expect(result.metrics.activePoints.filter(([, value]) => value != null)).toHaveLength(8);
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  }, 60000);
});
