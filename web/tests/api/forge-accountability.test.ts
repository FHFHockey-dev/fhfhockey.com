// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_NOW, fixtureTables, ledgerRow, MOVED_FROM, movedGame, type FixtureTables } from "../../__tests__/fixtures/forgeAccountabilityFixture";
import { postgrestFixture, type FixtureRequest } from "../../__tests__/fixtures/postgrestFixture";
import { createAccountabilityHandler, ACCOUNTABILITY_CACHE, ACCOUNTABILITY_WAITING_CACHE } from "lib/forge-accountability/accountabilityApi.server";
import { cachedWindowLoader, LEDGER_COLUMNS, loadAccountabilityDrift, loadAccountabilityWindow } from "lib/forge-accountability/accountabilityData.server";
import { GOALIE_STUDY_HOLD_ACTIVE } from "lib/forge-accountability/goalieStudyHoldout";
import { isNoindexPath } from "lib/seo";
import ROW_KINDS from "../../__tests__/fixtures/forgeLedgerRowKinds.json";

const TABLES = fixtureTables();
type Options = { now?: string; lifted?: boolean; tables?: Partial<FixtureTables> };
async function call(query: Record<string, string | string[]>, { now = FIXTURE_NOW, lifted, tables = TABLES }: Options = {}, method = "GET") {
  const log: FixtureRequest[] = [], db = postgrestFixture(tables, log), headers: Record<string, string> = {};
  const res: any = { statusCode: 200, setHeader: (key: string, value: string) => { headers[key] = value; }, status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = body; return this; } };
  await createAccountabilityHandler({ loadWindow: request => loadAccountabilityWindow(db, request, () => new Date(now)), loadDrift: request => loadAccountabilityDrift(db, request), now: () => new Date(now), ...(lifted ? { goalieHoldActive: false } : {}) })(
    { method, query } as any, res);
  return { status: res.statusCode as number, body: res.body, headers, log, reads: log.filter(entry => entry.table.startsWith("forge_")) };
}
afterEach(() => vi.restoreAllMocks());

