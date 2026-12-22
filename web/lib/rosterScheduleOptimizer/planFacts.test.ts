import { expect, it } from "vitest";
import { keepOptions, planFacts } from "./planFacts";
import type { PlanEvaluation, PlanningSnapshot, PlanStep } from "./planningTypes";

// Synthetic. Mon-Wed; "core" always starts, "mate" plays Monday, "a" Monday and Tuesday, "b" Wednesday; two slots.
const days = ["2026-10-26", "2026-10-27", "2026-10-28"];
const game = (team: string, day: number) => ({ id: `${team}-${day}`, date: days[day], startsAt: `${days[day]}T23:00:00Z`, teamAbbreviation: team, opponent: "X", home: true, status: "scheduled" });
const player = (id: string, ownership: number | null) => ({ id, name: id, teamAbbreviation: id.toUpperCase(), ownership });
const snapshot = { context: { asOf: "2026-10-26T14:00:00Z", timeZone: "America/New_York", startDate: days[0], endDate: days[2] },
  roster: [{ playerId: "core", position: "active" }, { playerId: "mate", position: "active" }, { playerId: "hurt", position: "IR" }],
  players: [player("core", 90), player("mate", 5), player("a", 62), player("b", null)], games: [game("CORE", 0), game("CORE", 1), game("CORE", 2), game("MATE", 0), game("A", 0), game("A", 1), game("A", 2), game("B", 2)] } as unknown as PlanningSnapshot;
const lineup = (...rows: Array<[string, number]>) => ({ assignments: rows.map(([id, day]) => ({ date: days[day], playerId: id, gameId: `${id.toUpperCase()}-${day}`, slotId: "C#1" })), activeGames: rows.length, projectedValue: rows.length ? rows.reduce((sum, [id]) => sum + (points(id) ?? 0), 0) : null }) as unknown as PlanEvaluation;
const add = (id: string, playerId: string, day: number, dropPlayerId?: string, dependsOn: string[] = []): PlanStep => ({ id, type: "add", playerId, ...(dropPlayerId ? { dropPlayerId } : {}), at: `${days[day]}T16:00:00Z`, effectiveAt: `${days[day]}T16:00:00Z`, conditional: true, dependsOn });
const points = (id: string) => ({ core: 4, mate: 1, a: 2, b: 3 } as Record<string, number>)[id] ?? null;
const baseline = lineup(["core", 0], ["mate", 0], ["core", 1], ["core", 2]);

