// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Both line-source routes with their real parsing, storage and capture code. Only transport is replaced: PostgREST is
// an in-memory table store, and the two RPCs that decide retries and captures mirror their migrations.
vi.mock("lib/NHL/server", () => ({
  getCurrentSeason: async () => ({ seasonId: 20252026 }),
  getTeams: async () => [
    { id: 8, name: "Montréal Canadiens", abbreviation: "MTL" },
    { id: 14, name: "Tampa Bay Lightning", abbreviation: "TBL" },
  ],
}));

type Row = Record<string, any>;
const serviceUrl = "https://fixture.invalid";
const goalie = { id: 8482487, fullName: "Jakub Dobes", lastName: "Dobes", position: "G", team_id: 8 };
const text = "Canadiens Starting Goalie: Jakub Dobes";
const GAME = 2025030111;
const MINUTE = 60_000;
let tables: Record<string, Row[]>;
let rpcs: Array<{ name: string; body: any }>;
/** Requests to the queue: its events, its jobs and the claim. */
let queueCalls: string[];
/** Returns an error to fail a storage request with, as PostgREST would. */
let outage: (table: string, method: string) => { status: number; body: Row } | null;
let oembed: () => Response;

const unavailable = { status: 503, body: { code: "57P03", message: "the database system is starting up", details: null, hint: null } };

function filterRow(row: Row, params: URLSearchParams) {
  return [...params].every(([key, clause]) => {
    if (["select", "order", "limit", "offset", "on_conflict", "columns", "or"].includes(key)) return true;
    const not = clause.startsWith("not."), [op, ...rest] = (not ? clause.slice(4) : clause).split("."), value = rest.join(".");
    const field = key.split("->>").reduce<any>((object, part) => object?.[part], row);
    const time = (item: unknown) => typeof item === "string" && /^\d{4}-\d\d-\d\dT/.test(item) ? Date.parse(item) : item;
    const matches = (() => {
      switch (op) {
        case "eq": return String(field) === value;
        case "neq": return field != null && String(field) !== value;
        case "is": return value === "null" && field == null;
        case "in": return value.slice(1, -1).split(",").map((item) => item.replace(/^"|"$/g, "")).includes(String(field));
        case "like": return /[%*]$/.test(value) && String(field).startsWith(value.slice(0, -1));
        case "gt": return (time(field) as any) > (time(value) as any);
        case "gte": return (time(field) as any) >= (time(value) as any);
        case "lt": return (time(field) as any) < (time(value) as any);
        case "lte": return (time(field) as any) <= (time(value) as any);
        default: throw new Error(`Unsupported fixture filter ${key}=${clause}`);
      }
    })();
    return not ? !matches : matches;
  });
}

/** claim_tweet_pipeline_job, 20260919005608. */
function claim(body: Row) {
  const now = Date.now(), iso = (at: number) => new Date(at).toISOString();
  const job = tables.tweet_pipeline_jobs.find((row) => row.job_key === body.p_key);
  if (!job) {
    tables.tweet_pipeline_jobs.push({ job_key: body.p_key, status: "running", owner: body.p_owner, lease_expires_at: iso(now + 5 * MINUTE),
      attempts: 1, next_attempt_at: iso(now), payload: {}, failure_stage: null, updated_at: iso(now) });
    return true;
  }
  if (job.status === "complete" && !body.p_reprocess || job.status === "running" && Date.parse(job.lease_expires_at) >= now
    || job.attempts >= 8 && !body.p_reprocess || Date.parse(job.next_attempt_at) > now) return false;
  Object.assign(job, { status: "running", owner: body.p_owner, lease_expires_at: iso(now + 5 * MINUTE), attempts: job.attempts + 1, updated_at: iso(now) });
  return true;
}

/** capture_starter_board_goalies, 20260916060521: an exact retry inserts nothing, a changed one raises. */
function captureGoalies(observations: Row[]) {
  const stored = tables.player_forecast_goalie_start_observations;
  let inserted = 0;
  for (const item of observations) {
    const same = stored.find((row) => row.source_capture_key === item.source_capture_key && row.player_id === item.player_id);
    if (same && JSON.stringify(same) !== JSON.stringify(item)) {
      return Response.json({ code: "P0001", message: "Duplicate goalie capture changes immutable inputs" }, { status: 400 });
    }
    if (!same) { stored.push(item); inserted += 1; }
  }
  return Response.json({ observationIds: [], insertedObservations: inserted, insertedConflicts: 0 });
}

