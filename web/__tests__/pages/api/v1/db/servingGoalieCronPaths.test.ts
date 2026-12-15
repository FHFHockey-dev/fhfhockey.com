// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// These route rehearsals exercise the serving service-role PostgREST contract.
// A module request fails immediately, even if its exports would never be called.
const nativeModuleRequested = vi.hoisted(() => vi.fn());
vi.mock("lib/sources/goalieWriterConnection", () => {
  nativeModuleRequested();
  throw new Error("Serving cron evaluated the native goalie writer");
});
vi.mock("lib/NHL/server", () => ({
  getCurrentSeason: async () => ({ seasonId: 20252026 }),
  getTeams: async () => [
    { id: 8, name: "Montréal Canadiens", abbreviation: "MTL" },
    { id: 14, name: "Tampa Bay Lightning", abbreviation: "TBL" },
  ],
}));

type Row = Record<string, any>;
const serviceUrl = "https://fixture.invalid";
const now = "2026-04-30T16:00:00.000Z";
const posted = "2026-04-29T23:11:00.000Z";
const goalie = { id: 8482487, fullName: "Jakub Dobes", lastName: "Dobes", position: "G", team_id: 8 };
const tweet = "2049619999812391371";
const original = "2049619999812390000";
const text = "Canadiens Starting Goalie: Jakub Dobes";
const tableNames = [
  "cron_job_audit", "feature_switches", "line_source_ifttt_events", "lines_ccc_ifttt_events", "line_source_snapshots", "lines_ccc",
  "teams", "games", "rosters", "players", "fhfh_player_identities", "fhfh_player_identity_aliases",
  "tweet_player_memberships", "lineup_player_name_aliases", "lineup_unresolved_player_names",
  "tweet_pattern_review_items", "news_feed_items", "news_feed_item_players", "tweet_player_events",
  "tweet_projection_reports", "tweet_pipeline_jobs", "player_alias_digest_batches",
] as const;
let tables: Record<string, Row[]>;
let requests: { method: string; table: string; params: URLSearchParams; body: any }[];
let unexpected: string[];
let xReply: object | undefined;

function filterRow(row: Row, params: URLSearchParams) {
  return [...params].every(([key, clause]) => {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(key)) return true;
    // The rehearsal has no aliases. Nonempty alias OR queries need a dedicated fixture.
    if (key === "or") throw new Error("Unexpected nonempty OR query: " + clause);
    const [op, ...rest] = clause.split(".");
    const value = rest.join(".");
    const field = key.split("->>").reduce<any>((obj, part) => obj?.[part], row);
    switch (op) {
      case "eq": return String(field) === value || (Array.isArray(field) && JSON.stringify(field) === value);
      case "neq": return field != null && String(field) !== value;
      case "is": return value === "null" && field == null;
      case "in": return value.slice(1, -1).split(",").includes(String(field));
      case "gt": return field > value;
      case "gte": return field >= value;
      case "lt": return field < value;
      case "lte": return field <= value;
      case "like": return /[%*]$/.test(value) && String(field).startsWith(value.slice(0, -1));
      default: throw new Error("Unsupported fixture filter " + key + "=" + clause);
    }
  });
}

