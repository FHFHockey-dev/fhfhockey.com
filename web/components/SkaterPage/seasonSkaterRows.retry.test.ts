import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSeasonSkaterRows } from "./seasonSkaterRows";

const season=20262027;
const date=(day:number)=>`2026-10-${String(day).padStart(2,"0")}`;
const row=(day:number, id:number, points=0)=>({player_id:id,date:date(day),season_id:season,games_played:1,points});
type Reply={data:unknown[]|null,count:number|null,error:unknown,status?:number};
type Request={day:number,after:number,call:number,signal?:AbortSignal};
const ok=(rows:unknown[],count=rows.length):Reply=>({data:rows,count,error:null,status:200});
const timeout=():Reply=>({data:null,count:null,error:{code:"57014",message:"canceling statement due to statement timeout"},status:500});
function source(days:number, handle:(r:Request)=>Reply|Promise<Reply>) {
  const requests:Request[]=[];const calls=new Map<number,number>();
  let active=0,maxActive=0,aborted=0;
  const client={from(){let isBounds=false;let first=true;let day=0;let after=0;let signal:AbortSignal|undefined;
    const q:any={
      select(select:string){isBounds=select==="date";return q;},eq(k:string,v:unknown){if(k==="date")day=Number(String(v).slice(-2));return q;},
      gt(k:string,v:number){if(k==="player_id")after=v;return q;},gte(){return q;},lte(){return q;},
      order(k:string,o:{ascending:boolean}){if(k==="date")first=o.ascending;return q;},limit(){return q;},abortSignal(next:AbortSignal){signal=next;return q;},
      then(resolve:(x:Reply)=>unknown,reject:(e:unknown)=>unknown){
        if(isBounds)return Promise.resolve(ok([{date:date(first?1:days)}])).then(resolve,reject);
        const call=(calls.get(day)??0)+1;calls.set(day,call);
        const request={day,after,call,signal};requests.push(request);active++;maxActive=Math.max(maxActive,active);
        return new Promise<Reply>((done,fail)=>{
          const abort=()=>{aborted++;fail(new DOMException("Cancelled","AbortError"));};
          if(signal?.aborted){abort();return;}
          signal?.addEventListener("abort",abort,{once:true});
          Promise.resolve().then(()=>handle(request)).then(done,fail).finally(()=>signal?.removeEventListener("abort",abort));
        }).finally(()=>{active--;}).then(resolve,reject);
      }
    };
    return q;
  }};
  return {client,requests,calls,maxActive:()=>maxActive,aborted:()=>aborted};
}

beforeEach(()=>vi.useFakeTimers());
afterEach(()=>vi.useRealTimers());
const tick=(ms=0)=>vi.advanceTimersByTimeAsync(ms);
const outcome=<T,>(p:Promise<T>)=>p.then(value=>({value,error:null}),error=>({value:null,error}));

