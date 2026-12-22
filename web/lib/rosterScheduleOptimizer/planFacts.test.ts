import { expect, it } from "vitest";
import { keepOptions, planFacts } from "./planFacts";
import type { PlanEvaluation, PlanningSnapshot, PlanStep } from "./planningTypes";

// Synthetic. Mon-Wed; "core" always starts, "mate" plays Monday, "a" Monday and Tuesday, "b" Wednesday; two slots.
const days = ["2026-10-26", "2026-10-27", "2026-10-28"];
const game = (team: string, day: number) => ({ id: `${team}-${day}`, date: days[day], startsAt: `${days[day]}T23:00:00Z`, teamAbbreviation: team, opponent: "X", home: true, status: "scheduled" });
const player = (id: string, ownership: number | null) => ({ id, name: id, teamAbbreviation: id.toUpperCase(), ownership });
const snapshot = { context: { asOf: "2026-10-26T14:00:00Z", timeZone: "America/New_York", startDate: days[0], endDate: days[2] },
  players: [player("core", 90), player("mate", 5), player("a", 62), player("b", null)], games: [game("CORE", 0), game("CORE", 1), game("CORE", 2), game("MATE", 0), game("A", 0), game("A", 1), game("A", 2), game("B", 2)] } as unknown as PlanningSnapshot;
const lineup = (...rows: Array<[string, number]>) => ({ assignments: rows.map(([id, day]) => ({ date: days[day], playerId: id, gameId: `${id.toUpperCase()}-${day}`, slotId: "C#1" })) }) as unknown as PlanEvaluation;
const add = (id: string, playerId: string, day: number, dropPlayerId?: string, dependsOn: string[] = []): PlanStep => ({ id, type: "add", playerId, ...(dropPlayerId ? { dropPlayerId } : {}), at: `${days[day]}T16:00:00Z`, effectiveAt: `${days[day]}T16:00:00Z`, conditional: true, dependsOn });
const points = (id: string) => ({ core: 4, mate: 1, a: 2, b: 3 } as Record<string, number>)[id] ?? null;
const baseline = lineup(["core", 0], ["mate", 0], ["core", 1], ["core", 2]);

it("reads each day's net against holding, and who sits, from the evaluated lineup", () => {
  // Monday the slots go to core and mate, so a sits; Tuesday he starts; Wednesday b replaces him.
  const facts = planFacts(snapshot, baseline, lineup(["core", 0], ["mate", 0], ["core", 1], ["a", 1], ["core", 2], ["b", 2]), [add("1", "a", 0), add("2", "b", 2, "a", ["1"])], points);
  expect(facts.days).toEqual([{ date: days[0], netGames: 0, netPoints: 0, benched: ["a"] }, { date: days[1], netGames: 1, netPoints: 2, benched: [] }, { date: days[2], netGames: 1, netPoints: 3, benched: [] }]);
  expect(facts.drops).toEqual({ 2: { playerId: "a", games: 1, points: 2, addedHere: true, ownership: 62, widelyRostered: true } });
});
it("keeps a differing game with no projection, and unknown ownership, unknown", () => {
  const facts = planFacts(snapshot, baseline, lineup(["core", 0], ["a", 0], ["core", 1], ["core", 2]), [add("1", "b", 0, "mate"), add("2", "a", 0, "b", ["1"])], id => id === "a" ? null : points(id));
  expect(facts.days[0]).toMatchObject({ netGames: 0, netPoints: null });
  expect(facts.days[1]).toMatchObject({ netGames: 0, netPoints: 0 });
  expect(facts.drops[2]).toMatchObject({ playerId: "b", ownership: null, widelyRostered: false });
  expect(facts.drops[1]).toMatchObject({ playerId: "mate", addedHere: false, ownership: 5, games: 1, points: 1 });
});
it("offers the plan that keeps a widely rostered player, only when it is legal", () => {
  const steps = [add("1", "a", 0), add("2", "b", 2, "a", ["1"]), add("3", "c", 2, "b", ["2"]), add("9", "z", 1)];
  const facts = planFacts(snapshot, baseline, baseline, steps, points);
  const seen: string[][] = [], check = (usable: boolean) => (tried: PlanStep[]) => { seen.push(tried.map(step => step.id)); return { usable, netGames: 2, netPoints: 5 }; };
  expect(keepOptions(steps, facts, check(true))).toEqual({ 2: { steps: [steps[0], steps[3]], netGames: 2, netPoints: 5 } });
  expect(seen).toEqual([["1", "9"]]);
  expect(keepOptions(steps, facts, check(false))).toEqual({});
});
