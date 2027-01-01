// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  range: vi.fn(),
  upsert: vi.fn(),
  auditInsert: vi.fn(),
  fetchSeason: vi.fn(),
  fetchNst: vi.fn(),
  keyCheck: vi.fn(),
  afterKeyCheck: vi.fn(),
  seasonFrom: vi.fn(),
  lifecycleFetch: vi.fn(),
  authClient: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: mocks.from,
  }),
}));
vi.mock("lib/supabase/server", () => ({
  default: { from: (table: string) => table === "cron_job_audit" ? { insert: mocks.auditInsert } : mocks.seasonFrom(table) },
}));
vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("lib/supabase", () => ({ createClientWithToken: mocks.authClient }));
vi.mock("utils/fetchCurrentSeason", () => ({ fetchCurrentSeason: mocks.fetchSeason }));
vi.mock("lib/nst/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lib/nst/client")>();
  return {
    ...actual,
    getNstKey: () => {
      mocks.keyCheck();
      try { return actual.getNstKey(); }
      finally { mocks.afterKeyCheck(); }
    },
    fetchNstTextByUrl: mocks.fetchNst,
    isNstAuthError: () => false,
    isNstRateLimitError: () => false,
  };
});
vi.mock("lib/cron/nstBurstPlans", () => ({
  resolveNstCurrentSeasonRequestPlan: (options: any) => ({ ...options, requestIntervalMs: 0 }),
}));
vi.mock("lib/player-forecasts/sourceSnapshot", () => ({
  capturePlayerForecastSourceObservation: vi.fn(),
}));

import handler from "pages/api/v1/db/update-nst-current-season";
import { resetNhlSeasonWindowCache } from "lib/cron/nhlOffSeason";

const html = `<table><thead><tr><th>Player</th><th>Team</th><th>Position</th><th>GP</th></tr></thead>
  <tbody><tr><td>Test Skater</td><td>TOR</td><td>C</td><td>3</td></tr></tbody></table>`;

async function invoke(method = "GET", authorization: string | null = "Bearer synthetic-cron-secret") {
  const res = {
    statusCode: 200,
    body: undefined as any,
    status(code: number) { this.statusCode = code; return this; },
    json(body: any) { this.body = body; return this; },
  };
  const pending = handler({ method, headers: authorization ? { authorization } : {}, query: {}, url: "/api/v1/db/update-nst-current-season" } as any, res as any);
  await vi.runAllTimersAsync();
  await pending;
  return res;
}

