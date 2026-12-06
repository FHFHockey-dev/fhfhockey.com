import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextApiRequest, NextApiResponse } from "next";
import { createHash } from "node:crypto";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { getServiceRoleClient } from "lib/supabase/server";
import { invokedByCron } from "utils/adminOnlyMiddleware";

// FORGE served capture (TJ, 2026-12-05: replaces gates 2, 5 and 10 of prd-forge-rso-natural-verification). Fired once a
// day by its own Supabase Cron job (forge_served_capture.fire_v1, Vault cron_secret as Bearer). It makes real public
// GETs of the two readers at the apex, exactly as the sealed collector did, and records the exact response bytes and
// their SHA-256 through forge_served_capture_record_v1, which re-hashes the bytes, adds the date's FORGE issuance from
// the database and refuses to overwrite. It never runs a reader in-process: only bytes the public apex served count.
// Every database call shares one deadline (110 s after entry), inside maxDuration 120 s: a slow day ends as
// record_unconfirmed, never as a killed function.
export const config = { maxDuration: 120 };

export const ORIGIN = "https://fhfhockey.com";
export const GET_MS = 20_000, MAX_BYTES = 4 * 1024 * 1024, RPC_MS = 10_000, DEADLINE_MS = 110_000;
/** Bodies travel to the database in parts of at most 512 KiB (699,052 base64 characters), so every Data API request
 * stays under about 0.7 MiB: below nginx's documented default client_max_body_size of 1 MiB, the most restrictive
 * common gateway default (Supabase's API gateway, Kong, is nginx-based). Supabase's configured limit is not relied on.
 * A 4 MiB body is 8 parts. */
export const CHUNK_BYTES = 512 * 1024;
export const READERS = ["start_chart", "rso_daily"] as const;
export type Reader = typeof READERS[number];
export type Outcome = "captured" | "http_error" | "redirect" | "capped" | "timeout" | "transport_error";
const KEPT_HEADERS = ["content-type", "content-length", "cache-control", "age", "etag", "date", "x-vercel-id", "x-vercel-cache"];

export type Capture = {
  reader: Reader; url: string; outcome: Outcome; httpStatus: number | null; bytes: Uint8Array | null; sha256: string | null;
  requestedAt: string; receivedAt: string | null; headers: Record<string, string>;
};

export function easternDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** The sealed collector's two requests (operator-20261203 collect.sh), dated to the Eastern date being served. */
export function readerUrl(reader: Reader, date: string, seasonId: number): string {
  if (reader === "start_chart") return `${ORIGIN}/api/v1/start-chart?date=${date}`;
  return `${ORIGIN}/api/v1/roster-schedule-optimizer/data?seasonId=${seasonId}&startDate=${date}&endDate=${date}`
    + "&timeZone=America%2FNew_York";
}

