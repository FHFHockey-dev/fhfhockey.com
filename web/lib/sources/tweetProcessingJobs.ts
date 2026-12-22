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
// Bounds on one poll's queue reads. The six sources poll every minute, and the Lines writers have overloaded the
// database before, so a large backlog must cost a fixed few reads. ID_PAGE is PostgREST's own row ceiling.
const ID_PAGE = 1000, MAX_ID_PAGES = 3, KEYS_PER_READ = 50, CHECKED = 2 * KEYS_PER_READ;
/** Each close is up to two writes. The rest stay pending for the next run. */
export const CLOSED_PER_RUN = 10;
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
  const jobs = new Map<string, any>();
  // Fifty keys a read: a longer list would strain the request line.
  for (let from = 0; from < events.length; from += KEYS_PER_READ) {
    const result = await supabase.from("tweet_pipeline_jobs")
      .select("job_key,owner,status,lease_expires_at,attempts,next_attempt_at,updated_at,failure_stage,payload")
      .in("job_key", events.slice(from, from + KEYS_PER_READ).map((event) => jobKey(table, event.id)));
    if (result.error) throw result.error;
    for (const job of result.data ?? []) jobs.set(job.job_key, job);
  }
  return jobs;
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
    const last = job.payload?.retry;
    // A dead run recorded nothing: the stored failure is the attempt before it, so it is kept beside this one.
    const retry = job.status === "running"
      ? { class: "unknown", reason: "lease_expired", stage: "unknown", failedAt: job.lease_expires_at, attempt: job.attempts, nextAttemptAt: null, ended,
        ...(last ? { previous: { ...last, previous: undefined } } : {}) }
      : { class: "unknown", reason: "not_recorded", stage: job.failure_stage ?? "unknown", failedAt: now, ...last, attempt: job.attempts, nextAttemptAt: null, ended };
    // Fenced on the exact state that was read: a run that claimed it since keeps it.
    const closed = await supabase.from("tweet_pipeline_jobs").update({ status: "failed", lease_expires_at: null, next_attempt_at: now,
      failure_stage: job.failure_stage ?? "lease_expired", payload: { ...job.payload, retry }, updated_at: now })
      .eq("job_key", job.job_key).eq("status", job.status).eq("attempts", job.attempts).select("job_key").maybeSingle();
    if (closed.error) throw closed.error;
    if (!closed.data) return false;
  }
  const failed = await supabase.from(table).update({ processing_status: "failed", updated_at: now }).eq("id", id).eq("processing_status", "pending").select("id");
  if (failed.error) throw failed.error;
  // Two polls may both settle the same failed job; the one that changed the row counts it.
  if (!failed.data?.length) return false;
  console.warn("tweet event stopped", JSON.stringify({ table, eventId: id, ended, attempts: job?.attempts ?? 0,
    reason: !job ? "never_attempted" : job.status === "running" ? "lease_expired" : job.payload?.retry?.reason ?? "not_recorded" }));
  return true;
}

/** One queue's pending events, oldest first. `ids` reads ids only; `rows` reads whole events, in any order. */
export type TweetQueueReader<T> = {
  page: (size: number) => Promise<T[]>;
  ids: (offset: number, size: number, newestFirst: boolean) => Promise<string[]>;
  rows: (ids: string[]) => Promise<T[]>;
};
export type TweetQueueSelection<T> = { events: T[]; waiting: number; closed: number; scanCapped: number };

/** Ids and job keys of retries still waiting out next_attempt_at, read once from the jobs' next_attempt_at index. */
async function readWaitingIds(supabase: any, table: string) {
  const prefix = jobKey(table, ""), now = new Date().toISOString(), waiting = new Set<string>();
  for (let page = 0; page < MAX_ID_PAGES; page += 1) {
    const result = await supabase.from("tweet_pipeline_jobs").select("job_key").eq("status", "failed").gt("next_attempt_at", now)
      .like("job_key", `${prefix}%`).order("job_key", { ascending: true }).range(page * ID_PAGE, (page + 1) * ID_PAGE - 1);
    if (result.error) throw result.error;
    for (const row of result.data ?? []) waiting.add(row.job_key.slice(prefix.length));
    if ((result.data?.length ?? 0) < ID_PAGE) return { waiting, capped: false };
  }
  return { waiting, capped: true };
}

