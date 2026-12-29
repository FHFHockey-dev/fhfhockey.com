// @vitest-environment node
// Made-up data only: every goalie, start chance, news item and win chance below is invented.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { provenSnapshotRow } from "lib/projections/externalInputProof.fixtures";
import * as boardFlags from "lib/projections/starterBoardFlags";
import { abortableReads } from "lib/rosterScheduleData/planningInputs";
import handler from "../../../../../pages/api/v1/forge/team-categories";

const mocks = vi.hoisted(() => ({ load: vi.fn(), board: vi.fn(), from: vi.fn(), rpc: vi.fn() }));
vi.mock("lib/supabase/server", () => ({ default: { from: mocks.from, rpc: mocks.rpc } }));
vi.mock("lib/rosterScheduleData/planning", async original => ({ ...await original<object>(), loadPlanningData: mocks.load }));
// No separate board read. Exercise the bridge's optional board path with its actual reader below.
vi.mock("lib/projections/dailyBoardEvidence", async original => ({ ...await original<object>(), loadDailyBoardEvidence: mocks.board }));

const ids = Array.from({ length: 18 }, (_, i) => i + 1);
const GOALIE = 8888777, SENTINELS = ["MADE-UP GOALIE", String(GOALIE), "0.4321", "777.7", "0.9137", "SENTINEL-NOTE"];
let reads: Array<{ table: string; columns: string; filters: Record<string, unknown> }>;

function planner(startProbability = 0.4321) {
  const skater = (i: number) => ({ id: `p${i}`, nhlId: 1000 + i, nhlTeamId: 10, name: `Skater ${i}`, teamAbbreviation: "TOR", playerClass: "skater", eligiblePositions: ["C"] });
  const line = (playerId: string, stats: Record<string, number>, extra = {}) => ({ playerId, gameId: "2026020500", stats,
    conditioning: "unconditional", allowedUses: { totals: true }, revisionId: "forge-daily-bridge-v1:run-own", issuedAt: "2026-12-29T10:00:00.000Z",
    issuedContext: { teamId: 10 }, limitations: ["SENTINEL-NOTE"], ...extra });
  return {
    players: [...ids.map(skater), { id: "g1", nhlId: GOALIE, nhlTeamId: 10, name: "MADE-UP GOALIE", teamAbbreviation: "TOR", playerClass: "goalie", eligiblePositions: ["G"] },
      // The planner classes an unknown position as a skater; a FORGE exclusion must not name him.
      { id: "u1", nhlId: 7766554, nhlTeamId: 10, name: "NO-POSITION PERSON", teamAbbreviation: "TOR", playerClass: "skater", eligiblePositions: [] }],
    games: [{ id: "2026020500", date: "2026-12-29", startsAt: "2026-12-30T00:00:00Z", teamAbbreviation: "TOR", opponent: "MTL", home: true, status: "scheduled" }],
    forecasts: [...ids.map(i => line(`p${i}`, { GOALS: 0.16, ASSISTS: 0.26, SHOTS_ON_GOAL: 1.6, PP_POINTS: 0.1, HITS: 1.2,
      BLOCKED_SHOTS: 0.8, PENALTY_MINUTES: 0.5, TIME_ON_ICE_PER_GAME: 16.6667 })),
      line("g1", { SAVES_GOALIE: 777.7, WINS_GOALIE: 0.9137, GOALS: 777.7 * startProbability, SHOTS_ON_GOAL: 30 * startProbability, TIME_ON_ICE_PER_GAME: 0.1 }, { startProbability, confirmedStart: false })],
    teamWins: [{ gameId: "2026020500", probability: 0.9137 }],
    evidence: { forecasts: { source: "Interim FORGE daily projections", limitations: ["SENTINEL-NOTE Goalie news: 1 confirmed"],
      editions: [{ date: "2026-12-29", state: "current", issuedAt: "2026-12-29T10:00:00.000Z" }] } },
    forecastManifest: { exclusions: [{ gameId: "2026020500", playerId: "g1", reasons: ["SENTINEL-NOTE"] }] },
    laterImpactScenario: { goalie: "MADE-UP GOALIE", startProbability },
  };
}
const rows = () => [...ids.map(i => ({ run_id: "run-own", game_id: 2026020500, player_id: 1000 + i, team_id: 10,
  availability_state: "projected_lineup", availability_game_id: "2026020500" })),
  // The made-up goalie and the player without a position have rows too: only class and position keep them off the list.
  ...[GOALIE, 7766554].map(player_id => ({ run_id: "run-own", game_id: 2026020500, player_id, team_id: 10,
    availability_state: "confirmed_out", availability_game_id: "2026020500" }))];
