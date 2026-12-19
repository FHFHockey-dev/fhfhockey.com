// #190 (2026-12-19): update-last-7-14-30 asked NHL for its 16 skater reports with a day filter and no game type,
// sort or fact filter. NHL refuses that (400 PARAM, Codex N17/N18). The route now asks exactly as job 9
// (update-wgo-skaters fetchDataForGameType) does; skater/summary in that form answered 200 on 2026-12-17 (get7).
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock, upsertMock } = vi.hoisted(() => ({ fetchMock: vi.fn(), upsertMock: vi.fn() }));

vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("lib/cron/withOperationalRouteAuth", () => ({
  operationalRouteContracts: { updateLast71430: {} },
  withOperationalRouteAuth: (h: unknown) => h,
}));
vi.mock("lib/NHL/server", () => ({
  getCurrentSeason: vi.fn(async () => ({ seasonId: 20262027, regularSeasonStartDate: "2026-10-07", regularSeasonEndDate: "2027-04-15" })),
}));
vi.mock("lib/supabase/server", () => {
  const read = { select: () => read, eq: () => read, single: async () => ({ data: null, error: null }) };
  return { default: { from: vi.fn(() => ({ ...read, upsert: upsertMock })) } };
});

import handler from "../../pages/api/v1/db/update-last-7-14-30";
import { fetchDataForGameType } from "../../pages/api/v1/db/update-wgo-skaters";

// get7 (2026-12-17 20:18Z, HTTP 200, 100 of 144 rows): skater/summary for 2026-12-16, page 0.
const GET7 = "https://api.nhle.com/stats/rest/en/skater/summary?isAggregate=false&isGame=true&sort=%5B%7B%22property%22%3A%22points%22%2C%22direction%22%3A%22DESC%22%7D%2C%7B%22property%22%3A%22playerId%22%2C%22direction%22%3A%22ASC%22%7D%2C%7B%22property%22%3A%22gameId%22%2C%22direction%22%3A%22ASC%22%7D%5D&start=0&limit=100&factCayenneExp=gamesPlayed>=1&cayenneExp=gameDate%3C=%222026-12-16%2023%3A59%3A59%22%20and%20gameDate%3E=%222026-12-16%22%20and%20gameTypeId=2";
const REPORTS = ["summary", "bios", "realtime", "faceoffpercentages", "faceoffwins", "goalsForAgainst", "penalties", "penaltykill",
  "powerplay", "puckPossessions", "summaryshooting", "percentages", "scoringRates", "scoringpergame", "shottype", "timeonice"];

const page = (data: unknown[], total: number) => ({ ok: true, status: 200, statusText: "OK",
  headers: { get: () => "application/json" }, json: async () => ({ data, total }), text: async () => JSON.stringify({ data, total }) });
const rows = (n: number, date: string) => Array.from({ length: n }, (_, i) => ({ playerId: 8470000 + i, gameId: 2026020500 + (i % 9), gameDate: date, gamesPlayed: 1 }));
const report = (url: string) => new URL(url).pathname.replace("/stats/rest/en/skater/", "");
const res = () => ({ statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } });
const run = async (date: string) => { const r = res(); await handler({ method: "GET", query: { startDate: date, endDate: date }, headers: {} } as any, r as any); return r; };

/** 144 game rows per report (like get7's day), 130 bios. */
function serveDay(date: string, totals: Record<string, number> = {}) {
  fetchMock.mockImplementation(async (url: string) => {
    const name = report(url), total = totals[name] ?? (name === "bios" ? 130 : 144);
    const start = Number(new URL(url).searchParams.get("start"));
    return page(rows(total, date).slice(start, start + 100), total);
  });
}

