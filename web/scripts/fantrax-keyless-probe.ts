/**
 * Fantrax keyless probe — PROPOSAL, NOT RUN. Needs TJ's separate yes before anyone runs it.
 *
 * Question: Fantrax API v1.8 says every call needs a Fantrax-issued apiKey, yet a customer linked two leagues through
 * Account's Secret-ID path with FHFH's keyless client. At most three read-only GETs on TJ's own league, built exactly as
 * the live release client (e8479bd68) builds them: GET, `accept: application/json`, no apiKey, no explicit User-Agent,
 * 10 s timeout, no retries, ~2 s apart, stopping at the first failure.
 *
 * Default ("league") mode — no Secret ID at all; TJ types his league ID (from his Fantrax league page address):
 *   1. getLeagueInfo?leagueId=…                 keyless league read; rosterPeriods format; playerInfo field names
 *   2. getTeamRosters?leagueId=…&period=<lowest> keyless roster read; roster field names and status codes
 *   3. getTeamRosters?leagueId=…&period=<next>   is an explicit period honoured? (do the two responses differ?)
 * --private mode — the same three calls as the default mode, on a PRIVATE league TJ belongs to (one he did not make
 * public). It answers: does a pasted league ID load a private league keylessly, or only public ones? Each call gets a
 * verdict (data / refused / empty / unclear) and, when Fantrax refuses, the short error fields it sent (typed ID
 * scrubbed). It stops at the first call that is not data. The receipt's leagueVerdict is data only when every call
 * was data (the quick path needs both the team list and a roster); otherwise it is the first other verdict.
 * Reading the result:
 *   data     200 with teamInfo listing teams (and rosterItems on the roster calls): league-ID loading reaches private
 *            leagues, so any signed-in FHFH user holding the ID could read that league through the quick path.
 *   refused  401/403/404, an HTML login page, or a JSON body carrying error/errorCode: private leagues need more than
 *            the ID (a key or the owner's Secret ID). A refusal cannot tell "private" from a mistyped ID, so copy the
 *            ID from the league page address and, if possible, run the default mode on a public league first.
 *   empty    200 with an empty body, no teams or no roster items: treat as private-blocked until shown otherwise.
 *   unclear  timeout, network error, 429, 5xx, a non-JSON 200 or an unfamiliar JSON body: inconclusive; do not retry
 *            in a loop.
 * --discovery mode — also tests today's Account path; TJ types his Secret ID (Fantrax → User Profile) at a no-echo
 * prompt in his own terminal:
 *   1. getLeagues?userSecretId=…   2. getLeagueInfo for the league he picks   3. getTeamRosters for the lowest period
 *
 * Nothing is read from the database or Vault. The Secret ID and league ID are never printed, saved or sent anywhere
 * but Fantrax. The saved receipt (~/fhfh-fantrax-probe/) keeps status codes, field names, value types, date formats and
 * short enum codes; ids, names and amounts are replaced. When Fantrax refuses, it also keeps the refusal's own short
 * error/code/message fields (or an HTML page title), up to 160 characters each, with the typed ID, emails and long
 * numbers scrubbed. Such a message could still name the league, so read the receipt before sharing it.
 *
 * Run (only after TJ's yes), from web/:
 *   FANTRAX_PROBE_APPROVED=yes npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' scripts/fantrax-keyless-probe.ts [--private | --discovery]
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { normalizeFantraxDiscovery } from "../lib/integrations/fantrax/normalize";

const BASE = "https://www.fantrax.com/fxea/general";
const TIMEOUT_MS = 10_000;
const SPACING_MS = 2_000;
const ENUM_FIELDS = new Set(["status", "position", "pos", "eligiblepos", "type", "sport"]);
const ENUM_VALUE = /^[A-Za-z_+]{1,24}(?:[,/][A-Za-z_+]{1,24})*$/;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$|^[A-Z][a-z]{2} \d{1,2}, \d{4}$/;
const ID_KEYED = new Set(["rosters", "teaminfo", "playerinfo", "leagues"]);

const ERROR_KEYS = /^(error|errors|errorcode|code|message|msg|reason|description|status)$/i;

type Shape = string | { [key: string]: Shape } | Shape[];
export type LeagueReadVerdict = "data" | "refused" | "empty" | "unclear";
export type ProbeCall = {
  endpoint: string; status: number | "timeout" | "network" | "stopped"; contentType: string | null; ms: number;
  edgeBlocked?: boolean; mentionsApiKey?: boolean; htmlLogin?: boolean; errorFields?: Record<string, string>;
  verdict?: LeagueReadVerdict; shape?: Shape; enums?: Record<string, string[]>; notes?: string[];
};

/** Field names and value types only. Keys of known id-keyed maps, or with digits, become "<id>"; strings become their kind. */
export function summarizeShape(value: unknown, depth = 0, parentKey = ""): Shape {
  if (depth > 6) return "…";
  if (Array.isArray(value)) return value.length ? [summarizeShape(value[0], depth + 1, parentKey), `…${value.length} items`] : [];
  if (value && typeof value === "object") {
    const out: Record<string, Shape> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    const idKeyed = ID_KEYED.has(parentKey.toLowerCase()) || (depth === 0 && entries.every(([, child]) => child && typeof child === "object"))
      || entries.some(([key]) => /\d|[^A-Za-z_]/.test(key));
    for (const [key, child] of idKeyed ? entries.slice(0, 1) : entries) out[idKeyed ? `<id> ×${entries.length}` : key] = summarizeShape(child, depth + 1, key);
    return out;
  }
  if (typeof value === "string") return DATE_LIKE.test(value) ? `date-string "${value}"` : "string";
  return value === null ? "null" : typeof value;
}

