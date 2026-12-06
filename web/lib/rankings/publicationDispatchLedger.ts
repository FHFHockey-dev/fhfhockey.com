import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "lib/supabase/database-generated.types";
import { DAILY_RANKINGS_SEASON, rankingCadenceEnabled } from "./dailyPublicationPolicy";

type Client = SupabaseClient<Database>;
type Mode = "scheduled" | "manual_rankings" | "manual_composites" | "manual_pair";
type Status = "running" | "complete" | "blocked" | "failed" | "ambiguous";

export type RankingDispatchClaim = {
  outcome: "claimed" | "busy" | "duplicate" | "protected";
  id: string | null;
  priorCutoff: string | null;
  reason?: string | null;
};
export class RankingDispatchConflict extends Error {}

// The migration's RPCs are intentionally absent from the generated hosted schema
// until deployment. Keep the untyped boundary here and validate the claim receipt.
async function rpc(client: Client, name: string, args: Record<string, unknown>): Promise<unknown> {
  const dispatch = client as unknown as {
    rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  };
  const result = await dispatch.rpc(name, args);
  if (result.error) throw new Error(`Rankings ledger ${name}: ${result.error.message}`);
  return result.data;
}

async function claim(client: Client, args: {
  season: number; date: string; mode: Mode; protect: boolean; dates: (string | null)[];
}): Promise<RankingDispatchClaim> {
  const result = await rpc(client, "claim_ranking_publication_dispatch", {
    p_season: args.season, p_date: args.date, p_mode: args.mode, p_protect: args.protect,
    p_write_dates: args.dates,
  }) as RankingDispatchClaim | null;
  if (!result || !["claimed","busy","duplicate","protected"].includes(result.outcome) ||
      (result.outcome === "claimed" && !result.id) ||
      (result.priorCutoff !== null && typeof result.priorCutoff !== "string")) {
    throw new Error("Invalid Rankings ledger claim receipt.");
  }
  return result;
}

// Whether the atomic pair (migration 20261201150000) is live. Read before any pair claim, so an application
// released ahead of that migration, or left in place after its rollback, refuses without a ledger row and
// never reaches freeze_ranking_pair with a running claim. ranking_pair_stages is created and dropped with
// freeze_ranking_pair (the seal-only rollback keeps both). Only a successful read answers "ready"; an absent
// table is "absent"; any other error, a throw or an unexpected answer is "unreadable". Neither opens the path.
export type AtomicRankingPairState = "ready" | "absent" | "unreadable";
export async function readAtomicRankingPairState(client: Client): Promise<AtomicRankingPairState> {
  try {
    const stages = client as unknown as { from(table: "ranking_pair_stages"): { select(columns: string): {
      limit(count: number): PromiseLike<{ data: unknown; error: { code?: string } | null }> } } };
    const { data, error } = await stages.from("ranking_pair_stages").select("dispatch_id").limit(1);
    if (error) return error.code === "42P01" || error.code === "PGRST205" ? "absent" : "unreadable";
    return Array.isArray(data) ? "ready" : "unreadable";
  } catch {
    return "unreadable";
  }
}

export function claimRankingDispatch(client: Client, args: { season: number; date: string }) {
  return claim(client, { ...args, mode: "scheduled", protect: true, dates: [args.date] });
}

// Manual catch-up of one paired date through the same atomic path as K1. Always
// protected: the date must be newer than the served cutoff and never scheduled.
export function claimManualRankingPair(client: Client, args: { season: number; date: string }) {
  return claim(client, { ...args, mode: "manual_pair", protect: true, dates: [args.date] });
}

// Private staging for the atomic pair. None of these touch public
// ranking_publications; only publish_ranking_pair creates or changes the five
// public markers, in one transaction.
export type RankingPairStage = { dispatchId: string };

export async function freezeRankingPair(client: Client, args: {
  id: string; playerIds: readonly number[]; metricKeys: readonly string[];
}): Promise<void> {
  const data = await rpc(client, "freeze_ranking_pair", {
    p_dispatch: args.id, p_player_ids: args.playerIds, p_metric_keys: args.metricKeys,
  }) as { cohort?: unknown; metrics?: unknown } | null;
  if (data?.cohort !== args.playerIds.length || data?.metrics !== args.metricKeys.length) {
    throw new Error("Invalid atomic Rankings pair freeze receipt.");
  }
}

export type RankingPairStageReceipt = {
  surface: "entity_metric_rankings" | "skater_composite_ratings";
  windowType: string; windowSize: number; methodologyVersion: string; metricSet: readonly string[];
  expectedRows: number; dbWrittenRows: number | null; expectedEntities: number; writtenEntities: number;
};

