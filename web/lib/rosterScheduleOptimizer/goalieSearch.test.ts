// @vitest-environment node
// TJ #342: the plan search weighs a goalie's game by his start chance. Every legal sequence, scored without the planner.
import { beforeEach, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { planRoster } from "./planning";
import type { PlanIntent } from "./planningTypes";
import { startValue } from "./startCounts";
import { policy, week, type Row } from "./syntheticWeek.fixture";
import { defaultIntent } from "./workspace";

beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(policy); });
type Goal = "outcome" | "agp";
const START = 1e6, chanceOf = (row: Row) => row.goalie ? row.chance ?? 0 : 1;
const worth = (row: Row, goal: Goal) => goal === "outcome" ? Math.max(0, row.value) : START * chanceOf(row) + row.value;
/** One center and one goalie play each night. */
const night = (rows: Row[], goal: Goal) => [true, false].reduce((sum, goalie) => sum + Math.max(0, ...rows.filter(row => !!row.goalie === goalie).map(row => worth(row, goal))), 0);
function everySequence(rows: Row[], adds: number, goal: Goal): number {
  const memo = new Map<string, number>(), all = rows.map((_, index) => index);
  const go = (day: number, held: number, used: number, left: number): number => {
    if (day === 7) return 0;
    const key = `${day}|${held}|${used}|${left}`, known = memo.get(key);
    if (known !== undefined) return known;
    let best = night(rows.filter((row, index) => held & (1 << index) && row.on.includes(day)), goal) + go(day + 1, held, used, left);
    if (left) for (const add of all) if (!(used & (1 << add))) for (const gone of all) if (held & (1 << gone) && !rows[gone].keep) best = Math.max(best, go(day, held & ~(1 << gone) | (1 << add), used | (1 << add), left - 1));
    memo.set(key, best); return best;
  };
  const own = all.reduce((mask, index) => rows[index].own ? mask | (1 << index) : mask, 0);
  return go(0, own, own, adds);
}
it("finds the best three-add plan with fractional goalie starts, for each goal", () => {
  let seed = 342; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }, pick = (count: number) => Math.floor(random() * count);
  const nights = (most: number) => [0, 1, 2, 3, 4, 5, 6].filter(() => pick(7) < most), used = { goalie: 0, skater: 0 };
  for (let round = 0; round < 60; round++) {
    const goalie = (id: string, most: number, own = false): Row => ({ id, on: nights(most), value: 1 + pick(20) / 4, goalie: true, chance: (1 + pick(19)) / 20, own });
    const skater = (id: string, most: number, over: Partial<Row> = {}): Row => ({ id, on: nights(most), value: 1 + pick(20) / 4, ...over });
    const rows = [skater("ka", 3, { own: true, keep: true }), skater("da", 3, { own: true }), goalie("ga", 3, true), goalie("gb", 5), goalie("gc", 4), goalie("gd", 3), skater("fa", 3), skater("fb", 2), skater("fc", 3)];
    for (const goal of ["outcome", "agp"] as const) {
      const result = planRoster(week(rows, { C: 1, G: 1 }, 1, 3), { ...defaultIntent(), objective: goal, goalieCoverage: "accept_risk", protectedPlayerIds: ["ka"] } as PlanIntent);
      const chain = result.streaming!.chains[0], got = chain?.evaluation ?? result.baseline, best = everySequence(rows, 3, goal);
      if (goal === "outcome") expect(got.projectedValue!, `${round} points`).toBeCloseTo(best, 6);
      else { const starts = Math.floor(best / START * 20 + 1e-3) / 20; expect(startValue(got), `${round} starts`).toBeCloseTo(starts, 6); expect(got.projectedValue!, `${round} points at the same starts`).toBeCloseTo(best - starts * START, 3); }
      for (const step of chain?.steps ?? []) used[step.playerId.startsWith("g") ? "goalie" : "skater"]++;
    }
  }
  expect(used.goalie).toBeGreaterThan(40); expect(used.skater).toBeGreaterThan(40);
}, 120_000);
