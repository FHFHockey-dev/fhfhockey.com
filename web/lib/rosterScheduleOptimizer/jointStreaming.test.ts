// @vitest-environment node
// The joint search against every legal sequence on small seeded weeks: mixed positions, displaced starters, late adds,
// first drops that are locked for a while and pickups who can't be dropped again. The reference shares no code with it.
import { describe, expect, it } from "vitest";
import { createJointSearch, type JointDay, type JointDrop, type JointPlayer } from "./jointStreaming";

const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
/** Heaviest lineup by trying every player in every slot. */
function heaviest(slots: number[], rows: Array<{ types: number; weight: number }>, at = 0, used = 0): number {
  if (at === slots.length) return 0;
  let best = heaviest(slots, rows, at + 1, used);
  rows.forEach((row, index) => { if (!(used & (1 << index)) && row.weight > 0 && row.types & (1 << slots[at])) best = Math.max(best, row.weight + heaviest(slots, rows, at + 1, used | (1 << index))); });
  return best;
}
function everySequence(days: JointDay[], pool: JointPlayer[], drops: JointDrop[], budget: number): number {
  const memo = new Map<string, number>();
  const spots = drops.length;
  const go = (day: number, holders: number[], used: number, left: number): number => {
    if (day === days.length) return 0;
    const key = `${day}|${holders}|${used}|${left}`;
    if (memo.has(key)) return memo.get(key)!;
    let best = -Infinity;
    const options = holders.map((holder, spot) => [-2, ...(holder < 0 ? day >= drops[spot].from : pool[holder].droppable) ? pool.flatMap((player, index) => !(used & (1 << index)) && player.canEnter[day] ? [index] : []) : []]);
    const tryMoves = (spot: number, next: number[], taken: number, spent: number, entered: boolean[]) => {
      if (spot === spots) {
        const gone = next.flatMap((holder, index) => holder >= 0 && drops[index].id !== null ? [drops[index].id] : []);
        const rows = [...days[day].roster.filter(row => !gone.includes(row.id)), ...next.flatMap((holder, index) => holder < 0 ? [] : [{ types: pool[holder].types, weight: (entered[index] ? pool[holder].added : pool[holder].held)[day] }])];
        best = Math.max(best, heaviest(days[day].slots, rows) + go(day + 1, next, taken, left - spent));
        return;
      }
      for (const option of options[spot]) {
        if (option === -2) tryMoves(spot + 1, [...next, holders[spot]], taken, spent, [...entered, false]);
        else if (!(taken & (1 << option)) && spent < left) tryMoves(spot + 1, [...next, option], taken | (1 << option), spent + 1, [...entered, true]);
      }
    };
    tryMoves(0, [], used, 0, []);
    memo.set(key, best);
    return best;
  };
  return go(0, drops.map(() => -1), 0, budget) - days.reduce((sum, day) => sum + heaviest(day.slots, day.roster), 0);
}

describe("joint streaming search", () => {
  it.each([1, 2] as const)("matches every legal sequence with %i spot(s)", spots => {
    const next = random(20261222 + spots), pick = (n: number) => Math.floor(next() * n);
    let improved = 0, twoUsed = 0;
    for (let round = 0; round < 150; round++) {
      const length = 4, roster = Array.from({ length: 4 }, (_, index) => ({ id: `r${index}`, types: 1 + pick(3), weights: Array.from({ length }, () => pick(3) ? 1 + pick(9) : 0) }));
      const days: JointDay[] = Array.from({ length }, (_, day) => ({ slots: [0, 1, pick(2)].slice(0, 2 + pick(2)), roster: roster.map(row => ({ id: row.id, types: row.types, weight: row.weights[day] })) }));
      const pool: JointPlayer[] = Array.from({ length: 5 }, (_, index) => { const held = Array.from({ length }, () => pick(5) < 3 ? 1 + pick(12) : 0);
        return { id: `p${index}`, types: 1 + pick(3), held, added: held.map(value => pick(4) ? value : 0), canEnter: held.map(() => pick(5) > 0), droppable: pick(5) > 0 }; });
      const drops: JointDrop[] = [{ id: pick(4) ? "r0" : null, from: pick(4) ? 0 : 1 + pick(2) }, { id: "r1", from: 0 }].slice(0, spots), budget = spots + pick(3);
      const search = createJointSearch({ days, pool, budget }), plan = search.plan(drops), reference = everySequence(days, pool, drops, budget);
      expect(search.isComplete()).toBe(true);
      expect(plan?.value ?? 0, `round ${round}`).toBeCloseTo(Math.max(0, reference), 3);
      if (plan) {
        improved++;
        const legs = plan.spots.flat();
        expect(new Set(legs.map(leg => leg.playerId)).size).toBe(legs.length);
        expect(legs.length).toBeLessThanOrEqual(budget);
        if (plan.spots.length === 2 && plan.spots.every(spot => spot.length)) twoUsed++;
      }
    }
    expect(improved).toBeGreaterThan(100);
    if (spots === 2) expect(twoUsed).toBeGreaterThan(50);
  });
  it("says so when it is cut short, by time or by size", () => {
    const player = (id: string): JointPlayer => ({ id, types: 1, held: [5, 5], added: [5, 5], canEnter: [true, true], droppable: true });
    const input = { days: [{ slots: [0], roster: [] }, { slots: [0], roster: [] }], pool: [player("a"), player("b")], budget: 1 }, drop = [{ id: null, from: 0 }];
    const whole = createJointSearch(input);
    expect([whole.plan(drop)?.value, whole.isComplete()]).toEqual([expect.closeTo(10, 3), true]);
    for (const limit of [{ expired: () => true }, { maxWork: 1 }]) {
      const cut = createJointSearch({ ...input, ...limit });
      expect([cut.plan(drop), cut.isComplete()]).toEqual([null, false]);
    }
  });
});

it("is no plan when holding is best, however the last decimals round", () => {
  // Weights of ordinary decimal points in the millions: adding them up in two orders differs by about a billionth. That used
  // to read as a gain, and the plan it returned had no move in it, which stopped the whole search.
  const held = (x: number[]) => ({ held: x, added: x, droppable: true, canEnter: x.map(() => true) });
  const pool: JointPlayer[] = [{ id: "x", types: 1, ...held([1000001.52, 1000001.97, 1000003.3, 1000006.46, 0, 1000004.21, 1000002.6]) }, { id: "y", types: 2, ...held([250001.91, 50005.15, 0, 0, 450004.38, 650005.58, 0]) }];
  const a = [1000000.76, 1000006.83, 1000005.03, 0, 1000004.1, 1000003.68, 1000007.18], g = [900004.3, 0, 0, 300004.02, 0, 0, 0];
  const days: JointDay[] = a.map((weight, day) => ({ slots: [0, 1], roster: [{ id: "a", types: 1, weight }, { id: "g", types: 2, weight: g[day] }] }));
  expect(createJointSearch({ pool, days, budget: 2, expired: () => false }).plan([{ id: "a", from: 0 }])).toBeNull();
});
