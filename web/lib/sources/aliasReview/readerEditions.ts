import { fetchAllSupabasePages } from "lib/supabase/pagination";
import type { NewsFeedItemPlayer, NewsFeedItemRow } from "lib/newsFeed";
import { sameScheduleIdentity, type LineClaim, type LineGame } from "lib/lines/types";
import type { ProjectionReport } from "../projectedLineups";
import type { TweetPlayerEvent } from "../tweetPlayerEvents";
import type { TweetInterpretation, TweetUnit } from "../tweetInterpretation";
import { groupedAliasReviewEnabled, refreshAliasSwitches } from "./flags";

export type NewsSubjectChange = {
  eventBefore: TweetPlayerEvent | null;
  eventAfter: TweetPlayerEvent;
  linkBefore: NewsFeedItemPlayer | null;
  linkAfter: NewsFeedItemPlayer;
  clearSpan: { start: number; end: number; text: string };
};
export type NewsAliasSubject = { correctionId: string; playerId: number; teamId: number | null; span: NewsSubjectChange["clearSpan"] };

export const NEWS_CARD_COLUMNS = ["id", "source_review_item_id", "source_tweet_id", "source_url", "tweet_url", "source_label", "source_account",
  "team_id", "team_abbreviation", "headline", "blurb", "category", "subcategory", "card_status", "observed_at", "published_at", "metadata", "created_at", "updated_at"];
export const NEWS_LINK_COLUMNS = ["id", "news_item_id", "player_id", "player_name", "team_id", "role", "created_at", "updated_at"];
export const NEWS_REVIEW_COLUMNS = ["id", "source_table", "source_row_key", "source_key", "source_handle", "source_account", "source_label",
  "author_name", "source_created_at", "tweet_id", "tweet_url", "source_url", "quoted_tweet_id", "quoted_tweet_url", "team_id", "team_abbreviation",
  "parser_classification", "parser_filter_status", "parser_filter_reason", "review_text", "raw_text", "enriched_text", "quoted_text", "review_status",
  "reviewed_category", "reviewed_subcategory", "selected_highlights", "review_assignments", "notes", "metadata", "created_at", "updated_at", "reviewed_at"];

type LinesUnitsChange = { unitBefore: TweetUnit | null; unitAfter: TweetUnit; clearSpan: NewsSubjectChange["clearSpan"] };
export type ReaderEffect = {
  surface: "news" | "lines";
  key: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
};

type ReaderEdition = {
  correction_id: string;
  reader_key: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  created_at: string;
  supersedes_correction_id: string | null;
};

export const aliasReaderEditionsEnabled = groupedAliasReviewEnabled;

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, ordered(item)]));
}

export function sameReaderFields(a: unknown, b: unknown): boolean {
  return JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
}

export async function readAliasReaderEditions(db: any, surface: ReaderEffect["surface"], keys: string[], asOf?: string) {
  await refreshAliasSwitches();
  if (!aliasReaderEditionsEnabled() || !keys.length) return new Map<string, ReaderEdition[]>();
  const result = new Map<string, ReaderEdition[]>();
  for (let offset = 0; offset < keys.length; offset += 100) {
    const batch = keys.slice(offset, offset + 100);
    const rows = await fetchAllSupabasePages<ReaderEdition>(({ from, to }) => {
      const query = db.from("player_alias_review_reader_editions")
        .select("correction_id,reader_key,before,after,created_at,supersedes_correction_id").eq("surface", surface).in("reader_key", batch);
      return (asOf ? query.lte("created_at", asOf) : query).order("reader_key").order("created_at").order("correction_id").range(from, to);
    });
    const superseded = new Set(rows.flatMap(row => row.supersedes_correction_id ? [`${row.reader_key}:${row.supersedes_correction_id}`] : []));
    for (const row of rows) {
      if (superseded.has(`${row.reader_key}:${row.correction_id}`) || (!row.supersedes_correction_id && !Object.keys(row.after).length)) continue;
      const entries = result.get(row.reader_key) ?? [];
      entries.push(row);
      result.set(row.reader_key, entries);
    }
  }
  return result;
}

// Readers compare the stored owner edition before attaching a correction. A native writer's newer
// physical edition always wins, even if it happens to display the same corrected values.
export function newsAliasBaseline<T extends NewsFeedItemRow>(row: T, links: NewsFeedItemPlayer[]) {
  return { row, links: [...links].sort((a, b) => a.id.localeCompare(b.id)) };
}

