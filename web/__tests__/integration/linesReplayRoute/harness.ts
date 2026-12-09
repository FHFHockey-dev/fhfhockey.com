// Lines BATCH-1 route harness: run the real update-lines-ccc / update-line-sources handlers offline, against a
// disposable prod-shaped Postgres behind a local PostgREST, with the network denied. Test-only code: nothing here is
// imported by the app. The production inputs (tweet text) never live in this repository: the harness reads them from a
// path given at run time and refuses when they are missing. See lines-replay-route.realdb.test.ts.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";

/** PostgREST v12.0.2 macos-x64, the binary K1's rebuild recipe pins (k1/prestage/bprime/README.md). */
export const PINNED_POSTGREST_SHA256 = "daaba6a6356a3faee2fdccf229684f3d5a5b0054a93d2d0a68fed6479b1f23da";
/** The deployed build whose handlers the production read was traced from. */
export const ROUTE_COMMIT = "40e8ce1d9";
export const ROUTE_INPUTS_FILE = "READ-ROUTE-INPUTS.output.json";

export type Batch1Item = { tbl: string; id: string; tweetId: string; src: string; team: number; reportDate: string; gameId: number | null; receivedAt: string };

/** The five BATCH-1 items, in send order, from the sealed packet (batch-1/inputs/PICK.json). No production id lives in this repository. */
export function loadBatch1Items(batch1Dir: string): Batch1Item[] {
  const pick = JSON.parse(readFileSync(path.join(batch1Dir, "inputs", "PICK.json"), "utf8"));
  const items = (pick.chosen_in_send_order ?? []).map((x: any) => ({ tbl: x.tbl, id: x.id, tweetId: x.tweet_id, src: x.src, team: Number(x.team),
    reportDate: x.report_date, gameId: x.game_id == null ? null : Number(x.game_id), receivedAt: x.received_at }));
  if (items.length !== 5) throw new Error(`PICK.json lists ${items.length} items, not 5`);
  return items;
}

/** Load order for the read's rows (parents before children). */
export const LOAD_ORDER = [
  "seasons", "teams", "team_season", "games", "players", "rosters", "tweet_player_memberships", "fhfh_player_identities",
  "fhfh_player_identity_aliases", "lineup_player_name_aliases", "lines_ccc_ifttt_events", "line_source_ifttt_events",
  "tweet_pipeline_jobs", "lines_ccc", "line_source_snapshots", "tweet_player_events", "player_status_history",
  "tweet_projection_reports", "tweet_pattern_review_items", "line_game_state_observations", "line_source_captures",
  "line_claim_revisions", "line_claim_relations", "line_entry_revisions", "line_pp_decisions", "lineup_unresolved_player_names",
] as const;

export const PART_FOR_TABLE: Record<string, string> = {
  lines_ccc_ifttt_events: "ev_ccc", line_source_ifttt_events: "ev_ls", tweet_pipeline_jobs: "jobs", lines_ccc: "snap_ccc",
  line_source_snapshots: "snap_ls", seasons: "seasons", team_season: "team_season", teams: "teams", games: "games",
  rosters: "rosters", tweet_player_memberships: "memberships", fhfh_player_identities: "identities",
  fhfh_player_identity_aliases: "identity_aliases", lineup_player_name_aliases: "name_aliases", players: "players",
  tweet_player_events: "tweet_player_events", player_status_history: "player_status_history",
  tweet_projection_reports: "projection_reports", tweet_pattern_review_items: "review_items",
  line_game_state_observations: "states", line_claim_revisions: "claims", line_source_captures: "captures",
  line_claim_relations: "relations", line_entry_revisions: "entries", line_pp_decisions: "pp",
  lineup_unresolved_player_names: "unresolved",
};

export type RouteInputs = {
  frozen_now: string;
  commit: string;
  synthetic?: boolean;
  part_rows: Record<string, number>;
  caps: Record<string, number>;
  rows: Record<string, Record<string, unknown>[] | null>;
};

export function sha256File(file: string): string {
  return createHash("sha256").update(new Uint8Array(readFileSync(file))).digest("hex");
}

/**
 * Read and check the production read's output. Accepts the bare object or the connector's row shape
 * ([{ route_inputs: {...} }]). Refuses (throws) on anything that would make the run unfaithful.
 */
