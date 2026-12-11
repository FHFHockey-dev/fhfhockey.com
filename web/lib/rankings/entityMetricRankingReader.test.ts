import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

type QueryState = {
  table: string;
  selectFields: string | null;
  filters: Record<string, unknown>;
  rangeFrom: number | null;
  rangeTo: number | null;
  cutoffs: Record<string, unknown>;
  orders: Array<{ key: string; ascending: boolean }>;
  limitCount: number | null;
};

const { queryCalls, scenario, supabaseMock } = vi.hoisted(() => {
  const queryCalls: QueryState[] = [];
  const scenario = {
    rows: null as Array<Record<string, unknown>> | null,
    rollingRows: [] as Array<Record<string, unknown>>,
    supportRows: [] as Array<Record<string, unknown>>,
    players: null as Array<Record<string, unknown>> | null,
    teams: null as Array<Record<string, unknown>> | null,
    composites: null as Array<Record<string, unknown>> | null,
    markers: null as Array<Record<string, unknown>> | null,
    markersError: null as Record<string, unknown> | null,
  };

  function resolveQuery(state: QueryState) {
    if (state.table === "ranking_publications" && scenario.markersError) {
      return { data: null, error: scenario.markersError };
    }
    if (scenario.rows != null) {
      let rows: Array<Record<string, unknown>> = state.table === "entity_metric_rankings" ? scenario.rows
        : state.table === "rolling_player_game_metrics" ? scenario.rollingRows
          : state.table === "rolling_player_metric_support_payloads" ? scenario.supportRows
          : state.table === "games" ? scenario.rollingRows.map(row => ({ date: row.game_date, seasonId: row.season }))
            : state.table === "players" ? scenario.players ?? scenario.rows.map(row => ({ id: row.entity_id, fullName: `Fixture ${row.entity_id}`, position: row.position_group === "defense" ? "D" : "C", team_id: row.team_id }))
              : state.table === "teams" ? scenario.teams ?? [{ id: 10, abbreviation: "TST", name: "Fictional team" }]
                : state.table === "skater_composite_ratings" ? scenario.composites ?? []
                  : state.table === "ranking_publications" ? scenario.markers ?? [] : [];
      rows = rows.filter(row => Object.entries(state.filters).every(([key, value]) =>
        key in state.cutoffs || (Array.isArray(value) ? value.includes(row[key]) : row[key] === value),
      ) && Object.entries(state.cutoffs).every(([key, value]) => String(row[key]) <= String(value)));
      rows = [...rows].sort((left, right) => {
        for (const { key, ascending } of state.orders) {
          const a = left[key] as number | string | null;
          const b = right[key] as number | string | null;
          if (a === b) continue;
          if (a == null) return 1;
          if (b == null) return -1;
          return (a < b ? -1 : 1) * (ascending ? 1 : -1);
        }
        return 0;
      });
      rows = rows.slice(state.rangeFrom ?? 0, state.rangeTo == null ? undefined : state.rangeTo + 1);
      if (state.limitCount != null) rows = rows.slice(0, state.limitCount);
      return { data: rows, error: null };
    }
    if (
      state.table === "entity_metric_rankings" &&
      state.selectFields === "snapshot_date"
    ) {
      return {
        data: [{ snapshot_date: "2026-04-16" }],
        error: null,
      };
    }

    if (state.table === "entity_metric_rankings") {
      return {
        data: [
          {
            entity_type: "skater",
            entity_id: 1,
            team_id: 10,
            season_id: 20252026,
            snapshot_date: "2026-04-16",
            window_type: "last_5",
            window_size: 5,
            window_semantics: "player_last_n_games_played",
            strength_state: "5v5",
            metric_key: "points_per_60",
            peer_group_type: "all_skaters",
            peer_group_key: "all",
            position_group: "forward",
            deployment_bucket: "L1",
            raw_value: 3.2,
            normalized_value: 3.2,
            raw_rank: 1,
            percentile: 100,
            qualified_peer_count: 1,
            minimum_sample_met: true,
            sample_confidence: "high",
            games_played: 5,
            toi_seconds: 600,
            tags: ["L1"],
            explanation_items: ["Rank 1 of 1 in all_skaters:all."],
            provenance: {},
            methodology_version: "contextual_rankings_v1",
            created_at: "2026-04-16T06:00:00.000Z",
            updated_at: "2026-04-16T06:00:00.000Z",
          },
        ],
        error: null,
      };
    }

    if (state.table === "players") {
      return {
        data: [
          {
            id: 1,
            fullName: "Snapshot Skater",
            position: "C",
            team_id: 10,
            image_url: "https://example.test/player.png",
          },
        ],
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
      cutoffs: {},
      orders: [],
      limitCount: null,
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
        state.cutoffs[key] = value;
        return query;
      },
      order(key: string, options?: { ascending?: boolean }) {
        state.orders.push({ key, ascending: options?.ascending ?? true });
        return query;
      },
      limit(count: number) {
        state.limitCount = count;
        return Promise.resolve(resolveQuery(state));
      },
      in(key: string, value: unknown) {
        state.filters[key] = value;
        return query;
      },
      range(from: number, to: number) {
        state.rangeFrom = from;
        state.rangeTo = to;
        return Promise.resolve(resolveQuery(state));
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
  buildEntityMetricRankingSurfaces,
  clearEntityMetricRankingReaderCachesForTests,
} from "./entityMetricRankingReader";
import type { ContextualRankingsRequest } from "./rankingTypes";
import * as rankingCalculator from "./rankingCalculator";
import { buildContextualRankingsSurface, clearContextualRankingsQueryCachesForTests } from "./rankingQueries";
import { DEFAULT_RANKINGS_FILTERS, FANTASY_RANKINGS_PRESET } from "./rankingUrlState";
import { getContextualRankingMetricDefinition, type ContextualRankingMetricKey } from "./metricDefinitions";
import fixture from "./fixtures/rankingsTrust.json";
import { buildContextualRankingsMetadataSurface } from "./rankingMetadata";

function request(overrides: Partial<ContextualRankingsRequest> = {}): ContextualRankingsRequest {
  return {
    entity: "skaters", season: 20252026, asOfDate: "2026-04-16", window: "last5",
    position: "all", deployment: "all", strength: "5v5", metric: "points_per_60",
    minGp: 5, minToiSeconds: 300, teamId: null, peerGroupType: "all_skaters",
    sort: "percentile", direction: "desc", limit: null, entityIds: null, ...overrides,
  };
}

function snapshotRow(id: number, overrides: Record<string, unknown> = {}) {
  return {
    entity_type: "skater", entity_id: id, team_id: 10, season_id: 20252026,
    snapshot_date: "2026-04-16", window_type: "last_5", window_size: 5,
    strength_state: "5v5", metric_key: "points_per_60", peer_group_type: "all_skaters",
    peer_group_key: "all", position_group: "forward", deployment_bucket: "L1",
    raw_value: id === 1 ? 12 : id === 2 ? 4 : 0,
    raw_rank: id, percentile: id === 1 ? 100 : id === 2 ? 50 : 0,
    qualified_peer_count: 3, minimum_sample_met: true, sample_confidence: "high",
    games_played: id === 1 ? 1 : 5, toi_seconds: id === 1 ? 300 : 1800,
    tags: [], explanation_items: ["Stored rank from a different minimum."],
    updated_at: "2026-04-16T06:00:00.000Z", ...overrides,
  };
}

describe("entityMetricRankingReader", () => {
  beforeEach(() => {
    queryCalls.length = 0;
    scenario.rows = null;
    scenario.rollingRows = [];
    scenario.players = null;
    scenario.teams = null;
    scenario.composites = null;
    scenario.markers = null;
    scenario.markersError = null;
    vi.useRealTimers();
    clearEntityMetricRankingReaderCachesForTests();
    clearContextualRankingsQueryCachesForTests();
    supabaseMock.from.mockClear();
    supabaseMock.rpc.mockReset();
  });

  describe("paired rankings + composites publication", () => {
    const seasonRows = (date: string) => [1, 2, 3].map(id => snapshotRow(id, {
      season_id: 20262027, snapshot_date: date, window_type: "season", window_size: 0,
    }));
    const compositeRow = (date: string) => ({
      player_id: 1, season_id: 20262027, snapshot_date: date, window_type: "season", window_size: 0,
      strength_state: "5v5", peer_group_type: "all_skaters", peer_group_key: "all_skaters",
    });
    const seasonRequest = (window: ContextualRankingsRequest["window"] = "season") =>
      request({ season: 20262027, asOfDate: "2026-11-20", window });

    it("keeps serving the last complete pair while composites at the new cutoff are missing", async () => {
      scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-13")];
      scenario.composites = [compositeRow("2026-11-11")];
      const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest(), ["points_per_60"]);
      expect(surfaces.get("points_per_60")?.meta.snapshotDate).toBe("2026-11-11");
    });

    it("moves to the new cutoff once composites at that date are published", async () => {
      scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-13")];
      scenario.composites = [compositeRow("2026-11-11"), compositeRow("2026-11-13")];
      const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest(), ["points_per_60"]);
      expect(surfaces.get("points_per_60")?.meta.snapshotDate).toBe("2026-11-13");
    });

    it("keeps the previous rankings date when composites are published first", async () => {
      scenario.rows = seasonRows("2026-11-11");
      scenario.composites = [compositeRow("2026-11-11"), compositeRow("2026-11-13")];
      const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest(), ["points_per_60"]);
      expect(surfaces.get("points_per_60")?.meta.snapshotDate).toBe("2026-11-11");
    });

    it("applies the same cutoff to last-N windows, which have no composites of their own", async () => {
      scenario.rows = [
        ...seasonRows("2026-11-11").map(row => ({ ...row, window_type: "last_10", window_size: 10 })),
        ...seasonRows("2026-11-13").map(row => ({ ...row, window_type: "last_10", window_size: 10 })),
      ];
      scenario.composites = [compositeRow("2026-11-11")];
      const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest("last10"), ["points_per_60"]);
      expect(surfaces.get("points_per_60")?.meta.snapshotDate).toBe("2026-11-11");
    });

    it("skips a rankings-only date that falls between two composite dates", async () => {
      scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-12")];
      scenario.composites = [compositeRow("2026-11-11"), compositeRow("2026-11-13")];
      const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest(), ["points_per_60"]);
      expect(surfaces.get("points_per_60")?.meta.snapshotDate).toBe("2026-11-11");
    });

    it("keeps the plain latest rankings date when no matching pair exists at all", async () => {
      scenario.rows = seasonRows("2026-11-12");
      scenario.composites = [compositeRow("2026-11-13")];
      const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest(), ["points_per_60"]);
      expect(surfaces.get("points_per_60")?.meta.snapshotDate).toBe("2026-11-12");
    });

    it("reads the composite date once for all metrics of a request", async () => {
      scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-13")].flatMap(row => [
        row, { ...row, metric_key: "goals_per_60" }, { ...row, metric_key: "ixg_per_60" },
      ]);
      scenario.composites = [compositeRow("2026-11-11")];
      const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest(), ["points_per_60", "goals_per_60", "ixg_per_60"]);
      expect([...surfaces.values()].map(surface => surface.meta.snapshotDate)).toEqual(["2026-11-11", "2026-11-11", "2026-11-11"]);
      expect(queryCalls.filter(call => call.table === "skater_composite_ratings")).toHaveLength(1);
    });

    describe("with completion markers", () => {
      const marker = (surface: string, date: string, status: string, window: [string, number] = ["season", 0]) => ({
        surface, season_id: 20262027, snapshot_date: date, strength_state: "5v5",
        min_gp: 1, min_toi_seconds: 300, expected_entities: 3, written_entities: 3, expected_rows: 3, db_written_rows: 3,
        started_at: date + "T01:00:00Z", completed_at: date + "T01:00:00Z",
        window_type: window[0], window_size: window[1], peer_group_type: "all_skaters", peer_group_key: "all", status,
      });
      const pair = (date: string, rankings = "complete", composites = "complete") => [
        ...([["season", 0], ["last_5", 5], ["last_10", 10], ["last_20", 20]] as [string, number][])
          .map((window) => marker("entity_metric_rankings", date, rankings, window)),
        marker("skater_composite_ratings", date, composites),
      ];
      const served = async (window: ContextualRankingsRequest["window"] = "season", metric: ContextualRankingMetricKey = "points_per_60") =>
        (await buildEntityMetricRankingSurfaces(seasonRequest(window), [metric])).get(metric)?.meta.snapshotDate;

      it("reads all four windows and the season composite through catch-up, failure and rollback", async () => {
        const { createFakeSupabase } = await import("./__acceptance__/fakeSupabase");
        supabaseMock.rpc.mockImplementation((name, args) => createFakeSupabase({
          tables: { ranking_publications: scenario.markers ?? [] }, calls: [],
        }).rpc(name, args));
        const { default: matrix } = await import("../../pages/api/v1/contextual-rankings/matrix");
        const { default: comparison } = await import("../../pages/api/v1/contextual-rankings/comparison");
        const { clearPlayerMatrixSurfaceCachesForTests } = await import("./playerMatrix");
        const previous = "2026-11-19";
        const candidate = "2026-11-29";
        const windows = [["season", "season", 0], ["last5", "last_5", 5],
          ["last10", "last_10", 10], ["last20", "last_20", 20]] as const;
        scenario.rows = [previous, candidate].flatMap(date => windows.flatMap(([, type, size]) =>
          seasonRows(date).map(row => ({ ...row, window_type: type, window_size: size }))));
        scenario.composites = [previous, candidate].flatMap(date => [1, 2, 3].map(id =>
          ({ ...compositeRow(date), player_id: id, offense_rating_overall: date === previous ? 40 : 65 })));
        const priorMarkers = pair(previous);
        const nextMarkers = pair(candidate);
        const query = { season: "20262027", strength: "5v5", ranking_source: "entity_metric_rankings",
          sort_metric: "points_per_60", min_gp: "1", min_toi: "300", page_size: "10" };
        const read = async (handler: typeof matrix, params: Record<string, string>) => {
          const res = { status: vi.fn().mockReturnThis(), json: vi.fn(), setHeader: vi.fn() };
          await handler({ method: "GET", query: params } as any, res as any);
          expect(res.status).toHaveBeenCalledWith(200);
          return res.json.mock.calls[0][0];
        };
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
        try {
          const verify = async (expected: string) => {
            for (const [window] of windows) {
              const payload = await read(matrix, { ...query, window });
              expect(payload.meta.snapshotDate).toBe(expected);
              expect(payload.rows.map((row: { entity: { id: number } }) => row.entity.id).sort()).toEqual([1, 2, 3]);
              if (window === "season") {
                for (const row of payload.rows) expect(row.composite).toMatchObject({
                  snapshotDate: expected, offenseRating: expected === previous ? 40 : 65,
                });
              }
            }
            const sideBySide = await read(comparison, { ...query, window: "season", player_ids: "1,2,3" });
            expect(sideBySide.source.snapshotDate).toBe(expected);
            expect(sideBySide.status).toBe("available");
            for (const subject of sideBySide.subjects) expect(subject.row.composite.snapshotDate).toBe(expected);
          };
          const expire = () => vi.setSystemTime(new Date(Date.now() + 31_000));
          scenario.markers = [...priorMarkers, ...nextMarkers.filter(row => row.surface === "entity_metric_rankings")];
          await verify(previous);
          scenario.markers = [...priorMarkers, ...nextMarkers.map(row => row.window_size === 10 ? { ...row, status: "writing" } : row)];
          expire();
          await verify(previous);
          scenario.markers = [...priorMarkers, ...nextMarkers];
          expire();
          await verify(candidate);
          scenario.markers = [...priorMarkers, ...pair(candidate, "complete", "writing")];
          await verify(candidate); // A previously warmed response lives until its TTL.
          expire();
          await verify(previous);
        } finally {
          vi.useRealTimers();
          clearPlayerMatrixSurfaceCachesForTests();
          clearEntityMetricRankingReaderCachesForTests();
        }
      });

      it("serves the newest date where Rankings and composites are both complete", async () => {
        scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-14")];
        scenario.composites = [compositeRow("2026-11-11"), compositeRow("2026-11-14")];
        scenario.markers = [...pair("2026-11-11"), ...pair("2026-11-14")];
        expect(await served()).toBe("2026-11-14");
      });

      it("shares one lookup across metrics for the last complete pair beyond the recent marker page", async () => {
        const accepted = "2026-10-01";
        const metrics: ContextualRankingMetricKey[] = ["points_per_60", "goals_per_60"];
        scenario.rows = metrics.flatMap(metric => seasonRows(accepted).map(row => ({ ...row, metric_key: metric })));
        scenario.composites = [compositeRow(accepted)];
        const partials = Array.from({ length: 41 }, (_, day) =>
          pair(new Date(Date.parse(accepted) + (day + 1) * 86_400_000).toISOString().slice(0, 10),
            "complete", "writing"));
        scenario.markers = [...pair(accepted), ...partials.flat()];
        supabaseMock.rpc.mockResolvedValue({ data: accepted, error: null });
        const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest(), metrics);
        expect(metrics.map(metric => surfaces.get(metric)?.meta.snapshotDate)).toEqual([accepted, accepted]);
        expect(supabaseMock.rpc).toHaveBeenCalledTimes(1);
        expect(supabaseMock.rpc).toHaveBeenCalledWith("latest_ranking_publication_cutoff",
          { p_season: 20262027, p_through: "2026-10-03" });
      });

      it("skips a date whose Rankings rows exist but whose composites are still writing", async () => {
        scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-14")];
        scenario.composites = [compositeRow("2026-11-11"), compositeRow("2026-11-14")];
        scenario.markers = [...pair("2026-11-11"), ...pair("2026-11-14", "complete", "writing")];
        expect(await served()).toBe("2026-11-11");
      });

      it("steps back to the previous pair while a date is being republished", async () => {
        scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-14")];
        scenario.composites = [compositeRow("2026-11-11"), compositeRow("2026-11-14")];
        scenario.markers = [...pair("2026-11-11"), ...pair("2026-11-14", "writing")];
        expect(await served()).toBe("2026-11-11");
      });

      it("keeps the last unmarked pair live during the first marked publish", async () => {
        scenario.rows = [...seasonRows("2026-11-13"), ...seasonRows("2026-11-14")];
        scenario.composites = [compositeRow("2026-11-13")];
        // Rankings still writing.
        scenario.markers = [marker("entity_metric_rankings", "2026-11-14", "writing")];
        expect(await served()).toBe("2026-11-13");
        // Rankings complete, composites not yet written.
        clearEntityMetricRankingReaderCachesForTests();
        scenario.markers = [marker("entity_metric_rankings", "2026-11-14", "complete")];
        expect(await served()).toBe("2026-11-13");
        // Both complete.
        clearEntityMetricRankingReaderCachesForTests();
        scenario.composites = [compositeRow("2026-11-13"), compositeRow("2026-11-14")];
        scenario.markers = pair("2026-11-14");
        expect(await served()).toBe("2026-11-14");
      });

      it("keeps last-N windows on the last unmarked pair until their own window is complete", async () => {
        const lastTen = (date: string) => seasonRows(date).map(row => ({ ...row, window_type: "last_10", window_size: 10 }));
        scenario.rows = [...lastTen("2026-11-13"), ...lastTen("2026-11-14")];
        scenario.composites = [compositeRow("2026-11-13"), compositeRow("2026-11-14")];
        scenario.markers = [...pair("2026-11-14").filter(row => row.window_size !== 10), marker("entity_metric_rankings", "2026-11-14", "writing", ["last_10", 10])];
        expect(await served("last10")).toBe("2026-11-13");
        clearEntityMetricRankingReaderCachesForTests();
        scenario.markers = pair("2026-11-14");
        expect(await served("last10")).toBe("2026-11-14");
      });

      it("steps to an older complete pair when the metric has no rows at the newest one", async () => {
        scenario.rows = [
          ...seasonRows("2026-11-11").map(row => ({ ...row, metric_key: "goals_per_60" })),
          ...seasonRows("2026-11-14"),
        ];
        scenario.composites = [compositeRow("2026-11-11"), compositeRow("2026-11-14")];
        scenario.markers = [...pair("2026-11-11"), ...pair("2026-11-14")];
        expect(await served("season", "goals_per_60")).toBe("2026-11-11");
      });

      it("serves the newest complete Rankings when the strength has no composites at all", async () => {
        scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-14"), ...seasonRows("2026-11-15")];
        scenario.rows = scenario.rows.map((row) => ({ ...row, strength_state: "all" }));
        scenario.composites = [];
        scenario.markers = [
          marker("entity_metric_rankings", "2026-11-11", "complete"),
          marker("entity_metric_rankings", "2026-11-14", "complete"),
          marker("entity_metric_rankings", "2026-11-15", "writing"),
        ].map((row) => ({ ...row, strength_state: "all" }));
        const surfaces = await buildEntityMetricRankingSurfaces({ ...seasonRequest(), strength: "all" }, ["points_per_60"]);
        expect(surfaces.get("points_per_60")?.meta.snapshotDate).toBe("2026-11-14");
      });

      it("falls back to the date match when the marker table is not deployed", async () => {
        scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-13")];
        scenario.composites = [compositeRow("2026-11-11")];
        scenario.markersError = { code: "PGRST205", message: "Could not find the table 'public.ranking_publications' in the schema cache" };
        expect(await served()).toBe("2026-11-11");
      });

      it("surfaces any other marker read error", async () => {
        scenario.rows = seasonRows("2026-11-11");
        scenario.markersError = { code: "57014", message: "canceling statement due to statement timeout" };
        await expect(served()).rejects.toMatchObject({ code: "57014" });
      });

      it("reads the markers once for all metrics of a request", async () => {
        scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-14")].flatMap(row => [
          row, { ...row, metric_key: "goals_per_60" }, { ...row, metric_key: "ixg_per_60" },
        ]);
        scenario.composites = [compositeRow("2026-11-11"), compositeRow("2026-11-14")];
        scenario.markers = [...pair("2026-11-11"), ...pair("2026-11-14")];
        const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest(), ["points_per_60", "goals_per_60", "ixg_per_60"]);
        expect([...surfaces.values()].map(surface => surface.meta.snapshotDate)).toEqual(["2026-11-14", "2026-11-14", "2026-11-14"]);
        // One newest-first read and one era-start read.
        expect(queryCalls.filter(call => call.table === "ranking_publications")).toHaveLength(2);
      });
    });

    it("leaves rankings uncapped when the season has no composites", async () => {
      scenario.rows = [...seasonRows("2026-11-11"), ...seasonRows("2026-11-13")];
      scenario.composites = [];
      const surfaces = await buildEntityMetricRankingSurfaces(seasonRequest(), ["points_per_60"]);
      expect(surfaces.get("points_per_60")?.meta.snapshotDate).toBe("2026-11-13");
    });
  });

  it("reranks the complete snapshot cohort under selected minimums before applying a limit", async () => {
    scenario.rows = [snapshotRow(1), snapshotRow(2), snapshotRow(3)];
    const surfaces = await buildEntityMetricRankingSurfaces(request({ limit: 1 }), ["points_per_60"]);
    expect(surfaces.get("points_per_60")?.rankings).toMatchObject([
      { entity: { id: 2 }, metric: { rawRank: 1, percentile: 100, qualifiedPeerCount: 2 } },
    ]);
    expect(queryCalls.find(call => call.table === "entity_metric_rankings" && call.selectFields !== "snapshot_date")?.limitCount).toBeNull();
  });

  it("preserves cohort ranks when selecting a single displayed entity", async () => {
    scenario.rows = [snapshotRow(1), snapshotRow(2), snapshotRow(3)];
    const surfaces = await buildEntityMetricRankingSurfaces(request({ entityIds: [3] }), ["points_per_60"]);
    expect(surfaces.get("points_per_60")?.rankings[0]?.metric).toMatchObject({ rawRank: 2, percentile: 0, qualifiedPeerCount: 2 });
  });

  it("reads the full cohort but hydrates metadata only for returned rows", async () => {
    scenario.rows = [snapshotRow(1), snapshotRow(2), snapshotRow(3, { team_id: 11 })];
    const surfaces = await buildEntityMetricRankingSurfaces(request({ entityIds: [3], limit: 1 }), ["points_per_60"]);
    expect(surfaces.get("points_per_60")?.rankings).toMatchObject([
      { entity: { id: 3, name: "Fixture 3" }, metric: { rawRank: 2, qualifiedPeerCount: 2 } },
    ]);
    const rankingCall = queryCalls.find(call => call.table === "entity_metric_rankings" && call.selectFields !== "snapshot_date");
    expect(rankingCall?.filters).not.toHaveProperty("entity_id");
    expect(rankingCall?.limitCount).toBeNull();
    expect(queryCalls.find(call => call.table === "players")?.filters.id).toEqual([3]);
    expect(queryCalls.find(call => call.table === "teams")?.filters.id).toEqual([11]);
  });

  it("hydrates returned metadata without repeating cohort ranking or changing other response fields", async () => {
    scenario.rows = ["points_per_60", "goals_per_60"].flatMap(metric_key => [
      snapshotRow(1, { metric_key }),
      snapshotRow(2, { metric_key }),
      snapshotRow(3, { metric_key, team_id: 11 }),
    ]);
    // Metadata may disagree with historical team identity, contain nulls, or be missing.
    scenario.players = [{ id: 2, fullName: null, position: "D", team_id: 999, image_url: "/fixture-player.png" }];
    scenario.teams = [{ id: 10, abbreviation: "TST", name: null }];
    const calculate = vi.spyOn(rankingCalculator, "buildContextualRankingRows");
    const normalize = (value: unknown) => JSON.parse(JSON.stringify(value, (key, field) => key === "generatedAt" ? undefined : field));
    try {
      for (const overrides of [{ entityIds: [2, 3], limit: 2 }, { limit: null }, { minGp: 100 }]) {
        const selectedRequest = request(overrides);
        const unhydrated = await buildEntityMetricRankingSurfaces(selectedRequest, ["points_per_60", "goals_per_60"], { hydrateMetadata: false });
        calculate.mockClear();
        const hydrated = await buildEntityMetricRankingSurfaces(selectedRequest, ["points_per_60", "goals_per_60"]);
        expect(calculate).toHaveBeenCalledTimes(2);
        expect(calculate.mock.calls.map(([args]) => args.candidates.length)).toEqual([3, 3]);
        for (const [metricKey, before] of unhydrated) {
          const expected = {
            ...before,
            rankings: before.rankings.map(row => ({
              ...row,
              entity: {
                ...row.entity,
                name: null,
                position: row.entity.id === 2 ? "D" : null,
                imageUrl: row.entity.id === 2 ? "/fixture-player.png" : null,
              },
              team: { ...row.team, abbreviation: row.team.id === 10 ? "TST" : null, name: null },
            })),
          };
          expect(normalize(hydrated.get(metricKey))).toEqual(normalize(expected));
          expect(before.rankings.every(row => row.entity.name === null && row.entity.position === null && row.entity.imageUrl === null)).toBe(true);
          expect(hydrated.get(metricKey)?.rankings.find(row => row.entity.id === 2)?.team.id).toBe(10);
        }
      }
    } finally {
      calculate.mockRestore();
    }
  });

  it("ranks newly qualified rows when a selected minimum is relaxed", async () => {
    scenario.rows = [snapshotRow(1, { raw_rank: null, percentile: null, minimum_sample_met: false }), snapshotRow(2), snapshotRow(3)];
    const surfaces = await buildEntityMetricRankingSurfaces(request({ minGp: 1 }), ["points_per_60"]);
    expect(surfaces.get("points_per_60")?.rankings[0]).toMatchObject({ entity: { id: 1 }, metric: { rawRank: 1, percentile: 100, qualifiedPeerCount: 3 } });
  });

  it("does not trust stored ranks for a missing metric value", async () => {
    scenario.rows = [snapshotRow(1, { raw_value: null, games_played: 5 }), snapshotRow(2), snapshotRow(3)];
    const surfaces = await buildEntityMetricRankingSurfaces(request(), ["points_per_60"]);
    expect(surfaces.get("points_per_60")?.rankings.find(row => row.entity.id === 1)?.metric).toMatchObject({ value: null, rawRank: null, percentile: null, qualifiedPeerCount: 2 });
  });

  it("paginates full cohorts with stable ordering beyond one database page", async () => {
    scenario.rows = Array.from({ length: 1001 }, (_, i) => snapshotRow(i + 1, { games_played: 5, raw_value: 1001 - i }));
    const surfaces = await buildEntityMetricRankingSurfaces(request({ limit: 1 }), ["points_per_60"]);
    expect(surfaces.get("points_per_60")?.rankings[0]?.metric).toMatchObject({ rawRank: 1, percentile: 100, qualifiedPeerCount: 1001 });
    const calls = queryCalls.filter(call => call.table === "entity_metric_rankings" && call.selectFields !== "snapshot_date");
    expect(calls.map(call => call.rangeFrom)).toEqual([0, 1000]);
    expect(calls.every(call => call.orders.some(order => order.key === "entity_id" && order.ascending))).toBe(true);
  });

  it("uses each metric's own latest snapshot instead of the requested metric's date", async () => {
    scenario.rows = [snapshotRow(2), snapshotRow(3, { metric_key: "goals_per_60", snapshot_date: "2026-04-15" })];
    const surfaces = await buildEntityMetricRankingSurfaces(request(), ["points_per_60", "goals_per_60"]);
    expect(surfaces.get("goals_per_60")?.meta).toMatchObject({ snapshotDate: "2026-04-15", unavailable: false });
  });

  it("defaults the snapshot cutoff to today and excludes future snapshots", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-17T12:00:00Z"));
    scenario.rows = [snapshotRow(2), snapshotRow(3, { snapshot_date: "2026-04-18" })];
    const surfaces = await buildEntityMetricRankingSurfaces(request({ asOfDate: null }), ["points_per_60"]);
    expect(surfaces.get("points_per_60")?.meta.snapshotDate).toBe("2026-04-16");
    vi.useRealTimers();
  });

  it("leaves a metric unavailable at a strength its methodology does not support", async () => {
    scenario.rows = [snapshotRow(2, { metric_key: "xga_per_60", strength_state: "pp" })];
    const surfaces = await buildEntityMetricRankingSurfaces(request({ metric: "xga_per_60", strength: "pp" }), ["xga_per_60"]);
    expect(surfaces.get("xga_per_60")?.meta).toMatchObject({ unavailable: true, snapshotSelectionReason: "metric_unavailable" });
    expect(surfaces.get("xga_per_60")?.rankings).toEqual([]);
  });

  it("keeps position cohorts separate when both forward and defense rows exist", async () => {
    scenario.rows = [
      snapshotRow(1, { peer_group_type: "position", peer_group_key: "forward" }),
      snapshotRow(2, { peer_group_type: "position", peer_group_key: "defense", position_group: "defense" }),
      snapshotRow(3, { peer_group_type: "position", peer_group_key: "defense", position_group: "defense" }),
    ];
    const surfaces = await buildEntityMetricRankingSurfaces(request({ position: "D", peerGroupType: "position" }), ["points_per_60"]);
    expect(surfaces.get("points_per_60")?.rankings.map(row => row.entity.id)).toEqual([2, 3]);
    expect(surfaces.get("points_per_60")?.rankings.every(row => row.metric.qualifiedPeerCount === 2)).toBe(true);
  });

  it("reads entity_metric_rankings snapshots and returns ranking surfaces", async () => {
    const surfaces = await buildEntityMetricRankingSurfaces(
      {
        entity: "skaters",
        season: 20252026,
        asOfDate: "2026-04-17",
        window: "last5",
        position: "all",
        deployment: "all",
        strength: "5v5",
        metric: "points_per_60",
        minGp: 1,
        minToiSeconds: 300,
        teamId: null,
        peerGroupType: "all_skaters",
        sort: "percentile",
        direction: "desc",
        limit: null,
        entityIds: null,
      },
      ["points_per_60", "goals_per_60"],
    );

    const surface = surfaces.get("points_per_60");
    const missingMetricSurface = surfaces.get("goals_per_60");
    expect(surface?.meta).toMatchObject({
      sourceTable: "entity_metric_rankings",
      snapshotDate: "2026-04-16",
      latestAvailableSnapshotDate: "2026-04-16",
      unavailable: false,
      rowCount: 1,
    });
    expect(surface?.rankings[0]).toMatchObject({
      entity: {
        id: 1,
        name: "Snapshot Skater",
        position: "C",
        positionGroup: "forward",
      },
      team: {
        id: 10,
        abbreviation: "TST",
      },
      deployment: {
        ev: "L1",
        pp: null,
        pk: null,
      },
      metric: {
        key: "points_per_60",
        value: 3.2,
        formattedValue: "3.20",
        rawRank: 1,
        percentile: 50,
      },
    });
    expect(
      queryCalls.find(
        (call) =>
          call.table === "entity_metric_rankings" &&
          call.selectFields === "snapshot_date",
      )?.filters,
    ).toMatchObject({
      entity_type: "skater",
      season_id: 20252026,
      window_type: "last_5",
      window_size: 5,
      strength_state: "5v5",
      metric_key: "points_per_60",
      peer_group_type: "all_skaters",
      peer_group_key: "all",
      snapshot_date: "2026-04-17",
    });
    const rankingRowQueries = queryCalls.filter(
      (call) =>
        call.table === "entity_metric_rankings" &&
        call.selectFields !== "snapshot_date",
    );
    expect(rankingRowQueries).toHaveLength(1);
    expect(rankingRowQueries[0]?.filters.metric_key).toEqual([
      "points_per_60",
      "goals_per_60",
    ]);
    expect(missingMetricSurface?.meta).toMatchObject({
      sourceTable: "entity_metric_rankings",
      unavailable: true,
      rowCount: 0,
      message: "No entity_metric_rankings rows matched the selected snapshot.",
    });
  });
});

