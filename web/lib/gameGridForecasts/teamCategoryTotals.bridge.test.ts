// The planner's own line builder feeding the team totals. Made-up data only.
import { describe, expect, it } from "vitest";
import { forecastCalendarPolicy } from "lib/player-forecasts/contributions";
import { buildForgeDailyBridgeForecasts, type ForgeDailyBridgeInputs } from "lib/rosterScheduleData/forgeDailyBridge";
import type { PlanningGame, PlanningPlayer } from "lib/rosterScheduleOptimizer/planningTypes";
import { buildTeamCategoryTotals, type LineupRow } from "./teamCategoryTotals";

const now = new Date("2026-12-29T15:00:00Z");
const ids = Array.from({ length: 18 }, (_, i) => i + 1);
const players: PlanningPlayer[] = ids.map(i => ({ id: `p${i}`, nhlId: 1000 + i, nhlTeamId: 10, rosterRevision: `r${i}`, name: `Skater ${i}`,
  teamAbbreviation: "TOR", eligiblePositions: ["C"], playerClass: "skater", availability: "unknown", ownership: null, canDrop: null,
  holdValue: null, reserveEligibility: [] }));
const game = (id: string, date: string, startsAt: string): PlanningGame => ({ id, date, startsAt, scheduleRevision: `s${id}`,
  teamAbbreviation: "TOR", opponent: "MTL", home: true, status: "scheduled" });
const games = [game("1", "2026-12-29", "2026-12-30T00:00:00Z"), game("2", "2026-12-31", "2027-01-01T00:00:00Z")];
const row = (i: number) => ({ run_id: "run-own", as_of_date: "2026-12-29", horizon_games: 1, game_id: 1, player_id: 1000 + i, team_id: 10,
  proj_goals_es: 0.12, proj_goals_pp: 0.04, proj_goals_pk: null, proj_assists_es: 0.2, proj_assists_pp: 0.06, proj_assists_pk: null,
  proj_shots_es: 1.3, proj_shots_pp: 0.3, proj_shots_pk: null, proj_toi_es_seconds: 880, proj_toi_pp_seconds: 120, proj_toi_pk_seconds: null,
  proj_hits: 1.2, proj_blocks: 0.8, proj_pim: 0.5, proj_plus_minus: null, availability_state: "projected_lineup", availability_game_id: "1" });
const lineupRows: LineupRow[] = ids.map(i => ({ run_id: "run-own", game_id: 1, player_id: 1000 + i, team_id: 10,
  availability_state: "projected_lineup", availability_game_id: "1" }));
function planner() {
  const built = buildForgeDailyBridgeForecasts({ runs: [{ run_id: "run-own", as_of_date: "2026-12-29", created_at: "2026-12-29T10:00:00Z",
    git_sha: "abc", external_input_proven: true }], skaters: ids.map(row), goalies: [] },
    players, games, now, 20262027, forecastCalendarPolicy(14));
  // planning.ts restricts only issued revisions, then serves the bridge's rows as built.
  return { forecasts: built.forecasts, editions: built.editions };
}
const totals = (served: ReturnType<typeof planner>) =>
  buildTeamCategoryTotals({ now, players, games, forecasts: served.forecasts, editions: served.editions ?? [], runRows: lineupRows });

describe("team totals from the planner's lines", () => {
  it("sums the planner's own values, unchanged, for the game the run projected", () => {
    const served = planner();
    const planned = served.forecasts.filter(line => line.gameId === "1");
    const sum = (key: string) => Math.round(planned.reduce((total, line) => total + line.stats[key]!, 0) * 10 + 1e-6) / 10;
    const [first] = totals(served).games;
    expect(planned).toHaveLength(18);
    expect(Object.fromEntries(Object.entries(first.categories).map(([key, c]) => [key, [c.value, c.status]]))).toEqual({
      G: [sum("GOALS"), "total"], A: [sum("ASSISTS"), "total"], SOG: [sum("SHOTS_ON_GOAL"), "total"], PPP: [sum("PP_POINTS"), "total"],
      HIT: [sum("HITS"), "total"], BLK: [sum("BLOCKED_SHOTS"), "total"], PIM: [sum("PENALTY_MINUTES"), "total"] });
    expect(first.categories.G.value).toBe(2.9);
  });

  it("shows no forecast for a later game although the planner moves lines there", () => {
    const served = planner();
    expect(served.forecasts.some(line => line.gameId === "2" && line.stats.GOALS !== null)).toBe(true);
    const later = totals(served).games[1];
    expect(later).toMatchObject({ gameId: 2, edition: null });
    for (const category of Object.values(later.categories)) expect(category).toMatchObject({ value: null, status: "no_forecast" });
  });

  it("keeps the forecast unchanged without a later report", () => {
    const served = planner();
    expect(served.forecasts.find(line => line.playerId === "p1" && line.gameId === "1")!.stats.GOALS).toBeGreaterThan(0);
    const [first] = totals(served).games;
    expect(first.categories.G).toMatchObject({ value: 2.9, status: "total", counted: 18, expected: 18 });
    expect(first.ruledOut).toEqual([]);
  });
});

