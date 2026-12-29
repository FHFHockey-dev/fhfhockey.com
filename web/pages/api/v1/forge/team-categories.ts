import type { NextApiRequest, NextApiResponse } from "next";
import supabase from "lib/supabase/server";
import { FORGE_DAILY_BRIDGE_VERSION } from "lib/rosterScheduleData/bridgeForecastWire";
import { loadPlanningData } from "lib/rosterScheduleData/planning";
import { pages } from "lib/rosterScheduleData/planningInputs";
import { buildTeamCategoryTotals, type LineupRow } from "lib/gameGridForecasts/teamCategoryTotals";

/** Game Grid team totals (TJ, 2026-12-28). One shared, read-only answer: the server sets the window, nothing is stored,
 * and the study owner's ruling bars goalie values from the reply and the logs. */
const DAY_MS = 86400000, DAYS_AHEAD = 7, SHARE_SECONDS = 300, UNAVAILABLE_SHARE_SECONDS = 60;
const LINEUP_COLUMNS = "run_id,game_id,player_id,team_id,availability_state:uncertainty->availability->>state,availability_game_id:uncertainty->availability->>game_id";

// Block optional bridge reports and accepted-news receipts before any query, for this route only.
const REPORT_TABLES = new Set(["forge_board_news_events", "player_forecast_lineup_snapshots", "player_forecast_lineup_assignments",
  "player_forecast_goalie_start_observations", "player_forecast_observation_conflicts", "player_forecast_conflict_resolutions"]);
const forecastReader = new Proxy<Parameters<typeof loadPlanningData>[0]>(supabase, {
  get(client, property) {
    if (property !== "from") return Reflect.get(client, property);
    return (table: string) => {
      if (REPORT_TABLES.has(table)) throw new Error("Game Grid excludes daily reports");
      return client.from(table);
    };
  },
});

const share = (res: NextApiResponse, seconds: number) => res.setHeader("Cache-Control", `public, max-age=0, s-maxage=${seconds}`);
const etDate = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit",
  day: "2-digit" }).format(at);

/** One read of everything, and until when it may be shared. It never throws. */
async function readTotals() {
  const started = Date.now(), now = new Date();
  let stage = "planner_read_failed";
  const log = (teams: number, games: number, result: string) =>
    console.info(`[game-grid/team-categories] ${JSON.stringify({ ms: Date.now() - started, teams, games, result })}`);
  try {
    const startDate = etDate(now), year = Number(startDate.slice(0, 4));
    const startYear = Number(startDate.slice(5, 7)) >= 7 ? year : year - 1;
    const endDate = new Date(Date.parse(`${startDate}T12:00:00Z`) + DAYS_AHEAD * DAY_MS).toISOString().slice(0, 10);
    // Issued revision discovery reads accepted news before admission. This grid only uses daily bridge lines.
    const data = await loadPlanningData(forecastReader, { seasonId: startYear * 10000 + startYear + 1, startDate, endDate },
      { now, forecastsEnabled: false, forgeDailyBridge: true, consumer: "rso", retryBridgeReadFailure: true,
        skipOwnership: true, skipRecentForm: true });
    stage = "lineup_read_failed";
    const upcoming = data.games.filter(game => game.status === "scheduled" && game.date >= startDate && game.date <= endDate
      && game.startsAt && Date.parse(game.startsAt) > now.getTime());
    const gameIds = [...new Set(upcoming.map(game => Number(game.id)))];
    const prefix = `${FORGE_DAILY_BRIDGE_VERSION}:`;
    const runIds = [...new Set(data.forecasts.filter(line => line.revisionId.startsWith(prefix)).map(line => line.revisionId.slice(prefix.length)))];
    const deadline = Date.now() + 6000;
    const runRows = runIds.length && gameIds.length ? await pages(() => supabase.from("forge_player_projections")
      .select(LINEUP_COLUMNS, { count: "exact" }).in("run_id", runIds).in("game_id", gameIds).eq("horizon_games", 1)
      .order("run_id").order("game_id").order("player_id"), deadline, 10000, row => [row.run_id, row.game_id, row.player_id]) : [];
    stage = "totals_failed";
    const reply = buildTeamCategoryTotals({ now, players: data.players, games: upcoming, forecasts: data.forecasts,
      runRows: runRows as LineupRow[], editions: data.evidence.forecasts.editions ?? [] });
    // A game can start while the shared reads are in flight. Do not serve it even once.
    const finished = Date.now();
    reply.games = reply.games.filter(game => Date.parse(game.startsAt) > finished);
    const nextStart = Math.min(...upcoming.map(game => Date.parse(game.startsAt!)));
    log(new Set(reply.games.map(game => game.team)).size, new Set(reply.games.map(game => game.gameId)).size, reply.status);
    return { reply, nextStart, seconds: reply.status === "unavailable" ? UNAVAILABLE_SHARE_SECONDS : SHARE_SECONDS };
  } catch {
    // Answered and shared, so an outage is not one full planner read per visitor. No error text leaves.
    log(0, 0, stage);
    return { reply: { status: "unavailable" as const, generatedAt: now.toISOString(), games: [] },
      nextStart: Infinity, seconds: UNAVAILABLE_SHARE_SECONDS };
  }
}

/** Visitors who arrive while a read is running share it, so the server never runs two at once. */
let reading: ReturnType<typeof readTotals> | null = null;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" || Object.keys(req.query).length) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(req.method === "GET" ? 400 : 405).json({ error: "This address takes a plain GET and nothing else." });
  }
  reading ??= readTotals().finally(() => { reading = null; });
  const { reply, nextStart, seconds } = await reading;
  // Never shared past the next puck drop; with no upcoming game the floor is infinite and the limit alone applies.
  share(res, Math.max(0, Math.min(seconds, Math.floor((nextStart - Date.now()) / 1000))));
  return res.status(200).json(reply);
}
