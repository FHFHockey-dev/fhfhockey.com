import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { primeLeagueSavePctMock, leagueSavePctMock, fetchMock, gamesGteMock, gamesLteMock, deleteMock, deleteEqMock, rosterState, storedGameDate, upsertMock } = vi.hoisted(() => ({
  primeLeagueSavePctMock: vi.fn(),
  leagueSavePctMock: vi.fn(),
  fetchMock: vi.fn(),
  deleteMock: vi.fn(async () => ({ error: null, count: 0 })),
  deleteEqMock: vi.fn(),
  gamesGteMock: vi.fn(),
  gamesLteMock: vi.fn(),
  rosterState: { rows: [{ playerId: 8470000, teamId: 1 }, { playerId: 8470001, teamId: 2 }], error: null as null | { message: string }, count: undefined as number | undefined },
  storedGameDate: { value: "2026-10-21" },
  upsertMock: vi.fn(async () => ({ error: null }))
}));

vi.mock("lib/cron/withCronJobAudit", () => ({
  withCronJobAudit: (handler: any) => handler
}));
vi.mock("lib/cron/nhlOffSeason", () => ({
  withNhlOffSeasonSkip: (handler: any) => handler
}));
vi.mock("utils/adminOnlyMiddleware", () => ({
  default: (handler: any) => handler
}));
vi.mock("lib/projections/goalie/leagueSavePct", () => ({ getSeasonLeagueSavePct: leagueSavePctMock, primeSeasonLeagueSavePctCache: primeLeagueSavePctMock, MAX_LEAGUE_SAVE_PCT_DATES: 30 }));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("lib/supabase/server", () => ({
  default: {
    from: (table: string) => {
      if (table === "rosters") {
        const query: any = {
          select: () => query, eq: () => query, in: () => query,
          limit: async () => ({ data: rosterState.rows, error: rosterState.error, count: rosterState.count ?? rosterState.rows.length })
        };
        return query;
      }
      if (table === "games") {
        return {
          select: () => ({
            gte: (column: string, value: string) => {
              gamesGteMock(column, value);
              return {
              lte: (column: string, value: string) => {
                gamesLteMock(column, value);
                return {
                  order: async () => ({
                    data: [
                      { id: 1, homeTeamId: 1, awayTeamId: 2, date: "2026-10-21" },
                      { id: 2, homeTeamId: 1, awayTeamId: 2, date: "2026-10-22" }
                    ],
                    error: null
                  })
                };
              }
              };
            }
          })
        };
      }
      return {
        select: () => ({
          order: () => ({
            limit: () => ({
              single: async () => ({ data: { game_date: storedGameDate.value }, error: null })
            })
          })
        }),
        upsert: upsertMock,
        delete: () => {
          const query: any = { eq: (key: string, value: number) => { deleteEqMock(key, value); return query; },
            then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => deleteMock().then(resolve, reject) };
          return query;
        }
      };
    }
  }
}));

import handler, {
  buildTeamGoalieLogUrl,
  goalieLogGameTypes,
  historicalGoalieTeams,
  MAX_TEAM_LOG_PAGES,
  NHL_FETCH_TIMEOUT_MS,
  selectSeasonContaining,
  TEAM_LOG_PAGE_SIZE,
  pruneIneligibleGoalieProjectionRows,
  upsertGoalieProjectionRows
} from "pages/api/v1/db/update-goalie-projections-v2";

function createMockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    setHeader: vi.fn(),
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

