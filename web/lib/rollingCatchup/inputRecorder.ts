// Keeps the exact inputs a recompute read (FR-29) without changing the producer: inside `recordInputs`, every GET the
// producer sends is recorded, and anything that is not a GET is refused, so a recompute cannot write. Outside that async
// scope the wrapper passes requests through untouched, so concurrent work in the same process is unaffected.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { RetainedInputs } from "./contract";

/** Stamped on every retained input: the producer closure hash does not cover this file, so a change here needs a new version. */
export const INPUT_RECORDER_VERSION = "rolling-catchup-input-recorder-v2";
type Recorded = { status: number; text: string };
/** Reads every unit of one claim repeats (the whole games table). Lives for one claim, so it is never older than it. */
export type SharedReads = Map<string, Promise<Recorded>>;
type Scope =
  | { kind: "record"; shared: SharedReads; own: Map<string, Recorded>; sharedKeys: Set<string>; conflict?: string; signal: AbortSignal }
  | { kind: "replay"; reads: Map<string, string> };

export class RecordedInputError extends Error {}
function reordered(first: string, second: string): boolean {
  try {
    const rows = (text: string) => {
      const value = JSON.parse(text);
      return Array.isArray(value) ? value.map(row => JSON.stringify(row)).sort() : null;
    };
    const a = rows(first), b = rows(second);
    return !!a && !!b && a.length === b.length && a.every((row, i) => row === b[i]);
  } catch { return false; }
}

const scope = new AsyncLocalStorage<Scope>();
const INSTALLED = Symbol.for("fhfh.rollingCatchup.inputRecorder");
const WRAPPED = Symbol.for("fhfh.rollingCatchup.inputRecorder.wrapped");
const unsupportedSuccess = (status: number) => status > 200 && status < 300;
const isShared = (key: string) => /\/rest\/v1\/games\?/.test(key);

function requestOf(input: RequestInfo | URL, init?: RequestInit): { method: string; key: string } {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  return { method: (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(), key: `${url.pathname}${url.search}` };
}
const respond = (read: Recorded) => new Response(read.text, { status: read.status, headers: { "content-type": "application/json" } });

/** Idempotent, and never uninstalled: the wrapper is inert without a scope. */
export function installInputRecorder(): void {
  const holder = globalThis as unknown as Record<symbol, boolean>;
  // Something replaced fetch after the last install (a framework patch): wrap whatever is current now.
  if (holder[INSTALLED] && WRAPPED in globalThis.fetch) return;
  const original = globalThis.fetch;
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit) => {
    const active = scope.getStore();
    if (!active) return original(input, init);
    const { method, key } = requestOf(input, init);
    if (method !== "GET") throw new RecordedInputError(`A recompute tried to send ${method} ${key.split("?")[0]}`);
    if (active.kind === "replay") {
      const text = active.reads.get(key);
      if (text === undefined) throw new RecordedInputError(`Not in the retained inputs: ${key.split("?")[0]}`);
      return respond({ status: 200, text });
    }
    const read = async (): Promise<Recorded> => {
      const response = await original(input, { ...init, signal: active.signal });
      if (unsupportedSuccess(response.status)) {
        // Do not read a partial body. Each waiter must latch the rejection in its own scope.
        void response.body?.cancel?.().catch(() => undefined);
        return { status: response.status, text: "" };
      }
      return { status: response.status, text: await response.text() };
    };
    const requireFullSuccess = (result: Recorded) => {
      if (unsupportedSuccess(result.status)) {
        active.conflict ??= "input_non_200_success";
        throw new RecordedInputError(active.conflict);
      }
    };
    if (isShared(key)) {
      let pending = active.shared.get(key);
      if (!pending) {
        pending = read();
        active.shared.set(key, pending);
        // A failed shared read must not be served to the next unit or the producer's own retry.
        pending.then((result) => { if (result.status !== 200) active.shared.delete(key); }, () => active.shared.delete(key));
      }
      const result = await pending;
      requireFullSuccess(result);
      if (result.status === 200) active.sharedKeys.add(key);
      return respond(result);
    }
    const result = await read();
    requireFullSuccess(result);
    if (result.status === 200) {
      const first = active.own.get(key);
      if (!first) active.own.set(key, result);
      else if (first.text !== result.text) {
        active.conflict ??= reordered(first.text, result.text) ? "repeat_input_reordered" : "repeat_input_changed";
        throw new RecordedInputError(active.conflict);
      }
    }
    return respond(result);
  };
  globalThis.fetch = Object.assign(wrapped, { [WRAPPED]: true }) as typeof fetch;
  holder[INSTALLED] = true;
}

export type Recording = { own: [string, string][]; shared: [string, string][] };

