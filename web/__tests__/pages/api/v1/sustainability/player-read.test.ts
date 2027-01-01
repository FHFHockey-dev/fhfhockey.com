import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  leaderboardReadMock,
  playerReadMock,
  playerSummaryMock,
  upcomingReadMock
} = vi.hoisted(() => ({
  leaderboardReadMock: vi.fn(),
  playerReadMock: vi.fn(),
  playerSummaryMock: vi.fn(),
  upcomingReadMock: vi.fn()
}));

vi.mock("lib/sustainability/read", () => ({
  getSustainabilityLeaderboardPayload: leaderboardReadMock,
  getPlayerSustainabilityPayload: playerReadMock,
  getPlayerSustainabilitySummaryPayload: playerSummaryMock,
  getUpcomingSustainabilityPayload: upcomingReadMock
}));

vi.mock("lib/supabase", () => {
  throw new Error("Public API reads must not load the browser session client");
});

vi.mock("lib/supabase/server", () => ({ default: { from() { throw new Error("Unexpected server read in public fixture"); } } }));

vi.mock("lib/supabase/public-client", () => ({
  default: { publicRead: true }
}));

vi.mock("utils/adminOnlyMiddleware", () => ({
  default: (handler: any) => async (req: any, res: any) => {
    if (req.headers?.authorization !== "Bearer allowed") {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    req.supabase = { authorized: true };
    return handler(req, res);
  }
}));

import leaderboardHandler, {
  buildLeaderboardEtag
} from "../../../../../pages/api/v1/sustainability/leaderboard";
import playerHandler from "../../../../../pages/api/v1/sustainability/player/[playerId]";
import upcomingHandler from "../../../../../pages/api/v1/sustainability/upcoming/[playerId]";

function createRes() {
  return {
    statusCode: 200,
    body: null as any,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) { this.headers[name] = value; },
    status(code: number) { this.statusCode = code; return this; },
    json(body: any) { this.body = body; return this; },
    end() { return this; }
  } as any;
}

