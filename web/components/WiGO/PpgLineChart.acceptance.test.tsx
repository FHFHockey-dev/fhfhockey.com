import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import PpgLineChart from "./PpgLineChart";
import useWigoPlayerTotals from "hooks/useWigoPlayerTotals";

const mock = vi.hoisted(() => ({
  fetchTotals: vi.fn(),
  logs: [0,0,0,0,0,null,2,3,4,10,5,6,7,8,9,10].map((points,i)=>({date:"2026-01-"+String(i+1).padStart(2,"0"),points}))
}));
vi.mock("utils/fetchWigoPlayerStats",()=>({fetchPlayerPerGameTotals:mock.fetchTotals}));
vi.mock("hooks/useWigoGameLog",()=>({default:()=>({data:mock.logs,isLoading:false,error:null})}));
vi.mock("hooks/useCurrentSeason",()=>({useSeasonPendingMessage:()=> "Season pending"}));
vi.mock("chartjs-plugin-zoom",()=>({default:{}}));
vi.mock("react-chartjs-2",async()=>{
  const React=await import("react");
  return {Chart:React.forwardRef(function FixtureChart({data}:any,ref){
    const [zoom,setZoom]=React.useState(false);
    React.useImperativeHandle(ref,()=>({resetZoom:()=>setZoom(false)}));
    return <><button onClick={()=>setZoom(true)}>Zoom fixture</button><output data-testid="viewport">{zoom?"zoomed":"all games"}</output><output data-testid="dataset">{JSON.stringify(data)}</output></>;
  })};
});
afterEach(()=>{cleanup();mock.fetchTotals.mockReset()});
const Observer=({playerId}:{playerId:number})=>{useWigoPlayerTotals(playerId,20252026);return null};
const series=(label:string)=>JSON.parse(screen.getByTestId("dataset").textContent!).datasets.find((d:any)=>d.label===label)?.data;

it("uses actual shared player-season totals once, independent of zoom, and restores missing windows",async()=>{
  mock.fetchTotals.mockImplementation(async(id:number)=>({points:id===1?24:40,games_played:20}));
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  const view=(id:number)=><QueryClientProvider client={client}><Observer playerId={id}/><PpgLineChart playerId={id} seasonId={20252026}/></QueryClientProvider>;
  const {rerender}=render(view(1));
  await waitFor(()=>expect(series("Season Avg PPG")).toEqual(Array(16).fill(1.2)));
  expect(mock.fetchTotals.mock.calls).toEqual([[1,20252026]]);
  expect(series("Points per Game")).toEqual([0,0,0,0,0,null,2,3,4,10,5,6,7,8,9,10]);
  // Independently hand-computed windows: zero five, gap until null leaves, then sums 24,28,32,36,35,40 / 5.
  expect(series("5-Game Rolling Avg")).toEqual([null,null,null,null,0,null,null,null,null,null,4.8,5.6,6.4,7.2,7,8]);
  // The first valid ten-game window has 64 total points; all earlier full windows contain the null.
  expect(series("10-Game Rolling Avg")).toEqual([...Array(15).fill(null),6.4]);
  fireEvent.click(screen.getByRole("button",{name:"Zoom fixture"}));
  expect(screen.getByTestId("viewport").textContent).toBe("zoomed");
  rerender(view(1));
  expect(screen.getByTestId("viewport").textContent).toBe("zoomed");
  expect(series("Season Avg PPG")).toEqual(Array(16).fill(1.2));
  expect(mock.fetchTotals.mock.calls).toEqual([[1,20252026]]);
  rerender(view(2));
  await waitFor(()=>expect(series("Season Avg PPG")).toEqual(Array(16).fill(2)));
  expect(screen.getByTestId("viewport").textContent).toBe("all games");
  expect(mock.fetchTotals.mock.calls).toEqual([[1,20252026],[2,20252026]]);
  rerender(view(1));
  await waitFor(()=>expect(series("Season Avg PPG")).toEqual(Array(16).fill(1.2)));
  expect(mock.fetchTotals.mock.calls).toEqual([[1,20252026],[2,20252026]]);
  client.clear();
});
