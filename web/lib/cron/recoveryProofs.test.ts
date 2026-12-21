import { describe, expect, it, vi } from "vitest";
import { buildRecoveryProofs, MAX_RECOVERY_LOOKUP_IDS, previewField, RECOVERY_LOOKUP_TIMEOUT_MS } from "./recoveryProofs";

const statsRoute = "/api/v1/db/cron/update-stats-cron";
const failure = (gameIds: number[], time = "2026-12-21T02:00:02.833Z") => ({ groupName: statsRoute, time, failed: true,
  routePath: statsRoute, url: `${statsRoute}?count=4`, preview: null,
  response: { success: false, pendingRetryGameIds: gameIds, failedGameIds: gameIds, failures: [] } });

function client(rowsFor: (ids: number[]) => unknown[]) {
  const calls: Array<{ table: string; select: string; key: string; ids: number[]; signal: AbortSignal }> = [];
  return { calls, from: (table: string) => ({ select: (select: string) => ({ in: (key: string, ids: number[]) => ({
    abortSignal: async (signal: AbortSignal) => { calls.push({ table, select, key, ids, signal }); return { data: rowsFor(ids), error: null }; },
  }) }) }) };
}

describe("previewField", () => {
  it("reads a closed top-level array from a cut preview and refuses one the cut left open", () => {
    const preview = '{"success":true,"summaryBatches":[{"completedAt":"2026-12-21T09:35:30.110Z","gameIds":[2026020578,2026020579]}],"results":[{"gameId":1,"x":"]…';
    expect(previewField(preview, "summaryBatches")).toEqual([{ completedAt: "2026-12-21T09:35:30.110Z", gameIds: [2026020578, 2026020579] }]);
    expect(previewField(preview, "results")).toBeUndefined();
    expect(previewField('{"failedGameIds":[2026020579,20260…', "failedGameIds")).toBeUndefined();
    expect(previewField('{"note":"a \\"]\\" inside","ids":[1,2]}', "ids")).toEqual([1, 2]);
    expect(previewField('{"ids":7}', "ids")).toBeUndefined();
  });
});

describe("buildRecoveryProofs", () => {
  it("issues no lookup when no failed game belongs to a proof family", async () => {
    const lookups = client(() => []);
    const result = await buildRecoveryProofs({ client: lookups, auditComplete: true, groupNames: new Set(["/api/internal/starter-board"]),
      audits: [{ groupName: "/api/internal/starter-board", time: "2026-12-21T01:00:00.000Z", failed: true,
        routePath: "/api/internal/starter-board", url: "/api/internal/starter-board", response: { success: false }, preview: null }] });
    expect(result).toEqual({ proofs: [], lookups: 0, lookupErrors: [] });
    expect(lookups.calls).toHaveLength(0);
  });

  it("caps each lookup at 50 ids with a bounded timeout, and leaves the rest unverified", async () => {
    const gameIds = Array.from({ length: 60 }, (_, index) => 2026020500 + index);
    const lookups = client((ids) => ids.map((id) => ({ id, home: { abbreviation: "BUF" }, away: { abbreviation: "LA" },
      statsUpdateStatus: { outcome: "complete", contract_version: 1, expected_team_rows: 2, observed_team_rows: 2, expected_skater_rows: 36,
        observed_skater_rows: 36, expected_goalie_rows: 4, observed_goalie_rows: 4, completed_at: "2026-12-21T02:20:01.094359+00:00" } })));
    const result = await buildRecoveryProofs({ client: lookups, auditComplete: true, groupNames: new Set([statsRoute]), audits: [failure(gameIds)] });
    expect(lookups.calls).toHaveLength(1);
    expect(lookups.calls[0].ids).toHaveLength(MAX_RECOVERY_LOOKUP_IDS);
    expect(lookups.calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(RECOVERY_LOOKUP_TIMEOUT_MS).toBe(5_000);
    const verdicts = result.proofs[0].scopes.map((scope) => scope.verdict);
    expect(verdicts.filter((verdict) => verdict === "verified")).toHaveLength(50);
    expect(verdicts.filter((verdict) => verdict === "unverified")).toHaveLength(10);
    expect(result.lookups).toBe(1);
  });

  it("counts a failure with no recorded game as unrecorded, never as recovered", async () => {
    const lookups = client(() => []);
    const result = await buildRecoveryProofs({ client: lookups, auditComplete: true, groupNames: new Set([statsRoute]),
      audits: [{ ...failure([]), response: { success: false, operationStatus: "failure", dependencyError: { message: "down" } } }] });
    expect(result.proofs).toEqual([{ jobName: statsRoute, unrecordedFailures: 1, scopes: [] }]);
    expect(lookups.calls).toHaveLength(0);
  });

  it("keys a game to its latest failure in the family, even one no displayed group shows", async () => {
    const lookups = client((ids) => ids.map((id) => ({ id, statsUpdateStatus: { outcome: "complete", contract_version: 1,
      expected_team_rows: 2, observed_team_rows: 2, expected_skater_rows: 36, observed_skater_rows: 36, expected_goalie_rows: 4,
      observed_goalie_rows: 4, completed_at: "2026-12-21T02:20:01.094359+00:00" } })));
    const result = await buildRecoveryProofs({ client: lookups, auditComplete: true, groupNames: new Set([statsRoute]),
      audits: [failure([2026020579]), { ...failure([2026020579], "2026-12-21T03:00:00.000Z"), groupName: "cap-omitted" }] });
    expect(result.proofs[0].scopes[0]).toMatchObject({ gameId: 2026020579, verdict: "unverified" });
  });

  it("aborts a lookup that never answers at the timeout, and starts none without report budget", async () => {
    const hanging = { from: () => ({ select: () => ({ in: () => ({ abortSignal: (signal: AbortSignal) => new Promise((resolve) =>
      signal.addEventListener("abort", () => resolve({ data: null, error: { message: "AbortError: The operation was aborted" } }))) }) }) }) };
    const started = Date.now();
    const result = await buildRecoveryProofs({ client: hanging, auditComplete: true, groupNames: new Set([statsRoute]),
      audits: [failure([2026020579])], timeoutMs: 20 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(result.proofs[0].scopes[0].verdict).toBe("unverified");
    expect(result.lookupErrors).toEqual(["games lookup unavailable"]);

    const lookups = client(() => []);
    const late = await buildRecoveryProofs({ client: lookups, auditComplete: true, groupNames: new Set([statsRoute]),
      audits: [failure([2026020579])], deadlineAt: 1_000, now: () => 1_000 });
    expect(lookups.calls).toHaveLength(0);
    expect(late.lookups).toBe(0);
    expect(late.lookupErrors).toEqual(["no report time budget left for recovery lookups"]);
  });

  it("turns a rejected or errored lookup into unverified without throwing", async () => {
    const rejecting = { from: () => ({ select: () => ({ in: () => ({ abortSignal: vi.fn().mockRejectedValue(new Error("aborted")) }) }) }) };
    const result = await buildRecoveryProofs({ client: rejecting, auditComplete: true, groupNames: new Set([statsRoute]), audits: [failure([2026020579])] });
    expect(result.proofs[0].scopes).toEqual([{ gameId: 2026020579, label: null, verdict: "unverified", at: null }]);
    expect(result.lookupErrors).toEqual(["aborted"]);
  });
});
