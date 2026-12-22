/**
 * Added latency per ingestion statement from the change-capture triggers, on a disposable local PostgreSQL 15.
 * The same PostgREST-shaped statement runs with the triggers disabled and enabled, alternating, on tables filled to
 * about a season of rows. Local numbers: they show the added share of work, not hosted latency.
 *   npx vite-node --config vitest.config.mts scripts/rolling-catchup-compare/capture-latency.ts [rounds]
 */
import type { Client } from "pg";
import { startCluster } from "../../lib/rollingCatchup/__fixtures__/localDatabase";

const rounds = Number(process.argv.at(-1)) || 15;
const PLAYERS = 700;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)];

async function fill(db: Client) {
  await db.query(`insert into seasons values (20262027, now(), '2026-10-01', '2027-06-30', '2027-04-15', 82) on conflict do nothing;
    insert into teams (id, name, abbreviation) select g, 'T' || g, 'T' || g from generate_series(1, 32) g;
    insert into players (id, "firstName", "lastName", "fullName", position, "birthDate", "heightInCentimeters", "weightInKilograms", team_id)
      select 8470000 + g, 'a', 'b', 'c', 'C', '2000-01-01', 180, 90, g % 32 + 1 from generate_series(1, ${PLAYERS}) g;
    insert into games (id, date, "seasonId", type, "homeTeamId", "awayTeamId") select 2026020000 + g, date '2026-10-07' + g / 8, 20262027, 2, g % 32 + 1, (g + 7) % 32 + 1 from generate_series(1, 1312) g;`);
  await db.query(`insert into wgo_skater_stats (player_id, player_name, date, game_id, season_id, team_abbrev, games_played, goals, shots, points, toi_per_game)
    select 8470000 + p, 'x', date '2026-10-07' + d, 2026020000 + d + 1, 20262027, 'T1', 1, p % 3, p % 6, p % 4, 900 + p from generate_series(1, ${PLAYERS}) p, generate_series(0, 74) d`);
  const { rows } = await db.query("select table_name, columns from rolling_catchup.watched_tables where table_name like 'nst%'");
  for (const { table_name: table, columns } of rows as { table_name: string; columns: string[] }[]) {
    const values = columns.filter((column) => !["id", "player_id", "date_scraped", "season"].includes(column));
    await db.query(`insert into public."${table}" (id, player_id, date_scraped, season, ${values}) select (p - 1) * 75 + d + 1, 8470000 + p, date '2026-10-07' + d, 20262027, ${values.map((_, index) => `(p + d + ${index}) % 20`)}
      from generate_series(1, ${PLAYERS}) p, generate_series(0, 74) d`);
  }
  await db.query(`insert into "lineCombinations" ("gameId", "teamId", forwards, defensemen, goalies) select id, "homeTeamId", array(select 8470000 + g from generate_series(1, 12) g), array(select 8470000 + g from generate_series(13, 18) g), array[1] from games;
    insert into "powerPlayCombinations" ("gameId", "playerId", unit, "PPTOI") select g.id, 8470000 + p, 1, 60 from games g, generate_series(1, 20) p`);
  await db.query("truncate rolling_catchup.change_log");
}

