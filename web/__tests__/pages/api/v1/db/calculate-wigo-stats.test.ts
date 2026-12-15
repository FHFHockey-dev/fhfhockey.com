import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getCurrentSeasonMock, fromMock } = vi.hoisted(() => ({
  getCurrentSeasonMock: vi.fn(),
  fromMock: vi.fn()
}));

vi.mock("lib/supabase/server", () => ({ default: { from: fromMock } }));

vi.mock("../../../../../lib/cron/withCronJobAudit", () => ({
  withCronJobAudit: (handler: unknown) => handler
}));

vi.mock("../../../../../lib/cron/nhlOffSeason", () => ({
  withNhlOffSeasonSkip: (handler: unknown) => handler
}));

vi.mock("../../../../../lib/NHL/server", () => ({
  getCurrentSeason: getCurrentSeasonMock
}));

import handler from "../../../../../pages/api/v1/db/calculate-wigo-stats";

function createMockRes() {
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
    }
  } as any;
}

function recentGame(date: string, season = 20262027, serial = 1) {
  return {
    game_id: Math.floor(season / 10000) * 1000000 + 20000 + serial,
    season_id: season, season, date, date_scraped: date, games_played: 1, gp: 1,
    goals: 1, assists: 1, points: 2, total_primary_assists: 1, shots: 4,
    pp_goals: 0, pp_assists: 0, pp_points: 0, pp_toi: 120, pp_toi_pct_per_game: 0.5,
    hits: 2, blocked_shots: 1, penalty_minutes: 0,
    toi: 1200, ixg: 0.8, icf: 10, hdcf: 2, iscfs: 4,
    gf: 3, sf: 12, off_zone_starts: 2, def_zone_starts: 2
  };
}

function installRecentFrameMock(
  nhl: Record<string, any>[],
  individual: Record<string, any>[],
  onIce = individual,
  failedTable?: string,
  players = [{ id: 8476453, position: "R" }]
) {
  const writes: Record<string, any[]> = {};
  const traces: Array<{ table: string; calls: any[][] }> = [];
  const tables: Record<string, any[]> = {
    // The writer lists skaters from current-season totals rows.
    wgo_skater_stats_totals: players.map(({ id }) => ({ player_id: id, season: "20262027" })),
    wgo_skater_stats: nhl,
    nst_gamelog_as_counts: individual,
    nst_gamelog_as_counts_oi: onIce
  };
  fromMock.mockImplementation((table: string) => {
    const calls: any[][] = [];
    traces.push({ table, calls });
    const filters: Array<(row: any) => boolean> = [];
    const orders: Array<[string, boolean]> = [];
    let columns = "*";
    let limit = Infinity;
    let from = 0;
    let to = Infinity;
    const query: any = {
      select(value: string) { columns = value; calls.push(["select", value]); return query; },
      eq(key: string, value: any) { filters.push(row => row[key] === value); calls.push(["eq", key, value]); return query; },
      neq(key: string, value: any) { filters.push(row => row[key] !== value); return query; },
      in(key: string, values: any[]) { filters.push(row => values.includes(row[key])); calls.push(["in", key, values]); return query; },
      order(key: string, options: { ascending: boolean }) { orders.push([key, options.ascending]); return query; },
      limit(value: number) { limit = value; calls.push(["limit", value]); return query; },
      range(start: number, end: number) { from = start; to = end; return query; },
      upsert(data: any[]) { writes[table] = data; return Promise.resolve({ error: null }); },
      then(resolve: (value: unknown) => unknown) {
        let rows = (tables[table] ?? []).map(row => ({ player_id: 8476453, ...row }))
          .filter(row => filters.every(filter => filter(row)));
        rows.sort((a, b) => {
          for (const [key, ascending] of orders) {
            const result = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
            if (result) return ascending ? result : -result;
          }
          return 0;
        });
        rows = rows.slice(from, Math.min(to + 1, from + limit));
        if (columns !== "*") rows = rows.map(row => Object.fromEntries(columns.split(",").map(key => key.trim()).map(key => [key, row[key]])));
        return Promise.resolve({ data: table === failedTable ? null : rows,
          error: table === failedTable ? { message: "synthetic source failure" } : null, count: rows.length }).then(resolve);
      }
    };
    return query;
  });
  return { writes, traces };
}

async function runRecentFixture() {
  const res = createMockRes();
  await handler({ method: "GET", query: {}, headers: { host: "localhost", authorization: "Bearer unit-test-cron-secret" } } as any, res);
  return res;
}

