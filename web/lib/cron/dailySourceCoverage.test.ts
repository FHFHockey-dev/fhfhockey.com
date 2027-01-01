import { describe, expect, it } from "vitest";
import { assessDailyCoverage, calendarDigest, compactDates, DAILY_FAMILIES } from "./dailySourceCoverage";
import { reconcileTeamReportCoverage } from "./teamReportCoverage";
import { classifyTeamRepairDay } from "../nst/teamRepairCoverage.server";

const date="2026-12-11", next="2026-12-12";
const digest=calendarDigest(["AAA","BBB","CCC","DDD"],{AAA:"BBB",BBB:"AAA",CCC:"DDD",DDD:"CCC"})!;
function rows() {
 return Object.entries(DAILY_FAMILIES).map(([tbl,basis])=>({
  tbl,basis,first_stored:date,last_stored:date,stored_days:1,scheduled_days:1,checked_days:1,
  expected_units:basis==="day"?1:2,matched_units:basis==="day"?1:2,newest_complete:date,missing_dates:[] as string[],unknown_dates:[] as string[],
  invalid_rows:0,duplicate_rows:0,off_calendar_days:0,explicit_empty_pp:tbl==="powerPlayCombinations"?0:null,
  team_calendar:tbl==="pp_timeframes"?[{date,digest}]:null,unwitnessed_dates:tbl==="pp_timeframes"?[] as string[]:null
 }));
}
describe("daily source coverage evidence",()=>{
 it("covers all 17 fixed families, no raw key or private digest in public lines",()=>{
  const result=assessDailyCoverage(rows(),date,next);
  expect(result.coverage.warning).toBe(false);
  expect(result.coverage.lines).toHaveLength(17);
  expect(result.coverage.lines.join(" ")).not.toContain(digest);
  expect(result.coverage.lines.join(" ")).toContain("date presence only");
  expect(result.coverage.lines.join(" ")).toContain("not player completeness");
 });
 it("labels the past-date schedule comparison as not a finality claim",()=>{
  expect(assessDailyCoverage(rows(),date,next).coverage.lines.join(" ")).toContain("past game-days checked by date, not finality");
 });
 it("shows a missing and an uncertain day, rather than letting equal row totals hide an invalid key",()=>{
  const value=rows();
  Object.assign(value.find(r=>r.tbl==="wgo_team_stats")!,{expected_units:4,matched_units:3,invalid_rows:1,missing_dates:[date],unknown_dates:[date],newest_complete:null});
  const result=assessDailyCoverage(value,date,next);
  expect(result.coverage.warning).toBe(true);
  expect(result.coverage.lines.find(s=>s.startsWith("wgo_team_stats"))).toContain("Missing: 1 day(s): "+date);
  expect(result.coverage.lines.find(s=>s.startsWith("wgo_team_stats"))).toContain("Unknown: 1 day(s): "+date);
 });
 it.each(["missingFamily","negative","unexpected","duplicate","malformedDate","badCalendar"])("fails closed for %s",kind=>{
  const value=rows();
  switch(kind){
    case "missingFamily":value.pop();break;
    case "negative":value[0].matched_units=-1;break;
    case "unexpected":value[0].tbl="unapproved";break;
    case "duplicate":value[0]=value[1];break;
    case "malformedDate":value[0].missing_dates=["2026-02-31"];break;
    case "badCalendar":value[0].team_calendar=[{date,digest:"wrong"}];break;
  }
  const result=assessDailyCoverage(value,date,next);
  expect(result.teamCalendar).toBeNull();expect(result.coverage.warning).toBe(true);
 });
 it("compacts only adjacent actual dates",()=>{
  expect(compactDates(["2026-12-01","2026-12-02","2026-12-04"])).toBe("3 day(s): 2026-12-01 to 2026-12-02, 2026-12-04");
 });
 it("complete date-only witness shows one neutral line with correct Eastern calendar date",()=>{
  const december="2026-12-31", today="2027-01-01";
  const value=rows().map(row=>({...row,first_stored:december,last_stored:december,newest_complete:december,
    team_calendar:row.team_calendar?[{date:december,digest}]:null,
    unwitnessed_dates:row.team_calendar?["2026-12-30"]:null}));
  const result=assessDailyCoverage(value,"2026-12-30",today);
  expect(result.coverage.warning).toBe(false);
  expect(result.coverage.displayLines).toEqual(["Nightly data: all 17 tables complete through Thu, Dec 31."]);
  expect(result.coverage.lines.join(" ")).toContain("newest stored 2026-12-31");
  expect(result.coverage.lines.join(" ")).toContain("2026-12-30");
  expect(result.coverage.displayLines.join(" ")).not.toContain("calendar dates not confirmed");
 });
 it("validated explicit no-power-play game stays neutral and historical unwitnessed calendar dates remain transparent",()=>{
  const value=rows();
  const combo=value.find(row=>row.tbl==="powerPlayCombinations")!;
  Object.assign(combo,{expected_units:0,matched_units:0,explicit_empty_pp:1});
  expect(assessDailyCoverage(value,date,next).coverage.displayLines).toEqual(["Nightly data: all 17 tables complete through Fri, Dec 11."]);
  value[0].unwitnessed_dates=["2026-12-10"];
  const historical=assessDailyCoverage(value,"2026-12-10",next);
  expect(historical.coverage.warning).toBe(false);
  expect(historical.coverage.displayLines).toEqual(["Nightly data: all 17 tables complete through Fri, Dec 11."]);
  expect(historical.coverage.displayLines.join(" ")).not.toContain("Thu, Dec 10");
  expect(historical.coverage.lines.join(" ")).toContain("free day not independently proven");
  expect(historical.coverage.lines.join(" ")).toContain("2026-12-10");
 });
 it("no witnessed schedule at all is unreadable, not a certified free date",()=>{
  const value=rows().map(row=>({...row,first_stored:null,last_stored:null,newest_complete:null,stored_days:0,scheduled_days:0,checked_days:0,expected_units:0,matched_units:0,
    team_calendar:row.team_calendar?[]:null,unwitnessed_dates:row.team_calendar?[date]:null}));
  const result=assessDailyCoverage(value,date,next);
  expect(result.coverage.warning).toBe(true);
  expect(result.coverage.displayLines).toEqual(["Nightly data: calendar could not be checked through Fri, Dec 11."]);
 });
 it("unproven PP/PK eligibility does not turn yellow or create a claimed missing table",()=>{
  const value=rows();
  for(const table of ["nst_team_gamelogs_pp_counts","nst_team_gamelogs_pk_counts"])Object.assign(value.find(row=>row.tbl===table)!,{matched_units:1,unknown_dates:[date],newest_complete:null});
  const result=assessDailyCoverage(value,date,next);
  expect(result.coverage.warning).toBe(false);
  expect(result.coverage.displayLines).toEqual(["Nightly data: 15 of 17 tables complete through Fri, Dec 11; 2 cannot be checked fully (nights without a power play)."]);
  expect(result.coverage.lines.join(" ")).toContain("unproven special-team eligibility");
 });
 it("a whole missing special-team table-day is yellow, but a short nonzero gamelog without established reciprocal coverage stays unverified",()=>{
  const value=rows();
  Object.assign(value.find(row=>row.tbl==="nst_team_gamelogs_pp_counts")!,{matched_units:0,missing_dates:[date],newest_complete:null});
  Object.assign(value.find(row=>row.tbl==="nst_team_gamelogs_pk_rates")!,{matched_units:1,unknown_dates:[date],newest_complete:null});
  const result=assessDailyCoverage(value,date,next);
  expect(result.coverage.warning).toBe(true);
  expect(result.coverage.displayLines).toContain("NST team power-play counts (nst_team_gamelogs_pp_counts): missing Fri, Dec 11.");
  expect(result.coverage.displayLines.join(" ")).not.toContain("nst_team_gamelogs_pk_rates");
  expect(result.coverage.lines.find(line=>line.startsWith("nst_team_gamelogs_pk_rates"))).toContain("reciprocal PP/PK coverage not established");
 });
 it("known hole warns and names only its friendly table, while original detailed counts remain",()=>{
  const value=rows();
  Object.assign(value.find(row=>row.tbl==="wgo_skater_stats")!,{matched_units:1,missing_dates:[date],newest_complete:null});
  const result=assessDailyCoverage(value,date,next);
  expect(result.coverage.warning).toBe(true);
  expect(result.coverage.displayLines).toEqual(["Nightly data: 16 of 17 tables complete through Fri, Dec 11; 1 needs attention.","WGO skaters (wgo_skater_stats): missing Fri, Dec 11."]);
  expect(result.coverage.lines.find(s=>s.startsWith("wgo_skater_stats"))).toContain("1/2 expected games present");
 });
 it("unreadable section and invalid/duplicate/unknown identity table stay yellow",()=>{
  const missing=assessDailyCoverage([],date,next);
  expect(missing.coverage.warning).toBe(true);
  expect(missing.coverage.displayLines).toEqual(["Nightly data: could not be checked."]);
  const value=rows();
  Object.assign(value.find(row=>row.tbl==="wgo_team_stats")!,{invalid_rows:1,duplicate_rows:2,newest_complete:null,unknown_dates:[date]});
  const problem=assessDailyCoverage(value,date,next);
  expect(problem.coverage.warning).toBe(true);
  expect(problem.coverage.displayLines[1]).toContain("WGO teams (wgo_team_stats)");
  expect(problem.coverage.displayLines[1]).toContain("1 invalid");
  expect(problem.coverage.displayLines[1]).toContain("2 duplicate");
  const bad=rows();
  Object.assign(bad.find(row=>row.tbl==="nst_team_gamelogs_pp_counts")!,{checked_days:0,expected_units:0,matched_units:0,unknown_dates:[date],newest_complete:null});
  const unknown=assessDailyCoverage(bad,date,next);
  expect(unknown.coverage.warning).toBe(true);
  expect(unknown.coverage.displayLines[1]).toContain("cannot check");
 });
 it("limits newest-first actual date ranges to ten entries, without changing the retained detailed dates",()=>{
  const days=Array.from({length:24},(_,i)=>new Date(Date.UTC(2026,11,i+1)).toISOString().slice(0,10));
  const missing=days.filter((_,i)=>i%2===0);
  const value=rows().map(row=>({...row,first_stored:days[0],last_stored:days.at(-1)!,newest_complete:days.at(-1)!,
    stored_days:24,scheduled_days:24,checked_days:24,expected_units:24,matched_units:24,
    team_calendar:row.team_calendar?days.map(date=>({date,digest})):null}));
  Object.assign(value.find(row=>row.tbl==="pp_timeframes")!,{matched_units:12,missing_dates:missing});
  const result=assessDailyCoverage(value,days[0],"2026-12-25");
  expect(result.coverage.warning).toBe(true);
  const line=result.coverage.displayLines[1];
  expect(line).toContain("Wed, Dec 23");
  expect(line).toContain("Sat, Dec 5");
  expect(line).not.toContain("Thu, Dec 3");
  expect(line).toContain("2 more dates");
  expect(result.coverage.lines.find(s=>s.startsWith("pp_timeframes"))).toContain("2026-12-01");
 });
 it("mixed missing and unverified dates share the one ten-entry email cap",()=>{
  const days=Array.from({length:40},(_,i)=>new Date(Date.UTC(2026,10,i+1)).toISOString().slice(0,10));
  const affected=days.filter((_,i)=>i%2===0);
  const value=rows().map(row=>({...row,first_stored:days[0],last_stored:days.at(-1)!,newest_complete:days.at(-1)!,
    stored_days:40,scheduled_days:40,checked_days:40,expected_units:40,matched_units:40,
    team_calendar:row.team_calendar?days.map(date=>({date,digest})):null}));
  Object.assign(value.find(row=>row.tbl==="pp_timeframes")!,{matched_units:30,invalid_rows:1,
    missing_dates:affected.slice(0,10),unknown_dates:affected.slice(10)});
  const result=assessDailyCoverage(value,days[0],"2026-12-11");
  expect(result.coverage.warning).toBe(true);
  const line=result.coverage.displayLines[1];
  expect(line).toContain("10 missing days");
  expect(line).toContain("10 unverified days");
  expect(line.match(/(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat), (?:Nov|Dec) \d+/g)).toHaveLength(10);
  expect(line).toContain("10 more dates");
 });
 it("same date/team count but different opponent pairings cannot certify reader coverage",()=>{
  const team=classifyTeamRepairDay(date,["AAA","BBB","CCC","DDD"],{AAA:"CCC",CCC:"AAA",BBB:"DDD",DDD:"BBB"},{nst_team_all:["BBB"]});
  const fixture={days:[team],newestStoredDate:{}};
  expect(reconcileTeamReportCoverage(fixture,{[date]:digest})).toEqual({days:[],unknownDates:[date]});
  const correct=classifyTeamRepairDay(date,["AAA","BBB","CCC","DDD"],{AAA:"BBB",BBB:"AAA",CCC:"DDD",DDD:"CCC"},{nst_team_all:["BBB"]});
  expect(reconcileTeamReportCoverage({days:[correct],newestStoredDate:{}},{[date]:digest})).toEqual({days:[correct],unknownDates:[]});
  expect(reconcileTeamReportCoverage({days:[],newestStoredDate:{}},{[date]:digest})).toEqual({days:[],unknownDates:[date]});
 });
});
