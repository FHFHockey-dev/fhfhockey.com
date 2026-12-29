import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
});

const {
  fetchCurrentSeasonMock,
  getSeasonByIdMock,
  createClientMock,
  supabaseState,
} = vi.hoisted(
  () => ({
    fetchCurrentSeasonMock: vi.fn(),
    getSeasonByIdMock: vi.fn(),
    createClientMock: vi.fn(),
    supabaseState: {
      current: {
        from() {
          throw new Error("Supabase mock not configured for this test.");
        },
      } as { from: (table: string) => unknown },
    },
  }),
);

vi.mock("dotenv", () => ({
  default: {
    config: vi.fn(),
  },
}));

vi.mock("../../../../../utils/fetchCurrentSeason", () => ({
  fetchCurrentSeason: fetchCurrentSeasonMock,
}));

vi.mock("../../../../../lib/NHL/server", () => ({
  getSeasonById: getSeasonByIdMock,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => {
    createClientMock(...args);
    return {
      from(table: string) {
        return supabaseState.current.from(table);
      },
    };
  },
}));

import handler from "../../../../../pages/api/v1/trends/skater-power";
import { SKATER_TREND_CATEGORIES } from "../../../../../lib/trends/skaterMetricConfig";

function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string | string[]>,
    body: null as any,
    setHeader(key: string, value: string | string[]) {
      this.headers[key] = value;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

function buildSupabaseMock(
  metricRows: Array<Record<string, unknown>>,
  rangeCalls: Array<[number, number]> = [],
  orderCalls: Array<[string, Record<string, unknown> | undefined]> = [],
  queryConcurrency?: { active: number; peak: number },
  selectCalls: string[] = [],
) {
  return {
    from(table: string) {
      if (table === "player_trend_metrics") {
        const query = {
          rangeStart: 0,
          rangeEnd: metricRows.length - 1,
          through: "9999-12-31",
          select(columns: string) {
            selectCalls.push(columns);
            return this;
          },
          eq() {
            return this;
          },
          gte() {
            return this;
          },
          lte(_column: string, date: string) {
            this.through = date;
            return this;
          },
          in() {
            return this;
          },
          order(column: string, options?: Record<string, unknown>) {
            orderCalls.push([column, options]);
            return this;
          },
          range(from: number, to: number) {
            this.rangeStart = from;
            this.rangeEnd = to;
            rangeCalls.push([from, to]);
            return this;
          },
          then(
            resolve: (value: {
              data: Array<Record<string, unknown>>;
              error: null;
            }) => unknown,
          ) {
            const result = {
              // The same filter and order as the real request.
              data: metricRows
                .filter((row) => String(row.game_date) <= this.through)
                .sort(
                  (a, b) =>
                    String(b.game_date).localeCompare(String(a.game_date)) ||
                    Number(a.player_id) - Number(b.player_id),
                )
                .slice(this.rangeStart, this.rangeEnd + 1),
              error: null,
            };
            if (!queryConcurrency) {
              return Promise.resolve(resolve(result));
            }
            queryConcurrency.active += 1;
            queryConcurrency.peak = Math.max(
              queryConcurrency.peak,
              queryConcurrency.active,
            );
            return new Promise((resolveQuery) => {
              setTimeout(() => {
                queryConcurrency.active -= 1;
                resolveQuery(
                  resolve({
                    data: result.data,
                    error: null,
                  }),
                );
              }, 5);
            });
          },
        };
        return query;
      }

      if (table === "players") {
        return {
          select() {
            return this;
          },
          in() {
            return Promise.resolve({
              data: [
                {
                  id: 8471214,
                  fullName: "Fallback Skater",
                  position: "C",
                  team_id: 1,
                  image_url: null,
                },
              ],
              error: null,
            });
          },
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  };
}

describe("/api/v1/trends/skater-power", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    fetchCurrentSeasonMock.mockResolvedValue({
      id: 20252026,
      startDate: "2025-10-07",
    });
    getSeasonByIdMock.mockResolvedValue({
      id: 20252026,
      startDate: "2025-10-07",
      numberOfGames: 82,
    });
  });

  it("returns a blocked serving contract when the latest trend scope is materially older than requested", async () => {
    supabaseState.current = buildSupabaseMock([
      {
        player_id: 8471214,
        game_date: "2025-10-16",
        raw_value: 2.1,
        rolling_avg_3: 2.0,
        rolling_avg_5: 1.9,
        rolling_avg_10: 1.8,
        season_id: 20252026,
        position_code: "C",
      },
    ]);

    const req: any = {
      method: "GET",
      query: {
        date: "2026-02-07",
        position: "forward",
        window: "5",
        limit: "10",
      },
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      requestedDate: "2026-02-07",
      dateUsed: "2025-10-16",
      fallbackApplied: true,
      serving: {
        requestedDate: "2026-02-07",
        resolvedDate: "2025-10-16",
        fallbackApplied: true,
        state: "fallback",
        strategy: "latest_available_with_data",
        severity: "error",
        status: "blocked",
      },
    });
    expect(res.body.serving.gapDays).toBeGreaterThanOrEqual(14);
    expect(res.body.serving.message).toContain("materially stale");
    expect(res.body.generatedAt).toBe("2025-10-16T23:59:59.999Z");
    expect(res.body.coverage).toMatchObject({ playerCount: 1, partial: true });
    expect(res.body.warnings).toEqual([
      expect.stringContaining("materially stale"),
    ]);
  });

  it("returns requested-date serving when the latest scope matches the dashboard date", async () => {
    supabaseState.current = buildSupabaseMock([
      {
        player_id: 8471214,
        game_date: "2026-02-08",
        raw_value: 2.1,
        rolling_avg_3: 2.0,
        rolling_avg_5: 1.9,
        rolling_avg_10: 1.8,
        season_id: 20252026,
        position_code: "C",
      },
    ]);

    const req: any = {
      method: "GET",
      query: {
        date: "2026-02-08",
        position: "forward",
        window: "5",
        limit: "10",
      },
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      requestedDate: "2026-02-08",
      dateUsed: "2026-02-08",
      fallbackApplied: false,
      serving: {
        requestedDate: "2026-02-08",
        resolvedDate: "2026-02-08",
        fallbackApplied: false,
        state: "same_day",
        strategy: "requested_date",
        severity: "none",
        status: "requested_date",
        message: null,
      },
    });
    expect(res.body.serving.gapDays).toBe(0);
    expect(res.body.generatedAt).toBe("2026-02-08T23:59:59.999Z");
    expect(res.body.coverage).toMatchObject({ playerCount: 1, partial: false });
    expect(res.body.warnings).toEqual([]);
  });

  it("continues past the default 1000-row PostgREST page cap", async () => {
    const rangeCalls: Array<[number, number]> = [];
    const orderCalls: Array<[string, Record<string, unknown> | undefined]> = [];
    supabaseState.current = buildSupabaseMock(
      Array.from({ length: 1001 }, (_, index) => ({
        player_id: 8_470_000 + index,
        game_date: index === 1000 ? "2026-02-09" : "2026-02-08",
        raw_value: index + 1,
        rolling_avg_3: index + 1,
        rolling_avg_5: index + 1,
        rolling_avg_10: index + 1,
        season_id: 20252026,
        position_code: "C",
      })),
      rangeCalls,
      orderCalls,
    );

    const req: any = {
      method: "GET",
      query: {
        date: "2026-02-09",
        position: "forward",
        window: "5",
        limit: "10",
      },
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.dateUsed).toBe("2026-02-09");
    expect(rangeCalls).toContainEqual([0, 999]);
    expect(rangeCalls).toContainEqual([1000, 1999]);
    expect(orderCalls.slice(0, 2)).toEqual([
      ["game_date", { ascending: false }],
      ["player_id", { ascending: true }],
    ]);
  });

  it("shares a reply for a minute while the day's rows are written, longer afterwards, and never an empty one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const row = {
      player_id: 8471214,
      game_date: "2026-02-06",
      raw_value: 2.1,
      rolling_avg_3: 2.0,
      season_id: 20252026,
      position_code: "D",
    };
    const ask = async (date: string) => {
      const res = createMockRes();
      await handler({ method: "GET", query: { date, window: "3", position: "defense", limit: "7" } } as any, res);
      expect(res.statusCode).toBe(200);
      return res;
    };

    supabaseState.current = buildSupabaseMock([row]);
    vi.setSystemTime(new Date("2026-02-07T12:01:00Z"));
    // Once from the database, once from memory.
    for (const _ of [1, 2]) {
      expect((await ask("2026-02-07")).headers["Cache-Control"]).toBe("s-maxage=60, stale-while-revalidate=0");
    }
    vi.setSystemTime(new Date("2026-02-07T13:01:00Z"));
    expect((await ask("2026-02-07")).headers["Cache-Control"]).toBe("s-maxage=900, stale-while-revalidate=3600");

    supabaseState.current = buildSupabaseMock([]);
    for (const _ of [1, 2]) {
      const empty = await ask("2026-02-06");
      expect(empty.body.coverage.playerCount).toBe(0);
      expect(empty.headers["Cache-Control"]).toBeUndefined();
    }
  });

  it("pages by game date, and misses or repeats no rows", async () => {
    // 700 skaters a night for six nights, plus one night with more rows than two pages hold.
    const table = ["01", "02", "03", "04", "05", "06", "07"].flatMap((night) =>
      Array.from({ length: night === "04" ? 2300 : 700 }, (_, index) => ({
        player_id: 8_470_000 + index,
        game_date: `2026-02-${night}`,
        raw_value: (index * 37 + Number(night) * 11) % 101,
      })),
    );
    const requests: Array<{ through: string; from: number }> = [];
    supabaseState.current = {
      from(name: string) {
        const asked = { through: "9999", from: 0, to: 0 };
        const query: any = {
          select: () => query,
          eq: () => query,
          gte: () => query,
          order: () => query,
          lte: (_: string, date: string) => ((asked.through = date), query),
          in: () =>
            name === "players" ? Promise.resolve({ data: [], error: null }) : query,
          range: (from: number, to: number) => ((asked.from = from), (asked.to = to), query),
          then: (resolve: (value: unknown) => unknown) => {
            requests.push({ through: asked.through, from: asked.from });
            const rows = table
              .filter((row) => row.game_date <= asked.through)
              .sort((a, b) => b.game_date.localeCompare(a.game_date) || a.player_id - b.player_id);
            return Promise.resolve(resolve({ data: rows.slice(asked.from, asked.to + 1), error: null }));
          },
        };
        return query;
      },
    };
    const res = createMockRes();
    await handler(
      { method: "GET", query: { date: "2026-02-07", position: "all", window: "1", limit: "50", seriesGames: "82" } } as any,
      res,
    );

    expect(res.statusCode).toBe(200);
    const rankings = res.body.categories.shotsPer60.rankings;
    // Everyone below 700 played all seven nights; a lost or doubled page would change the count.
    for (const entry of rankings.filter((row: any) => row.playerId < 8_470_700)) expect(entry.gp).toBe(7);
    for (const entry of rankings.filter((row: any) => row.playerId >= 8_470_700)) expect(entry.gp).toBe(1);
    const perCategory = requests.length / SKATER_TREND_CATEGORIES.length;
    expect(perCategory).toBeLessThanOrEqual(10);
    expect(requests.filter((request) => request.from > 0).every((request) => request.through === "2026-02-04")).toBe(true);
    expect(Math.max(...requests.map((request) => request.from))).toBe(2000);
  });

  it("stops with a plain error when a page does not move forward", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const stuck = Array.from({ length: 1000 }, (_, index) => ({
      player_id: index + 1,
      game_date: index < 500 ? "2026-02-08" : "2026-02-06",
      raw_value: 1,
    }));
    const query: any = new Proxy({}, {
      get: (_, name) =>
        name === "then"
          ? (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data: stuck, error: null }))
          : () => query,
    });
    supabaseState.current = { from: () => query };
    const res = createMockRes();
    await handler({ method: "GET", query: { date: "2026-02-08", window: "3", position: "defense" } } as any, res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ message: "Failed to compute skater trends.", error: "SKATER_TRENDS_UNAVAILABLE" });
    expect(res.headers["Cache-Control"]).toBeUndefined();
  });

  it("loads independent metric categories concurrently", async () => {
    const queryConcurrency = { active: 0, peak: 0 };
    supabaseState.current = buildSupabaseMock(
      [
        {
          player_id: 8471214,
          game_date: "2026-02-10",
          raw_value: 2.1,
          rolling_avg_3: 2.0,
          rolling_avg_5: 1.9,
          rolling_avg_10: 1.8,
          season_id: 20252026,
          position_code: "C",
        },
      ],
      [],
      [],
      queryConcurrency,
    );

    const res = createMockRes();
    await handler(
      {
        method: "GET",
        query: {
          date: "2026-02-10",
          position: "forward",
          window: "5",
          limit: "10",
        },
      } as any,
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(queryConcurrency.peak).toBe(SKATER_TREND_CATEGORIES.length);
  });

  it("projects only the rolling column required by the selected window", async () => {
    const selectCalls: string[] = [];
    supabaseState.current = buildSupabaseMock(
      [
        {
          player_id: 8471214,
          game_date: "2026-02-12",
          raw_value: 2.1,
          rolling_avg_5: 1.9,
          season_id: 20252026,
          position_code: "C",
        },
      ],
      [],
      [],
      undefined,
      selectCalls,
    );

    const res = createMockRes();
    await handler(
      {
        method: "GET",
        query: {
          date: "2026-02-12",
          position: "forward",
          window: "5",
          limit: "10",
        },
      } as any,
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(selectCalls).toHaveLength(SKATER_TREND_CATEGORIES.length);
    expect(new Set(selectCalls)).toEqual(
      new Set([
        // Shots and ixG per 60 are weighted by ice time instead.
        "player_id, game_date, raw_value",
        "player_id, game_date, raw_value, rolling_avg_5",
      ]),
    );
  });

  it("supports a 20-game window by averaging the trailing raw values", async () => {
    supabaseState.current = buildSupabaseMock(
      Array.from({ length: 21 }, (_, index) => ({
        player_id: 8471214,
        game_date: `2026-02-${String(index + 1).padStart(2, "0")}`,
        raw_value: index + 1,
        rolling_avg_3: index + 1,
        rolling_avg_5: index + 1,
        rolling_avg_10: index + 1,
        season_id: 20252026,
        position_code: "C",
      })),
    );

    const req: any = {
      method: "GET",
      query: {
        date: "2026-02-21",
        position: "forward",
        window: "20",
        limit: "10",
      },
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.windowSize).toBe(20);
    expect(res.body.categories.timeOnIce.rankings[0].latestValue).toBeCloseTo(
      11.5,
      5,
    );
  });

  it("bounds returned series history without changing full-history rankings", async () => {
    supabaseState.current = buildSupabaseMock(
      [8471214, 8471215].flatMap((playerId, playerIndex) =>
        Array.from({ length: 50 }, (_, index) => ({
          player_id: playerId,
          game_date: `2026-${String(Math.floor(index / 28) + 1).padStart(
            2,
            "0",
          )}-${String((index % 28) + 1).padStart(2, "0")}`,
          raw_value: playerIndex === 0 ? index + 100 : index + 1,
          rolling_avg_3: playerIndex === 0 ? index + 100 : index + 1,
          rolling_avg_5: playerIndex === 0 ? index + 100 : index + 1,
          rolling_avg_10: playerIndex === 0 ? index + 100 : index + 1,
          season_id: 20252026,
          position_code: "C",
        })),
      ),
    );

    const req: any = {
      method: "GET",
      query: {
        date: "2026-02-22",
        position: "forward",
        window: "1",
        limit: "10",
        seriesGames: "12",
      },
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.seriesGames).toBe(12);
    expect(res.body.categories.shotsPer60.rankings[0]).toMatchObject({
      playerId: 8471214,
      gp: 50,
      rank: 1,
    });
    expect(res.body.categories.shotsPer60.series["8471214"]).toHaveLength(12);
    expect(res.body.categories.shotsPer60.series["8471214"][0].gp).toBe(39);
    expect(res.body.categories.shotsPer60.series["8471214"][11].gp).toBe(50);
  });

  describe("season-length series bound", () => {
    function buildSeasonRows(games: number, date: string) {
      return Array.from({ length: games }, (_, index) => ({
        player_id: 8471214,
        game_date: new Date(Date.UTC(2026, 0, index + 1))
          .toISOString()
          .slice(0, 10),
        raw_value: index + 1,
        rolling_avg_3: index + 1,
        rolling_avg_5: index + 1,
        rolling_avg_10: index + 1,
        season_id: 20252026,
        position_code: "C",
      })).filter((row) => row.game_date <= date);
    }

    async function requestSeries(date: string, seriesGames: string) {
      const res = createMockRes();
      await handler(
        {
          method: "GET",
          query: {
            date,
            position: "forward",
            window: "1",
            limit: "10",
            seriesGames,
          },
        } as any,
        res,
      );
      return res;
    }

    it("keeps an 82-game season capped at 82 games", async () => {
      supabaseState.current = buildSupabaseMock(
        buildSeasonRows(90, "2026-03-31"),
      );

      const res = await requestSeries("2026-03-31", "100");

      expect(getSeasonByIdMock).toHaveBeenCalledWith(20252026);
      expect(res.statusCode).toBe(200);
      expect(res.body.seriesGames).toBe(82);
      expect(res.body.categories.shotsPer60.series["8471214"]).toHaveLength(
        82,
      );
    });

    it("returns all 84 games of an 84-game season", async () => {
      getSeasonByIdMock.mockResolvedValue({
        id: 20252026,
        startDate: "2025-10-07",
        numberOfGames: 84,
      });
      supabaseState.current = buildSupabaseMock(
        buildSeasonRows(84, "2026-04-01"),
      );

      const res = await requestSeries("2026-04-01", "84");

      expect(res.statusCode).toBe(200);
      expect(res.body.seriesGames).toBe(84);
      const series = res.body.categories.shotsPer60.series["8471214"];
      expect(series).toHaveLength(84);
      expect(series[83].gp).toBe(84);
    });

    it("keeps every observed game when the season length is unavailable", async () => {
      getSeasonByIdMock.mockRejectedValue(new Error("seasons unavailable"));
      const consoleWarn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});
      supabaseState.current = buildSupabaseMock(
        buildSeasonRows(84, "2026-04-02"),
      );

      const res = await requestSeries("2026-04-02", "84");

      expect(res.statusCode).toBe(200);
      expect(res.body.seriesGames).toBe(84);
      expect(res.body.categories.shotsPer60.series["8471214"]).toHaveLength(
        84,
      );
      consoleWarn.mockRestore();
    });
  });

  it("keeps the largest dashboard caller below its response budget", async () => {
    const rows = Array.from({ length: 60 }, (_, playerIndex) =>
      Array.from({ length: 82 }, (_, gameIndex) => ({
        player_id: 8_470_000 + playerIndex,
        game_date: new Date(Date.UTC(2026, 0, gameIndex + 1))
          .toISOString()
          .slice(0, 10),
        raw_value: playerIndex * 100 + gameIndex,
        rolling_avg_3: playerIndex * 100 + gameIndex,
        rolling_avg_5: playerIndex * 100 + gameIndex,
        rolling_avg_10: playerIndex * 100 + gameIndex,
        season_id: 20252026,
        position_code: "C",
      })),
    ).flat();
    supabaseState.current = buildSupabaseMock(rows);

    const req: any = {
      method: "GET",
      query: {
        date: "2026-03-23",
        position: "forward",
        window: "3",
        limit: "60",
        seriesGames: "1",
      },
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.limit).toBe(50);
    expect(res.body.seriesGames).toBe(1);
    expect(
      Object.values(res.body.categories).every((category: any) =>
        Object.values(category.series).every(
          (points: any) => Array.isArray(points) && points.length <= 1,
        ),
      ),
    ).toBe(true);
    expect(
      Buffer.byteLength(JSON.stringify(res.body), "utf8"),
    ).toBeLessThanOrEqual(280_000);
  });

  it("says how many games a short window really has", async () => {
    const games = (playerId: number, count: number, skip?: number) =>
      Array.from({ length: count }, (_, index) => ({
        player_id: playerId,
        game_date: `2026-05-${String(index + 1).padStart(2, "0")}`,
        raw_value: index + 1 === skip ? null : index + 1,
        season_id: 20252026,
        position_code: "C",
      }));
    supabaseState.current = buildSupabaseMock([
      ...games(1, 3),
      ...games(2, 7),
      // Six games, one unknown: five known games fill the window.
      ...games(3, 6, 4),
    ]);
    const ask = async (window: string) => {
      const res = createMockRes();
      await handler({ method: "GET", query: { date: "2026-05-08", position: "forward", window } } as any, res);
      return Object.fromEntries(
        res.body.categories.timeOnIce.rankings.map((row: any) => [row.playerId, [row.windowGames, row.latestValue]]),
      );
    };
    // The averages themselves stay as they were.
    expect(await ask("5")).toEqual({ 1: [3, 2], 2: [5, 5], 3: [5, 3.4] });
    expect(await ask("1")).toEqual({ 1: [1, 3], 2: [1, 7], 3: [1, 6] });
  });

  it("shrinks tiny-sample percentiles toward neutral and suppresses rank deltas", async () => {
    supabaseState.current = buildSupabaseMock(
      [8471214, 8471215].flatMap((playerId, playerIndex) =>
        Array.from({ length: 6 }, (_, index) => ({
          player_id: playerId,
          game_date: `2026-04-${String(index + 1).padStart(2, "0")}`,
          raw_value: playerIndex === 0 ? index + 10 : index + 1,
          rolling_avg_3: playerIndex === 0 ? index + 10 : index + 1,
          rolling_avg_5: playerIndex === 0 ? index + 10 : index + 1,
          rolling_avg_10: playerIndex === 0 ? index + 10 : index + 1,
          season_id: 20252026,
          position_code: "C",
        })),
      ),
    );

    const req: any = {
      method: "GET",
      query: {
        date: "2026-04-06",
        position: "forward",
        window: "1",
        limit: "10",
      },
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.samplePolicy).toEqual({
      minimumGames: 10,
      lowSamplePercentiles: "shrink_to_neutral",
      suppressLowSampleRankDelta: true,
    });
    expect(res.body.categories.shotsPer60.rankings[0]).toMatchObject({
      percentile: 80,
      rawPercentile: 100,
      gp: 6,
      sampleConfidence: "low",
      minimumSampleGames: 10,
      previousRank: null,
      delta: 0,
    });
  });

  it("gives tied values the same raw mid-rank percentile (D10)", async () => {
    // Three players on the same date; two share the value 5.
    supabaseState.current = buildSupabaseMock(
      [
        [8471214, 5],
        [8471215, 5],
        [8471216, 9],
      ].map(([playerId, value]) => ({
        player_id: playerId,
        game_date: "2026-04-01",
        raw_value: value,
        rolling_avg_3: value,
        rolling_avg_5: value,
        rolling_avg_10: value,
        season_id: 20252026,
        position_code: "C",
      })),
    );
    const res = createMockRes();

    await handler(
      {
        method: "GET",
        query: { date: "2026-04-01", position: "forward", window: "1", limit: "10" },
      } as any,
      res,
    );

    expect(res.statusCode).toBe(200);
    const raw = Object.fromEntries(
      res.body.categories.shotsPer60.rankings.map((entry: any) => [
        entry.playerId,
        entry.rawPercentile,
      ]),
    );
    // Positions 0 and 1 of 0..2 share mid-rank 0.5 → 25; the leader is 100.
    expect(raw[8471214]).toBe(25);
    expect(raw[8471215]).toBe(25);
    expect(raw[8471216]).toBe(100);
    // Tied players rank by id, whatever the row order.
    expect(
      res.body.categories.shotsPer60.rankings.map((entry: any) => entry.playerId),
    ).toEqual([8471216, 8471214, 8471215]);
  });

  it("redacts dependency details from internal-error responses", async () => {
    supabaseState.current = {
      from() {
        throw new Error(
          "relation private_player_trend_metrics denied Bearer secret",
        );
      },
    };
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const res = createMockRes();

    await handler(
      {
        method: "GET",
        query: { date: "2026-04-06", position: "forward" },
      } as any,
      res,
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      message: "Failed to compute skater trends.",
      error: "SKATER_TRENDS_UNAVAILABLE",
    });
    expect(JSON.stringify(res.body)).not.toContain("secret");
    consoleError.mockRestore();
  });
});
