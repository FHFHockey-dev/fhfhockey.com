import { z } from "zod";

import type { FantraxRosterRead } from "lib/integrations/fantrax/rosterRead";

import type { PlanningContext, PlanningPlayer, PlanningWorkspace } from "./planningTypes";

/**
 * "Load from Fantrax" for a Manual roster: the roster read (verified or chosen) becomes this Manual roster's players, and
 * a small sync record beside the workspace keeps where it came from. The workspace roster itself is the last good
 * snapshot: a failed or stale sync never touches it. The record is kept outside the (strict, account-saved) workspace.
 */
export type FantraxLoadAccess = FantraxRosterRead["access"];
export type FantraxLoadSource = { access: FantraxLoadAccess; leagueKey: string; teamKey: string; teamId: string | null };
/** What the manager asked for: a linked team by its FHFH id (verified on the server), or a pasted league's team. */
export type FantraxLoadRequest = { access: "verified_owner"; teamId: string } | { access: "chosen_by_user"; leagueKey: string; teamKey: string };
export type FantraxLoadGap = { fantraxPlayerId: string; label: string; reason: "needs_match" | "not_in_player_list" | "no_eligibility" };

const source = z.object({
  access: z.enum(["verified_owner", "chosen_by_user"]), leagueKey: z.string().min(1).max(64), teamKey: z.string().min(1).max(64),
  teamId: z.string().min(1).max(64).nullable(),
}).strict();
const record = z.object({
  version: z.literal(1), source, leagueName: z.string().max(200), teamName: z.string().max(200),
  period: z.object({ number: z.number().int(), startDate: z.string().max(40), endDate: z.string().max(40) }).strict(),
  syncedAt: z.string().max(40), sample: z.boolean(), playerIds: z.array(z.string().max(64)).max(80),
  /** Names this sync put on the "match below" list, so the next sync of the same team can take them off again. */
  unresolvedAdded: z.array(z.string().max(120)).max(80),
  gaps: z.array(z.object({ fantraxPlayerId: z.string().max(64), label: z.string().max(120), reason: z.enum(["needs_match", "not_in_player_list", "no_eligibility"]) }).strict()).max(80),
}).strict();
export type FantraxSyncRecord = z.infer<typeof record>;

/** One record per Manual roster (its league name), across planning weeks; never shared between signed-in accounts. */
export function fantraxSyncStorageKey(principalId: string | null, context: PlanningContext) {
  return `fhfh:rso:fantrax-sync:v1:${encodeURIComponent(JSON.stringify([principalId ?? "anonymous", context.provider, context.seasonId, context.leagueId]))}`;
}

export function readFantraxSync(storage: Pick<Storage, "getItem">, key: string): FantraxSyncRecord | null {
  try {
    const raw = storage.getItem(key);
    const parsed = raw ? record.safeParse(JSON.parse(raw)) : null;
    return parsed?.success ? parsed.data : null;
  } catch { return null; }
}

