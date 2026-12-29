import { differentCopy, entered } from "./newerCopy";
import type { PlanningContext, PlanningWorkspace } from "./planningTypes";
import { anonymousWorkspace, contextStorageKey, defaultIntent, readWorkspace, workspaceContextKey, workspaceStorageKey } from "./workspace";

/** One plan open in two places: before a tab stores its plan, it checks that nobody stored a different one since it last
 * looked. Contents are compared, never times: Undo and provider plans don't move `asOf`. Nothing is merged. */
type Reader = Pick<Storage, "getItem">;
type Store = Pick<Storage, "getItem" | "setItem">;
type Names = Reader & Partial<Pick<Storage, "key" | "length">>;

/** The matchup values a week turn must keep: score, opponent, credited goalie starts and lineup locks. */
export const matchupPart = (workspace: PlanningWorkspace) => JSON.stringify([workspace.realized ?? {}, workspace.opponent ?? null, workspace.rules.goalieMinimum.credited, workspace.lockedAssignments ?? []]);
/** The same choices. A provider's roster and rules are read again by every tab on its own, so there only what the manager
 * chose counts, and a Drop tick only for players on both rosters. */
export function samePlan(a: PlanningWorkspace, b: PlanningWorkspace): boolean {
  const overrides = JSON.stringify(a.managerRuleOverrides ?? {}) === JSON.stringify(b.managerRuleOverrides ?? {});
  if (a.context.provider === "manual") return overrides && entered(a, "") === entered(b, "");
  const both = new Set(a.roster.map(entry => entry.playerId).filter(id => b.roster.some(entry => entry.playerId === id)));
  const chosen = (plan: PlanningWorkspace) => entered({ ...plan, roster: [], manualPlayers: [], rules: a.rules,
    intent: { ...plan.intent, protectedPlayerIds: plan.intent.protectedPlayerIds.filter(id => both.has(id)) } }, "");
  return overrides && chosen(a) === chosen(b);
}

/** Plans of this very person, league, team and dates that were stored under another time zone, the last saved first. The zone is
 * part of a plan's name, and the league's own can become known only after the week has turned: then the plan is still there,
 * but nothing asks for it (R-TZ). This only reads. Each comes back in the zone asked for; its moves are instants and stay. */
export function plansInOtherZones(storage: Names, context: PlanningContext, principalId: string | null): Array<{ plan: PlanningWorkspace; zone: string; id: string }> {
  const prefix = `${workspaceStorageKey(principalId)}:context:`, asked = JSON.parse(workspaceContextKey(context)) as unknown[], found: Array<{ plan: PlanningWorkspace; zone: string; id: string }> = [];
  let count = 0;
  try { count = storage.length ?? 0; } catch { /* refused storage lists nothing */ }
  for (let index = 0; index < count; index++) try {
    const key = storage.key?.(index);
    if (!key?.startsWith(prefix) || key.endsWith(":undo")) continue;
    const name = JSON.parse(decodeURIComponent(key.slice(prefix.length))) as unknown[], zone = name[6];
    if (name.length !== asked.length || typeof zone !== "string" || zone === context.timeZone || !asked.slice(0, 6).every((part, at) => part === name[at])) continue;
    const plan = readWorkspace({ getItem: own => own === key ? storage.getItem(key) : null }, { ...context, timeZone: zone }, principalId);
    if (plan) found.push({ plan: { ...plan, context: { ...plan.context, timeZone: context.timeZone } }, zone, id: `zone:${key}:${plan.context.asOf}:${plan.intent.revision}` });
  } catch { /* damaged, or another feature's key */ }
  return found.sort((a, b) => Date.parse(b.plan.context.asOf) - Date.parse(a.plan.context.asOf) || b.plan.intent.revision - a.plan.intent.revision);
}
/** Something the manager entered for these dates: a chosen move, a lock, a typed score, a Drop box, a goal, a left-out player,
 * a goalie choice or an add limit of his own. A plan without any of it is empty, and nobody is asked about it. */
