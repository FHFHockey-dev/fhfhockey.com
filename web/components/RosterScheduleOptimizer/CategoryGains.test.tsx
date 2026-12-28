import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { PlanEvaluation } from "lib/rosterScheduleOptimizer/planningTypes";
import CategoryGains from "./CategoryGains";

afterEach(cleanup);
/** V-08: a difference that rests on goalie points a missed minimum may take away says so, unless both plans start the same goalies. */
it("says when a points difference holds only if the goalie minimum is reached", () => {
  const plan = (projectedValue: number, goalie: string, state?: "kept" | "unknown") => ({ legal: true, budgetVerified: true, comparisonEligible: true, forecastManifestId: "m", projectedValue, assignments: [{ date: "2026-12-23", playerId: goalie, gameId: "g", slotId: "G#1" }], ...(state ? { goaliePoints: { state, banked: 0, plays: [{ date: "2026-12-23", playerId: goalie, gameId: "g" }] } } : {}) }) as unknown as PlanEvaluation;
  const text = (baseline: PlanEvaluation, next: PlanEvaluation) => { cleanup(); return render(<CategoryGains {...{ baseline, plan: next, scoring: { mode: "points", weights: {}, categories: [] }, label: "Your plan", reviewed: true, snapshot: null } as unknown as Parameters<typeof CategoryGains>[0]} />).container.textContent; };
  expect(text(plan(10, "a"), plan(19, "b"))).toContain("No moves 10 → with plan 19 (+9)"); expect(text(plan(10, "a", "kept"), plan(19, "b", "kept"))).toContain("(+9)");
  expect(text(plan(10, "a", "unknown"), plan(19, "b", "unknown"))).toContain("(+9 if you reach your goalie minimum)"); expect(text(plan(10, "a", "unknown"), plan(19, "a", "unknown"))).toContain("(+9)");
});