describe("update-goalie-projections-v2 endDate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-21T10:00:00.000Z"));
    leagueSavePctMock.mockResolvedValue({ savePct: 0.92, source: "observed", warning: null });
    storedGameDate.value = "2026-10-21";
    rosterState.rows = [{ playerId: 8470000, teamId: 1 }, { playerId: 8470001, teamId: 2 }];
    rosterState.error = null;
    rosterState.count = undefined;
    upsertMock.mockResolvedValue({ error: null });
    deleteMock.mockResolvedValue({ error: null, count: 0 });
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () =>
        url.includes("/season?")
          ? { data: [{ id: 20262027, startDate: "2026-10-07T00:00:00", endDate: "2027-06-10T00:00:00" }] }
          : {
              data: [
                {
                  playerId: new URL(url).searchParams.get("cayenneExp")?.includes("franchiseId=22 ") ? 8470001 : 8470000,
                  goalieFullName: "Test Goalie",
                  gameDate: "2026-10-20",
                  gamesStarted: 1,
                  gamesPlayed: 1,
                  saves: 25,
                  shotsAgainst: 27,
                  timeOnIce: 3600
                }
              ]
            }
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const run = async (query: Record<string, string>) => {
    const res = createMockRes();
    await handler({ method: "GET", query } as any, res);
    return res;
  };

  it("keeps reading games through today when endDate is omitted", async () => {
    const res = await run({});

    expect(res.statusCode).toBe(200);
    expect(gamesLteMock).toHaveBeenCalledWith("date", "2026-10-21");
  });

  it("projects future games through endDate using goalie history through today", async () => {
    const res = await run({ endDate: "2026-10-22" });

    expect(res.statusCode).toBe(200);
    expect(gamesLteMock).toHaveBeenCalledWith("date", "2026-10-22");
    const rows = (upsertMock.mock.calls[0] as any[])[0];
    expect(rows.filter((row: any) => row.game_date === "2026-10-22")).toEqual([
      expect.objectContaining({ game_id: 2, team_id: 1, player_id: 8470000, start_probability: 1 }),
      expect.objectContaining({ game_id: 2, team_id: 2, player_id: 8470001, start_probability: 1 })
    ]);
  });

  it("stamps updated_at on the rows it writes (audit L2)", async () => {
    const res = await run({});
    expect(res.statusCode).toBe(200);
    const rows = (upsertMock.mock.calls[0] as any[])[0];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row: any) => row.updated_at === "2026-10-21T10:00:00.000Z")).toBe(true);
  });

  it("uses only prior-date logs for pregame shares and GSAA", async () => {
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      const response = await normalFetch(url);
      if (url.includes("/season?")) return response;
      const payload = await response.json();
      payload.data.push({ ...payload.data[0], gameDate: "2026-10-21", gamesStarted: 0, saves: 1, shotsAgainst: 10, timeOnIce: 600 });
      return { ok: true, json: async () => payload };
    });
    const res = await run({});
    expect(res.statusCode).toBe(200);
    const rows = (upsertMock.mock.calls[0] as any[])[0];
    expect(rows.filter((row: any) => row.game_date === "2026-10-21")).toEqual([
      expect.objectContaining({ player_id: 8470000, games_played: 1, l10_start_pct: 1, season_start_pct: 1 }),
      expect.objectContaining({ player_id: 8470001, games_played: 1, l10_start_pct: 1, season_start_pct: 1 }),
    ]);
  });

  it("uses the season league baseline at each pregame cutoff and labels the legacy share", async () => {
    leagueSavePctMock.mockImplementation(async (date: string) => ({ savePct: date === "2026-10-21" ? 0.92 : 0.91, source: "observed", warning: null }));
    const res = await run({ endDate: "2026-10-22" });
    expect(res.statusCode).toBe(200);
    const rows = (upsertMock.mock.calls[0] as any[])[0];
    expect(rows.find((row: any) => row.game_id === 1).projected_gsaa_per_60).toBeCloseTo(25 - 27 * 0.92);
    expect(rows.find((row: any) => row.game_id === 2).projected_gsaa_per_60).toBeCloseTo(25 - 27 * 0.91);
    expect(res.body.observability.startProbabilityBasis).toBe("l10_start_share");
    expect(leagueSavePctMock.mock.calls.map(call => call[0])).toEqual(["2026-10-21", "2026-10-22"]);
  });

  it.each(["0", "-1", "31", "1.5", "2days", ""])("rejects an invalid catch-up limit %s before dependencies", async limit => {
    const res = await run({ limit });
    expect(res.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("primes the bounded cutoffs together and withholds GSAA for an unavailable baseline", async () => {
    leagueSavePctMock.mockResolvedValue({ savePct: 0.8955, source: "fallback", warning: "no usable evidence" });
    const res = await run({ endDate: "2026-10-22", limit: "30" });
    expect(res.statusCode).toBe(200);
    expect(primeLeagueSavePctMock).toHaveBeenCalledTimes(1);
    expect(primeLeagueSavePctMock).toHaveBeenCalledWith(["2026-10-21", "2026-10-22"], expect.any(Map));
    expect((upsertMock.mock.calls[0] as any[])[0].every((row: any) => row.projected_gsaa_per_60 === null)).toBe(true);
  });

  it("re-processes today's games when tomorrow's rows are already stored", async () => {
    storedGameDate.value = "2026-10-22";

    const res = await run({ endDate: "2026-10-22" });

    expect(res.statusCode).toBe(200);
    expect(gamesGteMock).toHaveBeenCalledWith("date", "2026-10-21");
    const rows = (upsertMock.mock.calls[0] as any[])[0];
    expect(new Set(rows.map((row: any) => row.game_date))).toEqual(
      new Set(["2026-10-21", "2026-10-22"])
    );
  });

  it("filters traded goalies to their current team before the shared game/player upsert", async () => {
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      const response = await normalFetch(url);
      if (url.includes("/season?")) return response;
      const payload = await response.json();
      payload.data.push({ ...payload.data[0], playerId: 8470002, goalieFullName: "Traded Goalie" });
      return { ok: true, json: async () => payload };
    });
    rosterState.rows.push({ playerId: 8470002, teamId: 2 });
    const res = await run({ endDate: "2026-10-22" });
    expect(res.statusCode).toBe(200);
    const rows = (upsertMock.mock.calls[0] as any[])[0];
    expect(rows.filter((row: any) => row.player_id === 8470002)).toEqual([
      expect.objectContaining({ game_id: 1, team_id: 2 }),
      expect.objectContaining({ game_id: 2, team_id: 2 })
    ]);
    expect(new Set(rows.map((row: any) => `${row.game_id}:${row.player_id}`)).size).toBe(rows.length);
    expect(res.body.observability.excludedHistoricalCandidates).toBe(2);
    expect(deleteEqMock.mock.calls).toEqual([
      ["game_id", 1], ["team_id", 1], ["player_id", 8470002],
      ["game_id", 2], ["team_id", 1], ["player_id", 8470002],
    ]);
  });

  it.each([false, true])("excludes unrostered history and reports reconciliation failure=%s", async cleanupFails => {
    if (cleanupFails) deleteMock.mockResolvedValue({ error: { message: "cleanup failed" }, count: null } as any);
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      const response = await normalFetch(url);
      if (url.includes("/season?")) return response;
      const payload = await response.json();
      payload.data.push({ ...payload.data[0], playerId: 8470002 });
      return { ok: true, json: async () => payload };
    });
    const res = await run({});
    expect(res.statusCode).toBe(cleanupFails ? 207 : 200);
    expect(res.body.success).toBe(!cleanupFails);
    expect((upsertMock.mock.calls[0] as any[])[0].every((row: any) => row.player_id !== 8470002)).toBe(true);
    if (cleanupFails) expect(deleteMock).toHaveBeenCalledTimes(1);
  });

  it("does not remove old rows when replacement upsert failed", async () => {
    rosterState.rows = [{ playerId: 8470000, teamId: 2 }, { playerId: 8470001, teamId: 1 }];
    // Keep an eligible teammate on each side while also producing rejected candidates.
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      const response = await normalFetch(url);
      if (url.includes("/season?")) return response;
      const payload = await response.json();
      payload.data.push({ ...payload.data[0], playerId: payload.data[0].playerId === 8470000 ? 8470001 : 8470000 });
      return { ok: true, json: async () => payload };
    });
    upsertMock.mockResolvedValue({ error: { message: "write failed" } } as any);
    const res = await run({});
    expect(res.statusCode).toBe(500);
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("excludes a former goalie whose current team is outside the scheduled window", async () => {
    rosterState.rows[0].teamId = 3;
    const res = await run({});
    expect(res.statusCode).toBe(422);
    expect(res.body.missingGameTeams).toContainEqual({ gameId: 1, teamId: 1 });
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it.each(["conflicting", "truncated", "failed"])("does not write with %s roster evidence", async mode => {
    if (mode === "conflicting") rosterState.rows.push({ playerId: 8470000, teamId: 2 });
    if (mode === "truncated") rosterState.count = 3;
    if (mode === "failed") rosterState.error = { message: "roster read failed" };
    const res = await run({});
    expect(res.statusCode).toBe(500);
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("does not persist partial priors after a team log fetch fails", async () => {
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => url.includes("/season?") ? normalFetch(url) : { ok: false, status: 503 });
    const res = await run({});
    expect(res.statusCode).toBe(500);
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("carries the NHL refusal body into the log and the error (2026-12-17 GAME_DATE 400)", async () => {
    const normalFetch = fetchMock.getMockImplementation()!;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockImplementation(async (url: string) => url.includes("/season?") ? normalFetch(url)
      : { ok: false, status: 400, text: async () => '{"message":"Unsupported request (GAME_DATE)"}' });
    const res = await run({});
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toContain('First failure: team 1: 400 {"message":"Unsupported request (GAME_DATE)"}');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Unsupported request (GAME_DATE)"));
    expect(upsertMock).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("asks in NHL's canonical order (franchise, one game type, season range), sorted and 100 a page", async () => {
    const res = await run({});
    expect(res.statusCode).toBe(200);
    const logUrls = fetchMock.mock.calls.map(([url]) => new URL(url as string)).filter(url => url.pathname.endsWith("/goalie/summary"));
    expect(logUrls).toHaveLength(2);
    for (const url of logUrls) {
      // 2026-12-17 probes: gameDate ranges, an OR of game types and other orders answer 400.
      expect(url.searchParams.get("cayenneExp")).toMatch(/^franchiseId=\d+ and gameTypeId=2 and seasonId<=20262027 and seasonId>=20262027$/);
      expect(url.searchParams.get("cayenneExp")).not.toContain(" or ");
      expect(url.searchParams.get("cayenneExp")).not.toContain("gameDate");
      expect(url.searchParams.get("limit")).toBe("100");
      expect(url.searchParams.get("start")).toBe("0");
      expect(JSON.parse(url.searchParams.get("sort")!)).toEqual([{ property: "gameDate", direction: "ASC" }, { property: "playerId", direction: "ASC" }]);
    }
  });

  it("asks for playoff logs as a second game type once the regular season has ended", async () => {
    vi.setSystemTime(new Date("2027-04-20T10:00:00.000Z"));
    storedGameDate.value = "2027-04-20";
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => url.includes("/season?")
      ? { ok: true, json: async () => ({ data: [{ id: 20262027, startDate: "2026-10-07T00:00:00", regularSeasonEndDate: "2027-04-10T00:00:00", endDate: "2027-06-10T00:00:00" }] }) }
      : normalFetch(url));
    await run({});
    const types = fetchMock.mock.calls.map(([url]) => new URL(url as string)).filter(url => url.pathname.endsWith("/goalie/summary"))
      .map(url => url.searchParams.get("cayenneExp")!.match(/gameTypeId=(\d)/)![1]);
    expect(types.sort()).toEqual(["2", "2", "3", "3"]);
  });

  it("uses the season that contains today when a future season is listed first", async () => {
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => url.includes("/season?")
      ? { ok: true, json: async () => ({ data: [
        { id: 20272028, startDate: "2027-10-05T00:00:00", endDate: "2028-06-15T00:00:00" },
        { id: 20262027, startDate: "2026-10-07T00:00:00", endDate: "2027-06-10T00:00:00" }] }) }
      : normalFetch(url));
    const res = await run({});
    expect(res.statusCode).toBe(200);
    const logUrl = fetchMock.mock.calls.map(([url]) => url as string).find(url => url.includes("/goalie/summary"))!;
    expect(new URL(logUrl).searchParams.get("cayenneExp")).toContain("seasonId>=20262027");
  });

  it("fails before any team request when no listed season contains today", async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ data: [
      { id: 20272028, startDate: "2027-10-05T00:00:00", endDate: "2028-06-15T00:00:00" }] }) }));
    const res = await run({});
    expect(res.statusCode).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("pages past 100 logs and keeps only logs from season start through today", async () => {
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      const response = await normalFetch(url);
      if (url.includes("/season?")) return response;
      const payload = await response.json();
      const start = new URL(url).searchParams.get("start");
      // Page 1: 100 logs outside the span (before season start, after today); page 2: the real one.
      const data = start === "0"
        ? Array.from({ length: TEAM_LOG_PAGE_SIZE }, (_, i) => ({ ...payload.data[0], gameDate: i % 2 ? "2026-09-01" : "2026-10-25", saves: 0, shotsAgainst: 40 }))
        : payload.data;
      return { ok: true, json: async () => ({ data }) };
    });
    const res = await run({});
    expect(res.statusCode).toBe(200);
    const starts = fetchMock.mock.calls.map(([url]) => new URL(url as string)).filter(url => url.pathname.endsWith("/goalie/summary"))
      .map(url => url.searchParams.get("start"));
    expect(starts.sort()).toEqual(["0", "0", "100", "100"]);
    const rows = (upsertMock.mock.calls[0] as any[])[0];
    expect(rows.length).toBeGreaterThan(0);
    // Only the 2026-10-20 log counts: the 50 pre-season-start rows would otherwise be prior games.
    expect(rows.map((row: any) => row.games_played)).toContain(1);
    expect(rows.every((row: any) => row.games_played <= 1)).toBe(true);
  });

  function mockTeamLogPage(start: number, payload: unknown) {
    const normalFetch = fetchMock.getMockImplementation()!;
    // The roster double ignores its ID filter. With no first page, only team 2 has a candidate.
    if (start === 0) rosterState.rows = rosterState.rows.filter(row => row.teamId === 2);
    const readPage = vi.fn(async () => payload);
    fetchMock.mockImplementation(async (url: string) => {
      const params = new URL(url).searchParams;
      if (!params.get("cayenneExp")?.includes("franchiseId=23 ")) return normalFetch(url);
      if (Number(params.get("start")) === start) return { ok: true, status: 200, json: readPage };
      const { data } = await (await normalFetch(url)).json();
      // Keep one eligible log before the next page, so the no-history guard cannot mask a truncated fetch.
      const rows = Array.from({ length: TEAM_LOG_PAGE_SIZE }, (_, i) =>
        i === TEAM_LOG_PAGE_SIZE - 1 ? data[0] : { ...data[0], gameDate: "2026-09-01" });
      return { ok: true, status: 200, json: async () => ({ data: rows }) };
    });
    return readPage;
  }

  it.each([
    { start: 0, payload: { message: "upstream timeout" } },
    { start: TEAM_LOG_PAGE_SIZE, payload: { message: "upstream timeout" } },
    { start: TEAM_LOG_PAGE_SIZE, payload: { data: null } },
    { start: TEAM_LOG_PAGE_SIZE, payload: { data: "not a page" } },
    { start: TEAM_LOG_PAGE_SIZE, payload: { data: {} } },
  ])("rejects a malformed HTTP 200 team page at $start before any write ($payload)", async ({ start, payload }) => {
    const readPage = mockTeamLogPage(start, payload);
    const res = await run({ endDate: "2026-10-22" });
    expect(readPage).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toContain("1 team log fetches failed");
    expect(res.body.error).toContain("no data array");
    expect(res.body.error).toContain("No rows written");
    expect(upsertMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("keeps an empty first page distinct from a broken response and blocks teams without history", async () => {
    const readPage = mockTeamLogPage(0, { data: [] });
    const res = await run({});
    expect(readPage).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(422);
    expect(res.body.missingGameTeams).toContainEqual({ gameId: 1, teamId: 1 });
    expect(upsertMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("accepts an empty terminal page after eligible history", async () => {
    const readPage = mockTeamLogPage(TEAM_LOG_PAGE_SIZE, { data: [] });
    const res = await run({ endDate: "2026-10-22" });
    expect(readPage).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(200);
    const rows = (upsertMock.mock.calls[0] as any[])[0];
    expect(rows).toContainEqual(expect.objectContaining({ game_id: 1, team_id: 1, games_played: 1 }));
    expect(rows.every((row: any) => row.game_date >= "2026-10-21")).toBe(true);
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("fails a team whose logs never end instead of paging forever", async () => {
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      const response = await normalFetch(url);
      if (url.includes("/season?")) return response;
      const payload = await response.json();
      return { ok: true, json: async () => ({ data: Array.from({ length: TEAM_LOG_PAGE_SIZE }, () => payload.data[0]) }) };
    });
    const res = await run({});
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toContain(`more than ${MAX_TEAM_LOG_PAGES * TEAM_LOG_PAGE_SIZE} goalie logs`);
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("bounds every NHL request and answers when one hangs instead of waiting for the function kill", async () => {
    // 2026-11-16: a hung NHL request held the pipeline's goalie step until the 240 s kill.
    const signals: AbortController[] = [];
    const original = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
    const timeoutMock = vi.fn((_ms: number) => {
      const controller = new AbortController();
      signals.push(controller);
      return controller.signal;
    });
    Object.defineProperty(AbortSignal, "timeout", { value: timeoutMock, configurable: true, writable: true });
    const normalFetch = fetchMock.getMockImplementation()!;
    // Team-log requests never answer on their own; only their signal ends them.
    fetchMock.mockImplementation((url: string, init?: RequestInit) => url.includes("/season?")
      ? normalFetch(url)
      : new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("timed out")))));
    try {
      const pending = run({});
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      signals.forEach((controller) => controller.abort());
      const res = await pending;

      expect(timeoutMock).toHaveBeenCalledTimes(3);
      expect(timeoutMock).toHaveBeenCalledWith(NHL_FETCH_TIMEOUT_MS);
      expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit | undefined)?.signal != null)).toBe(true);
      expect(res.statusCode).toBe(500);
      expect(res.body.error).toContain("2 team log fetches failed");
      expect(upsertMock).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(AbortSignal, "timeout", original);
      else delete (AbortSignal as any).timeout;
    }
  });

  it.each(["2026-10-2", "2026-13-01", "tomorrow"])(
    "rejects malformed endDate %s with 400",
    async (endDate) => {
      const res = await run({ endDate });

      expect(res.statusCode).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("rejects an endDate more than 7 days after today", async () => {
    expect((await run({ endDate: "2026-10-28" })).statusCode).toBe(200);

    const res = await run({ endDate: "2026-10-29" });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain("2026-10-28");
  });
});

describe("update-goalie-projections-v2 persistence", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts only successfully persisted chunks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T09:30:00.000Z"));
    const upsert = vi
      .fn()
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: "database unavailable" } });
    const client = {
      from: vi.fn(() => ({ upsert }))
    } as any;

    const result = await upsertGoalieProjectionRows(
      client,
      [{ game_id: 1, player_id: 1 }, { game_id: 1, player_id: 2 }, { game_id: 1, player_id: 3 }],
      2
    );

    expect(result).toEqual({
      rowsUpserted: 2,
      failedRows: 1,
      failures: [
        {
          stage: "goalie_start_projections_upsert",
          batchIndex: 1,
          rows: 1,
          error: "database unavailable"
        }
      ]
    });
    // Every refresh stamps updated_at (audit L2: it never advanced before).
    expect(upsert).toHaveBeenNthCalledWith(
      1,
      [
        { game_id: 1, player_id: 1, updated_at: "2026-11-16T09:30:00.000Z" },
        { game_id: 1, player_id: 2, updated_at: "2026-11-16T09:30:00.000Z" }
      ],
      { onConflict: "game_id, player_id" }
    );
  });
});

