import type { UnpricedStart } from "lib/rosterScheduleOptimizer/missingValues";
import styles from "./RosterScheduleOptimizer.module.scss";

const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** What a partial points total leaves out (TJ #331): starts with no projection, and `without`, a scored stat nothing projects. Folded to one line, so the lineup grid keeps its height. */
export default function UnpricedStarts({ starts, nameOf, without = null }: { starts: UnpricedStart[]; nameOf: (id: string) => string; without?: string | null }) {
  if (!starts.length) return without ? <p className={styles.planFromNote}>{`Projected points are ${without}, which we don't project.`}</p> : null;
  return <details className={styles.settings}>
    <summary>{`Projected points leave out ${starts.length} player${starts.length === 1 ? "" : "s"}`}</summary>
    <ul>{starts.map(row => <li key={row.playerId}>{nameOf(row.playerId)} · {row.dates.map(dayLabel).join(", ")} · {row.missing.short}</li>)}</ul>
    <p>These starts still count as active games.{without && ` All points are ${without}, which we don't project.`}</p>
  </details>;
}
