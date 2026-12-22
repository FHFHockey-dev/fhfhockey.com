import { beforeEach, describe, expect, it, vi } from "vitest";

const { generatePregamePredictionsForWindowMock, captureLiveH0FeaturesMock, auditInsertMock } = vi.hoisted(() => ({
  generatePregamePredictionsForWindowMock: vi.fn(),
  captureLiveH0FeaturesMock: vi.fn(),
  auditInsertMock: vi.fn(),
}));

vi.mock("lib/cron/withCronJobAudit", () => ({
  withCronJobAudit: (handler: any) => handler,
}));

vi.mock("utils/adminOnlyMiddleware", () => ({
  default: (handler: any) => handler,
}));

vi.mock("lib/game-predictions/workflow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lib/game-predictions/workflow")>()),
  generatePregamePredictionsForWindow: generatePregamePredictionsForWindowMock,
  captureLiveH0FeaturesWithoutPublishing: captureLiveH0FeaturesMock,
}));

vi.mock("lib/supabase/server", () => ({
  default: { from: vi.fn(() => ({ insert: auditInsertMock })) },
}));

import handler from "../../../../../pages/api/v1/game-predictions/forecast";

function createMockApiContext(args?: {
  method?: string;
  query?: Record<string, string>;
}) {
  const supabase = {
    from: vi.fn(),
  };
  const response = {
    statusCode: 200,
    body: null as unknown,
    headers: {} as Record<string, string | string[]>,
    setHeader(key: string, value: string | string[]) {
      response.headers[key] = value;
    },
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
      supabase,
    },
    res: response,
    supabase,
  };
}

describe("/api/v1/game-predictions/forecast", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    generatePregamePredictionsForWindowMock.mockResolvedValue({
      fromDate: "2026-06-15",
      toDate: "2026-06-22",
      sourceAsOfDate: "2026-06-15",
      requestedGames: 1,
      processedGames: 1,
      skippedGames: 0,
      stoppedForDeadline: false,
      dryRun: true,
      results: [],
    });
  });

  it("does not allow baseline bootstrap unless the query explicitly opts in", async () => {
    const { req, res, supabase } = createMockApiContext({
      query: {
        fromDate: "2026-06-15",
        toDate: "2026-06-22",
        predictionCutoffAt: "2026-06-15T16:00:00.000Z",
        dryRun: "true",
      },
    });

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(generatePregamePredictionsForWindowMock).toHaveBeenCalledWith(
      expect.objectContaining({
        client: supabase,
        fromDate: "2026-06-15",
        toDate: "2026-06-22",
        predictionCutoffAt: "2026-06-15T16:00:00.000Z",
        allowBaselineBootstrap: false,
        dryRun: true,
      }),
    );
  });

  it("admits the current lineup only for a live (default-cutoff) run", async () => {
    const live = createMockApiContext({ query: { fromDate: "2026-06-15", toDate: "2026-06-15" } });
    await handler(live.req as never, live.res as never);
    expect(generatePregamePredictionsForWindowMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ liveIssuance: true }),
    );

    const reconstruction = createMockApiContext({
      query: { fromDate: "2026-06-15", toDate: "2026-06-15", predictionCutoffAt: "2026-06-15T16:00:00.000Z" },
    });
    await handler(reconstruction.req as never, reconstruction.res as never);
    expect(generatePregamePredictionsForWindowMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ liveIssuance: false }),
    );
  });

  it("passes explicit baseline bootstrap opt-in to the workflow", async () => {
    const { req, res } = createMockApiContext({
      query: {
        fromDate: "2026-06-15",
        toDate: "2026-06-22",
        allowBaselineBootstrap: "true",
      },
    });

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(generatePregamePredictionsForWindowMock).toHaveBeenCalledWith(
      expect.objectContaining({
        allowBaselineBootstrap: true,
      }),
    );
  });

  it("rejects unsupported methods", async () => {
    const { req, res } = createMockApiContext({ method: "PUT" });

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(405);
    expect(generatePregamePredictionsForWindowMock).not.toHaveBeenCalled();
    expect(res.headers.Allow).toBe("GET, POST");
  });

  function windowResult(
    results: Array<{
      gameId: number;
      predictionId?: string | null;
      skippedReason?: string | null;
    }>,
  ) {
    const rows = results.map((row) => ({
      featureSnapshotId: row.predictionId ? "snapshot" : null,
      homeWinProbability: null,
      awayWinProbability: null,
      dryRun: false,
      predictionId: null,
      skippedReason: null,
      ...row,
    }));
    const processedGames = rows.filter((row) => !row.skippedReason).length;
    return {
      fromDate: "2026-10-18",
      toDate: "2026-10-18",
      sourceAsOfDate: "2026-10-18",
      requestedGames: rows.length,
      processedGames,
      skippedGames: rows.length - processedGames,
      stoppedForDeadline: false,
      dryRun: false,
      results: rows,
    };
  }

  async function runThroughCronAudit(result: ReturnType<typeof windowResult>) {
    generatePregamePredictionsForWindowMock.mockResolvedValue(result);
    const { withCronJobAudit } = await vi.importActual<
      typeof import("lib/cron/withCronJobAudit")
    >("lib/cron/withCronJobAudit");
    auditInsertMock.mockResolvedValue({ error: null });
    const { req, res } = createMockApiContext({ method: "GET" });
    await withCronJobAudit(handler as any, { jobName: "game-predictions-forecast" })(
      { ...req, url: "/api/v1/game-predictions/forecast" } as any,
      res as any,
    );
    return { body: res.body as any, audit: auditInsertMock.mock.calls.at(-1)?.[0] };
  }

  it("reports a no-production-model run as an explicit skipped state (decision 42)", async () => {
    const { body, audit } = await runThroughCronAudit(
      windowResult([
        { gameId: 1, skippedReason: "no_production_model_version" },
        { gameId: 2, skippedReason: "no_production_model_version" },
      ]),
    );

    expect(body).toMatchObject({
      skipped: true,
      outcome: "skipped",
      reason: "no_production_model",
      status: "no_production_model",
      persistedPredictions: 0,
      skippedGames: 2,
      noProductionModelGames: 2,
      failedGames: 0,
    });
    // The audit row keeps the skip queryable. Its top-level status column is
    // the Codex-owned wrapper's (success | failure | continued); a "skipped"
    // value there is proposed in CLAUDE-FIX-L22-CRON-SKIP-20261111.
    expect(audit.details.response).toContain('"outcome":"skipped"');
    expect(audit.details.responseOutcome).toMatchObject({
      status: "no_production_model",
    });
  });

  it("does not mark a window skipped when it persisted predictions", async () => {
    const { body } = await runThroughCronAudit(
      windowResult([{ gameId: 1, predictionId: "prediction-1" }]),
    );
    expect(body.skipped).toBeUndefined();
    expect(body.outcome).toBeUndefined();
  });

  it("fails the cron audit when a game errors instead of hiding it behind success", async () => {
    const { body, audit } = await runThroughCronAudit(
      windowResult([
        { gameId: 1, predictionId: "prediction-1" },
        { gameId: 2, skippedReason: "Missing team game rows for game 2" },
      ]),
    );

    expect(body).toMatchObject({
      success: false,
      status: "failed",
      persistedPredictions: 1,
      skippedGames: 1,
      failedGames: 1,
      error: "1 of 2 games failed. First, game 2: Missing team game rows for game 2",
    });
    expect(audit).toMatchObject({ status: "failure" });
    expect(audit.details.responseOutcome.error).toBe(body.error);
  });

  it("records a day with no games as a skip, not a success", async () => {
    const { body, audit } = await runThroughCronAudit(windowResult([]));
    expect(body).toMatchObject({ success: true, skipped: true, outcome: "skipped", reason: "no_games", status: "no_games" });
    expect(body.error).toBeUndefined();
    expect(audit).toMatchObject({ status: "skipped" });
  });

  it("reports persisted predictions when the window writes", async () => {
    const { body, audit } = await runThroughCronAudit(
      windowResult([
        { gameId: 1, predictionId: "prediction-1" },
        { gameId: 2, skippedReason: "prediction_cutoff_at_or_after_puck_drop" },
      ]),
    );

    expect(body).toMatchObject({
      success: true,
      status: "persisted",
      persistedPredictions: 1,
      skippedGames: 1,
      failedGames: 0,
    });
    expect(audit).toMatchObject({ status: "success" });
  });
});