export function loadRouteInputs(dir: string, opts: { allowSynthetic?: boolean; items?: Batch1Item[] } = {}): RouteInputs {
  const file = path.join(dir, ROUTE_INPUTS_FILE);
  if (!existsSync(file)) throw new Error(`route inputs missing: ${file}`);
  let parsed: any = JSON.parse(readFileSync(file, "utf8"));
  if (Array.isArray(parsed)) parsed = parsed[0];
  if (parsed && parsed.route_inputs) parsed = parsed.route_inputs;
  const inputs = parsed as RouteInputs;
  const problems: string[] = [];
  if (!inputs || typeof inputs !== "object") throw new Error(`route inputs unreadable: ${file}`);
  if (inputs.synthetic && !opts.allowSynthetic) problems.push("synthetic inputs are only accepted in selftest mode");
  if (!inputs.synthetic && inputs.commit !== ROUTE_COMMIT) problems.push(`commit ${inputs.commit} is not ${ROUTE_COMMIT}`);
  if (!inputs.frozen_now || Number.isNaN(Date.parse(inputs.frozen_now))) problems.push("frozen_now missing or not a timestamp");
  for (const table of LOAD_ORDER) {
    const part = PART_FOR_TABLE[table];
    const n = (inputs.rows?.[table] ?? []).length;
    if (inputs.part_rows?.[part] !== n) problems.push(`${table}: ${n} rows but part_rows.${part} = ${inputs.part_rows?.[part]}`);
    if (inputs.caps?.[part] !== undefined && n >= inputs.caps[part]) problems.push(`${table}: ${n} rows reached its cap; re-read narrower`);
  }
  if (!inputs.synthetic) {
    const events = [...(inputs.rows.lines_ccc_ifttt_events ?? []), ...(inputs.rows.line_source_ifttt_events ?? [])];
    if (!opts.items) problems.push("the five items are unknown (LINES_REPLAY_BATCH1_DIR/inputs/PICK.json)");
    for (const item of opts.items ?? []) {
      if (!events.some((row: any) => row.id === item.id && row.tweet_id === item.tweetId)) {
        problems.push(`item ${item.id} (${item.tweetId}) is not in the read's event rows`);
      }
    }
  }
  if (problems.length) throw new Error(`route inputs refused (${file}):\n- ${problems.join("\n- ")}`);
  return inputs;
}

export type Requirement = { name: string; ok: boolean; detail: string };

/**
 * Every precondition of a real run, checked together so a refusal names everything missing at once.
 * env: POSTGREST_BIN, LINES_REPLAY_ROUTE_INPUTS, LINES_REPLAY_DB_SOCKET, LINES_REPLAY_DB_PORT, LINES_REPLAY_BATCH1_DIR,
 * LINES_REPLAY_GRANT_DIR.
 */
