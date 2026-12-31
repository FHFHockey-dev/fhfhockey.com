import { describe, expect, it, vi } from "vitest";
import { runRoleWorker, type RoleObservation } from "./skaterRoleObservation";
import { attachRoleObservations, observationText } from "./skaterRoleObservationRead";
import type { PlayerMatrixResponse } from "./playerMatrix";

const date = "2026-10-19";
const token = "2026-10-20T03:01:02.123456Z";

function sample(changes: Partial<RoleObservation> = {}): RoleObservation {
  return {
    skater:901, team:41, win:"last10", games:Array.from({length:10},(_,i)=>String(i+1)),
    played:10, known:10, votes:9, seconds:900, slot:"L1", ...changes,
  };
}

describe("team games at the published cutoff", () => {
  it.each([
    [10,10,9,"first line in 9 of 10 · steady"],
    [10,10,8,"first line in 8 of 10 · steady"],
    [10,10,7,"first line in 7 of 10 · mixed"],
    [10,10,4,"first line in 4 of 10 · mixed"],
    [5,5,5,"played 5, first line in all 5"],
    [8,6,6,"played 8, line known in 6, first line in all 6"],
    [6,6,5,"played 6, first line in 5"],
    [8,6,5,"played 8, line known in 6, first line in 5"],
    [7,7,7,"played 7, first line in 7 · steady"],
    [10,10,10,"first line in 10 of 10 · steady"],
    [8,7,6,"played 8, line known in 7, first line in 6 · steady"],
    [10,5,3,"played 10, line known in 5, first line in 3 · mixed"],
    [4,4,4,"played 4, first line in all 4"],
  ] as const)("describes played %i, known %i, votes %i", (played,known,votes,words) => {
    expect(observationText(sample({played,known,votes}))).toBe("Last 10 team games: "+words);
  });
  it("counts without a verdict at three of five, including a short opener", () => {
    for (const size of [3,4,5]) {
      const games=sample().games.slice(0,size);
      expect(observationText(sample({win:"last5",games,played:3,known:3,votes:3})))
        .toBe("Last "+size+" team games: played 3, first line in all 3");
    }
  });
  it.each([{known:3,votes:3},{votes:3},{played:9},{known:8},{seconds:299},
    {slot:null},{slot:"PP1"},{games:Array(10).fill("1")},{played:11},{played:1.1}])("hides invalid or weak evidence %j", changes => {
    expect(observationText(sample(changes))).toBeNull();
  });
  it("counts all season team games including games before a call-up", () => {
    expect(observationText(sample({win:"season",played:5,known:5,votes:5,slot:"P1",seconds:300})))
      .toBe("Season, 10 team games: played 5, first pair in all 5");
  });
  it("defaults off and passes only the rank date to the independent job",async()=>{
    const rpc=vi.fn().mockResolvedValue({data:11,error:null});
    expect(await runRoleWorker(date,{rpc})).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    expect(await runRoleWorker(date,{rpc},true)).toBe(11);
    expect(rpc).toHaveBeenCalledWith("store_skater_role_observation",{p_date:date});
    await expect(runRoleWorker("2025-10-01",{rpc},true)).rejects.toThrow();
    rpc.mockResolvedValueOnce({data:null,error:"unmatched"});
    await expect(runRoleWorker(date,{rpc},true)).rejects.toThrow();
  });
});