/**
 * The oldest `limit` pending events that may run now. Waiting events are stepped over, so they never hold a slot, and
 * taking the oldest due event first means later arrivals cannot starve an old one. Slots left over go to events another
 * run holds: their claim is refused, and the overlap stays visible in the fetched count.
 *
 * Every poll of every source runs this, so its reads are bounded whatever the backlog. A short queue costs two. A longer
 * one compares two lists of ids, pending and waiting, then reads the state of at most CHECKED candidates. If the lists
 * or the candidates exceed their caps, the newest ids are checked as well as the oldest, so a new post is still seen,
 * and scanCapped says the middle was not looked at; it moves up as older events finish or stop.
 */
export async function selectDueTweetEvents<T extends { id: string }>(supabase: any, table: string, limit: number,
  read: TweetQueueReader<T>): Promise<TweetQueueSelection<T>> {
  if (!tweetPipelineFlags().interpretation) return { events: await read.page(limit), waiting: 0, closed: 0, scanCapped: 0 };
  const due: string[] = [], held: string[] = [], ended: Array<{ id: string; job: any; ended: TweetRetryEnd }> = [];
  let waiting = 0, scanCapped = 0;
  const sort = async (ids: string[]) => {
    const jobs = await readJobs(supabase, table, ids.map((id) => ({ id }))), now = Date.now();
    for (const id of ids) {
      const job = jobs.get(jobKey(table, id));
      const end = job && job.status !== "complete" && !leaseLive(job, now) ? endedAs(job) : null;
      if (end) ended.push({ id, job, ended: end });
      else if (job && leaseLive(job, now)) held.push(id);
      else if (job && (job.status === "complete" || dueAt(job) > now)) waiting += 1;
      else due.push(id);
    }
  };
  const first = Math.max(limit * 2, 10);
  const loaded = new Map((await read.page(first)).map((event) => [event.id, event]));
  await sort([...loaded.keys()]);
  if (loaded.size === first && due.length < limit) {
    const pending: string[] = [];
    let more = true;
    for (let page = 0; more && page < MAX_ID_PAGES; page += 1) {
      const ids = await read.ids(first + page * ID_PAGE, ID_PAGE, false);
      pending.push(...ids);
      more = ids.length === ID_PAGE;
    }
    if (pending.length) {
      if (more) pending.push(...(await read.ids(0, KEYS_PER_READ, true)).reverse());
      const known = await readWaitingIds(supabase, table);
      const open = [...new Set(pending)].filter((id) => !loaded.has(id) && !known.waiting.has(id));
      waiting += new Set(pending.filter((id) => known.waiting.has(id) && !loaded.has(id))).size;
      if (more || known.capped || open.length > CHECKED) scanCapped = 1;
      const oldest = open.slice(0, KEYS_PER_READ), newest = open.slice(KEYS_PER_READ).slice(-KEYS_PER_READ);
      for (const ids of [oldest, newest]) if (ids.length && due.length < limit) await sort(ids);
    }
  }
  let closed = 0;
  for (const item of ended.slice(0, CLOSED_PER_RUN)) if (await closeEvent(supabase, table, item.id, item.job, item.ended)) closed += 1;
  const chosen = [...due, ...held].slice(0, limit), missing = chosen.filter((id) => !loaded.has(id));
  if (missing.length) for (const event of await read.rows(missing)) loaded.set(event.id, event);
  return { events: chosen.flatMap((id) => loaded.get(id) ?? []), waiting, closed, scanCapped };
}

/** Events the day-bounded poll can no longer reach end visibly instead of staying pending. Nothing here processes them. */
export async function closeUnreachableTweetEvents(supabase: any, table: string, ids: readonly string[], limit = CLOSED_PER_RUN) {
  if (!tweetPipelineFlags().interpretation || limit < 1) return 0;
  const jobs = await readJobs(supabase, table, ids.map((id) => ({ id }))), now = Date.now();
  const open = ids.map((id) => ({ id, job: jobs.get(jobKey(table, id)) }))
    .filter(({ job }) => !(job && (job.status === "complete" || leaseLive(job, now)))).slice(0, limit);
  let closed = 0;
  for (const { id, job } of open) if (await closeEvent(supabase, table, id, job, job && endedAs(job) || "day_closed")) closed += 1;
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
