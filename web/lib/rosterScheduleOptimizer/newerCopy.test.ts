import { describe, expect, it } from "vitest";
import { keepPlan, keptPlan, newerCopy } from "./newerCopy";
import type { PlanningWorkspace } from "./planningTypes";
import { defaultWorkspace, readWorkspace, writeWorkspace } from "./workspace";

const store = () => { const map = new Map<string, string>(); return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), key: (index: number) => [...map.keys()][index] ?? null, get length() { return map.size; } }; };
const base = defaultWorkspace(new Date("2026-10-12T12:00:00Z")), step = (playerId: string, day: string) => ({ id: playerId, type: "add" as const, playerId, at: `${day}T22:00:00.000Z`, effectiveAt: `${day}T22:00:00.000Z`, conditional: true, dependsOn: [] });
const period = { id: "two weeks", start: "2026-10-05T07:00:00Z", end: "2026-10-19T07:00:00Z", remaining: 3, source: "manager" as const }, week = { startDate: "2026-10-12", endDate: "2026-10-18" };
function plan(startDate: string, endDate: string, minute: number, steps: string[][], change: Partial<PlanningWorkspace> = {}, league = "manual"): PlanningWorkspace {
  return { ...base, context: { ...base.context, leagueId: league, startDate, endDate, asOf: `2026-10-12T12:${String(minute).padStart(2, "0")}:00.000Z` }, rules: { ...base.rules, periods: [period] }, realized: { GOALS: 9 },
    intent: { ...base.intent, steps: steps.map(([id, day]) => step(id, day)) }, ...change };
}
const find = (current: PlanningWorkspace, ...others: PlanningWorkspace[]) => { const storage = store(); for (const other of [current, ...others]) writeWorkspace(storage, other); return newerCopy(storage, current, week, null, "2026-10-12")?.context.startDate ?? null; };
const whole = plan("2026-10-05", "2026-10-18", 10, [["a", "2026-10-13"]]);

describe("newer changes to a matchup stored under other dates (TJ #439)", () => {
  it("offers a copy edited later, and never one edited earlier or at the same time", () => {
    expect(find(whole, plan("2026-10-12", "2026-10-18", 20, []))).toBe("2026-10-12");
    for (const minute of [0, 10]) expect(find(whole, plan("2026-10-12", "2026-10-18", minute, []))).toBeNull();
    expect(find(plan("2026-10-12", "2026-10-18", 5, []), whole)).toBe("2026-10-05");
  });
  it("offers the latest of several", () => { expect(find(whole, plan("2026-10-12", "2026-10-18", 20, []), plan("2026-10-14", "2026-10-18", 30, [["b", "2026-10-15"]]))).toBe("2026-10-14"); });
  it("leaves every stored copy as it was", () => {
    const storage = store(), other = plan("2026-10-12", "2026-10-18", 20, []); for (const item of [other, whole]) writeWorkspace(storage, item);
    const before = Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!)); newerCopy(storage, whole, week, null, "2026-10-12");
    expect(Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!))).toEqual(before);
  });
  it("says nothing when only the revision, the drop-tick marker, last week's locks or last week's moves differ", () => {
    const same = plan("2026-10-12", "2026-10-18", 20, [["a", "2026-10-13"]], {}), marked = { ...same, intent: { ...same.intent, revision: 9, protectedPlayerIds: ["rso:drop-marks"] } };
    const older = { ...whole, intent: { ...whole.intent, steps: [step("z", "2026-10-06"), ...whole.intent.steps] }, lockedAssignments: [{ date: "2026-10-06", playerId: "gone", slotId: "C#1", source: "manager" as const }] };
    expect(find(older, marked)).toBeNull();
    expect(find(whole, { ...same, realized: { GOALS: 11 } })).toBe("2026-10-12"); expect(find(whole, { ...same, intent: { ...same.intent, protectedPlayerIds: ["p"] } })).toBe("2026-10-12");
    const player = (id: string, canDrop: boolean) => ({ id, nhlId: null, name: id, teamAbbreviation: null, eligiblePositions: ["C"], playerClass: "skater" as const, availability: "rostered" as const, ownership: null, canDrop, holdValue: null, reserveEligibility: [] });
    const people = { ...whole, manualPlayers: [player("p", true), player("q", true)] };
    expect(find(people, { ...same, manualPlayers: [player("q", true), player("p", true)] })).toBeNull(); expect(find(people, { ...same, manualPlayers: [player("p", false), player("q", true)] })).toBe("2026-10-12");
  });
  it("keeps leagues, accounts and other matchups apart", () => {
    expect(find(whole, plan("2026-10-12", "2026-10-18", 20, [], {}, "second"))).toBeNull();
    const storage = store(); writeWorkspace(storage, plan("2026-10-12", "2026-10-18", 20, []), [], "someone"); expect(newerCopy(storage, whole, week, null, "2026-10-12")).toBeNull();
    expect(find(whole, plan("2026-10-12", "2026-10-25", 20, []))).toBeNull(); expect(find(whole, plan("2026-10-19", "2026-10-25", 20, []))).toBeNull();
  });
  it("says nothing in ordinary one-week use, for a week that has ended, or for a provider's team", () => {
    const weekly = { rules: { ...base.rules, periods: [{ ...period, start: "2026-10-12T07:00:00Z" }] } };
    expect(find(plan("2026-10-12", "2026-10-18", 10, [], weekly), plan("2026-10-05", "2026-10-11", 20, [["b", "2026-10-07"]], weekly), plan("2026-10-14", "2026-10-16", 30, [["b", "2026-10-15"]], weekly))).toBeNull();
    expect(find(whole, plan("2026-10-05", "2026-10-11", 20, []))).toBeNull();
    const yahoo = (item: PlanningWorkspace): PlanningWorkspace => ({ ...item, context: { ...item.context, provider: "yahoo" } }); expect(find(yahoo(whole), yahoo(plan("2026-10-12", "2026-10-18", 20, [])))).toBeNull();
  });
  it("stores the plan on screen first, says when it can't, and leaves another tab's newer plan alone", () => {
    const storage = store(), read = () => readWorkspace(storage, whole.context)!.intent.steps.length; writeWorkspace(storage, { ...whole, intent: { ...whole.intent, steps: [] } });
    expect(keepPlan(storage, whole, [], null)).toBe(true); expect(read()).toBe(1);
    expect(keepPlan({ ...storage, getItem: storage.getItem, setItem: () => { throw new Error("full"); } }, whole, [], null)).toBe(false);
    writeWorkspace(storage, plan("2026-10-05", "2026-10-18", 30, [])); expect(keepPlan(storage, whole, [], null)).toBe(true); expect(read()).toBe(0);
  });
  it("remembers the copy the manager chose not to open, and survives blocked storage", () => {
    const storage = store(); expect(keptPlan(storage)).toBe(""); keptPlan(storage, "x"); expect(keptPlan(storage)).toBe("x");
    expect(keptPlan({ ...store(), getItem: () => { throw new Error("blocked"); } }, "x")).toBe("x");
  });
});
