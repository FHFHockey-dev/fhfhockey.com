import { reportedScratchOccurrences, selectReportedScratches } from "./reportedScratch";
import { datedSkaterEntries } from "./reportedLineupEntry";
import { reportedLineupExpectation } from "./lineupReturnEvidence";
import { withoutLineupOmission } from "./reportedLineupEntry";
import { reportedSkaterWarmupTeam, reportedWarmupMatchup } from "./reportedWarmupMatchup";
import { timestampMicros } from "lib/projections/evidenceTime";
import { reportedPracticeDepth } from "./reportedPracticeDepth";
import type { TweetInterpretation } from "./tweetInterpretation";
import { suggestTweetNewsDraft } from "./tweetNewsDraftRules";
import { SKATER_NEWS_START, tentative } from "lib/skaterNews/availability";
import { skaterNotes } from "lib/skaterNews/questionable";
import { clubConfirmedByReporter } from "lib/skaterNews/original";
import { REMAINS_OUT_SINCE } from "./remainsOutStart";
import { readBilingualGameReport } from "./bilingualGameReport";
import { normalizeIdentityName, resolvePlayerIdentity } from "./playerIdentity";
import { detectTweetLineContext, identityMentionPresent, surnameMentionPresent, tweetPipelineFlags } from "./tweetInterpretation";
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
import { buildNewsLineupSnapshot, validatedNewsLineupRows, type NewsLineupSnapshot } from "lib/newsLineupPresentation";
import type { TweetPatternReviewAssignment } from "lib/sources/tweetPatternReview";
import {
  tweetNewsExclusionRules,
  tweetNewsPhraseDictionary,
  type TweetNewsPhraseRule,
} from "lib/sources/tweetNewsPhraseDictionary";

