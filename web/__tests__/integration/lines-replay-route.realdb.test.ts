// @vitest-environment node
// Lines BATCH-1 route harness: the real update-lines-ccc / update-line-sources handlers against a disposable
// prod-shaped Postgres behind a local PostgREST, network denied, clock frozen at the production read's instant.
// Opt-in only (LINES_REPLAY_ROUTE=1); `npm test` skips it. Driven by scripts/lines-replay-route-harness.sh, which builds
// the cluster and (for the deployed handlers) runs this file inside an export of web/ at 40e8ce1d9.
// It refuses, naming everything missing, unless every input is present: the pinned PostgREST binary, the production
// read's output (kept outside the repo), the cluster socket, the batch-1 packet, the grant packet and confirmed flags.
// LINES_REPLAY_ROUTE_SELFTEST=1 drives the same path end to end on synthetic rows with a stub handler in place of the
// real one (which needs PostgREST), so everything but PostgREST and the production inputs is exercised before the yes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  COUNTED_TABLES, RECEIPT_KEYS, VOLATILE_COLUMNS_SQL, checkRequirements, countsSql, digestAfterSql, digestBeforeSql, createNetworkDeniedFetch, diffCounts, keyedCountsSql, loadBatch1Items, loadRouteInputs,
  loadRowsSql, mockResponse, newJwtSecret, postgrestSettings, refusal, replayRequest, routeStubs, selftestInputs, sha256File,
  signJwt, startPostgrest, startRestProxy, scopeFlags, columnFlags, carryProof, itemReach, ROUTE_FLAG_NAMES, type Batch1Item, type RestRequest,
} from "./linesReplayRoute/harness";

const OPT_IN = process.env.LINES_REPLAY_ROUTE === "1";
const SELFTEST = process.env.LINES_REPLAY_ROUTE_SELFTEST === "1";
const GRANT = process.env.LINES_REPLAY_GRANT === "without" ? "without" : "with";
const RESULT = process.env.LINES_REPLAY_RESULT ?? path.join(os.tmpdir(), `lines-replay-route-${GRANT}.json`);
const HANDLER_ROOT = process.env.LINES_REPLAY_HANDLER_ROOT ?? path.resolve(__dirname, "..", "..");

/** The flag values the handlers' own readers return, so a result shows which switches were actually in effect. */
async function effectiveFlags() {
  const read = async (file: string, fn: string) => {
    try { return (await import(path.join(HANDLER_ROOT, "lib", file)))[fn](); } catch (error) { return `throws: ${(error as Error).message}`; }
  };
  return {
    tweetPipelineFlags: await read("sources/tweetInterpretation.ts", "tweetPipelineFlags"),
    claimsMode: process.env.TWEET_CLAIMS_MODE ?? null,
    tweetClaimEvaluationConfig: await read("sources/tweetClaimEvaluation.ts", "tweetClaimEvaluationConfig"),
    lineSnapshotFlags: await read("lines/types.ts", "lineSnapshotFlags"),
    starterBoardFlags: await read("projections/starterBoardFlags.ts", "starterBoardFlags"),
    starterBoardCanaryGameIds: await read("projections/starterBoardFlags.ts", "starterBoardCanaryGameIds"),
  };
}
const GRANTED_ACL = "{postgres=X/postgres,service_role=X/postgres}";
const PRE_GRANT_ACL = "{postgres=X/postgres}";

/** Whole-table writes that should cover each receipt key (a key's count can never exceed its table's). */
const KEY_TABLE: Record<string, string> = {
  projection_reports: "tweet_projection_reports", player_events: "tweet_player_events", alias_queue: "lineup_unresolved_player_names",
  line_source_captures: "line_source_captures", line_claim_revisions: "line_claim_revisions", line_claim_relations: "line_claim_relations",
  line_entry_revisions_team: "line_entry_revisions", line_pp_decisions_team: "line_pp_decisions",
  line_game_state_observations_game: "line_game_state_observations",
};

const NET_STANDINS = `
create table if not exists net._rehearsal_requests (id bigserial primary key, url text, body jsonb, headers jsonb, timeout_ms int,
  at timestamptz default clock_timestamp());
create table if not exists net._http_response (id bigint, status_code int, content_type text, headers jsonb, content text,
  timed_out bool, error_msg text, created timestamptz not null default now());
create table if not exists net.http_request_queue (id bigserial primary key, method text not null default 'POST', url text not null,
  headers jsonb, body bytea, timeout_milliseconds integer);
create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
  headers jsonb default '{}'::jsonb, timeout_milliseconds int default 5000) returns bigint language sql as
  $$ insert into net._rehearsal_requests(url, body, headers, timeout_ms) values (url, body, headers, timeout_milliseconds) returning id $$;
insert into vault.secrets(name, secret) select 'cron_secret', 'route-harness-local' where not exists (select 1 from vault.secrets where name = 'cron_secret');`;

