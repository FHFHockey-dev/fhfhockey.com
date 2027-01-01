import type { ReactNode } from "react";

type Provider = "yahoo" | "fantrax" | "espn";
type JsonRecord = Record<string, unknown>;
function record(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

/** A four-digit Fantrax year has no declared start/end convention in the stored contract.
 * Retain it unless either interpretation is past. Never infer a season from import/update time.
 */
export function seasonStarts(provider: Provider, value: unknown): number[] | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text=String(value).trim();
  const span=text.match(/^(\d{4})\s*[-–/]\s*(\d{4}|\d{2})$/) ?? text.match(/^(\d{4})(\d{4})$/);
  const valid=(year:number)=>Number.isInteger(year)&&year>=1900&&year<=2999;
  if (span) {
    const start=Number(span[1]),end=Number(span[2]);
    return valid(start)&&(span[2].length===2?(start+1)%100===end:start+1===end)?[start]:null;
  }
  if (!/^\d{4}$/.test(text)||!valid(Number(text))) return null;
  const year=Number(text);
  return provider==="yahoo"?[year]:provider==="espn"?[year-1]:[year-1,year];
}

export function isPastSeason(provider: Provider, evidence: readonly unknown[], now=new Date()): boolean {
  const supplied=evidence.filter(value=>value!=null&&value!=="");
  if (!supplied.length || !Number.isFinite(now.getTime())) return false;
  // Two different bare Fantrax years are conflicting stored claims, not proof that
  // one field uses a start convention and the other an end convention.
  if (provider==="fantrax" && new Set(supplied.map(String).map(value=>value.trim()).filter(value=>/^\d{4}$/.test(value))).size>1) return false;
  let possible: number[] | undefined;
  for (const value of supplied) {
    const years=seasonStarts(provider,value);
    if (!years) return false;
    possible=possible?possible.filter(year=>years.includes(year)):years;
  }
  // ESPN account's existing season selector turns over in August; FHFH/Yahoo
  // use July season starts. Fantrax conservatively uses the later possible season.
  const currentStart=now.getFullYear()-(now.getMonth()>=(provider==="espn"?7:6)?0:1);
  return Boolean(possible?.length&&possible.every(year=>year<currentStart));
}

type YahooLeague = {id:string;external_league_key:string;season_key:unknown;league_metadata:unknown};
const yahooLeagueEvidence=(league:YahooLeague)=>[league.season_key,record(league.league_metadata).season];
export function isPastYahooLeague(league:YahooLeague,now?:Date) {
  return isPastSeason("yahoo",yahooLeagueEvidence(league),now);
}
export function isPastSavedTeam(team:{is_default:boolean;provider:string|null;external_league_key:string|null;settings_snapshot:unknown},leagues:readonly YahooLeague[],now?:Date) {
  if (team.is_default||team.provider!=="yahoo") return false;
  const snapshot=record(team.settings_snapshot);
  const snapshotId=typeof snapshot.external_league_id==="string"?snapshot.external_league_id:null;
  const fromId=snapshotId?leagues.filter(league=>league.id===snapshotId):[];
  const fromKey=team.external_league_key?leagues.filter(league=>league.external_league_key===team.external_league_key):[];
  if (fromId.length>1||fromKey.length>1||fromId.length&&fromKey.length&&fromId[0].id!==fromKey[0].id) return false;
  if (fromId.length&&team.external_league_key&&fromId[0].external_league_key!==team.external_league_key) return false;
  if (fromKey.length&&snapshotId&&fromKey[0].id!==snapshotId) return false;
  const linked=fromId[0]??fromKey[0];
  return isPastSeason("yahoo",[record(snapshot.league_metadata).season,...(linked?yahooLeagueEvidence(linked):[])],now);
}

/** Native disclosure retains every existing row and its actions; never changes the data list. */
export default function PastSeasons<T>({items,isPast,render,detailsClassName,groupClassName}:{items:readonly T[];isPast:(item:T)=>boolean;render:(item:T)=>ReactNode;detailsClassName?:string;groupClassName?:string}) {
  const current:T[]=[],past:T[]=[];
  for (const item of items) (isPast(item)?past:current).push(item);
  return <>
    {current.map(render)}
    {past.length>0?<details className={detailsClassName}>
      <summary>Past seasons ({past.length})</summary>
      <div className={groupClassName}>{past.map(render)}</div>
    </details>:null}
  </>;
}