/** Distinct values of enum-like fields (status, position, …); anything that is not a short code is withheld. */
export function collectEnums(value: unknown, into: Record<string, Set<string>> = {}) {
  if (Array.isArray(value)) value.forEach((item) => collectEnums(item, into));
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (typeof child === "string" && ENUM_FIELDS.has(key.toLowerCase())) (into[key] ??= new Set()).add(ENUM_VALUE.test(child) ? child : "<withheld>");
      else collectEnums(child, into);
    }
  }
  return into;
}

/** Typed values (league ID, Secret ID) become placeholders; emails and long numbers are dropped; text is cut short. */
export function scrubText(text: string, typed: string[]) {
  let out = text;
  for (const value of typed) if (value.length >= 4) out = out.split(value).join("<typed>");
  return out.replace(/[^\s@"']+@[^\s@"']+/g, "<email>").replace(/\d{5,}/g, "<n>").replace(/\s+/g, " ").trim().slice(0, 160);
}

/** What a refusal said: top-level error-like fields only (error, code, message, …), scrubbed. Never the whole body. */
export function errorFields(payload: unknown, text: string, typed: string[]): Record<string, string> | undefined {
  const root = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
  if (!root) {
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1];
    return title ? { htmlTitle: scrubText(title, typed) } : text.trim() && !/<[a-z!]/i.test(text) ? { body: scrubText(text, typed) } : undefined;
  }
  const fields = Object.entries(root).flatMap(([key, value]) => {
    if (!ERROR_KEYS.test(key)) return [];
    const flat = Array.isArray(value) ? value.slice(0, 3).filter((item) => typeof item === "string").join("; ") : value;
    return ["string", "number", "boolean"].includes(typeof flat) ? [[key, scrubText(String(flat), typed)] as const] : [];
  });
  return fields.length ? Object.fromEntries(fields) : undefined;
}

/** Did a keyless read return league data, a refusal, an empty answer, or nothing conclusive? */
export function leagueReadVerdict(result: Pick<ProbeCall, "status" | "htmlLogin">, payload: unknown, body: "json" | "empty" | "not-json" = "json"): LeagueReadVerdict {
  if (typeof result.status !== "number") return "unclear";
  if (result.htmlLogin || [401, 403, 404].includes(result.status)) return "refused";
  if (result.status !== 200 || body === "not-json") return "unclear";
  if (body === "empty" || payload === null || payload === undefined || payload === "") return "empty";
  if (typeof payload !== "object") return "unclear";
  if (Array.isArray(payload)) return payload.length ? "unclear" : "empty";
  const root = payload as Record<string, unknown>;
  if (["error", "errors", "errorCode"].some((key) => root[key])) return "refused";
  const map = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? Object.values(value as Record<string, unknown>) : null);
  const teams = map(root.teamInfo);
  if (teams) return teams.length ? "data" : "empty";
  const rosters = map(root.rosters);
  if (rosters) return rosters.some((team) => Array.isArray((team as Record<string, unknown> | null)?.rosterItems) && ((team as Record<string, unknown>).rosterItems as unknown[]).length) ? "data" : "empty";
  return Object.keys(root).length ? "unclear" : "empty";
}