describe("NST current-season truthful outcomes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.stubEnv("NST_KEY", "invented-nst-key-for-unit-test");
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", undefined);
    vi.stubEnv("CRON_SECRET", "synthetic-cron-secret");
    resetNhlSeasonWindowCache();
    mocks.authClient.mockImplementation(() => { throw new Error("Unexpected user-auth call in cron fixture"); });
    mocks.seasonFrom.mockImplementation(() => ({})); // Unknown season window: existing fail-open-to-job behavior.
    mocks.lifecycleFetch.mockImplementation(async (url: string, init: RequestInit) => {
      const target = new URL(String(url));
      if (target.hostname !== "unit-tests.supabase.invalid") throw new Error("Unexpected synthetic lifecycle destination");
      const name = target.pathname.split("/").at(-1);
      const { p_token } = JSON.parse(String(init.body));
      if (name !== "nst_job_begin_v1" && name !== "nst_job_finish_v1") throw new Error("Unexpected synthetic lifecycle RPC");
      return { ok: true, json: async () => ({ status: name === "nst_job_begin_v1" ? "started" : "finished", token: p_token }) };
    });
    vi.stubGlobal("fetch", mocks.lifecycleFetch);

    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.from.mockImplementation(() => ({ select: () => ({ range: mocks.range }), upsert: mocks.upsert }));
    mocks.range.mockResolvedValue({ data: [{ player_name: "Test Skater", player_id: 123 }], count: 1, error: null });
    mocks.upsert.mockResolvedValue({ count: 1, error: null });
    mocks.auditInsert.mockResolvedValue({ error: null });
    mocks.fetchSeason.mockResolvedValue({ id: 20262027 });
    mocks.fetchNst.mockResolvedValue({ text: html });
  });

  afterEach(() => { resetNhlSeasonWindowCache(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it.each([undefined, "", "   "])("rejects missing/blank NST configuration before reading or importing (%s)", async key => {
    vi.stubEnv("NST_KEY", key);
    const response = await invoke();
    expect(response.statusCode).toBe(500);
    expect(response.body).toMatchObject({ success: false, outcome: "failed", reason: "configuration", failedStage: "configuration", rowsUpserted: 0 });
    expect(mocks.fetchSeason).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.fetchNst).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledTimes(1);
    const audit = mocks.auditInsert.mock.calls[0][0];
    expect(audit).toMatchObject({ status: "failure", rows_affected: 0 });
    expect(JSON.parse(audit.details.response)).toMatchObject({ reason: "configuration" });
    expect(audit.details.responseOutcome).toMatchObject({ reason: "configuration", success: false });
    expect(JSON.stringify({ body: response.body, audit })).not.toContain("invented-nst-key-for-unit-test");
  });

  it("records the same missing-key failure with lifecycle enabled, before admission", async () => {
    vi.stubEnv("NST_KEY", undefined);
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", "true");
    const response = await invoke();
    expect(response.statusCode).toBe(500);
    expect(response.body.reason).toBe("configuration");
    expect(mocks.fetchNst).not.toHaveBeenCalled();
    expect(mocks.fetchSeason).not.toHaveBeenCalled();
    expect(mocks.seasonFrom).not.toHaveBeenCalled();
    expect(mocks.lifecycleFetch).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledTimes(1);
    expect(mocks.auditInsert.mock.calls[0][0]).toMatchObject({ status: "failure" });
  });

  it("keeps the exported auth, lifecycle and audit wrappers in the reviewed direct nesting", () => {
    const source = readFileSync("pages/api/v1/db/update-nst-current-season.ts", "utf8");
    const ast = ts.createSourceFile("route.ts", source, ts.ScriptTarget.Latest, true);
    const exported = ast.statements.find(ts.isExportAssignment)?.expression;
    expect(exported && ts.isCallExpression(exported)).toBe(true);
    if (!exported || !ts.isCallExpression(exported)) throw new Error("Expected auth wrapper");
    expect(exported.expression.getText(ast)).toBe("adminOnly");
    const lifecycle = exported.arguments[0];
    expect(ts.isCallExpression(lifecycle)).toBe(true);
    if (!ts.isCallExpression(lifecycle)) throw new Error("Expected direct lifecycle wrapper");
    expect(lifecycle.expression.getText(ast)).toBe("withNstJobLifecycle");
    const audit = lifecycle.arguments[0];
    expect(ts.isCallExpression(audit)).toBe(true);
    if (!ts.isCallExpression(audit)) throw new Error("Expected direct audit wrapper");
    expect(audit.expression.getText(ast)).toBe("withCronJobAudit");
  });

  it("rejects an unauthorized missing-key request before checking configuration, audit, or leasing", async () => {
    vi.stubEnv("NST_KEY", undefined);
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", "true");
    const response = await invoke("GET", null);
    expect(response.statusCode).toBe(401);
    expect(mocks.keyCheck).not.toHaveBeenCalled();
    expect(mocks.auditInsert).not.toHaveBeenCalled();
    expect(mocks.lifecycleFetch).not.toHaveBeenCalled();
    expect(mocks.seasonFrom).not.toHaveBeenCalled();
    expect(mocks.fetchSeason).not.toHaveBeenCalled();
    expect(mocks.fetchNst).not.toHaveBeenCalled();
  });

  it("holds the same request-local missing decision if the environment changes after the preflight", async () => {
    vi.stubEnv("NST_KEY", undefined);
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", "true");
    mocks.afterKeyCheck.mockImplementationOnce(() => vi.stubEnv("NST_KEY", "invented-nst-key-for-unit-test"));
    const response = await invoke();
    expect(response.statusCode).toBe(500);
    expect(response.body).toMatchObject({ reason: "configuration", failedStage: "configuration", rowsUpserted: 0 });
    expect(mocks.keyCheck).toHaveBeenCalledTimes(1);
    expect(mocks.lifecycleFetch).not.toHaveBeenCalled();
    expect(mocks.seasonFrom).not.toHaveBeenCalled();
    expect(mocks.fetchSeason).not.toHaveBeenCalled();
    expect(mocks.fetchNst).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledTimes(1);
  });

  it("preserves configured lifecycle begin, four writes, one audit and lifecycle finish ordering", async () => {
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", "true");
    const response = await invoke();
    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({ outcome: "writes_confirmed", rowsUpserted: 4 });
    expect(mocks.lifecycleFetch.mock.calls.map(([url]) => new URL(String(url)).pathname.split("/").at(-1))).toEqual(["nst_job_begin_v1", "nst_job_finish_v1"]);
    expect(mocks.keyCheck).toHaveBeenCalledTimes(1);
    const [begin, finish] = mocks.lifecycleFetch.mock.invocationCallOrder;
    expect(begin).toBeLessThan(mocks.seasonFrom.mock.invocationCallOrder[0]);
    expect(begin).toBeLessThan(mocks.fetchNst.mock.invocationCallOrder[0]);
    expect(mocks.fetchNst).toHaveBeenCalledTimes(4);
    expect(mocks.upsert).toHaveBeenCalledTimes(4);
    expect(mocks.auditInsert).toHaveBeenCalledTimes(1);
    expect(mocks.upsert.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.auditInsert.mock.invocationCallOrder[0]);
    expect(mocks.auditInsert.mock.invocationCallOrder[0]).toBeLessThan(finish);
  });

  it("keeps admitted POST method rejection and its audit without checking a missing key or leasing", async () => {
    vi.stubEnv("NST_KEY", undefined);
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", "true");
    const response = await invoke("POST");
    expect(response.statusCode).toBe(405);
    expect(response.body).toMatchObject({ message: "Method Not Allowed" });
    expect(mocks.keyCheck).not.toHaveBeenCalled();
    expect(mocks.lifecycleFetch).not.toHaveBeenCalled();
    expect(mocks.fetchSeason).not.toHaveBeenCalled();
    expect(mocks.fetchNst).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledTimes(1);
  });

  it("preserves the configured off-season skip and existing begin/audit/finish without importing", async () => {
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", "true");
    vi.setSystemTime(new Date("2026-07-01T12:00:00Z"));
    mocks.seasonFrom.mockImplementation((table: string) => table === "seasons"
      ? { select: () => ({ order: () => ({ limit: async () => ({ data: [{ id: 20252026, startDate: "2025-10-01", endDate: "2026-04-15" }], error: null }) }) }) }
      : { select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: { date: "2026-04-15" }, error: null }) }) }) }) }) });
    const response = await invoke();
    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({ skipped: true, reason: "nhl_off_season" });
    expect(mocks.lifecycleFetch.mock.calls.map(([url]) => new URL(String(url)).pathname.split("/").at(-1))).toEqual(["nst_job_begin_v1", "nst_job_finish_v1"]);
    expect(mocks.fetchSeason).not.toHaveBeenCalled();
    expect(mocks.fetchNst).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledTimes(1);
  });

  it("reports an exhausted NST fetch failure as HTTP and audit failure", async () => {
    mocks.fetchNst.mockRejectedValue(new Error("NST fetch failed"));
    const res = await invoke();
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ success: false, outcome: "failed", rowsUpserted: null, failedStage: "nst_seasonal_individual_counts:fetch_parse" });
    expect(mocks.fetchNst).toHaveBeenCalledTimes(3);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledWith(expect.objectContaining({ status: "failure", rows_affected: null }));
  });

  it("reports an upsert error as HTTP and audit failure, retaining prior report progress", async () => {
    mocks.upsert.mockResolvedValueOnce({ count: 1, error: null }).mockResolvedValue({ error: { message: "write rejected" } });
    const res = await invoke();
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ success: false, outcome: "failed", reportsWritten: 1, rowsUpserted: null, failedStage: "nst_seasonal_individual_rates:upsert" });
    expect(mocks.auditInsert).toHaveBeenCalledWith(expect.objectContaining({ status: "failure" }));
  });

  it("preserves the four seasonal writes and reports exact returned counts", async () => {
    const res = await invoke();
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, outcome: "writes_confirmed", reportsWritten: 4, emptyOrUnresolvedReports: 0, rowsUpserted: 4, sourceCoverage: "not_verified" });
    expect(mocks.upsert).toHaveBeenCalledTimes(4);
    expect(mocks.fetchNst.mock.calls.every((call:any[])=>call[1].requestControl.minIntervalMs===0 && call[1].requestControl.plannedRequestCount===4)).toBe(true);
    expect(mocks.from.mock.calls.map(([table]) => table)).toEqual([
      "view_active_player_ids_max_season",
      "nst_seasonal_individual_counts",
      "nst_seasonal_individual_rates",
      "nst_seasonal_on_ice_counts",
      "nst_seasonal_on_ice_rates",
    ]);
    expect(mocks.upsert).toHaveBeenCalledWith([expect.objectContaining({ player_id: 123, team: "TOR", season: 20262027, strength: "all", gp: 3 })], { onConflict: "player_id, season, team, strength", count: "exact" });
    expect(mocks.auditInsert).toHaveBeenCalledWith(expect.objectContaining({ status: "success", rows_affected: 4 }));
  });

  it("keeps a missing database count unknown instead of substituting input length", async () => {
    mocks.upsert.mockResolvedValue({ error: null, count: null });
    const res = await invoke();
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, reportsWritten: 4, rowsUpserted: null });
    expect(mocks.auditInsert).toHaveBeenCalledWith(expect.objectContaining({ rows_affected: null }));
  });

  it.each([
    ["empty table", html.replace(/<tr><td>Test Skater[\s\S]*?<\/tr>/, "")],
    ["unresolved player", html.replace("Test Skater", "Unknown Skater")],
  ])("does not call %s a successful write", async (_label, text) => {
    mocks.fetchNst.mockResolvedValue({ text });
    const res = await invoke();
    expect(res.statusCode).toBe(422);
    expect(res.body).toMatchObject({ success: false, outcome: "empty_or_unresolved", reportsWritten: 0, emptyOrUnresolvedReports: 4, rowsUpserted: 0 });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledWith(expect.objectContaining({ status: "failure" }));
  });

  it("reports a missing player map as unresolved rather than success", async () => {
    mocks.range.mockResolvedValue({ data: [], count: 0, error: null });
    const res = await invoke();
    expect(res.statusCode).toBe(422);
    expect(res.body).toMatchObject({ success: false, outcome: "empty_or_unresolved", reportsWritten: 0, rowsUpserted: 0 });
    expect(mocks.fetchNst).not.toHaveBeenCalled();
  });

  it.each(["", "<html>Source unavailable</html>"])("reports an unusable NST response as failure", async (text) => {
    mocks.fetchNst.mockResolvedValue({ text });
    const res = await invoke();
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ success: false, outcome: "failed", rowsUpserted: null });
    expect(mocks.fetchNst).toHaveBeenCalledTimes(3);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledWith(expect.objectContaining({ status: "failure" }));
  });
});
