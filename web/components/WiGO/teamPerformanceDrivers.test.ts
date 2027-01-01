import { describe, expect, it } from "vitest";

import { midRankPercentile, thirtyTwoTeamDriverFixture } from "./teamPerformanceDrivers.fixture";
import {
  TEAM_DRIVER_MIN_LEAGUE_SAMPLE,
  buildTeamPerformanceDrivers,
  aggregateTeamSpecialTeams,
  aggregateTeamFiveOnFive,
  formatPercentileOrdinal,
} from "./teamPerformanceDriverModel";

const fiveOnFiveRows = Array.from(
  { length: TEAM_DRIVER_MIN_LEAGUE_SAMPLE },
  (_, index) => ({
    team_abbreviation: `T${index}`,
    date: "2026-03-20",
    gp: 10,
    xgf: 15 + index,
    xga: 45 - index,
    gf: 12 + index,
  }),
);

const specialTeamsRows = Array.from(
  { length: TEAM_DRIVER_MIN_LEAGUE_SAMPLE },
  (_, index) => ({
    team_id: index + 1,
    date: "2026-03-21",
    power_play_pct: 12 + index,
    penalty_kill_pct: 70 + index * 0.5,
  }),
);

describe("buildTeamPerformanceDrivers", () => {
  it.each(["xgf", "xga", "gf"] as const)("requires enough valid values for %s, not just team identities", key => {
    expect(buildTeamPerformanceDrivers({
      teamAbbreviation: "T0", teamId: 1, specialTeamsRows,
      fiveOnFiveRows: fiveOnFiveRows.map((row, index) => index === 1 ? { ...row, [key]: null } : row)
    })).toBeNull();
  });

  it.each(["xgf", "xga", "gf"] as const)("rejects negative source values for %s", key => {
    expect(buildTeamPerformanceDrivers({
      teamAbbreviation: "T0", teamId: 1, specialTeamsRows,
      fiveOnFiveRows: fiveOnFiveRows.map(row => ({ ...row, [key]: -1 }))
    })).toBeNull();
  });

  it("assigns tied metrics midrank and keeps finishing ratio distinct from percentile", () => {
    const result = buildTeamPerformanceDrivers({
      teamAbbreviation: "T0", teamId: 1,
      fiveOnFiveRows: fiveOnFiveRows.map(row => ({ ...row, xgf: 20, xga: 25, gf: 22 })),
      specialTeamsRows: specialTeamsRows.map(row => ({ ...row, power_play_pct: 20, penalty_kill_pct: 80 }))
    });
    expect(result?.drivers.map(driver => driver.percentile)).toEqual([50, 50, 50, 50]);
    expect(result?.drivers[2].valueLabel).toBe("110.0% GF/xGF");
  });

  it("rejects zero exposure instead of producing infinite finishing or per-game rates", () => {
    for (const missing of [{ gp: 0 }, { xgf: 0 }]) {
      expect(buildTeamPerformanceDrivers({
        teamAbbreviation: "T0", teamId: 1, specialTeamsRows,
        fiveOnFiveRows: fiveOnFiveRows.map(row => ({ ...row, ...missing }))
      })).toBeNull();
    }
  });
  it("formats percentile ordinals correctly", () => {
    expect(
      [1, 2, 3, 4, 11, 12, 13, 21, 42, 73].map(formatPercentileOrdinal),
    ).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "42nd",
      "73rd",
    ]);
  });

  it("creates directionally honest league-relative driver cards", () => {
    const result = buildTeamPerformanceDrivers({
      teamAbbreviation: "T23",
      teamId: 24,
      fiveOnFiveRows,
      specialTeamsRows,
    });

    expect(result?.leagueSample).toBe(TEAM_DRIVER_MIN_LEAGUE_SAMPLE);
    expect(result?.fiveOnFiveDate).toBe("2026-03-20");
    expect(result?.fiveOnFiveOldestDate).toBe("2026-03-20");
    expect(result?.specialTeamsDate).toBe("2026-03-21");
    expect(result?.specialTeamsOldestDate).toBe("2026-03-21");
    expect(result?.drivers.map((driver) => driver.key)).toEqual([
      "generation",
      "suppression",
      "finishing",
      "specialTeams",
    ]);
    expect(result?.drivers[0].status).toBe("strength");
    expect(result?.drivers[1].status).toBe("strength");
    expect(result?.drivers[2].explanation).toContain(
      "not a permanent talent claim",
    );
  });

  it("rejects partial league snapshots instead of assigning misleading bands", () => {
    expect(
      buildTeamPerformanceDrivers({
        teamAbbreviation: "T0",
        teamId: 1,
        fiveOnFiveRows: fiveOnFiveRows.slice(0, 10),
        specialTeamsRows: specialTeamsRows.slice(0, 10),
      }),
    ).toBeNull();
  });

  it("rejects missing driver inputs", () => {
    expect(
      buildTeamPerformanceDrivers({
        teamAbbreviation: "T0",
        teamId: 1,
        fiveOnFiveRows: fiveOnFiveRows.map((row, index) =>
          index === 0 ? { ...row, xgf: null } : row,
        ),
        specialTeamsRows,
      }),
    ).toBeNull();
  });

  it("uses the freshest special-teams row per team inside a bounded window", () => {
    const result = buildTeamPerformanceDrivers({
      teamAbbreviation: "T0",
      teamId: 1,
      fiveOnFiveRows,
      specialTeamsRows: [
        ...specialTeamsRows,
        {
          ...specialTeamsRows[0],
          date: "2026-03-19",
          power_play_pct: 99,
        },
      ],
    });

    expect(result?.drivers[3].valueLabel).toContain("PP 12.0%");
  });

  it("falls back to the freshest complete special-teams row in percentage points", () => {
    const ratioRows = specialTeamsRows.map((row) => ({
      ...row,
      power_play_pct: row.power_play_pct,
      penalty_kill_pct: row.penalty_kill_pct,
    }));
    const result = buildTeamPerformanceDrivers({
      teamAbbreviation: "T0",
      teamId: 1,
      fiveOnFiveRows,
      specialTeamsRows: [
        ...ratioRows,
        {
          ...ratioRows[0],
          date: "2026-03-22",
          power_play_pct: null,
        },
      ],
    });

    expect(result?.specialTeamsDate).toBe("2026-03-21");
    expect(result?.drivers[3].valueLabel).toContain("PP 12.0%");
  });

  it("uses the freshest five-on-five row per team inside a bounded window", () => {
    const result = buildTeamPerformanceDrivers({
      teamAbbreviation: "T0",
      teamId: 1,
      fiveOnFiveRows: [
        ...fiveOnFiveRows,
        { ...fiveOnFiveRows[0], date: "2026-03-18", xgf: 999 },
      ],
      specialTeamsRows,
    });

    expect(result?.drivers[0].valueLabel).toContain("1.50 xGF/GP");
  });
});


