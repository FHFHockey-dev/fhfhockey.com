import { categoryFormatter } from "lib/rosterScheduleOptimizer/categoryFormat";
import { swapCategoryBreakdown } from "lib/rosterScheduleOptimizer/planning";
import type { LeagueRules, PlanEvaluation, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import styles from "./RosterScheduleOptimizer.module.scss";

type Props = {
  baseline?: PlanEvaluation;
  plan?: PlanEvaluation;
  scoring: LeagueRules["scoring"];
  label: string;
  reviewed: boolean;
  /** Needed for the whole-swap gain/sacrifice breakdown; without it category changes stay unavailable. */
  snapshot?: PlanningSnapshot | null;
};
const finite = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const format = (value: number) => new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 }).format(value);
const formatPoints = (value: number) => new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5,
  notation: value !== 0 && (Math.abs(value) < 0.001 || Math.abs(value) >= 1e6) ? "scientific" : "standard" }).format(value);

const signed = (value: number) => `${value > 0 ? "+" : ""}${format(value)}`;
const standing = { win: "winning", loss: "losing", tie: "tied", unknown: "not known" } as const;

export default function CategoryGains({ baseline, plan, scoring, label, reviewed, snapshot }: Props) {
  const comparable = baseline?.legal && plan?.legal && baseline.budgetVerified && plan.budgetVerified
    && baseline.comparisonEligible === true && plan.comparisonEligible === true
    && !!baseline.forecastManifestId && baseline.forecastManifestId === plan.forecastManifestId;
  if (scoring.mode === "points") {
    const before = baseline?.projectedValue, after = plan?.projectedValue;
    const known = comparable && finite(before) && finite(after);
    const denominator = known ? Math.max(Math.abs(before), Math.abs(after)) : 0;
    // Normalize before comparing. Subtract the threshold from the larger
    // normalized operand so the exact 95/100 display boundary stays inclusive.
    const similar = known && (denominator === 0
      || Math.min(before / denominator, after / denominator) >= Math.max(before / denominator, after / denominator) - 0.05);
    const absoluteDifference = known ? Math.abs(after - before) : null;
    // Plain words for fans (TJ 2026-12-06); the method notes stay for development only.
    const diagnostics = process.env.NODE_ENV !== "production";
    return <details className={styles.settings}>
      <summary>{label}: points vs. no moves</summary>
      {diagnostics && <p>Actual startable plan totals over this date range, including displaced roster contributions and league scoring.</p>}
      {known ? <>
        <p>No moves {formatPoints(before)} → with plan {formatPoints(after)}{finite(absoluteDifference) ? ` (${after >= before ? "+" : "−"}${formatPoints(absoluteDifference)})` : ""}</p>
        {similar && <p>About the same (within 5%)</p>}
        {!reviewed && <p>Fill in the missing league rules before acting on this.</p>}
        {diagnostics && <p>Five percent uses the larger absolute plan total; two supported zero totals are equal. This is not a confidence interval or an automatic decision.</p>}
      </> : <p>Can&apos;t compare points yet: some projections or league rules are missing.</p>}
    </details>;
  }
  // The planner's own values, split into gains and sacrifices (R8). Null when the plans can't be compared at all.
  const rows = snapshot && baseline && plan ? swapCategoryBreakdown(snapshot, baseline, plan) : null;
  // Plain words for fans (TJ 2026-12-06); method notes, raw reasons and ratio components stay for development only.
  const diagnostics = process.env.NODE_ENV !== "production";
  return <details className={styles.settings}>
    <summary>{label}: categories vs. no moves</summary>
    <p>Compared with making no moves: gained is what added players bring on days they start; lost is what dropped or benched players no longer bring.</p>
    {diagnostics && <p>Starting assignments after acquisition timing, locks and eligibility checks. Ratios use each full lineup&apos;s numerator and denominator.</p>}
    {!rows && <p>{baseline?.legal === false
      ? baseline.limitations.some(text => text.startsWith("Locked assignment for"))
        ? "Can't compare categories: your lineup locks don't work without moves."
        : "Can't compare categories: making no moves breaks a league or roster rule."
      : "Can't compare categories yet: some projections or league rules are missing."}</p>}
    {[...scoring.categories].sort((a, b) => {
      const losing = (key: string) => rows && baseline?.categoryResults.find(row => row.key === key)?.result === "loss" ? 1 : 0;
      return losing(b.key) - losing(a.key);
    }).map(category => {
      const row = rows?.find(item => item.key === category.key);
      const before = baseline?.categoryResults.find(item => item.key === category.key);
      const after = plan?.categoryResults.find(item => item.key === category.key);
      const known = row?.coverage === "known" && finite(row.before) && finite(row.after) && finite(row.delta);
      const opponent = known && finite(row.opponent) && before?.opponent === after?.opponent && before?.result !== "unknown" && after?.result !== "unknown";
      const unit = row && categoryFormatter(row, format);
      const change = known ? `No moves ${unit!.value(row.before!)} → with plan ${unit!.value(row.after!)} (${row.delta === 0 ? "no change" : unit!.delta(row.delta!)})` : "";
      const split = known && !row.ratio && finite(row.gain) && finite(row.sacrifice) ? `gained ${format(row.gain)}, lost ${format(row.sacrifice)}` : null;
      return <article className={styles.categoryGain} key={category.key} aria-label={`${label} ${category.key} gain`}>
        <strong>{category.key} · {category.direction} is better</strong>
        {!row ? <span>Not known yet</span> : !known ? <span>Not known yet{diagnostics && row.reason ? `: ${row.reason}` : ""}</span> : <>
          {opponent ? <span>{change}</span> : <span>{[change, split, "opponent not known"].filter(Boolean).join(" · ")}</span>}
          {opponent && split && <span>{split}</span>}
          {diagnostics && row.components && <span>{category.key}: pooled {unit!.value(row.before!)} → {unit!.value(row.after!)} · components {row.components.numerator.key} {signed(row.components.numerator.net)} / {row.components.denominator.key} {signed(row.components.denominator.net)}</span>}
          {opponent && <span>Opponent {unit!.value(after!.opponent!)} · {standing[before!.result]} → {standing[after!.result]}</span>}
        </>}
      </article>;
    })}
    <p>Categories you&apos;re losing come first. These are projected totals, not chances to win; weigh the trade-offs and pick your plan.{!reviewed && " Fill in the missing league rules before acting on this."}</p>
  </details>;
}
