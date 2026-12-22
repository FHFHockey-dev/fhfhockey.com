import { claimTweetEvents, CLOSED_PER_RUN, closeUnreachableTweetEvents, finishTweetEvents, failTweetEvents, pinTweetEnrichment, selectDueTweetEvents, sharedTweetFailure } from "lib/sources/tweetProcessingJobs";
import { takeTweetRetryPin } from "lib/sources/tweetRetryPolicy";
import { dropFailedTweetEvents, everyTweetEventFailed, runTweetEventStage, settleTweetEventFailures, tweetEventFailureReport,
  type TweetEventFailures } from "lib/sources/tweetEventIsolation";
import { persistTweetProjectionReports, enrichTweetInjuryHistory } from "lib/sources/tweetProjectionStorage";
import { admitTweetClaimEvaluationIntake, tweetClaimEvaluationIntakeWindow } from "lib/sources/tweetClaimEvaluationIntake";
import { processTweetClaimShadowBatch } from "lib/sources/tweetClaimRegistry";
import { processLineSnapshotEvidence } from "lib/lines/processor";
import { lineSnapshotFlags } from "lib/lines/types";
import { createLineSourceRosterContext } from "lib/sources/lineSourceRosterContext";
import { rosterSeasonForDate } from "lib/sources/playerIdentity";
import { isEmptyQueueProcessorRun } from "lib/cron/emptyQueueRun";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { withCronJobTiming } from "lib/cron/timingContract";
import { ForecastScheduleError } from "lib/player-forecasts/scopeReads";
import moment from "moment-timezone";
import { starterBoardFlags } from "lib/projections/starterBoardFlags";
import { getCurrentSeason, getTeams } from "lib/NHL/server";
import { buildTeamDirectory } from "lib/sources/lineupSourceIngestion";
import {
  reviewTweetApplicability,
  extractTweetId,
  fetchScheduledGamesForDate,
  normalizeTweetUrl,
  parseBatchSize,
  parseBooleanFlag,
  parseRequestedDate,
  parseStringQueryValue,
  persistUnresolvedPlayerNames,
} from "lib/sources/lineSourceProcessing";
import { syncLineCombinationSourceWinners } from "lib/sources/lineSourceLineCombinations";
import {
  capturePlayerForecastSourceRows,
  type ForecastLineSourceRow,
} from "lib/player-forecasts/sourceObservations";
import {
  applyLinesCccWrapperOEmbed,
  applyQuotedTweetPreference,
  buildLinesCccWrapperOEmbedDeferredState,
  buildLinesCccWrapperOEmbedFailureState,
  buildLinesCccWrapperOEmbedSuccessState,
  buildLinesCccSourceFromIftttEvent,
  expandLinesCccGoalieClaims,
  fetchLinesCccTweetOEmbedAttempt,
  getPrimaryTextForSource,
  readLinesCccWrapperOEmbedBackfillState,
  rejectInsufficientQuoteWrapper,
  resolveLinesCccQuotedTweet,
  shouldAttemptLinesCccWrapperOEmbedBackfill,
  toLinesCccTweetOEmbedDataFromBackfillState,
  toLinesCccRow,
  type LinesCccIftttEventInput,
} from "lib/sources/linesCccIngestion";
import { easternReportDate, verifiedOriginalTweetUrl } from "lib/sources/projectedLineups";
import { tweetPipelineFlags, type TweetInterpretation } from "lib/sources/tweetInterpretation";
import { timestampMicros } from "lib/projections/evidenceTime";
import { unboundPowerPlayPersonnel } from "lib/sources/reportedPowerPlay";
import { verifiedFxSnapshotUrl } from "lib/sources/tweetSourceDirectory";
import { quotedTweetFromFxtwitterPayload, selfQuotedPowerPlaySource } from "lib/sources/fxtwitterQueuePayload";

import adminOnly from "utils/adminOnlyMiddleware";

type LineSourceIftttEventInput = LinesCccIftttEventInput & {
  source_group: string;
  source_key: string;
};

function parseOptionalSourceKeys(value: string | string[] | undefined) {
  const rawValue = Array.isArray(value) ? value.join(",") : value;
  return rawValue
    ? rawValue
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
}

async function fetchPendingLineSourceEvents(args: {
  supabase: any;
  limit: number;
  /** Read ids only, from an offset. */
  idsFrom?: number;
  newestFirst?: boolean;
  ids?: string[];
  reprocess: boolean;
  tweetId: string | null;
  sourceGroup: string | null;
  sourceKeys: string[];
  currentDateOnly: string | null;
}): Promise<LineSourceIftttEventInput[]> {
  let query = args.supabase
    .from("line_source_ifttt_events")
    .select(args.idsFrom != null ? "id" :
      "id, source, source_group, source_key, source_account, username, text, link_to_tweet, tweet_id, tweet_created_at, created_at_label, raw_payload, received_at",
    );

  if (args.currentDateOnly) {
    const start = moment.tz(args.currentDateOnly, "YYYY-MM-DD", "America/New_York").startOf("day");
    query = query.gte("received_at", start.toISOString()).lt("received_at", start.clone().add(1, "day").toISOString());
  }

  if (args.sourceGroup) {
    query = query.eq("source_group", args.sourceGroup);
  }
  if (args.sourceKeys.length === 1) {
    query = query.eq("source_key", args.sourceKeys[0]);
  } else if (args.sourceKeys.length > 1) {
    query = query.in("source_key", args.sourceKeys);
  }

  const cohort = tweetClaimEvaluationIntakeWindow();
  if (cohort) query = query.eq("processing_status","pending").gte("received_at",cohort.startsAt).lt("received_at",cohort.endsAt);
  if (args.tweetId) {
    query = query.eq("tweet_id", args.tweetId);
  } else if (!cohort && args.reprocess) {
    query = query.in("processing_status", [
      "pending",
      "processed",
      "rejected",
      "failed",
    ]);
  } else if (!cohort) {
    query = query.eq("processing_status", "pending");
  }

  if (args.ids) query = query.in("id", args.ids);
  query = query.order("received_at", { ascending: !args.newestFirst }).order("id", { ascending: !args.newestFirst });
  const { data, error } = await (args.idsFrom != null ? query.range(args.idsFrom, args.idsFrom + args.limit - 1)
    : query.limit(cohort ? Math.min(args.limit,25) : args.limit));

  if (error) throw error;

  return (data ?? []) as LineSourceIftttEventInput[];
}

