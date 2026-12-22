// PRD E-2: a deterministic fixture of 25 skaters on four teams, two earlier seasons and the current one.
// It includes a traded player, a heavy power-play player, missing NST 5v5 rows, a re-dated game, all five strengths and a
// player with more than 21 current-season appearances.
import type { Client, Pool } from "pg";

export const SEASON = 20262027;
export const SEASON_START = "2026-09-01";
export const TEAMS = [{ id: 10, abbreviation: "TOR" }, { id: 8, abbreviation: "MTL" }, { id: 6, abbreviation: "BOS" }, { id: 3, abbreviation: "NYR" }];
const playerId = (index: number) => 8470001 + index;
export const PLAYERS = {
  ironman: playerId(0), // plays every game: 26 current-season appearances
  heavyPowerPlay: playerId(1),
  traded: playerId(3), // TOR to MTL
  missingFiveOnFive: playerId(5),
  bostonRegular: playerId(14),
  newYorkRegular: playerId(20),
  all: Array.from({ length: 25 }, (_, index) => playerId(index)),
  goalie: 8479999,
};
export const TRADE_DATE = "2026-11-02";
export const REDATED_GAME = 2026020009;
const CURRENT_DAYS = 26;

export type FixtureGame = { id: number; date: string; seasonId: number; type: number; homeTeamId: number; awayTeamId: number };
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

function seasonGames(seasonId: number, first: string, days: number): FixtureGame[] {
  const year = Math.floor(seasonId / 10000);
  const pairings = [[10, 8, 6, 3], [10, 6, 8, 3], [10, 3, 8, 6]];
  const games: FixtureGame[] = [];
  for (let day = 0; day < days; day += 1) {
    const [a, b, c, d] = pairings[day % 3];
    const flip = day % 2 === 1;
    const date = addDays(first, day * 2);
    for (const [slot, [home, away]] of [[a, b], [c, d]].entries()) games.push({
      id: year * 1_000_000 + 20_000 + day * 2 + slot + 1, date, seasonId, type: 2,
      homeTeamId: flip ? away : home, awayTeamId: flip ? home : away });
  }
  return games;
}

export const GAMES: FixtureGame[] = (() => {
  const current = seasonGames(SEASON, "2026-10-07", CURRENT_DAYS);
  // Postponed from 10-15 and played on the off day 10-24, so its id is out of date order.
  const moved = current.find((game) => game.id === REDATED_GAME)!;
  moved.date = "2026-10-24";
  return [...seasonGames(20242025, "2024-11-01", 4), ...seasonGames(20252026, "2025-11-01", 6),
    { id: 2026010001, date: "2026-09-25", seasonId: SEASON, type: 1, homeTeamId: 10, awayTeamId: 8 }, ...current,
    // Scheduled, not played: the ledger reads future games too.
    { id: 2026020901, date: "2027-01-10", seasonId: SEASON, type: 2, homeTeamId: 10, awayTeamId: 6 }];
})();
/** Current-season game dates in order. The last two are after the fixture's last served Rankings date. */
export const CURRENT_DATES = [...new Set(GAMES.filter((game) => game.seasonId === SEASON && game.type === 2 && game.date < "2026-12-31").map((game) => game.date))].sort();
export const LAST_SERVED = CURRENT_DATES[CURRENT_DATES.length - 3];
export const LATER_DATES = CURRENT_DATES.slice(-2);

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function teamOf(player: number, date: string): number {
  const index = player - 8470001;
  if (player === PLAYERS.traded) return date < TRADE_DATE ? 10 : 8;
  return index < 7 ? 10 : index < 13 ? 8 : index < 19 ? 6 : 3;
}

type Row = Record<string, unknown>;
const STRENGTHS = [["as", 1], ["es", 0.8], ["5v5", 0.7], ["pp", 0.15], ["pk", 0.08]] as const;

