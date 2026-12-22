// A prepared local world: the fixture season, its rolling rows, both catch-up migrations applied on top of populated
// tables, open gates, and a way to run real ticks through the REST shim with the real producer.
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { computePlayerRows } from "../compute";
import type { CatchupMode, QueueCounts, TickResult } from "../contract";
import { createCatchupStore, type RpcClient } from "../store";
import { runCatchupTick, type TickOptions } from "../tick";
import { LAST_SERVED, seedFixtureSeason, SEASON } from "./fixtureSeason";
import { CATCHUP_MIGRATIONS, migrationSql, startCluster, type LocalCluster, type LocalDatabase } from "./localDatabase";
import { loadProducer, quietProducerLogs } from "./producer";
import { readPairs, rebuildFromEmpty, comparePairs, type PairDifference, type PairSnapshot } from "./reference";
import { startRestShim, stopRealServer, type RestShim } from "./restShim";

export const BLOCKING_STAGES = ["core_entity_freshness", "upstream_skater_sources", "contextual_builders", "rolling_player_recompute",
  "projection_input_ingest", "projection_relationship_build", "projection_derived_build", "projection_execution"];
type Producer = Awaited<ReturnType<typeof loadProducer>>;

export type Lab = { cluster: LocalCluster; shim: RestShim; producer: Producer; stop(): Promise<void> };
export async function openLab(): Promise<Lab> {
  const cluster = await startCluster();
  const placeholder = await cluster.database({ catchup: false });
  const shim = await startRestShim(placeholder);
  const producer = await loadProducer(shim.url);
  return { cluster, shim, producer, stop: async () => { await shim.close(); await cluster.stop(); } };
}

/** Rolling rows rebuilt from the fixture, migrations applied, gates open. Not seeded; mode is off. */
export async function prepareInstalled(lab: Lab, stampTriggers: boolean): Promise<string> {
  const db = await lab.cluster.database({ catchup: false });
  lab.shim.database = db;
  await seedFixtureSeason(db.owner);
  await rebuildFromEmpty(lab.producer, db.owner);
  if (stampTriggers) await db.owner.query(migrationSql("20261207100000_rolling_stamp_integrity.sql"));
  for (const migration of CATCHUP_MIGRATIONS) await db.owner.query(migrationSql(migration));
  // Stand-ins for published FORGE output: the catch-up must leave them byte-identical (E-8).
  await db.owner.query(`create table public.forge_runs (run_id int primary key, as_of_date date, status text, updated_at timestamptz);
    insert into public.forge_runs select g, date '2026-11-01' + g, 'succeeded', now() from generate_series(1, 5) g;
    create table public.forge_player_projections (run_id int, player_id bigint, proj jsonb);
    insert into public.forge_player_projections select g, 8470000 + p, jsonb_build_object('goals', p / 7.0) from generate_series(1, 5) g, generate_series(1, 25) p;`);
  await openGates(db);
  await stopRealServer(db);
  return lab.cluster.freeze(db);
}

export async function openGates(db: LocalDatabase): Promise<void> {
  await db.owner.query(`insert into public.projection_pipeline_state (pipeline_key, scope_key, operation_key, status)
    select 'rolling_forge_pipeline', 'daily_incremental:' || (now() at time zone 'UTC')::date, s, 'complete' from unnest($1::text[]) s on conflict do nothing`, [BLOCKING_STAGES]);
  await serve(db, LAST_SERVED);
}

/** Marks a Rankings date served, as publish_ranking_pair leaves its five markers. */
export async function serve(db: LocalDatabase, date: string): Promise<void> {
  const client = await db.connect("postgres");
  try {
    await client.query("begin; select set_config('rankings.pair_marker_writer', 'atomic', true)");
    await client.query(`insert into public.ranking_publications (surface, season_id, snapshot_date, strength_state, window_type, window_size, peer_group_type, peer_group_key, min_gp, min_toi_seconds,
        methodology_version, status, expected_rows, db_written_rows, expected_entities, written_entities, started_at, completed_at)
      select s, $1, $2, '5v5', w, n, 'all_skaters', 'all', 1, 300, 'fixture', 'complete', 25, 25, 25, 25, t, t from (values
        ('entity_metric_rankings', 'season', 0, timestamptz '2026-12-01'), ('entity_metric_rankings', 'last_5', 5, '2026-12-01'), ('entity_metric_rankings', 'last_10', 10, '2026-12-01'),
        ('entity_metric_rankings', 'last_20', 20, '2026-12-01'), ('skater_composite_ratings', 'season', 0, '2026-12-02')) v(s, w, n, t)`, [SEASON, date]);
    await client.query("commit");
  } finally { await client.end(); }
}

