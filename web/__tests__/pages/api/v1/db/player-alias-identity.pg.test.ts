// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import type { ReviewDependency } from "lib/sources/aliasReview/contracts";
import { createAliasIdentityQualifier } from "lib/sources/aliasReview/identity";
import { runAliasDecisionJob } from "lib/sources/aliasReview/worker";
import { createLineSourceRosterContext } from "lib/sources/lineSourceRosterContext";
import { collectUnresolvedNamesFromLineRows, persistUnresolvedPlayerNames } from "lib/sources/lineSourceProcessing";
import { buildLinesCccSourceFromIftttEvent, toLinesCccRow, type LinesCccIftttEventInput } from "lib/sources/linesCccIngestion";
import { buildTeamDirectory } from "lib/sources/lineupSourceIngestion";
import {
  fixtureAliasOriginal, fixtureIdentityPlayers, fixtureStatusId, JACK_HUGHES_ID, LUKE_HUGHES_ID, membershipStart,
} from "lib/sources/fixtures/groupedAliasIdentityFixture";
import { fetchNewsFeedItems } from "lib/newsFeed";
import { easternReportDate } from "lib/sources/projectedLineups";
import type { TweetInterpretation } from "lib/sources/tweetInterpretation";
import handler from "pages/api/v1/db/player-name-aliases";
import { a1EvidenceCaps } from "../../../../fixtures/playerAliasGrouped/qualificationOracle";
import { aliasFixtureAdapter, connectAliasFixture } from "../../../../fixtures/playerAliasGrouped/postgres";
import { seedAliasNewsReader } from "../../../../fixtures/playerAliasGrouped/seedAliasNewsReader";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const context = vi.hoisted(() => ({ db: null as any }));
vi.mock("lib/supabase/server", () => ({ get default() { return context.db; } }));
vi.mock("lib/supabase", () => ({
  createClientWithToken: (token: string) => ({
    auth: { getUser: async () => ({ data: { user: token === "identity-admin" ? { id: token } : null }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: "admin" } }) }) }) }),
  }),
}));

const season = 20262027;
const clubs = [
  { id: 1, name: "New Jersey Devils", abbreviation: "NJD", logo: "" },
  { id: 6, name: "Boston Bruins", abbreviation: "BOS", logo: "" },
  { id: 8, name: "Montréal Canadiens", abbreviation: "MTL", logo: "" },
  { id: 10, name: "Toronto Maple Leafs", abbreviation: "TOR", logo: "" },
  { id: 12, name: "Carolina Hurricanes", abbreviation: "CAR", logo: "" },
];
const directory = buildTeamDirectory(clubs);

type Candidate = { playerId: number; firstName: string; lastName: string; positionGroup: string };
type Roster = { playerId: number; teamId: number; seasonId: number; created_at: string; ended_at: string | null; is_current: boolean };
type Verified = { player_id: number; team_id: number; season_id: number; verified_at: string; expires_at: string | null; membership_kind: string; source_url: string };
type Trace = { selection: ReviewDependency; offset: number; total: number; count: number };

