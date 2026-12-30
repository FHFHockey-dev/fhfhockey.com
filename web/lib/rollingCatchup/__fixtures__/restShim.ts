// A PostgREST-shaped HTTP front for the local test database. It covers only what the rolling producer and the catch-up
// send. PostgreSQL builds every response body, each request is one transaction with transaction-local role and
// request.headers, and an unknown column, operator or function is an error. HTTP semantics are shim-level, not PostgREST.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { spawn } from "node:child_process";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import type { PoolClient } from "pg";
import type { LocalDatabase } from "./localDatabase";

/**
 * With ROLLING_CATCHUP_PGRST (a PostgREST 12.0.2 binary) and ROLLING_CATCHUP_PGRST_LIBPQ, requests go to that real server
 * instead of `answer` below, one server per database. This file then only forwards, records and runs the test hooks.
 */
const PGRST = process.env.ROLLING_CATCHUP_PGRST;
type RealServer = { url: string; stop(): void };
const servers = new Map<string, Promise<RealServer>>();
function realServer(database: LocalDatabase): Promise<RealServer> {
  const known = servers.get(database.name + database.socket);
  if (known) return known;
  const started = (async () => {
    // As in production: 8 s for the authenticator, 1,000 rows a page. The anonymous role stands in for a service-role token.
    await database.owner.query("alter role authenticator set statement_timeout = '8s'");
    const port = await new Promise<number>((resolve) => { const probe = createNetServer(); probe.listen(0, "127.0.0.1", () => { const { port: free } = probe.address() as AddressInfo; probe.close(() => resolve(free)); }); });
    const child = spawn(PGRST!, [], { stdio: "ignore", env: { PATH: process.env.PATH ?? "", DYLD_LIBRARY_PATH: process.env.ROLLING_CATCHUP_PGRST_LIBPQ ?? "", LC_ALL: "C",
      PGRST_DB_URI: `postgresql://authenticator@/${database.name}?host=${encodeURIComponent(database.socket)}&port=5432`, PGRST_DB_SCHEMAS: "public", PGRST_DB_ANON_ROLE: "service_role",
      PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_DB_MAX_ROWS: "1000", PGRST_DB_POOL: "20", PGRST_DB_CHANNEL_ENABLED: "false", PGRST_LOG_LEVEL: "crit" } as unknown as NodeJS.ProcessEnv });
    const url = `http://127.0.0.1:${port}`;
    for (let attempt = 0; ; attempt += 1) {
      const up = await fetch(`${url}/games?select=id&limit=1`).then((response) => response.ok, () => false);
      if (up) break;
      if (attempt > 300 || child.exitCode !== null) throw new Error("PostgREST did not start");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { url, stop: () => { child.kill("SIGTERM"); } };
  })();
  servers.set(database.name + database.socket, started);
  return started;
}
export async function stopRealServer(database: LocalDatabase): Promise<void> {
  const key = database.name + database.socket;
  const running = servers.get(key);
  servers.delete(key);
  (await running?.catch(() => null))?.stop();
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const OPERATORS: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

export type ShimRequest = { method: string; path: string; bytes: number; sha: string; ms: number; headers: IncomingMessage["headers"] };
export type RestShim = {
  url: string;
  requests: ShimRequest[];
  /** The database answering now. The producer binds one URL per process, so a test file keeps one shim and swaps this. */
  database: LocalDatabase;
  /** Runs before a request is answered: tests use it to land a change, delay, or fail at an exact point. */
  before: ((request: { method: string; path: string; body: string }) => Promise<void | { status: number; body: unknown }>) | null;
  /** Runs after a request committed and before its answer is sent (a kill between commit and acknowledgement). */
  after: ((request: { method: string; path: string; body: string }) => Promise<void | { status: number; body: unknown }>) | null;
  close(): Promise<void>;
};

async function answer(client: PoolClient, method: string, url: URL, body: string, prefer: string): Promise<string> {
  const path = url.pathname.replace(/^\/rest\/v1\//, "");
  if (path.startsWith("rpc/")) {
    const name = path.slice(4);
    const args = body ? JSON.parse(body) as Record<string, unknown> : {};
    const { rows: [fn] } = await client.query(
      `select (select split_part(k, '=', 2) from unnest(p.proconfig) k where k like 'statement_timeout=%') as request_timeout,
              p.proargnames as names, p.proretset as retset, array(select pg_catalog.format_type(t, null) from unnest(p.proargtypes) with ordinality u(t, i) order by i) as types
         from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [name]);
    if (!fn) throw Object.assign(new Error(`Could not find the function public.${name}`), { code: "PGRST202", status: 404 });
    // PostgREST hoists the routine setting into the request transaction.
    // A SET on the routine alone is too late to arm this statement's timer.
    if (fn.request_timeout) await client.query("select set_config('statement_timeout', $1, true)", [fn.request_timeout]);
    const inputs = (fn.names ?? []).slice(0, fn.types.length) as string[];
    const unknown = Object.keys(args).filter((key) => !inputs.includes(key));
    if (unknown.length) throw Object.assign(new Error(`Unknown argument ${unknown.join(",")}`), { code: "PGRST202", status: 404 });
    const used = inputs.map((input, index) => ({ input, type: fn.types[index] as string })).filter(({ input }) => input in args);
    const call = `public.${ident(name)}(${used.map(({ input }) => `${ident(input)} := x.${ident(input)}`).join(", ")})`;
    const from = used.length ? `from jsonb_to_record($1::jsonb) as x(${used.map(({ input, type }) => `${ident(input)} ${type}`).join(", ")})` : "";
    const { rows } = await client.query(`select to_json(${call})::text as body ${from}`, used.length ? [JSON.stringify(args)] : []);
    return fn.retset ? `[${rows.map((row) => row.body).join(",")}]` : rows[0]?.body ?? "null";
  }
  const table = `public.${ident(path)}`;
  if (method === "GET") {
    const params: unknown[] = [];
    const where: string[] = [];
    let order = "", limit = "", offset = "", select = "*";
    for (const [key, value] of url.searchParams) {
      if (key === "select") select = value === "*" ? "*" : value.split(",").map((column) => ident(column.trim().replace(/^"|"$/g, ""))).join(", ");
      else if (key === "order") order = ` order by ${value.split(",").map((part) => {
        const [column, ...flags] = part.split(".");
        return `${ident(column)}${flags.includes("desc") ? " desc" : " asc"}${flags.includes("nullsfirst") ? " nulls first" : flags.includes("nullslast") ? " nulls last" : ""}`;
      }).join(", ")}`;
      else if (key === "limit") limit = ` limit ${Number(value)}`;
      else if (key === "offset") offset = ` offset ${Number(value)}`;
      else {
        const [, operator, operand] = /^(\w+)\.([\s\S]*)$/.exec(value) ?? [];
        if (operator === "in") {
          params.push(operand.replace(/^\(|\)$/g, "").split(",").filter(Boolean).map((item) => item.replace(/^"|"$/g, "")));
          where.push(`${ident(key)}::text = any($${params.length}::text[])`);
        } else if (operator === "is" && operand === "null") where.push(`${ident(key)} is null`);
        else if (OPERATORS[operator]) {
          params.push(operand);
          where.push(`${ident(key)} ${OPERATORS[operator]} $${params.length}`);
        } else throw new Error(`Shim: unsupported filter ${key}=${value}`);
      }
    }
    const { rows } = await client.query(
      `select coalesce(json_agg(t), '[]')::text as body from (select ${select} from ${table}${where.length ? ` where ${where.join(" and ")}` : ""}${order}${limit}${offset}) t`, params);
    return rows[0].body;
  }
  if (method === "POST") {
    const parsed = JSON.parse(body) as Record<string, unknown> | Record<string, unknown>[];
    const batch = Array.isArray(parsed) ? parsed : [parsed];
    if (!batch.length) return "[]";
    const columns = [...new Set(batch.flatMap((row) => Object.keys(row)))];
    const list = columns.map(ident).join(", ");
    const conflict = url.searchParams.get("on_conflict");
    const merge = prefer.includes("resolution=merge-duplicates");
    const target = conflict ? `(${conflict.split(",").map((column) => ident(column.trim())).join(", ")})` : "";
    await client.query(
      `insert into ${table} (${list}) select ${list} from json_populate_recordset(null::${table}, $1::json)` +
        (merge ? ` on conflict ${target} do update set ${columns.map((column) => `${ident(column)} = excluded.${ident(column)}`).join(", ")}` : ""),
      [JSON.stringify(batch)]);
    return "";
  }
  throw new Error(`Shim: unsupported ${method} ${path}`);
}

// Taken before any test wraps fetch: the shim's own traffic is never part of a recording.
const passThrough = globalThis.fetch;

export async function startRestShim(database: LocalDatabase): Promise<RestShim> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => void (async () => {
      const body = Buffer.concat(chunks as unknown as Uint8Array[]).toString("utf8");
      const method = request.method ?? "GET";
      const path = request.url ?? "/";
      const startedAt = performance.now();
      const send = (status: number, text: string) => {
        shim.requests.push({ method, path, bytes: Buffer.byteLength(text), sha: createHash("sha256").update(text).digest("hex"), ms: performance.now() - startedAt, headers: request.headers });
        response.writeHead(status, { "content-type": "application/json" });
        response.end(text);
      };
      try {
        const early = await shim.before?.({ method, path, body });
        if (early) return send(early.status, JSON.stringify(early.body));
        if (PGRST) {
          const { url: origin } = await realServer(shim.database);
          const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !["host", "connection", "content-length", "authorization", "apikey", "accept-encoding", "expect", "transfer-encoding"].includes(name)).map(([name, value]) => [name, String(value)]));
          const real = await passThrough(origin + path.replace(/^\/rest\/v1/, ""), { method, headers, body: method === "GET" ? undefined : body });
          const answered = await real.text();
          const late = await shim.after?.({ method, path, body });
          if (late) return send(late.status, JSON.stringify(late.body));
          return send(real.status, answered);
        }
        const client = await shim.database.authenticator.connect();
        let text: string;
        try {
          await client.query("begin");
          await client.query("select set_config('role', 'service_role', true), set_config('request.headers', $1, true), set_config('statement_timeout', '8s', true)",
            [JSON.stringify(request.headers)]);
          text = await answer(client, method, new URL(path, "http://127.0.0.1"), body, String(request.headers.prefer ?? ""));
          await client.query("commit");
        } catch (error) {
          await client.query("rollback").catch(() => undefined);
          throw error;
        } finally {
          client.release();
        }
        const late = await shim.after?.({ method, path, body });
        if (late) return send(late.status, JSON.stringify(late.body));
        send(method === "POST" && !path.includes("/rpc/") ? 201 : 200, text);
      } catch (error) {
        const failure = error as { message?: string; code?: string; detail?: string; hint?: string; status?: number };
        send(failure.status ?? 400, JSON.stringify({ message: failure.message ?? String(error), code: failure.code ?? null, details: failure.detail ?? null, hint: failure.hint ?? null }));
      }
    })());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const shim: RestShim = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests: [], database, before: null, after: null,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
  return shim;
}
