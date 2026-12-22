// FR-9: the same math as the daily pipeline. This calls the producer's own `main` in its dry-run mode, which reports the
// exact rows its writer would have sent, and writes nothing. No rolling metric is computed here.
import type { PairRow } from "./contract";

type Producer = typeof import("lib/supabase/Upserts/fetchRollingPlayerAverages");
export class ComputeDeadlineError extends Error {}
export class PlayerIdentityError extends Error {}

export type ComputedPlayer = { metrics: PairRow[]; support: PairRow[] };

export async function computePlayerRows(producer: Pick<Producer, "main">, request: {
  playerId: number; season: number; startDate: string; endDate: string; deadlineAt: number;
}): Promise<ComputedPlayer> {
  const metrics: PairRow[] = [];
  const support: PairRow[] = [];
  const summary = await producer.main({
    playerId: request.playerId, season: request.season, startDate: request.startDate, endDate: request.endDate,
    skipDiagnostics: true, dryRunUpsert: true, abortInFlightAtMs: request.deadlineAt, stopClaimingPlayersAtMs: request.deadlineAt,
    dryRunBatchObserver: (batch) => {
      metrics.push(...batch.rankingRows);
      support.push(...(batch.supportRows as unknown as PairRow[]));
    },
  });
  const refused = summary.identityRefusals?.[0];
  if (refused) throw new PlayerIdentityError(`Player ${refused.playerId} ${refused.gameDate}: ${refused.reason}`);
  if (summary.stoppedReason !== "complete" || summary.abandonedPlayerCount) throw new ComputeDeadlineError("The recompute reached the tick's deadline.");
  if (metrics.length !== support.length) throw new Error(`The producer returned ${metrics.length} metrics rows and ${support.length} support rows.`);
  return { metrics, support };
}

export type PairChunk = ComputedPlayer & { through: string };

/** Whole dates only, so progress is always a date boundary. The last chunk runs to the cutoff to cover later orphans. */
export function chunkByDate(rows: ComputedPlayer, cutoff: string, maxPairs: number): PairChunk[] {
  const byDate = new Map<string, ComputedPlayer>();
  const add = (kind: "metrics" | "support", row: PairRow) => {
    const date = String(row.game_date);
    const bucket = byDate.get(date) ?? { metrics: [], support: [] };
    bucket[kind].push(row);
    byDate.set(date, bucket);
  };
  rows.metrics.forEach((row) => add("metrics", row));
  rows.support.forEach((row) => add("support", row));
  const chunks: PairChunk[] = [];
  let current: PairChunk = { metrics: [], support: [], through: cutoff };
  for (const date of [...byDate.keys()].sort()) {
    const bucket = byDate.get(date)!;
    if (current.metrics.length && current.metrics.length + bucket.metrics.length > maxPairs) {
      chunks.push(current);
      current = { metrics: [], support: [], through: cutoff };
    }
    current.metrics.push(...bucket.metrics);
    current.support.push(...bucket.support);
    current.through = date;
  }
  chunks.push({ ...current, through: cutoff });
  return chunks;
}
