import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import PerGameStatsTable from "./PerGameStatsTable";

const source = vi.hoisted(()=>({totals:vi.fn()}));
vi.mock("utils/fetchWigoPlayerStats",()=>({fetchPlayerPerGameTotals:source.totals}));
vi.mock("hooks/useCurrentSeason",()=>({useSeasonPendingMessage:()=>"Season pending"}));
afterEach(()=>{cleanup();source.totals.mockReset();});

it.each([true,false])("CW13184 all count rows use unrounded actual-rate 84 pace but leave historical snapshot, GP and S%% alone (desktop=%s)",async desktop=>{
  const totals={player_id:101,season:"20242025",games_played:23,goals:7,assists:13,points:20,shots:61,shooting_percentage:999,pp_points:3,hits:0,blocked_shots:null,penalty_minutes:5};
  source.totals.mockResolvedValue(totals);const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  render(<QueryClientProvider client={client}><PerGameStatsTable playerId={101} seasonId={20242025} desktop={desktop}/></QueryClientProvider>);
  await screen.findByText("Season production");await screen.findByText("2024–25");
  // Independently specified 23-game arithmetic: G=7/23*84 rounds 26, but 0.30*84 rounds 25.
  // This distinguishes the early-rounding mutation that 1/3 alone cannot distinguish after final rounding.
  const expected:Record<string,[string,string]>={GP:["23","-"],G:["0.30","26"],A:["0.57","47"],PTS:["0.87","73"],SOG:["2.65","223"],"S%":["11.5%","-"],PPP:["0.13","11"],HIT:["0.00","0"],BLK:["-","-"],PIM:["0.22","18"]};
  for(const [metric,cells] of Object.entries(expected)){const row=screen.getByRole("rowheader",{name:metric}).closest("tr")!;expect(within(row).getAllByRole("cell").map(x=>x.textContent)).toEqual(cells);}
  const region=screen.getByText("Season production").closest("section")!;for(const [label,value] of [["Points","20"],["Goals","7"],["Assists","13"],["SOG","61"]])expect(within(region).getByText(label,{exact:true}).parentElement?.querySelector("strong")?.textContent).toBe(value);
  expect(source.totals.mock.calls).toEqual([[101,20242025]]);client.clear();
});

// V163 mandated independent 1-in-3 control, alongside the discriminating 7/23
// fixture above: 1/3 yields exactly 28, while the rate shows 0.33; 27.72 is not a pace display.
it("CW13182/13185/13186 exact one-in-three pace and visible constant-rate limitation",async()=>{
  source.totals.mockResolvedValue({player_id:101,season:"20262027",games_played:3,goals:1,assists:0,points:1,shots:4,shooting_percentage:999,pp_points:0,hits:0,blocked_shots:null,penalty_minutes:0});
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  render(<QueryClientProvider client={client}><PerGameStatsTable playerId={101} seasonId={20262027}/></QueryClientProvider>);
  await screen.findByText("2026–27");expect(screen.getByRole("heading",{name:"Per-game / 84-game pace"})).toBeTruthy();
  const cells=(metric:string)=>within(screen.getByRole("rowheader",{name:metric}).closest("tr")!).getAllByRole("cell").map(x=>x.textContent);
  await waitFor(()=>expect(cells("G")).toEqual(["0.33","28"]));expect(cells("GP")).toEqual(["3","-"]);expect(cells("S%")).toEqual(["25.0%","-"]);
  const help=screen.getByRole("button",{name:"How pace is calculated"});
  const note=document.getElementById(help.getAttribute("popovertarget")!);
  expect(note?.getAttribute("popover")).toBe("auto");expect(note?.textContent).toContain("Constant-rate pace, not a remaining-game, availability or health prediction.");
  client.clear();
});
