// @vitest-environment node
// The shape of "team 8" (real projections of Nov 23, 2026): four adds, mixed positions and players who fill two slots. There
// Best projected points returned +15.0 though a legal four-add plan was worth +15.9. The older reference sets held only
// centers, so a pickup never had to move a starter to another slot. Every legal sequence, scored without the planner.
import { beforeEach, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { evaluatePlan, planRoster } from "./planning";
import type { PlanIntent } from "./planningTypes";
import { policy, week, type Row } from "./syntheticWeek.fixture";
import { defaultIntent } from "./workspace";

beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(policy); });
type Goal = "outcome" | "agp";
const SLOTS = { C: 1, LW: 1, D: 1, UTIL: 1, G: 0 }, ORDER = ["C", "LW", "D", "UTIL"], fits = (row: Row, slot: string) => slot === "UTIL" || row.positions!.includes(slot);
/** The most a night's players can be worth in the four slots; a start counts far above any points under Most starts. */
function night(rows: Row[], goal: Goal, slot = 0): number {
  if (slot === ORDER.length || !rows.length) return 0;
  let best = night(rows, goal, slot + 1);
  rows.forEach((row, index) => { if (fits(row, ORDER[slot])) best = Math.max(best, row.value + (goal === "agp" ? 1e4 : 0) + night(rows.filter((_, other) => other !== index), goal, slot + 1)); });
  return best;
}
function everySequence(rows: Row[], adds: number, goal: Goal): number {
  const nights = new Map<string, number>(), memo = new Map<string, number>(), all = rows.map((_, index) => index);
  const worth = (held: number, day: number) => { const key = `${day}|${held}`; if (!nights.has(key)) nights.set(key, night(rows.filter((row, index) => held & (1 << index) && row.on.includes(day)), goal)); return nights.get(key)!; };
  const go = (day: number, held: number, used: number, left: number): number => {
    if (day === 7) return 0;
    const key = `${day}|${held}|${used}|${left}`, known = memo.get(key);
    if (known !== undefined) return known;
    let best = worth(held, day) + go(day + 1, held, used, left);
    if (left) for (const add of all) if (!(used & (1 << add))) for (const gone of all) if (held & (1 << gone) && !rows[gone].keep) best = Math.max(best, go(day, held & ~(1 << gone) | (1 << add), used | (1 << add), left - 1));
    memo.set(key, best); return best;
  };
  const own = all.reduce((mask, index) => rows[index].own ? mask | (1 << index) : mask, 0);
  return go(0, own, own, adds);
}
it("finds the best four-add plan for each goal with mixed positions, and neither goal's plan beats the other's at its own goal", () => {
  let seed = 8; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }, pick = (count: number) => Math.floor(random() * count);
  const nights = (most: number) => [0, 1, 2, 3, 4, 5, 6].filter(() => pick(7) < most), spots = [["C"], ["LW"], ["D"], ["C", "LW"], ["LW", "RW"], ["D"]];
  let fourAdds = 0, twoSpots = 0;
  for (let round = 0; round < 40; round++) {
    const row = (id: string, most: number, top: number, over: Partial<Row> = {}): Row => ({ id, on: nights(most), value: 1 + pick(top * 4) / 4, positions: spots[pick(spots.length)], ...over });
    const rows = [row("ka", 4, 6, { own: true, keep: true }), row("kb", 4, 6, { own: true, keep: true }), row("kc", 3, 6, { own: true, keep: true }), row("da", 3, 3, { own: true }), row("db", 4, 3, { own: true }), ...["fa", "fb", "fc", "fd", "fe", "ff"].map(id => row(id, 2 + pick(2), 6))];
    const snapshot = week(rows, SLOTS, 1, 4), protectedPlayerIds = ["ka", "kb", "kc"], top = (goal: Goal) => planRoster(snapshot, { ...defaultIntent(), objective: goal, goalieCoverage: "accept_risk", protectedPlayerIds } as PlanIntent);
    const plans = { outcome: top("outcome"), agp: top("agp") };
    for (const goal of ["outcome", "agp"] as const) {
      const result = plans[goal], chain = result.streaming!.chains[0], got = chain?.evaluation ?? result.baseline, best = everySequence(rows, 4, goal);
      expect(goal === "agp" ? got.activeGames : got.projectedValue!, `${round} ${goal}`).toBeCloseTo(goal === "agp" ? Math.floor(best / 1e4) : best, 6);
      const other = plans[goal === "agp" ? "outcome" : "agp"].streaming!.chains[0];
      if (other) { const judged = evaluatePlan(snapshot, { ...defaultIntent(), steps: [], goalieCoverage: "accept_risk", protectedPlayerIds } as PlanIntent, goal, other.steps, false);
        expect(goal === "agp" ? got.activeGames : got.projectedValue!).toBeGreaterThanOrEqual((goal === "agp" ? judged.activeGames : judged.projectedValue!) - 1e-9); }
      if (chain?.addsUsed === 4) fourAdds++;
      if (chain?.spots === 2) twoSpots++;
    }
  }
  expect(fourAdds).toBeGreaterThan(15); expect(twoSpots).toBeGreaterThan(30);
}, 120_000);
