import { describe, expect, it } from "vitest";
import { ledgerRow } from "../../__tests__/fixtures/forgeAccountabilityFixture";
import type { FixtureRow } from "../../__tests__/fixtures/postgrestFixture";
import { etDate, recentWindow } from "./accountabilityContract";
import { toFact } from "./accountabilityData.server";
import { biasLabel, calibrationBins, coverageOf, dailyTrend, driftPoints, driftSegments, errorSummary, evidenceOf, gameRow, isMoved, outcomeCounts, pairedSummary, rowStatus, shownRows, sortRows, statErrors, totalRows, varianceBins } from "./accountabilityMetrics";

const TODAY = "2026-12-14";
const shown = (...rows: FixtureRow[]) => shownRows(rows.map(row => toFact(ledgerRow(row))), TODAY);
const game = (player_id: number, exp: number, act: number | null, over: FixtureRow = {}) => ({ player_id, exp_fantasy_points: String(exp), act_fantasy_points: act === null ? null : String(act), ...over });
const naive = (player_id: number, exp: number, act: number | null, over: FixtureRow = {}) => game(player_id, exp, act, { source: "naive_last5", ...over });
const NONE = { graded: 0, satOut: 0, waiting: 0, noResult: 0, incomplete: 0, noNumber: 0, noNumberDressed: 0, reportedOut: 0, reportedOutPlayed: 0, missingStat: 0, moved: 0 };
const names = { team: (id: number) => `T${id}`, player: (id: number) => ({ name: id === 3 ? null : `Player ${id}`, position: "C" }) };

describe("error figures", () => {
  it("computes MAE, RMSE and bias as projected minus actual", () => {
    // Errors: +2, -1, -4.
    const summary = errorSummary(shown(game(1, 3, 1), game(2, 1, 2), game(3, 2, 6)));
    expect(summary).toMatchObject({ n: 3, mae: 2.3333, rmse: 2.6458, bias: -1, biasLabel: "under", meanProjected: 2, meanActual: 3 });
  });
  it("labels bias by the figure as printed, to two places", () => {
    // 0.046 prints as 0.05; 0.044 prints as 0.04.
    expect([biasLabel(0.05), biasLabel(-0.05), biasLabel(0.046), biasLabel(-0.046), biasLabel(0.044), biasLabel(-0.044), biasLabel(null)]).toEqual(["over", "under", "over", "under", "even", "even", null]);
  });
  it("returns unknown, never zero, when nothing is graded", () => {
    expect(errorSummary([])).toEqual({ n: 0, mae: null, rmse: null, bias: null, biasLabel: null, meanProjected: null, meanActual: null });
    expect(pairedSummary([])).toEqual({ n: 0, forgeMae: null, baselineMae: null, sameTarget: false, closer: null });
    expect(varianceBins([], "skater")).toEqual([]);
  });
  it("reads numeric text and keeps an unparseable value unknown", () => {
    expect(toFact(ledgerRow({ exp_fantasy_points: "1.2500", act_fantasy_points: "" }))).toMatchObject({ projected: 1.25, actual: null });
  });
});

