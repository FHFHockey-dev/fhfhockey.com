import type { PlanningContext, PlanningWorkspace } from "./planningTypes";
import { readWorkspace, savedMatchup, workspaceStorageKey, writeWorkspace } from "./workspace";

/** A longer matchup's plan is stored under all its dates, while an older version, an open tab or dates picked by hand store
 * it under part of them (TJ #439). The page opens its own copy and only offers the other: nothing is merged or replaced. */
const KEPT = "fhfh:rso:kept-plan:v1";
type Dates = Pick<PlanningContext, "startDate" | "endDate">;
type Store = Pick<Storage, "getItem" | "setItem" | "key" | "length">;
const stable = (value: unknown) => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item);

/** What the manager entered that both copies can hold: past dates, revision counters and drop-tick markers don't count. */
export function entered({ intent, roster, manualPlayers, realized, opponent, rules, lockedAssignments }: PlanningWorkspace, from: string) {
  const { revision: _revision, protectedPlayerIds, steps, ...choices } = intent, periods = rules.periods.filter(period => period.end > from);
  return stable([choices, steps.filter(step => step.effectiveAt >= from), protectedPlayerIds.filter(id => !id.startsWith("rso:")).sort(), roster, [...manualPlayers].sort((a, b) => a.id < b.id ? -1 : 1), realized, opponent, { ...rules, periods }, (lockedAssignments ?? []).filter(lock => lock.date >= from)]);
}
const sameLeague = (a: PlanningContext, b: PlanningContext) => a.provider === b.provider && a.seasonId === b.seasonId && a.leagueId === b.leagueId && a.teamId === b.teamId;
/** The newer copy the manager last chose not to open; pass one to remember it. */
export function keptPlan(storage: Store, id?: string): string {
  try { if (id) storage.setItem(KEPT, id); return storage.getItem(KEPT) ?? ""; } catch { return id ?? ""; }
}
/** Stores the plan on screen before another takes its place; false when it couldn't be. A copy another tab has since edited for the same dates is left alone. */
export function keepPlan(storage: Store, current: PlanningWorkspace, history: readonly PlanningWorkspace[], principalId: string | null): boolean {
  const stored = readWorkspace(storage, current.context, principalId);
  return stored !== null && Date.parse(stored.context.asOf) > Date.parse(current.context.asOf) || writeWorkspace(storage, current, history, principalId) === null;
}
/** The same matchup, over other dates that overlap and haven't ended, with different contents. None once the matchup is over. */
export function differentCopy(current: PlanningWorkspace, other: PlanningWorkspace, week: Dates, today: string): boolean {
  const [a, b] = [current.context, other.context];
  if (a.provider !== "manual" || !sameLeague(a, b) || a.startDate === b.startDate && a.endDate === b.endDate) return false;
  const matchup = savedMatchup(current) ?? savedMatchup(other), from = a.startDate > b.startDate ? a.startDate : b.startDate;
  return matchup !== null && matchup.endDate >= today && [a, b].every(dates => matchup.startDate <= dates.startDate && dates.endDate <= matchup.endDate)
    && from <= a.endDate && from <= b.endDate && b.endDate >= week.startDate && entered(current, from) !== entered(other, from);
}
/** The latest copy in this browser that was edited after `current`, or null. A missing or equal time is never newer. */
export function newerCopy(storage: Store, current: PlanningWorkspace, week: Dates, principalId: string | null, today: string): PlanningWorkspace | null {
  const prefix = `${workspaceStorageKey(principalId)}:context:`, time = (workspace: PlanningWorkspace) => Date.parse(workspace.context.asOf);
  let newest: PlanningWorkspace | null = null;
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix) || key.endsWith(":undo")) continue;
    try {
      const [, , , , startDate, endDate, timeZone] = JSON.parse(decodeURIComponent(key.slice(prefix.length)));
      const copy = readWorkspace(storage, { ...current.context, startDate, endDate, timeZone }, principalId);
      if (copy && time(copy) > time(newest ?? current) && differentCopy(current, copy, week, today)) newest = copy;
    } catch { /* another feature's key */ }
  }
  return newest;
}