const holdsChoices = (plan: PlanningWorkspace) => {
  const { steps, protectedPlayerIds, excludedPlayerIds, objective, goalieCoverage, goalieWindow, goalieSplit } = plan.intent, none = defaultIntent();
  return steps.length > 0 || protectedPlayerIds.length > 0 || excludedPlayerIds.length > 0 || (objective ?? "auto") !== "auto"
    || goalieCoverage !== none.goalieCoverage || goalieWindow !== none.goalieWindow || goalieSplit !== none.goalieSplit
    || [...plan.rules.periods, ...plan.managerRuleOverrides?.periods ?? []].some(period => period.source === "manager")
    || (plan.lockedAssignments ?? []).length > 0 || Object.keys(plan.realized ?? {}).length > 0 || Boolean(plan.opponent) || plan.rules.goalieMinimum.credited !== null;
};

/** What this tab last read or stored, by storage slot, so accounts, leagues and dates never mix. */
export type SeenPlans = Map<string, { raw: string | null; plan: PlanningWorkspace | null; copies?: { shown: PlanningWorkspace; other: PlanningWorkspace; zone?: string; id?: string } }>;
const look = (storage: Reader, context: PlanningContext, principalId: string | null) => {
  let raw: string | null = null;
  try { raw = storage.getItem(contextStorageKey(context, principalId)) ?? storage.getItem(workspaceStorageKey(principalId)); } catch { /* blocked storage holds nothing */ }
  return raw;
};
export function seePlan(seen: SeenPlans, storage: Reader, context: PlanningContext, principalId: string | null): void {
  seen.set(contextStorageKey(context, principalId), { raw: look(storage, context, principalId), plan: readWorkspace(storage, context, principalId) });
}
/** True once the plan itself is stored for its dates, even if its Undo steps didn't fit. */
export function planIsStored(storage: Reader, plan: PlanningWorkspace, principalId: string | null): boolean {
  try { return storage.getItem(contextStorageKey(plan.context, principalId)) === JSON.stringify(plan); } catch { return false; }
}
/** The stored plan when it isn't the one this tab last saw and differs from `mine`; `unsaved` when `mine` also moved on.
 * `copies`: no other tab, but this browser held two different copies when the plan opened, and this is the one not shown. */
export function newerStoredPlan(seen: SeenPlans, storage: Reader, mine: PlanningWorkspace, principalId: string | null): { plan: PlanningWorkspace; unsaved: boolean; copies?: true; zone?: string; id?: string } | null {
  const last = seen.get(contextStorageKey(mine.context, principalId)), raw = look(storage, mine.context, principalId), copies = last?.copies;
  if (raw === null) return null;
  const other = copies && !sameCopy(copies.other, mine) ? { plan: copies.other, unsaved: !sameCopy(copies.shown, mine), copies: true as const, zone: copies.zone, id: copies.id } : null;
  if (raw === last?.raw) return other;
  const plan = readWorkspace(storage, mine.context, principalId);
  if (!plan || last?.plan && samePlan(last.plan, plan) || samePlan(plan, mine)) return other;
  return { plan, unsaved: !last?.plan || !samePlan(last.plan, mine) };
}