const fixtureReceipts: Array<Record<string, unknown>> = [];
const browserFixtures: Record<string, Awaited<ReturnType<typeof buildContextualRankingsSurface>>> = {};
const fixtureContexts: Array<Partial<ContextualRankingsRequest> & { name: string; caseIndex: number }> = [
  { name: "default-matrix", caseIndex: 0, season: 20252026, window: "season", strength: "5v5", position: "all" },
  { name: "ev-forward-last5", caseIndex: 0, window: "last5", strength: "ev", position: "F" },
  { name: "all-forward-last10-strict-gp", caseIndex: 1, window: "last10", strength: "all", position: "F" },
  { name: "fantasy-defense-points-component", caseIndex: 2, window: "season", strength: "all", position: "D" },
  { name: "pk-defense-last20-penalties", caseIndex: 3, window: "last20", strength: "pk", position: "D" },
  { name: "pp-forward-last5-penalties", caseIndex: 3, window: "last5", strength: "pp", position: "F" },
  { name: "current-season-default", caseIndex: 0, season: 20262027, window: "season", strength: "5v5", position: "all" },
  { name: "current-season-fantasy-points-component", caseIndex: 2, season: 20262027, window: "season", strength: "all", position: "all" },
  { name: "empty-last20-pp", caseIndex: 4, window: "last20", strength: "pp", position: "all" },
  { name: "default-explorer", caseIndex: 5, season: 20252026, window: "season", strength: "5v5", position: "all" },
];

