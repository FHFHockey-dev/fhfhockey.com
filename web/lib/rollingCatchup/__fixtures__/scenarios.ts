// PRD E-3: the start-state damage (0, 10) and the input mutations (1-9). 11 (mid-claim correction) and 12 (stale worker)
// are interleavings, so they live in the tick tests. Each mutation is plain SQL, as an ingestion writer would leave it.
import type { Client, Pool } from "pg";
import { appearanceRows, CURRENT_DATES, GAMES, insertRows, PLAYERS, plays, SEASON, teamOf } from "./fixtureSeason";

type Db = Client | Pool;
const playedDates = (player: number) => GAMES.filter((game) => game.seasonId === SEASON && plays(player, game)).map((game) => game.date).sort();
const gameOn = (player: number, date: string) => GAMES.find((game) => game.date === date && plays(player, game))!;
const missedGame = (player: number, after: string) => GAMES.filter((game) => game.seasonId === SEASON && game.type === 2 && game.date > after && game.date < "2026-12-01"
  && [game.homeTeamId, game.awayTeamId].includes(teamOf(player, game.date)) && !plays(player, game)).sort((a, b) => a.date.localeCompare(b.date))[0];

/** A player scratched from an older game: scenario 1 delivers that appearance late. */
export const LATE = (() => {
  const player = PLAYERS.all.find((id) => id !== PLAYERS.ironman && missedGame(id, "2026-10-12"))!;
  return { player, game: missedGame(player, "2026-10-12") };
})();
export const CORRECTED = { player: PLAYERS.traded, date: playedDates(PLAYERS.traded)[4] };
export const DELETED = { player: PLAYERS.newYorkRegular, date: playedDates(PLAYERS.newYorkRegular)[6] };
export const LINE_GAME = gameOn(PLAYERS.bostonRegular, playedDates(PLAYERS.bostonRegular)[8]);
/** The appearance with exactly 21 later current-season appearances. */
export const TWENTY_ONE_BACK = { player: PLAYERS.ironman, date: playedDates(PLAYERS.ironman).at(-22)! };
export const INSERTED_TEAM_GAME = { id: 2026020902, date: "2026-10-30", homeTeamId: 10, awayTeamId: 6 };
export const REDATED_TEAM_GAME = GAMES.find((game) => game.seasonId === SEASON && game.type === 2 && [game.homeTeamId, game.awayTeamId].includes(8) && game.date > "2026-11-01")!;
export const EARLIER_SEASON = { player: PLAYERS.heavyPowerPlay };

export type Scenario = { id: number; name: string; mutate(db: Db): Promise<void> };

export const INPUT_SCENARIOS: Scenario[] = [
  { id: 1, name: "a late insert on an older date", async mutate(db) {
    const { wgo, nst } = appearanceRows(LATE.player, LATE.game);
    await insertRows(db, "wgo_skater_stats", [wgo]);
    for (const [table, row] of Object.entries(nst)) await insertRows(db, table, [{ id: 900001, ...row }]);
  } },
  { id: 2, name: "a value correction on an older date", async mutate(db) {
    const key = [CORRECTED.player, CORRECTED.date];
    await db.query("update public.wgo_skater_stats set shots = shots + 2, goals = goals + 1, points = points + 1 where player_id = $1 and date = $2", key);
    for (const strength of ["as", "es", "5v5"]) await db.query(`update public.nst_gamelog_${strength}_counts set shots = shots + 2, goals = goals + 1, total_points = total_points + 1 where player_id = $1 and date_scraped = $2`, key);
  } },
  { id: 3, name: "a deleted appearance", async mutate(db) {
    const key = [DELETED.player, DELETED.date];
    await db.query("delete from public.wgo_skater_stats where player_id = $1 and date = $2", key);
    for (const strength of ["as", "es", "5v5", "pp", "pk"]) for (const kind of ["counts", "rates", "counts_oi"]) {
      await db.query(`delete from public.nst_gamelog_${strength}_${kind} where player_id = $1 and date_scraped = $2`, key);
    }
  } },
  { id: 4, name: "a team-game date change with its appearances", async mutate(db) {
    await db.query("update public.games set date = date + 1 where id = $1", [REDATED_TEAM_GAME.id]);
    const players = (await db.query("update public.wgo_skater_stats set date = date + 1 where game_id = $1 returning player_id", [REDATED_TEAM_GAME.id])).rows.map((row) => row.player_id);
    for (const strength of ["as", "es", "5v5", "pp", "pk"]) for (const kind of ["counts", "rates", "counts_oi"]) {
      await db.query(`update public.nst_gamelog_${strength}_${kind} set date_scraped = date_scraped + 1 where date_scraped = $1 and player_id = any ($2)`, [REDATED_TEAM_GAME.date, players]);
    }
  } },
  { id: 5, name: "a line and power-play combination change", async mutate(db) {
    await db.query(`update public."lineCombinations" set forwards = forwards[2:4] || defensemen[1:1], defensemen = defensemen[2:] || forwards[1:1] where "gameId" = $1 and "teamId" = 6`, [LINE_GAME.id]);
    await db.query(`update public."powerPlayCombinations" set unit = 2, pp_share_of_team = 0.25 where "gameId" = $1 and "playerId" = $2`, [LINE_GAME.id, PLAYERS.bostonRegular - 1]);
  } },
  { id: 6, name: "a team-of-record change", async mutate(db) {
    await db.query("update public.players set team_id = 3 where id = $1", [PLAYERS.bostonRegular]);
  } },
  { id: 8, name: "a team-game insertion with no player row", async mutate(db) {
    const { id, date, homeTeamId, awayTeamId } = INSERTED_TEAM_GAME;
    await insertRows(db, "games", [{ id, date, homeTeamId, awayTeamId, seasonId: SEASON, type: 2, startTime: `${date}T23:00:00Z` }]);
  } },
  { id: 9, name: "a correction 21 appearances back", async mutate(db) {
    await db.query("update public.nst_gamelog_as_counts set hits = hits + 7 where player_id = $1 and date_scraped = $2", [TWENTY_ONE_BACK.player, TWENTY_ONE_BACK.date]);
  } },
];