// Only replace transport. Routes, auth, audit, Supabase clients, source sync, parsing,
// candidate selection and persistence all run through their application entry points.
async function fixtureFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const url = new URL(req.url);
  const json = (data: unknown) => Response.json(data);
  if (url.origin === "https://api.x.com" && url.pathname === "/2/tweets/" + tweet && xReply) {
    expect(req.headers.get("authorization")).toBe("Bearer fixture-x");
    return json(xReply);
  }
  if (url.origin === "https://workers.invalid") {
    expect(req.method).toBe("POST");
    expect(req.headers.get("authorization")).toBe("Bearer fixture-cron");
    expect(url.searchParams.get("currentDayOnly")).toBe("true");
    const handler = url.pathname === "/api/v1/db/update-lines-ccc" ? (await import("pages/api/v1/db/update-lines-ccc")).default
      : url.pathname === "/api/v1/db/update-line-sources" ? (await import("pages/api/v1/db/update-line-sources")).default : null;
    if (!handler) throw new Error("Unexpected scheduler processor " + url.pathname);
    return json(await invoke(handler, url.pathname + url.search, req.method));
  }
  if (url.origin === "https://publish.twitter.com" && url.pathname === "/oembed") return new Response("", { status: 404 });
  if (url.origin !== serviceUrl || !url.pathname.startsWith("/rest/v1/")) throw new Error("Unexpected fixture request " + url);
  expect(req.headers.get("apikey")).toBe("fixture-service");
  const table = url.pathname.slice("/rest/v1/".length);
  const body = req.body ? await req.json() : null;
  requests.push({ method: req.method, table, params: url.searchParams, body });
  if (table === "rpc/sync_tweet_review_sources_v1") {
    for (const source of body.p_rows) {
      const stored = tables.tweet_pattern_review_items.find(row => row.dedupe_key === source.dedupe_key);
      if (stored) Object.assign(stored, source, { review_assignments: stored.review_assignments });
      else tables.tweet_pattern_review_items.push({ id: "review-" + source.tweet_id, ...source });
    }
    return json(null);
  }
  if (table === "rpc/claim_tweet_pipeline_job") {
    const job = tables.tweet_pipeline_jobs.find(row => row.job_key === body.p_key) ?? { job_key: body.p_key };
    Object.assign(job, { owner: body.p_owner, status: "running", lease_expires_at: "2026-05-01T00:00:00Z" });
    if (!tables.tweet_pipeline_jobs.includes(job)) tables.tweet_pipeline_jobs.push(job);
    return json(true);
  }
  const storage = tables[table];
  if (!storage) throw new Error("Unexpected PostgREST table " + table);
  let matching = storage.filter(row => filterRow(row, url.searchParams));
  if (req.method === "POST") {
    const conflict = url.searchParams.get("on_conflict");
    matching = (Array.isArray(body) ? body : [body]).map(row => {
      const existing = conflict && storage.find(other => other[conflict] === row[conflict]);
      if (existing) {
        if (!req.headers.get("prefer")?.includes("ignore-duplicates")) Object.assign(existing, row);
        return existing;
      }
      const inserted = { id: table + "-" + (storage.length + 1), ...row };
      storage.push(inserted);
      return inserted;
    });
  } else if (req.method === "PATCH") {
    matching.forEach(row => Object.assign(row, body));
  } else if (req.method === "DELETE") {
    tables[table] = storage.filter(row => !matching.includes(row));
  } else if (req.method === "HEAD") {
    return new Response(null, { headers: { "content-range": "*/" + matching.length } });
  } else if (req.method !== "GET") throw new Error("Unexpected method " + req.method);
  if (req.headers.get("accept")?.includes("vnd.pgrst.object")) return json(matching[0] ?? null);
  return json(matching.slice(0, Number(url.searchParams.get("limit") ?? matching.length)));
}

async function offlineFetch(input: RequestInfo | URL, init?: RequestInit) {
  try { return await fixtureFetch(input, init); }
  catch (error) { unexpected.push(String(error)); throw error; }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  for (const [key, value] of Object.entries({
    NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production", CRON_SECRET: "fixture-cron",
    NEXT_PUBLIC_SUPABASE_URL: serviceUrl, NEXT_PUBLIC_SUPABASE_PUBLIC_KEY: "fixture-public", SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
  })) vi.stubEnv(key, value);
  for (const key of ["GOALIE_INGEST_DATABASE_URL", "GOALIE_AUTOMATIC_DATABASE_URL", "GOALIE_EDITOR_DATABASE_URL",
    "TWEET_PIPELINE_INTERPRETATION_ENABLED", "TWEET_PIPELINE_PUBLISHING_ENABLED"]) vi.stubEnv(key, undefined);
  nativeModuleRequested.mockClear();
  tables = Object.fromEntries(tableNames.map(name => [name, []]));
  requests = [];
  unexpected = [];
  xReply = undefined;
  vi.stubGlobal("fetch", offlineFetch);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(unexpected).toEqual([]);
  expect(nativeModuleRequested).not.toHaveBeenCalled();
});

function publishing() {
  vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
  vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
}

async function invoke(handler: any, url: string, method = "GET", body?: unknown) {
  const query = Object.fromEntries(new URL(url, serviceUrl).searchParams);
  const res = { statusCode: 200, body: undefined as any, setHeader() {}, status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.body = value; return this; } };
  await handler({ method, url, query, body, headers: { host: "serving.invalid", authorization: "Bearer fixture-cron", "user-agent": "vercel-cron/1.0" } }, res);
  expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

function sourceEvent(account: string) {
  return { id: "fixture-event", source: "ifttt", username: account, source_account: account, source_group: "gdl_suite",
    source_key: "gamedaygoalies", text, processing_status: "pending", raw_payload: {}, tweet_id: tweet,
    tweet_created_at: posted, received_at: posted, link_to_tweet: "https://twitter.com/" + account + "/status/" + tweet };
}

