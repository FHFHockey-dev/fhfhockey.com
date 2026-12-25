// Disposable PostgreSQL 15 for the rolling catch-up tests: Unix socket only, a temp dir, removed on stop.
// Tables come from the checked-in production baseline and the real later migrations, never from a hosted project.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Pool } from "pg";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "../../../..");
export const MIGRATIONS = join(REPO_ROOT, "supabase/migrations");
const PG_BIN = process.env.ROLLING_CATCHUP_PG_BIN ?? "/opt/homebrew/opt/postgresql@15/bin";
const PORT = 5432;

/** The production major version (supabase/config.toml). Without a local PostgreSQL 15 the database suites are skipped. */
export const hasLocalPostgres = existsSync(join(PG_BIN, "postgres"));

export const NST_TABLES = ["as", "es", "5v5", "pp", "pk"].flatMap((strength) =>
  ["counts", "rates", "counts_oi"].map((kind) => `nst_gamelog_${strength}_${kind}`));
export const INPUT_TABLES = ["wgo_skater_stats", ...NST_TABLES, "games", "players", "lineCombinations",
  "powerPlayCombinations", "pp_team_game_clock"];

const BASELINE_TABLES = ["seasons", "teams", "games", "players", "wgo_skater_stats", ...NST_TABLES, "lineCombinations",
  "powerPlayCombinations", "rolling_player_game_metrics", "rolling_player_metric_support_payloads", "cron_job_audit",
  "entity_metric_rankings", "skater_composite_ratings"];

const readMigration = (name: string) => readFileSync(join(MIGRATIONS, name), "utf8");

