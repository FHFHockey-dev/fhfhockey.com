// @vitest-environment node
// W-4 end-to-end qualification day on real PostgreSQL, opt-in (WIGO_TEST_PG_BIN=<postgres bin dir>).
// Real handler.ts -> real Data API client -> a minimal PostgREST stand-in (JWT role, Content-Profile, one transaction per
// call, hoisted statement_timeout) -> real INSTALL-API/READER-API/QUAL SQL. Supabase-only pieces are stubbed: pg_cron's
// run row, pg_net's queue (requests are recorded, then delivered here as Vercel would) and Vault.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { NextApiRequest, NextApiResponse } from "next";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import handler from "./handler";

const pgBin = process.env.WIGO_TEST_PG_BIN;
const sqlDir = process.env.WIGO_TEST_SQL_DIR ??
  new URL("../../../tasks/artifacts/wigo-pilot-executor-rehearsal-2026-11-30/hosted/w4/", import.meta.url).pathname;
const jwtSecret = "synthetic-postgrest-jwt-secret-0123456789abcdef";
const dispatchSecret = "synthetic-dispatch-secret-0123456789abcdef";
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function mint(role: string) {
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ role, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${body}.${createHmac("sha256", jwtSecret).update(body).digest("base64url")}`;
}

const STUBS = `
create role authenticator login noinherit;
create schema extensions; create extension pgcrypto schema extensions;
create schema cron;
create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text, active boolean default true);
create table cron.job_run_details (jobid bigint, runid bigserial primary key, job_pid integer, username name, status text,
  return_message text, start_time timestamptz, end_time timestamptz);
create function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null,
  username text default null, active boolean default null) returns void language sql as
  $$ update cron.job set active = coalesce(alter_job.active, cron.job.active) where jobid = job_id $$;
create schema net;
create table net.stub_requests (id bigserial primary key, url text, body jsonb, headers jsonb);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
  timeout_milliseconds integer default 5000) returns bigint language sql as
  $$ insert into net.stub_requests (url, body, headers) values (url, body, headers) returning id $$;
create schema vault;
create table vault.secrets (name text primary key, secret text);
create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
insert into vault.secrets values ('wigo_pilot_dispatch_secret', '${dispatchSecret}');
create table public.nhl_api_game_payloads_raw (id bigint, game_id bigint, endpoint text, game_date date,
  fetched_at timestamptz, created_at timestamptz, payload_hash text, payload jsonb);
create table public.nhl_api_game_payload_snapshot_heads (game_id bigint, endpoint text, snapshot_version bigint, payload_hash text, raw_payload_id bigint);
create table public.wgo_skater_stats (game_id bigint, player_id bigint, goals int, assists int, points int, shots int);
create table public."skatersGameStats" ("gameId" bigint, "playerId" bigint, goals int, assists int, points int, shots int);
create table public.pbp_plays (gameid bigint, id bigint, typecode int, scoringplayerid bigint, assist1playerid bigint, assist2playerid bigint);
create table public.nhl_api_pbp_events (game_id bigint, event_id bigint, type_code int, scoring_player_id bigint,
  assist1_player_id bigint, assist2_player_id bigint, source_play_by_play_hash text);
insert into public.nhl_api_game_payloads_raw values (100, 2026029997, 'landing', current_date, now() - interval '1 hour',
  now() - interval '1 hour', repeat('a',64), '{"gameState":"OFF","id":2026029997}');
