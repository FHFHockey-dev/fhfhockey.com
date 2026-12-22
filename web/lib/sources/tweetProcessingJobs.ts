import { randomUUID } from "node:crypto";
import { tweetPipelineFlags } from "./tweetInterpretation";
import { acknowledgeTweetClaimRawEvent } from "./tweetClaimRawAcknowledgment";
import { classifyTweetFailure, pinTweetRetryPayload, TWEET_MAX_ATTEMPTS, tweetRetryDelayMs, type TweetFailureVerdict,
  type TweetRetryEnd, type TweetRetryEnrichment } from "./tweetRetryPolicy";

type Lease = { key: string; owner: string; table: string; retryUntil: number | null; pin?: TweetRetryEnrichment };
const leases = new WeakMap<object, Lease>();
/** Kept in the job's payload.retry, so a stopped or waiting event says why without its text. */
export type TweetRetryRecord = TweetFailureVerdict & { stage: string; attempt: number; failedAt: string; nextAttemptAt: string | null; ended: TweetRetryEnd | null };
const outcomes = new WeakMap<object, TweetRetryRecord>();

const LAST_CHANCE_MS = 2 * 60_000;
const PAGE = 50;
const jobKey = (table: string, id: string) => `ingest:${table}:${id}`;
const endedAs = (job: any): TweetRetryEnd | null => job.payload?.retry?.ended ?? (job.attempts >= TWEET_MAX_ATTEMPTS ? "exhausted" : null);
const leaseLive = (job: any, now: number) => job.status === "running" && Date.parse(job.lease_expires_at) > now;

export function tweetRetryOutcome(event: object) { return outcomes.get(event); }

/** Remember what enrichment returned, to be stored only if this attempt fails later. Shadow mode leaves the row as stored. */
export function pinTweetEnrichment(event: object, pin: TweetRetryEnrichment) {
  if (process.env.TWEET_CLAIMS_MODE === "shadow") return;
  const lease = leases.get(event);
  if (lease) lease.pin = pin;
}

async function readJob(supabase: any, key: string) {
  const result = await supabase.from("tweet_pipeline_jobs").select("job_key,owner,status,lease_expires_at,attempts,failure_stage,payload").eq("job_key", key).maybeSingle();
  if (result.error) throw result.error;
  return result.data;
}

async function readJobs(supabase: any, table: string, events: readonly { id: string }[]): Promise<Map<string, any>> {
  if (!events.length) return new Map();
  const result = await supabase.from("tweet_pipeline_jobs")
    .select("job_key,owner,status,lease_expires_at,attempts,next_attempt_at,updated_at,failure_stage,payload")
    .in("job_key", events.map((event) => jobKey(table, event.id)));
  if (result.error) throw result.error;
  return new Map((result.data ?? []).map((job: any) => [job.job_key, job]));
}

/** A run that died never wrote its wait, so its attempt is spaced from the claim (updated_at) by the same schedule. */
function dueAt(job: any): number {
  return job.status === "running"
    ? Math.max(Date.parse(job.lease_expires_at), Date.parse(job.updated_at) + tweetRetryDelayMs(job.attempts))
    : Date.parse(job.next_attempt_at);
}

/** Take a stopped event out of the queue. Its row and job stay readable, and an explicit replay can still claim it. */
async function closeEvent(supabase: any, table: string, id: string, job: any, ended: TweetRetryEnd) {
  const now = new Date().toISOString();
  if (!job) {
    // Never attempted: the reason needs a job row to live in. If a run claims the event first, that run keeps it.
    const retry = { class: "unknown", reason: "never_attempted", stage: "queue", attempt: 0, failedAt: now, nextAttemptAt: null, ended };
    const created = await supabase.from("tweet_pipeline_jobs").upsert({ job_key: jobKey(table, id), status: "failed", attempts: 0,
      failure_stage: "queue", payload: { retry }, updated_at: now }, { onConflict: "job_key", ignoreDuplicates: true }).select("job_key");
    if (created.error) throw created.error;
    if (!created.data?.length) return false;
  } else if (job.status === "running" || job.payload?.retry?.ended !== ended) {
    const retry = { class: "unknown", reason: job.status === "running" ? "lease_expired" : "not_recorded", stage: job.failure_stage ?? "unknown",
      failedAt: now, ...job.payload?.retry, attempt: job.attempts, nextAttemptAt: null, ended };
    // Fenced on the exact state that was read: a run that claimed it since keeps it.
    const closed = await supabase.from("tweet_pipeline_jobs").update({ status: "failed", lease_expires_at: null, next_attempt_at: now,
      failure_stage: job.failure_stage ?? "lease_expired", payload: { ...job.payload, retry }, updated_at: now })
      .eq("job_key", job.job_key).eq("status", job.status).eq("attempts", job.attempts).select("job_key").maybeSingle();
    if (closed.error) throw closed.error;
    if (!closed.data) return false;
  }
  const failed = await supabase.from(table).update({ processing_status: "failed", updated_at: now }).eq("id", id).eq("processing_status", "pending");
  if (failed.error) throw failed.error;
  console.warn("tweet event stopped", JSON.stringify({ table, eventId: id, ended, attempts: job?.attempts ?? 0,
    reason: job ? job.payload?.retry?.reason ?? (job.status === "running" ? "lease_expired" : "not_recorded") : "never_attempted" }));
  return true;
}

