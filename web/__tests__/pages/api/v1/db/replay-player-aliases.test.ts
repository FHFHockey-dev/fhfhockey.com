// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const mocks = vi.hoisted(() => ({ supabase: null as any, auditInsert: vi.fn(async (_row: any) => ({ error: null })),
  attribution: vi.fn(async () => ({ resolved: 0, skipped: true })) }));
vi.mock("lib/supabase/server", () => ({ default: { from: () => ({ insert: mocks.auditInsert }) } }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: any) => (req: any, res: any) => { req.supabase = mocks.supabase; return handler(req, res); },
  invokedByCron: (header: string) => Boolean(process.env.CRON_SECRET) && header === `Bearer ${process.env.CRON_SECRET}` }));
vi.mock("lib/sources/tweetAttribution", () => ({ retryTweetAttribution: mocks.attribution }));
vi.mock("lib/sources/lineSourceProcessing", () => ({ fetchRosterEntriesByTeam: async () => new Map([[30, []]]), fetchPlayerNameAliases: async () => [],
  applyPlayerNameAliasesToRosterMap: ({ rosterByTeam }: any) => rosterByTeam, sendPlayerAliasReviewEmailForQueuedNames: async () => null }));
vi.mock("lib/sources/playerIdentity", async (importOriginal) => ({ ...await importOriginal<typeof import("lib/sources/playerIdentity")>(),
  resolvePlayerIdentity: () => ({ status: "matched", player: { playerId: 8400001 } }) }));
import handler from "pages/api/v1/db/replay-player-aliases";
import * as pilotReaders from "lib/sources/aliasReview/readers";

const now = "2026-10-17T16:00:00.000Z";
// X Snowflake IDs carry their publication time, which the route uses to pick the report date.
const tweetIdAt = (iso: string) => ((BigInt(Date.parse(iso)) - BigInt("1288834974657")) << BigInt(22)).toString();
const row = (id: number, publishedAt: string) => ({ id, raw_name: "Synthetic Skater", tweet_id: tweetIdAt(publishedAt), source: "gamedaygoalies",
  status: "pending", created_at: publishedAt, metadata: { sourceKey: "gamedaygoalies" } });

function fixture({ pendingMail = 0, activeDaily = false }: { pendingMail?: number; activeDaily?: boolean } = {}) {
  const job = { job_key: "alias-replay:100", payload: { normalizedName: "synthetic skater", teamId: 30, playerId: 8400001, alias: "Synthetic", afterId: null } };
  const rows = [row(101, "2026-10-14T23:00:00.000Z"), row(102, "2026-10-17T15:30:00.000Z")];
  const writes: Array<{ table: string; value: any; filters: unknown[][] }> = [];
  mocks.supabase = {
    rpc: async () => ({ data: true, error: null }),
    from: (table: string) => {
      const filters: unknown[][] = [];
      let write: any = null;
      const query: any = {};
      for (const method of ["select", "like", "in", "lt", "lte", "gt", "eq", "neq", "is", "order", "limit"]) query[method] = (...args: unknown[]) => { filters.push([method, ...args]); return query; };
      query.update = (value: unknown) => { write = { table, value, filters }; writes.push(write); return query; };
      query.then = (resolve: any, reject: any) => Promise.resolve(write ? { error: null }
        : table === "player_alias_digest_batches" ? (activeDaily ? { data: [{ id: "active" }], error: null } : { error: { code: "42P01" } })
        : filters.some(([, , options]) => (options as { head?: boolean } | undefined)?.head) ? { count: pendingMail, error: null }
        : { data: table === "tweet_pipeline_jobs" ? [job] : rows, error: null }).then(resolve, reject);
      return query;
    },
  };
  const res: any = { statusCode: 200, body: null, setHeader: vi.fn(), status: (code: number) => { res.statusCode = code; return res; }, json: (body: unknown) => { res.body = body; return res; }, end: () => res };
  const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return { req: { method: "GET", query: {}, headers: {} } as any, res, writes, fetchMock, rows };
}