describe("goalie projection identity guard", () => {
  it.each([1, 1000])("rejects duplicates before any writes, including across chunks of %s", async chunkSize => {
    const client = { from: vi.fn() } as any;
    await expect(upsertGoalieProjectionRows(client, [
      { game_id: 1, player_id: 9, team_id: 1 }, { game_id: 1, player_id: 9, team_id: 2 }
    ], chunkSize)).rejects.toThrow("Duplicate goalie projection identity");
    expect(client.from).not.toHaveBeenCalled();
  });
  it("rejects invalid identity and chunk size before writing", async () => {
    const client = { from: vi.fn() } as any;
    await expect(upsertGoalieProjectionRows(client, [{ game_id: 1, player_id: null }])).rejects.toThrow("invalid game/player");
    await expect(upsertGoalieProjectionRows(client, [], 0)).rejects.toThrow("positive integer");
    expect(client.from).not.toHaveBeenCalled();
  });
  it("uses historical evidence without backdating today's roster or future logs", () => {
    const logs = { 1: [{ playerId: 9, gameDate: "2026-10-10" }], 2: [{ playerId: 9, gameDate: "2026-10-20" }] };
    expect(historicalGoalieTeams(logs, "2026-10-15").get(9)).toBe(1);
    expect(historicalGoalieTeams(logs, "2026-10-21").get(9)).toBe(2);
    expect(historicalGoalieTeams(logs, "2026-10-20").get(9)).toBe(1);
    expect(historicalGoalieTeams({ ...logs, 3: [{ playerId: 9, gameDate: "2026-10-20" }] }, "2026-10-21").get(9)).toBeNull();
  });
});

