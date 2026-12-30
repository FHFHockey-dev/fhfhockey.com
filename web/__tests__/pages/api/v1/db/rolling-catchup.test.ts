// @vitest-environment node
import * as worker from "lib/rollingCatchup/tick";
import { hasLocalPostgres, startCluster } from "lib/rollingCatchup/__fixtures__/localDatabase";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { insert, rpc, main } = vi.hoisted(() => ({ insert: vi.fn(), rpc: vi.fn(), main: vi.fn() }));
vi.mock("lib/supabase/server", () => ({ default: { from: (table: string) => ({ insert: (row: unknown) => insert(table, row) }), rpc } }));
vi.mock("lib/supabase/Upserts/fetchRollingPlayerAverages", () => ({ main }));
import handler from "pages/api/v1/db/rolling-catchup";
import { seasonForDate, slotCheck } from "lib/rollingCatchup/contract";

const counts = (over: Record<string, unknown> = {}) => ({ mode: "write", unresolved: 0, runnable: 0, unconsumed_changes: 0,
  runnable_exhausted: true, caught_up: true, progressed_today: false, held_yesterday: false, killed_ticks: 0, coverage: { status: "complete", reasons: [] }, ...over,
  by_state: { pending: 0, claimed: 0, deferred_k1: 0, needs_approval: 0, absorbed_without_approval: 0, failed: 0,
    shadow_done: 0, parked_reads: 0, ...(over.by_state as Record<string, number>) } });
let status = counts();
let held: string | null = null;
let begun: Record<string, unknown> = {};
const call = async (over: Record<string, unknown> = {}) => {
  const res = { statusCode: 200, headersSent: false, sent: null as any, setHeader() { return res; }, status(code: number) { res.statusCode = code; return res; },
    json(value: unknown) { res.sent = value; return res; }, send(value: unknown) { res.sent = value; return res; } };
  const req = { method: "POST", url: "/api/v1/db/rolling-catchup?mode=write", query: { mode: "write" }, headers: { authorization: "Bearer cron-secret" }, ...over };
  await handler(req as any, res as any);
  return { code: res.statusCode, body: res.sent, audit: insert.mock.calls.at(-1)?.[1] };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T14:15:02Z") });
  vi.stubEnv("CRON_SECRET", "cron-secret");
  insert.mockReset().mockResolvedValue({ error: null });
  main.mockReset();
  status = counts(); held = null; begun = {};
  rpc.mockReset().mockImplementation(async (name: string, args: any) => ({ error: null, data: ({
    rolling_catchup_begin_tick: { started: true, reason: null, day: "2026-12-28", highWater: "7", killedFound: 0, counts: status, ...begun },
    rolling_catchup_consume_changes: { consumed: 0, net_zero: 0, enqueued: 0, absorbed: 0, more: false },
    rolling_catchup_claim: { held, cutoff: "2026-12-27", taken: 0, units: [] },
    rolling_catchup_check_outputs: { otherWriter: 0, unverified: 0 }, rolling_catchup_sweep: { phase: "idle" }, rolling_catchup_prune: 0, rolling_catchup_status: status, rolling_catchup_finish_tick: { ...status, recorded: { outcome: args.p_outcome, stopReason: args.p_stop_reason } },
  } as Record<string, unknown>)[name] }));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("POST /api/v1/db/rolling-catchup", () => {
  it("refuses other methods, callers, parameters and hours without touching the database", async () => {
    expect((await call({ method: "GET" })).code).toBe(405);
    expect((await call({ headers: {} })).code).toBe(401);
    expect((await call({ headers: { authorization: "Bearer nope" } })).code).toBe(401);
    for (const query of [{}, { mode: "yes" }, { mode: "write", season: "20252026" }]) expect((await call({ query })).code).toBe(400);
    for (const time of ["2026-12-28T10:05:00Z", "2026-12-28T13:46:00Z", "2026-12-28T14:14:59Z", "2026-12-28T17:05:00Z", "2026-12-28T17:20:00Z"]) {
      vi.setSystemTime(new Date(time));
      expect((await call()).code, time).toBe(409);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(main).not.toHaveBeenCalled();
  });

  it("audits a caught-up day as success, under its own job name", async () => {
    const { code, body, audit } = await call();
    expect(code).toBe(200);
    expect(body).toMatchObject({ caughtUp: true, stopReason: "caught_up", inputHighWater: "7" });
    expect(audit).toMatchObject({ job_name: "rolling-catchup", status: "success" });
  });

  it("audits remaining work as continued, never as success", async () => {
    status = counts({ unresolved: 3, caught_up: false, by_state: { deferred_k1: 3 } });
    const { code, audit } = await call();
    expect(code).toBe(207);
    expect(audit.status).toBe("continued");
    expect(JSON.parse(audit.details.response)).toMatchObject({ playersRemaining: 3, stopReason: "deferred_k1" });
  });

  it("audits a held or refused tick as skipped, with its reason", async () => {
    status = counts({ unresolved: 2, caught_up: false });
    held = "gate:daily_chain_open";
    expect((await call()).audit).toMatchObject({ status: "skipped", details: { responseOutcome: { reason: "gate:daily_chain_open" } } });
    begun = { started: false, reason: "mode_off" };
    expect((await call()).audit).toMatchObject({ status: "skipped", details: { responseOutcome: { reason: "mode_off" } } });
  });

  it("alarms at the day's last start when a gate held everything, and not before it", async () => {
    status = counts({ unresolved: 2, caught_up: false });
    held = "gate:forge";
    vi.setSystemTime(new Date("2026-12-28T16:45:00Z"));
    expect((await call()).audit.status).toBe("skipped");
    vi.setSystemTime(new Date("2026-12-28T17:00:01Z"));
    const { audit } = await call();
    expect(audit.status).toBe("failure");
    expect(JSON.parse(audit.details.response)).toMatchObject({ stopReason: "held_all_day:gate:forge", error: "held_all_day:gate:forge" });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("whole day"), expect.anything());
  });

  it("audits incomplete capture coverage as a failure and logs an alert, even with nothing left to do", async () => {
    status = counts({ caught_up: false, coverage: { status: "unknown", reasons: ["unrecorded_failures:1"] } });
    const { code, audit } = await call();
    expect(code).toBe(200);
    expect(audit.status).toBe("failure");
    expect(JSON.parse(audit.details.response)).toMatchObject({ coverage: "unknown", coverageReasons: "unrecorded_failures:1", caughtUp: false });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("coverage is not complete"), expect.stringContaining("unrecorded_failures:1"));
  });

  it("raises an alarm for failed players and for a killed tick, with the way out in the reason", async () => {
    status = counts({ unresolved: 1, caught_up: false, by_state: { failed: 1 } });
    expect(JSON.parse((await call()).audit.details.response)).toMatchObject({ status: "failure", stopReason: "failed_units:1" });
    status = counts();
    begun = { killedFound: 1 };
    const { audit } = await call();
    expect(audit.status).toBe("failure");
    expect(JSON.parse(audit.details.response)).toMatchObject({ stopReason: "previous_tick_killed:1", caughtUp: true });
  });

  it("audits an error as a failure", async () => {
    rpc.mockImplementation(async (name: string, args: any) => name === "rolling_catchup_claim" ? { data: null, error: { message: "down", code: "XX000" } }
      : { error: null, data: ({ rolling_catchup_begin_tick: { started: true, reason: null, highWater: "0", killedFound: 0, counts: status }, rolling_catchup_consume_changes: { consumed: 0, enqueued: 0, absorbed: 0, net_zero: 0, more: false }, rolling_catchup_finish_tick: { ...status, recorded: { outcome: args.p_outcome, stopReason: args.p_stop_reason } } } as Record<string, unknown>)[name] ?? status });
    const { code, audit } = await call();
    expect(code).toBe(500);
    expect(audit).toMatchObject({ status: "failure" });
  });

  it("keeps every telemetry field, non-null and untruncated, in the audit row", async () => {
    const { audit } = await call();
    const stored = JSON.parse(audit.details.response);
    expect(audit.details.responseTruncated).toBe(false);
    expect(stored).toMatchObject({ non200Reads: 0, parkedNon200Reads: 0 });
    for (const field of ["playersProcessed", "playersRemaining", "playersAbandoned", "resumePosition", "gitSha", "closureSha256", "inputHighWater", "stopReason", "rowsWritten", "rowsNoop", "rowsDeleted"]) {
      expect(stored[field], field).toEqual(expect.anything());
    }
  });
});

