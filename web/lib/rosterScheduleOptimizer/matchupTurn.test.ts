import { describe, expect, it } from "vitest";
import { continueMatchup, dismissMatchupTurn, keepMatchupBeforeTurn, markMatchupContinued, matchupBeforeContinuing, matchupToContinue, reopenMatchupTurn } from "./matchupTurn";
import { currentLineupLocks } from "./lineupLocks";
import { planningDay, planningDayEnd, planningDayStart } from "./planningDates";
import type { PlanningWorkspace } from "./planningTypes";
import { currentPlanningRange, defaultWorkspace, moveToPlanningRange, readWorkspace, writeWorkspace } from "./workspace";

const store = (fail: (key: string) => boolean = () => false) => { const map = new Map<string, string>();
  return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { if (fail(key)) throw new Error("QuotaExceededError"); map.set(key, value); } }; };
const at = (day: string, seconds: number) => new Date(Date.parse(planningDayStart(day)) + seconds * 1000);
/** One saved week, a weekly add period, and nothing that says how long the matchup runs. */
function lastWeek(monday = "2026-12-14") {
  const day = (offset: number) => new Date(Date.parse(`${monday}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  const saved = defaultWorkspace(at(day(2), 0));
  saved.context = { ...saved.context, leagueId: "league", teamId: "team", startDate: day(0), endDate: day(6), timeZone: "America/New_York" };
  saved.realized = { GOALS: 9 }; saved.opponent = { roster: [], realized: { GOALS: 7 }, remaining: null };
  saved.lockedAssignments = [{ date: day(6), playerId: "former", slotId: "C#1", source: "manager" }];
  saved.intent.steps = [{ id: "move", type: "add", playerId: "9", at: `${day(2)}T17:00:00.000Z`, effectiveAt: `${day(2)}T17:00:00.000Z`, conditional: false, dependsOn: [] }];
  saved.rules = { ...saved.rules, goalieMinimum: { ...saved.rules.goalieMinimum, required: 6, credited: 2 }, waivers: { ...saved.rules.waivers, mode: "budget", remainingBudget: 40 } as typeof saved.rules.waivers,
    periods: [{ id: "week", start: planningDayStart(day(0)), end: planningDayEnd(day(6)), remaining: 1, source: "manager" }] };
  return { saved, day };
}
function turned(monday?: string, storage = store(), principal: string | null = null) {
  const { saved, day } = lastWeek(monday); writeWorkspace(storage, saved, [], principal);
  const week = currentPlanningRange(at(day(7), 0), "America/New_York"), now = moveToPlanningRange(saved, week, day(7)), kept = keepMatchupBeforeTurn(storage, saved, now, principal);
  if (kept) writeWorkspace(storage, now, [], principal);
  return { saved, day, week, now, kept, storage };
}

describe("a matchup whose length RSO can't know (TJ #340)", () => {
  it.each(["2026-12-14", "2026-10-26", "2027-03-08"])("clears nothing at 2:59, offers last week's matchup at 3:00 a.m., and restores only the matchup's own values (%s)", monday => {
    const { saved, day, week, now, storage } = turned(monday);
    expect(moveToPlanningRange(saved, currentPlanningRange(at(day(7), -1), "America/New_York"), planningDay(at(day(7), -1).toISOString()))).toBe(saved);
    expect(now).toMatchObject({ realized: {}, opponent: null, lockedAssignments: [] });
    const last = matchupToContinue(storage, now, week, null)!;
    const whole = continueMatchup(now, last)!;
    expect(whole).toMatchObject({ context: { startDate: day(0), endDate: day(13) }, realized: { GOALS: 9 }, opponent: saved.opponent, lockedAssignments: saved.lockedAssignments,
      rules: { goalieMinimum: { required: 6, credited: 2, periodStart: day(0), periodEnd: day(14) } }, intent: { steps: [] } });
    // Never last week's used adds or waiver budget, and its lock binds nothing this week.
    expect(whole.rules.periods).toEqual([]); expect(whole.rules.waivers?.remainingBudget).toBeNull();
    expect(currentLineupLocks(whole.lockedAssignments, whole, planningDay(at(day(7), 0).toISOString()))).toEqual([]);
    // It is known from now on: reopening keeps it, and its real end clears it.
    expect(moveToPlanningRange(whole, currentPlanningRange(at(day(10), 0), "America/New_York"), planningDay(at(day(10), 0).toISOString()))).toBe(whole);
    expect(moveToPlanningRange(whole, currentPlanningRange(at(day(14), 0), "America/New_York"), planningDay(at(day(14), 0).toISOString()))).toMatchObject({ context: { startDate: day(14) }, realized: {}, opponent: null });
  });
  it("offers nothing to another account, league or team, or after a gap of a week", () => {
    const { now, week, storage, day, saved } = turned(undefined, store(), "me"), other = (context: object) => ({ ...now, context: { ...now.context, ...context } });
    expect(matchupToContinue(storage, now, week, "me")).not.toBeNull();
    expect(matchupToContinue(storage, now, week, "someone")).toBeNull(); expect(matchupToContinue(storage, now, week, null)).toBeNull();
    expect(matchupToContinue(storage, other({ leagueId: "x" }), week, "me")).toBeNull(); expect(matchupToContinue(storage, other({ teamId: "x" }), week, "me")).toBeNull();
    expect(continueMatchup(other({ teamId: "x" }), saved)).toBeNull();
    const later = currentPlanningRange(at(day(14), 0), "America/New_York"), skipped = store(); writeWorkspace(skipped, saved);
    const gap = moveToPlanningRange(saved, later, day(14));
    expect(keepMatchupBeforeTurn(skipped, saved, gap, null)).toBe(true); expect(matchupToContinue(skipped, gap, later, null)).toBeNull(); expect(continueMatchup(gap, saved)).toBeNull();
    expect(matchupToContinue(storage, now, later, "me")).toBeNull();
  });
  it("offers nothing when the matchup's end was known", () => {
    const { saved, day } = lastWeek(); saved.context.startDate = "2026-12-07"; const storage = store(); writeWorkspace(storage, saved);
    const week = currentPlanningRange(at(day(7), 0), "America/New_York"), now = moveToPlanningRange(saved, week, day(7));
    expect(keepMatchupBeforeTurn(storage, saved, now, null)).toBe(true); expect(matchupToContinue(storage, now, week, null)).toBeNull();
  });
  it("refuses to clear when the copy or the marker can't be stored, and repairs a copy that is out of date", () => {
    const { saved, now } = turned();
    expect(keepMatchupBeforeTurn(store(() => true), saved, now, null)).toBe(false);
    const noMarker = store(key => key.includes("matchup-turn")); writeWorkspace(noMarker, saved); expect(keepMatchupBeforeTurn(noMarker, saved, now, null)).toBe(false);
    const stale = store(); writeWorkspace(stale, { ...saved, realized: {} }); expect(keepMatchupBeforeTurn(stale, saved, now, null)).toBe(true);
    expect(readWorkspace(stale, saved.context)!.realized).toEqual({ GOALS: 9 });
  });
  it("asks for a choice where both weeks hold a value, and overwrites nothing without it", () => {
    const { saved, now } = turned(), typed = { ...now, realized: { GOALS: 2 } } as PlanningWorkspace;
    expect(continueMatchup(typed, saved)).toBeNull();
    expect(continueMatchup(typed, saved, { realized: "this" })).toMatchObject({ realized: { GOALS: 2 }, opponent: saved.opponent });
    expect(continueMatchup(typed, saved, { realized: "last" })).toMatchObject({ realized: { GOALS: 9 } });
  });
  it("answers once, stays dismissed, and Undo brings back this week and the question", () => {
    const { saved, now, week, storage } = turned(), whole = continueMatchup(now, saved)!;
    expect(markMatchupContinued(storage, saved.context, null)).toBe(true); expect(markMatchupContinued(storage, saved.context, null)).toBe(false);
    expect(continueMatchup(whole, saved)).toBeNull(); expect(matchupToContinue(storage, whole, week, null)).toBeNull();
    writeWorkspace(storage, whole);
    expect(matchupBeforeContinuing(storage, whole.context, null)).toEqual(now); expect(matchupBeforeContinuing(storage, whole.context, "someone")).toBeNull();
    reopenMatchupTurn(storage, now.context, null); expect(matchupToContinue(storage, now, week, null)).not.toBeNull();
    dismissMatchupTurn(storage, now.context, null); expect(matchupToContinue(storage, now, week, null)).toBeNull();
  });
});