describe("goalie stale-candidate reconciliation", () => {
  it("uses exact game, old team and player predicates, deduplicates, and counts acknowledged removals", async () => {
    const eq = vi.fn();
    const query: any = { eq: (column: string, value: number) => { eq(column, value); return query; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: null, count: 1 }).then(resolve) };
    const from = vi.fn(() => ({ delete: vi.fn(() => query) }));
    const row = { game_id: 2026020270, team_id: 1, player_id: 8482076 };
    expect(await pruneIneligibleGoalieProjectionRows({ from } as any, [row, row])).toEqual({ rowsRemoved: 1, failures: [] });
    expect(from).toHaveBeenCalledTimes(1);
    expect(eq.mock.calls).toEqual([["game_id", row.game_id], ["team_id", 1], ["player_id", row.player_id]]);
  });

  it.each([{ error: { message: "cleanup failed" }, count: null }, { error: null, count: null }])(
    "stops on a failed or unacknowledged removal", async outcome => {
      const query: any = { eq: () => query, then: (resolve: (value: unknown) => unknown) => Promise.resolve(outcome).then(resolve) };
      const from = vi.fn(() => ({ delete: () => query }));
      const result = await pruneIneligibleGoalieProjectionRows({ from } as any, [
        { game_id: 1, team_id: 1, player_id: 9 }, { game_id: 2, team_id: 1, player_id: 9 }
      ]);
      expect(result.rowsRemoved).toBe(0);
      expect(result.failures).toHaveLength(1);
      expect(from).toHaveBeenCalledTimes(1);
    });
});

