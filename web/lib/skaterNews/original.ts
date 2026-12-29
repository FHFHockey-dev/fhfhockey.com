import { BEAT_REPORTER_REVIEWS } from "lib/lines/beatReporters";
import { timestampMicros } from "lib/projections/evidenceTime";
import { normalizeIdentityName } from "lib/sources/playerIdentity";
import { easternReportDate, verifiedOriginalTweetUrl } from "lib/sources/projectedLineups";
import { REMAINS_OUT_SINCE } from "lib/sources/remainsOutStart";
import { tweetPipelineFlags, type TweetInterpretation } from "lib/sources/tweetInterpretation";
import type { TweetNewsAutomationPlayer as Player, TweetNewsAutomationReviewRow as Review } from "lib/sources/tweetNewsAutomation";
import { readTweetNewsRosterEvidence, type TweetNewsRosterEvidence as Receipt } from "lib/sources/tweetNewsRosterEvidence";
import { tweetPublicationFromUrl } from "lib/sources/tweetPublicationTime";
import { teamsInfo } from "lib/teamsInfo";

// RC moves the activation forward before a later launch. Neither the relay nor the job's clock can admit older drafts.
export const SKATER_NEWS_START = Math.max(Date.parse("2027-01-01T05:00:00.000Z"), Date.parse(REMAINS_OUT_SINCE));
export const skaterPositions = ["C", "L", "R", "LW", "RW", "D"];
const handle = (value: string | null | undefined) => value?.replace(/^@/, "").toLowerCase();

function oneClubReporter(row: Review) {
  const reviews = BEAT_REPORTER_REVIEWS.filter(entry => entry.handle === handle(row.source_handle));
  const review = reviews.length === 1 ? reviews[0] : null;
  return review?.verdict === "beat" && review.teamAbbrevs.length === 1 && review.teamAbbrevs[0] === row.team_abbreviation ? review : null;
}

export function needsPlayerDirectory(row: Review): boolean {
  const roster = readTweetNewsRosterEvidence(row);
  return !roster || Boolean(roster.clubFromFullNames && row.review_status === "pending" && tweetPipelineFlags().publishing
    && Date.parse(roster.publishedAt ?? "") >= SKATER_NEWS_START && oneClubReporter(row));
}

// The snapshot capture key survives review sync, including the original team, game and date.
// line_source_snapshots prepends its source key. A retainedGameId by itself is insufficient.
export function skaterOriginal(row: Review, roster: Receipt, sourceUrl: string | null, nowIso: string) {
  if (!tweetPipelineFlags().publishing || row.review_status !== "pending" || row.parser_classification === "goalie_start"
    || !row.team_id || !row.team_abbreviation || teamsInfo[row.team_abbreviation]?.id !== row.team_id
    || !roster.publishedAt || !roster.players.length || roster.reviewSpans.length || roster.proseNamesakeInitials?.length
    || new Set(roster.players.map(p => p.id)).size !== roster.players.length
    || roster.players.some(p => p.team_id !== row.team_id || !skaterPositions.includes(p.position ?? ""))) return null;
  const url = verifiedOriginalTweetUrl(sourceUrl);
  const publishedAt = tweetPublicationFromUrl(url);
  const author = url?.split("/")[3]?.toLowerCase();
  const id = url?.split("/")[5];
  const meta = row.metadata;
  const reading = meta?.retainedInterpretation as Partial<TweetInterpretation> | undefined;
  const identity = reading?.identityContext;
  const gameId = meta?.retainedGameId;
  if (!url || !publishedAt || !author || !id || handle(row.source_handle) !== author
    // The permitted capture proof is for the wrapper only. It cannot establish the author of a quote.
    || roster.source !== "wrapper" || meta?.primaryTextSource === "quoted_oembed" || meta?.quotedTweetId
    || row.quoted_text || row.quoted_tweet_url || row.raw_text && row.raw_text.trim() !== roster.text
    || row.tweet_id !== id || verifiedOriginalTweetUrl(row.source_url) !== url
    || (row.tweet_url !== "https://twitter.com/i/web/status/" + id && verifiedOriginalTweetUrl(row.tweet_url) !== url)
    || (meta?.wrapperAuthorHandle != null && (typeof meta.wrapperAuthorHandle !== "string" || handle(meta.wrapperAuthorHandle) !== author))
    || identity?.basis !== "publication_roster" || !identity.sourcePublishedAt || typeof identity.eventRosterRevision !== "string"
    || timestampMicros(identity.sourcePublishedAt) !== timestampMicros(publishedAt)
    || timestampMicros(roster.publishedAt) !== timestampMicros(publishedAt)
    || !(Date.parse(publishedAt) >= SKATER_NEWS_START && Date.parse(row.source_created_at ?? "") >= Date.parse(publishedAt)
      && Date.parse(row.source_created_at!) <= Date.parse(nowIso))
    || reading?.clubGoalieGraphic || reading?.reportedGoalieDates?.length || reading?.events?.some(e => e.kind === "goalie")
    || reading?.units?.some(u => u.situation === "goalie")) return null;
  const date = easternReportDate(publishedAt);
  const parts = row.source_row_key?.split(":");
  if (!parts || !(row.source_table === "lines_ccc" && parts.length === 7
    || row.source_table === "line_source_snapshots" && parts.length === 8 && /^[\w-]+$/.test(parts[0]!))) return null;
  const key = parts.slice(-7);
  if (row.snapshot_date !== date || key[0] !== date || key[1] !== String(row.team_id)
    || key[2] !== String(gameId ?? "no-game") || key[3] !== row.tweet_id || key[4] !== "no-quoted-tweet"
    || key[5] !== row.parser_classification || key[6] !== "accepted"
    || !(gameId === null || typeof gameId === "number" && Number.isSafeInteger(gameId) && gameId > 0)) return null;
  const dated = identity.eventRosterRevision.split("|").map(entry => entry.split(":"));
  if (roster.players.some(p => {
    const matches = dated.filter(parts => parts[0] === String(p.id));
    const entry = matches[0];
    return matches.length !== 1 || !entry || entry[1] !== p.fullName || entry[2] !== p.lastName
      || entry[3] !== String(row.team_id) || entry[4] !== p.position;
  })) return null;
  return { id, url, author, publishedAt, gameId, date, teamId: row.team_id, club: row.team_abbreviation, dated };
}

