import type { loadYahooPlanningSnapshot } from "lib/integrations/yahoo/rosterPlanning";
import type { PlanningPlayer, RosterEntry, SourceEvidence } from "lib/rosterScheduleOptimizer/planningTypes";
import { normalizeYahooLeague, type Scope } from "./league";

// Type only. This module never opens a connection or imports the provider at runtime.
export type YahooPlanningRead = Awaited<ReturnType<typeof loadYahooPlanningSnapshot>>;

/** Independently reviewed facts for exactly one read. Never infer these from diagnostic strings. */
export type YahooPlanningReview = Scope & {
  snapshotId: string;
  teamId: string;
  // Confirms the displayed scoring (including category directions), daily slots and league time zone.
  confirmedSettingsAsOf?: string;
  teamCount?: number;
  opponent?: {
    teamId: string;
    asOf: string;
    roster: (RosterEntry & { eligiblePositions: string[] })[];
  };
  // Original, pre-resolution Yahoo keys for the entire scan, including pending claims.
  scan?: { asOf: string; providerIds: string[] };
};

function receipt(raw: SourceEvidence | undefined, verified = true) {
  const status = raw?.completeness ?? "unknown";
  return {
    source: raw?.source ?? "", asOf: raw?.asOf ?? null, seasonId: raw?.seasonId ?? null,
    completeness: !verified && status === "complete" ? "partial" as const : status,
  };
}

function sameIds(actual: string[], expected: string[]) {
  const keys = new Set(actual);
  return actual.length === expected.length && keys.size === actual.length && new Set(expected).size === expected.length
    && expected.every(id => id.trim() && keys.has(id));
}

/** Read-only projection. The catalog includes unscanned players and is never itself the waiver list. */
export function adaptYahooPlanningRead(read: YahooPlanningRead, review?: YahooPlanningReview) {
  const { snapshot, capabilities } = read;
  const { context, evidence, opponent, players, roster } = snapshot;
  const checked = review && review.snapshotId === snapshot.id && review.teamId === context.teamId
    && review.leagueId === context.leagueId && review.seasonId === context.seasonId ? review : undefined;

  // yahooLeagueRules describes waiver settings. Its timestamp is the settings read time,
  // but "complete" alone does not verify the league's scoring or lineup configuration.
  const settings = evidence.yahooLeagueRules;
  const rules = receipt(settings);
  rules.completeness = settings?.asOf && checked?.confirmedSettingsAsOf === settings.asOf ? "complete" : "unknown";
  if (rules.completeness === "complete") rules.source = "Reviewed scoring and daily slots from " + rules.source;

  // The scoreboard flattens a matched opponent to active rows and can silently omit unmatched IDs.
  const peer = checked?.opponent;
  const matchesPeer = !!peer && capabilities.matchup && !!opponent && peer.teamId !== context.teamId
    && sameIds(opponent.roster.map(p => p.playerId), peer.roster.map(p => p.playerId));
  const reviewed = new Map((matchesPeer ? peer.roster : []).map(p => [p.playerId, p]));
  const owned = new Set(roster.map(p => p.playerId));
  const projected = players.map((p): PlanningPlayer => {
    const manual = reviewed.get(p.id);
    const requiresKey = owned.has(p.id) || p.availability === "free_agent" || p.availability === "waivers";
    const missingIdentity = p.identityGap || p.nhlId === null || !Number.isSafeInteger(p.nhlId) || p.nhlId <= 0
      || (requiresKey && !p.providerId?.trim());
    if (missingIdentity) return { ...p, identityGap: true, eligibilityVerified: false, availability: "unknown" };
    if (manual && !owned.has(p.id) && p.availability === "rostered") {
      return { ...p, eligiblePositions: manual.eligiblePositions, eligibilityVerified: true };
    }
    return p;
  });

  // Only a provider key on a non-rostered row identifies a discovery result. Keep unknown
  // status intact even when the scan reached its last page. A missing key cannot prove a match.
  const listed = projected.filter(p => p.availability !== "rostered" && !owned.has(p.id) && p.providerId);
  const scan = checked?.scan;
  const availability = receipt(evidence.availability, capabilities.availability);
  if (availability.completeness === "complete" && scan && (scan.asOf !== availability.asOf
    || !sameIds(listed.map(p => p.providerId ?? ""), scan.providerIds)
    || listed.some(p => p.availability === "unknown" || !p.eligibilityVerified))) {
    availability.completeness = "partial";
  }

  const league = normalizeYahooLeague({
    snapshot: {
      context, roster, players: projected, rules: snapshot.rules, games: snapshot.games,
      lockedAssignments: snapshot.lockedAssignments,
      evidence: {
        rules, roster: receipt(evidence.roster, capabilities.roster),
        availability, schedule: receipt(evidence.schedule),
      },
    },
    leagueName: context.leagueId, teamName: context.teamId, teamCount: checked?.teamCount ?? null,
    peers: peer && matchesPeer ? [{
      teamKey: peer.teamId, name: peer.teamId, roster: peer.roster,
      evidence: { source: "Reviewed matchup roster and eligibility", asOf: peer.asOf,
        completeness: "complete", seasonId: context.seasonId },
    }] : [],
    scheduleTeams: [...new Set(snapshot.games.map(g => g.teamAbbreviation))],
    wireIds: listed.map(p => p.id), scannedPlayers: scan?.providerIds.length ?? null,
  });

  return {
    league, snapshotId: snapshot.id,
    // Keep the provider and NHL identities for audit without forwarding private account metadata.
    players: projected.map(({ id, nhlId, providerId, availability }) => ({
      id, nhlId, providerId: providerId ?? null, availability,
    })),
  };
}