describe("selectSeasonContaining", () => {
  const rows = [
    { id: 20272028, startDate: "2027-10-05T00:00:00", endDate: "2028-06-15T00:00:00" },
    { id: 20262027, startDate: "2026-09-29T17:00:00", endDate: "2027-06-10T00:00:00" }
  ];
  it.each([["2026-09-29", 20262027], ["2026-12-17", 20262027], ["2027-06-10", 20262027], ["2027-10-05", 20272028]])(
    "picks the season containing %s", (today, id) => {
      expect(selectSeasonContaining(rows, today).id).toBe(id);
    });
  it.each([["2027-07-01"], ["2026-09-28"]])("throws when no season contains %s", today => {
    expect(() => selectSeasonContaining(rows, today)).toThrow(`No NHL season contains ${today}.`);
  });
  it("ignores rows without an end date and non-arrays", () => {
    expect(() => selectSeasonContaining([{ id: 20262027, startDate: "2026-09-29T00:00:00" }], "2026-12-17")).toThrow();
    expect(() => selectSeasonContaining(null, "2026-12-17")).toThrow();
  });
});

describe("canonical goalie log query", () => {
  it("builds the exact URL NHL accepted on 2026-12-17 (TJ #173, get11: 200, 35 rows)", () => {
    expect(buildTeamGoalieLogUrl(1, 20262027, 2, 0)).toBe(
      "https://api.nhle.com/stats/rest/en/goalie/summary?isAggregate=false&isGame=true&sort=%5B%7B%22property%22%3A%22gameDate%22%2C%22direction%22%3A%22ASC%22%7D%2C%7B%22property%22%3A%22playerId%22%2C%22direction%22%3A%22ASC%22%7D%5D&start=0&limit=100&factCayenneExp=gamesPlayed%3E%3D1&cayenneExp=franchiseId%3D1%20and%20gameTypeId%3D2%20and%20seasonId%3C%3D20262027%20and%20seasonId%3E%3D20262027");
  });
  it.each([["2027-04-10", [2]], ["2027-04-11", [2, 3]], ["2026-12-17", [2]]])("game types on %s", (today, types) => {
    expect(goalieLogGameTypes({ id: 20262027, startDate: "2026-09-29T17:00:00", endDate: "2027-06-10T00:00:00", regularSeasonEndDate: "2027-04-10T00:00:00" }, today)).toEqual(types);
  });
  it("asks for regular-season logs only when the end of the regular season is unknown", () => {
    expect(goalieLogGameTypes({ id: 20262027, startDate: "2026-09-29T17:00:00", endDate: "2027-06-10T00:00:00" }, "2027-05-01")).toEqual([2]);
  });
});
