import { describe, expect, it } from "vitest";
import type { PlanIntent, PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import { DROP_MARKS, carryDropMarks, choosePlan, chosenDrops, dropMarked, toggleDrop } from "./dropMarks";

const roster = ["a", "b", "c", "locked"];
const droppable = (id: string) => id !== "locked";

describe("Drop boxes stored as the planner's protect list (TJ 2026-12-06)", () => {
  it("protects everyone else once one box is ticked, and no one when the last tick is cleared", () => {
    const first = toggleDrop(roster, [], "a", droppable);
    expect(first).toEqual([DROP_MARKS, "b", "c", "locked"]);
    expect([...dropMarked(roster, first, droppable)]).toEqual(["a"]);
    expect(toggleDrop(roster, first, "a", droppable)).toEqual([]);
  });

  it("keeps every droppable player ticked as ticked, while protecting none of them", () => {
    const all = ["a", "b", "c"].reduce((list, id) => toggleDrop(roster, list, id, droppable), [] as string[]);
    expect(all).toEqual([DROP_MARKS, "locked"]);
    expect([...dropMarked(roster, all, droppable)]).toEqual(["a", "b", "c"]);
  });

  it("never ticks a player who can't be dropped", () => {
    expect(toggleDrop(roster, [], "locked", droppable)).toEqual([]);
    expect(dropMarked(roster, [DROP_MARKS, "b"], droppable).has("locked")).toBe(false);
  });

  it("keeps a newcomer protected and hands the choice back when the last ticked player leaves", () => {
    const ticked = toggleDrop(roster, [], "a", droppable);
    const joined = carryDropMarks(roster, [...roster, "new"], ticked, droppable);
    expect(joined).toContain("new");
    expect([...dropMarked([...roster, "new"], joined, droppable)]).toEqual(["a"]);
    expect(carryDropMarks(roster, ["b", "c", "locked"], ticked, droppable)).toEqual([]);
    expect(carryDropMarks(roster, roster, ticked, droppable)).toBe(ticked);
    expect(carryDropMarks([], roster, ticked, droppable)).toBe(ticked);
  });

  it("reads a list saved before the Drop boxes as ticks on every unprotected droppable player", () => {
    expect([...dropMarked(roster, ["a"], droppable)]).toEqual(["b", "c"]);
  });
});

describe("the chosen plan's drop, read from its saved steps", () => {
  const week = ["2026-10-19", "2026-10-20", "2026-10-21"];
  const add = (playerId: string, dropPlayerId: string | undefined, day = 20): PlanStep => ({ id: playerId, type: "add", playerId, ...(dropPlayerId ? { dropPlayerId } : {}), at: `2026-10-${day}T11:00:00Z`, effectiveAt: `2026-10-${day}T11:00:00Z`, conditional: true, dependsOn: [] });
  const read = (steps: PlanStep[], protectedPlayerIds: string[] = [], ids = roster) => chosenDrops({ steps, protectedPlayerIds } as unknown as PlanIntent, ids, week);

  it("names every roster player dropped on the first day with a drop, and never a pickup the plan drops later", () => {
    expect(read([add("x", "b"), add("y", "x", 21), add("z", "a")])).toEqual(["b", "a"]);
    expect(read([add("x", "b", 21), add("z", "a")])).toEqual(["a"]);
    expect(read([{ ...add("a", undefined), type: "drop" }, add("x", undefined)])).toEqual(["a"]);
  });
  it("tells a plan that drops nobody from no plan, another week's plan and a plan already carried out", () => {
    expect(read([add("x", undefined)])).toEqual([]);
    expect(read([add("x", undefined), add("y", "x", 21)])).toEqual([]);
    expect(read([])).toBeNull();
    expect(read([{ ...add("a", undefined), type: "reserve" }])).toBeNull();
    expect(read([add("x", "a", 28)])).toBeNull();
    expect(read([add("x", "gone")])).toBeNull();
  });
  it("gives way to Drop boxes that rule the plan out", () => {
    const only = (id: string) => toggleDrop(roster, [], id, droppable);
    expect(read([add("x", "a")], only("a"))).toEqual(["a"]);
    expect(read([add("x", "a")], only("b"))).toBeNull();
    expect(read([add("x", undefined)], only("b"))).toBeNull();
  });
  it("replaces earlier ticks with the drops of the plan just chosen, and never touches a protect list the ticks did not write", () => {
    const ticks = ["a", "b"].reduce((list, id) => toggleDrop(roster, list, id, droppable), [] as string[]);
    const choose = (steps: PlanStep[], protectedPlayerIds: string[]) => choosePlan({ steps: [], protectedPlayerIds } as unknown as PlanIntent, steps, roster, droppable);
    expect([...dropMarked(roster, choose([add("x", "a")], ticks).protectedPlayerIds, droppable)]).toEqual(["a"]);
    expect(choose([add("x", undefined)], ticks).protectedPlayerIds).toEqual([]);
    expect(choose([add("x", "c")], ticks).protectedPlayerIds).toEqual([]);
    expect(choose([add("x", undefined)], ["b", "locked"]).protectedPlayerIds).toEqual(["b", "locked"]);
    expect(dropMarked(roster, choose([add("x", undefined)], ticks).protectedPlayerIds, droppable).has("locked")).toBe(false);
  });
});
