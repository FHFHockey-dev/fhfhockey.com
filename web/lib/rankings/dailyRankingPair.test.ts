import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "lib/supabase/database-generated.types";

import { createFakeSupabase, failClosedFetch, type FakeDb } from "./__acceptance__/fakeSupabase";
import { seedDailyRankingInput } from "./__acceptance__/dailyRankingInput";
import { prepareDailyRankingPair, publishDailyRankingPair } from "./dailyRankingPair";
import type { RankingPublicationReady } from "./publicationReadiness";
import { buildEntityMetricRankingRows } from "./entityMetricRankingWriter";
import { buildSkaterCompositeRatingRows } from "./skaterCompositeWriter";

const { manualFrom } = vi.hoisted(() => ({ manualFrom: vi.fn() }));
vi.mock("lib/supabase/server", () => ({ default: { from: manualFrom } }));

const season = 20262027;
const cutoffDate = "2026-11-16";
const idleDate = "2026-11-08";
const db: FakeDb = { tables: {}, calls: [] };
const memory = createFakeSupabase(db);
const client = memory as unknown as SupabaseClient<Database>;
const fetchSpy = vi.fn(failClosedFetch());

function ready(): RankingPublicationReady {
  return {
    status: "ready", cutoffDate, readyAt: cutoffDate + "T08:00:00.000Z", sourceDigest: "fixture",
    expectedPlayerIds: [1, 2, 3], expectedRollingSources: [1, 2, 3].map(playerId => {
      const date = playerId === 1 ? idleDate : cutoffDate;
      return { playerId, gameDate: date, gameId: playerId === 1 ? 2026020200 : 2026020250,
        updatedAt: date + "T06:00:00.000Z", supportUpdatedAt: date + "T06:00:00.000Z" };
    }),
  };
}

// The fake has no database functions. These stubs stand in for freeze/stage/publish: staging
// receipts land in the private table the composite writer reads. The publish RPC's atomicity and
// checks are proven against PostgreSQL in supabase/tests/rankings_atomic_pair.sh.
function stagingClient(from: (table: string) => any) {
  const markersAtPublish: number[] = [];
  let metrics = 0;
  const rpc = vi.fn(async (name: string, args: Record<string, any>) => {
    if (name === "freeze_ranking_pair") {
      metrics = args.p_metric_keys.length;
      return { data: { cohort: args.p_player_ids.length, metrics }, error: null };
    }
    if (name === "stage_ranking_pair_receipt") {
      db.tables.ranking_pair_stage_receipts.push({
        dispatch_id: args.p_dispatch, surface: args.p_surface, window_type: args.p_window_type,
        window_size: args.p_window_size, expected_rows: args.p_expected_rows, db_written_rows: args.p_db_written_rows,
        expected_entities: args.p_expected_entities, written_entities: args.p_written_entities,
      });
      return { data: null, error: null };
    }
    if (name === "publish_ranking_pair") {
      markersAtPublish.push(db.tables.ranking_publications.length);
      return { data: { published: args.p_date, priorCutoff: "2026-11-15", publishToken: "2026-11-17T13:46:30+00:00",
        cohort: 3, metrics, rankingRows: {}, compositeRows: 3 }, error: null };
    }
    throw new Error(`Unexpected RPC ${name}`);
  });
  return { client: { from, rpc } as unknown as SupabaseClient<Database>, rpc, markersAtPublish };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSpy);
  fetchSpy.mockClear();
  manualFrom.mockReset().mockImplementation(() => { throw new Error("Unexpected default client read"); });
  db.calls = [];
  db.tables = {
    wgo_skater_stats: [], rolling_player_game_metrics: [], rolling_player_metric_support_payloads: [],
    entity_metric_rankings: [], skater_composite_ratings: [], ranking_publications: [], ranking_pair_stage_receipts: [],
    players: [1, 2, 3].map(id => ({ id, fullName: "Skater " + id, position: "C" })),
    teams: [{ id: 22, abbreviation: "EDM" }, { id: 10, abbreviation: "TOR" }],
  };
  for (const src of ready().expectedRollingSources) {
    seedDailyRankingInput(db, season, src.playerId, src.gameDate, src.playerId, src.gameId);
  }
});

