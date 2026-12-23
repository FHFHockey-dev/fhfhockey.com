import { describe, expect, it } from "vitest";
import { newerStoredPlan, parkedPlan, parkPlan, samePlan, seePlan, settledSaves, type SeenPlans } from "./newerPlan";
import type { PlanningWorkspace } from "./planningTypes";
import { defaultWorkspace, writeWorkspace } from "./workspace";

const store = () => { const map = new Map<string, string>(); return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) }; };
const manual = defaultWorkspace(new Date("2026-12-16T12:00:00Z")), at = (plan: PlanningWorkspace, asOf: string) => ({ ...plan, context: { ...plan.context, asOf } });
const yahoo: PlanningWorkspace = { ...manual, context: { ...manual.context, provider: "yahoo", leagueId: "l", teamId: "t" }, roster: ["a", "b"].map(playerId => ({ playerId, position: "active" as const })) };
const ticks = (plan: PlanningWorkspace, ids: string[]) => ({ ...plan, intent: { ...plan.intent, protectedPlayerIds: ids } });

describe("the same plan in two places", () => {
  it("ignores times and revisions, and sees any entry that changed", () => {
    expect(samePlan(manual, { ...at(manual, "2026-12-17T12:00:00Z"), intent: { ...manual.intent, revision: 9 } })).toBe(true);
    expect(samePlan(manual, { ...manual, realized: { GOALS: 1 } })).toBe(false); expect(samePlan(manual, { ...manual, managerRuleOverrides: { acquisitionCost: 2 } as PlanningWorkspace["managerRuleOverrides"] })).toBe(false);
  });
  it("ignores what each tab reads from Yahoo by itself, not what the manager chose", () => {
    const refreshed = { ...yahoo, roster: [...yahoo.roster, { playerId: "c", position: "active" as const }], rules: { ...yahoo.rules, acquisitionCost: 5 } };
    expect(samePlan(yahoo, ticks(refreshed, ["c"]))).toBe(true); expect(samePlan(yahoo, ticks(refreshed, ["a"]))).toBe(false); expect(samePlan(manual, { ...manual, roster: refreshed.roster })).toBe(false);
  });
});
describe("a plan stored since this tab last looked", () => {
  it("is found whatever its time says, and only when it differs", () => {
    const storage = store(), seen: SeenPlans = new Map(), mine = { ...manual, realized: { GOALS: 9 } }; writeWorkspace(storage, manual); seePlan(seen, storage, manual.context, null);
    expect(newerStoredPlan(seen, storage, mine, null)).toBeNull();
    writeWorkspace(storage, at({ ...manual, realized: { GOALS: 20 } }, "2026-12-01T00:00:00Z")); expect(newerStoredPlan(seen, storage, mine, null)).toMatchObject({ unsaved: true, plan: { realized: { GOALS: 20 } } }); expect(newerStoredPlan(seen, storage, manual, null)).toMatchObject({ unsaved: false });
    writeWorkspace(storage, at(mine, "2026-12-18T00:00:00Z")); expect(newerStoredPlan(seen, storage, mine, null)).toBeNull(); expect(newerStoredPlan(seen, storage, mine, "someone")).toBeNull();
  });
});
describe("a plan waiting for a choice", () => {
  it("comes back for its own account and dates, until it is settled", () => {
    const session = store(), other = { ...manual, context: { ...manual.context, startDate: "2026-12-21", endDate: "2026-12-27" } };
    parkPlan(session, manual, [other], "me"); parkPlan(session, other, [], "me"); expect(parkedPlan(session, manual.context, "me")!.workspace).toEqual(manual); expect(parkedPlan(session, null, "someone")).toBeNull(); expect(parkedPlan(session, null, null)).toBeNull();
    parkPlan(session, manual, null, "me"); expect(parkedPlan(session, manual.context, "me")).toBeNull(); expect(parkedPlan(session, other.context, "me")).not.toBeNull();
  });
  it("keeps the plan without its Undo steps when both don't fit, and survives broken storage", () => {
    const session = store(), small = { ...session, setItem: (key: string, value: string) => { if (value.length > 3 * JSON.stringify(manual).length) throw new Error("full"); session.setItem(key, value); } };
    parkPlan(small, manual, Array(5).fill(manual), null); expect(parkedPlan(small, null, null)).toMatchObject({ history: [] });
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } }; parkPlan(broken, manual, [], null); expect(parkedPlan(broken, null, null)).toBeNull(); expect(settledSaves(broken, null, "x")).toEqual(["x"]);
  });
  it("remembers the last 20 settled saves for each account", () => { const storage = store(); for (let index = 0; index < 25; index++) settledSaves(storage, "me", `${index}`); expect(settledSaves(storage, "me")).toHaveLength(20); expect(settledSaves(storage, "me")).toContain("24"); expect(settledSaves(storage, null)).toEqual([]); });
});
