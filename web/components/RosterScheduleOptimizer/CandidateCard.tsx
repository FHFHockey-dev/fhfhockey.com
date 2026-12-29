import { useMemo, useState, type ReactNode } from "react";
import { ownershipBrokeTie, type CandidateComparison, type CandidateDiagnostic, type CandidatePlan } from "lib/rosterScheduleOptimizer/candidatePlanMetrics";
import { categoryUncertain } from "lib/rosterScheduleOptimizer/categoryGuidance";
import { categoryFormatter, categoryLabel } from "lib/rosterScheduleOptimizer/categoryFormat";
import { gamesMissed, missedSummary, ruledOutText } from "lib/rosterScheduleOptimizer/ruledOut";
import { OWNERSHIP_TIE_NOTE, injuryDisplay, notCountedText, ownershipLabel, retentionCaution, retentionCautionText } from "lib/rosterScheduleOptimizer/retention";
import type { GameForecastPoints, InjuredOutWeek, PlayerRangeProjection } from "lib/rosterScheduleOptimizer/planning";
import { IF_MINIMUM_REACHED, againstHold, type HoldVerdict, type LineupGoal } from "lib/rosterScheduleOptimizer/pointsComparison";
import { datesBetween } from "lib/rosterScheduleOptimizer/planningDates";
import { goalieStartsText, signedStarts, type NetStarts } from "lib/rosterScheduleOptimizer/startCounts";
import ForecastPoints from "./ForecastPoints";
import type { PlanningPlayer, PlanningSnapshot, PlanStep, ScoringCategory } from "lib/rosterScheduleOptimizer/planningTypes";
import type { CanonicalSchedule } from "./canonicalSchedule";
import Image from "next/image";
import { moveName } from "./planGrid";
import styles from "./CandidateCard.module.scss";

const number1 = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(1);
const signed = (value: number) => `${value > 0 ? "+" : ""}${Number.isInteger(value) ? value : value.toFixed(1)}`;
const games = (value: number, starts?: NetStarts): string => starts ? startsParts(starts) : `${signed(value)} active game${Math.abs(value) === 1 ? "" : "s"}`;
/** Whole skater games and projected goalie starts, each with its own label (TJ #342). */
const startsParts = ({ skaterGames, goalieStarts, unknownPlayerIds }: NetStarts): string => [
  ...(skaterGames !== 0 ? [games(skaterGames)] : []),
  ...(goalieStarts !== 0 ? [`${signedStarts(goalieStarts)} ${goalieStartsText(goalieStarts).replace(/^(under )?-?[\d.,]+ /, "")}`] : []),
  ...(unknownPlayerIds.length ? ["a goalie start chance not known"] : [])].join(", ");
const ACQUIRABLE = ["free_agent", "manager_available", "waivers"];
const short = (value: number) => new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 }).format(value);
/** W12: the whole swap's per-category change; ratios are pooled (no "(pooled)" tag for fans), so they carry no per-player gain or sacrifice. */
const categoryChange = (row: NonNullable<CandidatePlan["categoryBreakdown"]>[number]) => row.coverage !== "known" || row.delta === null ? `${categoryLabel(row.key)} not known yet`
  : row.ratio ? `${categoryLabel(row.key)} ${categoryFormatter(row, short).delta(row.delta)}`
    : `${categoryLabel(row.key)} ${row.delta > 0 ? "+" : ""}${short(row.delta)} (+${short(row.gain ?? 0)} / −${short(row.sacrifice ?? 0)})`;

const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const SKATER_BOX: Array<[string, string]> = [["GOALS", "G"], ["ASSISTS", "A"], ["POINTS", "PTS"], ["SHOTS_ON_GOAL", "SOG"], ["PP_POINTS", "PPP"], ["HITS", "HIT"], ["BLOCKED_SHOTS", "BLK"]];
const GOALIE_BOX: Array<[string, string]> = [["WINS_GOALIE", "W"], ["GOALS_AGAINST_GOALIE", "GA"], ["SAVES_GOALIE", "SV"]];
/** Last-5 box-score totals; a key absent from `stats` summed to 0, a null is unknown. Goalie SV% is pooled saves over shots. */
function boxScore(player: PlanningPlayer): Array<[string, string]> | null {
  const recent = player.lastFive;
  if (!recent?.games) return null;
  const value = (key: string) => recent.stats[key] === undefined ? 0 : recent.stats[key];
  const items = (player.playerClass === "goalie" ? GOALIE_BOX : SKATER_BOX).map(([key, label]): [string, string] => [label, value(key)?.toString() ?? "—"]);
  if (player.playerClass === "goalie") {
    const saves = value("SAVES_GOALIE"), shots = value("SHOTS_AGAINST_GOALIE");
    items.push(["SV%", saves !== null && shots ? (saves / shots).toFixed(3).replace(/^0/, "") : "—"]);
  }
  return items;
}

