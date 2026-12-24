import { expect, it } from "vitest";
import { correctFinishedWeek, weekCorrectedAt } from "./weekCorrection";
import { defaultWorkspace } from "./workspace";

const NOW = new Date("2026-12-22T17:00:00Z"), week = { ...defaultWorkspace(new Date("2026-12-14T15:00:00Z")), realized: { GOALS: 9 } };
week.context = { ...week.context, startDate: "2026-12-14", endDate: "2026-12-20" };
it("takes only the results from an edit", () => {
  const next = correctFinishedWeek(week, { ...week, realized: { GOALS: 10 }, intent: { ...week.intent, revision: 99 }, roster: [{ playerId: "x", position: "active" }] }, NOW);
  expect(next).toEqual({ ...week, realized: { GOALS: 10 }, managerRuleOverrides: { ...week.managerRuleOverrides, confirmedRuleNotes: ["rso-week-corrected:2026-12-14:2026-12-20:2026-12-22T17:00:00.000Z"] } });
  expect(weekCorrectedAt(next)).toBe(NOW.toISOString());
});
it("returns the same plan when the edit touches no result, or the league is connected", () => {
  expect(correctFinishedWeek(week, { ...week, intent: { ...week.intent, revision: 99 } }, NOW)).toBe(week);
  for (const provider of ["yahoo", "fantrax"] as const) { const connected = { ...week, context: { ...week.context, provider } }; expect(correctFinishedWeek(connected, { ...connected, realized: { GOALS: 10 } }, NOW)).toBe(connected); }
});
it("keeps one mark, for its own week only", () => {
  const twice = correctFinishedWeek(correctFinishedWeek(week, { ...week, realized: { GOALS: 10 } }, NOW), { ...week, realized: { GOALS: 11 } }, new Date("2026-12-23T17:00:00Z"));
  expect(twice.managerRuleOverrides!.confirmedRuleNotes).toHaveLength(1); expect(weekCorrectedAt(twice)).toBe("2026-12-23T17:00:00.000Z");
  expect(weekCorrectedAt({ ...twice, context: { ...twice.context, startDate: "2026-12-21", endDate: "2026-12-27" } })).toBeNull();
});
