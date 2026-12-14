// Lines BATCH-1 route harness: run the real update-lines-ccc / update-line-sources handlers offline, against a
// disposable prod-shaped Postgres behind a local PostgREST, with the network denied. Test-only code: nothing here is
// imported by the app. The production inputs (tweet text) never live in this repository: the harness reads them from a
// path given at run time and refuses when they are missing. See lines-replay-route.realdb.test.ts.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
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
  /** The joined text of each group's parts, loaded as is (parsed in Postgres, so no number passes through JS). */
  streams?: string[];
  /** What the read was scoped to (items' teams, dates, games, authors, players, post-time window), for scopeFlags. */
  scope?: Record<string, any>;
  /** The L-38 read's tier (1: the items and the directory; 2: plus the reconciled games' claims; 3: plus PP carry-forward). */
  tier?: number;
  /** The L-38 read's columns per table and set ("*" sets carry every column), for columnFlags. */
  set_cols?: Record<string, { set: string; cols: string[]; star: boolean; rows?: Record<string, unknown>[] }[]>;
  read_span_min?: number;
};

/** The L-36 read: four group templates (READ-ROUTE-INPUTS.<G>.part-00.sql), each saved as part 00 (sizes) and parts 01..N. */
export const ROUTE_GROUPS = ["A", "B", "C", "D"] as const;
export const MAX_READ_SPAN_MIN = 120;
const partFile = (dir: string, g: string, k: number) => path.join(dir, `READ-ROUTE-INPUTS.${g}.part-${String(k).padStart(2, "0")}.json`);

function readPart(file: string): any {
  let parsed: any = JSON.parse(readFileSync(file, "utf8"));
  if (Array.isArray(parsed)) parsed = parsed[0];
  return parsed?.route_read ?? parsed;
}

/**
 * Join and check the saved parts (the same checks as batch-1/harness/verify_route_parts.py): every part present, read-only,
 * one t0, one stream md5 per group, md5(body) equal to the part's md5, the joined stream equal to part 00's length and md5,
 * and each row set's row count equal to part 00's. Throws with every problem found.
 */
export function loadRouteParts(dir: string): RouteInputs {
  if (existsSync(partFile(dir, "R", 0))) return loadPrefilteredParts(dir);
  const problems: string[] = [];
  const streams: string[] = [];
  const rows: Record<string, Record<string, unknown>[]> = {};
  const part_rows: Record<string, number> = {};
  const scope: Record<string, any> = {};
  const times: number[] = [];
  const t0s = new Set<string>();
  for (const g of ROUTE_GROUPS) {
    const f0 = partFile(dir, g, 0);
    if (!existsSync(f0)) { problems.push(`${g}: part 00 missing (${f0})`); continue; }
    const m = readPart(f0);
    t0s.add(m.t0);
    times.push(Date.parse(m.at));
    if (m.group !== g || m.part !== 0 || m.ro !== "on" || m.commit !== ROUTE_COMMIT) problems.push(`${g}: part 00 header wrong (group ${m.group}, part ${m.part}, ro ${m.ro}, commit ${m.commit})`);
    const bodies: string[] = [];
    for (let k = 1; k <= Number(m.of); k++) {
      const fk = partFile(dir, g, k);
      if (!existsSync(fk)) { problems.push(`${g}: part ${k} of ${m.of} missing`); continue; }
      const p = readPart(fk);
      times.push(Date.parse(p.at));
      for (const key of ["group", "of", "t0", "stream_md5", "stream_chars", "commit", "ro"]) {
        if (p[key] !== m[key]) problems.push(`${g}: part ${k} ${key} ${JSON.stringify(p[key])} differs from part 00's ${JSON.stringify(m[key])}`);
      }
      if (p.part !== k || typeof p.body !== "string") { problems.push(`${g}: part ${k} carries part ${p.part} and ${typeof p.body === "string" ? "a" : "no"} body`); continue; }
      if (createHash("md5").update(p.body, "utf8").digest("hex") !== p.md5) problems.push(`${g}: part ${k} md5(body) is not its md5: the saved copy is not what was read`);
      bodies.push(p.body);
    }
    if (bodies.length !== Number(m.of)) continue;
    const stream = bodies.join("");
    // stream_chars counts characters (code points), as Postgres does; JS length counts UTF-16 units.
    if ([...stream].length !== m.stream_chars || createHash("md5").update(stream, "utf8").digest("hex") !== m.stream_md5) {
      problems.push(`${g}: the joined parts are not part 00's stream`);
      continue;
    }
    const doc = JSON.parse(stream);
    for (const s of doc.sets) {
      const expected = (m.sets ?? []).find((x: any) => x.set === s.set)?.rows;
      if (s.rows.length !== expected) problems.push(`${g}: set ${s.set} has ${s.rows.length} rows, part 00 says ${expected}`);
      rows[s.table] ??= [];
      for (const r of s.rows) rows[s.table].push(Object.fromEntries(s.cols.map((c: string, i: number) => [c, r[i]])));
      part_rows[s.set] = s.rows.length;
    }
    Object.assign(scope, doc.scope ?? {});
    streams.push(stream);
  }
  if (t0s.size > 1) problems.push(`the groups were read with different anchors: ${[...t0s].join(", ")}`);
  const span = times.length ? (Math.max(...times) - Math.min(...times)) / 60_000 : 0;
  if (span > MAX_READ_SPAN_MIN) problems.push(`the parts were read over ${span.toFixed(1)} min, more than ${MAX_READ_SPAN_MIN}`);
  if (problems.length) throw new Error(`route inputs refused (${dir}):\n- ${problems.join("\n- ")}`);
  for (const table of LOAD_ORDER) rows[table] ??= [];
  return { frozen_now: [...t0s][0], commit: ROUTE_COMMIT, part_rows, caps: {}, rows, streams, scope, read_span_min: Math.round(span * 10) / 10 };
}

