// All game, goalie, provider and database responses invented. Actual route + audit wrapper.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://offline.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-service-role-key";
  return { db: {} as Record<string, any[]>, requests: [] as Array<{ date:string; table:string; plan:number }>,
    audits: [] as any[], inserts: [] as any[], poor: new Set<string>(), empty: new Set<string>(),
    race: new Set<string>(), writeUnknown: new Set<string>(), rateRefused: new Set<string>(), cells:new Map<string,string>(),
    badProofRead: new Map<string,{at:number;data:unknown}>(), proofReadCount:new Map<string,number>() };
});
const client = vi.hoisted(() => ({
  rpc: async () => ({data:null,error:{message:"offline"}}),
  from(t:string) {
    let data = m.db[t] ??= [], order = "", descending=false, limit=10000, lo=0, hi=10000, single=false, written: any[]|undefined;
    const predicates: Array<(r:any)=>boolean>=[];let dateFilter:string|undefined;
    const chain:any={
      select:()=>chain, eq:(c:string,v:any)=>{if(c==="date_scraped")dateFilter=v;predicates.push(r=>r[c]===v);return chain;},
      in:(c:string,v:any[])=>{predicates.push(r=>v.includes(r[c]));return chain;},
      gte:(c:string,v:any)=>{predicates.push(r=>r[c]>=v);return chain;},
      lte:(c:string,v:any)=>{predicates.push(r=>r[c]<=v);return chain;},
      order:(c:string,o:any={})=>{order=c;descending=o.ascending===false;return chain;},
      limit:(n:number)=>{limit=n;return chain;},range:(a:number,b:number)=>{lo=a;hi=b+1;return chain;},
      maybeSingle:()=>{single=true;return chain;}, abortSignal:()=>chain,
      upsert:(rows:any[],o:any)=>{const k=t+"/"+rows[0].date_scraped;
        m.inserts.push({table:t,rows:[...rows],options:o});
        if(m.writeUnknown.has(k)) return Promise.resolve({error:{message:"ambiguous write"}});
        if(m.race.has(k))data.push({...rows[0],toi:999});
        written=rows.filter(r=>!data.some(x=>x.date_scraped===r.date_scraped && x.player_id===r.player_id));
        if(!o?.ignoreDuplicates) for(const r of rows) {const at=data.findIndex(x=>x.date_scraped===r.date_scraped&&x.player_id===r.player_id);if(at>=0)data[at]=r;}
        data.push(...written); return chain;},
      then:(resolve:any,reject:any)=>{
        if(limit===1&&dateFilter){
          const key=t+"/"+dateFilter,count=(m.proofReadCount.get(key)??0)+1;m.proofReadCount.set(key,count);
          const bad=m.badProofRead.get(key);
          if(bad?.at===count)return Promise.resolve({data:bad.data,error:null}).then(resolve,reject);
        }
        let r=(written??data.filter(row=>predicates.every(fn=>fn(row)))).slice();
        if(order)r.sort((a,b)=>String(a[order]).localeCompare(String(b[order]))*(descending?-1:1));
        const count=r.length; r=r.slice(lo,hi).slice(0,limit);
        return Promise.resolve({data:single?r[0]??null:r,count,error:null}).then(resolve,reject);
      }
    };return chain;
  }
}));
vi.mock("lib/supabase/server",()=>({default:{from:()=>({insert:async(r:any)=>{m.audits.push(r);return {error:null};}})}}));
vi.mock("@supabase/supabase-js",()=>({createClient:()=>client}));
vi.mock("utils/fetchCurrentSeason",()=>({fetchCurrentSeason:async()=>({id:20262027,startDate:"2026-09-29",regularSeasonEndDate:"2027-04-15",endDate:"2027-06-15"})}));
vi.mock("utils/adminOnlyMiddleware",()=>({default:(h:any)=>h,invokedByCron:(h:string)=>h==="Bearer invented-cron-key"}));
vi.mock("lib/nst/jobLifecycle.server",async o=>({...(await o() as any),withNstJobLifecycle:(h:any)=>h}));
vi.mock("lib/nst/client",()=>({isNstAuthError:()=>false,isNstConfigError:()=>false,isNstRateLimitError:(e:any)=>e.message==="fixture rate refused",
  fetchNstTextByUrl:async(u:string,options:any)=>{
    const q=new URL(u).searchParams,date=q.get("fd")!,table="nst_gamelog_goalie_"+q.get("sit")+"_"+(q.get("rate")==="n"?"counts":"rates"),key=table+"/"+date;
    m.requests.push({date,table,plan:options.requestControl.plannedRequestCount});
    if(m.rateRefused.has(key))throw new Error("fixture rate refused");
    const header=q.get("rate")==="n"?["GP","TOI","Shots Against","Saves","Goals Against","xG Against","HD Shots Against","HD Saves"]:["GP","TOI","TOI/GP","Shots Against/60","Saves/60","GAA","xG Against/60","HD Shots Against/60","HD Saves/60"];
    const names=m.empty.has(key)?[]:m.poor.has(key)?["Invented Home"]:["Invented Home","Invented Road"];
    const rows=names.map(name=>"<tr><td>"+name+"</td><td>ZZZ</td>"+header.map((_,i)=>"<td>"+(i===1?(m.cells.get(key+"/"+name)??m.cells.get(key)??"1"):"1")+"</td>").join("")+"</tr>").join("");
    return {text:"<table><thead><tr>"+["Player","Team",...header].map(x=>"<th>"+x+"</th>").join("")+"</tr></thead><tbody>"+rows+"</tbody></table>"};
  }}));
