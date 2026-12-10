import { lineupPeriodAtDate, nextLocalMidnight, zonedMidnight } from "./planningDates";
import type { LeagueRules, LockedAssignment, ManagerRuleOverrides, PlanningSnapshot } from "./planningTypes";

const missing = (value: unknown) => value === null || value === undefined || value === "unknown" || value === "unsupported" || (Array.isArray(value) && value.length === 0) || (typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 0);

/** Evidence entry the Yahoo adapter attaches when acquisition timing is inferred from the league's weekly deadline
 * rather than reported. Only an inferred timing yields to a manager override (TJ D6); reported facts keep precedence. */
export const INFERRED_ACQUISITION_TIMING_KEY = "acquisitionTiming";
export const INFERRED_ACQUISITION_TIMING_SOURCE = "Inferred from Yahoo weekly deadline";
/** Evidence entry the Yahoo adapter attaches when the goalie minimum's counting unit and penalty are inferred from the
 * league type rather than reported (RSO ticket 2b). Its limitations hold one note per inferred field, each starting with
 * the field's prefix. Like inferred timing, an inferred field yields to a manager entry without a conflict. */
export const INFERRED_GOALIE_MINIMUM_KEY = "goalieMinimumSemantics";
export const INFERRED_GOALIE_MINIMUM_SOURCE = "Inferred from Yahoo league type";
export const INFERRED_GOALIE_NOTE_PREFIX = { counts: "Goalie minimum counting is inferred", penalty: "Goalie minimum penalty is inferred" } as const;

