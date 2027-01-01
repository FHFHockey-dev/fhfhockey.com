// Every game, team-stat number, date, DB and provider reply below is synthetic.
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { teamsInfo } from "lib/teamsInfo";
const m=vi.hoisted(()=>({getSeason:vi.fn(),fetch:vi.fn()}));
vi.mock("utils/adminOnlyMiddleware",()=>({default:(h:any)=>h}));
vi.mock("lib/cron/nhlOffSeason",()=>({withNhlOffSeasonSkip:(h:any)=>h}));
vi.mock("lib/cron/withCronJobAudit",()=>({withCronJobAudit:(h:any)=>h}));
vi.mock("lib/NHL/server",()=>({getCurrentSeason:m.getSeason}));
import handler from "pages/api/Teams/nst-team-stats";
const NOW=Date.parse("2027-01-10T09:15:00Z"),seasonId=20262027;
const season={seasonId,lastSeasonId:20252026,regularSeasonStartDate:"2026-09-29",regularSeasonEndDate:"2027-04-15",seasonEndDate:"2027-06-10"};
const tables=["nst_team_all","nst_team_5v5","nst_team_pp","nst_team_pk"];
const date=(age:number)=>new Date(Date.UTC(2027,0,10-age)).toISOString().slice(0,10);
const teams=Object.entries(teamsInfo).filter(([abbr,t])=>abbr===t.abbrev&&Number.isSafeInteger(t.id)).map(([abbr,t])=>({abbr,id:t.id,name:t.name}));
const A=teams.find(t=>t.abbr==="NJD")!,B=teams.find(t=>t.abbr==="BUF")!;
type Row=Record<string,any>;
type State={rows:Record<string,Row[]>;readError:Set<string>;truncated:Set<string>;source:Map<string,string[]>;writes:{table:string;rows:Row[];options:Row}[];pages:{table:string;offset:number}[];unknownWrite:Set<string>;race:Set<string>};
let state:State;
const row=(day:string,team:string,gp=1)=>({date:day,team_abbreviation:team,gp,marker:"old"});
function game(age:number,h=A,r=B,schedule="OK"){
  return {id:2026020001+state.rows.games.length,date:date(age),seasonId,type:2,homeTeamId:h.id,awayTeamId:r.id,home:{abbreviation:h.abbr},away:{abbreviation:r.abbr},game_schedule_state:schedule,game_state:"LIVE"};
}
function addGame(age:number,h=A,r=B,schedule="OK"){state.rows.games.push(game(age,h,r,schedule))}
function fill(age:number,table:string,ids=[A.abbr,B.abbr]){state.rows[table].push(...ids.map(t=>row(date(age),t)))}
function fixture(ages=[1,3]){
  for(const age of ages){addGame(age);for(const table of tables)fill(age,table);}
}
function miss(table:string,age:number,team?:string){state.rows[table]=state.rows[table].filter(r=>r.date!==date(age)||team!==undefined&&r.team_abbreviation!==team)}
const key=(sit:string,d:string)=>sit+"/"+d;
function db(){
  return {from(table:string){
    const filters:Array<(r:Row)=>boolean>=[],orders:Array<{key:string;ascending:boolean}>=[];let lo=0,hi=1000,limit=1000,single=false,written:Row[]|undefined,error:Row|null=null;
    const chain:any={select:()=>chain,eq:(k:string,v:unknown)=>{filters.push(x=>x[k]===v);return chain;},gte:(k:string,v:unknown)=>{filters.push(x=>x[k]>=v!);return chain;},lte:(k:string,v:unknown)=>{filters.push(x=>x[k]<=v!);return chain;},in:(k:string,values:unknown[])=>{filters.push(x=>values.includes(x[k]));return chain;},not:()=>chain,
      order:(k:string,o:Row={})=>{orders.push({key:k,ascending:o.ascending!==false});return chain;},limit:(n:number)=>{limit=n;return chain;},range:(a:number,b:number)=>{lo=a;hi=b+1;return chain;},abortSignal:()=>chain,maybeSingle:()=>{single=true;return chain;},
      upsert:(rows:Row[],options:Row)=>{
        state.writes.push({table,rows:rows.map(r=>({...r})),options:{...options}});
        const existing=state.rows[table]??=[];written=[];
        for(const r of rows){
          const match=(x:Row)=>x.team_abbreviation===r.team_abbreviation&&(r.date?x.date===r.date:x.season===r.season);
          if(r.date&&state.race.has(table+"/"+r.date)&&!existing.some(match)){existing.push({...r,marker:"racing_old"});state.race.delete(table+"/"+r.date);}
          const i=existing.findIndex(match);
          if(i<0){existing.push({...r});written.push(r);}
          else if(!options.ignoreDuplicates){existing[i]={...r};written.push(r);}
        }
        if(rows[0]?.date&&state.unknownWrite.has(table+"/"+rows[0].date))error={message:"unknown acknowledgement"};
        return chain;
      },
      then:(resolve:any,reject:any)=>{
        state.pages.push({table,offset:lo});
        let rows=(written??(state.rows[table]??[]).filter(r=>filters.every(fn=>fn(r)))).slice();
        if(table==="seasons")rows=[{id:seasonId,startDate:season.regularSeasonStartDate,endDate:season.seasonEndDate}];
        for(const order of [...orders].reverse())rows.sort((a,b)=>String(a[order.key]).localeCompare(String(b[order.key]))*(order.ascending?1:-1));
        const count=rows.length;
        if(state.truncated.has(table)&&lo>0)rows=[];
        else rows=rows.slice(lo,hi).slice(0,limit);
        return Promise.resolve({data:state.readError.has(table)||error?null:single?rows[0]??null:rows,count,error:error??(state.readError.has(table)?{message:"unreadable"}:null)}).then(resolve,reject);
      }};
    return chain;
  }};
}
function start(query:Record<string,string|undefined>={},method="GET"){
  const res:any={statusCode:200,headersSent:false,body:null,status(c:number){res.statusCode=c;return res;},json(b:unknown){res.body=b;res.headersSent=true;return res;}};
  return {res,pending:handler({method,query,supabase:db()} as any,res)};
}
async function run(query:Record<string,string|undefined>={}){const s=start(query,Object.hasOwn(query,"tables")||Object.hasOwn(query,"from")||Object.hasOwn(query,"to")?"POST":"GET");await vi.runAllTimersAsync();await s.pending;return s.res;}
const daily=()=>m.fetch.mock.calls.map(([url])=>new URL(url)).filter(u=>u.searchParams.has("fd"));
const requested=(sit:string)=>daily().filter(u=>u.searchParams.get("sit")===sit).map(u=>u.searchParams.get("fd"));
const manual=(table:string,from=date(3),to=date(1))=>({tables:table,from,to});
const sourceRow=(name:string,gp=1)=>({Team:name,GP:String(gp),TOI:"60:00",W:"1",L:"0",OTL:"0",Points:"2",CF:"80",CA:"70",FF:"60",FA:"50",SF:"40",SA:"38",GF:"4",GA:"3",xGF:"5.5",xGA:"4.2",SCF:"20",SCA:"18",HDCF:"10",HDCA:"9",HDSF:"8",HDSA:"7",HDGF:"2",HDGA:"1",CFPct:null,FFPct:null,SFPct:null,GFPct:null,xGFPct:null,SCFPct:null,HDCFPct:null,HDSFPct:null,HDGFPct:null,SHPct:null,SVPct:null,PDO:"100"});
beforeEach(()=>{
  vi.clearAllMocks();vi.useFakeTimers();vi.setSystemTime(NOW);vi.stubEnv("NST_TEAM_TABLE_SECRET","synthetic-secret");vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED","false");vi.stubGlobal("fetch",m.fetch);vi.spyOn(console,"log").mockImplementation(()=>{});vi.spyOn(console,"error").mockImplementation(()=>{});
  state={rows:{games:[],...Object.fromEntries(tables.map(t=>[t,[]]))},readError:new Set(),truncated:new Set(),source:new Map(),writes:[],pages:[],unknownWrite:new Set(),race:new Set()};
  m.getSeason.mockResolvedValue(season);
  m.fetch.mockImplementation(async(raw:string)=>{
    const q=new URL(raw).searchParams,d=q.get("fd"),sit=q.get("sit")!;
    const names=d?state.source.get(key(sit,d))??state.rows.games.filter(g=>g.date===d&&!["PPD","SUSP","CNCL"].includes(g.game_schedule_state)).flatMap(g=>[g.home.abbreviation,g.away.abbreviation]).map(abbr=>teams.find(t=>t.abbr===abbr)!.name):[A.name];
    return {ok:true,status:200,text:async()=>JSON.stringify({data:names.map(name=>({...sourceRow(name,d?1:2),date:d??"",situation:sit}))})};
  });
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks();});
describe("T55 missing played team/date repair",()=>{
  it("free date in the middle never queues and newest first even when incomplete game state is LIVE",async()=>{
    fixture();miss(tables[1],1);miss(tables[1],3);
    await run();expect(requested("5v5")).toEqual([date(1),date(3)]);
    expect(daily()).toHaveLength(2);
  });
  it("pages beyond 1000 and refuses a truncated exact-count game/table read",async()=>{
    for(let age=1;age<=70;age++){
      for(let i=0;i+1<32&&i+1<teams.length;i+=2)addGame(age,teams[i],teams[i+1]);
      for(const t of tables)fill(age,t,teams.slice(0,32).map(x=>x.abbr));
    }
    expect(state.rows[tables[1]].length).toBeGreaterThan(1000);
    miss(tables[1],45,teams[0].abbr);
    await run(manual(tables[1],date(70)));expect(requested("5v5")).toEqual([date(45)]);expect(state.pages.some(p=>p.table===tables[1]&&p.offset>=1000)).toBe(true);
    state.truncated.add(tables[1]);m.fetch.mockClear();const r=await run(manual(tables[1],date(70)));expect(r.body.success).toBe(false);expect(m.fetch).not.toHaveBeenCalled();
    state.truncated.clear();state.truncated.add("games");const g=await run(manual(tables[1],date(70)));expect(g.body.success).toBe(false);expect(m.fetch).not.toHaveBeenCalled();
  });
  it("partial day requests only missing pair and inserts only absent team, retains old row",async()=>{
    fixture();miss(tables[1],1,B.abbr);await run();
    expect(requested("5v5")).toEqual([date(1)]);expect(daily()).toHaveLength(1);
    const write=state.writes.find(w=>w.table===tables[1])!;
    expect(write.options).toMatchObject({onConflict:"team_abbreviation,date",ignoreDuplicates:true});
    expect(write.rows.map(r=>r.team_abbreviation)).toEqual([B.abbr]);
    expect(state.rows[tables[1]].find(r=>r.date===date(1)&&r.team_abbreviation===A.abbr)?.marker).toBe("old");
  });
  it.each(["PPD","SUSP","CNCL"])("omits %s game even beside one played game; no final-state requirement",async(status)=>{
    fixture([1]);const C=teams.find(t=>t.abbr!==A.abbr&&t.abbr!==B.abbr)!,E=teams.find(t=>![A.abbr,B.abbr,C.abbr].includes(t.abbr))!;
    addGame(1,C,E,status);addGame(2,C,E,status);miss(tables[2],1);await run();
    expect(requested("pp")).toEqual([date(1)]);expect(daily()).toHaveLength(1);
  });
  it("newest empty and partial remain reported; older missing pair fills in same run",async()=>{
    fixture([1,2,3]);for(const age of [1,2,3])miss(tables[1],age);
    state.source.set(key("5v5",date(1)),[]);state.source.set(key("5v5",date(2)),[A.name]);
    const r=await run();expect(requested("5v5")).toEqual([date(1),date(2),date(3)]);
    expect(state.rows[tables[1]].filter(x=>x.date===date(1))).toHaveLength(0);
    expect(state.rows[tables[1]].filter(x=>x.date===date(2))).toHaveLength(1);
    expect(state.rows[tables[1]].filter(x=>x.date===date(3))).toHaveLength(2);
    expect(r.body.complete).toBe(false);expect(r.body.remainingDates).toEqual(expect.arrayContaining([date(1),date(2)]));
    expect(r.body.processedDates).not.toContain(date(1));expect(r.body.processedDates).not.toContain(date(2));
  });
  it("two runs racing a date cannot overwrite an existing row; repeat asks only what is missing",async()=>{
    fixture();miss(tables[1],1);state.race.add(tables[1]+"/"+date(1));
    const a=start(manual(tables[1]),"POST"),b=start(manual(tables[1]),"POST");await vi.runAllTimersAsync();await Promise.all([a.pending,b.pending]);
    expect(state.rows[tables[1]].filter(x=>x.date===date(1))).toHaveLength(2);
    expect(state.rows[tables[1]].some(x=>x.date===date(1)&&x.marker==="racing_old")).toBe(true);
    expect(state.writes.filter(w=>w.table===tables[1]).every(w=>w.options.ignoreDuplicates===true)).toBe(true);
    m.fetch.mockClear();await run(manual(tables[1]));expect(daily()).toHaveLength(0);
  });
  it.each([10,11,5])("ALL nightly freeze threshold missing played days %i",async(n)=>{
    fixture(Array.from({length:n+1},(_,i)=>i+1));for(let age=1;age<=n;age++)miss(tables[0],age);miss(tables[1],1);
    const r=await run();expect(requested("5v5")).toContain(date(1));
    if(n>10){expect(requested("all")).toEqual([]);expect(JSON.stringify(r.body)).toContain("frozen");expect(JSON.stringify(r.body)).toContain(date(n+1));}
    else expect(requested("all")[0]).toBe(date(1));
    expect(daily().length).toBeLessThanOrEqual(8);
  });
  it("age14 nightly included; age15 only manual; persistent short PP does not block ten older gaps",async()=>{
    fixture([1,2,3,4,5,6,7,8,9,10,11,14,15]);for(const age of [1,2,3,4,5,6,7,8,9,10,11,14,15])miss(tables[2],age);
    state.source.set(key("pp",date(1)),[A.name]);
    const r=await run();expect(r.statusCode).toBe(200);expect(r.body.complete).toBe(false);expect(requested("pp")[0]).toBe(date(1));expect(requested("pp")).toContain(date(2));expect(requested("pp")).not.toContain(date(15));expect(daily().length).toBeLessThanOrEqual(8);
    m.fetch.mockClear();await run(manual(tables[2],date(14),date(14)));expect(requested("pp")).toEqual([date(14)]);
    m.fetch.mockClear();await run(manual(tables[2],date(15),date(15)));expect(requested("pp")).toEqual([date(15)]);
  });
  it("old permanent ALL holes outside 30 days do not freeze a recent missing day",async()=>{
    fixture([1,...Array.from({length:11},(_,i)=>31+i)]);for(const age of [1,...Array.from({length:11},(_,i)=>31+i)])miss(tables[0],age);
    const r=await run();expect(requested("all")).toEqual([date(1)]);expect(r.body.teamAllFreeze).toBeNull();
  });
  it("accepts provider team alias via canonical abbreviation",async()=>{
    const uta=teams.find(t=>t.abbr==="UTA")!;addGame(1,uta,A);for(const t of tables)fill(1,t,[uta.abbr,A.abbr]);
    miss(tables[1],1);state.source.set(key("5v5",date(1)),["Utah Utah HC",A.name]);
    await run(manual(tables[1],date(1),date(1)));expect(state.rows[tables[1]].filter(r=>r.date===date(1)).map(r=>r.team_abbreviation).sort()).toEqual([uta.abbr,A.abbr].sort());
  });
  it("legacy ranges/single date fail explicitly; date=all obeys freeze",async()=>{
    fixture(Array.from({length:12},(_,i)=>i+1));for(let age=1;age<=11;age++)miss(tables[0],age);
    for(const q of [{startDate:date(1)},{startDate:date(3),endDate:date(1)},{date:date(1)}]){
      const r=await run(q);expect(r.statusCode).toBe(400);expect(r.body.message).toContain("tables");
    }expect(m.fetch).not.toHaveBeenCalled();await run({date:"all"});expect(requested("all")).toEqual([]);
  });
  it("manual POST cannot overlap nightly when exclusive lifecycle is enabled",async()=>{
    fixture();miss(tables[1],1);vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED","true");vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","https://offline.invalid");vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY","synthetic");
    const provider=m.fetch.getMockImplementation()!;let active:string|null=null;const events:string[]=[];
    m.fetch.mockImplementation(async(u:any,opts:any)=>{
      const url=new URL(String(u));if(url.hostname==="offline.invalid"){
        const name=url.pathname.split("/").at(-1)!;events.push(name);const token=JSON.parse(opts.body).p_token;
        if(name==="nst_job_begin_v1"){if(active)return {ok:true,json:async()=>({status:"busy"})};active=token;return {ok:true,json:async()=>({status:"started",token})};}
        if(name==="nst_job_finish_v1"){expect(active).toBe(token);active=null;return {ok:true,json:async()=>({status:"finished",token})};}
        expect(token).not.toBe(active);return {ok:true,json:async()=>({status:"not_owner",token})};
      }expect(opts.headers["X-NST-Job-Token"]).toBe(active);return provider(String(u),opts);
    });
    const a=start(),b=start(manual(tables[1]),"POST");await vi.runAllTimersAsync();await Promise.all([a.pending,b.pending]);
    expect([a.res.statusCode,b.res.statusCode].sort()).toEqual([200,503]);expect(events.filter(x=>x==="nst_job_begin_v1")).toHaveLength(2);expect(events.filter(x=>x==="nst_job_finish_v1")).toHaveLength(1);// A refused lazy begin may try to hold its own unacquired token; mock explicitly refuses it.
    expect(active).toBeNull();
  });
  it("active manual insert-only unknown acknowledgement finishes its own lease, never holds; malformed legacy does no RPC",async()=>{
    fixture();miss(tables[1],1);miss(tables[1],3);state.unknownWrite.add(tables[1]+"/"+date(1));
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED","true");vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","https://offline.invalid");vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY","synthetic");
    const provider=m.fetch.getMockImplementation()!;const events:string[]=[];
    m.fetch.mockImplementation(async(u:any,opts:any)=>{
      const url=new URL(String(u));if(url.hostname==="offline.invalid"){
        const name=url.pathname.split("/").at(-1)!;events.push(name);const token=JSON.parse(opts.body).p_token;
        return {ok:true,json:async()=>({status:name.includes("begin")?"started":name.includes("finish")?"finished":"held",token})};
      }return provider(String(u),opts);
    });
    const invalid=start({startDate:date(1)},"POST");await vi.runAllTimersAsync();await invalid.pending;expect(invalid.res.statusCode).toBe(400);expect(events).toEqual([]);
    const manualRun=start(manual(tables[1]),"POST");await vi.runAllTimersAsync();await manualRun.pending;
    expect(manualRun.res.statusCode).toBe(207);expect(JSON.stringify(manualRun.res.body)).toContain("write_unknown");
    expect(events).toEqual(["nst_job_begin_v1","nst_job_finish_v1"]);
  });
  it("PP/PK reciprocal same-game holes are complete even while ALL frozen",async()=>{
    fixture(Array.from({length:12},(_,i)=>i+1));for(let age=1;age<=11;age++)miss(tables[0],age);
    miss(tables[2],1,A.abbr);miss(tables[3],1,B.abbr);
    const r=await run();expect(r.body.teamAllFreeze.frozen).toBe(true);expect(requested("pp")).toEqual([]);expect(requested("pk")).toEqual([]);
  });
  it("one extra PK hole breaks reciprocity and is repaired",async()=>{
    fixture([1]);miss(tables[2],1,A.abbr);miss(tables[3],1);
    await run(manual(tables[2]+","+tables[3],date(1),date(1)));
    expect(requested("pk")).toContain(date(1));expect(state.rows[tables[3]].filter(r=>r.date===date(1)).length).toBeGreaterThan(0);
  });
  it("game missing all pages cannot claim PP/PK complete while 5v5 is absent",async()=>{
    addGame(1);state.source.set(key("5v5",date(1)),[]);
    const r=await run(manual([tables[1],tables[2],tables[3]].join(","),date(1),date(1)));
    expect(requested("5v5")).toEqual([date(1)]);expect(requested("pp")).toEqual([]);expect(requested("pk")).toEqual([]);
    expect(r.body.complete).toBe(false);expect(r.body.remainingPairsCount).toBe(3);
  });
  it("penalty-free whole day remains open and retries both pages within nightly window",async()=>{
    fixture([1]);miss(tables[2],1);miss(tables[3],1);
    state.source.set(key("pp",date(1)),[]);state.source.set(key("pk",date(1)),[]);
    const r=await run();expect(requested("pp")).toEqual([date(1)]);expect(requested("pk")).toEqual([date(1)]);
    expect(r.body.complete).toBe(false);expect(r.body.remainingPairsCount).toBe(2);m.fetch.mockClear();await run();expect(daily()).toHaveLength(2);
  });
  it("5v5 is stored first; paired absence is rejudged before PP/PK dispatch",async()=>{
    addGame(1);const r=await run(manual([tables[1],tables[2],tables[3]].join(","),date(1),date(1)));
    expect(daily().map(u=>u.searchParams.get("sit"))).toEqual(["5v5","pp","pk"]);expect(r.body.complete).toBe(true);
  });
  it.each(["nightly","manual"])("both special tables wholly empty on multigame day are filled: %s",async(mode)=>{
    fixture([1]);const C=teams.find(t=>![A.abbr,B.abbr].includes(t.abbr))!,E=teams.find(t=>![A.abbr,B.abbr,C.abbr].includes(t.abbr))!;
    addGame(1,C,E);for(const t of [tables[0],tables[1]])fill(1,t,[C.abbr,E.abbr]);
    miss(tables[2],1);miss(tables[3],1);
    const r=await run(mode==="manual"?manual(tables[2]+","+tables[3],date(1),date(1)):{});
    expect(requested("pp")).toEqual([date(1)]);expect(requested("pk")).toEqual([date(1)]);
    for(const t of [tables[2],tables[3]])expect(state.rows[t]).toHaveLength(4);
    expect(r.body.complete).toBe(true);
  });
  it("contradictory stored team row leaves only that pair unknown; other dates & table proceed",async()=>{
    fixture([1,3]);const C=teams.find(t=>![A.abbr,B.abbr].includes(t.abbr))!;
    state.rows[tables[1]].push(row(date(1),C.abbr));miss(tables[1],3);miss(tables[2],1,B.abbr);
    const r=await run();expect(requested("5v5")).toEqual([date(3)]);
    expect(r.body.openPairs).toContainEqual(expect.objectContaining({date:date(1),table:tables[1],reason:"stored_cohort_unknown"}));
    expect(r.body.complete).toBe(false);expect(state.rows[tables[1]].filter(x=>x.date===date(3))).toHaveLength(2);
    expect(state.rows[tables[1]].find(x=>x.team_abbreviation===C.abbr)?.marker).toBe("old");
  });
  it("an ALL contradictory complete-looking day counts toward freeze; another table still repairs",async()=>{
    fixture(Array.from({length:12},(_,i)=>i+1));for(let age=1;age<=10;age++)miss(tables[0],age);
    state.rows[tables[0]].find(x=>x.date===date(11))!.gp=2;miss(tables[1],1);
    const r=await run();expect(r.body.teamAllFreeze?.missingPlayedDays).toBe(11);
    expect(requested("all")).toEqual([]);expect(requested("5v5")).toEqual([date(1)]);
    expect(r.body.openPairs).toContainEqual(expect.objectContaining({date:date(11),table:tables[0],reason:"stored_cohort_unknown"}));
  });
  it("a reread finds a contradiction after the source request: no write for that pair, older pair continues",async()=>{
    fixture([1,3]);miss(tables[1],1);miss(tables[1],3);const original=m.fetch.getMockImplementation()!;
    m.fetch.mockImplementation(async(u:string)=>{const r=await original(u);
      if(new URL(u).searchParams.get("fd")===date(1))state.rows[tables[1]].push(row(date(1),A.abbr,2));return r;});
    const r=await run(manual(tables[1]));expect(requested("5v5")).toEqual([date(1),date(3)]);
    expect(state.writes.filter(w=>w.table===tables[1]).flatMap(w=>w.rows.map(x=>x.date))).toEqual([date(3),date(3)]);
    expect(r.body.openPairs).toContainEqual(expect.objectContaining({date:date(1),table:tables[1],reason:"stored_cohort_unknown",remainingTeams:null}));
  });
  it("unreadable team reread stops older repair, unlike a named stored contradiction",async()=>{
    fixture([1,3]);miss(tables[1],1);miss(tables[1],3);const original=m.fetch.getMockImplementation()!;
    m.fetch.mockImplementation(async(u:string)=>{const r=await original(u);state.readError.add(tables[1]);return r;});
    const r=await run(manual(tables[1]));expect(requested("5v5")).toEqual([date(1)]);
    expect(state.writes).toEqual([]);expect(r.body.openPairs).toContainEqual(expect.objectContaining({date:date(1),table:tables[1],reason:"coverage_unknown"}));
  });
  it("matching missing counts across separate games do not prove same-game opponents",async()=>{
    fixture([1]);const C=teams.find(t=>![A.abbr,B.abbr].includes(t.abbr))!,E=teams.find(t=>![A.abbr,B.abbr,C.abbr].includes(t.abbr))!;
    addGame(1,C,E);for(const table of tables)fill(1,table,[C.abbr,E.abbr]);
    miss(tables[2],1,A.abbr);miss(tables[3],1,C.abbr);
    await run(manual(tables[2]+","+tables[3],date(1),date(1)));
    expect(requested("pp")).toContain(date(1));expect(requested("pk")).toContain(date(1));
  });
  it.each(tables)("explicit manual selected %s alone; no season or unselected writes",async(table)=>{
    fixture();miss(table,1);miss(table,3);await run(manual(table));
    expect(m.fetch.mock.calls.every(([url])=>new URL(url).searchParams.has("fd"))).toBe(true);
    expect(state.writes.map(w=>w.table)).toEqual([table,table]);
    expect(daily().map(u=>u.searchParams.get("fd"))).toEqual([date(1),date(3)]);
  });
  it("rejects missing or ambiguous manual selector, ALL mixed, or future date before any source",async()=>{
    fixture();for(const q of [{from:date(3),to:date(1)},{tables:tables[0]+","+tables[1],from:date(3),to:date(1)},{tables:"not_a_table",from:date(3),to:date(1)},{tables:tables[1],from:date(3),to:date(0)}]){
      const r=await run(q);expect(r.statusCode).toBe(400);
    }expect(m.fetch).not.toHaveBeenCalled();expect(state.writes).toEqual([]);
  });
  it("other HTTP methods cannot bypass the same exclusive repair admission",async()=>{
    fixture();miss(tables[1],1);const r=start(manual(tables[1]),"DELETE");await vi.runAllTimersAsync();await r.pending;
    expect(r.res.statusCode).toBe(405);expect(m.fetch).not.toHaveBeenCalled();expect(state.writes).toEqual([]);
  });
  it("unreadable games means no requests even for usual season, not an all-clear",async()=>{
    fixture();state.readError.add("games");const r=await run();expect(r.body.success).toBe(false);expect(m.fetch).not.toHaveBeenCalled();expect(state.writes).toEqual([]);
  });
  it.each(["unknown","foreign","duplicate","badGP"])("refuses %s page without partial writes, then older works",async(kind)=>{
    fixture();miss(tables[1],1);miss(tables[1],3);
    if(kind==="unknown")state.source.set(key("5v5",date(1)),[A.name,"Invented Unknown"]);
    if(kind==="foreign")state.source.set(key("5v5",date(1)),[A.name,teams.find(t=>![A.abbr,B.abbr].includes(t.abbr))!.name]);
    if(kind==="duplicate")state.source.set(key("5v5",date(1)),[A.name,A.name]);
    if(kind==="badGP"){const original=m.fetch.getMockImplementation()!;m.fetch.mockImplementation(async(u:string)=>{const r=await original(u);if(new URL(u).searchParams.get("fd")!==date(1))return r;return {...r,text:async()=>JSON.stringify({data:[{...sourceRow(A.name,2),date:date(1),situation:"5v5"}]})};});}
    await run(manual(tables[1]));expect(state.rows[tables[1]].filter(r=>r.date===date(1))).toHaveLength(0);
    expect(state.rows[tables[1]].filter(r=>r.date===date(3))).toHaveLength(2);
  });
  it.each(["wrong","missing"])("proxy row %s date refuses the whole pair, without writing on requested or returned date",async(kind)=>{
    fixture();miss(tables[1],1);miss(tables[1],3);const original=m.fetch.getMockImplementation()!;
    m.fetch.mockImplementation(async(u:string)=>{const r=await original(u);if(new URL(u).searchParams.get("fd")!==date(1))return r;
      const row={...sourceRow(A.name),situation:"5v5",...(kind==="wrong"?{date:date(2)}:{})};return {...r,text:async()=>JSON.stringify({data:[row]})};});
    const r=await run(manual(tables[1]));expect(JSON.stringify(r.body)).toContain("page_format");
    expect(state.rows[tables[1]].filter(x=>[date(1),date(2)].includes(x.date))).toHaveLength(0);
    expect(state.rows[tables[1]].filter(x=>x.date===date(3))).toHaveLength(2);
  });
  it("authentic proxy null non-percentage cells remain SQL null, never zero",async()=>{
    fixture([1]);miss(tables[1],1);const original=m.fetch.getMockImplementation()!;
    m.fetch.mockImplementation(async(u:string)=>{const r=await original(u);if(new URL(u).searchParams.get("fd")!==date(1))return r;
      return {...r,text:async()=>JSON.stringify({data:[{...sourceRow(A.name),date:date(1),situation:"5v5",CF:null,xGF:null,W:null,PDO:null},{...sourceRow(B.name),date:date(1),situation:"5v5",CF:"0",xGF:"0"}]})};});
    const r=await run(manual(tables[1],date(1),date(1)));expect(r.body.complete).toBe(true);
    const write=state.writes.find(w=>w.table===tables[1])!;
    expect(write.rows.find(x=>x.team_abbreviation===A.abbr)).toMatchObject({toi:3600,cf:null,xgf:null,w:null,pdo:null,gp:1});
    expect(write.rows.find(x=>x.team_abbreviation===B.abbr)).toMatchObject({cf:0,xgf:0,gp:1});
  });
  it.each([null,"0:00","-","garbage"])("strict daily source TOI %j must be a positive time",async(value)=>{
    fixture([1]);miss(tables[1],1);const original=m.fetch.getMockImplementation()!;
    m.fetch.mockImplementation(async(u:string)=>{const r=await original(u);return {...r,text:async()=>JSON.stringify({data:[{...sourceRow(A.name),date:date(1),situation:"5v5",TOI:value}]})};});
    const r=await run(manual(tables[1],date(1),date(1)));expect(JSON.stringify(r.body)).toContain("page_format");expect(state.writes).toEqual([]);
  });
  it.each(["missing","wrong"])("proxy row situation %s refuses entire page",async(kind)=>{
    fixture([1]);miss(tables[1],1);const original=m.fetch.getMockImplementation()!;
    m.fetch.mockImplementation(async(u:string)=>{const r=await original(u);return {...r,text:async()=>JSON.stringify({data:[{...sourceRow(A.name),date:date(1),...(kind==="wrong"?{situation:"pp"}:{})}]})};});
    const r=await run(manual(tables[1],date(1),date(1)));expect(JSON.stringify(r.body)).toContain("page_format");expect(state.writes).toEqual([]);
  });
  it.each(["missing","malformed"])("proxy numeric %s property refuses despite valid date and identity",async(kind)=>{
    fixture([1]);miss(tables[1],1);const original=m.fetch.getMockImplementation()!;
    m.fetch.mockImplementation(async(u:string)=>{const r=await original(u);const row:any={...sourceRow(A.name),date:date(1),situation:"5v5"};if(kind==="missing")delete row.CF;else row.CF="not-a-number";return {...r,text:async()=>JSON.stringify({data:[row]})};});
    const r=await run(manual(tables[1],date(1),date(1)));expect(JSON.stringify(r.body)).toContain("page_format");expect(state.writes).toEqual([]);
  });
  it("manual selected GET refuses without fetch or writes, named POST remains valid",async()=>{
    fixture([1]);miss(tables[1],1);const g=start(manual(tables[1],date(1),date(1)),"GET");await vi.runAllTimersAsync();await g.pending;
    expect(g.res.statusCode).toBe(400);expect(g.res.body.message).toContain("POST");expect(m.fetch).not.toHaveBeenCalled();expect(state.writes).toEqual([]);
    const p=await run(manual(tables[1],date(1),date(1)));expect(p.body.complete).toBe(true);expect(requested("5v5")).toEqual([date(1)]);
  });
  it("unacknowledged insert stops and reports, older not attempted; no overwrite",async()=>{
    fixture();miss(tables[1],1);miss(tables[1],3);state.unknownWrite.add(tables[1]+"/"+date(1));
    const r=await run(manual(tables[1]));expect(requested("5v5")).toEqual([date(1)]);
    expect(JSON.stringify(r.body)).toContain("write_unknown");expect(r.body.requiresReview).not.toBe(true);
    expect(state.rows[tables[1]].filter(r=>r.date===date(3))).toHaveLength(0);
  });
});
