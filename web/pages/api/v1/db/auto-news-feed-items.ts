import { writeOrdinaryNews, writeStarterNews } from "lib/sources/automaticNewsWriter";
import { readTweetNewsRosterEvidence } from "lib/sources/tweetNewsRosterEvidence";
import { fetchPlayerIdentityDirectory } from "lib/sources/playerIdentity";
import { verifiedOriginalTweetUrl } from "lib/sources/projectedLineups";
import { tweetPipelineFlags } from "lib/sources/tweetInterpretation";
import type { NextApiResponse } from "next";

import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import {
  normalizeNewsTeamId,
  resolveAutomatedNewsCardStatus,
} from "lib/newsFeed";
import {
  buildTweetNewsAmbiguousCandidate,
  buildTweetNewsAutomationCandidate,
  type TweetNewsAutomationPlayer,
  type TweetNewsAutomationReviewRow,
} from "lib/sources/tweetNewsAutomation";
import {
  buildTweetNewsInferenceDedupeKey,
  buildTweetNewsInferenceSources,
  inferTweetNewsCandidate,
  isTweetNewsInferenceEnabled,
  TWEET_NEWS_INFERENCE_PROMPT_VERSION,
  DEFAULT_TWEET_NEWS_INFERENCE_MODEL,
  type TweetNewsInferenceResult,
  type TweetNewsInferenceTeam,
} from "lib/sources/tweetNewsInference";
import { syncTweetPatternReviewItems } from "pages/api/v1/db/tweet-pattern-review";
import adminOnly from "utils/adminOnlyMiddleware";

type ExistingNewsItemRow = {
  id: string;
  source_review_item_id: string | null;
  card_status: "draft" | "published" | "archived";
  published_at: string | null;
  metadata: Record<string, unknown> | null;
  original_tweet_id?: string | null;
  updated_at?: string | null;
  source_tweet_id?: string | null;
  source_url?: string | null;
  tweet_url?: string | null;
  source_label?: string | null;
  source_account?: string | null;
  team_id?: number | null;
  team_abbreviation?: string | null;
  headline?: string | null;
  blurb?: string | null;
  category?: string | null;
  subcategory?: string | null;
  observed_at?: string | null;
};

/** The news_feed_items columns a run writes, read back so an unchanged card is not rewritten. */
const EXISTING_NEWS_ITEM_COLUMNS = [
  "id", "source_review_item_id", "card_status", "published_at", "metadata", "original_tweet_id", "source_tweet_id",
  "source_url", "tweet_url", "source_label", "source_account", "team_id", "team_abbreviation", "headline", "blurb",
  "category", "subcategory", "observed_at", "updated_at",
].join(", ");
const EXISTING_FETCH_CHUNK = 100;

type TweetNewsInferenceStateRow = {
  id: string;
  status: "processing" | "published" | "review" | "error";
  attempts: number;
  lease_expires_at: string | null;
  next_attempt_at: string | null;
  updated_at: string;
};

function parseLimit(
  value: string | string[] | undefined,
  fallback = 200,
): number {
  const rawValue = Array.isArray(value) ? value[0] : value;
  const parsed = rawValue ? Number.parseInt(rawValue, 10) : fallback;
  return Number.isFinite(parsed)
    ? Math.min(Math.max(parsed, 1), 1000)
    : fallback;
}

function parseBooleanFlag(value: string | string[] | undefined): boolean {
  const rawValue = Array.isArray(value) ? value[0] : value;
  return rawValue === "1" || rawValue === "true" || rawValue === "yes";
}

