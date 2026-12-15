// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const mocks = vi.hoisted(() => ({ roster: vi.fn(), send: vi.fn(), lookup: vi.fn(), importIdentity: vi.fn(), verifyReviewToken: vi.fn(), admin: vi.fn(), reviewClient: null as any, directory: vi.fn() }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: any) => (req: any, res: any) => { mocks.admin(); return handler(req, res); },
  invokedByCron: (header: string) => Boolean(process.env.CRON_SECRET) && header === `Bearer ${process.env.CRON_SECRET}` }));
vi.mock("lib/supabase/server", () => ({ default: { from: (table: string) => mocks.reviewClient.from(table) } }));
vi.mock("lib/sources/playerAliasReviewToken", () => ({ verifyPlayerAliasReviewToken: mocks.verifyReviewToken, createPlayerAliasQueueReviewToken: () => "fixture", createPlayerAliasReviewToken: () => "fixture" }));
vi.mock("lib/sources/playerIdentity", async (importOriginal) => ({ ...await importOriginal<typeof import("lib/sources/playerIdentity")>(), fetchPlayerIdentityDirectory: mocks.directory, fetchRegisteredPlayerIdentities: async () => [] }));
vi.mock("lib/sources/lineSourceProcessing", () => ({ fetchRosterEntriesByTeam: mocks.roster }));
vi.mock("lib/sources/nhlProspectIdentity", () => ({ fetchNhlPlayerIdentity: mocks.lookup, importNhlIdentity: mocks.importIdentity }));
vi.mock("resend", () => ({ Resend: class { emails = { send: mocks.send }; } }));
import handler from "pages/api/v1/db/player-name-aliases";
import sendDigest from "pages/api/v1/db/send-player-name-alias-review";
import { resolvePlayerIdentity } from "lib/sources/playerIdentity";
import { fixtureAliasOriginal } from "lib/sources/fixtures/groupedAliasIdentityFixture";

function fixture() {
  const writes: Array<{ table: string; value: any; options?: unknown }> = [];
  const reads: Array<{ table: string; columns: string }> = [];
  const unresolved: any = { id: "pending", raw_name: "Trocheck", normalized_name: "trocheck", team_id: 68, metadata: {} };
  const selectedPlayer = { id: 8476389, fullName: "Vincent Trocheck", lastName: "Trocheck" };
  const contextTables: Record<string, any[]> = {};
  const supabase = { from: (table: string) => {
    const query: any = {
      select: (columns: string) => { reads.push({ table, columns }); return query; }, eq: () => query, or: () => query, in: () => query, order: () => query,
      limit: async () => ({ data: contextTables[table] ?? [unresolved], error: null }),
      upsert: (value: unknown, options: unknown) => { writes.push({ table, value, options }); return query; },
      update: (value: unknown) => { writes.push({ table, value }); return query; },
      maybeSingle: async () => ({ data: { id: unresolved.id }, error: null }),
      single: async () => ({ error: null, data: table === "players" ? selectedPlayer
        : table === "lineup_unresolved_player_names" ? unresolved : { id: "alias" } }),
      then: (resolve: (result: unknown) => void) => Promise.resolve({ error: null, data: table === "players" ? contextTables.players ?? [{ id: 8476389, fullName: "Vincent Trocheck", lastName: "Trocheck" }, { id: 8478047, fullName: "Michael Bunting", lastName: "Bunting" }] : null }).then(resolve),
    };
    return query;
  } };
  const res: any = { statusCode: 200, body: null, status: (code: number) => { res.statusCode = code; return res; }, json: (body: unknown) => { res.body = body; return res; } };
  const req: any = { method: "POST", query: {}, supabase, body: { unresolvedId: "pending", playerId: 8476389, alias: "Trocheck" } };
  return { req, res, writes, reads, unresolved, selectedPlayer, contextTables };
}

