import type { RosterNameEntry } from "lib/sources/lineupSourceIngestion";
import { isGroupedAliasSource, positionGroupSlotRole, positionSlotRole, PROSPECTIVE_PLAYER_ALIAS_SOURCE, type PlayerSlotRole } from "lib/sources/playerIdentity";

export type PlayerNameAliasRow = {
  alias: string;
  player_id: number;
  team_id: number | null;
  /** F, D or G: the alias applies only in that kind of slot. Null applies everywhere. */
  position_group?: string | null;
  source?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export function normalizePlayerNameAlias(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[^a-zA-Z0-9#@.' -]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function buildUnresolvedPlayerNameDedupeKey(args: {
  source: string;
  tweetId: string | null;
  teamId: number | null;
  normalizedName: string;
}): string {
  return [
    args.source,
    args.tweetId ?? "no-tweet",
    args.teamId ?? "no-team",
    args.normalizedName
  ].join(":");
}

/** The caller has proved the report's publication and its subject team. Only the named slot parser gets these names. */
export function prospectiveSlotRoster(
  roster: RosterNameEntry[], aliases: PlayerNameAliasRow[], teamId: number, role: PlayerSlotRole,
): RosterNameEntry[] {
  return roster.map((entry) => {
    if (entry.teamId !== teamId || positionSlotRole(entry.position) !== role) return entry;
    const scoped = aliases.filter((alias) => alias.team_id === teamId && alias.player_id === entry.playerId
      && positionGroupSlotRole(alias.position_group) === role);
    return scoped.length ? { ...entry, roleAliases: [...(entry.roleAliases ?? []), ...scoped.map(({ alias }) => ({ alias, role }))] } : entry;
  });
}

/** Exact aliases admitted for this original belong only to the printed slot parser. */
export function groupedSlotRoster(roster: RosterNameEntry[], aliases: PlayerNameAliasRow[], teamId: number): RosterNameEntry[] {
  return roster.map((entry) => {
    const role = positionSlotRole(entry.position);
    if (entry.teamId !== teamId || !role) return entry;
    const scoped = aliases.filter((alias) => alias.team_id === teamId && alias.player_id === entry.playerId
      && positionGroupSlotRole(alias.position_group) === role);
    return scoped.length ? { ...entry, roleAliases: [...(entry.roleAliases ?? []),
      ...scoped.map(({ alias }) => ({ alias, role, exact: true }))] } : entry;
  });
}

export function mergePlayerNameAliasesIntoRoster(args: {
  rosterEntries: RosterNameEntry[];
  aliases: PlayerNameAliasRow[];
  teamId: number;
}): RosterNameEntry[] {
  const aliasesByPlayerId = new Map<number, string[]>();
  const roleAliasesByPlayerId = new Map<number, NonNullable<RosterNameEntry["roleAliases"]>>();

  for (const alias of args.aliases) {
    if (alias.source === PROSPECTIVE_PLAYER_ALIAS_SOURCE || isGroupedAliasSource(alias.source)) continue;
    if (alias.team_id != null && alias.team_id !== args.teamId) continue;
    if (alias.position_group) {
      const role = positionGroupSlotRole(alias.position_group);
      if (!role) continue;
      roleAliasesByPlayerId.set(alias.player_id, [
        ...(roleAliasesByPlayerId.get(alias.player_id) ?? []),
        { alias: alias.alias, role }
      ]);
      continue;
    }
    aliasesByPlayerId.set(alias.player_id, [
      ...(aliasesByPlayerId.get(alias.player_id) ?? []),
      alias.alias
    ]);
  }

  return args.rosterEntries.map((entry) => {
    const roleAliases = roleAliasesByPlayerId.get(entry.playerId);
    return {
      ...entry,
      aliases: [...(entry.aliases ?? []), ...(aliasesByPlayerId.get(entry.playerId) ?? [])],
      ...(roleAliases ? { roleAliases: [...(entry.roleAliases ?? []), ...roleAliases] } : {})
    };
  });
}
