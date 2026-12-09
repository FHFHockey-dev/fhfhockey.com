// @vitest-environment node
// Lines BATCH-1 route harness: the real update-lines-ccc / update-line-sources handlers against a disposable
// prod-shaped Postgres behind a local PostgREST, network denied, clock frozen at the production read's instant.
// Opt-in only (LINES_REPLAY_ROUTE=1); `npm test` skips it. Driven by scripts/lines-replay-route-harness.sh, which builds
// the cluster and (for the deployed handlers) runs this file inside an export of web/ at 40e8ce1d9.
// It refuses, naming everything missing, unless every input is present: the pinned PostgREST binary, the production
// read's output (kept outside the repo), the cluster socket, the batch-1 packet, the grant packet and the flag file.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  BATCH1_ITEMS, COUNTED_TABLES, checkRequirements, countsSql, createNetworkDeniedFetch, diffCounts, loadRouteInputs,
  loadRowsSql, mockResponse, newJwtSecret, refusal, replayRequest, routeStubs, sha256File, signJwt, startPostgrest,
  startRestProxy, ROUTE_FLAG_NAMES,
} from "./linesReplayRoute/harness";

const OPT_IN = process.env.LINES_REPLAY_ROUTE === "1";
const SELFTEST = process.env.LINES_REPLAY_ROUTE_SELFTEST === "1";
const GRANT = process.env.LINES_REPLAY_GRANT === "without" ? "without" : "with";
const RESULT = process.env.LINES_REPLAY_RESULT ?? path.join(os.tmpdir(), `lines-replay-route-${GRANT}.json`);
const HANDLER_ROOT = process.env.LINES_REPLAY_HANDLER_ROOT ?? path.resolve(__dirname, "..", "..");

/** Receipt keys compared to the handler's own writes; the receipt must equal them (the item is the only writer). */
const RECEIPT_TO_TABLE: Record<string, string> = {
  projection_reports: "tweet_projection_reports", player_events: "tweet_player_events", alias_queue: "lineup_unresolved_player_names",
  line_source_captures: "line_source_captures", line_claim_revisions: "line_claim_revisions", line_claim_relations: "line_claim_relations",
  line_entry_revisions_team: "line_entry_revisions", line_pp_decisions_team: "line_pp_decisions",
};
/** Keyed by game, so it can be smaller than the handler's all-game writes: reported, compared as receipt <= handler. */
const RECEIPT_SUBSET = { line_game_state_observations_game: "line_game_state_observations" };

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

