import type { NextApiRequest, NextApiResponse } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  clients: vi.fn(), manualClaim: vi.fn(), record: vi.fn(), latest: vi.fn(),
  read: vi.fn(), prepare: vi.fn(), publish: vi.fn(), row: vi.fn(), inputs: vi.fn(), hold: vi.fn(), pair: vi.fn(),
}));
vi.mock("lib/rankings/dailyPublicationClient", () => ({ createDailyPublicationClients: m.clients }));
vi.mock("lib/rankings/publicationDispatchLedger", () => ({
  claimRankingDispatch: vi.fn(), recordRankingDispatch: m.record, latestRankingPublicationCutoff: m.latest,
  claimManualRankingPair: m.manualClaim, readAtomicRankingPairState: m.pair,
}));
vi.mock("lib/rankings/publicationReadiness", () => ({ readRankingPublicationReadiness: m.read }));
vi.mock("lib/rankings/dailyRankingPair", () => ({ prepareDailyRankingPair: m.prepare, publishDailyRankingPair: m.publish }));
import handler from "../../../../pages/api/internal/rankings-k1-rebaseline-pair";

const target = "2026-12-10";
const readiness = { status: "ready", cutoffDate: target, readyAt: "2026-12-11T14:00:00Z",
  sourceDigest: "qualified revision", expectedPlayerIds: [1, 2] };
const tables: string[] = [];
const verified = "f".repeat(64);
const work = {
  from: (table: string) => {
    tables.push(table);
    const query = { select: () => query, eq: () => query, maybeSingle: () => m.row() };
    return query;
  },
  rpc: (name: string, args: unknown) => name === "k1_rebaseline_hold_open" ? m.hold(args) : m.inputs(name, args),
};

