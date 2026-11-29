import { withoutLineupOmission } from "./reportedLineupEntry";
import { reportedSkaterWarmupTeam, reportedWarmupMatchup } from "./reportedWarmupMatchup";
import { timestampMicros } from "lib/projections/evidenceTime";
import { reportedPracticeDepth } from "./reportedPracticeDepth";
import type { TweetInterpretation } from "./tweetInterpretation";
import { readBilingualGameReport } from "./bilingualGameReport";
import { normalizeIdentityName, resolvePlayerIdentity } from "./playerIdentity";
import { detectTweetLineContext, identityMentionPresent, tweetPipelineFlags } from "./tweetInterpretation";
import { readTweetNewsRosterEvidence, type TweetNewsRosterEvidence } from "./tweetNewsRosterEvidence";
import { extractTweetPlayerEvents } from "./tweetPlayerEvents";
import { reportedGoalieObservationConfirmation } from "./reportedGoalieStart";
import { teamsInfo } from "../teamsInfo";
import { hasMixedMedicalMoves, isStandaloneLoan, selectClubRosterMoves } from "./reportedClubRosterMoves";
import {
  buildNewsFeedHeadline,
  getPublicNewsSourceAttribution,
  newsReportBlurb,
  normalizeNewsCategory,
  normalizeNewsText,
} from "lib/newsFeed";
import {
  parseLineupCardFromText,
  readLineupCardFromMetadata,
} from "lib/newsLineupCard";
import type { NewsLineupCardData } from "lib/newsLineupCard";
import { buildNewsLineupSnapshot, type NewsLineupSnapshot } from "lib/newsLineupPresentation";
import type { TweetPatternReviewAssignment } from "lib/sources/tweetPatternReview";
import {
  tweetNewsExclusionRules,
  tweetNewsPhraseDictionary,
  type TweetNewsPhraseRule,
} from "lib/sources/tweetNewsPhraseDictionary";

export type TweetNewsAutomationReviewRow = {
  id: string;
  source_account: string | null;
  source_label: string | null;
  source_handle: string | null;
  author_name: string | null;
  source_created_at: string | null;
  created_at?: string;
  updated_at?: string;
  tweet_id: string | null;
  tweet_url: string | null;
  source_url: string | null;
  quoted_tweet_url?: string | null;
  team_id: number | null;
  team_abbreviation: string | null;
  parser_classification: string | null;
  parser_filter_status: string | null;
  parser_filter_reason: string | null;
  review_text: string | null;
  raw_text: string | null;
  enriched_text: string | null;
  quoted_text: string | null;
  review_status: "pending" | "reviewed" | "ignored";
  reviewed_category: string | null;
  reviewed_subcategory: string | null;
  selected_highlights: string[] | null;
  review_assignments: TweetPatternReviewAssignment[] | null;
  notes: string | null;
  metadata: Record<string, unknown> | null;
};

export type TweetNewsAutomationPlayer = {
  lastName?: string;
  aliases?: string[];
  id: number;
  fullName: string;
  position: string | null;
  team_id: number | null;
};

export type TweetNewsPhraseMatch = {
  ruleId: string;
  category: string;
  subcategory: string | null;
  confidence: TweetNewsPhraseRule["confidence"];
  autoPublish: boolean;
  phrase: string;
  regex: string;
  requiredEvidence: TweetNewsPhraseRule["requiredEvidence"];
};

export type TweetNewsAutomationAssignment = TweetPatternReviewAssignment & {
  ruleId: string;
  confidence: TweetNewsPhraseRule["confidence"];
  autoPublish: boolean;
  requiredEvidence: TweetNewsPhraseRule["requiredEvidence"];
};

export type TweetNewsAutomationAmbiguityReason =
  | "no_dictionary_match"
  | "missing_required_evidence";

export type TweetNewsAutomationCandidate = {
  reviewItemId: string;
  sourceTweetId: string | null;
  sourceUrl: string | null;
  tweetUrl: string | null;
  sourceLabel: string | null;
  sourceAccount: string | null;
  teamId: number | null;
  teamAbbreviation: string | null;
  headline: string;
  blurb: string;
  category: string;
  subcategory: string | null;
  cardStatus: "draft" | "published";
  observedAt: string | null;
  publishedAt: string | null;
  playerAssignments: Array<{
    playerId: number | null;
    playerName: string;
    teamId: number | null;
  }>;
  reviewAssignments: TweetNewsAutomationAssignment[];
  metadata: Record<string, unknown>;
};

export function getTweetNewsCandidateSource(
  row: TweetNewsAutomationReviewRow,
  blurb: string,
): {
  sourceUrl: string | null;
  sourceLabel: string | null;
  sourceAccount: string | null;
} {
  const source = getPublicNewsSourceAttribution({
    item: {
      source_label: row.source_label,
      source_account: row.source_account,
      source_url: row.source_url,
      tweet_url: row.tweet_url,
      metadata: row.metadata,
      blurb,
    },
    provenance: {
      source_handle: row.source_handle,
      author_name: row.author_name,
      source_url: row.source_url,
      tweet_url: row.tweet_url,
      quoted_tweet_url: row.quoted_tweet_url,
      quoted_text: row.quoted_text,
      metadata: row.metadata,
    },
  });
  return {
    sourceUrl: source.url,
    sourceLabel: source.displayName,
    sourceAccount: source.account,
  };
}