describe("cumulative team special teams", () => {
  const game = { team_id: 1, game_id: 1, date: "2026-01-01", pp_opportunities: 1, power_play_goals_for: 1, times_shorthanded: 1, pp_goals_against: 0 };
  it("uses ratio of summed counts, not mean game percentages, and deduplicates games", () => {
    const other = { ...game, game_id: 2, date: "2026-01-02", pp_opportunities: 9, power_play_goals_for: 0, times_shorthanded: 9, pp_goals_against: 2 };
    expect(aggregateTeamSpecialTeams([game, other, game])).toEqual([
      { team_id: 1, date: "2026-01-02", power_play_pct: 10, penalty_kill_pct: 80, coveredGames: 2, expectedGames: 2 }
    ]);
  });
  it("does not use partial or zero-opportunity data as a percentage", () => {
    // An unusable row is a missing game, so a one-game sample with it is below coverage and omitted.
    expect(aggregateTeamSpecialTeams([{ ...game, pp_opportunities: null }])).toEqual([]);
    expect(aggregateTeamSpecialTeams([{ ...game, pp_opportunities: 0, power_play_goals_for: 0 }])[0].power_play_pct).toBeNull();
  });
  it("rejects conflicting observations for a game", () => {
    expect(() => aggregateTeamSpecialTeams([game, { ...game, power_play_goals_for: 0 }])).toThrow("Conflicting");
  });
  it("keeps a season whose game had more PP goals than opportunities (a major penalty)", () => {
    const major = { ...game, game_id: 2, date: "2026-01-02", pp_opportunities: 1, power_play_goals_for: 2, times_shorthanded: 1, pp_goals_against: 2 };
    expect(aggregateTeamSpecialTeams([game, major])).toEqual([
      { team_id: 1, date: "2026-01-02", power_play_pct: 150, penalty_kill_pct: 0, coveredGames: 2, expectedGames: 2 }
    ]);
  });
});