describe("GET /api/v1/forge/accountability", () => {
  it("defaults to skaters over the last 30 finished days, and says how long a reply may be kept", async () => {
    const { status, body, headers } = await call({ view: "overview" });
    expect(status).toBe(200);
    // Results are still due in this range, so an old reply is allowed for an hour more, not a day.
    expect((await call({ view: "overview", start: "2026-11-22", end: "2026-12-21" })).headers["Cache-Control"]).toBe(ACCOUNTABILITY_WAITING_CACHE);
    // The same address without dates means another range tomorrow.
    expect(headers["Cache-Control"]).toBe("no-store");
    expect([ACCOUNTABILITY_CACHE, ACCOUNTABILITY_WAITING_CACHE]).toEqual(["public, s-maxage=3600, stale-while-revalidate=86400", "public, s-maxage=3600, stale-while-revalidate=3600"]);
    expect((await call({ view: "overview", start: "2026-11-15", end: "2026-11-30" })).headers["Cache-Control"]).toBe(ACCOUNTABILITY_CACHE);
    expect(body.asOf).toBe(FIXTURE_NOW);
    expect(body).toMatchObject({ view: "overview", start: "2026-11-22", end: "2026-12-21", playerClass: "skater", today: "2026-12-22" });
    expect(body.summary.n).toBe(body.counts.graded);
    expect(body.paired.n).toBeLessThanOrEqual(body.summary.n);
    expect(body.counts.satOut).toBeGreaterThan(0);
    expect(body.counts.waiting).toBeGreaterThan(0);
    expect(body.evidence.missingDates).toEqual(["2026-12-09"]);
    expect(body.coverage).toMatchObject({ state: "missing", share: null });
    expect(body.variance.reduce((n: number, bin: any) => n + bin.n, 0)).toBe(body.summary.n);
    expect(body.calibration.reduce((n: number, bin: any) => n + bin.n, 0)).toBe(body.summary.n);
    expect(body.daily.reduce((n: number, point: any) => n + point.n, 0)).toBe(body.summary.n);
  });

  it("reports forecast coverage while results are pending, from columns that hold no result", async () => {
    // Dec 21 is unsettled in the made-up data; its player list is complete.
    const { body, log } = await call({ view: "overview", start: "2026-12-10", end: "2026-12-21" }), members = TABLES.forge_served_forecast_universe.filter(row => row.player_class === "skater" && row.served_date >= "2026-12-10" && row.served_date <= "2026-12-21");
    expect(body.counts.waiting).toBeGreaterThan(0);
    expect(body.coverage).toMatchObject({ state: "known", eligible: members.length });
    expect(body.coverage.share).toBeGreaterThan(0.9);
    expect(body.coverage.share).toBeLessThan(1);
    expect(log.filter(entry => entry.table === "forge_served_forecast_universe").every(entry => entry.params.get("select") === "served_date,game_id,player_id,player_class,team_id")).toBe(true);
  });

  it("agrees with an independent pass over the raw rows", async () => {
    const { body } = await call({ view: "overview", start: "2026-12-01", end: "2026-12-14" });
    const errors = TABLES.forge_served_forecast_ledger.filter(row => row.source.startsWith("bridge") && row.player_class === "skater" && row.dressed === true && row.exp_fantasy_points !== null
      && !(row.served_date === MOVED_FROM && row.game_id === movedGame(TABLES).id) && row.served_date >= "2026-12-01" && row.served_date <= "2026-12-14").map(row => Number(row.exp_fantasy_points) - Number(row.act_fantasy_points));
    expect(body.summary.n).toBe(errors.length);
    expect(body.summary.mae).toBeCloseTo(errors.reduce((s, e) => s + Math.abs(e), 0) / errors.length, 3);
    expect(body.summary.rmse).toBeCloseTo(Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / errors.length), 3);
    expect(body.summary.bias).toBeCloseTo(errors.reduce((s, e) => s + e, 0) / errors.length, 3);
  });

  it.each([
    [{}, "invalid_query"], [{ view: "season", start: "2026-12-01" }, "invalid_query"], [{ view: "season", class: "goalie" }, "invalid_query"], [{ view: "season_totals", class: "skater" }, "invalid_query"], [{ view: "season_totals", position: "G" }, "invalid_query"], [{ view: "season_totals", end: "2026-12-01" }, "invalid_query"], [{ view: "overview", days: "7" }, "invalid_query"], [{ view: "overview", team: "TOR" }, "invalid_query"],
    [{ view: "overview", goalies: "open" }, "invalid_query"], [{ view: "overview", class: "all" }, "invalid_query"], [{ view: "overview", start: "2026-02-30" }, "invalid_query"],
    [{ view: "overview", start: ["2026-12-01", "2026-12-02"] }, "invalid_query"], [{ view: "games", team: "XXX" }, "invalid_query"], [{ view: "games", position: "LW" }, "invalid_query"],
    [{ view: "games", sort: "run_id" }, "invalid_query"], [{ view: "games", page: "0" }, "invalid_query"], [{ view: "games", q: "a" }, "invalid_query"], [{ view: "games", q: "x".repeat(41) }, "invalid_query"],
    [{ view: "drift", player: "9000001", date: "2026-12-10" }, "invalid_query"], [{ view: "drift", player: "9000001", game: "1" }, "invalid_query"], [{ view: "drift", player: "1;drop", game: "1", date: "2026-12-10" }, "invalid_query"],
    [{ view: "overview", start: "2026-10-21", end: "2026-10-25" }, "before_history"], [{ view: "overview", start: "2026-12-01", end: "2026-12-23" }, "future_date"],
    [{ view: "overview", start: "2026-12-10", end: "2026-12-01" }, "reversed_range"], [{ view: "overview", start: "2026-11-20", end: "2026-12-21" }, "range_too_long"],
  ] as Array<[Record<string, string | string[]>, string]>)("refuses %j before any read", async (query, code) => {
    const { status, body, headers, log } = await call(query);
    expect([status, body.code, log.length, headers["Cache-Control"]]).toEqual([400, code, 0, "no-store"]);
  });

  it("accepts exactly 31 days", async () => {
    expect((await call({ view: "overview", start: "2026-11-21", end: "2026-12-21" })).status).toBe(200);
  });

  it("is GET only", async () => {
    const { status, headers, log } = await call({ view: "overview" }, {}, "POST");
    expect([status, headers.Allow, log.length]).toEqual([405, "GET", 0]);
  });

  it("filters, sorts and pages the per-game rows", async () => {
    const { body } = await call({ view: "games", team: "TOR", position: "D", sort: "error", dir: "desc" });
    expect(body.rows.length).toBeGreaterThan(0);
    expect(body.rows.every((row: any) => row.team === "TOR" && row.position === "D")).toBe(true);
    const errors = body.rows.map((row: any) => row.error).filter((value: any) => value !== null);
    expect(errors).toEqual([...errors].sort((a, b) => b - a));
    const first = (await call({ view: "games" })).body, last = (await call({ view: "games", page: String(first.pages) })).body, beyond = (await call({ view: "games", page: "9999" })).body;
    expect(first.rows).toHaveLength(100);
    expect(last.rows).toHaveLength(first.total - 100 * (first.pages - 1));
    expect([beyond.page, beyond.rows]).toEqual([first.pages, last.rows]);
    const found = (await call({ view: "games", q: "skater 001" })).body;
    expect(new Set(found.rows.map((row: any) => row.player))).toEqual(new Set(["Sample Skater 001"]));
  });

  it("matches names without accents and never matches an unnamed player", async () => {
    const tables = { forge_served_forecast_ledger: [ledgerRow({ player_id: 1 }), ledgerRow({ player_id: 2 })], players: [{ id: 1, fullName: "Tomáš Vzorek", position: "C" }, { id: 2, fullName: null, position: "C" }] };
    expect((await call({ view: "games", q: "tomas" }, { tables })).body.rows.map((row: any) => row.playerId)).toEqual([1]);
    expect((await call({ view: "games", sort: "player", dir: "asc" }, { tables })).body.rows.map((row: any) => row.player)).toEqual(["Tomáš Vzorek", null]);
  });

  it("finds a name with either kind of apostrophe", async () => {
    for (const fullName of ["Pat O'Sample", "Pat O\u2019Sample"]) for (const q of ["o'sample", "o\u2019sample"])
      expect((await call({ view: "games", q }, { tables: { forge_served_forecast_ledger: [ledgerRow({ player_id: 1 })], players: [{ id: 1, fullName, position: "C" }] } })).body.total).toBe(1);
  });

  it("totals add up to the per-game rows", async () => {
    const query = { start: "2026-12-01", end: "2026-12-05", team: "TOR" };
    const games = (await call({ view: "games", ...query })).body, totals = (await call({ view: "totals", ...query })).body;
    expect(games.pages).toBe(1);
    const add = (rows: any[], key: string) => rows.reduce((s, row) => s + (row[key] ?? 0), 0);
    expect(add(totals.rows, "variance")).toBeCloseTo(add(games.rows, "variance"), 2);
    expect(add(totals.rows, "games")).toBe(games.rows.filter((row: any) => row.status === "graded").length);
    expect(add(totals.rows, "satOut")).toBe(games.rows.filter((row: any) => row.status === "sat_out").length);
  });

  it("reports drift only for checkpoints that exist", async () => {
    const target = TABLES.forge_served_forecast_ledger.find(row => row.player_class === "skater" && row.dressed === true && row.served_date === "2026-12-10" && row.source === "bridge_exact")!;
    const { body, log } = await call({ view: "drift", player: String(target.player_id), game: String(target.game_id), date: "2026-12-10" });
    expect(body.points.map((point: any) => point.captured)).toEqual([false, false, false, true]);
    expect(body.actual).toBe(Number(target.act_fantasy_points));
    expect(log.map(entry => entry.table).sort()).toEqual(["forge_served_forecast_ledger", "games", "players"]);
  });

  it("grades a moved game once and answers its detail for the row that was opened", async () => {
    const moved = movedGame(TABLES), MOVED = { from: MOVED_FROM, to: String(moved.date) };
    const saves = TABLES.forge_served_forecast_ledger.filter(row => row.game_id === moved.id && row.player_class === "skater" && row.source === "bridge_exact" && row.dressed && row.exp_fantasy_points), player = saves[0].player_id;
    // The first range ends before the game's new date, so its date has to be read by id.
    for (const [start, end] of [["2026-12-01", MOVED.from], ["2026-12-01", "2026-12-10"]]) {
      const { rows } = (await call({ view: "games", start, end, sort: "player", dir: "asc", q: TABLES.players.find(row => row.id === player)!.fullName })).body;
      expect(rows.filter((row: any) => row.gameId === moved.id).map((row: any) => [row.date, row.status])).toEqual(end === MOVED.from ? [[MOVED.from, "moved"]] : [[MOVED.to, "graded"], [MOVED.from, "moved"]]);
    }
    const detail = async (date: string) => (await call({ view: "drift", player: String(player), game: String(moved.id), date })).body, number = (date: string) => Number(saves.find(row => row.player_id === player && row.served_date === date)!.exp_fantasy_points);
    const [before, after] = [await detail(MOVED.from), await detail(MOVED.to)];
    expect([before.status, before.actual, before.points.at(-1).projected]).toEqual(["moved", null, number(MOVED.from)]);
    expect([after.status, after.points.at(-1).projected, after.points.slice(0, 3).some((point: any) => point.captured)]).toEqual(["graded", number(MOVED.to), false]);
    expect(number(MOVED.to)).not.toBe(number(MOVED.from));
    // A moved game's list doesn't count on its old date.
    expect((await call({ view: "overview", start: "2026-12-01", end: "2026-12-07" })).body.coverage.state).toBe("known");
  });

  it("covers only rows with a FORGE number and counts the others apart", async () => {
    const scope = { start: "2026-12-10", end: "2026-12-21" }, { body } = await call({ view: "overview", ...scope }), within = (row: any) => row.player_class === "skater" && row.served_date >= scope.start && row.served_date <= scope.end;
    const forge = TABLES.forge_served_forecast_ledger.filter(row => within(row) && row.source !== "naive_last5"), blank = forge.filter(row => row.exp_fantasy_points === null);
    expect(blank.length).toBeGreaterThan(10);
    const out = forge.filter(row => row.participation_probability !== null);
    expect([body.coverage.forecast, body.counts.noNumber, body.counts.noNumberDressed]).toEqual([forge.length - blank.length - out.length, blank.length, blank.filter(row => row.dressed).length]);
    expect(body.counts.noNumberDressed).toBeGreaterThan(0);
    expect([body.counts.reportedOut, body.counts.reportedOutPlayed]).toEqual([out.filter(row => row.dressed !== true).length, out.filter(row => row.dressed === true).length]);
    expect(out.length).toBeGreaterThan(0);
    const { rows } = (await call({ view: "games", ...scope, sort: "projected", dir: "asc" })).body;
    expect(rows[0].projected).toBe(0);
  });

  it("reads its columns from its four tables", async () => {
    for (const query of [{ view: "overview" }, { view: "games" }, { view: "totals" }, { view: "drift", player: "9000001", game: "2026020001", date: "2026-10-22" }]) {
      const { body, log } = await call(query as any);
      expect(JSON.stringify(body)).not.toMatch(/run_?id|watermark|market|receipt|naive|bridge/i);
      for (const entry of log) {
        expect(entry.params.get("select")).not.toMatch(/run_id|source_watermark|market_lines|receipt|started|start_probability|created_at|updated_at|\*/);
        expect(["forge_served_forecast_ledger", "forge_served_forecast_universe", "games", "players"]).toContain(entry.table);
      }
    }
    expect(LEDGER_COLUMNS).not.toMatch(/market|run_id|watermark/);
  });

  it("fails whole, uncached and without database text when a read is incomplete", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const headers: Record<string, string> = {}, res: any = { setHeader: (k: string, v: string) => { headers[k] = v; }, status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = body; return this; } };
    await createAccountabilityHandler({ loadWindow: async () => { throw new Error("secret table text"); }, loadDrift: async () => ({ facts: [], gameDates: new Map() }), now: () => new Date(FIXTURE_NOW) })({ method: "GET", query: { view: "overview" } } as any, res);
    expect([res.statusCode, res.body.code, headers["Cache-Control"]]).toEqual([503, "read_failed", "no-store"]);
    expect(JSON.stringify(res.body)).not.toContain("secret");
    expect(error).toHaveBeenCalledOnce();
  });

  it("refuses a range whose row count exceeds the cap instead of returning part of it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const many = Array.from({ length: 20001 }, (_, index) => ledgerRow({ player_id: index + 1 }));
    expect((await call({ view: "overview", start: "2026-12-10", end: "2026-12-10" }, { tables: { forge_served_forecast_ledger: many } })).status).toBe(503);
  });

  it("keeps the unlinked page out of search and the sitemap", () => expect(isNoindexPath("/forge/accountability")).toBe(true));
});

