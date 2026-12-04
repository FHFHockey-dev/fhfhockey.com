// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIT_NATIVE_SHA256, AUDIT_SOURCE_SHA256, AuditReadError, readPilotDay } from "./auditRead";
import { PILOT_API_SCHEMA, pilotApi } from "./connection";
import { beginSlot } from "./control";
import pinned from "./pinnedAuditSql.json";

const input = { dispatchId: "a47d1b80-3c08-4ee8-911c-80300825d6f1", dayNumber: 1, scheduledAt: "2030-01-01T17:00:00.000Z",
  pending: [2026029998], newLimit: 2 };
const slot = Date.parse(input.scheduledAt);
const sha = (body: string) => createHash("sha256").update(body, "utf8").digest("hex");
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
// Unsigned stand-ins: the client only checks claims; the Data API verifies signatures.
const token = (claims: Record<string, unknown>) => `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}.c2lnbmF0dXJl`;
const hours = (n: number) => Math.floor(Date.now() / 1000) + n * 3600;
const permitToken = "0123456789abcdef".repeat(4);
const identity = { systemIdentifier: "7715540068489594160", timeline: 1, sessionUser: "authenticator", role: "wigo_pilot_reader" };

type Reply = { status?: number; raw: string };
const answers = (audit: Reply, consume: Reply = { raw: JSON.stringify({ status: "consumed", token: permitToken, ...identity }) },
  enter: Reply = { raw: JSON.stringify({ status: "entered" }) }) => ({ consume_read: consume, enter_read: enter, audit_read: audit });

