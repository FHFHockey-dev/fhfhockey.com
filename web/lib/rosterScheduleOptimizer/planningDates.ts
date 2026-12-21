import type { LeagueRules } from "./planningTypes";

export function datesBetween(start: string, end: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return [];
  const first = Date.parse(`${start}T12:00:00Z`), last = Date.parse(`${end}T12:00:00Z`);
  const dates: string[] = [];
  for (let day = first; day <= last && dates.length < 367; day += 86_400_000) dates.push(new Date(day).toISOString().slice(0, 10));
  return dates;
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
 * three-hour subtraction would not). It decides only which day and week RSO is on. Puck drops, provider matchup dates,
 * add periods and add-effective times keep their own instants (`localDate`, `zonedMidnight`). */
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
