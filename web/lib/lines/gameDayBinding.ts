import type { TweetSourceProvenance } from "lib/sources/linesCccIngestion";
import type { ProjectionReport } from "lib/sources/projectedLineups";
import { buildTeamDirectory } from "lib/sources/lineupSourceIngestion";
import { detectTweetLineContext, type EvidenceSpan, type TweetUnit } from "lib/sources/tweetInterpretation";
import { tweetPublicationFromUrl } from "lib/sources/tweetPublicationTime";
import { teamsInfo } from "lib/teamsInfo";
import { sourceLocalDate } from "./binding";
import type { LineEvidenceContext } from "./sourceClaims";
import { instant, SINGLE_GAME_DAY, type LineGame } from "./types";

/** How long before the scheduled start an undated lineup can speak for that game. */
export const GAME_DAY_WINDOW_MS = 5 * 60 * 60_000;

const NEW_YORK = "America/New_York";
/** Any of these can mean another day, a practice, or a moment inside a game. Any one of them refuses the match. */
const ELSEWHERE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:practi[cs]\p{L}*|skat(?:e|es|ed|ing)|scrimmage\p{L}*|camp|preseason|rookies?|morning|optional|yesterday|tomorrow|last|next|previous(?:ly)?|earlier|ago|throwback|remember\p{L}*|correct(?:ion|ed)|instead|ahl|marlies|rocket|amerks|moose|condors|post-?game|recap|(?<!conference |cup )final|in-?game|mid-?game|periods?|shifts?|intermission|overtime|switch\p{L}*|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat)\.?(?=[\s,:)]|$)|(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.? \d{1,2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|entra[iî]nement|pratique|demain|hier|p[eé]riode)(?![\p{L}\p{N}])`, "iu");

/** Whole phrases only: "win or go home", "healthy scratch" and "if I were to guess" belong to tonight's real lineups. */
const NOT_TONIGHTS_LINES = [
  // "The lines from the loss to the Avs". A post that says they are unchanged is about tonight.
  (text: string) => /\b(?:lines?|line-?ups?|pairs?|pairings?) from (?:the |a |their |that |this )?(?:overtime |ot |shootout )?(?:loss|win|defeat|victory)\b/i.test(text)
    && !/\b(?:same|unchanged|no changes?|back to|sticking)\b/i.test(text),
  (text: string) => /\bfinished (?:the|that) game with (?:these|this|the following)\b/i.test(text),
  (text: string) => /\bif (?:i (?:were|was)|i['’]m) (?:the |a )?coach/i.test(text),
  (text: string) => /\b(?:could|would|might) look\b[^\n]*\b(?:when|once|if)(?: [\w'’]+){0,2} healthy\b/i.test(text),
  (text: string) => /\balumni (?:game|lines?|line-?ups?|teams?)\b|\bsplit[- ]squads?\b/i.test(text),
];

const GAME_WORDS = /\bline rushes\b|\b(?:game (?:no\. ?|#)?|g)[1-9]\d?\b/i;

const directory = buildTeamDirectory(Object.values(teamsInfo).filter((team) => team.id && team.abbrev !== "TBD")
  .map((team) => ({ id: team.id, name: team.name, abbreviation: team.abbrev, logo: "" })) as never);
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Names reporters print that the club directory does not carry. One that is missing here still refuses: see `opponents`. */
const NICKNAMES: Record<string, string[]> = { BOS: ["b's"], CAR: ["canes", "carolinaculture"], CBJ: ["jackets"], CHI: ["hawks"], COL: ["avs"], DET: ["wings", "reewings"], FLA: ["cats", "flapanthers"],
  LAK: ["la kings", "lakings"], MTL: ["habs", "montreal"], NSH: ["preds"], NYI: ["new york islanders"], OTT: ["sens"], PIT: ["pens"], SJS: ["sjsharks"], STL: ["st louis", "saint louis"], TBL: ["bolts", "tampa", "tblightning"],
  TOR: ["leafs"], UTA: ["utah hockey club"], VAN: ["nucks"], VGK: ["golden knights", "forgedingold"], WSH: ["caps"] };
/** Every printed club label and the clubs it can mean ("New York" is two). */
const labels = new Map<string, { pattern: RegExp; clubs: Set<number> }>();
for (const team of directory) {
  for (const label of [team.name, team.shortName, team.location, team.abbreviation, ...team.hashtags, ...NICKNAMES[team.abbreviation] ?? []]) {
    if (!label || label.replace(/^#/, "").length < 3) continue;
    const bare = label.replace(/^#/, ""), abbreviation = label === team.abbreviation;
    const entry = labels.get(bare.toLowerCase()) ?? { pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escape(bare)}(?![\\p{L}\\p{N}])`, abbreviation ? "u" : "iu"), clubs: new Set<number>() };
    entry.clubs.add(team.id);
    labels.set(bare.toLowerCase(), entry);
  }
}

