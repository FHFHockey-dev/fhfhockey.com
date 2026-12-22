import { claimTweetEvents, finishTweetEvents, failTweetEvents, pinTweetEnrichment, selectDueTweetEvents, sharedTweetFailure } from "lib/sources/tweetProcessingJobs";
import { takeTweetRetryPin } from "lib/sources/tweetRetryPolicy";
import { dropFailedTweetEvents, everyTweetEventFailed, runTweetEventStage, settleTweetEventFailures, tweetEventFailureReport,
  type TweetEventFailures } from "lib/sources/tweetEventIsolation";
import { persistTweetProjectionReports, enrichTweetInjuryHistory } from "lib/sources/tweetProjectionStorage";
import { processLineSnapshotEvidence } from "lib/lines/processor";
import { admitTweetClaimEvaluationIntake, tweetClaimEvaluationIntakeWindow } from "lib/sources/tweetClaimEvaluationIntake";
import { processTweetClaimShadowBatch } from "lib/sources/tweetClaimRegistry";
import { createLineSourceRosterContext } from "lib/sources/lineSourceRosterContext";
import { rosterSeasonForDate } from "lib/sources/playerIdentity";
import { isEmptyQueueProcessorRun } from "lib/cron/emptyQueueRun";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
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
import {
  applyLinesCccWrapperOEmbed,
  applyQuotedTweetPreference,
  buildLinesCccWrapperOEmbedDeferredState,
  buildLinesCccWrapperOEmbedFailureState,
  buildLinesCccWrapperOEmbedSuccessState,
  buildLinesCccSourceFromIftttEvent,
  expandLinesCccGoalieClaims,
  fetchLinesCccTweetOEmbedAttempt,
  readLinesCccWrapperOEmbedBackfillState,
  rejectInsufficientQuoteWrapper,
  resolveLinesCccQuotedTweet,
  shouldAttemptLinesCccWrapperOEmbedBackfill,
  toLinesCccTweetOEmbedDataFromBackfillState,
  toLinesCccRow,
  type ParsedLinesCccSource,
  type LinesCccIftttEventInput,
} from "lib/sources/linesCccIngestion";
import { quotedTweetFromFxtwitterPayload } from "lib/sources/fxtwitterQueuePayload";
import adminOnly from "utils/adminOnlyMiddleware";

async function fetchPendingIftttEvents(args: {
  supabase: any;
  limit: number;
  /** Read ids only, from an offset. */
  idsFrom?: number;
  newestFirst?: boolean;
  ids?: string[];
  reprocess: boolean;
  tweetId: string | null;
}): Promise<LinesCccIftttEventInput[]> {
  let query = args.supabase
    .from("lines_ccc_ifttt_events")
    .select(args.idsFrom != null ? "id" :
      "id, source, source_account, username, text, link_to_tweet, tweet_id, tweet_created_at, created_at_label, raw_payload, received_at",
    );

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

  return (data ?? []) as LinesCccIftttEventInput[];
}

