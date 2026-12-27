import { describe, expect, it } from "vitest";
import { alignAddPeriods, inDisputedAddReset, planningDay, planningDayEnd, planningDayStart } from "./planningDates";
import { acquisitionEffectiveAt, buildTimeline } from "./planningTimeline";
import { rankingSnapshot } from "./candidatePlanMetrics";
import { latestEquivalentActionAt, planRoster } from "./planning";
import { currentLineupLocks } from "./lineupLocks";
import { alignAccountResets, alignWorkspaceResets, clearedWeekNotice, currentPlanningRange, defaultIntent, defaultWorkspace, moveToPlanningRange, readWorkspace, readWorkspaceHistory, writeWorkspace } from "./workspace";
import type { PlanStep, PlanningPlayer, PlanningSnapshot, PlanningWorkspace } from "./planningTypes";

// TJ blueprint v9 D1: the weekly add reset and next-day adds turn at 3:00 a.m. New York time, in every league zone.
const player = (id: string, team: string, availability: PlanningPlayer["availability"]): PlanningPlayer => ({ id, nhlId: id.charCodeAt(0), name: id.toUpperCase(),
  teamAbbreviation: team, eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater", availability, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] });
const RESET = "2026-12-21T08:00:00.000Z"; // Monday 3:00 a.m. EST
function league(asOf: string, timing: "same_day" | "next_day" = "same_day", timeZone = "America/New_York"): PlanningSnapshot {
  const workspace = defaultWorkspace(new Date(asOf));
  const games = ["2026-12-20", "2026-12-21", "2026-12-22"].map(date => ({ id: `N-${date}`, date, startsAt: `${new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)}T00:00:00Z`,
    teamAbbreviation: "NEW", opponent: "OPP", home: true, status: "scheduled" as const }));
  return { id: "reset", context: { ...workspace.context, provider: "yahoo", startDate: "2026-12-14", endDate: "2026-12-27", timeZone, asOf },
    players: [player("a", "OLD", "rostered"), player("n", "NEW", "free_agent"), player("m", "NEW", "free_agent")], roster: [{ playerId: "a", position: "active" }], games, forecasts: [],
    rules: { ...workspace.rules, lineupMode: "daily", rosterSlots: { C: 1, BN: 2 }, acquisitionTiming: timing, acquisitionCost: 1,
      periods: [{ id: "week-1", start: "2026-12-14T08:00:00.000Z", end: RESET, remaining: 1, source: "provider" },
        { id: "week-2", start: RESET, end: "2026-12-28T08:00:00.000Z", remaining: 3, source: "provider" }] },
    lockedAssignments: [], realized: {}, opponent: null, evidence: { schedule: { source: "fixture", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } };
}
const add = (playerId: string, at: string, effectiveAt = at): PlanStep => ({ id: `add-${playerId}`, type: "add", playerId, at, effectiveAt, conditional: true, dependsOn: [] });
const run = (data: PlanningSnapshot, steps: PlanStep[]) => { const result = buildTimeline(data, defaultIntent(), steps); result.at("9999-12-31T00:00:00Z"); return result; };

describe("weekly adds reset at Monday 3:00 a.m. New York time (D1)", () => {
  it.each([["2026-12-21", RESET], ["2026-10-19", "2026-10-19T07:00:00.000Z"], ["2026-11-01", "2026-11-01T08:00:00.000Z"], ["2026-11-02", "2026-11-02T08:00:00.000Z"],
    ["2027-03-14", "2027-03-14T07:00:00.000Z"], ["2027-03-15", "2027-03-15T07:00:00.000Z"]])("starts %s at %s", (date, instant) => { expect(planningDayStart(date)).toBe(instant); });

  it("charges an add made before the reset to the old week, and one made at it to the new week", () => {
    const data = league("2026-12-21T05:30:00Z");
    expect(run(data, [add("n", "2026-12-21T07:59:59.000Z")]).acquisitions).toEqual({ "week-1": 1 });
    expect(run(data, [add("n", RESET)]).acquisitions).toEqual({ "week-2": 1 });
    // One add is left in the old week: a second before 3:00 is refused, not borrowed from the new week.
    const two = run(data, [add("n", "2026-12-21T06:00:00.000Z"), add("m", "2026-12-21T06:30:00.000Z")]);
    expect(two.legal).toBe(false);
    expect(two.acquisitions["week-2"]).toBeUndefined();
  });
  it("makes a Sunday next-day add effective at Monday 3:00 a.m. and charges Sunday's week", () => {
    const data = league("2026-12-20T18:00:00Z", "next_day"), at = "2026-12-21T06:00:00.000Z"; // Monday 1 a.m. ET is still Sunday
    expect(acquisitionEffectiveAt(data, data.players[1], at)).toBe(RESET);
    const result = run(data, [add("n", at, RESET)]);
    expect(result.legal, result.limitations.join(" ")).toBe(true);
    expect(result.acquisitions).toEqual({ "week-1": 1 });
  });
  it.each(["America/New_York", "America/Los_Angeles", "Pacific/Honolulu", "UTC"])("times next-day adds and moves due now at the same instant in a %s league", zone => {
    const data = league("2026-12-21T18:00:00Z", "next_day", zone);
    expect(acquisitionEffectiveAt(data, data.players[1], "2026-12-21T18:00:00Z")).toBe("2026-12-22T08:00:00.000Z");
    data.games = [];
    expect(latestEquivalentActionAt(data)).toBe("2026-12-22T07:59:00.000Z");
  });
  it("plans no add from the wrong week in the Monday 12:00–3:00 a.m. window", () => {
    const data = league("2026-12-21T05:30:00Z");
    const plans = planRoster(data, { ...defaultIntent(), goalieWindow: "any" }, { maxSteps: 1 });
    const steps = [plans.selected, ...(plans.alternatives ?? [])].flatMap(plan => plan?.steps ?? []).filter(step => step.type === "add");
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) expect(run(data, [step]).acquisitions, step.at).toEqual(Date.parse(step.at) < Date.parse(RESET) ? { "week-1": 1 } : { "week-2": 1 });
  });
  it.each([["same_day", "2026-12-21T04:59:00.000Z", "2026-12-21T04:59:00.000Z"], ["next_day", "2026-12-19T08:00:00.000Z", "2026-12-20T08:00:00.000Z"]] as const)(
    "times a %s add before a weekly lineup that locks at Monday midnight, not three hours after it", (timing, at, effectiveAt) => {
    const data = league("2026-12-18T15:00:00Z", timing);
    data.rules = { ...data.rules, lineupMode: "weekly", rosterSlots: { C: 2, BN: 2 }, lineupPeriods: [{ id: "w1", start: "2026-12-14T05:00:00Z", end: "2026-12-21T05:00:00Z", lockAt: "2026-12-14T05:00:00Z" },
      { id: "w2", start: "2026-12-21T05:00:00Z", end: "2026-12-28T05:00:00Z", lockAt: "2026-12-21T05:00:00Z" }] };
    data.context.startDate = "2026-12-21";
    const plans = planRoster(data, { ...defaultIntent(), goalieWindow: "any" }, { maxSteps: 1 });
    const steps = [plans.selected, ...(plans.alternatives ?? [])].flatMap(plan => plan?.steps ?? []).filter(step => step.type === "add");
    expect(steps.map(step => [step.at, step.effectiveAt])).toContainEqual([at, effectiveAt]);
    expect(run(data, [add("n", at, effectiveAt)]).acquisitions).toEqual({ "week-1": 1 });
  });
  it("covers the whole range to 3:00 a.m. after its last day when an allowance is unknown", () => {
    const data = league("2026-12-14T15:00:00Z");
    expect(rankingSnapshot(data).rules.periods.at(-1)).toMatchObject({ start: "2026-12-14T08:00:00.000Z", end: "2026-12-28T08:00:00.000Z", remaining: null });
  });

  it("spends no add in the window between a provider's own reset time and 3:00 a.m., and says why", () => {
    const data = league("2026-12-21T04:00:00Z");
    data.rules.periods = [{ ...data.rules.periods[0], end: "2026-12-21T05:00:00.000Z" }, { ...data.rules.periods[1], start: "2026-12-21T05:00:00.000Z" }];
    for (const at of ["2026-12-21T05:00:00.000Z", "2026-12-21T07:59:59.000Z"]) {
      const result = run(data, [add("n", at)]);
      expect(result.legal, at).toBe(false);
      expect(result.acquisitions, at).toEqual({});
      expect(result.limitations.join(" ")).toContain("reports its weekly add reset at a different time than 3:00 a.m. ET");
    }
    expect(run(data, [add("n", "2026-12-21T04:30:00.000Z")]).acquisitions).toEqual({ "week-1": 1 });
    expect(run(data, [add("n", RESET)]).acquisitions).toEqual({ "week-2": 1 });
    // A manager's own exact time is the league's rule, not a disagreement.
    data.rules.periods = data.rules.periods.map(period => ({ ...period, source: "manager" as const, timeZone: "America/New_York" }));
    expect(run(data, [add("n", "2026-12-21T05:00:00.000Z")]).acquisitions).toEqual({ "week-2": 1 });
  });
  it("moves saved date-only add periods from league midnight to 3:00 a.m., once, and leaves exact times alone", () => {
    const saved = [{ id: "Period 1", start: "2026-12-14T05:00:00.000Z", end: "2026-12-21T05:00:00.000Z", remaining: 2, source: "manager" as const },
      { id: "exact", start: "2026-12-14T05:00:00.000Z", end: "2026-12-21T05:00:00.000Z", remaining: 2, source: "manager" as const, timeZone: "America/New_York" }];
    const aligned = alignAddPeriods(saved, "America/New_York");
    expect(aligned[0]).toMatchObject({ start: "2026-12-14T08:00:00.000Z", end: RESET, remaining: 2 });
    expect(aligned[1]).toBe(saved[1]);
    expect(alignAddPeriods(aligned, "America/New_York")).toEqual(aligned);
    // Honolulu's midnight is 5:00 a.m. in New York: the same date still starts at 3:00 there.
    const honolulu = alignAddPeriods([{ ...saved[0], start: "2026-12-14T10:00:00.000Z", end: "2026-12-21T10:00:00.000Z" }], "Pacific/Honolulu");
    expect(honolulu[0]).toMatchObject({ start: "2026-12-14T08:00:00.000Z", end: RESET });
    expect(alignAddPeriods(honolulu, "Pacific/Honolulu")).toEqual(honolulu);
  });

  describe("a workspace saved before the reset moved", () => {
    const planned = (id: string, at: string, effectiveAt = at): PlanStep => ({ ...add("n", at, effectiveAt), id });
    const saved = (timing: "same_day" | "next_day", steps: PlanStep[]) => {
      const data = league("2026-12-20T18:00:00Z", timing), workspace = defaultWorkspace(new Date(data.context.asOf));
      return { data, workspace: { ...workspace, context: data.context, intent: { ...workspace.intent, revision: 4, steps }, rules: { ...data.rules,
        periods: data.rules.periods.map(period => ({ ...period, source: "manager" as const, start: period.start.replace("T08", "T05"), end: period.end.replace("T08", "T05") })) } } };
    };
    const times = (steps: PlanStep[]) => steps.map(step => [step.at, step.effectiveAt]);

    it("moves next-day moves chosen from RSO's plans to 3:00 a.m., in the same weeks as before, and only once", () => {
      const { data, workspace } = saved("next_day", [{ ...planned("add:n:0:2026-12-21", "2026-12-20T23:00:00.000Z", "2026-12-21T05:00:00.000Z") },
        { ...planned("stream:0:1:m", "2026-12-21T05:00:00.000Z", "2026-12-22T05:00:00.000Z"), playerId: "m" }]);
      const aligned = alignWorkspaceResets(workspace);
      expect(times(aligned.intent.steps)).toEqual([["2026-12-20T23:00:00.000Z", RESET], [RESET, "2026-12-22T08:00:00.000Z"]]);
      expect(aligned.intent.revision).toBe(4);
      const result = run({ ...data, rules: aligned.rules }, aligned.intent.steps);
      expect(result.legal, result.limitations.join(" ")).toBe(true);
      expect(result.acquisitions).toEqual({ "week-1": 1, "week-2": 1 });
      expect(alignWorkspaceResets(aligned)).toBe(aligned);
    });
    it("moves a same-day plan move with its effect, and its reserve prerequisite", () => {
      const { workspace } = saved("same_day", [planned("reserve:a:0:2026-12-21", "2026-12-21T05:00:00.000Z"), planned("add:n:0:2026-12-21:drop:a", "2026-12-21T05:00:00.000Z")]);
      expect(times(alignWorkspaceResets(workspace).intent.steps)).toEqual([[RESET, RESET], [RESET, RESET]]);
    });
    it.each([
      ["midnight typed on a move the manager added", "same_day", "selected-1766200000000", "2026-12-21T05:00:00.000Z", "2026-12-21T05:00:00.000Z"],
      ["a plan's move retimed by hand to another midnight", "same_day", "add:n:0:2026-12-21", "2026-12-22T05:00:00.000Z", "2026-12-22T05:00:00.000Z"],
      ["a plan's move retimed by hand to 12:01 a.m.", "same_day", "add:n:0:2026-12-21", "2026-12-21T05:01:00.000Z", "2026-12-21T05:01:00.000Z"],
      ["a waiver that clears at midnight on its own time", "same_day", "add:n:0:2026-12-20", "2026-12-20T20:00:00.000Z", "2026-12-21T05:00:00.000Z"],
    ] as const)("leaves alone %s", (_label, timing, id, at, effectiveAt) => {
      const { workspace } = saved(timing, [planned(id, at, effectiveAt)]);
      expect(times(alignWorkspaceResets(workspace).intent.steps)).toEqual([[at, effectiveAt]]);
    });
    it("moves the Yahoo week RSO itself bounded at midnight in an older save, so it never reads as a dispute", () => {
      const { workspace } = saved("same_day", []);
      const old = { id: "yahoo-week-11", start: "2026-12-14T05:00:00.000Z", end: "2026-12-21T05:00:00.000Z", remaining: 2, source: "provider" as const, timeZone: "America/New_York" };
      const aligned = alignWorkspaceResets({ ...workspace, rules: { ...workspace.rules, periods: [old] } }).rules.periods;
      expect(aligned).toEqual([{ ...old, start: "2026-12-14T08:00:00.000Z", end: RESET }]);
      expect(inDisputedAddReset(aligned[0], "2026-12-21T06:00:00Z")).toBe(false);
    });
    it("opens an account save written by an older tab with its plan and its rules in the same weeks", () => {
      const { data, workspace } = saved("next_day", [planned("add:n:0:2026-12-21", "2026-12-20T23:00:00.000Z", "2026-12-21T05:00:00.000Z")]);
      const record = { version: 7, workspace, snapshot: { ...data, rules: workspace.rules } };
      const opened = alignAccountResets(record);
      expect(opened.version).toBe(7);
      expect(run(opened.snapshot!, opened.workspace.intent.steps)).toMatchObject({ legal: true, acquisitions: { "week-1": 1 } });
      expect(alignAccountResets(opened)).toBe(opened);
      expect(alignAccountResets({ ...record, snapshot: null }).snapshot).toBeNull();
    });
    it("leaves alone periods with an exact time or from a provider", () => {
      const { workspace } = saved("same_day", []);
      workspace.rules.periods = [{ ...workspace.rules.periods[0], timeZone: "America/New_York" }, { ...workspace.rules.periods[1], source: "provider" as never }];
      expect(alignWorkspaceResets(workspace)).toBe(workspace);
    });
    it("keeps the saved Undo steps with it", () => {
      const { workspace } = saved("same_day", [planned("add:n:0:2026-12-21", "2026-12-21T05:00:00.000Z")]);
      const store = new Map<string, string>(), storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
      const earlier = { ...workspace, intent: { ...workspace.intent, revision: 3, steps: [] } };
      expect(writeWorkspace(storage, workspace, [earlier])).toBeNull();
      const opened = readWorkspace(storage)!;
      expect(times(opened.intent.steps)).toEqual([[RESET, RESET]]);
      const undo = readWorkspaceHistory(storage, opened);
      expect(undo).toHaveLength(1);
      expect(undo[0].intent).toEqual(earlier.intent);
    });
  });

  it("D1's two-week example: Sunday at 2:59 on the second Monday, Monday of week two at 3:00, totals carried forward", () => {
    const matchup = { startDate: "2026-12-14", endDate: "2026-12-27" };
    const saved = defaultWorkspace(new Date("2026-12-16T15:00:00Z"));
    saved.context = { ...saved.context, ...matchup, timeZone: "America/New_York" };
    saved.realized = { GOALS: 9 }; saved.opponent = { roster: [], realized: { GOALS: 7 }, remaining: {} } as typeof saved.opponent;
    saved.rules = { ...saved.rules, goalieMinimum: { ...saved.rules.goalieMinimum, required: 4, credited: 2, periodStart: "2026-12-14", periodEnd: "2026-12-28" },
      periods: [{ id: "matchup", start: "2026-12-14T08:00:00.000Z", end: "2026-12-28T08:00:00.000Z", remaining: 5, source: "manager" }] };
    for (const instant of ["2026-12-21T07:59:59Z", RESET]) {
      const range = currentPlanningRange(new Date(instant), "America/New_York", matchup);
      expect(range).toEqual({ ...matchup, source: "provider" });
      expect(moveToPlanningRange(saved, range, planningDay(instant))).toBe(saved);
      // Without the provider's dates the manager's own entries still keep the matchup whole (TJ #333).
      const calendar = moveToPlanningRange(saved, currentPlanningRange(new Date(instant), "America/New_York"), planningDay(instant));
      expect(calendar.context).toMatchObject(matchup);
      expect(calendar).toMatchObject({ realized: { GOALS: 9 }, opponent: saved.opponent, rules: { goalieMinimum: { credited: 2 }, periods: [{ id: "matchup", remaining: 5 }] } });
    }
  });
});

describe("a manual two-week matchup at the second Monday (TJ #333)", () => {
  /** Saved during week one, as a manual league is: the page shows that week, and the add period says how long the matchup runs. */
  const twoWeeks = (monday: string, change: (workspace: PlanningWorkspace) => void = () => undefined) => {
    const day = (offset: number) => new Date(Date.parse(`${monday}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    const saved = defaultWorkspace(new Date(`${day(2)}T15:00:00Z`));
    saved.context = { ...saved.context, leagueId: "league", teamId: "team", startDate: day(0), endDate: day(6), timeZone: "America/New_York" };
    saved.realized = { GOALS: 9, SAVES: 40 }; saved.opponent = { roster: [], realized: { GOALS: 7 }, remaining: {} } as typeof saved.opponent;
    saved.lockedAssignments = [{ date: day(6), playerId: "7", slotId: "C#1", source: "manager" }, { date: day(8), playerId: "8", slotId: "C#1", source: "manager" }];
    saved.rules = { ...saved.rules, goalieMinimum: { ...saved.rules.goalieMinimum, required: 6, credited: 2, periodStart: day(0), periodEnd: day(14) },
      waivers: { ...saved.rules.waivers, mode: "budget", remainingBudget: 40 } as typeof saved.rules.waivers,
      periods: [{ id: "matchup", start: planningDayStart(day(0)), end: planningDayEnd(day(13)), remaining: 3, source: "manager" }] };
    change(saved);
    return { saved, day, at: (instant: string) => moveToPlanningRange(saved, currentPlanningRange(new Date(instant), "America/New_York"), planningDay(instant)) };
  };
  const turn = (day: string, seconds: number) => new Date(Date.parse(planningDayStart(day)) + seconds * 1000).toISOString();

  it.each([["2026-12-14", "2026-12-21T08:00:00.000Z"], ["2026-10-26", "2026-11-02T08:00:00.000Z"], ["2027-03-08", "2027-03-15T07:00:00.000Z"]])(
    "keeps everything from 2:59 to 3:00 a.m. for the matchup that starts %s", (monday, reset) => {
    const { saved, day, at } = twoWeeks(monday);
    expect(turn(day(7), 0)).toBe(reset);
    const before = at(turn(day(7), -1)), after = at(reset);
    expect(after).toEqual(before);
    expect(after.context).toMatchObject({ startDate: day(0), endDate: day(13), leagueId: "league", teamId: "team" });
    expect(after).toMatchObject({ realized: saved.realized, opponent: saved.opponent, lockedAssignments: saved.lockedAssignments, rules: saved.rules });
    expect(clearedWeekNotice(saved, after)).toBeNull();
    expect(planningDay(turn(day(7), -1)) + planningDay(reset)).toBe(day(6) + day(7));
    // Opened again later that week, nothing moves; at 3:00 a.m. after the last day the matchup is over.
    const range = (instant: string) => currentPlanningRange(new Date(instant), "America/New_York");
    expect(moveToPlanningRange(after, range(turn(day(10), 3600)), planningDay(turn(day(10), 3600)))).toBe(after);
    expect(moveToPlanningRange(after, range(turn(day(14), -1)), planningDay(turn(day(14), -1)))).toBe(after);
    const ended = moveToPlanningRange(after, range(turn(day(14), 0)), planningDay(turn(day(14), 0)));
    expect(ended.context).toMatchObject({ startDate: day(14), endDate: day(20) });
    expect(ended).toMatchObject({ realized: {}, opponent: null, lockedAssignments: [], rules: { periods: [], goalieMinimum: { required: 6, credited: null }, waivers: { remainingBudget: null } } });
  });
  it("resets only the weekly allowance when the league's adds are weekly", () => {
    const { saved, day, at } = twoWeeks("2026-12-14", workspace => {
      workspace.context.endDate = "2026-12-27"; workspace.rules.goalieMinimum = { ...workspace.rules.goalieMinimum, periodStart: null, periodEnd: null };
      workspace.rules.periods = [{ id: "one", start: planningDayStart("2026-12-14"), end: RESET, remaining: 1, source: "manager" }];
    });
    const after = at(RESET);
    expect(after).toMatchObject({ context: { startDate: day(0), endDate: day(13) }, realized: saved.realized, opponent: saved.opponent });
    const open = (instant: string) => after.rules.periods.find(period => period.start <= instant && instant < period.end)?.remaining;
    expect([open("2026-12-21T07:59:59.000Z"), open(RESET)]).toEqual([1, undefined]);
  });
  it("leaves last week's moves behind and says what was kept", () => {
    const move = (id: string, at: string) => ({ id, type: "add" as const, playerId: id, at, effectiveAt: at, conditional: false, dependsOn: [] });
    const { saved, at } = twoWeeks("2026-12-14", workspace => { workspace.intent.steps = [move("tuesday", "2026-12-15T17:00:00.000Z"), move("second-week", "2026-12-22T17:00:00.000Z")]; });
    const after = at(RESET);
    expect(after.intent.steps.map(step => step.id)).toEqual(["second-week"]);
    expect(clearedWeekNotice(saved, after)).toBe("Planned moves from last week were cleared. This matchup's score, opponent and locks were kept.");
  });
  it("still clears a one-week matchup, and does not read a month's add limit as a matchup", () => {
    for (const end of ["2026-12-20", "2027-01-10"]) {
      const { at } = twoWeeks("2026-12-14", workspace => { workspace.rules.goalieMinimum = { ...workspace.rules.goalieMinimum, periodStart: "2026-12-14", periodEnd: "2026-12-21" };
        workspace.rules.periods = [{ ...workspace.rules.periods[0], end: planningDayEnd(end) }]; });
      expect(at(RESET), end).toMatchObject({ context: { startDate: "2026-12-21", endDate: "2026-12-27" }, realized: {}, opponent: null });
    }
  });
  it("leaves a connected league on its provider's dates and keeps its earlier locks", () => {
    const provider = { startDate: "2026-12-14", endDate: "2026-12-27" };
    const { saved } = twoWeeks("2026-12-14", workspace => { workspace.context = { ...workspace.context, provider: "yahoo", ...provider }; });
    expect(moveToPlanningRange(saved, currentPlanningRange(new Date(RESET), "America/New_York", provider), planningDay(RESET))).toBe(saved);
    const week = { ...saved, context: { ...saved.context, endDate: "2026-12-20" } };
    const moved = moveToPlanningRange(week, currentPlanningRange(new Date(RESET), "America/New_York", provider), planningDay(RESET));
    expect(moved).toMatchObject({ context: provider, realized: saved.realized, lockedAssignments: saved.lockedAssignments });
  });
  it("keeps an earlier week's lock as history: it binds until 3:00 a.m. Monday and not after, unless its lineup window still runs", () => {
    const { saved } = twoWeeks("2026-12-14"), dates = (today: string, workspace = saved) => currentLineupLocks(workspace.lockedAssignments, workspace, today).map(lock => lock.date);
    expect(dates(planningDay("2026-12-21T07:59:59Z"))).toEqual(["2026-12-20", "2026-12-22"]);
    expect(dates(planningDay(RESET))).toEqual(["2026-12-22"]);
    const window = { ...saved, rules: { ...saved.rules, lineupMode: "weekly" as const, lineupPeriods: [{ id: "both", start: "2026-12-14T05:00:00Z", end: "2026-12-28T05:00:00Z", lockAt: null }] } };
    expect(dates("2026-12-22", window)).toEqual(["2026-12-20", "2026-12-22"]);
  });
});