/**
 * The L-38 read (READ-ROUTE-INPUTS.R.part-00.sql): one stream in tiers. Part 00 sizes every tier; parts 01..N are one tier's
 * stream. The same checks as the groups, against that tier's head, plus: no stored payload may already contain a "$d" key
 * (the transport's reference marker), and every encoded row is rebuilt and md5-checked when loaded (loadRowsSql).
 */
function loadPrefilteredParts(dir: string): RouteInputs {
  const problems: string[] = [];
  const rows: Record<string, Record<string, unknown>[]> = {};
  const part_rows: Record<string, number> = {};
  const set_cols: NonNullable<RouteInputs["set_cols"]> = {};
  const m = readPart(partFile(dir, "R", 0));
  const times = [Date.parse(m.at)];
  if (m.group !== "R" || m.part !== 0 || m.ro !== "on" || m.commit !== ROUTE_COMMIT || !Array.isArray(m.tiers)) {
    problems.push(`R: part 00 header wrong (group ${m.group}, part ${m.part}, ro ${m.ro}, commit ${m.commit}, tiers ${Array.isArray(m.tiers)})`);
  }
  if (m.dollar_d_rows !== 0) problems.push(`R: ${m.dollar_d_rows} stored payloads already contain a "$d" key; the transport cannot carry them`);
  const f1 = partFile(dir, "R", 1);
  const tier = existsSync(f1) ? readPart(f1).tier : undefined;
  const head = (m.tiers ?? []).find((t: any) => t.tier === tier);
  if (!head) problems.push(`R: part 01 ${existsSync(f1) ? `names tier ${tier}, which part 00 does not size` : "missing"}`);
  const bodies: string[] = [];
  for (let k = 1; head && k <= Number(head.of); k++) {
    const fk = partFile(dir, "R", k);
    if (!existsSync(fk)) { problems.push(`R: part ${k} of ${head.of} (tier ${tier}) missing`); continue; }
    const p = readPart(fk);
    times.push(Date.parse(p.at));
    for (const key of ["group", "t0", "commit", "ro"]) if (p[key] !== m[key]) problems.push(`R: part ${k} ${key} ${JSON.stringify(p[key])} differs from part 00's ${JSON.stringify(m[key])}`);
    for (const key of ["tier", "of", "stream_md5", "stream_chars"]) if (p[key] !== head[key]) problems.push(`R: part ${k} ${key} ${JSON.stringify(p[key])} differs from part 00's tier ${tier} ${JSON.stringify(head[key])}`);
    if (p.part !== k || typeof p.body !== "string") { problems.push(`R: part ${k} carries part ${p.part} and ${typeof p.body === "string" ? "a" : "no"} body`); continue; }
    if (createHash("md5").update(p.body, "utf8").digest("hex") !== p.md5) problems.push(`R: part ${k} md5(body) is not its md5: the saved copy is not what was read`);
    bodies.push(p.body);
  }
  if (head && existsSync(partFile(dir, "R", Number(head.of) + 1))) problems.push(`R: a part beyond tier ${tier}'s ${head.of} is present`);
  const stream = bodies.join("");
  let scope: Record<string, any> = {};
  if (head && bodies.length === Number(head.of)) {
    if ([...stream].length !== head.stream_chars || createHash("md5").update(stream, "utf8").digest("hex") !== head.stream_md5) {
      problems.push(`R: the joined parts are not part 00's tier ${tier} stream`);
    } else {
      const doc = JSON.parse(stream);
      if (doc.tier !== tier) problems.push(`R: the stream says tier ${doc.tier}, its parts ${tier}`);
      for (const s of doc.sets) {
        const expected = (head.sets ?? []).find((x: any) => x.set === s.set)?.rows;
        if (s.rows.length !== expected) problems.push(`R: set ${s.set} has ${s.rows.length} rows, part 00 says ${expected}`);
        part_rows[s.set] = s.rows.length;
        if (s.table === "_dict") continue;
        const objs = s.rows.map((r: unknown[]) => Object.fromEntries(s.cols.map((c: string, i: number) => [c, r[i]])));
        (set_cols[s.table] ??= []).push({ set: s.set, cols: s.cols, star: s.star === true, rows: objs });
        rows[s.table] ??= [];
        rows[s.table].push(...objs);
      }
      scope = { ...(doc.scope ?? {}), tier };
    }
  }
  const span = (Math.max(...times) - Math.min(...times)) / 60_000;
  if (span > MAX_READ_SPAN_MIN) problems.push(`the parts were read over ${span.toFixed(1)} min, more than ${MAX_READ_SPAN_MIN}`);
  if (problems.length) throw new Error(`route inputs refused (${dir}):\n- ${problems.join("\n- ")}`);
  for (const table of LOAD_ORDER) rows[table] ??= [];
  return { frozen_now: m.t0, commit: ROUTE_COMMIT, part_rows, caps: {}, rows, streams: [stream], scope, tier, set_cols, read_span_min: Math.round(span * 10) / 10 };
}

export function sha256File(file: string): string {
  return createHash("sha256").update(new Uint8Array(readFileSync(file))).digest("hex");
}

/**
 * Read and check the production read's output. Accepts the bare object or the connector's row shape
 * ([{ route_inputs: {...} }]). Refuses (throws) on anything that would make the run unfaithful.
 */
