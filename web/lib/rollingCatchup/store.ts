// The catch-up's only database access: twelve RPCs (the thirteenth, retry_failed, is for an operator). The hosted types do not know them until the migration is applied, so the
// untyped boundary is here and each answer's shape is checked.
import type { CatchupMode, ClaimResult, CommitResult, ConsumeResult, PairRow, QueueCounts, RetainedInputs, SweepResult, TickOutcome, TickTelemetry } from "./contract";

export type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> };
export class CatchupRpcError extends Error {
  constructor(readonly rpc: string, message: string, readonly code: string | null) { super(`${rpc}: ${message}`); }
}

export function createCatchupStore(client: RpcClient, runId: string, season: number) {
  const call = async <T>(name: string, args: Record<string, unknown>, valid: (value: any) => boolean): Promise<T> => {
    const { data, error } = await client.rpc(`rolling_catchup_${name}`, args);
    if (error) throw new CatchupRpcError(name, error.message, error.code ?? null);
    if (!valid(data)) throw new CatchupRpcError(name, "unexpected answer", null);
    return data as T;
  };
  const isCounts = (value: any) => typeof value?.unresolved === "number" && typeof value?.caught_up === "boolean" && typeof value?.held_yesterday === "boolean" && typeof value?.coverage?.status === "string";
  return {
    begin: (args: { mode: CatchupMode; leaseSeconds: number; gitSha: string; closureSha256: string }) =>
      call<{ started: boolean; reason: string | null; day: string; highWater: string; killedFound: number; counts: QueueCounts }>("begin_tick", { p_run: runId, p_mode: args.mode, p_season: season,
        p_lease_seconds: args.leaseSeconds, p_git_sha: args.gitSha, p_closure_sha: args.closureSha256 }, (value) => typeof value?.started === "boolean" && typeof value?.killedFound === "number" && isCounts(value.counts)),
    consume: (limit: number) => call<ConsumeResult>("consume_changes", { p_run: runId, p_season: season, p_limit: limit }, (value) => typeof value?.more === "boolean"),
    claim: (limit: number, leaseSeconds: number) => call<ClaimResult>("claim", { p_run: runId, p_season: season, p_limit: limit, p_lease_seconds: leaseSeconds },
      (value) => Array.isArray(value?.units) && (value.held !== null || typeof value.cutoff === "string")),
    /** True when that content is already stored; it is then kept for another full retention period. */
    keepShared: (sha256: string) => call<boolean>("retain_shared", { p_run: runId, p_sha256: sha256, p_body: null }, (value) => typeof value === "boolean"),
    retainShared: (shared: { sha256: string; body: string }) => call<boolean>("retain_shared", { p_run: runId, p_sha256: shared.sha256, p_body: shared.body }, (value) => value === true),
    commit: (args: { unitId: number; token: number; through: string; metrics: PairRow[]; support: PairRow[]; notAfterMs: number; inputs: RetainedInputs }) =>
      call<CommitResult>("commit", { p_run: runId, p_unit: args.unitId, p_token: args.token, p_through: args.through, p_metrics: args.metrics, p_support: args.support,
        p_not_after: new Date(args.notAfterMs).toISOString(), p_inputs: args.inputs }, (value) => ["committed", "stale_commit_rejected", "input_drift_rejected", "gate_held"].includes(value?.outcome)),
    release: (unitId: number, token: number) => call<boolean>("release", { p_run: runId, p_unit: unitId, p_token: token }, (value) => typeof value === "boolean"),
    fail: (unitId: number, token: number, error: string) => call<string>("fail", { p_run: runId, p_unit: unitId, p_token: token, p_error: error }, (value) => typeof value === "string"),
    checkOutputs: () => call<{ otherWriter: number; unverified: number }>("check_outputs", { p_run: runId, p_season: season }, (value) => typeof value?.otherWriter === "number"),
    sweep: (limit: number) => call<SweepResult>("sweep", { p_run: runId, p_season: season, p_limit: limit }, (value) => typeof value?.phase === "string"),
    prune: (limit: number) => call<number>("prune", { p_run: runId, p_limit: limit }, (value) => typeof value === "number"),
    status: () => call<QueueCounts>("status", { p_season: season }, isCounts),
    finish: (args: { outcome: TickOutcome; stopReason: string; error: string | null; telemetry: TickTelemetry }) =>
      call<QueueCounts>("finish_tick", { p_run: runId, p_season: season, p_outcome: args.outcome, p_stop_reason: args.stopReason, p_error: args.error, p_telemetry: args.telemetry }, (value) => isCounts(value) && typeof value.recorded?.outcome === "string"),
  };
}
export type CatchupStore = ReturnType<typeof createCatchupStore>;
