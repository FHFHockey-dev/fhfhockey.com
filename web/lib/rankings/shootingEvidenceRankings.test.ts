import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, completeRankingMarkers, failClosedFetch, type FakeDb } from "./__acceptance__/fakeSupabase";
import { seedDailyRankingInput } from "./__acceptance__/dailyRankingInput";

const db = vi.hoisted(() => ({ tables: {}, calls: [] }) as FakeDb);
vi.mock("lib/supabase/server", async () => {
  const { createFakeSupabase: fake } = await import("./__acceptance__/fakeSupabase");
  return { default: fake(db) };
});

import { buildSkaterWindowAggregatesFromRollingRow } from "./skaterWindowAggregation";
import { buildEntityMetricRankingRows, defaultEntityMetricRankingMetricKeys, publishEntityMetricRankingRows } from "./entityMetricRankingWriter";
import { buildSkaterCompositeRatingRows } from "./skaterCompositeWriter";
import { buildPlayerMatrixSurface, clearPlayerMatrixSurfaceCachesForTests, parsePlayerMatrixRequestWithResolvedTeam } from "./playerMatrix";
import { buildSnapshotFirstContextualRankingsSurface, buildContextualRankingsSurface, clearContextualRankingsQueryCachesForTests } from "./rankingQueries";
import { clearEntityMetricRankingReaderCachesForTests } from "./entityMetricRankingReader";
import { parseContextualRankingsRequestWithResolvedTeam } from "./rankingTypes";
import { buildRankingsSplitsSurface, parseRankingsSplitsRequest } from "./splits";
import { loadShortShootingEditionPolicy } from "./shortShootingEditionPolicy";
import { buildTrendingSurface, parseTrendingRequest } from "./trending";
import { buildDeploymentTiersSurface, parseDeploymentTiersRequest } from "./deploymentTiers";
import { getContextualRankingMetricDefinition } from "./metricDefinitions";

type Row = Record<string, any>;
const SEASON = 20262027;
const DATE = "2026-11-16";
const GAMES = 20;
const IDS = [1, 2, 3, 4, 5, 6];
const LAST = 6; // The skater with one game that had no unblocked attempt.
const PAIR = [4.56, 34, 19]; // ixG, iFF and games of that skater's pair: 19 of 20.
const block = (over: Row = {}): Row => ({
  version: "rolling-player-shooting-evidence-v1", strength: "5v5", season: SEASON,
  appearances: GAMES, counted: 19, knownZero: 1, unknown: 0, goals: 6, ixg: 4.56, iff: 34, ...over,
});