function loadFixture(input: ContextualRankingsRequest) {
  const peerGroupKey = input.position === "D" ? "defense" : input.position === "F" ? "forward" : "all";
  scenario.rows = fixture.rows.map(row => snapshotRow(row.id, {
    season_id: input.season, snapshot_date: input.asOfDate,
    window_type: input.window === "season" ? "season" : input.window.replace("last", "last_"),
    window_size: input.window === "season" ? 0 : Number(input.window.slice(4)),
    metric_key: input.metric, strength_state: input.strength,
    peer_group_type: input.peerGroupType, peer_group_key: peerGroupKey,
    position_group: input.position === "D" ? "defense" : "forward",
    games_played: row.gp, toi_seconds: row.toi,
    raw_value: row.toi == null || row.toi <= 0 || (input.metric === "penalties_taken_per_60" ? row.penalties : row.points) == null
      ? null : Number((((input.metric === "penalties_taken_per_60" ? row.penalties : row.points) ?? 0) / row.toi * 3600).toFixed(6)),
  }));
  scenario.rollingRows = fixture.rows.map(row => ({
    player_id: row.id, game_id: row.id, season: input.season, strength_state: input.strength,
    game_date: input.asOfDate, updated_at: `${input.asOfDate}T06:00:00Z`, team_id: 10,
    season_games_played: row.gp, season_participation_games: row.gp, games_played: row.gp,
    line_combo_group: input.position === "D" ? "defense" : "forward", line_combo_slot: 1,
    points_avg_season: row.gp == null || row.gp <= 0 || row.points == null ? null : row.points / row.gp,
    toi_seconds_avg_season: row.gp == null || row.gp <= 0 || row.toi == null ? null : row.toi / row.gp,
    [`points_total_${input.window}`]: row.points, [`toi_seconds_total_${input.window}`]: row.toi,
    goals_per_60_goals_season: row.points, goals_per_60_toi_seconds_season: row.toi,
    [`goals_per_60_total_${input.window}`]: row.points,
    penalties_taken_per_60_penalties_season: row.penalties,
    penalties_taken_per_60_toi_seconds_season: row.toi,
    [`penalties_taken_per_60_total_${input.window}`]: row.penalties,
  }));
  // L6 window counts: the fixture window is the row's gp appearances; a row
  // with unknown GP has no support (unknown, never zero).
  const pair = (count: number | null, toi: number | null, gp: number) =>
    count == null || toi == null ? undefined : [count, toi, gp];
  scenario.supportRows = fixture.rows.filter(row => row.gp != null).map(row => ({
    player_id: row.id, game_id: row.id, game_date: input.asOfDate,
    season: input.season, strength_state: input.strength,
    windowCountSupport: {
      version: "rolling-player-window-counts-v1", strengthState: input.strength,
      anchor: { gameId: row.id, gameDate: input.asOfDate, season: input.season },
      selection: "chronological_appearances_in_strength_state",
      game: { appeared: true, ratio: {}, additive: {} },
      windows: Object.fromEntries([5, 10, 20].map(size => [`last${size}`, {
        appearances: row.gp, gameIds: Array.from({ length: row.gp! }, (_, n) => 2025020001 + n),
        gameDates: Array(row.gp).fill(input.asOfDate), secondary: {},
        ratio: Object.fromEntries(Object.entries({
          goals_per_60: pair(row.points, row.toi, row.gp!),
          penalties_taken_per_60: pair(row.penalties, row.toi, row.gp!),
        }).filter(([, value]) => value != null)),
      }])),
    },
  }));
}

