import {expect,it} from "vitest";
import {methodologyHeaderText} from "./skaterMetricMethodology";
it("CW1604 R2 clearly labels aggregate response caveats as table-wide, not specific to this column",()=>{
  const text=methodologyHeaderText({denominator:"TOI seconds",sample:"Min 10 GP",sourceQualityFlags:["context_influenced_unadjusted_on_ice"],sourceWarnings:["partial_source_coverage"]});
  expect(text).toContain("Table-wide source flags: On-ice result, not adjusted for teammates or opponents");
  expect(text).toContain("Table-wide source warnings: Partial source coverage");
  const empty=methodologyHeaderText({denominator:"TOI seconds",sample:"Min 10 GP",sourceQualityFlags:[],sourceWarnings:[]});
  expect(empty).not.toMatch(/source flags|source warnings/i);
});
