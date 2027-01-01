import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { TrendingMetricSummary, TrendingResponse } from "lib/rankings/trending";
import TrendingPanel from "./TrendingPanel";

afterEach(cleanup);

function metric(key: TrendingMetricSummary["metricKey"], count5: number | null | undefined, count20: number | null | undefined, difference: number): TrendingMetricSummary {
  return {
    metricKey:key,label:key,shortLabel:key,season:null,last10:null,
    last5:{value:4,formattedValue:"4.00",percentile:80,rank:2,...(count5===undefined?{}:{qualifiedPeerCount:count5})},
    last20:{value:2,formattedValue:"2.00",percentile:80-difference,rank:3,...(count20===undefined?{}:{qualifiedPeerCount:count20})},
    deltaLast5VsLast20:difference,deltaLast5VsSeason:null,
  };
}
function fixture(entity = "skaters"): TrendingResponse {
  const combos = [
    [4,12,4,12], // no eligible metric, last-5 small
    [5,5,12,12], // both eligible
    [12,4,12,12], // mixed, primary small
    [null,12,12,12], // mixed, primary unknown
    [12,12,12,4], // mixed, supporting small
    [12,12,12,12], // all eligible
    [undefined,12,undefined,12], // cached reply with no field
  ] as const;
  return {
    success:true,request:{entity:entity as "skaters",season:20262027,asOfDate:null,position:"all",deployment:"all",strength:"5v5",minGp:1,minToiSeconds:300,teamId:null,peerGroupType:"all_skaters",metricKeys:["points_per_60","goals_per_60"],sortDirection:"desc",limit:10},
    meta:{generatedAt:"2026-12-31T00:00:00Z",rowCount:combos.length,sourceTable:"rolling_player_game_metrics",metricKeys:["points_per_60","goals_per_60"],windows:["last20","last5"],opportunitySignalContracts:[],snapshotDates:{},latestAvailableSnapshotDate:null,message:null},
    rows:combos.map(([a,b,c,d],ix)=>({entity:{id:ix+1,name:"Invented "+ix,position:"C",positionGroup:"forward",imageUrl:null},team:{id:1,name:"Test Team",abbreviation:"TST"},deployment:{ev:"L1",pp:null,pk:null,confidence:"high"},sample:{gamesPlayed:5,toiSeconds:3000,toiPerGameSeconds:600,confidence:"high",minimumSampleMet:true},trendScore:15,primaryMetricKey:"points_per_60",primaryDeltaLast5VsLast20:20,toiTrend:{seasonSeconds:600,last20Seconds:600,last10Seconds:600,last5Seconds:600,deltaLast5VsLast20Seconds:0},metrics:[metric("points_per_60",a,b,20),metric("goals_per_60",c,d,10)],opportunitySignals:[],sourceState:"available",message:null})),
  };
}
function row(ix:number) {
  return within(screen.getByText("Invented "+ix).closest("tr")!).getAllByRole("cell");
}
it("hides skater tiny/unknown peer deltas and qualifies mixed scores without changing order or raw metric values",()=>{
  const payload=fixture();
  const original=JSON.stringify(payload);
  render(<TrendingPanel payload={payload} isLoading={false}/>);
  expect(screen.getAllByText(/^Invented /).map(el=>el.textContent)).toEqual(Array.from({length:7},(_,ix)=>"Invented "+ix));
  expect(row(0)[3].textContent).toBe("–");
  expect(row(0)[7].textContent).toBe("–");
  expect(row(0)[11].textContent).toBe("goals_per_60: –");
  expect(row(0)[5].textContent).toBe("4.00");
  expect(row(0)[6].textContent).toBe("2.00");
  expect(row(1)[3].textContent).toBe("+15.0");
  expect(row(1)[7].textContent).toBe("+20.0 pct");
  expect(row(1)[11].textContent).toBe("goals_per_60: +10.0 pct");
  for(const ix of [2,3,4]){
    expect(row(ix)[3].textContent).toContain("+15.0");
    expect(row(ix)[3].textContent?.toLowerCase()).toContain("includes small groups");
    expect(row(ix)[3].querySelector("small")?.style.display).toBe("block");
  }
  expect(row(2)[7].textContent).toBe("–");
  expect(row(3)[7].textContent).toBe("–");
  expect(row(4)[11].textContent).toBe("goals_per_60: –");
  expect(row(5)[3].textContent).toBe("+15.0");
  expect(row(6)[3].textContent).toBe("–");
  expect(row(6)[7].textContent).toBe("–");
  expect(row(6)[11].textContent).toBe("goals_per_60: –");
  expect(JSON.stringify(payload)).toBe(original);
});
it("preserves non-skater rendered output byte for byte",()=>{
  const payload=fixture("teams");
  const {container}=render(<TrendingPanel payload={payload} isLoading={false}/>);
  expect(row(0)[7].textContent).toBe("+20.0 pct");
  // Captured on the exact prechange component, without normalizing the DOM.
  const html=container.innerHTML;
  const digest=createHash("sha256").update(html).digest("hex");
  console.info("TEAM_MARKUP_SHA",digest);
  expect(digest).toBe("8c1c44af1c04435799735ed14affc7e2de7b2ef8da8934b4d21b82e3394f7b92");
});

it("does not expose an old cached shot percentile comparison in text or hover when peer counts are absent",()=>{
  const payload=fixture();
  const one=payload.rows[6];
  one.metrics.push(metric("shot_attempts_per_60",undefined,undefined,20));
  one.opportunitySignals=[{type:"shot_volume_spike",label:"Shot Volume Spike",severity:"medium",sourceState:"available",baselineWindow:"last20",currentWindow:"last5",baselineValue:60,currentValue:80,delta:20,evidence:"Attempts/60 percentile +20.0 points. 60.0% over the last 20 games, 80.0% over the last 5."}];
  render(<TrendingPanel payload={payload} isLoading={false}/>);
  const cell=row(6)[10];
  const signal=within(cell).getByText("Shot Volume Spike");
  expect(signal.textContent).not.toMatch(/20\.0|60\.0%|80\.0%/);
  expect(signal.getAttribute("title")).toBe("–");
});

it("qualifies a mixed score only when a small group actually contributes a finite difference",()=>{
  const payload=fixture();
  const missing=payload.rows[0];
  missing.metrics=[metric("points_per_60",12,12,20),{...metric("goals_per_60",null,null,10),last5:null,last20:null,deltaLast5VsLast20:null}];
  const finite=payload.rows[1];
  finite.metrics=[metric("points_per_60",12,12,20),metric("goals_per_60",4,12,10)];
  render(<TrendingPanel payload={payload} isLoading={false}/>);
  expect(row(0)[3].textContent).toBe("+15.0");
  expect(row(1)[3].textContent).toContain("includes small groups");
});