/** A plan waiting for the manager's choice, kept in this tab's own storage so a reload doesn't lose it. */
type Parked = { workspace: PlanningWorkspace; history: PlanningWorkspace[]; at: number };
const parkedKey = (principalId: string | null) => `fhfh:rso:unsaved-plan:v1:${workspaceStorageKey(principalId)}`;
function parkedPlans(storage: Reader, principalId: string | null): Record<string, Parked> {
  try { return JSON.parse(storage.getItem(parkedKey(principalId)) ?? "{}") ?? {}; } catch { return {}; }
}
export function parkPlan(storage: Store, workspace: PlanningWorkspace, history: readonly PlanningWorkspace[] | null, principalId: string | null): void {
  const plans = parkedPlans(storage, principalId), key = workspaceContextKey(workspace.context);
  if (!history && !plans[key]) return;
  delete plans[key];
  // Without its Undo steps the plan may still fit; if neither does, the page warns before the tab closes.
  for (const steps of history ? [history, []] : [[]]) {
    if (history) plans[key] = { workspace, history: [...steps], at: Date.now() };
    try { storage.setItem(parkedKey(principalId), JSON.stringify(plans)); return; } catch { /* full or blocked */ }
  }
}
/** The plan waiting for these dates, or with no dates the one parked last. */
export function parkedPlan(storage: Reader, context: PlanningContext | null, principalId: string | null): Pick<Parked, "workspace" | "history"> | null {
  const plans = Object.values(parkedPlans(storage, principalId)).sort((a, b) => b.at - a.at);
  const found = context ? plans.find(plan => workspaceContextKey(plan.workspace.context) === workspaceContextKey(context)) : plans[0];
  const workspace = found && readWorkspace({ getItem: () => JSON.stringify(found.workspace) }, undefined, principalId);
  return workspace ? { workspace, history: found.history } : null;
}

/** RSO stores a plan twice: as the last one opened and under its own dates. Values an older version left out count as empty. */
const filled = (plan: PlanningWorkspace): PlanningWorkspace => ({ ...plan, realized: plan.realized ?? {}, opponent: plan.opponent ?? null, intent: { ...plan.intent, objective: plan.intent.objective ?? "auto" } });
const sameCopy = (a: PlanningWorkspace, b: PlanningWorkspace) => samePlan(filled(a), filled(b));
/** The last-opened copy as the page shows it: signed out, never as a provider's plan. */
const lastOpened = (storage: Reader, principalId: string | null) => { const last = readWorkspace(storage, undefined, principalId); return last && !principalId ? anonymousWorkspace(last) : last; };
/** The last-opened copy when it isn't what its own dates hold. One the dated copy was edited from here is no second
 * version: a save that only half fitted leaves the Undo record naming that earlier copy. */
function lastOpenedApart(storage: Reader, principalId: string | null): PlanningWorkspace | null {
  const last = lastOpened(storage, principalId), dated = last && readWorkspace(storage, last.context, principalId);
  if (!last || !dated || sameCopy(last, dated)) return null;
  if (dated.intent.revision > last.intent.revision) try {
    const undo = JSON.parse(storage.getItem(`${contextStorageKey(last.context, principalId)}:undo`) ?? "null");
    if (undo && JSON.stringify(undo.current) === storage.getItem(workspaceStorageKey(principalId))) return null;
  } catch { /* unreadable, so ask */ }
  return last;
}
/** When a plan opens: remembers the copy of it that isn't shown, so nothing is stored over either before the manager picks. */
export function seeCopies(seen: SeenPlans, storage: Reader, shown: PlanningWorkspace, principalId: string | null): void {
  const key = workspaceContextKey(shown.context), dated = readWorkspace(storage, shown.context, principalId), last = lastOpenedApart(storage, principalId);
  const other = [dated, last && workspaceContextKey(last.context) === key ? last : null, parkedPlan(storage, shown.context, principalId)?.workspace].find(copy => copy && !sameCopy(copy, shown));
  const slot = contextStorageKey(shown.context, principalId), entry = seen.get(slot);
  if (other && entry) seen.set(slot, { ...entry, copies: { shown, other } });
}
/** When the manager opens dates: a different plan for them under another zone is asked about like any second copy, once.
 * Opening it puts it under the league's zone; the record it came from is never written to. */
