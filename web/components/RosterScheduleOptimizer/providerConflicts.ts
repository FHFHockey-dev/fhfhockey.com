import type { SupersededKey } from "lib/rosterScheduleOptimizer/providerRules";
import type { ManagerRuleOverrides } from "lib/rosterScheduleOptimizer/planningTypes";

/** supplementProviderRules reports each league setting where the provider and the manager disagree as "<label> differs
 * from the manager input; provider setting retained." (the provider wins). Fans see what differs in plain words, and can
 * clear the entries the provider overrides so the notice goes (TJ 2026-12-08). */
const CONFLICT = /^(.+) differs from the manager input; provider setting retained\.$/;
const LOCK = /^Manager lock for (.+) on (\d{4}-\d{2}-\d{2}) conflicts with the provider lock for .+; provider lock retained and manager choice kept for review\.$/;
const PLAIN: Record<string, string> = {
  "Lineup mode": "lineup type", "Acquisition timing": "add timing", "Acquisition cost": "adds used per pickup",
  "Acquisition periods": "weekly add limits", "Lineup periods": "lineup lock times", "Waiver mode": "waiver type",
  "Waiver budget": "waiver budget", "Scoring mode": "scoring type", "Scoring categories": "scoring categories",
};
const GOALIE: Record<string, string> = {
  required: "goalie minimum", credited: "goalie starts so far", counts: "goalie counting", penalty: "goalie penalty",
  periodStart: "goalie period start", periodEnd: "goalie period end",
};
const GOALIE_KEYS = ["required", "credited", "counts", "penalty", "periodStart", "periodEnd"] as const;

const conflictLabels = (conflicts: string[]) => conflicts.flatMap(conflict => CONFLICT.exec(conflict)?.[1] ?? []);

function plainLabel(label: string) {
  if (PLAIN[label]) return PLAIN[label];
  const goalie = /^Goalie (\w+)$/.exec(label)?.[1];
  if (goalie && GOALIE[goalie]) return GOALIE[goalie];
  const slot = /^(.+) roster slots$/.exec(label)?.[1];
  if (slot) return `${slot} slots`;
  const stat = /^(.+) weight$/.exec(label)?.[1];
  return stat ? `${stat} scoring` : label.toLowerCase();
}

const list = (items: string[]) => items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** "Yahoo's weekly add limits differ from what you entered, so planning uses Yahoo's." plus one line per lineup lock. */
export function conflictSummary(conflicts: string[], provider: string): string {
  const labels = [...new Set(conflictLabels(conflicts).map(plainLabel))];
  const locks = conflicts.flatMap(conflict => { const lock = LOCK.exec(conflict);
    return lock ? [`${provider} has its own lineup lock on ${day(lock[2])}, so your lock for ${lock[1]} isn't used.`] : []; });
  const settings = labels.length
    ? [`${provider}'s ${list(labels)} ${labels.length === 1 && !labels[0].endsWith("s") ? "differs" : "differ"} from what you entered, so planning uses ${provider}'s.`]
    : locks.length ? [] : [`Some ${provider} league settings differ from what you entered, so planning uses ${provider}'s.`];
  return [...settings, ...locks].join(" ");
}

/** True when a conflict names a league setting the manager can clear (lineup locks are reviewed in the lineup). */
export const hasSettingConflicts = (conflicts: string[]) => conflictLabels(conflicts).length > 0;

/** The manager overrides without the entries the provider overrides (the ones each conflict names). */
export function withoutConflicts(overrides: ManagerRuleOverrides, conflicts: string[]): ManagerRuleOverrides {
  const next: ManagerRuleOverrides = structuredClone(overrides);
  for (const label of conflictLabels(conflicts)) {
    const goalie = /^Goalie (\w+)$/.exec(label)?.[1] as typeof GOALIE_KEYS[number] | undefined;
    const slot = /^(.+) roster slots$/.exec(label)?.[1];
    const stat = /^(.+) weight$/.exec(label)?.[1];
    if (label === "Lineup mode") delete next.lineupMode;
    else if (label === "Acquisition timing") delete next.acquisitionTiming;
    else if (label === "Acquisition cost") delete next.acquisitionCost;
    else if (label === "Acquisition periods") delete next.periods;
    else if (label === "Lineup periods") delete next.lineupPeriods;
    else if (label === "Waiver mode" || label === "Waiver budget") delete next.waivers;
    else if (label === "Scoring mode") delete next.scoring?.mode;
    else if (label === "Scoring categories") delete next.scoring?.categories;
    else if (goalie && GOALIE_KEYS.includes(goalie)) delete next.goalieMinimum?.[goalie];
    else if (slot) delete next.rosterSlots?.[slot];
    else if (stat) delete next.scoring?.weights?.[stat];
  }
  return next;
}

const WEEK_LABELS: Partial<Record<SupersededKey, string>> = {
  periods: "weekly add limits", acquisitionCost: "adds used per pickup", "waivers.remainingBudget": "waiver budget",
  "goalieMinimum.credited": "goalie starts so far", "goalieMinimum.periodStart": "goalie week", "goalieMinimum.periodEnd": "goalie week",
};

/** "Yahoo now reports your weekly add limits, so your earlier entry was removed." for week entries pruned on refresh (RSO ticket 2c). */
export function supersededSummary(keys: readonly SupersededKey[], provider: string): string | null {
  const labels = [...new Set(keys.map(key => WEEK_LABELS[key]).filter((label): label is string => Boolean(label)))];
  if (!labels.length) return null;
  return `${provider} now reports your ${list(labels)}, so your earlier ${labels.length === 1 ? "entry was" : "entries were"} removed.`;
}
