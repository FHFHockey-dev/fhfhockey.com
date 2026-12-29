import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { MoveCheck, PlanCheckRequest } from "lib/rosterScheduleOptimizer/planCheck";
import type { PreviewAsk } from "lib/rosterScheduleOptimizer/movePreview";
import type { NextDrop } from "lib/rosterScheduleOptimizer/nextDrop";
import type { PlanningObjective, PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import { IF_MINIMUM_REACHED } from "lib/rosterScheduleOptimizer/pointsComparison";
import { moveName, signedPoints, type PlanGrid, type PlanMove } from "./planGrid";
import { dayText, startsText } from "./TodayMoves";
import styles from "./TrySwap.module.scss";

/** A swap the manager previews (P10 case 3.3, TJ #497; Preview, TJ Dec 28, 2026). `canUse` is the card's own verdict on
 * choosing it; `later` marks a move Today lists for a later day, which is only shown there. */
export type SwapTrial = { steps: PlanStep[]; canUse: boolean; later?: boolean };
type Props = { trial: SwapTrial; objective: PlanningObjective; check?: (request: PlanCheckRequest) => Promise<MoveCheck | null>; ask: PreviewAsk;
  dates: string[]; nameOf: (id: string) => string; timeZone: string; pointsLeague: boolean; partialText: PlanGrid["partialText"]; limitAt: (instant: string) => number | null; claims: (id: string) => boolean;
  /** Moves already chosen, which using this swap would replace. */ chosen: number;
  unavailable: string | null; onUse: () => void; onStop: () => void; grid: (plan: PlanGrid) => ReactNode; /** The week without the move, while there is nothing else to show. */ plain?: ReactNode;
  /** Who would be dropped next, for the roster beside it; undefined once nothing is previewed. */ onNext?: (next: NextDrop | undefined) => void;
  /** Where the box stands; without it, over the week. */ slot?: HTMLElement | null; /** The card that was pressed is out of sight: the box takes the keyboard. */ focusBox?: boolean };

/** The trial's moves as the week grid draws them: each pickup holds his own spot until a later move of the trial drops him. */
export function trialGrid(steps: PlanStep[], facts: NonNullable<MoveCheck["facts"]>, { dates, timeZone, pointsLeague, partialText, limitAt, claims }: Pick<Props, "dates" | "timeZone" | "pointsLeague" | "partialText" | "limitAt" | "claims">): PlanGrid {
  const adds = steps.filter(step => step.type === "add"), streamers: PlanGrid["streamers"] = new Map(), moves = new Map<string, PlanMove[]>(), left = (id: string) => steps.filter(step => step.dropPlayerId === id).map(step => planningDay(step.effectiveAt)).sort()[0];
  adds.forEach((step, spot) => {
    const from = planningDay(step.effectiveAt), until = left(step.playerId), lost = facts.drops[step.id];
    for (const date of dates) if (date >= from && (!until || date < until)) streamers.set(date, new Map([...streamers.get(date) ?? [], [step.playerId, spot]]));
    moves.set(from, [...moves.get(from) ?? [], { stepId: step.id, spot, playerId: step.playerId, dropPlayerId: step.dropPlayerId ?? null, effectiveAt: step.effectiveAt, number: spot + 1, limit: limitAt(step.at),
      claim: claims(step.playerId), recheck: step.conditional, addedHere: Boolean(lost?.addedHere), widelyRostered: lost?.widelyRostered ? lost.ownership : null }]);
  });
  return { facts, days: new Map(facts.days.map(day => [day.date, day])), moves, streamers, spots: adds.length, timeZone, pointsLeague, partialText };
}

const from = (step: PlanStep) => `from ${dayText(planningDay(step.effectiveAt))}`;
/** Who would be dropped next, and why this one. It only says so: nothing is chosen or dropped by it. */
function NextLine({ next, nameOf }: { next: NextDrop; nameOf: Props["nameOf"] }) {
  if (next.playerId === null) return <p><b>Next drop:</b> none, {next.reason === "no_adds" ? "this move uses your last add." : "nobody on your roster may be dropped by then."}</p>;
  const { pointsLeft: points, source, spared } = next, left = points === null ? "" : `, ${points.toFixed(1)} pts left`;
  return <p><b>Next drop after that:</b> <b>{nameOf(next.playerId)}</b>{next.because ? ", just added, but confirmed out of every game left this week."
    : source === "plan" ? `${left}, as in the suggested week plan.` : source === "only_one" ? `${left}. Just added, but nobody else may be dropped.`
      : points === null ? ", the fewest starts left on your roster by then." : `${left}, the fewest on your roster by then.`}
    {spared && ` ${nameOf(spared.playerId)} would have fewer${spared.pointsLeft === null ? "" : `, ${spared.pointsLeft.toFixed(1)}`}, but is protected ${spared.until ? `until the first game for you, on ${dayText(spared.until.date)}` : "while a game is left to play"}.`}</p>;
}

/** Shows a swap in the week without choosing it: nothing here writes the plan until "Choose". */
export default function TrySwap({ trial, objective, check, ask, nameOf, chosen, unavailable, onUse, onStop, grid, plain, onNext, slot, focusBox = false, ...week }: Props) {
  const [verdict, setVerdict] = useState<{ trial: SwapTrial; check: Props["check"]; result: MoveCheck | null } | null>(null), box = useRef<HTMLElement>(null), weekView = useRef<HTMLDivElement>(null);
  // The page builds the question anew each time; it counts as a new one only when its content changes.
  const askKey = JSON.stringify(ask), preview = useMemo(() => JSON.parse(askKey) as PreviewAsk, [askKey]);
  useEffect(() => {
    let live = true;
    const settle = (result: MoveCheck | null) => { if (live) setVerdict({ trial, check, result }); };
    (check ? check({ steps: trial.steps, objective, preview }) : Promise.resolve(null)).then(settle, () => settle(null));
    return () => { live = false; };
  }, [trial, objective, check, preview]);
  const settled = verdict?.trial === trial && verdict.check === check, result = settled ? verdict.result : null, facts = result?.facts, next = facts && result?.next;
  useEffect(() => { onNext?.(next); return () => onNext?.(undefined); }, [next, onNext]);
  useEffect(() => { box.current?.scrollIntoView?.({ block: "nearest" }); if (focusBox) box.current?.focus({ preventScroll: true }); }, [trial, focusBox, slot]);
  // The added player may sit below the part of the week in sight. On a phone the box comes first, and the page stays with it.
  useEffect(() => { if (facts && !focusBox) weekView.current?.querySelector("[data-move]")?.scrollIntoView?.({ block: "nearest" }); }, [facts, focusBox]);
  const moves = trial.steps.map(step => <span key={step.id}>{step.type === "reserve" ? <><b>{nameOf(step.playerId)}</b> to {step.reservePosition}</> : step.type === "drop" ? <><b>{nameOf(step.playerId)}</b> out {from(step)}</>
    : <><b>{nameOf(step.playerId)}</b> in {from(step)}, {step.dropPlayerId ? <><b>{nameOf(step.dropPlayerId)}</b> out</> : "nobody out"}</>}</span>);
  const partial = facts ? week.partialText(week.pointsLeague && result!.netPoints !== null ? facts.partial : null, result!.starts?.unknownPlayerIds) : null, points = result?.netPoints ?? null;
  const blocked = !facts ? null : unavailable ?? (result!.budgetUnknown ? "Adds left for these dates are unknown. Set them in League rules to use this swap." : !trial.canUse ? "This swap can't be used. Its card in Best Fit says why." : null);
  const note = !facts ? null : trial.later ? "To choose it, press Full Week in Best Fit." : blocked ?? (chosen > 0 ? `Choosing it replaces the ${chosen === 1 ? "move" : `${chosen} moves`} you chose earlier. Undo brings ${chosen === 1 ? "it" : "them"} back.` : null);
  const bar = <section ref={box} tabIndex={-1} className={styles.bar} aria-label="Preview">
    <strong className={styles.tag}>PREVIEW, not saved</strong>
    <p role="status">{moves.flatMap((move, index) => index ? ["; ", move] : [move])}. {facts && "The other days are worked out again. "}Your plan hasn&apos;t changed.</p>
    <div className={styles.actions}>{facts && !trial.later && <button type="button" className={styles.use} disabled={Boolean(blocked)} aria-describedby={note ? "rso-trial-note" : undefined} aria-label={moveName("Choose", trial.steps.filter(step => step.type === "add").map(step => nameOf(step.playerId)), trial.steps.flatMap(step => step.type === "drop" ? nameOf(step.playerId) : step.dropPlayerId ? nameOf(step.dropPlayerId) : []))} onClick={onUse}>Choose</button>}<button type="button" className={styles.back} onClick={onStop}>Go back</button></div>
    {!settled ? <p className={styles.fact}>Working out the week with this move…</p> : !result ? <p className={styles.fact}>This swap can&apos;t be checked right now, so there is nothing to show.</p>
      : !facts ? <p className={styles.fact}>{unavailable ? <>This move can&apos;t be shown yet. <span>{unavailable}</span></> : "This swap breaks a league rule with your roster as it is now."}</p>
        : <div className={styles.fact}><p><b>What changes:</b> {week.pointsLeague && <><b data-sign={points === null || Math.abs(points) < 0.05 ? undefined : points > 0 ? "up" : "down"}>{points === null ? "points unknown" : `${signedPoints(points)} pts`}</b>{points !== null && facts.conditional && ` ${IF_MINIMUM_REACHED}`}, </>}
          {startsText({ games: result.netGames, points, ...(result.starts ? { starts: result.starts } : {}) }).replace(/-(?=\d)/g, "−")}{partial && <em title={partial}> partial</em>}, compared with making no moves. Each day in the week shows its own change.</p>
        {next && <NextLine next={next} nameOf={nameOf} />}</div>}
    {note && <p id="rso-trial-note" className={styles.note}>{note}</p>}
  </section>;
  return <div ref={weekView} className={styles.trial}>{slot ? createPortal(bar, slot) : bar}{facts ? grid(trialGrid(trial.steps, facts, week)) : plain}</div>;
}
