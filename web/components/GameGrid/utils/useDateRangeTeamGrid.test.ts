import { describe, expect, it } from "vitest";

import type { GameData } from "lib/NHL/types";
import { dateRangeTiming, summarizeTeamDateRange } from "./useDateRangeTeamGrid";

const game = (id: number, homeId: number, awayId: number, extra: Partial<GameData> = {}): GameData => ({
  id, season: 20252026, gameType: 2, homeTeam: { id: homeId }, awayTeam: { id: awayId }, ...extra
} as GameData);

describe("date-range grid counts (BC W1-12 A; DateRangeTeamGrid)", () => {
  const dates = ["2026-02-01", "2026-02-02", "2026-02-03", "2026-02-04"];
  const meta = Object.fromEntries(dates.map((d) => [d, { regularSeasonGames: 6 }]));

  it("does not count a postponed game toward back-to-backs, home/away or off-nights", () => {
    const counts = summarizeTeamDateRange(dates, {
      "2026-02-01": game(2025020001, 1, 2),
      "2026-02-02": game(2025020002, 1, 3, { gameScheduleState: "PPD" }),
      "2026-02-04": game(2025020004, 4, 1),
    }, meta, new Set([1]));
    expect(counts).toEqual({ off: 2, b2b: 0, home: 1, away: 1 });
  });

  it("does not count cancelled or playoff games", () => {
    const counts = summarizeTeamDateRange(dates, {
      "2026-02-01": game(2025020001, 1, 2),
      "2026-02-02": game(2025030111, 1, 3, { gameType: 3 }),
      "2026-02-03": game(2025020003, 1, 5, { gameState: "CNCL" }),
    }, meta, new Set([1]));
    expect(counts).toEqual({ off: 1, b2b: 0, home: 1, away: 0 });
  });
});

// The custom grid uses its own date-range opportunity totals, not TeamDetails.
// P53 CW216: new rule excludes an explicitly future untimed replacement from any total.
describe("P53 CW216 custom-window count boundary", () => {
  it.each([false, true])("counts only proven timed future opportunities, input reversed=%s", reverse => {
    const dates = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13"];
    const meta = Object.fromEntries(dates.map(d => [d, { regularSeasonGames: 6 }]));
    const paused = { ...game(20, 1, 2, { season: 20262027, gameScheduleState: "PPD" }), gameDate: dates[0], gameState: "POSTPONED" };
    const confirmed = { ...game(21, 1, 3, { season: 20262027 }), gameDate: dates[3], gameState: "FUT", startTimeUTC: "2026-10-08T23:00:00Z" };
    const pending = { ...game(20, 1, 2, { season: 20262027 }), gameDate: dates[6], gameState: "FUT" };
    const replacement = (timed: boolean) => ({ ...pending, ...(timed ? { startTimeUTC: "2026-10-11T23:00:00Z" } : {}) });
    const schedule = (timed: boolean): Record<string, GameData> => Object.fromEntries(reverse
      ? [[dates[6], replacement(timed)], [dates[3], confirmed], [dates[0], paused]]
      : [[dates[0], paused], [dates[3], confirmed], [dates[6], replacement(timed)]]);
    expect.soft(summarizeTeamDateRange(dates, schedule(false), meta, new Set([1]))).toEqual({ off: 1, b2b: 0, home: 1, away: 0 });
    expect.soft(summarizeTeamDateRange(dates, schedule(true), meta, new Set([1]))).toEqual({ off: 2, b2b: 0, home: 2, away: 0 });
    expect(dateRangeTiming(dates, schedule(false)).untimed).toBe(1);
    expect(dateRangeTiming(dates, schedule(false)).visible[dates[0]].gameScheduleState).toBe("PPD");
    expect(dateRangeTiming(dates, schedule(true)).untimed).toBe(0);
    expect(dateRangeTiming(dates, schedule(true)).visible[dates[0]]).toBeUndefined();
  });
});

it("P53 CW216 keeps completed games and the eight/nine off-night threshold unchanged", () => {
  const dates = ["2026-10-05", "2026-10-06", "2026-10-07"];
  const games = {
    [dates[0]]: { ...game(25, 1, 2), gameDate: dates[0], gameState: "OFF" },
    [dates[1]]: { ...game(26, 1, 3), gameDate: dates[1], gameState: "FINAL" },
    [dates[2]]: { ...game(27, 1, 4), gameDate: dates[2], gameState: "FUT" },
  };
  expect(summarizeTeamDateRange(dates, games, { [dates[0]]: { regularSeasonGames: 8 }, [dates[1]]: { regularSeasonGames: 9 } }, new Set([1])))
    .toEqual({ off: 1, b2b: 1, home: 2, away: 0 });
  expect(dateRangeTiming(dates, games).untimed).toBe(1);
});