export function writeFantraxSync(storage: Pick<Storage, "setItem">, key: string, value: FantraxSyncRecord) {
  try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

/** Whether a stored source is the team this request names (the verified and chosen routes never stand in for each other). */
export function fantraxSourceMatches(source: FantraxLoadSource, request: FantraxLoadRequest) {
  return request.access === "verified_owner"
    ? source.access === "verified_owner" && source.teamId === request.teamId
    : source.access === "chosen_by_user" && source.leagueKey === request.leagueKey && source.teamKey === request.teamKey;
}

export function fantraxSourceOf(read: FantraxRosterRead): FantraxLoadSource {
  return { access: read.access, leagueKey: read.league.externalLeagueKey, teamKey: read.team.externalTeamKey, teamId: read.team.externalTeamId };
}

/**
 * The record only speaks for the roster it filled: once every loaded player is gone and others stand in their place (a
 * pasted or hand-built roster, or a league renamed back to an old name), the record no longer describes this roster.
 */
export function fantraxRecordFor(workspace: PlanningWorkspace, synced: FantraxSyncRecord | null): FantraxSyncRecord | null {
  if (!synced) return null;
  return !workspace.roster.length || workspace.roster.some((entry) => synced.playerIds.includes(entry.playerId)) ? synced : null;
}

/**
 * Fix A's destination rule, extended to syncing: a Fantrax roster goes only into a named Manual roster that is empty, or
 * that this same Fantrax team (same league, team and access) filled before. Any other roster stays as it is.
 */
export function fantraxLoadBlock(workspace: PlanningWorkspace, synced: FantraxSyncRecord | null, requested: FantraxLoadRequest): string | null {
  if (workspace.context.provider !== "manual") return "Switch Source to Manual first.";
  if (!workspace.context.leagueId.trim() || workspace.context.leagueId === "manual") return "Name this roster's league in setup first, so each league keeps its own roster.";
  if (!workspace.roster.length) return null;
  const current = fantraxRecordFor(workspace, synced);
  if (current && fantraxSourceMatches(current.source, requested)) return null;
  return current
    ? `This roster was loaded from ${current.teamName} in ${current.leagueName}. Load another team into a new Manual roster: rename the league in setup to start one.`
    : `This roster already holds ${workspace.roster.length} ${workspace.roster.length === 1 ? "player" : "players"}. Remove them from My roster before loading from Fantrax, or rename the league in setup to start a new roster.`;
}

/** A reply is applied only if it answers the current request: same access, league and team. */
export function fantraxReadAnswers(read: FantraxRosterRead, requested: FantraxLoadRequest) {
  return fantraxSourceMatches(fantraxSourceOf(read), requested);
}

/** A snapshot whose roster period ended before `today` (YYYY-MM-DD) is stale: Fantrax may have moved on since. */
export function fantraxSyncStale(synced: FantraxSyncRecord, today: string) {
  return synced.period.endDate.slice(0, 10) < today;
}

function gapLabel(player: FantraxRosterRead["players"][number]) {
  return player.fantraxName ? `${player.fantraxName}${player.fantraxTeam ? ` · ${player.fantraxTeam}` : ""}` : `Fantrax player ${player.fantraxPlayerId}`;
}

/**
 * The roster read as this Manual roster: each player tied to one NHL id and found in the planner's player list joins
 * with his Fantrax status (active/bench) and league eligibility. The lineup slot never becomes eligibility. Players
 * with no NHL match, no planner entry or no listed eligibility are left out and listed, never guessed. A sync of the
 * same team replaces the roster it loaded before.
 */
export function applyFantraxRosterRead(workspace: PlanningWorkspace, read: FantraxRosterRead, catalog: readonly PlanningPlayer[], options: {
  requested: FantraxLoadRequest; synced: FantraxSyncRecord | null; syncedAt: string;
}): { workspace: PlanningWorkspace; record: FantraxSyncRecord } {
  const block = fantraxLoadBlock(workspace, options.synced, options.requested);
  if (block) throw new Error(block);
  if (!fantraxReadAnswers(read, options.requested)) throw new Error("Fantrax answered for a different team; nothing was loaded.");
  const byNhlId = new Map(catalog.filter((player) => player.nhlId != null).map((player) => [player.nhlId as number, player]));
  const gaps: FantraxLoadGap[] = [];
  const added: Array<{ player: PlanningPlayer; status: "active" | "bench" }> = [];
  for (const row of read.players) {
    const found = row.nhlPlayerId != null && (row.identity === "verified" || row.identity === "matched") ? byNhlId.get(row.nhlPlayerId) : undefined;
    if (row.nhlPlayerId == null || row.identity === "missing" || row.identity === "ambiguous") gaps.push({ fantraxPlayerId: row.fantraxPlayerId, label: gapLabel(row), reason: "needs_match" });
    else if (!found) gaps.push({ fantraxPlayerId: row.fantraxPlayerId, label: gapLabel(row), reason: "not_in_player_list" });
    else if (!row.eligiblePositions?.length) gaps.push({ fantraxPlayerId: row.fantraxPlayerId, label: found.name, reason: "no_eligibility" });
    else if (!added.some((entry) => entry.player.id === found.id)) {
      added.push({ player: { ...found, eligiblePositions: row.eligiblePositions, eligibilityVerified: false }, status: row.status });
    }
  }
  const previous = new Set(options.synced && fantraxSourceMatches(options.synced.source, options.requested) ? options.synced.unresolvedAdded : []);
  const named = [...new Set(read.players.filter((row) => row.fantraxName && gaps.some((gap) => gap.fantraxPlayerId === row.fantraxPlayerId && gap.reason === "needs_match"))
    .map((row) => row.fantraxName as string))];
  const next: PlanningWorkspace = {
    ...workspace,
    roster: added.map(({ player, status }) => ({ playerId: player.id, position: status })),
    manualPlayers: [...workspace.manualPlayers.filter((player) => !added.some((entry) => entry.player.id === player.id)), ...added.map((entry) => entry.player)],
    unresolvedNames: [...new Set([...workspace.unresolvedNames.filter((name) => !previous.has(name)), ...named])],
  };
  return { workspace: next, record: {
    version: 1, source: fantraxSourceOf(read), leagueName: read.league.name, teamName: read.team.name,
    period: { number: read.period.number, startDate: read.period.startDate, endDate: read.period.endDate },
    syncedAt: options.syncedAt, sample: read.provenance.sample === true, playerIds: added.map((entry) => entry.player.id), gaps,
    unresolvedAdded: named.filter((name) => !workspace.unresolvedNames.includes(name) || previous.has(name)),
  } };
}