const missingWeeklyWindows = "Supply verified weekly lineup windows; the roster response alone does not establish their exact locks.";
function completeWeeklyWindows(context: PlanningSnapshot["context"], periods: LeagueRules["lineupPeriods"]): boolean {
  if (!periods?.length || periods.length > 100) return false;
  const windows = periods.map(period => ({ id: period.id, start: Date.parse(period.start), end: Date.parse(period.end),
    lock: Date.parse(period.lockAt ?? "") })).sort((a, b) => a.start - b.start);
  if (new Set(windows.map(window => window.id)).size !== windows.length || windows.some((window, index) =>
    !window.id.trim() || ![window.start, window.end, window.lock].every(Number.isFinite)
    || window.start >= window.end || window.lock > window.end || index > 0 && windows[index - 1].end > window.start)) return false;
  const start = Date.parse(`${context.startDate}T12:00:00Z`), end = Date.parse(`${context.endDate}T12:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 366 * 86400000) return false;
  try {
    for (let day = start; day <= end; day += 86400000) {
      const date = new Date(day).toISOString().slice(0, 10);
      const midnight = Date.parse(zonedMidnight(date, context.timeZone));
      const until = Date.parse(nextLocalMidnight(date, context.timeZone));
      const window = windows.find(window => window.start <= midnight && midnight < window.end);
      if (!window || window.end < until) return false;
    }
    return true;
  } catch { return false; }
}

/** A manager entry the provider now covers (RSO ticket 2c). `week` entries hold values that expire with the week (adds left,
 * goalie starts so far, the goalie period, the remaining FAAB budget, and the add cost that comes
 * with provider add periods): once the provider reports them, the entry is stale and is safe to prune. `league` entries
 * are standing settings; a disagreement there may mean the provider data is wrong, so they stay a reviewed conflict. */
export type SupersededOverride = { key: SupersededKey; scope: "week" | "league" };
export type SupersededKey = "lineupMode" | "acquisitionTiming" | "acquisitionCost" | "periods" | "lineupPeriods" | "waivers.mode"
  | "waivers.remainingBudget" | `rosterSlots.${string}` | "scoring.mode" | `scoring.weights.${string}` | "scoring.categories"
  | `goalieMinimum.${"required" | "credited" | "counts" | "penalty" | "periodStart" | "periodEnd"}`;
const WEEK_GOALIE_KEYS = new Set(["credited", "periodStart", "periodEnd"]);

/** Preserve authoritative inputs; manager rules fill gaps and manager locks constrain the simulation. Week-scoped manager
 * entries the provider now reports are listed in `superseded` and raise no conflict (they no longer affect the plan). */
export function supplementProviderRules(snapshot: PlanningSnapshot, overrides: ManagerRuleOverrides, managerLocks: readonly LockedAssignment[] = []): { snapshot: PlanningSnapshot; conflicts: string[]; superseded: SupersededOverride[] } {
  const rules: LeagueRules = structuredClone(snapshot.rules);
  const conflicts: string[] = [];
  const superseded: SupersededOverride[] = [];
  const apply = (label: string, provider: unknown, manager: unknown, write: () => void, key?: SupersededKey, scope: "week" | "league" = "league") => {
    // A null remaining budget is "not entered" (what pruning leaves), so it is never listed again.
    if (manager === undefined || (key === "waivers.remainingBudget" && manager === null)) return;
    if (missing(provider)) { write(); return; }
    if (key) superseded.push({ key, scope });
    if (scope !== "week" && JSON.stringify(provider) !== JSON.stringify(manager)) conflicts.push(`${label} differs from the manager input; provider setting retained.`);
  };
  const providerPeriods = rules.periods.some(period => period.source === "provider");
  apply("Lineup mode", rules.lineupMode, overrides.lineupMode, () => { rules.lineupMode = overrides.lineupMode!; }, "lineupMode");
  const inferredTiming = snapshot.evidence?.[INFERRED_ACQUISITION_TIMING_KEY]?.source === INFERRED_ACQUISITION_TIMING_SOURCE;
  const timingOverridden = inferredTiming && overrides.acquisitionTiming !== undefined;
  apply("Acquisition timing", timingOverridden ? null : rules.acquisitionTiming, overrides.acquisitionTiming, () => { rules.acquisitionTiming = overrides.acquisitionTiming!; }, "acquisitionTiming");
  apply("Acquisition cost", rules.acquisitionCost, overrides.acquisitionCost, () => { rules.acquisitionCost = overrides.acquisitionCost!; }, "acquisitionCost", providerPeriods ? "week" : "league");
  apply("Acquisition periods", rules.periods, overrides.periods, () => { rules.periods = overrides.periods!; }, "periods", "week");
  let managerWindowsApplied = false;
  apply("Lineup periods", rules.lineupPeriods, overrides.lineupPeriods, () => { rules.lineupPeriods = overrides.lineupPeriods!; managerWindowsApplied = true; }, "lineupPeriods");
  if (managerWindowsApplied && rules.lineupMode === "weekly" && completeWeeklyWindows(snapshot.context, rules.lineupPeriods)) {
    rules.unsupported = rules.unsupported.filter(reason => reason !== missingWeeklyWindows);
  }
  if (overrides.waivers) {
    if (!rules.waivers || rules.waivers.mode === "unknown") rules.waivers = overrides.waivers;
    else {
      apply("Waiver mode", rules.waivers.mode, overrides.waivers.mode, () => { rules.waivers!.mode = overrides.waivers!.mode; }, "waivers.mode");
      apply("Waiver budget", rules.waivers.remainingBudget, overrides.waivers.remainingBudget, () => { rules.waivers!.remainingBudget = overrides.waivers!.remainingBudget; }, "waivers.remainingBudget", "week");
    }
  }
  for (const [slot, count] of Object.entries(overrides.rosterSlots ?? {})) apply(`${slot} roster slots`, rules.rosterSlots[slot], count, () => { rules.rosterSlots[slot] = count; }, `rosterSlots.${slot}`);
  if (overrides.scoring) {
    apply("Scoring mode", rules.scoring.mode, overrides.scoring.mode, () => { rules.scoring.mode = overrides.scoring!.mode!; }, "scoring.mode");
    for (const [stat, weight] of Object.entries(overrides.scoring.weights ?? {})) apply(`${stat} weight`, rules.scoring.weights[stat], weight, () => { rules.scoring.weights[stat] = weight; }, `scoring.weights.${stat}`);
    apply("Scoring categories", rules.scoring.categories, overrides.scoring.categories, () => { rules.scoring.categories = overrides.scoring!.categories!; }, "scoring.categories");
  }
  const goalieInference = snapshot.evidence?.[INFERRED_GOALIE_MINIMUM_KEY];
  const inferredGoalie = goalieInference?.source === INFERRED_GOALIE_MINIMUM_SOURCE
    ? (["counts", "penalty"] as const).filter(key => goalieInference.limitations.some(note => note.startsWith(INFERRED_GOALIE_NOTE_PREFIX[key]))) : [];
  const goalieOverridden: Array<"counts" | "penalty"> = [];
  if (overrides.goalieMinimum) {
    const goalie = overrides.goalieMinimum;
    for (const key of ["required", "credited", "counts", "penalty", "periodStart", "periodEnd"] as const) {
      if (goalie[key] === undefined) continue;
      const inferred = (key === "counts" || key === "penalty") && inferredGoalie.includes(key);
      if (inferred) goalieOverridden.push(key);
      apply(`Goalie ${key}`, inferred ? null : rules.goalieMinimum[key], goalie[key], () => { (rules.goalieMinimum as unknown as Record<string, unknown>)[key] = goalie[key]; },
        `goalieMinimum.${key}`, WEEK_GOALIE_KEYS.has(key) ? "week" : "league");
    }
  }
  // Saved simulation rows must never become provider authority when a cached snapshot is reopened.
  const providerLocks = snapshot.lockedAssignments.filter(lock => lock.source !== "manager");
  const lockedAssignments = [...providerLocks];
  const windows = new Map<string, string>();
  const windowAt = (date: string) => {
    if (!windows.has(date)) windows.set(date, rules.lineupMode === "weekly"
      ? lineupPeriodAtDate(date, rules.lineupPeriods, snapshot.context.timeZone)?.id ?? date : date);
    return windows.get(date)!;
  };
  let blocked = 0;
  for (const lock of managerLocks) {
    const conflict = providerLocks.find(provider => windowAt(provider.date) === windowAt(lock.date)
      && ((provider.playerId === lock.playerId && provider.slotId !== lock.slotId)
        || (lock.slotId !== null && provider.slotId === lock.slotId && provider.playerId !== lock.playerId)));
    if (conflict) {
      blocked++;
      const nameOf = (id: string) => snapshot.players.find(player => player.id === id)?.name ?? id;
      conflicts.push(`Manager lock for ${nameOf(lock.playerId)} on ${lock.date} conflicts with the provider lock for ${nameOf(conflict.playerId)}; provider lock retained and manager choice kept for review.`);
      continue;
    }
    if (!lockedAssignments.some(row => row.date === lock.date && row.playerId === lock.playerId && row.slotId === lock.slotId)) {
      lockedAssignments.push({ ...lock, source: "manager" });
    }
  }
  const evidence = { ...snapshot.evidence };
  // The manager's timing replaced the inference, so the inferred label no longer describes the rule in use.
  if (timingOverridden) delete evidence[INFERRED_ACQUISITION_TIMING_KEY];
  // Only the goalie fields the manager left alone stay labelled as inferred.
  if (goalieOverridden.length && goalieInference) {
    const limitations = goalieInference.limitations.filter(note => !goalieOverridden.some(key => note.startsWith(INFERRED_GOALIE_NOTE_PREFIX[key])));
    if (limitations.length) evidence[INFERRED_GOALIE_MINIMUM_KEY] = { ...goalieInference, limitations };
    else delete evidence[INFERRED_GOALIE_MINIMUM_KEY];
  }
  if (JSON.stringify(rules) !== JSON.stringify(snapshot.rules)) evidence.managerRules = { source: "manager-supplied", asOf: snapshot.context.asOf, completeness: "partial", seasonId: snapshot.context.seasonId, limitations: ["Manager-entered rules fill missing provider settings; verify before acting."] };
  if (managerLocks.length) evidence["Manager-selected lineup locks"] = {
    source: "manager-simulation", asOf: null, completeness: "partial", seasonId: snapshot.context.seasonId,
    limitations: ["Manager-selected locks constrain this simulation; they are not provider-confirmed assignments.",
      ...(blocked ? [`${blocked} manager lock(s) conflict with provider authority and were not applied. Stored choices remain available for review.`] : [])],
  };
  else delete evidence["Manager-selected lineup locks"];
  const usedManager = JSON.stringify(rules) !== JSON.stringify(snapshot.rules)
    || JSON.stringify(lockedAssignments) !== JSON.stringify(snapshot.lockedAssignments)
    || JSON.stringify(evidence) !== JSON.stringify(snapshot.evidence);
  let revision = 0;
  if (usedManager) for (const char of JSON.stringify({ rules, lockedAssignments, evidence })) revision = (Math.imul(revision, 31) + char.charCodeAt(0)) | 0;
  return {
    snapshot: usedManager ? { ...snapshot, id: `${snapshot.id.slice(0, 185)}:${(revision >>> 0).toString(36)}`, rules, lockedAssignments, evidence } : snapshot,
    conflicts, superseded,
  };
}

/** The overrides without the week-scoped entries the provider now reports (RSO ticket 2c). League-scoped entries stay
 * for the manager to review. Returns the same object when nothing is pruned. */
export function withoutSupersededWeekEntries(overrides: ManagerRuleOverrides, superseded: readonly SupersededOverride[]): ManagerRuleOverrides {
  const week = superseded.filter(entry => entry.scope === "week").map(entry => entry.key);
  if (!week.length) return overrides;
  const next: ManagerRuleOverrides = structuredClone(overrides);
  for (const key of week) {
    if (key === "acquisitionCost") delete next.acquisitionCost;
    else if (key === "periods") delete next.periods;
    else if (key === "waivers.remainingBudget" && next.waivers) next.waivers = { ...next.waivers, remainingBudget: null };
    else if (key.startsWith("goalieMinimum.") && next.goalieMinimum) delete (next.goalieMinimum as Record<string, unknown>)[key.slice("goalieMinimum.".length)];
  }
  if (next.goalieMinimum && !Object.keys(next.goalieMinimum).length) delete next.goalieMinimum;
  return next;
}