export function checkRequirements(env: Record<string, string | undefined>, opts: { allowSynthetic?: boolean } = {}): Requirement[] {
  const req: Requirement[] = [];
  const bin = env.POSTGREST_BIN;
  if (!bin) req.push({ name: "POSTGREST_BIN", ok: false, detail: "not set (PostgREST v12.0.2, pinned sha256 " + PINNED_POSTGREST_SHA256.slice(0, 12) + "…)" });
  else if (!existsSync(bin) || !statSync(bin).isFile()) req.push({ name: "POSTGREST_BIN", ok: false, detail: `no file at ${bin}` });
  else {
    const sha = sha256File(bin);
    req.push({ name: "POSTGREST_BIN", ok: sha === PINNED_POSTGREST_SHA256, detail: sha === PINNED_POSTGREST_SHA256 ? "pinned sha256 matches" : `sha256 ${sha} is not the pinned ${PINNED_POSTGREST_SHA256}` });
  }
  let items: Batch1Item[] | undefined;
  try {
    items = env.LINES_REPLAY_BATCH1_DIR ? loadBatch1Items(env.LINES_REPLAY_BATCH1_DIR) : undefined;
  } catch {
    items = undefined;
  }
  const dir = env.LINES_REPLAY_ROUTE_INPUTS;
  if (!dir) req.push({ name: "LINES_REPLAY_ROUTE_INPUTS", ok: false, detail: "not set (lines-replay-20261208/route-inputs/, outside the repo)" });
  else {
    try {
      const inputs = loadRouteInputs(dir, { ...opts, items });
      req.push({ name: "LINES_REPLAY_ROUTE_INPUTS", ok: true, detail: `${inputs.synthetic ? "synthetic" : "production"} inputs, frozen_now ${inputs.frozen_now}` });
    } catch (error: any) {
      req.push({ name: "LINES_REPLAY_ROUTE_INPUTS", ok: false, detail: error.message });
    }
  }
  const socket = env.LINES_REPLAY_DB_SOCKET;
  const port = env.LINES_REPLAY_DB_PORT;
  const sockFile = socket && port ? path.join(socket, `.s.PGSQL.${port}`) : "";
  req.push({ name: "LINES_REPLAY_DB_SOCKET", ok: Boolean(sockFile && existsSync(sockFile)),
    detail: sockFile ? (existsSync(sockFile) ? `socket ${sockFile}` : `no socket at ${sockFile}`) : "LINES_REPLAY_DB_SOCKET and LINES_REPLAY_DB_PORT must name a disposable cluster's Unix socket" });
  const batch1 = env.LINES_REPLAY_BATCH1_DIR;
  const needed = ["sql/00-preflight.sql", "sql/10-install.sql", "sql/20-status.sql", "inputs/PICK.json", "SHA256SUMS"];
  const absent = batch1 ? needed.filter((f) => !existsSync(path.join(batch1, f))) : needed;
  req.push({ name: "LINES_REPLAY_BATCH1_DIR", ok: Boolean(batch1) && absent.length === 0,
    detail: batch1 ? (absent.length ? `missing ${absent.join(", ")} under ${batch1}` : batch1) : "not set (lines-replay-20261208/batch-1/)" });
  const grant = env.LINES_REPLAY_GRANT_DIR;
  const grantFiles = ["10-grant.sql"];
  const grantAbsent = grant ? grantFiles.filter((f) => !existsSync(path.join(grant, f))) : grantFiles;
  req.push({ name: "LINES_REPLAY_GRANT_DIR", ok: Boolean(grant) && grantAbsent.length === 0,
    detail: grant ? (grantAbsent.length ? `missing ${grantAbsent.join(", ")} under ${grant}` : grant) : "not set (lines-grant-20261208/results/live/packet-v1/)" });
  const flags = env.LINES_REPLAY_FLAGS;
  let flagDetail = "not set (batch-1/inputs/ROUTE-FLAGS.json: production's pipeline flag values)";
  let flagOk = false;
  if (flags) {
    try {
      const parsed = JSON.parse(readFileSync(flags, "utf8"));
      const missing = ROUTE_FLAG_NAMES.filter((name) => !(name in (parsed.values ?? {})));
      // A real run uses production's values, so it needs them confirmed; the selftest only needs the file to parse.
      const unconfirmed = !opts.allowSynthetic && parsed.confirmed !== true;
      flagOk = missing.length === 0 && !unconfirmed;
      flagDetail = missing.length ? `${flags} lacks ${missing.join(", ")}`
        : unconfirmed ? `${flags} is not confirmed against production's env ("confirmed": true): ${parsed.status ?? "no status"}`
        : `${flags} (${parsed.status ?? "no status"})`;
    } catch (error: any) {
      flagDetail = `${flags}: ${error.message}`;
    }
  }
  req.push({ name: "LINES_REPLAY_FLAGS", ok: flagOk, detail: flagDetail });
  return req;
}

/**
 * Every behaviour switch the two handlers' import closure reads at 40e8ce1d9 (esbuild metafile of both entry points, then
 * every process.env and forgeEnv read in those 117 files). Values come from LINES_REPLAY_FLAGS; null means unset.
 */
