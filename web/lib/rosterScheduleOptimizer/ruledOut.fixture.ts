// Made-up players only, one team each. FORGE has a run for each date (or only for the dates in `ran`) and marks who is out.
import { vi } from "vitest";
import { forecastCalendarPolicy } from "lib/player-forecasts/contributions";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { BoardAssertion } from "lib/projections/dailyBoardEvidence";
import { withCurrentPlanningRead } from "./currentPlanningRead";
import type { GameForecast, PlanIntent, PlanningData, PlanningGame, PlanningPlayer, PlanningSnapshot } from "./planningTypes";
import { defaultIntent } from "./workspace";
import { compactBridgeForecasts } from "../rosterScheduleData/bridgeForecastWire";
import { buildForgeDailyBridgeForecasts, type ForgeDailyBridgeInputs } from "../rosterScheduleData/forgeDailyBridge";

export const now = new Date("2026-10-19T18:00:00Z"), TONIGHT = "2026-10-19", THURSDAY = "2026-10-22", seasonId = 20262027;
type Who = { id: string; goals: number; on: string[]; own?: "active" | "IR"; mark?: PlanningPlayer["injury"]; ownership?: number;
  /** The dates FORGE has him out of. */ out?: string[]; /** Dates with an uncertain status. */ unsure?: string[]; /** His NHL team, when he shares it. */ team?: string; /** Tonight's start, when it isn't 7:00 p.m. */ tonightAt?: string; positions?: string[] };
const teamOf = (row: Who) => row.team ?? row.id;
export const id = (who: Who[], name: string) => who.findIndex(row => row.id === name) + 1;
const teamId = (who: Who[], row: Who) => who.findIndex(other => teamOf(other) === teamOf(row)) + 1;
export const gameId = (who: Who[], name: string, date: string) => String(teamId(who, who.find(row => row.id === name)!) * 100 + Number(date.slice(8)));
const news: NonNullable<ForgeDailyBridgeInputs["goalieNews"]> = { assertions: [] as BoardAssertion[], conflicts: [] };

/** `ran`: the dates FORGE has run for; a later game then reuses his latest line, and a skater without a game on them gets his line for his next one. Default: every date. */
export function lines(who: Who[], ran?: string[], at = now) {
  const players: PlanningPlayer[] = who.map(row => ({ id: row.id, nhlId: id(who, row.id), nhlTeamId: teamId(who, row), rosterRevision: `r-${row.id}`, name: `Made Up ${row.id}`, teamAbbreviation: teamOf(row).toUpperCase(),
    eligiblePositions: row.positions ?? ["C"], eligibilityVerified: true, playerClass: "skater", availability: row.own ? "rostered" : "free_agent", ownership: row.ownership ?? 5, canDrop: true, holdValue: null,
    reserveEligibility: row.own === "IR" ? ["IR"] : [], injury: row.mark ?? null }));
  const games: PlanningGame[] = [...new Map(who.flatMap(row => row.on.map((date): PlanningGame => ({ id: gameId(who, row.id, date), scheduleRevision: `s-${teamOf(row)}-${date}`, date, startsAt: date === TONIGHT && row.tonightAt || `${date}T23:00:00Z`,
    teamAbbreviation: teamOf(row).toUpperCase(), opponent: "X", home: true, status: Date.parse(date === TONIGHT && row.tonightAt || `${date}T23:00:00Z`) <= at.getTime() ? "live" : "scheduled" }))).map(game => [game.id, game])).values()];
  const dates = ran ?? [...new Set(who.flatMap(row => row.on))].sort();
  const skaters = who.flatMap(row => (row.on.some(date => dates.includes(date)) ? row.on.filter(date => dates.includes(date)) : row.on.slice(0, 1)).map(date => ({ run_id: `run-${dates.includes(date) ? date : dates[0]}`, as_of_date: dates.includes(date) ? date : dates[0], horizon_games: 1, game_id: Number(gameId(who, row.id, date)), player_id: id(who, row.id), team_id: teamId(who, row),
    proj_goals_es: row.goals, proj_goals_pp: 0, proj_goals_pk: null, proj_assists_es: 0.2, proj_assists_pp: 0, proj_assists_pk: null, proj_shots_es: 2, proj_shots_pp: 0, proj_shots_pk: null,
    proj_toi_es_seconds: 900, proj_toi_pp_seconds: 60, proj_toi_pk_seconds: null, proj_hits: 1, proj_blocks: 1, proj_pim: null, proj_plus_minus: null,
    availability_state: row.out?.includes(date) ? "confirmed_out" : row.unsure?.includes(date) ? "uncertain" : "projected_lineup", availability_game_id: gameId(who, row.id, date) })));
  const { forecasts } = buildForgeDailyBridgeForecasts({ runs: dates.map(date => ({ run_id: `run-${date}`, as_of_date: date, created_at: "2026-10-19T12:00:00Z", git_sha: "abc", external_input_proven: true })),
    skaters, goalies: [], goalieNews: news }, players, games, at, seasonId, forecastCalendarPolicy(14));
  return { players, games, forecasts };
}

