// V-08 (TJ, Dec 28, 2026): gains that hold only if the goalie minimum is reached, and the prompt for the starts so far.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { HealthyReserve } from "lib/rosterScheduleOptimizer/healthyReserves";
import type { PlanningPlayer } from "lib/rosterScheduleOptimizer/planningTypes";
import type { DayMoves, TodayMove, TodayRankings } from "lib/rosterScheduleOptimizer/todayMoves";
import { todayWindow } from "lib/rosterScheduleOptimizer/todayWindow";
import HealthyReserveAlert from "./HealthyReserveAlert";
import { offerText } from "./PlanSearchStatus";
import TodayMoves from "./TodayMoves";

afterEach(cleanup);
const LABEL = "if you reach your goalie minimum", now = new Date("2026-12-22T20:00:00Z");
const players = new Map(["Skater", "Goalie"].map(id => [id, { id, name: id, teamAbbreviation: "BUF", eligiblePositions: [id[0]] } as unknown as PlanningPlayer]));
const move = (playerId: string, points: number, conditional = false): TodayMove => { const gain = { games: 1, points, ...(conditional ? { conditional: true as const } : {}) };
  return { playerId, steps: [{ id: playerId, type: "add", playerId, at: "", effectiveAt: "", conditional: false, dependsOn: [] }], dropPlayerId: null, reserve: null, effectiveAt: "", claim: false, budgetVerified: true, day: gain, matchup: gain }; };
const show = (today: Partial<DayMoves>, plan?: boolean) => { cleanup(); const rankings: TodayRankings = { today: { day: "2026-12-22", goal: "points", matchup: [], tonight: [], ...today }, next: null };
  const window = todayWindow([{ id: "g", date: "2026-12-22", startsAt: "2026-12-23T00:00:00Z", status: "scheduled" }], { lineupMode: "daily", acquisitionTiming: "same_day", acquisitionCost: 1, periods: [] }, now);
  render(<TodayMoves window={window} rankings={rankings} loading={false} now={now} endDate="2026-12-27" categories={false} players={players} askStarts={<p>ASK</p>} canUse onUse={vi.fn()} select={vi.fn()} weekPlan={plan ? { steps: move("Other", 1).steps, gain: { games: 2, points: 9, conditional: true } } : undefined} />); };

it("Today lists them after the confirmed moves, labelled, with one prompt, and each can still be used", () => {
  const goalie = move("Goalie", 20, true); show({ matchup: [move("Skater", 4)], tonight: [move("Skater", 4)], conditional: { matchup: [goalie], tonight: [goalie] } });
  expect(screen.getAllByRole("heading").map(row => row.textContent)).toEqual(["Best for the rest of the matchup", "Best tonight", "Only if you reach your goalie minimum", "Best for the rest of the matchup", "Best tonight"]);
  const apart = within(screen.getByRole("region", { name: "If you reach your goalie minimum" })); const gains = apart.getAllByRole("definition"); expect(gains.map(row => row.textContent)).toEqual(Array(4).fill(`+1 start, +20 pts ${LABEL}`));
  // Heard with every gain, seen once in a move, under its last one.
  expect(gains.map(row => row.querySelector("small")!.className !== "")).toEqual([true, false, true, false]); expect(apart.queryByText("Skater")).toBeNull();
  expect(screen.getAllByText("ASK")).toHaveLength(1); expect(apart.getAllByRole("button", { name: /^Choose this move/ })).toHaveLength(2);
  // The confirmed list carries neither the label nor him.
  const sure = screen.getByRole("region", { name: "Best for the rest of the matchup" }).textContent!; expect(sure).not.toContain(LABEL); expect(sure).not.toContain("Goalie");
});
it("stands under the one gain it belongs to when the other is certain", () => {
  const swap = { ...move("Skater", 3), matchup: { games: 1, points: 1, conditional: true as const } };
  for (const list of [{ tonight: [swap] }, { conditional: { matchup: [swap], tonight: [] } }]) { show(list); const rows = screen.getAllByRole("definition"); expect(rows.filter(row => row.querySelector("small")).map(row => [row.textContent, row.querySelector("small")!.className])).toEqual([[`+1 start, +1 pts ${LABEL}`, ""]]); expect(rows.some(row => row.textContent === "+1 start, +3 pts")).toBe(true); }
});
it("an empty confirmed list doesn't deny them, and without any nothing is added", () => {
  show({ conditional: { matchup: [move("Goalie", 20, true)], tonight: [] } }); expect(screen.getByText("No move we checked is a sure gain over holding your roster for the rest of the matchup.")).toBeTruthy(); expect(screen.getByText("No move we checked beats holding your roster tonight.")).toBeTruthy();
  expect(screen.getAllByRole("heading").map(row => row.textContent)).toEqual(["Best for the rest of the matchup", "Best tonight", "Only if you reach your goalie minimum", "Best for the rest of the matchup"]);
  show({ matchup: [move("Skater", 4)], tonight: [] }); expect(document.body.textContent).not.toMatch(/goalie minimum|ASK/);
});
it("the week plan's gain, a better plan and a player coming off injured reserve carry the label too", () => {
  show({ tonight: [move("Skater", 4)] }, true); expect(document.body.textContent).toContain(`Not in the suggested week plan, which adds +2 starts, +9 pts ${LABEL}.`);
  expect(offerText({ games: 1, points: 9, adds: 0, conditional: true }, "points")).toBe(`+9 projected points ${LABEL}, +1 active game`); expect(offerText({ games: 1, points: 9, adds: 0 }, "points")).toBe("+9 projected points, +1 active game");
  cleanup(); render(<HealthyReserveAlert reserves={[{ playerId: "Goalie", position: "IR", slotEligible: true, activation: { swapPlayerId: null, projectedPoints: 5, activeGames: 1, conditional: true } }] as HealthyReserve[]} nameOf={id => id} />); expect(document.body.textContent).toContain(`+5 projected pts ${LABEL}`);
});