export const ROUTE_FLAG_NAMES = [
  "TWEET_PIPELINE_INTERPRETATION_ENABLED", "TWEET_PIPELINE_PUBLISHING_ENABLED", "TWEET_CLAIMS_MODE", "TWEET_CLAIMS_EVALUATION_ID",
  "TWEET_CLAIMS_EVALUATION_START_AT", "TWEET_CLAIMS_EVALUATION_END_AT", "TWEET_CLAIMS_EVALUATION_MAX_SAMPLES",
  "LINES_OBSERVATIONS_ENABLED", "LINES_ENTRY_SERVING_ENABLED", "LINES_PP_CARRY_FORWARD_ENABLED", "START_CHART_GAME_REVISIONS",
  "STARTER_BOARD_CAPTURE_ENABLED", "STARTER_BOARD_COMPUTE_ENABLED", "STARTER_BOARD_SERVING_ENABLED", "STARTER_BOARD_CHALLENGER_ENABLED",
  "STARTER_BOARD_SCHEDULER_ENABLED", "STARTER_BOARD_CANARY_GAME_IDS",
] as const;

/** PostgREST settings that change what the handlers read; Supabase's defaults unless LINES_REPLAY_FLAGS says otherwise. */
export type PostgrestSettings = { dbSchemas: string; dbExtraSearchPath: string; dbMaxRows: number | null };
export function postgrestSettings(flags: any): PostgrestSettings {
  const p = flags?.postgrest ?? {};
  return { dbSchemas: p.db_schemas ?? "public", dbExtraSearchPath: p.db_extra_search_path ?? "public, extensions",
    dbMaxRows: p.db_max_rows === null ? null : Number(p.db_max_rows ?? 1000) };
}

export function refusal(requirements: Requirement[]): string | null {
  const missing = requirements.filter((r) => !r.ok);
  return missing.length ? `lines replay route harness refused; missing:\n${missing.map((r) => `- ${r.name}: ${r.detail}`).join("\n")}` : null;
}

function b64url(input: string) {
  return Buffer.from(input, "utf8").toString("base64url");
}

/** HS256 JWT for the local PostgREST (local secret only; production keys are never used). */
export function signJwt(payload: Record<string, unknown>, secret: string): string {
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

export function newJwtSecret(): string {
  return randomBytes(32).toString("hex");
}

/** Supabase's gateway serves PostgREST under /rest/v1; this local proxy strips that prefix (127.0.0.1 only). */
export async function startRestProxy(upstreamPort: number): Promise<{ port: number; origin: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (!url.startsWith("/rest/v1")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: `not proxied: ${url}` }));
      return;
    }
    const upstream = http.request({ host: "127.0.0.1", port: upstreamPort, method: req.method, path: url.slice("/rest/v1".length) || "/",
      headers: { ...req.headers, host: `127.0.0.1:${upstreamPort}` } }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    upstream.on("error", (error) => {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: `upstream error: ${error.message}` }));
    });
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port as number;
  return { port, origin: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** Start the pinned PostgREST against the disposable cluster's Unix socket; resolves once it answers. */
export async function startPostgrest(args: { bin: string; socketDir: string; dbPort: string; jwtSecret: string; serverPort: number;
  settings: PostgrestSettings }): Promise<ChildProcess> {
  if (sha256File(args.bin) !== PINNED_POSTGREST_SHA256) throw new Error("POSTGREST_BIN is not the pinned binary");
  const child = spawn(args.bin, [], {
    env: {
      PATH: process.env.PATH ?? "",
      PGRST_DB_URI: `postgres://authenticator@/postgres?host=${encodeURIComponent(args.socketDir)}&port=${args.dbPort}`,
      PGRST_DB_SCHEMAS: args.settings.dbSchemas,
      PGRST_DB_EXTRA_SEARCH_PATH: args.settings.dbExtraSearchPath,
      ...(args.settings.dbMaxRows == null ? {} : { PGRST_DB_MAX_ROWS: String(args.settings.dbMaxRows) }),
      PGRST_DB_ANON_ROLE: "anon",
      PGRST_JWT_SECRET: args.jwtSecret,
      PGRST_SERVER_HOST: "127.0.0.1",
      PGRST_SERVER_PORT: String(args.serverPort),
      PGRST_DB_CHANNEL_ENABLED: "false",
    } as Record<string, string> as unknown as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`PostgREST exited with ${child.exitCode}`);
    try {
      const response = await realFetch(`http://127.0.0.1:${args.serverPort}/`);
      if (response.status < 500) return child;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  child.kill();
  throw new Error("PostgREST did not answer within 30 s");
}

const realFetch: typeof fetch = globalThis.fetch.bind(globalThis);

export type StubbedCall = { url: string; method: string; stub: string; status: number };
export type FetchStub = { name: string; match: (url: URL, init?: RequestInit) => boolean; respond: (url: URL, init?: RequestInit) => Response | Promise<Response> };

/**
 * A global fetch that lets only the local PostgREST proxy through, answers the known external calls from stubs, and
 * throws on anything else. Every stubbed call is logged.
 */
export function createNetworkDeniedFetch(allowedOrigin: string, stubs: FetchStub[]) {
  const calls: StubbedCall[] = [];
  const denied: string[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    if (url.origin === allowedOrigin) return realFetch(input as any, init);
    const stub = stubs.find((s) => s.match(url, init));
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? (input as Request).method : "GET")).toUpperCase();
    if (stub) {
      const response = await stub.respond(url, init);
      calls.push({ url: url.href, method, stub: stub.name, status: response.status });
      return response;
    }
    denied.push(url.href);
    throw new Error(`network denied: ${method} ${url.href}`);
  }) as typeof fetch;
  return { fetch: fn, calls, denied };
}