/** Scenario 7 is separate: it must become needs_approval and change nothing. */
export const EARLIER_SEASON_CHANGE: Scenario = { id: 7, name: "an earlier-season change", async mutate(db) {
  await db.query(`update public.nst_gamelog_as_counts set hits = hits + 5 where player_id = $1 and season = 20252026
    and date_scraped = (select min(date_scraped) from public.nst_gamelog_as_counts where player_id = $1 and season = 20252026)`, [EARLIER_SEASON.player]);
} };

/** Scenario 0: a start state the seed must repair. Stale values, a missing pair, a half pair and an orphan pair. */
export async function damageStartState(db: Db): Promise<{ stale: number; orphan: string }> {
  const date = CURRENT_DATES[5];
  const stale = await db.query("update public.rolling_player_game_metrics set hits_per_60_last5 = coalesce(hits_per_60_last5, 0) + 3 where player_id = $1 and season = $2", [PLAYERS.ironman, SEASON]);
  for (const table of ["rolling_player_game_metrics", "rolling_player_metric_support_payloads"]) {
    await db.query(`delete from public.${table} where player_id = $1 and game_date = $2`, [PLAYERS.heavyPowerPlay, playedDates(PLAYERS.heavyPowerPlay)[3]]);
  }
  await db.query("delete from public.rolling_player_metric_support_payloads where player_id = $1 and game_date = $2 and strength_state = 'pp'", [PLAYERS.bostonRegular, playedDates(PLAYERS.bostonRegular)[2]]);
  const orphanDate = `${date.slice(0, 8)}${String(Number(date.slice(8)) + 1).padStart(2, "0")}`;
  await db.query("insert into public.rolling_player_game_metrics (player_id, game_date, season, strength_state, updated_at) values ($1, $2, $3, 'all', '2026-11-01Z')", [PLAYERS.ironman, orphanDate, SEASON]);
  await db.query("insert into public.rolling_player_metric_support_payloads (player_id, game_date, season, strength_state, updated_at) values ($1, $2, $3, 'all', '2026-11-01Z')", [PLAYERS.ironman, orphanDate, SEASON]);
  return { stale: stale.rowCount ?? 0, orphan: `${PLAYERS.ironman}|${orphanDate}|all` };
}

/** Scenario 10: identical values, but the support row was committed without its metrics row. */
export async function splitOnePair(db: Db): Promise<string> {
  const date = playedDates(PLAYERS.bostonRegular)[10];
  // The stamp-integrity triggers, when applied, would undo this on the spot; a pair split before them would not be.
  await db.query("alter table public.rolling_player_metric_support_payloads disable trigger user");
  await db.query("update public.rolling_player_metric_support_payloads set updated_at = updated_at + interval '1 hour' where player_id = $1 and game_date = $2 and strength_state = '5v5'", [PLAYERS.bostonRegular, date]);
  await db.query("alter table public.rolling_player_metric_support_payloads enable trigger user");
  return `${PLAYERS.bostonRegular}|${date}|5v5`;
}
