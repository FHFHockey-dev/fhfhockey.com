import { getSchedule } from "lib/NHL/client";
import { DAYS, type GameData, type ScheduleData } from "lib/NHL/types";
import { isRegularSeasonOrPlayoffGameType } from "lib/NHL/playoffs";
import { resolveScheduleGameTeamIdentity, resolveCanonicalTeamIdentityForSource } from "lib/NHL/seasonAwareScheduleTeam";
import { deriveYahooSeason } from "./playerOwnership";
import { DEFAULT_SKATER_FANTASY_POINTS as POINTS } from "lib/projectionsConfig/fantasyPointsConfig";

type Projection = {
  player_id: number; player_name?: string; position?: string; teamIdentity?: { source?: {id?: number} };
  g?: number|null; a?: number|null; ppp?: number|null; sog?: number|null; hit?: number|null; blk?: number|null;
  availability?: {state?: string; game_id?: number|null; expected_for_game?: number|null}|null;
};
type ForecastResponse = { requestedDate?: string; asOfDate?: string; horizonGames?: number; resolvedSeasonId?: number; fallbackApplied?: boolean; data?: unknown[] };
type OwnershipResponse = { success?: boolean; requestedSeason?: number; seasonFallbackApplied?: boolean; players?: Array<{playerId:number; ownership:number|null; observedOn?:string|null; unavailableReason?:string}> };
export type WeekAdd = { playerId:number; name:string; team:string; position:string; ownership:number; total:number|null; games:number; forecastGames:number; untimed:number; unclear:boolean; conditional:boolean; incompleteHeads?:boolean };
export type WeekAdds = { rows:WeekAdd[]; failures:string[]; tooMany:boolean };
type Day = {date:string; timed:GameData[]; untimed:GameData[]; uncertain:boolean; oddTeams:Set<number>};
const safeNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const validId = (v:unknown):v is number => safeNumber(v) && Number.isSafeInteger(v) && v>0;
/** Copy only the fields consumed below; never hold a raw response or a goalie row in a cache. */
function cleanProjection(value:unknown):Projection|null {
  if(!value||typeof value!=="object") return null;
  const r=value as Projection;
  if(!validId(r.player_id)||typeof r.position!=="string"||!/^(C|L|LW|R|RW|F|D|LD|RD)$/i.test(r.position)) return null;
  const team=r.teamIdentity?.source?.id;
  const availability=r.availability;
  const knownHead=(v:unknown)=>safeNumber(v)?v:null;
  const state=availability?.state;
  return {
    player_id:r.player_id, player_name:typeof r.player_name==="string"?r.player_name:undefined, position:r.position,
    teamIdentity:{source:{id:validId(team)?team:undefined}},
    g:knownHead(r.g),a:knownHead(r.a),ppp:knownHead(r.ppp),sog:knownHead(r.sog),hit:knownHead(r.hit),blk:knownHead(r.blk),
    availability:availability ? {
      state:state==null?undefined:typeof state==="string"&&["projected_lineup","confirmed_out","uncertain","unknown"].includes(state)?state:"unknown",
      // A supplied but invalid game id is evidence of a mismatch, not an absent id.
      game_id:availability.game_id==null?null:validId(availability.game_id)?availability.game_id:0,
      expected_for_game:availability.expected_for_game===0?0:null,
    }:null,
  };
}
const WEEK_CACHE_TTL_MS=60_000;
const WEEK_CACHE_MAX_DAYS=7;
const WEEK_CACHE_MAX_ROWS_PER_DAY=1000;
const cleanWeekCache=new Map<string,{expiresAt:number;rows:Projection[]}>();
const weekPending=new Map<string,Promise<Projection[]>>();
export function clearThisWeekForecastCache():void {cleanWeekCache.clear();}
async function getWeekJson<T>(url:string):Promise<T>{
  const response=await fetch(url,{cache:"no-store"});
  if(!response.ok) throw new Error("Week request failed.");
  return await response.json() as T;
}
/** Only this cleaned reader result is stored/reused. Tonight's raw cache is never read or written here. */
export async function readThisWeekForecastRows(date:string,season:number):Promise<Projection[]> {
  const key=`${season}:${date}`, now=Date.now();
  for(const [cacheKey,value] of cleanWeekCache) if(value.expiresAt<=now) cleanWeekCache.delete(cacheKey);
  const hit=cleanWeekCache.get(key);
  if(hit){cleanWeekCache.delete(key);cleanWeekCache.set(key,hit);return hit.rows;}
  const pending=weekPending.get(key);if(pending)return pending;
  const request=(async()=>{
    const payload=await getWeekJson<ForecastResponse>(`/api/v1/forge/players?date=${date}&horizon=1`);
    if(payload?.requestedDate!==date||payload.asOfDate!==date||payload.horizonGames!==1||payload.resolvedSeasonId!==season||payload.fallbackApplied!==false||!Array.isArray(payload.data))throw new Error("Forecast does not match date");
    // Raw payload is function-local and immediately reduced, before any cache admission.
    const rows=payload.data.flatMap(value=>{const clean=cleanProjection(value);return clean?[clean]:[];});
    if(rows.length<=WEEK_CACHE_MAX_ROWS_PER_DAY&&now+WEEK_CACHE_TTL_MS>Date.now()){
      cleanWeekCache.set(key,{expiresAt:now+WEEK_CACHE_TTL_MS,rows});
      while(cleanWeekCache.size>WEEK_CACHE_MAX_DAYS) cleanWeekCache.delete(cleanWeekCache.keys().next().value!);
    }
    // Oversized dates are not cached or truncated; the caller still enforces the aggregate ID cap.
    return rows;
  })().finally(()=>weekPending.delete(key));
  weekPending.set(key,request);return request;
}
function etDate(now:number):string { const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(now)); return ["year","month","day"].map(k=>parts.find(p=>p.type===k)?.value).join("-"); }
export function remainingWeekCutoff(date:string,now:number):string {return [date,etDate(now)].sort()[1];}
export function weekDates(date:string):string[] {
  const d=new Date(date+"T00:00:00Z");
  if(!Number.isFinite(+d) || d.toISOString().slice(0,10)!==date) return [];
  d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
  return Array.from({length:7},(_,i)=>new Date(+d+i*86400000).toISOString().slice(0,10));
}
export function weekScheduleDays(schedule:ScheduleData, dates:string[], season:number, now:number):Day[] {
  return dates.map((date,index)=>{
    const records=new Map<number,GameData>(); const appearances=new Map<number,Set<number>>();
    let uncertain=!schedule.coveredDates?.includes(date) || !Number.isFinite(Date.parse(schedule.retrievedAt??""));
    for(const [id,row] of Object.entries(schedule.data??{})) {
      const g=row[DAYS[index]];
      if(!g) continue;
      if(!validId(g.id)||g.gameDate!==date||!validId(g.homeTeam?.id)||!validId(g.awayTeam?.id)||g.homeTeam.id===g.awayTeam.id ||
        ![g.homeTeam.id,g.awayTeam.id].includes(Number(id))) {uncertain=true;continue;}
      const old=records.get(g.id);
      if(old && JSON.stringify(old)!==JSON.stringify(g)) uncertain=true;
      records.set(g.id,g);
      const sides=appearances.get(g.id)??new Set<number>(); sides.add(Number(id)); appearances.set(g.id,sides);
    }
    if(records.size!==schedule.numGamesPerDay?.[index]||[...appearances.values()].some(s=>s.size!==2)) uncertain=true;
    const teamCount=new Map<number,number>();
    const timed:GameData[]=[],untimed:GameData[]=[];
    // One known game in an unknown state says nothing about the other teams.
    const oddTeams=new Set<number>();
    for(const g of records.values()) {
      if(g.season!==season||!isRegularSeasonOrPlayoffGameType(g.gameType)) continue;
      if(["PPD","CNCL"].includes(g.gameScheduleState??"")||["LIVE","CRIT","OVER","FINAL","OFF"].includes(g.gameState??"")) continue;
      if(!["FUT","PRE"].includes(g.gameState??"")||!["OK","TBD"].includes(g.gameScheduleState??"")) {oddTeams.add(g.homeTeam.id);oddTeams.add(g.awayTeam.id);continue;}
      for(const id of [g.homeTeam.id,g.awayTeam.id]) teamCount.set(id,(teamCount.get(id)??0)+1);
      const start=Date.parse(g.startTimeUTC??"");
      if(!Number.isFinite(start)||g.gameScheduleState==="TBD") {untimed.push(g);continue;}
      if(etDate(start)!==date) {uncertain=true;continue;}
      if(start>now) timed.push(g);
    }
    if([...teamCount.values()].some(n=>n>1)) uncertain=true;
    return {date,timed,untimed,uncertain,oddTeams};
  });
}
const hasTeam=(g:GameData,team:number)=>g.homeTeam.id===team||g.awayTeam.id===team;
function score(row:Projection):number|null {
  const heads=[row.g,row.a,row.ppp,row.sog,row.hit,row.blk];
  if(!heads.every(safeNumber)) return null;
  const state=row.availability?.state;
  if(state==="confirmed_out" && row.availability?.expected_for_game===0) return 0;
  if(state != null && state!=="projected_lineup") return null;
  return (row.g as number)*POINTS.GOALS!+(row.a as number)*POINTS.ASSISTS!+(row.ppp as number)*POINTS.PP_POINTS!+(row.sog as number)*POINTS.SHOTS_ON_GOAL!+(row.hit as number)*POINTS.HITS!+(row.blk as number)*POINTS.BLOCKED_SHOTS!;
}
const queue: Array<()=>void>=[];
let inFlight=0;
function limited<T>(run:()=>Promise<T>):Promise<T> {
  return new Promise((resolve,reject)=>{
    const next=()=>{inFlight++; void Promise.resolve().then(run).then(resolve,reject).finally(()=>{inFlight--;queue.shift()?.();});};
    if(inFlight<3) next(); else queue.push(next);
  });
}
/** No retries; every source call shares the same three-request ceiling. */
export async function loadThisWeekAdds(date:string, now=Date.now(), active=()=>true):Promise<WeekAdds> {
  const result:WeekAdds={rows:[],failures:[],tooMany:false};
  const dates=weekDates(date);
  if(!dates.length) return {...result,failures:["schedule"]};
  const selectedSeason=deriveYahooSeason(date);
  const season=selectedSeason*10000+selectedSeason+1;
  const cutoff=remainingWeekCutoff(date,now);
  let schedule:ScheduleData;
  const call=<T>(run:()=>Promise<T>)=>limited(()=>{if(!active()) throw new Error("Week selection changed");return run();});
  try {schedule=await call(()=>getSchedule(dates[0],{includeOdds:false}));}
  catch {return {...result,failures:["schedule"]};}
  const remaining=weekScheduleDays(schedule,dates,season,now).filter(day=>day.date>=cutoff);
  if(remaining.some(d=>d.uncertain)) result.failures.push(...remaining.filter(d=>d.uncertain).map(d=>d.date+" schedule"));
  const forecasts=await Promise.all(remaining.filter(d=>d.timed.length>0).map(async day=>{
    try {
      const rows=await call(()=>readThisWeekForecastRows(day.date,season));
      return {day,rows};
    } catch {result.failures.push(day.date);return {day,rows:[]};}
  }));
  const byId=new Map<number,Array<{day:Day;row:Projection}>>();
  forecasts.forEach(({day,rows})=>rows.forEach(row=>{const items=byId.get(row.player_id)??[];items.push({day,row});byId.set(row.player_id,items);}));
  const ids=[...byId.keys()].sort((a,b)=>a-b);
  if(ids.length>1000) return {...result,tooMany:true};
  const groups=Array.from({length:Math.ceil(ids.length/500)},(_,i)=>ids.slice(i*500,i*500+500));
  const ownership=new Map<number,number>();
  await Promise.all(groups.map(async(group,index)=>{
    try {
      const params=new URLSearchParams({playerIds:group.join(","),season:String(selectedSeason)});
      const data=await call(()=>getWeekJson<OwnershipResponse>(`/api/v1/transactions/ownership-snapshots?${params}`));
      if(data?.success!==true||data.requestedSeason!==selectedSeason||data.seasonFallbackApplied!==false||!Array.isArray(data.players)) throw new Error("Ownership season unavailable");
      const seen=new Set<number>();
      for(const row of data.players){
        if(!group.includes(row.playerId)) continue;
        if(seen.has(row.playerId)){ownership.delete(row.playerId);continue;} seen.add(row.playerId);
        const stamp=Date.parse((row.observedOn??"")+"T00:00:00Z");
        if(!row.unavailableReason&&safeNumber(row.ownership)&&row.ownership>=25&&row.ownership<=75&&Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===row.observedOn&&now-stamp>=0&&now-stamp<=3*86400000) ownership.set(row.playerId,row.ownership);
      }
    } catch {result.failures.push(`ownership group ${index+1}`);}
  }));
  for(const [playerId,items] of byId) {
    const own=ownership.get(playerId);if(own==null)continue;
    const first=items[0].row;
    const teams=new Set(items.map(x=>x.row.teamIdentity?.source?.id));
    const team=first.teamIdentity?.source?.id;
    const identity=validId(team)?resolveScheduleGameTeamIdentity(team,season):null;
    const canonical=identity?resolveCanonicalTeamIdentityForSource(identity):null;
    let unclear=teams.size!==1||!validId(team)||!canonical||remaining.some(d=>d.uncertain||d.oddTeams.has(team));
    const eligible=validId(team)?remaining.flatMap(d=>d.timed.filter(g=>hasTeam(g,team))):[];
    const untimed=validId(team)?remaining.flatMap(d=>d.untimed.filter(g=>hasTeam(g,team))).length:0;
    const scored=new Map<number,number>();
    const seen=new Set<number>();
    let conditional=false;
    let incompleteHeads=false;
    for(const {day,row} of items){
      const matches=validId(team)?day.timed.filter(g=>hasTeam(g,team)):[];
      if(matches.length!==1||row.teamIdentity?.source?.id!==team||day.uncertain) {unclear=true;continue;}
      const match=matches[0];
      if((row.availability?.game_id!=null && row.availability.game_id!==match.id)||seen.has(match.id)) {unclear=true;continue;}
      seen.add(match.id);
      const points=score(row);
      if(points===null){const ifPlays=row.availability?.state!=null && row.availability.state!=="projected_lineup"; conditional ||= ifPlays; incompleteHeads ||= !ifPlays; continue;}
      scored.set(match.id,points);
    }
    const total=!unclear&&eligible.length>0&&scored.size===eligible.length?Math.round([...scored.values()].reduce((a,b)=>a+b,0)*100)/100:null; // as Tonight, so equal totals tie
    result.rows.push({playerId,name:first.player_name??`Player ${playerId}`,team:canonical?.abbreviation??"--",position:first.position??"--",ownership:own,total,games:eligible.length,forecastGames:scored.size,untimed,unclear,conditional,incompleteHeads});
  }
  return result;
}
