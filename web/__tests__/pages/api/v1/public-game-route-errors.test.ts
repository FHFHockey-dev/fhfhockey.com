import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { railMock, scheduleMock } = vi.hoisted(() => ({ railMock: vi.fn(), scheduleMock: vi.fn() }));
vi.mock("lib/NHL/server/rightRail", () => ({ getRightRail: railMock }));
vi.mock("lib/NHL/server/scheduleDaily", () => ({ getScheduleDaily: scheduleMock }));
import railHandler from "../../../../pages/api/v1/game/[id]/right-rail";
import scheduleHandler from "../../../../pages/api/v1/schedule/date/[date]";

const marker = "SYNTHETIC_UPSTREAM_DETAIL_ONLY";
function context(query: Record<string, string>, method = "GET") {
  const res = {
    statusCode: 200, body: null as unknown, headers: {} as Record<string, string>,
    setHeader: vi.fn((key: string, value: string) => { res.headers[key] = value; }),
    status: vi.fn((code: number) => { res.statusCode = code; return res; }),
    json: vi.fn((body: unknown) => { res.body = body; return res; }),
  };
  return { req: { query, method }, res };
}
const railPayload = { seasonSeries: [], teamSeasonStats: { marker: "invented" }, last10Record: {} };
const schedulePayload = { gameWeek: [{ date: "2026-06-15", games: [] }], oddsPartners: [] };
const routes = [
  { name: "game right rail", handler: railHandler, lookup: railMock, key: "id", value: "fixture-id", payload: railPayload,
    code: "GAME_RIGHT_RAIL_UNAVAILABLE", sentence: "Unable to load game details", log: "game right-rail read failed" },
  { name: "daily schedule", handler: scheduleHandler, lookup: scheduleMock, key: "date", value: "2026-06-15", payload: schedulePayload,
    code: "DAILY_SCHEDULE_UNAVAILABLE", sentence: "Unable to load daily schedule", log: "daily schedule read failed" },
];

describe.each(routes)("$name public response", ({ handler, lookup, key, value, payload, code, sentence, log }) => {
  beforeEach(() => { vi.resetAllMocks(); lookup.mockResolvedValue(payload); });
  afterEach(() => vi.restoreAllMocks());

  it("preserves missing-query error and avoids provider call", async () => {
    const { req, res } = context({}); await handler(req as never, res as never);
    expect(res.statusCode).toBe(400); expect(res.body).toEqual({ error: `Missing ${key}` });
    expect(res.headers).toEqual({}); expect(lookup).not.toHaveBeenCalled();
  });
  it.each(["GET", "POST"])("preserves existing %s success payload, query, and header behavior", async (method) => {
    const { req, res } = context({ [key]: value }, method); await handler(req as never, res as never);
    expect(res.statusCode).toBe(200); expect(res.body).toEqual(payload); expect(res.headers).toEqual({});
    expect(lookup).toHaveBeenCalledExactlyOnceWith(value);
  });
  it.each([
    ["Error", new Error(marker)], ["object", { message: marker, details: "invented detail" }],
    ["string", marker], ["null", null],
  ])("returns fixed 500 response and logs the original detail: %s", async (_name, rejection) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    lookup.mockRejectedValue(rejection);
    const { req, res } = context({ [key]: value }); await handler(req as never, res as never);
    expect(res.statusCode).toBe(500); expect(res.headers).toEqual({});
    expect(res.body).toEqual({ code, error: sentence });
    expect(JSON.stringify(res.body)).not.toContain(marker);
    expect(spy).toHaveBeenCalledExactlyOnceWith(log, rejection);
  });
});