describe("forecast time budget", () => {
  // Vercel stops the function at 240 s, so the pg_cron passes' own 240 s request would leave no time to finish and record the run.
  it.each([["240000", 220_000], ["220000", 220_000], ["60000", 60_000], [undefined, 220_000]])(
    "runs a request for %s ms with %s ms", async (maxRuntimeMs, expected) => {
      generatePregamePredictionsForWindowMock.mockClear();
      const { req, res } = createMockApiContext({ method: "GET", query: maxRuntimeMs ? { maxRuntimeMs } : {} });
      await handler(req as never, res as never);
      expect(generatePregamePredictionsForWindowMock).toHaveBeenCalledWith(expect.objectContaining({ maxRuntimeMs: expected }));
    });
});

describe("explicit single-game H0 feature-only canary", () => {
  const gameId = 2026020334;
  const query = { captureGameId: String(gameId), fromOffsetDays: "0", toOffsetDays: "0" };

  beforeEach(() => vi.clearAllMocks());

  it("reports captured, not published, and never calls normal generation", async () => {
    captureLiveH0FeaturesMock.mockResolvedValue({
      status: "captured_not_published", gameId, featureSnapshotId: "feature-id", duplicate: false,
    });
    const { req, res, supabase } = createMockApiContext({ query });
    await handler(req as never, res as never);
    expect(captureLiveH0FeaturesMock).toHaveBeenCalledWith({ client: supabase, gameId });
    expect(generatePregamePredictionsForWindowMock).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({
      status: "captured_not_published", outcome: "skipped", skipped: true, persistedPredictions: 0,
      result: { featureSnapshotId: "feature-id" },
    });
  });

  it("returns a refusal without falling back to generation", async () => {
    captureLiveH0FeaturesMock.mockResolvedValue({ status: "refused", gameId, reason: "production_model_present" });
    const { req, res } = createMockApiContext({ query });
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(409);
    expect(generatePregamePredictionsForWindowMock).not.toHaveBeenCalled();
  });

  const rejectedOverrides: Record<string, string>[] = [
    { fromOffsetDays: "1" },
    { sourceAsOfDate: "2026-11-16" },
    { predictionCutoffAt: "" },
    { fromDate: "2026-11-16" },
    { toDate: "2026-11-16" },
    { dryRun: "true" },
    { allowBaselineBootstrap: "true" },
    { captureGameId: "0" },
  ];
  it.each(rejectedOverrides)("rejects unexpected capture configuration %j", async overrides => {
    const { req, res } = createMockApiContext({ query: { ...query, ...overrides } });
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(400);
    expect(captureLiveH0FeaturesMock).not.toHaveBeenCalled();
    expect(generatePregamePredictionsForWindowMock).not.toHaveBeenCalled();
  });

  it("does not let scheduled GETs enable the canary", async () => {
    const { req, res } = createMockApiContext({ method: "GET", query });
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(400);
    expect(captureLiveH0FeaturesMock).not.toHaveBeenCalled();
  });
});
