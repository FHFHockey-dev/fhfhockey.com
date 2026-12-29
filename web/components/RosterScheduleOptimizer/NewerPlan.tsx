import { useEffect, useRef } from "react";
import { dateSpan } from "./NewerCopy";
import type { PlanningContext } from "lib/rosterScheduleOptimizer/planningTypes";
import styles from "./MatchupContinues.module.scss";

/** Another tab or device, or this browser's own second copy, has a different version of this plan. Nothing is replaced until a button is pressed. */
export default function NewerPlan({ from, differs, zone, unsaved, newer = true, dates, onKeep, onLoad, onSettled }: { from: "tab" | "account" | "copies"; differs?: string; zone?: string; unsaved?: boolean; newer?: boolean; dates?: Pick<PlanningContext, "startDate" | "endDate">; onKeep: () => void; onLoad: () => void; onSettled: () => void }) {
  const pressed = useRef(false), settled = useRef(onSettled);
  settled.current = onSettled;
  // A choice that couldn't be stored leaves the notice, and the keyboard, where they are.
  useEffect(() => () => { if (pressed.current) setTimeout(() => settled.current(), 0); }, []);
  const choose = (act: () => void) => () => { pressed.current = true; act(); };
  return <section className={styles.offer} aria-label="Newer plan">
    <p role="status">{from === "copies" ? `RSO stored two versions of this plan in this browser, ${zone ? `one of them saved under ${zone}, ` : ""}and they don't match: ${differs}. Pick the one to keep.${unsaved ? " Your changes here aren't saved yet." : ""} Undo brings back the other.`
      : from === "tab" ? `This plan changed in another tab.${unsaved ? " Your changes here aren't saved yet." : ""} Undo brings back the one you don't pick.`
      : newer ? `You saved a newer version of this plan to your account${dates ? ` (${dateSpan(dates)})` : ""}.`
        : "Your account has a different version of this plan. Saving would replace it."}</p>
    <div><button type="button" onClick={choose(onLoad)}>{from === "copies" ? "Load the other" : newer ? "Load newer" : "Load that one"}</button> <button type="button" className={styles.quiet} onClick={choose(onKeep)}>{from === "copies" ? "Keep this one" : "Keep mine"}</button></div>
  </section>;
}
