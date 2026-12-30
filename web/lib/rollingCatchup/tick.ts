// One catch-up tick: detect, claim, recompute, commit, then check source evidence with whatever budget is left.
// Everything durable happens inside the RPCs, so a kill at any line here loses no work: the lease runs out and the unit
// resumes after its last committed date.
import { BUDGET, type CatchupMode, type ClaimedUnit, type QueueCounts, type TickOutcome, type TickResult, type TickTelemetry } from "./contract";
import { chunkByDate, ComputeDeadlineError, type ComputedPlayer } from "./compute";
import { packRecording, recordInputs, type SharedReads } from "./inputRecorder";
import type { CatchupStore } from "./store";

export type TickOptions = {
  runId: string; mode: CatchupMode; season: number; gitSha: string; closureSha256: string;
  /** Absolute stop in epoch ms (17:15Z). Stop admitting saves 15 seconds earlier. */
  hardStopAt: number;
  /** The day's last scheduled start: work still held now was held all day. */
  lastTick?: boolean;
  store: CatchupStore;
  compute(request: { playerId: number; season: number; startDate: string; endDate: string; deadlineAt: number }): Promise<ComputedPlayer>;
  now?: () => number;
  claimMs?: number; deadlineMs?: number; concurrency?: number; maxPairs?: number; sweepPlayers?: number;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runCatchupTick(options: TickOptions): Promise<TickResult> {
  const { store, runId, season } = options;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const admission = options.hardStopAt - 15_000;
  const deadlineAt = Math.min(startedAt + (options.deadlineMs ?? BUDGET.deadlineMs), admission);
  const claimUntil = Math.min(startedAt + (options.claimMs ?? BUDGET.claimMs), deadlineAt);
  const concurrency = options.concurrency ?? 4;
  const telemetry: TickTelemetry = {
    runId, mode: options.mode, gitSha: options.gitSha, closureSha256: options.closureSha256, inputHighWater: "none",
    changesConsumed: 0, unitsEnqueued: 0, unitsClaimed: 0, playersProcessed: 0, playersRemaining: 0, playersAbandoned: 0,
    rowsWouldWrite: 0, rowsWouldDelete: 0, rowsWritten: 0, rowsNoop: 0, rowsDeleted: 0, unitErrors: 0, lateSaveAcks: 0, releaseOwnershipLost: 0, changedReads: 0, reorderedReads: 0, non200Reads: 0, parkedNon200Reads: 0, parkedReads: 0, staleCommits: 0, driftRejections: 0, sweepCompared: 0, sweepMismatched: 0, otherWriterPlayers: 0, killedTicks: 0,
    deferredK1: 0, needsApproval: 0, absorbedWithoutApproval: 0, unitsFailedState: 0,
    resumePosition: "none", coverage: "unknown", coverageReasons: "not_read", caughtUp: false, runnableExhausted: false, stopReason: "none",
  };
  const describe = (counts: QueueCounts) => {
    telemetry.playersRemaining = counts.unresolved;
    telemetry.deferredK1 = counts.by_state.deferred_k1 ?? 0;
    telemetry.needsApproval = counts.by_state.needs_approval ?? 0;
    telemetry.absorbedWithoutApproval = counts.by_state.absorbed_without_approval ?? 0;
    telemetry.unitsFailedState = counts.by_state.failed ?? 0;
    telemetry.parkedReads = counts.by_state.parked_reads ?? 0;
    telemetry.coverage = counts.coverage.status;
    telemetry.coverageReasons = counts.coverage.reasons.join(";") || "none";
    telemetry.caughtUp = counts.caught_up;
    telemetry.runnableExhausted = counts.runnable_exhausted;
  };

  const begun = await store.begin({ mode: options.mode, leaseSeconds: Math.ceil(BUDGET.functionMs / 1000), gitSha: options.gitSha, closureSha256: options.closureSha256 });
  describe(begun.counts);
  telemetry.inputHighWater = begun.highWater;
  telemetry.killedTicks = begun.killedFound;
  const killed = begun.killedFound > 0 ? `previous_tick_killed:${begun.killedFound}` : null;
  if (!begun.started) {
    telemetry.stopReason = [begun.reason ?? "not_started", killed].filter(Boolean).join(":");
    return { outcome: killed ? "failure" : "skipped", error: null, telemetry };
  }

  let held: string | null = null;
  let resume: string | null = null;
  let waits = 0;
  // Set once time is up for a player, by this clock or by either of the database's two time checks. No player is started after that.
  let timeUp: "budget" | "hard_stop" | null = null;
  let outputsClean = false;
  const abort = new AbortController();
  const abortTimer = setTimeout(() => abort.abort(), Math.max(0, deadlineAt - now()));

  const processUnit = async (unit: ClaimedUnit, cutoff: string, shared: SharedReads) => {
    const release = async (hardStop = now() >= admission) => {
      timeUp = hardStop ? "hard_stop" : timeUp ?? "budget";
      telemetry.playersAbandoned += 1;
      resume ??= `${unit.playerId}@${unit.start}`;
      if (!await store.release(unit.unitId, unit.token)) telemetry.releaseOwnershipLost++;
    };
    try {
      if (timeUp || now() >= deadlineAt) return release();
      const { value, recording } = await recordInputs({ shared, signal: abort.signal }, () =>
        options.compute({ playerId: unit.playerId, season, startDate: unit.start, endDate: cutoff, deadlineAt }));
      const packed = packRecording(recording, `${Math.floor(season / 10000)}-09-01`);
      for (const part of packed.shared) if (!(await store.keepShared(part.sha256))) await store.retainShared(part);
      for (const chunk of chunkByDate(value, cutoff, options.maxPairs ?? 60)) {
        if (now() >= deadlineAt) return release();
        const sent = performance.now();
        const result = await store.commit({ unitId: unit.unitId, token: unit.token, through: chunk.through, metrics: chunk.metrics, support: chunk.support,
          notAfterMs: admission, inputs: packed.inputs });
        if (result.outcome === "stale_commit_rejected") { telemetry.staleCommits += 1; return; }
        if (result.outcome === "input_drift_rejected") { telemetry.driftRejections += 1; return; }
        if (result.outcome === "gate_held") {
          // Opening refusal already returned the unit in SQL.
          if (result.reason === "hard_stop") timeUp = "hard_stop";
          else held ??= result.reason;
          resume ??= `${unit.playerId}@${unit.start}`;
          return;
        }
        if (options.mode === "shadow") {
          telemetry.rowsWouldWrite += result.written;
          telemetry.rowsWouldDelete += result.deleted;
        } else {
          telemetry.rowsWritten += result.written;
          telemetry.rowsDeleted += result.deleted;
          // The DB clock at entry plus the entire round trip bounds visibility
          // even on a slow worker clock. A late reply can also be network delay.
          const upperBound = result.databaseStartedMs === undefined ? 0 : result.databaseStartedMs + (performance.now() - sent);
          if (result.written + result.deleted > 0 && Math.max(now(), upperBound) >= options.hardStopAt) {
            telemetry.lateSaveAcks++;
            timeUp = "hard_stop";
            if (result.state === "claimed") return release(true);
          }
        }
        telemetry.rowsNoop += result.noop;
      }
      telemetry.playersProcessed += 1;
    } catch (error) {
      // A latched partial success is a rejected unit even if the deadline passed during the read.
      if (message(error) === "input_non_200_success") {
        telemetry.non200Reads++;
        telemetry.unitErrors++;
        if (await store.fail(unit.unitId, unit.token, message(error)) === "failed") telemetry.parkedNon200Reads++;
        return;
      }
      // The deadline is a planned stop. So is running into the hard stop inside a commit, which rolled back whole.
      if (/ROLLING_CATCHUP_HARD_STOP/.test(message(error))) return release(true);
      if (error instanceof ComputeDeadlineError || abort.signal.aborted || now() >= deadlineAt) return release();
      if (message(error) === "repeat_input_changed") telemetry.changedReads++;
      if (message(error) === "repeat_input_reordered") telemetry.reorderedReads++;
      telemetry.unitErrors += 1;
      await store.fail(unit.unitId, unit.token, message(error));
    }
  };

  let outcome: TickOutcome;
  let failure: string | null = null;
  let counts: QueueCounts;
  try {
    for (;;) {
      if (now() >= claimUntil) { telemetry.stopReason = now() >= admission ? "hard_stop" : "budget"; break; }
      const detected = await store.consume(1500);
      telemetry.changesConsumed += detected.consumed;
      telemetry.unitsEnqueued += detected.enqueued;
      // The consume may have come back after the limit. The top of the loop then stops; no player is claimed late.
      if (detected.more || now() >= claimUntil) continue;
      const claimed = await store.claim(concurrency * 2, Math.ceil((deadlineAt - now()) / 1000) + 15);
      if (claimed.held) { held = claimed.held; break; }
      if (claimed.units.length) {
        outputsClean = false;
        telemetry.unitsClaimed += claimed.units.length;
        const shared: SharedReads = new Map();
        const queue = [...claimed.units];
        // A failed hand-back must not close the run underneath the other workers.
        // Leave unstarted claims to finish_tick and keep the first failure.
        let failed: { error: unknown } | undefined;
        const worker = async () => {
          while (!failed) {
            const unit = queue.shift();
            if (!unit) return;
            try { await processUnit(unit, claimed.cutoff!, shared); }
            catch (error) { failed ??= { error }; }
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
        if (failed) throw failed.error;
        if (held) break;
        // A slow clock would go on claiming the player it has just handed back.
        if (timeUp) { telemetry.stopReason = timeUp; break; }
        continue;
      }
      if (claimed.taken) continue;
      // Our own work is done: did any other job write over a pair since we last left it?
      const outputs = await store.checkOutputs();
      telemetry.otherWriterPlayers += outputs.otherWriter;
      outputsClean = outputs.otherWriter + outputs.unverified === 0;
      if (!outputsClean) continue;
      const sweep = await store.sweep(options.sweepPlayers ?? 25);
      telemetry.sweepCompared += sweep.phase === "players" ? sweep.compared ?? 0 : 0;
      telemetry.sweepMismatched += sweep.phase === "players" ? sweep.mismatched ?? 0 : 0;
      // A reconciliation first waits for the transactions that were open when it began, its own first call included.
      // Usually that is a moment. A long import keeps it waiting, and the next tick tries again.
      if (sweep.phase === "waiting" && waits < 5) { waits += 1; await new Promise((resolve) => setTimeout(resolve, 300)); continue; }
      if (!["players", "done", "changes_first"].includes(sweep.phase)) break;
    }
    if (!timeUp && now() < claimUntil) await store.prune(500);
    counts = await store.status();
  } catch (error) {
    failure = message(error);
    counts = await store.status().catch(() => begun.counts);
  } finally {
    clearTimeout(abortTimer);
  }

  describe(counts);
  telemetry.resumePosition = resume ?? (counts.runnable > 0 ? "next_claimable" : "none");
  if (held) telemetry.stopReason = held;
  // Every alarm that applies, in one reason: a killed tick is reported only once, so nothing may hide it.
  const alarms = [
    telemetry.lateSaveAcks ? `late_save_ack:${telemetry.lateSaveAcks}` : null,
    failure ? "error" : null,
    // Coverage and the two below are not tick errors, so they never trip the breaker. They are failures all the same:
    // nobody may read this day as complete, and nobody works on a failed player until somebody retries it.
    counts.coverage.status !== "complete" ? `coverage_${counts.coverage.status}` : null,
    telemetry.unitsFailedState > 0 ? `failed_units:${telemetry.unitsFailedState}` : null,
    killed,
  ].filter(Boolean);
  if (alarms.length) { outcome = "failure"; telemetry.stopReason = [...alarms, held].filter(Boolean).join(":"); }
  else if (counts.caught_up && outputsClean) { outcome = "success"; telemetry.stopReason = "caught_up"; }
  // Work a gate has held for a whole day is an alarm: some gates never open by themselves.
  else if (held && telemetry.playersProcessed === 0 && !counts.progressed_today && (counts.held_yesterday || options.lastTick) && counts.unresolved + counts.unconsumed_changes > 0) {
    outcome = "failure";
    telemetry.stopReason = `held_all_day:${held}`;
  }
  else if (held && telemetry.playersProcessed === 0) outcome = "skipped";
  else {
    outcome = "continued";
    if (telemetry.stopReason === "none") telemetry.stopReason = telemetry.deferredK1 ? "deferred_k1" : telemetry.needsApproval + telemetry.absorbedWithoutApproval ? "needs_approval" : "unresolved_units";
  }
  const after = await store.finish({ outcome, stopReason: telemetry.stopReason, error: failure, telemetry });
  describe(after);
  telemetry.stopReason = after.recorded!.stopReason;
  return { outcome: after.recorded!.outcome, error: failure, telemetry };
}
