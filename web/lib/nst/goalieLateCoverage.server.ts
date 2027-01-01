import type { SupabaseClient } from "@supabase/supabase-js";
import { readReportSource, reportRowIdentity } from "lib/cron/reportSource";
import { resolveGameFinality, type GameFinalityInput } from "lib/games/gameFinality";
import { completedGoalieDate, goalieDateMillis, GOALIE_DATASETS, type GoalieDataset } from "./goalieCatchup";

const DAY = 86_400_000;
export const goalieLateTable = (d: GoalieDataset) => "nst_gamelog_goalie_" + d.replace(/(Counts|Rates)$/, s => "_" + s.toLowerCase());
const abbrev = (value:unknown):string|null => {
  const one=Array.isArray(value) ? value.length===1 ? value[0] : null : value;
  const code=one && typeof one==="object" && "abbreviation" in one ? one.abbreviation : null;
  return typeof code==="string" && /^[A-Z]{2,3}$/.test(code) ? code : null;
};
const isCore = (d: GoalieDataset) => !/^(pp|pk)/.test(d);
export type LateGoalieDay = { date: string; age: number; state: "played" | "unknown" | "no_games"; unconfirmedNoGames?: true; goalies: Set<number>; pairs: Array<{dataset: GoalieDataset; state: "missing" | "partial" | "present" | "unknown"}> };
type Game = GameFinalityInput & { id: number; date: string; seasonId:number; type:number; homeTeamId:number; awayTeamId:number; home:unknown; away:unknown };
type Wgo = { goalie_id:number; game_id:number; date:string; season_id:number; games_played:number; home_road:string; team_abbreviation:string };
type Nst = { player_id:number; date_scraped:string; season:number };
// Late-phase permission only. Unlike T43 skip, a complete same-day schedule
// entry may witness a free day; ordinary queue still asks as before.
async function readLateScheduleCounts(client:SupabaseClient,season:number,dates:string[],now:Date,deadlineAt:number):Promise<Map<string,number>> {
  const none=new Map<string,number>();
  const remaining=Math.min(5000,deadlineAt-Date.now());
  if(!dates.length||remaining<=0)return none;
  const ctrl=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const result=await Promise.race([
      client.from("cron_job_audit").select("run_time,status,calendar:details->responseOutcome->rankingsCalendar")
        .eq("job_name","/api/v1/db/update-games").gte("run_time",new Date(now.getTime()-36*3600000).toISOString())
        .order("run_time",{ascending:false}).limit(2).abortSignal(ctrl.signal),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>{ctrl.abort();reject(Error("Late calendar timeout"));},remaining);})
    ]);
    if(result.error||!Array.isArray(result.data)||!result.data.length||result.data.length>2)return none;
    const [row,previous]=result.data;
    const cal=row?.calendar;
    if(!cal||typeof cal!=="object"||Array.isArray(cal))return none;
    const observed=typeof cal.observedAt==="string"?Date.parse(cal.observedAt):NaN;
    const run=typeof row?.run_time==="string"?Date.parse(row.run_time):NaN;
    if(row.status!=="success"||cal.version!==1||cal.status!=="complete"||cal.seasonId!==season||
      !Number.isFinite(observed)||!Number.isFinite(run)||observed<now.getTime()-36*3600000||observed>run||run>now.getTime()||
      (previous&&!(Date.parse(previous.run_time)<run)))return none;
    const eastern=new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).format(observed);
    const latest=goalieDateMillis(eastern), days=cal.days;
    if(!days||typeof days!=="object"||Array.isArray(days)||Object.keys(days).length!==15)return none;
    const seen=new Set<number>(),prefix=String(Math.floor(season/10000))+"02";
    for(let offset=0;offset<15;offset++){
      const day=new Date(latest-offset*DAY).toISOString().slice(0,10);
      const ids=Object.hasOwn(days,day)?days[day]:null;
      if(!Array.isArray(ids)||ids.length>16)return none;
      for(const id of ids){
        if(typeof id!=="number"||!Number.isSafeInteger(id)||String(id).length!==10||!String(id).startsWith(prefix)||seen.has(id))return none;
        seen.add(id);
      }
    }
    const counts=new Map<string,number>();
    for(const date of dates){const ids=days[date];if(date<=eastern&&Array.isArray(ids))counts.set(date,ids.length);}
    return counts;
  }catch{return none;}finally{clearTimeout(timer);}
}
export async function readLateGoalieCoverage(client: SupabaseClient, season:number, startDate:string, endDate:string, now:Date, minAge:number, maxAge:number, deadlineAt:number):Promise<LateGoalieDay[]> {
  const yesterday = goalieDateMillis(completedGoalieDate(now));
  const dates = Array.from({length:maxAge-minAge+1},(_,i)=>new Date(yesterday-(maxAge-i-1)*DAY).toISOString().slice(0,10))
    .filter(date=>date>=startDate && date<=endDate && !(date>="2026-10-04"&&date<="2026-10-06"));
  if (!dates.length) return [];
  const unknown = () => dates.map(date=>({date,age:1+(yesterday-goalieDateMillis(date))/DAY,state:"unknown" as const,goalies:new Set<number>(),pairs:GOALIE_DATASETS.map(dataset=>({dataset,state:"unknown" as const}))}));
  const opts={deadlineAt,requestTimeoutMs:5000,countMode:"per-pass" as const};
  try {
    const sources = await Promise.all([
      readReportSource<Game>((from,to,signal,q)=>client.from("games").select("id,date,seasonId,type,homeTeamId,awayTeamId,startTime,game_state,game_schedule_state,game_state_observed_at,home:teams!games_homeTeamId_fkey(abbreviation),away:teams!games_awayTeamId_fkey(abbreviation)",{count:q.count})
        .eq("seasonId",season).eq("type",2).in("date",dates).order("date").order("id").range(from,to).abortSignal(signal),reportRowIdentity,500,4,15000,opts),
      readReportSource<Wgo>((from,to,signal,q)=>client.from("wgo_goalie_stats").select("goalie_id,game_id,date,season_id,games_played,home_road,team_abbreviation",{count:q.count})
        .eq("season_id",season).in("date",dates).order("date").order("goalie_id").order("game_id").range(from,to).abortSignal(signal),reportRowIdentity,500,4,15000,opts),
      ...GOALIE_DATASETS.map(dataset=>readReportSource<Nst>((from,to,signal,q)=>client.from(goalieLateTable(dataset)).select("player_id,date_scraped,season",{count:q.count})
        .eq("season",season).in("date_scraped",dates).order("date_scraped").order("player_id").range(from,to).abortSignal(signal),reportRowIdentity,500,4,15000,opts))
    ] as const);
    const [games,wgo,...nst]=sources;
    if(!games.complete||!wgo.complete)return unknown();
    const dualAbsent=dates.filter(date=>!games.rows.some(r=>r.date===date)&&!wgo.rows.some(r=>r.date===date));
    const scheduleCounts=await readLateScheduleCounts(client,season,dualAbsent,now,deadlineAt);
    return dates.map(date=>{
      const allGames=games.rows.filter(r=>r.date===date), w=wgo.rows.filter(r=>r.date===date);
      const excluded=allGames.filter(r=>["PPD","SUSP","CNCL"].includes(r.game_schedule_state??""));
      const g=allGames.filter(r=>!excluded.includes(r));
      const ids=new Set<number>(),goalies=new Set<number>();
      const valid=allGames.every(r=>{
        const final=resolveGameFinality(r,now);
        const good=Number.isSafeInteger(r.id)&&r.id>0&&!ids.has(r.id)&&r.seasonId===season&&r.type===2&&Number.isSafeInteger(r.homeTeamId)&&Number.isSafeInteger(r.awayTeamId)&&r.homeTeamId!==r.awayTeamId&&abbrev(r.home)!==null&&abbrev(r.away)!==null&&abbrev(r.home)!==abbrev(r.away)&&(
          excluded.includes(r) ? !w.some(row=>row.game_id===r.id) :
            final.isFinal&&final.basis==="game_state"&&Date.parse(r.game_state_observed_at??"")<=now.getTime()&&Date.parse(r.game_state_observed_at??"")>=Date.parse(r.startTime??""));
        ids.add(r.id);return good;
      }) && w.every(r=>Number.isSafeInteger(r.goalie_id)&&r.goalie_id>0&&ids.has(r.game_id)&&r.season_id===season&&Number.isSafeInteger(r.games_played)&&r.games_played>=0&&["H","R"].includes(r.home_road)&&r.team_abbreviation===abbrev(r.home_road==="H"?g.find(game=>game.id===r.game_id)?.home:g.find(game=>game.id===r.game_id)?.away));
      const appearances=w.filter(r=>r.games_played>0);
      const fullyCovered=valid&&g.every(game=>["H","R"].every(side=>appearances.some(r=>r.game_id===game.id&&r.home_road===side)));
      for(const r of appearances)goalies.add(r.goalie_id);
      const state:LateGoalieDay["state"]=!fullyCovered||goalies.size!==appearances.length?"unknown":g.length?"played":excluded.length||scheduleCounts.get(date)===0?"no_games":"unknown";
      return {date,age:1+(yesterday-goalieDateMillis(date))/DAY,state,goalies,
        ...(state === "unknown" && dualAbsent.includes(date) && !scheduleCounts.has(date) ? {unconfirmedNoGames: true as const} : {}),
        pairs:GOALIE_DATASETS.map((dataset,i)=>{
        const source=nst[i], rows=source?.rows.filter(r=>r.date_scraped===date)??[], actual=new Set(rows.map(r=>r.player_id));
        const status=state!=="played"||!source?.complete||rows.some(r=>!Number.isSafeInteger(r.player_id)||r.player_id<=0||r.season!==season)||actual.size!==rows.length?"unknown"
          : !rows.length?"missing":!latePageMatches(dataset,goalies,[...actual])?"partial":"present";
        return {dataset,state:status};
      })};
    });
  } catch{return unknown();}
}
export type LastNightGoalieProof = {state:"played"|"no_games"|"incomplete"|"unknown";reason:string};
// Last night only: the 03:00 UTC schedule is a count, not finality. Do not
// depend on WGO for a positive count; it may not yet have run.
export async function readLastNightGoalieProof(client:SupabaseClient,season:number,date:string,now:Date,deadlineAt:number,
  progress:readonly {datasetType:string;status:string}[], skippedFree:boolean):Promise<LastNightGoalieProof> {
  const unknown=(reason:string):LastNightGoalieProof=>({state:"unknown",reason});
  const incomplete=(reason:string):LastNightGoalieProof=>({state:"incomplete",reason});
  try{
    const n=(await readLateScheduleCounts(client,season,[date],now,deadlineAt)).get(date);
    if(n===undefined)return unknown("schedule_count_unknown");
    const ten=progress.length===10&&new Set(progress.map(p=>p.datasetType)).size===10&&GOALIE_DATASETS.every(d=>progress.some(p=>p.datasetType===d&&["processed","skipped","empty_valid"].includes(p.status)));
    if(!ten&&!(n===0&&skippedFree&&progress.length===0))return incomplete("ordinary_last_night_pairs_incomplete");
    const opts={deadlineAt,requestTimeoutMs:5000,countMode:"per-pass" as const};
    const nst=await Promise.all(GOALIE_DATASETS.map(dataset=>readReportSource<Nst>((from,to,signal,q)=>client.from(goalieLateTable(dataset)).select("player_id,date_scraped,season",{count:q.count})
      .eq("season",season).in("date_scraped",[date]).order("date_scraped").order("player_id").range(from,to).abortSignal(signal),reportRowIdentity,500,4,15000,opts)));
    const sets=nst.map(source=>new Set(source.rows.map(r=>r.player_id)));
    if(nst.some((source,i)=>!source.complete||source.rows.some(r=>r.date_scraped!==date||r.season!==season||!Number.isSafeInteger(r.player_id)||r.player_id<=0)||sets[i].size!==source.rows.length))return unknown("last_night_table_read_unknown");
    if(n===0){
      const [games,wgo]=await Promise.all([
        readReportSource<{id:number}>((from,to,signal,q)=>client.from("games").select("id",{count:q.count}).eq("seasonId",season).eq("type",2).in("date",[date]).order("id").range(from,to).abortSignal(signal),reportRowIdentity,500,4,15000,opts),
        readReportSource<{goalie_id:number;game_id:number}>((from,to,signal,q)=>client.from("wgo_goalie_stats").select("goalie_id,game_id",{count:q.count}).eq("season_id",season).in("date",[date]).order("goalie_id").order("game_id").range(from,to).abortSignal(signal),reportRowIdentity,500,4,15000,opts)
      ]);
      if(!games.complete||!wgo.complete||games.rows.length||wgo.rows.length)return unknown("free_day_game_or_wgo_contradiction_or_unknown");
      if(sets.some(ids=>ids.size)||progress.some(p=>p.status!=="empty_valid"))return incomplete("free_day_ordinary_not_empty");
      return {state:"no_games",reason:"schedule_zero_all_empty"};
    }
    const expected=sets[0];
    if(sets.slice(0,6).some(ids=>ids.size!==expected.size||[...ids].some(id=>!expected.has(id))))return incomplete("core_goalie_sets_incomplete");
    if(expected.size<2*n)return incomplete("core_goalie_count_below_schedule");
    if(sets.slice(6).some((ids,i)=>[...ids].some(id=>!expected.has(id))||!ids.size&&!progress.some(p=>p.datasetType===GOALIE_DATASETS[i+6]&&p.status==="empty_valid")))return incomplete("special_teams_subset_incomplete");
    return {state:"played",reason:"schedule_count_and_core_sets_complete"};
  }catch{return unknown("last_night_read_unknown");}
}