export async function recordInputs<T>(options: { shared: SharedReads; signal: AbortSignal }, work: () => Promise<T>): Promise<{ value: T; recording: Recording }> {
  installInputRecorder();
  const active: Scope = { kind: "record", shared: options.shared, own: new Map(), sharedKeys: new Set(), signal: options.signal };
  const value = await scope.run(active, work).catch(error => {
    if (active.conflict) throw new RecordedInputError(active.conflict);
    throw error;
  });
  // A producer can catch a read failure. Never pack or save that unit.
  if (active.conflict) throw new RecordedInputError(active.conflict);
  const shared = await Promise.all([...active.sharedKeys].sort().map(async (key) => [key, (await options.shared.get(key)!).text] as [string, string]));
  return { value, recording: { own: [...active.own].map(([key, read]) => [key, read.text] as [string, string]).sort(([a], [b]) => (a < b ? -1 : 1)), shared } };
}

/** Runs the producer on retained inputs alone (E-10): a read that was not retained fails instead of reaching a database. */
export function replayInputs<T>(recording: Recording, work: () => Promise<T>): Promise<T> {
  installInputRecorder();
  return scope.run({ kind: "replay", reads: new Map([...recording.own, ...recording.shared]) }, work);
}

const digest = (buffer: Buffer) => createHash("sha256").update(new Uint8Array(buffer)).digest("hex");
const pack = (value: unknown) => gzipSync(JSON.stringify(value));

type Blob = { sha256: string; body: string };
type SharedPart = { kind: "schedule"; reads: [string, string][] } | { kind: "history"; prefixes: string[] };
const blob = (value: unknown): Blob => { const body = pack(value); return { sha256: digest(body), body: body.toString("base64") }; };

/**
 * Where a read stops being history. Player reads come back oldest first, so everything before the first row dated in the
 * current season is a prefix that stays the same night after night. A power-play, line or clock read is history when
 * every game it asked for is an earlier season's. The split is on text, so joining the halves gives the exact answer.
 */
function historyLength(key: string, text: string, seasonStart: string): number {
  const asked = /[?&]game_?[iI]d=in\.(?:\(|%28)([^)&]*?)(?:\)|%29)/.exec(key);
  if (asked) {
    const firstCurrentGame = Number(seasonStart.slice(0, 4)) * 1_000_000;
    return decodeURIComponent(asked[1]).split(",").every((id) => Number(id) < firstCurrentGame) ? text.length : 0;
  }
  for (const match of text.matchAll(/"date(?:_scraped)?"\s*:\s*"(\d{4}-\d{2}-\d{2})"/g)) {
    if (match[1] >= seasonStart) return Math.max(0, text.lastIndexOf("{", match.index));
  }
  return text.length;
}

/** The unit keeps its own current-season reads. The schedule and the player's earlier seasons are stored once by content. */
export function packRecording(recording: Recording, seasonStart: string): { inputs: RetainedInputs; shared: Blob[] } {
  // Fail closed: a recompute always reads the schedule and the player's own rows, so an empty half means the recorder was bypassed.
  if (!recording.own.length || !recording.shared.length) throw new RecordedInputError("The recompute's inputs were not recorded.");
  const cuts = recording.own.map(([key, text]) => historyLength(key, text, seasonStart));
  const own = blob(recording.own.map(([key, text], index) => [key, text.slice(cuts[index])]));
  const shared = [blob({ kind: "schedule", reads: recording.shared } satisfies SharedPart),
    blob({ kind: "history", prefixes: recording.own.map(([, text], index) => text.slice(0, cuts[index])) } satisfies SharedPart)];
  return { inputs: { recorder: INPUT_RECORDER_VERSION, ...own, shared: shared.map((part) => part.sha256) }, shared };
}

export function unpackRecording(own: { sha256: string; body: Buffer }, shared: { sha256: string; body: Buffer }[]): Recording {
  for (const part of [own, ...shared]) if (digest(part.body) !== part.sha256) throw new RecordedInputError("A retained input does not match its hash.");
  const open = <T,>(body: Buffer) => JSON.parse(gunzipSync(new Uint8Array(body)).toString("utf8")) as T;
  const parts = shared.map((part) => open<SharedPart>(part.body));
  const schedule = parts.find((part) => part.kind === "schedule"), history = parts.find((part) => part.kind === "history");
  const rows = open<[string, string][]>(own.body);
  if (schedule?.kind !== "schedule" || history?.kind !== "history" || history.prefixes.length !== rows.length) throw new RecordedInputError("A retained input is incomplete.");
  return { own: rows.map(([key, rest], index) => [key, history.prefixes[index] + rest]), shared: schedule.reads };
}