type Evidence = {
  team: boolean;
  player: boolean;
  goalie: boolean;
  lineupStructure: boolean;
};

type AutomationContext = {
  moves: ReturnType<typeof selectClubRosterMoves>;
  mixed: boolean;
  roster: TweetNewsRosterEvidence | null;
  text: string;
  exclusionRuleId: string | null;
  manualAssignments: TweetNewsAutomationAssignment[];
  phraseMatches: TweetNewsPhraseMatch[];
  matchedPlayers: TweetNewsAutomationPlayer[];
  preliminaryLineupCard: NewsLineupCardData | null;
  evidence: Evidence;
  ruleAssignments: TweetNewsAutomationAssignment[];
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeForMatch(value: string): string {
  return normalizeNewsText(value).replace(/[’]/g, "'").replace(/[–—−]/g, "-");
}

export function tweetNewsItemMetadata(row: TweetNewsAutomationReviewRow): Record<string, unknown> {
  const metadata = { ...row.metadata };
  delete metadata.intakeRosterEvidence;
  delete metadata.goalieNewsReviewCustody;
  return metadata;
}

/** Without event anchors, only complete passages free of review-only subjects can support a claim. */
export function tweetNewsAdmittedPassages(roster: TweetNewsRosterEvidence): string[] {
  if (!roster.reviewSpans.length) return [roster.text];
  const passages: string[] = [];
  let start = 0;
  for (const boundary of roster.text.matchAll(/[!?;\n]|(?<!\b\p{L})\.(?=\s|$)|$/gu)) {
    const end = boundary.index + boundary[0].length;
    if (end > start && !roster.reviewSpans.some(span => start < span.end && span.start < end)) {
      passages.push(roster.text.slice(start, end));
    }
    start = end;
  }
  return passages;
}

function getReviewText(row: TweetNewsAutomationReviewRow): string {
  return (
    row.review_text ??
    row.quoted_text ??
    row.enriched_text ??
    row.raw_text ??
    ""
  );
}

function isLineCombinationCategory(category: string | null): boolean {
  return normalizeNewsCategory(category) === "LINE COMBINATION";
}

function hasLineupStructure(text: string): boolean {
  const playerName = String.raw`[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ.'’'-]+(?:\s+[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ.'’'-]+){0,2}`;
  const forwardLine = new RegExp(
    `${playerName}\\s*[-–—/]\\s*${playerName}\\s*[-–—/]\\s*${playerName}`,
    "u",
  );
  const defensePair = new RegExp(
    `${playerName}\\s*[-–—/]\\s*${playerName}`,
    "u",
  );
  const lines = text.split(/\r?\n/).filter(Boolean);
  return (
    forwardLine.test(text) ||
    lines.filter((line) => defensePair.test(line)).length >= 2
  );
}

function matchesExclusion(text: string, qualifiedNhlMedical: boolean): string | null {
  for (const rule of tweetNewsExclusionRules) {
    if (qualifiedNhlMedical && rule.id === "non-nhl-leagues") continue;
    const matchText =
      rule.id === "non-nhl-leagues"
        ? text.split(/(?:[.!?](?:\s|$)|\r?\n)/, 1)[0] ?? text
        : text;
    if (rule.regexes.some((regex) => new RegExp(regex, "i").test(matchText))) {
      return rule.id;
    }
  }
  return null;
}

export function matchTweetNewsPhrases(text: string): TweetNewsPhraseMatch[] {
  const normalizedText = normalizeForMatch(text);
  const medicalText = withoutLineupOmission(normalizedText);
  const matches: TweetNewsPhraseMatch[] = [];

  for (const rule of tweetNewsPhraseDictionary) {
    rule.regexes.forEach((regex, index) => {
      if (!new RegExp(regex, "i").test(rule.id === "injury-out" ? medicalText : normalizedText)) return;
      matches.push({
        ruleId: rule.id,
        category: rule.category,
        subcategory: rule.id === "line-combination-practice-warmup" && reportedWarmupMatchup(text)
          && detectTweetLineContext(text).context === "warmup" ? "WARMUP LINES" : rule.subcategory,
        confidence: rule.confidence,
        autoPublish: rule.autoPublish,
        phrase: rule.phrases[index] ?? rule.phrases[0] ?? rule.id,
        regex,
        requiredEvidence: rule.requiredEvidence,
      });
    });
  }

  return matches;
}

function includesPlayerName(text: string, name: string): boolean {
  return new RegExp(`\\b${escapeRegExp(name)}\\b`, "i").test(text);
}

function getLastName(fullName: string): string {
  return fullName.trim().split(/\s+/).at(-1) ?? fullName;
}

function hasConflictingFullNameMention(
  text: string,
  player: TweetNewsAutomationPlayer,
): boolean {
  const firstName = player.fullName.trim().split(/\s+/)[0];
  const lastName = getLastName(player.fullName);
  if (!firstName || !lastName) return false;

  const explicitNamePattern = new RegExp(
    `\\b(\\p{Lu}[\\p{L}.'’\\-]+)\\s+${escapeRegExp(lastName)}\\b`,
    "gu",
  );
  return [...text.matchAll(explicitNamePattern)].some(
    (match) =>
      normalizeForMatch(match[1]).toLowerCase() !==
      normalizeForMatch(firstName).toLowerCase(),
  );
}

function resolveMentionedPlayers(args: {
  row: TweetNewsAutomationReviewRow;
  players: TweetNewsAutomationPlayer[];
  text: string;
}): TweetNewsAutomationPlayer[] {
  const identities = args.players.map((player) => ({ playerId: player.id, fullName: player.fullName,
    lastName: player.lastName ?? getLastName(player.fullName), aliases: player.aliases, teamId: player.team_id, position: player.position }));
  const scoped = args.row.team_id ? identities.filter((player) => player.teamId === args.row.team_id) : identities;
  return args.players.filter((player) => {
    if (identityMentionPresent(args.text, player.fullName)) return true;
    if (hasConflictingFullNameMention(args.text, player)) return false;
    return [player.lastName ?? getLastName(player.fullName), ...(player.aliases ?? [])].some((name) => {
      if (!identityMentionPresent(args.text, name)) return false;
      const match = resolvePlayerIdentity(name, scoped);
      return match.status === "matched" && match.player.playerId === player.id;
    });
  }).slice(0, 12);
}

function resolveManualAssignments(
  row: TweetNewsAutomationReviewRow,
  roster: TweetNewsRosterEvidence | null,
): TweetNewsAutomationAssignment[] {
  return (row.review_assignments ?? [])
    // The worker also stores its own suggestions on pending review rows.
    .filter(assignment => !(roster && row.review_status === "pending" && "ruleId" in assignment &&
      (assignment.id === `auto-${assignment.ruleId}` || assignment.id === assignment.ruleId && assignment.id.startsWith("model-"))))
    .filter((assignment) => normalizeNewsCategory(assignment.category))
    .map((assignment, index) => ({
      ...assignment,
      id: assignment.id || `manual-${index + 1}`,
      category: normalizeNewsCategory(assignment.category),
      subcategory: normalizeNewsCategory(assignment.subcategory) || null,
      ruleId: "manual-review",
      confidence: "auto",
      autoPublish: row.review_status === "reviewed",
      requiredEvidence: [],
    }));
}

function buildEvidence(args: {
  row: TweetNewsAutomationReviewRow;
  text: string;
  matchedPlayers: TweetNewsAutomationPlayer[];
  lineupCard: NewsLineupCardData | null;
}): Evidence {
  return {
    team: Boolean(args.row.team_id && args.row.team_abbreviation),
    player: args.matchedPlayers.length > 0,
    goalie: args.matchedPlayers.some((player) => player.position === "G"),
    lineupStructure:
      Boolean(args.lineupCard) ||
      hasLineupStructure(args.text) ||
      args.row.parser_classification === "lineup" ||
      args.row.parser_classification === "practice_lines" ||
      args.row.parser_classification === "power_play",
  };
}

function hasRequiredEvidence(
  requiredEvidence: TweetNewsPhraseRule["requiredEvidence"],
  evidence: Evidence,
): boolean {
  return requiredEvidence.every((key) => evidence[key]);
}

function getMissingRequiredEvidence(
  phraseMatches: TweetNewsPhraseMatch[],
  evidence: Evidence,
): string[] {
  return Array.from(
    new Set(
      phraseMatches.flatMap((match) =>
        match.requiredEvidence.filter((key) => !evidence[key]),
      ),
    ),
  );
}

const PLAYER_EVENT_CATEGORIES = new Set(["INJURY", "REPORTED INJURY", "RETURN", "GOALIE START"]);

function buildRuleAssignment(args: {
  text: string;
  roster: TweetNewsRosterEvidence | null;
  publishedAt: string | null;
  match: TweetNewsPhraseMatch;
  matchedPlayers: TweetNewsAutomationPlayer[];
}): TweetNewsAutomationAssignment {
  let assignedPlayers = args.matchedPlayers;
  const eventCategory = PLAYER_EVENT_CATEGORIES.has(args.match.category);
  if ((args.roster || tweetPipelineFlags().interpretation) && eventCategory) {
    const events = extractTweetPlayerEvents({ text: args.text, publishedAt: args.publishedAt, reviewSpans: args.roster?.reviewSpans,
      players: args.matchedPlayers.map((player) => ({ playerId: player.id, fullName: player.fullName, lastName: player.lastName ?? getLastName(player.fullName), teamId: args.roster ? player.team_id : null, position: player.position, aliases: player.aliases })) });
    const matchingEvents = events.filter((event) => new RegExp(args.match.regex, "i").test(event.evidence.text) &&
      (args.match.category === "RETURN" ? event.state === "confirmed_return" || event.state === "possible_return" :
        args.match.category === "GOALIE START" ? event.kind === "goalie" && event.state !== "ruled_out" :
        event.kind === "injury" && event.state !== "confirmed_return" && event.state !== "possible_return") &&
      (args.match.subcategory !== "OUT" || event.availability === "out") &&
      (args.match.subcategory !== "FULLY HEALTHY" || event.availability === "available") &&
      (args.match.subcategory !== "CONFIRMED STARTER" || event.state === "confirmed"));
    assignedPlayers = args.matchedPlayers.filter((player) => matchingEvents.some((event) => event.playerId === player.id));
  }
  const playerNames = assignedPlayers.map((player) => player.fullName);
  const playerIds = assignedPlayers.map((player) => player.id);

  return {
    id: `auto-${args.match.ruleId}`,
    category: args.match.category,
    subcategory: args.match.subcategory,
    playerIds,
    playerNames,
    highlightPhrases: [args.match.phrase],
    notes: `Matched phrase rule ${args.match.ruleId}.`,
    ruleId: args.match.ruleId,
    confidence: args.match.confidence,
    autoPublish: args.match.autoPublish && (!args.roster || Boolean(args.roster.publishedAt))
      && (!tweetPipelineFlags().interpretation || args.match.subcategory !== "FULLY HEALTHY" || assignedPlayers.length > 0),
    requiredEvidence: args.match.requiredEvidence,
  };
}

function choosePrimaryAssignment(
  assignments: TweetNewsAutomationAssignment[],
): TweetNewsAutomationAssignment | null {
  const categoryPriority = new Map([
    ["REPORTED INJURY", 61],
    ["INJURY", 60],
    ["RETURN", 55],
    ["GOALIE START", 50],
    ["LINE CHANGE", 45],
    ["LINE COMBINATION", 40],
    ["SCRATCHES", 35],
    ["TRANSACTION", 30],
    ["NEWS UPDATE", 31],
    ["TRADE", 29],
    ["SIGNING", 28],
    ["RETIREMENT", 27],
  ]);

  return (
    [...assignments].sort((left, right) => {
      const autoDifference =
        Number(right.autoPublish) - Number(left.autoPublish);
      if (autoDifference !== 0) return autoDifference;
      const confidenceDifference =
        Number(right.confidence === "auto") -
        Number(left.confidence === "auto");
      if (confidenceDifference !== 0) return confidenceDifference;
      return (
        (categoryPriority.get(right.category) ?? 0) -
        (categoryPriority.get(left.category) ?? 0)
      );
    })[0] ?? null
  );
}

/**
 * The fields of the source's interpretation that the public card's claim check reads (version, events, unresolved),
 * from the review row's retainedInterpretation (written by the review sync). TJ granted public claim authority on
 * 2026-11-09: getPublicNewsClaimPresentation shows a claim only when these pass its strict check. Lineup units and
 * any other review-only fields are not copied. Null when the source has no interpretation object.
 */
export function publicClaimInterpretation(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  const source = metadata?.retainedInterpretation ?? metadata?.interpretation;
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const picked = Object.fromEntries(["version", "events", "unresolved"]
    .filter((key) => key in source)
    .map((key) => [key, (source as Record<string, unknown>)[key]]));
  return picked;
}

/** The source report's units bound to its team and the snapshot's NHL game; validated again at render. */
function newsLineupFromReviewRow(row: TweetNewsAutomationReviewRow, roster: TweetNewsRosterEvidence | null,
  sourceUrl: string | null): NewsLineupSnapshot | null {
  const gameId = row.metadata?.retainedGameId;
  const interpretation = row.metadata?.retainedInterpretation as Partial<TweetInterpretation> | undefined;
  const snapshot = buildNewsLineupSnapshot({ interpretation, teamId: row.team_id,
    gameId: typeof gameId === "number" ? gameId : null, sourceTweetId: row.tweet_id ?? null });
  if (!snapshot || !interpretation || !sourceUrl || !roster?.publishedAt || gameId != null || row.review_status !== "pending") return snapshot;
  const depth = reportedPracticeDepth(interpretation, row.team_id, roster.text, sourceUrl, roster.publishedAt, roster.reviewSpans);
  if (depth.length) {
    snapshot.interpretation.units = [...interpretation.units!, ...depth];
    snapshot.binding.sourceTweetId = sourceUrl.match(/\/status(?:es)?\/(\d+)/)?.[1] ?? row.tweet_id;
  }
  return snapshot;
}

function extractCandidatePhrases(text: string): string[] {
  const stopWords = new Set([
    "and",
    "are",
    "but",
    "for",
    "from",
    "has",
    "have",
    "his",
    "into",
    "not",
    "off",
    "out",
    "per",
    "the",
    "this",
    "that",
    "their",
    "they",
    "was",
    "with",
    "will",
  ]);
  const hockeyWords = new Set([
    "available",
    "confirmed",
    "goalie",
    "injury",
    "line",
    "lines",
    "lineup",
    "net",
    "practice",
    "recalled",
    "returns",
    "rushes",
    "scratch",
    "start",
    "starter",
    "starting",
    "warmup",
    "warmups",
  ]);
  const tokens = normalizeForMatch(text)
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[@#][a-z0-9_]+/gi, " ")
    .replace(/[^a-z0-9'\-\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !/^\d+$/.test(token));
  const scored = new Map<string, number>();

  for (let size = 2; size <= 5; size += 1) {
    for (let index = 0; index <= tokens.length - size; index += 1) {
      const chunk = tokens.slice(index, index + size);
      if (chunk.every((token) => stopWords.has(token))) continue;
      const phrase = chunk.join(" ");
      const score =
        size +
        chunk.filter((token) => hockeyWords.has(token)).length * 3 -
        chunk.filter((token) => stopWords.has(token)).length;
      if (score <= 1) continue;
      scored.set(phrase, Math.max(scored.get(phrase) ?? 0, score));
    }
  }

  return [...scored.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 12)
    .map(([phrase]) => phrase);
}

function buildAmbiguousHeadline(args: {
  row: TweetNewsAutomationReviewRow;
  playerNames: string[];
}): string {
  const playerName = args.playerNames.find(Boolean);
  if (playerName) return `${playerName} dictionary review`;
  const team = args.row.team_abbreviation?.trim();
  if (team) return `${team} dictionary review`;
  return "Tweet dictionary review";
}

function getLineupCard(args: {
  text: string;
  category: string | null;
  subcategory: string | null;
  metadata: Record<string, unknown> | null;
}): NewsLineupCardData | null {
  return (
    readLineupCardFromMetadata(args.metadata) ??
    parseLineupCardFromText({
      text: args.text,
      category: args.category,
      subcategory: args.subcategory,
    })
  );
}

const fullGoalieName = String.raw`([\p{L}][\p{L}\p{M}'’-]*(?:[ \t]+[\p{L}][\p{L}\p{M}'’-]*){1,3})`;
const clubLabel = String.raw`([\p{L}][\p{L}\p{M} '’-]*?)`;
const warmedUp = new RegExp(String.raw`^${fullGoalieName} leads? (?:the )?${clubLabel} (?:out|onto the ice) for warm[- ]?ups? (?:against|vs\.?) (?:the )?${clubLabel}\.$`, "iu");
const namedBackup = new RegExp(String.raw`^${fullGoalieName} is the back[- ]?up\.$`, "iu");
const namedScratch = new RegExp(String.raw`^${fullGoalieName} is (?:not )?(?:a healthy scratch|scratched)\.$`, "iu");
const sourceFooter = /^(?:[#@][\p{L}\d_]+|\|)(?:\s+(?:[#@][\p{L}\d_]+|\|))*$/u;

/** Three independent goalie roles do not let a scratch predicate apply to every mentioned player. */
function mixedWarmupBackupScratchReview(row: TweetNewsAutomationReviewRow, body: string, roster: TweetNewsRosterEvidence | null): boolean {
  if (row.parser_classification !== "goalie_start" || !roster?.publishedAt || roster.text !== body || roster.reviewSpans.length) return false;
  const clauses = body.replace(/^\s*RT @[A-Za-z0-9_]{1,15}:\s*/u, "").trim().split(/(?<=\.)\s+/u);
  if (sourceFooter.test(clauses.at(-1) ?? "")) clauses.pop();
  if (clauses.length !== 3) return false;
  const observation = clauses.map(clause => warmedUp.exec(clause)).find(Boolean);
  const backup = clauses.map(clause => namedBackup.exec(clause)).find(Boolean);
  const scratch = clauses.map(clause => namedScratch.exec(clause)).find(Boolean);
  if (!observation || !backup || !scratch) return false;

  const clubId = (label: string) => Object.values(teamsInfo).find(team =>
    [team.name, team.shortName, team.abbrev].some(name => name && normalizeIdentityName(name) === normalizeIdentityName(label)))?.id;
  const opponentId = clubId(observation[3]!);
  if (clubId(observation[2]!) !== row.team_id || !opponentId || opponentId === row.team_id) return false;

  const subjects = [observation[1]!, backup[1]!, scratch[1]!].map(name => roster.players.filter(player =>
    player.team_id === row.team_id && player.position === "G" && normalizeIdentityName(player.fullName) === normalizeIdentityName(name)));
  return subjects.every(players => players.length === 1) && new Set(subjects.map(players => players[0]!.id)).size === 3
    && Boolean(getTweetNewsCandidateSource(row, newsReportBlurb(body)).sourceUrl);
}

/** Mixed continuations need an editor until News can publish an independent, typed scratch. */
function mixedStarterScratchReview(row: TweetNewsAutomationReviewRow, text: string, roster: TweetNewsRosterEvidence | null): boolean {
  if (row.parser_filter_status !== "accepted" || !row.team_id) return false;
  // The projection-derived review can include the carrier caption and lack its own player/roster proof.
  // Its retained quote is enough to leave the source in review, never to publish it.
  const body = row.source_account?.toLowerCase() === "tweet_projection" && row.tweet_id == null
    ? row.quoted_text ?? row.enriched_text ?? row.raw_text ?? text : text;
  const scratch = tweetNewsPhraseDictionary.find(rule => rule.id === "scratches-confirmed");
  if (!scratch) return false;
  const scratchClause = new RegExp(scratch.regexes.join("|"), "iu");
  if (!scratchClause.test(normalizeForMatch(body))) return false;
  if (mixedWarmupBackupScratchReview(row, body, roster)) return true;
  const retained = (row.metadata?.retainedInterpretation ?? row.metadata?.interpretation) as Partial<TweetInterpretation> | undefined;
  if (Array.isArray(retained?.events) && retained.events.some(event => event?.goalieObservationContinuation
    && event.kind === "goalie" && event.goalieRole === "starter" && event.state === "confirmed"
    && event.modality === "affirmative" && event.teamId === row.team_id && !event.reviewReason
    && typeof event.evidence?.text === "string" && normalizeForMatch(body).toLowerCase().includes(normalizeForMatch(event.evidence.text).toLowerCase()))) return true;
  const continuation = (value: string) => {
    const subject = /^(?:\s*RT @[A-Za-z0-9_]{1,15}:)?[\s\p{Extended_Pictographic}\uFE0F]*([\p{Lu}][\p{L}\p{M}'’-]*(?:[ \t]+[\p{Lu}][\p{L}\p{M}'’-]*){1,3})(?=[ \t]+(?:is the first|leads? )\b)/u.exec(value);
    if (!subject) return false;
    const name = subject[1]!;
    const end = subject[0].length;
    return Boolean(reportedGoalieObservationConfirmation(value, { start: end - name.length, end, text: name },
      row.team_id, roster?.publishedAt ?? null));
  };
  return [...body.matchAll(/[^.?!;\r\n]+[.?!;]?/gu)].some(clause => scratchClause.test(normalizeForMatch(clause[0])) &&
    (continuation(body.slice(0, clause.index).trimEnd()) || continuation(body.slice(clause.index + clause[0].length))));
}

function buildAutomationContext(args: {
  row: TweetNewsAutomationReviewRow;
  players: TweetNewsAutomationPlayer[];
}): AutomationContext | null {
  if (args.row.review_status === "ignored") return null;
  const interpretation = args.row.metadata?.retainedInterpretation as Partial<TweetInterpretation> | undefined;
  if (interpretation?.clubGoalieGraphic) return null;

  const roster = readTweetNewsRosterEvidence(args.row);
  const text = roster?.text ?? getReviewText(args.row);
  if (!text.trim() || mixedStarterScratchReview(args.row, text, roster)) return null;

  const manualAssignments = resolveManualAssignments(args.row, roster);
  const mixed = hasMixedMedicalMoves(text);
  const rosterReport = mixed || isStandaloneLoan(text);
  const source = rosterReport ? getTweetNewsCandidateSource(args.row, newsReportBlurb(text)).sourceUrl : null;
  const moves = rosterReport && args.row.review_status === "pending" && !manualAssignments.length
    ? selectClubRosterMoves(roster, args.row.team_id, source, args.row.tweet_id) : [];
  const placements = moves.filter(m => m.move === "placed_on_ir");
  const exclusionRuleId = matchesExclusion(text, placements.length > 0);
  const phraseMatches = matchTweetNewsPhrases(text);
  const units = interpretation?.units;
  if (args.row.review_status === "pending" && !manualAssignments.length && args.row.team_id != null
    && interpretation?.lineContext?.context === "warmup" && Array.isArray(units)
    && units.some(unit => unit?.complete && unit.situation === "es_forward")
    && units.some(unit => unit?.complete && unit.situation === "es_defense")
    && reportedSkaterWarmupTeam(text, units) === args.row.team_id) {
    for (const match of phraseMatches) {
      if (match.ruleId === "line-combination-forward-lines" || match.ruleId === "line-combination-practice-warmup") {
        match.subcategory = "WARMUP LINES";
      }
    }
  }
  const matchedPlayers = roster?.players ?? resolveMentionedPlayers({
    row: args.row,
    players: args.players,
    text,
  });
  const preliminaryLineupCard = getLineupCard({
    text,
    category: "LINE COMBINATION",
    subcategory: null,
    metadata: args.row.metadata,
  });
  const evidence = buildEvidence({
    row: args.row,
    text,
    matchedPlayers,
    lineupCard: preliminaryLineupCard,
  });
  const admittedPassages = roster?.reviewSpans.length ? tweetNewsAdmittedPassages(roster) : null;
  const ruleAssignments = phraseMatches
    .filter((match) => hasRequiredEvidence(match.requiredEvidence, evidence))
    .flatMap((match) => {
      let players = matchedPlayers;
      if (mixed && match.ruleId === "transaction-roster-move") {
        const recalled = moves.filter(m => m.move === "recalled" && match.phrase === "recalled");
        players = players.filter(p => recalled.some(m => m.playerId === p.id));
        if (!players.length) return [];
      } else if (admittedPassages && !PLAYER_EVENT_CATEGORIES.has(match.category)) {
        const regex = new RegExp(match.regex, "i");
        const passages = admittedPassages.filter(passage => regex.test(normalizeForMatch(passage)));
        if (!passages.length) return [];
        players = resolveMentionedPlayers({ row: args.row, players, text: passages.join("\n") });
      }
      const assignment = buildRuleAssignment({ text, roster, publishedAt: roster ? roster.publishedAt : args.row.source_created_at, match, matchedPlayers: players });
      if (roster && PLAYER_EVENT_CATEGORIES.has(match.category) && !assignment.playerIds.length) return [];
      return [assignment];
    });
  if (placements.length) ruleAssignments.push({
    id: "auto-club-ir-placement", ruleId: "club-ir-placement", category: "INJURY", subcategory: "INJURY UPDATE",
    playerIds: placements.map(m => m.playerId), playerNames: placements.map(m => m.playerName),
    highlightPhrases: placements.map(m => m.subject.text), notes: "The original report places the named player on injured reserve.",
    requiredEvidence: ["team", "player"], confidence: "auto", autoPublish: true,
  });
  for (const move of moves.filter(m => m.move === "reassigned" || m.move === "claimed_off_waivers" || m.move === "activated_off_ir" && !ruleAssignments.some(a =>
    a.category === "RETURN" && a.playerIds.includes(m.playerId)))) {
    const ruleId = `club-${move.move}`;
    ruleAssignments.push({ id: `auto-${ruleId}`, ruleId, category: "TRANSACTION", subcategory: move.move === "claimed_off_waivers" ? "WAIVERS" : "ROSTER MOVE",
      playerIds: [move.playerId], playerNames: [move.playerName], highlightPhrases: [move.subject.text],
      notes: move.evidence.text, requiredEvidence: ["team", "player"], confidence: "auto", autoPublish: true });
  }

  return {
    roster,
    text,
    exclusionRuleId,
    manualAssignments,
    phraseMatches,
    matchedPlayers,
    preliminaryLineupCard,
    evidence,
    ruleAssignments, moves, mixed,
  };
}

/** A source refresh also advances the clock. Only tracked new rows prove machine-only custody. */
function pendingGoalieReviewRequiresHuman(row: TweetNewsAutomationReviewRow): boolean {
  if (row.review_status !== "pending") return false;
  const custody = row.metadata?.goalieNewsReviewCustody;
  return custody === "protected_decision" || custody !== "source_only" && !!row.created_at && !!row.updated_at
    && timestampMicros(row.created_at) !== timestampMicros(row.updated_at);
}

export function buildTweetNewsAutomationCandidate(args: {
  row: TweetNewsAutomationReviewRow;
  players: TweetNewsAutomationPlayer[];
  nowIso?: string;
}): TweetNewsAutomationCandidate | null {
  const context = buildAutomationContext({
    row: args.row,
    players: args.players,
  });
  if (!context || context.exclusionRuleId) return null;
  if (
    context.manualAssignments.length === 0 &&
    context.phraseMatches.length === 0
  ) {
    return null;
  }

  const reviewAssignments =
    context.manualAssignments.length > 0
      ? context.manualAssignments
      : context.ruleAssignments;
  const selected = choosePrimaryAssignment(reviewAssignments);
  const primaryAssignment = !context.manualAssignments.length && selected?.ruleId === "line-combination-forward-lines" && selected.subcategory !== "WARMUP LINES"
    ? reviewAssignments.find(assignment => assignment.ruleId === "line-combination-practice-warmup"
        && assignment.subcategory === "WARMUP LINES" && assignment.autoPublish === selected.autoPublish
        && assignment.confidence === selected.confidence) ?? selected
    : selected;
  if (!primaryAssignment) return null;
  const confirmedStarter = primaryAssignment.category === "GOALIE START" && primaryAssignment.subcategory === "CONFIRMED STARTER";
  if (confirmedStarter && pendingGoalieReviewRequiresHuman(args.row)) return null;

  const lineupCard = isLineCombinationCategory(primaryAssignment.category)
    ? getLineupCard({
        text: context.text,
        category: primaryAssignment.category,
        subcategory: primaryAssignment.subcategory,
        metadata: args.row.metadata,
      })
    : null;
  const paired = !context.manualAssignments.length && readBilingualGameReport(context.text)?.pairs.length;
  const fullText = normalizeNewsText(context.text).replace(/https?:\/\/\S+/gi, "").trim();
  const blurb = paired && fullText.length <= 600 ? fullText : newsReportBlurb(context.text);
  const source = getTweetNewsCandidateSource(args.row, blurb);
  const claimInterpretation = publicClaimInterpretation(args.row.metadata);
  const timedAbsence = Array.isArray(claimInterpretation?.events)
    && claimInterpretation.events.some(event => event?.kind === "injury" && event.timeline?.purpose === "absence" && event.timeline.unit);
  const uncreditedAutomaticStarter = confirmedStarter && args.row.review_status === "pending" && !source.sourceUrl;
  const shouldPublish =
    !uncreditedAutomaticStarter &&
    !(context.roster?.clubFromFullNames && !context.manualAssignments.length) &&
    (!(timedAbsence || context.mixed) || Boolean(source.sourceUrl) || context.manualAssignments.length > 0) &&
    (!tweetPipelineFlags().interpretation || tweetPipelineFlags().publishing) &&
    (!primaryAssignment.requiredEvidence.includes("player") || primaryAssignment.playerIds.length > 0) &&
    (!primaryAssignment.requiredEvidence.includes("goalie") || primaryAssignment.playerIds.length > 0) &&
    primaryAssignment.autoPublish &&
    primaryAssignment.confidence === "auto" &&
    hasRequiredEvidence(primaryAssignment.requiredEvidence, context.evidence);
  const nowIso = args.nowIso ?? new Date().toISOString();
  const playerAssignments =
    primaryAssignment.playerNames.length > 0
      ? primaryAssignment.playerNames.map((playerName, index) => ({
          playerId: primaryAssignment.playerIds[index] ?? null,
          playerName,
          teamId: context.roster && !context.manualAssignments.length
            ? context.matchedPlayers.find(player => player.id === primaryAssignment.playerIds[index])?.team_id ?? null
            : args.row.team_id,
        }))
      : [];
  for (const move of context.moves) {
    if (!playerAssignments.some(p => p.playerId === move.playerId))
      playerAssignments.push({ playerId: move.playerId, playerName: move.playerName, teamId: move.teamId });
  }
  const metadata: Record<string, unknown> = {
    ...tweetNewsItemMetadata(args.row),
    automation: {
      source: "tweet_news_phrase_dictionary",
      generatedAt: nowIso,
      primaryRuleId: primaryAssignment.ruleId,
      ...(context.moves.length || paired ? { rosterReportAssignments: reviewAssignments } : {}),
      phraseMatches: context.phraseMatches,
      evidence: context.evidence,
      autoPublish: shouldPublish,
    },
  };
  if (claimInterpretation) metadata.interpretation = claimInterpretation;
  const newsLineup = newsLineupFromReviewRow(args.row, context.roster, source.sourceUrl);
  if (newsLineup) metadata.newsLineup = newsLineup;

  if (lineupCard) {
    metadata.lineupCard = lineupCard;
  }
  return {
    reviewItemId: args.row.id,
    sourceTweetId: args.row.tweet_id,
    sourceUrl: source.sourceUrl,
    tweetUrl: source.sourceUrl,
    sourceLabel: source.sourceLabel,
    sourceAccount: source.sourceAccount,
    teamId: args.row.team_id,
    teamAbbreviation: args.row.team_abbreviation,
    headline: buildNewsFeedHeadline({
      playerNames: primaryAssignment.playerNames,
      category: primaryAssignment.category,
      subcategory: primaryAssignment.subcategory,
      teamAbbreviation: args.row.team_abbreviation,
    }),
    blurb,
    category: primaryAssignment.category,
    subcategory: primaryAssignment.subcategory,
    cardStatus: shouldPublish ? "published" : "draft",
    observedAt: args.row.source_created_at,
    publishedAt: shouldPublish ? nowIso : null,
    playerAssignments,
    reviewAssignments,
    metadata,
  };
}

export function buildTweetNewsAmbiguousCandidate(args: {
  row: TweetNewsAutomationReviewRow;
  players: TweetNewsAutomationPlayer[];
  nowIso?: string;
}): TweetNewsAutomationCandidate | null {
  const context = buildAutomationContext({
    row: args.row,
    players: args.players,
  });
  if (!context || context.exclusionRuleId) return null;
  if (context.manualAssignments.length > 0 || context.ruleAssignments.length > 0) {
    return null;
  }

  if (pendingGoalieReviewRequiresHuman(args.row) && (args.row.parser_classification === "goalie_start"
    || context.phraseMatches.some(match => match.category === "GOALIE START" && match.subcategory === "CONFIRMED STARTER"))) return null;

  const ambiguityReason: TweetNewsAutomationAmbiguityReason =
    context.phraseMatches.length > 0
      ? "missing_required_evidence"
      : "no_dictionary_match";
  const nowIso = args.nowIso ?? new Date().toISOString();
  const players = context.mixed ? context.matchedPlayers.filter(p => context.moves.some(m => m.playerId === p.id)) : context.matchedPlayers;
  const matchedPlayerAssignments = players.map((player) => ({
    playerId: player.id,
    playerName: player.fullName,
    teamId: player.team_id,
  }));
  const category = "OTHER";
  const subcategory = "AMBIGUOUS";
  const metadata: Record<string, unknown> = {
    ...tweetNewsItemMetadata(args.row),
    automation: {
      source: "tweet_news_phrase_dictionary",
      generatedAt: nowIso,
      ambiguityReason,
      dictionaryGap: !context.mixed,
      phraseMatches: context.phraseMatches,
      candidatePhrases: extractCandidatePhrases(context.text),
      missingRequiredEvidence: getMissingRequiredEvidence(
        context.phraseMatches,
        context.evidence,
      ),
      evidence: context.evidence,
      autoPublish: false,
    },
  };
  const blurb = newsReportBlurb(context.text);
  const source = getTweetNewsCandidateSource(args.row, blurb);
  const claimInterpretation = publicClaimInterpretation(args.row.metadata);
  if (claimInterpretation) metadata.interpretation = claimInterpretation;
  const newsLineup = newsLineupFromReviewRow(args.row, context.roster, source.sourceUrl);
  if (newsLineup) metadata.newsLineup = newsLineup;

  if (context.preliminaryLineupCard) {
    metadata.lineupCard = context.preliminaryLineupCard;
  }

  return {
    reviewItemId: args.row.id,
    sourceTweetId: args.row.tweet_id,
    sourceUrl: source.sourceUrl,
    tweetUrl: source.sourceUrl,
    sourceLabel: source.sourceLabel,
    sourceAccount: source.sourceAccount,
    teamId: args.row.team_id,
    teamAbbreviation: args.row.team_abbreviation,
    headline: buildAmbiguousHeadline({
      row: args.row,
      playerNames: matchedPlayerAssignments.map((player) => player.playerName),
    }),
    blurb,
    category,
    subcategory,
    cardStatus: "draft",
    observedAt: args.row.source_created_at,
    publishedAt: null,
    playerAssignments: matchedPlayerAssignments,
    reviewAssignments: [],
    metadata,
  };
}
