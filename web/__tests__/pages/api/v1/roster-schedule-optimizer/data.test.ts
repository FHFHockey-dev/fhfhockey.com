import { apiResolver } from "next/dist/server/api-utils/node/api-resolver";
import { createServer } from "node:http";
import { once } from "node:events";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ load: vi.fn(), select: vi.fn(), confirm: vi.fn(), snapshot: vi.fn(), fantraxRoster: vi.fn(), fantraxTeams: vi.fn(), fantraxChosen: vi.fn(), db: {} }));
vi.mock("lib/supabase/server", () => ({ default: mocks.db }));
vi.mock("lib/rosterScheduleData/planning", async importOriginal => ({
  ...await importOriginal<typeof import("lib/rosterScheduleData/planning")>(), loadPlanningData: mocks.load,
}));
vi.mock("lib/player-forecasts/forecastServingSource", async importOriginal => ({
  ...await importOriginal<typeof import("lib/player-forecasts/forecastServingSource")>(), selectForecastServingSource: mocks.select,
}));
vi.mock("lib/api/requireApiUser", () => ({ requireApiUser: vi.fn(async () => ({ id: "fixture-owner" })) }));
vi.mock("lib/integrations/providerSyncAccessServer", () => ({ requireProviderSyncAccess: vi.fn(async () => undefined) }));
vi.mock("lib/integrations/yahoo/planningConfirmations", () => ({ loadYahooPlanningConfirmations: mocks.confirm }));
vi.mock("lib/integrations/yahoo/rosterPlanning", () => ({ loadYahooPlanningSnapshot: mocks.snapshot }));
vi.mock("lib/integrations/fantrax/rosterRead", async importOriginal => ({
  ...await importOriginal<typeof import("lib/integrations/fantrax/rosterRead")>(), loadFantraxTeamRoster: mocks.fantraxRoster,
  listFantraxLeagueTeams: mocks.fantraxTeams, loadFantraxChosenTeamRoster: mocks.fantraxChosen,
}));
import * as publicRoute from "pages/api/v1/roster-schedule-optimizer/data";
import * as currentRoute from "pages/api/v1/roster-schedule-optimizer/yahoo-current-data";
import * as providerRoute from "pages/api/v1/roster-schedule-optimizer/provider";
import { decodePlanningDataTransport } from "lib/rosterScheduleData/planningDataTransport";
import { bridgeRunProofs, expandBridgeForecasts, PLANNING_RESPONSE_BYTE_BUDGET, PLANNING_STREAM_BYTE_LIMIT } from "lib/rosterScheduleData/bridgeForecastWire";
import { ForgeBridgeReadUnavailableError } from "lib/rosterScheduleData/planning";
import { FantraxIntegrationError } from "lib/integrations/fantrax/server";

const query = { seasonId: "20262027", startDate: "2026-10-15", endDate: "2026-10-21" };
const data = { players: [], games: [], forecasts: [], evidence: {} };
const native = { kind: "native", headId: "00000000-0000-4000-8000-000000000001", headRevision: 3,
  issuedAt: "2026-10-15T11:00:00.000Z", expiresAt: "2026-10-15T12:01:00.000Z", environment: {} };
