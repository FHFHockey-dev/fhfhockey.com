import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { clearThisWeekForecastCache, readThisWeekForecastRows, loadThisWeekAdds, weekDates, weekScheduleDays } from "./thisWeekAdds";
import { clearClientFetchCache, fetchCachedJson } from "./clientFetchCache";
import type { GameData,ScheduleData } from "lib/NHL/types";
const getSchedule=vi.hoisted(()=>vi.fn());
vi.mock("lib/NHL/client",()=>({getSchedule}));
const now=Date.parse("2027-01-05T00:30:00Z"), date="2027-01-04", season=20262027;
const dates=weekDates(date);
function game(id:number,day:number,home:number,away:number,start?:string,state="FUT",status="OK"):GameData {
  return {id,season,gameType:2,gameDate:dates[day],homeTeam:{id:home},awayTeam:{id:away},startTimeUTC:start,gameState:state,gameScheduleState:status};
}
const g1=game(11,0,1,2,"2027-01-05T01:00:00Z"),g2=game(12,2,1,3,"2027-01-07T00:00:00Z"),g3=game(13,6,1,4);
const g4=game(14,3,9,14,"2027-01-08T00:00:00Z"),g5=game(15,5,9,15,"2027-01-10T00:00:00Z");
const started=game(16,0,6,7,"2027-01-05T00:00:00Z","LIVE"),finished=game(17,0,8,10,"2027-01-04T21:00:00Z","OFF"),ppd=game(18,1,12,13,"2027-01-06T00:00:00Z","FUT","PPD");
function schedule(games:GameData[]=[g1,g2,g3,g4,g5,started,finished,ppd]):ScheduleData{
  const s:ScheduleData={data:{},coveredDates:dates,retrievedAt:new Date(now).toISOString(),numGamesPerDay:[0,0,0,0,0,0,0]};
  const days=["MON","TUE","WED","THU","FRI","SAT","SUN"] as const;
  for(const g of games){
    const i=dates.indexOf(g.gameDate!);s.numGamesPerDay[i]++;
    for(const team of [g.homeTeam.id,g.awayTeam.id]) (s.data[team]??={})[days[i]]=g;
  }return s;
}
const player=(id:number,team:number,g=1,extra:Record<string,unknown>={})=>({player_id:id,player_name:`Fixture ${id}`,position:"C",teamIdentity:{source:{id:team}},g,a:1,ppp:1,sog:5,hit:0,blk:4,...extra});
type Fixture={players?:Record<string,unknown[]>;failDates?:string[];fallback?:boolean;own?:Record<number,number|null>;failOwn?:boolean;badDate?:string};
function fixture(opts:Fixture={}) {
  const rows=opts.players??{[dates[0]]:[player(101,1),player(102,1),player(103,1),player(104,1),player(105,1),player(106,1,1,{position:"G"})],[dates[2]]:[player(101,1,2),player(103,1,3),player(104,1,2)],[dates[3]]:[player(107,9)],[dates[5]]:[player(107,9,2)]};
  let peak=0,active=0;
  const fetcher=vi.fn(async(input:RequestInfo|URL)=>{
    active++;peak=Math.max(peak,active);
    await new Promise(r=>setTimeout(r,2));active--;
    const url=new URL(String(input),"https://fixture.invalid");let response:unknown;
    if(url.pathname==="/api/v1/forge/players"){
      const day=url.searchParams.get("date")!;
      if(opts.failDates?.includes(day)) throw new Error("fixture missing");
      response={requestedDate:day,asOfDate:opts.badDate===day?"1900-01-01":day,horizonGames:1,resolvedSeasonId:season,fallbackApplied:false,data:rows[day]??[]};
    }else if(url.pathname==="/api/v1/transactions/ownership-snapshots"){
      if(opts.failOwn)throw new Error("fixture group");
      expect(url.searchParams.get("season")).toBe("2026");
      const ids=url.searchParams.get("playerIds")!.split(",").map(Number);
      expect(ids.length).toBeLessThanOrEqual(500);
      response={success:true,requestedSeason:2026,seasonFallbackApplied:opts.fallback??false,players:ids.map(playerId=>({playerId,ownership:opts.own&&playerId in opts.own?opts.own[playerId]:({101:25,102:75,103:0,104:null,105:50,107:50} as Record<number,number|null>)[playerId]??50,observedOn:"2027-01-04"}))};
    }else throw new Error("Unexpected fixture route");
    return {ok:true,json:async()=>response} as Response;
  });
  vi.stubGlobal("fetch",fetcher);return {fetcher,peak:()=>peak};
}
beforeEach(()=>{clearClientFetchCache();clearThisWeekForecastCache();getSchedule.mockReset();getSchedule.mockResolvedValue(schedule());});
afterEach(()=>vi.unstubAllGlobals());
describe("This Week actual game score and coverage",()=>{
  it("ET Monday, unique not-started games, dated untimed, started, finished, postponed and known bye",()=>{
    expect(weekDates(date)).toEqual(["2027-01-04","2027-01-05","2027-01-06","2027-01-07","2027-01-08","2027-01-09","2027-01-10"]);
    const d=weekScheduleDays(schedule(),dates,season,now);
    expect(d.flatMap(x=>x.timed.map(g=>g.id))).toEqual([11,12,14,15]);
    expect(d.flatMap(x=>x.untimed.map(g=>g.id))).toEqual([13]);
    expect(d.every(x=>!x.uncertain)).toBe(true);
    expect(d.flatMap(x=>x.timed).some(g=>g.homeTeam.id===5||g.awayTeam.id===5)).toBe(false);
  });
  it("adds different own game scores, includes idle-today, keeps null/zero ownership out and never goalies",async()=>{
    const f=fixture({own:{101:25,102:75,103:0,104:null,105:50,107:50}});
    const r=await loadThisWeekAdds(date,now);
    expect(r.rows.map(x=>x.playerId)).toEqual([101,102,105,107]);
    expect(r.rows.find(x=>x.playerId===101)).toMatchObject({total:19,games:2,forecastGames:2,untimed:1,ownership:25});
    expect(r.rows.find(x=>x.playerId===107)).toMatchObject({total:19,games:2,forecastGames:2,untimed:0});
    expect(r.rows.find(x=>x.playerId===102)).toMatchObject({total:null,games:2,forecastGames:1,ownership:75});
    expect(f.fetcher).toHaveBeenCalledTimes(5);expect(f.peak()).toBeLessThanOrEqual(3);
    expect(getSchedule).toHaveBeenCalledTimes(1);
  });
  it("no forecast yet, failed days/groups and wrong-date payloads are never zero",async()=>{
    fixture({failDates:[dates[2]],badDate:dates[5]});
    const r=await loadThisWeekAdds(date,now);
    expect(r.failures).toEqual(expect.arrayContaining([dates[2],dates[5]]));
    expect(r.rows.find(x=>x.playerId===101)?.total).toBeNull();
    clearClientFetchCache();clearThisWeekForecastCache();fixture({failOwn:true});
    expect(await loadThisWeekAdds(date,now)).toMatchObject({rows:[],failures:["ownership group 1"]});
  });
  it("rejects fallback ownership season; excludes unknown players",async()=>{
    fixture({fallback:true});expect(await loadThisWeekAdds(date,now)).toMatchObject({rows:[],failures:["ownership group 1"]});
  });
  it("no total for traded, mismatched games, duplicate rows or absent head",async()=>{
    fixture({players:{[dates[0]]:[player(101,1),player(102,1),player(102,1),player(103,1),player(104,6),player(105,1,1,{availability:{state:"projected_lineup",game_id:777}})],
      [dates[2]]:[player(102,1),player(103,1,1,{hit:null}),player(105,1)],[dates[3]]:[player(101,9)]},own:{103:50,104:50}});
    const {rows}=await loadThisWeekAdds(date,now);
    for(const id of [101,102,104,105]) expect(rows.find(r=>r.playerId===id)).toMatchObject({unclear:true,total:null});
    expect(rows.find(r=>r.playerId===103)).toMatchObject({unclear:false,total:null,forecastGames:1});
  });
  it("known pregame untimed becomes one forecast only when assigned a valid time",async()=>{
    const timed={...g3,startTimeUTC:"2027-01-11T00:00:00Z"};
    getSchedule.mockResolvedValue(schedule([g1,g2,timed,g4,g5,started,finished,ppd]));
    fixture({players:{[dates[0]]:[player(101,1)],[dates[2]]:[player(101,1)],[dates[6]]:[player(101,1)]}});
    expect((await loadThisWeekAdds(date,now)).rows[0]).toMatchObject({games:3,forecastGames:3,untimed:0,total:24});
  });
  it("full 1000 IDs split into two groups, 1001 stops without ownership calls",async()=>{
    const make=(n:number)=>Array.from({length:n},(_,i)=>player(i+1000,1));
    const f=fixture({players:{[dates[0]]:make(1000)}});
    const r=await loadThisWeekAdds(date,now);expect(r.rows.length).toBe(1000);expect(f.fetcher).toHaveBeenCalledTimes(6);
    clearClientFetchCache();clearThisWeekForecastCache();const too=fixture({players:{[dates[0]]:make(1001)}});
    expect(await loadThisWeekAdds(date,now)).toMatchObject({tooMany:true,rows:[]});expect(too.fetcher).toHaveBeenCalledTimes(4);
  });
  it("count mismatch makes game unclear, not optimistic total",async()=>{
    const s=schedule();s.numGamesPerDay[0]++;getSchedule.mockResolvedValue(s);fixture();
    const r=await loadThisWeekAdds(date,now);expect(r.failures).toContain(dates[0]+" schedule");expect(r.rows.every(x=>x.total===null)).toBe(true);
  });
  it("true confirmed-out zero counts only its own game, unknown availability does not",async()=>{
    fixture({players:{[dates[0]]:[player(101,1,1,{availability:{state:"confirmed_out",expected_for_game:0}}),player(102,1,1,{availability:{state:"uncertain"}})],
      [dates[2]]:[player(101,1),player(102,1)]}});
    const rows=(await loadThisWeekAdds(date,now)).rows;
    expect(rows.find(r=>r.playerId===101)).toMatchObject({total:8,forecastGames:2,games:2});
    expect(rows.find(r=>r.playerId===102)).toMatchObject({total:null,forecastGames:1,conditional:true});
  });
  it("all seven timed dates plus two ownership groups fit ten reads, max three in flight",async()=>{
    const games=dates.map((day,i)=>game(100+i,i,1,2,i===0?"2027-01-05T01:00:00Z":day+"T23:00:00Z"));
    getSchedule.mockResolvedValue(schedule(games));
    const f=fixture({players:Object.fromEntries(dates.map((day,i)=>[day,i===0?Array.from({length:501},(_,j)=>player(j+1000,1)):[player(1000,1)]]))});
    const r=await loadThisWeekAdds(date,now);
    expect(getSchedule).toHaveBeenCalledTimes(1);expect(f.fetcher).toHaveBeenCalledTimes(9);expect(f.peak()).toBeLessThanOrEqual(3);
    expect(r.rows.find(r=>r.playerId===1000)).toMatchObject({total:56,games:7,forecastGames:7});
  });

  it("TBD with a stand-in timestamp stays untimed; once OK with the same time it counts exactly once",async()=>{
    const standIn={...g3,gameScheduleState:"TBD",startTimeUTC:"2027-01-10T23:00:00Z"};
    getSchedule.mockResolvedValue(schedule([g1,g2,standIn,g4,g5,started,finished,ppd]));
    const players={ [dates[0]]:[player(101,1)], [dates[2]]:[player(101,1)], [dates[6]]:[player(101,1)] };
    const before=fixture({players});
    const first=await loadThisWeekAdds(date,now);
    expect(weekScheduleDays(schedule([g1,g2,standIn]),dates,season,now)[6]).toMatchObject({timed:[],untimed:[standIn],uncertain:false});
    expect(first.rows[0]).toMatchObject({games:2,forecastGames:2,untimed:1,total:16});
    expect(before.fetcher.mock.calls.some(([url])=>String(url).includes("date="+dates[6]))).toBe(false);
    clearClientFetchCache();clearThisWeekForecastCache();
    const timed={...standIn,gameScheduleState:"OK"};
    getSchedule.mockResolvedValue(schedule([g1,g2,timed,g4,g5,started,finished,ppd]));
    const after=fixture({players});
    const second=await loadThisWeekAdds(date,now);
    expect(second.rows[0]).toMatchObject({games:3,forecastGames:3,untimed:0,total:24});
    expect(after.fetcher.mock.calls.filter(([url])=>String(url).includes("date="+dates[6]))).toHaveLength(1);
  });

  it("Week must not populate the shared raw reader cache with synthetic goalie or unused markers",async()=>{
    const marker="SYNTHETIC-READER-GOALIE-MARKER";
    const f=fixture({players:{[dates[0]]:[player(101,1,1,{unused:marker}),player(999,1,999,{position:"G",player_name:marker})],[dates[2]]:[player(101,1)]}});
    const result=await loadThisWeekAdds(date,now);
    expect(result.rows.map(r=>r.playerId)).toEqual([101]);expect(result.rows[0]?.total).toBe(16);
    expect(JSON.stringify(result)).not.toContain(marker);
    const n=f.fetcher.mock.calls.length;
    // Inspect the warm cleaned result itself, with exact allowlist shape.
    const cleaned=await readThisWeekForecastRows(dates[0],season);
    expect(f.fetcher.mock.calls.length).toBe(n);
    expect(JSON.stringify(cleaned)).not.toContain(marker);
    expect(cleaned).toEqual([{player_id:101,player_name:"Fixture 101",position:"C",teamIdentity:{source:{id:1}},g:1,a:1,ppp:1,sog:5,hit:0,blk:4,availability:null}]);
    expect(f.fetcher.mock.calls.filter(([url])=>String(url).includes("ownership-snapshots")).every(([url])=>!String(url).includes("999"))).toBe(true);
    // A separate Tonight cache consumer must fetch a benign new fixture; Week did not seed raw storage.
    const benign=fixture({players:{[dates[0]]:[player(101,1)]}});
    await fetchCachedJson(`/api/v1/forge/players?date=${dates[0]}&horizon=1`,{ttlMs:60_000});
    expect(benign.fetcher.mock.calls.length).toBe(1);
  });

  it("private cleaned cache expires after 60 seconds; nested extras and goalie markers never survive",async()=>{
    const time=vi.spyOn(Date,"now").mockReturnValue(now);
    try {
      const marker="UNUSED-SYNTHETIC-MARKER";
      const f=fixture({players:{[dates[0]]:[player(101,1,1,{extra:marker,teamIdentity:{source:{id:1,extra:marker},canonical:{extra:marker}},availability:{state:"projected_lineup",game_id:11,expected_for_game:null,extra:marker}}),player(999,1,500,{position:"G",player_name:marker})]}});
      const cold=await readThisWeekForecastRows(dates[0],season);
      expect(cold).toEqual([{player_id:101,player_name:"Fixture 101",position:"C",teamIdentity:{source:{id:1}},g:1,a:1,ppp:1,sog:5,hit:0,blk:4,availability:{state:"projected_lineup",game_id:11,expected_for_game:null}}]);
      time.mockReturnValue(now+59_999);
      const warm=await readThisWeekForecastRows(dates[0],season);
      expect(warm).toEqual(cold);expect(f.fetcher).toHaveBeenCalledTimes(1);expect(JSON.stringify(warm)).not.toContain(marker);
      time.mockReturnValue(now+60_000);
      const next=fixture({players:{[dates[0]]:[player(102,1)]}});
      expect((await readThisWeekForecastRows(dates[0],season)).map(r=>r.player_id)).toEqual([102]);
      expect(next.fetcher).toHaveBeenCalledTimes(1);
    }finally{time.mockRestore();}
  });

  it("OVER counts as finished; an unrelated ended game cannot invalidate remaining projections",async()=>{
    const over={...finished,gameState:"OVER"};
    getSchedule.mockResolvedValue(schedule([g1,g2,g3,g4,g5,started,over,ppd]));
    fixture();
    const r=await loadThisWeekAdds(date,now);
    expect(r.failures).toEqual([]);
    expect(r.rows.find(x=>x.playerId===101)).toMatchObject({unclear:false,total:19,games:2});
    expect(r.rows.find(x=>x.playerId===107)).toMatchObject({unclear:false,total:19,games:2});
  });
  it.each([{gameState:"UNRECOGNIZED"},{gameState:undefined},{gameScheduleState:"UNRECOGNIZED"},{gameScheduleState:undefined}])("unknown game state only makes its own two teams unclear: %j",async(odd)=>{
    const unknown={...game(50,1,1,2,"2027-01-06T00:00:00Z"),...odd};
    const other=game(51,4,2,3,"2027-01-09T00:00:00Z");
    getSchedule.mockResolvedValue(schedule([g1,g2,g3,g4,g5,unknown,other]));
    fixture({players:{[dates[0]]:[player(101,1),player(102,2)],[dates[2]]:[player(101,1)],[dates[3]]:[player(107,9)],[dates[4]]:[player(102,2)],[dates[5]]:[player(107,9)]}});
    const r=await loadThisWeekAdds(date,now);
    expect(r.failures).toEqual([]);
    for(const id of [101,102])expect(r.rows.find(x=>x.playerId===id)).toMatchObject({unclear:true,total:null});
    expect(r.rows.find(x=>x.playerId===107)).toMatchObject({unclear:false,total:16,games:2});
  });
  it("rounds summed totals to the same two decimals as Tonight before tie comparison",async()=>{
    const third=game(52,6,1,4,"2027-01-10T23:00:00Z");
    getSchedule.mockResolvedValue(schedule([g1,g2,third]));
    const p=(id:number,ppp:number)=>player(id,1,0,{a:0,ppp,sog:0,hit:0,blk:0});
    fixture({players:{[dates[0]]:[p(101,.1),p(102,.3)],[dates[2]]:[p(101,.2),p(102,.2)],[dates[6]]:[p(101,.3),p(102,.1)]}});
    const r=await loadThisWeekAdds(date,now);
    expect(r.rows.find(x=>x.playerId===101)?.total).toBe(.6);
    expect(r.rows.find(x=>x.playerId===102)?.total).toBe(.6);
  });

});