async function transport(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init), url = new URL(request.url);
  if (url.hostname === "publish.twitter.com") return oembed();
  if (url.origin !== serviceUrl) throw new Error(`Unexpected fixture request ${url}`);
  const table = url.pathname.slice("/rest/v1/".length), body = request.body ? await request.json() : null;
  if (/_ifttt_events$|^tweet_pipeline_jobs$|claim_tweet_pipeline_job$/.test(table)) queueCalls.push(`${request.method} ${table}`);
  expect(request.url.length).toBeLessThan(8000);
  const down = outage(table, request.method);
  if (down) return Response.json(down.body, { status: down.status });
  if (table.startsWith("rpc/")) {
    const name = table.slice(4);
    rpcs.push({ name, body });
    if (name === "claim_tweet_pipeline_job") return Response.json(claim(body));
    if (name === "capture_starter_board_goalies") return captureGoalies(body.p_observations);
    if (name === "enqueue_player_forecast_job") return Response.json(null);
    throw new Error(`Unexpected fixture RPC ${name}`);
  }
  const storage = tables[table] ??= [];
  let matching = storage.filter((row) => filterRow(row, url.searchParams));
  if (request.method === "POST") {
    const conflict = url.searchParams.get("on_conflict")?.split(",");
    matching = (Array.isArray(body) ? body : [body]).map((row) => {
      const existing = conflict && storage.find((other) => conflict.every((key) => other[key] === row[key]));
      if (existing) {
        if (!request.headers.get("prefer")?.includes("ignore-duplicates")) Object.assign(existing, row);
        return existing;
      }
      const created = { ...(conflict ? {} : { id: `${table}-${storage.length + 1}` }), created_at: new Date().toISOString(), ...row };
      storage.push(created);
      return created;
    });
  } else if (request.method === "PATCH") matching.forEach((row) => Object.assign(row, body));
  else if (request.method !== "GET") throw new Error(`Unexpected method ${request.method}`);
  const order = url.searchParams.get("order");
  if (request.method === "GET" && order?.startsWith("received_at.")) {
    const sign = order.startsWith("received_at.asc") ? 1 : -1;
    matching = [...matching].sort((a, b) => sign * (a.received_at.localeCompare(b.received_at) || a.id.localeCompare(b.id)));
  }
  if (request.headers.get("accept")?.includes("vnd.pgrst.object")) return Response.json(matching[0] ?? null);
  const offset = Number(url.searchParams.get("offset") ?? 0), limit = Number(url.searchParams.get("limit") ?? matching.length);
  // PostgREST returns at most 1,000 rows whatever is asked.
  return Response.json(matching.slice(offset, offset + Math.min(limit, 1000)));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-04-29T20:00:00Z"));
  for (const [key, value] of Object.entries({ CRON_SECRET: "fixture-cron", NEXT_PUBLIC_SUPABASE_URL: serviceUrl,
    NEXT_PUBLIC_SUPABASE_PUBLIC_KEY: "fixture-public", SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
    TWEET_PIPELINE_INTERPRETATION_ENABLED: "true", TWEET_PIPELINE_PUBLISHING_ENABLED: "true", STARTER_BOARD_CAPTURE_ENABLED: "true",
    TWEET_CLAIMS_MODE: "", LINES_OBSERVATIONS_ENABLED: "false" })) vi.stubEnv(key, value);
  rpcs = [];
  queueCalls = [];
  outage = () => null;
  oembed = () => new Response("", { status: 404 });
  tables = { tweet_pipeline_jobs: [], line_source_ifttt_events: [], lines_ccc_ifttt_events: [], player_forecast_goalie_start_observations: [],
    line_source_snapshots: [], lines_ccc: [], tweet_projection_reports: [], tweet_player_events: [],
    rosters: [{ playerId: goalie.id, teamId: 8, seasonId: 20252026, is_current: true, created_at: "2025-09-01T00:00:00Z", players: goalie }],
    games: [{ id: GAME, date: "2026-04-29", startTime: "2026-04-30T05:00:00Z", homeTeamId: 8, awayTeamId: 14 }], players: [goalie] };
  vi.stubGlobal("fetch", transport);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

type Source = "gdl" | "ccc";
const TABLE = { gdl: "line_source_ifttt_events", ccc: "lines_ccc_ifttt_events" } as const;

/** Tweet ids carry their own publication time, so the id is built from it. */
function addEvent(id: string, at: string, source: Source = "gdl", overrides: Row = {}) {
  const account = source === "gdl" ? "GameDayGoalies" : "CcCMiddleton";
  const tweetId = String((BigInt(Date.parse(at)) - BigInt("1288834974657")) << BigInt(22));
  const event = { id, source: "ifttt", username: account, source_account: account, source_group: source === "gdl" ? "gdl_suite" : "ccc",
    source_key: source === "gdl" ? "gamedaygoalies" : "cccmiddleton", text, processing_status: "pending", raw_payload: {}, tweet_id: tweetId,
    tweet_created_at: at, received_at: at, link_to_tweet: `https://twitter.com/${account}/status/${tweetId}`, ...overrides };
  tables[TABLE[source]].push(event);
  return event as Row;
}
const job = (id: string, source: Source = "gdl") => tables.tweet_pipeline_jobs.find((row) => row.job_key === `ingest:${TABLE[source]}:${id}`)!;

/** One scheduled Starter Board poll, or a direct call when `params` names a tweet. */
async function poll(source: Source = "gdl", params: Row = {}) {
  const handler = (source === "gdl" ? await import("pages/api/v1/db/update-line-sources") : await import("pages/api/v1/db/update-lines-ccc")).default;
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const query = { date, limit: "5", ...(source === "gdl" ? { sourceKey: "gamedaygoalies", sourceGroup: "gdl_suite" } : {}),
    ...(params.tweetId ? {} : { currentDayOnly: "true" }), ...params };
  const res: any = { statusCode: 200, body: undefined, setHeader() {}, status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.body = value; return this; } };
  await handler({ method: "POST", url: "/", query, headers: { authorization: "Bearer fixture-cron" } } as any, res);
  return res as { statusCode: number; body: any };
}
/** Poll every minute for `minutes`; returns the minutes at which an attempt was made on `id`. */
async function pollFor(minutes: number, id: string, source: Source = "gdl") {
  const start = Date.now(), attempts: number[] = [];
  for (let minute = 0; minute <= minutes; minute += 1) {
    vi.setSystemTime(start + minute * MINUTE);
    const before = job(id, source)?.attempts ?? 0;
    await poll(source);
    if ((job(id, source)?.attempts ?? 0) > before) attempts.push(minute);
  }
  return attempts;
}
const captures = () => rpcs.filter((call) => ["capture_starter_board_goalies", "enqueue_player_forecast_job"].includes(call.name));

