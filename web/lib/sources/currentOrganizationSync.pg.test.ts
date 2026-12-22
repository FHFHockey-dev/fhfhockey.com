// @vitest-environment node
// RSO S2: the real sync_current_canonical_organizations migration on real PostgreSQL, opt-in
// (CANONICAL_SYNC_TEST_PG_BIN=<postgres bin dir>; on macOS also LC_ALL=C LANG=C, or the postmaster refuses to start). The seed has the shape of production's Dec 9 refresh (T2b read):
// 810 players on the latest refresh (108 trades, 23 inactive + 5 prospect activations, 2 without an identity, 672
// unchanged) and 540 older current rows (466 never stamped, 74 stamped before the refresh). The unstamped rows are the
// case the first outcome read (T2) misclassified. The alias guard is the real fence writer, and the call runs as
// production's PostgREST runs it: service_role, statement_timeout 8 s from authenticator, no lock_timeout.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { currentOrganizationReceipt } from "./currentOrganizationSync";

const pgBin = process.env.CANONICAL_SYNC_TEST_PG_BIN;
const migration = new URL("../../../supabase/migrations/20261212000000_current_canonical_organization_sync.sql", import.meta.url).pathname;
let directory = "";
let started = false;
const run = (program: string, args: string[], input?: string) => execFileSync(join(pgBin!, program), args,
  { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
const psql = (sql: string) => run("psql", ["-Xqt", "-A", "-v", "ON_ERROR_STOP=1", "-h", directory, "-d", "postgres", "-U", "postgres"], sql).trim();

// Production's columns and constraints that the function touches (from the hosted schema), plus the real alias guard
// (migration 20261204194448, identities only).
const SCHEMA = `
create table public.teams (id smallint primary key, name text not null);
create table public.players (id bigint primary key, "fullName" text);
create table public.rosters ("playerId" bigint, "seasonId" bigint, "teamId" smallint, is_current boolean, official_seen_at timestamptz,
  unique ("playerId", "seasonId", "teamId"));
create unique index rosters_one_current_team_per_player_season on public.rosters ("playerId", "seasonId") where is_current;
create table public.fhfh_player_identities (id bigint primary key, nhl_player_id bigint references public.players(id),
  canonical_name text not null, current_nhl_team_id smallint references public.teams(id), current_organization_name text,
  current_organization_type text not null default 'unknown', lifecycle_status text not null default 'review_required',
  verification_status text not null default 'review_required', merged_into_id bigint references public.fhfh_player_identities(id),
  source_provenance jsonb not null default '{}', updated_at timestamptz not null default now());
create unique index on public.fhfh_player_identities (nhl_player_id) where nhl_player_id is not null;
create table public.fhfh_player_organization_history (id bigserial primary key, fhfh_player_id bigint not null references public.fhfh_player_identities(id),
  nhl_team_id smallint, organization_name text not null, organization_type text not null, effective_from date, effective_to date,
  is_current boolean not null default false, source text not null, source_confidence numeric(5,4), source_provenance jsonb not null default '{}');
create unique index on public.fhfh_player_organization_history (fhfh_player_id, source) where is_current;
create table public.player_alias_review_dependencies (table_name text primary key, filter_keys text[] not null);
insert into public.player_alias_review_dependencies values ('fhfh_player_identities', '{id,nhl_player_id}');
create function public.alias_review_lock_key(t text, k text, v text) returns bigint language sql immutable parallel safe set search_path = '' as
  $$ select hashtextextended(jsonb_build_array('alias-review:evidence', t, k, v)::text, 0) $$;
create function public.alias_review_fence_writer() returns trigger language plpgsql security definer set search_path = '' as $$
declare keys text[]; old_row jsonb; new_row jsonb; lock_id bigint;
begin
  select filter_keys into keys from public.player_alias_review_dependencies where table_name = tg_table_name;
  if tg_op <> 'INSERT' then old_row := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then new_row := to_jsonb(new); end if;
  for lock_id in select distinct public.alias_review_lock_key(tg_table_name, key, r->>key) from unnest(keys) k(key)
    cross join (values (old_row), (new_row)) vals(r) where r ? key order by 1
  loop perform pg_advisory_xact_lock_shared(lock_id); end loop;
  if tg_op = 'DELETE' then return old; end if; return new;
end $$;
create trigger alias_review_guard_write before insert or update or delete on public.fhfh_player_identities
  for each row execute function public.alias_review_fence_writer();
create table public.games (id bigint primary key, "homeTeamId" smallint not null, "awayTeamId" smallint not null);
create table public.forge_runs (run_id uuid primary key default gen_random_uuid(), status text not null, metrics jsonb not null default '{}', updated_at timestamptz not null default now());
create table public.forge_game_update_queue (game_id bigint primary key, status text not null, lease_expires_at timestamptz);
create role anon nologin; create role authenticated nologin; create role service_role nologin;
grant usage on schema public to anon, authenticated, service_role;
`;

const TEAMS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 28, 29, 30, 52, 54, 55, 68];
const observedAt = new Date(Date.now() - 3600e3).toISOString();
type Seed = { latest: { id: number; teamId: number }[]; staleIds: number[]; moves: Map<number, number>; activations: number[]; sql: string };

function productionShapedSeed(): Seed {
  const players: number[] = [], identities: string[] = [], history: string[] = [], rosters: string[] = [];
  const latest: { id: number; teamId: number }[] = [], staleIds: number[] = [], moves = new Map<number, number>(), activations: number[] = [];
  let nhl = 8_400_000, identity = 100_000;
  const team = (k: number) => TEAMS[k % TEAMS.length];
  const add = (life: string | null, from: number | null, to: number, stamp: "latest" | "old" | null) => {
    nhl += 1; players.push(nhl);
    if (life) {
      identity += 1;
      identities.push(`(${identity},${nhl},'P${nhl}',${from ?? "null"},${from ? `'Team ${from}'` : "null"},'${from ? "nhl" : "unknown"}','${life}','verified')`);
      if (life === "active_nhl" && from) history.push(`(${identity},${from},'Team ${from}','nhl','2026-10-01',true,'official_nhl_current_roster')`);
    }
    const seen = stamp === "latest" ? "$1" : stamp === "old" ? "$1::timestamptz - interval '10 days'" : "null";
    rosters.push(`(${nhl},20262027,${to},true,${seen.replace("$1", `'${observedAt}'`)})`);
    if (stamp === "latest") latest.push({ id: nhl, teamId: to }); else staleIds.push(nhl);
    return nhl;
  };
  for (let k = 0; k < 108; k++) moves.set(add("active_nhl", team(k), team(k + 1), "latest"), team(k + 1));
  for (let k = 0; k < 28; k++) activations.push(add(k < 23 ? "inactive" : "active_prospect", null, team(k), "latest"));
  for (let k = 0; k < 2; k++) add(null, null, team(k), "latest");
  for (let k = 0; k < 672; k++) add("active_nhl", team(k), team(k), "latest");
  // 540 older current rows: identities the catalog skips (the T2 gap) and active players on stale teams.
  for (let k = 0; k < 540; k++) {
    const life = k < 33 ? null : k < 215 ? "inactive" : k < 294 ? "active_prospect" : "active_nhl";
    add(life, life === "active_nhl" ? team(k + 5) : null, team(k), k < 466 ? null : "old");
  }
  const sql = [
    `insert into public.teams values ${TEAMS.map((t) => `(${t},'Team ${t}')`).join(",")};`,
    `insert into public.players(id) values ${players.map((p) => `(${p})`).join(",")};`,
    `insert into public.fhfh_player_identities(id, nhl_player_id, canonical_name, current_nhl_team_id, current_organization_name,
      current_organization_type, lifecycle_status, verification_status) values ${identities.join(",")};`,
    `insert into public.fhfh_player_organization_history(fhfh_player_id, nhl_team_id, organization_name, organization_type,
      effective_from, is_current, source) values ${history.join(",")};`,
    `insert into public.rosters("playerId", "seasonId", "teamId", is_current, official_seen_at) values ${rosters.join(",")};`,
  ].join("\n");
  return { latest, staleIds, moves, activations, sql };
}

const syncCall = (latest: Seed["latest"], at = observedAt) => {
  const receipt = currentOrganizationReceipt({ seasonId: 20262027, observedAt: at, complete: true,
    players: latest.map((p) => ({ ...p, teamName: `Team ${p.teamId}`, teamAbbreviation: "TST" })) });
  return `select public.sync_current_canonical_organizations('${receipt.serialized.replace(/'/g, "''")}', '${receipt.receiptHash}')::text;`;
};
let seed: Seed;
let call = "";
const STATE = `select md5(string_agg(t::text, '|' order by t::text)) from (select to_jsonb(i) - 'updated_at' t from public.fhfh_player_identities i
  union all select to_jsonb(h) - 'id' from public.fhfh_player_organization_history h) s`;
const asProduction = (sql: string) => psql(`set statement_timeout = '8s'; set lock_timeout = 0; set role service_role; ${sql}`);

beforeAll(() => {
  if (!pgBin) return;
  directory = mkdtempSync(join(process.env.CANONICAL_SYNC_TEST_PG_DIR ?? "/tmp", "s2-"));
  run("initdb", ["-D", join(directory, "data"), "-U", "postgres", "--auth=trust", "--no-locale", "--encoding=UTF8"]);
  run("pg_ctl", ["-D", join(directory, "data"), "-l", join(directory, "log"), "-o", `-k ${directory} -c listen_addresses=''`, "-w", "start"]);
  started = true;
  seed = productionShapedSeed();
  psql(SCHEMA);
  psql(readFileSync(migration, "utf8"));
  psql(seed.sql);
  call = syncCall(seed.latest);
}, 60_000);

afterAll(() => {
  if (started) run("pg_ctl", ["-D", join(directory, "data"), "-m", "immediate", "-w", "stop"]);
  if (directory) rmSync(directory, { force: true, recursive: true });
});

it.skipIf(!pgBin)("a confirm holding an identity key makes the sync give up quickly with no writes, so FORGE is not held back", async () => {
  const before = psql(STATE);
  const held = [...seed.moves.keys()][0];
  const lock = `select pg_advisory_xact_lock(public.alias_review_lock_key('fhfh_player_identities', 'nhl_player_id', '${held}'))`;
  const holder = new Promise<void>((resolve) => {
    const child = spawn(join(pgBin!, "psql"), ["-Xq", "-h", directory, "-d", "postgres", "-U", "postgres",
      "-c", `begin; ${lock}; select pg_sleep(3); commit;`]);
    child.on("exit", () => resolve());
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(() => asProduction(call)).toThrow(/canceling statement due to lock timeout/);
  await holder;
  expect(psql(STATE)).toBe(before);
}, 30_000);

it.skipIf(!pgBin)("refuses a refresh whose team page came back empty or cut short, though the caller says complete", () => {
  const before = psql(STATE);
  const team = seed.latest.filter((p) => p.teamId === TEAMS[0]);
  for (const kept of [0, 10]) {
    const partial = seed.latest.filter((p) => !team.slice(kept).includes(p));
    expect(partial.length).toBeGreaterThan(600);
    expect(() => asProduction(syncCall(partial))).toThrow(/CANONICAL_SYNC_TEAMS_INCOMPLETE/);
  }
  expect(psql(STATE)).toBe(before);
});

it.skipIf(!pgBin)("a run that waited behind another re-checks memberships and refuses a team the roster no longer shows", async () => {
  const [id, team] = [...seed.moves][0];
  const row = (t: number) => `update public.rosters set "teamId" = ${t} where "playerId" = ${id}`;
  const before = psql(STATE);
  const holder = new Promise<void>((resolve) => {
    const child = spawn(join(pgBin!, "psql"), ["-Xq", "-h", directory, "-d", "postgres", "-U", "postgres", "-c",
      `begin; select pg_advisory_xact_lock(hashtext('public.sync_current_canonical_organizations')); select pg_sleep(2); ${row(68)}; commit;`]);
    child.on("exit", () => resolve());
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(() => asProduction(call)).toThrow(/CANONICAL_SYNC_MEMBERSHIP_MISMATCH/);
  await holder;
  expect(psql(STATE)).toBe(before);
  psql(row(team));
}, 30_000);

it.skipIf(!pgBin)("defers players whose game FORGE is forecasting, and applies them once the run is over", () => {
  const before = psql(STATE);
  const forge = (sql: string) => `begin; insert into public.games values (1, ${TEAMS[1]}, ${TEAMS[2]}); ${sql}; ${call} rollback;`;
  const queued = "insert into public.forge_game_update_queue values (1, 'running', now() + interval '3 minutes')";
  const run = `insert into public.forge_runs(status, metrics) values ('running', '{"execution_scope":{"requested_game_ids":[1]}}')`;
  const changing = seed.latest.filter((p) => (seed.moves.has(p.id) || seed.activations.includes(p.id)) && [TEAMS[1], TEAMS[2]].includes(p.teamId));
  for (const active of [queued, run]) {
    const result = JSON.parse(psql(forge(active)));
    const deferred = result.skipped.filter((s: { reason: string }) => s.reason === "forge_run_active").map((s: { nhlPlayerId: number }) => s.nhlPlayerId);
    expect(deferred).toEqual(changing.map((p) => p.id).sort((a, b) => a - b));
    expect(result.changedIds).toHaveLength(136 - changing.length);
  }
  expect(psql(STATE)).toBe(before);
});

it.skipIf(!pgBin)("production-shaped refresh: activates and moves only latest-refresh players, never the unstamped ones", () => {
  const staleBefore = psql(`select md5(string_agg(to_jsonb(i)::text, '|' order by i.id)) from public.fhfh_player_identities i
    where i.nhl_player_id in (${seed.staleIds.join(",")})`);
  const result = JSON.parse(asProduction(call));
  expect(result.players).toBe(810);
  expect(result.changedIds).toHaveLength(136);
  expect(result.unchanged).toBe(672);
  expect(result.skipped.map((s: { reason: string }) => s.reason)).toEqual(["no_identity", "no_identity"]);
  const moved = psql(`select count(*) from public.fhfh_player_identities where lifecycle_status = 'active_nhl' and
    (nhl_player_id, current_nhl_team_id) in (${[...seed.moves].map(([id, to]) => `(${id},${to})`).join(",")})`);
  expect(moved).toBe("108");
  expect(psql(`select count(*) from public.fhfh_player_identities where lifecycle_status = 'active_nhl'
    and nhl_player_id in (${seed.activations.join(",")})`)).toBe("28");
  expect(psql(`select count(*) filter (where is_current), count(*) filter (where not is_current)
    from public.fhfh_player_organization_history`)).toBe(`${672 + 108 + 246 + 28}|108`);
  expect(psql(`select md5(string_agg(to_jsonb(i)::text, '|' order by i.id)) from public.fhfh_player_identities i
    where i.nhl_player_id in (${seed.staleIds.join(",")})`)).toBe(staleBefore);
  const after = psql(STATE);
  const again = JSON.parse(asProduction(call));
  expect([again.changedIds.length, again.unchanged, again.skipped.length]).toEqual([0, 808, 2]);
  expect(psql(STATE)).toBe(after);
  expect(() => asProduction(syncCall(seed.latest, new Date(Date.parse(observedAt) - 60e3).toISOString()))).toThrow(/CANONICAL_SYNC_RECEIPT_SUPERSEDED/);
});