/**
 * The external calls the trace found reachable (ROUTE-HARNESS-PLAN.md), answered offline. Fixtures come from the loaded rows
 * or from <route inputs>/nhl/ when present (public NHL files for the window games, if the yes includes fetching them);
 * without one, play-by-play and the HTML report answer 404, which the deployed code treats as "official evidence
 * unavailable" (officialPowerPlay.ts readOfficialPowerPlayEvidence). t.co is deliberately absent: a call fails the run.
 */
export function routeStubs(inputs: RouteInputs, fixtureDir?: string): FetchStub[] {
  const events = [...(inputs.rows.lines_ccc_ifttt_events ?? []), ...(inputs.rows.line_source_ifttt_events ?? [])] as any[];
  const games = (inputs.rows.games ?? []) as any[];
  const states = (inputs.rows.line_game_state_observations ?? []) as any[];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fixture = (name: string) => {
    const file = fixtureDir ? path.join(fixtureDir, "nhl", name) : "";
    return file && existsSync(file) ? readFileSync(file, "utf8") : null;
  };
  return [
    {
      name: "oembed",
      match: (url) => url.hostname === "publish.twitter.com" && url.pathname === "/oembed",
      respond: (url) => {
        const target = url.searchParams.get("url") ?? "";
        const id = target.match(/status\/(\d+)/)?.[1];
        const event = events.find((e) => e.tweet_id === id);
        if (!event) return json({ error: "no stored tweet for this id" }, 404);
        const cached = event.raw_payload?.linesCccOembed?.wrapper;
        if (cached?.data) return json(cached.data);
        return json({ url: event.link_to_tweet ?? target, author_name: event.source_account ?? event.username ?? "",
          html: `<blockquote><p>${String(event.text ?? "").replace(/</g, "&lt;")}</p>&mdash; ${event.username ?? ""}</blockquote>` });
      },
    },
    {
      name: "nhl-landing",
      match: (url) => url.hostname === "api-web.nhle.com" && /^\/v1\/gamecenter\/\d+\/landing$/.test(url.pathname),
      respond: (url) => {
        const id = Number(url.pathname.split("/")[3]);
        const stored = fixture(`${id}-landing.json`);
        if (stored) return new Response(stored, { status: 200, headers: { "content-type": "application/json" } });
        const game = games.find((g) => Number(g.id) === id);
        if (!game) return json({ message: "unknown game" }, 404);
        // No fixture: a terminal stored state stays final; otherwise the state follows the schedule (FUT before the start,
        // LIVE for 3.5 h, then OFF). Recorded per call, so a reader can see which games got a derived state.
        const latest = states.filter((s) => Number(s.game_id) === id).sort((a, b) => String(b.observed_at).localeCompare(String(a.observed_at)))[0];
        const start = game.startTime ? new Date(game.startTime).getTime() : NaN;
        const now = Date.now();
        const gameState = (latest?.payload?.phase ?? latest?.phase) === "final" ? "OFF" : !(start <= now) ? "FUT" : now - start < 3.5 * 3600_000 ? "LIVE" : "OFF";
        return json({ id, gameDate: game.date, startTimeUTC: game.startTime, gameState, gameScheduleState: "OK",
          homeTeam: { id: game.homeTeamId }, awayTeam: { id: game.awayTeamId } });
      },
    },
    {
      name: "nhl-play-by-play",
      match: (url) => url.hostname === "api-web.nhle.com" && /^\/v1\/gamecenter\/\d+\/play-by-play$/.test(url.pathname),
      respond: (url) => {
        const stored = fixture(`${url.pathname.split("/")[3]}-play-by-play.json`);
        return stored ? new Response(stored, { status: 200, headers: { "content-type": "application/json" } }) : json({ message: "no fixture" }, 404);
      },
    },
    {
      name: "nhl-htmlreport",
      match: (url) => url.hostname === "www.nhl.com" && url.pathname.startsWith("/scores/htmlreports/"),
      respond: (url) => {
        const stored = fixture(path.basename(url.pathname));
        return stored ? new Response(stored, { status: 200, headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
      },
    },
    {
      name: "conflict-review",
      match: (url, init) => url.pathname === "/api/v1/player-forecasts/send-conflict-review" && (init?.method ?? "GET").toUpperCase() === "POST",
      respond: () => json({ success: true, stubbed: true }),
    },
    {
      name: "alias-review-email",
      match: (url, init) => url.pathname === "/api/v1/db/send-player-name-alias-review" && (init?.method ?? "GET").toUpperCase() === "POST",
      respond: () => json({ success: true, stubbed: true }),
    },
  ];
}

/**
 * Selftest only: synthetic rows that give the five PICK items the shape the install accepts (event, failed ingest job at
 * attempt 8, an accepted team snapshot, the team page moved on to a later date), on top of the synthetic fixture.
 * Every text is made up; ids and teams are the sealed packet's, read at run time.
 */
export function selftestInputs(base: RouteInputs, items: Batch1Item[]): RouteInputs {
  const rows: Record<string, Record<string, unknown>[]> = {};
  for (const table of LOAD_ORDER) rows[table] = [...(base.rows[table] ?? [])];
  const season = Number((rows.seasons[0] as any)?.id ?? 20262027);
  for (const item of items) {
    if (!rows.teams.some((t: any) => Number(t.id) === item.team)) rows.teams.push({ id: item.team, name: `Selftest team ${item.team}`, abbreviation: `S${item.team}` });
    if (item.gameId != null && !rows.games.some((g: any) => Number(g.id) === item.gameId)) {
      rows.games.push({ id: item.gameId, date: item.reportDate, seasonId: season, homeTeamId: item.team, awayTeamId: 902,
        startTime: `${item.reportDate}T23:00:00+00:00`, type: 2 });
    }
    const text = `SELFTEST synthetic lines text for ${item.tweetId}`;
    if (item.tbl === "line_source_ifttt_events") {
      rows.line_source_ifttt_events.push({ id: item.id, source_group: "selftest", source_key: item.src, source_account: "Selftest", tweet_id: item.tweetId,
        text, processing_status: "failed", received_at: item.receivedAt });
      rows.line_source_snapshots.push({ capture_key: `selftest:${item.tweetId}:${item.team}`, source_group: "selftest", source_key: item.src,
        source_account: "Selftest", source: "selftest", snapshot_date: item.reportDate, observed_at: item.receivedAt, tweet_posted_at: item.receivedAt,
        game_id: item.gameId, team_id: item.team, team_abbreviation: `S${item.team}`, team_name: `Selftest team ${item.team}`, tweet_id: item.tweetId,
        status: "observed", nhl_filter_status: "accepted" });
    } else {
      rows.lines_ccc_ifttt_events.push({ id: item.id, tweet_id: item.tweetId, text, processing_status: "failed", received_at: item.receivedAt });
      rows.lines_ccc.push({ capture_key: `selftest:${item.tweetId}:${item.team}`, snapshot_date: item.reportDate, observed_at: item.receivedAt,
        tweet_posted_at: item.receivedAt, game_id: item.gameId, team_id: item.team, team_abbreviation: `S${item.team}`,
        team_name: `Selftest team ${item.team}`, tweet_id: item.tweetId, status: "observed", nhl_filter_status: "accepted" });
    }
    rows.tweet_pipeline_jobs.push({ job_key: `ingest:${item.tbl}:${item.id}`, status: "failed", owner: "00000000-0000-4000-8000-0000000000aa",
      attempts: 8, failure_stage: "projection_storage", next_attempt_at: item.receivedAt, updated_at: item.receivedAt });
    rows.tweet_projection_reports.push({ report_key: `selftest-history:${item.team}`, team_id: item.team, report_date: "2026-12-07",
      received_at: "2026-12-07T12:00:00+00:00", interpretation_version: "selftest", payload: { provenance: { relayTweetId: `selftest-later-${item.team}` } } });
  }
  const part_rows: Record<string, number> = { ...base.part_rows };
  for (const table of LOAD_ORDER) part_rows[PART_FOR_TABLE[table]] = rows[table].length;
  return { ...base, part_rows, rows };
}

/**
 * SQL that loads the read's rows into a prod-shaped database in one transaction, with triggers off for the load only.
 * Only the columns present in the rows are written (so column defaults apply to synthetic rows), identity values are
 * kept, sequences are moved past the loaded ids, and the last statement reports inserted and already-present rows per table.
 */
export function loadRowsSql(inputs: RouteInputs): string {
  const values: string[] = [];
  LOAD_ORDER.forEach((table, index) => {
    const rows = inputs.rows[table];
    if (!rows || rows.length === 0) return;
    const tag = `$rows_${createHash("md5").update(table).digest("hex").slice(0, 8)}$`;
    const body = JSON.stringify(rows);
    if (body.includes(tag)) throw new Error(`dollar-quote tag collision in ${table}`);
    values.push(`(${index + 1}, '${table}', ${tag}${body}${tag}::jsonb)`);
  });
  return `begin;
set local session_replication_role = replica;
create temp table _route_inputs (ord int, tbl text, rows jsonb) on commit drop;
create temp table _route_load_report (ord int, tbl text, given int, inserted int) on commit drop;
${values.length ? `insert into _route_inputs values\n${values.join(",\n")};` : ""}
do $load$
declare r record; ks record; cols text; n bigint; total bigint; s record;
begin
  for r in select * from _route_inputs order by ord loop
    total := 0;
    -- One insert per distinct key set, so a key a row leaves out takes the column default rather than null.
    for ks in select distinct (select array_agg(k order by k) from jsonb_object_keys(e) k) as keys from jsonb_array_elements(r.rows) e loop
      select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols from pg_attribute a
       where a.attrelid = ('public.' || quote_ident(r.tbl))::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
         and a.attname = any(ks.keys);
      execute format('insert into public.%I (%s) overriding system value select %s from jsonb_populate_recordset(null::public.%I, '
                     || '(select jsonb_agg(e) from jsonb_array_elements($1) e where (select array_agg(k order by k) from jsonb_object_keys(e) k) = $2)) on conflict do nothing',
                     r.tbl, cols, cols, r.tbl) using r.rows, ks.keys;
      get diagnostics n = row_count;
      total := total + n;
    end loop;
    insert into _route_load_report values (r.ord, r.tbl, jsonb_array_length(r.rows), total);
    for s in select a.attname, pg_get_serial_sequence('public.' || quote_ident(r.tbl), a.attname) as seq from pg_attribute a
              where a.attrelid = ('public.' || quote_ident(r.tbl))::regclass and a.attnum > 0 and not a.attisdropped loop
      if s.seq is not null then
        execute format('select setval(%L, greatest((select max(%I) from public.%I), 1))', s.seq, s.attname, r.tbl);
      end if;
    end loop;
  end loop;
end $load$;
select coalesce(jsonb_agg(jsonb_build_object('table', tbl, 'given', given, 'inserted', inserted) order by ord), '[]') as load_report from _route_load_report;
commit;`;
}

/** Tables whose per-item row counts the harness compares (the receipt's keys plus the job and event tables). */
export const COUNTED_TABLES = [
  "tweet_projection_reports", "tweet_player_events", "lineup_unresolved_player_names", "line_source_captures",
  "line_claim_revisions", "line_claim_relations", "line_entry_revisions", "line_pp_decisions", "line_game_state_observations",
  "lines_ccc", "line_source_snapshots", "cron_job_audit",
] as const;

export function countsSql(): string {
  return `select jsonb_build_object(${COUNTED_TABLES.map((t) => `'${t}', (select count(*) from public.${t})`).join(", ")}) as counts`;
}

/** The receipt's keys (10-install.sql settle_rows), measured around one handler call: $1 team, $2 report date, $3 tweet, $4 game. */
export const RECEIPT_KEYS = [
  "projection_reports", "player_events", "alias_queue", "line_source_captures", "line_claim_revisions", "line_claim_relations",
  "line_entry_revisions_team", "line_pp_decisions_team", "line_game_state_observations_game",
] as const;
export function keyedCountsSql(): string {
  const relay = "pr.team_id = $1 and pr.report_date between $2::date - 1 and $2::date + 1 and pr.payload #>> '{provenance,relayTweetId}' = $3";
  const captures = "select k.capture_id from public.line_source_captures k where k.payload #>> '{provenance,relayTweetId}' = $3";
  return `select jsonb_build_object(
  'projection_reports', (select count(*) from public.tweet_projection_reports pr where ${relay}),
  'player_events', (select count(*) from public.tweet_projection_reports pr
    cross join lateral (select distinct (ev.value ->> 'playerId')::bigint as player_id
      from jsonb_array_elements(case when jsonb_typeof(pr.payload #> '{interpretation,events}') = 'array' then pr.payload #> '{interpretation,events}' else '[]'::jsonb end) ev
      where (ev.value ->> 'playerId') ~ '^[0-9]{1,18}$') pl
    join public.tweet_player_events pe on pe.player_id = pl.player_id and pe.published_at = pr.published_at
      and left(pe.event_key, length(pr.report_key) + 1) = pr.report_key || ':'
    where ${relay}),
  'alias_queue', (select count(*) from public.lineup_unresolved_player_names u where u.team_id = $1 and u.tweet_id = $3),
  'line_source_captures', (select count(*) from public.line_source_captures k where k.payload #>> '{provenance,relayTweetId}' = $3),
  'line_claim_revisions', (select count(*) from public.line_claim_revisions cr where cr.team_id = $1 and cr.capture_id in (${captures})),
  'line_claim_relations', (select count(*) from public.line_claim_relations rl where rl.claim_id in
    (select cr.claim_id from public.line_claim_revisions cr where cr.team_id = $1 and cr.capture_id in (${captures}))),
  'line_entry_revisions_team', (select count(*) from public.line_entry_revisions x where x.team_id = $1),
  'line_pp_decisions_team', (select count(*) from public.line_pp_decisions x where x.team_id = $1),
  'line_game_state_observations_game', (select count(*) from public.line_game_state_observations o where o.game_id = $4)) as keyed`;
}

export function diffCounts(before: Record<string, number>, after: Record<string, number>,
  keys: readonly string[] = COUNTED_TABLES): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of keys) out[key] = Number(after[key] ?? 0) - Number(before[key] ?? 0);
  return out;
}

