import type { NextApiRequest, NextApiResponse } from "next";
import { afterEach, describe, expect, it, vi } from "vitest";

const reply = vi.hoisted(() => ({ value: { data: null, error: null } as { data: unknown; error: unknown } }));
/** With `tables` set, a small in-memory database that applies the filters it is given. */
const tables = vi.hoisted(() => ({ value: null as Record<string, any[]> | null }));
vi.mock("lib/supabase/server", () => {
  const from = (table: string) => {
    let rows = tables.value?.[table] ?? [];
    let one = false;
    const query: any = {
      select: () => query, order: () => query, limit: () => query,
      eq: (key: string, value: unknown) => { rows = rows.filter((row) => String(row[key]) === String(value)); return query; },
      neq: (key: string, value: unknown) => { rows = rows.filter((row) => row[key] !== value); return query; },
      in: (key: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[key])); return query; },
      range: (start: number, end: number) => { rows = rows.slice(start, end + 1); return query; },
      maybeSingle: () => { one = true; return query; },
      then: (done: (value: unknown) => void) => done(tables.value ? { data: one ? rows[0] ?? null : rows, error: null } : reply.value),
    };
    return query;
  };
  return { getServiceRoleClient: () => ({ from }) };
});
vi.mock("lib/player-forecasts/runtimeSafety", () => ({ playerForecastRuntimeBoundary: () => ({ allowed: true }) }));

import {
  FANTASY_PROJECTION_V4_CONTRACT_CHECKSUM,
  FANTASY_PROJECTION_V4_CONTRACT_VERSION,
} from "./contracts";
import detail from "../../pages/api/v1/fantasy-projections/players/[fhfhPlayerId]";
import players from "../../pages/api/v1/fantasy-projections/players";
import releases from "../../pages/api/v1/fantasy-projections/releases";
import teams from "../../pages/api/v1/fantasy-projections/teams";

async function call(handler: typeof releases, extra: Record<string, string> = {}) {
  const out = { status: 200, body: null as any };
  const res = {
    setHeader: () => res,
    status: (code: number) => { out.status = code; return res; },
    json: (body: unknown) => { out.body = body; return res; },
  } as unknown as NextApiResponse;
  await handler({ method: "GET", query: { seasonId: "20262027", view: "current", fhfhPlayerId: "7", ...extra } } as unknown as NextApiRequest, res);
  return out;
}

describe("public fantasy-projection routes", () => {
  afterEach(() => { vi.restoreAllMocks(); tables.value = null; });

  it.each([["releases", releases], ["players", players], ["teams", teams], ["player", detail]] as const)(
    "%s hides a database error from visitors and logs it",
    async (_name, handler) => {
      const error = { code: "42703", message: "column metric_set_version does not exist" };
      reply.value = { data: null, error };
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const result = await call(handler);
      expect(result.status).toBe(500);
      expect(result.body).toEqual({ success: false, message: "Projections can't be loaded right now. Please try again later." });
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("fantasy-projections/"), error);
    },
  );

  it.each([["players", players], ["teams", teams], ["player", detail]] as const)(
    "%s answers 404 in plain words when nothing is published",
    async (_name, handler) => {
      reply.value = { data: null, error: null };
      const result = await call(handler);
      expect(result.status).toBe(404);
      expect(result.body.message).toBe("No projections are published for this view yet.");
    },
  );

  it("serves skaters only from every route, whatever the caller asks for", async () => {
    const person = (id: number, position: string, population: string) => ({
      id: `row-${id}`, release_id: "r1", fhfh_player_id: id, team_id: 1, player_name: `Name ${id}`, position, population,
      pool_status: "verified_active", roster_status: "active_nhl", roster_confidence: 1, expected_games: 41, expected_starts: position === "G" ? 40 : null,
      ratings: { offense: 5 }, deployment: {}, base_values: { X: id }, published_values: position === "G" ? { WINS_GOALIE: 4242 } : { GOALS: 1 },
      p10: {}, p50: {}, p90: {}, adjustment_delta: {}, provenance: {}, fallback_flags: [],
    });
    tables.value = {
      player_forecast_season_active_releases: [{ season_id: 20262027, view_key: "current", release_id: "r1" }],
      player_forecast_season_releases: [{
        id: "r1", season_id: 20262027, view_key: "current", release_number: 1, issued_at: "2026-12-01", cutoff_at: "2026-12-01",
        contract_version: FANTASY_PROJECTION_V4_CONTRACT_VERSION, contract_checksum: FANTASY_PROJECTION_V4_CONTRACT_CHECKSUM,
      }],
      player_forecast_season_release_players: [person(7, "C", "forward"), person(8, "D", "defense"), person(9, "G", "goalie"), person(10, "G", "forward"), person(11, "C", "goalie")],
      player_forecast_season_release_teams: [{
        id: "t1", release_id: "r1", team_id: 1, team_name: "Club", abbreviation: "TST", confidence: 1,
        base_ratings: { offense: 5, goaltending: 4242, overall: 4242 }, published_ratings: { offense: 5, goaltending: 4242, overall: 4242 },
        deployment: { forwardLines: [[7]], goalieOrder: [4242] }, roster_counts: { forwards: 14, goalies: 4242 },
      }],
      teams: [{ id: 1, abbreviation: "TST" }],
    };
    for (const format of ["full", "summary"]) {
      const all = await call(players, { format });
      expect(all.status).toBe(200);
      expect(all.body.players.map((row: any) => (Array.isArray(row) ? row[0] : row.fhfhPlayerId))).toEqual([7, 8]);
      expect(JSON.stringify(all.body)).not.toMatch(/4242|Name 9|Name 1[01]/);
      expect((await call(players, { format, population: "goalie" })).body.players).toEqual([]);
    }
    expect((await call(detail)).body.player.fhfhPlayerId).toBe(7);
    for (const fhfhPlayerId of ["9", "10", "11"]) expect((await call(detail, { fhfhPlayerId })).status).toBe(404);
    const team = await call(teams);
    expect(team.body.teams[0]).toMatchObject({ publishedRatings: { offense: 5 }, rosterCounts: { forwards: 14 }, deployment: { forwardLines: [[7]] } });
    expect(JSON.stringify(team.body)).not.toMatch(/4242|goal(ie|tend)/i);
    expect(JSON.stringify((await call(releases)).body)).not.toMatch(/4242/);
  });
});