async function main() {
  const cluster = await startCluster();
  try {
    const database = await cluster.database({ catchup: "capture" });
    const owner = await database.connect("postgres");
    await fill(owner);
    await owner.end();
    const admin = await database.connect("supabase_admin");
    await admin.query("vacuum analyze");
    const writer = await database.connect("authenticator");
    await writer.query("set role service_role");
    const upsert = (table: string, conflict: string, columns: string[]) => `insert into public."${table}" (${columns.map((c) => `"${c}"`)}) select ${columns.map((c) => `"${c}"`)} from json_populate_recordset(null::public."${table}", $1::json) on conflict (${conflict}) do update set ${columns.map((c) => `"${c}" = excluded."${c}"`)}`;
    const keep: Record<string, string[]> = Object.fromEntries((await admin.query("select table_name, columns from rolling_catchup.watched_tables")).rows.map((row) => [row.table_name, row.columns]));
    const load = async (table: string, where: string) => (await admin.query(`select coalesce(json_agg(t), '[]') as rows from (select * from public."${table}" where ${where}) t`)).rows[0].rows as Record<string, unknown>[];
    const cases: { name: string; table: string; conflict: string; where: string; column: string; insert?: boolean }[] = [
      { name: "job 9 WGO chunk, 500 rows", table: "wgo_skater_stats", conflict: "player_id, date", where: "date = '2026-12-01' order by player_id limit 500", column: "shots" },
      { name: "WGO single row (fetchWGOskaterStats)", table: "wgo_skater_stats", conflict: "player_id, date", where: "date = '2026-12-01' order by player_id limit 1", column: "shots" },
      { name: "NST counts table for a date, 700 rows", table: "nst_gamelog_as_counts", conflict: "player_id, date_scraped", where: "date_scraped = '2026-12-01'", column: "shots" },
      { name: "NST on-ice table for a date, 700 rows", table: "nst_gamelog_as_counts_oi", conflict: "player_id, date_scraped", where: "date_scraped = '2026-12-01'", column: "cf" },
      { name: "NST rates table for a date, 700 rows", table: "nst_gamelog_as_rates", conflict: "player_id, date_scraped", where: "date_scraped = '2026-12-01'", column: "toi_per_gp" },
      { name: "NST single-row retry", table: "nst_gamelog_as_counts", conflict: "player_id, date_scraped", where: "date_scraped = '2026-12-01' order by player_id limit 1", column: "shots" },
      { name: "games season upsert, 1,312 rows", table: "games", conflict: "id", where: "true", column: "awayTeamId" },
      { name: "players upsert, 700 rows", table: "players", conflict: "id", where: "true", column: "team_id" },
      { name: "one line combination", table: "lineCombinations", conflict: '"gameId", "teamId"', where: '"gameId" = 2026020005', column: "" },
      { name: "PP rows of one game, 20 rows", table: "powerPlayCombinations", conflict: '"gameId", "playerId"', where: '"gameId" = 2026020005', column: "unit" },
    ];
    const out: Record<string, unknown>[] = [];
    for (const item of cases) {
      const base = await load(item.table, item.where);
      const id = item.table === "games" || item.table === "players" || !keep[item.table].includes("id") ? [] : ["id"];
      const columns = [...new Set([...keep[item.table].filter((column) => column !== "id" || item.table === "games" || item.table === "players"), ...(item.table === "wgo_skater_stats" ? ["player_name"] : []),
        ...(item.table === "games" ? ["startTime", "created_at"] : []), ...(item.table === "players" ? ["firstName", "lastName", "fullName", "birthDate", "heightInCentimeters", "weightInKilograms"] : [])])].filter((column) => !id.includes(column) || column !== "id");
      const text = upsert(item.table, item.conflict, columns);
      const variants = [0, 1].map((variant) => JSON.stringify(base.map((row) => item.column === "" ? { ...row, forwards: [...(row.forwards as number[]).slice(variant), 5] }
        : { ...row, [item.column]: item.column === "team_id" || item.column === "awayTeamId" ? (Number(row[item.column]) + variant * 1) % 32 + 1 : Number(row[item.column] ?? 0) + 1 + variant })));
      const time = async (payload: string) => { const started = process.hrtime.bigint(); await writer.query(text, [payload]); return Number(process.hrtime.bigint() - started) / 1e6; };
      const measured: Record<string, number[]> = { offSame: [], onSame: [], offChanged: [], onChanged: [] };
      await writer.query(text, [variants[1]]);
      for (let round = 0; round < rounds; round += 1) for (const mode of round % 2 ? ["on", "off"] : ["off", "on"]) {
        await admin.query(`alter table public."${item.table}" ${mode === "on" ? "enable" : "disable"} trigger user`);
        measured[`${mode}Changed`].push(await time(variants[0]));
        measured[`${mode}Same`].push(await time(variants[0]));
        measured[`${mode}Changed`].push(await time(variants[1]));
        measured[`${mode}Same`].push(await time(variants[1]));
      }
      await admin.query(`alter table public."${item.table}" enable trigger user`);
      // Transaction ids used by one statement: 1 for the import, plus one per subtransaction that writes.
      const xids = async (payload: string) => { const read = async () => Number((await admin.query("select pg_snapshot_xmax(pg_current_snapshot())::text as x")).rows[0].x); const before = await read(); await writer.query(text, [payload]); return await read() - before; };
      out.push({ statement: item.name, rows: base.length, "identical off/on ms": `${median(measured.offSame).toFixed(1)} / ${median(measured.onSame).toFixed(1)}`,
        "identical added": +(median(measured.onSame) - median(measured.offSame)).toFixed(1), "changed off/on ms": `${median(measured.offChanged).toFixed(1)} / ${median(measured.onChanged).toFixed(1)}`,
        "changed added": +(median(measured.onChanged) - median(measured.offChanged)).toFixed(1), "p95 on changed": +p95(measured.onChanged).toFixed(1), "xids identical": await xids(variants[1]), "xids changed": await xids(variants[0]) });
      await admin.query("truncate rolling_catchup.change_log");
    }
    console.table(out);
    console.log(JSON.stringify({ rounds, samplesPerMode: rounds * 2, results: out }));
    await writer.end(); await admin.end();
  } finally { await cluster.stop(); }
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
