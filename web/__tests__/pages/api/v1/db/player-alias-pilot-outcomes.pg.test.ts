// @vitest-environment node
// Pending pilot outcomes on the R′ release baseline: published change, publication withheld and no applicable reader.
// Run by tasks/artifacts/player-alias-grouped-review/run-pilot-outcomes.py in a private PostgreSQL cluster loaded with
// the release-baseline DDL and the six installed alias migrations ("installed"), plus 20261207120000 ("outcomes").
// Fixture provenance per case is in the receipt. "release-line" rows follow the R′/RK′/ee4fa7b0 writers; "synthetic"
// rows follow the octoberBranch automatic News writer (a3610b6d5), which no release-line writer reproduces.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { fetchNewsFeedItems } from "lib/newsFeed";
import { readDecision, startReviewPreview } from "lib/sources/aliasReview/service";
import { fixtureAliasOriginal } from "lib/sources/fixtures/groupedAliasIdentityFixture";
import { normalizePlayerNameAlias } from "lib/sources/playerNameAliases";
import dispatch from "pages/api/v1/db/replay-player-aliases";
import { aliasFixtureAdapter } from "../../../../fixtures/playerAliasGrouped/postgres";

const local = vi.hoisted(() => ({ db: null as any }));
vi.mock("lib/supabase/server", () => ({ get default() { return local.db; } }));

const SOCKET = process.env.FHFH_PILOT_OUTCOMES_SOCKET;
const MODE = process.env.FHFH_PILOT_OUTCOMES_MODE as "installed" | "outcomes" | undefined;
const CASEY = 8479999, LUKE = 8482687, PASTRNAK = 8477956, SWAYMAN = 8480280;
const actor = { kind: "admin", id: "pilot-outcomes" } as const;
const PUBLIC_TABLES = ["news_feed_items", "news_feed_item_players", "tweet_projection_reports", "tweet_player_events", "line_source_captures",
  "line_claim_revisions", "line_claim_relations", "line_game_state_observations", "line_entry_revisions", "line_pp_decisions",
  "line_source_snapshots", "lines_ccc"] as const;
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

