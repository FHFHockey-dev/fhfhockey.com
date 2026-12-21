// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { evaluatePayloadBudget } from "lib/dashboard/perfBudget";
import { addStartChartPositionRanks } from "lib/projections/startChartFantasyScoring";
import { normalizeStartChartResponse } from "lib/projections/startChartContract";
import { consumerGameRevisionFixture, setConsumerSkaterEvidence } from "../../../fixtures/consumerGameRevision";
import { normalizePlanningGames, publicPlanningForecasts } from "lib/rosterScheduleData/planning";
import { evaluatePlan } from "lib/rosterScheduleOptimizer/planning";
import type { PlanIntent, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import { buildForgeInputProvenance, FORGE_EXTERNAL_FANTASY_INPUT_CONTRACT } from "lib/projections/calibrationEligibility";
import { runHorizonFilter } from "lib/projections/releasedRunFence";
import type { ForgeGameRevision } from "lib/projections/gameRevisions";
import { buildGameExpectations } from "lib/player-forecasts/gameExpectations";
import { buildGameExpectationView, decodeGameExpectationView } from "lib/player-forecasts/gameExpectationView";
import { decodePlanningDataTransport, encodePlanningDataTransport } from "lib/rosterScheduleData/planningDataTransport";
import { BOARD_CATEGORIES } from "lib/projections/starterBoardScoring";
import type { ContributionSource } from "lib/player-forecasts/contributions";
import type { PlanningData } from "lib/rosterScheduleOptimizer/planningTypes";
import * as rsoPolicy from "lib/player-forecasts/rsoUsePolicy";
import { bindFixtureForecast, fixtureRsoPolicy } from "lib/player-forecasts/rsoUsePolicy.fixtures";
import { provenSnapshotRow } from "lib/projections/externalInputProof.fixtures";

const {
  fromMock,
  rpcMock,
  getSeasonForDateMock,
  fetchTeamRatingsAsOfMock,
  eqMock,
  gtMock,
  loadGameExpectationsMock,
  selectSourceMock,
} = vi.hoisted(() => ({
  fromMock: vi.fn(),
  rpcMock: vi.fn(),
  getSeasonForDateMock: vi.fn(),
  fetchTeamRatingsAsOfMock: vi.fn(),
  eqMock: vi.fn(),
  gtMock: vi.fn(),
  loadGameExpectationsMock: vi.fn(),
  selectSourceMock: vi.fn(),
}));

vi.mock("lib/player-forecasts/gameExpectationReader", () => ({ loadGameExpectations: loadGameExpectationsMock }));
vi.mock("lib/player-forecasts/forecastServingSource", async (importOriginal) => ({
  ...await importOriginal<typeof import("lib/player-forecasts/forecastServingSource")>(),
  selectForecastServingSource: selectSourceMock,
}));

vi.mock("lib/supabase/server", () => ({
  default: {
    from: fromMock,
    rpc: rpcMock,
  },
}));

vi.mock("lib/NHL/server", () => ({
  getLatestStartedSeasonForDate: getSeasonForDateMock,
}));

vi.mock("lib/teamRatingsService", () => ({
  fetchTeamRatingsAsOf: fetchTeamRatingsAsOfMock,
}));

type QueryResult = {
  data?: any;
  error: { message?: string } | null;
  count?: number;
};

function createQueryBuilder(resolver: () => QueryResult) {
  const builder: any = {
    select() {
      return builder;
    },
    is() { return builder; },
    not() { return builder; },
    abortSignal() { return builder; },
    eq(...args: unknown[]) {
      eqMock(...args);
      return builder;
    },
    or() { return builder; },
    in() {
      return builder;
    },
    gt(...args: unknown[]) {
      gtMock(...args);
      return builder;
    },
    gte() {
      return builder;
    },
    lte() {
      return builder;
    },
    order() {
      return builder;
    },
    limit() {
      return builder;
    },
    range() {
      return builder;
    },
    maybeSingle() {
      const out = resolver();
      const data = Array.isArray(out.data)
        ? (out.data[0] ?? null)
        : (out.data ?? null);
      return Promise.resolve({ data, error: out.error });
    },
    then(resolve: (value: any) => any) {
      const out = resolver();
      return Promise.resolve(
        resolve({ data: out.data ?? [], error: out.error, count: out.count }),
      );
    },
  };
  return builder;
}

function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string | string[]>,
    body: null as any,
    setHeader(key: string, value: string | string[]) {
      this.headers[key] = value;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

// Runs whose captured snapshot carries no exclusion claim (legacy, possibly blended); every other run is proven.
let unprovenRunIds = new Set<string>();
function snapshotBuilder() {
  const builder = createQueryBuilder(() => ({ error: null,
    data: (builder.ids ?? []).filter((id: string) => !unprovenRunIds.has(id)).map(provenSnapshotRow) }));
  builder.in = (_column: string, ids: string[]) => { builder.ids = ids; return builder; };
  return builder;
}

// Trusted = approved rows of the served CTPI version (v2).
const trustedTeamFormColumns = {
  publication_status: "approved",
  formula_version: "recent-team-form-v2-candidate-2",
  input_version: "ctpi-one-team-game-input-v3-candidate",
  source_game_count: "10",
};

const defaultProjection = {
  run_id: "run-123",
  as_of_date: "2026-02-07",
  horizon_games: 1,
  player_id: 8478402,
  team_id: 8,
  game_id: 1001,
  opponent_team_id: 10,
  proj_goals_es: 0.4,
  proj_goals_pp: 0.2,
  proj_goals_pk: 0,
  proj_assists_es: 0.5,
  proj_assists_pp: 0.1,
  proj_assists_pk: 0,
  proj_shots_es: 2.7,
  proj_shots_pp: 0.8,
  proj_shots_pk: 0,
  proj_hits: 0.6,
  proj_blocks: 0.4,
  proj_pim: 0.1,
};

// Synthetic engineering inputs only; these released flags do not qualify a real public source.
function dailyExpectationFixture() {
  const now = new Date("2026-02-07T17:00:00Z");
  const scope = { seasonId: 20252026, startDate: "2026-02-07", endDate: "2026-02-07",
    timeZone: "America/New_York", mode: "calendar" as const, games: 1 };
  const data: PlanningData = { players: [7, 8].map(id => ({ id: String(id), nhlId: id * 11, nhlTeamId: 8,
    name: `Synthetic skater ${id}`, rosterRevision: `roster-${id}`, teamAbbreviation: "MTL", eligiblePositions: ["C"],
    playerClass: "skater", availability: "unknown", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] })),
    games: [{ id: "1001", date: scope.startDate, startsAt: "2026-02-07T23:00:00Z", teamAbbreviation: "MTL",
      opponent: "TOR", home: false, status: "scheduled", scheduleRevision: "schedule-original" }], forecasts: [],
    evidence: { schedule: { source: "synthetic", asOf: now.toISOString(), seasonId: scope.seasonId,
      completeness: "complete", limitations: [] } } };
  data.baselineSources = data.players.flatMap(player => Object.entries({ GOALS: 1, ASSISTS: 2, PP_POINTS: 0,
    SHOTS_ON_GOAL: 3, HITS: 4, BLOCKED_SHOTS: 5 }).map(([targetKey, mean]): ContributionSource => ({
      kind: "baseline", sourceId: `synthetic-native:${player.id}:${targetKey}`, policyVersion: "native-fixture-v1", released: true,
      playerId: Number(player.id), nhlPlayerId: player.nhlId!, seasonId: scope.seasonId, teamId: 8,
      rosterRevision: player.rosterRevision!, scheduleRevision: "catalog-original", targetKey, unit: "count",
      basis: "per_appearance", mean: mean * (player.id === "7" ? 1 : 2), participationIntegrated: false,
      cutoffAt: "2026-02-07T15:00:00Z", issuedAt: "2026-02-07T16:00:00Z", expiresAt: "2026-02-07T22:00:00Z",
      sourceWatermark: "synthetic-raw-hash", allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: true },
    })));
  return { response: buildGameExpectations(data, scope, now), data, scope, now };
}

const actualServingSource = () => vi.importActual<typeof import("lib/player-forecasts/forecastServingSource")>("lib/player-forecasts/forecastServingSource");
// A selected native head whose catalog outlives every clock these fixtures use.
function nativeSource(overrides: Partial<{ headRevision: number; expiresAt: string }> = {}) {
  return { kind: "native" as const, headId: "00000000-0000-4000-8000-000000000001", headRevision: 1,
    issuedAt: "2026-02-07T12:00:00.000Z", expiresAt: "2026-02-09T00:00:00.000Z", environment: {}, ...overrides };
}
const useNativeSource = (overrides?: Parameters<typeof nativeSource>[0]) => selectSourceMock.mockResolvedValue(nativeSource(overrides));

function goalieExpectationFixture(comparisonAllowed = false) {
  const fixture = dailyExpectationFixture(), player = fixture.response.players[0], game = player.games[0];
  fixture.response.players = [player]; player.playerClass = "goalie"; player.positions = ["G"];
  game.startProbability = 0.75; game.appearanceProbability = null;
  const template = game.targets.SHOTS_ON_GOAL;
  game.targets = { SAVES_GOALIE: { ...template, expected: 22, conditional: null, basis: "per_start",
    allowedUses: { assignment: false, totals: true, comparison: comparisonAllowed, conditionalTieBreak: false },
    issuedAt: "2026-02-07T16:45:00Z", expiresAt: "2026-02-07T17:00:02Z", participationRevisionId: "start-original",
    participation: { revisionId: "start-original", basis: "start", probability: 0.75,
      cutoffAt: "2026-02-07T16:30:00Z", issuedAt: "2026-02-07T16:45:00Z", expiresAt: "2026-02-07T17:00:02Z" } },
    WINS_GOALIE: { ...template, expected: 0.4, conditional: null, basis: "unconditional_game",
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, participation: null,
      participationRevisionId: null } };
  return fixture;
}

