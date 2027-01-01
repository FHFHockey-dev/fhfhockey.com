import {cleanup, render, screen} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import type {GoalieMatrixResponse} from "lib/rankings/goalieMatrix";
import GoalieMatrixTable from "./GoalieMatrixTable";
afterEach(cleanup);
const noop = vi.fn();
it("CW1604 goalie headers share actual strength, sample and caveat contract without calling start share a strength metric", () => {
  const payload = {success:true, request:{season:20252026,window:"last10",strength:"5v5",metric:"save_percentage",sortDirection:"desc",minStarts:2,minShots:100},rows:[],meta:{sourcePendingMetricContracts:[],sourceTables:[],sortMetric:"save_percentage",strength:"5v5",sampleFloor:{minStarts:2,minShots:100,label:"Min 2 starts · Min 100 shots"},sourceQualityFlags:["partial_source_coverage"],sourceWarnings:["partial_goalie_start_source"],metricColumns:[{metricKey:"save_percentage",label:"5v5 SV%",description:"5v5 save percentage from NST goalie counts.",source:"NST",lowerIsBetter:false},{metricKey:"start_share",label:"Start Share",description:"Role start share from matching-team projection or verified starts.",source:"verified starts",lowerIsBetter:false}],rowCount:0,totalRankedRows:0,page:1,pageCount:1,pageSize:10}} as unknown as GoalieMatrixResponse;
  render(<GoalieMatrixTable payload={payload} isLoading={false} selectedGoalieId={null} onSortMetric={noop} onPageChange={noop} onPageSizeChange={noop} onSelectGoalie={noop}/>);
  const sv=screen.getByRole("button",{name:/5v5 SV%/}).getAttribute("title");
  expect(sv).toContain("Min 2 starts · Min 100 shots"); expect(sv).toContain("Strengths: 5v5"); expect(sv).toContain("Partial source coverage"); expect(sv).toContain("Partial start data"); expect(sv).toContain("Per: 5v5 NST shots against");
  const shares=screen.getByRole("button",{name:/Start Share/}).getAttribute("title");
  expect(shares).toContain("Verified starts divided by latest-team starts in the selected window.");expect(shares).toContain("Role usage, not strength-specific");
});

import {goalieMetricMethodology} from "./goalieMetricMethodology";
it("CW1604 R2 Relative SV has an underlying shots denominator and a distinct comparison baseline",()=>{
  const payload={success:true,request:{season:20252026,window:"season",strength:"5v5",minStarts:2,minShots:100},meta:{strength:"5v5",metricColumns:[{metricKey:"relative_save_percentage",label:"Rel SV%",source:"NST"}],sourceWarnings:[]}} as unknown as GoalieMatrixResponse;
  const rel=goalieMetricMethodology(undefined,payload,"relative_save_percentage");
  expect(rel.denominator).toContain("saves divided by shots against");
  expect(rel.denominator).toContain("Difference from same-team other-goalie save percentage");
  expect(rel.denominator).toContain("5v5");
});
it("CW1604 R2 Start Share distinguishes projected season branch from verified last-N start fraction",()=>{
  const payload={success:true,request:{season:20252026,window:"season",strength:"all",minStarts:2,minShots:100},meta:{strength:"all",metricColumns:[{metricKey:"start_share",label:"Start Share",source:"projection or verified starts"}],sourceWarnings:[]}} as unknown as GoalieMatrixResponse;
  const season=goalieMetricMethodology(undefined,payload,"start_share");
  expect(season.denominator).toBeUndefined();
  expect(season.metricNote).toBe("This season’s starts so far, divided by the team’s games so far.");
  const last=goalieMetricMethodology(undefined,{...payload,request:{...payload.request,window:"last10"}},"start_share");
  expect(last.metricNote).toContain("Verified starts divided by latest-team starts in the selected window.");
  expect(last.metricNote).not.toContain("projection");
});