describe("sustainability read routes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("validates player window/horizon and returns the stable payload", async () => {
    const invalid = createRes();
    await playerHandler({ method: "GET", query: { playerId: "1", window: "7" } } as any, invalid);
    expect(invalid.statusCode).toBe(400);

    playerReadMock.mockResolvedValue({ player_id: 1, snapshot_date: "2026-03-21" });
    const res = createRes();
    await playerHandler({ method: "GET", query: { playerId: "1", window: "10", horizon: "5" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, player_id: 1 });
    expect(playerReadMock).toHaveBeenCalledWith(
      expect.objectContaining({ client: { publicRead: true } })
    );
  });

  it("CW9514 actually reads the player and leaderboard scores from the score relation", async () => {
    const actual = await vi.importActual<typeof import("lib/sustainability/read")>("lib/sustainability/read");
    const client = (await import("lib/supabase/public-client")).default as any;
    const row = { player_id: 1, season_id: 20252026, snapshot_date: "2026-03-21", position_group: "F",
      window_code: "l10", s_raw: 0.5, s_100: 62, model_version: "fixture-version", config_hash: "fixture-hash", components: { z_shp: 0, z_ixg60: 1 } };
    const from = vi.fn((table: string) => {
      const records = table === "sustainability_scores" ? [row] : table === "player_totals_unified"
        ? [{ player_id: 1, player_name: "Fixture Player", position_code: "C", season_id: 20252026, games_played: 10 }]
        : ["sustainability_trend_bands", "sustainability_projections"].includes(table) ? []
        : (() => { throw new Error("Unexpected fixture table " + table); })();
      const q = { select: () => q, eq: () => q, in: () => q, gte: () => q, order: () => q, limit: () => q,
        maybeSingle: async () => ({ data: records[0] ?? null, error: null }),
        range: async () => ({ data: records, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: records, error: null }) };
      return q;
    });
    client.from = from;
    playerReadMock.mockImplementation(actual.getPlayerSustainabilityPayload);
    leaderboardReadMock.mockImplementation(actual.getSustainabilityLeaderboardPayload);
    try {
      const player = createRes();
      await playerHandler({ method: "GET", query: { playerId: "1", window: "10", horizon: "5" } } as any, player);
      expect(player.statusCode).toBe(200);
      expect(player.body).toMatchObject({ player_id: 1, sustainability_score: 62 });
      expect(from.mock.calls.map(([table]) => table)).toEqual(["sustainability_scores", "sustainability_trend_bands", "sustainability_projections"]);
      from.mockClear();
      const list = createRes();
      await leaderboardHandler({ method: "GET", query: { window_type: "l10" }, headers: {} } as any, list);
      expect(list.statusCode).toBe(200);
      expect(list.body.rows).toEqual([expect.objectContaining({ player_id: 1, s_100: 62 })]);
      expect(from.mock.calls.map(([table]) => table)).toEqual(["sustainability_scores", "sustainability_scores", "player_totals_unified"]);
    } finally {
      delete client.from;
      playerReadMock.mockReset();
      leaderboardReadMock.mockReset();
    }
  });

  it("validates upcoming game counts and returns 404 for missing data", async () => {
    const invalid = createRes();
    await upcomingHandler({ method: "GET", query: { playerId: "1", games: "7" } } as any, invalid);
    expect(invalid.statusCode).toBe(400);

    upcomingReadMock.mockResolvedValue(null);
    const res = createRes();
    await upcomingHandler({ method: "GET", query: { playerId: "1", games: "5" } } as any, res);
    expect(res.statusCode).toBe(404);
    expect(upcomingReadMock).toHaveBeenCalledWith(
      expect.objectContaining({ client: { publicRead: true } })
    );
  });

  it("returns the canonical l3/l5/l10/l20 summary without changing the single-window contract", async () => {
    playerSummaryMock.mockResolvedValue({
      player_id: 1,
      snapshot_date: "2026-03-21",
      window_contract: ["l3", "l5", "l10", "l20"],
      windows: [{ window_code: "l10", s_100: 72.4 }]
    });
    const res = createRes();
    await playerHandler(
      { method: "GET", query: { playerId: "1", summary: "true" } } as any,
      res
    );

    expect(res.statusCode).toBe(200);
    expect(playerSummaryMock).toHaveBeenCalledWith(
      expect.objectContaining({ playerId: 1 })
    );
    expect(playerReadMock).not.toHaveBeenCalled();
    expect(res.body.window_contract).toEqual(["l3", "l5", "l10", "l20"]);
  });

  it("validates leaderboard filters, paginates, and emits a deterministic ETag", async () => {
    const invalid = createRes();
    await leaderboardHandler(
      { method: "GET", query: { window_type: "GAME" }, headers: {} } as any,
      invalid
    );
    expect(invalid.statusCode).toBe(400);

    const payload = {
      snapshot_date: "2026-03-21",
      season_id: 20252026,
      window_code: "l10",
      filters: { min_games: 5, min_score: 50, rookie_only: false },
      pagination: { page: 2, page_size: 25, total: 30, total_pages: 2 },
      rows: [{ player_id: 1, s_100: 75 }]
    };
    leaderboardReadMock.mockResolvedValue(payload);
    const res = createRes();
    await leaderboardHandler(
      {
        method: "GET",
        query: {
          window_type: "l10",
          min_games: "5",
          min_score: "50",
          page: "2",
          page_size: "25"
        },
        headers: {}
      } as any,
      res
    );

    expect(res.statusCode).toBe(200);
    expect(leaderboardReadMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          minGames: 5,
          minScore: 50,
          page: 2,
          pageSize: 25
        })
      })
    );
    expect(res.headers.ETag).toBe(buildLeaderboardEtag({
      success: true,
      ...payload
    }));
    expect(res.headers["Cache-Control"]).toContain("s-maxage=300");

    const cached = createRes();
    await leaderboardHandler(
      {
        method: "GET",
        query: { window_type: "l10" },
        headers: { "if-none-match": buildLeaderboardEtag({
          success: true,
          ...payload
        }) }
      } as any,
      cached
    );
    expect(cached.statusCode).toBe(304);
    expect(cached.body).toBeNull();
  });

  it("requires admin/cron authorization before returning components", async () => {
    const unauthorized = createRes();
    await leaderboardHandler(
      {
        method: "GET",
        query: { include: "components" },
        headers: {}
      } as any,
      unauthorized
    );
    expect(unauthorized.statusCode).toBe(401);
    expect(leaderboardReadMock).not.toHaveBeenCalled();

    leaderboardReadMock.mockResolvedValue({
      snapshot_date: "2026-03-21",
      season_id: 20252026,
      window_code: "l10",
      filters: {},
      pagination: {},
      rows: []
    });
    const authorized = createRes();
    await leaderboardHandler(
      {
        method: "GET",
        query: { include: "components" },
        headers: { authorization: "Bearer allowed" }
      } as any,
      authorized
    );
    expect(authorized.statusCode).toBe(200);
    expect(authorized.headers["Cache-Control"]).toBe("private, no-store");
    expect(leaderboardReadMock).toHaveBeenCalledWith(
      expect.objectContaining({
        client: { publicRead: true },
        options: expect.objectContaining({ includeComponents: true })
      })
    );
  });
});
