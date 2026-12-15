import type { SupabaseClient } from "@supabase/supabase-js";
import { loadAliasSwitches } from "lib/sources/aliasReview/switches.server";
import { errorText, isMissingRelationError, REPORT_SECTIONS_MIGRATION } from "./missingRelation";
import {
  buildTweetBacklog,
  countDistinctNames,
  parseBacklogSnapshot,
  snapshotCounts,
  type TweetBacklog,
  type TweetBacklogCounts,
} from "./tweetReviewBacklog";

const NAME_PAGE = 1000;
const NAME_MAX_PAGES = 10;

/**
 * Report adapter. Counts are head-only except the distinct-name count, which reads one short column of the pending
 * names (at most 10 pages). With `writeSnapshot`, today's counts are upserted into tweet_review_backlog_snapshots so
 * tomorrow's report can show the change; that table comes from migration 20261106201221, and until it is applied the
 * changes are blank and a short note says why. Never throws.
 */
export async function readTweetBacklog(input: { client: SupabaseClient; now: Date; writeSnapshot: boolean }): Promise<TweetBacklog> {
  const db = input.client as any;
  const snapshotDate = input.now.toISOString().slice(0, 10);
  const warnings: string[] = [];
  let snapshotsInstalled = true;
  const settle = async <T>(label: string, read: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await read();
    } catch (error) {
      warnings.push(`${label} unavailable: ${errorText(error)}`);
      return undefined;
    }
  };
  const headCount = async (query: PromiseLike<{ count: number | null; error: { message: string } | null }>) => {
    const { count, error } = await query;
    if (error) throw error;
    return count ?? 0;
  };

  const useLedger = (await loadAliasSwitches()).grouped;
  const ledger = useLedger ? settle("Alias review ledger", async () => {
    const { data, error } = await db.rpc("alias_review_briefing", { p_at: input.now.toISOString() });
    if (error || !data) throw error ?? new Error("Missing alias ledger summary");
    const metrics = ["decisions", "workerAttempts", "verifiedMentions", "readerChanges", "awaiting", "failed", "liveMentions", "liveGroups"];
    if (metrics.some(field => !Number.isSafeInteger(data[field]) || data[field] < 0)) throw new Error("Incomplete alias ledger summary");
    return data as NonNullable<TweetBacklog["aliasReview"]>;
  }) : undefined;
  const [trainer, answerKeyLabels, unresolvedRows, unresolvedNames, previousRow] = await Promise.all([
    // Loaded lazily: the trainer module pulls in the parser and rosters, which the rest of the report does not need.
    settle("Swipe-trainer queue", async () => (await import("lib/sources/tweetSwipeTrainerServer")).countRemainingByType(db)),
    settle("Answer-key labels", () => headCount(db.from("tweet_pattern_review_items")
      .select("id", { count: "exact", head: true }).not("metadata->answerKey", "is", null))),
    ledger ? ledger.then(result => result?.liveMentions) : settle("Unresolved names", () => headCount(db.from("lineup_unresolved_player_names")
      .select("id", { count: "exact", head: true }).eq("status", "pending"))),
    ledger ? ledger.then(result => result?.liveGroups) : settle("Distinct unresolved names", async () => {
      const rows: Array<{ normalized_name: string | null; raw_name: string | null }> = [];
      for (let page = 0; page < NAME_MAX_PAGES; page++) {
        const { data, error } = await db.from("lineup_unresolved_player_names").select("normalized_name, raw_name")
          .eq("status", "pending").order("id").range(page * NAME_PAGE, (page + 1) * NAME_PAGE - 1);
        if (error) throw error;
        rows.push(...(data ?? []));
        if ((data ?? []).length < NAME_PAGE) return countDistinctNames(rows);
      }
      throw new Error(`more than ${NAME_PAGE * NAME_MAX_PAGES} pending rows`);
    }),
    settle("Yesterday's backlog snapshot", async () => {
      const { data, error } = await db.from("tweet_review_backlog_snapshots").select("snapshot_date, counts")
        .lt("snapshot_date", snapshotDate).order("snapshot_date", { ascending: false }).limit(1).maybeSingle();
      if (isMissingRelationError(error)) {
        snapshotsInstalled = false;
        return null;
      }
      if (error) throw error;
      return data as { snapshot_date: string; counts: unknown } | null;
    }),
  ]);

  if (!snapshotsInstalled) warnings.push(`Day-over-day changes are not installed yet (migration ${REPORT_SECTIONS_MIGRATION} not applied).`);
  const previousCounts = previousRow ? parseBacklogSnapshot(previousRow.counts) : null;
  if (previousRow && !previousCounts) warnings.push(`Backlog snapshot ${previousRow.snapshot_date} has an unexpected shape; changes are blank.`);
  const current: Partial<TweetBacklogCounts> = { trainer, answerKeyLabels, unresolvedRows, unresolvedNames };
  const backlog = buildTweetBacklog({
    snapshotDate,
    current,
    previous: previousRow && previousCounts ? { snapshotDate: previousRow.snapshot_date, counts: previousCounts } : null,
    warnings,
  });

  if (ledger) backlog.aliasReview = await ledger;
  const counts = snapshotCounts(backlog);
  if (input.writeSnapshot && counts && snapshotsInstalled) {
    try {
      const { error } = await db.from("tweet_review_backlog_snapshots")
        .upsert({ snapshot_date: snapshotDate, counts, captured_at: input.now.toISOString() }, { onConflict: "snapshot_date" });
      if (error) backlog.warnings.push(`Today's backlog snapshot was not saved: ${error.message}`);
    } catch (error) {
      backlog.warnings.push(`Today's backlog snapshot was not saved: ${errorText(error)}`);
    }
  }
  return backlog;
}