function page(): PlayerMatrixResponse {
  return {success:true,request:{entity:"skaters",season:20262027,strength:"5v5",deployment:"all",window:"last10"},
    meta:{snapshotDate:date,editionDate:date,rankingSource:"entity_metric_rankings",sourceTable:"entity_metric_rankings"},
    rows:[{entity:{id:901},team:{id:41},sort:{rank:2}}]} as unknown as PlayerMatrixResponse;
}
describe("matched observation on a served skater page",()=>{
  const item={...sample({votes:7,slot:"L2"}),token, date, batch:1};
  it("augments only matching identities, never mutates a cached ranked response and revalidates on every read",async()=>{
    const old=page(),read=vi.fn().mockResolvedValueOnce([item]).mockResolvedValueOnce([]);
    const shown=await attachRoleObservations(old,read,true);
    expect(shown.meta.roleObservations?.lines).toEqual([{skater:901,team:41,text:"Last 10 team games: second line in 7 of 10 · mixed"}]);
    expect(shown.rows).toBe(old.rows);
    expect(shown.meta.roleObservations?.date).toBe(date);
    expect(shown.rows[0].sort).toBe(old.rows[0].sort);
    expect(await attachRoleObservations(old,read,true)).toBe(old);
    expect(old.rows[0]).not.toHaveProperty("roleObservation");
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("makes one bounded lookup for up to 50 listed skaters plus the off-page selection; both side readers reuse it", async () => {
    const p=page(), read=vi.fn().mockResolvedValue([item,{...item,skater:999,team:55}]);
    p.rows=Array.from({length:50},(_,i)=>({...p.rows[0],entity:{...p.rows[0].entity,id:901+i}}));
    p.request.selectedPlayerId=999;
    const shown=await attachRoleObservations(p,read,true);
    expect(read.mock.calls[0][0].p_subjects).toHaveLength(51);
    expect(read.mock.calls[0][0].p_subjects.at(-1)).toEqual({skater:999,team:null});
    expect(shown.meta.roleObservations?.lines).toHaveLength(2);
    await attachRoleObservations({...p,request:{...p.request,pageForSelected:true}},read,true);
    await attachRoleObservations(p,read,true,new Set([901,999]));
    expect(read).toHaveBeenCalledTimes(1);
    await attachRoleObservations({...p,rows:[...p.rows,p.rows[0]]},read,true);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each(["all","ev","pp","pk","cross_season","PP1","PK1","fallback","wrong_date","other_season","disabled"])("omits unsupported or disabled %s",async mode=>{
    const p=page(),read=vi.fn(); if(["all","ev","pp","pk"].includes(mode)) Object.assign(p.request,{strength:mode});
    if(mode==="cross_season")p.request.windowScope="cross_season";
    if(["PP1","PK1"].includes(mode)) Object.assign(p.request,{deployment:mode});
    if(mode==="fallback")p.meta.rankingSource="fallback_rolling_player_game_metrics";
    if(mode==="wrong_date")p.meta.snapshotDate="2026-10-20";
    if(mode==="other_season")p.request.season=20252026;
    expect(await attachRoleObservations(p,read,mode!=="disabled")).toBe(p);
    expect(read).not.toHaveBeenCalled();
  });
  it("withholds ambiguous, wrong-team, wrong-window or failed role results",async()=>{
    for(const result of [[item,item],[{...item,team:44}],[{...item,win:"last5"}],[{...item,token:null}],[{...item,date:"2026-10-20"}],[{...item,batch:null}],[]]){
      const p=page();expect(await attachRoleObservations(p,async()=>result,true)).toBe(p);
    }
    const p=page();expect(await attachRoleObservations(p,async()=>{throw Error("withheld")},true)).toBe(p);
  });
});

describe("optional role read deadline", () => {
  it.each(["fulfill", "reject"] as const)("returns original page by 1 second and discards late %s", async (outcome) => {
    vi.useFakeTimers();
    try {
      const p = page();
      let finish!: (value: unknown) => void;
      let fail!: (reason: unknown) => void;
      const late = new Promise<unknown>((resolve, reject) => { finish = resolve; fail = reject; });
      const read = vi.fn(() => late);
      let settled = false;
      let answer: PlayerMatrixResponse | undefined;
      const result = attachRoleObservations(p, read, true).then(value => { settled = true; answer = value; return value; });
      await vi.advanceTimersByTimeAsync(999);
      const beforeDeadline = settled;
      await vi.advanceTimersByTimeAsync(1);
      const atDeadline = settled;
      const atAnswer = answer;
      if (outcome === "fulfill") finish([{...sample(), token, date, batch:1}]);
      else fail(new Error("late database refusal"));
      await result;
      // No additional timer/rejection can mutate the page or become unhandled.
      await vi.advanceTimersByTimeAsync(1);
      expect(beforeDeadline).toBe(false);
      expect(atDeadline).toBe(true);
      expect(atAnswer).toBe(p);
      expect(answer).toBe(p);
      expect(p.meta.roleObservations).toBeUndefined();
      expect(read).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("clears the timer on fast success, rejection and synchronous throw", async () => {
    vi.useFakeTimers();
    try {
      const p = page();
      const item = {...sample(),token,date,batch:1};
      const show = await attachRoleObservations(p,async()=>[item],true);
      expect(show.meta.roleObservations?.lines).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(await attachRoleObservations(p,async()=>{throw Error("fast refusal")},true)).toBe(p);
      expect(vi.getTimerCount()).toBe(0);
      expect(await attachRoleObservations(p,()=>{throw Error("sync refusal")},true)).toBe(p);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});
