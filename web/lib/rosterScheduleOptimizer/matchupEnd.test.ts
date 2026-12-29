import { describe, expect, it } from "vitest";
import { planningInputIssues } from "./inputReadiness";
import { holdsMatchup, keepMatchupBeforeTurn } from "./matchupTurn";
import { newerCopy } from "./newerCopy";
import { offeredAccountSave } from "./newerPlan";
import { planningDay, planningDayEnd, planningDayStart } from "./planningDates";
import { buildTimeline } from "./planningTimeline";
import type { PlanningPlayer, PlanningSnapshot, PlanningWorkspace } from "./planningTypes";
import { clearedWeekNotice, contextStorageKey, currentPlanningRange, defaultIntent, defaultWorkspace, moveToPlanningRange, readWorkspace, workspaceStorageKey, writeWorkspace } from "./workspace";

/** A manual matchup that may end midweek. Dates are New York days; an instant is seconds after 3:00 a.m. there. */
const store = (fail: () => boolean = () => false) => { const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { if (fail()) throw new Error("QuotaExceededError"); map.set(key, value); }, key: (index: number) => [...map.keys()][index] ?? null, get length() { return map.size; } }; };
const instant = (day: string, seconds = 0) => new Date(Date.parse(planningDayStart(day)) + seconds * 1000);
const open = (saved: PlanningWorkspace, day: string, seconds = 0) => { const now = instant(day, seconds); return moveToPlanningRange(saved, currentPlanningRange(now, "America/New_York"), planningDay(now.toISOString())); };
const add = (id: string, day: string, dependsOn: string[] = [], submitted = day) => ({ id, type: "add" as const, playerId: id, at: planningDayStart(submitted), effectiveAt: planningDayStart(day), conditional: true, dependsOn });
const period = (startDate: string, endDate: string, remaining: number, id = "matchup") => ({ id, start: planningDayStart(startDate), end: planningDayEnd(endDate), remaining, source: "manager" as const });
function matchup(startDate = "2026-12-14", endDate = "2026-12-22", change: (saved: PlanningWorkspace) => void = () => undefined): PlanningWorkspace {
  const saved = defaultWorkspace(instant(startDate, 3600));
  saved.context = { ...saved.context, leagueId: "league", teamId: "team", startDate, endDate, timeZone: "America/New_York" };
  saved.realized = { GOALS: 9 }; saved.opponent = { roster: [], realized: { GOALS: 7 }, remaining: null };
  saved.lockedAssignments = [{ date: endDate, playerId: "7", slotId: "C#1", source: "manager" }];
  saved.intent.protectedPlayerIds = ["7"];
  saved.rules = { ...saved.rules, acquisitionTiming: "same_day", acquisitionCost: 1, goalieMinimum: { ...saved.rules.goalieMinimum, required: 4, credited: 2 },
    waivers: { ...saved.rules.waivers, mode: "budget", remainingBudget: 40 } as typeof saved.rules.waivers, periods: [period(startDate, endDate, 3)] };
  change(saved); return saved;
}
const free: PlanningPlayer = { id: "9", nhlId: 9, name: "Free Center", teamAbbreviation: "NJD", eligiblePositions: ["C"], playerClass: "skater", availability: "free_agent", ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] };
/** Whether an add made now is legal under the workspace's own add periods. */
function addNow(workspace: PlanningWorkspace, now: Date) {
  const at = now.toISOString(), snapshot = { id: "s", context: { ...workspace.context, asOf: at }, roster: [{ playerId: "7", position: "active" }], players: [free, { ...free, id: "7", nhlId: 7, name: "Kept Center", availability: "rostered" }], games: [], forecasts: [], lockedAssignments: [], realized: {}, opponent: null, evidence: {}, rules: workspace.rules } as unknown as PlanningSnapshot;
  const line = buildTimeline(snapshot, defaultIntent(), [{ id: "now", type: "add", playerId: "9", at, effectiveAt: at, conditional: false, dependsOn: [] }]); line.at("9999-12-31T00:00:00Z");
  return { legal: line.legal, asksForAdds: planningInputIssues(snapshot, workspace.managerRuleOverrides, { acquisitions: true }).some(issue => issue.id === "budget") };
}