it("P53 CW216 keeps a dated in-progress game without a timestamp separate, but counts a dated final", () => {
  const dates = ["2026-10-05", "2026-10-06"];
  const games = {
    [dates[0]]: { ...game(31, 1, 2), gameDate: dates[0], gameState: "LIVE" },
    [dates[1]]: { ...game(32, 1, 3), gameDate: dates[1], gameState: "OFF" },
  };
  expect(summarizeTeamDateRange(dates, games, {}, new Set([1]))).toEqual({ off: 1, b2b: 0, home: 1, away: 0 });
  expect(dateRangeTiming(dates, games).untimed).toBe(1);
});

describe("P53 R2 stale timed copy is not the custom-range replacement", () => {
  it.each([false,true])("keeps original date and separate no-time count, insertion reversed=%s", reverse=>{
    const dates = ["2026-10-05","2026-10-06","2026-10-07","2026-10-08","2026-10-09","2026-10-10","2026-10-11","2026-10-12","2026-10-13"];
    const create=(id:number,day:string,gameState:string,startTimeUTC?:string)=>({...game(id,1,2,{season:20262027,gameState,gameScheduleState:gameState==="POSTPONED"?"PPD":"OK"}),gameDate:day,startTimeUTC});
    const paused=create(2,dates[0],"POSTPONED");
    const stale=create(2,dates[1],"FUT",dates[1]+"T23:00:00Z");
    const confirmed=create(1,dates[3],"FUT",dates[3]+"T23:00:00Z");
    const replacement=(timed:boolean)=>create(2,dates[6],"FUT",timed?dates[6]+"T23:00:00Z":undefined);
    const schedule=(timed:boolean)=>{const entries=[[dates[0],paused],[dates[1],stale],[dates[3],confirmed],[dates[6],replacement(timed)]] as const;return Object.fromEntries(reverse?[...entries].reverse():entries);};
    const meta=Object.fromEntries(dates.map(d=>[d,{regularSeasonGames:6}]));
    // Pin a historic synthetic clock for the stale-copy proof, independent of the wall clock.
    const asOf=Date.parse("2026-10-07T16:00:00Z");
    const before=dateRangeTiming(dates,schedule(false),asOf);
    expect.soft(before.untimed).toBe(1);
    expect.soft(before.visible[dates[0]]?.gameScheduleState).toBe("PPD");
    expect.soft(before.visible[dates[1]]).toBeUndefined();
    expect.soft(before.visible[dates[6]]?.gameDate).toBe(dates[6]);
    expect.soft(summarizeTeamDateRange(dates,schedule(false),meta,new Set([1]),asOf)).toEqual({off:1,b2b:0,home:1,away:0});
    const after=dateRangeTiming(dates,schedule(true),asOf);
    expect.soft(after.untimed).toBe(0);
    expect.soft(after.visible[dates[0]]).toBeUndefined();
    expect.soft(after.visible[dates[1]]).toBeUndefined();
    expect.soft(after.visible[dates[6]]?.startTimeUTC).toBe(dates[6]+"T23:00:00Z");
    expect.soft(summarizeTeamDateRange(dates,schedule(true),meta,new Set([1]),asOf)).toEqual({off:2,b2b:0,home:2,away:0});
  });
});

it("P53 R2 custom still-future earlier copy and later date remain unresolved, no invented total",()=>{
  const dates=["2026-10-05","2026-10-06","2026-10-07","2026-10-08","2026-10-09","2026-10-10","2026-10-11"];
  const paused={...game(2,1,2,{season:20262027,gameState:"POSTPONED",gameScheduleState:"PPD"}),gameDate:dates[0]};
  const older={...game(2,1,2,{season:20262027,gameState:"FUT"}),gameDate:dates[3],startTimeUTC:dates[3]+"T23:00:00Z"};
  const later={...game(2,1,2,{season:20262027,gameState:"FUT"}),gameDate:dates[6]};
  const asOf=Date.parse("2026-10-07T16:00:00Z"), afterOlder=Date.parse("2026-10-09T16:00:00Z");
  const before={[dates[0]]:paused,[dates[3]]:older,[dates[6]]:later};
  const timed={...before,[dates[6]]:{...later,startTimeUTC:dates[6]+"T23:00:00Z"}};
  expect(dateRangeTiming(dates,before,asOf).visible[dates[0]].gameScheduleState).toBe("PPD");
  expect(summarizeTeamDateRange(dates,before,{},new Set([1]),asOf)).toEqual({off:0,b2b:0,home:0,away:0});
  expect(summarizeTeamDateRange(dates,timed,{},new Set([1]),asOf)).toEqual({off:0,b2b:0,home:0,away:0});
  expect(dateRangeTiming(dates,timed,afterOlder).visible[dates[0]]).toBeUndefined();
  expect(summarizeTeamDateRange(dates,timed,{},new Set([1]),afterOlder)).toEqual({off:1,b2b:0,home:1,away:0});
});

