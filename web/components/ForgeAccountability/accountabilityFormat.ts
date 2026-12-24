import type { BiasLabel, Num, RowStatus } from "lib/forge-accountability/accountabilityContract";

export const MISSING = "–";
export const fixed = (value: Num | undefined, places = 2) => value === null || value === undefined ? MISSING : (Math.round(value * 10 ** places) / 10 ** places + 0).toFixed(places);
export const count = (value: number) => value.toLocaleString("en-US");
/** A true minus sign, and no sign on a value that prints as zero. */
export function signed(value: Num, places = 2) {
  if (value === null) return MISSING;
  const text = fixed(Math.abs(value), places);
  return Number(text) === 0 ? text : `${value > 0 ? "+" : "−"}${text}`;
}
const parts = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(new Date(`${date}T12:00:00Z`));
export const shortDate = (date: string) => parts(date, { month: "short", day: "numeric" });
export const longDate = (date: string) => parts(date, { month: "short", day: "numeric", year: "numeric" });
const ET_TIME = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const etTime = (instant: string | null) => instant && Number.isFinite(Date.parse(instant)) ? `${ET_TIME.format(new Date(instant))} ET` : "Not recorded";
export const LEAN: Record<BiasLabel, string> = { over: "Too high", under: "Too low", even: "About even" };
export const POSITION: Record<string, string> = { C: "C", L: "LW", R: "RW", D: "D", G: "G" };
export const STATUS: Record<RowStatus, string> = { graded: "Graded", sat_out: "Didn't dress", waiting: "Waiting for result", no_result: "No result recorded", incomplete: "Missing a stat", no_number: "No FORGE number", reported_out: "Reported out", moved: "Moved or called off" };
