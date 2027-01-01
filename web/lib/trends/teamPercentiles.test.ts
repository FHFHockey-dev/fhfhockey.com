import { describe, expect, it } from "vitest";
import { computeCategoryResults, type TeamGameMap, type TeamSnapshot } from "./teamPercentiles";
import { TEAM_TREND_CATEGORIES } from "./teamMetricConfig";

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

  it("gives all tied current and prior teams shared first place in presentation order", () => {
    const entries: [string, number[]][] = [["ZZZ", [4, 9]], ["AAA", [4, 9]], ["MMM", [4, 9]]];
    for (const ordered of [entries, [...entries].reverse()]) {
      for (const category of ["offense", "defense"] as const) {
        const { rankings, series } = computeCategoryResults(teams(ordered))[category];
        expect(rankings.map(({ team, rank, previousRank, delta }) =>
          [team, rank, previousRank, delta])).toEqual([
          ["AAA", 1, 1, 0], ["MMM", 1, 1, 0], ["ZZZ", 1, 1, 0],
        ]);
        expect(series.AAA).toEqual([{ gp: 1, percentile: 50 }, { gp: 2, percentile: 50 }]);
        expect(series.MMM).toEqual(series.AAA);
        expect(series.ZZZ).toEqual(series.AAA);
      }
    }
  });

  it("uses competition places across the seventh-place cut and skips the occupied place", () => {
    const entries: [string, number[]][] = [
      ["AAA", [10, 10]], ["BBB", [9, 9]], ["CCC", [8, 8]], ["DDD", [7, 7]],
      ["EEE", [6, 6]], ["FFF", [5, 5]], ["ZZZ", [4, 4]], ["GGG", [4, 4]], ["III", [3, 3]],
    ];
    const { rankings } = computeCategoryResults(teams(entries)).offense;
    expect(rankings.map(({ team, rank, previousRank, delta }) => [team, rank, previousRank, delta])).toEqual([
      ["AAA", 1, 1, 0], ["BBB", 2, 2, 0], ["CCC", 3, 3, 0], ["DDD", 4, 4, 0],
      ["EEE", 5, 5, 0], ["FFF", 6, 6, 0], ["GGG", 7, 7, 0], ["ZZZ", 7, 7, 0], ["III", 9, 9, 0],
    ]);
  });

  it("computes actual movement into and out of ties rather than alphabetical movement", () => {
    const entries: [string, number[]][] = [
      ["ALPHA", [4, 3]], ["BRAVO", [4, 4]], ["CHARLIE", [3, 4]], ["DELTA", [2, 2]],
    ];
    const expected = [
      ["BRAVO", 1, 1, 0], ["CHARLIE", 1, 3, 2], ["ALPHA", 3, 1, -2], ["DELTA", 4, 4, 0],
    ];
    for (const ordered of [entries, [...entries].reverse()]) {
      const { rankings } = computeCategoryResults(teams(ordered)).offense;
      expect(rankings.map(({ team, rank, previousRank, delta }) => [team, rank, previousRank, delta])).toEqual(expected);
      // Trends renders rank deltas as arrows and includes only positive/negative deltas in movers.
      expect(rankings.filter(row => row.delta > 0).map(row => row.team)).toEqual(["CHARLIE"]);
      expect(rankings.filter(row => row.delta < 0).map(row => row.team)).toEqual(["ALPHA"]);
    }
  });

  it("retains a shared place across a five-card presentation boundary and leaves new teams neutral", () => {
    const entries: [string, number[]][] = [
      ["AAA", [9, 9]], ["BBB", [8, 8]], ["CCC", [7, 7]], ["DDD", [6, 6]],
      ["ZZZ", [5, 5]], ["EEE", [5, 5]], ["FFF", [4, 4]], ["NEW", [1]],
    ];
    const { rankings } = computeCategoryResults(teams(entries)).offense;
    expect(rankings.slice(0, 5).map(({ team, rank }) => [team, rank])).toEqual([
      ["AAA", 1], ["BBB", 2], ["CCC", 3], ["DDD", 4], ["EEE", 5],
    ]);
    expect(rankings.find(row => row.team === "ZZZ")).toMatchObject({ rank: 5, previousRank: 5, delta: 0 });
    expect(rankings.find(row => row.team === "FFF")).toMatchObject({ rank: 7, previousRank: 7, delta: 0 });
    expect(rankings.find(row => row.team === "NEW")).toMatchObject({ previousRank: null, delta: 0 });
  });

  it("retains ordinary ordinal ranks and deltas without ties", () => {
    const entries: [string, number[]][] = [["Z", [3, 1]], ["A", [2, 3]], ["M", [1, 2]]];
    const { rankings } = computeCategoryResults(teams(entries)).offense;
    expect(rankings.map(({ team, rank, previousRank, delta }) => [team, rank, previousRank, delta])).toEqual([
      ["A", 1, 2, 1], ["M", 2, 3, 1], ["Z", 3, 1, -2],
    ]);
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
  it("shares current and previous ranks for swapped equal-weight percentiles around an intervening metric, leaving returned percentiles unrounded", () => {
    // sf (weight 3), cf (weight 2), scf (weight 3), in that exact order.
    // A and B swap their sf/scf rankings, cf is equally 50 percentile for
    // both. The exact weighted sums agree even if IEEE addition order differs.
    // In a full 32-team cohort integer-weight percentiles have a real
    // resolution much coarser than nine decimals: half-places /31, then
    // divided by the total positive integer weight (8 in this case).
    let rawDifferences = 0;
    let rankDifferences = 0;
    const examples: string[] = [];
    const names = Array.from({ length: 32 }, (_, n) => "T" + String(n).padStart(2, "0"));
    for (let lo = 0; lo < names.length; lo++) {
      for (let hi = lo + 1; hi < names.length; hi++) {
        const exchanged = (n: number) => n === lo ? hi : n === hi ? lo : n;
        const data: TeamGameMap = new Map(names.map((team, n) => [team, new Map([
          ["2026-10-01", { date: "2026-10-01", gp: 1, as: { sf: exchanged(n), cf: 0, scf: n } }],
          ["2026-10-02", { date: "2026-10-02", gp: 2, as: { sf: n, cf: 0, scf: exchanged(n) } }],
        ])]));
        const result = computeCategoryResults(data).offense;
        const rows = [lo, hi].map(n => result.rankings.find(row => row.team === names[n])!);
        const expectedRank = 1 + names.filter((_, n) => n + exchanged(n) > lo + hi).length;
        if (rows[0].percentile !== rows[1].percentile) rawDifferences++;
        for (const row of rows) {
          // Preserve the unrounded output and time series; only ranks may be rounded.
          expect(row.percentile).toBe(result.series[row.team][1].percentile);
          if (row.rank !== expectedRank || row.previousRank !== expectedRank || row.delta !== 0) {
            rankDifferences++;
            if (examples.length < 3) examples.push(row.team + " " + row.percentile + " got " + row.rank + "/" + row.previousRank + " expected " + expectedRank);
          }
        }
      }
    }
    expect(rawDifferences).toBeGreaterThan(0);
    expect(rankDifferences, examples.join("; ")).toBe(0);
  });

  it("matches AVC's whole-number ranks and arrows on 1600 complete invented tables", () => {
    // Same seeded fixture and integer oracle as AVC places.test.ts. Unlike its
    // reporting-only probe, this asserts every level pair, place and arrow.
    // Nine-decimal score comparison is much finer than a real complete-table
    // score step with 32 teams and these integer weights; calculations and
    // displayed percentiles must still remain unrounded.
    let seed = 5;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let seasons = 0, tiesExact = 0, tiesMissed = 0, wrongPlace = 0, wrongPreviousPlace = 0, wrongDelta = 0;
    const examples: string[] = [];
    for (let run = 0; run < 400; run++) {
      const names = Array.from({ length: 32 }, (_, i) => "T" + String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + i % 26));
      const spread = 4 + Math.floor(rnd() * 60);
      const data: TeamGameMap = new Map(names.map(team => [team, new Map([1, 2].map(d => {
        const snap: TeamSnapshot = { date: "2026-10-0" + d, gp: d, as: {}, pp: {}, pk: {}, wgo: {} };
        for (const category of TEAM_TREND_CATEGORIES) for (const metric of category.metrics) {
          snap[metric.source]![metric.key] = Math.floor(rnd() * spread);
        }
        return [snap.date, snap];
      }))]));
      const out = computeCategoryResults(data);
      for (const category of TEAM_TREND_CATEGORIES) {
        seasons++;
        const exact = (date: string) => {
          const scores = new Map(names.map(name => [name, 0]));
          for (const metric of category.metrics) {
            const values = names.map(name => data.get(name)!.get(date)![metric.source]![metric.key]!);
            names.forEach((name, i) => {
              const lo = values.filter(v => v < values[i]).length;
              const eq = values.filter(v => v === values[i]).length;
              const mid2 = 2 * lo + eq - 1;
              scores.set(name, scores.get(name)! + Math.round(metric.weight * 1000) * (metric.higherIsBetter ? mid2 : 62 - mid2));
            });
          }
          return new Map(names.map(name => [name, 1 + names.filter(other => scores.get(other)! > scores.get(name)!).length]));
        };
        const now = exact("2026-10-02"), before = exact("2026-10-01");
        const rows = out[category.id].rankings;
        expect(rows).toHaveLength(32);
        const byTeam = new Map(rows.map(row => [row.team, row]));
        for (const row of rows) {
          const n = now.get(row.team)!, p = before.get(row.team)!;
          if (row.rank !== n) {
            wrongPlace++;
            if (examples.length < 3) examples.push(category.id + " " + row.team + " got " + row.rank + " expected " + n);
          }
          if (row.previousRank !== p) wrongPreviousPlace++;
          if (row.delta !== p - n) wrongDelta++;
        }
        for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
          if (now.get(names[i]) === now.get(names[j])) {
            tiesExact++;
            if (byTeam.get(names[i])!.rank !== byTeam.get(names[j])!.rank) tiesMissed++;
          }
        }
      }
    }
    console.info("AVC fixture:", {seasons, tiesExact, tiesMissed, wrongPlace, wrongPreviousPlace, wrongDelta});
    expect(seasons).toBe(1600);
    expect(tiesExact).toBe(1308);
    expect({tiesMissed, wrongPlace, wrongPreviousPlace, wrongDelta}, examples.join("; ")).toEqual({tiesMissed: 0, wrongPlace: 0, wrongPreviousPlace: 0, wrongDelta: 0});
  });

});
