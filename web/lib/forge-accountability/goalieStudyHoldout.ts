import { GOALIE_METRICS_NOTICE } from "./goalieMetricsNotice";

/** Goalie summary window; see the release notes. */
export const GOALIE_STUDY_HOLD_ACTIVE: boolean = true;
export const GOALIE_STUDY_HOLD = { start: "2026-12-15", end: "2027-01-31",
  lastOpenDate: "2026-12-14",
  // The same window as instants, for `scheduled_at`.
  from: "2026-12-15T05:00:00Z", until: "2027-02-01T05:00:00Z" } as const;
/** The notice a public reply carries. */
export const GOALIE_STUDY_HOLD_NOTICE = { withheld: "goalie", notice: GOALIE_METRICS_NOTICE } as const;

/** The rows a public "overall" accuracy reads, and the players they cover. */
export const OVERALL_ACCURACY_SCOPE = GOALIE_STUDY_HOLD_ACTIVE ? "skater" : "overall";
export const OVERALL_ACCURACY_POPULATION = GOALIE_STUDY_HOLD_ACTIVE ? "skaters_only" : "skaters_and_goalies";

/** Does a range of game dates touch the window? For reports that cover a range. */
export const touchesGoalieStudyHold = (start: string, end: string) => GOALIE_STUDY_HOLD_ACTIVE && start <= GOALIE_STUDY_HOLD.end && end >= GOALIE_STUDY_HOLD.start;

type Filterable = { or: (filters: string) => any };
/** Adds the date filter to a query. `dateColumn` is the row's own date. Pass `classColumn` when the query also returns
 * skaters (they are kept), and `startColumn` when the table stores the game's start, to filter on that too. */
export function excludeHeldGoalies<T>(query: T, { dateColumn, classColumn, startColumn }: { dateColumn: string; classColumn?: string; startColumn?: string }): T {
  if (!GOALIE_STUDY_HOLD_ACTIVE) return query;
  const keep = classColumn ? `${classColumn}.eq.skater,` : "";
  const byDate = (query as Filterable).or(`${keep}${dateColumn}.lt.${GOALIE_STUDY_HOLD.start},${dateColumn}.gt.${GOALIE_STUDY_HOLD.end}`);
  return startColumn ? byDate.or(`${keep}${startColumn}.lt."${GOALIE_STUDY_HOLD.from}",${startColumn}.gte."${GOALIE_STUDY_HOLD.until}"`) : byDate;
}
