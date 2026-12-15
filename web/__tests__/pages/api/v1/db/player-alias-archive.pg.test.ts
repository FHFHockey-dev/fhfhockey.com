// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import handler from "pages/api/v1/db/player-name-aliases";
import replayHandler from "pages/api/v1/db/replay-player-aliases";
import { getServerSideProps as publishedNewsPage } from "pages/news";
import type { NewsFeedItem } from "lib/newsFeed";
import { runAliasDecisionJob, runHistoryDecisionJob } from "lib/sources/aliasReview/worker";
import { aliasFixtureAdapter, connectAliasFixture } from "../../../../fixtures/playerAliasGrouped/postgres";
import { a4ArchiveRestoration, a4PendingOutage } from "../../../../fixtures/playerAliasGrouped/qualificationOracle";
import { seedAliasNewsReader } from "../../../../fixtures/playerAliasGrouped/seedAliasNewsReader";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const holder = vi.hoisted(() => ({ db: null as any }));
vi.mock("lib/supabase/server", () => ({ get default() { return holder.db; } }));
vi.mock("lib/supabase", () => ({
  createClientWithToken: (token: string) => ({
    auth: { getUser: async () => ({ data: { user: token === "archive-admin" ? { id: token } : null }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: "admin" } }) }) }) }),
  }),
}));

type RetainedCapture = typeof a4PendingOutage.captures[number] | typeof a4ArchiveRestoration.corpus[number]["capture"];
const spelling = "j. sample";
const playerId = a4PendingOutage.candidates[0].playerId;
const heldId = a4PendingOutage.oracle.retainedOpenIds[0];