it("maps dates to seasons and the slot to its hard stop", () => {
  expect([seasonForDate("2026-08-31"), seasonForDate("2026-09-01"), seasonForDate("2027-01-02")]).toEqual([20252026, 20262027, 20262027]);
  expect(new Date(slotCheck(Date.parse("2026-12-28T16:00:00Z")).hardStopAt).toISOString()).toBe("2026-12-28T17:15:00.000Z");
});

it.skipIf(!hasLocalPostgres)("persists zero actual writes and the separate shadow count", async () => {
  const cluster = await startCluster();
  try {
    const db = await cluster.database({ catchup: false });
    const normal = (await call()).body;
    vi.spyOn(worker, "runCatchupTick").mockResolvedValueOnce({ outcome: "continued", error: null,
      telemetry: { ...normal, mode: "shadow", rowsWritten: 7, rowsWouldWrite: 7, stopReason: "budget" } });
    insert.mockImplementationOnce(async (_table, row) => {
      await db.owner.query("insert into public.cron_job_audit(job_name,status,rows_affected,details) values($1,$2,$3,$4)",
        [row.job_name, row.status, row.rows_affected, row.details]);
      return { error: null };
    });
    const shadow = await call({ query: { mode: "shadow" } });
    expect(shadow.body).toMatchObject({ rowsUpserted: 0, rowsWritten: 0, rowsWouldWrite: 7 });
    const { rows } = await db.owner.query("select * from public.cron_job_audit where job_name='rolling-catchup'");
    expect(rows).toHaveLength(1);
    expect(rows[0].rows_affected).toBe(0);
    expect(JSON.parse(rows[0].details.response)).toMatchObject({ rowsWritten: 0, rowsWouldWrite: 7 });
  } finally { await cluster.stop(); }
}, 60000);
