import type { PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import { dayText } from "./TodayMoves";
import styles from "./ChosenMoves.module.scss";

export const SUGGESTED_NOT_SAVED = "Suggested moves aren't saved until you choose one.";
/** Whether a suggested move is one of the chosen: the same add and the same drop. */
export const isChosen = (steps: readonly PlanStep[], chosen: readonly PlanStep[]) => { const adds = steps.filter(step => step.type === "add");
  return adds.length > 0 && adds.every(step => chosen.some(row => row.type === "add" && row.playerId === step.playerId && (row.dropPlayerId ?? null) === (step.dropPlayerId ?? null))); };

/** What the manager has chosen for the week on show, told apart from what is only suggested (TJ, Dec 28, 2026). `stored`: the
 * plan is on this device; false: it couldn't be; null: not known yet, so nothing is claimed. */
export default function ChosenMoves({ steps, nameOf, stored, over, takeBack }: { steps: readonly PlanStep[]; nameOf: (id: string) => string; stored: boolean | null; over: boolean; takeBack: () => void }) {
  if (!steps.length) return <section aria-label="Chosen moves" className={styles.chosen}><p><b>No moves chosen yet.</b> {SUGGESTED_NOT_SAVED}</p></section>;
  return <section aria-label="Chosen moves" className={styles.chosen} data-chosen="">
    <strong className={styles.tag}>CHOSEN{stored === null ? "" : stored ? ", saved on this device" : ", not saved"}</strong>
    <ul>{[...steps].sort((a, b) => Date.parse(a.effectiveAt) - Date.parse(b.effectiveAt)).map(step => <li key={step.id}>{step.type === "reserve" ? <>Move <b>{nameOf(step.playerId)}</b> to {step.reservePosition}</> : step.type === "drop" ? <>Drop <b>{nameOf(step.playerId)}</b></>
      : <>Add <b>{nameOf(step.playerId)}</b>{step.dropPlayerId && <>, drop <b>{nameOf(step.dropPlayerId)}</b></>}</>}, from {dayText(planningDay(step.effectiveAt))}.</li>)}</ul>
    {!over && <button type="button" className={styles.back} onClick={takeBack}>Take {steps.length === 1 ? "it" : "them"} back</button>}
  </section>;
}