`;

let directory = "";
let started = false;
let server: Server | undefined;
const run = (program: string, args: string[], input?: string) => execFileSync(join(pgBin!, program), args,
  { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
const psql = (sql: string) => run("psql", ["-Xqt", "-A", "-v", "ON_ERROR_STOP=1", "-h", directory, "-d", "postgres", "-U", "postgres"], sql).trim();

beforeAll(async () => {
  if (!pgBin) return;
  directory = mkdtempSync(join(process.env.WIGO_TEST_PG_DIR ?? "/tmp", "w4-"));
  run("initdb", ["-D", join(directory, "data"), "-U", "postgres", "--auth=trust", "--no-locale", "--encoding=UTF8"]);
  run("pg_ctl", ["-D", join(directory, "data"), "-l", join(directory, "log"), "-o",
    `-k ${directory} -c listen_addresses='' -c log_line_prefix='%m [%p] '`, "-w", "start"]);
  started = true;
  psql(STUBS);
  for (const file of ["INSTALL-API.sql", "READER-API.sql", "QUAL.sql"]) psql(readFileSync(join(sqlDir, file), "utf8"));
  // Minimal PostgREST: verify the role JWT, pin the schema, one transaction per call, hoisted statement_timeout.
  server = createServer(async (req, res) => {
    const reply = (status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    try {
      const match = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(req.url ?? "");
      const [head, claims, signature] = String(req.headers.authorization ?? "").replace(/^Bearer /, "").split(".");
      if (req.method !== "POST" || !match || req.headers["content-profile"] !== "wigo_pilot" || !req.headers.apikey ||
          createHmac("sha256", jwtSecret).update(`${head}.${claims}`).digest("base64url") !== signature) return reply(401, { code: "PGRST301" });
      const { role, exp } = JSON.parse(Buffer.from(claims, "base64url").toString("utf8"));
      if (!["wigo_pilot_reader", "wigo_pilot_control"].includes(role) || exp < Date.now() / 1000) return reply(401, { code: "PGRST301" });
      let body = ""; for await (const chunk of req) body += chunk;
      const args = JSON.parse(body) as Record<string, unknown>;
      const client = new Client({ host: directory, database: "postgres", user: "authenticator" });
      await client.connect();
      try {
        await client.query("begin");
        await client.query(`set local role ${role}`);
        const config = await client.query("select proconfig from pg_proc where oid = $1::regproc", [`wigo_pilot.${match[1]}`]);
        for (const item of (config.rows[0]?.proconfig ?? []) as string[]) {
          if (item.startsWith("statement_timeout=")) await client.query(`set local statement_timeout = '${item.split("=")[1]}'`);
        }
        const names = Object.keys(args);
        const values = names.map((name) => (name === "p_receipt" ? JSON.stringify(args[name]) : args[name]));
        const result = await client.query(`select wigo_pilot.${match[1]}(${names.map((name, i) => `${name} => $${i + 1}`).join(", ")}) as v`, values);
        await client.query("commit");
        reply(200, result.rows[0].v);
      } catch (error) {
        await client.query("rollback").catch(() => {});
        reply(400, { code: (error as { code?: string }).code ?? "unknown" });
      } finally {
        await client.end();
      }
    } catch { reply(500, { code: "emulator" }); }
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const [systemId, timeline] = psql("select system_identifier from pg_control_system(); select timeline_id from pg_control_checkpoint();").split("\n");
  Object.assign(process.env, {
    WIGO_PILOT_ENABLED: "true", WIGO_PILOT_DISPATCH_SECRET: dispatchSecret,
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, NEXT_PUBLIC_SUPABASE_PUBLIC_KEY: "synthetic-anon",
    WIGO_PILOT_READER_TOKEN: mint("wigo_pilot_reader"), WIGO_PILOT_CONTROL_TOKEN: mint("wigo_pilot_control"),
    WIGO_PILOT_DB_SYSTEM_ID: systemId, WIGO_PILOT_DB_TIMELINE: timeline,
    VERCEL_DEPLOYMENT_ID: "dpl_w4fixture", VERCEL_GIT_COMMIT_SHA: "b".repeat(40),
  });
}, 60_000);

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  if (started) run("pg_ctl", ["-D", join(directory, "data"), "-m", "immediate", "-w", "stop"]);
  if (directory) rmSync(directory, { force: true, recursive: true });
});

async function deliver(requestId: number) {
  const [body, signature] = JSON.parse(psql(`select json_build_array(body, headers->>'X-WiGO-Pilot-Signature') from net.stub_requests where id = ${requestId}`));
  let code = 0; let json: Record<string, unknown> = {};
  const res = { setHeader() {}, status(n: number) { code = n; return this; }, json(v: Record<string, unknown>) { json = v; } };
  await handler({ method: "POST", query: {}, body, headers: { "x-wigo-pilot-signature": signature } } as unknown as NextApiRequest,
    res as unknown as NextApiResponse);
  return { code, json };
}
const cronTick = () => psql(`insert into cron.job_run_details (jobid, job_pid, username, status, start_time)
  values (1, pg_backend_pid(), current_user, 'running', clock_timestamp()); select wigo_pilot.tick();`);
const readEntries = () => readFileSync(join(directory, "log"), "utf8").split("\n").filter((line) => line.includes("WIGO_READ_ENTRY")).length;

it.skipIf(!pgBin)("qualification day: scheduled dispatch, one zero-data read, duplicate and late refused, no HTTP after a stop", async () => {
  // Run A: a witness slot at the current whole minute (wait for a fresh minute if this one is nearly spent).
  if (Date.now() % 60_000 > 30_000) await new Promise((resolve) => setTimeout(resolve, 60_500 - (Date.now() % 60_000)));
  const slot = new Date(Date.now() - (Date.now() % 60_000)).toISOString();
  psql(`insert into wigo_pilot.slots (day_number, scheduled_at, enroll_limit, witness) values (1, '${slot}', 0, true);
        insert into wigo_pilot.run (state, job_id, cron_user) values ('active', 1, 'postgres');`);
  process.env.WIGO_PILOT_MANIFEST_SHA256 = psql(`select encode(sha256(convert_to(string_agg(d.day_number::text || '|' ||
    wigo_pilot.utc(d.scheduled_at) || '|' || d.enroll_limit::text || '|' || d.witness::text, ',' order by d.day_number), 'UTF8')), 'hex')
    from wigo_pilot.slots d`);

  expect(cronTick()).toBe("enqueued");
  const first = await deliver(1);
  expect(first).toMatchObject({ code: 200, json: { status: "ok", counts: { games: 0, pins: 0, source_lines: 0, stored_rows: 0 } } });
  const receipt = JSON.parse(psql("select app_receipt from wigo_pilot.slots where day_number = 1"));
  expect(receipt).toMatchObject({ status: "ok", identity: { sessionUser: "authenticator", role: "wigo_pilot_reader",
    systemIdentifier: process.env.WIGO_PILOT_DB_SYSTEM_ID }, deployment: { id: "dpl_w4fixture", commit: "b".repeat(40) },
    cost: { selectsAttempted: 1, providerRequests: 0 } });
  expect(psql("select state || ':' || (entered_at is not null) from wigo_pilot.slots, wigo_pilot.read_permit where day_number = 1")).toBe("ok:true");

  // Duplicate: the byte-identical signed request, sent again through pg_net by the qualification job.
  expect(psql("select wigo_pilot.qual_replay(1, 0)")).toBe("replayed:2");
  expect(await deliver(2)).toMatchObject({ code: 409, json: { status: "duplicate" } });
  expect(psql("select state || ':' || terminal_reason from wigo_pilot.run")).toBe("stopped:duplicate_delivery");
  expect(cronTick()).toBe("inactive");
  expect(psql("select count(*) from net.stub_requests")).toBe("2");

  // Run B: slot 2 two minutes old and never dispatched; the late job signs and sends it now (+120 s).
  const late = new Date(Date.parse(slot) - 120_000).toISOString();
  psql(`insert into wigo_pilot.slots (day_number, scheduled_at, enroll_limit, witness) values (2, '${late}', 0, false);
        update wigo_pilot.run set state = 'active', terminal_reason = null, terminal_at = null;`);
  expect(psql("select wigo_pilot.qual_enqueue_late(2, 0)")).toBe("late_enqueued:3");
  expect(await deliver(3)).toMatchObject({ code: 409, json: { status: "outside_slot" } });
  expect(psql("select state || ':' || terminal_reason from wigo_pilot.run")).toBe("stopped:delivery_outside_slot");
  expect(cronTick()).toBe("inactive");
  expect(psql("select count(*) from net.stub_requests")).toBe("3");
  expect(psql("select count(*) from wigo_pilot.read_permit")).toBe("1");
  expect(readEntries()).toBe(1);
}, 150_000);