describe("who is graded", () => {
  const phantomV2 = game(8, 5, 0, { dressed: false }), phantomV1 = game(9, 5, null, { dressed: false });
  it("a proven sit-out moves no accuracy number, stored as 0 points or as nothing", () => {
    const base = shown(game(1, 3, 1), naive(1, 4, 1)), withPhantoms = shown(game(1, 3, 1), naive(1, 4, 1), phantomV2, phantomV1, naive(8, 6, null, { dressed: false }));
    expect(errorSummary(withPhantoms)).toEqual(errorSummary(base));
    expect(pairedSummary(withPhantoms)).toEqual(pairedSummary(base));
    expect(statErrors(withPhantoms, "skater")).toEqual(statErrors(base, "skater"));
    expect(varianceBins(withPhantoms, "skater")).toEqual(varianceBins(base, "skater"));
    expect(outcomeCounts(withPhantoms)).toEqual({ ...NONE, graded: 1, satOut: 2 });
  });
  it("splits unsettled rows into waiting and no result at the settle job's three-day limit", () => {
    const open = { settled: false, dressed: null, projected: 1, actual: null, reportedOut: false };
    expect(rowStatus({ ...open, servedDate: "2026-12-11" }, TODAY)).toBe("waiting");
    expect(rowStatus({ ...open, servedDate: "2026-12-10" }, TODAY)).toBe("no_result");
  });
  it("counts a dressed player with a missing value as incomplete, not as graded", () => {
    const rows = shown(game(1, 3, null));
    expect(outcomeCounts(rows)).toMatchObject({ graded: 0, incomplete: 1 });
    expect(errorSummary(rows).n).toBe(0);
  });
  it("grades the exact number when both kinds were saved, whichever was closer and in either order, and counts the case", () => {
    // Actual 1: once the exact number is the closer one, once the re-aimed number is.
    for (const [exact, reaimed] of [[3, 9], [9, 1]]) for (const order of [["bridge_exact", "bridge_reaimed"], ["bridge_reaimed", "bridge_exact"]]) {
      const rows = shown(...order.map(source => game(1, source === "bridge_exact" ? exact : reaimed, 1, { source })), game(2, 1, 1));
      expect(rows).toHaveLength(2);
      expect(rows[0].projected).toBe(exact);
      expect(evidenceOf([], rows, TODAY).twoNumbers).toBe(1);
    }
  });
  it("grades the later number when the same kind was saved twice: the save replaces the row", () => {
    // The ledger key is (date, player, game, source), so a second save of one source overwrites the first.
    const table = new Map<string, FixtureRow>();
    for (const row of [game(1, 3, 1), game(1, 5, 1)].map(ledgerRow)) table.set([row.served_date, row.player_id, row.game_id, row.source].join(), row);
    const rows = shownRows([...table.values()].map(toFact), TODAY);
    expect([rows.length, rows[0].projected, rows[0].twoNumbers]).toEqual([1, 5, false]);
  });
  it("keeps re-aimed projections when no exact one exists", () => {
    expect(gameRow(shown(game(1, 3, 1, { source: "bridge_reaimed" }))[0], names).reaimed).toBe(true);
  });
});

describe("rows without a FORGE number", () => {
  const blank = (player_id: number, over: FixtureRow = {}) => game(player_id, 0, 1, { exp_fantasy_points: null, ...over });
  const base = [game(1, 3, 1), naive(1, 4, 1), game(2, 2, 0, { dressed: false })];
  const blanks = [blank(5), blank(6, { dressed: false, act_fantasy_points: "0" }), blank(7, { settled_at: null, dressed: null, act_fantasy_points: null }), naive(5, 2, 1)];
  it("has its own status, dressed or not, settled or not, and enters no other count", () => {
    const rows = shown(...base, ...blanks);
    expect(rows.filter(row => row.playerId >= 5).map(row => row.status)).toEqual(["no_number", "no_number", "no_number"]);
    expect(outcomeCounts(rows)).toEqual({ ...NONE, graded: 1, satOut: 1, noNumber: 3, noNumberDressed: 1 });
  });
  it("moves no figure, chart, comparison or stat", () => {
    const without = shown(...base), withBlanks = shown(...base, ...blanks);
    expect(errorSummary(withBlanks)).toEqual(errorSummary(without));
    expect(pairedSummary(withBlanks)).toEqual(pairedSummary(without));
    expect(statErrors(withBlanks, "skater")).toEqual(statErrors(without, "skater"));
    expect(varianceBins(withBlanks, "skater")).toEqual(varianceBins(without, "skater"));
    expect(dailyTrend(withBlanks, "2026-12-10")).toEqual(dailyTrend(without, "2026-12-10"));
  });
  it("uses the kind that has a number, in either order, and does not call that two numbers", () => {
    for (const order of [["bridge_exact", "bridge_reaimed"], ["bridge_reaimed", "bridge_exact"]]) {
      const [row] = shown(...order.map(source => source === "bridge_exact" ? blank(1) : game(1, 2.5, 1, { source })));
      expect([row.status, row.projected, row.twoNumbers]).toEqual(["graded", 2.5, false]);
    }
  });
  it("shows the player's row and result but no miss, and leaves his totals without figures", () => {
    const rows = shown(blank(5));
    expect(gameRow(rows[0], names)).toMatchObject({ status: "no_number", projected: null, actual: 1, variance: null, error: null });
    expect(totalRows(rows, names)[0]).toMatchObject({ games: 0, projected: null, mae: null, satOut: 0, unsettled: 0 });
  });
  it("a date with only blank rows counts as not captured", () => {
    const schedule = [{ gameId: 2026020001, date: "2026-12-10", homeTeamId: 10, awayTeamId: 8 }];
    expect(evidenceOf(schedule, shown(blank(5)), TODAY)).toMatchObject({ recordedGames: 0, missingDates: ["2026-12-10"], partialDates: [] });
  });
});