export function loadRouteInputs(dir: string, opts: { allowSynthetic?: boolean; items?: Batch1Item[] } = {}): RouteInputs {
  const file = path.join(dir, ROUTE_INPUTS_FILE);
  const parts = existsSync(partFile(dir, "A", 0)) || existsSync(partFile(dir, "R", 0));
  if (!parts && !existsSync(file)) throw new Error(`route inputs missing: ${partFile(dir, "R", 0)} (or the L-36 ${partFile(dir, "A", 0)}, or the synthetic ${file})`);
  let inputs: RouteInputs;
  const problems: string[] = [];
  if (parts) {
    inputs = loadRouteParts(dir);
  } else {
    let parsed: any = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(parsed)) parsed = parsed[0];
    if (parsed && parsed.route_inputs) parsed = parsed.route_inputs;
    inputs = parsed as RouteInputs;
    if (!inputs || typeof inputs !== "object") throw new Error(`route inputs unreadable: ${file}`);
    // The single-statement read (L-34) is superseded by the parts; only the repository's synthetic fixture still uses its shape.
    if (!inputs.synthetic) problems.push(`production inputs must be the L-36 parts (READ-ROUTE-INPUTS.<A-D>.part-NN.json), not ${ROUTE_INPUTS_FILE}`);
    for (const table of LOAD_ORDER) {
      const part = PART_FOR_TABLE[table];
      const n = (inputs.rows?.[table] ?? []).length;
      if (inputs.part_rows?.[part] !== n) problems.push(`${table}: ${n} rows but part_rows.${part} = ${inputs.part_rows?.[part]}`);
      if (inputs.caps?.[part] !== undefined && n >= inputs.caps[part]) problems.push(`${table}: ${n} rows reached its cap; re-read narrower`);
    }
  }
  if (inputs.synthetic && !opts.allowSynthetic) problems.push("synthetic inputs are only accepted in selftest mode");
  if (!inputs.synthetic && inputs.commit !== ROUTE_COMMIT) problems.push(`commit ${inputs.commit} is not ${ROUTE_COMMIT}`);
  if (!inputs.frozen_now || Number.isNaN(Date.parse(inputs.frozen_now))) problems.push("frozen_now missing or not a timestamp");
  if (!inputs.synthetic) {
    const events = [...(inputs.rows.lines_ccc_ifttt_events ?? []), ...(inputs.rows.line_source_ifttt_events ?? [])];
    if (!opts.items) problems.push("the five items are unknown (LINES_REPLAY_BATCH1_DIR/inputs/PICK.json)");
    for (const item of opts.items ?? []) {
      if (!events.some((row: any) => row.id === item.id && row.tweet_id === item.tweetId)) {
        problems.push(`item ${item.id} (${item.tweetId}) is not in the read's event rows`);
      }
    }
  }
  if (problems.length) throw new Error(`route inputs refused (${parts ? dir : file}):\n- ${problems.join("\n- ")}`);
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
      // A real run needs every switch settled; the selftest only needs the file to parse (its stub reads no flag).
      const unsettled = opts.allowSynthetic ? [] : unsettledFlags(parsed);
      flagOk = missing.length === 0 && unsettled.length === 0;
      flagDetail = missing.length ? `${flags} lacks ${missing.join(", ")}`
        : unsettled.length ? `${flags} has unsettled switches: ${unsettled.join(", ")} (each needs a class: ${SETTLED_FLAG_CLASSES.join(", ")}, `
          + `or "needs_tj" with "tj_confirmed": true; or the whole file "confirmed": true)`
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
/**
 * L-37: a switch is settled when its value is pinned by production's own behaviour, when it is inert for these items, or
 * when the batch was rehearsed under both values with the same stop rules and receipts. A switch whose outcome depends on
 * its value ("needs_tj") is settled only by TJ's confirmation of that value. "confirmed": true settles every switch.
 */
export const SETTLED_FLAG_CLASSES = ["pinned", "inert", "both_values_rehearsed"] as const;
export function unsettledFlags(parsed: any): string[] {
  if (parsed?.confirmed === true) return [];
  const classes = parsed?.classes ?? {};
  const unsettled = (c: any) => !(SETTLED_FLAG_CLASSES as readonly string[]).includes(c?.class) && !(c?.class === "needs_tj" && c?.tj_confirmed === true);
  // PostgREST settings are classed the same way when the file classes them (db_max_rows: a cap below 1,000 truncates paged reads).
  const postgrest = Object.entries(parsed?.postgrest_classes ?? {}).filter(([, c]) => unsettled(c)).map(([name]) => `postgrest.${name}`);
  return [...ROUTE_FLAG_NAMES.filter((name) => unsettled(classes[name])), ...postgrest];
}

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
export async function startRestProxy(upstreamPort: number, log?: RestRequest[]): Promise<{ port: number; origin: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    const entry: RestRequest = { method: req.method ?? "GET", path: url.slice("/rest/v1".length) || "/" };
    if (log && url.startsWith("/rest/v1")) log.push(entry);
    if (!url.startsWith("/rest/v1")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: `not proxied: ${url}` }));
      return;
    }
    const upstream = http.request({ host: "127.0.0.1", port: upstreamPort, method: req.method, path: url.slice("/rest/v1".length) || "/",
      headers: { ...req.headers, host: `127.0.0.1:${upstreamPort}` }, agent: false }, (up) => {
      // Status and Content-Range ("0-999/*") show how many rows each read returned, against the max-rows cap.
      entry.status = up.statusCode;
      if (typeof up.headers["content-range"] === "string") entry.range = up.headers["content-range"];
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    upstream.on("error", (error) => {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: `upstream error: ${error.message}` }));
    });
    req.pipe(upstream);
  });
  // The handlers' fetch (undici) times idle sockets with Date, which the harness freezes, so it never sees one age; Node's
  // 5 s keep-alive would close it under undici and the next call fails with "fetch failed". Keep sockets for the run.
  server.keepAliveTimeout = 15 * 60_000;
  server.headersTimeout = 15 * 60_000 + 1_000;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port as number;
  return { port, origin: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

/** Start the pinned PostgREST against the disposable cluster's Unix socket; resolves once it answers. */
export async function startPostgrest(args: { bin: string; socketDir: string; dbPort: string; jwtSecret: string; serverPort: number;
  settings: PostgrestSettings; libpq?: string; logFile?: string }): Promise<ChildProcess> {
  if (sha256File(args.bin) !== PINNED_POSTGREST_SHA256) throw new Error("POSTGREST_BIN is not the pinned binary");
  const child = spawn(args.bin, [], {
    env: {
      PATH: process.env.PATH ?? "",
      // The release binary links Homebrew's x86_64 libpq; K1's recipe builds one into scratch (POSTGREST_LIBPQ).
      ...(args.libpq ? { DYLD_LIBRARY_PATH: args.libpq } : {}),
      PGRST_DB_URI: `postgres://authenticator@/postgres?host=${encodeURIComponent(args.socketDir)}&port=${args.dbPort}`,
      PGRST_DB_SCHEMAS: args.settings.dbSchemas,
      PGRST_DB_EXTRA_SEARCH_PATH: args.settings.dbExtraSearchPath,
      ...(args.settings.dbMaxRows == null ? {} : { PGRST_DB_MAX_ROWS: String(args.settings.dbMaxRows) }),
      PGRST_DB_ANON_ROLE: "anon",
      PGRST_JWT_SECRET: args.jwtSecret,
      PGRST_SERVER_HOST: "127.0.0.1",
      PGRST_SERVER_PORT: String(args.serverPort),
      PGRST_DB_CHANNEL_ENABLED: "false",
      // Logs 4xx and 5xx responses to the log file; it changes no response.
      PGRST_LOG_LEVEL: "warn",
    } as Record<string, string> as unknown as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Drain both pipes (a full pipe would block PostgREST) into the log, when one is given.
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) => { if (args.logFile) appendFileSync(args.logFile, new Uint8Array(chunk)); });
  }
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
  return { ...base, part_rows, rows, streams: undefined };
}

