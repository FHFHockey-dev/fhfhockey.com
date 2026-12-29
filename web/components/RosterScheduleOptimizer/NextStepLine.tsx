import { useId, useState, type ReactNode } from "react";
import type { NextStep, StepKind } from "./nextStep";
import styles from "./NextStepLine.module.scss";

/** These speak for themselves; everything else is introduced as the next step. */
const PLAIN: ReadonlySet<StepKind> = new Set(["week_over", "two_plans", "access", "out_of_date"]);

/** The one line on top of the page (TJ, Dec 28, 2026): the single next step, with its field or button in it. What else waits
 * stands behind "N more". It words nothing itself, so a warning reads exactly as the page wrote it. */
export default function NextStepLine({ always, line, rest, notes, more, stand }: NextStep & { /** Where roster, rules, free agents and projections stand. */ stand?: ReactNode }) {
  const [open, setOpen] = useState(false), list = useId(), unfolded = open && more > 0;
  if (!always.length && !line && !more) return null;
  return <div className={styles.steps} role="group" aria-label="Next step">
    {always.map(step => <div key={step.id} className={styles.always} role="alert">{step.content}</div>)}
    {(line || more > 0) && <div className={styles.line}>
      {line && <div key={line.id} role={line.alert ? "alert" : "status"} className={styles.step}>{!PLAIN.has(line.kind) && <strong>Next: </strong>}<span className={styles.words}>{line.content}</span></div>}
      {more > 0 && <button type="button" className={styles.more} aria-expanded={unfolded} aria-controls={unfolded ? list : undefined} onClick={() => setOpen(!unfolded)}>{more} more</button>}
    </div>}
    {unfolded && <div id={list} className={styles.rest}>
      {rest.length > 0 && <><h3>Also to do</h3><ul>{rest.map(step => <li key={step.id}>{step.content}</li>)}</ul></>}
      {stand}
      {notes.length > 0 && <><h3>Good to know</h3><ul>{notes.map(note => <li key={note.id}>{note.content}</li>)}</ul></>}
    </div>}
  </div>;
}
