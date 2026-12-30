import { useEffect, useId, useState, type ReactNode } from "react";
import { STREAMING_NO_DROP, streamingChainSteps, type StreamingAlternative, type StreamingChainDetail, type StreamingGoalieMinimumDetail, type StreamingPlanWithAlternatives } from "lib/rosterScheduleOptimizer/streamingChain";
import { HIGH_DEMAND_OWNERSHIP_PCT } from "lib/rosterScheduleOptimizer/retention";
import { IF_MINIMUM_REACHED, againstHold, type LineupGoal } from "lib/rosterScheduleOptimizer/pointsComparison";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import type { PlanCheckRequest } from "lib/rosterScheduleOptimizer/planCheck";
import type { PlanCheck } from "lib/rosterScheduleOptimizer/planning";
import type { PlanStep, StreamingChain, StreamingLeg } from "lib/rosterScheduleOptimizer/planningTypes";
import type { StartsNet } from "lib/rosterScheduleOptimizer/planFacts";
import { START_TOLERANCE, goalieStartsText, signedStarts, unknownBetween } from "lib/rosterScheduleOptimizer/startCounts";
import { partialNetText, startsNet, type PlanGrid, type PlanMove } from "./planGrid";
import InfoTooltip from "./InfoTooltip";
import styles from "./StreamingItinerary.module.scss";
import { plainPlanNote } from "./PlanNotes";

const dateLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const number = (value: number | null) => value === null ? "—" : Number.isInteger(value) ? String(value) : value.toFixed(1);
const signed = (value: number | null) => value === null ? "unknown" : `${value > 0 ? "+" : ""}${number(value)}`;

/** Why a swapped plan can't be used, in plain words (the evaluator's own text is for development). */
function swapProblem(check: PlanCheck | null, steps: PlanStep[], nameOf: (id: string) => string): string | null {
  if (check?.usable) return null;
  if (!check) return "This mix can't be checked against your league rules right now, so it can't be used.";
  const repeated = steps.find((step, index) => steps.findIndex(other => other.playerId === step.playerId) < index);
  return repeated ? `${nameOf(repeated.playerId)} is in this plan twice. A player this plan drops can't be added back, so pick someone else for one of the days.`
    : "This mix breaks a league rule, so it can't be used. Pick a different option.";
}

const weekday = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
/** The section's open state is remembered per browser. */
export const STREAMING_PLAN_OPEN_KEY = "fhfh:rso:streaming-plan-open:v1";

const meets = (chain: StreamingChain) => !chain.evaluation.goalie.risk;
/** Legs that drop someone from the roster, not one of the plan's own adds. A leg can wait on another move and still do so. */
const rosterDrops = (chain: StreamingChain) => chain.legs.filter(leg => leg.dropPlayerId && !chain.legs.some(other => other.playerId === leg.dropPlayerId));
const firstDrops = (chain: StreamingChain) => rosterDrops(chain).map(leg => leg.dropPlayerId);
/** Roster players the chain drops on its first day with a drop, in the order the plan lists them. */
export const firstDayDrops = (chain: StreamingChain | undefined) => {
  const legs = chain ? rosterDrops(chain) : [], day = legs.map(leg => leg.startDate).sort()[0];
  return legs.filter(leg => leg.startDate === day).sort((a, b) => a.spot - b.spot).map(leg => leg.dropPlayerId);
};
/** The goal(s) an alternative is the best different-drop chain for (VORP S4). */
const winsOf = (chain: StreamingChain) => (chain as Partial<StreamingAlternative>).wins ?? [];
const goalsOf = (chain: StreamingChain) => winsOf(chain).map(goal => goal === "games" ? "most starts" : "best points").join(", ");
const bestFor = (chain: StreamingChain) => winsOf(chain).map(goal => goal === "games" ? "starts" : "points").join(" and ");
const startsOf = (chain: StreamingChain) => (chain as StreamingChainDetail).starts;
/** The starts one plan has over another, in its parts when goalies are part of either. */
function startsOver(a: StreamingChain, b: StreamingChain): StartsNet | undefined {
  if (!startsOf(a) && !startsOf(b)) return undefined;
  const part = (chain: StreamingChain) => startsOf(chain) ?? { skaterGames: chain.netGames, goalieStarts: 0, unknownPlayerIds: [] as string[] }, starts = part(a).goalieStarts - part(b).goalieStarts, skaterGames = part(a).skaterGames - part(b).skaterGames;
  const goalieStarts = Math.abs(starts) <= START_TOLERANCE ? 0 : starts;
  return { value: skaterGames + goalieStarts, skaterGames, goalieStarts, unknownPlayerIds: unknownBetween(part(a).unknownPlayerIds, part(b).unknownPlayerIds) };
}
const chainName = (chain: StreamingChain) => `${["one", "two", "three", "four"][chain.spots - 1] ?? chain.spots}-spot plan (${startsNet(chain.netGames, startsOf(chain))})`;
const isConditional = (chain: StreamingChain) => Boolean((chain as StreamingChainDetail).facts?.conditional);
const goalOf = (chain: StreamingChain): LineupGoal => chain.evaluation.objective === "outcome" ? "points" : "games";
const losesToHold = (chain: StreamingChain, net: { games: number; points: number | null; starts?: StartsNet; incomplete?: boolean } = { games: chain.netGames, points: chain.netPoints, starts: startsOf(chain), incomplete: (chain as StreamingChainDetail).pointsIncomplete }) => againstHold(goalOf(chain), net.starts ?? net.games, net.points, !net.incomplete) === "worse";
/** Why a plan that loses to holding on the lineup goal can't be used (TJ #308), and the goal it would serve. */
function lossText(goal: LineupGoal, { games, points, starts }: { games: number; points: number | null; starts?: StartsNet }) {
  const fewerGames = starts ? `has fewer starts (${startsNet(games, starts, "long")})` : `plays ${-games} fewer active game${games === -1 ? "" : "s"}`, fewerPoints = `projects ${number(-(points ?? 0))} fewer points`;
  const loss = goal === "points" ? points ? fewerPoints : fewerGames : games ? fewerGames : fewerPoints;
  return { loss, other: goal === "points" ? games > 0 ? "Most starts" : null : (points ?? 0) > 0 ? "Best projected points" : null };
}
/** Blueprint D7: under Most starts, what switching from the suggested plan to one with fewer starts and more points gains
 * and gives up. No threshold: the manager decides. */
