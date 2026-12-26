import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { NextApiRequest, NextApiResponse } from "next";
import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, error: null as unknown, reads: [] as string[] }));
vi.mock("lib/supabase/server", () => ({
  getServiceRoleClient: () => ({
    from: (table: string) => {
      let rows = db.tables[table] ?? [];
      db.reads.push(table);
      const query: any = {
        select: () => query, order: () => query,
        eq: (key: string, value: unknown) => { rows = rows.filter((row) => row[key] === value); return query; },
        in: (key: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[key])); return query; },
        range: (from: number, to: number) => { rows = rows.slice(from, to + 1); return query; },
        then: (done: (value: unknown) => void) => done(db.error ? { data: null, error: db.error } : { data: rows, error: null }),
      };
      return query;
    },
  }),
}));
vi.mock("lib/player-forecasts/runtimeSafety", () => ({ playerForecastRuntimeBoundary: () => ({ allowed: true }) }));

import handler from "../../pages/api/v1/fantasy-projections/simple";
import {
  buildSimpleMix,
  simpleMixValues,
  type SimpleMixGameRow,
  type SimpleMixTotalsRow,
} from "./simpleMix";

const REFRESHED = "2026-12-26T07:40:00+00:00";
const teams = [
  { id: 1, abbreviation: "AAA" }, { id: 2, abbreviation: "BBB" },
  // An old club with the same letters and no games.
  { id: 53, abbreviation: "AAA" },
];
/** AAA and BBB: 40 games played, 44 left. */
const games: Array<SimpleMixGameRow & { seasonId: number; type: number }> = Array.from({ length: 84 }, (_, index) => {
  const day = new Date(Date.parse("2026-11-16T00:00:00Z") + index * 86400000);
  return {
    seasonId: 20262027, type: 2, date: day.toISOString().slice(0, 10),
    startTime: new Date(day.getTime() + 24 * 3600000).toISOString(), homeTeamId: 1, awayTeamId: 2,
  };
});
function row(player_id: number, season: "20252026" | "20262027", extra: Partial<SimpleMixTotalsRow> = {}): SimpleMixTotalsRow {
  return {
    player_id, season, player_name: `Skater ${player_id}`, position_code: "C", current_team_abbreviation: "AAA",
    games_played: 40, toi_per_game: 1000, goals: 20, assists: 30, shots: 100, hits: 50, blocked_shots: 10,
    pp_goals: 5, pp_primary_assists: 4, pp_secondary_assists: 1, updated_at: REFRESHED, ...extra,
  };
}
const build = (totals: SimpleMixTotalsRow[], now = "2026-12-26T15:00:00Z") =>
  buildSimpleMix({ totals, games, teams, now: new Date(now) })!;

describe("the simple mix", () => {
  it("is half last season and half this season per team game, times the games left", () => {
    const result = build([row(1, "20252026", { games_played: 82, goals: 41 }), row(1, "20262027")]);
    const [skater] = result.players;
    expect(result.gamesThrough).toBe("2026-12-25");
    expect(skater).toMatchObject({ teamGamesPlayed: 40, teamGamesLeft: 44, fewGames: false });
    // (41/82 + 20/40) / 2 = 0.5 goals per team game.
    expect(skater.restOfSeason.GOALS).toBeCloseTo(22, 10);
    expect(skater.restOfSeason.ASSISTS).toBeCloseTo(((30 / 82 + 30 / 40) / 2) * 44, 10);
    expect(skater.restOfSeason.TOTAL_TOI).toBeCloseTo(((82000 / 82 + 40000 / 40) / 2) * 44, 6);
    expect(skater.restOfSeason.PP_POINTS).toBeCloseTo(((10 / 82 + 10 / 40) / 2) * 44, 10);
    expect(simpleMixValues(skater, "ros").POINTS).toBeCloseTo(skater.restOfSeason.GOALS! + skater.restOfSeason.ASSISTS!, 10);
    expect(simpleMixValues(skater, "current").GOALS).toBeCloseTo(42, 10);
  });

  it("uses this season alone for a skater without games last season", () => {
    const [skater] = build([row(1, "20252026", { games_played: 0, goals: 0 }), row(1, "20262027")]).players;
    expect(skater.lastSeason).toBeNull();
    expect(skater.restOfSeason.GOALS).toBeCloseTo(22, 10);
  });

  it("lists nobody without a game this season", () => {
    const result = build([row(1, "20262027"), row(2, "20252026"), row(3, "20262027", { games_played: 0 })]);
    expect(result.players.map((player) => player.nhlPlayerId)).toEqual([1]);
  });

  it("lets missed games lower the number and labels few games without changing it", () => {
    const [skater] = build([row(1, "20262027", { games_played: 10, goals: 5 })]).players;
    expect(skater.fewGames).toBe(true);
    expect(skater.restOfSeason.GAMES_PLAYED).toBeCloseTo(11, 10);
    expect(skater.restOfSeason.GOALS).toBeCloseTo(5.5, 10);
  });

  it("never projects more games than the team has left, and caps nothing else", () => {
    const [skater] = build([row(1, "20252026", { games_played: 84, goals: 82 }), row(1, "20262027", { games_played: 42, goals: 40 })]).players;
    expect(skater.restOfSeason.GAMES_PLAYED).toBe(44);
    expect(skater.restOfSeason.GOALS).toBeCloseTo(44, 10);
  });

  it("keeps an unknown stat unknown, also in points and in the full season", () => {
    const [skater] = build([row(1, "20252026", { assists: null, hits: null }), row(1, "20262027", { pp_goals: null })]).players;
    expect(skater.restOfSeason).toMatchObject({ ASSISTS: null, HITS: null, PP_POINTS: null });
    expect(skater.restOfSeason.GOALS).not.toBeNull();
    expect(simpleMixValues(skater, "ros").POINTS).toBeNull();
    expect(simpleMixValues(skater, "current").HITS).toBeNull();
  });

  it("leaves out and counts skaters without a clear team", () => {
    const result = build([
      row(1, "20262027"), row(2, "20262027", { current_team_abbreviation: null }),
      row(3, "20262027", { current_team_abbreviation: "ZZZ" }),
    ]);
    expect(result.players).toHaveLength(1);
    expect(result.withoutTeam).toBe(2);
  });

  it("counts a game as played only when it was over at the refresh, and says when the stats are old", () => {
    const early = build([row(1, "20262027", { updated_at: "2026-12-26T02:00:00Z" })]);
    expect(early.players[0].teamGamesPlayed).toBe(39);
    expect(early.gamesThrough).toBe("2026-12-24");
    expect(early.stale).toBe(false);
    expect(build([row(1, "20262027")], "2026-12-30T00:00:00Z").stale).toBe(true);
  });

  it("says so when many skaters kept older totals, not for a single one", () => {
    const rows = (older: number) => Array.from({ length: 20 }, (_, index) =>
      row(index + 1, "20262027", index < older ? { updated_at: "2026-12-25T07:40:00Z" } : {}));
    expect(build(rows(0)).partlyRefreshed).toBe(false);
    expect(build(rows(1)).partlyRefreshed).toBe(false);
    expect(build(rows(12)).partlyRefreshed).toBe(true);
    expect(build(rows(12)).stale).toBe(false);
  });

  it("gives nothing when there is no skater or no refresh time", () => {
    expect(build([])).toBeNull();
    expect(build([row(1, "20262027", { updated_at: null })])).toBeNull();
  });
});

