// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(), auditInsert: vi.fn(), season: vi.fn(), fetchNst: vi.fn(), upsert: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: mocks.from }) }));
vi.mock("lib/supabase/server", () => ({ default: { from: () => ({ insert: mocks.auditInsert }) } }));
vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: unknown) => handler }));
vi.mock("utils/fetchCurrentSeason", () => ({ fetchCurrentSeason: mocks.season }));
vi.mock("lib/nst/client", async importOriginal => ({
  ...(await importOriginal<typeof import("lib/nst/client")>()),
  fetchNstTextByUrl: mocks.fetchNst,
}));
import handler from "pages/api/v1/db/update-nst-last-ten";

async function invoke(method = "POST") {
  const response = { statusCode: 200, body: undefined as any, setHeader: vi.fn(),
    status(code: number) { this.statusCode = code; return this; },
    json(body: any) { this.body = body; return this; }
  };
  const pending = handler({ method, url: "/api/v1/db/update-nst-last-ten", query: {} } as any, response as any);
  await vi.runAllTimersAsync();
  await pending;
  return response;
}

describe("NST last-ten configuration-only guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-07T12:00:00Z"));
    vi.stubEnv("NST_KEY", "invented-nst-key-for-unit-test");
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", undefined);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.season.mockResolvedValue({ id: 20262027, startDate: "2026-10-04", endDate: "2027-06-30" });
    // All sixteen tables are already current. No provider I/O is needed on the existing success path.
    mocks.from.mockReturnValue({ select: () => ({ order: () => ({ limit: () => ({
      maybeSingle: async () => ({ data: { date_scraped: "2026-10-07" }, error: null })
    }) }) }), upsert: mocks.upsert });
    mocks.auditInsert.mockResolvedValue({ error: null });
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it.each([undefined, "", "   "])("fails before any season, table or provider request (%s)", async key => {
    vi.stubEnv("NST_KEY", key);
    const response = await invoke();
    expect(response.statusCode).toBe(500);
    expect(response.body).toMatchObject({ success: false, outcome: "failed", reason: "configuration", failedStage: "configuration", rowsUpserted: 0 });
    expect(mocks.season).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.fetchNst).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledTimes(1);
    const audit = mocks.auditInsert.mock.calls[0][0];
    expect(audit).toMatchObject({ job_name: "update-nst-last-ten", status: "failure", rows_affected: 0 });
    expect(JSON.parse(audit.details.response)).toMatchObject({ reason: "configuration" });
    expect(audit.details.responseOutcome).toMatchObject({ reason: "configuration", success: false });
    expect(JSON.stringify({ body: response.body, audit })).not.toContain("invented-nst-key-for-unit-test");
  });

  it("fails before lifecycle admission even when enabled", async () => {
    vi.stubEnv("NST_KEY", undefined);
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", "true");
    const response = await invoke();
    expect(response.statusCode).toBe(500);
    expect(response.body.reason).toBe("configuration");
    expect(mocks.season).not.toHaveBeenCalled();
    expect(mocks.fetchNst).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledTimes(1);
    expect(mocks.auditInsert.mock.calls[0][0]).toMatchObject({ status: "failure" });
  });

  it("retains the configured no-new-date success and untouched audit path", async () => {
    const response = await invoke();
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ message: "Data fetching and upsertion initiated." });
    expect(mocks.season).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledTimes(16);
    expect(mocks.fetchNst).not.toHaveBeenCalled();
    expect(mocks.auditInsert).toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
  });

  it("retains the route method gate before audit or source work", async () => {
    vi.stubEnv("NST_KEY", undefined);
    const response = await invoke("GET");
    expect(response.statusCode).toBe(405);
    expect(mocks.season).not.toHaveBeenCalled();
    expect(mocks.auditInsert).not.toHaveBeenCalled();
  });
});
