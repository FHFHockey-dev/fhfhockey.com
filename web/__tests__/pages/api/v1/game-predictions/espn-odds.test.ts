import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EspnGameOdds } from "lib/game-predictions/espnOdds";

const { createClientMock, persistedMock, liveMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(() => ({ from: vi.fn() })),
  persistedMock: vi.fn(),
  liveMock: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: createClientMock }));
vi.mock("lib/game-predictions/espnOdds", async (importOriginal) => ({
  ...await importOriginal<typeof import("lib/game-predictions/espnOdds")>(),
  fetchPersistedEspnNhlOddsSnapshots: persistedMock,
  fetchEspnNhlOdds: liveMock,
}));
import handler from "../../../../../pages/api/v1/game-predictions/espn-odds";
import { EspnOddsHttpError } from "lib/game-predictions/espnOdds";

const fixtureDate = "2026-06-15";
const fixedNow = "2026-06-15T12:00:00.000Z";
const cache = "s-maxage=300, stale-while-revalidate=900";
const marker = "SYNTHETIC_UPSTREAM_MARKER_ONLY";
function ctx(method = "GET", query: Record<string, string> = { since: fixtureDate, until: fixtureDate }) {
  const response = {
    statusCode: 200, body: null as unknown, headers: {} as Record<string, string>,
    setHeader: vi.fn((key: string, value: string) => { response.headers[key] = value; }),
    status: vi.fn((code: number) => { response.statusCode = code; return response; }),
    json: vi.fn((body: unknown) => { response.body = body; return response; }),
  };
  return { req: { method, query }, res: response };
}
const odds: EspnGameOdds = {
  gameId: "fixture-game", requestedDate: fixtureDate, localDate: fixtureDate,
  name: null, date: null, status: null, homeTeam: "AAA", awayTeam: "BBB", provider: "fixture",
  moneyline: { home: "-120", away: "+110" },
  spread: { home: { line: null, odds: null }, away: { line: null, odds: null } },
  total: { over: { line: null, odds: null }, under: { line: null, odds: null } },
};
const persisted = { ...odds, provider: "fixture-persisted" };
const envelope = { generatedAt: fixedNow };

describe("public ESPN odds API", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(fixedNow));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixture.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "invented-placeholder-only");
    persistedMock.mockResolvedValue([]);
    liveMock.mockResolvedValue([]);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it("keeps method rejection fixed without source calls", async () => {
    const { req, res } = ctx("POST"); await handler(req as never, res as never);
    expect(res.statusCode).toBe(405);
    expect(res.headers).toEqual({ Allow: "GET" });
    expect(res.body).toEqual({ success: false, ...envelope, count: 0, odds: [], error: "Method not allowed" });
    expect(persistedMock).not.toHaveBeenCalled(); expect(liveMock).not.toHaveBeenCalled();
  });
  it("preserves dates, merge priority, success body and cache", async () => {
    persistedMock.mockResolvedValue([persisted]); liveMock.mockResolvedValue([odds]);
    const { req, res } = ctx(); await handler(req as never, res as never);
    expect(persistedMock).toHaveBeenCalledWith(expect.objectContaining({ dates: [fixtureDate] }));
    expect(liveMock).toHaveBeenCalledWith([fixtureDate]);
    expect(res.statusCode).toBe(200); expect(res.headers).toEqual({ "Cache-Control": cache });
    expect(res.body).toEqual({ success: true, ...envelope, count: 1, odds: [persisted] });
  });
  it("retains persisted fallback on source failure", async () => {
    persistedMock.mockResolvedValue([persisted]); liveMock.mockRejectedValue(new Error(marker));
    const { req, res } = ctx(); await handler(req as never, res as never);
    expect(res.statusCode).toBe(200); expect(res.headers).toEqual({ "Cache-Control": cache });
    expect(res.body).toEqual({ success: true, ...envelope, count: 1, odds: [persisted] });
  });
  it("retains live fallback and server warning after persisted failure", async () => {
    persistedMock.mockRejectedValue(new Error(marker)); liveMock.mockResolvedValue([odds]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { req, res } = ctx(); await handler(req as never, res as never);
    expect(res.statusCode).toBe(200); expect(res.headers).toEqual({ "Cache-Control": cache });
    expect(res.body).toEqual({ success: true, ...envelope, count: 1, odds: [odds] });
    expect(warn).toHaveBeenCalledWith("game-predictions persisted odds lookup failed", marker);
  });
  it("preserves genuine empty success", async () => {
    const { req, res } = ctx(); await handler(req as never, res as never);
    expect(res.statusCode).toBe(200); expect(res.headers).toEqual({ "Cache-Control": cache });
    expect(res.body).toEqual({ success: true, ...envelope, count: 0, odds: [] });
  });
  it.each([
    ["Error", new Error(marker), marker],
    ["object", { message: marker }, marker],
    ["string", marker, marker],
    ["null", null, null],
    ["typed provider error", new EspnOddsHttpError(429, fixtureDate), "ESPN odds request failed with 429"],
  ])("keeps exhausted-source 502 response fixed and details server-only (%s)", async (_name, error, detail) => {
    liveMock.mockRejectedValue(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { req, res } = ctx(); await handler(req as never, res as never);
    expect(res.statusCode).toBe(502); expect(res.headers).toEqual({});
    expect(res.body).toEqual({ success: false, ...envelope, count: 0, odds: [],
      code: "GAME_PREDICTION_ESPN_ODDS_UNAVAILABLE", error: "Unable to load ESPN odds" });
    expect(JSON.stringify(res.body)).not.toContain(marker);
    expect(log).toHaveBeenCalledExactlyOnceWith("game-predictions ESPN odds error", detail);
  });
});
