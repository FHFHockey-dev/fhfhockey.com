// What Matrix, Comparison and the side snapshot return when a publication lands around
// their reads. Made-up skaters; the real readers run on the in-memory Supabase stand-in.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completeRankingMarkers, failClosedFetch, type FakeDb } from "./fakeSupabase";

const db = vi.hoisted(() => ({ tables: {}, calls: [] }) as FakeDb);
const hook = vi.hoisted(() => ({ before: null as null | ((name: string) => void) }));
vi.mock("lib/supabase/server", async () => {
  const { createFakeSupabase } = await import("./fakeSupabase");
  const real = createFakeSupabase(db);
  return { default: {
    from: (table: string) => { hook.before?.(table); return real.from(table); },
    rpc: (name: string, args: never) => { hook.before?.("rpc:" + name); return real.rpc(name, args); },
  } };
});
import { buildContextualRankingComparisonSurface } from "../comparison";
import { buildContextualRankingSnapshotSurface } from "../snapshot";
import { clearEntityMetricRankingReaderCachesForTests } from "../entityMetricRankingReader";
import { getDefaultMatrixMetricColumns } from "../matrixMetricRegistry";
import { buildPlayerMatrixSurface, clearPlayerMatrixSurfaceCachesForTests, parsePlayerMatrixRequest } from "../playerMatrix";
import { clearContextualRankingsQueryCachesForTests } from "../rankingQueries";

const SEASON = 20262027, OLD = "2026-12-20", NEW = "2026-12-21", T0 = Date.parse("2026-12-22T13:46:30.000Z");
const IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const METRICS = getDefaultMatrixMetricColumns({ strength: "5v5" }).map((c) => c.metricKey as string);
// OLD ranks skater 1 first; NEW reverses the order, so every value names its edition.
const value = (id: number, date: string) => (date === NEW ? id : 100 - id);
const WINDOWS = [["season", 0], ["last_5", 5]] as const;
const rowsFor = (date: string) => WINDOWS.flatMap(([window_type, window_size]) => METRICS.flatMap((metric_key) => IDS.map((id) => ({
  entity_type: "skater", season_id: SEASON, snapshot_date: date, window_type, window_size, strength_state: "5v5",
  metric_key, peer_group_type: "all_skaters", peer_group_key: "all", entity_id: id, team_id: 22, position_group: id % 2 ? "forward" : "defense",
  deployment_bucket: "L1", raw_value: value(id, date), raw_rank: null, percentile: null, qualified_peer_count: null,
  minimum_sample_met: true, sample_confidence: "high", games_played: 30, toi_seconds: 30_000, tags: [], explanation_items: [],
  updated_at: date + "T12:00:00.000Z" }))));
const compositesFor = (date: string) => IDS.map((id) => ({
  player_id: id, season_id: SEASON, snapshot_date: date, window_type: "season", window_size: 0, strength_state: "5v5",
  peer_group_type: "all_skaters", peer_group_key: "all_skaters", mcm_score: value(id, date), beast_tier: null,
  offense_rating_overall: value(id, date), defense_rating_overall: value(id, date), results_luck_index: 0,
  updated_at: date + "T12:00:00.000Z", methodology_version: "test" }));
const stageNew = () => { db.tables.entity_metric_rankings.push(...rowsFor(NEW)); db.tables.skater_composite_ratings.push(...compositesFor(NEW)); };
const flipMarkers = (only?: number[]) => {
  const five = completeRankingMarkers(SEASON, NEW, IDS.length);
  db.tables.ranking_publications.push(...(only ? five.filter((_, i) => only.includes(i)) : five));
};
// What rollback_ranking_pair does: all five markers go back to "writing". New objects, because
// the reader may still remember the old ones.
const withdraw = (date: string) => {
  db.tables.ranking_publications = db.tables.ranking_publications.map((marker) =>
    marker.snapshot_date === date ? { ...marker, status: "writing", completed_at: null } : marker);
};
const at = (ms: number) => vi.setSystemTime(T0 + ms);
const otherInstance = () => { clearPlayerMatrixSurfaceCachesForTests(); clearContextualRankingsQueryCachesForTests(); clearEntityMetricRankingReaderCachesForTests(); };
const BASE = { entity: "skaters", season: String(SEASON), window: "season", strength: "5v5", min_gp: "1", min_toi: "300",
  sort_metric: "points_per_60", sort_direction: "desc", ranking_source: "entity_metric_rankings" };
