import type { SupabaseClient } from "@supabase/supabase-js";
import { readReportSource } from "lib/cron/reportSource";
import { teamsInfo } from "lib/teamsInfo";

export const TEAM_REPAIR_TABLES=["nst_team_all","nst_team_5v5","nst_team_pp","nst_team_pk"] as const;
export type TeamRepairTable=typeof TEAM_REPAIR_TABLES[number];
export type TeamRepairDay={date:string;expected:string[];opponents:Record<string,string>;physicalMissing:Partial<Record<TeamRepairTable,string[]>>;missing:Partial<Record<TeamRepairTable,string[]>>;complete:Partial<Record<TeamRepairTable,boolean>>;unknown?:Partial<Record<TeamRepairTable,true>>};
export type TeamRepairCoverage={days:TeamRepairDay[];newestStoredDate:Partial<Record<TeamRepairTable,string|null>>};
type GameRow={id:number;date:string;seasonId:number;type:number;homeTeamId:number;awayTeamId:number;home:unknown;away:unknown;game_schedule_state:string|null};
type StoredRow={date:string;team_abbreviation:string;gp:number};
const EXCLUDED=new Set(["PPD","SUSP","CNCL"]);
const validDate=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
export const repairDateIsValid=validDate;
const validTeam=(v:unknown):v is string=>typeof v==="string"&&Object.hasOwn(teamsInfo,v);
const abbr=(v:unknown):string|null=>{
  const x=Array.isArray(v)?v.length===1?v[0]:null:v;
  if(!x||typeof x!=="object"||!("abbreviation" in x)||!validTeam(x.abbreviation))return null;
  return x.abbreviation;
};
const opts=(deadlineAt:number)=>({deadlineAt,requestTimeoutMs:5000,countMode:"per-pass" as const});
function validateStored(rows:StoredRow[],from:string,to:string,expected:ReadonlyMap<string,Set<string>>,table:TeamRepairTable){
  const stored=new Map<string,Set<string>>();
  let newest:string|null=null;
  const unknown=new Set<string>();
  for(const row of rows){
    if(!row||!validDate(row.date)||row.date<from||row.date>to||!validTeam(row.team_abbreviation))throw Error("Unreadable team coverage for "+table);
    const seen=stored.get(row.date)??new Set<string>();
    if(seen.has(row.team_abbreviation))throw Error("Duplicate stored team/date for "+table);
    seen.add(row.team_abbreviation);stored.set(row.date,seen);
    if(!newest||row.date>newest)newest=row.date;
    const teams=expected.get(row.date);
    // Rows on non-played dates never imply a game and are not overwritten.
    if(teams&&(!teams.has(row.team_abbreviation)||row.gp!==1))unknown.add(row.date);
  }
  return {stored,newest,unknown};
}
export function classifyTeamRepairDay(date:string,expected:string[],opponents:Record<string,string>,physicalMissing:TeamRepairDay["physicalMissing"],unknown:NonNullable<TeamRepairDay["unknown"]>={}):TeamRepairDay{
  const complete:TeamRepairDay["complete"]={};
  for(const table of TEAM_REPAIR_TABLES)if(physicalMissing[table]!==undefined)complete[table]=!unknown[table]&&physicalMissing[table]!.length===0;
  const pp=physicalMissing.nst_team_pp,pk=physicalMissing.nst_team_pk;
  if(pp&&pk){
    const a=new Set(pp),b=new Set(pk);
    const reciprocal=complete.nst_team_5v5===true&&!unknown.nst_team_pp&&!unknown.nst_team_pk&&pp.length<expected.length&&pk.length<expected.length&&pp.every(team=>b.has(opponents[team]))&&pk.every(team=>a.has(opponents[team]));
    complete.nst_team_pp=reciprocal;complete.nst_team_pk=reciprocal;
  }
  return {date,expected,opponents,physicalMissing,complete,unknown,missing:Object.fromEntries(Object.entries(physicalMissing).map(([table,missing])=>[table,complete[table as TeamRepairTable]?[]:missing]))};
}
export async function readTeamRepairCoverage(client:SupabaseClient,seasonId:number,from:string,to:string,tables:readonly TeamRepairTable[],deadlineAt:number):Promise<TeamRepairCoverage>{
  if(!Number.isSafeInteger(seasonId)||!validDate(from)||!validDate(to)||from>to||!tables.length||new Set(tables).size!==tables.length||tables.some(t=>!TEAM_REPAIR_TABLES.includes(t)))throw Error("Invalid team coverage scope");
  const gamesSource=await readReportSource<GameRow>((a,b,signal,q)=>client.from("games")
    .select("id,date,seasonId,type,homeTeamId,awayTeamId,game_schedule_state,home:teams!games_homeTeamId_fkey(abbreviation),away:teams!games_awayTeamId_fkey(abbreviation)",{count:q.count})
    .eq("seasonId",seasonId).eq("type",2).gte("date",from).lte("date",to).order("date").order("id").range(a,b).abortSignal(signal),
    row=>String(row.id),500,40,15000,opts(deadlineAt));
  if(!gamesSource.complete)throw Error("Games coverage unreadable or incomplete");
  const expected=new Map<string,Set<string>>();
  const opponentsByDate=new Map<string,Record<string,string>>();
  for(const game of gamesSource.rows){
    if(!game||!Number.isSafeInteger(game.id)||game.id<=0||game.seasonId!==seasonId||game.type!==2||!validDate(game.date)||game.date<from||game.date>to)throw Error("Invalid regular-season game row");
    if(EXCLUDED.has(game.game_schedule_state??""))continue;
    const h=abbr(game.home),r=abbr(game.away);
    if(!h||!r||h===r||!Number.isSafeInteger(game.homeTeamId)||!Number.isSafeInteger(game.awayTeamId)||game.homeTeamId===game.awayTeamId)throw Error("Unverified team identity in games coverage");
    const seen=expected.get(game.date)??new Set<string>();
    if(seen.has(h)||seen.has(r))throw Error("Duplicate played team in one date");
    seen.add(h);seen.add(r);expected.set(game.date,seen);
    const opponents=opponentsByDate.get(game.date)??{};opponents[h]=r;opponents[r]=h;opponentsByDate.set(game.date,opponents);
  }
  const needed=tables.includes("nst_team_pp")||tables.includes("nst_team_pk")?[...new Set([...tables,"nst_team_5v5","nst_team_pp","nst_team_pk"] as TeamRepairTable[])]:tables;
  const stored=await Promise.all(needed.map(async table=>{
    const s=await readReportSource<StoredRow>((a,b,signal,q)=>client.from(table).select("date,team_abbreviation,gp",{count:q.count})
      .gte("date",from).lte("date",to).order("date").order("team_abbreviation").range(a,b).abortSignal(signal),
      row=>row.date+"/"+row.team_abbreviation,500,40,15000,opts(deadlineAt));
    if(!s.complete)throw Error("Table coverage unreadable or incomplete: "+table);
    return {table,...validateStored(s.rows,from,to,expected,table)};
  }));
  return {
    newestStoredDate:Object.fromEntries(stored.map(s=>[s.table,s.newest])),
    days:[...expected.entries()].sort(([a],[b])=>b.localeCompare(a)).map(([date,teams])=>classifyTeamRepairDay(date,[...teams].sort(),opponentsByDate.get(date)!,
      Object.fromEntries(stored.map(s=>[s.table,[...teams].filter(t=>!s.stored.get(date)?.has(t)).sort()])),
      Object.fromEntries(stored.filter(s=>s.unknown.has(date)).map(s=>[s.table,true]))))

  };
}
export class StoredTeamCohortUnknown extends Error {
  constructor(readonly table:TeamRepairTable,readonly date:string){super("Stored team/date cohort contradicts played games for "+table+" "+date);}
}
export async function readTeamRepairMissing(client:SupabaseClient,table:TeamRepairTable,date:string,expected:readonly string[],deadlineAt:number):Promise<string[]>{
  const s=await readReportSource<StoredRow>((a,b,signal,q)=>client.from(table).select("date,team_abbreviation,gp",{count:q.count})
    .eq("date",date).order("date").order("team_abbreviation").range(a,b).abortSignal(signal),
    row=>row.date+"/"+row.team_abbreviation,500,4,15000,opts(deadlineAt));
  if(!s.complete)throw Error("Date/team coverage unreadable or incomplete: "+table+" "+date);
  const {stored,unknown}=validateStored(s.rows,date,date,new Map([[date,new Set(expected)]]),table);
  if(unknown.has(date))throw new StoredTeamCohortUnknown(table,date);
  return expected.filter(t=>!stored.get(date)?.has(t));
}

export async function readTeamRepairSpecialDay(client:SupabaseClient,date:string,expected:string[],opponents:Record<string,string>,deadlineAt:number):Promise<TeamRepairDay>{
  const needed=["nst_team_5v5","nst_team_pp","nst_team_pk"] as const;
  const unknown:NonNullable<TeamRepairDay["unknown"]>={};
  const missing=await Promise.all(needed.map(async table=>{
    try{return await readTeamRepairMissing(client,table,date,expected,deadlineAt);}
    catch(error){if(!(error instanceof StoredTeamCohortUnknown))throw error;unknown[table]=true;return expected;}
  }));
  return classifyTeamRepairDay(date,expected,opponents,Object.fromEntries(needed.map((table,i)=>[table,missing[i]])),unknown);
}
