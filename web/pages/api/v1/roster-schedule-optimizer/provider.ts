import type { NextApiRequest, NextApiResponse } from "next";
import { requireApiUser } from "lib/api/requireApiUser";
import { requireProviderSyncAccess } from "lib/integrations/providerSyncAccessServer";
import { loadYahooPlanningSnapshot } from "lib/integrations/yahoo/rosterPlanning";
import { compactBridgeForecasts, type BridgeRunProof } from "lib/rosterScheduleData/bridgeForecastWire";
import { YahooLiveDraftError } from "lib/integrations/yahoo/liveDraft";
import { PlanningDataTransportLimitError } from "lib/rosterScheduleData/planningDataTransport";
import { sendPlanningResponse } from "lib/rosterScheduleData/sendPlanningResponse";
import serviceRoleClient from "lib/supabase/server";
import { isFantraxRsoRosterReadEnabled, listFantraxLeagueTeams, loadFantraxChosenTeamRoster, loadFantraxTeamRoster } from "lib/integrations/fantrax/rosterRead";
import { fantraxRsoFixtureFetchOptions } from "lib/integrations/fantrax/rosterReadFixture";
import { FantraxIntegrationError } from "lib/integrations/fantrax/server";

export const config = { api: { responseLimit: false } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Vary", "Authorization, Cookie");
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).end(); }
  const user = await requireApiUser(req, res); if (!user) return;
  try {
    await requireProviderSyncAccess(user.id);
    const body = req.body ?? {};
    // Fantrax, behind one default-off gate (needs a Fantrax-issued API key); otherwise the 409 stands. Read-only:
    //   roster        a linked team, ownership re-checked with the stored Secret ID (verified_owner);
    //   league-teams  the teams in a pasted league ID; chosen-roster  the team the user picked (chosen_by_user, never verified).
    if (body.provider === "fantrax" && ["roster", "league-teams", "chosen-roster"].includes(body.read) && isFantraxRsoRosterReadEnabled()) {
      const period = Number.isInteger(body.period) && body.period > 0 ? body.period : undefined;
      if (body.read !== "league-teams" && typeof body.date !== "string") return res.status(400).json({ success: false, error: "Select a Fantrax team and a date." });
      if (body.read === "roster" && typeof body.teamId !== "string") return res.status(400).json({ success: false, error: "Select a Fantrax team and a date." });
      // Local development only (never on Vercel or in production): sample answers stand in for Fantrax's network.
      const fixture = fantraxRsoFixtureFetchOptions();
      try {
        if (fixture && body.read === "roster") {
          throw new FantraxIntegrationError("Local sample mode doesn't load linked teams: their check needs your stored Fantrax Secret ID. Paste the sample league ID fixtureleague1 instead.", 409, "FANTRAX_SAMPLE_LINKED_UNAVAILABLE");
        }
        const fetchOptions = fixture ?? undefined;
        if (body.read === "league-teams") {
          const league = await listFantraxLeagueTeams({ userId: user.id, leagueId: body.leagueId, fetchOptions });
          return res.status(200).json({ success: true, league: fixture ? { ...league, sample: true } : league });
        }
        const roster = body.read === "roster"
          ? await loadFantraxTeamRoster({ db: serviceRoleClient, userId: user.id, teamId: body.teamId, date: body.date, period })
          : await loadFantraxChosenTeamRoster({ db: serviceRoleClient, userId: user.id, leagueId: body.leagueId, teamKey: body.teamKey, date: body.date, period, fetchOptions });
        return res.status(200).json({ success: true, roster: fixture ? { ...roster, provenance: { ...roster.provenance, sample: true } } : roster });
      } catch (error) {
        if (!(error instanceof FantraxIntegrationError)) throw error;
        // Curated messages only; the last good roster stays with the client.
        return res.status(error.statusCode).json({ success: false, error: error.message, code: error.code, retryAfterSeconds: error.retryAfterSeconds });
      }
    }
    if (body.provider === "fantrax") return res.status(409).json({ success: false, error: "Fantrax settings and identity imports remain available in account settings. This adapter has not verified authoritative in-season roster or availability feeds; use reviewed manual inputs.", capabilities: { roster: false, availability: false, rules: false, matchup: false, acquisitions: false, limitations: ["Draft results are not current rosters."] } });
    if (body.provider !== "yahoo" || typeof body.teamId !== "string" || typeof body.startDate !== "string" || typeof body.endDate !== "string") return res.status(400).json({ success: false, error: "Select a Yahoo team and planning dates." });
    let proofs: BridgeRunProof[] = [];
    const result = await loadYahooPlanningSnapshot({ db: serviceRoleClient, userId: user.id, teamId: body.teamId, startDate: body.startDate, endDate: body.endDate, timeZone: typeof body.timeZone === "string" ? body.timeZone : undefined,
      // An initial Yahoo snapshot may use the provider caches. Refresh provider bypasses them.
      refresh: body.refresh === "manual" ? "manual" : "auto", onBridgeRunProofs: served => { proofs = served; } });
    // Interim bridge projections travel compactly beside the snapshot; the client rebuilds them.
    const snapshot = result.snapshot;
    const bridge = snapshot && Array.isArray(snapshot.forecasts) && Array.isArray(snapshot.players) && Array.isArray(snapshot.games)
      ? compactBridgeForecasts(snapshot.forecasts, snapshot, snapshot.context.seasonId, proofs) : null;
    return await sendPlanningResponse(req, res, { success: true, ...result,
      ...(bridge?.wire ? { snapshot: { ...snapshot, forecasts: bridge.forecasts }, bridgeForecasts: bridge.wire } : {}) });
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    if (error instanceof PlanningDataTransportLimitError) return res.status(503).json({ success: false, code: "planning_range_too_large", error: error.message });
    const status = error && typeof error === "object" && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 503;
    // Typed provider errors contain curated messages, never raw response bodies or credentials.
    const providerError = error instanceof YahooLiveDraftError;
    if (status >= 500) console.error("[rso/provider] snapshot failed", { status, code: providerError ? error.code : "snapshot_unavailable" });
    return res.status(status).json({ success: false, error: providerError && error.code === "yahoo_api_timeout" ? "Yahoo roster/settings reads timed out after retrying. Retained roster inputs can still be used for schedule analysis; provider availability is unverified." : (providerError || status < 500) && error instanceof Error ? error.message : "Provider inputs could not be verified. Your selected plan is preserved.", ...(providerError ? { code: error.code, retryAfterSeconds: error.retryAfterSeconds } : {}) });
  }
}
