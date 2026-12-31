import { describe, expect, it } from "vitest";
import { computeCategoryResults, type TeamGameMap } from "./teamPercentiles";

function teams(entries: [string, Array<number | null | undefined>][]): TeamGameMap {
  return new Map(entries.map(([team, values]) => [
    team,
    new Map(values.map((value, index) => {
      const date = "2026-10-0" + (index + 1);
      return [date, { date, gp: 0, as: value === undefined ? ({} as Record<string, number | null>) : { gf: value, ga: value } }];
    })),
  ]));
}

function scores(data: TeamGameMap, category: "offense" | "defense") {
  return Object.fromEntries(computeCategoryResults(data)[category].rankings.map(
    ({ team, percentile }) => [team, percentile]
  ));
}

describe("team trend percentiles", () => {
  it("keeps distinct values at 0/50/100 in both metric directions", () => {
    const data = teams([["BBB", [3]], ["CCC", [1]], ["AAA", [2]]]);
    expect(scores(data, "offense")).toEqual({ CCC: 0, AAA: 50, BBB: 100 });
    expect(scores(data, "defense")).toEqual({ CCC: 100, AAA: 50, BBB: 0 });
  });

  it("assigns equal teams the midpoint of occupied positions in either direction", () => {
    const data = teams([["DDD", [9]], ["BBB", [2]], ["AAA", [2]], ["CCC", [6]]]);
    expect(scores(data, "offense")).toEqual({
      AAA: (0.5 / 3) * 100,
      BBB: (0.5 / 3) * 100,
      CCC: (2 / 3) * 100,
      DDD: 100,
    });
    expect(scores(data, "defense")).toEqual({
      AAA: 100 - (0.5 / 3) * 100,
      BBB: 100 - (0.5 / 3) * 100,
      CCC: 100 - (2 / 3) * 100,
      DDD: 0,
    });
  });

  it("uses 50 for all equal teams and for the singleton", () => {
    const data = teams([["BBB", [0]], ["AAA", [0]], ["CCC", [0]]]);
    for (const category of ["offense", "defense"] as const) {
      expect(scores(data, category)).toEqual({ AAA: 50, BBB: 50, CCC: 50 });
      expect(scores(teams([["BBB", [0]]]), category)).toEqual({ BBB: 50 });
    }
  });

  it("keeps tied current and prior ranks name-stable regardless of input order", () => {
    const entries: [string, number[]][] = [["ZZZ", [4, 9]], ["AAA", [4, 9]], ["MMM", [4, 9]]];
    for (const ordered of [entries, [...entries].reverse()]) {
      for (const category of ["offense", "defense"] as const) {
        const { rankings, series } = computeCategoryResults(teams(ordered))[category];
        expect(rankings.map(({ team, rank, previousRank, delta }) =>
          [team, rank, previousRank, delta])).toEqual([
          ["AAA", 1, 1, 0], ["MMM", 2, 2, 0], ["ZZZ", 3, 3, 0],
        ]);
        expect(series.AAA).toEqual([{ gp: 1, percentile: 50 }, { gp: 2, percentile: 50 }]);
        expect(series.MMM).toEqual(series.AAA);
        expect(series.ZZZ).toEqual(series.AAA);
      }
    }
  });

  it("excludes unavailable, null and nonfinite values without treating them as zero", () => {
    const data = teams([
      ["NULL", [null]], ["EMPTY", [undefined]], ["NAN", [NaN]], ["INF", [Infinity]],
      ["ZERO", [0]], ["ONE", [1]],
    ]);
    expect(scores(data, "offense")).toEqual({ ZERO: 0, ONE: 100 });
    expect(scores(data, "defense")).toEqual({ ZERO: 100, ONE: 0 });
    expect(computeCategoryResults(teams([["EMPTY", [null]]])).offense).toEqual({
      series: {}, rankings: [],
    });
  });
});