const RUN = { run_id: "run-own", as_of_date: "2026-12-29", created_at: "2026-12-29T10:00:00Z", git_sha: "abc", external_input_proven: true };
function built(inputs: Partial<ForgeDailyBridgeInputs> & { skaters: Record<string, unknown>[] }, extra: PlanningPlayer[] = []) {
  const all = [...players, ...extra];
  const result = buildForgeDailyBridgeForecasts({ runs: [RUN], goalies: [], ...inputs },
    all, games, now, 20262027, forecastCalendarPolicy(14));
  const runRows = inputs.skaters.map(item => ({ run_id: item.run_id, game_id: item.game_id, player_id: item.player_id, team_id: item.team_id,
    availability_state: item.availability_state, availability_game_id: item.availability_game_id })) as LineupRow[];
  return { result, totals: buildTeamCategoryTotals({ now, players: all, games, forecasts: result.forecasts, editions: result.editions ?? [],
    runRows }).games[0] };
}

describe("team totals: availability, reruns and reserves through the planner's builder", () => {
  it("names a skater out at run time and does not count his zero line", () => {
    const { result, totals: first } = built({ skaters: ids.map(i => ({ ...row(i), ...(i === 1 ? { availability_state: "confirmed_out" } : {}) })) });
    expect(result.forecasts.find(line => line.playerId === "p1" && line.gameId === "1")!.appearanceProbability).toBe(0);
    expect(first.categories.G).toMatchObject({ value: 2.7, status: "partial", counted: 17, expected: 17 });
    expect(first.ruledOut).toEqual([{ name: "Skater 1", when: "at_forecast" }]);
  });

  it("expects but does not sum an uncertain skater", () => {
    const { totals: first } = built({ skaters: ids.map(i => ({ ...row(i), ...(i === 1 ? { availability_state: "uncertain" } : {}) })) });
    expect(first.categories.G).toMatchObject({ value: 2.7, status: "partial", counted: 17, expected: 18 });
    expect(first.ruledOut).toEqual([]);
  });

  it.each([
    ["pending", "2026-12-28T11:00:47.852144Z"],
    ["last_good", "2026-12-27T10:15:34.168971Z"],
    ["held", "2026-12-29T10:10:47.852999Z"],
  ])("does not call game 1 current after a rerun of game 2 (%s)", (state, issuedAt) => {
    const original = { ...RUN, created_at: issuedAt };
    const failedRuns = state === "held"
      ? [{ ...RUN, run_id: "held", created_at: "2026-12-29T12:00:00Z", holds: ["incomplete"] }] : [];
    const rerun = { ...RUN, run_id: "other", created_at: "2026-12-29T13:00:00Z",
      execution_scope: { mode: "selected_games", requested_game_ids: [2] } };
    const sameDay = [games[0], { ...games[0], id: "2", teamAbbreviation: "DAL", opponent: "SEA" }];
    const bothTeams = [...players, ...players.map(p => ({ ...p, id: p.id + "-other", nhlId: p.nhlId! + 1000,
      nhlTeamId: 25, teamAbbreviation: "DAL" }))];
    const other = ids.map(i => ({ ...row(i), game_id: 2, team_id: 25, player_id: 2000 + i, availability_game_id: "2" }));
    const read = (repeat: boolean) => {
      const skaters = [...ids.map(row), ...other, ...(repeat ? other.map(p => ({ ...p, run_id: "other" })) : [])];
      const served = buildForgeDailyBridgeForecasts({ runs: repeat ? [rerun, original] : [original], failedRuns, skaters, goalies: [] },
        bothTeams, sameDay, now, 20262027, forecastCalendarPolicy(14));
      return buildTeamCategoryTotals({ now, players: bothTeams, games: sameDay, forecasts: served.forecasts,
        editions: served.editions ?? [], runRows: skaters }).games;
    };
    const [before] = read(false);
    const [after, updated] = read(true);
    expect(updated.edition).toMatchObject({ issuedAt: "2026-12-29T13:00:00.000Z", state: "current" });
    expect(before.edition).toMatchObject({ issuedAt, state });
    expect(before.categories.G).toMatchObject({ status: "total", value: 2.9 });
    expect(after.categories).toEqual(before.categories);
    expect(after.edition).toEqual({ ...before.edition, state: "unknown" });
  });

  it("follows a one-game rerun that drops a skater", () => {
    const rerun = { ...RUN, run_id: "run-rerun", created_at: "2026-12-29T13:00:00Z",
      execution_scope: { mode: "selected_games", requested_game_ids: [1] } };
    const { totals: first } = built({ runs: [rerun, RUN],
      skaters: [...ids.map(row), ...ids.slice(0, 17).map(i => ({ ...row(i), run_id: "run-rerun" }))] });
    expect(first.categories.G).toMatchObject({ value: 2.7, status: "partial", counted: 17, expected: 17 });
    expect(first.edition?.issuedAt).toBe("2026-12-29T13:00:00.000Z");
  });

  const reserve = (toi: number) => ({ ...row(19), player_class: "skater", conditioning: "if_dressed", reserve_reason: "no_lineup_evidence",
    proj_toi_es_seconds: toi, proj_toi_pp_seconds: 0, availability_state: null, availability_game_id: null });
  const nineteenth: PlanningPlayer = { ...players[0], id: "p19", nhlId: 1019, name: "Skater 19", rosterRevision: "r19" };

  it.each(["missing hits", "uncertain skater"])("marks 18 of 19 partial even with 294 counted minutes: %s", scenario => {
    const skaters = [...ids, 19].map(i => ({ ...row(i), proj_toi_es_seconds: i === 19 ? 360 : 980,
      proj_toi_pp_seconds: 0, proj_hits: i === 19 && scenario === "missing hits" ? null : 1,
      availability_state: i === 19 && scenario === "uncertain skater" ? "uncertain" : "projected_lineup" }));
    const { totals: first } = built({ skaters }, [nineteenth]);
    expect(first.categories.HIT).toMatchObject({ value: 18, status: "partial", counted: 18, expected: 19, missing: 1 });
    if (scenario === "missing hits") {
      expect(first.categories.G).toMatchObject({ status: "total", counted: 19, expected: 19, missing: 0 });
    } else {
      for (const category of Object.values(first.categories)) {
        expect(category).toMatchObject({ status: "partial", counted: 18, expected: 19, missing: 1 });
      }
    }
  });

  const intoLineup = { assertions: [{ gameId: 1, teamId: 10, playerId: 1019, dimension: "ev" as const, value: "L4", confirmed: true,
    evidenceId: "e", sourceKey: "s", sourceUrl: null, publishedAt: "2026-12-29T12:00:00Z", receivedAt: "2026-12-29T12:00:00Z" }], conflicts: [] };

  it("cannot add a reserve from a later lineup report to the issued team", () => {
    const { totals: first } = built({ skaters: ids.map(row), reserves: [reserve(480)], goalieNews: intoLineup }, [nineteenth]);
    // The 18 skaters were in the run. The reserve has no row in that lineup.
    expect(first.categories.G).toMatchObject({ value: 2.9, status: "total", counted: 18, expected: 18 });
  });

  it("keeps the issued minutes even if a later reserve would take them over 310", () => {
    const { totals: first } = built({ skaters: ids.map(row), reserves: [reserve(720)], goalieNews: intoLineup }, [nineteenth]);
    expect(first.categories.G).toMatchObject({ value: 2.9, status: "total", counted: 18, expected: 18 });
  });
});