const matrix = (extra: Record<string, string> = {}) => buildPlayerMatrixSurface(parsePlayerMatrixRequest({ ...BASE, page: "1", page_size: "10", ...extra }));
const compare = (ids = "1,2", extra: Record<string, string> = {}) =>
  buildContextualRankingComparisonSurface({ ...BASE, ...extra, player_ids: ids });
type Matrix = Awaited<ReturnType<typeof matrix>>;
const seen = (m: Matrix) => ({
  label: m.meta.snapshotDate, order: m.rows.map((r) => r.entity.id),
  composites: [...new Set(m.rows.map((r) => r.composite?.snapshotDate ?? "none"))],
  cells: [...new Set(m.rows.flatMap((r) => Object.values(r.metrics).map((c) => c.snapshotDate)).filter(Boolean))].sort(),
  sortRankTopRow: m.rows[0].sort.rank, cellRankTopRow: m.rows[0].metrics.points_per_60.rank,
});
const oneEdition = (m: Matrix, date: string) => {
  const s = seen(m);
  // Composite cells also carry a date, so `cells` covers them too.
  expect([s.label, s.composites, s.cells]).toEqual([date, [date], [date]]);
  expect(s.order[0]).toBe(date === NEW ? 12 : 1);
};

beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  vi.stubGlobal("fetch", vi.fn(failClosedFetch()));
  db.calls = []; hook.before = null;
  db.tables = { entity_metric_rankings: rowsFor(OLD), skater_composite_ratings: compositesFor(OLD),
    ranking_publications: completeRankingMarkers(SEASON, OLD, IDS.length), rolling_player_game_metrics: [],
    rolling_player_metric_support_payloads: [], games: [], teams: [{ id: 22, abbreviation: "EDM", name: "Edmonton Oilers" }],
    players: IDS.map((id) => ({ id, fullName: `Skater ${id}`, position: "C", team_id: 22, image_url: null })) };
  otherInstance();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const PIN = { as_of_date: OLD };
const publish = () => { stageNew(); flipMarkers(); };
const snapshot = (id: number, extra: Record<string, string> = {}) =>
  buildContextualRankingSnapshotSurface({ ...BASE, entity: "skaters", player_id: String(id), ...extra });

describe("one Matrix build", () => {
  it.each([["the 30 s memory holds", 0], ["the 30 s memory runs out at that read", 31_000]])(
    "is one edition wherever the publication lands: %s", async (_name, jump) => {
      const clean = structuredClone(db.tables);
      const landing = async (at_read: number) => {
        db.tables = structuredClone(clean); otherInstance(); at(0);
        let reads = 0;
        hook.before = () => { if (reads++ === at_read) { publish(); at(1000 + jump); } };
        const m = await matrix(); hook.before = null;
        return { m, reads };
      };
      const { reads } = await landing(Number.MAX_SAFE_INTEGER);
      expect(reads).toBeGreaterThan(8);
      const served = new Set<string>();
      for (let read = 0; read < reads; read += 1) {
        const { m } = await landing(read);
        oneEdition(m, m.meta.snapshotDate!); expect(m.meta.editionDate).toBe(m.meta.snapshotDate);
        served.add(m.meta.snapshotDate!);
      }
      expect([...served].sort()).toEqual([OLD, NEW]);
    });
  it("keeps the old edition when the memory runs out between ordering and cells", async () => {
    await matrix({ page: "2" }); at(10_000); publish(); at(29_500);
    hook.before = (name) => { if (name.startsWith("rpc:")) at(30_500); };
    const m = await matrix(); oneEdition(m, OLD);
    expect([m.rows[0].sort.rank, m.rows[0].metrics.points_per_60.rank]).toEqual([1, 1]);
    hook.before = null; at(59_600); oneEdition(await matrix(), NEW);
  });
});

