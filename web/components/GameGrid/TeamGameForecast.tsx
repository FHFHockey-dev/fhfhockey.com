import type { TeamCategory, TeamGameTotals } from "lib/gameGridForecasts/teamCategoryTotals";
import styles from "./TeamDetails.module.scss";

const CATEGORIES: ReadonlyArray<[TeamCategory, string]> = [["G", "Goals"], ["A", "Assists"], ["SOG", "Shots on goal"],
  ["PPP", "Power-play points"], ["HIT", "Hits (early estimate)"], ["BLK", "Blocked shots (early estimate)"],
  ["PIM", "Penalty minutes (season average)"]];
const EDITION_STATE = { current: "Latest update.", pending: "A newer update is on the way.",
  last_good: "Last good forecast; a newer update has not arrived.", held: "A newer update is being held back.",
  failed: "A newer update failed.", unknown: "Update status unknown.", unavailable: "Update status unknown." } as const;

function age(issuedAt: string, now: Date) {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(issuedAt)) / 60_000));
  const [value, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 2880 ? [Math.floor(minutes / 60), "hour"]
    : [Math.floor(minutes / 1440), "day"];
  return `${value} ${unit}${value === 1 ? "" : "s"} ago`;
}
const issued = (value: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short",
  day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(value));

export const readSentence = (readAt: string) => "Numbers read at " + issued(readAt) + ".";

/** One upcoming game's team totals. Missing is never shown as zero, and a partial sum is labelled as one. */
export default function TeamGameForecast({ gameId, totals, readAt, checkedAt }: {
  gameId: number; totals: TeamGameTotals | null; readAt: string | null; checkedAt: Date;
}) {
  const none = !totals || Object.values(totals.categories).every(item => item.status === "no_forecast");
  return (
    <div role="group" aria-label={`Game ${gameId} team forecast`}>
      {none ? <p className={styles.metadata}>No forecast yet for this game.</p> : (
        <dl className={styles.gameCategories}>
          {CATEGORIES.map(([key, name]) => {
            const item = totals.categories[key];
            const partial = item.status === "partial" || (item.status === "total" && item.counted < item.expected);
            const skaters = `${item.counted} of ${item.expected} skaters`;
            return (
              <div key={key} className={styles.category}>
                <dt>{name}</dt>
                <dd>{item.value !== null ? item.value.toFixed(1) : item.status === "no_forecast" ? "—" : "Unavailable"}</dd>
                <dd className={styles.coverage}>
                  {item.status === "no_forecast" ? "No forecast yet"
                    : partial ? `Partial: ${skaters}.` : item.status === "total" ? skaters
                    // A number that is not shown always comes with its reason.
                    : item.counted === 0 ? "The forecasts for this game do not agree."
                    : item.reason === "conflicting_lines" ? `${skaters}, but one has two different forecasts.`
                    : `${skaters}, but their forecast ice time does not fit one game.`}
                  {item.status !== "unavailable" && item.duplicates > 0 && ` Duplicate forecast lines: ${item.duplicates}.`}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {totals?.edition && readAt && <p className={styles.metadata}>{readSentence(readAt)}</p>}
      {totals?.edition && <p className={styles.metadata}>
        Forecast issued {issued(totals.edition.issuedAt)} ({age(totals.edition.issuedAt, checkedAt)}). {EDITION_STATE[totals.edition.state]}
      </p>}
      {totals?.edition && totals.ruledOut.length > 0 && <p className={styles.metadata}>
        Ruled out by the forecast, not counted: {totals.ruledOut.map(item => item.name).join(", ")}.
      </p>}
      {totals?.edition && <p className={styles.metadata}>Later news is not included.</p>}
    </div>
  );
}
