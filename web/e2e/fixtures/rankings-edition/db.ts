import { completeRankingMarkers, createFakeSupabase, type FakeDb } from "lib/rankings/__acceptance__/fakeSupabase";
import { getDefaultMatrixMetricColumns } from "lib/rankings/matrixMetricRegistry";

export const OLDEST = "2026-12-19", OLD = "2026-12-20", NEW = "2026-12-21";
const STALE_LAST_5 = "2026-12-10";
const SEASON = 20262027;
const IDS = Array.from({ length: 24 }, (_, index) => index + 1);
const METRICS = getDefaultMatrixMetricColumns({ strength: "5v5" }).map((column) => column.metricKey as string);
// Skater 7 leads OLDEST, 1 leads OLD and 24 leads NEW.
const value = (id: number, date: string) =>
  date === NEW ? id : date === OLD ? 100 - id : (id * 7) % 25;

const db: FakeDb = { tables: {}, calls: [] };
const real = createFakeSupabase(db);
let changing: string[] = [];

const fixtureClient = {
  from: (table: string) => real.from(table),
  rpc: (name: string, args: Parameters<typeof real.rpc>[1]) => {
    // Each Matrix build asks this once, after it has read the order and named its edition.
    // While editions are changing, that one is withdrawn and the other put back.
    if (changing.includes(args.p_through)) {
      withdraw(args.p_through);
      changing.filter((date) => date !== args.p_through).forEach(restore);
    }
    return real.rpc(name, args);
  },
};
export default fixtureClient;

const composites = (date: string, window: [string, number], score: (id: number) => number) => IDS.map((id) => ({
  player_id: id, season_id: SEASON, snapshot_date: date, window_type: window[0], window_size: window[1], strength_state: "5v5",
  peer_group_type: "all_skaters", peer_group_key: "all_skaters", mcm_score: score(id), beast_tier: null,
  offense_rating_overall: score(id), defense_rating_overall: score(id), results_luck_index: 0,
  updated_at: `${date}T12:00:00Z`, methodology_version: "fixture",
}));

export function publish(date: string) {
  db.tables.entity_metric_rankings.push(...([["season", 0], ["last_5", 5]] as const).flatMap(([window_type, window_size]) =>
    METRICS.flatMap((metric_key) => IDS.map((id) => ({
      entity_type: "skater", season_id: SEASON, snapshot_date: date, window_type, window_size, strength_state: "5v5",
      metric_key, peer_group_type: "all_skaters", peer_group_key: "all", entity_id: id, team_id: 22,
      position_group: id % 2 ? "forward" : "defense", deployment_bucket: "L1", raw_value: value(id, date),
      raw_rank: null, percentile: null, qualified_peer_count: null, minimum_sample_met: true, sample_confidence: "high",
      games_played: 30, toi_seconds: 30_000, tags: [], explanation_items: [], updated_at: `${date}T12:00:00Z`,
    })))));
  db.tables.skater_composite_ratings.push(...composites(date, ["season", 0], (id) => value(id, date)));
  db.tables.ranking_publications.push(...completeRankingMarkers(SEASON, date, IDS.length));
}

/** What rollback_ranking_pair does: all five markers go back to "writing". */
export function withdraw(date: string) {
  db.tables.ranking_publications = db.tables.ranking_publications.map((marker) =>
    marker.snapshot_date === date ? { ...marker, status: "writing", completed_at: null } : marker);
}

function restore(date: string) {
  db.tables.ranking_publications = [
    ...db.tables.ranking_publications.filter((marker) => marker.snapshot_date !== date),
    ...completeRankingMarkers(SEASON, date, IDS.length),
  ];
}

/** Until the next call, no build that starts from one of these dates can finish on it. */
export function changeDuringBuilds(dates: string[]) {
  changing = dates;
}

export function reset(dates: string[]) {
  changing = [];
  db.calls = [];
  db.tables = {
    entity_metric_rankings: [], skater_composite_ratings: [], ranking_publications: [],
    rolling_player_game_metrics: [], rolling_player_metric_support_payloads: [], games: [],
    teams: [{ id: 22, abbreviation: "EDM", name: "Edmonton Oilers" }],
    players: IDS.map((id) => ({ id, fullName: `Skater ${id}`, position: "C", team_id: 22, image_url: null })),
  };
  dates.forEach(publish);
  // Last-5 composites from an earlier date, complete on their own but in no edition.
  db.tables.skater_composite_ratings.push(...composites(STALE_LAST_5, ["last_5", 5], () => 43.2));
  db.tables.ranking_publications.push({
    ...completeRankingMarkers(SEASON, STALE_LAST_5, IDS.length).at(-1)!, window_type: "last_5", window_size: 5,
  });
}

reset([OLD]);
