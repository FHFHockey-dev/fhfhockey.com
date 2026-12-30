import type { CategoryTotal, TeamCategory, TeamGameTotals } from "lib/gameGridForecasts/teamCategoryTotals";
import { QUARTERS, type Shades } from "./utils/forecastShades";
import styles from "./TeamDetails.module.scss";

const CATEGORIES: ReadonlyArray<[TeamCategory, string, string]> = [
  ["G", "Goals", "Goals"], ["A", "Assists", "Assists"], ["SOG", "Shots", "Shots on goal"],
  ["PPP", "PPP", "Power-play points"], ["HIT", "Hits*", "Hits (early estimate)"],
  ["BLK", "Blocks*", "Blocked shots (early estimate)"], ["PIM", "PIM†", "Penalty minutes (season average)"],
];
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
export const issueTime = (value: string, now: Date) => `Forecast issued ${issued(value)} (${age(value, now)})`;

function partial(item: CategoryTotal) {
  return item.status === "partial" || (item.status === "total" && item.counted < item.expected);
}

/** The eighth cell summarizes the lineup. Each category keeps its own count and missing-data reason. */
export default function TeamGameForecast({ gameId, totals, ownClock, checkedAt, shades }: {
  gameId: number; totals: TeamGameTotals | null; ownClock: boolean; checkedAt: Date; shades?: Shades;
}) {
  const categories: CategoryTotal[] = totals ? Object.values(totals.categories) : [];
  const none = categories.every(item => item.status === "no_forecast");
  const counts = categories.filter(item => item.value !== null);
  const first = counts[0];
  const varied = counts.some(item => item.counted !== first?.counted || item.expected !== first?.expected);
  const edition = totals?.edition;
  return (
    <div role="group" aria-label={`Game ${gameId} team forecast`} className={styles.forecast}>
      {!totals || none ? <p className={styles.none}>No forecast yet for this game.</p> : (
        <dl className={styles.gameCategories}>
          {CATEGORIES.map(([key, name, fullName]) => {
            const item = totals.categories[key];
            const skaters = `${item.counted} of ${item.expected} skaters`;
            const coverage = item.status === "no_forecast" ? "No forecast yet"
              : partial(item) ? `Partial: ${skaters}.` : item.status === "total" ? skaters
              : item.counted === 0 ? "The forecasts for this game do not agree."
              : item.reason === "conflicting_lines" ? `${skaters}, but one has two different forecasts.`
              : `${skaters}, but their forecast ice time does not fit one game.`;
            const duplicates = item.status !== "unavailable" && item.duplicates > 0
              ? ` Duplicate forecast lines: ${item.duplicates}.` : "";
            const quarter = shades?.[key];
            const detail = coverage + duplicates + (quarter ? ` · ${QUARTERS[quarter]}` : "");
            return (
              <div key={key} data-category={key} data-quarter={quarter} title={`${fullName} · ${detail}`}>
                <dt aria-label={fullName}>{name}</dt>
                <dd><span>{item.value !== null ? item.value.toFixed(1) : item.status === "no_forecast" ? "—" : "N/A"}</span>
                  <span className={styles.srOnly}>, {item.status === "unavailable" && "Unavailable. "}{detail}</span>
                </dd>
                {varied && item.value !== null && <dd aria-hidden="true" className={styles.smallCount}>{item.counted}/{item.expected}</dd>}
              </div>
            );
          })}
          <div className={counts.some(partial) ? styles.count + " " + styles.partial : styles.count}>
            <dt>{counts.some(partial) ? "Partial" : "Skaters"}</dt>
            <dd>{varied ? "Varies" : first ? `${first.counted}/${first.expected}` : "—"}</dd>
          </div>
        </dl>
      )}
      {edition && ownClock && <p className={styles.note}>{issueTime(edition.issuedAt, checkedAt)}</p>}
      {edition && <span className={edition.state === "current" ? styles.srOnly : styles.note}>{EDITION_STATE[edition.state]}</span>}
      {totals && totals.ruledOut.length > 0 && <p className={styles.note}>
        Ruled out by the forecast, not counted: {totals.ruledOut.map(item => item.name).join(", ")}.
      </p>}
    </div>
  );
}
