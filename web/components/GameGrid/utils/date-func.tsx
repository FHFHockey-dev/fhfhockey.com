// C:\Users\timbr\OneDrive\Desktop\fhfhockey.com-3\web\components\GameGrid\utils\date-func.tsx

import { endOfDay, endOfISOWeek, format, startOfISOWeek } from "date-fns";
import { DAY_ABBREVIATION, EXTENDED_DAY_ABBREVIATION } from "lib/NHL/types";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";

function getDayStrInternal(date: Date) {
  return date
    .toLocaleString("en-us", { weekday: "short" })
    .toUpperCase() as DAY_ABBREVIATION;
}

/**
 *
 * @param start start date
 * @param date An instance of Date
 * @returns MON, TUE, nMON
 */
export function getDayStr(start: Date, date: Date): EXTENDED_DAY_ABBREVIATION {
  const dayStr = getDayStrInternal(date);
  return dateDiffInDays(start, date) < 7
    ? dayStr
    : `n${dayStr}` as EXTENDED_DAY_ABBREVIATION;
}

/**
 * Slot keys for the days before today. `days` are positions from the grid's
 * first date (as useSchedule stores them), not weekday names.
 */
export function getPastDays<T extends EXTENDED_DAY_ABBREVIATION>(start: Date, today: Date, days: readonly T[]): T[] {
  return days.filter((_, index) => dateDiffInDays(start, today) > index);
}

export function addDays(date: Date, days: number) {
  var result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

// format date as m-day-year
export function formatDate(date: Date) {
  var year = date.getFullYear();
  var month = date.getMonth() + 1;
  var day = date.getDate();
  return `${month}-${day}`;
}

const _MS_PER_DAY = 1000 * 60 * 60 * 24;

// a and b are javascript Date objects
export function dateDiffInDays(a: Date, b: Date) {
  // Discard the time and time-zone information.
  const utc1 = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utc2 = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());

  return Math.floor((utc2 - utc1) / _MS_PER_DAY);
}

/**
 * The grid's today: Rosters & Schedule's day, which turns at 3:00 a.m. New York time, so last night still counts as today
 * until then. Given as local midnight of that calendar date like every other date on the grid, so a visitor in any time
 * zone sees the same day as today. Games keep their own official dates.
 */
export function gridToday(now = new Date()): Date {
  return parseDateStr(planningDay(now.toISOString()));
}

// https://stackoverflow.com/questions/8381427/get-start-date-and-end-date-of-current-week-week-start-from-monday-and-end-with

/**
 * Get an array of ISO string of monday and sunday
 * of the week given by the parameter __date__
 * @param date a date which determines the week; the grid's today by default
 * @returns [monday, sunday] - ISO string
 */
export function startAndEndOfWeek(date = gridToday()): [string, string] {
  const monday = startOfISOWeek(date);
  // Use the actual end of ISO week (end of Sunday) so the interval
  // includes the entire Sunday and isWithinInterval remains true all day.
  const sunday = endOfISOWeek(date);

  // Return array of date objects
  return [monday.toISOString(), sunday.toISOString()];
}

/**
 * Parse a date string as a Date obj. Ignore current hh-mm-ss
 * @param dateStr e.g., "2022-06-13"
 */
export function parseDateStr(dateStr: string) {
  const [year, month, day] = dateStr.split("-");
  return new Date(Number(year), Number(month) - 1, Number(day));
}

export function parseGameGridDateRange(
  start: string | string[] | undefined,
  end: string | string[] | undefined
): [string, string] | null {
  if (typeof start !== "string" || typeof end !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return null;
  const startDate = parseDateStr(start);
  const endDate = parseDateStr(end);
  if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime()) ||
      format(startDate, "yyyy-MM-dd") !== start || format(endDate, "yyyy-MM-dd") !== end ||
      startDate > endDate) return null;
  return [startDate.toISOString(), endOfDay(endDate).toISOString()];
}
