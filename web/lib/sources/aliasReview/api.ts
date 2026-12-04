import type { NextApiResponse } from "next";
import { aliasReviewNameCandidates } from "../playerAliasReview";
import { fetchPlayerIdentityDirectory } from "../playerIdentity";
import type { ReviewActor } from "./contracts";
import { ReviewError, reviewRpc } from "./dependencies";
import { bindAliasOriginal } from "./original";
import { groupedAliasWritesReady } from "./flags";
import { qualifyAliasTarget } from "./identity";
import { pendingReleaseScopeMessage } from "./flags";
import {
  continueReviewPreview,
  groupedAliasReviewEnabled,
  queuePage,
  readDecision,
  readReviewPreview,
  startReviewPreview,
  validReviewId,
} from "./service";

function str(x: unknown) {
  return typeof x === "string" ? x : undefined;
}
function integer(x: unknown, fallback: number, max: number) {
  const n = x == null ? fallback : Number(x);
  if (!Number.isSafeInteger(n) || n < 0 || n > max) throw new ReviewError(400, "Invalid page or player.");
  return n;
}
export async function groupedAliasApi(req: any, res: NextApiResponse, actor: ReviewActor) {
  res.setHeader("Cache-Control", "private, no-store");
  if (!groupedAliasReviewEnabled())
    return res
      .status(409)
      .json({ success: false, groupedReviewEnabled: false, message: "Grouped review is disabled." });
  const db = req.supabase,
    query = req.query ?? {};
  try {
    if (req.method === "POST") {
      const body = req.body ?? {};
      const link = actor.kind === "link";
      if (link && body.unresolvedId !== actor.id && body.queueId !== actor.id)
        throw new ReviewError(403, "This link covers one mention.");
      if (body.action === "fill_history" && !link)
        throw new ReviewError(409, pendingReleaseScopeMessage);
      if (!groupedAliasWritesReady())
        throw new ReviewError(409, "Review is read-only until the scheduled replay handoff is ready.");
      if (body.action === "preview") return res.json({ success: true, ...(await startReviewPreview(db, actor, body)) });
      if (body.action === "continue_preview" && validReviewId(body.previewId))
        return res.json({ success: true, ...(await continueReviewPreview(db, actor, body.previewId)) });
      if (body.action === "confirm" && validReviewId(body.previewId) && validReviewId(body.idempotencyKey)) {
        const confirmationFields = new Set([
          "action",
          "previewId",
          "idempotencyKey",
          "unresolvedId",
          "reviewToken",
          "queueId",
        ]);
        if (Object.keys(body).some((field) => !confirmationFields.has(field))) {
          throw new ReviewError(409, "Confirmation is bound to the saved preview. Preview any changed intent.");
        }
        const receipt = await reviewRpc<object>(db, "alias_review_confirm_pending", {
          p_id: body.previewId,
          p_actor: actor,
          p_key: body.idempotencyKey,
        });
        return res.json({ success: true, ...receipt });
      }
      if (!link && body.action === "retry" && validReviewId(body.targetId) && typeof body.reason === "string") {
        const retried = await reviewRpc(db, "alias_review_retry_pending", {
          p_target: body.targetId,
          p_actor: actor,
          p_reason: body.reason.slice(0, 1000),
        });
        return res.json({ success: true, retried });
      }
      throw new ReviewError(400, "Invalid review action.");
    }
    if (req.method !== "GET") throw new ReviewError(405, "Use GET or POST.");
    const view = str(query.view),
      id = str(query.unresolvedId),
      spelling = str(query.name),
      snap = str(query.snapshot);
    if (snap && !/^\d{1,19}$/.test(snap)) throw new ReviewError(400, "Invalid queue snapshot.");
    if (
      actor.kind === "link" &&
      (!["mention", "evidence", "decision", "preview"].includes(view ?? "") || id !== actor.id)
    )
      throw new ReviewError(403, "This link covers one mention.");
    const offset = integer(query.offset, 0, 2_147_483_647),
      limit = Math.max(1, integer(query.limit, 50, 200));
    if (view === "preview" && validReviewId(query.previewId))
      return res.json({
        success: true,
        ...(await readReviewPreview(db, actor, query.previewId, offset, Math.min(limit, 50))),
      });
    if (view === "progress") {
      const progress = await reviewRpc(db, "alias_review_progress", { p_actor: actor.id });
      return res.json({ success: true, progress });
    }
    if (view === "decision" && validReviewId(query.decisionId))
      return res.json({ success: true, ...(await readDecision(db, actor, query.decisionId)) });
    if (view === "discovery") throw new ReviewError(409, pendingReleaseScopeMessage);
    if (view === "related" && spelling)
      return res.json({
        success: true,
        groups: await reviewRpc(db, "alias_review_related", { p_name: spelling, p_snapshot: snap ?? null }),
      });
    if (view === "players") {
      const directory = await fetchPlayerIdentityDirectory(db);
      return res.json({
        success: true,
        players: directory.map((p) => ({
          id: p.playerId,
          fullName: p.fullName,
          lastName: p.lastName,
          team_id: p.teamId,
          position: p.position,
        })),
      });
    }
    if (view === "evidence" && validReviewId(id)) {
      const row = (await queuePage(db, "mention", null, snap ?? null, 0, 1, id)).items[0];
      if (!row) throw new ReviewError(404, "Mention not found.");
      const evidence = query.playerId
        ? await qualifyAliasTarget(db, row, integer(query.playerId, 0, 2_147_483_647))
        : await bindAliasOriginal(db, row);
      const names = await fetchPlayerIdentityDirectory(db);
      const directory = names.map((p) => ({
        id: p.playerId,
        fullName: p.fullName,
        lastName: p.lastName,
        team_id: p.teamId ?? null,
        position: p.position ?? null,
      }));
      const candidateIds = new Set<number>(
        Array.isArray(row.metadata?.candidates) ? row.metadata.candidates.filter(Number.isSafeInteger) : [],
      );
      for (const p of aliasReviewNameCandidates(row.raw_name, directory)) candidateIds.add(p.id);
      return res.json({
        success: true,
        evidence: {
          ...evidence,
          guards: [],
          ...("reusable" in evidence ? { reusable: null } : {}),
          players: directory.filter((p) => candidateIds.has(p.id)),
        },
      });
    }
    if (view === "mention" && validReviewId(id)) {
      const page = await queuePage(db, "mention", null, snap ?? null, 0, 1, id);
      if (!page.items[0]) throw new ReviewError(404, "Mention not found.");
      return res.json({ success: true, writesReady: groupedAliasWritesReady(), item: page.items[0] });
    }
    if (view === "groups" || view === "mentions" || view === "history")
      return res.json({
        success: true,
        writesReady: groupedAliasWritesReady(),
        ...(await queuePage(db, view, spelling ?? null, snap ?? null, offset, limit, undefined, str(query.originalId))),
      });
    throw new ReviewError(400, "Unknown alias review view.");
  } catch (error) {
    const status = error instanceof ReviewError ? error.status : 503;
    return res
      .status(status)
      .json({ success: false, message: error instanceof Error ? error.message : "Alias review unavailable." });
  }
}
