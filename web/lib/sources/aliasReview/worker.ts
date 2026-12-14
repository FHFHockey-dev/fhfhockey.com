import { randomUUID } from "node:crypto";
import type { ReaderWitness, ReviewTarget } from "./contracts";
import { readReviewRows, ReviewError, reviewRpc } from "./dependencies";
import { prepareAliasCorrection, verifyAliasReaders } from "./readers";

type JobTarget = {
  id: string;
  decision_id: string;
  generation: number;
  attempts: number;
  correction_id: string | null;
  queue_id: string | null;
  frozen: ReviewTarget;
};
type ClaimedJob = { key: string; decision: { id: string; player_id: number; scope: string }; targets: JobTarget[] };
type TargetOutcome = { id: string; state: string; newClears: number };
type WaitingTarget = { state: string; reason: string | null; due_at: string };
type DecisionJobResult = {
  claimed: boolean;
  examined: number;
  verifiedClears: number;
  decisionId?: string;
  processedOriginals?: number;
  outcomes?: TargetOutcome[];
  waiting?: WaitingTarget[];
};

type PilotRefusal = "unauthorized" | "stale" | "duplicate" | "busy" | "unavailable";
type PilotClaim = { status: "claimed"; job: ClaimedJob } | { status: PilotRefusal };

export async function runApprovedAliasDecisionJob(db: any, approvalId: string, decisionId: string, clock = Date.now) {
  const owner = randomUUID();
  const claim = await reviewRpc<PilotClaim>(db, "alias_review_claim_pilot", {
    p_owner: owner, p_approval: approvalId, p_decision: decisionId,
  });
  if (claim?.status !== "claimed") {
    if (!claim || !["unauthorized", "stale", "duplicate", "busy", "unavailable"].includes(claim.status)) {
      throw new ReviewError(503, "The pilot dispatch result could not be verified.");
    }
    return { disposition: claim.status, claimed: false, examined: 0, verifiedClears: 0 };
  }
  const job = claim.job;
  if (job?.decision?.id !== decisionId || !Array.isArray(job.targets) || job.targets.length < 1 || job.targets.length > 2 ||
      job.targets.some(target => target.decision_id !== decisionId) ||
      new Set(job.targets.map(target => target.queue_id)).size !== job.targets.length) {
    throw new ReviewError(503, "The pilot claim did not match the approved decision.");
  }
  return { disposition: "claimed" as const, ...await processClaimedAliasDecision(db, clock, owner, job) };
}

type HistoryClaim = { status: "claimed"; job: ClaimedJob } | { status: "not_history" | "idle" };

/** Services one explicitly named archive decision. It never claims pending or pilot work. */
export async function runHistoryDecisionJob(db: any, decisionId: string, clock = Date.now) {
  const owner = randomUUID();
  const claim = await reviewRpc<HistoryClaim>(db, "alias_review_claim_history", { p_owner: owner, p_decision: decisionId });
  if (claim?.status !== "claimed") {
    if (claim?.status !== "not_history" && claim?.status !== "idle") {
      throw new ReviewError(503, "The historical claim result could not be verified.");
    }
    return { disposition: claim.status, claimed: false, decisionId, examined: 0, verifiedClears: 0 };
  }
  return { disposition: "claimed" as const, ...await processClaimedAliasDecision(db, clock, owner, claim.job, decisionId) };
}

export async function runAliasDecisionJob(db: any, clock = Date.now): Promise<DecisionJobResult> {
  const owner = randomUUID();
  const job = await reviewRpc<ClaimedJob | null>(db, "alias_review_claim_pending", { p_owner: owner });
  if (!job) {
    const waiting = await reviewRpc<WaitingTarget[]>(db, "alias_review_pending_waiting", {});
    return { claimed: false, examined: 0, verifiedClears: 0, waiting };
  }
  return processClaimedAliasDecision(db, clock, owner, job);
}