/**
 * Synthetic rows (the selftest fixture) in the stream shape the parts join into: one row set per table and key set, so a key a
 * row leaves out takes the column default rather than null.
 */
export function streamFromRows(rows: Record<string, Record<string, unknown>[] | null>): string {
  const sets: { set: string; table: string; cols: string[]; rows: unknown[][] }[] = [];
  for (const table of LOAD_ORDER) {
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const row of rows[table] ?? []) {
      const key = Object.keys(row).sort().join(",");
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const [key, list] of groups) {
      const cols = key ? key.split(",") : [];
      sets.push({ set: `${table}:${sets.length}`, table, cols, rows: list.map((row) => cols.map((c) => row[c])) });
    }
  }
  return JSON.stringify({ group: "synthetic", commit: ROUTE_COMMIT, sets });
}

/**
 * SQL that loads the joined streams into a prod-shaped database in one transaction, with triggers off for the load only.
 * The streams are parsed by Postgres (numbers stay exact). Row sets load in LOAD_ORDER, then in stream order, so a full row
 * set lands before a trimmed one of the same table; a row already present is left alone (on conflict do nothing). A NOT NULL
 * column without a default that a row set leaves out (the handlers do not read it) gets a typed placeholder. Identity values
 * are kept, sequences are moved past the loaded ids, and the last statement reports given and inserted rows per row set.
 */