/**
 * The oldest `limit` pending events that may run now. Waiting events are stepped over, so they never hold a slot, and
 * taking the oldest due event first means later arrivals cannot starve an old one. Slots left over go to events another
 * run holds: their claim is refused, and the overlap stays visible in the fetched count.
 */
export async function selectDueTweetEvents<T extends { id: string }>(supabase: any, table: string, limit: number,
  fetchPage: (offset: number, size: number) => Promise<T[]>) {
  if (!tweetPipelineFlags().interpretation) return { events: await fetchPage(0, limit), waiting: 0, closed: 0 };
  const events: T[] = [], held: T[] = [], ended: Array<{ id: string; job: any; ended: TweetRetryEnd }> = [];
  let waiting = 0;
  for (let offset = 0; events.length < limit; offset += PAGE) {
    const page = await fetchPage(offset, PAGE);
    const jobs = await readJobs(supabase, table, page), now = Date.now();
    for (const event of page) {
      const job = jobs.get(jobKey(table, event.id));
      const end = job && job.status !== "complete" && !leaseLive(job, now) ? endedAs(job) : null;
      if (end) ended.push({ id: event.id, job, ended: end });
      else if (job && leaseLive(job, now)) held.push(event);
      else if (job && (job.status === "complete" || dueAt(job) > now)) waiting += 1;
      else if (events.length < limit) events.push(event);
    }
    if (page.length < PAGE) break;
  }
  let closed = 0;
  for (const item of ended) if (await closeEvent(supabase, table, item.id, item.job, item.ended)) closed += 1;
  return { events: [...events, ...held].slice(0, limit), waiting, closed };
}

/** Events the day-bounded poll can no longer reach end visibly instead of staying pending. Nothing here processes them. */
export async function closeUnreachableTweetEvents(supabase: any, table: string, events: readonly { id: string }[]) {
  if (!tweetPipelineFlags().interpretation) return 0;
  const jobs = await readJobs(supabase, table, events), now = Date.now();
  let closed = 0;
  for (const event of events) {
    const job = jobs.get(jobKey(table, event.id));
    if (job && (job.status === "complete" || leaseLive(job, now))) continue;
    if (await closeEvent(supabase, table, event.id, job, job && endedAs(job) || "day_closed")) closed += 1;
  }
  return closed;
}

export async function claimTweetEvents<T extends { id: string }>(supabase: any, table: string, events: T[], reprocess: boolean,
  retryUntil: (event: T) => number | null = () => null): Promise<T[]> {
  if (!tweetPipelineFlags().interpretation) return events;
  const claimed: T[] = [];
  for (const event of events) {
    const key = jobKey(table, event.id);
    const owner = randomUUID();
    const claim = async (): Promise<boolean> => {
      try {
        const result = await supabase.rpc("claim_tweet_pipeline_job", { p_key: key, p_owner: owner, p_reprocess: reprocess });
        if (result.error) throw result.error;
        return result.data;
      } catch (error) {
        // Reconcile this exact attempt; never issue a second claim after an uncertain reply.
        const state = await readJob(supabase, key);
        if (state?.owner !== owner || state.status !== "running" || !(Date.parse(state.lease_expires_at) > Date.now())) throw error;
        return true;
      }
    };
    let held = await claim();
    if (!held && reprocess) {
      // The claim also holds an explicit replay to the wait, which can now be hours. End the wait, never a live lease.
      const now = Date.now();
      const woken = await supabase.from("tweet_pipeline_jobs").update({ next_attempt_at: new Date(now - 60_000).toISOString() })
        .eq("job_key", key).eq("status", "failed").gt("next_attempt_at", new Date(now).toISOString()).select("job_key").maybeSingle();
      if (woken.error) throw woken.error;
      if (woken.data) held = await claim();
    }
    if (held) { leases.set(event, { key, owner, table, retryUntil: retryUntil(event) }); claimed.push(event); }
    else {
      const job = (await readJobs(supabase, table, [event])).get(key);
      const ended = job && job.status !== "complete" && !leaseLive(job, Date.now()) ? endedAs(job) : null;
      if (ended) await closeEvent(supabase, table, event.id, job, ended);
    }
  }
  return claimed;
}

export async function finishTweetEvents(supabase: any, events: object[]) {
  await settleEach(events, (event) => settleEvent(supabase, event, "complete"));
}

/** `verdict` must describe each event's own failure. A failure shared by a batch may never be passed as permanent. */
export async function failTweetEvents(supabase: any, events: object[], stage: string,
  verdict: TweetFailureVerdict = { class: "unknown", reason: "unclassified" }) {
  await settleEach(events, (event) => settleEvent(supabase, event, "failed", stage, verdict));
}

/** The verdict for events that fail together: the cause may belong to one of them, so none is stopped early. */
export function sharedTweetFailure(error: unknown): TweetFailureVerdict {
  const verdict = classifyTweetFailure(error);
  return verdict.class === "permanent" ? { class: "unknown", reason: verdict.reason } : verdict;
}

