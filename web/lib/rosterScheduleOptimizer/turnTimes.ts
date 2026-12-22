import { planningDay, planningDayEnd, planningDayStart } from "./planningDates";
import type { LeagueRules } from "./planningTypes";

/** The viewer's own zone, for showing times (blueprint D1). The cutoff itself is always New York's. */
export const viewerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
export const clock = (instant: string, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(instant)).replace(/\u202f/g, " ");
export const moment = (instant: string, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  .format(new Date(instant)).replace(/\u202f/g, " ");

/** The one way RSO names its cutoff: "3:00 a.m. ET", with the viewer's own time beside it where that differs. */
export function dayTurnText(now = new Date(), zone = viewerZone()): string {
  try {
    const next = planningDayEnd(planningDay(now.toISOString())), local = clock(next, zone);
    return local === "3:00 AM" ? "3:00 a.m. ET" : `3:00 a.m. ET (${local} your time)`;
  } catch { return "3:00 a.m. ET"; }
}

/** Weekly lineups with next-day adds: an add counts from the next 3:00 a.m. ET, so the last usable time falls before the lock,
 * a day earlier when the lock is typed as Monday midnight. Null when nothing needs saying. */
export function weeklyLockNote(rules: Pick<LeagueRules, "lineupMode" | "acquisitionTiming" | "lineupPeriods">, now: Date, zone = viewerZone()): { late: boolean; text: string } | null {
  if (rules.lineupMode !== "weekly" || rules.acquisitionTiming !== "next_day") return null;
  const locks = (rules.lineupPeriods ?? []).map(period => period.lockAt ?? "").filter(lock => Date.parse(lock) > now.getTime());
  if (!locks.length) return null;
  const lock = locks.reduce((first, value) => Date.parse(value) < Date.parse(first) ? value : first);
  // An add must be made on the planning day before the one that holds the lock.
  const last = planningDayStart(planningDay(lock)), late = now.getTime() >= Date.parse(last);
  try {
    return { late, text: late
      ? `Too late for the weekly lineup that locks ${moment(lock, zone)}: an add made now counts from ${moment(planningDayEnd(planningDay(now.toISOString())), zone)}. The last time to add for it was ${moment(last, zone)}.`
      : `The next weekly lineup locks ${moment(lock, zone)}. Adds here count from the next ${dayTurnText(now, zone)}, so add by ${moment(last, zone)} to use a player in it.` };
  } catch { return null; }
}