describe("bounded one-day retry",()=>{
  it("waits about one second after 57014, then returns the complete day",async()=>{
    const s=source(1,r=>r.call===1?timeout():ok([row(1,1,8)]));
    const result=outcome(fetchSeasonSkaterRows(s.client,season));
    await tick();
    expect(s.requests).toHaveLength(1);
    await tick(999);
    expect(s.requests).toHaveLength(1);
    await tick(1);
    expect(s.requests).toHaveLength(2);
    expect(await result).toEqual({value:[row(1,1,8)],error:null});
  });
  it("twice 57014 fails after exactly two attempts, no third",async()=>{
    const s=source(1,()=>timeout());const result=outcome(fetchSeasonSkaterRows(s.client,season));
    await tick(1000);expect((await result).error).toBeTruthy();expect(s.requests).toHaveLength(2);
  });
  it.each(["network-response","network-throw","http503","http408"])("retries the eligible %s exactly once",async kind=>{
    const s=source(1,r=>{
      if(r.call>1)return ok([row(1,1)]);
      if(kind==="network-throw")throw new TypeError("Failed to fetch");
      if(kind==="network-response")return {data:null,count:null,error:{code:"",message:"TypeError: Failed to fetch"},status:0};
      return {data:null,count:null,error:{message:"synthetic temporary response"},status:kind==="http503"?503:408};
    });
    const result=outcome(fetchSeasonSkaterRows(s.client,season));await tick(1000);
    expect((await result).error).toBeNull();expect(s.requests).toHaveLength(2);
  });
  it.each(["count-drift","wrong-date","duplicate","bad-request","rate-limit","permission","abort","error-plus-data"])("does not retry %s",async kind=>{
    const s=source(1,()=>{
      if(kind==="count-drift")return ok([row(1,1)],2);
      if(kind==="wrong-date")return ok([row(2,1)]);
      if(kind==="duplicate")return ok([row(1,1),row(1,1)]);
      if(kind==="abort")throw new DOMException("Cancelled","AbortError");
      if(kind==="error-plus-data")return {...timeout(),data:[row(1,1)]};
      return {data:null,count:null,error:{message:"synthetic permanent"},status:kind==="bad-request"?400:kind==="rate-limit"?429:403};
    });
    const result=outcome(fetchSeasonSkaterRows(s.client,season));await tick(3000);
    expect((await result).error).toBeTruthy();expect(s.requests).toHaveLength(1);
  });
  it("allows three distinct days to retry and never exceeds four active day requests",async()=>{
    const s=source(6,r=>r.day<=3&&r.call===1?timeout():ok([row(r.day,r.day)]));
    const result=outcome(fetchSeasonSkaterRows(s.client,season));await tick(1000);
    expect((await result).value).toEqual(Array.from({length:6},(_,i)=>row(i+1,i+1)));
    expect(s.requests).toHaveLength(9);expect(s.maxActive()).toBeLessThanOrEqual(4);
    expect([1,2,3].map(day=>s.calls.get(day))).toEqual([2,2,2]);
  });
  it("the fourth distinct retry demand stops the load and cancels waiting retries",async()=>{
    const s=source(8,()=>timeout());const result=outcome(fetchSeasonSkaterRows(s.client,season));
    await tick(3000);expect((await result).error).toBeTruthy();
    expect(s.requests).toHaveLength(4);expect(s.requests.every(r=>r.call===1)).toBe(true);
  });
  it("a continuation timeout restarts the entire day and never mixes its first-attempt rows",async()=>{
    const a=Array.from({length:900},(_,i)=>row(1,i+1,1));
    const b=Array.from({length:900},(_,i)=>row(1,i+1,2));
    const s=source(1,r=>r.call===1?ok(a,901):r.call===2?timeout():r.call===3?ok(b,901):ok([row(1,901,3)]));
    const progress:number[]=[];
    const result=outcome(fetchSeasonSkaterRows(s.client,season,{onProgress:p=>progress.push(p.daysDone)}));await tick(1000);
    expect((await result).value).toEqual([...b,row(1,901,3)]);
    expect(s.requests.map(r=>r.after)).toEqual([0,900,0,900]);expect(progress).toEqual([0,1]);
  });
  it("abort during backoff stops before second request and never publishes a partial day",async()=>{
    const controller=new AbortController(),s=source(1,()=>timeout());
    const result=outcome(fetchSeasonSkaterRows(s.client,season,{signal:controller.signal} as any));
    await tick(500);expect(s.requests[0].signal).toBeDefined();controller.abort();await tick(1000);
    expect((await result).error).toBeTruthy();expect(s.requests).toHaveLength(1);
  });
  it("permanent failure aborts outstanding in-flight day requests",async()=>{
    const s=source(5,r=>r.day===1?ok([],1):new Promise(()=>{}));
    const result=outcome(fetchSeasonSkaterRows(s.client,season));await tick();
    expect(s.aborted()).toBe(3);expect((await result).error).toBeTruthy();
    expect(s.requests).toHaveLength(4);
  });
});
