import { runAliasDecisionJob, runApprovedAliasDecisionJob, runHistoryDecisionJob } from "lib/sources/aliasReview/worker";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { retryTweetAttribution } from "lib/sources/tweetAttribution";
import { aliasDigestQueueUrl, aliasMailDeliveryMode } from "lib/sources/playerAliasDailyDigest";
import { randomUUID } from "node:crypto";
import adminOnly, { invokedByCron } from "utils/adminOnlyMiddleware";
import { tweetPipelineFlags } from "lib/sources/tweetInterpretation";
import { fetchRosterEntriesByTeam, fetchPlayerNameAliases, applyPlayerNameAliasesToRosterMap } from "lib/sources/lineSourceProcessing";
import { resolvePlayerIdentity, rosterSeasonForDate } from "lib/sources/playerIdentity";
import { easternReportDate } from "lib/sources/projectedLineups";
import { tweetPublicationFromUrl } from "lib/sources/linesCccIngestion";
import { iftttIntakePilotConfigured } from "lib/sources/iftttIntakePolicy";
import { aliasHistoryReviewEnabled, groupedAliasReviewEnabled, groupedAliasWritesReady } from "lib/sources/aliasReview/flags";
import { loadAliasSwitches } from "lib/sources/aliasReview/switches.server";
import { validReviewId } from "lib/sources/aliasReview/service";

