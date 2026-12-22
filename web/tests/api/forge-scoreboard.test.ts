import { beforeEach, describe, expect, it, vi } from "vitest";

const { tables, readMock, selectMock, flags } = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, any>[]>, readMock: vi.fn(), selectMock: vi.fn(),
  flags: { market: undefined as boolean | undefined } }));

vi.mock("lib/player-forecasts/servedForecastLedger", async importOriginal => {
  const actual = await importOriginal<any>();
  // Unset: the real constant (decision 126); set: a scenario override.
  return { ...actual, get LEDGER_MARKET_ENABLED() { return flags.market ?? actual.LEDGER_MARKET_ENABLED; } };
});

vi.mock("lib/supabase/server", () => ({
  default: {
    from: (table: string) => {
      readMock(table);
      const filters: Array<(row: any) => boolean> = [];
      const builder: any = {
        select: (columns: string) => { selectMock(columns); return builder; }, order: () => builder, range: () => builder, or: () => builder,
        eq: (column: string, value: unknown) => { filters.push(row => row[column] === value); return builder; },
        not: (column: string) => { filters.push(row => row[column] !== null); return builder; },
        lte: (column: string, value: string) => { filters.push(row => row[column] <= value); return builder; },
        gte: (column: string, value: string) => { filters.push(row => row[column] >= value); return builder; },
        abortSignal: async () => {
          const data = (tables[table] ?? []).filter(row => filters.every(filter => filter(row)));
          return { data, count: data.length, error: null };
        },
      };
      return builder;
    },
  },
}));

import handler from "pages/api/v1/forge/scoreboard";

const res = () => {
  const out: any = { statusCode: 200, body: null, headers: {} as Record<string, string>, setHeader(key: string, value: string) { this.headers[key] = value; },
    status(code: number) { this.statusCode = code; return this; }, json(payload: any) { this.body = payload; return this; } };
  return out;
};
// Numerics arrive as strings from PostgREST; one unsettled row must be excluded.
const row = (served_date: string, player_id: number, source: string, exp: number, act: number, settled = true) => ({ served_date, season_id: "20262027", player_id, game_id: player_id * 10,
  source, player_class: "skater", team_rest_days: 2, start_probability: null, dressed: true, started: null, settled_at: settled ? "2026-10-21T11:00:00Z" : null,
  exp_goals: String(exp), exp_assists: "0", exp_pp_points: "0", exp_shots: "2", exp_hits: "1", exp_blocks: "0", exp_saves: null, exp_goals_against: null,
  exp_shots_against: null, exp_win_prob: null, exp_shutout_prob: null, exp_fantasy_points: String(exp),
  act_goals: String(act), act_assists: "0", act_pp_points: "0", act_shots: "2", act_hits: "1", act_blocks: "0", act_saves: null, act_goals_against: null,
  act_shots_against: null, act_win: null, act_shutout: null, act_fantasy_points: String(act) });

