import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createClientMock, fetchAccountabilityDashboardMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(() => ({ from: vi.fn() })),
  fetchAccountabilityDashboardMock: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({ createClient: createClientMock }));
vi.mock("lib/game-predictions/accountability", () => ({
  fetchAccountabilityDashboard: fetchAccountabilityDashboardMock,
}));

import handler from "../../../../../pages/api/v1/game-predictions/accountability";

function createMockApiContext(args?: { method?: string; query?: Record<string, string | string[]> }) {
  const response = {
    statusCode: 200,
    body: null as unknown,
    headers: {} as Record<string, string | string[]>,
    setHeader: vi.fn((key: string, value: string | string[]) => {
      response.headers[key] = value;
    }),
    status: vi.fn((code: number) => {
      response.statusCode = code;
      return response;
    }),
    json: vi.fn((payload: unknown) => {
      response.body = payload;
      return response;
    }),
  };
  return { req: { method: args?.method ?? "GET", query: args?.query ?? {} }, res: response };
}

const fixturePayload = {
  generatedAt: "2026-06-15T12:00:00.000Z",
  modelName: "fixture-model", modelVersion: "fixture-v1", featureSetVersion: "fixture-features",
  summary: {
    evaluatedGames: 0, correctGames: 0, wrongGames: 0, tieGames: 0,
    accuracy: null, rolling10Accuracy: null, rolling25Accuracy: null, rolling50Accuracy: null,
    brierScore: null, logLoss: null,
  },
  daily: [], candles: [],
};

describe("/api/v1/game-predictions/accountability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixture.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "invented-test-placeholder-only");
    fetchAccountabilityDashboardMock.mockResolvedValue(fixturePayload);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("retains successful payload, cache policy and request parameters", async () => {
    const { req, res } = createMockApiContext({
      query: {
        modelName: "fixture-model", modelVersion: "fixture-v1", featureSetVersion: "fixture-features",
        latestBacktest: "true", backtestRunId: "fixture-run", since: "2026-06-01", until: "2026-06-12", limit: "12",
      },
    });
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("s-maxage=300, stale-while-revalidate=900");
    expect(res.body).toEqual({ success: true, ...fixturePayload });
    expect(fetchAccountabilityDashboardMock).toHaveBeenCalledWith(expect.objectContaining({
      modelName: "fixture-model", modelVersion: "fixture-v1", featureSetVersion: "fixture-features",
      latestBacktest: true, backtestRunId: "fixture-run", fromDate: "2026-06-01", toDate: "2026-06-12", limit: 12,
    }));
  });

  it("retains the existing method error without invoking the reader", async () => {
    const { req, res } = createMockApiContext({ method: "POST" });
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(405);
    expect(res.headers.Allow).toBe("GET");
    expect(res.body).toEqual({ success: false, error: "Method not allowed" });
    expect(fetchAccountabilityDashboardMock).not.toHaveBeenCalled();
  });

  it.each([
    ["Error instance", new Error("SYNTHETIC_RELATION_MARKER_ONLY")],
    ["object rejection", { message: "SYNTHETIC_RELATION_MARKER_ONLY" }],
    ["string rejection", "SYNTHETIC_RELATION_MARKER_ONLY"],
    ["null rejection", null],
  ])("keeps public 500 errors generic and details server-only: %s", async (_label, rejection) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchAccountabilityDashboardMock.mockRejectedValueOnce(rejection);
    const { req, res } = createMockApiContext();
    await handler(req as never, res as never);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      success: false,
      code: "GAME_PREDICTION_ACCOUNTABILITY_UNAVAILABLE",
      error: "Unable to load prediction accountability",
    });
    expect(JSON.stringify(res.body)).not.toContain("SYNTHETIC_RELATION_MARKER_ONLY");
    expect(res.headers["Cache-Control"]).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("game-predictions accountability error", typeof rejection === "object" && rejection !== null && "message" in rejection ? rejection.message : rejection);
  });
});
