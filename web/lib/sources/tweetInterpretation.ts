import type { ReportedLineupRows } from "./reportedDefensePair";
import { reportedWarmupMatchup } from "./reportedWarmupMatchup";
import { isNonPlayerNameUse } from "./playerNameInProse";
import { resolveTweetRosterIdentity } from "./tweetNameLexicon";
import type { TweetPlayerEvent } from "./tweetPlayerEvents";
import { heldPlaces, isPrintedRow, unreadPlaces, type ReadRow, type UnreadRow } from "./tweetUnreadRows";
import { breakIdentityTie, normalizeIdentityName, positionSlotRole, type PlayerIdentity, type PlayerSlotRole } from "./playerIdentity";

export const TWEET_INTERPRETATION_VERSION = "2026-11-26.1";
export type TweetInitialsEvidence = EvidenceSpan & { playerId: number; teamId: number };
export type EvidenceSpan = { start: number; end: number; text: string };
export type TweetUnit = {
  situation: "es_forward" | "es_defense" | "pp" | "pk" | "goalie" | "scratch" | "injury";
  number: number | null;
  explicitNumber: boolean;
  players: Array<{ playerId: number; name: string }>;
  evidence: EvidenceSpan[];
  group: string | null;
  complete: boolean;
  /** An aggregator's status marker on the line itself: DFO/GameDay ✅ = confirmed, 🅿️ = projected. */
  sourceMarker?: { certainty: "confirmed" | "projected"; evidence: EvidenceSpan };
  /**
   * "pipe_pair": a goalie slot read from an "A | B" line. It records who was listed, for display only. It is not a
   * starter/backup order, so shared goalie fields (Lines goalie_1/goalie_2) never take it.
   */
  listing?: "pipe_pair";
};
/** Where the tweet's claims apply (Lines plan decision 4). In-game is a phase of a game claim, never practice. */
export type TweetLineContext = "warmup" | "game" | "practice" | "projected";
export type TweetContextSignal = EvidenceSpan & { signal: "in_game" | "warmup" | "practice" | "projected" | "game" };
export type TweetLineContextReading = {
  context: TweetLineContext | null;
  phase: "in_game" | "pregame" | "unknown";
  /** Every matched cue, including the ones that lost to a higher-precedence cue. */
  evidence: TweetContextSignal[];
};
/**
 * A partial or change-only report. Only what the text states is kept: the players moving in or out and a unit
 * number when one is written. The rest of the unit, a line number or a displaced player's destination is never
 * filled in; names that do not resolve stay in `unresolved` (and in the interpretation's `unresolved`).
 */
export type TweetUnitChange = {
  kind: "pp_replace" | "in_for" | "lineup_in_out" | "draws_in" | "draws_out";
  scope: "partial" | "change_only";
  situation: "pp" | "lineup";
  number: number | null;
  explicitNumber: boolean;
  numberEvidence: EvidenceSpan | null;
  playersIn: Array<{ playerId: number; name: string; evidence: EvidenceSpan }>;
  playersOut: Array<{ playerId: number; name: string; evidence: EvidenceSpan }>;
  unresolved: Array<EvidenceSpan & { side: "in" | "out"; reason: "missing_player" | "ambiguous"; candidates: number[] }>;
  evidence: EvidenceSpan;
};
type ClubGoalieGraphic = {
  alt: string;
  attachmentKnownAt: string;
  shadowReceiptId: string;
  queueReceiptId: string;
  originalId: string;
  scheduledStart: string;
};

export type TweetInterpretation = {
  clubGoalieGraphic?: ClubGoalieGraphic;
  reportedGoalieDates?: import("./tweetGoalieStartDate").ReportedGoalieStart[];
  reportedScratches?: import("./reportedScratch").ReportedScratch[];
  version: string;
  rosterRevision?: string;
  identityContext?: { basis: "current_membership" | "publication_roster"; sourcePublishedAt: string | null; eventRosterRevision: string; uniqueInitials?: TweetInitialsEvidence[] };
  formation?: { forwards: 11; defense: 7 };
  units: TweetUnit[];
  excludedUnits?: TweetUnit[];
  events?: TweetPlayerEvent[];
  relationships?: Array<{
    kind: "substitution" | "swap" | "continuity" | "alternatives";
    playerIds: number[];
    subjects?: Array<EvidenceSpan & { playerId: number | null; candidates: number[] }>;
    situation: "pp" | null;
    number: number | null;
    certainty: "reported" | "projected";
    evidence: EvidenceSpan;
    reviewReason: "incomplete_replacement" | "unresolved_reference" | "ambiguous_identity";
  }>;
  unresolved: Array<EvidenceSpan & { reason: "missing_player" | "ambiguous" | "invalid_extraction"; number?: number | null; situation?: TweetUnit["situation"] | null; candidates?: number[]; listing?: TweetUnit["listing"]; goalieStarterHold?: "identity" | "conflict" }>;
  /**
   * Printed lines and pairs that could not be read, by number. Separate from `unresolved`, which drives name review and News checks.
   * A null number is a row that may be a pair or may be extras.
   */
  unreadRows?: UnreadRow[];
  changes?: TweetUnitChange[];
  /** Legacy binding context: only "game" lets a capture bind to a scheduled game. */
  context: "camp" | "practice" | "game" | "unknown";
  lineContext?: TweetLineContextReading;
  certainty: "projected" | "confirmed" | "reported";
};

export function tweetPipelineFlags() {
  return {
    interpretation: process.env.TWEET_PIPELINE_INTERPRETATION_ENABLED === "true",
    publishing: process.env.TWEET_PIPELINE_INTERPRETATION_ENABLED === "true" && process.env.TWEET_PIPELINE_PUBLISHING_ENABLED === "true",
  };
}

const PROSE = /\b(?:news|gm|president|montreal|montréal|nashville|edmonton|colorado|los angeles|utah|vegas|toronto|islanders|all|star|so not|babes)\b/i;

type EvenStrengthRow = "es_forward" | "es_defense";

export function playerPositionRole(player: Pick<PlayerIdentity, "position">): EvenStrengthRow | "goalie" | null {
  return positionSlotRole(player.position);
}

function resolveRowIdentity(rawName: string, roster: PlayerIdentity[], row?: PlayerSlotRole | null): ReturnType<typeof resolveTweetRosterIdentity> {
  const key = normalizeIdentityName(rawName);
  const surnames = [...new Map(roster.filter((player) => normalizeIdentityName(player.lastName) === key)
    .map((player) => [player.playerId, player])).values()];
  if (surnames.length > 1) {
    // A bare surname alias must not outrank another player's surname. Row position, then the
    // latest official roster, disambiguates only when every candidate has the same known team.
    const fit = breakIdentityTie(surnames, row);
    return fit ? resolveTweetRosterIdentity(rawName, [fit]) : { status: "ambiguous", candidates: surnames };
  }
  // Full names and initials shared by two players are settled by the slot too.
  return resolveTweetRosterIdentity(rawName, roster, undefined, row);
}

/**
 * A name hold applies only to the cells of a row that are themselves in review. `base` is the offset of the row text in
 * the post and `spans` are the occurrences in review. A cell of the same spelling outside those spans is read without the hold.
 */
export type RowHold = { base: number; spans: ReadonlyArray<{ start: number; end: number }> };

/** Find a unique complete segmentation, retaining original offsets and compound names. */
export function segmentPlayerRow(text: string, roster: PlayerIdentity[], row?: PlayerSlotRole | null, hold?: RowHold): Array<EvidenceSpan & { player: PlayerIdentity }> | null {
  const solutions: Array<Array<EvidenceSpan & { player: PlayerIdentity }>> = [];
  const unheld = hold ? roster.map(player => "reviewOnlyNames" in player ? { ...player, reviewOnlyNames: undefined } : player) : roster;
  const disputed = (start: number, end: number) => !hold
    || hold.spans.some(span => span.start < hold.base + end && hold.base + start < span.end);
  const visit = (offset: number, hits: Array<EvidenceSpan & { player: PlayerIdentity }>) => {
    if (solutions.length > 1 || hits.length > 6) return;
    const separator = text.slice(offset).match(/^[\s,;/\\•–—−-]+/u)?.[0] ?? "";
    const start = offset + separator.length;
    if (start === text.length) { if (hits.length) solutions.push(hits); return; }
    for (let end = text.length; end > start; end--) {
      if (end < text.length && !/[\s,;/\\•–—−-]/u.test(text[end]!)) continue;
      const raw = text.slice(start, end).trimEnd();
      if (!raw || raw.length > 70) continue;
      const result = resolveRowIdentity(raw, disputed(start, start + raw.length) ? roster : unheld, row);
      if (result.status !== "matched" || hits.some((hit) => hit.player.playerId === result.player.playerId)) continue;
      visit(start + raw.length, [...hits, { start, end: start + raw.length, text: raw, player: result.player }]);
    }
  };
  if (text.length <= 200) visit(0, []);
  const unique = new Map(solutions.map((hits) => [hits.map((hit) => hit.player.playerId).join(","), hits]));
  return unique.size === 1 ? [...unique.values()][0]! : null;
}

