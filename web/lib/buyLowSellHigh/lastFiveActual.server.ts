import { CURRENT_INPUT_SEASON } from "./currentInput";
import { ACTUAL_COLUMNS, LAST_FIVE_GAMES, lastFiveActual, MANUAL_JOB, NIGHTLY_JOB, UNAVAILABLE, type LastFiveActual, type ReadReceipt } from "./lastFiveActual";

/** Two bounded reads of our own tables per player. No provider request, no write. */
export const GAME_COLUMNS = ["date", "season_id", "games_played", "opponent_team_abbrev", ...Object.values(ACTUAL_COLUMNS)].join(",");
export const RECEIPT_COLUMNS = "job_name,run_time,status,url:details->>url,season:details->context->season,startDate:details->context->startDate,endDate:details->context->endDate,datesProcessed:details->context->datesProcessed,failedDates:details->context->failedDates";
const RECEIPT_LIMIT = 400;

export async function readLastFiveActual(playerId: number, client?: any): Promise<LastFiveActual> {
  try {
    const db = client ?? (await import("lib/supabase/server")).getServiceRoleClient();
    const games = await db.from("wgo_skater_stats").select(GAME_COLUMNS).eq("player_id", playerId).eq("season_id", CURRENT_INPUT_SEASON).gt("games_played", 0)
      .order("date", { ascending: false }).limit(LAST_FIVE_GAMES);
    if (games.error || !Array.isArray(games.data)) return UNAVAILABLE;
    const rows = games.data as Record<string, unknown>[], oldest = rows[rows.length - 1]?.date;
    if (typeof oldest !== "string") return lastFiveActual(rows, [], CURRENT_INPUT_SEASON);
    const receipts = await db.from("cron_job_audit").select(RECEIPT_COLUMNS).in("job_name", [NIGHTLY_JOB, MANUAL_JOB]).gte("run_time", oldest)
      .order("run_time", { ascending: false }).limit(RECEIPT_LIMIT);
    // Without receipts the games are still true; only the read dates are unknown.
    return lastFiveActual(rows, receipts.error || !Array.isArray(receipts.data) ? [] : receipts.data as ReadReceipt[], CURRENT_INPUT_SEASON);
  } catch { return UNAVAILABLE; }
}
