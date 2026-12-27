import { datesBetween } from "./planningDates";
import type { PlanningContext, PlanningWorkspace } from "./planningTypes";
import { contextStorageKey, readWorkspace, savedMatchup, workspaceContextKey, writeWorkspace } from "./workspace";

/** A manual league's matchup may run past the week it was saved in, and RSO can't tell. When the week turns, last week's
 * score, opponent and credited goalie starts are kept under their own dates and a marker remembers the turn, so the
 * manager can say "This matchup continues" (TJ #340). Nothing is restored without that answer. */
type Dates = { startDate: string; endDate: string };
type Turn = { version: 1; from: Dates; to: Dates; state: "open" | "dismissed" | "continued" };
type Store = Pick<Storage, "getItem" | "setItem">;

const datesOf = ({ startDate, endDate }: PlanningContext): Dates => ({ startDate, endDate });
const sameDates = (left: Dates, right: Dates) => left.startDate === right.startDate && left.endDate === right.endDate;
const isDates = (value: unknown): value is Dates => typeof (value as Dates)?.startDate === "string" && typeof (value as Dates)?.endDate === "string";
const nextDay = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** One marker for each account, league and team: its dates are blank in the key. */
const turnKey = (context: PlanningContext, principalId: string | null) => `fhfh:rso:matchup-turn:v1:${encodeURIComponent(principalId ?? "")}:${encodeURIComponent(workspaceContextKey({ ...context, startDate: "", endDate: "" }))}`;
const credited = (workspace: PlanningWorkspace) => workspace.rules.goalieMinimum.credited;
export const holdsMatchup = (workspace: PlanningWorkspace) => Object.keys(workspace.realized ?? {}).length > 0 || Boolean(workspace.opponent) || credited(workspace) !== null;
/** The matchup values a week turn must keep: score, opponent, credited goalie starts and lineup locks. */
export const matchupPart = (workspace: PlanningWorkspace) => JSON.stringify([workspace.realized ?? {}, workspace.opponent ?? null, credited(workspace), workspace.lockedAssignments ?? []]);

function readTurn(storage: Store, context: PlanningContext, principalId: string | null): Turn | null {
  try {
    const turn = JSON.parse(storage.getItem(turnKey(context, principalId)) ?? "null") as Turn | null;
    return turn?.version === 1 && isDates(turn.from) && isDates(turn.to) && ["open", "dismissed", "continued"].includes(turn.state) ? turn : null;
  } catch { return null; }
}
function writeTurn(storage: Store, context: PlanningContext, principalId: string | null, turn: Turn): boolean {
  const key = turnKey(context, principalId), value = JSON.stringify(turn);
  try { storage.setItem(key, value); return storage.getItem(key) === value; } catch { return false; }
}

/** The whole plan as storage returns it, whatever the order of its fields. */
const wholePlan = (workspace: PlanningWorkspace | null) => workspace && JSON.stringify(workspace, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item);

/** Before a week's matchup values are cleared: proves its copy can be read back from its own dates, and remembers the turn.
 * False means nothing may be cleared. A copy more than one week old, or of a matchup known to have ended, is only kept.
 * One that has ended is kept whole, with its moves and add periods. `bothStored`: the page has just found this plan and a
 * different copy for its dates in storage, so neither is written over. */
export function keepMatchupBeforeTurn(storage: Store, before: PlanningWorkspace, after: PlanningWorkspace, principalId: string | null, history: readonly PlanningWorkspace[] = [], bothStored = false): boolean {
  if (before.context.provider !== "manual") return true;
  const matchup = savedMatchup(before);
  // A known matchup that still runs opens on dates that hold all of it.
  if (matchup && matchup.startDate < after.context.startDate && !bothStored) {
    const mine = wholePlan(readWorkspace({ getItem: () => JSON.stringify(before) }, before.context, principalId));
    // Its own dates must hold it: reading falls back to the last plan opened, which the next save replaces.
    const own = () => { try { return storage.getItem(contextStorageKey(before.context, principalId)) !== null; } catch { return false; } };
    const same = () => mine !== null && own() && wholePlan(readWorkspace(storage, before.context, principalId)) === mine;
    return same() || writeWorkspace(storage, before, history, principalId) === null && same();
  }
  if (!holdsMatchup(before) || holdsMatchup(after)) return true;
  const kept = () => { const copy = readWorkspace(storage, before.context, principalId); return copy !== null && matchupPart(copy) === matchupPart(before); };
  if (!kept() && (writeWorkspace(storage, before, history, principalId) !== null || !kept())) return false;
  if (matchup || nextDay(before.context.endDate) !== after.context.startDate) return true;
  return writeTurn(storage, before.context, principalId, { version: 1, from: datesOf(before.context), to: datesOf(after.context), state: "open" });
}

