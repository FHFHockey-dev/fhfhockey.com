import { useEffect, useState, type ReactNode } from "react";
import type { PlanCheck } from "lib/rosterScheduleOptimizer/planning";
import type { PlanningObjective, PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import { IF_MINIMUM_REACHED } from "lib/rosterScheduleOptimizer/pointsComparison";
import { signed, startsNet, type PlanGrid, type PlanMove } from "./planGrid";
import styles from "./TrySwap.module.scss";

/** A swap the manager is trying (P10 case 3.3, TJ #497). `canUse` is the card's own verdict on choosing it. */
export type SwapTrial = { steps: PlanStep[]; canUse: boolean };
type Props = { trial: SwapTrial; objective: PlanningObjective; check?: (request: { steps: PlanStep[]; objective: PlanningObjective }) => Promise<PlanCheck | null>;
  dates: string[]; nameOf: (id: string) => string; timeZone: string; pointsLeague: boolean; partialText: PlanGrid["partialText"]; limitAt: (instant: string) => number | null; claims: (id: string) => boolean;
  /** Moves already chosen, which using this swap would replace. */ chosen: number;
  unavailable: string | null; onUse: () => void; onStop: () => void; grid: (plan: PlanGrid) => ReactNode };

/** The trial's moves as the week grid draws them: each pickup holds his own spot until a later move of the trial drops him. */
export function trialGrid(steps: PlanStep[], facts: NonNullable<PlanCheck["facts"]>, { dates, timeZone, pointsLeague, partialText, limitAt, claims }: Pick<Props, "dates" | "timeZone" | "pointsLeague" | "partialText" | "limitAt" | "claims">): PlanGrid {
  const adds = steps.filter(step => step.type === "add"), streamers: PlanGrid["streamers"] = new Map(), moves = new Map<string, PlanMove[]>(), left = (id: string) => steps.filter(step => step.dropPlayerId === id).map(step => planningDay(step.effectiveAt)).sort()[0];
  adds.forEach((step, spot) => {
    const from = planningDay(step.effectiveAt), until = left(step.playerId), lost = facts.drops[step.id];
    for (const date of dates) if (date >= from && (!until || date < until)) streamers.set(date, new Map([...streamers.get(date) ?? [], [step.playerId, spot]]));
    moves.set(from, [...moves.get(from) ?? [], { stepId: step.id, spot, playerId: step.playerId, dropPlayerId: step.dropPlayerId ?? null, effectiveAt: step.effectiveAt, number: spot + 1, limit: limitAt(step.at),
      claim: claims(step.playerId), recheck: step.conditional, addedHere: Boolean(lost?.addedHere), widelyRostered: lost?.widelyRostered ? lost.ownership : null }]);
  });
  return { facts, days: new Map(facts.days.map(day => [day.date, day])), moves, streamers, spots: adds.length, timeZone, pointsLeague, partialText };
}

/** Shows a swap in the week without choosing it: nothing here writes the plan until "Use this swap". */
export default function TrySwap({ trial, objective, check, nameOf, chosen, unavailable, onUse, onStop, grid, ...week }: Props) {
  const [verdict, setVerdict] = useState<{ trial: SwapTrial; check: Props["check"]; result: PlanCheck | null } | null>(null);
  useEffect(() => {
    let live = true;
    const settle = (result: PlanCheck | null) => { if (live) setVerdict({ trial, check, result }); };
    (check ? check({ steps: trial.steps, objective }) : Promise.resolve(null)).then(settle, () => settle(null));
    return () => { live = false; };
  }, [trial, objective, check]);
  const settled = verdict?.trial === trial && verdict.check === check, result = settled ? verdict.result : null, facts = result?.usable ? result.facts : undefined;
  const words = trial.steps.map(step => step.type === "reserve" ? `move ${nameOf(step.playerId)} to ${step.reservePosition}` : step.type === "drop" ? `drop ${nameOf(step.playerId)}` : `add ${nameOf(step.playerId)}${step.dropPlayerId ? `, drop ${nameOf(step.dropPlayerId)}` : ""}`).join("; ");
  const partial = result && facts ? week.partialText(week.pointsLeague && result.netPoints !== null ? facts.partial : null, result.starts?.unknownPlayerIds) : null;
  const blocked = unavailable ?? (!settled || !facts ? null : !trial.canUse ? "This swap can't be used. Its card in Best Fit says why." : null);
  return <section className={styles.trial} aria-label="Trying a swap">
    <div className={styles.bar}>
      <p role="status"><strong>Trying: {words}.</strong> {!settled ? "Checking it against your league rules…" : !result ? "This swap can't be checked right now, so there is nothing to show." : !facts ? "This swap breaks a league rule with your roster as it is now."
        : <>Against holding your roster: <b>{startsNet(result.netGames, result.starts)}</b>{week.pointsLeague && <>, <b>{result.netPoints === null ? "points unknown" : `${signed(result.netPoints, 1)} FPts${facts.conditional ? ` ${IF_MINIMUM_REACHED}` : ""}`}</b></>}{partial && <em title={partial}> partial</em>}.</>} Your plan hasn&apos;t changed.</p>
      <div className={styles.actions}><button type="button" onClick={onStop}>Stop trying</button>{facts && <button type="button" disabled={Boolean(blocked)} aria-describedby={blocked || chosen ? "rso-trial-note" : undefined} onClick={onUse}>Use this swap</button>}</div>
    </div>
    {facts && (blocked || chosen > 0) && <p id="rso-trial-note" className={styles.note}>{blocked ?? `Using it replaces the ${chosen === 1 ? "move" : `${chosen} moves`} you chose earlier. Undo brings ${chosen === 1 ? "it" : "them"} back.`}</p>}
    {facts && grid(trialGrid(trial.steps, facts, week))}
  </section>;
}