/** No-echo line editing for raw-mode input: Enter ends, Ctrl-C aborts, Backspace deletes; pasted chunks append. */
export function applyKeys(value: string, chunk: string): { value: string; done: boolean; aborted: boolean } {
  for (const char of chunk) {
    if (char === "\u0003") return { value: "", done: true, aborted: true };
    if (char === "\r" || char === "\n") return { value, done: true, aborted: false };
    if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
    else if (char >= " ") value += char;
  }
  return { value, done: false, aborted: false };
}

function hiddenPrompt(question: string): Promise<string> {
  if (!process.stdin.isTTY) return Promise.reject(new Error("Run this in an interactive terminal."));
  process.stdout.write(question);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (data: Buffer) => {
      const next = applyKeys(value, data.toString("utf8"));
      value = next.value;
      if (!next.done) return;
      process.stdin.off("data", onData); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write("\n");
      if (next.aborted) reject(new Error("Cancelled.")); else resolve(value.trim());
    };
    process.stdin.on("data", onData);
  });
}

function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); resolve(answer.trim()); }));
}

async function call(endpoint: string, params: Record<string, string>): Promise<{ result: ProbeCall; payload: unknown }> {
  const url = new URL(`${BASE}/${endpoint}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const response = await fetch(url, { method: "GET", headers: { accept: "application/json" }, signal: controller.signal });
    const text = await response.text();
    const result: ProbeCall = { endpoint, status: response.status, contentType: response.headers.get("content-type"), ms: Date.now() - started,
      edgeBlocked: /error code:?\s*1010|access denied/i.test(text), mentionsApiKey: /api ?key/i.test(text),
      htmlLogin: /<html/i.test(text) && /log ?in|sign ?in/i.test(text) };
    let payload: unknown = null;
    let body: "json" | "empty" | "not-json" = "json";
    try { payload = JSON.parse(text); } catch { body = text.trim() ? "not-json" : "empty"; result.notes = [body === "empty" ? "body is empty" : "body is not JSON"]; }
    if (endpoint !== "getLeagues") result.verdict = leagueReadVerdict(result, payload, body);
    if (result.status !== 200 || (result.verdict && result.verdict !== "data")) result.errorFields = errorFields(payload, text, Object.values(params));
    return { result, payload };
  } catch (error) {
    return { result: { endpoint, status: error instanceof Error && error.name === "AbortError" ? "timeout" : "network", contentType: null, ms: Date.now() - started, verdict: "unclear" }, payload: null };
  } finally { clearTimeout(timer); }
}

const ok = (result: ProbeCall) => result.status === 200 && !result.notes?.length;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
const enumsOf = (value: unknown) => Object.fromEntries(Object.entries(collectEnums(value)).map(([key, values]) => [key, [...values].sort()]));

/** The two lowest-numbered roster periods: always in the past once a season is under way; no date arithmetic. */
export function lowestPeriods(info: unknown): number[] {
  const periods = (info as Record<string, unknown> | null)?.rosterPeriods;
  return Array.isArray(periods) ? periods.map((row) => Number((row as Record<string, unknown>)?.number)).filter(Number.isInteger).sort((a, b) => a - b).slice(0, 2) : [];
}

async function main(argv: string[]) {
  if (process.env.FANTRAX_PROBE_APPROVED !== "yes") throw new Error("Not approved. This probe runs only after TJ's yes (FANTRAX_PROBE_APPROVED=yes). No request was made.");
  const discovery = argv.includes("--discovery");
  const privateLeague = !discovery && argv.includes("--private");
  const calls: ProbeCall[] = [];
  const save = () => {
    const dir = join(homedir(), "fhfh-fantrax-probe");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `keyless-probe-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    const verdicts = calls.filter((row) => row.endpoint === "getLeagueInfo" || row.endpoint === "getTeamRosters").map((row) => row.verdict ?? "unclear");
    const leagueVerdict = verdicts.length && verdicts.every((verdict) => verdict === "data") ? "data" : verdicts.find((verdict) => verdict !== "data") ?? "unclear";
    console.log(`League read verdict: ${leagueVerdict}`);
    writeFileSync(path, JSON.stringify({ probe: "fantrax-keyless", mode: discovery ? "discovery" : privateLeague ? "private-league" : "league", leagueVerdict,
      request: "as e8479bd68: GET, accept only, no apiKey, no explicit User-Agent", calls }, null, 2));
    console.log(`Redacted receipt: ${path}`);
  };
  const stop = (note: string) => { calls.push({ endpoint: "(stopped)", status: "stopped", contentType: null, ms: 0, notes: [note] }); save(); };
  const wait = () => new Promise((resolve) => setTimeout(resolve, SPACING_MS));

  let leagueId: string;
  if (discovery) {
    const secretId = await hiddenPrompt("Fantrax Secret ID (not shown, never saved): ");
    if (!secretId) throw new Error("No Secret ID entered. No request was made.");
    const leagues = await call("getLeagues", { userSecretId: secretId });
    calls.push({ ...leagues.result, shape: summarizeShape(leagues.payload) });
    if (!ok(leagues.result)) return save();
    const found = normalizeFantraxDiscovery(leagues.payload);
    calls[0].notes = [`${found.length} NHL league(s) parsed by FHFH's discovery normalizer`];
    found.forEach((league, index) => console.log(`  [${index}] ${league.name}`));
    const pick = found[Number(await prompt("Pick your league by number (shown here only): "))];
    if (!pick) return stop("no league picked");
    leagueId = pick.externalLeagueKey;
    await wait();
  } else {
    leagueId = await prompt(`Fantrax ${privateLeague ? "PRIVATE " : ""}league ID (from your league page address; never saved): `);
    if (!/^[A-Za-z0-9]{4,40}$/.test(leagueId)) throw new Error("That doesn't look like a Fantrax league ID. No request was made.");
  }

  const info = await call("getLeagueInfo", { leagueId });
  calls.push({ ...info.result, shape: summarizeShape(info.payload), enums: enumsOf(info.payload) });
  // A refusal or an empty answer is the result: stop at one call.
  if (!ok(info.result) || info.result.verdict !== "data") return save();
  const periods = lowestPeriods(info.payload);
  if (!periods.length) return stop("no numbered rosterPeriods in getLeagueInfo");

  const rosterDigests: string[] = [];
  for (const period of discovery ? periods.slice(0, 1) : periods) {
    await wait();
    const roster = await call("getTeamRosters", { leagueId, period: String(period) });
    const echoed = (roster.payload as Record<string, unknown> | null)?.period;
    calls.push({ ...roster.result, shape: summarizeShape(roster.payload), enums: enumsOf(roster.payload),
      notes: [echoed == null ? "response does not echo period" : Number(echoed) === period ? "response echoes the requested period" : "response period differs from the requested one"] });
    if (!ok(roster.result) || roster.result.verdict !== "data") return save();
    rosterDigests.push(digest((roster.payload as Record<string, unknown> | null)?.rosters));
  }
  if (rosterDigests.length === 2) calls[calls.length - 1].notes!.push(rosterDigests[0] === rosterDigests[1]
    ? "the two periods returned identical rosters: honour of an explicit period is unproven"
    : "the two periods returned different rosters: an explicit period is honoured");
  save();
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
