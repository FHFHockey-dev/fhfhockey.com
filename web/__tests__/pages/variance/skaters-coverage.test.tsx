import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import VarianceSkatersPage from "pages/variance/skaters";

const { from, oldPage, allDays } = vi.hoisted(()=>({from:vi.fn(),oldPage:vi.fn(),allDays:vi.fn()}));
vi.mock("lib/supabase",()=>({default:{from}}));
vi.mock("components/SkaterPage/seasonSkaterRows",()=>({
  fetchSeasonSkaterRowsPage:oldPage, fetchSeasonSkaterRows:allDays
}));
const rows = [{player_id:11001,player_name:"Invented skater",date:"2026-10-07",season_id:20262027,games_played:1,goals:1}];
function setup() {
  vi.stubGlobal("ResizeObserver",class { observe(){} disconnect(){} unobserve(){} });
  HTMLElement.prototype.scrollTo=vi.fn();
  from.mockImplementation((table:string)=>{
    if(table==="wgo_skater_stats_totals") return {
      select(){return this;},not(){return this;},order(){return this;},limit(){return this;},
      maybeSingle:()=>({data:{season:20262027}})
    };
    if(table==="yahoo_matchup_weeks") return {select(){return this;},eq(){return this;},order:()=>({data:[
      {season:"2026",week:1,start_date:"2026-10-05",end_date:"2026-10-11"}
    ]})};
    if(table==="yahoo_nhl_player_map_read") return {select(){return this;},in(){return Promise.resolve({data:[],count:0,error:null});}};
    throw new Error(table);
  });
}
const originalScrollTo=HTMLElement.prototype.scrollTo;
afterEach(()=>{cleanup();vi.resetAllMocks();vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();HTMLElement.prototype.scrollTo=originalScrollTo;});
function deferred<T>() { let settle!: (v:T)=>void; let fail!: (e:Error)=>void; const promise = new Promise<T>((resolve,reject)=>{settle=resolve;fail=reject;}); return {promise,settle,fail}; }
it("never mounts partial skater ranks while days load or after a timeout; offers a clean retry",async()=>{
  setup();
  const oldPending=deferred<any>(),newPending=deferred<any>();
  oldPage.mockResolvedValueOnce({rows,nextCursor:{date:"2026-10-07",playerId:11001}}).mockReturnValueOnce(oldPending.promise);
  allDays.mockImplementationOnce((_client,_season,options)=>{
    options.onProgress({daysDone:1,totalDays:3});
    return newPending.promise;
  }).mockImplementationOnce((_client,_season,options)=>{
    options.onProgress({daysDone:3,totalDays:3});
    return Promise.resolve(rows);
  });
  render(<VarianceSkatersPage/>);
  await waitFor(()=>expect(oldPage.mock.calls.length===2||allDays.mock.calls.length===1).toBe(true));
  // The original page has now rendered a real early-game leaderboard.
  const partial=screen.queryByText("Invented skater");
  if(oldPage.mock.calls.length) await act(async()=>oldPending.fail(new Error("synthetic timeout")));
  else await act(async()=>newPending.fail(new Error("synthetic timeout")));
  expect(partial).toBeNull();
  expect(screen.queryByText("Invented skater")).toBeNull();
  expect(await screen.findByText("Season rankings could not be loaded completely. Try again.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Try again"}));
  await screen.findByText("Invented skater");
  expect(allDays).toHaveBeenCalledTimes(2);
});
it("shows progress without a leaderboard and production uses the plain season label",async()=>{
  setup(); vi.stubEnv("NODE_ENV","production");
  const complete=deferred<any>();
  oldPage.mockResolvedValueOnce({rows,nextCursor:null});
  allDays.mockImplementationOnce((_client,_season,options)=>{options.onProgress({daysDone:1,totalDays:3});return complete.promise;});
  render(<VarianceSkatersPage/>);
  await waitFor(()=>expect(oldPage.mock.calls.length===1||allDays.mock.calls.length===1).toBe(true));
  const progress=screen.queryByText(/1 of 3 days/);
  const hidden=screen.queryByText("Invented skater");
  if(allDays.mock.calls.length) await act(async()=>complete.settle(rows));
  expect(progress).toBeTruthy(); expect(hidden).toBeNull();
  await screen.findByText("Invented skater");
  expect(screen.getByText("2026–27 season")).toBeTruthy();
  expect(screen.queryByText(/WGO rows|Yahoo rows|Weeks 1/)).toBeNull();
});