describe("line-source retries through an outage", () => {
  it("survives a 90-minute storage outage and stores one report, one snapshot pair and one observation", async () => {
    const event = addEvent("a", "2026-04-29T20:00:00Z"), end = Date.now() + 90 * MINUTE;
    outage = (table, method) => Date.now() < end && table === "tweet_projection_reports" && method === "POST" ? unavailable : null;
    expect(await pollFor(125, "a")).toEqual([0, 1, 4, 13, 40, 121]);
    expect(event.processing_status).toBe("processed");
    expect(job("a")).toMatchObject({ status: "complete", attempts: 6, failure_stage: null });
    expect(tables.tweet_projection_reports).toHaveLength(1);
    expect(tables.line_source_snapshots).toHaveLength(2);
    expect(tables.player_forecast_goalie_start_observations).toEqual([expect.objectContaining({ player_id: goalie.id,
      observed_at: "2026-04-29T20:00:00.000Z", available_at: "2026-04-29T20:00:00.000Z" })]);
  });

  it("stops after eight attempts in about eight hours, visibly, and can still be replayed at once", async () => {
    vi.setSystemTime(new Date("2026-04-29T12:00:00Z"));
    const event = addEvent("a", "2026-04-29T12:00:00Z");
    outage = (table, method) => table === "tweet_projection_reports" && method === "POST" ? unavailable : null;
    expect(await pollFor(500, "a")).toEqual([0, 1, 4, 13, 40, 121, 301, 481]);
    expect(event.processing_status).toBe("failed");
    expect(job("a")).toMatchObject({ status: "failed", attempts: 8, failure_stage: "projection_storage",
      payload: { retry: { class: "transient", reason: "database_busy:57P03", ended: "exhausted", attempt: 8, nextAttemptAt: null } } });
    expect(console.warn).toHaveBeenCalledWith("tweet event stopped", expect.stringContaining("exhausted"));
    outage = () => null;
    expect((await poll("gdl", { reprocess: "true", tweetId: event.tweet_id })).statusCode).toBe(200);
    expect(event.processing_status).toBe("processed");
    expect(tables.player_forecast_goalie_start_observations).toHaveLength(1);
  });

  it("stops a refused value on its first attempt with the reason, without touching its batch-mate", async () => {
    const bad = addEvent("bad", "2026-04-29T19:58:00Z"), good = addEvent("good", "2026-04-29T19:59:00Z");
    const refused = { status: 400, body: { code: "22P05", message: "unsupported Unicode escape sequence", details: null, hint: null } };
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return request.url.includes("/tweet_projection_reports") && request.method === "POST" && (await request.clone().text()).includes(bad.tweet_id)
        ? Response.json(refused.body, { status: 400 }) : real(request);
    });
    const res = await poll();
    expect(res.statusCode).toBe(500);
    expect(res.body.failedEvents).toEqual([expect.objectContaining({ eventId: "bad",
      retry: { class: "permanent", reason: "database_value:22P05", attempt: 1, nextAttemptAt: null, ended: "rejected" } })]);
    expect([bad.processing_status, good.processing_status]).toEqual(["failed", "processed"]);
    expect(job("bad")).toMatchObject({ attempts: 1, payload: { retry: { ended: "rejected", reason: "database_value:22P05" } } });
    expect(await pollFor(10, "bad")).toEqual([]);
  });

  it("steps over a full head of waiting events, and never lets newer events starve an old one", async () => {
    const start = Date.parse("2026-04-29T20:00:00Z"), at = (minute: number) => new Date(start + minute * MINUTE).toISOString();
    for (let index = 0; index < 60; index += 1) {
      addEvent(`old-${index}`, at(index - 100));
      tables.tweet_pipeline_jobs.push({ job_key: `ingest:${TABLE.gdl}:old-${index}`, status: "failed", owner: null, lease_expires_at: null, attempts: 5,
        next_attempt_at: at(30), payload: {}, failure_stage: "projection_storage", updated_at: at(-50) });
    }
    const fresh = addEvent("fresh", at(-1));
    const first = await poll();
    expect(first.body.summary).toMatchObject({ eventsLoaded: 1, eventsWaiting: 60 });
    expect(fresh.processing_status).toBe("processed");

    // The old ones come due while more new events than a batch holds arrive every minute.
    let arrivals = 0;
    for (let minute = 30; minute < 42; minute += 1) {
      vi.setSystemTime(start + minute * MINUTE);
      for (let index = 0; index < 6; index += 1) addEvent(`new-${arrivals += 1}`, new Date(Date.now() - 1000 + index).toISOString());
      await poll();
    }
    expect(tables[TABLE.gdl].filter((row) => row.id.startsWith("old-") && row.processing_status === "pending")).toEqual([]);
  });

  it("claims an event once when two polls overlap, and a run that lost its lease cannot settle over its successor", async () => {
    addEvent("a", "2026-04-29T19:59:00Z");
    const [one, two] = await Promise.all([poll(), poll()]);
    expect([one, two].map((res) => res.body.summary.eventsLoaded).sort()).toEqual([0, 1]);
    expect(job("a")).toMatchObject({ status: "complete", attempts: 1 });
    expect(tables.player_forecast_goalie_start_observations).toHaveLength(1);

    addEvent("b", "2026-04-29T19:59:30Z");
    outage = (table, method) => {
      if (table === "tweet_projection_reports" && method === "POST") Object.assign(job("b"), { owner: "successor", attempts: 2 });
      return null;
    };
    const lost = await poll();
    expect(lost.statusCode).toBe(500);
    expect(job("b")).toMatchObject({ status: "running", owner: "successor", attempts: 2 });
  });

  it("spaces attempts of runs that died, instead of spending all eight at lease expiry", async () => {
    addEvent("a", "2026-04-29T20:00:00Z");
    outage = (table, method) => table === "tweet_pipeline_jobs" && method === "PATCH"
      || table === "tweet_projection_reports" && method === "POST" ? unavailable : null;
    // Five-minute leases first, then the schedule's longer waits.
    expect(await pollFor(140, "a")).toEqual([0, 6, 12, 21, 48, 129]);
  });

  it("lets an explicit replay end a long wait, but never a live lease", async () => {
    const event = addEvent("a", "2026-04-29T20:00:00Z");
    outage = (table, method) => table === "tweet_projection_reports" && method === "POST" ? unavailable : null;
    await pollFor(45, "a");
    expect(Date.parse(job("a").next_attempt_at) - Date.now()).toBeGreaterThan(60 * MINUTE);
    outage = () => null;
    Object.assign(job("a"), { status: "running", lease_expires_at: new Date(Date.now() + MINUTE).toISOString() });
    expect((await poll("gdl", { reprocess: "true", tweetId: event.tweet_id })).body.summary.eventsLoaded).toBe(0);
    Object.assign(job("a"), { status: "failed", lease_expires_at: null });
    expect((await poll("gdl", { reprocess: "true", tweetId: event.tweet_id })).body.summary.eventsLoaded).toBe(1);
    expect(event.processing_status).toBe("processed");
  });

  it.each(["gdl", "ccc"] as const)("reuses the first attempt's enrichment, so a %s retry cannot change the report", async (source) => {
    const event = addEvent("a", "2026-04-29T19:59:00Z", source);
    const reply = (body: string) => Response.json({ author_name: "x", author_url: `https://twitter.com/${event.username}`,
      html: `<blockquote><p>${body}</p>&mdash; x <a href="https://twitter.com/${event.username}/status/${event.tweet_id}">April 29, 2026</a></blockquote>` });
    oembed = () => reply("Canadiens Starting Goalie: Jakub Dobes");
    outage = (table, method) => table === "player_forecast_goalie_start_observations" || table === "rpc/capture_starter_board_goalies" && method === "POST" ? unavailable : null;
    expect((await poll(source)).statusCode).toBe(500);
    expect(event).toMatchObject({ processing_status: "pending", raw_payload: { lineSourceRetryEnrichment: { wrapper: { status: "success" } } } });
    const keys = tables.tweet_projection_reports.map((row) => row.report_key);
    expect(keys).toHaveLength(1);

    oembed = () => reply("Canadiens Starting Goalie: Jakub Dobes, edited later");
    outage = () => null;
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    const retried = await poll(source);
    expect(retried.statusCode, JSON.stringify(retried.body)).toBe(200);
    expect(tables.tweet_projection_reports.map((row) => row.report_key)).toEqual(keys);
    expect(tables.player_forecast_goalie_start_observations).toHaveLength(1);
    // The pin is a retry aid only: it reaches neither the finished event nor any snapshot.
    expect(JSON.stringify([event, tables.line_source_snapshots, tables.lines_ccc])).not.toContain("lineSourceRetryEnrichment");
  });
});

