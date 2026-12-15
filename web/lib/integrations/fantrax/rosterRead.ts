import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "lib/supabase/database-generated.types";

import { fantraxApiKey, getFantraxLeagueInfo, getFantraxLeagues, getFantraxTeamRosters } from "./client";
import { FANTRAX_PROVIDER } from "./config";
import { normalizeFantraxDiscovery } from "./normalize";
import { FantraxIntegrationError, loadFantraxSecret, mappedError } from "./server";

type DbClient = SupabaseClient<Database>;
type UnknownRecord = Record<string, unknown>;
type FetchOptions = Parameters<typeof getFantraxLeagues>[1];

/**
 * ASSUMED getTeamRosters shape. Fantrax API v1.8 documents only that the call returns every team's roster with
 * "statuses, positions" (and salary/contract data, which is never read here). Until one authorized read confirms the
 * real fields, every name below is an assumption held in this one place; anything unexpected fails closed.
 */
const ASSUMED = {
  rosterItems: "rosterItems",
  playerId: "id",
  slot: "position",
  status: "status",
  eligibility: "eligiblePos",
} as const;
const STATUS: Record<string, FantraxRosterStatus> = {
  ACTIVE: "active", RESERVE: "bench", INJURED_RESERVE: "IR", MINORS: "minors",
};
const ELIGIBLE_POSITIONS = new Set(["C", "LW", "RW", "D", "G"]);
// Date-only until a real response shows the format; a timestamp would need a league time zone FHFH has not verified.
const ISO_DATE = /^(\d{4}-\d{2}-\d{2})$/;
export const FANTRAX_ROSTER_SHAPE_QUALIFICATION = "assumed-unqualified" as const;

export type FantraxRosterStatus = "active" | "bench" | "IR" | "minors";
export type FantraxRosterPlayer = {
  fantraxPlayerId: string;
  nhlPlayerId: number | null;
  identity: "verified" | "missing" | "ambiguous";
  status: FantraxRosterStatus;
  /** The lineup slot the player fills this period (e.g. a flexible SKT or F slot). Never a position he is eligible for. */
  slot: string | null;
  /** League-specific eligibility as Fantrax reported it; null when not reported. Never inferred from the slot. */
  eligiblePositions: string[] | null;
  eligibilityVerified: false;
};
export type FantraxRosterPeriod = { number: number; startDate: string; endDate: string };
export type FantraxRosterRead = {
  league: { externalLeagueId: string; name: string };
  team: { externalTeamId: string; name: string };
  period: FantraxRosterPeriod & { selectedForDate: string };
  players: FantraxRosterPlayer[];
  gaps: { missingIds: string[]; ambiguousIds: string[] };
  provenance: { source: "fantrax_getTeamRosters"; apiVersion: "v1.8 (Beta)"; fetchedAt: string; shape: typeof FANTRAX_ROSTER_SHAPE_QUALIFICATION; fantraxRequests: number };
  capabilities: { roster: true; availability: false; rules: false; matchup: false; acquisitions: false; limitations: string[] };
};

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : null;
}

function mismatch(detail: string): never {
  throw new FantraxIntegrationError(`Fantrax returned a roster response FHFH cannot verify (${detail}).`, 502, "FANTRAX_SCHEMA_MISMATCH");
}

export function isFantraxRsoRosterReadEnabled(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.FANTRAX_RSO_ROSTER_READ === "true";
}

/** The one roster period containing `date`, from getLeagueInfo's rosterPeriods. No match, or two, is an error. */
export function selectFantraxRosterPeriod(leagueInfo: unknown, date: string): FantraxRosterPeriod {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new FantraxIntegrationError("Choose a planning date.", 400, "FANTRAX_DATE_INVALID");
  const periods = record(leagueInfo)?.rosterPeriods;
  if (!Array.isArray(periods) || !periods.length) mismatch("no roster periods");
  const parsed = periods.map((raw) => {
    const row = record(raw);
    const start = typeof row?.startDate === "string" ? ISO_DATE.exec(row.startDate)?.[1] : undefined;
    const end = typeof row?.endDate === "string" ? ISO_DATE.exec(row.endDate)?.[1] : undefined;
    const number = typeof row?.number === "number" ? row.number : typeof row?.number === "string" && /^\d+$/.test(row.number) ? Number(row.number) : NaN;
    if (!start || !end || !Number.isInteger(number) || number < 1 || start > end) mismatch("roster period calendar");
    return { number, startDate: start, endDate: end };
  });
  const matches = parsed.filter((period) => period.startDate <= date && date <= period.endDate);
  if (matches.length !== 1) {
    throw new FantraxIntegrationError(matches.length
      ? "Fantrax lists overlapping roster periods for this date; the roster was not loaded."
      : "This date is outside the league's Fantrax roster periods; the roster was not loaded.", 422, "FANTRAX_PERIOD_UNRESOLVED");
  }
  return matches[0];
}