/** One appearance: the WGO row and the 15 NST rows, all derived from the player, game and a fixed seed. */
export function appearanceRows(player: number, game: FixtureGame, seedOffset = 0): { wgo: Row; nst: Record<string, Row> } {
  const next = random(player * 31 + game.id * 7 + seedOffset);
  const int = (max: number) => Math.floor(next() * (max + 1));
  const heavy = player === PLAYERS.heavyPowerPlay;
  const seconds = 720 + int(600);
  const pp = heavy ? 260 + int(80) : int(110) + 10;
  const sh = heavy ? 0 : int(90);
  const goals = int(2), primary = int(1), secondary = int(1), shots = goals + int(4), ppGoals = heavy ? Math.min(goals, 1) : 0;
  const team = teamOf(player, game.date);
  const abbreviation = TEAMS.find((item) => item.id === team)!.abbreviation;
  const wgo: Row = {
    player_id: player, player_name: `Skater ${player}`, date: game.date, game_id: game.id, season_id: game.seasonId,
    team_abbrev: abbreviation, current_team_abbreviation: abbreviation, games_played: 1, goals, assists: primary + secondary,
    total_primary_assists: primary, total_secondary_assists: secondary, shots, shooting_percentage: shots ? goals / shots : 0,
    hits: int(4), blocked_shots: int(3), points: goals + primary + secondary, pp_points: ppGoals, pp_goals: ppGoals,
    pp_toi: pp, pp_toi_pct_per_game: Math.min(1, pp / 360), toi_per_game: seconds, es_toi_per_game: seconds - pp - sh,
    pp_toi_per_game: pp, sh_toi_per_game: sh, toi_per_game_5v5: Math.round((seconds - pp - sh) * 0.9),
  };
  const nst: Record<string, Row> = {};
  for (const [strength, share] of STRENGTHS) {
    const toi = strength === "pp" ? pp : strength === "pk" ? sh : Math.round(seconds * share);
    if (toi <= 0) continue;
    const key = { player_id: player, season: game.seasonId, date_scraped: game.date };
    const scaled = strength === "as" || strength === "es" || strength === "5v5";
    const g = scaled ? goals : strength === "pp" ? ppGoals : 0;
    const s = Math.max(g, scaled ? shots : int(2));
    const xg = Number((s * 0.09 + next() * 0.2).toFixed(2));
    const minutes = toi / 60;
    nst[`nst_gamelog_${strength}_counts`] = { ...key, toi, goals: g, total_assists: scaled ? primary + secondary : 0,
      first_assists: scaled ? primary : 0, second_assists: scaled ? secondary : 0, total_points: scaled ? goals + primary + secondary : g,
      shots: s, icf: s + int(3), iff: s + int(1), ixg: xg, iscfs: int(3), hdcf: int(2), ipp: 50, penalties_drawn: int(1),
      total_penalties: int(1), hits: int(3), shots_blocked: int(2) };
    nst[`nst_gamelog_${strength}_rates`] = { ...key, shots_per_60: Number((s / minutes * 60).toFixed(2)),
      ixg_per_60: Number((xg / minutes * 60).toFixed(2)), toi_per_gp: Number(minutes.toFixed(2)) };
    const cf = 5 + int(12), ca = 5 + int(12), sf = 2 + int(8), sa = 2 + int(8), gf = int(2), ga = int(2);
    nst[`nst_gamelog_${strength}_counts_oi`] = { ...key, toi, gf, ga, xgf: Number((next() * 2).toFixed(2)), xga: Number((next() * 2).toFixed(2)),
      sf, sa, off_zone_starts: int(6), def_zone_starts: int(6), neu_zone_starts: int(6), off_zone_start_pct: 50,
      on_ice_sh_pct: Number((gf / sf * 100).toFixed(2)), on_ice_sv_pct: Number(((1 - ga / sa) * 100).toFixed(2)), pdo: 1,
      cf, ca, cf_pct: Number((cf / (cf + ca) * 100).toFixed(2)), ff: Math.round(cf * 0.8), fa: Math.round(ca * 0.8), ff_pct: 50 };
  }
  if (player === PLAYERS.missingFiveOnFive && game.date > "2026-10-20" && game.date < "2026-11-05") {
    for (const kind of ["counts", "rates", "counts_oi"]) delete nst[`nst_gamelog_5v5_${kind}`];
  }
  return { wgo, nst };
}