// One event's lost acknowledgment must not leave its batch-mates' leases unsettled.
async function settleEach(events: object[], settle: (event: object) => Promise<void>) {
  let first: unknown;
  for (const event of events) {
    try { await settle(event); } catch (error) { first ??= error; }
  }
  if (first !== undefined) throw first;
}

export async function finishTweetClaimShadowEvent(supabase: any, event: { id: string }, args: {
  table: "line_source_ifttt_events" | "lines_ccc_ifttt_events";
  expectedPayload: Record<string, unknown>; observationIds: string[];
}) {
  if (process.env.TWEET_CLAIMS_MODE !== "shadow") throw new Error("Explicit claim shadow mode is required");
  const lease = leases.get(event);
  if (!lease) throw new Error("A retained raw job lease is required for shadow completion");
  const result = await acknowledgeTweetClaimRawEvent({ db: supabase, table: args.table, eventId: event.id,
    key: lease.key, owner: lease.owner, expectedPayload: args.expectedPayload, observationIds: args.observationIds, enabled: true });
  leases.delete(event);
  return result;
}

async function settleEvent(supabase: any, event: object, status: "complete" | "failed", stage?: string, verdict?: TweetFailureVerdict) {
  const lease = leases.get(event);
  if (!lease) return;
  let retry: TweetRetryRecord | null = null, payload: unknown;
  if (status === "failed") {
    const job = await readJob(supabase, lease.key), at = Date.now();
    const attempt = job?.attempts ?? 1;
    const ended: TweetRetryEnd | null = verdict!.class === "permanent" ? "rejected" : attempt >= TWEET_MAX_ATTEMPTS ? "exhausted"
      : lease.retryUntil != null && at >= lease.retryUntil ? "day_closed" : null;
    let next = at + tweetRetryDelayMs(attempt);
    // The poll stops reading this event at retryUntil, so a wait that crosses it becomes one last try just before.
    if (lease.retryUntil != null) next = Math.min(next, Math.max(at + 60_000, lease.retryUntil - LAST_CHANCE_MS));
    retry = { ...verdict!, stage: stage!, attempt, failedAt: new Date(at).toISOString(), nextAttemptAt: ended ? null : new Date(next).toISOString(), ended };
    payload = { ...job?.payload, retry };
  }
  const now = new Date().toISOString();
  let failure: unknown;
  let settled = false;
  try {
    const result = await supabase.from("tweet_pipeline_jobs").update({
      status, failure_stage: status === "failed" ? stage : null, lease_expires_at: null, updated_at: now,
      // An ended event waits for nothing: an explicit replay may claim it at once.
      ...(retry ? { next_attempt_at: retry.nextAttemptAt ?? now, payload } : {}),
    }).eq("job_key", lease.key).eq("owner", lease.owner).eq("status", "running").gt("lease_expires_at", now)
      .select("job_key,owner,status,failure_stage").maybeSingle();
    if (result.error) throw result.error;
    settled = result.data?.owner === lease.owner && result.data.status === status;
  } catch (error) { failure = error; }
  if (!settled) {
    // A lost response is acknowledged only by the retained terminal state of this owner.
    // In particular, a route catch must never turn committed completion into failure.
    const retained = await readJob(supabase, lease.key);
    if (retained?.owner === lease.owner && retained.status === "complete") { leases.delete(event); return; }
    settled = retained?.owner === lease.owner && status === "failed" && retained.status === "failed" && retained.failure_stage === stage;
  }
  if (!settled) {
    if (failure) throw failure;
    throw new Error("Tweet job ownership or lease lost before acknowledgment");
  }
  leases.delete(event);
  if (retry) {
    outcomes.set(event, retry);
    await recordFailedEvent(supabase, event as { id: string; raw_payload?: unknown }, lease, retry);
  }
}

/**
 * After the job is settled: stop an ended event's row, and pin the enrichment this attempt used. Only a pending row
 * changes, so a replay of a finished event keeps its finished row. The job already holds the outcome; if this write is
 * lost, the next poll closes an ended event, and an unpinned one is enriched again.
 */
async function recordFailedEvent(supabase: any, event: { id: string; raw_payload?: unknown }, lease: Lease, retry: TweetRetryRecord) {
  if (!retry.ended && !lease.pin) return;
  try {
    const result = await supabase.from(lease.table).update({
      ...(retry.ended ? { processing_status: "failed" } : {}),
      ...(lease.pin ? { raw_payload: pinTweetRetryPayload(event.raw_payload, lease.pin) } : {}),
      updated_at: new Date().toISOString(),
    }).eq("id", event.id).eq("processing_status", "pending");
    if (result.error) throw result.error;
  } catch (error) {
    console.error("tweet retry record failed", JSON.stringify({ table: lease.table, eventId: event.id, code: (error as { code?: unknown })?.code ?? null }));
  }
  if (retry.ended) console.warn("tweet event stopped", JSON.stringify({ table: lease.table, eventId: event.id, ...retry }));
}
