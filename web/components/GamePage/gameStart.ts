type Answer = { startTimeUTC?: unknown; gameDate?: unknown; gameScheduleState?: unknown; gameSchedule?: { startTimeUTC?: unknown } | null } | null | undefined;
const words = (moment: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, { dateStyle: "full", ...options }).format(moment);
const readable = (value: unknown) => { const moment = typeof value === "string" ? new Date(value) : null; return moment && !Number.isNaN(moment.getTime()) ? moment : null; };

/** When a game starts, in the visitor's own time zone. A plain game date is a day, not midnight UTC, so it is shown without a time. */
export function gameStartText(landing: Answer, boxscore: Answer): string | null {
  const undecided = [landing, boxscore].some((answer) => answer?.gameScheduleState === "TBD");
  const start = undecided ? null : [landing?.gameSchedule?.startTimeUTC, landing?.startTimeUTC, boxscore?.startTimeUTC].map(readable).find(Boolean);
  if (start) return words(start, { timeStyle: "short" });
  const day = [landing?.gameDate, boxscore?.gameDate].map(readable).find(Boolean);
  return day ? words(day, { timeZone: "UTC" }) : null;
}
