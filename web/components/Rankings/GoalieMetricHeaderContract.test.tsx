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
  expect(shares).toContain("team goalie starts in selected window");expect(shares).toContain("Role usage, not strength-specific");
});
