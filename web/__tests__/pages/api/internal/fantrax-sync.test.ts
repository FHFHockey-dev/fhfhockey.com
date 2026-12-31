import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runFantraxScheduledSync = vi.hoisted(() => vi.fn());
const auditInsert = vi.hoisted(() => vi.fn());

vi.mock("lib/integrations/fantrax/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("lib/integrations/fantrax/server")>(),
  runFantraxScheduledSync,
}));
vi.mock("lib/supabase/server", () => ({ default: { from: vi.fn((table: string) => {
  if (table !== "cron_job_audit") throw new Error(`Unexpected synthetic table: ${table}`);
  return { insert: auditInsert };
}) } }));

import handler from "../../../../pages/api/internal/fantrax-sync";
import { FantraxIntegrationError } from "lib/integrations/fantrax/server";

function response() {
  return {
    statusCode: 200,
    body: null as any,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    json(body: any) {
      this.body = body;
      return this;
    },
  } as any;
}

describe("internal Fantrax sync dispatcher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", "cron-secret");
    vi.stubEnv("FANTRAX_SCHEDULED_SYNC_PAUSED", undefined);
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden in provider cron audit test"); }));
    auditInsert.mockResolvedValue({ error: null });
    runFantraxScheduledSync.mockResolvedValue({
      processed: 2,
      changed: 1,
      failed: 0,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("requires the Vercel Cron bearer secret", async () => {
    const unauthorized = response();
    await handler({ method: "GET", headers: {} } as any, unauthorized);
    expect(unauthorized.statusCode).toBe(401);
    expect(runFantraxScheduledSync).not.toHaveBeenCalled();
    expect(auditInsert).not.toHaveBeenCalled();

    const authorized = response();
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer cron-secret" },
      } as any,
      authorized,
    );
    expect(authorized.statusCode).toBe(200);
    expect(authorized.body).toEqual({ processed: 2, changed: 1, failed: 0, success: true });
    expect(runFantraxScheduledSync).toHaveBeenCalledOnce();
    expect(auditInsert).toHaveBeenCalledTimes(1);
    expect(auditInsert).toHaveBeenCalledWith(expect.objectContaining({ status: "success", rows_affected: null }));
  });

  it("records an authenticated intentional access pause without dispatch, provider requests, or a success audit", async () => {
    vi.stubEnv("FANTRAX_SCHEDULED_SYNC_PAUSED", "true");
    const unauthorized = response();
    await handler({ method: "GET", headers: {} } as any, unauthorized);
    expect(unauthorized.statusCode).toBe(401);
    expect(auditInsert).not.toHaveBeenCalled();
    const res = response();
    await handler({ method: "GET", url: "/api/internal/fantrax-sync", headers: { authorization: "Bearer cron-secret" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ processed: 0, changed: 0, failed: 0, success: true, skipped: true,
      disabled: true, reason: "regular_league_access_unavailable" });
    expect(runFantraxScheduledSync).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(auditInsert).toHaveBeenCalledOnce();
    const audit = auditInsert.mock.calls[0]![0];
    expect(audit).toMatchObject({ status: "skipped", rows_affected: null,
      details: { statusCode: 200, responseOutcome: { success: true, skipped: true, reason: "regular_league_access_unavailable" } } });
    expect(JSON.parse(audit.details.response)).toEqual(res.body);
  });

  it.each(["", "false", "0", "unknown"])("leaves ordinary dispatch unchanged with pause setting %s", async (value) => {
    vi.stubEnv("FANTRAX_SCHEDULED_SYNC_PAUSED", value);
    const res = response();
    await handler({ method: "GET", headers: { authorization: "Bearer cron-secret" } } as any, res);
    expect(res.body).toEqual({ processed: 2, changed: 1, failed: 0, success: true });
    expect(runFantraxScheduledSync).toHaveBeenCalledExactlyOnceWith({});
    expect(auditInsert).toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
  });

  it("fails closed when CRON_SECRET is not configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = response();
    await handler({ method: "GET", headers: {} } as any, res);
    expect(res.statusCode).toBe(503);
    expect(runFantraxScheduledSync).not.toHaveBeenCalled();
    expect(auditInsert).not.toHaveBeenCalled();
    const method = response();
    await handler({ method: "POST", headers: {} } as any, method);
    expect(method.statusCode).toBe(405);
    expect(method.headers.Allow).toBe("GET");
    expect(runFantraxScheduledSync).not.toHaveBeenCalled();
    expect(auditInsert).not.toHaveBeenCalled();
  });

  it.each(["Bearer", "Bearer wrong-secret", "Basic cron-secret", "Bearer cron-secret "])("rejects %s before auditing or dispatch", async (authorization) => {
    const res = response();
    await handler({ method: "GET", headers: { authorization } } as any, res);
    expect(res.statusCode).toBe(401);
    expect(runFantraxScheduledSync).not.toHaveBeenCalled();
    expect(auditInsert).not.toHaveBeenCalled();
  });

  const schemaFailure = "league:FANTRAX_SCHEMA_MISMATCH getLeagueInfo rosterInfo.positionConstraints (invalid_union)";
  it.each([
    { name: "disabled", result: { processed: 0, changed: 0, failed: 0, disabled: true }, status: "success", extra: {}, outcome: {} },
    { name: "empty", result: { processed: 0, changed: 0, failed: 0 }, status: "success", extra: {}, outcome: {} },
    { name: "aggregate failure", result: { processed: 2, changed: 1, failed: 1 }, status: "failure",
      extra: { error: "1 Fantrax sync(s) failed; first unknown" }, outcome: { error: "1 Fantrax sync(s) failed; first unknown" } },
    { name: "schema failure", result: { processed: 0, changed: 0, failed: 6, firstFailure: schemaFailure }, status: "failure",
      extra: { error: `6 Fantrax sync(s) failed; first ${schemaFailure}` }, outcome: { error: `6 Fantrax sync(s) failed; first ${schemaFailure}` } },
    { name: "all-cooldown", result: { processed: 0, changed: 0, failed: 0, cooldown: 6, skipped: true, reason: "cooldown" }, status: "skipped",
      extra: {}, outcome: { skipped: true, reason: "cooldown" } },
  ])("records one honest audit for an admitted $name result", async ({ result, status, extra, outcome }) => {
    const success = status !== "failure";
    runFantraxScheduledSync.mockResolvedValue(result);
    const res = response();
    await handler({ method: "GET", url: "/api/internal/fantrax-sync", headers: { authorization: "Bearer cron-secret" } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ...result, success, ...extra });
    expect(runFantraxScheduledSync).toHaveBeenCalledExactlyOnceWith({});
    expect(auditInsert).toHaveBeenCalledTimes(1);
    expect(auditInsert).toHaveBeenCalledWith(expect.objectContaining({
      job_name: "/api/internal/fantrax-sync", status, rows_affected: null,
      details: expect.objectContaining({ statusCode: 200, rowsUpserted: null, failedRows: null, responseOutcome: { success, ...outcome } }),
    }));
    const { firstFailure: _omitted, ...previewed } = result as Record<string, unknown>;
    expect(JSON.parse(auditInsert.mock.calls[0][0].details.response)).toEqual({ ...previewed, success, ...extra });
    expect(JSON.stringify(auditInsert.mock.calls[0][0])).not.toContain("cron-secret");
  });

  it("keeps a thrown provider failure fixed and audits it once", async () => {
    runFantraxScheduledSync.mockRejectedValue(new Error("private provider credential detail"));
    const res = response();
    await handler({ method: "GET", headers: { authorization: "Bearer cron-secret" } } as any, res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: "Fantrax sync failed: run:FANTRAX_INTERNAL_ERROR" });
    expect(auditInsert).toHaveBeenCalledTimes(1);
    expect(auditInsert).toHaveBeenCalledWith(expect.objectContaining({ status: "failure", rows_affected: null,
      details: expect.objectContaining({ statusCode: 500, rowsUpserted: null, failedRows: null }),
    }));
    expect(JSON.stringify(auditInsert.mock.calls[0][0])).not.toContain("private provider credential detail");
  });

  it("returns and audits a thrown Fantrax error's fixed code, not its message", async () => {
    runFantraxScheduledSync.mockRejectedValue(new FantraxIntegrationError("private upstream detail", 409, "FANTRAX_RECONNECT_REQUIRED"));
    const res = response();
    await handler({ method: "GET", headers: { authorization: "Bearer cron-secret" } } as any, res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: "Fantrax sync failed: run:FANTRAX_RECONNECT_REQUIRED" });
    expect(JSON.parse(auditInsert.mock.calls[0][0].details.response)).toEqual({ error: "Fantrax sync failed: run:FANTRAX_RECONNECT_REQUIRED" });
    expect(JSON.stringify(auditInsert.mock.calls[0][0])).not.toContain("private upstream detail");
  });
});