async function processClaimedAliasDecision(db: any, clock: () => number, owner: string, job: ClaimedJob, historyDecision?: string) {
  if (historyDecision !== undefined) {
    if (job?.decision?.id !== historyDecision || job.decision.scope !== "history" || job.key !== `alias-decision:${historyDecision}` ||
      !Array.isArray(job.targets) || job.targets.some(target => target.decision_id !== historyDecision || target.queue_id !== null ||
        target.frozen.queueId != null)) {
      throw new ReviewError(409, "The historical claim contains work outside the approved archive decision.");
    }
  } else if (job.decision.scope !== "pending" || job.key !== `alias-decision:${job.decision.id}` ||
    job.targets.some(target => !target.queue_id || target.frozen.queueId !== target.queue_id)) {
    throw new ReviewError(409, "The replay claim contains work outside the pending queue.");
  }
  const deadline = clock() + 20_000;
  const processedOriginals = new Set<string>();
  const outcomes: TargetOutcome[] = [];
  try {
    for (const candidate of job.targets) {
      if (clock() >= deadline) break;
      const original = candidate.frozen.original;
      const sourceKey = original && [original.family, original.originalId, original.revision].join(":");
      if (!candidate.correction_id && sourceKey && !processedOriginals.has(sourceKey) && processedOriginals.size >= 2)
        continue;
      const fence = { p_id: candidate.id, p_generation: candidate.generation, p_owner: owner };
      const target = await reviewRpc<JobTarget | null>(db, "alias_review_attempt", fence);
      if (!target) continue;
      let state = "awaiting",
        reason = "Awaiting verification";
      let witnesses: ReaderWitness[] = [];
      try {
        let correctionId = target.correction_id;
        if (!correctionId) {
          if (sourceKey) processedOriginals.add(sourceKey);
          const prepared = await prepareAliasCorrection(db, target.frozen, job.decision.player_id);
          if (clock() >= deadline)
            throw new ReviewError(
              503,
              "Invocation deadline reached before correction; the target remains queued for retry.",
            );
          const receipt = await reviewRpc<{ correctionId: string }>(db, "alias_review_correct", {
            ...fence,
            p_effects: prepared.effects,
          });
          correctionId = receipt.correctionId;
        }
        if (clock() >= deadline)
          throw new ReviewError(503, "Correction stored; reader verification is due on the next invocation.");
        const frontiers = await Promise.all(
          target.frozen.readers
            .filter((r) => r.expected.after != null)
            .map(async (r) => ({
              key: r.key,
              surface: r.surface,
              guard: (
                await readReviewRows(db, {
                  table: "player_alias_review_reader_editions",
                  where: { reader_key: r.key, surface: r.surface },
                  columns: [
                    "correction_id",
                    "reader_key",
                    "surface",
                    "before",
                    "after",
                    "supersedes_correction_id",
                    "created_at",
                  ],
                })
              ).guard,
            })),
        );
        witnesses = await verifyAliasReaders(db, target.frozen, correctionId, job.decision.player_id);
        for (const witness of witnesses) {
          witness.guards = frontiers
            .filter((v) => v.key === witness.key && v.surface === witness.surface)
            .map((v) => v.guard);
        }
        if (clock() >= deadline)
          throw new ReviewError(503, "Reader response arrived after the deadline; reverify the stored correction.");
        const conflict = witnesses.find((w) => w.state === "conflict");
        const stale = witnesses.find((w) => w.state === "stale");
        if (conflict) {
          state = "conflict";
          reason = "Conflict — reader changed";
        } else if (stale) reason = "Awaiting verification — reader stale";
        else if (witnesses.some((w) => w.state !== "verified")) reason = "Awaiting verification — reader unavailable";
        else if (witnesses.length) {
          state = "verified";
          reason = target.frozen.readers.some((r) => r.outcome === "withheld")
            ? "Identity verified · publication withheld"
            : target.frozen.readers.every((r) => r.outcome === "not_applicable")
              ? "Identity verified · no applicable reader"
              : "Verified clear";
        }
      } catch (error) {
        state = error instanceof ReviewError && error.status === 409 ? "conflict" : "deferred";
        reason = error instanceof Error ? error.message : "Stored input or reader unavailable.";
      }
      const result = await reviewRpc<{ state: string; newClears: number }>(db, "alias_review_finish_target", {
        ...fence,
        p_state: state,
        p_reason: reason,
        p_witness: witnesses,
      });
      outcomes.push({ id: target.id, ...result });
    }
  } finally {
    await reviewRpc(db, "alias_review_finish_job", { p_key: job.key, p_owner: owner });
  }
  return {
    claimed: true,
    decisionId: job.decision.id,
    examined: outcomes.length,
    processedOriginals: processedOriginals.size,
    verifiedClears: outcomes.reduce((n, o) => n + o.newClears, 0),
    outcomes,
  };
}
