import type { PlanningAssignment, PlanningGame } from "./planningTypes";

/** Starting slots still open to the lineup from now to the end of the range (blueprint A04). Active games count only games
 * that haven't started, so the slots beside them must too: days already played, and slots held by games under way, are
 * left out of both. Then a full lineup reads 100% on any day of the week. */
export function openStartingSlots(games: Pick<PlanningGame, "id" | "date" | "startsAt" | "status">[], assignments: PlanningAssignment[],
  slotCount: number, range: { startDate: string; endDate: string; asOf: string; today: string }): number {
  const asOf = Date.parse(range.asOf);
  const ahead = (game: Pick<PlanningGame, "date" | "startsAt" | "status">) => game.status === "scheduled" && game.date >= range.startDate && game.date <= range.endDate
    && (game.startsAt ? Date.parse(game.startsAt) >= asOf : game.date >= range.today);
  const dates = new Set(games.filter(ahead).map(game => game.date)), waiting = new Set(games.filter(ahead).map(game => game.id));
  const held = new Set(assignments.filter(row => dates.has(row.date) && !waiting.has(row.gameId)).map(row => `${row.date}:${row.slotId}`));
  return dates.size * slotCount - held.size;
}