/** One reviewed spelling may fill a forward row whose two other printed cells already resolve. */
function prospectiveForwardCells(line: string, roster: PlayerIdentity[], forwardRoster: PlayerIdentity[], hold?: RowHold): ReturnType<typeof segmentPlayerRow> {
  const hits = segmentPlayerRow(line, forwardRoster, "es_forward", hold);
  if (hits?.length !== 3 || hits.some(hit => playerPositionRole(hit.player) !== "es_forward")) return null;
  const ordinary = hits.map(hit => resolveRowIdentity(hit.text, roster, "es_forward"));
  return ordinary.some(identity => identity.status === "missing_player")
    && ordinary.filter((identity, i) => identity.status === "matched" && identity.player.playerId === hits[i]!.player.playerId).length === 2
    ? hits : null;
}

const PERIOD = String.raw`(?:1st|2nd|3rd|first|second|third)`;

/** "Working with" a formation today identifies the personnel but supplies no game or session. */
export function fiveForwardWorkHeading(text: string) {
  const first = text.split("\n", 1)[0]!.replace(/^RT @[\w]{1,15}:\s*/i, "").trim();
  return /^\s*PP\s*[12]\b/im.test(text)
    ? /^([\w .'-]+?) working with a 5-forward power play on the top unit today\.?$/i.exec(first) : null;
}

/** A named penalty followed immediately by the reported numbered personnel. The spans address the original text. */
export function reportedPowerPlayPenalty(text: string) {
  if (!/^\s*PP\s*[12]\s*(?::|\bis\b)/im.test(text)) return null;
  const lines = [...text.matchAll(/[^\r\n]+/g)].filter(line => line[0].trim());
  const firstUnit = lines.findIndex(line => /^\s*PP\s*[12]\s*(?::|\bis\b)/i.test(line[0]));
  if (firstUnit < 1 || firstUnit > 2 || !lines.slice(firstUnit).every(line => /^\s*PP\s*[12]\s*(?::|\bis\b)/i.test(line[0]))) return null;
  if (firstUnit === 2 && !/^\s*\d+\s*[-–]\s*\d+\s+#/.test(lines[0]![0])) return null;
  if (/\b(?:if|would|could|may|might|maybe|possibly|likely|expected|projected|practice|warmups?|yesterday|last|previous|earlier|tomorrow|replay|recap|postgame|final|correction|instead|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b|[?“”"]/i.test(text)) return null;
  const narrative = lines[firstUnit - 1]!;
  const penalty = narrative[0].match(/^\s*(?:RT\s+@[\w]+:\s*)?(((?:[\p{Lu}][\p{L}\p{M}.'’–-]*\s+){1,4})(?:to the box for|gets the call for|was called for)\s+(?:hooking|high[- ]sticking|slashing|holding))\b/u);
  if (!penalty) return null;
  const start = narrative.index + penalty[0].indexOf(penalty[1]!);
  return { start, end: start + penalty[1]!.length, text: penalty[1]!, player: penalty[2]!.trim(), firstUnitStart: lines[firstUnit]!.index };
}
// "now" is deliberately absent: it marks a change, not when the change happened.
const CONTEXT_CUES: Array<{ signal: TweetContextSignal["signal"]; pattern: RegExp }> = [
  { signal: "practice", pattern: /\b(?:practices?|practiced|practicing|morning skate|optional skate|training camp|camp groups?|practice groups?|split squad)\b/gi },
  { signal: "in_game", pattern: new RegExp(String.raw`\b(?:in|during|to start|start of|end of|after|since|through|late in|early in|midway through)\s+(?:the\s+)?${PERIOD}(?:\s+(?:period|frame|intermission))?\b(?!\s+(?:unit|line|pair|power|pp|pk|group|wave|round|game|time|straight|year|season|half|overall|pick|week|day|month|line\w*))`, "gi") },
  { signal: "in_game", pattern: new RegExp(String.raw`\b${PERIOD}\s+(?:period|intermission)\b|\b(?:first|1st|second|2nd)\s+intermission\b|\bshifts? of the ${PERIOD}\b|\bin (?:ot|overtime)\b`, "gi") },
  { signal: "in_game", pattern: /\b(?:during|mid|in)[- ](?:the )?(?:game|tonight'?s game)\b|\bin[- ]game\b|\b(?:has|have) been reunited\b|\b(?:left|leaves|exited) (?:the|tonight'?s) game\b|\b(?:will not|won't|did not|didn't|not)\s+return(?:ing)?\s+(?:to|for|in)\s+(?:tonight'?s game|the game|the (?:1st|2nd|3rd|first|second|third|rest))/gi },
  { signal: "warmup", pattern: /\bwarm[- ]?ups?\b|\bfirst (?:goalie|goaltender|netminder) off\b|\bleads? (?:the \S+ )?(?:out|onto the ice|into the ice)\b/gi },
  { signal: "projected", pattern: /\bprojected\b|\bprojections?\b|\bexpected (?:lines|lineup|line combinations)\b|\b(?:our|my) guess\b|\blikely lineup\b/gi },
  { signal: "game", pattern: /\btonight\b|\bgame ?day\b|\bvs\.?(?=\s)|\bagainst\b|\bstarting (?:goalie|goaltender)\b|\bgets? the start\b|\bin (?:net|goal)\b/gi },
];

/**
 * The context of a tweet's claims, with every cue's span. Precedence: practice (never an IGA) > in-game > warmup >
 * projected > game. A cue must be explicit text; a publication time alone never sets a context.
 */
export function detectTweetLineContext(text: string): TweetLineContextReading {
  const evidence: TweetContextSignal[] = [];
  const penalty = reportedPowerPlayPenalty(text);
  if (penalty) evidence.push({ signal: "in_game", start: penalty.start, end: penalty.end, text: penalty.text });
  for (const { signal, pattern } of CONTEXT_CUES) {
    for (const match of text.matchAll(pattern)) evidence.push({ signal, start: match.index!, end: match.index! + match[0].length, text: match[0] });
  }
  evidence.sort((left, right) => left.start - right.start);
  const has = (signal: TweetContextSignal["signal"]) => evidence.some((cue) => cue.signal === signal);
  if (has("practice")) return { context: "practice", phase: "pregame", evidence };
  if (has("in_game")) return { context: "game", phase: "in_game", evidence };
  if (has("warmup")) return { context: "warmup", phase: "pregame", evidence };
  if (has("projected")) return { context: "projected", phase: "pregame", evidence };
  if (has("game")) return { context: "game", phase: "pregame", evidence };
  return { context: null, phase: "unknown", evidence };
}

const PP_PHRASE = String.raw`(?:power[ -]?play|pp|power)(?:\s*(?:unit|play unit|group))?`;
const UNIT_WORD = String.raw`(?:(?:no\.?|number|#)\s*[12]|[12](?:st|nd)?|first|second|top|1st|2nd)`;
const PP_UNIT = new RegExp(String.raw`(?:(?:the|tge|th)\s+)?(?:${UNIT_WORD}\s+)?${PP_PHRASE}(?:\s*[12]\b)?(?:\s+unit)?|(?:(?:the|tge|th)\s+)?(?:${UNIT_WORD})\s+unit|\bpp\s*[12]\b`, "i");
// A name is at most three words; a list joins names with commas, "&" or "and".
const NAME = String.raw`[\p{L}][\p{L}.'’\-]*(?: [\p{L}][\p{L}.'’\-]*){0,2}?`;
const NAME_LIST = String.raw`${NAME}(?:\s*(?:,|&|\band\b)\s*${NAME})*`;
const CHANGE_PATTERNS: Array<{ kind: "pp_replace" | "in_for" | "draws_in" | "draws_out"; pattern: RegExp }> = [
  // "X and Y are now on the No. 2 power play unit for A and B", "X moves to PP2 for A", "X will join the top unit in place of A"
  { kind: "pp_replace", pattern: new RegExp(String.raw`(?<in>${NAME_LIST})\s+(?:(?:are|is|will be|have been|has been)\s+)?(?:now\s+)?(?:on|onto|to|moves? (?:up |down )?to|moving to|joins?|joining|bumped (?:up )?to|promoted to)\s+(?<unit>${PP_UNIT.source})\s+(?:for|in place of|replacing|instead of)\s+(?<out>${NAME_LIST})(?=[.!,;\n]|\s+(?:tonight|today|at|in|on)\b|$)`, "giu") },
  // "X and Y replace A and B (on PP2)"
  { kind: "pp_replace", pattern: new RegExp(String.raw`(?<in>${NAME_LIST})\s+(?:replaces?|replacing|take over for|takes? over for)\s+(?<out>${NAME_LIST})(?:\s+on\s+(?<unit>${PP_UNIT.source}))?(?=[.!,;\n]|\s+(?:tonight|today|at|in)\b|$)`, "giu") },
  // "Jarvis in for Martinook tonight"
  { kind: "in_for", pattern: new RegExp(String.raw`(?<in>${NAME_LIST})\s+(?:(?:is|will be|will slot|slots?|goes|comes|draws|slides|steps)\s+)?(?:back\s+)?in for\s+(?<out>${NAME_LIST})(?=[.!,;\n]|\s*\(|\s+(?:in (?:tonight|today)['’]s game|up front|tonight|today|vs\.?|against|at|on)\b|$)`, "giu") },
  { kind: "draws_in", pattern: new RegExp(String.raw`(?<in>${NAME_LIST})\s+(?:(?<expected>(?:is|are)\s+(?:not\s+)?expected\s+to)\s+|will\s+)?(?:draws?|drawing|comes?|coming|goes|going|slides?)\s+(?:back\s+)?in(?:to)?\s+(?:the\s+)?(?:lineup|line-up)\b`, "giu") },
  { kind: "draws_out", pattern: new RegExp(String.raw`(?<out>${NAME_LIST})\s+(?:will\s+)?(?:draws?|drawing|comes?|coming|goes|going)\s+out\s+of\s+(?:the\s+)?(?:lineup|line-up)\b`, "giu") },
];
const IN_OUT_LINE = /^\s*(IN|OUT)\b\s*[:▲▽△▼⬆⬇↑↓🔼🔽➕➖+\-–—]*\s*(.+?)\s*$/u;
function isInOutRow(line: string): boolean {
  const row = line.match(IN_OUT_LINE);
  return Boolean(row && /[▲▽△▼⬆⬇↑↓🔼🔽➕➖:+\-–—]/u.test(line.slice(0, line.indexOf(row[2]!))));
}

function unitNumberFrom(unit: string | undefined): { number: number | null; match: RegExpMatchArray | null } {
  if (!unit) return { number: null, match: null };
  const match = unit.match(/(?:no\.?|number|#)\s*([12])|\bpp\s*([12])\b|\b(?:unit|play)\s*([12])\b|\b([12])(?:st|nd)?\b|\b(first|top|1st|second|2nd)\b/i);
  if (!match) return { number: null, match: null };
  const word = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "").toLowerCase();
  return { number: ["1", "first", "top", "1st"].includes(word) ? 1 : ["2", "second", "2nd"].includes(word) ? 2 : null, match };
}

/** Resolve a written name list ("Kulich and Krebs") at its offsets; typos stay unresolved, never guessed. */
function resolveNameList(list: string, offset: number, roster: PlayerIdentity[], side: "in" | "out", change: TweetUnitChange) {
  const parts: Array<{ start: number; name: string }> = [];
  let cursor = 0;
  for (const part of list.split(/(\s*(?:,|&|\band\b)\s*)/i)) {
    const name = part.trim();
    if (name && !/^(?:,|&|and)$/i.test(name)) parts.push({ start: cursor + part.indexOf(name), name });
    cursor += part.length;
  }
  parts.forEach(({ start, name }, index) => {
    // The first name of a leading list may carry prose ("said that Kulich"): keep its longest resolving suffix,
    // else only its last word, so review sees the name and not the sentence.
    const words = [...name.matchAll(/\S+/g)];
    const candidates = side === "in" && index === 0 ? words.map((word) => name.slice(word.index!)) : [name];
    for (const candidate of candidates) {
      const resolution = resolveTweetRosterIdentity(candidate, roster);
      if (resolution.status !== "matched") continue;
      const at = offset + start + name.length - candidate.length;
      (side === "in" ? change.playersIn : change.playersOut).push({ playerId: resolution.player.playerId, name: resolution.player.fullName, evidence: { start: at, end: at + candidate.length, text: candidate } });
      return;
    }
    const literal = candidates.length > 1 ? candidates.at(-1)! : name;
    const resolution = resolveTweetRosterIdentity(literal, roster);
    const at = offset + start + name.length - literal.length;
    change.unresolved.push({ start: at, end: at + literal.length, text: literal, side, reason: resolution.status === "ambiguous" ? "ambiguous" : "missing_player",
      candidates: resolution.status === "matched" ? [] : resolution.candidates.map((candidate) => candidate.playerId) });
  });
}

/** Partial and change-only lineup reports: PP swaps, "X in for Y", draws in/out and DFO IN ▲ / OUT ▽ lists. */
export function extractTweetUnitChanges(text: string, roster: PlayerIdentity[], unresolved?: TweetInterpretation["unresolved"]): TweetUnitChange[] {
  const changes: TweetUnitChange[] = [];
  const mentionsPp = /\b(?:power[ -]?play|pp\s*[12]?|power unit)\b/i.test(text);
  const taken: Array<[number, number]> = [];
  for (const { kind, pattern } of CHANGE_PATTERNS) {
    // Prevent a comma-separated list from absorbing names in an earlier sentence. A semicolon
    // already ends the pattern and takes the same space as the printed period, preserving offsets.
    const input = kind === "in_for" ? text.replace(/(?<!\b\p{Lu})(?<!\b\p{Lu}\p{Ll})(?<!\b[Ss]te)(?<!\b[Vv]s)\.(?=\s|$)/gu, ";") : text;
    for (const match of input.matchAll(pattern)) {
      const start = match.index!, end = start + match[0].length;
      if (taken.some(([from, to]) => start < to && end > from)) continue;
      if (kind === "in_for") {
        // A possible or denied swap cannot supply a lineup change. Keep qualifiers on the same statement.
        const predicateAt = start + match[0].toLowerCase().lastIndexOf("in for");
        const boundary = /[!?;\n]/u;
        const lead = input.slice(0, predicateAt).split(boundary).at(-1) ?? "";
        const rest = input.slice(predicateAt);
        const stop = rest.search(boundary);
        const statement = lead + (stop < 0 ? rest : rest.slice(0, stop + 1));
        if (/\b(?:if|unless|might|may|could|would|should|possibly|probably|expected|projected|unlikely|unconfirmed|unclear|denies|denied|not|never|doubt\w*)\b|\?/iu.test(statement)) continue;
      }
      const groups = match.groups ?? {};
      const unitText = groups.unit;
      // "X replaces Y" is a PP change only when the tweet is about the power play; otherwise a lineup change.
      const situation: TweetUnitChange["situation"] = kind === "pp_replace" && (unitText || mentionsPp) ? "pp" : "lineup";
      const { number, match: numberMatch } = unitNumberFrom(unitText);
      const unitOffset = unitText ? start + match[0].indexOf(unitText) : 0;
      const change: TweetUnitChange = {
        kind: kind === "pp_replace" && situation === "lineup" ? "in_for" : kind,
        scope: "partial", situation, number, explicitNumber: number != null,
        numberEvidence: numberMatch ? { start: unitOffset + numberMatch.index!, end: unitOffset + numberMatch.index! + numberMatch[0].length, text: numberMatch[0] } : null,
        playersIn: [], playersOut: [], unresolved: [], evidence: { start, end, text: match[0] },
      };
      if (groups.in) resolveNameList(groups.in, start + match[0].indexOf(groups.in), roster, "in", change);
      if (groups.out) resolveNameList(groups.out, start + match[0].lastIndexOf(groups.out), roster, "out", change);
      if (!change.playersIn.length && !change.playersOut.length && !change.unresolved.length) continue;
      taken.push([start, end]);
      if (groups.expected) {
        // Review an unknown subject, but never apply a projected entry as a lineup change.
        for (const { side: _side, ...issue } of change.unresolved) unresolved?.push({ ...issue, situation: null, number: null });
        continue;
      }
      changes.push(change);
    }
  }
  // DFO "IN ▲ Name" / "OUT ▽ Name" rows: one change-only record per tweet.
  let offset = 0;
  let listed: TweetUnitChange | null = null;
  for (const rawLine of text.split("\n")) {
    const lineStart = offset;
    offset += rawLine.length + 1;
    const row = rawLine.match(IN_OUT_LINE);
    if (!row || !isInOutRow(rawLine)) continue;
    listed ??= { kind: "lineup_in_out", scope: "change_only", situation: "lineup", number: null, explicitNumber: false, numberEvidence: null,
      playersIn: [], playersOut: [], unresolved: [], evidence: { start: lineStart, end: lineStart, text: "" } };
    // A trailing link and a reason are not part of the name: "Josh Anderson (personal) https://x.com/...".
    const name = row[2]!.replace(/(?:\s+(?:https?:\/\/\S+|pic\.twitter\.com\/\S+))+\s*$/iu, "").replace(/\s*\((?:[^)]*)\)\s*$/, "");
    resolveNameList(name, lineStart + rawLine.indexOf(row[2]!), roster, row[1]!.toUpperCase() === "IN" ? "in" : "out", listed);
    listed.evidence.end = lineStart + rawLine.length;
  }
  if (listed) {
    listed.evidence.text = text.slice(listed.evidence.start, listed.evidence.end);
    changes.push(listed);
  }
  return changes.sort((left, right) => left.evidence.start - right.evidence.start);
}

/**
 * Game participation events from lineup changes: in → available, out → out, scoped to the game (so they never
 * feed injury history). Evidence is the change itself, or the player's own row of an IN/OUT list. PP changes are
 * unit moves, not availability, and unresolved names make no event.
 */
export function lineupChangeEvents(text: string, changes: TweetUnitChange[] | undefined): TweetPlayerEvent[] {
  return (changes ?? []).filter((change) => change.situation === "lineup").flatMap((change) =>
    ([["in", change.playersIn], ["out", change.playersOut]] as const).flatMap(([side, players]) => players.map((player): TweetPlayerEvent => {
      let evidence = change.evidence;
      if (change.kind === "lineup_in_out") {
        const start = text.lastIndexOf("\n", player.evidence.start - 1) + 1, newline = text.indexOf("\n", player.evidence.end);
        const row = text.slice(start, newline < 0 ? text.length : newline).trimEnd();
        evidence = { start, end: start + row.length, text: row };
      }
      return { playerId: player.playerId, playerName: player.name, kind: "participation", state: "observed", evidence: { ...evidence },
        availabilityScope: "game", modality: "affirmative", timeline: null, timelines: [], availability: side === "in" ? "available" : "out" };
    })));
}

export const disputedPowerPlayText = /\b(?:correction|corrected|last game|prior game|retract\w*|ignore|instead|previous|yesterday|if|would|might|projected|expected|5[- ](?:on[- ])?3|five[- ]on[- ]three)\b|[?“”"]/i;
export const printedPowerPlayListHeading = /^(pp)[ \t]*([12])[ \t]*(?:\)|--|\(2[ \t]+D\)[ \t]*:)[ \t]*/i;

export function beginsSecondaryRosterBlock(line: string, offset: number): boolean {
  return /^\s*(?:quoted (?:post|tweet)|opponents?\s*:|opponent(?:'s)? (?:lineup|lines)|around the league|elsewhere\s*:)/i.test(line)
    || (offset > 0 && /^\s*RT\s+@/i.test(line));
}

/** "Line 2: Dale - Esker - Fenn", "Pair 1: TBD": the printed number belongs to that row alone. */
const PRINTED_ROW_NUMBER = /^(?:(line)|(?:d[ -]?)?pair(?:ing)?)\s*#?\s*([1-5])\s*[:)–—-]\s*(?=\S)/i;

export function interpretTweetUnits(...args: ReadArguments): TweetInterpretation {
  const reading = readWithUnreadRows(args, true);
  if (!reading.numbered) return reading.result;
  // A printed row number changes how skaters are read, never goalies: their rows come from a reading that passes over the numbers.
  const plain = readWithUnreadRows(args, false).result;
  const goalies = <T extends { situation?: unknown }>(numbered: T[] | undefined, passedOver: T[] | undefined) =>
    [...(numbered ?? []).filter((item) => item.situation !== "goalie"), ...(passedOver ?? []).filter((item) => item.situation === "goalie")];
  const excludedUnits = goalies(reading.result.excludedUnits, plain.excludedUnits);
  const { excludedUnits: _excluded, ...result } = reading.result;
  return { ...result, units: goalies(result.units, plain.units), unresolved: goalies(result.unresolved, plain.unresolved),
    ...(excludedUnits.length ? { excludedUnits } : {}) };
}

function readWithUnreadRows(args: ReadArguments, printedNumbers: boolean): { result: TweetInterpretation; numbered: boolean } {
  const [text, roster] = args;
  let { result, rows, numbered } = readTweetUnits(args, printedNumbers);
  if (result.context === "camp") return { result, numbered };
  const limits = { forwards: 4, defense: result.formation ? 4 : 3, formation: result.formation != null };
  const held = heldPlaces(rows, (name) => {
    const resolution = resolveTweetRosterIdentity(name, roster);
    return resolution.status === "matched" ? playerPositionRole(resolution.player) : null;
  }, limits);
  // A row's place is known only once the rows around it are read, so a post with a held place is read again.
  if ([...held.values()].some((row) => row.place)) ({ result, rows } = readTweetUnits(args, printedNumbers, held));
  const unread = unreadPlaces(rows, held, limits);
  if (unread.length) result.unreadRows = unread;
  return { result, numbered };
}

type ReadArguments = [
  text: string, roster: PlayerIdentity[], defenseRoster?: PlayerIdentity[], paragraphStarts?: ReadonlySet<number>,
  reportedRows?: ReportedLineupRows, forwardRoster?: PlayerIdentity[],
  heldSpans?: ReadonlyArray<{ start: number; end: number }>,
];

function readTweetUnits(
  [text, roster, defenseRoster = roster, paragraphStarts, reportedRows, forwardRoster, heldSpans]: ReadArguments,
  printedNumbers: boolean,
  held?: ReturnType<typeof heldPlaces>,
): { result: TweetInterpretation; rows: ReadRow[]; numbered: boolean } {
  const rows: ReadRow[] = [];
  const warmupMatchup = reportedWarmupMatchup(text);
  const result: TweetInterpretation = {
    version: warmupMatchup ? "2026-11-26.5" : TWEET_INTERPRETATION_VERSION,
    rosterRevision: roster.map((player) => [player.playerId, player.fullName, player.lastName, player.teamId, player.position, ...(player.aliases ?? [])].join(":")).sort().join("|"),
    units: [], unresolved: [],
    context: /\b(camp|practice groups?|split squad)\b/i.test(text) ? "camp" : /\b(practice|morning skate)\b/i.test(text) ? "practice" : /\b(tonight|today|this afternoon|vs\.?|against|warmups?|starting goal(?:ie|tender)|in (?:net|goal)|gets? the start|starts)\b/i.test(text) ? "game" : "unknown",
    certainty: /\bconfirmed\b/i.test(text) ? "confirmed" : /\b(projected|expected)\b/i.test(text) ? "projected" : "reported",
    lineContext: detectTweetLineContext(text),
  };
  if (result.context === "game" && !result.lineContext?.context && fiveForwardWorkHeading(text)) result.context = "unknown";
  const introduction = text.split("\n", 1)[0] ?? "";
  const heading = introduction.trim().replace(/^RT\s+@\w+:\s*/i, "");
  const shorthand = /^(?:tonight['’]s\s+11\s*&(?:amp;)?\s*7\s+lines\b|(?:the\s+)?#?[\p{L}]+\s+opts? for the 11\s*&(?:amp;)?\s*7 look tonight\b)/iu.test(heading)
    && !/\?|\b(?:if|unless|might|could|would|instead|correction|projected to change)\b/i.test(heading);
  if (shorthand || /\b11\s*(?:f\b|forwards?\b)[^\n]{0,30}7\s*(?:d\b|defen[cs]emen\b)/i.test(text)) result.formation = { forwards: 11, defense: 7 };
  const initialSituation: TweetUnit["situation"] | null = /\b(power[ -]?play|pp(?:\s*[12])?)\b/i.test(introduction) ? "pp" : /\b(penalty kill|pk[12])\b/i.test(introduction) ? "pk" : null;
  const allowPrintedPp = !disputedPowerPlayText.test(text);
  let situation: TweetUnit["situation"] | null = initialSituation;
  let number: number | null = null;
  let explicitNumber = false;
  let numberedRow = false, numbered = false;
  let group: string | null = null;
  let sectionRole: EvenStrengthRow | "goalie" | null = null;
  let explicitEsHeading = false;
  let pending: TweetUnit | null = null;
  let offset = 0;
  let secondary = false;
  const ordinals = new Map<string, number>();
  // Keep all goalie positions until the group has been read. A sole explicit starter can appear after an unmarked name.
  type GoalieSlot = Pick<TweetUnit, "number">;
  type StarterRow = { evidence: EvidenceSpan; identity: ReturnType<typeof resolveRowIdentity> };
  const goalieSlots = new Map<string | null, GoalieSlot[]>();
  const labelledStarters = new Map<string | null, StarterRow[]>();
  const numberGoalieSlot = <T extends GoalieSlot>(row: T): T => {
    const slots = goalieSlots.get(group) ?? [];
    row.number = slots.length + 1;
    slots.push(row);
    goalieSlots.set(group, slots);
    return row;
  };
  const tentativeListing = result.certainty === "projected" || result.lineContext?.evidence.some(cue => cue.signal === "projected")
    || /\b(tentative|likely|possible|probable|unconfirmed|projected|expected)\b/i.test(introduction);
  let sawStructure = /\b(lines?|lineup|pairings?|units?|rushes|camp|morning skate)\b/i.test(text)
    || text.split("\n").filter((line) => /^[\p{L}.'’\s–—/-]+$/u.test(line) && /[-–—/]/.test(line)).length > 1;
  const flush = () => { if (pending) result.units.push(pending); pending = null; };
  for (const rawLine of text.split("\n")) {
    const lineStart = offset;
    offset += rawLine.length + 1;
    if (numberedRow) { number = null; explicitNumber = false; numberedRow = false; }
    if ((defenseRoster !== roster || forwardRoster) && beginsSecondaryRosterBlock(rawLine, lineStart)) secondary = true;
    const pairRoster = secondary || /^\s*>/.test(rawLine) ? roster : defenseRoster;
    // Embeds can remove the blank line between forward and defense blocks. Keep evidence offsets in the selected text.
    if (paragraphStarts?.has(lineStart) && !explicitEsHeading && (sectionRole === "es_forward" || sectionRole === "es_defense")) sectionRole = null;
    let line = rawLine.trim();
    if (!line) {
      flush(); number = null; explicitNumber = false; sectionRole = null; explicitEsHeading = false;
      if (situation !== "pp" && situation !== "pk") situation = null;
      continue;
    }
    // The change parser handles lineup-entry sentences, including unresolved players. The hyphen is not a pair delimiter.
    if (/\b(?:draws?|comes?) (?:back )?into the line-up\b/i.test(line)) {
      flush();
      continue;
    }
    const groupMatch = line.match(/\b(?:group|squad)\b\s+([a-z0-9]+)\b/i);
    if (groupMatch) { flush(); group = groupMatch[1]!.toLowerCase(); number = null; explicitNumber = false; situation = initialSituation; sectionRole = null; explicitEsHeading = false; }
    // Parse the relay body without changing original evidence positions.
    line = line.replace(/^RT\s+@[^:]+:\s*/i, "");
    // Media links and status markers are not names ("Bussi pic.twitter.com/x" would read as slash alternatives).
    line = line.replace(/(?:\s+(?:https?:\/\/\S+|pic\.twitter\.com\/\S+))+\s*$/iu, "").trim();
    let sourceMarker: TweetUnit["sourceMarker"];
    const markerMatch = line.match(/\s*(✅|☑️|✔️|🅿️|🅿)\s*$/u);
    if (markerMatch) {
      const at = lineStart + rawLine.lastIndexOf(markerMatch[1]!);
      sourceMarker = { certainty: markerMatch[1]!.startsWith("🅿") ? "projected" : "confirmed", evidence: { start: at, end: at + markerMatch[1]!.length, text: markerMatch[1]! } };
      line = line.slice(0, markerMatch.index).trim();
    }
    // The hyphen in a warm-up title is punctuation, so it cannot reserve a defense pair.
    if (!situation && !result.units.length && /^(?:[#\p{L}.'’ ]+ warm[- ]?ups? lines|lines (?:in|at) [#\p{L}.'’ ]+ warm[- ]?ups?)[:.]?$/iu.test(line)) continue;
    // DFO writes the goalie row as "🥅: Name ✅"; the emoji is a goalie heading with or without a colon.
    const goalieEmoji = line.match(/^🥅\s*:?\s*/u);
    if (goalieEmoji) {
      flush(); sawStructure = true; situation = "goalie"; sectionRole = null; explicitEsHeading = false; number = null; explicitNumber = false;
      line = line.slice(goalieEmoji[0].length).trim();
      if (!line) continue;
    }
    const inlineHeading = line.match(/^(?:[\p{L}#@]+\s+)+(pp\s*[12]\s*:)/iu);
    if (inlineHeading) line = line.slice(inlineHeading[0].indexOf(inlineHeading[1]!));
    const printedNumber = printedNumbers && situation !== "pp" && situation !== "pk" ? line.match(PRINTED_ROW_NUMBER) : null;
    const printedRest = printedNumber && line.slice(printedNumber[0].length);
    const printedRole: EvenStrengthRow | null = printedRest && (isPrintedRow(printedRest) || segmentPlayerRow(printedRest, roster)?.some((hit) => playerPositionRole(hit.player) !== "goalie"))
      ? printedNumber![1] ? "es_forward" : "es_defense" : null;
    if (printedRole) {
      flush(); sawStructure = true; numberedRow = true; numbered = true;
      situation = null; sectionRole = null; explicitEsHeading = false;
      number = Number(printedNumber![2]); explicitNumber = true;
      line = printedRest!;
    }
    // Reporters put a closing parenthesis or a formation note between the printed unit number and its five.
    const printedPp = allowPrintedPp ? line.match(printedPowerPlayListHeading) : null;
    const heading = printedPp ?? line.match(/^(?:(pp|power[ -]?play|pk|penalty kill|forwards?|defen[cs]e(?: pairs?)?|goalies?|scratches?|extras?|injur(?:ed|ies)|even[ -]strength|[fdg](?=\s*\d?\s*:))\s*([1-9])?\s*[:–—-]?\s*)/i);
    if (heading && !/\b(?:rotation|rotating|correction|corrected|contradictory|contradicting)\b/i.test(line)) {
      flush(); sawStructure = true;
      const label = heading[1]!.toLowerCase();
      situation = /^(pp|power)/.test(label) ? "pp" : /^(pk|penalty)/.test(label) ? "pk" : /^goal|^g$/.test(label) ? "goalie" : /^(scratch|extra)/.test(label) ? "scratch" : /^injur/.test(label) ? "injury" : /^defen|^d$/.test(label) ? "es_defense" : "es_forward";
      explicitEsHeading = situation === "es_forward" || situation === "es_defense";
      sectionRole = explicitEsHeading ? situation as EvenStrengthRow : null;
      number = heading[2] ? Number(heading[2]) : null;
      explicitNumber = number != null;
      line = line.slice(heading[0].length).trim();
      if (!line) continue;
    }
    line = line.replace(/^🥅\s*/u, "");
    if (/^(?:RT\s+@|#|@|https?:)/i.test(line)) { flush(); continue; }
    // "IN - Name" / "OUT - Name" rows are change records (extractTweetUnitChanges), not units: "IN" is not a player.
    if (isInOutRow(line)) { flush(); continue; }
    const extras = line.match(/^(.+?)\s+(?:are|is)\s+(?:the\s+)?extras?[.!]?$/i);
    if (extras) line = extras[1]!.trim();
    // A clean parenthetical label in a structured lineup reserves a goalie slot even if the name does not resolve.
    // This is positional evidence only; the event extractor still decides if a resolved goalie has a starter claim.
    const starterRow = !extras && !sourceMarker && !tentativeListing && result.context !== "practice" && result.context !== "camp"
      && (situation === "goalie" || situation == null && result.units.some(unit => unit.group === group && unit.complete
        && (unit.situation === "es_forward" || unit.situation === "es_defense")))
      ? /^([\p{L}.'’]+(?:[ -][\p{L}.'’]+){0,2})\s+\(starter\)$/iu.exec(line) : null;
    if (starterRow) {
      flush();
      const name = starterRow[1]!;
      const start = lineStart + rawLine.indexOf(line);
      const evidence = { start, end: start + name.length, text: name };
      const starters = labelledStarters.get(group) ?? [];
      starters.push({ evidence, identity: resolveRowIdentity(name, roster, "goalie") });
      labelledStarters.set(group, starters);
      continue;
    }
    // "Husso | Dostál" after the even-strength rows (or under a goalie heading) lists one goalie slot per side. A side
    // that is not a rostered goalie stays unresolved; a skater claims no slot. Order is never a starter claim.
    const pipeSides = !extras && line.includes("|") && line.length < 90 && !PROSE.test(line)
      && (situation === "goalie" || situation == null && sawStructure && result.units.some((unit) => unit.group === group && (unit.situation === "es_forward" || unit.situation === "es_defense")))
      ? line.split("|") : null;
    if (pipeSides && pipeSides.length <= 3 && pipeSides.every((side) => /^\s*[\p{L}.'’]+(?:[ -][\p{L}.'’]+){0,2}\s*$/u.test(side))) {
      const sides = pipeSides.map((side) => ({ side, resolution: resolveRowIdentity(side.trim(), roster, "goalie") }));
      const resolvedGoalies = sides.flatMap(({ resolution }) => resolution.status === "matched" && playerPositionRole(resolution.player) === "goalie" ? [resolution.player] : []);
      if (resolvedGoalies.length && new Set(resolvedGoalies.map((player) => player.teamId).filter((team) => team != null)).size <= 1) {
        flush(); sawStructure = true;
        let at = lineStart + rawLine.indexOf(line);
        for (const { side, resolution } of sides) {
          const name = side.trim(), start = at + side.indexOf(name);
          at += side.length + 1;
          if (resolution.status === "matched" && playerPositionRole(resolution.player) === "goalie") {
            result.units.push(numberGoalieSlot<TweetUnit>({ situation: "goalie", number: null, explicitNumber: false, players: [{ playerId: resolution.player.playerId, name: resolution.player.fullName }],
              evidence: [{ start, end: start + name.length, text: name }], group, complete: true, listing: "pipe_pair" }));
          } else if (resolution.status === "matched") {
            result.unresolved.push({ start, end: start + name.length, text: name, situation: "goalie", number: null, reason: "invalid_extraction", candidates: [resolution.player.playerId] });
          } else {
            result.unresolved.push(numberGoalieSlot<TweetInterpretation["unresolved"][number] & GoalieSlot>({ start, end: start + name.length,
              text: name, situation: "goalie", number: null, reason: resolution.status === "missing_player" ? "missing_player" : "ambiguous",
              candidates: resolution.candidates.map((candidate) => candidate.playerId), listing: "pipe_pair" }));
          }
        }
        continue;
      }
    }
    // After the even-strength rows, a lone one-name line ("UPL", "Ellis") is a goalie slot unless it names a skater.
    const implicitGoalie = !extras && !printedRole && situation == null && sawStructure && line.length <= 40 && !PROSE.test(line)
      && /^[\p{L}.'’]+(?: [\p{L}.'’]+){0,2}$/u.test(line)
      && result.units.some((unit) => unit.group === group && (unit.situation === "es_forward" || unit.situation === "es_defense"))
      && (segmentPlayerRow(line, roster)?.every((hit) => playerPositionRole(hit.player) === "goalie") ?? true);
    const lineSituation = extras ? "scratch" : implicitGoalie ? "goalie" : situation;
    // A printed practice date can share its heading with a hashtag. Only player slashes denote alternatives.
    const datedHeading = /\b(?:practice|morning skate)\b/i.test(line)
      && !line.replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, "").includes("/");
    const slashParts = !datedHeading && line.includes("/") ? line.split(/\s*\/\s*/).map((part) => segmentPlayerRow(part, roster)) : null;
    // One resolved player per slash slot is a row delimiter. Multiple players in
    // one slot remain alternatives, rather than being merged into a full unit.
    const simpleSlash = slashParts?.every((part) => part?.length === 1);
    const rowHold: RowHold | undefined = heldSpans?.length ? { base: lineStart + rawLine.indexOf(line), spans: heldSpans } : undefined;
    const reportedRow = lineSituation == null && line === rawLine.trim() && group == null ? reportedRows?.get(lineStart) : undefined;
    let hits: ReturnType<typeof segmentPlayerRow> = reportedRow?.cells ?? (!slashParts || simpleSlash ? segmentPlayerRow(line, roster, undefined, rowHold) : null);
    const provenForwardHits: ReturnType<typeof segmentPlayerRow> = !hits && forwardRoster && sawStructure && !secondary && !/^\s*>/.test(rawLine)
      && !slashParts && sectionRole !== "es_defense" && (lineSituation == null || lineSituation === "es_forward")
      && /[-–—−]/u.test(line) ? prospectiveForwardCells(line, roster, forwardRoster, rowHold) : null;
    hits ??= provenForwardHits;
    if (!hits && heading && lineSituation === "pp" && explicitNumber && (number === 1 || number === 2)
      && !slashParts && (/^is\s+/i.test(line) || /\s&(?:amp;)?\s/.test(line)) && reportedPowerPlayPenalty(text)) {
      // Keep the original offsets across the copula and the provider's escaped ampersand.
      const list = line.replace(/^is\s+|\s&(?:amp;)?(?=\s)/gi, part => " ".repeat(part.length));
      const skaters = segmentPlayerRow(list, roster);
      if (skaters?.length === 5 && skaters.every(hit => {
        const role = playerPositionRole(hit.player);
        return role === "es_forward" || role === "es_defense";
      })) hits = skaters;
    }
    // A shared name blocks the plain reading; without a heading, the row's own
    // players decide the slot: keep the one role under which every name fits.
    if (!hits && !explicitEsHeading && (!slashParts || simpleSlash) && lineSituation !== "pp" && lineSituation !== "pk"
      && lineSituation !== "scratch" && lineSituation !== "injury" && lineSituation !== "goalie") {
      const fitting = (["es_forward", "es_defense"] as const).flatMap((role) => {
        const roleHits = segmentPlayerRow(line, role === "es_defense" ? pairRoster : roster, role, rowHold);
        return roleHits?.length && roleHits.every((hit) => playerPositionRole(hit.player) === role) ? [roleHits] : [];
      });
      if (fitting.length === 1) hits = fitting[0]!;
    }
    const roles: ReturnType<typeof playerPositionRole>[] = hits?.map((hit) => playerPositionRole(hit.player)) ?? [];
    const positiveRole = roles.length && roles.every((role) => role === roles[0]) ? roles[0] : null;
    // Only a row of names has a review shape: prose with a hyphen ("his 10-1 start") is not a pair and takes no slot.
    const nameRow = /^[\p{L}.'’\s–—/-]+$/u.test(line) && line.length < 90 && !PROSE.test(line);
    let reviewShape: EvenStrengthRow | null = sawStructure && nameRow && /[-–—/]/.test(line)
      ? line.split(/[-–—/]/).length >= 3 ? "es_forward" : "es_defense" : null;
    // A two-name row with a forward in it is an extras row ("Deslauriers - Staal"), never a D pair: it claims no D slot.
    if (reviewShape === "es_defense" && line.split(/[-–—/]/).some((token) => {
      const resolution = resolveTweetRosterIdentity(token.trim(), roster);
      return resolution.status === "matched" && playerPositionRole(resolution.player) === "es_forward";
    })) reviewShape = null;
    let rowKind: EvenStrengthRow | null = null;
    if (lineSituation !== "pp" && lineSituation !== "pk" && lineSituation !== "scratch" && lineSituation !== "injury") {
      if (printedRole) rowKind = printedRole;
      else if (explicitEsHeading) rowKind = sectionRole as EvenStrengthRow;
      else if (positiveRole === "es_forward" || positiveRole === "es_defense") rowKind = positiveRole;
      // The first two-cell row after four forward lines can start the defense block
      // even if one name is on hold. A positively identified defenseman anchors the
      // slot; the usual identity checks still govern whether it can be published.
      else if (warmupMatchup && sectionRole === "es_forward" && reviewShape === "es_defense" && ordinals.get(`${group}:es_forward`) === 4
        && line.split(/[-–—/]/).some(token => {
          const member = resolveTweetRosterIdentity(token.trim(), roster);
          return member.status === "matched" && playerPositionRole(member.player) === "es_defense";
        })) rowKind = "es_defense";
      else if (positiveRole !== "goalie") rowKind = sectionRole === "es_forward" || sectionRole === "es_defense" ? sectionRole : reviewShape;
    }
    const identityRow: PlayerSlotRole | null = lineSituation === "goalie" ? "goalie"
      : rowKind ?? (lineSituation === "es_forward" || lineSituation === "es_defense" ? lineSituation : null);
    if (identityRow && (!slashParts || simpleSlash)) hits = (reportedRow?.role === identityRow ? reportedRow.cells : undefined)
      ?? (identityRow === "es_forward" ? provenForwardHits : null)
      ?? segmentPlayerRow(line, identityRow === "es_defense" ? pairRoster : roster, identityRow, rowHold);
    if (lineSituation === "goalie") rowKind = null;
    const heldRow = held?.get(lineStart)?.place ? held.get(lineStart)! : null;
    if (heldRow) { rowKind = heldRow.role; hits = null; }
    // Positions and explicit sections govern admission; length only locates a
    // review row. Rejected short rows cannot consume the other section's slots.
    const rowRole: PlayerSlotRole | null = hits?.length && hits.every((hit) => playerPositionRole(hit.player) === playerPositionRole(hits![0]!.player)) ? playerPositionRole(hits[0]!.player) : null;
    if (!explicitEsHeading && hits?.length === 1 && rowRole === "es_forward" && lineSituation !== "pp" && lineSituation !== "pk" && lineSituation !== "scratch" && lineSituation !== "injury") continue;
    const kind: EvenStrengthRow | "goalie" | null = lineSituation === "goalie" ? "goalie" : rowKind ?? (hits?.length === 1 && rowRole === "goalie" ? "goalie" : null);
    const scopedTeams = new Set(hits?.map((hit) => hit.player.teamId).filter((team) => team != null));
    const positionValid = hits?.every((hit) => Number.isSafeInteger(hit.player.playerId) && hit.player.playerId > 0
      && (lineSituation === "pp" || lineSituation === "pk" ? ["es_forward", "es_defense"].includes(playerPositionRole(hit.player) ?? "") : lineSituation === "scratch" || lineSituation === "injury" ? true : playerPositionRole(hit.player) === kind)) && scopedTeams.size <= 1;
    const shortRow = hits && kind && (kind === "es_forward" ? hits.length !== 3 && !(result.formation && hits.length === 2) : kind === "es_defense" ? hits.length !== 2 && !(result.formation && hits.length === 1) : hits.length !== 1);
    if (rowKind) {
      const key = `${group}:${rowKind}`;
      if ((!shortRow || explicitNumber) && (hits || reviewShape || heldRow || printedRole || heading && explicitEsHeading)) ordinals.set(key, explicitNumber && number != null ? number : (ordinals.get(key) ?? 0) + 1);
    }
    const sourceRowNumber = rowKind ? (!shortRow || explicitNumber ? ordinals.get(`${group}:${rowKind}`) ?? null : null) : number;
    const row: ReadRow = { start: lineStart + rawLine.indexOf(line), end: lineStart + rawLine.indexOf(line) + line.length, text: line, group,
      counted: rowKind && !shortRow && (hits || reviewShape || heldRow || printedRole || heading && explicitEsHeading) ? rowKind : null, number: sourceRowNumber,
      section: printedRole ?? (explicitEsHeading ? sectionRole as EvenStrengthRow : null), read: null };
    if (situation !== "goalie" && lineSituation !== "pp" && lineSituation !== "pk" && lineSituation !== "scratch" && lineSituation !== "injury") rows.push(row);
    if (!hits) {
      flush();
      if (sawStructure && lineSituation === "goalie" && /^[\p{L}.'’\s-]+$/u.test(line) && line.length < 90) {
        const start = lineStart + rawLine.indexOf(line);
        result.unresolved.push(numberGoalieSlot<TweetInterpretation["unresolved"][number] & GoalieSlot>({ start, end: start + line.length,
          text: line, situation: "goalie", number: null, reason: "missing_player", candidates: [] }));
      }
      if (sawStructure && slashParts && !simpleSlash && lineSituation !== "scratch" && line.length < 90) {
        result.relationships ??= [];
        result.relationships.push({ kind: "alternatives", playerIds: [], situation: situation === "pp" ? "pp" : null, number: rowKind ? ordinals.get(`${group}:${rowKind}`)! : number,
          certainty: "projected", evidence: { start: lineStart + rawLine.indexOf(line), end: lineStart + rawLine.indexOf(line) + line.length, text: line }, reviewReason: "ambiguous_identity" });
      }
      // Unknown names are reviewable only in an established structured block.
      if (sawStructure && !PROSE.test(line) && /^[\p{L}.'’\s–—/-]+$/u.test(line) && line.length < 90 && /[-–—/]/.test(line)) {
        const compactHyphen = line.match(/^([\p{L}.'’]+)-([\p{L}.'’]+)$/u);
        const tokens = line.includes("/") ? line.split(/\s*[/]\s*/).flatMap((alternative) => {
          const segmented = segmentPlayerRow(alternative, roster);
          if (segmented) return segmented.map((hit) => hit.text);
          return alternative.split(/[-–—]/).map((token) => token.trim());
        }) : compactHyphen ? [compactHyphen[1]!, compactHyphen[2]!] : line.split(/\s+[-–—]\s+/);
        if (tokens.length === 1 && /[-–—]/.test(line)) {
          const ambiguous = line.split(/[-–—]/).map((token) => token.trim()).flatMap((token) => {
            const resolution = resolveRowIdentity(token, roster, identityRow);
            return resolution.status === "ambiguous" ? [{ token, candidates: resolution.candidates.map((candidate) => candidate.playerId) }] : [];
          });
          if (ambiguous.length) for (const { token, candidates } of ambiguous) {
            const start = lineStart + rawLine.indexOf(line) + line.indexOf(token);
            result.unresolved.push({ start, end: start + token.length, text: token, candidates, number: rowKind ? ordinals.get(`${group}:${rowKind}`) : number, situation: rowKind ?? situation, reason: "ambiguous" });
          }
          result.unresolved.push({ start: lineStart + rawLine.indexOf(line), end: lineStart + rawLine.indexOf(line) + line.length, text: line, number: rowKind ? ordinals.get(`${group}:${rowKind}`) : number, situation: rowKind ?? situation, reason: "invalid_extraction" });
          continue;
        }
        if (line.includes("/") && result.relationships?.at(-1)?.evidence.text === line) {
          const relation = result.relationships.at(-1)!;
          relation.subjects = tokens.map((token) => {
            const resolution = resolveTweetRosterIdentity(token, roster);
            return { text: token, start: lineStart + rawLine.indexOf(token), end: lineStart + rawLine.indexOf(token) + token.length,
              playerId: resolution.status === "matched" ? resolution.player.playerId : null,
              candidates: resolution.status === "matched" ? [resolution.player.playerId] : resolution.candidates.map((candidate) => candidate.playerId) };
          });
          relation.playerIds = relation.subjects.flatMap((subject) => subject.playerId == null ? [] : [subject.playerId]);
        }
        let tokenOffset = 0;
        for (const token of tokens) {
          const resolution = resolveTweetRosterIdentity(token, roster);
          const tokenStart = line.indexOf(token, tokenOffset); tokenOffset = tokenStart + token.length;
          if (resolution.status !== "matched") result.unresolved.push({ start: lineStart + rawLine.indexOf(line) + tokenStart, end: lineStart + rawLine.indexOf(line) + tokenStart + token.length, text: token, number: rowKind ? ordinals.get(`${group}:${rowKind}`) : number, situation: rowKind ?? lineSituation, candidates: resolution.candidates.map((candidate) => candidate.playerId), reason: resolution.status === "ambiguous" ? "ambiguous" : "missing_player" });
        }
      }
      continue;
    }
    const players = hits.map((hit) => ({ playerId: hit.player.playerId, name: hit.player.fullName }));
    const evidence = hits.map(({ start, end, text: value }) => ({ start: lineStart + rawLine.indexOf(line) + start, end: lineStart + rawLine.indexOf(line) + end, text: value }));
    if ((kind || lineSituation === "pp" || lineSituation === "pk") && (!positionValid || shortRow)) {
      flush();
      const rejectedSituation = lineSituation === "pp" || lineSituation === "pk" ? lineSituation : kind ?? lineSituation!;
      result.unresolved.push({ start: lineStart + rawLine.indexOf(line), end: lineStart + rawLine.indexOf(line) + line.length, text: line, situation: rejectedSituation, number: sourceRowNumber, candidates: players.map((player) => player.playerId), reason: "invalid_extraction" });
      const rejected: TweetUnit = { situation: rejectedSituation, number: sourceRowNumber, explicitNumber, players, evidence, group, complete: false };
      if (shortRow) (result.excludedUnits ??= []).push(rejected); else result.units.push(rejected);
      if (rowKind) { number = null; explicitNumber = false; }
      continue;
    }
    if (lineSituation === "pp" || lineSituation === "pk") {
      const count = lineSituation === "pp" ? 5 : 4;
      if (pending && pending.players.length + players.length > count) flush();
      pending ??= { situation: lineSituation, number, explicitNumber, players: [], evidence: [], group, complete: false };
      pending.players.push(...players); pending.evidence.push(...evidence);
      pending.complete = pending.players.length === count && new Set(pending.players.map((player) => player.playerId)).size === count;
      if (pending.players.length >= count) { flush(); number = null; explicitNumber = false; }
      continue;
    }
    if (lineSituation === "scratch" || lineSituation === "injury") {
      result.units.push({ situation: lineSituation, number: null, explicitNumber: false, players, evidence, group, complete: scopedTeams.size <= 1 });
      continue;
    }
    if (!kind) {
      if (hits.some((hit) => !playerPositionRole(hit.player))) result.unresolved.push({ start: evidence[0]!.start, end: evidence.at(-1)!.end, text: line, reason: "invalid_extraction", candidates: players.map((player) => player.playerId) });
      continue;
    }
    if (!rowKind && (kind === "es_forward" || kind === "es_defense")) {
      ordinals.set(`${group}:${kind}`, result.units.filter((unit) => unit.situation === kind && unit.group === group).length + 1);
    }
    sawStructure = true;
    if (!explicitEsHeading) sectionRole = kind;
    const unit: TweetUnit = { situation: kind, number: kind === "goalie" ? null : rowKind === kind ? ordinals.get(`${group}:${kind}`)! : result.units.filter((unit) => unit.situation === kind && unit.group === group).length + 1,
      explicitNumber, players, evidence, group, complete: true, ...(sourceMarker ? { sourceMarker } : {}) };
    result.units.push(kind === "goalie" ? numberGoalieSlot(unit) : unit);
    if (kind !== "goalie") row.read = kind;
    if (rowKind) { number = null; explicitNumber = false; }
  }
  flush();
  for (const [starterGroup, starters] of labelledStarters) {
    const { evidence, identity } = starters[0]!;
    // Only one goalie can own G1. Contradictory or wrong-position labels hold the slot without asking for an alias.
    for (const row of goalieSlots.get(starterGroup) ?? []) row.number! += 1;
    const player = identity.status === "matched" ? identity.player : null;
    const conflict = starters.length !== 1 || (player != null && playerPositionRole(player) !== "goalie");
    if (player && !conflict) {
      const unit: TweetUnit = { situation: "goalie", number: 1, explicitNumber: false,
        players: [{ playerId: player.playerId, name: player.fullName }], evidence: [evidence], group: starterGroup, complete: true };
      const firstGoalie = result.units.findIndex(row => row.group === starterGroup && row.situation === "goalie");
      result.units.splice(firstGoalie < 0 ? result.units.length : firstGoalie, 0, unit);
    } else {
      result.unresolved.push({ ...evidence, situation: "goalie", number: 1,
        reason: conflict ? "invalid_extraction" : identity.status === "ambiguous" ? "ambiguous" : "missing_player",
        candidates: !conflict && identity.status === "ambiguous" ? identity.candidates.map(candidate => candidate.playerId) : [],
        goalieStarterHold: conflict ? "conflict" : "identity" });
    }
  }
  if (!disputedPowerPlayPersonnel.test(text) && !result.units.some((unit) => unit.situation === "pp")) readSpotTakeoverUnit(text, roster, result);
  const changes = extractTweetUnitChanges(text, roster, result.unresolved);
  if (changes.length) {
    result.changes = changes;
    for (const change of changes) for (const { side: _side, ...name } of change.unresolved) {
      if (!result.unresolved.some((entry) => entry.start === name.start && entry.end === name.end)) {
        result.unresolved.push({ ...name, situation: change.situation === "pp" ? "pp" : null, number: change.number });
      }
    }
  }
  const relations: Array<{ kind: "substitution" | "swap" | "continuity"; match: RegExpMatchArray | null }> = [
    { kind: "substitution", match: text.match(/([^.:\n]+) will take ([^.:\n]+?)[’']s spot on the (first|second) unit power[ -]?play[^.\n]*/i) },
    { kind: "swap", match: text.match(/(?:Looks like )?([^.:\n]+?) and ([^.:\n]+?) have switched spots/i) },
    { kind: "continuity", match: text.match(/\bSame PP units\b/i) },
  ];
  for (const { kind, match } of relations) {
    if (!match) continue;
    const names = kind === "continuity" ? [] : [match[1]!.replace(/^.*RT\s+@[^:]+:\s*/i, "").trim().replace(/^Looks like\s+/i, ""), match[2]!.trim()];
    const resolutions = names.map((name) => resolveTweetRosterIdentity(name, roster));
    result.relationships ??= [];
    result.relationships.push({ kind, playerIds: resolutions.flatMap((resolution) => resolution.status === "matched" ? [resolution.player.playerId] : []),
      situation: kind === "swap" ? null : "pp", number: kind === "substitution" ? (match[3]!.toLowerCase() === "first" ? 1 : 2) : null,
      certainty: kind === "swap" ? "projected" : "reported",
      evidence: { start: match.index!, end: match.index! + match[0].length, text: match[0] },
      reviewReason: resolutions.some((resolution) => resolution.status !== "matched") ? "ambiguous_identity" : kind === "substitution" ? "incomplete_replacement" : "unresolved_reference" });
  }
  for (const groupId of new Set(result.units.map((unit) => unit.group))) {
    const units = result.units.filter((unit) => unit.situation === "pk" && unit.group === groupId && unit.complete);
    if (units.length === 2 && units.every((unit) => unit.number == null)) units.forEach((unit, index) => { unit.number = index + 1; });
  }
  // Standard projected lineups use four forward triplets and three defense pairs.
  // Explicit nonstandard or conflicting evidence remains available for review.
  const es = result.units.filter((unit) => unit.situation === "es_forward" || unit.situation === "es_defense");
  const esIds = es.flatMap((unit) => unit.players.map((player) => player.playerId));
  const scratched = new Set(result.units.filter((unit) => unit.situation === "scratch").flatMap((unit) => unit.players.map((player) => player.playerId)));
  const exception = /\b(?:11\s*f\b|11\s*forwards?\b|7\s*d\b|7\s*defen[cs]emen\b|rotat(?:ion|ing|e|es)|correct(?:ion|ed)|contradict(?:ory|ing)|alternat(?:es?|ing))\b/i.test(text)
    || new Set(esIds).size !== esIds.length || esIds.some((id) => scratched.has(id))
    || result.relationships?.some((relation) => relation.situation === null);
  if (result.context !== "camp" && !result.formation && !exception) {
    result.units = result.units.filter((unit) => {
      const limit = unit.situation === "es_forward" ? 4 : unit.situation === "es_defense" ? 3 : null;
      if (unit.group != null || limit == null || (unit.number ?? 0) <= limit) return true;
      (result.excludedUnits ??= []).push(unit);
      return false;
    });
  }
  return { result, rows, numbered };
}

export const disputedPowerPlayPersonnel = /\b(?:correction|corrected|last game|prior game|retract\w*|ignore|instead|previous|yesterday|if|would|might|projected|expected|5[- ](?:on[- ])?3|five[- ]on[- ]three)\b|[?“”"]/i;
const SPOT_TAKEOVER = /^(?:RT @\w{1,15}:[ \t]*)?[^\n]*?\btakes? [^\n]+?['’]s spot on (?:the )?PP ?([12])[.!]?[ \t]*\n(?:[ \t]*\n)?[ \t]*(?:So,?[ \t]+)?([^\n]+?)[ \t]+(?:are[ \t]+)?out there(?:[ \t]+now)?[.!]?[ \t]*$/iu;
/**
 * "X takes Y's spot on PP1" followed by the five ("So A, B, C, D, E out there now"): the first line names the unit
 * and the list is its five. Only the listed names are read; the replaced player is not part of the unit and may have
 * left the roster. Every name must resolve on the supplied roster (a surname only when it is unique there) to a skater.
 */
function readSpotTakeoverUnit(text: string, roster: PlayerIdentity[], result: TweetInterpretation) {
  const match = SPOT_TAKEOVER.exec(text);
  if (!match) return;
  const number = Number(match[1]);
  const listStart = text.indexOf(match[2]!, text.indexOf("\n"));
  const names: EvidenceSpan[] = [];
  let cursor = listStart;
  for (const part of match[2]!.split(/,[ \t]*(?:and[ \t]+)?|[ \t]+and[ \t]+/)) {
    const name = part.trim();
    if (!/^[\p{L}.'’ -]+$/u.test(name)) return;
    const start = text.indexOf(name, cursor);
    names.push({ start, end: start + name.length, text: name });
    cursor = start + name.length;
  }
  if (names.length !== 5) return;
  const players: TweetUnit["players"] = [];
  for (const span of names) {
    const resolution = resolveTweetRosterIdentity(span.text, roster);
    const role = resolution.status === "matched" ? playerPositionRole(resolution.player) : null;
    if (resolution.status === "matched" && (role === "es_forward" || role === "es_defense")) players.push({ playerId: resolution.player.playerId, name: resolution.player.fullName });
    else result.unresolved.push({ ...span, situation: "pp", number, reason: resolution.status === "ambiguous" ? "ambiguous" : resolution.status === "matched" ? "invalid_extraction" : "missing_player",
      candidates: resolution.status === "matched" ? [resolution.player.playerId] : resolution.candidates.map((candidate) => candidate.playerId) });
  }
  if (players.length === 5 && new Set(players.map((player) => player.playerId)).size === 5)
    result.units.push({ situation: "pp", number, explicitNumber: true, players, evidence: names, group: null, complete: true });
}

/** Accept a whole declared formation, never a cardinality-only approximation. */
export function completeEvenStrengthUnits(interpretation: TweetInterpretation, group: string | null = null): TweetUnit[] {
  const units = interpretation.units.filter((unit) => unit.group === group && (unit.situation === "es_forward" || unit.situation === "es_defense"));
  const forwards = units.filter((unit) => unit.situation === "es_forward");
  const defense = units.filter((unit) => unit.situation === "es_defense");
  // An unread row leaves a gap unless a reviewer's correction has since supplied that line.
  if (interpretation.unreadRows?.some((row) => row.group === group && (row.number == null
    || !units.some((unit) => unit.complete && unit.situation === row.situation && unit.number === row.number)))) return [];
  if (interpretation.formation && (interpretation.formation.forwards !== 11 || interpretation.formation.defense !== 7)) return [];
  const expectedF = interpretation.formation ? [3, 3, 3, 2] : [3, 3, 3, 3];
  const expectedD = interpretation.formation ? [2, 2, 2, 1] : [2, 2, 2];
  const matches = (rows: TweetUnit[], expected: number[]) => rows.length === expected.length && expected.every((size, index) => {
    const row = rows.find((unit) => unit.number === index + 1);
    return row?.complete && row.players.length === size && row.players.every((player) => Number.isSafeInteger(player.playerId) && player.playerId > 0);
  });
  if (!matches(forwards, expectedF) || !matches(defense, expectedD)) return [];
  const ids = units.flatMap((unit) => unit.players.map((player) => player.playerId));
  const scratched = interpretation.units.filter((unit) => unit.situation === "scratch").flatMap((unit) => unit.players.map((player) => player.playerId));
  return new Set(ids).size === 18 && !ids.some((id) => scratched.includes(id)) ? [...forwards, ...defense] : [];
}

export function identityMentionPresent(text: string, name: string): boolean {
  const needle = normalizeIdentityName(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}])${needle}(?=$|[^\\p{L}])`, "u").test(normalizeIdentityName(text));
}

// Surnames that are also the first word of a hockey phrase ("power play").
const SURNAME_PHRASE_CONTINUATIONS: Record<string, RegExp> = { power: /^[\s‐‑–—−-]+(?:play|units?)(?!\p{L})/iu };

/** True when the text right after a surname makes it a phrase such as "power play", not a name. */
export function surnameReadsAsPhrase(surname: string, textAfter: string, textBefore = ""): boolean {
  return isNonPlayerNameUse(surname, textAfter, textBefore) || Boolean(SURNAME_PHRASE_CONTINUATIONS[normalizeIdentityName(surname)]?.test(textAfter));
}

/** A surname-only mention counts in any case unless it starts a phrase like "power play" or "power unit". */
export function surnameMentionPresent(text: string, surname: string): boolean {
  const key = normalizeIdentityName(surname);
  if (!key) return false;
  const cased = text.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’‘]/g, "'")
    .replace(/[‐‑–—−-]/g, " ").replace(/\./g, "").replace(/\s+/g, " ");
  const pattern = new RegExp(`(?<![\\p{L}])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "giu");
  for (const match of cased.matchAll(pattern)) {
    const before = cased.slice(0, match.index);
    const after = cased.slice(match.index! + match[0].length);
    // The lowercase pronoun in a forecast refers back to its subject.
    if (match[0] === "he" && /\blook(?:s|ing)? like $/i.test(before)
      && /^ (?:gets the (?:call|start)|starts)\b/i.test(after)) continue;
    if (surnameReadsAsPhrase(key, after, before)) continue;
    return true;
  }
  return false;
}

/** Historical comparison does not date an independently asserted current unit. */
export function requiresRelativeGameDateReview(text: string): boolean {
  const withoutComparison = text.replace(/\b(?:same|unchanged)(?: as)? (?:yesterday|last year)\b/gi, "");
  return /\b(tomorrow|yesterday)\b/i.test(withoutComparison);
}
