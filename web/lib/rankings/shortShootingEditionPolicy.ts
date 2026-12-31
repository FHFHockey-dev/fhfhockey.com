import supabase from "lib/supabase/server";
import { SHORT_SHOOTING_METHODOLOGY_VERSION, type ContextualRankingMetricKey } from "./metricDefinitions";
import { completePublicationCount, PAIRED_RANKING_WINDOWS, RANKING_PUBLICATIONS_TABLE, type RankingPublicationRow } from "./rankingPublications";
import type { ContextualRankingsRequest } from "./rankingTypes";

type Context = Pick<ContextualRankingsRequest, "season" | "asOfDate" | "strength" | "window" | "windowScope">;
export type ShortShootingEditionPolicy = (request: Context, snapshotDate: string) => boolean;
const TTL = 15_000;
const LIMIT = 1000;
type Marker = Pick<RankingPublicationRow, "surface" | "snapshot_date" | "window_type" | "window_size" |
  "status" | "min_gp" | "min_toi_seconds" | "expected_entities" | "written_entities" | "expected_rows" |
  "db_written_rows" | "started_at" | "completed_at" | "methodology_version">;
type Edition = { date: string; next: boolean };
const cache = new Map<string, {expires: number; value: Promise<Edition[]>}>();
export function clearShortShootingEditionPolicyCacheForTests() { cache.clear(); }

function completeEditions(markers: Marker[]): Edition[] {
  const grouped = new Map<string, Marker[]>();
  for (const row of markers) {
    const list = grouped.get(row.snapshot_date) ?? [];
    list.push(row);
    grouped.set(row.snapshot_date, list);
  }
  const editions: Edition[] = [];
  for (const [date, rows] of grouped) {
    const composite = rows.filter(row => row.surface === "skater_composite_ratings" && row.window_type === "season" && row.window_size === 0);
    if (composite.length !== 1 || completePublicationCount(composite[0]) == null) continue;
    const count = composite[0].expected_entities;
    const started = Date.parse(composite[0].started_at);
    const rankings = PAIRED_RANKING_WINDOWS.map(window => rows.filter(row =>
      row.surface === "entity_metric_rankings" && row.window_type === window.window_type && row.window_size === window.window_size));
    if (!Number.isFinite(started) || rankings.some(group => group.length !== 1 ||
      completePublicationCount(group[0]) !== count || group[0].completed_at == null ||
      !(Date.parse(group[0].completed_at) <= started))) continue;
    const short = rankings.slice(1).map(group => group[0].methodology_version);
    editions.push({date, next: short.every(version => version === SHORT_SHOOTING_METHODOLOGY_VERSION)});
  }
  return editions.sort((a,b)=>b.date.localeCompare(a.date));
}

async function readEditions(cutoff: string): Promise<Edition[]> {
  try {
    const {data,error} = await supabase.from(RANKING_PUBLICATIONS_TABLE)
      .select("surface,snapshot_date,window_type,window_size,status,min_gp,min_toi_seconds,expected_entities,written_entities,expected_rows,db_written_rows,started_at,completed_at,methodology_version")
      .eq("season_id",20262027).eq("strength_state","5v5")
      .eq("peer_group_type","all_skaters").eq("peer_group_key","all")
      .lte("snapshot_date",cutoff).order("snapshot_date",{ascending:false}).limit(LIMIT);
    if (error || !Array.isArray(data)) return [];
    // A capped result can end mid-edition; never certify that final date.
    const rows = data.length >= LIMIT ? data.filter(row => row.snapshot_date !== data.at(-1)?.snapshot_date) : data;
    return completeEditions(rows);
  } catch {
    return [];
  }
}

// Explicit opt-in by the three live-row consumer surfaces only. All writer and
// historical-table fallback callers keep their original behavior. One read
// covers all columns and each actual evaluated date, not just the request date.
export async function loadShortShootingEditionPolicy(
  request: Pick<Context,"season"|"asOfDate"|"windowScope">,
  metrics: readonly ContextualRankingMetricKey[],
): Promise<ShortShootingEditionPolicy | undefined> {
  if (request.season !== 20262027 || request.windowScope === "cross_season" ||
    !metrics.some(metric => metric === "sax_percentage" || metric === "expected_shooting_percentage")) return undefined;
  const cutoff = request.asOfDate ?? new Date().toISOString().slice(0,10);
  const key = cutoff + (request.asOfDate ? ":dated" : ":newest");
  const now = Date.now();
  let pending = cache.get(key);
  if (!pending || pending.expires <= now) {
    for (const [k,entry] of cache) if (entry.expires <= now) cache.delete(k);
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    pending = { expires: now+TTL, value: readEditions(cutoff) };
    cache.set(key,pending);
  }
  const editions = await pending.value;
  return (scope,date) => scope.season === 20262027 && scope.strength === "5v5" &&
    scope.window !== "season" && scope.windowScope !== "cross_season" &&
    (editions.find(edition => edition.date <= date)?.next ?? false);
}