const newsPath = "/api/v1/db/auto-news-feed-items?limit=300&daysBack=14&perSourceLimit=500";
const aliasPath = "/api/v1/db/replay-player-aliases";

describe("serving goalie cron paths without native credentials", () => {
  it("syncs a review from the scheduled News GET and persists both a new and a revised card", async () => {
    const news = (await import("pages/api/v1/db/auto-news-feed-items")).default;
    tables.teams.push({ id: 8, abbreviation: "MTL", name: "Montréal Canadiens" });
    tables.players.push(goalie);
    tables.line_source_snapshots.push({
      source_key: "gamedaygoalies", source_account: "GameDayGoalies", source_group: "gdl_suite", capture_key: "fixture-source",
      tweet_id: tweet, source_handle: "Reporter", source_url: "https://x.com/Reporter/status/" + tweet, raw_text: "Jakub Dobes will start tonight.",
      team_id: 8, team_abbreviation: "MTL", observed_at: posted, snapshot_date: posted.slice(0, 10), nhl_filter_status: "accepted",
      classification: "goalie_start", status: "observed", raw_payload: {},
    });
    const first = await invoke(news, newsPath);
    expect(first).toMatchObject({ success: true, dryRun: false, summary: { insertedCount: 1 } });
    expect(requests.find(r => r.table === "rpc/sync_tweet_review_sources_v1")?.body.p_rows).toEqual([
      expect.objectContaining({ tweet_id: tweet, source_row_key: "fixture-source" }),
    ]);
    const card = tables.news_feed_items[0];
    expect(card).toMatchObject({ source_review_item_id: "review-" + tweet, source_tweet_id: tweet });
    expect(tables.news_feed_item_players).toEqual([expect.objectContaining({ news_item_id: card.id, player_id: goalie.id })]);
    const headline = card.headline;
    card.headline = "obsolete headline";
    const second = await invoke(news, newsPath);
    expect(second.summary).toMatchObject({ insertedCount: 0, updatedCount: 1 });
    expect(tables.news_feed_items).toEqual([expect.objectContaining({ id: card.id, headline })]);
    const marker = requests.length;
    const unchanged = await invoke(news, newsPath);
    expect(unchanged.summary).toMatchObject({ insertedCount: 0, updatedCount: 0, unchangedCount: 1 });
    expect(requests.slice(marker).filter(r => ["news_feed_items","news_feed_item_players"].includes(r.table) && r.method !== "GET")).toEqual([]);
  });

  it("returns the serving skip from the scheduled alias GET with both pipeline flags absent", async () => {
    const alias = (await import("pages/api/v1/db/replay-player-aliases")).default;
    expect(await invoke(alias, aliasPath)).toMatchObject({ skipped: true });
    // The route reads its runtime switch (no row: OFF) and nothing else.
    expect(requests.filter(r => !["cron_job_audit", "feature_switches"].includes(r.table))).toEqual([]);
  });

  it.each(["GET", "POST"])("settles a verified relay and its owner-scoped job through the Sunday %s worker", async method => {
    publishing();
    vi.stubEnv("X_API_BEARER_TOKEN", "fixture-x");
    const alias = (await import("pages/api/v1/db/replay-player-aliases")).default;
    if (method === "POST") {
      vi.stubEnv("PLAYER_ALIAS_PENDING_PILOT_ONLY", "true");
      expect(await invoke(alias, aliasPath)).toMatchObject({ readOnly: true, dispatch: "approved_decision_only" });
    }
    const report = { key: "relay", text, date: "2026-04-29", gameId: 1,
      interpretation: { events: [] }, provenance: { relayTweetId: tweet, attributionStatus: "pending" } };
    tables.tweet_projection_reports.push({ report_key: report.key, payload: report, received_at: posted,
      attribution_attempts: 1, attribution_next_attempt_at: posted });
    xReply = { data: { id: tweet, referenced_tweets: [{ type: "retweeted", id: original }] },
      includes: { tweets: [{ id: original, text, created_at: posted, author_id: "author" }], users: [{ id: "author", username: "Reporter" }] } };
    const result = await invoke(alias, aliasPath, method, method === "POST" ? { action: "attribution" } : undefined);
    expect(result.attribution).toEqual({ resolved: 1, attempted: 1 });
    const url = "https://x.com/Reporter/status/" + original;
    expect(tables.tweet_projection_reports).toEqual([expect.objectContaining({
      report_key: "relay", report_date: "2026-04-29", game_id: 1, published_at: posted, attribution_attempts: 2,
      payload: expect.objectContaining({ originalUrl: url, originalPublishedAt: posted,
        provenance: expect.objectContaining({ originalTweetId: original, attributionStatus: "resolved" }) }),
    })]);
    const key = "attribution:relay";
    const claim = requests.find(r => r.table === "rpc/claim_tweet_pipeline_job")!;
    expect(claim.body).toMatchObject({ p_key: key, p_owner: expect.any(String) });
    const finish = requests.find(r => r.table === "tweet_pipeline_jobs" && r.method === "PATCH")!;
    expect(Object.fromEntries(finish.params)).toMatchObject({ owner: "eq." + claim.body.p_owner, job_key: "eq." + key });
    expect(tables.tweet_pipeline_jobs).toEqual([expect.objectContaining({ job_key: key, status: "complete", lease_expires_at: null })]);
  });

  it.each(["ccc", "gdl"])("persists an accepted %s Lines report and acknowledges the nonempty source queue", async source => {
    publishing();
    const ccc = source === "ccc";
    const events = ccc ? "lines_ccc_ifttt_events" : "line_source_ifttt_events";
    const snapshots = ccc ? "lines_ccc" : "line_source_snapshots";
    const handler = ccc ? (await import("pages/api/v1/db/update-lines-ccc")).default
      : (await import("pages/api/v1/db/update-line-sources")).default;
    const path = "/api/v1/db/" + (ccc ? "update-lines-ccc" : "update-line-sources") + "?date=2026-04-29&limit=10";
    tables[events].push(sourceEvent(ccc ? "CcCMiddleton" : "GameDayGoalies"));
    tables.rosters.push({ playerId: goalie.id, teamId: 8, seasonId: 20252026, is_current: true, created_at: "2025-09-01T00:00:00Z", players: goalie });
    tables.games.push({ id: 2025030111, date: "2026-04-29", homeTeamId: 8, awayTeamId: 14 });
    const result = await invoke(handler, path, "POST");
    expect(result.summary).toMatchObject({ eventsProcessed: 1, rowsUpserted: 1 });
    expect(tables[snapshots]).toEqual([expect.objectContaining({ tweet_id: tweet, team_id: 8, goalie_1_player_id: goalie.id })]);
    expect(tables.tweet_projection_reports).toEqual([expect.objectContaining({
      team_id: 8, report_date: "2026-04-29", payload: expect.objectContaining({ provenance: expect.objectContaining({ relayTweetId: tweet }) }),
    })]);
    const insert = requests.find(r => r.table === "tweet_projection_reports" && r.method === "POST");
    expect(insert?.params.get("on_conflict")).toBe("report_key");
    expect(tables[events][0].processing_status).toBe("processed");
    const retained = tables.tweet_projection_reports[0];
    retained.payload.receivedAt = "2026-04-29T23:10:59.000Z";
    const replay = await invoke(handler, path + "&reprocess=true&tweetId=" + tweet, "POST");
    expect(replay.summary.eventsProcessed).toBe(1);
    expect(tables.tweet_projection_reports).toEqual([expect.objectContaining({ report_key: retained.report_key,
      payload: expect.objectContaining({ receivedAt: "2026-04-29T23:10:59.000Z" }) })]);
    expect(tables.tweet_pipeline_jobs).toEqual([expect.objectContaining({ job_key: "ingest:" + events + ":fixture-event", status: "complete" })]);
  });
  it("dispatches all six capture retries from the scheduled Starter Board GET and commits a current-day GDL report", async () => {
    publishing();
    vi.setSystemTime(new Date("2026-04-29T23:20:00.000Z"));
    vi.stubEnv("STARTER_BOARD_SCHEDULER_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_CAPTURE_ENABLED", "true");
    vi.stubEnv("STARTER_BOARD_WORKER_ORIGIN", "https://workers.invalid");
    tables.line_source_ifttt_events.push(sourceEvent("GameDayGoalies"));
    tables.rosters.push({ playerId: goalie.id, teamId: 8, seasonId: 20252026, is_current: true, created_at: "2025-09-01T00:00:00Z", players: goalie });
    const cron = (await import("pages/api/internal/starter-board")).default;
    const result = await invoke(cron, "/api/internal/starter-board");
    expect(result).toMatchObject({ mode: "capture-only", capture: { attempted: 6, failed: 0 } });
    expect(tables.line_source_ifttt_events[0].processing_status).toBe("processed");
    expect(tables.tweet_projection_reports).toEqual([expect.objectContaining({ team_id: 8, report_date: "2026-04-29",
      payload: expect.objectContaining({ provenance: expect.objectContaining({ relayTweetId: tweet }) }) })]);
  });
});
