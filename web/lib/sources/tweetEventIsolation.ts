import { failTweetEvents, tweetRetryOutcome } from "./tweetProcessingJobs";
import { classifyTweetFailure } from "./tweetRetryPolicy";

/**
 * Per-event failure accounting for the tweet line-source processors (update-line-sources, update-lines-ccc).
 *
 * A batch holds up to five claimed events. One event whose storage is rejected (for example a goalie capture the
 * atomic RPC refuses) must fail only itself: its batch-mates finish, and its own job records the stage it failed at.
 */
export type TweetEventFailure = { stage: string; error: unknown };
export type TweetEventFailures = Map<string, TweetEventFailure>;

const MAX_ERROR_LENGTH = 200;

/** A bounded error message; never `details` or `hint`, which can carry row text. */
export function tweetEventFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message
    : error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message : String(error);
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH - 1)}…` : message;
}

/**
 * Run one stage over the items of events that have not failed. `eventIds[i]` names the event of item `i`.
 *
 * The live items run together first, exactly as before. Only if that throws, and more than one event is live, does
 * each event run again on its own items, so the failure is charged to the event that causes it. A rerun after a
 * partial batch write adds no rows: every stage writer is an ignore-duplicate upsert, or a capture RPC that accepts
 * an identical retry. With no items at all the stage still runs once, on nothing, and an error is not isolated.
 */
export async function runTweetEventStage(args: {
  stage: string;
  eventIds: readonly string[];
  failures: TweetEventFailures;
  run: (indices: number[]) => Promise<void>;
}): Promise<void> {
  if (!args.eventIds.length) return args.run([]);
  const live = args.eventIds.flatMap((id, index) => args.failures.has(id) ? [] : [index]);
  if (!live.length) return;
  try {
    await args.run(live);
    return;
  } catch (error) {
    const groups = new Map<string, number[]>();
    for (const index of live) groups.set(args.eventIds[index]!, [...(groups.get(args.eventIds[index]!) ?? []), index]);
    if (groups.size === 1) {
      args.failures.set([...groups.keys()][0]!, { stage: args.stage, error });
      return;
    }
    for (const [eventId, indices] of groups) {
      try { await args.run(indices); } catch (alone) { args.failures.set(eventId, { stage: args.stage, error: alone }); }
    }
  }
}

/** Remove failed events' entries, in place, from arrays aligned with `eventIds` (a snapshot taken before the call). */
export function dropFailedTweetEvents(failures: TweetEventFailures, eventIds: readonly string[], ...aligned: unknown[][]) {
  for (let index = eventIds.length - 1; index >= 0; index -= 1) {
    if (!failures.has(eventIds[index]!)) continue;
    for (const array of aligned) array.splice(index, 1);
  }
}

/** Every claimed event failed: the first failure's error, so the route keeps its whole-batch failure response. */
export function everyTweetEventFailed(failures: TweetEventFailures, claimed: readonly { id: string }[]): unknown | undefined {
  if (!claimed.length || !claimed.every((event) => failures.has(event.id))) return undefined;
  return failures.get(claimed[0]!.id)!.error;
}

/** Settle each failed event at its own stage. One settle error never stops the others; the first is rethrown. */
export async function settleTweetEventFailures(supabase: any, claimed: readonly { id: string }[], failures: TweetEventFailures) {
  let first: unknown;
  for (const event of claimed) {
    const failure = failures.get(event.id);
    if (!failure) continue;
    try { await failTweetEvents(supabase, [event], failure.stage, classifyTweetFailure(failure.error)); } catch (error) { first ??= error; }
  }
  if (first !== undefined) throw first;
}

/** Per-event failure receipt: ids, stage and a bounded message only, never tweet text. */
export function tweetEventFailureReport(claimed: readonly { id: string; tweet_id?: string | null; source_key?: string | null }[],
  failures: TweetEventFailures) {
  return claimed.flatMap((event) => {
    const failure = failures.get(event.id);
    const retry = tweetRetryOutcome(event);
    return failure ? [{ eventId: event.id, tweetId: event.tweet_id ?? null, sourceKey: event.source_key ?? null,
      stage: failure.stage, error: tweetEventFailureMessage(failure.error),
      ...(retry ? { retry: { class: retry.class, reason: retry.reason, attempt: retry.attempt, nextAttemptAt: retry.nextAttemptAt, ended: retry.ended } } : {}) }] : [];
  });
}
