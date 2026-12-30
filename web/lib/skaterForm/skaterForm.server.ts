import { CURRENT_INPUT_SEASON } from "../buyLowSellHigh/currentInput";
import { MANUAL_JOB, NIGHTLY_JOB, type ReadReceipt } from "../buyLowSellHigh/lastFiveActual";
import { GAME_COLUMNS, RECEIPT_COLUMNS } from "../buyLowSellHigh/lastFiveActual.server";
import { skaterForm, type SkaterForm } from "./skaterForm";

/** Three bounded reads of our own tables. No provider request, no write. Null: no such player. */
export const FORM_COLUMNS = GAME_COLUMNS + ",team_abbrev";

export async function readSkaterForm(playerId: number, client?: any): Promise<SkaterForm | null> {
  let player: { id: number; name: string; position: string | null } | null = null;
  try {
    const db = client ?? (await import("lib/supabase/server")).getServiceRoleClient();
    const who = await db.from("players").select("id,fullName,position").eq("id", playerId).maybeSingle();
    if (who.error) return { status: "unavailable", player };
    if (!who.data) return null;
    player = { id: playerId, name: String(who.data.fullName), position: who.data.position ?? null };
    if (player.position === "G") return { status: "goalie", player };
    const games = await db.from("wgo_skater_stats").select(FORM_COLUMNS).eq("player_id", playerId).eq("season_id", CURRENT_INPUT_SEASON).gt("games_played", 0)
      .order("date", { ascending: false }).limit(100);
    if (games.error || !Array.isArray(games.data)) return { status: "unavailable", player };
    const rows = games.data as Record<string, unknown>[], oldest = rows[Math.min(4, rows.length - 1)]?.date;
    if (typeof oldest !== "string") return skaterForm(player, rows, [], CURRENT_INPUT_SEASON);
    const receipts = await db.from("cron_job_audit").select(RECEIPT_COLUMNS).in("job_name", [NIGHTLY_JOB, MANUAL_JOB]).gte("run_time", oldest)
      .order("run_time", { ascending: false }).limit(400);
    // Without receipts the games are still true; only the read dates are unknown.
    return skaterForm(player, rows, receipts.error || !Array.isArray(receipts.data) ? [] : receipts.data as ReadReceipt[], CURRENT_INPUT_SEASON);
  } catch { return { status: "unavailable", player }; }
}
