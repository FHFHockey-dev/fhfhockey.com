import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "lib/supabase/database-generated.types";

import { fantraxApiKey, getFantraxLeagueInfo, getFantraxLeagues, getFantraxPlayerIds, getFantraxTeamRosters } from "./client";
import { FANTRAX_PROVIDER } from "./config";
import { normalizeFantraxDiscovery } from "./normalize";
import { findFantraxIdentityMatches } from "./playerIdentity";
import { FantraxIntegrationError, loadFantraxSecret, mappedError } from "./server";

type DbClient = SupabaseClient<Database>;
type UnknownRecord = Record<string, unknown>;
type FetchOptions = Parameters<typeof getFantraxLeagues>[1];

/**
 * Field names and values seen in one keyless probe of a real draft-only NHL league (2026-12-15, redacted receipt):
 *   getTeamRosters → { period, rosters: { <teamId>: { teamName, rosterItems: [{ id, position, status }] } } }
 *     position = the lineup slot (C, D, G, LW, RW, Skt — the keys of rosterInfo.positionConstraints);
 *     status = ACTIVE | RESERVE (no IR or minors seen yet, so those fail visibly until seen).
 *   getLeagueInfo → rosterPeriods [{ number, startDate, endDate }] as "2026-09-29T17:00:00.0-0400";
 *     playerInfo { <id>: { eligiblePos: "LW,RW,Skt", status: FA | T | WW } } — eligibility lists include flex slots.
 * Anything else fails closed. Whether an explicit `period` is honoured is still unproven (both periods were identical).
 */
const STATUS: Record<string, FantraxRosterStatus> = { ACTIVE: "active", RESERVE: "bench" };
const ELIGIBLE_POSITIONS = new Set(["C", "LW", "RW", "D", "G"]);
const PERIOD_TIME = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2})(?:\.\d+)?([+-]\d{2}):?(\d{2}))?$/;
export const FANTRAX_ROSTER_SHAPE_QUALIFICATION = "probe-seen-one-league" as const;