describe("/api/v1/db/calculate-wigo-stats route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", "unit-test-cron-secret");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("returns a structured dependency error instead of leaking html", async () => {
    getCurrentSeasonMock.mockRejectedValue(
      new Error(
        "<!DOCTYPE html><html><body>Error code 522 from supabase.co</body></html>"
      )
    );

    const req: any = {
      method: "GET",
      query: {},
      headers: { host: "localhost", authorization: "Bearer unit-test-cron-secret" }
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain(
      "Upstream dependency returned an HTML error page"
    );
    expect(res.body.dependencyError).toMatchObject({
      kind: "dependency_error",
      classification: "html_upstream_response",
      source: "supabase_or_proxy",
      htmlLike: true
    });
  });

  it.each(["complete", "absent", "partial", "nonfinite", "zero", "missing PP", "wrong season", "missing season", "missing NHL season", "wrong date", "cross-season", "missing goals", "nonfinite goals", "missing points", "missing shots", "missing primary assists", "missing PP points", "missing PP percentage", "zero counts"])("writes recent rates with %s source coverage for every timeframe", async (coverage) => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20252026, lastSeasonId: 20242025 });
    const seasonal = [20252026, 20242025, 20232024].map(season => ({
      season, strength: "all", gp: 5, games_played: 5,
      goals: 5, assists: 5, points: 10, total_primary_assists: 3,
      shots: 20, pp_goals: 1, pp_assists: 1, pp_points: 2,
      pp_toi: 600, pp_toi_pct_per_game: 0.5,
      toi: 100, ixg: 4, icf: 50, ihdcf: 10, iscfs: 20,
      gf: 12, sf: 60, off_zone_starts: 10, def_zone_starts: 10
    }));
    const games = Array.from({ length: 5 }, (_, index) => ({
      game_id: (coverage === "cross-season" && index > 0 ? 2024 : 2025) * 1000000 + 20001 + index,
      games_played: 1,
      date: `${coverage === "cross-season" && index > 0 ? "2025" : "2026"}-04-${15 - index}`,
      date_scraped: `${coverage === "cross-season" && index > 0 ? "2025" : "2026"}-04-${15 - index}`,
      season_id: index === 0 && coverage === "missing NHL season" ? null : coverage === "cross-season" && index > 0 ? 20242025 : 20252026,
      season: coverage === "cross-season" && index > 0 ? 20242025 : 20252026,
      goals: 1, assists: 1, points: 2, total_primary_assists: 1,
      shots: 4, pp_goals: index === 0 ? 1 : 0, pp_assists: index === 1 ? 1 : 0,
      pp_points: index < 2 ? 1 : 0, pp_toi: 120, pp_toi_pct_per_game: 0.5,
      hits: 2, blocked_shots: 1, penalty_minutes: 0,
      toi: 1200, ixg: 0.8, icf: 10, hdcf: 2, iscfs: 4,
      gf: 3, sf: 12, off_zone_starts: 2, def_zone_starts: 2
    }));
    const written: Record<string, any[]> = {};
    const missingField = ({ "missing PP": "pp_toi", "missing goals": "goals", "nonfinite goals": "goals",
      "missing points": "points", "missing shots": "shots", "missing primary assists": "total_primary_assists",
      "missing PP points": "pp_points", "missing PP percentage": "pp_toi_pct_per_game" } as Record<string, string>)[coverage];
    const nhlGames = games.map((game, index) => ({ ...game,
      ...(coverage === "zero counts" ? { goals: 0, assists: 0, points: 0, total_primary_assists: 0, shots: 0,
        pp_goals: 0, pp_assists: 0, pp_points: 0, hits: 0, blocked_shots: 0, penalty_minutes: 0 } : {}),
      ...(index === 0 && missingField ? { [missingField]: coverage === "nonfinite goals" ? NaN : null } : {}),
    }));
    fromMock.mockImplementation((table: string) => {
      const nstGames = games.map((game, index) => ({ ...game,
        season: index === 0 && coverage === "wrong season" ? 20242025 : index === 0 && coverage === "missing season" ? null : game.season,
        date_scraped: index === 0 && coverage === "wrong date" ? "2026-04-16" : game.date_scraped,
      }));
      const rows = table === "wgo_skater_stats_totals" ? seasonal.map(row => ({ ...row, player_id: 1, season: String(row.season) }))
        : table.startsWith("nst_seasonal") ? seasonal
        : table === "nst_gamelog_as_counts" ? coverage === "absent" ? []
          : nstGames.map((game, index) => ({ ...game, toi: coverage === "zero" ? 0 : index === 0 && coverage === "partial" ? null : index === 0 && coverage === "nonfinite" ? NaN : game.toi }))
        : table === "nst_gamelog_as_counts_oi" ? nstGames
        : table === "wgo_skater_stats" ? nhlGames
        : games;
      const builder: any = {};
      for (const method of ["select", "eq", "neq", "in", "order", "range", "limit"]) {
        builder[method] = () => builder;
      }
      builder.upsert = (data: any[]) => {
        written[table] = data;
        return Promise.resolve({ error: null });
      };
      builder.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve);
      return builder;
    });
    const res = createMockRes();
    await handler({ method: "GET", query: {}, headers: { host: "localhost", authorization: "Bearer unit-test-cron-secret" } } as any, res);
    if (coverage === "missing NHL season") {
      expect(res.statusCode).toBe(207);
      expect(res.body).toMatchObject({ success: false, rejectedPlayerIds: [1] });
      expect(written).toEqual({});
      return;
    }
    expect(res.statusCode).toBe(200);
    const recent = written.wigo_recent[0];
    for (const interval of [5, 10, 20]) {
      const complete = !["absent", "partial", "nonfinite", "zero", "wrong season", "missing season", "missing NHL season", "wrong date"].includes(coverage);
      const missingGoals = ["missing goals", "nonfinite goals"].includes(coverage);
      const zeroCounts = coverage === "zero counts";
      expect(recent[`l${interval}_atoi`]).toBe(complete ? 20 : coverage === "zero" ? 0 : null);
      expect(recent[`l${interval}_pptoi`]).toBe(coverage === "missing PP" ? null : 120);
      expect(recent[`l${interval}_g_per_60`]).toBe(complete && !missingGoals ? zeroCounts ? 0 : 3 : null);
      expect(recent[`l${interval}_pts_per_60`]).toBe(complete && coverage !== "missing points" ? zeroCounts ? 0 : 6 : null);
      expect(recent[`l${interval}_ppp_per_60`]).toBe(["missing PP", "missing PP points"].includes(coverage) ? null : zeroCounts ? 0 : 12);
      const unmatched = ["absent", "wrong season", "missing season", "missing NHL season", "wrong date"].includes(coverage);
      expect(recent[`l${interval}_ixg`]).toBe(unmatched ? null : 4);
      if (unmatched && coverage !== "absent") expect(recent[`l${interval}_ipp`]).toBeNull();
      expect(recent[`l${interval}_g`]).toBe(missingGoals ? null : zeroCounts ? 0 : 5);
      if (missingGoals || ["missing points", "missing primary assists"].includes(coverage)) expect(recent[`l${interval}_pts1_pct`]).toBeNull();
      if (missingGoals || coverage === "missing primary assists") expect(recent[`l${interval}_pts1_per_60`]).toBeNull();
      if (coverage === "missing points") expect(recent[`l${interval}_ipp`]).toBeNull();
      if (coverage === "missing shots") {
        expect(recent[`l${interval}_sog`]).toBeNull();
        expect(recent[`l${interval}_sog_per_60`]).toBeNull();
        expect(recent[`l${interval}_s_pct`]).toBeNull();
      }
      if (coverage === "missing PP percentage") expect(recent[`l${interval}_pp_pct`]).toBeNull();
    }
    for (const period of ["std", "ly", "ya3", "ca"]) {
      expect(written.wigo_career[0][`${period}_pptoi`]).toBe(120);
    }
  });

  it.each([false, true])("uses the NHL frame despite intervening NST postseason rows (missing October 5: %s)", async (missingGame) => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const currentDates = ["23", "20", "17", "15", "13", "10", "08", "05", "03", "01"];
    const nhl = [
      ...currentDates.map((day, index) => recentGame(`2026-10-${day}`, 20262027, index + 1)),
      ...["15", "13", "11", "09", "07", "06", "04", "02"].map((day, index) => recentGame(`2026-04-${day}`, 20252026, index + 1)),
      recentGame("2026-03-31", 20252026, 9), recentGame("2026-03-26", 20252026, 10)
    ];
    const postseason = ["2026-05-03", "2026-05-01", "2026-04-29", "2026-04-26", "2026-04-24", "2026-04-21", "2026-04-19"]
      .map((date, index) => ({ ...recentGame(date, 20252026, index + 1), toi: 999999 }));
    const nst = [...nhl.filter(game => !missingGame || game.date !== "2026-10-05"), ...postseason];
    const { writes, traces } = installRecentFrameMock(nhl, nst);
    const res = await runRecentFixture();
    expect(res.statusCode).toBe(200);
    const recent = writes.wigo_recent[0];
    expect(recent.l5_gp).toBe(5);
    expect(recent.l5_atoi).toBe(20);
    expect(recent.l5_sog_per_60).toBe(12);
    expect(recent.l10_sog).toBe(40);
    expect(recent.l20_gp).toBe(20);
    expect(recent.l20_sog).toBe(80);
    for (const n of [10, 20]) {
      expect(recent[`l${n}_atoi`]).toBe(missingGame ? null : 20);
      expect(recent[`l${n}_sog_per_60`]).toBe(missingGame ? null : 12);
      if (missingGame) expect(recent[`l${n}_ixg_per_60`]).toBeNull();
      else expect(recent[`l${n}_ixg_per_60`]).toBeCloseTo(2.4);
    }
    for (const table of ["nst_gamelog_as_counts", "nst_gamelog_as_counts_oi"]) {
      const trace = traces.find(trace => trace.table === table)!;
      expect(trace.calls).toContainEqual(["in", "season", [20262027, 20252026]]);
      expect(trace.calls).toContainEqual(["in", "date_scraped", nhl.map(game => game.date)]);
      expect(trace.calls.some(call => call[0] === "limit")).toBe(false);
    }
  });

  it.each(["wgo_skater_stats_totals", "nst_seasonal_individual_counts", "nst_seasonal_on_ice_counts", "wgo_skater_stats", "nst_gamelog_as_counts", "nst_gamelog_as_counts_oi"])("does not publish aggregates after a %s read failure", async (failedTable) => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const game = recentGame("2026-10-23");
    const { writes } = installRecentFrameMock([game], [game], [game], failedTable);
    const res = await runRecentFixture();
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain(failedTable);
    expect(writes).toEqual({});
  });

  it("excludes nonappearances without dropping valid zero-count games", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const game = { ...recentGame("2026-10-23"), goals: 0, points: 0, shots: 0 };
    const scratch = { ...recentGame("2026-10-24", 20262027, 2), games_played: 0 };
    const { writes } = installRecentFrameMock([scratch, game], [game]);
    expect((await runRecentFixture()).statusCode).toBe(200);
    expect(writes.wigo_recent[0]).toMatchObject({ l5_gp: 1, l5_sog: 0, l5_sog_per_60: 0, l5_atoi: 20 });
  });

  it.each([
    ["duplicate", "duplicate_game_id"], ["missing identity", "missing_identity"],
    ["wrong season", "game_id_season_mismatch"], ["playoff identity", "not_regular_season_game"]
  ])("rejects an invalid NHL appearance frame (%s) and names the rule", async (problem, rule) => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const game = recentGame("2026-10-23");
    const bad = problem === "missing identity" ? { ...game, game_id: null }
      : problem === "wrong season" ? { ...game, season_id: 20252026 }
      : problem === "playoff identity" ? { ...game, game_id: 2026030001 }
      : { ...game, date: "2026-10-22" };
    const { writes } = installRecentFrameMock(problem === "duplicate" ? [game, bad] : [bad], [game]);
    const res = await runRecentFixture();
    expect(res.statusCode).toBe(207);
    expect(res.body).toMatchObject({ success: false, rejectedPlayerIds: [8476453] });
    expect(res.body.error).toBe(
      `Invalid or duplicate regular-season NHL appearance for 1 player(s); processed 0 of 1: 8476453 ${rule} on ${bad.date} (game ${bad.game_id ?? "null"}).`
    );
    expect(res.body.rejectedByRule).toEqual({ [rule]: 1 });
    expect(res.body.rejections).toEqual([expect.objectContaining({ playerId: 8476453, rule })]);
    expect(writes).toEqual({});
  });

  it.each(["wigo_career", "wigo_recent"])("fails the run instead of reporting success when the %s upsert is rejected", async (failedWrite) => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const game = recentGame("2026-10-23");
    const { writes } = installRecentFrameMock([game], [game]);
    const base = fromMock.getMockImplementation()!;
    fromMock.mockImplementation((table: string) => {
      const query = base(table);
      if (table === failedWrite) query.upsert = () => Promise.resolve({ error: { message: "synthetic write failure" } });
      return query;
    });
    const res = await runRecentFixture();
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ success: false, writeErrors: [`${failedWrite}: synthetic write failure`] });
    expect(res.body.error).toContain(`${failedWrite}: synthetic write failure`);
    expect(Object.keys(writes)).toEqual([failedWrite === "wigo_career" ? "wigo_recent" : "wigo_career"]);
  });

  it("withholds only the rejected player's rows and still writes every valid player", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const valid = { ...recentGame("2026-10-23"), player_id: 8478402 };
    const bad = { ...recentGame("2026-10-23"), game_id: null };
    const { writes } = installRecentFrameMock([bad, valid], [bad, valid], undefined, undefined,
      [{ id: 8476453, position: "R" }, { id: 8478402, position: "C" }]);
    const res = await runRecentFixture();
    expect(res.statusCode).toBe(207);
    expect(res.body).toMatchObject({ success: false, rejectedPlayerIds: [8476453] });
    expect(writes.wigo_recent.map(row => row.player_id)).toEqual([8478402]);
    expect(writes.wigo_career.map(row => row.player_id)).toEqual([8478402]);
  });

  it("fails the run when an in-loop 200-player batch upsert is rejected, while later batches still write", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const ids = Array.from({ length: 250 }, (_, index) => 8470001 + index);
    const written: number[] = [];
    let recentUpserts = 0;
    fromMock.mockImplementation((table: string) => {
      let playerId: number | null = null;
      const query: any = {
        select: () => query, neq: () => query, in: () => query, limit: () => query, order: () => query, range: () => query,
        eq: (key: string, value: any) => { if (key === "player_id") playerId = value; return query; },
        upsert: (rows: any[]) => {
          if (table !== "wigo_recent") return Promise.resolve({ error: null });
          if (recentUpserts++ === 0) return Promise.resolve({ error: { message: "synthetic batch failure" } });
          written.push(...rows.map(row => row.player_id));
          return Promise.resolve({ error: null });
        },
        then: (resolve: (value: unknown) => unknown) => {
          const data = table === "wgo_skater_stats_totals" && playerId == null ? ids.map(id => ({ player_id: id }))
            : table === "wgo_skater_stats" ? [{ ...recentGame("2026-10-23"), player_id: playerId }] : [];
          return Promise.resolve({ data, error: null, count: data.length }).then(resolve);
        },
      };
      return query;
    });
    const res = await runRecentFixture();
    expect(res.statusCode).toBe(500);
    expect(res.body.writeErrors).toEqual(["wigo_recent: synthetic batch failure"]);
    expect(recentUpserts).toBe(2);
    expect(written).toEqual(ids.slice(200));
  });

  it("pages the player list in a stable order so no skater is skipped across pages", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const ids = Array.from({ length: 1500 }, (_, index) => 8470001 + index);
    const written = new Set<number>();
    let unorderedPlayerReads = 0;
    fromMock.mockImplementation((table: string) => {
      let ordered = false, from = 0, to = Infinity, playerId: number | null = null;
      const query: any = {
        select: () => query, neq: () => query, in: () => query, limit: () => query,
        eq: (key: string, value: any) => { if (key === "player_id") playerId = value; return query; },
        order: () => { ordered = true; return query; },
        range: (start: number, end: number) => { from = start; to = end; return query; },
        upsert: (rows: any[]) => { if (table === "wigo_recent") rows.forEach(row => written.add(row.player_id)); return Promise.resolve({ error: null }); },
        then: (resolve: (value: unknown) => unknown) => {
          if (table === "wgo_skater_stats") {
            return Promise.resolve({ data: [{ ...recentGame("2026-10-23"), player_id: playerId }], error: null }).then(resolve);
          }
          if (table !== "wgo_skater_stats_totals" || playerId != null) return Promise.resolve({ data: [], error: null }).then(resolve);
          // Without ORDER BY, Postgres may return each page query in a different order.
          const scan = ordered ? ids : unorderedPlayerReads++ % 2 ? [...ids].reverse() : ids;
          const data = scan.slice(from, to + 1).map(id => ({ player_id: id }));
          return Promise.resolve({ data, error: null, count: ids.length }).then(resolve);
        },
      };
      return query;
    });
    const res = await runRecentFixture();
    expect(res.statusCode).toBe(200);
    expect(res.body.message).toBe("Successfully processed 1500 of 1500 players.");
    expect([...written].sort()).toEqual(ids);
  });

  it("uses only the highest-GP seasonal row for a traded player, on both NST reads", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const game = recentGame("2026-10-23");
    installRecentFrameMock([game], [game]);
    const base = fromMock.getMockImplementation()!;
    // Mercer's shape: a stale N.J row beside the cumulative N.J, WPG row.
    const seasonal: Record<string, any[]> = {
      nst_seasonal_individual_counts: [
        { season: 20262027, strength: "all", gp: 10, toi: 151.0, ixg: 2.17, icf: 35, ihdcf: 5, iscfs: 12 },
        { season: 20262027, strength: "all", gp: 14, toi: 215.27, ixg: 2.89, icf: 45, ihdcf: 7, iscfs: 16 }
      ],
      nst_seasonal_on_ice_counts: [
        { season: 20262027, strength: "all", gp: 10, toi: 151.0, gf: 7, sf: 77, off_zone_starts: 20, def_zone_starts: 30 },
        { season: 20262027, strength: "all", gp: 14, toi: 215.27, gf: 9, sf: 101, off_zone_starts: 25, def_zone_starts: 35 }
      ]
    };
    const written: Record<string, any[]> = {};
    fromMock.mockImplementation((table: string) => {
      const query = base(table);
      if (seasonal[table]) query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: seasonal[table], error: null }).then(resolve);
      query.upsert = (rows: any[]) => { written[table] = rows; return Promise.resolve({ error: null }); };
      return query;
    });
    expect((await runRecentFixture()).statusCode).toBe(200);
    const career = written.wigo_career[0];
    expect(career.std_gp).toBe(14);
    expect(career.std_atoi).toBeCloseTo(215.27 / 14);
    expect(career.std_icf).toBe(45);
    expect(career.std_ixg).toBeCloseTo(2.89);
    expect(career.std_oi_sh_pct).toBeCloseTo(9 / 101);
    expect(career.std_ozs_pct).toBeCloseTo(25 / 60);
  });

  it("uses WGO ice time for ATOI and WGO-count rates, and stores null when NST is absent", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const game = recentGame("2026-10-23");
    installRecentFrameMock([game], [game]);
    const base = fromMock.getMockImplementation()!;
    const wgoSeason = (season: string, gp: number, toiPerGame: number | null) => ({
      player_id: 8476453, season, games_played: gp, toi_per_game: toiPerGame,
      goals: 1, assists: 1, points: 2, total_primary_assists: 1, shots: 3,
      pp_goals: 0, pp_assists: 0, pp_points: 0, pp_toi: 60 * gp, pp_toi_pct_per_game: 0.2,
      hits: 1, blocked_shots: 1, penalty_minutes: 0
    });
    const sources: Record<string, any[]> = {
      // Bystedt's shape this season: 2 GP at 12:51, no NST seasonal row.
      // Two past seasons: one with WGO ice time and NST, one with NST only.
      wgo_skater_stats_totals: [
        wgoSeason("20262027", 2, 771), wgoSeason("20252026", 10, 600), wgoSeason("20242025", 10, null)
      ],
      nst_seasonal_individual_counts: [
        { season: 20242025, strength: "all", gp: 10, toi: 100, ixg: 4, icf: 40, ihdcf: 5, iscfs: 10 }
      ],
      nst_seasonal_on_ice_counts: []
    };
    const written: Record<string, any[]> = {};
    fromMock.mockImplementation((table: string) => {
      const query = base(table);
      const eqPlayer = query.eq;
      let perPlayer = false;
      query.eq = (key: string, value: any) => { if (key === "player_id") perPlayer = true; return eqPlayer(key, value); };
      const listThen = query.then;
      if (sources[table]) query.then = (resolve: (value: unknown) => unknown) => perPlayer
        ? Promise.resolve({ data: sources[table], error: null }).then(resolve)
        : listThen(resolve);
      query.upsert = (rows: any[]) => { written[table] = rows; return Promise.resolve({ error: null }); };
      return query;
    });
    expect((await runRecentFixture()).statusCode).toBe(200);
    const career = written.wigo_career[0];
    expect(career.std_atoi).toBeCloseTo(12.85);
    expect(career.std_pts_per_60).toBeCloseTo(2 / (25.7 / 60));
    for (const metric of ["ixg", "icf", "ixg_per_60", "icf_per_60", "ihdcf_per_60", "iscf_per_60", "ipp", "oi_sh_pct", "ozs_pct"]) {
      expect(career[`std_${metric}`]).toBeNull();
    }
    expect(career.ly_atoi).toBe(10);
    expect(career.ly_ixg).toBeNull();
    // CA: 100 WGO minutes plus 100 NST minutes over 20 games; ixG averages
    // only the season that has NST, rather than counting the other as 0.
    expect(career.ca_atoi).toBe(10);
    expect(career.ca_ixg).toBe(4);
    expect(career.ca_ixg_per_60).toBeCloseTo(2.4);
    expect(career.ca_pts_per_60).toBeCloseTo(4 / (200 / 60));
  });

  it("stores an unknown seasonal count as null, never 0, in STD, LY, 3YA and CA (A1)", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const game = recentGame("2026-10-23");
    installRecentFrameMock([game], [game]);
    const base = fromMock.getMockImplementation()!;
    const wgoSeason = (season: string, goals: number | null, points: number | null) => ({
      player_id: 8476453, season, games_played: 20, toi_per_game: 900,
      goals, assists: 5, points, total_primary_assists: 3, shots: 40,
      pp_goals: 0, pp_assists: 0, pp_points: 0, pp_toi: 1200, pp_toi_pct_per_game: 0.2,
      hits: 10, blocked_shots: 5, penalty_minutes: 4
    });
    const sources: Record<string, any[]> = {
      // This season: WGO goals and points unknown; NST ixG unknown over 250 NST minutes.
      wgo_skater_stats_totals: [wgoSeason("20262027", null, null), wgoSeason("20252026", 6, 11)],
      nst_seasonal_individual_counts: [
        { season: 20262027, strength: "all", gp: 20, toi: 250, ixg: null, icf: 60, ihdcf: 8, iscfs: 20 },
        { season: 20252026, strength: "all", gp: 20, toi: 300, ixg: 3, icf: 70, ihdcf: 9, iscfs: 22 }
      ],
      nst_seasonal_on_ice_counts: []
    };
    const written: Record<string, any[]> = {};
    fromMock.mockImplementation((table: string) => {
      const query = base(table);
      let perPlayer = false;
      const eq = query.eq;
      query.eq = (key: string, value: any) => { if (key === "player_id") perPlayer = true; return eq(key, value); };
      const listThen = query.then;
      if (sources[table]) query.then = (resolve: (value: unknown) => unknown) => perPlayer
        ? Promise.resolve({ data: sources[table], error: null }).then(resolve)
        : listThen(resolve);
      query.upsert = (rows: any[]) => { written[table] = rows; return Promise.resolve({ error: null }); };
      return query;
    });
    expect((await runRecentFixture()).statusCode).toBe(200);
    const career = written.wigo_career[0];
    // Unknown inputs stay unknown in every period that includes the season.
    for (const metric of ["g", "pts", "g_per_60", "pts_per_60", "pts1_per_60", "pts1_pct", "s_pct", "ixg", "ixg_per_60"]) {
      expect(career[`std_${metric}`]).toBeNull();
    }
    expect(career.ca_ixg).toBe(3); // CA excludes the current season
    // Known metrics in the same season are unaffected (metric-level support).
    expect(career.std_icf).toBe(60);
    expect(career.std_icf_per_60).toBeCloseTo(60 / (250 / 60));
    expect(career.std_a).toBe(5);
    expect(career.std_sog).toBe(40);
    // Last season is fully known.
    expect(career.ly_g).toBe(6);
    expect(career.ly_ixg).toBe(3);
    expect(career.ly_ixg_per_60).toBeCloseTo(3 / (300 / 60));
  });

  it("pools recent PP% by PP time, and leaves it unknown when a game's team PP time is unknown (D11)", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    // Team PP seconds: 120 / 0.5 = 240 and 30 / 0.1 = 300. Pooled 150 / 540; the old mean was 0.30.
    const a = { ...recentGame("2026-10-23", 20262027, 1), pp_toi: 120, pp_toi_pct_per_game: 0.5 };
    const b = { ...recentGame("2026-10-25", 20262027, 2), pp_toi: 30, pp_toi_pct_per_game: 0.1 };
    const { writes } = installRecentFrameMock([a, b], [a, b]);
    expect((await runRecentFixture()).statusCode).toBe(200);
    expect(writes.wigo_recent[0].l5_pp_pct).toBeCloseTo(150 / 540, 10);

    // No PP time and a 0 share: the team's PP time that night is unknown.
    const c = { ...recentGame("2026-10-27", 20262027, 3), pp_toi: 0, pp_toi_pct_per_game: 0 };
    const second = installRecentFrameMock([a, b, c], [a, b, c]);
    expect((await runRecentFixture()).statusCode).toBe(200);
    expect(second.writes.wigo_recent[0].l5_pp_pct).toBeNull();
  });

  it("takes season GP from WGO, not the larger source count, and withholds IPP over mismatched games (D11)", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const game = recentGame("2026-10-23");
    installRecentFrameMock([game], [game]);
    const base = fromMock.getMockImplementation()!;
    const wgoSeason = (season: string, gp: number) => ({
      player_id: 8476453, season, games_played: gp, toi_per_game: 900,
      goals: 20, assists: 30, points: 50, total_primary_assists: 20, shots: 200,
      pp_goals: 5, pp_assists: 5, pp_points: 10, pp_toi: 6000, pp_toi_pct_per_game: 0.4,
      hits: 40, blocked_shots: 20, penalty_minutes: 10
    });
    const sources: Record<string, any[]> = {
      wgo_skater_stats_totals: [wgoSeason("20262027", 67), wgoSeason("20252026", 80)],
      nst_seasonal_individual_counts: [
        // This season NST counted 99 games (playoffs included); WGO says 67.
        { season: 20262027, strength: "all", gp: 99, toi: 1200, ixg: 15, icf: 300, ihdcf: 40, iscfs: 90 },
        { season: 20252026, strength: "all", gp: 80, toi: 1400, ixg: 16, icf: 320, ihdcf: 42, iscfs: 95 }
      ],
      nst_seasonal_on_ice_counts: [
        { season: 20262027, strength: "all", gp: 66, toi: 1200, gf: 70, sf: 700, off_zone_starts: 300, def_zone_starts: 200 },
        { season: 20252026, strength: "all", gp: 80, toi: 1400, gf: 80, sf: 800, off_zone_starts: 320, def_zone_starts: 220 }
      ]
    };
    const written: Record<string, any[]> = {};
    fromMock.mockImplementation((table: string) => {
      const query = base(table);
      let perPlayer = false;
      const eq = query.eq;
      query.eq = (key: string, value: any) => { if (key === "player_id") perPlayer = true; return eq(key, value); };
      const listThen = query.then;
      if (sources[table]) query.then = (resolve: (value: unknown) => unknown) => perPlayer
        ? Promise.resolve({ data: sources[table], error: null }).then(resolve)
        : listThen(resolve);
      query.upsert = (rows: any[]) => { written[table] = rows; return Promise.resolve({ error: null }); };
      return query;
    });
    expect((await runRecentFixture()).statusCode).toBe(200);
    const career = written.wigo_career[0];
    expect(career.std_gp).toBe(67); // before the fix: 99
    expect(career.std_ipp).toBeNull(); // 67 WGO games of points over 66 NST on-ice games
    expect(career.ly_gp).toBe(80);
    expect(career.ly_ipp).toBeCloseTo(50 / 80, 10); // matched games
  });

  it("GP-weights PP% across seasons in 3YA and CA", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const game = recentGame("2026-10-23");
    installRecentFrameMock([game], [game]);
    const base = fromMock.getMockImplementation()!;
    // A full season on the first unit beside a 6-game call-up with no PP time.
    const totals = [
      { season: "20262027", games_played: 10, pp_toi_pct_per_game: 0.5 },
      { season: "20252026", games_played: 70, pp_toi_pct_per_game: 0.6 },
      { season: "20242025", games_played: 6, pp_toi_pct_per_game: 0 }
    ].map(row => ({ player_id: 8476453, ...row }));
    const written: Record<string, any[]> = {};
    fromMock.mockImplementation((table: string) => {
      const query = base(table);
      let perPlayer = false;
      const eq = query.eq;
      query.eq = (key: string, value: any) => { if (key === "player_id") perPlayer = true; return eq(key, value); };
      const listThen = query.then;
      if (table === "wgo_skater_stats_totals") query.then = (resolve: (value: unknown) => unknown) =>
        perPlayer ? Promise.resolve({ data: totals, error: null }).then(resolve) : listThen(resolve);
      query.upsert = (rows: any[]) => { written[table] = rows; return Promise.resolve({ error: null }); };
      return query;
    });
    expect((await runRecentFixture()).statusCode).toBe(200);
    const career = written.wigo_career[0];
    expect(career.std_pp_pct).toBe(0.5);
    expect(career.ya3_pp_pct).toBeCloseTo((0.6 * 70) / 76);
    expect(career.ca_pp_pct).toBeCloseTo((0.6 * 70) / 76);
  });

  it("keeps L-window ATOI and WGO-count rates when NST has not loaded the latest game", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    // McDavid's 10-31 shape: 6,966 s over five games, 2 G, 11 PTS; NST lacks 10-31.
    const toi = [1500, 1380, 1366, 1360, 1360];
    const goals = [1, 0, 1, 0, 0];
    const points = [3, 2, 3, 1, 2];
    const nhl = ["31", "29", "27", "25", "23"].map((day, index) => ({
      ...recentGame(`2026-10-${day}`, 20262027, index + 1),
      toi_per_game: toi[index], toi: toi[index], goals: goals[index], points: points[index]
    }));
    const { writes } = installRecentFrameMock(nhl, nhl.slice(1));
    expect((await runRecentFixture()).statusCode).toBe(200);
    const recent = writes.wigo_recent[0];
    expect(recent.l5_atoi).toBeCloseTo(6966 / 5 / 60);
    expect(recent.l5_g_per_60).toBeCloseTo(2 * 3600 / 6966);
    expect(recent.l5_pts_per_60).toBeCloseTo(11 * 3600 / 6966);
    expect(recent.l5_pts_per_60).toBeCloseTo(5.685, 2);
    for (const metric of ["ixg", "ixg_per_60", "icf", "icf_per_60", "ihdcf_per_60", "iscf_per_60", "ipp", "oi_sh_pct"]) {
      expect(recent[`l5_${metric}`]).toBeNull();
    }
  });

  it("lists only skaters with a totals row this season or last, so high ids are reached", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const ids = [8478402, 8484144, 8486067];
    const nhl = ids.map(id => ({ ...recentGame("2026-10-23"), player_id: id }));
    const { writes, traces } = installRecentFrameMock(nhl, nhl, nhl, undefined, ids.map(id => ({ id, position: "C" })));
    const res = await runRecentFixture();
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, playersListed: 3, playersProcessed: 3, rowsUpserted: 6, rejectedCount: 0 });
    expect(writes.wigo_recent.map(row => row.player_id)).toEqual(ids);
    expect(traces.some(trace => trace.table === "players")).toBe(false);
    const list = traces.find(trace => trace.table === "wgo_skater_stats_totals")!;
    expect(list.calls).toContainEqual(["in", "season", ["20262027", "20252026"]]);
  });

  // WiGO lane 2026-12-04 offline reproduction: a recalled player's first appearance this season
  // makes him listed; his last-20 frame then reaches an unrepaired legacy row with no game id.
  it("withholds a newly listed recalled player whose last-20 frame reaches a legacy row with no identity", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const regular = { ...recentGame("2026-11-30"), player_id: 8476453 };
    const recallGame = { ...recentGame("2026-12-02", 20262027, 445), player_id: 8481720 };
    const legacy = [
      { ...recentGame("2023-03-04", 20222023, 990), player_id: 8481720 },
      { ...recentGame("2023-02-25", 20222023, 950), player_id: 8481720, game_id: null },
      { ...recentGame("2023-02-18", 20222023, 910), player_id: 8481720 }
    ];
    const nhl = [regular, recallGame, ...legacy];
    // Dec 2 08:50 UTC state: no 2025-26 or 2026-27 totals row yet, so the writer never lists him.
    let fixture = installRecentFrameMock([regular, ...legacy], [regular], [regular], undefined, [{ id: 8476453, position: "R" }]);
    const before = await runRecentFixture();
    expect(before.statusCode).toBe(200);
    expect(before.body).toMatchObject({ success: true, playersListed: 1, playersProcessed: 1, rejectedCount: 0 });
    // Dec 3 08:50 UTC state: the Dec 2 game wrote one valid row and a 2026-27 totals row.
    fixture = installRecentFrameMock(nhl, [regular, recallGame], [regular, recallGame], undefined,
      [{ id: 8476453, position: "R" }, { id: 8481720, position: "C" }]);
    const after = await runRecentFixture();
    expect(recallGame.game_id).toBe(2026020445);
    expect(after.statusCode).toBe(207);
    expect(after.body).toMatchObject({
      success: false, playersListed: 2, playersProcessed: 1, rowsUpserted: 2, rejectedCount: 1,
      rejectedByRule: { missing_identity: 1 }, rejectedPlayerIds: [8481720]
    });
    // The cron alert reads `error`: it names the rule, the row's date and game, and how many players were processed.
    expect(after.body.error).toBe(
      "Invalid or duplicate regular-season NHL appearance for 1 player(s); processed 1 of 2: 8481720 missing_identity on 2023-02-25 (game null)."
    );
    // The 207 names the offending legacy row, not the new game that made him listed.
    expect(after.body.rejections).toEqual([{ playerId: 8481720, rule: "missing_identity", gameId: null, date: "2023-02-25" }]);
    expect(fixture.writes.wigo_recent.map((row: any) => row.player_id)).toEqual([8476453]);
    expect(fixture.writes.wigo_career.map((row: any) => row.player_id)).toEqual([8476453]);
    // The serialized body stays far below the 4,000-character audit preview, so it is not truncated.
    expect(JSON.stringify(after.body).length).toBeLessThan(4000);
    console.log("WIGO_LANE_207_BODY " + JSON.stringify(after.body));
  });

  it("a same-date second row cannot exist, and one valid appearance per date passes every rule", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    // A same-day trade or recall still yields one NHL game per player per date; (player_id, date) is unique
    // and the writer rejects a gameDate that differs from the requested date. Valid consecutive games pass.
    const games = [1, 2, 3].map(i => ({ ...recentGame(`2026-12-0${i}`, 20262027, 440 + i), player_id: 8481720 }));
    const { writes } = installRecentFrameMock(games, games, games, undefined, [{ id: 8481720, position: "C" }]);
    const res = await runRecentFixture();
    expect(res.statusCode).toBe(200);
    expect(writes.wigo_recent.map((row: any) => row.player_id)).toEqual([8481720]);
  });

  it("stops at the run budget, flushes what it wrote and reports counts and rejects", async () => {
    getCurrentSeasonMock.mockResolvedValue({ seasonId: 20262027, lastSeasonId: 20252026 });
    const ids = [8470001, 8470002, 8470003, 8470004, 8470005, 8470006];
    const nhl = ids.map(id => ({ ...recentGame("2026-10-23"), player_id: id, ...(id === 8470002 ? { game_id: null } : {}) }));
    installRecentFrameMock(nhl, nhl, nhl, undefined, ids.map(id => ({ id, position: "C" })));
    let clock = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    const base = fromMock.getMockImplementation()!;
    const written: Record<string, number[]> = {};
    fromMock.mockImplementation((table: string) => {
      const query = base(table);
      // Each player's game-log read costs a simulated minute.
      if (table === "wgo_skater_stats") clock += 60_000;
      query.upsert = (rows: any[]) => {
        written[table] = rows.map(row => row.player_id);
        return Promise.resolve({ error: null });
      };
      return query;
    });
    const res = await runRecentFixture();
    nowSpy.mockRestore();
    expect(res.statusCode).toBe(207);
    expect(res.body).toMatchObject({
      success: false, playersListed: 6, playersProcessed: 3, rowsUpserted: 6, rejectedCount: 1,
      notReachedCount: 2, firstNotReachedPlayerId: 8470005, rejectedPlayerIds: [8470002],
      rejectedByRule: { missing_identity: 1 }
    });
    expect(res.body.error).toContain(
      "2 player(s) not reached, from id 8470005; processed 3 of 6; rejected 8470002 missing_identity on 2026-10-23 (game null)."
    );
    expect(written.wigo_recent).toEqual([8470001, 8470003, 8470004]);
    expect(written.wigo_career).toEqual([8470001, 8470003, 8470004]);
  });
});