async function call(method = "GET") {
  const out = { status: 200, body: null as any, headers: {} as Record<string, string> };
  const res = {
    setHeader: (key: string, value: string) => { out.headers[key] = value; return res; },
    status: (code: number) => { out.status = code; return res; },
    json: (body: unknown) => { out.body = body; return res; },
  } as unknown as NextApiResponse;
  await handler({ method, query: {} } as unknown as NextApiRequest, res);
  return out;
}

describe("the simple projections route", () => {
  afterEach(() => { vi.restoreAllMocks(); db.tables = {}; db.error = null; db.reads = []; });

  it("serves skaters only and reads three tables", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    db.tables = {
      wgo_skater_stats_totals: [row(1, "20262027"), row(9, "20262027", { position_code: "G", player_name: "Net Minder" })],
      games: [...games, { ...games[0], type: 1 }],
      teams,
    };
    const result = await call();
    expect(result.status).toBe(200);
    expect(result.body.players.map((player: any) => player.name)).toEqual(["Skater 1"]);
    expect(JSON.stringify(result.body)).not.toMatch(/Net Minder|goalie|"G"/i);
    expect(result.body.players[0].teamGamesPlayed + result.body.players[0].teamGamesLeft).toBe(84);
    expect(new Set(db.reads)).toEqual(new Set(["wgo_skater_stats_totals", "games", "teams"]));
    expect(result.headers["Cache-Control"]).toContain("s-maxage=3600");
  });

  it("hides a database error, says plainly when there is nothing, and takes GET only", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.error = { code: "42703", message: "column does not exist" };
    const failed = await call();
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ success: false, message: "Projections can't be loaded right now. Please try again later." });
    expect(failed.headers["Cache-Control"]).toBeUndefined();
    expect(logged).toHaveBeenCalled();
    db.error = null;
    expect((await call()).status).toBe(404);
    expect((await call("POST")).status).toBe(405);
  });
});

describe("who may read the simple mix", () => {
  it("is only its own route and page", () => {
    const root = join(__dirname, "../..");
    const users: string[] = [];
    const walk = (folder: string) => {
      for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
        const path = `${folder}/${entry.name}`;
        if (entry.isDirectory()) walk(path);
        else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\./.test(entry.name) &&
          /fantasy-projections\/simple|\.\/simpleMix/.test(readFileSync(join(root, path), "utf8"))) users.push(path);
      }
    };
    ["lib", "pages", "components", "hooks", "utils", "contexts", "scripts"].forEach(walk);
    expect(users.sort()).toEqual([
      "lib/fantasy-projections/simpleMixQueries.ts",
      "pages/api/v1/fantasy-projections/simple.ts",
      "pages/fantasy-projections.tsx",
    ]);
  });
});
