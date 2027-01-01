import { expect,it } from "vitest";
import { getScoreTileTone } from "./matrixScoreFormatting";
it("T56 displayed rounded band and colour agree, endpoints stay honest",()=>{
  for(const limit of [20,40,60,80,90,95]){
    expect(getScoreTileTone(limit-0.4)).toBe(getScoreTileTone(limit));
    expect(getScoreTileTone(limit-0.6)).toBe(getScoreTileTone(limit-1));
  }
  expect(getScoreTileTone(null)).not.toBe(getScoreTileTone(0));
});
