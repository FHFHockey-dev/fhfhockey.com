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