describe("a skater reported out before the save", () => {
  const out = (player_id: number, act: number | null, over: FixtureRow = {}) => game(player_id, 0, act, { participation_probability: "0", ...over }), blank = { exp_fantasy_points: null }, open = { settled_at: null, dressed: null };
  it("has his own count unless he dressed; then his 0 is graded and marked", () => {
    const rows = shown(out(1, 0, { dressed: false }), out(2, null, open), out(3, 4), out(4, 0, { dressed: false, ...blank }), game(5, 2, 0, { dressed: false }));
    expect(rows.map(row => row.status)).toEqual(["reported_out", "reported_out", "graded", "reported_out", "sat_out"]);
    expect(outcomeCounts(rows)).toEqual({ ...NONE, graded: 1, satOut: 1, reportedOut: 3, reportedOutPlayed: 1 });
    expect(errorSummary(rows)).toMatchObject({ n: 1, bias: -4 });
    expect(gameRow(rows[2], names)).toMatchObject({ status: "graded", reportedOut: true });
  });
  it("has no number to grade when his points were empty and he played", () => expect(shown(out(1, 4, blank))[0].status).toBe("no_number"));
  it("is told by the saved chance to play, not by a 0, and only on FORGE's own row", () => {
    expect(shown(game(1, 0, 0, { dressed: false }))[0].status).toBe("sat_out");
    expect(pairedSummary(shown(game(1, 2, 1), naive(1, 3, 1, { participation_probability: "0" })))).toMatchObject({ n: 1, baselineMae: 2 });
  });
});

describe("a player traded between two saves of one day", () => {
  const team = (game_id: number, team_id: number, over: FixtureRow = {}) => game(1, 2, 3, { game_id, team_id, ...over }), sat = { dressed: false, act_fantasy_points: "0" };
  it("counts once: the game he dressed for, in either order", () => {
    for (const [first, second] of [[{}, sat], [sat, {}]]) {
      const rows = shown(team(1, 10, first), team(2, 6, second));
      expect(rows.map(row => row.status)).toEqual(["graded"]);
      expect(outcomeCounts(rows)).toEqual({ ...NONE, graded: 1 });
    }
  });
  it("keeps one row while neither game is settled", () => {
    const open = { settled_at: null, dressed: null, act_fantasy_points: null };
    expect(shown(team(1, 10, open), team(2, 6, open)).map(row => row.gameId)).toEqual([2]);
  });
});

describe("a game moved after its save", () => {
  const both = [game(1, 3, 1, { served_date: "2026-12-10" }), game(1, 5, 1, { served_date: "2026-12-11" }), naive(1, 4, 1, { served_date: "2026-12-10" }), naive(1, 4, 1, { served_date: "2026-12-11" })].map(row => toFact(ledgerRow(row)));
  const on = (date: string) => shownRows(both, TODAY, new Map([[2026020001, date]]));
  it("is graded once, from the save of the day it was played", () => {
    expect(on("2026-12-11").map(row => [row.servedDate, row.status])).toEqual([["2026-12-10", "moved"], ["2026-12-11", "graded"]]);
    expect(errorSummary(on("2026-12-11"))).toMatchObject({ n: 1, mae: 4 });
    expect(pairedSummary(on("2026-12-11")).n).toBe(1);
    expect(outcomeCounts(on("2026-12-11"))).toEqual({ ...NONE, graded: 1, moved: 1 });
    expect(totalRows(on("2026-12-11"), names)).toMatchObject([{ games: 1, projected: 5, actual: 1 }]);
    expect(statErrors(on("2026-12-11"), "skater")).toEqual(statErrors(on("2026-12-11").slice(1), "skater"));
    expect(dailyTrend(on("2026-12-11"), "2026-12-10").map(point => point.date)).toEqual(["2026-12-11"]);
  });
  it("leaves an earlier save ungraded while the new date is still ahead", () => {
    expect(on("2027-01-05").map(row => row.status)).toEqual(["moved", "moved"]);
    expect(gameRow(on("2027-01-05")[0], names)).toMatchObject({ projected: 3, actual: null, variance: null });
  });
  it("shows only the save of the row's own date among its checkpoints", () => {
    expect(["2026-12-10", "2026-12-11"].map(date => driftPoints(both, date).map(point => point.projected))).toEqual([[null, null, null, 3], [null, null, null, 5]]);
  });
  it("treats a game called off with no new date the same way", () => expect(shownRows(both, TODAY, new Map([[2026020001, null]])).map(row => row.status)).toEqual(["moved", "moved"]));
  it("takes a game with no known date as played when it was saved", () => expect(isMoved({ gameId: 9, servedDate: "2026-12-10" }, new Map())).toBe(false));
});

