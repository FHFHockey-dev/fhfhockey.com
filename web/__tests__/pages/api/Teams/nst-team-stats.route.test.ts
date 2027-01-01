import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { state, getCurrentSeasonMock, fetchMock, offSeasonAdmissionMock } = vi.hoisted(() => ({
  state: {
    latestDate: "2026-10-07",
    setupMs: 0,
    fetchMs: 0,
    requestStarts: [] as number[],
    failureCode: "missing_key",
    failureStatus: 503,
    upsertMs: {} as Record<string, number>,
    emptyCurrent: false,
    failureScope: "" as "" | "date" | "current",
    stored: {} as Record<string, Record<string, unknown>[]>,
    upserts: [] as { table: string; rows: Record<string, unknown>[]; conflict: string }[],
  },
  getCurrentSeasonMock: vi.fn(),
  fetchMock: vi.fn(),
  offSeasonAdmissionMock: vi.fn(),
}));

vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: unknown) => handler }));
vi.mock("lib/cron/nhlOffSeason", () => ({ withNhlOffSeasonSkip: (handler: any) => (...args: any[]) => {
  offSeasonAdmissionMock();
  return handler(...args);
} }));
vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (handler: unknown) => handler }));
vi.mock("lib/NHL/server", () => ({ getCurrentSeason: getCurrentSeasonMock }));

import handler from "../../../../pages/api/Teams/nst-team-stats";

const NOW = Date.parse("2026-10-09T10:55:00Z");
const DAILY = ["nst_team_all", "nst_team_5v5", "nst_team_pp", "nst_team_pk"];
const season = {
  seasonId: 20262027,
  lastSeasonId: 20252026,
  regularSeasonStartDate: "2026-09-29",
  regularSeasonEndDate:"2027-04-15",
  seasonEndDate: "2027-06-10",
};
const sourceRow = {
  Team: "Utah Mammoth", GP: "2", TOI: "120:00", W: "1", L: "1", OTL: "0", Points: "2",
  CF: "80", CA: "70", FF: "60", FA: "50", SF: "40", SA: "38", GF: "4", GA: "3", xGF: "5.5", xGA: "4.2",
  SCF: "20", SCA: "18", HDCF: "10", HDCA: "9", HDSF: "8", HDSA: "7", HDGF: "2", HDGA: "1",
  CFPct: null, FFPct: null, SFPct: null, GFPct: null, xGFPct: null, SCFPct: null,
  HDCFPct: null, HDSFPct: null, HDGFPct: null, SHPct: null, SVPct: null, PDO: "100",
};

function createDatabase() {
  const allDates=Array.from({length:10},(_,i)=>new Date(Date.UTC(2026,8,29+i)).toISOString().slice(0,10));
  const games=allDates.map((date,i)=>({id:2026020001+i,date,seasonId:season.seasonId,type:2,
    homeTeamId:59,awayTeamId:1,home:{abbreviation:"UTA"},away:{abbreviation:"NJD"},game_schedule_state:"OK"}));
  for(const table of DAILY)state.stored[table]??=allDates.flatMap(date=>(date<=state.latestDate?["UTA","NJD"]:table==="nst_team_pp"?["UTA"]:[]).map(team_abbreviation=>({date,team_abbreviation,gp:1})));
  // Missing-day fixture deliberately has asymmetric PP/PK rows, so the
  // season/pace/budget tests still exercise all four genuine requests.
  return {
    from(table: string) {
      const filters:Array<(r:Record<string,any>)=>boolean>=[];let lo=0,hi=1000;let response:Record<string,unknown>[]|undefined;
      const query:any={
        select:()=>query,order:()=>query,range:(a:number,b:number)=>{lo=a;hi=b+1;return query;},abortSignal:()=>query,
        eq:(k:string,v:any)=>{filters.push(x=>x[k]===v);return query;},gte:(k:string,v:any)=>{filters.push(x=>x[k]>=v);return query;},lte:(k:string,v:any)=>{filters.push(x=>x[k]<=v);return query;},
        then(resolve:any,reject:any){
          const rows=response??(table==="games"?games:state.stored[table]??[]).filter(r=>filters.every(f=>f(r)));
          return Promise.resolve({data:rows.slice(lo,hi),error:null,count:rows.length}).then(resolve,reject);
        },
        upsert(rows:Record<string,unknown>[],options:{onConflict:string;ignoreDuplicates?:boolean}){
          state.upserts.push({table,rows,conflict:options.onConflict});
          if(DAILY.includes(table)){
            const stored=state.stored[table]??=[];response=[];
            for(const row of rows){const old=stored.findIndex(r=>r.date===row.date&&r.team_abbreviation===row.team_abbreviation);
              if(old<0){stored.push(row);response.push(row);}else if(!options.ignoreDuplicates){stored[old]=row;response.push(row);}}
          }else{state.stored[table]=rows;response=rows;}
          vi.setSystemTime(Date.now()+(state.upsertMs[table]??0));return query;
        }
      };return query;
    }
  };
}

