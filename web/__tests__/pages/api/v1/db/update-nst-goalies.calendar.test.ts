// T43: independent AVC replay adapter; all games, identities, receipts and NST answers invented.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://offline.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-service-role-key";
  return {
    db: {} as Record<string, Map<string, Set<number>>>,
    calls: [] as string[], audit: [] as any[], games: new Set<string>(),
    receipt: "complete" as string, contradict: new Set<string>(), nonregular: new Set<string>(), lateGames: new Set<string>(),
    calendarQueries: [] as Array<{table:string;filters:Record<string,unknown>}>,
  };
});
const client = vi.hoisted(() => ({
  rpc: async () => ({ data: null, error: { message: "offline" } }),
  from(t: string) {
    let d: string | undefined, latest = false;
    const T = (m.db[t] ??= new Map()), filters: Record<string, unknown> = {};
    const b: any = {
      select: () => b, order: () => { latest = true; return b; },
      limit: () => b, maybeSingle: () => b,
      eq: (c: string, v: any) => { filters[c]=v; if(c==="date_scraped")d=v; return b; },
      gte: (c:string,v:unknown)=>{ filters["gte:"+c]=v;return b; },
      lte: (c:string,v:unknown)=>{ filters["lte:"+c]=v;return b; },
      ilike: () => b, in: (c:string,v:unknown)=>{ filters["in:"+c]=v;return b; },
      upsert: (rows: any[]) => {
        for (const r of rows) {
          const s = T.get(r.date_scraped) ?? new Set();
          s.add(r.player_id); T.set(r.date_scraped, s);
        }
        return Promise.resolve({ error: null });
      },
      then: (ok: any, no: any) => {
        if(t==="cron_job_audit" || t==="games") m.calendarQueries.push({table:t,filters});
        if (t==="cron_job_audit") {
          // Winter reference dates: update-games at 10 PM ET = 03:00 UTC;
          // the NST goalie route starts at 3:30 AM ET = 08:30 UTC.
          const now = new Date(Date.now());
          const latest = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 3);
          const at = new Date(latest - (m.receipt==="stale"?72:0)*3600000);
          const eastern = new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York", year:"numeric",month:"2-digit",day:"2-digit"}).format(at);
          const days: Record<string, number[]> = {};
          for(let i=14;i>=0;i--){
            const date=new Date(Date.parse(eastern+"T00:00:00Z")-i*86400000).toISOString().slice(0,10);
            if(m.receipt==="missing-date" && date==="2026-12-24")continue;
            days[date]=m.games.has(date)&&!(m.lateGames.has(date)&&date===eastern)?[2026020000+Math.round((Date.parse(date+"T00:00:00Z")-Date.UTC(2026,11,1))/86400000)]:[];
          }
          if(m.receipt==="wrong-class")days["2026-12-24"]=[2026030999];
          if(m.receipt==="malformed")days["2026-12-24"]=[0];
          const calendar={version:1,status:m.receipt==="incomplete"?"incomplete":"complete",seasonId:m.receipt==="wrong-season"?20252026:20262027,observedAt:at.toISOString(),days};
          const row={status:m.receipt==="failure"?"failure":"success",run_time:new Date(at.getTime()+1000).toISOString(),calendar};
          return Promise.resolve({data:m.receipt==="missing"?[]:m.receipt==="ambiguous"?[row,row]:[row],error:m.receipt==="unreadable"?{message:"offline"}:null}).then(ok,no);
        }
        if(t==="games"){
          const dates=filters["in:date"] as string[]|undefined;
          const data=[...m.contradict,...(filters.type===2?[]:m.nonregular)].filter(k=>dates?.includes(k)).map((date,i)=>({id:2026020900+i,date}));
          return Promise.resolve({data,count:m.receipt==="partial-games"?data.length+1:data.length,error:m.receipt==="unreadable-games"?{message:"offline"}:null}).then(ok,no);
        }
        return Promise.resolve(t === "players" ? { data: [{ id: 90001, team_id: 10 }], error: null } : latest ? { data: T.size ? { date_scraped: [...T.keys()].sort().at(-1) } : null, error: null } : { data: d && T.get(d)?.size ? [{ player_id: 90001 }] : [], error: null }).then(ok,no);
      }
    };
    return b;
  }
}));
vi.mock("lib/supabase/server", () => ({ default: { from: () => ({ insert: async (r: any) => { m.audit.push(r); return { error: null }; } }) } }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => client }));
vi.mock("utils/fetchCurrentSeason", () => ({ fetchCurrentSeason: async () => ({ id: 20262027, startDate: "2026-09-29", regularSeasonEndDate: "2027-04-15", endDate: "2027-06-15" }) }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (h: any) => h }));
vi.mock("lib/nst/jobLifecycle.server", async o => ({ ...(await o() as any), withNstJobLifecycle: (h: any) => h }));
vi.mock("lib/nst/client", () => ({ isNstAuthError: () => false, isNstConfigError: () => false, isNstRateLimitError: () => false,
  fetchNstTextByUrl: async (u: string) => { const d = /fd=([\d-]+)/.exec(u)![1]; m.calls.push(d);
    await new Promise(r => setTimeout(r, 1500));
    return { text: `<table><thead><tr><th>Player</th><th>Team</th><th>GP</th><th>TOI</th></tr></thead><tbody>${m.games.has(d)?"<tr><td>Invented Visitor</td><td>TOR</td><td>1</td><td>60</td></tr>":""}</tbody></table>` }; } }));