describe("Eastern dates", () => {
  it("treats a late game as the Eastern date it was played on and drops other days' projections", () => {
    // 10:30 p.m. ET on Dec 10 is Dec 11 in UTC.
    expect(shown({ served_date: "2026-12-10", scheduled_at: "2026-12-11T03:30:00+00:00" })).toHaveLength(1);
    expect(shown({ served_date: "2026-12-09", scheduled_at: "2026-12-11T03:30:00+00:00" })).toHaveLength(0);
  });
  it("handles both sides of midnight and of the November clock change", () => {
    expect([etDate("2026-10-31T03:59:59Z"), etDate("2026-10-31T04:00:00Z"), etDate("2026-11-02T04:59:59Z"), etDate("2026-11-02T05:00:00Z")])
      .toEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);
  });
  it("ends the default range yesterday and never starts it before the ledger", () => {
    expect(recentWindow("2026-12-22", 30)).toEqual({ start: "2026-11-22", end: "2026-12-21" });
    expect(recentWindow("2026-10-25", 30)).toEqual({ start: "2026-10-22", end: "2026-10-24" });
    expect(recentWindow("2026-12-22", 1)).toEqual({ start: "2026-12-21", end: "2026-12-21" });
  });
});

describe("last-five comparison", () => {
  it("uses the same player-games on both sides", () => {
    // Player 2 has no baseline: FORGE's 10-point miss there must not enter the comparison.
    const rows = shown(game(1, 3, 1), naive(1, 5, 1), game(2, 11, 1), game(3, 2, 2), naive(3, 1, 2));
    expect(pairedSummary(rows)).toMatchObject({ n: 2, forgeMae: 1, baselineMae: 2.5 });
    expect(errorSummary(rows).n).toBe(3);
  });
  it("names no winner when the two rows were saved with different bases", () => {
    // The saved labels differ. Rows without a stored basis derive the same.
    for (const stored of [{}, { forecast_basis: "unconditional" }]) expect(pairedSummary(shown(game(1, 1, 1, stored), naive(1, 9, 1)))).toMatchObject({ n: 1, sameTarget: false, closer: null });
  });
  it("names the closer number only when both forecast the same thing", () => {
    const goalie = { player_class: "goalie" }, pair = (exp: number, baseline: number) => pairedSummary(shown(game(1, exp, 1, goalie), naive(1, baseline, 1, goalie)));
    expect([pair(1, 9), pair(4, 2), pair(3, -1)].map(row => [row.sameTarget, row.closer])).toEqual([[true, "forge"], [true, "baseline"], [true, "even"]]);
    expect(pairedSummary(shown(game(1, 1, 1, goalie), naive(1, 9, 1, { ...goalie, forecast_basis: "conditional_dressed" }))).closer).toBeNull();
  });
  it("drops a pair whose two rows disagree about the result", () => {
    expect(pairedSummary(shown(game(1, 4, 1), naive(1, 2, 3))).n).toBe(0);
  });
});

