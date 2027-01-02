import { describe, expect, it } from "vitest";
import { fetchSeasonSkaterRows, SKATER_DAY_PAGE_SIZE } from "./seasonSkaterRows";

const season = 20262027;
type Row = {player_id:number;date:string;season_id:number;games_played:number;points:number};
const row = (date:string, id:number, points=0):Row=>({date,player_id:id,season_id:season,games_played:1,points});
type Reply = {data:Row[]|Array<{date:string}>|null;count:number|null;error:unknown};
type Request = {projection:string;date?:string;after:number;limit:number;ascending:boolean;count:boolean;calls:string[]};
function fake(rows:Row[], alter?:(request:Request,reply:Reply)=>Reply, delays=false) {
  const requests:Request[]=[];
  let active=0,maxActive=0;
  const client={from(table:string) {
    expect(table).toBe("wgo_skater_stats");
    let selected=rows.slice();
    const request:Request={projection:"",after:0,limit:0,ascending:true,count:false,calls:[]};
    const q:any={
      select(projection:string,options?:{count:string}) {request.projection=projection;request.count=options?.count==="exact";return q;},
      eq(column:string,value:unknown) {request.calls.push("eq:"+column); if(column==="date")request.date=String(value); selected=selected.filter(r=>r[column as keyof Row]===value);return q;},
      gt(column:string,value:number) {request.calls.push("gt:"+column);if(column==="player_id")request.after=value;selected=selected.filter(r=>Number(r[column as keyof Row])>value);return q;},
      gte(column:string,value:string) {request.calls.push("gte:"+column);selected=selected.filter(r=>String(r[column as keyof Row])>=value);return q;},
      lte(column:string,value:string) {request.calls.push("lte:"+column);selected=selected.filter(r=>String(r[column as keyof Row])<=value);return q;},
      order(column:string,{ascending}:{ascending:boolean}) {request.ascending=ascending;selected.sort((a,b)=>column==="date"?(ascending?1:-1)*a.date.localeCompare(b.date):(ascending?1:-1)*(a.player_id-b.player_id));return q;},
      limit(limit:number) {request.limit=limit;return q;},
      then(resolve:(value:Reply)=>unknown) {
        requests.push({...request,calls:[...request.calls]});active++;maxActive=Math.max(maxActive,active);
        const data=selected.slice(0,request.limit).map(r=>request.projection==="date"?{date:r.date}:r);
        const reply:Reply={data,count:request.count?selected.length:null,error:null};
        const delay=delays&&request.date? (10-Number(request.date.slice(-2))%10)*2 : 0;
        return new Promise<Reply>(done=>setTimeout(()=>{active--;done(alter?alter(request,reply):reply);},delay)).then(resolve);
      }
    };
    return q;
  }};
  return {client,requests,maxActive:()=>maxActive};
}
describe("complete date-bounded skater reader",()=>{
  it("discovers stored date bounds, includes empty dates, retains every sorted raw row, and issues at most four daily requests",async()=>{
    const rows=[row("2026-10-12",5,4),row("2026-10-07",3,2),row("2026-10-09",8,1),
      ...Array.from({length:901},(_,i)=>row("2026-10-11",100+i,i%3)),row("2026-10-07",2,1),row("2026-10-10",7,0)];
    const {client,requests,maxActive}=fake(rows,undefined,true);
    const progress:Array<[number,number]>=[];
    const result=await fetchSeasonSkaterRows(client,season,{onProgress:p=>progress.push([p.daysDone,p.totalDays])});
    expect(result).toEqual(rows.slice().sort((a,b)=>a.date.localeCompare(b.date)||a.player_id-b.player_id));
    expect(progress).toEqual(Array.from({length:7},(_,i)=>[i,6]));
    expect(maxActive()).toBe(4);
    expect(requests.slice(0,2).map(r=>[r.projection,r.ascending,r.limit])).toEqual([["date",true,1],["date",false,1]]);
    const dates=requests.slice(2);
    expect(dates.every(r=>r.count&&r.limit===900&&r.calls.includes("eq:date"))).toBe(true);
    expect(dates.map(r=>r.date)).toContain("2026-10-08"); // exact empty off-day
    expect(dates.filter(r=>r.date==="2026-10-11").map(r=>r.after)).toEqual([0,999]);
  });
  it("treats exactly 900 visible rows as complete without a needless continuation",async()=>{
    const {client,requests}=fake(Array.from({length:SKATER_DAY_PAGE_SIZE},(_,i)=>row("2026-10-07",i+1)));
    expect(await fetchSeasonSkaterRows(client,season)).toHaveLength(900);
    expect(requests.filter(r=>r.date)).toHaveLength(1);
  });
  it("returns honest empty only when both stored-bound queries are empty",async()=>{
    const {client,requests}=fake([]);
    expect(await fetchSeasonSkaterRows(client,season)).toEqual([]);
    expect(requests).toHaveLength(2);
  });
  it.each(["missing-count","short-page","wrong-date","wrong-season","duplicate","unsorted","timeout"])("fails the entire season on %s",async kind=>{
    const rows=[row("2026-10-07",1),row("2026-10-07",2),row("2026-10-08",3)];
    const {client}=fake(rows,(r,p)=>{
      if(r.date!=="2026-10-07")return p;
      if(kind==="missing-count") return {...p,count:null};
      if(kind==="short-page")return {...p,data:[rows[0]],count:2};
      if(kind==="wrong-date")return {...p,data:[{...rows[0],date:"2026-10-09"},rows[1]]};
      if(kind==="wrong-season")return {...p,data:[{...rows[0],season_id:20252026},rows[1]]};
      if(kind==="duplicate")return {...p,data:[rows[0],rows[0]]};
      if(kind==="unsorted")return {...p,data:[rows[1],rows[0]]};
      return {...p,error:new Error("synthetic 57014")};
    });
    await expect(fetchSeasonSkaterRows(client,season)).rejects.toBeTruthy();
  });
  it("rejects a new row/count drift across a same-date continuation rather than claiming a complete day",async()=>{
    const rows=Array.from({length:901},(_,i)=>row("2026-10-07",i+1));
    const {client}=fake(rows,(r,p)=>r.date&&r.after>0?{...p,data:[rows[900],row("2026-10-07",902)],count:2}:p);
    await expect(fetchSeasonSkaterRows(client,season)).rejects.toBeTruthy();
  });
  it("halts future work after cancellation and rejects rather than returning a partial set",async()=>{
    const rows=Array.from({length:10},(_,i)=>row(`2026-10-${String(i+1).padStart(2,"0")}`,i+1));
    const {client,requests}=fake(rows,undefined,true);
    let cancelled=false;
    await expect(fetchSeasonSkaterRows(client,season,{isCancelled:()=>cancelled,onProgress:p=>{if(p.daysDone===1)cancelled=true;}})).rejects.toBeTruthy();
    expect(requests.filter(r=>r.date).length).toBeLessThan(10);
  });
  it("rejects inconsistent date probes before daily work",async()=>{
    const {client,requests}=fake([row("2026-10-07",1)],(r,p)=>r.projection==="date"&&!r.ascending?{...p,data:[]}:p);
    await expect(fetchSeasonSkaterRows(client,season)).rejects.toBeTruthy();
    expect(requests).toHaveLength(2);
  });
});
