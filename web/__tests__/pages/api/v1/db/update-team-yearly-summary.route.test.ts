import { describe, expect, it, vi } from "vitest";

const { fetchMock, upsertMock } = vi.hoisted(() => ({ fetchMock: vi.fn(), upsertMock: vi.fn(async () => ({ error: null })) }));

vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (handler: unknown) => handler }));
vi.mock("lib/cron/nhlOffSeason", () => ({ withNhlOffSeasonSkip: (handler: unknown) => handler }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: unknown) => handler }));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("lib/supabase/server", () => ({
  default: {
    from: (table: string) => {
      if (table !== "seasons") return { upsert: upsertMock };
      const query: any = {
        select: () => query,
        order: () => query,
        limit: () => query,
        then: (resolve: (value: unknown) => unknown) => resolve({ data: [{ id: 20262027 }], error: null }),
      };
      return query;
    },
  },
}));

import handler from "pages/api/v1/db/update-team-yearly-summary";

function createMockRes() {
  return {
    statusCode: 200,
    body: null as any,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: any) { this.body = payload; return this; },
  } as any;
}

describe("/api/v1/db/update-team-yearly-summary", () => {
  it("fails with NHL's reason instead of skipping a refused season as 'no data' (2026-12-17)", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ message: "Unsupported request (SEASON)" }),
      text: async () => '{"message":"Unsupported request (SEASON)"}',
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = createMockRes();

    await handler({ method: "GET", query: {} } as any, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, message: 'NHL stats request failed for team summary 20262027: HTTP 400 {"message":"Unsupported request (SEASON)"}' });
    expect(upsertMock).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("still writes a season NHL answers", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ teamId: 1, teamFullName: "Test", gamesPlayed: 1 }], total: 1 }) });
    const res = createMockRes();

    await handler({ method: "GET", query: {} } as any, res);

    expect(res.statusCode).toBe(200);
    expect(upsertMock).toHaveBeenCalledTimes(1);
  });
});