export function latePageMatches(dataset:GoalieDataset, expected:Set<number>, ids:number[]):boolean {
  const unique=new Set(ids);
  return unique.size===ids.length&&ids.every(id=>expected.has(id))&&(!isCore(dataset)||ids.length===expected.size);
}


// The audit wrapper retains a bounded preview even when later ordinary
// details are cut. Only decode the exact leading late fields, never infer
// whether an unknown write succeeded from the preview.
export function lateGoalieAuditWarnings(response:unknown):string[] {
  let value:unknown=response;
  if(typeof response==="string"){
    try{value=JSON.parse(response);}catch{
      const prefix=response.match(/^\{"lateGoaliePairs":(\[[^\]]*\]),"lateGoalieStatus":"([a-z_]+)","lateGoalieReason":"([a-z_]+)"/);
      if(!prefix)return [];
      try{value={lateGoaliePairs:JSON.parse(prefix[1]),lateGoalieStatus:prefix[2],lateGoalieReason:prefix[3]};}catch{return [];}
    }
  }
  if(!value||typeof value!=="object"||Array.isArray(value))return [];
  const r=value as Record<string,unknown>;
  if(!Array.isArray(r.lateGoaliePairs)||r.lateGoaliePairs.length>10||typeof r.lateGoalieStatus!=="string"||typeof r.lateGoalieReason!=="string"||
    !/^[a-z_]{1,80}$/.test(r.lateGoalieStatus)||!/^[a-z_]{1,80}$/.test(r.lateGoalieReason))return [];
  const warnings:string[]=[];
  for(const pair of r.lateGoaliePairs){
    if(!pair||typeof pair!=="object"||typeof pair.date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(pair.date)||
      !GOALIE_DATASETS.some(d=>goalieLateTable(d)===pair.table)||typeof pair.at!=="string"||!Number.isFinite(Date.parse(pair.at)))continue;
    if(pair.result==="write_unknown"&&pair.rows===null)warnings.push(`Late goalie repair ${pair.date} ${pair.table}: write outcome unknown at ${pair.at}; no overwrite, checked afresh next eligible night.`);
  }
  if(r.lateGoalieStatus!=="finished"&&!["nothing_to_repair","no_regular_season_dates"].includes(r.lateGoalieReason))warnings.push(`Late goalie repair ${r.lateGoalieStatus}: ${r.lateGoalieReason}.`);
  return warnings;
}
