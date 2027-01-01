import { describe, expect, it } from "vitest";
import { defaultWorkspace, moveToPlanningRange } from "./workspace";
import type { ManagerRuleOverrides, PlanningSnapshot } from "./planningTypes";
import { INFERRED_ACQUISITION_TIMING_KEY, INFERRED_ACQUISITION_TIMING_SOURCE, supplementProviderRules, withoutSupersededWeekEntries } from "./providerRules";
import { manualLineupConfirmation, planningInputIssues, rememberInputConfirmation } from "./inputReadiness";

function fixture(): PlanningSnapshot {
  const workspace = defaultWorkspace(new Date("2026-11-10T12:00:00Z"));
  return { id: "synthetic", context: { ...workspace.context, provider: "yahoo", timeZone: "UTC" },
    roster: [{ playerId: "7", position: "active" }], players: [], games: [], forecasts: [], lockedAssignments: [], realized: {}, opponent: null, evidence: {},
    rules: { ...workspace.rules, scoring: { mode: "points", weights: { GOALS: 3 }, categories: [] }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "week", start: "2026-11-09T00:00:00Z", end: "2026-11-16T00:00:00Z", remaining: 2, source: "provider" }] } };
}
const ids = (snapshot: PlanningSnapshot | null, overrides: ManagerRuleOverrides = {}, acquisitions = true) =>
  planningInputIssues(snapshot, overrides, { acquisitions }).map(issue => issue.id);