export function seeOtherZone(seen: SeenPlans, storage: Names, shown: PlanningWorkspace, settled: readonly string[], principalId: string | null): void {
  const slot = contextStorageKey(shown.context, principalId), entry = seen.get(slot);
  if (!entry || entry.copies) return;
  const other = plansInOtherZones(storage, shown.context, principalId).find(({ plan, id }) => !settled.includes(id) && holdsChoices(plan) && !sameCopy(plan, shown));
  if (other) seen.set(slot, { ...entry, copies: { shown, other: other.plan, zone: other.zone, id: other.id } });
}
/** Before another plan becomes the last one opened. Opening stores nothing, so a draft that has no copy under its own dates
 * gets one now; a copy that differs from the one there is put aside, to be asked about when those dates open again.
 * False when it doesn't fit, so nothing may take its place. */
export function keepLastOpened(storage: Store, next: PlanningWorkspace, principalId: string | null): boolean {
  const last = lastOpened(storage, principalId);
  if (!last || workspaceContextKey(last.context) === workspaceContextKey(next.context)) return true;
  const key = contextStorageKey(last.context, principalId);
  try { if (storage.getItem(key) === null) storage.setItem(key, JSON.stringify(last)); } catch { return false; }
  if (!lastOpenedApart(storage, principalId)) return true;
  parkPlan(storage, last, [], principalId);
  const kept = parkedPlan(storage, last.context, principalId);
  return kept !== null && sameCopy(kept.workspace, last);
}
/** Before a week with two stored copies is left: proves that `mine` is one of them, under its dates, as the last plan opened
 * or put aside, or puts it aside too. Neither copy is written over: the next save puts the last plan opened aside first
 * (`keepLastOpened`), or doesn't happen. */
export function storedApart(storage: Store, mine: PlanningWorkspace, principalId: string | null): boolean {
  const slot = contextStorageKey(mine.context, principalId), aside = () => parkedPlan(storage, mine.context, principalId)?.workspace ?? null;
  const at = (key: string) => readWorkspace({ getItem: () => storage.getItem(key) }, mine.context, principalId), put = aside();
  if ([at(slot), at(workspaceStorageKey(principalId)), put].some(copy => copy !== null && sameCopy(copy, mine))) return true;
  if (put) return false;
  parkPlan(storage, mine, [], principalId);
  const kept = aside();
  return kept !== null && sameCopy(kept, mine);
}
/** Once `mine` is stored: a version put aside for its dates goes only if `mine` or a stored Undo step still holds it. */
export function settlePutAside(storage: Store, mine: PlanningWorkspace, undo: readonly PlanningWorkspace[], principalId: string | null): void {
  const aside = parkedPlan(storage, mine.context, principalId)?.workspace, key = workspaceContextKey(mine.context);
  if (aside && [mine, ...undo].some(plan => workspaceContextKey(plan.context) === key && sameCopy(plan, aside))) parkPlan(storage, mine, null, principalId);
}
/** Leaving these dates stores nothing over either copy, unless their matchups differ: a week turn keeps only one of those.
 * A copy under another zone has a record of its own, so it stays whatever it holds. */
export const mayLeaveCopies = (offer: { plan: PlanningWorkspace; unsaved: boolean; copies?: true; zone?: string }, mine: PlanningWorkspace) =>
  offer.copies === true && !offer.unsaved && (offer.zone !== undefined || matchupPart(offer.plan) === matchupPart(mine));
/** What two versions of a plan disagree on, in the manager's words. */
export function planDifferences(a: PlanningWorkspace, b: PlanningWorkspace): string {
  const [one, two] = [filled(a), filled(b)], differ = (pick: (plan: PlanningWorkspace) => unknown) => JSON.stringify(pick(one)) !== JSON.stringify(pick(two));
  const marks = (plan: PlanningWorkspace) => plan.intent.protectedPlayerIds.filter(id => !id.startsWith("rso:")).sort(), manual = one.context.provider === "manual";
  const rest = (plan: PlanningWorkspace): PlanningWorkspace => ({ ...plan, realized: {}, opponent: null, roster: [], manualPlayers: [], intent: { ...plan.intent, steps: [], protectedPlayerIds: [] } });
  const parts = [differ(marks) && "protected players", differ(plan => [plan.realized, plan.opponent?.realized]) && "typed scores", differ(plan => [plan.opponent?.roster, plan.opponent?.remaining]) && "the opponent",
    differ(plan => plan.intent.steps) && "chosen moves", manual && differ(plan => [plan.roster, plan.manualPlayers]) && "the roster", !samePlan(rest(one), rest(two)) && "settings"].filter((part): part is string => Boolean(part));
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0] ?? "settings";
}