describe("trend, calibration, spread and per-stat errors", () => {
  it("pools seven calendar days by player-game and waits for a full week", () => {
    const on = (served_date: string, id: number, exp: number) => game(id, exp, 0, { served_date });
    const trend = dailyTrend(shown(on("2026-12-01", 1, 1), on("2026-12-01", 2, 1), on("2026-12-01", 3, 1), on("2026-12-07", 1, 5), on("2026-12-08", 1, 5)), "2026-12-01");
    expect(trend.map(point => [point.date, point.n, point.mae, point.rollingMae, point.rollingDays])).toEqual([["2026-12-01", 3, 1, null, 0], ["2026-12-07", 1, 5, 2, 2], ["2026-12-08", 1, 5, 5, 2]]);
  });
  it("never calls one day an average, and breaks at a date that was not saved or has nothing graded", () => {
    const on = (served_date: string, over: FixtureRow = {}) => game(1, 2, 1, { served_date, ...over });
    const trend = dailyTrend(shown(on("2026-11-20"), on("2026-12-08"), on("2026-12-09"), on("2026-12-11"), on("2026-12-12", { exp_fantasy_points: null })), "2026-11-20", ["2026-12-10"]);
    expect(trend.map(point => [point.date, point.n, point.mae, point.rollingMae, point.rollingDays])).toEqual([["2026-11-20", 1, 1, null, 0], ["2026-12-08", 1, 1, null, 0], ["2026-12-09", 1, 1, 1, 2],
      ["2026-12-10", 0, null, null, 0], ["2026-12-11", 1, 1, 1, 3], ["2026-12-12", 0, null, null, 0]]);
  });
  it("shows a date with only sit-outs as having no average", () => {
    expect(dailyTrend(shown(game(1, 5, 0, { dressed: false })), "2026-12-10")).toEqual([{ date: "2026-12-10", n: 0, mae: null, bias: null, rollingMae: null, rollingBias: null, rollingDays: 0 }]);
  });
  it("groups by projection only, keeps ties together and needs 100 games", () => {
    const rows = (n: number, exp: (i: number) => number) => shown(...Array.from({ length: n }, (_, i) => game(i + 1, exp(i), 2)));
    expect(calibrationBins(rows(99, i => i))).toEqual([]);
    const bins = calibrationBins(rows(100, i => i));
    expect(bins).toHaveLength(10);
    expect(bins[0]).toEqual({ bin: 1, n: 10, projected: 4.5, actual: 2, minProjected: 0, maxProjected: 9 });
    expect(calibrationBins(rows(100, () => 3))).toHaveLength(1);
  });
  it("centres the spread on zero with open ends and loses no game", () => {
    const bins = varianceBins(shown(game(1, 1, 1), game(2, 1.49, 1), game(3, 1.5, 1), game(4, 0.5, 1), game(5, 0.49, 1), game(6, 50, 1), game(7, 0, 50)), "skater");
    const at = (from: number | null) => bins.find(bin => bin.from === from)?.n;
    expect([at(-0.5), at(0.5), at(-1.5), at(null), bins.at(-1)]).toEqual([3, 1, 1, 1, { from: 7.5, to: null, n: 1 }]);
    expect(bins.reduce((n, bin) => n + bin.n, 0)).toBe(7);
  });
  it("scores each stat on the headline's own games", () => {
    const [goals, assists] = statErrors(shown(game(1, 1, 1, { exp_goals: "0.5", act_goals: "1" }), game(2, 1, 1, { exp_goals: "0.5", act_goals: "0", exp_assists: "1", act_assists: null })), "skater");
    expect(goals).toMatchObject({ label: "G", n: 2, meanProjected: 0.5, meanActual: 0.5, mae: 0.5, bias: 0, biasLabel: "even" });
    expect(assists).toMatchObject({ n: 0, mae: null });
  });
  it("scores goalie wins and shutouts from their probabilities", () => {
    const rows = shown(game(1, 5, 9, { player_class: "goalie", exp_win_prob: "0.6", act_win: 1, exp_shutout_prob: "0.1", act_shutout: 0 }));
    expect(statErrors(rows, "goalie").slice(2)).toMatchObject([{ label: "W", mae: 0.4, bias: -0.4 }, { label: "SO", mae: 0.1, bias: 0.1 }]);
  });
});

