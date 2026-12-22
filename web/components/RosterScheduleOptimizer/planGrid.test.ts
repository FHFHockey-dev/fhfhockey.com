import { describe, expect, it } from "vitest";
import type { PlanningAssignment } from "lib/rosterScheduleOptimizer/planningTypes";
import type { ActiveSlotInstance } from "lib/rosterScheduleOptimizer/types";
import { partialNetText, planLanes, pointTiers, spotLabel, startsNet, startsTotal, type PlanMove } from "./planGrid";

const days = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08"], slot = (type: string, n: number) => ({ id: `${type}#${n}`, type } as ActiveSlotInstance);
const slots = [slot("C", 1), slot("C", 2), slot("LW", 1), slot("LW", 2)];
const start = (day: number, slotId: string, playerId: string, locked = false) => ({ date: days[day], slotId, playerId, gameId: `${playerId}${day}`, locked }) as PlanningAssignment;
const spots = (...rows: Array<[day: number, playerId: string, spot?: number]>) => { const map = new Map<string, Map<string, number>>(); for (const [day, id, spot = 0] of rows) map.set(days[day], new Map([...map.get(days[day]) ?? [], [id, spot]])); return map; };
const drawn = (rows: PlanningAssignment[], streamers: ReturnType<typeof spots>) => { const lanes = planLanes(slots, days, rows, streamers);
  return { rows: Object.fromEntries(slots.map(({ id }) => [id, days.map(day => lanes.at.get(`${day}|${id}`)?.playerId ?? (lanes.resting.has(`${day}|${id}`) ? `(${lanes.resting.get(`${day}|${id}`)})` : "-")).join(" ")])), lanes: [...lanes.lanes], count: lanes.at.size }; };

describe("one row per streaming spot (display only)", () => {
  it("keeps the spot in one row through its pickups, and everyone else in theirs", () => {
    const rows = [start(0, "C#2", "first"), start(0, "C#1", "rock"), start(1, "C#1", "popular"), start(2, "C#1", "rock"), start(2, "C#2", "popular"), start(3, "C#1", "third")];
    expect(drawn(rows, spots([0, "first"], [1, "popular"], [2, "popular"], [3, "third"]))).toMatchObject({ rows: { "C#1": "rock - rock -", "C#2": "first popular popular third" }, lanes: ["C#2"], count: rows.length });
  });
  it("changes rows only when the position changes, and draws a day without a start in the spot's own row", () => {
    const rows = [start(0, "C#1", "x"), start(2, "LW#1", "x"), start(2, "LW#2", "lind")];
    expect(drawn(rows, spots([0, "x"], [1, "x"], [2, "x"], [3, "x"])).rows).toEqual({ "C#1": "- - - -", "C#2": "x (x) - -", "LW#1": "- - lind -", "LW#2": "- - x (x)" });
  });
  it("leaves a locked start in its own slot", () => {
    const rows = [start(0, "C#1", "x", true), start(1, "C#1", "x"), start(1, "C#2", "rock")];
    expect(drawn(rows, spots([0, "x"], [1, "x"])).rows).toMatchObject({ "C#1": "x rock - -", "C#2": "- x - -" });
  });
  it("gives two spots their own rows, and lets a regular use a spot's row only when no other is free", () => {
    const rows = [start(0, "C#1", "a"), start(0, "C#2", "b"), start(1, "C#1", "rock"), start(1, "C#2", "dust"), start(2, "C#1", "b")];
    const result = drawn(rows, spots([0, "a", 0], [0, "b", 1], [1, "a", 0], [2, "b", 1]));
    expect(result.rows).toMatchObject({ "C#1": "a rock - -", "C#2": "b dust b -" }); expect(result.count).toBe(rows.length);
  });
});

describe("what the grid says", () => {
  const nameOf = (id: string) => ({ a: "Kai Storm", b: "Pax Glover" } as Record<string, string>)[id] ?? id;
  it("names who a partial net leaves out, why, and a stat nothing projects", () => {
    expect(partialNetText([], nameOf)).toBeNull();
    expect(partialNetText(["a"], nameOf, () => "Not in latest line chart")).toBe("Partial: leaves out starts with no projected points: Kai Storm (Not in latest line chart)");
    expect(partialNetText(["a", "b"], nameOf, () => null, "without goalie losses")).toBe("Partial: leaves out starts with no projected points: Kai Storm and Pax Glover; without goalie losses");
    expect(partialNetText(["a"], nameOf, () => "No projection")).toBe("Partial: leaves out starts with no projected points: Kai Storm");
    expect(partialNetText([], nameOf, undefined, "without goalie losses")).toBe("Partial: without goalie losses");
  });
  it("spells the strip out in full", () => {
    const move = { number: 1, limit: 3, claim: false } as PlanMove;
    expect([spotLabel(0, 2), spotLabel(0, 1), spotLabel(1, 2, move), spotLabel(0, 1, { ...move, claim: true, limit: null })]).toEqual(["Streaming spot 1: held", "Streaming spot: held", "Streaming spot 2: add 1 of 3", "Streaming spot: claim 1"]);
  });
  it("rates goalies apart from skaters, and leaves unknown values out", () => {
    const tier = pointTiers([1, 2, 3, null].map(value => ({ playerClass: "skater", value })).concat([20, 21, 22].map(value => ({ playerClass: "goalie", value }))));
    expect([tier("skater", 1), tier("skater", 2), tier("skater", 3), tier("goalie", 20), tier("other", 5)]).toEqual(["low", "mid", "high", "low", "mid"]);
  });
  it("labels projected goalie starts apart from active games", () => {
    const net = (skaterGames: number, goalieStarts: number) => ({ value: skaterGames + goalieStarts, skaterGames, goalieStarts, unknownPlayerIds: [] });
    expect([startsNet(3, undefined), startsNet(2.95, net(2, .95)), startsNet(.95, net(0, .95)), startsNet(-1.05, net(-2, .95)), startsNet(1, net(0, 1)), startsNet(0, net(0, 0))])
      .toEqual(["+3 AGP", "+2 AGP, +0.95 proj. G starts", "+0.95 proj. G starts", "−2 AGP, +0.95 proj. G starts", "+1 proj. G start", "0 AGP"]);
    expect(startsNet(2.95, net(2, .95), "long")).toBe("+2 active games, +0.95 projected goalie starts");
    expect([startsTotal(9, 0).shown, startsTotal(9, 3.4)]).toEqual(["9 AGP", { shown: "9 AGP + 3.4 G", full: "9 active games, 3.4 projected goalie starts" }]);
    expect(partialNetText(null, nameOf, undefined, "without goalie losses", ["b"])).toBe("Partial: start chance not known for Pax Glover");
  });
});