function pointsTradeoff(option: StreamingChain, suggested: StreamingChain): string | null {
  if (goalOf(suggested) !== "games" || option === suggested || option.netPoints === null || suggested.netPoints === null) return null;
  const games = suggested.netGames - option.netGames, points = option.netPoints - suggested.netPoints;
  // What the other plan has fewer of is given up; what it has more of is added, never a negative loss.
  const parts = startsOver(suggested, option), side = (sign: 1 | -1) => parts ? { value: 0, skaterGames: Math.max(0, sign * parts.skaterGames), goalieStarts: Math.max(0, sign * parts.goalieStarts), unknownPlayerIds: [] } : undefined;
  const words = (part: StartsNet) => startsNet(0, part, "long").replaceAll("+", ""), lost = parts ? words(side(1)!) : plural(games, "start"), added = parts && (parts.skaterGames < 0 || parts.goalieStarts < 0) ? ` and adds ${words(side(-1)!)}` : "", unsure = parts?.unknownPlayerIds.length ? " (a goalie start chance isn't known)" : "";
  return games > START_TOLERANCE && points > 1e-9 ? `gives up ${lost}${added}${unsure} for ${points < 0.05 ? "slightly more" : `${number(points)} more`} projected points${[option, suggested].some(isConditional) ? ` ${IF_MINIMUM_REACHED}` : ""}` : null;
}
/** Goalie-minimum readout for the shown chain, and what meeting it costs against a chain that misses it (never silent).
 * Credited, confirmed and projected games stay apart, and only credited ones can say the minimum is met (TJ #334). */
function goalieStatus(minimum: StreamingGoalieMinimumDetail, chain: StreamingChain, chains: StreamingChain[], ruleConfirmed: boolean) {
  const event = minimum.counts === "appearances" ? "appearances" : minimum.counts === "unknown" ? "games" : "starts", { goalie } = chain.evaluation;
  const credited = goalie.credited ?? minimum.credited, confirmed = goalie.confirmed ?? minimum.confirmed;
  const status = [`Goalie minimum: ${minimum.required} ${event}${minimum.countsInferred && !ruleConfirmed ? " (RSO's reading of your league; check League rules)" : ""}`,
    `${credited == null ? "credited not known" : `${number(credited)} credited`}${confirmed ? `, ${number(confirmed)} confirmed` : ""}`,
    `projected ${number(minimum.baseline)} with no moves, ${number(goalie.projected)} with this plan`,
    minimum.creditedMeets || goalie.minimumSatisfied ? "met" : meets(chain) ? "projected to meet it" : `projected to miss it${minimum.cover ? "" : " (risk accepted)"}`].join(" · ");
  let tradeoff: string | null = null;
  if (!minimum.cover) return { status, tradeoff };
  if (meets(chain)) {
    const other = chains.find(item => !meets(item) && (item.netGames > chain.netGames
      || item.netGames === chain.netGames && item.netPoints !== null && chain.netPoints !== null && item.netPoints > chain.netPoints));
    if (other) tradeoff = `Meeting it costs ${other.netGames > chain.netGames + START_TOLERANCE ? startsNet(other.netGames - chain.netGames, startsOver(other, chain)).replace(/^\+/, "") : `${number(other.netPoints! - chain.netPoints!)} proj FPts${[other, chain].some(isConditional) ? ` ${IF_MINIMUM_REACHED}` : ""}`} versus the ${chainName(other)}, which is projected to miss it.`;
  } else {
    const other = chains.find(meets);
    if (other) tradeoff = `The ${chainName(other)} is projected to meet it instead.`;
  }
  return { status, tradeoff };
}

/** Day-by-day streaming plan: ADD or HOLD per day for each stream spot, the ranked options for each add, and totals.
 * After the offered chains, the best chain for each other first drop is listed as an alternative, never suggested, named
 * by the goal it is best for (points alternatives also show their projected FPts).
 * Ranked by the average of projected FPts and last-10 FPts/G over the games each player would start; totals show projections.
 * Days from today before `from` (the plan start) or after `through` (the range end) are listed greyed, unplanned.
 * `confirm` contains the relevant input questions beside the disabled reason. */
const REVIEW_RULES = "Review Acquisitions.";

