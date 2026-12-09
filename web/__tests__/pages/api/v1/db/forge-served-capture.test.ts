// @vitest-environment node
import { createHash } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { afterEach, expect, it, vi } from "vitest";
import { captureReader, CHUNK_BYTES, easternDate, handler, MAX_BYTES, readerUrl } from "pages/api/v1/db/forge-served-capture";
import * as server from "lib/supabase/server";

const sha = "0123456789abcdef0123456789abcdef01234567";
const cron = "local-cron-secret-for-served-capture-tests";
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

function stub(overrides: Record<string, string | undefined> = {}) {
  for (const [name, value] of Object.entries({ VERCEL_ENV: "production", VERCEL_GIT_COMMIT_SHA: sha, CRON_SECRET: cron,
    VERCEL_DEPLOYMENT_ID: "dpl_test", ...overrides })) vi.stubEnv(name, value);
}

type RpcResult = { error: unknown; data: unknown };
function database(games: RpcResult = { error: null, data: [{ seasonId: 20262027 }] }, record: (args: any, name: string) => RpcResult =
  (_args, name) => ({ error: null, data: name === "forge_served_capture_chunk_v1" ? "stored" : "recorded" })) {
  const calls: any[] = [];
  const rpc = vi.fn((name: string, args: any) => { calls.push({ name, args }); return { abortSignal: async () => record(args, name) }; });
  const query = { select: () => query, eq: () => query, limit: () => query, abortSignal: async () => games };
  const from = vi.fn(() => query);
  vi.spyOn(server, "getServiceRoleClient").mockReturnValue({ rpc, from } as unknown as ReturnType<typeof server.getServiceRoleClient>);
  return { calls, rpc, from };
}

async function call(req: Partial<NextApiRequest>, fetchImpl: typeof fetch) {
  let code = 0, body: any;
  const headers: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => { headers[k] = v; }, status(value: number) { code = value; return this; },
    json(value: unknown) { body = value; return this; } };
  await handler({ method: "POST", query: {}, headers: { authorization: `Bearer ${cron}` }, ...req } as unknown as NextApiRequest,
    res as unknown as NextApiResponse, fetchImpl);
  return { code, body, headers };
}

const ok = (text: string, init: ResponseInit = {}) => new Response(text, { status: 200, headers: { "content-type": "application/json", "x-vercel-id": "iad1::abc", "set-cookie": "s=1" }, ...init });

