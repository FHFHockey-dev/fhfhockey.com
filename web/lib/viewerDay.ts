/** The hour a new day starts on the visitor's own clock, so late West Coast games stay up past midnight. 0 would be midnight (TJ #480). */
export const VIEWER_DAY_TURNS_AT_HOUR = 3;

/**
 * Today (YYYY-MM-DD) by the visitor's own clock and time zone. Browser only: a server has its own zone, so a page must
 * draw something else first and switch after it loads. `timeZone` stands in for the visitor's in tests.
 */
export function viewerDay(now = new Date(Date.now()), timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" }).formatToParts(now);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
  const day = part("day") - (part("hour") < VIEWER_DAY_TURNS_AT_HOUR ? 1 : 0);
  return new Date(Date.UTC(part("year"), part("month") - 1, day)).toISOString().slice(0, 10);
}