describe("cumulative five-on-five coverage", () => {
  const game = { team_abbreviation: "T0", date: "2026-01-01", gp: 1, xgf: 2, xga: 1, gf: 3 };
  const expected = new Map([["T0", new Map([["2026-01-01", 1], ["2026-01-02", 1]])]]);
  it("sums daily totals over unique expected dates", () => {
    expect(aggregateTeamFiveOnFive([game, game, { ...game, date: "2026-01-02", xgf: 4 }], expected))
      .toEqual([{ team_abbreviation: "T0", date: "2026-01-02", gp: 2, xgf: 6, xga: 2, gf: 6, coveredGames: 2, expectedGames: 2 }]);
  });
  it("rejects incomplete calendar coverage and partial metric data", () => {
    expect(aggregateTeamFiveOnFive([game], expected)).toEqual([]);
    expect(aggregateTeamFiveOnFive([game, { ...game, date: "2026-01-02", gf: null }], expected)).toEqual([]);
  });
  it("rejects cumulative rows masquerading as daily observations", () => {
    expect(aggregateTeamFiveOnFive([game, { ...game, date: "2026-01-02", gp: 2 }], expected)).toEqual([]);
  });
});

// TJ 2026-10-25: ≥90% of games before the cutoff is shown with an "N of M games" label; below stays incomplete.
describe("team-driver coverage threshold", () => {
  const dates = Array.from({ length: 10 }, (_, index) => `2026-01-${String(index + 1).padStart(2, "0")}`);
  const expected = new Map([["T0", new Map(dates.map(date => [date, 1]))]]);
  const day = (date: string) => ({ team_abbreviation: "T0", date, gp: 1, xgf: 2, xga: 1, gf: 1 });
  const stGame = (game_id: number) => ({ team_id: 1, game_id, date: dates[game_id - 1], pp_opportunities: 2, power_play_goals_for: 1, times_shorthanded: 2, pp_goals_against: 1 });

  it("keeps 9 of 10 games and computes rates over the covered games only", () => {
    expect(aggregateTeamFiveOnFive(dates.slice(0, 9).map(day), expected)).toEqual([
      { team_abbreviation: "T0", date: "2026-01-09", gp: 9, xgf: 18, xga: 9, gf: 9, coveredGames: 9, expectedGames: 10 }
    ]);
  });

  it("treats an unusable row as a missing game, not a zero", () => {
    const rows = dates.map((date, index) => index === 4 ? { ...day(date), gf: null, xgf: 999 } : day(date));
    expect(aggregateTeamFiveOnFive(rows, expected)).toEqual([
      { team_abbreviation: "T0", date: "2026-01-10", gp: 9, xgf: 18, xga: 9, gf: 9, coveredGames: 9, expectedGames: 10 }
    ]);
  });

  it("keeps 8 of 10 games incomplete", () => {
    expect(aggregateTeamFiveOnFive(dates.slice(0, 8).map(day), expected)).toEqual([]);
    expect(aggregateTeamSpecialTeams([1, 2, 3, 4, 5, 6, 7, 8].map(stGame), new Map([[1, 10]]))).toEqual([]);
  });

  it("applies the same rule to special teams against the expected game count", () => {
    expect(aggregateTeamSpecialTeams([1, 2, 3, 4, 5, 6, 7, 8, 9].map(stGame), new Map([[1, 10]]))).toEqual([
      { team_id: 1, date: "2026-01-09", power_play_pct: 50, penalty_kill_pct: 50, coveredGames: 9, expectedGames: 10 }
    ]);
  });

  it("reports partial coverage for the selected team only when it is below 100%", () => {
    const partial = buildTeamPerformanceDrivers({
      teamAbbreviation: "T0", teamId: 1,
      fiveOnFiveRows: fiveOnFiveRows.map((row, index) => index === 0 ? { ...row, gp: 9, coveredGames: 9, expectedGames: 10 } : row),
      specialTeamsRows: specialTeamsRows.map((row, index) => index === 0 ? { ...row, coveredGames: 10, expectedGames: 10 } : row)
    });
    expect(partial?.fiveOnFiveCoverage).toEqual({ coveredGames: 9, expectedGames: 10 });
    expect(partial?.specialTeamsCoverage).toBeNull();
    expect(buildTeamPerformanceDrivers({ teamAbbreviation: "T0", teamId: 1, fiveOnFiveRows, specialTeamsRows })?.fiveOnFiveCoverage).toBeNull();
  });
});

