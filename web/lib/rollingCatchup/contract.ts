// The catch-up's shared vocabulary: what the commit RPC answers, why a tick stops, and the telemetry every tick carries.
export type CatchupMode = "shadow" | "write";
export const CATCHUP_JOB_NAME = "rolling-catchup";

/** The daily slot (PRD FR-22): 12 starts from 14:15Z to 17:00Z, no write after 17:15Z. */
export const SLOT = { firstMinute: 14 * 60 + 15, lastStartMinute: 17 * 60, hardStopMinute: 17 * 60 + 15 } as const;
/** The rolling route's own limits: stop claiming at 180 s, abandon at 220 s, inside the 240 s function cap. */
export const BUDGET = { claimMs: 180_000, deadlineMs: 220_000, functionMs: 240_000 } as const;

export type ClaimedUnit = { unitId: number; playerId: number; token: number; start: string; reasons: string[] };
export type ClaimResult = { held: string | null; cutoff?: string; taken?: number; units: ClaimedUnit[] };
export type CommitResult =
  | { outcome: "committed"; databaseStartedMs?: number; written: number; noop: number; deleted: number; state: string }
  | { outcome: "stale_commit_rejected" }
  | { outcome: "input_drift_rejected" }
  | { outcome: "gate_held"; reason: string };
export type QueueCounts = {
  mode: string; by_state: Record<string, number>; unresolved: number; runnable: number; unconsumed_changes: number;
  runnable_exhausted: boolean; caught_up: boolean;
  /** Only from finish_tick: what the database recorded, which overrules a success that stopped being true. */
  recorded?: { outcome: TickOutcome; stopReason: string };
  /** Whether today did player work, whether yesterday was held all day, and today's ticks that never finished. */
  progressed_today: boolean; held_yesterday: boolean; killed_ticks: number;
  coverage: { status: "complete" | "degraded" | "unknown"; reasons: string[] };
};
export type ConsumeResult = { consumed: number; net_zero: number; enqueued: number; absorbed: number; more: boolean };
export type SweepResult = { phase: string; kind?: string; compared?: number; mismatched?: number };
export type RetainedInputs = { recorder: string; sha256: string; body: string; shared: string[] };
export type PairRow = Record<string, unknown>;

/** FR-25: every field is present on every tick and never null. Zero is a real zero; "none" is a real none. */
export type TickTelemetry = {
  runId: string; mode: string; gitSha: string; closureSha256: string; inputHighWater: string;
  changesConsumed: number; unitsEnqueued: number; unitsClaimed: number; playersProcessed: number; playersRemaining: number; playersAbandoned: number;
  rowsWouldWrite: number; rowsWouldDelete: number; rowsWritten: number; rowsNoop: number; rowsDeleted: number; unitErrors: number;
  lateSaveAcks: number; releaseOwnershipLost: number; changedReads: number; reorderedReads: number; non200Reads: number; parkedNon200Reads: number; parkedReads: number;
  staleCommits: number; driftRejections: number; sweepCompared: number; sweepMismatched: number; otherWriterPlayers: number; killedTicks: number;
  deferredK1: number; needsApproval: number; absorbedWithoutApproval: number; unitsFailedState: number;
  resumePosition: string; coverage: string; coverageReasons: string; caughtUp: boolean; runnableExhausted: boolean; stopReason: string;
};
export type TickOutcome = "success" | "continued" | "skipped" | "failure";
export type TickResult = { outcome: TickOutcome; error: string | null; telemetry: TickTelemetry };

export function seasonForDate(date: string): number {
  const year = Number(date.slice(0, 4));
  return (Number(date.slice(5, 7)) >= 9 ? year : year - 1) * 10001 + 1;
}

/** Null inside the slot, else why not. `hardStopAt` is today's 17:15Z in epoch ms. */
export function slotCheck(nowMs: number): { refusal: string | null; hardStopAt: number; lastTick: boolean } {
  const now = new Date(nowMs);
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes() + now.getUTCSeconds() / 60;
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  // A scheduled 17:00Z call can arrive a little late, so the last start is accepted through 17:04Z.
  const refusal = minute < SLOT.firstMinute ? "before_slot" : minute >= SLOT.lastStartMinute + 5 ? "after_last_start" : null;
  return { refusal, hardStopAt: midnight + SLOT.hardStopMinute * 60_000, lastTick: minute >= SLOT.lastStartMinute };
}