describe("coverage and missing evidence", () => {
  // One game, 18 skaters a side. Players 1 to 18 are at home, 101 to 118 away.
  const GAME = { gameId: 2026020001, date: "2026-12-10", homeTeamId: 10, awayTeamId: 8 }, sides = [[1, 10], [101, 8]] as const;
  const list = (servedDate = "2026-12-10", gameId = GAME.gameId) => sides.flatMap(([first, teamId]) => Array.from({ length: 18 }, (_, i) => ({ servedDate, gameId, playerId: first + i, playerClass: "skater" as const, teamId })));
  const covered = (universe: ReturnType<typeof list>, rows: FixtureRow[], schedule = [GAME]) => { const saved = rows.map(row => toFact(ledgerRow(row))); return coverageOf(universe, shownRows(saved, TODAY), saved, schedule, "skater"); };
  const waiting = { settled_at: null, dressed: null, act_fantasy_points: null };
  it("list complete, results still waiting: coverage is known, and nothing waiting is graded", () => {
    const rows = [game(1, 2, null, waiting), game(2, 2, null, waiting), naive(3, 2, null, waiting)], shownNow = shown(...rows);
    expect(covered(list(), rows)).toEqual({ state: "known", eligible: 36, forecast: 2, share: 0.0556, completeDates: 1, dates: 1, positionUnknown: 0 });
    expect([outcomeCounts(shownNow), errorSummary(shownNow).n]).toEqual([{ ...NONE, noResult: 2 }, 0]);
  });
  it("covers only players with a FORGE projection: a blank row or a reported-out 0 is listed, not covered", () => {
    const rows = [game(1, 2, 1), game(2, 2, 1, { exp_fantasy_points: null }), game(3, 2, 0, { exp_fantasy_points: null, dressed: false }), game(4, 0, 0, { participation_probability: "0", dressed: false }), game(5, 0, 3, { participation_probability: "0" })];
    expect(covered(list(), rows)).toMatchObject({ state: "known", eligible: 36, forecast: 1 });
  });
  it("counts a player listed for both teams after a trade once", () => {
    const traded = { ...list()[0], teamId: 8 as const };
    expect(covered([...list(), traded], [game(1, 2, 1)])).toMatchObject({ state: "known", eligible: 36, forecast: 1 });
  });
  it("list incomplete, every result in: coverage is unavailable", () => {
    const rows = [game(1, 2, 1), game(2, 2, 1)];
    for (const short of [list().filter(row => row.playerId !== 18), list().filter(row => row.teamId === 10), list().filter(row => row.playerId !== 2).concat({ ...list()[0], playerId: 50 })])
      expect(covered(short, rows)).toMatchObject({ state: "incomplete", eligible: null, forecast: null, share: null, completeDates: 0, dates: 1 });
  });
  it("both complete: the same coverage as while waiting, because results never enter it", () => {
    const settled = covered(list(), [game(1, 2, 1), game(2, 2, 0, { dressed: false }), naive(3, 2, 1)]);
    expect(settled).toEqual(covered(list(), [game(1, 2, null, waiting), game(2, 2, null, waiting), naive(3, 2, null, waiting)]));
    expect(settled.share).toBe(0.0556);
  });
  it("neither: a missing list is unavailable, never 100% from the ledger", () => {
    expect(covered([], [game(1, 2, null, waiting)])).toMatchObject({ state: "missing", share: null, completeDates: 0, dates: 1 });
    expect(coverageOf([], [], [], [], "skater")).toMatchObject({ state: "missing", share: null });
  });
  it("one bad date in the range is enough, and a list for an unscheduled date proves nothing", () => {
    const rows = [game(1, 2, 1)], second = { ...GAME, gameId: 2026020002, date: "2026-12-12" };
    expect(covered(list(), rows, [GAME, second])).toMatchObject({ state: "missing", completeDates: 1, dates: 2 });
    expect(covered([...list(), ...list("2026-12-12", second.gameId)], rows, [GAME, second])).toMatchObject({ state: "known", eligible: 72, forecast: 1 });
    expect(covered(list(), rows, [])).toMatchObject({ state: "incomplete", share: null });
  });
  it("names finished dates with games but no projections, and does not blame today", () => {
    expect(evidenceOf([{ ...GAME }, { ...GAME, gameId: 4 }, { ...GAME, gameId: 5, date: "2026-12-12" }, { ...GAME, gameId: 6, date: TODAY }], shown(game(1, 1, 1)), TODAY))
      .toEqual({ scheduledGames: 3, recordedGames: 1, missingDates: ["2026-12-12"], partialDates: ["2026-12-10"], twoNumbers: 0 });
  });
});