export type FantraxRosterStatus = "active" | "bench";
export type FantraxRosterPlayer = {
  fantraxPlayerId: string;
  nhlPlayerId: number | null;
  /** verified: FHFH's recorded mapping; matched: Fantrax's player list against verified FHFH identities (not recorded). */
  identity: "verified" | "matched" | "missing" | "ambiguous";
  status: FantraxRosterStatus;
  /** The lineup slot the player fills this period (e.g. a flexible Skt slot). Never a position he is eligible for. */
  slot: string;
  /** League eligibility from playerInfo.eligiblePos with flex slots (e.g. Skt) removed; null when Fantrax gave none. */
  eligiblePositions: string[] | null;
  eligibilityVerified: false;
};
export type FantraxRosterPeriod = { number: number; startDate: string; endDate: string };
export type FantraxRosterRead = {
  league: { externalLeagueId: string; name: string };
  team: { externalTeamId: string; name: string };
  period: FantraxRosterPeriod & { selectedForDate: string };
  players: FantraxRosterPlayer[];
  gaps: { missingIds: string[]; ambiguousIds: string[]; noEligibilityIds: string[] };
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

function periodTime(value: unknown) {
  const parts = typeof value === "string" ? PERIOD_TIME.exec(value) : null;
  if (!parts) return null;
  const instant = parts[2] ? Date.parse(`${parts[1]}T${parts[2]}${parts[3]}:${parts[4]}`) : Date.parse(`${parts[1]}T00:00:00Z`);
  return Number.isFinite(instant) ? { localDate: parts[1], instant } : null;
}

/**
 * The roster period for a league-local date, from getLeagueInfo's rosterPeriods. Dates are read as written (in the
 * league's own offset). Daily periods overlap a calendar day (one runs from a game day's first puck drop to the
 * next game day's), so a period that starts on the date wins; a weekly period is the one containing the date.
 * An explicit `period` must contain the date. Anything else is an error, never Fantrax's default period.
 */
export function selectFantraxRosterPeriod(leagueInfo: unknown, date: string, explicitPeriod?: number): FantraxRosterPeriod {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new FantraxIntegrationError("Choose a planning date.", 400, "FANTRAX_DATE_INVALID");
  const periods = record(leagueInfo)?.rosterPeriods;
  if (!Array.isArray(periods) || !periods.length) mismatch("no roster periods");
  const parsed = periods.map((raw) => {
    const row = record(raw);
    const start = periodTime(row?.startDate), end = periodTime(row?.endDate);
    const number = typeof row?.number === "number" ? row.number : typeof row?.number === "string" && /^\d+$/.test(row.number) ? Number(row.number) : NaN;
    if (!start || !end || !Number.isInteger(number) || number < 1 || start.instant > end.instant) mismatch("roster period calendar");
    return { number, startDate: String(row!.startDate), endDate: String(row!.endDate), startDay: start.localDate, endDay: end.localDate };
  });
  const containing = parsed.filter((period) => period.startDay <= date && date <= period.endDay);
  const chosen = explicitPeriod != null ? containing.filter((period) => period.number === explicitPeriod)
    : containing.length > 1 ? containing.filter((period) => period.startDay === date) : containing;
  if (chosen.length !== 1) {
    throw new FantraxIntegrationError(explicitPeriod != null ? "That Fantrax roster period does not cover this date; the roster was not loaded."
      : containing.length ? "Fantrax lists more than one roster period for this date; choose a period. The roster was not loaded."
        : "This date is outside the league's Fantrax roster periods; the roster was not loaded.", 422, "FANTRAX_PERIOD_UNRESOLVED");
  }
  const { number, startDate, endDate } = chosen[0];
  return { number, startDate, endDate };
}

/** The league's lineup slots (rosterInfo.positionConstraints keys, e.g. C, LW, Skt) and each player's eligibility. */
export function fantraxLeagueSlotsAndEligibility(leagueInfo: unknown) {
  const constraints = record(record(record(leagueInfo)?.rosterInfo)?.positionConstraints);
  if (!constraints || !Object.keys(constraints).length) mismatch("lineup slots");
  const slots = new Set(Object.keys(constraints));
  const playerInfo = record(record(leagueInfo)?.playerInfo);
  if (!playerInfo) mismatch("player info");
  const eligibility = (id: string): string[] | null => {
    const value = record(playerInfo[id])?.eligiblePos;
    if (value == null) return null;
    if (typeof value !== "string") mismatch("eligibility");
    // Flex slots such as Skt appear in eligiblePos; they are slots, not positions.
    const tokens = [...new Set(value.split(",").map((token) => token.trim()).filter((token) => token && !(slots.has(token) && !ELIGIBLE_POSITIONS.has(token))))];
    if (!tokens.length || tokens.some((token) => !ELIGIBLE_POSITIONS.has(token))) mismatch("eligibility");
    return tokens;
  };
  return { slots, eligibility };
}

/** Only the owned team's roster for the requested period; every other team in the response is dropped unread. */
export function normalizeFantraxTeamRoster(payload: unknown, teamKey: string, period: number, slots: ReadonlySet<string>) {
  const root = record(payload);
  if (Number(root?.period) !== period) {
    throw new FantraxIntegrationError("Fantrax answered for a different roster period; the roster was not loaded.", 502, "FANTRAX_PERIOD_MISMATCH");
  }
  const rosters = record(root?.rosters);
  if (!rosters) mismatch("no rosters");
  const team = record(rosters[teamKey]);
  if (!team) throw new FantraxIntegrationError("Fantrax returned no roster for your team; nothing was loaded.", 502, "FANTRAX_TEAM_ROSTER_MISSING");
  const items = team.rosterItems;
  if (!Array.isArray(items)) mismatch("roster items");
  if (!items.length) throw new FantraxIntegrationError("Fantrax returned an empty roster; nothing was loaded.", 502, "FANTRAX_ROSTER_EMPTY");
  const seen = new Set<string>();
  return items.map((raw) => {
    const item = record(raw);
    if (!item) mismatch("roster item");
    const { id, position, status: statusValue } = item;
    const status = typeof statusValue === "string" ? STATUS[statusValue] : undefined;
    if (typeof id !== "string" || !id.trim() || seen.has(id)) mismatch("player id");
    if (!status) mismatch(`player status ${typeof statusValue === "string" && /^[A-Z_]{1,24}$/.test(statusValue) ? statusValue : "unknown"}`);
    if (typeof position !== "string" || !slots.has(position)) mismatch("lineup slot");
    seen.add(id);
    return { fantraxPlayerId: id, status, slot: position };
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
  db: DbClient; userId: string; teamId: string; date: string; period?: number; now?: Date; fetchOptions?: FetchOptions;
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
  // playerInfo is needed: it carries each player's league eligibility.
  const leagueInfo = await getFantraxLeagueInfo(league.external_league_key, fetchOptions);
  const period = selectFantraxRosterPeriod(leagueInfo, args.date, args.period);
  const { slots, eligibility } = fantraxLeagueSlotsAndEligibility(leagueInfo);
  const rows = normalizeFantraxTeamRoster(
    await getFantraxTeamRosters(league.external_league_key, period.number, fetchOptions), team.external_team_key, period.number, slots);
  let fantraxRequests = 3;
  const limitations: string[] = [];
  const nhl = await verifiedNhlIds(db, rows.map((row) => row.fantraxPlayerId));
  // Ids FHFH has not mapped yet: match Fantrax's player list against verified FHFH identities, recording nothing.
  const unmapped = rows.map((row) => row.fantraxPlayerId).filter((id) => nhl.get(id) === null);
  const matched = new Map<string, number>();
  if (unmapped.length) {
    try {
      fantraxRequests += 1;
      const candidates = await findFantraxIdentityMatches(db, unmapped, await getFantraxPlayerIds(fetchOptions));
      for (const [id, identity] of candidates) if (identity.nhl_player_id != null) matched.set(id, identity.nhl_player_id);
    } catch {
      limitations.push("Fantrax's player list could not be matched just now, so some players are listed as missing.");
    }
  }
  const nhlUse = new Map<number, number>();
  for (const id of rows.map((row) => row.fantraxPlayerId)) {
    const value = nhl.get(id) ?? matched.get(id);
    if (typeof value === "number") nhlUse.set(value, (nhlUse.get(value) ?? 0) + 1);
  }
  const players: FantraxRosterPlayer[] = rows.map((row) => {
    const verified = nhl.get(row.fantraxPlayerId);
    const nhlId = typeof verified === "number" ? verified : matched.get(row.fantraxPlayerId) ?? null;
    const identity = verified === "ambiguous" || (nhlId != null && (nhlUse.get(nhlId) ?? 0) > 1) ? "ambiguous"
      : typeof verified === "number" ? "verified" : nhlId != null ? "matched" : "missing";
    return { ...row, nhlPlayerId: identity === "ambiguous" ? null : nhlId, identity, eligiblePositions: eligibility(row.fantraxPlayerId), eligibilityVerified: false };
  });
  return {
    league: { externalLeagueId: league.id, name: league.league_name ?? league.external_league_key },
    team: { externalTeamId: team.id, name: team.team_name ?? owned.name },
    period: { ...period, selectedForDate: args.date },
    players,
    gaps: {
      missingIds: players.filter((player) => player.identity === "missing").map((player) => player.fantraxPlayerId),
      ambiguousIds: players.filter((player) => player.identity === "ambiguous").map((player) => player.fantraxPlayerId),
      noEligibilityIds: players.filter((player) => !player.eligiblePositions).map((player) => player.fantraxPlayerId),
    },
    provenance: { source: "fantrax_getTeamRosters", apiVersion: "v1.8 (Beta)", fetchedAt: (args.now ?? new Date()).toISOString(),
      shape: FANTRAX_ROSTER_SHAPE_QUALIFICATION, fantraxRequests },
    capabilities: { roster: true, availability: false, rules: false, matchup: false, acquisitions: false, limitations: [
      "Read-only roster snapshot for one roster period; enter lineup slots, locks, adds left and scoring as reviewed manual rules.",
      "Fantrax lists players as FA, WW or T, but FHFH has not qualified those codes, and there is no transaction or lineup-lock feed, so add, drop and waiver recommendations are withheld.",
      "Eligibility comes from Fantrax's league player info; confirm it against your league before relying on it.",
      ...limitations,
    ] },
  };
}