const auditedReplay = withCronJobAudit(async (req, res) => {
  const action = req.method === "POST" ? req.body?.action : undefined;
  if (action === "attribution" || action === "legacy_replay") {
    res.setHeader("Cache-Control", "private, no-store");
    if (action === "attribution") return res.json({ attribution: await retryTweetAttribution(req.supabase) });
    if (groupedAliasWritesReady()) return res.status(409).json({ success: false, message: "Legacy replay has cut over." });
  }
  if (groupedAliasWritesReady()) {
    res.setHeader("Cache-Control","private, no-store");
    if (req.method !== "POST") return res.status(405).end();
    if (!tweetPipelineFlags().interpretation) return res.json({ skipped: true, reason: "Stored replay disabled", verifiedClears: 0 });
    return res.json(await runAliasDecisionJob(req.supabase));
  }
  if (req.method !== "POST" && req.method !== "GET") return res.status(405).end();
  if (req.method === "POST" && action !== "legacy_replay" && groupedAliasReviewEnabled()) {
    return res.json({ skipped: true, reason: "Grouped replay has not cut over", verifiedClears: 0 });
  }
  // The Supabase Cron decision worker POSTs {}. With the switch off (rolled back, or unreadable: a failed read is OFF)
  // it must not fall into the legacy replay, which the Vercel GET already runs. Signed-in administrators keep it.
  if (req.method === "POST" && action === undefined && !req.adminUserId) {
    return res.json({ skipped: true, reason: "The grouped alias worker is off", verifiedClears: 0 });
  }
  if (!tweetPipelineFlags().interpretation) return res.json({ skipped: true });
  const { data: jobs, error } = await (req.supabase as any).from("tweet_pipeline_jobs").select("job_key,payload")
    .like("job_key", "alias-replay:%").in("status", ["pending", "failed", "running"])
    .lt("attempts", 8)
    .lte("next_attempt_at", new Date().toISOString()).order("job_key").limit(1);
  if (error) throw error;
  let resolved = 0;
  for (const job of jobs ?? []) {
    const owner = randomUUID();
    const { data: claimed, error: claimError } = await (req.supabase as any).rpc("claim_tweet_pipeline_job", { p_key: job.job_key, p_owner: owner });
    if (claimError) throw claimError;
    if (!claimed) continue;
    try {
      let query = (req.supabase as any).from("lineup_unresolved_player_names").select("id,raw_name,tweet_id,source,status,created_at,metadata")
        .eq("normalized_name", job.payload.normalizedName).eq("team_id", job.payload.teamId);
      if (job.payload.afterId) query = query.gt("id", job.payload.afterId);
      const { data: rows, error: rowsError } = await query.order("id").limit(10);
      if (rowsError) throw rowsError;
      const rosterCache = new Map<number, Awaited<ReturnType<typeof fetchRosterEntriesByTeam>>>();
      const aliases = await fetchPlayerNameAliases({ supabase: req.supabase, teamIds: [job.payload.teamId] });
      let consumed = 0, currentCalls = 0;
      for (const row of rows ?? []) {
        if (row.metadata?.occurrenceOnly === true) { consumed++; continue; }
        const published = tweetPublicationFromUrl(row.tweet_id ? `https://x.com/i/status/${row.tweet_id}` : null);
        if (!published) { consumed++; continue; }
        const date = easternReportDate(published);
        const isCurrent = date === easternReportDate(new Date().toISOString());
        // A configured IFTTT pilot is retain-only: current-day rows and the job wait until it ends.
        if (isCurrent && (currentCalls >= 2 || iftttIntakePilotConfigured())) break;
        consumed++;
        const seasonId = rosterSeasonForDate(date);
        if (!rosterCache.has(seasonId)) rosterCache.set(seasonId, applyPlayerNameAliasesToRosterMap({
          rosterByTeam: await fetchRosterEntriesByTeam({ supabase: req.supabase, teamIds: [job.payload.teamId], seasonId }), aliases,
        }));
        const roster = rosterCache.get(seasonId)!;
        // The queued row's slot lets team + position aliases and position tie-breaks apply.
        const situation = row.metadata?.situation;
        const slot = situation === "es_forward" || situation === "es_defense" || situation === "goalie" ? situation : null;
        const match = resolvePlayerIdentity(row.raw_name, roster.get(job.payload.teamId) ?? [], undefined, slot);
        if (match.status !== "matched" || match.player.playerId !== job.payload.playerId) continue;
        if (row.status === "pending") {
          const { error: updateError } = await (req.supabase as any).from("lineup_unresolved_player_names")
            .update({ status: "resolved", resolved_player_id: match.player.playerId, updated_at: new Date().toISOString() }).eq("id", row.id).eq("status", "pending");
          if (updateError) throw updateError;
          resolved++;
        }
        // Historical queue reconciliation never calls a publishing processor.
        if (!isCurrent) continue;
        currentCalls++;
        const base = process.env.NEXT_PUBLIC_SITE_URL ?? process.env.SITE_URL;
        if (!base) throw new Error("A configured origin is required for current-day replay");
        const origin = new URL(base);
        if (origin.username || origin.password || !["https:", "http:"].includes(origin.protocol) || (origin.protocol === "http:" && !["localhost", "127.0.0.1"].includes(origin.hostname))) throw new Error("Invalid replay origin");
        const ccc = row.source === "lines_ccc";
        const params = new URLSearchParams({ date, tweetId: row.tweet_id, reprocess: "true", limit: "1", ...(ccc ? {} : { sourceKey: row.metadata?.sourceKey ?? row.source }) });
        const response = await fetch(new URL(`/api/v1/db/${ccc ? "update-lines-ccc" : "update-line-sources"}?${params}`, origin.origin), {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(25_000), headers: { Authorization: `Bearer ${process.env.CRON_SECRET ?? ""}` },
        });
        if (!response.ok) throw new Error(`Replay processor returned ${response.status}`);
      }
      const more = rows?.length === 10 || consumed < (rows?.length ?? 0);
      const { error: finishError } = await (req.supabase as any).from("tweet_pipeline_jobs").update({ status: more ? "pending" : "complete", lease_expires_at: null,
        attempts: 0, payload: { ...job.payload, afterId: rows?.[consumed - 1]?.id ?? job.payload.afterId }, updated_at: new Date().toISOString() }).eq("job_key", job.job_key).eq("owner", owner);
      if (finishError) throw finishError;
    } catch (failure) {
      await (req.supabase as any).from("tweet_pipeline_jobs").update({ status: "failed", lease_expires_at: null, next_attempt_at: new Date(Date.now() + 5 * 60_000).toISOString() }).eq("job_key", job.job_key).eq("owner", owner);
      throw failure;
    }
  }
  const attribution = action === "legacy_replay" ? null : await retryTweetAttribution(req.supabase);
  let digest = null;
  if (req.method === "GET" && tweetPipelineFlags().publishing && process.env.CRON_SECRET && await aliasMailDeliveryMode(req.supabase) === "legacy") {
    const pending = await (req.supabase as any).from("lineup_unresolved_player_names").select("id", { count: "exact", head: true })
      .eq("status", "pending").is("metadata->>aliasReviewNotifiedAt", null);
    if (pending.error) throw pending.error;
    if (pending.count) {
      try {
        const base = new URL(aliasDigestQueueUrl());
        if (base.username || base.password || (base.protocol !== "https:" && !(base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname)))) {
          throw new Error("Invalid legacy alias mail origin");
        }
        const response = await fetch(new URL("/api/v1/db/send-player-name-alias-review", base.origin), {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
        });
        digest = { skipped: false, success: response.ok, status: response.status };
      } catch {
        digest = { skipped: false, success: false, status: null };
      }
    }
  }
  return res.json({ success: true, resolved, attribution, digest });
}, { jobName: "/api/v1/db/replay-player-aliases", recordRowMetrics: false, responsePreviewKeys: ["success", "resolved", "skipped", "error"] });

