// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import ROW_KINDS from "../../__tests__/fixtures/forgeLedgerRowKinds.json";
import { FIXTURE_NOW, fixtureTables, ledgerRow, type FixtureTables } from "../../__tests__/fixtures/forgeAccountabilityFixture";
import { seasonFixture, type SeasonFixture } from "../../__tests__/fixtures/forgeSeasonFixture";
import { ACCOUNTABILITY_CACHE, ACCOUNTABILITY_SEASON_CACHE, createAccountabilityHandler } from "lib/forge-accountability/accountabilityApi.server";
import { loadAccountabilityDrift, loadAccountabilityWindow } from "lib/forge-accountability/accountabilityData.server";
import { cachedSeasonLoader, loadAccountabilitySeason, seasonFigures, seasonRange, seasonReadiness, seasonTotalRows } from "lib/forge-accountability/accountabilitySeason.server";

const TABLES = fixtureTables(), NOW = () => new Date(FIXTURE_NOW), TODAY = "2026-12-22";
const handlerOf = (db: SeasonFixture, season = true) => createAccountabilityHandler({ loadWindow: request => loadAccountabilityWindow(db.client, request, NOW), loadDrift: request => loadAccountabilityDrift(db.client, request),
  ...(season ? { loadSeason: range => loadAccountabilitySeason(db.client, range, NOW), seasonReady: seasonReadiness(db.client) } : {}), now: NOW });
async function call(db: SeasonFixture, query: Record<string, string>, season = true) {
  const headers: Record<string, string> = {}, res: any = { statusCode: 200, setHeader: (key: string, value: string) => { headers[key] = value; }, status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = body; return this; } };
  await handlerOf(db, season)({ method: "GET", query } as any, res);
  return { status: res.statusCode as number, body: res.body, headers };
}
/** What both paths can say about a range. */
const shared = (body: any) => { const { noNumberDressed: _a, missingStat: _b, ...counts } = body.counts; return { summary: body.summary, paired: body.paired, counts, positionUnknown: body.positionUnknown, coverage: body.coverage, missingDates: body.evidence.missingDates, daily: body.daily }; };
async function bothWays(db: SeasonFixture, start: string, end: string) {
  const now = (await call(db, { view: "overview", start, end })).body, rows: any[] = [];
  for (let page = 1, pages = 1; page <= pages; page++) { const { body } = await call(db, { view: "totals", start, end, page: String(page) }); rows.push(...body.rows); pages = body.pages; }
  const data = await loadAccountabilitySeason(db.client, { start, end }), { firstTracked: _f, ...figures } = seasonFigures(data, TODAY);
  const names = new Map(rows.map(row => [row.playerId, row.team])), order = (list: any[]) => [...list].sort((a, b) => a.playerId - b.playerId);
  const season = seasonTotalRows(data, id => String(id));
  return { now: shared(now), season: shared(figures), totals: order(rows).map(({ team: _t, ...row }) => row), seasonTotals: order(season).map(({ team: _t, ...row }) => row), names };
}
afterEach(() => vi.restoreAllMocks());