const support = (id: number): Row => db.tables.rolling_player_metric_support_payloads.find((row) => row.player_id === id)!.windowCountSupport as Row;
/** The last skater's stored season: 19 of 20 games in the pair, and the evidence block or none. */
function lastSkater(evidence: Row | null | undefined, over: { pair?: number[]; goals?: number[] } = {}) {
  const stored = support(LAST);
  stored.currentSeason.seasonTotals.ratio.expected_sh_pct = over.pair ?? PAIR;
  if (over.goals) stored.currentSeason.seasonTotals.ratio.goals_per_60 = over.goals;
  if (evidence) stored.shootingEvidence = evidence;
}
const rolling = (id: number): Row => ({ ...db.tables.rolling_player_game_metrics.find((row) => row.player_id === id)!, windowCountSupport: support(id) });
function season(row: Row = rolling(LAST)) {
  const list = buildSkaterWindowAggregatesFromRollingRow(row as never, { windows: ["season"], metricKeys: ["expected_shooting_percentage", "sax_percentage"] });
  const by = (key: string) => list.find((entry) => entry.metricKey === key)! as Row;
  return { xs: by("expected_shooting_percentage"), sax: by("sax_percentage") };
}
const values = (row?: Row) => { const { xs, sax } = season(row); return [xs.rawValue, sax.rawValue]; };
const known = (row?: Row) => { const { xs, sax } = season(row); return [xs.gamesKnown, sax.gamesKnown]; };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-17T12:00:00.000Z"), toFake: ["Date"] });
  vi.stubGlobal("fetch", vi.fn(failClosedFetch()));
  db.calls = [];
  db.tables = {
    wgo_skater_stats: [], rolling_player_game_metrics: [], rolling_player_metric_support_payloads: [],
    entity_metric_rankings: [], skater_composite_ratings: [], ranking_publications: [],
    games: [{ id: 1, date: DATE, seasonId: SEASON, type: 2, homeTeamId: 22, awayTeamId: 10 }],
    players: IDS.map((id) => ({ id, fullName: `Skater ${id}`, position: "C", team_id: 22, image_url: null })),
    teams: [{ id: 22, abbreviation: "EDM", name: "Edmonton Oilers" }, { id: 10, abbreviation: "TOR", name: "Toronto Maple Leafs" }],
  };
  for (const id of IDS) seedDailyRankingInput(db, SEASON, id, DATE, id, 2026020250);
  clearPlayerMatrixSurfaceCachesForTests();
  clearContextualRankingsQueryCachesForTests();
  clearEntityMetricRankingReaderCachesForTests();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("season SAX% and xS% with stored evidence", () => {
  it("19 games with attempts and one proven zero make a full season", () => {
    lastSkater(block());
    const { xs, sax } = season();
    expect(xs).toMatchObject({ rawValue: 13.411765, numerator: 4.56, denominator: 34 });
    expect(sax).toMatchObject({ rawValue: 4.235294, numerator: 1.44, denominator: 34 });
    expect(sax.sourceFields).toEqual(["rolling_player_metric_support_payloads.windowCountSupport.shootingEvidence"]);
  });

  it("one unknown game keeps SAX% blank", () => {
    lastSkater(block({ knownZero: 0, unknown: 1 }));
    expect(season().sax).toMatchObject({ rawValue: null, numerator: null, denominator: null });
  });

  it("an old row without the block stays blank, however well its totals agree", () => {
    lastSkater(null);
    expect(season().sax.rawValue).toBeNull();
  });

  it("a full pair answers as today when the evidence agrees or there is none", () => {
    const today = values();
    expect(today[1]).not.toBeNull();
    support(LAST).shootingEvidence = block({ goals: 1 });
    expect(values()).toEqual(today);
    expect(season().sax.sourceFields).toHaveLength(2);
  });

  it.each<[string, Row]>([
    ["one game unknown", { unknown: 1, knownZero: 0 }],
    ["more appearances than games played", { appearances: 21, unknown: 1 }],
    ["fewer appearances than games played", { appearances: 19, counted: 18 }],
  ])("a full pair against the evidence: SAX% is blank, xS% keeps its number (%s)", (_name, over) => {
    const [xs] = values();
    support(LAST).shootingEvidence = block(over);
    expect(values()).toEqual([xs, null]);
  });

  it("evidence of another version, strength or season takes nothing away", () => {
    const today = values();
    for (const other of [{ version: "v2" }, { strength: "ev" }, { season: 20252026 }]) {
      support(LAST).shootingEvidence = block({ unknown: 1, knownZero: 0, ...other });
      expect(values()).toEqual(today);
    }
  });

  it.each<[string, Row]>([
    ["another version", { version: "rolling-player-shooting-evidence-v2" }], ["another strength", { strength: "ev" }], ["another season", { season: 20252026 }],
    ["fewer appearances than games played", { appearances: 19, counted: 18 }], ["more appearances than games played", { appearances: 21, counted: 20 }],
    ["parts that don't add up", { counted: 18 }], ["a negative part", { counted: 20, unknown: -1 }], ["half games", { counted: 18.5, knownZero: 1.5 }],
    ["more goals than attempts", { goals: 40 }], ["more ixG than attempts", { ixg: 40 }], ["ixG missing", { ixg: null }], ["fewer attempts than counted games", { iff: 5, goals: 0 }],
    ["text for a number", { iff: "34" }],
  ])("evidence that can't be right is no evidence: %s", (_name, over) => {
    lastSkater(block(over));
    expect(season().sax.rawValue).toBeNull();
  });

  it("a season of only zeros has no rate", () => {
    lastSkater(block({ counted: 0, knownZero: GAMES, goals: 0, ixg: 0, iff: 0 }), { pair: [0, 0, 0] });
    expect(season().sax.rawValue).toBeNull();
  });

  it("the block doesn't count when the whole stored object has another version", () => {
    lastSkater(block());
    support(LAST).version = "rolling-player-window-counts-v2";
    expect(season().sax.rawValue).toBeNull();
  });

  it("attempts known for every game but goals not: blank without evidence", () => {
    lastSkater(null, { pair: [4.56, 34, GAMES], goals: [6, 17100, 19] });
    expect(season().sax.rawValue).toBeNull();
    support(LAST).shootingEvidence = block();
    expect(season().sax.rawValue).toBe(4.235294);
  });

  it("goals known for every game but the pair not: goals and ixG both come from the block, never from two sources", () => {
    lastSkater(block({ goals: 5 }), { goals: [6, 18000, GAMES] });
    expect(season().sax).toMatchObject({ rawValue: 1.294118, numerator: 0.44 });
  });

  it("missing games are never read as zeros: 36 of 38 attempts don't make a rate", () => {
    lastSkater(block({ counted: 18, knownZero: 0, unknown: 2, iff: 36, goals: 6 }), { pair: [4.56, 36, 18] });
    expect(season().sax.rawValue).toBeNull();
  });

  it("last 5, 10 and 20 don't use the block", () => {
    const windows = ["last5", "last10", "last20"] as const, keys = ["expected_shooting_percentage", "sax_percentage"] as const;
    const read = () => buildSkaterWindowAggregatesFromRollingRow(rolling(LAST) as never, { windows: [...windows], metricKeys: [...keys] });
    for (const window of windows) support(LAST).windows[window].ratio.expected_sh_pct[2] -= 1;
    const before = read();
    support(LAST).shootingEvidence = block();
    expect(read()).toEqual(before);
    expect(before.every((entry) => entry.rawValue === null)).toBe(true);
  });
});