export default adminOnly(async (req, res) => {
  await loadAliasSwitches();
  const pilotSetting = process.env.PLAYER_ALIAS_PENDING_PILOT_ONLY;
  const pilotOnly = pilotSetting !== undefined && pilotSetting !== "false";
  const pilotAction = req.body?.action === "dispatch_pending_pilot";
  const requestedPilot = pilotAction || req.query?.action === "dispatch_pending_pilot";
  // Capability inspection must stay read-only, including the cron audit table.
  if (req.method === "GET" && (pilotOnly || requestedPilot || groupedAliasWritesReady() || req.query.view === "capability")) {
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ readOnly: true, enabled: groupedAliasWritesReady() && tweetPipelineFlags().interpretation && (!pilotOnly || pilotSetting === "true"),
      method: "POST", ...(pilotOnly ? { dispatch: "approved_decision_only" } : {}) });
  }
  if (req.method === "POST" && !req.adminUserId && !invokedByCron(req.headers.authorization ?? "")) {
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(403).json({ success: false, message: "Alias replay requires an authenticated scheduler or administrator." });
  }
  // One signed-in admin request services one exact archive decision. With the history scope off,
  // this action takes the pending-release path unchanged.
  if (req.method === "POST" && req.body?.action === "dispatch_history_decision" && aliasHistoryReviewEnabled()) {
    res.setHeader("Cache-Control", "private, no-store");
    if (!req.adminUserId) return res.status(403).json({ claimed: false, message: "Archive dispatch requires a signed-in administrator.", verifiedClears: 0 });
    if (!groupedAliasWritesReady() || !tweetPipelineFlags().interpretation) {
      return res.status(409).json({ claimed: false, disposition: "unavailable", verifiedClears: 0 });
    }
    const { decisionId } = req.body;
    if (Object.keys(req.body).length !== 2 || !validReviewId(decisionId)) {
      return res.status(400).json({ claimed: false, message: "Supply the exact archive decision ID.", verifiedClears: 0 });
    }
    try {
      const result = await runHistoryDecisionJob(req.supabase, decisionId.toLowerCase());
      if (result.disposition === "not_history") return res.status(409).json(result);
      return res.json(result);
    } catch {
      return res.status(503).json({ disposition: "unverified", message: "Inspect the archive decision receipt before retrying." });
    }
  }
  if (pilotOnly || requestedPilot) {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).end();
    // Attribution is a separate, explicit maintenance action. No pilot request enters the general cron audit or claim path.
    if (!requestedPilot && req.body?.action === "attribution" && Object.keys(req.body).length === 1) return auditedReplay(req, res);
    if (!pilotAction || pilotSetting !== "true" || !groupedAliasWritesReady() || !tweetPipelineFlags().interpretation) {
      return res.status(409).json({ claimed: false, disposition: "unavailable", verifiedClears: 0 });
    }
    const { approvalId, decisionId } = req.body;
    if (Object.keys(req.body).length !== 3 || !validReviewId(approvalId) || !validReviewId(decisionId)) {
      return res.status(400).json({ claimed: false, message: "Supply the exact pilot approval and decision IDs.", verifiedClears: 0 });
    }
    try {
      const result = await runApprovedAliasDecisionJob(req.supabase, approvalId.toLowerCase(), decisionId.toLowerCase());
      if (result.disposition === "unauthorized") return res.status(403).json(result);
      if (["stale", "busy", "unavailable"].includes(result.disposition)) return res.status(409).json(result);
      return res.json(result);
    } catch {
      // A connection can be lost after the database commits. Only the durable receipt can settle the outcome.
      return res.status(503).json({ disposition: "unverified", message: "Inspect the pilot dispatch receipt before retrying." });
    }
  }
  return auditedReplay(req, res);
});
