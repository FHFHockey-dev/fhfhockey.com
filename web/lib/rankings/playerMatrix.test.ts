import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  buildContextualRankingsSurfacesMock,
  buildEntityMetricRankingSurfacesMock,
  supabaseFromMock,
} = vi.hoisted(() => ({
  buildContextualRankingsSurfacesMock: vi.fn(),
  buildEntityMetricRankingSurfacesMock: vi.fn(),
  supabaseFromMock: vi.fn(),
}));

vi.mock("./rankingQueries", () => ({
  buildContextualRankingsSurfaces: buildContextualRankingsSurfacesMock,
}));

vi.mock("./entityMetricRankingReader", () => ({
  buildEntityMetricRankingSurfaces: buildEntityMetricRankingSurfacesMock,
}));

vi.mock("lib/supabase/server", () => ({
  default: {
    from: supabaseFromMock,
    rpc: (name: string, { p_through }: { p_through: string }) => {
      if (name !== "latest_ranking_publication_cutoff") throw new Error(`Unexpected RPC: ${name}`);
      return { data: p_through, error: null };
    },
  },
}));

import {
  buildPlayerMatrixSurface,
  clearPlayerMatrixSurfaceCachesForTests,
  getResultsLuckUnavailableReasonForComposite,
  parsePlayerMatrixRequest,
} from "./playerMatrix";
import type {
  ContextualRankingApiRow,
  ContextualRankingsRequest,
} from "./rankingTypes";

function rankingRow(
  id: number,
  request: ContextualRankingsRequest,
): ContextualRankingApiRow {
  return {
    entity: {
      id,
      name: `Player ${id}`,
      position: id % 2 === 0 ? "D" : "C",
      positionGroup: id % 2 === 0 ? "defense" : "forward",
      imageUrl: null,
    },
    team: {
      id: 1,
      abbreviation: "TST",
      name: "Test Team",
    },
    deployment: {
      ev: "L1",
      pp: null,
      pk: null,
      confidence: "high",
    },
    sample: {
      gamesPlayed: 10,
      toiSeconds: 6000,
      toiPerGameSeconds: 600,
      confidence: "high",
      minimumSampleMet: true,
    },
    metric: {
      key: request.metric,
      value: 250 - id,
      formattedValue: String(250 - id),
      rawRank: id,
      percentile: 100 - id / 3,
      qualifiedPeerCount: 250,
    },
    peerGroup: {
      type: request.peerGroupType,
      key: "all",
    },
    tags: [],
    warnings: [],
    explanationItems: [],
  };
}

function mockCompositeRows(rows: Array<Record<string, unknown>> = []) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    lte: vi.fn(() => query),
    in: vi.fn(() => query),
    order: vi.fn(() => query),
    range: vi.fn(() => Promise.resolve({ data: rows, error: null })),
    limit: vi.fn(() => Promise.resolve({ data: rows, error: null })),
  };
  supabaseFromMock.mockReturnValue(query);
  return query;
}