const noGoalies = { netGoalieStarts: 0, totalGoalieStarts: 0 };
it("reads each day's net against holding, and who sits, from the evaluated lineup", () => {
  // Monday the slots go to core and mate, so a sits; Tuesday he starts; Wednesday b replaces him.
  const facts = planFacts(snapshot, baseline, lineup(["core", 0], ["mate", 0], ["core", 1], ["a", 1], ["core", 2], ["b", 2]), [add("1", "a", 0), add("2", "b", 2, "a", ["1"])], points);
  expect(facts.days).toMatchObject([{ date: days[0], netGames: 0, netPoints: 0, benched: ["a"], ...noGoalies }, { date: days[1], netGames: 1, netPoints: 2, benched: [], ...noGoalies }, { date: days[2], netGames: 1, netPoints: 3, benched: [], ...noGoalies }]);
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
it("carries each day's net into a running total, with who starts, who is displaced and who is on the roster", () => {
  // Monday a takes mate's start; Tuesday a adds one; Wednesday b replaces a.
  const steps = [add("1", "a", 0, "mate"), add("2", "b", 2, "a", ["1"])];
  const plan = lineup(["core", 0], ["a", 0], ["core", 1], ["a", 1], ["core", 2], ["b", 2]), facts = planFacts(snapshot, baseline, plan, steps, points);
  expect(facts.days.map(day => [day.netGames, day.netPoints, day.totalGames, day.totalPoints])).toEqual([[0, 1, 0, 1], [1, 2, 1, 3], [1, 3, 2, 6]]);
  expect(facts.days.map(day => day.roster)).toEqual([["a", "core"], ["a", "core"], ["b", "core"]]);
  expect(facts.days[0]).toMatchObject({ gained: [{ playerId: "a", points: 2 }], displaced: [{ playerId: "mate", points: 1 }] });
  expect(facts).toMatchObject({ plan: { games: 6, points: 19, unpriced: [] }, hold: { games: 4, points: 13 }, assignments: plan.assignments });
  // The running total ends on the plan's own difference from holding.
  expect([facts.days[2].totalGames, facts.days[2].totalPoints]).toEqual([facts.plan.games - facts.hold.games, facts.plan.points! - facts.hold.points!]);
});
it("stops the running points at the first unknown day and keeps counting games", () => {
  const facts = planFacts(snapshot, baseline, lineup(["core", 0], ["mate", 0], ["core", 1], ["a", 1], ["core", 2], ["b", 2]), [add("1", "a", 1), add("2", "b", 2, "a", ["1"])], id => id === "a" ? null : points(id));
  expect(facts.days.map(day => [day.totalGames, day.totalPoints])).toEqual([[0, 0], [1, null], [2, null]]);
  expect(facts.days[2].netPoints).toBe(3);
});
it("gives the priced part of a total and names who has no projection", () => {
  const partial = { ...baseline, projectedValue: null, knownComparison: { knownValue: 12, unknownActive: ["mate:MATE-0"], unknownPlayerIds: ["mate"] } } as PlanEvaluation;
  expect(planFacts(snapshot, partial, partial, [], points)).toMatchObject({ hold: { games: 4, points: 12, unpriced: ["mate"] }, plan: { games: 4, points: 12, unpriced: ["mate"] } });
});
it("counts the projected part when a rostered player without a projection starts differently, and names that player every day it holds", () => {
  // "mate" has no projection under either plan; Monday the add takes that start.
  const priced = (id: string) => id === "mate" ? null : points(id);
  const known = (evaluation: PlanEvaluation, unknownActive: string[]) => ({ ...evaluation, projectedValue: null, knownComparison: { knownValue: evaluation.assignments.reduce((sum, row) => sum + (priced(row.playerId) ?? 0), 0), unknownActive, unknownPlayerIds: ["mate"] } }) as PlanEvaluation;
  const hold = known(baseline, ["mate:MATE-0"]), plan = known(lineup(["core", 0], ["a", 0], ["core", 1], ["a", 1], ["core", 2]), []);
  const facts = planFacts(snapshot, hold, plan, [add("1", "a", 0)], priced);
  expect(facts.partial).toEqual(["mate"]);
  expect(facts.days.map(day => [day.netPoints, day.partial, day.totalPoints, day.totalPartial])).toEqual([[2, ["mate"], 2, ["mate"]], [2, [], 4, ["mate"]], [0, [], 4, ["mate"]]]);
  // Dropping that player leaves the plans with different unknowns: the net is unknown, never the known part.
  const gone = { ...plan, knownComparison: { ...plan.knownComparison!, unknownPlayerIds: [] } } as PlanEvaluation, unknown = planFacts(snapshot, hold, gone, [add("1", "a", 0, "mate")], priced);
  expect(unknown).toMatchObject({ partial: [] }); expect(unknown.days[0]).toMatchObject({ netPoints: null, partial: [], totalPoints: null });
});
it("lists a day's roster the same way whatever order the roster arrives in", () => {
  const rows = (roster: PlanningSnapshot["roster"]) => planFacts({ ...snapshot, roster }, baseline, baseline, [add("1", "b", 1)], points).days.map(day => day.roster);
  expect(rows([...snapshot.roster].reverse())).toEqual(rows(snapshot.roster));
});
it("keeps whole skater games and projected goalie starts apart, and names a goalie whose chance isn't known (TJ #342)", () => {
  const row = (id: string, day: number, slotId = "C#1") => ({ date: days[day], playerId: id, gameId: `${id.toUpperCase()}-${day}`, slotId });
  const priced = (rows: ReturnType<typeof row>[], goalieGames: Record<string, number>) => { const goalies = rows.filter(item => item.slotId === "G#1"), key = (item: (typeof rows)[number]) => `${item.playerId}:${item.gameId}`;
    return { assignments: rows, activeGames: rows.length, projectedValue: 0, goalieGames, starts: { skaterGames: rows.length - goalies.length, goalieStarts: goalies.reduce((sum, item) => sum + (goalieGames[key(item)] ?? 0), 0), unknown: goalies.map(key).filter(id => !(id in goalieGames)) } } as unknown as PlanEvaluation; };
  const hold = priced([row("core", 0), row("mate", 0, "G#1")], { "mate:MATE-0": .1 });
  const plan = priced([row("core", 0), row("a", 0, "G#1"), row("a", 1, "G#1"), row("core", 1), row("b", 2, "G#1")], { "a:A-0": .95, "a:A-1": .2 });
  const facts = planFacts(snapshot, hold, plan, [add("1", "a", 0, "mate"), add("2", "b", 2, "a", ["1"])], points);
  const net = (day: (typeof facts.days)[number], name: "starts" | "totalStarts") => [day[name]!.skaterGames, +day[name]!.goalieStarts.toFixed(2), day[name]!.unknownPlayerIds];
  expect(facts.days.map(day => net(day, "starts"))).toEqual([[0, .85, []], [1, .2, []], [0, 0, ["b"]]]);
  expect(facts.days.map(day => net(day, "totalStarts"))).toEqual([[0, .85, []], [1, 1.05, []], [1, 1.05, ["b"]]]);
  expect(facts.days.map(day => [day.netGames, day.totalGames])).toEqual([[0, 0], [1, 1], [0, 1]]);
  expect(facts.days.map(day => [day.netGoalieStarts, day.totalGoalieStarts].map(value => value === null ? null : +value.toFixed(2)))).toEqual([[.85, .85], [.2, 1.05], [null, null]]);
  expect(facts.plan).toMatchObject({ games: 2, unknownStarts: ["b"] }); expect(facts.hold).toMatchObject({ games: 1, goalieStarts: .1, unknownStarts: [] });
});