describe("season so far", () => {
  const db = seasonFixture(TABLES);
  it("covers the first tracked date to yesterday, for skaters only", async () => {
    const { status, body, headers } = await call(db, { view: "season" });
    expect([status, body.view, body.start, body.end, body.playerClass, body.goalies.held, headers["Cache-Control"]]).toEqual([200, "season", "2026-10-22", "2026-12-21", "skater", true, ACCOUNTABILITY_SEASON_CACHE]);
    expect(body.summary.n).toBe(body.counts.graded);
    expect(body.summary.n).toBeGreaterThan(2000);
    expect(body.daily.reduce((n: number, point: any) => n + point.n, 0)).toBe(body.summary.n);
    expect(body.paired).toMatchObject({ sameTarget: false, closer: null });
    // The made-up player lists start later than the season.
    expect(body.coverage).toEqual({ eligible: null, forecast: null, share: null });
    // Not in what the database returns, so not in the reply either.
    for (const key of ["stats", "calibration", "variance"]) expect(body).not.toHaveProperty(key);
    for (const key of ["noNumberDressed", "missingStat"]) expect(body.counts).not.toHaveProperty(key);
    expect(JSON.stringify(body)).not.toMatch(/Goalie [0-9]/);
  });
  it.each([["2026-11-22", "2026-12-21"], ["2026-10-22", "2026-11-21"], ["2026-12-03", "2026-12-03"], ["2026-12-09", "2026-12-09"], ["2026-12-10", "2026-12-21"], ["2026-12-18", "2026-12-21"]])("gives the same figures as the shorter range does, %s to %s", async (start, end) => {
    const { now, season, totals, seasonTotals } = await bothWays(db, start, end);
    expect(season).toEqual(now);
    expect(seasonTotals).toEqual(totals);
  });
  it.each(ROW_KINDS.map(kind => [kind.kind, kind.rows as any[]] as const))("reads %s the same both ways", async (kind, rows) => {
    const last = rows.map(row => row.served_date).sort().at(-1), games = [...new Set(rows.map(row => row.game_id))].map(id => ({ id, date: kind.startsWith("D4 ") ? "2027-02-20" : last, type: 2, homeTeamId: 10, awayTeamId: 8, game_schedule_state: "OK" }));
    const { now, season, totals, seasonTotals } = await bothWays(seasonFixture({ forge_served_forecast_ledger: rows, forge_served_forecast_universe: [], games, players: [{ id: rows[0].player_id, fullName: "Sample", position: "C" }] }), "2026-12-01", "2026-12-21");
    expect([season, seasonTotals]).toEqual([now, totals]);
  });
  it("lists every player once, sorts, filters and pages like the shorter totals", async () => {
    const all: any[] = [];
    for (let page = 1, pages = 1; page <= pages; page++) { const { body } = await call(db, { view: "season_totals", page: String(page) }); expect(body.view).toBe("season_totals"); all.push(...body.rows); pages = body.pages; }
    expect(new Set(all.map(row => row.playerId)).size).toBe(all.length);
    expect(all.length).toBe(152);
    expect(all.every((row, i) => !i || all[i - 1].games >= row.games)).toBe(true);
    const { body } = await call(db, { view: "season_totals", team: "TOR", position: "D", sort: "mae", dir: "asc" });
    expect(body.rows.length).toBeGreaterThan(3);
    expect(body.rows.every((row: any) => row.position === "D" && row.team.split("/").includes("TOR"))).toBe(true);
    expect((await call(db, { view: "season_totals", q: "skater 012" })).body.rows.map((row: any) => row.player)).toEqual(["Sample Skater 012"]);
    expect((await call(db, { view: "season_totals", page: "99" })).body.rows.length).toBeGreaterThan(0);
  });
  it("names a winner only when every matched game has the same basis", () => {
    const day = { date: "2026-12-10", games: 2, projected: 4, actual: 3, error: 1, absolute: 1, squared: 1, matched: 2, sameBasis: 2, matchedForge: 1, matchedBaseline: 3, satOut: 0, open: 0, incomplete: 0, noNumber: 0, reportedOut: 0, reportedOutPlayed: 0, moved: 0, positionUnknown: 0 };
    const paired = (sameBasis: number) => seasonFigures({ start: "2026-10-22", days: [{ ...day, sameBasis }], lists: [] }, TODAY).paired;
    expect([paired(2).closer, paired(1).closer, paired(0).closer, paired(1).sameTarget]).toEqual(["forge", null, null, false]);
  });
  it("has season coverage only when every listed position is confirmed", () => {
    const list = { date: "2026-12-10", state: "known" as const, eligible: 39, forecast: 32, positionUnknown: 0 }, of = (lists: any[], days: any[] = []) => seasonFigures({ start: "2026-10-22", days, lists }, TODAY).coverage;
    expect(of([list])).toMatchObject({ state: "known", eligible: 39, forecast: 32, positionUnknown: 0 });
    expect(of([{ ...list, positionUnknown: 1 }, { ...list, date: "2026-12-11" }])).toMatchObject({ state: "incomplete", eligible: null, share: null, positionUnknown: 1, completeDates: 1, dates: 2 });
    // The same for a saved row.
    expect(of([list], [{ date: list.date, positionUnknown: 1 }])).toMatchObject({ state: "incomplete", eligible: null, share: null });
  });
  it("reads the number of unconfirmed positions per date", async () => {
    const some = TABLES.forge_served_forecast_universe.find(row => row.player_class === "skater" && row.served_date === "2026-12-10")!.player_id;
    const own = seasonFixture({ ...TABLES, players: TABLES.players.map(row => row.id === some ? { ...row, position: null } : row) }), data = await loadAccountabilitySeason(own.client, { start: "2026-12-10", end: "2026-12-10" });
    expect(data.lists.map(row => row.positionUnknown)).toEqual([1]);
    expect(seasonFigures(data, TODAY).coverage).toMatchObject({ state: "incomplete", share: null, positionUnknown: 1 });
  });
  it("reads more than a thousand players in pages, and names them all", async () => {
    const wide = Array.from({ length: 1250 }, (_, i) => ledgerRow({ player_id: 20000 + i, game_id: 700 })), many = seasonFixture({ forge_served_forecast_ledger: wide, forge_served_forecast_universe: [], games: [{ id: 700, date: "2026-12-10", type: 2, homeTeamId: 10, awayTeamId: 8, game_schedule_state: "OK" }], players: wide.map(row => ({ id: row.player_id, fullName: `Sample ${row.player_id}`, position: "C" })) } as Partial<FixtureTables>);
    const data = await loadAccountabilitySeason(many.client, seasonRange(TODAY));
    expect([data.totals.length, data.players.size, many.asked.filter(name => name === "forge_accountability_totals").length]).toEqual([1250, 1250, 2]);
  });
  it.each([["23:59 the evening before", "2026-12-22T04:59:00Z", "2026-12-20"], ["just after midnight", "2026-12-22T05:01:00Z", "2026-12-21"], ["3 a.m.", "2026-12-22T08:00:00Z", "2026-12-21"], ["noon", FIXTURE_NOW, "2026-12-21"],
    ["just after midnight in summer time", "2027-04-02T04:01:00Z", "2027-04-01"]])("ends yesterday, Eastern, at %s", async (_, at, end) => {
    const own = seasonFixture(TABLES), res: any = { setHeader: () => undefined, status: () => res, json(body: any) { res.body = body; return res; } };
    await createAccountabilityHandler({ loadWindow: async () => { throw new Error("not asked"); }, loadDrift: async () => { throw new Error("not asked"); }, loadSeason: range => loadAccountabilitySeason(own.client, range), now: () => new Date(at) })({ method: "GET", query: { view: "season" } } as any, res);
    expect(res.body.end).toBe(end);
    expect(new Set(own.ranges.map(String))).toEqual(new Set([`2026-10-22,${end}`]));
  });
  it("ends yesterday even when no games were played then, and doesn't call that day missing", async () => {
    const played = new Set(TABLES.games.map(game => game.date)), idle = Array.from({ length: 25 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`).find(date => !played.has(date))!, data = await loadAccountabilitySeason(db.client, { start: "2026-10-22", end: idle }), today = new Date(Date.parse(`${idle}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
    expect(seasonRange(today).end).toBe(idle);
    const figures = seasonFigures(data, today);
    expect([figures.evidence.missingDates.includes(idle), figures.daily.some(point => point.date === idle), data.lists.some(list => list.date === idle)]).toEqual([false, false, false]);
  });
  describe("season reply by listed position", () => {
    // One game date, so the season has a complete list. 20 a side; the first 16 of each have a FORGE number.
    const date = "2026-12-10", ADDED = 9150, sides = [[9100, 10], [9200, 8]] as const;
    const listed = sides.flatMap(([first, team_id]) => Array.from({ length: 20 }, (_, i) => ({ served_date: date, game_id: 5, player_id: first + i, player_class: "skater", team_id })));
    const row = (player_id: number, team_id: number) => ledgerRow({ game_id: 5, player_id, team_id, opponent_team_id: 18 - team_id });
    const tablesWith = (position?: string | null, { number = true, list = true, shortList = false, day = date, game = 5 } = {}): Partial<FixtureTables> => {
      const added = position !== undefined, base = shortList ? listed.slice(4) : listed;
      return { forge_served_forecast_ledger: [...base.filter(item => item.player_id % 100 < 16).map(item => row(item.player_id, item.team_id)), ...(added && number ? ["bridge_exact", "naive_last5"].map(source => ledgerRow({ source, served_date: day, game_id: game, player_id: ADDED, team_id: 10, opponent_team_id: 8 })) : [])],
        forge_served_forecast_universe: [...base, ...(added && list ? [{ served_date: day, game_id: game, player_id: ADDED, player_class: "skater", team_id: 10 }] : [])],
        games: [{ id: 5, date, type: 2, homeTeamId: 10, awayTeamId: 8, game_schedule_state: "OK" }], players: [...listed.map(item => ({ id: item.player_id, fullName: `Sample ${item.player_id}`, position: "C" })), ...(added ? [{ id: ADDED, fullName: "Sample Added", position }] : [])] };
    };
    const VIEWS: Record<string, string>[] = [{ view: "overview", start: date, end: date }, { view: "games", start: date, end: date }, { view: "totals", start: date, end: date }, { view: "season" }, { view: "season_totals" }];
    const flat = (value: any, path = ""): Array<[string, unknown]> => value !== null && typeof value === "object" ? Object.entries(value).flatMap(([key, item]) => flat(item, path ? `${path}.${key}` : key)) : [[path, value]];
    const replies = async (tables: Partial<FixtureTables>) => { const db = seasonFixture(tables); return Promise.all(VIEWS.map(async query => { const { status, body, headers } = await call(db, query); return new Map([...flat(body), ["status", status], ...flat(headers, "headers")] as Array<[string, unknown]>); })); };
    const differing = async (one: Partial<FixtureTables>, other: Partial<FixtureTables>) => { const [a, b] = [await replies(one), await replies(other)];
      return Object.fromEntries(VIEWS.map((query, i) => [query.view, [...new Set([...a[i].keys(), ...b[i].keys()])].filter(key => a[i].get(key) !== b[i].get(key)).sort()])); };
    const NOTHING = { overview: [], games: [], totals: [], season: [], season_totals: [] }, NO_SHARE = ["coverage.eligible", "coverage.forecast", "coverage.share"];
    it.each([["with a number", {}], ["without a number", { number: false }], ["with a number but not on the list", { list: false }], ["on a day without a game", { day: "2026-12-12", game: 77 }]])("has the same fields for every position: %s", async (_, over) => {
      expect(await differing(tablesWith(), tablesWith("G", over))).toEqual({ ...NOTHING, season: NO_SHARE });
      // Without a complete list.
      expect(await differing(tablesWith(undefined, { shortList: true }), tablesWith("G", { ...over, shortList: true }))).toEqual(NOTHING);
    });
    it("compares the replies for two positions", async () => {
      const found = await differing(tablesWith("G"), tablesWith(null));
      expect({ ...found, overview: [] }).toEqual(NOTHING);
      expect(found.overview).toEqual(["coverage.eligible", "coverage.positionUnknown", "coverage.share", "positionUnknown"]);
    });
    it("gives season coverage as three numbers or three nulls", async () => {
      const { body } = await call(seasonFixture(tablesWith("G")), { view: "season" });
      expect(body.coverage).toEqual({ eligible: null, forecast: null, share: null });
      for (const key of ["positionUnknown", "listsFrom"]) expect(body).not.toHaveProperty(key);
      expect((await call(seasonFixture(tablesWith()), { view: "season" })).body.coverage).toEqual({ eligible: 40, forecast: 32, share: 0.8 });
    });
  });
  it("never starts before tracking did and stays within what the functions accept", () => {
    expect(seasonRange(TODAY)).toEqual({ start: "2026-10-22", end: "2026-12-21" });
    expect(seasonRange("2027-12-01")).toEqual({ start: "2026-10-22", end: "2027-08-18" });
  });
});

describe("without the season functions", () => {
  it("leaves every present reply as it is, apart from season: false", async () => {
    const without = seasonFixture(TABLES, { installed: false }), range = { start: "2026-11-22", end: "2026-12-21" };
    for (const query of [{ view: "overview", ...range }, { view: "games", ...range }, { view: "totals", ...range }] as Array<Record<string, string>>) expect(await call(without, query)).toEqual(await call(without, query, false));
    expect((await call(without, { view: "overview", ...range })).body.season).toBe(false);
    expect((await call(seasonFixture(TABLES), { view: "overview", ...range })).body.season).toBe(true);
  });
  it("follows the database within a minute, whatever the kept replies then add", async () => {
    let time = 0; const db = seasonFixture(TABLES, { installed: false }), ready = seasonReadiness(db.client, { clock: () => time }), handler = createAccountabilityHandler({ loadWindow: request => loadAccountabilityWindow(db.client, request, NOW), loadDrift: request => loadAccountabilityDrift(db.client, request), loadSeason: range => loadAccountabilitySeason(db.client, range, NOW), seasonReady: ready, now: NOW });
    const visit = async () => { const headers: Record<string, string> = {}, res: any = { setHeader: (key: string, value: string) => { headers[key] = value; }, status: () => res, json(body: any) { res.body = body; return res; } }; await handler({ method: "GET", query: { view: "overview", start: "2026-12-10", end: "2026-12-14" } } as any, res); return [res.body.season, headers["Cache-Control"]]; };
    expect(await visit()).toEqual([false, ACCOUNTABILITY_CACHE]);
    db.installed = true; time += 60000; expect(await visit()).toEqual([true, ACCOUNTABILITY_CACHE]);
    db.installed = false; time += 60000; expect(await visit()).toEqual([false, ACCOUNTABILITY_CACHE]);
  });
  it("keeps an overview for five minutes at most when the check got no answer, and as long as ever when it did", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const query = { view: "overview", start: "2026-12-10", end: "2026-12-14" }, waiting = { ...query, end: "2026-12-21" }, kept = async (options: { installed?: boolean; failing?: boolean }, asked = query) => { const { body, headers } = await call(seasonFixture(TABLES, options), asked); return [body.season, headers["Cache-Control"]]; };
    expect(await kept({ failing: true })).toEqual([false, "public, s-maxage=300"]);
    expect(await kept({ failing: true }, waiting)).toEqual([false, "public, s-maxage=300"]);
    expect(await kept({ installed: false })).toEqual([false, ACCOUNTABILITY_CACHE]);
    expect(await kept({})).toEqual([true, ACCOUNTABILITY_CACHE]);
    // Without dates nothing is kept at all, and the other views don't depend on the check.
    expect((await call(seasonFixture(TABLES, { failing: true }), { view: "overview" })).headers["Cache-Control"]).toBe("no-store");
    expect((await call(seasonFixture(TABLES, { failing: true }), { ...query, view: "totals" })).headers["Cache-Control"]).toBe(ACCOUNTABILITY_CACHE);
  });
  it("answers a season request with its own code, never cached", async () => {
    for (const view of ["season", "season_totals"]) { const { status, body, headers } = await call(seasonFixture(TABLES, { installed: false }), { view }); expect([status, body.code, headers["Cache-Control"]]).toEqual([404, "season_unavailable", "no-store"]); expect(JSON.stringify(body)).not.toMatch(/forge_accountability|function/); }
    expect((await call(seasonFixture(TABLES), { view: "season" }, false)).body.code).toBe("season_unavailable");
  });
  it("reports another failure as a failed read, not as missing functions", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { status, body } = await call(seasonFixture(TABLES, { failing: true }), { view: "season" });
    expect([status, body.code]).toEqual([503, "read_failed"]);
    expect((await call(seasonFixture(TABLES, { failing: true }), { view: "overview", start: "2026-12-10", end: "2026-12-14" })).body.season).toBe(false);
  });
});

