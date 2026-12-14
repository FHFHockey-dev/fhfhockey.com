import { beforeEach, describe, expect, it, vi } from "vitest";
import { completeRankingMarkers, createFakeSupabase } from "./__acceptance__/fakeSupabase";

type QueryState = {
  table: string;
  selectFields: string | null;
  filters: Record<string, unknown>;
  rangeFrom: number | null;
  rangeTo: number | null;
};

const { queryCalls, scenario, supabaseMock } = vi.hoisted(() => {
  const queryCalls: QueryState[] = [];
  const scenario = {
    entityRows: [] as Array<Record<string, unknown>>,
    compositeRows: [] as Array<Record<string, unknown>>,
    publications: [] as Array<Record<string, unknown>>,
    paginatedRows: [] as Array<Record<string, unknown>>,
    rollingFailures: 0,
  };

  function buildRollingRow(playerId: number, overrides: Record<string, unknown> = {}) {
    return {
      player_id: playerId,
      season: 20252026,
      strength_state: "all",
      team_id: 10,
      line_combo_group: "forward",
      line_combo_slot: 1,
      pp_unit: null,
      games_played: 5,
      season_games_played: 5,
      toi_seconds_total_last5: 600,
      ...overrides,
    };
  }

  function requestedDates(state: QueryState) {
    const value = state.filters.game_date;
    return Array.isArray(value) ? value : value == null ? [] : [value];
  }

  // L6 window-count support mirroring each fixture row's own window: the
  // fixture's games_played are the window's appearances.
  function supportRowsFor(state: QueryState) {
    const failures = scenario.rollingFailures;
    scenario.rollingFailures = 0;
    const rolling = resolveQuery({
      ...state,
      table: "rolling_player_game_metrics",
      selectFields: "player_id,game_date,game_id,games_played,season_games_played,fixture_window_ratio,fixture_support",
    });
    scenario.rollingFailures = failures;
    return (rolling.data ?? []).map((row: Record<string, unknown>) => {
      const games = Number(row.games_played ?? row.season_games_played ?? 0);
      const window = (size: number) => {
        const count = Math.min(size, Number.isFinite(games) ? games : 0);
        return {
          appearances: count,
          gameIds: Array.from({ length: count }, (_, index) => 2025020001 + index),
          gameDates: Array.from({ length: count }, () => String(row.game_date)),
          ratio: (row.fixture_window_ratio as Record<string, unknown> | undefined) ?? {},
          secondary: {},
        };
      };
      if (row.fixture_support) {
        return {
          player_id: row.player_id, game_date: row.game_date, game_id: row.game_id ?? null,
          windowCountSupport: row.fixture_support,
        };
      }
      return {
        player_id: row.player_id, game_date: row.game_date, game_id: row.game_id ?? null,
        windowCountSupport: {
          version: "rolling-player-window-counts-v1", strengthState: state.filters.strength_state,
          anchor: { gameId: null, gameDate: row.game_date, season: 20252026 },
          selection: "chronological_appearances_in_strength_state",
          game: { appeared: true, ratio: {}, additive: {} },
          windows: { last5: window(5), last10: window(10), last20: window(20) },
        },
      };
    });
  }

  function resolveQuery(state: QueryState): { data: any; error: any } {
    if (state.table === "rolling_player_metric_support_payloads") {
      return { data: supportRowsFor(state), error: null };
    }
    if (state.table === "ranking_publications") {
      return { data: scenario.publications.filter(row => Object.entries(state.filters).every(([key, value]) =>
        key === "snapshot_date" ? String(row[key]) <= String(value) : row[key] === value)), error: null };
    }
    if (state.table === "skater_composite_ratings") {
      return { data: scenario.compositeRows, error: null };
    }
    const requestedMetricKeys = Array.isArray(state.filters.metric_key)
      ? state.filters.metric_key
      : state.filters.metric_key == null
        ? null
        : [state.filters.metric_key];
    const matchingEntityRows = scenario.entityRows.filter(
      (row) =>
        row.metric_key == null ||
        requestedMetricKeys == null ||
        requestedMetricKeys.includes(row.metric_key),
    );
    if (
      state.table === "entity_metric_rankings" &&
      state.selectFields === "snapshot_date"
    ) {
      return {
        data:
          matchingEntityRows.length > 0
            ? [{ snapshot_date: "2026-04-16" }]
            : [],
        error: null,
      };
    }

    if (state.table === "entity_metric_rankings") {
      const from = state.rangeFrom ?? 0;
      const to = state.rangeTo ?? matchingEntityRows.length - 1;
      return {
        data: matchingEntityRows.slice(from, to + 1),
        error: null,
      };
    }

    if (state.table === "games") {
      if (scenario.paginatedRows.length) {
        const dates = [...new Set(scenario.paginatedRows.map(row => row.game_date))].sort().reverse();
        return { data: dates.map(date => ({ date })), error: null };
      }
      return {
        data: [
          { date: "2026-04-16" },
          { date: "2026-04-16" },
          { date: "2026-04-11" },
        ],
        error: null,
      };
    }

    if (
      state.table === "rolling_player_game_metrics" &&
      state.selectFields === "game_date"
    ) {
      return {
        data: [{ game_date: "2026-04-16" }],
        error: null,
      };
    }

    if (state.table === "rolling_player_game_metrics") {
      if (scenario.rollingFailures > 0) {
        scenario.rollingFailures -= 1;
        return { data: null, error: { code: "57014", message: "rolling read timed out" } };
      }
      const dates = requestedDates(state);
      if (scenario.paginatedRows.length) {
        const ids = state.filters.player_id;
        const rows = scenario.paginatedRows.filter(row =>
          dates.includes(row.game_date) && (!Array.isArray(ids) || ids.includes(row.player_id)),
        );
        const from = state.rangeFrom ?? 0;
        const to = state.rangeTo ?? rows.length - 1;
        return {
          data: rows.slice(from, to + 1).map(row =>
            Object.fromEntries((state.selectFields ?? "").split(",").map(field => [field, row[field]])),
          ),
          error: null,
        };
      }

      const baseRow = buildRollingRow(1);
      if (dates.includes("2026-04-16")) {
        return {
          data: [
            {
              ...baseRow,
              game_date: "2026-04-16",
              updated_at: "2026-04-16T06:00:00.000Z",
              ixg_per_60_last5: null,
              ixg_per_60_total_last5: null,
            },
          ],
          error: null,
        };
      }

      if (!dates.includes("2026-04-11")) return { data: [], error: null };
      return {
        data: [
          {
            ...baseRow,
            game_date: "2026-04-11",
            updated_at: "2026-04-11T06:00:00.000Z",
            ixg_per_60_last5: 3,
            ixg_per_60_total_last5: 0.5,
          },
        ],
        error: null,
      };
    }

    if (state.table === "players") {
      return {
        data: [{ id: 1, fullName: "Fallback Skater", position: "C", team_id: 10 }],
        error: null,
      };
    }

    if (state.table === "teams") {
      return {
        data: [{ id: 10, abbreviation: "TST", name: "Test Team" }],
        error: null,
      };
    }

    return { data: [], error: null };
  }

  function createQuery(table: string) {
    const state: QueryState = {
      table,
      selectFields: null,
      filters: {},
      rangeFrom: null,
      rangeTo: null,
    };
    queryCalls.push(state);

    const query = {
      select(fields: string) {
        state.selectFields = fields;
        return query;
      },
      eq(key: string, value: unknown) {
        state.filters[key] = value;
        return query;
      },
      lte(key: string, value: unknown) {
        state.filters[key] = value;
        return query;
      },
      order() {
        return query;
      },
      limit() {
        return Promise.resolve(resolveQuery(state));
      },
      range(from: number, to: number) {
        state.rangeFrom = from;
        state.rangeTo = to;
        return Promise.resolve(resolveQuery(state));
      },
      in(key: string, value: unknown) {
        state.filters[key] = value;
        return query;
      },
    };

    return query;
  }

  return {
    queryCalls,
    scenario,
    supabaseMock: {
      from: vi.fn((table: string) => createQuery(table)),
      rpc: vi.fn(),
    },
  };
});

