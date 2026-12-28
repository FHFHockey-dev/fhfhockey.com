import type { NetStarts } from "./startCounts";
import type { PlanEvaluation, PlanningAssignment, PlanningSnapshot } from "./planningTypes";

const finite = (value: number | null | undefined): value is number => value !== null && value !== undefined && Number.isFinite(value);

/** Ratio categories (those with a denominator) in which `plan` is worse than `reference`, or unknown in either; exact,
 * direction-aware and with no materiality threshold (decision 51): more starts never outrank them. */
export function ratioCategoriesWorse(snapshot: Pick<PlanningSnapshot, "rules">, plan: Pick<PlanEvaluation, "categoryResults">,
  reference: Pick<PlanEvaluation, "categoryResults">): string[] {
  return snapshot.rules.scoring.categories.filter(category => category.denominator).flatMap(category => {
    const own = plan.categoryResults.find(row => row.key === category.key)?.own, base = reference.categoryResults.find(row => row.key === category.key)?.own;
    return !finite(own) || !finite(base) || (own - base) * (category.direction === "higher" ? 1 : -1) < 0 ? [category.key] : [];
  });
}
const same = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((key, index) => key === right[index]);
/** Only in a points league that takes every goalie point away below a minimum (V-08): whether a plan keeps them, loses them
 * (its totals leave them out then), or its progress isn't known; the goalie points already banked; and the games its goalies have
 * left, whether they start or sit. */
export type WithGoaliePoints = { goaliePoints?: { state: "kept" | "lost" | "unknown"; banked: number; plays: Array<{ playerId: string; gameId: string; date: string }> } };
export const goaliePointsOf = (evaluation: PlanEvaluation) => (evaluation as PlanEvaluation & WithGoaliePoints).goaliePoints;
const inGoal = (row: PlanningAssignment) => row.slotId.startsWith("G#");
/** V-08 and V-09 (TJ, Dec 28, 2026): in a league that takes every goalie point away below a minimum, and while the progress
 * isn't known, a difference that rests on goalie points holds only if the minimum is reached. It is shown with these words and
 * never ranked among confirmed gains. It is confirmed only where it is the same for every number of starts so far: each plan's
 * goalie points are certain by themselves, or both plans have the same goalie games left and start the same ones. A goalie who
 * sits counts too, since he may be the one who reaches the minimum. `on`: only the games of one day; one on which neither plan
 * has a goalie game doesn't depend on it. */
export const IF_MINIMUM_REACHED = "if you reach your goalie minimum";
export function gainIsConditional(plan: PlanEvaluation, baseline: PlanEvaluation, on: (row: Pick<PlanningAssignment, "date" | "gameId">) => boolean = () => true): boolean {
  const both = [plan, baseline].map(goaliePointsOf);
  if (both.every(mine => mine?.state !== "unknown")) return false;
  const left = both.map(mine => mine?.plays ?? []), keys = (rows: Array<{ playerId: string; gameId: string }>) => rows.map(row => `${row.playerId}:${row.gameId}`).sort();
  if (same(keys(left[0]), keys(left[1])) && same(keys(plan.assignments.filter(inGoal)), keys(baseline.assignments.filter(inGoal)))) return false;
  return left.flat().some(on);
}
/** What a plan changes in points on some of its games, as the whole difference counts them: a goalie's points are nothing in
 * a plan that loses them, also where both plans start him. `unpriced`: what a game without a projection counts as. */
export function pointsDeltaOn(plan: PlanEvaluation, baseline: PlanEvaluation, on: (row: PlanningAssignment) => boolean, points: (playerId: string, gameId: string) => number | null, unpriced: 0 | null = null): number | null {
  const lost = [plan, baseline].map(evaluation => goaliePointsOf(evaluation)?.state === "lost");
  let sum = 0;
  for (const [side, rows, others] of [[0, plan.assignments, baseline.assignments], [1, baseline.assignments, plan.assignments]] as const) for (const row of rows) {
    const goalie = inGoal(row);
    if (!on(row) || !(goalie && lost[0] !== lost[1]) && others.some(other => other.playerId === row.playerId && other.gameId === row.gameId)) continue;
    const value = goalie && lost[side] ? 0 : points(row.playerId, row.gameId) ?? unpriced;
    if (value === null) return null;
    sum += side ? -value : value;
  }
  return sum;
}
/** The points difference between two evaluations of one snapshot, or null when it isn't known. Both fully priced: the
 * difference of totals. Otherwise the difference of supported points, only while the same roster players lack a projection
 * (TJ, 2026-11-12; #334, #336): adding or dropping one leaves the comparison unavailable. When a plan changes which of
 * those players' games start, the difference is still of supported points alone; `unknownStartChanges` names them, and
 * every surface that shows the number says it is partial. Goalie points a missed minimum takes away count in neither total;
 * while that isn't known they count in both, and `gainIsConditional` says so (V-08). */