describe("asking whether the functions exist", () => {
  it("asks once for many visitors, and an answer is never older than a minute", async () => {
    let time = 0; const db = seasonFixture(TABLES, { installed: false }), ready = seasonReadiness(db.client, { clock: () => time });
    expect(await Promise.all([ready(), ready(), ready()])).toEqual(["missing", "missing", "missing"]);
    expect(db.asked.length).toBe(1);
    // Applied: a visit in the second half of the minute renews the answer behind the scenes.
    db.installed = true; time = 29000; expect(await ready()).toBe("missing"); expect(db.asked.length).toBe(1);
    time = 31000; expect(await ready()).toBe("missing"); await new Promise(done => setTimeout(done, 20)); expect(await ready()).toBe("yes"); expect(db.asked.length).toBe(2);
    // Undone, and nobody came by for an hour: the old yes is not used.
    db.installed = false; time += 3600000; expect(await ready()).toBe("missing");
    db.installed = true; time += 60000; expect(await ready()).toBe("yes");
  });
  it("asks again five minutes after a slow check", async () => {
    let time = 0, asked = 0; const slow = { rpc: () => ({ limit: () => ({ abortSignal: (signal: AbortSignal) => { asked++; return new Promise(done => signal.addEventListener("abort", () => done({ error: { message: "aborted" } }))); } }) }) }, ready = seasonReadiness(slow, { clock: () => time, waitMs: 40 });
    const waits: number[] = [];
    for (let visit = 0; visit < 60; visit++) { const began = performance.now(); expect(await ready()).toBe("no answer"); waits.push(performance.now() - began); time += 10000; }
    // Sixty visits in ten minutes: two waited.
    expect([asked, waits.filter(ms => ms > 30).length]).toEqual([2, 2]);
  });
  it("stops waiting after 30 seconds and reads again for the next request", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0; const chain: any = { order: () => chain, limit: () => chain, range: () => chain, abortSignal: (signal: AbortSignal) => new Promise(done => signal.addEventListener("abort", () => done({ data: null, count: null, error: { message: "aborted" } }))) };
      const load = cachedSeasonLoader(range => loadAccountabilitySeason({ rpc: () => { calls++; return chain; } }, range)); let state = "waiting";
      load(seasonRange(TODAY)).catch(() => { state = "failed"; });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(state).toBe("failed");
      const before = calls; load(seasonRange(TODAY)).catch(() => undefined); await vi.advanceTimersByTimeAsync(10);
      expect(calls).toBeGreaterThan(before);
      await vi.advanceTimersByTimeAsync(30_000);
    } finally { vi.useRealTimers(); }
  });
  it.each(["games", "sat_out", "open_games", "matched_games"])("needs a number for %s", async column => {
    const day = Object.fromEntries(["games", "matched_games", "same_basis_games", "sat_out", "open_games", "incomplete", "no_number", "reported_out", "reported_out_played", "moved", "position_unknown", "projected", "actual", "error_sum", "absolute_error_sum", "squared_error_sum", "matched_forge_error_sum", "matched_baseline_error_sum"].map(name => [name, 0]));
    const answer = (row: any) => ({ rpc: (name: string) => { const data = name === "forge_accountability_daily" ? [row] : [], chain: any = { order: () => chain, limit: () => chain, range: () => chain, abortSignal: async () => ({ data, count: data.length, error: null }) }; return chain; }, from: () => { throw new Error("no players to read"); } });
    const row = { served_date: "2026-10-22", ...day };
    expect((await loadAccountabilitySeason(answer(row), seasonRange(TODAY))).days.length).toBe(1);
    await expect(loadAccountabilitySeason(answer({ ...row, [column]: null }), seasonRange(TODAY))).rejects.toThrow("Unexpected season count");
  });
  it("stops waiting after its own time", async () => {
    const stuck = { rpc: () => ({ limit: () => ({ abortSignal: (signal: AbortSignal) => new Promise(done => signal.addEventListener("abort", () => done({ error: { message: "aborted" } }))) }) }) };
    const began = Date.now(); expect(await seasonReadiness(stuck, { waitMs: 50 })()).toBe("no answer"); expect(Date.now() - began).toBeLessThan(1500);
  });
  it("keeps one loaded season for ten minutes and never a failure", async () => {
    let time = 0, loads = 0, fail = true; const load = cachedSeasonLoader(async range => { loads++; if (fail) throw new Error("made up"); return { ...range } as any; }, { clock: () => time }), range = seasonRange(TODAY);
    await expect(load(range)).rejects.toThrow(); fail = false; await load(range); await load(range); expect(loads).toBe(2);
    time = 600001; await load(range); expect(loads).toBe(3); await load({ ...range, end: "2026-12-22" }); expect(loads).toBe(4);
  });
});