function database(result: { data: unknown[] | null; error: unknown }, tables: Record<string, unknown[]> = {}) {
  mocks.from.mockImplementation((table: string) => {
    const read = { table, columns: "", filters: {} as Record<string, unknown> };
    reads.push(read);
    const answer = table === "forge_player_projections" ? result : { data: tables[table] ?? [], error: null };
    let from = 0, to = Infinity;
    const query: any = new Proxy({}, { get: (_, method: string) => method === "then"
      ? (resolve: (value: unknown) => void) => resolve({ ...answer, data: answer.data?.slice(from, to + 1) ?? null, count: answer.data?.length ?? null })
      : (...args: any[]) => { if (method === "select") read.columns = String(args[0]); else if (method === "in" || method === "eq") read.filters[String(args[0])] = args[1];
        else if (method === "range") { from = args[0]; to = args[1]; }
        if (table === "forge_runs" && method === "eq" && args[0] === "status" && args[1] !== "succeeded") answer.data = [];
        return query; } });
    return query;
  });
}
async function call(request: Record<string, unknown> = {}) {
  const headers: Record<string, string> = {};
  let status = 0, body: any;
  const res: any = { setHeader: (name: string, value: string) => { headers[name] = value; }, status: (code: number) => { status = code; return res; },
    json: (value: unknown) => { body = value; return res; } };
  await handler({ method: "GET", query: {}, ...request } as never, res);
  return { status, body, headers };
}
const logged: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-29T15:00:00Z"));
  reads = []; logged.length = 0;
  mocks.load.mockReset().mockImplementation(async () => planner());
  mocks.board.mockReset();
  mocks.from.mockReset();
  mocks.rpc.mockReset();
  database({ data: rows(), error: null });
  for (const method of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("GET /api/v1/forge/team-categories", () => {
  it("returns the team's totals built from a fixed list of fields", async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(["games", "generatedAt", "status"]);
    expect(Object.keys(body.games[0]).sort()).toEqual(["categories", "date", "edition", "gameId", "opponent", "ruledOut", "startsAt", "team", "teamId"]);
    expect(Object.keys(body.games[0].categories).sort()).toEqual(["A", "BLK", "G", "HIT", "PIM", "PPP", "SOG"]);
    expect(Object.keys(body.games[0].categories.G).sort()).toEqual(["counted", "duplicates", "expected", "missing", "status", "value"]);
    expect(body.games[0].categories.G).toMatchObject({ value: 2.9, status: "total" });
  });

  it("lets no made-up goalie, start chance, goalie news or win chance into the reply or the logs", async () => {
    const { body } = await call();
    for (const sentinel of SENTINELS) {
      expect(JSON.stringify(body)).not.toContain(sentinel);
      expect(logged.join("\n")).not.toContain(sentinel);
    }
    expect(logged.join("\n")).not.toContain("Skater");
  });

  // A stored skater row's `uncertainty` also holds the opposing goalies' ids and start chances (skater-stage.ts:3700-3725).
  const IN_UNCERTAINTY = ["6655443", "0.7777"];
  const uncertainty = { availability: { state: "projected_lineup" }, opponent_goalies: [{ goalie_id: 6655443, start_probability: 0.7777 }] };

  it("never selects a row's uncertainty field whole, and lets nothing in it into the reply or the logs", async () => {
    database({ data: rows().map(row => ({ ...row, uncertainty })), error: null });
    mocks.load.mockImplementation(async () => { const data = planner();
      return { ...data, forecasts: data.forecasts.map(line => ({ ...line, uncertainty })) }; });
    const { body } = await call();
    expect(body.games[0].categories.G.value).toBe(2.9);
    for (const value of IN_UNCERTAINTY) {
      expect(JSON.stringify(body)).not.toContain(value);
      expect(logged.join("\n")).not.toContain(value);
    }
    for (const column of reads.flatMap(read => read.columns.split(","))) {
      expect(column).not.toBe("*");
      if (column.includes("uncertainty")) expect(column).toMatch(/uncertainty->availability->>(state|game_id)$/);
    }
  });

  it("keeps them out of the logs when that read fails with them in its error", async () => {
    database({ data: null, error: { message: JSON.stringify(uncertainty) } });
    const { body } = await call();
    for (const value of IN_UNCERTAINTY) expect(JSON.stringify(body) + logged.join("\n")).not.toContain(value);
  });

  it("gives an identical reply when only the start chances change", async () => {
    const first = await call();
    mocks.load.mockImplementation(async () => planner(0.99));
    const second = await call();
    expect(second.body).toEqual(first.body);
  });

  it.each([[{ query: { team: "TOR" } }, 400], [{ query: { date: "2026-12-29" } }, 400], [{ query: { x: "" } }, 400], [{ method: "POST" }, 405]])(
    "refuses %o before any read", async (request, code) => {
      const { status, headers } = await call(request);
      expect(status).toBe(code);
      expect(headers["Cache-Control"]).toBe("no-store");
      expect(mocks.load).not.toHaveBeenCalled();
      expect(mocks.from).not.toHaveBeenCalled();
      expect(mocks.board).not.toHaveBeenCalled();
    });

  it("requests daily bridge forecasts only, with a server-set window", async () => {
    await call();
    expect(mocks.load).toHaveBeenCalledTimes(1);
    const [, query, options] = mocks.load.mock.calls[0];
    expect(query).toEqual({ seasonId: 20262027, startDate: "2026-12-29", endDate: "2027-01-05" });
    expect(options).toMatchObject({ forecastsEnabled: false, forgeDailyBridge: true, consumer: "rso", retryBridgeReadFailure: true, skipOwnership: true, skipRecentForm: true });
    expect(options.source).toBeUndefined();
  });

  it("never lets a FORGE-excluded goalie, or a player without a position, into the reply or the logs", async () => {
    const { body } = await call();
    expect(body.games[0].ruledOut).toEqual([]);
    for (const value of ["MADE-UP GOALIE", String(GOALIE), "NO-POSITION PERSON", "7766554", "@beat"]) {
      expect(JSON.stringify(body)).not.toContain(value);
      expect(logged.join("\n")).not.toContain(value);
    }
  });

  it("takes out a skater marked out by FORGE for this game even with a playable line", async () => {
    const lineup = rows();
    lineup[0].availability_state = "confirmed_out";
    database({ data: lineup, error: null });
    const { body } = await call();
    expect(body.games[0].ruledOut).toEqual([{ name: "Skater 1", when: "at_forecast" }]);
    expect(body.games[0].categories.G).toMatchObject({ value: 2.7, counted: 17, expected: 17, status: "partial" });
    expect(logged.join("\n")).not.toContain("Skater 1");
  });

  it("never reads the goalie start reports or calls the loader that does", async () => {
    await call();
    expect(mocks.board).not.toHaveBeenCalled();
    expect(reads.map(read => read.table)).not.toContain("player_forecast_goalie_start_observations");
  });

  it("prevents even the bridge's optional daily evidence read from reaching any news table", async () => {
    const { loadDailyBoardEvidence } = await vi.importActual<typeof import("lib/projections/dailyBoardEvidence")>("lib/projections/dailyBoardEvidence");
    mocks.load.mockImplementation(async db => {
      // Same client and failure branch as loadForgeDailyBridgeForecasts. No global client is changed.
      const client = abortableReads(db, new AbortController().signal);
      const evidence = await loadDailyBoardEvidence([2026020500], new Date().toISOString(), client as never).catch(() => undefined);
      if (evidence) throw new Error("Board reader reached the database");
      return planner();
    });
    const { body } = await call();
    expect(reads.map(read => read.table)).toEqual(["forge_player_projections"]);
    expect(body.status).toBe("ok");
    expect(body.games[0].categories.G.value).toBe(2.9);
  });

  it.each([false, true])("keeps the real planner and bridge free of news queries with a matching revision available: %s", async available => {
    const { loadPlanningData } = await vi.importActual<typeof import("lib/rosterScheduleData/planning")>("lib/rosterScheduleData/planning");
    const { loadDailyBoardEvidence } = await vi.importActual<typeof import("lib/projections/dailyBoardEvidence")>("lib/projections/dailyBoardEvidence");
    mocks.load.mockImplementation(loadPlanningData);
    mocks.board.mockImplementation(loadDailyBoardEvidence);
    vi.spyOn(boardFlags, "starterBoardFlags").mockReturnValue(boardFlags.starterBoardFlags({ STARTER_BOARD_SERVING_ENABLED: "true" }));
    const date = "2026-12-29", issued = "2026-12-29T10:00:00Z", gameId = 2026020500;
    const revision = { id: "issued", game_id: gameId, decision_as_of: issued, published_at: issued, payload: { players: [], goalies: [], teams: [] } };
    mocks.rpc.mockImplementation((method: string) => ({
      abortSignal: async () => ({ data: method === "read_forge_game_revisions" && available ? [revision] : [], error: null }),
    }));
    database({ data: rows().slice(0, 18).map(row => ({ ...row, as_of_date: date, horizon_games: 1,
      proj_goals_es: 0.12, proj_goals_pp: 0.04, proj_assists_es: 0.2, proj_assists_pp: 0.06, proj_shots_es: 1.3, proj_shots_pp: 0.3,
      proj_toi_es_seconds: 880, proj_toi_pp_seconds: 120, proj_hits: 1, proj_blocks: 0.8, proj_pim: 0.5 })), error: null }, {
      roster_optimizer_team_games: [{ id: 1, source_game_id: gameId, source_season_id: 20262027, game_date: date,
        start_time: "2026-12-30T00:00:00Z", team_abbreviation: "TOR", opponent_abbreviation: "MTL", home_away: "home",
        game_status: "FUT", schedule_status: "OK", is_countable: true, game_type: 2 }],
      teams: [{ id: 10, abbreviation: "TOR" }],
      fhfh_player_identities: ids.map(id => ({ id, nhl_player_id: 1000 + id, canonical_name: "Skater " + id, canonical_position: "C" })),
      rosters: ids.map(id => ({ playerId: 1000 + id, teamId: 10, created_at: "2026-09-01T00:00:00Z" })),
      forge_runs: [{ run_id: "run-own", as_of_date: date, created_at: issued, git_sha: "abc" }],
      player_forecast_source_observations: [provenSnapshotRow("run-own")],
    });
    const { body } = await call();
    const tables = reads.map(read => read.table);
    expect(tables.filter(table => /news|lineup|goalie_start_observations|observation_conflicts|conflict_resolutions/.test(table))).toEqual([]);
    expect(mocks.rpc).not.toHaveBeenCalledWith("read_forge_game_revisions", expect.anything());
    expect(tables).toContain("player_forecast_source_observations");
    expect(body.status).toBe("ok");
    expect(Object.keys(body.games[0].categories).sort()).toEqual(["A", "BLK", "G", "HIT", "PIM", "PPP", "SOG"]);
    expect(body.games[0].categories.G).toMatchObject({ value: 2.9, status: "total", counted: 18, expected: 18 });
    expect(body).not.toHaveProperty("newsChecked");
  });

  it("blocks accepted news and child report tables before any query and keeps normal proof reads", async () => {
    await call();
    const [db] = mocks.load.mock.calls[0];
    for (const table of ["player_forecast_lineup_assignments", "player_forecast_conflict_resolutions", "forge_board_news_events"]) {
      expect(() => db.from(table)).toThrow();
    }
    db.from("player_forecast_source_observations");
    expect(reads.map(read => read.table)).toEqual(["forge_player_projections", "player_forecast_source_observations"]);
  });

  it("lets visitors who arrive together share one read", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    mocks.load.mockImplementation(async () => { await gate; return planner(); });
    const both = [call(), call()];
    release();
    const [first, second] = await Promise.all(both);
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(second.body).toEqual(first.body);
    await call();
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it("reads only the served runs' id and state columns for upcoming games", async () => {
    await call();
    const projections = reads.filter(read => read.table === "forge_player_projections");
    expect(projections).toHaveLength(1);
    expect(projections[0].table).toBe("forge_player_projections");
    expect(projections[0].columns).toBe("run_id,game_id,player_id,team_id,availability_state:uncertainty->availability->>state,availability_game_id:uncertainty->availability->>game_id");
    expect(projections[0].filters).toEqual({ run_id: ["run-own"], game_id: [2026020500], horizon_games: 1 });
  });

  it("is shared for up to five minutes and never past the next puck drop", async () => {
    expect((await call()).headers["Cache-Control"]).toBe("public, max-age=0, s-maxage=300");
    vi.setSystemTime(new Date("2026-12-29T23:59:00Z"));
    expect((await call()).headers["Cache-Control"]).toBe("public, max-age=0, s-maxage=60");
  });

  it("is not shared at all in the last second before puck drop", async () => {
    vi.setSystemTime(new Date("2026-12-29T23:59:59.500Z"));
    expect((await call()).headers["Cache-Control"]).toBe("public, max-age=0, s-maxage=0");
  });

  it("answers unavailable, shared briefly, when the planner's reads fail", async () => {
    mocks.load.mockRejectedValue(new Error("secret database text"));
    const { status, body, headers } = await call();
    expect(status).toBe(200);
    expect(body).toEqual({ status: "unavailable", generatedAt: "2026-12-29T15:00:00.000Z", games: [] });
    expect(headers["Cache-Control"]).toBe("public, max-age=0, s-maxage=60");
    expect(logged.join("\n")).toContain("planner_read_failed");
    expect(logged.join("\n")).not.toContain("secret");
  });

  it("does the same when the lineup read fails", async () => {
    database({ data: null, error: { message: "secret database text" } });
    const { body } = await call();
    expect(body.status).toBe("unavailable");
    expect(logged.join("\n")).toContain("lineup_read_failed");
    expect(logged.join("\n")).not.toContain("secret");
  });

  it("reads only the projection rows directly and makes no claim about news", async () => {
    const { body } = await call();
    expect(reads.map(read => read.table)).toEqual(["forge_player_projections"]);
    expect(body).not.toHaveProperty("newsChecked");
    expect(body.games[0].categories.G.value).toBe(2.9);
  });

  it("omits a game that started while the shared read was in flight", async () => {
    mocks.load.mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-12-30T00:00:00Z"));
      return planner();
    });
    const { body, headers } = await call();
    expect(body.games).toEqual([]);
    expect(headers["Cache-Control"]).toBe("public, max-age=0, s-maxage=0");
  });

  it("keeps a short share and the schedule when the planner serves no interim lines", async () => {
    mocks.load.mockImplementation(async () => ({ ...planner(), forecasts: [] }));
    const { body, headers } = await call();
    expect(body.status).toBe("unavailable");
    expect(body.games).toHaveLength(1);
    expect(reads.filter(read => read.table === "forge_player_projections")).toHaveLength(0);
    expect(headers["Cache-Control"]).toBe("public, max-age=0, s-maxage=60");
    expect(logged[0]).toContain('"result":"unavailable"');
  });

  it("logs time, counts and a fixed word only", async () => {
    await call();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^\[game-grid\/team-categories\] \{"ms":\d+,"teams":1,"games":1,"result":"ok"\}$/);
  });
});