vi.mock("dotenv",()=>({default:{config(){}}}));
import handler from "pages/api/v1/db/update-nst-goalies";
import { classifyStepResult } from "lib/routeRunner/core";
import { lateGoalieAuditWarnings } from "lib/nst/goalieLateCoverage.server";

const tables=["5v5","ev","all","pp","pk"].flatMap(s=>["counts","rates"].map(r=>"nst_gamelog_goalie_"+s+"_"+r));
const day=(age:number)=>new Date(Date.UTC(2027,0,10-age)).toISOString().slice(0,10);
const at="2027-01-10T08:30:00Z";
const row=(age:number,player_id:number)=>({player_id,date_scraped:day(age),season:20262027,toi:77});
function fill(age:number){for(const t of tables)m.db[t].push(row(age,1),row(age,2));}
function calendar(){
  const days=Object.fromEntries(Array.from({length:15},(_,i)=>[day(i+1),m.db.games.filter(g=>g.date===day(i+1)).map(g=>g.id)]));
  m.db.cron_job_audit=[{job_name:"/api/v1/db/update-games",run_time:"2027-01-10T03:01:00Z",status:"success",
    calendar:{version:1,status:"complete",seasonId:20262027,observedAt:"2027-01-10T03:00:00Z",days}}];
}
function twoLateGames(){
  const g=m.db.games.find(x=>x.date===day(1));
  Object.assign(g,{game_state:"LIVE",startTime:"2027-01-10T00:00:00Z"});
  m.db.games.push({...g,id:2026020099,game_state:"FUT",startTime:"2027-01-10T03:00:00Z"});
  m.db.wgo_goalie_stats=m.db.wgo_goalie_stats.filter(x=>x.date!==day(1));
  for(const t of tables)m.db[t].push(...[1,2,3,4].map(id=>row(1,id)));
  calendar();
}
async function go(query:Record<string,unknown>={},time=at,auth="Bearer invented-cron-key") {
  vi.setSystemTime(new Date(time));m.requests.length=0;m.inserts.length=0;m.audits.length=0;
  const r:any={statusCode:200,headersSent:false,status(c:number){r.statusCode=c;return r;},json(b:any){r.body=b;return r;}};
  let done=false;const pending=Promise.resolve(handler({method:"GET",headers:{authorization:auth},query,url:"/api/v1/db/update-nst-goalies"} as any,r)).then(()=>{done=true;});
  // Strict pacing may need 6×21 seconds; the real handler cap is 220 seconds.
  for(let i=0;!done&&i<2500;i++)await vi.advanceTimersByTimeAsync(100);
  if(!done)throw Error("invented route did not finish"); await pending;return r;
}
beforeEach(()=>{
  vi.useFakeTimers();vi.spyOn(console,"log").mockImplementation(()=>{});vi.spyOn(console,"warn").mockImplementation(()=>{});vi.spyOn(console,"error").mockImplementation(()=>{});
  m.db={games:[],wgo_goalie_stats:[],players:[{id:1,team_id:1,position:"G",fullName:"Invented Home"},{id:2,team_id:2,position:"G",fullName:"Invented Road"}],cron_job_audit:[]};
  for(const t of tables)m.db[t]=[];
  for(let age=1;age<=14;age++) {
    const id=2026020000+age;
    m.db.games.push({id,date:day(age),seasonId:20262027,type:2,homeTeamId:1,awayTeamId:2,home:{abbreviation:"AAA"},away:{abbreviation:"BBB"},game_state:"OFF",game_schedule_state:"OK",
      startTime:day(age)+"T23:00:00Z",game_state_observed_at:day(age-1)+"T03:00:00Z"});
    m.db.wgo_goalie_stats.push(...["H","R"].map((home_road,i)=>({goalie_id:i+1,game_id:id,date:day(age),season_id:20262027,games_played:1,home_road,team_abbreviation:home_road==="H"?"AAA":"BBB"})));
    if(age!==1&&age!==8&&age!==5)fill(age);
  }
  calendar();
  m.poor.clear();m.empty.clear();m.race.clear();m.writeUnknown.clear();m.rateRefused.clear();m.cells.clear();m.badProofRead.clear();m.proofReadCount.clear();
});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});
describe("T48 old missing pairs",()=>{
  it("normal10 first, oldest missing10 second, whole plan20, no overwriting and compact first audit field",async()=>{
    const r=await go();
    expect(r.statusCode).toBe(200);
    expect(m.requests.map(x=>x.date)).toEqual([...Array(10).fill(day(1)),...Array(10).fill(day(8))]);
    expect(m.requests.every(x=>x.plan===20)).toBe(true);
    expect(r.body).toMatchObject({plannedUrls:10,totalQueuedUrls:20,complete:true});
    expect(Object.keys(r.body)[0]).toBe("lateGoaliePairs");
    expect(r.body.lateGoaliePairs).toHaveLength(10);
    const preview=m.audits.at(-1).details.response;
    expect(preview.startsWith('{"lateGoaliePairs":'+JSON.stringify(r.body.lateGoaliePairs))).toBe(true);
    expect(m.inserts.filter(x=>x.rows[0].date_scraped===day(8)).every(x=>x.options.ignoreDuplicates===true)).toBe(true);
  });
  it("never fills a present but partial core pair; no foreign subset and no partial core write",async()=>{
    m.db[tables[0]].push(row(8,1));m.poor.add(tables[1]+"/"+day(8));m.poor.add(tables[6]+"/"+day(8));
    await go();
    expect(m.requests.some(x=>x.date===day(8)&&x.table===tables[0])).toBe(false);
    expect(m.inserts.some(x=>x.rows[0].date_scraped===day(8)&&x.table===tables[1])).toBe(false);
    expect(m.inserts.some(x=>x.rows[0].date_scraped===day(8)&&x.table===tables[6])).toBe(true);
  });
  it("played night empty blocks all old requests",async()=>{
    m.empty.add(tables[0]+"/"+day(1));await go();expect(m.requests.every(x=>x.date===day(1))).toBe(true);
  });
  it("no params alone not enough; explicit manual and continuation unchanged",async()=>{
    const r=await go({startDate:day(1),maxDays:"1",maxUrls:"1"});
    expect(m.requests).toHaveLength(1);
    expect(classifyStepResult("goalie_url_cursor",{statusCode:r.statusCode,body:r.body},{startDate:day(1),maxDays:"1",maxUrls:"1"})).toMatchObject({kind:"continue"});
    expect(r.body.lateGoaliePairs).toBeUndefined();
  });
  it("unknown final/WGO day excluded, age5 instead",async()=>{
    m.db.games.find(x=>x.date===day(8)).game_state="LIVE";await go();
    expect(m.requests.some(x=>x.date===day(8))).toBe(false);expect(m.requests.some(x=>x.date===day(5))).toBe(true);
  });
  it("conflict insert preserves concurrent row, reports inserted count",async()=>{
    m.race.add(tables[0]+"/"+day(8));const r=await go();
    expect(m.db[tables[0]].find(x=>x.date_scraped===day(8)&&x.player_id===1).toi).toBe(999);
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({date:day(8),table:tables[0],rows:1,result:"race"}));
  });
  it("free last night allows oldest, but no old call outside UTC aperture or without exact cron auth",async()=>{
    m.db.games=m.db.games.filter(x=>x.date!==day(1));m.db.wgo_goalie_stats=m.db.wgo_goalie_stats.filter(x=>x.date!==day(1));
    const days=Object.fromEntries(Array.from({length:15},(_,i)=>[day(i+1),m.db.games.filter(g=>g.date===day(i+1)).map(g=>g.id)]));
    m.db.cron_job_audit=[{job_name:"/api/v1/db/update-games",run_time:"2027-01-10T03:01:00Z",status:"success",calendar:{version:1,status:"complete",seasonId:20262027,observedAt:"2027-01-10T03:00:00Z",days}}];
    for(const t of tables)m.empty.add(t+"/"+day(1));
    const first=await go();expect(first.body.noRegularSeasonGameDates).not.toContain(day(1));
    expect(m.requests.filter(x=>x.date===day(1))).toHaveLength(10);expect(m.requests.some(x=>x.date===day(8))).toBe(true);
    await go({},"2027-01-10T08:45:00Z");expect(m.requests.every(x=>x.date===day(1))).toBe(true);
    await go({},at,"Bearer invented-user");expect(m.requests.every(x=>x.date===day(1))).toBe(true);
  });
  it("old write unknown stops the late phase only, leaves ordinary success and a durable reason",async()=>{
    m.writeUnknown.add(tables[0]+"/"+day(8));
    const r=await go();expect(r.body.requiresReview).toBe(false);expect(r.body.complete).toBe(true);expect(r.statusCode).toBe(200);expect(r.body.lateGoalieStatus).toBe("write_unknown");
    expect(m.requests.filter(x=>x.date===day(8))).toHaveLength(1);
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({date:day(8),result:"write_unknown",rows:null}));
    expect(lateGoalieAuditWarnings(m.audits.at(-1).details.response).join("\n")).toContain("write outcome unknown");
    expect(lateGoalieAuditWarnings(JSON.stringify(r.body).slice(0,JSON.stringify(r.body).indexOf(',"lateGoaliePlannedUrls"'))).join("\n")).toContain("write outcome unknown");
  });
  it("old refusal records rate limit and stops without extending the ordinary cursor",async()=>{
    m.rateRefused.add(tables[0]+"/"+day(8));const r=await go();
    expect(r.body).toMatchObject({complete:true,requiresReview:false,plannedUrls:10});
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({result:"rate_limited"}));
    expect(m.requests.filter(x=>x.date===day(8))).toHaveLength(1);
  });
  it("same-night repeat never requests filled pairs, valid empty PP can repeat until age expires",async()=>{
    m.empty.add(tables[6]+"/"+day(8));await go();const repeat=await go();
    expect(m.requests.some(x=>x.date===day(8)&&x.table!==tables[6])).toBe(false);
    expect(repeat.body.lateGoaliePairs).toContainEqual(expect.objectContaining({date:day(8),result:"empty_valid",rows:0}));
    await go({},"2027-01-11T08:30:00Z");expect(m.requests.some(x=>x.date===day(8))).toBe(false);
  });
  it("incomplete WGO team coverage makes old day unknown",async()=>{
    m.db.wgo_goalie_stats=m.db.wgo_goalie_stats.filter(x=>!(x.date===day(8)&&x.home_road==="R"));await go();
    expect(m.requests.some(x=>x.date===day(8))).toBe(false);expect(m.requests.some(x=>x.date===day(5))).toBe(true);
  });

  it("normal queue above burst threshold retains strict six and never reserves old work",async()=>{
    for(const t of tables)m.db[t]=m.db[t].filter(x=>x.date_scraped===day(14));
    const r=await go();expect(r.statusCode).toBe(207);expect(m.requests).toHaveLength(6);
    expect(r.body.lateGoaliePlannedUrls).toBe(0);expect(r.body.maxPendingUrls).toBe(6);
  });
  it("wrong team abbreviation despite H/R leaves old day unknown",async()=>{
    m.db.wgo_goalie_stats.find(x=>x.date===day(8)&&x.home_road==="R").team_abbreviation="AAA";await go();
    expect(m.requests.some(x=>x.date===day(8))).toBe(false);expect(m.requests.some(x=>x.date===day(5))).toBe(true);
  });

  it("ordinary newly fetched core 1/2 still writes/returns ordinary success, but cannot admit old pairs",async()=>{
    m.poor.add(tables[0]+"/"+day(1));const r=await go();
    expect(r.body).toMatchObject({complete:true,success:true,plannedUrls:10,requiresReview:false});
    expect(m.db[tables[0]].filter(x=>x.date_scraped===day(1)).map(x=>x.player_id)).toEqual([1]);
    expect(m.requests).toHaveLength(10);expect(m.requests.every(x=>x.date===day(1))).toBe(true);
  });
  it.each([null,{},[{player_id:null}]])("unacknowledged late prefetch read %j cannot dispatch or write",async(data)=>{
    m.badProofRead.set(tables[0]+"/"+day(8),{at:1,data});
    const r=await go();
    expect(m.requests.some(x=>x.date===day(8)&&x.table===tables[0])).toBe(false);
    expect(m.inserts.some(x=>x.rows[0].date_scraped===day(8)&&x.table===tables[0])).toBe(false);
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({date:day(8),table:tables[0],result:"coverage_unknown"}));
  });
  it.each([null,{},[{player_id:null}]])("unacknowledged late pre-insert read %j allows prior fetch but cannot insert",async(data)=>{
    m.badProofRead.set(tables[0]+"/"+day(8),{at:2,data});const r=await go();
    expect(m.requests.some(x=>x.date===day(8)&&x.table===tables[0])).toBe(true);
    expect(m.inserts.some(x=>x.rows[0].date_scraped===day(8)&&x.table===tables[0])).toBe(false);
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({date:day(8),table:tables[0],result:"coverage_unknown"}));
  });
  it("dual absent previous-day games and WGO without a positive receipt does not qualify old work",async()=>{
    m.db.games=m.db.games.filter(x=>x.date!==day(1));m.db.wgo_goalie_stats=m.db.wgo_goalie_stats.filter(x=>x.date!==day(1));
    m.db.cron_job_audit=[];
    for(const t of tables)m.empty.add(t+"/"+day(1));
    const r=await go();expect(r.body.complete).toBe(true);expect(r.body.lateGoalieStatus).toBe("last_night_coverage_unknown");
    expect(m.requests.every(x=>x.date===day(1))).toBe(true);
  });

  it.each(["WGO contradicts","games contradict","entry previous civil day","entry malformed"])("first-night free claim fails closed if %s",async(kind)=>{
    const yesterday=day(1);
    if(kind!=="games contradict")m.db.games=m.db.games.filter(x=>x.date!==yesterday);
    if(kind!=="WGO contradicts")m.db.wgo_goalie_stats=m.db.wgo_goalie_stats.filter(x=>x.date!==yesterday);
    const age=kind==="entry previous civil day"?2:1;
    const days=Object.fromEntries(Array.from({length:15},(_,i)=>[day(i+age),m.db.games.filter(g=>g.date===day(i+age)).map(g=>g.id)]));
    if(age===1)days[yesterday]=[];
    if(kind==="entry malformed")delete days[day(4)];
    const datePart=age===1?"2027-01-10":"2027-01-09";
    m.db.cron_job_audit=[{job_name:"/api/v1/db/update-games",run_time:datePart+"T03:01:00Z",status:"success",
      calendar:{version:1,status:"complete",seasonId:20262027,observedAt:datePart+"T03:00:00Z",days}}];
    for(const t of tables)m.empty.add(t+"/"+yesterday);
    const r=await go();expect(r.body.lateGoalieStatus).toBe("last_night_coverage_unknown");
    expect(m.requests.every(x=>x.date===yesterday)).toBe(true);
  });
  it("ordinary older empty result does not block an exactly complete last night",async()=>{
    m.db[tables[6]]=m.db[tables[6]].filter(x=>x.date_scraped!==day(2));
    m.empty.add(tables[6]+"/"+day(2));const r=await go();
    expect(r.body).toMatchObject({complete:true,plannedUrls:11,lateGoaliePlannedUrls:9});
    expect(m.requests.filter(x=>x.date===day(2))).toHaveLength(1);
    expect(m.requests.filter(x=>x.date===day(1))).toHaveLength(10);
    expect(m.requests.filter(x=>x.date===day(8))).toHaveLength(9);
  });

  it("known empty PP subset is compatible with positive schedule; foreign PP is not",async()=>{
    m.empty.add(tables[6]+"/"+day(1));let r=await go();expect(r.body.lateGoalieStatus).toBe("finished");
    m.db[tables[6]].push(row(1,99));r=await go();expect(r.body.lateGoalieReason).toBe("special_teams_subset_incomplete");
    expect(m.requests.every(x=>x.date!==day(5))).toBe(true);
  });
  it("real clock 08:30: 19:00 ET LIVE and 22:00 ET FUT at the 03:00 UTC calendar, both core-covered without WGO, admits old work",async()=>{
    twoLateGames();const r=await go();
    expect(r.body.lateGoalieStatus).toBe("finished");
    expect(m.requests.filter(x=>x.date===day(8))).toHaveLength(6); // existing strict zero-ordinary capacity
    expect(m.requests.every(x=>x.date!==day(1))).toBe(true);
  });
  it("same real clock, one core table short one ID, blocks old work and reports the reason",async()=>{
    twoLateGames();m.db[tables[1]]=m.db[tables[1]].filter(x=>!(x.date_scraped===day(1)&&x.player_id===4));
    const r=await go();expect(r.body.lateGoalieStatus).toBe("last_night_incomplete");
    expect(r.body.lateGoalieReason).toBe("core_goalie_sets_incomplete");
    expect(m.requests.filter(x=>x.date===day(8))).toHaveLength(0);
  });
  it("equal six core sets short of 2N cannot admit old work (including counted postponed game)",async()=>{
    twoLateGames();m.db.games.find(x=>x.id===2026020099).game_schedule_state="PPD";
    for(const t of tables)m.db[t]=m.db[t].filter(x=>x.date_scraped!==day(1)||x.player_id<=2);
    const r=await go();expect(r.body.lateGoalieReason).toBe("core_goalie_count_below_schedule");
    expect(m.requests.filter(x=>x.date===day(8))).toHaveLength(0);
  });
  it("missing calendar, even with ordinary coverage and final WGO proof, reports missing schedule and blocks",async()=>{
    m.db.cron_job_audit=[];const r=await go();
    expect(r.body.lateGoalieStatus).toBe("last_night_coverage_unknown");
    expect(r.body.lateGoalieReason).toBe("schedule_count_unknown");
    expect(m.requests.filter(x=>x.date===day(8))).toHaveLength(0);
  });
  it("empty old core is separately recorded; valid empty PP continues",async()=>{
    m.empty.add(tables[0]+"/"+day(8));m.empty.add(tables[6]+"/"+day(8));
    const r=await go();
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({table:tables[0],date:day(8),result:"empty_core",rows:0}));
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({table:tables[6],date:day(8),result:"empty_valid",rows:0}));
  });
  it.each(["PPD","SUSP","CNCL"])("old %s game without any WGO does not block a different fully played game",async(state)=>{
    const g=m.db.games.find(x=>x.date===day(8));
    m.db.games.push({...g,id:2026020099,game_schedule_state:state});
    await go();expect(m.requests.filter(x=>x.date===day(8))).toHaveLength(10);
  });
  it.each(["PPD","SUSP","CNCL"])("old %s game with even a zero-appearance WGO row remains unknown",async(state)=>{
    const g=m.db.games.find(x=>x.date===day(8));
    m.db.games.push({...g,id:2026020099,game_schedule_state:state});
    m.db.wgo_goalie_stats.push({...m.db.wgo_goalie_stats.find(x=>x.date===day(8)),game_id:2026020099,games_played:0});
    await go();expect(m.requests.filter(x=>x.date===day(8))).toHaveLength(0);
    expect(m.requests.filter(x=>x.date===day(5))).toHaveLength(10);
  });

  it("quiet normal night with no old missing pair",async()=>{
    fill(8);fill(5);const r=await go();
    expect(r.body.lateGoalieReason).toBe("nothing_to_repair");
    expect(lateGoalieAuditWarnings(m.audits.at(-1).details.response)).toEqual([]);
    expect(m.requests.every(x=>x.date===day(1))).toBe(true);
  });
  it("missing older pairs with exhausted ordinary capacity are an explicit wait",async()=>{
    for(const t of tables)m.db[t]=m.db[t].filter(x=>x.date_scraped!==day(2));
    const r=await go();expect(r.body.plannedUrls).toBe(20);
    expect(r.body.lateGoalieReason).toBe("no_capacity");
    expect(lateGoalieAuditWarnings(m.audits.at(-1).details.response).join(" ")).toContain("no_capacity");
    expect(m.requests.every(x=>x.date===day(1)||x.date===day(2))).toBe(true);
  });
  it("no regular-season dates report quietly but real proof waits remain visible",()=>{
    const receipt={lateGoaliePairs:[],lateGoalieStatus:"no_eligible_capacity",lateGoalieReason:"no_regular_season_dates"};
    expect(lateGoalieAuditWarnings(receipt)).toEqual([]);
    expect(lateGoalieAuditWarnings({...receipt,lateGoalieStatus:"last_night_coverage_unknown",lateGoalieReason:"schedule_count_unknown"})).toEqual(["Late goalie repair last_night_coverage_unknown: schedule_count_unknown."]);
  });
  it("one empty required cell stores null, with another goalie proving the column",async()=>{
    m.cells.set(tables[0]+"/"+day(8)+"/Invented Home","");
    const r=await go();
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({table:tables[0],date:day(8),result:"inserted",rows:2}));
    const rows=m.inserts.find(x=>x.table===tables[0]&&x.rows[0].date_scraped===day(8)).rows;
    expect(rows.find((x:any)=>x.player_id===1).toi).toBeNull();
    expect(rows.find((x:any)=>x.player_id===2).toi).toBe(1);
  });
  it.each([[".923",.923],["-.52",-.52],["0.923",.923],["1,234.5",1234.5],["12%",12]])("strict late page number %s accepted",async(raw,wanted)=>{
    m.cells.set(tables[0]+"/"+day(8),raw);
    const r=await go();
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({table:tables[0],date:day(8),result:"inserted",rows:2}));
    expect(m.inserts.find(x=>x.table===tables[0]&&x.rows[0].date_scraped===day(8)).rows[0].toi).toBe(wanted);
  });
  it.each(["60:00","abc",".",""])("strict late page refuses %j as page_format (every TOI cell empty when blank)",async(raw)=>{
    m.cells.set(tables[0]+"/"+day(8),raw);
    const r=await go();
    expect(r.body.lateGoaliePairs).toContainEqual(expect.objectContaining({table:tables[0],date:day(8),result:"page_format"}));
    expect(m.inserts.some(x=>x.table===tables[0]&&x.rows[0].date_scraped===day(8))).toBe(false);
  });

});
