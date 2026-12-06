import { Resend } from "resend";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import {
  aliasDigestMessage,
  aliasDigestQueueUrl,
  aliasDigestRecipientKey,
  aliasDigestRecipients,
  aliasMailDeliveryMode,
} from "lib/sources/playerAliasDailyDigest";
import { deliverLegacyPlayerAliasReview } from "lib/sources/playerAliasLegacyDigest";
import { tweetPipelineFlags } from "lib/sources/tweetInterpretation";
import adminOnly, { invokedByCron } from "utils/adminOnlyMiddleware";

const resend = new Resend(process.env.RESEND_API_KEY ?? "");

const deliverDailyDigest = withCronJobAudit(async (req, res) => {
  if (process.env.PLAYER_ALIAS_DAILY_DIGEST_ENABLED !== undefined && process.env.PLAYER_ALIAS_DAILY_DIGEST_ENABLED !== "true") {
    return res.json({ success: true, skipped: true, message: "Daily alias digest is disabled." });
  }
  const flags = tweetPipelineFlags();
  if (flags.interpretation && !flags.publishing) {
    return res.json({ success: true, skipped: true, message: "Shadow interpretation does not send review mail." });
  }

  const recipients = aliasDigestRecipients(process.env.PLAYER_ALIAS_REVIEW_EMAIL ?? process.env.CRON_REPORT_EMAIL_RECIPIENT);
  const queueUrl = aliasDigestQueueUrl();
  let sent = 0;
  let quarantined = 0;
  let dayClosed = 0;
  const unconfirmed: string[] = [];
  for (const recipient of recipients) {
    const { data: batch, error } = await req.supabase.rpc("claim_player_alias_digest", {
      p_recipient: aliasDigestRecipientKey(recipient)
    });
    if (error) throw error;
    if (batch?.status === "paused") {
      return res.json({ success: true, skipped: true, message: "Daily alias delivery has not cut over." });
    }
    quarantined += batch?.quarantined ?? 0;
    if (batch?.status === "no_changes") continue;
    if (batch?.status === "day_closed") { dayClosed++; continue; }
    if (batch?.status === "unconfirmed") {
      unconfirmed.push(batch.id);
      continue;
    }
    if (batch?.status !== "claimed" || !batch.id || !batch.cases?.length || !Number.isSafeInteger(batch.total) || batch.total < batch.cases.length) {
      throw new Error("Missing alias digest claim.");
    }

    // A claim is never automatically retried, even after the provider key expires.
    // The receipt and its frozen cases stay available if either acknowledgement is lost.
    try {
      const result = await resend.emails.send({
        from: "player-aliases@fhfhockey.com",
        to: recipient,
        ...aliasDigestMessage(batch.cases, batch.total, queueUrl)
      }, { idempotencyKey: `alias-digest:${batch.id}` });
      if (result.error || !result.data?.id) {
        unconfirmed.push(batch.id);
        continue;
      }
      const confirmation = await req.supabase.rpc("confirm_player_alias_digest", {
        p_batch: batch.id, p_provider_id: result.data.id
      });
      if (confirmation.error) unconfirmed.push(batch.id);
      else sent++;
    } catch {
      unconfirmed.push(batch.id);
    }
  }

  if (unconfirmed.length) {
    return res.status(503).json({ success: false, message: "Reconcile unconfirmed alias digest submissions.", unconfirmed, quarantined, sent });
  }
  return res.json({ success: true, sent, skipped: sent === 0, dayClosed, quarantined });
}, {
  jobName: "/api/v1/db/send-player-name-alias-review",
  recordRowMetrics: false,
  responsePreviewKeys: ["success", "sent", "skipped", "message", "dayClosed", "quarantined"],
});

export default adminOnly(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ success: false, message: "Method not allowed." });
  }
  if (req.method === "POST" && !req.adminUserId && !invokedByCron(req.headers.authorization ?? "")) {
    return res.status(403).json({ success: false, message: "Alias delivery requires an authenticated scheduler or administrator." });
  }
  if (await aliasMailDeliveryMode(req.supabase) === "legacy") {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ success: false, message: "Legacy alias delivery uses POST." });
    }
    if (req.body?.action === "deliver_daily_digest") {
      return res.json({ success: true, skipped: true, message: "Daily alias delivery has not cut over." });
    }
    if (req.body?.action != null) return res.status(400).json({ success: false, message: "Unknown legacy delivery action." });
    return deliverLegacyPlayerAliasReview(req, res, resend);
  }
  if (req.method === "GET" && process.env.PLAYER_ALIAS_DAILY_DIGEST_POST_ONLY === "true") {
    return res.json({ success: true, readOnly: true, method: "POST", message: "Daily delivery uses an authenticated POST." });
  }
  if (req.method === "POST") {
    // Intake and legacy replay previously issued bodyless POSTs with the same credential.
    if (req.body?.action !== "deliver_daily_digest") {
      return res.status(400).json({ success: false, message: "The daily delivery action is required." });
    }
  }
  return deliverDailyDigest(req, res);
});
