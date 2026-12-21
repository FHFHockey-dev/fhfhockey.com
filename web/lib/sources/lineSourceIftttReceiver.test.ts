import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fromMock, insertMock, upsertMock, rpcMock, dispatchMock } = vi.hoisted(() => ({
  fromMock: vi.fn(),
  insertMock: vi.fn(),
  upsertMock: vi.fn(),
  rpcMock: vi.fn(),
  dispatchMock: vi.fn(),
}));

vi.mock("lib/supabase/server", () => ({
  default: {
    from: fromMock,
    rpc: (...args: unknown[]) => {
      const query = { abortSignal: (_signal: AbortSignal) => query,
        then: (resolve: any, reject: any) => Promise.resolve(rpcMock(...args)).then(resolve, reject) };
      return query;
    },
  },
}));
vi.mock("lib/projections/starterBoardQueue", () => ({ dispatchStarterBoardJobs: dispatchMock }));

import { createLineSourceIftttReceiver } from "lib/sources/lineSourceIftttReceiver";
import scheduler from "../../pages/api/internal/starter-board";

describe("IFTTT webhook secret resolution", () => {
  const ownVar = "IFTTT_DFOFANTASY_WEBHOOK_SECRET";
  const deliver = async (secret: string) => {
    const handler = createLineSourceIftttReceiver({ sourceGroup: "dfo", sourceKey: "dfofantasy", sourceAccount: "DFOFantasy",
      enforceSourceAccount: true, secretEnvVar: ownVar });
    const res = createMockRes();
    await handler(createMockReq({ headers: { "x-fhfh-ifttt-secret": secret },
      body: { source_account: "DFOFantasy", text: "Lines", link_to_tweet: "https://x.com/DFOFantasy/status/1" } }), res);
    return res;
  };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("IFTTT_RECEIPT_VARIANTS_ENABLED", "false");
    vi.stubEnv("IFTTT_INTAKE_POLICY", undefined);
    vi.stubEnv("IFTTT_INTAKE_STOP", undefined);
    upsertMock.mockResolvedValue({ error: null });
    fromMock.mockReturnValue({ insert: insertMock, upsert: upsertMock });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("prefers the route's own secret and rejects the shared one when it is set", async () => {
    vi.stubEnv(ownVar, "own-secret"); vi.stubEnv("X_FHFH_IFTTT_SECRET", "shared-secret");
    expect((await deliver("own-secret")).statusCode).toBe(200);
    expect((await deliver("shared-secret")).statusCode).toBe(401);
  });
  it("falls back to the shared secret when the route has none", async () => {
    vi.stubEnv(ownVar, ""); vi.stubEnv("X_FHFH_IFTTT_SECRET", "shared-secret");
    expect((await deliver("shared-secret")).statusCode).toBe(200);
    expect(upsertMock).toHaveBeenCalledOnce();
  });
  it("returns 401 for a wrong secret before storing", async () => {
    vi.stubEnv(ownVar, ""); vi.stubEnv("X_FHFH_IFTTT_SECRET", "shared-secret");
    expect((await deliver("wrong")).statusCode).toBe(401);
    expect(fromMock).not.toHaveBeenCalled();
  });
  it("acknowledges and drops a delivery once the scraper feeds the account", async () => {
    vi.stubEnv(ownVar, "own-secret");
    const providerQuery = { select: vi.fn(() => providerQuery), eq: vi.fn(() => providerQuery),
      maybeSingle: vi.fn(async () => ({ data: { provider: "fxtwitter" }, error: null })) };
    fromMock.mockImplementation((table: string) =>
      table === "tweet_intake_providers" ? providerQuery : { insert: insertMock, upsert: upsertMock });
    const res = await deliver("own-secret");
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, sourceKey: "dfofantasy", processingStatus: "ignored_provider_fxtwitter" });
    expect(providerQuery.eq).toHaveBeenCalledWith("source_key", "dfofantasy");
    expect(upsertMock).not.toHaveBeenCalled();
    expect(insertMock).not.toHaveBeenCalled();
  });
  it("keeps storing while the switch says ifttt or cannot be read", async () => {
    vi.stubEnv(ownVar, "own-secret");
    for (const answer of [{ data: { provider: "ifttt" }, error: null }, { data: null, error: { code: "42P01" } }]) {
      const providerQuery = { select: () => providerQuery, eq: () => providerQuery, maybeSingle: async () => answer };
      fromMock.mockImplementation((table: string) =>
        table === "tweet_intake_providers" ? providerQuery : { insert: insertMock, upsert: upsertMock });
      upsertMock.mockClear();
      expect((await deliver("own-secret")).statusCode).toBe(200);
      expect(upsertMock).toHaveBeenCalledOnce();
    }
  });
  it("returns 500 naming the route's variable when neither secret is set", async () => {
    vi.stubEnv(ownVar, ""); vi.stubEnv("X_FHFH_IFTTT_SECRET", "");
    const res = await deliver("anything");
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toBe(`${ownVar} is not configured`);
    expect(fromMock).not.toHaveBeenCalled();
  });
});

