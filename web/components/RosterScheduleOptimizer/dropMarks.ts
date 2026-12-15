// The roster's Drop boxes (TJ 2026-12-06) replace Protect. The planner still reads only intent.protectedPlayerIds, so
// ticking a set D is stored as "protect everyone else on the roster": nothing ticked protects no one (the planner picks
// any droppable player), and ticking some limits its drops to them. DROP_MARKS heads a list written from ticks. It
// matches no player, so it protects no one; it only keeps "every droppable player ticked" from reading as none ticked.
// A list without it (saved before the Drop boxes) reads the same way: every unprotected droppable player shows ticked.
import { DROP_MARKS } from "lib/rosterScheduleOptimizer/retention";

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

/** Carries the ticks across a roster change: a newcomer stays protected (unticked) while any box is ticked, and a
 * ticked player who leaves takes his tick with him, so the last one leaving hands the choice back to the planner. */
export function carryDropMarks(before: readonly string[], after: readonly string[], protectedIds: readonly string[], droppable: Droppable): readonly string[] {
  if (!protectedIds.length || !before.length || !after.length) return protectedIds;
  const same = before.length === after.length && before.every(id => after.includes(id));
  return same ? protectedIds : protectForDrops(after, dropMarked(before, protectedIds, droppable), droppable);
}