/** Only the owned team's roster for the requested period; every other team in the response is dropped unread. */
export function normalizeFantraxTeamRoster(payload: unknown, teamKey: string, period: number) {
  const root = record(payload);
  if (root?.period != null && Number(root.period) !== period) {
    throw new FantraxIntegrationError("Fantrax answered for a different roster period; the roster was not loaded.", 502, "FANTRAX_PERIOD_MISMATCH");
  }
  const rosters = record(root?.rosters);
  if (!rosters) mismatch("no rosters");
  const team = record(rosters[teamKey]);
  if (!team) throw new FantraxIntegrationError("Fantrax returned no roster for your team; nothing was loaded.", 502, "FANTRAX_TEAM_ROSTER_MISSING");
  const items = team[ASSUMED.rosterItems];
  if (!Array.isArray(items)) mismatch("roster items");
  if (!items.length) throw new FantraxIntegrationError("Fantrax returned an empty roster; nothing was loaded.", 502, "FANTRAX_ROSTER_EMPTY");
  const seen = new Set<string>();
  return items.map((raw) => {
    const item = record(raw);
    if (!item) mismatch("roster item");
    const id = item[ASSUMED.playerId];
    const status = typeof item[ASSUMED.status] === "string" ? STATUS[item[ASSUMED.status] as string] : undefined;
    if (typeof id !== "string" || !id.trim() || seen.has(id)) mismatch("player id");
    if (!status) mismatch("player status");
    seen.add(id);
    const slotValue = item[ASSUMED.slot];
    if (slotValue != null && (typeof slotValue !== "string" || !slotValue.trim())) mismatch("lineup slot");
    const eligibilityValue = item[ASSUMED.eligibility];
    let eligiblePositions: string[] | null = null;
    if (eligibilityValue != null) {
      if (typeof eligibilityValue !== "string") mismatch("eligibility");
      eligiblePositions = [...new Set(eligibilityValue.split(",").map((position) => position.trim().toUpperCase()))];
      if (!eligiblePositions.length || eligiblePositions.some((position) => !ELIGIBLE_POSITIONS.has(position))) mismatch("eligibility");
    }
    return { fantraxPlayerId: id, status, slot: typeof slotValue === "string" ? slotValue.trim() : null, eligiblePositions };
  });
}

/** Read-only: only identities FHFH has already verified. Unmapped or doubly mapped players are surfaced, never guessed. */
async function verifiedNhlIds(db: DbClient, ids: string[]) {
  const { data: mappings, error } = await db.from("fhfh_player_external_identities")
    .select("external_player_id,fhfh_player_id,verification_status")
    .eq("provider", FANTRAX_PROVIDER).eq("context_key", "nhl").in("external_player_id", ids);
  if (error) throw new FantraxIntegrationError("Player identities could not be read.", 503, "FANTRAX_IDENTITY_UNAVAILABLE");
  const identityByExternal = new Map<string, number>();
  const conflicting = new Set<string>();
  for (const mapping of mappings ?? []) {
    if (mapping.verification_status !== "verified") continue;
    const previous = identityByExternal.get(mapping.external_player_id);
    if (previous != null && previous !== mapping.fhfh_player_id) conflicting.add(mapping.external_player_id);
    identityByExternal.set(mapping.external_player_id, mapping.fhfh_player_id);
  }
  const identityIds = [...new Set(identityByExternal.values())];
  const identities = identityIds.length
    ? await db.from("fhfh_player_identities").select("id,nhl_player_id,verification_status,merged_into_id").in("id", identityIds)
    : { data: [], error: null };
  if (identities.error) throw new FantraxIntegrationError("Player identities could not be read.", 503, "FANTRAX_IDENTITY_UNAVAILABLE");
  const nhlByIdentity = new Map((identities.data ?? [])
    .filter((identity) => identity.verification_status === "verified" && identity.merged_into_id == null && identity.nhl_player_id != null)
    .map((identity): [number, number] => [identity.id, identity.nhl_player_id as number]));
  const nhlUse = new Map<number, number>();
  for (const id of ids) {
    const nhl = nhlByIdentity.get(identityByExternal.get(id) ?? -1);
    if (nhl != null && !conflicting.has(id)) nhlUse.set(nhl, (nhlUse.get(nhl) ?? 0) + 1);
  }
  return new Map(ids.map((id): [string, number | null | "ambiguous"] => {
    const nhl = nhlByIdentity.get(identityByExternal.get(id) ?? -1);
    if (conflicting.has(id) || (nhl != null && (nhlUse.get(nhl) ?? 0) > 1)) return [id, "ambiguous"];
    return [id, nhl ?? null];
  }));
}