/** One public GET: 20 s, 4 MiB, no redirects, no retries. Only a complete 2xx body under the cap is "captured". */
export async function captureReader(reader: Reader, url: string, fetchImpl: typeof fetch = fetch): Promise<Capture> {
  const requestedAt = new Date().toISOString();
  const base = { reader, url, requestedAt, bytes: null, sha256: null } as const;
  let response: Response;
  try {
    response = await fetchImpl(url, { method: "GET", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(GET_MS),
      headers: { accept: "application/json", "user-agent": "fhfh-forge-served-capture/1" } });
  } catch (error) {
    const timeout = (error as { name?: string })?.name === "TimeoutError" || (error as { name?: string })?.name === "AbortError";
    return { ...base, outcome: timeout ? "timeout" : "transport_error", httpStatus: null, receivedAt: null, headers: {} };
  }
  const headers: Record<string, string> = {};
  for (const name of KEPT_HEADERS) { const value = response.headers.get(name); if (value !== null) headers[name] = value.slice(0, 200); }
  const httpStatus = response.status;
  const done = (outcome: Outcome): Capture => ({ ...base, outcome, httpStatus, receivedAt: new Date().toISOString(), headers });
  if (response.type === "opaqueredirect" || (httpStatus >= 300 && httpStatus < 400)) { await response.body?.cancel().catch(() => {}); return done("redirect"); }
  if (httpStatus < 200 || httpStatus > 299) { await response.body?.cancel().catch(() => {}); return done("http_error"); }
  if (Number(headers["content-length"] ?? 0) > MAX_BYTES) { await response.body?.cancel().catch(() => {}); return done("capped"); }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const stream = response.body?.getReader();
    while (stream) {
      const { done: end, value } = await stream.read();
      if (end) break;
      total += value.byteLength;
      if (total > MAX_BYTES) { await stream.cancel().catch(() => {}); return done("capped"); }
      chunks.push(value);
    }
  } catch (error) {
    const timeout = (error as { name?: string })?.name === "TimeoutError" || (error as { name?: string })?.name === "AbortError";
    return done(timeout ? "timeout" : "transport_error");
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return { ...done("captured"), bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

type RecordStatus = "recorded" | "duplicate" | "record_failed";

export async function handler(req: NextApiRequest, res: NextApiResponse, fetchImpl: typeof fetch = fetch) {
  const deadline = Date.now() + DEADLINE_MS;
  const budget = () => Math.min(RPC_MS, deadline - Date.now());
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ status: "method_not_allowed" });
  }
  if (Object.keys(req.query ?? {}).length) return res.status(400).json({ status: "unexpected_parameters" });
  if (!invokedByCron(req.headers.authorization ?? "")) return res.status(401).json({ status: "unauthorized" });
  const sha = process.env.VERCEL_GIT_COMMIT_SHA;
  if (process.env.VERCEL_ENV !== "production" || !sha || !/^[a-f0-9]{40}$/.test(sha)) return res.status(503).json({ status: "release_unpinned" });
  const deploymentId = process.env.VERCEL_DEPLOYMENT_ID?.slice(0, 100) || null;

  // Untyped on purpose, as in forge-live-capture: the generated types predate this migration's RPC.
  const db: SupabaseClient = getServiceRoleClient();
  const date = easternDate(new Date());
  let seasonId: number;
  try {
    const games = await db.from("games").select("seasonId").eq("date", date).limit(1).abortSignal(AbortSignal.timeout(budget()));
    if (games.error) return res.status(503).json({ status: "schedule_unavailable", date, sha });
    if (!games.data?.length) return res.status(200).json({ status: "no_games", date, sha });
    seasonId = Number((games.data[0] as { seasonId: unknown }).seasonId);
    if (!Number.isSafeInteger(seasonId)) return res.status(503).json({ status: "schedule_unavailable", date, sha });
  } catch {
    return res.status(503).json({ status: "schedule_unavailable", date, sha });
  }

  // Sequential, concurrency one: the two readers are captured one after the other, each recorded before the next GET.
  const readers: Array<{ reader: Reader; outcome: Outcome; httpStatus: number | null; sha256: string | null; bytes: number | null; record: RecordStatus }> = [];
  const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const left = budget();
    if (left <= 0) throw new Error("deadline");
    const result = await db.rpc(name, args).abortSignal(AbortSignal.timeout(left));
    if (result.error) throw new Error("rpc_error");
    return result.data;
  };
  for (const reader of READERS) {
    if (deadline - Date.now() < GET_MS + RPC_MS) {
      readers.push({ reader, outcome: "timeout", httpStatus: null, sha256: null, bytes: null, record: "record_failed" });
      continue;
    }
    const capture = await captureReader(reader, readerUrl(reader, date, seasonId), fetchImpl);
    const bytes = capture.outcome === "captured" ? capture.bytes ?? new Uint8Array(0) : null;
    const parts = bytes ? Math.ceil(bytes.byteLength / CHUNK_BYTES) : null;
    let record: RecordStatus = "record_failed";
    try {
      let duplicate = false;
      for (let part = 0; bytes && parts && part < parts && !duplicate; part++) {
        const chunk = bytes.subarray(part * CHUNK_BYTES, Math.min(bytes.byteLength, (part + 1) * CHUNK_BYTES));
        const stored = await call("forge_served_capture_chunk_v1", { p_served_date: date, p_reader: reader, p_body_sha256: capture.sha256,
          p_part: part, p_parts: parts, p_chunk_b64: Buffer.from(chunk).toString("base64") });
        if (stored === "duplicate") duplicate = true;
        else if (stored !== "stored" && stored !== "present") throw new Error("chunk_unconfirmed");
      }
      const result = duplicate ? "duplicate" : await call("forge_served_capture_record_v1", {
        p_served_date: date, p_reader: reader, p_url: capture.url, p_outcome: capture.outcome, p_http_status: capture.httpStatus,
        p_body_sha256: capture.sha256, p_body_bytes: bytes?.byteLength ?? null, p_body_parts: parts,
        p_requested_at: capture.requestedAt, p_received_at: capture.receivedAt, p_headers: capture.headers,
        p_code_version: sha, p_deployment_id: deploymentId,
      });
      if (result === "recorded" || result === "duplicate") record = result;
    } catch {
      record = "record_failed";
    }
    readers.push({ reader, outcome: capture.outcome, httpStatus: capture.httpStatus, sha256: capture.sha256,
      bytes: capture.bytes?.byteLength ?? null, record });
  }
  const status = readers.some(row => row.record === "record_failed") ? "record_unconfirmed"
    : readers.every(row => row.record === "duplicate") ? "duplicate"
    : readers.some(row => row.record === "recorded" && row.outcome !== "captured") ? "capture_failed" : "captured";
  const code = status === "record_unconfirmed" ? 503 : status === "capture_failed" ? 502 : 200;
  return res.status(code).json({ status, date, seasonId, sha, deploymentId, readers });
}

export default withCronJobAudit((req: NextApiRequest, res: NextApiResponse) => handler(req, res), {
  jobName: "forge-served-capture",
  responsePreviewKeys: ["status", "date", "sha"],
});
