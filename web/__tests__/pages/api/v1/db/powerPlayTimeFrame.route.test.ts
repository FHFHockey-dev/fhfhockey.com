import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

describe("powerPlayTimeFrame all selects missing finished games", () => {
  type Game = { id: number; date: string; seasonId: number; type: number; game_state: string; game_schedule_state: string | null };
  const game = (id: number, date: string, overrides: Partial<Game> = {}): Game =>
    ({ id, date, seasonId: 20262027, type: 2, game_state: "OFF", game_schedule_state: "OK", ...overrides });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // January 1 UTC, but still December 31 Eastern. Eligible date range Dec17–Dec30.
    vi.setSystemTime(new Date("2027-01-01T02:00:00Z"));
    getMock.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  async function run(games: Game[], stored: Game[], nhlStates: Record<number, string> = {}) {
    const upsert = vi.fn((_rows: any[], _options: { onConflict: string }) => ({ throwOnError: vi.fn(async () => ({ error: null })) }));
    const fetched: number[] = [];
    getMock.mockImplementation(async (endpoint: string) => {
      const id = Number(endpoint.split("/")[2]);
      const input = games.find(g => g.id === id);
      if (!input) throw new Error("Unexpected fixture game");
      fetched.push(id);
      return { ...offGame, id, gameDate: input.date, gameState: nhlStates[id] ?? "OFF" };
    });
    const from = vi.fn((table: string) => {
      let rows: Record<string, any>[] = table === "games" ? [...games] :
        stored.map(g => ({ game_id: g.id, game_date: g.date }));
      let columns: string[] = [];
      const order: { key: string; ascending: boolean }[] = [];
      let cap = Infinity;
      const q = {
        select(value: string) { columns = value.replace(/\s/g, "").split(","); return q; },
        eq(key: string, value: unknown) { rows = rows.filter(r => r[key] === value); return q; },
        in(key: string, value: unknown[]) { rows = rows.filter(r => value.includes(r[key])); return q; },
        gt(key: string, value: string) { rows = rows.filter(r => r[key] > value); return q; },
        gte(key: string, value: string) { rows = rows.filter(r => r[key] >= value); return q; },
        lt(key: string, value: string) { rows = rows.filter(r => r[key] < value); return q; },
        lte(key: string, value: string) { rows = rows.filter(r => r[key] <= value); return q; },
        order(key: string, options: { ascending: boolean }) { order.push({ key, ...options }); return q; },
        limit(value: number) { cap = value; return q; },
        async then(resolve: (result: { data: Record<string, any>[]; error: null }) => unknown) {
          const result = rows.sort((a, b) => {
            for (const { key, ascending } of order) {
              if (a[key] !== b[key]) return (a[key] < b[key] ? -1 : 1) * (ascending ? 1 : -1);
            }
            return 0;
          }).slice(0, cap).map(r => Object.fromEntries(columns.map(c => [c, r[c]])));
          return resolve({ data: result, error: null });
        },
        upsert,
      };
      return q;
    });
    const req = { method: "GET", headers: {}, query: { gameId: "all", seasonId: "20262027" }, supabase: { from } } as any;
    const res = createRes();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    return { fetched, upsert, from, res };
  }

  it("recovers a missing game on a partially stored date even when a newer date is already present", async () => {
    const first = game(100, "2026-12-29"), missing = game(101, "2026-12-29"), newer = game(102, "2026-12-30");
    const r = await run([newer, missing, first], [first, newer]);
    expect(r.fetched).toEqual([101]);
    expect(r.upsert).toHaveBeenCalledWith([expect.objectContaining({ game_id: 101 })], { onConflict: "game_id" });
  });

  it("crosses free days within 14 Eastern dates and excludes only invalid schedule states", async () => {
    const boundary = game(200, "2026-12-17", { game_state: "FINAL", game_schedule_state: null });
    const last = game(201, "2026-12-30");
    const r = await run([
      boundary, last, game(202, "2026-12-16"),
      game(203, "2026-12-31"), game(204, "2027-01-01"),
      game(205, "2026-12-28", { game_state: "LIVE" }),
      game(206, "2026-12-28", { game_schedule_state: "PPD" }),
      game(207, "2026-12-28", { game_schedule_state: "CNCL" }),
      game(208, "2026-12-28", { game_schedule_state: "SUSP" }),
      game(209, "2026-12-28", { game_schedule_state: "TBD" }),
      game(210, "2026-12-28", { seasonId: 20252026 }),
      game(211, "2026-12-28", { type: 1 }),
    ], []);
    // A stale LIVE or TBD schedule row is still eligible; NHL confirms finality.
    expect(r.fetched).toEqual([201, 205, 209, 200]);
  });

  it("loads yesterday's stale LIVE and FUT rows when both actual NHL replies are OFF", async () => {
    const live = game(500, "2026-12-30", { game_state: "LIVE" });
    const future = game(501, "2026-12-30", { game_state: "FUT" });
    const r = await run([future, live], []);
    expect(r.fetched).toEqual([500, 501]);
    expect(r.upsert).toHaveBeenCalledWith([
      expect.objectContaining({ game_id: 500, game_state: "OFF" }),
      expect.objectContaining({ game_id: 501, game_state: "OFF" }),
    ], { onConflict: "game_id" });
  });

  it("does not store NHL non-OFF replies and revisits their missing identities the next night", async () => {
    const stale = game(502, "2026-12-30", { game_state: "FUT" });
    const pending = await run([stale], [], { 502: "FINAL" });
    expect(pending.fetched).toEqual([502]);
    expect(pending.upsert).not.toHaveBeenCalled();
    expect(pending.res.body).toEqual({ message: "Successfully processed 0 games.", success: true, failed: 0 });

    // Same source row still missing the next night, NHL finally says OFF.
    vi.setSystemTime(new Date("2027-01-02T02:00:00Z"));
    const recovered = await run([stale], []);
    expect(recovered.fetched).toEqual([502]);
    expect(recovered.upsert).toHaveBeenCalledWith([
      expect.objectContaining({ game_id: 502, game_state: "OFF" }),
    ], { onConflict: "game_id" });
    expect(recovered.res.body).toEqual({ message: "Successfully processed 1 games.", success: true, failed: 0 });
  });

  it("returns the existing no-matching-game reply without fetching or overwriting stored rows", async () => {
    const g = game(300, "2026-12-30");
    const r = await run([g], [g]);
    expect(r.fetched).toEqual([]);
    expect(getMock).not.toHaveBeenCalled();
    expect(r.upsert).not.toHaveBeenCalled();
    expect(r.res.body).toEqual({ message: "No game IDs found matching the criteria.", success: true });
  });

  it("caps after subtracting stored identities and orders missing games newest first then by ID", async () => {
    const games = Array.from({ length: 20 }, (_, i) => game(400 + i, i < 10 ? "2026-12-29" : "2026-12-30"));
    const r = await run([...games].reverse(), [games[10], games[12]]);
    expect(r.fetched).toEqual([411, 413, 414, 415, 416, 417, 418, 419, 400, 401, 402, 403, 404, 405, 406, 407]);
    expect(r.upsert).toHaveBeenCalledTimes(1);
    expect(r.upsert.mock.calls[0][0].map((row: any) => row.game_id)).toEqual(r.fetched);
  });
});