describe("every kind of row the ledger can hold", () => {
  // The rows come from the real save and settle code. Per kind: the status of each row shown, newest date first, then graded, covered and matched.
  const [G, NO] = ["graded", "no_number"], WANT: Record<string, [string[], number, number, number]> = {
    A1: [[G], 1, 1, 0], A2: [[G], 1, 1, 0], A3: [[G], 1, 1, 0], A4: [[NO], 0, 0, 0], A5: [[NO], 0, 0, 0], A6: [["reported_out"], 0, 0, 0], A7: [[G], 1, 0, 0], A8: [["reported_out"], 0, 0, 0], A9: [[NO], 0, 0, 0], A10: [["sat_out"], 0, 1, 0],
    B1: [[], 0, 0, 0], B2: [[], 0, 0, 0], B3: [[], 0, 0, 0], B4: [[G], 1, 1, 0], B5: [[], 0, 0, 0], B6: [["sat_out"], 0, 1, 0], B7: [[], 0, 0, 0],
    C1: [["no_result"], 0, 1, 0], C2: [[G], 1, 1, 0], C3: [["no_result"], 0, 1, 0], C4: [["incomplete"], 0, 1, 0], C5: [["no_result"], 0, 1, 0], C6: [[G], 1, 1, 0], C7: [["no_result"], 0, 1, 0], C8: [[G], 1, 1, 0],
    D1: [[G], 1, 1, 0], D2: [[G], 1, 1, 0], D3: [[G, "moved"], 1, 1, 0], D4: [["moved"], 0, 0, 0], D5: [[G], 1, 1, 0], E1: [[], 0, 0, 0], E2: [[], 0, 0, 0], E3: [[], 0, 0, 0], E4: [[], 0, 0, 0], E5: [[], 0, 0, 0] };
  const show = async (rows: any[], { code = "", position = "C", state = "OK" } = {}) => {
    const last = rows.map(row => row.served_date).sort().at(-1), filler = (team_id: number, first: number) => Array.from({ length: 18 }, (_, i) => ({ served_date: "", game_id: 0, player_id: first + i, player_class: "skater", team_id }));
    // Each game is on the last date it was saved for; D4's has gone to another month.
    const games = [...new Map(rows.map(row => [row.game_id, row])).values()].map(({ game_id: id, team_id, opponent_team_id, is_home }) => ({ id, date: code === "D4" ? "2027-02-20" : last, type: 2, homeTeamId: is_home ? team_id : opponent_team_id, awayTeamId: is_home ? opponent_team_id : team_id, game_schedule_state: state }));
    const listed = games.flatMap(game => [...filler(game.homeTeamId, 9100), ...filler(game.awayTeamId, 9200)].map(row => ({ ...row, served_date: last, game_id: game.id })));
    const forge_served_forecast_universe = [...listed, ...rows.filter(row => row.player_class === "skater").map(row => ({ served_date: row.served_date, game_id: row.game_id, player_id: row.player_id, player_class: "skater", team_id: row.team_id }))].filter((row, i, all) => all.findIndex(other => other.player_id === row.player_id && other.game_id === row.game_id && other.served_date === row.served_date) === i);
    const tables = { forge_served_forecast_ledger: rows, forge_served_forecast_universe, games, players: [...[...new Set(rows.map(row => row.player_id))].map(id => ({ id, fullName: "Sample Row", position })), ...[...filler(10, 9100), ...filler(8, 9200)].map(row => ({ id: row.player_id, fullName: "Sample Listed", position: "D" }))] };
    const scope = { start: "2026-12-01", end: "2026-12-21" };
    return { overview: (await call({ view: "overview", ...scope }, { tables })).body, games: (await call({ view: "games", ...scope }, { tables })).body, totals: (await call({ view: "totals", ...scope }, { tables })).body, row: rows[0] };
  };
  it("has an expected answer for each of the 35 kinds", () => expect(ROW_KINDS.map(kind => kind.kind.split(" ")[0])).toEqual(Object.keys(WANT)));
  it.each(ROW_KINDS.map(kind => [kind.kind, kind.rows as any[]] as const))("%s", async (kind, rows) => {
    const code = kind.split(" ")[0], [statuses, graded, covered] = WANT[code], { overview, games } = await show(rows, { code });
    expect(games.rows.map((row: any) => row.status)).toEqual(statuses);
    expect([overview.summary.n, overview.stats.every((stat: any) => stat.n === graded)]).toEqual([graded, true]);
    if (overview.coverage.state === "known") expect(overview.coverage.forecast).toBe(covered);
    else expect([code, overview.coverage.state]).toEqual([code, code === "D4" ? "missing" : "known"]);
  });
  const rowsOf = (code: string) => ROW_KINDS.find(kind => kind.kind.startsWith(`${code} `))!.rows as any[];
  it("marks the special ones: played though reported out, a missing stat, the re-aimed number", async () => {
    expect((await show(rowsOf("A7"))).games.rows[0]).toMatchObject({ status: "graded", reportedOut: true, projected: 0 });
    expect((await show(rowsOf("A6"))).games.rows[0]).toMatchObject({ status: "reported_out", dressed: false });
    for (const code of ["A9", "C4"]) expect((await show(rowsOf(code))).overview.counts.missingStat).toBe(1);
    expect((await show(rowsOf("A4"))).overview.counts).toMatchObject({ missingStat: 0, noNumberDressed: 1 });
    expect((await show(rowsOf("D2"))).games.rows[0]).toMatchObject({ reaimed: true, projected: 2.65 });
    const played = rowsOf("A8").map(row => ({ ...row, dressed: true, act_fantasy_points: 3.8 }));
    expect((await show(played)).games.rows[0].status).toBe("no_number");
  });
  it("matches a last-five number only when both rows hold a number and agree on the result", async () => {
    const forge = rowsOf("A1"), paired = async (code: string) => (await show([...forge, ...rowsOf(code).filter(row => row.source === "naive_last5").map(row => ({ ...row, player_id: forge[0].player_id, game_id: forge[0].game_id, served_date: forge[0].served_date, scheduled_at: forge[0].scheduled_at }))])).overview.paired.n;
    expect([await paired("B1"), await paired("B2"), await paired("B3"), (await show(rowsOf("C8"))).overview.paired.n]).toEqual([1, 1, 0, 0]);
  });
  it.each(["PPD", "CNCL"])("does not grade or cover a game marked %s, though its date stays", async state => {
    const { overview, games } = await show(rowsOf("A1"), { state });
    expect([games.rows[0].status, overview.summary.n, overview.counts.moved, overview.evidence.scheduledGames]).toEqual(["moved", 0, 1, 0]);
  });
  it.each([[""], ["G"], [null]])("leaves a skater row out of every view when the player's position is %j", async position => {
    const { overview, games, totals, row } = await show(rowsOf("A1"), { position: position as string });
    expect([overview.summary.n, overview.counts.graded, overview.positionUnknown, games.total, totals.total]).toEqual([0, 0, position === "G" ? 0 : 1, 0, 0]);
    // Eligible: skaters and players without a position.
    expect(overview.coverage).toMatchObject(position === "G" ? { state: "known", eligible: 36, forecast: 0, positionUnknown: 0 } : { state: "known", eligible: 37, forecast: 0, positionUnknown: 1 });
    const detail = (await call({ view: "drift", player: String(row.player_id), game: String(row.game_id), date: row.served_date }, { tables: { forge_served_forecast_ledger: [row], games: [], players: [{ id: row.player_id, fullName: "Sample Row", position }] } })).body;
    expect([detail.status, detail.actual, detail.points.some((point: any) => point.captured)]).toEqual([null, null, false]);
  });
  describe("coverage by listed position", () => {
    // One game. 20 at home and 20 away are listed; the first 16 a side have a FORGE number.
    const date = "2026-12-10", sides = [[9100, 10], [9200, 8]] as const, ids = sides.flatMap(([first]) => Array.from({ length: 20 }, (_, i) => first + i));
    const listed = sides.flatMap(([first, team_id]) => Array.from({ length: 20 }, (_, i) => ({ served_date: date, game_id: 5, player_id: first + i, player_class: "skater", team_id })));
    const rows = listed.filter(row => row.player_id % 100 < 16).map(({ player_id, team_id }) => ledgerRow({ game_id: 5, player_id, team_id, opponent_team_id: 18 - team_id }));
    const read = async (positions: Record<number, string | null | undefined>, { list = listed, saved = rows } = {}) => (await call({ view: "overview", start: date, end: date }, { tables: { forge_served_forecast_ledger: saved, forge_served_forecast_universe: list,
      games: [{ id: 5, date, type: 2, homeTeamId: 10, awayTeamId: 8, game_schedule_state: "OK" }], players: ids.filter(id => !(id in positions && positions[id] === undefined)).map(id => ({ id, fullName: `Sample ${id}`, position: id in positions ? positions[id] : "C" })) } })).body;
    it("counts a listed player without a position as eligible", async () => {
      expect((await read({})).coverage).toMatchObject({ state: "known", eligible: 40, forecast: 32, share: 0.8, positionUnknown: 0 });
      for (const unknown of [null, "", undefined]) expect((await read({ 9119: unknown })).coverage).toMatchObject({ state: "known", eligible: 40, forecast: 32, share: 0.8, positionUnknown: 1 });
    });
    it("counts him as not covered, with or without a number", async () => {
      const body = await read({ 9100: null });
      expect(body.coverage).toMatchObject({ state: "known", eligible: 40, forecast: 31, positionUnknown: 1 });
      expect([body.summary.n, body.positionUnknown]).toEqual([31, 1]);
    });
    it("needs 18 players with a position on each side", async () => {
      const list = listed.filter(row => row.player_id !== 9119 && row.player_id !== 9118);
      expect((await read({}, { list })).coverage).toMatchObject({ state: "known", eligible: 38 });
      expect((await read({ 9117: null }, { list })).coverage).toMatchObject({ state: "incomplete", eligible: null, share: null, positionUnknown: 1 });
    });
    it("is incomplete when no player has a position", async () => {
      const body = await read(Object.fromEntries(ids.map(id => [id, null])));
      expect(body.coverage).toMatchObject({ state: "incomplete", eligible: null, forecast: null, share: null, positionUnknown: 40, completeDates: 0, dates: 1 });
      expect(body.summary.n).toBe(0);
    });
    it("is incomplete when a saved player without a position isn't listed", async () => {
      expect((await read({ 9100: null }, { list: listed.filter(row => row.player_id !== 9100) })).coverage).toMatchObject({ state: "incomplete", share: null });
    });
    it.each([["a game that isn't in the schedule", 77, 10, null], ["a preseason game", 6, 10, { id: 6, date, type: 1, homeTeamId: 10, awayTeamId: 8, game_schedule_state: "OK" }], ["a team that isn't in the game", 5, 3, null]] as const)("is incomplete with players for %s", async (_, game_id, team_id, extra) => {
      const own = Array.from({ length: 5 }, (_unused, i) => ({ served_date: date, game_id, player_id: 9300 + i, player_class: "skater", team_id }));
      const games = [{ id: 5, date, type: 2, homeTeamId: 10, awayTeamId: 8, game_schedule_state: "OK" }, ...(extra ? [extra] : [])], players = [...ids, ...own.map(row => row.player_id)].map(id => ({ id, fullName: `Sample ${id}`, position: "C" }));
      for (const extraRows of [[], own.map(({ player_id }) => ledgerRow({ game_id, player_id, team_id }))]) for (const position of ["C", null]) {
        const { body } = await call({ view: "overview", start: date, end: date }, { tables: { forge_served_forecast_ledger: [...rows, ...extraRows], forge_served_forecast_universe: [...listed, ...own], games, players: players.map(row => row.id >= 9300 ? { ...row, position } : row) } });
        expect(body.coverage).toMatchObject({ state: "incomplete", eligible: null, forecast: null, share: null });
      }
    });
    it("uses the position as it is now", async () => {
      expect((await read({ 9100: "D" })).coverage).toMatchObject({ eligible: 40, forecast: 32, positionUnknown: 0 });
      expect((await read({ 9100: "G" })).coverage).toMatchObject({ eligible: 39, forecast: 31, positionUnknown: 0 });
    });
  });
  it("a list saved for a game that has since moved, with no forecast rows, doesn't count on the old date", async () => {
    const row = rowsOf("A1")[0], tables = { forge_served_forecast_ledger: [], games: [{ id: 5, date: "2027-02-20", type: 2, homeTeamId: 10, awayTeamId: 8, game_schedule_state: "OK" }], players: [{ id: 1, fullName: "Sample", position: "C" }],
      forge_served_forecast_universe: [{ served_date: row.served_date, game_id: 5, player_id: 1, player_class: "skater", team_id: 10 }] };
    expect((await call({ view: "overview", start: "2026-12-01", end: "2026-12-21" }, { tables })).body.coverage).toMatchObject({ dates: 0 });
  });
});