export type World = {
  db: LocalDatabase;
  tick(options?: Partial<TickOptions>): Promise<TickResult>;
  /** Ticks until the queue is caught up or nothing moves; returns every tick. */
  drain(options?: Partial<TickOptions>, limit?: number): Promise<TickResult[]>;
  nextDay(): Promise<void>;
  setMode(mode: "off" | CatchupMode): Promise<void>;
  seed(): Promise<void>;
  status(): Promise<QueueCounts>;
  sql<T = any>(text: string, values?: unknown[]): Promise<T[]>;
  pairs(where?: string): Promise<PairSnapshot>;
  /** Difference between the stored served rows and a rebuild from empty on today's inputs. Destroys the stored rows. */
  differenceFromRebuild(): Promise<PairDifference>;
  close(): Promise<void>;
};

export const SERVED = `season = ${SEASON} and game_date <= '${LAST_SERVED}'`;

export async function openWorld(lab: Lab, frozen: string): Promise<World> {
  const db = await lab.cluster.clone(frozen);
  lab.shim.database = db;
  lab.shim.before = lab.shim.after = null;
  lab.shim.requests.length = 0;
  const client = createClient(lab.shim.url, "local-test-key", { auth: { persistSession: false } }) as unknown as RpcClient;
  const sql = async <T,>(text: string, values: unknown[] = []) => (await db.owner.query(text, values)).rows as T[];
  const world: World = {
    db, sql,
    async tick(options = {}) {
      const runId = options.runId ?? randomUUID();
      const restore = quietProducerLogs();
      try {
        return await runCatchupTick({ runId, mode: "write", season: SEASON, gitSha: "a".repeat(40), closureSha256: "b".repeat(64), hardStopAt: Date.now() + 3_600_000,
          store: createCatchupStore(client, runId, SEASON), compute: (request) => computePlayerRows(lab.producer, request), ...options });
      } finally { restore(); }
    },
    async drain(options = {}, limit = 8) {
      const ticks: TickResult[] = [];
      for (let index = 0; index < limit; index += 1) {
        ticks.push(await world.tick(options));
        if (ticks.at(-1)!.error || ticks.at(-1)!.telemetry.caughtUp || ticks.at(-1)!.telemetry.runnableExhausted) break;
      }
      return ticks;
    },
    async nextDay() {
      await sql("update rolling_catchup.ticks set tick_day = tick_day - 1");
      await sql("update rolling_catchup.sweeps set day = day - 1");
      await sql("update rolling_catchup.units set error_day = error_day - 1");
    },
    async setMode(mode) { await sql("select rolling_catchup.set_mode($1, 'test')", [mode]); },
    async seed() { await sql("select rolling_catchup.seed($1, 'test')", [SEASON]); },
    async status() { return (await sql<{ c: QueueCounts }>("select rolling_catchup.counts($1, (now() at time zone 'UTC')::date) as c", [SEASON]))[0].c; },
    pairs: (where = SERVED) => readPairs(db.owner, where),
    async differenceFromRebuild() {
      const actual = await world.pairs();
      const restore = quietProducerLogs();
      try { await rebuildFromEmpty(lab.producer, db.owner, SEASON); } finally { restore(); }
      return comparePairs(actual, await world.pairs());
    },
    async close() { lab.shim.before = lab.shim.after = null; await stopRealServer(db); await db.drop(); },
  };
  return world;
}

/** Installed, then seeded and drained in write mode, then a day later: the state every scenario starts from. */
export async function prepareSettled(lab: Lab, installed: string): Promise<string> {
  const world = await openWorld(lab, installed);
  await world.seed();
  await world.setMode("write");
  const ticks = await world.drain();
  const status = await world.status();
  if (status.unresolved !== status.by_state.deferred_k1 || status.coverage.status !== "complete") throw new Error(`The seed did not settle: ${JSON.stringify({ status, last: ticks.at(-1) })}`);
  await world.nextDay();
  await stopRealServer(world.db);
  return lab.cluster.freeze(world.db);
}
