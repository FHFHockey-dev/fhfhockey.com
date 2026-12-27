import { describe, expect, it } from "vitest";
import { continueMatchup, dismissMatchupTurn, keepMatchupBeforeTurn, markMatchupContinued, matchupBeforeContinuing, matchupToContinue, reopenMatchupTurn } from "./matchupTurn";
import { currentLineupLocks } from "./lineupLocks";
import { planningDay, planningDayEnd, planningDayStart } from "./planningDates";
import type { PlanningWorkspace } from "./planningTypes";
import { parkedPlan, storedApart } from "./newerPlan";
import { contextStorageKey, currentPlanningRange, defaultWorkspace, moveToPlanningRange, readWorkspace, workspaceStorageKey, writeWorkspace } from "./workspace";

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

describe("the whole plan is kept before any week turn (TJ, Dec 27, 2026)", () => {
  const KINDS = ["manual", "yahoo", "fantrax"] as const;
  /** Last week as stored, this page's later draft of it, and this week after the turn. */
  function drafts(provider: typeof KINDS[number]) {
    const { saved, day } = lastWeek(); saved.context.provider = provider; saved.realized = {}; saved.opponent = null; saved.rules.goalieMinimum.credited = null; saved.lockedAssignments = [];
    const draft: PlanningWorkspace = { ...saved, intent: { ...saved.intent, revision: 4, protectedPlayerIds: ["7"] } }, week = currentPlanningRange(at(day(7), 0), "America/New_York");
    return { saved, draft, after: moveToPlanningRange(draft, week, day(7)) };
  }
  const removable = (fail: (key: string) => boolean = () => false) => { const base = store(fail); return { ...base, removeItem: (key: string) => { base.map.delete(key); } }; };
  it.each(KINDS)("changed: stores a %s draft whole under its own dates, also one that holds only moves and protections", provider => {
    const { saved, draft, after } = drafts(provider), storage = removable(); writeWorkspace(storage, saved, [], "me");
    expect(keepMatchupBeforeTurn(storage, draft, after, "me")).toBe(true); expect(readWorkspace(storage, saved.context, "me")).toEqual(draft); expect(JSON.parse(storage.map.get(contextStorageKey(saved.context, "me"))!)).toEqual(draft);
  });
  it.each(KINDS.flatMap(provider => ["", ":undo", "last"].map(stop => [provider, stop || "dated"] as const)))("changed: a %s save that only partly fits (%s doesn't) leaves every stored copy as it was", (provider, stop) => {
    const { saved, draft, after } = drafts(provider), dated = contextStorageKey(saved.context, "me"); let full = false;
    const storage = removable(key => full && key === { dated, ":undo": `${dated}:undo`, last: workspaceStorageKey("me") }[stop]); writeWorkspace(storage, saved, [], "me"); const before = [...storage.map]; full = true;
    expect(keepMatchupBeforeTurn(storage, draft, after, "me")).toBe(false); expect([...storage.map]).toEqual(before);
  });
  it.each(KINDS)("changed: a %s copy that reads back different counts as not stored, and the old one goes back", provider => {
    const { saved, draft, after } = drafts(provider), storage = removable(), dated = contextStorageKey(saved.context, "me"); writeWorkspace(storage, saved, [], "me"); const before = [...storage.map];
    let cuts = 1; const damaged = { ...storage, setItem: (key: string, value: string) => { storage.setItem(key, key === dated && cuts-- > 0 ? value.slice(0, -9) : value); } };
    expect(keepMatchupBeforeTurn(damaged, draft, after, "me")).toBe(false); expect([...storage.map]).toEqual(before);
  });
  it("changed: what was never there is removed again, and another week's last-opened copy isn't touched", () => {
    const { saved, draft, after } = drafts("yahoo"), dated = contextStorageKey(saved.context, "me"); let full = true; const storage = removable(key => full && key.endsWith(":undo"));
    storage.map.set(workspaceStorageKey("me"), JSON.stringify(after)); const before = [...storage.map];
    expect(keepMatchupBeforeTurn(storage, draft, after, "me")).toBe(false); expect([...storage.map]).toEqual(before);
    full = false; expect(keepMatchupBeforeTurn(storage, draft, after, "me")).toBe(true); expect(storage.map.get(workspaceStorageKey("me"))).toBe(before[0][1]); expect(JSON.parse(storage.map.get(dated)!)).toEqual(draft);
  });
  it("changed: a finished connected week whose roster and rules the provider changed since isn't written again (TJ #497)", () => {
    for (const provider of ["yahoo", "fantrax"] as const) {
      const { saved, after } = drafts(provider), storage = removable(); writeWorkspace(storage, saved, [], "me"); const before = [...storage.map];
      const refreshed: PlanningWorkspace = { ...saved, context: { ...saved.context, asOf: "2026-12-22T12:00:00.000Z" }, roster: [{ playerId: "44", position: "active" }], rules: { ...saved.rules, rosterSlots: { C: 9 } } };
      expect(keepMatchupBeforeTurn(storage, refreshed, after, "me")).toBe(true); expect([...storage.map]).toEqual(before);
      const edited = { ...refreshed, intent: { ...refreshed.intent, revision: 5, protectedPlayerIds: ["7"] } };
      expect(keepMatchupBeforeTurn(storage, edited, after, "me")).toBe(true); expect(readWorkspace(storage, saved.context, "me")).toEqual({ ...saved, intent: edited.intent });
    }
  });
  it("changed (new function): two stored copies: each stays as it is, and a plan that is neither is put aside or stays on screen", () => {
    const { saved } = drafts("yahoo"), [other, draft] = (["agp", "outcome"] as const).map(objective => ({ ...saved, intent: { ...saved.intent, objective } })); let full = false; const storage = removable(key => full && key.includes("unsaved-plan"));
    writeWorkspace(storage, other, [], "me"); storage.map.set(workspaceStorageKey("me"), JSON.stringify(saved)); const before = [...storage.map];
    expect(storedApart(storage, saved, "me")).toBe(true); expect(storedApart(storage, other, "me")).toBe(true); expect([...storage.map]).toEqual(before);
    full = true; expect(storedApart(storage, draft, "me")).toBe(false); expect([...storage.map]).toEqual(before);
    full = false; expect(storedApart(storage, draft, "me")).toBe(true); expect([...storage.map].slice(0, before.length)).toEqual(before); expect(parkedPlan(storage, saved.context, "me")!.workspace).toEqual(draft);
  });
});