describe("what one poll costs the queue", () => {
  const start = Date.parse("2026-04-29T20:00:00Z"), at = (seconds: number) => new Date(start + seconds * 1000).toISOString();
  const waitingEvents = (count: number, source: Source, from = -10_000) => {
    for (let index = 0; index < count; index += 1) {
      const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      addEvent(id, at(from + index), source);
      tables.tweet_pipeline_jobs.push({ job_key: `ingest:${TABLE[source]}:${id}`, status: "failed", owner: null, lease_expires_at: null, attempts: 5,
        next_attempt_at: at(3600), payload: {}, failure_stage: "projection_storage", updated_at: at(-60) });
    }
  };
  const cost = async (source: Source) => {
    queueCalls = [];
    const res = await poll(source);
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    return { total: queueCalls.length, writes: queueCalls.filter((call) => call.startsWith("PATCH") || /^POST tweet/.test(call)).length, summary: res.body.summary };
  };

  it.each(["gdl", "ccc"] as const)("stays flat as the %s backlog grows, and a new post still gets through", async (source) => {
    // Ten past the hour, outside the leftover sweep; that is counted below.
    vi.setSystemTime(start + 10 * MINUTE);
    expect(await cost(source)).toMatchObject({ total: 1, writes: 0 });
    for (let index = 0; index < 5; index += 1) addEvent(`due-${index}`, at(-5 + index), source);
    // Two reads, then a claim, a finished row and a settled job for each of the five.
    expect(await cost(source)).toMatchObject({ total: 17, writes: 10 });

    for (const [count, idle, withNew, waiting] of [[60, 4, 9, 60], [500, 4, 9, 500], [2000, 7, 12, 2000]]) {
      for (const name of [TABLE[source], "tweet_pipeline_jobs", "tweet_projection_reports", "line_source_snapshots", "lines_ccc", "player_forecast_goalie_start_observations"]) tables[name] = [];
      waitingEvents(count!, source);
      expect(await cost(source), `${count} waiting`).toMatchObject({ total: idle, writes: 0, summary: { eventsWaiting: waiting, scanCapped: 0 } });
      const fresh = addEvent("fresh", at(-1), source);
      expect(await cost(source), `${count} waiting and one new`).toMatchObject({ total: withNew, summary: { eventsLoaded: 1 } });
      expect(fresh.processing_status).not.toBe("pending");
    }
  });

  it("holds its ceiling on a backlog past every cap, says so, and still reaches the newest post", async () => {
    waitingEvents(4000, "ccc");
    const fresh = addEvent("fresh", at(-1), "ccc");
    const result = await cost("ccc");
    expect(result.summary).toMatchObject({ eventsLoaded: 1, scanCapped: 1 });
    expect(fresh.processing_status).not.toBe("pending");
    // At most twelve reads before the claims: page, states, three id pages, the newest ids, three waiting pages, two states, rows.
    expect(result.total - 3).toBeLessThanOrEqual(12);
  });

  it("closes at most ten leftovers a run, and finishes the rest later", async () => {
    for (let index = 0; index < 35; index += 1) addEvent(`left-${String(index).padStart(2, "0")}`, new Date(start - 86_400_000 + index * 1000).toISOString());
    vi.setSystemTime(new Date("2026-04-29T20:01:00Z"));
    const left = () => tables[TABLE.gdl]!.filter((row) => row.processing_status === "pending").length;
    // The day's own queue is empty: one read. Then the leftover ids, their jobs, and two writes each for ten.
    expect(await cost("gdl")).toMatchObject({ total: 23, writes: 20, summary: { eventsStopped: 10 } });
    expect(left()).toBe(25);
    for (const expected of [15, 5, 0]) { await poll(); expect(left()).toBe(expected); }
  });

  it("closes at most ten exhausted events a run without holding back a new post", async () => {
    waitingEvents(30, "ccc");
    for (const row of tables.tweet_pipeline_jobs) Object.assign(row, { attempts: 8, next_attempt_at: at(-60) });
    const fresh = addEvent("fresh", at(-1), "ccc");
    expect((await cost("ccc")).summary).toMatchObject({ eventsLoaded: 1, eventsStopped: 10 });
    expect(fresh.processing_status).not.toBe("pending");
  });
});