describe("planning input readiness", () => {
  it("uses supplied provider facts without a session acknowledgement", () => {
    const snapshot = fixture(), before = structuredClone(snapshot);
    expect(ids(snapshot, { timeZone: "UTC" })).toEqual([]);
    expect(snapshot).toEqual(before);
  });
  it("asks for unknown scoring and acquisition values rather than accepting them with a click", () => {
    const snapshot = fixture(); snapshot.rules.scoring.weights = {}; snapshot.rules.acquisitionTiming = "unknown";
    snapshot.rules.acquisitionCost = null; snapshot.rules.periods = [];
    const questions = planningInputIssues(snapshot, { timeZone: "UTC" }, { acquisitions: true });
    expect(questions.map(issue => issue.id)).toEqual(["scoring", "timing", "budget"]);
    expect(questions.every(issue => issue.confirmation === undefined)).toBe(true);
  });
  it("names the add-rule input still missing, so setting timing and adds per pickup alone says Adds left is needed", () => {
    const message = (snapshot: PlanningSnapshot) => planningInputIssues(snapshot, { timeZone: "UTC" }, { acquisitions: true })
      .find(issue => issue.id === "budget")?.message;
    const snapshot = fixture();
    snapshot.rules.periods = [{ ...snapshot.rules.periods[0], remaining: null, source: "manager" }];
    expect(message(snapshot)).toBe("Enter how many adds you have left this week.");
    snapshot.rules.acquisitionCost = null;
    expect(message(snapshot)).toBe("Enter adds used per pickup and how many adds you have left this week.");
    snapshot.rules.periods[0].remaining = 3;
    expect(message(snapshot)).toBe("Enter Adds used per pickup.");
    snapshot.rules.acquisitionCost = 1;
    expect(message(snapshot)).toBeUndefined();
  });
  it("T21 keeps the exact budget gate but never asks for a number in a known unlimited league", () => {
    const snapshot = fixture();
    snapshot.rules.periods = [{ ...snapshot.rules.periods[0], remaining: null, source: "manager", unlimited: true }];
    const issue = () => planningInputIssues(snapshot, {}, { acquisitions: true }).find(item => item.id === "budget");
    expect(issue()).toEqual({ id: "budget", target: "acquisitions", message: "Your league has no add limit, but adds for these dates aren't confirmed yet." });
    snapshot.rules.acquisitionCost = null;
    expect(issue()).toEqual({ id: "budget", target: "acquisitions", message: "Enter Adds used per pickup." });
  });
  it("T21 handles verified provider league unlimited without a period as wording only", () => {
    const snapshot = fixture(); snapshot.rules.periods = [];
    const issue = () => planningInputIssues(snapshot, {}, { acquisitions: true, verifiedUnlimited: true }).find(item => item.id === "budget");
    expect(issue()?.message).toBe("Your league has no add limit, but adds for these dates aren't confirmed yet.");
    expect(issue()?.target).toBe("acquisitions");
    snapshot.rules.acquisitionCost = null;
    expect(issue()?.message).toBe("Enter Adds used per pickup.");
    expect(planningInputIssues(snapshot, {}, { acquisitions: true }).find(item => item.id === "budget")?.message)
      .toBe("Enter adds used per pickup and how many adds you have left this week.");
  });
  it("T21 keeps numeric questions for unknown or mixed limits and changes no covered rule", () => {
    const snapshot = fixture();
    snapshot.rules.periods = [{ ...snapshot.rules.periods[0], remaining: null, source: "unknown", unlimited: true }];
    const issue = () => planningInputIssues(snapshot, {}, { acquisitions: true }).find(item => item.id === "budget");
    expect(issue()?.message).toBe("Enter how many adds you have left this week.");
    snapshot.rules.periods[0].source = "manager";
    snapshot.rules.periods.push({ ...snapshot.rules.periods[0], id: "finite", unlimited: undefined });
    expect(issue()?.message).toBe("Enter how many adds you have left this week.");
    snapshot.rules.periods.pop(); snapshot.rules.periods[0].remaining = 99;
    expect(issue()).toBeUndefined();
  });
  it("keeps the manager's add rules on a current Yahoo week with no reported limit, and clears the banner once Adds left is in", () => {
    // RSO symptom 5 (2026-12-17), checked on the current week: Yahoo infers same-day adds but reports no weekly limit, so
    // it supplies no add period and no cost. The manager's answers fill them; none is pruned as superseded on refresh.
    const yahoo = fixture(); yahoo.rules.acquisitionCost = null; yahoo.rules.periods = [];
    const budget = (overrides: ManagerRuleOverrides) => {
      const supplemented = supplementProviderRules(yahoo, overrides);
      expect(withoutSupersededWeekEntries(overrides, supplemented.superseded)).toBe(overrides);
      return planningInputIssues(supplemented.snapshot, { ...overrides, timeZone: "UTC" }, { acquisitions: true }).find(issue => issue.id === "budget")?.message;
    };
    expect(budget({})).toBe("Enter adds used per pickup and how many adds you have left this week.");
    const chosen: ManagerRuleOverrides = { acquisitionTiming: "same_day", acquisitionCost: 1 };
    expect(budget(chosen)).toBe("Enter how many adds you have left this week.");
    expect(budget({ ...chosen, periods: [{ id: "Period 1", start: "2026-11-09T00:00:00Z", end: "2026-11-16T00:00:00Z", remaining: 3, source: "manager" }] })).toBeUndefined();
  });
  it("keeps filled add rules for the same week on the next visit, and asks only for Adds left in a new week", () => {
    // TJ 2026-12-17: the add-rules banner kept coming back. Timing (league record) and Adds used per pickup carry on;
    // Adds left belongs to its week, because adds reset every Monday at 3:00 a.m. ET.
    const yahoo = fixture(); yahoo.rules.acquisitionCost = null; yahoo.rules.periods = [];
    const workspace = defaultWorkspace(new Date("2026-11-10T12:00:00Z"));
    workspace.context = { ...yahoo.context, startDate: "2026-11-09", endDate: "2026-11-15" };
    workspace.managerRuleOverrides = { timeZone: "UTC", acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "Period 1", start: "2026-11-09T00:00:00.000Z", end: "2026-11-16T00:00:00.000Z", remaining: 3, source: "manager" }] };
    const budget = (saved: typeof workspace) => planningInputIssues(supplementProviderRules({ ...yahoo, context: saved.context }, saved.managerRuleOverrides!).snapshot,
      saved.managerRuleOverrides, { acquisitions: true }).find(issue => issue.id === "budget")?.message;
    expect(budget(workspace)).toBeUndefined();
    const reopened = moveToPlanningRange(structuredClone(workspace), { startDate: "2026-11-09", endDate: "2026-11-15" }, "2026-11-10");
    expect(budget(reopened)).toBeUndefined();
    const nextWeek = moveToPlanningRange(workspace, { startDate: "2026-11-16", endDate: "2026-11-22" }, "2026-11-16");
    expect(nextWeek.managerRuleOverrides).toMatchObject({ acquisitionTiming: "same_day", acquisitionCost: 1 });
    expect(budget(nextWeek)).toBe("Enter how many adds you have left this week.");
  });
  it("needs no add-rule answers when Yahoo reports this week's adds left", () => {
    const yahoo = fixture();
    yahoo.rules.periods = [{ id: "yahoo-week-7", start: "2026-11-09T00:00:00Z", end: "2026-11-16T00:00:00Z", remaining: 4, source: "provider" }];
    expect(planningInputIssues(supplementProviderRules(yahoo, {}).snapshot, { timeZone: "UTC" }, { acquisitions: true }).map(issue => issue.id))
      .not.toContain("budget");
  });
  it("does not require acquisition details to inspect a no-acquisition lineup", () => {
    const snapshot = fixture(); snapshot.rules.acquisitionTiming = "unknown"; snapshot.rules.periods = [];
    expect(ids(snapshot, { timeZone: "UTC" }, false)).toEqual([]);
    expect(ids(snapshot, { timeZone: "UTC" })).toEqual(["timing", "budget"]);
  });
  it("retains explicit manual lineup settings across reload and unrelated player or scoring changes", () => {
    const snapshot = fixture(); snapshot.context.provider = "manual";
    expect(ids(snapshot)).toEqual(["lineup"]);
    const saved = rememberInputConfirmation({}, manualLineupConfirmation(snapshot));
    const reopened = structuredClone(snapshot); reopened.id = "new-read"; reopened.context.asOf = "2026-11-10T13:00:00Z";
    reopened.rules.scoring.weights.GOALS = 4; reopened.roster.push({ playerId: "8", position: "bench" });
    expect(ids(reopened, JSON.parse(JSON.stringify(saved)))).toEqual([]);
    reopened.rules.rosterSlots.C += 1;
    expect(ids(reopened, saved)).toEqual(["lineup"]);
  });
  // TJ 2026-12-19: a Yahoo league plans in the browser's time zone without asking, whatever zone it holds.
  it("never asks a Yahoo league to confirm its day boundary", () => {
    const snapshot = fixture();
    expect(ids(snapshot)).toEqual([]);
    snapshot.context.timeZone = "America/New_York";
    expect(ids(snapshot, { timeZone: "UTC" })).toEqual([]);
  });
  it("scopes add-timing confirmation to the inferred value and reuses existing exact-note answers", () => {
    const snapshot = fixture();
    snapshot.evidence[INFERRED_ACQUISITION_TIMING_KEY] = { source: INFERRED_ACQUISITION_TIMING_SOURCE, asOf: null, seasonId: snapshot.context.seasonId, completeness: "partial", limitations: ["Same-day inference"] };
    const issue = planningInputIssues(snapshot, { timeZone: "UTC" }, { acquisitions: true })[0];
    expect(issue.id).toBe("inferred-timing");
    const saved = rememberInputConfirmation({ timeZone: "UTC" }, issue.confirmation!.key);
    expect(ids(snapshot, saved)).toEqual([]);
    expect(ids(snapshot, { timeZone: "UTC", confirmedRuleNotes: ["Same-day inference"] })).toEqual([]);
    snapshot.rules.acquisitionTiming = "next_day"; snapshot.evidence[INFERRED_ACQUISITION_TIMING_KEY].limitations = ["Next-day inference"];
    expect(ids(snapshot, saved)).toEqual(["inferred-timing"]);
    expect(ids(snapshot, saved, false)).toEqual([]);
  });
  it("remembers the assumed reset rule across weeks but not a changed day boundary", () => {
    const snapshot = fixture(); snapshot.rules.periods[0].id = "yahoo-week-6";
    const issue = planningInputIssues(snapshot, { timeZone: "UTC" }, { acquisitions: true })[0];
    expect(issue.id).toBe("weekly-reset");
    const saved = rememberInputConfirmation({ timeZone: "UTC" }, issue.confirmation!.key);
    snapshot.rules.periods[0] = { ...snapshot.rules.periods[0], id: "yahoo-week-7", remaining: 1 };
    expect(ids(snapshot, saved)).toEqual([]);
    snapshot.context.timeZone = "America/New_York";
    expect(ids(snapshot, { ...saved, timeZone: snapshot.context.timeZone })).toEqual(["weekly-reset"]);
  });
  it("keeps unrelated answers and replaces only the same rule's old answer within the schema bound", () => {
    const saved = rememberInputConfirmation({ timeZone: "UTC", confirmedRuleNotes: ["unrelated provider note", "rso-input:add-timing:same_day", "rso-input:weekly-reset:UTC"] }, "rso-input:add-timing:next_day");
    expect(saved.confirmedRuleNotes).toEqual(["unrelated provider note", "rso-input:weekly-reset:UTC", "rso-input:add-timing:next_day"]);
    expect(rememberInputConfirmation({ confirmedRuleNotes: Array.from({ length: 20 }, (_, i) => `note ${i}`) }, "new note").confirmedRuleNotes).toHaveLength(20);
  });
  it("does not treat retained provider inputs or unsupported manual formats as confirmed", () => {
    const snapshot = fixture();
    const retained = planningInputIssues(snapshot, { timeZone: "UTC" }, { retainedProvider: true })[0];
    expect(retained.id).toBe("provider"); expect(retained.confirmation).toBeUndefined();
    snapshot.context.provider = "manual"; snapshot.rules.lineupMode = "unsupported";
    expect(planningInputIssues(snapshot, rememberInputConfirmation({}, manualLineupConfirmation(snapshot)))[0].confirmation).toBeUndefined();
    expect(ids(snapshot)).toEqual(["lineup"]);
  });
});
