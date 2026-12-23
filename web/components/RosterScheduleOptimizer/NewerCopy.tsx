import { useEffect, useRef } from "react";
import type { PlanningContext } from "lib/rosterScheduleOptimizer/planningTypes";
import styles from "./MatchupContinues.module.scss";

type Dates = Pick<PlanningContext, "startDate" | "endDate">;
const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
export const dateSpan = ({ startDate, endDate }: Dates) => `${day(startDate)}–${day(endDate)}`;

/** Offers newer changes to this matchup stored under other dates; once open, the way back. Nothing changes until a button is pressed. */
export default function NewerCopy({ current, copy, from, onOpen, onBack, onDismiss }: { current: Dates; copy: Dates | null; from: Dates | null; onOpen: () => void; onBack: () => void; onDismiss: () => void }) {
  const action = useRef<HTMLButtonElement>(null), opened = useRef(false);
  // The pressed button is gone after opening, so the keyboard lands on the way back.
  useEffect(() => { if (from && !opened.current) action.current?.focus(); opened.current = from !== null; }, [from]);
  if (!copy && !from) return null;
  return <section className={styles.offer} aria-label="Newer changes">
    <p role="status">{from ? `You're looking at your newer changes (${dateSpan(current)}). Your other plan is still saved.` : "You have newer changes to this matchup from another tab or an older version."}</p>
    <div><button ref={action} type="button" onClick={from ? onBack : onOpen}>{from ? `Back to ${dateSpan(from)}` : `Open newer changes (${dateSpan(copy!)})`}</button> <button type="button" className={styles.quiet} onClick={onDismiss}>{from ? "Stay here" : "Keep this plan"}</button></div>
  </section>;
}
