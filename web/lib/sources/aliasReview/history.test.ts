// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { a4ArchiveRestoration } from "../../../__tests__/fixtures/playerAliasGrouped/qualificationOracle";
import { discoverAliasHistory, prepareArchiveTargets } from "./history";

const fixture = process.env.FHFH_ALIAS_PG_FIXTURE;
const socket = fixture ?? process.env.FHFH_ALIAS_ARCHIVE_PG_SOCKET;
const psql = process.env.FHFH_ALIAS_ARCHIVE_PSQL ?? "psql";
const port = fixture ? "5432" : process.env.FHFH_ALIAS_ARCHIVE_PG_PORT ?? "55449";
const playerId = 8499001;
const spelling = "J. Sample";
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const json = (value: unknown) => quote(JSON.stringify(value)) + "::jsonb";
function sql(statement: string) {
  if (!socket || !(socket.startsWith(join(tmpdir(), "fhfh-alias-fixture-")) || socket.startsWith("/tmp/fhfh-alias-archive.")) || !existsSync(join(socket, ".s.PGSQL." + port))) throw new Error("Expected the disposable archive test socket.");
  return execFileSync(psql, ["-X", "-h", socket, "-p", port, "-d", "postgres", "-Atq", "-v", "ON_ERROR_STOP=1"],
    { input: statement, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
}
const db = { rpc: async (name: string, args: Record<string, unknown>) => {
  const values = Object.entries(args).map(([key, value]) => key + "=>" + (value == null ? "null"
    : typeof value === "string" ? quote(value) : typeof value === "object" ? json(value) : String(value)));
  try { return { data: JSON.parse(sql("set role service_role; select public." + name + "(" + values.join(",") + ");")), error: null }; }
  catch (error) { return { data: null, error: { message: String(error) } }; }
} };
function fill(family: "general" | "ccc", first: string, last: string, limit: number) {
  return JSON.parse(sql("set role service_role; select public.alias_review_archive_fill("
    + [quote(family), quote(first), quote(last), limit].join(",") + ");"));
}

it.skipIf(!socket)("reconciles the real archive index and guarded history lookup with the independent A4 outage/restoration oracle", async () => {
  const { corpus, oracle } = a4ArchiveRestoration;
  const inputs = corpus.map(({ capture }) => {
    const original = "https://x.com/fixtureorig/status/" + capture.originalStatusId;
    const carrier = "https://x.com/fixturevia/status/" + capture.carrierStatusId;
    const isQuote = capture.primaryTextSource === "quoted_oembed";
    const raw = capture.captureKey === "a4:restored-repeated" ? null : capture.originalBody;
    return {
      capture_key: capture.captureKey, source: "qualification-fixture", source_group: "archive-fixture", source_key: "archive-fixture",
      source_account: isQuote ? "fixturevia" : "fixtureorig", source_handle: isQuote ? "fixturevia" : "fixtureorig",
      source_url: isQuote ? carrier : original, tweet_url: isQuote ? carrier : original,
      tweet_id: capture.carrierStatusId, quoted_tweet_id: isQuote ? capture.originalStatusId : null,
      quoted_tweet_url: isQuote ? original : null, quoted_author_handle: isQuote ? "fixtureorig" : null,
      primary_text_source: capture.primaryTextSource, snapshot_date: capture.publishedAt!.slice(0, 10),
      tweet_posted_at: capture.publishedAt, observed_at: capture.receivedAt, updated_at: "2026-12-04T18:55:00Z",
      raw_text: isQuote ? capture.carrierBody : raw, enriched_text: isQuote ? capture.carrierBody : raw,
      quoted_raw_text: isQuote ? raw : null, quoted_enriched_text: isQuote ? raw : null,
      nhl_filter_status: "rejected_ambiguous", status: "rejected", metadata: {}, raw_payload: {},
      matched_player_ids: null,
    };
  });
  const late = inputs.filter(capture => capture.capture_key.startsWith("a4:restored-late"));
  const original = inputs.filter(capture => !capture.capture_key.startsWith("a4:restored-late"));
  sql("truncate public.player_alias_archive_partitions,public.line_source_snapshots,public.lineup_unresolved_player_names cascade;"
    + "insert into public.players values(8499001,'Jordan Sample','Sample','C',6) on conflict do nothing;"
    + "insert into public.teams values(6,'BOS','Boston Bruins') on conflict do nothing;"
    + "delete from public.rosters where \"playerId\"=8499001;"
    + "insert into public.rosters(\"playerId\",\"teamId\",\"seasonId\",created_at,is_current) values(8499001,6,20262027,'2026-10-01T00:00:00Z',true);"
    + "insert into public.line_source_snapshots select * from jsonb_populate_recordset(null::public.line_source_snapshots," + json(original) + ");"
    + "insert into public.lineup_unresolved_player_names(id,dedupe_key,source,tweet_id,raw_name,normalized_name,context_text,metadata)"
    + " select " + quote(corpus[1]!.pendingId!) + ",'archive-pending',source,tweet_id,'J. Sample','j. sample',coalesce(quoted_raw_text,raw_text),"
    + "jsonb_build_object('captureKey',capture_key,'evidence',jsonb_build_object('start',0,'end',9,'text','J. Sample'))"
    + " from public.line_source_snapshots where capture_key='a4:pending-older';");
  sql("delete from public.tweet_projection_reports where report_key='a4:player-report';"
    + "insert into public.tweet_projection_reports(report_key,team_id,report_date,received_at,interpretation_version,payload) values("
    + "'a4:player-report',6,'2026-11-13','2026-12-04T17:10:00Z','fixture',"
    + json({ provenance: { originalTweetId: corpus[3]!.capture.originalStatusId }, interpretation: { units: [{ players: [{ playerId }] }] } }) + ");"
    + "delete from public.news_feed_item_players where news_item_id='021d9f14-b19b-408a-bb0a-acd0cd203e11';"
    + "insert into public.news_feed_items(id,original_tweet_id) values('021d9f14-b19b-408a-bb0a-acd0cd203e11',"
    + quote(corpus[4]!.capture.originalStatusId) + ") on conflict do nothing;"
    + "insert into public.news_feed_item_players(news_item_id,player_id,player_name) values('021d9f14-b19b-408a-bb0a-acd0cd203e11',8499001,'Jordan Sample');");
  expect(fill("general", "2026-11-16", "2026-11-30", 1)).toMatchObject({ batchChecked: 1, partition: { state: "building" } });
  expect(fill("general", "2026-11-16", "2026-11-30", 2)).toMatchObject({ batchChecked: 1, partition: { state: "covered", checked: 2 } });
  expect(fill("general", "2026-11-01", "2026-11-15", 50)).toMatchObject({ partition: { state: "incomplete", checked: 5 } });
  fill("ccc", "2026-11-01", "2026-11-30", 50);
  const first = await discoverAliasHistory(db, { spelling, playerId, offset: 0, limit: 100 });
  expect(first.coverage.complete).toBe(false);
  expect(first.coverage.partitions).toEqual(expect.arrayContaining([
    expect.objectContaining({ partition: "general:2026-11-01/2026-11-15", checked: null, matched: null, reason: expect.any(String) }),
  ]));
  expect(first.items.flatMap(item => item.captures).sort()).toEqual(["a4:archive-covered", "a4:pending-older"]);
  expect(first.items.find(item => item.pending)?.eligible).toBe(false);
  const incomplete = await discoverAliasHistory(db, { spelling, playerId, offset: 0, limit: 1 });
  expect(incomplete.revision).toMatch(/^[0-9a-f]{64}$/);
  const incompleteOffset = incomplete.nextOffset!;
  expect(incompleteOffset).toBeGreaterThan(0);
  await expect(discoverAliasHistory(db, { spelling, playerId, offset: incompleteOffset, limit: 1 })).rejects.toMatchObject({ status: 409 });
  expect((await discoverAliasHistory(db, { spelling, playerId, offset: incompleteOffset, limit: 1, revision: incomplete.revision })).revision)
    .toBe(incomplete.revision);
  expect(sql("select count(*) from public.player_alias_review_decisions;")).toBe("0");

  sql("update public.line_source_snapshots set raw_text=" + quote(corpus[2]!.capture.originalBody)
    + ", enriched_text=" + quote(corpus[2]!.capture.originalBody) + ",updated_at=clock_timestamp() where capture_key='a4:restored-repeated';");
  sql("insert into public.line_source_snapshots select * from jsonb_populate_recordset(null::public.line_source_snapshots," + json(late) + ");");
  expect(fill("general", "2026-11-01", "2026-11-15", 1)).toMatchObject({ batchChecked: 1, incrementalPending: 2 });
  expect(fill("general", "2026-11-01", "2026-11-15", 1)).toMatchObject({ batchChecked: 1, incrementalPending: 1 });
  expect(fill("general", "2026-11-01", "2026-11-15", 1)).toMatchObject({ batchChecked: 1, partition: { state: "covered", checked: 7 } });
  await expect(discoverAliasHistory(db, { spelling, playerId, offset: incompleteOffset, limit: 1, revision: incomplete.revision }))
    .rejects.toMatchObject({ status: 409 });
  const items = [];
  let offset: number | null = 0;
  let revision: string | undefined;
  while (offset !== null) {
    const page = await discoverAliasHistory(db, { spelling, playerId, offset, limit: 2, revision });
    if (revision) expect(page.revision).toBe(revision);
    revision = page.revision;
    expect(page.coverage.complete).toBe(true);
    items.push(...page.items);
    if (page.nextOffset !== null) expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  }
  const observed = items.filter(item => item.start !== null).map(item => ({
    captureKeys: item.captures, originalStatusId: item.originalId, span: [item.start, item.end],
  }));
  expect(observed).toEqual(expect.arrayContaining(oracle.discovered.map(({ captureKeys, originalStatusId, span }) => ({ captureKeys, originalStatusId, span }))));
  expect(observed).toHaveLength(oracle.discovered.length);
  expect(items.filter(item => !item.literal).map(item => item.captures)).toEqual([["a4:restored-unrelated"]]);
  const beforeLinkChange = await discoverAliasHistory(db, { spelling, playerId, offset: 0, limit: 1 });
  sql("delete from public.news_feed_item_players where news_item_id='021d9f14-b19b-408a-bb0a-acd0cd203e11';");
  await expect(discoverAliasHistory(db, { spelling, playerId, offset: beforeLinkChange.nextOffset!, limit: 1, revision: beforeLinkChange.revision }))
    .rejects.toMatchObject({ status: 409 });
  const afterLinkChange = await discoverAliasHistory(db, { spelling, playerId, offset: 0, limit: 1 });
  expect(afterLinkChange.coverage).toEqual(beforeLinkChange.coverage);
  expect(afterLinkChange.revision).not.toBe(beforeLinkChange.revision);
  expect(sql("select count(*) from public.player_alias_review_targets;")).toBe("0");
  expect(sql("select count(*) from public.player_alias_archive_captures;")).toBe(String(oracle.checkedCaptureKeys.length));
  const covered = items.find(item => item.captures.includes("a4:archive-covered"))!;
  const pending = items.find(item => item.pending)!;
  expect((await prepareArchiveTargets(db, [pending.reference], playerId, spelling))[0]).toMatchObject({ classification: "unchanged", queueId: null });
  const prepared = await prepareArchiveTargets(db, [covered.reference], playerId, spelling);
  expect(prepared).toHaveLength(1);
  expect(prepared[0]).toMatchObject({ queueId: null, original: { originalId: covered.originalId, literal: spelling } });
  expect(prepared[0]?.guards.map(guard => guard.table)).toContain("line_source_snapshots");

  sql("update public.line_source_snapshots set updated_at=clock_timestamp() where capture_key='a4:archive-covered';");
  await expect(prepareArchiveTargets(db, [covered.reference], playerId, spelling)).rejects.toMatchObject({ status: 409 });
  expect(sql("select count(*) from public.player_alias_review_decisions;")).toBe("0");
  const plan = sql("set enable_seqscan=off; explain (costs off) select capture_id from public.player_alias_archive_tokens where token='sample';");
  expect(plan).toContain("player_alias_archive_token_lookup");
  const projectionPlan = sql("set enable_seqscan=off; explain (costs off) select report_key from public.tweet_projection_reports"
    + " where jsonb_path_query_array(payload,'$.interpretation.**.playerId') @> '[8499001]';");
  expect(projectionPlan).toContain("alias_review_projection_players");
  expect(() => sql("set role anon;select public.alias_review_archive_discover('J. Sample',8499001);")).toThrow(/permission denied/);
}, 20_000);