export function loadRowsSql(inputs: RouteInputs): string {
  const streams = inputs.streams ?? [streamFromRows(inputs.rows)];
  const values = streams.map((s, i) => {
    const tag = `$stream_${createHash("md5").update(s).digest("hex").slice(0, 8)}$`;
    if (s.includes(tag)) throw new Error(`dollar-quote tag collision in stream ${i + 1}`);
    return `(${i + 1}, ${tag}${s}${tag}::json)`;
  });
  return `begin;
set local session_replication_role = replica;
create temp table _route_streams (ord int, doc json) on commit drop;
create temp table _route_load_report (ord int, set_name text, tbl text, given int, inserted int, placeholders text[], decoded int) on commit drop;
create temp table _route_dict (k text primary key, v jsonb not null) on commit drop;
insert into _route_streams values
${values.join(",\n")};
-- The L-38 transport: {"$d": md5} stands for _route_dict's value under that md5, itself possibly holding references.
insert into _route_dict select r.value->>0, (r.value->1)::jsonb
  from _route_streams st, json_array_elements(st.doc->'sets') e, json_array_elements(e.value->'rows') r where e.value->>'table' = '_dict'
  on conflict (k) do nothing;
create function pg_temp.route_undict(j jsonb) returns jsonb language plpgsql as $undict$
declare v jsonb;
begin
  if jsonb_typeof(j) = 'object' then
    if j ? '$d' and (select count(*) from jsonb_object_keys(j)) = 1 then
      select d.v into v from _route_dict d where d.k = j->>'$d';
      if v is null then raise exception 'route transport: no dictionary entry %', j->>'$d'; end if;
      return pg_temp.route_undict(v);
    end if;
    return (select coalesce(jsonb_object_agg(e.key, pg_temp.route_undict(e.value)), '{}'::jsonb) from jsonb_each(j) e);
  elsif jsonb_typeof(j) = 'array' then
    return (select coalesce(jsonb_agg(pg_temp.route_undict(e.value) order by e.n), '[]'::jsonb) from jsonb_array_elements(j) with ordinality e(value, n));
  end if;
  return j;
end $undict$;
do $load$
declare s record; c record; cols text; fill jsonb; filled text[]; n bigint; k int := 0; bad bigint; pos int;
begin
  for s in select e.value->>'set' as set_name, e.value->>'table' as tbl, e.value->'cols' as cols, e.value->'rows' as rows, e.value->>'enc' as enc
             from _route_streams st, json_array_elements(st.doc->'sets') with ordinality e(value, ord)
            where e.value->>'table' <> '_dict'
            order by array_position(array[${LOAD_ORDER.map((x) => `'${x}'`).join(", ")}], e.value->>'table'), st.ord, e.ord loop
    k := k + 1;
    -- Every row has exactly its set's columns, plus one md5 when the set is encoded: an undecoded reference cannot load.
    select count(*) into bad from json_array_elements(s.rows) r
     where json_typeof(r.value) <> 'array' or json_array_length(r.value) <> json_array_length(s.cols) + case when s.enc is not null then 1 else 0 end;
    if bad > 0 then raise exception 'route transport: % rows of % do not have its % columns%', bad, s.set_name, json_array_length(s.cols),
      case when s.enc is not null then ' and an md5' else '' end; end if;
    -- An encoded row carries md5(payload::text) of the stored row after its columns: the rebuilt payload must match it.
    if s.enc is not null then
      select i - 1 into pos from json_array_elements_text(s.cols) with ordinality h(name, i) where h.name = s.enc;
      select count(*) into bad from json_array_elements(s.rows) r
       where md5(pg_temp.route_undict((r.value->pos)::jsonb)::text) is distinct from r.value->>json_array_length(s.cols);
      if pos is null or bad > 0 then raise exception 'route transport: % of % rows of % do not rebuild to their stored md5', bad, json_array_length(s.rows), s.set_name; end if;
    end if;
    fill := '{}'; filled := '{}';
    for c in select a.attname, a.atttypid, format_type(a.atttypid, a.atttypmod) as typ, t.typtype, t.typcategory from pg_attribute a join pg_type t on t.oid = a.atttypid
              where a.attrelid = ('public.' || quote_ident(s.tbl))::regclass and a.attnum > 0 and not a.attisdropped and a.attnotnull
                and not a.atthasdef and a.attidentity = '' and a.attgenerated = ''
                and a.attname not in (select json_array_elements_text(s.cols)) loop
      fill := fill || jsonb_build_object(c.attname, case
        when c.typtype = 'e' then to_jsonb((select enumlabel from pg_enum where enumtypid = c.atttypid order by enumsortorder limit 1))
        when c.typcategory = 'A' then '[]'::jsonb
        when c.typcategory = 'N' then '0'::jsonb
        when c.typcategory = 'B' then 'false'::jsonb
        when c.typ = 'date' then '"1900-01-01"'::jsonb
        when c.typcategory = 'D' then '"1970-01-01T00:00:00Z"'::jsonb
        when c.typ in ('json', 'jsonb') then '{}'::jsonb
        when c.typcategory = 'S' then '"https://route-harness.invalid/unread"'::jsonb
        else null end);
      if fill->c.attname is null then raise exception 'no placeholder for %.% (%)', s.tbl, c.attname, c.typ; end if;
      filled := filled || c.attname::text;
    end loop;
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols from pg_attribute a
     where a.attrelid = ('public.' || quote_ident(s.tbl))::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       and (a.attname in (select json_array_elements_text(s.cols)) or a.attname = any(filled));
    if cols is null then continue; end if;
    execute format('insert into public.%I (%s) overriding system value select %s from jsonb_populate_recordset(null::public.%I, $1) on conflict do nothing',
                   s.tbl, cols, cols, s.tbl)
      using (select coalesce(jsonb_agg((select jsonb_object_agg(h.name, case when h.name = s.enc then pg_temp.route_undict(v.value::jsonb) else v.value::jsonb end)
                                        from json_array_elements_text(s.cols) with ordinality h(name, i)
                                        join json_array_elements(r.value) with ordinality v(value, i) using (i)) || fill), '[]')
               from json_array_elements(s.rows) r);
    get diagnostics n = row_count;
    insert into _route_load_report values (k, s.set_name, s.tbl, json_array_length(s.rows), n, filled, case when s.enc is not null then json_array_length(s.rows) end);
  end loop;
  for c in select distinct r.tbl, a.attname, pg_get_serial_sequence('public.' || quote_ident(r.tbl), a.attname) as seq
             from _route_load_report r join pg_attribute a on a.attrelid = ('public.' || quote_ident(r.tbl))::regclass and a.attnum > 0 and not a.attisdropped
            where pg_get_serial_sequence('public.' || quote_ident(r.tbl), a.attname) is not null loop
    execute format('select setval(%L, greatest((select max(%I) from public.%I), 1))', c.seq, c.attname, c.tbl);
  end loop;
end $load$;
select coalesce(jsonb_agg(jsonb_build_object('set', set_name, 'table', tbl, 'given', given, 'inserted', inserted, 'placeholders', placeholders)
  || case when decoded is not null then jsonb_build_object('decoded_md5_checked', decoded) else '{}' end order by ord), '[]') as load_report from _route_load_report;
commit;`;
}

export type RestRequest = { method: string; path: string; status?: number; range?: string };

/**
 * Reads the handlers made outside what the read was scoped to (from the REST proxy's log). The read loads exactly what a
 * handler reads for the recorded items, authors, players and post-time window; a read outside that scope sees rows the
 * read did not bring, so its result may differ from production's. Each flag names the request.
 */
