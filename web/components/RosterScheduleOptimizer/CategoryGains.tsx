import { categoryEvent, categoryFormatter, categoryLabel } from "lib/rosterScheduleOptimizer/categoryFormat";
import { unknownGoaliesBetween, unknownGoaliesIn, type CategoryGuide as Guide } from "lib/rosterScheduleOptimizer/categoryGuidance";
import { swapCategoryBreakdown } from "lib/rosterScheduleOptimizer/planning";
import { IF_MINIMUM_REACHED, gainIsConditional } from "lib/rosterScheduleOptimizer/pointsComparison";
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
      {diagnostics && <p>Totals from the players you can actually start in these dates, after your swaps, scored your league&apos;s way.</p>}
      {known ? <>
        <p>No moves {formatPoints(before)} → with plan {formatPoints(after)}{finite(absoluteDifference) ? ` (${after >= before ? "+" : "−"}${formatPoints(absoluteDifference)}${gainIsConditional(plan, baseline) ? ` ${IF_MINIMUM_REACHED}` : ""})` : ""}</p>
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
      const unsure = known && unknownGoaliesBetween(plan!, baseline!, category).length > 0;
      const change = known ? `No moves ${unit!.value(row.before!)} → with plan ${unit!.value(row.after!)} (${row.delta === 0 ? "no change" : unit!.delta(row.delta!)})` : "";
      const split = known && !row.ratio && finite(row.gain) && finite(row.sacrifice) ? `gained ${format(row.gain)}, lost ${format(row.sacrifice)}` : null;
      return <article className={styles.categoryGain} key={category.key} aria-label={`${label} ${categoryLabel(category.key)} gain`}>
        <strong>{categoryLabel(category.key)} · {category.direction} is better</strong>
        {!row ? <span>Not known yet</span> : !known ? <span>Not known yet{diagnostics && row.reason ? `: ${row.reason}` : ""}</span> : <>
          {opponent ? <span>{change}</span> : <span>{[change, split, "opponent not known"].filter(Boolean).join(" · ")}</span>}
          {opponent && split && <span>{split}</span>}
          {unsure && <span>Uncertain: a goalie&apos;s start chance isn&apos;t known.</span>}
          {diagnostics && row.components && <span>{category.key}: pooled {unit!.value(row.before!)} → {unit!.value(row.after!)} · components {row.components.numerator.key} {signed(row.components.numerator.net)} / {row.components.denominator.key} {signed(row.components.denominator.net)}</span>}
          {opponent && <span>Opponent {unit!.value(after!.opponent!)} · {standing[before!.result]} → {standing[after!.result]}</span>}
        </>}
      </article>;
    })}
    <p>Categories you&apos;re losing come first. These are projected totals, not chances to win; weigh the trade-offs and pick your plan.{!reviewed && " Fill in the missing league rules before acting on this."}</p>
  </details>;
}