describe("x of y games known", () => {
  it("a full pair without evidence says nothing: no one checked those games", () => {
    expect(known()).toEqual([undefined, undefined]);
    support(LAST).shootingEvidence = block({ counted: GAMES, knownZero: 0 });
    expect(known()).toEqual([{ known: 20, games: 20 }, { known: 20, games: 20 }]);
  });

  it.each<[string, Row, { known: number; games: number }]>([
    ["one game unknown", { unknown: 1, knownZero: 0 }, { known: 19, games: 20 }],
    ["a game played that the season's count misses", { appearances: 21, counted: 20, knownZero: 0, unknown: 1 }, { known: 20, games: 21 }],
  ])("a full pair never says more than the evidence: %s", (_name, over, expected) => {
    support(LAST).shootingEvidence = block(over);
    expect(known()).toEqual([expected, expected]);
  });

  it("full evidence, part known, and an old row", () => {
    lastSkater(block());
    expect(known()).toEqual([{ known: 20, games: 20 }, { known: 20, games: 20 }]);
    support(LAST).shootingEvidence = block({ knownZero: 0, unknown: 1 });
    expect(known()).toEqual([{ known: 19, games: 20 }, { known: 19, games: 20 }]);
    delete support(LAST).shootingEvidence;
    expect(known()).toEqual([{ known: 19, games: 20 }, { known: 19, games: 20 }]);
  });

  it("xS% from part of the games keeps today's number", () => {
    lastSkater(null);
    expect(season().xs).toMatchObject({ rawValue: 13.411765, numerator: 4.56, denominator: 34 });
  });

  it("evidence for other games than those played: the number from part of the games still says how many it knows", () => {
    lastSkater(block({ appearances: 21, unknown: 1 }));
    expect(values()).toEqual([13.411765, null]);
    expect(known()).toEqual([{ known: 20, games: 21 }, { known: 20, games: 21 }]);
  });

  it("says nothing when the pair holds more games than were played", () => {
    lastSkater(null, { pair: [4.56, 34, 21] });
    expect(known()).toEqual([undefined, undefined]);
  });

  it("no other metric and no last-N window carries it", () => {
    lastSkater(block());
    for (const entry of buildSkaterWindowAggregatesFromRollingRow(rolling(LAST) as never)) {
      const labelled = entry.window === "season" && ["expected_shooting_percentage", "sax_percentage"].includes(entry.metricKey);
      expect("gamesKnown" in entry, `${entry.metricKey} ${entry.window}`).toBe(labelled);
    }
  });
});