function isLocalDevRequest(req: any): boolean {
  const host = typeof req.headers?.host === "string" ? req.headers.host : "";
  const hostname = host.toLowerCase().split(":")[0];
  return (
    process.env.NODE_ENV !== "production" &&
    (hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1")
  );
}

function parseString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isOrdinaryAutomaticCard(card: ExistingNewsItemRow): boolean {
  return card.metadata?.ordinaryNewsWriteProtocol === "automatic_linked_v1" && card.card_status !== "archived";
}

function getAutomationMetadata(
  metadata: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const automation = metadata?.automation;
  return automation && typeof automation === "object"
    ? (automation as Record<string, unknown>)
    : null;
}

function isConfirmedStarter(card: { category?: string | null; subcategory?: string | null } | null): boolean {
  return card?.category === "GOALIE START" && card.subcategory === "CONFIRMED STARTER";
}

function canUpdateExistingNewsItem(args: {
  existing: ExistingNewsItemRow | null;
  candidate: { category: string; subcategory: string | null };
}): boolean {
  if (!args.existing) return true;
  if (isConfirmedStarter(args.existing) || isConfirmedStarter(args.candidate)) return false;
  return isOrdinaryAutomaticCard(args.existing);
}

type AutomationReviewRow = TweetNewsAutomationReviewRow & { updated_at: string; source_row_key: string; reviewed_at: string | null };

async function fetchReviewRows(args: {
  supabase: any;
  limit: number;
  reviewItemId: string | null;
  daysBack: number | null;
}): Promise<AutomationReviewRow[]> {
  let query = args.supabase
    .from("tweet_pattern_review_items" as any)
    .select(
      [
        "id",
        "source_account",
        "source_row_key",
        "source_label",
        "source_handle",
        "author_name",
        "source_created_at",
        "tweet_id",
        "tweet_url",
        "source_url",
        "quoted_tweet_url",
        "team_id",
        "team_abbreviation",
        "parser_classification",
        "parser_filter_status",
        "parser_filter_reason",
        "review_text",
        "raw_text",
        "enriched_text",
        "quoted_text",
        "review_status",
        "reviewed_at",
        "reviewed_category",
        "reviewed_subcategory",
        "selected_highlights",
        "review_assignments",
        "notes",
        "metadata",
        "created_at",
        "updated_at",
      ].join(", "),
    )
    .neq("review_status", "ignored")
    .order("source_created_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(args.limit);

  if (args.reviewItemId) {
    query = query.eq("id", args.reviewItemId);
  }
  if (args.daysBack && args.daysBack > 0) {
    const cutoff = new Date(
      Date.now() - args.daysBack * 24 * 60 * 60 * 1000,
    ).toISOString();
    query = query.gte("source_created_at", cutoff);
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as AutomationReviewRow[];
}

async function fetchPlayers(args: {
  supabase: any;
}): Promise<TweetNewsAutomationPlayer[]> {
  return (await fetchPlayerIdentityDirectory(args.supabase)).map((player) => ({
    id: player.playerId, fullName: player.fullName, lastName: player.lastName, aliases: player.aliases, position: player.position ?? null,
    team_id: player.teamId ?? null,
  }));
}

async function fetchTeams(args: {
  supabase: any;
}): Promise<TweetNewsInferenceTeam[]> {
  const { data, error } = await args.supabase
    .from("teams" as any)
    .select("id, abbreviation, name");
  if (error) throw error;

  return ((data ?? []) as Array<Record<string, unknown>>)
    .map((row) => ({
      id: Number(row.id),
      abbreviation:
        typeof row.abbreviation === "string" ? row.abbreviation : "",
      name: typeof row.name === "string" ? row.name : "",
    }))
    .filter(
      (team) =>
        Number.isFinite(team.id) && Boolean(team.abbreviation) && Boolean(team.name),
    );
}

async function claimTweetNewsInference(args: {
  supabase: any;
  row: TweetNewsAutomationReviewRow;
  dedupeKey: string;
  model: string;
  nowIso: string;
}): Promise<string | null> {
  const leaseExpiresAt = new Date(
    Date.parse(args.nowIso) + 3 * 60 * 1000,
  ).toISOString();
  const insertPayload = {
    review_item_id: args.row.id,
    source_tweet_id: args.row.tweet_id,
    dedupe_key: args.dedupeKey,
    status: "processing",
    attempts: 1,
    model: args.model,
    prompt_version: TWEET_NEWS_INFERENCE_PROMPT_VERSION,
    lease_expires_at: leaseExpiresAt,
    created_at: args.nowIso,
    updated_at: args.nowIso,
  };
  const { data: inserted, error: insertError } = await args.supabase
    .from("tweet_news_inference_state" as any)
    .insert(insertPayload)
    .select("id")
    .maybeSingle();
  if (!insertError && inserted?.id) return String(inserted.id);
  if (insertError?.code !== "23505") throw insertError;

  const { data: existing, error: existingError } = await args.supabase
    .from("tweet_news_inference_state" as any)
    .select(
      "id, status, attempts, lease_expires_at, next_attempt_at, updated_at",
    )
    .eq("dedupe_key", args.dedupeKey)
    .maybeSingle();
  if (existingError) throw existingError;
  const state = existing as TweetNewsInferenceStateRow | null;
  if (!state || state.status === "published" || state.status === "review") {
    return null;
  }

  const nowMs = Date.parse(args.nowIso);
  const retryAt = Date.parse(
    state.status === "processing"
      ? state.lease_expires_at ?? ""
      : state.next_attempt_at ?? "",
  );
  if (Number.isFinite(retryAt) && retryAt > nowMs) return null;

  const { data: reclaimed, error: reclaimError } = await args.supabase
    .from("tweet_news_inference_state" as any)
    .update({
      status: "processing",
      attempts: Math.max(Number(state.attempts) || 0, 0) + 1,
      error: null,
      lease_expires_at: leaseExpiresAt,
      next_attempt_at: null,
      updated_at: args.nowIso,
    })
    .eq("id", state.id)
    .eq("updated_at", state.updated_at)
    .select("id")
    .maybeSingle();
  if (reclaimError) throw reclaimError;
  return reclaimed?.id ? String(reclaimed.id) : null;
}

async function completeTweetNewsInference(args: {
  supabase: any;
  stateId: string;
  result: TweetNewsInferenceResult;
  candidate: NonNullable<ReturnType<typeof buildTweetNewsAutomationCandidate>>;
  nowIso: string;
}): Promise<void> {
  const { error } = await args.supabase
    .from("tweet_news_inference_state" as any)
    .update({
      status:
        args.candidate.cardStatus === "published" ? "published" : "review",
      decision: args.result.decision,
      category: args.candidate.category,
      subcategory: args.candidate.subcategory,
      verification_state: args.result.verificationState,
      confidence: args.result.confidence,
      result: args.result,
      evidence: args.result.evidence,
      error: null,
      lease_expires_at: null,
      next_attempt_at: null,
      updated_at: args.nowIso,
    })
    .eq("id", args.stateId);
  if (error) throw error;
}

async function failTweetNewsInference(args: {
  supabase: any;
  stateId: string;
  error: unknown;
  nowIso: string;
}): Promise<void> {
  const nextAttemptAt = new Date(
    Date.parse(args.nowIso) + 30 * 60 * 1000,
  ).toISOString();
  const { error } = await args.supabase
    .from("tweet_news_inference_state" as any)
    .update({
      status: "error",
      error:
        args.error instanceof Error
          ? args.error.message.slice(0, 1000)
          : String(args.error).slice(0, 1000),
      lease_expires_at: null,
      next_attempt_at: nextAttemptAt,
      updated_at: args.nowIso,
    })
    .eq("id", args.stateId);
  if (error) throw error;
}

async function fetchExistingNewsItems(args: {
  supabase: any;
  reviewItemIds: string[];
}): Promise<Map<string, ExistingNewsItemRow>> {
  if (args.reviewItemIds.length === 0) return new Map();

  const rows: ExistingNewsItemRow[] = [];
  for (let index = 0; index < args.reviewItemIds.length; index += EXISTING_FETCH_CHUNK) {
    const { data, error } = await args.supabase
      .from("news_feed_items" as any)
      .select(EXISTING_NEWS_ITEM_COLUMNS)
      .in("source_review_item_id", args.reviewItemIds.slice(index, index + EXISTING_FETCH_CHUNK));
    if (error) throw error;
    rows.push(...((data ?? []) as ExistingNewsItemRow[]));
  }

  return new Map(rows.filter(row => row.source_review_item_id).map(row => [row.source_review_item_id!, row]));
}

export type PersistNewsItemAction = "inserted" | "updated" | "unchanged" | "duplicate_original" | "protected_existing" | "protected_review";

function originalIdForCard(sourceUrl: string | null) {
  return verifiedOriginalTweetUrl(sourceUrl)?.match(/\/status\/(\d+)/)?.[1] ?? null;
}

/** Free a previously misattributed card's original ID before its own report needs that ID in this batch. */
export function orderNewsOriginalCorrections<T extends { row: { id: string }; candidate: { sourceUrl: string | null } }>(
  entries: T[], existing: ReadonlyMap<string, Pick<ExistingNewsItemRow, "original_tweet_id">>,
): T[] {
  const incoming = new Map(entries.map(entry => [entry.row.id, originalIdForCard(entry.candidate.sourceUrl)]));
  const wanted = new Set(incoming.values());
  const corrections: T[] = [], remaining: T[] = [];
  for (const entry of entries) {
    const prior = existing.get(entry.row.id)?.original_tweet_id, next = incoming.get(entry.row.id);
    if (prior && next && prior !== next && wanted.has(prior)) corrections.push(entry);
    else remaining.push(entry);
  }
  return [...corrections, ...remaining];
}

/**
 * Write one automated card. One card per original tweet (news_feed_items.original_tweet_id is unique): when another
 * card already holds this candidate's original, that card wins and nothing is written ("duplicate_original"), for a
 * new item and for an item with its own older card alike (a relay whose source URL later resolved to the original
 * collided on update, 2026-11-09). A relay takes over the holder only to publish a draft automated card. An unchanged
 * card and unchanged players are not rewritten.
 */
export async function persistAutomatedNewsItem(args: {
  supabase: any;
  existing: ExistingNewsItemRow | null;
  candidate: NonNullable<ReturnType<typeof buildTweetNewsAutomationCandidate>>;
  validTeamIds: ReadonlySet<number>;
  nowIso: string;
  review?: AutomationReviewRow;
  attachAssignments?: boolean;
}): Promise<{ itemId: string | null; action: PersistNewsItemAction; assignmentsSynced?: number }> {
  const starter = isConfirmedStarter(args.candidate);
  if (args.existing && (starter || isConfirmedStarter(args.existing) || !isOrdinaryAutomaticCard(args.existing))) {
    return { itemId: args.existing.id, action: "protected_existing" };
  }
  const originalSource = tweetPipelineFlags().publishing ? verifiedOriginalTweetUrl(args.candidate.sourceUrl) : null;
  const originalId = tweetPipelineFlags().publishing ? originalIdForCard(args.candidate.sourceUrl) : null;
  const findOriginalHolder = async (): Promise<ExistingNewsItemRow | null> => {
    const holder = await args.supabase.from("news_feed_items" as any).select(EXISTING_NEWS_ITEM_COLUMNS).eq("original_tweet_id", originalId).maybeSingle();
    if (holder.error) throw holder.error;
    return (holder.data as ExistingNewsItemRow | null) ?? null;
  };
  if (originalId && args.existing?.original_tweet_id !== originalId) {
    const holder = await findOriginalHolder();
    if (holder && holder.id !== args.existing?.id) {
      const takeOver = !args.existing && !starter && !isConfirmedStarter(holder) && holder.card_status === "draft" && args.candidate.cardStatus === "published"
        && isOrdinaryAutomaticCard(holder);
      if (!takeOver) return { itemId: holder.id, action: "duplicate_original" };
      args.existing = holder;
    }
  }
  const cardStatus = resolveAutomatedNewsCardStatus({
    existingStatus: args.existing?.card_status,
    candidateStatus: args.candidate.cardStatus,
  });
  const payload = {
    ...(tweetPipelineFlags().publishing ? { original_tweet_id: originalId } : {}),
    source_review_item_id: args.candidate.reviewItemId,
    source_tweet_id: args.candidate.sourceTweetId,
    source_url: args.candidate.sourceUrl,
    tweet_url: args.candidate.tweetUrl,
    source_label: args.candidate.sourceLabel,
    source_account: args.candidate.sourceAccount,
    team_id: normalizeNewsTeamId(args.candidate.teamId, args.validTeamIds),
    team_abbreviation: args.candidate.teamAbbreviation,
    headline: args.candidate.headline,
    blurb: args.candidate.blurb,
    category: args.candidate.category,
    subcategory: args.candidate.subcategory,
    card_status: cardStatus,
    observed_at: args.candidate.observedAt,
    published_at:
      args.existing?.published_at ??
      (args.candidate.cardStatus === "published"
        ? args.candidate.publishedAt
        : null),
    metadata: args.candidate.metadata,
    updated_at: args.nowIso,
  };

  const reviewAssignments = args.attachAssignments && args.review?.review_status === "pending"
    && (args.review.review_assignments ?? []).length === 0 ? args.candidate.reviewAssignments : [];

  if (starter && args.candidate.cardStatus === "published") {
    if (!args.review || !originalId || args.candidate.playerAssignments.length !== 1) {
      return { itemId: null, action: "protected_review" };
    }
    const row = args.review;
    return writeStarterNews({
      p_expected_review: {
        updated_at: row.updated_at, review_text: row.review_text ?? null, raw_text: row.raw_text ?? null,
        enriched_text: row.enriched_text ?? null, quoted_text: row.quoted_text ?? null, metadata: row.metadata,
        team_id: row.team_id, team_abbreviation: row.team_abbreviation, source_created_at: row.source_created_at,
        automatic_review_assignments: reviewAssignments,
      },
      p_card: { ...payload, source_url: originalSource, tweet_url: originalSource },
      p_players: args.candidate.playerAssignments.map(player => ({
        player_id: player.playerId, player_name: player.playerName, team_id: normalizeNewsTeamId(player.teamId, args.validTeamIds),
      })),
    });
  }

  const row = args.review;
  if (!row?.updated_at || !row.source_row_key || row.metadata?.goalieNewsReviewCustody !== "source_only"
    || row.review_status !== "pending") {
    return { itemId: null, action: "protected_review" };
  }
  const existing = args.existing;
  return writeOrdinaryNews({
    p_expected_review: {
      id: row.id, updated_at: row.updated_at, review_status: row.review_status, reviewed_at: row.reviewed_at ?? null,
      reviewed_category: row.reviewed_category ?? null, reviewed_subcategory: row.reviewed_subcategory ?? null,
      notes: row.notes ?? null, review_assignments: row.review_assignments ?? null,
      selected_highlights: row.selected_highlights ?? null, metadata: row.metadata,
      source_row_key: row.source_row_key, source_created_at: row.source_created_at, team_id: row.team_id,
      team_abbreviation: row.team_abbreviation, review_text: row.review_text, raw_text: row.raw_text,
      enriched_text: row.enriched_text, quoted_text: row.quoted_text,
    },
    p_expected_existing: existing ? {
      id: existing.id, source_review_item_id: existing.source_review_item_id, updated_at: existing.updated_at ?? null,
      metadata: existing.metadata, card_status: existing.card_status, original_tweet_id: existing.original_tweet_id ?? null,
      published_at: existing.published_at, category: existing.category ?? null, subcategory: existing.subcategory ?? null,
    } : null,
    p_card: payload,
    p_players: args.candidate.playerAssignments.map(player => ({
      player_id: player.playerId, player_name: player.playerName,
      team_id: normalizeNewsTeamId(player.teamId, args.validTeamIds),
    })),
    p_review_assignments: reviewAssignments,
  });
}

export default withCronJobAudit(
  adminOnly(async (req: any, res: NextApiResponse) => {
    if (req.method !== "POST" && req.method !== "GET") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({
        success: false,
        message: "Method not allowed.",
      });
    }

    const limit = parseLimit(req.query.limit, 200);
    const flags = tweetPipelineFlags();
    const dryRun = (flags.interpretation && !flags.publishing) || (
      req.query.dryRun === undefined
        ? req.method === "GET" && isLocalDevRequest(req)
        : parseBooleanFlag(req.query.dryRun));
    const includeAmbiguous = req.query.includeAmbiguous
      ? parseBooleanFlag(req.query.includeAmbiguous)
      : true;
    const attachAssignments = !parseBooleanFlag(req.query.skipAssignmentSync);
    const syncFirst = !dryRun && !parseBooleanFlag(req.query.skipReviewSync);
    const reviewItemId = parseString(req.query.reviewItemId);
    const daysBack = req.query.daysBack ? Number(req.query.daysBack) : null;
    const nowIso = new Date().toISOString();
    const syncSummary = syncFirst
      ? await syncTweetPatternReviewItems({
          supabase: req.supabase,
          perSourceLimit: parseLimit(req.query.perSourceLimit, 500),
        })
      : null;
    const rows = await fetchReviewRows({
      supabase: req.supabase,
      limit,
      reviewItemId,
      daysBack: Number.isFinite(daysBack) ? daysBack : null,
    });
    const [players, teams] = await Promise.all([
      rows.some(row => readTweetNewsRosterEvidence(row) === null) ? fetchPlayers({ supabase: req.supabase }) : [],
      fetchTeams({ supabase: req.supabase }),
    ]);
    const validTeamIds = new Set(teams.map((team) => team.id));
    const existingByReviewItemId = await fetchExistingNewsItems({
      supabase: req.supabase,
      reviewItemIds: rows.map((row) => row.id),
    });

    let candidates = rows
      .map((row) => ({
        row,
        candidate:
          buildTweetNewsAutomationCandidate({
            row,
            players,
            nowIso,
          }) ??
          (includeAmbiguous
            ? buildTweetNewsAmbiguousCandidate({
                row,
                players,
                nowIso,
              })
            : null),
      }))
      .filter(
        (
          entry,
        ): entry is {
          row: AutomationReviewRow;
          candidate: NonNullable<
            ReturnType<typeof buildTweetNewsAutomationCandidate>
          >;
        } => Boolean(entry.candidate),
      );
    const inferenceEnabled = isTweetNewsInferenceEnabled();
    const inferenceLimit = Math.min(parseLimit(req.query.inferenceLimit, 8), 12);
    const inferenceModel =
      process.env.TWEET_NEWS_INFERENCE_MODEL ??
      DEFAULT_TWEET_NEWS_INFERENCE_MODEL;
    let inferenceAttempted = 0;
    let inferencePublished = 0;
    let inferenceReview = 0;
    let inferenceSkippedClaim = 0;
    let inferenceErrors = 0;
    const pendingInferenceCompletions = new Map<
      string,
      { stateId: string; result: TweetNewsInferenceResult }
    >();

    if (inferenceEnabled && !dryRun) {
      const nextCandidates = [...candidates];
      for (let index = 0; index < nextCandidates.length; index += 1) {
        if (inferenceAttempted >= inferenceLimit) break;
        const entry = nextCandidates[index]!;
        const automation = getAutomationMetadata(entry.candidate.metadata);
        if (automation?.dictionaryGap !== true) continue;
        if (
          !canUpdateExistingNewsItem({
            existing: existingByReviewItemId.get(entry.row.id) ?? null,
            candidate: entry.candidate,
          })
        ) {
          continue;
        }

        const sources = buildTweetNewsInferenceSources(entry.row);
        if (sources.length === 0) continue;
        const dedupeKey = buildTweetNewsInferenceDedupeKey({
          row: entry.row,
          sources,
          model: inferenceModel,
          players,
        });
        const stateId = await claimTweetNewsInference({
          supabase: req.supabase,
          row: entry.row,
          dedupeKey,
          model: inferenceModel,
          nowIso,
        });
        if (!stateId) {
          inferenceSkippedClaim += 1;
          continue;
        }

        inferenceAttempted += 1;
        try {
          const inferred = await inferTweetNewsCandidate({
            row: entry.row,
            players,
            teams,
            model: inferenceModel,
            nowIso,
          });
          nextCandidates[index] = {
            row: entry.row,
            candidate: inferred.candidate,
          };
          pendingInferenceCompletions.set(entry.row.id, {
            stateId,
            result: inferred.result,
          });
          if (inferred.candidate.cardStatus === "published") {
            inferencePublished += 1;
          } else {
            inferenceReview += 1;
          }
        } catch (error) {
          inferenceErrors += 1;
          await failTweetNewsInference({
            supabase: req.supabase,
            stateId,
            error,
            nowIso,
          });
        }
      }
      candidates = nextCandidates;
    }
    const writableCandidates = candidates.filter(({ row, candidate }) =>
      canUpdateExistingNewsItem({
        existing: existingByReviewItemId.get(row.id) ?? null,
        candidate,
      }),
    );

    let insertedCount = 0;
    let updatedCount = 0;
    let unchangedCount = 0;
    let duplicateOriginalCount = 0;
    let publishedCount = 0;
    let draftCount = 0;
    let assignmentsSynced = 0;
    let protectedStarterCount = 0;
    let protectedOrdinaryCount = 0;
    const skippedExistingManual = candidates.length - writableCandidates.length;
    const sample = writableCandidates.slice(0, 12).map(({ candidate }) => ({
      ambiguityReason: getAutomationMetadata(candidate.metadata)
        ?.ambiguityReason,
      reviewItemId: candidate.reviewItemId,
      status: candidate.cardStatus,
      category: candidate.category,
      subcategory: candidate.subcategory,
      headline: candidate.headline,
      players: candidate.playerAssignments.map((player) => player.playerName),
      phrases: candidate.reviewAssignments.flatMap(
        (assignment) => assignment.highlightPhrases,
      ),
      candidatePhrases:
        getAutomationMetadata(candidate.metadata)?.candidatePhrases ?? [],
    }));

    if (!dryRun) {
      const ordered = flags.publishing ? orderNewsOriginalCorrections(writableCandidates, existingByReviewItemId) : writableCandidates;
      for (const { row, candidate } of ordered) {
        const existing = existingByReviewItemId.get(row.id) ?? null;
        const result = await persistAutomatedNewsItem({
          supabase: req.supabase,
          existing,
          candidate,
          validTeamIds,
          nowIso,
          review: row,
          attachAssignments,
        });
        const protectedStarter = isConfirmedStarter(candidate) && candidate.cardStatus === "published";
        if (result.action === "protected_review" || result.action === "protected_existing") {
          if (protectedStarter) protectedStarterCount += 1;
          else protectedOrdinaryCount += 1;
          continue;
        }
        if (result.action === "inserted") insertedCount += 1;
        if (result.action === "updated") updatedCount += 1;
        if (result.action === "unchanged") unchangedCount += 1;
        if (result.action === "duplicate_original") {
          duplicateOriginalCount += 1;
          continue;
        }
        if (candidate.cardStatus === "published") publishedCount += 1;
        if (candidate.cardStatus === "draft") draftCount += 1;

        assignmentsSynced += result.assignmentsSynced ?? 0;
        const inferenceCompletion = pendingInferenceCompletions.get(row.id);
        if (inferenceCompletion) {
          await completeTweetNewsInference({
            supabase: req.supabase,
            stateId: inferenceCompletion.stateId,
            result: inferenceCompletion.result,
            candidate,
            nowIso,
          });
        }
      }
    } else {
      publishedCount = writableCandidates.filter(
        ({ candidate }) => candidate.cardStatus === "published",
      ).length;
      draftCount = writableCandidates.filter(
        ({ candidate }) => candidate.cardStatus === "draft",
      ).length;
    }

    return res.json({
      success: true,
      dryRun,
      summary: {
        reviewSync: syncSummary,
        rowsLoaded: rows.length,
        includeAmbiguous,
        candidates: candidates.length,
        writableCandidates: writableCandidates.length,
        ambiguousCandidates: candidates.filter(
          ({ candidate }) =>
            getAutomationMetadata(candidate.metadata)?.dictionaryGap === true,
        ).length,
        autoPublishCandidates: candidates.filter(
          ({ candidate }) => candidate.cardStatus === "published",
        ).length,
        skippedExistingManual,
        insertedCount,
        updatedCount,
        unchangedCount,
        duplicateOriginalCount,
        publishedCount,
        draftCount,
        assignmentsSynced,
        protectedStarterCount,
        protectedOrdinaryCount,
        inference: {
          enabled: inferenceEnabled,
          model: inferenceModel,
          promptVersion: TWEET_NEWS_INFERENCE_PROMPT_VERSION,
          limit: inferenceLimit,
          attempted: inferenceAttempted,
          published: inferencePublished,
          review: inferenceReview,
          skippedClaim: inferenceSkippedClaim,
          errors: inferenceErrors,
        },
      },
      sample,
    });
  }),
  { jobName: "/api/v1/db/auto-news-feed-items" },
);
