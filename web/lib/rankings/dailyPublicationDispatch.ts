import { prepareDailyRankingPair, publishDailyRankingPair } from "./dailyRankingPair";
import { createDailyPublicationClients } from "./dailyPublicationClient";
import { DAILY_RANKINGS_SEASON, dailyPublicationWindow } from "./dailyPublicationPolicy";
import {
  claimManualRankingPair, claimRankingDispatch, latestRankingPublicationCutoff, readAtomicRankingPairState,
  recordRankingDispatch, type AtomicRankingPairState, type RankingDispatchClaim,
} from "./publicationDispatchLedger";
import { readRankingPublicationReadiness, type RankingPublicationReadiness } from "./publicationReadiness";

type Clients = ReturnType<typeof createDailyPublicationClients>;

// No claim without the atomic pair: an absent pair is a hold, an unreadable answer a failure (503).
function atomicPairRefusal(date: string, state: Exclude<AtomicRankingPairState, "ready">) {
  return state === "absent"
    ? { status: "blocked", date, reason: "atomic_pair_absent" } as const
    : { status: "failed", date, reason: "atomic_pair_check_failed" } as const;
}

export async function runDailyRankingPublication() {
  const started = Date.now();
  const mode = process.env.RANKINGS_DAILY_PUBLICATION;
  const window = dailyPublicationWindow(mode, new Date(started));
  if (window.status !== "open" && window.status !== "late") return window;
  if (window.status === "late" && window.deadline - started <= 5000) {
    return { status: "blocked", date: window.target, reason: "late_dispatch" };
  }
  const releaseSha = process.env.VERCEL_GIT_COMMIT_SHA;
  if (mode !== "daily" && (!releaseSha || !/^[0-9a-f]{40}$/.test(releaseSha) ||
      releaseSha !== process.env.RANKINGS_DAILY_PUBLICATION_RELEASE)) {
    return { status: "blocked", date: window.target, reason: "unapproved_release" };
  }
  const clients = createDailyPublicationClients(window.deadline);
  const season = DAILY_RANKINGS_SEASON;
  const date = window.target;
  const pair = await readAtomicRankingPairState(clients.work);
  if (pair !== "ready") return atomicPairRefusal(date, pair);
  const claim = await claimRankingDispatch(clients.work, { season, date });
  return runClaimedRankingPair({
    clients, season, date, claim, started, late: window.status === "late",
    evidence: { releaseSha, mode },
  });
}

// Manual catch-up of one date: the same readiness, build, staging and atomic
// five-marker publish as K1, under a protected manual_pair claim. Its only
// trigger is the one-time re-baseline route (runRebaselineRankingPairCatchUp).
export async function runManualRankingPairCatchUp(args: {
  date: string; deadline: number; beforePublish?: (client: Clients["work"]) => Promise<string | null>;
}) {
  const started = Date.now();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date)) throw new Error("Manual Rankings pair date must be YYYY-MM-DD.");
  const clients = createDailyPublicationClients(args.deadline);
  const season = DAILY_RANKINGS_SEASON;
  const pair = await readAtomicRankingPairState(clients.work);
  if (pair !== "ready") return atomicPairRefusal(args.date, pair);
  const claim = await claimManualRankingPair(clients.work, { season, date: args.date });
  return runClaimedRankingPair({
    clients, season, date: args.date, claim, started, late: false, evidence: { mode: "manual_pair" },
    beforePublish: args.beforePublish,
  });
}

// K1 one-time re-baseline (A-R5). The only caller of the manual catch-up: it
// runs for the cutoff recorded in ranking_readiness_rebaseline (migration
// 20261207090000, inserted by A-R4 only once readiness is ready) and only while
// that row's served date is still the live cutoff. Publishing moves the served
// date and the A-R7 rollback drops the table, so the trigger cannot fire twice.
export const K1_REBASELINE_LAST_SERVED = "2026-11-19";

