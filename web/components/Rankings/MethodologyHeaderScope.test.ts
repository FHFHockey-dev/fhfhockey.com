import {expect,it} from "vitest";
import {methodologyHeaderText} from "./skaterMetricMethodology";
it("CW1604 R2 clearly labels aggregate response caveats as table-wide, not specific to this column",()=>{
  const text=methodologyHeaderText({denominator:"TOI seconds",sample:"Min 10 GP",sourceQualityFlags:["context_influenced_unadjusted_on_ice"],sourceWarnings:["partial_source_coverage"]});
  expect(text).toContain("Notes: Table-wide: On-ice result, not adjusted for teammates or opponents");
  expect(text).toContain("Partial source coverage");
  const empty=methodologyHeaderText({denominator:"TOI seconds",sample:"Min 10 GP",sourceQualityFlags:[],sourceWarnings:[]});
  expect(empty).not.toContain("Notes:");
});

it("CW1604 R3 uses short line-separated visitor help and omits unsupported fields",()=>{
  const text=methodologyHeaderText({denominator:"TOI seconds",sample:"Min 10 GP",applicableStrengths:"All, 5V5",strengthContext:"5V5",sourceQualityFlags:["context_influenced_unadjusted_on_ice"],sourceWarnings:["partial_source_coverage"]});
  expect(text.split("\n")).toEqual(["Per: TOI seconds","Minimum: Min 10 GP","Strengths: All, 5V5 (selected 5V5)","Notes: Table-wide: On-ice result, not adjusted for teammates or opponents; Partial source coverage"]);
  expect(methodologyHeaderText({denominator:undefined,sample:undefined,sourceQualityFlags:[],sourceWarnings:[]})).toBe("");
  expect(text).not.toContain(" | ");
});

import {skaterMetricMethodology} from "./skaterMetricMethodology";
import {getMatrixMetricColumns} from "lib/rankings/matrixMetricRegistry";
import type {PlayerMatrixResponse} from "lib/rankings/playerMatrix";
import type {ContextualRankingMetricKey} from "lib/rankings/metricDefinitions";
it("CW1604 R4 exact skater denominator, strength and minimum wording is supported by the metric",()=>{
  const matrix={success:true,request:{season:20252026,window:"season",strength:"all",sortMetric:"points_per_60",minGp:1,minToiSeconds:300},meta:{sortMetric:"points_per_60",sortMetricAvailableRowCount:1,unavailableMetrics:[],metricColumns:getMatrixMetricColumns()}} as unknown as PlayerMatrixResponse;
  const filters={tab:"rankings",season:"20252026",window:"season",strength:"all",matrixSortMetric:"points_per_60",metric:"points_per_60",minGp:"1",minToi:"300"} as const;
  const contract=(metricOverride:ContextualRankingMetricKey)=>skaterMetricMethodology({filters,matrixData:matrix,metricOverride});
  expect(contract("goals_per_60").denominator).toBe("60 minutes of ice time at the selected strength");
  expect(contract("goals_per_60").sample).toBe("Min 1 GP · Min 5:00 TOI");
  expect(contract("on_ice_gf_percentage").denominator).toBe("On-ice goals for plus against");
  expect(contract("on_ice_xgf_percentage").denominator).toBe("On-ice expected goals for plus against");
  for(const k of ["goals_above_expected","unrealized_xg"] as const) expect(contract(k).denominator).toBe("none, this is a difference");
  for(const k of ["offense_rating","defense_rating","mcm_score","beast_tier"] as const) expect(contract(k).denominator).toBe("none, this is a rating");
  expect(contract("results_luck_index").denominator).toBeUndefined();
  for(const k of ["offense_rating","defense_rating","mcm_score","beast_tier"] as const){const m=contract(k);expect(m.applicableStrengths).toBe("5V5");expect(m.strengthContext).toBeUndefined();expect(m.sample).not.toContain("last_n_games");}
  for(const k of ["expected_shooting_percentage","sax_percentage"] as const){expect(contract(k).denominator).not.toMatch(/\(iFF\)|decision 17/);expect(contract(k).denominator).toContain("Individual unblocked shot attempts");}
});
