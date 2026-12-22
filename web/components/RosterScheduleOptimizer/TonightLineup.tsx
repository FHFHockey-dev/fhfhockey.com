import { canEligibilityOccupySlot, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import type { LineupEvidence } from "lib/rosterScheduleOptimizer/shownLineups";
import type { ActiveSlotInstance } from "lib/rosterScheduleOptimizer/types";
import type { PlanningPlayer } from "lib/rosterScheduleOptimizer/planningTypes";
import styles from "./TonightLineup.module.scss";

type Props = {
  evidence: LineupEvidence[]; players: PlanningPlayer[]; slots: readonly ActiveSlotInstance[]; readOnly: boolean;
  /** The day planning starts from while tonight is unsettled; null when no later day is left in these dates. */
  planFrom: string | null;
  confirmAll: () => void; setSpot: (row: LineupEvidence, slotId: string | null) => void;
};
const LABEL = { confirmed: "Confirmed", assumed: "Assumed", unknown: "Not known" } as const;
const spot = (slotId: string | null) => slotId === null ? "Sat out" : slotId.replace(/#1$/, "").replace("#", " ");
const time = (instant: string) => new Date(instant).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** TJ #312: who was in a manual league's lineup when tonight's games locked. RSO can only assume the lineup it last showed,
 * so it says which spots are assumed, confirmed or not known, and plans from the next day until every one is settled. */
export default function TonightLineup({ evidence, players, slots, readOnly, planFrom, confirmAll, setSpot }: Props) {
  const open = evidence.filter(row => row.state !== "confirmed");
  if (!open.length) return null;
  const assumed = evidence.filter(row => row.state === "assumed"), shown = assumed.map(row => row.shownAt!).sort();
  const find = (id: string) => players.find(player => player.id === id);
  const times = [...new Set([shown[0], shown.at(-1)].filter((value): value is string => Boolean(value)).map(time))].join(" and ");
  return <section className={styles.tonight} aria-label="Lineup for games already started">
    <p>{assumed.length ? `Some games have started. RSO is assuming the lineup it showed at ${times}. Is that who you played?`
      : "Some games have started, and RSO didn't show a lineup before they locked. Who did you play?"}
      {" "}{planFrom ? `Until you answer, moves are planned from ${day(planFrom)}.` : "Until you answer, no move can be suggested for these dates."} Assumed spots don&apos;t count toward your points or goalie starts.</p>
    {assumed.length > 0 && <button type="button" className={styles.confirm} disabled={readOnly} onClick={confirmAll}>Yes, that&apos;s my lineup</button>}
    <ul>{evidence.map(row => {
      const player = find(row.playerId), name = player?.name ?? "Unmatched player", eligibility = player && normalizeEligibility(player.eligiblePositions);
      return <li key={`${row.playerId}:${row.gameId}`} data-state={row.state}><span>{name}</span><span className={styles.state}>{LABEL[row.state]}</span>
        <select aria-label={`Where ${name} played`} disabled={readOnly} value={row.state === "unknown" ? "" : row.slotId ?? "sat"} onChange={event => setSpot(row, event.target.value === "sat" ? null : event.target.value)}>
          {row.state === "unknown" && <option value="" disabled>Choose</option>}
          {slots.filter(slot => slot.id === row.slotId || eligibility && canEligibilityOccupySlot(eligibility, slot.type)).map(slot => <option key={slot.id} value={slot.id}>{spot(slot.id)}</option>)}
          <option value="sat">Sat out</option></select></li>;
    })}</ul>
  </section>;
}