function response() {
  const res: any = { code: 200, body: null, headers: {}, setHeader: vi.fn((k, v) => { res.headers[k] = v; }),
    status: vi.fn(code => { res.code = code; return res; }), end: vi.fn(), json: vi.fn(body => { res.body = body; return res; }) };
  return res;
}
async function request(changes = {}) {
  const res = response(); await publicRoute.default({ method: "GET", query, ...changes } as any, res); return res;
}
beforeEach(async () => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-15T12:00:00Z"));
  vi.stubEnv("PLAYER_FORECAST_NATIVE_CATALOG_HEAD_ID", "");
  const actual = await vi.importActual<typeof import("lib/player-forecasts/forecastServingSource")>("lib/player-forecasts/forecastServingSource");
  mocks.select.mockImplementation(actual.selectForecastServingSource);
  mocks.load.mockResolvedValue(data);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("/api/v1/roster-schedule-optimizer/data", () => {
  it("selects legacy before activation without a lookup and keeps today's caching", async () => {
    const res = await request();
    expect(res.code).toBe(200);
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith(mocks.db, 20262027, new Date());
    const source = await mocks.select.mock.results[0].value;
    expect(source).toMatchObject({ kind: "legacy", reason: "native_not_activated" });
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(mocks.db, { seasonId: 20262027, startDate: query.startDate, endDate: query.endDate },
      { now: new Date(), source, forgeDailyBridge: true, consumer: "rso", retryBridgeReadFailure: true, onBridgeRunProofs: expect.any(Function) });
    expect(res.headers["Cache-Control"]).toBe("public, s-maxage=300, stale-while-revalidate=300");
    expect(res.body.forecastSource).toEqual({ kind: "legacy", headRevision: null, expiresAt: null, reason: "native_not_activated" });
    expect(decodePlanningDataTransport(res.body.data)).toEqual(data);
  });

  it("passes the one native selection to planning and never lets a shared copy outlive the catalog", async () => {
    mocks.select.mockResolvedValue(native);
    const res = await request();
    expect(mocks.select).toHaveBeenCalledTimes(1);
    expect(mocks.load.mock.calls[0][2]).toEqual({ now: new Date(), source: native, forgeDailyBridge: true, consumer: "rso", retryBridgeReadFailure: true, onBridgeRunProofs: expect.any(Function) });
    expect(res.headers["Cache-Control"]).toBe("public, s-maxage=60, stale-while-revalidate=0");
    expect(res.body.forecastSource).toEqual({ kind: "native", headRevision: 3, expiresAt: native.expiresAt, reason: null });
    expect(decodePlanningDataTransport(res.body.data)).toEqual(data);
  });

  it.each(["empty", "legacy_flagged"] as const)("reports the %s fallback reason; RSO has no legacy forecasts to serve", async kind => {
    const source = { kind, reason: "native_catalog_expired", environment: { PLAYER_FORECAST_BASELINE_RELEASE_IDS: "" } };
    mocks.select.mockResolvedValue(source);
    const res = await request();
    expect(mocks.load.mock.calls[0][2]).toEqual({ now: new Date(), source, forgeDailyBridge: true, consumer: "rso", retryBridgeReadFailure: true, onBridgeRunProofs: expect.any(Function) });
    expect(res.headers["Cache-Control"]).toBe("public, s-maxage=300, stale-while-revalidate=300");
    expect(res.body.forecastSource).toEqual({ kind, headRevision: null, expiresAt: null, reason: "native_catalog_expired" });
  });

  it("rejects an invalid range before selecting a source and redacts load failures", async () => {
    const invalid = await request({ query: { ...query, endDate: "2026-10-14" } });
    expect(invalid.code).toBe(400); expect(mocks.select).not.toHaveBeenCalled();
    expect((await request({ method: "POST" })).code).toBe(405);
    mocks.load.mockRejectedValue(new Error("fixture-secret-database-url"));
    const failed = await request();
    expect(failed.code).toBe(503); expect(JSON.stringify(failed.body)).not.toContain("fixture-secret");
  });

  it("answers a retryable 503, never a 200 with no forecasts, when FORGE's required reads fail", async () => {
    mocks.load.mockRejectedValue(new ForgeBridgeReadUnavailableError());
    const res = await request();
    expect(res.code).toBe(503);
    expect(res.headers).toMatchObject({ "Cache-Control": "no-store", "Retry-After": "30" });
    // The client shows `error` verbatim and keeps the saved workspace (currentPlanningRead → capacityPlanningSnapshot).
    expect(res.body).toEqual({ success: false, code: "forge_forecasts_unavailable", retryable: true,
      error: "FORGE projections are temporarily unavailable; try again shortly. Your saved manual workspace is preserved." });
  });

  it("does not cache permission-bearing responses across policy revocation", async () => {
    mocks.select.mockResolvedValue(native);
    mocks.load.mockResolvedValue({ ...data, forecastManifest: { version: "planning-forecasts-v1", id: "synthetic-policy-1",
      seasonId: 20262027, asOf: new Date().toISOString(), rsoUsePolicy: { version: "rso-target-use-v1", revision: "synthetic-policy-1", bridgeRevisionIds: [] } } });
    const first = await request();
    expect(first.headers["Cache-Control"]).toBe("private, no-store");
    mocks.load.mockResolvedValue({ ...data, forecastManifest: { ...first.body.data.data.forecastManifest, id: "synthetic-policy-2",
      rsoUsePolicy: { version: "rso-target-use-v1", revision: "synthetic-policy-2", bridgeRevisionIds: [] } } });
    const revoked = await request();
    expect(revoked.headers["Cache-Control"]).toBe("private, no-store");
    expect(revoked.body.data.data.forecastManifest.id).toBe("synthetic-policy-2");
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it("sends interim bridge projections compactly beside the strict transport, rebuilt exactly by the client", async () => {
    const players = [{ id: "7", nhlId: 8470001, nhlTeamId: 10, rosterRevision: "roster-7", name: "Skater", teamAbbreviation: "TOR",
      eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater", availability: "free_agent", ownership: null, canDrop: true,
      holdValue: null, reserveEligibility: [] }];
    const games = [{ id: "2026020101", scheduleRevision: "schedule-101", date: "2026-10-16", startsAt: "2026-10-16T23:00:00.000Z",
      teamAbbreviation: "TOR", opponent: "MTL", home: true, status: "scheduled" }];
    const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Interim FORGE projection."],
      runs: [["forge-daily-bridge-v1:run-a", "forge-daily-bridge-v1:run-a", "forge-daily-bridge-v1:abc", "2026-10-15T11:00:00.000Z", "2026-10-15T11:00:00.000Z"]],
      rows: [["7", "2026020101", 0, "2026-10-16T23:00:00.000Z", { GOALS: 0.3, ASSISTS: 0.4 }, null, false, null]] };
    const forecasts = expandBridgeForecasts(wire, { players, games } as never);
    expect(forecasts).toHaveLength(1);
    mocks.load.mockResolvedValue({ ...data, players, games, forecasts });
    const res = await request();
    expect(res.code).toBe(200);
    const sent = JSON.parse(JSON.stringify(res.body));
    const decoded = decodePlanningDataTransport(sent.data);
    expect(decoded.forecasts).toEqual([]);
    expect(sent.bridgeForecasts.rows).toHaveLength(1);
    expect(expandBridgeForecasts(sent.bridgeForecasts, decoded)).toEqual(forecasts);
  });

  it("carries each served bridge run's proof on the wire, only for runs it carries, and none without the side channel", async () => {
    const players = [{ id: "7", nhlId: 8470001, nhlTeamId: 10, rosterRevision: "roster-7", name: "Skater", teamAbbreviation: "TOR",
      eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater", availability: "free_agent", ownership: null, canDrop: true,
      holdValue: null, reserveEligibility: [] }];
    const games = [{ id: "2026020101", scheduleRevision: "schedule-101", date: "2026-10-16", startsAt: "2026-10-16T23:00:00.000Z",
      teamAbbreviation: "TOR", opponent: "MTL", home: true, status: "scheduled" }];
    const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Interim FORGE projection."],
      runs: [["forge-daily-bridge-v1:run-a", "forge-daily-bridge-v1:run-a", "forge-daily-bridge-v1:abc", "2026-10-15T11:00:00.000Z", "2026-10-15T11:00:00.000Z"]],
      rows: [["7", "2026020101", 0, "2026-10-16T23:00:00.000Z", { GOALS: 0.3, ASSISTS: 0.4 }, null, false, null]] };
    const forecasts = expandBridgeForecasts(wire, { players, games } as never);
    const proof = { runId: "run-a", basis: "verified_producer_closure", releaseSha: null, closureSha256: "c".repeat(64) };
    mocks.load.mockImplementation(async (_db, _query, options) => {
      options.onBridgeRunProofs?.([proof, { ...proof, runId: "run-not-served" }]);
      return { ...data, players, games, forecasts };
    });
    const sent = JSON.parse(JSON.stringify((await request()).body));
    expect(sent.bridgeForecasts.proofs).toEqual([proof]);
    expect(bridgeRunProofs(sent.bridgeForecasts)).toEqual([proof]);
    // The proof is wire metadata only: the strict transport and the rebuilt forecasts never carry it.
    expect(JSON.stringify(sent.data)).not.toContain("closureSha256");
    expect(expandBridgeForecasts(sent.bridgeForecasts, decodePlanningDataTransport(sent.data))).toEqual(forecasts);
    mocks.load.mockResolvedValue({ ...data, players, games, forecasts });
    expect(JSON.parse(JSON.stringify((await request()).body)).bridgeForecasts).not.toHaveProperty("proofs");
  });

  it.each([
    ["public", "gzip", publicRoute], ["public", "gzip;q=0, identity", publicRoute],
    ["current", "gzip", currentRoute], ["provider", "gzip", providerRoute],
  ] as const)("streams the complete oversized %s envelope over HTTP with Accept-Encoding %s", async (kind, encoding, route) => {
    vi.useRealTimers();
    const utf8 = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
    // Non-ASCII names: about 3.7 MB of UTF-8 in the strict transport but only about 2 M characters.
    const players = Array.from({ length: 3600 }, (_, index) => ({ id: String(index + 1), nhlId: 8470000 + index, nhlTeamId: 10,
      rosterRevision: `roster-${index}`, name: `Ž${"ø".repeat(399)}`, teamAbbreviation: "TOR", eligiblePositions: ["C"], eligibilityVerified: true,
      playerClass: "skater", availability: "free_agent", ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }));
    const games = ["2026020101", "2026020102"].map((id, index) => ({ id, scheduleRevision: `schedule-${id}`, date: `2026-10-1${6 + index}`,
      startsAt: `2026-10-1${6 + index}T23:00:00.000Z`, teamAbbreviation: "TOR", opponent: "MTL", home: true, status: "scheduled" }));
    const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Interim FORGE projection."],
      runs: [["forge-daily-bridge-v1:run-a", "forge-daily-bridge-v1:run-a", "forge-daily-bridge-v1:abc", "2026-10-15T11:00:00.000Z", "2026-10-15T11:00:00.000Z"]],
      rows: games.flatMap(game => players.map(player => [player.id, game.id, 0, game.startsAt, { GOALS: 0.3, ASSISTS: 0.4, SHOTS: 2.7 }, null, false, null])) };
    const forecasts = expandBridgeForecasts(wire, { players, games } as never);
    expect(forecasts).toHaveLength(7200);
    const loaded = { ...data, players, games, forecasts };
    const nonce = "12345678-1234-4123-8123-123456789012";
    mocks.load.mockResolvedValue(loaded);
    mocks.confirm.mockResolvedValue({ data: loaded, expiresAt: null });
    mocks.snapshot.mockResolvedValue({ snapshot: { ...loaded, context: { seasonId: 20262027 } }, capabilities: { roster: true } });
    const server = createServer((req, res) => {
      void apiResolver(req, res, query, route, { dev: false, previewModeId: "", previewModeEncryptionKey: "", previewModeSigningKey: "" }, false);
    });
    server.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      const response = await fetch(`http://127.0.0.1:${address.port}`, { method: kind === "public" ? "GET" : "POST",
        headers: { "Accept-Encoding": encoding, "Content-Type": "application/json" },
        ...(kind === "public" ? {} : { body: JSON.stringify({ ...query, provider: "yahoo", teamId: "team", leagueId: "league", nonce }) }) });
      expect(response.status).toBe(200);
      const sent = await response.json();
      expect(sent.bridgeForecasts.rows).toHaveLength(7200);
      expect(utf8(sent)).toBeGreaterThan(4_000_000);
      expect(response.headers.get("content-encoding")).toBe(encoding === "gzip" ? "gzip" : null);
      expect(response.headers.get("transfer-encoding")).toBe("chunked");
      expect(sent.bridgeForecasts.rows).toEqual(wire.rows);
      const decoded = kind === "provider" ? sent.snapshot : decodePlanningDataTransport(sent.data);
      expect(expandBridgeForecasts(sent.bridgeForecasts, decoded)).toEqual(forecasts);
      expect(mocks.load).toHaveBeenCalledTimes(kind === "provider" ? 0 : 1);
      expect(mocks.confirm).toHaveBeenCalledTimes(kind === "current" ? 1 : 0);
      expect(mocks.snapshot).toHaveBeenCalledTimes(kind === "provider" ? 1 : 0);
      if (kind !== "public") {
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("vary")).toMatch(/Authorization, Cookie, Accept-Encoding/i);
      }
      if (kind === "provider") expect(sent.capabilities).toEqual({ roster: true });
      if (kind === "current") expect(sent.read).toMatchObject({ nonce, principalId: "fixture-owner", teamId: "team" });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
  it("echoes the exact current generation and server evaluation instant without shared caching", async () => {
    const firstNonce = "00000000-0000-4000-8000-000000000001", secondNonce = "00000000-0000-4000-8000-000000000002";
    const first = await request({ headers: { "x-rso-read-nonce": firstNonce } });
    expect(first.body.read).toEqual({ nonce: firstNonce, evaluatedAt: "2026-10-15T12:00:00.000Z" });
    expect(first.headers["Cache-Control"]).toBe("private, no-store");
    vi.setSystemTime(new Date("2026-10-15T12:00:05Z"));
    const second = await request({ headers: { "x-rso-read-nonce": secondNonce } });
    expect(second.body.read).toEqual({ nonce: secondNonce, evaluatedAt: "2026-10-15T12:00:05.000Z" });
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it("stops writing when a client disconnects during a forecast stream", async () => {
    mocks.load.mockResolvedValue({ ...data, evidence: { schedule: { source: "fixture", asOf: null, seasonId: null,
      completeness: "complete", limitations: ["x".repeat(PLANNING_RESPONSE_BYTE_BUDGET)] } } });
    const res = Object.assign(new Writable({ write(_chunk, _encoding, done) { done(new Error("Connection closed")); } }),
      { getHeader: vi.fn(), setHeader: vi.fn(), json: vi.fn() });
    await publicRoute.default({ method: "GET", headers: {}, query } as never, res as never);
    expect(res.destroyed).toBe(true);
    expect(res.json).not.toHaveBeenCalled();
    expect(mocks.load).toHaveBeenCalledOnce();
  });

  it("rejects a whole provider envelope above the decoded ceiling before sending data", async () => {
    mocks.snapshot.mockResolvedValue({ snapshot: null, capabilities: {}, limitations: ["x".repeat(PLANNING_STREAM_BYTE_LIMIT)] });
    const res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: { ...query, provider: "yahoo", teamId: "team" } } as never, res);
    expect(res.code).toBe(503);
    expect(res.body).toMatchObject({ success: false, code: "planning_range_too_large" });
    expect(res.body).not.toHaveProperty("snapshot");
  });
  // RSO Fantrax lane: the roster read sits behind a default-off gate; without it the 409 stands for every Fantrax body.
  it("keeps the Fantrax 409 unless the roster-read gate is on, then answers with the roster or a curated error", async () => {
    const fantraxBody = { provider: "fantrax", read: "roster", teamId: "team", date: "2026-10-15" };
    let res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: fantraxBody } as never, res);
    expect(res.code).toBe(409);
    expect(res.body).toMatchObject({ success: false, capabilities: { roster: false } });
    expect(mocks.fantraxRoster).not.toHaveBeenCalled();
    vi.stubEnv("FANTRAX_RSO_ROSTER_READ", "true");
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: { ...fantraxBody, ...query, read: undefined } } as never, res);
    expect(res.code).toBe(409);
    mocks.fantraxRoster.mockResolvedValueOnce({ players: [] });
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: fantraxBody } as never, res);
    expect(res.code).toBe(200);
    expect(mocks.fantraxRoster).toHaveBeenCalledWith(expect.objectContaining({ userId: "fixture-owner", teamId: "team", date: "2026-10-15" }));
    mocks.fantraxRoster.mockRejectedValueOnce(new FantraxIntegrationError("Fantrax does not list this team as yours; its roster was not loaded.", 403, "FANTRAX_TEAM_NOT_OWNED"));
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: fantraxBody } as never, res);
    expect(res.code).toBe(403);
    expect(res.body).toMatchObject({ success: false, code: "FANTRAX_TEAM_NOT_OWNED" });
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: { ...fantraxBody, date: undefined } } as never, res);
    expect(res.code).toBe(400);
    vi.unstubAllEnvs();
  });
  it("routes the quick league-ID reads only behind the same gate, for the signed-in user, with curated errors", async () => {
    const teamsBody = { provider: "fantrax", read: "league-teams", leagueId: "leagueA01" };
    const chosenBody = { provider: "fantrax", read: "chosen-roster", leagueId: "leagueA01", teamKey: "ta", date: "2026-10-15", period: 4 };
    let res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: teamsBody } as never, res);
    expect(res.code).toBe(409);
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: chosenBody } as never, res);
    expect(res.code).toBe(409);
    expect(mocks.fantraxTeams).not.toHaveBeenCalled();
    expect(mocks.fantraxChosen).not.toHaveBeenCalled();
    vi.stubEnv("FANTRAX_RSO_ROSTER_READ", "true");
    mocks.fantraxTeams.mockResolvedValueOnce({ access: "chosen_by_user", teams: [] });
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: teamsBody } as never, res);
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ success: true, league: { access: "chosen_by_user" } });
    expect(mocks.fantraxTeams).toHaveBeenCalledWith({ userId: "fixture-owner", leagueId: "leagueA01" });
    mocks.fantraxChosen.mockResolvedValueOnce({ access: "chosen_by_user", players: [] });
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: chosenBody } as never, res);
    expect(res.code).toBe(200);
    expect(mocks.fantraxChosen).toHaveBeenCalledWith(expect.objectContaining({ userId: "fixture-owner", leagueId: "leagueA01", teamKey: "ta", date: "2026-10-15", period: 4 }));
    expect(mocks.fantraxRoster).not.toHaveBeenCalled();
    mocks.fantraxChosen.mockRejectedValueOnce(new FantraxIntegrationError("Too many Fantrax league lookups; try again in 10 min.", 429, "FANTRAX_QUICK_READ_LIMITED", 600));
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: chosenBody } as never, res);
    expect(res.code).toBe(429);
    expect(res.body).toEqual({ success: false, error: "Too many Fantrax league lookups; try again in 10 min.", code: "FANTRAX_QUICK_READ_LIMITED", retryAfterSeconds: 600 });
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: { ...chosenBody, date: undefined } } as never, res);
    expect(res.code).toBe(400);
    vi.unstubAllEnvs();
  });
  it("serves the local sample only outside production: no linked-team read, answers marked as sample", async () => {
    vi.stubEnv("FANTRAX_RSO_ROSTER_READ", "true");
    vi.stubEnv("FANTRAX_RSO_ROSTER_FIXTURE", "true");
    vi.stubEnv("VERCEL_ENV", "");
    let res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: { provider: "fantrax", read: "roster", teamId: "team", date: "2026-10-15" } } as never, res);
    expect(res.code).toBe(409);
    expect(res.body).toMatchObject({ code: "FANTRAX_SAMPLE_LINKED_UNAVAILABLE" });
    expect(mocks.fantraxRoster).not.toHaveBeenCalled();
    mocks.fantraxTeams.mockResolvedValueOnce({ access: "chosen_by_user", teams: [] });
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: { provider: "fantrax", read: "league-teams", leagueId: "fixtureleague1" } } as never, res);
    expect(res.body).toMatchObject({ success: true, league: { sample: true } });
    expect(mocks.fantraxTeams).toHaveBeenCalledWith(expect.objectContaining({ fetchOptions: expect.objectContaining({ apiKey: "local-sample" }) }));
    vi.stubEnv("NODE_ENV", "production");
    mocks.fantraxRoster.mockResolvedValueOnce({ players: [], provenance: {} });
    res = response();
    await providerRoute.default({ method: "POST", headers: {}, body: { provider: "fantrax", read: "roster", teamId: "team", date: "2026-10-15" } } as never, res);
    expect(res.code).toBe(200);
    expect(res.body).toEqual({ success: true, roster: { players: [], provenance: {} } });
    vi.unstubAllEnvs();
  });
  it.each(["bad", ["00000000-0000-4000-8000-000000000001"]])("rejects malformed read correlation before selecting sources: %j", async nonce => {
    const res = await request({ headers: { "x-rso-read-nonce": nonce } });
    expect(res.code).toBe(400); expect(mocks.select).not.toHaveBeenCalled();
  });

});
