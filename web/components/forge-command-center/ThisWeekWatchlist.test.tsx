import React from "react";
import { cleanup,fireEvent,render,screen,waitFor } from "@testing-library/react";
import { afterEach,expect,it,vi } from "vitest";
import TopAddsWatchlist from "./TopAddsWatchlist";
import type { CommandCenterData } from "lib/dashboard/commandCenterData";
import type { WeekAdds } from "lib/dashboard/thisWeekAdds";
const load=vi.hoisted(()=>vi.fn());
vi.mock("lib/dashboard/thisWeekAdds",()=>({loadThisWeekAdds:load}));
const moduleData={status:"ready",data:{forgePlayers:{data:[{player_id:101,player_name:"Tonight",team_name:"New Jersey Devils",position:"C",g:1,a:1,pts:2,ppp:1,sog:5,hit:0,blk:4}]},ownershipTrends:{risers:[{playerId:101,name:"Tonight",latest:50,delta:2,sparkline:[]}],fallers:[]},ownershipSnapshots:null}} as unknown as CommandCenterData["modules"]["topAdds"];
const row=(playerId:number,name:string,total:number|null,forecastGames:number,untimed=0)=>({playerId,name,total,forecastGames,untimed,team:"NJD",position:"C",ownership:50,games:2,unclear:false,conditional:false});
const data:WeekAdds={rows:[row(103,"Partial",null,1),row(102,"Idle tonight",16,2,1)],failures:["2027-01-06"],tooMany:false};
afterEach(()=>{cleanup();load.mockReset();});
it("does not request until a Week action, shows complete ahead of partial, communicates failure and population",async()=>{
  const click=vi.fn();load.mockResolvedValue(data);
  const props={module:moduleData,position:"all" as const,addMode:"week" as const,playerHref:(id:number|string)=>"/forge/player/"+id,weekDate:"2027-01-04",onRequestWeek:click};
  const view=render(<TopAddsWatchlist {...props}/>);
  expect(load).not.toHaveBeenCalled();fireEvent.click(screen.getByRole("button",{name:"Load This Week"}));expect(click).toHaveBeenCalledTimes(1);
  view.rerender(<TopAddsWatchlist {...props} weekRequested/>);
  await screen.findByText("16.0 · 2 games");
  expect(screen.getByText("1 more without a start time")).toBeTruthy();
  expect(screen.getByText("1 of 2 games forecast")).toBeTruthy();
  expect(screen.getByText("Some forecasts could not be loaded.",{exact:false})).toBeTruthy();
  expect(screen.getByText("Only skaters with a forecast this week are listed.")).toBeTruthy();
  expect(screen.getAllByRole("link").map(r=>r.textContent)).toEqual(["Idle tonightNJD · C","PartialNJD · C"]);
  expect(screen.queryByText("Adds 5D")).toBeNull();
  view.rerender(<TopAddsWatchlist {...props} addMode="tonight"/>);
  expect(screen.getByText("Adds 1D")).toBeTruthy();expect(screen.getByText("8.0")).toBeTruthy();
  expect(screen.queryByText("Idle tonight")).toBeNull();expect(load).toHaveBeenCalledTimes(1);
});
it("too-many state never displays cut list and old selection result cannot relabel new date",async()=>{
  load.mockResolvedValueOnce({...data,tooMany:true});
  const props={module:moduleData,position:"all" as const,addMode:"week" as const,playerHref:(id:number|string)=>"/forge/player/"+id,weekDate:"2027-01-04",weekRequested:true};
  const view=render(<TopAddsWatchlist {...props}/>);
  await screen.findByText("Too many skaters to check.");expect(screen.queryByText("Idle tonight")).toBeNull();
  let finish!:(v:WeekAdds)=>void;load.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
  view.rerender(<TopAddsWatchlist {...props} weekDate="2027-01-05"/>);
  load.mockResolvedValueOnce({...data,rows:[]});
  view.rerender(<TopAddsWatchlist {...props} weekDate="2027-01-06"/>);
  finish(data);
  await waitFor(()=>expect(screen.getByText("No skaters match these filters right now.")).toBeTruthy());
  expect(screen.queryByText("Idle tonight")).toBeNull();
});

it("equal totals match existing order: known higher change, lower ownership, player number; unknown change last",async()=>{
 const rows=[{...row(107,"Unknown change",16,2),ownership:25},{...row(106,"Higher ownership",16,2),ownership:75},{...row(105,"Larger number",16,2),ownership:50},{...row(104,"Smaller number",16,2),ownership:50},{...row(103,"Highest change",16,2),ownership:75}];
 load.mockResolvedValue({...data,rows,failures:[]});
 const list={...moduleData,data:{...moduleData.data,ownershipTrends:{success:true,risers:[
 {playerId:103,name:"Highest change",latest:75,delta:4,sparkline:[]},{playerId:104,name:"Smaller number",latest:50,delta:0,sparkline:[]},{playerId:105,name:"Larger number",latest:50,delta:0,sparkline:[]},{playerId:106,name:"Higher ownership",latest:75,delta:0,sparkline:[]}],fallers:[]}}};
 render(<TopAddsWatchlist module={list} position="all" addMode="week" playerHref={id=>"/forge/player/"+id} weekDate="2027-01-04" weekRequested/>);
 await screen.findByText("Highest change");
 expect(screen.getAllByRole("link").map(r=>r.querySelector("strong")?.textContent)).toEqual(["Highest change","Smaller number","Larger number","Higher ownership","Unknown change"]);
});
