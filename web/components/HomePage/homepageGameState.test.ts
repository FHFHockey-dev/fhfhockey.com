import { describe, expect, it } from "vitest";
import { formatPeriodText } from "./homepageGameFormatting";
import { getHomepageGamePresentation } from "./homepageGamePresentation";

const card = (over: Record<string, unknown>) => getHomepageGamePresentation({
  id: 1, startTimeUTC: "2026-12-22T00:00:00Z", homeTeam: { abbrev: "BOS", score: 3 }, awayTeam: { abbrev: "NYR", score: 3 }, ...over,
})!;

describe("game state wording", () => {
  it("names a shootout, not a fifth period", () => {
    expect([formatPeriodText(5, "SO", false), formatPeriodText(4, "OT", false), formatPeriodText(3, "REG", false)]).toEqual(["Shootout", "Overtime", "3rd Period"]);
    expect(card({ gameState: "LIVE", periodDescriptor: { number: 5, periodType: "SO" }, clock: { timeRemaining: "00:00" } })).toMatchObject({ periodLabel: "Shootout", clock: null });
  });
  it.each([
    ["FUT", "PPD", "Postponed"], ["FUT", "POSTPONED", "Postponed"], ["LIVE", "SUSP", "Suspended"], ["LIVE", "SUSPENDED", "Suspended"],
    ["FUT", "OK", "Scheduled"], ["FUT", undefined, "Scheduled"], ["LIVE", "OK", "Live"], ["OFF", "OK", "Final"], ["PRE", "OK", "Pregame"],
  ])("labels %s with schedule state %s as %s", (gameState, gameScheduleState, label) => {
    const shown = card({ gameState, gameScheduleState });
    expect(shown.stateLabel).toBe(label);
    expect(shown.matchupLabel).toContain(`NYR at BOS, ${label}`);
    expect(shown.scheduleNote).toBe(["Postponed", "Suspended"].includes(label) ? label : null);
  });
  it("keeps the time of a suspended game's last values when they are old", () => {
    expect(card({ gameState: "LIVE", gameScheduleState: "SUSP", scoreNotUpdatedSince: "2026-12-22T01:00:00Z" }).stateLabel).toMatch(/^As of /);
  });
});
