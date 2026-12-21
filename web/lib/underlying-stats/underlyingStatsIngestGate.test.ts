import { describe, expect, it, vi } from "vitest";

import {
  INGEST_LEASE_TTL_SECONDS,
  acquireUnderlyingStatsIngestLease,
  readUnderlyingStatsGameGate,
  recordUnderlyingStatsSummaryStatus,
  releaseUnderlyingStatsIngestLease,
} from "./underlyingStatsIngestGate";

const fingerprint = "c".repeat(64);
const client = (rpc: ReturnType<typeof vi.fn>, upsert = vi.fn()) =>
  ({ rpc, from: vi.fn(() => ({ upsert })) }) as any;

describe("underlyingStatsIngestGate", () => {
  it.each([
    [[{ is_current: true, normalization_status: "complete", normalization_fingerprint: fingerprint,
      summary_fingerprint: fingerprint }], null, "current"],
    [[{ is_current: false, normalization_status: "stale", normalization_fingerprint: fingerprint,
      summary_fingerprint: fingerprint }], null, "stale"],
    [[], null, "unavailable"],
    [null, { code: "PGRST202", message: "function not found" }, "unavailable"],
    [[{ is_current: "yes" }], null, "unavailable"],
  ])("maps the SQL predicate %j (error %j) to %s, failing open", async (data, error, check) => {
    const rpc = vi.fn().mockResolvedValue({ data, error });
    await expect(readUnderlyingStatsGameGate(client(rpc), 2026020456)).resolves.toMatchObject({ check });
    expect(rpc).toHaveBeenCalledWith("underlying_stats_game_is_current", { p_game_id: 2026020456 });
  });

  it("treats a thrown gate read as unavailable", async () => {
    const rpc = vi.fn().mockRejectedValue(new Error("network"));
    await expect(readUnderlyingStatsGameGate(client(rpc), 1)).resolves.toEqual({ check: "unavailable" });
  });

  it("polls the server-time lease until claimed", async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: false, error: null }).mockResolvedValueOnce({ data: true, error: null });
    const sleep = vi.fn().mockResolvedValue(undefined);
    let clock = 0;
    const outcome = await acquireUnderlyingStatsIngestLease(client(rpc), {
      owner: "o", waitMs: 10_000, now: () => clock, sleep: async (ms) => { clock += ms; await sleep(ms); }, random: () => 0 });
    expect(outcome).toBe("claimed");
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenCalledWith("claim_underlying_stats_ingest_lease",
      { p_owner: "o", p_ttl_seconds: INGEST_LEASE_TTL_SECONDS });
    expect(sleep).toHaveBeenCalledWith(1_000);
  });

  it("stops waiting at the budget and reports unclaimed so the game still ingests", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: false, error: null });
    let clock = 0;
    const outcome = await acquireUnderlyingStatsIngestLease(client(rpc), {
      owner: "o", waitMs: 3_000, now: () => clock, sleep: async (ms) => { clock += ms; }, random: () => 0.999 });
    expect(outcome).toBe("unclaimed");
    // Claims at t=0, 1.499, 2.998 and 4.497 s; the last one is past the 3 s budget.
    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it("reports an unavailable lease RPC without waiting", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: "missing" } });
    const sleep = vi.fn();
    await expect(acquireUnderlyingStatsIngestLease(client(rpc), { owner: "o", sleep })).resolves.toBe("unavailable");
    expect(sleep).not.toHaveBeenCalled();
  });

  it("swallows a failed release (the TTL frees the lease)", async () => {
    const rpc = vi.fn().mockRejectedValue(new Error("down"));
    await expect(releaseUnderlyingStatsIngestLease(client(rpc), "o")).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith("release_underlying_stats_ingest_lease", { p_owner: "o" });
  });

  it("returns the one batch stamp it stored for every row", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const result = await recordUnderlyingStatsSummaryStatus(client(vi.fn(), upsert), [
      { gameId: 2026020578, normalizationFingerprint: fingerprint, normalizationVersion: 1 },
      { gameId: 2026020579, normalizationFingerprint: fingerprint, normalizationVersion: 2 },
    ]);
    const stored = upsert.mock.calls[0][0].map((row: any) => row.summaries_completed_at);
    expect(stored).toEqual([result.completedAt, result.completedAt]);
    expect(result).toEqual({ written: 2, completedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
  });

  it("records only well-formed fingerprints and never throws", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const result = await recordUnderlyingStatsSummaryStatus(client(vi.fn(), upsert), [
      { gameId: 2026020456, normalizationFingerprint: fingerprint, normalizationVersion: 1 },
      { gameId: 2026020457, normalizationFingerprint: undefined, normalizationVersion: 1 },
      { gameId: 2026020458, normalizationFingerprint: "short", normalizationVersion: 1 },
    ]);
    expect(result).toEqual({ written: 1, completedAt: expect.any(String) });
    expect(upsert).toHaveBeenCalledWith([expect.objectContaining({ game_id: 2026020456,
      normalization_fingerprint: fingerprint, normalization_version: 1 })], { onConflict: "game_id" });

    upsert.mockResolvedValueOnce({ error: { message: "relation does not exist" } });
    await expect(recordUnderlyingStatsSummaryStatus(client(vi.fn(), upsert), [
      { gameId: 1, normalizationFingerprint: fingerprint, normalizationVersion: 2 }]))
      .resolves.toEqual({ written: 0, error: "summary_status_write_failed" });
  });
});
