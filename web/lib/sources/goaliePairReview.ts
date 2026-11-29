import { timestampMicros } from "lib/projections/evidenceTime";
import { createHash } from "node:crypto";
import type { ProtectedGoalieReadScope, ProjectionReport } from "lib/sources/projectedLineups";
import { reportedNamedGoalieBackupPair } from "lib/sources/reportedGoalieStart";
import { tweetNewsPhraseDictionary } from "lib/sources/tweetNewsPhraseDictionary";
import { readTweetNewsRosterEvidence } from "lib/sources/tweetNewsRosterEvidence";
import { readAnswerKeyRecord } from "lib/sources/tweetSwipeTrainer";

type PairReviewRow = {
  id: string;
  tweet_id: string | null;
  quoted_tweet_id: string | null;
  review_status: "reviewed" | "ignored" | "pending";
  created_at: string;
  source_created_at: string | null;
  reviewed_at: string | null;
  updated_at: string;
  review_text: string | null;
  raw_text: string | null;
  enriched_text: string | null;
  quoted_text: string | null;
  reviewed_category: string | null;
  reviewed_subcategory: string | null;
  parser_filter_status: string | null;
  team_id: number | null;
  review_assignments: Array<{
    category?: string; subcategory?: string; playerIds?: number[];
    id?: string; ruleId?: string; confidence?: string; autoPublish?: boolean; notes?: string;
    highlightPhrases?: string[]; requiredEvidence?: string[];
  }> | null;
  selected_highlights: unknown[] | null;
  notes: string | null;
  metadata: Record<string, unknown> | null;
};
const MAX_REVIEW_KEYS = 80;
const MAX_REVIEW_ROWS = 120;
const sameText = (a: unknown, b: string) => typeof a === "string" && a.trim() === b.trim();
const stamp = (text: string) => createHash("sha256").update(text).digest("hex");

function onlyGeneratedSkaterSuggestions(row: PairReviewRow, report: ProjectionReport) {
  const { review_assignments: suggestions, selected_highlights: selected } = row;
  if (!suggestions?.length || !selected || row.tweet_id !== report.provenance?.originalTweetId
    || row.team_id !== report.teamId || row.parser_filter_status !== "accepted") return false;
  const roster = readTweetNewsRosterEvidence(row);
  if (roster?.source !== "wrapper" || !sameText(roster.text, report.text) || !roster.publishedAt
    || Date.parse(roster.publishedAt) !== Date.parse(report.originalPublishedAt ?? "")) return false;
  // The ordinary editor does not write rule metadata and its review status transition
  // is tracked separately. Bind these pending suggestions to their dated skaters.
  const events = report.interpretation.events ?? [];
  return selected.length === suggestions.length && suggestions.every((claim, index) => {
    if (!claim || claim.category !== "INJURY" && claim.category !== "RETURN") return false;
    const rule = tweetNewsPhraseDictionary.find(rule => rule.id === claim.ruleId);
    if (!rule || claim.id !== `auto-${rule.id}` || claim.category !== rule.category
      || claim.subcategory !== rule.subcategory || claim.confidence !== rule.confidence
      || claim.autoPublish !== rule.autoPublish || claim.notes !== `Matched phrase rule ${rule.id}.`
      || claim.requiredEvidence?.length !== 1 || claim.requiredEvidence[0] !== "player"
      || claim.highlightPhrases?.length !== 1 || claim.highlightPhrases[0] !== selected[index]
      || !rule.phrases.some(phrase => phrase === selected[index]) || !claim.playerIds?.length) return false;
    return claim.playerIds.every(id => roster.players.some(player => player.id === id && player.team_id === report.teamId
      && /^(C|L|R|D|F|LW|RW)$/.test(player.position ?? ""))
      && !events.some(event => event.kind === "goalie" && event.playerId === id)
      && events.some(event => event.kind === "injury" && event.playerId === id && event.teamId === report.teamId));
  });
}