describe("playerMatrix", () => {
  it("explains Results Luck null states from baseline provenance", () => {
    expect(
      getResultsLuckUnavailableReasonForComposite({
        results_luck_index: null,
        components_json: {
          resultsLuck: {
            baselineProvenance: {
              baselineWindowExcluded: false,
              warnings: ["season_window_has_no_non_overlapping_baseline"],
            },
          },
        },
      }),
    ).toBe(
      "Results Luck unavailable: season windows do not have a selected-window-excluded baseline.",
    );

    expect(
      getResultsLuckUnavailableReasonForComposite({
        results_luck_index: null,
        components_json: {
          resultsLuck: {
            baselineProvenance: {
              baselineWindowExcluded: false,
              warnings: ["baseline_window_not_excluded"],
            },
          },
        },
      }),
    ).toBe(
      "Results Luck unavailable: selected-window-excluded baseline was not verified.",
    );

    expect(
      getResultsLuckUnavailableReasonForComposite({
        results_luck_index: 114,
        components_json: {},
      }),
    ).toBeNull();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    clearPlayerMatrixSurfaceCachesForTests();
    mockCompositeRows();
    buildEntityMetricRankingSurfacesMock.mockReset();
  });

  it("T28 attributes a missing rank only to the same metric's proven GP floor", async () => {
    buildContextualRankingsSurfacesMock.mockImplementation(async (request: ContextualRankingsRequest, metricKeys: string[]) => {
      const surfaces = new Map();
      const ids = request.entityIds ?? [1, 2, 3, 4, 5, 6, 7, 8, 9];
      for (const metricKey of metricKeys) {
        const metricRequest = {...request, metric: metricKey as ContextualRankingsRequest["metric"]};
        const rows = ids.map(id => {
          const row = rankingRow(id, metricRequest);
          if (metricKey !== "xga_per_60") return row;
          if (id === 5) return {...row, metric:{...row.metric, value:0,formattedValue:"0.00"}};
          return {...row,
            sample:{...row.sample, gamesPlayed:id===2 ? null : 2, minimumSampleMet:id===3},
            warnings:id===4 ? [] : id===8 ? ["sample_below_minimum","metric_unavailable"] : ["sample_below_minimum"],
            metric:{...row.metric, value:id===6 ? null : id===7 ? 0 : id===9 ? Number.NaN : row.metric.value, rawRank:null, percentile:null},
          };
        });
        surfaces.set(metricKey, {success:true,request:metricRequest,rankings:rows,meta:{
          generatedAt:"2026-06-08T00:00:00Z",snapshotDate:"2026-04-16",snapshotUpdatedAt:null,
          latestAvailableSnapshotDate:"2026-04-16",snapshotSelectionReason:"latest_available",
          sourceTable:"rolling_player_game_metrics",metric:{key:metricKey,displayName:metricKey,availabilityStatus:"available",
          higherIsBetter:true,description:null,formulaDescription:null,applicableStrengthStates:[request.strength],
          denominatorKey:null,denominatorDescription:null,sampleRequirements:null,methodologyVersion:null,methodologyUpdatedAt:null,sourceQualityFlags:[]},
          unavailable:false,rowCount:rows.length,limit:request.limit,message:null
        }});
      }
      return surfaces;
    });
    const response = await buildPlayerMatrixSurface(parsePlayerMatrixRequest({
      season:"20252026", strength:"5v5",window:"last5",min_gp:"3",sort_metric:"points_per_60",
      ranking_source:"fallback",metric_columns:"points_per_60,xga_per_60"
    }));
    const cell = (id:number) => response.rows.find(row=>row.entity.id===id)?.metrics.xga_per_60;
    expect(cell(1)?.rankUnavailableReason).toBe("too_few_games");
    expect(cell(2)?.rankUnavailableReason).toBeUndefined();
    expect(cell(3)?.rankUnavailableReason).toBeUndefined();
    expect(cell(4)?.rankUnavailableReason).toBeUndefined();
    expect(cell(5)?.rawValue).toBe(0);
    expect(cell(5)?.rankUnavailableReason).toBeUndefined();
    expect(cell(6)?.rankUnavailableReason).toBeUndefined();
    expect(cell(7)?.rawValue).toBe(0);
    expect(cell(7)?.rankUnavailableReason).toBe("too_few_games");
    expect(cell(8)?.rankUnavailableReason).toBeUndefined();
    expect(cell(9)?.rankUnavailableReason).toBeUndefined();
  });

  it("requests the full internal ranking set before paginating matrix rows", async () => {
    const compositeQuery = mockCompositeRows();
    const rollingQueries: Array<{ limit: ReturnType<typeof vi.fn>; range: ReturnType<typeof vi.fn> }> = [];
    const history = [
      { player_id: 26, game_date: "2026-04-16", updated_at: "2026-04-16T12:00:00Z", season_games_played: 10, toi_seconds_total_last5: 6000 },
      { player_id: 26, game_date: "2026-04-16", updated_at: "2026-04-16T13:00:00Z", season_games_played: 10, toi_seconds_total_last5: 7000 },
      { player_id: 26, game_date: "2026-04-15", updated_at: "2026-04-17T13:00:00Z", season_games_played: 10, toi_seconds_total_last5: 5000 },
      { player_id: 26, game_date: "2026-04-17", updated_at: "2026-04-17T13:00:00Z", season_games_played: 10, toi_seconds_total_last5: 9000 },
      { player_id: 27, game_date: "2026-04-16", updated_at: null, season_games_played: 2, toi_seconds_total_last5: 1200 },
      { player_id: 28, game_date: "2026-04-16", updated_at: null, season_games_played: 10, toi_seconds_total_last5: null },
      { player_id: 28, game_date: "2026-04-15", updated_at: null, season_games_played: 10, toi_seconds_total_last5: 5000 },
    ];
    // L6 last-5 appearances for the matched all-strength rows. Player 27 has
    // two games this season but three in the window (one from last season).
    const appearances: Record<number, number> = { 26: 5, 27: 3 };
    supabaseFromMock.mockImplementation((table: string) => {
      if (table === "rolling_player_metric_support_payloads") {
        let playerId: number | null = null;
        const supportQuery = {
          select: vi.fn(() => supportQuery),
          eq: vi.fn((key: string, value: unknown) => {
            if (key === "player_id") playerId = Number(value);
            return supportQuery;
          }),
          limit: vi.fn(async () => ({
            data: playerId != null && appearances[playerId] != null
              ? [{ appearances: appearances[playerId] }] : [],
            error: null,
          })),
        };
        return supportQuery;
      }
      if (table !== "rolling_player_game_metrics") return compositeQuery;
      let rows = [...history];
      const orders: Array<keyof typeof history[number]> = [];
      const query = {
        select: vi.fn(() => query),
        eq: vi.fn((key: string, value: unknown) => {
          if (key === "player_id") rows = rows.filter((row) => row.player_id === value);
          return query;
        }),
        lte: vi.fn((_key: string, value: string) => { rows = rows.filter((row) => row.game_date <= value); return query; }),
        in: vi.fn(() => query),
        order: vi.fn((key: keyof typeof history[number]) => { orders.push(key); return query; }),
        range: vi.fn(async () => ({ data: null, error: { code: "57014", message: "history scan timed out" } })),
        limit: vi.fn(async (count: number) => ({ data: [...rows].sort((left, right) => {
          for (const key of orders) {
            const comparison = String(right[key] ?? "").localeCompare(String(left[key] ?? ""));
            if (comparison !== 0) return comparison;
          }
          return 0;
        }).slice(0, count), error: null })),
      };
      rollingQueries.push(query);
      return query;
    });
    buildContextualRankingsSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        const ids =
          request.entityIds ??
          Array.from(
            { length: request.limit == null ? 250 : request.limit },
            (_, index) => index + 1,
          );

        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          surfaces.set(metricKey, {
            success: true,
            request: metricRequest,
            rankings: ids.map((id) => rankingRow(id, metricRequest)),
            meta: {
              generatedAt: "2026-06-08T00:00:00.000Z",
              snapshotDate: "2026-04-16",
              snapshotUpdatedAt: "2026-06-08T00:00:00.000Z",
              latestAvailableSnapshotDate: "2026-04-16",
              snapshotSelectionReason: "latest_available",
              sourceTable: "rolling_player_game_metrics",
              metric: {
                key: metricKey,
                displayName: metricKey,
                availabilityStatus: "available",
                higherIsBetter: true,
                description: null,
                formulaDescription: null,
                applicableStrengthStates: [request.strength],
                denominatorKey: null,
                denominatorDescription: null,
                sampleRequirements: null,
                methodologyVersion: null,
                methodologyUpdatedAt: null,
                sourceQualityFlags: [],
              },
              unavailable: false,
              rowCount: ids.length,
              limit: request.limit,
              message: null,
            },
          });
        }
        return surfaces;
      },
    );

    const response = await buildPlayerMatrixSurface(
      parsePlayerMatrixRequest({
        season: "20252026",
        strength: "5v5",
        window: "last5",
        page: "2",
        page_size: "25",
        ranking_source: "fallback",
      }),
    );

    expect(
      buildContextualRankingsSurfacesMock.mock.calls[0]?.[0],
    ).toMatchObject({
      limit: null,
      entityIds: null,
    });
    expect(buildContextualRankingsSurfacesMock).toHaveBeenCalledTimes(3);
    expect(buildContextualRankingsSurfacesMock.mock.calls[0]?.[1]).toEqual([
      "points_per_60",
    ]);
    expect(
      buildContextualRankingsSurfacesMock.mock.calls[1]?.[0],
    ).toMatchObject({
      entityIds: Array.from({ length: 25 }, (_, index) => index + 26),
    });
    expect(
      buildContextualRankingsSurfacesMock.mock.calls[2]?.[0],
    ).toMatchObject({
      deployment: "all",
      peerGroupType: "deployment",
      entityIds: Array.from({ length: 25 }, (_, index) => index + 26),
    });
    expect(response.meta.totalRankedRows).toBe(250);
    expect(response.meta.sortMetricAvailableRowCount).toBe(250);
    expect(response.meta.pageCount).toBe(10);
    expect(response.meta.rowCount).toBe(25);
    expect(response.rows[0]?.entity.id).toBe(26);
    expect(response.rows[0]?.sample.allStrengthsToiPerGameSeconds).toBe(1400);
    // 1,200 s over the window's 3 appearances, not this season's 2 GP (D8).
    expect(response.rows[1]?.sample.allStrengthsToiPerGameSeconds).toBe(400);
    expect(response.rows[2]?.sample.allStrengthsToiPerGameSeconds).toBeNull();
    expect(response.rows[3]?.sample.allStrengthsToiPerGameSeconds).toBeNull();
    expect(rollingQueries).toHaveLength(25);
    for (const query of rollingQueries) {
      expect(query.limit).toHaveBeenCalledWith(1);
      expect(query.range).not.toHaveBeenCalled();
    }
    expect(
      response.rows[0]?.metrics.points_per_60.rankScopes?.overall?.rank,
    ).toBe(26);
    expect(
      response.rows[0]?.metrics.points_per_60.rankScopes?.deployment?.rank,
    ).toBe(26);
  });

  it("filters cached matrix rows by search before pagination without changing peer ranks", async () => {
    buildContextualRankingsSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        const ids =
          request.entityIds ??
          Array.from(
            { length: request.limit == null ? 50 : request.limit },
            (_, index) => index + 1,
          );

        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          surfaces.set(metricKey, {
            success: true,
            request: metricRequest,
            rankings: ids.map((id) => rankingRow(id, metricRequest)),
            meta: {
              generatedAt: "2026-06-08T00:00:00.000Z",
              snapshotDate: "2026-04-16",
              snapshotUpdatedAt: "2026-06-08T00:00:00.000Z",
              latestAvailableSnapshotDate: "2026-04-16",
              snapshotSelectionReason: "latest_available",
              sourceTable: "rolling_player_game_metrics",
              metric: {
                key: metricKey,
                displayName: metricKey,
                availabilityStatus: "available",
                higherIsBetter: true,
                description: null,
                formulaDescription: null,
                applicableStrengthStates: [request.strength],
                denominatorKey: null,
                denominatorDescription: null,
                sampleRequirements: null,
                methodologyVersion: null,
                methodologyUpdatedAt: null,
                sourceQualityFlags: [],
              },
              unavailable: false,
              rowCount: ids.length,
              limit: request.limit,
              message: null,
            },
          });
        }
        return surfaces;
      },
    );

    const response = await buildPlayerMatrixSurface(
      parsePlayerMatrixRequest({
        season: "20252026",
        strength: "5v5",
        search: "Player 26",
        page_size: "10",
        ranking_source: "fallback",
      }),
    );

    expect(response.request.search).toBe("Player 26");
    expect(response.meta.totalRankedRows).toBe(1);
    expect(response.meta.rowCount).toBe(1);
    expect(response.rows[0]?.entity.name).toBe("Player 26");
    expect(response.rows[0]?.sort.rank).toBe(26);
    expect(
      buildContextualRankingsSurfacesMock.mock.calls[1]?.[0],
    ).toMatchObject({
      entityIds: [26],
    });
  });

  it("uses entity_metric_rankings surfaces by default when populated", async () => {
    buildEntityMetricRankingSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        const ids = request.entityIds ?? [1, 2, 3];
        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          surfaces.set(metricKey, {
            success: true,
            request: metricRequest,
            rankings: ids.map((id) => rankingRow(id, metricRequest)),
            meta: {
              generatedAt: "2026-06-08T00:00:00.000Z",
              snapshotDate: "2026-04-16",
              snapshotUpdatedAt: "2026-06-08T00:00:00.000Z",
              latestAvailableSnapshotDate: "2026-04-16",
              snapshotSelectionReason: "latest_available",
              sourceTable: "entity_metric_rankings",
              metric: {
                key: metricKey,
                displayName: metricKey,
                availabilityStatus: "available",
                higherIsBetter: true,
                description: null,
                formulaDescription: null,
                applicableStrengthStates: [request.strength],
                denominatorKey: null,
                denominatorDescription: null,
                sampleRequirements: null,
                methodologyVersion: null,
                methodologyUpdatedAt: null,
                sourceQualityFlags: [],
              },
              unavailable: false,
              rowCount: ids.length,
              limit: request.limit,
              message: null,
            },
          });
        }
        return surfaces;
      },
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
    const response = await buildPlayerMatrixSurface(
      parsePlayerMatrixRequest({
        season: "20252026",
        strength: "5v5",
      }),
    );

    expect(buildContextualRankingsSurfacesMock).not.toHaveBeenCalled();
    expect(buildEntityMetricRankingSurfacesMock).toHaveBeenCalledTimes(3);
    expect(response.meta).toMatchObject({
      sourceTable: "entity_metric_rankings",
      sourceTables: ["entity_metric_rankings", "skater_composite_ratings"],
      rankingSource: "entity_metric_rankings",
      rankingSourcePreference: "entity_metric_rankings",
      rankingSourceFallbackReason: null,
    });
    expect(response.rows.map((row) => row.entity.id)).toEqual([1, 2, 3]);
    expect(warn).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  it("falls back to rolling ranking surfaces when requested entity snapshots are empty", async () => {
    buildEntityMetricRankingSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          surfaces.set(metricKey, {
            success: true,
            request: metricRequest,
            rankings: [],
            meta: {
              generatedAt: "2026-06-08T00:00:00.000Z",
              snapshotDate: null,
              snapshotUpdatedAt: null,
              latestAvailableSnapshotDate: null,
              snapshotSelectionReason: "no_snapshot",
              sourceTable: "entity_metric_rankings",
              metric: {
                key: metricKey,
                displayName: metricKey,
                availabilityStatus: "available",
                higherIsBetter: true,
                description: null,
                formulaDescription: null,
                applicableStrengthStates: [request.strength],
                denominatorKey: null,
                denominatorDescription: null,
                sampleRequirements: null,
                methodologyVersion: null,
                methodologyUpdatedAt: null,
                sourceQualityFlags: [],
              },
              unavailable: true,
              rowCount: 0,
              limit: request.limit,
              message:
                "No entity_metric_rankings snapshot rows matched the request.",
            },
          });
        }
        return surfaces;
      },
    );
    buildContextualRankingsSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        const ids = request.entityIds ?? [1, 2];
        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          surfaces.set(metricKey, {
            success: true,
            request: metricRequest,
            rankings: ids.map((id) => rankingRow(id, metricRequest)),
            meta: {
              generatedAt: "2026-06-08T00:00:00.000Z",
              snapshotDate: "2026-04-16",
              snapshotUpdatedAt: "2026-06-08T00:00:00.000Z",
              latestAvailableSnapshotDate: "2026-04-16",
              snapshotSelectionReason: "latest_available",
              sourceTable: "rolling_player_game_metrics",
              metric: {
                key: metricKey,
                displayName: metricKey,
                availabilityStatus: "available",
                higherIsBetter: true,
                description: null,
                formulaDescription: null,
                applicableStrengthStates: [request.strength],
                denominatorKey: null,
                denominatorDescription: null,
                sampleRequirements: null,
                methodologyVersion: null,
                methodologyUpdatedAt: null,
                sourceQualityFlags: [],
              },
              unavailable: false,
              rowCount: ids.length,
              limit: request.limit,
              message: null,
            },
          });
        }
        return surfaces;
      },
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const request = parsePlayerMatrixRequest({
        season: "20252026",
        strength: "5v5",
        ranking_source: "entity_metric_rankings",
      });
    try {
    const response = await buildPlayerMatrixSurface(request);
    await buildPlayerMatrixSurface(request); // cached request must not log again
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[rankings] durable_to_rolling_fallback", {
      durableRows: 0, rollingRows: 2,
    });

    expect(buildEntityMetricRankingSurfacesMock).toHaveBeenCalledTimes(1);
    expect(buildContextualRankingsSurfacesMock).toHaveBeenCalledTimes(3);
    expect(response.meta).toMatchObject({
      sourceTable: "rolling_player_game_metrics",
      sourceTables: ["rolling_player_game_metrics", "skater_composite_ratings"],
      rankingSource: "fallback_rolling_player_game_metrics",
      rankingSourcePreference: "entity_metric_rankings",
      rankingSourceFallbackReason:
        "No entity_metric_rankings snapshot rows matched the request.",
    });
    } finally { warn.mockRestore(); }
  });

  // F11: an omitted min_gp uses the page's window floor (10 GP for the season
  // window); the metric's own TOI minimum (600 s for composites) still applies.
  it.each([
    { gp: 10, toi: 6000, minGp: null, minToi: null, confidence: "medium", qualified: true },
    { gp: 20, toi: 12000, minGp: null, minToi: null, confidence: "high", qualified: true },
    { gp: null, toi: 6000, minGp: null, minToi: null, confidence: "low", qualified: false },
    { gp: 10, toi: null, minGp: null, minToi: null, confidence: "low", qualified: false },
    { gp: 10, toi: 599, minGp: null, minToi: null, confidence: "low", qualified: false },
    { gp: 1, toi: 600, minGp: null, minToi: null, confidence: "low", qualified: false },
    { gp: 1, toi: 600, minGp: 1, minToi: null, confidence: "medium", qualified: true },
    { gp: 2, toi: 1200, minGp: 1, minToi: null, confidence: "high", qualified: true },
    { gp: 2, toi: 1200, minGp: 3, minToi: 1800, confidence: "low", qualified: false },
  ])("qualifies published composite cells and sorting against their sample minimums: %j", async ({ gp, toi, minGp, minToi, confidence, qualified }) => {
    buildContextualRankingsSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          surfaces.set(metricKey, {
            success: true,
            request: metricRequest,
            rankings: [1].map((id) => ({
              ...rankingRow(id, metricRequest),
              sample: {
                ...rankingRow(id, metricRequest).sample,
                gamesPlayed: gp,
                toiSeconds: toi,
              },
            })),
            meta: {
              generatedAt: "2026-06-08T00:00:00.000Z",
              snapshotDate: "2026-04-16",
              snapshotUpdatedAt: "2026-06-08T00:00:00.000Z",
              latestAvailableSnapshotDate: "2026-04-16",
              snapshotSelectionReason: "latest_available",
              sourceTable: "rolling_player_game_metrics",
              metric: {
                key: metricKey,
                displayName: metricKey,
                availabilityStatus: "available",
                higherIsBetter: true,
                description: null,
                formulaDescription: null,
                applicableStrengthStates: [request.strength],
                denominatorKey: null,
                denominatorDescription: null,
                sampleRequirements: null,
                methodologyVersion: null,
                methodologyUpdatedAt: null,
                sourceQualityFlags: [],
              },
              unavailable: false,
              rowCount: 1,
              limit: request.limit,
              message: null,
            },
          });
        }
        return surfaces;
      },
    );
    const query = mockCompositeRows([
      {
        player_id: 1,
        snapshot_date: "2026-04-16",
        updated_at: "2026-06-08T00:00:00.000Z",
        offense_rating_overall: null,
        offense_rating_deployment: 91.2,
        defense_rating_overall: null,
        defense_rating_deployment: 72.4,
        mcm_score: 88.6,
        beast_tier: "BEAST+",
        shoot_first_score: 80.1,
        pass_first_score: 65.2,
        play_driver_score: 83.4,
        results_luck_index: null,
        methodology_version: "contextual_composites_v1",
      },
    ]);

    const response = await buildPlayerMatrixSurface(
      parsePlayerMatrixRequest({
        season: "20252026",
        strength: "5v5",
        window: "season",
        sort_metric: "mcm_score",
        ...(minGp == null ? {} : { min_gp: String(minGp) }),
        ...(minToi == null ? {} : { min_toi_seconds: String(minToi) }),
        ranking_source: "fallback",
      }),
    );

    expect(response.rows[0]?.composite).toMatchObject({
      offenseRating: 91.2,
      defenseRating: 72.4,
      mcmScore: 88.6,
      beastTier: "BEAST+",
    });
    expect(response.rows[0]?.metrics.offense_rating).toMatchObject({
      formattedValue: "91.2",
      rawValue: 91.2,
      // Decision 74: the score is not a percentile; a sole qualified player
      // has the mid-rank percentile 50 in its cohort.
      percentile: qualified ? 50 : null,
      sampleConfidence: confidence,
      availabilityState: "available",
    });
    expect(response.rows[0]?.metrics.defense_rating).toMatchObject({
      formattedValue: "72.4",
      percentile: qualified ? 50 : null,
      sampleConfidence: confidence,
      availabilityState: "available",
    });
    expect(response.rows[0]?.metrics.mcm_score).toMatchObject({
      formattedValue: "88.6",
      percentile: qualified ? 50 : null,
      sampleConfidence: confidence,
      availabilityState: "available",
    });
    expect(response.rows[0]?.metrics.beast_tier).toMatchObject({
      formattedValue: "BEAST+",
      percentile: null,
      sampleConfidence: confidence,
      availabilityState: "available",
    });
    expect(response.rows[0]?.sample).toMatchObject({
      gamesPlayed: gp,
      toiSeconds: toi,
      confidence,
      minimumSampleMet: qualified,
    });
    expect(response.rows[0]?.sort).toMatchObject({
      rank: qualified ? 1 : null,
      percentile: qualified ? 50 : null,
      score: qualified ? 88.6 : null,
      rankScopes: { overall: { rank: qualified ? 1 : null, percentile: qualified ? 50 : null, qualifiedPeerCount: qualified ? 1 : 0 } },
    });
    expect(response.meta.sortMetricAvailableRowCount).toBe(qualified ? 1 : 0);
    expect(response.meta).toMatchObject({
      rankingSource: "fallback_rolling_player_game_metrics",
      compositeSourceTable: "skater_composite_ratings",
      sourceTables: ["rolling_player_game_metrics", "skater_composite_ratings"],
    });
    expect(query.range).toHaveBeenCalledWith(0, 999);
    const filtered = await buildPlayerMatrixSurface(parsePlayerMatrixRequest({
      season: "20252026", strength: "5v5", window: "season",
      sort_metric: "mcm_score", sample_confidence: "medium_plus",
      ...(minGp == null ? {} : { min_gp: String(minGp) }),
      ...(minToi == null ? {} : { min_toi_seconds: String(minToi) }),
      ranking_source: "fallback",
    }));
    expect(filtered.rows).toHaveLength(qualified ? 1 : 0);

    const metricSorted = await buildPlayerMatrixSurface(parsePlayerMatrixRequest({
      season: "20252026", strength: "5v5", window: "season",
      sort_metric: "points_per_60", ranking_source: "fallback",
      ...(minGp == null ? {} : { min_gp: String(minGp) }),
      ...(minToi == null ? {} : { min_toi_seconds: String(minToi) }),
    }));
    expect(metricSorted.rows[0]?.metrics.mcm_score).toMatchObject({
      sampleConfidence: confidence,
      percentile: qualified ? 50 : null,
    });
  });

  it("sorts by published Offense Rating and leaves missing composite rows unavailable", async () => {
    buildContextualRankingsSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          surfaces.set(metricKey, {
            success: true,
            request: metricRequest,
            rankings: [1, 2, 3].map((id) => rankingRow(id, metricRequest)),
            meta: {
              generatedAt: "2026-06-08T00:00:00.000Z",
              snapshotDate: "2026-04-16",
              snapshotUpdatedAt: "2026-06-08T00:00:00.000Z",
              latestAvailableSnapshotDate: "2026-04-16",
              snapshotSelectionReason: "latest_available",
              sourceTable: "rolling_player_game_metrics",
              metric: {
                key: metricKey,
                displayName: metricKey,
                availabilityStatus: "available",
                higherIsBetter: true,
                description: null,
                formulaDescription: null,
                applicableStrengthStates: [request.strength],
                denominatorKey: null,
                denominatorDescription: null,
                sampleRequirements: null,
                methodologyVersion: null,
                methodologyUpdatedAt: null,
                sourceQualityFlags: [],
              },
              unavailable: false,
              rowCount: 3,
              limit: request.limit,
              message: null,
            },
          });
        }
        return surfaces;
      },
    );
    mockCompositeRows([
      {
        player_id: 1,
        snapshot_date: "2026-04-16",
        updated_at: "2026-06-08T00:00:00.000Z",
        offense_rating_overall: 90,
        offense_rating_deployment: null,
        defense_rating_overall: 70,
        defense_rating_deployment: null,
        mcm_score: 85,
        beast_tier: "BEAST",
        results_luck_index: null,
        methodology_version: "contextual_composites_v1",
      },
      {
        player_id: 3,
        snapshot_date: "2026-04-16",
        updated_at: "2026-06-08T00:00:00.000Z",
        offense_rating_overall: 90,
        offense_rating_deployment: null,
        defense_rating_overall: null,
        defense_rating_deployment: null,
        mcm_score: 75,
        beast_tier: "MCM",
        results_luck_index: null,
        methodology_version: "contextual_composites_v1",
      },
    ]);

    const response = await buildPlayerMatrixSurface(
      parsePlayerMatrixRequest({
        season: "20252026",
        strength: "5v5",
        window: "season",
        sort_metric: "offense_rating",
        ranking_source: "fallback",
      }),
    );

    expect(response.meta.sortMetric).toBe("offense_rating");
    expect(response.meta.sortMetricAvailableRowCount).toBe(2);
    expect(response.rows.map((row) => row.entity.id)).toEqual([1, 3, 2]);
    // Two tied scores of 90 share rank 1 and the mid-rank percentile 50.
    expect(response.rows[0]?.sort).toMatchObject({
      rank: 1,
      percentile: 50,
      score: 90,
    });
    expect(response.rows[1]?.sort).toMatchObject({
      rank: 1,
      percentile: 50,
      score: 90,
    });
    expect(response.rows[2]?.sort).toMatchObject({
      rank: null,
      percentile: null,
    });
    expect(response.rows[2]?.metrics.offense_rating).toMatchObject({
      availabilityState: "unavailable",
      availabilityReason:
        "Composite rating row is not published for this player/context.",
    });
    expect(response.rows[1]?.metrics.defense_rating).toMatchObject({
      availabilityState: "unavailable",
      availabilityReason:
        "Composite metric is not available for this player/context.",
    });

    mockCompositeRows([]);
    clearPlayerMatrixSurfaceCachesForTests();
    const unpublished = await buildPlayerMatrixSurface(
      parsePlayerMatrixRequest({
        season: "20252026",
        strength: "all",
        window: "season",
        sort_metric: "mcm_score",
        ranking_source: "fallback",
      }),
    );
    expect(unpublished.meta.sortMetricAvailableRowCount).toBe(0);
    expect(unpublished.rows).toHaveLength(3);
    expect(unpublished.rows.every((row) => row.sort.percentile === null)).toBe(true);

    mockCompositeRows([
      { player_id: 1, snapshot_date: "2026-04-16", mcm_score: 0, methodology_version: "contextual_composites_v1" },
      { player_id: 3, snapshot_date: "2026-04-16", mcm_score: null, methodology_version: "contextual_composites_v1" },
    ]);
    clearPlayerMatrixSurfaceCachesForTests();
    const zeroAndMissing = await buildPlayerMatrixSurface(parsePlayerMatrixRequest({
      season: "20252026", strength: "all", window: "season", sort_metric: "mcm_score", ranking_source: "fallback",
    }));
    expect(zeroAndMissing.meta.sortMetricAvailableRowCount).toBe(1);
    expect(zeroAndMissing.rows[0]).toMatchObject({ entity: { id: 1 }, sort: { rank: 1, percentile: 50, score: 0, rankScopes: { overall: { qualifiedPeerCount: 1 } } } });
    expect(zeroAndMissing.rows[0]?.metrics.mcm_score).toMatchObject({ rawValue: 0, availabilityState: "available" });
    for (const id of [2, 3]) {
      const row = zeroAndMissing.rows.find(item => item.entity.id === id)!;
      expect(row.sort.percentile).toBeNull();
      expect(row.metrics.mcm_score).toMatchObject({ rawValue: null, availabilityState: "unavailable" });
    }
  });

  it("sorts composite rows by Results Luck instead of MCM when requested", async () => {
    buildContextualRankingsSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          surfaces.set(metricKey, {
            success: true,
            request: metricRequest,
            rankings: [1, 2].map((id) => rankingRow(id, metricRequest)),
            meta: {
              generatedAt: "2026-06-08T00:00:00.000Z",
              snapshotDate: "2026-04-16",
              snapshotUpdatedAt: "2026-06-08T00:00:00.000Z",
              latestAvailableSnapshotDate: "2026-04-16",
              snapshotSelectionReason: "latest_available",
              sourceTable: "rolling_player_game_metrics",
              metric: {
                key: metricKey,
                displayName: metricKey,
                availabilityStatus: "available",
                higherIsBetter: true,
                description: null,
                formulaDescription: null,
                applicableStrengthStates: [request.strength],
                denominatorKey: null,
                denominatorDescription: null,
                sampleRequirements: null,
                methodologyVersion: null,
                methodologyUpdatedAt: null,
                sourceQualityFlags: [],
              },
              unavailable: false,
              rowCount: 2,
              limit: request.limit,
              message: null,
            },
          });
        }
        return surfaces;
      },
    );
    mockCompositeRows([
      {
        player_id: 1,
        snapshot_date: "2026-04-16",
        updated_at: "2026-06-08T00:00:00.000Z",
        mcm_score: 99,
        beast_tier: "BEAST+",
        results_luck_index: 70,
        methodology_version: "contextual_composites_v1",
      },
      {
        player_id: 2,
        snapshot_date: "2026-04-16",
        updated_at: "2026-06-08T00:00:00.000Z",
        mcm_score: 80,
        beast_tier: "GOOD",
        results_luck_index: 120,
        methodology_version: "contextual_composites_v1",
      },
    ]);

    const response = await buildPlayerMatrixSurface(
      parsePlayerMatrixRequest({
        season: "20252026",
        strength: "5v5",
        window: "last20",
        sort_metric: "results_luck_index",
        ranking_source: "fallback",
      }),
    );

    expect(response.meta.sortMetric).toBe("results_luck_index");
    expect(response.rows[0]?.entity.id).toBe(2);
    // The index (120) is the score; the percentile is its cohort mid-rank.
    expect(response.rows[0]?.sort).toMatchObject({ rank: 1, percentile: 100, score: 120 });
    expect(response.rows[0]?.composite?.resultsLuckIndex).toBe(120);
  });

  it("keeps composite rank and percentile when the display sort is reversed (W2-4 A3)", async () => {
    buildContextualRankingsSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          surfaces.set(metricKey, {
            success: true,
            request: metricRequest,
            rankings: [1, 2].map((id) => rankingRow(id, metricRequest)),
            meta: {
              generatedAt: "2026-06-08T00:00:00.000Z", snapshotDate: "2026-04-16",
              snapshotUpdatedAt: "2026-06-08T00:00:00.000Z", latestAvailableSnapshotDate: "2026-04-16",
              snapshotSelectionReason: "latest_available", sourceTable: "rolling_player_game_metrics",
              metric: {
                key: metricKey, displayName: metricKey, availabilityStatus: "available", higherIsBetter: true,
                description: null, formulaDescription: null, applicableStrengthStates: [request.strength],
                denominatorKey: null, denominatorDescription: null, sampleRequirements: null,
                methodologyVersion: null, methodologyUpdatedAt: null, sourceQualityFlags: [],
              },
              unavailable: false, rowCount: 2, limit: request.limit, message: null,
            },
          });
        }
        return surfaces;
      },
    );
    mockCompositeRows([
      { player_id: 1, snapshot_date: "2026-04-16", mcm_score: 80, offense_rating_overall: 80, defense_rating_overall: 50, methodology_version: "fixture" },
      { player_id: 2, snapshot_date: "2026-04-16", mcm_score: 20, offense_rating_overall: 20, defense_rating_overall: 50, methodology_version: "fixture" },
    ]);
    const ranksFor = async (direction: "asc" | "desc") => {
      clearPlayerMatrixSurfaceCachesForTests();
      const response = await buildPlayerMatrixSurface(parsePlayerMatrixRequest({
        season: "20262027", strength: "5v5", window: "season",
        sort_metric: "mcm_score", sort_direction: direction, ranking_source: "fallback",
      }));
      return Object.fromEntries(response.rows.map((row) => [row.entity.id, {
        rank: row.sort.rank, percentile: row.sort.percentile, score: row.sort.score,
      }]));
    };
    const descending = await ranksFor("desc");
    // The defect: MCM 80 was rank 1 descending and rank 2 ascending.
    expect(await ranksFor("asc")).toEqual(descending);
    expect(descending[1]).toEqual({ rank: 1, percentile: 100, score: 80 });
    expect(descending[2]).toEqual({ rank: 2, percentile: 0, score: 20 });
  });

  it("normalizes stale unsupported page sizes to the default supported size", () => {
    const request = parsePlayerMatrixRequest({
      season: "20252026",
      page_size: "5",
    });

    expect(request.pageSize).toBe(10);
    expect(request.rankingSourcePreference).toBe("entity_metric_rankings");
  });
});
