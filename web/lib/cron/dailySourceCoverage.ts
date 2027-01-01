import { createHash } from "node:crypto";

export const DAILY_FAMILIES = {
  pp_timeframes: "game",
  goalie_start_projections: "day",
  sko_skater_stats: "day",
  wgo_skater_stats: "game",
  wgo_goalie_stats: "game",
  wgo_team_stats: "game-team",
  nst_team_gamelogs_as_counts: "date-team",
  nst_team_gamelogs_as_rates: "date-team",
  nst_team_gamelogs_es_counts: "date-team",
  nst_team_gamelogs_es_rates: "date-team",
  nst_team_gamelogs_pp_counts: "special-team",
  nst_team_gamelogs_pp_rates: "special-team",
  nst_team_gamelogs_pk_counts: "special-team",
  nst_team_gamelogs_pk_rates: "special-team",
  lineCombinations: "game-team",
  powerPlayCombinations: "pp-game",
  expected_goals: "game",
} as const;

const DAILY_NAMES: Record<keyof typeof DAILY_FAMILIES,string> = {
  pp_timeframes: "Power-play timeframes",
  goalie_start_projections: "Goalie start projections",
  sko_skater_stats: "SKO skaters",
  wgo_skater_stats: "WGO skaters",
  wgo_goalie_stats: "WGO goalies",
  wgo_team_stats: "WGO teams",
  nst_team_gamelogs_as_counts: "NST team all-strength counts",
  nst_team_gamelogs_as_rates: "NST team all-strength rates",
  nst_team_gamelogs_es_counts: "NST team even-strength counts",
  nst_team_gamelogs_es_rates: "NST team even-strength rates",
  nst_team_gamelogs_pp_counts: "NST team power-play counts",
  nst_team_gamelogs_pp_rates: "NST team power-play rates",
  nst_team_gamelogs_pk_counts: "NST team penalty-kill counts",
  nst_team_gamelogs_pk_rates: "NST team penalty-kill rates",
  lineCombinations: "Line combinations",
  powerPlayCombinations: "Power-play combinations",
  expected_goals: "Expected goals",
};
// Detailed lines remain unchanged for JSON/log consumers; only display lines
// and the report warning indicator are simplified.
export type DailyCoverage = { warning: boolean; lines: string[]; displayLines: string[] };
export type CalendarWitness = Record<string, string | null>;
export type CoverageRead = { coverage: DailyCoverage; teamCalendar: CalendarWitness | null };
export const unavailableDailyCoverage = (): CoverageRead => ({
  coverage: { warning: true, lines: ["Daily source coverage could not be checked. Missing evidence is not proof of zero or a job failure."], displayLines:["Nightly data: could not be checked."] },
  teamCalendar: null,
});

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
export const dayValid = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v+"T00:00:00Z")) && new Date(v+"T00:00:00Z").toISOString().slice(0,10) === v;
export function compactDates(dates: readonly string[]): string {
  const sorted = Array.from(new Set(dates)).sort();
  const ranges: Array<[string,string]> = [];
  for (const date of sorted) {
    const last = ranges.at(-1);
    if (last && Date.parse(date+"T00:00:00Z")-Date.parse(last[1]+"T00:00:00Z")===86_400_000) last[1]=date;
    else ranges.push([date,date]);
  }
  return `${sorted.length} day(s): ${ranges.map(([a,b])=>a===b?a:`${a} to ${b}`).join(", ")}`;
}
const dateLabel = (date:string):string => new Intl.DateTimeFormat("en-US",{
  timeZone:"UTC",weekday:"short",month:"short",day:"numeric"
}).format(new Date(date+"T00:00:00Z"));
function displayDates(dates:readonly string[]):string {
  const ranges:Array<{start:string;end:string;count:number}>=[];
  for(const date of [...new Set(dates)].sort().reverse()) {
    const last=ranges.at(-1);
    if(last&&Date.parse(last.start+"T00:00:00Z")-Date.parse(date+"T00:00:00Z")===86_400_000){
      last.start=date;last.count++;
    } else ranges.push({start:date,end:date,count:1});
  }
  const chosen=ranges.slice(0,10).map(range=>range.start===range.end?dateLabel(range.start):`${dateLabel(range.start)} to ${dateLabel(range.end)}`);
  const omitted=ranges.slice(10).reduce((sum,range)=>sum+range.count,0);
  if(omitted)chosen.push(`${omitted} more date${omitted===1?"":"s"}`);
  return chosen.join(", ");
}
export function calendarDigest(expected: readonly string[], opponents: Record<string,string>): string | null {
  if (!expected.length || new Set(expected).size!==expected.length || Object.keys(opponents).length!==expected.length ||
      expected.some(team=>!/^[A-Z]{2,3}$/.test(team)||!expected.includes(opponents[team])||opponents[team]===team||opponents[opponents[team]]!==team)) return null;
  return createHash("sha256").update([...expected].sort().map(team=>team+":"+opponents[team]).join(",")).digest("hex");
}
export function assessDailyCoverage(rows: unknown[], first: string, today: string): CoverageRead {
  const unavailable = unavailableDailyCoverage();
  if (!dayValid(first)||!dayValid(today)||first>=today||rows.length!==Object.keys(DAILY_FAMILIES).length) return unavailable;
  const inWindow=(v:unknown):v is string=>dayValid(v)&&v>=first&&v<today;
  const dates=(v:unknown):v is string[]=>Array.isArray(v)&&v.every(inWindow)&&new Set(v).size===v.length;
  const span=(Date.parse(today+"T00:00:00Z")-Date.parse(first+"T00:00:00Z"))/86_400_000;
  if (span>366) return unavailable;
  const seen=new Set<string>(), lines:string[]=[], attention:string[]=[];
  let calendar:CalendarWitness|null=null, complete=0, specialUncertain=0, otherUncertain=0;
  for(const row of rows) {
    if(!record(row)||typeof row.tbl!=="string"||!Object.hasOwn(DAILY_FAMILIES,row.tbl)||seen.has(row.tbl))return unavailable;
    const table=row.tbl as keyof typeof DAILY_FAMILIES, basis=DAILY_FAMILIES[table];
    seen.add(table);
    const {stored_days,scheduled_days,checked_days,expected_units,matched_units,invalid_rows,duplicate_rows,off_calendar_days,
      first_stored,last_stored,newest_complete,missing_dates,unknown_dates,explicit_empty_pp,team_calendar,unwitnessed_dates}=row;
    if(row.basis!==basis||!count(stored_days)||!count(scheduled_days)||!count(checked_days)||!count(expected_units)||
      !count(matched_units)||!count(invalid_rows)||!count(duplicate_rows)||!count(off_calendar_days)||
      !dates(missing_dates)||!dates(unknown_dates)||
      stored_days>span||scheduled_days>span||checked_days>scheduled_days||matched_units>expected_units||
      (basis==="day"&&expected_units!==checked_days)||off_calendar_days>stored_days||missing_dates.length>checked_days||unknown_dates.length>scheduled_days||
      unknown_dates.length<scheduled_days-checked_days||
      (stored_days===0?(first_stored!==null||last_stored!==null):(!inWindow(first_stored)||!inWindow(last_stored)||first_stored>last_stored))||
      (newest_complete!==null&&(!inWindow(newest_complete)||missing_dates.includes(newest_complete)||unknown_dates.includes(newest_complete)))||
      (table==="powerPlayCombinations"?!count(explicit_empty_pp):explicit_empty_pp!==null))return unavailable;
    if(table==="pp_timeframes") {
      if(!Array.isArray(team_calendar)||team_calendar.length!==scheduled_days) return unavailable;
      calendar={};
      for(const entry of team_calendar) {
        if(!record(entry)||!inWindow(entry.date)||Object.hasOwn(calendar,entry.date)||
          !(entry.digest===null||typeof entry.digest==="string"&&/^[0-9a-f]{64}$/.test(entry.digest)))return unavailable;
        calendar[entry.date]=entry.digest;
      }
      if(!dates(unwitnessed_dates)||unwitnessed_dates.length+scheduled_days!==span||unwitnessed_dates.some(date=>Object.hasOwn(calendar!,date)))return unavailable;
      if(unwitnessed_dates.length){lines.push("Calendar has no eligible game entry (free day not independently proven): "+compactDates(unwitnessed_dates)+".");}
    } else if(team_calendar!==null||unwitnessed_dates!==null)return unavailable;
    const scopeLabel=basis==="day"?" (date presence only)":table==="wgo_skater_stats"||table==="wgo_goalie_stats"?" (game presence, not player completeness)":"";
    const unit=basis==="day"?"dates":basis==="game"||basis==="pp-game"?"games":"team/game sides";
    const status=scheduled_days===0?"no eligible game calendar coverage":`${matched_units}/${expected_units} expected ${unit} present; ${checked_days}/${scheduled_days} past game-days checked by date, not finality`;
    let line=`${table}${scopeLabel}: ${status}; newest stored ${last_stored??"none"}; newest covered ${newest_complete??"none"}.`;
    if(missing_dates.length)line+=` Missing: ${compactDates(missing_dates)}.`;
    if(unknown_dates.length)line+=` Unknown${basis==="special-team"?" (including unproven special-team eligibility; reciprocal PP/PK coverage not established)":""}: ${compactDates(unknown_dates)}.`;
    if(invalid_rows||duplicate_rows||off_calendar_days)line+=` ${invalid_rows} invalid, ${duplicate_rows} duplicate rows; ${off_calendar_days} off-calendar stored days.`;
    if(table==="powerPlayCombinations")line+=` ${explicit_empty_pp} games have explicitly empty timeframes; missing nonempty games remain pending native retry, not repaired by this report.`;
    if(table==="goalie_start_projections"||table==="wgo_goalie_stats")line+=" Protected dates 2026-10-04 to 2026-10-06 not inspected.";
    // Special-team eligibility alone is neutral, not a failed import. A
    // genuine missing/invalid/duplicate row or unreadable witnessed cohort is
    // still an alert. A historical absent calendar date isn't certified free.
    const special=basis==="special-team"||basis==="pp-game";
    const unreadable=checked_days<scheduled_days||(!special&&unknown_dates.length>0&&invalid_rows===0&&duplicate_rows===0);
    const reasons:string[]=[];
    const hasUnverified=unreadable||invalid_rows>0||duplicate_rows>0;
    const mixedDates=missing_dates.length>0&&hasUnverified&&unknown_dates.length>0;
    if(missing_dates.length) reasons.push(mixedDates?`${missing_dates.length} missing day${missing_dates.length===1?"":"s"}`:"missing "+displayDates(missing_dates));
    if(invalid_rows) reasons.push(`${invalid_rows} invalid row${invalid_rows===1?"":"s"}`);
    if(duplicate_rows) reasons.push(`${duplicate_rows} duplicate row${duplicate_rows===1?"":"s"}`);
    if(off_calendar_days) reasons.push(`${off_calendar_days} unexpected stored date${off_calendar_days===1?"":"s"} outside game calendar`);
    if(mixedDates) {
      reasons.push(`${unknown_dates.length} unverified day${unknown_dates.length===1?"":"s"}`);
      reasons.push("affected dates "+displayDates([...missing_dates,...unknown_dates]));
    } else if(unreadable) reasons.push(`cannot check ${unknown_dates.length?displayDates(unknown_dates):"calendar or table"}`);
    else if((invalid_rows||duplicate_rows)&&unknown_dates.length) reasons.push("unverified dates "+displayDates(unknown_dates));
    if(reasons.length) attention.push(`${DAILY_NAMES[table]} (${table}): ${reasons.join("; ")}.`);
    else if(scheduled_days===0) otherUncertain++;
    else if(special&&unknown_dates.length) specialUncertain++;
    else complete++;
    lines.push(line);
  }
  if(calendar===null)return unavailable;
  const through=dateLabel(new Date(Date.parse(today+"T00:00:00Z")-86_400_000).toISOString().slice(0,10));
  if(Object.keys(calendar).length===0) return {
    coverage:{warning:true,lines,displayLines:[`Nightly data: calendar could not be checked through ${through}.`,...attention]},teamCalendar:calendar
  };
  const unknownCalendarWitness=Object.values(calendar).some(digest=>digest===null);
  const total=Object.keys(DAILY_FAMILIES).length;
  let summary=`Nightly data: ${complete===total&&!unknownCalendarWitness?"all":`${complete} of`} ${total} tables complete ${unknownCalendarWitness?"on checked game dates ":""}through ${through}`;
  if(attention.length) summary+=`; ${attention.length} need${attention.length===1?"s":""} attention`;
  const neutral=specialUncertain+otherUncertain;
  if(neutral) summary+=`; ${neutral} cannot be checked fully (${otherUncertain?"no eligible game dates or coverage held":"nights without a power play"})`;
  if(unknownCalendarWitness) summary+="; some witnessed calendar entries could not be checked";
  return { coverage:{warning:attention.length>0||unknownCalendarWitness,lines,displayLines:[summary+".",...attention]},teamCalendar:calendar };
}