function clubBulletinBody(row: PairReviewRow, report: ProjectionReport) {
  const original = report.provenance?.originalTweetId;
  const author = report.originalUrl?.split("/")[3]?.toLowerCase();
  if (!original || !author) return false;
  const normalize = (value: string) => value.trim().replace(/^RT @([A-Za-z0-9_]{1,15}):[ \t]*/i,
    (prefix, handle: string) => handle.toLowerCase() === author ? "" : prefix)
    .replace(/\s+(?:https?:\/\/t\.co\/|pic\.twitter\.com\/)\w+$/iu, "").trim();
  const bodies = row.tweet_id === original ? [row.review_text, row.raw_text, row.enriched_text]
    : row.quoted_tweet_id === original ? [row.quoted_text] : [];
  return bodies.some(body => body && normalize(body) === normalize(report.text));
}

function matchingClubSuggestion(row: PairReviewRow, report: ProjectionReport) {
  const starter = report.interpretation.events?.find(event => event.goalieClubMatchup);
  return !!starter && row.review_status === "pending" && row.metadata?.goalieNewsReviewCustody === "source_only"
    && row.team_id === report.teamId && clubBulletinBody(row, report) && !!row.review_assignments?.length
    && row.review_assignments.every(claim => claim.id === "auto-goalie-start-confirmed" && claim.ruleId === "goalie-start-confirmed"
      && claim.category === "GOALIE START" && claim.subcategory === "CONFIRMED STARTER"
      && claim.playerIds?.length === 1 && claim.playerIds[0] === starter.playerId);
}

