// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import handler from "pages/api/v1/db/player-name-aliases";
import { getServerSideProps as publishedNewsPage } from "pages/news";
import type { NewsFeedItem } from "lib/newsFeed";
import { timestampMicros } from "lib/projections/evidenceTime";
import { runAliasDecisionJob } from "lib/sources/aliasReview/worker";
import { aliasFixtureAdapter, connectAliasFixture } from "../../../../fixtures/playerAliasGrouped/postgres";
import { a4PendingOutage } from "../../../../fixtures/playerAliasGrouped/qualificationOracle";
import { seedAliasNewsReader } from "../../../../fixtures/playerAliasGrouped/seedAliasNewsReader";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const holder = vi.hoisted(() => ({ db: null as any }));
vi.mock("lib/supabase/server", () => ({ get default() { return holder.db; } }));
vi.mock("lib/supabase", () => ({
  createClientWithToken: (token: string) => ({
    auth: { getUser: async () => ({ data: { user: token === "pending-admin" ? { id: token } : null }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: "admin" } }) }) }) }),
  }),
}));

type RetainedCapture = typeof a4PendingOutage.captures[number] | typeof a4PendingOutage.archiveOnlySentinel.capture;
const spelling = "j. sample";
const playerId = a4PendingOutage.candidates[0].playerId;