export function plays(player: number, game: FixtureGame): boolean {
  if (game.type !== 2 || game.date > "2026-12-31") return false;
  const team = teamOf(player, game.date);
  if (team !== game.homeTeamId && team !== game.awayTeamId) return false;
  // Healthy scratches, never the ironman: about one game in nine.
  return player === PLAYERS.ironman || random(player * 131 + game.id)() > 0.11;
}

export function roster(game: FixtureGame, team: number): number[] {
  return PLAYERS.all.filter((player) => teamOf(player, game.date) === team && plays(player, game));
}

/** Inserts rows the way PostgREST does: one statement per table batch, only the listed keys. */
export async function insertRows(db: Client | Pool, table: string, rows: Row[]): Promise<void> {
  if (!rows.length) return;
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].map((column) => `"${column}"`).join(", ");
  await db.query(`insert into public."${table}" (${columns}) select ${columns} from jsonb_populate_recordset(null::public."${table}", $1::jsonb)`, [JSON.stringify(rows)]);
}

export async function seedFixtureSeason(db: Client | Pool): Promise<void> {
  await insertRows(db, "seasons", [20242025, 20252026, SEASON].map((id) => { const year = Math.floor(id / 10000);
    return { id, startDate: `${year}-10-01`, endDate: `${year + 1}-06-30`, regularSeasonEndDate: `${year + 1}-04-15`, numberOfGames: 82 }; }));
  await insertRows(db, "teams", TEAMS.map((team) => ({ ...team, name: team.abbreviation })));
  await insertRows(db, "players", [...PLAYERS.all, PLAYERS.goalie].map((id, index) => ({ id, firstName: "Skater", lastName: String(id), fullName: `Skater ${id}`,
    position: id === PLAYERS.goalie ? "G" : index % 3 === 2 ? "D" : "C", birthDate: "2000-01-01", heightInCentimeters: 185, weightInKilograms: 90,
    team_id: id === PLAYERS.goalie ? 10 : teamOf(id, "2026-12-01") })));
  await insertRows(db, "games", GAMES.map((game) => ({ ...game, startTime: `${game.date}T23:00:00Z` })));
  const wgo: Row[] = [], lines: Row[] = [], power: Row[] = [], clocks: Row[] = [];
  const nst: Record<string, Row[]> = {};
  for (const game of GAMES) for (const team of [game.homeTeamId, game.awayTeamId]) {
    const members = roster(game, team);
    if (!members.length) continue;
    const rows = members.map((player) => appearanceRows(player, game));
    for (const row of rows) {
      wgo.push(row.wgo);
      for (const [table, value] of Object.entries(row.nst)) (nst[table] ??= []).push(value);
    }
    lines.push({ gameId: game.id, teamId: team, forwards: members.slice(0, 4), defensemen: members.slice(4), goalies: [PLAYERS.goalie] });
    const unit = members.slice(0, 5);
    power.push(...unit.map((player) => ({ gameId: game.id, playerId: player, unit: 1, percentageOfPP: 0.2, PPTOI: 60,
      pp_unit_usage_index: 1, pp_unit_relative_toi: 0, pp_vs_unit_avg: 0, pp_share_of_team: 0.5 })));
    clocks.push({ game_id: game.id, team_id: team, availability: "available", qualified: true, clock_seconds: 120, reference_source: "teamGameStats",
      official_class: "nonzero", skater_seconds: Math.max(360, unit.length * 60), calculation_version: "fixture", computed_at: "2026-12-01T00:00:00Z" });
  }
  await insertRows(db, "wgo_skater_stats", wgo);
  for (const [table, rows] of Object.entries(nst)) {
    // 5v5 ids have no default in the baseline copy used here; every table gets explicit ids in insertion order.
    await insertRows(db, table, rows.map((row, index) => ({ id: index + 1, ...row })));
    await db.query("select setval(pg_get_serial_sequence($1, 'id'), $2)", [`public."${table}"`, rows.length + 1]);
  }
  await insertRows(db, "lineCombinations", lines);
  await insertRows(db, "powerPlayCombinations", power);
  await insertRows(db, "pp_team_game_clock", clocks);
}