async function invoke(options: { token?: string; method?: string; query?: Record<string, string>; body?: unknown } = {}) {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler({ headers: { authorization: options.token ?? "Bearer fixture-secret" },
    method: options.method ?? "POST", query: options.query ?? {}, body: options.body ?? { date: target } } as NextApiRequest,
  res as unknown as NextApiResponse);
  return { code: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
}

describe("K1 one-time re-baseline pair route (E-R1c)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    tables.length = 0;
    vi.stubEnv("CRON_SECRET", "fixture-secret");
    m.clients.mockReturnValue({ work, terminal: {}, requestCount: () => 3 });
    m.row.mockResolvedValue({ data: { season_id: 20262027, last_served: "2026-11-19", cutoff: target,
      verified_fingerprint: verified }, error: null });
    m.inputs.mockResolvedValue({ data: { status: "clean", fingerprint: verified }, error: null });
    m.hold.mockResolvedValue({ data: false, error: null });
    m.pair.mockResolvedValue("ready");
    m.latest.mockResolvedValueOnce("2026-11-19").mockResolvedValueOnce(target);
    m.manualClaim.mockResolvedValue({ outcome: "claimed", id: "manual", priorCutoff: "2026-11-19" });
    m.read.mockResolvedValue(readiness);
    m.prepare.mockResolvedValue({ expectedRankingRows: 136 });
    m.publish.mockResolvedValue({ rankings: { dbWrittenRows: 136, windows: [] }, composites: { dbWrittenRows: 2 },
      pair: { published: target, publishToken: "token" } });
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("refuses the wrong method, caller or parameters before any database access", async () => {
    expect((await invoke({ method: "GET" })).code).toBe(405);
    expect((await invoke({ token: "Bearer wrong" })).code).toBe(401);
    expect((await invoke({ body: {} })).code).toBe(400);
    expect((await invoke({ body: { date: target, season: "20252026" } })).code).toBe(400);
    expect((await invoke({ body: { date: target }, query: { date: target } })).code).toBe(400);
    expect((await invoke({ body: { date: 20261210 } })).code).toBe(400);
    expect(m.clients).not.toHaveBeenCalled();
  });

  it("publishes the recorded cutoff once, through the manual pair claim and readiness from Nov 19", async () => {
    const result = await invoke();
    expect(result).toMatchObject({ code: 200, body: { status: "complete", date: target, id: "manual" } });
    expect(tables).toEqual(["ranking_readiness_rebaseline"]);
    expect(m.manualClaim).toHaveBeenCalledWith(work, { season: 20262027, date: target });
    expect(m.read).toHaveBeenCalledWith(expect.objectContaining({ lastServedDate: "2026-11-19", cutoffDate: target }));
    expect(m.publish).toHaveBeenCalledTimes(1);
    // The hard stop ran before the claim and again after the build, before the publication write.
    expect(m.inputs).toHaveBeenCalledTimes(2);
    expect(m.inputs).toHaveBeenCalledWith("read_k1_rebaseline_input_check", { p_cutoff: target });
    expect(m.inputs.mock.invocationCallOrder[0]).toBeLessThan(m.manualClaim.mock.invocationCallOrder[0]);
    expect(m.inputs.mock.invocationCallOrder[1]).toBeLessThan(m.publish.mock.invocationCallOrder[0]);
    expect(m.hold.mock.invocationCallOrder[0]).toBeLessThan(m.manualClaim.mock.invocationCallOrder[0]);
    expect(m.pair).toHaveBeenCalledWith(work);
    expect(m.pair.mock.invocationCallOrder[0]).toBeLessThan(m.manualClaim.mock.invocationCallOrder[0]);
  });

  it.each([
    ["absent", 200, "blocked", "atomic_pair_absent"],
    ["unreadable", 503, "failed", "atomic_pair_check_failed"],
  ] as const)("refuses before the manual_pair claim while the atomic pair is %s (K-16)", async (state, code, status, reason) => {
    m.pair.mockResolvedValue(state);
    expect(await invoke()).toEqual({ code, body: { status, date: target, reason } });
    expect(m.manualClaim).not.toHaveBeenCalled();
    expect(m.record).not.toHaveBeenCalled();
    expect(m.prepare).not.toHaveBeenCalled();
    expect(m.publish).not.toHaveBeenCalled();
  });

  it.each([
    ["stale inputs", { status: "stale", fingerprint: verified }, "stale_inputs"],
    ["inconclusive evidence", { status: "inconclusive", fingerprint: verified }, "inconclusive_inputs"],
    ["consumed rows that drifted after verification", { status: "clean", fingerprint: "e".repeat(64) }, "inputs_drifted_after_verification"],
  ])("holds on %s before claiming", async (_label, data, reason) => {
    m.inputs.mockResolvedValue({ data, error: null });
    expect(await invoke()).toMatchObject({ code: 200, body: { status: "blocked", reason } });
    expect(m.manualClaim).not.toHaveBeenCalled();
    expect(m.publish).not.toHaveBeenCalled();
  });

  it("refuses a date an earlier attempt held, before the input check and the claim (K-13)", async () => {
    m.hold.mockResolvedValue({ data: true, error: null });
    expect(await invoke()).toMatchObject({ code: 200, body: { status: "blocked", reason: "held_pending_reverification" } });
    expect(m.hold).toHaveBeenCalledWith({ p_season: 20262027, p_date: target });
    expect(m.inputs).not.toHaveBeenCalled();
    expect(m.manualClaim).not.toHaveBeenCalled();
    expect(m.publish).not.toHaveBeenCalled();
  });

  it.each([
    ["an error", { data: null, error: { message: "timeout" } }],
    ["a non-boolean answer", { data: "false", error: null }],
  ])("holds when the hold check returns %s", async (_label, answer) => {
    m.hold.mockResolvedValue(answer);
    expect(await invoke()).toMatchObject({ code: 200, body: { status: "blocked", reason: "hold_check_unavailable" } });
    expect(m.manualClaim).not.toHaveBeenCalled();
  });

  it("holds when the input check cannot be read", async () => {
    m.inputs.mockResolvedValue({ data: null, error: { message: "timeout" } });
    expect(await invoke()).toMatchObject({ code: 200, body: { status: "blocked", reason: "input_check_unavailable" } });
    expect(m.manualClaim).not.toHaveBeenCalled();
  });

  it("holds when inputs change during the build, after the claim and before any publication write", async () => {
    m.inputs.mockResolvedValueOnce({ data: { status: "clean", fingerprint: verified }, error: null })
      .mockResolvedValueOnce({ data: { status: "stale", fingerprint: verified }, error: null });
    expect(await invoke()).toMatchObject({ code: 200, body: { status: "blocked", reason: "stale_inputs", id: "manual" } });
    expect(m.prepare).toHaveBeenCalledTimes(1);
    expect(m.publish).not.toHaveBeenCalled();
  });

  it.each([
    ["an invalid date", { body: { date: "2026-02-30" } }, "invalid_date"],
    ["no recorded row", { row: { data: null, error: null } }, "rebaseline_not_recorded"],
    ["the table retired by the A-R7 rollback", { row: { data: null, error: { code: "PGRST205", message: "missing" } } }, "rebaseline_not_recorded"],
    ["another date than the recorded cutoff", { body: { date: "2026-12-11" } }, "date_not_authorized"],
    ["a row for another served date", { row: { data: { season_id: 20262027, last_served: "2026-11-20", cutoff: target }, error: null } }, "date_not_authorized"],
    ["a served cutoff that already moved (a second call)", { served: target }, "served_cutoff_moved"],
  ])("blocks %s without claiming", async (_label, setup: { body?: unknown; row?: unknown; served?: string }, reason) => {
    if (setup.row) m.row.mockResolvedValue(setup.row);
    if (setup.served) m.latest.mockReset().mockResolvedValue(setup.served);
    const result = await invoke(setup.body ? { body: setup.body } : {});
    expect(result).toMatchObject({ code: 200, body: { status: "blocked", reason } });
    expect(m.manualClaim).not.toHaveBeenCalled();
    expect(m.publish).not.toHaveBeenCalled();
  });

  it("reports a failed authorization read as unavailable, not as blocked", async () => {
    m.row.mockResolvedValue({ data: null, error: { code: "57014", message: "statement timeout" } });
    expect(await invoke()).toMatchObject({ code: 503, body: { status: "failed", reason: "authorization_read_failed" } });
    expect(m.manualClaim).not.toHaveBeenCalled();
  });

  it("stops at readiness like any pair (the row alone publishes nothing)", async () => {
    m.read.mockResolvedValue({ status: "blocked", reason: "source_incomplete", details: ["rolling_5v5_source_missing"] });
    expect(await invoke()).toMatchObject({ code: 200, body: { status: "blocked", reason: "source_incomplete" } });
    expect(m.publish).not.toHaveBeenCalled();
  });
});