export function scopeFlags(log: RestRequest[], inputs: RouteInputs): string[] {
  const scope = inputs.scope;
  if (!scope) return [];
  const flags: string[] = [];
  const loaded = new Set<string>(LOAD_ORDER);
  // The L-36 groups name the item teams' players; the L-38 read names the players a text can name, and (tier 3) the
  // in-game PP players whose every roster row it carries.
  const players = new Set<number>((scope.item_players ?? scope.named_players ?? []).map(Number));
  const carry = new Set<number>((scope.item_players ?? (scope.tier === 3 ? scope.carry_players : []) ?? []).map(Number));
  const prefiltered = scope.named_players !== undefined;
  // The L-38 read carries only the players it names: any player-keyed directory read outside them is out of scope.
  const directory = new Set<number>((inputs.rows.players ?? []).map((r: any) => Number(r.id)));
  const teams = new Set<number>((scope.item_teams ?? []).map(Number));
  const games = new Set<number>([...(scope.window_games ?? []), ...(scope.item_games ?? []), ...(scope.near ?? []).map((n: any) => n.game)].map(Number));
  const handles = new Set<string>((scope.handles ?? []).map((h: string) => h.toLowerCase()));
  const lo = Date.parse(scope.atw?.min_at ?? ""), hi = Date.parse(scope.atw?.max_at ?? "");
  const inList = (v: string | null) => (v?.match(/^in\.\((.*)\)$/)?.[1] ?? "").split(",").filter(Boolean).map((x) => x.replace(/^"|"$/g, ""));
  for (const { method, path: p } of log) {
    if (method !== "GET" && method !== "HEAD") continue;
    const url = new URL(p, "http://x");
    const table = url.pathname.replace(/^\//, "");
    if (table.startsWith("rpc/")) continue;
    const q = url.searchParams;
    const flag = (why: string) => flags.push(`${method} ${p.slice(0, 300)}: ${why}`);
    if (!loaded.has(table)) { flag(`reads ${table}, which the read did not load`); continue; }
    const time = (key: string) => { const v = q.get(key)?.match(/^lt\.(.*)$/)?.[1]; return v ? Date.parse(v) : NaN; };
    if (table === "tweet_player_events" || table === "player_status_history") {
      const id = Number(q.get("player_id")?.replace(/^eq\./, ""));
      if (!players.has(id)) flag(`player ${id} is not one of the items' players`);
      const at = time(table === "tweet_player_events" ? "published_at" : "observed_at");
      if (!(at >= lo && at <= hi)) flag("post time outside the read's window");
    }
    if (table === "line_source_snapshots" && q.get("or")) {
      for (const h of [...(q.get("or") ?? "").matchAll(/ilike\.([^,)]+)/g)].map((m) => m[1].toLowerCase())) if (!handles.has(h)) flag(`author ${h} is not in the read`);
      const at = time("observed_at");
      if (!Number.isNaN(at) && !(at >= lo && at <= hi)) flag("post time outside the read's window");
    }
    if (["line_claim_revisions", "line_entry_revisions", "line_pp_decisions", "tweet_projection_reports"].includes(table)) {
      const ids = [...inList(q.get("team_id")), ...(q.get("team_id")?.startsWith("eq.") ? [q.get("team_id")!.slice(3)] : [])].map(Number);
      for (const id of ids) if (!teams.has(id)) flag(`team ${id} is not an item team`);
    }
    if (table === "line_game_state_observations") {
      const id = Number(q.get("game_id")?.replace(/^eq\./, ""));
      if (!games.has(id)) flag(`game ${id} is not in the read's games`);
    }
    if (prefiltered) {
      const key = { rosters: "playerId", players: "id", lineup_player_name_aliases: "player_id", tweet_player_memberships: "player_id" }[table];
      const v = key ? q.get(key) : null;
      const ids = v?.startsWith("eq.") ? [v.slice(3)] : inList(v);
      for (const id of ids.map(Number)) if (!directory.has(id)) flag(`player ${id} is not in the read's directory`);
    }
    if (table === "rosters" && !q.get("seasonId")) {
      // processor.ts:74 selects seasonId and lines/identity.ts:24 drops every other season, so the L-38 read leaves them out;
      // storage.ts:10 (carry-forward memberships) selects no season and keeps every row.
      if (prefiltered && (q.get("select") ?? "").split(",").includes("seasonId")) continue;
      for (const id of inList(q.get("playerId")).map(Number)) if (!carry.has(id)) flag(`player ${id}'s other seasons are not in the read`);
    }
  }
  return flags;
}

/** PostgREST's select= as (table, column) pairs: top-level columns of the table, embedded resources' columns of theirs. */
export function selectColumns(table: string, select: string): { table: string; column: string }[] {
  const out: { table: string; column: string }[] = [];
  const items: string[] = [];
  let depth = 0, buf = "";
  for (const ch of select) {
    if (ch === "," && depth === 0) { items.push(buf); buf = ""; continue; }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    buf += ch;
  }
  if (buf) items.push(buf);
  for (const raw of items) {
    const item = raw.trim().replace(/^[A-Za-z0-9_]+:(?![:])/, "");
    const embed = item.match(/^([A-Za-z0-9_]+)(?:![A-Za-z0-9_]+)*\((.*)\)$/);
    if (embed) { out.push(...selectColumns(embed[1]!, embed[2]!)); continue; }
    const column = item.split(/->>?|::/)[0]!.trim();
    if (column) out.push({ table, column });
  }
  return out;
}

/**
 * For the L-38 read, which loads only the columns handlers select: every column a handler reads must have been loaded in
 * every set of its table, and a "*" read needs every set of that table to be a "*" set. Anything else read a placeholder.
 */
