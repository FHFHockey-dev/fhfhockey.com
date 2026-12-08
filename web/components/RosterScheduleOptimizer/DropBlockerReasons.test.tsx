import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DropBlockerReasons, { blockerLines } from "./DropBlockerReasons";

afterEach(() => { cleanup(); vi.unstubAllEnvs(); });
const names: Record<string, string> = { a: "Nikita Kucherov", b: "Nathan MacKinnon", c: "Cale Makar", d: "Adam Fox" };
const nameOf = (id: string) => names[id] ?? id;
const blockers = [
  { playerId: "a", reason: "has unknown projected points: no usable GOALS, SHOTS_ON_GOAL (missing target, use not approved) for 2026-12-07, 2026-12-10" },
  { playerId: "b", reason: "has unknown projected points: no FORGE projection issued for 2026-12-08" },
  { playerId: "c", reason: "has unknown projected points: league positions not verified" },
  { playerId: "d", reason: "in IR without verified IR eligibility, which blocks additions; resolve the reserve position or refresh league data" },
  { playerId: null, reason: "the no-move lineup fails a rule check (slot C over capacity)" },
];

describe("drop blocker reasons", () => {
  it("groups players under one plain line per kind of gap", () => {
    expect(blockerLines(blockers, nameOf)).toEqual([
      "No projection yet: Nikita Kucherov, Nathan MacKinnon.",
      "League positions not confirmed: Cale Makar.",
      "In a reserve spot your league hasn't confirmed: Adam Fox.",
      "Your current lineup breaks a league rule.",
    ]);
  });

  it.each([["production", false], ["development", true]])("shows the raw planner reasons only outside production (%s)", (env, raw) => {
    vi.stubEnv("NODE_ENV", env);
    const { container } = render(<DropBlockerReasons blockers={blockers} nameOf={nameOf} />);
    expect(container.textContent).toContain("No projection yet: Nikita Kucherov, Nathan MacKinnon.");
    for (const jargon of ["SHOTS_ON_GOAL", "FORGE", "2026-12-07", "use not approved", "no-move"]) expect(container.textContent?.includes(jargon)).toBe(raw);
  });
});
