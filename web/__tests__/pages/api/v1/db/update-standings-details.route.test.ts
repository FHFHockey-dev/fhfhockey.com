import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("utils/adminOnlyMiddleware", () => ({
  default: (handler: any) => handler,
}));
vi.mock("lib/cron/withCronJobAudit", () => ({
  withCronJobAudit: (handler: any) => handler,
}));
vi.mock("lib/cron/nhlOffSeason", () => ({
  withNhlOffSeasonSkip: (handler: any) => handler,
}));
vi.mock("lib/NHL/server", () => ({
  getCurrentSeason: vi.fn(async () => ({
    seasonId: 20262027,
    regularSeasonStartDate: "2026-10-06",
    regularSeasonEndDate: "2027-04-15",
  })),
}));

import handler from "../../../../../pages/api/v1/db/update-standings-details";

function createRes() {
  return {
    statusCode: 200,
    body: null as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  } as any;
}

describe("update-standings-details single date", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("answers 207 when every NHL standings attempt for the date failed", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      headers: { get: () => null },
    });
    const upsert = vi.fn();
    const req: any = {
      method: "GET",
      query: { date: "2026-12-16" },
      headers: {},
      supabase: { from: vi.fn(() => ({ upsert })) },
    };
    const res = createRes();

    const run = handler(req, res);
    await vi.runAllTimersAsync();
    await run;

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(upsert).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(207);
    expect(res.body).toMatchObject({
      success: false,
      skippedDates: ["2026-12-16"],
      skippedReasons: ["2026-12-16: NHL API 503"],
    });
  });

  it("answers 200 when the NHL read for the date succeeded", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ standings: [] }),
    });
    const upsert = vi.fn(async () => ({ error: null }));
    const req: any = {
      method: "GET",
      query: { date: "2026-12-16" },
      headers: {},
      supabase: { from: vi.fn(() => ({ upsert })) },
    };
    const res = createRes();

    await handler(req, res);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true });
  });
});
