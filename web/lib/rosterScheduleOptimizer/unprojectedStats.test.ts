import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "../player-forecasts/rsoUsePolicy.fixtures";
import { missingValueReader, unprojectedSentence, unprojectedStatText } from "./missingValues";
import { evaluatePlan, gameForecastPointsReader, unprojectedStats } from "./planning";
import type { GameForecast, PlanIntent, PlanningPlayer, PlanningSnapshot } from "./planningTypes";

/** Chef's decision under TJ #331: a league that scores a stat nobody projects keeps its starts and shows the supported points. */
const KEYS = ["GOALS", "HITS", "SAVES_GOALIE", "LOSSES_GOALIE", "YAHOO_STAT_998"];
beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixtureRsoPolicy(["fixture"], KEYS)); });
const intent: PlanIntent = { revision: 1, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk", goalieWindow: "any", goalieSplit: "mon_thu", alternativeCount: 5 };
function league(weights: Record<string, number>, realized = {}): PlanningSnapshot {
  const asOf = "2026-10-05T12:00:00Z", cutoffAt = "2026-10-05T10:00:00Z", date = "2026-10-05", startsAt = `${date}T23:00:00Z`;
  const players = [["c", "C"], ["g", "G"]].map(([id, at], index): PlanningPlayer => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: id, name: id, teamAbbreviation: id.toUpperCase(), eligiblePositions: [at],
    playerClass: at === "G" ? "goalie" : "skater", availability: "rostered", eligibilityVerified: true, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
  return { id: "s", context: { provider: "yahoo", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: date, endDate: date, timeZone: "UTC", asOf }, players, roster: players.map(player => ({ playerId: player.id, position: "active" })),
    games: players.map(player => ({ id: player.id, scheduleRevision: player.id, date, startsAt, teamAbbreviation: player.teamAbbreviation!, opponent: "X", home: true, status: "scheduled" })),
    forecasts: players.map((player, index): GameForecast => ({ playerId: player.id, gameId: player.id, ...fixtureRsoBound("fixture", cutoffAt, KEYS), stats: player.playerClass === "goalie" ? { SAVES_GOALIE: 30, LOSSES_GOALIE: null } : { GOALS: 0.5, HITS: null },
      conditioning: "unconditional", sourceKind: "detailed", sourceWatermark: "f", cutoffAt, issuedAt: cutoffAt, expiresAt: startsAt, modelVersion: "fixture", revisionId: "r", issuedContext: { version: "forge-issued-context-v1", playerId: player.id, gameId: player.id,
        nhlPlayerId: index + 1, teamId: index + 1, seasonId: 20262027, scheduledAt: startsAt, scheduleRevision: player.id, rosterRevision: player.id, observedAt: cutoffAt, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] },
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, startProbability: player.playerClass === "goalie" ? 1 : null, confirmedStart: false, limitations: [] })),
    rules: { lineupMode: "daily", rosterSlots: { C: 1, G: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1, periods: [], scoring: { mode: "points", weights, categories: [] },
      goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none" }, unsupported: [] }, lockedAssignments: [], realized, opponent: null,
    evidence: { schedule: { source: "s", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } };
}
describe.each(["agp", "outcome"] as const)("a scored stat nobody projects (%s)", objective => {
  it("keeps legal starts and prices the supported stats, naming the one left out", () => {
    const data = league({ GOALS: 4, SAVES_GOALIE: 0.2, LOSSES_GOALIE: -2 }), plan = evaluatePlan(data, intent, objective, [], false);
    expect([plan.legal, plan.activeGames, plan.valueUnknownPlayerIds]).toEqual([true, 2, []]);
    expect(plan.projectedValue).toBeCloseTo(8, 9);
    expect(gameForecastPointsReader(data)("g", "g").expected).toBeCloseTo(6, 9);
    expect([unprojectedStats(data), unprojectedStatText(data)]).toEqual([["LOSSES_GOALIE"], "without goalie losses; may be too high"]);
    expect(missingValueReader(data)("g", "g")).toBeNull();
    expect(plan.limitations).toContain("Projected points leave out LOSSES_GOALIE: no projection carries it.");
  });
  it("says which way the total is off: too high when the missing stat costs points (Chef, 2026-12-22)", () => {
    const text = (extra: Record<string, number>) => { const data = league({ GOALS: 4, SAVES_GOALIE: 0.2, ...extra }); return [unprojectedStatText(data), unprojectedSentence(data)]; };
    expect(text({ LOSSES_GOALIE: -2 })).toEqual(["without goalie losses; may be too high", "We don't project goalie losses, so projected points may be too high."]);
    expect(text({ YAHOO_STAT_998: -1 })[1]).toBe("We don't project a stat your league scores, so projected points may be too high.");
    expect(text({ TAKEAWAYS: 1 })[1]).toBe("We don't project takeaways, so projected points may be too low.");
    expect(text({ LOSSES_GOALIE: -2, TAKEAWAYS: 1 })).toEqual(["without goalie losses and takeaways; may be too high or too low", "We don't project goalie losses and takeaways, so projected points may be too high or too low."]);
    expect(text({})).toEqual([null, null]);
  });
  it("still counts losses already banked", () => {
    expect(evaluatePlan(league({ GOALS: 4, SAVES_GOALIE: 0.2, LOSSES_GOALIE: -2 }, { GOALS: 1, LOSSES_GOALIE: 1 }), intent, objective, [], false).projectedValue).toBeCloseTo(4 + 8 - 2, 9);
  });
  it("does the same for a Yahoo stat with no name of ours, for both player classes", () => {
    const data = league({ GOALS: 4, SAVES_GOALIE: 0.2, YAHOO_STAT_998: 0.5 }), plan = evaluatePlan(data, intent, objective, [], false);
    expect([plan.legal, plan.activeGames, unprojectedStatText(data)]).toEqual([true, 2, "without a stat your league scores; may be too low"]);
    expect(plan.projectedValue).toBeCloseTo(8, 9);
  });
  it("never invents a zero: a class with no supported stat left, or one player's missing stat, stays unknown", () => {
    const only = league({ GOALS: 4, LOSSES_GOALIE: -2 });
    expect(evaluatePlan(only, intent, objective, [], false).valueUnknownPlayerIds).toEqual(["g"]);
    expect(unprojectedStats(only)).toEqual(["LOSSES_GOALIE"]);
    const hits = league({ GOALS: 4, HITS: 1, SAVES_GOALIE: 0.2 });
    expect(evaluatePlan(hits, intent, objective, [], false).valueUnknownPlayerIds).toContain("c");
    expect(unprojectedStats(hits)).toEqual([]);
  });
  it.each(["TAKEAWAYS", "GIVEAWAYS"])("does the same for %s, which other providers can score", key => {
    const data = league({ GOALS: 4, SAVES_GOALIE: 0.2, [key]: 1 });
    expect([evaluatePlan(data, intent, objective, [], false).projectedValue, unprojectedStatText(data)]).toEqual([expect.closeTo(8, 9), `without ${key.toLowerCase()}; may be too low`]);
  });
  it("uses the stat once any projection carries it", () => {
    const data = league({ GOALS: 4, SAVES_GOALIE: 0.2, LOSSES_GOALIE: -2 });
    data.forecasts[1].stats.LOSSES_GOALIE = 0.5;
    expect(unprojectedStats(data)).toEqual([]);
    expect(evaluatePlan(data, intent, objective, [], false).limitations.join()).not.toContain("leave out");
    expect(evaluatePlan(data, intent, objective, [], false).projectedValue).toBeCloseTo(7, 9);
  });
});
