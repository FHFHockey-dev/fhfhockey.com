import { createHmac } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ begin: vi.fn(), finish: vi.fn(), read: vi.fn(),
  Error: class AuditReadError extends Error {
    constructor(public code: string, public executionUncertain: boolean, public cost: unknown) { super("private database detail"); }
  } }));
vi.mock("lib/wigoPilot/control", () => ({ beginSlot: mocks.begin, finishSlot: mocks.finish }));
vi.mock("lib/wigoPilot/auditRead", () => ({ readPilotDay: mocks.read, AuditReadError: mocks.Error }));
import handler from "../../../../pages/api/internal/wigo-accuracy-pilot";

const secret = "synthetic-test-dispatch-key-1234567890";
const dispatch = (dayNumber: number) => ({ dispatchId: "a47d1b80-3c08-4ee8-911c-80300825d6f1", dayNumber,
  scheduledAt: new Date(Date.UTC(2026, 11, dayNumber + 1, 17)).toISOString() });
const signed = (body: ReturnType<typeof dispatch>, key = secret) => createHmac("sha256", key)
  .update(["wigo-pilot-v1", body.dispatchId, String(body.dayNumber), body.scheduledAt].join("\n")).digest("hex");
const publicIds = { jobId: "1", cronRunId: "2", requestId: "3" };
const cost = { outcome: "received", selectsAttempted: 1, returnedBytes: 200, latencyMs: 2, providerRequests: 0 };
const emptyCounts = { games: 0, pins: 0, source_lines: 0, stored_rows: 0 };
const sample = (dayNumber: number) => {
  const { scheduledAt } = dispatch(dayNumber);
  return { dayNumber, scheduledAt, newLimit: dayNumber <= 3 ? 2 : 0, pending: [] as number[], cost,
    payload: { gameIds: [] as number[], rows: [], sources: [], enrollment: [] as Record<string, unknown>[], counts: { ...emptyCounts },
      statementStartedAt: scheduledAt, observedAt: scheduledAt.replace(".000Z", ".002Z"), lineage: ["private-primary", "2026-12-01T00:00:00.000Z"] } };
};
// W-4: the claim carries the ledger manifest (seven daily slots, 2/2/2/0/0/0/0) and its pinned hash.
const manifestSha256 = "e".repeat(64);
const schedule = Array.from({ length: 7 }, (_, i) => dispatch(i + 1).scheduledAt);
const limits = [2, 2, 2, 0, 0, 0, 0];
const claim = (n: number, history = Array.from({ length: Math.min(3, n - 1) }, (_, i) => sample(i + 1))) =>
  ({ status: "claimed", ...dispatch(n), ...publicIds, completedDays: n - 1, history,
     schedule, limits, enrollLimit: limits[n - 1], witness: false, manifestSha256 });
function withFinality(n: number) {
  const read = sample(n);
  read.payload.gameIds = [2026020101];
  read.payload.counts.games = 1;
  read.payload.enrollment = [{ game_id: 2026020101, id: 44, endpoint: "landing", payload_hash: "a".repeat(64),
    state: "OFF", identity_conflict: false, fetched_at: read.scheduledAt, created_at: read.scheduledAt }];
  return read;
}
async function request(day = 1, changes: Record<string, unknown> = {}) {
  const body = dispatch(day);
  const req = { method: "POST", query: {}, body, headers: { "x-wigo-pilot-signature": signed(body) }, ...changes };
  let code = 0;
  let json: Record<string, unknown> = {};
  const res = { setHeader: vi.fn(), status(n: number) { code = n; return this; }, json(v: Record<string, unknown>) { json = v; } };
  await handler(req as unknown as NextApiRequest, res as unknown as NextApiResponse);
  return { code, json };
}
const clock = (day: number, deltaMs = 0) => vi.spyOn(Date, "now").mockReturnValue(Date.parse(dispatch(day).scheduledAt) + deltaMs);

