import { describe, expect, it } from "vitest";
import { nextStep, type StepKind, type Waiting } from "./nextStep";

const all: StepKind[] = ["storage", "week_over", "two_plans", "tonight", "access", "out_of_date", "question", "chosen_move", "suggested_move"];
const step = (kind: StepKind, id: string = kind): Waiting<string> => ({ id, kind, content: `text of ${id}` });
const ids = (rows: Array<{ id: string }>) => rows.map(row => row.id);

describe("the one line on top", () => {
  it("shows the highest of what waits, whatever order they come in", () => {
    for (let at = 2; at < all.length; at++) { const { line } = nextStep(all.slice(at).reverse().map(kind => step(kind)), []); expect(line?.id).toBe(all[at]); }
  });
  it("keeps the order of what is alike, so the first question stays the first", () => {
    const { line, rest } = nextStep([step("question", "adds left"), step("question", "timing"), step("question", "goalie starts")], []); expect(line?.id).toBe("adds left"); expect(ids(rest)).toEqual(["timing", "goalie starts"]);
  });
  it("never puts a storage warning behind the count, nor into the line: each stands by itself, whole", () => {
    const { always, line, rest, more } = nextStep([step("question"), step("storage", "full"), step("access"), step("storage", "copies")], []);
    expect(ids(always)).toEqual(["full", "copies"]); expect(line?.id).toBe("access"); expect(ids(rest)).toEqual(["question"]); expect(more).toBe(1);
  });
  it("an ended week is always in sight: it is the line, and two versions of a plan stand beside it, not behind it", () => {
    const { always, line, rest } = nextStep([step("two_plans"), step("week_over"), step("suggested_move")], []); expect(line?.id).toBe("week_over"); expect(ids(always)).toEqual(["two_plans"]); expect(rest).toEqual([]);
  });
  it("on an ended week nothing is asked or suggested that only a running week can use", () => {
    const { rest, more } = nextStep([step("week_over"), step("question"), step("suggested_move"), step("chosen_move"), step("tonight"), step("access")], [{ id: "old schedule", content: "x" }]); expect(ids(rest)).toEqual(["access"]); expect(more).toBe(2);
  });
  it("a suggested or chosen move only fills an empty line; it never counts as something still to do", () => {
    const { line, rest, more } = nextStep([step("question"), step("suggested_move"), step("chosen_move")], []); expect(line?.id).toBe("question"); expect(rest).toEqual([]); expect(more).toBe(0);
    expect(nextStep([step("suggested_move"), step("chosen_move")], []).line?.id).toBe("chosen_move");
  });
  it("counts what waits and what is good to know, questions first", () => {
    const { rest, notes, more } = nextStep([step("question", "a"), step("out_of_date"), step("question", "b"), step("access")], [{ id: "n", content: "x" }]); expect(ids(rest)).toEqual(["out_of_date", "a", "b"]); expect(ids(notes)).toEqual(["n"]); expect(more).toBe(4);
  });
  it("has nothing to say when nothing waits", () => { expect(nextStep([], [])).toEqual({ always: [], line: null, rest: [], notes: [], more: 0 }); });
});