/** The names on a printed row, if it looks like a line (three) or a pair (two): "A - B - C", "A. B. C." or "A B C". */
function printedNames(row: string): number {
  const parts = row.trim().split(/\s*[-–—]\s*|\.\s+|\.$/u).filter(Boolean);
  const names = parts.length > 1 ? parts : row.trim().split(/\s+/);
  return names.length > 1 && names.every((name) => /^\p{Lu}/u.test(name)) ? Math.min(names.length, 3) : 0;
}
/** Each line number must match the printed place, whatever else in the post the reader took for a line. */
function numberedAsPrinted(text: string, units: TweetUnit[]): boolean {
  const read = new Map<number, TweetUnit>();
  for (const unit of units) {
    if (unit.situation !== "es_forward" && unit.situation !== "es_defense") continue;
    const at = unit.evidence?.[0]?.start;
    if (at == null) return false;
    read.set(text.slice(0, at).split("\n").length - 1, unit);
  }
  const printed = { es_forward: 0, es_defense: 0 }, last = Math.max(...read.keys());
  return text.split("\n").every((row, index) => {
    const unit = read.get(index);
    if (unit) return unit.number === ++printed[unit.situation as keyof typeof printed];
    const names = index > 0 && index < last ? printedNames(row) : 0;
    if (names) printed[names === 3 ? "es_forward" : "es_defense"]++;
    return true;
  });
}

export type GameDayMatch = { fields: Pick<LineEvidenceContext, "opponentId" | "date" | "timezone">; spans: EvidenceSpan[]; basis: string[] };

/**
 * A full lineup posted on the club's only game day, inside the window before puck drop, belongs to that game when nothing
 * in the post points elsewhere (TJ #383; the clock and same-day checks follow Codex's held line-rush patch e4eb4910).
 * The caller has already required an original author on the reviewed beat or club list and a verified original clock.
 * Anything missing, doubled or contradictory refuses: a wrong game is worse than a missing lineup.
 */