/**
 * A read-only roster snapshot for one owned Fantrax team on one date. Ownership is re-verified against Fantrax with the
 * account's stored Secret ID on every read: stored team metadata can come from a user's own CSV/JSON import.
 */
export async function loadFantraxTeamRoster(args: {
  db: DbClient; userId: string; teamId: string; date: string; now?: Date; fetchOptions?: FetchOptions;
}): Promise<FantraxRosterRead> {
  // Upstream failures (429 with Retry-After, timeouts, schema changes) keep their curated code for the route.
  try { return await readTeamRoster(args); } catch (error) { throw mappedError(error); }
}

async function readTeamRoster(args: Parameters<typeof loadFantraxTeamRoster>[0]): Promise<FantraxRosterRead> {
  const { db, userId } = args;
  if (!fantraxApiKey() && args.fetchOptions?.apiKey == null) {
    throw new FantraxIntegrationError("Fantrax roster reads need a Fantrax-issued API key, which is not configured.", 409, "FANTRAX_API_KEY_MISSING");
  }
  const fetchOptions: FetchOptions = { timeoutMs: 10_000, maxAttempts: 2, ...args.fetchOptions };
  const { data: team, error: teamError } = await db.from("external_teams").select("*")
    .eq("id", args.teamId).eq("user_id", userId).eq("provider", FANTRAX_PROVIDER).maybeSingle();
  if (teamError || !team) throw new FantraxIntegrationError("Choose one of your Fantrax teams.", 404, "FANTRAX_TEAM_UNAVAILABLE");
  const { data: league, error: leagueError } = await db.from("external_leagues").select("*")
    .eq("id", team.external_league_id).eq("user_id", userId).eq("provider", FANTRAX_PROVIDER).maybeSingle();
  if (leagueError || !league || league.connected_account_id !== team.connected_account_id) {
    throw new FantraxIntegrationError("That Fantrax league is not linked to this account.", 404, "FANTRAX_LEAGUE_UNAVAILABLE");
  }
  // A manual-import-only account has no stored Secret ID, so this refuses it (FANTRAX_RECONNECT_REQUIRED).
  const secretId = await loadFantraxSecret(db, userId, team.connected_account_id);
  const owned = normalizeFantraxDiscovery(await getFantraxLeagues(secretId, fetchOptions))
    .find((row) => row.externalLeagueKey === league.external_league_key)
    ?.ownedTeams.find((row) => row.externalTeamKey === team.external_team_key && row.isOwned);
  if (!owned) throw new FantraxIntegrationError("Fantrax does not list this team as yours; its roster was not loaded.", 403, "FANTRAX_TEAM_NOT_OWNED");
  const period = selectFantraxRosterPeriod(
    await getFantraxLeagueInfo(league.external_league_key, fetchOptions, { excludePlayerInfo: true }), args.date);
  const rows = normalizeFantraxTeamRoster(
    await getFantraxTeamRosters(league.external_league_key, period.number, fetchOptions), team.external_team_key, period.number);
  const nhl = await verifiedNhlIds(db, rows.map((row) => row.fantraxPlayerId));
  const players: FantraxRosterPlayer[] = rows.map((row) => {
    const mapped = nhl.get(row.fantraxPlayerId);
    return { ...row, nhlPlayerId: typeof mapped === "number" ? mapped : null,
      identity: mapped === "ambiguous" ? "ambiguous" : typeof mapped === "number" ? "verified" : "missing", eligibilityVerified: false };
  });
  return {
    league: { externalLeagueId: league.id, name: league.league_name ?? league.external_league_key },
    team: { externalTeamId: team.id, name: team.team_name ?? owned.name },
    period: { ...period, selectedForDate: args.date },
    players,
    gaps: {
      missingIds: players.filter((player) => player.identity === "missing").map((player) => player.fantraxPlayerId),
      ambiguousIds: players.filter((player) => player.identity === "ambiguous").map((player) => player.fantraxPlayerId),
    },
    provenance: { source: "fantrax_getTeamRosters", apiVersion: "v1.8 (Beta)", fetchedAt: (args.now ?? new Date()).toISOString(),
      shape: FANTRAX_ROSTER_SHAPE_QUALIFICATION, fantraxRequests: 3 },
    capabilities: { roster: true, availability: false, rules: false, matchup: false, acquisitions: false, limitations: [
      "Read-only roster snapshot for one roster period; enter lineup slots, locks, adds left and scoring as reviewed manual rules.",
      "Fantrax's API has no free-agent, waiver, transaction or lineup-lock feed, so add, drop and waiver recommendations are withheld.",
      "Player eligibility is unverified until a real Fantrax response confirms the roster fields.",
    ] },
  };
}
