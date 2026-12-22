import type { LeagueRules } from "./planningTypes";

export function datesBetween(start: string, end: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return [];
  const first = Date.parse(`${start}T12:00:00Z`), last = Date.parse(`${end}T12:00:00Z`);
  const dates: string[] = [];
  for (let day = first; day <= last && dates.length < 367; day += 86_400_000) dates.push(new Date(day).toISOString().slice(0, 10));
  return dates;
}

/** The Mon–Sun week that holds a date. */
export function calendarWeek(date: string) {
  const noon = Date.parse(`${date}T12:00:00Z`), monday = noon - ((new Date(noon).getUTCDay() + 6) % 7) * 86_400_000;
  return { startDate: new Date(monday).toISOString().slice(0, 10), endDate: new Date(monday + 6 * 86_400_000).toISOString().slice(0, 10) };
}

/** Resolve the existing independent lineup window in league-local time. */
export function lineupPeriodAtDate(date: string, periods: LeagueRules["lineupPeriods"], zone: string) {
  const midnight = Date.parse(zonedMidnight(date, zone));
  return periods?.find(period => Date.parse(period.start) <= midnight && midnight < Date.parse(period.end));
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();
export function localDate(value: string, zone: string): string {
  let format = dateFormats.get(zone);
  if (!format) dateFormats.set(zone, format = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }));
  const parts = format.formatToParts(new Date(value));
  const part = (kind: string) => parts.find(item => item.type === kind)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const newYorkClock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", hourCycle: "h23" });
const planningDays = new Map<string, string>();
/** RSO's day (TJ A04): it turns at 3:00 a.m. New York time for every league, whatever the league's zone, and carries New
 * York's date; until then last night is still today. It reads New York's wall clock, so both clock changes hold (a fixed
 * three-hour subtraction would not). Weekly adds and next-day adds turn at the same instant (`planningDayStart`; blueprint
 * D1). Puck drops, matchup dates, lineup windows and a waiver's own clear time keep their own instants. */
export function planningDay(instant: string): string {
  const known = planningDays.get(instant);
  if (known) return known;
  const parts = newYorkClock.formatToParts(new Date(instant));
  const part = (kind: string) => Number(parts.find(item => item.type === kind)?.value);
  const day = new Date(Date.UTC(part("year"), part("month") - 1, part("day") - (part("hour") < 3 ? 1 : 0))).toISOString().slice(0, 10);
  if (planningDays.size >= 4000) planningDays.clear();
  planningDays.set(instant, day);
  return day;
}

const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
/** The instant RSO's day `date` starts: 3:00 a.m. in New York (07:00Z in daylight time, 08:00Z in standard time). */
export function planningDayStart(date: string): string {
  const daylight = `${date}T07:00:00.000Z`;
  return planningDay(daylight) === date ? daylight : `${date}T08:00:00.000Z`;
}
/** The end of RSO's day `date`: 3:00 a.m. in New York on the next one. */
export const planningDayEnd = (date: string) => planningDayStart(shiftDate(date, 1));

/** An instant saved at league midnight, moved to 3:00 a.m. New York time on that same date; any other is unchanged. */
export function alignReset(instant: string, zone: string): string {
  try {
    const date = localDate(instant, zone), start = planningDayStart(date);
    return Date.parse(instant) === Date.parse(zonedMidnight(date, zone)) && Date.parse(instant) !== Date.parse(start) ? start : instant;
  } catch { return instant; }
}

/** Date-only add periods were stored at league midnight; D1 resets adds at 3:00 a.m. New York time on that same date.
 * Only periods RSO itself bounded are moved: a manager's date-only entry and the Yahoo week it derived from Yahoo's dates
 * ("yahoo-week-N"). One with a manager's exact time, or any other provider's, holds a time someone gave.
 * Applying this twice changes nothing. */
export function alignAddPeriods<T extends LeagueRules["periods"][number]>(periods: T[], zone: string): T[] {
  const align = (instant: string) => alignReset(instant, zone);
  return periods.map(period => {
    const ours = period.source === "manager" ? !period.timeZone : period.source === "provider" && period.id.startsWith("yahoo-week-");
    if (!ours) return period;
    const start = align(period.start), end = align(period.end);
    return start === period.start && end === period.end ? period : { ...period, start, end };
  });
}

/** True between a provider's own add-reset time and 3:00 a.m. New York time on that day, when the two disagree. Which
 * week an add there counts in is unknown, so none may be planned. A manager's exact time is the league's rule, not a dispute. */
export function inDisputedAddReset(period: LeagueRules["periods"][number], at: string): boolean {
  if (period.source !== "provider") return false;
  const when = Date.parse(at);
  return [period.start, period.end].some(instant => {
    const own = Date.parse(instant);
    if (!Number.isFinite(own)) return false;
    const day = planningDay(instant), starts = [planningDayStart(day), planningDayEnd(day)].map(value => Date.parse(value));
    const cutoff = Math.abs(own - starts[0]) <= Math.abs(own - starts[1]) ? starts[0] : starts[1];
    return Math.min(own, cutoff) <= when && when < Math.max(own, cutoff);
  });
}

/** The planning day a game is played on: its start's, else its own date. In a zone ahead of New York an evening game carries
 * the league's next date, so `game.date` alone would miss tonight's slate there. */
export function slateDay(game: { date: string; startsAt: string | null }): string {
  return game.startsAt && Number.isFinite(Date.parse(game.startsAt)) ? planningDay(game.startsAt) : game.date;
}

/** A game with no start time counts as still to play only after this date: the earlier of RSO's day and the league's own
 * date, so neither clock alone closes a slate that cannot have begun. */
export function undatedGameCutoff(asOf: string, zone: string): string {
  const day = planningDay(asOf), local = localDate(asOf, zone);
  return day < local ? day : local;
}

/** The start of a local day: the first instant whose local date is `date` (Astra PR6). Usually local midnight; where a
 * clock change skips midnight (Cairo, Beirut, Havana spring-forward) it is the first instant after the gap, never a time
 * on the day before. */
export function zonedMidnight(date: string, zone: string): string {
  const estimate = Date.parse(approximateMidnight(date, zone));
  const onDate = (time: number) => localDate(new Date(time).toISOString(), zone) >= date;
  // The usual case: the estimate is on the day and the minute before is not.
  if (onDate(estimate) && !onDate(estimate - 60000)) return new Date(estimate).toISOString();
  // Local date is monotone in time, so binary-search the first minute on `date` within a few hours of the estimate.
  let low = estimate - 4 * 3600000, high = estimate + 4 * 3600000;
  if (onDate(low) || !onDate(high)) return new Date(estimate).toISOString();
  while (high - low > 60000) {
    const mid = low + Math.floor((high - low) / 120000) * 60000;
    if (onDate(mid)) high = mid; else low = mid;
  }
  return new Date(high).toISOString();
}

function approximateMidnight(date: string, zone: string): string {
  let candidate = Date.parse(`${date}T00:00:00Z`);
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const target = Date.parse(`${date}T00:00:00Z`);
  for (let pass = 0; pass < 3; pass++) {
    const parts = formatter.formatToParts(new Date(candidate));
    const part = (kind: string) => Number(parts.find(item => item.type === kind)?.value ?? 0);
    const shown = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"));
    candidate += target - shown;
  }
  return new Date(candidate).toISOString();
}

export function nextLocalMidnight(date: string, zone: string): string {
  const nextDate = new Date(Date.parse(`${date}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  return zonedMidnight(nextDate, zone);
}
