import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  resolveRequestedGameIdsMock,
  ingestNhlApiRawGamesBestEffortMock,
  refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock,
  resolvePlayerStatsIncrementalSelectionMock,
  refreshTeamUnderlyingSummaryRowsForGameIdsMock,
} = vi.hoisted(() => ({
  resolveRequestedGameIdsMock: vi.fn(),
  ingestNhlApiRawGamesBestEffortMock: vi.fn(),
  refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock: vi.fn(),
  resolvePlayerStatsIncrementalSelectionMock: vi.fn(),
  refreshTeamUnderlyingSummaryRowsForGameIdsMock: vi.fn(),
}));

vi.mock("lib/cron/withCronJobAudit", () => ({
  withCronJobAudit: (handler: any) => handler,
}));

vi.mock("utils/adminOnlyMiddleware", () => ({
  default: (handler: any) => handler,
}));

vi.mock("lib/supabase/server", () => ({
  default: {},
}));

vi.mock("lib/supabase/Upserts/nhlRawGamecenterRoute", () => ({
  resolveRequestedGameIds: resolveRequestedGameIdsMock,
}));

vi.mock("lib/supabase/Upserts/nhlRawGamecenter.mjs", () => ({
  ingestNhlApiRawGamesBestEffort: ingestNhlApiRawGamesBestEffortMock,
}));

vi.mock("lib/underlying-stats/playerStatsSummaryRefresh", async (importOriginal) => ({
  ...await importOriginal<typeof import("lib/underlying-stats/playerStatsSummaryRefresh")>(),
  refreshPlayerUnderlyingSummarySnapshotsForGameIds:
    refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock,
}));

vi.mock("lib/underlying-stats/playerStatsRefreshWindow", () => ({
  resolvePlayerStatsIncrementalSelection:
    resolvePlayerStatsIncrementalSelectionMock,
}));

vi.mock("lib/underlying-stats/teamStatsSummaryRefresh", () => ({
  refreshTeamUnderlyingSummaryRowsForGameIds:
    refreshTeamUnderlyingSummaryRowsForGameIdsMock,
}));

const gateMocks = vi.hoisted(() => ({
  readGate: vi.fn(),
  acquireLease: vi.fn(),
  releaseLease: vi.fn(),
  recordStatus: vi.fn(),
}));

vi.mock("lib/underlying-stats/underlyingStatsIngestGate", async (importOriginal) => ({
  ...await importOriginal<typeof import("lib/underlying-stats/underlyingStatsIngestGate")>(),
  readUnderlyingStatsGameGate: gateMocks.readGate,
  acquireUnderlyingStatsIngestLease: gateMocks.acquireLease,
  releaseUnderlyingStatsIngestLease: gateMocks.releaseLease,
  recordUnderlyingStatsSummaryStatus: gateMocks.recordStatus,
}));

import handler from "../../../../../pages/api/v1/db/update-player-underlying-stats";
import { PlayerStatsSummaryWriteBusyError } from "lib/underlying-stats/playerStatsSummaryRefresh";

function createMockApiContext(args?: {
  method?: string;
  query?: Record<string, string>;
}) {
  const response = {
    statusCode: 200,
    body: null as unknown,
    setHeader: vi.fn(),
    status: vi.fn((code: number) => {
      response.statusCode = code;
      return response;
    }),
    json: vi.fn((payload: unknown) => {
      response.body = payload;
      return response;
    }),
  };

  return {
    req: {
      method: args?.method ?? "POST",
      query: args?.query ?? {},
      headers: {},
    },
    res: response,
  };
}