export function bindSingleGameDay(args: { report: ProjectionReport; games: LineGame[]; publication: LineEvidenceContext["publication"]; observedAt: string | null | undefined; sourceTeamId: number | undefined; provenance: TweetSourceProvenance | undefined }): GameDayMatch | null {
  const { report, games, publication, provenance } = args;
  const { text, teamId, interpretation } = report;
  // An unread row the reader could not even count: what the post printed there is not known well enough to work out its game.
  // A row it counted in place but could not read leaves a visible gap, and the rest of the lineup still stands.
  if (interpretation.unreadRows?.some((row) => row.held)) return null;
  if (!publication || report.session || args.sourceTeamId !== teamId) return null;
  // The author's own post, directly or through a plain repost. A post around somebody else's post can carry older lines.
  const label = text.match(/^\s*RT @(\w{1,15}):/)?.[1];
  if (provenance?.provider !== "fxtwitter" || !["post", "repost"].includes(provenance.postKind) || provenance.quotedTweetId || !provenance.timestampIsOriginal
    || (label && label.toLowerCase() !== provenance.originalAuthor?.toLowerCase())) return null;
  const reading = interpretation.lineContext ?? detectTweetLineContext(text);
  if (reading.context === "practice" || reading.phase === "in_game" || ELSEWHERE.test(text)
    || NOT_TONIGHTS_LINES.some((says) => says(text))) return null;

  // Three full lines and two full pairs, each player once. A fragment can be a change made during a game.
  const rows = interpretation.units.filter((unit) => unit.complete && (unit.situation === "es_forward" && unit.players.length === 3 || unit.situation === "es_defense" && unit.players.length === 2));
  const players = rows.flatMap((unit) => unit.players.map((player) => player.playerId));
  if (rows.filter((unit) => unit.situation === "es_forward").length < 3 || rows.filter((unit) => unit.situation === "es_defense").length < 2
    || new Set(players).size !== players.length || !numberedAsPrinted(text, interpretation.units)) return null;

  // The clock must be the original post's own: its id carries the moment X created it.
  const id = publication.originalIdentity.match(/(?:^|\/status\/)(\d+)$/)?.[1];
  const created = id ? instant(tweetPublicationFromUrl(`https://x.com/i/web/status/${id}`)) : null, posted = instant(publication.originalPublishedAt);
  const seen = instant(report.receivedAt), arrived = instant(args.observedAt), read = instant(report.interpretedAt);
  const firstSeen = instant(provenance.ingestedAt);
  if (id !== provenance.originalTweetId || firstSeen == null || created == null || posted == null || seen == null || arrived == null || read == null || Math.floor(created / 1000) !== Math.floor(posted / 1000)
    || posted > seen || seen > arrived || arrived > read) return null;

  const date = sourceLocalDate(publication.originalPublishedAt, NEW_YORK);
  const own = games.filter((game) => game.homeTeamId === teamId || game.awayTeamId === teamId);
  const today = own.filter((game) => game.date === date || sourceLocalDate(game.scheduledStart, NEW_YORK) === date);
  const game = today[0], start = instant(game?.scheduledStart);
  if (!date || today.length !== 1 || !game || start == null || game.date !== date || sourceLocalDate(game.scheduledStart, NEW_YORK) !== date
    || !["scheduled", "pregame"].includes(game.phase) || game.actualStart
    || (report.gameId != null && report.gameId !== game.id) || read >= start || firstSeen >= start || start - posted > GAME_DAY_WINDOW_MS) return null;

  const opponentId = game.homeTeamId === teamId ? game.awayTeamId : game.homeTeamId;
  // "New York" can be two clubs, and "Isles vs. Canes" leads with the other one. Neither says whose lineup or which opponent.
  let ownAt = Infinity, opponentAt = Infinity, unclear = false;
  for (const { pattern, clubs } of labels.values()) {
    const at = text.search(pattern);
    if (at < 0) continue;
    if (clubs.has(teamId)) ownAt = Math.min(ownAt, at);
    else if (!clubs.has(opponentId)) return null;
    else if (clubs.size > 1) unclear = true;
    else opponentAt = Math.min(opponentAt, at);
  }
  const opponentNamed = opponentAt < Infinity;
  // "Habs lines vs. Sabres" leads with a name; "Isles vs. Canes" leads with the opponent.
  const versus = text.search(/(?<![\p{L}\p{N}])(?:vs?\.?|versus|against|at|@)(?=\s)/iu);
  if (unclear && !opponentNamed || opponentAt < ownAt && !(versus >= 0 && versus < opponentAt)) return null;
  // Whoever is named after "vs." or "at" must be a name for tonight's opponent. An unknown nickname refuses.
  const opponents = [...text.matchAll(/(?<![\p{L}\p{N}])(?:vs?\.?|versus|against|(?:at|@)(?=\s))\s+(?:the\s+)?#?(?=\p{L})/giu)].map((hit) => text.slice(hit.index! + hit[0].length));
  if (opponents.some((rest) => ![...labels.values()].some(({ pattern, clubs }) => (clubs.has(opponentId) || clubs.has(teamId)) && rest.search(pattern) === 0))) return null;
  // Something must speak of a game. "How they're lining up" alone can be a practice that never says so.
  if (!opponentNamed && !reading.context && !GAME_WORDS.test(text)) return null;

  const lead = text.match(/^[^\r\n]*\S/)?.[0];
  if (!lead) return null;
  return { fields: { opponentId, date, timezone: NEW_YORK }, spans: [{ start: 0, end: lead.length, text: lead }], basis: [SINGLE_GAME_DAY] };
}