describe("special-teams driver (D4)", () => {
  it("is the team's true percentile of its PP+PK standing in the 32-team cohort, not a mean of two percentiles", () => {
    const { fiveOnFive, specialTeams } = thirtyTwoTeamDriverFixture();
    const pp = specialTeams.map((row) => row.power_play_pct);
    const pk = specialTeams.map((row) => row.penalty_kill_pct);
    const standing = specialTeams.map((row) =>
      (midRankPercentile(row.power_play_pct, pp) + midRankPercentile(row.penalty_kill_pct, pk)) / 2);
    const truePercentile = midRankPercentile(standing[0], standing);
    const meanOfPercentiles = standing[0];

    const result = buildTeamPerformanceDrivers({
      teamAbbreviation: "T0", teamId: 1, fiveOnFiveRows: fiveOnFive, specialTeamsRows: specialTeams,
    });
    const driver = result?.drivers.find((d) => d.key === "specialTeams");
    expect(Math.round(truePercentile)).not.toBe(Math.round(meanOfPercentiles));
    expect(driver?.percentile).toBe(Math.round(truePercentile));
    expect(driver?.explanation).toContain("among the league's teams");
  });
});

// Hand-counted fixture: 24 teams in three tied groups of eight. Different GP
// denominators distinguish a per-game ranking from a totals ranking.
const oracleFive = Array.from({ length: 24 }, (_, index) => {
  const group = Math.floor(index / 8);
  const gp = index % 2 === 0 ? 5 : 10;
  const xgf = gp * (group + 1) * 2;
  return { team_abbreviation: "X"+index, date: "2026-04-04", gp,
    xgf, xga: gp * group, gf: xgf * [0.8, 1, 1.2][group] };
});
const oracleSpecial = Array.from({ length: 24 }, (_, index) => {
  const group = Math.floor(index / 4);
  return { team_id: index + 1, date: "2026-04-04",
    power_play_pct: [0.2, 0.2, 20, 20, 30, 30][group],
    penalty_kill_pct: [90, 80, 70, 90, 70, 80][group] };
});
const oracleResult = (index: number, five: Parameters<typeof buildTeamPerformanceDrivers>[0]["fiveOnFiveRows"] = oracleFive,
  specials: Parameters<typeof buildTeamPerformanceDrivers>[0]["specialTeamsRows"] = oracleSpecial) =>
  buildTeamPerformanceDrivers({ teamAbbreviation: "X"+index, teamId: index + 1,
    fiveOnFiveRows: five, specialTeamsRows: specials });