/** Last week's workspace while its matchup may still be continued: the same account, league and team, the week just
 * before this one, not answered yet. */
export function matchupToContinue(storage: Store, workspace: PlanningWorkspace, week: Dates, principalId: string | null): PlanningWorkspace | null {
  const { context } = workspace, turn = readTurn(storage, context, principalId);
  if (context.provider !== "manual" || turn?.state !== "open" || !sameDates(turn.to, context) || !sameDates(turn.to, week) || nextDay(turn.from.endDate) !== turn.to.startDate) return null;
  const last = readWorkspace(storage, { ...context, ...turn.from }, principalId);
  return last && holdsMatchup(last) && !savedMatchup(last) ? last : null;
}
export function dismissMatchupTurn(storage: Store, context: PlanningContext, principalId: string | null): void {
  const turn = readTurn(storage, context, principalId);
  if (turn) writeTurn(storage, context, principalId, { ...turn, state: "dismissed" });
}

export type MatchupChoice = "last" | "this";
export type MatchupPart = "realized" | "opponent" | "goalie";
/** What each part held last week and holds now. A part entered in both weeks needs the manager's choice. */
export function matchupParts(last: PlanningWorkspace, current: PlanningWorkspace): Array<{ part: MatchupPart; last: boolean; current: boolean }> {
  const has = (workspace: PlanningWorkspace) => ({ realized: Object.keys(workspace.realized ?? {}).length > 0, opponent: Boolean(workspace.opponent), goalie: credited(workspace) !== null });
  const [before, now] = [has(last), has(current)];
  return (["realized", "opponent", "goalie"] as const).map(part => ({ part, last: before[part], current: now[part] })).filter(row => row.last || row.current);
}

/** The matchup made whole again: both weeks' dates, with last week's score, opponent, credited goalie starts and locks (as
 * history). Never last week's moves, its used weekly adds or its waiver budget. Null when the two weeks don't belong together,
 * or a part entered in both has no choice. */
export function continueMatchup(current: PlanningWorkspace, last: PlanningWorkspace, choices: Partial<Record<MatchupPart, MatchupChoice>> = {}): PlanningWorkspace | null {
  const league = ({ context }: PlanningWorkspace) => workspaceContextKey({ ...context, startDate: "", endDate: "" });
  if (league(current) !== league(last) || nextDay(last.context.endDate) !== current.context.startDate) return null;
  const parts = new Map(matchupParts(last, current).map(row => [row.part, row]));
  if ([...parts.values()].some(row => row.last && row.current && !choices[row.part])) return null;
  const from = (part: MatchupPart) => { const row = parts.get(part); return row?.last && (!row.current || choices[part] === "last") ? last : current; };
  const { startDate } = last.context, { endDate } = current.context, goalie = credited(from("goalie"));
  const locks = [...(last.lockedAssignments ?? []).filter(lock => datesBetween(startDate, last.context.endDate).includes(lock.date)), ...current.lockedAssignments ?? []];
  return { ...current, context: { ...current.context, startDate, endDate }, realized: from("realized").realized, opponent: from("opponent").opponent,
    // The goalie period's end is exclusive; it also records how long the matchup runs.
    rules: { ...current.rules, goalieMinimum: { ...current.rules.goalieMinimum, ...(goalie === null ? {} : { credited: goalie, periodStart: startDate, periodEnd: nextDay(endDate) }) } },
    lockedAssignments: locks.filter((lock, index) => locks.findIndex(other => other.date === lock.date && other.playerId === lock.playerId && other.slotId === lock.slotId) === index) };
}
export const markMatchupContinued = (storage: Store, last: PlanningContext, principalId: string | null) => {
  const turn = readTurn(storage, last, principalId);
  return turn?.state === "open" && sameDates(turn.from, last) && writeTurn(storage, last, principalId, { ...turn, state: "continued" });
};
/** Undo for a continued matchup: this week as it was stored before the answer. The question comes back with it. */
export function matchupBeforeContinuing(storage: Store, context: PlanningContext, principalId: string | null): PlanningWorkspace | null {
  const turn = readTurn(storage, context, principalId);
  return turn?.state === "continued" && turn.from.startDate === context.startDate && turn.to.endDate === context.endDate ? readWorkspace(storage, { ...context, ...turn.to }, principalId) : null;
}
export function reopenMatchupTurn(storage: Store, context: PlanningContext, principalId: string | null): void {
  const turn = readTurn(storage, context, principalId);
  if (turn) writeTurn(storage, context, principalId, { ...turn, state: "open" });
}
