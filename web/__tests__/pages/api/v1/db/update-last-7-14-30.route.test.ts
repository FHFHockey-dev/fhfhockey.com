import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock, upsertMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  upsertMock: vi.fn(),
}));

vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("lib/cron/withOperationalRouteAuth", () => ({
  operationalRouteContracts: { updateLast71430: {} },
  withOperationalRouteAuth: (handler: unknown) => handler,
}));
vi.mock("lib/NHL/server", () => ({
  getCurrentSeason: vi.fn(async () => ({
    regularSeasonStartDate: "2026-10-06",
  })),
}));
vi.mock("lib/supabase/server", () => ({
  default: { from: vi.fn(() => ({ upsert: upsertMock })) },
}));

import handler from "../../../../../pages/api/v1/db/update-last-7-14-30";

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

describe("/api/v1/db/update-last-7-14-30 NHL refusal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fails the run and logs NHL's reason instead of writing from a refused read", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // A fresh refusal per request, as fetch gives (#190: the reports are read four at a time).
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ message: "Invalid cayenneExp: GAME_TYPE" }), {
        status: 400,
      }),
    );
    const res = createRes();

    await handler(
      { method: "GET", query: { startDate: "2026-12-16", endDate: "2026-12-16" }, headers: {} } as any,
      res,
    );

    expect(res.statusCode).toBe(500);
    expect(upsertMock).not.toHaveBeenCalled();
    expect(
      errorSpy.mock.calls.flat().map(String).join(" "),
    ).toMatch(/\b400\b.*GAME_TYPE/);
    errorSpy.mockRestore();
  });
});
