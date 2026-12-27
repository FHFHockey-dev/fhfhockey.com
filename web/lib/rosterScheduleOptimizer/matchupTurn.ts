import { matchupPart, samePlan } from "./newerPlan";
import { datesBetween } from "./planningDates";
import type { PlanningContext, PlanningWorkspace } from "./planningTypes";
import { contextStorageKey, planningRangeEnded, readWorkspace, savedMatchup, workspaceContextKey, workspaceStorageKey, workspaceUndo } from "./workspace";

/** A manual league's matchup may run past the week it was saved in, and RSO can't tell. When the week turns, last week's
 * score, opponent and credited goalie starts are kept under their own dates and a marker remembers the turn, so the
 * manager can say "This matchup continues" (TJ #340). Nothing is restored without that answer. */
type Dates = { startDate: string; endDate: string };
type Turn = { version: 1; from: Dates; to: Dates; state: "open" | "dismissed" | "continued" };
type Store = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;

const datesOf = ({ startDate, endDate }: PlanningContext): Dates => ({ startDate, endDate });
const sameDates = (left: Dates, right: Dates) => left.startDate === right.startDate && left.endDate === right.endDate;
const isDates = (value: unknown): value is Dates => typeof (value as Dates)?.startDate === "string" && typeof (value as Dates)?.endDate === "string";
const nextDay = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** One marker for each account, league and team: its dates are blank in the key. */
const turnKey = (context: PlanningContext, principalId: string | null) => `fhfh:rso:matchup-turn:v1:${encodeURIComponent(principalId ?? "")}:${encodeURIComponent(workspaceContextKey({ ...context, startDate: "", endDate: "" }))}`;
const credited = (workspace: PlanningWorkspace) => workspace.rules.goalieMinimum.credited;
export const holdsMatchup = (workspace: PlanningWorkspace) => Object.keys(workspace.realized ?? {}).length > 0 || Boolean(workspace.opponent) || credited(workspace) !== null;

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

/** A plan with the league inputs saved in another copy of the same week. */
export const withInputsOf = (plan: PlanningWorkspace, saved: PlanningWorkspace): PlanningWorkspace => ({ ...plan, context: saved.context, rules: saved.rules, roster: saved.roster,
  manualPlayers: [...saved.manualPlayers, ...plan.manualPlayers.filter(player => !saved.manualPlayers.some(({ id }) => id === player.id))] });

/** Stores every entry and reads each one back, or puts back what was there. An entry that reads differently from what this
 * attempt wrote, where nothing was before, is left: removing it could remove a copy that can't be seen. */
function storeTogether(storage: Store, entries: ReadonlyArray<readonly [key: string, value: string]>): boolean {
  const before: Array<{ key: string; value: string; was: string | null }> = [];
  try {
    for (const [key, value] of entries) before.push({ key, value, was: storage.getItem(key) });
    if (entries.every(([key, value]) => { storage.setItem(key, value); return storage.getItem(key) === value; })) return true;
  } catch { /* full or blocked */ }
  // What shrinks goes back first, so every step fits in the room there was.
  const size = ({ value, was }: typeof before[number]) => (was?.length ?? 0) - value.length;
  for (const { key, value, was } of before.sort((a, b) => size(a) - size(b))) try {
    const now = storage.getItem(key);
    if (now === was) continue;
    if (was !== null) storage.setItem(key, was); else if (now === value) storage.removeItem?.(key);
  } catch { /* the other entries still go back */ }
  return false;
}
/** The plan under its own dates. Unlike `readWorkspace` it never falls back to the last plan opened, which the next save replaces. */
const datedCopy = (storage: Store, context: PlanningContext, principalId: string | null) => {
  const key = contextStorageKey(context, principalId);
  return readWorkspace({ getItem: asked => asked === key ? storage.getItem(key) : null }, context, principalId);
};
/** What has to be stored of the plan on screen. What a provider sent since is read again, so without a change by the manager
 * a connected week's copy stays as it is. A finished one keeps the inputs saved with it (TJ #497): only his changes are added. */
function planToKeep(storage: Store, mine: PlanningWorkspace, principalId: string | null, now: Date): PlanningWorkspace {
  const saved = mine.context.provider === "manual" ? null : readWorkspace(storage, mine.context, principalId);
  return !saved ? mine : saved.intent.revision === mine.intent.revision && samePlan(saved, mine) ? saved : planningRangeEnded(mine.context, now) ? withInputsOf(mine, saved) : mine;
}
/** The plan on screen is whole under its own dates already, so leaving them needs no write. Blocked storage proves nothing. */
export function planIsKept(storage: Store, mine: PlanningWorkspace, principalId: string | null, now = new Date()): boolean {
  const value = JSON.stringify(planToKeep(storage, mine, principalId, now)), whole = wholePlan(readWorkspace({ getItem: () => value }, mine.context, principalId));
  return whole !== null && wholePlan(datedCopy(storage, mine.context, principalId)) === whole;
}

/** Before a week turn changes anything: the whole plan being left, with what isn't saved yet, can be read back from its own
 * dates, and the turn is remembered. False means nothing may change; what was stored is then as it was. A copy that is
 * already equal is not written again, so a finished week is stored over only by changes made to it on this page.
 * `bothStored`: the page has just found this plan and a different copy for its dates in storage (`storedApart` proves
 * that), so neither is written over. */
export function keepMatchupBeforeTurn(storage: Store, before: PlanningWorkspace, after: PlanningWorkspace, principalId: string | null, history: readonly PlanningWorkspace[] = [], bothStored = false, now = new Date()): boolean {
  if (after === before) return true;
  try {
    const entries: Array<[string, string]> = [], { context } = before;
    let whole: string | null = null;
    const same = () => wholePlan(datedCopy(storage, context, principalId)) === whole;
    if (!bothStored) {
      const plan = planToKeep(storage, before, principalId, now), value = JSON.stringify(plan), dated = contextStorageKey(context, principalId);
      whole = wholePlan(readWorkspace({ getItem: () => value }, context, principalId));
      if (whole === null) return false;
      if (!same()) {
        entries.push([dated, value]);
        // The last plan opened may be another week's; only this week's own older copy there is brought up to date.
        const last = readWorkspace(storage, undefined, principalId);
        if (!last || workspaceContextKey(last.context) === workspaceContextKey(context)) entries.push([workspaceStorageKey(principalId), value]);
        entries.push([`${dated}:undo`, workspaceUndo(plan, history)]);
      }
    } else {
      const copy = readWorkspace(storage, context, principalId);
      if (!copy || matchupPart(copy) !== matchupPart(before)) return false;
    }
    // Only a matchup whose length RSO doesn't know, left for the week right after it, can be asked about.
    if (context.provider === "manual" && holdsMatchup(before) && !holdsMatchup(after) && !savedMatchup(before) && nextDay(context.endDate) === after.context.startDate)
      entries.push([turnKey(context, principalId), JSON.stringify({ version: 1, from: datesOf(context), to: datesOf(after.context), state: "open" } satisfies Turn)]);
    return storeTogether(storage, entries) && (bothStored || same());
  } catch { return false; }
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
