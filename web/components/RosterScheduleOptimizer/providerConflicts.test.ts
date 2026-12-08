import { describe, expect, it } from "vitest";
import { supplementProviderRules } from "lib/rosterScheduleOptimizer/providerRules";
import type { ManagerRuleOverrides, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import { conflictSummary, withoutConflicts } from "./providerConflicts";

const snapshot = {
  context: { provider: "yahoo", leagueId: "l", teamId: "t", seasonId: 20262027, startDate: "2026-12-07", endDate: "2026-12-13", timeZone: "America/New_York" },
  rules: {
    lineupMode: "daily", rosterSlots: { C: 2, G: 2, BN: 4 }, acquisitionTiming: "same_day", acquisitionCost: 1,
    periods: [{ id: "yahoo-week-11", start: "2026-12-07T05:00:00Z", end: "2026-12-14T05:00:00Z", remaining: 3, source: "provider" }],
    lineupPeriods: [], scoring: { mode: "points", weights: { GOALS: 3 }, categories: [] },
    goalieMinimum: { required: 2, credited: null, counts: "starts", penalty: "none", periodStart: null, periodEnd: null }, unsupported: [],
  },
  id: "snapshot-0123456789abcdef", roster: [], players: [], games: [], lockedAssignments: [],
} as unknown as PlanningSnapshot;

describe("provider conflicts", () => {
  const overrides: ManagerRuleOverrides = {
    periods: [{ id: "week", start: "2026-12-07T00:00:00Z", end: "2026-12-13T23:59:59Z", remaining: 4, source: "manager" }],
    rosterSlots: { C: 3 }, goalieMinimum: { counts: "appearances", credited: 1 }, timeZone: "America/Chicago",
  } as ManagerRuleOverrides;

  it("names what differs in plain words", () => {
    const { conflicts } = supplementProviderRules(snapshot, overrides);
    expect(conflicts).toHaveLength(3);
    expect(conflictSummary(conflicts, "Yahoo")).toBe("Yahoo's weekly add limits, C slots and goalie counting differ from what you entered, so planning uses Yahoo's.");
    expect(conflictSummary([conflicts[0]], "Yahoo")).toBe("Yahoo's weekly add limits differ from what you entered, so planning uses Yahoo's.");
  });

  it("says which lineup lock the provider keeps", () => {
    const lock = "Manager lock for Cale Makar on 2026-12-09 conflicts with the provider lock for Cale Makar; provider lock retained and manager choice kept for review.";
    expect(conflictSummary([lock], "Yahoo")).toBe("Yahoo has its own lineup lock on Wed, Dec 9, so your lock for Cale Makar isn't used.");
  });

  it("clears only the entries the provider overrides, so the conflicts go", () => {
    const { conflicts } = supplementProviderRules(snapshot, overrides);
    const cleared = withoutConflicts(overrides, conflicts);
    expect(supplementProviderRules(snapshot, cleared).conflicts).toEqual([]);
    expect(cleared.periods).toBeUndefined();
    // Entries that filled a gap or matched stay.
    expect(cleared.goalieMinimum).toEqual({ credited: 1 });
    expect(cleared.timeZone).toBe("America/Chicago");
    expect(overrides.periods).toHaveLength(1);
  });
});
