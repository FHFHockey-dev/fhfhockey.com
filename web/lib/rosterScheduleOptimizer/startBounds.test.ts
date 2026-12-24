import { expect, it } from "vitest";
import { goalieStartBounds, type GoalieChoice } from "./startBounds";

/** Checked against a brute force that shares no code with it: every legal lineup of both sides, at every chance on a fine grid. */
let seed = 434; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }, pick = (n: number) => Math.floor(rnd() * n);
type Goalie = { id: string; team: string; chance: number | null };
const STEPS = 10, sets = <T,>(rows: T[], size: number): T[][] => rows.reduce<T[][]>((all, row) => [...all, ...all.filter(set => set.length < size).map(set => [...set, row])], [[]]);
function brute(plan: Goalie[], hold: Goalie[], slots: number, left: (team: string) => number) {
  const unknown = [...new Map([...plan, ...hold].filter(row => row.chance === null).map(row => [row.id, row])).values()]; let low = Infinity, high = -Infinity;
  const best = (rows: Goalie[], at: Map<string, number>) => Math.max(...sets(rows, slots).map(set => set.reduce((sum, row) => sum + (row.chance ?? at.get(row.id)!), 0)));
  const walk = (index: number, at: Map<string, number>) => {
    if (index === unknown.length) { const gain = best(plan, at) - best(hold, at); low = Math.min(low, gain); high = Math.max(high, gain); return; }
    const row = unknown[index], used = unknown.slice(0, index).filter(other => other.team === row.team).reduce((sum, other) => sum + at.get(other.id)!, 0);
    for (let step = 0; step <= STEPS; step++) { const value = left(row.team) * step / STEPS; if (value + used <= left(row.team) + 1e-9) walk(index + 1, new Map([...at, [row.id, value]])); }
  };
  walk(0, new Map()); return [low, high];
}
it("matches a brute force over small rosters, slots, teammates and chances", () => {
  let unknowns = 0, shared = 0;
  for (let round = 0; round < 1500; round++) {
    const known = new Map<string, number>(), all: Goalie[] = Array.from({ length: 5 }, (_, index) => { const team = `T${pick(4)}`, chance = rnd() < .45 ? null : Math.min(pick(7) / 10, 1 - (known.get(team) ?? 0)); if (chance !== null) known.set(team, (known.get(team) ?? 0) + chance); return { id: `g${index}`, team, chance }; });
    const left = (team: string) => Math.max(0, 1 - (known.get(team) ?? 0)), slots = 1 + pick(2), hold = all.slice(0, 1 + pick(3)), plan = [...hold.filter(() => rnd() < .6), ...all.slice(3)];
    const choice = (rows: Goalie[]): GoalieChoice[] => [{ scope: "day", slots, goalies: rows.map(row => ({ id: row.id, forced: false, games: [{ key: row.id, teamGame: row.team, chance: row.chance, most: left(row.team), active: false }] })) }];
    const bounds = goalieStartBounds(choice(plan), choice(hold), false); if (![...plan, ...hold].some(row => row.chance === null)) { expect(bounds).toBeNull(); continue; }
    unknowns++; if (plan.some((row, index) => row.chance === null && plan.slice(0, index).some(other => other.chance === null && other.team === row.team))) shared++;
    const [low, high] = brute(plan, hold, slots, left);
    // The grid can only miss the true worst case by one step, never go past it.
    const text = JSON.stringify({ plan, hold, slots }); expect(bounds![0], text).toBeLessThanOrEqual(low + 1e-6); expect(bounds![1], text).toBeGreaterThanOrEqual(high - 1e-6); expect(low - bounds![0], text).toBeLessThanOrEqual(.1); expect(bounds![1] - high, text).toBeLessThanOrEqual(.1);
  }
  expect(unknowns).toBeGreaterThan(800); expect(shared).toBeGreaterThan(50);
});
it("keeps a locked goalie in and counts a whole weekly window together", () => {
  const goalie = (id: string, chances: Array<number | null>, forced = false) => ({ id, forced, games: chances.map((chance, index) => ({ key: `${id}${index}`, teamGame: `${id}${index}`, chance, most: 1, active: forced })) });
  const hold: GoalieChoice[] = [{ scope: "w", slots: 1, goalies: [goalie("a", [.5, null]), goalie("b", [.6, .6])] }], plan: GoalieChoice[] = [{ scope: "w", slots: 1, goalies: [goalie("b", [.6, .6])] }];
  expect(goalieStartBounds(plan, hold, false)!.map(value => +value.toFixed(6))).toEqual([-.3, 0]);
  expect(goalieStartBounds(plan, [{ ...hold[0], goalies: [goalie("a", [.5, null], true), goalie("b", [.6, .6])] }], false)!.map(value => +value.toFixed(6))).toEqual([-.3, .7]);
});