afterEach(() => { expect(fetchSpy).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

describe("daily paired Rankings", () => {
  it("prepares both full builds on one snapshot, preserves manual composite semantics, then publishes all five markers", async () => {
    const prepared = await prepareDailyRankingPair(client, season, ready());
    expect(prepared).toMatchObject({ cutoffDate, expectedPlayerCount: 3, expectedRankingRows: 204 });
    expect(db.calls.map(call => call.table).sort()).toEqual([
      "players", "rolling_player_game_metrics", "rolling_player_metric_support_payloads", "teams", "wgo_skater_stats",
    ]);
    expect(db.tables.ranking_publications).toEqual([]);
    expect(manualFrom).not.toHaveBeenCalled();
    // Old and new rows exercise both Results Luck exact-date provenance branches.
    manualFrom.mockImplementation(memory.from);
    const manualRankings = await buildEntityMetricRankingRows(prepared.rankings.request);
    const manual = await buildSkaterCompositeRatingRows(prepared.composites.request);
    expect(prepared.rankings.rows.map((row, index) => {
      if (row.window_type === "season" || !["expected_shooting_percentage", "sax_percentage"].includes(row.metric_key)) return row;
      const old = manualRankings.rows[index]!;
      expect(row.methodology_version).toBe("contextual_rankings_v3_short_shooting");
      const metadata = { ...(row.provenance as Record<string, unknown>) };
      expect(metadata.shortShootingEvidencePolicy).toBe("legacy_or_unavailable_no_new_value");
      delete metadata.shortShootingEvidencePolicy;
      metadata.methodologyVersion = old.methodology_version;
      return { ...row, methodology_version: old.methodology_version, provenance: metadata };
    })).toEqual(manualRankings.rows);
    expect(prepared.composites.rows).toEqual(manual.rows);
    manualFrom.mockReset().mockImplementation(() => { throw new Error("Unexpected default client read"); });
    const { client: atomic, rpc, markersAtPublish } = stagingClient(memory.from);
    const published = await publishDailyRankingPair(atomic, prepared, "fixture-claim");
    expect(published.rankings.dbWrittenRows).toBe(204);
    expect(published.composites.dbWrittenRows).toBe(3);
    expect(rpc.mock.calls.map(call => call[0])).toEqual(["freeze_ranking_pair",
      ...Array(5).fill("stage_ranking_pair_receipt"), "publish_ranking_pair"]);
    expect(rpc.mock.calls[0][1]).toEqual({ p_dispatch: "fixture-claim", p_player_ids: [1, 2, 3],
      p_metric_keys: prepared.metricKeys });
    expect(db.tables.ranking_pair_stage_receipts.map(row => [row.surface, row.window_type, row.db_written_rows]))
      .toEqual([...["season", "last_5", "last_10", "last_20"].map(w => ["entity_metric_rankings", w, 51]),
        ["skater_composite_ratings", "season", 3]]);
    // Staging never touched the public markers: the five are created only inside the publish RPC.
    expect(markersAtPublish).toEqual([0]);
    expect(db.tables.ranking_publications).toEqual([]);
    expect(rpc.mock.calls.at(-1)?.[1]).toEqual({ p_dispatch: "fixture-claim", p_season: season, p_date: cutoffDate });
    expect(manualFrom).not.toHaveBeenCalled();
  });

  it.each(["cohort", "rolling revision", "support revision", "missing source table", "no calculable metric"])(
    "refuses before writing on %s disagreement", async kind => {
      const readiness = ready();
      if (kind === "cohort") db.tables.wgo_skater_stats[0].player_id = 99;
      if (kind === "rolling revision") db.tables.rolling_player_game_metrics[0].updated_at = "2026-11-16T15:00:00Z";
      if (kind === "support revision") db.tables.rolling_player_metric_support_payloads[0].updated_at = "2026-11-16T15:00:00Z";
      if (kind === "missing source table") delete db.tables.rolling_player_metric_support_payloads;
      if (kind === "no calculable metric") {
        for (const row of db.tables.rolling_player_game_metrics) row.points_avg_season = null;
      }
      await expect(prepareDailyRankingPair(client, season, readiness)).rejects.toThrow();
      expect(db.tables.ranking_publications).toEqual([]);
      expect(db.tables.entity_metric_rankings).toEqual([]);
      expect(db.tables.skater_composite_ratings).toEqual([]);
    },
  );

  it("holds all writes when the Rankings build succeeds but season composites have no qualified score", async () => {
    for (const table of ["wgo_skater_stats", "rolling_player_game_metrics", "rolling_player_metric_support_payloads"]) {
      db.tables[table] = db.tables[table].filter(row => row.player_id !== 3);
    }
    const readiness = ready();
    await expect(prepareDailyRankingPair(client, season, { ...readiness, expectedPlayerIds: [1, 2],
      expectedRollingSources: readiness.expectedRollingSources.slice(0, 2),
    })).rejects.toThrow(/No complete, qualified MCM rows/);
    expect(db.tables.ranking_publications).toEqual([]);
    expect(db.tables.entity_metric_rankings).toEqual([]);
    expect(db.tables.skater_composite_ratings).toEqual([]);
  });

  it("stops on a short composite upsert with public markers untouched and no composite receipt or publish", async () => {
    const prepared = await prepareDailyRankingPair(client, season, ready());
    db.calls = [];
    const { client: interrupted, rpc } = stagingClient((table: string) => {
      const query = memory.from(table);
      if (table === "skater_composite_ratings") query.upsert = () => ({ count: 2, error: null });
      return query;
    });
    await expect(publishDailyRankingPair(interrupted, prepared, "fixture-claim"))
      .rejects.toThrow(/reported 2 written rows/);
    expect(db.calls.filter(call => call.table === "skater_composite_ratings")).toHaveLength(1);
    expect(db.tables.ranking_publications).toEqual([]);
    expect(db.tables.ranking_pair_stage_receipts).toHaveLength(4);
    expect(rpc.mock.calls.map(call => call[0])).not.toContain("publish_ranking_pair");
  });

  it.each(["error", "short count"])("makes no split, later-window or composite writes after a Rankings chunk %s", async failure => {
    const prepared = await prepareDailyRankingPair(client, season, ready());
    const writes: number[] = [];
    const { client: interrupted, rpc } = stagingClient((table: string) => {
      const query = memory.from(table);
      if (table === "entity_metric_rankings") {
        const write = query.upsert;
        query.upsert = (rows: Record<string, unknown>[], options: unknown) => {
          writes.push(rows.length);
          if (writes.length === 2) return failure === "error" ? { error: { message: "fixture failure" } } : { count: 0 };
          return write(rows, options);
        };
      }
      return query;
    });
    await expect(publishDailyRankingPair(interrupted, prepared, "fixture-claim")).rejects.toThrow();
    expect(writes).toEqual([51, 51]);
    expect(db.tables.ranking_publications).toEqual([]);
    expect(db.tables.ranking_pair_stage_receipts).toHaveLength(1);
    expect(db.tables.skater_composite_ratings).toEqual([]);
    expect(rpc.mock.calls.map(call => call[0])).not.toContain("publish_ranking_pair");
  });
});