export function applyNewsAliasEditions(row: NewsFeedItemRow, links: NewsFeedItemPlayer[], review: unknown, editions: ReaderEdition[]) {
  if (!editions.length) return { row, players: links, correctionIds: [], subjects: [] };
  let current = row;
  let players = links;
  const correctionIds: string[] = [];
  const subjects: NewsAliasSubject[] = [];
  const baseline = newsAliasBaseline(row, links);
  for (const edition of editions) {
    if (!sameReaderFields(edition.before.card, baseline) || !sameReaderFields(edition.before.review, review)) continue;
    const change = edition.after.subject as NewsSubjectChange | undefined;
    if (!change && edition.supersedes_correction_id) correctionIds.push(edition.correction_id);
    if (!change?.eventAfter || !change.linkAfter) continue;
    const stored = (current.metadata?.interpretation ?? { version: "alias-review", events: [], unresolved: [] }) as Partial<TweetInterpretation>;
    const events = [...stored.events ?? []];
    if (change.eventBefore) {
      const index = events.findIndex(event => sameReaderFields(event, change.eventBefore));
      if (index < 0) continue;
      events[index] = change.eventAfter;
    } else if (!events.some(event => sameReaderFields(event.claimAnchor?.subjectSpan, change.clearSpan))) {
      events.push(change.eventAfter);
    } else continue;
    if (change.linkBefore) {
      const index = players.findIndex(link => sameReaderFields(link, change.linkBefore));
      if (index < 0) continue;
      players = players.map((link, i) => i === index ? change.linkAfter : link);
    } else if (!players.some(link => link.player_id === change.linkAfter.player_id && link.role === change.linkAfter.role)) {
      players = [...players, change.linkAfter];
    }
    const unresolved = (stored.unresolved ?? []).filter(span => !sameReaderFields({ start: span.start, end: span.end, text: span.text }, change.clearSpan));
    current = { ...current, metadata: { ...current.metadata, interpretation: { ...stored, events, unresolved } } };
    correctionIds.push(edition.correction_id);
    subjects.push({ correctionId: edition.correction_id, playerId: change.eventAfter.playerId,
      teamId: change.eventAfter.teamId ?? null, span: change.clearSpan });
  }
  return { row: current, players, correctionIds, subjects };
}

export function applyLegacyAliasEditions(report: ProjectionReport, editions: ReaderEdition[]) {
  let current = report;
  for (const edition of editions) {
    if (!sameReaderFields(edition.before.report, report)) continue;
    const change = edition.after.unit as LinesUnitsChange | undefined;
    if (!change && edition.supersedes_correction_id) current = { ...current, aliasCorrectionIds: [...current.aliasCorrectionIds ?? [], edition.correction_id] };
    if (!change?.unitAfter) continue;
    const units = [...current.interpretation.units];
    if (change.unitBefore) {
      const index = units.findIndex(unit => sameReaderFields(unit, change.unitBefore));
      if (index < 0) continue;
      units[index] = change.unitAfter;
    } else if (!units.some(unit => unit.number === change.unitAfter.number && unit.situation === change.unitAfter.situation && unit.group === change.unitAfter.group)) {
      units.push(change.unitAfter);
    } else continue;
    const unresolved = current.interpretation.unresolved.filter(span => !sameReaderFields({ start: span.start, end: span.end, text: span.text }, change.clearSpan));
    current = { ...current, aliasCorrectionIds: [...current.aliasCorrectionIds ?? [], edition.correction_id],
      interpretation: { ...current.interpretation, units, unresolved } };
  }
  return current;
}

export function applySnapshotAliasEditions(claim: LineClaim, game: LineGame, parent: { entryId: string | null; ppId: string | null }, editions: ReaderEdition[]) {
  let current = claim;
  for (const edition of editions) {
    const views = edition.before.views as Array<{ gameId: number; scheduleIdentity: string; entryId: string | null; ppId: string | null }> | undefined;
    if (!views?.some(view => view.gameId === game.id && view.entryId === parent.entryId && view.ppId === parent.ppId
      && sameScheduleIdentity(view.scheduleIdentity, game.scheduleIdentity))
      || !sameReaderFields(edition.before.claim, claim)) continue;
    const successor = edition.after.claim as LineClaim | undefined;
    if (!successor && edition.supersedes_correction_id) {
      current = { ...current, aliasCorrectionIds: [...current.aliasCorrectionIds ?? [], edition.correction_id] };
      continue;
    }
    if (!successor || current.id !== claim.id) continue;
    current = { ...successor, id: `${claim.id}:alias:${edition.correction_id}`, aliasCorrectionIds: [edition.correction_id],
      time: { ...successor.time, interpretedAt: edition.created_at } };
  }
  return current;
}