function rankedValues(rows: NonNullable<Awaited<ReturnType<typeof buildContextualRankingsSurface>>>["rankings"]) {
  return rows.filter(row => row.metric.rawRank != null)
    .sort((a, b) => a.entity.id - b.entity.id)
    .map(row => [row.entity.id, row.metric.value, row.metric.rawRank, row.metric.percentile]);
}

describe("frozen Rankings trust evaluation", () => {
  beforeEach(() => {
    clearEntityMetricRankingReaderCachesForTests();
    clearContextualRankingsQueryCachesForTests();
  });

  it.each(fixtureContexts)("reconciles both readers against independent expected identities/ranks: $name", async (context) => {
    const { name, caseIndex, ...scope } = context;
    const selectedCase = fixture.cases[caseIndex];
    const input = request({
      ...scope, metric: selectedCase.metric as ContextualRankingMetricKey,
      minGp: selectedCase.minGp, minToiSeconds: selectedCase.minToi,
      asOfDate: context.season === 20262027 ? "2026-10-01" : fixture.cutoff,
      peerGroupType: context.position === "all" ? "all_skaters" : "position",
    });
    loadFixture(input);
    const durable = (await buildEntityMetricRankingSurfaces(input, [input.metric])).get(input.metric)!;
    const rolling = await buildContextualRankingsSurface(input);
    const observed = { durable: rankedValues(durable.rankings), rolling: rankedValues(rolling.rankings) };
    const expectedIds = selectedCase.expected.map(row => row[0]);
    const receipt: Record<string, unknown> = {
      name, request: input, expected: selectedCase.expected, observed,
      exclusions: fixture.rows.filter(row => !expectedIds.includes(row.id)).map(row => ({
        id: row.id, fixtureInputReason: row.reason,
        durableWarnings: durable.rankings.find(item => item.entity.id === row.id)?.warnings,
        rollingWarnings: rolling.rankings.find(item => item.entity.id === row.id)?.warnings,
      })),
      status: JSON.stringify(observed.durable) === JSON.stringify(selectedCase.expected) && JSON.stringify(observed.rolling) === JSON.stringify(selectedCase.expected) ? "passed" : "failed",
    };
    fixtureReceipts.push(receipt);
    expect(observed.durable).toEqual(selectedCase.expected);
    expect(observed.rolling).toEqual(selectedCase.expected);
    const expectedAllIds = fixture.rows.map(row => row.id);
    expect(durable.rankings.map(row => row.entity.id).sort((a, b) => a - b)).toEqual(expectedAllIds);
    expect(rolling.rankings.map(row => row.entity.id).sort((a, b) => a - b)).toEqual(expectedAllIds);
    expect(durable.rankings.every(row => row.metric.qualifiedPeerCount === expectedIds.length)).toBe(true);
    expect(rolling.rankings.every(row => row.metric.qualifiedPeerCount === expectedIds.length)).toBe(true);
    scenario.rows!.reverse();
    scenario.rollingRows.reverse();
    clearContextualRankingsQueryCachesForTests();
    const replay = (await buildEntityMetricRankingSurfaces(input, [input.metric])).get(input.metric)!;
    const rollingReplay = await buildContextualRankingsSurface(input);
    expect(rankedValues(replay.rankings)).toEqual(observed.durable);
    expect(rankedValues(rollingReplay.rankings)).toEqual(observed.rolling);
    receipt.replayAndInputPermutation = "passed";
  });

  it("records descriptive leave-one-peer sensitivity without claiming forecast accuracy", async () => {
    const input = request({ minGp: 1 });
    loadFixture(input);
    const before = (await buildEntityMetricRankingSurfaces(input, [input.metric])).get(input.metric)!;
    scenario.rows = scenario.rows!.filter(row => row.entity_id !== 1);
    const after = (await buildEntityMetricRankingSurfaces(input, [input.metric])).get(input.metric)!;
    const deltas = after.rankings.filter(row => row.metric.rawRank != null).map(row => ({
      id: row.entity.id,
      rankDelta: row.metric.rawRank! - before.rankings.find(prior => prior.entity.id === row.entity.id)!.metric.rawRank!,
    }));
    expect(deltas).toEqual([{ id: 2, rankDelta: -1 }, { id: 3, rankDelta: -1 }, { id: 4, rankDelta: -1 }]);
    fixtureReceipts.push({ name: "leave-one-peer", removedId: 1, before: rankedValues(before.rankings), after: rankedValues(after.rankings), deltas, status: "descriptive", limits: "Fictional cohort perturbation; no game deletion, stability threshold, holdout or forecast-accuracy claim." });
  });

  it("captures independently checked explorer responses for fictional browser verification", async () => {
    for (const minGp of [1, 5]) {
      const input = request({ window: "season", minGp });
      loadFixture(input);
      const surface = (await buildEntityMetricRankingSurfaces(input, [input.metric])).get(input.metric)!;
      expect(rankedValues(surface.rankings)).toEqual(fixture.cases[minGp === 1 ? 0 : 1].expected);
      browserFixtures[String(minGp)] = surface;
    }
  });
});

