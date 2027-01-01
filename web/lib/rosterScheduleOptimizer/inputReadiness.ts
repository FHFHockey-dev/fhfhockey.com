import { dayTurnText } from "./turnTimes";
import type { LeagueRules, ManagerRuleOverrides, PlanningSnapshot } from "./planningTypes";
import { INFERRED_ACQUISITION_TIMING_KEY, INFERRED_ACQUISITION_TIMING_SOURCE } from "./providerRules";

export type PlanningInputIssue = {
  id: string;
  message: string;
  target: "roster" | "rules" | "acquisitions" | "timezone";
  confirmation?: { key: string; label: string };
};

/** Stable rule values, not refresh times or the changing candidate catalogue. */
export function manualLineupConfirmation(snapshot: Pick<PlanningSnapshot, "rules" | "context">) {
  return `rso-input:lineup:${JSON.stringify([snapshot.rules.lineupMode,
    Object.entries(snapshot.rules.rosterSlots).sort(([a], [b]) => a.localeCompare(b)), snapshot.context.timeZone])}`;
}

export function rememberInputConfirmation(overrides: ManagerRuleOverrides, key: string): ManagerRuleOverrides {
  const family = key.startsWith("rso-input:") ? key.split(":").slice(0, 2).join(":") + ":" : key;
  const retained = (overrides.confirmedRuleNotes ?? []).filter(note => note !== key && !note.startsWith(family));
  return { ...overrides, confirmedRuleNotes: [...retained.slice(-19), key] };
}

/** Display proof only; never supplies the solver's remaining allowance or budget readiness. */
export function verifiedUnlimitedAcquisitions(rules: LeagueRules, verifiedProviderUnlimited = false): boolean {
  return rules.periods.length
    ? rules.periods.every(period => period.unlimited === true && (period.source === "manager" || period.source === "provider"))
    : verifiedProviderUnlimited;
}

/** Input questions only. The planner still owns legality, budget and forecast admission. */
export function planningInputIssues(snapshot: PlanningSnapshot | null, overrides: ManagerRuleOverrides = {},
  options: { acquisitions?: boolean; retainedProvider?: boolean; verifiedUnlimited?: boolean; knownUnlimited?: boolean } = {}): PlanningInputIssue[] {
  if (!snapshot) return [{ id: "load", message: "Load planning data before selecting a plan.", target: "roster" }];
  if (!snapshot.roster.length) return [{ id: "roster", message: "Add roster players before selecting a plan.", target: "roster" }];
  if (options.retainedProvider) return [{ id: "provider", message: "Refresh provider inputs or continue manually before selecting a plan.", target: "roster" }];
  const { rules, context } = snapshot;
  const issues: PlanningInputIssue[] = [];
  const confirmed = (key: string) => overrides.confirmedRuleNotes?.includes(key) === true;
  const scoring = rules.scoring.mode === "points" ? Object.keys(rules.scoring.weights).length > 0
    && Object.entries(rules.scoring.weights).every(([key, value]) => key.trim() && Number.isFinite(value))
    : rules.scoring.categories.length > 0 && rules.scoring.categories.every(row => row.key.trim());
  if (!scoring) issues.push({ id: "scoring", message: "Enter league scoring before selecting a plan.", target: "rules" });
  if (context.provider === "manual") {
    const key = manualLineupConfirmation(snapshot);
    const slots = Object.entries(rules.rosterSlots).map(([slot, count]) => `${slot} × ${count}`).join(", ");
    if (rules.lineupMode === "unsupported") issues.push({ id: "lineup", target: "rules", message: "Choose a supported lineup mode before selecting a plan." });
    else if (!confirmed(key)) issues.push({ id: "lineup", target: "rules", message: `Check your league: ${rules.lineupMode} lineups; ${slots}; days turn at ${dayTurnText()}.`,
      confirmation: { key, label: "Confirm manual lineup settings" } });
  }
  // Yahoo leagues plan in the browser's time zone (the workspace default) without asking (TJ 2026-12-19); the League &
  // Scoring tab still lets a manager change it.
  if (!options.acquisitions) return issues;
  if (rules.acquisitionTiming === "unknown") issues.push({ id: "timing", target: "acquisitions", message: "Choose when adds take effect so we can plan pickups." });
  const inference = snapshot.evidence[INFERRED_ACQUISITION_TIMING_KEY];
  if (inference?.source === INFERRED_ACQUISITION_TIMING_SOURCE && rules.acquisitionTiming !== "unknown") {
    const key = `rso-input:add-timing:${rules.acquisitionTiming}`;
    // Existing exact-note confirmations remain valid for the same reported inference.
    if (!confirmed(key) && !inference.limitations.some(confirmed)) issues.push({ id: "inferred-timing", target: "acquisitions",
      message: `Yahoo add timing is inferred as ${rules.acquisitionTiming === "same_day" ? "same-day" : "next-day"}. Check it against your league.`,
      confirmation: { key, label: `Confirm ${rules.acquisitionTiming === "same_day" ? "same-day" : "next-day"} adds` } });
  }
  // Name the input still missing in the editor's own words: timing and Adds used per pickup alone leave Adds left blank.
  const costMissing = rules.acquisitionCost === null;
  const allowanceMissing = !rules.periods.some(period => period.remaining !== null && period.source !== "unknown");
  // This changes the question only, never the original budget readiness gate.
  // Without a covering period, the connected caller can supply its already-verified
  // league setting. A mixed or unknown period must not imply an unlimited rule.
  const knownUnlimited = options.knownUnlimited ?? verifiedUnlimitedAcquisitions(rules, options.verifiedUnlimited === true);
  if (costMissing || allowanceMissing) issues.push({ id: "budget", target: "acquisitions", message: knownUnlimited
    ? costMissing ? "Enter Adds used per pickup." : "Your league has no add limit, but adds for these dates aren't confirmed yet."
    : costMissing && allowanceMissing ? "Enter adds used per pickup and how many adds you have left this week."
    : costMissing ? "Enter Adds used per pickup." : "Enter how many adds you have left this week." });
  if (context.provider === "yahoo" && rules.periods.some(period => period.source === "provider" && period.id.startsWith("yahoo-week-"))) {
    const key = `rso-input:weekly-reset:${context.timeZone}`;
    if (!confirmed(key)) issues.push({ id: "weekly-reset", target: "acquisitions", message: `Weekly adds are assumed to reset Monday at ${dayTurnText()}. Check that against your league before selecting an add.`,
      confirmation: { key, label: "Confirm weekly acquisition reset" } });
  }
  return issues;
}
