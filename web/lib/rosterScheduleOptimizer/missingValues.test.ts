import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "../player-forecasts/rsoUsePolicy.fixtures";
import { resolvePlanningContributions } from "../player-forecasts/planningContributions";
import { RESERVE_FORECAST_NOTES, type ReserveCode } from "../rosterScheduleData/bridgeForecastWire";
import { contributionLedger } from "./contributionLedger";
import { missingValueReader, playerMissingValue, unpricedStarts } from "./missingValues";
import { evaluatePlan } from "./planning";
import type { GameForecast, PlanIntent, PlanningPlayer, PlanningSnapshot } from "./planningTypes";

const KEYS = ["GOALS", "SAVES_GOALIE", "LOSSES_GOALIE"];
const policy = fixtureRsoPolicy(["fixture"], KEYS);
beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(policy); });
const intent: PlanIntent = { revision: 1, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk", goalieWindow: "any", goalieSplit: "mon_thu", alternativeCount: 5 };
const asOf = "2026-10-04T12:00:00Z", day = "2026-10-05";
/** Two centres and a goalie, one game each on 10-05; `b` also has the 10-06 game. */
function snapshot(timeZone: string): PlanningSnapshot {
  const players = [["a", "A", "C"], ["b", "B", "C"], ["g", "G", "G"]].map(([id, team, position], index): PlanningPlayer => ({ id, nhlId: index + 1, nhlTeamId: index + 11, rosterRevision: `r-${id}`,
    name: id, teamAbbreviation: team, eligiblePositions: [position], playerClass: position === "G" ? "goalie" : "skater", availability: "rostered", eligibilityVerified: true, ownership: 5,
    canDrop: true, holdValue: null, reserveEligibility: [] }));
  const games = [["A", day], ["B", day], ["G", day], ["B", "2026-10-06"]].map(([team, date]) => ({ id: `${team}-${date}`, scheduleRevision: `s-${team}-${date}`, date,
    startsAt: `${date}T23:00:00Z`, teamAbbreviation: team, opponent: "X", home: true, status: "scheduled" as const }));
  const data: PlanningSnapshot = { id: "s", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: day, endDate: "2026-10-06", timeZone, asOf }, players, games, forecasts: [],
    roster: players.map(player => ({ playerId: player.id, position: "active" })),
    rules: { lineupMode: "daily", rosterSlots: { C: 2, G: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1, periods: [], scoring: { mode: "points", weights: { GOALS: 3, SAVES_GOALIE: 0.2 }, categories: [] },
      goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none" }, unsupported: [] },
    lockedAssignments: [], realized: {}, opponent: null, evidence: { schedule: { source: "fixture", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } };
  data.forecasts = games.flatMap(game => players.filter(player => player.teamAbbreviation === game.teamAbbreviation).map((player): GameForecast => ({ playerId: player.id, gameId: game.id,
    stats: player.playerClass === "goalie" ? { SAVES_GOALIE: 28, LOSSES_GOALIE: null } : { GOALS: 0.5 }, conditioning: "unconditional", sourceKind: "detailed", sourceWatermark: "fixture",
    cutoffAt: "2026-10-04T00:00:00Z", issuedAt: "2026-10-04T00:00:00Z", expiresAt: game.startsAt, modelVersion: "fixture", revisionId: "r", ...fixtureRsoBound("fixture", "2026-10-04T00:00:00Z", KEYS),
    issuedContext: { version: "forge-issued-context-v1", playerId: player.id, gameId: game.id, nhlPlayerId: player.nhlId!, teamId: player.nhlTeamId!, seasonId: 20262027, scheduledAt: game.startsAt,
      scheduleRevision: game.scheduleRevision, rosterRevision: player.rosterRevision!, observedAt: "2026-10-04T00:00:00Z", scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] },
    allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, startProbability: player.playerClass === "goalie" ? 1 : null, confirmedStart: false, limitations: [] })));
  return data;
}
const of = (data: PlanningSnapshot, id: string) => data.forecasts.find(row => row.playerId === id && row.gameId.endsWith(day))!;
const read = (data: PlanningSnapshot) => missingValueReader(resolvePlanningContributions(data, { consumer: "rso", usePolicy: policy }));
const reserve = (data: PlanningSnapshot, id: string, code: ReserveCode) => Object.assign(of(data, id), { limitations: [RESERVE_FORECAST_NOTES[code]],
  stats: Object.fromEntries(Object.keys(of(data, id).stats).map(key => [key, null])), allowedUses: { assignment: false, totals: false, comparison: false, conditionalTieBreak: false } });

describe.each(["America/New_York", "UTC"])("why a value is missing (%s)", zone => {
  const cause = (id: string, change: (data: PlanningSnapshot) => void = () => {}, date = day) => {
    const data = snapshot(zone); change(data);
    return read(data)(id, `${data.players.find(player => player.id === id)!.teamAbbreviation ?? id.toUpperCase()}-${date}`);
  };
  it("says nothing about a known value, a true zero, a day with no game or a player listed Out", () => {
    expect(cause("a")).toBeNull();
    expect(cause("a", data => { of(data, "a").stats = { GOALS: 0 }; })).toBeNull();
    expect(cause("a", () => {}, "2026-10-06")).toBeNull();
    expect(cause("a", data => { data.forecasts = []; data.players[0].injury = { status: "IR", label: "Injured Reserve", note: null }; })).toBeNull();
  });
  it("says nothing about a game that has already started", () => {
    expect(cause("a", data => { data.forecasts = []; data.games[0].startsAt = "2026-10-04T11:00:00Z"; })).toBeNull();
  });
  it("tells each cause apart", () => {
    expect(cause("a", data => { data.forecasts = data.forecasts.filter(row => row.playerId !== "a"); })?.cause).toBe("no_projection");
    expect(cause("a", data => { of(data, "a").expiresAt = "2026-10-04T06:00:00Z"; })?.cause).toBe("out_of_date");
    expect(cause("a", data => { data.players[0].rosterRevision = "traded"; })?.cause).toBe("team_changed");
    expect(cause("a", data => { data.players[0].teamAbbreviation = null; })?.cause).toBe("team_changed");
    expect(cause("a", data => { reserve(data, "a", "skater:no_lineup_evidence"); })?.cause).toBe("not_in_lineup");
    expect(cause("a", data => { reserve(data, "a", "skater:uncertain"); })?.cause).toBe("status_unsettled");
    expect(cause("a", data => { reserve(data, "a", "skater:no_forge_line"); })?.cause).toBe("no_projection");
    expect(cause("g", data => { reserve(data, "g", "goalie:start_unknown"); })?.cause).toBe("start_unknown");
  });
  it("says exactly what is missing and when, never that a player is scratched or hurt (TJ #336)", () => {
    const absent = cause("a", data => { reserve(data, "a", "skater:no_lineup_evidence"); })!;
    const made = zone === "UTC" ? "Oct 4, 12:00 AM" : "Oct 3, 8:00 PM";
    expect(absent.text.replace(/\u202f/g, " ")).toBe(`Not listed in the lineup our projections used for this game (${made}), and we have no lineup news for it.`);
    const codes = Object.keys(RESERVE_FORECAST_NOTES) as ReserveCode[];
    for (const code of codes.filter(row => row.startsWith("skater:") && !["skater:confirmed_lineup", "skater:confirmed_out", "skater:roster_out"].includes(row))) {
      const row = cause("a", data => { reserve(data, "a", code); })!;
      expect(`${row.short} ${row.text}`).not.toMatch(/scratch|injur|hurt|\bhe\b|\bhis\b|FORGE/i);
      expect(row.cause).toBe(code === "skater:no_lineup_evidence" ? "not_in_lineup" : code === "skater:no_forge_line" ? "no_projection" : "status_unsettled");
    }
  });
  it("names the team's latest line chart and its date when the player has no place in it (TJ #336)", () => {
    const chart = (own?: string) => cause("a", data => { reserve(data, "a", "skater:no_lineup_evidence"); const player = data.players.find(row => row.id === "a")!, deployment = (asOf: string) => ({ line: "L1", powerPlayUnit: null, asOf, stale: false });
      data.players.push({ ...player, id: "mate", nhlId: 77, deployment: deployment("2026-10-03") }, { ...player, id: "gone", nhlId: 78, teamAbbreviation: "ZZZ", deployment: deployment("2026-10-04") });
      if (own) player.deployment = deployment(own); })!;
    for (const row of [chart(), chart("2026-10-01")]) {
      expect(row.short).toBe("Not in latest line chart");
      expect(row.text).toMatch(/^No line or pair in the latest line chart we have for [A-Z]+ \(Oct 3 game\), and no lineup news for this game\.$/);
    }
    expect(chart("2026-10-03").short).toBe("Not in the lineup we have");
  });
  it("names the scored stat one player's projection is missing, in plain words", () => {
    expect(cause("g", data => { data.rules.scoring.weights = { GOALS: 3, SAVES_GOALIE: 0.2, SHUTOUTS_GOALIE: 3 }; of(data, "g").stats.SHUTOUTS_GOALIE = null; }))
      .toEqual({ cause: "unscored_stat", short: "No shutouts", text: "We don't project shutouts, which your league scores." });
  });
  it("says a game is too far ahead, or that its date has no current forecast", () => {
    const far = (data: PlanningSnapshot) => { data.forecasts = []; data.context.endDate = "2026-10-20"; data.games[0] = { ...data.games[0], id: "A-2026-10-20", date: "2026-10-20", startsAt: "2026-10-20T23:00:00Z" }; };
    expect(cause("a", far, "2026-10-20")?.cause).toBe("too_far_ahead");
    expect(cause("a", data => { data.forecasts = []; data.evidence.forecasts = { ...data.evidence.schedule, editions: [{ date: day, state: "unavailable", issuedAt: null }] }; }))
      .toMatchObject({ cause: "out_of_date", short: "No current forecast" });
  });
  it("gives a player one cause for the range, and none when every remaining game is known", () => {
    const data = snapshot(zone), week = () => playerMissingValue(data, read(data), "b")?.cause ?? null;
    expect(week()).toBeNull();
    reserve(data, "b", "skater:no_lineup_evidence");
    data.forecasts = data.forecasts.filter(row => row.gameId !== "B-2026-10-06");
    expect(week()).toBe("not_in_lineup");
    data.players[1].teamAbbreviation = null;
    expect(week()).toBe("team_changed");
  });
  it.each(["outcome", "agp"] as const)("keeps the legal start and its AGP, and names the player and dates left out of the points (%s)", objective => {
    const data = snapshot(zone);
    data.forecasts = data.forecasts.filter(row => row.playerId !== "b");
    const plan = evaluatePlan(data, intent, objective, [], false), row = contributionLedger(data, plan, intent).get("b")!;
    expect([plan.activeGames, row.activeGames, row.projectedPoints]).toEqual([4, 2, null]);
    expect(plan.knownComparison?.knownValue).toBeCloseTo(1.5 + 5.6);
    expect(unpricedStarts(plan, read(data))).toEqual([{ playerId: "b", dates: [day, "2026-10-06"], missing: { cause: "no_projection", short: "No projection", text: "No projection for this game." } }]);
  });
  it.each(["outcome", "agp"] as const)("leaves a blocked slot out of the unpriced starts: a benched game is not a start (%s)", objective => {
    const data = snapshot(zone);
    data.rules.rosterSlots = { C: 1, G: 1, BN: 1 };
    data.lockedAssignments = [{ date: day, playerId: "a", slotId: "C#1" }];
    data.forecasts = data.forecasts.filter(row => row.playerId !== "b");
    const plan = evaluatePlan(data, intent, objective, [], false);
    expect(unpricedStarts(plan, read(data)).map(row => row.dates)).toEqual([["2026-10-06"]]);
  });
});
