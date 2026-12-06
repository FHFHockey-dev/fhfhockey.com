import { readGoalieStartDay, readWeekdayGoalieMatchup } from "./tweetGoalieStartDate";
import { resolveTweetRosterIdentity } from "./tweetNameLexicon";
import { lineupReturnCaveat, reportedLineupExpectation } from "./lineupReturnEvidence";
import { gameAbsenceFields, reportedGameAbsence, reportedAbsenceDate } from "./reportedGameAbsence";
import { reportedAbsenceDuration } from "./tweetAbsenceDuration";
import { bilingualAbsenceBulletin, translatedAbsencePredicate } from "./bilingualAbsenceBulletin";
import { directGoalieMatchupStart, firstOffMatchupStart, reportedGoalieStart, continuedStartingNod, qualifyWarmupNetListing, goalieReportTeamId, reportedGoalieObservationConfirmation } from "./reportedGoalieStart";
import { directSkaterEntry, playingTonightSubjects, currentStarterHeading, reportedLineupOmission, withoutLineupOmission } from "./reportedLineupEntry";
import type { TweetInitialsEvidence } from "./tweetInterpretation";
import type { TweetRosterScopedName } from "./tweetNameInference";
import { teamsInfo } from "lib/teamsInfo";
import { identityMentionPresent, surnameReadsAsPhrase } from "./tweetInterpretation";
import { reportedGameTimeDecision } from "./reportedGameTimeDecision";
import { isNonPlayerNameUse } from "./playerNameInProse";
import { groupedAliasReviewEnabled } from "./aliasReview/flags";
import { normalizeIdentityName, type PlayerIdentity, type PlayerIdentityResolution } from "./playerIdentity";

export type InjuryEventState = "new_injury" | "ongoing" | "setback" | "possible_return" | "confirmed_return" | "unknown";
export type InjuryTimeline = {
  approximate?: boolean;
  estimate?: number;
  purpose: "return" | "reassessment" | "absence" | "unknown";
  minimum: number | null;
  maximum: number | null;
  unit: "days" | "weeks" | "months" | null;
  targetDate: string | null;
  text: string;
};
export type TweetPlayerEvent = {
  playerId: number;
  playerName: string;
  teamId?: number | null;
  kind: "injury" | "goalie" | "participation";
  state: InjuryEventState | "projected" | "likely" | "confirmed" | "ruled_out" | "observed" | "will_play" | "game_time_decision";
  evidence: { start: number; end: number; text: string; offsetBasis?: "unsanitized_source" };
  /** Compatibility anchor for evidence that previously omitted a governing qualifier. */
  legacyEvidenceStart?: number;
  translatedEvidence?: { start: number; end: number; text: string };
  claimAnchor?: { subjectSpan: { start: number; end: number; text: string }; predicateSpan: { start: number; end: number; text: string } };
  goalieRole?: "starter" | "backup";
  goalieSubstitution?: "entered" | "left";
  goalieNamedBackupPair?: true;
  goalieObservationContinuation?: true;
  goalieClubMatchup?: true;
  effectiveDate?: string | null;
  /** Literal relative day. Calendar resolution requires original time and dated membership. */
  availabilityScope?: "game" | "unspecified";
  observation?: "warmup" | "first_off" | "practice";
  reviewReason?: "conflicting_claims" | "conflicting_history";
  modality?: "tentative" | "negated" | "affirmative" | "observation";
  resolutionBasis?: Extract<PlayerIdentityResolution, { status: "matched" }>["basis"];
  uniqueInitials?: TweetInitialsEvidence;
  times?: { observation: string | null; reference: string | null; applicability: "unresolved" };
  timeline: InjuryTimeline | null;
  timelines: InjuryTimeline[];
  availability: "out" | "available" | "uncertain" | "unknown";
};

