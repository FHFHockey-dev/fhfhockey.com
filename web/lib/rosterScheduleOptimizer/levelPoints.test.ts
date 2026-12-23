import { describe, expect, it } from "vitest";
import { compareCandidateFits } from "../../components/RosterScheduleOptimizer/CandidateBrowser";
import { candidatePlanForSort, compareCandidatePlans, ownershipBrokeTie, supersedesSwap, type CandidatePlan } from "./candidatePlanMetrics";

/** Under Best projected points, level points put complete swaps first, and starts decide only between two complete ones (TJ #336). */
const plan = (id: string, netAGP: number, extra: Partial<CandidatePlan> = {}) => ({ netAGP, netPoints: 4, steps: [{ id, type: "add", playerId: "fa", dropPlayerId: id }], ...extra }) as CandidatePlan;
const missing = { pointsIncomplete: true as const }, known = plan("known", 1), partial = plan("partial", 3, missing);
type Row = Parameters<typeof compareCandidateFits>[0];
const row = (item: CandidatePlan) => ({ player: { id: item.steps[0].id, name: item.steps[0].id }, plan: item, activeGames: item.netAGP, activePoints: item.netPoints }) as Row;
const swaps = (rows: CandidatePlan[], sort: "points" | "schedule") => [...rows].sort((a, b) => compareCandidatePlans(a, b, sort)).map(item => item.steps[0].id);
const list = (rows: CandidatePlan[], sort: "points" | "schedule") => rows.map(row).sort((a, b) => compareCandidateFits(a, b, sort)).map(item => item.player.id);

describe.each([["one player's swaps", swaps], ["the Best Fit list", list]])("level points in %s", (_name, order) => {
  it("puts a complete swap with one more start above an incomplete one with three", () => {
    expect(order([partial, known], "points")).toEqual(["known", "partial"]);
    expect(order([known, partial], "points")).toEqual(["known", "partial"]);
  });
  it("lets starts decide between two complete swaps, and not between two incomplete ones", () => {
    expect(order([plan("a", 1), plan("b", 3)], "points")).toEqual(["b", "a"]);
    expect(order([plan("b", 3, missing), plan("a", 1, missing)], "points")).toEqual(["a", "b"]);
  });
  it("still ranks more points first, complete or not", () => { expect(order([known, plan("more", 0, { ...missing, netPoints: 5 })], "points")).toEqual(["more", "known"]); });
  it("leaves the starts goal as it was", () => { expect(order([known, partial], "schedule")).toEqual(["partial", "known"]); });
});
it("never calls a complete and an incomplete swap the same result, or picks between them by ownership", () => {
  const complete = plan("popular", 2, { droppedOwnership: 40 }), level = plan("obscure", 2, { ...missing, droppedOwnership: 2 });
  expect(candidatePlanForSort([level, complete], "points")).toBe(complete);
  expect(ownershipBrokeTie([level, complete], level, "points")).toBe(false);
});
describe("pruning a player's swaps", () => {
  it("never drops a complete swap for an incomplete one, whatever the starts or points", () => {
    expect(supersedesSwap(partial, known)).toBe(false); expect(supersedesSwap(plan("rich", 3, { ...missing, netPoints: 9 }), known)).toBe(false);
  });
  it("still drops a complete swap with fewer starts and the same points for a better complete one", () => {
    expect(supersedesSwap(plan("b", 3), known)).toBe(true); expect(supersedesSwap(known, plan("b", 3))).toBe(false); expect(supersedesSwap(known, plan("late", 1, missing))).toBe(false);
    expect(supersedesSwap(plan("b", 3), partial)).toBe(false); expect(supersedesSwap(plan("b", 4), partial)).toBe(true);
  });
});
it("judges a swap by its points lineup under the points goal, as the full plan does, when a starts-first lineup ties on points (TJ #434)", () => {
  const byStarts = plan("same", 0, { objective: "agp", netPoints: 0 }), byPoints = plan("same", -0.9, { objective: "outcome", netPoints: 0 });
  for (const rows of [[byStarts, byPoints], [byPoints, byStarts]]) for (const sort of ["points", "schedule"] as const) expect(candidatePlanForSort(rows, sort, "points")).toBe(byPoints);
  expect(candidatePlanForSort([byStarts, byPoints], "schedule", "games")).toBe(byStarts);
  expect(supersedesSwap(byStarts, byPoints)).toBe(false);
});