it("CW1604 R3 short Start Share distinguishes season projection from last-N facts and omits unsupported Per",()=>{
  const payload={success:true,request:{season:20252026,window:"season",strength:"all",minStarts:2,minShots:100},meta:{strength:"all",metricColumns:[{metricKey:"start_share",label:"Start Share",source:"projection or verified starts"}],sourceWarnings:[]}} as unknown as GoalieMatrixResponse;
  const season=goalieMetricMethodology(undefined,payload,"start_share");
  expect(season.denominator).toBeUndefined();
  expect(season.metricNote).toBe("This season’s starts so far, divided by the team’s games so far.");
  const last=goalieMetricMethodology(undefined,{...payload,request:{...payload.request,window:"last10"}},"start_share");
  expect(last.metricNote).toBe("Verified starts divided by latest-team starts in the selected window.");
  expect(last.metricNote).not.toContain("projection");
  const stale=goalieMetricMethodology({season:"20252026",window:"last10",goalieMetric:"start_share",goalieStrength:"all",goalieMinStarts:"2",goalieMinShots:"100"},payload,"start_share");
  expect(stale.metricNote).toBeUndefined();
});

it("CW1604 R4 season share is observed starts divided by team games, not a forecast",()=>{
  const payload={success:true,request:{season:20252026,window:"season",strength:"all",minStarts:2,minShots:100},meta:{strength:"all",metricColumns:[{metricKey:"start_share",label:"Start Share",source:"stored start share"}],sourceWarnings:[]}} as unknown as GoalieMatrixResponse;
  expect(goalieMetricMethodology(undefined,payload,"start_share").metricNote).toBe("This season’s starts so far, divided by the team’s games so far.");
  expect(goalieMetricMethodology(undefined,{...payload,request:{...payload.request,window:"last10"}},"start_share").metricNote).toBe("Verified starts divided by latest-team starts in the selected window.");
});
it("CW1604 R4 goalie 5v5 labels actual all-situation minimum and hides internal GSAA decision number",()=>{
  const payload={success:true,request:{season:20252026,window:"last10",strength:"5v5",metric:"gsaa_per_60",sortDirection:"desc",minStarts:2,minShots:100},rows:[],meta:{sourcePendingMetricContracts:[],sourceTables:[],strength:"5v5",sampleFloor:{minStarts:2,minShots:100,label:"Ranked at 2+ starts and 100+ shots against; lower rows show Insufficient sample."},sourceQualityFlags:[],sourceWarnings:[],metricColumns:[{metricKey:"gsaa_per_60",label:"5v5 GSAA/60",description:"GSAA per 60 NST minutes (decision 10).",source:"NST",lowerIsBetter:false}],rowCount:0,totalRankedRows:0,page:1,pageCount:1,pageSize:10}} as unknown as GoalieMatrixResponse;
  render(<GoalieMatrixTable payload={payload} isLoading={false} selectedGoalieId={null} onSortMetric={noop} onPageChange={noop} onPageSizeChange={noop} onSelectGoalie={noop}/>);
  const title=screen.getByRole("button",{name:/GSAA\/60/}).getAttribute("title");expect(title).toContain("Min 100 shots (all situations)");expect(title).not.toContain("decision 10");expect(title).toContain("Per: 60 5v5 NST minutes");
});

it.each(["all","5v5"] as const)("CW1604 T50 GSAx explicitly says no denominator in %s",strength=>{
  const payload={success:true,request:{season:20252026,window:"season",strength,metric:"gsax",sortDirection:"desc",minStarts:2,minShots:100},rows:[],meta:{sourcePendingMetricContracts:[],sourceTables:[],strength,sampleFloor:{minStarts:2,minShots:100,label:"Min 2 starts · Min 100 shots"},sourceQualityFlags:[],sourceWarnings:[],metricColumns:[{metricKey:"gsax",label:"GSAx",description:"Goals saved above expected.",source:"NST",lowerIsBetter:false}],rowCount:0,totalRankedRows:0,page:1,pageCount:1,pageSize:10}} as unknown as GoalieMatrixResponse;
  expect(goalieMetricMethodology(undefined,payload,"gsax").denominator).toBe("none, this is a difference");
  render(<GoalieMatrixTable payload={payload} isLoading={false} selectedGoalieId={null} onSortMetric={noop} onPageChange={noop} onPageSizeChange={noop} onSelectGoalie={noop}/>);
  expect(screen.getByRole("button",{name:/GSAx/}).getAttribute("title")).toContain("Per: none, this is a difference");
});