export function columnFlags(log: RestRequest[], inputs: RouteInputs): string[] {
  const sets = inputs.set_cols;
  if (!sets) return [];
  const flags: string[] = [];
  for (const { method, path: p } of log) {
    if (method !== "GET" && method !== "HEAD") continue;
    const url = new URL(p, "http://x");
    const table = url.pathname.replace(/^\//, "");
    if (table.startsWith("rpc/")) continue;
    // A set none of whose rows passes the read's eq./in. filters on its own columns cannot reach the handler.
    const filters = [...url.searchParams.entries()].filter(([k, v]) => !["select", "order", "limit", "offset", "or", "and"].includes(k) && /^(eq|in)\./.test(v))
      .map(([k, v]) => ({ k, values: v.startsWith("eq.") ? [v.slice(3)] : (v.match(/^in\.\((.*)\)$/)?.[1] ?? "").split(",").map((x) => x.replace(/^"|"$/g, "")) }));
    const reachable = (x: { cols: string[]; rows?: Record<string, unknown>[] }) => !x.rows || x.rows.some((row) =>
      filters.every((f) => !x.cols.includes(f.k) || f.values.includes(String(row[f.k]))));
    for (const { table: t, column } of selectColumns(table, url.searchParams.get("select") ?? "*")) {
      const loaded = (sets[t] ?? []).filter((x) => t !== table || reachable(x));
      const short = loaded.filter((x) => !x.star && (column === "*" || !x.cols.includes(column))).map((x) => x.set);
      if (short.length) flags.push(`${method} ${p.slice(0, 200)}: reads ${t}.${column}, which set ${short.join(", ")} did not load`);
    }
  }
  return flags;
}

/**
 * L-38 carry-forward proof. The read anchors each reconciled game's PP unit on the latest earlier game whose stored in-game
 * unit claim passes every eligibility test a payload shows (scope.carry origin_date), and carries every claim from there.
 * After the run, this recomputes from the loaded claims, with the deployed reconcile's own exported predicates and the
 * filters reconcilePP applies (reconcile.ts:249-276), the origin the handlers' carry-forward picks. Where it is the
 * anchor (or the unit had game-specific evidence, or neither side has an origin), the narrowed read held every claim that
 * decision could use; anywhere else it is unproven.
 */
export type CarryModule = { activeLineClaims: (c: any[]) => any[]; eligibleClaim: (c: any) => boolean; sameScheduleIdentity: (a: unknown, b: unknown) => boolean; instant: (v: any) => number | null };
export function carryProof(args: { mod: CarryModule; claims: any[]; games: { id: number; date: string; scheduleIdentity: string; teamIds: number[] }[];
  decisions: { teamId: number; gameId: number; unitNumber: number; decidedAt: string }[]; anchors: { team: number; game: number; unit: number; origin_date: string | null }[];
  /** The clock for a reconciled game with no new decision (its decision was unchanged): the last tick. */
  lastTick: string }) {
  const { mod } = args;
  const claimTime = (c: any) => mod.instant(c.time?.effectiveAt) ?? mod.instant(c.time?.originalPublishedAt);
  const availableAt = (c: any, now: number) => (mod.instant(c.time?.ingestedAt) ?? Infinity) <= now && (mod.instant(c.time?.interpretedAt) ?? Infinity) <= now
    && (mod.instant(c.time?.originalPublishedAt) ?? Infinity) <= now;
  const validUnit = (c: any) => mod.eligibleClaim(c) && !!c.unit && c.unit.players.length > 0
    && c.unit.players.every((p: any) => Number.isSafeInteger(p.playerId) && p.playerId > 0) && new Set(c.unit.players.map((p: any) => p.playerId)).size === c.unit.players.length;
  const ppUnit = (c: any, n: number) => validUnit(c) && c.unit.situation === "pp" && c.unit.explicitNumber && c.unit.number === n && c.unit.complete
    && c.unit.players.length === 5 && c.unit.group == null;
  const games = new Map(args.games.map((g) => [g.id, g]));
  // Every anchored (game, unit), whether or not the run wrote a new decision for it: an unchanged decision is not rewritten.
  return args.anchors.map((anchor) => {
    const written = args.decisions.find((x) => x.teamId === anchor.team && x.gameId === anchor.game && x.unitNumber === anchor.unit)
      ?? args.decisions.find((x) => x.teamId === anchor.team);
    const d = { teamId: anchor.team, gameId: anchor.game, unitNumber: anchor.unit, decidedAt: written?.decidedAt ?? args.lastTick, written: !!written };
    const game = games.get(d.gameId);
    const now = mod.instant(d.decidedAt) ?? NaN;
    if (!game) return { ...d, proven: false, why: "game not loaded" };
    const dateOf = (c: any) => games.get(c.gameId)?.date ?? "";
    const readings = mod.activeLineClaims(args.claims.filter((c) => c.teamId === d.teamId && availableAt(c, now)
      && (c.gameId === game.id && c.phase === "pregame" && c.kind !== "retraction" || (claimTime(c) ?? Infinity) <= now)));
    const active = readings.filter((c) => mod.eligibleClaim(c) && c.kind === "pp" && games.has(c.gameId)
      && mod.sameScheduleIdentity(games.get(c.gameId)!.scheduleIdentity, c.binding?.scheduleIdentity)
      && (c.time?.effectiveUntil == null || (mod.instant(c.time.effectiveUntil) ?? -Infinity) > now)
      && (c.gameId === game.id && c.phase === "pregame" || (claimTime(c) ?? Infinity) <= now));
    if (active.some((c) => c.gameId === game.id && ppUnit(c, d.unitNumber) && ["pregame", "in_game"].includes(c.phase))) {
      return { ...d, anchor: anchor.origin_date, origin: null, proven: true, why: "game-specific evidence; no carry" };
    }
    const origin = active.filter((c) => ppUnit(c, d.unitNumber) && c.gameId !== game.id && c.phase === "in_game" && dateOf(c) < game.date)
      .map(dateOf).sort().at(-1) ?? null;
    return { ...d, anchor: anchor.origin_date, origin, proven: origin === anchor.origin_date,
      why: origin === anchor.origin_date ? (origin ? "carried from the anchored game" : "no origin on either side") : "the carry origin is not the read's anchor" };
  });
}

type ReachModule = { reconcileEntry: (args: any) => any; reconcilePP: (args: any) => any[] };
const decisionBody = (x: any) => {
  if (!x) return null;
  const { id, revision, previousId, replacesId, createdAt, decidedAt, ...rest } = x;
  return rest;
};
const reachSummary = (x: any) => x && ({ reason: x.reason ?? null, status: x.status ?? null, endReason: x.endReason?.kind ?? null,
  players: x.selection?.unit?.players?.map((p: any) => p.playerId) ?? null, units: Array.isArray(x.units) ? x.units.length : null });

/**
 * L-43: what the items' own claims change in the games a run reconciles. Each (game, team) is recomputed with the deployed
 * reconcileEntry and reconcilePP at one clock, once with every loaded claim and once without the claims the items stored;
 * games, previous decisions and flags are the same on both sides, so any difference is the items reaching that game
 * (a carried PP unit, an absence ending one, a stale end reason, a practice note, or an entry).
 */
export function itemReach(args: { mod: ReachModule; claims: any[]; itemClaimIds: Set<string>; games: any[]; targets: { teamId: number; gameId: number }[];
  previous: { entry: Map<string, any>; pp: Map<string, any[]> }; now: string; carryForward: boolean }) {
  const games = new Map(args.games.map((g) => [g.id, g]));
  const out: any[] = [];
  for (const t of args.targets) {
    const game = games.get(t.gameId);
    if (!game) { out.push({ ...t, table: "games", unit: null, why: "the reconciled game is not loaded" }); continue; }
    const key = `${t.gameId}:${t.teamId}`;
    const all = args.claims.filter((c) => c.teamId === t.teamId);
    const without = all.filter((c) => !args.itemClaimIds.has(c.id));
    const base = { game, teamId: t.teamId, now: args.now };
    const entry = (claims: any[]) => args.mod.reconcileEntry({ ...base, claims, previous: args.previous.entry.get(key) ?? null });
    const e1 = entry(all), e0 = entry(without);
    if (JSON.stringify(decisionBody(e1)) !== JSON.stringify(decisionBody(e0)))
      out.push({ ...t, table: "line_entry_revisions", unit: null, with: reachSummary(e1), without: reachSummary(e0) });
    const pp = (claims: any[]) => args.mod.reconcilePP({ ...base, claims, games: args.games.filter((g) => [g.homeTeamId, g.awayTeamId].includes(t.teamId)),
      previous: args.previous.pp.get(key) ?? [], carryForward: args.carryForward, memberships: [] });
    const p1 = pp(all), p0 = pp(without);
    for (const n of [0, 1]) if (JSON.stringify(decisionBody(p1[n])) !== JSON.stringify(decisionBody(p0[n])))
      out.push({ ...t, table: "line_pp_decisions", unit: n + 1, with: reachSummary(p1[n]), without: reachSummary(p0[n]) });
  }
  return out;
}

/** Tables whose per-item row counts the harness compares (the receipt's keys plus the job and event tables). */
export const COUNTED_TABLES = [
  "tweet_projection_reports", "tweet_player_events", "lineup_unresolved_player_names", "line_source_captures",
  "line_claim_revisions", "line_claim_relations", "line_entry_revisions", "line_pp_decisions", "line_game_state_observations",
  "lines_ccc", "line_source_snapshots", "cron_job_audit",
] as const;

/**
 * What the handlers wrote, by content: the tables they write (plus the item event rows they update), each row as jsonb
 * without the columns the database fills itself (defaults that read the clock, draw a UUID or a sequence, and updated_at),
 * hashed. Taken before and after the run; the rows only in the second are the writes. Two runs on different reads of the
 * same data wrote the same rows exactly when these lists are equal.
 */
export const DIGEST_TABLES = [...COUNTED_TABLES.filter((t) => t !== "cron_job_audit"), "lines_ccc_ifttt_events", "line_source_ifttt_events"] as const;
export const VOLATILE_COLUMNS_SQL = `select table_name, coalesce(jsonb_agg(column_name order by column_name), '[]') as cols
  from information_schema.columns where table_schema = 'public' and table_name in (${DIGEST_TABLES.map((t) => `'${t}'`).join(", ")})
   and (column_default ~* '(now|clock_timestamp|statement_timestamp|transaction_timestamp|gen_random_uuid|uuid_generate_v4|nextval|random)\\(' or column_name = 'updated_at')
 group by table_name`;
function digestRowsSql(volatile: Record<string, string[]>): string {
  return DIGEST_TABLES.map((t) => `select '${t}' as t, md5((to_jsonb(x) - array[${(volatile[t] ?? []).map((c) => `'${c}'`).join(", ")}]::text[])::text) as h, `
    + `(to_jsonb(x) - array[${(volatile[t] ?? []).map((c) => `'${c}'`).join(", ")}]::text[]) as j from public.${t} x`).join("\nunion all ");
}
export function digestBeforeSql(volatile: Record<string, string[]>): string {
  return `create temp table _write_digest_before as select t, h from (${digestRowsSql(volatile)}) q`;
}
export function digestAfterSql(volatile: Record<string, string[]>, withRows = false): string {
  return `select coalesce(jsonb_object_agg(t, jsonb_build_object('rows', n, 'md5s', hs${withRows ? ", 'json', js" : ""})), '{}') as digest from (
  select t, count(*) as n, jsonb_agg(h order by h) as hs, jsonb_agg(j order by h) as js from (${digestRowsSql(volatile)}) q
   where (t, h) not in (select t, h from _write_digest_before) group by t) d`;
}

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