describe("an edition withdrawn during a build", () => {
  const whole = (body: unknown, edition: string | undefined) => {
    const dates = new Set([...JSON.stringify(body).matchAll(/"snapshotDate":"([^"]+)"/g)].map((match) => match[1]));
    expect([...dates]).toEqual([edition]);
  };
  const builds: Record<string, () => Promise<{ body: unknown; edition?: string }>> = {
    "Matrix": async () => { const m = await matrix(); return { body: m, edition: m.meta.editionDate }; },
    "Matrix that names the edition": async () => { const m = await matrix({ as_of_date: NEW }); return { body: m, edition: m.meta.editionDate }; },
    "Matrix by a composite, forwards": async () => { const m = await matrix({ sort_metric: "offense_rating", position: "F" }); return { body: m, edition: m.meta.editionDate }; },
    "last-5 Matrix": async () => { const m = await matrix({ window: "last5" }); return { body: m, edition: m.meta.editionDate }; },
    "Comparison": async () => { const c = await compare("1,2,12"); return { body: c, edition: c.source?.editionDate }; },
    "snapshot": async () => { const side = await snapshot(12); return { body: side, edition: side.source?.editionDate }; },
  };
  it.each(Object.keys(builds).flatMap((name) => [[name, "holds", 0], [name, "runs out", 31_000]] as const))(
    "never gives a mixed answer, whichever read it lands before: %s, memory %s", async (name, _memory, jump) => {
      publish(); const clean = structuredClone(db.tables);
      const landing = async (at_read: number) => {
        db.tables = structuredClone(clean); otherInstance(); at(0); let reads = 0;
        hook.before = () => { if (reads++ === at_read) { withdraw(NEW); at(1000 + jump); } };
        const built = await builds[name](); hook.before = null; return { ...built, reads };
      };
      const { reads } = await landing(Number.MAX_SAFE_INTEGER); expect(reads).toBeGreaterThan(8);
      const served = new Set<string | undefined>();
      for (let read = 0; read < reads; read += 1) { const { body, edition } = await landing(read); whole(body, edition); served.add(edition); }
      expect([...served].sort()).toEqual([OLD, NEW]);
    });
  it("rebuilds from fresh markers when this server still remembers the withdrawn edition", async () => {
    publish(); oneEdition(await matrix(), NEW); withdraw(NEW); at(5_000);
    oneEdition(await matrix({ page_size: "25" }), OLD);
  });
  it("fails when the edition changes again during the rebuild, and remembers neither attempt", async () => {
    const oldest = "2026-12-19";
    db.tables.entity_metric_rankings.push(...rowsFor(oldest)); db.tables.skater_composite_ratings.push(...compositesFor(oldest));
    db.tables.ranking_publications.push(...completeRankingMarkers(SEASON, oldest, IDS.length)); publish();
    const left = [NEW, OLD]; let builds_started = 0;
    hook.before = (name) => { if (name.startsWith("rpc:")) { builds_started += 1; const date = left.shift(); if (date) withdraw(date); } };
    await expect(matrix()).rejects.toThrow("The rankings edition changed while the Matrix was being built.");
    expect(builds_started).toBe(2); hook.before = null; clearEntityMetricRankingReaderCachesForTests(); oneEdition(await matrix(), oldest);
  });
  it("does not retry other failures", async () => {
    let calls = 0; hook.before = (name) => { if (name.startsWith("rpc:")) { calls += 1; throw new Error("database down"); } };
    await expect(matrix()).rejects.toThrow("database down"); expect(calls).toBe(1);
  });
  it("leaves out last-5 composites from another date, and keeps a never-published metric blank", async () => {
    db.tables.skater_composite_ratings.push(...compositesFor("2026-12-10").map((row) => ({ ...row, window_type: "last_5", window_size: 5 })));
    db.tables.ranking_publications.push({ ...completeRankingMarkers(SEASON, "2026-12-10", IDS.length).at(-1)!, window_type: "last_5", window_size: 5 });
    const five = await matrix({ window: "last5" }); whole(five, OLD); expect(five.rows[0].composite).toBeNull();
    db.tables.entity_metric_rankings = db.tables.entity_metric_rankings.filter((row) => row.metric_key !== "goals_per_60"); otherInstance();
    const m = await matrix(); oneEdition(m, OLD); expect(m.rows[0].metrics.goals_per_60.rawValue).toBeNull();
  });
});

describe("requests that name the page's edition", () => {
  it("stay on it after a publication, on any server, for paging, filters, Comparison and the snapshot", async () => {
    const one = await matrix(); publish(); at(31_000);
    for (const sameServer of [true, false]) {
      if (!sameServer) otherInstance();
      const two = await matrix({ page: "2", ...PIN });
      expect([...seen(one).order, ...seen(two).order]).toEqual(IDS);
      expect(two.meta).toMatchObject({ editionDate: OLD, newerEditionDate: NEW });
      for (const extra of [{ position: "F" }, { team: "22" }, { sort_metric: "offense_rating" }, { sort_direction: "asc" },
        { sort_metric: "goals_per_60" }, { window: "last5" }, { search: "Skater 3" }] as Record<string, string>[]) {
        const m = await matrix({ ...extra, ...PIN }); const s = seen(m);
        expect([extra, m.meta.editionDate, s.label, s.cells]).toEqual([extra, OLD, OLD, [OLD]]);
      }
      const compared = await compare("1,2,12", PIN);
      expect(compared.source).toMatchObject({ editionDate: OLD, snapshotDate: OLD });
      expect(compared.subjects.map((x) => (x.row as Matrix["rows"][number]).metrics.points_per_60.rank)).toEqual([1, 2, 12]);
      const side = await snapshot(12, PIN);
      expect(side.source).toMatchObject({ editionDate: OLD, snapshotDate: OLD });
      expect((side.row as Matrix["rows"][number]).metrics.points_per_60.rank).toBe(12);
    }
  });
  it("reports no newer edition when there is none, or when the request named no date", async () => {
    expect((await matrix(PIN)).meta).not.toHaveProperty("newerEditionDate");
    publish(); otherInstance(); expect((await matrix()).meta).not.toHaveProperty("newerEditionDate");
  });
  it("reach an edition dated today on a server that still remembers the older one as newest", async () => {
    oneEdition(await matrix(), OLD);
    const today = "2026-12-22";
    db.tables.entity_metric_rankings.push(...rowsFor(today)); db.tables.skater_composite_ratings.push(...compositesFor(today));
    db.tables.ranking_publications.push(...completeRankingMarkers(SEASON, today, IDS.length)); at(5_000);
    expect((await matrix({ page: "2" })).meta.editionDate).toBe(OLD);
    expect((await matrix({ as_of_date: today })).meta.editionDate).toBe(today);
  });
  it("show that a withdrawn edition was replaced whole", async () => {
    publish(); expect((await matrix()).meta.editionDate).toBe(NEW);
    db.tables.ranking_publications.at(-1)!.status = "writing"; otherInstance();
    const m = await matrix({ as_of_date: NEW }); oneEdition(m, OLD); expect(m.meta.editionDate).toBe(OLD);
  });
});

describe("history without markers", () => {
  it("names no edition", async () => {
    db.tables.ranking_publications = []; const m = await matrix();
    expect(m.meta.snapshotDate).toBe(OLD); expect(m.meta).not.toHaveProperty("editionDate");
    expect((await compare()).source).not.toHaveProperty("editionDate");
  });
});

describe("markers", () => {
  it("F: every incomplete set of the five markers keeps the old edition whole", async () => {
    stageNew(); const older = [...db.tables.ranking_publications]; 
    for (let mask = 0; mask < 31; mask += 1) {
      db.tables.ranking_publications = [...older]; flipMarkers([0, 1, 2, 3, 4].filter((i) => mask & (1 << i))); otherInstance();
      oneEdition(await matrix(), OLD); expect((await compare()).source?.snapshotDate).toBe(OLD);
    }
  });
  it("G: all five, a fifth left at 'writing', and nothing newer", async () => {
    oneEdition(await matrix(), OLD); expect((await compare()).source?.snapshotDate).toBe(OLD);
    stageNew(); flipMarkers(); otherInstance(); oneEdition(await matrix(), NEW);
    db.tables.ranking_publications.at(-1)!.status = "writing"; otherInstance(); oneEdition(await matrix(), OLD);
  });
});