const fewerPoints = (value: number) => value < 0.05 ? "slightly fewer projected points" : `${number1(value)} fewer projected points`;
const fewerGames = (value: number, starts?: NetStarts) => starts ? `fewer starts (${startsParts(starts)})` : `${number1(value)} fewer active game${value === 1 ? "" : "s"}`;
/** Why a swap that loses to holding on the goal is shown for reference only (TJ #308). */
function lossFor(goal: LineupGoal, agp: number, pts: number | null, starts?: NetStarts): string {
  const points = pts ?? 0;
  if (goal === "points") return Math.abs(points) <= 1e-9 ? `No gain: same projected points as holding, ${fewerGames(-agp, starts)}`
    : `No gain: ${fewerPoints(-points)} than holding${agp > 0 ? ` (${games(agp, starts)})` : ""}`;
  return agp === 0 ? `No gain: same active games as holding, ${fewerPoints(-points)}`
    : `No gain: ${fewerGames(-agp, starts)} than holding${points > 0 ? ` (${signed(points)} projected points)` : ""}`;
}
/** When the swap's own add takes effect, in league time; only for a league whose add timing is known (TJ #309). */
function effectiveText(plan: CandidatePlan, player: PlanningPlayer, snapshot: PlanningSnapshot | null): string | null {
  const add = plan.steps.find(step => step.type === "add" && step.playerId === player.id), timing = snapshot?.rules?.acquisitionTiming;
  if (!add || !snapshot || !timing || !Number.isFinite(Date.parse(add.effectiveAt))) return null;
  if (timing === "unknown") return "When this add takes effect isn't confirmed";
  const when = new Date(add.effectiveAt).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: snapshot.context.timeZone });
  return player.availability === "waivers" ? `Effective ${when} if the claim goes through` : `Effective ${when}`;
}
const UNKNOWN_START = "a goalie's start chance isn't known, so holding could be better";
/** One plain-language reason built only from the compared numbers. */
function reasonFor(plan: CandidatePlan, categories: boolean, drops: number, goal: LineupGoal, verdict: HoldVerdict): string {
  const agp = plan.netAGP, pts = categories ? null : plan.netPoints;
  if (verdict === "worse") return lossFor(goal, agp ?? 0, pts, plan.starts);
  // Unknown is said, never read as "no gain" (TJ #331). Category leagues have no points net to be unknown.
  if (agp === null) return pts === null ? categories ? "Active games can't be compared yet" : "Active games and points can't be compared yet"
    : `${signed(pts)} projected points; active games unknown`;
  if (!categories && pts === null) return `${agp === 0 ? "Same active games as holding" : agp > 0 ? games(agp, plan.starts) : `${fewerGames(-agp, plan.starts)} than holding`}; points unknown`;
  if (verdict === "unknown" && plan.starts?.range) return `Uncertain: ${games(agp, { ...plan.starts, unknownPlayerIds: [] }) || "no change"} from known start chances, but ${UNKNOWN_START}`;
  if (verdict === "unknown" && pts !== null) return `${agp > 0 ? games(agp, plan.starts) : `${fewerGames(-agp, plan.starts)} than holding`}; level on known points, but some projections are missing`;
  if (agp <= 0 && (pts === null || pts <= 0)) return plan.starts?.unknownPlayerIds.length ? "No known gain: a goalie's start chance isn't known" : "No gain this week";
  if (agp === 0 && pts !== null && pts > 0) return goal === "games" ? `Same starts, ${signed(pts)} pts` : "Same games, more points";
  const parts = [games(agp, plan.starts)];
  if (pts !== null) parts.push(`${signed(pts)} projected points`);
  return drops === 0 && agp > 0 && pts === null ? `Fills empty days · ${parts[0]}` : parts.join(", ");
}