function isQuestionedClaim(text: string): boolean {
  return /\?(?=\s|["'’”)]|$)/.test(text);
}
const TENTATIVE_AVAILABILITY = /\b(if|could|may|might|possibly|expected|expect|would|gtd|hopeful|hopes?|should|think|speculation|speculates?|hypothetical|assuming|not confirmed|no decision|undecided|questionable|not (?:yet |been )?ruled out|hasn.t been ruled out|not out|game.time decision|day.to.day|too early to (?:tell|know))\b/i;

/** A standalone declaration. A clipped clause must not lose a condition, date, or attribution. */
function hasDirectStartAnnouncement(source: string, start: number, end: number): boolean {
  if (!/^[ \t]+will get the start(?: in (?:net|goal))?[.!]?(?:\s+#[\p{L}\d_]+)*\s*$/iu.test(source.slice(end))) return false;
  const before = source.slice(0, start);
  const surname = source.slice(start, end).trim().split(/\s+/u).at(-1)!;
  if (identityMentionPresent(before, surname)) return false;
  const prefix = before.split(/[.!?;\n]/u).at(-1)!.trim();
  if (prefix && !/^(?:#[\p{L}\d_]+\s*)+$/u.test(prefix)) return false;
  // A team sheet or conditional heading can govern subsequent lines. A later correction
  // can invalidate even a grammatically complete sentence.
  return !/\b(?:practice|warmups?|projected|hypothetical|prediction|suppos(?:e|ing)|tomorrow|yesterday|previous|last (?:game|night)|correction|corrected|retract\w*|disregard|instead|unless|if|rumou?r|unconfirmed|false|incorrect)\b|[“”"]/iu.test(source)
    && !/[:?]\s*$/u.test(before);
}

export function injuryAvailability(text: string): TweetPlayerEvent["availability"] {
  if (isQuestionedClaim(text)) return "uncertain";
  if (lineupReturnCaveat(text) === "tentative") return "uncertain";
  if (TENTATIVE_AVAILABILITY.test(text)) return "uncertain";
  const availabilityText = text.replace(/\b(?:not|no longer)\s+(?:(?:currently|listed)\s+)?on (?:ir|ltir|injured reserve)\b/gi, "");
  if (/\b(will not play|won['’]t play|not available|ruled out|remains out|still out|out tonight|out (?:for )?(?:a minimum of |at least )?(?:the (?:rest of (?:the )?)?season|\d+|one|two|three|four|weeks?|months?|tonight|tomorrow)|will not return to (?:tonight.s|the) game|(?:placed )?on (?:ir|ltir|injured reserve))\b/i.test(availabilityText)) return "out";
  if (classifyInjuryEvent(availabilityText) === "confirmed_return") return "available";
  return "unknown";
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
export function extractInjuryTimeline(text: string, publishedAt: string | null): InjuryTimeline | null {
  const range = text.match(/\b(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve))?\s*(days?|weeks?|months?)\b/i);
  const relative = text.match(/\b(tomorrow|tonight|today)\b/i);
  const weekday = text.match(/\b(?:(next|last)\s+)?(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/i);
  const vague = text.match(/\b(day.to.day|week.to.week|indefinitely|indefinite|next week|next month|rest of (?:the )?season|after (?:the )?break)\b/i);
  if (!range && !relative && !weekday && !vague) return null;
  const number = (value: string) => NUMBER_WORDS[value.toLowerCase()] ?? Number(value);
  const timeIndex = range?.index ?? relative?.index ?? weekday?.index ?? vague?.index ?? 0;
  const leadIn = text.slice(0, timeIndex).split(/[.;]|\band\b/i).at(-1) ?? text;
  const purpose = /re[ -]?evaluat|reassess|check[ -]?up/i.test(leadIn) ? "reassessment" : /\breturn|back in|will play|available/i.test(leadIn) ? "return" : /\b(out|miss|sidelined|will not play|won['’]t play)\b/i.test(leadIn) ? "absence" : "unknown";
  let targetDate: string | null = null;
  if ((relative || weekday) && publishedAt && Number.isFinite(Date.parse(publishedAt))) {
    const eastern = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(publishedAt));
    const date = new Date(`${eastern}T12:00:00Z`);
    if (relative?.[1]?.toLowerCase() === "tomorrow") date.setUTCDate(date.getUTCDate() + 1);
    if (weekday && !relative) {
      const target = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(weekday[2]!.toLowerCase());
      let delta = (target - date.getUTCDay() + 7) % 7;
      if (weekday[1]?.toLowerCase() === "last") delta -= 7;
      if (weekday[1]?.toLowerCase() === "next" && delta === 0) delta = 7;
      date.setUTCDate(date.getUTCDate() + delta);
    }
    targetDate = date.toISOString().slice(0, 10);
  }
  return { purpose, minimum: range ? number(range[1]!) : null, maximum: range && !/\b(minimum(?: of)?|at least)\s*$/i.test(text.slice(0, range.index)) ? number(range[2] ?? range[1]!) : null,
    unit: range ? `${range[3]!.toLowerCase().replace(/s$/, "")}s` as InjuryTimeline["unit"] : null,
    targetDate, text: range?.[0] ?? relative?.[0] ?? weekday?.[0] ?? vague![0] };
}

export function classifyInjuryEvent(text: string, previous?: "injured" | "healthy"): InjuryEventState {
  if (isQuestionedClaim(text)) return "unknown";
  const caveat = lineupReturnCaveat(text);
  if (caveat === "unknown_timeline") return "unknown";
  const negatedReturn = /\b(?:not|never|isn't|isn’t|won't|will not|cannot|can't)\b[^.;\n]{0,35}\b(?:return\w*|play\w*|available|cleared|healthy|ready|back in)\b/i.test(text);
  if (/\b(?:no|not|without) (?:a )?(?:new )?(?:injury|injured|setback)\b/i.test(text)) return "unknown";
  if (/\b(setback|re[ -]?injur|aggravat)/i.test(text)) return "setback";
  if (!negatedReturn && caveat === "tentative") return "possible_return";
  if (!negatedReturn && /\b(could|might|may|hopes?|hopeful|should|think|not confirmed|no decision|undecided|targeting|expected|possible|close|if)\b[^.;\n]{0,65}\b(return|play|available|back)\b/i.test(text)) return "possible_return";
  if (!negatedReturn && TENTATIVE_AVAILABILITY.test(text) && /\b(return\w*|play\w*|available|back|fully healthy)\b/i.test(text)) return "possible_return";
  if (!negatedReturn && /\b(will play|will return|returns? (?:tonight|to the lineup)|back in the lineup|cleared to play|available tonight|good to go)\b/i.test(text)) return "confirmed_return";
  if (!negatedReturn && /\bfully healthy\b.{0,80}\bready (?:to go )?for (?:training )?camp\b/i.test(text) && !TENTATIVE_AVAILABILITY.test(text)) return "confirmed_return";
  if (/\b(still out|remains out|(?:still )?day[ -]to[ -]day|continues? (?:to|rehab)|recovering|recovery)\b/i.test(text)) return "ongoing";
  if (negatedReturn || /\b(injur\w*|out (?:tonight|tomorrow|(?:for )?(?:the (?:rest of (?:the )?)?season|\d+))|sidelined|ruled out|surgery|day.to.day|week.to.week)\b/i.test(text)) {
    if (previous === "injured") return "ongoing";
    if ((previous === "healthy" && /\b(injur\w*|surgery|setback)\b/i.test(text)) || /\b(suffered|sustained|left (?:the )?(?:game|practice)|new injury)\b/i.test(text)) return "new_injury";
  }
  return "unknown";
}

export function extractInjuryTimelines(text: string, publishedAt: string | null): InjuryTimeline[] {
  return text.replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\./gi, "$1").split(/(?<!\d)\.|\.(?!\d)|;|\s+(?:and|but)\s+/i).map((clause) => extractInjuryTimeline(clause, publishedAt))
    .filter((timeline): timeline is InjuryTimeline => timeline != null);
}

function injuryEffectiveDate(text: string, publishedAt: string | null): string | null {
  const match = text.match(/\bretroactive to (Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/i);
  if (!match) return null;
  const year = match[3] ? Number(match[3]) : publishedAt && Number.isFinite(Date.parse(publishedAt)) ? Number(publishedAt.slice(0, 4)) : null;
  if (year == null) return null;
  const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(match[1]!.slice(0, 3).toLowerCase());
  const date = new Date(Date.UTC(year, month, Number(match[2])));
  return date.getUTCMonth() === month && date.getUTCDate() === Number(match[2]) ? date.toISOString().slice(0, 10) : null;
}

const GOALIE_SLOT_AFTER = /^\s*(?:(?:is|will be)\s+)?(?:in (?:net|goal)|(?:will |to )?start(?:s|ing)?\s+(?:in (?:net|goal)|tonight|today|tomorrow|vs\.?|against)\b|gets? the (?:start|nod)|(?:is\s+)?(?:the\s+)?(?:starter|backup)\b|backs? (?:him|her|them) up)/i;
const GOALIE_SLOT_BEFORE = /\b(?:in (?:net|goal)|starting goal(?:ie|tender)|starter|backup|goalies?)\s*(?:for [^:\n]{1,25})?\s*[:\-–—]?\s*$/i;

/** Some retained readings gave a warmup lead a starter role even though the reporter only described the skate. */
export function readGoalieWarmup(event: TweetPlayerEvent, source: string): TweetPlayerEvent {
  if (event?.kind !== "goalie" || event.observation !== "warmup" || event.modality !== "observation" ||
    !(event.state === "projected" && event.goalieRole === "starter" || event.state === "observed" && !event.goalieRole) ||
    typeof event.playerName !== "string" || typeof event.evidence?.text !== "string") return event;
  const excerpt = event.evidence.text;
  if (event.state === "projected" && (event.claimAnchor || /\b(?:starts?|starting|starter|in (?:net|goal)|gets? the nod)\b/iu.test(excerpt))) return event;
  const at = source.indexOf(excerpt);
  const lead = /^(.+?) (?:(?:leads?|led) (?:the )?(?:team|@\w+|[\p{Lu}][\p{L}’'-]*(?: [\p{Lu}][\p{L}’'-]*){0,3}) out|is out) for warm[- ]?ups?(?: (?:in|at) (?:the )?[\p{Lu}][\p{L}’'-]*(?: [\p{Lu}][\p{L}’'-]*)*)?[.!]?$/u.exec(excerpt);
  const observed = lead && [event.playerName, event.playerName.split(" ").at(-1)].includes(lead[1]) &&
    at >= 0 && /^(?:RT @\w+:\s*)?$/iu.test(source.slice(0, at).trimStart()) && !/\b(?:correction|retracted|disregard)\b/iu.test(source);
  const { goalieRole: _role, ...observation } = event;
  return { ...observation, state: observed ? "observed" : "unknown" };
}

type ResolvedGoalieMention = { player: PlayerIdentity; start: number; end: number; basis: string };

/** A period change gives each goalie a participation observation under the same source sentence. */
function periodGoalieChange(text: string, mentions: ResolvedGoalieMention[]) {
  const [incoming, outgoing] = mentions;
  if (!incoming || !outgoing || incoming.basis !== "full_name" || outgoing.basis !== "full_name"
    || incoming.player.position !== "G" || outgoing.player.position !== "G" || !incoming.player.teamId
    || incoming.player.teamId !== outgoing.player.teamId || incoming.player.playerId === outgoing.player.playerId) return null;
  const lead = text.slice(0, incoming.start);
  const prefix = /^(?:RT @\w+:\s*)?(?:(#\w+)\s+)?(?:G\s+)?$/iu.exec(lead);
  if (!prefix || (prefix[1] && goalieReportTeamId(prefix[1]) !== incoming.player.teamId)
    || !/^\s+(?:has replaced|replaces)\s+$/iu.test(text.slice(incoming.end, outgoing.start))) return null;
  const period = /^\s+to start the (?:second|third|2nd|3rd) period(?:\.|$)/iu.exec(text.slice(outgoing.end));
  if (!period) return null;
  const end = outgoing.end + period[0].length;
  const rest = text.slice(end).trim();
  if (rest) {
    // Allow a separate shot-count recap about the departing goalie.
    const surname = outgoing.player.lastName;
    if (!rest.startsWith(surname + " ") || !/^allowed (?:\d+|one|two|three|four|five|six|seven|eight|nine) goals? on \d+ (?:SOG|shots) in the (?:first|second)\.?$/iu.test(rest.slice(surname.length + 1))) return null;
  }
  return { incoming, outgoing, evidence: { start: incoming.start, end, text: text.slice(incoming.start, end) } };
}

export function extractTweetPlayerEvents(args: {
  text: string; players: PlayerIdentity[]; publishedAt: string | null;
  publicationRoster?: boolean;
  verifiedGoalieRepost?: boolean;
  verifiedFirstOffDate?: string | null;
  priorStatus?: Map<number, "injured" | "healthy">;
  reviewSpans?: readonly { start: number; end: number }[];
  uniqueInitials?: readonly TweetInitialsEvidence[];
  scopedNames?: readonly TweetRosterScopedName[];
  reviewedAliases?: readonly TweetRosterScopedName[];
  includeClaimAnchors?: boolean;
  claimAware?: boolean;
  /** Both team ids of the game the post is bound to; without them "vs" never shares a goalie predicate. */
  gameTeamIds?: readonly number[];
  /** Use each named side's existing game binding when the report itself has two club tags. */
  creditedGameIds?: ReadonlyMap<number, number>;
}): TweetPlayerEvent[] {
  const bulletin = bilingualAbsenceBulletin(args.text);
  // Preserve legacy report/event payloads while the new compatibility lane is off.
  const claimAware = args.claimAware ?? args.includeClaimAnchors ?? (process.env.TWEET_CLAIMS_MODE === "shadow");
  const grouped = groupedAliasReviewEnabled();
  // Retain source offsets while matching accent/punctuation variants.
  let normalizedText = "", sourceOffset = 0;
  const sourcePositions: number[] = [];
  for (const character of args.text) {
    const normalized = character === "." ? "" : /\s|[‐‑–—−-]/u.test(character) ? " " : normalizeIdentityName(character);
    if (!(normalized === " " && normalizedText.endsWith(" "))) {
      normalizedText += normalized;
      for (let index = 0; index < normalized.length; index++) sourcePositions.push(sourceOffset);
    }
    sourceOffset += character.length;
  }
  const mentions: Array<{ player: PlayerIdentity; start: number; end: number; basis: Extract<PlayerIdentityResolution, { status: "matched" }>["basis"]; reviewedAlias?: true }> = [];
  const unresolvedMentions = [...(args.reviewSpans ?? [])];
  for (const player of args.players) {
    for (const name of [player.fullName, ...(player.aliases ?? []), player.lastName]) {
      if (!identityMentionPresent(args.text, name)) continue;
      const resolution = resolveTweetRosterIdentity(name, args.players);
      const escaped = normalizeIdentityName(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const pattern = new RegExp(`(?<![\\p{L}])${escaped}(?![\\p{L}])`, "giu");
      for (const match of normalizedText.matchAll(pattern)) {
        const start = sourcePositions[match.index!]!;
        const end = (sourcePositions[match.index! + match[0].length - 1] ?? start) + 1;
        if (args.reviewSpans?.some((span) => start >= span.start && end <= span.end)) continue;
        // A lower-case noun inside prose is not evidence of a surname subject.
        const rawMention = args.text.slice(start, end);
        if (!/\s/.test(name) && rawMention === rawMention.toLocaleLowerCase() && /\p{L}/u.test(rawMention)) continue;
        if (isNonPlayerNameUse(rawMention, args.text.slice(end), args.text.slice(0, start))
          || (name === player.lastName && surnameReadsAsPhrase(name, args.text.slice(end), args.text.slice(0, start)))) continue;
        // A shared name directly tied to the net is the namesake who plays goal.
        const exact = args.scopedNames?.find(hit => hit.start === start && hit.end === end && hit.rawName === rawMention);
        if (exact && (exact.playerId !== player.playerId || exact.teamId !== player.teamId)) continue;
        // A different occurrence of this spelling can still be in review, including an opponent's.
        const slotted = exact ? resolveTweetRosterIdentity(name, [{ ...player, reviewOnlyNames: undefined }], exact.teamId)
          : resolution.status === "ambiguous" && (GOALIE_SLOT_AFTER.test(args.text.slice(end, end + 40)) || GOALIE_SLOT_BEFORE.test(args.text.slice(Math.max(0, start - 40), start)))
            ? resolveTweetRosterIdentity(name, args.players, undefined, "goalie") : resolution;
        if (slotted.status !== "matched") {
          unresolvedMentions.push({ start, end });
          continue;
        }
        if (slotted.player.playerId !== player.playerId) continue;
        if (!mentions.some((entry) => entry.player.playerId === player.playerId && start >= entry.start && start < entry.end)) mentions.push({ player, start, end, basis: slotted.basis });
      }
    }
  }
  // Reusable group rules may supply a spelling absent from the roster lexicon.
  // Keep their exact admitted spans separate from ordinary name/inference matching.
  const reviewed = grouped && args.publishedAt && Number.isFinite(Date.parse(args.publishedAt)) ? args.reviewedAliases ?? [] : [];
  for (const alias of reviewed) {
    const { start, end, rawName, playerId, teamId } = alias;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > args.text.length
      || args.text.slice(start, end) !== rawName) continue;
    const before = args.text.slice(0, start), after = args.text.slice(end);
    if (/[\p{L}\p{N}\p{M}'’\-]$/u.test(before) || /^[\p{L}\p{N}\p{M}'’\-]/u.test(after)
      || isNonPlayerNameUse(rawName, after, before)) continue;
    if (reviewed.some(other => other.start < end && start < other.end
      && (other.start !== start || other.end !== end || other.playerId !== playerId || other.teamId !== teamId))) continue;
    if (args.reviewSpans?.some(span => span.start < end && start < span.end && (span.start !== start || span.end !== end))) continue;
    const matching = args.players.filter(player => player.playerId === playerId && player.teamId === teamId);
    if (matching.length !== 1) continue;
    const overlaps = mentions.filter(span => span.start < end && start < span.end);
    if (overlaps.length) {
      const exact = overlaps.find(span => span.start === start && span.end === end && span.player === matching[0]);
      if (exact && overlaps.every(span => span.player === exact.player)) exact.reviewedAlias = true;
      continue;
    }
    mentions.push({ player: matching[0]!, start, end, basis: "alias", reviewedAlias: true });
  }
  // Full-name spans take precedence over contained aliases/surnames, including
  // aliases belonging to a different player.
  const contained = mentions.filter((mention) => mentions.some((other) => other !== mention && other.start <= mention.start && other.end >= mention.end && other.end - other.start > mention.end - mention.start));
  for (const mention of contained) mentions.splice(mentions.indexOf(mention), 1);
  mentions.sort((a, b) => a.start - b.start);
  const unresolvedStarts = unresolvedMentions.filter((unresolved) => !mentions.some((mention) => unresolved.start >= mention.start && unresolved.end <= mention.end)).map((mention) => mention.start);
  // A complete weekday statement may follow a repeated full-name heading. The heading has no claim of its own.
  const lastMention = mentions.at(-1);
  const weekdayHeading = mentions.length === 2 ? mentions[0] : undefined;
  const soloGoalie = claimAware && !unresolvedStarts.length && lastMention?.player.position === "G"
    && (mentions.length === 1 ? !args.text.slice(0, lastMention.start).trim()
      : weekdayHeading?.start === 0 && weekdayHeading.basis === "full_name" && weekdayHeading.player.playerId === lastMention.player.playerId
        && args.text.slice(weekdayHeading.end, lastMention.start) === ": Goalie Start: ");
  const weekdayMatchup = soloGoalie
    ? readWeekdayGoalieMatchup(args.text.slice(lastMention.end), args.publishedAt, lastMention.player.teamId, args.gameTeamIds) : null;
  const heading = /returns for the first time since/iu.test(args.text) ? currentStarterHeading(args.text) : null;
  const headingGoalie = heading && mentions.find(m => m.player.position === "G" && m.player.fullName === heading.subject
    && m.end <= heading.end && m.basis === "full_name");
  const goalieChange = !unresolvedStarts.length && args.publishedAt && Number.isFinite(Date.parse(args.publishedAt))
    ? periodGoalieChange(args.text, mentions) : null;
  const extracted = mentions.flatMap(({ player, start, end: mentionEnd, basis, reviewedAlias }, index): TweetPlayerEvent[] => {
    const includeClaimAnchors = args.includeClaimAnchors || reviewedAlias;
    const groupedClaim = grouped && (claimAware || reviewedAlias);
    if (bulletin && translatedAbsencePredicate.test(args.text.slice(mentionEnd))
      && !bulletin.reports.some(report => report.start === start && report.end === mentionEnd)) return [];
    if (weekdayMatchup && mentions[index] === weekdayHeading) return [];
    // Anatomical notes can qualify a shared claim; a parenthetical predicate cannot.
    const between = (left: number, right: number) => args.text.slice(mentions[left]!.end, mentions[right]!.start);
    const listJoined = (left: number, right: number) => /^(?:[ \t]|,|&|\band\b)+$/i.test(between(left, right)
      .replace(/\(\s*(?:(?:upper|lower)[ -]body|(?:(?:left|right)[ -])?(?:ankle|arm|back|foot|hand|hip|knee|leg|shoulder|wrist))(?:[ -]injury)?\s*\)/gi, "")
      .replace(/\b(?:forward|defenseman|defenceman|goaltender)\b/gi, ""));
    const vsJoined = (left: number, right: number) => /^\s*(?:vs\.?|versus)\s*$/i.test(between(left, right));
    const joined = (left: number, right: number) => listJoined(left, right) || vsJoined(left, right);
    // "A vs B in goal" names both starters only when A and B are the whole group, one goalie per side of the bound game.
    const opposingSides = (a: PlayerIdentity, b: PlayerIdentity) => args.gameTeamIds?.length === 2 && a.teamId != null && b.teamId != null
      && a.teamId !== b.teamId && args.gameTeamIds.includes(a.teamId) && args.gameTeamIds.includes(b.teamId);
    const goalieMatchup = (left: number, right: number) => vsJoined(left, right)
      && mentions[left]!.player.position === "G" && mentions[right]!.player.position === "G" && opposingSides(mentions[left]!.player, mentions[right]!.player)
      && !(left > 0 && joined(left - 1, left)) && !(right + 1 < mentions.length && joined(right, right + 1));
    const coordinated = (left: number, right: number) => goalieMatchup(left, right) || listJoined(left, right);
    let first = index, last = index;
    while (first > 0 && coordinated(first - 1, first)) first--;
    while (last + 1 < mentions.length && coordinated(last, last + 1)) last++;
    start = mentions[first]!.start;
    mentionEnd = mentions[last]!.end;
    const nextMention = Math.min(mentions[last + 1]?.start ?? args.text.length, ...unresolvedStarts.filter((position) => position >= mentionEnd));
    const previousEnd = mentions[first - 1]?.end ?? 0;
    const prefix = args.text.slice(previousEnd, start);
    const clausePrefix = prefix.split(/[.;\n]|\b(?:and|but|while|whereas)\b/i).at(-1) ?? "";
    const legacyPrefixQualified = /\b(too early to (?:tell|know)|hopeful|hopes?|expected|expect|would|should|could|might|may|if|think|speculation|speculates?|hypothetical|assuming|not confirmed|did not confirm|confirmed|starting goalie|starting goaltender|starter)\b/i.test(clausePrefix);
    const hopedForReturn = groupedClaim ? clausePrefix.match(/\bhoping\b/i) : null;
    const newQualifier = claimAware ? clausePrefix.match(/\b(without|don.t see|do not see|not optimistic)\b/i) : null;
    const preservesReturnHedge = lineupReturnCaveat(args.text.slice(mentionEnd, nextMention).split(/[.!?;\n]/, 1)[0]!, clausePrefix) === "tentative";
    const injuredReplacement = /\b(?:draws?|comes?) (?:back )?into the line[ -]?up for the injured\s*$/i.test(clausePrefix)
      ? clausePrefix.match(/\binjured(?=\s*$)/i) : null;
    const firstOffStart = args.verifiedFirstOffDate && args.publicationRoster && basis === "full_name" && player.position === "G" && first === last
      ? firstOffMatchupStart(args.text, start, mentionEnd) : null;
    const credit = (claimAware || args.publicationRoster) && player.position === "G" && first === last
      ? firstOffStart ?? reportedGoalieStart(args.text, start, mentionEnd) ?? (args.publicationRoster && basis === "full_name"
        ? directGoalieMatchupStart(args.text, start, mentionEnd, args.verifiedGoalieRepost === true) : null) : null;
    const creditedGame = credit?.teamId != null ? args.creditedGameIds?.get(credit.teamId) : null;
    const sides = args.gameTeamIds ?? (creditedGame != null && args.creditedGameIds
      ? [...args.creditedGameIds].filter(([, game]) => game === creditedGame).map(([id]) => id) : []);
    const creditedMatchup = credit?.teamId != null && credit.teamId === player.teamId && credit.opponentId != null && credit.opponentId !== player.teamId
      && sides.length === 2 && sides.includes(credit.opponentId) && sides.includes(credit.teamId);
    // A coach confirming a start against a named opponent cannot supply even a
    // projected starter for a different or unverified matchup.
    if (credit?.teamId != null && credit.opponentId != null && !creditedMatchup) return [];
    const startingNod = player.position === "G" && first === last && basis === "full_name" && player.teamId
      && args.publishedAt && Number.isFinite(Date.parse(args.publishedAt)) && args.creditedGameIds?.get(player.teamId)
      ? continuedStartingNod(args.text, start, mentionEnd, player.teamId) : null;
    const evidenceStart = startingNod ? startingNod.evidence.start : creditedMatchup ? credit.evidence.start : legacyPrefixQualified || hopedForReturn || preservesReturnHedge ? start - clausePrefix.length
      : injuredReplacement ? start - clausePrefix.length + injuredReplacement.index!
      : newQualifier ? start - clausePrefix.length + newQualifier.index! : start;
    // A sentence boundary also stops evidence before an unresolved subject.
    const remainder = args.text.slice(mentionEnd, nextMention);
    const sentenceBoundary = [...remainder.matchAll(/[.!?](?:\s+(?!(?:org|the organization|no decision)\b)|$)|[;\n]/gi)]
      .find((match) => !(match[0].startsWith(".") && /\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)$/i.test(remainder.slice(0, match.index))))?.index ?? -1;
    // An unrecognized proper name or pronoun after a conjunction cannot lend its predicate to this subject.
    const subjectBoundary = remainder.search(/\b(?:[Aa][Nn][Dd]|[Bb][Uu][Tt]|[Ww][Hh][Ii][Ll][Ee]|[Ww][Hh][Ee][Rr][Ee][Aa][Ss])\s+(?=[\p{Lu}]|he\b|she\b|they\b|his\b|her\b|their\b)/u);
    const delimitedSubjectBoundary = remainder.search(/(?:[,–—]|\b(?:and|but|while|whereas)\b)\s+(?!(?:org|the organization|no decision)\b)(?=(?:[\p{L}'’.-]+\s+){1,4}(?:will|won't|is|was|remains|could|may|might|should)\b)/iu);
    // The adjective in "draws into the lineup for the injured B" belongs to B, even when B is unresolved.
    const replacementBoundary = /\b(?:draws?|comes?) (?:back )?into the line[ -]?up for the injured\b/i.test(remainder)
      ? remainder.search(/\s+for the injured\b/i) : -1;
    const boundaries = [replacementBoundary, sentenceBoundary < 0 ? -1 : sentenceBoundary + 1, subjectBoundary, delimitedSubjectBoundary].filter((position) => position >= 0);
    const boundary = boundaries.length ? Math.min(...boundaries) : -1;
    const startReading = player.position === "G" && basis === "full_name" && first === last && !unresolvedStarts.length
      && args.publishedAt && Number.isFinite(Date.parse(args.publishedAt))
      ? reportedGoalieObservationConfirmation(args.text, { start, end: mentionEnd, text: args.text.slice(start, mentionEnd) }, player.teamId, args.publishedAt, args.gameTeamIds) : null;
    // A dated away observation can preserve an authored reading even before game binding.
    const continuation = args.gameTeamIds?.length === 2 || startReading?.printedWeekday ? startReading : null;
    const end = startingNod ? startingNod.evidence.end : creditedMatchup ? credit.evidence.end : weekdayMatchup ? mentionEnd + weekdayMatchup.length
      : continuation ? continuation.evidence.end : boundary < 0 ? nextMention : mentionEnd + boundary;
    const text = args.text.slice(evidenceStart, end).trimEnd();
    const evidence = { start: evidenceStart, end: evidenceStart + text.length, text };
    const tentativeOpener = claimAware && /\bnot optimistic\b/i.test(text) && /\b(?:able to play|play)\b/i.test(text);
    const events: TweetPlayerEvent[] = [];
    if (goalieChange && (mentions[index] === goalieChange.incoming || mentions[index] === goalieChange.outgoing)) {
      events.push({ playerId: player.playerId, playerName: player.fullName, kind: "participation", state: "observed",
        goalieSubstitution: mentions[index] === goalieChange.incoming ? "entered" : "left", modality: "observation",
        evidence: goalieChange.evidence, timeline: null, timelines: [], availability: "unknown" });
    }
    const periodStart = /^\s+(?:to |will )?starts? (?:the )?(?:second|third|2nd|3rd) (?:period|frame)\b/iu.test(args.text.slice(mentionEnd));
    const observation = continuation || creditedMatchup && firstOffStart ? undefined : /\bfirst (?:goalie|goaltender) off|\bfirst off\b/i.test(text) ? "first_off" as const
      : /\bleads?\b[^.;\n]*\bout(?: for warmups)?\b|\bout for warmups\b/i.test(text) ? "warmup" as const : undefined;
    if (player.position === "G" && !periodStart && (continuation || observation || (/\b(starts?|starting|starter|in net|in goal|backs? (?:him|her|them) up|backup|gets the nod|first off)\b/i.test(text) || (/\bconfirmed\b/i.test(text) && !/\b(injur\w*|out|surgery|return\w*)\b/i.test(text))))) {
      const suffix = args.text.slice(mentions[last]!.end, evidence.end);
      // Team annotations and status glyphs can separate a name from an explicit predicate.
      const teamTag = /^\s*\(([A-Z]{2,3})\)\s*(?:✅\s*)?/.exec(suffix);
      const predicate = teamTag && player.teamId != null && teamsInfo[teamTag[1]!]?.id === player.teamId
        ? suffix.slice(teamTag[0].length) : suffix.replace(/^\s*\(\s*/, "");
      const scheduledStart = /\b(?:will start|starts?)\s+(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b(?:\s+@\s*([A-Za-z]{2,3})\b)?/i.exec(predicate);
      const publication = scheduledStart && args.publishedAt ? new Date(args.publishedAt) : null;
      const wrongDay = !weekdayMatchup && scheduledStart && (!publication || !Number.isFinite(publication.getTime())
        || publication.toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long" }).toLowerCase() !== scheduledStart[1]!.toLowerCase());
      const opponent = scheduledStart?.[2] ? teamsInfo[scheduledStart[2].toUpperCase()]?.id : null;
      const wrongMatchup = scheduledStart?.[2] && (!opponent || opponent === player.teamId
        || !player.teamId || !args.gameTeamIds?.includes(opponent) || !args.gameTeamIds.includes(player.teamId));
      const historical = /\b(yesterday|last (?:night|game|season|week)|this season)\b/i.test(text)
        && !/\b(tonight|today|tomorrow|this (?:afternoon|evening))\b/i.test(text);
      const directAnnouncement = claimAware && first === last && hasDirectStartAnnouncement(args.text, start, mentionEnd);
      const affirmative = Boolean(startingNod || creditedMatchup || continuation || weekdayMatchup || directAnnouncement) || /\b(confirmed|starting goal(?:ie|tender))\b/i.test(clausePrefix)
        || /^\s*(?:(?:will|to)\s+start\b|(?:(?:is|will be)\s+)?(?:starting|(?:the\s+)?starter|in (?:net|goal))\b|gets? the (?:start|nod)\b|backs? (?:him|her|them) up\b|(?:is\s+)?(?:the\s+)?backup\b|confirmed\b|starts?(?:\s+in (?:net|goal)\b|\s+(?:tonight|today|tomorrow|this (?:afternoon|evening))\b|(?=\s*(?:[.!?]|$))))/i.test(predicate);
      const subject = mentions[index]!;
      const explicitDay = first === last ? readGoalieStartDay(args.text,
        { start: subject.start, end: subject.end, text: args.text.slice(subject.start, subject.end) }, evidence, args.publishedAt, player.teamId) : null;
      const state = observation || historical || wrongDay || wrongMatchup || /\b(practice|morning skate|camp)\b/i.test(text) || isQuestionedClaim(text) || TENTATIVE_AVAILABILITY.test(text) ? "projected"
        : /\b(did(?:n.t| not) confirm|projected)\b/i.test(text) ? "projected"
        : /\b(will not|won't|not (?:the )?(?:starting|starter|in (?:net|goal))|ruled out)\b/i.test(text) ? "ruled_out"
        : /\b(likely|probable|first off)\b/i.test(text) ? "likely" : affirmative || explicitDay?.date ? "confirmed" : "projected";
      events.push({ playerId: player.playerId, playerName: player.fullName, kind: "goalie", state,
        ...(continuation ? { goalieObservationContinuation: true as const } : {}),
        ...(startingNod ? { claimAnchor: {
          subjectSpan: { start, end: mentionEnd, text: args.text.slice(start, mentionEnd) }, predicateSpan: startingNod.predicate,
        } } : {}), ...((creditedMatchup || continuation) && (includeClaimAnchors || firstOffStart) ? { claimAnchor: {
          subjectSpan: { start, end: mentionEnd, text: args.text.slice(start, mentionEnd) }, predicateSpan: continuation?.predicate ?? credit!.predicate,
        } } : {}), ...(firstOffStart ? { effectiveDate: args.verifiedFirstOffDate } : {}), ...(scheduledStart && !wrongDay && !wrongMatchup && publication
        ? { effectiveDate: weekdayMatchup?.date ?? publication.toLocaleDateString("en-CA", { timeZone: "America/New_York" }) } : {}), goalieRole: /\b(backs? (?:him|her|them) up|backup)\b/i.test(text) ? "backup" : "starter", observation, evidence, timeline: null, timelines: [], availability: state === "ruled_out" ? "out" : "unknown" });
    }
    const hasInjuryContext = events.length === 0 || /\b(injur\w*|surgery|recover\w*|re[ -]?evaluat\w*|setback)\b/i.test(text) || args.priorStatus?.get(player.playerId) === "injured";
    const absence = first === last && args.publishedAt && Number.isFinite(Date.parse(args.publishedAt))
      ? reportedAbsenceDuration(args.text, start, mentionEnd) : null;
    const continued = absence && "irContinuation" in absence && absence.irContinuation && basis === "full_name"
      && absence.predicate.end <= nextMention && args.text.slice(evidence.end, absence.predicate.start).trim() === "He";
    const missed = first === last && basis === "full_name" && start === evidenceStart && player.teamId && args.gameTeamIds?.length === 2
      && args.gameTeamIds.includes(player.teamId) ? reportedGameAbsence(args.text, start, mentionEnd) : null;
    const missedDate = missed && missed.relative !== "tomorrow" && (!missed.venueClubId || args.gameTeamIds?.includes(missed.venueClubId))
      && (!missed.opponentId || (missed.opponentId !== player.teamId
      && args.gameTeamIds?.includes(missed.opponentId))) ? reportedAbsenceDate(args.publishedAt, player.teamId ?? null, missed.relative) : null;
    const decision = claimAware && first === last && player.teamId && args.publishedAt
      ? reportedGameTimeDecision(args.text, start, mentionEnd) : null;
    const expectation = !preservesReturnHedge && first === last ? reportedLineupExpectation(args.text, start, mentionEnd) : null;
    const entry = basis === "full_name" && player.position && player.position !== "G" && args.publishedAt
      ? directSkaterEntry(args.text, player.fullName, player.teamId) : null;
    const omission = first === last && player.position !== "G" && player.teamId && args.publishedAt
      ? reportedLineupOmission(args.text, start, mentionEnd) : null;
    // These phrases name roster transactions. Keep the original evidence available for any separate medical statement.
    const medicalText = withoutLineupOmission(text)
      .replace(/\binjury[ -]conditioning (?:loan|assignment)\b/gi, "")
      .replace(/\bactivated from (?:the )?(?:injured reserve|IR)\b(?=\s+and (?:loaned|assigned|sent)\b)/gi, "");
    const hopedForAvailability = hopedForReturn && /^\s+(?:can |will )?(?:play|return|be back)\b/i.test(args.text.slice(mentionEnd, evidence.end));
    if (omission) {
      events.push({ playerId: player.playerId, playerName: player.fullName, kind: "participation",
        state: omission.tentative ? "unknown" : "ruled_out", availability: omission.tentative ? "uncertain" : "out",
        modality: omission.tentative ? "tentative" : "affirmative", availabilityScope: omission.tonight ? "game" : "unspecified",
        evidence: omission.evidence, claimAnchor: { subjectSpan: omission.subjectSpan, predicateSpan: omission.predicateSpan },
        timeline: null, timelines: [] });
    } else if (first === last && basis === "full_name" && player.position !== "G" && player.teamId && args.publishedAt
      && heading && headingGoalie && headingGoalie.player.teamId === player.teamId && start >= heading.end
      && !args.text.slice(heading.end, start).trim()
      && /^\s+returns for the first time since (?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.? (?:[1-9]|[12]\d|3[01])\.(?=\s|$)/iu.test(args.text.slice(mentionEnd))
      && !/\b(?:practice return|correction|corrected|disregard|hypothetical|tomorrow)\b|\?/iu.test(args.text)) {
      events.push({ playerId: player.playerId, playerName: player.fullName, kind: "participation", state: "will_play",
        modality: "affirmative", availability: "available", availabilityScope: "unspecified", evidence, timeline: null, timelines: [] });
    } else if (entry && entry.subjectSpan.start === start && entry.subjectSpan.end === mentionEnd) {
      if (args.publicationRoster) events.push({ playerId: player.playerId, playerName: player.fullName, kind: "participation", state: "will_play", availabilityScope: "game",
        modality: "affirmative", availability: "available", timeline: null, timelines: [], evidence: entry.evidence,
        claimAnchor: { subjectSpan: entry.subjectSpan, predicateSpan: entry.predicateSpan } });
    } else if (expectation) {
      const { status, evidence, subjectSpan, predicateSpan } = expectation;
      events.push({ playerId: player.playerId, playerName: player.fullName,
        kind: status === "possible_return" ? "injury" : "participation", state: status === "possible_return" ? "possible_return" : "projected",
        modality: "tentative", availability: "uncertain", timeline: null, timelines: [], evidence, claimAnchor: { subjectSpan, predicateSpan } });
    } else if (decision) {
      events.push({ playerId: player.playerId, playerName: player.fullName, kind: "participation", state: "game_time_decision",
        modality: "tentative", availability: "uncertain", availabilityScope: "unspecified", timeline: null, timelines: [],
        evidence: decision.evidence, claimAnchor: { subjectSpan: decision.subjectSpan, predicateSpan: decision.predicateSpan } });
    } else if (missed && missedDate && missed.predicate.end <= evidence.end) {
      events.push({ playerId: player.playerId, playerName: player.fullName, kind: "injury", evidence,
        ...gameAbsenceFields(missed, missedDate, { start, end: mentionEnd, text: args.text.slice(start, mentionEnd) }) });
    } else if (absence && (continued || (player.teamId && absence.predicate.end <= evidence.end))) {
      const sameNight = continued && player.teamId ? extractInjuryTimelines(text, args.publishedAt).filter(t => t.text === "tonight") : [];
      events.push({ playerId: player.playerId, playerName: player.fullName, kind: "injury", state: "unknown",
        modality: absence.tentative ? "tentative" : "affirmative", availability: absence.tentative ? "uncertain" : "out",
        evidence: { start, end: absence.predicate.end, text: args.text.slice(start, absence.predicate.end) },
        claimAnchor: { subjectSpan: { start, end: mentionEnd, text: args.text.slice(start, mentionEnd) }, predicateSpan: absence.predicate },
        timeline: absence.timeline, timelines: [absence.timeline, ...sameNight],
        ...(sameNight.length ? { times: { observation: args.publishedAt, reference: sameNight[0]!.targetDate, applicability: "unresolved" } } : {}) });
    } else if (/^\s+will play tonight for\b/i.test(args.text.slice(mentionEnd, evidence.end))) {
      const lineStart = args.text.lastIndexOf("\n", start - 1) + 1;
      const newline = args.text.indexOf("\n", start);
      const line = args.text.slice(lineStart, newline < 0 ? args.text.length : newline).trim();
      const subjects = playingTonightSubjects(line, player.teamId);
      if (player.teamId && args.gameTeamIds?.length === 2 && args.gameTeamIds.includes(player.teamId)
        && args.publishedAt && Number.isFinite(Date.parse(args.publishedAt)) && line === text && evidenceStart === start
        && !/\b(?:if|unless|previous|yesterday|hypothetical|projected|correction|disregard|retracted)\b|[?“”"]/iu.test(args.text)
        && subjects.length === last - first + 1 && mentions.slice(first, last + 1).every((subject, i) =>
          subject.player.teamId === player.teamId && subjects[i] === args.text.slice(subject.start, subject.end))) {
        events.push({ playerId: player.playerId, playerName: player.fullName, kind: "participation", state: "will_play",
          availabilityScope: "game", availability: "available", modality: "affirmative", evidence, timeline: null, timelines: [] });
      }
    } else if (hasInjuryContext && (tentativeOpener || hopedForAvailability || injuryAvailability(medicalText) === "out" || /\b(injur\w*|return\w*|(?:remains|still) out|out (?:tonight|tomorrow|(?:for )?(?:the (?:rest of (?:the )?)?season|\d+))|will play|suit up|will not play|won['’]t play|surgery|re[ -]?evaluat\w*|setback|available|fully healthy|recover\w*|day[ -]to[ -]day|placed on (?:ir|ltir))\b/i.test(medicalText))) events.push({ playerId: player.playerId, playerName: player.fullName, kind: "injury", state: tentativeOpener ? "unknown" : hopedForAvailability ? "possible_return" : classifyInjuryEvent(medicalText, args.priorStatus?.get(player.playerId)), evidence,
      timeline: extractInjuryTimeline(text, args.publishedAt), timelines: extractInjuryTimelines(text, args.publishedAt), availability: tentativeOpener || hopedForAvailability ? "uncertain" : injuryAvailability(medicalText) });
    if (/\b(?:took|taking) rushes\b/i.test(text)) events.push({ playerId: player.playerId, playerName: player.fullName,
      kind: "participation", state: "observed", observation: "practice", evidence, timeline: null, timelines: [], availability: /\b(no decision|undecided)\b/i.test(text) ? "uncertain" : "unknown" });
    if (((claimAware && /\bwithout\b|\b(?:don.t|do not) see\b/i.test(text)) || /\b(?:is|was|did|does)\s+not\s+(?:on|take|participate)|\bnot\s+(?:on the ice|practicing|skating)\b/i.test(text))
      && /\b(?:ice|practice|skate|skating|rushes|drills|out there)\b/i.test(text)) {
      events.push({ playerId: player.playerId, playerName: player.fullName, kind: "participation", state: "observed", evidence,
        ...( /\b(?:practice|practicing|morning skate|rushes|drills)\b/i.test(text)
          || (claimAware && /\b(?:practice|morning skate)\b/i.test(args.text)) ? { observation: "practice" as const } : {}),
        modality: "negated", timeline: null, timelines: [], availability: "unknown" });
    }
    for (const event of events) {
      if (includeClaimAnchors && !event.claimAnchor) {
        const subject = mentions[index]!;
        const suffixText = args.text.slice(mentionEnd, evidence.end);
        const tentativeReturn = groupedClaim && event.kind === "injury" && event.state === "possible_return" ? suffixText.match(/\b(?:(?:may|could|might) (?:return|play|be back))\b/i) : null;
        const suffixPredicate = tentativeReturn ?? suffixText.match(/\b(?:will not play|won.t play|will play|able to play|starts?|starting|starter|in net|in goal|gets? the nod|took rushes|taking rushes|out|available|fully healthy|first (?:goalie )?off|not on the ice|injur\w*)\b/i);
        const prefixPredicate = newQualifier ?? injuredReplacement ?? (event.state === "possible_return" ? hopedForReturn : null) ?? clausePrefix.match(/\b(?:confirmed|starting goalie|starting goaltender|starter)\b/i);
        const predicateStart = newQualifier ? start - clausePrefix.length + newQualifier.index!
          : suffixPredicate ? mentionEnd + suffixPredicate.index! : prefixPredicate ? start - clausePrefix.length + prefixPredicate.index! : null;
        const predicateText = newQualifier?.[0] ?? suffixPredicate?.[0] ?? prefixPredicate?.[0];
        if (predicateStart != null && predicateText) event.claimAnchor = {
          subjectSpan: { start: subject.start, end: subject.end, text: args.text.slice(subject.start, subject.end) },
          predicateSpan: { start: predicateStart, end: predicateStart + predicateText.length, text: predicateText },
        };
      }
      if (evidenceStart < start && !legacyPrefixQualified && (newQualifier || preservesReturnHedge)) event.legacyEvidenceStart = start;
      if (event.kind === "injury") {
        event.effectiveDate ??= injuryEffectiveDate(text, args.publishedAt);
        event.availabilityScope ??= /\bwill not return to (?:tonight.s|the) game\b/i.test(text) ? "game" : "unspecified";
      }
      event.teamId = player.teamId;
      event.modality ??= event.observation ? "observation" : /\b(not|isn.t|won.t|cannot|can.t|never)\b/i.test(text) ? "negated"
        : event.state === "possible_return" || event.state === "projected" || event.availability === "uncertain" ? "tentative" : "affirmative";
      event.resolutionBasis = basis;
      const initials = args.uniqueInitials?.find(hit => hit.playerId === player.playerId && hit.teamId === player.teamId
        && hit.start === start && hit.end === mentionEnd && args.text.slice(start, mentionEnd) === hit.text);
      if (initials) event.uniqueInitials = initials;
      event.times ??= { observation: args.publishedAt, reference: event.timeline?.targetDate ?? null, applicability: "unresolved" };
    }
    return events.map(event => qualifyWarmupNetListing(event, args.text));
  });
  for (const playerId of new Set(extracted.map((event) => event.playerId))) {
    const claims = extracted.filter((event) => event.playerId === playerId && (event.kind === "injury" || (event.kind === "participation" && (event.state === "will_play" || event.state === "ruled_out"))));
    const relativeDate = (event: TweetPlayerEvent) => {
      const markers = [...event.evidence.text.matchAll(/\b(today|tonight|tomorrow|yesterday)\b/gi)].map((match) => /today|tonight/i.test(match[1]!) ? "current" : match[1]!.toLowerCase());
      return new Set(markers).size === 1 ? markers[0] : undefined;
    };
    const conflicting = claims.filter((event) => claims.some((other) => event !== other &&
      ((event.availability === "out" && other.availability === "available") || (event.availability === "available" && other.availability === "out")) &&
      (!relativeDate(event) || !relativeDate(other) || relativeDate(event) === relativeDate(other))));
    for (const event of conflicting) {
      event.availability = "uncertain"; event.state = "unknown"; event.reviewReason = "conflicting_claims";
    }
  }
  return extracted.map(event => readGoalieWarmup(event, args.text));
}