const ACL_SQL = "select proacl::text as acl from pg_proc where oid = 'public.alias_review_projection_original(jsonb)'::regprocedure";

async function sql(client: pg.Client, text: string, values?: unknown[]) {
  const result: any = await client.query(text, values as any[]);
  const results = Array.isArray(result) ? result : [result];
  return results.filter((r) => r.rows?.length).pop()?.rows ?? [];
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** The SQL simulation's per-item route writes, from the sealed rehearsal result, keyed by tweet id. */
function simulationLedger(batch1Dir: string): Record<string, unknown> {
  const checks = JSON.parse(readFileSync(path.join(batch1Dir, "results", "pg15-batch1-rehearsal.json"), "utf8")).checks as any[];
  const out: Record<string, unknown> = {};
  for (const check of checks) {
    const match = /^receipt (\d+) \(team \d+\): rows written = what the route actually wrote/.exec(check.check);
    if (match) out[match[1]] = check.detail?.route;
  }
  return out;
}

type Handler = (req: any, res: any) => Promise<unknown>;

/** Selftest only: start the pinned PostgREST behind the proxy and read through supabase-js as service_role and anon. */
async function postgrestSmoke(client: pg.Client, env: NodeJS.ProcessEnv) {
  const settings = postgrestSettings(JSON.parse(readFileSync(env.LINES_REPLAY_FLAGS!, "utf8")));
  const rows = (settings.dbMaxRows ?? 1000) + 100;
  await sql(client, `create table public._route_harness_rows as select g as id from generate_series(1, ${rows}) g;
    grant select on public._route_harness_rows to service_role, anon`);
  const jwtSecret = newJwtSecret();
  const port = await freePort();
  const postgrest = await startPostgrest({ bin: env.POSTGREST_BIN!, socketDir: env.LINES_REPLAY_DB_SOCKET!, dbPort: env.LINES_REPLAY_DB_PORT!,
    jwtSecret, serverPort: port, settings, libpq: env.POSTGREST_LIBPQ });
  const proxy = await startRestProxy(port);
  try {
    const { createClient } = await import("@supabase/supabase-js");
    const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
    const service = createClient(proxy.origin, signJwt({ role: "service_role", iss: "lines-route-harness" }, jwtSecret), options);
    const anon = createClient(proxy.origin, signJwt({ role: "anon", iss: "lines-route-harness" }, jwtSecret), options);
    const teams = await service.from("teams").select("id").order("id");
    const capped = await service.from("_route_harness_rows").select("id");
    const anonTeams = await anon.from("teams").select("id").limit(1);
    const forged = await createClient(proxy.origin, signJwt({ role: "service_role" }, "not-the-secret-not-the-secret-not-the"), options)
      .from("teams").select("id").limit(1);
    return { settings, teams: { status: teams.status, rows: teams.data?.length ?? null, error: teams.error?.message ?? null },
      capped: { table_rows: rows, returned: capped.data?.length ?? null, error: capped.error?.message ?? null },
      anon_teams: { status: anonTeams.status, error: anonTeams.error?.message ?? null },
      forged_jwt: { status: forged.status, error: forged.error?.message ?? null } };
  } finally {
    await proxy.close();
    postgrest.kill();
    await sql(client, "drop table public._route_harness_rows");
  }
}

/**
 * Install batch-1 and tick it to the end, handing each request the tick sends to `handlerFor(route)` and storing the
 * handler's status where pg_net would. Returns per-item handler writes (all tables, from the database) and the status.
 */
async function driveBatch(client: pg.Client, b1: string, handlerFor: (route: string) => Promise<Handler>,
  calls: { length: number; slice: (n: number) => unknown[] }, result: any, beforeCall: (n: number) => void = () => undefined) {
  result.preflight = (await sql(client, readFileSync(path.join(b1, "sql", "00-preflight.sql"), "utf8")))[0];
  await sql(client, readFileSync(path.join(b1, "sql", "10-install.sql"), "utf8"));
  result.steps.push("installed batch-1");
  const seen = new Set<number>();
  const items: any[] = [];
  let state = "running";
  for (let tick = 0; tick < 60 && state === "running"; tick++) {
    const outcome = (await sql(client, "select fhfh_internal.lines_replay_batch1_tick() as r"))[0].r as string;
    result.steps.push(`tick: ${outcome}`);
    const requests = await sql(client, "select id, url, headers from net._rehearsal_requests order by id");
    for (const request of requests.filter((r: any) => !seen.has(Number(r.id)))) {
      seen.add(Number(request.id));
      const { route, req } = replayRequest(request.url, request.headers);
      // The item's keys as the install recorded them, so the keyed counts use exactly the receipt's keys.
      const key = (await sql(client, "select team_id, report_date::text as d, tweet_id, game_id from fhfh_internal.lines_replay_batch1_items where tweet_id = $1",
        [req.query.tweetId]))[0];
      const keyArgs = [key?.team_id, key?.d, key?.tweet_id, key?.game_id];
      const before = (await sql(client, countsSql()))[0].counts;
      const keyedBefore = (await sql(client, keyedCountsSql(), keyArgs))[0].keyed;
      beforeCall(items.length);
      const stubbedBefore = calls.length;
      const res = mockResponse();
      let thrown: string | null = null;
      try {
        await (await handlerFor(route))(req, res);
      } catch (error: any) {
        thrown = error?.message ?? String(error);
      }
      const after = (await sql(client, countsSql()))[0].counts;
      const keyedAfter = (await sql(client, keyedCountsSql(), keyArgs))[0].keyed;
      const status = thrown ? 500 : res.statusCode;
      await client.query("insert into net._http_response(id, status_code, timed_out) values ($1, $2, false)", [request.id, status]);
      items.push({ tweetId: req.query.tweetId, route, status, thrown, body: JSON.stringify(res.body ?? null).slice(0, 2000),
        handler_writes: diffCounts(before, after), handler_keyed_writes: diffCounts(keyedBefore, keyedAfter, RECEIPT_KEYS),
        stubbed_calls: calls.slice(stubbedBefore) });
    }
    state = (await sql(client, "select state from fhfh_internal.lines_replay_batch1_control"))[0]?.state ?? "missing";
  }
  const status = (await sql(client, readFileSync(path.join(b1, "sql", "20-status.sql"), "utf8")))[0].lines_replay_status;
  return { items, status };
}

/**
 * Each handler call next to its packet receipt and the SQL simulation's ledger. The receipt must equal the handler's
 * writes under the receipt's own keys (measured around the call); whole-table writes are reported beside them, since
 * a handler may also write rows for other teams and games.
 */
function compare(items: any[], status: any, simulation: Record<string, unknown>) {
  const receipts: Record<string, any> = Object.fromEntries((status.receipts ?? []).map((r: any) => [r.item.tweet_id, r]));
  return items.map((item) => {
    const receipt = receipts[item.tweetId];
    const written = receipt?.rows_keyed_to_item?.written ?? {};
    const differences: string[] = [];
    if (!receipt) differences.push("no receipt for this item");
    for (const key of RECEIPT_KEYS) {
      const keyed = Number(item.handler_keyed_writes[key] ?? 0);
      if (Number(written[key] ?? 0) !== keyed) differences.push(`${key}: receipt ${written[key]} vs handler ${keyed}`);
      if (keyed > Number(item.handler_writes[KEY_TABLE[key]] ?? 0)) differences.push(`${key}: keyed ${keyed} exceeds whole-table ${item.handler_writes[KEY_TABLE[key]]}`);
    }
    return { ...item, receipt_state: receipt?.state, receipt_written: written, job_after: receipt?.job?.after,
      simulation_ledger: simulation[item.tweetId] ?? null, receipt_vs_handler: differences };
  });
}

/** Selftest only: stands in for the real handler. Completes the item's job through SQL and writes one projection row. */
function selftestHandler(client: pg.Client, items: Batch1Item[]): Handler {
  return async (req, res) => {
    const item = items.find((i) => i.tweetId === req.query.tweetId);
    if (!item) return res.status(404).json({ error: "unknown tweet" });
    if (req.headers.authorization !== "Bearer route-harness-local") return res.status(401).json({ error: "bearer" });
    // Calls the function the grant covers as service_role, as projection_storage does. Without the grant this is the
    // Dec 6-7 failure: the stub records it the way the route does (job failed at projection_storage, an audit row).
    await client.query("begin");
    let denied: string | null = null;
    try {
      await client.query("set local role service_role");
      await client.query("select public.alias_review_projection_original('{}'::jsonb)");
    } catch (error: any) {
      denied = error.message;
    } finally {
      await client.query("rollback");
    }
    if (denied && /permission denied/.test(denied)) {
      await client.query("update public.tweet_pipeline_jobs set status = 'failed', attempts = attempts + 1, failure_stage = 'projection_storage', updated_at = now() where job_key = $1",
        [`ingest:${item.tbl}:${item.id}`]);
      await client.query("insert into public.cron_job_audit(job_name, status, rows_affected, details) values ($1, 'failure', 0, $2)",
        [`/api/v1/db/${item.tbl === "line_source_ifttt_events" ? "update-line-sources" : "update-lines-ccc"}`, JSON.stringify({ error: denied })]);
      return res.status(200).json({ success: false, selftest: true, error: denied });
    }
    await client.query("update public.tweet_pipeline_jobs set status = 'complete', attempts = attempts + 1, failure_stage = null, updated_at = now() where job_key = $1",
      [`ingest:${item.tbl}:${item.id}`]);
    await client.query(`update public.${item.tbl === "line_source_ifttt_events" ? "line_source_ifttt_events" : "lines_ccc_ifttt_events"} set processing_status = 'processed' where id = $1`, [item.id]);
    await client.query(`insert into public.tweet_projection_reports(report_key, team_id, game_id, report_date, received_at, interpretation_version, payload)
      values ($1, $2, $3, $4, now(), 'selftest', $5)`, [`selftest:${item.tweetId}:${item.team}`, item.team, item.gameId, item.reportDate,
      JSON.stringify({ provenance: { relayTweetId: item.tweetId } })]);
    return res.status(200).json({ success: true, selftest: true });
  };
}

describe.skipIf(!OPT_IN)("Lines BATCH-1 route harness (real handlers, real database)", () => {
  it(`replays the five items through the handlers (${SELFTEST ? "selftest" : `grant: ${GRANT}`})`, async () => {
    const result: any = { at: new Date().toISOString(), grant: GRANT, selftest: SELFTEST, handlerRoot: HANDLER_ROOT, steps: [] };
    const save = () => { mkdirSync(path.dirname(RESULT), { recursive: true }); writeFileSync(RESULT, JSON.stringify(result, null, 1) + "\n"); };
    const env = process.env;
    const requirements = checkRequirements(env, { allowSynthetic: SELFTEST });
    result.requirements = requirements;
    const ok = (name: string) => requirements.find((r) => r.name === name)!.ok;

    let client: pg.Client | null = null;
    if (ok("LINES_REPLAY_DB_SOCKET")) {
      client = new pg.Client({ host: env.LINES_REPLAY_DB_SOCKET, port: Number(env.LINES_REPLAY_DB_PORT), user: "postgres", database: "postgres" });
      await client.connect();
      result.server = (await sql(client, "select version() as v"))[0].v;
      // PostgREST logs in as authenticator over the socket and switches to the JWT's role: prove both on this build.
      result.authenticator = (await sql(client, `select r.rolcanlogin as can_login, pg_has_role('authenticator', 'service_role', 'member') as service_role,
        pg_has_role('authenticator', 'anon', 'member') as anon from pg_roles r where r.rolname = 'authenticator'`))[0] ?? null;
      const probe = new pg.Client({ host: env.LINES_REPLAY_DB_SOCKET, port: Number(env.LINES_REPLAY_DB_PORT), user: "authenticator", database: "postgres" });
      try {
        await probe.connect();
        result.authenticator_login = (await sql(probe, "select current_user as u"))[0].u;
      } catch (error: any) {
        result.authenticator_login = `failed: ${error.message}`;
      } finally {
        await probe.end().catch(() => undefined);
      }
    }
    const b1 = env.LINES_REPLAY_BATCH1_DIR!;
    if (ok("LINES_REPLAY_BATCH1_DIR")) {
      const sums = Object.fromEntries(readFileSync(path.join(b1, "SHA256SUMS"), "utf8").trim().split("\n")
        .map((line) => line.split(/\s+/)).map(([sha, file]) => [file, sha]));
      result.batch1_files = Object.fromEntries(["sql/00-preflight.sql", "sql/10-install.sql", "sql/20-status.sql", "inputs/PICK.json",
        "results/pg15-batch1-rehearsal.json"].map((f) => [f, sha256File(path.join(b1, f)) === sums[f] ? "matches SHA256SUMS" : "DIFFERS from SHA256SUMS"]));
    }
    const items = ok("LINES_REPLAY_BATCH1_DIR") ? loadBatch1Items(b1) : [];
    let inputs = null as ReturnType<typeof loadRouteInputs> | null;
    // Everything that does not need PostgREST runs before the refusal, so a refusal shows what is genuinely missing.
    if (client && ok("LINES_REPLAY_ROUTE_INPUTS") && items.length) {
      inputs = loadRouteInputs(env.LINES_REPLAY_ROUTE_INPUTS!, { allowSynthetic: SELFTEST, items });
      if (SELFTEST) inputs = selftestInputs(inputs, items);
      await sql(client, NET_STANDINS);
      try {
        result.load_report = (await sql(client, loadRowsSql(inputs)))[0]?.load_report;
      } catch (error: any) {
        result.load_error = error.message;
        save();
        await client.end();
        throw error;
      }
      result.load_already_present = (result.load_report ?? []).filter((r: any) => r.inserted !== r.given);
      result.steps.push("loaded route inputs");
    }
    const refused = refusal(requirements);

    if (SELFTEST) {
      try {
        // The unmodified handler modules resolve and import with the network denied (no module-level calls).
        const importProbe = createNetworkDeniedFetch("http://127.0.0.1:9", []);
        const realFetch = globalThis.fetch;
        globalThis.fetch = importProbe.fetch;
        try {
          result.handler_modules = {};
          for (const route of ["update-lines-ccc", "update-line-sources"]) {
            const mod = await import(path.join(HANDLER_ROOT, "pages", "api", "v1", "db", `${route}.ts`));
            result.handler_modules[route] = typeof mod.default;
          }
        } finally {
          globalThis.fetch = realFetch;
        }
        result.import_network_calls = importProbe.denied;
        // NODE_ENV=production reaches the deployed alias-review email (it is skipped under "test"), and the stub answers it.
        const emailProbe = createNetworkDeniedFetch("http://127.0.0.1:9", routeStubs(inputs!));
        const savedEnv = { NODE_ENV: process.env.NODE_ENV, CRON_SECRET: process.env.CRON_SECRET, NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL };
        Object.assign(process.env, { NODE_ENV: "production", CRON_SECRET: "route-harness-local", NEXT_PUBLIC_SITE_URL: "https://fhfhockey.com" });
        globalThis.fetch = emailProbe.fetch;
        try {
          const processing = await import(path.join(HANDLER_ROOT, "lib", "sources", "lineSourceProcessing.ts"));
          result.alias_email = { result: await processing.sendPlayerAliasReviewEmailForQueuedNames({ req: { headers: {} }, unresolvedNamesQueued: 1 }),
            calls: emailProbe.calls, denied: emailProbe.denied };
        } finally {
          globalThis.fetch = realFetch;
          for (const [name, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
        }
        // The whole path after the refusal, with a stub in place of the real handler (one that fails without the grant).
        if (GRANT === "with") await sql(client!, readFileSync(path.join(env.LINES_REPLAY_GRANT_DIR!, "10-grant.sql"), "utf8"));
        result.grant_acl = (await sql(client!, ACL_SQL))[0]?.acl;
        // With the pinned binary present: the real stack (PostgREST as authenticator, the /rest/v1 proxy, local JWTs,
        // supabase-js) answers service_role and anon reads, and caps a read at production's max rows.
        if (env.POSTGREST_BIN && ok("POSTGREST_BIN")) result.postgrest_smoke = await postgrestSmoke(client!, env);
        const stubbed: unknown[] = [];
        const handler = selftestHandler(client!, items);
        const { items: ran, status } = await driveBatch(client!, b1, async () => handler, stubbed, result);
        result.items = compare(ran, status, simulationLedger(b1));
        result.control = status.control;
        result.by_state = status.by_state;
        result.lines_permission_errors_since_install = status.lines_permission_errors_since_install;
        result.refusal = refused;
      } finally {
        save();
        await client?.end();
      }
      expect(result.handler_modules).toEqual({ "update-lines-ccc": "function", "update-line-sources": "function" });
      expect(result.import_network_calls).toEqual([]);
      expect(result.authenticator).toEqual({ can_login: true, service_role: true, anon: true });
      expect(result.authenticator_login).toBe("authenticator");
      expect(result.load_already_present).toEqual([]);
      expect(Object.values(result.batch1_files ?? {}).every((v) => v === "matches SHA256SUMS")).toBe(true);
      expect(result.alias_email.calls).toEqual([expect.objectContaining({ stub: "alias-review-email", method: "POST", status: 200,
        url: "https://fhfhockey.com/api/v1/db/send-player-name-alias-review" })]);
      expect(result.alias_email.denied).toEqual([]);
      for (const item of result.items) {
        expect(item.receipt_vs_handler).toEqual([]);
        expect(item.simulation_ledger).not.toBeNull();
      }
      if (GRANT === "with") {
        expect(result.grant_acl).toBe(GRANTED_ACL);
        expect(result.items.map((i: any) => i.tweetId)).toEqual(items.map((i) => i.tweetId));
        for (const item of result.items) {
          expect(item.receipt_state).toBe("recovered");
          expect(item.job_after?.status).toBe("complete");
        }
        expect(result.control.state).toBe("done");
        expect(result.lines_permission_errors_since_install).toBe(0);
      } else {
        expect(result.grant_acl).toBe(PRE_GRANT_ACL);
        expect(result.items).toHaveLength(1);
        expect(result.items[0].job_after).toMatchObject({ status: "failed", failure_stage: "projection_storage" });
        expect(result.control.state).toBe("stopped");
        expect(result.control.reason).toBe("a Lines route logged a permission error since install");
        expect(result.lines_permission_errors_since_install).toBeGreaterThan(0);
      }
      expect(requirements.filter((r) => !r.ok).map((r) => r.name)).toEqual(env.POSTGREST_BIN ? [] : ["POSTGREST_BIN"]);
      if (env.POSTGREST_BIN) {
        expect(result.postgrest_smoke.teams).toMatchObject({ status: 200, error: null });
        expect(result.postgrest_smoke.teams.rows).toBeGreaterThan(0);
        expect(result.postgrest_smoke.capped).toMatchObject({ returned: result.postgrest_smoke.settings.dbMaxRows, error: null });
        expect(result.postgrest_smoke.forged_jwt.status).toBe(401);
      }
      return;
    }

    if (refused) {
      result.refusal = refused;
      save();
      await client?.end();
      throw new Error(refused);
    }

    // ---------- the real run ----------
    const flags = JSON.parse(readFileSync(env.LINES_REPLAY_FLAGS!, "utf8"));
    const jwtSecret = newJwtSecret();
    const pgrstPort = await freePort();
    const settings = postgrestSettings(flags);
    result.postgrest = settings;
    const postgrest = await startPostgrest({ bin: env.POSTGREST_BIN!, socketDir: env.LINES_REPLAY_DB_SOCKET!, dbPort: env.LINES_REPLAY_DB_PORT!,
      jwtSecret, serverPort: pgrstPort, settings, libpq: env.POSTGREST_LIBPQ, logFile: `${RESULT}.postgrest.log` });
    result.postgrest_log = `${RESULT}.postgrest.log`;
    const restLog: RestRequest[] = [];
    const proxy = await startRestProxy(pgrstPort, restLog);
    const denied = createNetworkDeniedFetch(proxy.origin, routeStubs(inputs!, env.LINES_REPLAY_ROUTE_INPUTS));
    const realFetch = globalThis.fetch;
    try {
      // Production's process environment for the closure's reads (the driver starts vitest under env -i).
      Object.assign(process.env, {
        NODE_ENV: "production",
        NEXT_PUBLIC_SUPABASE_URL: proxy.origin,
        SUPABASE_SERVICE_ROLE_KEY: signJwt({ role: "service_role", iss: "lines-route-harness" }, jwtSecret),
        NEXT_PUBLIC_SUPABASE_PUBLIC_KEY: signJwt({ role: "anon", iss: "lines-route-harness" }, jwtSecret),
        CRON_SECRET: "route-harness-local",
        NEXT_PUBLIC_SITE_URL: "https://fhfhockey.com",
        SITE_URL: "https://fhfhockey.com",
      });
      delete process.env.X_API_BEARER_TOKEN;
      delete process.env.X_BEARER_TOKEN;
      for (const name of ROUTE_FLAG_NAMES) {
        const value = flags.values[name];
        if (value === null || value === undefined) delete process.env[name];
        else process.env[name] = String(value);
      }
      result.flags = { status: flags.status, values: flags.values };
      result.flags_effective = { at_start: await effectiveFlags() };
      // The build is production's pre-grant state. "with" applies the grant packet's 10-grant.sql; "without" applies nothing
      // (90-rollback.sql refuses unless the grant is in place) and checks the pre-grant ACL instead.
      if (GRANT === "with") {
        await sql(client!, readFileSync(path.join(env.LINES_REPLAY_GRANT_DIR!, "10-grant.sql"), "utf8"));
        result.steps.push("applied 10-grant.sql");
      }
      result.grant_acl = (await sql(client!, ACL_SQL))[0]?.acl;
      // Only JS Date is frozen; the database clock is real. Record the gap so any timestamp comparison can be read.
      result.clock = { frozen_now: inputs!.frozen_now, db_now_at_start: (await sql(client!, "select clock_timestamp()::text as t"))[0].t };
      result.clock.skew_s = Math.round((Date.parse(result.clock.db_now_at_start) - Date.parse(inputs!.frozen_now)) / 1000);
      // A database clock behind the frozen JS clock makes every fresh job lease look expired ("lease lost"): run after T0.
      if (result.clock.skew_s < 0) {
        result.refusal = `the database clock is ${-result.clock.skew_s} s before T0 (${inputs!.frozen_now}); run after T0`;
        save();
        throw new Error(result.refusal);
      }

      // Content of what the handlers write, for comparing two reads of the same data (L-38 equivalence).
      const volatile = Object.fromEntries((await sql(client!, VOLATILE_COLUMNS_SQL)).map((r: any) => [r.table_name, r.cols]));
      await sql(client!, digestBeforeSql(volatile));

      globalThis.fetch = denied.fetch;
      vi.useFakeTimers({ now: new Date(inputs!.frozen_now), toFake: ["Date"] });
      const handlers: Record<string, Handler> = {};
      const handlerFor = async (route: string) => {
        handlers[route] ??= (await import(path.join(HANDLER_ROOT, "pages", "api", "v1", "db", `${route}.ts`))).default;
        return handlers[route];
      };
      // Production's ticks send one item a minute at the earliest; step the JS clock to match for each call.
      const frozen = Date.parse(inputs!.frozen_now);
      const { items: ran, status } = await driveBatch(client!, b1, handlerFor, denied.calls, result,
        (n) => vi.setSystemTime(new Date(frozen + n * 60_000)));
      vi.useRealTimers();
      globalThis.fetch = realFetch;
      const simulation = simulationLedger(b1);
      result.items = compare(ran, status, simulation);
      result.control = status.control;
      result.by_state = status.by_state;
      result.lines_permission_errors_since_install = status.lines_permission_errors_since_install;
      result.denied_network = denied.denied;
      result.rest_requests = restLog.length;
      result.rest_log = restLog;
      result.flags_effective.at_end = await effectiveFlags();
      result.scope_flags = [...scopeFlags(restLog, inputs!), ...columnFlags(restLog, inputs!)];
      result.read_span_min = inputs!.read_span_min;
      result.counted_tables = COUNTED_TABLES;
      result.write_digest = (await sql(client!, digestAfterSql(volatile, env.LINES_REPLAY_WRITE_ROWS === "1")))[0].digest;
      result.write_digest_volatile_columns = volatile;
      // L-38: with carry-forward on and an R read, prove each written PP decision's carry origin was inside the read.
      const carryOn = String(flags.values.LINES_PP_CARRY_FORWARD_ENABLED ?? "").toLowerCase() === "true";
      if (carryOn && Array.isArray(inputs!.scope?.carry)) {
        const mod = { ...(await import(path.join(HANDLER_ROOT, "lib", "lines", "reconcile.ts"))), ...(await import(path.join(HANDLER_ROOT, "lib", "lines", "types.ts"))) } as any;
        const teams = (inputs!.scope!.item_teams ?? []).map(Number);
        const claims = (await sql(client!, `select payload from public.line_claim_revisions where team_id = any($1::int[])`, [teams])).map((r: any) => r.payload);
        const states = new Map<number, any>((await sql(client!, `select distinct on (game_id) game_id, payload from public.line_game_state_observations order by game_id, observed_at desc`))
          .map((r: any) => [Number(r.game_id), r.payload]));
        const games = (await sql(client!, `select id, date::text as date, "startTime" as start, "homeTeamId" as home, "awayTeamId" as away from public.games`)).map((g: any) => {
          const start = g.start ? new Date(g.start).toISOString() : null, state = states.get(Number(g.id));
          const same = state && start && Date.parse(state.scheduledStart) === Date.parse(start);
          return { id: Number(g.id), date: g.date, teamIds: [g.home, g.away].map(Number),
            scheduleIdentity: same && state.scheduleIdentity ? state.scheduleIdentity : `${g.id}:${start ?? g.date}:OK` };
        });
        const decisions = (await sql(client!, `select team_id, game_id, unit_number, payload->>'decidedAt' as at from public.line_pp_decisions where decided_at >= $1::timestamptz`,
          [inputs!.frozen_now])).map((r: any) => ({ teamId: Number(r.team_id), gameId: Number(r.game_id), unitNumber: Number(r.unit_number), decidedAt: r.at }));
        const lastTick = new Date(Date.parse(inputs!.frozen_now) + (ran.length - 1) * 60_000).toISOString();
        result.carry_proof = carryProof({ mod, claims, games, decisions, anchors: inputs!.scope!.carry, lastTick });
        result.carry_unproven = result.carry_proof.filter((x: any) => !x.proven).length;
      }
      // L-43: recompute every game the items' teams reconcile at the last tick with and without the claims the items stored.
      // LINES_REPLAY_REACH_EXTRA (scratch proofs only) names more claim ids to treat as the items' own.
      {
        const mod = await import(path.join(HANDLER_ROOT, "lib", "lines", "reconcile.ts")) as any;
        const teams = [...new Set(items.map((i) => i.team))];
        const lastTick = new Date(Date.parse(inputs!.frozen_now) + Math.max(ran.length - 1, 0) * 60_000).toISOString();
        const day = (offset: number) => new Date(Date.parse(lastTick) + offset * 86_400_000).toISOString().slice(0, 10);
        const claimRows = await sql(client!, `select payload, interpreted_at >= $3::timestamptz as by_item from public.line_claim_revisions
          where team_id = any($1::int[]) and interpreted_at <= $2::timestamptz and interpreted_at >= $4::date`, [teams, lastTick, inputs!.frozen_now, day(-21)]);
        const itemClaimIds = new Set<string>(claimRows.filter((r: any) => r.by_item).map((r: any) => r.payload.id));
        if (env.LINES_REPLAY_REACH_EXTRA) for (const id of JSON.parse(readFileSync(env.LINES_REPLAY_REACH_EXTRA, "utf8"))) itemClaimIds.add(id);
        const games = (await sql(client!, `select id, date::text as date, "startTime" as start, "homeTeamId" as home, "awayTeamId" as away from public.games
          where ("homeTeamId" = any($1::int[]) or "awayTeamId" = any($1::int[])) and date between $2::date and $3::date`, [teams, day(-21), day(3)])).map((g: any) => {
          const start = g.start ? new Date(g.start).toISOString() : null;
          return { id: Number(g.id), date: g.date, homeTeamId: Number(g.home), awayTeamId: Number(g.away), homeAbbreviation: String(g.home), awayAbbreviation: String(g.away),
            scheduledStart: start, phase: "unknown", actualStart: null, observedAt: null, stateSource: null, scheduleIdentity: `${g.id}:${start ?? g.date}:OK`, replacesGameId: null };
        });
        const near = (g: any) => Math.abs(Date.parse(`${g.date}T12:00:00Z`) - Date.parse(lastTick)) < 2 * 86_400_000;
        const targets = teams.flatMap((teamId) => games.filter((g: any) => near(g) && [g.homeTeamId, g.awayTeamId].includes(teamId)).map((g: any) => ({ teamId, gameId: g.id })));
        const entryPrev = new Map<string, any>((await sql(client!, `select distinct on (game_id, team_id) game_id, team_id, payload from public.line_entry_revisions
          where created_at < $1::timestamptz order by game_id, team_id, revision desc`, [inputs!.frozen_now])).map((r: any) => [`${r.game_id}:${r.team_id}`, r.payload]));
        const ppPrev = new Map<string, any[]>();
        for (const r of await sql(client!, `select distinct on (game_id, team_id, unit_number) game_id, team_id, payload from public.line_pp_decisions
          where decided_at < $1::timestamptz order by game_id, team_id, unit_number, revision desc`, [inputs!.frozen_now])) {
          const key = `${r.game_id}:${r.team_id}`;
          ppPrev.set(key, [...ppPrev.get(key) ?? [], r.payload]);
        }
        const claims = claimRows.map((r: any) => r.payload);
        const own = claims.filter((c: any) => itemClaimIds.has(c.id));
        result.item_claims = { total: own.length, bound: own.filter((c: any) => c.binding?.status === "bound").length,
          eligible: own.filter((c: any) => mod.eligibleClaim(c)).map((c: any) => ({ id: c.id, teamId: c.teamId, gameId: c.gameId, kind: c.kind, phase: c.phase, situation: c.unit?.situation ?? null })) };
        result.item_reach_clock = lastTick;
        result.item_reach_targets = targets;
        result.item_reach = itemReach({ mod, claims, itemClaimIds, games, targets, previous: { entry: entryPrev, pp: ppPrev }, now: lastTick,
          carryForward: String(flags.values.LINES_PP_CARRY_FORWARD_ENABLED ?? "").toLowerCase() === "true" });
      }
      save();

      expect(result.load_already_present).toEqual([]);
      expect(result.scope_flags).toEqual([]);
      expect(result.item_reach).toEqual([]);
      expect(Object.keys(simulation).sort()).toEqual(items.map((i) => i.tweetId).sort());
      expect(denied.denied).toEqual([]);
      for (const item of result.items) expect(item.receipt_vs_handler).toEqual([]);
      if (GRANT === "with") {
        expect(result.grant_acl).toBe(GRANTED_ACL);
        expect(result.items.map((i: any) => i.tweetId)).toEqual(items.map((i) => i.tweetId));
        for (const item of result.items) expect(item.job_after?.status).toBe("complete");
        expect(status.control.state).toBe("done");
        expect(status.lines_permission_errors_since_install).toBe(0);
      } else {
        expect(result.grant_acl).toBe(PRE_GRANT_ACL);
        expect(result.items).toHaveLength(1);
        expect(result.items[0].job_after?.failure_stage).toBe("projection_storage");
        expect(status.control.state).toBe("stopped");
        expect(status.control.reason).toBe("a Lines route logged a permission error since install");
        expect(status.lines_permission_errors_since_install).toBeGreaterThan(0);
      }
    } finally {
      vi.useRealTimers();
      globalThis.fetch = realFetch;
      save();
      await proxy.close();
      postgrest.kill();
      await client?.end();
    }
  }, 20 * 60_000);
});
