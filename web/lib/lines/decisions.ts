import type { ParsedLinesCccSource, TweetSourceProvenance } from "lib/sources/linesCccIngestion";
import type { ProjectionReport } from "lib/sources/projectedLineups";
import { lineReportTimeScope } from "lib/sources/lineReportTime";
import { verifiedFxRelayQuoteClocks } from "lib/sources/fxtwitterQueuePayload";
import { detectTweetLineContext, type EvidenceSpan, type TweetContextSignal, type TweetLineContextReading, type TweetUnit } from "lib/sources/tweetInterpretation";
import { reportedWarmupMatchup, warmupTeamLabelMatches } from "lib/sources/reportedWarmupMatchup";
import { tweetPublicationFromUrl } from "lib/sources/tweetPublicationTime";
import { teamsInfo } from "lib/teamsInfo";
import { NHL_TEAM_TIMEZONES_BY_ID } from "lib/xg/travelFatigue";
import { authorityTier, authorityWeight, isRelayAccount, NO_CONFIRMATION_AUTHORS, RELAY_ONLY_WEIGHT, sourceAttribution, type SourceAttribution } from "./authority";
import { relationshipClaimKey, type LineEvidenceContext } from "./sourceClaims";
import { sourceLocalDate } from "./binding";
import { bindSingleGameDay } from "./gameDayBinding";
import { instant, unitKey, type ClaimContext, type LineClaim, type LineGame } from "./types";

export const LINE_DECISION_PRODUCER_VERSION = "lines-decisions:2026-11-06.1";
const TRUSTED_BASIS = ["provider_timestamp", "x_api_timestamp", "x_api"];

// Text cues stay the parser's (Lane D detectTweetLineContext); this file only turns them into claim decisions.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE = /\b(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})|(\d{1,2})\/(\d{1,2}))\b/gi;