describe("a matchup that ended midweek (R06): changed", () => {
  it.each([["2026-12-14", "2026-12-22", "2026-12-23", "2026-12-21", "2026-12-27"], ["2026-10-26", "2026-11-03", "2026-11-04", "2026-11-02", "2026-11-08"], ["2027-03-08", "2027-03-16", "2027-03-17", "2027-03-15", "2027-03-21"]])(
    "is over at 3:00 a.m. after its last day, and this week starts on its own (%s to %s)", (startDate, endDate, day, monday, sunday) => {
    const saved = matchup(startDate, endDate), now = open(saved, day);
    expect(now).toMatchObject({ context: { startDate: monday, endDate: sunday }, realized: {}, opponent: null, lockedAssignments: [],
      rules: { periods: [], waivers: { mode: "budget", remainingBudget: null }, goalieMinimum: { required: 4, credited: null, periodStart: null, periodEnd: null } }, intent: { protectedPlayerIds: ["7"] } });
    expect(clearedWeekNotice(saved, now)).toMatch(/^Lineup locks and Adds left for \S+ \d+–\S*( ?\d+)? stay with that matchup; adds reset \w+day, \w{3} \d+\.$/);
  });
  it("clears it too when the page showed only part of its dates", () => {
    expect(open(matchup(undefined, undefined, saved => { saved.context.endDate = "2026-12-20"; }), "2026-12-23")).toMatchObject({ context: { startDate: "2026-12-21" }, realized: {}, opponent: null, rules: { periods: [] } });
  });
  it("names what stays behind, never the score as kept, when the page showed only its last days", () => {
    const saved = matchup(undefined, undefined, item => { item.context.startDate = "2026-12-21"; item.intent.steps = [add("tue", "2026-12-22")]; }), now = open(saved, "2026-12-23");
    expect(now).toMatchObject({ context: { startDate: "2026-12-21", endDate: "2026-12-27" }, realized: {} }); expect(clearedWeekNotice(saved, now)).toBe("Planned moves, lineup locks and Adds left for Dec 21–22 stay with that week; adds reset Wednesday, Dec 23.");
  });
  it("needs the copy under the matchup's own dates, not only the last plan opened", () => {
    const old = matchup(), only = store(), key = contextStorageKey(old.context); only.setItem(workspaceStorageKey(), JSON.stringify(old)); expect(readWorkspace(only, old.context)).toEqual(old);
    expect(keepMatchupBeforeTurn({ ...only, getItem: only.getItem, setItem: () => { throw new Error("QuotaExceededError"); } }, old, open(old, "2026-12-23"), null)).toBe(false);
    expect(keepMatchupBeforeTurn(only, old, open(old, "2026-12-23"), null)).toBe(true); expect(JSON.parse(only.getItem(key)!)).toEqual(old);
  });
  it("leaves its locks and moves of Monday and Tuesday behind, and a move that needs one of them", () => {
    const now = open(matchup(undefined, undefined, saved => {
      saved.lockedAssignments = ["2026-12-20", "2026-12-21", "2026-12-22"].map(date => ({ date, playerId: "7", slotId: "C#1", source: "manager" as const }));
      saved.intent.steps = [add("mon", "2026-12-21"), add("tue", "2026-12-22"), add("wed", "2026-12-23"), add("needs", "2026-12-23", ["tue"])];
    }), "2026-12-23");
    expect(now.lockedAssignments).toEqual([]); expect(now.intent.steps.map(step => step.id)).toEqual(["wed"]);
  });
  it("leaves out a move submitted before today that takes effect today, and one that needs it; the stored old plan still holds both (TJ #612)", () => {
    const saved = matchup(undefined, undefined, item => { item.rules.acquisitionTiming = "next_day";
      item.intent.steps = [add("yesterday", "2026-12-23", [], "2026-12-22"), add("needs", "2026-12-24", ["yesterday"], "2026-12-23"), add("today", "2026-12-24", [], "2026-12-23")]; });
    // The day turns at 3:00 a.m. in New York: a minute before it is still yesterday.
    saved.intent.steps.push({ ...add("night", "2026-12-23"), at: instant("2026-12-23", -60).toISOString() });
    const storage = store(), now = open(saved, "2026-12-23"); expect(now.intent.steps.map(step => step.id)).toEqual(["today"]);
    expect(keepMatchupBeforeTurn(storage, saved, now, null)).toBe(true); expect(readWorkspace(storage, saved.context)?.intent.steps).toEqual(saved.intent.steps);
  });
  it("removes its add period from the league's list and the manager's, by the period's own end", () => {
    const now = open(matchup(undefined, undefined, saved => {
      saved.rules.periods = [period("2026-12-14", "2026-12-22", 3), period("2026-12-21", "2026-12-27", 2, "week")];
      saved.managerRuleOverrides = { acquisitionCost: 1, periods: [...saved.rules.periods], goalieMinimum: { required: 4, credited: 2 } };
    }), "2026-12-23");
    expect(now.rules.periods.map(row => row.id)).toEqual(["week"]); expect(now.managerRuleOverrides?.periods?.map(row => row.id)).toEqual(["week"]);
    expect(now.managerRuleOverrides).toMatchObject({ acquisitionCost: 1, goalieMinimum: { required: 4 } }); expect(now.managerRuleOverrides?.goalieMinimum).not.toHaveProperty("credited");
  });
  it("asks for the adds left again, and finds a legal add once they are entered", () => {
    const now = open(matchup(), "2026-12-23"), at = instant("2026-12-23", 3600);
    expect(addNow(now, at)).toEqual({ legal: false, asksForAdds: true });
    const { startDate, endDate } = now.context;
    // What "Adds left this week" does: the first period when there is one, else a new one for the dates on screen.
    const entered = { ...now, rules: { ...now.rules, periods: now.rules.periods.length ? now.rules.periods.map((row, index) => index ? row : { ...row, remaining: 2 }) : [period(startDate, endDate, 2, "Period 1")] } };
    expect(addNow(entered, at)).toEqual({ legal: true, asksForAdds: false });
  });
  it("stores the whole old plan and reads it back before anything is cleared, also when it holds only moves", () => {
    const old = matchup(undefined, undefined, saved => { saved.realized = {}; saved.opponent = null; saved.rules.goalieMinimum.credited = null; saved.lockedAssignments = []; saved.intent.steps = [add("tue", "2026-12-22")]; });
    expect(holdsMatchup(old)).toBe(false);
    const storage = store(), now = open(old, "2026-12-23");
    writeWorkspace(storage, { ...old, intent: { ...old.intent, steps: [] } });
    expect(keepMatchupBeforeTurn(storage, old, now, null)).toBe(true); expect(readWorkspace(storage, old.context)).toEqual(old);
    // Any part that isn't in storage yet counts, not only the score.
    const full = store(); writeWorkspace(full, matchup()); const blocked = { ...full, getItem: full.getItem, setItem: () => { throw new Error("QuotaExceededError"); } };
    for (const change of [{ intent: { ...matchup().intent, steps: [add("tue", "2026-12-22")] } }, { rules: { ...matchup().rules, periods: [period("2026-12-14", "2026-12-22", 1)] } }, { lockedAssignments: [] }]) {
      const edited = { ...matchup(), ...change }; expect(keepMatchupBeforeTurn(blocked, edited, open(edited, "2026-12-23"), null)).toBe(false);
      expect(readWorkspace(full, edited.context)).toEqual(matchup());
    }
  });
  it("offers no copy from a matchup that has ended, from this browser or the account", () => {
    const old = matchup(undefined, undefined, saved => { saved.context.asOf = "2026-12-20T12:00:00.000Z"; }), copy = matchup(undefined, undefined, saved => { saved.context = { ...saved.context, startDate: "2026-12-21", asOf: "2026-12-21T12:00:00.000Z" }; saved.realized = { GOALS: 11 }; });
    const storage = store(); writeWorkspace(storage, copy); writeWorkspace(storage, old); const week = { startDate: "2026-12-21", endDate: "2026-12-27" };
    expect(newerCopy(storage, old, week, null, "2026-12-22")?.realized).toEqual({ GOALS: 11 }); expect(newerCopy(storage, old, week, null, "2026-12-23")).toBeNull();
    const save = { workspace: copy, version: 1, updatedAt: "2026-12-21T13:00:00.000Z" };
    expect(offeredAccountSave([save], old, old, week, [], null, "2026-12-22")).not.toBeNull(); expect(offeredAccountSave([save], old, old, week, [], null, "2026-12-23")).toBeNull();
  });
});

