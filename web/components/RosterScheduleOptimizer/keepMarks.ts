// The roster's Keep boxes (TJ 2026-12-28): a kept player is never suggested as a drop. A tick is stored as an entry
// rso:keep:<player> among the players left out of suggestions, not in the protected list. Pages from before Keep compare
// that list with player ids only, so the entry matches nobody and they plan, rank and show the Drop boxes as without it.
// In the protected list such a page would, at its next save, store Drop boxes nobody had ticked, a star's among them.
// So the planner has to be given withKeep(intent); the stored intent alone doesn't protect a kept player.
import type { PlanIntent } from "lib/rosterScheduleOptimizer/planningTypes";
import { dropMarked, protectForDrops, toggleDrop } from "./dropMarks";

const KEEP = "rso:keep:";
type Droppable = (id: string) => boolean;
const isKeep = (entry: string) => entry.startsWith(KEEP);
/** One order whichever box was ticked first, so that two copies of a plan don't look different. */
const store = (intent: PlanIntent, kept: Iterable<string>): PlanIntent => ({ ...intent, excludedPlayerIds: [...intent.excludedPlayerIds.filter(entry => !isKeep(entry)), ...[...kept].sort().map(id => KEEP + id)] });

/** The ticked Keep boxes. A plan saved before Keep has none: neither list's older entries count. Whose Drop box shows as
 * ticked isn't kept: only a page that doesn't know Keep can have stored both, and then the Drop tick came later. */
export function keptPlayers(intent: Pick<PlanIntent, "excludedPlayerIds" | "protectedPlayerIds">, rosterIds: readonly string[]): Set<string> {
  const kept = new Set(intent.excludedPlayerIds.filter(isKeep).map(entry => entry.slice(KEEP.length))), list = intent.protectedPlayerIds;
  return new Set(rosterIds.filter(id => kept.has(id) && (!list.length || list.includes(id))));
}

/** Ticks or unticks one player's Keep box. A tick takes his Drop tick away; the other boxes stay as they are. */
export function tickKeep(intent: PlanIntent, rosterIds: readonly string[], id: string, droppable: Droppable): PlanIntent {
  const kept = keptPlayers(intent, rosterIds);
  if (kept.delete(id)) return store(intent, kept);
  const marked = dropMarked(rosterIds, intent.protectedPlayerIds, droppable);
  return store(marked.delete(id) ? { ...intent, protectedPlayerIds: protectForDrops(rosterIds, marked, droppable) } : intent, kept.add(id));
}

/** Ticks or unticks one player's Drop box, stored as ever. A tick takes his Keep tick away. */
export const tickDrop = (intent: PlanIntent, rosterIds: readonly string[], id: string, droppable: Droppable): PlanIntent =>
  carryKeep({ ...intent, protectedPlayerIds: toggleDrop(rosterIds, intent.protectedPlayerIds, id, droppable) }, rosterIds);

/** Takes the Keep ticks away that no longer hold: of players who left the roster, or whose Drop box is ticked. An empty
 * roster is one that hasn't been read. */
export function carryKeep(intent: PlanIntent, after: readonly string[]): PlanIntent {
  const kept = keptPlayers(intent, after);
  return !after.length || intent.excludedPlayerIds.filter(isKeep).length === kept.size ? intent : store(intent, kept);
}

/** What the planner is given: the kept players protected, and the entries that say so left out, so that a tick changes nothing
 * but who may be dropped. While Drop boxes are ticked they are so already, like everyone
 * not ticked. For planning only, never to be saved or read for the Drop boxes: there a protected player means that the
 * boxes of all others are ticked. */
export function withKeep(intent: PlanIntent, rosterIds: readonly string[]): PlanIntent {
  if (!intent.excludedPlayerIds.some(isKeep)) return intent;
  const { protectedPlayerIds, excludedPlayerIds } = intent, kept = keptPlayers(intent, rosterIds);
  return { ...intent, protectedPlayerIds: protectedPlayerIds.length ? protectedPlayerIds : [...kept], excludedPlayerIds: excludedPlayerIds.filter(entry => !isKeep(entry)) };
}