export default function CandidateCard({ player, rank, plan, comparison, diagnostic, evaluationState = "completed", snapshot, categories, excluded,
  select, add, selectPlan, tryPlan, trying = false, chosen = false, canSelectPlan, selectPlanReasonId, actionsExpired, manual, markAvailable, compare, calendar, upcomingGames, goalieBoost, players, injuredWeek, projection, pointsPartial = false, pointsWithout = null, emphasis = "points", goal = emphasis, weekPlan, focus = null, holdUnknown = false,
  nameOf = id => (players ?? snapshot?.players)?.find(row => row.id === id)?.name ?? id }: {
  player: PlanningPlayer; rank: number | null; calendar?: CanonicalSchedule; upcomingGames?: number | null; plan?: CandidatePlan; comparison?: CandidateComparison;
  snapshot: PlanningSnapshot | null; categories: boolean; excluded: boolean;
  /** Retained for callers; per-card plan detail is no longer rendered. */
  details?: (plan: CandidatePlan) => ReactNode;
  diagnostic?: CandidateDiagnostic; evaluationState?: "no_snapshot" | "loading" | "error" | "completed";
  select: (id: string) => void; add: (player: PlanningPlayer) => void;
  selectPlan?: (steps: PlanStep[]) => void;
  /** Shows the swap in the week without choosing it (TJ #497); `canUse` is whether this card lets it be chosen. */
  tryPlan?: (steps: PlanStep[], canUse: boolean) => void; trying?: boolean; /** This very move is among the chosen ones. */ chosen?: boolean; canSelectPlan?: boolean; selectPlanReasonId?: string; actionsExpired?: boolean; manual: boolean; markAvailable: (player: PlanningPlayer) => void;
  compare?: (id: string) => void; nameOf?: (id: string) => string; goalieBoost?: boolean;
  /** The list's sort (TJ 2026-12-06): its metric reads larger, Net AGP for starts, Net Pts (else projected FP) for points. */
  emphasis?: "points" | "games";
  /** The lineup goal a swap is judged on against holding (TJ #308); the list's sort never changes it. */
  goal?: LineupGoal;
  /** The suggested week plan's moves: a card says when that plan does or doesn't use the player. */
  weekPlan?: PlanStep[];
  /** The category this list is ranked for (TJ #344): the card leads with its change and says what it costs. */
  focus?: Pick<ScoringCategory, "key" | "direction" | "numerator" | "denominator"> | null;
  /** A goalie in the no-move lineup has an unknown start chance: his games still move a pooled SV% or GAA. */
  holdUnknown?: boolean;
  /** Player pool used to describe dropped players; falls back to the snapshot. */
  players?: PlanningPlayer[];
  /** His week when the provider lists him Out: shown greyed, never counted. */
  injuredWeek?: InjuredOutWeek | null;
  projection?: PlayerRangeProjection;
  /** Net Pts is counted on the projected part of the lineup only: some roster games have no projection (decision 132.1). */
  pointsPartial?: boolean;
  /** "without goalie losses": a scored stat every points figure leaves out, because nothing projects it. */
  pointsWithout?: string | null;
}) {
  const tieNote = plan && comparison ? ownershipBrokeTie(comparison.plans, plan, categories ? "games" : goal) : false;
  // TJ 2026-11-16: an Out free agent's week shows greyed and "not counted" (read from the display snapshot).
  const injury = injuryDisplay(player);
  const conditionalPoints = injury === "out" ? [] : (projection?.games ?? []).flatMap(({ points }) => {
    const value = points.ifDresses ?? points.ifStarts;
    return points.expected === null && value != null ? [value] : [];
  });
  const injuredText = injury === "out" ? injuredWeek ? notCountedText(player, injuredWeek, "week")
    : `Injured · not counted while he's listed ${player.injury!.label || player.injury!.status}.` : null;
  const missed = snapshot && injury !== "out" ? gamesMissed(snapshot, player) : [];
  const drops = plan?.steps.flatMap(step => step.dropPlayerId ? [step.dropPlayerId] : []) ?? [];
  const reserves = plan?.steps.filter(step => step.type === "reserve") ?? [];
  const judged = categories ? "games" : goal, verdict = plan ? againstHold(judged, plan.starts ?? plan.netAGP, categories ? null : plan.netPoints, !plan.pointsIncomplete) : "unknown";
  const gain = verdict === "better";
  // An add that drops nobody and is known to add games may still be chosen while its points are unknown; it is not a gain.
  const unknownAdd = plan && verdict === "unknown" && plan.dropped.length === 0 && plan.netAGP !== null && plan.netAGP > 0;
  // A swap whose starts gain turns on an unknown start chance isn't recommended, but the manager can still choose it (TJ #434).
  const uncertainStart = plan && verdict === "unknown" && Boolean(plan.starts?.range) && (judged === "games" || plan.netPoints !== null);
  // Same starts as holding: a verified category swap is the manager's tradeoff only if some category improves.
  const categoryChoice = plan?.categoryComparisonVerified === true && verdict !== "worse" && (gain || !plan.categoryBreakdown
    || plan.categoryBreakdown.some(row => row.delta === null || row.delta * (row.direction === "higher" ? 1 : -1) > 0));
  // Under Most starts, the same starts with more points is listed, not recommended; the manager may still pick it.
  const sameStarts = plan && verdict === "same" && judged === "games" && plan.netPoints !== null && plan.netPoints > 1e-9;
  const focusRow = focus ? plan?.categoryBreakdown?.find(row => row.key === focus.key && row.coverage === "known") : undefined;
  const focusLabel = focus && categoryLabel(focus.key);
  // The manager chose this category: a known improvement in it may be used, even with fewer starts or no opponent total.
  // While a goalie's start chance is unknown it isn't a sure gain, but the manager can still choose it (TJ #434).
  const focusUncertain = !!plan && !!focus && categoryUncertain(plan, focus, holdUnknown);
  const focusBetter = !!focus && focusRow?.delta != null && focusRow.delta * (focus.direction === "higher" ? 1 : -1) > 1e-9, focusGain = focusBetter && !focusUncertain;
  const focusReason = !plan || !focus ? null : focusRow?.delta == null ? focusUncertain ? `Uncertain: the change for ${focusLabel} isn't known, because a goalie's start chance isn't.` : `Change for ${focusLabel} isn't known yet`
    : `${focusUncertain ? "Uncertain: " : focusGain ? "" : "No gain: "}${categoryFormatter(focusRow, short).delta(focusRow.delta)} for ${focusLabel}${focusUncertain ? `, but ${focusBetter ? UNKNOWN_START : "a goalie's start chance isn't known"}` : ""}${plan.netAGP === null ? "; change in starts unknown"
      : plan.starts ? `. Starts: ${startsParts(plan.starts) || "no change"}` : plan.netAGP < 0 ? `. Costs you ${number1(-plan.netAGP)} start${plan.netAGP === -1 ? "" : "s"}` : plan.netAGP > 0 ? `, and adds ${number1(plan.netAGP)} start${plan.netAGP === 1 ? "" : "s"}` : ", same number of starts"}${plan.uncountedPlayerIds?.length && plan.netAGP !== null ? " (partial)" : ""}`;
  const inWeekPlan = plan && weekPlan?.length ? weekPlan.some(step => step.type === "add" && step.playerId === player.id) : null;
  const effective = plan && injuryDisplay(player) !== "out" ? effectiveText(plan, player, snapshot) : null;
  // An Out player's swap is never the recommendation, in points or categories (TJ, 2026-11-16).
  const selectionAvailable = plan && injuryDisplay(player) !== "out" && plan.netAGP !== null && (categories ? focus ? focusBetter : categoryChoice
    : (gain || sameStarts) && (plan.dropped.length === 0 || plan.netPoints !== null || judged === "games") || unknownAdd || uncertainStart) && plan.budgetVerified !== false;
  // F-24: ranked under an unknown add allowance; the swap is shown but can't be used until the league's adds are set.
  const allowanceReasonId = canSelectPlan && plan?.budgetVerified === false ? `rso-allowance-${player.id}` : undefined;
  const lossReasonId = (focus ? !!plan && !focusBetter : verdict === "worse") && injury !== "out" ? `rso-no-gain-${player.id}` : undefined;
  const [showAllDays, setShowAllDays] = useState(false);
  const start = snapshot?.context?.startDate, end = snapshot?.context?.endDate;
  const dates = useMemo(() => start && end ? datesBetween(start, end) : [], [start, end]);
  const canonicalKnown = calendar?.complete && Number.isSafeInteger(player.nhlTeamId) && upcomingGames != null;
  const unknown = !canonicalKnown && (snapshot?.evidence.schedule?.completeness !== "complete" || !player.teamAbbreviation);
  const scheduleUnknown = unknown && !(projection?.games ?? []).some(({ game }) => dates.includes(game.date));
  const positions = (row: PlanningPlayer) => row.eligiblePositions.join("/") || "—";
  const badge = player.availability === "waivers" ? "Waivers" : ["free_agent", "manager_available"].includes(player.availability) ? "FA" : null;
  const form = player.form?.label.toLowerCase();
  const formChip = form?.includes("hot") ? "Hot" : form?.includes("cold") ? "Cold" : null;
  const deployment = player.deployment;
  const linesAsOf = deployment && `Lines as of ${dayLabel(deployment.asOf)}${deployment.stale ? " · may be out of date" : ""}`;
  const lastFive = boxScore(player), games = player.lastFive?.games ?? 0;
  // Unknown reads "unknown" and a known-part total reads "partial", never a verified gain (TJ 2026-11-23).
  // One metric shows on the card: the one that ranks it (TJ 2026-12-06). Net Pts when the points sort ranks it, Net AGP
  // for any other plan, the projection when there is no plan. The others stay for screen readers and show in the detail.
  // With no plan, "By more starts" (always, in a category league) shows the upcoming-games count that orders those cards (TJ 2026-12-19).
  const startsKnown = !plan && upcomingGames != null;
  // Blueprint D4 replaces that for a plan: both nets show, the lineup goal's larger.
  const shown = plan ? judged
    : (emphasis === "games" || categories) && startsKnown ? "starts" : "projection";
  const number = (label: string, value: number | null | undefined, partial = false) => <span data-metric={label === "Net AGP" ? "games" : "points"} data-shown data-lead={!focus && shown === (label === "Net AGP" ? "games" : "points") || undefined}>
    <strong data-unknown={value == null || undefined} data-sign={value == null ? undefined : value > 0 ? "positive" : value < 0 ? "negative" : "zero"}
      title={value == null ? label === "Net AGP" ? "Your roster, schedule or league rules are incomplete, so active games can't be compared" : "Not enough projection data yet" : partial ? label === "Net AGP" ? `Leaves out ${plan!.uncountedPlayerIds!.map(nameOf).join(", ")}: NHL team not confirmed` : plan?.partialPlayerIds?.length ? `Projected points only. This swap also changes games for ${plan.partialPlayerIds.map(nameOf).join(", ")}, who ${plan.partialPlayerIds.length === 1 ? "has" : "have"} no projection` : pointsWithout ? `Projected points ${pointsWithout}` : "Counted on projected players only; some of your roster's games have no projection" : undefined}>{value == null ? "unknown" : signed(value)}</strong>
    <small>{label.startsWith("Net ") ? <><span className={styles.srOnly}>Net </span>{label.slice(4)}</> : label}{partial && value != null && <em className={styles.partial}> partial</em>}</small>
    {value != null && label !== "Net AGP" && plan?.conditional && <small className={styles.ifReached}> {IF_MINIMUM_REACHED}</small>}
  </span>;
  const textActions = (!(plan && selectPlan) && ACQUIRABLE.includes(player.availability))
    || (!plan && evaluationState === "completed" && diagnostic?.status === "not_selected" && Boolean(compare))
    || (manual && player.availability === "unknown");
  return <article className={styles.card} data-ranked={rank !== null} data-gain={Boolean(focus ? focusGain : gain)} data-injured={Boolean(player.injury)} data-injury={injury ?? undefined} data-form={formChip?.toLowerCase()} data-rso-candidate-id={player.id} aria-label={`${player.name} compared acquisition`}>
    {rank !== null && <span className={styles.rank} aria-label={`Result ${rank}`}>{rank}</span>}
    <div className={styles.body}>
      <div className={styles.top}>
        <div className={styles.moves}>
          {/* Name alone on the first line, team · position and every chip on the second (TJ 2026-12-06); ADD shows only
              when a DROP row pairs with it, since every card here is an add. */}
          <div className={styles.move}>{drops.length > 0 && <span className={styles.add}>ADD</span>}
            <button className={styles.name} aria-label={`${player.name}, ${player.teamAbbreviation ?? "Team unknown"}, ${player.eligiblePositions.join("/") || "Eligibility unknown"}`} onClick={() => select(player.id)}>{player.name}</button>
            {/* Line 2: team · position and chips at the left, the metrics at the right end (TJ 2026-12-06). */}
            <div className={styles.subLine}><span className={styles.metaLine}><small>{player.teamAbbreviation ?? "—"} · {positions(player)}</small>
            {player.injury && <Image className={styles.injury} src="/pictures/injured.png" width={12} height={12}
              alt={`${player.injury.label}${player.injury.note ? ` · ${player.injury.note}` : ""}`} title={`${player.injury.label}${player.injury.note ? ` · ${player.injury.note}` : ""}`} />}
            {injury && <span className={styles.injuredChip} data-injury={injury} title={injuredText ?? `${player.injury!.label}: still counted. Check his status before adding.`}>{injury === "out" ? "not counted" : player.injury!.status}</span>}
            {missed.length > 0 && <span className={styles.injuredChip} data-injury="caution" title={`${ruledOutText(missed[0].forecast, snapshot!.context.timeZone)} Check his status before adding.`}>{missedSummary(missed)}</span>}
            {badge && <span className={styles.badge}>{badge}</span>}
            {formChip && <span className={styles.form} data-form={formChip.toLowerCase()}>{formChip}</span>}
            {deployment && player.playerClass !== "goalie" && (() => {
              // One shared line/PP chip (TJ 2026-11-23): tier colours run L1/PP1 green, L2 lime, L3/PP2 yellow, L4 orange,
              // and coral when he is on no line (scratched or off the roster) or no power-play unit.
              const lineTier = deployment.line ? Number(deployment.line.slice(1)) : 0, ppTier = deployment.powerPlayUnit === 1 ? 1 : deployment.powerPlayUnit === 2 ? 3 : 0;
              const defense = deployment.line ? deployment.line.startsWith("D") : player.eligiblePositions.length > 0 && player.eligiblePositions.every(position => position === "D");
              const lineSpoken = deployment.line ? `${defense ? "Pair" : "Line"} ${lineTier}` : `Not on a ${defense ? "pair" : "line"}`;
              // No power-play unit shows no PP badge (TJ 2026-12-19), rather than an empty "PP–".
              const ppSpoken = deployment.powerPlayUnit ? `, PP${deployment.powerPlayUnit}` : "";
              return <span className={styles.deployChip} role="img" data-stale={deployment.stale} title={linesAsOf} aria-label={`${lineSpoken}${ppSpoken}. ${linesAsOf}`}>
                <b data-tier={lineTier}>{deployment.line ?? (defense ? "D–" : "L–")}</b>{deployment.powerPlayUnit ? <b data-tier={ppTier}>PP{deployment.powerPlayUnit}</b> : null}
              </span>;
            })()}</span>
        {(projection?.total != null || conditionalPoints.length > 0 || plan || startsKnown) && <div className={styles.metricLine} data-emphasis={emphasis}>
        {/* Visual only: screen readers get the "N upcoming games" line below. */}
        {startsKnown && <div className={styles.metrics} aria-hidden="true">
          <span data-metric="starts" data-shown={shown === "starts" || undefined} data-lead={shown === "starts" || undefined}><strong>{upcomingGames}</strong><small>{player.playerClass === "goalie" ? "Games" : "Starts"}</small></span>
        </div>}
        {/* An unknown projection shows nothing rather than "FP —" (TJ 2026-12-19). */}
        {projection && (projection.total !== null || conditionalPoints.length > 0) && <div className={styles.metrics} aria-label="Projected fantasy points for the range">
          {projection.total !== null && <span data-metric="projection" data-shown={shown === "projection" || undefined} data-lead={shown === "projection" || undefined}><strong>{projection.total.toFixed(1)}</strong><small><span className={styles.srOnly}>Projected </span>FP</small>
            {projection.knownGames > 0 && projection.knownGames < projection.games.length && <small>{projection.knownGames}/{projection.games.length} games</small>}
          </span>}
          {conditionalPoints.length > 0 && <span data-metric="projection" data-shown={(shown === "projection" && projection.total === null) || undefined} data-lead={(shown === "projection" && projection.total === null) || undefined}><strong>{conditionalPoints.reduce((sum, value) => sum + value, 0).toFixed(1)}</strong>
            <small>FP if {player.playerClass === "goalie" ? "starting" : "dressed"}</small><small>{conditionalPoints.length}/{projection.games.length} games</small>
          </span>}
        </div>}
        {plan && <div className={styles.metrics} aria-label="Net plan comparison">
          {!categories && number("Net Pts", plan.netPoints, pointsPartial || Boolean(plan.partialPlayerIds?.length))}
          {focus && <span data-metric="category" data-shown data-lead><strong data-unknown={focusRow?.delta == null || undefined} data-sign={focusRow?.delta == null ? undefined : focusGain ? "positive" : focusUncertain || focusRow.delta === 0 ? "zero" : "negative"}>
            {focusRow?.delta == null ? "unknown" : categoryFormatter(focusRow, short).delta(focusRow.delta)}</strong><small>{focusLabel}</small></span>}
          {(!plan.starts || plan.starts.skaterGames !== 0) && number("Net AGP", plan.starts ? plan.starts.skaterGames : plan.netAGP, Boolean(plan.uncountedPlayerIds?.length))}
          {plan.starts && <span data-metric="goalie-starts" data-shown data-lead={shown === "games" || undefined}>
            <strong data-sign={plan.starts.goalieStarts > 0 ? "positive" : plan.starts.goalieStarts < 0 ? "negative" : "zero"}
              title={plan.starts.unknownPlayerIds.length ? `Start chance not known for ${plan.starts.unknownPlayerIds.map(nameOf).join(", ")}` : `Our start chances added up, an estimate: ${plan.starts.confirmedStarts > 0 ? `${plan.starts.confirmedStarts} confirmed, the rest predicted` : "none confirmed"}`}>{signedStarts(plan.starts.goalieStarts)}</strong>
            <small><span className={styles.srOnly}>Net </span>proj. G starts{plan.starts.unknownPlayerIds.length > 0 && <em className={styles.partial}> partial</em>}</small>
          </span>}
        </div>}
        </div>}
            </div>
          </div>
          {drops.map(id => {
            const dropped = (players ?? snapshot?.players)?.find(row => row.id === id);
            const { level } = retentionCaution(dropped), caution = retentionCautionText(retentionCaution(dropped));
            return <div key={id} className={styles.move}><span className={styles.drop}>DROP</span>
              <button className={styles.name} onClick={() => select(id)}>{nameOf(id)}</button>
              {dropped && <small>{dropped.teamAbbreviation ?? "—"} · {positions(dropped)}</small>}
              {caution && <small className={styles.caution} data-caution={level}>{caution}</small>}
              {(() => { const lost = plan?.dropped.find(row => row.playerId === id);
                const points = lost?.lostPoints == null ? "points impact unknown" : `loses ${number1(lost.lostPoints)} pts${pointsPartial ? " (partial)" : ""}`;
                const games = lost?.lostAGP == null ? dropped?.playerClass === "goalie" ? "start chances not known" : "AGP impact unknown" : dropped?.playerClass === "goalie" ? goalieStartsText(lost.lostAGP) : `${number1(lost.lostAGP)} AGP`;
                return <small className={styles.dropFacts}>{ownershipLabel(dropped)} · {points} · {games}</small>; })()}
            </div>;
          })}
        </div>
        {/* Text actions sit beside the name (TJ 2026-11-23), so the footer holds only the notes, Preview and Choose. */}
        {textActions && <div className={styles.topActions}>
          {!(plan && selectPlan) && ACQUIRABLE.includes(player.availability) && <button className={styles.textButton} disabled={actionsExpired} aria-describedby={actionsExpired ? selectPlanReasonId : undefined} onClick={() => add(player)}>Select add</button>}
          {!plan && evaluationState === "completed" && diagnostic?.status === "not_selected" && compare
            && <button className={styles.textButton} onClick={() => compare(player.id)}>Compare this player</button>}
          {/* Mark available moves into the card's ⋯ menu (TJ 2026-12-06): every unmarked card in a manual league showed it. */}
          {manual && player.availability === "unknown" && <details className={styles.cardMenu}>
            <summary aria-label={`More actions for ${player.name}`}><span aria-hidden="true">⋯</span></summary>
            <div><button type="button" className={styles.textButton} onClick={() => markAvailable(player)}>Mark available</button></div>
          </details>}
        </div>}
      </div>
      {dates.length > 0 && <div className={styles.schedule} role="group" aria-label={`${player.name} NHL schedule`}>
        {/* A card with no known day says so once instead of a "?" on every day (TJ 2026-12-06); off days stay bare. */}
        {scheduleUnknown ? <p className={styles.scheduleWaiting}>Schedule not loaded yet</p> : (showAllDays ? dates : dates.slice(0, 7)).map(date => {
          const dayForecasts = projection?.games.filter(({ game }) => game.date === date) ?? [];
          const dayGames = dayForecasts.length ? dayForecasts.map(({ game }) => game) : canonicalKnown ? calendar.games.filter(game => game.gameDate === date && (game.homeTeam.id === player.nhlTeamId || game.awayTeam.id === player.nhlTeamId)).map(game => ({ home: game.homeTeam.id === player.nhlTeamId, opponent: calendar.teams.find(team => team.id === (game.homeTeam.id === player.nhlTeamId ? game.awayTeam.id : game.homeTeam.id))?.abbreviation ?? `Team ${game.homeTeam.id === player.nhlTeamId ? game.awayTeam.id : game.homeTeam.id}` })) : snapshot?.games.filter(game => game.date === date && game.teamAbbreviation === player.teamAbbreviation && !["cancelled", "postponed"].includes(game.status)) ?? [];
          // Game days get the box; an off day is its weekday alone and an unknown day reads "?" (TJ 2026-12-06). A game's
          // points line shows only when a number is known, so an unprojected week keeps one-line cells.
          const pointsKnown = ({ expected, ifDresses, ifStarts }: GameForecastPoints) => [expected, ifDresses, ifStarts].some(value => typeof value === "number" && Number.isFinite(value));
          return <span key={date} data-game={dayGames.length > 0 || undefined} aria-label={`${new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })}: ${dayGames.length ? dayGames.map(game => `${game.home ? "vs" : "at"} ${game.opponent}`).join(", ") : unknown ? "schedule unknown" : "no game"}`}>
            <small>{weekday.format(new Date(`${date}T12:00:00Z`))}{dates.length > 7 && ` ${Number(date.slice(-2))}`}</small>
            {dayGames.length ? <b><i className={styles.dot} />{dayGames.map(game => game.home ? "H" : "A").join("/")}</b> : unknown && <b className={styles.off}>?</b>}
            {dayForecasts.filter(({ points }) => injury === "out" || pointsKnown(points)).map(({ game, points }) => <span key={game.id} className={styles.dailyPoints}>
              {injury === "out" ? <span title={injuredText ?? undefined} aria-label="Expected fantasy points: 0.0 while out">0.0</span>
                : <ForecastPoints points={points} goalie={player.playerClass === "goalie"} />}
            </span>)}
          </span>;
        })}
        {dates.length > 7 && !scheduleUnknown && <button className={styles.textButton} aria-expanded={showAllDays} onClick={() => setShowAllDays(value => !value)}>
          {showAllDays ? "Show first week" : `Show remaining ${dates.length - 7} days`}
        </button>}
      </div>}
      <div className={styles.footer}>
        {/* The last-5 line shares the action row with the reasons (TJ 2026-11-23): one column beside the button. */}
        <div className={styles.notes}>
          {lastFive && <p className={styles.boxScore} title={`Totals over the last ${games} game${games === 1 ? "" : "s"} played`}
            aria-label={`Last ${games} games played: ${lastFive.map(([label, value]) => `${value} ${label}`).join(", ")}`}>
            <small>L{games} GP</small>{lastFive.map(([label, value]) => <span key={label}><b>{value}</b> {label}</span>)}
          </p>}
          {injury === "out" ? <p className={styles.reason} data-injury="out">{injuredWeek?.points != null && <s className={styles.excludedPoints}>{injuredWeek.points.toFixed(1)}</s>}
            {injuredText}</p>
            : plan && <p id={lossReasonId} className={styles.reason}>{focusReason ?? reasonFor(plan, categories, drops.length, judged, verdict)}{!categories && plan.conditional && `, ${IF_MINIMUM_REACHED}`}</p>}
          {effective && <p className={styles.reason}>{effective}{inWeekPlan === null ? "" : inWeekPlan ? " · in the suggested week plan" : " · not in the suggested week plan"}</p>}
          {tieNote && <p className={styles.reason}>{OWNERSHIP_TIE_NOTE}</p>}
          {categories && plan?.categoryBreakdown && <p className={styles.reason} aria-label="Category changes for the whole swap">
            {plan.categoryBreakdown.map((row, index) => <span key={row.key}>{index ? " · " : ""}<span>{categoryChange(row)}</span></span>)}
          </p>}
          {/* The schedule strip shows the games; the count stays for screen readers, since unranked cards are ordered by it (TJ 2026-12-06). */}
          {!plan && upcomingGames != null && <p className={styles.srOnly}>{upcomingGames} upcoming game{upcomingGames === 1 ? "" : "s"}</p>}
          {goalieBoost && plan?.netGoalieStarts != null && plan.netGoalieStarts > 0
            && <p className={styles.reason}>Helps your goalie minimum: {signed(plan.netGoalieStarts)} starts</p>}
          {excluded && <p className={styles.warning}>Excluded from suggestions</p>}
          {reserves.map(step => <p key={step.id} className={styles.warning}>Move {nameOf(step.playerId)} to {step.reservePosition} first</p>)}
          {allowanceReasonId && <p id={allowanceReasonId} className={styles.warning}>Adds left for these dates are unknown. Set them in League rules to use this swap.</p>}
        </div>
        {plan && (tryPlan || selectPlan) ? <div className={styles.actions}>{tryPlan ? <button type="button" className={styles.tryAction} disabled={actionsExpired} aria-pressed={trying}
          aria-label={moveName("Preview", [player.name], drops.map(nameOf))} onClick={() => tryPlan(plan.steps, Boolean(selectionAvailable))}>Preview</button> : null}
        {chosen ? <strong className={styles.chosen}>Chosen</strong> : selectPlan ? <button className={styles.action} disabled={!canSelectPlan || !selectionAvailable}
          aria-describedby={!canSelectPlan ? selectPlanReasonId : lossReasonId ?? allowanceReasonId}
          aria-label={`${moveName("Choose", [player.name], drops.map(nameOf))}${focus ? `, for ${focusLabel}` : ""}`}
          onClick={() => selectPlan(plan.steps)}>{focus ? `Choose for ${focusLabel}` : "Choose"}</button> : null}</div> : null}
      </div>
    </div>
  </article>;
}
