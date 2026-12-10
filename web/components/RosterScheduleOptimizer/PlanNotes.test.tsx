import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.resetModules(); });

const notes = [
  "Add/drop plans need acquisition-effective timing. Review League rules and scoring.",
  "Comparable conditional ability breaks schedule-capacity ties assuming participation; it does not establish projected totals or a start/sit recommendation.",
  "Beam width pruned feasible plans; search is incomplete.",
];

describe("PlanNotes", () => {
  it("maps known planner notes to plain lines and leaves unknown ones without a line", async () => {
    const { plainPlanNote } = await import("./PlanNotes");
    expect(plainPlanNote(notes[0])).toBe("Set when adds take effect in League rules and scoring.");
    expect(plainPlanNote("Streaming chains need acquisition timing and cost. Review League rules and scoring.")).toBe("To plan pickups, set when adds take effect and adds used per pickup.");
    expect(plainPlanNote(notes[2])).toBeNull();
  });

  it("maps the ticket 2 notes: a named identity gap, goalie appearances from starts, and missing league inputs", async () => {
    const { plainPlanNote } = await import("./PlanNotes");
    expect(plainPlanNote("Vladimir Tarasenko isn't matched to an NHL player yet, so this plan counts no games for him."))
      .toBe("Vladimir Tarasenko isn't in our player list yet, so plans count no games for him.");
    expect(plainPlanNote("Goalie appearances are projected from starts, a floor: relief appearances can add more."))
      .toBe("Goalie appearances are counted from projected starts; relief appearances can only add more.");
    expect(plainPlanNote("Weekly lineup window or lock time is unverified for 2026-12-09.")).toBe("Set your weekly lineup lock times in League rules.");
  });

  it.each([["production", false], ["development", true]])("shows the raw planner text only outside production (%s)", async (mode, raw) => {
    vi.stubEnv("NODE_ENV", mode);
    vi.resetModules();
    const { default: PlanNotes } = await import("./PlanNotes");
    const { container } = render(<PlanNotes notes={notes} />);
    const text = container.textContent ?? "";
    expect(text).toContain("Set when adds take effect in League rules and scoring.");
    expect(text).toContain("ordered by their per-game projections");
    for (const jargon of ["acquisition-effective", "conditional ability", "Beam width"]) expect(text.includes(jargon)).toBe(raw);
  });
});
