import type { GameForecastPoints } from "lib/rosterScheduleOptimizer/planning";
import type { MissingValue } from "lib/rosterScheduleOptimizer/missingValues";
import styles from "./SlotWeekGrid.module.scss";

type Props = { points: GameForecastPoints; goalie: boolean; tier?: "high" | "mid" | "low";
  /** Why the counted points are unknown (TJ #331); it replaces the generic "no projection" text. */
  missing?: MissingValue | null };
const formatted = (value: number | null) => typeof value === "number" && Number.isFinite(value) ? value.toFixed(1) : "—";

export default function ForecastPoints({ points, goalie, tier, missing }: Props) {
  const expected = formatted(points.expected);
  const ifStarts = formatted(points.ifStarts);
  if (!goalie && typeof points.ifDresses === "number" && Number.isFinite(points.ifDresses)) {
    const value = formatted(points.ifDresses);
    return <span className={styles.forecastPoints}>
      <span className={styles.conditionalPoints} aria-label={`Fantasy points if dressed: ${value}`}
        title={missing ? `Projected points if dressed. ${missing.text}` : "Projected points if he plays. He isn't confirmed to play, so they don't count in your lineup total."}>
        {value}<small> if dressed</small>
      </span>
    </span>;
  }
  return <span className={styles.forecastPoints} data-goalie={goalie ? "" : undefined}>
    <span className={styles.points} data-tier={expected === "—" ? undefined : tier}
      title={expected === "—" ? missing?.text ?? "No projection for this game."
        : goalie ? `Projected points for this game, counting the chance he starts.${ifStarts === "—" ? "" : ` If he starts: ${ifStarts}.`}`
          : "Projected fantasy points for this game, using your league's scoring."}
      aria-label={`Expected fantasy points: ${expected === "—" ? missing ? `unknown. ${missing.text}` : "unavailable" : expected}`}>
      {expected}{goalie && <small> exp</small>}
    </span>
    {goalie && <span className={styles.conditionalPoints}
      title={ifStarts === "—" ? "No projection if he starts."
        : "Projected points if he starts. Not added to the expected points."}
      aria-label={`Fantasy points if starts: ${ifStarts === "—" ? "unavailable" : ifStarts}`}>
      {ifStarts}<small> if GS</small>
    </span>}
  </span>;
}
