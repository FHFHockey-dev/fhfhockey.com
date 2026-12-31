import { createHash } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyShootingGame, type ShootingGame } from "lib/rollingPlayerShootingEvidence";
import { buildSkaterWindowAggregatesFromRollingRow } from "lib/rankings/skaterWindowAggregation";

type Row = Record<string, any>;
type Strength = "all" | "ev" | "5v5" | "pp" | "pk";
const PLAYER = 8470001;
const SEASON = 20262027;
const TABLE: Record<Strength, string> = { all: "as", ev: "es", "5v5": "5v5", pp: "pp", pk: "pk" };
const NHL_TOI: Record<Strength, string> = {
  all: "toi_per_game", ev: "es_toi_per_game", "5v5": "toi_per_game_5v5", pp: "pp_toi", pk: "sh_toi_per_game",
};

// Made-up tables. Like the real API, a read returns only the columns it selects.
const db: { tables: Record<string, Row[]>; selects: Record<string, string> } = { tables: {}, selects: {} };
const client = {
  rpc: async () => ({ data: null, error: null }),
  from(table: string) {
    let columns: string[] = [];
    let from = 0;
    const tests: Array<(row: Row) => boolean> = [];
    const query: Row = {};
    for (const name of ["order", "limit", "or", "not", "neq", "is"]) query[name] = () => query;
    query.select = (fields: string) => {
      db.selects[table] = fields;
      columns = fields.split(",").map((field) => field.trim());
      return query;
    };
    query.eq = (key: string, value: unknown) => (tests.push((row) => row[key] === value), query);
    query.gte = (key: string, value: any) => (tests.push((row) => row[key] >= value), query);
    query.lte = (key: string, value: any) => (tests.push((row) => row[key] <= value), query);
    query.in = (key: string, values: unknown[]) => (tests.push((row) => values.includes(row[key])), query);
    query.range = (start: number) => ((from = start), query);
    query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve({
        data: from > 0 ? [] : (db.tables[table] ?? []).filter((row) => tests.every((test) => test(row)))
          .map((row) => Object.fromEntries(columns.map((column) => [column, row[column] ?? null]))),
        error: null,
      }).then(resolve, reject);
    return query;
  },
};