describe.skipIf(!SOCKET || !MODE)(`pending pilot outcomes on the release baseline · ${MODE}`, () => {
  let client: pg.Client, pool: pg.Pool, sequence = 900;
  const receipt: any = { mode: MODE, cases: {}, negatives: {} };
  const blockedFetch = vi.fn(async () => { throw Error("network disabled"); });
  const rowsOf = async (q: string, a: unknown[] = []) => (await client.query(q, a)).rows;
  const asOwner = async (q: string, a: unknown[] = []) => {
    await client.query("begin; set local role postgres");
    try { const r = await client.query(q, a); await client.query("commit"); return r.rows; } catch (e) { await client.query("rollback"); throw e; }
  };

  async function setup() {
    const socket = realpathSync(SOCKET!);
    if (!/^\/private\/tmp\/pilot-outcomes-[A-Za-z0-9_]+$/.test(socket)) throw Error("private socket required");
    client = new pg.Client({ host: socket, port: 5432, database: "postgres", user: "review_fixture" });
    pool = new pg.Pool({ host: socket, port: 5432, database: "postgres", user: "review_fixture", max: 6 });
    await client.connect();
    vi.stubGlobal("fetch", blockedFetch);
    local.db = aliasFixtureAdapter(pool);
    const [srv] = await rowsOf("select current_setting('listen_addresses') listen, current_setting('server_version') version");
    expect(srv.listen).toBe("");
    receipt.server = srv;
    receipt.claimPilotSha256 = (await rowsOf(`select encode(sha256(convert_to(prosrc,'UTF8')),'hex') h from pg_proc where proname='alias_review_claim_pilot'`))[0].h;
    await client.query(`insert into teams(id,abbreviation,name) values(6,'BOS','Boston Bruins'),(8,'MTL','Montréal Canadiens');
      insert into seasons(id,"startDate","endDate","regularSeasonEndDate","numberOfGames") values(20262027,'2026-07-01','2027-06-30','2027-04-20',82)`);
    for (const [id, first, last, pos, team] of [[CASEY, "Casey", "Mittelstadt", "C", 6], [LUKE, "Luke", "Mittelstadt", "D", 8],
      [PASTRNAK, "David", "Pastrnak", "R", 6], [SWAYMAN, "Jeremy", "Swayman", "G", 6]] as const) {
      await client.query(`insert into players(id,"firstName","lastName","fullName",position,"birthDate","heightInCentimeters","weightInKilograms",team_id)
        values($1,$2,$3,$2||' '||$3,$4,'1995-01-01',185,88,$5)`, [id, first, last, pos, team]);
      await client.query(`insert into rosters("playerId","teamId","seasonId",created_at,is_current,ended_at,"sweaterNumber") values($1,$2,20262027,'2026-09-19T00:57:28Z',true,null,0)`, [id, team]);
    }
    await client.query(`insert into fhfh_player_identities(id,nhl_player_id,canonical_name,last_name,canonical_position,current_nhl_team_id,current_organization_type,lifecycle_status,verification_status,verified_at)
      overriding system value values(10053,$1,'Casey Mittelstadt','Mittelstadt','C',6,'nhl','active_nhl','verified','2026-07-14T22:42:30Z'),
      (11301,$2,'Luke Mittelstadt','Mittelstadt','D',8,'nhl','active_nhl','verified','2026-09-21T22:17:26Z')`, [CASEY, LUKE]);
    await client.query(`update fhfh_player_identities set created_at=verified_at, updated_at=verified_at`);
    await client.query(`insert into fhfh_player_identity_aliases(fhfh_player_id,alias,normalized_alias,source,created_at,updated_at)
      values(10053,'Casey Mittelstadt','casey mittelstadt','registry','2026-07-14T22:42:30Z','2026-07-14T22:42:30Z')`);
    await client.query(`insert into tweet_player_memberships(player_id,team_id,season_id,membership_kind,source_url,verified_at,expires_at)
      values($1,8,20262027,'organization','https://www.nhl.com/canadiens/roster','2026-12-03T10:17:26Z','2027-12-10T10:17:26Z')`, [LUKE]);
    // A healthy published control card (release-line shape: no automatic_linked_v1 stamp, unrelated original).
    receipt.control = await publishedControl();
  }

  async function publishedControl() {
    const { capture: c } = fixtureAliasOriginal("Swayman will start in net tonight for Boston.", "Swayman", 899);
    const [card] = await rowsOf(`insert into news_feed_items(source_tweet_id,original_tweet_id,source_url,tweet_url,source_label,source_account,team_id,team_abbreviation,
      headline,blurb,category,subcategory,card_status,observed_at,published_at,metadata)
      values($1,$1,$2,$2,'fixture899','fixture899',6,'BOS','Swayman starts','Swayman will start in net tonight for Boston.','LINEUP','STARTING GOALIE','published',$3,$3,'{}') returning id`,
    [c.tweet_id, c.tweet_url, c.tweet_posted_at]);
    await client.query(`insert into news_feed_item_players(news_item_id,player_id,player_name,team_id,role) values($1,$2,'Jeremy Swayman',6,'subject')`, [card.id, SWAYMAN]);
    return card.id as string;
  }

  /**
   * Each case gets its own bare surname shared by two Boston players (a centre and a defenceman). With Boston established,
   * the release-line resolver cannot pick one by surname and queues it as ambiguous_name with both candidates
   * (tweetNameInference.ts:242-246 at R′, via lineSourceProcessing.ts:554-570). The printed "Boston forward" then lets
   * preview identity qualification connect the surname to the centre (claim.ts aliasCanonicalBasis "surname",
   * qualifyAliasClaim). No registry or alias row is involved. "C. Mittelstadt" (canonical initial) keeps Casey and Luke.
   */
  const surnames = new Map<string, { playerId: number; namesake: number }>();
  async function playersFor(literal: string) {
    if (literal.startsWith("C. ")) return { playerId: CASEY, namesake: LUKE };
    const known = surnames.get(literal);
    if (known) return known;
    const ids = { playerId: 8600001 + surnames.size, namesake: 8650001 + surnames.size };
    for (const [id, first, pos, team] of [[ids.playerId, "Alex", "C", 6], [ids.namesake, "Ben", "D", 6]] as const) {
      await client.query(`insert into players(id,"firstName","lastName","fullName",position,"birthDate","heightInCentimeters","weightInKilograms",team_id)
        values($1,$2,$3,$2||' '||$3,$4,'1996-02-02',183,86,$5)`, [id, first, literal, pos, team]);
      await client.query(`insert into rosters("playerId","teamId","seasonId",created_at,is_current,ended_at,"sweaterNumber") values($1,$2,20262027,'2026-09-19T00:57:28Z',true,null,0)`, [id, team]);
    }
    surnames.set(literal, ids);
    return ids;
  }

  /** Release-line ingest shape: one general capture of a prose original and its pending occurrence-only mention. */
  async function mention(body: string, literal: string) {
    const n = ++sequence;
    const { playerId, namesake } = await playersFor(literal);
    const { row, capture: c } = fixtureAliasOriginal(body, literal, n);
    await client.query(`insert into line_source_snapshots(capture_key,source,tweet_id,tweet_url,source_url,source_handle,primary_text_source,raw_text,enriched_text,nhl_filter_status,
      tweet_posted_at,observed_at,updated_at,metadata,raw_payload,source_group,source_key,source_account,snapshot_date)
      values($1,$2,$3,$4,$4,$5,$6,$7,$7,$8,$9,$10,$11,'{}','{}','fixture',$2,$5,'2026-12-04')`,
    [c.capture_key, c.source, c.tweet_id, c.tweet_url, c.source_handle, c.primary_text_source, body, c.nhl_filter_status, c.tweet_posted_at, c.observed_at, c.updated_at]);
    await client.query(`insert into lineup_unresolved_player_names(id,dedupe_key,raw_name,normalized_name,source,source_url,tweet_id,context_text,metadata,created_at,updated_at)
      values($1::uuid,$1::uuid::text,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
    [row.id, literal, normalizePlayerNameAlias(literal), c.source, row.source_url, row.tweet_id, body,
      { ...row.metadata, candidates: [playerId, namesake], reason: "ambiguous_name", sourcePublishedAt: c.tweet_posted_at }, row.updated_at]);
    return { n, queueId: row.id, spelling: normalizePlayerNameAlias(literal), capture: c, body, literal, start: body.indexOf(literal), playerId, namesake };
  }

  /** Review row as the tweet-pattern review writer keeps it, with a parser filter that admits no News rule. */
  async function review(m: Awaited<ReturnType<typeof mention>>, opts: { filter?: string; status?: string; metadata?: Record<string, unknown> } = {}) {
    const [r] = await rowsOf(`insert into tweet_pattern_review_items(dedupe_key,source_table,source_row_key,source_key,source_handle,source_account,source_label,author_name,
      source_created_at,tweet_id,tweet_url,source_url,team_id,team_abbreviation,parser_filter_status,review_text,raw_text,enriched_text,review_status,metadata)
      values('line_source_snapshots:'||$1::text,'line_source_snapshots',$1,$2,$3,$3,$3,$3,$4,$5,$6,$6,6,'BOS',$7,$8,$8,$8,$10,$9) returning id`,
    [m.capture.capture_key, m.capture.source, m.capture.source_handle, m.capture.tweet_posted_at, m.capture.tweet_id, m.capture.tweet_url,
      opts.filter ?? "rejected_ambiguous", m.body, opts.metadata ?? {}, opts.status ?? "pending"]);
    return r.id as string;
  }

  /**
   * Synthetic (octoberBranch writer shape, a3610b6d5): an automatic_linked_v1 card on the exact original with its pending
   * review, the collateral subject links the writer stores, no null-subject link, and the spelling in interpretation.unresolved.
   */
  async function automaticCard(m: Awaited<ReturnType<typeof mention>>, status: "published" | "draft") {
    const intakeRosterEvidence = { source: "wrapper", text: m.body, publishedAt: m.capture.tweet_posted_at,
      players: [{ id: PASTRNAK, fullName: "David Pastrnak", lastName: "Pastrnak", position: "RW", team_id: 6 },
        { id: SWAYMAN, fullName: "Jeremy Swayman", lastName: "Swayman", position: "G", team_id: 6 }],
      reviewSpans: [{ start: m.start, end: m.start + m.literal.length }] };
    const reviewId = await review(m, { filter: "accepted", metadata: { intakeRosterEvidence } });
    const metadata = { intakeRosterEvidence, ordinaryNewsWriteProtocol: "automatic_linked_v1",
      interpretation: { version: "retained-fixture", events: [], unresolved: [{ start: m.start, end: m.start + m.literal.length, text: m.literal, reason: "ambiguous", candidates: [m.playerId, m.namesake] }] } };
    const [card] = await rowsOf(`insert into news_feed_items(source_review_item_id,source_tweet_id,original_tweet_id,source_url,tweet_url,source_label,source_account,team_id,
      team_abbreviation,headline,blurb,category,subcategory,card_status,observed_at,published_at,metadata)
      values($1,$2,$2,$3,$3,$4,$4,6,'BOS',$5,$6,'RETURN','RETURNING',$7,$8,$9,$10) returning id`,
    [reviewId, m.capture.tweet_id, m.capture.tweet_url, m.capture.source_handle, `fixture-${m.n}`, m.body, status, m.capture.tweet_posted_at,
      status === "published" ? m.capture.tweet_posted_at : null, metadata]);
    return { cardId: card.id as string, reviewId };
  }

  /** Release-line card shape (R′ automatic writer): a draft card for the original without the automatic_linked_v1 stamp. */
  async function releaseLineCard(m: Awaited<ReturnType<typeof mention>>) {
    const reviewId = await review(m, { filter: "accepted" });
    const [card] = await rowsOf(`insert into news_feed_items(source_review_item_id,source_tweet_id,source_url,tweet_url,source_label,source_account,team_id,
      team_abbreviation,headline,blurb,category,subcategory,card_status,observed_at,metadata)
      values($1,$2,$3,$3,$4,$4,6,'BOS',$5,$6,'RETURN','RETURNING','draft',$7,'{}') returning id`,
    [reviewId, m.capture.tweet_id, m.capture.tweet_url, m.capture.source_handle, `fixture-${m.n}`, m.body, m.capture.tweet_posted_at]);
    return { cardId: card.id as string, reviewId };
  }

  async function publicSnapshot() {
    const tables: Record<string, string[]> = {};
    for (const t of PUBLIC_TABLES) tables[t] = (await rowsOf(`select to_jsonb(x)::text r from public.${t} x order by 1`)).map(r => r.r);
    const feed = await fetchNewsFeedItems({ supabase: local.db, status: "published", limit: 150 });
    const served = feed.map(c => JSON.stringify({ id: c.id, status: c.card_status, headline: c.headline, blurb: c.blurb, publishedAt: c.published_at,
      players: c.players.map(p => [p.player_id, p.player_name, p.role]), corrections: c.alias_correction_ids ?? [] }));
    const editions = (await rowsOf(`select surface, reader_key, c.card_status from player_alias_review_reader_editions e
      left join news_feed_items c on e.surface='news' and c.id::text=e.reader_key order by 1,2`));
    return { tables, served, editions };
  }
  function diff(before: Awaited<ReturnType<typeof publicSnapshot>>, after: Awaited<ReturnType<typeof publicSnapshot>>) {
    const out: Record<string, { before: number; after: number; beforeSha256: string; afterSha256: string; added: string[]; removed: string[] }> = {};
    for (const t of [...PUBLIC_TABLES, "servedPublishedFeed"] as const) {
      const b = t === "servedPublishedFeed" ? before.served : before.tables[t]!, a = t === "servedPublishedFeed" ? after.served : after.tables[t]!;
      const added = a.filter(x => !b.includes(x)), removed = b.filter(x => !a.includes(x));
      out[t] = { before: b.length, after: a.length, beforeSha256: sha(b.join("\n")), afterSha256: sha(a.join("\n")), added: added.map(sha), removed: removed.map(sha) };
    }
    return out;
  }
  const unchanged = (d: ReturnType<typeof diff>) => Object.values(d).every(v => !v.added.length && !v.removed.length);

  async function call(body: any) {
    const r: any = { code: 200, setHeader() {}, status(n: number) { this.code = n; return this; }, json(d: unknown) { this.data = d; return this; }, end() {} };
    await dispatch({ method: "POST", query: {}, headers: { authorization: "Bearer offline-scheduler" }, body } as any, r);
    return { code: r.code, body: r.data };
  }

  async function previewAndConfirm(spelling: string, playerId: number) {
    const started = await startReviewPreview(local.db, actor, { mode: "apply", scope: "pending", spelling, playerId });
    const manifest = await rowsOf(`select t->>'queueId' queue_id, t->>'classification' classification, t->>'reason' reason,
      (select jsonb_agg(jsonb_build_object('surface',r->>'surface','outcome',r->>'outcome','audience',r#>>'{expected,audience}','key',r->>'key',
        'reason',r#>>'{expected,reason}') order by r->>'surface') from jsonb_array_elements(t->'readers') r) readers
      from player_alias_review_previews p, jsonb_array_elements(p.manifest->'targets') t where p.id=$1 order by 1`, [started.preview?.id ?? randomUUID()]);
    if (!started.preview?.counts?.eligible) return { counts: started.preview?.counts ?? null, manifest, decisionId: null as string | null };
    const confirmed = await local.db.rpc("alias_review_confirm_pending", { p_id: started.preview.id, p_key: started.preview.idempotencyKey, p_actor: actor });
    expect(confirmed.error).toBeNull();
    return { counts: started.preview.counts, manifest, decisionId: confirmed.data.decisionId as string };
  }

  async function arm(decisionId: string, playerId: number) {
    const approval = randomUUID();
    await asOwner(`insert into player_alias_pending_pilot(approval_id,decision_id,reviewer_id,player_id,expires_at,targets)
      select $1,$2,$3,$4,clock_timestamp()+interval '2 minutes',jsonb_agg(jsonb_build_object('id',id,'queueId',queue_id,'generation',generation,
        'revision',frozen->>'revision','frozenSha256',encode(sha256(convert_to(frozen::text,'UTF8')),'hex')) order by id)
      from player_alias_review_targets where decision_id=$2::uuid`, [approval, decisionId, actor.id, playerId]);
    return approval;
  }
  const disarm = () => asOwner("delete from player_alias_pending_pilot");

  async function ledger(decisionId: string) {
    const [row] = await rowsOf(`select
      (select count(*)::int from player_alias_review_decisions where id=$1) decisions,
      (select count(*)::int from player_alias_review_events where decision_id=$1 and kind='pilot_dispatched') dispatches,
      (select count(*)::int from player_alias_review_events where decision_id=$1 and kind='verified') verified_events,
      (select count(*)::int from player_alias_review_corrections c join player_alias_review_targets t on t.id=c.target_id where t.decision_id=$1) corrections,
      (select count(*)::int from player_alias_review_reader_editions e join player_alias_review_corrections c on c.id=e.correction_id
        join player_alias_review_targets t on t.id=c.target_id where t.decision_id=$1) editions,
      (select jsonb_agg(jsonb_build_object('state',t.state,'reason',t.reason,'attempts',t.attempts,'queue',q.status,'resolved',q.resolved_player_id) order by t.id)
        from player_alias_review_targets t join lineup_unresolved_player_names q on q.id=t.queue_id where t.decision_id=$1) targets,
      (select jsonb_build_object('status',status,'attempts',attempts,'owner',owner is not null) from tweet_pipeline_jobs where job_key='alias-decision:'||$1) job,
      (select count(*)::int from player_alias_pending_pilot) permits,
      (select count(*)::int from lineup_player_name_aliases) aliases,
      (select count(*)::int from player_alias_rule_versions) rules`, [decisionId]);
    return row;
  }

  /** One exact approval → one decision → one permit → one dispatch (plus a duplicate), with the public diff. */
  async function pilot(name: string, m: Awaited<ReturnType<typeof mention>>, provenance: string, mutate?: (decisionId: string) => Promise<unknown>,
    restore?: () => Promise<unknown>) {
    const before = await publicSnapshot();
    const draftsBefore = await rowsOf(`select id, card_status, published_at from news_feed_items order by id`);
    const planned = await previewAndConfirm(m.spelling, m.playerId);
    const out: any = { provenance, spelling: m.spelling, queueId: m.queueId, playerId: m.playerId, counts: planned.counts, manifest: planned.manifest };
    if (planned.decisionId) {
      const approval = await arm(planned.decisionId, m.playerId);
      out.permitsArmed = (await rowsOf(`select count(*)::int n from player_alias_pending_pilot where approval_id=$1 and decision_id=$2`, [approval, planned.decisionId]))[0].n;
      if (mutate) out.mutation = await mutate(planned.decisionId);
      out.dispatch = await call({ action: "dispatch_pending_pilot", approvalId: approval, decisionId: planned.decisionId });
      out.duplicate = await call({ action: "dispatch_pending_pilot", approvalId: approval, decisionId: planned.decisionId });
      await disarm();
      if (restore) await restore();
      out.ledger = await ledger(planned.decisionId);
      const decision = await readDecision(local.db, actor, planned.decisionId);
      out.decision = decision.targets.map((t: any) => ({ state: t.state, reason: t.reason ?? null }));
      out.terminalReaders = (await rowsOf(`select data->'readers' readers from player_alias_review_events where decision_id=$1 and kind='verified'`, [planned.decisionId]))
        .map(r => r.readers.map((w: any) => ({ surface: w.surface, state: w.state, changes: w.changes })));
    }
    const after = await publicSnapshot();
    out.publicDiff = diff(before, after);
    out.editions = after.editions;
    out.draftsUnchanged = JSON.stringify(draftsBefore) === JSON.stringify(await rowsOf(`select id, card_status, published_at from news_feed_items order by id`));
    out.publishedFeedIds = { before: before.served.map(s => JSON.parse(s).id), after: after.served.map(s => JSON.parse(s).id) };
    out.decisionId = planned.decisionId;
    (receipt.cases[name] = out);
    return out;
  }
  const outcomes = (out: any) => out.manifest.flatMap((t: any) => t.readers.map((r: any) => `${r.surface}:${r.outcome}`));

  it("plans, claims and verifies each reachable outcome with zero public reader changes", async () => {
    await setup();
    try {
      // 1. Published change (synthetic: no release-line writer stamps automatic_linked_v1). The installed pilot case.
      const p = await mention("Boston forward C. Mittelstadt may return tomorrow.", "C. Mittelstadt");
      const pCard = await automaticCard(p, "published");
      const published = await pilot("publishedChange", p, "synthetic automatic_linked_v1 published card (octoberBranch writer shape)");
      expect(published.counts.eligible).toBe(1);
      expect(outcomes(published)).toEqual(["lines:not_applicable", "news:change"]);
      expect(published.dispatch).toMatchObject({ code: 200, body: { disposition: "claimed", verifiedClears: 1 } });
      expect(published.duplicate).toMatchObject({ body: { disposition: "duplicate" } });
      expect(published.ledger).toMatchObject({ decisions: 1, dispatches: 1, verified_events: 1, corrections: 1, editions: 1, permits: 0, aliases: 0, rules: 0 });
      expect(published.editions).toEqual([{ surface: "news", reader_key: pCard.cardId, card_status: "published" }]);

      // 2. No applicable reader, no review (release-line: the capture and mention writers run; no review or card exists).
      const n1 = await mention("Boston forward Halvorsen may return tomorrow.", "Halvorsen");
      const none = await pilot("noReaderNoReview", n1, "release-line capture + mention; no review, no card");
      // 3. No applicable reader, synced review without a News admission: an editor ignored the review before the automatic
      // writer ran, so buildTweetNewsAutomationCandidate returns null (tweetNewsAutomation.ts:586 at R′) and no card exists.
      const n2 = await mention("Boston forward Marchetti may return tomorrow.", "Marchetti");
      await review(n2, { status: "ignored" });
      const noAdmission = await pilot("noReaderReviewNoAdmission", n2, "release-line capture + mention + synced review ignored by an editor; no card");
      // 4. Publication withheld (synthetic: an automatic_linked_v1 editorial draft) with the healthy published control.
      const w = await mention("Boston forward Lindqvist may return tomorrow.", "Lindqvist");
      const wCard = await automaticCard(w, "draft");
      const withheld = await pilot("publicationWithheld", w, "synthetic automatic_linked_v1 draft card + published control");

      for (const out of [none, noAdmission]) {
        expect(out.counts.eligible).toBe(1);
        expect(outcomes(out)).toEqual(["lines:not_applicable", "news:not_applicable"]);
      }
      expect(withheld.counts.eligible).toBe(1);
      expect(outcomes(withheld)).toEqual(["lines:not_applicable", "news:withheld"]);
      for (const out of [none, noAdmission, withheld, published]) {
        expect(out.permitsArmed).toBe(1);
        expect(out.draftsUnchanged).toBe(true);
        expect(out.publishedFeedIds.after).toEqual(out.publishedFeedIds.before);
      }
      // Withheld and no-reader targets change no public reader row and no served published card, in either schema.
      for (const out of [none, noAdmission, withheld]) expect(unchanged(out.publicDiff)).toBe(true);
      // The published change rewrites no physical row either; only its served card shows the corrected edition.
      const { servedPublishedFeed, ...physical } = published.publicDiff;
      expect(unchanged(physical as any)).toBe(true);
      expect(servedPublishedFeed.added.length).toBe(1);

      if (MODE === "installed") {
        // The installed claim refuses both outcomes before any write: the blocker is the SQL claim alone.
        for (const out of [none, noAdmission, withheld]) {
          expect(out.dispatch).toMatchObject({ code: 409, body: { disposition: "stale", claimed: false, verifiedClears: 0 } });
          expect(out.ledger).toMatchObject({ decisions: 1, dispatches: 0, verified_events: 0, corrections: 0, editions: 0,
            targets: [{ state: "queued", attempts: 0, queue: "pending", resolved: null }], job: { status: "pending", attempts: 0, owner: false } });
        }
      } else {
        for (const out of [none, noAdmission]) {
          expect(out.dispatch).toMatchObject({ code: 200, body: { disposition: "claimed", verifiedClears: 1 } });
          expect(out.decision).toEqual([{ state: "verified", reason: "Identity verified · no applicable reader" }]);
          expect(out.terminalReaders).toEqual([[{ surface: "news", state: "verified", changes: 0 }, { surface: "lines", state: "verified", changes: 0 }]]);
          expect(out.ledger).toMatchObject({ decisions: 1, dispatches: 1, verified_events: 1, corrections: 1, editions: 0, permits: 0, aliases: 0, rules: 0,
            targets: [{ state: "verified", queue: "resolved", resolved: out.playerId }] });
        }
        expect(withheld.dispatch).toMatchObject({ code: 200, body: { disposition: "claimed", verifiedClears: 1 } });
        expect(withheld.decision).toEqual([{ state: "verified", reason: "Identity verified · publication withheld" }]);
        expect(withheld.terminalReaders).toEqual([[{ surface: "news", state: "verified", changes: 0 }, { surface: "lines", state: "verified", changes: 0 }]]);
        expect(withheld.ledger).toMatchObject({ decisions: 1, dispatches: 1, verified_events: 1, corrections: 1, editions: 1, permits: 0, aliases: 0, rules: 0 });
        // The only edition is on the draft, which stays a draft and stays out of the served published feed.
        expect(withheld.editions.filter((e: any) => e.reader_key === wCard.cardId)).toEqual([{ surface: "news", reader_key: wCard.cardId, card_status: "draft" }]);
        expect(withheld.publishedFeedIds.after).not.toContain(wCard.cardId);
        for (const out of [none, noAdmission, withheld]) expect(out.duplicate).toMatchObject({ body: { disposition: "duplicate" } });
      }
      receipt.providerCalls = blockedFetch.mock.calls.length;
      expect(receipt.providerCalls).toBe(0);
    } catch (error) {
      receipt.error = String((error as Error)?.stack ?? error);
      throw error;
    }
  }, 120_000);

  it.skipIf(MODE !== "outcomes")("keeps unavailable, stale, changed, empty, failed and unproven targets open", async () => {
    try {
      const open = (out: any) => out.ledger.verified_events === 0 && out.decision.every((t: any) => t.state !== "verified");
      // (a) Unavailable — preview layer. A release-line draft card (no automatic_linked_v1) plans unavailable; nothing to confirm.
      const a = await mention("Boston forward Okafor may return tomorrow.", "Okafor");
      await releaseLineCard(a);
      const unavailable = await pilot("unavailable", a, "release-line draft card without the automatic_linked_v1 stamp");
      expect(unavailable.counts.eligible).toBe(0);
      expect(unavailable.decisionId).toBeNull();
      expect((await rowsOf(`select status from lineup_unresolved_player_names where id=$1`, [a.queueId]))[0].status).toBe("pending");
      receipt.negatives.unavailable = { layer: "preview hold", reason: unavailable.manifest[0]?.reason ?? null };

      // (b) Stale reader — claim layer. A review for the original arrives after approval; the guarded lookup changed.
      const b = await mention("Boston forward Brennan may return tomorrow.", "Brennan");
      const stale = await pilot("staleReader", b, "card-less; late release-line review after arm", async () => review(b));
      expect(stale.dispatch).toMatchObject({ code: 409, body: { disposition: "stale", verifiedClears: 0 } });
      expect(stale.ledger).toMatchObject({ dispatches: 0, corrections: 0, targets: [{ state: "queued", attempts: 0, queue: "pending" }], job: { status: "pending", attempts: 0 } });
      receipt.negatives.staleReader = { layer: "claim stale", dispatch: stale.dispatch.body };

      // (c) Changed reader/editor — claim layer. An editor changes the withheld draft after approval.
      const c = await mention("Boston forward Delacroix may return tomorrow.", "Delacroix");
      const cCard = await automaticCard(c, "draft");
      const changed = await pilot("changedEditor", c, "synthetic draft; editor edits headline after arm",
        async () => client.query(`update news_feed_items set headline='Edited by an editor' where id=$1`, [cCard.cardId]));
      expect(changed.dispatch).toMatchObject({ code: 409, body: { disposition: "stale", verifiedClears: 0 } });
      expect(changed.ledger).toMatchObject({ dispatches: 0, corrections: 0, editions: 0, targets: [{ state: "queued", queue: "pending" }] });
      receipt.negatives.changedEditor = { layer: "claim stale", dispatch: changed.dispatch.body };

      // (d) Empty page — claim layer. The healthy published control disappears after approval: the published page is
      // empty. The claim requires the declared control to be a published card now, so it refuses before any write (the
      // worker's own control check, readers.ts:473, stays as a second line and is not reached here).
      const d = await mention("Boston forward Kowalczyk may return tomorrow.", "Kowalczyk");
      await automaticCard(d, "draft");
      let archived: string[] = [];
      const empty = await pilot("emptyPage", d, "synthetic draft; every published card archived after arm",
        async () => (archived = (await client.query(`update news_feed_items set card_status='archived' where card_status='published' returning id`)).rows.map(r => r.id)));
      expect(empty.dispatch).toMatchObject({ code: 409, body: { disposition: "stale", verifiedClears: 0 } });
      expect(open(empty)).toBe(true);
      expect(empty.ledger).toMatchObject({ dispatches: 0, verified_events: 0, corrections: 0, editions: 0,
        targets: [{ state: "queued", attempts: 0, queue: "pending", resolved: null }] });
      receipt.negatives.emptyPage = { layer: "claim stale", dispatch: empty.dispatch.body };
      await client.query(`update news_feed_items set card_status='published' where id=any($1::uuid[])`, [archived]);

      // (e) Failed read — worker layer. The service role loses read access to reviews after approval.
      const e = await mention("Boston forward Ferreira may return tomorrow.", "Ferreira");
      const failed = await pilot("failedRead", e, "card-less; dependency read fails for the worker",
        async () => asOwner(`revoke select on tweet_pattern_review_items from service_role`),
        async () => asOwner(`grant select on tweet_pattern_review_items to service_role`));
      expect(failed.dispatch).toMatchObject({ code: 200, body: { disposition: "claimed", verifiedClears: 0 } });
      expect(open(failed)).toBe(true);
      expect(failed.ledger).toMatchObject({ verified_events: 0, corrections: 0, targets: [{ queue: "pending", resolved: null }] });
      receipt.negatives.failedRead = { layer: "worker", decision: failed.decision };

      // (f) Missing dependency proof — claim layer. Each required guard, removed in turn from the frozen plan and its
      // stored preview (a planner that did not prove the absence), refuses the claim; restoring all of them claims.
      const f = await mention("Boston forward Nakamura may return tomorrow.", "Nakamura");
      const planned = await previewAndConfirm(f.spelling, f.playerId);
      expect(planned.decisionId).not.toBeNull();
      const [{ frozen, manifest, preview }] = await rowsOf(`select t.frozen, p.manifest, p.id preview from player_alias_review_targets t
        join player_alias_review_decisions d on d.id=t.decision_id join player_alias_review_previews p on p.id=d.preview_id where t.decision_id=$1`, [planned.decisionId]);
      const write = async (next: any) => {
        await asOwner(`update player_alias_review_targets set frozen=$2 where decision_id=$1`, [planned.decisionId, next]);
        await asOwner(`update player_alias_review_previews set manifest=$2 where id=$1`, [preview, { ...manifest, targets: manifest.targets.map((t: any) => t.key === next.key ? next : t) }]);
      };
      const without = (surface: string, keep: (g: any) => boolean) => ({ ...frozen,
        readers: frozen.readers.map((r: any) => r.surface === surface ? { ...r, guards: r.guards.filter(keep) } : r) });
      const at = (table: string, key: string) => (g: any) => !(g.table === table && Object.keys(g.where).length === 1 && key in g.where);
      const variants: Record<string, any> = {
        newsCardsByOriginal: without("news", at("news_feed_items", "original_tweet_id")),
        newsCardsBySource: without("news", at("news_feed_items", "source_tweet_id")),
        newsReviewsBySource: without("news", at("tweet_pattern_review_items", "tweet_id")),
        newsReviewsByQuote: without("news", at("tweet_pattern_review_items", "quoted_tweet_id")),
        linesProjectionReports: without("lines", at("tweet_projection_reports", "original_source_identity")),
        linesCaptures: without("lines", at("line_source_captures", "original_identity")),
        newsOutcomeAlreadyCorrect: { ...frozen, readers: frozen.readers.map((r: any) => r.surface === "news" ? { ...r, outcome: "already_correct" } : r) },
        newsWrongKey: { ...frozen, readers: frozen.readers.map((r: any) => r.surface === "news" ? { ...r, key: "source:0" } : r) },
        newsCardInBaseline: { ...frozen, readers: frozen.readers.map((r: any) => r.surface === "news" ? { ...r, baseline: { ...r.baseline, cards: [receipt.control] } } : r) },
      };
      receipt.negatives.missingProof = { layer: "claim stale", variants: {} };
      for (const [name, next] of Object.entries(variants)) {
        expect(JSON.stringify(next)).not.toBe(JSON.stringify(frozen));
        await write(next);
        const approval = await arm(planned.decisionId!, f.playerId);
        const result = await call({ action: "dispatch_pending_pilot", approvalId: approval, decisionId: planned.decisionId });
        await disarm();
        receipt.negatives.missingProof.variants[name] = result.body;
        expect(result, name).toMatchObject({ code: 409, body: { disposition: "stale", verifiedClears: 0 } });
      }
      expect(await ledger(planned.decisionId!)).toMatchObject({ dispatches: 0, corrections: 0, targets: [{ state: "queued", attempts: 0, queue: "pending" }] });
      await write(frozen);
      const approval = await arm(planned.decisionId!, f.playerId);
      const restored = await call({ action: "dispatch_pending_pilot", approvalId: approval, decisionId: planned.decisionId });
      await disarm();
      receipt.negatives.missingProof.restored = restored.body;
      expect(restored).toMatchObject({ code: 200, body: { disposition: "claimed", verifiedClears: 1 } });

      // (g) Missing dependency proof on a withheld decision — claim layer. A stamped draft with the published control. Each
      // variant gets its own mention, card and decision, so one accepted variant cannot mask the next. It removes, in turn,
      // each card, link and review guard (and every card guard at once) from the frozen target and its stored preview, or
      // changes the declared control or review. The plan carries no guard on the control card: readers.ts:222-223 picks it
      // from the published feed and recheckReaders ignores it, so the control variants change the declared control.
      const wVariants: Record<string, (r: any) => any> = {
        cardByOriginal: r => ({ ...r, guards: r.guards.filter(at("news_feed_items", "original_tweet_id")) }),
        cardBySource: r => ({ ...r, guards: r.guards.filter(at("news_feed_items", "source_tweet_id")) }),
        cardByReview: r => ({ ...r, guards: r.guards.filter(at("news_feed_items", "source_review_item_id")) }),
        everyCardGuard: r => ({ ...r, guards: r.guards.filter((guard: any) => guard.table !== "news_feed_items") }),
        cardLinks: r => ({ ...r, guards: r.guards.filter(at("news_feed_item_players", "news_item_id")) }),
        reviewsBySource: r => ({ ...r, guards: r.guards.filter(at("tweet_pattern_review_items", "tweet_id")) }),
        reviewsByQuote: r => ({ ...r, guards: r.guards.filter(at("tweet_pattern_review_items", "quoted_tweet_id")) }),
        controlMissing: r => { const { control: _c, ...rest } = r.expected; return { ...r, expected: rest }; },
        controlIsTarget: r => ({ ...r, expected: { ...r.expected, control: r.key } }),
        controlNotACard: r => ({ ...r, expected: { ...r.expected, control: "00000000-0000-4000-8000-000000000000" } }),
        reviewIdMissing: r => ({ ...r, expected: { ...r.expected, reviewId: "" } }),
      };
      const wSurnames = ["Thibodeau", "Lachance", "Desrosiers", "Gagnon", "Bergeron", "Tremblay", "Fortier", "Pelletier", "Bouchard", "Gauthier", "Lavoie", "Ouellet"];
      receipt.negatives.withheldMissingProof = { layer: "claim stale", variants: {} };
      let wIndex = 0;
      for (const [name, change] of [...Object.entries(wVariants), ["restored", (r: any) => r] as const]) {
        const g = await mention(`Boston forward ${wSurnames[wIndex]} may return tomorrow.`, wSurnames[wIndex]!);
        wIndex += 1;
        const gCard = await automaticCard(g, "draft");
        const gPlanned = await previewAndConfirm(g.spelling, g.playerId);
        expect(gPlanned.decisionId, name).not.toBeNull();
        const [{ frozen: wFrozen, manifest: wManifest, preview: wPreview }] = await rowsOf(`select t.frozen, p.manifest, p.id preview
          from player_alias_review_targets t join player_alias_review_decisions d on d.id=t.decision_id
          join player_alias_review_previews p on p.id=d.preview_id where t.decision_id=$1`, [gPlanned.decisionId]);
        const wNews = wFrozen.readers.find((r: any) => r.surface === "news");
        expect(wNews, name).toMatchObject({ outcome: "withheld", key: gCard.cardId });
        receipt.negatives.withheldMissingProof.guards ??= wNews.guards.map((guard: any) => ({ table: guard.table, keys: Object.keys(guard.where) }));
        const next = { ...wFrozen, readers: wFrozen.readers.map((r: any) => r.surface === "news" ? change(r) : r) };
        if (name !== "restored") {
          expect(JSON.stringify(next), name).not.toBe(JSON.stringify(wFrozen));
          await asOwner(`update player_alias_review_targets set frozen=$2 where decision_id=$1`, [gPlanned.decisionId, next]);
          await asOwner(`update player_alias_review_previews set manifest=$2 where id=$1`, [wPreview, { ...wManifest, targets: wManifest.targets.map((t: any) => t.key === next.key ? next : t) }]);
        }
        const approval = await arm(gPlanned.decisionId!, g.playerId);
        const result = await call({ action: "dispatch_pending_pilot", approvalId: approval, decisionId: gPlanned.decisionId });
        await disarm();
        const after = await ledger(gPlanned.decisionId!);
        const entry = { code: result.code, ...result.body, dispatches: after.dispatches, corrections: after.corrections, editions: after.editions,
          target: after.targets?.[0] };
        if (name === "restored") receipt.negatives.withheldMissingProof.restored = entry;
        else receipt.negatives.withheldMissingProof.variants[name] = entry;
      }
      for (const [name, result] of Object.entries(receipt.negatives.withheldMissingProof.variants as Record<string, any>)) {
        expect(result, name).toMatchObject({ code: 409, disposition: "stale", verifiedClears: 0, dispatches: 0, corrections: 0, editions: 0,
          target: { state: "queued", attempts: 0, queue: "pending" } });
      }
      expect(receipt.negatives.withheldMissingProof.restored).toMatchObject({ code: 200, disposition: "claimed", verifiedClears: 1, editions: 1 });
      receipt.providerCalls = blockedFetch.mock.calls.length;
      expect(receipt.providerCalls).toBe(0);
    } catch (error) {
      receipt.error = String((error as Error)?.stack ?? error);
      throw error;
    } finally {
      writeReceipt(!process.env.FHFH_PILOT_OUTCOMES_V4_SQL);
    }
  }, 180_000);

  // Offline validation of the packet's READ-ONLY-QUERIES-v4.sql (never run against a hosted database): its plan, and that
  // it is a superset of what the widened pilot can take. Every group the real preview makes pilot-eligible must be listed.
  it.skipIf(MODE !== "outcomes" || !process.env.FHFH_PILOT_OUTCOMES_V4_SQL)("validates the v4 eligibility prefilter offline", async () => {
    const text = readFileSync(process.env.FHFH_PILOT_OUTCOMES_V4_SQL!, "utf8");
    const blocks = Object.fromEntries([...text.matchAll(/-- @block ([\w-]+)\n([\s\S]*?rollback;\n)/g)].map(m => [m[1]!, m[2]!]));
    expect(Object.keys(blocks).sort()).toEqual(["explain-v4", "run-v4"]);
    expect(blocks["explain-v4"]!.replace(/^explain\n/m, "")).toBe(blocks["run-v4"]);
    const exec = async (q: string) => ((await client.query(q)) as any as any[]).filter(r => r.command === "SELECT" || r.command === "EXPLAIN");
    const run = async () => (await exec(blocks["run-v4"]!))[0].rows as any[];
    const v4: any = { sqlSha256: sha(text), groups: {} };
    receipt.v4 = v4;
    const fixtures: Record<string, { literal: string; prove: string; queueIds: string[]; playerId?: number }> = {};
    const add = async (key: string, prove: string, count: number, body: (l: string) => string, literal: string,
      extra?: (m: Awaited<ReturnType<typeof mention>>) => Promise<unknown>) => {
      fixtures[key] = { literal, prove, queueIds: [] };
      for (let i = 0; i < count; i++) {
        const m = await mention(body(literal), literal);
        if (extra) await extra(m);
        fixtures[key]!.queueIds.push(m.queueId);
        fixtures[key]!.playerId = m.playerId;
      }
    };
    const prose = (l: string) => `Boston forward ${l} may return tomorrow.`;
    await add("cardlessNoReview", "release-line", 1, prose, "Abernathy");
    await add("cardlessIgnoredReview", "release-line", 1, prose, "Szabo", m => review(m, { status: "ignored" }));
    await add("stampedPublished", "synthetic", 1, prose, "Whitlock", m => automaticCard(m, "published"));
    await add("stampedDraft", "synthetic", 1, prose, "Rasmussen", m => automaticCard(m, "draft"));
    await add("twoCardless", "release-line", 2, prose, "Castellano");
    await add("threeCardless", "release-line", 3, prose, "Oyelaran");
    await add("unstampedDraft", "release-line", 1, prose, "Pettersen", m => releaseLineCard(m));
    await add("lineupVocabulary", "release-line", 1, l => `Boston lineup - ${l} may return tomorrow.`, "Vukovic");
    const listed = new Map((await run()).map(row => [row.spelling_sha256, row]));
    const plan = async (forced: boolean): Promise<string[]> => {
      const q = forced ? blocks["explain-v4"]!.replace("set local lock_timeout = '2s';", "set local lock_timeout = '2s'; set local enable_seqscan = off;") : blocks["explain-v4"]!;
      return (await exec(q))[0].rows.map((r: any) => r["QUERY PLAN"] as string);
    };
    const forced = await plan(true);
    v4.plan = await plan(false);
    v4.seqScansWithSeqscanOff = forced.filter(l => /Seq Scan/.test(l)).map(l => l.trim());
    v4.indexesUsed = [...new Set(forced.flatMap(l => [...l.matchAll(/(?:Index|Index Only|Bitmap Index) Scan(?: Backward)? (?:using|on) (\w+)/g)].map(m => m[1])))].sort();
    for (const [key, f] of Object.entries(fixtures)) {
      const spelling = normalizePlayerNameAlias(f.literal);
      const started = await startReviewPreview(local.db, actor, { mode: "apply", scope: "pending", spelling, playerId: f.playerId! });
      const manifest = await rowsOf(`select t->>'classification' classification,
        (select jsonb_object_agg(r->>'surface',r->>'outcome') from jsonb_array_elements(t->'readers') r) readers
        from player_alias_review_previews p, jsonb_array_elements(p.manifest->'targets') t where p.id=$1`, [started.preview?.id ?? randomUUID()]);
      const eligible = manifest.filter(t => t.classification === "eligible");
      const acceptable = eligible.every(t => t.readers?.lines === "not_applicable" && ["change", "withheld", "not_applicable"].includes(t.readers?.news));
      const pilotable = eligible.length >= 1 && eligible.length <= 2 && acceptable;
      const row = listed.get(sha(spelling));
      v4.groups[key] = { provenance: f.prove, pending: f.queueIds.length, previewEligible: eligible.length,
        previewOutcomes: eligible.map(t => t.readers), pilotable, listed: Boolean(row), fitsPilot: row?.fits_pilot ?? null,
        expectedNews: row?.mentions.map((m: any) => m.news) ?? null };
      if (pilotable) expect(row?.fits_pilot, key).toBe(true);
    }
    expect(v4.groups.unstampedDraft).toMatchObject({ listed: false, pilotable: false });
    expect(v4.groups.threeCardless).toMatchObject({ listed: true, fitsPilot: false });
    for (const key of ["cardlessNoReview", "cardlessIgnoredReview", "stampedPublished", "stampedDraft", "twoCardless"]) {
      expect(v4.groups[key], key).toMatchObject({ pilotable: true, listed: true, fitsPilot: true });
    }
    expect(v4.seqScansWithSeqscanOff).toEqual([]);
    writeReceipt();
  }, 120_000);

  it.skipIf(MODE !== "installed")("writes the installed-schema receipt", () => { writeReceipt(); });

  function writeReceipt(close = true) {
    if (process.env.FHFH_PILOT_OUTCOMES_RECEIPT) writeFileSync(process.env.FHFH_PILOT_OUTCOMES_RECEIPT, JSON.stringify(receipt, null, 2) + "\n");
    if (close) { void pool?.end(); void client?.end(); local.db = null; vi.unstubAllGlobals(); }
  }
});