describe.skipIf(!process.env.FHFH_ALIAS_PG_FIXTURE)("dated alias boundaries from real PostgreSQL", () => {
  let pool: Pool;
  let db: ReturnType<typeof aliasFixtureAdapter>;
  beforeAll(() => {
    pool = connectAliasFixture();
    db = aliasFixtureAdapter(pool);
    context.db = db;
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubGlobal("fetch", async () => { throw Error("External calls are disabled in this fixture."); });
  });
  afterAll(async () => { await pool?.end(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  beforeEach(async () => {
    await pool.query(`truncate player_alias_review_queue_history,player_alias_review_events,player_alias_review_reader_editions,
      player_alias_review_corrections,player_alias_rule_versions,player_alias_review_targets,player_alias_review_decisions,
      player_alias_review_previews,lineup_unresolved_player_names,lineup_player_name_aliases,tweet_pipeline_jobs,
      players,teams,games,seasons,rosters,tweet_player_memberships,line_source_snapshots,lines_ccc,tweet_pattern_review_items,
      news_feed_items,news_feed_item_players restart identity cascade`);
    for (const club of clubs) await pool.query("insert into teams(id,abbreviation,name) values($1,$2,$3)", [club.id, club.abbreviation, club.name]);
    await pool.query("insert into seasons values($1)", [season]);
  });

  async function insert(table: "line_source_snapshots" | "lineup_unresolved_player_names", row: Record<string, unknown>) {
    const fields = Object.keys(row);
    await pool.query(`insert into public.${table} (${fields.map(key => '"' + key + '"').join(",")})
      values (${fields.map((_, index) => "$" + (index + 1)).join(",")})`, fields.map(key => row[key]));
  }

  async function addCandidates(rows: readonly Candidate[]) {
    await pool.query(`insert into players(id,"fullName","lastName",position)
      select "playerId","firstName"||' '||"lastName","lastName",case when "positionGroup"='F' then 'C' else "positionGroup" end
      from jsonb_to_recordset($1) as v("playerId" bigint,"firstName" text,"lastName" text,"positionGroup" text)`, [JSON.stringify(rows)]);
  }

  async function addRosters(rows: readonly Roster[]) {
    await pool.query(`insert into rosters("playerId","teamId","seasonId",created_at,ended_at,is_current)
      select "playerId","teamId","seasonId",created_at,ended_at,is_current
      from jsonb_to_recordset($1) as v("playerId" bigint,"teamId" bigint,"seasonId" bigint,created_at timestamptz,ended_at timestamptz,is_current bool)`, [JSON.stringify(rows)]);
  }

  async function addVerified(rows: readonly Verified[]) {
    await pool.query(`insert into tweet_player_memberships(player_id,team_id,season_id,verified_at,expires_at,membership_kind,source_url)
      select player_id,team_id,season_id,verified_at,expires_at,membership_kind,source_url
      from jsonb_to_recordset($1) as v(player_id bigint,team_id bigint,season_id bigint,verified_at timestamptz,expires_at timestamptz,membership_kind text,source_url text)`,
    [JSON.stringify(rows)]);
  }

  async function persistedSource(body: string, token: string, sequence: number, publishedAt: string, id?: string) {
    const fixture = fixtureAliasOriginal(body, token, sequence, publishedAt);
    const receivedAt = new Date(Date.parse(publishedAt) + 300_000).toISOString();
    const row = { ...fixture.row, id: id ?? fixture.row.id, created_at: receivedAt, updated_at: receivedAt,
      metadata: { ...fixture.row.metadata, sourcePublishedAt: publishedAt } };
    await insert("line_source_snapshots", { ...fixture.capture, observed_at: receivedAt, updated_at: receivedAt, snapshot_date: easternReportDate(publishedAt) });
    await insert("lineup_unresolved_player_names", { ...row, dedupe_key: row.id });
    return { ...fixture, row };
  }

  const capacities = [
    { name: "directory", table: "players", maximum: 500, finalOffset: 400 },
    { name: "roster", table: "rosters", maximum: 1000, finalOffset: 1000 },
    { name: "verified membership", table: "tweet_player_memberships", maximum: 1000, finalOffset: 1000 },
  ];
  it.each(capacities)("reads every $name page and isolates failure to its dependent UUID", async spec => {
    const fixture = a1EvidenceCaps;
    const winner = fixture.candidateIds.oracle.complete.dependent.playerId;
    const unaffectedId = fixture.unaffected.candidate.playerId;
    let expected: typeof fixture.candidateIds.oracle | typeof fixture.roster.oracle | typeof fixture.verifiedMemberships.oracle;
    let addChallenger: () => Promise<void>;
    if (spec.name === "directory") {
      expected = fixture.candidateIds.oracle;
      await addCandidates(fixture.candidateIds.atLimit);
      await addRosters(fixture.candidateIds.rosterAtLimit);
      addChallenger = async () => { await addCandidates(fixture.candidateIds.finalPage); await addRosters(fixture.candidateIds.rosterForFinalPage); };
    } else if (spec.name === "roster") {
      expected = fixture.roster.oracle;
      await addCandidates(fixture.roster.candidates);
      await addRosters(fixture.roster.atLimit);
      addChallenger = () => addRosters(fixture.roster.finalPage);
    } else {
      expected = fixture.verifiedMemberships.oracle;
      await addCandidates(fixture.verifiedMemberships.candidates);
      await addVerified(fixture.verifiedMemberships.atLimit);
      addChallenger = () => addVerified(fixture.verifiedMemberships.finalPage);
    }
    await addCandidates([fixture.unaffected.candidate]);
    await addRosters(fixture.unaffected.rosters);
    await addVerified(fixture.unaffected.verifiedMemberships);
    const dependent = await persistedSource("Boston's Limit may return tomorrow.", "Limit", 701, fixture.dependent.publishedAt, fixture.dependent.id);
    const independent = await persistedSource("Boston's Proof may return tomorrow.", "Proof", 702, fixture.unaffected.row.publishedAt, fixture.unaffected.row.id);
    const tracked = (selection: ReviewDependency) => {
      if (selection.table !== spec.table) return false;
      const ids = selection.where.playerId ?? selection.where.player_id;
      return spec.name === "directory" ? selection.where.lastName === "Limit" : Array.isArray(ids) && ids.includes(winner);
    };
    const expectedStatuses = (stage: typeof expected.complete | typeof expected.over | typeof expected.finalPageUnavailable) => ({
      dependent: { id: stage.dependent.id, status: stage.dependent.status },
      unaffected: { id: stage.unaffected.id, status: stage.unaffected.status },
    });
    async function outcomes(fault: boolean) {
      const trace: Trace[] = [];
      const rpc: typeof db.rpc = async (name, params) => {
        const response = await db.rpc(name, params);
        const selection = params.p_dep as ReviewDependency | undefined;
        if (name === "alias_review_read_dependency" && selection && tracked(selection) && !response.error) {
          trace.push({ selection, offset: params.p_offset, total: response.data.total, count: response.data.rows.length });
          if (fault && params.p_offset === spec.finalOffset) return {
            data: { ...response.data, rows: [] }, error: null,
          };
        }
        return response;
      };
      const qualify = createAliasIdentityQualifier({ ...db, rpc });
      const [target, unaffected] = await Promise.all([qualify(dependent.row, winner), qualify(independent.row, unaffectedId)]);
      return { trace, target, status: {
        dependent: { id: dependent.row.id, status: target.classification },
        unaffected: { id: independent.row.id, status: unaffected.classification },
      } };
    }
    const atLimit = await outcomes(false);
    expect(atLimit.status).toEqual(expectedStatuses(expected.complete));
    expect(atLimit.trace.map(page => page.offset)).toEqual(Array.from({ length: Math.ceil(spec.maximum / 200) }, (_, index) => index * 200));
    expect(atLimit.trace.every(page => page.total === spec.maximum)).toBe(true);
    await addChallenger();
    const over = await outcomes(false);
    expect(over.status).toEqual(expectedStatuses(expected.over));
    expect(over.target.reason).toContain("Another dated player");
    expect(over.trace.reduce((count, page) => count + page.count, 0)).toBe(spec.maximum + 1);
    const outage = await outcomes(true);
    expect(outage.status).toEqual(expectedStatuses(expected.finalPageUnavailable));
    expect(outage.target.reason).toContain("incomplete");
    expect(outage.trace.at(-1)?.offset).toBe(spec.finalOffset);
    expect((await pool.query("select id from player_alias_review_targets")).rows).toEqual(expected.finalPageUnavailable.dependent.targetWrites);
    expect((await pool.query("select id from player_alias_review_decisions")).rowCount).toBe(0);
  });

  async function api(values: Record<string, unknown>) {
    let status = 200;
    let body: any;
    await handler({ method: "POST", query: {}, body: values, headers: { authorization: "Bearer identity-admin" } } as any, {
      setHeader: () => {}, status(code: number) { status = code; return this; }, json(value: any) { body = value; return this; }, end() {},
    } as any);
    expect(status, JSON.stringify(body)).toBe(200);
    return body;
  }

  function confirm(preview: { id: string; idempotencyKey: string }) {
    return api({ action: "confirm", previewId: preview.id, idempotencyKey: preview.idempotencyKey });
  }

  async function originalClock(statement: string) {
    return (await pool.query(statement)).rows[0].clock as string;
  }

  it("saves exact JHughes once and applies its dated version at the ordinary Lines intake entry", async () => {
    for (const player of fixtureIdentityPlayers.filter(entry => entry.club === 1)) {
      await pool.query('insert into players(id,"fullName","lastName",position,team_id) values($1,$2,$3,$4,$5)',
        [player.id, player.fullName, player.lastName, player.position, player.club]);
      await addRosters([{ playerId: player.id, teamId: player.club, seasonId: season, created_at: membershipStart, ended_at: null, is_current: true }]);
    }
    await pool.query(`insert into lineup_player_name_aliases(alias,normalized_alias,player_name,player_id,team_id,position_group,created_at,updated_at)
      values('J. Hughes','j. hughes','Jack Hughes',$1,1,'F',$2,$2)`, [JACK_HUGHES_ID, membershipStart]);
    const earlier = "2026-12-04T16:00:00.125Z";
    const forward = "New Jersey Devils lines:\n\nForwards:\nBratt - JHughes - Meier";
    const earlierBody = "New Jersey Devils forward JHughes may return tomorrow.";
    const basis = await persistedSource(forward + "\n\nJack Hughes is listed as JHughes.", "JHughes", 811, earlier);
    const pending = await persistedSource(earlierBody, "JHughes", 810, earlier);
    const news = await seedAliasNewsReader(pool, { key: "Earlier Hughes", captureKey: pending.capture.capture_key,
      originalId: pending.capture.tweet_id, author: pending.capture.source_handle, publishedAt: earlier, body: earlierBody,
      literal: "JHughes", start: earlierBody.indexOf("JHughes"), teamId: 1 });
    const intakes: { requested: string; rules: any[] }[] = [];
    const traced = { ...db, rpc: (async (name: string, args: Record<string, unknown>) => {
      const response = await db.rpc(name, args);
      if (name === "alias_review_rules_at" && !response.error) intakes.push({ requested: String(args.p_at), rules: response.data });
      return response;
    }) as typeof db.rpc };
    async function intake(body: string, publishedAt: string, sequence: number) {
      const id = fixtureStatusId(publishedAt, sequence);
      const event: LinesCccIftttEventInput = {
        id: "fixture-" + id, source: "ifttt", username: "FixtureReporter", source_account: "FixtureReporter",
        text: body, tweet_id: id, link_to_tweet: "https://x.com/FixtureReporter/status/" + id,
        tweet_created_at: publishedAt, created_at_label: null, received_at: new Date(Date.parse(publishedAt) + 10_000).toISOString(), raw_payload: {},
      };
      const date = easternReportDate(publishedAt);
      const loader = createLineSourceRosterContext(traced, directory, date);
      const clock = await loader.forReport(event);
      // Both ordinary source routes call this builder with the same dated context before any optional provider enrichment.
      const source = buildLinesCccSourceFromIftttEvent({ event, snapshotDate: date, teams: directory, ...clock });
      const row = toLinesCccRow({ source, rosterEntries: clock.rosterByTeam.get(source.team?.id ?? 0) });
      return { id, row, source };
    }
    const asOf = await intake(forward, earlier, 809);
    expect(asOf.row.line_1_player_ids).toBeNull();
    expect((await intake(forward.replace("JHughes", "J. Hughes"), earlier, 812)).row.line_1_player_ids).toContain(JACK_HUGHES_ID);
    expect((await intake("New Jersey Devils lines:\n\nDefense:\nL. Hughes - Hamilton", earlier, 813)).row.pair_1_player_ids).toContain(LUKE_HUGHES_ID);
    expect((await intake(forward.replace("JHughes", "Jack Hughes"), earlier, 814)).row.line_1_player_ids).toContain(JACK_HUGHES_ID);
    expect((await intake("New Jersey Devils update: Hughes may return tomorrow.", earlier, 815)).source.matchedPlayerIds).not.toContain(JACK_HUGHES_ID);

    const prepared = (await api({ action: "preview", mode: "save", scope: "pending", queueId: basis.row.id, spelling: "jhughes", playerId: JACK_HUGHES_ID })).preview;
    expect(prepared.reusable, JSON.stringify(prepared.targets)).toMatchObject({ alias: "JHughes", teamId: 1, positionGroup: "F", playerId: JACK_HUGHES_ID });
    const saved = await confirm(prepared);
    expect(await confirm(prepared)).toMatchObject({ decisionId: saved.decisionId, reused: true });
    expect((await pool.query("select normalized_alias,player_id,rule->>'positionGroup' position from player_alias_rule_versions")).rows)
      .toEqual([{ normalized_alias: "jhughes", player_id: String(JACK_HUGHES_ID), position: "F" }]);
    expect((await pool.query("select status from lineup_unresolved_player_names where id=$1", [pending.row.id])).rows[0].status).toBe("pending");

    const earlierPreview = (await api({ action: "preview", mode: "mention", scope: "pending", queueId: pending.row.id, playerId: JACK_HUGHES_ID })).preview;
    expect(earlierPreview.targets).toMatchObject([{ classification: "eligible", queueId: pending.row.id }]);
    const corrected = await confirm(earlierPreview);
    expect(await runAliasDecisionJob(db)).toMatchObject({ decisionId: corrected.decisionId, verifiedClears: 1 });
    expect((await pool.query("select status,resolved_player_id from lineup_unresolved_player_names where id=$1", [pending.row.id])).rows[0])
      .toEqual({ status: "resolved", resolved_player_id: JACK_HUGHES_ID });
    const served = (await fetchNewsFeedItems({ supabase: db, status: "published" })).find(card => card.id === news.cardId)!;
    expect(served.players).toMatchObject([{ player_id: JACK_HUGHES_ID, player_name: "Jack Hughes" }]);
    expect(served.blurb).toBe(earlierBody);
    expect((await intake(forward, earlier, 809)).source.metadata?.interpretation).toEqual(asOf.source.metadata?.interpretation);

    const later = await originalClock(`select to_char((date_trunc('milliseconds',effective_at)+interval '1 millisecond') at time zone 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') clock from player_alias_rule_versions`);
    const laterOriginal = await intake(forward, later, 816);
    expect(laterOriginal.id).not.toBe(basis.capture.tweet_id);
    expect(laterOriginal.row.line_1_player_ids).toEqual([8478414, JACK_HUGHES_ID, 8480009]);
    expect((laterOriginal.source.metadata?.interpretation as TweetInterpretation).units[0]?.players.map(player => player.playerId))
      .toEqual([8480009, JACK_HUGHES_ID, 8478414]);
    expect(intakes.find(read => read.requested === later)?.rules).toMatchObject([{ alias: "JHughes", player_id: JACK_HUGHES_ID, position_group: "F" }]);
    expect(collectUnresolvedNamesFromLineRows([laterOriginal.row])).toEqual([]);
    expect(await persistUnresolvedPlayerNames({ supabase: db, rows: [laterOriginal.row] })).toBe(0);
    expect((await pool.query("select id from lineup_unresolved_player_names where tweet_id=$1", [laterOriginal.id])).rowCount).toBe(0);
    expect((await intake("New Jersey Devils lines:\n\nDefense:\nJHughes - Hamilton", later, 817)).row.pair_1_player_ids ?? []).not.toContain(JACK_HUGHES_ID);
    expect((await intake("JHughes may return tomorrow.", later, 818)).source.matchedPlayerIds).not.toContain(JACK_HUGHES_ID);

    const trade = new Date(Date.parse(later) + 1).toISOString();
    await pool.query('update rosters set ended_at=$1,is_current=false where "playerId"=$2 and "teamId"=1', [trade, JACK_HUGHES_ID]);
    await addRosters([{ playerId: JACK_HUGHES_ID, teamId: 8, seasonId: season, created_at: trade, ended_at: null, is_current: true }]);
    expect((await intake(forward, trade, 819)).row.line_1_player_ids ?? []).not.toContain(JACK_HUGHES_ID);
    // Restore this synthetic control's roster before testing retirement independently of the trade.
    await pool.query('delete from rosters where "playerId"=$1 and "teamId"=8', [JACK_HUGHES_ID]);
    await pool.query('update rosters set ended_at=null,is_current=true where "playerId"=$1 and "teamId"=1', [JACK_HUGHES_ID]);
    const undo = (await api({ action: "preview", mode: "undo", scope: "pending", decisionId: saved.decisionId, reason: "Retire this fixture rule." })).preview;
    await confirm(undo);
    const retired = await originalClock(`select to_char((date_trunc('milliseconds',ended_at)+interval '1 millisecond') at time zone 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') clock from player_alias_rule_versions`);
    expect((await intake(forward, retired, 820)).row.line_1_player_ids ?? []).not.toContain(JACK_HUGHES_ID);
    expect(intakes.find(read => read.requested === retired)?.rules).toEqual([]);
    expect((await intake(forward, later, 816)).row.line_1_player_ids).toEqual(laterOriginal.row.line_1_player_ids);
    expect((await intake(forward, earlier, 809)).source.metadata?.interpretation).toEqual(asOf.source.metadata?.interpretation);
  }, 30_000);
});
