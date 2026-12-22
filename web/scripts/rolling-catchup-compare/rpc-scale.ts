/**
 * How long the catch-up's set-based RPCs take at production-like volume on a disposable local PostgreSQL 15: 700
 * skaters, a season of 75 dates plus 300 earlier ones each, and one night's 11,200 new input rows. Each
 * call sets its own 30 s statement timeout and should stay far below even the API's default 8 s. Local numbers, not hosted latency.
 *   npx vite-node --config vitest.config.mts scripts/rolling-catchup-compare/rpc-scale.ts
 */
import { randomUUID } from "node:crypto";
import { openGates } from "../../lib/rollingCatchup/__fixtures__/world";
import { CATCHUP_MIGRATIONS, migrationSql, startCluster } from "../../lib/rollingCatchup/__fixtures__/localDatabase";

const SEASON = 20262027;
async function main() {
  const cluster = await startCluster();
  try {
    const db = await cluster.database({ catchup: false });
    const owner = await db.connect("postgres");
    await owner.query(`insert into seasons values (20262027, now(), '2026-10-01', '2027-06-30', '2027-04-15', 82), (20242025, now(), '2024-10-01', '2025-06-30', '2025-04-15', 82);
      insert into teams (id, name, abbreviation) select g, 'T' || g, 'T' || g from generate_series(1, 32) g;
      insert into players (id, "firstName", "lastName", "fullName", position, "birthDate", "heightInCentimeters", "weightInKilograms", team_id) select 8470000 + g, 'a', 'b', 'c', 'C', '2000-01-01', 180, 90, g % 32 + 1 from generate_series(1, 700) g;
      insert into games (id, date, "seasonId", type, "homeTeamId", "awayTeamId") select 2026020000 + d * 16 + g, date '2026-10-07' + d, 20262027, 2, g * 2 + 1, g * 2 + 2 from generate_series(0, 75) d, generate_series(0, 15) g;
      insert into games (id, date, "seasonId", type, "homeTeamId", "awayTeamId") select 2024020000 + d * 16 + g, date '2024-10-07' + d, 20242025, 2, g * 2 + 1, g * 2 + 2 from generate_series(0, 299) d, generate_series(0, 15) g;`);
    const night = "2026-12-21";
    const wgo = (range: string) => `insert into wgo_skater_stats (player_id, player_name, date, game_id, season_id, team_abbrev, games_played, goals, shots, toi_per_game)
      select 8470000 + p, 'x', g.date, g.id, g."seasonId", 'T1', 1, p % 3, p % 6, 900 from generate_series(1, 700) p join games g on (p % 32 + 1) in (g."homeTeamId", g."awayTeamId") where ${range}`;
    await owner.query(wgo(`g.date < '${night}'`));
    const { rows: tables } = await owner.query("select relname as name from pg_class where relname like 'nst\\_gamelog\\_%' and relkind = 'r'");
    const nst = (name: string, range: string) => `insert into public."${name}" (id, player_id, date_scraped, season) select (select coalesce(max(id), 0) from public."${name}") + row_number() over (), player_id, date, season_id from wgo_skater_stats where ${range}`;
    for (const { name } of tables) await owner.query(nst(name, "true"));
    const strengths = "unnest(array['all','ev','5v5','pp','pk']) s";
    await owner.query(`insert into rolling_player_game_metrics (player_id, game_date, game_id, season, team_id, strength_state) select player_id, date, game_id, season_id, player_id % 32 + 1, s from wgo_skater_stats, ${strengths} where date >= '2026-09-01';
      insert into rolling_player_metric_support_payloads (player_id, game_date, game_id, season, team_id, strength_state, updated_at) select player_id, game_date, game_id, season, team_id, strength_state, updated_at from rolling_player_game_metrics;
      update rolling_player_metric_support_payloads set support_payload = (select jsonb_object_agg('field_' || g, md5(g::text || player_id)) from generate_series(1, 120) g) where player_id < 8470030`);
    for (const name of CATCHUP_MIGRATIONS) await owner.query(migrationSql(name));
    await openGates(db);
    const admin = await db.connect("supabase_admin");
    await admin.query("vacuum analyze");
    const out: { step: string; ms: number; answer: string }[] = [];
    const time = async (step: string, text: string, values: unknown[] = []) => {
      const started = performance.now();
      const { rows } = await owner.query(text, values);
      out.push({ step, ms: Math.round(performance.now() - started), answer: JSON.stringify(rows[0] ?? {}).slice(0, 110) });
      return rows[0];
    };
    await time("seed 700 skaters", "select rolling_catchup.seed($1, 'scale') as r", [SEASON]);
    await owner.query("select rolling_catchup.set_mode('write', 'scale')");
    await owner.query(wgo(`g.date = '${night}'`));
    for (const { name } of tables) await owner.query(nst(name, `date = '${night}'`));
    const run = randomUUID();
    await time("begin tick", "select public.rolling_catchup_begin_tick($1, 'write', $2, 240, 'x', 'y')->>'started' as r", [run, SEASON]);
    for (let more = true, index = 1; more; index += 1) {
      const row = await time(`consume 1,500 changes, call ${index}`, "select public.rolling_catchup_consume_changes($1, $2, 1500) as r", [run, SEASON]);
      more = row.r.more;
    }
    await time("claim 8 units with their fingerprints", "select jsonb_array_length(public.rolling_catchup_claim($1, $2, 8, 60)->'units') as r", [run, SEASON]);
    await time("status", "select public.rolling_catchup_status($1)->>'unresolved' as r", [SEASON]);
    // As after a drained seed: every served date has its recorded stamps.
    await owner.query("insert into rolling_catchup.input_fingerprints select 'output', o.player_id, $1, o.game_date, o.fp from rolling_catchup.output_stamps($1, '2026-09-01', '2026-12-31') o", [SEASON]);
    await admin.query("vacuum analyze");
    await time("compare all served stamps with the last commit", "select public.rolling_catchup_check_outputs($1, $2) as r", [run, SEASON]);
    await owner.query("update rolling_catchup.settings set acknowledged_ticks = -1"); // forces a reconciliation
    await time("reconcile: arm and compare all teams", "select public.rolling_catchup_sweep($1, $2, 25) as r", [run, SEASON]);
    await time("reconcile: compare 25 players", "select public.rolling_catchup_sweep($1, $2, 25) as r", [run, SEASON]);
    await time("reconcile: compare 25 more", "select public.rolling_catchup_sweep($1, $2, 25) as r", [run, SEASON]);
    await owner.query("update games set date = date where false; update games set \"homeTeamId\" = \"awayTeamId\", \"awayTeamId\" = \"homeTeamId\" where date = '2026-11-01'");
    await time("consume 16 changed team games", "select public.rolling_catchup_consume_changes($1, $2, 1500) as r", [run, SEASON]);
    console.table(out);
    const slowest = Math.max(...out.map((row) => row.ms));
    console.log(`slowest call ${slowest} ms, API default timeout 8000 ms, own timeout 30000 ms`);
    await owner.end(); await admin.end();
  } finally { await cluster.stop(); }
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
