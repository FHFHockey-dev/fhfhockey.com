import { describe, expect, it } from "vitest";
import { DROP_MARKS, carryDropMarks, dropMarked, toggleDrop } from "./dropMarks";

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
