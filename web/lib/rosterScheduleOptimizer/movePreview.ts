import { planningDay } from "./planningDates";
import { nextDrop, type NextDrop } from "./nextDrop";
import { evaluatePlan } from "./planning";
import type { LeagueRules, PlanEvaluation, PlanIntent, PlanningObjective, PlanningSnapshot, PlanStep } from "./planningTypes";
import { ruledOutGames } from "./ruledOut";

/** What Preview knows beyond the move itself. */
export type PreviewAsk = { /** The moves of the week plan on show, or null. */ weekPlan: PlanStep[] | null;
  /** Moves chosen for these dates, also those already made in the league's app: they tell which player is a pickup. */ chosen: PlanStep[] };

/** The chosen moves that count in these dates. One chosen last week can take effect in this one (a Sunday-night pickup) and
 * stands in last week's plan. */
export const chosenFor = (dates: { startDate: string; endDate: string }, ...plans: Array<{ intent: Pick<PlanIntent, "steps"> } | null | undefined>): PlanStep[] =>
  plans.flatMap(plan => plan?.intent.steps ?? []).filter(step => { const day = planningDay(step.effectiveAt); return day >= dates.startDate && day <= dates.endDate; });

/** Adds left in these dates once the moves are made: those of the period they fall in and of every later one that starts by the
 * last date. Null when that isn't known or nothing limits them. */
export function addsLeftAfter(rules: Pick<LeagueRules, "acquisitionCost" | "periods">, steps: readonly PlanStep[], endDate: string): number | null {
  const adds = steps.filter(step => step.type === "add"), last = Math.max(0, ...adds.map(step => Date.parse(step.at))), cost = rules.acquisitionCost;
  const open = rules.periods.filter(period => Date.parse(period.end) > last && planningDay(period.start) <= endDate);
  if (!cost || !open.length) return null;
  let left = 0;
  for (const period of open) {
    if (period.unlimited || typeof period.remaining !== "number") return null;
    left += Math.max(0, Math.floor(period.remaining / cost) - adds.filter(step => Date.parse(step.at) >= Date.parse(period.start) && Date.parse(step.at) < Date.parse(period.end)).length);
  }
  return left;
}

/** Who would be dropped next, once the previewed moves are made. It names somebody and nothing more: no step, no plan. */
export const nextAfter = (snapshot: PlanningSnapshot, intent: PlanIntent, objective: PlanningObjective, steps: PlanStep[], ask: PreviewAsk, /** The league's own add periods. */ rules = snapshot.rules): NextDrop =>
  nextWithin(snapshot, intent, evaluatePlan(snapshot, intent, objective, steps, false), ask, rules);
/** The same for a plan that is worked out already, such as the chosen moves. */
export function nextWithin(snapshot: PlanningSnapshot, intent: PlanIntent, evaluation: PlanEvaluation, { weekPlan, chosen }: PreviewAsk, rules = snapshot.rules): NextDrop {
  const out = ruledOutGames(snapshot);
  return nextDrop({ snapshot, intent, evaluation, weekPlan, chosen,
    addsLeft: addsLeftAfter(rules, evaluation.steps, snapshot.context.endDate), misses: (playerId, gameId) => out.has(`${playerId}:${gameId}`) });
}
