import { calendarDigest, type CalendarWitness } from "./dailySourceCoverage";
import type { TeamRepairCoverage, TeamRepairDay } from "../nst/teamRepairCoverage.server";

/** Existing reader stays unchanged for its writer. This report-only intersection
 * requires the exact independently witnessed date/team/opponent cohort before
 * considering a stored absence a hole. No second read. */
export function reconcileTeamReportCoverage(coverage:TeamRepairCoverage, calendar:CalendarWitness|null|undefined): {
  days:TeamRepairDay[]; unknownDates:string[];
} {
  const days:TeamRepairDay[]=[], unknown=new Set<string>();
  const seen=new Set<string>();
  for(const day of coverage.days) {
    if(seen.has(day.date)) {unknown.add(day.date); continue;}
    seen.add(day.date);
    const digest=calendarDigest(day.expected,day.opponents);
    if(!digest||!calendar?.[day.date]||calendar[day.date]!==digest)unknown.add(day.date);
    else days.push(day);
  }
  for(const day of Object.keys(calendar??{}))if(!seen.has(day))unknown.add(day);
  return {days:days.filter(day=>!unknown.has(day.date)).sort((a,b)=>b.date.localeCompare(a.date)),unknownDates:[...unknown].sort()};
}