describe("/api/v1/start-chart", () => {
  it("assigns deterministic competition ranks per eligible position", () => {
    const ranked = addStartChartPositionRanks([
      {
        player_id: 30,
        positions: ["C", "RW"],
        proj_fantasy_points: 4.5,
      },
      {
        player_id: 10,
        positions: ["C"],
        proj_fantasy_points: 4.5,
      },
      {
        player_id: 20,
        positions: ["C"],
        proj_fantasy_points: 4,
      },
      {
        player_id: 40,
        positions: ["G"],
        proj_fantasy_points: null,
        start_probability: null,
      },
    ]);

    expect(
      ranked.map(({ player_id, position_ranks }) => ({
        player_id,
        position_ranks,
      })),
    ).toEqual([
      { player_id: 30, position_ranks: { C: 1, RW: 1 } },
      { player_id: 10, position_ranks: { C: 1 } },
      { player_id: 20, position_ranks: { C: 3 } },
      { player_id: 40, position_ranks: {} },
    ]);
    expect(addStartChartPositionRanks([...ranked].reverse())).toEqual(
      [...ranked].reverse(),
    );
  });

  it("keeps duplicate-player game rows distinct while ranking deterministic ties", () => {
    const ranked = addStartChartPositionRanks([
      {
        row_key: "run-1:game-2:7:1",
        game_id: 2,
        team_id: 20,
        player_id: 7,
        positions: ["C"],
        proj_fantasy_points: 5,
      },
      {
        row_key: "run-1:game-1:7:1",
        game_id: 1,
        team_id: 20,
        player_id: 7,
        positions: ["C"],
        proj_fantasy_points: 4,
      },
      {
        row_key: "run-1:game-3:8:1",
        game_id: 3,
        team_id: 10,
        player_id: 8,
        positions: ["C"],
        proj_fantasy_points: 4,
      },
    ]);

    expect(
      ranked.map((row) => ({
        row_key: row.row_key,
        rank: row.position_ranks.C,
      })),
    ).toEqual([
      { row_key: "run-1:game-2:7:1", rank: 1 },
      { row_key: "run-1:game-1:7:1", rank: 2 },
      { row_key: "run-1:game-3:8:1", rank: 2 },
    ]);
  });

  it("grades higher opponent xGA as easier with average ranks for ties", async () => {
    vi.resetModules();
    const {
      computeDefenseEaseGrades,
      getPregameTeamFormThroughDate,
      normalizeProjectedToiMinutes,
    } = await import("../../../../pages/api/v1/start-chart");
    const rating = (teamAbbr: string, xga60: number | null) =>
      ({ teamAbbr, components: { xga60 } }) as any;

    const grades = computeDefenseEaseGrades([
      rating("BOS", 2),
      rating("MTL", 3),
      rating("TOR", 3),
      rating("SJS", 4),
      rating("NODATA", null),
    ]);

    expect(grades.get("BOS")).toBe(0);
    expect(grades.get("MTL")).toBe(50);
    expect(grades.get("TOR")).toBe(50);
    expect(grades.get("SJS")).toBe(100);
    expect(grades.has("NODATA")).toBe(false);
    expect(computeDefenseEaseGrades([rating("ONLY", 3.2)]).get("ONLY")).toBe(
      50,
    );
    expect(normalizeProjectedToiMinutes(900, 180, null)).toBe(18);
    expect(normalizeProjectedToiMinutes(null, null, null)).toBeNull();
    expect(normalizeProjectedToiMinutes(3901, null, null)).toBeNull();
    expect(normalizeProjectedToiMinutes(-1, 180, null)).toBeNull();
    expect(getPregameTeamFormThroughDate("2026-03-01")).toBe("2026-02-28");
  });

  it("resolves duplicate Yahoo identities by exact slate team and rejects unresolved ambiguity", async () => {
    vi.resetModules();
    const { resolveYahooPlayerMappings } =
      await import("../../../../pages/api/v1/start-chart");

    const { mapped, ambiguousPlayerIds } = resolveYahooPlayerMappings(
      [
        {
          nhl_player_id: "8478427",
          yahoo_player_id: "7654",
          yahoo_team: "PIT",
        },
        {
          nhl_player_id: "8478427",
          yahoo_player_id: "6777",
          yahoo_team: "CAR",
        },
        {
          nhl_player_id: "1",
          yahoo_player_id: "10",
          yahoo_team: "BOS",
        },
        {
          nhl_player_id: "1",
          yahoo_player_id: "11",
          yahoo_team: "NYR",
        },
        {
          nhl_player_id: "2",
          yahoo_player_id: "20",
        },
        {
          nhl_player_id: "3",
          yahoo_player_id: "465.p.6743",
          yahoo_team: "EDM",
        },
        {
          nhl_player_id: "3",
          yahoo_player_id: "477.p.6743",
          yahoo_team: "EDM",
        },
      ],
      new Map([
        [8478427, "CAR"],
        [1, null],
        [2, "MTL"],
        [3, "EDM"],
      ]),
    );

    expect(mapped.get(8478427)).toBe(6777);
    expect(mapped.get(2)).toBe(20);
    expect(mapped.get(3)).toBe(6743);
    expect(mapped.has(1)).toBe(false);
    expect(ambiguousPlayerIds).toEqual(new Set([1]));
  });

  it("uses only ownership observations available on or before the slate", async () => {
    vi.resetModules();
    const { parseOwnershipAsOf } =
      await import("../../../../pages/api/v1/start-chart");

    expect(
      parseOwnershipAsOf(
        {
          ownership_timeline: [
            { date: "2026-02-08", percent: 99 },
            { date: "2026-02-07", percent: 47 },
            { date: "2026-02-06", percent: 42 },
          ],
          percent_ownership: 88,
          last_updated: "2026-02-08T12:00:00Z",
        } as any,
        "2026-02-07",
      ),
    ).toEqual({ value: 47, asOfDate: "2026-02-07" });

    expect(
      parseOwnershipAsOf(
        {
          ownership_timeline: [{ date: "2026-02-08", percent: 99 }],
          percent_ownership: 88,
          last_updated: "2026-02-08T12:00:00Z",
        } as any,
        "2026-02-07",
      ),
    ).toEqual({ value: null, asOfDate: null });

    expect(
      parseOwnershipAsOf(
        {
          ownership_timeline: [{ date: "2026-02-07", percent: "" }],
          percent_ownership: null,
          last_updated: "2026-02-07T12:00:00Z",
        } as any,
        "2026-02-07",
      ),
    ).toEqual({ value: null, asOfDate: null });

    expect(
      parseOwnershipAsOf(
        {
          ownership_timeline: [{ date: "2026-02-07", percent: 0 }],
          percent_ownership: null,
          last_updated: "2026-02-07T12:00:00Z",
        } as any,
        "2026-02-07",
      ),
    ).toEqual({ value: 0, asOfDate: "2026-02-07" });
  });

  it("normalizes legacy and enriched fields without coercing missing values", () => {
    const normalized = normalizeStartChartResponse({
      dateUsed: "2026-02-07",
      requestedDate: "2026-02-08",
      fallbackApplied: true,
      serving: { mode: "fallback", gapDays: 1 },
      players: [
        {
          player_id: 7,
          name: "Historical Skater",
          positions: ["C"],
          proj_fantasy_points: null,
          games_remaining_week: null,
          percent_ownership: null,
        },
      ],
      games: [],
    });

    expect(normalized).toMatchObject({
      date: "2026-02-07",
      resolvedDate: "2026-02-07",
      requestedDate: "2026-02-08",
      fallbackApplied: true,
      serving: { mode: "fallback", ageDays: 1 },
    });
    expect(normalized.players[0]).toMatchObject({
      player_id: 7,
      proj_fantasy_points: null,
      games_remaining_week: null,
      percent_ownership: null,
    });
  });

  afterEach(() => vi.useRealTimers());

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-02-07T17:00:00Z"));
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    unprovenRunIds = new Set();
    // The real selector: with no head env it selects legacy without a lookup.
    selectSourceMock.mockImplementation((await actualServingSource()).selectForecastServingSource);
    rpcMock.mockResolvedValue({
      data: null,
      error: { code: "PGRST202", message: "function is not installed" },
    });
    getSeasonForDateMock.mockResolvedValue({
      id: 20252026,
      startDate: "2025-10-07T00:00:00Z",
    });
    const ratings = [
      {
        teamAbbr: "TOR",
        date: "2026-02-07",
        offRating: 80,
        defRating: 75,
        paceRating: 78,
        ppTier: 1,
        pkTier: 2,
        trend10: 4,
        components: {
          xgf60: 3.1,
          gf60: 3.0,
          sf60: 32,
          xga60: 3.0,
          ga60: 2.9,
          sa60: 29,
          pace60: 61,
        },
        finishingRating: null,
        goalieRating: null,
        dangerRating: null,
        specialRating: null,
        disciplineRating: null,
        varianceFlag: null,
      },
      {
        teamAbbr: "MTL",
        date: "2026-02-07",
        offRating: 70,
        defRating: 68,
        paceRating: 71,
        ppTier: 2,
        pkTier: 2,
        trend10: -2,
        components: {
          xgf60: 2.6,
          gf60: 2.5,
          sf60: 28,
          xga60: 2.8,
          ga60: 2.9,
          sa60: 31,
          pace60: 58,
        },
        finishingRating: null,
        goalieRating: null,
        dangerRating: null,
        specialRating: null,
        disciplineRating: null,
        varianceFlag: null,
      },
    ];
    fetchTeamRatingsAsOfMock.mockResolvedValue({
      requestedDate: "2026-02-07",
      resolvedDate: "2026-02-07",
      ratings,
    });

    fromMock.mockImplementation((table: string) => {
      if (table === "player_projections") {
        throw new Error("legacy player_projections should not be queried");
      }
      if (table === "games") {
        return createQueryBuilder(() => ({
          data: [
            {
              id: 1001,
              date: "2026-02-07",
              homeTeamId: 10,
              awayTeamId: 8,
            },
          ],
          error: null,
        }));
      }
      if (table === "forge_player_projections") {
        throw new Error(
          "Start Chart should read projections through the selected FORGE run",
        );
      }
      if (table === "forge_runs") {
        return createQueryBuilder(() => ({
          data: [
            {
              run_id: "run-123",
              as_of_date: "2026-02-07",
              created_at: "2026-02-07T12:00:00Z",
              updated_at: "2026-02-07T12:05:00Z",
              git_sha: "a".repeat(40),
              metrics: { input_provenance: { external_fantasy_input_contract: FORGE_EXTERNAL_FANTASY_INPUT_CONTRACT } },
              forge_player_projections: [defaultProjection],
            },
          ],
          error: null,
        }));
      }
      if (table === "goalie_start_projections") {
        return createQueryBuilder(() => ({
          data: [
            {
              game_id: 1001,
              team_id: 10,
              player_id: 9001,
              start_probability: 0.72,
              projected_gsaa_per_60: 0.18,
              confirmed_status: true,
              updated_at: "2026-02-07T12:00:00Z",
            },
          ],
          error: null,
        }));
      }
      if (table === "yahoo_nhl_player_map_read") {
        return createQueryBuilder(() => ({
          data: [
            { nhl_player_id: "8478402", yahoo_player_id: "5001" },
            { nhl_player_id: "9001", yahoo_player_id: "5002" },
          ],
          error: null,
        }));
      }
      if (table === "yahoo_players") {
        return createQueryBuilder(() => ({
          data: [
            {
              player_id: "5001",
              player_key: "449.p.5001",
              player_name: "Nick Suzuki",
              full_name: "Nick Suzuki",
              eligible_positions: ["C"],
              percent_ownership: 78,
              last_updated: "2026-02-07T12:00:00Z",
              ownership_timeline: [],
            },
            {
              player_id: "5002",
              player_key: "449.p.5002",
              player_name: "Goalie A",
              full_name: "Goalie A",
              eligible_positions: ["G"],
              percent_ownership: 41,
              last_updated: "2026-02-07T12:00:00Z",
              ownership_timeline: [],
            },
          ],
          error: null,
        }));
      }
      if (table === "yahoo_player_ownership_history") {
        return createQueryBuilder(() => ({ data: [], error: null }));
      }
      if (table === "player_forecast_source_observations") return snapshotBuilder();
      if (table === "team_ctpi_daily") {
        return createQueryBuilder(() => ({
          data: [
            {
              date: "2026-02-01",
              team: "MTL",
              ctpi_0_to_100: 55,
              ...trustedTeamFormColumns,
            },
            {
              date: "2026-02-01",
              team: "TOR",
              ctpi_0_to_100: 61,
              ...trustedTeamFormColumns,
            },
          ],
          error: null,
        }));
      }
      return createQueryBuilder(() => ({ data: [], error: null }));
    });
  });

  it("adapts the shared daily expectation reader without legacy reads, invented participation or run lineage", async () => {
    useNativeSource();
    const fixture = dailyExpectationFixture(), original = JSON.stringify(fixture.response);
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(loadGameExpectationsMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), fixture.scope, fixture.now, { source: nativeSource() });
    expect(fromMock).not.toHaveBeenCalled(); expect(rpcMock).not.toHaveBeenCalled();
    expect(res.body.gameRevisions).toEqual([]); expect(res.body.projectionRunId).toBeNull();
    expect(res.body.gameExpectations).toMatchObject({ readAsOf: fixture.now.toISOString(), basis: "per_appearance" });
    expect(res.body.games[0]).toMatchObject({ id: 1001, homeAbbrev: "TOR", awayAbbrev: "MTL" });
    const first = res.body.players[0];
    expect(first).toMatchObject({ player_id: 77, game_id: 1001, proj_pp_points: 0, proj_fantasy_points: 9.65,
      position_ranks: {}, boardScore: { comparisonAllowed: false, sortValue: null },
      forecast: { expected: null, participationProbability: null, probabilityStatus: "missing",
        conditioning: "conditional_playing", conditional: { GOALS: 1, PP_POINTS: 0 } },
      gameExpectation: { playerId: "7", scheduleRevision: "schedule-original", rosterRevision: "roster-7" } });
    expect(first.gameExpectation.targets.SHOTS_ON_GOAL).toEqual(fixture.response.players[0].games[0].targets.SHOTS_ON_GOAL);
    expect(first.forecast.conditional.SHOTS_ON_GOAL).toBe(fixture.response.players[0].games[0].targets.SHOTS_ON_GOAL.conditional);
    expect(JSON.stringify(fixture.response)).toBe(original);
  });

  it.each([["2026-02-08T04:59:59.999Z", "2026-02-07"], ["2026-02-08T05:00:00.000Z", "2026-02-08"]])(
    "defaults the native slate to the Eastern date at %s", async (now, expected) => {
      useNativeSource();
      vi.setSystemTime(new Date(now));
      const fixture = dailyExpectationFixture();
      loadGameExpectationsMock.mockResolvedValue({ ...fixture.response, players: [] });
      vi.resetModules();
      const handler = (await import("../../../../pages/api/v1/start-chart")).default;
      const res = createMockRes();
      await handler({ method: "GET", query: { forecast_source: "game_expectations" } } as any, res);
      expect(res.statusCode).toBe(200);
      expect(loadGameExpectationsMock.mock.calls.at(-1)?.[1]).toMatchObject({ startDate: expected, endDate: expected,
        timeZone: "America/New_York", mode: "calendar", games: 1 });
    });

  it("distinguishes a no-game date from scheduled games whose team cannot be identified", async () => {
    useNativeSource();
    const fixture = dailyExpectationFixture();
    const read = async (response: unknown) => {
      loadGameExpectationsMock.mockResolvedValue(response);
      vi.resetModules(); // fresh module: the route keeps a per-date response cache
      const handler = (await import("../../../../pages/api/v1/start-chart")).default;
      const res = createMockRes();
      await handler({ method: "GET", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" } } as any, res);
      expect(res.statusCode).toBe(200);
      return res.body;
    };
    const empty = await read({ ...fixture.response, players: fixture.response.players.map(player => ({ ...player, games: [] })) });
    expect(empty.serving).toMatchObject({ mode: "no_games", reason: "no_upcoming_games_on_selected_date" });
    expect(empty.games).toEqual([]); expect(empty.players).toEqual([]);
    const unmapped = structuredClone(fixture.response);
    for (const player of unmapped.players) for (const game of player.games) { game.opponent = "XXX"; game.homeTeam = "XXX"; }
    const unknownTeam = await read(unmapped);
    expect(unknownTeam.serving.mode).toBe("partial");
    expect(unknownTeam.serving.reason).toBe("unmapped_slate_teams");
    expect(unknownTeam.serving.message).toContain("1 scheduled game(s) are omitted");
    expect(unknownTeam.sourceStatus.degradedReasons).toContain("unmapped_slate_team");
    expect(unknownTeam.players).toEqual([]);
  });

  it("parity receipt: one pinned fixture gives the same per-game target values in FORGE, RSO, the Start Chart API and its UI parse", async () => {
    useNativeSource();
    // Evidence class: retained-fixture replay with mocked transport; not current public forecasts.
    const fixture = dailyExpectationFixture();
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" } } as any, res);
    expect(res.statusCode).toBe(200);
    const wire = JSON.parse(JSON.stringify(res.body));
    const ui = normalizeStartChartResponse(wire);
    const forge = decodeGameExpectationView(JSON.parse(JSON.stringify(buildGameExpectationView(fixture.response))));
    const rsoData = decodePlanningDataTransport(JSON.parse(JSON.stringify(encodePlanningDataTransport(fixture.data))));
    expect(rsoData).toEqual(fixture.data);
    const rso = buildGameExpectations(rsoData, fixture.scope, fixture.now);
    const fields = ["expected", "conditional", "basis", "unit", "allowedUses", "sourceIds", "participationRevisionId",
      "cutoffAt", "issuedAt", "expiresAt", "reasons"] as const;
    const pick = (target: any) => target ? Object.fromEntries(fields.map(key => [key, target[key] ?? null])) : undefined;
    // Count expected keys independently of any consumer: player × game on the slate date × board target.
    const expectedKeys = fixture.response.players.flatMap(player => player.games.filter(game => game.date === fixture.scope.startDate)
      .flatMap(game => BOARD_CATEGORIES.filter(key => key in game.targets).map(key => ({ player, game, key }))));
    const mismatches: string[] = [];
    for (const { player, game, key } of expectedKeys) {
      const id = `${player.playerId}:${game.gameId}:${key}`, source = pick(game.targets[key]);
      const at = (response: typeof fixture.response) => pick(response.players.find(row => row.playerId === player.playerId)
        ?.games.find(row => row.gameId === game.gameId)?.targets[key]);
      const board = (body: any) => pick(body.players.find((row: any) => row.gameExpectation?.playerId === player.playerId
        && String(row.game_id) === game.gameId)?.gameExpectation.targets[key]);
      for (const [consumer, value] of Object.entries({ forge: at(forge as any), rso: at(rso), api: board(wire), ui: board(ui) })) {
        if (JSON.stringify(value) !== JSON.stringify(source)) mismatches.push(`${consumer}:${id}`);
      }
    }
    expect(expectedKeys).toHaveLength(2 * 1 * 8);
    expect(mismatches).toEqual([]);
    const nullHeads = expectedKeys.filter(({ game, key }) => game.targets[key].expected === null && game.targets[key].conditional === null);
    expect(nullHeads.map(({ key }) => key).sort()).toEqual(["PENALTY_MINUTES", "PENALTY_MINUTES", "TIME_ON_ICE_PER_GAME", "TIME_ON_ICE_PER_GAME"]);
    expect(nullHeads.every(({ game, key }) => game.targets[key].reasons.length > 0)).toBe(true);
    if (process.env.START_CHART_PARITY_RECEIPT) {
      const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
      (await import("node:fs")).writeFileSync(process.env.START_CHART_PARITY_RECEIPT, JSON.stringify({
        version: "start-chart-parity-receipt-v1", evidenceClass: "retained-fixture replay, mocked transport (no network, no database)",
        fixture: "dailyExpectationFixture() in __tests__/pages/api/v1/start-chart.test.ts", scope: fixture.scope, readAt: fixture.now.toISOString(),
        manifest: { manifestId: fixture.response.manifestId, baselineChecksum: fixture.response.baselineChecksum },
        expectedKeys: expectedKeys.length, consumers: ["forge-view-decode", "rso-transport-roundtrip+resolver", "start-chart-api-body", "start-chart-ui-parse"],
        mismatches, nullHeads: nullHeads.map(({ player, game, key }) => ({ playerId: player.playerId, gameId: game.gameId, key,
          reasons: game.targets[key].reasons })),
        sha256: { gameExpectations: sha(fixture.response), apiBody: sha(wire), uiParse: sha(ui) } }, null, 1) + "\n");
    }
  });

  it("returns a typed uncached 503 rather than an oversized board", async () => {
    useNativeSource();
    const fixture = dailyExpectationFixture();
    vi.resetModules();
    const route = await import("../../../../pages/api/v1/start-chart");
    fixture.response.players[0].name = "x".repeat(route.START_CHART_RESPONSE_MAX_BYTES);
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    const res = createMockRes();
    await route.default({ method: "GET", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" } } as any, res);
    expect(res.statusCode).toBe(503);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.body).toEqual({ error: { code: "start_chart_too_large", message: expect.any(String) } });
  });

  it("keeps missing heads unavailable while custom league scoring uses supported conditional categories", async () => {
    useNativeSource();
    const fixture = dailyExpectationFixture();
    fixture.response.players[0].games[0].targets.PP_POINTS.conditional = null;
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const query = { date: fixture.scope.startDate, forecast_source: "game_expectations" };
    const before = createMockRes();
    await handler({ method: "GET", query } as any, before);
    expect(before.body.players[0].boardScore).toMatchObject({ points: null, missingCategories: ["PP_POINTS"] });
    const res = createMockRes();
    await handler({ method: "POST", query, body: { profile: { skater: { BLOCKED_SHOTS: 0.5 }, goalie: {} } } } as any, res);
    expect(res.statusCode).toBe(200); expect(res.headers["Cache-Control"]).toBe("private, no-store");
    expect(res.body.players.map((row: any) => row.boardScore.points)).toEqual([2.5, 5]);
    expect(res.body.players[0].forecast.expected).toBeNull();
    expect(res.body.players.every((player: any) => player.boardScore.sortValue == null && Object.keys(player.position_ranks).length === 0)).toBe(true);
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(1);
  });

  it("consumer: exact-game conditional SOG stays unranked and never enters another dated API cache", async () => {
    useNativeSource();
    // Synthetic approved DTO inputs only; this does not release or authenticate a real SOG packet.
    const fixture = dailyExpectationFixture(), game = fixture.data.games[0];
    fixture.data.players = fixture.data.players.slice(0, 1);
    const support = "SOG support: 2 positive-minute appearances; dates 2026-02-01, 2026-02-04.";
    const originalClock = "Original conditional forecast generated: 2026-02-07T15:30:00Z; original input cutoff: 2026-02-07T15:00:00Z.";
    fixture.data.baselineSources = [{ ...fixture.data.baselineSources!.find(source => source.targetKey === "SHOTS_ON_GOAL")!,
      sourceId: "synthetic-exact-game-sog", policyVersion: "current-season-sog-appearance-mean-v1", mean: 2.5,
      gameId: Number(game.id), scheduledAt: game.startsAt!, scheduleRevision: game.scheduleRevision!,
      allowedUses: { assignment: false, totals: false, comparison: false, conditionalTieBreak: true },
      limitations: [support, originalClock, "Calibration unavailable. This source covers only the bound game."] }];
    fixture.data.games.push({ ...game, id: "1002", date: "2026-02-08", startsAt: "2026-02-08T23:00:00Z", scheduleRevision: "schedule-next" });
    const before = JSON.stringify(fixture.data);
    loadGameExpectationsMock.mockImplementation(async (_db, scope, now) => buildGameExpectations(fixture.data, scope, now));
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const first = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07", forecast_source: "game_expectations" } } as any, first);
    expect(first.statusCode).toBe(200); expect(first.body.players).toHaveLength(1);
    expect(first.body.players[0]).toMatchObject({ game_id: 1001, proj_shots: 2.5, proj_fantasy_points: null,
      forecast: { conditioning: "conditional_playing", expected: null, participationProbability: null },
      boardScore: { points: null, sortValue: null, comparisonAllowed: false }, position_ranks: {} });
    const target = first.body.players[0].gameExpectation.targets.SHOTS_ON_GOAL;
    expect(target).toMatchObject({ expected: null, conditional: 2.5, basis: "per_appearance",
      methodVersions: ["current-season-sog-appearance-mean-v1"], participation: null,
      allowedUses: { assignment: false, totals: false, comparison: false, conditionalTieBreak: true } });
    expect(target.limitations).toEqual(expect.arrayContaining([support, originalClock]));
    expect(target.sources[0]).toMatchObject({ issuedAt: "2026-02-07T16:00:00Z", cutoffAt: "2026-02-07T15:00:00Z" });
    expect(target).not.toHaveProperty("sampleSize");
    const category = createMockRes();
    await handler({ method: "POST", query: { date: "2026-02-07", forecast_source: "game_expectations" },
      body: { mode: "categories", category: "SHOTS_ON_GOAL" } } as any, category);
    expect(category.body.players[0].boardScore).toMatchObject({ categoryValue: 2.5, sortValue: null, comparisonAllowed: false });
    expect(category.body.players[0].position_ranks).toEqual({});
    const next = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-08", forecast_source: "game_expectations" } } as any, next);
    expect(next.statusCode).toBe(200); expect(next.body.games.map((row: any) => row.id)).toEqual([1002]);
    expect(next.body.players).toEqual([]); expect(JSON.stringify(next.body)).not.toContain("synthetic-exact-game-sog");
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(2);
    expect(loadGameExpectationsMock.mock.calls.map(call => call[1].startDate)).toEqual(["2026-02-07", "2026-02-08"]);
    expect(JSON.stringify(fixture.data)).toBe(before);
  });

  it("honors comparison permission and never mixes expected and conditional values within a board", async () => {
    useNativeSource();
    const fixture = dailyExpectationFixture();
    const targets = fixture.response.players[0].games[0].targets;
    targets.GOALS.expected = 0; targets.GOALS.allowedUses.comparison = true; targets.GOALS.allowedUses.totals = true;
    targets.ASSISTS.expected = 99; targets.ASSISTS.allowedUses.comparison = false; targets.ASSISTS.allowedUses.totals = true;
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "POST", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" },
      body: { mode: "categories", category: "GOALS" } } as any, res);
    expect(res.body.gameExpectations.basis).toBe("expected");
    expect(res.body.players[0].boardScore).toMatchObject({ categoryValue: 0, sortValue: 0 });
    expect(res.body.players[0].forecast.expected.ASSISTS).toBeNull();
    expect(res.body.players[0].forecast.conditional).toBeNull();
    expect(res.body.players[1].boardScore.categoryValue).toBeNull();
    expect(res.body.players[1].forecast.conditional).toBeNull();
  });

  it("caps daily expectation caching at the original source expiry", async () => {
    useNativeSource();
    const fixture = dailyExpectationFixture();
    for (const player of fixture.response.players) for (const target of Object.values(player.games[0].targets)) {
      if (target.conditional != null) target.expiresAt = "2026-02-07T17:00:02Z";
    }
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const req = { method: "GET", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" } } as any;
    const res = createMockRes(); await handler(req, res);
    expect(res.headers["Cache-Control"]).toBe("s-maxage=2, stale-while-revalidate=0");
    vi.setSystemTime(new Date("2026-02-07T17:00:02Z"));
    loadGameExpectationsMock.mockResolvedValue({ ...fixture.response, players: [] });
    const after = createMockRes(); await handler(req, after);
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(2);
    expect(after.body.players).toEqual([]);
  });

  it("preserves scheduled games while omitting players with no permitted values or participation", async () => {
    useNativeSource();
    const fixture = dailyExpectationFixture();
    for (const player of fixture.response.players) for (const target of Object.values(player.games[0].targets)) {
      target.expected = null; target.conditional = null;
    }
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" } } as any, res);
    expect(res.statusCode).toBe(200); expect(res.body.games).toHaveLength(1);
    expect(res.body.players).toEqual([]); expect(res.body.sourceStatus.projection.state).toBe("missing");
  });

  it.each([false, true])("requires matching start-participation comparison permission=%s rather than another category's permission", async approved => {
    useNativeSource();
    const fixture = goalieExpectationFixture(approved);
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "POST", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" },
      body: { goalieSort: "start_probability" } } as any, res);
    expect(res.statusCode).toBe(200); const row = res.body.players[0];
    expect(row.start_probability).toBe(0.75);
    expect(row.forecast.probabilityStatus).toBe("missing");
    expect(row.boardScore).toMatchObject({ comparisonAllowed: approved, sortValue: approved ? 0.75 : null });
    expect(row.position_ranks).toEqual(approved ? { G: 1 } : {});
  });

  it("caps probability-only rows at their original participation expiry even when no head permits comparison", async () => {
    useNativeSource();
    const fixture = goalieExpectationFixture(); delete fixture.response.players[0].games[0].targets.WINS_GOALIE;
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const req = { method: "GET", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" } } as any;
    const res = createMockRes(); await handler(req, res);
    expect(res.headers["Cache-Control"]).toBe("s-maxage=2, stale-while-revalidate=0");
    expect(res.body.players[0].start_probability).toBe(0.75);
    vi.setSystemTime(new Date("2026-02-07T17:00:02Z"));
    loadGameExpectationsMock.mockResolvedValue({ ...fixture.response, players: [] });
    const after = createMockRes(); await handler(req, after);
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(2); expect(after.body.players).toEqual([]);
  });

  it.each(["1002", "", "invalid", "1001,1001"])("withholds revisions outside or invalid serving canary %s without legacy fallback", async (canary) => {
    const fixture = consumerGameRevisionFixture();
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_CANARY_GAME_IDS", canary);
    rpcMock.mockImplementation(async (name: string) => name === "read_forge_game_revisions"
      ? { data: [fixture.revision], error: null } : { data: null, error: null });
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: fixture.date } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.contractVersion).toBe(2);
    expect(res.body.games).toHaveLength(1);
    expect(res.body.players).toEqual([]);
    expect(res.body.gameRevisions).toEqual([]);
    expect(res.body.coverage.projectionRows).toBe(0);
    expect(res.body.serving.reason).toBe("scheduled_games_missing_projections");
  });

  it.each([`local:${"a".repeat(64)}`, "local:unreviewed", null])(
    "withholds a returned private succeeded raw run with version %s", async (gitSha) => {
      vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "false");
      const prior = fromMock.getMockImplementation()!;
      fromMock.mockImplementation((table: string) => table === "forge_runs" ? createQueryBuilder(() => ({
        // Deliberately ignore query filters to exercise the returned-row guard.
        data: [{ run_id: "private-success", as_of_date: "2026-02-07", git_sha: gitSha,
          created_at: "2026-02-07T13:00:00Z", metrics: null, forge_player_projections: [defaultProjection] }], error: null,
      })) : prior(table));
      vi.resetModules();
      const handler = (await import("../../../../pages/api/v1/start-chart")).default;
      const res = createMockRes();
      await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
      expect(res.statusCode).toBe(200);
      expect(res.body.contractVersion).toBe(1);
      expect(res.body.publishedForecastsEnabled).toBe(false);
      expect(res.body.projectionRunId).toBeNull();
      expect(res.body.players.filter((row: any) => !row.positions.includes("G"))).toEqual([]);
      expect(JSON.stringify(res.body)).not.toContain("private-success");
    },
  );

  it.each([null, `local:${"b".repeat(64)}`])(
    "selects the latest normal raw run before a newer private run with version %s can hide it", async (privateSha) => {
      vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "false");
      const { createClient } = await import("@supabase/supabase-js");
      const requests: URL[] = [];
      const client = createClient("http://localhost:59999", "synthetic-key", { global: {
        fetch: async (input) => {
          const url = new URL(String(input)); requests.push(url);
          expect(url.searchParams.get("or")).toBe(`(${runHorizonFilter(1)})`);
          expect(url.searchParams.getAll("git_sha")).toEqual(["not.is.null", "not.like.local:*"]);
          expect(url.searchParams.get("status")).toBe("eq.succeeded");
          const rows = [
            { run_id: "private-success", git_sha: privateSha },
            { run_id: "normal-success", git_sha: "a".repeat(40) },
          ].filter((row) => row.git_sha !== null && !row.git_sha.startsWith("local:"));
          // First the candidate ids, then the proven run with its rows.
          if (url.searchParams.get("select") === "run_id") {
            expect(url.searchParams.get("limit")).toBe("20");
            return Response.json(rows.map(({ run_id }) => ({ run_id })));
          }
          expect(url.searchParams.get("limit")).toBe("1");
          const selected = rows.find((row) => `eq.${row.run_id}` === url.searchParams.get("run_id"))!;
          return Response.json({ ...selected, as_of_date: "2026-02-07",
            created_at: "2026-02-07T12:00:00Z", metrics: { input_provenance: {
              external_fantasy_input_contract: FORGE_EXTERNAL_FANTASY_INPUT_CONTRACT } }, forge_player_projections: [defaultProjection] });
        },
      } });
      const prior = fromMock.getMockImplementation()!;
      fromMock.mockImplementation((table: string) => table === "forge_runs" ? client.from(table) : prior(table));
      vi.resetModules();
      const handler = (await import("../../../../pages/api/v1/start-chart")).default;
      const res = createMockRes();
      await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
      expect(requests).toHaveLength(2);
      expect(res.statusCode).toBe(200);
      expect(res.body.projectionRunId).toBe("normal-success");
      expect(res.body.players.find((row: any) => row.player_id === defaultProjection.player_id).proj_fantasy_points).toBeGreaterThan(0);
      expect(JSON.stringify(res.body)).not.toContain("private-success");
    },
  );

  it("selects the latest h1 run when the daily h5 run is newer for the date", async () => {
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "false");
    const { createClient } = await import("@supabase/supabase-js");
    const requests: URL[] = [];
    const client = createClient("http://localhost:59999", "synthetic-key", { global: {
      fetch: async (input) => {
        const url = new URL(String(input)); requests.push(url);
        // Newest first; the horizon filter is what keeps the h5 run out.
        const runs = [
          { run_id: "h5-run", created_at: "2026-02-07T15:12:00Z", horizon_games: 5 },
          { run_id: "h1-run", created_at: "2026-02-07T14:15:00Z", horizon_games: 1 },
        ].filter((run) => url.searchParams.get("or") !== `(${runHorizonFilter(1)})` || run.horizon_games === 1);
        if (url.searchParams.get("select") === "run_id") return Response.json(runs.map(({ run_id }) => ({ run_id })));
        const run = runs.find((row) => `eq.${row.run_id}` === url.searchParams.get("run_id"))!;
        return Response.json({ run_id: run.run_id, as_of_date: "2026-02-07", git_sha: "a".repeat(40),
          created_at: run.created_at, metrics: { horizon_games: run.horizon_games, input_provenance: {
            external_fantasy_input_contract: FORGE_EXTERNAL_FANTASY_INPUT_CONTRACT } },
          forge_player_projections: run.horizon_games === 1 ? [defaultProjection] : [] });
      },
    } });
    const prior = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => table === "forge_runs" ? client.from(table) : prior(table));
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
    expect(requests).toHaveLength(2);
    expect(res.statusCode).toBe(200);
    expect(res.body.projectionRunId).toBe("h1-run");
    expect(res.body.players.find((row: any) => row.player_id === defaultProjection.player_id).proj_fantasy_points).toBeGreaterThan(0);
  });

  it("serves each game from its newest proven run: a later single-game rerun only for its own game (H3)", async () => {
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "false");
    const { createClient } = await import("@supabase/supabase-js");
    const requests: URL[] = [];
    const line = (runId: string, gameId: number, playerId: number, goals: number) =>
      ({ ...defaultProjection, run_id: runId, game_id: gameId, player_id: playerId, proj_goals_es: goals });
    const runs = [
      { run_id: "rerun", created_at: "2026-02-07T15:00:00Z", metrics: { execution_scope: { mode: "selected_games", requested_game_ids: [1001] },
        resume: { scope_key: "h1:1001" } }, forge_player_projections: [line("rerun", 1001, 8478402, 0.9)] },
      { run_id: "slate", created_at: "2026-02-07T12:00:00Z", metrics: { execution_scope: { mode: "full_slate", requested_game_ids: [] },
        resume: { scope_key: "h1:full" } }, forge_player_projections: [line("slate", 1001, 8478402, 0.1),
        line("slate", 1001, 8478499, 0.3), line("slate", 1002, 8478411, 0.5)] },
    ];
    const client = createClient("http://localhost:59999", "synthetic-key", { global: {
      fetch: async (input) => {
        const url = new URL(String(input)); requests.push(url);
        if (url.searchParams.get("select") === "run_id") return Response.json(runs.map(({ run_id }) => ({ run_id })));
        const run = runs.find((row) => `eq.${row.run_id}` === url.searchParams.get("run_id"))!;
        return Response.json({ ...run, as_of_date: "2026-02-07", updated_at: run.created_at, git_sha: "a".repeat(40),
          metrics: { ...run.metrics, input_provenance: { external_fantasy_input_contract: FORGE_EXTERNAL_FANTASY_INPUT_CONTRACT } } });
      },
    } });
    const prior = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => table === "forge_runs" ? client.from(table)
      : table === "games" ? createQueryBuilder(() => ({ data: [{ id: 1001, date: "2026-02-07", homeTeamId: 10, awayTeamId: 8 },
        { id: 1002, date: "2026-02-07", homeTeamId: 8, awayTeamId: 10 }], error: null }))
        : prior(table));
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
    expect(res.statusCode).toBe(200);
    // The candidates, the newest proven run (the rerun), then the slate run beneath it.
    expect(requests).toHaveLength(3);
    expect(res.body.projectionRunId).toBe("slate");
    const ids = res.body.players.filter((row: any) => !row.positions?.includes("G")).map((row: any) => row.player_id);
    // Both games are served; game 1001 only from the rerun, so the player it dropped is not kept from the slate run.
    expect(ids).toEqual(expect.arrayContaining([8478402, 8478411]));
    expect(ids).not.toContain(8478499);
    const rerunLine = res.body.players.find((row: any) => row.player_id === 8478402);
    expect(rerunLine.proj_goals).toBeCloseTo(0.9 + defaultProjection.proj_goals_pp, 6);
    expect(JSON.stringify(res.body)).toContain(JSON.stringify({ runId: "rerun", basis: "captured_snapshot", releaseSha: null,
      closureSha256: null, gameIds: [1001] }));
  });

  it("keeps the serving-off FORGE run reader independent of the revision canary", async () => {
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "false");
    vi.stubEnv("STARTER_BOARD_CANARY_GAME_IDS", "invalid");
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.contractVersion).toBe(1);
    expect(res.body.players.some((row: any) => row.player_id === defaultProjection.player_id)).toBe(true);
    expect(rpcMock.mock.calls.some(([name]) => name === "read_forge_game_revisions")).toBe(false);
  });

  function sharedAdmissionInputs(fixture: ReturnType<typeof consumerGameRevisionFixture>, newsFailure = false) {
    const previous = fromMock.getMockImplementation()!;
    const tables: Record<string, any[]> = {
      roster_optimizer_team_games: fixture.scheduleRows,
      fhfh_player_identities: fixture.players.map(row => ({
        id: Number(row.id), nhl_player_id: row.nhlId, canonical_name: row.name,
        canonical_position: row.playerClass === "goalie" ? "G" : "C",
      })),
      rosters: fixture.issued.roster.map(row => ({ playerId: row.nhlId, teamId: row.teamId,
        seasonId: row.seasonId, created_at: row.membershipCreatedAt[0] })),
      teams: [{ id: 8, abbreviation: "MTL" }, { id: 10, abbreviation: "TOR" }],
      forge_board_news_events: [],
    };
    fromMock.mockImplementation((table: string) => {
      if (table === "games") return createQueryBuilder(() => ({ data: [fixture.game], error: null }));
      if (table in tables) return createQueryBuilder(() => ({
        data: tables[table], count: tables[table].length,
        error: table === "forge_board_news_events" && newsFailure ? { message: "private-news-failure" } : null,
      }));
      return previous(table);
    });
    return tables;
  }

  it.each(["missing receipt", "malformed receipt", "missing context", "duplicate context", "expired",
    "future cutoff", "changed roster", "changed schedule", "missing participation"])(
    "matches RSO admission for %s without falling back to legacy rows", async (problem) => {
      const fixture = consumerGameRevisionFixture();
      const row = fixture.revision, provenance = row.payload.inputProvenance!;
      if (problem === "missing receipt") delete provenance.capturedReads;
      if (problem === "malformed receipt") provenance.capturedReads!.hash = "invalid";
      if (problem === "missing context") provenance.issuedContexts = [];
      if (problem === "duplicate context") provenance.issuedContexts!.push(fixture.issued);
      if (problem === "expired") {
        row.published_at = "2026-02-05T12:00:00Z";
        row.payload.inputCutoff = "2026-02-05T11:59:00Z";
      }
      if (problem === "future cutoff") row.payload.inputCutoff = "2026-02-07T18:00:00Z";
      if (problem === "changed roster") fixture.players[0].rosterRevision = "changed";
      if (problem === "changed schedule") fixture.scheduleRows[0].schedule_status = "PPD";
      if (problem === "missing participation") delete row.payload.players[0].uncertainty.model.skater_selection.participation;
      const tables = sharedAdmissionInputs(fixture);
      if (problem === "changed roster") tables.rosters[0].created_at = "2026-02-07T14:00:00Z";
      expect(publicPlanningForecasts([row], fixture.players, normalizePlanningGames(fixture.scheduleRows),
        fixture.now, {}, [], fixture.seasonId)).toEqual([]);
      vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "true");
      rpcMock.mockImplementation(async (name: string) => name === "read_forge_game_revisions"
        ? { data: [row], error: null } : { data: null, error: null });
      vi.resetModules();
      const handler = (await import("../../../../pages/api/v1/start-chart")).default;
      const res = createMockRes();
      await handler({ method: "GET", query: { date: fixture.date } } as any, res);
      expect(res.statusCode).toBe(200);
      expect(res.body.players).toEqual([]);
      expect(res.body.gameRevisions).toEqual([]);
      expect(res.body.sourceStatus.projection.state).toBe("missing");
      const reason = problem === "expired" ? "stale_source" : problem === "future cutoff" ? "invalid_cutoff"
        : problem === "missing participation" ? "missing_participation" : "identity_conflict";
      expect(res.body.forecastAdmission.exclusionCounts[reason]).toBeGreaterThan(0);
    });

  it("withholds revision forecasts when accepted-news freshness cannot be read", async () => {
    const fixture = consumerGameRevisionFixture();
    sharedAdmissionInputs(fixture, true);
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "true");
    rpcMock.mockImplementation(async (name: string) => name === "read_forge_game_revisions"
      ? { data: [fixture.revision], error: null } : { data: null, error: null });
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: fixture.date } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.players).toEqual([]);
    expect(JSON.stringify(res.body)).not.toContain("private-news-failure");
    expect(res.body.forecastAdmission.exclusionCounts.incomplete_refresh).toBe(1);
  });

  it.each([undefined, "external_inputs_allowed"])("withholds selected revisions with exclusion contract %s", async contract => {
    const fixture = consumerGameRevisionFixture();
    fixture.revision.payload.inputProvenance!.external_fantasy_input_contract = contract;
    sharedAdmissionInputs(fixture);
    const original = JSON.stringify(fixture.revision);
    expect(publicPlanningForecasts([fixture.revision], fixture.players, normalizePlanningGames(fixture.scheduleRows),
      fixture.now, {}, [], fixture.seasonId)).toEqual([]);
    const body = await serveAdmissionFixture(fixture);
    expect(body.players).toEqual([]);
    expect(body.gameRevisions).toEqual([]);
    expect(body.forecastAdmission.exclusionCounts.use_not_approved).toBe(1);
    expect(JSON.stringify(fixture.revision)).toBe(original);
  });

  it("never scores a scoring line with a withheld ES or PP head as complete", async () => {
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "false");
    const masked = { ...defaultProjection, player_id: 8478403, proj_goals_es: 0.2, proj_goals_pp: null, proj_assists_pp: null };
    const prior = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => table === "forge_runs" ? createQueryBuilder(() => ({
      data: [{ run_id: "masked-run", as_of_date: "2026-02-07", git_sha: "a".repeat(40),
        metrics: { input_provenance: buildForgeInputProvenance({ externalFantasyInputsExcluded: true }) },
        forge_player_projections: [defaultProjection, masked] }], error: null,
    })) : prior(table));
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
    expect(res.statusCode).toBe(200);
    const row = (id: number) => res.body.players.find((player: any) => player.player_id === id);
    expect(row(defaultProjection.player_id)).toMatchObject({ proj_goals: expect.closeTo(0.6, 6), proj_pp_points: expect.closeTo(0.3, 6) });
    expect(row(defaultProjection.player_id).proj_fantasy_points).toBeGreaterThan(0);
    // ES heads alone are not the goals or assists total: withheld PP heads make them unknown.
    expect(row(masked.player_id)).toMatchObject({ proj_goals: null, proj_assists: null, proj_pp_points: null,
      proj_fantasy_points: null, position_ranks: {} });
    expect(row(masked.player_id).proj_shots).toBeCloseTo(3.5, 6);
  });

  it("never scores a scoring line missing one PK head as complete (AF-05)", async () => {
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "false");
    const missingPk = { ...defaultProjection, player_id: 8478404, proj_goals_pk: null };
    const prior = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => table === "forge_runs" ? createQueryBuilder(() => ({
      data: [{ run_id: "missing-pk-run", as_of_date: "2026-02-07", git_sha: "a".repeat(40),
        metrics: { input_provenance: buildForgeInputProvenance({ externalFantasyInputsExcluded: true }) },
        forge_player_projections: [defaultProjection, missingPk] }], error: null,
    })) : prior(table));
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
    expect(res.statusCode).toBe(200);
    const row = res.body.players.find((player: any) => player.player_id === missingPk.player_id);
    // ES .4 + PP .2 is not the goals total once the row carries PK heads and the goals one is missing.
    expect(row).toMatchObject({ proj_goals: null, proj_fantasy_points: null, position_ranks: {} });
    expect(row.proj_assists).toBeCloseTo(0.6, 6);
    expect(row.proj_shots).toBeCloseTo(3.5, 6);
    expect(row.proj_pp_points).toBeCloseTo(0.3, 6);
  });

  describe("legacy run external-input exclusion proof", () => {
    // forge_runs rows newest first; a run_id filter, when the reader sends one, selects that run.
    const install = (runs: Array<Record<string, unknown>>) => {
      const prior = fromMock.getMockImplementation()!;
      fromMock.mockImplementation((table: string) => {
        if (table !== "forge_runs") return prior(table);
        let runId: unknown;
        const builder = createQueryBuilder(() => ({ data: runs.filter(run => runId === undefined || run.run_id === runId), error: null }));
        const eq = builder.eq;
        builder.eq = (column: string, value: unknown) => { if (column === "run_id") runId = value; return eq(column, value); };
        return builder;
      });
    };
    const run = (run_id: string, metrics: unknown = null) => ({ run_id, as_of_date: "2026-02-07", git_sha: "a".repeat(40), metrics,
      forge_player_projections: [{ ...defaultProjection, run_id }] });
    const read = async () => {
      vi.resetModules();
      const handler = (await import("../../../../pages/api/v1/start-chart")).default;
      const res = createMockRes();
      await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
      expect(res.statusCode).toBe(200);
      return { body: res.body, skater: res.body.players.find((row: any) => row.player_id === defaultProjection.player_id) };
    };
    beforeEach(() => vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "false"));

    it("excludes an unproven legacy run: nothing is scored, and the projection is unavailable, provenance unproven", async () => {
      unprovenRunIds = new Set(["external-run"]);
      install([run("external-run")]);
      const { body, skater } = await read();
      expect(skater).toBeUndefined();
      expect(body.players.every((row: any) => row.positions.includes("G"))).toBe(true);
      expect(body.projectionRunId).toBeNull();
      expect(body.projectionRun).toBeNull();
      expect(body.sourceStatus.projection).toMatchObject({ state: "missing",
        message: "Unavailable: provenance unproven. No FORGE run for this slate can prove it excluded third-party fantasy projections, so none are scored." });
      expect(body.sourceStatus.degradedReasons).toContain("unproven_external_input_provenance");
    });

    it.each([
      ["a median of 0", { p10: 0, p50: 0, p90: 2 }, { projection_low: 0, projection_typical: 0, projection_high: 2 }],
      ["an uneven range", { p10: 0, p50: 1, p90: 4 }, { projection_low: 0, projection_typical: 1, projection_high: 4 }],
      ["no stored median", { p10: 0, p90: 4 }, { projection_low: 0, projection_typical: null, projection_high: 4 }],
    ])("serves the range and typical value from one stored points distribution: %s", async (_, pts, expected) => {
      const clean = run("clean-run", { input_provenance: buildForgeInputProvenance() });
      clean.forge_player_projections[0] = { ...clean.forge_player_projections[0], uncertainty: { pts } } as any;
      install([clean]);
      const { skater } = await read();
      expect(skater.context).toMatchObject(expected);
    });

    it("serves a clean run proven by its snapshot as verified, although run-start metrics carry no claim", async () => {
      install([run("clean-run", { input_provenance: buildForgeInputProvenance() })]);
      const { body, skater } = await read();
      expect(body.projectionRunId).toBe("clean-run");
      expect(skater.proj_fantasy_points).toBeGreaterThan(0);
      expect(skater.context.flags).not.toContain("unverified_projection_provenance");
      expect(body.sourceStatus.projection.state).toBe("ready");
      expect(body.projectionRun).toMatchObject({ runId: "clean-run", provenanceEligible: true,
        proof: { runId: "clean-run", basis: "captured_snapshot", releaseSha: null, closureSha256: null } });
    });

    it("passes over newer unproven runs of the slate for its latest proven run", async () => {
      unprovenRunIds = new Set(["uncaptured-run", "legacy-run"]);
      install([run("uncaptured-run"), run("legacy-run"), run("clean-run")]);
      const { body, skater } = await read();
      expect(body.projectionRunId).toBe("clean-run");
      expect(skater.row_key).toContain("clean-run");
    });

    it("fails closed when the proof cannot be read", async () => {
      install([run("clean-run")]);
      const prior = fromMock.getMockImplementation()!;
      fromMock.mockImplementation((table: string) => table === "player_forecast_source_observations"
        ? createQueryBuilder(() => ({ data: null, error: { message: "denied" } })) : prior(table));
      const { body, skater } = await read();
      expect(skater).toBeUndefined();
      expect(body.sourceStatus.projection.state).toBe("error");
    });
  });

  it("C-3: forecast_source cannot force native while the server selects legacy", async () => {
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const forced = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07", forecast_source: "game_expectations" } } as any, forced);
    const reads = fromMock.mock.calls.length;
    const plain = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, plain);
    expect(forced.statusCode).toBe(200);
    expect(loadGameExpectationsMock).not.toHaveBeenCalled();
    expect(forced.body.forecastSource).toEqual({ kind: "legacy", headRevision: null, expiresAt: null, reason: "native_not_activated" });
    expect(forced.body.projectionRunId).toBe("run-123");
    expect(forced.body.players.length).toBeGreaterThan(0);
    expect(forced.body.players.every((row: any) => !row.context.flags.includes("native_unavailable_legacy_fallback"))).toBe(true);
    // One shared legacy entry: the parameter neither changes the board nor splits the cache.
    expect(plain.body).toEqual(forced.body);
    expect(fromMock.mock.calls.length).toBe(reads);
    expect(fromMock.mock.calls.map(([table]) => table)).not.toContain("native_forecast_catalog_heads");
  });

  it("legacy_flagged serves the legacy board with every row flagged and withholds an unproven run's skaters", async () => {
    selectSourceMock.mockResolvedValue({ kind: "legacy_flagged", reason: "native_catalog_head_unavailable_or_invalid", environment: {} });
    unprovenRunIds = new Set(["external-run"]);
    const prior = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => table === "forge_runs" ? createQueryBuilder(() => ({
      data: [{ run_id: "external-run", as_of_date: "2026-02-07", git_sha: "a".repeat(40), metrics: null,
        forge_player_projections: [defaultProjection] }], error: null,
    })) : prior(table));
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07", forecast_source: "game_expectations" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(loadGameExpectationsMock).not.toHaveBeenCalled();
    expect(res.body.forecastSource).toEqual({ kind: "legacy_flagged", headRevision: null, expiresAt: null,
      reason: "native_catalog_head_unavailable_or_invalid" });
    expect(res.body.projectionRunId).toBeNull();
    expect(res.body.players.length).toBeGreaterThan(0);
    expect(res.body.players.every((row: any) => row.context.flags.includes("native_unavailable_legacy_fallback"))).toBe(true);
    expect(res.body.players.find((row: any) => row.player_id === defaultProjection.player_id)).toBeUndefined();
    expect(res.body.sourceStatus.degradedReasons).toContain("unproven_external_input_provenance");
  });

  it("empty keeps the slate's games but serves no players, with the native reason", async () => {
    const fixture = dailyExpectationFixture();
    selectSourceMock.mockResolvedValue({ kind: "empty", reason: "native_catalog_expired", environment: {} });
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: fixture.scope.startDate } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(loadGameExpectationsMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), fixture.scope, fixture.now,
      { source: { kind: "empty", reason: "native_catalog_expired", environment: {} } });
    expect(fromMock).not.toHaveBeenCalled();
    expect(res.body.forecastSource).toEqual({ kind: "empty", headRevision: null, expiresAt: null, reason: "native_catalog_expired" });
    expect(res.body.players).toEqual([]);
    expect(res.body.games.map((game: any) => game.id)).toEqual([1001]);
    expect(res.body.serving).toMatchObject({ mode: "partial", reason: "native_catalog_expired" });
    expect(normalizeStartChartResponse(JSON.parse(JSON.stringify(res.body))).players).toEqual([]);
  });

  it("A-8: keys the response cache by source kind and head revision and never outlives the catalog expiry", async () => {
    const fixture = dailyExpectationFixture();
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const read = async () => { const res = createMockRes(); await handler({ method: "GET", query: { date: fixture.scope.startDate } } as any, res); return res; };
    useNativeSource({ headRevision: 1 });
    expect((await read()).body.players.length).toBeGreaterThan(0);
    await read();
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(1);
    useNativeSource({ headRevision: 2 });
    const advanced = await read();
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(2);
    expect(advanced.body.forecastSource.headRevision).toBe(2);
    selectSourceMock.mockResolvedValue({ kind: "empty", reason: "native_catalog_head_unavailable_or_invalid", environment: {} });
    expect((await read()).body.players).toEqual([]);
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(3);
    useNativeSource({ headRevision: 2 });
    expect((await read()).body.players.length).toBeGreaterThan(0);
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(3);
    // A catalog expiring before the 15 s TTL bounds both the instance entry and the CDN copy.
    useNativeSource({ headRevision: 3, expiresAt: "2026-02-07T17:00:03.000Z" });
    const expiring = await read();
    expect(expiring.headers["Cache-Control"]).toBe("s-maxage=3, stale-while-revalidate=0");
    vi.setSystemTime(new Date("2026-02-07T17:00:03.000Z"));
    await read();
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(5);
  });

  it("A-4: the page and every dashboard caller make the same request and parse the same board for one slate", async () => {
    const callers = ["pages/start-chart.tsx", "pages/FORGE.tsx", "components/forge-dashboard/SlateStripCard.tsx",
      "components/forge-dashboard/TeamPowerCard.tsx", "pages/forge/team/[teamId].tsx", "lib/dashboard/dataFetchers.ts",
      "lib/dashboard/commandCenterData.ts"];
    for (const file of callers) {
      const source = readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf8");
      expect(source, file).toContain("/api/v1/start-chart");
      expect(source, file).not.toContain("forecast_source");
    }
    const fixture = dailyExpectationFixture();
    useNativeSource();
    loadGameExpectationsMock.mockResolvedValue(fixture.response);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    // The page's URL and the dashboard's buildQuery URL carry the same single parameter.
    const page = createMockRes(), dashboard = createMockRes(), cachedPage = createMockRes();
    await handler({ method: "GET", query: { date: fixture.scope.startDate } } as any, page);
    await handler({ method: "GET", query: { date: fixture.scope.startDate } } as any, dashboard);
    await handler({ method: "GET", query: { date: fixture.scope.startDate, forecast_source: "game_expectations" } } as any, cachedPage);
    expect(loadGameExpectationsMock).toHaveBeenCalledTimes(1);
    expect(dashboard.body).toEqual(page.body); expect(cachedPage.body).toEqual(page.body);
    expect(page.body.forecastSource).toMatchObject({ kind: "native", headRevision: 1 });
    // Every consumer parses the wire body with normalizeStartChartResponse.
    const view = (body: unknown) => {
      const board = normalizeStartChartResponse(JSON.parse(JSON.stringify(body)));
      return { games: board.games.map(game => game.id), players: board.players.map(row => [row.game_id, row.player_id, row.proj_fantasy_points]) };
    };
    expect(view(page.body).players.length).toBeGreaterThan(0);
    expect(view(dashboard.body)).toEqual(view(page.body));
  });

  async function serveAdmissionFixture(fixture: ReturnType<typeof consumerGameRevisionFixture>) {
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "true");
    rpcMock.mockImplementation(async (name: string) => name === "read_forge_game_revisions"
      ? { data: [fixture.revision], error: null } : { data: null, error: null });
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: fixture.date } } as any, res);
    expect(res.statusCode).toBe(200);
    return res.body;
  }

  // Opt-in offline consumer replay. Packet authenticity/issuance must be reviewed
  // separately; passing this test cannot qualify synthetic or reconstructed data.
  // START_CHART_ACCEPTANCE_PACKET=<absolute JSON path>
  // START_CHART_ACCEPTANCE_SHA256=<reviewed SHA256 of those exact bytes>
  it.skipIf(!process.env.START_CHART_ACCEPTANCE_PACKET)("offline supplied packet: same Start Chart and RSO values, scope and lineage", async () => {
    const bytes = readFileSync(process.env.START_CHART_ACCEPTANCE_PACKET!);
    const digest = createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
    expect(process.env.START_CHART_ACCEPTANCE_SHA256).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).toBe(process.env.START_CHART_ACCEPTANCE_SHA256);
    const packet = JSON.parse(bytes.toString("utf8")) as {
      version: "start-chart-offline-consumer-v1";
      revision: ForgeGameRevision;
      tables: Record<string, Record<string, any>[]>;
      snapshot: PlanningSnapshot;
      intent: PlanIntent;
      expected: {
        players: Array<{ playerId: string; stats: Record<string, number | null>; points: number; rank: number }>;
        selectedPlayerId: string;
        projectedValue: number;
        exclusions: unknown[];
        exclusionCounts: Record<string, number>;
      };
    };
    const original = JSON.stringify(packet);
    expect(packet.version).toBe("start-chart-offline-consumer-v1");
    const { revision, tables, snapshot, intent, expected } = packet;
    const now = new Date(snapshot.context.asOf);
    expect(Number.isFinite(now.getTime())).toBe(true);
    vi.setSystemTime(now);
    expect(snapshot.context.startDate).toBe(snapshot.context.endDate);
    expect(snapshot.context.timeZone).toBe("UTC");
    expect(snapshot.forecasts).toEqual([]); // Only raw revision admission supplies forecasts.
    expect(snapshot.players).toHaveLength(2);
    expect(new Set(snapshot.players.map(row => row.id)).size).toBe(2);
    expect(snapshot.players.every(row => row.playerClass === "skater" && row.eligibilityVerified)).toBe(true);
    const activeSlots = Object.entries(snapshot.rules.rosterSlots).filter(([position, count]) => position !== "BN" && count > 0);
    expect(activeSlots).toHaveLength(1);
    const [position, slotCount] = activeSlots[0];
    expect(slotCount).toBe(1);
    expect(snapshot.players.every(row => row.eligiblePositions.includes(position))).toBe(true);
    expect(snapshot.rules.lineupMode).toBe("daily");
    expect(snapshot.rules.scoring.mode).toBe("points");
    expect(Object.values(snapshot.rules.scoring.weights).some(weight => weight !== 0)).toBe(true);
    for (const name of ["games", "roster_optimizer_team_games", "fhfh_player_identities", "rosters", "teams",
      "forge_board_news_events", "forge_game_update_queue"]) expect(Array.isArray(tables[name]), name).toBe(true);
    expect(tables.games).toHaveLength(1);
    expect(tables.games[0].id).toBe(revision.game_id);
    expect(tables.games[0].seasonId).toBe(snapshot.context.seasonId);
    expect(Date.parse(tables.games[0].startTime)).toBeGreaterThan(now.getTime());
    const games = normalizePlanningGames(tables.roster_optimizer_team_games);
    expect(snapshot.games).toEqual(games);
    expect(new Set(games.map(row => row.id))).toEqual(new Set([String(revision.game_id)]));
    expect(revision.payload.inputProvenance?.external_fantasy_input_contract).toBe(FORGE_EXTERNAL_FANTASY_INPUT_CONTRACT);

    // Every read is local; unrelated enrichment is empty rather than inherited
    // from beforeEach's fictional game/player defaults. No fallback forecasts.
    fromMock.mockImplementation((table: string) => createQueryBuilder(() => ({
      data: table === "forge_runs" || table === "goalie_start_projections" ? [] : tables[table] ?? [],
      count: tables[table]?.length ?? 0, error: null,
    })));
    rpcMock.mockImplementation(async (name: string) => ({
      data: name === "read_forge_game_revisions" ? [revision] : null, error: null,
    }));
    getSeasonForDateMock.mockResolvedValue({ id: snapshot.context.seasonId });
    fetchTeamRatingsAsOfMock.mockResolvedValue({ requestedDate: snapshot.context.startDate,
      resolvedDate: null, ratings: [] });
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_CANARY_GAME_IDS", String(revision.game_id));
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "POST", query: { date: snapshot.context.startDate }, body: {
      mode: "points", profile: { skater: snapshot.rules.scoring.weights, goalie: {} },
    } } as any, res);
    expect(res.statusCode).toBe(200);
    const body = res.body;
    const normalized = normalizeStartChartResponse(body);
    expect(normalized.gameRevisions).toEqual(body.gameRevisions);
    expect(normalized.scoringProfile).toEqual(body.scoringProfile);
    expect(body.scoringProfile.profile.skater).toEqual(snapshot.rules.scoring.weights);
    expect(body.forecastAdmission).toEqual({ exclusions: expected.exclusions, exclusionCounts: expected.exclusionCounts });
    expect(body.gameRevisions).toEqual([{ gameId: revision.game_id, revisionId: revision.id, runId: revision.run_id,
      decisionAsOf: revision.decision_as_of, publishedAt: revision.published_at,
      inputCutoff: revision.payload.inputCutoff ?? null, calculatedAt: revision.payload.calculatedAt ?? null,
      modelMode: revision.payload.modelMode, codeVersion: revision.payload.codeVersion }]);
    const forecasts = publicPlanningForecasts([revision], snapshot.players, games, now, {}, [], snapshot.context.seasonId);
    expect(forecasts).toHaveLength(2);
    expect(expected.players).toHaveLength(2);
    expect(new Set(expected.players.map(row => row.playerId))).toEqual(new Set(snapshot.players.map(row => row.id)));
    expect(body.players).toHaveLength(2); // Complete included scope, not a selected-row-only assertion.
    for (const wanted of expected.players) {
      const forecast = forecasts.find(row => row.playerId === wanted.playerId)!;
      const player = snapshot.players.find(row => row.id === wanted.playerId)!;
      const board = body.players.find((row: any) => row.player_id === player.nhlId);
      expect(forecast).toMatchObject({ revisionId: revision.id, issuedAt: revision.published_at,
        cutoffAt: revision.payload.inputCutoff, conditioning: "unconditional", stats: wanted.stats });
      expect(forecast.issuedContext).toMatchObject({ playerId: player.id, nhlPlayerId: player.nhlId,
        teamId: player.nhlTeamId, seasonId: snapshot.context.seasonId, rosterRevision: player.rosterRevision,
        gameId: String(revision.game_id) });
      expect(board.game_id).toBe(revision.game_id);
      expect(board.forecast.expected).toEqual(forecast.stats);
      expect(board.boardScore).toMatchObject({ basis: "unconditional", missingCategories: [], points: wanted.points });
      expect(board.position_ranks[position]).toBe(wanted.rank);
      expect(board.forecast.distributionStatus).toBe("means_only_unvalidated");
      const normalizedBoard = normalized.players.find(row => row.player_id === player.nhlId)!;
      expect(normalizedBoard.forecast?.expected).toMatchObject(board.forecast.expected);
      for (const [key, value] of Object.entries(normalizedBoard.forecast!.expected!)) {
        if (!(key in board.forecast.expected)) expect(value).toBeNull();
      }
      expect(normalizedBoard.boardScore).toMatchObject(board.boardScore);
      expect(normalizedBoard.position_ranks).toEqual(board.position_ranks);
    }
    const result = evaluatePlan({ ...snapshot, forecasts }, intent, "outcome");
    expect(result).toMatchObject({ legal: true, comparisonEligible: true, activeGames: 1, benchGames: 1,
      recommendation: { eligible: true } });
    expect(result.assignments.map(row => row.playerId)).toEqual([expected.selectedPlayerId]);
    expect(result.projectedValue).toBeCloseTo(expected.projectedValue, 4);
    expect(expected.players.find(row => row.playerId === expected.selectedPlayerId)?.points).toBeCloseTo(result.projectedValue!, 4);
    expect(JSON.stringify(packet)).toBe(original);
    console.log("OFFLINE_CONSUMER_READBACK", JSON.stringify({ packetSha256: digest, asOf: snapshot.context.asOf,
      lineage: body.gameRevisions, scoring: body.scoringProfile, included: expected.players,
      forecastLineage: forecasts.map(row => ({ playerId: row.playerId, issuedContext: row.issuedContext,
        sourceWatermark: row.sourceWatermark, cutoffAt: row.cutoffAt, revisionId: row.revisionId })),
      admission: body.forecastAdmission, selectedPlayerId: expected.selectedPlayerId, projectedValue: result.projectedValue,
      acceptance: "offline_consumer_replay_only" }));
  });

  it("independent: rejected duplicate must not reenter through admitted key", async () => {
    const f = consumerGameRevisionFixture();
    const bad = structuredClone(f.revision.payload.players[0]);
    bad.team_id = 10; bad.opponent_team_id = 8;
    bad.uncertainty.model.skater_selection.pp_role = "REJECTED_SENTINEL";
    f.revision.payload.players.push(bad);
    sharedAdmissionInputs(f);
    const admitted = publicPlanningForecasts([f.revision], f.players, normalizePlanningGames(f.scheduleRows), f.now);
    expect(admitted).toHaveLength(1);
    const body = await serveAdmissionFixture(f);
    console.log("REJECTED_DUPLICATE", JSON.stringify(body.players.map((r: any) => ({ player: r.player_id, team: r.team_id, role: r.forecast.ppRole, score: r.proj_fantasy_points }))));
    expect(body.players).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("REJECTED_SENTINEL");
  });

  it("independent: conflicting goalie starter identity cannot override admitted team", async () => {
    const f = consumerGameRevisionFixture();
    f.revision.payload.goalies = [{ game_id: f.gameId, team_id: 8,
      run_id: f.revision.run_id, as_of_date: f.date, horizon_games: 1,
      uncertainty: { daily_board_candidates: [{ playerId: 8478403, startingProbability: 0.5,
        conditional: { SAVES_GOALIE: 30 } }] } }];
    f.revision.payload.goalieStarts = [{ game_id: f.gameId, team_id: 10, player_id: 8478403,
      start_probability: 0.9, confirmed_status: true }];
    sharedAdmissionInputs(f); const body = await serveAdmissionFixture(f);
    const goalie = body.players.find((r: any) => r.player_id === 8478403);
    console.log("WRONG_STARTER_TEAM", JSON.stringify({ team: goalie.team_id, probability: goalie.start_probability, saves: goalie.forecast.expected.SAVES_GOALIE }));
    expect(goalie.team_id).toBe(8);
  });

  it("independent: goalie competing mass must cover all rows for a team-game", async () => {
    const f = consumerGameRevisionFixture();
    f.revision.payload.players = [];
    f.players.forEach(p => { p.playerClass = "goalie"; p.eligiblePositions = ["G"]; });
    f.revision.payload.goalies = [8478402, 8478403].map(playerId => ({ game_id: f.gameId, team_id: 8,
      run_id: f.revision.run_id, as_of_date: f.date, horizon_games: 1,
      uncertainty: { daily_board_candidates: [{ playerId, startingProbability: 0.8,
        conditional: { SAVES_GOALIE: 30 } }] } }));
    const admitted = publicPlanningForecasts([f.revision], f.players, normalizePlanningGames(f.scheduleRows), f.now);
    console.log("TEAM_MASS", JSON.stringify(admitted.filter(row => row.startProbability !== null).map(r => ({ player: r.playerId, probability: r.startProbability, saves: r.stats.SAVES_GOALIE }))));
    expect(admitted.filter(row => row.startProbability !== null)).toEqual([]);
  });

  it("independent: missing goalie starter row does not hide admitted goalie opportunity", async () => {
    const f = consumerGameRevisionFixture();
    f.revision.payload.goalies = [{ game_id: f.gameId, team_id: 8,
      run_id: f.revision.run_id, as_of_date: f.date, horizon_games: 1,
      uncertainty: { daily_board_candidates: [{ playerId: 8478403, startingProbability: 0.5,
        conditional: { SAVES_GOALIE: 30 } }] } }];
    sharedAdmissionInputs(f);
    expect(publicPlanningForecasts([f.revision], f.players, normalizePlanningGames(f.scheduleRows), f.now)).toHaveLength(2);
    const body = await serveAdmissionFixture(f);
    expect(body.players.map((row: any) => row.player_id)).toContain(8478403);
  });

  it("independent: expected score drives filtered pagination", async () => {
    const f = consumerGameRevisionFixture();
    const second = structuredClone(f.revision.payload.players[0]);
    second.player_id = 8478403; second.proj_goals_es = 100;
    second.players = { id: 8478403, fullName: "Second", position: "C" };
    setConsumerSkaterEvidence(f.revision, second, 0);
    f.revision.payload.players[0].players = { id: 8478402, fullName: "First", position: "C" };
    f.revision.payload.players.push(second); f.players[1].playerClass = "skater";
    sharedAdmissionInputs(f); vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "true");
    rpcMock.mockImplementation(async (name: string) => name === "read_forge_game_revisions"
      ? { data: [f.revision], error: null } : { data: null, error: null });
    vi.resetModules(); const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: f.date, position: "C", page: "1", page_size: "1" } } as any, res);
    expect(res.statusCode).toBe(200);
    console.log("PAGINATION", JSON.stringify(res.body.players.map((r: any) => ({ player: r.player_id, probability: r.forecast.participationProbability, score: r.proj_fantasy_points, rank: r.position_ranks }))));
    expect(res.body.players[0].player_id).toBe(8478402);
  });

  it.each(["NaN", "0", "-1", "abc"])("independent: malformed horizon %s withholds forecasts", async horizon => {
    const f = consumerGameRevisionFixture(); sharedAdmissionInputs(f);
    vi.stubEnv("STARTER_BOARD_CALENDAR_HORIZON_DAYS", horizon);
    const body = await serveAdmissionFixture(f); expect(body.players).toEqual([]);
  });

  it.each(["missing_count", "duplicate", "no_progress"])("independent: partial planning read %s withholds forecasts", async failure => {
    const f = consumerGameRevisionFixture(); sharedAdmissionInputs(f);
    const prior = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => table === "rosters" ? createQueryBuilder(() => ({
      data: failure === "no_progress" ? [] : failure === "duplicate" ? [f.issued.roster[0], f.issued.roster[0]].map(r => ({ playerId: r.nhlId, teamId: r.teamId, created_at: r.membershipCreatedAt[0] })) : [],
      count: failure === "missing_count" ? undefined : 2, error: null,
    })) : prior(table));
    const body = await serveAdmissionFixture(f); expect(body.players).toEqual([]);
    expect(body.forecastAdmission.exclusionCounts.incomplete_refresh).toBeGreaterThan(0);
  });

  it("independent: stale unchanged schedule stays visible with explicit exclusion", async () => {
    const f = consumerGameRevisionFixture();
    f.scheduleRows.forEach(row => row.fetched_at = "2026-02-01T11:00:00Z");
    sharedAdmissionInputs(f);
    const body = await serveAdmissionFixture(f);
    expect(body.players).toHaveLength(1);
    expect(body.forecastAdmission.exclusionCounts.incomplete_refresh).toBe(1);
    expect(body.sourceStatus.overall).toBe("degraded");
  });

  it("independent: mixed canary scope preserves excluded scheduled games and coverage", async () => {
    const f = consumerGameRevisionFixture(); sharedAdmissionInputs(f);
    const prior = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => table === "games" ? createQueryBuilder(() => ({
      data: [f.game, { ...f.game, id: 1002 }], error: null,
    })) : prior(table));
    vi.stubEnv("STARTER_BOARD_CANARY_GAME_IDS", "1001");
    const body = await serveAdmissionFixture(f);
    expect(body.games).toHaveLength(2); expect(body.coverage.slateGames).toBe(2);
    expect(body.players).toHaveLength(1);
    expect(body.forecastAdmission.exclusions).toContainEqual({ gameId: "1002", reasons: ["canary_excluded"] });
    expect(body.sourceStatus.overall).toBe("degraded");
  });

  it.each(["zero appearance", "partial target"])("parity: preserves full-slate ranks across pages for %s", async problem => {
    const f = consumerGameRevisionFixture();
    const second = structuredClone(f.revision.payload.players[0]);
    second.player_id = 8478403; second.proj_goals_es = 100;
    second.players = { fullName: "Second", position: "C" };
    f.revision.payload.players[0].players = { fullName: "First", position: "C" };
    setConsumerSkaterEvidence(f.revision, second, problem === "zero appearance" ? 0 : 1);
    if (problem === "partial target") second.proj_goals_pk = null;
    f.revision.payload.players.push(second); f.players[1].playerClass = "skater";
    sharedAdmissionInputs(f);
    await serveAdmissionFixture(f);
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const page = async (value: string) => {
      const res = createMockRes();
      await handler({ method: "GET", query: { date: f.date, position: "C", page: value, page_size: "1" } } as any, res);
      expect(res.statusCode).toBe(200);
      return res.body;
    };
    const first = await page("1"), secondPage = await page("2"), cached = await page("2");
    expect(first.players[0].player_id).toBe(8478402);
    expect(first.players[0].position_ranks.C).toBe(1);
    expect(secondPage.players[0].player_id).toBe(8478403);
    expect(secondPage.players[0].position_ranks.C).toBe(problem === "zero appearance" ? 2 : undefined);
    expect(secondPage.players[0].proj_fantasy_points).toBe(problem === "zero appearance" ? 0 : null);
    expect(cached.players).toEqual(secondPage.players);
  });

  it.each(["duplicate", "wrong opponent"])("parity: withholds ambiguous skater source %s", async problem => {
    const f = consumerGameRevisionFixture();
    if (problem === "duplicate") f.revision.payload.players.push(structuredClone(f.revision.payload.players[0]));
    else f.revision.payload.players[0].opponent_team_id = 8;
    sharedAdmissionInputs(f);
    const counts: Record<string, number> = {};
    expect(publicPlanningForecasts([f.revision], f.players, normalizePlanningGames(f.scheduleRows), f.now, counts)).toEqual([]);
    expect(counts.identity_conflict).toBeGreaterThan(0);
    const body = await serveAdmissionFixture(f);
    expect(body.players).toEqual([]);
    expect(body.projectionRunId).toBeNull();
    expect(body.forecastAdmission.exclusionCounts.identity_conflict).toBeGreaterThan(0);
  });

  it.each(["valid partial mass", "duplicate candidate", "missing probability"])("parity: shares complete goalie candidate-set admission for %s", async problem => {
    const f = consumerGameRevisionFixture();
    f.revision.payload.players = [];
    f.players.forEach(player => { player.playerClass = "goalie"; player.eligiblePositions = ["G"]; });
    const ids = problem === "duplicate candidate" ? [8478402, 8478402] : [8478402, 8478403];
    f.revision.payload.goalies = ids.map((playerId, index) => ({ game_id: f.gameId, team_id: 8,
      run_id: f.revision.run_id, as_of_date: f.date, horizon_games: 1,
      uncertainty: { daily_board_candidates: [{ playerId,
        startingProbability: problem === "missing probability" && index === 1 ? null : index === 0 ? 0.3 : 0.6,
        conditional: { SAVES_GOALIE: 30 } }] } }));
    sharedAdmissionInputs(f);
    const expected = publicPlanningForecasts([f.revision], f.players, normalizePlanningGames(f.scheduleRows), f.now);
    const body = await serveAdmissionFixture(f);
    if (problem === "valid partial mass") {
      expect(expected.map(row => row.startProbability)).toEqual([0.3, 0.6]);
      expect(body.goalieSource).toBe("forge_goalie_projections");
      expect(body.goalieStartBasis).toBe("forge_starter_board");
      expect(body.players.map((row: any) => row.start_probability)).toEqual([0.3, 0.6]);
      expect(body.players.map((row: any) => row.forecast.expected.SAVES_GOALIE)).toEqual([9, 18]);
      expect(body.players.every((row: any) => row.team_id === 8 && row.projected_gsaa === null)).toBe(true);
    } else {
      expect(expected).toEqual([]);
      expect(body.players).toEqual([]);
      expect(body.forecastAdmission.exclusionCounts[problem === "duplicate candidate" ? "identity_conflict" : "unsupported_conditioning"]).toBe(1);
    }
  });

  it("parity: renders only the selected revision source and keeps private custom scores out of GET cache", async () => {
    const f = consumerGameRevisionFixture();
    const old = structuredClone(f.revision);
    old.payload.players[0].uncertainty.model.skater_selection.pp_role = "OLD_SOURCE_SENTINEL";
    const second = structuredClone(f.revision.payload.players[0]);
    second.player_id = 8478403; second.proj_goals_es = 3; second.proj_shots_es = 0.2;
    setConsumerSkaterEvidence(f.revision, second);
    second.players = { fullName: "Second", position: "C" };
    f.revision.payload.players[0].players = { fullName: "First", position: "C" };
    f.revision.payload.players.push(second); f.players[1].playerClass = "skater";
    f.revision.id = "selected-revision"; f.revision.published_at = "2026-02-07T12:05:00Z";
    sharedAdmissionInputs(f);
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "true");
    rpcMock.mockImplementation(async (name: string) => name === "read_forge_game_revisions"
      ? { data: [old, f.revision], error: null } : { data: null, error: null });
    vi.resetModules(); const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const before = createMockRes();
    await handler({ method: "GET", query: { date: f.date } } as any, before);
    expect(before.body.players).toHaveLength(2);
    expect(before.body.gameRevisions.map((row: any) => row.revisionId)).toEqual(["selected-revision"]);
    expect(JSON.stringify(before.body)).not.toContain("OLD_SOURCE_SENTINEL");
    const custom = createMockRes();
    await handler({ method: "POST", query: { date: f.date }, body: { profile: { skater: { SHOTS_ON_GOAL: 10 } } } } as any, custom);
    expect(custom.statusCode).toBe(200);
    expect(custom.headers["Cache-Control"]).toBe("private, no-store");
    expect(custom.body.players.find((row: any) => row.player_id === 8478402).position_ranks.C).toBe(1);
    const after = createMockRes();
    await handler({ method: "GET", query: { date: f.date } } as any, after);
    expect(after.body.players).toEqual(before.body.players);
    expect(after.body.scoringProfile).toEqual(before.body.scoringProfile);
    expect(after.body.players.find((row: any) => row.player_id === 8478403).position_ranks.C).toBe(1);
  });

  it("rejects newer accepted news and restores only a revision with a newer cutoff", async () => {
    const fixture = consumerGameRevisionFixture();
    const tables = sharedAdmissionInputs(fixture);
    tables.forge_board_news_events.push({ id: "synthetic-event", game_id: fixture.gameId,
      queue_version: 1, accepted_at: "2026-02-07T12:02:00Z" });
    const stale = await serveAdmissionFixture(fixture);
    expect(stale.players).toEqual([]);
    expect(stale.forecastAdmission.exclusionCounts.stale_source).toBe(1);
    fixture.revision.payload.inputCutoff = "2026-02-07T12:03:00Z";
    fixture.revision.published_at = "2026-02-07T12:04:00Z";
    setConsumerSkaterEvidence(fixture.revision, fixture.revision.payload.players[0]);
    const refreshed = await serveAdmissionFixture(fixture);
    expect(refreshed.players).toHaveLength(1);
    expect(JSON.stringify(refreshed)).not.toContain("synthetic-event");
  });

  it.each([0 as const, 1 as const])("matches admitted skater expectations with appearance probability %s", async (probability) => {
    const fixture = consumerGameRevisionFixture();
    setConsumerSkaterEvidence(fixture.revision, fixture.revision.payload.players[0], probability);
    sharedAdmissionInputs(fixture);
    const expected = publicPlanningForecasts([fixture.revision], fixture.players,
      normalizePlanningGames(fixture.scheduleRows), fixture.now, {}, [], fixture.seasonId)[0];
    const body = await serveAdmissionFixture(fixture);
    expect(body.players).toHaveLength(1);
    expect(body.players[0].forecast.expected).toEqual(expected.stats);
    expect(body.players[0].forecast.conditional).toEqual(expected.conditionalStats);
    expect(body.players[0].proj_goals).toBeCloseTo(0.6 * probability);
    expect(body.players[0].boardScore.basis).toBe("unconditional");
  });

  it("matches crowded-day RSO selection to Start Chart ranks from the same admitted scoring inputs", async () => {
    const fixture = consumerGameRevisionFixture();
    const first = fixture.revision.payload.players[0];
    first.players = { fullName: "Fixture shots skater", position: "C" };
    const second = structuredClone(first);
    second.player_id = fixture.players[1].nhlId!;
    second.players = { fullName: "Fixture goals skater", position: "C" };
    second.proj_goals_es = 3;
    second.proj_shots_es = 0.2;
    setConsumerSkaterEvidence(fixture.revision, second);
    fixture.revision.payload.players.push(second);
    fixture.players = fixture.players.map(row => ({ ...row, playerClass: "skater", eligiblePositions: ["C"],
      eligibilityVerified: true, availability: "rostered" }));
    sharedAdmissionInputs(fixture);
    const games = normalizePlanningGames(fixture.scheduleRows);
    const forecasts = publicPlanningForecasts([fixture.revision], fixture.players, games, fixture.now, {}, [], fixture.seasonId);
    expect(forecasts).toHaveLength(2);
    const data: PlanningSnapshot = {
      id: "synthetic-crowded-consumer-checkpoint",
      context: { provider: "manual", seasonId: fixture.seasonId, leagueId: "fixture", teamId: "fixture",
        startDate: fixture.date, endDate: fixture.date, timeZone: "UTC", asOf: fixture.now.toISOString() },
      players: fixture.players, roster: fixture.players.map(row => ({ playerId: row.id, position: "bench" })), games, forecasts,
      rules: { lineupMode: "daily", rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
        periods: [], scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] },
        goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none" }, unsupported: [] },
      lockedAssignments: [], realized: {}, opponent: null, evidence: { schedule: { source: "synthetic complete schedule",
        asOf: fixture.now.toISOString(), seasonId: fixture.seasonId, completeness: "complete", limitations: [] } },
    };
    const selectedIntent: PlanIntent = { revision: 3, steps: [], protectedPlayerIds: [], excludedPlayerIds: [],
      goalieCoverage: "accept_risk", goalieWindow: "any", goalieSplit: "mon_thu", alternativeCount: 5 };
    // Valid issued values are not RSO permission; keep production review-before-use closed.
    expect(rsoPolicy.RSO_USE_POLICY.reviews).toHaveLength(0);
    const unreviewed = evaluatePlan(data, selectedIntent, "outcome");
    expect(unreviewed.comparisonEligible).toBe(false);
    expect(unreviewed.projectedValue).toBeNull();
    const fictionalPolicy = fixtureRsoPolicy([...new Set(forecasts.map(row => row.modelVersion!))],
      ["GOALS", "SHOTS_ON_GOAL"]);
    data.forecasts = forecasts.map(bindFixtureForecast);
    const review = vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fictionalPolicy);
    const original = JSON.stringify({ data, selectedIntent, revision: fixture.revision });
    try {
      await serveAdmissionFixture(fixture);
      const handler = (await import("../../../../pages/api/v1/start-chart")).default;
      for (const [target, expectedId] of [["GOALS", fixture.players[1].id], ["SHOTS_ON_GOAL", fixture.players[0].id]]) {
        const res = createMockRes();
        await handler({ method: "POST", query: { date: fixture.date }, body: { profile: { skater: { [target]: 1 } } } } as any, res);
        expect(res.statusCode).toBe(200);
        const selected = evaluatePlan({ ...data, rules: { ...data.rules,
          scoring: { mode: "points", weights: { [target]: 1 }, categories: [] } } }, selectedIntent, "outcome");
        expect(selected).toMatchObject({ legal: true, activeGames: 1, benchGames: 1, comparisonEligible: true,
          recommendation: { eligible: true } });
        expect(selected.assignments.map(row => row.playerId)).toEqual([expectedId]);
        for (const forecast of forecasts) {
          const board = res.body.players.find((row: any) => row.player_id === fixture.players.find(row => row.id === forecast.playerId)!.nhlId);
          expect(board.forecast.expected).toEqual(forecast.stats);
          expect(board.boardScore.points).toBeCloseTo(forecast.stats[target]!);
          expect(board.position_ranks.C).toBe(forecast.playerId === expectedId ? 1 : 2);
        }
        expect(selected.projectedValue).toBeCloseTo(forecasts.find(row => row.playerId === expectedId)!.stats[target]!);
      }
      expect(JSON.stringify({ data, selectedIntent, revision: fixture.revision })).toBe(original);
      review.mockReturnValue({ ...fictionalPolicy, revokedReviewIds: fictionalPolicy.reviews.map(row => row.id) });
      const revoked = evaluatePlan(data, selectedIntent, "outcome");
      expect(revoked.comparisonEligible).toBe(false);
      expect(revoked.projectedValue).toBeNull();
      expect(rsoPolicy.RSO_USE_POLICY.reviews).toHaveLength(0);
    } finally { review.mockRestore(); }
  });

  it.each(["scalar mismatch", "missing authoritative evidence", "conditional only", "unknown participation"])("withholds skater output for %s", async problem => {
    const fixture = consumerGameRevisionFixture();
    const selection = fixture.revision.payload.players[0].uncertainty.model.skater_selection;
    if (problem === "scalar mismatch") selection.participation.probability = 0;
    else if (problem === "missing authoritative evidence") delete fixture.revision.payload.evidence;
    else if (problem === "conditional only") {
      delete selection.participation;
      fixture.revision.payload.players[0].proj_goals_es = 1000;
    } else selection.participation.probability = null;
    sharedAdmissionInputs(fixture);
    expect(publicPlanningForecasts([fixture.revision], fixture.players,
      normalizePlanningGames(fixture.scheduleRows), fixture.now, {}, [], fixture.seasonId)).toEqual([]);
    const body = await serveAdmissionFixture(fixture);
    expect(body.players).toEqual([]);
    expect(body.forecastAdmission.exclusionCounts.missing_participation).toBe(1);
  });

  it("compares a PPP-only packet through RSO and the Start Chart API without filling missing heads", async () => {
    const fixture = consumerGameRevisionFixture();
    const row = fixture.revision.payload.players[0] as any;
    row.players = { id: row.player_id, fullName: "Fixture PP skater", position: "C" };
    for (const prefix of ["proj_goals", "proj_assists", "proj_shots"]) {
      for (const strength of ["es", "pp", "pk"]) row[`${prefix}_${strength}`] = null;
    }
    Object.assign(row, { proj_goals_pp: 0.2, proj_assists_pp: 0.1, proj_hits: null, proj_blocks: null, proj_pim: null });
    sharedAdmissionInputs(fixture);
    const admitted = publicPlanningForecasts([fixture.revision], fixture.players,
      normalizePlanningGames(fixture.scheduleRows), fixture.now, {}, [], fixture.seasonId);
    expect(admitted).toHaveLength(1);
    expect(admitted[0].stats.PP_POINTS).toBeCloseTo(0.3);
    expect(admitted[0].conditioning).toBe("unconditional");
    const body = await serveAdmissionFixture(fixture);
    expect(body.players).toHaveLength(1);
    expect(body.players[0].forecast.expected).toEqual(admitted[0].stats);
    expect(body.players[0].forecast.conditional).toEqual(admitted[0].conditionalStats);
    expect(body.players[0].proj_fantasy_points).toBeNull();
    for (const key of ["GOALS", "ASSISTS", "SHOTS_ON_GOAL", "HITS", "BLOCKED_SHOTS", "PENALTY_MINUTES", "TIME_ON_ICE_PER_GAME"]) {
      expect(body.players[0].forecast.expected[key]).toBeNull();
    }
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const category = createMockRes();
    await handler({ method: "POST", query: { date: fixture.date }, body: { mode: "categories", category: "PP_POINTS" } } as any, category);
    expect(category.statusCode).toBe(200);
    expect(category.headers["Cache-Control"]).toBe("private, no-store");
    expect(category.body.players[0].boardScore.categoryValue).toBeCloseTo(admitted[0].stats.PP_POINTS!);
    expect(category.body.players[0].boardScore.points).toBeNull();
    expect(category.body.players[0].position_ranks.C).toBe(1);
  });

  it("preserves usable targets while withholding incomplete totals and unadmitted players", async () => {
    const fixture = consumerGameRevisionFixture();
    (fixture.revision.payload.players[0] as any).proj_goals_pk = null;
    fixture.revision.payload.players.push({ ...fixture.revision.payload.players[0], player_id: 9999999 });
    sharedAdmissionInputs(fixture);
    const body = await serveAdmissionFixture(fixture);
    expect(body.players).toHaveLength(1);
    const row = body.players[0];
    expect(row.forecast.expected.GOALS).toBeNull();
    expect(row.forecast.conditional.GOALS).toBeNull();
    expect(row.proj_goals).toBeNull();
    expect(row.proj_fantasy_points).toBeNull();
    expect(row.forecast.expected.SHOTS_ON_GOAL).toBe(3.5);
    expect(body.forecastAdmission.exclusions).toContainEqual(expect.objectContaining({
      playerId: "7", targetKey: "GOALS", reasons: ["missing_target"],
    }));
    expect(body.gameRevisions).toHaveLength(1);
  });

  it.each([0.5, 1.1])("uses goalie expectations once and rejects invalid probability mass %s", async (probability) => {
    const fixture = consumerGameRevisionFixture();
    fixture.revision.payload.goalies = [{ game_id: fixture.gameId, team_id: 8,
      run_id: fixture.revision.run_id, as_of_date: fixture.date, horizon_games: 1,
      uncertainty: { daily_board_candidates: [{ playerId: 8478403, startingProbability: probability,
        probabilityStatus: "uncalibrated_model", conditional: { SAVES_GOALIE: 30 } }] } }];
    fixture.revision.payload.goalieStarts = [{ game_id: fixture.gameId, team_id: 8, player_id: 8478403,
      start_probability: 0.9, projected_gsaa_per_60: null, confirmed_status: true }];
    sharedAdmissionInputs(fixture);
    const expected = publicPlanningForecasts([fixture.revision], fixture.players,
      normalizePlanningGames(fixture.scheduleRows), fixture.now, {}, [], fixture.seasonId).find(row => row.playerId === "8");
    const body = await serveAdmissionFixture(fixture);
    const goalie = body.players.find((row: any) => row.player_id === 8478403);
    if (probability > 1) {
      expect(goalie).toBeUndefined();
      expect(expected).toBeUndefined();
      expect(body.forecastAdmission.exclusionCounts.unsupported_conditioning).toBe(1);
    } else {
      expect(goalie.forecast.expected).toEqual(expected!.stats);
      expect(goalie.forecast.expected.SAVES_GOALIE).toBe(15);
      expect(goalie.start_probability).toBe(0.5);
      expect(goalie.confirmed_status).toBeNull();
      expect(goalie.forecast.conditional.SAVES_GOALIE).toBe(30);
    }
  });

  it("does not expose an unproved previous revision as a comparable forecast", async () => {
    const fixture = consumerGameRevisionFixture();
    fixture.revision.payload.previousRevision = { id: "unproved-previous", codeVersion: "commit-123",
      modelMode: "baseline", players: [{ ...fixture.revision.payload.players[0], proj_goals_es: 999 }], goalies: [] };
    sharedAdmissionInputs(fixture);
    const body = await serveAdmissionFixture(fixture);
    expect(body.players).toHaveLength(1);
    expect(body.players[0].forecast.previous).toBeUndefined();
    expect(body.players[0].boardScore.change).toBeNull();
    expect(JSON.stringify(body)).not.toContain("unproved-previous");
  });

  it("serves frozen game revisions and exposes only public provenance", async () => {
    vi.stubEnv("START_CHART_GAME_REVISIONS", "true");
    const fixture = consumerGameRevisionFixture();
    fixture.revision.payload.players[0].proj_goals_es = 2;
    sharedAdmissionInputs(fixture);
    rpcMock.mockImplementation(async (name: string) => name === "read_forge_game_revisions" ? {
      error: null,
      data: [{ ...fixture.revision, input_snapshot_id: "private-evidence-id",
        payload: { ...fixture.revision.payload, privateEvidence: "secret" } }],
    } : { data: null, error: { code: "PGRST202", message: "function is not installed" } });
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.projectionRunId).toBe("published-run");
    expect(res.body.projectionRun).toBeNull();
    expect(res.body.contractVersion).toBe(2);
    expect(res.body.gameRevisions).toEqual([{
      gameId: 1001, revisionId: "revision-1", runId: "published-run",
      decisionAsOf: "2026-02-07T12:00:00Z", publishedAt: "2026-02-07T12:01:00Z",
      inputCutoff: "2026-02-07T11:59:00Z", calculatedAt: "2026-02-07T12:00:30Z",
      codeVersion: "commit-123", modelMode: "baseline",
    }]);
    expect(res.body.sourceStatus.projection.updatedAt).toBe("2026-02-07T12:01:00Z");
    expect(JSON.stringify(res.body)).not.toContain("private-evidence-id");
    expect(JSON.stringify(res.body)).not.toContain("secret");
    expect(res.body.validation.status).toBe("unavailable");
    expect(res.body.validation.evaluatedGames).toBeNull();
  });

  it("discloses release identity without returning the private evaluation policy", async () => {
    vi.stubEnv("START_CHART_GAME_REVISIONS", "true");
    const previousRpc = rpcMock.getMockImplementation();
    rpcMock.mockImplementation(async (name: string, ...args: unknown[]) => name === "read_starter_board_validation" ? {
      error: null, data: { startedOn: null, liveRegularSlates: 0, reviews: [], release: { id: "release-1", release_key: "canary-1",
        code_version: "sha-1", model_identity: "FORGE", evaluation_version: "daily-v1", policy: { privateArtifact: "/private/training/data" },
        internalSecret: "private-registry-token" } },
    } : name === "read_forge_game_revisions" ? { data: [], error: null } : previousRpc?.(name, ...args));
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.validation).toMatchObject({ status: "awaiting_prospective_evidence", evaluatedGames: null,
      release: { key: "canary-1", modelIdentity: "FORGE", evaluationVersion: "daily-v1" } });
    expect(JSON.stringify(res.body)).not.toMatch(/privateArtifact|private-registry-token|private\/training/);
  });

  it("re-scores a shared cached forecast without caching private scoring settings", async () => {
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const first = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, first);
    const calls = fromMock.mock.calls.length;
    const custom = createMockRes();
    await handler({ method: "POST", query: { date: "2026-02-07" }, body: { profile: { skater: { GOALS: 10 } } } } as any, custom);
    expect(custom.statusCode).toBe(200);
    expect(custom.headers["Cache-Control"]).toBe("private, no-store");
    expect(fromMock.mock.calls.length).toBe(calls);
    const after = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, after);
    expect(after.body.players).toEqual(first.body.players);
    expect(after.body.scoringProfile).toBeUndefined();
    const invalid = createMockRes();
    await handler({ method: "POST", query: {}, body: { profile: { skater: { FACEOFFS_WON: 1 } } } } as any, invalid);
    expect(invalid.statusCode).toBe(422);
  });

  it.each([false, true])("uses completed games and ignores unplayed playoff schedule rows (missing=%s)", async (missing) => {
    const original = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => {
      if (table === "pbp_games") return createQueryBuilder(() => ({ error: null, data: [...(missing ? [] : [{
        id: 999, season: "20252026", type: 2, date: "2026-02-06",
        hometeamid: 10, awayteamid: 8, hometeamscore: 4, awayteamscore: 2,
      }]), { id: 998, season: "20252026", type: 2, date: "2026-02-05",
        hometeamid: 10, awayteamid: 8, hometeamscore: 0, awayteamscore: 0 }] }));
      return original(table);
    });
    vi.resetModules();
    const { default: handler } = await import("../../../../pages/api/v1/start-chart");
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.recentGoals.source).toBe("nhl_final_scores");
    expect(res.body.recentGoals.teams.find((team: any) => team.team === "MTL").games).toEqual(missing ? [] : [{ date: "2026-02-06", goalsFor: 2, goalsAgainst: 4 }]);
    expect(eqMock).toHaveBeenCalledWith("season", "20252026");
  });

  it("serves a goalie row refreshed after the target date's UTC end for a game that has not started (audit L2)", async () => {
    vi.stubEnv("STARTER_BOARD_SERVING_ENABLED", "false");
    const prior = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => {
      if (table === "games") {
        return createQueryBuilder(() => ({ data: [{ id: 1001, date: "2026-02-07", startTime: "2026-02-08T00:30:00Z",
          homeTeamId: 10, awayTeamId: 8 }], error: null }));
      }
      if (table !== "goalie_start_projections") return prior(table);
      // Honours an lte bound, as PostgREST would: 19:45 ET on the 7th is 00:45Z on the 8th.
      const bounds: Array<[string, string]> = [];
      const builder = createQueryBuilder(() => ({ error: null, data: [{ game_id: 1001, team_id: 10, player_id: 9001,
        game_date: "2026-02-07", start_probability: 0.72, projected_gsaa_per_60: 0.18, confirmed_status: true,
        updated_at: "2026-02-08T00:45:00Z" }].filter((row: any) => bounds.every(([column, value]) => row[column] <= value)) }));
      builder.lte = (column: string, value: string) => { bounds.push([column, value]); return builder; };
      return builder;
    });
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.players.find((player: any) => player.player_id === 9001)).toMatchObject({
      positions: ["G"], confirmed_status: true, start_probability: 1 });
  });

  it("reads skaters through the exact FORGE run and exposes canonical-source metadata", async () => {
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const req: any = {
      method: "GET",
      query: {
        date: "2026-02-07",
      },
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      dateUsed: "2026-02-07",
      requestedDate: "2026-02-07",
      fallbackApplied: false,
      serving: {
        requestedDate: "2026-02-07",
        resolvedDate: "2026-02-07",
        fallbackApplied: false,
        isSameDay: true,
        state: "same_day",
        strategy: "requested_date",
        gapDays: 0,
        severity: "none",
        status: "requested_date",
        message: null,
      },
      projectionRunId: "run-123",
      skaterSource: "forge_player_projections",
      goalieSource: "goalie_start_projections",
      // W1 P0 #17: the legacy source serves an L10 start share, labelled as such, not a start probability.
      goalieStartBasis: "l10_start_share",
      fantasyScoringContract: {
        version: "fhfh-default-skater-v1",
        label: "FHFH default skater",
        weights: {
          goals: 3,
          assists: 2,
          powerPlayPoints: 1,
          shotsOnGoal: 0.2,
          hits: 0.2,
          blockedShots: 0.25,
        },
      },
      rankingContract: {
        version: "start-chart-ranking-v2",
        scope: "eligible_position",
        tieMethod: "competition",
        scoreFields: {
          skater: "proj_fantasy_points",
          goalie: "start_probability",
        },
        unavailable: {
          categoryMode: true,
          riskP75: true,
        },
      },
      compatibilityInventory: {
        inventoryVersion: "forge-compatibility-inventory-v2",
        canonicalSkaterSource: "forge_player_projections",
        canonicalReadRoute: "/api/v1/start-chart",
        retiredLegacyMaterializerRoute:
          "/api/v1/db/update-start-chart-projections",
        legacyMaterializerRemoved: true,
        legacyPlayerProjectionsReadDisabled: true,
        goalieStartTable: {
          decisionVersion: "goalie-start-ownership-v1",
          table: "goalie_start_projections",
          decision: "retain_shared_table_name_for_now",
          canonicalWriterRoute: "/api/v1/db/update-goalie-projections-v2",
          canonicalWriterStatus: "single_writer",
          renameDeferred: true,
        },
      },
      legacyPlayerProjectionsUsed: false,
    });
    expect(res.body.request).toEqual({
      mode: "points",
      profile: "fhfh-default-skater-v1",
      position: null,
      modelVersion: "latest",
    });
    expect(res.body.pagination).toEqual({
      page: 1,
      pageSize: 2,
      totalPlayers: 2,
      totalPages: 1,
    });
    const skater = res.body.players.find(
      (player: any) => player.player_id === 8478402,
    );
    expect(skater).toBeTruthy();
    expect(skater.name).toBe("Nick Suzuki");
    expect(skater.proj_goals).toBeCloseTo(0.6, 6);
    expect(skater.proj_assists).toBeCloseTo(0.6, 6);
    expect(skater.proj_shots).toBeCloseTo(3.5, 6);
    expect(skater.proj_fantasy_points).toBeCloseTo(4.22, 6);
    expect(skater.position_ranks).toEqual({ C: 1 });
    // Eligibility comes from the run's snapshot proof (both contracts), not its run-start metrics.
    expect(skater.context.flags).not.toContain("unverified_projection_provenance");
    const goalie = res.body.players.find(
      (player: any) => player.player_id === 9001,
    );
    expect(goalie).toMatchObject({
      positions: ["G"],
      confirmed_status: true,
      start_probability: 1,
    });
    expect(getSeasonForDateMock).toHaveBeenCalledWith(
      "2026-02-07",
      expect.anything(),
    );
    expect(eqMock).toHaveBeenCalledWith("as_of_date", "2026-02-07");
    expect(eqMock).toHaveBeenCalledWith(
      "forge_player_projections.as_of_date",
      "2026-02-07",
    );
    expect(eqMock).toHaveBeenCalledWith(
      "forge_player_projections.horizon_games",
      1,
    );
    expect(eqMock).toHaveBeenCalledWith("game_date", "2026-02-07");
    expect(fromMock.mock.calls.map((call) => call[0])).not.toContain(
      "player_projections",
    );

    const representativePage = {
      ...res.body,
      players: Array.from({ length: 200 }, (_, index) => ({
        ...skater,
        row_key: `run-123:${1000 + index}:${8478402 + index}:1`,
        game_id: 1000 + index,
        player_id: 8478402 + index,
      })),
    };
    expect(
      evaluatePayloadBudget("/api/v1/start-chart", representativePage)
        .withinBudget,
    ).toBe(true);
  });

  it("uses the bounded Yahoo as-of overlay reader without serial player/history reads", async () => {
    rpcMock.mockResolvedValue({
      data: [
        {
          nhl_player_id: 8478402,
          yahoo_player_id: 5001,
          nhl_team_abbreviation: "MTL",
          yahoo_team: "MTL",
          player_name: "Nick Suzuki",
          full_name: "Nick Suzuki",
          eligible_positions: ["C"],
          percent_ownership: 78,
          ownership_as_of_date: "2026-02-06",
          last_updated: "2026-02-07T12:00:00",
        },
        {
          nhl_player_id: 9001,
          yahoo_player_id: 5002,
          nhl_team_abbreviation: "TOR",
          yahoo_team: "TOR",
          player_name: "Goalie A",
          full_name: "Goalie A",
          eligible_positions: ["G"],
          percent_ownership: 41,
          ownership_as_of_date: "2026-02-07",
          last_updated: "2026-02-07T12:00:00",
        },
      ],
      error: null,
    });

    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(rpcMock).toHaveBeenCalledWith("read_yahoo_player_overlay_as_of", {
      p_nhl_player_ids: [8478402, 9001],
      p_season: 2025,
      p_as_of_date: "2026-02-07",
    });
    expect(fromMock.mock.calls.map(([table]) => table)).toContain(
      "yahoo_nhl_player_map_read",
    );
    expect(fromMock.mock.calls.map(([table]) => table)).not.toContain(
      "yahoo_players",
    );
    expect(fromMock.mock.calls.map(([table]) => table)).not.toContain(
      "yahoo_player_ownership_history",
    );
    expect(
      res.body.players.find((row: any) => row.player_id === 8478402),
    ).toMatchObject({
      name: "Nick Suzuki",
      positions: ["C"],
      percent_ownership: 78,
      ownership_as_of_date: "2026-02-06",
    });
    expect(res.body.coverage).toMatchObject({
      yahooMappedPlayers: 2,
      yahooUnmappedPlayers: 0,
    });
  });

  it("uses direct latest-on-or-before ownership history when the RPC is absent", async () => {
    const defaultImplementation = fromMock.getMockImplementation();
    fromMock.mockImplementation((table: string) => {
      if (table === "yahoo_players") {
        return createQueryBuilder(() => ({
          data: [
            {
              player_id: "5001",
              player_key: "449.p.5001",
              player_name: "Nick Suzuki",
              full_name: "Nick Suzuki",
              eligible_positions: ["C"],
              percent_ownership: 99,
              last_updated: "2026-03-01T12:00:00Z",
            },
            {
              player_id: "5002",
              player_key: "449.p.5002",
              player_name: "Goalie A",
              full_name: "Goalie A",
              eligible_positions: ["G"],
              percent_ownership: 99,
              last_updated: "2026-03-01T12:00:00Z",
            },
          ],
          error: null,
        }));
      }
      if (table === "yahoo_player_ownership_history") {
        return createQueryBuilder(() => ({
          data: [
            {
              player_key: "449.p.5001",
              ownership_date: "2026-02-01",
              ownership_pct: 60,
            },
            {
              player_key: "449.p.5002",
              ownership_date: "2026-02-07",
              ownership_pct: 41,
            },
            {
              player_key: "449.p.5001",
              ownership_date: "2026-02-06",
              ownership_pct: 73,
            },
          ],
          error: null,
        }));
      }
      return defaultImplementation!(table);
    });

    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(fromMock.mock.calls.map(([table]) => table)).toContain(
      "yahoo_players",
    );
    expect(fromMock.mock.calls.map(([table]) => table)).toContain(
      "yahoo_player_ownership_history",
    );
    expect(fromMock.mock.calls.map(([table]) => table)).not.toContain(
      "yahoo_players_with_normalized_history",
    );
    expect(
      res.body.players.find((row: any) => row.player_id === 8478402),
    ).toMatchObject({
      name: "Nick Suzuki",
      positions: ["C"],
      percent_ownership: 73,
      ownership_as_of_date: "2026-02-06",
    });

    await handler(
      {
        method: "GET",
        query: { date: "2026-02-07", page: "1", page_size: "10" },
      } as any,
      createMockRes(),
    );
    expect(rpcMock).toHaveBeenCalledTimes(1);
  });

  it("keeps canonical players when the optional Yahoo overlay is unmapped", async () => {
    const defaultImplementation = fromMock.getMockImplementation();
    fromMock.mockImplementation((table: string) => {
      if (table === "players") {
        return createQueryBuilder(() => ({
          data: [{ id: 8478402, fullName: "Canonical Skater", position: "C" }],
          error: null,
        }));
      }
      if (table === "yahoo_nhl_player_map_read") {
        return createQueryBuilder(() => ({ data: [], error: null }));
      }
      return defaultImplementation!(table);
    });

    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();

    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);

    const skater = res.body.players.find(
      (row: any) => row.player_id === 8478402,
    );
    expect(skater).toMatchObject({
      name: "Canonical Skater",
      positions: ["C"],
      ownership: null,
      percent_ownership: null,
      ownership_as_of_date: null,
      context: { flags: expect.arrayContaining(["ownership_unavailable"]) },
    });
    expect(res.body.coverage).toMatchObject({
      yahooMappedPlayers: 0,
      yahooUnmappedPlayers: 2,
    });
  });

  it("does not serve versioned but unapproved team-form rows as trusted context", async () => {
    const defaultImplementation = fromMock.getMockImplementation();
    fromMock.mockImplementation((table: string) => {
      if (table === "team_ctpi_daily") {
        return createQueryBuilder(() => ({
          data: [
            {
              date: "2026-02-01",
              team: "MTL",
              ctpi_0_to_100: 88,
              publication_status: "candidate_unapproved",
              formula_version: "recent-team-form-v2-candidate-2",
              input_version: "ctpi-one-team-game-input-v3-candidate",
              source_game_count: "10",
            },
          ],
          error: null,
        }));
      }
      return defaultImplementation!(table);
    });

    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);

    expect(res.body.ctpi).toEqual([]);
    expect(res.body.sourceStatus.ctpi).toMatchObject({
      state: "missing",
      ctpiVersion: 2,
      label: expect.stringContaining("candidate until validated"),
      formulaVersion: null,
      inputVersion: null,
      trustedRows: 0,
      untrustedRows: 1,
    });
    expect(res.body.sourceStatus.ctpi.message).toContain(
      "hidden rather than show a misleading score",
    );
    expect(res.body.sourceStatus.degradedReasons).toContain(
      "untrusted_team_form_history",
    );
  });

  it("selects team form by the served CTPI version and labels it", async () => {
    const defaultImplementation = fromMock.getMockImplementation();
    fromMock.mockImplementation((table: string) => {
      if (table === "team_ctpi_daily") {
        return createQueryBuilder(() => ({
          data: [
            // An approved v1 row must not be served as the v2 contract.
            {
              date: "2026-02-01",
              team: "TOR",
              ctpi_0_to_100: 90,
              publication_status: "approved",
              formula_version: "ctpi-formula-v1",
              input_version: "ctpi-one-game-input-v2",
              source_game_count: "10",
            },
            {
              date: "2026-02-01",
              team: "MTL",
              ctpi_0_to_100: 61,
              ...trustedTeamFormColumns,
            },
          ],
          error: null,
        }));
      }
      return defaultImplementation!(table);
    });

    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);

    expect(eqMock).toHaveBeenCalledWith(
      "payload->>formulaVersion",
      "recent-team-form-v2-candidate-2",
    );
    expect(res.body.ctpi).toEqual([{ date: "2026-02-01", MTL: 61 }]);
    expect(res.body.sourceStatus.ctpi).toMatchObject({
      ctpiVersion: 2,
      formulaVersion: "recent-team-form-v2-candidate-2",
      inputVersion: "ctpi-one-team-game-input-v3-candidate",
      trustedRows: 1,
      untrustedRows: 1,
    });
  });

  it("selects the upcoming schedule without requiring an older projection run", async () => {
    let gamesQueryCount = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "games") {
        gamesQueryCount += 1;
        return createQueryBuilder(() => ({ data: gamesQueryCount === 1 ? []
          : gamesQueryCount === 2 ? [{ date: "2026-02-09" }]
          : [{ id: 1005, date: "2026-02-09", homeTeamId: 10, awayTeamId: 8 }], error: null }));
      }
      return createQueryBuilder(() => ({ data: [], error: null }));
    });
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-08" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ requestedDate: "2026-02-08", resolvedDate: "2026-02-09",
      fallbackApplied: true, projectionRunId: null,
      serving: { mode: "partial", strategy: "next_scheduled_date", status: "upcoming",
        reason: "scheduled_games_missing_projections" } });
    expect(res.body.games).toHaveLength(1);
    expect(gtMock).toHaveBeenCalledWith("date", "2026-02-08");
    expect(getSeasonForDateMock).toHaveBeenCalledWith("2026-02-09", expect.anything());
    expect(fromMock.mock.calls.filter(([table]) => table === "forge_runs")).toHaveLength(2);
  });

  it("clamps a past date to today's slate", async () => {
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart")).default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-05" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.requestedDate).toBe("2026-02-07");
    expect(eqMock).toHaveBeenCalledWith("date", "2026-02-07");
    expect(eqMock).not.toHaveBeenCalledWith("as_of_date", "2026-02-05");
  });

  it("retains an exact scheduled slate as partial when projections are missing", async () => {
    const defaultImplementation = fromMock.getMockImplementation();
    fromMock.mockImplementation((table: string) => {
      if (table === "forge_runs") {
        return createQueryBuilder(() => ({
          data: [
            {
              run_id: "run-123",
              as_of_date: "2026-02-07",
              created_at: "2026-02-07T12:00:00Z",
              updated_at: "2026-02-07T12:05:00Z",
              git_sha: "a".repeat(40),
              metrics: { input_provenance: { external_fantasy_input_contract: FORGE_EXTERNAL_FANTASY_INPUT_CONTRACT } },
              forge_player_projections: [],
            },
          ],
          error: null,
        }));
      }
      return defaultImplementation!(table);
    });

    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();

    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      requestedDate: "2026-02-07",
      resolvedDate: "2026-02-07",
      fallbackApplied: false,
      serving: {
        mode: "partial",
        reason: "scheduled_games_missing_projections",
      },
      coverage: {
        slateGames: 1,
        projectionRows: 1,
      },
    });
    expect(res.body.games).toHaveLength(1);
    expect(
      res.body.players.filter((row: any) => row.positions.includes("C")),
    ).toHaveLength(0);
  });

  it("returns no_games when neither the date nor same-season history has an eligible slate", async () => {
    fetchTeamRatingsAsOfMock.mockResolvedValue({
      requestedDate: "2026-02-07",
      resolvedDate: null,
      ratings: [],
    });
    fromMock.mockImplementation((table: string) => {
      if (table === "games" || table === "forge_runs") {
        return createQueryBuilder(() => ({ data: [], error: null }));
      }
      return createQueryBuilder(() => ({ data: [], error: null }));
    });

    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();

    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      requestedDate: "2026-02-07",
      resolvedDate: "2026-02-07",
      fallbackApplied: false,
      serving: {
        mode: "no_games",
        reason: "no_current_or_upcoming_scheduled_games",
      },
      coverage: { slateGames: 0, slateTeams: 0 },
    });
    expect(res.body.players).toEqual([]);
    expect(res.body.games).toEqual([]);
  });

  it("bounds the route cache at 64 responses and clears completed in-flight work", async () => {
    fetchTeamRatingsAsOfMock.mockResolvedValue({
      requestedDate: "2026-01-01",
      resolvedDate: null,
      ratings: [],
    });
    fromMock.mockImplementation(() =>
      createQueryBuilder(() => ({ data: [], error: null })),
    );
    vi.resetModules();
    const route = await import("../../../../pages/api/v1/start-chart");
    route.clearStartChartCache();

    const dates = Array.from({ length: 65 }, (_, offset) => {
      const date = new Date("2026-02-07T00:00:00Z");
      date.setUTCDate(date.getUTCDate() + offset);
      return date.toISOString().slice(0, 10);
    });
    for (const date of dates) {
      await route.default(
        { method: "GET", query: { date } } as any,
        createMockRes(),
      );
    }

    expect(route.getStartChartCacheDiagnostics()).toEqual({
      responseEntries: 64,
      inFlightEntries: 0,
      maxResponseEntries: 64,
    });
    const queryCountBeforeOldestDateRetry = fromMock.mock.calls.length;
    await route.default(
      { method: "GET", query: { date: dates[0] } } as any,
      createMockRes(),
    );
    expect(fromMock.mock.calls.length).toBeGreaterThan(
      queryCountBeforeOldestDateRetry,
    );
    expect(route.getStartChartCacheDiagnostics().responseEntries).toBe(64);
  });

  it("reports games-remaining failures without coercing weekly volume to zero", async () => {
    const defaultImplementation = fromMock.getMockImplementation();
    let gamesQueryCount = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "games") {
        gamesQueryCount += 1;
        return createQueryBuilder(() =>
          gamesQueryCount === 1
            ? {
                data: [
                  {
                    id: 1001,
                    date: "2026-02-07",
                    homeTeamId: 10,
                    awayTeamId: 8,
                  },
                ],
                error: null,
              }
            : { data: [], error: { message: "fixture week query failed" } },
        );
      }
      return defaultImplementation!(table);
    });

    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.sourceStatus.gamesRemaining).toMatchObject({
      state: "error",
      affectsRanking: false,
      date: null,
    });
    expect(
      res.body.players.every((row: any) => row.games_remaining_week === null),
    ).toBe(true);
  });

  it("preserves missing weekly-volume rows as null after a successful query", async () => {
    const defaultImplementation = fromMock.getMockImplementation();
    let gamesQueryCount = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "games") {
        gamesQueryCount += 1;
        return createQueryBuilder(() =>
          gamesQueryCount === 1
            ? {
                data: [
                  {
                    id: 1001,
                    date: "2026-02-07",
                    homeTeamId: 10,
                    awayTeamId: 8,
                  },
                ],
                error: null,
              }
            : { data: [], error: null },
        );
      }
      return defaultImplementation!(table);
    });

    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-07" } } as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.sourceStatus.gamesRemaining).toMatchObject({
      state: "missing",
      affectsRanking: false,
      date: null,
    });
    expect(
      res.body.players.every((row: any) => row.games_remaining_week === null),
    ).toBe(true);
  });

  it.each([
    [{ date: "2026-02-30" }, 400, "invalid_parameter", "date"],
    [
      { date: "2026-02-07", position: "F" },
      400,
      "invalid_parameter",
      "position",
    ],
    [
      { date: "2026-02-07", mode: "categories" },
      422,
      "control_unavailable",
      "mode",
    ],
    [{ date: "2026-02-07", tau: "0.5" }, 422, "control_unavailable", "tau"],
    [
      { date: "2026-02-07", model_version: "v1" },
      422,
      "control_unavailable",
      "model_version",
    ],
    [
      { date: "2026-02-07", page_size: "201" },
      400,
      "invalid_parameter",
      "page_size",
    ],
    [{ date: ["2026-02-07", "2026-02-08"] }, 400, "invalid_parameter", "date"],
  ])(
    "rejects invalid or unavailable controls with a structured response",
    async (query, status, code, field) => {
      vi.resetModules();
      const handler = (await import("../../../../pages/api/v1/start-chart"))
        .default;
      const res = createMockRes();

      await handler({ method: "GET", query } as any, res);

      expect(res.statusCode).toBe(status);
      expect(res.body).toMatchObject({
        error: { code, field },
      });
      expect(fromMock).not.toHaveBeenCalled();
    },
  );

  it("filters and paginates deterministically without changing canonical model ownership", async () => {
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();

    await handler(
      {
        method: "GET",
        query: {
          date: "2026-02-07",
          position: "G",
          page: "1",
          page_size: "1",
          mode: "points",
          profile: "fhfh-default-skater-v1",
          model_version: "latest",
        },
      } as any,
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.request).toEqual({
      mode: "points",
      profile: "fhfh-default-skater-v1",
      position: "G",
      modelVersion: "latest",
    });
    expect(res.body.pagination).toEqual({
      page: 1,
      pageSize: 1,
      totalPlayers: 1,
      totalPages: 1,
    });
    expect(res.body.players).toHaveLength(1);
    expect(res.body.players[0]).toMatchObject({
      player_id: 9001,
      positions: ["G"],
    });
  });

  it("returns a stable public error when a dependency fails", async () => {
    const internalDetail =
      "private_relation failed with Bearer internal-service-token";
    getSeasonForDateMock.mockRejectedValue(new Error(internalDetail));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    vi.resetModules();
    const handler = (await import("../../../../pages/api/v1/start-chart"))
      .default;
    const res = createMockRes();

    await handler({ method: "GET", query: { date: "2026-02-08" } } as any, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: "START_CHART_UNAVAILABLE" });
    expect(JSON.stringify(res.body)).not.toContain(internalDetail);
    consoleError.mockRestore();
  });
});