describe("goalie rows", () => {
  // Made-up goalie rows on several dates.
  const UNAVAILABLE = "Goalie forecast accuracy metrics are temporarily unavailable during an evaluation period.", NOTICE = `${UNAVAILABLE} Skater metrics remain available.`;
  const ID = 7777001, NAME = "Held Marker Goalie", MARK = "7777";
  const goalie = (served_date: string, source: string, over = {}) => ledgerRow({ served_date, source, player_id: ID, game_id: 7777, player_class: "goalie", exp_fantasy_points: MARK, act_fantasy_points: MARK, exp_saves: MARK, act_saves: MARK, exp_win_prob: "0.7777", act_win: 1, ...over });
  const seeded = (dates: string[], from?: { start: string; end: string }) => {
    const tables = from ? fixtureTables({ ...from, missing: "" }) : { ...TABLES };
    return { ...tables, forge_served_forecast_ledger: [...tables.forge_served_forecast_ledger, ...dates.flatMap(date => ["bridge_exact", "bridge_reaimed", "naive_last5"].map(source => goalie(date, source)))],
      forge_served_forecast_universe: [...tables.forge_served_forecast_universe, ...dates.map(date => ({ served_date: date, player_id: ID, game_id: 7777, player_class: "goalie", team_id: 10, dressed: true }))], players: [...tables.players, { id: ID, fullName: NAME, position: "G" }] };
  };
  const december = seeded(["2026-12-10", "2026-12-16", "2026-12-20"]);
  const clean = ({ body, log }: Awaited<ReturnType<typeof call>>) => {
    expect(log.flatMap(entry => entry.rows).filter(row => row.player_class === "goalie" || row.id === ID || row.position === "G")).toEqual([]);
    for (const entry of log.filter(entry => entry.table.startsWith("forge_"))) expect(entry.params.get("player_class")).toMatch(/^(eq\.skater|in\.\(skater\))$/);
    // The drift reply repeats the two ids the caller sent; everything else must be empty of the marker.
    const { playerId: _asked, gameId: _game, ...answer } = body;
    expect(JSON.stringify(answer)).not.toMatch(/7777|Held Marker/);
    if (body.view === "drift") expect(answer).toMatchObject({ actual: null, status: null, points: [6, 3, 1, 0].map(leadDays => ({ leadDays, projected: null, captured: false })) });
  };
  it.each([
    ["overview", { view: "overview" }], ["per game", { view: "games" }], ["per game, sorted by miss", { view: "games", sort: "error" }], ["totals", { view: "totals" }],
    ["player lookup, games", { view: "games", q: "held marker" }], ["player lookup, totals", { view: "totals", q: "held marker" }], ["goalie position filter", { view: "games", position: "G" }],
    ["team filter", { view: "totals", team: "TOR" }], ["drift", { view: "drift", player: String(ID), game: "7777", date: "2026-12-16" }],
  ] as Array<[string, Record<string, string>]>)("%s", async (_path, query) => {
    const result = await call(query, { tables: december });
    expect(result.status).toBe(200);
    clean(result);
  });
  it("gives the skater counts", async () => {
    const strip = (body: any) => JSON.stringify([body.summary, body.paired, body.counts, body.coverage, body.evidence, body.daily, body.stats, body.calibration, body.variance]);
    expect(strip((await call({ view: "overview" }, { tables: december })).body)).toBe(strip((await call({ view: "overview" })).body));
  });
  it("answers a goalie request with 403", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const view of ["overview", "games", "totals"]) {
      const result = await call({ view, class: "goalie" }, { tables: december });
      expect([result.status, result.body.code, result.log.length, result.headers["Cache-Control"]]).toEqual([403, "goalies_withheld", 0, "no-store"]);
      clean(result);
    }
    const broken = await call({ view: "overview" }, { tables: { ...december, forge_served_forecast_ledger: [ledgerRow({ scheduled_at: "not a time", exp_fantasy_points: MARK })] } });
    expect([broken.status, JSON.stringify(broken.body).includes(MARK)]).toEqual([503, false]);
  });
  it("stores the two kinds of range apart", async () => {
    const log: FixtureRequest[] = [], db = postgrestFixture(december, log), read = cachedWindowLoader(request => loadAccountabilityWindow(db, request));
    const held = await read({ start: "2026-12-10", end: "2026-12-20", goalies: false }), requests = log.length;
    expect(held.facts.concat(await read({ start: "2026-12-10", end: "2026-12-20", goalies: false }).then(value => value.facts)).some(row => row.playerClass === "goalie")).toBe(false);
    expect([held.universe.some(row => row.playerClass === "goalie"), held.players.has(ID), log.length]).toEqual([false, false, requests]);
    expect((await read({ start: "2026-12-10", end: "2026-12-20", goalies: true })).facts.some(row => row.playerClass === "goalie")).toBe(true);
  });
  it.each(["2027-02-02T05:00:00Z", "2027-02-03T17:00:00Z", "2027-03-01T17:00:00Z"])("gives its reply on %s", async now => {
    const dates = ["2027-01-10", "2027-01-31", "2027-02-01"], tables = seeded(dates, { start: "2027-01-08", end: "2027-02-01" }), range = { start: "2027-01-05", end: "2027-02-01" };
    for (const view of ["overview", "games", "totals"]) {
      clean(await call({ view, ...range }, { now, tables }));
      expect((await call({ view, class: "goalie", ...range }, { now, tables })).status).toBe(403);
    }
    clean(await call({ view: "drift", player: String(ID), game: "7777", date: "2026-12-16" }, { now, tables }));
  });
  it("ships skaters only with the one notice", async () => {
    expect(GOALIE_STUDY_HOLD_ACTIVE).toBe(true);
    expect((await call({ view: "overview" })).body.goalies).toEqual({ held: true, notice: NOTICE });
    for (const query of [{ view: "overview" }, { view: "games" }, { view: "totals" }]) {
      const reply = JSON.stringify((await call(query)).body);
      expect([reply.includes(NOTICE), /study/i.test(reply)]).toEqual([true, false]);
    }
    const refused = await call({ view: "games", class: "goalie" });
    expect([refused.status, JSON.stringify(refused.body).includes(UNAVAILABLE), /Skater metrics remain|study/i.test(JSON.stringify(refused.body))]).toEqual([403, true, false]);
    const open = await call({ view: "games", class: "goalie", q: "held marker" }, { lifted: true, tables: december });
    expect([open.status, open.body.goalies.held, open.body.total]).toEqual([200, false, 3]);
  });
});

describe("window cache", () => {
  it("shares one read per range, expires it, and never keeps a failure", async () => {
    let clock = 0, fail = true;
    const load = vi.fn(async () => { if (fail) throw new Error("down"); return {} as any; }), read = cachedWindowLoader(load, { ttlMs: 10, clock: () => clock });
    const request = { start: "2026-12-01", end: "2026-12-02", goalies: false };
    await expect(read(request)).rejects.toThrow("down");
    fail = false;
    await Promise.all([read(request), read(request)]);
    expect(load).toHaveBeenCalledTimes(2);
    clock = 10;
    await read(request);
    expect(load).toHaveBeenCalledTimes(3);
    await read({ ...request, goalies: true });
    expect(load).toHaveBeenCalledTimes(4);
  });
});