describe("rows, totals and drift", () => {
  it("shows no actual for a sit-out even though 0 is stored", () => {
    expect(gameRow(shown(game(1, 5, 0, { dressed: false }))[0], names)).toMatchObject({ status: "sat_out", projected: 5, actual: null, variance: null, error: null });
  });
  it("carries the times that were kept and leaves a missing one empty", () => {
    const row = gameRow(shown({ issued_at: null }, naive(9000001, 1, 1, { issued_at: "2026-12-10T12:40:30+00:00" }))[0], names);
    expect(row).toMatchObject({ issuedAt: null, savedAtInferred: "2026-12-10T12:40:30+00:00" });
    expect(gameRow(shown({})[0], names)).toMatchObject({ issuedAt: "2026-12-10T10:05:00+00:00", savedAtInferred: null });
    // created_at survives an overwrite and updated_at moves at settlement, so neither is ever read or shown.
    expect(Object.keys(row).join()).not.toMatch(/created|updated|captured/i);
  });
  it("adds up a player's graded games and keeps sit-outs and open games apart", () => {
    const on = (served_date: string, over: FixtureRow) => ({ ...over, served_date });
    const [row] = totalRows(shown(on("2026-12-01", game(1, 3, 1)), on("2026-12-01", naive(1, 2, 1)), on("2026-12-03", game(1, 2, 6, { team_id: 6 })), on("2026-12-05", game(1, 9, 0, { dressed: false, team_id: 6 })),
      on("2026-12-13", game(1, 9, null, { dressed: null, settled_at: null, team_id: 6 }))), names);
    expect(row).toEqual({ playerId: 1, player: "Player 1", position: "C", team: "T10/T6", games: 2, projected: 5, actual: 7, variance: -2, mae: 3, bias: -1, rmse: 3.1623,
      matchedGames: 1, matchedForgeMae: 2, matchedBaselineMae: 1, satOut: 1, unsettled: 1, fewGames: true });
  });
  it("leaves a player with no graded game without totals", () => {
    expect(totalRows(shown(game(1, 5, 0, { dressed: false })), names)[0]).toMatchObject({ games: 0, projected: null, variance: null, mae: null, satOut: 1, fewGames: false });
  });
  it("reports only checkpoints that were recorded", () => {
    const fact = (served_date: string, exp: number) => toFact(ledgerRow({ served_date, scheduled_at: "2026-12-11T00:00:00+00:00", exp_fantasy_points: String(exp) }));
    expect(driftPoints([fact("2026-12-10", 3)], "2026-12-10")).toEqual([{ leadDays: 6, projected: null, captured: false }, { leadDays: 3, projected: null, captured: false },
      { leadDays: 1, projected: null, captured: false }, { leadDays: 0, projected: 3, captured: true }]);
    expect(driftPoints([fact("2026-12-07", 2), fact("2026-12-10", 3)], "2026-12-10").map(point => point.projected)).toEqual([null, 2, null, 3]);
  });
  it("breaks the line at a missing checkpoint: no zero, no carried value, no join across the gap", () => {
    const at = (leadDays: number, projected: number | null) => ({ leadDays, projected, captured: projected !== null });
    const gap = [at(6, 1), at(3, 2), at(1, null), at(0, 4)];
    expect(driftSegments(gap).map(([from, to]) => [from.leadDays, to.leadDays])).toEqual([[6, 3]]);
    expect(driftSegments([at(6, null), at(3, 2), at(1, 3), at(0, 4)]).map(([from, to]) => [from.leadDays, to.leadDays])).toEqual([[3, 1], [1, 0]]);
    expect(driftSegments([at(6, null), at(3, null), at(1, null), at(0, 4)])).toEqual([]);
  });
  it("sorts unknown values last in both directions", () => {
    const rows = [{ v: 1 }, { v: null }, { v: 3 }];
    expect(sortRows(rows, "v", "asc", () => 0).map(row => row.v)).toEqual([1, 3, null]);
    expect(sortRows(rows, "v", "desc", () => 0).map(row => row.v)).toEqual([3, 1, null]);
  });
});
