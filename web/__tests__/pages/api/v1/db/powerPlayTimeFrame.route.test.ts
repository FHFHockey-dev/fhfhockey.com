import { beforeEach, describe, expect, it, vi } from "vitest";

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock("utils/adminOnlyMiddleware", () => ({
  default: (handler: any) => handler,
}));
vi.mock("lib/cron/withCronJobAudit", () => ({
  withCronJobAudit: (handler: any) => handler,
}));
vi.mock("lib/cron/nhlOffSeason", () => ({
  withNhlOffSeasonSkip: (handler: any) => handler,
}));
vi.mock("lib/NHL/base", () => ({ get: getMock }));
vi.mock("lib/NHL/server", () => ({
  getCurrentSeason: vi.fn(async () => ({ seasonId: 20262027 })),
}));
vi.mock("utils/getPowerPlayBlocks", () => ({
  getPenaltyPowerPlayBlocks: () => [],
}));
vi.mock("utils/extractPPDetails", () => ({
  extractPowerPlayDetails: () => [],
}));

import handler from "../../../../../pages/api/v1/db/powerPlayTimeFrame";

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

function createReq(upsert = vi.fn()) {
  const throwOnError = vi.fn(async () => ({ error: null }));
  upsert.mockReturnValue({ throwOnError });
  return {
    req: {
      method: "GET",
      query: { gameId: "2026020500", seasonId: "20262027" },
      headers: {},
      supabase: { from: vi.fn(() => ({ upsert })) },
    } as any,
    upsert,
  };
}

const offGame = {
  id: 2026020500,
  season: 20262027,
  gameType: 2,
  gameDate: "2026-12-16",
  gameState: "OFF",
  awayTeam: { id: 1, abbrev: "NJD", score: 2, sog: 30 },
  homeTeam: { id: 2, abbrev: "NYI", score: 3, sog: 28 },
  plays: [],
};

describe("powerPlayTimeFrame NHL read failures", () => {
  beforeEach(() => {
    getMock.mockReset();
  });

  it("answers 207 with the game when the play-by-play read fails after its retry", async () => {
    getMock.mockRejectedValue(new Error("HTTP 400 refused"));
    const { req, upsert } = createReq();
    const res = createRes();

    await handler(req, res);

    expect(getMock).toHaveBeenCalledTimes(2);
    expect(upsert).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(207);
    expect(res.body).toMatchObject({
      success: false,
      unrecovered: [{ gameId: 2026020500, reason: "HTTP 400 refused" }],
    });
  });

  it("answers 200 when the retry recovers the game", async () => {
    getMock
      .mockRejectedValueOnce(new Error("HTTP 502"))
      .mockResolvedValueOnce(offGame);
    const { req, upsert } = createReq();
    const res = createRes();

    await handler(req, res);

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, failed: 1 });
  });
});