const metricKeys = defaultEntityMetricRankingMetricKeys({ strength: "5v5" });
const rankings = () => buildEntityMetricRankingRows({
  season: SEASON, asOfDate: DATE, windows: ["season"], position: "all", deployment: "all", strength: "5v5",
  minGp: 1, minToiSeconds: 300, teamId: null, peerGroupType: "all_skaters", metricKeys,
});
const composites = async () => (await buildSkaterCompositeRatingRows({
  season: SEASON, asOfDate: DATE, window: "season", position: "all", deployment: "all", strength: "5v5",
  minGp: 1, minToiSeconds: 300, teamId: null, peerGroupType: "all_skaters", limit: 1000,
})).rows as Row[];
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const SHOOTING = ["expected_shooting_percentage", "sax_percentage"];

describe("the scores", () => {
  const others = (row: Row) => ({
    id: row.player_id, defense: row.defense_rating_overall, mcm: row.mcm_score, tier: row.beast_tier, tags: row.tags, luck: row.results_luck_index,
    shoot: row.shoot_first_score, pass: row.pass_first_score, drive: row.play_driver_score,
  });

  it("a proven zero gives the skater an Offense score; Defense, MCM and BEAST don't move for anyone", async () => {
    lastSkater(null);
    const before = await composites();
    support(LAST).shootingEvidence = block();
    const after = await composites();
    const offense = (rows: Row[]) => rows.map((row) => row.offense_rating_overall !== null);
    expect(offense(before)).toEqual([true, true, true, true, true, false]);
    expect(offense(after)).toEqual([true, true, true, true, true, true]);
    expect(after.map(others)).toEqual(before.map(others));
    expect(after.map((row) => row.components_json.resultsLuck)).toEqual(before.map((row) => row.components_json.resultsLuck));
  });

  it("an unproven game changes nobody's score", async () => {
    lastSkater(null);
    const before = await composites();
    support(LAST).shootingEvidence = block({ knownZero: 0, unknown: 1 });
    expect(await composites()).toEqual(before);
  });

  it("a full pair with an unknown game loses its Offense score, and nothing else moves for anyone", async () => {
    const before = await composites();
    support(LAST).shootingEvidence = block({ unknown: 1, knownZero: 0 });
    const after = await composites();
    expect(before.every((row) => row.offense_rating_overall !== null)).toBe(true);
    expect(after.map((row) => row.offense_rating_overall !== null)).toEqual([true, true, true, true, true, false]);
    expect(after.map(others)).toEqual(before.map(others));
  });

  it("others' SAX% percentiles move only when a real new value joins them; every other metric stays", async () => {
    lastSkater(null);
    const before = (await rankings()).rows;
    support(LAST).shootingEvidence = block();
    const after = (await rankings()).rows;
    const moved = after.filter((row, index) => row.percentile !== before[index].percentile || row.qualified_peer_count !== before[index].qualified_peer_count);
    expect(new Set(moved.map((row) => row.metric_key))).toEqual(new Set(["sax_percentage"]));
    expect(moved).toHaveLength(IDS.length);
  });

  // Taken before the evidence existed; only the version labels, the two shooting metrics' wording,
  // and the explicitly approved Results Luck formula description may differ.
  it("without evidence, every number is what it was", async () => {
    lastSkater(null);
    const scores = (await composites()).map((row) => {
      const { methodology_version: _label, provenance, ...rest } = row;
      const { methodologyVersion: _same, ...kept } = provenance;
      const resultsLuck = rest.components_json.resultsLuck;
      expect(resultsLuck.formula).toBe("Ratio: 100 × current / baseline (positive baseline); signed difference: 100 + 100 × (current − baseline) / scale (positive scale). Limit each component to 0–200, then take the weighted average of available components with positive weights. A score is shown only when all required weight is present and the baseline passes its checks.");
      return {
        ...rest,
        components_json: {
          ...rest.components_json,
          resultsLuck: { ...resultsLuck, formula: "100 * current_results_signal / frozen_baseline_results_signal" }
        },
        provenance: kept
      };
    });
    const rows = (await rankings()).rows.map((row: Row) => {
      if (!SHOOTING.includes(row.metric_key)) return row;
      const { methodology_version: _label, provenance: _provenance, explanation_items: _items, ...rest } = row;
      return rest;
    });
    expect([hash(scores), hash(rows)]).toEqual(["2295b88e0cd77a6fc9bac23c73dede0e354682445a55b3eedee64760bdcc9a1b", "3dc6df960e12fa3e670840a0c8870c4488a1acb2ebc823d06d02cd7abe8f55b9"]);
  });
});