// Runs only on the history fixture (run-offline.py --history): the six installed alias files, then the archive
// index and the history-only dispatch functions.
describe.skipIf(!process.env.FHFH_ALIAS_PG_FIXTURE || !process.env.FHFH_ALIAS_HISTORY_FIXTURE)("archive alias review through the grouped API and native readers", () => {
  let pool: Pool;
  let db: ReturnType<typeof aliasFixtureAdapter>;
  beforeAll(() => {
    pool = connectAliasFixture();
    db = aliasFixtureAdapter(pool);
    holder.db = db;
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("PLAYER_ALIAS_HISTORY_REVIEW_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("CRON_SECRET", "archive-fixture-worker");
    vi.stubGlobal("fetch", async () => { throw Error("External calls are disabled in this fixture."); });
  });
  afterAll(async () => {
    await pool?.end();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function api(method: "GET" | "POST", values: Record<string, unknown>, actor: string | null = "archive-admin") {
    let status = 200;
    let body: any;
    await handler({ method, headers: actor ? { authorization: "Bearer " + actor } : {},
      query: method === "GET" ? values : {}, body: method === "POST" ? values : {} } as any, {
      setHeader: () => {}, status(code: number) { status = code; return this; },
      json(value: any) { body = value; return this; }, end() {},
    } as any);
    return { status, body };
  }

  async function replay(values: Record<string, unknown>, actor = "archive-admin") {
    let status = 200;
    let body: any;
    await replayHandler({ method: "POST", headers: { authorization: "Bearer " + actor }, query: {}, body: values } as any, {
      setHeader: () => {}, status(code: number) { status = code; return this; },
      json(value: any) { body = value; return this; }, end() {},
    } as any);
    return { status, body };
  }

  async function reviewWrites() {
    const { rows } = await pool.query(`select
      (select count(*) from player_alias_review_decisions)::int decisions,
      (select count(*) from tweet_pipeline_jobs)::int jobs,
      (select count(*) from lineup_player_name_aliases)::int aliases,
      (select count(*) from player_alias_review_targets)::int targets,
      (select count(*) from player_alias_review_corrections)::int corrections,
      (select count(*) from player_alias_review_reader_editions)::int editions,
      (select count(*) from player_alias_review_events)::int events`);
    return rows[0];
  }

  async function jobState(decisionId: string) {
    return (await pool.query("select status,attempts,owner from tweet_pipeline_jobs where job_key=$1", ["alias-decision:" + decisionId])).rows[0];
  }

  async function ok(method: "GET" | "POST", values: Record<string, unknown>) {
    const response = await api(method, values);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body;
  }

  async function preview(values: Record<string, unknown>) {
    const response = await ok("POST", { action: "preview", playerId, spelling, ...values });
    expect(response.pendingPreview).toBeUndefined();
    return response.preview;
  }

  function confirm(value: { id: string; idempotencyKey: string }) {
    return ok("POST", { action: "confirm", previewId: value.id, idempotencyKey: value.idempotencyKey });
  }

  function fill(firstDate: string, lastDate: string, limit = 50, family = "general") {
    return ok("POST", { action: "fill_history", firstDate, lastDate, family, limit });
  }

  async function capture(source: RetainedCapture, omitBody = false, linkedFromLines = false) {
    const quote = source.originalRole === "quoted";
    const wrapper = "https://x.com/" + source.carrierAuthor + "/status/" + source.carrierStatusId;
    const original = "https://x.com/" + source.originalAuthor + "/status/" + source.originalStatusId;
    const selected = omitBody ? null : source.originalBody;
    const primary = quote ? source.carrierBody : selected;
    await pool.query(`insert into public.line_source_snapshots
      (capture_key,source,source_handle,tweet_id,tweet_url,source_url,quoted_tweet_id,quoted_tweet_url,quoted_author_handle,
       primary_text_source,raw_text,enriched_text,quoted_raw_text,quoted_enriched_text,tweet_posted_at,observed_at,updated_at,
       metadata,raw_payload,snapshot_date,nhl_filter_status,matched_player_ids)
      values($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$10,$11,$11,$12,$13,$14,$15,'{}',$16,'rejected_ambiguous',$17)`,
    [source.captureKey, source.sourceKey, source.carrierAuthor.toLowerCase(), source.carrierStatusId, wrapper,
      quote ? source.originalStatusId : null, quote ? original : null, quote ? source.originalAuthor.toLowerCase() : null,
      source.primaryTextSource, primary, quote ? selected : null, source.carrierPublishedAt, source.receivedAt,
      "2026-12-04T18:00:00.000001Z", quote ? { quotedPostedAt: source.publishedAt } : {}, source.publishedAt!.slice(0, 10),
      linkedFromLines ? [playerId] : null]);
  }

  async function nativeCard(source: RetainedCapture, key: string) {
    return seedAliasNewsReader(pool, { key, captureKey: source.captureKey, originalId: source.originalStatusId,
      author: source.originalAuthor, publishedAt: source.publishedAt!, body: source.originalBody, literal: "J. Sample", start: 0,
      carrierId: source.originalRole === "quoted" ? source.carrierStatusId : null });
  }

  async function news() {
    const result = await publishedNewsPage({} as Parameters<typeof publishedNewsPage>[0]);
    if (!("props" in result)) throw Error("The ordinary published News page did not return cards.");
    return new Map((await result.props).items.map(card => [card.id, card]));
  }

  function cardIdentity(card: NewsFeedItem | undefined) {
    return card?.players.map(link => ({ playerId: link.player_id, name: link.player_name, role: link.role }));
  }

  async function sourceState() {
    return (await pool.query(`select to_jsonb(s) snapshot from line_source_snapshots s order by capture_key`)).rows.map(row => row.snapshot);
  }

  async function queueState() {
    return (await pool.query(`select to_jsonb(q) row from lineup_unresolved_player_names q order by id`)).rows.map(row => row.row);
  }

  it("keeps pending and restored history isolated, then corrects and compensates one exact archived on-reader effect", async () => {
    const { corpus, oracle } = a4ArchiveRestoration;
    const pending = a4PendingOutage;
    const late = corpus.find(entry => entry.capture.captureKey === "a4:restored-late")!.capture;
    const lateCopy = corpus.find(entry => entry.capture.captureKey === "a4:restored-late-duplicate")!.capture;
    const incomplete = corpus.find(entry => entry.capture.captureKey === "a4:restored-repeated")!.capture;
    const untouched = corpus.find(entry => entry.capture.captureKey === "a4:archive-covered")!.capture;

    await pool.query("insert into teams(id,abbreviation,name) values(6,'BOS','Boston Bruins'); insert into seasons values (20262027);");
    await pool.query('insert into players(id,"fullName","lastName",position,team_id) values($1,$2,$3,$4,6)', [playerId, "Jordan Sample", "Sample", "C"]);
    await pool.query('insert into rosters("playerId","teamId","seasonId",created_at,is_current) values($1,6,20262027,$2,true)',
      [playerId, pending.roster[0].created_at]);
    for (const entry of corpus) {
      if (entry.capture === late || entry.capture === lateCopy) continue;
      await capture(entry.capture, entry.capture === incomplete, entry.linkedPlayerId != null);
    }
    for (const [index, source] of pending.captures.entries()) {
      if (!corpus.some(entry => entry.capture.captureKey === source.captureKey)) await capture(source);
      const row = pending.rows[index]!;
      await pool.query(`insert into lineup_unresolved_player_names
        (id,dedupe_key,raw_name,normalized_name,source,tweet_id,team_id,context_text,created_at,updated_at,metadata)
        values($1::uuid,$1::uuid::text,$2,$3,$4,$5,$6,$7,$8,$8,$9)`,
      [row.id, row.rawName, row.normalizedName, source.sourceKey, source.carrierStatusId, row.teamId, source.originalBody, row.revision,
        { captureKey: source.captureKey, sourcePublishedAt: source.publishedAt, primaryTweetId: source.originalStatusId, occurrenceOnly: true,
          evidence: { start: row.span.start, end: row.span.end, text: row.span.literal } }]);
      if (row.id !== heldId) await nativeCard(source, row.newsKey);
    }
    const sentinel = await nativeCard(untouched, "A4 unapproved covered sentinel");
    // With the history scope off, the installed archive schema changes nothing: every archive route keeps the pending release refusal.
    vi.stubEnv("PLAYER_ALIAS_HISTORY_REVIEW_ENABLED", "false");
    vi.stubEnv("PLAYER_ALIAS_ARCHIVE_FILL_ENABLED", "true");
    const blockedArchive = { status: 409, body: { success: false, message: "Archive discovery and corrections are unavailable in this pending-queue release." } };
    const writesBeforeFlag = await reviewWrites();
    expect(await api("GET", { view: "discovery", name: spelling, playerId })).toMatchObject(blockedArchive);
    expect(await api("POST", { action: "fill_history", family: "general", firstDate: "2026-11-16", lastDate: "2026-11-30" })).toMatchObject(blockedArchive);
    expect(await api("POST", { action: "preview", scope: "history", mode: "apply", spelling, playerId, references: ["x"] })).toMatchObject(blockedArchive);
    expect((await ok("GET", { view: "groups" })).historyEnabled).toBeUndefined();
    expect((await pool.query("select partition from player_alias_archive_partitions")).rowCount).toBe(0);
    expect(await reviewWrites()).toEqual(writesBeforeFlag);
    vi.stubEnv("PLAYER_ALIAS_ARCHIVE_FILL_ENABLED", "false");
    vi.stubEnv("PLAYER_ALIAS_HISTORY_REVIEW_ENABLED", "true");
    expect((await ok("GET", { view: "groups" })).historyEnabled).toBe(true);
    const off = await api("POST", { action: "fill_history", family: "general", firstDate: "2026-11-16", lastDate: "2026-11-30" });
    expect(off.status, JSON.stringify(off.body)).toBe(409);
    vi.stubEnv("PLAYER_ALIAS_ARCHIVE_FILL_ENABLED", "true");
    expect((await api("POST", { action: "fill_history", family: "general", firstDate: "2026-02-30", lastDate: "2026-11-30" })).status).toBe(400);
    expect((await api("POST", { action: "fill_history", family: "general", firstDate: "2026-11-16", lastDate: "2026-11-30" }, "archive-fixture-worker")).status).toBe(403);
    expect((await api("GET", { view: "fill_history", family: "general", firstDate: "2026-11-16", lastDate: "2026-11-30" })).status).toBe(400);
    expect((await pool.query("select partition from player_alias_archive_partitions")).rowCount).toBe(0);
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "false");
    const initialFill = await fill("2026-11-16", "2026-11-30");
    expect(initialFill.coverage).toMatchObject({ batchChecked: 2 });
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    await fill("2026-11-01", "2026-11-15");
    await fill("2026-11-01", "2026-11-30", 50, "ccc");
    const missing = await ok("GET", { view: "discovery", name: spelling, playerId });
    expect(missing.coverage).toMatchObject({ complete: false, partitions: expect.arrayContaining([
      expect.objectContaining({ partition: "general:2026-11-01/2026-11-15", checked: null, matched: null }),
    ]) });
    expect(missing.items.some((item: { originalId: string }) => item.originalId === late.originalStatusId)).toBe(false);
    const sentinelBefore = (await news()).get(sentinel.cardId);
    const sentinelReference = missing.items.find((item: { originalId: string }) => item.originalId === untouched.originalStatusId).reference;
    const unconfirmed = await preview({ scope: "history", mode: "apply", references: [sentinelReference] });
    expect(unconfirmed.counts.eligible).toBe(1);
    const onlyPending = await preview({ scope: "pending", mode: "apply" });
    expect(onlyPending.targets.filter((target: any) => target.classification === "eligible").map((target: any) => target.queueId).sort())
      .toEqual(pending.oracle.approved.map(target => target.id).sort());
    const completed = await confirm(onlyPending);
    const queueRun = await runAliasDecisionJob(db);
    expect(queueRun.verifiedClears, JSON.stringify(queueRun)).toBe(2);
    const queueAfterPending = await queueState();
    expect((await ok("GET", { view: "mentions", name: spelling })).items.map((item: any) => item.id)).toEqual([heldId]);
    expect((await news()).get(sentinel.cardId)).toEqual(sentinelBefore);
    const beforeRestore = await ok("GET", { view: "discovery", name: spelling, playerId, limit: 1 });
    expect(beforeRestore.revision).toMatch(/^[0-9a-f]{64}$/);
    expect(beforeRestore.nextOffset).toBeGreaterThan(0);
    expect((await api("GET", { view: "discovery", name: spelling, playerId, limit: 1, offset: beforeRestore.nextOffset })).status).toBe(409);
    const sameFrontier = await ok("GET", { view: "discovery", name: spelling, playerId, limit: 1,
      offset: beforeRestore.nextOffset, revision: beforeRestore.revision });
    expect(sameFrontier.revision).toBe(beforeRestore.revision);
    expect(sameFrontier.items[0]?.originalId).not.toBe(beforeRestore.items[0]?.originalId);

    await capture(late);
    await capture(lateCopy);
    await pool.query("update line_source_snapshots set raw_text=$2,enriched_text=$2,updated_at=clock_timestamp() where capture_key=$1",
      [incomplete.captureKey, incomplete.originalBody]);
    const targetCard = await nativeCard(late, "A4 restored archive target");
    const before = (await news()).get(targetCard.cardId)!;
    for (let count = 0; count < 3; count++) await fill("2026-11-01", "2026-11-15", 1);
    expect((await api("GET", { view: "discovery", name: spelling, playerId, limit: 1,
      offset: beforeRestore.nextOffset, revision: beforeRestore.revision })).status).toBe(409);
    const revived = await ok("GET", { view: "discovery", name: spelling, playerId });
    expect(revived.coverage.complete).toBe(true);
    expect(revived.revision).not.toBe(beforeRestore.revision);
    const restoredFirst = await ok("GET", { view: "discovery", name: spelling, playerId, limit: 2 });
    const restoredItems = [...restoredFirst.items];
    let next = restoredFirst.nextOffset;
    while (next != null) {
      const page = await ok("GET", { view: "discovery", name: spelling, playerId, offset: next, limit: 2, revision: restoredFirst.revision });
      expect(page.revision).toBe(revived.revision);
      expect(page.coverage).toEqual(revived.coverage);
      restoredItems.push(...page.items);
      next = page.nextOffset;
    }
    const found = restoredItems.filter(item => item.start != null).map(item => ({ originalId: item.originalId, span: [item.start, item.end], captures: item.captures }));
    const gold = oracle.discovered.map(item => ({ originalId: item.originalStatusId, span: item.span, captures: item.captureKeys }));
    expect(found).toHaveLength(gold.length);
    expect(found).toEqual(expect.arrayContaining(gold));
    const incidental = corpus.find(entry => entry.capture.captureKey === "a4:restored-incidental")!.capture;
    const association = await pool.query(`insert into news_feed_items(original_tweet_id,headline,category,card_status)
      values($1,'Only a related player link','RETURN','draft') returning id`, [incidental.originalStatusId]);
    const associationId = association.rows[0].id;
    await pool.query("insert into news_feed_item_players(news_item_id,player_id,player_name) values($1,$2,'Jordan Sample')", [associationId, playerId]);
    expect((await api("GET", { view: "discovery", name: spelling, playerId, offset: restoredFirst.nextOffset,
      limit: 2, revision: restoredFirst.revision })).status).toBe(409);
    const associated = await ok("GET", { view: "discovery", name: spelling, playerId });
    expect(associated.revision).not.toBe(revived.revision);
    expect(associated.coverage).toEqual(revived.coverage);
    expect(associated.items).toEqual(expect.arrayContaining([expect.objectContaining({ originalId: incidental.originalStatusId, eligible: false })]));
    await pool.query("delete from news_feed_item_players where news_item_id=$1", [associationId]);
    await pool.query("delete from news_feed_items where id=$1", [associationId]);
    const expected = oracle.discovered.find(entry => entry.originalStatusId === late.originalStatusId)!;
    const exact = revived.items.filter((item: { originalId: string }) => item.originalId === late.originalStatusId);
    expect(exact).toMatchObject([{ originalId: expected.originalStatusId, captures: expected.captureKeys, start: expected.span[0], end: expected.span[1], eligible: true }]);
    expect(await confirm(onlyPending)).toMatchObject({ decisionId: completed.decisionId, reused: true });
    expect((await runAliasDecisionJob(db)).claimed).toBe(false);
    expect((await news()).get(targetCard.cardId)).toEqual(before);
    expect((await news()).get(sentinel.cardId)).toEqual(sentinelBefore);

    expect(await reviewWrites()).toMatchObject({ decisions: 1, corrections: 2, aliases: 0 });
    const archiveBeforeNewMention = await preview({ scope: "history", mode: "apply", references: [exact[0].reference] });
    expect(archiveBeforeNewMention.counts.eligible).toBe(1);
    const decisionCount = (await pool.query("select count(*) from player_alias_review_decisions")).rows[0].count;
    const insertedMention = await pool.query(`insert into lineup_unresolved_player_names
      (dedupe_key,source,raw_name,normalized_name,context_text,metadata)
      values('a4:new-queue-receipt', $1, 'J. Sample', $2, $3, $4) returning id`,
    [late.sourceKey, spelling, late.originalBody, JSON.stringify({ captureKey: late.captureKey, occurrenceOnly: true,
      evidence: { start: expected.span[0], end: expected.span[1], text: "J. Sample" } })]);
    const newMentionId = insertedMention.rows[0].id;
    const raced = await api("POST", { action: "confirm", previewId: archiveBeforeNewMention.id, idempotencyKey: archiveBeforeNewMention.idempotencyKey });
    expect(raced.status).toBe(409);
    expect((await pool.query("select count(*) from player_alias_review_decisions")).rows[0].count).toBe(decisionCount);
    expect((await preview({ scope: "history", mode: "apply", references: [exact[0].reference] })).counts.unchanged).toBe(1);
    await pool.query("delete from lineup_unresolved_player_names where id=$1", [newMentionId]);

    const archive = await preview({ scope: "history", mode: "apply", references: [exact[0].reference] });
    expect(archive.targets).toMatchObject([{ classification: "eligible", queueId: null, original: {
      originalId: expected.originalStatusId, hash: late.originalBodySha256, start: expected.span[0], end: expected.span[1], units: "utf16",
    } }]);
    expect(archive.targets[0].readers.map(({ surface, outcome }: { surface: string; outcome: string }) => [surface, outcome]))
      .toEqual([["news", "change"], ["lines", "not_applicable"]]);
    const frozenSources = await sourceState();
    // With the history scope off, the stored archive preview cannot be confirmed through the pending route.
    const readOnlyWrites = await reviewWrites();
    vi.stubEnv("PLAYER_ALIAS_HISTORY_REVIEW_ENABLED", "false");
    expect((await api("POST", { action: "confirm", previewId: archive.id, idempotencyKey: archive.idempotencyKey })).status).toBe(409);
    const pendingConfirm = await db.rpc("alias_review_confirm_pending", { p_id: archive.id, p_actor: { kind: "admin", id: "archive-admin" }, p_key: archive.idempotencyKey });
    expect((pendingConfirm.error as { code?: string } | null)?.code).toBe("40001");
    vi.stubEnv("PLAYER_ALIAS_HISTORY_REVIEW_ENABLED", "true");
    const historyOnPending = await db.rpc("alias_review_confirm_history", { p_id: onlyPending.id, p_actor: { kind: "admin", id: "archive-admin" }, p_key: onlyPending.idempotencyKey });
    expect((historyOnPending.error as { code?: string } | null)?.code).toBe("40001");
    expect(await reviewWrites()).toEqual(readOnlyWrites);
    const archiveDecision = await confirm(archive);
    expect(await reviewWrites()).toMatchObject({ decisions: readOnlyWrites.decisions + 1, targets: readOnlyWrites.targets + 1,
      corrections: readOnlyWrites.corrections, editions: readOnlyWrites.editions });
    // The pending worker, the pending retry and an exact pending dispatch never lease or touch archive work.
    expect(await runAliasDecisionJob(db)).toMatchObject({ claimed: false });
    expect(await jobState(archiveDecision.decisionId)).toEqual({ status: "pending", attempts: 0, owner: null });
    const archiveTarget = (await pool.query("select id from player_alias_review_targets where decision_id=$1", [archiveDecision.decisionId])).rows[0].id;
    const pendingRetry = await db.rpc("alias_review_retry_pending", { p_target: archiveTarget, p_actor: { kind: "admin", id: "archive-admin" }, p_reason: "Pending retry" });
    expect((pendingRetry.error as { code?: string } | null)?.code).toBe("40001");
    expect((await replay({ action: "dispatch_history_decision", decisionId: completed.decisionId })).status).toBe(409);
    expect((await replay({ action: "dispatch_history_decision", decisionId: archiveDecision.decisionId }, "archive-fixture-worker")).status).toBe(403);
    expect(await jobState(archiveDecision.decisionId)).toEqual({ status: "pending", attempts: 0, owner: null });
    // An armed pending-pilot permit leaves the separately approved archive decision serviceable.
    await pool.query(`insert into player_alias_pending_pilot(approval_id,decision_id,reviewer_id,player_id,expires_at,targets)
      values(gen_random_uuid(),gen_random_uuid(),'archive-admin',$1,clock_timestamp()+interval '5 minutes','[{}]')`, [playerId]);
    const archiveRun = (await replay({ action: "dispatch_history_decision", decisionId: archiveDecision.decisionId })).body;
    await pool.query("delete from player_alias_pending_pilot");
    expect(archiveRun).toMatchObject({ disposition: "claimed", decisionId: archiveDecision.decisionId, verifiedClears: 0, outcomes: [{ state: "history_verified" }] });
    expect(await runHistoryDecisionJob(db, archiveDecision.decisionId)).toMatchObject({ disposition: "idle", claimed: false });
    const after = (await news()).get(targetCard.cardId)!;
    expect(cardIdentity(before)).toEqual([{ playerId: null, name: "J. Sample", role: "subject" }]);
    expect(cardIdentity(after)).toEqual([{ playerId, name: "Jordan Sample", role: "subject" }]);
    expect(after).toMatchObject({ blurb: late.originalBody, published_at: before.published_at, source_posted_at: before.source_posted_at,
      source_url: targetCard.url, source_attribution: before.source_attribution, card_status: "published" });
    const archiveCorrection = (await pool.query("select correction_id from player_alias_review_targets where decision_id=$1", [archiveDecision.decisionId])).rows[0].correction_id;
    expect(after.alias_correction_ids).toEqual([archiveCorrection]);
    expect(after.alias_reviewed_subjects).toMatchObject([{ correctionId: archiveCorrection, playerId,
      span: { start: expected.span[0], end: expected.span[1], text: "J. Sample" } }]);
    expect((await ok("GET", { view: "decision", decisionId: archiveDecision.decisionId })).events)
      .toEqual(expect.arrayContaining([expect.objectContaining({ kind: "history_verified", queue_id: null })]));
    expect(await queueState()).toEqual(queueAfterPending);
    expect(await sourceState()).toEqual(frozenSources);
    expect((await news()).get(sentinel.cardId)).toEqual(sentinelBefore);

    const undo = await preview({ scope: "history", mode: "undo", decisionId: archiveDecision.decisionId, reason: "Undo this one archived fixture effect." });
    expect(undo.counts.eligible, JSON.stringify(undo.targets)).toBe(1);
    const undone = await confirm(undo);
    expect(await runAliasDecisionJob(db)).toMatchObject({ claimed: false });
    const undoRun = await runHistoryDecisionJob(db, undone.decisionId);
    expect(undoRun, JSON.stringify(undoRun)).toMatchObject({ decisionId: undone.decisionId, verifiedClears: 0, outcomes: [{ state: "history_reverted" }] });
    expect(await confirm(undo)).toMatchObject({ decisionId: undone.decisionId, reused: true });
    expect((await runAliasDecisionJob(db)).claimed).toBe(false);
    expect((await runHistoryDecisionJob(db, undone.decisionId)).claimed).toBe(false);
    const reverted = (await news()).get(targetCard.cardId)!;
    expect(cardIdentity(reverted)).toEqual(cardIdentity(before));
    expect(reverted.alias_correction_ids).not.toContain(archiveCorrection);
    expect(await queueState()).toEqual(queueAfterPending);
    expect(await sourceState()).toEqual(frozenSources);
    expect((await news()).get(sentinel.cardId)).toEqual(sentinelBefore);
    const effects = await pool.query(`select c.original->>'originalId' original,edition.surface,edition.reader_key,edition.supersedes_correction_id
      from player_alias_review_reader_editions edition join player_alias_review_corrections c on c.id=edition.correction_id
      join player_alias_review_targets target on target.id=c.target_id where target.queue_id is null order by edition.created_at,edition.correction_id`);
    expect(effects.rows).toEqual([
      { original: late.originalStatusId, surface: "news", reader_key: targetCard.cardId, supersedes_correction_id: null },
      { original: late.originalStatusId, surface: "news", reader_key: targetCard.cardId, supersedes_correction_id: archiveCorrection },
    ]);
    expect((await pool.query("select id from lineup_player_name_aliases")).rowCount).toBe(0);

    const freshArchive = await preview({ scope: "history", mode: "apply", references: [exact[0].reference] });
    const reapplied = await confirm(freshArchive);
    expect(await runHistoryDecisionJob(db, reapplied.decisionId)).toMatchObject({ decisionId: reapplied.decisionId, outcomes: [{ state: "history_verified" }] });
    const staleUndo = await preview({ scope: "history", mode: "undo", decisionId: reapplied.decisionId, reason: "Check the archived editor race." });
    expect(staleUndo.counts.eligible).toBe(1);
    await pool.query("update news_feed_items set headline=$2,updated_at=clock_timestamp() where id=$1",
      [targetCard.cardId, "A later editor owns this headline"]);
    const countWrites = async () => (await pool.query(`select
      (select count(*) from player_alias_review_decisions) decisions,
      (select count(*) from player_alias_review_targets) targets,
      (select count(*) from player_alias_review_reader_editions) editions,
      (select count(*) from tweet_pipeline_jobs) jobs`)).rows[0];
    const protectedWrites = await countWrites();
    const rejectedUndo = await api("POST", { action: "confirm", previewId: staleUndo.id, idempotencyKey: staleUndo.idempotencyKey });
    expect(rejectedUndo.status, JSON.stringify(rejectedUndo.body)).toBe(409);
    expect(await countWrites()).toEqual(protectedWrites);
    expect((await news()).get(targetCard.cardId)).toMatchObject({ headline: "A later editor owns this headline" });
    expect(await queueState()).toEqual(queueAfterPending);
    expect((await news()).get(sentinel.cardId)).toEqual(sentinelBefore);

    const olderPending = pending.captures[1]!;
    const olderPendingId = pending.rows[1]!.id;
    const revisedBody = olderPending.originalBody + " The credited source added a note.";
    await pool.query("update line_source_snapshots set quoted_raw_text=$2,quoted_enriched_text=$2,updated_at=clock_timestamp() where capture_key=$1",
      [olderPending.captureKey, revisedBody]);
    await fill("2026-11-16", "2026-11-30");
    const current = await ok("GET", { view: "discovery", name: spelling, playerId });
    const overlapping = current.items.find((item: { originalId: string }) => item.originalId === olderPending.originalStatusId);
    expect(overlapping).toMatchObject({ pending: true, eligible: false });
    expect((await ok("GET", { view: "mention", unresolvedId: olderPendingId })).item)
      .toMatchObject({ open: true, status: "resolved", disposition: "source_reopened" });
    const reopenedPreview = await preview({ scope: "history", mode: "apply", references: [overlapping.reference] });
    expect(reopenedPreview.targets).toMatchObject([{ classification: "unchanged", reason: expect.stringContaining("pending review") }]);
    const unsupportedArchive = await api("POST", { action: "confirm", previewId: reopenedPreview.id, idempotencyKey: reopenedPreview.idempotencyKey });
    expect(unsupportedArchive.status).toBe(400);
  }, 30_000);
});