describe("enrichment that was never obtained", () => {
  it("stays absent on a retry, because the first attempt already stored the plain text", async () => {
    const event = addEvent("a", "2026-04-29T20:00:00Z");
    oembed = () => new Response("", { status: 429 });
    expect((await poll()).body.summary).toMatchObject({ eventsDeferred: 1 });
    vi.setSystemTime(Date.now() + MINUTE);
    outage = (table) => table === "rpc/capture_starter_board_goalies" ? unavailable : null;
    expect((await poll()).statusCode).toBe(500);
    const keys = tables.tweet_projection_reports.map((row) => row.report_key);
    expect(keys).toHaveLength(1);
    outage = () => null;
    oembed = () => { throw new Error("The retry must not enrich again"); };
    // Past the oEmbed deferral's own five-minute wait.
    vi.setSystemTime(Date.now() + 10 * MINUTE);
    expect((await poll()).statusCode).toBe(200);
    expect(event.processing_status).toBe("processed");
    expect(tables.tweet_projection_reports.map((row) => row.report_key)).toEqual(keys);
  });
});

describe("a retry after puck drop on the same day", () => {
  const START = "2026-04-29T23:00:00Z";
  const stopCapture = () => { outage = (table) => table === "rpc/capture_starter_board_goalies" ? unavailable : null; };

  it.each(["interpreted", "older"])("never stores a pregame post through the %s path once the game has started", async (path) => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", String(path === "interpreted"));
    tables.games[0]!.startTime = START;
    vi.setSystemTime(new Date("2026-04-29T22:55:00Z"));
    const event = addEvent("a", "2026-04-29T22:55:00Z");
    stopCapture();
    expect((await poll()).statusCode).toBe(500);
    outage = () => null;
    rpcs = [];
    vi.setSystemTime(new Date(START));
    expect((await poll("gdl", { reprocess: "true", tweetId: event.tweet_id })).statusCode).toBe(200);
    expect(captures()).toEqual([]);
    expect(tables.player_forecast_goalie_start_observations).toEqual([]);
    // The post itself is kept.
    expect(event.processing_status).toBe("processed");
    expect(tables.line_source_snapshots.some((row) => row.tweet_id === event.tweet_id && row.status === "observed")).toBe(true);
    if (path === "interpreted") expect(tables.tweet_projection_reports).toHaveLength(1);
  });

  const observed = (at: string) => [expect.objectContaining({ available_at: new Date(at).toISOString() })];

  // The last game starts on the day the clocks change, an hour after 02:00 became 03:00.
  it.each([["2026-04-29", "2026-04-29T23:00:00Z"], ["2026-03-08", "2026-03-08T08:00:00Z"]])("draws the line at the start itself (%s)", async (date, start) => {
    const at = (minutes: number) => new Date(Date.parse(start) + minutes * MINUTE);
    for (const [minutes, stored] of [[-1, true], [0, false], [1, false]] as const) {
      tables.games = [{ id: GAME, date, startTime: start, homeTeamId: 8, awayTeamId: 14 }];
      for (const name of [TABLE.gdl, "tweet_pipeline_jobs", "player_forecast_goalie_start_observations", "line_source_snapshots", "tweet_projection_reports"]) tables[name] = [];
      const event = addEvent(`at${minutes}`, at(-3).toISOString());
      vi.setSystemTime(at(minutes));
      const res = await poll();
      expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
      expect(event.processing_status).toBe("processed");
      expect(tables.player_forecast_goalie_start_observations).toEqual(stored ? observed(event.received_at) : []);
      expect(res.body.summary.captureSkips).toEqual({ skippedAfterStart: stored ? 0 : 1, skippedUnknownStart: 0 });
    }
  });

  it("checks the start again for each row, so a slow first capture cannot carry a second one past it", async () => {
    tables.games[0]!.startTime = START;
    const other = { id: 8476883, fullName: "Andrei Vasilevskiy", lastName: "Vasilevskiy", position: "G", team_id: 14 };
    tables.players.push(other);
    tables.rosters.push({ ...tables.rosters[0]!, playerId: other.id, teamId: 14, players: other });
    addEvent("a", "2026-04-29T22:55:00Z");
    addEvent("b", "2026-04-29T22:56:00Z", "gdl", { text: "Lightning Starting Goalie: Andrei Vasilevskiy" });
    vi.setSystemTime(new Date("2026-04-29T22:59:59Z"));
    outage = (table) => { if (table === "rpc/capture_starter_board_goalies") vi.setSystemTime(new Date("2026-04-29T23:00:02Z")); return null; };
    const res = await poll();
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(tables.player_forecast_goalie_start_observations).toHaveLength(1);
    expect(res.body.summary.captureSkips).toEqual({ skippedAfterStart: 1, skippedUnknownStart: 0 });
  });

  it("holds a CCC retry to the start too", async () => {
    tables.games[0]!.startTime = START;
    vi.setSystemTime(new Date("2026-04-29T22:58:30Z"));
    const event = addEvent("a", "2026-04-29T22:55:00Z", "ccc");
    stopCapture();
    expect((await poll("ccc")).statusCode).toBe(500);
    outage = () => null;
    rpcs = [];
    vi.setSystemTime(new Date(START));
    const res = await poll("ccc");
    expect(res.body.summary.captureSkips).toEqual({ skippedAfterStart: 1, skippedUnknownStart: 0 });
    expect(event.processing_status).toBe("processed");
    expect(captures()).toEqual([]);
    expect(tables.player_forecast_goalie_start_observations).toEqual([]);
  });

  it("stores a post received after the start, which says so itself", async () => {
    tables.games[0]!.startTime = START;
    addEvent("a", "2026-04-29T23:05:00Z");
    vi.setSystemTime(new Date("2026-04-29T23:06:00Z"));
    await poll();
    expect(tables.player_forecast_goalie_start_observations).toEqual(observed("2026-04-29T23:05:00Z"));
  });

  it("follows a delayed start, and stores nothing for a game moved to another day", async () => {
    tables.games[0]!.startTime = "2026-04-30T00:30:00Z";
    const delayed = addEvent("delayed", "2026-04-29T22:55:00Z");
    vi.setSystemTime(new Date("2026-04-29T23:30:00Z"));
    await poll();
    expect(tables.player_forecast_goalie_start_observations).toEqual(observed(delayed.received_at));

    Object.assign(tables.games[0]!, { date: "2026-05-02", startTime: "2026-05-02T23:00:00Z" });
    const moved = addEvent("moved", "2026-04-29T23:31:00Z");
    vi.setSystemTime(new Date("2026-04-29T23:32:00Z"));
    rpcs = [];
    expect((await poll()).statusCode).toBe(200);
    expect(moved.processing_status).toBe("processed");
    expect(captures()).toEqual([]);
  });

  it.each(["interpreted", "older"])("leaves out a post whose game has no readable start, and counts it (%s path)", async (path) => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", String(path === "interpreted"));
    tables.games[0]!.startTime = null;
    const event = addEvent("a", "2026-04-29T20:00:00Z");
    const { summary } = (await poll()).body;
    expect(event.processing_status).toBe("processed");
    expect(captures()).toEqual([]);
    expect(path === "interpreted" ? summary.captureSkips : summary.playerForecastCapture).toMatchObject({ skippedAfterStart: 0, skippedUnknownStart: 1 });
    expect(console.warn).toHaveBeenCalledWith("forecast capture skipped", expect.stringContaining("skippedUnknownStart"));
  });

  it("finishes a retry whose capture was already stored before the start, without a second one", async () => {
    tables.games[0]!.startTime = START;
    vi.setSystemTime(new Date("2026-04-29T22:59:00Z"));
    const event = addEvent("a", "2026-04-29T22:55:00Z");
    outage = (table) => table === "rpc/enqueue_player_forecast_job" ? unavailable : null;
    expect((await poll()).statusCode).toBe(500);
    outage = () => null;
    vi.setSystemTime(new Date("2026-04-29T23:10:00Z"));
    expect((await poll()).statusCode).toBe(200);
    expect(event.processing_status).toBe("processed");
    expect(tables.player_forecast_goalie_start_observations).toHaveLength(1);
  });
});