describe("version labels", () => {
  it("the two shooting metrics and the composite carry a new version; other metrics keep theirs", async () => {
    const rows = (await rankings()).rows as Row[];
    for (const row of rows) {
      const version = SHOOTING.includes(row.metric_key) ? "contextual_rankings_v2" : "contextual_rankings_v1";
      expect([row.metric_key, row.methodology_version, row.provenance.methodologyVersion]).toEqual([row.metric_key, version, version]);
      expect(getContextualRankingMetricDefinition(row.metric_key)?.methodologyVersion).toBe(version);
    }
    expect(new Set((await composites()).map((row) => row.methodology_version))).toEqual(new Set(["contextual_composites_v5"]));
  });
});

describe("the label on published rows", () => {
  const NOTE = "Shot data known for 19 of 20 games this season.";
  async function publish() {
    db.tables.entity_metric_rankings = (await rankings()).rows.map((row) => ({ ...row, updated_at: `${DATE}T06:00:00.000Z` }));
    db.tables.skater_composite_ratings = (await composites()).map((row) => ({ ...row, updated_at: `${DATE}T06:00:00.000Z` }));
  }
  const ranking = async (metric: string) => {
    const parsed = await parseContextualRankingsRequestWithResolvedTeam({ entity: "skaters", season: String(SEASON), window: "season", strength: "5v5", metric, position: "all", peer_group: "all_skaters", as_of: DATE, min_gp: "1", min_toi: "300", limit: "50" } as never);
    return buildSnapshotFirstContextualRankingsSurface(parsed);
  };

  it("a ranked xS% says so, published or read live, and no other metric does", async () => {
    lastSkater(null);
    for (const published of [false, true]) {
      if (published) await publish();
      clearContextualRankingsQueryCachesForTests();
      clearEntityMetricRankingReaderCachesForTests();
      const xs = await ranking("expected_shooting_percentage");
      expect(xs.meta.sourceTable).toBe(published ? "entity_metric_rankings" : "rolling_player_game_metrics");
      const row = xs.rankings.find((entry) => entry.entity.id === LAST)! as Row;
      expect(row.gamesKnown).toEqual({ known: 19, games: 20 });
      expect(row.explanationItems).toContain(NOTE);
      const goals = await ranking("goals_per_60");
      expect(goals.rankings.some((entry) => "gamesKnown" in entry || entry.explanationItems.join().includes("Shot data"))).toBe(false);
    }
  });

  it("a blank SAX% says why", async () => {
    lastSkater(null);
    await publish();
    const row = (await ranking("sax_percentage")).rankings.find((entry) => entry.entity.id === LAST)! as Row;
    expect([row.metric.value, row.gamesKnown]).toEqual([null, { known: 19, games: 20 }]);
    expect(row.explanationItems).toContain(NOTE);
  });

  it("rows published before the label exist without one", async () => {
    await publish();
    for (const row of db.tables.entity_metric_rankings) row.explanation_items = [];
    const rows = (await ranking("expected_shooting_percentage")).rankings;
    expect(rows).toHaveLength(IDS.length);
    expect(rows.some((entry) => "gamesKnown" in entry)).toBe(false);
  });

  it("the matrix cell carries it", async () => {
    lastSkater(null);
    await publish();
    const request = await parsePlayerMatrixRequestWithResolvedTeam({ entity: "skaters", season: String(SEASON), window: "season", strength: "5v5", as_of: DATE, min_gp: "1", min_toi: "300", limit: "50" } as never);
    const matrix = await buildPlayerMatrixSurface(request);
    const cells = Object.values(matrix.rows.find((row) => row.entity.id === LAST)!.metrics) as Row[];
    expect(cells.filter((cell) => cell.gamesKnown).map((cell) => [cell.metricKey, cell.gamesKnown])).toEqual(
      expect.arrayContaining(SHOOTING.filter((key) => cells.some((cell) => cell.metricKey === key)).map((key) => [key, { known: 19, games: 20 }])));
    expect(cells.filter((cell) => cell.gamesKnown).length).toBeGreaterThan(0);
  });
});

