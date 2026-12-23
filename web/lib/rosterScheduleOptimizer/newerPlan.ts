import { differentCopy, entered } from "./newerCopy";
import type { PlanningContext, PlanningWorkspace } from "./planningTypes";
import { contextStorageKey, readWorkspace, workspaceContextKey, workspaceStorageKey } from "./workspace";

/** One plan open in two places: before a tab stores its plan, it checks that nobody stored a different one since it last
 * looked. Contents are compared, never times: Undo and provider plans don't move `asOf`. Nothing is merged. */
type Reader = Pick<Storage, "getItem">;
type Store = Pick<Storage, "getItem" | "setItem">;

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

/** What this tab last read or stored, by storage slot, so accounts, leagues and dates never mix. */
export type SeenPlans = Map<string, { raw: string | null; plan: PlanningWorkspace | null }>;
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
/** The stored plan when it isn't the one this tab last saw and differs from `mine`; `unsaved` when `mine` also moved on. */
export function newerStoredPlan(seen: SeenPlans, storage: Reader, mine: PlanningWorkspace, principalId: string | null): { plan: PlanningWorkspace; unsaved: boolean } | null {
  const last = seen.get(contextStorageKey(mine.context, principalId)), raw = look(storage, mine.context, principalId);
  if (raw === null || raw === last?.raw) return null;
  const plan = readWorkspace(storage, mine.context, principalId);
  if (!plan || last?.plan && samePlan(last.plan, plan) || samePlan(plan, mine)) return null;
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
const nothingEntered = (plan: PlanningWorkspace) => !plan.roster.length && !plan.manualPlayers.length && !plan.intent.steps.length && !Object.keys(plan.realized ?? {}).length && !plan.opponent;
/** The account keeps one copy for each league team and range of dates, whatever the time zone. */
export const accountSlot = (context: PlanningContext) => workspaceContextKey({ ...context, timeZone: "" });
/** The account's own copy for these dates, when it differs and wasn't made, opened or turned down here: saving would
 * replace it, so the manager is asked first, whatever its time. */
export function replacedBySave(save: AccountSave | null, mine: PlanningWorkspace, settled: readonly string[]): boolean {
  return Boolean(save?.workspace) && accountSlot(save!.workspace.context) === accountSlot(mine.context) && !settled.includes(accountSaveId(save!)) && !samePlan(save!.workspace, mine);
}
/** The account copy to offer. By itself only a manual plan's newer copy is, measured against the plan as it was opened;
 * after a save was stopped or refused for the `asked` dates, the copy it would replace comes first. */
export function offeredAccountSave(saves: ReadonlyArray<AccountSave | null>, mine: PlanningWorkspace, opened: PlanningWorkspace, week: Pick<PlanningContext, "startDate" | "endDate">, settled: readonly string[], asked: string | null): { save: AccountSave; newer: boolean } | null {
  const offers = saves.flatMap(save => {
    if (!save?.workspace || settled.includes(accountSaveId(save))) return [];
    const exact = accountSlot(save.workspace.context) === accountSlot(mine.context), stopped = exact && asked === accountSlot(mine.context);
    if (exact ? samePlan(save.workspace, mine) : !differentCopy(mine, save.workspace, week)) return [];
    const newer = mine.context.provider === "manual" && (nothingEntered(opened) || Date.parse(save.updatedAt) > Date.parse(opened.context.asOf));
    return newer || stopped ? [{ save, newer, stopped }] : [];
  });
  return offers.sort((a, b) => Number(b.stopped) - Number(a.stopped) || Date.parse(b.save.updatedAt) - Date.parse(a.save.updatedAt))[0] ?? null;
}