describe("/api/v1/db/update-player-underlying-stats", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    resolveRequestedGameIdsMock.mockResolvedValue({
      mode: "game",
      seasonId: 20252026,
      gameIds: [2025020955],
    });
    ingestNhlApiRawGamesBestEffortMock.mockResolvedValue({
      results: [
        {
          gameId: 2025020955,
          rosterCount: 40,
          eventCount: 326,
          shiftCount: 774,
          rawEndpointsStored: 4,
          idempotent: false,
        },
      ],
      failures: [],
    });
    refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock.mockResolvedValue({
      rowsUpserted: 1,
      migratedGameIds: [],
      rawBuildGameIds: [2025020955],
    });
    resolvePlayerStatsIncrementalSelectionMock.mockResolvedValue({
      mode: "incremental",
      seasonId: 20252026,
      requestedGameType: 2,
      startDate: "2026-04-04",
      endDate: "2026-04-05",
      latestCoveredDate: "2026-04-04",
      gameIds: [2025021184, 2025021196],
    });
    refreshTeamUnderlyingSummaryRowsForGameIdsMock.mockResolvedValue({
      rowsUpserted: 0,
      gameIdsProcessed: [],
    });
    gateMocks.readGate.mockResolvedValue({ check: "stale", normalizationStatus: "complete",
      normalizationFingerprint: "b".repeat(64), summaryFingerprint: null });
    gateMocks.acquireLease.mockResolvedValue("claimed");
    gateMocks.releaseLease.mockResolvedValue(undefined);
    gateMocks.recordStatus.mockResolvedValue({ written: 0 });
  });

  it("rebuilds team summaries for the same successfully ingested games", async () => {
    refreshTeamUnderlyingSummaryRowsForGameIdsMock.mockResolvedValue({
      rowsUpserted: 140,
      gameIdsProcessed: [2025020955],
    });
    const { req, res } = createMockApiContext({ query: { gameId: "2025020955" } });

    await handler(req as never, res as never);

    expect(refreshTeamUnderlyingSummaryRowsForGameIdsMock).toHaveBeenCalledWith({
      gameIds: [2025020955],
      seasonId: 20252026,
      requestedGameType: 2,
      shouldWarmLandingCache: true,
      supabase: {},
    });
    expect(res.body).toMatchObject({
      success: true,
      summaryRowsUpserted: 1,
      teamSummaryRowsUpserted: 140,
      rowsUpserted: 1281,
    });
  });

  it.each([2026020033, 2026020030, 2026020023, 2026020025, 2026020029])(
    "retains game %s writer contention without summarizing or warming a failed ingest",
    async (gameId) => {
      const message = JSON.stringify({
        code: "P0001", details: null, hint: null,
        message: "NHL_NORMALIZATION_WRITER_BUSY",
      });
      resolveRequestedGameIdsMock.mockResolvedValue({
        mode: "game", seasonId: 20262027, gameIds: [gameId],
      });
      ingestNhlApiRawGamesBestEffortMock.mockResolvedValue({
        results: [], failures: [{ gameId, message }],
      });
      const { req, res } = createMockApiContext({
        query: { gameId: String(gameId), warmLandingCache: "true" },
      });

      await handler(req as never, res as never);

      expect(ingestNhlApiRawGamesBestEffortMock).toHaveBeenCalledWith({}, [gameId]);
      expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).not.toHaveBeenCalled();
      expect(refreshTeamUnderlyingSummaryRowsForGameIdsMock).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(502);
      expect(res.body).toEqual({
        success: false,
        error: "Player underlying stats ingest failed for every requested game.",
        issues: [`${gameId}: ${message}`],
        failures: [{ gameId, message }],
      });
    },
  );

  it.each([false, true])("preserves capture diagnostics with partial success=%s", async (partialSuccess) => {
    const failure = {
      gameId: 2026020030,
      message: "NHL_NORMALIZATION_WRITER_BUSY",
      code: "P0001",
      stage: "capture_raw_sources",
      endpoint: "shiftcharts",
      attempts: 2,
    };
    const result = {
      gameId: 2026020031,
      rosterCount: 40,
      eventCount: 308,
      shiftCount: 703,
      rawEndpointsStored: 4,
      idempotent: false,
      rawCaptureBusyRetries: 1,
    };
    resolveRequestedGameIdsMock.mockResolvedValue({
      mode: "game",
      seasonId: 20262027,
      gameIds: partialSuccess ? [2026020030, 2026020031] : [2026020030],
    });
    ingestNhlApiRawGamesBestEffortMock.mockResolvedValue({
      results: partialSuccess ? [result] : [],
      failures: [failure],
    });
    const { req, res } = createMockApiContext({
      query: { gameId: "2026020030", warmLandingCache: "true" },
    });

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(partialSuccess ? 200 : 502);
    expect(res.body).toMatchObject({ success: partialSuccess, failures: [failure] });
    if (partialSuccess) {
      expect(res.body).toMatchObject({
        results: [result],
        failedGameIds: [2026020030],
        warmedLandingCache: false,
      });
      expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).toHaveBeenCalledWith({
        gameIds: [2026020031],
        seasonId: 20262027,
        requestedGameType: 2,
        shouldWarmLandingCache: false,
        shouldMigrateLegacySummaries: false,
        supabase: {},
      });
    } else {
      expect(res.body).not.toHaveProperty("rawRowsUpserted");
      expect(res.body).not.toHaveProperty("rowsUpserted");
      expect(res.body).not.toHaveProperty("results");
      expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).not.toHaveBeenCalled();
    }
  });

  it("reports summary-stage exhaustion without replaying normalization or claiming zero writes", async () => {
    refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock.mockRejectedValue(
      new PlayerStatsSummaryWriteBusyError([2026020039], 2),
    );
    const { req, res } = createMockApiContext();
    await handler(req as never, res as never);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      success: false,
      error: "NHL_NORMALIZATION_WRITER_BUSY",
      issues: ["NHL_NORMALIZATION_WRITER_BUSY"],
      summaryFailure: {
        code: "P0001", stage: "persist_player_summaries", endpoint: "landing",
        gameIds: [2026020039], attempts: 2,
      },
    });
    expect(ingestNhlApiRawGamesBestEffortMock).toHaveBeenCalledTimes(1);
    expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).toHaveBeenCalledTimes(1);
  });

  it("reports a statement timeout after raw ingest without claiming that no writes landed", async () => {
    refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock.mockRejectedValue({
      code: "57014", message: "canceling statement due to statement timeout",
      details: "UNSAFE_UPSTREAM_DETAILS",
    });
    const { req, res } = createMockApiContext();
    await handler(req as never, res as never);

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({
      success: false,
      error: "Underlying stats player_summary_refresh failed (statement_timeout; SQLSTATE 57014). Writes may have committed; verify before retry.",
      stageFailure: { stage: "player_summary_refresh", classification: "statement_timeout", sqlState: "57014", writes: "may_have_committed" },
    });
    expect(res.body).not.toHaveProperty("rowsUpserted");
    expect(JSON.stringify(res.body)).not.toContain("UNSAFE_UPSTREAM_DETAILS");
    expect(ingestNhlApiRawGamesBestEffortMock).toHaveBeenCalledTimes(1);
    expect(refreshTeamUnderlyingSummaryRowsForGameIdsMock).not.toHaveBeenCalled();
  });

  it.each([
    ["selection", "not_started", resolveRequestedGameIdsMock],
    ["raw_ingest", "may_have_committed", ingestNhlApiRawGamesBestEffortMock],
    ["team_summary_refresh", "may_have_committed", refreshTeamUnderlyingSummaryRowsForGameIdsMock],
  ])("identifies %s failures without echoing upstream detail", async (stage, writes, failedCall) => {
    failedCall.mockRejectedValue(new Error("UNSAFE_UPSTREAM_DETAILS"));
    const { req, res } = createMockApiContext();
    await handler(req as never, res as never);

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ success: false, stageFailure: { stage, classification: "unexpected_failure", sqlState: null, writes } });
    expect(JSON.stringify(res.body)).not.toContain("UNSAFE_UPSTREAM_DETAILS");
    expect(res.body).not.toHaveProperty("rowsUpserted");
  });

  it("does not claim a query cancellation was a statement timeout", async () => {
    refreshTeamUnderlyingSummaryRowsForGameIdsMock.mockRejectedValue({
      code: "57014", message: "canceling statement due to user request",
    });
    const { req, res } = createMockApiContext();
    await handler(req as never, res as never);

    expect(res.body).toMatchObject({ success: false, stageFailure: {
      stage: "team_summary_refresh", classification: "query_canceled", sqlState: "57014", writes: "may_have_committed",
    } });
  });

  it("retains a successful summary retry count", async () => {
    refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock.mockResolvedValue({
      rowsUpserted: 27, summaryWriteBusyRetries: 1,
      migratedGameIds: [], rawBuildGameIds: [2025020955],
    });
    const { req, res } = createMockApiContext();
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true, summaryRowsUpserted: 27, summaryWriteBusyRetries: 1,
    });
    expect(ingestNhlApiRawGamesBestEffortMock).toHaveBeenCalledTimes(1);
  });

  it("refreshes raw gamecenter inputs and per-game player summaries for one game", async () => {
    const { req, res } = createMockApiContext({
      query: {
        gameId: "2025020955",
      },
    });

    await handler(req as never, res as never);

    expect(resolveRequestedGameIdsMock).toHaveBeenCalledWith(req.query, {});
    expect(ingestNhlApiRawGamesBestEffortMock).toHaveBeenCalledWith({}, [2025020955]);
    expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).toHaveBeenCalledWith({
      gameIds: [2025020955],
      seasonId: 20252026,
      requestedGameType: 2,
      shouldWarmLandingCache: true,
      shouldMigrateLegacySummaries: false,
      supabase: {},
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.body).toEqual({
      success: true,
      route: "/api/v1/db/update-player-underlying-stats",
      mode: "game",
      seasonId: 20252026,
      requestedGameCount: 1,
      processedGameCount: 1,
      failedGameCount: 0,
      gameIds: [2025020955],
      rawRowsUpserted: 1140,
      summaryRowsUpserted: 1,
      teamSummaryRowsUpserted: 0,
      rowsUpserted: 1141,
      warmedLandingCache: true,
      results: [
        {
          gameId: 2025020955,
          rosterCount: 40,
          eventCount: 326,
          shiftCount: 774,
          rawEndpointsStored: 4,
          idempotent: false,
        },
      ],
      message:
        "Player underlying stats ingest completed. Raw NHL gamecenter payloads were refreshed first, then per-game player and team underlying summaries were rebuilt.",
    });
  });

  it("reports an idempotent raw replay as zero writes while rebuilding the player summary", async () => {
    ingestNhlApiRawGamesBestEffortMock.mockResolvedValue({
      results: [
        {
          gameId: 2025020955,
          rosterCount: 40,
          eventCount: 326,
          shiftCount: 774,
          rawEndpointsStored: 4,
          idempotent: true,
        },
      ],
      failures: [],
    });

    const { req, res } = createMockApiContext({
      query: {
        gameId: "2025020955",
      },
    });

    await handler(req as never, res as never);

    expect(res.body).toMatchObject({
      rawRowsUpserted: 0,
      summaryRowsUpserted: 1,
      rowsUpserted: 1,
      results: [
        {
          gameId: 2025020955,
          idempotent: true,
        },
      ],
    });
  });

  it("returns early when the selection resolves to no games", async () => {
    resolveRequestedGameIdsMock.mockResolvedValue({
      mode: "date_range",
      seasonId: 20252026,
      gameIds: [],
    });

    const { req, res } = createMockApiContext({
      query: {
        startDate: "2026-04-02",
        endDate: "2026-04-02",
      },
    });

    await handler(req as never, res as never);

    expect(ingestNhlApiRawGamesBestEffortMock).not.toHaveBeenCalled();
    expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.body).toEqual({
      success: true,
      route: "/api/v1/db/update-player-underlying-stats",
      mode: "date_range",
      seasonId: 20252026,
      requestedGameCount: 0,
      gameIds: [],
      rawRowsUpserted: 0,
      summaryRowsUpserted: 0,
      teamSummaryRowsUpserted: 0,
      rowsUpserted: 0,
      warmedLandingCache: false,
      results: [],
      message: "No matching games found for the requested selection.",
    });
  });

  it("supports incremental refresh from the latest covered date through current finished games", async () => {
    ingestNhlApiRawGamesBestEffortMock.mockResolvedValue({
      results: [
        {
          gameId: 2025021184,
          rosterCount: 80,
          eventCount: 600,
          shiftCount: 1200,
          rawEndpointsStored: 8,
          idempotent: false,
        },
      ],
      failures: [],
    });
    refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock.mockResolvedValue({
      rowsUpserted: 2,
      migratedGameIds: [],
      rawBuildGameIds: [2025021184, 2025021196],
    });

    const { req, res } = createMockApiContext({
      query: {
        incremental: "true",
        warmLandingCache: "true",
      },
    });

    await handler(req as never, res as never);

    expect(resolveRequestedGameIdsMock).not.toHaveBeenCalled();
    expect(resolvePlayerStatsIncrementalSelectionMock).toHaveBeenCalledWith({
      seasonId: null,
      requestedGameType: null,
      supabase: {},
    });
    expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).toHaveBeenCalledWith({
      gameIds: [2025021184],
      seasonId: 20252026,
      requestedGameType: 2,
      shouldWarmLandingCache: true,
      shouldMigrateLegacySummaries: false,
      supabase: {},
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.body).toEqual({
      success: true,
      route: "/api/v1/db/update-player-underlying-stats",
      mode: "incremental",
      seasonId: 20252026,
      startDate: "2026-04-04",
      endDate: "2026-04-05",
      latestCoveredDate: "2026-04-04",
      requestedGameCount: 2,
      processedGameCount: 1,
      failedGameCount: 0,
      gameIds: [2025021184, 2025021196],
      rawRowsUpserted: 1880,
      summaryRowsUpserted: 2,
      teamSummaryRowsUpserted: 0,
      rowsUpserted: 1882,
      warmedLandingCache: true,
      results: [
        {
          gameId: 2025021184,
          rosterCount: 80,
          eventCount: 600,
          shiftCount: 1200,
          rawEndpointsStored: 8,
          idempotent: false,
        },
      ],
      message:
        "Player underlying stats ingest completed. Raw NHL gamecenter payloads were refreshed first, then per-game player and team underlying summaries were rebuilt.",
    });
  });

  it("receipts only the batch whose summary-status write stored, with that batch's own stamp, across a minute boundary", async () => {
    const fp = "c".repeat(64);
    resolvePlayerStatsIncrementalSelectionMock.mockResolvedValue({ mode: "incremental", seasonId: 20262027, requestedGameType: 2,
      startDate: "2026-12-20", endDate: "2026-12-20", latestCoveredDate: "2026-12-20", gameIds: [2026020578, 2026020579, 2026020580] });
    const raw = (gameId: number) => ({ gameId, rosterCount: 40, eventCount: 300, shiftCount: 700, rawEndpointsStored: 4, idempotent: false,
      normalizationFingerprint: fp, normalizationVersion: 1 });
    ingestNhlApiRawGamesBestEffortMock
      .mockResolvedValueOnce({ results: [raw(2026020578), raw(2026020579)], failures: [] })
      .mockResolvedValueOnce({ results: [raw(2026020580)], failures: [] });
    refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock
      .mockResolvedValueOnce({ rowsUpserted: 2, migratedGameIds: [], rawBuildGameIds: [2026020578, 2026020579], summaryGameIds: [2026020578, 2026020579] })
      .mockResolvedValueOnce({ rowsUpserted: 1, migratedGameIds: [], rawBuildGameIds: [2026020580], summaryGameIds: [2026020580] });
    refreshTeamUnderlyingSummaryRowsForGameIdsMock
      .mockResolvedValueOnce({ rowsUpserted: 4, gameIdsProcessed: [2026020578, 2026020579], gameIdsWithRows: [2026020578, 2026020579] })
      .mockResolvedValueOnce({ rowsUpserted: 2, gameIdsProcessed: [2026020580], gameIdsWithRows: [2026020580] });
    // Batch 1 stores its markers at 09:35:59.912Z; batch 2 (after the minute turns) fails to write them.
    gateMocks.recordStatus
      .mockResolvedValueOnce({ written: 2, completedAt: "2026-12-21T09:35:59.912Z" })
      .mockResolvedValueOnce({ written: 0, error: "summary_status_write_failed" });
    const { req, res } = createMockApiContext({ query: { incremental: "true", catchUp: "true", batchSize: "2" } });

    await handler(req as never, res as never);

    expect(gateMocks.recordStatus).toHaveBeenCalledTimes(2);
    expect((res.body as any).summaryBatches).toEqual([{ completedAt: "2026-12-21T09:35:59.912Z", gameIds: [2026020578, 2026020579] }]);
    expect(JSON.stringify((res.body as any).summaryBatches)).not.toContain("2026020580");
    expect((res.body as any).summaryStatus).toEqual({ written: 2, error: "summary_status_write_failed" });
  });

  it("supports batched catch-up mode for incremental refreshes", async () => {
    resolvePlayerStatsIncrementalSelectionMock.mockResolvedValue({
      mode: "incremental",
      seasonId: 20252026,
      requestedGameType: 2,
      startDate: "2026-04-04",
      endDate: "2026-04-05",
      latestCoveredDate: "2026-04-04",
      gameIds: [2025021184, 2025021196, 2025021197],
    });
    ingestNhlApiRawGamesBestEffortMock
      .mockResolvedValueOnce({
        results: [
          {
            gameId: 2025021184,
            rosterCount: 10,
            eventCount: 20,
            shiftCount: 30,
            rawEndpointsStored: 4,
            idempotent: false,
          },
          {
            gameId: 2025021196,
            rosterCount: 40,
            eventCount: 50,
            shiftCount: 60,
            rawEndpointsStored: 4,
            idempotent: false,
          },
        ],
        failures: [],
      })
      .mockResolvedValueOnce({
        results: [
          {
            gameId: 2025021197,
            rosterCount: 70,
            eventCount: 80,
            shiftCount: 90,
            rawEndpointsStored: 4,
            idempotent: false,
          },
        ],
        failures: [],
      });
    refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock
      .mockResolvedValueOnce({
        rowsUpserted: 2,
        migratedGameIds: [],
        rawBuildGameIds: [2025021184, 2025021196],
      })
      .mockResolvedValueOnce({
        rowsUpserted: 1,
        migratedGameIds: [],
        rawBuildGameIds: [2025021197],
      });

    const { req, res } = createMockApiContext({
      query: {
        incremental: "true",
        catchUp: "true",
        batchSize: "2",
        warmLandingCache: "true",
      },
    });

    await handler(req as never, res as never);

    expect(ingestNhlApiRawGamesBestEffortMock).toHaveBeenNthCalledWith(1, {}, [
      2025021184,
      2025021196,
    ]);
    expect(ingestNhlApiRawGamesBestEffortMock).toHaveBeenNthCalledWith(2, {}, [2025021197]);
    expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).toHaveBeenNthCalledWith(1, {
      gameIds: [2025021184, 2025021196],
      seasonId: 20252026,
      requestedGameType: 2,
      shouldWarmLandingCache: false,
      shouldMigrateLegacySummaries: false,
      supabase: {},
    });
    expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).toHaveBeenNthCalledWith(2, {
      gameIds: [2025021197],
      seasonId: 20252026,
      requestedGameType: 2,
      shouldWarmLandingCache: true,
      shouldMigrateLegacySummaries: false,
      supabase: {},
    });
    expect(res.body).toEqual({
      success: true,
      route: "/api/v1/db/update-player-underlying-stats",
      mode: "incremental",
      seasonId: 20252026,
      startDate: "2026-04-04",
      endDate: "2026-04-05",
      latestCoveredDate: "2026-04-04",
      catchUpCompleted: true,
      batchSize: 2,
      batchesProcessed: 2,
      requestedGameCount: 3,
      processedGameCount: 3,
      failedGameCount: 0,
      gameIds: [2025021184, 2025021196, 2025021197],
      rawRowsUpserted: 450,
      summaryRowsUpserted: 3,
      teamSummaryRowsUpserted: 0,
      rowsUpserted: 453,
      warmedLandingCache: true,
      results: [
        {
          gameId: 2025021184,
          rosterCount: 10,
          eventCount: 20,
          shiftCount: 30,
          rawEndpointsStored: 4,
          idempotent: false,
        },
        {
          gameId: 2025021196,
          rosterCount: 40,
          eventCount: 50,
          shiftCount: 60,
          rawEndpointsStored: 4,
          idempotent: false,
        },
        {
          gameId: 2025021197,
          rosterCount: 70,
          eventCount: 80,
          shiftCount: 90,
          rawEndpointsStored: 4,
          idempotent: false,
        },
      ],
      message:
        "Player underlying stats ingest completed. Raw NHL gamecenter payloads were refreshed first, then per-game player and team underlying summaries were rebuilt.",
    });
  });

  it("returns partial success details when one or more games fail during catch-up", async () => {
    resolvePlayerStatsIncrementalSelectionMock.mockResolvedValue({
      mode: "incremental",
      seasonId: 20252026,
      requestedGameType: 2,
      startDate: "2026-04-04",
      endDate: "2026-04-05",
      latestCoveredDate: "2026-04-04",
      gameIds: [2025021184, 2025021196],
    });
    ingestNhlApiRawGamesBestEffortMock.mockResolvedValue({
      results: [
        {
          gameId: 2025021184,
          rosterCount: 10,
          eventCount: 20,
          shiftCount: 30,
          rawEndpointsStored: 4,
          idempotent: false,
        },
      ],
      failures: [{ gameId: 2025021196, message: "TypeError: fetch failed" }],
    });
    refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock.mockResolvedValue({
      rowsUpserted: 1,
      migratedGameIds: [],
      rawBuildGameIds: [2025021184],
    });

    const { req, res } = createMockApiContext({
      query: {
        incremental: "true",
        catchUp: "true",
        warmLandingCache: "true",
      },
    });

    await handler(req as never, res as never);

    expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).toHaveBeenCalledWith({
      gameIds: [2025021184],
      seasonId: 20252026,
      requestedGameType: 2,
      shouldWarmLandingCache: false,
      shouldMigrateLegacySummaries: false,
      supabase: {},
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.body).toEqual({
      success: true,
      route: "/api/v1/db/update-player-underlying-stats",
      mode: "incremental",
      seasonId: 20252026,
      startDate: "2026-04-04",
      endDate: "2026-04-05",
      latestCoveredDate: "2026-04-04",
      catchUpCompleted: false,
      batchSize: 5,
      batchesProcessed: 1,
      requestedGameCount: 2,
      processedGameCount: 1,
      failedGameCount: 1,
      failedGameIds: [2025021196],
      failures: [{ gameId: 2025021196, message: "TypeError: fetch failed" }],
      gameIds: [2025021184, 2025021196],
      rawRowsUpserted: 60,
      summaryRowsUpserted: 1,
      teamSummaryRowsUpserted: 0,
      rowsUpserted: 61,
      warmedLandingCache: false,
      results: [
        {
          gameId: 2025021184,
          rosterCount: 10,
          eventCount: 20,
          shiftCount: 30,
          rawEndpointsStored: 4,
          idempotent: false,
        },
      ],
      message:
        "Player underlying stats ingest completed with partial failures. Successful games were refreshed and summarized; failed games can be retried with the same URL.",
    });
  });

  describe("lineCombinations trigger gate (skipIfComplete=true)", () => {
    const fingerprint = "a".repeat(64);
    const triggerQuery = { gameId: "2026020456", warmLandingCache: "true", skipIfComplete: "true" };

    beforeEach(() => {
      resolveRequestedGameIdsMock.mockResolvedValue({ mode: "game", seasonId: 20262027, gameIds: [2026020456] });
      ingestNhlApiRawGamesBestEffortMock.mockResolvedValue({
        results: [{ gameId: 2026020456, rosterCount: 40, eventCount: 340, shiftCount: 779, rawEndpointsStored: 4,
          idempotent: true, normalizationVersion: 1, normalizationFingerprint: fingerprint }],
        failures: [],
      });
      refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock.mockResolvedValue({
        rowsUpserted: 137, migratedGameIds: [], rawBuildGameIds: [2026020456], summaryGameIds: [2026020456] });
      refreshTeamUnderlyingSummaryRowsForGameIdsMock.mockResolvedValue({
        rowsUpserted: 140, gameIdsProcessed: [2026020456], gameIdsWithRows: [2026020456] });
    });

    it("returns an explicit skip and writes nothing when the game is already current", async () => {
      gateMocks.readGate.mockResolvedValue({ check: "current", normalizationStatus: "complete",
        normalizationFingerprint: fingerprint, summaryFingerprint: fingerprint });
      const { req, res } = createMockApiContext({ query: triggerQuery });

      await handler(req as never, res as never);

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({ success: true, skipped: true, reason: "underlying_stats_current",
        normalizationFingerprint: fingerprint, gameIds: [2026020456], rowsUpserted: 0, ingestGate: { check: "current" } });
      expect(gateMocks.readGate).toHaveBeenCalledWith({}, 2026020456);
      expect(ingestNhlApiRawGamesBestEffortMock).not.toHaveBeenCalled();
      expect(refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock).not.toHaveBeenCalled();
      expect(gateMocks.acquireLease).not.toHaveBeenCalled();
      expect(gateMocks.recordStatus).not.toHaveBeenCalled();
    });

    it("ingests a stale or late game under the lease, records its fingerprint and releases the lease", async () => {
      gateMocks.recordStatus.mockResolvedValue({ written: 1 });
      const { req, res } = createMockApiContext({ query: triggerQuery });

      await handler(req as never, res as never);

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({ success: true, ingestGate: { check: "stale", lease: "claimed" },
        summaryStatus: { written: 1 } });
      expect((res.body as any).skipped).toBeUndefined();
      expect(ingestNhlApiRawGamesBestEffortMock).toHaveBeenCalledWith({}, [2026020456]);
      expect(gateMocks.recordStatus).toHaveBeenCalledWith({}, [
        { gameId: 2026020456, normalizationFingerprint: fingerprint, normalizationVersion: 1 }]);
      const owner = gateMocks.acquireLease.mock.calls[0]![1].owner;
      expect(owner).toMatch(/^per-game:2026020456:/);
      expect(gateMocks.releaseLease).toHaveBeenCalledWith({}, owner);
    });

    it("receipts the stored batch stamp ahead of failures and results, and only for a fully stored batch", async () => {
      gateMocks.recordStatus.mockResolvedValue({ written: 1, completedAt: "2026-12-21T09:35:30.110Z" });
      const { req, res } = createMockApiContext({ query: triggerQuery });
      await handler(req as never, res as never);
      expect((res.body as any).summaryBatches).toEqual([{ completedAt: "2026-12-21T09:35:30.110Z", gameIds: [2026020456] }]);
      const keys = Object.keys(res.body as any);
      expect(keys.indexOf("summaryBatches")).toBeLessThan(keys.indexOf("results"));
      expect(keys.indexOf("summaryBatches")).toBeLessThan(keys.indexOf("requestedGameCount"));

      gateMocks.recordStatus.mockResolvedValue({ written: 0, error: "summary_status_write_failed" });
      const failed = createMockApiContext({ query: triggerQuery });
      await handler(failed.req as never, failed.res as never);
      expect((failed.res.body as any).summaryBatches).toBeUndefined();
    });

    it("records no marker for a game whose team phase built no rows, so the next trigger ingests it again", async () => {
      refreshTeamUnderlyingSummaryRowsForGameIdsMock.mockResolvedValue({
        rowsUpserted: 0, gameIdsProcessed: [2026020456], gameIdsWithRows: [] });
      const { req, res } = createMockApiContext({ query: triggerQuery });

      await handler(req as never, res as never);

      expect(res.statusCode).toBe(200);
      expect(gateMocks.recordStatus).not.toHaveBeenCalled();
      expect((res.body as any).summaryStatus).toBeUndefined();
    });

    it("records no marker for a game whose player phase built no summary partitions", async () => {
      refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock.mockResolvedValue({
        rowsUpserted: 0, migratedGameIds: [], rawBuildGameIds: [2026020456], summaryGameIds: [] });
      const { req, res } = createMockApiContext({ query: triggerQuery });

      await handler(req as never, res as never);

      expect(res.statusCode).toBe(200);
      expect(gateMocks.recordStatus).not.toHaveBeenCalled();
    });

    it("still ingests when the gate or the lease is unavailable (fail open)", async () => {
      gateMocks.readGate.mockResolvedValue({ check: "unavailable" });
      gateMocks.acquireLease.mockResolvedValue("unavailable");
      const { req, res } = createMockApiContext({ query: triggerQuery });

      await handler(req as never, res as never);

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({ success: true, ingestGate: { check: "unavailable", lease: "unavailable" } });
      expect(ingestNhlApiRawGamesBestEffortMock).toHaveBeenCalledTimes(1);
      expect(gateMocks.releaseLease).not.toHaveBeenCalled();
    });

    it("releases the lease when the summary write fails", async () => {
      refreshPlayerUnderlyingSummarySnapshotsForGameIdsMock.mockRejectedValueOnce(
        new PlayerStatsSummaryWriteBusyError([2026020456], 1));
      const { req, res } = createMockApiContext({ query: triggerQuery });

      await handler(req as never, res as never);

      expect(res.statusCode).toBe(500);
      expect(gateMocks.releaseLease).toHaveBeenCalledTimes(1);
      expect(gateMocks.recordStatus).not.toHaveBeenCalled();
    });

    it("leaves scheduled and manual calls ungated but records their completed games", async () => {
      resolveRequestedGameIdsMock.mockResolvedValue({ mode: "date_range", seasonId: 20262027, gameIds: [2026020456] });
      const { req, res } = createMockApiContext({ method: "GET",
        query: { startDate: "2026-12-03", endDate: "2026-12-03", warmLandingCache: "true" } });

      await handler(req as never, res as never);

      expect(res.statusCode).toBe(200);
      expect(gateMocks.readGate).not.toHaveBeenCalled();
      expect(gateMocks.acquireLease).not.toHaveBeenCalled();
      expect(gateMocks.recordStatus).toHaveBeenCalledTimes(1);
      expect((res.body as any).ingestGate).toBeUndefined();
    });

    it("serializes a 12-game trigger fan-out so no invocation fails on writer contention", async () => {
      // A writer that fails BUSY whenever another ingest overlaps it, like the statement-global try-lock.
      let inFlight = 0;
      let overlaps = 0;
      ingestNhlApiRawGamesBestEffortMock.mockImplementation(async (_client: unknown, ids: number[]) => {
        if (inFlight > 0) {
          overlaps += 1;
          return { results: [], failures: [{ gameId: ids[0], message: "NHL_NORMALIZATION_WRITER_BUSY", code: "P0001",
            stage: "capture_raw_sources", endpoint: "boxscore", attempts: 2 }] };
        }
        inFlight += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return { results: [{ gameId: ids[0], rosterCount: 40, eventCount: 300, shiftCount: 700, rawEndpointsStored: 4,
          idempotent: true, normalizationVersion: 1, normalizationFingerprint: fingerprint }], failures: [] };
      });
      const runFanOut = async () => {
        const games = Array.from({ length: 12 }, (_, index) => 2026020448 + index);
        resolveRequestedGameIdsMock.mockImplementation(async (query: any) =>
          ({ mode: "game", seasonId: 20262027, gameIds: [Number(query.gameId)] }));
        const contexts = games.map((gameId) => createMockApiContext({ query: { ...triggerQuery, gameId: String(gameId) } }));
        await Promise.all(contexts.map(({ req, res }) => handler(req as never, res as never)));
        return contexts.map(({ res }) => res.statusCode);
      };

      // Control: no lease (unavailable) reproduces the Dec 4 pattern.
      gateMocks.acquireLease.mockResolvedValue("unavailable");
      const unserialized = await runFanOut();
      expect(unserialized.filter((code) => code === 502).length).toBeGreaterThan(0);

      // With the singleton lease every invocation waits its turn.
      overlaps = 0;
      let holder: string | null = null;
      const waiters: Array<() => void> = [];
      gateMocks.acquireLease.mockImplementation(async (_client: unknown, { owner }: { owner: string }) => {
        while (holder !== null) await new Promise<void>((resolve) => waiters.push(resolve));
        holder = owner;
        return "claimed";
      });
      gateMocks.releaseLease.mockImplementation(async (_client: unknown, owner: string) => {
        if (holder === owner) holder = null;
        waiters.splice(0).forEach((wake) => wake());
      });
      const serialized = await runFanOut();
      expect(serialized).toEqual(Array(12).fill(200));
      expect(overlaps).toBe(0);
    });
  });
});