function createMockReq(overrides: Record<string, unknown> = {}) {
  return {
    method: "POST",
    headers: {
      "x-fhfh-ifttt-secret": "test-secret",
    },
    query: {},
    body: {
      source: "ifttt",
      source_account: "GameDayGoalies",
      text: "Confirmed Wild Starting Goalie: Filip Gustavsson",
      username: "GameDayGoalies",
      link_to_tweet:
        "https://twitter.com/GameDayGoalies/status/2049999999999999999",
      created_at: "April 30, 2026 at 06:05PM",
    },
    ...overrides,
  } as any;
}

function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string | string[]>,
    body: null as unknown,
    setHeader(key: string, value: string | string[]) {
      this.headers[key] = value;
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

const fixturePolicy = { version: "ifttt-intake-v1", id: "local-nearest", startsAt: "2026-10-16T00:00:00Z", endsAt: "2026-10-17T00:00:00Z", maxAttempts: 5, maxReceipts: 3,
  scopes: [{ table: "line_source_ifttt_events", sourceGroup: "gdl_suite", sourceKey: "gamedaygoalies", sourceAccount: "gamedaygoalies" }] };
const enableIntake = () => {
  vi.stubEnv("IFTTT_RECEIPT_VARIANTS_ENABLED", "true");
  vi.stubEnv("IFTTT_INTAKE_POLICY", JSON.stringify(fixturePolicy));
  vi.stubEnv("TWEET_CLAIMS_MODE", "shadow");
  vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
};
describe("createLineSourceIftttReceiver", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("retains a same-post variant with the explicit flag and does not request another processing action", async () => {
    enableIntake();
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    rpcMock.mockImplementation(async (_name, { p_scope, p_row }) => {
      const { updated_at: _clock, processing_status: _status, ...inputRow } = p_row;
      return { error: null, data: { version: "ifttt-intake-v1", policyId: fixturePolicy.id, status: "retained", receipt: { version: "ifttt-receipt-v1", table: p_scope.table,
        eventId: "00000000-0000-4000-8000-000000000001", receiptId: "00000000-0000-4000-8000-000000000002",
        baselineId: "00000000-0000-4000-8000-000000000003", classification: "same_post_variant",
        outcome: "retained", requiresReview: true, receivedAt: new Date().toISOString(), inputRow } } };
    });
    const handler = createLineSourceIftttReceiver({ sourceGroup: "gdl_suite", sourceKey: "gamedaygoalies",
      sourceAccount: "GameDayGoalies", secretEnvVar: "IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET", processorPath: "/api/v1/db/update-line-sources" });
    const res = createMockRes(); await handler(createMockReq({ query: { process: "true" } }), res);
    expect(res.statusCode).toBe(200); expect(res.body.receipt).toMatchObject({ classification: "same_post_variant", requiresReview: true });
    expect(res.body.processingStatus).toBe("held_for_review");
    expect(rpcMock).toHaveBeenCalledOnce(); expect(fromMock).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
  });
  it("does not fall back to the lossy upsert after an uncertain receipt RPC", async () => {
    enableIntake();
    rpcMock.mockRejectedValue(new Error("synthetic receipt reply lost"));
    const handler = createLineSourceIftttReceiver({ sourceGroup: "gdl_suite", sourceKey: "gamedaygoalies",
      sourceAccount: "GameDayGoalies", secretEnvVar: "IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET" });
    const res = createMockRes(); await handler(createMockReq(), res);
    expect(res.statusCode).toBe(500); expect(res.body.outcome).toBe("unknown"); expect(rpcMock).toHaveBeenCalledTimes(2); expect(fromMock).not.toHaveBeenCalled();
  });
  it("rejects missing post IDs without a legacy write in controlled intake", async () => {
    enableIntake();
    const handler = createLineSourceIftttReceiver({ sourceGroup: "gdl_suite", sourceKey: "gamedaygoalies",
      sourceAccount: "GameDayGoalies", secretEnvVar: "IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET" });
    const res = createMockRes(); await handler(createMockReq({ body: { text: "unidentified original" } }), res);
    expect(res.statusCode).toBe(400); expect(insertMock).not.toHaveBeenCalled(); expect(rpcMock).not.toHaveBeenCalled();
  });
  it("processes automatically with capture enabled, respects explicit deferral, and never trusts Host", async () => {
    vi.stubEnv("STARTER_BOARD_CAPTURE_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_WORKER_ORIGIN", "https://trusted.example");
    const request = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", request);
    const handler = createLineSourceIftttReceiver({ sourceGroup: "gdl_suite", sourceKey: "gamedaygoalies",
      sourceAccount: "GameDayGoalies", secretEnvVar: "IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET",
      processorPath: "/api/v1/db/update-line-sources" });
    await handler(createMockReq({ headers: { "x-fhfh-ifttt-secret": "test-secret", host: "untrusted.example" } }), createMockRes());
    expect(new URL(request.mock.calls[0][0]).origin).toBe("https://trusted.example");
    expect(request.mock.calls[0][1]).toMatchObject({ redirect: "error", signal: expect.any(AbortSignal) });
    await handler(createMockReq({ query: { process: "false" } }), createMockRes());
    expect(request).toHaveBeenCalledOnce();
  });
  it("preserves pending work when production has no trusted processor origin", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("STARTER_BOARD_CAPTURE_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_WORKER_ORIGIN", "");
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    const handler = createLineSourceIftttReceiver({ sourceGroup: "gdl_suite", sourceKey: "gamedaygoalies",
      sourceAccount: "GameDayGoalies", secretEnvVar: "IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET",
      processorPath: "/api/v1/db/update-line-sources" });
    const res = createMockRes();
    await handler(createMockReq(), res);
    expect(upsertMock).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({ success: true, processor: { success: false } });
  });
  it.each(["2026-01-01T02:00:00Z", "2026-07-01T02:00:00Z"])("keeps evening news on the Eastern slate at %s", async (now) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    const request = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", request);
    try {
      const handler = createLineSourceIftttReceiver({ sourceGroup: "gdl_suite", sourceKey: "gamedaygoalies",
        sourceAccount: "GameDayGoalies", secretEnvVar: "IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET",
        processorPath: "/api/v1/db/update-line-sources" });
      await handler(createMockReq({ query: { process: "true" } }), createMockRes());
      expect(new URL(request.mock.calls[0][0]).searchParams.get("date")).toBe(now.startsWith("2026-01") ? "2025-12-31" : "2026-06-30");
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.stubEnv("IFTTT_RECEIPT_VARIANTS_ENABLED", "false");
    vi.stubEnv("IFTTT_INTAKE_POLICY", undefined);
    vi.stubEnv("IFTTT_INTAKE_STOP", undefined);
    rpcMock.mockResolvedValue({ data: 0, error: null });
    dispatchMock.mockResolvedValue({ dispatched: 16, failed: 0, results: [] });
    process.env.IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET = "test-secret";
    process.env.IFTTT_GAMEDAYLINES_WEBHOOK_SECRET = "test-secret";
    upsertMock.mockResolvedValue({ error: null });
    insertMock.mockResolvedValue({ error: null });
    fromMock.mockReturnValue({
      insert: insertMock,
      upsert: upsertMock,
    });
  });

  it.each([["a controlled pilot", enableIntake], ["a stop-only pilot", () => vi.stubEnv("IFTTT_INTAKE_STOP", "true")]] as const)(
    "keeps %s retain-only: scheduled capture retries request no processor", async (_label, configure) => {
    configure();
    vi.stubEnv("STARTER_BOARD_CAPTURE_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_COMPUTE_ENABLED", "false");
    vi.stubEnv("STARTER_BOARD_SCHEDULER_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_WORKER_ORIGIN", "https://trusted.example");
    vi.stubEnv("CRON_SECRET", "scheduler-test");
    const request = vi.fn(); vi.stubGlobal("fetch", request);
    const res = createMockRes();
    await scheduler(createMockReq({ method: "GET", headers: { authorization: "Bearer scheduler-test" } }), res);
    expect(res.statusCode).toBe(200); expect((res.body as any).capture).toMatchObject({ attempted: 0, skipped: "controlled_intake" });
    expect(request).not.toHaveBeenCalled(); expect(rpcMock).not.toHaveBeenCalled(); expect(dispatchMock).not.toHaveBeenCalled();
  });

  it.each([false, true])("runs bounded source retries independently of computation enabled=%s", async (compute) => {
    vi.stubEnv("STARTER_BOARD_CAPTURE_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_COMPUTE_ENABLED", String(compute));
    vi.stubEnv("STARTER_BOARD_SCHEDULER_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_WORKER_ORIGIN", "https://trusted.example");
    vi.stubEnv("CRON_SECRET", "scheduler-test");
    const releases: Array<() => void> = [];
    const request = vi.fn(() => new Promise<Response>((resolve) => releases.push(() => resolve(new Response("{}", { status: 200 })))));
    vi.stubGlobal("fetch", request);
    const res = createMockRes();
    const pending = scheduler(createMockReq({ method: "GET", headers: { authorization: "Bearer scheduler-test" } }), res);
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(6);
      if (compute) expect(dispatchMock).toHaveBeenCalledOnce();
    });
    // Accepted work dispatches while all six source calls are still pending.
    if (!compute) { expect(dispatchMock).not.toHaveBeenCalled(); expect(rpcMock).not.toHaveBeenCalled(); }
    for (const [url] of request.mock.calls as unknown as Array<[URL]>) {
      expect(url.searchParams.get("currentDayOnly")).toBe("true");
      expect(url.searchParams.get("limit")).toBe("5");
      expect(url.searchParams.has("reprocess")).toBe(false);
    }
    expect((request.mock.calls as unknown as Array<[URL]>).map(([rawUrl]) => {
      const url = new URL(rawUrl);
      return [url.pathname, url.searchParams.get("sourceGroup"), url.searchParams.get("sourceKey")];
    })).toEqual([
      ["/api/v1/db/update-line-sources", "gdl_suite", "gamedaylines"],
      ["/api/v1/db/update-line-sources", "gdl_suite", "gamedaygoalies"],
      ["/api/v1/db/update-line-sources", "gdl_suite", "gamedaynewsnhl"],
      ["/api/v1/db/update-lines-ccc", "ccc", "cccmiddleton"],
      ["/api/v1/db/update-line-sources", "dfo", "dfofantasy"],
      ["/api/v1/db/update-line-sources", "nhl_rosters", "nhl_rosters"],
    ]);
    releases.forEach((release) => release());
    await pending;
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ dispatched: compute ? 16 : 0, capture: { attempted: 6, failed: 0 } });
    expect(res.body).toMatchObject({ captureAttempted: 6, captureFailed: 0, captureTimedOut: 0, captureFailures: null });
  });

  it("audits which capture sub-calls failed, their status or 25 s timeout, and counts, without processor text", async () => {
    vi.stubEnv("STARTER_BOARD_CAPTURE_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_COMPUTE_ENABLED", "false");
    vi.stubEnv("STARTER_BOARD_SCHEDULER_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_WORKER_ORIGIN", "https://trusted.example");
    vi.stubEnv("CRON_SECRET", "scheduler-test");
    vi.useFakeTimers();
    const request = vi.fn((url: URL, init: RequestInit) => {
      const sourceKey = new URL(url).searchParams.get("sourceKey");
      // A partial batch: the processor finished four events and failed one, and its body carries text the audit must not.
      if (sourceKey === "gamedaygoalies") return Promise.resolve(new Response(JSON.stringify({ success: false, partial: true,
        summary: { eventsFailed: 1, eventsProcessed: 4 }, failedEvents: [{ error: "PRIVATE_SENTINEL tweet text" }] }), { status: 500 }));
      // A processor that outlives Starter Board's own 25 s abort.
      if (sourceKey === "cccmiddleton") return new Promise<Response>((_resolve, reject) => init.signal!.addEventListener("abort",
        () => reject(new DOMException("aborted", "AbortError"))));
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    vi.stubGlobal("fetch", request);
    try {
      const res = createMockRes();
      const pending = scheduler(createMockReq({ method: "GET", headers: { authorization: "Bearer scheduler-test" } }), res);
      await vi.advanceTimersByTimeAsync(24_999);
      expect(res.statusCode).toBe(200);
      expect(insertMock).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(res.statusCode).toBe(503);
      expect(res.body).toMatchObject({ mode: "capture-only", captureAttempted: 6, captureFailed: 2, captureTimedOut: 1,
        captureFailures: "gamedaygoalies:500:events_failed=1;cccmiddleton:timeout" });
      expect((res.body as any).capture.results).toEqual(expect.arrayContaining([
        { sourceKey: "gamedaygoalies", success: false, status: 500, timedOut: false, error: "Processor request failed", eventsFailed: 1, eventsProcessed: 4 },
        { sourceKey: "cccmiddleton", success: false, status: null, timedOut: true, error: "Processor request failed" },
      ]));
      const audit = insertMock.mock.calls.at(-1)![0];
      expect(audit).toMatchObject({ job_name: "/api/internal/starter-board", status: "failure", details: { statusCode: 503 } });
      expect(JSON.parse(audit.details.response)).toEqual({ mode: "capture-only", captureAttempted: 6, captureFailed: 2, captureTimedOut: 1,
        captureFailures: "gamedaygoalies:500:events_failed=1;cccmiddleton:timeout" });
      expect(JSON.stringify(audit)).not.toContain("PRIVATE_SENTINEL");
      expect(JSON.stringify(audit)).not.toContain("scheduler-test");
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it("routes a GameDayGoalies event into the generic queue with source metadata", async () => {
    const handler = createLineSourceIftttReceiver({
      sourceGroup: "gdl_suite",
      sourceKey: "gamedaygoalies",
      sourceAccount: "GameDayGoalies",
      secretEnvVar: "IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET",
    });

    const res = createMockRes();
    await handler(createMockReq(), res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      sourceKey: "gamedaygoalies",
      tweetId: "2049999999999999999",
      processingStatus: "pending",
    });
    expect(fromMock).toHaveBeenCalledWith("line_source_ifttt_events");
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "ifttt",
        source_group: "gdl_suite",
        source_key: "gamedaygoalies",
        source_account: "GameDayGoalies",
        username: "GameDayGoalies",
        text: "Confirmed Wild Starting Goalie: Filip Gustavsson",
        tweet_id: "2049999999999999999",
        tweet_created_at: "2026-04-30T22:05:00.000Z",
        processing_status: "pending",
        raw_payload: expect.objectContaining({
          source_account: "GameDayGoalies",
        }),
      }),
      {
        onConflict: "source_key,tweet_id",
        ignoreDuplicates: true,
      },
    );
  });

  it("dedupes by source key and tweet id so separate sources can store the same tweet id", async () => {
    const goaliesHandler = createLineSourceIftttReceiver({
      sourceGroup: "gdl_suite",
      sourceKey: "gamedaygoalies",
      sourceAccount: "GameDayGoalies",
      secretEnvVar: "IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET",
    });
    const linesHandler = createLineSourceIftttReceiver({
      sourceGroup: "gdl_suite",
      sourceKey: "gamedaylines",
      sourceAccount: "GameDayLines",
      secretEnvVar: "IFTTT_GAMEDAYLINES_WEBHOOK_SECRET",
    });

    await goaliesHandler(createMockReq(), createMockRes());
    await linesHandler(
      createMockReq({
        body: {
          source: "ifttt",
          source_account: "GameDayLines",
          text: "Wild lines",
          username: "GameDayLines",
          link_to_tweet:
            "https://twitter.com/GameDayLines/status/2049999999999999999",
          created_at: "April 30, 2026 at 06:05PM",
        },
      }),
      createMockRes(),
    );

    expect(upsertMock).toHaveBeenCalledTimes(2);
    expect(upsertMock.mock.calls[0][0]).toMatchObject({
      source_key: "gamedaygoalies",
      tweet_id: "2049999999999999999",
    });
    expect(upsertMock.mock.calls[1][0]).toMatchObject({
      source_key: "gamedaylines",
      tweet_id: "2049999999999999999",
    });
    expect(upsertMock.mock.calls[0][1]).toEqual({
      onConflict: "source_key,tweet_id",
      ignoreDuplicates: true,
    });
    expect(upsertMock.mock.calls[1][1]).toEqual({
      onConflict: "source_key,tweet_id",
      ignoreDuplicates: true,
    });
  });

  it("keeps the raw event stored and retryable when process=true follow-up fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("processor unavailable", {
          status: 503,
        }),
      ),
    );
    const handler = createLineSourceIftttReceiver({
      sourceGroup: "gdl_suite",
      sourceKey: "gamedaygoalies",
      sourceAccount: "GameDayGoalies",
      secretEnvVar: "IFTTT_GAMEDAYGOALIES_WEBHOOK_SECRET",
      processorPath: "/api/v1/db/update-line-sources",
    });
    const res = createMockRes();

    await handler(
      createMockReq({
        query: { process: "true" },
      }),
      res,
    );

    expect(upsertMock).toHaveBeenCalledOnce();
    expect(upsertMock.mock.calls[0]?.[0]).toMatchObject({
      processing_status: "pending",
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      processingStatus: "processed_attempted",
      processor: {
        success: false,
        status: 503,
        error: "Processor request failed",
      },
    });
    expect(JSON.stringify(res.body)).not.toContain("processor unavailable");
  });
});