function shouldResolveQuotedTweetForCandidate(
  source: ParsedLinesCccSource,
): boolean {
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

function isLinesCccTweetTeamUniqueConflict(error: unknown): boolean {
  const message =
    typeof error === "object" && error && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : String(error ?? "");
  return (
    message.includes("lines_ccc_tweet_id_team_unique_idx") ||
    message.includes("lines_ccc_quoted_tweet_id_team_unique_idx")
  );
}

async function persistLinesCccRow(args: {
  supabase: any;
  row: ReturnType<typeof toLinesCccRow>;
}): Promise<void> {
  if (
    args.row.status === "observed" &&
    args.row.nhl_filter_status === "accepted" && !(Array.isArray(args.row.metadata?.claimTeamIds) && args.row.metadata.claimTeamIds.length > 1) &&
    args.row.tweet_id &&
    args.row.team_id
  ) {
    const { error: staleSnapshotError } = await args.supabase
      .from("lines_ccc" as any)
      .update({
        status: "superseded",
        updated_at: new Date().toISOString(),
      })
      .eq("tweet_id", args.row.tweet_id)
      .eq("status", "observed")
      .eq("nhl_filter_status", "accepted")
      .neq("team_id", args.row.team_id)
      .neq("capture_key", args.row.capture_key);

    if (staleSnapshotError) throw staleSnapshotError;

    const { error: staleUnresolvedError } = await args.supabase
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

    if (staleUnresolvedError) throw staleUnresolvedError;
  }

  const { error } = await args.supabase
    .from("lines_ccc" as any)
    .upsert([args.row] as any, {
      onConflict: "capture_key",
    });
  if (!error) return;

  if (
    !isLinesCccTweetTeamUniqueConflict(error) ||
    args.row.status !== "observed" ||
    args.row.nhl_filter_status !== "accepted" ||
    !args.row.team_id ||
    (!args.row.tweet_id && !args.row.quoted_tweet_id)
  ) {
    throw error;
  }

  const query = args.row.tweet_id
    ? args.supabase
        .from("lines_ccc" as any)
        .update(args.row as any)
        .eq("tweet_id", args.row.tweet_id)
    : args.supabase
        .from("lines_ccc" as any)
        .update(args.row as any)
        .eq("quoted_tweet_id", args.row.quoted_tweet_id);

  const { error: updateError } = await query
    .eq("team_id", args.row.team_id)
    .eq("status", "observed")
    .eq("nhl_filter_status", "accepted");

  if (updateError) throw updateError;
}

export default withCronJobAudit(
  adminOnly(async (req, res) => {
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
    const readEvents = (read: { limit: number; idsFrom?: number; newestFirst?: boolean; ids?: string[] }) => fetchPendingIftttEvents({
      supabase: req.supabase,
      reprocess,
      tweetId: requestedTweetId,
      ...read,
    });
    const queueReader = {
      page: (limit: number) => readEvents({ limit }),
      ids: async (idsFrom: number, limit: number, newestFirst: boolean) => (await readEvents({ idsFrom, limit, newestFirst })).map((event) => event.id),
      rows: (ids: string[]) => readEvents({ ids, limit: ids.length }),
    };
    const queue = reprocess || requestedTweetId || tweetClaimEvaluationIntakeWindow()
      ? { events: await readEvents({ limit: batchSize }), waiting: 0, closed: 0, scanCapped: 0 }
      : await selectDueTweetEvents(req.supabase, "lines_ccc_ifttt_events", batchSize, queueReader);
    let eventRows = queue.events;
    const eventsFetched = eventRows.length + queue.closed;
    const intake = await admitTweetClaimEvaluationIntake(req.supabase,"lines_ccc_ifttt_events",eventRows);
    if (intake.active && !intake.events.length) return res.json({ success: true,mode: "claim_shadow_stopped",reason: intake.reason,
      delivery: "not_requested",summary: { eventsFetched,eventsLoaded: 0,eventsProcessed: 0 } });
    eventRows = intake.events;
    if (!eventRows.length) {
      return res.json({ success: true, route: "/api/v1/db/update-lines-ccc", date: requestedDate,
        batchSize, summary: { eventsFetched, eventsLoaded: 0, eventsProcessed: 0, eventsRejected: 0, rowsUpserted: 0,
          eventsWaiting: queue.waiting, eventsStopped: queue.closed, scanCapped: queue.scanCapped },
        message: "No pending source events." });
    }
    const currentSeason = await getCurrentSeason();
    const teamDirectory = buildTeamDirectory(
      await getTeams(currentSeason.seasonId, { mode: "current-canonical" }),
    );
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
    const pendingEvents = await claimTweetEvents(req.supabase, "lines_ccc_ifttt_events", eventRows, reprocess);
    const discoveredTweets = pendingEvents
      .map((event) => ({
        eventId: event.id,
        tweetId: event.tweet_id ?? extractTweetId(event.link_to_tweet),
        tweetUrl: normalizeTweetUrl(event.link_to_tweet, event.tweet_id),
        sourceAccount: event.source_account,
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
    const parsedEvents: LinesCccIftttEventInput[] = [];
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
              linesCccQuote: quoteResolutionState,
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
      const shadow = await processTweetClaimShadowBatch({ supabase: req.supabase, table: "lines_ccc_ifttt_events",
        sources: parsedCandidates, events: parsedEvents, pendingEvents, deferredUpdates: deferredEventUpdates });
      return res.json({ success: true, route: "/api/v1/db/update-lines-ccc", date: requestedDate, ...shadow });
    }

    processingStage = "injury_history";
    await runTweetEventStage({ stage: processingStage, eventIds: parsedEvents.map((event) => event.id), failures: eventFailures,
      run: (indices) => enrichTweetInjuryHistory(req.supabase, indices.map((index) => parsedCandidates[index]!)) });
    dropFailedEvents();
    processingStage = "snapshot_storage";
    const rowsToUpsert = parsedCandidates.map((candidate, index) =>
      toLinesCccRow({
        source: candidate,
        rosterEntries: candidate.team
          ? (eventRosters.get(parsedEvents[index]!.id)?.rosterByTeam.get(candidate.team.id) ?? [])
          : [],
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

    await runTweetEventStage({ stage: processingStage, eventIds: parsedEvents.map((event) => event.id), failures: eventFailures,
      run: async (indices) => {
        for (const index of indices) {
          await persistLinesCccRow({
            supabase: req.supabase,
            row: rowsToUpsert[index]!,
          });
        }
      } });
    dropFailedEvents(rowsToUpsert);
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
          linesCccProcessing: {
            processedAt: new Date().toISOString(),
            captureKey: rowsToUpsert[index]?.capture_key ?? null,
            teamCaptures: parsedCandidates.flatMap((claim, claimIndex) => parsedEvents[claimIndex]?.id === event.id ? [{
              captureKey: rowsToUpsert[claimIndex]?.capture_key ?? null, teamId: claim.team?.id ?? null,
              nhlFilterStatus: claim.nhlFilterStatus,
            }] : []),
            classification: candidate.classification,
            primaryTextSource: candidate.primaryTextSource ?? null,
            detectedLeague: candidate.detectedLeague,
            nhlFilterStatus: candidate.nhlFilterStatus,
            nhlFilterReason: candidate.nhlFilterReason,
            tweetUrl: candidate.tweetUrl ?? null,
            quotedTweetUrl: candidate.quotedTweetUrl ?? null,
            quotedTweetId: candidate.quotedTweetId ?? null,
            keywordHits: candidate.keywordHits ?? [],
            structureSignals:
              (candidate.metadata?.primaryStructureSignals as Record<
                string,
                unknown
              > | null) ?? null,
            oembedWrapperStatus:
              readLinesCccWrapperOEmbedBackfillState(event.raw_payload)
                ?.status ?? null,
            teamId: candidate.team?.id ?? null,
            teamAbbreviation: candidate.team?.abbreviation ?? null,
          },
        },
        updated_at: nowIso,
      };
    }).filter((_update, index) => parsedEvents.findIndex((event) => event.id === parsedEvents[index]!.id) === index);

    for (const update of [...deferredEventUpdates, ...processedEventUpdates]) {
      const { error } = await req.supabase
        .from("lines_ccc_ifttt_events" as any)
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
      route: "/api/v1/db/update-lines-ccc",
      date: requestedDate,
      batchSize,
      seasonId: rosterSeasonForDate(requestedDate),
      teamsLoaded: teamDirectory.length,
      scheduledGamesLoaded: scheduledGames.length,
      scheduledTeamsLoaded: scheduledTeamIds.length,
      rosterTeamsLoaded: rosters.loadedTeams.size,
      gameTeamLinksLoaded: gameIdByTeamId.size,
      summary: {
        sourcesProcessed: new Set(
          pendingEvents.map((event) => event.source_account),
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
      },
      discoveredTweets,
      parsedSummary,
      parsedCandidates: parsedCandidates.map((candidate) => ({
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
        "lines_ccc processor route parsed pending events, upserted rows, and updated source event statuses.",
    });
    } catch (error) {
      try { await settleTweetEventFailures(req.supabase, pendingEvents, eventFailures); }
      finally { await failTweetEvents(req.supabase, pendingEvents, processingStage, sharedTweetFailure(error)); }
      throw error;
    }
  }),
  {
    jobName: "/api/v1/db/update-lines-ccc",
    // The starter board polls this processor every minute; empty polls are
    // most audit rows and carry no information. Work and failures stay audited.
    skipAuditWhenNoOp: isEmptyQueueProcessorRun,
  },
);