export type TweetNewsAutomationReviewRow = {
  id: string;
  source_table?: string | null;
  source_row_key?: string | null;
  snapshot_date?: string | null;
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
  scratches: ReturnType<typeof selectReportedScratches>;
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
  delete metadata.skaterAvailabilityV1;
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

/**
 * The dated roster receipt settles who a name is; only the credited text can name him. A receipt player earns an
 * automatic link when an admitted passage carries his full name, a retained alias, or his surname written as a name
 * (with a capital letter). A surname shared on the receipt never settles a player by repetition: he needs his own
 * initial beside it, or (where the caller supplies them) a lineup slot the source's own text places him in.
 */
function namedInAdmittedPassage(player: TweetNewsAutomationPlayer, passages: string[], receipt: TweetNewsAutomationPlayer[],
  slotted?: Set<number>): boolean {
  const plain = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’‘]/g, "'").replace(/[‐‑–—−-]/g, " ").replace(/\s+/g, " ").trim();
  const surnameOf = (entry: TweetNewsAutomationPlayer) => plain(entry.lastName ?? getLastName(entry.fullName));
  const surname = surnameOf(player);
  if (passages.some(passage => [player.fullName, ...(player.aliases ?? [])].some(name => identityMentionPresent(passage, name)))) return true;
  if (!surname || !passages.some(passage => surnameMentionPresent(passage, surname))) return false;
  const pattern = new RegExp(`(?<![\\p{L}])${surname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "giu");
  const others = receipt.filter(entry => entry.id !== player.id && surnameOf(entry).toLowerCase() === surname.toLowerCase());
  for (const passage of passages.map(plain)) for (const match of passage.matchAll(pattern)) {
    if (!/\p{Lu}/u.test(match[0])) continue;
    if (!others.length || slotted?.has(player.id)) return true;
    const initial = /(?<![\p{L}])(\p{Lu})\. ?$/u.exec(passage.slice(0, match.index))?.[1];
    if (initial && plain(player.fullName).startsWith(initial) && !others.some(other => plain(other.fullName).startsWith(initial))) return true;
  }
  return false;
}

/**
 * Players a complete unit of the row's own interpretation places in a slot, where every slot's evidence is the
 * credited text at its stated offsets and none of it is under review.
 */
/**
 * The one receipt player a printed slot names, or null. The dated receipt supplies the candidates; the printed text
 * must pick exactly one by full name, alias, surname or initial-and-surname. Two candidates with different full names
 * may be told apart by the kind of row (a defence pair names the defenceman). Two with the same full name never are.
 */
function slotSpanPlayer(printed: string, situation: unknown, players: TweetNewsAutomationPlayer[]): TweetNewsAutomationPlayer | null {
  const plain = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’‘]/g, "'").replace(/[‐‑–—−-]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  const text = plain(printed);
  const initialed = /^(\p{L})\. ?(.+)$/u.exec(text);
  const named = players.filter(player => {
    const surname = plain(player.lastName ?? getLastName(player.fullName));
    return [player.fullName, ...(player.aliases ?? [])].some(name => plain(name) === text) || surname === text
      || Boolean(initialed && initialed[2] === surname && plain(player.fullName).startsWith(initialed[1]!));
  });
  if (named.length < 2) return named[0] ?? null;
  if (new Set(named.map(player => plain(player.fullName))).size !== named.length) return null;
  const fits = named.filter(player => situation === "es_defense" ? player.position === "D"
    : situation === "es_forward" ? Boolean(player.position) && player.position !== "D" && player.position !== "G"
    : situation === "goalie" ? player.position === "G" : false);
  return fits.length === 1 ? fits[0]! : null;
}

/**
 * Units of the row's own interpretation that the credited text proves slot by slot. Every slot needs its own span, in
 * printed order, holding the credited text at its offsets, outside every disputed span, used by no other slot, and
 * naming exactly the player stored in that slot. A matching substring or a place on the receipt is not proof.
 */
function sourceVerifiedUnitIndexes(row: TweetNewsAutomationReviewRow, roster: TweetNewsRosterEvidence): number[] {
  const units = (row.metadata?.retainedInterpretation as Partial<TweetInterpretation> | undefined)?.units;
  const list = Array.isArray(units) ? units : [];
  const team = roster.players.filter(player => player.team_id === row.team_id);
  const spansOf = (unit: (typeof list)[number]) => Array.isArray(unit?.evidence) ? unit.evidence : [];
  const sound = (span: { start: number; end: number; text: string } | undefined) => Boolean(span) && Number.isInteger(span!.start)
    && Number.isInteger(span!.end) && span!.start >= 0 && span!.end > span!.start && roster.text.slice(span!.start, span!.end) === span!.text;
  const every = list.flatMap((unit, unitIndex) => spansOf(unit).filter(sound).map((span, slot) => ({ unitIndex, slot, span })));
  return list.flatMap((unit, index) => {
    const spans = spansOf(unit);
    if (!unit?.complete || !Array.isArray(unit.players) || !unit.players.length || spans.length !== unit.players.length) return [];
    if (new Set(unit.players.map(slot => slot?.playerId)).size !== unit.players.length) return [];
    const proven = unit.players.every((slot, position) => {
      const span = spans[position];
      if (!sound(span) || (position > 0 && span!.start < spans[position - 1]!.end)) return false;
      if (roster.reviewSpans.some(held => held.start < span!.end && span!.start < held.end)) return false;
      if (every.some(other => (other.unitIndex !== index || other.slot !== position) && other.span.start < span!.end && span!.start < other.span.end)) return false;
      const player = slotSpanPlayer(span!.text, unit.situation, team);
      return Boolean(player) && player!.id === slot?.playerId && player!.fullName === slot?.name;
    });
    return proven ? [index] : [];
  });
}

function sourceSlottedPlayers(row: TweetNewsAutomationReviewRow, roster: TweetNewsRosterEvidence): Set<number> {
  const units = (row.metadata?.retainedInterpretation as Partial<TweetInterpretation> | undefined)?.units ?? [];
  return new Set(sourceVerifiedUnitIndexes(row, roster).flatMap(index => units[index]!.players.map(slot => slot.playerId)).filter(id => Number.isSafeInteger(id)));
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
}): TweetNewsAutomationAssignment | null {
  let assignedPlayers = args.matchedPlayers;
  const eventCategory = PLAYER_EVENT_CATEGORIES.has(args.match.category);
  if ((args.roster || tweetPipelineFlags().interpretation) && eventCategory) {
    const events = extractTweetPlayerEvents({ text: args.text, publishedAt: args.publishedAt, publicationRoster: Boolean(args.roster?.publishedAt), reviewSpans: args.roster?.reviewSpans,
      players: args.matchedPlayers.map((player) => ({ playerId: player.id, fullName: player.fullName, lastName: player.lastName ?? getLastName(player.fullName), teamId: args.roster ? player.team_id : null, position: player.position, aliases: player.aliases })) });
    const matchingEvents = events.filter((event) => new RegExp(args.match.regex, "i").test(event.evidence.text) &&
      (args.match.category === "RETURN" ? event.state === "confirmed_return" || event.state === "possible_return" :
        args.match.category === "GOALIE START" ? event.kind === "goalie" && event.state !== "ruled_out" :
        event.kind === "injury" && event.state !== "confirmed_return" && event.state !== "possible_return") &&
      (args.match.subcategory !== "OUT" || event.availability === "out") &&
      (args.match.subcategory !== "FULLY HEALTHY" || event.availability === "available") &&
      (args.match.subcategory !== "CONFIRMED STARTER" || event.state === "confirmed"));
    if (args.match.ruleId === "goalie-start-confirmed" && !matchingEvents.length && events.some(event =>
      event.kind === "participation" && event.observation === "warmup" && new RegExp(args.match.regex, "i").test(event.evidence.text))) return null;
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

// "Out for" can describe a player staying on the ice. Require a game or an absence period.
const REMAINS_OUT = /\b(?:remains|still) out\b/i;
const ABSENCE_SUFFIX = /^(?:[.!]|$|(?:tonight|tomorrow|indefinitely|of (?:the|tonight['’]s) lineup|with (?:an?|his) (?:[\w-]+ ){0,3}(?:injury|illness))\b)/i;
const OUT_FOR_GAME = /^for (?:(?:tonight|tomorrow)(?:['’]s game|(?=[.!]|$))|the (?:next |rest of the )?(?:game|season))\b/i;
const OUT_FOR_DURATION = /^for (?:(?:the next|at least) )?(?:a|another|one|two|three|four|\d+(?:-\d+)?) (?:games?|days?|weeks?|months?)\b/i;

function saysRemainsOut(text: string): boolean {
  const match = REMAINS_OUT.exec(text);
  if (!match || /\b(?:was|were|no longer|not)\b/i.test(text.slice(0, match.index))) return false;
  const suffix = text.slice(match.index + match[0].length).trimStart();
  if (ABSENCE_SUFFIX.test(suffix)) return true;
  const period = OUT_FOR_GAME.exec(suffix) ?? OUT_FOR_DURATION.exec(suffix);
  if (!period) return false;
  // A word boundary after "game" also matches "game-day skate" and "game day skate".
  return !/\bgames?$/i.test(period[0]) || /^\s*(?:[.!]|$)/.test(suffix.slice(period[0].length));
}

/**
 * A skater our reader marks as out in the words "remains out" or "still out". The phrase dictionary doesn't hold them, so
 * such a card stayed a draft (TJ, 2026-12-28; limits: study owner, RULING-LINES.md B). It speaks only when nothing else in
 * the post would publish, and then it is the post's only label: that label also goes onto the review row, from which an
 * editor can publish roster events. So it names the confirmed players and nobody else. The whole post stays as it was when
 * one of them isn't a skater by stored position, when it is a goalie report, when the reader holds the club for review, or
 * when it is older than REMAINS_OUT_SINCE.
 */
function remainsOutAssignment(row: TweetNewsAutomationReviewRow, roster: TweetNewsRosterEvidence | null,
  assignments: TweetNewsAutomationAssignment[]): TweetNewsAutomationAssignment | null {
  if (!roster?.publishedAt || !(Date.parse(roster.publishedAt) >= Date.parse(REMAINS_OUT_SINCE)) || roster.clubFromFullNames || row.review_status !== "pending" || row.parser_classification === "goalie_start"
    || assignments.some(assignment => assignment.category === "GOALIE START" || (assignment.autoPublish && assignment.confidence === "auto"))
    || row.review_assignments?.some(assignment => assignment.category === "GOALIE START")) return null;
  // Replacing the post's labels could discard a goalie suggestion, even when it only belongs in review.
  const retained = (row.metadata?.retainedInterpretation ?? row.metadata?.interpretation) as Partial<TweetInterpretation> | undefined;
  if (Array.isArray(retained?.events) && retained.events.some(event => event?.kind === "goalie")) return null;
  const reading = extractTweetPlayerEvents({ text: roster.text, publishedAt: roster.publishedAt, publicationRoster: true, reviewSpans: roster.reviewSpans,
    players: roster.players.map(player => ({ playerId: player.id, fullName: player.fullName, lastName: player.lastName ?? getLastName(player.fullName),
      teamId: player.team_id, position: player.position, aliases: player.aliases })) });
  if (reading.some(event => event.kind === "goalie")) return null;
  const events = reading.filter(event => event.kind === "injury" && event.availability === "out" && event.modality === "affirmative" && !event.reviewReason
    && saysRemainsOut(event.evidence.text));
  const players = roster.players.filter(player => events.some(event => event.playerId === player.id));
  if (!players.length || !players.every(player => player.team_id === row.team_id && ["C", "L", "R", "LW", "RW", "D"].includes(player.position ?? ""))) return null;
  return { id: "auto-injury-remains-out", ruleId: "injury-remains-out", category: "INJURY", subcategory: "OUT", playerIds: players.map(player => player.id),
    playerNames: players.map(player => player.fullName), highlightPhrases: ["remains out"], notes: "The report says the named players remain out.",
    requiredEvidence: ["team", "player"], confidence: "auto", autoPublish: true };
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
  if (snapshot && roster?.publishedAt) {
    const verified = sourceVerifiedUnitIndexes(row, roster);
    if (verified.length) snapshot.binding.sourceVerifiedUnits = verified;
  }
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
  const scratches = roster?.publishedAt && !manualAssignments.length && args.row.review_status === "pending"
    ? selectReportedScratches(reportedScratchOccurrences(text), roster.players, args.row.team_id, roster.reviewSpans) : [];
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
      if (match.ruleId === "scratches-confirmed" && /\bscratch(?:ed|es)?\b/iu.test(text) && !/(?:^|\n)\s*(?:healthy )?scratches\s*:/imu.test(text)) {
        players = players.filter(player => scratches.some(scratch => scratch.playerId === player.id));
        if (!players.length) return [];
      } else if (mixed && match.ruleId === "transaction-roster-move") {
        const recalled = moves.filter(m => m.move === "recalled" && match.phrase === "recalled");
        players = players.filter(p => recalled.some(m => m.playerId === p.id));
        if (!players.length) return [];
      } else if (admittedPassages && !PLAYER_EVENT_CATEGORIES.has(match.category)) {
        const regex = new RegExp(match.regex, "i");
        const passages = admittedPassages.filter(passage => regex.test(normalizeForMatch(passage)));
        if (!passages.length) return [];
        // The same naming test as below: a lower-case word or a surname shared on the receipt settles nobody.
        players = resolveMentionedPlayers({ row: args.row, players, text: passages.join("\n") })
          .filter(player => namedInAdmittedPassage(player, passages, roster!.players));
      } else if (roster && !PLAYER_EVENT_CATEGORIES.has(match.category)) {
        // No subject is under review, so the whole credited text is admitted. Receipt membership alone is not a mention.
        players = players.filter(player => namedInAdmittedPassage(player, [roster.text], roster.players));
      }
      const assignment = buildRuleAssignment({ text, roster, publishedAt: roster ? roster.publishedAt : args.row.source_created_at, match, matchedPlayers: players });
      if (!assignment) return [];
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

  const remainsOut = manualAssignments.length ? null : remainsOutAssignment(args.row, roster, ruleAssignments);

  return {
    roster,
    text,
    exclusionRuleId,
    manualAssignments,
    phraseMatches,
    matchedPlayers,
    preliminaryLineupCard,
    evidence,
    ruleAssignments: remainsOut ? [remainsOut] : ruleAssignments, moves, mixed, scratches,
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
  // Only the News job collects proposals. Without this set the pre-existing rules apply.
  skaterProposals?: Set<TweetNewsAutomationReviewRow>;
  row: TweetNewsAutomationReviewRow;
  players: TweetNewsAutomationPlayer[];
  nowIso?: string;
}): TweetNewsAutomationCandidate | null {
  const context = buildAutomationContext({
    row: args.row,
    players: args.players,
  });
  if (!context || context.exclusionRuleId) return null;

  const eligible = args.skaterProposals && context.roster?.publishedAt && !context.manualAssignments.length
    && Date.parse(context.roster.publishedAt) >= SKATER_NEWS_START && tweetPipelineFlags().publishing;
  const hasRule = context.manualAssignments.length || context.phraseMatches.length
    || context.ruleAssignments.some(assignment => assignment.ruleId === "injury-remains-out");
  if (!hasRule && !eligible) return null;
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
  const nowIso = args.nowIso ?? new Date().toISOString();
  const paired = !context.manualAssignments.length && readBilingualGameReport(context.text)?.pairs.length;
  const fullText = normalizeNewsText(context.text).replace(/https?:\/\/\S+/gi, "").trim();
  const blurb = paired && fullText.length <= 600 ? fullText : newsReportBlurb(context.text);
  const source = getTweetNewsCandidateSource(args.row, blurb);
  const verifiedUnits = eligible && context.roster ? sourceVerifiedUnitIndexes(args.row, context.roster) : [];
  const notes = eligible && context.roster
    ? skaterNotes(args.row, context.roster, source.sourceUrl, nowIso, verifiedUnits, context.moves) : [];
  // The existing review suggestions (including QUESTIONABLE) are independent of public card links.
  // Do not manufacture an injury, interpretation, highlight or event for a tentative-only report.
  if (notes.length && notes.every(note => tentative(note.cue)) &&
    reviewAssignments.every(a => a.ruleId === "injury-questionable-practice")) {
    args.skaterProposals?.add(args.row);
    return {
      reviewItemId: args.row.id, sourceTweetId: args.row.tweet_id, sourceUrl: source.sourceUrl, tweetUrl: source.sourceUrl,
      sourceLabel: source.sourceLabel, sourceAccount: source.sourceAccount, teamId: args.row.team_id, teamAbbreviation: args.row.team_abbreviation,
      category: "NEWS UPDATE", subcategory: null, headline: "News update", blurb, cardStatus: "published",
      observedAt: args.row.source_created_at, publishedAt: nowIso, playerAssignments: [], reviewAssignments,
      metadata: { ...tweetNewsItemMetadata(args.row), skaterAvailabilityV1: notes,
        automation: { source: "tweet_news_phrase_dictionary", generatedAt: nowIso, primaryRuleId: "skater-update", autoPublish: true } },
    };
  }
  if (!primaryAssignment || !hasRule) return null;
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
  const claimInterpretation = publicClaimInterpretation(args.row.metadata);
  const timedAbsence = Array.isArray(claimInterpretation?.events)
    && claimInterpretation.events.some(event => event?.kind === "injury" && event.timeline?.purpose === "absence" && event.timeline.unit);
  const shouldPublish =
    (!context.roster?.clubFromFullNames || context.manualAssignments.length > 0 ||
      (args.skaterProposals !== undefined && isLineCombinationCategory(primaryAssignment.category) && clubConfirmedByReporter(args.row, context.roster, source.sourceUrl,
        args.players, primaryAssignment.subcategory, verifiedUnits, nowIso))) &&
    !(context.roster?.proseNamesakeInitials?.length && !context.manualAssignments.length) &&
    (!(timedAbsence || context.mixed) || Boolean(source.sourceUrl) || context.manualAssignments.length > 0) &&
    (!tweetPipelineFlags().interpretation || tweetPipelineFlags().publishing) &&
    (!primaryAssignment.requiredEvidence.includes("player") || primaryAssignment.playerIds.length > 0) &&
    (!primaryAssignment.requiredEvidence.includes("goalie") || primaryAssignment.playerIds.length > 0) &&
    primaryAssignment.autoPublish &&
    primaryAssignment.confidence === "auto" &&
    hasRequiredEvidence(primaryAssignment.requiredEvidence, context.evidence);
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
  // Lineup links come from the rows the display validator accepts for this card's own source, and only from the kind
  // of unit the card presents. A subject named in an admitted clause keeps his own link; he is never made a slot.
  if (isLineCombinationCategory(primaryAssignment.category) && context.roster?.publishedAt && !context.manualAssignments.length) {
    const snapshot = newsLineupFromReviewRow(args.row, context.roster, source.sourceUrl);
    const shown = snapshot ? validatedNewsLineupRows(snapshot, args.row.team_id, source.sourceUrl?.match(/\/status(?:es)?\/(\d+)/)?.[1] ?? null) : null;
    const kinds = primaryAssignment.subcategory === "POWER PLAY" ? ["pp"] : ["forward", "defense", "goalie"];
    const situation: Record<string, string> = { forward: "es_forward", defense: "es_defense", goalie: "goalie", pp: "pp" };
    const units = (snapshot?.interpretation.units ?? []) as Array<{ complete?: boolean; situation?: string; players?: Array<{ playerId: number; name: string }> }>;
    for (const visible of shown?.rows ?? []) {
      if (!kinds.includes(visible.kind) || visible.partial || visible.players.some(name => !name)) continue;
      const unit = units.find(candidate => candidate.complete && candidate.situation === situation[visible.kind]
        && candidate.players?.length === visible.players.length && candidate.players.every((slot, index) => slot.name === visible.players[index]));
      for (const slot of unit?.players ?? []) {
        const player = context.matchedPlayers.find(candidate => candidate.id === slot.playerId && candidate.team_id === args.row.team_id);
        if (player && !playerAssignments.some(assigned => assigned.playerId === player.id)) {
          playerAssignments.push({ playerId: player.id, playerName: player.fullName, teamId: player.team_id });
        }
      }
    }
  }
  if (context.scratches.length && context.roster?.publishedAt) {
    const interpretation = args.row.metadata?.retainedInterpretation as Partial<TweetInterpretation> | undefined;
    for (const event of interpretation?.events ?? []) {
      const span = event.claimAnchor?.subjectSpan;
      if (event.kind !== "participation" || event.state !== "projected" || !span || event.observation || event.reviewReason
        || event.times?.observation !== context.roster.publishedAt || context.roster.reviewSpans.some(r => r.start < span.end && span.start < r.end)
        || reportedLineupExpectation(context.text, span.start, span.end)?.status !== "expected_in_lineup") continue;
      const player = context.roster.players.find(p => p.id === event.playerId && p.team_id === event.teamId && p.fullName === span.text);
      if (player && !playerAssignments.some(p => p.playerId === player.id))
        playerAssignments.push({ playerId: player.id, playerName: player.fullName, teamId: player.team_id });
    }
  }
  for (const move of context.moves) {
    if (!playerAssignments.some(p => p.playerId === move.playerId))
      playerAssignments.push({ playerId: move.playerId, playerName: move.playerName, teamId: move.teamId });
  }
  const retained = args.row.metadata?.retainedInterpretation as Partial<TweetInterpretation> | undefined;
  const inGamePP = !context.manualAssignments.length && args.row.review_status === "pending"
    && primaryAssignment.ruleId === "line-combination-power-play" && retained?.lineContext?.phase === "in_game";
  const reportedPP = (inGamePP || args.row.metadata?.retainedGameId === null && retained?.context === "unknown")
    && retained?.units?.some(unit => unit.situation === "pp" && unit.explicitNumber && unit.complete);
  const entries = !context.manualAssignments.length && context.roster?.publishedAt ? datedSkaterEntries(context.text, retained?.events,
    args.row.team_id, context.roster.publishedAt, context.roster.players, context.roster.reviewSpans) : [];
  for (const entry of entries) {
    if (!playerAssignments.some(p => p.playerId === entry.playerId)) playerAssignments.push({ playerId: entry.playerId,
      playerName: entry.playerName, teamId: args.row.team_id });
  }
  const metadata: Record<string, unknown> = {
    ...tweetNewsItemMetadata(args.row),
    automation: {
      source: "tweet_news_phrase_dictionary",
      generatedAt: nowIso,
      primaryRuleId: primaryAssignment.ruleId,
      ...(context.moves.length || paired || context.scratches.length || entries.length || reportedPP ? { rosterReportAssignments: reviewAssignments } : {}),
      phraseMatches: context.phraseMatches,
      evidence: context.evidence,
      autoPublish: shouldPublish,
    },
  };
  if (shouldPublish && notes.length && notes.every(note => tentative(note.cue)
    || playerAssignments.some(p => p.playerId === note.playerId))) metadata.skaterAvailabilityV1 = notes;
  if (shouldPublish && !context.manualAssignments.length && (context.roster?.clubFromFullNames || metadata.skaterAvailabilityV1)) {
    args.skaterProposals?.add(args.row);
  }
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
  // This draft makes no claim and is never published. A receipt player links when the credited text names him outside
  // the spans under review; a name that only the receipt carries does not.
  const roster = context.roster;
  const named = roster ? [roster.reviewSpans.reduce((text, span) => text.slice(0, span.start) + " ".repeat(span.end - span.start) + text.slice(span.end), roster.text)] : null;
  const players = (context.mixed ? context.matchedPlayers.filter(p => context.moves.some(m => m.playerId === p.id)) : context.matchedPlayers)
    .filter(player => !named || namedInAdmittedPassage(player, named, roster!.players, sourceSlottedPlayers(args.row, roster!)));
  const matchedPlayerAssignments = players.map((player) => ({
    playerId: player.id,
    playerName: player.fullName,
    teamId: player.team_id,
  }));
  const suggestion = context.mixed ? null : suggestTweetNewsDraft({
    text: context.text, teamId: args.row.team_id, filterStatus: args.row.parser_filter_status,
    classification: args.row.parser_classification, sourceHandle: args.row.source_handle,
    interpretation: args.row.metadata?.retainedInterpretation as Partial<TweetInterpretation> | undefined,
    players: context.matchedPlayers.map((player) => ({ id: player.id, fullName: player.fullName, team_id: player.team_id, position: player.position ?? null })),
  });
  const playerAssignments = suggestion
    ? suggestion.players.map((player) => ({ ...player, teamId: args.row.team_id })) : matchedPlayerAssignments;
  const category = suggestion?.category ?? "OTHER";
  const subcategory = suggestion?.subcategory ?? "AMBIGUOUS";
  const metadata: Record<string, unknown> = {
    ...tweetNewsItemMetadata(args.row),
    automation: {
      source: "tweet_news_phrase_dictionary",
      generatedAt: nowIso,
      ambiguityReason,
      dictionaryGap: !context.mixed && !suggestion,
      ...(suggestion ? { draftRuleId: suggestion.ruleId } : {}),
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
    headline: suggestion ? buildNewsFeedHeadline({
      playerNames: suggestion.players.map((player) => player.playerName), category, subcategory,
      teamAbbreviation: args.row.team_abbreviation,
    }) : buildAmbiguousHeadline({
      row: args.row,
      playerNames: matchedPlayerAssignments.map((player) => player.playerName),
    }),
    blurb,
    category,
    subcategory,
    cardStatus: "draft",
    observedAt: args.row.source_created_at,
    publishedAt: null,
    playerAssignments,
    reviewAssignments: [],
    metadata,
  };
}
