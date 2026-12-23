import { describe, expect, it } from "vitest";
import { formatPeriodText } from "./homepageGameFormatting";
import { getHomepageGamePresentation, getHomepageGroupLabel, getHomepagePredictionNotice, placedMetricLine, placeHomepageGames } from "./homepageGamePresentation";

const card = (over: Record<string, unknown>) => getHomepageGamePresentation({
  id: 1, startTimeUTC: "2026-12-22T00:00:00Z", homeTeam: { abbrev: "BOS", score: 3 }, awayTeam: { abbrev: "NYR", score: 3 }, ...over,
})!;

describe("game state wording", () => {
  it("names a shootout, not a fifth period", () => {
    expect([formatPeriodText(5, "SO", false), formatPeriodText(4, "OT", false), formatPeriodText(3, "REG", false)]).toEqual(["Shootout", "Overtime", "3rd Period"]);
    expect(card({ gameState: "LIVE", periodDescriptor: { number: 5, periodType: "SO" }, clock: { timeRemaining: "00:00" } })).toMatchObject({ periodLabel: "Shootout", clock: null });
  });
  it.each([
    ["FUT", "PPD", "Postponed"], ["FUT", "POSTPONED", "Postponed"], ["FUT", "CNCL", "Canceled"], ["FUT", "CANCELLED", "Canceled"], ["LIVE", "SUSP", "Suspended"], ["LIVE", "SUSPENDED", "Suspended"],
    ["FUT", "OK", "Scheduled"], ["FUT", undefined, "Scheduled"], ["LIVE", "OK", "Live"], ["OFF", "OK", "Final"], ["PRE", "OK", "Pregame"],
  ])("labels %s with schedule state %s as %s", (gameState, gameScheduleState, label) => {
    const shown = card({ gameState, gameScheduleState });
    expect(shown.stateLabel).toBe(label);
    expect(shown.matchupLabel).toContain(`NYR at BOS, ${label}`);
    expect(shown.scheduleNote).toBe(["Postponed", "Suspended", "Canceled"].includes(label) ? label : null);
  });
  it("keeps the time of a suspended game's last values when they are old", () => {
    expect(card({ gameState: "LIVE", gameScheduleState: "SUSP", scoreNotUpdatedSince: "2026-12-22T01:00:00Z" }).stateLabel).toMatch(/^As of /);
  });
  it.each(["PPD", "CNCL"])("shows no odds, edge or projected goals for a %s game, and does not count it as missing them", (gameScheduleState) => {
    const analytics = { awayWinProbability: 0.43, homeWinProbability: 0.57, edgeTeamAbbreviation: "BOS", edgePercentagePoints: 5, awayProjectedGoals: 2.3, homeProjectedGoals: 2.8 };
    const shown = card({ gameState: "FUT", gameScheduleState, analytics }), on = card({ id: 2, gameState: "FUT", analytics });
    expect([shown.winPair, shown.edgeAvailable, shown.projectedGoalsAvailable, shown.predictionUnavailable, shown.pregame.winPair]).toEqual([null, false, false, false, false]);
    expect(shown.matchupLabel).not.toMatch(/probability|prediction/);
    expect([on.edgeAvailable, on.projectedGoalsAvailable]).toEqual([true, true]);
    expect(getHomepagePredictionNotice([shown, on])).toBeNull();
  });
  it("places a suspended game outside the live games, and never calls a list live when nothing in it is", () => {
    const live = { id: 1, gameState: "LIVE" }, stopped = { id: 2, gameState: "LIVE", gameScheduleState: "SUSP" }, over = { id: 3, gameState: "OFF" };
    expect(placeHomepageGames([live, stopped, over])).toEqual({ 1: "live", 2: "scheduled", 3: "final" });
    expect(getHomepageGroupLabel("scheduled", [stopped])).toBe("Scheduled and started");
    // A game suspended while the page is open keeps its place until the viewer comes back.
    expect([[live, stopped], [stopped], [stopped, over]].map((games) => getHomepageGroupLabel("live", games))).toEqual(["Live now", "Suspended", "Suspended and just finished"]);
  });
  it("holds a small-slate card's lines through scheduled, live, suspended and live again", () => {
    const analytics = { awayWinProbability: 0.43, homeWinProbability: 0.57, edgeTeamAbbreviation: "BOS", edgePercentagePoints: 5, awayProjectedGoals: 2.3, homeProjectedGoals: 2.8 };
    const shots = { homeShotsOnGoal: 20, awayShotsOnGoal: 18, shotsUpdatedAt: new Date().toISOString() };
    const steps = [{ gameState: "LIVE" }, { gameState: "LIVE", gameScheduleState: "SUSP" }, { gameState: "LIVE", gameScheduleState: "OK" }].map((over) =>
      card({ ...over, slatePlace: "scheduled", analytics: { ...analytics, ...shots }, pregameAnalytics: analytics }));
    expect(steps.map((step) => step.stateLabel)).toEqual(["Live", "Suspended", "Live"]);
    for (const step of steps) {
      expect(step.pregame).toEqual({ winPair: true, edge: true, projectedGoals: true });
      expect(placedMetricLine(step, step.pregame.edge || step.pregame.projectedGoals)).toBe("always");
      expect(step.winPair).toBeNull();
    }
  });
});