const STATES = { chase: "Chase", close: "Close", defend: "Defend", unknown: "Not clear", concede: "Concede" } as const;
const DECIDED = { won: "Won", lost: "Lost", tied: "Tied" } as const;
const ORDER = ["chase", "close", "defend", "unknown", "concede"] as const;
const total = (value: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
const chanceUnknown = (ids: string[], nameOf: (id: string) => string) => ids.length === 1 ? `${nameOf(ids[0])}'s chance of starting isn't known`
  : `Start chances aren't known for ${new Intl.ListFormat("en-US").format(ids.map(nameOf))}`;
/** Why this state, in one line: the evidence, never a chance to win. */
function reasonFor(guide: Guide, nameOf: (id: string) => string): string {
  const unit = categoryFormatter(guide, total), gap = guide.lead === null ? "" : unit.delta(Math.abs(guide.lead)).replace("+", "");
  const swaps = `${guide.checked} swap${guide.checked === 1 ? "" : "s"} checked`;
  const verb = (one: string, many: string) => guide.changing === 1 ? one : many;
  switch (guide.reason) {
    case "final": return "No games or adds are left on either side.";
    case "already_settled": return guide.decided === "won" ? "They have nothing left, and you're already past their total." : "They have nothing left, and your total can't come back down.";
    case "tied": return `Level now. One ${categoryEvent(guide.key)} would change it.`;
    case "one_event": return `${guide.lead! > 0 ? "Ahead" : "Behind"} by ${gap}. One ${categoryEvent(guide.key)} could change it.`;
    case "one_start": return `${guide.lead! > 0 ? "Ahead" : "Behind"} by ${gap}. One ${nameOf(guide.swingPlayerId!)} start could change it.`;
    case "ahead": return `Ahead by ${gap}.${guide.checked ? guide.changing ? ` ${guide.changing} of ${swaps} would lose the lead.` : ` None of the ${swaps} would lose it.` : ""}`;
    case "plan_catches_up": return `Behind by ${gap}. ${guide.changing} of ${swaps} ${verb("catches", "catch")} up.`;
    case "best_case_short": return `Behind by ${gap}. On our projections, even every useful start plus your best adds falls short. Free agents without a projection aren't counted.`;
    case "behind_unproven": return `Behind by ${gap}. ${!guide.checked ? guide.unclear ? `The change isn't known for the ${guide.unclear} swap${guide.unclear === 1 ? "" : "s"} we compared.` : "No swaps checked yet."
      : `None of the ${swaps} catches up, ${guide.unclear ? `and the change isn't known for ${guide.unclear} more` : "but others might"}.`}`;
    case "goalie_minimum": return "You may miss your goalie minimum, which loses the goalie categories.";
    case "goalie_chance_unknown": return `${chanceUnknown(guide.unknownGoalieIds, nameOf)}, so your total isn't either.`;
    case "own_projection_missing": return guide.missingPlayerId ? `${nameOf(guide.missingPlayerId)} has no projection for this.` : "Some of your projections are missing.";
    case "own_banked_missing": return "Your total so far is missing. Add it under Matchup totals.";
    case "own_undefined": return `You have no ${guide.key.startsWith("GOALS_AGAINST") ? "goalie minutes" : "shots"} yet, so there's no ratio.`;
    case "opponent_undefined": return `They have no ${guide.key.startsWith("GOALS_AGAINST") ? "goalie minutes" : "shots"} yet, so there's no ratio.`;
    case "opponent_missing": return "No opponent totals yet.";
    case "opponent_remaining_missing": return "Their rest-of-week total is missing.";
    case "opponent_part_missing": return "Part of their total is missing.";
    default: return "Your lineup can't be compared yet.";
  }
}
/** Matchup guide for category leagues (TJ #344): both totals, what the evidence supports, and a way to rank swaps for one. */
export function CategoryGuide({ guides, plan, provider, focus, onFocus, nameOf }: {
  guides: Guide[];
  /** The selected plan's own totals, when it makes a move. */
  plan?: PlanEvaluation; provider: string; focus: string | null; onFocus: (key: string) => void; nameOf: (id: string) => string;
}) {
  if (!guides.length) return null;
  const without = guides.every(row => row.reason === "opponent_missing" || row.reason === "opponent_remaining_missing" || row.opponent === null && row.state === "unknown")
    ? guides.some(row => row.opponentBanked !== null) ? "remaining" : "all" : null;
  const rows = [...guides].sort((a, b) => Number(!!a.decided) - Number(!!b.decided) || ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return <section className={styles.categoryGuide} aria-label="Category guide">
    <p className={styles.limitation}>{without === null ? "Projected totals if you make no moves. These are not chances to win."
      : `${without === "remaining" ? provider === "yahoo" ? "Yahoo doesn't give your opponent's rest-of-week projection" : "Your opponent's rest-of-week totals are missing" : "There are no opponent totals yet"}, so who's ahead isn't known. Pick a category to work on, or add their totals below.`}</p>
    {rows.map(row => {
      const unit = categoryFormatter(row, total), show = (value: number | null) => value === null ? "—" : unit.value(value);
      const label = categoryLabel(row.key), after = plan?.categoryResults.find(item => item.key === row.key)?.own;
      // The guide says nothing of its own total while a goalie in the no-move lineup is unknown, so these are the plan's.
      const unsure = plan ? unknownGoaliesIn(plan, row.key) : [];
      const own = row.own === null ? null : `Your projected total: ${show(row.own)}.`;
      // Without their projection the one line above explains it, so a row says only what it adds.
      const evidence = without !== null && ["opponent_missing", "opponent_remaining_missing"].includes(row.reason) ? own : reasonFor(row, nameOf);
      return <article key={row.key} className={styles.guideRow} aria-label={`${label} guide`} data-state={row.state}>
        <div className={styles.guideHead}><strong>{label}</strong>
          {without === null && <span className={styles.guideState} data-state={row.decided ? "decided" : row.state}>{row.decided ? DECIDED[row.decided] : STATES[row.state]}</span>}
          <span className={styles.guideScore}>{without === null ? <><b>{show(row.own)}</b> v {show(row.opponent)}</>
            : without === "remaining" ? <><small>So far</small> <b>{show(row.ownBanked)}</b> v {show(row.opponentBanked)}</> : null}</span></div>
        <div className={styles.guideBody}><p>{evidence}{finite(after) && finite(row.own) && <> With your plan: {show(after)}{after === row.own ? "" : ` (${unit.delta(after - row.own)})`}{unsure.length > 0 && `, but that's uncertain: ${chanceUnknown(unsure, nameOf)}`}.</>}</p>
          <button type="button" aria-pressed={focus === row.key} aria-label={`Rank swaps for ${label}`} onClick={() => onFocus(row.key)}>Rank swaps</button></div>
      </article>;
    })}
  </section>;
}