describe("the historical cutoff", () => {
  const failStorage = () => { outage = (table, method) => table === "tweet_projection_reports" && method === "POST" ? unavailable : null; };

  it("gives a day-bounded event one last try before Eastern midnight, then stops it visibly and processes nothing after", async () => {
    vi.setSystemTime(new Date("2026-04-30T02:30:00Z")); // 22:30 ET
    const event = addEvent("a", "2026-04-30T02:30:00Z");
    failStorage();
    // 121 minutes would be 00:31 ET, so that wait ends at 23:58 instead.
    expect(await pollFor(88, "a")).toEqual([0, 1, 4, 13, 40, 88]);
    expect(event.processing_status).toBe("pending");
    outage = () => null;
    vi.setSystemTime(new Date("2026-04-30T04:01:00Z")); // 00:01 ET
    const after = await poll();
    expect(after.body.summary).toMatchObject({ eventsLoaded: 0, eventsStopped: 1 });
    expect(event.processing_status).toBe("failed");
    expect(job("a")).toMatchObject({ status: "failed", attempts: 6, payload: { retry: { ended: "day_closed", reason: "database_busy:57P03" } } });
    // The attempts before midnight had already stored the post's own snapshot; it stays as evidence.
    expect(tables.line_source_snapshots).toEqual([expect.objectContaining({ tweet_id: event.tweet_id, snapshot_date: "2026-04-29", status: "observed" })]);
    expect(tables.tweet_projection_reports).toEqual([]);
    expect(captures()).toEqual([]);
  });

  it("records why each of yesterday's leftovers stopped, counts them, and processes none", async () => {
    addEvent("never", "2026-04-30T03:59:50Z");
    addEvent("before-release", "2026-04-29T20:00:00Z");
    tables.tweet_pipeline_jobs.push({ job_key: `ingest:${TABLE.gdl}:before-release`, status: "failed", owner: null, lease_expires_at: null, attempts: 3,
      next_attempt_at: "2026-04-29T20:05:00.000Z", payload: {}, failure_stage: "projection_storage", updated_at: "2026-04-29T20:04:00.000Z" });
    addEvent("older-still", "2026-04-28T20:00:00Z");
    vi.setSystemTime(new Date("2026-04-30T14:02:00Z"));
    const res = await poll();
    expect(res.body.summary).toMatchObject({ eventsLoaded: 0, eventsStopped: 2 });
    expect(job("never").payload.retry).toMatchObject({ ended: "day_closed", reason: "never_attempted", attempt: 0 });
    expect(job("before-release").payload.retry).toMatchObject({ ended: "day_closed", reason: "not_recorded", stage: "projection_storage", attempt: 3 });
    expect(tables[TABLE.gdl].map((row) => row.processing_status)).toEqual(["failed", "failed", "pending"]);
    expect(tables.line_source_snapshots).toEqual([]);
    expect(captures()).toEqual([]);
  });

  it("completes a CCC retry after midnight as a rejected past-day report with no forecast or observation", async () => {
    vi.setSystemTime(new Date("2026-04-30T03:50:00Z")); // 23:50 ET
    const event = addEvent("a", "2026-04-30T03:50:00Z", "ccc");
    failStorage();
    await pollFor(4, "a", "ccc");
    outage = () => null;
    vi.setSystemTime(new Date("2026-04-30T04:05:00Z"));
    expect((await poll("ccc")).statusCode).toBe(200);
    expect(event).toMatchObject({ processing_status: "rejected", raw_payload: { linesCccProcessing: { nhlFilterReason: "report_date_mismatch" } } });
    expect(job("a", "ccc").status).toBe("complete");
    // Yesterday's accepted snapshot stays as stored, beside a rejected one for the day of the retry.
    expect(tables.lines_ccc.map((row) => [row.snapshot_date, row.status, row.game_id])).toEqual([["2026-04-29", "observed", GAME], ["2026-04-30", "rejected", null]]);
    expect(captures()).toEqual([]);
    expect(tables.player_forecast_goalie_start_observations).toEqual([]);
  });

  it.each(["gdl", "ccc"] as const)("replays a stopped %s event for its own day as history only", async (source) => {
    vi.setSystemTime(new Date("2026-04-30T03:50:00Z"));
    const event = addEvent("a", "2026-04-30T03:50:00Z", source);
    failStorage();
    await poll(source);
    outage = () => null;
    vi.setSystemTime(new Date("2026-04-30T04:10:00Z"));
    const res = await poll(source, { reprocess: "true", tweetId: event.tweet_id, date: "2026-04-29" });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(event.processing_status).toBe("processed");
    expect(tables.tweet_projection_reports).toEqual([expect.objectContaining({ report_date: "2026-04-29", game_id: GAME })]);
    expect(captures()).toEqual([]);
    expect(tables.player_forecast_goalie_start_observations).toEqual([]);
  });

  it("says a replay that fails after its day has ended is over, not waiting", async () => {
    vi.setSystemTime(new Date("2026-04-30T04:10:00Z"));
    const event = addEvent("a", "2026-04-30T03:50:00Z", "gdl", { processing_status: "failed" });
    failStorage();
    await poll("gdl", { reprocess: "true", tweetId: event.tweet_id, date: "2026-04-29" });
    expect(job("a").payload.retry).toMatchObject({ ended: "day_closed", attempt: 1, nextAttemptAt: null });
  });

  // Interpretation off: no retry jobs, and the older capture path writes the goalie row.
  it.each([
    ["winter", "2026-01-15T04:58:00Z", "2026-01-15T04:59:59Z", "2026-01-15T05:00:00Z", "2026-01-14"],
    ["the day clocks change", "2026-03-09T03:58:00Z", "2026-03-09T03:59:59Z", "2026-03-09T04:00:00Z", "2026-03-08"],
  ])("stops the older capture path at Eastern midnight in %s, and still stores the snapshot", async (_name, posted, before, after, date) => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "false");
    tables.games = [{ id: GAME, date, startTime: new Date(Date.parse(after) + 60 * MINUTE).toISOString(), homeTeamId: 8, awayTeamId: 14 }];
    const event = addEvent("a", posted);
    vi.setSystemTime(new Date(after));
    expect((await poll("gdl", { reprocess: "true", tweetId: event.tweet_id, date })).statusCode).toBe(200);
    expect(captures()).toEqual([]);
    expect(tables.player_forecast_goalie_start_observations).toEqual([]);
    expect(tables.line_source_snapshots).toEqual([expect.objectContaining({ tweet_id: event.tweet_id, snapshot_date: date, status: "observed", game_id: GAME })]);

    vi.setSystemTime(new Date(before));
    expect((await poll("gdl", { reprocess: "true", tweetId: event.tweet_id, date })).statusCode).toBe(200);
    expect(captures().map((call) => call.name)).toEqual(["capture_starter_board_goalies", "enqueue_player_forecast_job"]);
    expect(tables.player_forecast_goalie_start_observations).toHaveLength(1);
  });

  it("captures the same report when the retry succeeds before midnight, so the checks above can fail", async () => {
    vi.setSystemTime(new Date("2026-04-30T03:50:00Z"));
    addEvent("a", "2026-04-30T03:50:00Z");
    failStorage();
    await poll();
    outage = () => null;
    vi.setSystemTime(new Date("2026-04-30T03:51:00Z"));
    await poll();
    expect(captures().map((call) => call.name)).toEqual(["capture_starter_board_goalies", "enqueue_player_forecast_job"]);
  });
});