function decision(row: PairReviewRow, report: ProjectionReport, scope: ProtectedGoalieReadScope, asOf: number, matched: Map<string, bigint>): { at: number; permits: boolean } | null {
  const original = report.provenance?.originalTweetId;
  const at = Date.parse(row.reviewed_at ?? "");
  const created = Date.parse(row.created_at);
  const updated = Date.parse(row.updated_at);
  const posted = Date.parse(report.originalPublishedAt ?? "");
  if (!original || created > asOf) return null;
  const direct = row.tweet_id === original;
  const quoted = row.quoted_tweet_id === original;
  if (!direct && !quoted) return null;
  const exact = report.interpretation.events?.some(event => event.goalieClubMatchup) ? clubBulletinBody(row, report) : direct ? [row.review_text, row.raw_text, row.enriched_text].some(text => sameText(text, report.text))
    : sameText(row.quoted_text, report.text);
  const answer = readAnswerKeyRecord(row.metadata);
  const answerText = answer?.input.text;
  // The actual trainer pins its complete displayed input. On a quote item this can be
  // the carrier text followed by the exact quoted body, and its clock may be the source row's.
  const base = row.enriched_text ?? row.raw_text ?? row.review_text ?? "";
  const combined = row.quoted_text && !base.includes(row.quoted_text) ? `${base}\n${row.quoted_text}` : base;
  const trainerClock = answer?.input.publishedAt ? Math.floor(Date.parse(answer.input.publishedAt) / 1000) : null;
  const pinned = answer && typeof answerText === "string"
    && (sameText(answerText, report.text) || quoted && exact && sameText(answerText, combined))
    && answer.textSha256 === stamp(answerText) && [original, row.tweet_id].includes(answer.tweetId)
    && (trainerClock === null || trainerClock === Math.floor(posted / 1000)
      || exact && trainerClock === Math.floor(Date.parse(row.source_created_at ?? "") / 1000));
  const bodyDrift = !exact && !pinned;
  // A differing sibling quote is another source version. A direct item still owns
  // this original ID, so earlier human goalie review can hold the changed copy.
  if (bodyDrift && !direct) return null;
  const directPriorKey = bodyDrift && direct && answer && typeof answerText === "string"
    && sameText(answerText, combined) && answer.textSha256 === stamp(answerText) && answer.tweetId === original;
  const events = report.interpretation.events ?? [];
  const singleStarter = events.find(event => event.goalieObservationContinuation || event.goalieClubMatchup);
  const standalone = Boolean(report.interpretation.clubGoalieGraphic) || reportedNamedGoalieBackupPair(report.text)?.standalone === true
    || Boolean(singleStarter && !events.some(event => event.kind !== "goalie"));
  const claims = row.review_assignments ?? [];
  const goalieClaims = claims.filter(claim => claim.category === "GOALIE START");
  const onGoalies = (pinned || directPriorKey) && ((answer.expected.goalies?.length ?? 0) > 0
    || answer.expected.category === "GOALIE START" || answer.parsed.category === "GOALIE START");
  const onStarter = singleStarter && (claims.some(claim => claim.playerIds?.includes(singleStarter.playerId))
    || !!(pinned || directPriorKey) && answer?.expected.players?.some(player => player.playerId === singleStarter.playerId));
  const knownOtherOnly = !standalone && !onGoalies && !onStarter && !goalieClaims.length
    && row.reviewed_category && row.reviewed_category !== "GOALIE START";
  if (!Number.isFinite(created) || !Number.isFinite(updated) || updated < created || updated > asOf) {
    // A row overwritten after the read's clock cannot tell us the earlier editorial state.
    return !knownOtherOnly || row.review_status === "ignored" ? { at: asOf, permits: false } : null;
  }
  if (row.review_status === "pending") {
    const metadata = row.metadata;
    const sourceOnly = metadata?.goalieNewsReviewCustody === "source_only" && exact;
    const receiptedClubSuggestion = matched.has(row.id) && matched.get(row.id) === timestampMicros(row.updated_at)
      && matchingClubSuggestion(row, report);
    const machineSuggestions = sourceOnly && (receiptedClubSuggestion || !standalone && onlyGeneratedSkaterSuggestions(row, report));
    const editorialFields = row.reviewed_at != null || row.reviewed_category != null || row.reviewed_subcategory != null
      || row.notes != null || metadata?.answerKey != null
      || !machineSuggestions && (!!row.review_assignments?.length || !!row.selected_highlights?.length);
    // The database trigger stamps a fresh source-only row and preserves that custody
    // through duplicate source sync. A newer clock alone then records machine delivery.
    const machineOnly = sourceOnly && !editorialFields
      && Array.isArray(row.review_assignments) && Array.isArray(row.selected_highlights);
    const priorFootprint = (updated > created && !machineOnly) || editorialFields || metadata?.goalieNewsReviewCustody === "protected_decision"
      || !!pinned || !!directPriorKey;
    return !knownOtherOnly && priorFootprint ? { at: updated, permits: false } : null;
  }
  if (!Number.isFinite(at) || at < posted || at > updated) return { at: updated, permits: false };
  if (row.review_status === "ignored") return { at, permits: false };
  if (row.review_status !== "reviewed") return null;
  if (bodyDrift) {
    return onGoalies || onStarter || goalieClaims.length || row.reviewed_category === "GOALIE START" || (standalone && !knownOtherOnly)
      ? { at, permits: false } : null;
  }
  const goalies = report.interpretation.events?.filter(event => event.goalieNamedBackupPair) ?? [];
  const starter = singleStarter?.playerId ?? goalies.find(event => event.goalieRole === "starter")?.playerId;
  const backup = goalies.find(event => event.goalieRole === "backup")?.playerId;
  if (!starter || (!singleStarter && !backup)) return { at, permits: false };
  if (pinned && Math.floor(Date.parse(answer.labeledAt) / 1000) === Math.floor(at / 1000)) {
    const expected = answer.expected;
    const slots = expected.goalies ?? [];
    if (!onGoalies) return (onStarter || standalone && answer.verdict === "wrong") ? { at, permits: false } : null;
    const game = expected.game;
    const opponent = scope.game.homeTeamId === report.teamId ? scope.game.awayTeamId : scope.game.homeTeamId;
    const permits = slots[0]?.playerId === starter && (singleStarter ? slots.length === 1 : slots.length === 2 && slots[1]?.playerId === backup)
      && expected.category === "GOALIE START" && expected.subcategory === "CONFIRMED STARTER"
      && (expected.teamId === undefined || expected.teamId === report.teamId)
      && (expected.context == null || expected.context === "game" || expected.context === "warmup")
      && (game?.gameId == null || game.gameId === report.gameId) && (game?.date == null || game.date === report.date)
      && (game?.opponentTeamId == null || game.opponentTeamId === opponent);
    return { at, permits };
  }
  // A newer manual save can leave old trainer metadata in place; use only its current reported assignment.
  if (!exact) return null;
  if (goalieClaims.length) {
    const [claim] = goalieClaims;
    return { at, permits: goalieClaims.length === 1 && claim?.subcategory === "CONFIRMED STARTER"
      && claim.playerIds?.length === 1 && claim.playerIds[0] === starter };
  }
  if (onStarter || row.reviewed_category === "GOALIE START" || (standalone && row.reviewed_category)) return { at, permits: false };
  return null;
}

