import { useMemo, useState, type ReactNode } from "react";
import { ownershipBrokeTie, type CandidateComparison, type CandidateDiagnostic, type CandidatePlan } from "lib/rosterScheduleOptimizer/candidatePlanMetrics";
import { categoryFormatter } from "lib/rosterScheduleOptimizer/categoryFormat";
import { OWNERSHIP_TIE_NOTE, injuryDisplay, notCountedText, ownershipLabel, retentionCaution, retentionCautionText } from "lib/rosterScheduleOptimizer/retention";
import type { InjuredOutWeek, PlayerRangeProjection } from "lib/rosterScheduleOptimizer/planning";
import { datesBetween } from "lib/rosterScheduleOptimizer/planningDates";
import ForecastPoints from "./ForecastPoints";
import type { PlanningPlayer, PlanningSnapshot, PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import type { CanonicalSchedule } from "./canonicalSchedule";
import Image from "next/image";
import styles from "./CandidateCard.module.scss";

const number1 = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(1);
const signed = (value: number) => `${value > 0 ? "+" : ""}${Number.isInteger(value) ? value : value.toFixed(1)}`;
const games = (value: number) => `${signed(value)} active game${Math.abs(value) === 1 ? "" : "s"}`;
const ACQUIRABLE = ["free_agent", "manager_available", "waivers"];
const short = (value: number) => new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 }).format(value);
/** W12: the whole swap's per-category change; ratios are pooled, so they carry no per-player gain or sacrifice. */
const categoryChange = (row: NonNullable<CandidatePlan["categoryBreakdown"]>[number]) => row.coverage !== "known" || row.delta === null ? `${row.key} incomplete`
  : row.ratio ? `${row.key} ${categoryFormatter(row, short).delta(row.delta)} (pooled)`
    : `${row.key} ${row.delta > 0 ? "+" : ""}${short(row.delta)} (+${short(row.gain ?? 0)} / −${short(row.sacrifice ?? 0)})`;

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

/** One plain-language reason built only from the compared numbers. */
function reasonFor(plan: CandidatePlan, categories: boolean, drops: number): string {
  const agp = plan.netAGP, pts = categories ? null : plan.netPoints;
  if (agp === null) return pts !== null && pts > 0 ? `${signed(pts)} projected points` : "Not enough projection data yet";
  if (agp <= 0 && (pts === null || pts <= 0)) return "No gain this week";
  if (agp === 0 && pts !== null && pts > 0) return "Same games, more points";
  const parts = [games(agp)];
  if (pts !== null) parts.push(`${signed(pts)} projected points`);
  return drops === 0 && agp > 0 && pts === null ? `Fills empty days · ${parts[0]}` : parts.join(", ");
}

