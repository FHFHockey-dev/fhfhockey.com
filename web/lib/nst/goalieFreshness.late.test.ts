// Table-level coverage fixtures; every identity and date invented.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGoalieFreshness } from "./goalieFreshness.server";
import type { SupabaseClient } from "@supabase/supabase-js";
const now=new Date("2027-01-10T13:00:00Z");
const dates=["2027-01-01","2027-01-02","2027-01-08","2027-01-09"];
const tables=["5v5","ev","all","pp","pk"].flatMap(s=>["counts","rates"].map(r=>"nst_gamelog_goalie_"+s+"_"+r));
function fixture(){
  const rows:Record<string,any[]>={seasons:[{id:20262027,startDate:"2026-09-29",regularSeasonEndDate:"2027-04-15"}],games:[],wgo_goalie_stats:[]};
  for(let i=0;i<dates.length;i++){
    const date=dates[i],id=2026020001+i;
    rows.games.push({id,date,seasonId:20262027,type:2,homeTeamId:1,awayTeamId:2,home:{abbreviation:"AAA"},away:{abbreviation:"BBB"},game_state:"OFF",game_schedule_state:"OK",startTime:date+"T00:00:00Z",game_state_observed_at:date+"T03:00:00Z"});
    rows.wgo_goalie_stats.push(...["H","R"].map((home_road,n)=>({game_id:id,date,season_id:20262027,goalie_id:n+1,games_played:1,home_road,team_abbreviation:home_road==="H"?"AAA":"BBB"})));
  }
  for(const t of tables)rows[t]=dates.flatMap(date_scraped=>[1,2].map(player_id=>({date_scraped,player_id,season:20262027,hd_shots_against:0})));
  const errors=new Set<string>(), calls:string[]=[], inDates:string[][]=[];
  const client={rpc:()=>({abortSignal:()=>Promise.resolve({data:{version:1,enabled:false,configurationKnown:true,reviewRequired:false,pending:0,held:0,inFlight:0,noProgressWindows:0,lastCommitAt:null,datasets:[]},error:null})}),
    from(t:string){let a=0,b=10000;const filters:Array<(x:any)=>boolean>=[];
      const c:any={select:()=>c,eq:(k:string,v:any)=>{filters.push(x=>x[k]===v);return c;},gte:(k:string,v:any)=>{filters.push(x=>x[k]>=v);return c;},lte:(k:string,v:any)=>{filters.push(x=>x[k]<=v);return c;},
        in:(k:string,v:any[])=>{if(k==="date"||k==="date_scraped")inDates.push(v);filters.push(x=>v.includes(x[k]));return c;},order:()=>c,limit:(n:number)=>{b=n;return c;},range:(x:number,y:number)=>{a=x;b=y+1;return c;},abortSignal:()=>{calls.push(t);const data=(rows[t]??[]).filter(x=>filters.every(f=>f(x)));return Promise.resolve({data:errors.has(t)?null:data.slice(a,b),count:data.length,error:errors.has(t)?{message:"offline"}:null});},then:(yes:any,no:any)=>c.abortSignal().then(yes,no)};
      return c;
    }} as unknown as SupabaseClient;
  return {rows,client,errors,calls,inDates};
}
const read=(client:SupabaseClient)=>readGoalieFreshness({client,now,season:{state:"in_season",seasonId:20262027},sourceDeadlineAt:now.getTime()+15000,writerAuditPresent:true});
describe("T48 persisted ten-table report",()=>{
  beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(now);});
  afterEach(()=>vi.useRealTimers());
  it("all ten, missing and partial exact pairs; age9+ stopped and yesterday excluded",async()=>{
    const f=fixture();
    f.rows[tables[0]]=f.rows[tables[0]].filter(x=>x.date_scraped!==dates[0]);
    f.rows[tables[1]]=f.rows[tables[1]].filter(x=>!(x.date_scraped===dates[1]&&x.player_id===2));
    f.rows[tables[6]]=f.rows[tables[6]].filter(x=>x.date_scraped!==dates[2]);
    f.rows[tables[7]]=f.rows[tables[7]].filter(x=>x.date_scraped!==dates[3]);
    const r=await read(f.client);
    expect(tables.every(t=>f.calls.includes(t))).toBe(true);
    const warning=r.warnings.join("\n");
    expect(warning).toContain("2027-01-01 5v5Counts");expect(warning).toContain("no more automatic tries");
    expect(warning).toContain("2027-01-02 5v5Rates");expect(warning).toContain("partial");
    expect(warning).toContain("2027-01-08 ppCounts: empty; can be correct.");
    expect(r.status).toBe("warning");expect(warning).not.toContain("2027-01-09 ppRates");
  });
  it("reports age 2–14 only, labels older dates unchecked and never requests or reports an age 31 hole",async()=>{
    const f=fixture(), old="2026-12-10";
    f.rows.games.push({...f.rows.games[0],id:2026020099,date:old,startTime:old+"T00:00:00Z",game_state_observed_at:old+"T03:00:00Z"});
    f.rows.wgo_goalie_stats.push(...f.rows.wgo_goalie_stats.filter(x=>x.date===dates[0]).map(x=>({...x,date:old,game_id:2026020099})));
    for(const table of tables.slice(1)) f.rows[table].push(...[1,2].map(player_id=>({date_scraped:old,player_id,season:20262027,hd_shots_against:0})));
    // A recent legitimate core hole remains useful and must not be dropped.
    f.rows[tables[0]]=f.rows[tables[0]].filter(row=>row.date_scraped!==dates[0]);
    const r=await read(f.client);
    expect(r.warnings).toContain(dates[0]+" 5v5Counts: missing; no more automatic tries.");
    expect(r.warnings.filter(line=>line==="older than 14 days: not checked here")).toHaveLength(1);
    expect(r.warnings.join("\n")).not.toContain(old+" 5v5Counts");
    expect(f.inDates.flat().includes(old)).toBe(false);
    expect(f.inDates.flat().includes("2026-12-26")).toBe(false); // age 15
    expect(f.inDates.flat().includes("2026-12-27")).toBe(true); // age 14
    expect(f.inDates.flat().includes("2027-01-08")).toBe(true); // age 2
    expect(f.inDates.flat().includes("2027-01-09")).toBe(false); // native yesterday separately
    expect(f.inDates.flat().some(date=>date>="2026-10-04"&&date<="2026-10-06")).toBe(false);
  });

  it("keeps the original single late-reader scope; age 15 is not requested even when a calendar row is absent",async()=>{
    const f=fixture();
    await read(f.client);
    expect(f.inDates.flat()).not.toContain("2026-12-26");
    expect(f.inDates.flat()).toContain("2026-12-27");
    expect(f.inDates.flat()).toContain("2027-01-08");
    expect(f.inDates.flat()).not.toContain("2027-01-09");
  });

  it("existing report cap does not certify the affected dataset, but other known holes remain visible",async()=>{
    const f=fixture();
    f.rows[tables[0]]=Array.from({length:2001},(_,i)=>({date_scraped:dates[0],player_id:i+1,season:20262027}));
    f.rows[tables[1]]=f.rows[tables[1]].filter(row=>row.date_scraped!==dates[0]);
    const r=await read(f.client);
    expect(r.warnings).toContain(dates[0]+" 5v5Counts: unknown; no more automatic tries.");
    expect(r.warnings).toContain(dates[0]+" 5v5Rates: missing; no more automatic tries.");
  });
  it("failed read is explicitly unknown, not a missing row; unknown game not falsely called played",async()=>{
    const f=fixture();f.errors.add(tables[7]);f.rows.games[0].game_state="LIVE";
    const r=await read(f.client);
    expect(r.warnings.join("\n")).toContain("unknown");
    expect(r.warnings.join("\n")).not.toContain("2027-01-01 ppRates: missing");
  });
  it("T56 R2 unconfirmed free day leaves the report coverage status healthy without treating it as confirmed",async()=>{
    const f=fixture();f.rows.games=f.rows.games.filter(x=>x.date!==dates[0]);f.rows.wgo_goalie_stats=f.rows.wgo_goalie_stats.filter(x=>x.date!==dates[0]);
    const days=Object.fromEntries(Array.from({length:15},(_,i)=>{
      const date=new Date(Date.UTC(2027,0,10-i)).toISOString().slice(0,10);
      return [date,f.rows.games.filter(g=>g.date===date).map(g=>g.id)];
    }));
    f.rows.cron_job_audit=[{job_name:"/api/v1/db/update-games",run_time:"2027-01-10T10:06:00Z",status:"success",
      calendar:{version:1,status:"complete",seasonId:20262027,observedAt:"2027-01-10T10:05:00Z",days}}];
    const confirmed=await read(f.client);
    expect(confirmed.status).toBe("healthy");
    expect(confirmed.warnings.join("\n")).not.toContain(dates[0]+" day without games not confirmed today");
    f.rows.cron_job_audit[0].status="failed";
    const r=await read(f.client);
    expect(r.warnings.join("\n")).toContain(dates[0]+" day without games not confirmed today");
    expect(r.status).toBe(confirmed.status);
    expect([r.expected,r.matched,r.missing,r.perDate]).toEqual([confirmed.expected,confirmed.matched,confirmed.missing,confirmed.perDate]);
  });
  it("T56 R2 truly empty four special-teams tables retain the note and healthy coverage; core misses still warn",async()=>{
    const f=fixture();
    const days=Object.fromEntries(Array.from({length:15},(_,i)=>{
      const date=new Date(Date.UTC(2027,0,10-i)).toISOString().slice(0,10);
      return [date,f.rows.games.filter(g=>g.date===date).map(g=>g.id)];
    }));
    f.rows.cron_job_audit=[{job_name:"/api/v1/db/update-games",run_time:"2027-01-10T10:06:00Z",status:"success",
      calendar:{version:1,status:"complete",seasonId:20262027,observedAt:"2027-01-10T10:05:00Z",days}}];
    const before=await read(f.client);
    expect(before.status).toBe("healthy");
    for(const table of tables.slice(6)) f.rows[table]=f.rows[table].filter(x=>x.date_scraped!==dates[2]);
    const r=await read(f.client);
    for(const type of ["ppCounts","ppRates","pkCounts","pkRates"]) expect(r.warnings).toContain(`${dates[2]} ${type}: empty; can be correct.`);
    expect(r.status).toBe(before.status);
    expect([r.expected,r.matched,r.missing,r.perDate]).toEqual([before.expected,before.matched,before.missing,before.perDate]);
    f.rows[tables[0]]=f.rows[tables[0]].filter(x=>x.date_scraped!==dates[2]);
    const core=await read(f.client);
    expect(core.status).toBe("warning");
    expect(core.warnings).toContain(`${dates[2]} 5v5Counts: missing.`);
  });

  it("later-civil-day complete 32-club receipt with an explicit empty key positively clears the historical no-game day",async()=>{
    const f=fixture();f.rows.games=f.rows.games.filter(x=>x.date!==dates[0]);f.rows.wgo_goalie_stats=f.rows.wgo_goalie_stats.filter(x=>x.date!==dates[0]);
    const days=Object.fromEntries(Array.from({length:15},(_,i)=>{
      const date=new Date(Date.UTC(2027,0,10-i)).toISOString().slice(0,10);
      return [date,f.rows.games.filter(g=>g.date===date).map(g=>g.id)];
    }));
    f.rows.cron_job_audit=[{job_name:"/api/v1/db/update-games",run_time:"2027-01-10T10:06:00Z",status:"success",
      calendar:{version:1,status:"complete",seasonId:20262027,observedAt:"2027-01-10T10:05:00Z",days}}];
    const r=await read(f.client);
    expect(r.warnings.join("\n")).not.toContain(dates[0]+" goalie table coverage unknown");
  });

});
