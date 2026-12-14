import { createHash, randomUUID } from "node:crypto";
import { tweetPipelineFlags } from "lib/sources/tweetInterpretation";
import type { NextApiResponse } from "next";
import type { Resend } from "resend";
import { aliasDigestQueueUrl, aliasMailDeliveryMode } from "./playerAliasDailyDigest";

import {
  createPlayerAliasQueueReviewToken,
  createPlayerAliasReviewToken
} from "lib/sources/playerAliasReviewToken";
function escapeHtml(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function deliverLegacyPlayerAliasReview(req: any, res: NextApiResponse, resend: Resend) {
  const recipient =
    process.env.PLAYER_ALIAS_REVIEW_EMAIL ?? process.env.CRON_REPORT_EMAIL_RECIPIENT;
  if (!recipient) {
    return res.status(500).json({
      success: false,
      message: "Set PLAYER_ALIAS_REVIEW_EMAIL or CRON_REPORT_EMAIL_RECIPIENT."
    });
  }

  const flags = tweetPipelineFlags();
  if (flags.interpretation && !flags.publishing) return res.json({ success: true, skipped: true, message: "Shadow interpretation does not send review mail." });
  const digestOwner = randomUUID();
  const recipientLock = `alias-mail:${createHash("sha256").update(recipient).digest("hex")}`;
  const releaseRecipient = async () => {
    const result = await req.supabase.from("tweet_pipeline_jobs").update({ status: "complete", lease_expires_at: null, updated_at: new Date().toISOString() }).eq("job_key", recipientLock).eq("owner", digestOwner);
    if (result.error) throw result.error;
  };
  const claim = await req.supabase.rpc("claim_tweet_pipeline_job", { p_key: recipientLock, p_owner: digestOwner, p_reprocess: true });
  if (claim.error) throw claim.error;
  if (!claim.data) return res.json({ success: true, skipped: true, message: "A review digest is already being prepared." });

  // Legacy batch receipts lack per-recipient case state. Any unsettled batch
  // must reconcile before a changed pending cohort can submit the same names.
  const unfinished = await req.supabase.from("tweet_pipeline_jobs").select("job_key").like("job_key", "alias-digest:%").neq("status", "complete").limit(1);
  if (unfinished.error) throw unfinished.error;
  if (unfinished.data?.length) {
    await releaseRecipient();
    return res.status(503).json({ success: false, message: "Reconcile unconfirmed legacy alias delivery." });
  }

  const { data, error } = await req.supabase
    .from("lineup_unresolved_player_names" as any)
    .select("id, raw_name, team_abbreviation, source, tweet_id, context_text, created_at, metadata")
    .eq("status", "pending")
    .is("metadata->>aliasReviewNotifiedAt", null)
    .order("created_at", { ascending: false })
    .limit(25);
  if (error) throw error;

  const pending = data ?? [];
  if (pending.length === 0) {
    await releaseRecipient();
    return res.json({
      success: true,
      message: "No pending unresolved player names."
    });
  }

  const digestKey = `alias-digest:${createHash("sha256").update(recipient + ":" + pending.map((row: any) => row.id).sort().join(":" )).digest("hex")}`;
  const { data: claimed, error: claimError } = await req.supabase.rpc("claim_tweet_pipeline_job", { p_key: digestKey, p_owner: digestOwner });
  if (claimError) throw claimError;
  if (!claimed) {
    await releaseRecipient();
    return res.json({ success: true, skipped: true, message: "This digest was already sent or is being sent." });
  }
  if (await aliasMailDeliveryMode(req.supabase) !== "legacy") {
    const result = await req.supabase.from("tweet_pipeline_jobs").update({ status: "complete", lease_expires_at: null, updated_at: new Date().toISOString() })
      .eq("job_key", digestKey).eq("owner", digestOwner);
    if (result.error) throw result.error;
    await releaseRecipient();
    return res.json({ success: true, skipped: true, message: "Legacy alias delivery is inactive." });
  }
  const baseUrl = aliasDigestQueueUrl();
  const queueToken = createPlayerAliasQueueReviewToken();
  const reviewAllUrl = new URL("/db/player-aliases", baseUrl);
  if (queueToken) reviewAllUrl.searchParams.set("reviewToken", queueToken);
  const rowsHtml = pending
    .map((row: any) => {
      const token = createPlayerAliasReviewToken({ unresolvedId: row.id });
      const resolveUrl = new URL("/db/player-aliases", baseUrl);
      resolveUrl.searchParams.set("unresolvedId", row.id);
      if (token) resolveUrl.searchParams.set("reviewToken", token);
      return `
        <tr>
          <td style="padding:8px;border-bottom:1px solid #ddd;"><strong>${escapeHtml(row.raw_name)}</strong></td>
          <td style="padding:8px;border-bottom:1px solid #ddd;">${escapeHtml(row.team_abbreviation)}</td>
          <td style="padding:8px;border-bottom:1px solid #ddd;">${escapeHtml(row.tweet_id)}</td>
          <td style="padding:8px;border-bottom:1px solid #ddd;"><a href="${escapeHtml(resolveUrl.toString())}">Resolve</a></td>
        </tr>`;
    })
    .join("");

  const receipt = await resend.emails.send({
    from: "player-aliases@fhfhockey.com",
    to: recipient,
    subject: `FHFH: ${pending.length} unresolved player names`,
    html: `
      <div style="font-family:Arial,sans-serif;">
        <h1>Unresolved player names</h1>
        <p>These names were captured from tweet-derived lineup parsing and need a manual player alias.</p>
        <p><a href="${escapeHtml(reviewAllUrl.toString())}">Review all pending names</a></p>
        <table style="border-collapse:collapse;width:100%;">
          <thead>
            <tr>
              <th align="left" style="padding:8px;border-bottom:2px solid #333;">Name</th>
              <th align="left" style="padding:8px;border-bottom:2px solid #333;">Team</th>
              <th align="left" style="padding:8px;border-bottom:2px solid #333;">Tweet</th>
              <th align="left" style="padding:8px;border-bottom:2px solid #333;">Action</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`
  }, { idempotencyKey: digestKey }).catch(() => null);
  if (!receipt?.data?.id || receipt.error) {
    await releaseRecipient();
    return res.status(503).json({ success: false, message: "Reconcile unconfirmed legacy alias delivery." });
  }

  const notifiedAt = new Date().toISOString();
  for (const row of pending) {
    const { error: updateError } = await req.supabase.from("lineup_unresolved_player_names").update({ metadata: { ...(row.metadata ?? {}), aliasReviewNotifiedAt: notifiedAt } }).eq("id", row.id);
    if (updateError) throw updateError;
  }
  const { error: finishError } = await req.supabase.from("tweet_pipeline_jobs").update({ status: "complete", lease_expires_at: null, updated_at: notifiedAt }).eq("job_key", digestKey).eq("owner", digestOwner);
  if (finishError) throw finishError;
  await releaseRecipient();
  return res.json({
    success: true,
    message: `Sent ${pending.length} unresolved names for review.`,
    emailId: receipt.data.id
  });
}