function fakeFetch(replies: Record<string, Reply | ((init: RequestInit) => Promise<Response>)>) {
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    const fn = url.split("/rpc/")[1];
    const reply = replies[fn];
    if (typeof reply === "function") return reply(init);
    if (!reply) throw new Error(`unexpected ${fn}`);
    return new Response(reply.raw, { status: reply.status ?? 200 });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
const hang = (init: RequestInit) => new Promise<Response>((_, reject) =>
  init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(slot + 15_000);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fyhftlxokyjtpndbkfse.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLIC_KEY", "synthetic-public-key");
  vi.stubEnv("WIGO_PILOT_READER_TOKEN", token({ role: "wigo_pilot_reader", exp: hours(6) }));
  vi.stubEnv("WIGO_PILOT_CONTROL_TOKEN", token({ role: "wigo_pilot_control", exp: hours(6) }));
  vi.stubEnv("WIGO_PILOT_DB_SYSTEM_ID", identity.systemIdentifier);
  vi.stubEnv("WIGO_PILOT_DB_TIMELINE", "1");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("WiGO audit read over the Data API", () => {
  it("keeps the source pin, then consumes, enters and audits once with the reader token", async () => {
    const original = readFileSync(new URL("../../../tasks/artifacts/wigo-pilot-executor-rehearsal-2026-11-30/PILOT-READ-CANDIDATE.sql", import.meta.url));
    expect(Buffer.from(pinned, "utf8")).toEqual(original);
    expect(sha(original.toString("utf8"))).toBe(AUDIT_SOURCE_SHA256);
    expect(AUDIT_NATIVE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    const raw = '{"tag":"Montréal 🏒"}';
    const fetch = fakeFetch(answers({ raw }));
    const actual = await readPilotDay(input);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["consume_read", "enter_read", "audit_read"]
      .map((fn) => `https://fyhftlxokyjtpndbkfse.supabase.co/rest/v1/rpc/${fn}`));
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
      const headers = init.headers as Record<string, string>;
      expect(headers).toMatchObject({ apikey: "synthetic-public-key", "content-profile": PILOT_API_SCHEMA,
        "accept-profile": PILOT_API_SCHEMA, authorization: `Bearer ${process.env.WIGO_PILOT_READER_TOKEN}` });
    }
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      { p_dispatch: input.dispatchId, p_system_identifier: identity.systemIdentifier, p_timeline: 1 },
      { p_dispatch: input.dispatchId, p_token: permitToken },
      { p_dispatch: input.dispatchId, p_token: permitToken, p_sample_at: input.scheduledAt, p_new_limit: 2, p_pending: [2026029998] },
    ]);
    // The client never sends SQL text: the database holds the pinned SELECT.
    expect(JSON.stringify(fetch.mock.calls)).not.toContain("sample_at'");
    const { dispatchId, ...bindings } = input;
    expect(dispatchId).toBe(input.dispatchId);
    expect(actual).toMatchObject({ ...bindings, identity, payload: { tag: "Montréal 🏒" }, cost: {
      outcome: "received", selectsAttempted: 1, providerRequests: 0, returnedBytes: Buffer.byteLength(raw), latencyMs: expect.any(Number),
    } });
  });

  it("uses the separate control token for claims", async () => {
    const fetch = fakeFetch({ begin_slot: { raw: '{"status":"claimed"}' } });
    await expect(beginSlot({ dispatchId: input.dispatchId, dayNumber: 1, scheduledAt: input.scheduledAt })).resolves.toEqual({ status: "claimed" });
    const [[url, init]] = fetch.mock.calls;
    expect(url).toBe("https://fyhftlxokyjtpndbkfse.supabase.co/rest/v1/rpc/begin_slot");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${process.env.WIGO_PILOT_CONTROL_TOKEN}`);
    expect(JSON.parse(String(init.body))).toEqual({ p_dispatch: input.dispatchId, p_day: 1, p_slot: input.scheduledAt });
  });

  it.each([
    ["service role token", { WIGO_PILOT_READER_TOKEN: token({ role: "service_role", exp: hours(6) }) }],
    ["the control token as reader", { WIGO_PILOT_READER_TOKEN: token({ role: "wigo_pilot_control", exp: hours(6) }) }],
    ["an expired token", { WIGO_PILOT_READER_TOKEN: token({ role: "wigo_pilot_reader", exp: hours(-1) }) }],
    ["a token with over 12 h left", { WIGO_PILOT_READER_TOKEN: token({ role: "wigo_pilot_reader", exp: hours(13) }) }],
    ["a non-HTTPS URL", { NEXT_PUBLIC_SUPABASE_URL: "http://example.com" }],
    ["no identity pin", { WIGO_PILOT_DB_SYSTEM_ID: "" }],
  ])("keeps %s away from the wire", async (_label, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const fetch = fakeFetch(answers({ raw: "{}" }));
    await expect(readPilotDay(input)).rejects.toMatchObject({ code: "configuration", cost: { selectsAttempted: 0 } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses invalid bindings before any request and stops at the slot edge before the SELECT", async () => {
    const fetch = fakeFetch(answers({ raw: "{}" }));
    for (const bad of [{ pending: [2026029998, 2026029998] }, { dispatchId: "not-a-dispatch" }, { scheduledAt: "2030-01-01T17:00:30.000Z" },
      { newLimit: 3 }]) {
      await expect(readPilotDay({ ...input, ...bad })).rejects.toMatchObject({ code: "binding" });
    }
    expect(fetch).not.toHaveBeenCalled();
    fakeFetch({ ...answers({ raw: "{}" }), enter_read: async () => {
      vi.mocked(Date.now).mockReturnValue(slot + 60_001);
      return new Response('{"status":"entered"}');
    } });
    await expect(readPilotDay(input)).rejects.toMatchObject({ code: "outside_slot", executionUncertain: false, cost: { selectsAttempted: 0 } });
  });

  it.each(["already_consumed", "no_started_claim", "database_identity_changed", "outside_slot", "inactive"])(
    "issues no SELECT when consume_read refuses the permit (%s)", async (status) => {
      const fetch = fakeFetch(answers({ raw: "{}" }, { raw: JSON.stringify({ status }) }));
      await expect(readPilotDay(input)).rejects.toMatchObject({ code: "permit", executionUncertain: false, cost: { selectsAttempted: 0 } });
      expect(fetch).toHaveBeenCalledTimes(1);
    });

  it("issues no SELECT when enter_read refuses the entered mark", async () => {
    const fetch = fakeFetch(answers({ raw: "{}" }, undefined, { raw: '{"status":"not_redeemable"}' }));
    await expect(readPilotDay(input)).rejects.toMatchObject({ code: "permit", cost: { selectsAttempted: 0 } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["attempt_already_started", "checkpoint_since_enter", "no_log_ahead_headroom", "not_entered"])(
    "counts the attempt when audit_read refuses after the entered mark (%s)", async (status) => {
      fakeFetch(answers({ raw: JSON.stringify({ status }) }));
      await expect(readPilotDay(input)).rejects.toMatchObject({ code: "audit_refused", executionUncertain: false,
        cost: { selectsAttempted: 1 } });
    });

  it.each(["null", '"null"', "{", "[]"])("rejects malformed payload %s", async (raw) => {
    fakeFetch(answers({ raw }));
    await expect(readPilotDay(input)).rejects.toMatchObject({ code: "response_invalid", executionUncertain: false });
  });

  it("rejects an oversized UTF-8 result and an unknown SQL stop", async () => {
    const wide = `{"tag":"${"🏒".repeat(262_144)}"}`;
    expect(wide.length).toBeLessThan(1_048_576);
    fakeFetch(answers({ raw: wide }));
    await expect(readPilotDay(input)).rejects.toMatchObject({ code: "response_size", cost: { returnedBytes: Buffer.byteLength(wide) } });
    fakeFetch(answers({ raw: '{"stop":"fixture-private-server-error"}' }));
    const unknown = await readPilotDay(input).catch((failure: unknown) => failure) as AuditReadError;
    expect(unknown).toMatchObject({ code: "server_stop", message: "Pilot audit read stopped (server_stop)" });
    expect(unknown.serverStop).toBeUndefined();
  });

  it("retains only the diagnostics supplied by each pinned SQL refusal", async () => {
    const projected = { games: 6, pins: 12, source_lines: 32, stored_rows: 721 };
    const clocks = { statementStartedAt: "2030-01-01T17:01:00.000001+00:00", observedAt: "2030-01-01T17:01:00.000005+00:00" };
    const overflow = { reason: "1 MiB result cap exceeded", projectedBytes: 1_055_555 };
    const projection = { reason: "projection cap exceeded", ...projected, observedAt: clocks.observedAt };
    const integrity = { ...projection, reason: "exact-key or retained receipt integrity conflict" };
    const session = { reason: "session, primary, bindings or server timeout guard failed", observedAt: clocks.observedAt };
    const offSlot = { reason: "statement started outside the scheduled slot", ...clocks };
    for (const expected of [overflow, projection, integrity, session, offSlot]) {
      const raw = JSON.stringify({ stop: expected.reason, projectedBytes: overflow.projectedBytes, ...projected, ...clocks,
        unexpected: "fixture-private-server-detail" });
      fakeFetch(answers({ raw }));
      const error = await readPilotDay(input).catch((failure: unknown) => failure) as AuditReadError;
      expect(error).toMatchObject({ code: "server_stop", executionUncertain: false,
        cost: { outcome: "server_stop", selectsAttempted: 1, returnedBytes: Buffer.byteLength(raw) } });
      expect(error.serverStop).toEqual(expected);
      expect(JSON.stringify(error)).not.toContain("fixture-private-server-detail");
    }
  });

  it("sanitizes transport errors and accounts for an uncertain execution without a retry", async () => {
    const fetch = fakeFetch({ ...answers({ raw: "{}" }), audit_read: async () => { throw new Error("fixture secret database details"); } });
    const error = await readPilotDay(input).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(AuditReadError);
    expect(error).toMatchObject({ code: "query", message: "Pilot audit read stopped (query)", executionUncertain: true,
      cost: { outcome: "query", selectsAttempted: 1, providerRequests: 0, returnedBytes: 0 } });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each(["consume_read", "audit_read"] as const)("aborts a stalled %s call at the sole eight-second deadline", async (stall) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fetch = fakeFetch({ ...answers({ raw: "{}" }), [stall]: hang });
    const failed = expect(readPilotDay(input)).rejects.toMatchObject({ code: "deadline",
      executionUncertain: stall === "audit_read", cost: { selectsAttempted: stall === "audit_read" ? 1 : 0 } });
    await vi.advanceTimersByTimeAsync(8000);
    await failed;
    expect(fetch).toHaveBeenCalledTimes(stall === "audit_read" ? 3 : 1);
  });

  it("checks the pre-minted token's role and expiry window per mode", () => {
    expect(pilotApi("reader")).not.toBeNull();
    vi.stubEnv("WIGO_PILOT_READER_TOKEN", "not.a.jwt!");
    expect(pilotApi("reader")).toBeNull();
    expect(pilotApi("control")).not.toBeNull();
  });
});