export default function StreamingItinerary({ check, dropFacts, plan, dates, from, through, today, nameOf, teamOf, selectDisabled, confirm, onSelect, onReviewRules, defaultOpen = true, title = "Streaming plan", collapsible = true, noAddLimit = false, grid, timeZone = "America/New_York", chosen, emptyStatus, pointsLeague = true, addPeriodAt, goalieRuleConfirmed = false, askStarts, suggestedAsked = 0, partialText = (ids, goalies) => partialNetText(ids, nameOf, undefined, null, goalies) }: {
  plan: StreamingPlanWithAlternatives | undefined; dates: string[]; from?: string; through?: string; today: string; nameOf: (id: string) => string;
  teamOf: (id: string) => string | null; selectDisabled: string | null; confirm?: ReactNode; onSelect: (steps: PlanStep[]) => void;
  /** The evaluator's verdict on a whole edited plan (TJ #308), from the inputs this plan was computed from. Run only after
   * an option swap; while it runs, or without a verdict, a swapped plan shows no totals and can't be used. */
  check?: (request: PlanCheckRequest) => Promise<PlanCheck | null>;
  /** Draws the optimized week with the shown plan laid over it. With it the week is the plan, and the day-by-day text
   * moves into a panel beneath (TJ #322). */
  grid?: (plan: PlanGrid) => ReactNode;
  timeZone?: string;
  /** The add period a move is charged to and the adds it allows (null: unknown or unlimited). */
  addPeriodAt?: (instant: string) => { id: string; limit: number | null } | null;
  /** False in a category league, which has no fantasy points to compare. */
  pointsLeague?: boolean;
  /** Goes up each time the manager asks for the better plan the search found: the suggestion opens, over a chosen plan too. */
  suggestedAsked?: number;
  /** Asks for the goalie starts so far, under a gain that depends on them (V-08). */
  askStarts?: ReactNode;
  /** The manager confirmed what RSO inferred the goalie minimum counts. */
  goalieRuleConfirmed?: boolean;
  /** What a points net leaves out, in words; null when it is complete (TJ #331). */
  partialText?: (playerIds: string[] | null, goalieIds?: string[]) => string | null;
  /** The manager's chosen steps: the plan they match opens first, so a new read never puts another plan in its place. */
  chosen?: PlanStep[];
  emptyStatus?: ReactNode;
  /** Opens the Acquisitions tab when the empty state asks for an acquisition rules review (TJ 2026-12-19, #229). */
  onReviewRules?: () => void;
  /** The league has no weekly add limit (Yahoo reports none): adds read "No add limit", not the planning bound. */
  noAddLimit?: boolean;
  /** The drop-safety facts for a dropped player: ownership, points and AGP he still adds (TJ 2026-11-23). */
  dropFacts?: (playerId: string) => string;
  /** Open state until the manager toggles it; their last choice (stored) wins. */
  defaultOpen?: boolean;
  /** The section's heading and accessible name. */
  title?: string;
  /** False in the Plan tab (TJ 2026-12-06): the plan is the tab's content, so it is always shown and never toggles. */
  collapsible?: boolean;
}) {
  const [choice, setChoice] = useState<{ key: string; chain: number; overrides: Record<number, string>; asked: number; legs: StreamingLeg[] | null }>({ key: "", chain: 0, overrides: {}, asked: 0, legs: null });
  const [open, setOpen] = useState(defaultOpen);
  const [details, setDetails] = useState(false);
  const bodyId = useId();
  useEffect(() => {
    try { const stored = window.localStorage.getItem(STREAMING_PLAN_OPEN_KEY); if (stored === "0" || stored === "1") setOpen(stored === "1"); } catch { /* storage unavailable */ }
  }, []);
  const chains = plan ? [...plan.chains, ...plan.alternatives ?? []] : [];
  const key = chains.map(chain => chain.steps.map(step => step.id).join("|")).join("/");
  const moves = (steps: PlanStep[]) => steps.map(step => `${step.type}:${step.playerId}:${step.dropPlayerId ?? ""}:${planningDay(step.effectiveAt)}`).sort().join("|");
  const chosenIndex = chosen?.length ? chains.findIndex(option => moves(option.steps) === moves(chosen)) : -1;
  // The search can replace the plans while one is on screen. A plan the manager picked stays on screen while it is still
  // offered, so "Use" never selects another; asking for the better plan opens the suggestion.
  const legKey = (leg: StreamingLeg) => `${leg.playerId}:${leg.dropPlayerId}:${leg.startDate}`, sameLegs = (option: StreamingChain) => choice.legs?.length === option.legs.length && choice.legs.every(leg => option.legs.some(other => legKey(other) === legKey(leg)));
  const kept = choice.asked === suggestedAsked && choice.key !== key && choice.legs ? chains.findIndex(sameLegs) : -1;
  const state = choice.asked !== suggestedAsked ? { key, chain: 0, overrides: {}, asked: suggestedAsked, legs: null } : choice.key === key ? choice
    : kept >= 0 ? { ...choice, key, chain: kept, overrides: Object.fromEntries(Object.entries(choice.overrides).map(([index, id]) => [chains[kept].legs.findIndex(leg => legKey(leg) === legKey(choice.legs![Number(index)])), id])) }
      : { key, chain: Math.max(0, chosenIndex), overrides: {}, asked: suggestedAsked, legs: null };
  const chain = chains[state.chain], swaps = JSON.stringify(state.overrides);
  const swapped = chain && Object.entries(state.overrides).some(([index, id]) => chain.legs[Number(index)].playerId !== id)
    ? streamingChainSteps(chain, state.overrides) : null;
  // One check per edit. A verdict counts only for the plan and swaps it was asked about, so it never outlives its inputs.
  const swapKey = swapped ? `${state.chain}:${swaps}` : null;
  const [verdict, setVerdict] = useState<{ plan: typeof plan; key: string; check: PlanCheck | null } | null>(null);
  useEffect(() => {
    if (!swapKey || !swapped || !chain) return;
    let live = true;
    const settle = (value: PlanCheck | null) => { if (live) setVerdict({ plan, key: swapKey, check: value }); };
    (check ? check({ steps: swapped, objective: chain.evaluation.objective }) : Promise.resolve(null)).then(settle, () => settle(null));
    return () => { live = false; };
    // `swapped` and `chain` are derived from the plan and the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, swapKey, check]);
  const settled = verdict !== null && verdict.plan === plan && verdict.key === swapKey, checked = settled ? verdict.check : null;
  if (!plan) return null;
  const toggle = () => {
    setOpen(!open);
    try { window.localStorage.setItem(STREAMING_PLAN_OPEN_KEY, open ? "0" : "1"); } catch { /* storage unavailable */ }
  };
  const shown = open || !collapsible;
  const section = (body: ReactNode) => <section className={styles.itinerary} aria-label={title} data-fixed={!collapsible || undefined}>
    <h3>{collapsible ? <button type="button" className={styles.toggle} aria-expanded={open} aria-controls={bodyId} onClick={toggle}>{title}</button> : title}</h3>
    <div id={bodyId} className={styles.body} hidden={!shown}>{shown && body}</div>
  </section>;
  const alternative = state.chain >= plan.chains.length;
  if (!chain) {
    // The planner's no-drop reason predates the Drop boxes; say it plainly here (TJ 2026-12-06).
    const reason = plan.limitations[0] === STREAMING_NO_DROP
      ? `No streaming plan: nobody on your roster can be dropped (out, in a reserve slot, ${HIGH_DEMAND_OWNERSHIP_PCT}%+ owned or unknown ownership, no projection, or kept by your Drop ticks).`
      : plan.limitations[0] ?? "No streaming plan adds games this week.";
    const plain = plainPlanNote(reason);
    // The planner ends some reasons with a rules-review prompt; make it the action.
    if (onReviewRules && reason.endsWith(REVIEW_RULES)) {
      return section(<p className={styles.note}>{plain ?? reason.slice(0, -REVIEW_RULES.length).trim()}{" "}<button type="button" className={styles.noteAction} onClick={onReviewRules}>Review add rules</button></p>);
    }
    return section(<p className={styles.note}>{plain ?? reason}</p>);
  }
  const playerFor = (index: number) => state.overrides[index] ?? chain.legs[index].playerId;
  const ordered = chain.legs.map((leg, index) => ({ leg, index })).sort((a, b) => a.leg.startDate.localeCompare(b.leg.startDate) || a.leg.spot - b.leg.spot);
  const optionFor = (index: number) => chain.legs[index].options.find(option => option.playerId === playerFor(index));
  const legGames = (index: number) => optionFor(index)?.games ?? chain.legs[index].games;
  const gameDates = (index: number) => optionFor(index)?.gameDates ?? chain.legs[index].gameDates;
  const addNumber = new Map(ordered.map(({ index }, order) => [index, order + 1]));
  // A swapped plan shows the evaluator's totals, or none: never a sum of options that may not fit together.
  const checking = Boolean(swapped) && !settled;
  const problem = !swapped ? null : checking ? "Checking this mix against your league rules…" : swapProblem(checked, swapped, nameOf);
  const total = swapped && checked ? { games: checked.netGames, points: checked.netPoints, starts: checked.starts, incomplete: checked.pointsIncomplete } : { games: chain.netGames, points: chain.netPoints, starts: startsOf(chain), incomplete: (chain as StreamingChainDetail).pointsIncomplete };
  // Facts come from the same evaluation as the totals (TJ #309): the swapped plan's once it is checked, else the chain's.
  const detail = (swapped ? checked ?? {} : chain) as StreamingChainDetail, { facts } = detail;
  const sum = (values: Array<number | null>) => values.every(value => value !== null) ? values.reduce<number>((total, value) => total + value!, 0) : null;
  /** The plan's net against holding up to the next move, so the last row reads the plan's own total. Shown only when the
   * days add up to that total; points also need every differing game priced. */
  const running = (startDate: string) => {
    if (!facts || problem || Math.abs(sum(facts.days.map(day => day.netGames))! - (total.starts?.skaterGames ?? total.games)) > START_TOLERANCE) return null;
    const next = ordered.find(({ leg }) => leg.startDate > startDate)?.leg.startDate, days = facts.days.filter(day => !next || day.date < next);
    const all = sum(facts.days.map(day => day.netPoints)), priced = all !== null && total.points !== null && Math.abs(all - total.points) < 0.05;
    return days.length ? `plan ${startsNet(sum(days.map(day => day.netGames))!, days.at(-1)!.totalStarts)}${priced ? `, ${signed(sum(days.map(day => day.netPoints)))} FPts${days.at(-1)!.totalConditional ? ` ${IF_MINIMUM_REACHED}` : ""}` : ""}${partialText(priced ? days.at(-1)!.totalPartial ?? [] : null, days.at(-1)!.totalStarts?.unknownPlayerIds) ? " partial" : ""} through ${weekday(days.at(-1)!.date)}` : null;
  };
  const partial = !problem ? partialText(pointsLeague && total.points !== null ? facts?.partial ?? [] : null, total.starts?.unknownPlayerIds) : null;
  const ifReached = !problem && total.points !== null && facts?.conditional ? ` ${IF_MINIMUM_REACHED}` : "";
  const partialMark = <>{ifReached}{partial && <> <em className={styles.partial} title={partial}>partial</em></>}</>;
  const uncertain = !problem && Boolean(total.starts?.range) && againstHold(goalOf(chain), total.starts!, total.points, !total.incomplete) === "unknown";
  const partialNote = <>{uncertain && <p className={styles.note}><b>Uncertain:</b> a goalie&apos;s start chance isn&apos;t known, so holding your roster could be better.</p>}{partial && <p className={styles.note}>{partial}.</p>}{ifReached && askStarts}</>;
  const spots = [...new Set(chain.legs.map(leg => leg.spot))];
  const describe = (id: string) => `${nameOf(id)}${teamOf(id) ? ` (${teamOf(id)})` : ""}`;
  const update = (patch: Partial<Pick<typeof choice, "chain" | "overrides">>) => { const next = { ...state, ...patch }; setChoice({ ...next, legs: chains[next.chain].legs }); };
  const goalie = plan.goalieMinimum ? goalieStatus(plan.goalieMinimum, chain, plan.chains, goalieRuleConfirmed) : null;
  // A chain for the other goal may lose to holding on this one: visible, never usable (TJ #308). A goalie minimum the
  // manager chose to cover, and only this chain meets, is the one stated exception.
  const loss = !problem && losesToHold(chain, total) ? lossText(goalOf(chain), total) : null;
  const coversMinimum = Boolean(plan.goalieMinimum?.cover && !plan.goalieMinimum.met && (swapped ? checked?.meetsGoalieMinimum : meets(chain)));
  // As on a Best Fit card: under the points goal, unknown points can't justify dropping someone from the roster.
  const unpriced = goalOf(chain) === "points" && total.points === null && firstDrops(chain).length > 0
    ? "This plan's points aren't known, so it can't be compared with holding your roster." : null;
  const blocked = selectDisabled ?? problem ?? unpriced ?? (loss && !coversMinimum
    ? `This plan ${loss.loss} than holding your roster${ifReached}.${loss.other ? ` To use it, switch the lineup goal to ${loss.other}.` : ""}` : null);
  const legOn = (spot: number, date: string): { leg: StreamingLeg; index: number } | null => {
    const index = chain.legs.findIndex(leg => leg.spot === spot && leg.startDate <= date && date <= leg.endDate);
    return index < 0 ? null : { leg: chain.legs[index], index };
  };
  const keepPartial = (keep: NonNullable<NonNullable<typeof detail.keep>[string]>) => partialText(pointsLeague && keep.netPoints !== null ? keep.partial ?? [] : null, keep.starts?.unknownPlayerIds);
  /** TJ #311: a short stay is allowed, never silent. The gain here and what lies past the range are kept apart. */
  const shortStay = (drop: string, lost: NonNullable<typeof facts>["drops"][string], keep: NonNullable<typeof detail.keep>[string] | undefined, id?: string) => <div id={id} className={styles.shortStay} role="note" aria-label={`Before you drop ${nameOf(drop)}`}>
            <strong>{nameOf(drop)} is rostered in {number(lost.ownership)}% of Yahoo leagues. Another team may claim this player after the drop.</strong>
            <span>Now: this plan is {startsNet(total.games, total.starts)}{pointsLeague && `, ${signed(total.points)} proj FPts`}{partialMark} through {weekday(facts!.days.at(-1)!.date)}.</span>
            <span>Later: games after {dateLabel(facts!.days.at(-1)!.date)} are not priced here.</span>
            {keep ? <span>Keep this player instead: {startsNet(keep.netGames, keep.starts)}{pointsLeague && `, ${signed(keep.netPoints)} proj FPts${keep.conditional ? ` ${IF_MINIMUM_REACHED}` : ""}`}{keepPartial(keep) && <em className={styles.partial} title={keepPartial(keep)!}> partial</em>}. <button type="button" disabled={Boolean(selectDisabled) || losesToHold(chain, { games: keep.netGames, points: keep.netPoints, starts: keep.starts, incomplete: keep.pointsIncomplete })} onClick={() => onSelect(keep.steps)}>Keep {nameOf(drop)}</button></span>
              : <span>There is no legal version of this plan that keeps this player.</span>}
          </div>;
  const tradeoffs = chains.flatMap((option, index) => { const text = pointsTradeoff(option, chains[0]); return text ? [{ index, text }] : []; });
  const sameFirstDrop = (option: StreamingChain) => firstDrops(option).sort().join() === firstDrops(chains[0]).sort().join();
  const unplanned = (date: string) => Boolean((from && date < from) || (through && date > through));
  const optionName = (option: StreamingChain, index: number) => [index >= plan.chains.length ? `Alternative${goalsOf(option) ? ` · ${goalsOf(option)}` : ""} · ${firstDrops(option).length ? `drop ${firstDrops(option).map(nameOf).join(" + ")}` : "no drop"}` : `${grid ? option.spots : ["One", "Two", "Three", "Four"][option.spots - 1] ?? option.spots} spot${(option.spots as number) === 1 ? "" : "s"}`, ` · ${startsNet(option.netGames, startsOf(option))}${startsOf(option)?.unknownPlayerIds.length ? ` partial (start chance not known: ${startsOf(option)!.unknownPlayerIds.map(nameOf).join(", ")})` : ""}`, index >= plan.chains.length && winsOf(option).includes("points") ? ` · ${signed(option.netPoints)} FPts${option.netPoints !== null && partialText((option as StreamingChainDetail).facts?.partial ?? []) ? ` partial${(option as StreamingChainDetail).facts?.partial?.length ? ` (no projection: ${(option as StreamingChainDetail).facts!.partial.map(nameOf).join(", ")})` : ""}` : ""}` : "", plan.goalieMinimum ? ` · projected to ${meets(option) ? "meet" : "miss"} G min` : "", index === 0 ? " · suggested" : "", index === chosenIndex ? " · selected" : "", losesToHold(option) ? " · loses to holding" : ""].join("");
  const remarks = <>
    {alternative && <p className={styles.note}>{sameFirstDrop(chain) ? "Alternative with the same first drop and more projected points, not the suggested plan."
      : `Alternative with a different first drop, not the suggested plan.${bestFor(chain) ? ` Of the other first drops, it is the best for ${bestFor(chain)}.` : ""}`} Its totals are its own checked plan.</p>}
    {tradeoffs.map(({ index, text }) => <p key={index} className={styles.tradeoff}>{state.chain === index ? <>This plan {text}, compared with the suggested plan.</>
      : <>More points: another plan {text}. <button type="button" onClick={() => update({ chain: index, overrides: {} })}>See that plan</button></>}</p>)}
  </>;
  const options = <>
    {chains.length > 1 && <div className={styles.spots} role="group" aria-label="Stream spots">{chains.map((option, index) =>
      <button key={index} aria-pressed={state.chain === index} onClick={() => update({ chain: index, overrides: {} })}>
        {optionName(option, index)}</button>)}</div>}
    {remarks}
  </>, notes = <>
    {goalie && <p className={styles.totals} aria-label="Goalie minimum">{goalie.status}{swapped ? " (before swaps)" : ""}</p>}
    {loss && coversMinimum && <p className={styles.note}>It is projected to cover your goalie minimum, but {loss.loss} than holding your roster{ifReached}.</p>}
    {goalie?.tradeoff && <p className={styles.note}>{goalie.tradeoff}</p>}
  </>;
  const list = <ol className={styles.days}>{dates.filter(date => date >= today).map(date => unplanned(date) ? <li key={date} className={`${styles.day} ${styles.greyedDay}`}>
      <strong className={styles.date}>{dateLabel(date)}</strong>
      <p className={styles.hold}>Not planned · {from && date < from ? "before the plan start" : "after the planning range"}</p>
    </li> : <li key={date} className={styles.day}>
      <strong className={styles.date}>{dateLabel(date)}</strong>
      <div className={styles.moves}>{spots.map(spot => {
        const found = legOn(spot, date), label = spots.length > 1 ? `Spot ${spot + 1}: ` : "";
        if (!found) return <p key={spot} className={styles.hold}>{label}No move</p>;
        const { leg, index } = found, playerId = playerFor(index);
        if (leg.startDate !== date) return <p key={spot} className={styles.hold}>{label}HOLD {describe(playerId)} · {facts?.days.find(day => day.date === date)?.benched.includes(playerId) ? "sits: no open slot" : gameDates(index).includes(date) ? "plays" : "no game"}</p>;
        const prior = chain.legs.slice(0, index).filter(item => item.spot === spot).at(-1), drop = prior ? playerFor(chain.legs.indexOf(prior)) : leg.dropPlayerId;
        const adds = addNumber.get(index)!, soFar = running(leg.startDate), stepId = swapped ? swapped[index].id : leg.step.id, lost = facts?.drops[stepId], keep = detail.keep?.[stepId];
        const first = (chain as StreamingChainDetail).before?.[index] ?? [];
        return <div key={spot} id={`${bodyId}-${stepId}`} className={styles.add}>
          {first.map(step => <p key={step.id}>Move {nameOf(step.playerId)} to {step.reservePosition} first</p>)}
          <p><span className={styles.verb}>{label}ADD</span> {describe(playerId)} · {drop ? `DROP ${describe(drop)}` : "open roster spot, nobody dropped"}{leg.actionDate !== leg.startDate ? ` · claim ${dateLabel(leg.actionDate)}` : ""}{optionFor(index)?.waiverClearsOn ? ` · waiver claim, clears ${dateLabel(optionFor(index)!.waiverClearsOn!)}` : ""}</p>
          <small>{noAddLimit ? `${adds} adds` : `${adds}/${chain.addsAvailable} adds`} · {number(optionFor(index)?.points ?? leg.points)} proj FPts over {legGames(index)} game{legGames(index) === 1 ? "" : "s"}{soFar ? ` · ${soFar}` : ""}{optionFor(index)?.waiverClearsOn ? " · the claim may fail" : leg.step.conditional ? " · recheck availability" : ""}</small>
          {drop && (lost?.addedHere
            ? <small className={styles.dropFacts}>Drop {nameOf(drop)}: {lost.ownership === null ? "rostered share unknown" : `${number(lost.ownership)}% rostered on Yahoo`} · {plural(lost.games, "game")} left · {lost.points === null ? "FPts left unknown" : `${number(lost.points)} proj FPts left`}</small>
            : dropFacts && <small className={styles.dropFacts}>Drop {nameOf(drop)}: {dropFacts(drop)}</small>)}
          {!grid && drop && lost?.addedHere && lost.widelyRostered && shortStay(drop, lost, keep)}
          {leg.options.length > 1 && <ol className={styles.options} aria-label={`Options for ${dateLabel(leg.startDate)}`}>{leg.options.map(option =>
            <li key={option.playerId}><button aria-pressed={option.playerId === playerId} onClick={() => update({ overrides: { ...state.overrides, [index]: option.playerId } })}>
              <span>{describe(option.playerId)}</span>
              <small>{option.waiverClearsOn ? "Waivers · " : ""}{option.games} GP · {number(option.points)} proj FPts{option.recentPointsPerGame !== null ? ` · ${number(option.recentPointsPerGame)} FPts/G last ${option.recentGames ?? 10} (not ranked)` : ""}</small>
            </button></li>)}</ol>}
        </div>;
      })}</div>
    </li>)}</ol>;
  const use = <>
    {blocked && <div className={styles.gate}><small id="rso-streaming-reason" role="status">{blocked}</small>{selectDisabled && confirm}</div>}
    <button className={styles.use} aria-label={grid ? "Use this streaming plan" : undefined} disabled={Boolean(blocked)} aria-describedby={blocked ? "rso-streaming-reason" : undefined}
      onClick={() => { update({}); onSelect(swapped ?? chain.steps); }}>{grid ? "Use plan" : "Use this streaming plan"}</button>
  </>;
  if (grid) {
    const streamers: PlanGrid["streamers"] = new Map(), byDay = new Map<string, PlanMove[]>();
    const used = new Map<string, number>();
    for (const { leg, index } of ordered) {
      for (const date of dates) if (leg.startDate <= date && date <= leg.endDate) streamers.set(date, new Map([...streamers.get(date) ?? [], [playerFor(index), leg.spot]]));
      const prior = chain.legs.slice(0, index).filter(item => item.spot === leg.spot).at(-1), step = swapped ? swapped[index] : leg.step, lost = facts?.drops[step.id];
      const period = addPeriodAt?.(step.at) ?? { id: "", limit: noAddLimit || addPeriodAt ? null : chain.addsAvailable }, number = (used.get(period.id) ?? 0) + 1;
      used.set(period.id, number);
      byDay.set(leg.startDate, [...byDay.get(leg.startDate) ?? [], { stepId: step.id, spot: leg.spot, playerId: playerFor(index), dropPlayerId: (prior ? playerFor(chain.legs.indexOf(prior)) : leg.dropPlayerId) || null,
        effectiveAt: step.effectiveAt, number, limit: period.limit, claim: Boolean(optionFor(index)?.waiverClearsOn), recheck: step.conditional, addedHere: Boolean(lost?.addedHere), widelyRostered: lost?.widelyRostered ? lost.ownership : null }]);
    }
    const shown = facts && !problem ? facts : null, all = [...byDay.values()].flat(), warned = shown ? all.filter(move => move.addedHere && move.dropPlayerId) : [];
    const totalNotes = (label: string, value: NonNullable<typeof facts>["hold"]) => {
      const reason = partialText(pointsLeague && value.points !== null && value.unpriced.length ? value.unpriced : null, value.unknownStarts);
      return reason ? `${label}: ${reason}.` : null;
    };
    const missing = shown ? [partial && `${partial}.`, totalNotes("Hold", shown.hold), totalNotes("Plan", shown.plan)].filter(Boolean) : [];
    const starts = (hold: NonNullable<typeof facts>["hold"], plan: NonNullable<typeof facts>["plan"]) => {
      const delta = signedStarts(total.starts?.skaterGames ?? total.games);
      const games = `AGP ${hold.games} → ${plan.games} (${delta})`;
      if (!hold.goalieStarts && !plan.goalieStarts && !total.starts?.unknownPlayerIds.length) return games;
      const goalies = (value: typeof hold) => !value.goalieStarts && value.unknownStarts.length ? "?" : goalieStartsText(value.goalieStarts).replace(/ projected goalie starts?$/, "");
      // Equal known starts omit the optional net. Missing chances must still read as unknown.
      const change = total.starts?.goalieStarts;
      const goalieDelta = change ? signedStarts(change) : total.starts?.unknownPlayerIds.length || hold.goalieStarts !== plan.goalieStarts ? "?" : "0";
      return <><span aria-hidden="true">{games} · Proj. G starts {goalies(hold)} → {goalies(plan)} ({goalieDelta})</span>
        <span className={styles.srOnly}>Hold {hold.games} AGP, {goalies(hold)} projected goalie starts. Plan {plan.games} AGP, {goalies(plan)} projected goalie starts. Net gain {startsNet(total.games, total.starts)}</span></>;
    };
    const pts = (value: number | null, net = false) => value === null ? "?" : (net ? signed(value) : number(value)).replace(/\.0$/, "");
    const sizes = [...new Set(chains.map(option => option.spots))].sort((a, b) => a - b), named = (spots: number) => `${spots} ${spots === 1 ? "spot" : "spots"}`;
    const counts = sizes.map(size => `${named(size)} (${chains.filter(option => option.spots === size).length})`).join(" · ");
    const choice = optionName(chain, state.chain);
    const picker = chains.length > 1 && <label className={styles.picker}><span className={styles.srOnly}>Plan. {counts}</span><select value={state.chain} onChange={event => update({ chain: Number(event.target.value), overrides: {} })}>
      {sizes.map(size => <optgroup key={size} label={named(size)}>{chains.map((option, index) => option.spots === size && <option key={index} value={index}>{optionName(option, index)}</option>)}</optgroup>)}</select>
      {choice.includes("proj. G starts") && <span aria-hidden="true" className={styles.phoneChoice}>{choice.replace("proj. G starts", "G starts")}</span>}
    </label>;
    const browsing = chosenIndex >= 0 && state.chain !== chosenIndex;
    const lost = shown?.days.flatMap(day => day.displaced.map(row => `${weekday(day.date)} ${nameOf(row.playerId)}${row.points === null ? "" : ` ${row.points.toFixed(1)}`}`)) ?? [];
    return <section className={styles.itinerary} aria-label={title} data-fixed="">
      <div className={styles.planBar}><h3 className={picker ? styles.srOnly : undefined}>{picker ? title : optionName(chain, 0)}</h3>{picker}{use}{emptyStatus}</div>
      {browsing && <p className={styles.note}>You are looking at another plan. Your selected plan has not changed. <button type="button" onClick={() => update({ chain: chosenIndex, overrides: {} })}>Show my selected plan</button></p>}
      <div className={styles.against} role="group" aria-label="Plan against Hold">
        <p data-net="">
          {shown ? <>{starts(shown.hold, shown.plan)}{pointsLeague && <> · Pts {pts(shown.hold.points)} → {pts(shown.plan.points)} ({pts(total.points, true)}){ifReached}</>}</>
            : <>Net gain {checking ? "checking…" : problem ? "no totals for this mix" : <>{startsNet(total.games, total.starts)}{pointsLeague && ` · ${total.points === null ? "?" : signed(total.points)} FPts`}</>}</>}
          {" · Adds "}{chain.addsUsed}{noAddLimit ? " · no limit" : `/${chain.addsAvailable ?? "?"}`}
          {missing.length > 0 && <> · <em>partial</em> <InfoTooltip label="What the partial totals leave out" text="ⓘ">{missing.join(" ")}</InfoTooltip></>}
        </p>
        {tradeoffs.filter(({ index }) => index !== state.chain).slice(0, 1).map(({ index, text }) => <button key={index} type="button" className={styles.morePoints} title={`Another plan ${text}.`} aria-label={`See the plan with more points. It ${text}.`} onClick={() => update({ chain: index, overrides: {} })}>More points: see plan</button>)}
      </div>
      <div className={styles.aboveGrid}>{remarks}</div>{notes}
      {shown ? grid({ facts: shown, days: new Map(shown.days.map(day => [day.date, day])), moves: byDay, streamers, spots: spots.length, timeZone, pointsLeague, partialText,
        onMove: id => { setDetails(true); requestAnimationFrame(() => document.getElementById(`${bodyId}-${id}`)?.scrollIntoView?.({ block: "nearest" })); } })
        : <p className={styles.note} role="status">{problem ?? "This plan has no day-by-day result to draw. Its moves are listed below."}</p>}
      <div className={styles.belowGrid}>{remarks}</div>{partialNote}
      {lost.length > 0 && <p className={styles.note}>Starts this plan gives up: {lost.join(", ")}. The nets above already count them.</p>}
      {warned.map(move => { const drop = move.dropPlayerId!, day = all.find(other => other.playerId === drop);
        return move.widelyRostered !== null ? <div key={move.stepId}><p className={styles.warnDay}>{dateLabel(planningDay(move.effectiveAt))}: drop {nameOf(drop)}</p>{shortStay(drop, shown!.drops[move.stepId], detail.keep?.[move.stepId])}</div>
          : <p key={move.stepId} className={styles.note}>{weekday(planningDay(move.effectiveAt))} drops {nameOf(drop)}, added{day ? ` ${weekday(planningDay(day.effectiveAt))}` : " by this plan"}. You may not get that player back.</p>; })}
      <details className={styles.moveList} open={details} onToggle={event => setDetails(event.currentTarget.open)}><summary>Move details and other pickups</summary>{list}</details>
      {plan.bestFound && <p className={styles.note}>Best plan found. Not every possible sequence was checked.</p>}
    </section>;
  }
  return section(<>
    {options}
    <p className={styles.totals} aria-label="Streaming totals">Adds {noAddLimit ? `${chain.addsUsed} · no add limit` : `${chain.addsUsed}/${chain.addsAvailable}`} · {checking ? "checking totals…" : problem ? "no totals for this mix" : `${startsNet(total.games, total.starts)} · ${signed(total.points)} proj FPts${swapped ? " (checked after swaps)" : ""}`}{partialMark}</p>
    {partialNote}
    {notes}
    {list}
    {use}
    {plan.bestFound && <p className={styles.note}>Best plan found. Not every possible sequence was checked.</p>}
    <p className={styles.note}>Ranked for each goal on projections only: projected fantasy points over the games each player would start, or active games added for most starts. Last-10 form is shown for reference and never ranks.</p>
  </>);
}