describe("/api/v1/forge/scoreboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flags.market = undefined;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-22T16:00:00Z"));
    tables.forge_served_forecast_ledger = [row("2026-10-20", 1, "bridge_exact", 0.5, 1), row("2026-10-20", 1, "naive_season", 0.2, 1),
      row("2026-10-21", 2, "bridge_exact", 0.5, 0), row("2026-10-21", 3, "bridge_exact", 2, 0, false), row("2026-09-01", 4, "bridge_exact", 9, 0)];
  });

  it("scores settled rows per served date × source and pooled, cached", async () => {
    const out = res();
    await handler({ method: "GET", query: { days: "14", scope: "skater" } } as any, out);
    expect(out.statusCode).toBe(200);
    expect(out.headers["Cache-Control"]).toContain("s-maxage=300");
    expect(out.body).toMatchObject({ scope: "skater", days: 14, startDate: "2026-10-09", endDate: "2026-10-22" });
    expect(out.body.empty).toBeUndefined();
    expect(out.body).toMatchObject({ coverageStatus: "unavailable_independent_universe_not_persisted", comparison: "paired_player_game", sourceSamples: "unpaired_descriptive_only" });
    expect(out.body.data.map((day: any) => day.served_date)).toEqual(["2026-10-20", "2026-10-21"]);
    const day1 = out.body.data[0].scores;
    expect(day1.find((s: any) => s.source === "bridge_exact")).toMatchObject({ n: 1, heads: { goals: { n: 1, mae: 0.5, bias: -0.5 } }, fantasyPoints: { mae: 0.5 } });
    expect(day1.find((s: any) => s.source === "naive_season").heads.goals).toMatchObject({ mae: 0.8, bias: -0.8 });
    expect(out.body.pooled.find((s: any) => s.source === "bridge_exact")).toMatchObject({ n: 2, heads: { goals: { n: 2, mae: 0.5, bias: 0 } } });
    expect(out.body.pooled.find((s: any) => s.source === "bridge_exact")).toMatchObject({ dressed: null, coverage: null, coverageStatus: "unavailable",
      basis: "unconditional", scoringPopulation: "settled_eligible" });
    expect(out.body.pooled.find((s: any) => s.source === "naive_season")).toMatchObject({ basis: "conditional_dressed", scoringPopulation: "dressed_only" });
    expect(out.body.scoringVersion).toBe("served-ledger-scoring-v2");
    // Decision 41: the bridge's unconditional line is not compared with an if-dressed naive mean.
    const paired = out.body.pooledPaired.comparisons.find((s: any) => s.source === "bridge_exact" && s.reference === "naive_season");
    expect(paired).toMatchObject({ status: "basis_mismatch", pairing: { matched: 1, sourceOnly: 1 }, fantasyPoints: { status: "no_valid_pairs", source: { n: 0 } } });
    expect(out.body.data[0].paired.comparisons.find((s: any) => s.source === "bridge_exact" && s.reference === "naive_season").pairing.matched).toBe(1);
    expect(out.body.pooledPaired.invalidIdentityRows).toBe(0);
    expect(out.body.limitations).toMatchObject({ position: "unavailable_skater_position_not_captured", opportunityRate: "unavailable_expected_and_actual_toi_pp_toi_not_captured" });
  });

  it("reports coverage only for served dates with a stored universe, never a known 0 for earlier dates", async () => {
    // Before the universe existed (both dates here), coverage stays unavailable.
    const before = res();
    await handler({ method: "GET", query: { scope: "skater" } } as any, before);
    expect(before.body.coverageStatus).toBe("unavailable_independent_universe_not_persisted");
    expect(before.body.data[0].scores.find((s: any) => s.source === "bridge_exact")).toMatchObject({ coverageStatus: "unavailable", coverage: null });
    // 10-21 has a universe: player 2 dressed and player 5 dressed with no forecast, so bridge coverage there is 1 of 2.
    tables.forge_served_forecast_universe = [2, 5].map(player_id => ({ served_date: "2026-10-21", season_id: 20262027, player_id, game_id: player_id * 10,
      player_class: "skater", team_id: 1, dressed: true }));
    const after = res();
    await handler({ method: "GET", query: { scope: "skater" } } as any, after);
    expect(after.body.coverageStatus).toBe("universe_partial");
    expect(after.body.data[0].scores.find((s: any) => s.source === "bridge_exact").coverageStatus).toBe("unavailable");
    expect(after.body.data[1].scores.find((s: any) => s.source === "bridge_exact")).toMatchObject({ coverageStatus: "known", dressed: 2, covered: 1, coverage: 0.5 });
    expect(after.body.pooled.find((s: any) => s.source === "bridge_exact").coverageStatus).toBe("unavailable");
    delete tables.forge_served_forecast_universe;
  });

  it("keeps the shipped market source off and unread (decision 126)", async () => {
    const out = res();
    await handler({ method: "GET", query: {} } as any, out);
    expect(out.body.marketStatus).toBe("disabled_pending_market_fixes");
    expect(out.body.pooledMarket).toBeUndefined();
    expect(out.body.data[0].market).toBeUndefined();
    expect(selectMock.mock.calls[0][0]).not.toContain("market_lines");
  });

  it("scores model versus market probabilities once enabled", async () => {
    flags.market = true;
    const shots = { market_type: "player_shots_on_goal", line: 1.5, market_p_over: 0.6, implied_mean: 2.1, books: 2, two_way_books: 2, yes_only_books: 0,
      devig_method: "shin", observed_at: null, model_p_over: { naive_season: 0.7, bridge_exact: 0.7 } };
    tables.forge_served_forecast_ledger.push({ ...row("2026-10-20", 1, "market", 0, 1), exp_goals: null, exp_shots: "2.1", exp_fantasy_points: null,
      market_lines: { props: { shots }, team_win: null } });
    const out = res();
    await handler({ method: "GET", query: {} } as any, out);
    expect(selectMock.mock.calls[0][0]).toContain(",market_lines");
    expect(out.body.marketStatus).toBe("enabled");
    // The issued bridge probability is on an unconditional basis and is skipped, not relabelled (decision 41, rule 21).
    expect(out.body.pooledMarket).toMatchObject({ basisMismatch: 1 });
    expect(out.body.pooledMarket.comparisons).toEqual([{ player_class: "skater", event: "shots", model: "naive_season", n: 1,
      market: { brier: 0.16, logLoss: 0.5108 }, source: { brier: 0.09, logLoss: 0.3567 }, brierSkill: 0.4375 }]);
    const paired = out.body.pooledPaired.comparisons.find((s: any) => s.source === "naive_season" && s.reference === "market");
    expect(paired.heads.shots).toMatchObject({ source: { n: 1, bias: 0 }, reference: { n: 1, bias: 0.1 } });
  });

  it("returns 200 empty when nothing is settled", async () => {
    tables.forge_served_forecast_ledger = [];
    const out = res();
    await handler({ method: "GET", query: {} } as any, out);
    expect(out.statusCode).toBe(200);
    expect(out.body).toMatchObject({ data: [], empty: true, scope: "all", days: 14 });
    expect(out.body.pooledPaired.comparisons).toEqual([]);
  });

  it("preserves missing and malformed numeric evidence instead of converting it to zero", async () => {
    tables.forge_served_forecast_ledger = [
      { ...row("2026-10-20", 1, "bridge_exact", 0.5, 1), exp_fantasy_points: "", exp_goals: true },
      { ...row("2026-10-20", 1, "bridge_reaimed", 0.2, 1), act_hits: "invalid" },
    ];
    const out = res();
    await handler({ method: "GET", query: {} } as any, out);
    const paired = out.body.pooledPaired.comparisons.find((s: any) => s.source === "bridge_exact" && s.reference === "bridge_reaimed");
    expect(paired.fantasyPoints).toMatchObject({ source: { n: 0 }, exclusions: { missingPrediction: 1 } });
    expect(paired.heads.goals.source.n).toBe(0);
    expect(paired.heads.hits).toMatchObject({ source: { n: 0 }, exclusions: { missingOutcome: 1 } });
    // The ledger and (since the basis schema flag) the eligible universe; nothing else.
    expect(readMock.mock.calls.map(call => call[0])).toEqual(["forge_served_forecast_ledger", "forge_served_forecast_universe"]);
  });

  it("rejects bad params and non-GET without reading", async () => {
    for (const query of [{ days: "0" }, { days: "61" }, { days: "abc" }, { scope: "team" }]) {
      const out = res();
      await handler({ method: "GET", query } as any, out);
      expect(out.statusCode).toBe(400);
    }
    const post = res();
    await handler({ method: "POST", query: {} } as any, post);
    expect(post.statusCode).toBe(405);
    expect(readMock).not.toHaveBeenCalled();
  });
});