describe("P53 R3 custom date range timing",()=>{
  const dates=["2026-10-05","2026-10-06","2026-10-07","2026-10-08","2026-10-09","2026-10-10","2026-10-11"];
  const asOf=Date.parse("2026-10-07T16:00:00Z");
  const create=(id:number,day:string,gameState:string,gameScheduleState:string,startTimeUTC?:string,gameType=2)=>({...game(id,1,2,{season:20262027,gameState,gameScheduleState,gameType}),gameDate:day,startTimeUTC});
  it.each([undefined,dates[6]+"T23:00:00Z"])("TBD with start %s excludes the pending replacement from custom totals",start=>{
    const g={[dates[0]]:create(2,dates[0],"POSTPONED","PPD"),[dates[3]]:create(1,dates[3],"FUT","OK",dates[3]+"T23:00:00Z"),[dates[6]]:create(2,dates[6],"FUT","TBD",start)};
    const timing=dateRangeTiming(dates,g,asOf);
    expect.soft(timing.untimed).toBe(1);
    expect.soft(timing.visible[dates[0]]?.gameScheduleState).toBe("PPD");
    expect.soft(timing.visible[dates[6]]?.startTimeUTC).toBeUndefined();
    expect.soft(summarizeTeamDateRange(dates,g,{},new Set([1]),asOf)).toEqual({off:1,b2b:0,home:1,away:0});
    const timed={...g,[dates[6]]:create(2,dates[6],"FUT","OK",dates[6]+"T23:00:00Z")};
    expect.soft(dateRangeTiming(dates,timed,asOf).untimed).toBe(0);
    expect.soft(dateRangeTiming(dates,timed,asOf).visible[dates[0]]).toBeUndefined();
    expect.soft(summarizeTeamDateRange(dates,timed,{},new Set([1]),asOf)).toEqual({off:2,b2b:0,home:2,away:0});
  });
  it.each(["PPD","CNCL"])("a later inactive %s supersedes the elapsed earlier FUT",state=>{
    const g={[dates[1]]:create(2,dates[1],"FUT","OK",dates[1]+"T23:00:00Z"),[dates[5]]:create(2,dates[5],"FUT",state)};
    expect.soft(dateRangeTiming(dates,g,asOf).visible[dates[1]]).toBeUndefined();
    expect.soft(dateRangeTiming(dates,g,asOf).visible[dates[5]]?.gameScheduleState).toBe(state);
    expect.soft(summarizeTeamDateRange(dates,g,{},new Set([1]),asOf)).toEqual({off:0,b2b:0,home:0,away:0});
  });
  it("keeps non-regular postponed cells visible, not in regular-season totals",()=>{
    const g={[dates[1]]:create(2,dates[1],"POSTPONED","PPD",undefined,3),[dates[3]]:create(3,dates[3],"POSTPONED","PPD",undefined,1)};
    expect.soft(dateRangeTiming(dates,g,asOf).visible[dates[1]]?.gameType).toBe(3);
    expect.soft(dateRangeTiming(dates,g,asOf).visible[dates[3]]?.gameType).toBe(1);
    expect.soft(summarizeTeamDateRange(dates,g,{},new Set([1]),asOf)).toEqual({off:0,b2b:0,home:0,away:0});
  });
});

