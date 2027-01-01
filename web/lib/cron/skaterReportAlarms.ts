import { unavailableDailyCoverage, type CoverageRead } from "./dailySourceCoverage";

export type SkaterReportAlarms = { gaps: string; totals: string; gapsRecentAlarm: boolean } & CoverageRead;

const GAP_UNKNOWN = "NST skater source gaps: couldn't be checked.";
const TOTAL_UNKNOWN = "NHL skater season totals: couldn't be checked.";
export const unavailableSkaterAlarms = (): SkaterReportAlarms => ({
  gaps: GAP_UNKNOWN, totals: TOTAL_UNKNOWN, gapsRecentAlarm: false, ...unavailableDailyCoverage(),
});

const asCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function record(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

type GapAlarm = Pick<SkaterReportAlarms, "gaps" | "gapsRecentAlarm">;

function calendarDayMs(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
}

// today is the report's existing Eastern calendar date. Use UTC midnight only
// for calendar arithmetic, not for deriving today's date across DST or UTC midnight.
export function assessGapAlarm(rows: unknown[], today: string): GapAlarm {
  const unavailable: GapAlarm = { gaps: GAP_UNKNOWN, gapsRecentAlarm: false };
  const row = rows.length === 1 ? record(rows[0]) : null;
  if (!row) return unavailable;
  const checked = asCount(row.checked_days), unchecked = asCount(row.unchecked_days);
  if (checked == null || unchecked == null || !Array.isArray(row.missing)) return unavailable;
  const groups = new Map<string, Set<string>>();
  for (const value of row.missing) {
    const gap = record(value);
    if (!gap || typeof gap.table_name !== "string" || !/^nst_gamelog_[a-z0-9_]+$/.test(gap.table_name)
      || typeof gap.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(gap.date)) return unavailable;
    const dates = groups.get(gap.table_name) ?? new Set<string>();
    dates.add(gap.date);
    groups.set(gap.table_name, dates);
  }
  if (checked === 0 && groups.size > 0) return unavailable;
  if ([...groups.values()].some(dates => dates.size > checked)) return unavailable;
  const details = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(
    ([table, dates]) => `${table}: ${[...dates].sort().join(", ")}`
  );
  const result = checked === 0 ? "couldn't be checked (no confirmed finished game-days)" :
    `${checked} finished regular-season game-days; ${details.length ? details.join("; ") : "no empty table-days"}`;
  const unknown = unchecked ? `; ${unchecked} game-day(s) couldn't be checked (unconfirmed finality)` : "";
  const todayMs = calendarDayMs(today);
  const gapsRecentAlarm = todayMs != null && [...groups.values()].some(dates => [...dates].some(date => {
    const dayMs = calendarDayMs(date);
    return dayMs != null && dayMs < todayMs && dayMs >= todayMs - 7 * 86_400_000;
  }));
  return { gaps: `NST skater source gaps: ${result}${unknown}. Row presence is not completeness.`, gapsRecentAlarm };
}

export function formatGapAlarm(rows: unknown[]): string {
  return assessGapAlarm(rows, "").gaps;
}

export function formatTotalsAlarm(rows: unknown[]): string {
  const row = rows.length === 1 ? record(rows[0]) : null;
  if (!row) return TOTAL_UNKNOWN;
  const compared = asCount(row.compared), differences = asCount(row.differences),
    unknown = asCount(row.not_comparable);
  if (compared == null || differences == null || unknown == null || differences > compared) return TOTAL_UNKNOWN;
  if (!compared) return `NHL skater season totals: couldn't be checked; ${unknown} not comparable.`;
  return `NHL skater season totals: ${differences} of ${compared} comparable skaters differ; ${unknown} not comparable. Differences are not proof of a correction.`;
}