/** Baseline DDL for the tables above: columns, ids, keys, indexes, foreign keys between them, RLS and grants. */
function baselineSchema(): string {
  const text = readMigration("20260716112908_production_schema_baseline.sql");
  const statements = text.split(/;\n/).map((part) => part.replace(/^--.*$/gm, "").trim()).filter(Boolean);
  const named = new Set(BASELINE_TABLES);
  const tableOf = (raw: string | undefined) => raw?.replace(/"/g, "");
  const out: string[] = [];
  const late: string[] = [];
  for (const sql of statements) {
    if (/^CREATE TYPE public\."NHL_Position_Code"/.test(sql)) out.push(sql);
    let match = /^CREATE TABLE public\.("?[\w]+"?) \(/.exec(sql);
    if (match) { if (named.has(tableOf(match[1])!)) out.push(sql); continue; }
    match = /^CREATE SEQUENCE public\.("?[\w]+"?)_id_seq/.exec(sql);
    if (match) { if (named.has(tableOf(match[1])!)) out.push(sql); continue; }
    match = /^ALTER TABLE (?:ONLY )?public\.("?[\w]+"?)[\s\n]/.exec(sql);
    if (match) {
      if (!named.has(tableOf(match[1])!)) continue;
      const reference = /REFERENCES public\.("?[\w]+"?)\(/.exec(sql);
      if (reference) { if (named.has(tableOf(reference[1])!)) late.push(sql); continue; }
      if (/ATTACH PARTITION|REPLICA IDENTITY/.test(sql)) continue;
      out.push(sql);
      continue;
    }
    match = /^CREATE (?:UNIQUE )?INDEX \S+ ON (?:ONLY )?public\.("?[\w]+"?) /.exec(sql);
    if (match) { if (named.has(tableOf(match[1])!) && !/immutable_unaccent|gin_trgm|EXTENSIONS/i.test(sql)) out.push(sql); continue; }
    match = /^GRANT [\w, ]+ ON TABLE public\.("?[\w]+"?) TO /.exec(sql);
    if (match && named.has(tableOf(match[1])!)) out.push(sql);
    match = /^GRANT [\w, ]+ ON SEQUENCE public\."?([\w]+)_id_seq"? TO /.exec(sql);
    if (match && named.has(match[1])) late.push(sql);
    // Baseline default privileges are the worst case for a new object: everything granted to every API role.
    if (/^ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public/.test(sql)) out.push(sql);
  }
  return [...out, ...late].join(";\n") + ";\n";
}

/** projection_pipeline_state alone: its migration also creates the unrelated projection-input tables. */
function pipelineStateSchema(): string {
  const text = readMigration("20260720105524_add_projection_materialization_transactions.sql");
  const table = /create table public\.projection_pipeline_state \([\s\S]*?\n\);/.exec(text);
  const rest = [/create index projection_pipeline_state_lease_idx[\s\S]*?;/, /alter table public\.projection_pipeline_state\s+enable row level security;/,
    /alter table public\.projection_pipeline_state\s+force row level security;/, /revoke all on table public\.projection_pipeline_state[\s\S]*?;/,
    /grant select, insert, update on table public\.projection_pipeline_state[\s\S]*?;/].map((pattern) => pattern.exec(text)?.[0]);
  if (!table || rest.some((part) => !part)) throw new Error("projection_pipeline_state DDL was not found");
  return [table[0], ...rest].join("\n");
}

export type LocalCluster = {
  /** A new database cloned from the prepared template. `stampTriggers` adds 20261207100000, whose hosted state is unknown (G3). */
  database(options?: { stampTriggers?: boolean; catchup?: boolean | "capture" }): Promise<LocalDatabase>;
  /** Freezes a prepared database so later ones can be cloned from it in milliseconds. */
  freeze(database: LocalDatabase): Promise<string>;
  clone(frozen: string): Promise<LocalDatabase>;
  stop(): Promise<void>;
};

export type LocalDatabase = {
  name: string;
  /** Directory of the cluster's Unix socket. */
  socket: string;
  /** Superuser-free owner role `postgres`, as migrations run. */
  owner: Pool;
  /** Login role the REST shim uses; it can only SET ROLE to the API roles. */
  authenticator: Pool;
  connect(user?: "postgres" | "authenticator" | "supabase_admin"): Promise<Client>;
  drop(): Promise<void>;
};

export const CATCHUP_MIGRATIONS = [
  "20261222100000_rolling_catchup_change_capture.sql",
  "20261225100000_rolling_catchup_rates_columns.sql", // installed before the queue
  "20261222110000_rolling_catchup_queue.sql",
];

export async function startCluster(): Promise<LocalCluster> {
  const dir = mkdtempSync(join(tmpdir(), "rcu-"));
  const data = join(dir, "data");
  const socket = join(dir, "s");
  mkdirSync(socket);
  const env = { PATH: process.env.PATH ?? "", LC_ALL: "C", TZ: "UTC" } as unknown as NodeJS.ProcessEnv;
  const run = (tool: string, args: string[]) => execFileSync(join(PG_BIN, tool), args, { env, stdio: "pipe" });
  const pools = new Set<Pool>();
  try {
    run("initdb", ["-D", data, "-U", "supabase_admin", "-A", "trust", "--no-sync", "--locale=C", "-E", "UTF8"]);
    run("pg_ctl", ["-D", data, "-l", join(dir, "log"), "-w", "-o",
      `-p ${PORT} -k ${socket} -c listen_addresses= -c fsync=off -c max_connections=200 -c shared_buffers=256MB`, "start"]);
    const client = async (user: string, database: string) => {
      const connection = new Client({ host: socket, port: PORT, user, database });
      connection.on("error", () => undefined); // the cluster stops underneath any client a test left open
      await connection.connect();
      return connection;
    };
    const admin = await client("supabase_admin", "postgres");
    // Hosted Supabase: postgres is not a superuser, but bypasses RLS and may create roles and databases.
    await admin.query(`create role postgres login createdb createrole bypassrls;
      create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;
      grant anon, authenticated, service_role to postgres;`);
    await admin.query("create database base owner postgres");
    const base = await client("supabase_admin", "base");
    await base.query("alter schema public owner to postgres; grant usage on schema public to anon, authenticated, service_role;");
    await base.end();
    const owner = await client("postgres", "base");
    await owner.query(baselineSchema());
    await owner.query(pipelineStateSchema());
    for (const name of [
      "20260716112909_add_line_combinations_source_provenance.sql",
      "20261021185034_drop_rolling_metric_columns.sql",
      "20261029184950_preserve_wgo_skater_on_ice_goals.sql",
      "20261113180000_games_game_state.sql",
      "20261113220000_pp_team_game_clock.sql",
      "20261115210000_ranking_publications.sql",
      "20261118160000_rankings_daily_dispatch.sql",
      "20261201150000_rankings_atomic_pair_publication.sql",
    ]) await owner.query(migrationSql(name)).catch((error) => { throw new Error(`${name}: ${error.message}`); });
    await owner.end();

    const templates = new Map<string, Promise<string>>();
    const template = (stampTriggers: boolean, catchup: boolean | "capture") => {
      const name = `tpl_${stampTriggers ? "stamp" : "plain"}_${catchup === "capture" ? "capture" : catchup ? "catchup" : "bare"}`;
      if (!templates.has(name)) templates.set(name, (async () => {
        await admin.query(`create database ${name} template base owner postgres`);
        const connection = await client("postgres", name);
        if (stampTriggers) await connection.query(migrationSql("20261207100000_rolling_stamp_integrity.sql"));
        if (catchup) for (const migration of catchup === "capture" ? CATCHUP_MIGRATIONS.slice(0, 2) : CATCHUP_MIGRATIONS) await connection.query(migrationSql(migration));
        await connection.end();
        return name;
      })());
      return templates.get(name)!;
    };
    let counter = 0;
    const open = (name: string): LocalDatabase => {
      const pool = (user: string) => {
        const created = new Pool({ host: socket, port: PORT, user, database: name, max: 12 });
        created.on("error", () => undefined);
        pools.add(created);
        return created;
      };
      const database: LocalDatabase = {
        name, socket, owner: pool("postgres"), authenticator: pool("authenticator"),
        connect: (user = "postgres") => client(user, name),
        async drop() {
          await closePools(database);
          await admin.query(`drop database ${name} with (force)`);
        },
      };
      return database;
    };
    const closePools = async (database: LocalDatabase) => {
      for (const item of [database.owner, database.authenticator]) if (pools.delete(item)) await item.end();
    };
    const create = async (source: string) => {
      const name = `t${++counter}`;
      await admin.query(`create database ${name} template ${source} owner postgres`);
      return open(name);
    };
    return {
      database: async ({ stampTriggers = false, catchup = true } = {}) => create(await template(stampTriggers, catchup)),
      async freeze(database) { await closePools(database); return database.name; },
      clone: create,
      async stop() {
        await Promise.all([...pools].map((pool) => pool.end().catch(() => undefined)));
        await admin.end().catch(() => undefined);
        try { run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]); } finally { rmSync(dir, { recursive: true, force: true }); }
      },
    };
  } catch (error) {
    try { run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]); } catch { /* it never started */ }
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Migration text as one simple-protocol batch: psql-only lines do not appear in this repository's migrations. */
export function migrationSql(name: string): string {
  const found = existsSync(join(MIGRATIONS, name)) ? name : resolveByVersion(name);
  return readMigration(found);
}

function resolveByVersion(name: string): string {
  const version = name.slice(0, 14);
  const listing = execFileSync("/bin/ls", [MIGRATIONS], { encoding: "utf8" }).split("\n");
  const match = listing.find((entry) => entry.startsWith(version));
  if (!match) throw new Error(`No migration ${version}`);
  return match;
}
