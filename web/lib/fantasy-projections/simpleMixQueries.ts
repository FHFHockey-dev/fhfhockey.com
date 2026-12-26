import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAllSupabasePages } from "lib/supabase/pagination";

import {
  SIMPLE_MIX_LAST_SEASON_ID,
  SIMPLE_MIX_SEASON_ID,
  buildSimpleMix,
  type SimpleMixGameRow,
  type SimpleMixPayload,
  type SimpleMixTeamRow,
  type SimpleMixTotalsRow,
} from "./simpleMix";

/** Reads two seasons of skater totals and this season's schedule. Never reads a goalie. */
export async function loadSimpleMix(
  supabase: SupabaseClient<any>,
  now: Date = new Date(),
): Promise<SimpleMixPayload | null> {
  const [totals, games, teams] = await Promise.all([
    fetchAllSupabasePages<SimpleMixTotalsRow>(({ from, to }) =>
      supabase
        .from("wgo_skater_stats_totals")
        .select(
          "player_id,season,player_name,position_code,current_team_abbreviation,games_played,toi_per_game,goals,assists,shots,hits,blocked_shots,pp_goals,pp_primary_assists,pp_secondary_assists,updated_at",
        )
        .in("season", [String(SIMPLE_MIX_LAST_SEASON_ID), String(SIMPLE_MIX_SEASON_ID)])
        .in("position_code", ["C", "L", "R", "D"])
        .order("player_id")
        .order("season")
        .range(from, to),
    ),
    fetchAllSupabasePages<SimpleMixGameRow>(({ from, to }) =>
      supabase
        .from("games")
        .select("date,startTime,homeTeamId,awayTeamId")
        .eq("seasonId", SIMPLE_MIX_SEASON_ID)
        .eq("type", 2)
        .order("id")
        .range(from, to),
    ),
    fetchAllSupabasePages<SimpleMixTeamRow>(({ from, to }) =>
      supabase.from("teams").select("id,abbreviation").order("id").range(from, to),
    ),
  ]);
  return buildSimpleMix({ totals, games, teams, now });
}