let recompute: typeof import("./fetchRollingPlayerAverages").recomputePlayerRowsForValidation;
let split: typeof import("./fetchRollingPlayerAverages").splitRollingUpsertRowForDurableStorage;
beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
  vi.resetModules();
  vi.doMock("@supabase/supabase-js", () => ({ createClient: () => client }));
  ({ recomputePlayerRowsForValidation: recompute, splitRollingUpsertRowForDurableStorage: split } = await import("./fetchRollingPlayerAverages"));
  vi.doUnmock("@supabase/supabase-js");
});
beforeEach(() => {
  db.tables = {};
  db.selects = {};
  for (const method of ["info", "warn", "debug", "error", "time", "timeEnd"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});
afterEach(() => vi.restoreAllMocks());

/** One game: the NHL row, and the NST counts and rates rows (null = no such row). */
type Game = { nhl?: Row; counts?: Row | null; rates?: Row | null; date?: string; type?: number; season?: number };
const shot = (counts: Row = {}, rates: Row = {}, more: Partial<Game> = {}): Game => ({
  counts: { toi: 900, iff: 3, ixg: 0.2, goals: 0, icf: 4, shots: 2, ...counts },
  rates: { toi_per_gp: 900, iff_per_60: 12, ixg_per_60: 0.8, icf_per_60: 16, ...rates },
  ...more,
});
const none = (counts: Row = {}, rates: Row = {}, more: Partial<Game> = {}): Game => ({
  counts: { toi: 900, iff: 0, ixg: 0, goals: 0, icf: 0, shots: 0, ...counts },
  rates: { toi_per_gp: 900, iff_per_60: 0, ixg_per_60: 0, icf_per_60: 0, ...rates },
  ...more,
});

const dateAt = (index: number) => new Date(Date.UTC(2026, 10, 13 + index)).toISOString().slice(0, 10);
function load(games: Game[], strength: Strength) {
  const add = (table: string, row: Row) => (db.tables[table] ??= []).push(row);
  games.forEach((game, index) => {
    const date = game.date ?? dateAt(index);
    const season = game.season ?? SEASON;
    const type = game.type ?? 2;
    const id = Math.floor(season / 10000) * 1_000_000 + type * 10_000 + index + 1;
    add("games", { id, date, seasonId: season, type, homeTeamId: 10, awayTeamId: 8 });
    add("wgo_skater_stats", {
      player_id: PLAYER, game_id: id, date, season_id: season, team_abbrev: "TOR", goals: 0, assists: 0, shots: 0, points: 0,
      toi_per_game: 1080, [NHL_TOI[strength]]: 905, ...game.nhl,
    });
    const key = { player_id: PLAYER, date_scraped: date, season };
    if (game.counts) add(`nst_gamelog_${TABLE[strength]}_counts`, { ...key, ...game.counts });
    if (game.rates) add(`nst_gamelog_${TABLE[strength]}_rates`, { ...key, ...game.rates });
  });
}
async function run(games: Game[], strength: Strength = "5v5"): Promise<Row[]> {
  load(games, strength);
  return (await recompute({ playerId: PLAYER, strengths: [strength], skipDiagnostics: true })).rows;
}
async function evidence(games: Game[], strength: Strength = "5v5") {
  return (await run(games, strength)).at(-1)!.window_count_support.shootingEvidence;
}
const kind = (block: Row | undefined, before = 2) =>
  block && (block.unknown ? "unknown" : block.knownZero ? "knownZero" : block.counted === before + 1 ? "counted" : "?");

describe("shooting evidence: one game", () => {
  const printed: Array<[string, Game, "counted" | "knownZero" | "unknown"]> = [
    ["a printed 0 everywhere", none(), "knownZero"],
    ["blocked attempts only", none({ icf: 2 }, { icf_per_60: 8 }), "knownZero"],
    ["iCF unknown, iFF a printed 0", none({ icf: null }, { icf_per_60: null }), "knownZero"],
    ["only the ixG rate is a dash: no attempts means no ixG", none({}, { ixg_per_60: null }), "knownZero"],
    ["no NST rows", { counts: null, rates: null }, "unknown"],
    ["no counts row", { ...none(), counts: null }, "unknown"],
    ["no rates row", { ...none(), rates: null }, "unknown"],
    ["iFF missing", none({ iff: null }), "unknown"],
    ["ixG missing", none({ ixg: null }), "unknown"],
    ["goals missing", none({ goals: null }), "unknown"],
    ["iFF a dash: count 0, rate empty", none({}, { iff_per_60: null }), "unknown"],
    ["a rate that says there were attempts", none({}, { iff_per_60: 4 }), "unknown"],
    ["a printed 0 on Nov 12, within the accepted 5v5 boundary", none({}, {}, { date: "2026-11-12" }), "knownZero"],
    ["no ice time on the counts row", none({ toi: 0 }), "unknown"],
    ["ice time missing on the counts row", none({ toi: null }), "unknown"],
    ["counts read mid-game: 4:10 against 16:20", none({ toi: 250 }, {}, { nhl: { toi_per_game_5v5: 980 } }), "unknown"],
    ["rates read mid-game, counts later", none({}, { toi_per_gp: 250 }), "unknown"],
    ["ice time missing on the rates row", none({}, { toi_per_gp: null }), "unknown"],
    ["the NHL's ice time missing", none({}, {}, { nhl: { toi_per_game_5v5: null } }), "unknown"],
    ["ixG with iFF 0", none({ ixg: 0.04 }), "unknown"],
    ["a goal with iFF 0", none({ goals: 1 }), "unknown"],
    ["a shot with iFF 0", none({ shots: 1 }), "unknown"],
    ["a negative iFF", none({ iff: -1 }), "unknown"],
    ["attempts, all known", shot(), "counted"],
    ["attempts, ixG a printed 0", shot({ ixg: 0 }, { ixg_per_60: 0 }), "counted"],
    ["attempts before Nov 13", shot({}, {}, { date: "2026-11-12" }), "counted"],
    ["attempts without a rates row", { ...shot(), rates: null }, "counted"],
    ["attempts, iCF a dash stored as 0", shot({ icf: 0 }, { icf_per_60: null }), "counted"],
    ["attempts, ixG 0 that may have been a dash", shot({ ixg: 0 }, { ixg_per_60: null }), "unknown"],
    ["attempts November 12, ixG a printed 0", shot({ ixg: 0 }, { ixg_per_60: 0 }, { date: "2026-11-12" }), "counted"],
    ["attempts, ixG missing", shot({ ixg: null }, { ixg_per_60: 0 }), "unknown"],
    ["attempts, read mid-game", shot({ toi: 250 }, {}, { nhl: { toi_per_game_5v5: 980 } }), "unknown"],
    ["attempts, iCF a printed 0", shot({ icf: 0 }, { icf_per_60: 0 }), "unknown"],
    ["iFF above iCF", shot({ iff: 5, icf: 4 }), "unknown"],
    ["goals above iFF", shot({ iff: 1, goals: 2, shots: 1 }), "unknown"],
    ["shots above iFF", shot({ iff: 1, shots: 2 }), "unknown"],
  ];
  it.each(printed)("%s", async (_name, game, expected) => {
    expect(kind(await evidence([shot({}, {}, { date: "2026-11-01" }), shot({}, {}, { date: "2026-11-02" }), game]))).toBe(expected);
  });

  it.each<[string, (seconds: number) => Game]>([
    ["the counts row, shorter", (seconds) => none({ toi: 905 - seconds }, { toi_per_gp: 905 })],
    ["the counts row, longer", (seconds) => none({ toi: 905 + seconds }, { toi_per_gp: 905 })],
    ["the rates row, shorter", (seconds) => none({ toi: 905 }, { toi_per_gp: 905 - seconds })],
    ["the rates row, longer", (seconds) => none({ toi: 905 }, { toi_per_gp: 905 + seconds })],
  ])("a game counts up to 90 seconds from the NHL's ice time, not at 91: %s", async (_name, game) => {
    const at = async (seconds: number) => {
      db.tables = {};
      return kind(await evidence([shot(), shot(), game(seconds)]));
    };
    expect([await at(90), await at(91)]).toEqual(["knownZero", "unknown"]);
  });
});

describe("shooting evidence: the season block", () => {
  it("counts every appearance once and adds only the counted games", async () => {
    const block = await evidence([shot({ goals: 2, ixg: 0.31 }), shot({ iff: 7, icf: 9, ixg: 0.4 }), none(), { counts: null, rates: null }]);
    expect(block).toEqual({
      version: "rolling-player-shooting-evidence-v1", strength: "5v5", season: SEASON,
      appearances: 4, counted: 2, knownZero: 1, unknown: 1, goals: 2, ixg: 0.71, iff: 10,
    });
  });

  it("goals come from the same NST row as the attempts, not from the NHL row", async () => {
    expect((await evidence([shot({ goals: 1 }, {}, { nhl: { goals: 2 } })])).goals).toBe(1);
  });

  it("asks the rates table for the columns the rule needs", async () => {
    await run([none()]);
    expect(db.selects.nst_gamelog_5v5_rates.split(",").map((field) => field.trim())).toEqual(
      expect.arrayContaining(["iff_per_60", "icf_per_60", "ixg_per_60", "toi_per_gp"]));
  });

  it("each row carries the season so far, and a new season starts empty", async () => {
    const rows = await run([
      shot({}, {}, { date: "2026-04-10", season: 20252026 }), shot({}, {}, { date: "2026-11-13" }), none({}, {}, { date: "2026-11-15" }),
    ]);
    expect(rows.map((row) => row.window_count_support.shootingEvidence)).toMatchObject([
      { season: 20252026, appearances: 1, counted: 1 }, { season: SEASON, appearances: 1, counted: 1, knownZero: 0 },
      { season: SEASON, appearances: 2, counted: 1, knownZero: 1 },
    ]);
  });

  it("covers the same games as the season's games played: no preseason, no playoffs, no game without ice time", async () => {
    const rows = await run([
      shot({}, {}, { type: 1, date: "2026-09-25" }), shot(), none(),
      { nhl: { toi_per_game_5v5: 0 }, counts: null, rates: null }, shot({}, {}, { type: 3, date: "2027-04-20" }),
    ]);
    const last = rows.at(-1)!;
    expect(last.season_participation_games).toBe(2);
    expect(last.window_count_support.shootingEvidence).toMatchObject({ appearances: 2, counted: 1, knownZero: 1, unknown: 0 });
  });

  it("a game the NHL shows ice time for but the counts row stores as 0 seconds can't pass as a full season", async () => {
    const last = (await run([shot(), none(), none({ toi: 0 })])).at(-1)!;
    expect(last.season_participation_games).toBe(2);
    expect(last.window_count_support.shootingEvidence).toMatchObject({ appearances: 3, unknown: 1 });
  });

  it("two appearances on one date can't share one NST row: both are unknown", async () => {
    expect(await evidence([shot(), none({}, {}, { date: "2026-11-20" }), { date: "2026-11-20", counts: null, rates: null }]))
      .toMatchObject({ appearances: 3, counted: 1, knownZero: 0, unknown: 2 });
  });

  it("a trade changes nothing", async () => {
    expect(await evidence([shot({}, {}, { nhl: { team_abbrev: "BOS" } }), none()])).toMatchObject({ appearances: 2, counted: 1, knownZero: 1, unknown: 0 });
  });

  it.each(["all", "ev", "5v5", "pp", "pk"] as const)("the same rule at %s, read from that strength's own tables", async (strength) => {
    expect(await evidence([shot(), none()], strength)).toMatchObject({ strength, appearances: 2, counted: 1, knownZero: 1, unknown: 0 });
    db.tables = {};
    expect(await evidence([shot(), none({ iff: null })], strength)).toMatchObject({ counted: 1, knownZero: 0, unknown: 1 });
  });

  it("reads all-strength NHL ice time given in minutes", async () => {
    expect(await evidence([none({}, {}, { nhl: { toi_per_game: 15.08 } })], "all")).toMatchObject({ knownZero: 1 });
  });
});

function stripShortBlocks(support: Row) {
  for (const group of [support.windows, support.currentSeason?.windows]) {
    for (const window of Object.values(group ?? {}) as Row[]) delete window.shootingEvidence;
  }
}
describe("from the source rows to the season rates", () => {
  const rates = async (games: Game[], strength: Strength = "5v5") => {
    db.tables = {};
    const row = (await run(games, strength)).at(-1)!;
    const read = buildSkaterWindowAggregatesFromRollingRow({ ...row, windowCountSupport: row.window_count_support } as never, {
      windows: ["season"], metricKeys: ["expected_shooting_percentage", "sax_percentage"],
    });
    const { window_count_support: support, ...wide } = row;
    const { shootingEvidence: _block, ...rest } = support;
    stripShortBlocks(rest);
    return { xs: read[0].rawValue, sax: read[1].rawValue, known: read[1].gamesKnown, today: JSON.stringify([wide, rest]) };
  };
  const eleven = Array.from({ length: 11 }, () => shot());

  it("iFF missing stays blank, iFF 0 may score, and today's numbers can't tell them apart", async () => {
    const seen = await rates([...eleven, none()]), missing = await rates([...eleven, none({ iff: null })]);
    expect(seen).toMatchObject({ xs: 6.666667, sax: -6.666667, known: { known: 12, games: 12 } });
    expect(missing).toMatchObject({ sax: null, known: { known: 11, games: 12 } });
    expect(missing.today).toBe(seen.today);
  });

  it("two blocked attempts: with iFF 0 the skater may score, with iFF missing not", async () => {
    const seen = await rates([...eleven, none({ icf: 2 }, { icf_per_60: 8 })]);
    const missing = await rates([...eleven, none({ icf: 2, iff: null }, { icf_per_60: 8 })]);
    expect([seen.sax, missing.sax]).toEqual([-6.666667, null]);
  });

  it("ixG missing beside an ixG rate of 0: blank, never a division by 36 when 38 attempts are known", async () => {
    const list = [...eleven.slice(1), shot({ iff: 6, icf: 6 }), shot({ iff: 2, ixg: null }, { ixg_per_60: 0 })];
    expect(list.reduce((sum, game) => sum + game.counts!.iff, 0)).toBe(38);
    expect(await rates(list)).toMatchObject({ sax: null, known: { known: 11, games: 12 } });
  });

  it("the worked example: 30 attempts in 11 games, 4 goals, ixG 2.4, and one proven zero", async () => {
    const list = [
      ...Array.from({ length: 4 }, () => shot({ goals: 1, ixg: 0.3 })), ...Array.from({ length: 5 }, () => shot({ ixg: 0.24 })),
      shot({ iff: 2, ixg: 0 }, { ixg_per_60: 0 }), shot({ iff: 1, ixg: 0, shots: 1 }, { ixg_per_60: 0 }),
    ];
    expect(await rates([...list, none()])).toMatchObject({ xs: 8, sax: 5.333333 });
    expect((await rates([...list, { counts: null, rates: null }])).sax).toBeNull();
  });

  it.each(["all", "ev", "pp", "pk"] as const)("the season fills at %s too, against that strength's own games played", async (strength) => {
    expect(await rates([...eleven, none()], strength)).toMatchObject({ xs: 6.666667, known: { known: 12, games: 12 } });
    expect((await rates([...eleven, none({ iff: null })], strength)).sax).toBeNull();
  });

  // Today's pair counts these games as known. The evidence doesn't, so the season isn't full.
  it.each<[string, Game]>([
    ["attempts with a dash for ixG, stored as 0", shot({ ixg: 0 }, { ixg_per_60: null })],
    ["a row read mid-game", shot({ toi: 250 })],
    ["NHL ice time but 0 seconds on the counts row", none({ toi: 0 })],
  ])("a full pair with a game nobody can vouch for: %s", async (_name, game) => {
    const three = Array.from({ length: 3 }, () => shot({ goals: 1, ixg: 0.3 }));
    expect(await rates([...three, game])).toMatchObject({ sax: null, known: { known: 3, games: 4 } });
    expect(await rates([...three, shot()])).toMatchObject({ sax: 15.833333, known: { known: 4, games: 4 } });
  });

  it("5v5 season accepts Sep29, not Sep28 or missing data", async () => {
    expect((await rates([none({}, {}, { date: "2026-09-28" }), ...eleven])).sax).toBeNull();
    expect(await rates([none({}, {}, { date: "2026-09-29" }), ...eleven])).toMatchObject({ sax: -6.666667, known: { known: 12, games: 12 } });
    expect((await rates([none({}, { iff_per_60: null }, { date: "2026-09-29" }), ...eleven])).sax).toBeNull();
  });
});

describe("season-scoped cutoff", () => {
  const scope = { strength: "5v5", season: SEASON };
  const on = (game: Game, context = scope) => classifyShootingGame({
    gameDate: game.date!, counts: game.counts, rates: game.rates, nhlToiSeconds: 905,
  } as ShootingGame, context);
  it("eligible date, strength and season are all required", () => {
    const zero = (date: string) => none({}, {}, { date });
    expect(on(zero("2026-09-28")).kind).toBe("unknown");
    expect(on(zero("2026-09-29")).kind).toBe("knownZero");
    for (const strength of ["all", "ev", "pp", "pk"]) {
      expect(on(zero("2026-09-29"), { strength, season: SEASON }).kind).toBe("unknown");
      expect(on(zero("2026-11-13"), { strength, season: SEASON }).kind).toBe("knownZero");
    }
    expect(on(zero("2026-09-29"), { strength: "5v5", season: 20252026 }).kind).toBe("unknown");
    expect(on(zero("2026-09-29"), { strength: "5v5", season: 20272028 }).kind).toBe("unknown");
    expect(on(none({}, { iff_per_60: null }, { date: "2026-09-29" })).kind).toBe("unknown");
    for (const date of ["2026-10-04", "2026-10-05", "2026-10-06"]) {
      expect(on({ counts: null, rates: null, date }).kind).toBe("unknown");
    }
  });
  it("known-zero still rejects shot, goal, positive ixG or wrong ice time", () => {
    for (const counts of [{ shots: 1 }, { goals: 1 }, { ixg: 0.04 }]) {
      expect(on(none(counts, {}, { date: "2026-09-29" })).kind).toBe("unknown");
    }
    expect(on(none({}, { toi_per_gp: 250 }, { date: "2026-09-29" })).kind).toBe("unknown");
    expect(on(shot({}, { iff_per_60: 0 }, { date: "2026-09-29" })).kind).toBe("counted");
  });
  it("writer uses the same scope for season and short evidence", async () => {
    const games = [none({}, {}, { date: "2026-09-29" }), ...Array.from({ length: 4 }, () => shot())];
    const row = (await run(games)).at(-1)!;
    expect(row.window_count_support.shootingEvidence).toMatchObject({ counted: 4, knownZero: 1, unknown: 0 });
    expect(row.window_count_support.currentSeason.windows.last5.shootingEvidence).toMatchObject({ counted: 4, knownZero: 1, unknown: 0 });
    for (const strength of ["all", "ev", "pp", "pk"] as const) {
      db.tables = {};
      const old = await evidence(games, strength);
      expect(old).toMatchObject({ counted: 4, knownZero: 0, unknown: 1 });
    }
  });
});

describe("rounded-positive ixG, 2026-27 5v5 only", () => {
  const scope = { strength: "5v5", season: SEASON };
  const rounded = (rate: number | null, toi: number, date = "2026-10-01") =>
    shot({ iff: 1, shots: 1, icf: 1, ixg: 0, toi }, { ixg_per_60: rate, toi_per_gp: toi }, { date, nhl: { toi_per_game_5v5: toi } });
  const classify = (game: Game, context = scope) => classifyShootingGame({
    gameDate: game.date!, counts: game.counts, rates: game.rates, nhlToiSeconds: game.nhl!.toi_per_game_5v5,
  } as ShootingGame, context);

  // Invented examples reflect the three reported rate magnitudes, not actual October 1 player rows.
  // Oct1-3 are distinct invented dates inside the accepted September 29 cutoff.
  const samples = [rounded(0.01, 600, "2026-10-01"), rounded(0.02, 600, "2026-10-02"), rounded(0.03, 480, "2026-10-03")];
  it("derives three strictly positive sub-half-cent values, each counted", () => {
    const expected = [1 / 600, 1 / 300, 0.004];
    for (const [i, sample] of samples.entries()) {
      const result = classify(sample);
      expect(result).toMatchObject({ kind: "counted", iff: 1, goals: 0 });
      if (result.kind !== "counted") throw Error("must count");
      expect(result.ixg).toBeCloseTo(expected[i], 12);
    }
  });
  it("exact decimal rate-rounding lower-bound product 17.99 counts, 18 and above refuse", () => {
    const compatible = [[0.025, 899.5], [0.03, 600], [0.035, 599.999], [0.049999, 360]];
    for (const [rate, toi] of compatible) {
      expect(classify(rounded(rate, toi))).toEqual({ kind: "counted", goals: 0, iff: 1, ixg: Math.min(rate * toi / 3600, 0.005) });
    }
    // .025-.005 times 900 = 18 exactly; .035-.005 times 600 likewise exactly;
    // the floating representation can round below 18, but neither is eligible.
    for (const [rate, toi] of [[0.025, 900], [0.035, 600], [0.035, 600.001], [0.0250001, 900]]) {
      expect(classify(rounded(rate, toi)).kind).toBe("unknown");
    }
  });
  it("missing input or time disagreement stays unknown; actual printed zero stays counted", () => {
    expect(classify({ ...rounded(0.01, 600), counts: { ...rounded(0.01, 600).counts, ixg: null } }).kind).toBe("unknown");
    expect(classify(rounded(null, 600)).kind).toBe("unknown");
    expect(classify({ ...rounded(0.01, 600), rates: null }).kind).toBe("unknown");
    expect(classify({ ...rounded(0.01, 600), rates: { ...rounded(0.01, 600).rates, ixg_per_60: "-" } }).kind).toBe("unknown");
    expect(classify({ ...rounded(0.01, 600), rates: { ...rounded(0.01, 600).rates, toi_per_gp: 250 } }).kind).toBe("unknown");
    expect(classify({ ...rounded(0.01, 600), rates: { ...rounded(0.01, 600).rates, toi_per_gp: 0 } }).kind).toBe("unknown");
    expect(classify(rounded(0, 600))).toEqual({ kind: "counted", goals: 0, iff: 1, ixg: 0 });
    expect(classify(rounded(0.01, 600, "2026-09-28")).kind).toBe("unknown");
    for (const strength of ["all", "ev", "pp", "pk"]) {
      expect(classify(rounded(0.01, 600, "2026-11-13"), { strength, season: SEASON }).kind).toBe("unknown");
    }
    expect(classify(rounded(0.01, 600, "2026-11-13"), { strength: "5v5", season: 20252026 }).kind).toBe("unknown");
    expect(classify({ ...rounded(0.01, 600), counts: { ...rounded(0.01, 600).counts, shots: 2 } }).kind).toBe("unknown");
  });
  it("rates-row TOI is used, not counts-row or NHL TOI when both fit", () => {
    const game = rounded(0.02, 600);
    const result = classify({ ...game, counts: { ...game.counts, toi: 640 }, nhl: { toi_per_game_5v5: 650 } });
    expect(result).toMatchObject({ kind: "counted" });
    if (result.kind !== "counted") throw Error("must count");
    expect(result.ixg).toBeCloseTo(1/300, 12);
  });
  it("season and short evidence share derived values, with unchanged legacy ratio cells", async () => {
    const games = [...samples, shot(), shot()];
    const row = (await run(games)).at(-1)!;
    const support = row.window_count_support;
    for (const block of [support.shootingEvidence, support.currentSeason.windows.last5.shootingEvidence, support.windows.last5.shootingEvidence]) {
      expect(block).toMatchObject({ counted: 5, knownZero: 0, unknown: 0, iff: 9, ixg: 0.409 });
    }
    // The legacy window ratio never reads the new evidence. A/B already seal the exact public fallback behavior.
    const old = structuredClone(row);
    stripShortBlocks(old.window_count_support);
    const req = { windows: ["last5"] as const, metricKeys: ["expected_shooting_percentage", "sax_percentage"] as const };
    const value = (r: Row) => buildSkaterWindowAggregatesFromRollingRow({ ...r, windowCountSupport: r.window_count_support } as never, req as never);
    expect(value(row)).toEqual(value(old));
  });
});

const P65_BASELINE: Row = {
  "all": [
    "c965a8b18332ac8c1f2d0013b5c4294385c60c78d83b056061dc1110cdbe325c",
    "5d060e3fc562bdf488aaad43038beac60b19dfca76ac401db37ecc511f52e033"
  ],
  "ev": [
    "22ce40bec516937dab6276ad81a68ab960df488786ac6a53d9022e90a032d0ea",
    "0d10c5e6edd3b932e07b4b081ab51c6ab9a96a45ce5f7cff0ace31e380ede53a"
  ],
  "5v5": [
    "3b4ab9af0e456b9909357baa47b8d25585545121153e4c54324bada097f3a450",
    "24a601c23a7e09f4b33d633f3545c385af464fe2fd2716b06edcc30adf27700d"
  ],
  "pp": [
    "dcd277490593b847eec7afd2830cfe86f81ef8228d04b8834360be92ff382558",
    "5ed225d5c614491b63126c822fa46a01f3378f6957e3169693e0433ec53e5635"
  ],
  "pk": [
    "4ad9e0a19d625b0e243957942da06b2d6d406843c2cd83398f13d6dcefa4e320",
    "29e41aa3bfba5a69a49a0c9b4c5c579c2ec080c9e5fb4287a4fb60947fd00c6f"
  ]
};
describe("everything else the writer stores", () => {
  // Two seasons, all strengths, gaps of every kind. The pin was taken before the evidence block existed.
  it("is byte for byte what it was", async () => {
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const int = (n: number) => Math.floor(next() * n);
    const maybe = (value: number) => (next() < 0.08 ? null : value);
    const add = (table: string, row: Row) => (db.tables[table] ??= []).push(row);
    for (let index = 0; index < 60; index += 1) {
      const season = index < 25 ? 20252026 : SEASON;
      const date = new Date(Date.UTC(index < 25 ? 2026 : 2026, index < 25 ? 1 : 9, 1 + (index < 25 ? index * 2 : (index - 25) * 2))).toISOString().slice(0, 10);
      const type = index === 25 ? 1 : 2;
      const id = Math.floor(season / 10000) * 1_000_000 + type * 10_000 + index + 1;
      add("games", { id, date, seasonId: season, type, homeTeamId: 10, awayTeamId: 8 });
      const goals = int(3), assists = int(3);
      add("wgo_skater_stats", {
        player_id: PLAYER, game_id: id, date, season_id: season, team_abbrev: index < 40 ? "TOR" : "MTL", goals, assists,
        total_primary_assists: assists, total_secondary_assists: 0, shots: goals + int(4), points: goals + assists, hits: int(4), blocked_shots: int(3),
        pp_points: 0, pp_goals: 0, toi_per_game: 900 + int(300), es_toi_per_game: 800, toi_per_game_5v5: 750, pp_toi: int(2) * 90, sh_toi_per_game: int(2) * 60,
      });
      for (const strength of Object.values(TABLE)) {
        if (next() < 0.1) continue;
        const key = { player_id: PLAYER, date_scraped: date, season }, iff = int(5), toi = 60 + int(900);
        add(`nst_gamelog_${strength}_counts`, { ...key, toi, goals: Math.min(iff, int(2)), total_assists: int(2), first_assists: int(2), second_assists: 0,
          shots: iff, icf: iff + int(3), iff: maybe(iff), ixg: maybe(Number((iff * 0.07).toFixed(2))), hits: int(3), shots_blocked: int(2) });
        if (next() < 0.9) add(`nst_gamelog_${strength}_rates`, { ...key, toi_per_gp: toi, shots_per_60: 5, ixg_per_60: maybe(0.5), iff_per_60: maybe(iff), icf_per_60: 1 });
        add(`nst_gamelog_${strength}_counts_oi`, { ...key, toi, gf: int(2), ga: int(2), xgf: 0.4, xga: 0.3, sf: 5, sa: 4 });
      }
    }
    const { rows } = await recompute({ playerId: PLAYER });
    const stable = structuredClone(rows);
    for (const row of stable) stripShortBlocks(row.window_count_support);
    const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
    const byStrength = Object.fromEntries(Object.keys(TABLE).map(strength => {
      const selected = stable.filter(row => row.strength_state === strength);
      const persisted = rows.filter(row => row.strength_state === strength).map(row => split(row as never));
      for (const row of persisted) {
        const payload = row.supportRow?.support_payload as Row | undefined;
        if (payload?.windowCountSupport) stripShortBlocks(payload.windowCountSupport);
      }
      return [strength, [digest(selected), digest(persisted)]];
    }));
    expect(byStrength).toEqual(P65_BASELINE);
    for (const row of rows) {
      stripShortBlocks(row.window_count_support);
      delete row.window_count_support.shootingEvidence;
    }
    expect(rows).toHaveLength(300);
    expect(createHash("sha256").update(JSON.stringify(rows)).digest("hex")).toBe("e27d5a448f6e5a694dcfa12898daf2f0b578288838c4ada9699778395b1b2e47");
  });
});

describe("short 5v5 shooting evidence", () => {
  it("stores counted, proven-zero and missing separately in selected short windows", async () => {
    const rows = await run([shot(), shot(), shot(), shot(), none(), { counts: null, rates: null }]);
    const current = rows.at(-2)!.window_count_support;
    const persisted = split(rows.at(-2)! as never);
    expect((persisted.supportRow?.support_payload as Row).windowCountSupport).toEqual(current);
    expect(persisted.rankingRow).not.toHaveProperty("window_count_support");
    expect(current.windows.last5.shootingEvidence).toMatchObject({
      appearances: 5, counted: 4, knownZero: 1, unknown: 0, goals: 0, ixg: 0.8, iff: 12,
    });
    const later = rows.at(-1)!.window_count_support;
    expect(later.windows.last5.shootingEvidence).toMatchObject({ appearances: 5, counted: 3, knownZero: 1, unknown: 1 });
    expect(later.currentSeason.windows.last10.shootingEvidence).toMatchObject({ appearances: 6, counted: 4, knownZero: 1, unknown: 1 });
  });

  it("uses exact current-season membership and refuses a duplicate date even at the window edge", async () => {
    const cross = await run([shot({}, {}, { season: 20252026, date: "2026-04-12" }), shot(), none()]);
    const last = cross.at(-1)!.window_count_support;
    expect(last.windows.last5.shootingEvidence).toMatchObject({ appearances: 3, counted: 2, knownZero: 1 });
    expect(last.currentSeason.windows.last5.shootingEvidence).toMatchObject({ appearances: 2, counted: 1, knownZero: 1 });
    expect(cross[0].window_count_support.windows.last5.shootingEvidence).toBeUndefined();
    db.tables = {};
    const repeatedDate = "2026-11-15";
    const repeated = await run([shot({}, {}, { date: repeatedDate }), none({}, {}, { date: repeatedDate }),
      ...Array.from({ length: 4 }, (_, i) => shot({}, {}, { date: dateAt(i+3) }))]);
    expect(repeated.at(-1)!.window_count_support.windows.last5.shootingEvidence).toMatchObject({ appearances: 5, counted: 4, unknown: 1 });
  });

  it("does not conceal an omitted positive-TOI appearance", async () => {
    const rows = await run([shot(), none(), none({ toi: 0 })]);
    const block = rows.at(-1)!.window_count_support.windows.last5.shootingEvidence;
    expect(block.unknown).toBeGreaterThan(0);
    expect(block.knownZero).toBe(0);
  });

  it("ordinary 14-day recompute keeps the same-input new blocks and existing numeric rows", async () => {
    const games = Array.from({ length: 23 }, (_, i) => i % 7 === 0 ? none() : shot());
    const full = await run(games);
    const startDate = dateAt(9), endDate = dateAt(22);
    const sunday = (await recompute({ playerId: PLAYER, strengths: ["5v5"], startDate, endDate, skipDiagnostics: true })).rows;
    expect(sunday).toEqual(full.filter(row => row.game_date >= startDate && row.game_date <= endDate));
  });

  it.each(["all","ev","pp","pk"] as const)("does not add any short block to %s", async strength => {
    const rows = await run([shot(), none()], strength);
    for (const row of rows) {
      for (const window of ["last5","last10","last20"]) {
        expect(row.window_count_support.windows[window].shootingEvidence).toBeUndefined();
        expect(row.window_count_support.currentSeason.windows[window].shootingEvidence).toBeUndefined();
      }
    }
  });
});