describe.skipIf(!process.env.FHFH_ALIAS_PG_FIXTURE)("pending alias review with the archive schema absent", () => {
  let pool: Pool;
  let db: ReturnType<typeof aliasFixtureAdapter>;
  beforeAll(() => {
    pool = connectAliasFixture();
    db = aliasFixtureAdapter(pool);
    holder.db = db;
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("CRON_SECRET", "pending-fixture-worker");
    vi.stubGlobal("fetch", async () => { throw Error("External calls are disabled in this fixture."); });
  });
  afterAll(async () => {
    await pool?.end();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function api(method: "GET" | "POST", values: Record<string, unknown>, actor: string | null = "pending-admin") {
    let status = 200;
    let body: any;
    await handler({ method, headers: actor ? { authorization: "Bearer " + actor } : {},
      query: method === "GET" ? values : {}, body: method === "POST" ? values : {} } as any, {
      setHeader: () => {}, status(code: number) { status = code; return this; },
      json(value: any) { body = value; return this; }, end() {},
    } as any);
    return { status, body };
  }

  async function ok(method: "GET" | "POST", values: Record<string, unknown>) {
    const response = await api(method, values);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body;
  }

  function confirm(value: { id: string; idempotencyKey: string }) {
    return ok("POST", { action: "confirm", previewId: value.id, idempotencyKey: value.idempotencyKey });
  }

  async function capture(source: RetainedCapture) {
    const quote = source.originalRole === "quoted";
    const wrapper = "https://x.com/" + source.carrierAuthor + "/status/" + source.carrierStatusId;
    const original = "https://x.com/" + source.originalAuthor + "/status/" + source.originalStatusId;
    const selected = source.originalBody;
    const primary = quote ? source.carrierBody : selected;
    await pool.query(`insert into public.line_source_snapshots
      (capture_key,source,source_handle,tweet_id,tweet_url,source_url,quoted_tweet_id,quoted_tweet_url,quoted_author_handle,
       primary_text_source,raw_text,enriched_text,quoted_raw_text,quoted_enriched_text,tweet_posted_at,observed_at,updated_at,
       metadata,raw_payload,snapshot_date,nhl_filter_status)
      values($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$10,$11,$11,$12,$13,$14,$15,'{}',$16,'rejected_ambiguous')`,
    [source.captureKey, source.sourceKey, source.carrierAuthor.toLowerCase(), source.carrierStatusId, wrapper,
      quote ? source.originalStatusId : null, quote ? original : null, quote ? source.originalAuthor.toLowerCase() : null,
      source.primaryTextSource, primary, quote ? selected : null, source.carrierPublishedAt, source.receivedAt,
      "2026-12-04T18:00:00.000001Z", quote ? { quotedPostedAt: source.publishedAt } : {}, source.publishedAt!.slice(0, 10)]);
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

  async function reviewWrites() {
    const { rows } = await pool.query(`select
      (select count(*) from player_alias_review_previews)::int previews,
      (select count(*) from player_alias_review_decisions)::int decisions,
      (select count(*) from tweet_pipeline_jobs)::int jobs,
      (select count(*) from lineup_player_name_aliases)::int aliases,
      (select count(*) from player_alias_review_targets)::int targets,
      (select count(*) from player_alias_review_targets where queue_id is null)::int archive_targets,
      (select count(*) from player_alias_review_corrections)::int corrections,
      (select count(*) from player_alias_review_reader_editions)::int editions,
      (select count(*) from player_alias_review_events)::int events`);
    return rows[0];
  }

  it("A4 clears exactly two frozen pending originals and leaves the held UUID and out-of-queue sentinel intact with archive objects absent", async () => {
    const fixture = a4PendingOutage;
    const { oracle } = fixture;
    const { rows: [catalog] } = await pool.query(`select to_regclass('public.player_alias_archive_partitions') partitions,
      to_regclass('public.player_alias_archive_captures') captures,
      exists(select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname like 'alias_review_archive_%') functions`);
    expect(catalog).toEqual({ partitions: null, captures: null, functions: false });

    await pool.query("insert into teams(id,abbreviation,name) values(6,'BOS','Boston Bruins'); insert into seasons values (20262027);");
    await pool.query('insert into players(id,"fullName","lastName",position,team_id) values($1,$2,$3,$4,6)', [playerId, "Jordan Sample", "Sample", "C"]);
    await pool.query('insert into rosters("playerId","teamId","seasonId",created_at,is_current) values($1,6,20262027,$2,true)',
      [playerId, fixture.roster[0].created_at]);
    const cards = new Map<string, string>();
    for (const [index, source] of fixture.captures.entries()) {
      const row = fixture.rows[index]!;
      await capture(source);
      await pool.query(`insert into lineup_unresolved_player_names
        (id,dedupe_key,raw_name,normalized_name,source,tweet_id,team_id,context_text,created_at,updated_at,metadata)
        values($1::uuid,$1::uuid::text,$2,$3,$4,$5,$6,$7,$8,$8,$9)`,
      [row.id, row.rawName, row.normalizedName, source.sourceKey, source.carrierStatusId, row.teamId, source.originalBody, row.revision,
        { captureKey: source.captureKey, sourcePublishedAt: source.publishedAt, primaryTweetId: source.originalStatusId, occurrenceOnly: true,
          evidence: { start: row.span.start, end: row.span.end, text: row.span.literal } }]);
      if (oracle.approved.some(target => target.id === row.id)) {
        cards.set(row.id, (await nativeCard(source, row.newsKey)).cardId);
      }
    }
    const sentinelSource = fixture.archiveOnlySentinel.capture;
    await capture(sentinelSource);
    const sentinel = await nativeCard(sentinelSource, "A4 unapproved covered sentinel");
    const startingQueue = await queueState();
    const startingCaptures = await sourceState();
    const startingCards = await news();
    expect(cardIdentity(startingCards.get(sentinel.cardId))).toEqual([
      { playerId: null, name: "J. Sample", role: "subject" },
    ]);
    const startingWrites = await reviewWrites();
    const blockedArchive = {
      status: 409,
      body: { success: false, message: "Archive discovery and corrections are unavailable in this pending-queue release." },
    };
    vi.stubEnv("PLAYER_ALIAS_ARCHIVE_FILL_ENABLED", "true");
    const discovery = { view: "discovery", name: spelling, playerId };
    expect(await api("GET", discovery)).toMatchObject(blockedArchive);
    expect(await api("POST", { action: "fill_history", family: "general", firstDate: "2026-11-16", lastDate: "2026-11-30" }))
      .toMatchObject(blockedArchive);
    expect(await api("POST", { action: "preview", scope: "history", mode: "apply", spelling, playerId,
      references: [fixture.archiveOnlySentinel.target.revision] })).toMatchObject(blockedArchive);
    expect(await reviewWrites()).toEqual(startingWrites);
    expect(await queueState()).toEqual(startingQueue);
    expect(await sourceState()).toEqual(startingCaptures);

    const approvedIds = oracle.approved.map(target => target.id).sort();
    const response = await ok("POST", { action: "preview", scope: "pending", mode: "apply", spelling, playerId });
    expect(response.pendingPreview).toBeUndefined();
    expect(response.preview.counts).toEqual({ eligible: 2, held: 1, unavailable: 0, unchanged: 0 });
    const eligible = response.preview.targets.filter((target: { classification: string }) => target.classification === "eligible");
    expect(eligible.map(({ queueId }: { queueId: string }) => queueId).sort()).toEqual(approvedIds);
    for (const target of oracle.approved) {
      const frozen = eligible.find(({ queueId }: { queueId: string }) => queueId === target.id);
      expect(timestampMicros(frozen.revision)).toBe(timestampMicros(target.revision));
    }

    const decision = await confirm(response.preview);
    const result = await runAliasDecisionJob(db);
    expect(result.verifiedClears, JSON.stringify(result)).toBe(2);
    const { rows: targets } = await pool.query(`select queue_id, state, correction_id, frozen->'original' as original
      from player_alias_review_targets where decision_id=$1 order by queue_id`, [decision.decisionId]);
    expect(targets.map(target => target.queue_id)).toEqual(approvedIds);
    expect(targets.every(target => target.state === "verified" && target.correction_id)).toBe(true);
    expect(new Set(targets.map(target => target.correction_id)).size).toBe(2);
    expect(targets.map(target => target.original.originalId)).toEqual(fixture.captures.slice(0, 2).map(capture => capture.originalStatusId));
    expect(await reviewWrites()).toMatchObject({
      decisions: oracle.pendingOnly.decisions, jobs: oracle.pendingOnly.decisions, aliases: oracle.pendingOnly.aliasWrites,
      targets: oracle.pendingOnly.targetIds.length, archive_targets: oracle.pendingOnly.archiveTargetIds.length,
      corrections: oracle.pendingOnly.targetIds.length, editions: oracle.pendingOnly.readerEffects.length,
    });

    const open = await ok("GET", { view: "mentions", name: spelling });
    expect(open.items.map((item: { id: string }) => item.id)).toEqual(oracle.retainedOpenIds);
    const heldRows = (rows: { id: string }[]) => rows.filter(row => oracle.retainedOpenIds.includes(row.id));
    expect(heldRows(await queueState())).toEqual(heldRows(startingQueue));
    expect(await sourceState()).toEqual(startingCaptures);
    const after = await news();
    expect(after.get(sentinel.cardId)).toEqual(startingCards.get(sentinel.cardId));
    for (const target of targets) {
      const card = after.get(cards.get(target.queue_id)!);
      expect(cardIdentity(card)).toContainEqual({ playerId, name: "Jordan Sample", role: "subject" });
      expect(card?.alias_correction_ids).toEqual([target.correction_id]);
    }
    const afterWrites = await reviewWrites();
    expect(await confirm(response.preview)).toMatchObject({ decisionId: decision.decisionId });
    expect(await api("GET", discovery)).toMatchObject(blockedArchive);
    expect(await reviewWrites()).toEqual(afterWrites);
    expect((await news()).get(sentinel.cardId)).toEqual(startingCards.get(sentinel.cardId));
  });
});
