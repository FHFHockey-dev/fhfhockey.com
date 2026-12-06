import { randomUUID } from "node:crypto";
import type {
  IdentityProof,
  ReviewActor,
  ReviewMode,
  ReviewPreviewRequest,
  ReviewQueueRow,
  ReviewTarget,
  ReusableRule,
} from "./contracts";
import { createAliasIdentityQualifier } from "./identity";
import { declareAliasReaders, prepareAliasCorrection } from "./readers";
import { readReviewRows, ReviewError, reviewRpc } from "./dependencies";
import { aliasHistoryReviewEnabled, pendingReleaseScopeMessage } from "./flags";
import { prepareArchiveTargets } from "./history";

export { groupedAliasReviewEnabled } from "./flags";
// History decisions and drafts open only when the separately released history scope is enabled.
const scopeAvailable = (scope: unknown) => scope === "pending" || (scope === "history" && aliasHistoryReviewEnabled());
export const validReviewId = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);
export type QueuePage = { items: any[]; snapshot: string; total: number; nextOffset: number | null };
type Draft = { id: string; actor: ReviewActor; request: ReviewPreviewRequest; manifest: any; expires_at: string };

export function queuePage(
  db: any,
  view: string,
  name: string | null,
  snapshot: string | null,
  offset: number,
  limit: number,
  id?: string,
  originalId?: string,
) {
  return reviewRpc<QueuePage>(db, "alias_review_queue_page", {
    p_view: view,
    p_name: name,
    p_snapshot: snapshot,
    p_offset: offset,
    p_limit: limit,
    p_queue_id: id ?? null,
    p_original: originalId ?? null,
  });
}
export async function readDecision(db: any, actor: ReviewActor, id: string) {
  const { data: decision, error } = await db
    .from("player_alias_review_decisions")
    .select("id,actor,scope,mode,player_id,alias_id,supersedes,created_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!decision || (actor.kind === "link" && (decision.actor.kind !== "link" || decision.actor.id !== actor.id)))
    throw new ReviewError(404, "Decision not found.");
  if (!scopeAvailable(decision.scope)) throw new ReviewError(409, pendingReleaseScopeMessage);
  const fetchAll = async (table: string, columns: string, order: string) => {
    const rows: any[] = [];
    for (let start = 0; ; start += 200) {
      const r = await db
        .from(table)
        .select(columns)
        .eq("decision_id", id)
        .order(order)
        .range(start, start + 199);
      if (r.error || !Array.isArray(r.data)) throw new ReviewError(503, "Decision milestones unavailable.");
      rows.push(...r.data);
      if (r.data.length < 200) return rows;
    }
  };
  const [targets, events] = await Promise.all([
    fetchAll(
      "player_alias_review_targets",
      "id,queue_id,target_key,state,reason,correction_id,generation,attempts,due_at,serviced_at",
      "id",
    ),
    fetchAll("player_alias_review_events", "effect_key,kind,queue_id,target_id,at,data", "effect_key"),
  ]);
  const ordered = events.sort((a, b) => a.at.localeCompare(b.at));
  if (actor.kind === "link") {
    return {
      decision: {
        id: decision.id,
        scope: decision.scope,
        mode: decision.mode,
        player_id: decision.player_id,
        created_at: decision.created_at,
      },
      targets,
      events: ordered.map((e) => ({
        kind: e.kind,
        at: e.at,
        target_id: e.target_id,
        data: {
          readers: e.data?.readers?.map((w: any) => ({ surface: w.surface, state: w.state, changes: w.changes })),
        },
      })),
    };
  }
  return { decision, targets, events: ordered };
}

function present(draft: Draft, actor: ReviewActor) {
  const m = draft.manifest;
  if (!m.complete) return { pendingPreview: { id: draft.id, nextOffset: m.processed ?? 0, total: m.total } };
  const targets: ReviewTarget[] = m.targets;
  return {
    preview: {
      id: draft.id,
      idempotencyKey: m.idempotencyKey,
      snapshot: m.snapshot,
      mode: draft.request.mode,
      scope: draft.request.scope,
      playerId: draft.request.playerId ?? null,
      total: m.total,
      counts: m.counts,
      expiresAt: draft.expires_at,
      targetOffset: m.targetOffset ?? 0,
      nextTargetOffset: m.nextTargetOffset ?? null,
      existingRule: m.reusable?.existing ?? null,
      reusable: m.reusable ? { ...m.reusable, guards: [] } : null,
      targets: targets.map((t) => ({
        ...t,
        guards: [],
        readers: t.readers.map((r) => ({
          surface: r.surface,
          outcome: r.outcome,
          key: r.key,
          policy: r.policy,
          ...(actor.kind === "admin" ? { expected: r.expected } : {}),
          guards: [],
        })),
      })),
    },
  };
}
async function loadDraft(db: any, id: string, actor: ReviewActor, offset = 0, limit = 50): Promise<Draft> {
  const data = await reviewRpc<Draft | null>(db, "alias_review_preview_page", {
    p_id: id,
    p_actor: actor,
    p_offset: offset,
    p_limit: limit,
  });
  if (!data || data.actor.kind !== actor.kind || data.actor.id !== actor.id)
    throw new ReviewError(404, "Preview not found.");
  if (!scopeAvailable(data.request.scope)) throw new ReviewError(409, pendingReleaseScopeMessage);
  if (Date.parse(data.expires_at) <= Date.now()) throw new ReviewError(409, "Preview expired. Start a fresh preview.");
  return data;
}

export async function readReviewPreview(db: any, actor: ReviewActor, id: string, offset = 0, limit = 50) {
  return present(await loadDraft(db, id, actor, offset, limit), actor);
}

function targetFor(row: ReviewQueueRow, proof: IdentityProof): ReviewTarget {
  return {
    key: row.id,
    queueId: row.id,
    revision: row.updated_at,
    original: proof.original,
    guards: proof.guards,
    classification: proof.classification,
    reason: proof.reason,
    teamId: proof.teamId,
    role: proof.role,
    readers: [],
  };
}

export async function continueReviewPreview(db: any, actor: ReviewActor, id: string, initial?: Draft) {
  const draft = initial ?? (await loadDraft(db, id, actor));
  const m = draft.manifest;
  const req = draft.request;
  if (m.complete) return present(draft, actor);
  const offset = m.processed ?? 0;
  let targets: ReviewTarget[] = [];
  let rule: ReusableRule | null = null;
  if (req.mode === "undo") {
    targets = await reviewRpc<ReviewTarget[]>(db, "alias_review_undo_targets", {
      p_decision: req.decisionId,
      p_offset: offset,
      p_limit: 50,
    });
    for (const t of targets as (ReviewTarget & { priorCorrection?: string })[]) {
      if (t.classification !== "eligible" || !t.priorCorrection) continue;
      try {
        for (const r of t.readers) {
          if (!r.expected.after) continue;
          const { guard } = await readReviewRows(db, {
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
          });
          t.guards.push(guard);
        }
        await prepareAliasCorrection(db, t, req.playerId!);
      } catch (error) {
        t.classification = "held";
        t.reason = error instanceof Error ? error.message : "The original reader effect could not be verified.";
      }
    }
  } else if (req.scope === "history") {
    targets = await prepareArchiveTargets(db, req.references!.slice(offset, offset + 50), req.playerId!, req.spelling!);
  } else {
    const exact = ["mention", "ignore", "defer", "save", "replace"].includes(req.mode);
    const page = await queuePage(
      db,
      exact ? "mention" : "mentions",
      exact ? null : req.spelling!,
      m.snapshot,
      offset,
      50,
      exact ? req.queueId : undefined,
    );
    if (page.total !== m.total || (offset < m.total && !page.items.length))
      throw new ReviewError(409, "The queue snapshot could not be fully enumerated.");
    const qualify = createAliasIdentityQualifier(db);
    for (const row of page.items) {
      if (req.mode === "ignore" || req.mode === "defer") {
        targets.push({
          key: row.id,
          queueId: row.id,
          revision: row.updated_at,
          classification: row.open ? "eligible" : "unchanged",
          reason: req.reason || "Left open",
          original: null,
          teamId: null,
          role: null,
          guards: [],
          readers: [],
        });
        continue;
      }
      const proof = await qualify(row, req.playerId!);
      const target = targetFor(row, proof);
      if (
        !row.open &&
        !(
          actor.kind === "admin" &&
          req.mode === "mention" &&
          req.reason?.trim() &&
          row.disposition === "legacy_resolved"
        )
      ) {
        target.classification = "unchanged";
        target.reason = "This mention is closed. Its recorded disposition is read-only.";
      }
      if (row.outstanding) {
        if (
          actor.kind === "admin" &&
          req.mode === "mention" &&
          req.reason &&
          ["exhausted", "conflict"].includes(row.outstanding.state)
        ) {
          target.supersedesTarget = row.outstanding;
        } else {
          target.classification = "unchanged";
          target.reason = row.outstanding.reason || "A decision is awaiting verification.";
        }
      }
      if (target.classification === "eligible" && target.original && req.mode !== "save" && req.mode !== "replace") {
        try {
          target.readers = await declareAliasReaders(db, target.original, req.playerId!);
        } catch (error) {
          target.classification = "unavailable";
          target.reason = error instanceof Error ? error.message : "Reader contract incomplete.";
        }
      }
      if (proof.reusable && req.queueId === row.id) {
        rule = proof.reusable;
        const prior = await readReviewRows(db, {
          table: "lineup_player_name_aliases",
          where: { normalized_alias: rule.normalized, player_id: rule.playerId },
          columns: ["id", "team_id", "position_group", "source", "updated_at"],
        });
        rule.guards = [...rule.guards, prior.guard];
        const active = prior.rows.find((p) => p.source !== "grouped_review_retired");
        if (active)
          rule.existing = {
            aliasId: active.id,
            teamId: active.team_id,
            positionGroup: active.position_group,
            source: active.source,
            updatedAt: active.updated_at,
          };
      }
      targets.push(target);
    }
  }
  draft.manifest = await reviewRpc(db, "alias_review_append_preview", {
    p_id: id,
    p_actor: actor,
    p_offset: offset,
    p_page: targets,
    p_total: m.total,
    p_rule: rule,
  });
  return draft.manifest.complete ? readReviewPreview(db, actor, id) : present(draft, actor);
}

export async function startReviewPreview(db: any, actor: ReviewActor, body: Record<string, any>) {
  const mode: ReviewMode = body.mode;
  if (
    !["mention", "apply", "save", "save_apply", "ignore", "defer", "undo", "replace"].includes(mode) ||
    !["pending", "history"].includes(body.scope)
  )
    throw new ReviewError(400, "Choose a review action and scope.");
  const exact = ["mention", "ignore", "defer", "save", "replace"].includes(mode);
  if (["save", "save_apply", "replace"].includes(mode) && !validReviewId(body.queueId))
    throw new ReviewError(400, "Select the mention that supports this future rule.");
  if (
    actor.kind === "link" &&
    (!["mention", "ignore", "defer"].includes(mode) || actor.id !== body.queueId || body.scope !== "pending")
  )
    throw new ReviewError(403, "This link covers one mention.");
  if (!scopeAvailable(body.scope)) throw new ReviewError(409, pendingReleaseScopeMessage);
  if (exact && !validReviewId(body.queueId)) throw new ReviewError(400, "Choose an exact occurrence.");
  if (mode === "ignore" || mode === "undo" || mode === "replace") {
    if (typeof body.reason !== "string" || !body.reason.trim()) throw new ReviewError(400, "A reason is required.");
  }
  if (!["ignore", "defer", "undo"].includes(mode) && (!Number.isSafeInteger(body.playerId) || body.playerId <= 0))
    throw new ReviewError(400, "Choose an NHL player.");
  const req: ReviewPreviewRequest = {
    scope: body.scope,
    mode,
    playerId: body.playerId,
    queueId: body.queueId,
    spelling: body.spelling,
    reason: body.reason?.trim().slice(0, 1000),
  };
  let snapshot = "0",
    total = 0;
  if (mode === "undo") {
    if (!validReviewId(body.decisionId)) throw new ReviewError(400, "Choose a recorded decision.");
    req.decisionId = body.decisionId;
    const summary = await readDecision(db, actor, req.decisionId);
    req.scope = summary.decision.scope;
    req.playerId = summary.decision.player_id;
    total = summary.targets.length;
  } else if (req.scope === "history") {
    if (
      mode !== "apply" ||
      typeof req.spelling !== "string" ||
      !Array.isArray(body.references) ||
      !body.references.length ||
      body.references.length > 100 ||
      body.references.some((ref: unknown) => typeof ref !== "string" || ref.length > 300) ||
      new Set(body.references).size !== body.references.length
    )
      throw new ReviewError(400, "Select up to 100 distinct covered historical spans.");
    req.references = body.references;
    total = body.references.length;
  } else {
    if (!exact && typeof req.spelling !== "string") throw new ReviewError(400, "Choose a spelling.");
    const page = await queuePage(
      db,
      exact ? "mention" : "mentions",
      exact ? null : req.spelling!,
      null,
      0,
      1,
      exact ? req.queueId : undefined,
    );
    if (!page.total) throw new ReviewError(404, "The selected mention or spelling is no longer open.");
    snapshot = page.snapshot;
    total = page.total;
  }
  const manifest = { snapshot, total, complete: false, targets: [], reusable: null, idempotencyKey: randomUUID() };
  const { data, error } = await db
    .from("player_alias_review_previews")
    .insert({ actor, request: req, manifest })
    .select("id,actor,request,manifest,expires_at")
    .single();
  if (error || !data) throw error ?? new ReviewError(503, "Could not persist the preview.");
  return continueReviewPreview(db, actor, data.id, data);
}