describe("player alias and membership review", () => {
  it("keeps unknown legacy actions from writing outside an approved pending preview", async () => {
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    const { req, res, writes } = fixture();
    req.body.action = "unknown_review_action";
    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(writes).toHaveLength(0);
  });

  function advancedFixture() {
    const { req, res, writes } = fixture();
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REPLAY_POST_READY", "true");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const source = fixtureAliasOriginal("🏒 A. Sample - B. Other tapped their sticks.", "A. Sample - B. Other", 89);
    const row = { ...source.row, team_id: 6, metadata: { ...source.row.metadata, occurrenceOnly: false } };
    const reviewed = [{ id: 8499001, position: "C" }, { id: 8499002, position: "L" }];
    const rpc = vi.fn(async (name: string, args: any) => {
      if (name === "alias_review_queue_page") return { data: { items: [row], total: 1 }, error: null };
      if (name === "alias_review_read_dependency") {
        const rows = args.p_dep.table === "players" ? reviewed : [source.capture];
        return { data: { rows, total: rows.length, revision: "a".repeat(64) }, error: null };
      }
      if (name === "alias_review_record_advanced") return { data: { receiptId: "advanced-fixture", pending: true, clears: 0, aliases: 0 }, error: null };
      throw Error(`Unexpected RPC ${name}`);
    });
    req.adminUserId = "fixture-reviewer";
    req.headers = { authorization: "Bearer fixture-reviewer" };
    req.supabase.rpc = rpc;
    req.body = { action: "split", unresolvedId: row.id, expectedUpdatedAt: row.updated_at,
      parts: [{ playerId: 8499001, alias: "A. Sample" }, { playerId: 8499002, alias: "B. Other" }] };
    mocks.lookup.mockClear();
    return { req, res, rpc, row, writes };
  }
  it("binds two exact split spans and passes one transactional review without writing aliases", async () => {
    const { req, res, rpc, row, writes } = advancedFixture();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.receipt).toMatchObject({ pending: true, clears: 0, aliases: 0 });
    expect(rpc).toHaveBeenCalledWith("alias_review_record_advanced", expect.objectContaining({
      p_queue_id: row.id, p_actor: "fixture-reviewer", p_operation: "split", p_expected_updated_at: row.updated_at,
      p_payload: expect.objectContaining({ parts: [
        expect.objectContaining({ literal: "A. Sample", start: 3, end: 12, characterStart: 2, characterEnd: 11 }),
        expect.objectContaining({ literal: "B. Other", start: 15, end: 23, characterStart: 14, characterEnd: 22 }),
      ] }), p_guards: expect.arrayContaining([expect.objectContaining({ table: "line_source_snapshots" }), expect.objectContaining({ table: "players" })]),
    }));
    expect(writes).toEqual([]);
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
  it("rejects guessed split names, stale revisions and unverified actors before any advanced write", async () => {
    const { req, res, rpc, writes } = advancedFixture();
    req.body.parts[1].alias = "Not printed";
    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toContain("does not identify one exact span");
    req.body.expectedUpdatedAt = "2026-12-05T17:00:00.000001Z";
    await handler(req, res);
    expect(res.body.message).toContain("selected mention changed");
    delete req.adminUserId;
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(rpc.mock.calls.some(([name]) => name === "alias_review_record_advanced")).toBe(false);
    expect(writes).toEqual([]);
  });
  it("records camp evidence alone and imports only the server-verified official profile", async () => {
    const { req, res, rpc, row, writes } = advancedFixture();
    req.body = { action: "advanced_membership", playerId: 8499001, unresolvedId: row.id, expectedUpdatedAt: row.updated_at,
      membershipSourceUrl: "https://nhl.com.invalid/camp" };
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    req.body.membershipSourceUrl = "https://www.nhl.com/bruins/news/camp";
    await handler(req, res);
    expect(res.body.success).toBe(true);
    expect(rpc).toHaveBeenCalledWith("alias_review_record_advanced", expect.objectContaining({ p_operation: "membership",
      p_payload: expect.objectContaining({ playerId: 8499001, campUrl: req.body.membershipSourceUrl }) }));
    expect(mocks.lookup).not.toHaveBeenCalled();
    const identity = { nhlId: 8499001, fullName: "Official Sample", sourceUrl: "https://api-web.nhle.com/v1/player/8499001/landing" };
    mocks.lookup.mockResolvedValueOnce(identity);
    delete req.body.membershipSourceUrl;
    req.body.importNhlIdentity = true;
    req.body.profile = { fullName: "Untrusted" };
    await handler(req, res);
    expect(res.body.success).toBe(true);
    expect(mocks.lookup).toHaveBeenCalledWith(8499001);
    expect(rpc).toHaveBeenCalledWith("alias_review_record_advanced", expect.objectContaining({ p_operation: "import",
      p_payload: expect.objectContaining({ playerId: 8499001, profile: identity }) }));
    expect(writes).toEqual([]);
  });
  const identities = [
    { playerId: 8481559, fullName: "Jack Hughes", lastName: "Hughes", position: "C", teamId: 1 },
    { playerId: 8482684, fullName: "Luke Hughes", lastName: "Hughes", position: "D", teamId: 1 },
  ];
  function datedHughesFixture(situation = "es_defense") {
    const fixtureData = fixture();
    const text = "Mantha - Hughes - Bratt\nHughes - Pesce";
    const start = situation === "es_forward" ? text.indexOf("Hughes") : text.lastIndexOf("Hughes");
    Object.assign(fixtureData.unresolved, { raw_name: "Hughes", normalized_name: "hughes", team_id: 1, context_text: text, metadata: {
      captureKey: "gamedaylines:2026-10-06:1:fixture", situation, candidates: identities.map((player) => player.playerId), evidence: { start, end: start + 6 },
    } });
    fixtureData.contextTables.line_source_snapshots = [{ capture_key: fixtureData.unresolved.metadata.captureKey, team_id: 1, snapshot_date: "2026-10-06", tweet_posted_at: "2026-10-06T22:46:00Z", roster_revision: identities.map((player) => [player.playerId, player.fullName, player.lastName, player.teamId, player.position].join(":")).join("|") }];
    fixtureData.contextTables.rosters = identities.map((player) => ({ playerId: player.playerId, teamId: 1, seasonId: 20262027, created_at: "2026-09-19T00:00:00Z", ended_at: null, is_current: true }));
    mocks.directory.mockResolvedValue(identities);
    return fixtureData;
  }
  beforeEach(() => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true"); mocks.roster.mockResolvedValue(new Map());
    mocks.verifyReviewToken.mockReturnValue(false); mocks.admin.mockClear(); mocks.directory.mockResolvedValue([]);
  });
  afterEach(() => vi.unstubAllEnvs());
  function inferredFixture() {
    const f = datedHughesFixture();
    Object.assign(f.unresolved, { raw_name: "Hugzy", context_text: "Hugzy and Hugzy", team_id: null, status: "pending" });
    Object.assign(f.unresolved.metadata, { occurrenceOnly: true, sourcePublishedAt: "2026-10-06T22:46:00Z",
      reviewKind: "fuzzy", evidence: { start: 10, end: 15, text: "Hugzy" } });
    f.contextTables.rosters[1].created_at = "2026-10-07T00:00:00Z";
    return f;
  }
  it("shows a fuzzy candidate across teams only with dated membership and records a manual occurrence assignment", async () => {
    const { req, res, writes, selectedPlayer } = inferredFixture();
    req.method = "GET";
    await handler(req, res);
    const review = res.body.unresolvedNames[0].review;
    expect(review.candidates.map((p: any) => [p.id, p.team_id])).toEqual([[8481559, 1]]);
    expect(review.preferredPlayerId).toBeNull();
    expect(writes).toEqual([]);
    req.method = "POST";
    Object.assign(selectedPlayer, { id: 8481559, fullName: "Jack Hughes" });
    req.body = { unresolvedId: "pending", action: "assign_occurrence", playerId: selectedPlayer.id };
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ table: "lineup_unresolved_player_names", value: { status: "resolved", resolved_player_id: selectedPlayer.id,
      resolved_alias_id: null, metadata: { resolutionScope: "occurrence", occurrenceOnly: true, evidence: { start: 10, end: 15 } } } });
  });
  it("keeps a date-only legacy prompt reviewable while requiring an instant for an inferred occurrence", async () => {
    const f = datedHughesFixture();
    f.contextTables.line_source_snapshots = [];
    f.req.method = "GET";
    await handler(f.req, f.res);
    expect(f.res.body.unresolvedNames[0].review).toMatchObject({ sourcePublishedAt: "2026-10-06", sourceDate: "2026-10-06" });
    expect(f.res.body.unresolvedNames[0].review.candidates).toHaveLength(2);
    Object.assign(f.unresolved.metadata, { occurrenceOnly: true, sourcePublishedAt: "2026-10-06" });
    await handler(f.req, f.res);
    expect(f.res.body.unresolvedNames[0].review).toMatchObject({ sourcePublishedAt: null, candidates: [] });
  });
  it.each(["rosters", "tweet_player_memberships"])("checks both interval edges to a microsecond before assigning from %s", async table => {
    const f = inferredFixture();
    const start = "2026-10-06T22:46:00.123002Z", end = "2026-10-06T22:46:00.123004Z";
    f.contextTables.rosters = [];
    f.contextTables.tweet_player_memberships = [];
    f.contextTables[table] = table === "rosters"
      ? [{ playerId: 8481559, teamId: 1, seasonId: 20262027, created_at: start, ended_at: end, is_current: false }]
      : [{ player_id: 8481559, team_id: 1, season_id: 20262027, verified_at: start, expires_at: end, membership_kind: "roster" }];
    f.req.body = { unresolvedId: "pending", action: "assign_occurrence", playerId: 8481559 };
    for (const [time, supported] of [["2026-10-06T22:46:00.123001Z", false], [end, false], ["2026-10-06T22:46:00.123003Z", true]] as const) {
      f.unresolved.metadata.sourcePublishedAt = time;
      f.res.statusCode = 200;
      await handler(f.req, f.res);
      expect(f.res.statusCode).toBe(supported ? 200 : 409);
      expect(f.writes).toHaveLength(supported ? 1 : 0);
    }
    expect(f.writes[0].value.metadata).toMatchObject({ reviewedTeamId: 1, reviewedSourcePublishedAt: "2026-10-06T22:46:00.123003Z" });
  });
  it.each([false, true])("holds camp-only membership and cross-team camp overlap (has roster=%s)", async hasRoster => {
    const f = inferredFixture();
    if (!hasRoster) f.contextTables.rosters = [];
    f.contextTables.tweet_player_memberships = [{ player_id: 8481559, team_id: 29, season_id: 20262027,
      verified_at: "2026-10-06T22:45:00Z", expires_at: null, membership_kind: "camp" }];
    f.req.body = { unresolvedId: "pending", action: "assign_occurrence", playerId: 8481559 };
    await handler(f.req, f.res);
    expect(f.res.statusCode).toBe(409);
    expect(f.writes).toEqual([]);
  });
  it.each([
    ["2026-07-01T03:59:59.999999Z", "2026-06-30", 20252026],
    ["2026-07-01T04:00:00.000000Z", "2026-07-01", 20262027],
  ])("validates the occurrence against the Eastern season at %s", async (published, date, season) => {
    const f = inferredFixture();
    f.unresolved.metadata.sourcePublishedAt = published;
    f.contextTables.rosters = [20252026, 20262027].map((seasonId, i) => ({
      playerId: 8481559, teamId: i + 1, seasonId, created_at: "2026-06-28T00:00:00Z", is_current: true, ended_at: null,
    }));
    f.req.method = "GET";
    await handler(f.req, f.res);
    expect(f.res.body.unresolvedNames[0].review).toMatchObject({ sourceDate: date, seasonId: season,
      candidates: [{ id: 8481559, team_id: season === 20252026 ? 1 : 2 }] });
    expect(f.writes).toEqual([]);
  });
  it.each(["resolve", "split", "future", "missing_clock", "conflict", "invalid_offsets", "unlisted", "wrong_team", "resolved"])("keeps %s inferred review pending without collateral writes", async kind => {
    const { req, res, writes, unresolved, contextTables } = inferredFixture();
    if (kind === "missing_clock") unresolved.metadata.sourcePublishedAt = null;
    if (kind === "conflict") contextTables.rosters.push({ ...contextTables.rosters[0], teamId: 54 });
    if (kind === "invalid_offsets") unresolved.metadata.evidence.end--;
    if (kind === "wrong_team") unresolved.team_id = 29;
    if (kind === "resolved") unresolved.status = "resolved";
    req.body = { unresolvedId: "pending", action: ["resolve", "split"].includes(kind) ? kind : "assign_occurrence",
      importNhlIdentity: kind === "resolve", playerId: kind === "future" ? 8482684 : kind === "unlisted" ? 1234 : 8481559,
      parts: identities.map(player => ({ playerId: player.playerId, alias: player.fullName })) };
    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(writes).toEqual([]);
    expect(mocks.importIdentity).not.toHaveBeenCalled();
  });
  it("saves identity without inventing a transfer and keeps missing membership pending", async () => {
    const { req, res, writes } = fixture();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(writes.find((write) => write.table === "lineup_unresolved_player_names")?.value).toMatchObject({ status: "pending", metadata: { reviewKind: "missing_membership", identityResolved: true } });
    expect(writes.some((write) => write.table === "players" || write.table === "rosters" || write.table === "tweet_player_memberships")).toBe(false);
    expect(writes.find((write) => write.table === "tweet_pipeline_jobs")?.value).toMatchObject({ status: "pending", payload: { teamId: 68, playerId: 8476389, afterId: null } });
    expect(res.body.message).toContain("remains pending");
  });
  it("resolves a supported identity and schedules bounded replay", async () => {
    mocks.roster.mockResolvedValue(new Map([[68, [{ playerId: 8476389 }]]]));
    const { req, res, writes } = fixture();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(writes.find((write) => write.table === "lineup_unresolved_player_names")?.value.status).toBe("resolved");
    expect(writes.find((write) => write.table === "tweet_pipeline_jobs")).toMatchObject({
      options: { onConflict: "job_key" },
      value: { job_key: "alias-replay:pending", status: "pending", attempts: 0, lease_expires_at: null, payload: { normalizedName: "trocheck", teamId: 68, playerId: 8476389, alias: "Trocheck", afterId: null } },
    });
  });
  it("returns saved identity receipts in queue reads", async () => {
    const { req, res, reads, unresolved, writes } = fixture();
    unresolved.resolved_player_id = 8476389; unresolved.resolved_alias_id = "saved-alias";
    unresolved.metadata = { identityResolved: true, reviewKind: "missing_membership", savedAlias: "Troch" };
    req.method = "GET";
    await handler(req, res);
    expect(reads.find((read) => read.table === "lineup_unresolved_player_names")?.columns).toContain("resolved_player_id, resolved_alias_id");
    expect(res.body.unresolvedNames[0]).toMatchObject({ resolved_player_id: 8476389, resolved_alias_id: "saved-alias", metadata: { identityResolved: true } });
    expect(writes).toEqual([]);
  });
  it.each([{ supported: [] }, { supported: [8476389] }, { supported: [8476389, 8478047] }])("checks membership for both split identities: $supported", async ({ supported }) => {
    mocks.roster.mockResolvedValue(new Map([[68, supported.map((playerId) => ({ playerId }))]]));
    const { req, res, writes, unresolved } = fixture();
    unresolved.raw_name = "Troch  Bunts";
    req.body = { unresolvedId: "pending", action: "split", parts: [{ alias: " Troch ", playerId: 8476389 }, { alias: "Bunts", playerId: 8478047 }] };
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(writes.find((write) => write.table === "lineup_player_name_aliases")).toMatchObject({
      options: { onConflict: "normalized_alias,player_id" },
      value: [{ alias: "Troch", player_id: 8476389, team_id: 68 }, { alias: "Bunts", player_id: 8478047, team_id: 68 }],
    });
    expect(writes.find((write) => write.table === "lineup_unresolved_player_names")?.value).toMatchObject({
      status: supported.length === 2 ? "resolved" : "pending", resolved_alias_id: null,
      metadata: { identityResolved: true, splitPlayerIds: [8476389, 8478047], splitAliases: ["Troch", "Bunts"], reviewKind: supported.length === 2 ? "invalid_extraction" : "missing_membership" },
    });
    expect(writes.some((write) => ["tweet_pipeline_jobs", "players", "rosters", "tweet_player_memberships"].includes(write.table))).toBe(false);
    expect(res.body.message).toContain("does not confirm a lineup or defense pairing");
    expect(res.body.message.includes("Membership still needs review")).toBe(supported.length !== 2);
  });
  it("rejects duplicate split player IDs before writing", async () => {
    const { req, res, writes } = fixture();
    req.body = { unresolvedId: "pending", action: "split", parts: [{ alias: "Troch", playerId: 8476389 }, { alias: "Bunts", playerId: 8476389 }] };
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe("Choose two different players.");
    expect(writes).toEqual([]);
  });
  it.each([0, -1, 1.5, "invalid"])("rejects invalid split IDs before writing: %s", async (playerId) => {
    const { req, res, writes } = fixture();
    req.body = { unresolvedId: "pending", action: "split", parts: [{ alias: "Troch", playerId }, { alias: "Bunts", playerId: 8478047 }] };
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(writes).toEqual([]);
  });
  it("requires signed-in authority for a split even with an exact mention link", async () => {
    const { req, res, writes } = fixture();
    mocks.reviewClient = req.supabase;
    delete req.supabase;
    mocks.verifyReviewToken.mockImplementation(({ token, unresolvedId }) => token === "review-fixture" && unresolvedId === "pending");
    req.body = { unresolvedId: "pending", action: "split", reviewToken: "review-fixture", parts: [{ alias: "Troch", playerId: 8476389 }, { alias: "Bunts", playerId: 8478047 }] };
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(mocks.admin).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
  it.each(["assign_occurrence", "ignore"])("guards a feature-off row-link %s against the displayed revision", async action => {
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "false");
    const { req, res, unresolved } = fixture();
    const shown = "2026-12-01T12:00:00.000001Z";
    const changed = "2026-12-01T12:00:00.000002Z";
    Object.assign(unresolved, { status: "pending", updated_at: changed, context_text: "Trocheck returns." });
    req.headers = {};
    req.body = { unresolvedId: unresolved.id, action, reviewToken: "review-fixture", playerId: 8476389 };
    mocks.verifyReviewToken.mockImplementation(({ token, unresolvedId, exactRowOnly }) =>
      token === "review-fixture" && unresolvedId === unresolved.id && exactRowOnly);
    let affected = 0;
    const writtenFilters: Array<Record<string, string>> = [];
    const fixtureClient = req.supabase;
    mocks.reviewClient = { from: (table: string) => {
      const query = fixtureClient.from(table);
      if (table !== "lineup_unresolved_player_names") return query;
      query.update = (changes: Record<string, unknown>) => {
        const filters: Record<string, string> = {};
        const update = {
          eq(key: string, value: string) { filters[key] = value; return update; },
          select() { return update; },
          async maybeSingle() {
            writtenFilters.push(filters);
            const matches = Object.entries(filters).every(([key, value]) => unresolved[key] === value);
            if (matches) { Object.assign(unresolved, changes); affected++; }
            return { data: matches ? { id: unresolved.id } : null, error: null };
          }
        };
        return update;
      };
      return query;
    } };

    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(writtenFilters).toEqual([]);

    req.body.expectedUpdatedAt = shown;
    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(writtenFilters).toEqual([{ id: unresolved.id, status: "pending", updated_at: shown }]);
    expect(affected).toBe(0);

    req.body.expectedUpdatedAt = changed;
    res.statusCode = 200;
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(affected).toBe(1);
    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(affected).toBe(1);
  });

  it("clears old split metadata when explicitly reassigned to one identity", async () => {
    const { req, res, writes, unresolved } = fixture();
    unresolved.metadata = { splitPlayerIds: [8476389, 8478047], splitAliases: ["Troch", "Bunts"], reason: "invalid_extraction" };
    await handler(req, res);
    const metadata = writes.find((write) => write.table === "lineup_unresolved_player_names")?.value.metadata;
    expect(metadata).toMatchObject({ identityResolved: true, savedAlias: "Trocheck" });
    expect(metadata.splitPlayerIds).toBeUndefined();
    expect(metadata.splitAliases).toBeUndefined();
  });
  it.each(["es_forward", "es_defense"])("returns a review-only preference using captured position and dated team records for %s", async (situation) => {
    const { req, res, writes } = datedHughesFixture(situation);
    mocks.directory.mockResolvedValue(identities.map((player) => ({ ...player, position: "G", teamId: 30 })));
    req.method = "GET";
    await handler(req, res);
    expect(res.body.unresolvedNames[0].review).toMatchObject({ sourceDate: "2026-10-06", seasonId: 20262027, teamId: 1, preferredPlayerId: situation === "es_forward" ? 8481559 : 8482684, ambiguousSurname: true });
    expect(res.body.unresolvedNames[0].review.candidates.map((player: any) => player.id)).toEqual([8481559, 8482684]);
    expect(writes).toEqual([]);
  });
  it.each(["created_later", "ended_earlier", "conflicting_team", "missing_time", "missing_capture_position"])("does not substitute current-world membership or position for %s source evidence", async (kind) => {
    const { req, res, contextTables, unresolved } = datedHughesFixture("es_forward");
    if (kind === "created_later") contextTables.rosters[0].created_at = "2026-10-07T00:00:00Z";
    if (kind === "ended_earlier") contextTables.rosters[0].ended_at = "2026-10-05T00:00:00Z";
    if (kind === "conflicting_team") contextTables.rosters.push({ ...contextTables.rosters[0], teamId: 30 });
    if (kind === "missing_time") { contextTables.line_source_snapshots = []; delete unresolved.metadata.captureKey; }
    if (kind === "missing_capture_position") contextTables.line_source_snapshots[0].roster_revision = null;
    req.method = "GET";
    await handler(req, res);
    expect(res.body.unresolvedNames[0].review.preferredPlayerId).toBeNull();
  });
  it("assigns only the selected Hughes occurrence without learning a surname alias or scheduling replay", async () => {
    const { req, res, writes, selectedPlayer } = datedHughesFixture();
    Object.assign(selectedPlayer, { id: 8482684, fullName: "Luke Hughes", lastName: "Hughes" });
    req.body = { unresolvedId: "pending", action: "assign_occurrence", playerId: 8482684 };
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ table: "lineup_unresolved_player_names", value: { status: "resolved", resolved_player_id: 8482684, resolved_alias_id: null, metadata: { resolutionScope: "occurrence", identityResolved: true } } });
    expect(res.body.message).toContain("No surname alias was learned");
  });
  it("keeps a source-team mismatch pending even when current player identity is known", async () => {
    const { req, res, writes, selectedPlayer, unresolved } = datedHughesFixture();
    unresolved.team_id = 12;
    Object.assign(selectedPlayer, { id: 8482684, fullName: "Luke Hughes", lastName: "Hughes" });
    req.body = { unresolvedId: "pending", action: "assign_occurrence", playerId: 8482684 };
    await handler(req, res);
    expect(writes[0]).toMatchObject({ table: "lineup_unresolved_player_names", value: { status: "pending", metadata: { reviewKind: "missing_membership" } } });
  });
  it("rejects a blanket Hughes alias before writes and rejects occurrence assignment when its target is ambiguous", async () => {
    const { req, res, writes, selectedPlayer, unresolved } = datedHughesFixture();
    Object.assign(selectedPlayer, { id: 8482684, fullName: "Luke Hughes", lastName: "Hughes" });
    req.body = { unresolvedId: "pending", playerId: 8482684, alias: "Hughes", membershipSourceUrl: "https://www.nhl.com/devils/camp" };
    await handler(req, res);
    expect(res.statusCode).toBe(409); expect(writes).toEqual([]);
    unresolved.metadata = {};
    req.body.action = "assign_occurrence";
    await handler(req, res);
    expect(res.statusCode).toBe(409); expect(writes).toEqual([]);
  });
  it("saves a surname alias that is unique within its team and position group, and refuses it otherwise", async () => {
    const saveLuke = async (positionGroup: string | undefined, position = "D") => {
      const fixtureData = datedHughesFixture();
      Object.assign(fixtureData.selectedPlayer, { id: 8482684, fullName: "Luke Hughes", lastName: "Hughes", position });
      mocks.roster.mockResolvedValue(new Map([[1, [{ playerId: 8482684 }]]]));
      fixtureData.req.body = { unresolvedId: "pending", playerId: 8482684, alias: "Hughes", ...(positionGroup ? { positionGroup } : {}) };
      await handler(fixtureData.req, fixtureData.res);
      return fixtureData;
    };
    const scoped = await saveLuke("D");
    expect(scoped.res.statusCode).toBe(200);
    expect(scoped.writes.find((write) => write.table === "lineup_player_name_aliases")?.value).toMatchObject({ alias: "Hughes", player_id: 8482684, team_id: 1, position_group: "D" });
    // No group: Jack shares the surname on the same team.
    const blanket = await saveLuke(undefined);
    expect(blanket.res.statusCode).toBe(409); expect(blanket.writes).toEqual([]);
    // A group that contradicts the player's position, or is not F/D/G, is refused before writes.
    for (const group of ["F", "X"]) {
      const invalid = await saveLuke(group);
      expect(invalid.res.statusCode).toBe(400); expect(invalid.writes).toEqual([]);
    }
    // Two D namesakes on one team stay refused even with a group.
    const fixtureData = datedHughesFixture();
    mocks.directory.mockResolvedValue([...identities, { playerId: 9, fullName: "Lane Hughes", lastName: "Hughes", position: "D", teamId: 1 }]);
    Object.assign(fixtureData.selectedPlayer, { id: 8482684, fullName: "Luke Hughes", lastName: "Hughes", position: "D" });
    fixtureData.req.body = { unresolvedId: "pending", playerId: 8482684, alias: "Hughes", positionGroup: "D" };
    await handler(fixtureData.req, fixtureData.res);
    expect(fixtureData.res.statusCode).toBe(409); expect(fixtureData.writes).toEqual([]);
  });
  it("allows a team-scoped surname alias when the namesake plays for another team", async () => {
    const { req, res, writes, selectedPlayer, unresolved } = datedHughesFixture();
    mocks.directory.mockResolvedValue([identities[0]!, { ...identities[1]!, teamId: 2 }]);
    Object.assign(unresolved.metadata, { candidates: [identities[0]!.playerId] });
    Object.assign(selectedPlayer, { id: 8481559, fullName: "Jack Hughes", lastName: "Hughes", position: "C" });
    mocks.roster.mockResolvedValue(new Map([[1, [{ playerId: 8481559 }]]]));
    req.body = { unresolvedId: "pending", playerId: 8481559, alias: "Hughes" };
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(writes.find((write) => write.table === "lineup_player_name_aliases")?.value).toMatchObject({ team_id: 1, position_group: null });
  });
  it("also rejects blanket shared-surname aliases in the split flow", async () => {
    const { req, res, writes, contextTables } = datedHughesFixture();
    contextTables.players = identities.map((player) => ({ id: player.playerId, fullName: player.fullName, lastName: player.lastName }));
    req.body = { unresolvedId: "pending", action: "split", parts: [{ alias: "Hughes", playerId: 8481559 }, { alias: "L. Hughes", playerId: 8482684 }] };
    await handler(req, res);
    expect(res.statusCode).toBe(409); expect(writes).toEqual([]);
    expect(res.body.message).toContain("Use initials or full names");
  });
  it.each(["Hughes.", ".HUGHES", "hUgHeS", "Húghes", "Hughes‐", "Hughes–", "Hughes−", " HUGHES.\u00a0"])("blocks the resolver-equivalent surname variant before normal or split writes: %s", async (alias) => {
    const { req, res, writes, selectedPlayer, contextTables } = datedHughesFixture();
    Object.assign(selectedPlayer, { id: 8482684, fullName: "Luke Hughes", lastName: "Hughes" });
    req.body = { unresolvedId: "pending", playerId: 8482684, alias };
    await handler(req, res);
    expect(res.statusCode).toBe(409); expect(writes).toEqual([]);
    contextTables.players = identities.map((player) => ({ id: player.playerId, fullName: player.fullName, lastName: player.lastName }));
    req.body = { unresolvedId: "pending", action: "split", parts: [{ alias, playerId: 8482684 }, { alias: "J. Hughes", playerId: 8481559 }] };
    await handler(req, res);
    expect(res.statusCode).toBe(409); expect(writes).toEqual([]);
  });
  it.each(["L. Hughes", "Luke Hughes"])("retains safe initial/full-name storage and normal replay without resolving bare Hughes: %s", async (alias) => {
    const { req, res, writes, selectedPlayer } = datedHughesFixture();
    Object.assign(selectedPlayer, { id: 8482684, fullName: "Luke Hughes", lastName: "Hughes" });
    mocks.roster.mockResolvedValue(new Map([[1, [{ playerId: 8482684 }]]]));
    req.body = { unresolvedId: "pending", playerId: 8482684, alias };
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(writes.find((write) => write.table === "lineup_player_name_aliases")?.value).toMatchObject({ alias, normalized_alias: alias.toLowerCase(), player_id: 8482684 });
    expect(writes.find((write) => write.table === "tweet_pipeline_jobs")?.value).toMatchObject({ job_key: "alias-replay:pending", payload: { playerId: 8482684, alias } });
    const players = identities.map((player) => ({ ...player, aliases: player.playerId === 8482684 ? [alias] : [] }));
    expect(resolvePlayerIdentity("Hughes", players)).toMatchObject({ status: "ambiguous" });
    expect(resolvePlayerIdentity(alias, players)).toMatchObject({ status: "matched", player: { playerId: 8482684 } });
  });
  it("uses the same resolver normalization for Unicode apostrophes and displayed punctuated ambiguity", async () => {
    const { req, res, writes, selectedPlayer, unresolved, contextTables } = datedHughesFixture();
    Object.assign(selectedPlayer, { id: 1, fullName: "Logan O'Connor", lastName: "O'Connor" });
    mocks.directory.mockResolvedValue([{ playerId: 1, fullName: "Logan O'Connor", lastName: "O'Connor" }, { playerId: 2, fullName: "Drew O'Connor", lastName: "O'Connor" }]);
    req.body = { unresolvedId: "pending", playerId: 1, alias: "O’Connor" };
    await handler(req, res);
    expect(res.statusCode).toBe(409); expect(writes).toEqual([]);
    mocks.directory.mockResolvedValue(identities);
    unresolved.raw_name = "Hughes."; unresolved.context_text = "Hughes."; unresolved.metadata.evidence = { start: 0, end: 7 };
    contextTables.line_source_snapshots = []; req.method = "GET";
    await handler(req, res);
    expect(res.body.unresolvedNames[0].review.ambiguousSurname).toBe(true);
    expect(writes).toEqual([]);
  });
  it.each(["B. Tkachuk", "Tkachuk"])("prefers Brady from the retained B. initial when both brothers have dated team support: %s", async (raw_name) => {
    const { req, res, unresolved, contextTables, writes } = datedHughesFixture("es_forward");
    const tkachuks = [{ playerId: 8480801, fullName: "Brady Tkachuk", lastName: "Tkachuk", position: "L", teamId: 13 }, { playerId: 8479314, fullName: "Matthew Tkachuk", lastName: "Tkachuk", position: "L", teamId: 13 }];
    mocks.directory.mockResolvedValue(tkachuks);
    Object.assign(unresolved, { raw_name, team_id: 13, context_text: "B. Tkachuk - Eller - Reinhart\nVerhaeghe - Bennett - M. Tkachuk", metadata: { captureKey: "gamedaylines:2026-10-10:13:fixture", situation: "es_forward", evidence: { start: raw_name === "Tkachuk" ? 3 : 0, end: 10 } } });
    contextTables.line_source_snapshots = [{ capture_key: unresolved.metadata.captureKey, team_id: 13, tweet_posted_at: "2026-10-10T20:00:00Z", roster_revision: tkachuks.map((player) => [player.playerId, player.fullName, player.lastName, player.teamId, player.position].join(":")).join("|") }];
    contextTables.rosters = tkachuks.map((player) => ({ playerId: player.playerId, teamId: 13, seasonId: 20262027, created_at: "2026-09-19T00:00:00Z", ended_at: null, is_current: true }));
    req.method = "GET";
    await handler(req, res);
    expect(res.body.unresolvedNames[0].review).toMatchObject({ preferredPlayerId: 8480801, ambiguousSurname: false });
    expect(writes).toEqual([]);
  });
  it("records explicitly reviewed camp evidence separately from historical rosters", async () => {
    const { req, res, writes } = fixture();
    req.body.membershipSourceUrl = "https://www.nhl.com/utah/news/camp-roster";
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(writes.find((write) => write.table === "tweet_player_memberships")?.value).toMatchObject({ team_id: 68, player_id: 8476389, membership_kind: "camp", source_url: req.body.membershipSourceUrl });
    expect(writes.some((write) => write.table === "rosters")).toBe(false);
  });
  it("rejects unsupported membership evidence before making changes", async () => {
    const { req, res, writes } = fixture();
    req.body.membershipSourceUrl = "https://nhl.com.untrusted.invalid/camp";
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(writes).toEqual([]);
  });
  function digestFixture() {
    vi.stubEnv("PLAYER_ALIAS_DAILY_DIGEST_ENABLED", "true");
    vi.stubEnv("PLAYER_ALIAS_REVIEW_EMAIL", " Review <Review@Example.invalid> ;review@example.invalid");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://example.invalid");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    mocks.send.mockReset().mockResolvedValue({ data: { id: "email-fixture" }, error: null });
    const { req, res } = fixture();
    req.method = "GET";
    req.headers = {};
    res.setHeader = vi.fn();
    const batch = { id: "batch-one", total: 28, cases: [{ name: "<Trocheck>", team: "UTA", occurrences: 3, actions: ["verify_membership"] }] };
    let state = "new";
    const rpc = vi.fn(async (name: string, _params: any) => {
      if (name === "confirm_player_alias_digest") {
        state = "confirmed";
        return { data: null, error: null };
      }
      if (state === "confirmed") return { data: { status: "day_closed" }, error: null };
      if (state === "claimed") return { data: { status: "unconfirmed", id: batch.id }, error: null };
      state = "claimed";
      return { data: { ...batch, status: "claimed" }, error: null };
    });
    req.supabase = { rpc };
    return { req, res, rpc };
  }
  function legacyDigestFixture(ledger: "uninstalled" | "active" | "claimed" | "unavailable" = "uninstalled") {
    const { req, res, rpc } = digestFixture();
    vi.stubEnv("PLAYER_ALIAS_DAILY_DIGEST_ENABLED", undefined);
    vi.stubEnv("PLAYER_ALIAS_REVIEW_EMAIL", "review@example.invalid");
    vi.stubEnv("CRON_SECRET", "legacy-mail-fixture");
    const pending = { id: "legacy-row", raw_name: "Example Skater", team_abbreviation: "UTA", tweet_id: "123", metadata: {} as Record<string, string> };
    const updates: Array<{ table: string; value: Record<string, any> }> = [];
    let digestUnfinished = false;
    let pendingRows = [pending];
    const legacyClaims = vi.fn(async (params: { p_key: string }) => {
      if (params.p_key.startsWith("alias-digest:")) digestUnfinished = true;
      return { data: true, error: null };
    });
    req.method = "POST";
    req.headers.authorization = "Bearer legacy-mail-fixture";
    req.body = undefined;
    req.supabase = { rpc: (name: string, params: any) => name === "claim_tweet_pipeline_job" ? legacyClaims(params) : rpc(name, params),
      from: (table: string) => {
        let claimedOnly = false;
        const query: any = { select: () => query, eq: (key: string, value: string) => {
          if (table === "tweet_pipeline_jobs" && key === "job_key" && value.startsWith("alias-digest:") && updates.at(-1)?.value.status === "complete") digestUnfinished = false;
          return query;
        }, is: () => query, order: () => query, like: () => query,
          neq: () => { claimedOnly = true; return query; },
          update: (value: Record<string, any>) => {
            updates.push({ table, value });
            if (table === "lineup_unresolved_player_names") pending.metadata = value.metadata;
            return query;
          },
          limit: async () => {
            if (table === "lineup_unresolved_player_names") return { data: pendingRows.filter(row => !row.metadata.aliasReviewNotifiedAt), error: null };
            if (table === "tweet_pipeline_jobs") return { data: digestUnfinished ? [{ job_key: "alias-digest:held" }] : [], error: null };
            if (ledger === "uninstalled") return { data: null, error: { code: "42P01" } };
            if (ledger === "unavailable") return { data: null, error: { code: "42501" } };
            return { data: (ledger === "claimed") === claimedOnly ? [{ id: "daily-ledger" }] : [], error: null };
          },
          then: (resolve: (value: unknown) => void) => Promise.resolve({ error: null }).then(resolve),
        };
        return query;
      },
    };
    return { req, res, rpc, legacyClaims, updates,
      addPending: () => { pendingRows = [...pendingRows, { ...pending, id: "new-row", metadata: {} }]; } };
  }

  it("keeps legacy bodyless notification POST and its receipt on an installation without the daily ledger", async () => {
    const { req, res, rpc, legacyClaims, updates } = legacyDigestFixture();
    await sendDigest(req, res);
    await sendDigest(req, res);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ to: "review@example.invalid",
      html: expect.stringContaining("unresolvedId=legacy-row") }), { idempotencyKey: expect.stringMatching(/^alias-digest:/) });
    expect(legacyClaims).toHaveBeenCalledTimes(3);
    expect(updates).toContainEqual({ table: "lineup_unresolved_player_names", value: { metadata: { aliasReviewNotifiedAt: expect.any(String) } } });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a legacy POST that reaches the handler without an authenticated scheduler or administrator", async () => {
    const { req, res, legacyClaims } = legacyDigestFixture();
    req.headers = { host: "localhost" };
    req.socket = { remoteAddress: "127.0.0.1" };
    const from = vi.spyOn(req.supabase, "from");
    await sendDigest(req, res);
    expect(res.statusCode).toBe(403);
    expect(from).not.toHaveBeenCalled();
    expect(legacyClaims).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("can probe an explicit daily POST before cutover without sending legacy mail", async () => {
    const { req, res, legacyClaims } = legacyDigestFixture();
    req.body = { action: "deliver_daily_digest" };
    await sendDigest(req, res);
    expect(res.body).toMatchObject({ skipped: true });
    expect(legacyClaims).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("keeps a lost legacy provider reply quarantined as new occurrences arrive", async () => {
    const { req, res, addPending, legacyClaims } = legacyDigestFixture();
    mocks.send.mockRejectedValueOnce(new Error("Lost legacy provider reply."));
    await sendDigest(req, res);
    expect(res.statusCode).toBe(503);
    addPending();
    await sendDigest(req, res);
    expect(res.body).toMatchObject({ success: false, message: "Reconcile unconfirmed legacy alias delivery." });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(legacyClaims.mock.calls.filter(([params]) => params.p_key.startsWith("alias-digest:"))).toHaveLength(1);
  });

  it.each(["active", "claimed"] as const)("protects the %s daily ledger even when the deployed mail-mode flag is omitted", async ledger => {
    const { req, res, rpc, legacyClaims } = legacyDigestFixture(ledger);
    vi.stubEnv("CRON_SECRET", "fixture-scheduler-secret");
    req.headers.authorization = "Bearer fixture-scheduler-secret";
    await sendDigest(req, res);
    expect(res.statusCode).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(legacyClaims).not.toHaveBeenCalled();
    req.method = "GET";
    await sendDigest(req, res);
    expect(rpc).toHaveBeenCalledWith("claim_player_alias_digest", expect.anything());
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it("fails closed if daily custody cannot be read instead of delivering a legacy notification", async () => {
    const { req, res, legacyClaims } = legacyDigestFixture("unavailable");
    await expect(sendDigest(req, res)).rejects.toMatchObject({ code: "42501" });
    expect(legacyClaims).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("sends once per actual mailbox and shows grouped names with access to all occurrences", async () => {
    const { req, res, rpc } = digestFixture();
    await sendDigest(req, res);
    await sendDigest(req, res);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ to: "review@example.invalid", html: expect.stringContaining("&lt;Trocheck&gt;</td><td>UTA</td><td>3") }), { idempotencyKey: "alias-digest:batch-one" });
    expect(mocks.send.mock.calls[0][0].html).toContain("Verify team membership");
    expect(mocks.send.mock.calls[0][0].html).toContain("Showing 1 of 28 cases");
    expect(mocks.send.mock.calls[0][0].html).toContain("https://example.invalid/db/player-aliases");
    expect(mocks.send.mock.calls[0][0].html).not.toContain("reviewToken=");
    expect(rpc).toHaveBeenCalledWith("confirm_player_alias_digest", { p_batch: "batch-one", p_provider_id: "email-fixture" });
    expect(res.body.skipped).toBe(true);
  });
  it("claims distinct actual recipients separately, including when another mailbox is held", async () => {
    const { req, res, rpc } = digestFixture();
    vi.stubEnv("PLAYER_ALIAS_REVIEW_EMAIL", "first@example.invalid, SECOND@example.invalid");
    rpc.mockResolvedValueOnce({ data: { id: "held", status: "unconfirmed" }, error: null });
    await sendDigest(req, res);
    expect(rpc.mock.calls[0][1].p_recipient).not.toBe(rpc.mock.calls[1][1].p_recipient);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].to).toBe("second@example.invalid");
    expect(res.body).toMatchObject({ success: false, sent: 1, unconfirmed: ["held"] });
  });
  it("handles the explicit scheduled POST and legacy GET through the same delivery claim", async () => {
    const { req, res, rpc } = digestFixture();
    vi.stubEnv("CRON_SECRET", "fixture-scheduler-secret");
    req.method = "POST";
    req.headers.authorization = "Bearer fixture-scheduler-secret";
    req.body = { action: "deliver_daily_digest" };
    await sendDigest(req, res);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(res.body.sent).toBe(1);
    req.method = "GET";
    await sendDigest(req, res);
    expect(res.body).toMatchObject({ sent: 0, dayClosed: 1 });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["claim_player_alias_digest", "confirm_player_alias_digest", "claim_player_alias_digest"]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it("keeps old bodyless POSTs and unverified POST callers out of delivery", async () => {
    const { req, res, rpc } = digestFixture();
    vi.stubEnv("CRON_SECRET", "fixture-scheduler-secret");
    req.method = "POST";
    req.headers.authorization = "Bearer fixture-scheduler-secret";
    req.body = undefined;
    await sendDigest(req, res);
    expect(res.statusCode).toBe(400);
    req.headers.authorization = "Bearer wrong-fixture-secret";
    req.body = { action: "deliver_daily_digest" };
    await sendDigest(req, res);
    expect(res.statusCode).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    delete req.headers.authorization;
    req.adminUserId = "review-admin";
    await sendDigest(req, res);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it("makes GET read-only when the delivery cutover is explicitly configured", async () => {
    const { req, res, rpc } = digestFixture();
    vi.stubEnv("PLAYER_ALIAS_DAILY_DIGEST_POST_ONLY", "true");
    await sendDigest(req, res);
    expect(res.body).toMatchObject({ success: true, readOnly: true, method: "POST" });
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    req.method = "POST";
    req.adminUserId = "review-admin";
    req.body = { action: "deliver_daily_digest" };
    await sendDigest(req, res);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it.each(["lost provider response", "missing provider ID", "lost confirmation"])("holds a batch after %s across retries", async (failure) => {
    const { req, res, rpc } = digestFixture();
    if (failure === "lost provider response") mocks.send.mockRejectedValueOnce(new Error("Timeout"));
    if (failure === "missing provider ID") mocks.send.mockResolvedValueOnce({ data: null, error: null });
    if (failure === "lost confirmation") {
      const database = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, params) => {
        if (name === "confirm_player_alias_digest") throw new Error("Timeout");
        return database(name, params);
      });
    }
    await sendDigest(req, res);
    expect(res.statusCode).toBe(503);
    await sendDigest(req, res);
    expect(res.body.unconfirmed).toEqual(["batch-one"]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it("leaves the batch eligible until daily mail is explicitly enabled", async () => {
    const { req, res, rpc } = digestFixture();
    vi.stubEnv("PLAYER_ALIAS_DAILY_DIGEST_ENABLED", "");
    await sendDigest(req, res);
    expect(res.body.skipped).toBe(true);
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    vi.stubEnv("PLAYER_ALIAS_DAILY_DIGEST_ENABLED", "true");
    await sendDigest(req, res);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it("skips unchanged or shadow-only runs without submitting email", async () => {
    const { req, res, rpc } = digestFixture();
    rpc.mockResolvedValueOnce({ data: { status: "no_changes" }, error: null });
    await sendDigest(req, res);
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "false");
    await sendDigest(req, res);
    expect(res.body.skipped).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("looks up a missing NHL ID without writing until the reviewer saves", async () => {
    const { req, res, writes } = fixture();
    req.method = "GET"; req.query = { nhlId: "8485689" };
    mocks.lookup.mockResolvedValue({ nhlId: 8485689, fullName: "Jacob Cloutier", currentTeamId: 52 });
    await handler(req, res);
    expect(res.body.lookup.fullName).toBe("Jacob Cloutier");
    expect(writes).toEqual([]);
  });
  it("revalidates and imports an NHL identity on save, ignoring client identity details", async () => {
    const { req, res } = fixture();
    req.body.importNhlIdentity = true;
    req.body.fullName = "Client supplied name";
    mocks.lookup.mockResolvedValue({ nhlId: 8476389, fullName: "Vincent Trocheck" });
    mocks.importIdentity.mockResolvedValue({ availableToPipeline: true });
    await handler(req, res);
    expect(mocks.lookup).toHaveBeenCalledWith(8476389, true);
    expect(mocks.importIdentity).toHaveBeenCalledWith(req.supabase, { nhlId: 8476389, fullName: "Vincent Trocheck" });
    expect(res.body.success).toBe(true);
  });
  it("returns an actionable lookup error without writes", async () => {
    const { req, res, writes } = fixture();
    req.method = "GET"; req.query = { nhlId: "8485689" };
    mocks.lookup.mockRejectedValue(new Error("NHL profile unavailable"));
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe("NHL profile unavailable");
    expect(writes).toEqual([]);
  });

});
