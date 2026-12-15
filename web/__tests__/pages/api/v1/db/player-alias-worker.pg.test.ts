import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OriginalSpan, ReviewTarget } from "lib/sources/aliasReview/contracts";
import { groupedAliasApi } from "lib/sources/aliasReview/api";
import { readReviewRows } from "lib/sources/aliasReview/dependencies";
import { declareAliasReaders, prepareAliasCorrection } from "lib/sources/aliasReview/readers";
import { runAliasDecisionJob } from "lib/sources/aliasReview/worker";
import { CASEY_ID, fixtureStatusId } from "lib/sources/fixtures/groupedAliasIdentityFixture";
import handler from "pages/api/v1/db/replay-player-aliases";
import sendDigest from "pages/api/v1/db/send-player-name-alias-review";
import { aliasFixtureAdapter, connectAliasFixture } from "../../../../fixtures/playerAliasGrouped/postgres";
import { seedAliasNewsReader } from "../../../../fixtures/playerAliasGrouped/seedAliasNewsReader";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const context = vi.hoisted(() => ({ db: null as any }));
vi.mock("lib/supabase/server", () => ({ get default() { return context.db; } }));
vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (handler: unknown) => handler }));
vi.mock("resend", () => ({ Resend: class { emails = { send: () => { throw new Error("Mail is disabled in this fixture."); } }; } }));

const PUBLISHED = "2026-12-04T16:53:01.052Z";
const BODY = "Boston's Mittelstadt may return tomorrow.";
const LITERAL = "Mittelstadt";
const ACTOR = { kind: "admin", id: "fixture-worker-reviewer" } as const;
const OTHER_PLAYER = 8499998;