export default function CandidateCard({ player, rank, plan, comparison, diagnostic, evaluationState = "completed", snapshot, categories, excluded,
  select, add, selectPlan, canSelectPlan, selectPlanReasonId, actionsExpired, manual, markAvailable, compare, calendar, upcomingGames, goalieBoost, players, injuredWeek, projection, pointsPartial = false,
  nameOf = id => (players ?? snapshot?.players)?.find(row => row.id === id)?.name ?? id }: {
  player: PlanningPlayer; rank: number | null; calendar?: CanonicalSchedule; upcomingGames?: number | null; plan?: CandidatePlan; comparison?: CandidateComparison;
  snapshot: PlanningSnapshot | null; categories: boolean; excluded: boolean;
  /** Retained for callers; per-card plan detail is no longer rendered. */
  details?: (plan: CandidatePlan) => ReactNode;
  diagnostic?: CandidateDiagnostic; evaluationState?: "no_snapshot" | "loading" | "error" | "completed";
  select: (id: string) => void; add: (player: PlanningPlayer) => void;
  selectPlan?: (steps: PlanStep[]) => void; canSelectPlan?: boolean; selectPlanReasonId?: string; actionsExpired?: boolean; manual: boolean; markAvailable: (player: PlanningPlayer) => void;
  compare?: (id: string) => void; nameOf?: (id: string) => string; goalieBoost?: boolean;
  /** Player pool used to describe dropped players; falls back to the snapshot. */
  players?: PlanningPlayer[];
  /** His week when the provider lists him Out: shown greyed, never counted. */
  injuredWeek?: InjuredOutWeek | null;
  projection?: PlayerRangeProjection;
  /** Net Pts is counted on the projected part of the lineup only: some roster games have no projection (decision 132.1). */
  pointsPartial?: boolean;
}) {
  const tieNote = plan && comparison ? ownershipBrokeTie(comparison.plans, plan) : false;
  // TJ 2026-11-16: an Out free agent's week shows greyed and "not counted" (read from the display snapshot).
  const injury = injuryDisplay(player);
  const conditionalPoints = injury === "out" ? [] : (projection?.games ?? []).flatMap(({ points }) => {
    const value = points.ifDresses ?? points.ifStarts;
    return points.expected === null && value != null ? [value] : [];
  });
  const injuredText = injury === "out" ? injuredWeek ? notCountedText(player, injuredWeek, "week")
    : `Injured · not counted while he's listed ${player.injury!.label || player.injury!.status}.` : null;
  const drops = plan?.steps.flatMap(step => step.dropPlayerId ? [step.dropPlayerId] : []) ?? [];
  const conditional = plan?.steps.some(step => step.conditional);
  const reserves = plan?.steps.filter(step => step.type === "reserve") ?? [];
  const gain = plan && plan.netAGP !== null && (plan.netAGP > 0 || plan.netPoints !== null && plan.netPoints > 0);
  // An Out player's swap is never the recommendation, in points or categories (TJ, 2026-11-16).
  const selectionAvailable = plan && injuryDisplay(player) !== "out" && plan.netAGP !== null && (categories ? plan.categoryComparisonVerified === true
    : (plan.dropped.length === 0 || plan.netPoints !== null) && gain) && plan.budgetVerified !== false;
  // F-24: ranked under an unknown add allowance; the swap is shown but can't be used until the league's adds are set.
  const allowanceReasonId = canSelectPlan && plan?.budgetVerified === false ? `rso-allowance-${player.id}` : undefined;
  const [showAllDays, setShowAllDays] = useState(false);
  const start = snapshot?.context?.startDate, end = snapshot?.context?.endDate;
  const dates = useMemo(() => start && end ? datesBetween(start, end) : [], [start, end]);
  const positions = (row: PlanningPlayer) => row.eligiblePositions.join("/") || "—";
  const badge = player.availability === "waivers" ? "Waivers" : ["free_agent", "manager_available"].includes(player.availability) ? "FA" : null;
  const form = player.form?.label.toLowerCase();
  const formChip = form?.includes("hot") ? "Hot" : form?.includes("cold") ? "Cold" : null;
  const deployment = player.deployment;
  const linesAsOf = deployment && `Lines as of ${dayLabel(deployment.asOf)}${deployment.stale ? " · may be out of date" : ""}`;
  const lastFive = boxScore(player), games = player.lastFive?.games ?? 0;
  // Unknown reads "unknown" and a known-part total reads "partial", never a verified gain (TJ 2026-11-23).
  const number = (label: string, value: number | null | undefined, partial = false) => <span>
    <strong data-sign={value == null ? undefined : value > 0 ? "positive" : value < 0 ? "negative" : "zero"}
      title={value == null ? "Not enough projection data yet" : partial ? "Counted on projected players only; some of your roster's games have no projection" : undefined}>{value == null ? "unknown" : signed(value)}</strong>
    <small>{label}{partial && value != null && <em className={styles.partial}> partial</em>}</small>
  </span>;
  const textActions = (!(plan && selectPlan) && ACQUIRABLE.includes(player.availability))
    || (!plan && evaluationState === "completed" && diagnostic?.status === "not_selected" && Boolean(compare))
    || (manual && player.availability === "unknown");
  return <article className={styles.card} data-ranked={rank !== null} data-gain={Boolean(gain)} data-injured={Boolean(player.injury)} data-injury={injury ?? undefined} data-form={formChip?.toLowerCase()} data-rso-candidate-id={player.id} aria-label={`${player.name} compared acquisition`}>
    {rank !== null && <span className={styles.rank} aria-label={`Result ${rank}`}>{rank}</span>}
    <div className={styles.body}>
      <div className={styles.top}>
        <div className={styles.moves}>
          <div className={styles.move}><span className={styles.add}>ADD</span>
            <button className={styles.name} aria-label={`${player.name}, ${player.teamAbbreviation ?? "Team unknown"}, ${player.eligiblePositions.join("/") || "Eligibility unknown"}`} onClick={() => select(player.id)}>{player.name}</button>
            <small>{player.teamAbbreviation ?? "—"} · {positions(player)}</small>
            {player.injury && <Image className={styles.injury} src="/pictures/injured.png" width={12} height={12}
              alt={`${player.injury.label}${player.injury.note ? ` · ${player.injury.note}` : ""}`} title={`${player.injury.label}${player.injury.note ? ` · ${player.injury.note}` : ""}`} />}
            {injury && <span className={styles.injuredChip} data-injury={injury} title={injuredText ?? `${player.injury!.label}: still counted. Check his status before adding.`}>{injury === "out" ? "not counted" : player.injury!.status}</span>}
            {badge && <span className={styles.badge}>{badge}</span>}
            {formChip && <span className={styles.form} data-form={formChip.toLowerCase()}>{formChip}</span>}
            {deployment && player.playerClass !== "goalie" && (() => {
              // One shared line/PP chip (TJ 2026-11-23): tier colours run L1/PP1 green, L2 lime, L3/PP2 yellow, L4 orange,
              // and coral when he is on no line (scratched or off the roster) or no power-play unit.
              const lineTier = deployment.line ? Number(deployment.line.slice(1)) : 0, ppTier = deployment.powerPlayUnit === 1 ? 1 : deployment.powerPlayUnit === 2 ? 3 : 0;
              const defense = deployment.line ? deployment.line.startsWith("D") : player.eligiblePositions.length > 0 && player.eligiblePositions.every(position => position === "D");
              const lineSpoken = deployment.line ? `${defense ? "Pair" : "Line"} ${lineTier}` : `Not on a ${defense ? "pair" : "line"}`;
              const ppSpoken = deployment.powerPlayUnit ? `PP${deployment.powerPlayUnit}` : "No power play";
              return <span className={styles.deployChip} role="img" data-stale={deployment.stale} title={linesAsOf} aria-label={`${lineSpoken}, ${ppSpoken}. ${linesAsOf}`}>
                <b data-tier={lineTier}>{deployment.line ?? (defense ? "D–" : "L–")}</b><b data-tier={ppTier}>{deployment.powerPlayUnit ? `PP${deployment.powerPlayUnit}` : "PP–"}</b>
              </span>;
            })()}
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
                const games = lost?.lostAGP == null ? "AGP impact unknown" : `${number1(lost.lostAGP)} AGP`;
                return <small className={styles.dropFacts}>{ownershipLabel(dropped)} · {points} · {games}</small>; })()}
            </div>;
          })}
        </div>
        {projection && <div className={styles.metrics} aria-label="Projected fantasy points for the range">
          {(projection.total !== null || conditionalPoints.length === 0) && <span><strong>{projection.total?.toFixed(1) ?? "—"}</strong><small>Projected FP</small>
            {projection.knownGames > 0 && projection.knownGames < projection.games.length && <small>{projection.knownGames}/{projection.games.length} games</small>}
          </span>}
          {conditionalPoints.length > 0 && <span><strong>{conditionalPoints.reduce((sum, value) => sum + value, 0).toFixed(1)}</strong>
            <small>FP if {player.playerClass === "goalie" ? "starting" : "dressed"}</small><small>{conditionalPoints.length}/{projection.games.length} games</small>
          </span>}
        </div>}
        {plan && <div className={styles.metrics} aria-label="Net plan comparison">
          {!categories && number("Net Pts", plan.netPoints, pointsPartial)}
          {number("Net AGP", plan.netAGP)}
        </div>}
        {/* Text actions sit beside the name (TJ 2026-11-23), so the footer holds only the notes and Use this swap. */}
        {textActions && <div className={styles.topActions}>
          {!(plan && selectPlan) && ACQUIRABLE.includes(player.availability) && <button className={styles.textButton} disabled={actionsExpired} aria-describedby={actionsExpired ? selectPlanReasonId : undefined} onClick={() => add(player)}>Select add</button>}
          {!plan && evaluationState === "completed" && diagnostic?.status === "not_selected" && compare
            && <button className={styles.textButton} onClick={() => compare(player.id)}>Compare this player</button>}
          {manual && player.availability === "unknown" && <button className={styles.textButton} onClick={() => markAvailable(player)}>Mark available</button>}
        </div>}
      </div>
      {dates.length > 0 && <div className={styles.schedule} role="group" aria-label={`${player.name} NHL schedule`}>
        {(showAllDays ? dates : dates.slice(0, 7)).map(date => {
          const canonicalKnown = calendar?.complete && Number.isSafeInteger(player.nhlTeamId) && upcomingGames != null;
          const dayForecasts = projection?.games.filter(({ game }) => game.date === date) ?? [];
          const dayGames = dayForecasts.length ? dayForecasts.map(({ game }) => game) : canonicalKnown ? calendar.games.filter(game => game.gameDate === date && (game.homeTeam.id === player.nhlTeamId || game.awayTeam.id === player.nhlTeamId)).map(game => ({ home: game.homeTeam.id === player.nhlTeamId, opponent: calendar.teams.find(team => team.id === (game.homeTeam.id === player.nhlTeamId ? game.awayTeam.id : game.homeTeam.id))?.abbreviation ?? `Team ${game.homeTeam.id === player.nhlTeamId ? game.awayTeam.id : game.homeTeam.id}` })) : snapshot?.games.filter(game => game.date === date && game.teamAbbreviation === player.teamAbbreviation && !["cancelled", "postponed"].includes(game.status)) ?? [];
          const unknown = !canonicalKnown && (snapshot?.evidence.schedule?.completeness !== "complete" || !player.teamAbbreviation);
          return <span key={date} aria-label={`${date}: ${dayGames.length ? dayGames.map(game => `${game.home ? "vs" : "at"} ${game.opponent}`).join(", ") : unknown ? "Schedule unknown" : "No game"}`}>
            <small>{weekday.format(new Date(`${date}T12:00:00Z`))}{dates.length > 7 && ` ${Number(date.slice(-2))}`}</small>
            {dayGames.length ? <b><i className={styles.dot} />{dayGames.map(game => game.home ? "H" : "A").join("/")}</b> : <b className={styles.off}>—</b>}
            {dayForecasts.map(({ game, points }) => <span key={game.id} className={styles.dailyPoints}>
              {injury === "out" ? <span title={injuredText ?? undefined} aria-label="Expected fantasy points: 0.0 while out">0.0</span>
                : <ForecastPoints points={points} goalie={player.playerClass === "goalie"} />}
            </span>)}
          </span>;
        })}
        {dates.length > 7 && <button className={styles.textButton} aria-expanded={showAllDays} onClick={() => setShowAllDays(value => !value)}>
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
            : plan && <p className={styles.reason}>{reasonFor(plan, categories, drops.length)}</p>}
          {tieNote && <p className={styles.reason}>{OWNERSHIP_TIE_NOTE}</p>}
          {categories && plan?.categoryBreakdown && <p className={styles.reason} aria-label="Category changes for the whole swap">
            {plan.categoryBreakdown.map((row, index) => <span key={row.key}>{index ? " · " : ""}<span>{categoryChange(row)}</span></span>)}
          </p>}
          {!plan && upcomingGames != null && <p className={styles.reason}>{upcomingGames} upcoming game{upcomingGames === 1 ? "" : "s"}</p>}
          {goalieBoost && plan?.netGoalieStarts != null && plan.netGoalieStarts > 0
            && <p className={styles.reason}>Helps your goalie minimum: {signed(plan.netGoalieStarts)} starts</p>}
          {excluded && <p className={styles.warning}>Excluded from suggestions</p>}
          {conditional && <p className={styles.warning}>Recheck availability before {player.availability === "waivers" ? "claiming" : "adding"}</p>}
          {reserves.map(step => <p key={step.id} className={styles.warning}>Move {nameOf(step.playerId)} to {step.reservePosition} first</p>)}
          {allowanceReasonId && <p id={allowanceReasonId} className={styles.warning}>Adds left for these dates are unknown. Set them in League rules to use this swap.</p>}
        </div>
        {plan && selectPlan ? <button className={styles.action} disabled={!canSelectPlan || !selectionAvailable}
          aria-describedby={!canSelectPlan ? selectPlanReasonId : allowanceReasonId}
          aria-label={`Use this swap: add ${player.name}${drops.length ? `, drop ${drops.map(nameOf).join(", ")}` : ""}`}
          onClick={() => selectPlan(plan.steps)}>Use this swap</button> : null}
      </div>
    </div>
  </article>;
}