afterAll(() => {
  const output = process.env.RANKINGS_VALIDATION_REPORT;
  if (!output) return;
  const fixtureBytes = readFileSync(resolve("lib/rankings/fixtures/rankingsTrust.json"), "utf8");
  const inventory = [20252026, 20262027].flatMap(season =>
    (["season", "last5", "last10", "last20"] as const).flatMap(window =>
      (["all", "5v5", "ev", "pp", "pk"] as const).flatMap(strength =>
        (["F", "D"] as const).map(position => ({ season, window, strength, position,
          metrics: (["points_per_60", "penalties_taken_per_60", "xga_per_60", "pp_points_per_60"] as const).map(metric => ({
            metric, declaredApplicable: getContextualRankingMetricDefinition(metric)!.applicableStrengthStates.includes(strength),
            status: fixtureContexts.some(context => (context.season ?? 20252026) === season && context.window === window && context.strength === strength && context.position === position && fixture.cases[context.caseIndex].metric === metric) ? "fixture evaluated" : "not individually evaluated",
          })),
        })),
      ),
    ),
  );
  writeFileSync(resolve(output), JSON.stringify({
    fixtureVersion: fixture.version, fixtureSha256: createHash("sha256").update(fixtureBytes).digest("hex"),
    defaultPreset: DEFAULT_RANKINGS_FILTERS, fantasyPreset: FANTASY_RANKINGS_PRESET,
    inventory, receipts: fixtureReceipts,
    limits: fixture.limits,
    historicalDatasetStatus: "blocked: immutable full-population inputs and original producer/version unavailable",
  }, null, 2) + "\n");
  if (process.env.RANKINGS_BROWSER_FIXTURE_OUTPUT) {
    const metadata = buildContextualRankingsMetadataSurface();
    writeFileSync(resolve(process.env.RANKINGS_BROWSER_FIXTURE_OUTPUT), JSON.stringify({
      kind: "Known fictional fixture; produced by the tested durable reader after independent rank assertions.",
      inputSha256: createHash("sha256").update(fixtureBytes).digest("hex"),
      metadata: {
        success: metadata.success, generatedAt: metadata.generatedAt, filters: metadata.filters,
        availableFilters: metadata.availableFilters, glossary: metadata.glossary,
        metrics: metadata.metrics.filter(metric => ["points_per_60", "goals_per_60", "mcm_score", "penalties_taken_per_60"].includes(metric.key)),
      },
      surfaces: browserFixtures,
    }, null, 2) + "\n");
  }
});