const enabled = Boolean(process.env.FHFH_ALIAS_PG_FIXTURE);
describe.skipIf(!enabled)("R12 durable grouped worker on disposable PostgreSQL", () => {
  let pool: ReturnType<typeof connectAliasFixture>;
  let db: ReturnType<typeof aliasFixtureAdapter>;
  let sequence = 0;
  beforeAll(() => {
    pool = connectAliasFixture();
    db = aliasFixtureAdapter(pool);
    context.db = db;
    vi.stubGlobal("fetch", async () => { throw Error("External calls are disabled in this fixture."); });
  });
  afterAll(async () => { await pool?.end(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  beforeEach(async () => {
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "false");
    vi.stubEnv("CRON_SECRET", "fixture-worker");
    await pool.query(`truncate player_alias_review_queue_history,player_alias_review_events,player_alias_review_reader_editions,
      player_alias_review_corrections,player_alias_review_targets,player_alias_review_decisions,player_alias_review_previews,
      lineup_unresolved_player_names,tweet_pipeline_jobs,players,teams,line_source_snapshots,tweet_pattern_review_items,news_feed_items,news_feed_item_players restart identity cascade`);
    await pool.query(`insert into teams (id,abbreviation) values (6,'BOS');`);
    await pool.query(`insert into players (id,"fullName","lastName",position) values ($1,'Casey Mittelstadt','Mittelstadt','C'),($2,'Manual Player','Player','C')`, [CASEY_ID, OTHER_PLAYER]);
  });

  async function decision(count = 1, options: { card?: boolean; older?: number; sameSource?: boolean; scope?: "pending" | "history" } = {}) {
    const preview = (await pool.query(`insert into player_alias_review_previews(actor,request,manifest) values($1,'{}','[]') returning id`, [ACTOR])).rows[0].id;
    const id: string = (await pool.query(`insert into player_alias_review_decisions(preview_id,actor,scope,mode,player_id,idempotency_key)
      values ($1,$2,$4,'apply',$3,gen_random_uuid()) returning id`, [preview, ACTOR, CASEY_ID, options.scope ?? "pending"])).rows[0].id;
    const ids: string[] = [];
    const queueIds: string[] = [];
    let cardId: string | undefined;
    let shared: OriginalSpan | undefined;
    for (let i = 0; i < count; i++) {
      const n = ++sequence;
      const start = BODY.indexOf(LITERAL);
      const fresh: OriginalSpan = { family: "general", captureKey: `worker-capture-${n}`, originalId: fixtureStatusId(PUBLISHED, n),
        carrierId: null, role: "primary", author: `Worker${n}`, publishedAt: PUBLISHED, receivedAt: PUBLISHED, revision: PUBLISHED,
        body: BODY, hash: createHash("sha256").update(BODY).digest("hex"), start, end: start + LITERAL.length, literal: LITERAL, units: "utf16" };
      if (options.sameSource) shared ??= fresh;
      const original = shared ?? fresh;
      await pool.query(`insert into line_source_snapshots(capture_key,source,tweet_id,source_handle,raw_text,enriched_text,tweet_posted_at,observed_at,updated_at,snapshot_date)
        values($1,'worker-fixture',$2,$3,$4,$4,$5,$5,$5,'2026-12-04') on conflict do nothing`,
      [original.captureKey, original.originalId, original.author, original.body, original.publishedAt]);
      const { guard } = await readReviewRows(db, { table: "line_source_snapshots", where: { capture_key: original.captureKey },
        columns: ["capture_key", "tweet_id", "source_handle", "raw_text", "enriched_text", "tweet_posted_at", "observed_at", "updated_at"] });
      if (options.card) cardId = (await seedAliasNewsReader(pool, { key: `worker-card-${n}`, captureKey: original.captureKey, originalId: original.originalId,
        author: original.author, publishedAt: PUBLISHED, body: BODY, literal: LITERAL, start })).cardId;
      const queueId = randomUUID();
      await pool.query(`insert into lineup_unresolved_player_names(id,dedupe_key,source,raw_name,normalized_name,tweet_id,team_id,created_at,updated_at)
        values($1::uuid,$1::text,'worker-fixture',$2,lower($2),$3,6,$4,$4)`, [queueId, LITERAL, original.originalId, PUBLISHED]);
      const frozen: ReviewTarget = { key: queueId, queueId, classification: "eligible", reason: "Worker fixture approval", original,
        teamId: 6, role: "F", revision: PUBLISHED, guards: [guard], readers: await declareAliasReaders(db, original, CASEY_ID) };
      const targetId = (await pool.query(`insert into player_alias_review_targets(decision_id,target_key,queue_id,frozen,due_at)
        values($1,$2::text,$2::uuid,$3,clock_timestamp()-make_interval(secs=>$4::int)) returning id`, [id, queueId, frozen, 120 - i])).rows[0].id;
      ids.push(targetId);
      queueIds.push(queueId);
    }
    const job = `alias-decision:${id}`;
    await pool.query(`insert into tweet_pipeline_jobs(job_key,payload,next_attempt_at,updated_at)
      values($1,jsonb_build_object('decisionId',$2::text),clock_timestamp()-make_interval(secs=>$3::int),clock_timestamp()-make_interval(secs=>$3::int))`,
    [job, id, options.older ?? 20]);
    return { id, job, ids, queueIds, cardId };
  }

  async function rpc(name: string, args: Record<string, unknown>) {
    const result = await db.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  }
  async function state(id: string) {
    return (await pool.query(`select t.state,t.reason,t.attempts,t.generation,t.correction_id,t.written_row,q.status as queue_status,
      q.resolved_player_id,j.status as job_status
      from player_alias_review_targets t join lineup_unresolved_player_names q on q.id=t.queue_id
      join tweet_pipeline_jobs j on j.job_key='alias-decision:'||t.decision_id where t.id=$1`, [id])).rows[0];
  }
  async function due(target: string, job: string) {
    await pool.query(`update player_alias_review_targets set due_at=clock_timestamp()-interval '5 seconds' where id=$1`, [target]);
    await pool.query(`update tweet_pipeline_jobs set next_attempt_at=clock_timestamp()-interval '5 seconds' where job_key=$1`, [job]);
  }
  async function events(id: string) {
    return (await pool.query(`select kind,data from player_alias_review_events where target_id=$1 order by at,effect_key`, [id])).rows;
  }
  async function claimAndAttempt() {
    const owner = randomUUID();
    const { key, targets } = await rpc("alias_review_claim_pending", { p_owner: owner });
    const selected = targets[0];
    const fence = { p_id: selected.id, p_generation: selected.generation, p_owner: owner };
    const target = await rpc("alias_review_attempt", fence);
    return { fence, target, key };
  }
  async function expire(job: string) {
    await pool.query(`update tweet_pipeline_jobs set lease_expires_at=clock_timestamp()-interval '1 second' where job_key=$1`, [job]);
  }
  const claimsOnly = (count: number) => ({ claimed: true, processedOriginals: count, verifiedClears: count });

  it("rotates a parked older job behind ready old and new jobs, and limits ten targets and two originals", async () => {
    const held = await decision(1, { older: 90 });
    const older = await decision(12, { older: 60 });
    const fresh = await decision(1);
    const { fence } = await claimAndAttempt();
    expect(fence.p_id).toBe(held.ids[0]);
    await rpc("alias_review_finish_target", { ...fence, p_state: "deferred", p_reason: "Independent evidence is unavailable.", p_witness: [] });
    await rpc("alias_review_finish_job", { p_key: held.job, p_owner: fence.p_owner });
    let selectedCount = 0;
    const observed = { ...db, rpc: async (name: string, args: Record<string, unknown>) => {
      const result = await db.rpc(name, args);
      if (name === "alias_review_claim_pending") selectedCount = result.data?.targets.length ?? 0;
      return result;
    } };
    const old = await runAliasDecisionJob(observed);
    expect(selectedCount).toBe(10);
    expect(old).toMatchObject({ ...claimsOnly(2), decisionId: older.id, examined: 2 });
    expect((await runAliasDecisionJob(db))).toMatchObject({ ...claimsOnly(1), decisionId: fresh.id });
    expect(await state(held.ids[0]!)).toMatchObject({ state: "deferred", queue_status: "pending", correction_id: null });
    expect(await state(older.ids[2]!)).toMatchObject({ state: "queued", attempts: 0 });
    expect((await pool.query(`select count(*)::int n from player_alias_review_corrections`)).rows[0].n).toBe(3);
  });

  it("does not dispatch correction when a dependency read runs past the work deadline", async () => {
    const work = await decision();
    let elapsed = 0;
    const observed = { ...db, rpc: async (name: string, args: Record<string, unknown>) => {
      const result = await db.rpc(name, args);
      if (name === "alias_review_read_dependency") elapsed = 20_001;
      return result;
    } };
    const receipt = await runAliasDecisionJob(observed, () => elapsed);
    expect(receipt.verifiedClears).toBe(0);
    expect(await state(work.ids[0]!)).toMatchObject({ correction_id: null, queue_status: "pending" });
    expect((await events(work.ids[0]!)).filter(event => event.kind === "reprocessed")).toEqual([]);
  });

  it.each(["write", "readback"] as const)("retains exactly one correction if the deadline expires during %s", async stage => {
    const work = await decision(1, { card: true });
    const id = work.ids[0]!;
    let elapsed = 0;
    let writes = 0;
    let correctionId: string | undefined;
    const observed = { ...db, rpc: async (name: string, args: Record<string, unknown>) => {
      const result = await db.rpc(name, args);
      if (name === "alias_review_correct" && !result.error) {
        writes++;
        correctionId = result.data.correctionId;
        if (stage === "write") elapsed = 20_001;
      } else if (name === "alias_review_read_dependency" && correctionId && stage === "readback") elapsed = 20_001;
      return result;
    } };
    const receipt = await runAliasDecisionJob(observed, () => elapsed);
    expect(receipt.verifiedClears).toBe(0);
    expect(await state(id)).toMatchObject({ queue_status: "resolved", correction_id: correctionId });
    expect((await events(id)).filter(event => event.kind === "verified")).toEqual([]);
    await due(id, work.job);
    expect(await runAliasDecisionJob(observed)).toMatchObject({ ...claimsOnly(1), processedOriginals: 0 });
    expect(writes).toBe(1);
  });

  it("rejects expired owners and old generations, and recovers the running target once", async () => {
    const work = await decision();
    const first = await claimAndAttempt();
    await expire(work.job);
    const resumed = await claimAndAttempt();
    expect(resumed.target.attempts).toBe(2);
    await expect(rpc("alias_review_correct", { ...first.fence, p_effects: [] })).rejects.toMatchObject({ code: "40001" });
    await rpc("alias_review_finish_target", { ...resumed.fence, p_state: "deferred", p_reason: "Probe deferral.", p_witness: [] });
    await rpc("alias_review_finish_job", { p_key: work.job, p_owner: resumed.fence.p_owner });
    await rpc("alias_review_retry", { p_target: work.ids[0], p_actor: ACTOR, p_reason: "A later qualified retry." });
    const renewed = await claimAndAttempt();
    expect(renewed.target).toMatchObject({ generation: 2, attempts: 1 });
    await expect(rpc("alias_review_correct", { ...renewed.fence, p_generation: 1, p_effects: [] })).rejects.toMatchObject({ code: expect.stringMatching(/40001|P0002/) });
    await rpc("alias_review_finish_job", { p_key: work.job, p_owner: renewed.fence.p_owner });
    await due(work.ids[0]!, work.job);
    expect(await runAliasDecisionJob(db)).toMatchObject(claimsOnly(1));
    expect((await events(work.ids[0]!)).filter(event => event.kind === "verified")).toHaveLength(1);
  });

  it.each([false, true])("records a final-attempt crash with committed correction %s", async committed => {
    const work = await decision();
    const id = work.ids[0]!;
    await pool.query(`update player_alias_review_targets set attempts=7 where id=$1`, [id]);
    const { fence, target } = await claimAndAttempt();
    expect(target.attempts).toBe(8);
    let saved: string | null = null;
    if (committed) saved = (await rpc("alias_review_correct", { ...fence, p_effects: [] })).correctionId;
    await expire(work.job);
    await runAliasDecisionJob(db);
    const result = await state(id);
    expect(result).toMatchObject({ state: "exhausted", job_status: "complete", attempts: 8, correction_id: saved,
      queue_status: committed ? "resolved" : "pending" });
    expect((await events(id)).map(event => event.kind)).toEqual(committed ? ["attempted", "reprocessed", "exhausted"] : ["attempted", "exhausted"]);
    expect((await pool.query(`select queue_id from alias_review_open_at(9223372036854775807) where queue_id=$1`, [work.queueIds[0]])).rowCount).toBe(1);
    expect(await runAliasDecisionJob(db)).toMatchObject({ claimed: false, verifiedClears: 0 });
  });

  it("checks ten shared-original targets per batch and makes the remaining two eligible on resumption", async () => {
    const work = await decision(12, { sameSource: true });
    expect(await runAliasDecisionJob(db)).toMatchObject({ ...claimsOnly(10), processedOriginals: 1, examined: 10 });
    expect(await state(work.ids[10]!)).toMatchObject({ state: "queued", attempts: 0 });
    await due(work.ids[10]!, work.job);
    expect(await runAliasDecisionJob(db)).toMatchObject({ ...claimsOnly(2), processedOriginals: 1, examined: 2 });
    expect((await events(work.ids[11]!)).filter(event => event.kind === "verified")).toHaveLength(1);
  });

  it("parks an unavailable dependency and exhausts exactly eight automatic attempts", async () => {
    const work = await decision();
    const id = work.ids[0]!;
    const failed = { ...db, rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === "alias_review_read_dependency") return { data: null, error: { code: "XX001", message: "Retained dependency unavailable." } };
      return db.rpc(name, args);
    } };
    for (let attempt = 1; attempt <= 8; attempt++) {
      const receipt = await runAliasDecisionJob(failed);
      expect(receipt.verifiedClears).toBe(0);
      expect(await state(id)).toMatchObject({ attempts: attempt, state: attempt < 8 ? "deferred" : "exhausted", correction_id: null });
      if (attempt < 8) await due(id, work.job);
    }
    const quiet = await runAliasDecisionJob(db);
    expect(quiet).toMatchObject({ claimed: false, waiting: [{ state: "exhausted", reason: "Retained dependency unavailable." }] });
    const expected = Array.from({ length: 8 }, (_, index) => ["attempted", index === 7 ? "exhausted" : "deferred"]);
    expect((await events(id)).map(event => event.kind)).toEqual(expected.flat());
  });

  it("resumes a committed correction after its acknowledgement is lost without dispatching it twice", async () => {
    const work = await decision(1, { card: true });
    const id = work.ids[0]!;
    let correctionId: string | undefined;
    let dispatches = 0;
    const lost = { ...db, rpc: async (name: string, args: Record<string, unknown>) => {
      const response = await db.rpc(name, args);
      if (name === "alias_review_correct") {
        dispatches++;
        if (!response.error && dispatches === 1) {
          correctionId = response.data.correctionId;
          return { data: null, error: { code: "08006", message: "Lost reply after COMMIT." } };
        }
      }
      return response;
    } };
    expect((await runAliasDecisionJob(lost)).verifiedClears).toBe(0);
    expect(await state(id)).toMatchObject({ state: "deferred", queue_status: "resolved", correction_id: correctionId });
    await due(id, work.job);
    expect(await runAliasDecisionJob(lost)).toMatchObject({ ...claimsOnly(1), processedOriginals: 0 });
    expect(dispatches).toBe(1);
    expect((await events(id)).filter(event => event.kind === "verified")[0]?.data.correctionId).toBe(correctionId);
    expect((await pool.query(`select correction_id from player_alias_review_reader_editions`)).rows).toEqual([{ correction_id: correctionId }]);
    expect(await runAliasDecisionJob(lost)).toMatchObject({ claimed: false, verifiedClears: 0 });
  });

  it("finds one terminal receipt even when the terminal RPC reply is lost", async () => {
    const work = await decision();
    const id = work.ids[0]!;
    const lost = { ...db, rpc: async (name: string, args: Record<string, unknown>) => {
      const response = await db.rpc(name, args);
      if (name === "alias_review_finish_target" && response.data?.state === "verified") {
        return { data: null, error: { code: "08006", message: "Lost terminal reply after COMMIT." } };
      }
      return response;
    } };
    await expect(runAliasDecisionJob(lost)).rejects.toThrow("Lost terminal reply after COMMIT.");
    expect(await state(id)).toMatchObject({ state: "verified", attempts: 1, job_status: "complete" });
    expect(await runAliasDecisionJob(db)).toMatchObject({ claimed: false, verifiedClears: 0 });
    expect((await events(id)).map(event => event.kind)).toEqual(["attempted", "reprocessed", "verified"]);
  });

  it("installs append-only edition and official evidence custody on the private schema", async () => {
    const { rows } = await pool.query(`select relation, has_table_privilege('anon',relation,'select') as anon_read,
      has_table_privilege('authenticated',relation,'select') as public_read,
      has_table_privilege('service_role',relation,'select,insert') as service_access,
      has_table_privilege('service_role',relation,'update,delete') as service_mutation,
      exists(select from pg_trigger where tgrelid=relation::regclass and tgname='alias_review_guard_write') as fenced
      from unnest(array['public.player_alias_review_reader_editions','public.line_alias_pp_corroboration']) r(relation)`);
    expect(rows).toEqual(["public.player_alias_review_reader_editions", "public.line_alias_pp_corroboration"].map(relation =>
      ({ relation, anon_read: false, public_read: false, service_access: true, service_mutation: false, fenced: true })));
  });

  it.each(["unwitnessed", "manual", "editor", "policy"] as const)("preserves an outstanding target after %s change", async failure => {
    const work = await decision(1, { card: true });
    const id = work.ids[0]!;
    const { fence, target } = await claimAndAttempt();
    const { effects } = await prepareAliasCorrection(db, target.frozen, CASEY_ID);
    const { correctionId } = await rpc("alias_review_correct", { ...fence, p_effects: effects });
    if (failure === "unwitnessed") await pool.query(`update player_alias_review_targets set written_row=null where id=$1`, [id]);
    if (failure === "manual") await pool.query(`update lineup_unresolved_player_names set resolved_player_id=$1,updated_at=clock_timestamp() where id=$2`, [OTHER_PLAYER, work.queueIds[0]]);
    if (failure === "editor") await pool.query(`update news_feed_items set headline='Later editor headline',updated_at=clock_timestamp() where id=$1`, [work.cardId]);
    if (failure === "policy") vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    await expire(work.job);
    const receipt = await runAliasDecisionJob(db);
    expect(receipt.verifiedClears).toBe(0);
    const result = await state(id);
    expect(result).toMatchObject({ correction_id: correctionId, state: failure === "unwitnessed" ? "awaiting" : "conflict",
      resolved_player_id: failure === "manual" ? OTHER_PLAYER : CASEY_ID });
    if (failure === "unwitnessed") expect(result.reason).toBe("Awaiting verification — no matching write");
    if (failure === "editor") expect((await pool.query(`select headline from news_feed_items where id=$1`, [work.cardId])).rows[0].headline).toBe("Later editor headline");
    expect((await pool.query(`select queue_id from alias_review_open_at(9223372036854775807) where queue_id=$1`, [work.queueIds[0]])).rowCount).toBe(1);
    expect((await events(id)).filter(event => event.kind === "verified")).toEqual([]);
    expect((await events(id)).filter(event => event.kind === "reprocessed")).toHaveLength(1);
  });

  async function dispatchGrouped(request: Record<string, unknown>) {
    let code = 200;
    let body: any;
    await groupedAliasApi({ method: "POST", body: request, supabase: db } as any,
      { setHeader() {}, status(n: number) { code = n; return this; }, json(value: unknown) { body = value; } } as any, ACTOR);
    return { code, body };
  }

  async function dispatchReplay() {
    let code = 200;
    let body: any;
    await handler({ method: "POST", headers: { authorization: "Bearer fixture-worker" }, query: {} } as any,
      { setHeader() {}, status(n: number) { code = n; return this; }, json(value: unknown) { body = value; } } as any);
    return { code, body };
  }

  async function storedConfirmation(request: object, targets: unknown[]) {
    const idempotencyKey = randomUUID();
    const manifest = { complete: true, idempotencyKey, targets };
    const previewId = (await pool.query(`insert into player_alias_review_previews(actor,request,manifest)
      values ($1,$2,$3) returning id`, [ACTOR, request, manifest])).rows[0].id;
    return { action: "confirm", idempotencyKey, previewId };
  }

  it("fences stored historical confirm, undo and retry while servicing a newer pending job exactly once", async () => {
    const historical = await decision(1, { scope: "history", older: 900 });
    const heldHistorical = await decision(1, { scope: "history", older: 800 });
    const detached = await decision(1, { older: 700 });
    const detachedUndo = await decision(1, { older: 600 });
    await pool.query(`update player_alias_review_targets set state='conflict',reason='Archived conflict' where id=$1`, [historical.ids[0]]);
    await pool.query(`update player_alias_review_targets set state='deferred',reason='Archived retry' where id=$1`, [heldHistorical.ids[0]]);
    await pool.query(`update player_alias_review_targets set queue_id=null,frozen=frozen || '{"queueId":null}',reason='Detached archive'
      where id=$1`, [detached.ids[0]]);
    await pool.query(`update player_alias_review_decisions set mode='undo',supersedes=$2 where id=$1`, [detachedUndo.id, historical.id]);
    await pool.query(`update player_alias_review_targets set frozen=frozen || jsonb_build_object('priorTarget',$2::text),reason='Historical undo parent'
      where id=$1`, [detachedUndo.ids[0], historical.ids[0]]);
    const protectedCases = [historical, heldHistorical, detached, detachedUndo];
    const snapshot = () => Promise.all(protectedCases.map(async work => {
      const { rows } = await pool.query(`
      select to_jsonb(d) decision,to_jsonb(j) job,to_jsonb(t) target,to_jsonb(q) queue,
        (select count(*)::int from player_alias_review_corrections c where c.target_id=t.id) corrections,
        (select count(*)::int from player_alias_review_events e where e.decision_id=d.id) events
      from player_alias_review_decisions d join tweet_pipeline_jobs j on j.job_key=$2
      join player_alias_review_targets t on t.decision_id=d.id join lineup_unresolved_player_names q on q.id=$3
      where d.id=$1`, [work.id, work.job, work.queueIds[0]]);
      return rows[0];
    }));
    const before = await snapshot();
    const original = before[0].target.frozen;

    const confirm = async (request: object, targets: unknown[]) => {
      expect((await dispatchGrouped(await storedConfirmation(request, targets))).code).toBe(409);
    };
    await confirm({ scope: "history", mode: "apply", playerId: CASEY_ID }, [original]);
    await confirm({ scope: "pending", mode: "apply", playerId: CASEY_ID }, [{ ...original, queueId: null }]);
    await confirm({ scope: "pending", mode: "undo", decisionId: historical.id, reason: "Stored archive draft" }, [{ ...original,
      priorTarget: historical.ids[0], priorGeneration: 1, priorState: "conflict" }]);
    await confirm({ scope: "pending", mode: "undo", decisionId: detached.id, reason: "Detached archive draft" }, [{ ...original,
      priorTarget: detached.ids[0], priorGeneration: 1, priorState: "queued" }]);
    await confirm({ scope: "pending", mode: "mention", playerId: CASEY_ID, reason: "Archive supersession" }, [{ ...original,
      supersedesTarget: { id: historical.ids[0], generation: 1, state: "conflict" } }]);
    for (const work of protectedCases) {
      expect((await dispatchGrouped({ action: "retry", targetId: work.ids[0], reason: "Retry archive" })).code).toBe(409);
    }
    expect(await snapshot()).toEqual(before);

    const pending = await decision(1);
    const delayed = await decision(1, { older: -600 });
    await pool.query(`update tweet_pipeline_jobs set next_attempt_at=clock_timestamp()+interval '10 minutes' where job_key=$1`, [delayed.job]);
    await pool.query(`update player_alias_review_targets set state='deferred', reason='Pending reader proof' where id=$1`, [delayed.ids[0]]);
    expect(await dispatchReplay()).toMatchObject({ code: 200, body: { claimed: true, decisionId: pending.id, verifiedClears: 1 } });
    expect(await dispatchReplay()).toEqual({ code: 200, body: { claimed: false, examined: 0, verifiedClears: 0,
      waiting: [{ state: "deferred", reason: "Pending reader proof", due_at: expect.any(String) }] } });
    expect((await dispatchGrouped({ action: "retry", targetId: delayed.ids[0], reason: "Reader ready" })).body).toMatchObject({ retried: true });
    expect(await dispatchReplay()).toMatchObject({ code: 200, body: { claimed: true, decisionId: delayed.id, verifiedClears: 1 } });
    expect(await dispatchReplay()).toMatchObject({ code: 200, body: { claimed: false, verifiedClears: 0, waiting: [] } });
    expect(await snapshot()).toEqual(before);
    for (const target of [pending.ids[0]!, delayed.ids[0]!]) {
      expect((await events(target)).filter(event => event.kind === "verified")).toHaveLength(1);
    }
    // The original historical claim still exists for separately authorized callers.
    const historicalClaim = await rpc("alias_review_claim", { p_owner: randomUUID() });
    expect(historicalClaim).toMatchObject({ decision: { id: historical.id, scope: "history" } });
  });

  it("confirms, verifies and undoes a real pending mention idempotently through the same fences", async () => {
    const seed = await decision();
    await pool.query(`update player_alias_review_targets set state='skipped' where id=$1`, [seed.ids[0]]);
    await pool.query(`update tweet_pipeline_jobs set status='complete' where job_key=$1`, [seed.job]);
    const frozen = (await pool.query(`select frozen from player_alias_review_targets where id=$1`, [seed.ids[0]])).rows[0].frozen;
    const approved = await storedConfirmation({ scope: "pending", mode: "mention", playerId: CASEY_ID, queueId: seed.queueIds[0] }, [frozen]);
    const applied = await dispatchGrouped(approved);
    expect(applied).toMatchObject({ code: 200, body: { targets: 1, reused: false } });
    expect(await dispatchGrouped(approved)).toMatchObject({ code: 200, body: { decisionId: applied.body.decisionId, reused: true } });
    expect(await dispatchReplay()).toMatchObject({ code: 200, body: { decisionId: applied.body.decisionId, verifiedClears: 1 } });
    const targets = await rpc("alias_review_undo_targets", { p_decision: applied.body.decisionId, p_offset: 0, p_limit: 1 });
    const undo = await storedConfirmation({ scope: "pending", mode: "undo", decisionId: applied.body.decisionId, reason: "Reverse fixture mention" }, targets);
    const reversal = await dispatchGrouped(undo);
    expect(reversal).toMatchObject({ code: 200, body: { targets: 1, reused: false } });
    expect(await dispatchReplay()).toMatchObject({ code: 200, body: { decisionId: reversal.body.decisionId, verifiedClears: 0,
      outcomes: [{ state: "reopened", newClears: 0 }] } });
    expect(await dispatchGrouped(undo)).toMatchObject({ code: 200, body: { decisionId: reversal.body.decisionId, reused: true } });
    expect(await dispatchReplay()).toMatchObject({ code: 200, body: { claimed: false, verifiedClears: 0, waiting: [] } });
    expect((await pool.query(`select status,resolved_player_id from lineup_unresolved_player_names where id=$1`, [seed.queueIds[0]])).rows[0])
      .toEqual({ status: "pending", resolved_player_id: null });
  });

  it("requires the job lock before taking a pending retry target lock", async () => {
    const work = await decision();
    const target = work.ids[0]!;
    await pool.query(`update player_alias_review_targets set state='deferred' where id=$1`, [target]);
    const workerLease = await pool.connect();
    await workerLease.query("begin");
    let retry: Promise<unknown> | undefined;
    try {
      await workerLease.query(`select job_key from tweet_pipeline_jobs where job_key=$1 for update`, [work.job]);
      retry = rpc("alias_review_retry_pending", { p_actor: ACTOR, p_reason: "Proof now available", p_target: target });
      await vi.waitFor(async () => {
        const { rows } = await pool.query(`select 1 from pg_stat_activity where pid<>pg_backend_pid()
          and wait_event_type='Lock' and query like '%alias_review_retry_pending%'`);
        expect(rows).toHaveLength(1);
      });
      await expect(workerLease.query(`select id from player_alias_review_targets where id=$1 for update nowait`, [target])).resolves.toMatchObject({ rowCount: 1 });
    } finally {
      await workerLease.query("rollback");
      workerLease.release();
    }
    expect(await retry).toBe(true);
    expect(await state(target)).toMatchObject({ state: "queued", generation: 2, attempts: 0 });
  });

  it("uses authenticated POST, distinguishes disabled, skipped and a healthy no-reader closure", async () => {
    const work = await decision();
    const dispatch = async (method: string, token = "fixture-worker", action?: string, local = false, route = handler) => {
      let code = 200;
      let body: any;
      const headers = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(local ? { host: "localhost" } : {}) };
      await route({ method, headers, query: {}, ...(action ? { body: { action } } : {}), ...(local ? { socket: { remoteAddress: "127.0.0.1" } } : {}) } as any,
        { setHeader() {}, status(n: number) { code = n; return this; }, json(value: unknown) { body = value; }, end() {} } as any);
      return { code, body };
    };
    expect((await dispatch("POST", "")).code).toBe(401);
    vi.stubEnv("NODE_ENV", "development");
    expect(await dispatch("GET", "", undefined, true)).toMatchObject({ code: 200, body: { readOnly: true } });
    expect((await dispatch("POST", "", undefined, true)).code).toBe(403);
    expect((await dispatch("POST", "", "attribution", true)).code).toBe(403);
    vi.stubEnv("PLAYER_ALIAS_DAILY_DIGEST_ENABLED", undefined);
    expect((await dispatch("POST", "", undefined, true, sendDigest)).code).toBe(403);
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "false");
    expect((await dispatch("POST", "", "attribution")).code).toBe(401);
    expect(await dispatch("POST", "fixture-worker", "attribution")).toMatchObject({ code: 200, body: { attribution: { skipped: true } } });
    expect(await state(work.ids[0]!)).toMatchObject({ state: "queued", attempts: 0, correction_id: null });
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    expect(await dispatch("GET")).toMatchObject({ code: 200, body: { readOnly: true, enabled: true, method: "POST" } });
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "false");
    expect(await dispatch("POST")).toMatchObject({ code: 200, body: { skipped: true, verifiedClears: 0 } });
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "false");
    expect(await dispatch("POST")).toMatchObject({ code: 200, body: { skipped: true } });
    expect(await state(work.ids[0]!)).toMatchObject({ state: "queued", attempts: 0, correction_id: null });
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const { fence } = await claimAndAttempt();
    expect(await rpc("alias_review_finish_target", { ...fence, p_state: "skipped", p_reason: "No operation was requested.", p_witness: [] })).toMatchObject({ state: "skipped", newClears: 0 });
    await rpc("alias_review_finish_job", { p_key: work.job, p_owner: fence.p_owner });
    expect(await state(work.ids[0]!)).toMatchObject({ state: "skipped", queue_status: "pending", correction_id: null });
    const fresh = await decision();
    expect(await dispatch("POST")).toMatchObject({ code: 200, body: { verifiedClears: 1 } });
    expect(await state(fresh.ids[0]!)).toMatchObject({ state: "verified", reason: "Identity verified · no applicable reader" });
    const terminal = (await events(fresh.ids[0]!)).find(event => event.kind === "verified");
    expect(terminal?.data.readers).toMatchObject([{ changes: 0, state: "verified" }, { changes: 0, state: "verified" }]);
  });
});