vi.mock("lib/supabase/server", () => ({
  default: supabaseMock,
}));

import {
  buildContextualRankingSnapshotRowsByMetric,
  buildContextualRankingsSurface,
  buildContextualRankingsSurfaces,
  buildSnapshotFirstContextualRankingsSurface,
  clearContextualRankingsQueryCachesForTests,
} from "./rankingQueries";
import { clearEntityMetricRankingReaderCachesForTests } from "./entityMetricRankingReader";
import rankingsHandler from "../../pages/api/v1/contextual-rankings";
import matrixHandler from "../../pages/api/v1/contextual-rankings/matrix";
import { clearPlayerMatrixSurfaceCachesForTests } from "./playerMatrix";

describe("rankingQueries", () => {
  beforeEach(() => {
    queryCalls.length = 0;
    scenario.entityRows = [];
    scenario.compositeRows = [];
    scenario.publications = [];
    supabaseMock.rpc.mockImplementation((name, args) => createFakeSupabase({
      tables: { ranking_publications: scenario.publications }, calls: [],
    }).rpc(name, args));
    scenario.paginatedRows = [];
    scenario.rollingFailures = 0;
    clearContextualRankingsQueryCachesForTests();
    clearEntityMetricRankingReaderCachesForTests();
    clearPlayerMatrixSurfaceCachesForTests();
    supabaseMock.from.mockClear();
  });

  it.each(
    (["all", "ev", "pp", "pk"] as const).flatMap(strength =>
      [false, true].map(mixed => ({ strength, mixed })),
    ),
  )("marks unsupported snapshot metrics unavailable at $strength strength (mixed=$mixed)", async ({ strength, mixed }) => {
    scenario.paginatedRows = [{
      player_id: 1, season: 20252026, strength_state: strength, team_id: 10,
      game_date: "2026-04-16", updated_at: "2026-04-16T06:00:00.000Z",
      games_played: 5, toi_seconds_total_last5: 1800,
      points_total_last5: 2, oi_xga_total_last5: 1, oi_xgf_total_last5: 3,
    }];
    const request = {
      entity: "skaters", season: 20252026, asOfDate: "2026-04-16", window: "last5",
      position: "all", deployment: "all", strength, metric: "points_per_60",
      minGp: 1, minToiSeconds: 300, teamId: null, peerGroupType: "all_skaters",
      sort: "percentile", direction: "desc", limit: null, entityIds: null,
    } as const;
    const snapshots = await buildContextualRankingSnapshotRowsByMetric(request, mixed
      ? ["points_per_60", "xga_per_60", "on_ice_xgf_percentage", "rel_5v5_gf_percentage"]
      : ["xga_per_60"]);
    for (const metricKey of mixed
      ? ["xga_per_60", "on_ice_xgf_percentage", "rel_5v5_gf_percentage"] as const
      : ["xga_per_60"] as const) {
      expect(snapshots.get(metricKey)).toMatchObject({
        metricKey, request: { ...request, metric: metricKey }, rankedRows: [],
        snapshotDate: null, snapshotUpdatedAt: null, latestAvailableSnapshotDate: null,
        snapshotSelectionReason: "metric_unavailable", unavailable: true,
        message: "Requested metric is not available from current verified data.",
      });
    }
    if (mixed) {
      const points = snapshots.get("points_per_60")!;
      expect(points).toMatchObject({
        unavailable: false, snapshotDate: "2026-04-16",
        snapshotUpdatedAt: "2026-04-16T06:00:00.000Z",
        latestAvailableSnapshotDate: "2026-04-16", snapshotSelectionReason: "latest_available",
        message: null,
      });
      expect(points.rankedRows).toHaveLength(1);
      expect(points.rankedRows[0]).toMatchObject({ calculatedRawValue: 4, rawRank: 1, percentile: 50, qualifiedPeerCount: 1 });
    } else {
      expect(queryCalls).toHaveLength(0);
    }
  });

  it("preserves supported 5v5 snapshot metrics in a mixed batch with a planned metric", async () => {
    scenario.paginatedRows = [{
      player_id: 1, season: 20252026, strength_state: "5v5", team_id: 10,
      game_date: "2026-04-16", updated_at: "2026-04-16T06:00:00.000Z",
      games_played: 5, toi_seconds_total_last5: 1800,
      points_total_last5: 2, oi_xga_total_last5: 1, oi_xgf_total_last5: 3,
    }];
    const snapshots = await buildContextualRankingSnapshotRowsByMetric({
      entity: "skaters", season: 20252026, asOfDate: "2026-04-16", window: "last5",
      position: "all", deployment: "all", strength: "5v5", metric: "points_per_60",
      minGp: 1, minToiSeconds: 300, teamId: null, peerGroupType: "all_skaters",
      sort: "percentile", direction: "desc", limit: null, entityIds: null,
    }, ["points_per_60", "xga_per_60", "on_ice_xgf_percentage", "rel_5v5_gf_percentage"]);
    for (const [metricKey, value] of [["points_per_60", 4], ["xga_per_60", 2], ["on_ice_xgf_percentage", 75]] as const) {
      const snapshot = snapshots.get(metricKey)!;
      expect(snapshot).toMatchObject({
        unavailable: false, snapshotDate: "2026-04-16",
        snapshotSelectionReason: "latest_available", message: null,
      });
      expect(snapshot.rankedRows).toHaveLength(1);
      expect(snapshot.rankedRows[0]).toMatchObject({ calculatedRawValue: value, rawRank: 1, percentile: 50, qualifiedPeerCount: 1 });
    }
    expect(snapshots.get("rel_5v5_gf_percentage")).toMatchObject({
      unavailable: true, snapshotDate: null, snapshotUpdatedAt: null,
      latestAvailableSnapshotDate: null, snapshotSelectionReason: "metric_unavailable", rankedRows: [],
    });
  });

  it.each([
    { gamesPlayed: null, toiSeconds: 600, meets: false },
    { gamesPlayed: 5, toiSeconds: null, meets: false },
    { gamesPlayed: 1, toiSeconds: 600, meets: false },
    { gamesPlayed: 5, toiSeconds: 299, meets: false },
    { gamesPlayed: 3, toiSeconds: 300, meets: true },
  ])("validates snapshot sample minimums through the serving route: %j", async ({ gamesPlayed, toiSeconds, meets }) => {
    scenario.entityRows = [{
      entity_type: "skater", entity_id: 1, team_id: 10, season_id: 20252026,
      snapshot_date: "2026-04-16", window_type: "season", window_size: 0,
      strength_state: "5v5", metric_key: "sog_per_60", peer_group_type: "all_skaters", peer_group_key: "all",
      raw_value: 9.2, raw_rank: 1, percentile: 100, qualified_peer_count: 10,
      minimum_sample_met: true, sample_confidence: "high", games_played: gamesPlayed, toi_seconds: toiSeconds,
      tags: [], explanation_items: ["Rank 1 of 10."], provenance: {},
    }];
    const res: any = { statusCode: 200, body: null, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; return this; } };
    await rankingsHandler({ method: "GET", query: { season: "20252026", strength: "5v5", metric: "sog_per_60", min_gp: "3", min_toi: "300" } } as any, res);
    expect(res.statusCode).toBe(200);
    const row = res.body.rankings[0];
    expect(row.sample).toMatchObject({ gamesPlayed, toiSeconds, minimumSampleMet: meets, confidence: meets ? "medium" : "low" });
    expect(row.metric.rawRank).toBe(meets ? 1 : null);
    expect(row.metric.percentile).toBe(meets ? 50 : null);
    expect(row.warnings.includes("sample_below_minimum")).toBe(!meets);
    expect(row.explanationItems).toEqual(meets ? [
      "Rank 1 of 1 in all_skaters:all.",
      "Mid-rank percentile 50.0 among qualified peers after metric directionality is applied (ties share the mid-rank).",
    ] : ["Sample unavailable or below selected minimums; rank and percentile unavailable."]);
    const matrixQuery = { season: "20252026", strength: "5v5", sort_metric: "sog_per_60", min_gp: "3", min_toi: "300" };
    await matrixHandler({ method: "GET", query: matrixQuery } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.rows[0].sample).toMatchObject({ gamesPlayed, toiSeconds, minimumSampleMet: meets });
    expect(res.body.rows[0].metrics.sog_per_60.rank).toBe(meets ? 1 : null);
    await matrixHandler({ method: "GET", query: { ...matrixQuery, sample_confidence: "medium_plus" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.rows).toHaveLength(meets ? 1 : 0);
  });

  it.each([
    { gamesPlayed: null, toiSeconds: 600, meets: false },
    { gamesPlayed: 1, toiSeconds: null, meets: false },
    { gamesPlayed: 1, toiSeconds: 599, meets: false },
    { gamesPlayed: 1, toiSeconds: 600, meets: true },
  ])("applies MCM minimums through the matrix serving route: %j", async ({ gamesPlayed, toiSeconds, meets }) => {
    scenario.publications = completeRankingMarkers(20252026, "2026-04-16", 1, "all");
    scenario.entityRows = [{
      entity_type: "skater", entity_id: 1, team_id: 10, season_id: 20252026,
      snapshot_date: "2026-04-16", window_type: "season", window_size: 0,
      strength_state: "all", metric_key: "points_per_60", peer_group_type: "all_skaters", peer_group_key: "all",
      raw_value: 9.2, raw_rank: 1, percentile: 100, qualified_peer_count: 10,
      minimum_sample_met: true, sample_confidence: "high", games_played: gamesPlayed, toi_seconds: toiSeconds,
      tags: [], explanation_items: [], provenance: {},
    }];
    scenario.compositeRows = [{
      player_id: 1, snapshot_date: "2026-04-16", mcm_score: 88.6,
      methodology_version: "contextual_composites_v1",
    }];
    const res: any = { statusCode: 200, body: null, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; return this; } };
    // Explicit 1 GP (F11: an omitted min_gp now uses the 10-GP season floor),
    // so this case keeps testing the MCM TOI minimum.
    const query = { season: "20252026", strength: "all", sort_metric: "mcm_score", min_gp: "1" };
    await matrixHandler({ method: "GET", query } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.rows[0].sample).toMatchObject({ gamesPlayed, toiSeconds, minimumSampleMet: meets, confidence: meets ? "medium" : "low" });
    // Decision 74: the score (88.6) is not a percentile; a sole qualified
    // player has the cohort mid-rank percentile 50.
    expect(res.body.rows[0].metrics.mcm_score).toMatchObject({ rawValue: 88.6, percentile: meets ? 50 : null, sampleConfidence: meets ? "medium" : "low" });
    expect(res.body.rows[0].sort).toMatchObject({ rank: meets ? 1 : null, percentile: meets ? 50 : null, score: meets ? 88.6 : null });
    await matrixHandler({ method: "GET", query: { ...query, sample_confidence: "medium_plus" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.rows).toHaveLength(meets ? 1 : 0);
  });

  it("uses entity_metric_rankings for Metric Explorer when durable rows exist", async () => {
    scenario.entityRows = [
      {
        entity_type: "skater",
        entity_id: 1,
        team_id: 10,
        season_id: 20252026,
        snapshot_date: "2026-04-16",
        window_type: "season",
        window_size: 0,
        window_semantics: "season_to_date",
        strength_state: "5v5",
        metric_key: "sog_per_60",
        peer_group_type: "all_skaters",
        peer_group_key: "all",
        position_group: "forward",
        deployment_bucket: "L1",
        raw_value: 9.2,
        normalized_value: 9.2,
        raw_rank: 1,
        percentile: 100,
        qualified_peer_count: 1,
        minimum_sample_met: true,
        sample_confidence: "high",
        games_played: 10,
        toi_seconds: 6000,
        tags: ["L1"],
        explanation_items: ["Rank 1 of 1 in all_skaters:all."],
        provenance: {},
        methodology_version: "contextual_rankings_v1",
        created_at: "2026-04-16T06:00:00.000Z",
        updated_at: "2026-04-16T06:00:00.000Z",
      },
    ];

    const response = await buildSnapshotFirstContextualRankingsSurface({
      entity: "skaters",
      season: 20252026,
      asOfDate: null,
      window: "season",
      position: "all",
      deployment: "all",
      strength: "5v5",
      metric: "sog_per_60",
      minGp: null,
      minToiSeconds: null,
      peerGroupType: "all_skaters",
      sort: "percentile",
      direction: "desc",
      limit: 100,
      teamId: null,
      entityIds: null,
    });

    expect(response.meta).toMatchObject({
      sourceTable: "entity_metric_rankings",
      sourceTables: ["entity_metric_rankings"],
      rankingSource: "entity_metric_rankings",
      rankingSourcePreference: "entity_metric_rankings",
      rankingSourceFallbackReason: null,
      snapshotDate: "2026-04-16",
      rowCount: 1,
    });
    expect(response.rankings[0]).toMatchObject({
      entity: { id: 1, name: "Fallback Skater" },
      metric: {
        key: "sog_per_60",
        value: 9.2,
        rawRank: 1,
        percentile: 50,
      },
    });
    expect(
      queryCalls.some(
        (call) =>
          call.table === "rolling_player_game_metrics" &&
          call.selectFields !== "game_date",
      ),
    ).toBe(false);
  });

  it("uses entity_metric_rankings for another common Metric Explorer metric", async () => {
    scenario.entityRows = [
      {
        entity_type: "skater",
        entity_id: 1,
        team_id: 10,
        season_id: 20252026,
        snapshot_date: "2026-04-16",
        window_type: "season",
        window_size: 0,
        window_semantics: "season_to_date",
        strength_state: "5v5",
        metric_key: "points_per_60",
        peer_group_type: "all_skaters",
        peer_group_key: "all",
        position_group: "forward",
        deployment_bucket: "L1",
        raw_value: 3.1,
        normalized_value: 3.1,
        raw_rank: 2,
        percentile: 96,
        qualified_peer_count: 50,
        minimum_sample_met: true,
        sample_confidence: "high",
        games_played: 10,
        toi_seconds: 6000,
        tags: ["L1"],
        explanation_items: ["Rank 2 of 50 in all_skaters:all."],
        provenance: {},
        methodology_version: "contextual_rankings_v1",
        created_at: "2026-04-16T06:00:00.000Z",
        updated_at: "2026-04-16T06:00:00.000Z",
      },
    ];

    const response = await buildSnapshotFirstContextualRankingsSurface({
      entity: "skaters",
      season: 20252026,
      asOfDate: null,
      window: "season",
      position: "all",
      deployment: "all",
      strength: "5v5",
      metric: "points_per_60",
      minGp: null,
      minToiSeconds: null,
      peerGroupType: "all_skaters",
      sort: "percentile",
      direction: "desc",
      limit: 100,
      teamId: null,
      entityIds: null,
    });

    expect(response.meta).toMatchObject({
      sourceTable: "entity_metric_rankings",
      rankingSource: "entity_metric_rankings",
      rankingSourceFallbackReason: null,
      rowCount: 1,
    });
    expect(response.rankings[0]?.metric).toMatchObject({
      key: "points_per_60",
      value: 3.1,
      rawRank: 1,
      percentile: 50,
      qualifiedPeerCount: 1,
    });
  });

  it("falls back to rolling Metric Explorer rankings when durable snapshots are empty", async () => {
    const response = await buildSnapshotFirstContextualRankingsSurface({
      entity: "skaters",
      season: 20252026,
      asOfDate: null,
      window: "last5",
      position: "all",
      deployment: "all",
      strength: "all",
      metric: "ixg_per_60",
      minGp: null,
      minToiSeconds: null,
      peerGroupType: "all_skaters",
      sort: "percentile",
      direction: "desc",
      limit: 100,
      teamId: null,
      entityIds: null,
    });

    expect(response.meta).toMatchObject({
      sourceTable: "rolling_player_game_metrics",
      sourceTables: ["rolling_player_game_metrics"],
      rankingSource: "fallback_rolling_player_game_metrics",
      rankingSourcePreference: "entity_metric_rankings",
      rankingSourceFallbackReason:
        "No entity_metric_rankings snapshot rows matched the request.",
      snapshotDate: "2026-04-11",
    });
    expect(response.rankings).toHaveLength(1);
  });

  it("falls back from a null-only latest snapshot to the latest calculable metric snapshot", async () => {
    const request = {
      entity: "skaters",
      season: 20252026,
      asOfDate: null,
      window: "last5",
      position: "all",
      deployment: "all",
      strength: "all",
      metric: "ixg_per_60",
      minGp: null,
      minToiSeconds: null,
      peerGroupType: "all_skaters",
      sort: "percentile",
      direction: "desc",
      limit: 100,
      teamId: null,
      entityIds: null,
    } as const;
    scenario.rollingFailures = 1;
    const failures = await Promise.allSettled([
      buildContextualRankingsSurface(request),
      buildContextualRankingsSurface({ ...request, teamId: 999 }),
    ]);
    for (const failure of failures) {
      expect(failure.status).toBe("rejected");
      if (failure.status === "rejected") expect(failure.reason).toMatchObject({ code: "57014" });
    }
    queryCalls.length = 0;
    const [response, filteredResponse] = await Promise.all([
      buildContextualRankingsSurface(request),
      buildContextualRankingsSurface({ ...request, teamId: 999 }),
    ]);

    expect(response.meta.latestAvailableSnapshotDate).toBe("2026-04-16");
    expect(response.meta.snapshotDate).toBe("2026-04-11");
    expect(response.rankings[0].sourceSnapshot).toEqual({ date: "2026-04-11", updatedAt: "2026-04-11T06:00:00.000Z" });
    expect(response.meta.snapshotSelectionReason).toBe(
      "latest_calculable_metric",
    );
    expect(response.meta.message).toMatch(/latest calculable ixg_per_60/);
    expect(response.rankings).toHaveLength(1);
    expect(response.rankings[0]?.metric.value).toBe(3);
    expect(filteredResponse.rankings).toHaveLength(0);
    expect(
      queryCalls.filter(
        (call) =>
          call.table === "rolling_player_game_metrics" &&
          call.selectFields !== "game_date",
      ).map((call) => call.filters.game_date),
    ).toEqual(["2026-04-16", "2026-04-11", "2026-04-11"]);
  });

  it.each(["season", "last5", "last10", "last20"] as const)("reads PP numerator and denominator fields for the %s window", async (window) => {
    scenario.paginatedRows = [
      { points: 2, toi: 600 }, { points: 0, toi: 600 },
      { points: null, toi: 600 }, { points: 2, toi: null },
      { points: 2, toi: 0 }, { points: 2, toi: 599 },
    ].map(({ points, toi }, index) => ({
      player_id: index + 1, season: 20252026, strength_state: "all", team_id: 10,
      game_date: "2026-04-16", updated_at: "2026-04-16T06:00:00.000Z",
      games_played: 5, season_games_played: 5, toi_seconds_avg_season: 1000,
      pp_points_avg_season: points == null ? null : points / 5,
      pp_toi_seconds_avg_season: toi == null ? null : toi / 5,
      [`pp_points_total_${window}`]: points, [`pp_toi_seconds_total_${window}`]: toi,
    }));
    const response = await buildContextualRankingsSurface({
      entity: "skaters", season: 20252026, asOfDate: "2026-04-16", window,
      position: "all", deployment: "all", strength: "all", metric: "pp_points_per_60",
      minGp: 1, minToiSeconds: 600, peerGroupType: "all_skaters", sort: "percentile",
      direction: "desc", limit: 100, teamId: null, entityIds: null,
    });
    expect(response.meta.unavailable).toBe(false);
    const rows = new Map(response.rankings.map(row => [row.entity.id, row]));
    expect(rows.get(1)?.metric.value).toBe(12);
    expect(rows.get(2)?.metric.value).toBe(0);
    expect(rows.get(1)?.sample).toMatchObject({ toiSeconds: 600, minimumSampleMet: true });
    expect(rows.get(2)?.sample.minimumSampleMet).toBe(true);
    for (const id of [3, 4, 5]) expect(rows.get(id)?.metric.value).toBeNull();
    expect(rows.get(6)?.metric.value).toBeCloseTo(12.020033, 5);
    expect(rows.get(6)?.sample).toMatchObject({ toiSeconds: 599, minimumSampleMet: false });
    expect(rows.get(6)?.metric.percentile).toBeNull();
  });

  it("serves last-20 GAx in goals from L6 window counts, not per-60 alias differences (W2-P0-11)", async () => {
    scenario.paginatedRows = [{
      player_id: 1, season: 20252026, strength_state: "all", team_id: 10,
      game_date: "2026-04-16", updated_at: "2026-04-16T06:00:00.000Z",
      games_played: 20, season_games_played: 20, toi_seconds_total_last20: 18000,
      // Rate aliases: 1.2 − 0.8 = 0.4 is the defect's answer.
      goals_per_60_total_last20: 1.2, ixg_per_60_total_last20: 0.8,
      fixture_window_ratio: { goals_per_60: [6, 18000, 20], ixg_per_60: [4, 18000, 20] },
    }];
    const base = {
      entity: "skaters", season: 20252026, asOfDate: "2026-04-16", window: "last20",
      position: "all", deployment: "all", strength: "all",
      minGp: 1, minToiSeconds: 600, peerGroupType: "all_skaters", sort: "percentile",
      direction: "desc", limit: 100, teamId: null, entityIds: null,
    } as const;
    const gax = await buildContextualRankingsSurface({ ...base, metric: "goals_above_expected" });
    expect(gax.rankings[0]?.metric.value).toBe(2);
    expect(gax.rankings[0]?.sample).toMatchObject({ gamesPlayed: 20, minimumSampleMet: true });
    const perSixty = await buildContextualRankingsSurface({ ...base, metric: "goals_above_expected_per_60" });
    expect(perSixty.rankings[0]?.metric.value).toBe(0.4);
  });

  it("serves last-20 for the current season by default and the cross-season view only when asked (decision 103)", async () => {
    // Five 2024-25 games and fifteen 2025-26 games in the cross-season window.
    const ids = [
      ...Array.from({ length: 5 }, (_, i) => 2024021200 + i),
      ...Array.from({ length: 15 }, (_, i) => 2025020001 + i),
    ];
    const ratioWindow = (gameIds: number[], goals: number, toi: number) => ({
      appearances: gameIds.length, gameIds, gameDates: gameIds.map(() => "2026-04-16"),
      ratio: { goals_per_60: [goals, toi, gameIds.length] }, secondary: {},
    });
    scenario.paginatedRows = [{
      player_id: 1, season: 20252026, strength_state: "all", team_id: 10,
      game_date: "2026-04-16", updated_at: "2026-04-16T06:00:00.000Z",
      games_played: 15, season_games_played: 15,
      goals_per_60_last20: 1.6, toi_seconds_total_last20: 18000,
      fixture_support: {
        version: "rolling-player-window-counts-v1", strengthState: "all",
        anchor: { gameId: 2025020015, gameDate: "2026-04-16", season: 20252026 },
        selection: "chronological_appearances_in_strength_state",
        game: { appeared: true, ratio: {}, additive: {} },
        windows: {
          last5: ratioWindow(ids.slice(15), 2, 4500),
          last10: ratioWindow(ids.slice(10), 4, 9000),
          last20: ratioWindow(ids, 8, 18000),
        },
        currentSeason: {
          version: "rolling-player-window-counts-current-season-v1", season: 20252026,
          selection: "chronological_appearances_in_strength_state_current_season",
          windows: {
            last5: { requested: 5, ...ratioWindow(ids.slice(15), 2, 4500) },
            last10: { requested: 10, ...ratioWindow(ids.slice(10), 4, 9000) },
            last20: { requested: 20, ...ratioWindow(ids.slice(5), 3, 13500) },
          },
          seasonTotals: { ratio: {}, secondary: {} },
        },
      },
    }];
    const base = {
      entity: "skaters", season: 20252026, asOfDate: "2026-04-16", window: "last20",
      position: "all", deployment: "all", strength: "all", metric: "goals_per_60",
      minGp: 1, minToiSeconds: 600, peerGroupType: "all_skaters", sort: "percentile",
      direction: "desc", limit: 100, teamId: null, entityIds: null,
    } as const;
    const current = await buildContextualRankingsSurface(base);
    // 3 goals over 13,500 s in the 15 current-season games (actual n = 15).
    expect(current.rankings[0]?.metric.value).toBe(0.8);
    expect(current.rankings[0]?.sample).toMatchObject({ gamesPlayed: 15, toiSeconds: 13500 });
    clearContextualRankingsQueryCachesForTests();
    const cross = await buildContextualRankingsSurface({ ...base, windowScope: "cross_season" });
    expect(cross.rankings[0]?.metric.value).toBe(1.6);
    expect(cross.rankings[0]?.sample).toMatchObject({ gamesPlayed: 20, toiSeconds: 18000 });
  });

  it("paginates rolling snapshot rows beyond Supabase's single-page limit", async () => {
    scenario.paginatedRows = Array.from({ length: 1001 }, (_, index) => ({
      player_id: index + 1,
      season: 20252026,
      strength_state: "all",
      team_id: 10,
      line_combo_group: "forward",
      line_combo_slot: 1,
      pp_unit: null,
      games_played: 5,
      season_games_played: 5,
      toi_seconds_total_last5: 600,
      goals_per_60_last5: 6 - index / 1000,
      goals_per_60_total_last5: 1,
      game_date: "2026-04-16",
      updated_at: "2026-04-16T06:00:00.000Z",
    }));

    const response = await buildContextualRankingsSurface({
      entity: "skaters",
      season: 20252026,
      asOfDate: null,
      window: "last5",
      position: "all",
      deployment: "all",
      strength: "all",
      metric: "goals_per_60",
      minGp: null,
      minToiSeconds: null,
      peerGroupType: "all_skaters",
      sort: "raw_rank",
      direction: "asc",
      limit: 2000,
      teamId: null,
      entityIds: null,
    });

    expect(response.meta.snapshotDate).toBe("2026-04-16");
    expect(response.meta.rowCount).toBe(1001);
    expect(response.rankings).toHaveLength(1001);
    expect(
      queryCalls
        .filter(
          (call) =>
            call.table === "rolling_player_game_metrics" &&
            call.selectFields !== "game_date" &&
            call.filters.game_date === "2026-04-16",
        )
        .map((call) => [call.rangeFrom, call.rangeTo]),
    ).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it("uses each player's latest rolling row at or before the snapshot date", async () => {
    scenario.paginatedRows = [
      {
        player_id: 1,
        season: 20252026,
        strength_state: "all",
        team_id: 10,
        line_combo_group: "forward",
        line_combo_slot: 1,
        pp_unit: null,
        games_played: 5,
        season_games_played: 5,
        toi_seconds_total_last5: 600,
        goals_per_60_last5: 1,
        goals_per_60_total_last5: 1,
        game_date: "2026-04-14",
        updated_at: "2026-04-14T06:00:00.000Z",
      },
      {
        player_id: 2,
        season: 20252026,
        strength_state: "all",
        team_id: 10,
        line_combo_group: "forward",
        line_combo_slot: 1,
        pp_unit: null,
        games_played: 5,
        season_games_played: 5,
        toi_seconds_total_last5: 600,
        goals_per_60_last5: 8,
        goals_per_60_total_last5: 8,
        game_date: "2026-04-15",
        updated_at: "2026-04-15T06:00:00.000Z",
      },
      {
        player_id: 1,
        season: 20252026,
        strength_state: "all",
        team_id: 10,
        line_combo_group: "forward",
        line_combo_slot: 1,
        pp_unit: null,
        games_played: 5,
        season_games_played: 5,
        toi_seconds_total_last5: 600,
        goals_per_60_last5: 9,
        goals_per_60_total_last5: 9,
        game_date: "2026-04-16",
        updated_at: "2026-04-16T06:00:00.000Z",
      },
    ];

    const response = await buildContextualRankingsSurface({
      entity: "skaters",
      season: 20252026,
      asOfDate: null,
      window: "last5",
      position: "all",
      deployment: "all",
      strength: "all",
      metric: "goals_per_60",
      minGp: null,
      minToiSeconds: null,
      peerGroupType: "all_skaters",
      sort: "raw_rank",
      direction: "asc",
      limit: 100,
      teamId: null,
      entityIds: null,
    });

    expect(response.meta.snapshotDate).toBe("2026-04-16");
    expect(response.meta.rowCount).toBe(2);
    expect(response.rankings.map((row) => row.entity.id)).toEqual([1, 2]);
    expect(response.rankings.map((row) => row.metric.value)).toEqual([9, 8]);
    expect(queryCalls.filter(call => call.table === "rolling_player_metric_support_payloads")
      .map(call => [call.filters.game_date, call.filters.player_id])).toEqual([
      ["2026-04-16", [1]],
      ["2026-04-15", [2]],
    ]);
  });

  it("ranks an explicitly complete publication cohort without the recent-game/date cap or cache", async () => {
    const makeRow = (player_id: number, game_date: string, goals_per_60_last5: number) => ({
      player_id, season: 20252026, strength_state: "all", team_id: 10,
      game_date, updated_at: `${game_date}T06:00:00.000Z`, games_played: 5,
      season_games_played: 5, toi_seconds_total_last5: 1800,
      goals_per_60_last5, goals_per_60_total_last5: goals_per_60_last5 / 2,
      // Complete-cohort rows come from the source loader with L6 support joined.
      windowCountSupport: {
        version: "rolling-player-window-counts-v1", strengthState: "all",
        anchor: { gameId: null, gameDate: game_date, season: 20252026 },
        selection: "chronological_appearances_in_strength_state",
        game: { appeared: true, ratio: {}, additive: {} },
        windows: Object.fromEntries([5, 10, 20].map((size) => [`last${size}`, {
          appearances: 5, gameIds: [1, 2, 3, 4, 5].map((n) => 2025020000 + n),
          gameDates: Array(5).fill(game_date), ratio: {}, secondary: {},
        }])),
      },
    });
    const request = {
      entity: "skaters", season: 20252026, asOfDate: "2026-04-16", window: "last5",
      position: "all", deployment: "all", strength: "all", metric: "goals_per_60",
      minGp: 1, minToiSeconds: 300, teamId: null, peerGroupType: "all_skaters",
      sort: "percentile", direction: "desc", limit: null, entityIds: null,
    } as const;
    const result = await buildContextualRankingsSurfaces(request, ["goals_per_60"], {
      completeSeasonRows: [makeRow(1, "2026-04-16", 1), makeRow(2, "2025-10-15", 9), makeRow(3, "2026-02-01", 5)] as any,
    });
    const surface = result.get("goals_per_60")!;
    expect(surface.rankings.map((row) => row.entity.id)).toEqual([2, 3, 1]);
    expect(surface.rankings.map((row) => row.metric.percentile)).toEqual([100, 50, 0]);
    expect(surface.rankings[0].sourceSnapshot?.date).toBe("2025-10-15");
    expect(surface.meta.snapshotDate).toBe("2026-04-16");
    expect(queryCalls.some((call) => call.table === "games" || call.table === "rolling_player_game_metrics")).toBe(false);

    const empty = await buildContextualRankingsSurfaces(request, ["goals_per_60"], { completeSeasonRows: [] });
    expect(empty.get("goals_per_60")!.rankings).toEqual([]);
    expect(empty.get("goals_per_60")!.meta.snapshotDate).toBeNull();
    expect(queryCalls.some((call) => call.table === "games" || call.table === "rolling_player_game_metrics")).toBe(false);
  });

});