export async function recordRankingPairStageReceipt(
  client: Client, stage: RankingPairStage, receipt: RankingPairStageReceipt,
): Promise<void> {
  await rpc(client, "stage_ranking_pair_receipt", {
    p_dispatch: stage.dispatchId, p_surface: receipt.surface, p_window_type: receipt.windowType,
    p_window_size: receipt.windowSize, p_methodology_version: receipt.methodologyVersion,
    p_metric_set: receipt.metricSet, p_expected_rows: receipt.expectedRows,
    p_db_written_rows: receipt.dbWrittenRows, p_expected_entities: receipt.expectedEntities,
    p_written_entities: receipt.writtenEntities,
  });
}

export type RankingPairPublication = {
  published: string; priorCutoff: string; publishToken: string; cohort: number; metrics: number;
  rankingRows: Record<string, number>; compositeRows: number;
};

// One RPC = one transaction: the five public markers are created or changed
// together or not at all, from the frozen scope, five staging receipts and the
// physical rows, after the database rechecks the claim and served cutoff.
export async function publishRankingPair(client: Client, args: {
  id: string; season: number; date: string; cohort: number; metrics: number;
}): Promise<RankingPairPublication> {
  const data = await rpc(client, "publish_ranking_pair", {
    p_dispatch: args.id, p_season: args.season, p_date: args.date,
  }) as RankingPairPublication | null;
  if (!data || data.published !== args.date || data.cohort !== args.cohort ||
      data.metrics !== args.metrics || data.compositeRows !== args.cohort || typeof data.publishToken !== "string") {
    throw new Error("Invalid atomic Rankings pair receipt.");
  }
  return data;
}

export async function latestRankingPublicationCutoff(client: Client, season: number, through?: string | null): Promise<string | null> {
  const data = await rpc(client, "latest_ranking_publication_cutoff", { p_season: season, p_through: through ?? null });
  if (data !== null && typeof data !== "string") throw new Error("Invalid Rankings ledger cutoff.");
  return data;
}

export async function recordRankingDispatch(client: Client, args: {
  id: string; stage: string; status: Status; reason?: string | null; evidence?: Record<string, unknown>;
}): Promise<void> {
  await rpc(client, "record_ranking_publication_dispatch", {
    p_id: args.id, p_stage: args.stage, p_status: args.status,
    p_reason: args.reason ?? null, p_evidence: args.evidence ?? {},
  });
}

type ManualReceipt = {
  marked: boolean; complete?: boolean; status?: string; rowsUpserted: number; dbWrittenRows: number | null;
};

export async function withManualRankingDispatch<T extends ManualReceipt>(
  client: Client,
  args: {
    mode: Exclude<Mode, "scheduled" | "manual_pair">;
    season: number;
    strength: string;
    touchesPublishedScope: boolean;
    // Writes a 5v5 all-skater paired window (season/last 5/10/20 Rankings or
    // season composites). Those rows and markers belong to the atomic pair path.
    touchesPairedScope?: boolean;
    dates: (string | null)[];
    knownPrewriteFailure?: (error: unknown) => boolean;
  },
  publish: () => Promise<T>,
): Promise<T> {
  if (args.season === DAILY_RANKINGS_SEASON && args.strength === "5v5" && args.touchesPairedScope) {
    throw new RankingDispatchConflict(
      "Paired 5v5 all-skater windows publish only through the atomic pair path (K1 or manual pair catch-up).",
    );
  }
  // Only the 2026-27 5v5 writers can touch the scheduled pair. This includes
  // custom/unmarked requests because the row primary keys omit sample floors.
  if (args.season !== DAILY_RANKINGS_SEASON || args.strength !== "5v5") return publish();
  const dates = [...new Set(args.dates.map(date => date ?? null))];
  const date = dates.filter((d): d is string => d !== null).sort().at(-1) ?? new Date().toISOString().slice(0,10);
  const lock = await claim(client, {
    season: args.season, date, mode: args.mode,
    protect: args.touchesPublishedScope && rankingCadenceEnabled(process.env.RANKINGS_DAILY_PUBLICATION), dates,
  });
  if (lock.outcome !== "claimed" || !lock.id) {
    throw new RankingDispatchConflict(lock.reason ?? `Rankings dispatch is ${lock.outcome}.`);
  }
  const id = lock.id;
  let result: T;
  try {
    result = await publish();
  } catch (error) {
    await recordRankingDispatch(client, {
      id, stage: args.mode, status: args.knownPrewriteFailure?.(error) ? "blocked" : "ambiguous",
      reason: error instanceof Error ? error.message : "Manual publication failed.",
    });
    throw error;
  }
  const incomplete = result.dbWrittenRows !== result.rowsUpserted ||
    (result.marked && (result.complete === false || result.status === "writing"));
  await recordRankingDispatch(client, {
    id, stage: args.mode, status: incomplete ? "ambiguous" : "complete",
    reason: incomplete ? "Incomplete manual publication needs reconciliation." : null,
    evidence: { dates, rowsUpserted: result.rowsUpserted, dbWrittenRows: result.dbWrittenRows },
  });
  return result;
}
