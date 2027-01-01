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
  expect(sv).toContain("Min 2 starts · Min 100 shots"); expect(sv).toContain("Applicable strengths: 5v5"); expect(sv).toContain("Partial source coverage"); expect(sv).toContain("Partial start data"); expect(sv).toContain("Denominator: 5v5 NST shots against");
  const shares=screen.getByRole("button",{name:/Start Share/}).getAttribute("title");
  expect(shares).toContain("latest-team goalie starts in the selected window");expect(shares).toContain("Role usage, not strength-specific");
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
  expect(season.denominator).toContain("Matching-team projected season start share");
  expect(season.denominator).toContain("projection denominator not specified");
  expect(season.denominator).toContain("Otherwise, verified starts divided by latest-team goalie starts in the selected window");
  const last=goalieMetricMethodology(undefined,{...payload,request:{...payload.request,window:"last10"}},"start_share");
  expect(last.denominator).toContain("Verified starts divided by latest-team goalie starts in the selected window");
  expect(last.denominator).not.toContain("projected season start share");
});