it.each([
  [{ method: "GET" }, {}, 405, "method_not_allowed"],
  [{ query: { date: "2026-12-06" } }, {}, 400, "unexpected_parameters"],
  [{ headers: {} }, {}, 401, "unauthorized"],
  [{ headers: { authorization: `Bearer ${cron}x` } }, {}, 401, "unauthorized"],
  [{}, { CRON_SECRET: "" }, 401, "unauthorized"],
  [{}, { VERCEL_ENV: "preview" }, 503, "release_unpinned"],
  [{}, { VERCEL_GIT_COMMIT_SHA: undefined }, 503, "release_unpinned"],
  [{}, { VERCEL_GIT_COMMIT_SHA: "", GIT_SHA: sha }, 503, "release_unpinned"],
])("refuses %j %j before any database call or GET, without caching", async (req, env, code, status) => {
  stub(env);
  const db = database();
  const fetchImpl = vi.fn();
  const result = await call(req, fetchImpl as unknown as typeof fetch);
  expect(result).toMatchObject({ code, body: { status } });
  expect(result.headers["Cache-Control"]).toBe("no-store, max-age=0");
  expect(db.rpc).not.toHaveBeenCalled();
  expect(db.from).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("captures both readers at the apex in order, one at a time, and records exact bytes with their SHA-256", async () => {
  stub();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:45:01Z"));
  const db = database();
  const bodies = ['{"rows":[1]}', '{"forecastManifest":{"runId":"r"},"rows":[]}'];
  const order: string[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    order.push(url);
    expect(init).toMatchObject({ method: "GET", redirect: "manual", cache: "no-store" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return ok(bodies[order.length - 1]);
  });
  const result = await call({}, fetchImpl as unknown as typeof fetch);
  expect(order).toEqual([
    "https://fhfhockey.com/api/v1/start-chart?date=2026-12-10",
    "https://fhfhockey.com/api/v1/roster-schedule-optimizer/data?seasonId=20262027&startDate=2026-12-10&endDate=2026-12-10&timeZone=America%2FNew_York",
  ]);
  expect(result.code).toBe(200);
  expect(result.body).toMatchObject({ status: "captured", date: "2026-12-10", seasonId: 20262027, sha, deploymentId: "dpl_test" });
  expect(db.calls.map(c => c.name)).toEqual(["forge_served_capture_chunk_v1", "forge_served_capture_record_v1",
    "forge_served_capture_chunk_v1", "forge_served_capture_record_v1"]);
  [0, 1].forEach(index => {
    const chunk = db.calls[index * 2].args, args = db.calls[index * 2 + 1].args;
    const digest = createHash("sha256").update(bodies[index]).digest("hex");
    expect(Buffer.from(chunk.p_chunk_b64, "base64").toString("utf8")).toBe(bodies[index]);
    expect(chunk).toMatchObject({ p_served_date: "2026-12-10", p_reader: ["start_chart", "rso_daily"][index], p_body_sha256: digest, p_part: 0, p_parts: 1 });
    expect(args).toMatchObject({ p_served_date: "2026-12-10", p_reader: ["start_chart", "rso_daily"][index], p_outcome: "captured",
      p_http_status: 200, p_body_sha256: digest, p_body_bytes: Buffer.byteLength(bodies[index]), p_body_parts: 1,
      p_code_version: sha, p_deployment_id: "dpl_test" });
    expect(args).not.toHaveProperty("p_body_b64");
    expect(args.p_headers).toMatchObject({ "content-type": "application/json", "x-vercel-id": "iad1::abc" });
    expect(args.p_headers).not.toHaveProperty("set-cookie");
  });
});

it("answers no_games without any GET on a day with no games", async () => {
  stub();
  const db = database({ error: null, data: [] });
  const fetchImpl = vi.fn();
  const result = await call({}, fetchImpl as unknown as typeof fetch);
  expect(result).toMatchObject({ code: 200, body: { status: "no_games" } });
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(db.rpc).not.toHaveBeenCalled();
});

it("refuses when the schedule cannot be read", async () => {
  stub();
  database({ error: { message: "boom" }, data: null });
  const fetchImpl = vi.fn();
  expect(await call({}, fetchImpl as unknown as typeof fetch)).toMatchObject({ code: 503, body: { status: "schedule_unavailable" } });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it.each([
  ["redirect", () => new Response(null, { status: 308, headers: { location: "https://www.fhfhockey.com/" } })],
  ["http_error", () => new Response("no", { status: 503 })],
  ["timeout", () => { const error = new Error("t"); error.name = "TimeoutError"; throw error; }],
  ["transport_error", () => { throw new TypeError("fetch failed"); }],
  ["capped", () => ok("x", { headers: { "content-length": String(MAX_BYTES + 1) } })],
])("records a %s outcome without a body and answers 502 so the cron report flags it", async (outcome, respond) => {
  stub();
  const db = database();
  const result = await call({}, vi.fn(async () => respond()) as unknown as typeof fetch);
  expect(result.code).toBe(502);
  expect(result.body.status).toBe("capture_failed");
  expect(db.calls.map(c => c.name)).toEqual(["forge_served_capture_record_v1", "forge_served_capture_record_v1"]);
  for (const { args } of db.calls) expect(args).toMatchObject({ p_outcome: outcome, p_body_sha256: null, p_body_bytes: null, p_body_parts: null });
});

it("caps a streamed body that grows past 4 MiB without a content-length", async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({ pull(controller) { if (sent++ < 6) controller.enqueue(chunk); else controller.close(); } });
  const capture = await captureReader("start_chart", "https://fhfhockey.com/api/v1/start-chart?date=2026-12-10",
    vi.fn(async () => new Response(stream, { status: 200 })) as unknown as typeof fetch);
  expect(capture).toMatchObject({ outcome: "capped", bytes: null, sha256: null, httpStatus: 200 });
  expect(sent).toBeLessThanOrEqual(6);
});

it("captures a body of exactly 4 MiB", async () => {
  const bytes = new Uint8Array(MAX_BYTES).fill(7);
  const capture = await captureReader("rso_daily", "u", vi.fn(async () => new Response(bytes, { status: 200 })) as unknown as typeof fetch);
  expect(capture.outcome).toBe("captured");
  expect(capture.bytes?.byteLength).toBe(MAX_BYTES);
});

it("reports duplicate when both receipts already exist, and never retries a GET", async () => {
  stub();
  const db = database(undefined, () => ({ error: null, data: "duplicate" }));
  const fetchImpl = vi.fn(async () => ok("{}"));
  expect(await call({}, fetchImpl as unknown as typeof fetch)).toMatchObject({ code: 200, body: { status: "duplicate" } });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  // A duplicate answered at the first part sends no further part and no receipt.
  expect(db.calls.map(c => c.name)).toEqual(["forge_served_capture_chunk_v1", "forge_served_capture_chunk_v1"]);
});

it("answers 503 record_unconfirmed when the database refuses a record", async () => {
  stub();
  database(undefined, () => ({ error: { message: "forge_served_capture_body_digest_mismatch" }, data: null }));
  expect(await call({}, vi.fn(async () => ok("{}")) as unknown as typeof fetch)).toMatchObject({ code: 503, body: { status: "record_unconfirmed" } });
});

it("dates the capture by the Eastern calendar", () => {
  expect(easternDate(new Date("2026-12-10T04:59:59Z"))).toBe("2026-12-09");
  expect(easternDate(new Date("2026-12-10T12:45:00Z"))).toBe("2026-12-10");
  expect(readerUrl("start_chart", "2026-12-10", 20262027)).toBe("https://fhfhockey.com/api/v1/start-chart?date=2026-12-10");
});

it("sends a 4 MiB body as 8 parts of 512 KiB, every request under 1 MiB, which reassemble to the exact bytes", async () => {
  stub();
  const db = database();
  const big = new Uint8Array(MAX_BYTES);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) % 251;
  const fetchImpl = vi.fn(async (url: string) => url.includes("start-chart") ? new Response(big, { status: 200 }) : ok("{}"));
  const result = await call({}, fetchImpl as unknown as typeof fetch);
  expect(result.body.status).toBe("captured");
  const chunks = db.calls.filter(c => c.name === "forge_served_capture_chunk_v1" && c.args.p_reader === "start_chart");
  expect(chunks.map(c => c.args.p_part)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(chunks.every(c => c.args.p_parts === 8)).toBe(true);
  for (const c of db.calls) expect(Buffer.byteLength(JSON.stringify(c.args))).toBeLessThan(1024 * 1024);
  expect(Math.max(...chunks.map(c => c.args.p_chunk_b64.length))).toBe(Math.ceil(CHUNK_BYTES / 3) * 4);
  const hash = createHash("sha256");
  let length = 0;
  for (const c of chunks) { const part = Uint8Array.from(Buffer.from(c.args.p_chunk_b64, "base64")); length += part.byteLength; hash.update(part); }
  expect(length).toBe(MAX_BYTES);
  expect(hash.digest("hex")).toBe(createHash("sha256").update(big).digest("hex"));
  const receipt = db.calls.find(c => c.name === "forge_served_capture_record_v1" && c.args.p_reader === "start_chart")!.args;
  expect(receipt).toMatchObject({ p_body_bytes: MAX_BYTES, p_body_parts: 8, p_body_sha256: createHash("sha256").update(big).digest("hex") });
});

it("records an empty 2xx body as captured with zero parts and no part upload", async () => {
  stub();
  const db = database();
  await call({}, vi.fn(async () => new Response("", { status: 200 })) as unknown as typeof fetch);
  expect(db.calls.map(c => c.name)).toEqual(["forge_served_capture_record_v1", "forge_served_capture_record_v1"]);
  expect(db.calls[0].args).toMatchObject({ p_outcome: "captured", p_body_bytes: 0, p_body_parts: 0,
    p_body_sha256: createHash("sha256").update("").digest("hex") });
});

it("never writes a receipt when a part is not confirmed", async () => {
  stub();
  const db = database(undefined, (_args, name) => ({ error: name === "forge_served_capture_chunk_v1" ? { message: "boom" } : null, data: "recorded" }));
  expect(await call({}, vi.fn(async () => ok("{}")) as unknown as typeof fetch)).toMatchObject({ code: 503, body: { status: "record_unconfirmed" } });
  expect(db.calls.some(c => c.name === "forge_served_capture_record_v1")).toBe(false);
});