async function sql(client: pg.Client, text: string) {
  const result: any = await client.query(text);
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

function simulationLedger(batch1Dir: string) {
  try {
    const checks = JSON.parse(readFileSync(path.join(batch1Dir, "results", "pg15-batch1-rehearsal.json"), "utf8")).checks as any[];
    const out: Record<string, unknown> = {};
    for (const check of checks) {
      const match = /^receipt (\d+) \(team \d+\): rows written = what the route actually wrote/.exec(check.check);
      if (match) out[match[1]] = check.detail?.route;
    }
    return out;
  } catch {
    return {};
  }
}

describe.skipIf(!OPT_IN)("Lines BATCH-1 route harness (real handlers, real database)", () => {
  it(`replays the five items through the real handlers (grant: ${GRANT})`, async () => {
    const result: any = { at: new Date().toISOString(), grant: GRANT, selftest: SELFTEST, handlerRoot: HANDLER_ROOT, steps: [] };
    const save = () => { mkdirSync(path.dirname(RESULT), { recursive: true }); writeFileSync(RESULT, JSON.stringify(result, null, 1) + "\n"); };
    const requirements = checkRequirements(process.env, { allowSynthetic: SELFTEST });
    result.requirements = requirements;
    const env = process.env;
    const dbReady = requirements.find((r) => r.name === "LINES_REPLAY_DB_SOCKET")!.ok;
    const inputsReady = requirements.find((r) => r.name === "LINES_REPLAY_ROUTE_INPUTS")!.ok;
    const batch1Ready = requirements.find((r) => r.name === "LINES_REPLAY_BATCH1_DIR")!.ok;

    let client: pg.Client | null = null;
    if (dbReady) {
      client = new pg.Client({ host: env.LINES_REPLAY_DB_SOCKET, port: Number(env.LINES_REPLAY_DB_PORT), user: "postgres", database: "postgres" });
      await client.connect();
      result.server = (await sql(client, "select version() as v"))[0].v;
    }
    if (batch1Ready) {
      const sums = Object.fromEntries(readFileSync(path.join(env.LINES_REPLAY_BATCH1_DIR!, "SHA256SUMS"), "utf8").trim().split("\n")
        .map((line) => line.split(/\s+/)).map(([sha, file]) => [file, sha]));
      result.batch1_files = Object.fromEntries(["sql/00-preflight.sql", "sql/10-install.sql", "sql/20-status.sql"].map((f) =>
        [f, sha256File(path.join(env.LINES_REPLAY_BATCH1_DIR!, f)) === sums[f] ? "matches SHA256SUMS" : "DIFFERS from SHA256SUMS"]));
    }
    // Everything that does not need PostgREST runs before the refusal, so a refusal shows what is genuinely missing.
    if (client && inputsReady) {
      const inputs = loadRouteInputs(env.LINES_REPLAY_ROUTE_INPUTS!, { allowSynthetic: SELFTEST });
      await sql(client, NET_STANDINS);
      result.load_report = (await sql(client, loadRowsSql(inputs)))[0]?.load_report;
      result.steps.push("loaded route inputs");
      const short = (result.load_report ?? []).filter((r: any) => r.inserted !== r.given);
      if (short.length) result.load_already_present = short;
    }
    const refused = refusal(requirements);
    if (SELFTEST) {
      // Synthetic inputs never drive the handlers. The selftest proves the rest of the path: the cluster loads, the packet
      // files match their seal, the unmodified handler modules resolve and import with the network denied, and the only
      // thing still missing is what only a yes can supply.
      const probe = createNetworkDeniedFetch("http://127.0.0.1:9", []);
      const realFetch = globalThis.fetch;
      globalThis.fetch = probe.fetch;
      try {
        result.handler_modules = {};
        for (const route of ["update-lines-ccc", "update-line-sources"]) {
          const mod = await import(path.join(HANDLER_ROOT, "pages", "api", "v1", "db", `${route}.ts`));
          result.handler_modules[route] = typeof mod.default;
        }
      } finally {
        globalThis.fetch = realFetch;
      }
      result.import_network_calls = probe.denied;
      result.refusal = refused;
      save();
      await client?.end();
      expect(result.handler_modules).toEqual({ "update-lines-ccc": "function", "update-line-sources": "function" });
      expect(probe.denied).toEqual([]);
      expect(result.load_report?.every((r: any) => r.inserted === r.given)).toBe(true);
      expect(Object.values(result.batch1_files ?? {})).toEqual(["matches SHA256SUMS", "matches SHA256SUMS", "matches SHA256SUMS"]);
      expect(requirements.filter((r) => !r.ok).map((r) => r.name)).toEqual(env.POSTGREST_BIN ? [] : ["POSTGREST_BIN"]);
      return;
    }
    if (refused) {
      result.refusal = refused;
      save();
      await client?.end();
      throw new Error(refused);
    }

    // ---------- the real run ----------
    const inputs = loadRouteInputs(env.LINES_REPLAY_ROUTE_INPUTS!);
    const flags = JSON.parse(readFileSync(env.LINES_REPLAY_FLAGS!, "utf8"));
    const jwtSecret = newJwtSecret();
    const pgrstPort = await freePort();
    const postgrest = await startPostgrest({ bin: env.POSTGREST_BIN!, socketDir: env.LINES_REPLAY_DB_SOCKET!, dbPort: env.LINES_REPLAY_DB_PORT!,
      jwtSecret, serverPort: pgrstPort });
    const proxy = await startRestProxy(pgrstPort);
    const denied = createNetworkDeniedFetch(proxy.origin, routeStubs(inputs));
    const realFetch = globalThis.fetch;
    try {
      Object.assign(process.env, {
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
      // The build is production's pre-grant state. "with" applies the grant packet's 10-grant.sql; "without" applies nothing
      // (90-rollback.sql refuses unless the grant is in place) and checks the pre-grant ACL instead.
      if (GRANT === "with") {
        await sql(client!, readFileSync(path.join(env.LINES_REPLAY_GRANT_DIR!, "10-grant.sql"), "utf8"));
        result.steps.push("applied 10-grant.sql");
      }
      result.grant_acl = (await sql(client!, "select proacl::text as acl from pg_proc where oid = 'public.alias_review_projection_original(jsonb)'::regprocedure"))[0]?.acl;
      expect(result.grant_acl).toBe(GRANT === "with" ? "{postgres=X/postgres,service_role=X/postgres}" : "{postgres=X/postgres}");

      globalThis.fetch = denied.fetch;
      vi.useFakeTimers({ now: new Date(inputs.frozen_now), toFake: ["Date"] });
      const handlers: Record<string, any> = {};
      const handlerFor = async (route: string) => {
        handlers[route] ??= (await import(path.join(HANDLER_ROOT, "pages", "api", "v1", "db", `${route}.ts`))).default;
        return handlers[route];
      };

      const b1 = env.LINES_REPLAY_BATCH1_DIR!;
      result.preflight = (await sql(client!, readFileSync(path.join(b1, "sql", "00-preflight.sql"), "utf8")))[0];
      await sql(client!, readFileSync(path.join(b1, "sql", "10-install.sql"), "utf8"));
      result.steps.push("installed batch-1");
      const seen = new Set<number>();
      const items: any[] = [];
      for (let tick = 0; tick < 40; tick++) {
        const outcome = (await sql(client!, "select fhfh_internal.lines_replay_batch1_tick() as r"))[0].r as string;
        result.steps.push(`tick: ${outcome}`);
        const requests = await sql(client!, "select id, url, headers from net._rehearsal_requests order by id");
        for (const request of requests.filter((r: any) => !seen.has(Number(r.id)))) {
          seen.add(Number(request.id));
          const { route, req } = replayRequest(request.url, request.headers);
          const before = (await sql(client!, countsSql()))[0].counts;
          const stubbedBefore = denied.calls.length;
          const res = mockResponse();
          let thrown: string | null = null;
          try {
            await (await handlerFor(route))(req, res);
          } catch (error: any) {
            thrown = error?.message ?? String(error);
          }
          const after = (await sql(client!, countsSql()))[0].counts;
          await client!.query("insert into net._http_response(id, status_code, timed_out) values ($1, $2, false)", [request.id, thrown ? 500 : res.statusCode]);
          items.push({ tweetId: req.query.tweetId, route, status: thrown ? 500 : res.statusCode, thrown,
            body: JSON.stringify(res.body ?? null).slice(0, 2000), handler_writes: diffCounts(before, after),
            stubbed_calls: denied.calls.slice(stubbedBefore) });
        }
        if (outcome === "done" || outcome.startsWith("stopped") || outcome.startsWith("paused")) break;
      }
      vi.useRealTimers();
      globalThis.fetch = realFetch;
      const status = (await sql(client!, readFileSync(path.join(b1, "sql", "20-status.sql"), "utf8")))[0];
      const statusJson = status[Object.keys(status)[0]];
      const receipts: Record<string, any> = Object.fromEntries((statusJson.receipts ?? []).map((r: any) => [r.item.tweet_id, r]));
      const simulation = simulationLedger(b1);
      result.items = items.map((item) => {
        const receipt = receipts[item.tweetId];
        const written = receipt?.rows_keyed_to_item?.written ?? {};
        const differences: string[] = [];
        for (const [key, table] of Object.entries(RECEIPT_TO_TABLE)) {
          if (Number(written[key] ?? 0) !== Number(item.handler_writes[table] ?? 0)) differences.push(`${key}: receipt ${written[key]} vs handler ${item.handler_writes[table]}`);
        }
        for (const [key, table] of Object.entries(RECEIPT_SUBSET)) {
          if (Number(written[key] ?? 0) > Number(item.handler_writes[table] ?? 0)) differences.push(`${key}: receipt ${written[key]} > handler ${item.handler_writes[table]}`);
        }
        return { ...item, receipt_written: written, receipt_state: receipt?.state, job_after: receipt?.job?.after,
          simulation_ledger: simulation[item.tweetId] ?? null, receipt_vs_handler: differences };
      });
      result.control = statusJson.control;
      result.by_state = statusJson.by_state;
      result.denied_network = denied.denied;
      result.counted_tables = COUNTED_TABLES;
      save();

      expect(denied.denied).toEqual([]);
      for (const item of result.items) expect(item.receipt_vs_handler).toEqual([]);
      if (GRANT === "with") {
        expect(result.items.map((i: any) => i.tweetId)).toEqual(BATCH1_ITEMS.map((i) => i.tweetId));
        for (const item of result.items) expect(item.job_after?.status).toBe("complete");
        expect(statusJson.control.state).toBe("done");
      } else {
        expect(result.items).toHaveLength(1);
        expect(result.items[0].job_after?.failure_stage).toBe("projection_storage");
        expect(statusJson.control.state).toBe("stopped");
        const audit = await sql(client!, "select details::text as d from public.cron_job_audit order by run_time desc limit 1");
        expect(audit[0]?.d ?? "").toMatch(/permission denied/);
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
