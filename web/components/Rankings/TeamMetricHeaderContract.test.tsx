import {cleanup, render, screen} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import type {TeamMatrixResponse} from "lib/rankings/teamMatrix";
import TeamMatrixTable from "./TeamMatrixTable";
afterEach(cleanup);
const noop = vi.fn();
it("CW1604 team headers distinguish verified 5v5 style, source contextual ratings and exact scope of floor", () => {
  const payload={success:true,request:{season:20252026,metric:"xgf_percentage",sortDirection:"desc",minGp:6},rows:[],meta:{sourcePendingMetricContracts:[],sourceTables:[],sampleFloor:{minGames:6,label:"Min 6 GP; teams below show insufficient sample"},metricColumns:[{metricKey:"xgf_percentage",label:"xGF% (NST)",description:"Raw 5v5 expected-goals share, NST xG only.",source:"NST",lowerIsBetter:false},{metricKey:"off_rating",label:"Off Rating",description:"Current offensive team power rating.",source:"power ratings",lowerIsBetter:false}],sourceQualityFlags:["raw_contextual_5v5"],sourceWarnings:["team power ratings retain their source strength context; only team style inputs are verified as 5v5"],page:1,pageCount:1,pageSize:10,rowCount:0,totalRankedRows:0}} as unknown as TeamMatrixResponse;
  render(<TeamMatrixTable payload={payload} isLoading={false} selectedTeam="" onSortMetric={noop} onPageChange={noop} onPageSizeChange={noop} onSelectTeam={noop}/>);
  const xg=screen.getByRole("button",{name:/xGF%/}).getAttribute("title"); expect(xg).toContain("Min 6 GP");expect(xg).toContain("Strengths: 5v5");expect(xg).toContain("Raw 5v5 context, not adjusted");
  const off=screen.getByRole("button",{name:/Off Rating/}).getAttribute("title"); expect(off).toContain("Strengths: All situations");expect(off).not.toContain("Minimum:");expect(off).not.toContain("Per:");expect(off).toContain("Table-wide: Raw 5v5 context, not adjusted");
});

import {teamMetricMethodology} from "./teamMetricMethodology";
it("CW1604 R2 uses the actual returned team methodology version and does not invent an absent one",()=>{
  const payload={success:true,request:{season:20252026,minGp:6},meta:{methodologyVersion:"team_rankings_v3_nst_5v5_ledger",metricColumns:[],sourceWarnings:[]}} as unknown as TeamMatrixResponse;
  expect(teamMetricMethodology(undefined,payload,"off_rating").methodologyVersion).toBe("team_rankings_v3_nst_5v5_ledger");
  expect(teamMetricMethodology(undefined,{...payload,meta:{...payload.meta,methodologyVersion:undefined}},"off_rating").methodologyVersion).toBeUndefined();
  expect(teamMetricMethodology(undefined,undefined,"off_rating").methodologyVersion).toBeUndefined();
});

it("CW1604 R3 omits unknown source rating denominator, minimum, and version while retaining known strength instead of inventing filler",()=>{
  const p=teamMetricMethodology(undefined,undefined,"off_rating");
  expect(p.denominator).toBeUndefined();expect(p.applicableStrengths).toBe("All situations");expect(p.sample).toBeUndefined();expect(p.methodologyVersion).toBeUndefined();
});

it("CW1604 R4 reports All situations for exactly the eight verified team metric families",()=>{
  for(const k of ["off_rating","def_rating","pace_rating","xgf60","xga60","one_goal_game_rate","home_road_point_pct_gap","penalties_taken_per_60"] as const) expect(teamMetricMethodology(undefined,undefined,k).applicableStrengths).toBe("All situations");
  expect(teamMetricMethodology(undefined,undefined,"xgf_percentage").applicableStrengths).toBe("5v5");
  expect(teamMetricMethodology(undefined,undefined,"special_rating").applicableStrengths).toBe("Special teams");
});