describe("WiGO signed seven-slot API", () => {
  beforeEach(() => {
    vi.stubEnv("WIGO_PILOT_ENABLED", "true"); vi.stubEnv("WIGO_PILOT_DISPATCH_SECRET", secret);
    vi.stubEnv("WIGO_PILOT_MANIFEST_SHA256", manifestSha256);
    mocks.begin.mockReset().mockResolvedValue(claim(1)); mocks.finish.mockReset().mockResolvedValue({ status: "finished" });
    mocks.read.mockReset().mockResolvedValue(sample(1)); clock(1);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it("returns only correlated counts and cost after one approved read and a confirmed durable receipt", async () => {
    clock(1, 60_000);
    const result = await request();
    expect(result).toEqual({ code: 200, json: { ...dispatch(1), ...publicIds, status: "ok", counts: emptyCounts, cost } });
    for (const mock of [mocks.begin, mocks.read, mocks.finish]) expect(mock).toHaveBeenCalledTimes(1);
    expect(mocks.begin).toHaveBeenCalledWith(dispatch(1));
    expect(mocks.read).toHaveBeenCalledWith({ dispatchId: dispatch(1).dispatchId, dayNumber: 1, scheduledAt: dispatch(1).scheduledAt, pending: [], newLimit: 2 });
    expect(mocks.finish).toHaveBeenCalledWith(dispatch(1), { status: "ok", read: sample(1), cost, deployment: { id: null, commit: null } });
  });
  it("refuses disabled, malformed, incorrect-signature, non-POST and mutable requests before any claim", async () => {
    vi.stubEnv("WIGO_PILOT_ENABLED", undefined);
    expect((await request()).json.status).toBe("disabled");
    vi.stubEnv("WIGO_PILOT_ENABLED", "true"); vi.stubEnv("WIGO_PILOT_DISPATCH_SECRET", undefined);
    expect((await request()).code).toBe(503);
    vi.stubEnv("WIGO_PILOT_DISPATCH_SECRET", secret);
    for (const changes of [{ method: "GET" }, { query: { retry: "true" } }, { body: { ...dispatch(1), pending: [] } },
      { body: { ...dispatch(1), dayNumber: "1" } }, { body: { ...dispatch(1), scheduledAt: dispatch(2).scheduledAt } },
      { headers: { authorization: `Bearer ${secret}` } }, { headers: { "x-wigo-pilot-signature": signed(dispatch(2)) } },
      { headers: { "x-wigo-pilot-signature": signed(dispatch(1)).toUpperCase() } },
      { headers: { "x-wigo-pilot-signature": [signed(dispatch(1))] } }]) {
      expect((await request(1, changes)).code).toBeGreaterThanOrEqual(400);
    }
    expect((await request(0)).code).toBe(400);
    expect((await request(8)).code).toBe(400);
    expect(mocks.begin).not.toHaveBeenCalled(); expect(mocks.read).not.toHaveBeenCalled();
  });
  it("rejects early, late and next-day replays even with a correct signature", async () => {
    clock(1, -1); expect((await request()).json.status).toBe("outside_slot");
    expect(mocks.begin).not.toHaveBeenCalled();
    for (const elapsed of [60_001, 86_400_000]) {
      mocks.begin.mockResolvedValueOnce({ status: "outside_slot", ...publicIds });
      clock(7, elapsed); expect((await request(7)).json).toEqual({ ...dispatch(7), ...publicIds, status: "outside_slot" });
    }
    mocks.begin.mockResolvedValueOnce(claim(7));
    expect((await request(7)).json).toMatchObject({ status: "failed", reason: "delivery_outside_slot", cost: { outcome: "failed", selectsAttempted: 0 } });
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("refuses a duplicate and ambiguous control failures without auditing or finalizing", async () => {
    mocks.begin.mockResolvedValueOnce({ status: "duplicate", ...publicIds, other: "private" });
    expect((await request()).json).toEqual({ status: "duplicate", ...dispatch(1), ...publicIds });
    mocks.begin.mockRejectedValueOnce(new Error("private credential"));
    expect((await request()).json.status).toBe("claim_unconfirmed");
    expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.finish).not.toHaveBeenCalled();
  });
  it("records zero audit cost if the claim aged out before the SELECT", async () => {
    mocks.begin.mockImplementationOnce(async () => { clock(1, 60_001); return claim(1); });
    expect((await request()).json.reason).toBe("slot_expired_after_claim");
    expect(mocks.finish).toHaveBeenCalledWith(dispatch(1), expect.objectContaining({ status: "failed", cost: expect.objectContaining({ selectsAttempted: 0 }) }));
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("refuses incomplete, mismatched and corrupt prior custody before issuing a read", async () => {
    clock(2);
    const entry = sample(1);
    for (const receipt of [{ ...claim(2), dispatchId: dispatch(2).dispatchId.replace("a4", "b4") },
      { ...claim(2), requestId: "" }, { ...claim(2), completedDays: 0 }, claim(2, []),
      claim(2, [{ ...entry, newLimit: 0 }]), claim(2, [{ ...entry, pending: [2026020101] }])]) {
      mocks.begin.mockResolvedValueOnce(receipt);
      expect((await request(2)).json.status).toBe("failed");
    }
    clock(5); mocks.begin.mockResolvedValueOnce(claim(5, [sample(1), sample(2), withFinality(3)]));
    expect((await request(5)).json.reason).toBe("missing_prior_read");
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("derives pending games from custody, closes enrollment after day 3 and skips legitimately empty tail slots", async () => {
    clock(4); mocks.begin.mockResolvedValueOnce(claim(4, [sample(1), sample(2), withFinality(3)]));
    const fourth = sample(4); fourth.pending = [2026020101]; fourth.payload.gameIds = [2026020101]; fourth.payload.counts.games = 1;
    mocks.read.mockResolvedValueOnce(fourth);
    expect((await request(4)).json.status).toBe("ok");
    expect(mocks.read).toHaveBeenCalledWith({ dispatchId: dispatch(4).dispatchId, dayNumber: 4, scheduledAt: dispatch(4).scheduledAt, pending: [2026020101], newLimit: 0 });
    clock(7); mocks.begin.mockResolvedValueOnce(claim(7));
    expect((await request(7)).json).toMatchObject({ status: "skipped", dayNumber: 7, reason: "cohort_closed", cost: { selectsAttempted: 0 } });
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });
  it("records refusal, over-cap and out-of-slot database receipts; does not retry or return raw evidence", async () => {
    const read = sample(1);
    const failures = [{ ...read, cost: { ...cost, outcome: "deadline" } }, { ...read, cost: { ...cost, returnedBytes: 1_048_577 } }, { ...read, cost: { ...cost, latencyMs: 8001 } },
      { ...read, payload: { ...read.payload, stop: "sensitive refusal details" } }, { ...read, dayNumber: 2 },
      { ...read, payload: { ...read.payload, statementStartedAt: "2026-12-02T17:01:00.001Z", observedAt: "2026-12-02T17:01:00.002Z" } }];
    for (const value of failures) {
      mocks.read.mockResolvedValueOnce(value);
      const { json } = await request();
      expect(json).toMatchObject({ status: "failed", reason: "invalid_audit_receipt" });
      expect(json).not.toHaveProperty("payload"); expect(json).not.toHaveProperty("read");
    }
    mocks.read.mockRejectedValueOnce(new mocks.Error("deadline", true, cost));
    expect((await request()).json).toMatchObject({ status: "failed", reason: "audit_deadline_execution_uncertain", cost: { ...cost, outcome: "failed" } });
    expect(mocks.read).toHaveBeenCalledTimes(failures.length + 1);
    expect(mocks.finish).toHaveBeenCalledTimes(failures.length + 1);
  });
  it("reports ambiguous final custody without retrying a read or a finish", async () => {
    mocks.finish.mockRejectedValueOnce(new Error("private details"));
    expect((await request()).json).toEqual({ ...dispatch(1), ...publicIds, status: "finish_unconfirmed", applicationStatus: "ok", cost, counts: emptyCounts });
    expect(mocks.read).toHaveBeenCalledTimes(1); expect(mocks.finish).toHaveBeenCalledTimes(1);
  });

  // W-4 deltas c-e.
  it("refuses a claim whose ledger manifest is not the approved, pinned one, before any read", async () => {
    for (const change of [{ manifestSha256: "f".repeat(64) }, { limits: [2, 2, 2, 0, 0, 0] }, { enrollLimit: 1 },
      { schedule: [...schedule.slice(1), schedule[0]] }, { witness: "yes" }]) {
      mocks.begin.mockResolvedValueOnce({ ...claim(1), ...change });
      clock(1, 1000);
      const result = await request();
      expect(result.json).toMatchObject({ status: "failed", reason: "manifest_mismatch" });
    }
    vi.stubEnv("WIGO_PILOT_MANIFEST_SHA256", "");
    clock(1, 1000);
    expect((await request()).json).toMatchObject({ status: "failed", reason: "manifest_mismatch" });
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("runs a zero-data witness read on a qualification slot at any whole minute and records identity and deployment", async () => {
    const slot = "2026-12-09T17:30:00.000Z";
    const body = { dispatchId: "a47d1b80-3c08-4ee8-911c-80300825d6f1", dayNumber: 1, scheduledAt: slot };
    mocks.begin.mockResolvedValueOnce({ status: "claimed", ...body, ...publicIds, completedDays: 0, history: [],
      schedule: [slot], limits: [0], enrollLimit: 0, witness: true, manifestSha256 });
    const identity = { systemIdentifier: "7715540068489594160", timeline: 1, sessionUser: "authenticator", role: "wigo_pilot_reader" };
    const read = { ...sample(1), scheduledAt: slot, newLimit: 0, payload: { ...sample(1).payload, statementStartedAt: slot,
      observedAt: slot.replace(".000Z", ".002Z") } };
    mocks.read.mockResolvedValueOnce({ ...read, identity });
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_synthetic123");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "a".repeat(40));
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(slot) + 2000);
    const req = { method: "POST", query: {}, body, headers: { "x-wigo-pilot-signature": signed(body) } };
    let code = 0; let json: Record<string, unknown> = {};
    const res = { setHeader: vi.fn(), status(n: number) { code = n; return this; }, json(v: Record<string, unknown>) { json = v; } };
    await handler(req as unknown as NextApiRequest, res as unknown as NextApiResponse);
    expect(code).toBe(200);
    expect(json).toMatchObject({ status: "ok" });
    expect(mocks.read).toHaveBeenCalledWith({ ...body, pending: [], newLimit: 0 });
    expect(mocks.finish).toHaveBeenCalledWith(body, expect.objectContaining({ status: "ok", identity,
      deployment: { id: "dpl_synthetic123", commit: "a".repeat(40) } }));
    expect(mocks.finish.mock.calls[0][1].read).not.toHaveProperty("identity");
  });

  it("still skips an empty non-witness slot without a read", async () => {
    mocks.begin.mockResolvedValueOnce({ ...claim(5), history: [1, 2, 3].map((d) => sample(d)) });
    clock(5, 1000);
    expect((await request(5)).json).toMatchObject({ status: "skipped" });
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