function shouldResolveQuotedTweetForCandidate(source: {
  quotedTweetId?: string | null;
  quotedTweetUrl?: string | null;
  enrichedText?: string | null;
  rawText?: string | null;
}): boolean {
  if (source.quotedTweetId || source.quotedTweetUrl) return false;

  const text = source.enrichedText ?? source.rawText ?? "";
  if (!/https?:\/\/t\.co\//i.test(text)) return false;
  if (
    !/\b(lines?|lineup|rushes|pairings|starting goalie|goalie)\b/i.test(text)
  ) {
    return false;
  }

  const meaningfulLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const textWithoutShortLinks = text
    .replace(/https?:\/\/t\.co\/\S+/gi, "")
    .trim();
  const hasDirectGoalieName = /\bStarting Goalie:\s+[A-Z][A-Za-z.'’`-]+/i.test(
    text,
  );
  const hasStructuredLines = /[A-Z][A-Za-z.'’`-]+\s*[-–—/]\s*[A-Z]/.test(text);

  return (
    !hasDirectGoalieName &&
    !hasStructuredLines &&
    (meaningfulLines.length <= 1 || textWithoutShortLinks.length <= 80)
  );
}

function toLineSourceSnapshotRow(args: {
  event: LineSourceIftttEventInput;
  row: ReturnType<typeof toLinesCccRow>;
}) {
  return {
    ...args.row,
    capture_key: `${args.event.source_key}:${args.row.capture_key}`,
    source_group: args.event.source_group,
    source_key: args.event.source_key,
    source_account: args.event.source_account,
    source: args.event.source_key,
    metadata: {
      ...(args.row.metadata ?? {}),
      sourceGroup: args.event.source_group,
      sourceKey: args.event.source_key,
      sourceAccount: args.event.source_account,
    },
  };
}

function applyGdlSourceClassificationHint(args: {
  sourceKey: string;
  candidate: ReturnType<typeof buildLinesCccSourceFromIftttEvent>;
}): ReturnType<typeof buildLinesCccSourceFromIftttEvent> {
  if (args.candidate.classification !== "other") {
    return args.candidate;
  }

  const text =
    args.candidate.quotedEnrichedText ??
    args.candidate.quotedRawText ??
    args.candidate.enrichedText ??
    args.candidate.rawText ??
    "";
  const normalized = text.toLowerCase();
  const hintedClassification =
    args.sourceKey === "gamedaygoalies" &&
    /\b(goalie|starter|starting|starts?|confirmed)\b/.test(normalized)
      ? "goalie_start"
      : args.sourceKey === "gamedaylines" &&
          /\b(lines?|lineup|rushes|warmups?|projected|practice)\b/.test(
            normalized,
          )
        ? "lineup"
        : args.sourceKey === "gamedaynewsnhl" &&
            /\b(injur|return|out|scratch|healthy scratch|ir\b|activated|recalled|assigned|trade|waiver)\b/.test(
              normalized,
            )
          ? "injury"
          : null;

  if (!hintedClassification) {
    return args.candidate;
  }

  return {
    ...args.candidate,
    sourceLabel: hintedClassification,
    classification: hintedClassification,
    metadata: {
      ...(args.candidate.metadata ?? {}),
      sourceClassificationHint: {
        sourceKey: args.sourceKey,
        from: "other",
        to: hintedClassification,
      },
    },
  };
}

function isLineSourceSnapshotTweetTeamUniqueConflict(error: unknown): boolean {
  const message =
    typeof error === "object" && error && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : String(error ?? "");
  return (
    message.includes("line_source_snapshots_source_tweet_team_unique_idx") ||
    message.includes(
      "line_source_snapshots_source_quoted_tweet_team_unique_idx",
    )
  );
}

async function persistLineSourceSnapshotRow(args: {
  supabase: any;
  row: ReturnType<typeof toLineSourceSnapshotRow>;
}) {
  const claimTeamIds = (args.row.metadata as Record<string, unknown>)?.claimTeamIds;
  if (
    args.row.status === "observed" &&
    args.row.nhl_filter_status === "accepted" && !(Array.isArray(claimTeamIds) && claimTeamIds.length > 1) &&
    args.row.tweet_id &&
    args.row.team_id
  ) {
    const { error: snapshotSupersedeError } = await args.supabase
      .from("line_source_snapshots" as any)
      .update({
        status: "superseded",
        updated_at: new Date().toISOString(),
      })
      .eq("source", args.row.source)
      .eq("tweet_id", args.row.tweet_id)
      .eq("status", "observed")
      .eq("nhl_filter_status", "accepted")
      .neq("team_id", args.row.team_id)
      .neq("capture_key", args.row.capture_key);

    if (snapshotSupersedeError) throw snapshotSupersedeError;

    const { error: unresolvedIgnoreError } = await args.supabase
      .from("lineup_unresolved_player_names" as any)
      .update({
        status: "ignored",
        updated_at: new Date().toISOString(),
      })
      .eq("source", args.row.source)
      .eq("tweet_id", args.row.tweet_id)
      .eq("status", "pending")
      .is("metadata->>occurrenceOnly", null)
      .neq("team_id", args.row.team_id);

    if (unresolvedIgnoreError) throw unresolvedIgnoreError;
  }

  const { error } = await args.supabase
    .from("line_source_snapshots" as any)
    .upsert([args.row] as any, {
      onConflict: "capture_key",
    });

  if (!error) return;

  if (
    !isLineSourceSnapshotTweetTeamUniqueConflict(error) ||
    args.row.status !== "observed" ||
    args.row.nhl_filter_status !== "accepted" ||
    !args.row.source_key ||
    !args.row.team_id ||
    (!args.row.tweet_id && !args.row.quoted_tweet_id)
  ) {
    throw error;
  }

  const query = args.row.tweet_id
    ? args.supabase
        .from("line_source_snapshots" as any)
        .update(args.row as any)
        .eq("source_key", args.row.source_key)
        .eq("tweet_id", args.row.tweet_id)
    : args.supabase
        .from("line_source_snapshots" as any)
        .update(args.row as any)
        .eq("source_key", args.row.source_key)
        .eq("quoted_tweet_id", args.row.quoted_tweet_id);

  const { error: updateError } = await query
    .eq("team_id", args.row.team_id)
    .eq("status", "observed")
    .eq("nhl_filter_status", "accepted");

  if (updateError) throw updateError;
}

type IntakeRosters = ReturnType<typeof createLineSourceRosterContext>;
type IntakeSource = ReturnType<typeof buildLinesCccSourceFromIftttEvent>;

// Keep an earlier lineup on its own accepted receipt. A single carrier with no independent
// copy keeps its existing selection. The same proof works when the carrier is retried alone.
async function retainIndependentPowerPlayReports(args: {
  supabase: any; candidates: IntakeSource[]; events: LineSourceIftttEventInput[]; rosters: Pick<IntakeRosters, "refresh">;
  gameIdByTeamId: Map<number, number>; eventRosters: Map<string, Awaited<ReturnType<IntakeRosters["forReport"]>>>;
}) {
  if (!tweetPipelineFlags().interpretation) return;
  for (const [i, selected] of args.candidates.entries()) {
    const original = selfQuotedPowerPlaySource(selected);
    if (!original) continue;
    const event = args.events[i]!, quoteId = selected.quotedTweetId!, url = selected.quotedTweetUrl!;
    const result = await args.rosters.refresh(event, original, args.gameIdByTeamId);
    const source = result.candidate, team = source.team?.id;
    if (!team || source.gameId != null || selected.team?.id !== team || !unboundPowerPlayPersonnel(getPrimaryTextForSource(source), source.metadata?.interpretation as Partial<TweetInterpretation> | undefined,
      team, source.quotedAuthorHandle, source.tweetPostedAt ?? null, source.observedAt ?? null).length) continue;

    const peers = args.candidates.filter((p, j) => p.tweetId === quoteId && args.events[j]!.source_key === event.source_key);
    let captured;
    if (peers.length) {
      captured = peers.map(peer => ({ team_id: peer.team?.id, source_url: verifiedFxSnapshotUrl(peer) ?? peer.sourceUrl,
        primary_text_source: peer.primaryTextSource, nhl_filter_status: peer.nhlFilterStatus, raw_text: peer.rawText,
        enriched_text: peer.enrichedText, tweet_posted_at: peer.tweetPostedAt, observed_at: peer.observedAt, quoted_tweet_id: peer.quotedTweetId }));
    } else {
      const { data, error } = await args.supabase.from("line_source_snapshots")
        .select("team_id,source_url,primary_text_source,nhl_filter_status,raw_text,enriched_text,tweet_posted_at,observed_at,quoted_tweet_id")
        .eq("source_key", event.source_key).eq("tweet_id", quoteId).eq("team_id", team)
        .eq("status", "observed").eq("nhl_filter_status", "accepted").limit(2);
      if (error) throw error;
      captured = data ?? [];
    }
    const sibling = captured.length === 1 ? captured[0] : null;
    const at = timestampMicros(sibling?.observed_at ?? ""), received = timestampMicros(event.received_at ?? "");
    const native = selected.quotedRawText;
    if (!native || !sibling || sibling.team_id !== team || verifiedOriginalTweetUrl(sibling.source_url)?.toLowerCase() !== url.toLowerCase()
      || sibling.quoted_tweet_id || !["ifttt_text", "wrapper_oembed"].includes(sibling.primary_text_source)
      || sibling.nhl_filter_status !== "accepted" || at == null || received == null || at > received
      || Math.floor(Date.parse(sibling.tweet_posted_at) / 1000) !== Math.floor(Date.parse(selected.metadata!.quotedPostedAt as string) / 1000)) continue;
    const delivered = `RT @${selected.quotedAuthorHandle}: ${native}`;
    if (sibling.raw_text !== native && sibling.raw_text !== delivered) continue;
    if (sibling.enriched_text) {
      // oEmbed may collapse blank lines. Every nonblank line must still match.
      const lines = (v: string) => v.split(/\r?\n/).map(line => line.trim()).filter(Boolean).join("\n");
      const rendered = lines(sibling.enriched_text);
      if (rendered !== lines(native) && rendered !== lines(delivered)) continue;
    }
    args.candidates[i] = applyGdlSourceClassificationHint({ sourceKey: event.source_key, candidate: source });
    args.eventRosters.set(event.id, result.context);
  }
}

export default withCronJobAudit(
  adminOnly(async (req, res) => {
    const startedAt = Date.now();
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({
        success: false,
        error: "Method not allowed",
      });
    }

    const batchSize = parseBatchSize(req.query.limit);
    const reprocess = parseBooleanFlag(req.query.reprocess);
    const requestedTweetId = parseStringQueryValue(req.query.tweetId);
    const requestedDate = parseRequestedDate(req.query.date);
    const sourceGroup =
      parseStringQueryValue(req.query.sourceGroup) ?? "gdl_suite";
    const sourceKeys = parseOptionalSourceKeys(req.query.sourceKey);
    const currentDateOnly = parseBooleanFlag(req.query.currentDayOnly) ? requestedDate : null;
    const readEvents = (read: { limit: number; idsFrom?: number; newestFirst?: boolean; ids?: string[]; currentDateOnly?: string | null }) =>
      fetchPendingLineSourceEvents({
        supabase: req.supabase,
        reprocess,
        tweetId: requestedTweetId,
        sourceGroup,
        sourceKeys,
        currentDateOnly,
        ...read,
      });
    const queueReader = {
      page: (limit: number) => readEvents({ limit }),
      ids: async (idsFrom: number, limit: number, newestFirst: boolean) => (await readEvents({ idsFrom, limit, newestFirst })).map((event) => event.id),
      rows: (ids: string[]) => readEvents({ ids, limit: ids.length }),
    };
    const selecting = !reprocess && !requestedTweetId && !tweetClaimEvaluationIntakeWindow();
    const queue = selecting
      ? await selectDueTweetEvents(req.supabase, "line_source_ifttt_events", batchSize, queueReader)
      : { events: await readEvents({ limit: batchSize }), waiting: 0, closed: 0, scanCapped: 0 };
    // The day-bounded poll never reads yesterday again. In the first minutes of each hour, stop what it left pending.
    // Only when the poll is for today by the clock: another date's "yesterday" could still be open, or be older history.
    if (selecting && currentDateOnly === easternReportDate(new Date().toISOString()) && new Date().getUTCMinutes() < 5 && queue.closed < CLOSED_PER_RUN) {
      const yesterday = moment.tz(currentDateOnly, "YYYY-MM-DD", "America/New_York").subtract(1, "day").format("YYYY-MM-DD");
      const left = await readEvents({ idsFrom: 0, limit: 50, currentDateOnly: yesterday });
      if (left.length) queue.closed += await closeUnreachableTweetEvents(req.supabase, "line_source_ifttt_events",
        left.map((event) => event.id), CLOSED_PER_RUN - queue.closed);
    }
    let eventRows = queue.events;
    const eventsFetched = eventRows.length + queue.closed;
    const intake = await admitTweetClaimEvaluationIntake(req.supabase,"line_source_ifttt_events",eventRows);
    if (intake.active && !intake.events.length) return res.json({ success: true,mode: "claim_shadow_stopped",reason: intake.reason,
      delivery: "not_requested",summary: { eventsFetched,eventsLoaded: 0,eventsProcessed: 0 } });
    eventRows = intake.events;
    const currentSeason = await getCurrentSeason();
    const teamDirectory = eventRows.length ? buildTeamDirectory(
      await getTeams(currentSeason.seasonId, { mode: "current-canonical" }),
    ) : [];
    const scheduledGames = await fetchScheduledGamesForDate({
      supabase: req.supabase,
      date: requestedDate,
    });
    const scheduledTeamIds = Array.from(
      new Set(
        scheduledGames.flatMap((game) => [game.homeTeamId, game.awayTeamId]),
      ),
    );
    const rosters = createLineSourceRosterContext(req.supabase, teamDirectory, requestedDate);
    const eventRosters = new Map<string, Awaited<ReturnType<typeof rosters.forReport>>>();
    const gameIdByTeamId = new Map<number, number>();
    const ambiguousGameTeams = new Set<number>();
    for (const game of scheduledGames) {
      for (const teamId of [game.homeTeamId, game.awayTeamId]) {
        if (gameIdByTeamId.has(teamId)) ambiguousGameTeams.add(teamId);
        gameIdByTeamId.set(teamId, game.id);
      }
    }
    for (const teamId of ambiguousGameTeams) gameIdByTeamId.delete(teamId);
    const pendingEvents = await claimTweetEvents(req.supabase, "line_source_ifttt_events", eventRows, reprocess,
      (event) => event.received_at ? moment.tz(event.received_at, "America/New_York").endOf("day").valueOf() : null);
    const discoveredTweets = pendingEvents
      .map((event) => ({
        eventId: event.id,
        sourceKey: event.source_key,
        sourceAccount: event.source_account,
        tweetId: event.tweet_id ?? extractTweetId(event.link_to_tweet),
        tweetUrl: normalizeTweetUrl(event.link_to_tweet, event.tweet_id),
        username: event.username,
      }))
      .filter((tweet) => tweet.tweetUrl != null || tweet.tweetId != null);
    const nowIso = new Date().toISOString();
    const deferredEventUpdates: Array<{
      id: string;
      processing_status: "pending";
      raw_payload: Record<string, unknown>;
      updated_at: string;
    }> = [];
    let processingStage = "interpretation";
    // One event's failure fails only that event; its batch-mates go on to finish.
    const eventFailures: TweetEventFailures = new Map();
    try {
    const parsedCandidates: ReturnType<
      typeof buildLinesCccSourceFromIftttEvent
    >[] = [];
    const parsedEvents: LineSourceIftttEventInput[] = [];
    const dropFailedEvents = (...aligned: unknown[][]) => {
      dropFailedTweetEvents(eventFailures, parsedEvents.map((event) => event.id), parsedCandidates, parsedEvents, ...aligned);
      const everyFailure = everyTweetEventFailed(eventFailures, pendingEvents);
      if (everyFailure !== undefined) throw everyFailure;
    };
    let oembedFetchSuccessCount = 0;
    let oembedBackfillCacheHitCount = 0;
    let oembedBackfillDeferred429Count = 0;
    let oembedBackfillFailedCount = 0;
    let quotedTweetResolveAttemptCount = 0;
    let quotedTweetResolveFailedCount = 0;

    for (const pendingEvent of pendingEvents) {
      const { event, pin } = takeTweetRetryPin(pendingEvent);
      try {
      const candidateBase = buildLinesCccSourceFromIftttEvent({
        event,
        snapshotDate: requestedDate,
        teams: teamDirectory,
        ...await rosters.forReport(event),
        gameIdByTeamId,
      });
      const existingWrapperState = readLinesCccWrapperOEmbedBackfillState(
        pin?.wrapper ? { linesCccOembed: { wrapper: pin.wrapper } } : event.raw_payload,
      );
      const tweetId = event.tweet_id ?? extractTweetId(event.link_to_tweet);
      const tweetUrl = normalizeTweetUrl(event.link_to_tweet, tweetId);
      let wrapperState = existingWrapperState;
      let candidate = candidateBase;
      let shouldDeferEvent = false;

      const cachedOembedData =
        toLinesCccTweetOEmbedDataFromBackfillState(existingWrapperState);
      if (cachedOembedData) {
        candidate = applyLinesCccWrapperOEmbed({
          source: candidate,
          oembedData: cachedOembedData,
        });
        oembedBackfillCacheHitCount += 1;
      } else if (
        !pin && shouldAttemptLinesCccWrapperOEmbedBackfill({
          tweetId,
          tweetUrl,
          existingState: existingWrapperState,
          nowIso,
        })
      ) {
        const oembedAttempt = await fetchLinesCccTweetOEmbedAttempt(
          event.link_to_tweet ?? tweetUrl!,
        );
        if (oembedAttempt.ok) {
          wrapperState = buildLinesCccWrapperOEmbedSuccessState({
            tweetId,
            tweetUrl,
            nowIso,
            data: oembedAttempt.data,
            existingState: existingWrapperState,
          });
          candidate = applyLinesCccWrapperOEmbed({
            source: candidate,
            oembedData: oembedAttempt.data,
          });
          oembedFetchSuccessCount += 1;
        } else if (oembedAttempt.retryable) {
          wrapperState = buildLinesCccWrapperOEmbedDeferredState({
            tweetId,
            tweetUrl,
            existingState: existingWrapperState,
            nowIso,
            httpStatus: oembedAttempt.httpStatus,
            error: oembedAttempt.error,
          });
          shouldDeferEvent = true;
          oembedBackfillDeferred429Count += 1;
        } else {
          wrapperState = buildLinesCccWrapperOEmbedFailureState({
            tweetId,
            tweetUrl,
            existingState: existingWrapperState,
            nowIso,
            httpStatus: oembedAttempt.httpStatus,
            error: oembedAttempt.error,
          });
          oembedBackfillFailedCount += 1;
        }
      }

      let quoteResolutionState: Record<string, unknown> | null = null;
      // Scraper rows carry their quote; IFTTT rows still need the t.co lookup.
      const fxtwitterQuote = quotedTweetFromFxtwitterPayload(event.raw_payload);
      let lookedUpQuote: Awaited<ReturnType<typeof resolveLinesCccQuotedTweet>> | undefined;
      if (fxtwitterQuote || shouldResolveQuotedTweetForCandidate(candidate)) {
        if (!fxtwitterQuote) quotedTweetResolveAttemptCount += 1;
        if (!fxtwitterQuote) lookedUpQuote = pin?.quote !== undefined ? pin.quote as typeof lookedUpQuote
          : await resolveLinesCccQuotedTweet({ wrapperText: candidate.enrichedText ?? candidate.rawText ?? "" });
        const quotedTweet = fxtwitterQuote ?? lookedUpQuote ?? null;
        candidate = applyQuotedTweetPreference({
          source: candidate,
          quotedTweet,
        });
        candidate = rejectInsufficientQuoteWrapper({
          source: candidate,
          quotedTweet,
        });
        if (!quotedTweet) {
          quotedTweetResolveFailedCount += 1;
        }
        quoteResolutionState = {
          status: quotedTweet
            ? quotedTweet.quotedText
              ? "success"
              : "resolved_url_only"
            : "failed",
          resolvedAt: nowIso,
          quotedTweetId: quotedTweet?.quotedTweetId ?? null,
          quotedTweetUrl: quotedTweet?.quotedTweetUrl ?? null,
          resolvedUrl: quotedTweet?.resolvedUrl ?? null,
          quotedAuthorHandle: quotedTweet?.quotedAuthorHandle ?? null,
          retrievalStatus: quotedTweet?.retrievalStatus ?? "unresolved",
        };
      }

      const refreshed = await rosters.refresh(event, candidate, gameIdByTeamId);
      candidate = refreshed.candidate;
      eventRosters.set(event.id, refreshed.context);
      candidate = applyGdlSourceClassificationHint({
        sourceKey: event.source_key,
        candidate,
      });

      const nextRawPayload = {
        ...(event.raw_payload ?? {}),
        linesCccOembed: {
          ...(((event.raw_payload ?? {}).linesCccOembed as
            | Record<string, unknown>
            | undefined) ?? {}),
          wrapper: wrapperState,
        },
        ...(quoteResolutionState
          ? {
              lineSourceQuote: quoteResolutionState,
            }
          : {}),
      };

      if (shouldDeferEvent) {
        deferredEventUpdates.push({
          id: event.id,
          processing_status: "pending",
          raw_payload: nextRawPayload,
          updated_at: nowIso,
        });
        continue;
      }

      pinTweetEnrichment(pendingEvent, { wrapper: wrapperState, ...(lookedUpQuote !== undefined ? { quote: lookedUpQuote } : {}) });
      parsedCandidates.push(candidate);
      parsedEvents.push({
        ...event,
        raw_payload: nextRawPayload,
      });
      } catch (error) {
        eventFailures.set(event.id, { stage: "interpretation", error });
      }
    }
    dropFailedEvents();

    await runTweetEventStage({ stage: "interpretation", eventIds: parsedEvents.map((event) => event.id), failures: eventFailures,
      run: async (indices) => {
        const candidates = indices.map((index) => parsedCandidates[index]!);
        await retainIndependentPowerPlayReports({ supabase: req.supabase, candidates, events: indices.map((index) => parsedEvents[index]!),
          rosters, gameIdByTeamId, eventRosters });
        indices.forEach((index, position) => { parsedCandidates[index] = candidates[position]!; });
      } });
    dropFailedEvents();

    const claimSources = parsedCandidates.flatMap((source, index) => expandLinesCccGoalieClaims({ source, teams: teamDirectory, gameIdByTeamId })
      .map((candidate) => ({ candidate, event: parsedEvents[index]! })));
    parsedCandidates.splice(0, parsedCandidates.length, ...claimSources.map(({ candidate }) => candidate));
    parsedEvents.splice(0, parsedEvents.length, ...claimSources.map(({ event }) => event));

    reviewTweetApplicability(parsedCandidates, requestedDate, gameIdByTeamId);

    if (process.env.TWEET_CLAIMS_MODE === "shadow") {
      // Shadow mode keeps its whole-batch failure contract.
      const firstFailure = [...eventFailures.values()][0];
      if (firstFailure) throw firstFailure.error;
      processingStage = "claim_shadow";
      const shadow = await processTweetClaimShadowBatch({ supabase: req.supabase, table: "line_source_ifttt_events",
        sources: parsedCandidates, events: parsedEvents, pendingEvents, deferredUpdates: deferredEventUpdates });
      return res.json({ success: true, route: "/api/v1/db/update-line-sources", date: requestedDate, ...shadow });
    }

    processingStage = "injury_history";
    await runTweetEventStage({ stage: processingStage, eventIds: parsedEvents.map((event) => event.id), failures: eventFailures,
      run: (indices) => enrichTweetInjuryHistory(req.supabase, indices.map((index) => parsedCandidates[index]!)) });
    dropFailedEvents();
    processingStage = "snapshot_storage";
    const rowsToUpsert = parsedCandidates.map((candidate, index) =>
      toLineSourceSnapshotRow({
        event: parsedEvents[index]!,
        row: toLinesCccRow({
          source: candidate,
          rosterEntries: candidate.team
            ? (eventRosters.get(parsedEvents[index]!.id)?.rosterByTeam.get(candidate.team.id) ?? [])
            : [],
        }),
      }),
    );
    const parsedSummary = parsedCandidates.reduce(
      (summary, candidate) => {
        summary.total += 1;
        summary.byFilterStatus[candidate.nhlFilterStatus] =
          (summary.byFilterStatus[candidate.nhlFilterStatus] ?? 0) + 1;
        summary.byClassification[candidate.classification ?? "unknown"] =
          (summary.byClassification[candidate.classification ?? "unknown"] ??
            0) + 1;
        return summary;
      },
      {
        total: 0,
        byFilterStatus: {} as Record<string, number>,
        byClassification: {} as Record<string, number>,
      },
    );
    const bySourceAccount = parsedEvents.reduce(
      (summary, event, index) => {
        const candidate = parsedCandidates[index];
        const key = event.source_account;
        summary[key] ??= {
          total: 0,
          processed: 0,
          rejected: 0,
          byClassification: {},
          byFilterStatus: {},
        };
        summary[key].total += 1;
        if (candidate?.nhlFilterStatus === "accepted") {
          summary[key].processed += 1;
        } else {
          summary[key].rejected += 1;
        }
        const classification = candidate?.classification ?? "unknown";
        summary[key].byClassification[classification] =
          (summary[key].byClassification[classification] ?? 0) + 1;
        const filterStatus = candidate?.nhlFilterStatus ?? "unknown";
        summary[key].byFilterStatus[filterStatus] =
          (summary[key].byFilterStatus[filterStatus] ?? 0) + 1;
        return summary;
      },
      {} as Record<
        string,
        {
          total: number;
          processed: number;
          rejected: number;
          byClassification: Record<string, number>;
          byFilterStatus: Record<string, number>;
        }
      >,
    );
    const bySourceKey = parsedEvents.reduce(
      (summary, event, index) => {
        const candidate = parsedCandidates[index];
        const key = event.source_key;
        summary[key] ??= {
          total: 0,
          processed: 0,
          rejected: 0,
          byClassification: {},
          byFilterStatus: {},
        };
        summary[key].total += 1;
        if (candidate?.nhlFilterStatus === "accepted") {
          summary[key].processed += 1;
        } else {
          summary[key].rejected += 1;
        }
        const classification = candidate?.classification ?? "unknown";
        summary[key].byClassification[classification] =
          (summary[key].byClassification[classification] ?? 0) + 1;
        const filterStatus = candidate?.nhlFilterStatus ?? "unknown";
        summary[key].byFilterStatus[filterStatus] =
          (summary[key].byFilterStatus[filterStatus] ?? 0) + 1;
        return summary;
      },
      {} as Record<
        string,
        {
          total: number;
          processed: number;
          rejected: number;
          byClassification: Record<string, number>;
          byFilterStatus: Record<string, number>;
        }
      >,
    );
    const acceptedCount = parsedCandidates.filter(
      (candidate) => candidate.nhlFilterStatus === "accepted",
    ).length;
    const nonNhlRejectedCount = parsedCandidates.filter(
      (candidate) => candidate.nhlFilterStatus === "rejected_non_nhl",
    ).length;
    const ambiguousRejectedCount = parsedCandidates.filter(
      (candidate) => candidate.nhlFilterStatus === "rejected_ambiguous",
    ).length;
    const insufficientTextRejectedCount = parsedCandidates.filter(
      (candidate) => candidate.nhlFilterStatus === "rejected_insufficient_text",
    ).length;
    const quoteTweetsResolved = parsedCandidates.filter(
      (candidate) => candidate.quotedTweetId || candidate.quotedTweetUrl,
    ).length;
    const duplicateCaptureKeysSkipped =
      rowsToUpsert.length -
      new Set(rowsToUpsert.map((row) => row.capture_key)).size;

    const forecastCaptures: Array<Awaited<ReturnType<typeof capturePlayerForecastSourceRows>>> = [];
    let forecastCaptureError: string | null = null;
    await runTweetEventStage({ stage: processingStage, eventIds: parsedEvents.map((event) => event.id), failures: eventFailures,
      run: async (indices) => {
        for (const index of indices) {
          await persistLineSourceSnapshotRow({
            supabase: req.supabase,
            row: rowsToUpsert[index]!,
          });
        }
        // The same rule as persistTweetProjectionReports: a report from another Eastern day is history, never a live capture.
        const today = easternReportDate(new Date().toISOString());
        const reportDate = (row: (typeof rowsToUpsert)[number]) => row.tweet_posted_at && Number.isFinite(Date.parse(row.tweet_posted_at))
          ? easternReportDate(row.tweet_posted_at) : row.snapshot_date;
        try {
          forecastCaptures.push(await capturePlayerForecastSourceRows({
            supabase: req.supabase,
            rows: indices.filter((index) => !parsedCandidates[index]?.metadata?.interpretation && reportDate(rowsToUpsert[index]!) === today)
              .map((index) => rowsToUpsert[index]!) as unknown as ForecastLineSourceRow[],
          }));
        } catch (error) {
          // Preserve pending raw events so the capture-enabled pipeline can retry.
          // Legacy source ingestion retains its existing best-effort behavior.
          if (starterBoardFlags().capture) throw error;
          forecastCaptureError = error instanceof Error ? error.message : String(error);
        }
      } });
    dropFailedEvents(rowsToUpsert);
    const capturedTotal = { goalieObservations: 0, lineupSnapshots: 0, lineupAssignments: 0, conflicts: 0, jobsQueued: 0, skippedAfterStart: 0, skippedUnknownStart: 0 };
    for (const part of forecastCaptures) {
      for (const key of Object.keys(capturedTotal) as Array<keyof typeof capturedTotal>) capturedTotal[key] += part?.[key] ?? 0;
    }
    const playerForecastCapture:
      | Awaited<ReturnType<typeof capturePlayerForecastSourceRows>>
      | { error: string } = forecastCaptureError != null ? { error: forecastCaptureError } : capturedTotal;
    let playerForecastConflictEmail: { requested: boolean; error?: string } = {
      requested: false,
    };
    if ("conflicts" in playerForecastCapture && playerForecastCapture.conflicts > 0) {
      try {
        const configuredBaseUrl =
          process.env.NEXT_PUBLIC_SITE_URL ?? process.env.SITE_URL;
        const protocol = req.headers["x-forwarded-proto"] ?? "https";
        const host = req.headers.host ?? "fhfhockey.com";
        const baseUrl = configuredBaseUrl
          ? configuredBaseUrl.replace(/\/$/, "")
          : `${protocol}://${host}`;
        const response = await fetch(
          `${baseUrl}/api/v1/player-forecasts/send-conflict-review`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${process.env.CRON_SECRET ?? ""}`,
            },
          },
        );
        if (!response.ok) {
          throw new Error(`Conflict review email returned HTTP ${response.status}.`);
        }
        playerForecastConflictEmail = { requested: true };
      } catch (error) {
        playerForecastConflictEmail = {
          requested: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    let lineCombinationSync: Awaited<
      ReturnType<typeof syncLineCombinationSourceWinners>
    > & { error?: string } = {
      sourceRows: 0,
      eligibleWinners: 0,
      written: 0,
      failures: [],
    };
    try {
      lineCombinationSync = await syncLineCombinationSourceWinners({
        supabase: req.supabase,
        date: requestedDate,
      });
    } catch (error) {
      lineCombinationSync = {
        sourceRows: 0,
        eligibleWinners: 0,
        written: 0,
        failures: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
    processingStage = "projection_storage";
    const captureSkips = { skippedAfterStart: 0, skippedUnknownStart: 0 };
    await runTweetEventStage({ stage: processingStage, eventIds: parsedEvents.map((event) => event.id), failures: eventFailures,
      run: async (indices) => {
        const sources = indices.map((index) => parsedCandidates[index]!);
        const skips = await persistTweetProjectionReports(req.supabase, sources);
        captureSkips.skippedAfterStart += skips?.skippedAfterStart ?? 0;
        captureSkips.skippedUnknownStart += skips?.skippedUnknownStart ?? 0;
        await processLineSnapshotEvidence(req.supabase, sources, scheduledTeamIds);
      } });
    dropFailedEvents(rowsToUpsert);
    processingStage = "review_queue";
    let unresolvedNamesQueued = 0;
    await runTweetEventStage({ stage: processingStage, eventIds: parsedEvents.map((event) => event.id), failures: eventFailures,
      run: async (indices) => {
        unresolvedNamesQueued += await persistUnresolvedPlayerNames({
          supabase: req.supabase,
          rows: indices.map((index) => rowsToUpsert[index]!),
        });
      } });
    dropFailedEvents(rowsToUpsert);
    processingStage = "event_finalization";
    const processedEventUpdates = parsedCandidates.map((candidate, index) => {
      const event = parsedEvents[index]!;
      return {
        id: event.id,
        processing_status:
          candidate.nhlFilterStatus === "accepted" ? "processed" : "rejected",
        raw_payload: {
          ...(event.raw_payload ?? {}),
          lineSourceProcessing: {
            processedAt: new Date().toISOString(),
            captureKey: rowsToUpsert[index]?.capture_key ?? null,
            teamCaptures: parsedCandidates.flatMap((claim, claimIndex) => parsedEvents[claimIndex]?.id === event.id ? [{
              captureKey: rowsToUpsert[claimIndex]?.capture_key ?? null, teamId: claim.team?.id ?? null,
              nhlFilterStatus: claim.nhlFilterStatus,
            }] : []),
            sourceGroup: event.source_group,
            sourceKey: event.source_key,
            classification: candidate.classification,
            primaryTextSource: candidate.primaryTextSource ?? null,
            detectedLeague: candidate.detectedLeague,
            nhlFilterStatus: candidate.nhlFilterStatus,
            nhlFilterReason: candidate.nhlFilterReason,
            tweetUrl: candidate.tweetUrl ?? null,
            quotedTweetUrl: candidate.quotedTweetUrl ?? null,
            quotedTweetId: candidate.quotedTweetId ?? null,
            keywordHits: candidate.keywordHits ?? [],
            teamId: candidate.team?.id ?? null,
            teamAbbreviation: candidate.team?.abbreviation ?? null,
          },
        },
        updated_at: nowIso,
      };
    }).filter((_update, index) => parsedEvents.findIndex((event) => event.id === parsedEvents[index]!.id) === index);

    for (const update of [...deferredEventUpdates, ...processedEventUpdates]) {
      const { error } = await req.supabase
        .from("line_source_ifttt_events" as any)
        .update({
          processing_status: update.processing_status,
          raw_payload: update.raw_payload,
          updated_at: update.updated_at,
        })
        .eq("id", update.id);
      if (error) eventFailures.set(update.id, { stage: processingStage, error });
    }
    const everyFailure = everyTweetEventFailed(eventFailures, pendingEvents);
    if (everyFailure !== undefined) throw everyFailure;

    await finishTweetEvents(req.supabase, pendingEvents.filter((event) => !eventFailures.has(event.id)
      && processedEventUpdates.some((update) => update.id === event.id)));
    await settleTweetEventFailures(req.supabase, pendingEvents, eventFailures);
    await failTweetEvents(req.supabase, pendingEvents, "enrichment_deferred", { class: "transient", reason: "rate_limited" });
    // A partial batch is still a failed run, so Starter Board and the audit see it; finished events stay finished.
    return res.status(eventFailures.size ? 500 : 200).json({
      success: eventFailures.size === 0,
      ...(eventFailures.size ? { partial: true, failedEvents: tweetEventFailureReport(pendingEvents, eventFailures) } : {}),
      route: "/api/v1/db/update-line-sources",
      date: requestedDate,
      batchSize,
      sourceGroup,
      sourceKeys,
      seasonId: rosterSeasonForDate(requestedDate),
      teamsLoaded: teamDirectory.length,
      scheduledGamesLoaded: scheduledGames.length,
      scheduledTeamsLoaded: scheduledTeamIds.length,
      rosterTeamsLoaded: rosters.loadedTeams.size,
      gameTeamLinksLoaded: gameIdByTeamId.size,
      summary: {
        sourcesProcessed: new Set(
          pendingEvents.map((event) => event.source_key),
        ).size,
        eventsFetched,
        eventsLoaded: pendingEvents.length,
        tweetsDiscovered: discoveredTweets.length,
        tweetsParsed: parsedCandidates.length,
        quoteTweetsResolved,
        quoteResolveAttempts: quotedTweetResolveAttemptCount,
        quoteResolveFailures: quotedTweetResolveFailedCount,
        oembedFetched: oembedFetchSuccessCount,
        oembedCacheHits: oembedBackfillCacheHitCount,
        oembedDeferred429: oembedBackfillDeferred429Count,
        oembedFailures: oembedBackfillFailedCount,
        acceptedNhl: acceptedCount,
        nonNhlRejected: nonNhlRejectedCount,
        ambiguousRejected: ambiguousRejectedCount,
        insufficientTextRejected: insufficientTextRejectedCount,
        duplicatesSkipped: duplicateCaptureKeysSkipped,
        rowsUpserted: rowsToUpsert.length,
        lineCombinationSync,
        playerForecastCapture,
        playerForecastConflictEmail,
        unresolvedNamesQueued,
        unresolvedNameEmail: { skipped: true, reason: "daily_digest" },
        eventsDeferred: deferredEventUpdates.length,
        eventsProcessed: processedEventUpdates.filter(
          (event) => event.processing_status === "processed",
        ).length,
        eventsRejected: processedEventUpdates.filter(
          (event) => event.processing_status === "rejected",
        ).length,
        eventsFailed: eventFailures.size,
        eventsWaiting: queue.waiting,
        eventsStopped: queue.closed,
        scanCapped: queue.scanCapped,
        captureSkips,
        bySourceAccount,
        bySourceKey,
      },
      discoveredTweets,
      parsedSummary,
      parsedCandidates: parsedCandidates.map((candidate, index) => ({
        sourceKey: parsedEvents[index]?.source_key ?? null,
        tweetId: candidate.tweetId,
        teamId: candidate.team?.id ?? null,
        teamAbbreviation: candidate.team?.abbreviation ?? null,
        classification: candidate.classification,
        detectedLeague: candidate.detectedLeague,
        nhlFilterStatus: candidate.nhlFilterStatus,
        nhlFilterReason: candidate.nhlFilterReason,
        goalies: candidate.goalies,
        matchedPlayerIds: candidate.matchedPlayerIds,
      })),
      message:
        "line source processor route parsed pending events, upserted source snapshots, synchronized eligible first-arrival line combinations, and updated source event statuses.",
    });
    } catch (error) {
      try { await settleTweetEventFailures(req.supabase, pendingEvents, eventFailures); }
      finally { await failTweetEvents(req.supabase, pendingEvents, processingStage, sharedTweetFailure(error)); }
      if (error instanceof ForecastScheduleError) {
        const receipt = error.receipt;
        return res.status(500).json(withCronJobTiming({
          success: false,
          error: error.message,
          scheduleRejection: {
            readStatus: receipt.readStatus,
            validationStatus: receipt.validationStatus,
            stage: receipt.stage,
            scope: { fromDate: receipt.scope.fromDate, throughDate: receipt.scope.throughDate, teamId: receipt.scope.teamId },
            discoveredGames: receipt.discoveredGames,
            checkedGames: receipt.checkedGames,
            unreadGames: receipt.unreadGames,
            reasons: receipt.reasons,
            rejectedGames: receipt.rejectedGames.slice(0, 5).map(({ gameId, reasons }) => ({ gameId, reasons })),
            rejectedGameCount: receipt.rejectedGames.length,
            rejectedGameSampleTruncated: receipt.rejectedGames.length > 5,
          },
        }, startedAt));
      }
      throw error;
    }
  }),
  {
    jobName: "/api/v1/db/update-line-sources",
    // The starter board polls this processor every minute; empty polls are
    // most audit rows and carry no information. Work and failures stay audited.
    // Snapshot reconciliation can write on an empty queue without appearing
    // in the processor summary, so keep those receipts while it is enabled.
    skipAuditWhenNoOp: (body) => !lineSnapshotFlags().observations && isEmptyQueueProcessorRun(body),
  },
);
