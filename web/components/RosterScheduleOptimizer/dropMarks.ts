// The roster's Drop boxes (TJ 2026-12-06) replace Protect. The planner still reads only intent.protectedPlayerIds, so
// ticking a set D is stored as "protect everyone else on the roster": nothing ticked protects no one (the planner picks
// any droppable player), and ticking some limits its drops to them. DROP_MARKS heads a list written from ticks. It
// matches no player, so it protects no one; it only keeps "every droppable player ticked" from reading as none ticked.
// A list without it (saved before the Drop boxes) reads the same way: every unprotected droppable player shows ticked.
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import type { PlanIntent, PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import { DROP_MARKS, userMarkedDrop } from "lib/rosterScheduleOptimizer/retention";

export { DROP_MARKS };

type Droppable = (id: string) => boolean;

/** The ticked Drop boxes: droppable roster players the list leaves unprotected, or none when the list is empty. */
export function dropMarked(rosterIds: readonly string[], protectedIds: readonly string[], droppable: Droppable): Set<string> {
  if (!protectedIds.length) return new Set();
  const kept = new Set(protectedIds);
  return new Set(rosterIds.filter(id => droppable(id) && !kept.has(id)));
}

/** The protect list for a set of ticked boxes: empty when none of them is a droppable roster player. */
export function protectForDrops(rosterIds: readonly string[], marked: ReadonlySet<string>, droppable: Droppable): string[] {
  if (!rosterIds.some(id => marked.has(id) && droppable(id))) return [];
  return [DROP_MARKS, ...rosterIds.filter(id => !marked.has(id))];
}

/** Ticks or unticks one player's Drop box. */
export function toggleDrop(rosterIds: readonly string[], protectedIds: readonly string[], id: string, droppable: Droppable): string[] {
  const marked = dropMarked(rosterIds, protectedIds, droppable);
  if (marked.has(id)) marked.delete(id); else marked.add(id);
  return protectForDrops(rosterIds, marked, droppable);
}

/** Using a plan is the manager's later choice, so its drops replace the earlier ticks: a ticked player this plan does not
 * drop is unticked, and a plan that drops nobody clears them all. A protect list not written from ticks is never touched. */
export function choosePlan(intent: PlanIntent, steps: readonly PlanStep[], rosterIds: readonly string[], droppable: Droppable): PlanIntent {
  const chosen = steps.map(step => ({ ...step, dependsOn: [...step.dependsOn] })), ids = intent.protectedPlayerIds;
  if (!ids.includes(DROP_MARKS)) return { ...intent, steps: chosen };
  const drops = new Set(steps.map(step => step.type === "drop" ? step.playerId : step.dropPlayerId)), ticked = dropMarked(rosterIds, ids, droppable);
  return { ...intent, steps: chosen, protectedPlayerIds: protectForDrops(rosterIds, new Set([...ticked].filter(id => drops.has(id))), droppable) };
}

/** Carries the ticks across a roster change: a newcomer stays protected (unticked) while any box is ticked, and a
 * ticked player who leaves takes his tick with him, so the last one leaving hands the choice back to the planner. */
export function carryDropMarks(before: readonly string[], after: readonly string[], protectedIds: readonly string[], droppable: Droppable): readonly string[] {
  if (!protectedIds.length || !before.length || !after.length) return protectedIds;
  const same = before.length === after.length && before.every(id => after.includes(id));
  return same ? protectedIds : protectForDrops(after, dropMarked(before, protectedIds, droppable), droppable);
}

/** The roster players the chosen plan drops on its first day with a drop, read from its saved steps, so a reload, Undo,
 * another plan or another account needs nothing more. Empty: the chosen plan drops nobody. Null: no chosen plan to name a
 * drop from, because none is chosen in this range, its drops have left the roster, or the manager has since ticked
 * someone else, which rules that plan out. */
export function chosenDrops(intent: PlanIntent, rosterIds: readonly string[], dates: readonly string[]): string[] | null {
  const steps = intent.steps.filter(step => dates.includes(planningDay(step.effectiveAt))), ticked = intent.protectedPlayerIds.includes(DROP_MARKS);
  if (!steps.some(step => step.type !== "reserve")) return null;
  // A later step may drop a player this plan itself adds: that is not a roster drop.
  const added = new Set(steps.flatMap(step => step.type === "add" ? [step.playerId] : []));
  const all = steps.flatMap(step => { const id = step.type === "drop" ? step.playerId : step.dropPlayerId; return id ? [{ id, day: planningDay(step.effectiveAt) }] : []; });
  const drops = all.filter(drop => rosterIds.includes(drop.id));
  if (!drops.length) return ticked || all.some(drop => !added.has(drop.id)) ? null : [];
  const day = drops.map(drop => drop.day).sort()[0];
  const first = [...new Set(drops.filter(drop => drop.day === day).map(drop => drop.id))];
  return (!ticked || first.every(id => userMarkedDrop({ id }, intent))) ? first : null;
}