describe("#190 update-last-7-14-30 requests (job 9's accepted form)", () => {
  beforeEach(() => {
    fetchMock.mockReset(); upsertMock.mockReset(); upsertMock.mockResolvedValue({ error: null });
    vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("asks each of the 16 reports byte-for-byte as job 9 does, and skater/summary in get7's form", async () => {
    serveDay("2026-12-16");
    expect((await run("2026-12-16")).statusCode).toBe(200);
    const routeUrls = fetchMock.mock.calls.map(([u]) => String(u));
    fetchMock.mockClear(); serveDay("2026-12-16");
    await fetchDataForGameType(2, "2026-12-16", -1, "2026-12-16");
    expect(routeUrls).toEqual(fetchMock.mock.calls.map(([u]) => String(u)));

    const first = routeUrls.filter(u => new URL(u).searchParams.get("start") === "0");
    expect(first.map(report)).toEqual(REPORTS);
    for (const url of first) {
      const p = new URL(url).searchParams;
      expect(p.get("isAggregate")).toBe("false"); expect(p.get("isGame")).toBe("true"); expect(p.get("limit")).toBe("100");
      expect(p.get("cayenneExp")).toBe('gameDate<="2026-12-16 23:59:59" and gameDate>="2026-12-16" and gameTypeId=2');
      expect(p.get("factCayenneExp")).toBe(report(url) === "bios" ? "" : "gamesPlayed>=1");
      const sort = JSON.parse(p.get("sort")!);
      expect(sort.at(report(url) === "bios" ? -1 : -2)).toEqual({ property: "playerId", direction: "ASC" });
      if (report(url) !== "bios") expect(sort.at(-1)).toEqual({ property: "gameId", direction: "ASC" });
    }
    // Field by field against get7: everything but the sort is equal; get7's sort is job 9's without goals/assists.
    const summary = new URL(first[0]), get7 = new URL(GET7);
    expect(summary.pathname).toBe(get7.pathname);
    for (const key of ["isAggregate", "isGame", "start", "limit", "factCayenneExp", "cayenneExp"])
      expect(summary.searchParams.get(key)).toBe(get7.searchParams.get(key));
    expect(JSON.parse(summary.searchParams.get("sort")!)).toEqual([{ property: "points", direction: "DESC" }, { property: "goals", direction: "DESC" },
      { property: "assists", direction: "DESC" }, { property: "playerId", direction: "ASC" }, { property: "gameId", direction: "ASC" }]);
  });

  it("pages each report by its own total: start=0 and start=100 for 144 rows, one page for 60", async () => {
    serveDay("2026-12-16", { realtime: 60, bios: 100 });
    expect((await run("2026-12-16")).statusCode).toBe(200);
    const calls = fetchMock.mock.calls.map(([u]) => [report(String(u)), new URL(String(u)).searchParams.get("start")]);
    const starts = (name: string) => calls.filter(([n]) => n === name).map(([, s]) => s);
    expect(starts("summary")).toEqual(["0", "100"]);
    expect(starts("timeonice")).toEqual(["0", "100"]);
    expect(starts("realtime")).toEqual(["0"]);
    expect(starts("bios")).toEqual(["0"]);
    expect(calls).toHaveLength(16 + 14);
    expect(upsertMock).toHaveBeenCalledTimes(144);
  });

  it("asks a playoff date with gameTypeId=3", async () => {
    serveDay("2027-04-20");
    await run("2027-04-20");
    for (const [u] of fetchMock.mock.calls)
      expect(new URL(String(u)).searchParams.get("cayenneExp")).toBe('gameDate<="2027-04-20 23:59:59" and gameDate>="2027-04-20" and gameTypeId=3');
  });

  it("fails the run on a refused report instead of storing a partial day", async () => {
    fetchMock.mockImplementation(async (url: string) => report(url) === "penaltykill"
      ? { ok: false, status: 400, statusText: "Bad Request", headers: { get: () => "application/json" }, text: async () => '{"message":"Unsupported request (PARAM)"}' }
      : page(rows(10, "2026-12-16"), 10));
    expect((await run("2026-12-16")).statusCode).toBe(500);
    expect(upsertMock).not.toHaveBeenCalled();
  });
});
