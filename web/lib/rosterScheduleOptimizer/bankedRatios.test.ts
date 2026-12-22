import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "../player-forecasts/rsoUsePolicy.fixtures";
import { evaluatePlan } from "./planning";
import type { PlanIntent, PlanningSnapshot, StatLine } from "./planningTypes";

/** TJ #334: a banked ratio part that is missing is unknown, never zero. One goalie with one game left (27 saves on 30 shots,
 * 3 goals against, 60 minutes) in a league that scores GAA and SV%. */
const KEYS = ["SAVES_GOALIE", "SHOTS_AGAINST_GOALIE", "GOALS_AGAINST_GOALIE", "GOALIE_MINUTES"];
beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixtureRsoPolicy(["fixture"], KEYS)); });
const intent: PlanIntent = { revision: 1, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk", goalieWindow: "any", goalieSplit: "mon_thu", alternativeCount: 5 };
const banked = { SAVES_GOALIE: 50, SHOTS_AGAINST_GOALIE: 56, GOALS_AGAINST_GOALIE: 6, GOALIE_MINUTES: 120 };
const week = [{ gameKey: "477", week: 1, startDate: "2026-10-05", endDate: "2026-10-11" }];
function league(realized: StatLine, { asOf = "2026-10-08T12:00:00Z", startDate = "2026-10-08", matchupWeeks = week as PlanningSnapshot["matchupWeeks"], timeZone = "America/New_York", started = false } = {}): PlanningSnapshot {
  const cutoffAt = "2026-10-04T00:00:00Z", game = { id: "1", scheduleRevision: "s", date: "2026-10-09", startsAt: "2026-10-09T23:00:00Z", teamAbbreviation: "T", opponent: "X", home: true, status: "scheduled" as const };
  return { id: "s", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate, endDate: "2026-10-11", timeZone, asOf }, matchupWeeks,
    players: [{ id: "g", nhlId: 5, nhlTeamId: 9, rosterRevision: "r", name: "g", teamAbbreviation: "T", eligiblePositions: ["G"], playerClass: "goalie", availability: "rostered", eligibilityVerified: true, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }],
    roster: [{ playerId: "g", position: "active" }], games: [game, ...(started ? [{ ...game, id: "0", scheduleRevision: "s0", date: startDate, startsAt: new Date(Date.parse(asOf) - 3600000).toISOString(), status: "live" as const }] : [])],
    forecasts: [{ playerId: "g", gameId: "1", ...fixtureRsoBound("fixture", cutoffAt, KEYS), stats: { SAVES_GOALIE: 27, SHOTS_AGAINST_GOALIE: 30, GOALS_AGAINST_GOALIE: 3, GOALIE_MINUTES: 60 }, conditioning: "unconditional", sourceKind: "detailed", sourceWatermark: "w",
      cutoffAt, issuedAt: cutoffAt, expiresAt: game.startsAt, modelVersion: "fixture", revisionId: "r", issuedContext: { version: "forge-issued-context-v1", playerId: "g", gameId: "1", nhlPlayerId: 5, teamId: 9, seasonId: 20262027, scheduledAt: game.startsAt, scheduleRevision: "s",
        rosterRevision: "r", observedAt: cutoffAt, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] },
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, startProbability: 1, confirmedStart: false, limitations: [] }],
    rules: { lineupMode: "daily", rosterSlots: { G: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1, periods: [], scoring: { mode: "categories", weights: {}, categories: [
      { key: "GOALS_AGAINST_AVERAGE", direction: "lower", numerator: "GOALS_AGAINST_GOALIE", denominator: "GOALIE_MINUTES", multiplier: 60 },
      { key: "SAVE_PERCENTAGE", direction: "higher", numerator: "SAVES_GOALIE", denominator: "SHOTS_AGAINST_GOALIE" }, { key: "GOALS_AGAINST_GOALIE", direction: "lower" }] },
      goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none" }, unsupported: [] },
    lockedAssignments: [], realized, opponent: { roster: [], realized: banked, remaining: { SAVES_GOALIE: 0, SHOTS_AGAINST_GOALIE: 0, GOALS_AGAINST_GOALIE: 0, GOALIE_MINUTES: 0 } },
    evidence: { schedule: { source: "s", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } };
}
const own = (data: PlanningSnapshot) => { const plan = evaluatePlan(data, intent, "agp", [], false);
  return Object.fromEntries(plan.categoryResults.map(row => [row.key, row.own === null ? row.result : Math.round(row.own * 1000) / 1000])); };
const without = (...keys: Array<keyof typeof banked>) => Object.fromEntries(Object.entries(banked).filter(([key]) => !keys.includes(key as never)));

describe.each(["America/New_York", "UTC"])("banked ratio parts, midweek (%s)", timeZone => {
  it("pools both parts when both are banked", () => {
    expect(own(league(banked, { timeZone }))).toEqual({ GOALS_AGAINST_AVERAGE: 3, SAVE_PERCENTAGE: 0.895, GOALS_AGAINST_GOALIE: 9 });
  });
  it.each([
    ["GAA without minutes", without("GOALIE_MINUTES"), "GOALS_AGAINST_AVERAGE"],
    ["GAA without goals against", without("GOALS_AGAINST_GOALIE"), "GOALS_AGAINST_AVERAGE"],
    ["GAA without either", without("GOALS_AGAINST_GOALIE", "GOALIE_MINUTES"), "GOALS_AGAINST_AVERAGE"],
    ["SV% without shots", without("SHOTS_AGAINST_GOALIE"), "SAVE_PERCENTAGE"],
    ["SV% without saves", without("SAVES_GOALIE"), "SAVE_PERCENTAGE"],
    ["SV% without either", without("SAVES_GOALIE", "SHOTS_AGAINST_GOALIE"), "SAVE_PERCENTAGE"],
  ] as const)("%s is unknown, and the other ratio stays known", (_, realized, key) => {
    const result = own(league(realized, { timeZone })), other = key === "SAVE_PERCENTAGE" ? "GOALS_AGAINST_AVERAGE" : "SAVE_PERCENTAGE";
    expect(result[key]).toBe("unknown");
    expect(typeof result[other]).toBe("number");
  });
  it("reads a banked null as missing, and a reported ratio without its parts as banked", () => {
    expect(own(league({ ...banked, GOALIE_MINUTES: null }, { timeZone })).GOALS_AGAINST_AVERAGE).toBe("unknown");
    expect(own(league({ GOALS_AGAINST_AVERAGE: 2.5 }, { timeZone, asOf: "2026-10-04T12:00:00Z", startDate: "2026-10-05" })).GOALS_AGAINST_AVERAGE).toBe("unknown");
  });
  it("counts nothing banked at a true start of the week, whether the provider sends nothing or zeros", () => {
    const monday = { timeZone, asOf: "2026-10-05T12:00:00Z", startDate: "2026-10-05" };
    for (const realized of [{}, { GOALS_AGAINST_GOALIE: 0 }, { GOALS_AGAINST_AVERAGE: 0, SAVE_PERCENTAGE: null }] as StatLine[]) expect(own(league(realized, monday))).toMatchObject({ GOALS_AGAINST_AVERAGE: 3, SAVE_PERCENTAGE: 0.9 });
    // Once the goalie's own team has started a game that day, nothing banked is no longer certain.
    expect(own(league({}, { ...monday, asOf: "2026-10-05T23:30:00Z", started: true })).GOALS_AGAINST_AVERAGE).toBe("unknown");
  });
  it("uses the matchup week's start, not the planning range's, and the range when no week is known", () => {
    expect(own(league({}, { timeZone })).GOALS_AGAINST_AVERAGE).toBe("unknown");
    expect(own(league({}, { timeZone, asOf: "2026-10-04T12:00:00Z", startDate: "2026-10-05", matchupWeeks: undefined })).GOALS_AGAINST_AVERAGE).toBe(3);
  });
});
