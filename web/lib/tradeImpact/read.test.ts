import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import { readImpactData, seasonIdOf } from "./read";

const NOW = "2026-12-28T14:00:00.000Z", BRIDGE = "forge-daily-bridge-v1:trade-impact-test";
const issued = "2026-12-28T10:16:00.000Z", stats = { GOALS: 0.4, SHOTS_ON_GOAL: 3 };
const games = ["2026-12-28", "2026-12-29"].map((date, index) => ({ id: `g${index}`, scheduleRevision: `s${index}`, date, startsAt: `${date}T23:00:00.000Z`, teamAbbreviation: "BOS", opponent: "NYR", home: true, status: "scheduled" }));
const player = { id: "1", nhlId: 8470001, nhlTeamId: 6, rosterRevision: "r", name: "Secret Roster Name", teamAbbreviation: "BOS", eligiblePositions: ["C"], playerClass: "skater", availability: "unknown", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] };
const forecast = (game: typeof games[number], over = {}) => ({ playerId: "1", gameId: game.id, stats, conditioning: "unconditional", sourceKind: "detailed", sourceWatermark: "w", cutoffAt: issued, issuedAt: issued, expiresAt: game.startsAt, modelVersion: "v1", revisionId: BRIDGE,
  startProbability: null, confirmedStart: false, limitations: [], allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false },
  issuedContext: { version: "forge-issued-context-v1", playerId: "1", gameId: game.id, nhlPlayerId: 8470001, teamId: 6, seasonId: 20262027, scheduledAt: game.startsAt, scheduleRevision: game.scheduleRevision, rosterRevision: "r", observedAt: issued,
    scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] }, ...over });
let requests: [string, RequestInit][] = [];
function serve(forecasts: unknown[], evidence = {}) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { requests.push([url, init]);
    const data = { players: [player], games, forecasts, evidence, forecastManifest: { version: "planning-forecasts-v1", id: "m", seasonId: 20262027, asOf: NOW, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [BRIDGE], baselineChecksum: null,
      requiredOpportunities: 2, forecastedOpportunities: 2, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [BRIDGE] } } };
    return { ok: true, json: async () => ({ success: true, data, read: { nonce: (init.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: NOW } }) }; }));
}
beforeEach(() => { requests = []; vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("asks for dates and a season only: nothing about a player, roster, league, account or the visitor's own time zone", async () => {
  serve(games.map(game => forecast(game)));
  localStorage.setItem("fhfh:rso:workspace:v1:account", "Secret Roster Name");
  await readImpactData("2026-12-28", "2026-12-29", new AbortController().signal);
  expect(requests).toHaveLength(1);
  const [address, init] = requests[0], url = new URL(address, "https://example.test");
  expect(url.pathname).toBe("/api/v1/roster-schedule-optimizer/data");
  expect(Object.fromEntries(url.searchParams)).toEqual({ seasonId: "20262027", startDate: "2026-12-28", endDate: "2026-12-29", timeZone: "America/New_York" });
  expect(init.method).toBe("GET");
  expect(init.body).toBeUndefined();
  // One header beyond a normal same-origin request: a new random value that ties the answer to this read.
  expect(Object.keys(init.headers!)).toEqual(["X-RSO-Read-Nonce"]);
  expect((init.headers as Record<string, string>)["X-RSO-Read-Nonce"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(Object.keys(init).sort()).toEqual(["cache", "credentials", "headers", "method", "signal"]);
  await readImpactData("2026-12-28", "2026-12-29", new AbortController().signal);
  expect((requests[1][1].headers as Record<string, string>)["X-RSO-Read-Nonce"]).not.toBe((init.headers as Record<string, string>)["X-RSO-Read-Nonce"]);
});
it("returns admitted projections by player and date, on one named edition", async () => {
  serve(games.map(game => forecast(game)));
  const read = await readImpactData("2026-12-28", "2026-12-29", new AbortController().signal);
  expect(read.perGame["1"]).toEqual({ "2026-12-28": stats, "2026-12-29": stats });
  expect(read).toMatchObject({ edition: { status: "one", from: issued, to: issued }, forecastDates: ["2026-12-28", "2026-12-29"], asOf: NOW, teams: ["BOS"] });
});
it("trusts a date without games only when the server says its schedule is complete", async () => {
  const complete = async (evidence: object) => { serve(games.map(game => forecast(game)), evidence); return (await readImpactData("2026-12-28", "2026-12-29", new AbortController().signal)).scheduleComplete; };
  const schedule = { source: "s", asOf: NOW, seasonId: 20262027, completeness: "complete", limitations: [] };
  expect([await complete({ schedule }), await complete({ schedule: { ...schedule, completeness: "partial" } }), await complete({})]).toEqual([true, false, false]);
});
it("says so when the answer mixes editions", async () => {
  serve([forecast(games[0]), forecast(games[1], { issuedAt: "2026-12-27T10:16:00.000Z", cutoffAt: "2026-12-27T10:16:00.000Z" })]);
  expect((await readImpactData("2026-12-28", "2026-12-29", new AbortController().signal)).edition.status).toBe("mixed");
});
it("fails with the server's own reason instead of returning an empty comparison", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({ success: false, error: "FORGE projections are temporarily unavailable; try again shortly." }) })));
  await expect(readImpactData("2026-12-28", "2026-12-29", new AbortController().signal)).rejects.toThrow(/temporarily unavailable/);
});
it("names the season an autumn or spring date belongs to", () => { expect([seasonIdOf("2026-10-05"), seasonIdOf("2027-04-02")]).toEqual([20262027, 20262027]); });
it("keeps a goalie's confirmed start apart from the predicted chance, so RSO's rule can read both", async () => {
  const keeper = { ...player, eligiblePositions: ["G"], playerClass: "goalie" };
  serve([forecast(games[0], { startProbability: 0.7 }), forecast(games[1], { startProbability: null })]);
  const fetched = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { const response = await (fetched as any)(url, init); return { ok: true, json: async () => { const body = await response.json(); return { ...body, data: { ...body.data, players: [keeper] } }; } }; }));
  expect((await readImpactData("2026-12-28", "2026-12-29", new AbortController().signal)).startChance["1"]).toEqual({ "2026-12-28": { confirmedStart: false, startProbability: 0.7 }, "2026-12-29": { confirmedStart: false, startProbability: null } });
});