/** The replay request the tick logged, as a Next API request for the real handler. */
export function replayRequest(url: string, headers: Record<string, string>) {
  const parsed = new URL(url);
  const query: Record<string, string> = {};
  parsed.searchParams.forEach((value, key) => { query[key] = value; });
  const route = parsed.pathname.endsWith("/update-lines-ccc") ? "update-lines-ccc" : parsed.pathname.endsWith("/update-line-sources") ? "update-line-sources" : null;
  if (!route) throw new Error(`not a Lines replay route: ${parsed.pathname}`);
  const lower: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) lower[key.toLowerCase()] = value;
  return { route, req: { method: "POST", url: `${parsed.pathname}${parsed.search}`, query, headers: { ...lower, host: "fhfhockey.com" },
    body: {}, socket: { remoteAddress: "10.0.0.1" } } as any };
}

export function mockResponse() {
  const res: any = {
    statusCode: 200, headers: {} as Record<string, unknown>, body: undefined as unknown, finished: false,
    get headersSent() { return this.finished; },
    setHeader(name: string, value: unknown) { this.headers[name.toLowerCase()] = value; return this; },
    getHeader(name: string) { return this.headers[name.toLowerCase()]; },
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; this.finished = true; return this; },
    send(body: unknown) { this.body = body; this.finished = true; return this; },
    end(body?: unknown) { if (body !== undefined) this.body = body; this.finished = true; return this; },
  };
  return res;
}
