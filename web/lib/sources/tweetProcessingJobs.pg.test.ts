// @vitest-environment node
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { claimTweetEvents, closeUnreachableTweetEvents, failTweetEvents, finishTweetEvents, selectDueTweetEvents, tweetRetryOutcome } from "./tweetProcessingJobs";
import { tweetRetryDelayMs } from "./tweetRetryPolicy";

// The retry code against the real claim function. Needs a disposable cluster: FHFH_TWEET_RETRY_PG is its socket directory.
const host = process.env.FHFH_TWEET_RETRY_PG;
const TABLE = "line_source_ifttt_events";

describe.skipIf(!host)("tweet retries on PostgreSQL", () => {
  let pool: any, db: any;
  beforeAll(async () => {
    if (!host!.startsWith(tmpdir().replace(/\/$/, "")) && !host!.startsWith("/private/tmp/") && !host!.startsWith("/tmp/")) throw new Error("A disposable cluster is required");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { Pool } = require("pg") as typeof import("pg");
    pool = new Pool({ host, user: "postgres", database: "postgres", max: 12 });
    const migration = readFileSync(resolve(process.cwd(), "../supabase/migrations/20260919005608_tweet_pipeline_reports_and_review.sql"), "utf8");
    const index = migration.match(/create index tweet_pipeline_jobs_pending[^;]*;/)![0];
    const jobs = migration.match(/create table public\.tweet_pipeline_jobs \([\s\S]*?\n\);/)![0];
    const claim = migration.match(/create function public\.claim_tweet_pipeline_job[\s\S]*?end \$\$;/)![0];
    await pool.query(`drop table if exists tweet_pipeline_jobs, ${TABLE}; drop function if exists claim_tweet_pipeline_job; ${jobs} ${index} ${claim}
      create table ${TABLE}(id text primary key, processing_status text not null, raw_payload jsonb, received_at timestamptz, updated_at timestamptz)`);
    db = client(pool);
  });
  afterAll(async () => { await pool?.end(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  beforeEach(() => pool.query(`truncate tweet_pipeline_jobs, ${TABLE}`));

  const add = async (id: string) => {
    await pool.query(`insert into ${TABLE} values($1,'pending','{"a":1}',now(),now())`, [id]);
    return { id, raw_payload: { a: 1 } };
  };
  const job = async (id: string) => (await pool.query("select * from tweet_pipeline_jobs where job_key=$1", [`ingest:${TABLE}:${id}`])).rows[0];
  const age = (id: string, ms: number) => pool.query(`update tweet_pipeline_jobs set next_attempt_at=next_attempt_at-($2||' ms')::interval where job_key=$1`,
    [`ingest:${TABLE}:${id}`, ms]);
  const pending = async (columns: string, tail: string, values: unknown[]) =>
    (await pool.query(`select ${columns} from ${TABLE} where processing_status='pending' ${tail}`, values)).rows;
  const select = () => selectDueTweetEvents<any>(db, TABLE, 5, {
    page: (size) => pending("id, raw_payload", "order by received_at, id limit $1", [size]),
    ids: async (offset, size, newestFirst) => (await pending("id", `order by received_at ${newestFirst ? "desc" : "asc"}, id ${newestFirst ? "desc" : "asc"} offset $1 limit $2`, [offset, size])).map((row: any) => row.id),
    rows: (ids) => pending("id, raw_payload", "and id = any($1)", [ids]),
  });

  it("lets the claim function hold every wait, and spends exactly eight attempts", async () => {
    await add("a");
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      const { events } = await select();
      const [event] = await claimTweetEvents(db, TABLE, events as any[], false);
      expect(event, `attempt ${attempt}`).toBeDefined();
      await failTweetEvents(db, [event!], "projection_storage", { class: "transient", reason: "timeout" });
      expect(await job("a")).toMatchObject({ status: "failed", attempts: attempt, failure_stage: "projection_storage" });
      if (attempt === 8) break;
      // A minute early the function itself refuses; at the wait it accepts.
      await age("a", tweetRetryDelayMs(attempt) - 30_000);
      expect(await claimTweetEvents(db, TABLE, [{ id: "a" }], false)).toEqual([]);
      expect((await select()).waiting).toBe(1);
      await age("a", 31_000);
    }
    expect((await job("a")).payload.retry).toMatchObject({ ended: "exhausted", attempt: 8 });
    expect((await pool.query(`select processing_status from ${TABLE}`)).rows).toEqual([{ processing_status: "failed" }]);
    expect(await claimTweetEvents(db, TABLE, [{ id: "a" }], false)).toEqual([]);
    expect(await claimTweetEvents(db, TABLE, [{ id: "a" }], true)).toHaveLength(1);
  });

  it("gives twelve concurrent claims one lease", async () => {
    await add("a");
    const claims = await Promise.all(Array.from({ length: 12 }, () => claimTweetEvents(db, TABLE, [{ id: "a" }], false)));
    expect(claims.flat()).toHaveLength(1);
    await finishTweetEvents(db, claims.flat());
    expect(await job("a")).toMatchObject({ status: "complete", attempts: 1 });
  });

  it("ends a wait for concurrent explicit replays with one lease", async () => {
    const event = await add("a");
    await claimTweetEvents(db, TABLE, [event], false);
    await pool.query("update tweet_pipeline_jobs set attempts=6");
    await failTweetEvents(db, [event], "projection_storage");
    expect(tweetRetryOutcome(event)).toMatchObject({ attempt: 6, ended: null });
    const replays = await Promise.all(Array.from({ length: 6 }, () => claimTweetEvents(db, TABLE, [{ id: "a" }], true)));
    expect(replays.flat()).toHaveLength(1);
    expect((await job("a")).attempts).toBe(7);
  });

  it("finds a due retry and a new post behind 2,000 waiting ones, by the next_attempt_at index", async () => {
    await pool.query(`insert into ${TABLE} select 'w'||n,'pending','{}',now()-interval '2 hours'+n*interval '1 second',now() from generate_series(1,2000) n`);
    await pool.query(`insert into tweet_pipeline_jobs(job_key,status,attempts,next_attempt_at) select 'ingest:${TABLE}:w'||n,'failed',5,
      now()+case when n=1500 then -interval '1 minute' else interval '1 hour' end from generate_series(1,2000) n`);
    // Finished and stopped history, which the lookup must not read.
    await pool.query(`insert into tweet_pipeline_jobs(job_key,status,attempts,next_attempt_at) select 'ingest:${TABLE}:h'||n,case when n%10=0 then 'failed' else 'complete' end,8,
      now()-interval '1 day' from generate_series(1,40000) n; analyze tweet_pipeline_jobs`);
    await add("new");
    const found = await select();
    expect(found.events.map((event) => event.id)).toEqual(["w1500", "new"]);
    expect(found).toMatchObject({ waiting: 1999, scanCapped: 0 });
    const plan = (await pool.query(`explain select job_key from tweet_pipeline_jobs where status='failed' and next_attempt_at>now()
      and job_key like 'ingest:${TABLE}:%' order by job_key limit 1000`)).rows.map((row: any) => row["QUERY PLAN"]).join("\n");
    expect(plan).toContain("tweet_pipeline_jobs_pending");
  });

  it("gives each leftover its own reason, and leaves a live run alone", async () => {
    for (const id of ["never", "waiting", "older", "live"]) await add(id);
    const [waiting] = await claimTweetEvents(db, TABLE, [{ id: "waiting" }], false);
    await failTweetEvents(db, [waiting!], "projection_storage", { class: "transient", reason: "timeout" });
    await pool.query("insert into tweet_pipeline_jobs(job_key,status,attempts,failure_stage) values($1,'failed',3,'snapshot_storage')", [`ingest:${TABLE}:older`]);
    await claimTweetEvents(db, TABLE, [{ id: "live" }], false);
    const all = ["never", "waiting", "older", "live"];
    expect(await closeUnreachableTweetEvents(db, TABLE, all)).toBe(3);
    const kept = async (id: string) => { const row = await job(id); return [row.status, row.attempts, row.payload.retry?.ended, row.payload.retry?.reason]; };
    expect(await kept("never")).toEqual(["failed", 0, "day_closed", "never_attempted"]);
    expect(await kept("waiting")).toEqual(["failed", 1, "day_closed", "timeout"]);
    expect(await kept("older")).toEqual(["failed", 3, "day_closed", "not_recorded"]);
    expect((await job("live")).status).toBe("running");
    expect((await pool.query(`select id from ${TABLE} where processing_status='pending'`)).rows).toEqual([{ id: "live" }]);
    expect(await claimTweetEvents(db, TABLE, [{ id: "never" }], true)).toHaveLength(1);
  });

  it("stops each leftover once when eight cleanups run together, and leaves a post claimed meanwhile to its run", async () => {
    const ids = ["never-1", "never-2", "failed-1", "failed-2", "dead", "claimed"];
    for (const id of ids) await add(id);
    await pool.query(`insert into tweet_pipeline_jobs(job_key,status,owner,attempts,failure_stage,lease_expires_at,payload)
      select 'ingest:${TABLE}:'||id,status,gen_random_uuid(),attempts,'projection_storage',lease,'{"note":"kept","retry":{"reason":"timeout","attempt":2}}'
      from (values('failed-1','failed',3,null::timestamptz),('failed-2','failed',2,null),('dead','running',4,now()-interval '1 minute'),('claimed','failed',2,null)) v(id,status,attempts,lease)`);
    const before = (await pool.query(`select id,raw_payload,received_at from ${TABLE} order by id`)).rows;
    // The claim lands after a cleanup has read its state: its attempt count moved on, so that cleanup's write misses.
    const racing = { ...db, from: (table: string) => {
      const query = db.from(table);
      if (table !== "tweet_pipeline_jobs") return query;
      const update = query.update;
      query.update = (value: any) => { const next = update(value), single = next.maybeSingle;
        next.maybeSingle = async () => { await won; return single(); }; return next; };
      return query;
    } };
    const won = claimTweetEvents(db, TABLE, [{ id: "claimed" }], false);
    const counts = await Promise.all(Array.from({ length: 8 }, () => closeUnreachableTweetEvents(racing, TABLE, ids)));
    expect(await won).toHaveLength(1);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(5);
    expect(await job("claimed")).toMatchObject({ status: "running", attempts: 3 });
    expect((await pool.query(`select id from ${TABLE} where processing_status='pending'`)).rows).toEqual([{ id: "claimed" }]);
    expect((await pool.query(`select id,raw_payload,received_at from ${TABLE} order by id`)).rows).toEqual(before);
    expect((await job("failed-1"))).toMatchObject({ attempts: 3, failure_stage: "projection_storage", payload: { note: "kept", retry: { reason: "timeout", ended: "day_closed" } } });
    expect((await job("dead")).payload.retry).toMatchObject({ reason: "lease_expired", attempt: 4, ended: "day_closed", previous: { reason: "timeout", attempt: 2 } });
    expect((await job("never-1")).attempts).toBe(0);
    const settled = (await pool.query("select * from tweet_pipeline_jobs order by job_key")).rows;
    expect(await closeUnreachableTweetEvents(db, TABLE, ids)).toBe(0);
    expect((await pool.query("select * from tweet_pipeline_jobs order by job_key")).rows).toEqual(settled);
  });

  it("closes an ended event whose row write was lost, unless a replay holds it", async () => {
    await add("a");
    await pool.query(`insert into tweet_pipeline_jobs(job_key,status,attempts,payload,failure_stage) values($1,'failed',1,'{"keep":1,"retry":{"ended":"rejected"}}','projection_storage')`,
      [`ingest:${TABLE}:a`]);
    const [replay] = await claimTweetEvents(db, TABLE, [{ id: "a" }], true);
    expect(await select()).toMatchObject({ closed: 0 });
    await failTweetEvents(db, [replay!], "projection_storage", { class: "permanent", reason: "x" });
    await pool.query(`update ${TABLE} set processing_status='pending'`);
    expect(await select()).toMatchObject({ events: [], closed: 1 });
    expect((await job("a")).payload).toMatchObject({ keep: 1, retry: { ended: "rejected", reason: "x" } });
  });
});

/** The few supabase-js calls the module makes, as SQL. */
function client(pool: any) {
  const input = (value: unknown) => value && typeof value === "object" ? JSON.stringify(value) : value;
  const run = async (sql: string, values: unknown[]) => {
    try { return { data: (await pool.query(sql, values)).rows.map((row: any) => JSON.parse(JSON.stringify(row))), error: null }; }
    catch (error) { return { data: null, error }; }
  };
  return {
    rpc: async (name: string, args: Record<string, unknown>) => {
      const result = await run(`select ${name}(${Object.keys(args).map((key, index) => `${key} => $${index + 1}`).join(",")}) v`, Object.values(args));
      return { data: result.data?.[0]?.v ?? null, error: result.error };
    },
    from: (table: string) => {
      let columns = "", set: Record<string, unknown> | null = null, insert: Record<string, unknown> | null = null;
      const values: unknown[] = [], where: string[] = [];
      let tail = "";
      const bind = (value: unknown) => `$${values.push(input(value))}`;
      const execute = () => {
        if (insert) {
          return run(`insert into ${table}(${Object.keys(insert).join(",")}) values(${Object.values(insert).map(bind).join(",")}) on conflict do nothing returning ${columns}`, values);
        }
        const sets = set && Object.entries(set).map(([key, value]) => `${key}=${bind(value)}`).join(",");
        const filter = where.length ? ` where ${where.join(" and ")}` : "";
        return run(set ? `update ${table} set ${sets}${filter}${columns ? ` returning ${columns}` : ""}` : `select ${columns} from ${table}${filter}${tail}`, values);
      };
      const query: any = {
        select: (value: string) => { columns = value; return query; },
        upsert: (value: Record<string, unknown>) => { insert = value; return query; },
        update: (value: Record<string, unknown>) => { set = value; return query; },
        eq: (key: string, value: unknown) => { where.push(`${key}=${bind(value)}`); return query; },
        gt: (key: string, value: unknown) => { where.push(`${key}>${bind(value)}`); return query; },
        like: (key: string, value: unknown) => { where.push(`${key} like ${bind(value)}`); return query; },
        order: (key: string) => { tail += ` order by ${key}`; return query; },
        range: (from: number, to: number) => { tail += ` offset ${from} limit ${to - from + 1}`; return query; },
        in: (key: string, items: unknown[]) => { where.push(`${key} in (${items.map(bind).join(",")})`); return query; },
        maybeSingle: async () => { const result = await execute(); return { data: result.data?.[0] ?? null, error: result.error }; },
        then: (ok: any, fail: any) => execute().then(ok, fail),
      };
      return query;
    },
  };
}