const resolvedIds = (writes: Array<{ table: string; value: any; filters: unknown[][] }>) => writes
  .filter((write) => write.table === "lineup_unresolved_player_names" && write.value.status === "resolved")
  .map((write) => write.filters.find(([method, column]) => method === "eq" && column === "id")?.[2]);
const jobWrite = (writes: Array<{ table: string; value: any }>) => writes.find((write) => write.table === "tweet_pipeline_jobs")?.value;

describe("alias replay cron", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(now));
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true"); vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "false");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://trusted.example"); vi.stubEnv("CRON_SECRET", "fixture");
    mocks.attribution.mockClear();
    for (const name of ["PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "PLAYER_ALIAS_GROUPED_REPLAY_POST_READY", "PLAYER_ALIAS_DAILY_DIGEST_ENABLED"]) vi.stubEnv(name, undefined);
    for (const name of ["IFTTT_RECEIPT_VARIANTS_ENABLED", "IFTTT_INTAKE_POLICY", "IFTTT_INTAKE_STOP"]) vi.stubEnv(name, undefined);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  describe("approved pending pilot dispatch", () => {
    const approvalId = "a1000000-0000-4000-8000-000000000001";
    const decisionId = "d1000000-0000-4000-8000-000000000001";
    const dispatch = { action: "dispatch_pending_pilot", approvalId, decisionId };

    function pilotRequest(body: unknown = dispatch) {
      const f = fixture();
      f.req.method = "POST";
      f.req.headers.authorization = "Bearer fixture";
      f.req.body = body;
      return f;
    }

    beforeEach(() => {
      vi.stubEnv("PLAYER_ALIAS_PENDING_PILOT_ONLY", "true");
      vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
      vi.stubEnv("PLAYER_ALIAS_GROUPED_REPLAY_POST_READY", "true");
      mocks.auditInsert.mockClear();
    });

    it.each([
      ["empty", {}, 409],
      ["unscoped", { action: "legacy_replay" }, 409],
      ["unexpected action", { action: "replay" }, 409],
      ["attribution with dispatch arguments", { ...dispatch, action: "attribution" }, 409],
      ["missing approval", { action: dispatch.action, decisionId }, 400],
      ["invalid decision", { ...dispatch, decisionId: "bad" }, 400],
      ["client-supplied target list", { ...dispatch, targets: [] }, 400],
    ])("rejects %s before any audit, RPC or writer", async (_name, body, code) => {
      const { req, res, fetchMock, writes } = pilotRequest(body);
      const rpc = vi.fn();
      mocks.supabase.rpc = rpc;
      await handler(req, res);
      expect(res.statusCode).toBe(code);
      expect(rpc).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
      expect(mocks.auditInsert).not.toHaveBeenCalled();
      expect(mocks.attribution).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each(["false", "invalid", undefined])("keeps an explicit pilot request closed with setting %s", async setting => {
      vi.stubEnv("PLAYER_ALIAS_PENDING_PILOT_ONLY", setting);
      const { req, res } = pilotRequest();
      const rpc = vi.fn();
      mocks.supabase.rpc = rpc;
      await handler(req, res);
      expect(res.statusCode).toBe(409);
      expect(rpc).not.toHaveBeenCalled();
      expect(mocks.auditInsert).not.toHaveBeenCalled();
    });

    it.each(["TWEET_PIPELINE_INTERPRETATION_ENABLED", "PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "PLAYER_ALIAS_GROUPED_REPLAY_POST_READY"])(
      "keeps the pilot closed when %s is disabled", async flag => {
        vi.stubEnv(flag, "false");
        const { req, res } = pilotRequest();
        const rpc = vi.fn();
        mocks.supabase.rpc = rpc;
        await handler(req, res);
        expect(res.statusCode).toBe(409);
        expect(rpc).not.toHaveBeenCalled();
      },
    );

    it("requires a verified scheduler or admin and leaves GET read-only", async () => {
      const { req, res, fetchMock } = pilotRequest();
      const rpc = vi.fn();
      mocks.supabase.rpc = rpc;
      req.headers.authorization = "";
      await handler(req, res);
      expect(res.statusCode).toBe(403);
      req.method = "GET";
      await handler(req, res);
      expect(res.body).toMatchObject({ readOnly: true, dispatch: "approved_decision_only" });
      expect(rpc).not.toHaveBeenCalled();
      expect(mocks.auditInsert).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ["unauthorized", 403], ["stale", 409], ["busy", 409], ["duplicate", 200], ["unavailable", 409],
    ])("returns the database disposition %s without attempting work", async (status, code) => {
      const { req, res, writes, fetchMock } = pilotRequest();
      const rpc = vi.fn(async () => ({ data: { status }, error: null }));
      mocks.supabase.rpc = rpc;
      await handler(req, res);
      expect(res.statusCode).toBe(code);
      expect(res.body).toEqual({ disposition: status, claimed: false, examined: 0, verifiedClears: 0 });
      expect(rpc.mock.calls).toEqual([["alias_review_claim_pilot", {
        p_owner: expect.any(String), p_approval: approvalId, p_decision: decisionId,
      }]]);
      expect(writes).toEqual([]);
      expect(mocks.auditInsert).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("keeps a missing reply or a mismatched claim unverified without a second claim", async () => {
      for (const reply of [
        { data: null, error: { code: "08006", message: "response lost" } },
        { data: { status: "claimed", job: { decision: { id: approvalId }, targets: [] } } },
      ]) {
        const { req, res } = pilotRequest();
        const rpc = vi.fn(async () => reply);
        mocks.supabase.rpc = rpc;
        await handler(req, res);
        expect(res.statusCode).toBe(503);
        expect(res.body.disposition).toBe("unverified");
        expect(res.body).not.toHaveProperty("verifiedClears");
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(mocks.auditInsert).not.toHaveBeenCalled();
      }
    });

    it("passes only the two database-authorized targets through the existing worker and reader verification", async () => {
      const { req, res, fetchMock } = pilotRequest(dispatch);
      const targetIds = ["a0000000-0000-4000-8000-000000000001", "b0000000-0000-4000-8000-000000000002"];
      const queueIds = ["c0000000-0000-4000-8000-000000000001", "c0000000-0000-4000-8000-000000000002"];
      const targets = targetIds.map((id, i) => ({
        id, decision_id: decisionId, queue_id: queueIds[i], generation: 1, correction_id: null,
        frozen: { queueId: queueIds[i], original: { family: "general", originalId: id, revision: "fixture-1" },
          readers: [{ surface: "news", outcome: "change", key: id, expected: {} },
            { surface: "lines", outcome: "not_applicable", key: id, expected: {} }] },
      }));
      const key = "alias-decision:" + decisionId;
      const prepare = vi.spyOn(pilotReaders, "prepareAliasCorrection").mockResolvedValue({ effects: [] });
      const verify = vi.spyOn(pilotReaders, "verifyAliasReaders").mockImplementation(async (_db, frozen, correctionId) =>
        frozen.readers.map(r => ({ surface: r.surface, key: r.key, state: "verified", revision: "fixture-1",
          correctionId, changes: r.surface === "news" ? 1 : 0, reason: "Fixture reader", observed: {} })));
      const rpc = vi.fn(async (name: string, args: any) => {
        if (name === "alias_review_claim_pilot") return { data: { status: "claimed", job: {
          key, decision: { id: decisionId, player_id: 8479999, scope: "pending" }, targets,
        } } };
        if (name === "alias_review_finish_job") return { data: true };
        const target = targets.find(t => t.id === args.p_id);
        if (!target) throw new Error("Unexpected target");
        if (name === "alias_review_attempt") return { data: target };
        if (name === "alias_review_correct") return { data: { correctionId: "receipt-" + target.id } };
        if (name === "alias_review_finish_target") return { data: { state: args.p_state, newClears: 1 } };
        throw new Error("Unexpected RPC: " + name);
      });
      mocks.supabase.rpc = rpc;
      try {
        await handler(req, res);
        expect(res.body).toMatchObject({ claimed: true, decisionId, examined: 2, verifiedClears: 2, disposition: "claimed" });
        const owner = rpc.mock.calls[0][1].p_owner;
        expect(rpc.mock.calls[0]).toEqual(["alias_review_claim_pilot", { p_owner: owner, p_approval: approvalId, p_decision: decisionId }]);
        expect(rpc.mock.calls.at(-1)).toEqual(["alias_review_finish_job", { p_key: key, p_owner: owner }]);
        for (const name of ["alias_review_attempt", "alias_review_correct", "alias_review_finish_target"]) {
          expect(rpc.mock.calls.filter(([n]) => n === name).map(([, args]) => [args.p_id, args.p_generation, args.p_owner]))
            .toEqual(targetIds.map(id => [id, 1, owner]));
        }
        expect(verify.mock.calls.map(([, frozen]) => frozen.queueId)).toEqual(queueIds);
        expect(mocks.auditInsert).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        prepare.mockRestore();
        verify.mockRestore();
      }
    });

    it("continues explicit attribution without entering the grouped worker", async () => {
      const { req, res } = pilotRequest({ action: "attribution" });
      const rpc = vi.fn();
      mocks.supabase.rpc = rpc;
      await handler(req, res);
      expect(res.body).toMatchObject({ attribution: { resolved: 0 } });
      expect(mocks.attribution).toHaveBeenCalledTimes(1);
      expect(rpc).not.toHaveBeenCalled();
    });
  });

  describe("archive decision dispatch", () => {
    const decisionId = "d2000000-0000-4000-8000-000000000002";
    const dispatch = { action: "dispatch_history_decision", decisionId };

    function historyRequest(body: unknown = dispatch, adminUserId: string | null = "archive-admin") {
      const f = fixture();
      f.req.method = "POST";
      f.req.headers.authorization = "Bearer fixture";
      f.req.adminUserId = adminUserId ?? undefined;
      f.req.body = body;
      return f;
    }

    beforeEach(() => {
      vi.stubEnv("PLAYER_ALIAS_HISTORY_REVIEW_ENABLED", "true");
      vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
      vi.stubEnv("PLAYER_ALIAS_GROUPED_REPLAY_POST_READY", "true");
      mocks.auditInsert.mockClear();
    });

    it.each([undefined, "false", "TRUE"])("leaves the request on the pending pilot path when the history scope is %s", async setting => {
      vi.stubEnv("PLAYER_ALIAS_HISTORY_REVIEW_ENABLED", setting);
      vi.stubEnv("PLAYER_ALIAS_PENDING_PILOT_ONLY", "true");
      const { req, res, writes } = historyRequest();
      const rpc = vi.fn();
      mocks.supabase.rpc = rpc;
      await handler(req, res);
      expect(res.statusCode).toBe(409);
      expect(res.body).toEqual({ claimed: false, disposition: "unavailable", verifiedClears: 0 });
      expect(rpc).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
      expect(mocks.auditInsert).not.toHaveBeenCalled();
    });

    it.each([
      ["a scheduler", dispatch, null, 403],
      ["extra fields", { ...dispatch, targets: [] }, "archive-admin", 400],
      ["an invalid decision", { ...dispatch, decisionId: "bad" }, "archive-admin", 400],
      ["a missing decision", { action: dispatch.action }, "archive-admin", 400],
    ])("rejects %s before any audit, RPC or writer", async (_name, body, admin, code) => {
      const { req, res, writes, fetchMock } = historyRequest(body, admin);
      const rpc = vi.fn();
      mocks.supabase.rpc = rpc;
      await handler(req, res);
      expect(res.statusCode).toBe(code);
      expect(rpc).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
      expect(mocks.auditInsert).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each(["TWEET_PIPELINE_INTERPRETATION_ENABLED", "PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "PLAYER_ALIAS_GROUPED_REPLAY_POST_READY"])(
      "stays closed when %s is disabled", async flag => {
        vi.stubEnv(flag, "false");
        const { req, res } = historyRequest();
        const rpc = vi.fn();
        mocks.supabase.rpc = rpc;
        await handler(req, res);
        expect(res.statusCode).toBe(409);
        expect(rpc).not.toHaveBeenCalled();
      },
    );

    it.each([[{ status: "not_history" }, 409], [{ status: "idle" }, 200]])("claims only the named decision and reports %j", async (claim, code) => {
      const { req, res, writes } = historyRequest({ ...dispatch, decisionId: decisionId.toUpperCase() });
      const rpc = vi.fn(async () => ({ data: claim, error: null }));
      mocks.supabase.rpc = rpc;
      await handler(req, res);
      expect(res.statusCode).toBe(code);
      expect(res.body).toEqual({ disposition: claim.status, claimed: false, decisionId, examined: 0, verifiedClears: 0 });
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc).toHaveBeenCalledWith("alias_review_claim_history", { p_owner: expect.any(String), p_decision: decisionId });
      expect(writes).toEqual([]);
      expect(mocks.auditInsert).not.toHaveBeenCalled();
    });

    it("refuses an unverifiable claim result without retrying", async () => {
      const { req, res } = historyRequest();
      const rpc = vi.fn(async () => ({ data: { status: "claimed", job: { key: "alias-decision:other", decision: { id: "other", scope: "pending" }, targets: [] } }, error: null }));
      mocks.supabase.rpc = rpc;
      await handler(req, res);
      expect(res.statusCode).toBe(503);
      expect(res.body).toMatchObject({ disposition: "unverified" });
      expect(rpc).toHaveBeenCalledTimes(1);
    });
  });

  it("reads grouped replay capability without an audit write, claim or provider call", async () => {
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REPLAY_POST_READY", "true");
    const json = vi.fn();
    mocks.auditInsert.mockClear();
    const from = vi.fn(() => { throw new Error("GET touched the database"); });
    mocks.supabase = { from };
    const fetch = vi.fn(() => { throw new Error("GET touched a provider"); });
    vi.stubGlobal("fetch", fetch);
    await handler({ method: "GET", query: {} } as any, { setHeader: vi.fn(), json } as any);
    expect(json).toHaveBeenCalledWith({ readOnly: true, enabled: true, method: "POST" });
    expect(from).not.toHaveBeenCalled();
    expect(mocks.auditInsert).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps explicit capability inspection read-only before the existing scheduled GET is ready to cut over", async () => {
    const { req, res, fetchMock, writes } = fixture();
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    req.query.view = "capability";
    mocks.auditInsert.mockClear();
    await handler(req, res);
    expect(res.body).toEqual({ readOnly: true, enabled: false, method: "POST" });
    expect(mocks.auditInsert).not.toHaveBeenCalled();
    expect(mocks.attribution).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    req.method = "POST";
    req.headers.authorization = "Bearer fixture";
    await handler(req, res);
    expect(res.body).toMatchObject({ skipped: true, verifiedClears: 0 });
    expect(writes).toEqual([]);
  });

  it("keeps the old scheduled notification and attribution while grouping is configured but the POST cutover is unready", async () => {
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const { req, res, rows, fetchMock } = fixture({ pendingMail: 1 });
    Object.assign(rows[1].metadata, { occurrenceOnly: true });
    await handler(req, res);
    expect(mocks.attribution).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe("https://trusted.example/api/v1/db/send-player-name-alias-review");
    expect(options).toMatchObject({ method: "POST", headers: { Authorization: "Bearer fixture" } });
    expect(res.body.digest).toMatchObject({ success: true, status: 200 });
  });

  it("preserves the active daily ledger through the legacy schedule without a nested notification", async () => {
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const { req, res, rows, fetchMock } = fixture({ pendingMail: 1, activeDaily: true });
    Object.assign(rows[1].metadata, { occurrenceOnly: true });
    await handler(req, res);
    expect(mocks.attribution).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.body.digest).toBeNull();
  });

  it("supports authenticated attribution POST before grouped activation without running legacy jobs or mail", async () => {
    const { req, res, writes, fetchMock } = fixture({ pendingMail: 1 });
    req.method = "POST";
    req.body = { action: "attribution" };
    req.headers.authorization = "Bearer wrong";
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(mocks.attribution).not.toHaveBeenCalled();
    req.headers.authorization = "Bearer fixture";
    await handler(req, res);
    expect(res.body).toEqual({ attribution: { resolved: 0, skipped: true } });
    expect(mocks.attribution).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips the scheduled decision-worker POST {} while the grouped switch is off, without legacy jobs or mail", async () => {
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const { req, res, writes, fetchMock } = fixture({ pendingMail: 1 });
    req.method = "POST";
    req.body = {};
    req.headers.authorization = "Bearer fixture";
    await handler(req, res);
    expect(res.body).toEqual({ skipped: true, reason: "The grouped alias worker is off", verifiedClears: 0 });
    expect(writes).toEqual([]);
    expect(mocks.attribution).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves authenticated legacy job-only POST until opt-in and refuses it afterward", async () => {
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const { req, res, writes, rows, fetchMock } = fixture({ pendingMail: 1 });
    Object.assign(rows[1].metadata, { occurrenceOnly: true });
    req.method = "POST";
    req.body = { action: "legacy_replay" };
    req.headers.authorization = "Bearer fixture";
    await handler(req, res);
    expect(resolvedIds(writes)).toEqual([101]);
    expect(mocks.attribution).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REPLAY_POST_READY", "true");
    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(resolvedIds(writes)).toEqual([101]);
  });

  it("resolves history and replays a current-day name through the processor without pilot configuration", async () => {
    const { req, res, writes, fetchMock, rows } = fixture();
    await handler(req, res);
    expect(res.body).toMatchObject({ success: true, resolved: 2 });
    expect(mocks.auditInsert).toHaveBeenCalledWith(expect.objectContaining({ job_name: "/api/v1/db/replay-player-aliases", status: "success", rows_affected: null }));
    expect(resolvedIds(writes)).toEqual([101, 102]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]));
    expect(url.pathname).toBe("/api/v1/db/update-line-sources");
    expect(Object.fromEntries(url.searchParams)).toEqual({ date: "2026-10-17", tweetId: rows[1].tweet_id, reprocess: "true", limit: "1", sourceKey: "gamedaygoalies" });
    expect(jobWrite(writes)).toMatchObject({ status: "complete", attempts: 0, payload: { afterId: 102 } });
  });

  it("skips an occurrence-only suggestion during an unrelated reusable-alias replay", async () => {
    const { req, res, writes, fetchMock, rows } = fixture();
    Object.assign(rows[1].metadata, { occurrenceOnly: true });
    await handler(req, res);
    expect(resolvedIds(writes)).toEqual([101]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(jobWrite(writes)).toMatchObject({ status: "complete", payload: { afterId: 102 } });
  });

  it.each([
    ["an active pilot", { IFTTT_RECEIPT_VARIANTS_ENABLED: "true", IFTTT_INTAKE_POLICY: "{}", TWEET_CLAIMS_MODE: "shadow" }],
    ["a stopped pilot", { IFTTT_INTAKE_STOP: "true" }],
  ])("keeps %s retain-only: history still resolves, the current-day row and job wait", async (_label, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const { req, res, writes, fetchMock } = fixture();
    await handler(req, res);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({ success: true, resolved: 1 });
    expect(resolvedIds(writes)).toEqual([101]);
    expect(jobWrite(writes)).toMatchObject({ status: "pending", attempts: 0, payload: { afterId: 101 } });
  });
});