vi.mock("dotenv", () => ({ default: { config() {} } }));
import handler from "pages/api/v1/db/update-nst-goalies";
import { classifyStepResult } from "lib/routeRunner/core";

const day=(n:number)=>new Date(Date.UTC(2026,11,n)).toISOString().slice(0,10);
async function go(query: Record<string,unknown>, at: string) {
  vi.setSystemTime(new Date(at)); m.calls.length = 0;
  const r:any = {statusCode:200, headersSent:false, status(c:number){r.statusCode=c;return r;},json(b:any){r.body=b;return r;}};
  let done=false;
  const pending=Promise.resolve(handler({method:"GET",headers:{},query,url:"/api/v1/db/update-nst-goalies"} as any,r)).then(()=>{done=true;});
  for(let i=0;!done&&i<500;i++)await vi.advanceTimersByTimeAsync(1000);
  if(!done) throw Error("Invented route did not settle");
  await pending;
  return r;
}
beforeEach(()=>{
  vi.useFakeTimers();vi.spyOn(console,"log").mockImplementation(()=>{});vi.spyOn(console,"warn").mockImplementation(()=>{});vi.spyOn(console,"error").mockImplementation(()=>{});
  m.db={};m.calls.length=0;m.audit.length=0;m.calendarQueries.length=0;m.receipt="complete";m.contradict.clear();m.nonregular.clear();m.lateGames.clear();
  m.games=new Set(Array.from({length:20},(_,i)=>day(15+i)).filter(d=>d!==day(24)&&d!==day(25)));
});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});