describe("a matchup that ended midweek (R06): unchanged", () => {
  it.each([["2026-12-22", 0], ["2026-12-23", -1]])("is still open on %s, %i seconds from 3:00 a.m.", (day, seconds) => { const saved = matchup(); expect(open(saved, day as string, seconds as number)).toBe(saved); });
  it("a running two-week matchup keeps its score and locks through its second Monday and to its last night", () => {
    const saved = matchup("2026-12-14", "2026-12-27"); for (const [day, seconds] of [["2026-12-21", -1], ["2026-12-21", 0], ["2026-12-24", 0], ["2026-12-28", -1]] as const) expect(open(saved, day, seconds)).toBe(saved);
  });
  it("a matchup that ends on Sunday turns on Monday as before", () => {
    expect(open(matchup("2026-12-14", "2026-12-27"), "2026-12-28")).toMatchObject({ context: { startDate: "2026-12-28", endDate: "2027-01-03" }, realized: {}, opponent: null, lockedAssignments: [], rules: { periods: [], goalieMinimum: { required: 4, credited: null } } });
  });
  it("allows no add without a period, or from an empty or an ended one, and keeps a league's weekly period", () => {
    const at = instant("2026-12-23", 3600), week = (periods: PlanningWorkspace["rules"]["periods"]) => matchup("2026-12-21", "2026-12-27", saved => { saved.rules.periods = periods; });
    for (const periods of [[], [period("2026-12-21", "2026-12-27", 0)], [period("2026-12-14", "2026-12-22", 3)]]) expect(addNow(week(periods), at).legal).toBe(false);
    expect(addNow(week([period("2026-12-21", "2026-12-27", 2)]), at).legal).toBe(true);
    const weekly = open(matchup("2026-12-14", "2026-12-27", saved => { saved.rules.periods = [period("2026-12-14", "2026-12-20", 1, "one"), period("2026-12-21", "2026-12-27", 4, "two")]; }), "2026-12-23");
    expect(weekly.rules.periods.map(row => row.id)).toEqual(["one", "two"]);
  });
  it("a running matchup keeps a move submitted yesterday that takes effect today", () => {
    const saved = matchup("2026-12-14", "2026-12-27", item => { item.context.endDate = "2026-12-20"; item.rules.acquisitionTiming = "next_day"; item.intent.steps = [add("today", "2026-12-23", [], "2026-12-22"), add("later", "2026-12-24", ["today"], "2026-12-23")]; });
    expect(open(saved, "2026-12-23").intent.steps.map(step => step.id)).toEqual(["today", "later"]);
  });
  it("a stored matchup that hasn't begun stays exactly as stored", () => {
    const storage = store(), future = matchup("2027-01-04", "2027-01-17"); writeWorkspace(storage, future); const raw = Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!));
    const now = open(future, "2026-12-23"); expect(now.context).toMatchObject({ startDate: "2026-12-21", endDate: "2026-12-27" });
    expect(keepMatchupBeforeTurn(storage, future, now, null)).toBe(true); expect(Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!))).toEqual(raw);
  });
  it("dates of a week with no known matchup move as before", () => {
    const week = matchup("2026-12-21", "2026-12-27"); expect(open(week, "2026-12-23")).toBe(week);
    const monday = open(matchup("2026-12-14", "2026-12-20"), "2026-12-23"); expect(monday).toMatchObject({ context: { startDate: "2026-12-21" }, realized: {}, rules: { periods: [] } });
  });
  it("Yahoo and playoff dates that hold today are kept whole", () => {
    const dates = { startDate: "2026-12-14", endDate: "2026-12-27" }, saved = matchup(dates.startDate, dates.endDate, item => { item.context.provider = "yahoo"; });
    expect(moveToPlanningRange(saved, currentPlanningRange(instant("2026-12-23"), "America/New_York", dates), "2026-12-23")).toBe(saved);
  });
});
