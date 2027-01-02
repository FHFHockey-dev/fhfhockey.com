import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import VarianceSkatersPage from "pages/variance/skaters";
const { from }=vi.hoisted(()=>({from:vi.fn()}));
vi.mock("lib/supabase",()=>({default:{from}}));
const row={player_id:11001,player_name:"Invented retry skater",date:"2026-10-07",season_id:20262027,games_played:1,goals:1};
function mount(failures:number){
  const attempts={count:0};
  vi.stubGlobal("ResizeObserver",class {observe(){}disconnect(){}unobserve(){}});
  HTMLElement.prototype.scrollTo=vi.fn();
  from.mockImplementation((table:string)=>{
    if(table==="wgo_skater_stats_totals") return {select(){return this;},not(){return this;},order(){return this;},limit(){return this;},maybeSingle:()=>({data:{season:20262027}})};
    if(table==="wgo_skater_stats"){
      let bounds=false;
      const q:any={select(columns:string){bounds=columns==="date";return q;},eq(){return q;},gt(){return q;},gte(){return q;},lte(){return q;},order(){return q;},limit(){return q;},abortSignal(){return q;},
        then(resolve:(x:unknown)=>unknown){if(bounds)return Promise.resolve({data:[{date:row.date}],error:null}).then(resolve);
          attempts.count++;
          return Promise.resolve(attempts.count<=failures?{data:null,count:null,error:{code:"57014",message:"statement timeout"},status:500}:{data:[row],count:1,error:null,status:200}).then(resolve);
        }};
      return q;
    }
    if(table==="yahoo_matchup_weeks") return {select(){return this;},eq(){return this;},order:()=>({data:[{season:"2026",week:1,start_date:"2026-10-05",end_date:"2026-10-11"}]})};
    if(table==="yahoo_nhl_player_map_read") return {select(){return this;},in(){return Promise.resolve({data:[],count:0,error:null});}};
    throw new Error(table);
  });
  render(<VarianceSkatersPage/>);
  return attempts;
}
const originalScrollTo=HTMLElement.prototype.scrollTo;
afterEach(()=>{cleanup();vi.resetAllMocks();vi.unstubAllGlobals();HTMLElement.prototype.scrollTo=originalScrollTo;});
it("one real loader 57014 then success yields a complete mounted ranking, never a partial ranking",async()=>{
  const calls=mount(1);
  expect(screen.queryByText("Invented retry skater")).toBeNull();
  await screen.findByText("Invented retry skater",{}, {timeout:3500});
  expect(calls.count).toBe(2);
  expect(screen.queryByRole("alert")).toBeNull();
});
it("two real loader 57014 responses show the top error and Try again, no ranking",async()=>{
  const calls=mount(2);
  await screen.findByText("Season rankings could not be loaded completely. Try again.",{}, {timeout:3500});
  expect(calls.count).toBe(2);
  expect(screen.queryByText("Invented retry skater")).toBeNull();
  expect(screen.getByRole("button",{name:"Try again"})).toBeTruthy();
});