const oracleDriver = (index: number, key: "generation" | "suppression" | "finishing" | "specialTeams") =>
  oracleResult(index)?.drivers.find(driver => driver.key === key);

describe("CW13204 / CW13209 / CW13214 / CW13219 independently counted team driver contract", () => {
  it("CW13204 uses xGF per covered game, exact tied ranks, and source coverage rather than raw identities", () => {
    // Eight equal observations: midranks are 4/24, 12/24 and 20/24.
    expect([0, 1, 8, 16].map(index => oracleDriver(index, "generation"))).toEqual([
      expect.objectContaining({ valueLabel: "2.00 xGF/GP", percentile: 17, status: "concern" }),
      expect.objectContaining({ valueLabel: "2.00 xGF/GP", percentile: 17, status: "concern" }),
      expect.objectContaining({ valueLabel: "4.00 xGF/GP", percentile: 50, status: "neutral" }),
      expect.objectContaining({ valueLabel: "6.00 xGF/GP", percentile: 83, status: "strength" }),
    ]);
    const newer = { ...oracleFive[0], gp: 9, xgf: 18, gf: 14.4, coveredGames: 9, expectedGames: 10 };
    const stale = { ...oracleFive[0], date: "2026-04-01", xgf: 999 };
    const selected = oracleResult(0, [stale, newer, ...oracleFive.slice(1), newer]);
    expect(selected?.drivers[0]).toMatchObject({ valueLabel: "2.00 xGF/GP", percentile: 17 });
    expect(selected?.leagueSample).toBe(24);
    expect(selected?.fiveOnFiveDate).toBe("2026-04-04");
    expect(selected?.fiveOnFiveCoverage).toEqual({ coveredGames: 9, expectedGames: 10 });
    for (const patch of [{ xgf: null }, { gp: 0 }]) {
      expect(oracleResult(0, oracleFive.map((r, i) => i === 23 ? { ...r, ...patch } : r))).toBeNull();
    }
    const extra = { ...oracleFive[23], team_abbreviation: "X24", xgf: null };
    const result = oracleResult(0, [...oracleFive, extra], [...oracleSpecial, { ...oracleSpecial[23], team_id: 25 }]);
    expect(result?.drivers[0]).toMatchObject({ percentile: 17 }); // 24 valid rates
    expect(result?.leagueSample).toBe(25); // identity count, not metric denominator
  });

  it("CW13204 ignores out-of-calendar stale data and refuses conflicting same-team/date duplicates", () => {
    const day = { team_abbreviation: "X0", date: "2026-04-04", gp: 1, xgf: 2, xga: 0, gf: 2 };
    const expected = new Map([["X0", new Map([[day.date, 1]])]]);
    expect(aggregateTeamFiveOnFive([day, day, { ...day, date: "2026-04-01", xgf: 999 }], expected)).toEqual([
      { ...day, coveredGames: 1, expectedGames: 1 }
    ]);
    expect(() => aggregateTeamFiveOnFive([day, { ...day, xgf: 99 }], expected)).toThrow("Conflicting");
  });

  it("CW13209 reverses only xGA direction within an unchanged cohort and honors zero and ties", () => {
    expect([0, 1, 8, 16].map(index => oracleDriver(index, "suppression"))).toEqual([
      expect.objectContaining({ valueLabel: "0.00 xGA/GP", percentile: 83, status: "strength" }),
      expect.objectContaining({ valueLabel: "0.00 xGA/GP", percentile: 83, status: "strength" }),
      expect.objectContaining({ valueLabel: "1.00 xGA/GP", percentile: 50, status: "neutral" }),
      expect.objectContaining({ valueLabel: "2.00 xGA/GP", percentile: 17, status: "concern" }),
    ]);
    expect(oracleDriver(0, "suppression")?.explanation).toContain("lower is better");
    expect(oracleResult(0, oracleFive.map((r, i) => i === 23 ? { ...r, xga: null } : r))).toBeNull();
  });

  it("CW13214 separates actual/expected finishing ratios from rank and withholds zero denominator", () => {
    expect([0, 8, 16].map(index => oracleDriver(index, "finishing"))).toEqual([
      expect.objectContaining({ valueLabel: "80.0% GF/xGF", percentile: 17, status: "concern" }),
      expect.objectContaining({ valueLabel: "100.0% GF/xGF", percentile: 50, status: "neutral" }),
      expect.objectContaining({ valueLabel: "120.0% GF/xGF", percentile: 83, status: "strength" }),
    ]);
    expect(oracleDriver(8, "finishing")?.explanation).toContain("not a permanent talent claim");
    expect(oracleResult(0, oracleFive.map((r, i) => i === 0 ? { ...r, xgf: 0 } : r))).toBeNull();
    expect(oracleResult(0, oracleFive.map((r, i) => i === 0 ? { ...r, gf: 0 } : r))?.drivers[2].valueLabel).toBe("0.0% GF/xGF");
  });

  it("CW13219 preserves literal percentage points, uses tied composite standings, and refuses missing PP or PK", () => {
    // Six groups of four. PP ranks 16.67,16.67,50,50,83.33,83.33;
    // PK ranks 83.33,50,16.67,83.33,16.67,50. Composite midranks
    // occupy 4/24,12/24,20/24 after the second ranking.
    expect([0, 4, 8, 12, 16, 20].map(i => oracleDriver(i, "specialTeams")?.percentile)).toEqual([50,17,17,83,50,83]);
    expect(oracleDriver(4, "specialTeams")).toMatchObject({ valueLabel: "PP 0.2% · PK 80.0%", percentile: 17, status: "concern" });
    expect(oracleDriver(8, "specialTeams")).toMatchObject({ valueLabel: "PP 20.0% · PK 70.0%" });
    for (const patch of [{ power_play_pct: null }, { penalty_kill_pct: null }]) {
      expect(oracleResult(0, oracleFive, oracleSpecial.map((r, i) => i === 23 ? { ...r, ...patch } : r))).toBeNull();
    }
    expect(oracleResult(4, oracleFive, [...oracleSpecial, { ...oracleSpecial[4], date: "2026-04-01", power_play_pct: 100 }])?.drivers[3].valueLabel).toBe("PP 0.2% · PK 80.0%");
  });
});

it("CW13217 excludes a missing PK from both sides of the aligned team composite, even with 24 complete peers", () => {
  // The extra team has a valid PP value but no PK, so the *common* cohort
  // must still be 24 (not 25). A PK-only denominator check would miss this.
  const extraFive = { ...oracleFive[23], team_abbreviation:"X24" };
  const missingPk = { ...oracleSpecial[23], team_id:25, power_play_pct:99, penalty_kill_pct:null };
  const result = oracleResult(4,[...oracleFive,extraFive],[...oracleSpecial,missingPk]);
  expect(result?.leagueSample).toBe(24);
  // Group B has PP rank 4/24 and PK rank12/24. Equal average is 1/3.
  // Groups B/C tie for lowest combined standing, second rank 4/24 ->17.
  // Weighting PK twice gives group B a distinct 8/24 standing rank ->33.
  expect(result?.drivers[3]).toMatchObject({ percentile:17, valueLabel:"PP 0.2% · PK 80.0%", status:"concern" });
  expect(result?.drivers[3].percentile).not.toBe(33);
  expect(oracleResult(24,[...oracleFive,extraFive],[...oracleSpecial,missingPk])).toBeNull();
});
