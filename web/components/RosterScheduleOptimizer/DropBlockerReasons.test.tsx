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

  it("groups players by why their projection is missing when the cause is known (TJ #331)", () => {
    const cause = (id: string) => id === "a" ? { cause: "not_in_lineup" as const, short: "Not in projected lineup", text: "" } : { cause: "no_projection" as const, short: "No projection", text: "" };
    expect(blockerLines(blockers.slice(0, 3), nameOf, cause)).toEqual([
      "Not in projected lineup: Nikita Kucherov.", "No projection yet: Nathan MacKinnon.", "League positions not confirmed: Cale Makar."]);
  });

  it("names a failed rule check's causes when they are missing inputs (TJ 2026-12-08)", () => {
    expect(blockerLines([{ playerId: null, reason: "the no-move lineup fails a rule check (Resolve missing roster identities before accepting a complete plan. Goalie minimum semantics are incomplete.)" }], nameOf)).toEqual([
      "A player on your roster isn't in our player list yet, so plans leave him out.",
      "Set how your goalie minimum counts, and its penalty, in League rules.",
    ]);
    expect(blockerLines([{ playerId: null, reason: "the no-move lineup fails a rule check (Goalie minimum semantics are incomplete. slot C over capacity)" }], nameOf))
      .toEqual(["Your current lineup breaks a league rule."]);
  });

  it("says details are missing, not that a rule breaks, when the planner reports incomplete inputs (RSO ticket 2d)", () => {
    expect(blockerLines([{ playerId: null, reason: "league or roster inputs are incomplete (Lineup mode is unsupported.)" }], nameOf))
      .toEqual(["Choose daily or weekly lineups in League rules."]);
    expect(blockerLines([{ playerId: null, reason: "league or roster inputs are incomplete (Roster slot LW/RW is not supported.)" }], nameOf))
      .toEqual(["We need a few more league or roster details first."]);
    expect(blockerLines([{ playerId: null, reason: "the no-move lineup fails a rule check (Locked assignment for a on 2026-10-05 cannot be verified.)" }], nameOf))
      .toEqual(["Your current lineup breaks a league rule."]);
  });

  it.each([["production", false], ["development", true]])("shows the raw planner reasons only outside production (%s)", (env, raw) => {
    vi.stubEnv("NODE_ENV", env);
    const { container } = render(<DropBlockerReasons blockers={blockers} nameOf={nameOf} />);
    expect(container.textContent).toContain("No projection yet: Nikita Kucherov, Nathan MacKinnon.");
    for (const jargon of ["SHOTS_ON_GOAL", "FORGE", "2026-12-07", "use not approved", "no-move"]) expect(container.textContent?.includes(jargon)).toBe(raw);
  });
});