describe("the cleanup of expired posts", () => {
  const failed = (id: string, over: Row = {}, source: Source = "gdl") => {
    const row = { job_key: `ingest:${TABLE[source]}:${id}`, status: "failed", owner: "first-run", lease_expires_at: null, attempts: 3, next_attempt_at: "2026-04-30T03:58:00.000Z",
      payload: { note: "kept", retry: { class: "transient", reason: "timeout", stage: "projection_storage", attempt: 3, failedAt: "2026-04-30T03:30:00.000Z", nextAttemptAt: "2026-04-30T03:58:00.000Z", ended: null } },
      failure_stage: "projection_storage", updated_at: "2026-04-30T03:30:00.000Z", ...over };
    tables.tweet_pipeline_jobs.push(row);
    return row as Row;
  };
  const stopped = () => tables[TABLE.gdl].filter((row) => row.processing_status === "failed").map((row) => row.id);
  const evidence = () => structuredClone({ snapshots: tables.line_source_snapshots, ccc: tables.lines_ccc, reports: tables.tweet_projection_reports,
    observations: tables.player_forecast_goalie_start_observations, games: tables.games,
    events: tables[TABLE.gdl].map(({ processing_status: _status, updated_at: _at, ...kept }) => kept) });

  // Each day's first and last instants, and the neighbours that must be left alone.
  it.each([
    ["an ordinary day", "2026-04-29T04:00:00.000Z", "2026-04-30T04:00:00.000Z"],
    ["the 23-hour day", "2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z"],
    ["the 25-hour day", "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"],
  ])("covers exactly the Eastern day that ended: %s", async (_name, from, to) => {
    const at = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();
    addEvent("day-before", at(from, -1));
    addEvent("first", from);
    addEvent("last", at(to, -1));
    vi.setSystemTime(new Date(at(to, -1)));
    outage = (table) => table === "rpc/claim_tweet_pipeline_job" ? unavailable : null;
    await poll();
    expect(stopped()).toEqual([]);
    const today = addEvent("today", to);
    vi.setSystemTime(new Date(at(to, 1000)));
    await poll();
    expect(stopped()).toEqual(["first", "last"]);
    expect(today.processing_status).toBe("pending");
  });

  it.each(["2026-04-30", "2026-04-28"])("goes by the clock, not by a caller's date of %s", async (date) => {
    vi.setSystemTime(new Date("2026-04-30T01:00:00Z")); // 21:00 ET on 29 April; UTC already says the 30th
    addEvent("live", "2026-04-30T00:59:00Z");
    addEvent("older", "2026-04-27T20:00:00Z");
    await poll("gdl", { date });
    expect(stopped()).toEqual([]);
  });

  it("stops a retry that came due at midnight, changing nothing it had captured or tried", async () => {
    vi.setSystemTime(new Date("2026-04-30T03:30:00Z"));
    const event = addEvent("a", "2026-04-30T03:29:00Z", "gdl", { raw_payload: { fx: { id: 7 } } }), original = structuredClone(event);
    outage = (table) => table === "rpc/capture_starter_board_goalies" ? unavailable : null;
    await poll();
    outage = () => null;
    const before = { evidence: evidence(), job: structuredClone(job("a")) };
    expect(before.evidence.snapshots.length).toBeGreaterThan(0);
    expect(before.evidence.reports).toHaveLength(1);
    Object.assign(job("a"), { next_attempt_at: "2026-04-30T04:00:00.000Z" });
    vi.setSystemTime(new Date("2026-04-30T04:00:00Z"));
    expect((await poll()).body.summary).toMatchObject({ eventsLoaded: 0, eventsStopped: 1 });
    expect(event.processing_status).toBe("failed");
    expect(evidence()).toEqual(before.evidence);
    // Against intake itself: the only thing ever added to the post is the saved enrichment.
    const { lineSourceRetryEnrichment: saved, ...raw } = event.raw_payload;
    expect(saved).toBeDefined();
    expect({ ...event, raw_payload: raw }).toEqual({ ...original, processing_status: "failed", updated_at: expect.any(String) });
    const { retry, ...rest } = job("a").payload, { retry: was, ...restWas } = before.job.payload;
    expect(rest).toEqual(restWas);
    expect(retry).toEqual({ ...was, nextAttemptAt: null, ended: "day_closed" });
    expect(job("a")).toMatchObject({ status: "failed", attempts: 1, owner: before.job.owner, failure_stage: before.job.failure_stage });
    expect(captures().filter((call) => call.name === "enqueue_player_forecast_job")).toEqual([]);

    // Nothing scheduled ever takes it up again; only an explicit replay can.
    for (const later of ["2026-04-30T04:01:00Z", "2026-04-30T05:00:00Z", "2026-05-01T04:00:00Z"]) {
      vi.setSystemTime(new Date(later));
      expect((await poll()).body.summary).toMatchObject({ eventsLoaded: 0, eventsStopped: 0 });
    }
    expect(job("a").attempts).toBe(1);
  });

  it.each(["gdl", "ccc"] as const)("leaves a %s run that holds its lease across midnight to finish, as history", async (source) => {
    vi.setSystemTime(new Date("2026-04-30T03:59:58Z"));
    const event = addEvent("a", "2026-04-30T03:59:00Z", source);
    let other: any;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!other && request.method === "POST" && request.url.includes("/tweet_projection_reports")) {
        vi.setSystemTime(new Date("2026-04-30T04:00:05Z"));
        other = {};
        other = await poll(source);
      }
      return real(request);
    });
    const res = await poll(source);
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(other.body.summary.eventsStopped ?? 0).toBe(0);
    expect(event.processing_status).toBe("processed");
    expect(job("a", source)).toMatchObject({ status: "complete", attempts: 1 });
    expect(captures()).toEqual([]);
    expect(tables.player_forecast_goalie_start_observations).toEqual([]);
  });

  it("leaves a game still being played after midnight, and its pregame evidence, as they were", async () => {
    tables.games[0]!.startTime = "2026-04-30T02:30:00Z"; // 22:30 ET
    vi.setSystemTime(new Date("2026-04-30T02:00:00Z"));
    addEvent("pregame", "2026-04-30T01:59:00Z");
    await poll();
    expect(tables.player_forecast_goalie_start_observations).toHaveLength(1);
    addEvent("in-play", "2026-04-30T03:50:00Z");
    failed("in-play");
    const before = evidence();
    rpcs = [];
    vi.setSystemTime(new Date("2026-04-30T04:01:00Z"));
    await poll();
    expect(stopped()).toEqual(["in-play"]);
    expect(evidence()).toEqual(before);
    expect(captures()).toEqual([]);
  });

  it("names the dead run, not the failure before it, and keeps that failure", async () => {
    addEvent("a", "2026-04-30T03:29:00Z");
    const was = failed("a", { status: "running", attempts: 4, lease_expires_at: "2026-04-30T03:55:00.000Z" }).payload.retry;
    vi.setSystemTime(new Date("2026-04-30T04:01:00Z"));
    await poll();
    expect(job("a")).toMatchObject({ status: "failed", attempts: 4, payload: { note: "kept",
      retry: { ended: "day_closed", class: "unknown", reason: "lease_expired", attempt: 4, previous: { reason: was.reason, attempt: 3, failedAt: was.failedAt } } } });
  });

  it("does nothing the second time, and counts each post once when two polls overlap", async () => {
    for (const id of ["never", "tried"]) addEvent(id, "2026-04-30T03:29:00Z");
    failed("tried");
    vi.setSystemTime(new Date("2026-04-30T04:01:00Z"));
    const both = await Promise.all([poll(), poll()]);
    expect(both.reduce((sum, res) => sum + res.body.summary.eventsStopped, 0)).toBe(2);
    expect(vi.mocked(console.warn).mock.calls.filter(([text]) => text === "tweet event stopped")).toHaveLength(2);
    expect(job("never").attempts).toBe(0);
    expect(job("tried").attempts).toBe(3);
    const settled = structuredClone([tables[TABLE.gdl], tables.tweet_pipeline_jobs]);
    vi.setSystemTime(new Date("2026-04-30T05:01:00Z"));
    queueCalls = [];
    await poll();
    expect(queueCalls.filter((call) => !call.startsWith("GET"))).toEqual([]);
    expect([tables[TABLE.gdl], tables.tweet_pipeline_jobs]).toEqual(settled);
  });

  it("never marks a CCC post stopped only because its day ended", async () => {
    addEvent("a", "2026-04-29T20:00:00Z", "ccc");
    vi.setSystemTime(new Date("2026-04-30T04:01:00Z"));
    const res = await poll("ccc");
    expect(res.body.summary).toMatchObject({ eventsLoaded: 1, eventsStopped: 0 });
    expect(job("a", "ccc")).toMatchObject({ status: "complete", attempts: 1 });
    expect(captures()).toEqual([]);
  });
});