/** A plan saved to the account. The server's save time is compared with the plan as it was opened here. */
export type AccountSave = { workspace: PlanningWorkspace; version: number; updatedAt: string };
export const accountSaveId = (save: AccountSave) => `${workspaceContextKey(save.workspace.context)}:${save.version}:${save.updatedAt}`;
const SETTLED_LIMIT = 20;
/** The account saves this browser made, opened or turned down; pass one to remember it. */
export function settledSaves(storage: Store, principalId: string | null, id?: string): string[] {
  const key = `fhfh:rso:settled-saves:v1:${workspaceStorageKey(principalId)}`;
  let ids: string[] = [];
  try { const stored: unknown = JSON.parse(storage.getItem(key) ?? "[]"); if (Array.isArray(stored)) ids = stored.filter(item => typeof item === "string"); } catch { /* start again */ }
  if (!id || ids.includes(id)) return ids;
  ids = [...ids, id].slice(-SETTLED_LIMIT);
  try { storage.setItem(key, JSON.stringify(ids)); } catch { /* remembered until this tab closes */ }
  return ids;
}
export const nothingEntered = (plan: PlanningWorkspace) => !plan.roster.length && !plan.manualPlayers.length && !plan.intent.steps.length && !Object.keys(plan.realized ?? {}).length && !plan.opponent;
/** The account keeps one copy for each league team and range of dates, whatever the time zone. */
export const accountSlot = (context: PlanningContext) => workspaceContextKey({ ...context, timeZone: "" });
/** The account's own copy for these dates, when it differs and wasn't made, opened or turned down here: saving would
 * replace it, so the manager is asked first, whatever its time. */
export function replacedBySave(save: AccountSave | null, mine: PlanningWorkspace, settled: readonly string[]): boolean {
  return Boolean(save?.workspace) && accountSlot(save!.workspace.context) === accountSlot(mine.context) && !settled.includes(accountSaveId(save!)) && !samePlan(save!.workspace, mine);
}
/** The account copy to offer. By itself only a manual plan's newer copy is, measured against the plan as it was opened;
 * after a save was stopped or refused for the `asked` dates, the copy it would replace comes first. */
export function offeredAccountSave(saves: ReadonlyArray<AccountSave | null>, mine: PlanningWorkspace, opened: PlanningWorkspace, week: Pick<PlanningContext, "startDate" | "endDate">, settled: readonly string[], asked: string | null, today: string): { save: AccountSave; newer: boolean } | null {
  const offers = saves.flatMap(save => {
    if (!save?.workspace || settled.includes(accountSaveId(save))) return [];
    const exact = accountSlot(save.workspace.context) === accountSlot(mine.context), stopped = exact && asked === accountSlot(mine.context);
    if (exact ? samePlan(save.workspace, mine) : !differentCopy(mine, save.workspace, week, today)) return [];
    const newer = mine.context.provider === "manual" && (nothingEntered(opened) || Date.parse(save.updatedAt) > Date.parse(opened.context.asOf));
    return newer || stopped ? [{ save, newer, stopped }] : [];
  });
  return offers.sort((a, b) => Number(b.stopped) - Number(a.stopped) || Date.parse(b.save.updatedAt) - Date.parse(a.save.updatedAt))[0] ?? null;
}