/**
 * Check qualified goalie pairs and explicit starts following an observation. One bounded query uses the indexed tweet IDs
 * already present in the selected reports and their retained native lineage, plus
 * quote siblings attached by the exact indexed quoted source ID.
 */
export async function withheldProtectedGoalieReports(supabase: any, reports: ProjectionReport[], lineage: ProjectionReport[], scope: ProtectedGoalieReadScope) {
  const candidates = reports.filter(report => report.interpretation.events?.some(event => event.goalieNamedBackupPair || event.goalieObservationContinuation || event.goalieClubMatchup));
  const withheld = new Set<string>();
  if (!candidates.length) return withheld;
  const byOriginal = new Map<string, Set<string>>();
  for (const report of candidates) {
    const id = report.provenance?.originalTweetId;
    if (id && /^\d{15,25}$/.test(id)) byOriginal.set(id, new Set());
    else withheld.add(report.key);
  }
  for (const report of lineage) {
    const native = report.provenance;
    const relays = native?.originalTweetId && byOriginal.get(native.originalTweetId);
    const relay = native?.relayTweetId;
    if (relays && relay && /^\d{15,25}$/.test(relay)) relays.add(relay);
  }
  const ids = [...new Set([...byOriginal.entries()].flatMap(([original, relays]) => [original, ...relays]))];
  if (!ids.length) return withheld;
  const at = Date.parse(scope.asOf);
  if (!Number.isFinite(at) || ids.length > MAX_REVIEW_KEYS) return new Set(candidates.map(report => report.key));
  try {
    const { data, error } = await supabase.from("tweet_pattern_review_items").select(
      "id,tweet_id,quoted_tweet_id,review_status,reviewed_at,created_at,source_created_at,updated_at,review_text,raw_text,enriched_text,quoted_text,team_id,parser_filter_status,reviewed_category,reviewed_subcategory,review_assignments,selected_highlights,notes,metadata"
    ).or(`tweet_id.in.(${ids.join(",")}),quoted_tweet_id.in.(${[...byOriginal.keys()].join(",")})`)
      .in("review_status", ["pending", "reviewed", "ignored"]).lte("created_at", scope.asOf)
      .order("id").limit(MAX_REVIEW_ROWS + 1);
    if (error || !Array.isArray(data) || data.length > MAX_REVIEW_ROWS) throw new Error("Incomplete goalie source review");
    const rows = data as PairReviewRow[];
    const targets = rows.filter(row => candidates.some(report => matchingClubSuggestion(row, report))).map(row => row.id);
    const matched = new Map<string, bigint>();
    if (targets.length) {
      try {
        const result = await supabase.from("matched_goalie_lineup_news_suggestions_v1").select("review_id,review_updated_at")
          .in("review_id", targets).limit(targets.length + 1);
        if (!result.error && Array.isArray(result.data) && result.data.length <= targets.length) {
          for (const row of result.data) {
            const revision = timestampMicros(row.review_updated_at ?? "");
            if (revision == null || !targets.includes(row.review_id) || matched.has(row.review_id)) {
              matched.clear();
              break;
            }
            matched.set(row.review_id, revision);
          }
        }
      } catch {
        // Only this suggestion-dependent exception fails closed.
        matched.clear();
      }
    }
    for (const report of candidates) {
      if (!byOriginal.has(report.provenance?.originalTweetId ?? "")) continue;
      if (report.interpretation.events?.some(event => event.goalieClubMatchup) && !rows.some(row => clubBulletinBody(row, report))) {
        withheld.add(report.key);
        continue;
      }
      const decisions = rows.flatMap(row => decision(row, report, scope, at, matched) ?? []);
      const newest = Math.max(...decisions.map(record => record.at));
      if (decisions.some(record => record.at === newest && !record.permits)) withheld.add(report.key);
    }
  } catch {
    for (const report of candidates) withheld.add(report.key);
  }
  return withheld;
}