function spans(text: string, pattern: RegExp): EvidenceSpan[] {
  return [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))]
    .map((match) => ({ start: match.index!, end: match.index! + match[0].length, text: match[0] }));
}
function escape(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

export type ContextDecision = { context: ClaimContext | null; phase: LineClaim["phase"]; spans: EvidenceSpan[]; basis: string };

const SIGNAL: Record<ClaimContext, TweetContextSignal["signal"]> = { practice: "practice", warmup: "warmup", projected: "projected", game: "game" };
/**
 * Whole-post context from explicit cues only (practice > in-game > warmup > projected > game).
 * No cue means no context and an unresolved phase: nothing is invented, the claim is never an IGA and is
 * ineligible until a reviewed answer key supplies context (and binding).
 */
export function decideContext(text: string, reading: TweetLineContextReading = detectTweetLineContext(text)): ContextDecision {
  if (!reading.context) return { context: null, phase: "unknown", spans: [], basis: "no_context_span" };
  const signal = reading.context === "game" && reading.phase === "in_game" ? "in_game" : SIGNAL[reading.context];
  const spans = reading.evidence.filter((cue) => cue.signal === signal && text.slice(cue.start, cue.end) === cue.text).map(({ start, end, text: span }) => ({ start, end, text: span }));
  if (!spans.length) return { context: null, phase: "unknown", spans: [], basis: "context_span_unverified" };
  return { context: reading.context, phase: reading.phase === "unknown" ? "unknown" : reading.phase, spans, basis: `${signal}_span` };
}

export type BindingDecision = { fields: Pick<LineEvidenceContext, "opponentId" | "date" | "relative" | "timezone">; spans: EvidenceSpan[]; basis: string[] };

/** Binding words only: opponent + calendar date, or a relative day with the team's timezone. Never a timestamp alone. */
export function decideBinding(text: string, teamId: number, games: LineGame[]): BindingDecision {
  const own = games.filter((game) => game.homeTeamId === teamId || game.awayTeamId === teamId);
  const opponents = new Map<number, EvidenceSpan[]>();
  for (const game of own) {
    const opponentId = game.homeTeamId === teamId ? game.awayTeamId : game.homeTeamId;
    if (opponents.has(opponentId)) continue;
    const info = Object.values(teamsInfo).find((team) => team.id === opponentId);
    const abbreviation = game.homeTeamId === teamId ? game.awayAbbreviation : game.homeAbbreviation;
    const names = [...new Set([info?.name, info?.shortName, info?.location, abbreviation].filter((value): value is string => !!value && value.length >= 3))];
    const found = names.flatMap((name) => spans(text, new RegExp(`\\b${escape(name)}\\b`, name === abbreviation ? "g" : "gi")));
    if (found.length) opponents.set(opponentId, found);
  }
  const opponent = opponents.size === 1 ? [...opponents.entries()][0]! : null;
  const dates = spans(text, DATE).flatMap((span) => {
    const match = span.text.match(new RegExp(DATE.source, "i"))!;
    const month = match[1] ? MONTHS.indexOf(match[1].slice(0, 3).toLowerCase()) + 1 : Number(match[3]);
    const day = Number(match[2] ?? match[4]);
    if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) return [];
    const suffix = `-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const candidates = [...new Set(own.filter((game) => game.date.endsWith(suffix)).map((game) => game.date))];
    return candidates.length === 1 ? [{ span, date: candidates[0]! }] : [];
  });
  const relative = spans(text, /\b(?:tonight|today|tomorrow|yesterday)\b/gi);
  const relativeWords = [...new Set(relative.map((span) => span.text.toLowerCase()))];
  const timezone = NHL_TEAM_TIMEZONES_BY_ID[teamId];
  const fields: BindingDecision["fields"] = {}, used: EvidenceSpan[] = [], basis: string[] = [];
  if (opponent && dates.length === 1) {
    fields.opponentId = opponent[0]; fields.date = dates[0]!.date; used.push(...opponent[1], dates[0]!.span); basis.push("opponent_date_span");
  }
  if (relativeWords.length === 1 && timezone) {
    fields.relative = relativeWords[0] as LineEvidenceContext["relative"]; fields.timezone = timezone; used.push(...relative); basis.push(`relative_span:team_timezone:${timezone}`);
    if (opponent && !fields.opponentId) { fields.opponentId = opponent[0]; used.push(...opponent[1]); basis.push("opponent_span"); }
  }
  return { fields, spans: used.sort((a, b) => a.start - b.start), basis };
}

// A named venue in a neutral-site dispatch cannot be inferred from the designated home club.
function bulletinGame(source: ParsedLinesCccSource, report: ProjectionReport, games: LineGame[],
  publication: NonNullable<LineEvidenceContext["publication"]>, city: string, opening: EvidenceSpan): BindingDecision | null {
  const posted = instant(publication.originalPublishedAt), seen = instant(report.receivedAt), delivered = instant(source.observedAt);
  if (posted == null || seen == null || delivered == null || posted > seen || seen > delivered
    || posted !== instant(report.originalPublishedAt) || report.date !== source.snapshotDate) return null;
  const sameDay = games.filter(game => game.date === report.date && [game.homeTeamId, game.awayTeamId].includes(report.teamId));
  if (sameDay.length !== 1) return null;
  const game = sameDay[0]!;
  const observed = instant(game.observedAt), start = instant(game.scheduledStart);
  if (game.venueLocation?.toLowerCase() !== city.toLowerCase() || !game.venueUTCOffset
    || !/^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(game.venueUTCOffset)
    || observed == null || observed > seen || start == null || delivered >= Math.min(start, instant(game.actualStart) ?? start)
    || !["scheduled", "pregame"].includes(game.phase) || game.stateSource !== `https://api-web.nhle.com/v1/gamecenter/${game.id}/landing`
    || (source.gameId != null && source.gameId !== game.id) || (report.gameId != null && report.gameId !== game.id)) return null;
  const midnight = Date.parse(report.date + "T00:00:00" + game.venueUTCOffset);
  if (![posted, delivered, start].every(at => at >= midnight && at < midnight + 86_400_000)) return null;
  return { fields: { date: game.date, opponentId: game.homeTeamId === report.teamId ? game.awayTeamId : game.homeTeamId },
    spans: [opening], basis: [`venue_match:${game.id}:${game.venueLocation}:${game.venueUTCOffset}:${game.observedAt}`] };
}

export const WARMUP_MATCHUP = "warmup_matchup_at_publication";

/** An explicit warmup matchup can date its structured lines at the original, pregame report clock. */
function bindWarmupMatchup(args: {
  source: ParsedLinesCccSource; report: ProjectionReport; games: LineGame[];
  context: ContextDecision; publication: LineEvidenceContext["publication"];
  tier: ReturnType<typeof authorityTier>;
}): BindingDecision | null {
  const { source, report, games, context, publication, tier } = args;
  if (context.context !== "warmup" || context.phase !== "pregame" || report.interpretation.context !== "game"
    || report.session || source.team?.id !== report.teamId || source.gameId == null || source.gameId !== report.gameId
    || (tier !== "beat" && tier !== "team") || !publication) return null;
  const { text, teamId } = report;
  const timezone = NHL_TEAM_TIMEZONES_BY_ID[teamId];
  const date = sourceLocalDate(publication.originalPublishedAt, timezone);
  const posted = instant(publication.originalPublishedAt);
  const firstSeen = instant(report.receivedAt), arrived = instant(source.observedAt);
  if (!date || date !== report.date || date !== source.snapshotDate || posted == null || firstSeen == null || arrived == null
    || posted > firstSeen || firstSeen > arrived || posted !== instant(report.originalPublishedAt)) return null;
  if (spans(text, DATE).length || /\b(?:yesterday|tomorrow|last night|earlier|previous|postgame|correction|instead|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i.test(text)) return null;

  const heading = reportedWarmupMatchup(text);
  if (!heading) return null;
  const team = Object.values(teamsInfo).find(team => team.id === teamId);
  if (!warmupTeamLabelMatches(heading.subject, team?.name, team?.shortName, source.team?.abbreviation)) return null;

  const opponents = games.filter(game => game.homeTeamId === teamId || game.awayTeamId === teamId).filter(game => {
    const home = game.homeTeamId === teamId;
    if (heading.away && home) return false;
    const opponentId = home ? game.awayTeamId : game.homeTeamId;
    const club = Object.values(teamsInfo).find(team => team.id === opponentId);
    return warmupTeamLabelMatches(heading.opponent, club?.name, club?.shortName, home ? game.awayAbbreviation : game.homeAbbreviation);
  });
  if (new Set(opponents.map(game => game.homeTeamId === teamId ? game.awayTeamId : game.homeTeamId)).size !== 1) return null;
  const matching = opponents.filter(game => game.date === date);
  if (matching.length !== 1) return null;
  const game = matching[0]!;
  const start = instant(game.scheduledStart), actualStart = instant(game.actualStart);
  if (game.id !== report.gameId || game.phase === "postponed" || start == null
    || arrived >= Math.min(start, actualStart ?? start)) return null;

  const opponentId = game.homeTeamId === teamId ? game.awayTeamId : game.homeTeamId;
  return { fields: { opponentId, date, timezone }, spans: [heading.span], basis: [WARMUP_MATCHUP] };
}

/** Date an undated line-rush heading only from the verified original and a single matching game before puck drop. */
function lineRushMatchup(source: ParsedLinesCccSource, report: ProjectionReport, games: LineGame[],
  publication: LineEvidenceContext["publication"]): BindingDecision | null {
  const { text, teamId, interpretation } = report;
  const title = /^(?:RT @(\w{1,15}):[ \t]+)?(([\p{L}\p{N} ]+?) vs\.? ([\p{L}\p{N} ]+?) line rushes):[ \t]*\r?\n/iu.exec(text);
  if (!title || !publication || report.session || interpretation.context !== "game" || source.team?.id !== teamId) return null;
  const origin = source.metadata?.sourceProvenance as TweetSourceProvenance | undefined;
  if (origin?.provider !== "fxtwitter" || !["post", "repost"].includes(origin.postKind) || origin.quotedTweetId
    || !origin.timestampIsOriginal || origin.publicationTimeBasis !== "provider_timestamp" || origin.originalTweetId !== publication.originalIdentity) return null;
  const original = report.originalUrl?.match(/\/(\w+)\/status\/(\d+)$/);
  if (!original || original[2] !== publication.originalIdentity || original[1]!.toLowerCase() !== publication.originalAuthor.toLowerCase()
    || title[1] && title[1].toLowerCase() !== publication.originalAuthor.toLowerCase()) return null;

  // A repost's timestamp cannot make an old original current. Fx records whole seconds.
  const created = instant(tweetPublicationFromUrl(report.originalUrl)), posted = instant(publication.originalPublishedAt);
  const firstSeen = instant(origin.ingestedAt), seen = instant(report.receivedAt), arrived = instant(source.observedAt), interpreted = instant(report.interpretedAt);
  if (created == null || posted == null || Math.floor(created / 1000) !== Math.floor(posted / 1000)
    || posted !== instant(origin.publishedAt) || posted !== instant(report.originalPublishedAt)
    || firstSeen == null || seen == null || arrived == null || interpreted == null
    || posted > firstSeen || firstSeen > seen || seen > arrived || arrived > interpreted) return null;

  const timezone = NHL_TEAM_TIMEZONES_BY_ID[teamId], date = sourceLocalDate(publication.originalPublishedAt, timezone);
  if (!date || date !== source.snapshotDate || date !== report.date) return null;
  const sameDay = games.filter(game => game.date === date && [game.homeTeamId, game.awayTeamId].includes(teamId));
  const game = sameDay[0];
  if (sameDay.length !== 1 || !game || game.id !== source.gameId || game.id !== report.gameId
    || !["scheduled", "pregame"].includes(game.phase) || game.actualStart || sourceLocalDate(game.scheduledStart, timezone) !== date
    || interpreted >= (instant(game.scheduledStart) ?? -Infinity)) return null;
  const opponentId = game.homeTeamId === teamId ? game.awayTeamId : game.homeTeamId;
  const namesClub = (label: string, id: number) => {
    const club = Object.values(teamsInfo).find(team => team.id === id);
    const name = /^canes$/i.test(label) ? "CAR" : /^isles$/i.test(label) ? "NYI" : label;
    return club && [club.abbrev, club.name, club.shortName].some(value => value.toLowerCase() === name.toLowerCase());
  };
  if (!namesClub(title[3]!, teamId) || !namesClub(title[4]!, opponentId)) return null;

  // All body text must be accounted for by the printed names and their separators.
  if (!interpretation.units.some(completeSkaterRow) || interpretation.units.some(unit =>
    !["es_forward", "es_defense", "goalie"].includes(unit.situation) || !unit.evidence?.length)) return null;
  let end = title[0].length;
  for (const span of interpretation.units.flatMap(unit => unit.evidence).sort((a, b) => a.start - b.start)) {
    if (span.start < end || text.slice(span.start, span.end) !== span.text || /[^\s–—-]/.test(text.slice(end, span.start))) return null;
    end = span.end;
  }
  if (text.slice(end).trim()) return null;
  const start = text.indexOf(title[2]!);
  return { fields: { opponentId, date, timezone }, spans: [{ start, end: start + title[2]!.length, text: title[2]! }],
    basis: ["line_rush_matchup_at_publication"] };
}

function completeSkaterRow(unit: TweetUnit) {
  return unit.complete && (unit.situation === "es_forward" || unit.situation === "es_defense");
}

/** A partial PP change: players in for players out on one unit. Applied to a base unit only in reconcile. */
export type PPSwap = { unitNumber: 1 | 2; playersIn: Array<{ playerId: number | null; name: string; span: EvidenceSpan | null }>; playersOut: Array<{ playerId: number | null; name: string; span: EvidenceSpan | null }>; source: string };

export type ClaimDecision = Omit<LineEvidenceContext, "claimEvidence">;
export type ProducedLineEvidence = { currentBulletin: boolean; lineRushes: boolean; singleGameDay: boolean; context: LineEvidenceContext; attribution: SourceAttribution; contextDecision: ContextDecision; binding: BindingDecision;
  tier: ReturnType<typeof authorityTier>; decide: (claimKey: string, situation: TweetUnit["situation"] | null) => ClaimDecision };

/**
 * Per-claim LineEvidenceContext for one source. Kind, phase and context come from text spans;
 * binding only from binding spans; publication only from a trusted provider clock of the original.
 */
export function produceLineEvidence(source: ParsedLinesCccSource, report: ProjectionReport, games: LineGame[], allowBulletin = true): ProducedLineEvidence {
  const text = report.text;
  const attribution = sourceAttribution(source, text);
  let contextDecision = decideContext(text, report.interpretation.lineContext ?? detectTweetLineContext(text));
  let binding = decideBinding(text, report.teamId, games);
  const tier = authorityTier(attribution.originalAuthor);
  const trusted = TRUSTED_BASIS.includes(String(source.metadata?.publicationTimeBasis ?? ""));
  const originalIdentity = report.provenance?.originalTweetId ?? report.originalUrl;
  const posted = source.tweetPostedAt && /(?:Z|[+-]\d{2}:\d{2})$/i.test(source.tweetPostedAt) ? source.tweetPostedAt : null;
  // A relay's own post (no identified original) is still dated by its own provider clock; the claim keeps no author.
  const relayHandle = attribution.relayOnly ? report.originalUrl?.match(/^https:\/\/(?:x|twitter)\.com\/([^/]+)\//)?.[1] ?? null : null;
  const quote = verifiedFxRelayQuoteClocks(source, text);
  const selectedQuote = quote && trusted && posted && Date.parse(quote.originalPublishedAt) === Date.parse(posted)
    && originalIdentity === quote.originalIdentity && attribution.originalAuthor === quote.originalAuthor.toLowerCase()
    && attribution.quotesOriginal && attribution.relayTweetId === source.tweetId ? quote : undefined;
  const publication = selectedQuote ?? (trusted && posted && originalIdentity && (attribution.timestampIsOriginal && attribution.originalAuthor || relayHandle && isRelayAccount(relayHandle))
    ? { originalPublishedAt: posted, relayPublishedAt: attribution.relayOnly ? posted : null, originalIdentity, originalAuthor: attribution.originalAuthor ?? relayHandle!,
      evidence: [`publication_basis:${source.metadata?.publicationTimeBasis}`, ...attribution.evidence, ...(attribution.relayOnly ? ["relay_own_post_clock"] : [])] }
    : undefined);
  // In this completely parsed bulletin the sole Lines claim is the substitution.
  // The practice reference belongs only to the tentative omission in the preceding sentence.
  const interpretation = report.interpretation;
  const bulletin = publication && (tier === "beat" || tier === "team") && !report.session
    && contextDecision.context === "practice" && !interpretation.units.length && !interpretation.relationships?.length
    && interpretation.changes?.length === 1 && source.team?.id === report.teamId
    ? lineReportTimeScope(text)?.currentBulletin(interpretation) : null;
  const currentBulletin = !!(bulletin && bulletin.teamId === report.teamId
    && source.team && (warmupTeamLabelMatches(bulletin.heading.club, source.team.abbreviation, source.team.name, ...(source.team.hashtags ?? []))
      || (source.team.abbreviation === "CAR" && bulletin.heading.club.toLowerCase() === "canes")));
  if (allowBulletin && currentBulletin && bulletin && publication) {
    contextDecision = { context: "game", phase: "pregame", spans: [bulletin.opening, bulletin.swap], basis: "current_bulletin_swap" };
    binding = bulletinGame(source, report, games, publication, bulletin.heading.city, bulletin.opening)
      ?? { fields: {}, spans: [], basis: [] };
  }
  const warmupBinding = !binding.spans.length
    ? bindWarmupMatchup({ source, report, games, context: contextDecision, publication, tier })
    : null;
  const rush = !binding.spans.length && contextDecision.context === "game" && contextDecision.phase === "pregame"
    && (tier === "beat" || tier === "team") ? lineRushMatchup(source, report, games, publication) : null;
  // Last resort, for a post by a reviewed author that names no day: the club's only game that day.
  const gameDay = !binding.spans.length && !warmupBinding && !rush && !currentBulletin && !attribution.relayOnly && (tier === "beat" || tier === "team")
    ? bindSingleGameDay({ report, games, publication, observedAt: source.observedAt, sourceTeamId: source.team?.id, provenance: source.metadata?.sourceProvenance as TweetSourceProvenance | undefined })
    : null;
  // The clock proves the lineup came before the start even when the post has no context word.
  if (gameDay && !contextDecision.context) contextDecision = { context: "game", phase: "pregame", spans: gameDay.spans, basis: "game_day_clock" };
  // Unattributed relay posts and FHFHockey's own (non-quoting) posts never confirm anything.
  const mayConfirm = !attribution.relayOnly && !(NO_CONFIRMATION_AUTHORS.includes(attribution.originalAuthor ?? "") && !attribution.quotesOriginal);
  const weight = attribution.relayOnly ? RELAY_ONLY_WEIGHT : authorityWeight(tier);

  // specificity is ranking only (claims stored before `context`); an unknown context ranks at the practice level.
  const decisionFor = (claimKey: string, kind: LineClaim["kind"], marker?: TweetUnit["sourceMarker"], selectedBinding = binding): ClaimDecision => {
    return {
      ...selectedBinding.fields, kind, phase: contextDecision.phase, specificity: contextDecision.context === "warmup" ? "warmup" : contextDecision.context === "game" ? "game" : "practice",
      certainty: marker?.certainty === "projected" || contextDecision.context === "projected" ? "projected" : marker?.certainty === "confirmed" && mayConfirm ? "confirmed" : "reported",
      confirmationEvidence: marker?.certainty === "confirmed" && mayConfirm && text.slice(marker.evidence.start, marker.evidence.end) === marker.evidence.text ? [`source_marker:${marker.evidence.text}`] : undefined,
      authority: weight,
      relationAuthority: "none",
      decisionEvidence: { producerVersion: contextDecision.basis === "current_bulletin_swap" ? "lines-decisions:2026-11-27.1" : selectedBinding === warmupBinding ? "lines-decisions:2026-11-26.1" : selectedBinding === gameDay ? "lines-decisions:2026-12-22.1" : rush ? "lines-decisions:2026-12-12.1" : LINE_DECISION_PRODUCER_VERSION, decisionId: `${claimKey}:${contextDecision.basis}`,
        sourceReferences: [`source:${source.tweetId ?? source.tweetUrl ?? report.key}`, ...selectedBinding.basis, contextDecision.basis],
        binding: selectedBinding.spans, phase: contextDecision.spans },
    };
  };
  const kindFor = (situation: TweetUnit["situation"] | "pp" | null): LineClaim["kind"] =>
    situation === "pp" ? "pp" : contextDecision.phase === "in_game" && contextDecision.context === "game" ? "iga" : "entry";
  const claimEvidence: NonNullable<LineEvidenceContext["claimEvidence"]> = {};
  for (const unit of report.interpretation.units) claimEvidence[unitKey(unit)] = decisionFor(unitKey(unit), kindFor(unit.situation), unit.sourceMarker,
    completeSkaterRow(unit) ? warmupBinding ?? rush ?? gameDay ?? binding : binding);
  for (const relationship of report.interpretation.relationships ?? []) {
    const key = relationshipClaimKey(relationship);
    claimEvidence[key] = decisionFor(key, kindFor(relationship.situation));
  }
  return { currentBulletin, lineRushes: !!rush, singleGameDay: !!gameDay, attribution, contextDecision, binding, tier, decide: (claimKey, situation) => decisionFor(claimKey, kindFor(situation)),
    context: { author: attribution.originalAuthor ?? undefined, publication, claimEvidence } };
}