async function run(query: Record<string, string|undefined> = {}) {
  const res = {
    statusCode: 200,
    body: null as Record<string, unknown> | null,
    status(code: number) { this.statusCode = code; return this; },
    json(body: Record<string, unknown>) { this.body = body; return this; },
  };
  const pending = handler({ method: Object.hasOwn(query,"tables")?"POST":"GET", query, supabase: createDatabase() } as never, res as never);
  await vi.runAllTimersAsync();
  await pending;
  return res;
}

const requests = () => fetchMock.mock.calls.map(([url]) => new URL(url));
const currentRequests = () => requests().filter((url) => !url.searchParams.has("fd") && url.searchParams.get("from_season") === "20262027");
const lastRequests = () => requests().filter((url) => !url.searchParams.has("fd") && url.searchParams.get("from_season") === "20252026");

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NST_TEAM_TABLE_SECRET", "test-team-table-secret");
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  state.latestDate = "2026-10-07";
  state.setupMs = 0;
  state.fetchMs = 0;
  state.requestStarts = [];
  state.failureCode = "missing_key";
  state.failureStatus = 503;
  state.upsertMs = {};
  state.emptyCurrent = false;
  state.failureScope = "";
  state.stored = {};
  state.upserts = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", fetchMock);
  getCurrentSeasonMock.mockImplementation(async () => {
    vi.setSystemTime(NOW + state.setupMs);
    return season;
  });
  fetchMock.mockImplementation(async (value: string) => {
    state.requestStarts.push(Date.now() - NOW);
    vi.setSystemTime(Date.now() + state.fetchMs);
    const params = new URL(value).searchParams;
    const current = !params.has("fd") && params.get("from_season") === "20262027";
    const failed = state.failureScope === "date" ? params.has("fd") : state.failureScope === "current" && current;
    return {
      ok: !failed,
      status: failed ? state.failureStatus : 200,
      text: async () => JSON.stringify(failed ? { error: { code: state.failureCode } } : {
        data: state.emptyCurrent && current ? [] : params.has("fd") ? ["Utah Mammoth","New Jersey Devils"].map(Team=>({...sourceRow,Team,GP:"1",TOI:"60:00",date:params.get("fd"),situation:params.get("sit")})) : [{ ...sourceRow, situation: params.get("sit") }],
      }),
    };
  });
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("NST team stats current-season refresh", () => {
  it.each([undefined, "", " \t\n", "two words", "invalid\nsecret"])("rejects missing/invalid caller config %s before season or source work", async (secret) => {
    vi.stubEnv("NST_TEAM_TABLE_SECRET", secret);
    const res = await run();
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({ success: false, code: "caller_auth_unavailable" });
    expect(offSeasonAdmissionMock).not.toHaveBeenCalled();
    expect(getCurrentSeasonMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.upserts).toEqual([]);
  });

  it("passes the enclosing lifecycle token to the proxy and finishes after persisted output", async () => {
    vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://offline.invalid"); vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
    const sourceFetch = fetchMock.getMockImplementation()!; let token = ""; const lifecycle: string[] = [];
    fetchMock.mockImplementation(async (url: string, options: RequestInit) => {
      if (String(url).includes("/rest/v1/rpc/")) {
        const name = String(url).split("/").at(-1)!; const args = JSON.parse(options.body as string); lifecycle.push(name);
        token = args.p_token;
        if (name === "nst_job_finish_v1") expect(state.upserts.length).toBeGreaterThan(0);
        return { ok: true, json: async () => ({ status: name.includes("begin") ? "started" : name.includes("finish") ? "finished" : "held", token }) };
      }
      expect(options.headers).toMatchObject({ "X-NST-Job-Token": token });
      return sourceFetch(url);
    });
    const res = await run(); expect(res.statusCode).toBe(200);
    expect(lifecycle).toEqual(["nst_job_begin_v1", "nst_job_finish_v1"]);
  });

  it("sends the shared credential only in server request headers", async () => {
    const res = await run();
    expect(fetchMock).toHaveBeenCalled();
    for (const [url, options] of fetchMock.mock.calls) {
      expect(options).toMatchObject({ headers: { Authorization: "Bearer test-team-table-secret",
        "X-NST-Planned-Requests": expect.any(String), "X-NST-Admission-Budget-Ms": "7000" } });
      expect(options.headers["X-NST-Planned-Requests"]).toBe("0");
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(url).not.toContain("test-team-table-secret");
    }
    expect(JSON.stringify(res.body)).not.toContain("test-team-table-secret");
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain("test-team-table-secret");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("test-team-table-secret");
  });

  it.each([["caller_unauthorized",401],["caller_auth_unavailable",503],["admission_unconfigured",503]] as const)("stops after one fatal downstream caller code %s",async(code,status)=>{
    state.failureScope="current";state.failureCode=code;state.failureStatus=status;
    const res=await run();expect(res.statusCode).toBe(503);expect(res.body).toMatchObject({success:false,failedRequests:1,processedDates:[],remainingDates:["2026-10-08"]});
    expect(fetchMock).toHaveBeenCalledTimes(1);expect(state.upserts).toEqual([]);
  });
  it("refreshes current season first unchanged, then yesterday only; when backlog closes prior season also refreshes",async()=>{
    const res=await run();expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({processedDates:["2026-10-08"],remainingDates:[],ranSeasonTables:true,failedRequests:0});
    expect(state.upserts.map(w=>w.table)).toEqual(["nst_team_stats",...DAILY,"nst_team_stats_ly"]);
    expect(state.upserts[0]).toMatchObject({conflict:"team_abbreviation,season",rows:[{team_abbreviation:"UTA",season:"20262027",situation:"all",gp:2,points:2,xgf:5.5,xga:4.2,toi:7200}]});
    // Exact old mapper postimage for this synthetic, old-valid source row;
    // no date-only null behavior is assumed for the old code.
    expect(state.upserts.find(w=>w.table==="nst_team_all")?.rows[0]).toEqual({
      team_abbreviation:"UTA",team_name:"Utah Mammoth",gp:1,toi:3600,w:1,l:1,otl:0,points:2,
      cf:80,ca:70,cf_pct:null,ff:60,fa:50,ff_pct:null,sf:40,sa:38,sf_pct:null,gf:4,ga:3,gf_pct:null,
      xgf:5.5,xga:4.2,xgf_pct:null,scf:20,sca:18,scf_pct:null,hdcf:10,hdca:9,hdcf_pct:null,
      hdsf:8,hdsa:7,hdsf_pct:null,hdgf:2,hdga:1,hdgf_pct:null,sh_pct:null,sv_pct:null,pdo:100,situation:"all",date:"2026-10-08"
    });
    expect(Object.fromEntries(currentRequests()[0].searchParams)).toEqual({sit:"all",rate:"n",from_season:"20262027",thru_season:"20262027",stype:"2",score:"all",team:"all",loc:"B",gpf:"410"});
    expect(lastRequests()[0].searchParams.get("thru_season")).toBe("20252026");
    expect(requests().filter(u=>u.searchParams.has("fd")).every(u=>u.searchParams.get("fd")==="2026-10-08")).toBe(true);
  });
  it("newest-first 8 daily pair cap and safe plan on longer backlog",async()=>{
    state.latestDate="2026-09-28";const res=await run();
    expect(res.body).toMatchObject({processedDates:["2026-10-08","2026-10-07"],remainingDatesCount:8,nextStartDate:"2026-10-06",ranSeasonTables:true,nstRequestPlan:{seasonRequestCount:1,burstAllowed:false,requestIntervalMs:21000}});
    expect(requests().filter(u=>u.searchParams.has("fd"))).toHaveLength(8);expect(currentRequests()).toHaveLength(1);expect(lastRequests()).toHaveLength(0);
  });
  it("three bounded repeat runs preserve already stored teams and continue newest gaps",async()=>{
    state.latestDate="2026-10-05";state.setupMs=16000;
    const responses=[];for(let i=0;i<3;i++){vi.setSystemTime(NOW);responses.push(await run());}
    expect(responses.map(r=>r.body?.processedDates)).toEqual([["2026-10-08","2026-10-07"],["2026-10-06"],[]]);
    expect(responses.map(r=>r.body?.remainingDatesCount)).toEqual([1,0,0]);
    expect(responses.every(r=>r.statusCode===200&&r.body?.ranSeasonTables)).toBe(true);
    expect(currentRequests()).toHaveLength(3);expect(requests().filter(u=>u.searchParams.has("fd"))).toHaveLength(12);
  });
  it("reaches existing current and previous season configurations when all played dates already current",async()=>{
    state.latestDate="2026-10-08";const res=await run();expect(res.body).toMatchObject({processedDates:[],remainingDates:[],complete:true,ranSeasonTables:true});
    expect(state.upserts.map(w=>w.table)).toEqual(["nst_team_stats","nst_team_stats_ly"]);expect(currentRequests()).toHaveLength(1);expect(lastRequests()).toHaveLength(1);
  });
  it.each([{startDate:"2026-10-08"},{startDate:"2026-10-07",endDate:"2026-10-08"},{date:"2026-10-08"}])("refuses superseded unselected manual mode %j",async(query)=>{
    const res=await run(query);expect(res.statusCode).toBe(400);expect(res.body?.message).toContain("tables=");expect(fetchMock).not.toHaveBeenCalled();
  });
  it("explicit selected manual ranges are date-only and newest first",async()=>{
    state.latestDate="2026-10-06";state.stored.nst_team_5v5=["2026-10-07","2026-10-08"].flatMap(date=>["UTA","NJD"].map(team_abbreviation=>({date,team_abbreviation,gp:1})));const r=await run({tables:"nst_team_pp,nst_team_pk",from:"2026-10-07",to:"2026-10-08"});
    expect(r.body).toMatchObject({processedDates:["2026-10-08","2026-10-07"],complete:true,remainingDates:[],ranSeasonTables:false});
    expect(state.upserts.map(w=>w.table)).toEqual(["nst_team_pp","nst_team_pk","nst_team_pp","nst_team_pk"]);
    expect(state.upserts.every(w=>w.conflict==="team_abbreviation,date")).toBe(true);expect(currentRequests()).toHaveLength(0);expect(lastRequests()).toHaveLength(0);
  });
  it("per-request budget permits partial daily work then keeps remaining honest",async()=>{
    state.setupMs=210000;const r=await run();
    expect(currentRequests()).toHaveLength(1);expect(requests().filter(u=>u.searchParams.has("fd"))).toHaveLength(1);
    expect(lastRequests()).toHaveLength(0);expect(r.body).toMatchObject({processedDates:[],remainingDates:["2026-10-08"],ranSeasonTables:true,complete:false});
  });
  it("rechecks remaining last-season budget after daily writes",async()=>{
    state.upsertMs=Object.fromEntries(DAILY.map(table=>[table,60000]));const r=await run();
    expect(r.body?.ranSeasonTables).toBe(true);expect(currentRequests()).toHaveLength(1);expect(lastRequests()).toHaveLength(0);expect(r.body?.complete).toBe(true);
    expect(requests().filter(u=>u.searchParams.has("fd")).length).toBe(4);
  });
  it("rechecks budget after slow current totals before last-season request",async()=>{
    state.latestDate="2026-10-08";state.upsertMs.nst_team_stats=240000;const r=await run();
    expect(r.body?.ranSeasonTables).toBe(true);expect(currentRequests()).toHaveLength(1);expect(lastRequests()).toHaveLength(0);
  });
  it.each([230000,230001,240000])("coverage must complete before even current refresh at exhausted %ims setup",async(ms)=>{
    state.setupMs=ms;const r=await run();expect(r.body?.success).toBe(false);expect(r.body?.message).toContain("coverage unreadable");expect(fetchMock).not.toHaveBeenCalled();expect(state.upserts).toEqual([]);
  });
  it("stops at fatal daily configuration error, with current priority and no last-season",async()=>{
    state.failureScope="date";const r=await run();expect(r.statusCode).toBe(503);expect(r.body).toMatchObject({remainingDates:["2026-10-08"],ranSeasonTables:true,failedRequests:1});
    expect(fetchMock).toHaveBeenCalledTimes(2);expect(state.upserts.map(w=>w.table)).toEqual(["nst_team_stats"]);expect(lastRequests()).toHaveLength(0);
  });
  it("stops at fatal current-season configuration error before all daily work",async()=>{
    state.failureScope="current";const r=await run();expect(r.statusCode).toBe(503);expect(r.body).toMatchObject({processedDates:[],remainingDates:["2026-10-08"],failedRequests:1});
    expect(fetchMock).toHaveBeenCalledTimes(1);expect(lastRequests()).toHaveLength(0);expect(state.upserts).toEqual([]);
  });
  it.each([49000,49001])("current refresh elapsed %ims uses per-request budget, not previous all-four cutoff",async(ms)=>{
    state.setupMs=16000;state.fetchMs=20000;state.upsertMs.nst_team_stats=ms-state.fetchMs;
    const r=await run();expect(r.body?.ranSeasonTables).toBe(true);expect(currentRequests()).toHaveLength(1);expect(requests()[0].searchParams.has("fd")).toBe(false);
    expect(requests().filter(u=>u.searchParams.has("fd")).length).toBeGreaterThan(0);
  });
  it.each([65000,65001])("explicit manual per-request budget at %ims setup, no season refresh",async(ms)=>{
    state.setupMs=ms;const r=await run({tables:"nst_team_5v5,nst_team_pp,nst_team_pk",from:"2026-10-08",to:"2026-10-08"});
    expect(r.body).toMatchObject({processedDates:["2026-10-08"],complete:true,ranSeasonTables:false});expect(requests()).toHaveLength(3);expect(state.upserts.map(w=>w.table)).toEqual(["nst_team_5v5","nst_team_pp","nst_team_pk"]);
  });
  it("hard 21-second post-completion spacing including slow requests and current-first",async()=>{
    state.latestDate="2026-09-28";state.setupMs=16000;state.fetchMs=19999;const r=await run();
    expect(r.body).toMatchObject({ranSeasonTables:true,nstRequestPlan:{burstAllowed:false,requestIntervalMs:21000}});
    expect(state.requestStarts[0]).toBe(16000);expect(state.requestStarts.slice(1).every((v,i)=>v-state.requestStarts[i]>=40999)).toBe(true);expect(state.upserts[0].table).toBe("nst_team_stats");expect(lastRequests()).toHaveLength(0);
  });
  it.each(["date","current"] as const)("continues eligible work after nonfatal %s source failure",async(scope)=>{
    state.failureScope=scope;state.failureCode="provider_failure";const r=await run();expect(r.statusCode).toBe(207);
    expect(r.body?.ranSeasonTables).toBe(true);expect(currentRequests()).toHaveLength(1);expect(requests().filter(u=>u.searchParams.has("fd"))).toHaveLength(scope==="date"?2:4);
    expect(r.body?.processedDates).toEqual(scope==="date"?[]:["2026-10-08"]);expect(r.body?.failedRequests).toBe(scope==="date"?2:1);
    expect(r.body?.remainingDates).toEqual(scope==="date"?["2026-10-08"]:[]);
  });
  it("keeps empty current-season source as a truthful skip without replacing stored totals",async()=>{
    state.emptyCurrent=true;const before=[{team_abbreviation:"UTA",season:"20262027",gp:5}];state.stored.nst_team_stats=before;
    const r=await run();expect(r.body).toMatchObject({ranSeasonTables:true,skips:[{scope:"season",table:"nst_team_stats",season:20262027,reason:"empty_source"}]});
    expect(r.body?.processedTables).not.toContain("nst_team_stats:20262027");expect(state.stored.nst_team_stats).toEqual(before);
    expect(state.upserts.map(w=>w.table)).toEqual([...DAILY,"nst_team_stats_ly"]);
  });
});
