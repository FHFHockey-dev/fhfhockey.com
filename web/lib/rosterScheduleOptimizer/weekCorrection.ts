import type { PlanningWorkspace } from "./planningTypes";

/** TJ #508: in a manual league a finished week's results may still be corrected by hand. Its plan may not, and a connected
 * league's results come from the provider. The mark names its week, so it says nothing about another one. */
const PREFIX = "rso-week-corrected:", mark = ({ startDate, endDate }: PlanningWorkspace["context"]) => `${PREFIX}${startDate}:${endDate}:`;
export const canCorrectWeek = (workspace: PlanningWorkspace) => workspace.context.provider === "manual";
/** When this week's results were last corrected by hand after it ended, or null. */
export function weekCorrectedAt(workspace: PlanningWorkspace): string | null {
  const found = workspace.managerRuleOverrides?.confirmedRuleNotes?.find(note => note.startsWith(mark(workspace.context)))?.slice(mark(workspace.context).length);
  return found && Number.isFinite(Date.parse(found)) ? found : null;
}
/** The finished week with only its results taken from an edit; the very same plan when the edit changes anything else alone. */
export function correctFinishedWeek(saved: PlanningWorkspace, edited: PlanningWorkspace, now: Date): PlanningWorkspace {
  if (!canCorrectWeek(saved) || JSON.stringify([saved.realized, saved.opponent]) === JSON.stringify([edited.realized, edited.opponent])) return saved;
  const overrides = saved.managerRuleOverrides ?? {}, notes = (overrides.confirmedRuleNotes ?? []).filter(note => !note.startsWith(PREFIX));
  return { ...saved, realized: edited.realized, opponent: edited.opponent, managerRuleOverrides: { ...overrides, confirmedRuleNotes: [...notes.slice(-19), `${mark(saved.context)}${now.toISOString()}`] } };
}