/** Astra D10: in a weekly lineup two unknown teammates share every game, and each shared game used to multiply the work by 120. */
const tandem = (games: number, extra: GoalieChoice["goalies"] = [], slots = 2): GoalieChoice[] => [{ scope: "w", slots, goalies: [...["a", "b"].map(id => ({ id, forced: false, games: Array.from({ length: games }, (_, index) => ({ key: `${id}${index}`, teamGame: `T${index}`, chance: null, most: 1, active: true })) })), ...extra] }];
const known = (id: string, chance: number, games = 1) => ({ id, forced: false, games: Array.from({ length: games }, (_, index) => ({ key: `${id}${index}`, teamGame: `${id}${index}`, chance, most: 1, active: true })) });
it("answers 0 at once when both sides hold the same goalies", () => {
  for (const evaluated of [true, false]) expect(goalieStartBounds(tandem(7), tandem(7), evaluated)).toEqual([0, 0]);
});
it("treats shared games as one split, so a week of them is as exact as one game", () => {
  // One slot. c brings 0.6 a game: he gains nothing when a or b starts them all, and everything when neither does.
  for (const games of [1, 2, 3, 4, 7]) {
    const [low, high] = goalieStartBounds([{ ...tandem(games, [known("c", .6, games)], 1)[0] }], tandem(games, [], 1), false)!;
    expect(low).toBeCloseTo(0, 6); expect(high).toBeCloseTo(.6 * games, 6);
  }
});
it("counts a goalie once when his chance is known on one side only", () => {
  // Two teammates whose chances add up to more than one read as unknown together; drop one and the other's is known again.
  const side = (rows: Array<[string, number | null]>): GoalieChoice[] => [{ scope: "day", slots: 1, goalies: rows.map(([id, chance]) => ({ id, forced: false, games: [{ key: `${id}:1`, teamGame: "T:1", chance, most: 1, active: id === "a" }] })) }];
  const hold = side([["a", null], ["b", null]]), plan = side([["a", .6]]), rounded = (bounds: [number, number] | null) => bounds!.map(value => +value.toFixed(6));
  for (const evaluated of [false, true]) { expect(rounded(goalieStartBounds(plan, hold, evaluated))).toEqual([-.4, .6]); expect(rounded(goalieStartBounds(hold, plan, evaluated))).toEqual([-.6, .4]); }
});
it("stops at its work limit with a safe answer: never a gain that isn't proven", () => {
  // Three teams with three unknown goalies each: far too many splits to try.
  const teams = (extra: GoalieChoice["goalies"] = []): GoalieChoice[] => [{ scope: "w", slots: 6, goalies: [...["A", "B", "C"].flatMap(team => [0, 1, 2].map(index => ({ id: `${team}${index}`, forced: false, games: [{ key: `${team}${index}`, teamGame: team, chance: null, most: 1, active: true }] }))), ...extra] }];
  const began = Date.now(), [low, high] = goalieStartBounds(teams([known("c", .5)]), teams(), false)!;
  expect(low).toBeLessThanOrEqual(0); expect(high).toBeGreaterThan(0); expect(Date.now() - began).toBeLessThan(5_000);
});