/** Runs the planner over the lines as the page gets them: over the wire, admitted by the current read. */
export async function plan<T>(who: Who[], run: (snapshot: PlanningSnapshot, intent: PlanIntent) => T,
  options: { mode?: "points" | "categories"; goal?: PlanIntent["objective"]; rules?: Partial<PlanningSnapshot["rules"]>; locks?: PlanningSnapshot["lockedAssignments"]; slots?: Record<string, number>; adds?: number; ran?: string[]; /** The moment of the read. */ at?: Date; realized?: PlanningSnapshot["realized"]; opponent?: PlanningSnapshot["opponent"];
    /** Changes a served line, for states this reader never serves. */ edit?: (row: GameForecast) => GameForecast } = {}): Promise<T> {
  const at = options.at ?? now;
  const { players, games, forecasts: served } = lines(who, options.ran, at), forecasts = options.edit ? served.map(options.edit) : served;
  const evidence = { schedule: { source: "fixture", asOf: at.toISOString(), seasonId, completeness: "complete" as const, limitations: [] },
    roster: { source: "fixture", asOf: at.toISOString(), seasonId, completeness: "complete" as const, limitations: [] } };
  const { wire, forecasts: rest } = compactBridgeForecasts(forecasts as GameForecast[], { players, games }, seasonId), revisions = [...new Set(forecasts.map(row => row.revisionId))].sort();
  const data: PlanningData = { players, games, forecasts: rest, baselineSources: [], participationSources: [], evidence,
    forecastManifest: { version: "planning-forecasts-v1", id: "current-read", seasonId, asOf: at.toISOString(), scheduleRevision: "schedule", rosterRevision: "roster", issuedRevisionIds: revisions, baselineChecksum: null,
      requiredOpportunities: forecasts.length, forecastedOpportunities: forecasts.length, exclusionCounts: {},
      rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: revisions } } };
  const goal = options.goal ?? "outcome", categories = options.mode === "categories";
  const snapshot: PlanningSnapshot = { id: "ruled-out", context: { provider: "yahoo", seasonId, leagueId: "l", teamId: "t", startDate: TONIGHT, endDate: "2026-10-25", timeZone: "America/New_York", asOf: at.toISOString() },
    players, games, forecasts: [], roster: who.filter(row => row.own).map(row => ({ playerId: row.id, position: row.own! })), lockedAssignments: options.locks ?? [], realized: options.realized ?? {}, opponent: options.opponent ?? null, evidence,
    rules: { lineupMode: "daily", rosterSlots: { C: 1, BN: 1, ...options.slots }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "week", start: "2026-10-19T04:00:00Z", end: "2026-10-26T04:00:00Z", remaining: options.adds ?? 0, source: "provider" }],
      scoring: categories ? { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }] } : { mode: "points", weights: { GOALS: 10 }, categories: [] },
      goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none" }, unsupported: [], ...options.rules } };
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(at);
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => ({ ok: true, json: async () => JSON.parse(JSON.stringify({ success: true, data, bridgeForecasts: wire,
    read: { nonce: (init.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: at.toISOString() } })) }) as Response));
  try {
    return await withCurrentPlanningRead(snapshot, {}, currentRsoUsePolicy().revision, new AbortController().signal, (input, _data, readError) => {
      if (readError) throw new Error(readError);
      return run(input, { ...defaultIntent(), objective: goal, goalieCoverage: "accept_risk" } as PlanIntent);
    });
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
}