// Require exactly one dated identity. The current directory can veto a conflict but never fill a gap.
function uniqueSlot(text: string, player: Player, directory: Player[], dated: string[][]) {
  const name = normalizeIdentityName(text);
  const matches = (names: (string | undefined)[]) => names.some(value => value && normalizeIdentityName(value) === name);
  const then = dated.filter(([, full, last, , , ...aliases]) => matches([full, last, ...aliases]));
  const today = directory.filter(p => matches([p.fullName, p.lastName, ...p.aliases ?? []]));
  return !!name && then.length === 1 && then[0]![0] === String(player.id)
    && today.length === 1 && today[0]!.id === player.id && today[0]!.team_id === player.team_id && today[0]!.position === player.position;
}

export function clubConfirmedByReporter(row: Review, roster: Receipt, sourceUrl: string | null, players: Player[],
  subcategory: string | null, verifiedUnits: number[], nowIso: string): boolean {
  const review = oneClubReporter(row);
  const original = skaterOriginal(row, roster, sourceUrl, nowIso);
  const reading = row.metadata?.retainedInterpretation as Partial<TweetInterpretation> | undefined;
  const pp = subcategory === "POWER PLAY";
  if (!review || !review.reviewedAt || !original?.gameId || !(Date.parse(review.reviewedAt) <= Date.parse(original.publishedAt))
    || row.parser_classification !== (pp ? "power_play" : "lineup") || reading?.context !== "game"
    || !["POWER PLAY", "FORWARD LINES", "DEFENSE PAIRS", "WARMUP LINES"].includes(subcategory ?? "")
    || reading.lineContext?.context === "practice" || reading.lineContext?.phase === "in_game"
    || reading.unresolved?.length || reading.unreadRows?.length || reading.excludedUnits?.length
    || typeof reading.rosterRevision !== "string" || !reading.units?.length || verifiedUnits.length !== reading.units.length || !players.length) return false;

  // Consume the complete text including the gaps around the verified slots. An extra name,
  // unexplained prose or a missing place must not disappear just because intake missed it.
  const positions = reading.rosterRevision.split("|").map(entry => entry.split(":"));
  const seen = new Set<number>();
  let cursor = 0;
  for (const unit of reading.units) {
    const count = unit.situation === "pp" ? 5 : unit.situation === "es_forward" ? 3 : unit.situation === "es_defense" ? 2 : 0;
    if (!count || pp !== (unit.situation === "pp") || unit.players.length !== count) return false;
    for (const [index, slot] of unit.players.entries()) {
      const span = unit.evidence[index]!;
      const gap = roster.text.slice(cursor, span.start);
      const heading = pp ? /^(?:(?:power[- ]play(?: units?)?|pp(?: units?)?)\s*[12]?\s*(?:tonight)?[:\s]*){1,2}$/i
        : /^(?:(?:projected lines|forward lines|line rushes|line combos|line combinations|defen[cs]e pairs|warmup lines)(?: tonight)?[:\s]*)?[1-4]?[.:)]?$/i;
      if (span.start < cursor || (index === 0 ? gap.trim() && !heading.test(gap.trim()) : !/^[\s,–—/|-]+$/.test(gap))) return false;
      const player = roster.players.find(p => p.id === slot.playerId);
      if (!player || seen.has(player.id) || !uniqueSlot(span.text, player, players, original.dated)) return false;
      const slots = positions.filter(entry => entry[0] === String(player.id));
      if (slots.length !== 1 || slots[0]![1] !== player.fullName || slots[0]![3] !== String(player.team_id)
        || slots[0]![4] !== player.position || (!pp && (unit.situation === "es_defense") !== (player.position === "D"))) return false;
      seen.add(player.id);
      cursor = span.end;
    }
  }
  return seen.size === roster.players.length && !roster.text.slice(cursor).trim();
}