it("the publication marker names the newest version in its metric set", async () => {
  const built = await rankings();
  const markers: Row[] = [];
  const memory = createFakeSupabase(db);
  const client = { from: (table: string) => table === "ranking_publications"
    ? { upsert: (rows: Row[]) => { markers.push(...rows); return Promise.resolve({ error: null }); } } : memory.from(table) };
  await publishEntityMetricRankingRows(client as never, built).catch(() => undefined);
  expect(markers.length).toBeGreaterThan(0);
  expect(new Set(markers.map((row) => row.methodology_version))).toEqual(new Set(["contextual_rankings_v2"]));
});

describe("short shooting evidence is a prospective publication input only", () => {
  const windows = ["last5", "last10", "last20"] as const;
  function addShort(over: Row = {}) {
    const stored = support(LAST);
    for (const w of windows) {
      const window = stored.windows[w];
      window.ratio.expected_sh_pct[2] = window.appearances - 1;
      const ev = {
        version: "rolling-player-short-shooting-evidence-v1", strength: "5v5",
        gameIds: [...window.gameIds], gameDates: [...window.gameDates],
        appearances: window.appearances, counted: window.appearances - 1,
        knownZero: 1, unknown: 0, goals: 3, ixg: 2.4, iff: 20, ...over,
      };
      window.shootingEvidence = ev;
      if (stored.currentSeason?.windows?.[w]) stored.currentSeason.windows[w].shootingEvidence = ev;
    }
  }
  const request = { season: SEASON, asOfDate: DATE, windows: [...windows], position: "all", deployment: "all", strength: "5v5",
    minGp: 1, minToiSeconds: 300, teamId: null, peerGroupType: "all_skaters", metricKeys } as const;
  const build = (prospective = false) => buildEntityMetricRankingRows({...request, windows: [...windows]}, undefined, { prospectiveShortShooting: prospective });
  const value = (rows: Row[], w: string, key: string) => rows.find(r => r.entity_id === LAST && r.window_type === w && r.metric_key === key)?.raw_value;
  it("changes the next prospective edition, but legacy fallback and prior rows stay unchanged after a Sunday rewrite", async () => {
    for (const w of windows) support(LAST).windows[w].ratio.expected_sh_pct[2] -= 1;
    const before = await build();
    const fallback = () => buildSkaterWindowAggregatesFromRollingRow(rolling(LAST) as never, { windows: [...windows], metricKeys: ["expected_shooting_percentage","sax_percentage"] });
    const old = fallback();
    const issued = structuredClone(before.rows);
    addShort();
    expect(fallback()).toEqual(old);
    expect((await build()).rows).toEqual(issued);
    const next = (await build(true)).rows as Row[];
    for (const w of ["last_5","last_10","last_20"]) {
      expect(value(next,w,"expected_shooting_percentage")).toBe(12);
      expect(value(next,w,"sax_percentage")).toBe(3);
    }
    expect(next.find(r => r.entity_id === LAST && r.metric_key === "sax_percentage")?.methodology_version).toBe("contextual_rankings_v3_short_shooting");
    expect(before.rows).toEqual(issued);
    expect(next.filter(r => !SHOOTING.includes(r.metric_key))).toEqual((issued as Row[]).filter(r => !SHOOTING.includes(r.metric_key)));
  });
  it("an issued edition and real rolling fallback do not move when Sunday's support block arrives", async () => {
    for (const w of windows) support(LAST).windows[w].ratio.expected_sh_pct[2] -= 1;
    const built = await build();
    db.tables.entity_metric_rankings = built.rows.map(row => ({ ...row, updated_at: `${DATE}T06:00:00.000Z` }));
    const issued = structuredClone(db.tables.entity_metric_rankings);
    const parsed = await parseContextualRankingsRequestWithResolvedTeam({ entity: "skaters", season: String(SEASON), window: "last5", strength: "5v5", metric: "sax_percentage", position: "all", peer_group: "all_skaters", as_of: DATE, min_gp: "1", min_toi: "300", limit: "50" } as never);
    const matrixRequest = await parsePlayerMatrixRequestWithResolvedTeam({ entity: "skaters", season: String(SEASON), window: "last5", strength: "5v5", as_of: DATE, min_gp: "1", min_toi: "300", limit: "50", ranking_source: "fallback" } as never);
    const snapshot = async () => {
      clearContextualRankingsQueryCachesForTests(); clearEntityMetricRankingReaderCachesForTests(); clearPlayerMatrixSurfaceCachesForTests();
      const published = await buildSnapshotFirstContextualRankingsSurface(parsed);
      const fallback = await buildContextualRankingsSurface(parsed);
      expect(published.meta.sourceTable).toBe("entity_metric_rankings");
      expect(fallback.meta.sourceTable).toBe("rolling_player_game_metrics");
      return [published.rankings, fallback.rankings, (await buildPlayerMatrixSurface(matrixRequest)).rows];
    };
    const before = await snapshot();
    expect(before[0].length).toBeGreaterThan(0);
    addShort(); // synthetic Sunday overwrite of support only
    expect(await snapshot()).toEqual(before);
    expect(db.tables.entity_metric_rankings).toEqual(issued);
    // Repeating the same input does not affect previously issued numbers either.
    addShort();
    expect(await snapshot()).toEqual(before);
  });

  const splitRequest = (window = "season") => parseRankingsSplitsRequest({
    entity: "skaters", season: String(SEASON), window, strength: "5v5", metric: "sax_percentage",
    position: "all", deployment: "all", as_of: DATE, min_gp: "1", min_toi: "300", limit: "50",
  });
  function markers(date: string, next: boolean) {
    db.tables.ranking_publications = completeRankingMarkers(SEASON, date, IDS.length).map(m => ({
      ...m, methodology_version: next && m.surface === "entity_metric_rankings" && m.window_size > 0
        ? "contextual_rankings_v3_short_shooting" : "contextual_rankings_v2",
    }));
  }
  const splitLast = async (w = "season") => {
    const response = await buildRankingsSplitsSurface(splitRequest(w));
    return response.rows.find(r => r.entity.id === LAST)!;
  };

  it("R4: same-edition season-selected L5/L10/L20 match the published table including rank and percentile", async () => {
    addShort();
    const published = await buildEntityMetricRankingRows({...request, windows: ["season", ...windows]}, undefined, {prospectiveShortShooting: true});
    db.tables.entity_metric_rankings = published.rows.map(row => ({...row, updated_at: DATE+"T06:00:00Z"}));
    markers(DATE, true);
    const splits = await splitLast();
    for (const w of windows) {
      const matrix = await buildPlayerMatrixSurface(await parsePlayerMatrixRequestWithResolvedTeam({
        entity:"skaters", season:String(SEASON), window:w, strength:"5v5", as_of:DATE,
        min_gp:"1", min_toi:"300", limit:"50", ranking_source:"entity_metric_rankings",
      }));
      const cell = matrix.rows.find(r=>r.entity.id===LAST)!.metrics.sax_percentage;
      expect(cell.rawValue).toBe(3);
      expect(splits.splits["window:"+w]).toMatchObject({value:cell.rawValue,rank:cell.rank,percentile:cell.percentile});
    }
    // Value and rank parity for the common invented cohort; actual live cohort is not read.
  });
  it.each([
    ["missing own edition, prior v3", "2026-11-15", true, 3],
    ["missing own edition, prior v2", "2026-11-15", false, null],
    ["old own edition v2 even after Sunday rewrite", DATE, false, null],
    ["no edition", null, false, null],
  ] as const)("R4: %s",async (_label,date,version,expected) => {
    addShort();
    if(date)markers(date,version);
    const beforeReads=db.calls.filter(c=>c.table==="ranking_publications").length;
    const row=await splitLast();
    expect(row.splits["window:last10"]?.value ?? null).toBe(expected);
    expect(db.calls.filter(c=>c.table==="ranking_publications").length-beforeReads).toBe(1);
  });
  it("R4: one shared cache uses complete edition dates, never a future or incomplete date, and expires",async()=>{
    const oldDate="2026-11-13", nextDate="2026-11-15";
    markers(oldDate,false);const old=[...db.tables.ranking_publications];
    markers(nextDate,true);const next=[...db.tables.ranking_publications];
    markers(DATE,false);db.tables.ranking_publications=[...old,...next,...db.tables.ranking_publications.slice(0,4)];
    const ctx={season:SEASON,asOfDate:DATE,strength:"5v5",window:"last10"} as const;
    const read=()=>db.calls.filter(c=>c.table==="ranking_publications").length;
    const before=read();
    const [a,b]=await Promise.all([loadShortShootingEditionPolicy(ctx,["sax_percentage"]),loadShortShootingEditionPolicy(ctx,["expected_shooting_percentage"])]);
    expect(read()-before).toBe(1);
    expect(a!(ctx,DATE)).toBe(true);expect(b!(ctx,oldDate)).toBe(false);
    expect(a!(ctx,"2026-11-12")).toBe(false);expect(a!({...ctx,strength:"ev"},DATE)).toBe(false);
    expect(a!({...ctx,season:20252026},DATE)).toBe(false);expect(a!({...ctx,windowScope:"cross_season"},DATE)).toBe(false);
    expect(await loadShortShootingEditionPolicy({...ctx,windowScope:"cross_season"},["sax_percentage"])).toBeUndefined();
    expect(await loadShortShootingEditionPolicy({...ctx,season:20252026},["sax_percentage"])).toBeUndefined();
    expect(await loadShortShootingEditionPolicy(ctx,["points_per_60"])).toBeUndefined();
    expect(read()-before).toBe(1);
    vi.setSystemTime(new Date("2026-11-17T12:00:16Z"));
    markers(DATE,false);
    const again=await loadShortShootingEditionPolicy(ctx,["sax_percentage"]);
    expect(read()-before).toBe(2);expect(again!(ctx,DATE)).toBe(false);
  });
  it("R4: typed Trending and deployment tiers opt into the same short-window rule, one shared read each",async()=>{
    addShort();markers(DATE,true);
    const q={entity:"skaters",season:String(SEASON),strength:"5v5",position:"all",deployment:"all",
      metrics:"sax_percentage",as_of:DATE,min_gp:"1",min_toi:"300",limit:"50"};
    const trending=await buildTrendingSurface(parseTrendingRequest(q));
    expect(trending.rows.find(r=>r.entity.id===LAST)?.metrics.find(m=>m.metricKey==="sax_percentage")?.last10?.value).toBe(3);
    expect(db.calls.filter(c=>c.table==="ranking_publications")).toHaveLength(1);
    clearContextualRankingsQueryCachesForTests();const reads=db.calls.filter(c=>c.table==="ranking_publications").length;
    const tiers=await buildDeploymentTiersSurface(parseDeploymentTiersRequest({...q,window:"last10"}));
    const bucket=tiers.sections.flatMap(s=>s.buckets);
    expect(bucket.reduce((sum,b)=>sum+(b.metricAverages.find(m=>m.metricKey==="sax_percentage")?.qualifiedCount??0),0)).toBe(IDS.length);
    expect(db.calls.filter(c=>c.table==="ranking_publications").length-reads).toBe(1);
  });
  it("R4: read failure keeps the old rule and still renders", async () => {
    addShort(); delete db.tables.ranking_publications;
    expect((await splitLast()).splits["window:last10"]?.value ?? null).toBeNull();
  });
  it.each([
    { counted: 0, goals: 0, ixg: 0, iff: 0 },
    { version: "unknown-version" },
    { gameIds: [999] },
    { unknown: 1, knownZero: 0 },
  ])("refuses invalid or unknown or zero-denominator evidence %j", async over => {
    addShort(over);
    // Use a genuinely all-proven-zero block when iff is zero.
    if (over.iff === 0) for (const w of windows) {
      const ev = support(LAST).windows[w].shootingEvidence;
      ev.knownZero = ev.appearances; ev.unknown = 0;
    }
    const next = (await build(true)).rows as Row[];
    for (const w of ["last_5","last_10","last_20"]) {
      expect(value(next,w,"expected_shooting_percentage")).toBeNull();
      expect(value(next,w,"sax_percentage")).toBeNull();
    }
  });

  it("a missing game cannot recover either short value", async () => {
    addShort({ knownZero: 0, unknown: 1 });
    const next = (await build(true)).rows as Row[];
    for (const w of ["last_5","last_10","last_20"]) {
      expect(value(next,w,"expected_shooting_percentage")).toBeNull();
      expect(value(next,w,"sax_percentage")).toBeNull();
    }
  });
});