describe("T43 authoritative schedule absence",()=>{
  it("AVC replay Dec23–31: three off dates asked once each and next game stored on the due night",async()=>{
    // Original AVC replay's seeded real-handler progression, extended to three off days;
    // all games, identities and receipts invented. Actual schedule and job clocks.
    m.games.delete(day(26));
    await go({startDate:day(20),maxDays:"1"},"2026-12-21T08:30:00Z");
    const offAsked: string[]=[];
    for(let n=22;n<=32;n++){
      const r=await go({},day(n)+"T08:30:00Z");
      expect(r.statusCode).toBe(200);
      offAsked.push(...m.calls.filter(d=>[day(24),day(25),day(26)].includes(d)));
      expect(m.calls).toHaveLength(10);
      if(n>=25&&n<=28) {
        const older=[24,25,26].filter(d=>d<n-1).map(day);
        expect(r.body.noRegularSeasonGameDates).toEqual(older);
        expect(m.calls.every(d=>d===day(n-1))).toBe(true);
      }
      if(n===28) for(const [table,dates] of Object.entries(m.db)){
        if(table.startsWith("nst_gamelog_goalie_"))expect(dates.has(day(27)),table+" due night").toBe(true);
      }
      if(n>=23)console.info("T43 R2 replay",day(n),r.body.plannedUrls,m.calls.length,r.body.noRegularSeasonGameDates);
    }
    expect(offAsked).toEqual([day(24),day(25),day(26)].flatMap(d=>Array(10).fill(d)));
    for(const [table,dates] of Object.entries(m.db)){
      if(!table.startsWith("nst_gamelog_goalie_"))continue;
      for(let n=20;n<=31;n++)if(m.games.has(day(n)))expect(dates.has(day(n)),table+" "+day(n)).toBe(true);
      for(const n of [24,25,26])expect(dates.has(day(n))).toBe(false);
    }
  },120000);
  it("a newly completed empty day asked once; only older affirmed days skipped; nonregular row ignored",async()=>{
    m.nonregular.add(day(24));
    const first=await go({startDate:day(24),maxDays:"1"},"2026-12-25T08:30:00Z");
    expect(first.statusCode).toBe(200); expect(m.calls).toEqual(Array(10).fill(day(24)));
    expect(first.body.noRegularSeasonGameDates).toEqual([]);
    const second=await go({startDate:day(24),maxDays:"2"},"2026-12-26T08:30:00Z");
    expect(second.statusCode).toBe(200);expect(m.calls).toEqual(Array(10).fill(day(25)));
    expect(second.body).toMatchObject({success:true,complete:true,totalQueuedUrls:10,datesQueued:2,noRegularSeasonGameDates:[day(24)]});
    const third=await go({startDate:day(24),maxDays:"2"},"2026-12-27T08:30:00Z");
    expect(third.statusCode).toBe(200);expect(m.calls).toEqual([]);
    expect(third.body).toMatchObject({success:true,complete:true,totalQueuedUrls:0,datesQueued:2,noRegularSeasonGameDates:[day(24),day(25)]});
    expect(m.calendarQueries).toContainEqual({table:"games",filters:{seasonId:20262027,type:2,"in:date":[day(24),day(25)]}});
  });
  it("game added after the prior day's 10 PM empty reading is still requested",async()=>{
    m.games.add(day(24));m.lateGames.add(day(24));
    const r=await go({startDate:day(24),maxDays:"1"},"2026-12-25T08:30:00Z");
    expect(r.statusCode).toBe(200);expect(m.calls).toEqual(Array(10).fill(day(24)));
    expect(r.body.noRegularSeasonGameDates).toEqual([]);
    for(const [table,dates] of Object.entries(m.db)){
      if(table.startsWith("nst_gamelog_goalie_"))expect(dates.has(day(24)),table).toBe(true);
    }
  });
  it("one missing calendar night retains original work; next valid receipt resumes without inventing emptiness",async()=>{
    const first=await go({startDate:day(24),maxDays:"2"},"2026-12-26T08:30:00Z");
    expect(first.statusCode).toBe(200);expect(m.calls).toEqual(Array(10).fill(day(25)));
    m.receipt="missing";
    const missing=await go({startDate:day(24),maxDays:"3",maxUrls:"1"},"2026-12-27T08:30:00Z");
    expect(missing.statusCode).toBe(207);expect(m.calls).toEqual([day(24)]);
    expect(missing.body.noRegularSeasonGameDates).toEqual([]);
    m.receipt="complete";
    const recovered=await go({startDate:day(24),maxDays:"3"},"2026-12-28T08:30:00Z");
    expect(recovered.statusCode).toBe(200);expect(m.calls).toEqual(Array(10).fill(day(26)));
    expect(recovered.body.noRegularSeasonGameDates).toEqual([day(24),day(25)]);
  });
  it.each(["missing","unreadable","incomplete","stale","ambiguous","wrong-season","missing-date","malformed","wrong-class","failure","unreadable-games","partial-games"])("retains existing requests for %s evidence",async(receipt)=>{
    m.receipt=receipt;
    const r=await go({startDate:day(24),maxDays:"1",maxUrls:"1"},"2026-12-26T08:30:00Z");
    expect(r.statusCode).toBe(207);expect(m.calls).toEqual([day(24)]);expect(r.body.noRegularSeasonGameDates??[]).toEqual([]);
  });
  it("regular game in saved schedule contradicts explicit empty proof; do not skip it",async()=>{
    m.contradict.add(day(24));
    const r=await go({startDate:day(24),maxDays:"1",maxUrls:"1"},"2026-12-26T08:30:00Z");
    expect(r.statusCode).toBe(207);expect(m.calls).toEqual([day(24)]);expect(r.body.noRegularSeasonGameDates??[]).toEqual([]);
  });
  it("manual runner classifies the actual partial answer with skipped days and accepts a second scoped step",async()=>{
    const sent={startDate:day(24),maxDays:"4",maxUrls:"1"};
    const first=await go(sent,"2026-12-28T08:30:00Z");
    expect(first.statusCode).toBe(207);
    expect(first.body.noRegularSeasonGameDates).toEqual([day(24),day(25)]);
    expect(m.calls).toEqual([day(26)]);
    const decision=classifyStepResult("goalie_url_cursor",{statusCode:first.statusCode,body:first.body},sent);
    expect(decision,decision.reason).toMatchObject({kind:"continue",progressDone:1});
    if(decision.kind!=="continue") throw new Error(decision.reason);
    expect(decision.nextQuery).toMatchObject({startDate:day(24),maxDays:"4",cursor:"1",plannedUrls:"20"});
    const second=await go(decision.nextQuery,"2026-12-28T08:50:00Z");
    expect(second.statusCode).toBe(207);
    expect(m.calls).toEqual([day(26)]);
    const repeat=classifyStepResult("goalie_url_cursor",{statusCode:second.statusCode,body:second.body},decision.nextQuery);
    expect(repeat).toMatchObject({kind:"continue",progressDone:2,nextQuery:{...decision.nextQuery,cursor:"2"}});
    expect(first.body.datesQueued).toBe(4);expect(second.body.datesQueued).toBe(4);
  });
  it("bounded resume retains original dates; if skipped-day evidence changes, no shifted cursor or NST calls",async()=>{
    const r=await go({startDate:day(24),maxDays:"4",maxUrls:"1"},"2026-12-28T08:30:00Z");
    expect(r.statusCode).toBe(207);expect(m.calls).toEqual([day(26)]);
    const query=r.body.resume.request.query;
    expect(query).toMatchObject({startDate:day(24),maxDays:"4",cursor:"1",plannedUrls:"20"});
    const next=await go(query,"2026-12-28T08:50:00Z");
    expect(next.statusCode).toBe(207);expect(m.calls).toEqual([day(26)]);
    m.games.add(day(24));
    const drift=await go(next.body.resume.request.query,"2026-12-28T09:10:00Z");
    expect(drift.statusCode).toBe(500);expect(m.calls).toEqual([]);
  });
});
