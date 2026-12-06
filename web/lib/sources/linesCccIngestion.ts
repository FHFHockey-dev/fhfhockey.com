import { reportedLineupRows, type ReportedLineupRows } from "./reportedDefensePair";
import { reportedScratchOccurrences, selectReportedScratches } from "./reportedScratch";
import { compareInterpretationVersions } from "./interpretationVersion";
import { reportedWarmupMatchup, warmupTeamLabelMatches } from "./reportedWarmupMatchup";
import { reportedNamedGoalieBackupPair } from "./reportedGoalieStart";
import { taggedGameTimeDecision } from "./reportedGameTimeDecision";
import { AHL_CLUB_NAMES, bulletinNamesClub, datedClubByline, readClubMedicalBulletin } from "./clubMedicalBulletin";
import { requiresRelativeGameDateReview } from "./tweetInterpretation";
import { tweetPublicationFromUrl } from "./tweetPublicationTime";
export { tweetPublicationFromUrl };
import { extractTweetPlayerEvents, type TweetPlayerEvent } from "./tweetPlayerEvents";
import { bilingualGameEvents } from "./bilingualGameReport";
import { NHL_TEXT_HINTS, teamsInfo } from "lib/teamsInfo";
import { easternReportDate, type ProjectionReport } from "./projectedLineups";
import { tweetClaimAttribution, verifiedFxSnapshotUrl } from "./tweetSourceDirectory";
import { hasMixedMedicalMoves, reportedClubRosterMoves, rosterMoveClub } from "./reportedClubRosterMoves";
import { nativeWrapperParagraphStarts, isVerifiedRelayQuoteSummary, verifiedFxRelayQuoteClocks } from "./fxtwitterQueuePayload";
import { BEAT_REPORTER_REVIEWS } from "lib/lines/beatReporters";
import { inferTweetRosterNames, type TweetRosterNameMatch, type TweetRosterScopedName } from "./tweetNameInference";
import { bulletinNamesOpponent, expectedLineupBulletin, expectedLineupEvent, expectedLineupFitsGame, reportedLineupEntries } from "./reportedLineupEntry";
import type { TweetNewsRosterEvidence } from "./tweetNewsRosterEvidence";
import { normalizeIdentityName, positionGroupSlotRole, resolvePlayerIdentity, type PlayerSlotRole } from "./playerIdentity";
import { groupedSlotRoster, prospectiveSlotRoster, type PlayerNameAliasRow } from "./playerNameAliases";
import { qualifyAliasClaim } from "./aliasReview/claim";
import { identityMentionPresent, interpretTweetUnits, lineupChangeEvents, playerPositionRole, segmentPlayerRow, surnameMentionPresent, tweetPipelineFlags, type TweetInitialsEvidence, type TweetInterpretation } from "./tweetInterpretation";
import type {
  GameDayTweetsClassification,
  RosterNameEntry,
  TeamDirectoryEntry,
} from "lib/sources/lineupSourceIngestion";
import {
  buildTeamDirectory,
  classifyGameDayTweet,
  extractOrderedRosterHitsFromTweet,
  extractStructuredPlayerGroupsFromText,
  extractStructuredNameGroupsFromTweet,
  findGameDayTweetKeywordHits,
  matchRosterNamesInTweet,
  resolveTweetNameToRosterEntry,
  rosterNamesHaveRole,
} from "lib/sources/lineupSourceIngestion";
import {
  extractTweetIdFromUrl,
  normalizeTweetStatusUrl,
  parseTweetOEmbedHtml,
  resolveTweetReferenceFromText,
} from "lib/sources/tweetLineupParsing";

export type LinesCccNhlFilterStatus =
  | "accepted"
  | "rejected_non_nhl"
  | "rejected_ambiguous"
  | "rejected_insufficient_text";

export type LinesCccPrimaryTextSource =
  | "wrapper_oembed"
  | "quoted_oembed"
  | "retweet_oembed"
  | "ifttt_text"
  | "manual_fixture";

export type ParsedLinesCccSource = {
  snapshotDate: string;
  observedAt?: string | null;
  tweetPostedAt?: string | null;
  tweetPostedLabel?: string | null;
  gameId?: number | null;
  team?: TeamDirectoryEntry | null;
  sourceUrl?: string | null;
  sourceLabel?: string | null;
  sourceHandle?: string | null;
  authorName?: string | null;
  tweetId?: string | null;
  tweetUrl?: string | null;
  quotedTweetId?: string | null;
  quotedTweetUrl?: string | null;
  quotedAuthorHandle?: string | null;
  quotedAuthorName?: string | null;
  primaryTextSource?: LinesCccPrimaryTextSource | null;
  classification?: GameDayTweetsClassification | null;
  detectedLeague?: string | null;
  nhlFilterStatus: LinesCccNhlFilterStatus;
  nhlFilterReason?: string | null;
  rawText?: string | null;
  enrichedText?: string | null;
  quotedRawText?: string | null;
  quotedEnrichedText?: string | null;
  keywordHits?: string[];
  matchedPlayerIds?: number[];
  matchedNames?: string[];
  unmatchedNames?: string[];
  forwards?: string[][];
  defensePairs?: string[][];
  goalies?: string[];
  scratches?: string[];
  injuries?: string[];
  rawPayload?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
};

export type LinesCccIftttEventInput = {
  id: string;
  source: string;
  source_account: string;
  username: string | null;
  text: string | null;
  link_to_tweet: string | null;
  tweet_id: string | null;
  tweet_created_at: string | null;
  created_at_label: string | null;
  raw_payload: Record<string, unknown>;
  received_at: string;
};

export type LinesCccRow = {
  capture_key: string;
  snapshot_date: string;
  observed_at: string;
  tweet_posted_at: string | null;
  tweet_posted_label: string | null;
  game_id: number | null;
  team_id: number | null;
  team_abbreviation: string | null;
  team_name: string | null;
  source: "lines_ccc";
  source_url: string | null;
  source_label: string | null;
  source_handle: string | null;
  author_name: string | null;
  tweet_id: string | null;
  tweet_url: string | null;
  quoted_tweet_id: string | null;
  quoted_tweet_url: string | null;
  quoted_author_handle: string | null;
  quoted_author_name: string | null;
  primary_text_source: LinesCccPrimaryTextSource | null;
  classification: GameDayTweetsClassification | null;
  detected_league: string | null;
  nhl_filter_status: LinesCccNhlFilterStatus;
  nhl_filter_reason: string | null;
  status: "observed" | "rejected";
  raw_text: string | null;
  enriched_text: string | null;
  quoted_raw_text: string | null;
  quoted_enriched_text: string | null;
  keyword_hits: string[] | null;
  matched_player_ids: number[] | null;
  matched_player_names: string[] | null;
  unmatched_names: string[] | null;
  line_1_player_ids: Array<number | null> | null;
  line_1_player_names: string[] | null;
  line_2_player_ids: Array<number | null> | null;
  line_2_player_names: string[] | null;
  line_3_player_ids: Array<number | null> | null;
  line_3_player_names: string[] | null;
  line_4_player_ids: Array<number | null> | null;
  line_4_player_names: string[] | null;
  pair_1_player_ids: Array<number | null> | null;
  pair_1_player_names: string[] | null;
  pair_2_player_ids: Array<number | null> | null;
  pair_2_player_names: string[] | null;
  pair_3_player_ids: Array<number | null> | null;
  pair_3_player_names: string[] | null;
  goalie_1_player_id: number | null;
  goalie_1_name: string | null;
  goalie_2_player_id: number | null;
  goalie_2_name: string | null;
  scratches_player_ids: Array<number | null> | null;
  scratches_player_names: string[] | null;
  injured_player_ids: Array<number | null> | null;
  injured_player_names: string[] | null;
  raw_payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  updated_at: string;
};

export type LinesCccTweetOEmbedData = {
  text: string | null;
  postedAt: string | null;
  postedLabel: string | null;
  sourceTweetUrl: string | null;
  authorName: string | null;
  authorHandle: string | null;
};

export type LinesCccResolvedQuotedTweet = {
  quotedTweetId: string;
  quotedTweetUrl: string;
  quotedText: string | null;
  quotedPostedAt: string | null;
  quotedPostedLabel: string | null;
  quotedSourceTweetUrl: string | null;
  quotedAuthorName: string | null;
  quotedAuthorHandle: string | null;
  resolvedUrl: string;
  shortUrl: string | null;
  retrievalStatus: "x_api_success" | "oembed_success" | "resolved_url_only" | "fxtwitter_payload";
};

export type LinesCccWrapperOEmbedBackfillState = {
  status: "pending" | "success" | "failed" | "deferred_429";
  tweetId: string | null;
  tweetUrl: string | null;
  sourceTweetUrl?: string | null;
  attemptCount: number;
  lastAttemptAt: string | null;
  nextAttemptAt?: string | null;
  fetchedAt?: string | null;
  httpStatus?: number | null;
  lastError?: string | null;
  text?: string | null;
  postedAt?: string | null;
  postedLabel?: string | null;
  authorName?: string | null;
  authorHandle?: string | null;
};

export type LinesCccTweetOEmbedAttemptResult =
  | {
      ok: true;
      data: LinesCccTweetOEmbedData;
      httpStatus: number | null;
    }
  | {
      ok: false;
      httpStatus: number | null;
      retryable: boolean;
      error: string;
    };

type LinesCccTextSignals = {
  keywordHits: string[];
  structureSignals: {
    forwardLineCount: number;
    defensePairCount: number;
    parsedForwardLines: number;
    parsedDefensePairs: number;
    parsedGoalieCount: number;
  };
};

const NHL_HANDLE_HINTS: Record<string, string> = {
  canadiensmtl: "MTL",
  chrishabs360: "MTL",
  lakings: "LAK",
  edmontonoilers: "EDM",
  tampabaylightning: "TBL",
  tblightning: "TBL",
  mnwildpr: "MIN",
  wpgjetspr: "WPG",
  bellefraser1: "BOS",
  derek_lee27: "ANA",
  joesmithnhl: "MIN",
  lassimak: "DAL",
  matthewfairburn: "BUF",
  owennewkirk: "DAL",
  patrickcpresent: "ANA",
  rachelmlenzi: "BUF",
  smclaughlin9: "BOS",
};

const NON_NHL_HANDLE_HINTS: Array<{
  pattern: RegExp;
  league: string;
}> = [
  { pattern: /\bahl\b/i, league: "AHL" },
  { pattern: /\bechl\b/i, league: "ECHL" },
  { pattern: /\bohl\b/i, league: "OHL" },
  { pattern: /\bwhl\b/i, league: "WHL" },
  { pattern: /\bqmjhl\b/i, league: "QMJHL" },
  { pattern: /\bncaa\b/i, league: "NCAA" },
  { pattern: /\bthehersheybears\b/i, league: "AHL" },
  { pattern: /\bsdgullsahl\b/i, league: "AHL" },
  { pattern: /\bsjbarracuda\b/i, league: "AHL" },
  { pattern: /\binsideahlhockey\b/i, league: "AHL" },
  { pattern: /\bontarioreign\b/i, league: "AHL" },
];

const AHL_CLUB_PATTERN = new RegExp(`(?:^|\\s)#?(?:${AHL_CLUB_NAMES.map((name) => name.replace(/ /g, "\\s?")).join("|")})(?=\\s|$)`, "g");

function countStructuredPlayerMentions(text: string): number {
  const structuredGroups = extractStructuredPlayerGroupsFromText(text);
  return (
    structuredGroups.forwards.reduce((sum, line) => sum + line.length, 0) +
    structuredGroups.defensePairs.reduce((sum, pair) => sum + pair.length, 0) +
    structuredGroups.goalies.length
  );
}

type PowerPlayUnitLabel = "pp1" | "pp2" | null;

type ExtractedPowerPlayUnits = {
  labels: PowerPlayUnitLabel[];
  units: string[][];
};

function isWrapperTextInsufficientWithoutQuote(
  source: ParsedLinesCccSource,
): boolean {
  const wrapperText = source.enrichedText ?? source.rawText ?? "";
  if (!wrapperText.trim()) return true;

  const hasQuoteShortLink = /https?:\/\/t\.co\//i.test(wrapperText);
  const hasStructuredNames = countStructuredPlayerMentions(wrapperText) > 0;
  const hasGoalieName = Boolean(extractGoalieName(wrapperText));
  const hasRosterMatches = (source.matchedPlayerIds?.length ?? 0) >= 3;
  const looksLikeHeadlineOnly =
    /\b(lines?|starting goalie|goalie)\b/i.test(wrapperText) &&
    hasQuoteShortLink &&
    !hasStructuredNames &&
    !hasGoalieName &&
    !hasRosterMatches;

  return looksLikeHeadlineOnly;
}

function normalizeNameKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function normalizeTextKey(value: string): string {
  return normalizeNameKey(value)
    .replace(/[^a-z0-9#@]+/g, " ")
    .trim();
}

function normalizeHandle(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().replace(/^@/, "").toLowerCase();
  return normalized || null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function includesNormalizedLabel(text: string, label: string): boolean {
  return new RegExp(`(?:^|\\s)${escapeRegExp(label)}(?:$|\\s)`, "i").test(text);
}

/** The club's name, nickname, city or a nickname hint in words; an affiliate tag (#GoKingsGo) does not count. */
function namesTeamInWords(normalizedText: string, team: TeamDirectoryEntry): boolean {
  return [team.name, team.shortName, team.location, ...Object.entries(NHL_TEXT_HINTS).filter(([, abbreviation]) => abbreviation === team.abbreviation).map(([hint]) => hint)]
    .filter((value): value is string => Boolean(value))
    .some((label) => includesNormalizedLabel(normalizedText, normalizeTextKey(label)));
}

function nhlMedicalBulletinTeam(text: string, teams: TeamDirectoryEntry[], context: TweetRosterContext,
  source: Parameters<typeof verifiedFxSnapshotUrl>[0]) {
  const { inferencePublishedAt, inferenceRosterByTeam } = context;
  const publishedAt = normalizeTweetPostedAt(source.tweetPostedAt);
  if (!publishedAt || !inferencePublishedAt || !inferenceRosterByTeam || normalizeTweetPostedAt(inferencePublishedAt) !== publishedAt) return null;
  const bulletin = readClubMedicalBulletin(text);
  let updates, clubs;
  if (bulletin) {
    updates = bulletin.updates;
    clubs = teams.filter(team => bulletinNamesClub(bulletin.handle, team.name, team.abbreviation, inferencePublishedAt));
  } else {
    const url = verifiedFxSnapshotUrl(source);
    if (!url || (source.enrichedText ?? source.rawText) !== text) return null;
    const author = new URL(url).pathname.split("/")[1]!;
    const report = reportedClubRosterMoves(text, author);
    if (report?.basis !== "byline" || !report.moves.some(m => m.move === "recalled" && /\(AHL\)/iu.test(m.evidence.text))) return null;
    updates = report.moves.filter(m => m.move === "placed_on_ir");
    if (!updates.length) return null;
    clubs = teams.filter(team => rosterMoveClub(report, team.id, inferencePublishedAt));
  }
  if (clubs.length !== 1) return null;
  const club = clubs[0]!, roster = [...inferenceRosterByTeam.values()].flat();
  for (const update of updates) {
    if (update.clubName && normalizeTextKey(update.clubName) !== normalizeTextKey(club.shortName ?? "")) return null;
    const key = normalizeIdentityName(update.subject.text);
    const matches = roster.filter(player => normalizeIdentityName(player.fullName) === key);
    if (new Set(matches.map(p => p.playerId)).size !== 1 || matches.some(player => player.teamId !== club.id)) return null;
  }
  return club;
}

function detectNonNhlLeague(text: string, teams: TeamDirectoryEntry[]): string | null {
  const normalized = normalizeTextKey(text);
  // The retained Ontario roster names its AHL opponent only as "COL".
  if (/^\s*RT\s+@ReignInsider:\s*(?:projected\s+)?lineup\s+game\s*#?\d+\s+(?:vs\.?|at)\s/i.test(text)) return "AHL";
  if (/\b#?mbmoose\b/.test(normalized)) return "AHL";
  const withoutAhlClubs = normalized.replace(AHL_CLUB_PATTERN, " ");
  if (withoutAhlClubs !== normalized && !teams.some((team) => namesTeamInWords(withoutAhlClubs, team))) return "AHL";
  const match = normalized.match(/\b(ahl|echl|ohl|whl|qmjhl|ncaa)\b/);
  if (match?.[1] === "ahl" && teams.some(team =>
    [team.name, team.shortName].filter(Boolean).some(label => {
      const club = escapeRegExp(normalizeTextKey(label!));
      return new RegExp(`\\b(?:${club} (?:have |has )?(?:recalled|recall|assigned|assign)|(?:recalled|assigned) by (?:the )?${club})\\b`).test(withoutAhlClubs);
    }))) return null;
  return match?.[1]?.toUpperCase() ?? null;
}

const datedReturn = /^(?:RT\s+@\w+:\s*)?([^:\n]{3,50}):\s*(?:Line Change:\s*)?([\p{L}.'’ -]+?) will draw (?:back )?into the lineup in ([\p{L}.'’ -]+?) on (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/iu;

function reviewDatedLineupReturn(source: ParsedLinesCccSource, teams: TeamDirectoryEntry[], roster: RosterNameEntry[], games?: Map<number, number>) {
  const interpretation = tweetPipelineFlags().interpretation ? source.metadata?.interpretation as TweetInterpretation | undefined : undefined;
  const text = getPrimaryTextForSource(source);
  const expected = expectedLineupBulletin(text);
  if (expected && source.team && source.gameId) {
    const opponent = boundGameTeamIds(source.team, games)?.find(id => id !== source.team!.id);
    if (!opponent || !expectedLineupFitsGame(expected, source.team.id, opponent, source.snapshotDate)) source.gameId = null;
  }
  const match = datedReturn.exec(text);
  if (match) {
    const gameTeams = boundGameTeamIds(source.team ?? null, games);
    const venue = teams.filter(team => team.location && normalizeNameKey(team.location) === normalizeNameKey(match[3]!));
    const subject = roster.filter(player => normalizeNameKey(player.fullName) === normalizeNameKey(match[1]!)
      && [player.fullName, player.lastName].some(name => normalizeNameKey(name) === normalizeNameKey(match[2]!)));
    const posted = source.tweetPostedAt ? new Date(source.tweetPostedAt) : null;
    const applicable = source.team && source.gameId && subject.length === 1 && venue.length === 1
      && venue[0]!.id !== source.team.id && gameTeams?.includes(venue[0]!.id)
      && posted && Number.isFinite(posted.getTime()) && easternReportDate(posted.toISOString()) === source.snapshotDate
      && posted.toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long" }).toLowerCase() === match[4]!.toLowerCase();
    if (!applicable) source.gameId = null;
    else if (interpretation && interpretation.context === "unknown") {
      interpretation.context = "game";
      interpretation.lineContext = { context: "game", phase: "pregame", evidence: [
        { signal: "game", start: match.index, end: match.index + match[0].length, text: match[0] },
      ] };
    }
  }
  if (interpretation && interpretation.context !== "game") source.gameId = null;
}

/** A legacy unbound report can be demonstrably filed under the opponent even when its original text is kept intact. */
export function isDisputedRetainedProjectionSubject(report: Pick<ProjectionReport, "text" | "gameId" | "teamId" | "teamAbbreviation" | "originalUrl" | "interpretation">) {
  const bulletin = expectedLineupBulletin(report.text);
  if (bulletin && bulletinNamesOpponent(bulletin.opponent, report.teamId)) return true;
  if (report.gameId != null) return false;
  // Public text can lack its original RT prefix. Reconstruct it only for the verified Ontario reporter.
  const text = /^https:\/\/(?:x|twitter)\.com\/ReignInsider\/status\/\d+$/i.test(report.originalUrl ?? "")
    && !/^RT\s+@/i.test(report.text) ? `RT @ReignInsider: ${report.text}` : report.text;
  const match = datedReturn.exec(text);
  if (!match && !/^RT\s+@ReignInsider:/i.test(text)) return false;
  const entry = teamsInfo[report.teamAbbreviation];
  if (!entry || entry.id !== report.teamId) return false;
  const [assigned] = buildTeamDirectory([{ id: entry.id, name: entry.name, abbreviation: report.teamAbbreviation, logo: "" }]);
  if (!match) return detectNonNhlLeague(text, [assigned!]) === "AHL";
  if (!assigned?.location || normalizeNameKey(match[3]!) !== normalizeNameKey(assigned.location)) return false;
  // A club that is also named independently, or has a resolved subject, may be reporting from its own city.
  if (report.interpretation.units?.some(unit => unit.players?.length)
    || report.interpretation.events?.some(event => event.teamId === report.teamId)
    || report.interpretation.changes?.some(change => change.playersIn?.length || change.playersOut?.length)) return false;
  const subjectText = removeOpponentTeamMentions(` ${normalizeTextKey(text)} `, [assigned]);
  return !findTeamMentionInText(subjectText, [assigned]) && !namesTeamInWords(subjectText.replace(/#/g, " "), assigned);
}

function buildTextSignals(text: string): LinesCccTextSignals {
  const inlineSignals = extractStructuredNameGroupsFromTweet(text);
  const parsedGroups = extractStructuredPlayerGroupsFromText(text);

  return {
    keywordHits: findGameDayTweetKeywordHits(text),
    structureSignals: {
      forwardLineCount: inlineSignals.forwardLineCount,
      defensePairCount: inlineSignals.defensePairCount,
      parsedForwardLines: parsedGroups.forwards.length,
      parsedDefensePairs: parsedGroups.defensePairs.length,
      parsedGoalieCount: parsedGroups.goalies.length,
    },
  };
}

function buildPrimaryTextMetadata(
  source: ParsedLinesCccSource,
): Record<string, unknown> {
  const wrapperText = source.enrichedText ?? source.rawText ?? null;
  const quotedText = source.quotedEnrichedText ?? source.quotedRawText ?? null;
  const primaryText =
    source.primaryTextSource === "quoted_oembed"
      ? (quotedText ?? wrapperText)
      : (wrapperText ?? quotedText);
  const wrapperSignals = wrapperText ? buildTextSignals(wrapperText) : null;
  const quotedSignals = quotedText ? buildTextSignals(quotedText) : null;
  const primarySignals = primaryText ? buildTextSignals(primaryText) : null;

  return {
    primaryText,
    primaryTextSource: source.primaryTextSource ?? null,
    primarySourceUrl:
      source.primaryTextSource === "quoted_oembed"
        ? (source.quotedTweetUrl ?? source.tweetUrl ?? null)
        : (source.tweetUrl ?? source.quotedTweetUrl ?? null),
    wrapperTextSource:
      source.primaryTextSource === "wrapper_oembed"
        ? "wrapper_oembed"
        : "wrapper",
    wrapperKeywordHits: wrapperSignals?.keywordHits ?? [],
    wrapperStructureSignals: wrapperSignals?.structureSignals ?? null,
    quotedKeywordHits: quotedSignals?.keywordHits ?? [],
    quotedStructureSignals: quotedSignals?.structureSignals ?? null,
    primaryKeywordHits: primarySignals?.keywordHits ?? [],
    primaryStructureSignals: primarySignals?.structureSignals ?? null,
    resolvedTweetUrls: {
      wrapperTweetUrl: source.tweetUrl ?? null,
      quotedTweetUrl: source.quotedTweetUrl ?? null,
      sourceUrl: source.sourceUrl ?? null,
    },
  };
}

function addMinutesIso(value: string, minutes: number): string {
  return new Date(Date.parse(value) + minutes * 60 * 1000).toISOString();
}

export function readLinesCccWrapperOEmbedBackfillState(
  rawPayload: Record<string, unknown> | null | undefined,
): LinesCccWrapperOEmbedBackfillState | null {
  const wrapper = (
    rawPayload?.linesCccOembed as Record<string, unknown> | undefined
  )?.wrapper as Record<string, unknown> | undefined;
  if (!wrapper || typeof wrapper !== "object") {
    return null;
  }

  return {
    status:
      wrapper.status === "success" ||
      wrapper.status === "failed" ||
      wrapper.status === "deferred_429" ||
      wrapper.status === "pending"
        ? wrapper.status
        : "pending",
    tweetId: typeof wrapper.tweetId === "string" ? wrapper.tweetId : null,
    tweetUrl: typeof wrapper.tweetUrl === "string" ? wrapper.tweetUrl : null,
    sourceTweetUrl:
      typeof wrapper.sourceTweetUrl === "string"
        ? wrapper.sourceTweetUrl
        : null,
    attemptCount:
      typeof wrapper.attemptCount === "number" &&
      Number.isFinite(wrapper.attemptCount)
        ? wrapper.attemptCount
        : 0,
    lastAttemptAt:
      typeof wrapper.lastAttemptAt === "string" ? wrapper.lastAttemptAt : null,
    nextAttemptAt:
      typeof wrapper.nextAttemptAt === "string" ? wrapper.nextAttemptAt : null,
    fetchedAt: typeof wrapper.fetchedAt === "string" ? wrapper.fetchedAt : null,
    httpStatus:
      typeof wrapper.httpStatus === "number" &&
      Number.isFinite(wrapper.httpStatus)
        ? wrapper.httpStatus
        : null,
    lastError: typeof wrapper.lastError === "string" ? wrapper.lastError : null,
    text: typeof wrapper.text === "string" ? wrapper.text : null,
    postedAt: typeof wrapper.postedAt === "string" ? wrapper.postedAt : null,
    postedLabel:
      typeof wrapper.postedLabel === "string" ? wrapper.postedLabel : null,
    authorName:
      typeof wrapper.authorName === "string" ? wrapper.authorName : null,
    authorHandle:
      typeof wrapper.authorHandle === "string" ? wrapper.authorHandle : null,
  };
}

export function shouldAttemptLinesCccWrapperOEmbedBackfill(args: {
  tweetId: string | null;
  tweetUrl: string | null;
  existingState: LinesCccWrapperOEmbedBackfillState | null;
  nowIso: string;
}): boolean {
  if (!args.tweetId || !args.tweetUrl) {
    return false;
  }

  if (!args.existingState) {
    return true;
  }

  if (
    args.existingState.status === "success" ||
    args.existingState.status === "failed"
  ) {
    return false;
  }

  if (!args.existingState.nextAttemptAt) {
    return true;
  }

  const nextAttemptAtMs = Date.parse(args.existingState.nextAttemptAt);
  const nowMs = Date.parse(args.nowIso);
  if (!Number.isFinite(nextAttemptAtMs) || !Number.isFinite(nowMs)) {
    return true;
  }

  return nextAttemptAtMs <= nowMs;
}

export function buildLinesCccWrapperOEmbedDeferredState(args: {
  tweetId: string | null;
  tweetUrl: string | null;
  existingState: LinesCccWrapperOEmbedBackfillState | null;
  nowIso: string;
  httpStatus: number | null;
  error: string;
}): LinesCccWrapperOEmbedBackfillState {
  const attemptCount = (args.existingState?.attemptCount ?? 0) + 1;
  const backoffMinutes = Math.min(5 * 2 ** (attemptCount - 1), 360);

  return {
    status: "deferred_429",
    tweetId: args.tweetId,
    tweetUrl: args.tweetUrl,
    attemptCount,
    lastAttemptAt: args.nowIso,
    nextAttemptAt: addMinutesIso(args.nowIso, backoffMinutes),
    httpStatus: args.httpStatus,
    lastError: args.error,
  };
}

export function buildLinesCccWrapperOEmbedFailureState(args: {
  tweetId: string | null;
  tweetUrl: string | null;
  existingState: LinesCccWrapperOEmbedBackfillState | null;
  nowIso: string;
  httpStatus: number | null;
  error: string;
}): LinesCccWrapperOEmbedBackfillState {
  return {
    status: "failed",
    tweetId: args.tweetId,
    tweetUrl: args.tweetUrl,
    attemptCount: (args.existingState?.attemptCount ?? 0) + 1,
    lastAttemptAt: args.nowIso,
    httpStatus: args.httpStatus,
    lastError: args.error,
  };
}

export function buildLinesCccWrapperOEmbedSuccessState(args: {
  tweetId: string | null;
  tweetUrl: string | null;
  nowIso: string;
  data: LinesCccTweetOEmbedData;
  existingState: LinesCccWrapperOEmbedBackfillState | null;
}): LinesCccWrapperOEmbedBackfillState {
  return {
    status: "success",
    tweetId: args.tweetId,
    tweetUrl: args.tweetUrl,
    sourceTweetUrl: args.data.sourceTweetUrl,
    attemptCount: (args.existingState?.attemptCount ?? 0) + 1,
    lastAttemptAt: args.nowIso,
    fetchedAt: args.nowIso,
    httpStatus: 200,
    text: args.data.text,
    postedAt: args.data.postedAt,
    postedLabel: args.data.postedLabel,
    authorName: args.data.authorName,
    authorHandle: args.data.authorHandle,
  };
}

export function toLinesCccTweetOEmbedDataFromBackfillState(
  state: LinesCccWrapperOEmbedBackfillState | null,
): LinesCccTweetOEmbedData | null {
  if (!state || state.status !== "success" || !state.text) {
    return null;
  }

  return {
    text: state.text,
    postedAt: state.postedAt ?? null,
    postedLabel: state.postedLabel ?? null,
    sourceTweetUrl: state.sourceTweetUrl ?? null,
    authorName: state.authorName ?? null,
    authorHandle: state.authorHandle ?? null,
  };
}

function detectNonNhlHandle(args: {
  sourceHandles: Array<string | null | undefined>;
}): { league: string; matchedHandle: string } | null {
  for (const handle of args.sourceHandles) {
    const normalizedHandle = normalizeHandle(handle);
    if (!normalizedHandle) continue;

    for (const hint of NON_NHL_HANDLE_HINTS) {
      if (hint.pattern.test(normalizedHandle)) {
        return {
          league: hint.league,
          matchedHandle: normalizedHandle,
        };
      }
    }
  }

  return null;
}

function findLabelMatchedTeams(
  text: string,
  teams: TeamDirectoryEntry[],
): TeamDirectoryEntry[] {
  const normalized = normalizeTextKey(text);
  return teams.filter((team) => buildTeamTextLabels(team).some((label) => includesNormalizedLabel(normalized, label)));
}

function buildTeamTextLabels(team: TeamDirectoryEntry): string[] {
  // The schedule placeholder generates the ordinary phrase "To be" as its location.
  if (team.abbreviation === "TBD") return [];
  return [
    team.name,
    team.abbreviation,
    team.shortName,
    team.location,
    `${team.location ?? ""} ${team.shortName ?? ""}`.trim(),
    ...team.hashtags,
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => normalizeTextKey(value))
    .filter(Boolean);
}

function findTeamMentionInText(
  text: string,
  teams: TeamDirectoryEntry[],
): TeamDirectoryEntry | null {
  const normalized = normalizeTextKey(text);
  const hintedTeams = Object.entries(NHL_TEXT_HINTS)
    .filter(([hint]) => includesNormalizedLabel(normalized, hint))
    .map(
      ([, abbreviation]) =>
        teams.find((team) => team.abbreviation === abbreviation) ?? null,
    )
    .filter((team): team is TeamDirectoryEntry => Boolean(team));
  const uniqueHintedTeams = new Map(hintedTeams.map((team) => [team.id, team]));
  if (uniqueHintedTeams.size === 1) {
    return Array.from(uniqueHintedTeams.values())[0]!;
  }

  const labelTeams = teams.filter((team) =>
    buildTeamTextLabels(team).some((label) =>
      includesNormalizedLabel(normalized, label),
    ),
  );
  const matches = [...hintedTeams, ...labelTeams];
  const uniqueMatches = new Map(matches.map((team) => [team.id, team]));
  return uniqueMatches.size === 1
    ? Array.from(uniqueMatches.values())[0]!
    : null;
}

function resolveTeamFromLeadVsText(
  text: string,
  teams: TeamDirectoryEntry[],
): TeamDirectoryEntry | null {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) ?? text;
  const leadMatch = firstLine.match(/^(.+?)\b(?:vs\.?|versus|against|at)\b/i);
  if (!leadMatch?.[1]) return null;

  const leadText = leadMatch[1]
    .replace(
      /\b(lines?|lineup|rushes|warmups?|projected|unchanged|confirmed)\b/gi,
      " ",
    )
    .trim();
  return findTeamMentionInText(leadText, teams);
}

function resolveTeamFromHandleHints(
  handles: Array<string | null | undefined>,
  teams: TeamDirectoryEntry[],
): TeamDirectoryEntry | null {
  const hintedTeams = handles
    .map((handle) => normalizeHandle(handle))
    .filter((handle): handle is string => Boolean(handle))
    .map((handle) => NHL_HANDLE_HINTS[handle])
    .filter((abbreviation): abbreviation is string => Boolean(abbreviation))
    .map(
      (abbreviation) =>
        teams.find((team) => team.abbreviation === abbreviation) ?? null,
    )
    .filter((team): team is TeamDirectoryEntry => Boolean(team));

  const uniqueHintedTeams = new Map(hintedTeams.map((team) => [team.id, team]));
  return uniqueHintedTeams.size === 1
    ? Array.from(uniqueHintedTeams.values())[0]!
    : null;
}

type TeamResolutionScore = {
  team: TeamDirectoryEntry;
  rosterMatchCount: number;
  exactFullNameMatchCount: number;
  supportScore: number;
  totalScore: number;
};

function countMatchedTeamLabels(args: {
  normalizedText: string;
  labels: string[];
}): number {
  return args.labels.filter((label) =>
    includesNormalizedLabel(args.normalizedText, label),
  ).length;
}

function buildTeamResolutionScores(args: {
  text: string;
  teams: TeamDirectoryEntry[];
  rosterByTeam: Map<number, RosterNameEntry[]>;
  leadVsTeam: TeamDirectoryEntry | null;
  handleHintTeam: TeamDirectoryEntry | null;
}): TeamResolutionScore[] {
  const normalizedText = normalizeTextKey(args.text);
  const textHintAbbreviations = new Set(
    Object.entries(NHL_TEXT_HINTS)
      .filter(([hint]) => includesNormalizedLabel(normalizedText, hint))
      .map(([, abbreviation]) => abbreviation),
  );

  return args.teams
    .map((team) => {
      const rosterEntries = args.rosterByTeam.get(team.id) ?? [];
      const matched = matchRosterNamesInTweet(args.text, rosterEntries);
      const exactFullNameMatchCount = rosterEntries.filter((rosterEntry) =>
        includesNormalizedLabel(
          normalizedText,
          normalizeTextKey(rosterEntry.fullName),
        ),
      ).length;
      const hashtagMatchCount = countMatchedTeamLabels({
        normalizedText,
        labels: team.hashtags.map((hashtag) => normalizeTextKey(hashtag)),
      });
      const genericLabelMatchCount = countMatchedTeamLabels({
        normalizedText,
        labels: [
          team.name,
          team.abbreviation,
          team.shortName,
          team.location,
          `${team.location ?? ""} ${team.shortName ?? ""}`.trim(),
        ]
          .filter((value): value is string => Boolean(value))
          .map((value) => normalizeTextKey(value)),
      });
      const textHintMatched = textHintAbbreviations.has(team.abbreviation);
      const leadVsMatched = args.leadVsTeam?.id === team.id;
      const handleHintMatched = args.handleHintTeam?.id === team.id;
      const supportScore =
        hashtagMatchCount * 3 +
        genericLabelMatchCount * 2 +
        (textHintMatched ? 2 : 0) +
        (handleHintMatched ? 4 : 0) +
        (leadVsMatched ? 1 : 0);

      return {
        team,
        rosterMatchCount: matched.matchedPlayerIds.length,
        exactFullNameMatchCount,
        supportScore,
        totalScore:
          matched.matchedPlayerIds.length * 10 +
          exactFullNameMatchCount * 4 +
          supportScore,
      };
    })
    .sort((left, right) => {
      if (right.totalScore !== left.totalScore) {
        return right.totalScore - left.totalScore;
      }
      if (right.rosterMatchCount !== left.rosterMatchCount) {
        return right.rosterMatchCount - left.rosterMatchCount;
      }
      return right.supportScore - left.supportScore;
    });
}

function resolveTeamFromRosterDensity(args: {
  text: string;
  teams: TeamDirectoryEntry[];
  rosterByTeam: Map<number, RosterNameEntry[]>;
  leadVsTeam: TeamDirectoryEntry | null;
  handleHintTeam: TeamDirectoryEntry | null;
  classification: GameDayTweetsClassification | null | undefined;
}): TeamDirectoryEntry | null {
  const scores = buildTeamResolutionScores(args);
  const best = scores[0];
  const second = scores[1];
  if (!best) {
    return null;
  }

  const rosterLead = best.rosterMatchCount - (second?.rosterMatchCount ?? 0);
  const scoreLead = best.totalScore - (second?.totalScore ?? 0);
  const hasSupport = best.supportScore > 0;
  const hasExactFullName = best.exactFullNameMatchCount >= 1;
  const supportedRosterMatch =
    best.rosterMatchCount >= 1 &&
    rosterLead >= 1 &&
    hasSupport &&
    scoreLead >= 2;
  const decisiveRosterOnlyGoalieMatch =
    best.rosterMatchCount >= 2 && rosterLead >= 2 && scoreLead >= 8;
  const supportedLineupMatch =
    best.rosterMatchCount >= 2 &&
    rosterLead >= 1 &&
    hasSupport &&
    scoreLead >= 4;
  const confirmedLineupMatch =
    best.rosterMatchCount >= 4 && rosterLead >= 2 && scoreLead >= 4;
  const decisiveRosterOnlyLineupMatch =
    best.rosterMatchCount >= 3 && rosterLead >= 2 && scoreLead >= 8;

  if (args.classification === "injury") {
    return hasExactFullName || supportedRosterMatch ? best.team : null;
  }

  if (args.classification === "goalie_start") {
    return hasExactFullName ||
      supportedRosterMatch ||
      decisiveRosterOnlyGoalieMatch
      ? best.team
      : null;
  }

  return confirmedLineupMatch ||
    supportedLineupMatch ||
    decisiveRosterOnlyLineupMatch
    ? best.team
    : null;
}

/**
 * Drops team labels that only name an opponent or a place: "vs. Washington", "at the Canadiens", "in Philadelphia".
 * A label followed by a noun of its own ("in the Flyers lineup", "in Colorado's net", "at Flyers practice",
 * "at Flyers training camp") still names the subject, so it is kept. In a contract post "in <team>" is the destination
 * ("Benning signs in Calgary"), so "in" is not a place cue there. Takes and returns space-padded normalized text.
 */
function removeOpponentTeamMentions(paddedNormalizedText: string, teams: TeamDirectoryEntry[]): string {
  let rest = paddedNormalizedText;
  const cues = /\s(?:sign|signs|signed|signing|contract|deal|extension|aav|years?|stays)\s/.test(rest) ? "vs|versus|against|at|@" : "vs|versus|against|at|@|in";
  for (const team of teams) {
    const labels = [
      ...buildTeamTextLabels(team),
      ...Object.entries(NHL_TEXT_HINTS).filter(([, abbreviation]) => abbreviation === team.abbreviation).map(([hint]) => normalizeTextKey(hint)),
    ].filter(Boolean).sort((left, right) => right.length - left.length).map(escapeRegExp);
    if (labels.length) rest = rest.replace(new RegExp(`\\s(?:${cues})\\s*(?:the\\s+)?(?:${labels.join("|")})(?=\\s)(?!\\s(?:s\\s)?(?:lineup|lines|net|crease|goal|practice|optional|(?:[a-z]+\\s)?(?:skate|camp))\\b)`, "g"), " ");
  }
  return rest;
}

/**
 * "Cole Reinhardt: Line Change: Reinhardt will draw back into the lineup vs. Washington" is news about the lead player:
 * the subject is the one team whose roster has that exact full name. A team named only after "vs.", "against", "at", "in" or
 * "@" is the opponent. Any other team mention (a trade destination, a second team) leaves the existing rules to decide.
 */
function resolveTeamFromLeadPlayerItem(args: {
  text: string;
  teams: TeamDirectoryEntry[];
  rosterByTeam: Map<number, RosterNameEntry[]>;
}): TeamDirectoryEntry | null {
  const body = args.text.replace(/^RT\s+@[^:]+:\s*/i, "");
  const headline = body.match(/^([^\n:]{3,40}):\s/)?.[1];
  // A named skater can report to practice in a city. Only a unique roster identity establishes the club.
  const skate = body.match(/^([\p{L}.'’-]+(?: [\p{L}.'’-]+){0,3})\s+(?:skated|practiced)\b/u)?.[1];
  const lead = headline ?? skate;
  if (!lead) return null;
  const leadKey = normalizeTextKey(lead);
  const owners = args.teams.filter((team) =>
    (args.rosterByTeam.get(team.id) ?? []).some((entry) => normalizeTextKey(entry.fullName) === leadKey
      || (!!skate && normalizeTextKey(entry.lastName) === leadKey)));
  if (owners.length !== 1) return null;
  const subject = owners[0]!;
  const rest = removeOpponentTeamMentions(` ${normalizeTextKey(body.slice(lead.length + 1))} `, args.teams.filter((team) => team.id !== subject.id));
  const otherMention = findLabelMatchedTeams(rest, args.teams).some((team) => team.id !== subject.id)
    || (findTeamMentionInText(rest, args.teams)?.id ?? subject.id) !== subject.id;
  return otherMention ? null : subject;
}

export function resolveLinesCccTeam(args: {
  text: string;
  teams: TeamDirectoryEntry[];
  rosterByTeam?: Map<number, RosterNameEntry[]>;
  sourceHandles?: Array<string | null | undefined>;
  classification?: GameDayTweetsClassification | null;
}): TeamDirectoryEntry | null {
  const heading = args.classification === "lineup" ? reportedWarmupMatchup(args.text) : null;
  if (heading) {
    const matching = (label: string) => args.teams.filter(team =>
      warmupTeamLabelMatches(label, team.name, team.shortName, team.abbreviation, ...team.hashtags));
    const subjects = matching(heading.subject), rivals = matching(heading.opponent);
    if (subjects.length === 1 && rivals.length === 1 && subjects[0]!.id !== rivals[0]!.id) return subjects[0]!;
  }
  const leadVsTeam = resolveTeamFromLeadVsText(args.text, args.teams);
  const labelMatches = findLabelMatchedTeams(args.text, args.teams);
  // A team named only as an opponent or a place ("vs. Colorado", "in Philadelphia") is never the label fallback's
  // answer. It still counts toward ambiguity, so "COL Blackwood vs MIN Wallstedt" does not become COL.
  const subjectText = removeOpponentTeamMentions(` ${normalizeTextKey(args.text)} `, args.teams);
  const subjectTeam = (team: TeamDirectoryEntry | null | undefined) =>
    team && (findLabelMatchedTeams(subjectText, [team]).length > 0 || namesTeamInWords(subjectText, team)) ? team : null;
  const handleHintTeam = resolveTeamFromHandleHints(
    args.sourceHandles ?? [],
    args.teams,
  );
  const textHintTeam = subjectTeam(findTeamMentionInText(args.text, args.teams));

  if (args.rosterByTeam) {
    const rosterDensityTeam = resolveTeamFromRosterDensity({
      text: args.text,
      teams: args.teams,
      rosterByTeam: args.rosterByTeam,
      leadVsTeam,
      handleHintTeam,
      classification: args.classification,
    });
    if (rosterDensityTeam) {
      return rosterDensityTeam;
    }
    const leadPlayerTeam = resolveTeamFromLeadPlayerItem({ text: args.text, teams: args.teams, rosterByTeam: args.rosterByTeam });
    if (leadPlayerTeam) return leadPlayerTeam;
  }

  if (tweetPipelineFlags().interpretation && args.rosterByTeam) {
    const claims = extractTweetPlayerEvents({ text: args.text, players: [...args.rosterByTeam.values()].flat(), publishedAt: null });
    const goalieTeams = [...new Set(claims.filter((event) => event.kind === "goalie" && event.teamId != null).map((event) => event.teamId))];
    if (goalieTeams.length === 1) {
      const claimedTeam = args.teams.find((team) => team.id === goalieTeams[0]);
      if (claimedTeam && (!labelMatches.length || labelMatches.some((team) => team.id === claimedTeam.id))) return claimedTeam;
    }
  }

  if (
    textHintTeam &&
    labelMatches.length === 1 &&
    labelMatches[0]?.id === textHintTeam.id &&
    (!handleHintTeam || handleHintTeam.id === textHintTeam.id)
  ) {
    return textHintTeam;
  }
  if (
    leadVsTeam &&
    labelMatches.length === 1 &&
    labelMatches[0]?.id === leadVsTeam.id &&
    (!handleHintTeam || handleHintTeam.id === leadVsTeam.id)
  ) {
    return leadVsTeam;
  }
  if (textHintTeam && handleHintTeam && textHintTeam.id === handleHintTeam.id) {
    return textHintTeam;
  }
  if (leadVsTeam && handleHintTeam && leadVsTeam.id === handleHintTeam.id) {
    return leadVsTeam;
  }
  if (
    handleHintTeam &&
    labelMatches.length === 0 &&
    !textHintTeam &&
    args.classification !== "other"
  ) {
    return handleHintTeam;
  }
  if (
    !args.rosterByTeam &&
    handleHintTeam &&
    labelMatches.length === 1 &&
    labelMatches[0]?.id === handleHintTeam.id
  ) {
    return handleHintTeam;
  }
  if (args.classification == null) {
    if (leadVsTeam) {
      return leadVsTeam;
    }
    if (labelMatches.length === 1 && subjectTeam(labelMatches[0])) {
      return labelMatches[0]!;
    }
    if (textHintTeam && labelMatches.length === 0) {
      return textHintTeam;
    }
    if (handleHintTeam) {
      return handleHintTeam;
    }
  }

  return null;
}

export function getPrimaryTextForSource(source: ParsedLinesCccSource): string {
  if (source.primaryTextSource === "quoted_oembed") {
    return source.quotedEnrichedText ?? source.quotedRawText ?? "";
  }
  return source.enrichedText ?? source.rawText ?? "";
}

function extractGoalieName(text: string): string | null {
  const match = text.match(
    /starting goalie:\s*([^:\n]+?)(?:\s+https?:\/\/|$)/i,
  );
  return match?.[1]?.trim() ?? null;
}

function dedupeOrderedNames(names: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const name of names) {
    const normalizedName = name ? normalizeNameKey(name) : "";
    if (!normalizedName || seen.has(normalizedName)) continue;
    seen.add(normalizedName);
    result.push(name!.trim());
  }

  return result;
}

function canonicalizeNames(
  names: string[],
  rosterEntries: RosterNameEntry[],
  role?: PlayerSlotRole,
): string[] {
  return names.map(
    (name) =>
      resolveTweetNameToRosterEntry(name, rosterEntries, role)?.fullName ?? name,
  );
}

function parseNamedListFromLabel(args: {
  text: string;
  labelPattern: RegExp;
  rosterEntries: RosterNameEntry[];
}): string[] {
  const match = args.text.match(args.labelPattern);
  const rawValue = match?.[1]?.trim();
  if (!rawValue) return [];

  const names = rawValue
    .split(/\s*,\s*|\s*;\s*|\s+\/\s+|\s+\|\s+/)
    .map((name) => name.trim())
    .filter(Boolean);

  return dedupeOrderedNames(canonicalizeNames(names, args.rosterEntries));
}

function extractInjuryNames(args: {
  text: string;
  classification: GameDayTweetsClassification;
  rosterEntries: RosterNameEntry[];
}): string[] {
  if (args.classification !== "injury") {
    return [];
  }

  const orderedRosterHits = extractOrderedRosterHitsFromTweet(
    args.text,
    args.rosterEntries,
  ).slice(0, 4);
  if (orderedRosterHits.length > 0) {
    return orderedRosterHits;
  }

  const labeledNames = parseNamedListFromLabel({
    text: args.text,
    labelPattern:
      /\b(?:injured|injury|out|ir|injured reserve)\b[:\s-]+([^\n]+)/i,
    rosterEntries: args.rosterEntries,
  });
  if (labeledNames.length > 0) {
    return labeledNames;
  }

  return [];
}

function extractTransactionSignals(args: {
  text: string;
  rosterEntries: RosterNameEntry[];
}): Array<{ signal: string; playerName: string }> {
  const signalPatterns: Array<{ signal: string; pattern: RegExp }> = [
    {
      signal: "return",
      pattern: /\breturns?\b|\breturning\b|\bback in (?:the )?lineup\b/i,
    },
    {
      signal: "called_up",
      pattern: /\brecalled\b|\bcalled up\b|\bpromoted\b/i,
    },
    {
      signal: "sent_down",
      pattern: /\bassigned to\b|\bsent down\b|\bloaned\b/i,
    },
    {
      signal: "healthy_scratch",
      pattern:
        /\bhealthy scratch(?:ed)?\b|\bscratched\b|\bremoved from (?:the )?lineup\b/i,
    },
    {
      signal: "trade",
      pattern: /\btraded\b|\bacquired (?:in a trade|from)\b/i,
    },
    {
      signal: "waiver",
      pattern: /\bwaived\b|\bwaivers?\b|\bclaimed off waivers\b/i,
    },
    { signal: "signing", pattern: /\bsigned\b|\bsigns\b/i },
    { signal: "activated", pattern: /\bactivated\b/i },
    { signal: "ir", pattern: /\bplaced on (?:ir|injured reserve)\b/i },
  ];
  const pairs: Array<{ signal: string; playerName: string }> = [];
  const seen = new Set<string>();
  const addPairs = (text: string) => {
    const names = extractOrderedRosterHitsFromTweet(text, args.rosterEntries);
    if (names.length === 0) return;

    for (const { signal, pattern } of signalPatterns) {
      if (!pattern.test(text)) continue;
      for (const playerName of names.slice(0, 3)) {
        const key = `${signal}:${normalizeNameKey(playerName)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push({ signal, playerName });
      }
    }
  };

  for (const clause of args.text.split(/[,;\n]|(?<=[.!?])\s+/)) {
    addPairs(clause);
  }
  if (pairs.length === 0) addPairs(args.text);

  return pairs;
}

function detectPowerPlayUnitLabel(value: string): PowerPlayUnitLabel {
  const normalized = normalizeTextKey(value);
  if (
    /\b(?:pp\s*1|power play\s*1|power-play\s*1|first unit|top unit|unit 1|unite 1|premiere unite|première unité)\b/i.test(
      normalized,
    )
  ) {
    return "pp1";
  }
  if (
    /\b(?:pp\s*2|power play\s*2|power-play\s*2|second unit|unit 2|unite 2|deuxieme unite|deuxième unité)\b/i.test(
      normalized,
    )
  ) {
    return "pp2";
  }
  return null;
}

function extractPowerPlayUnits(args: {
  text: string;
  rosterEntries: RosterNameEntry[];
}): ExtractedPowerPlayUnits {
  const labeledUnits = Array.from(
    args.text.matchAll(/\b(?:pp|power\s*play)\s*([12])\b[:\s-]+([^\n]+)/gi),
  )
    .sort((left, right) => Number(left[1] ?? 9) - Number(right[1] ?? 9))
    .map((match) => ({
      label: `pp${match[1] ?? ""}` as PowerPlayUnitLabel,
      unit: canonicalizeNames(
        match[2]!
          .split(/\s*[-–—/\\•]\s*|\s*,\s*/)
          .map((name) => name.trim())
          .filter(Boolean),
        args.rosterEntries,
      ),
    }))
    .filter((entry) => entry.unit.length >= 3)
    .map((entry) => ({
      label: entry.label,
      unit: entry.unit.slice(0, 5),
    }));

  const groupedLineTokens = args.text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter(
      (line) =>
        !/https?:|t\.co|pic\.twitter\.com|^#/.test(line) &&
        !/\b(power play|units?|advantage numérique|avantage numerique|jeu de puissance|vs\.?|contre)\b/i.test(
          line,
        ),
    )
    .flatMap((line) => {
      const parsed = extractStructuredPlayerGroupsFromText(
        line,
        args.rosterEntries,
      );
      return [
        ...parsed.forwards.map((group) =>
          canonicalizeNames(group, args.rosterEntries),
        ),
        ...parsed.defensePairs.map((group) =>
          canonicalizeNames(group, args.rosterEntries),
        ),
        ...parsed.goalies
          .map((name) => canonicalizeNames([name], args.rosterEntries))
          .filter((group) => group.length === 1),
      ];
    });

  const unlabeledUnits: Array<{ label: PowerPlayUnitLabel; unit: string[] }> =
    [];
  for (let index = 0; index <= groupedLineTokens.length - 3; index += 1) {
    const first = groupedLineTokens[index];
    const second = groupedLineTokens[index + 1];
    const third = groupedLineTokens[index + 2];
    if (first?.length === 1 && second?.length === 3 && third?.length === 1) {
      unlabeledUnits.push({
        label: null,
        unit: [...first, ...second, ...third],
      });
      index += 2;
    }
  }

  const dedupedUnits = [...labeledUnits, ...unlabeledUnits].reduce<
    Array<{ label: PowerPlayUnitLabel; unit: string[] }>
  >((units, unit) => {
    const normalizedKey = unit.unit
      .map((name) => normalizeNameKey(name))
      .join("|");
    if (
      normalizedKey &&
      !units.some(
        (existing) =>
          existing.unit.map((name) => normalizeNameKey(name)).join("|") ===
          normalizedKey,
      )
    ) {
      units.push(unit);
    }
    return units;
  }, []);

  if (dedupedUnits.length === 0) {
    const orderedRosterHits = dedupeOrderedNames(
      canonicalizeNames(
        extractOrderedRosterHitsFromTweet(args.text, args.rosterEntries),
        args.rosterEntries,
      ),
    );
    if (orderedRosterHits.length === 5 || orderedRosterHits.length === 10) {
      const units =
        orderedRosterHits.length === 10
          ? [orderedRosterHits.slice(0, 5), orderedRosterHits.slice(5, 10)]
          : [orderedRosterHits];
      return {
        units,
        labels:
          units.length === 2
            ? [null, null]
            : [detectPowerPlayUnitLabel(args.text)],
      };
    }
  }

  const flattenedUnits = dedupedUnits
    .filter((entry) => entry.unit.length === 5 || entry.unit.length === 10)
    .flatMap((entry) =>
      entry.unit.length === 10
        ? [
            {
              label: null as PowerPlayUnitLabel,
              unit: entry.unit.slice(0, 5),
            },
            {
              label: null as PowerPlayUnitLabel,
              unit: entry.unit.slice(5, 10),
            },
          ]
        : [entry],
    )
    .slice(0, 2);

  return {
    units: flattenedUnits.map((entry) => entry.unit),
    labels: flattenedUnits.map((entry) => entry.label ?? (flattenedUnits.length === 1 ? detectPowerPlayUnitLabel(args.text) : null)),
  };
}

function extractGoalieNameFromKeywordLine(args: {
  text: string;
  rosterEntries: RosterNameEntry[];
}): string | null {
  for (const line of args.text.split(/\n+/).map((value) => value.trim())) {
    if (
      !line ||
      !/\b(goalie|starter|starting|in net|gets the start|gets the nod|warmup)\b/i.test(
        line,
      )
    ) {
      continue;
    }

    const matchedNames = canonicalizeNames(
      extractOrderedRosterHitsFromTweet(line, args.rosterEntries),
      args.rosterEntries,
      "goalie",
    );
    if (matchedNames.length === 1) {
      const player = resolveTweetNameToRosterEntry(matchedNames[0]!, args.rosterEntries, "goalie");
      if (player && playerPositionRole(player) === "goalie") return player.fullName;
    }
  }

  return null;
}

export type RowGoalieState = {
  /** Roster name, or the literal text of a goalie slot that did not resolve (it keeps its slot, id null). */
  name: string;
  playerId: number | null;
  /** Event state, the row's own ✅/🅿️ marker, "listed" for an unmarked goalie row, "unresolved" for an unknown name. */
  state: "confirmed" | "likely" | "projected" | "observed" | "listed" | "unresolved" | "ruled_out";
  role: "starter" | "backup" | null;
  /** The goalie row's position in the tweet's list (1 = starter, 2 = backup), when it came from one. */
  slot: number | null;
  observation: TweetPlayerEvent["observation"] | null;
  source: "event" | "unit";
  /** False when the goalie is ruled out: kept for evidence, never stored as goalie_1/goalie_2. */
  stored: boolean;
};

const GOALIE_STATE_RANK: Record<string, number> = { confirmed: 0, likely: 1, projected: 2 };

/**
 * Row goalies from the interpretation, in this order: explicit confirmed or likely starts; then the tweet's goalie
 * rows in slot order (first listed = starter, second = backup), where an unresolved name keeps its slot as a
 * literal with no id; then projected starts and warmup/first-off observations; then backups. A ruled-out goalie is
 * never a row goalie. Every goalie's state is kept in `states` so a projected start is not read as a confirmed one.
 */
export function buildRowGoalies(args: { interpretation: Pick<TweetInterpretation, "units" | "unresolved">; events: TweetPlayerEvent[];
  rosterEntries: Pick<RosterNameEntry, "playerId" | "position" | "fullName">[] }) {
  const goalieEntry = (playerId: number) => args.rosterEntries.find((entry) => entry.playerId === playerId && entry.position === "G");
  const events = args.events.filter((event) => event.kind === "goalie" && goalieEntry(event.playerId) && !requiresRelativeGameDateReview(event.evidence.text));
  const ruledOut = new Set(events.filter((event) => event.state === "ruled_out").map((event) => event.playerId));
  for (const event of events) if (event.state !== "ruled_out") ruledOut.delete(event.playerId);
  const rank = (event: TweetPlayerEvent) => event.observation ? 3 : GOALIE_STATE_RANK[event.state] ?? 2;
  const live = events.filter((event) => event.state !== "ruled_out");
  const starters = live.filter((event) => event.goalieRole !== "backup").map((event, index) => ({ event, index }))
    .sort((left, right) => rank(left.event) - rank(right.event) || left.index - right.index).map(({ event }) => event);
  const backups = live.filter((event) => event.goalieRole === "backup");
  const states: RowGoalieState[] = [];
  const add = (state: Omit<RowGoalieState, "stored" | "name"> & { name?: string }) => {
    if (state.playerId == null) {
      if (state.name) states.push({ ...state, name: state.name, stored: true });
      return;
    }
    const entry = goalieEntry(state.playerId);
    if (!entry || states.some((existing) => existing.playerId === state.playerId)) return;
    states.push({ ...state, name: entry.fullName, stored: !ruledOut.has(state.playerId) });
  };
  const eventState = (event: TweetPlayerEvent): RowGoalieState["state"] =>
    event.state === "confirmed" || event.state === "likely" || event.state === "projected" || event.state === "observed" || event.state === "ruled_out" ? event.state : "projected";
  const fromEvent = (event: TweetPlayerEvent, role: RowGoalieState["role"]) =>
    add({ playerId: event.playerId, state: eventState(event), role, slot: null, observation: event.observation ?? null, source: "event" });
  const starterHeld = args.interpretation.unresolved.some(issue => issue.situation === "goalie" && issue.number === 1 && issue.goalieStarterHold);
  for (const event of starters) if (!starterHeld && rank(event) < 2) fromEvent(event, event.goalieRole ?? "starter");
  const slots = [
    // A pipe pair ("Husso | Dostál") is a listing for display, not a starter/backup order: shared goalie fields skip it.
    ...args.interpretation.units.filter((unit) => unit.situation === "goalie" && unit.complete && unit.listing !== "pipe_pair")
      .flatMap((unit) => unit.players.map((player) => ({ slot: unit.number, playerId: player.playerId as number | null, name: undefined as string | undefined, state: (unit.sourceMarker?.certainty ?? "listed") as RowGoalieState["state"] }))),
    ...args.interpretation.unresolved.filter((entry) => entry.situation === "goalie" && entry.number != null && entry.listing !== "pipe_pair")
      .map((entry) => ({ slot: entry.number!, playerId: null, name: entry.text, state: "unresolved" as const })),
  ].sort((left, right) => (left.slot ?? Infinity) - (right.slot ?? Infinity));
  const listed = slots.filter((slot) => slot.slot != null).length > 1;
  for (const { slot, playerId, name, state } of slots) {
    add({ playerId, name, state, role: listed && slot === 1 ? "starter" : listed && slot === 2 ? "backup" : null, slot, observation: null, source: "unit" });
  }
  for (const event of starters) if (!starterHeld && rank(event) >= 2) fromEvent(event, event.goalieRole ?? "starter");
  for (const event of backups) fromEvent(event, "backup");
  for (const event of events) if (ruledOut.has(event.playerId)) add({ playerId: event.playerId, state: "ruled_out", role: event.goalieRole ?? null, slot: null, observation: event.observation ?? null, source: "event" });
  return { goalies: states.filter((state) => state.stored).map((state) => state.name), states };
}

/** Both teams of the game bound to the resolved team, when the schedule names exactly two. */
function boundGameTeamIds(team: TeamDirectoryEntry | null, gameIdByTeamId?: Map<number, number>): number[] | undefined {
  const gameId = team ? gameIdByTeamId?.get(team.id) : undefined;
  if (gameId == null) return undefined;
  const teamIds = [...gameIdByTeamId!].filter(([, id]) => id === gameId).map(([teamId]) => teamId);
  return teamIds.length === 2 ? teamIds : undefined;
}

function buildStructuredContent(args: {
  reportTeamId?: number;
  publishedAt?: string | null;
  text: string;
  originalText?: string;
  publicationRoster?: boolean;
  uniqueInitials?: TweetInitialsEvidence[];
  scopedNames?: TweetRosterScopedName[];
  reportedRows?: ReportedLineupRows;
  reviewSpans?: readonly { start: number; end: number }[];
  classification: GameDayTweetsClassification;
  rosterEntries: RosterNameEntry[];
  defenseRoster?: RosterNameEntry[];
  forwardRoster?: RosterNameEntry[];
  paragraphStarts?: ReadonlySet<number>;
  eventPlayers?: RosterNameEntry[];
  slotRoster?: RosterNameEntry[];
  groupedEvents?: TweetRosterScopedName[];
  gameTeamIds?: number[];
  creditedGameIds?: ReadonlyMap<number, number>;
  reportDate?: string;
  reportAuthor?: string | null;
  verifiedGoalieRepost?: boolean;
  verifiedFirstOffDate?: string | null;
}): Pick<
  ParsedLinesCccSource,
  | "forwards"
  | "defensePairs"
  | "goalies"
  | "scratches"
  | "injuries"
  | "metadata"
> {
  const structured = extractStructuredPlayerGroupsFromText(
    args.text,
    args.rosterEntries,
  );
  const namesHaveRole = (names: string[], role: "es_forward" | "es_defense" | "goalie") => rosterNamesHaveRole(names, args.rosterEntries, role);
  let forwards = structured.forwards
    .map((line) => canonicalizeNames(line, args.rosterEntries, "es_forward"))
    .filter((line) => line.length === 3 && namesHaveRole(line, "es_forward"));
  let defensePairs = structured.defensePairs
    .map((pair) => canonicalizeNames(pair, args.rosterEntries, "es_defense"))
    .filter((pair) => pair.length === 2 && namesHaveRole(pair, "es_defense"));
  // A power play is a sub-unit of the lineup: its tweet keeps its goalie rows.
  let goalies =
      structured.goalies
          .map((name) => {
            const resolvedRosterEntry = resolveTweetNameToRosterEntry(
              name,
              args.rosterEntries,
              "goalie",
            );
            const hasHeadingKeywords =
              /\b(lines?|pairings|power play|pp1|pp2|injury|update|goalie|starter|starting|net)\b/i.test(
                name,
              );
            if (!resolvedRosterEntry && hasHeadingKeywords) {
              return null;
            }
            return resolvedRosterEntry && playerPositionRole(resolvedRosterEntry) === "goalie" ? resolvedRosterEntry.fullName : null;
          })
          .filter((name): name is string => Boolean(name))
          .filter(Boolean);
  const standaloneResolvedGoalies =
      args.text
          .split(/\n+/)
          .map((line) => line.trim())
          .filter(Boolean)
          .filter((line) => !/[-–—/\\•]/.test(line))
          .filter(
            (line) =>
              !/\b(lines?|pairings|power play|pp1|pp2|injury|update)\b/i.test(
                line,
              ),
          )
          .map(
            (line) =>
              namesHaveRole([line], "goalie") ? resolveTweetNameToRosterEntry(line, args.rosterEntries, "goalie")!.fullName : null,
          )
          .filter((name): name is string => Boolean(name));

  const extractedGoalieName = extractGoalieName(args.text);
  const inferredGoalieName =
    extractedGoalieName ??
    extractGoalieNameFromKeywordLine({
      text: args.text,
      rosterEntries: args.rosterEntries,
    });
  if (inferredGoalieName) {
    const canonicalGoalieName =
      resolveTweetNameToRosterEntry(inferredGoalieName, args.rosterEntries, "goalie")
        ?.fullName ?? inferredGoalieName;
    goalies = dedupeOrderedNames([
      ...(namesHaveRole([canonicalGoalieName], "goalie") ? [canonicalGoalieName] : []),
      ...goalies,
      ...standaloneResolvedGoalies,
    ]).slice(0, 2);
  } else {
    goalies = dedupeOrderedNames([
      ...goalies,
      ...standaloneResolvedGoalies,
    ]).slice(0, 2);
  }

  let scratches = parseNamedListFromLabel({
    text: args.text,
    labelPattern: /\b(?:scratched|scratches)\b[:\s-]+([^\n]+)/i,
    rosterEntries: args.rosterEntries,
  });
  for (const match of args.text.matchAll(/^(.+?)\s+(?:are|is)\s+(?:the\s+)?extras?[.!]?\s*$/gim)) {
    const extras = segmentPlayerRow(match[1]!, args.rosterEntries);
    if (extras) scratches = dedupeOrderedNames([...scratches, ...extras.map((hit) => hit.player.fullName)]);
  }
  let injuries = extractInjuryNames({
    text: args.text,
    classification: args.classification,
    rosterEntries: args.rosterEntries,
  });
  const powerPlayDetection =
    args.classification === "power_play"
      ? extractPowerPlayUnits({
          text: args.text,
          rosterEntries: args.rosterEntries,
        })
      : { units: [], labels: [] };
  const transactionSignals = extractTransactionSignals({
    text: args.text,
    rosterEntries: args.rosterEntries,
  });

  const original = args.originalText ?? args.text;
  const interpretation = tweetPipelineFlags().interpretation
    ? interpretTweetUnits(original, args.slotRoster ?? args.rosterEntries, args.defenseRoster, args.paragraphStarts, args.reportedRows, args.forwardRoster, args.reviewSpans) : null;
  const eventPlayers = interpretation ? (args.eventPlayers ?? args.rosterEntries).filter((player) =>
    args.groupedEvents?.some((name) => name.playerId === player.playerId && name.teamId === player.teamId)
    || surnameMentionPresent(args.text, player.lastName) || [player.fullName, ...(player.aliases ?? [])].some((name) => identityMentionPresent(args.text, name))) : [];
  if (interpretation && args.publicationRoster && args.publishedAt) {
    const mentions = reportedScratchOccurrences(original);
    if (mentions.length) {
      const roster = eventPlayers.map(player => ({ id: player.playerId, fullName: player.fullName, team_id: player.teamId ?? null }));
      const reported = selectReportedScratches(mentions, roster, args.reportTeamId ?? null, args.reviewSpans);
      if (reported.length) interpretation.reportedScratches = reported;
    }
  }
  let playerEvents = interpretation ? extractTweetPlayerEvents({ text: original, players: eventPlayers, publicationRoster: args.publicationRoster, reviewSpans: args.reviewSpans, uniqueInitials: args.uniqueInitials, scopedNames: args.scopedNames, reviewedAliases: args.groupedEvents, publishedAt: args.publishedAt ?? null,
    verifiedFirstOffDate: args.verifiedFirstOffDate,
    verifiedGoalieRepost: args.verifiedGoalieRepost, includeClaimAnchors: process.env.TWEET_CLAIMS_MODE === "shadow",
    creditedGameIds: args.publicationRoster && interpretation.context === "game" ? args.creditedGameIds : undefined, gameTeamIds: interpretation.context === "game" || interpretation.context === "unknown" ? args.gameTeamIds : undefined }).concat(lineupChangeEvents(original, interpretation.changes)) : [];
  if (interpretation && args.publicationRoster && args.creditedGameIds && args.publishedAt && args.reportDate) {
    const paired = bilingualGameEvents(original, eventPlayers, args.creditedGameIds, args.publishedAt, args.reportDate, args.reportAuthor ?? null, args.reviewSpans ?? []);
    if (paired) {
      playerEvents = [...playerEvents.filter(event => !paired.names.includes(event.playerName)), ...paired.events];
      if (interpretation.changes) interpretation.changes = interpretation.changes.filter(change => !change.playersIn.some(p => paired.names.includes(p.name)
        && !paired.events.some(e => e.playerId === p.playerId && e.state === "will_play")));
    }
  }
  if (interpretation?.lineContext?.context === "game" && args.publicationRoster && args.publishedAt && args.gameTeamIds?.length === 2) {
    const teamId = args.reportTeamId;
    const opponentId = args.gameTeamIds.find(id => id !== teamId);
    const entries = teamId && args.gameTeamIds.includes(teamId) && opponentId ? reportedLineupEntries(original, interpretation.changes, playerEvents, opponentId) : [];
    for (const entry of entries) {
      const matches = eventPlayers.filter(player => player.fullName === entry.playerName);
      const player = matches.length === 1 ? matches[0] : null;
      if (player?.playerId !== entry.playerId || player.teamId !== teamId || args.reviewSpans?.some(span =>
        span.start < entry.evidence.end && entry.evidence.start < span.end)) continue;
      const event = playerEvents.find(event => event.kind === "participation" && event.playerId === entry.playerId
        && event.evidence.start === entry.evidence.start && event.evidence.end === entry.evidence.end);
      if (event) {
        event.teamId = player.teamId;
        event.times = { observation: args.publishedAt, reference: null, applicability: "unresolved" };
      }
    }
  }
  const participationObservations = interpretation ? [] : extractTweetPlayerEvents({ text: original, players: args.rosterEntries, reviewSpans: args.reviewSpans, publishedAt: args.publishedAt ?? null })
    .filter((event) => event.kind === "participation" && event.state === "observed" && event.modality === "negated");
  let goalieStates: RowGoalieState[] | null = null;
  if (interpretation) {
    scratches = interpretation.units.filter((unit) => unit.situation === "scratch" && unit.complete).flatMap((unit) => unit.players.map((player) => player.name));
    injuries = playerEvents.filter((event) => event.kind === "injury" && (event.availability === "out" || ["new_injury", "ongoing", "setback"].includes(event.state))).flatMap((event) => args.rosterEntries.filter((entry) => entry.playerId === event.playerId).map((entry) => entry.fullName));
    forwards = interpretation.units.filter((unit) => unit.situation === "es_forward" && unit.complete).map((unit) => unit.players.map((player) => player.name));
    defensePairs = interpretation.units.filter((unit) => unit.situation === "es_defense" && unit.complete).map((unit) => unit.players.map((player) => player.name));
    if (interpretation.context === "unknown") {
      const dated = playerEvents.find(event => event.kind === "goalie" && event.effectiveDate && event.state === "confirmed"
        && event.teamId != null && args.gameTeamIds?.includes(event.teamId));
      if (dated) {
        interpretation.context = "game";
        interpretation.lineContext = { context: "game", phase: "pregame", evidence: [{ ...dated.evidence, signal: "game" }] };
      }
    }
    const rowGoalies = buildRowGoalies({ interpretation, events: playerEvents, rosterEntries: args.rosterEntries });
    goalies = rowGoalies.goalies;
    goalieStates = rowGoalies.states;
    powerPlayDetection.units = interpretation.units.filter((unit) => unit.situation === "pp" && unit.complete).map((unit) => unit.players.map((player) => player.name));
    powerPlayDetection.labels = interpretation.units.filter((unit) => unit.situation === "pp" && unit.complete).map((unit) => unit.explicitNumber && unit.number === 1 ? "pp1" : unit.explicitNumber && unit.number === 2 ? "pp2" : null);
  }
  return {
    forwards,
    defensePairs,
    goalies,
    scratches,
    injuries,
    metadata: {
      ...(participationObservations.length ? { participationObservations } : {}),
      ...(interpretation ? { interpretation: {
        ...interpretation, events: playerEvents,
        identityContext: {
          basis: args.publicationRoster ? "publication_roster" : "current_membership", sourcePublishedAt: args.publishedAt ?? null,
          ...(args.uniqueInitials?.length ? { uniqueInitials: args.uniqueInitials } : {}),
          eventRosterRevision: eventPlayers.map((player) => [player.playerId, player.fullName, player.lastName, player.teamId, player.position, ...(player.aliases ?? [])].join(":")).sort().join("|"),
        },
      } } : {}),
      ...(interpretation ? { goalieStates: goalieStates ?? [] } : {}),
      powerPlayUnits: powerPlayDetection.units,
      powerPlayUnitLabels: powerPlayDetection.labels,
      transactionSignals,
    },
  };
}

/**
 * Where a queued tweet came from, read only from what intake stored. FxTwitter rows (raw_payload.provider
 * "fxtwitter", written by supabase/functions/x-timeline-poll toQueueRow) carry the status as raw_payload.fx: a repost
 * arrives as the original (its id, author and clock) with reposted_by set, or, when unhydrated, as the "RT @x:" wrapper
 * itself. IFTTT rows only expose the relaying account and an "RT @x:" prefix. The relaying account is never returned
 * as the original author. `dedupKey` keys reposts on the original tweet id, so a relay and its original collapse.
 */
export type TweetSourceProvenance = {
  provider: "fxtwitter" | "ifttt";
  postKind: "post" | "repost" | "repost_wrapper" | "quote";
  originalAuthor: string | null;
  originalAuthorName: string | null;
  relayAccount: string | null;
  originalTweetId: string | null;
  relayTweetId: string | null;
  dedupKey: string | null;
  quotedTweetId: string | null;
  quotedAuthor: string | null;
  quotedText: string | null;
  altTexts: string[];
  publishedAt: string | null;
  publicationTimeBasis: "provider_timestamp" | "tweet_id_or_unknown";
  /** True only when publishedAt is the original post's own clock (not a relay's). */
  timestampIsOriginal: boolean;
  /** The native DFO status carried this queue row's own ID, text and publication second. */
  verifiedDfoBulletinId?: string;
  ingestedAt: string;
  ingestedAtBasis: "first_seen_at" | "received_at";
};

const PROVENANCE_HANDLE = /^@?([A-Za-z0-9_]{1,15})$/;
const provenanceHandle = (value: unknown) => typeof value === "string" ? value.match(PROVENANCE_HANDLE)?.[1] ?? null : null;
const provenanceId = (value: unknown) => typeof value === "string" && /^\d+$/.test(value) ? value : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : null;
const sameHandle = (left: string | null, right: string | null) => !!left && !!right && left.toLowerCase() === right.toLowerCase();

// Fx and oEmbed expose two spellings of the same terminal media link.
const dfoMediaLink = / (?:https:\/\/t\.co\/|(?:https:\/\/)?pic\.twitter\.com\/)([A-Za-z0-9]+)$/u;
const dfoNamedHeading = /^([\p{L}\p{M}.'’ -]+): (Injury|Goalie Start): ([\p{L}\p{M}.'’ -]+?) (.+)\.$/u;
const weekday = "(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)";
const dfoInjuryReturn = new RegExp(String.raw`^\(undisclosed\) will return vs\. (?:the )?([\p{L}\p{M} '-]+) on ${weekday}$`, "u");
const dfoExpectedStart = new RegExp(String.raw`^is expected to start ${weekday} in ([\p{L}\p{M} '-]+)$`, "u");

function readDfoNamedHeading(text: string) {
  const match = dfoNamedHeading.exec(text.replace(dfoMediaLink, ""));
  if (!match) return null;
  const [, name, kind, surname, predicate] = match;
  if (!name!.endsWith(" " + surname!)) return null;
  const subjectStart = name!.length + kind!.length + 4;
  const goalie = kind === "Goalie Start";
  const opponent = (goalie ? dfoExpectedStart : dfoInjuryReturn).exec(predicate!)?.[1];
  if (!opponent) return null;
  return { name: name!, surname: surname!, subjectStart, subjectEnd: subjectStart + surname!.length, goalie, opponent };
}

export function buildTweetSourceProvenance(event: LinesCccIftttEventInput): TweetSourceProvenance {
  const raw = (event.raw_payload ?? {}) as Record<string, any>;
  const fx = raw.provider === "fxtwitter" && raw.fx && typeof raw.fx === "object" ? raw.fx as Record<string, any> : null;
  const account = provenanceHandle(event.source_account) ?? provenanceHandle(event.username);
  const publishedAt = normalizeTweetPostedAt(event.tweet_created_at);
  const firstSeen = [raw.first_seen_at, fx?.first_seen_at].find((value) => typeof value === "string" && Number.isFinite(Date.parse(value))) as string | undefined;
  const base = {
    publishedAt, publicationTimeBasis: publishedAt ? "provider_timestamp" as const : "tweet_id_or_unknown" as const,
    ingestedAt: firstSeen ?? event.received_at, ingestedAtBasis: firstSeen ? "first_seen_at" as const : "received_at" as const,
  };
  const rtAuthor = (text: unknown) => typeof text === "string" ? provenanceHandle(text.match(/^\s*RT @([A-Za-z0-9_]{1,15}):/)?.[1]) : null;
  const dedup = (original: string | null, relay: string | null) => original ? `tweet:${original}` : relay ? `relay:${relay}` : null;
  if (fx) {
    const author = provenanceHandle(fx.author?.screen_name);
    const repostedBy = provenanceHandle(fx.reposted_by?.screen_name);
    const wrapperId = provenanceId(fx.repost_wrapper_id);
    const statusId = provenanceId(fx.id) ?? provenanceId(event.tweet_id);
    const quote = fx.quote && typeof fx.quote === "object" ? fx.quote as Record<string, any> : null;
    const summary = raw.quote && typeof raw.quote === "object" ? raw.quote as Record<string, any> : null;
    const quoted = {
      quotedTweetId: provenanceId(summary?.id) ?? provenanceId(quote?.id),
      quotedAuthor: provenanceHandle(summary?.author_handle) ?? provenanceHandle(quote?.author?.screen_name),
      quotedText: typeof summary?.text === "string" ? summary.text : typeof (quote?.raw_text?.text ?? quote?.text) === "string" ? quote!.raw_text?.text ?? quote!.text : null,
    };
    const media = Array.isArray(fx.media?.all) ? fx.media.all : [];
    const altTexts = media.map((item: any) => item?.altText ?? item?.alt_text).filter((alt: unknown): alt is string => typeof alt === "string" && alt.trim() !== "");
    const wrapped = sameHandle(author, account) ? rtAuthor(fx.raw_text?.text ?? fx.text) : null;
    if (wrapped) {
      // The unhydrated wrapper: id, text and clock are the relay's; the original id is not known yet.
      return { provider: "fxtwitter", postKind: "repost_wrapper", originalAuthor: wrapped, originalAuthorName: null, relayAccount: author,
        originalTweetId: null, relayTweetId: statusId, dedupKey: dedup(null, statusId), ...quoted, altTexts, ...base, timestampIsOriginal: false };
    }
    const repost = !!author && !sameHandle(author, account) && (!!repostedBy || !!wrapperId);
    const verifiedDfo = sameHandle(author, "DFOFantasy") && sameHandle(author, account) && !repost && !quoted.quotedTweetId && statusId != null
      && fx.id === statusId && event.tweet_id === statusId && fx.raw_text?.text === event.text && publishedAt != null
      && Number.isSafeInteger(fx.created_timestamp) && fx.created_timestamp === Math.floor(Date.parse(publishedAt) / 1000)
      && expectedLineupBulletin(event.text ?? "") !== null;
    return { provider: "fxtwitter", postKind: repost ? "repost" : quoted.quotedTweetId ? "quote" : "post",
      ...(verifiedDfo ? { verifiedDfoBulletinId: statusId } : {}),
      originalAuthor: author, originalAuthorName: typeof fx.author?.name === "string" ? fx.author.name : null,
      relayAccount: repost ? repostedBy ?? account : null, originalTweetId: statusId, relayTweetId: repost ? wrapperId : null,
      dedupKey: dedup(statusId, null), ...quoted, altTexts, ...base, timestampIsOriginal: !!publishedAt };
  }
  const tweetId = provenanceId(event.tweet_id) ?? extractTweetIdFromUrl(event.link_to_tweet);
  const relayed = rtAuthor(event.text);
  if (relayed) {
    return { provider: "ifttt", postKind: "repost", originalAuthor: relayed, originalAuthorName: null, relayAccount: account,
      originalTweetId: null, relayTweetId: tweetId, dedupKey: dedup(null, tweetId), quotedTweetId: null, quotedAuthor: null, quotedText: null,
      altTexts: [], ...base, timestampIsOriginal: false };
  }
  return { provider: "ifttt", postKind: "post", originalAuthor: account, originalAuthorName: null, relayAccount: null,
    originalTweetId: tweetId, relayTweetId: null, dedupKey: dedup(tweetId, null), quotedTweetId: null, quotedAuthor: null, quotedText: null,
    altTexts: [], ...base, timestampIsOriginal: !!publishedAt };
}

/** Both intake routes provide these together only for the selected original post and its dated NHL roster. */
type TweetRosterContext = {
  inferenceRosterByTeam?: Map<number, RosterNameEntry[]>;
  inferencePublishedAt?: string;
  prospectiveAliases?: PlayerNameAliasRow[];
  groupedAliases?: PlayerNameAliasRow[];
  inferredBeatTeamIds?: number[];
};

function groupedAliasUses(text: string, aliases: PlayerNameAliasRow[], dated: Map<number, RosterNameEntry[]>) {
  const activePlayers = [...dated.values()].flat();
  return aliases.flatMap(alias => {
    if (!alias.alias.trim()) return [];
    const pattern = alias.alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const hits = [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_#@])${pattern}(?![\\p{L}\\p{N}_])`, "giu"))];
    const role = positionGroupSlotRole(alias.position_group);
    const uses = hits.map(hit => {
      const start = hit.index;
      const end = start + hit[0].length;
      const scope = qualifyAliasClaim({ body: text, start, end, activePlayers });
      return { rawName: hit[0], start, end, teamId: scope.teamId, role: scope.role, playerId: alias.player_id };
    });
    // The slot parser shares its supplied roster across rows. If any repeat lacks the same proof, keep the spelling in review.
    return uses.every(use => use.teamId === alias.team_id && (role == null || use.role === role))
      ? uses.map(use => ({ ...use, teamId: alias.team_id!, role, alias })) : [];
  });
}

/** Only dismiss the surname occurrence covered by the resolved printed lineup cell. */
function reviewsOutsideResolvedLineupNames(
  reviews: TweetRosterNameMatch[], units: TweetInterpretation["units"], text: string, teamId: number, datedRoster: RosterNameEntry[],
  prospective?: PlayerNameAliasRow[],
) {
  const defenseRoster = prospective?.length ? prospectiveSlotRoster(datedRoster, prospective, teamId, "es_defense") : datedRoster;
  return reviews.filter(hit => {
    if (hit.reason !== "ambiguous_name" || (hit.teamId !== null && hit.teamId !== teamId)
      || text.slice(hit.start, hit.end) !== hit.rawName) return true;
    return !units.some(unit => {
      const role = unit.situation;
      if (!unit.complete || (role !== "es_forward" && role !== "es_defense")) return false;
      return unit.evidence.some((span, index) => {
        if (span.end !== hit.end || span.start >= hit.start || text.slice(span.start, span.end) !== span.text
          || !/^\p{Lu}\p{Ll}{0,3}\.[ \t]*$/u.test(text.slice(span.start, hit.start))) return false;
        const player = resolveTweetNameToRosterEntry(span.text, role === "es_defense" ? defenseRoster : datedRoster, role);
        if (!player || player.teamId !== teamId || player.playerId !== unit.players[index]?.playerId
          || !hit.candidatePlayerIds.includes(player.playerId) || playerPositionRole(player) !== role) return false;
        if (player.roleAliases?.some(alias => alias.role === role && alias.alias.toLowerCase() === span.text.toLowerCase())) return true;

        // Check the entire dated team, including aliases on a different player. A role tie-break alone is insufficient.
        const prefix = text.slice(span.start, hit.start).trim();
        if (prefix !== player.fullName[0] + "." || normalizeIdentityName(hit.rawName) !== normalizeIdentityName(player.lastName)) return false;
        const otherPlayers = datedRoster.filter(other => other.playerId !== player.playerId);
        return resolvePlayerIdentity(span.text, otherPlayers, teamId, role).status === "missing_player";
      });
    });
  });
}

/**
 * A bare surname shared by teammates who play different positions is settled by its own printed row:
 * the forward line admits only the forward, the defense pair only the defenseman. Every appearance of
 * the spelling anywhere in the post must be settled this way, because the review mask applies to the spelling.
 */
function reviewsSettledByLineupSlot(reviews: TweetRosterNameMatch[], text: string, teamId: number,
  scope: (open: TweetRosterNameMatch[]) => RosterNameEntry[],
  read: (open: TweetRosterNameMatch[]) => ReturnType<typeof interpretTweetUnits>["units"]) {
  const key = (hit: TweetRosterNameMatch) => normalizeIdentityName(hit.rawName);
  const members = scope([]);
  const eligible = reviews.filter(hit => {
    if (hit.reason !== "ambiguous_name" || hit.teamId !== teamId || hit.candidatePlayerIds.length < 2
      || text.slice(hit.start, hit.end) !== hit.rawName) return false;
    const players = hit.candidatePlayerIds.map(id => members.filter(player => player.playerId === id));
    if (players.some(found => found.length !== 1 || found[0]!.teamId !== teamId || normalizeIdentityName(found[0]!.lastName) !== key(hit))) return false;
    const roles = players.map(found => playerPositionRole(found[0]!));
    return roles.every(role => role === "es_forward" || role === "es_defense" || role === "goalie") && new Set(roles).size === roles.length
      && new Set(players.map(found => normalizeIdentityName(found[0]!.fullName))).size === players.length;
  });
  if (!eligible.length) return [];
  const units = read(reviews.filter(hit => !eligible.includes(hit)));
  const settled = new Map<TweetRosterNameMatch, number>();
  const held: TweetRosterNameMatch[] = [];
  const duplicates: Array<{ span: { start: number; end: number; text: string }; playerId: number }> = [];
  for (const hit of eligible) {
    const players = units.flatMap(unit => {
      const role = unit.situation;
      if (!unit.complete || (role !== "es_forward" && role !== "es_defense")) return [];
      // One row alone is not slot evidence. The row must sit in a printed block of its own kind.
      if (units.filter(other => other.complete && other.situation === role).length < 2) return [];
      return unit.evidence.flatMap((span, index) => {
        const player = members.find(member => member.playerId === unit.players[index]?.playerId);
        return span.start === hit.start && text.slice(span.start, span.end) === span.text && span.text.startsWith(hit.rawName)
          && /^[ \t]*[-‐‑–—−]?$/u.test(span.text.slice(hit.rawName.length))
          && player != null && hit.candidatePlayerIds.includes(player.playerId) && playerPositionRole(player) === role ? [player.playerId] : [];
      });
    });
    // The selected player may fill no other row of the same reading, by this spelling or by any alias.
    const uses = players.length === 1 ? units.flatMap(unit => unit.evidence.flatMap((span, index) =>
      unit.players[index]?.playerId === players[0] ? [span] : [])) : [];
    if (uses.length === 1) settled.set(hit, players[0]!);
    else if (uses.length > 1) { held.push(hit); duplicates.push(...uses.filter(span => span.start !== hit.start).map(span => ({ span, playerId: players[0]! }))); }
  }
  // One printed player cannot fill two rows. A repeated selection leaves the whole spelling for review.
  const proven = [...settled.keys()].filter(hit => [...settled].every(([other, id]) => other === hit || key(other) !== key(hit) || id !== settled.get(hit)));
  // An occurrence held only because its player is printed twice does not undo a row proven elsewhere.
  const open = new Set(reviews.filter(hit => !proven.includes(hit) && !held.includes(hit)).map(key));
  // The mask is lifted for the spelling across the whole post, so every appearance must be one of the
  // proven rows, including an appearance inside a link, a hashtag or a longer token that raised no prompt.
  const printed = normalizeIdentityName(text);
  for (const name of new Set(proven.map(key))) {
    if (printed.split(name).length - 1 !== proven.filter(hit => key(hit) === name).length + held.filter(hit => key(hit) === name).length) open.add(name);
  }
  const result = proven.filter(hit => !open.has(key(hit)));
  // The second use of the same player is held where it is printed, so the review covers both places.
  for (const { span, playerId } of duplicates) {
    const rawName = span.text.replace(/[ \t]*[-‐‑–—−]?$/u, "");
    if (!rawName || reviews.some(hit => hit.start < span.start + rawName.length && span.start < hit.end)) continue;
    reviews.push({ rawName, start: span.start, end: span.start + rawName.length, teamId, reason: "ambiguous_name", candidatePlayerIds: [playerId] });
  }
  return result;
}

/** Keep incomplete lineup rows, but avoid identity review when both literal names are settled. */
function resolvedNameReviewFragments(args: {
  text: string;
  teamId: number;
  publishedAt: string;
  roster: Map<number, RosterNameEntry[]>;
  ordinary: Map<number, RosterNameEntry[]>;
  establishedTeam: boolean;
  interpretation: TweetInterpretation;
  review: readonly { start: number; end: number }[];
}) {
  const { text, teamId, publishedAt, roster, ordinary, interpretation, review } = args;
  if (!interpretation.excludedUnits?.length
    && !interpretation.unresolved.some(issue => issue.situation === "goalie" && issue.reason === "missing_player")) return [];
  const players = [...roster.values()].flat();
  const ordinaryPlayers = [...ordinary.values()].flat();
  const keys = (p: RosterNameEntry) => [p.fullName, p.lastName, ...(p.aliases ?? []), ...(p.roleAliases ?? []).map(a => a.alias)]
    .map(normalizeIdentityName);
  const forwards = (interpretation.excludedUnits ?? []).flatMap(unit => {
    if (unit.situation !== "es_forward" || unit.complete || unit.players.length !== 2 || unit.evidence.length !== 2) return [];
    const [first, second] = unit.evidence;
    if (!first || !second || first.end >= second.start
      || !/^[ \t]*[-‐‑–—−]+[ \t]*$/u.test(text.slice(first.end, second.start))) return [];
    const start = first.start, end = second.end;
    if (review.some(span => span.start < end && span.end > start)) return [];
    const fragment = text.slice(start, end);
    const compound = normalizeIdentityName(fragment);
    if ([...players, ...ordinaryPlayers].some(player => keys(player).includes(compound))) return [];
    const ids = unit.players.map(player => player.playerId);
    if (ids[0] === ids[1]) return [];
    const isResolved = unit.evidence.every((span, index) => {
      if (!span.text || span.start >= span.end || text.slice(span.start, span.end) !== span.text) return false;
      const name = normalizeIdentityName(span.text);
      const matching = players.filter(player => player.teamId === teamId && keys(player).includes(name));
      return matching.length === 1 && matching[0]!.playerId === ids[index] && playerPositionRole(matching[0]!) === "es_forward"
        && [matching[0]!.fullName, matching[0]!.lastName].some(canonical => normalizeIdentityName(canonical) === name)
        && !ordinaryPlayers.some(player => player.teamId === teamId && player.playerId !== ids[index] && keys(player).includes(name));
    });
    return isResolved ? [{ start, end, text: fragment, publishedAt, teamId, playerIds: ids }] : [];
  });

  const defense = (interpretation.excludedUnits ?? []).flatMap(unit => {
    if (!args.establishedTeam || unit.situation !== "es_defense" || unit.complete || unit.group != null
      || unit.players.length !== 1 || unit.evidence.length !== 1) return [];
    const span = unit.evidence[0]!, id = unit.players[0]!.playerId;
    const name = normalizeIdentityName(span.text);
    const matches = players.filter(player => player.teamId === teamId && keys(player).includes(name));
    if (matches.length !== 1 || matches[0]!.playerId !== id || playerPositionRole(matches[0]!) !== "es_defense"
      || ![matches[0]!.fullName, matches[0]!.lastName].some(canonical => normalizeIdentityName(canonical) === name)
      || players.some(player => player.playerId === id && player.teamId !== teamId)
      || ordinaryPlayers.some(player => player.teamId === teamId && player.playerId !== id && keys(player).includes(name))
      || review.some(hit => hit.start < span.end && span.start < hit.end)) return [];
    const endOfLine = text.indexOf("\n", span.end);
    if (text.slice(span.start, span.end) !== span.text
      || text.slice(text.lastIndexOf("\n", span.start - 1) + 1, endOfLine < 0 ? text.length : endOfLine).trim() !== span.text) return [];
    const pairs = interpretation.units.filter(row => row.situation === "es_defense" && row.group == null && row.complete);
    const ids = pairs.flatMap(row => row.players.map(player => player.playerId));
    const previous = pairs[2]?.evidence.at(-1);
    if (pairs.length !== 3 || !pairs.every((row, i) => row.number === i + 1 && row.players.length === 2)
      || new Set(ids).size !== 6 || ids.includes(id) || !previous || previous.end >= span.start
      || !/^[ \t\r]*\n[ \t]*$/.test(text.slice(previous.end, span.start))) return [];
    // His identity is settled. The interpretation still retains a partial row, with no D4 assignment.
    return [{ ...span, teamId, publishedAt, playerIds: [id], situation: "es_defense" }];
  });

  const starts = interpretation.unresolved.flatMap(issue => {
    if (issue.situation !== "goalie" || issue.reason !== "missing_player" || issue.candidates?.length) return [];
    const { start, end, text: fragment } = issue;
    const subject = /^(.+?)[ \t]+starts$/iu.exec(fragment)?.[1];
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = text.indexOf("\n", end);
    if (!subject || text.slice(start, end) !== fragment
      || text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd).trim() !== fragment
      || review.some(span => span.start < end && span.end > start)) return [];
    const whole = normalizeIdentityName(fragment);
    if ([...players, ...ordinaryPlayers].some(player => keys(player).includes(whole))) return [];
    const name = normalizeIdentityName(subject);
    const matches = players.filter(player => keys(player).includes(name));
    const goalie = matches[0];
    if (matches.length !== 1 || !goalie || goalie.teamId !== teamId || playerPositionRole(goalie) !== "goalie"
      || ![goalie.fullName, goalie.lastName].some(canonical => normalizeIdentityName(canonical) === name)
      || ordinaryPlayers.some(player => player.playerId !== goalie.playerId && keys(player).includes(name))) return [];
    const event = interpretation.events?.some(event => event.kind === "goalie" && event.state === "confirmed"
      && event.goalieRole === "starter" && event.modality === "affirmative" && !event.observation && !event.reviewReason
      && event.playerId === goalie.playerId && event.teamId === teamId && event.times?.observation === publishedAt
      && event.evidence.start === start && event.evidence.end === end && event.evidence.text === fragment);
    return event ? [{ start, end, text: fragment, publishedAt, teamId, playerIds: [goalie.playerId] }] : [];
  });
  return [...forwards, ...defense, ...starts];
}

type NativeDfoHeading = { sourceId: string; publishedAt: string };

function verifiedDfoHeadingSource(source: Pick<ParsedLinesCccSource, "primaryTextSource" | "rawText" | "rawPayload"
  | "tweetId" | "tweetPostedAt" | "sourceUrl" | "sourceHandle" | "metadata">,
  provenance: TweetSourceProvenance | undefined, sourceAccount: unknown, selected: string): NativeDfoHeading | null {
  if (provenance?.provider !== "fxtwitter" || provenance.postKind !== "post" || !provenance.timestampIsOriginal
    || !sameHandle(provenance.originalAuthor, "DFOFantasy") || !sameHandle(provenance.originalAuthor, provenanceHandle(sourceAccount))
    || (source.primaryTextSource !== "ifttt_text" && source.primaryTextSource !== "wrapper_oembed")) return null;
  const { rawText, rawPayload } = source;
  const fx = rawPayload?.fx as Record<string, any> | undefined;
  if (!rawText || fx?.raw_text?.text !== rawText || fx.reposted_by || fx.repost_wrapper_id || fx.quote || rawPayload?.quote
    || fx.replying_to || fx.replying_to_handle || fx.replying_to_status || fx.replying_to_status_id
    || !readDfoNamedHeading(rawText) || selected.replace(dfoMediaLink, " $1") !== rawText.replace(dfoMediaLink, " $1")) return null;
  const sourceId = provenance.originalTweetId, publishedAt = normalizeTweetPostedAt(source.tweetPostedAt);
  const providerUrl = typeof source.metadata?.providerPostUrl === "string" ? source.metadata.providerPostUrl : null;
  const statusId = (url: string | null | undefined) =>
    /^https:\/\/(?:x|twitter)\.com\/DFOFantasy\/status\/(\d+)\/?(?:[?#][^\s]*)?$/iu.exec(url ?? "")?.[1];
  const nativeClock = providerUrl && tweetPublicationFromUrl(providerUrl);
  if (!sourceId || sourceId !== source.tweetId || sourceId !== fx.id || sourceId !== statusId(providerUrl)
    || !sameHandle(provenanceHandle(fx.author?.screen_name), "DFOFantasy") || !sameHandle(provenanceHandle(source.sourceHandle), "DFOFantasy")
    || (source.primaryTextSource === "wrapper_oembed" && statusId(source.sourceUrl) !== sourceId)
    || !publishedAt || publishedAt !== provenance.publishedAt || !nativeClock || !Number.isSafeInteger(fx.created_timestamp)
    || fx.created_timestamp !== Math.floor(Date.parse(publishedAt) / 1000)
    || fx.created_timestamp !== Math.floor(Date.parse(nativeClock) / 1000)) return null;
  return { sourceId, publishedAt };
}

function verifiedDfoHeadingSubject(text: string, native: NativeDfoHeading, teamId: number, dated: Map<number, RosterNameEntry[]>,
  ordinary: Map<number, RosterNameEntry[]>, review: TweetRosterNameMatch[], events: readonly TweetPlayerEvent[]) {
  const report = readDfoNamedHeading(text);
  if (!report || normalizeIdentityName(report.opponent).includes(normalizeIdentityName(report.surname))) return null;
  const opponents = Object.values(teamsInfo).filter(team => bulletinNamesOpponent(report.opponent, team.id));
  if (opponents.length !== 1 || opponents[0]!.id === teamId) return null;
  const candidates = [...dated.values()].flat().filter(player => player.fullName === report.name);
  const subject = candidates[0], role = subject && playerPositionRole(subject);
  if (candidates.length !== 1 || !subject || subject.lastName !== report.surname || subject.teamId !== teamId
    || (report.goalie ? role !== "goalie" : role !== "es_forward" && role !== "es_defense")) return null;
  const existing = [...ordinary.values()].flat().filter(player => player.fullName === report.name);
  if (existing.length !== 1 || existing[0]?.playerId !== subject.playerId || existing[0].teamId !== teamId
    || playerPositionRole(existing[0]) !== role) return null;
  const hits = review.filter(hit => hit.start < report.subjectEnd && hit.end > report.subjectStart);
  const hit = hits[0];
  if (hits.length !== 1 || !hit || hit.reason !== "ambiguous_name" || hit.rawName !== report.surname
    || hit.start !== report.subjectStart || hit.end !== report.subjectEnd || (hit.teamId != null && hit.teamId !== teamId)
    || !hit.candidatePlayerIds.includes(subject.playerId)
    || review.some(other => other !== hit && other.start < report.name.length)) return null;
  const headings = events.filter(event => event.playerId === subject.playerId && event.playerName === report.name
    && event.teamId === teamId && event.resolutionBasis === "full_name" && event.times?.observation === native.publishedAt
    && event.kind === (report.goalie ? "goalie" : "injury") && event.evidence.start === 0
    && event.evidence.end === hit.start - 1 && event.evidence.text === text.slice(0, hit.start - 1));
  if (headings.length !== 1) return null;
  return { hit, witness: { ...native, playerId: subject.playerId, teamId, role,
    headingSpan: { start: 0, end: report.name.length, text: report.name },
    bodySpan: { start: hit.start, end: hit.end, text: hit.rawName } } };
}

/** Three individually identified teammates and their named opponent in the same scheduled game. */
export function omissionReportTeam(text: string, teams: TeamDirectoryEntry[], dated: Map<number, RosterNameEntry[]> | undefined,
  games: Map<number, number> | undefined, review: TweetRosterNameMatch[], author: string | null) {
  const relay = /^RT @([\w]+):\s+/u.exec(text);
  const body = relay ? text.slice(relay[0].length) : text;
  const report = /^([\p{L}'’.-]+) (?:is the )?odd man out tonight vs\.? ([\p{L} -]+)\.\s+([\p{L}'’.-]+) to pair with ([\p{L}'’.-]+), per @[\w]+\.?$/iu.exec(body.trim());
  if (!report) return undefined;
  if (!dated || !games || review.length || !author || (relay && normalizeHandle(relay[1]) !== author)) return null;
  const names = [report[1]!, report[3]!, report[4]!].map(normalizeIdentityName);
  const roster = [...dated.values()].flat();
  const players = names.map(name => roster.filter(p => normalizeIdentityName(p.lastName) === name));
  if (players.some(matches => matches.length !== 1 || matches[0]!.position !== "D")) return null;
  const first = players[0]![0]!;
  if (new Set(players.map(matches => matches[0]!.playerId)).size !== 3 || players.some(matches => matches[0]!.teamId !== first.teamId)) return null;
  const team = teams.find(t => t.id === first.teamId);
  const opponentLabel = normalizeTextKey(report[2]!);
  const opponents = teams.filter(t => namesTeamInWords(opponentLabel, t) || includesNormalizedLabel(opponentLabel, normalizeTextKey(t.abbreviation)));
  if (!team || opponents.length !== 1 || opponents[0]!.id === team.id || !boundGameTeamIds(team, games)?.includes(opponents[0]!.id)) return null;
  return team;
}

/**
 * A post that the club labels alone cannot place can be bound by the players it names.
 * - No club labelled: every full dated-roster name printed belongs to one club.
 * - Several clubs labelled: the named players (full names, or bare surnames on a labelled club's roster) all belong to
 *   one of the labelled clubs and none belongs to another.
 * - Only other clubs labelled: a full name is printed and every labelled club stands as the opponent ("vs", "against", "@").
 * Each full name must belong to exactly one player league-wide. A card bound this way waits for a reviewer.
 */
// Surnames on a dated roster that are also ordinary English words. Bare, they count only where the post speaks of a player.
const COMMON_WORD_SURNAMES = new Set("akey allan back barkey barlow bean bear becher beck benn black blackwood blake bonk booth boucher bowman brink brown brunet buhr bump bunting butler carrick carrier chabot cole cotter crouse dean dobson doughty dowd duke dumba dunne erne fink fleury ford fortescue fowler frank frost fuder funk furlong garland gilbert gill ginning glass gourde gravel greaves gross hall hart hill holl howe hunt jarry kaiser kelly knight kulak laine lambert lazar luff malkin martin mercer miller milner miner morin morrow murphy musty mutter nelson nurse parent patera peart perron perry pickering pinto point poulter power quick ralph regula rust samson saros schmaltz schneider shaw shea shine skinner smith spence steel steen stillman stone strome talbot terry tucker walker walsh ward warren white wolf wood wright york young".split(" "));
const AMBIGUOUS_SURNAME_WORDS = new Set(["he", "but", "has", "back", "power", "rod", "wood", "brown", "white", "king", "young", "strong",
  "little", "long", "stone", "rich", "best", "blue", "star", "stars", "wild", "love", "hill", "west", "east", "day", "may", "will", "miles"]);
function soleFullNameClub(text: string, teams: TeamDirectoryEntry[], dated: Map<number, RosterNameEntry[]>,
  review: TweetRosterNameMatch[]): TeamDirectoryEntry | null {
  const everyone = [...dated.values()].flat();
  const letter = /[\p{L}\p{N}]/u;
  // Names are compared without case or accents, and every occurrence is inspected: a capitalised name from
  // another club, or a valid mention after a longer look-alike token, must still be seen.
  const fold = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-US");
  const body = fold(text);
  const occurs = (value: string, source = body) => {
    for (let at = source.indexOf(value); at >= 0; at = source.indexOf(value, at + 1)) {
      if (!letter.test(source[at - 1] ?? "") && !letter.test(source[at + value.length] ?? "")) return true;
    }
    return false;
  };
  // A bare surname that is also an ordinary word counts only where the post speaks of a player: followed by
  // punctuation, a possessive or a status word. "Hall of Fame night" names no one.
  const playerContext = /^(?:['’]s\b)?(?:[ \t]*(?:[,.;:!?)(/&\n-]|$)|\s+(?:and|is|was|will|won['’]t|has|had|did|didn['’]t|does|doesn['’]t|not|out|in|back|returns?|starts?|skat\w+|left|leaves|remains?|scratched|questionable|doubtful|to|on|at|for|got|gets|took|takes|receiv\w+|scor\w+|play\w*|practic\w+|miss\w*|dress\w*|sits|sat|suffer\w+|sustain\w+|went|goes|draws|drew|comes|came|slots?|mov\w+|join\w+|clear\w+|placed|recalled|assigned|loaned|activated|signed|said|says)\b)/iu;
  const mentioned = (value: string, source: string) => {
    for (let at = source.indexOf(value); at >= 0; at = source.indexOf(value, at + 1)) {
      if (!letter.test(source[at - 1] ?? "") && !letter.test(source[at + value.length] ?? "") && playerContext.test(source.slice(at + value.length))) return true;
    }
    return false;
  };
  const printed = everyone.filter(player => {
    const name = fold(player.fullName?.trim() ?? "");
    return name.includes(" ") && occurs(name);
  });
  if (printed.some(player => player.teamId == null)) return null;
  if (printed.some(player => everyone.some(other => other !== player && fold(other.fullName ?? "") === fold(player.fullName ?? "")))) return null;
  const labelled = findLabelMatchedTeams(text, teams).map(team => team.id);
  const clubs = new Set(printed.map(player => player.teamId!));
  // A trade or claim names the club a player leaves and the club he joins. The roster cannot say which the report is about.
  if (labelled.length > 1 && /\b(?:trad(?:e|ed|es|ing)|dealt|acquir\w*|claim(?:s|ed|ing)?|(?:off|on|through)\s+waivers\s+(?:from|by)|waiver\s+(?:pickup|wire)|in exchange|swap(?:s|ped)?)\b/iu.test(text)) return null;
  if (labelled.length > 1) {
    // A bare surname counts only on a labelled club's own roster, in its printed capitalisation, and never for a common word.
    const plain = text.normalize("NFKD").replace(/\p{M}/gu, "");
    for (const id of labelled) for (const player of dated.get(id) ?? []) {
      const surname = (player.lastName ?? "").normalize("NFKD").replace(/\p{M}/gu, "");
      if (surname.length >= 4 && !AMBIGUOUS_SURNAME_WORDS.has(surname.toLowerCase()) && /^\p{Lu}/u.test(surname)
        && (COMMON_WORD_SURNAMES.has(surname.toLowerCase()) ? mentioned(surname, plain) : occurs(surname, plain))) clubs.add(id);
    }
  }
  if (clubs.size !== 1) return null;
  const [teamId] = clubs;
  if (review.some(hit => hit.teamId != null && hit.teamId !== teamId)) return null;
  if (labelled.length && !labelled.includes(teamId!)) {
    if (!printed.length) return null;
    const opponent = (team: TeamDirectoryEntry) => buildTeamTextLabels(team).some(label => label.length >= 3
      && new RegExp(String.raw`(?:\bvs\.?|\bv\.?|\bversus|\bagainst|\bfacing|@)\s+(?:the\s+)?#?` + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + String.raw`(?![\p{L}\p{N}])`, "iu").test(text));
    if (!teams.filter(team => labelled.includes(team.id)).every(opponent)) return null;
  } else if (!labelled.length && !printed.length) return null;
  return teams.find(team => team.id === teamId) ?? null;
}

function interpretSourceRoster(args: TweetRosterContext & {
  text: string;
  snapshotDate: string;
  teams: TeamDirectoryEntry[];
  rosterByTeam: Map<number, RosterNameEntry[]>;
  gameIdByTeamId?: Map<number, number>;
  classification: GameDayTweetsClassification;
  nativePostId?: string | null;
  nativeDfoHeading?: NativeDfoHeading | null;
  sourceHandles: Array<string | null | undefined>;
  originalAuthor?: string | null;
  verifiedGoalieRepost?: boolean;
  verifiedFirstOffDate?: string | null;
  publishedAt?: string | null;
  nonNhl: boolean;
  bulletinTeam?: TeamDirectoryEntry | null;
  selectedQuote?: boolean;
  verifiedProspectiveForwardOriginal?: boolean;
  paragraphStarts?: ReadonlySet<number>;
}) {
  const { text, teams, classification } = args;
  const publishedAt = normalizeTweetPostedAt(args.inferencePublishedAt);
  const dated = publishedAt ? args.inferenceRosterByTeam : undefined;
  const roster = args.rosterByTeam;
  const author = normalizeHandle(args.originalAuthor);
  const beat = author && publishedAt ? BEAT_REPORTER_REVIEWS.find((review) =>
    review.handle === author && Date.parse(review.reviewedAt) <= Date.parse(publishedAt)) : undefined;
  const beatTeamIds = beat ? teams.filter((team) => beat.verdict === "beat" && beat.teamAbbrevs.includes(team.abbreviation)).map((team) => team.id)
    : author ? args.inferredBeatTeamIds : [];
  const inference = !args.nonNhl && dated ? inferTweetRosterNames({ text, teams, rosterByTeam: dated, beatTeamIds,
    postTeamId: resolveLinesCccTeam({ text, teams, classification })?.id }) : null;
  const established = teams.find((team) => team.id === inference?.establishedTeamId);
  const initialReview = inference?.review ?? [];
  const auto = inference?.autoMatches ?? [];
  const scopedNames = inference?.scopedNames ?? [];
  const hasNameEvidence = Boolean(inference?.teammateTeamId || auto.length || initialReview.length || scopedNames.length);
  // Only the post itself can bind a new name reading to a team's game. Score the rosters at most once.
  let clubFromFullNames = false;
  let team = args.nonNhl ? null : args.bulletinTeam ?? (hasNameEvidence ? established : null) ?? resolveLinesCccTeam({
    text, teams, classification, rosterByTeam: roster, sourceHandles: hasNameEvidence ? [] : args.sourceHandles,
  });
  if (!args.nonNhl && !args.bulletinTeam && tweetPipelineFlags().interpretation && /\bodd man out tonight vs/iu.test(text)) {
    const memberships = publishedAt && easternReportDate(publishedAt) === args.snapshotDate ? dated : undefined;
    const reportTeam = omissionReportTeam(text, teams, memberships, args.gameIdByTeamId, initialReview, author);
    if (reportTeam !== undefined) team = reportTeam;
  }
  const tagged = !team && !args.nonNhl && dated && publishedAt && tweetPipelineFlags().interpretation
    ? taggedGameTimeDecision(text) : null;
  if (tagged && dated) {
    const entries = [...dated.values()].flat().filter(player => player.fullName === tagged.name);
    if (entries.length === 1 && entries[0]!.teamId === tagged.teamId
      && !initialReview.some(hit => hit.rawName === tagged.name || tagged.name.endsWith(" " + hit.rawName))) {
      team = teams.find(t => t.id === tagged.teamId) ?? null;
    }
  }
  if (!team && !args.nonNhl && !args.bulletinTeam && dated && publishedAt && tweetPipelineFlags().interpretation) {
    team = soleFullNameClub(text, teams, dated, initialReview);
    clubFromFullNames = Boolean(team);
  }
  const grouped = !args.nonNhl && dated && args.groupedAliases?.length
    && process.env.PLAYER_ALIAS_GROUPED_REVIEW_ENABLED === "true" && tweetPipelineFlags().interpretation
    ? groupedAliasUses(text, args.groupedAliases, dated) : [];
  const groupedTeams = new Set(grouped.map(use => use.teamId));
  if (!team && groupedTeams.size === 1) team = teams.find(club => groupedTeams.has(club.id)) ?? null;
  const admittedGrouped = grouped.filter(use => use.teamId === team?.id);
  const groupedMatches = (hit: { start: number; end: number }) => admittedGrouped.some(use => use.start === hit.start && use.end === hit.end);
  const groupedSlots = [...new Set(admittedGrouped.filter(use => use.role === "es_forward" || use.role === "es_defense").map(use => use.alias))];
  const groupedEvents = admittedGrouped.filter(use => use.role == null || use.role === "goalie");
  const uniqueInitials: TweetInitialsEvidence[] = auto.flatMap((hit) => hit.teamId == null ? [] :
    [{ text: hit.rawName, start: hit.start, end: hit.end, playerId: hit.playerId, teamId: hit.teamId }]);
  const opponentId = boundGameTeamIds(team, args.gameIdByTeamId)?.find(id => id !== team?.id);
  const expected = team && opponentId && dated && publishedAt && author === "dfofantasy" && args.nativePostId && tweetPipelineFlags().interpretation
    ? expectedLineupEvent(text, { rosters: dated, teamId: team.id, opponentId, publishedAt, gameDate: args.snapshotDate,
      postId: args.nativePostId, review: initialReview }) : null;
  const possibleReviews = expected ? [] : [...initialReview];
  if (!expected && team && dated && publishedAt && author && hasMixedMedicalMoves(text)) {
    const report = reportedClubRosterMoves(text, author);
    if (report && rosterMoveClub(report, team.id, publishedAt)) {
      const members = dated.get(team.id) ?? [];
      for (const { subject } of report.moves) {
        const name = normalizeIdentityName(subject.text);
        const exact = members.filter(player => [player.fullName, ...(player.aliases ?? [])].some(value => normalizeIdentityName(value) === name));
        if (new Set(exact.map(player => player.playerId)).size === 1 || possibleReviews.some(span => span.start <= subject.start && span.end >= subject.end)) continue;
        const candidates = exact.length ? exact : members.filter(player => player.lastName && name.endsWith(" " + normalizeIdentityName(player.lastName)));
        // A matching surname can suggest a reviewer candidate, but cannot stand in for a different printed full name.
        possibleReviews.push({ rawName: subject.text, start: subject.start, end: subject.end, teamId: team.id,
          reason: exact.length ? "ambiguous_name" : candidates.length ? "conflicting_context" : "no_dated_match",
          candidatePlayerIds: [...new Set(candidates.map(p => p.playerId))] });
      }
    }
  }

  const review = possibleReviews.filter((hit) => !groupedMatches(hit));

  // These aliases live for one source interpretation. Preserve the stored name and the exact source span.
  const scope = (open: TweetRosterNameMatch[]) => {
    const scoped = new Map(roster);
    if (auto.length || open.length) for (const [id, entries] of roster) {
      scoped.set(id, entries.map((entry) => {
        const aliases = auto.filter((hit) => hit.teamId === id && hit.playerId === entry.playerId).map((hit) => hit.rawName);
        const reviewOnlyNames = open.filter((hit) => hit.candidatePlayerIds.includes(entry.playerId)).map((hit) => normalizeIdentityName(hit.rawName));
        if (!aliases.length && !reviewOnlyNames.length) return entry;
        return { ...entry, aliases: [...new Set([...(entry.aliases ?? []), ...aliases])], reviewOnlyNames };
      }));
    }
    return scoped;
  };
  const prospective = team && established?.id === team.id ? args.prospectiveAliases : undefined;
  // Slot settlement and ordinary intake must read the post with the same roster, paragraph and printed-row inputs.
  const slotInputs = (rosterEntries: RosterNameEntry[], review: TweetRosterNameMatch[]) => {
    const defenseRoster = team && prospective?.some(alias => alias.position_group === "D")
      ? prospectiveSlotRoster(rosterEntries, prospective, team.id, "es_defense") : undefined;
    const forwardRoster = team && dated && args.verifiedProspectiveForwardOriginal
      && (classification === "lineup" || classification === "practice_lines")
      && prospective?.some(alias => alias.position_group === "F" && alias.team_id === team.id)
      ? prospectiveSlotRoster(rosterEntries.filter(entry => dated.get(team.id)?.some(member => member.playerId === entry.playerId)),
        prospective, team.id, "es_forward") : undefined;
    const reportedRows = classification === "lineup" && team && dated && inference?.establishedTeamId === team.id
      ? reportedLineupRows(text, team.id, dated, review, args.paragraphStarts) : undefined;
    return { defenseRoster, forwardRoster, reportedRows };
  };
  const slotSettled = team && dated && publishedAt && review.length && tweetPipelineFlags().interpretation
    ? reviewsSettledByLineupSlot(review, text, team.id, open => scope(open).get(team.id) ?? [],
      open => {
        const entries = scope(open).get(team.id) ?? [];
        const inputs = slotInputs(entries, open);
        return interpretTweetUnits(text, entries, inputs.defenseRoster, args.paragraphStarts, inputs.reportedRows, inputs.forwardRoster, open).units;
      }) : [];
  for (const hit of slotSettled) review.splice(review.indexOf(hit), 1);
  const scoped = scope(review);
  const rosterEntries = team ? scoped.get(team.id) ?? [] : [];
  // The existing unit parser alone receives exact grouped slot aliases. Ordinary text scanners retain their roster.
  const slotRoster = team && groupedSlots.length ? groupedSlotRoster(rosterEntries, groupedSlots, team.id) : undefined;
  // The legacy name scanners accept substrings. Remove review-only occurrences from those scans,
  // while the evidence-aware parser and event extractor use the untouched text, including its offsets.
  let scanText = text;
  for (const hit of [...review, ...slotSettled]) scanText = scanText.slice(0, hit.start) + " ".repeat(hit.end - hit.start) + scanText.slice(hit.end);
  const { defenseRoster, forwardRoster, reportedRows } = slotInputs(rosterEntries, review);
  const goalieName = extractGoalieName(scanText);
  const goalieIdentity = goalieName ? resolveTweetNameToRosterEntry(goalieName, rosterEntries, "goalie") : null;
  const structuredContent = buildStructuredContent({ reportTeamId: team?.id, reportDate: args.snapshotDate, reportAuthor: args.originalAuthor, text: scanText, originalText: text, classification, rosterEntries, reportedRows,
    defenseRoster, forwardRoster, paragraphStarts: args.paragraphStarts, publishedAt: dated ? publishedAt : args.publishedAt, publicationRoster: Boolean(dated), uniqueInitials, scopedNames,
    verifiedFirstOffDate: args.verifiedFirstOffDate,
    verifiedGoalieRepost: args.verifiedGoalieRepost,
    slotRoster, groupedEvents: groupedEvents.length ? groupedEvents : undefined,
    reviewSpans: review, eventPlayers: [...scoped.values()].flat(), creditedGameIds: args.gameIdByTeamId, gameTeamIds: boundGameTeamIds(team, args.gameIdByTeamId) });
  const interpreted = structuredContent.metadata?.interpretation as TweetInterpretation | undefined;
  if (expected && interpreted) (interpreted.events ??= []).push(expected);
  // A validated one-player bulletin has no second subject. "Draw back" does not name Oskar Bäck.
  const matched = expected ? { matchedPlayerIds: [expected.playerId], matchedNames: [expected.playerName], unmatchedNames: [] }
    : matchRosterNamesInTweet(scanText, rosterEntries, new Set(
      [...(interpreted?.units ?? []), ...(interpreted?.excludedUnits ?? [])]
        .filter(unit => unit.situation === "es_forward" || unit.situation === "es_defense")
        .flatMap(unit => unit.players.map(player => player.playerId))
    ));
  // Credit the exact completed slot without teaching the report-wide scanner a new spelling.
  if (forwardRoster && interpreted) {
    const proven = interpreted.units.filter(unit => unit.situation === "es_forward" && unit.complete)
      .flatMap(unit => unit.players.filter((player, i) => prospective?.some(alias =>
        alias.position_group === "F" && alias.team_id === team?.id && alias.player_id === player.playerId
        && normalizeIdentityName(alias.alias) === normalizeIdentityName(unit.evidence[i]!.text))));
    if (proven.length) {
      matched.matchedPlayerIds = [...new Set([...matched.matchedPlayerIds, ...proven.map(player => player.playerId)])].sort((a, b) => a - b);
      matched.matchedNames = [...new Set([...matched.matchedNames, ...proven.map(player => player.name)])].sort((a, b) => a.localeCompare(b));
    }
  }
  const mentionedIds = new Set([...matched.matchedPlayerIds, ...(interpreted?.events ?? []).map(event => event.playerId),
    ...(interpreted?.units ?? []).flatMap(unit => unit.players.map(player => player.playerId))]);
  // The News worker can run after a trade. Retain only the identities evidenced in this post.
  // Initials that choose between same-surname teammates count fully inside a complete lineup cell. In running prose
  // they identify the player for review, but the report stays private until a reviewer has seen it.
  const lineupCells = (interpreted?.units ?? []).filter(unit => unit.complete).flatMap(unit => unit.evidence);
  const proseNamesakeInitials: { start: number; end: number }[] = [];
  if (team && dated) for (const match of text.matchAll(/(?<![\p{L}\p{N}])(\p{Lu})\.[ \t]?(\p{Lu}[\p{L}\p{M}’'-]+)/gu)) {
    const owners = (dated.get(team.id) ?? []).filter(player => normalizeIdentityName(player.lastName) === normalizeIdentityName(match[2]!));
    if (owners.length < 2 || owners.filter(player => player.fullName.startsWith(match[1]!)).length !== 1) continue;
    const start = match.index!, end = start + match[0].length;
    if (!lineupCells.some(span => span.start < end && start < span.end)) proseNamesakeInitials.push({ start, end });
  }
  const intakeRosterEvidence: TweetNewsRosterEvidence | null = dated ? {
    ...(clubFromFullNames ? { clubFromFullNames: true } : {}),
    ...(proseNamesakeInitials.length ? { proseNamesakeInitials } : {}),
    source: args.selectedQuote ? "quoted" : "wrapper", text, publishedAt,
    players: [...scoped.values()].flat().filter(entry => mentionedIds.has(entry.playerId)).map(entry => ({
      id: entry.playerId, fullName: entry.fullName, lastName: entry.lastName, position: entry.position ?? null,
      team_id: entry.teamId ?? null, aliases: entry.aliases?.filter(alias => identityMentionPresent(scanText, alias)),
    })),
    reviewSpans: review.map(({ start, end }) => ({ start, end })),
  } : null;
  const resolvedFragments = team && dated && publishedAt && interpreted
    ? resolvedNameReviewFragments({ text, teamId: team.id, publishedAt, roster: dated, ordinary: roster, establishedTeam: inference?.establishedTeamId === team.id, interpretation: interpreted, review }) : [];
  const dfoHeading = team && dated && args.nativeDfoHeading && args.nativeDfoHeading.publishedAt === publishedAt && interpreted?.events
    ? verifiedDfoHeadingSubject(text, args.nativeDfoHeading, team.id, dated, roster, review, interpreted.events) : null;
  const unsettled = possibleReviews.filter((hit) => groupedMatches(hit)
    && !interpreted?.events?.some((event) => {
      const subject = event.claimAnchor?.subjectSpan;
      return subject?.start === hit.start && subject.end === hit.end && subject.text === hit.rawName && !event.reviewReason
        && groupedEvents.some((use) => use.start === hit.start && use.end === hit.end
          && use.playerId === event.playerId && use.teamId === event.teamId);
    })
    && !interpreted?.units.some((unit) => unit.complete && unit.evidence.some((span, index) => admittedGrouped.some((use) =>
      use.start === hit.start && use.end === hit.end && use.start === span.start && use.end === span.end
      && unit.situation === use.role && unit.players[index]?.playerId === use.playerId))));
  const remaining = [...review, ...unsettled];
  const queueReview = (team && established?.id === team.id && dated && interpreted?.units.length && remaining.length
    ? reviewsOutsideResolvedLineupNames(remaining, interpreted.units, text, team.id, dated.get(team.id) ?? [], defenseRoster ? prospective : undefined) : remaining)
    .filter(hit => hit !== dfoHeading?.hit);
  const remainingReview = reportedRows?.size && interpreted ? queueReview.filter(hit => {
    const rowStart = text.lastIndexOf("\n", hit.start - 1) + 1;
    const proven = reportedRows.get(rowStart);
    return !proven || !interpreted.units.some(unit => unit.complete && unit.situation === proven.role
      && unit.evidence.some((span, i) => span.start === hit.start && span.end === hit.end && span.text === hit.rawName
        && hit.candidatePlayerIds.includes(unit.players[i]!.playerId)));
  }) : queueReview;
  return { team, rosterEntries, matched, goalieIdentity, structuredContent,
    inferenceMetadata: { ...(intakeRosterEvidence ? { intakeRosterEvidence } : {}),
      ...(resolvedFragments.length ? { resolvedNameReviewFragments: resolvedFragments } : {}),
      ...(dfoHeading ? { resolvedDfoHeadingOccurrence: dfoHeading.witness } : {}),
      ...(remainingReview.length ? { name_inference_review: remainingReview, name_inference_published_at: publishedAt } : {}) } };
}

function verifiedFirstOffReportDate(source: Parameters<typeof verifiedFxSnapshotUrl>[0], text: string,
  observedAt: string | null | undefined, reportDate: string) {
  if (!/\bfirst (?:goalie|goaltender) off\b/u.test(text) || !text.includes(" and will start in ")) return null;
  const posted = source.tweetPostedAt;
  return posted && observedAt && Date.parse(observedAt) >= Date.parse(posted)
    && easternReportDate(posted) === reportDate && easternReportDate(observedAt) === reportDate
    && verifiedFxSnapshotUrl(source) ? reportDate : null;
}

export function buildLinesCccSourceFromIftttEvent(args: TweetRosterContext & {
  event: LinesCccIftttEventInput;
  snapshotDate: string;
  teams: TeamDirectoryEntry[];
  rosterByTeam: Map<number, RosterNameEntry[]>;
  gameIdByTeamId?: Map<number, number>;
}): ParsedLinesCccSource {
  const text = args.event.text?.trim() ?? "";
  const classification = classifyGameDayTweet(text);
  const tweetId =
    args.event.tweet_id ?? extractTweetIdFromUrl(args.event.link_to_tweet);
  const tweetUrl = normalizeTweetStatusUrl(args.event.link_to_tweet, tweetId);
  const sourceHandles = [args.event.username, args.event.source_account];
  const labelMatchedTeams = text ? findLabelMatchedTeams(text, args.teams) : [];
  const nonNhlHandleMatch = detectNonNhlHandle({
    sourceHandles,
  });
  const textLeague = detectNonNhlLeague(text, args.teams);
  const primarySource = {
    tweetId, tweetUrl, sourceUrl: tweetUrl, sourceHandle: args.event.username ?? args.event.source_account,
    primaryTextSource: "ifttt_text" as const, rawText: text || null, rawPayload: args.event.raw_payload,
    tweetPostedAt: normalizeTweetPostedAt(args.event.tweet_created_at), metadata: { providerPostUrl: args.event.link_to_tweet },
  };
  const bulletinTeam = textLeague === "AHL" ? nhlMedicalBulletinTeam(text, args.teams, args, primarySource) : null;
  const detectedNonNhlLeague = (bulletinTeam ? null : textLeague) ?? nonNhlHandleMatch?.league ?? null;
  const provenance = buildTweetSourceProvenance(args.event);
  const { team, rosterEntries, matched, goalieIdentity, structuredContent, inferenceMetadata } = interpretSourceRoster({
    ...args, text, classification, sourceHandles, nonNhl: Boolean(detectedNonNhlLeague),
    bulletinTeam, originalAuthor: provenance.originalAuthor, publishedAt: args.event.tweet_created_at,
    verifiedProspectiveForwardOriginal: args.prospectiveAliases?.some(alias => alias.position_group === "F")
      && provenance.timestampIsOriginal && Boolean(verifiedFxSnapshotUrl(primarySource)),
    nativePostId: provenance.verifiedDfoBulletinId,
    verifiedFirstOffDate: verifiedFirstOffReportDate(primarySource, text, args.event.received_at, args.snapshotDate),
    verifiedGoalieRepost: /^RT @.*will get the start in (?:goal|net) for /iu.test(text) && Boolean(verifiedFxSnapshotUrl(primarySource)),
    nativeDfoHeading: verifiedDfoHeadingSource(primarySource, provenance, args.event.source_account ?? args.event.username, text),
  });
  const nhlFilterStatus: LinesCccNhlFilterStatus = !text
    ? "rejected_insufficient_text"
    : detectedNonNhlLeague
      ? "rejected_non_nhl"
      : team
        ? "accepted"
        : "rejected_ambiguous";
  const nhlFilterReason =
    nhlFilterStatus === "accepted"
      ? null
      : nhlFilterStatus === "rejected_non_nhl"
        ? detectedNonNhlLeague === nonNhlHandleMatch?.league &&
          !detectNonNhlLeague(text, args.teams)
          ? "minor_league_source_handle"
          : "explicit_non_nhl_league_marker"
        : nhlFilterStatus === "rejected_insufficient_text"
          ? "missing_text"
          : labelMatchedTeams.length > 1
            ? "ambiguous_multiple_team_labels"
            : "no_single_nhl_team_match";
  const textSignals = buildTextSignals(text);

  const source: ParsedLinesCccSource = {
    ...primarySource,
    snapshotDate: args.snapshotDate,
    observedAt: args.event.received_at,
    tweetPostedAt: primarySource.tweetPostedAt ??
      tweetPublicationFromUrl(args.event.link_to_tweet),
    tweetPostedLabel: args.event.created_at_label,
    gameId: team ? (args.gameIdByTeamId?.get(team.id) ?? null) : null,
    team,
    sourceLabel: classification,
    authorName: args.event.username,
    classification,
    detectedLeague: detectedNonNhlLeague ?? (team ? "NHL" : null),
    nhlFilterStatus,
    nhlFilterReason,
    enrichedText: text || null,
    keywordHits: textSignals.keywordHits,
    matchedPlayerIds: matched.matchedPlayerIds,
    matchedNames: matched.matchedNames,
    unmatchedNames: matched.unmatchedNames,
    forwards: structuredContent.forwards,
    defensePairs: structuredContent.defensePairs,
    goalies:
      (structuredContent.goalies ?? []).length > 0
        ? (structuredContent.goalies ?? [])
        : goalieIdentity && playerPositionRole(goalieIdentity) === "goalie" && !tweetPipelineFlags().interpretation
          ? [goalieIdentity.fullName]
          : [],
    scratches: structuredContent.scratches,
    injuries: structuredContent.injuries,
    metadata: {
      ...primarySource.metadata,
      iftttEventId: args.event.id,
      iftttSource: args.event.source,
      iftttSourceAccount: args.event.source_account,
      publicationTimeBasis: normalizeTweetPostedAt(args.event.tweet_created_at)
        ? "provider_timestamp" : "tweet_id_or_unknown",
      sourceProvenance: provenance,
      ...inferenceMetadata,
      teamLabelMatches: labelMatchedTeams.map(
        (matchedTeam) => matchedTeam.abbreviation,
      ),
      nonNhlSourceHandle: nonNhlHandleMatch?.matchedHandle ?? null,
      initialStructureSignals: textSignals.structureSignals,
      ...structuredContent.metadata,
    },
  };

  reviewDatedLineupReturn(source, args.teams, rosterEntries, args.gameIdByTeamId);
  bindClubStarterBulletin(source, args);

  return {
    ...source,
    metadata: {
      ...source.metadata,
      ...buildPrimaryTextMetadata(source),
    },
  };
}

/** An authenticated club's single-starter bulletin can name its opponent in a compound matchup tag. */
function bindClubStarterBulletin(source: ParsedLinesCccSource, args: TweetRosterContext & {
  teams: TeamDirectoryEntry[]; gameIdByTeamId?: Map<number, number>;
}) {
  const team = source.team;
  const reading = source.metadata?.interpretation as TweetInterpretation | undefined;
  if (!team || !source.gameId || source.nhlFilterStatus !== "accepted" || reading?.context !== "game"
    || reading.lineContext?.phase !== "pregame" || reading.events?.length !== 1) return;
  const event = reading.events[0]!;
  if (event.kind !== "goalie" || event.goalieRole !== "starter" || event.teamId !== team.id || event.state !== "confirmed"
    || event.modality !== "affirmative" || event.reviewReason || event.observation || event.effectiveDate || event.resolutionBasis !== "full_name") return;
  const text = getPrimaryTextForSource(source);
  const heading = /^(?:RT @([A-Za-z0-9_]{1,15}):\s*)?Lineup update for #([A-Z]{2,3})vs([A-Z]{2,3}):[ \t]+([^.!?\n]+\.)(?:\s+(?:https?:\/\/t\.co\/|pic\.twitter\.com\/)\w+)?\s*$/iu.exec(text);
  if (!heading || heading[2]!.toUpperCase() !== team.abbreviation || heading[4] !== event.evidence.text
    || text.slice(event.evidence.start, event.evidence.end) !== heading[4]
    || ![event.playerName + " gets the start in net.", event.playerName + " gets the start between the pipes.",
      event.playerName + " gets the nod in net."].includes(heading[4])) return;
  const posted = normalizeTweetPostedAt(args.inferencePublishedAt);
  if (!posted || source.tweetPostedAt !== posted || easternReportDate(posted) !== source.snapshotDate
    || reading.identityContext?.basis !== "publication_roster" || reading.identityContext.sourcePublishedAt !== posted
    || !source.observedAt || !(Date.parse(source.observedAt) >= Date.parse(posted))) return;
  const roster = args.inferenceRosterByTeam?.get(team.id);
  const players = roster?.filter(player => player.fullName === event.playerName && player.position === "G");
  if (players?.length !== 1 || players[0]!.playerId !== event.playerId) return;
  const attribution = tweetClaimAttribution(source);
  const quote = source.primaryTextSource === "quoted_oembed";
  const clocks = quote ? verifiedFxRelayQuoteClocks(source, text) : null;
  if (quote && (!clocks || clocks.originalPublishedAt !== posted || clocks.originalIdentity !== attribution.originalTweetId)) return;
  const original = quote ? source.quotedTweetUrl : verifiedFxSnapshotUrl(source);
  if (!original || attribution.status !== "resolved" || original.toLowerCase() !== attribution.originalUrl?.toLowerCase()) return;
  const handle = new URL(original).pathname.split("/")[1]!.toLowerCase();
  if (!datedClubByline(handle, team.name, team.abbreviation, posted) || heading[1] && heading[1].toLowerCase() !== handle) return;
  const sides = boundGameTeamIds(team, args.gameIdByTeamId);
  const opponent = args.teams.find(other => other.id !== team.id && sides?.includes(other.id));
  if (!opponent || args.gameIdByTeamId?.get(team.id) !== source.gameId || opponent.abbreviation !== heading[3]!.toUpperCase()) return;
  const version = compareInterpretationVersions(reading.version, "2026-11-27.3") >= 0 ? reading.version : "2026-11-27.3";
  source.metadata = { ...source.metadata, interpretation: { ...reading, version,
    events: [{ ...event, goalieClubMatchup: true, effectiveDate: source.snapshotDate, times: { ...event.times, reference: source.snapshotDate } }] } };
}

/** Retain only the exact goalie relation attested by the selected native source. */
function retainNamedGoalieBackupPair(source: ParsedLinesCccSource, args: TweetRosterContext & {
  teams: TeamDirectoryEntry[]; gameIdByTeamId?: Map<number, number>;
}) {
  if (source.nhlFilterStatus === "rejected_non_nhl" || source.nhlFilterStatus === "rejected_insufficient_text") return;
  const text = getPrimaryTextForSource(source);
  const pair = reportedNamedGoalieBackupPair(text);
  const reading = source.metadata?.interpretation as TweetInterpretation | undefined;
  const roster = args.inferenceRosterByTeam;
  const posted = normalizeTweetPostedAt(args.inferencePublishedAt);
  if (!pair || !reading || reading.context === "practice" || reading.lineContext?.phase === "in_game" || !roster || !posted
    || reading.identityContext?.basis !== "publication_roster" || reading.identityContext.sourcePublishedAt !== posted
    || posted !== source.tweetPostedAt || easternReportDate(posted) !== source.snapshotDate
    || !source.observedAt || !(Date.parse(source.observedAt) >= Date.parse(posted)) || easternReportDate(source.observedAt) !== source.snapshotDate) return;
  const attribution = tweetClaimAttribution(source);
  const quoted = source.primaryTextSource === "quoted_oembed";
  const native = quoted ? verifiedFxRelayQuoteClocks(source, text) : null;
  const original = quoted && native?.originalPublishedAt === posted && native.originalIdentity === attribution.originalTweetId
    ? source.quotedTweetUrl : verifiedFxSnapshotUrl(source);
  if (!original || attribution.status !== "resolved" || original.toLowerCase() !== attribution.originalUrl?.toLowerCase()) return;

  const goalieMembers = [...roster.values()].flat().filter(player => player.position === "G");
  const exact = (name: string) => goalieMembers.filter(player => player.fullName === name || player.lastName === name);
  const starters = exact(pair.starter), backups = exact(pair.backup);
  const [starter] = starters, [backup] = backups;
  if (starters.length !== 1 || backups.length !== 1 || !starter?.teamId || !backup || starter.teamId !== backup.teamId
    || starter.playerId === backup.playerId) return;
  const team = args.teams.find(team => team.id === starter.teamId);
  const gameId = team && args.gameIdByTeamId?.get(team.id);
  if (!team || !gameId || boundGameTeamIds(team, args.gameIdByTeamId)?.length !== 2 || (source.team && source.team.id !== team.id)) return;
  const tags = [...text.matchAll(/#[\p{L}\d_]+/gu)].map(match => match[0]);
  const tagged = args.teams.filter(club => [club.abbreviation, club.shortName, club.shortName?.split(" ").at(-1), ...club.hashtags]
    .some(label => label && tags.some(tag => normalizeIdentityName(tag.slice(1)) === normalizeIdentityName(label.replace(/^#/u, "")))));
  const datedBeat = BEAT_REPORTER_REVIEWS.some(reporter => reporter.handle === attribution.original?.handle && reporter.verdict === "beat"
    && reporter.teamAbbrevs.length === 1 && reporter.teamAbbrevs[0] === team.abbreviation && Date.parse(reporter.reviewedAt) <= Date.parse(posted));
  // The named pair cannot reroute a known opponent. An unresolved subject needs both its written tag and dated byline scope.
  if (tagged.some(club => club.id !== team.id) || (!source.team && (tagged.length !== 1 || !datedBeat))) return;
  const reviews = source.metadata?.name_inference_review as TweetRosterNameMatch[] | undefined;
  if (reviews?.some(hit => hit.start < pair.evidence.end && pair.evidence.start < hit.end)
    || reading.events?.some(event => event.kind === "goalie"
      && !(event.playerId === backup.playerId && event.goalieRole === "backup" && event.state === "confirmed" && !event.reviewReason
        && event.evidence.start >= pair.evidence.start && event.evidence.end <= pair.evidence.end))) return;

  const reportDate = source.snapshotDate;
  const goalies = [starter, backup].map((player, index): TweetPlayerEvent => ({
    playerId: player.playerId, playerName: player.fullName, teamId: team.id, kind: "goalie", state: "confirmed",
    goalieRole: index === 0 ? "starter" : "backup", goalieNamedBackupPair: true, modality: "affirmative", effectiveDate: reportDate,
    resolutionBasis: player.fullName === (index === 0 ? pair.starter : pair.backup) ? "full_name" : "surname",
    evidence: pair.evidence, times: { observation: posted, reference: reportDate, applicability: "unresolved" },
    availability: "unknown", timeline: null, timelines: [],
  }));
  const updatedReading = { ...reading, context: "game" as const, events: [...(reading.events ?? []).filter(event => event.kind !== "goalie"), ...goalies] };
  const row = buildRowGoalies({ interpretation: updatedReading, events: goalies, rosterEntries: [starter, backup] });
  const retained = source.metadata?.intakeRosterEvidence as TweetNewsRosterEvidence | undefined;
  if (!retained || retained.text !== text || retained.publishedAt !== posted) return;
  const present = new Set(retained.players.map(player => player.id));
  source.team = team;
  source.gameId = gameId;
  source.detectedLeague = "NHL";
  source.nhlFilterStatus = "accepted";
  source.nhlFilterReason = null;
  source.goalies = row.goalies;
  if (pair.standalone) source.classification = source.sourceLabel = "goalie_start";
  source.matchedPlayerIds = [...new Set([...(source.matchedPlayerIds ?? []), starter.playerId, backup.playerId])];
  source.matchedNames = dedupeOrderedNames([...(source.matchedNames ?? []), starter.fullName, backup.fullName]);
  source.metadata = { ...source.metadata, interpretation: updatedReading, goalieStates: row.states,
    intakeRosterEvidence: { ...retained, players: [...retained.players, ...[starter, backup].filter(player => !present.has(player.playerId))
      .map(player => ({ id: player.playerId, fullName: player.fullName, lastName: player.lastName, team_id: team.id, position: "G" }))] } };
}

export function refreshLinesCccSourceFromPrimaryText(args: TweetRosterContext & {
  source: ParsedLinesCccSource;
  teams: TeamDirectoryEntry[];
  rosterByTeam: Map<number, RosterNameEntry[]>;
  gameIdByTeamId?: Map<number, number>;
}): ParsedLinesCccSource {
  const text = getPrimaryTextForSource(args.source).trim();
  const metadata = { ...args.source.metadata };
  delete metadata.resolvedDfoHeadingOccurrence;
  if (!text) return args.source.metadata?.resolvedDfoHeadingOccurrence ? { ...args.source, metadata } : args.source;
  const classification = classifyGameDayTweet(text);

  const sourceHandles = [
    args.source.sourceHandle,
    args.source.authorName,
    args.source.quotedAuthorHandle,
    args.source.quotedAuthorName,
  ];
  const labelMatchedTeams = findLabelMatchedTeams(text, args.teams);
  const nonNhlHandleMatch = detectNonNhlHandle({
    sourceHandles,
  });
  // An explicit league label on the relaying wrapper ("AHL Wolf Pack lines") still governs when the primary text is
  // the quoted original, which may carry only an NHL affiliate's tag (#NYR).
  const primaryLeague = detectNonNhlLeague(text, args.teams);
  const bulletinTeam = primaryLeague === "AHL" ? nhlMedicalBulletinTeam(text, args.teams, args, args.source) : null;
  const textLeague = [text, args.source.enrichedText, args.source.rawText]
    .map(value => !value ? null : value.trim() === text ? (bulletinTeam ? null : primaryLeague) : detectNonNhlLeague(value, args.teams))
    .find((league) => league != null) ?? null;
  const detectedNonNhlLeague = textLeague ?? nonNhlHandleMatch?.league ?? null;
  const provenance = args.source.metadata?.sourceProvenance as TweetSourceProvenance | undefined;
  const originalAuthor = args.source.primaryTextSource === "quoted_oembed"
    ? args.source.quotedAuthorHandle ?? provenance?.quotedAuthor : provenance?.originalAuthor;
  const paragraphStarts = nativeWrapperParagraphStarts(args.source, text);
  const verifiedProspectiveForwardOriginal = args.prospectiveAliases?.some(alias => alias.position_group === "F")
    && provenance?.timestampIsOriginal && (Boolean(verifiedFxSnapshotUrl(args.source))
      || (args.source.primaryTextSource === "wrapper_oembed" && (Boolean(paragraphStarts)
        || Boolean(verifiedFxSnapshotUrl({ ...args.source, primaryTextSource: "ifttt_text" })))));
  const { team, rosterEntries, matched, goalieIdentity, structuredContent, inferenceMetadata } = interpretSourceRoster({
    ...args, text, classification, sourceHandles, nonNhl: Boolean(detectedNonNhlLeague),
    paragraphStarts, verifiedProspectiveForwardOriginal,
    bulletinTeam, originalAuthor, snapshotDate: args.source.snapshotDate, publishedAt: args.source.tweetPostedAt, selectedQuote: args.source.primaryTextSource === "quoted_oembed",
    verifiedFirstOffDate: verifiedFirstOffReportDate(args.source, text, args.source.observedAt, args.source.snapshotDate),
    verifiedGoalieRepost: /^RT @.*will get the start in (?:goal|net) for /iu.test(text) && Boolean(verifiedFxSnapshotUrl(args.source)),
    nativePostId: text === args.source.rawText && args.source.primaryTextSource !== "quoted_oembed" ? provenance?.verifiedDfoBulletinId : null,
    nativeDfoHeading: verifiedDfoHeadingSource(args.source, provenance, metadata.iftttSourceAccount ?? args.source.sourceHandle, text),
  });
  delete metadata.resolvedNameReviewFragments;
  delete metadata.name_inference_review;
  delete metadata.name_inference_published_at;
  delete metadata.intakeRosterEvidence;
  const nhlFilterStatus: LinesCccNhlFilterStatus = detectedNonNhlLeague
    ? "rejected_non_nhl"
    : team
      ? "accepted"
      : "rejected_ambiguous";
  const nhlFilterReason =
    nhlFilterStatus === "accepted"
      ? null
      : nhlFilterStatus === "rejected_non_nhl"
        ? detectedNonNhlLeague === nonNhlHandleMatch?.league &&
          !textLeague
          ? "minor_league_source_handle"
          : "explicit_non_nhl_league_marker"
        : labelMatchedTeams.length > 1
          ? "ambiguous_multiple_team_labels"
          : "no_single_nhl_team_match";
  const textSignals = buildTextSignals(text);
  const refreshedSource: ParsedLinesCccSource = {
    ...args.source,
    gameId: team ? (args.gameIdByTeamId?.get(team.id) ?? null) : null,
    team,
    sourceLabel: classification,
    classification,
    detectedLeague: detectedNonNhlLeague ?? (team ? "NHL" : null),
    nhlFilterStatus,
    nhlFilterReason,
    keywordHits: textSignals.keywordHits,
    matchedPlayerIds: matched.matchedPlayerIds,
    matchedNames: matched.matchedNames,
    unmatchedNames: matched.unmatchedNames,
    forwards: structuredContent.forwards,
    defensePairs: structuredContent.defensePairs,
    goalies:
      (structuredContent.goalies ?? []).length > 0
        ? (structuredContent.goalies ?? [])
        : goalieIdentity && playerPositionRole(goalieIdentity) === "goalie" && !tweetPipelineFlags().interpretation
          ? [goalieIdentity.fullName]
          : [],
    scratches: structuredContent.scratches,
    injuries: structuredContent.injuries,
    metadata: {
      ...metadata,
      ...inferenceMetadata,
      teamLabelMatches: labelMatchedTeams.map(
        (matchedTeam) => matchedTeam.abbreviation,
      ),
      nonNhlSourceHandle: nonNhlHandleMatch?.matchedHandle ?? null,
      refreshedFromPrimaryText: true,
      refreshedStructureSignals: textSignals.structureSignals,
      ...structuredContent.metadata,
    },
  };

  reviewDatedLineupReturn(refreshedSource, args.teams, rosterEntries, args.gameIdByTeamId);
  bindClubStarterBulletin(refreshedSource, args);
  retainNamedGoalieBackupPair(refreshedSource, args);

  return {
    ...refreshedSource,
    metadata: {
      ...refreshedSource.metadata,
      ...buildPrimaryTextMetadata(refreshedSource),
    },
  };
}

/** One retained receipt may assert starters for both teams. Validate each
 * named claim independently while preserving the complete raw evidence. */
export function expandLinesCccGoalieClaims(args: {
  source: ParsedLinesCccSource;
  teams: TeamDirectoryEntry[];
  gameIdByTeamId?: Map<number, number>;
}): ParsedLinesCccSource[] {
  const source = args.source;
  const interpretation = source.metadata?.interpretation as TweetInterpretation | undefined;
  if (!interpretation || source.nhlFilterStatus === "rejected_non_nhl" || source.nhlFilterStatus === "rejected_insufficient_text"
    || interpretation.units.some((unit) => unit.situation === "es_forward" || unit.situation === "es_defense")) return [source];
  const claims = (interpretation.events ?? []).filter((event) => event.kind === "goalie" && event.teamId != null);
  if (claims.some(event => event.goalieNamedBackupPair)) return [source];
  const teamIds = [...new Set(claims.map((event) => event.teamId!))];
  if (!teamIds.length || teamIds.some((id) => !args.teams.some((team) => team.id === id))) return [source];
  if (claims.some((event) => {
    const labels = findLabelMatchedTeams(event.evidence.text, args.teams);
    return labels.length === 1 && labels[0]!.id !== event.teamId;
  })) return [source];
  return teamIds.map((teamId) => {
    const team = args.teams.find((entry) => entry.id === teamId)!;
    const events = (interpretation.events ?? []).filter((event) => event.teamId === teamId);
    const teamGoalies = events.filter((event) => event.kind === "goalie");
    // A two-team post produces one set of starter states per child. The original team's slots cannot stand in for its opponent's.
    const { goalies, states } = buildRowGoalies({ interpretation: { units: [], unresolved: [] }, events: teamGoalies,
      rosterEntries: teamGoalies.map(event => ({ playerId: event.playerId, fullName: event.playerName, position: "G" })) });
    return { ...source, team, gameId: interpretation.context === "game" ? args.gameIdByTeamId?.get(teamId) ?? null : null,
      classification: "goalie_start", sourceLabel: "goalie_start", detectedLeague: "NHL", nhlFilterStatus: "accepted", nhlFilterReason: null,
      goalies, forwards: [], defensePairs: [],
      matchedPlayerIds: [...new Set(events.map((event) => event.playerId))], matchedNames: dedupeOrderedNames(events.map((event) => event.playerName)),
      metadata: { ...source.metadata, goalieStates: teamIds.length === 1 && source.team?.id === teamId ? source.metadata?.goalieStates ?? states : states,
        claimTeamIds: teamIds, interpretation: { ...interpretation, events } },
    };
  });
}

function mapNamesToPlayerIdsOrdered(
  names: string[] | null,
  rosterEntries: RosterNameEntry[],
  role?: PlayerSlotRole,
): Array<number | null> | null {
  if (!names) return null;

  return names.map((name) => resolveTweetNameToRosterEntry(name, rosterEntries, role)?.playerId ?? null);
}

function toStoredForwardOrder(players: string[] | null): string[] | null {
  return players && players.length === 3
    ? [players[2]!, players[1]!, players[0]!]
    : players;
}

function toStoredDefenseOrder(players: string[] | null): string[] | null {
  return players && players.length === 2 ? [players[1]!, players[0]!] : players;
}

function normalizeTweetPostedAt(
  value: string | null | undefined,
): string | null {
  if (!value) return null;

  const hasExplicitTimezone =
    /(?:z|gmt|utc)$/i.test(value.trim()) || /[+-]\d{2}:?\d{2}\b/.test(value);
  if (!hasExplicitTimezone) return null;

  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  // Roster intervals and Postgres publication stamps can differ inside one millisecond.
  const extra = value.match(/\.(\d{4,6})(?=z|[+-])/i)?.[1]?.slice(3).padEnd(3, "0");
  const iso = new Date(parsed).toISOString();
  return extra && Number(extra) ? iso.replace(/Z$/, `${extra}Z`) : iso;
}

function parseAuthorHandleFromUrl(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const handle = url.pathname.split("/").filter(Boolean)[0] ?? null;
    return handle || null;
  } catch {
    return null;
  }
}

export async function fetchLinesCccTweetOEmbedData(
  tweetUrl: string,
): Promise<LinesCccTweetOEmbedData | null> {
  const result = await fetchLinesCccTweetOEmbedAttempt(tweetUrl);
  return result.ok ? result.data : null;
}

export async function fetchLinesCccTweetApiData(
  tweetId: string,
): Promise<LinesCccTweetOEmbedData | null> {
  const bearerToken =
    process.env.X_API_BEARER_TOKEN ?? process.env.X_BEARER_TOKEN ?? null;
  if (!bearerToken) return null;

  const endpoint = new URL(`https://api.x.com/2/tweets/${tweetId}`);
  endpoint.searchParams.set(
    "expansions",
    "author_id,referenced_tweets.id,referenced_tweets.id.author_id",
  );
  endpoint.searchParams.set(
    "tweet.fields",
    "author_id,created_at,referenced_tweets,text",
  );
  endpoint.searchParams.set("user.fields", "name,username");

  const response = await fetch(endpoint, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${bearerToken}`,
      "User-Agent": "fhfhockey/1.0 (+https://fhfhockey.com)",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return null;

  const payload = (await response.json()) as {
    data?: {
      id?: string;
      text?: string;
      author_id?: string;
      created_at?: string;
    };
    includes?: {
      users?: Array<{ id?: string; name?: string; username?: string }>;
    };
  };
  const post = payload.data;
  if (!post?.text) return null;
  const author = payload.includes?.users?.find(
    (user) => user.id && user.id === post.author_id,
  );

  return {
    text: post.text.trim() || null,
    postedAt: normalizeTweetPostedAt(post.created_at),
    postedLabel: null,
    sourceTweetUrl: author?.username
      ? `https://x.com/${author.username}/status/${tweetId}`
      : `https://twitter.com/i/web/status/${tweetId}`,
    authorName: author?.name?.trim() || null,
    authorHandle: author?.username?.trim() || null,
  };
}

export async function fetchLinesCccTweetOEmbedAttempt(
  tweetUrl: string,
): Promise<LinesCccTweetOEmbedAttemptResult> {
  const endpoint = `https://publish.twitter.com/oembed?omit_script=true&dnt=true&url=${encodeURIComponent(tweetUrl)}`;
  const response = await fetch(endpoint, {
    headers: {
      Accept: "application/json",
      "User-Agent": "fhfhockey/1.0 (+https://fhfhockey.com)",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    return {
      ok: false,
      httpStatus: response.status,
      retryable: response.status === 429,
      error: `oembed_http_${response.status}`,
    };
  }

  const payload = (await response.json()) as {
    html?: string;
    author_name?: string;
    author_url?: string;
  };
  if (!payload.html) {
    return {
      ok: false,
      httpStatus: response.status,
      retryable: false,
      error: "oembed_missing_html",
    };
  }

  const parsed = parseTweetOEmbedHtml(payload.html);
  if (!parsed.sourceTweetUrl || !tweetPublicationFromUrl(parsed.sourceTweetUrl) ||
      extractTweetIdFromUrl(parsed.sourceTweetUrl) !== extractTweetIdFromUrl(tweetUrl)) {
    return { ok: false, httpStatus: response.status, retryable: false, error: "oembed_tweet_identity_mismatch" };
  }
  return {
    ok: true,
    httpStatus: response.status,
    data: {
      text: parsed.text,
      // A date label has no time or timezone; it cannot establish publication.
      postedAt: tweetPublicationFromUrl(parsed.sourceTweetUrl),
      postedLabel: parsed.postedLabel,
      sourceTweetUrl: parsed.sourceTweetUrl,
      authorName: payload.author_name?.trim() || null,
      authorHandle: parseAuthorHandleFromUrl(payload.author_url),
    },
  };
}

export function applyLinesCccWrapperOEmbed(args: {
  source: ParsedLinesCccSource;
  oembedData: LinesCccTweetOEmbedData;
}): ParsedLinesCccSource {
  const nextSource: ParsedLinesCccSource = {
    ...args.source,
    enrichedText:
      args.oembedData.text ??
      args.source.enrichedText ??
      args.source.rawText ??
      null,
    tweetPostedAt:
      normalizeTweetPostedAt(args.source.tweetPostedAt) ??
      tweetPublicationFromUrl(args.oembedData.sourceTweetUrl) ?? null,
    tweetPostedLabel:
      args.oembedData.postedLabel ?? args.source.tweetPostedLabel ?? null,
    sourceUrl:
      args.oembedData.sourceTweetUrl ??
      args.source.sourceUrl ??
      args.source.tweetUrl ??
      null,
    authorName: args.oembedData.authorName ?? args.source.authorName ?? null,
    sourceHandle:
      args.oembedData.authorHandle ?? args.source.sourceHandle ?? null,
    primaryTextSource:
      args.oembedData.text && args.oembedData.text.trim()
        ? "wrapper_oembed"
        : (args.source.primaryTextSource ?? null),
  };

  return {
    ...nextSource,
    metadata: {
      ...nextSource.metadata,
      publicationTimeBasis: normalizeTweetPostedAt(args.source.tweetPostedAt)
        ? args.source.metadata?.publicationTimeBasis ?? "provider_timestamp" : "tweet_id_or_unknown",
      ...buildPrimaryTextMetadata(nextSource),
    },
  };
}

export async function resolveLinesCccQuotedTweet(args: {
  wrapperText: string;
}): Promise<LinesCccResolvedQuotedTweet | null> {
  const reference = await resolveTweetReferenceFromText(args.wrapperText);
  if (!reference) return null;

  const apiTweet = await fetchLinesCccTweetApiData(reference.tweetId);
  const quotedTweet =
    apiTweet ?? (await fetchLinesCccTweetOEmbedData(reference.normalizedUrl));

  return {
    quotedTweetId: reference.tweetId,
    quotedTweetUrl: reference.normalizedUrl,
    quotedText: quotedTweet?.text ?? null,
    quotedPostedAt: quotedTweet?.postedAt ?? null,
    quotedPostedLabel: quotedTweet?.postedLabel ?? null,
    quotedSourceTweetUrl: quotedTweet?.sourceTweetUrl ?? reference.resolvedUrl,
    quotedAuthorName: quotedTweet?.authorName ?? null,
    quotedAuthorHandle:
      quotedTweet?.authorHandle ?? reference.authorHandle ?? null,
    resolvedUrl: reference.resolvedUrl,
    shortUrl: reference.shortUrl,
    retrievalStatus: apiTweet
      ? "x_api_success"
      : quotedTweet
        ? "oembed_success"
        : "resolved_url_only",
  };
}

function shouldPreferQuotedTweetText(args: {
  source: ParsedLinesCccSource;
  quotedTweet: LinesCccResolvedQuotedTweet;
}): boolean {
  const wrapperText = args.source.enrichedText ?? args.source.rawText ?? "";
  const quotedText = args.quotedTweet.quotedText ?? "";

  if (!quotedText.trim()) return false;

  const wrapperHasOnlyHeadlineAndLink =
    /\b(lines?|starting goalie|goalie)\b/i.test(wrapperText) &&
    /https?:\/\/t\.co\//i.test(wrapperText) &&
    countStructuredPlayerMentions(wrapperText) === 0;

  if (wrapperHasOnlyHeadlineAndLink) return true;

  const wrapperKeywordCount = findGameDayTweetKeywordHits(wrapperText).length;
  const quotedKeywordCount = findGameDayTweetKeywordHits(quotedText).length;
  const wrapperStructureCount = countStructuredPlayerMentions(wrapperText);
  const quotedStructureCount = countStructuredPlayerMentions(quotedText);

  return (
    quotedStructureCount > wrapperStructureCount ||
    quotedKeywordCount > wrapperKeywordCount
  );
}

export function applyQuotedTweetPreference(args: {
  source: ParsedLinesCccSource;
  quotedTweet: LinesCccResolvedQuotedTweet | null;
}): ParsedLinesCccSource {
  const quotedTweet = args.quotedTweet;
  if (!quotedTweet) {
    return args.source;
  }

  const nextSource: ParsedLinesCccSource = {
    ...args.source,
    quotedTweetId: quotedTweet.quotedTweetId,
    quotedTweetUrl: quotedTweet.quotedTweetUrl,
    quotedAuthorHandle: quotedTweet.quotedAuthorHandle,
    quotedAuthorName: quotedTweet.quotedAuthorName,
    quotedRawText: quotedTweet.quotedText,
    quotedEnrichedText: quotedTweet.quotedText,
    metadata: {
      ...args.source.metadata,
      quotedPostedAt: quotedTweet.quotedPostedAt,
      quotedPostedLabel: quotedTweet.quotedPostedLabel,
      quotedSourceTweetUrl: quotedTweet.quotedSourceTweetUrl,
      quotedResolvedUrl: quotedTweet.resolvedUrl,
      quotedShortUrl: quotedTweet.shortUrl,
      quotedRetrievalStatus: quotedTweet.retrievalStatus,
    },
  };

  const verifiedSummary = isVerifiedRelayQuoteSummary(args.source, quotedTweet);
  if (!verifiedSummary && !shouldPreferQuotedTweetText({ source: args.source, quotedTweet })) {
    return {
      ...nextSource,
      metadata: {
        ...nextSource.metadata,
        ...buildPrimaryTextMetadata(nextSource),
      },
    };
  }

  const preferredSource: ParsedLinesCccSource = {
    ...nextSource,
    tweetPostedAt: verifiedSummary || quotedTweet.retrievalStatus === "x_api_success"
      ? normalizeTweetPostedAt(quotedTweet.quotedPostedAt)
      : tweetPublicationFromUrl(quotedTweet.quotedTweetUrl),
    tweetPostedLabel: quotedTweet.quotedPostedLabel,
    primaryTextSource: "quoted_oembed",
    sourceLabel: nextSource.sourceLabel ?? "quoted_oembed",
    metadata: {
      ...nextSource.metadata,
      wrapperPostedAt: args.source.tweetPostedAt ?? null,
      wrapperPostedLabel: args.source.tweetPostedLabel ?? null,
      publicationTimeBasis: verifiedSummary || quotedTweet.retrievalStatus === "x_api_success"
        ? "provider_timestamp" : "tweet_id_or_unknown",
      preferredQuotedTweet: true,
    },
  };
  const native = verifiedFxRelayQuoteClocks(preferredSource, getPrimaryTextForSource(preferredSource));
  if (native) {
    preferredSource.tweetPostedAt = native.originalPublishedAt;
    preferredSource.metadata!.publicationTimeBasis = "provider_timestamp";
  }

  return {
    ...preferredSource,
    metadata: {
      ...preferredSource.metadata,
      ...buildPrimaryTextMetadata(preferredSource),
    },
  };
}

export function rejectInsufficientQuoteWrapper(args: {
  source: ParsedLinesCccSource;
  quotedTweet: LinesCccResolvedQuotedTweet | null;
}): ParsedLinesCccSource {
  if (args.quotedTweet) {
    return args.source;
  }

  if (!isWrapperTextInsufficientWithoutQuote(args.source)) {
    return args.source;
  }

  return {
    ...args.source,
    nhlFilterStatus: "rejected_insufficient_text",
    nhlFilterReason: "unresolved_quoted_tweet",
    metadata: {
      ...args.source.metadata,
      unresolvedQuotedTweet: true,
      ...buildPrimaryTextMetadata({
        ...args.source,
        nhlFilterStatus: "rejected_insufficient_text",
        nhlFilterReason: "unresolved_quoted_tweet",
      }),
    },
  };
}

/** FxTwitter reposts key on the original tweet id; IFTTT keys are left exactly as they were stored. */
function captureTweetId(source: ParsedLinesCccSource): string | null {
  const provenance = source.metadata?.sourceProvenance as TweetSourceProvenance | undefined;
  return provenance?.provider === "fxtwitter" && provenance.originalTweetId ? provenance.originalTweetId : source.tweetId ?? null;
}

function buildLinesCccCaptureKey(source: ParsedLinesCccSource): string {
  return [
    source.snapshotDate,
    source.team?.id ?? "no-team",
    source.gameId ?? "no-game",
    captureTweetId(source) ?? source.tweetUrl ?? "no-wrapper-tweet",
    source.quotedTweetId ?? source.quotedTweetUrl ?? "no-quoted-tweet",
    source.classification ?? "unclassified",
    source.nhlFilterStatus,
  ].join(":");
}

export function toLinesCccRow(args: {
  source: ParsedLinesCccSource;
  rosterEntries?: RosterNameEntry[];
}): LinesCccRow {
  const rosterEntries = args.rosterEntries ?? [];
  const source = args.source;
  const now = new Date().toISOString();
  const observedAt = source.observedAt ?? now;
  const status =
    source.nhlFilterStatus === "accepted" ? "observed" : "rejected";
  const interpretation = source.metadata?.interpretation as TweetInterpretation | undefined;
  const admittedRow = (situation: "es_forward" | "es_defense", index: number) => interpretation?.units
    .find((unit) => unit.situation === situation && unit.complete && unit.number === index + 1)?.players.map((player) => player.name) ?? null;
  const line = (index: number) =>
    toStoredForwardOrder(interpretation ? admittedRow("es_forward", index) : source.forwards?.[index] ?? null);
  const pair = (index: number) =>
    toStoredDefenseOrder(interpretation ? admittedRow("es_defense", index) : source.defensePairs?.[index] ?? null);
  const goalie1 = source.goalies?.[0] ?? null;
  const goalie2 = source.goalies?.[1] ?? null;
  const goalieStates = source.metadata?.goalieStates as RowGoalieState[] | undefined;
  const goalieId = (name: string | null) => {
    if (!name || goalieStates?.some((state) => state.name === name && state.state === "unresolved")) return null;
    return mapNamesToPlayerIdsOrdered([name], rosterEntries, "goalie")?.[0] ?? null;
  };
  const scratches =
    source.scratches && source.scratches.length > 0 ? source.scratches : null;
  const injuries =
    source.injuries && source.injuries.length > 0 ? source.injuries : null;

  return {
    capture_key: buildLinesCccCaptureKey(source),
    snapshot_date: source.snapshotDate,
    observed_at: observedAt,
    tweet_posted_at: normalizeTweetPostedAt(source.tweetPostedAt),
    tweet_posted_label: source.tweetPostedLabel ?? source.tweetPostedAt ?? null,
    game_id: source.gameId ?? null,
    team_id: source.team?.id ?? null,
    team_abbreviation: source.team?.abbreviation ?? null,
    team_name: source.team?.name ?? null,
    source: "lines_ccc",
    source_url: verifiedFxSnapshotUrl(source) ?? source.sourceUrl ?? source.tweetUrl ?? null,
    source_label: source.sourceLabel ?? source.classification ?? null,
    source_handle: source.sourceHandle ?? null,
    author_name: source.authorName ?? null,
    tweet_id: source.tweetId ?? null,
    tweet_url: source.tweetUrl ?? null,
    quoted_tweet_id: source.quotedTweetId ?? null,
    quoted_tweet_url: source.quotedTweetUrl ?? null,
    quoted_author_handle: source.quotedAuthorHandle ?? null,
    quoted_author_name: source.quotedAuthorName ?? null,
    primary_text_source: source.primaryTextSource ?? null,
    classification: source.classification ?? null,
    detected_league: source.detectedLeague ?? null,
    nhl_filter_status: source.nhlFilterStatus,
    nhl_filter_reason: source.nhlFilterReason ?? null,
    status,
    raw_text: source.rawText ?? null,
    enriched_text: source.enrichedText ?? null,
    quoted_raw_text: source.quotedRawText ?? null,
    quoted_enriched_text: source.quotedEnrichedText ?? null,
    keyword_hits:
      source.keywordHits && source.keywordHits.length > 0
        ? source.keywordHits
        : null,
    matched_player_ids:
      source.matchedPlayerIds && source.matchedPlayerIds.length > 0
        ? source.matchedPlayerIds
        : null,
    matched_player_names:
      source.matchedNames && source.matchedNames.length > 0
        ? source.matchedNames
        : null,
    unmatched_names:
      source.unmatchedNames && source.unmatchedNames.length > 0
        ? source.unmatchedNames
        : null,
    line_1_player_ids: mapNamesToPlayerIdsOrdered(line(0), rosterEntries, "es_forward"),
    line_1_player_names: line(0),
    line_2_player_ids: mapNamesToPlayerIdsOrdered(line(1), rosterEntries, "es_forward"),
    line_2_player_names: line(1),
    line_3_player_ids: mapNamesToPlayerIdsOrdered(line(2), rosterEntries, "es_forward"),
    line_3_player_names: line(2),
    line_4_player_ids: mapNamesToPlayerIdsOrdered(line(3), rosterEntries, "es_forward"),
    line_4_player_names: line(3),
    pair_1_player_ids: mapNamesToPlayerIdsOrdered(pair(0), rosterEntries, "es_defense"),
    pair_1_player_names: pair(0),
    pair_2_player_ids: mapNamesToPlayerIdsOrdered(pair(1), rosterEntries, "es_defense"),
    pair_2_player_names: pair(1),
    pair_3_player_ids: mapNamesToPlayerIdsOrdered(pair(2), rosterEntries, "es_defense"),
    pair_3_player_names: pair(2),
    goalie_1_player_id: goalieId(goalie1),
    goalie_1_name: goalie1,
    goalie_2_player_id: goalieId(goalie2),
    goalie_2_name: goalie2,
    scratches_player_ids: mapNamesToPlayerIdsOrdered(scratches, rosterEntries),
    scratches_player_names: scratches,
    injured_player_ids: mapNamesToPlayerIdsOrdered(injuries, rosterEntries),
    injured_player_names: injuries,
    raw_payload: source.rawPayload ?? {},
    metadata: {
      storedSkaterOrder: ["RW", "C", "LW"],
      storedDefenseOrder: ["RD", "LD"],
      primaryText:
        source.quotedEnrichedText ??
        source.quotedRawText ??
        source.enrichedText ??
        source.rawText ??
        null,
      matchedNames: source.matchedNames ?? [],
      unmatchedNames: source.unmatchedNames ?? [],
      ...source.metadata,
      ...(Array.isArray(source.metadata?.goalieStates) && source.metadata.goalieStates.length
        ? { goalieClaimOrigin: { url: tweetClaimAttribution(source).originalUrl } } : {}),
      powerPlayUnitPlayerIds: Array.isArray(source.metadata?.powerPlayUnits)
        ? (source.metadata.powerPlayUnits as string[][]).map((unit) => mapNamesToPlayerIdsOrdered(unit, rosterEntries))
        : [],
    },
    updated_at: now,
  };
}