it.each(["PPD","CNCL"])("P53 R5 custom later inactive %s preserves a prior open timed date",state=>{
  const dates=["2026-10-05","2026-10-06"];
  const old={...game(2,1,2,{season:20262027,gameState:"FUT",gameScheduleState:"OK"}),gameDate:dates[0],startTimeUTC:dates[0]+"T23:00:00Z"};
  const later={...game(2,1,2,{season:20262027,gameState:"FUT",gameScheduleState:state}),gameDate:dates[1]};
  const g={[dates[0]]:old,[dates[1]]:later};
  const asOf=Date.parse("2026-10-05T12:00:00Z");
  expect(dateRangeTiming(dates,g,asOf).visible[dates[0]]?.gameScheduleState).toBe("OK");
  expect(dateRangeTiming(dates,g,asOf).visible[dates[1]]?.gameScheduleState).toBe(state==="CNCL"?"CNCL":undefined);
  expect(summarizeTeamDateRange(dates,g,{},new Set([1]),asOf)).toEqual({off:1,b2b:0,home:1,away:0});
});

describe("P53 R4 custom same-date copies use the most cautious state",()=>{
  it.each(["TBD","PPD","CNCL"].flatMap(state=>[false,true].map(reverse=>[state,reverse] as const)))(
    "same date %s overrides timed OK, slots reversed=%s",(state,reverse)=>{
      const dates=["2026-10-05","2026-10-06","2026-10-07","2026-10-08","2026-10-09","2026-10-10","2026-10-11"];
      const make=(id:number,date:string,st:string)=>({...game(id,1,2,{season:20262027,gameState:"FUT",gameScheduleState:st}),gameDate:date,startTimeUTC:date+"T23:00:00Z"});
      const ok=make(2,dates[6],"OK"), cautious=make(2,dates[6],state);
      const schedule=(conflict:boolean)=>({[dates[0]]:make(2,dates[0],"PPD"),[dates[3]]:make(1,dates[3],"OK"),
        [dates[5]]:!reverse&&conflict?cautious:ok,[dates[6]]:reverse&&conflict?cautious:ok});
      const asOf=Date.parse("2026-10-07T16:00:00Z");
      const before=dateRangeTiming(dates,schedule(true),asOf);
      expect.soft(before.untimed).toBe(state==="TBD"?1:0);
      expect.soft(before.visible[dates[0]]?.gameScheduleState).toBe("PPD");
      expect.soft(before.visible[dates[6]]?.gameScheduleState).toBe(state);
      expect.soft(before.countable[dates[6]]).toBeUndefined();
      expect.soft(summarizeTeamDateRange(dates,schedule(true),{},new Set([1]),asOf)).toEqual({off:1,b2b:0,home:1,away:0});
      const after=dateRangeTiming(dates,schedule(false),asOf);
      expect.soft(after.untimed).toBe(0);
      expect.soft(after.visible[dates[0]]).toBeUndefined();
      expect.soft(summarizeTeamDateRange(dates,schedule(false),{},new Set([1]),asOf)).toEqual({off:2,b2b:0,home:2,away:0});
    });
});

describe("P53 R5 custom moved up to a real earlier game",()=>{
  it.each([false,true].flatMap(played=>[false,true].map(reverse=>[played,reverse] as const)))(
    "Saturday to Thursday, played=%s, insertion reversed=%s",(played,reverse)=>{
      const dates=["2026-10-05","2026-10-06","2026-10-07","2026-10-08","2026-10-09","2026-10-10","2026-10-11"];
      const make=(id:number,date:string,state:string,ss:string)=>({...game(id,1,2,{season:20262027,gameState:state,gameScheduleState:ss}),gameDate:date,startTimeUTC:date+"T23:00:00Z"});
      const slots=[[dates[3],make(2,dates[3],played?"FINAL":"FUT","OK")],[dates[5],make(2,dates[5],"POSTPONED","PPD")],[dates[6],make(3,dates[6],"FUT","OK")]] as const;
      const schedule=Object.fromEntries(reverse?[...slots].reverse():slots);
      const asOf=Date.parse(played?"2026-10-09T16:00:00Z":"2026-10-07T16:00:00Z");
      const timing=dateRangeTiming(dates,schedule,asOf);
      expect.soft(timing.visible[dates[3]]?.gameScheduleState).toBe("OK");
      expect.soft(timing.visible[dates[5]]).toBeUndefined();
      expect.soft(timing.countable[dates[3]]?.id).toBe(2);
      expect.soft(timing.countable[dates[6]]?.id).toBe(3);
      expect.soft(timing.untimed).toBe(0);
      expect.soft(summarizeTeamDateRange(dates,schedule,{},new Set([1]),asOf)).toEqual({off:2,b2b:0,home:2,away:0});
    });
});