type RebaselineRow = { season_id: number; last_served: string; cutoff: string; verified_fingerprint: string };
type InputCheck = { status?: unknown; fingerprint?: unknown };
// Tables and functions of the one-time migration are not in the generated types.
type UntypedClient = {
  from(table: "ranking_readiness_rebaseline"): {
    select(columns: string): { eq(column: string, value: number): {
      maybeSingle(): PromiseLike<{ data: RebaselineRow | null; error: { code?: string; message: string } | null }> } };
  };
  rpc(name: "read_k1_rebaseline_input_check", args: { p_cutoff: string }):
    PromiseLike<{ data: InputCheck | null; error: { message: string } | null }>;
  rpc(name: "k1_rebaseline_hold_open", args: { p_season: number; p_date: string }):
    PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

// TJ's hard stop (Q2): stale or inconclusive upstream evidence for any consumed row, or consumed rows
// that differ from the ones G-R2 verified and A-R4 recorded, holds publication.
async function rebaselineInputsDrift(client: unknown, date: string, verified: string): Promise<string | null> {
  const { data, error } = await (client as UntypedClient).rpc("read_k1_rebaseline_input_check", { p_cutoff: date });
  if (error || !data) return "input_check_unavailable";
  if (data.status === "stale") return "stale_inputs";
  if (data.status !== "clean") return "inconclusive_inputs";
  return data.fingerprint === verified ? null : "inputs_drifted_after_verification";
}

export async function runRebaselineRankingPairCatchUp(args: { date: string; deadline: number }) {
  const date = args.date;
  const ms = Date.parse(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) {
    return { status: "blocked", date, reason: "invalid_date" } as const;
  }
  const season = DAILY_RANKINGS_SEASON;
  const clients = createDailyPublicationClients(args.deadline);
  const { data, error } = await (clients.work as unknown as UntypedClient).from("ranking_readiness_rebaseline")
    .select("season_id,last_served,cutoff,verified_fingerprint").eq("season_id", season).maybeSingle();
  if (error) {
    // Absent table: never applied, or retired by the A-R7 rollback.
    const absent = error.code === "42P01" || error.code === "PGRST205";
    return { status: absent ? "blocked" : "failed", date, reason: absent ? "rebaseline_not_recorded" : "authorization_read_failed" } as const;
  }
  if (!data) return { status: "blocked", date, reason: "rebaseline_not_recorded" } as const;
  if (data.last_served !== K1_REBASELINE_LAST_SERVED || data.cutoff !== date) {
    return { status: "blocked", date, reason: "date_not_authorized" } as const;
  }
  const served = await latestRankingPublicationCutoff(clients.work, season);
  if (served !== K1_REBASELINE_LAST_SERVED) return { status: "blocked", date, reason: "served_cutoff_moved" } as const;
  // A blocked attempt for this date is terminal until a new G-R2 and A-R4 record repaired inputs. The
  // database refuses the claim too (migration 20261207090000); this answers it as a hold, not a failure.
  const held = await (clients.work as unknown as UntypedClient).rpc("k1_rebaseline_hold_open", { p_season: season, p_date: date });
  if (held.error || typeof held.data !== "boolean") return { status: "blocked", date, reason: "hold_check_unavailable" } as const;
  if (held.data) return { status: "blocked", date, reason: "held_pending_reverification" } as const;
  const drift = await rebaselineInputsDrift(clients.work, date, data.verified_fingerprint);
  if (drift) return { status: "blocked", date, reason: drift } as const;
  // Checked again after the build, immediately before the publication write.
  return runManualRankingPairCatchUp({
    date, deadline: args.deadline,
    beforePublish: (client) => rebaselineInputsDrift(client, date, data.verified_fingerprint),
  });
}

async function runClaimedRankingPair(args: {
  clients: Clients; season: number; date: string; claim: RankingDispatchClaim; started: number;
  late: boolean; evidence: Record<string, unknown>;
  beforePublish?: (client: Clients["work"]) => Promise<string | null>;
}) {
  const { clients, season, date, claim, started } = args;
  if (claim.outcome !== "claimed" || !claim.id) {
    return { status: claim.outcome, date, id: claim.id, reason: claim.reason };
  }
  const id = claim.id;
  let stage = "admission";
  let publishing = false;
  let evidence: Record<string, unknown> = { priorCutoff: claim.priorCutoff, ...args.evidence };

  async function finish(status: "blocked" | "complete" | "ambiguous" | "failed", reason?: string) {
    await recordRankingDispatch(clients.terminal, {
      id, stage, status, reason,
      evidence: { ...evidence, elapsedMs: Date.now() - started, dbRequestsBeforeReceipt: clients.requestCount() },
    });
    return { status, id, date, reason };
  }

  function unready(result: Exclude<RankingPublicationReadiness, { status: "ready" }>) {
    if (result.status === "no_slate") return finish("blocked", "no_slate");
    evidence.readinessDetails = result.details;
    const failed = result.reason === "readiness_read_failed" || result.reason === "invalid_readiness_receipt";
    return finish(failed ? "failed" : "blocked", result.reason);
  }

  try {
    if (args.late) return finish("blocked", "late_dispatch");
    if (!claim.priorCutoff) return finish("blocked", "missing_previous_marked_pair");
    if (claim.priorCutoff >= date) return finish("blocked", "already_served");
    const input = { client: clients.work, season, lastServedDate: claim.priorCutoff, cutoffDate: date };
    const readiness = await readRankingPublicationReadiness(input);
    if (readiness.status !== "ready") return unready(readiness);
    evidence = {
      ...evidence, readyAt: readiness.readyAt, sourceDigest: readiness.sourceDigest,
      cohortCount: readiness.expectedPlayerIds.length,
    };
    stage = "building";
    await recordRankingDispatch(clients.work, { id, stage, status: "running", evidence });
    const pair = await prepareDailyRankingPair(clients.work, season, readiness);
    // Both outputs are prepared in memory. A correction or restarted upstream job
    // during the build invalidates this dispatch before its first publication write.
    const checked = await readRankingPublicationReadiness(input);
    if (checked.status !== "ready") return unready(checked);
    if (checked.sourceDigest !== readiness.sourceDigest) return finish("blocked", "source_revision_changed");
    const drift = await args.beforePublish?.(clients.work);
    if (drift) return finish("blocked", drift);
    evidence.expectedRankingRows = pair.expectedRankingRows;
    stage = "publishing";
    await recordRankingDispatch(clients.work, { id, stage, status: "running", evidence });
    publishing = true;
    const result = await publishDailyRankingPair(clients.work, pair, id);
    stage = "readback";
    const durable = await latestRankingPublicationCutoff(clients.work, season);
    if (durable !== date) throw new Error("The verified five-marker cutoff differs from the target.");
    evidence = { ...evidence, durableCutoff: durable, rankingRows: result.rankings.dbWrittenRows,
      compositeRows: result.composites.dbWrittenRows, windows: result.rankings.windows,
      publishToken: result.pair.publishToken };
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 600) : "Rankings dispatch failed.";
    return finish(publishing ? "ambiguous" : "failed", reason);
  }
  return finish("complete");
}
