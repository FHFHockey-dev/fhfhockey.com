import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { requireApiUser } from "lib/api/requireApiUser";
import { parseLeagueConfirmations } from "lib/rosterScheduleOptimizer/leagueConfirmations";
import serviceRoleClient from "lib/supabase/server";

/**
 * League settings saved to the account (TJ 2026-12-06): one record per signed-in user and provider league team, read
 * when a league opens and replaced as the manager answers. Open to every signed-in user; it deliberately does not check
 * the paid `rso_account_save` capability that gates "Save to account". Manual leagues are not saved.
 * The user is only ever the verified session's: nothing in the query or body names one.
 */
export const config = { api: { bodyParser: { sizeLimit: "64kb" } } };
export const LEAGUE_SETTINGS_BYTE_BUDGET = 48_000;
/** Far above any real number of league teams; stops one account filling the table. */
export const LEAGUE_SETTINGS_ROW_LIMIT = 500;

const TABLE = "rso_league_settings";
const select = "lock_version,settings,updated_at";
const fail = (res: NextApiResponse, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });
const teamSchema = z.object({
  provider: z.enum(["yahoo", "fantrax"]),
  seasonId: z.number().int().min(20002001).max(21992200).refine(season => season % 10000 === Math.floor(season / 10000) + 1, "Invalid season."),
  leagueId: z.string().trim().min(1).max(200),
  teamId: z.string().trim().min(1).max(200).refine(team => team !== "manual", "Manual leagues are not saved."),
}).strict();
const putSchema = z.object({ team: teamSchema, settings: z.unknown(), expectedVersion: z.number().int().positive().nullable() }).strict();
const output = (row: any) => row ? { settings: parseLeagueConfirmations(row.settings) ?? { version: 1, confirmedRuleNotes: [] }, version: row.lock_version, updatedAt: row.updated_at } : null;
const teamFilter = (query: any, userId: string, team: z.infer<typeof teamSchema>) =>
  query.eq("user_id", userId).eq("provider", team.provider).eq("season_id", team.seasonId).eq("league_id", team.leagueId).eq("team_id", team.teamId);
// Before the migration is applied the table is missing: answer plainly so the page stays on its browser record.
const missingTable = (error: any) => error?.code === "42P01" || error?.code === "PGRST205";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET" && req.method !== "PUT") { res.setHeader("Allow", "GET, PUT"); return fail(res, 405, "method_not_allowed", "GET or PUT is required."); }
  const user = await requireApiUser(req, res, { onUnauthorized: (message) => fail(res, 401, "authentication_required", message) });
  if (!user) return;
  // The table is created by the accompanying migration, before generated types are refreshed.
  const db = serviceRoleClient as any;
  try {
    if (req.method === "GET") {
      const parsed = teamSchema.safeParse({ provider: req.query.provider, seasonId: Number(req.query.seasonId), leagueId: req.query.leagueId, teamId: req.query.teamId });
      if (!parsed.success) return fail(res, 400, "invalid_team", "A provider league team is required.");
      const { data, error } = await teamFilter(db.from(TABLE).select(select), user.id, parsed.data).maybeSingle();
      if (missingTable(error)) return fail(res, 503, "league_settings_unavailable", "League settings are not available on the account yet.");
      if (error) throw error;
      return res.status(200).json({ data: output(data) });
    }
    const body = putSchema.safeParse(req.body);
    if (!body.success) return fail(res, 400, "invalid_league_settings", "A provider league team, its settings and the expected version are required.");
    const settings = parseLeagueConfirmations(body.data.settings);
    if (!settings) return fail(res, 400, "invalid_league_settings", "The league settings are not a supported record.");
    if (Buffer.byteLength(JSON.stringify(settings), "utf8") > LEAGUE_SETTINGS_BYTE_BUDGET) return fail(res, 413, "league_settings_too_large", "These league settings are too large to save.");
    const { team, expectedVersion } = body.data;
    if (expectedVersion === null) {
      const counted = await db.from(TABLE).select("id", { count: "exact", head: true }).eq("user_id", user.id);
      if (missingTable(counted.error)) return fail(res, 503, "league_settings_unavailable", "League settings are not available on the account yet.");
      if (counted.error) throw counted.error;
      if ((counted.count ?? 0) >= LEAGUE_SETTINGS_ROW_LIMIT) return fail(res, 409, "league_settings_limit", "This account holds the most league settings it can.");
      const { data, error } = await db.from(TABLE).insert({ user_id: user.id, provider: team.provider, season_id: team.seasonId, league_id: team.leagueId, team_id: team.teamId, lock_version: 1, settings }).select(select).single();
      if (error?.code === "23505") return fail(res, 409, "version_conflict", "These league settings were saved elsewhere first. Nothing was overwritten.");
      if (error) throw error;
      return res.status(200).json({ data: output(data) });
    }
    const { data, error } = await teamFilter(db.from(TABLE).update({ settings, lock_version: expectedVersion + 1 }), user.id, team)
      .eq("lock_version", expectedVersion).select(select).maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, 409, "version_conflict", "These league settings changed elsewhere. Nothing was overwritten.");
    return res.status(200).json({ data: output(data) });
  } catch (error) {
    console.error("RSO league settings request failed", { method: req.method, code: (error as any)?.code ?? null });
    return fail(res, 500, "league_settings_failed", "League settings could not be read or saved.");
  }
}