export function comparablePointsDelta(plan: PlanEvaluation, baseline: PlanEvaluation): number | null {
  if (plan.comparisonEligible && baseline.comparisonEligible && finite(plan.projectedValue) && finite(baseline.projectedValue))
    return plan.projectedValue - baseline.projectedValue;
  const a = plan.knownComparison, b = baseline.knownComparison;
  if (!a || !b || !same(a.unknownPlayerIds, b.unknownPlayerIds)) return null;
  const delta = a.knownValue - b.knownValue;
  return finite(delta) ? delta : null;
}
/** The players without a projection whose starts differ between two evaluations: what a partial comparison depends on. */
export function unknownStartChanges(plan: PlanEvaluation, baseline: PlanEvaluation): string[] {
  const a = plan.knownComparison?.unknownActive ?? [], b = baseline.knownComparison?.unknownActive ?? [];
  return [...new Set([...a.filter(key => !b.includes(key)), ...b.filter(key => !a.includes(key))].map(key => key.slice(0, key.lastIndexOf(":"))))].sort();
}
/** The players a known points net leaves out; empty when it is complete, or not known at all. */
export const partialNet = (plan: PlanEvaluation, baseline: PlanEvaluation) => comparablePointsDelta(plan, baseline) === null ? [] : unknownStartChanges(plan, baseline);

/** Whether every game in both points totals has a projection. Only then may starts settle a level total (TJ #336). */
export const totalsComplete = (plan: PlanEvaluation, baseline: PlanEvaluation) => plan.comparisonEligible === true && baseline.comparisonEligible === true;

/** What the manager asked the lineup to do: Best projected points, or Most starts. */
export type LineupGoal = "points" | "games";
export type HoldVerdict = "better" | "same" | "worse" | "unknown";
/** A plan against holding the roster on the selected goal (TJ #308, 2026-12-21), from its net active games and projected
 * points. The goal's own measure decides; the other only breaks an exact tie, and never makes a tie on starts a gain:
 * under Most starts, the same starts with more points is still Hold (blueprint D7 follow-up, 2026-12-21). A goal measure that isn't known is
 * "unknown": never zero, a gain or a loss. So is a level points total with a projection missing from either side
 * (`complete` false): the cards call those points partial, and more or fewer starts can't settle them (TJ #336). Every surface reads this one verdict, so a net-losing plan can't be a
 * recommendation on one of them and a loss on another. */
export function againstHold(goal: LineupGoal, starts: number | null | Pick<NetStarts, "value" | "range">, netPoints: number | null, complete: boolean): HoldVerdict {
  // While a goalie's chance is unknown, starts are a gain or a loss only when every possible chance says so (TJ #434).
  const range = typeof starts === "object" ? starts?.range : undefined, uncertain = !!range && range[0] <= 1e-9 && range[1] >= -1e-9 && range[1] - range[0] > 1e-9;
  const netGames = typeof starts === "object" ? starts && (range && !uncertain ? range[0] > 1e-9 ? range[0] : range[1] : starts.value) : starts;
  if (uncertain && (goal === "games" || finite(netPoints) && Math.abs(netPoints) <= 1e-9)) return "unknown";
  const [primary, tieBreak] = goal === "points" ? [netPoints, netGames] : [netGames, netPoints];
  if (!finite(primary)) return "unknown";
  const decisive = Math.abs(primary) > 1e-9 ? primary : finite(tieBreak) && Math.abs(tieBreak) > 1e-9 ? tieBreak : 0;
  if (goal === "games" && Math.abs(primary) <= 1e-9 && decisive > 0) return "same";
  if (goal === "points" && !complete && Math.abs(primary) <= 1e-9 && decisive) return "unknown";
  return decisive > 0 ? "better" : decisive < 0 ? "worse" : "same";
}
