import { timestampMicros } from "lib/projections/evidenceTime";
import { easternReportDate } from "../projectedLineups";
import { normalizeIdentityName, positionGroupSlotRole, positionSlotRole, rosterSeasonForDate, type PlayerIdentity } from "../playerIdentity";
import { normalizePlayerNameAlias } from "../playerNameAliases";
import { aliasCanonicalBasis, aliasCompactInitial, definedAlias, qualifyAliasClaim } from "./claim";
import type { IdentityProof, ReusableRule, ReviewDependency, ReviewGuard, ReviewQueueRow } from "./contracts";
import { readReviewRows } from "./dependencies";
import { bindAliasOriginal } from "./original";

const playerColumns = ["id", "fullName", "lastName", "position"];
const aliasColumns = ["id", "alias", "normalized_alias", "player_id", "team_id", "position_group", "source", "created_at", "updated_at"];
const versionColumns = ["id", "alias_id", "normalized_alias", "player_id", "rule", "effective_at", "ended_at"];
const registryAliasColumns = ["id", "fhfh_player_id", "alias", "normalized_alias", "verification_status", "updated_at"];
const registryColumns = ["id", "nhl_player_id", "verification_status", "verified_at", "updated_at"];
const playerPageSize = 200;

type Membership = { playerId: number; teamId: number; start: string; end: string | null };
const isDefinedId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const atOrBefore = (value: string | null, instant: bigint) => {
  const t = timestampMicros(value ?? "");
  return t !== null && t <= instant;
};
const activeAt = (membership: Membership, at: bigint) => {
  const end = timestampMicros(membership.end ?? "");
  return atOrBefore(membership.start, at) && (membership.end == null || (end !== null && at < end));
};
const playerIds = (ids: number[]) => [...new Set(ids.filter(isDefinedId))].sort((a, b) => a - b);
type ClubCandidates = { teamId: number; ids: number[] };

/** Share bounded seasonal lookups within one preview only. A later preview reacquires all dependencies. */
export function createAliasIdentityQualifier(db: any) {
  const guardReads = new Map<string, ReturnType<typeof readReviewRows>>();
  function read(dependency: ReviewDependency) {
    const hash = JSON.stringify(dependency);
    const current = guardReads.get(hash) ?? readReviewRows(db, dependency);
    guardReads.set(hash, current);
    return current;
  }
  const seasons = new Map<number, ReturnType<typeof seasonEvidence>>();
  async function seasonEvidence(season: number, scope?: ClubCandidates) {
    // Check the full labelled club for spelling-normalization and alias collisions, and the
    // exact surname cohort across clubs for conflicting dated memberships.
    const rosterKeys: ReviewDependency["where"][] = scope ? [{ teamId: scope.teamId }, { playerId: scope.ids }] : [{}];
    const verifiedKeys: ReviewDependency["where"][] = scope ? [{ team_id: scope.teamId }, { player_id: scope.ids }] : [{}];
    const [rosters, verified] = await Promise.all([
      Promise.all(rosterKeys.map(where => read({ table: "rosters", where: { seasonId: season, ...where },
        columns: ["playerId", "teamId", "seasonId", "created_at", "ended_at", "is_current"] }))),
      Promise.all(verifiedKeys.map(where => read({ table: "tweet_player_memberships", where: { season_id: season, ...where },
        columns: ["player_id", "team_id", "season_id", "verified_at", "expires_at", "membership_kind", "source_url"] }))),
    ]);
    const memberships: Membership[] = [
      ...rosters.flatMap(page => page.rows).filter(row => row.ended_at != null || row.is_current === true).map(row => ({
        playerId: Number(row.playerId), teamId: Number(row.teamId), start: row.created_at, end: row.ended_at,
      })),
      ...verified.flatMap(page => page.rows).filter(row => ["roster", "organization", "camp"].includes(row.membership_kind) && /^https:\/\//u.test(row.source_url ?? "")).map(row => ({
        playerId: Number(row.player_id), teamId: Number(row.team_id), start: row.verified_at, end: row.expires_at,
      })),
    ];
    const ids = playerIds(memberships.map(member => member.playerId));
    const pages = [];
    for (let index = 0; index < ids.length; index += playerPageSize) {
      pages.push(read({ table: "players", where: { id: ids.slice(index, index + playerPageSize) }, columns: playerColumns }));
    }
    const players = await Promise.all(pages);
    const directory = new Map<number, PlayerIdentity>(players.flatMap(page => page.rows).map(row => [Number(row.id), {
      playerId: Number(row.id), fullName: row.fullName, lastName: row.lastName, position: row.position,
    }]));
    if (ids.some(id => !directory.get(id)?.fullName || !directory.get(id)?.lastName)) throw new Error("A roster player record is missing.");
    return { memberships, directory, guards: [...rosters, ...verified, ...players].map(page => page.guard) };
  }

  async function qualify(row: ReviewQueueRow, selectedPlayerId: number): Promise<IdentityProof> {
    const source = await bindAliasOriginal(db, row, read);
    const guards = [...source.guards];
    const result: IdentityProof = {
      classification: "held", reason: source.reason, original: source.original, guards, role: null, teamId: null, reusable: null,
    };
    if (source.held) return result;
    const original = source.original;
    if (!original) return { ...result, classification: "unavailable" };
    if (row.metadata?.reviewKind === "invalid_extraction" || row.metadata?.reason === "invalid_extraction") {
      return { ...result, reason: "The queue entry does not identify a single extracted player name. Select an exact name span." };
    }
    const at = timestampMicros(original.publishedAt)!;
    const season = rosterSeasonForDate(easternReportDate(original.publishedAt));
    const storedKey = normalizePlayerNameAlias(original.literal);
    const keys = [...new Set([storedKey, normalizeIdentityName(original.literal)].filter(Boolean))];
    let evidence: Awaited<ReturnType<typeof seasonEvidence>>;
    try {
      const labelled = qualifyAliasClaim({ body: original.body, start: original.start, end: original.end, activePlayers: [] });
      let scope: ClubCandidates | undefined;
      if (labelled.teamId !== null && !labelled.needsPeerEvidence) {
        const player = await read({ table: "players", where: { id: selectedPlayerId }, columns: playerColumns });
        const profile = player.rows[0];
        guards.push(player.guard);
        if (profile && aliasCanonicalBasis(original.literal, { ...profile, playerId: selectedPlayerId }) === "surname") {
          const candidates = await read({ table: "players", where: { lastName: profile.lastName }, columns: playerColumns });
          guards.push(candidates.guard);
          scope = { teamId: labelled.teamId, ids: playerIds([selectedPlayerId, ...candidates.rows.map(row => Number(row.id))]) };
        }
      }
      if (scope) evidence = await seasonEvidence(season, scope);
      else {
        if (!seasons.has(season)) seasons.set(season, seasonEvidence(season));
        evidence = await seasons.get(season)!;
      }
      guards.push(...evidence.guards);
    } catch {
      return { ...result, classification: "unavailable", reason: "The candidate directory or one dated membership result is incomplete. Retry the full evidence read." };
    }
    const selected = evidence.directory.get(selectedPlayerId);
    const active = [...new Map(evidence.memberships.filter(member => activeAt(member, at)).map(member =>
      [`${member.playerId}:${member.teamId}`, { ...evidence.directory.get(member.playerId)!, teamId: member.teamId }])).values()];
    const claim = qualifyAliasClaim({ body: original.body, start: original.start, end: original.end, activePlayers: active });
    result.role = claim.role;
    result.teamId = claim.teamId;
    if (claim.teamId == null) return { ...result, reason: claim.reason };
    if (!selected || !active.some(member => member.playerId === selectedPlayerId)) {
      return { ...result, reason: "The selected player has no verified membership at original publication. Add a dated membership or leave the mention open." };
    }
    const memberships = active.filter(member => member.playerId === selectedPlayerId);
    if (memberships.length !== 1 || memberships[0]?.teamId !== claim.teamId) {
      return { ...result, reason: "The selected player’s dated membership conflicts with the club established by this claim." };
    }
    if (claim.role && positionSlotRole(selected.position) !== claim.role) {
      return { ...result, reason: "The selected player’s position conflicts with the printed role for this occurrence." };
    }
    const scoped = active.filter(player => player.teamId === claim.teamId);
    const scopeIds = playerIds(scoped.map(player => player.playerId));
    let aliases: any[];
    let verifiedAliases: Set<number>;
    let verifiedExact: Set<number>;
    try {
      const [known, teamAliases, versions, registryAliases, teamRegistry] = await Promise.all([
        read({ table: "lineup_player_name_aliases", where: { normalized_alias: keys }, columns: aliasColumns }),
        read({ table: "lineup_player_name_aliases", where: { player_id: scopeIds }, columns: aliasColumns }),
        read({ table: "player_alias_rule_versions", where: { player_id: scopeIds }, columns: versionColumns }),
        read({ table: "fhfh_player_identity_aliases", where: { normalized_alias: keys }, columns: registryAliasColumns }),
        read({ table: "fhfh_player_identities", where: { nhl_player_id: scopeIds }, columns: registryColumns }),
      ]);
      const registryIds = playerIds([...registryAliases.rows.map(row => Number(row.fhfh_player_id)), ...teamRegistry.rows.map(row => Number(row.id))]);
      const registry = registryIds.length ? await read({ table: "fhfh_player_identities", where: { id: registryIds }, columns: registryColumns }) : null;
      const alternateRegistry = registryIds.length ? await read({ table: "fhfh_player_identity_aliases", where: { fhfh_player_id: registryIds }, columns: registryAliasColumns }) : null;
      guards.push(known.guard, teamAliases.guard, versions.guard, registryAliases.guard, teamRegistry.guard,
        ...(registry ? [registry.guard] : []), ...(alternateRegistry ? [alternateRegistry.guard] : []));
      const matcherKey = normalizeIdentityName(original.literal);
      aliases = [...new Map([...known.rows, ...teamAliases.rows].filter(row => row.source !== "grouped_review_retired").map(row => [row.id, row])).values()]
        .filter(row => normalizeIdentityName(row.alias) === matcherKey && row.source !== "grouped_review");
      aliases.push(...versions.rows.filter(row => row.rule?.alias && normalizeIdentityName(row.rule.alias) === matcherKey &&
        (row.ended_at == null || (atOrBefore(row.effective_at, at) && !atOrBefore(row.ended_at, at))))
        .map(row => ({ id: row.alias_id, alias: row.rule.alias, normalized_alias: row.normalized_alias, player_id: row.player_id,
          team_id: row.rule.teamId, position_group: row.rule.positionGroup, updated_at: row.effective_at,
          exact: true, ended_at: row.ended_at })));
      const registryAt = new Map((registry?.rows ?? []).filter(row => row.verification_status === "verified"
        && atOrBefore(row.updated_at, at) && (row.verified_at == null || atOrBefore(row.verified_at, at)))
        .map(row => [Number(row.id), Number(row.nhl_player_id)]));
      const datedRegistry = [...registryAliases.rows, ...(alternateRegistry?.rows ?? [])].filter(row => row.verification_status === "verified"
        && normalizeIdentityName(row.alias) === matcherKey && atOrBefore(row.updated_at, at));
      verifiedAliases = new Set(datedRegistry.map(row => registryAt.get(Number(row.fhfh_player_id)) ?? 0).filter(isDefinedId));
      verifiedExact = new Set(datedRegistry.filter(row => normalizePlayerNameAlias(row.alias) === storedKey)
        .map(row => registryAt.get(Number(row.fhfh_player_id)) ?? 0).filter(isDefinedId));
    } catch {
      return { ...result, classification: "unavailable", reason: "The alias or verified identity registry evidence is incomplete. Retry the full spelling lookup." };
    }
    const recognizes = (player: PlayerIdentity) => aliasCanonicalBasis(original.literal, player)
      || verifiedAliases.has(player.playerId)
      || aliases.some(alias => Number(alias.player_id) === player.playerId && (alias.team_id == null || Number(alias.team_id) === claim.teamId)
        && alias.source !== "prospective_review" && (!alias.position_group || positionGroupSlotRole(alias.position_group) === claim.role) && atOrBefore(alias.updated_at, at)
        && (!alias.exact || normalizePlayerNameAlias(alias.alias) === storedKey));
    const canonical = aliasCanonicalBasis(original.literal, selected);
    const described = definedAlias(original.body, original.literal, selected.fullName);
    const supported = Boolean(recognizes(selected) || described || aliasCompactInitial(original.literal, selected));
    if (!supported) {
      return { ...result, reason: "The retained claim does not independently connect this spelling to the selected player. Check the source name or a verified registry spelling." };
    }
    const competitors = scoped.filter(player => player.playerId !== selectedPlayerId && (recognizes(player)
      || definedAlias(original.body, original.literal, player.fullName) || aliasCompactInitial(original.literal, player)));
    if (competitors.some(player => claim.role == null || !positionSlotRole(player.position) || positionSlotRole(player.position) === claim.role)) {
      return { ...result, reason: "Another dated player matches the same spelling and team/role. This occurrence still needs distinguishing evidence." };
    }
    const existing = aliases.find(alias => Number(alias.player_id) === selectedPlayerId && alias.normalized_alias === storedKey);
    const positionGroup: ReusableRule["positionGroup"] = claim.role === "es_forward" ? "F" : claim.role === "es_defense" ? "D" : claim.role === "goalie" ? "G" : null;
    const overlappingAlias = aliases.some(alias => alias.ended_at == null && Number(alias.player_id) !== selectedPlayerId && (alias.team_id == null || Number(alias.team_id) === claim.teamId)
      && (alias.position_group == null || positionGroup == null || alias.position_group === positionGroup));
    const wantsRule = !canonical && (described || verifiedExact.has(selectedPlayerId)) && !overlappingAlias;
    const reusable = wantsRule ? {
      alias: original.literal, normalized: storedKey, playerId: selectedPlayerId, playerName: selected.fullName,
      teamId: claim.teamId, positionGroup, basis: described ? "The original explicitly connects the printed spelling to the player’s full name."
        : "A verified registry spelling and this original independently support the dated player and club.",
      guards: [...guards],
    } : null;
    return {
      ...result, classification: "eligible", reusable,
      reason: existing && !reusable ? "The occurrence is independently supported at publication. An existing alias applies only within its recorded scope."
        : claim.conditional ? "The dated claim identifies this player. Its reported possibility remains conditional."
          : "The original claim, exact spelling and dated club/role identify this player.",
    };
  }

  return qualify;
}

export async function qualifyAliasTarget(db: any, row: ReviewQueueRow, playerId: number): Promise<IdentityProof> {
  return createAliasIdentityQualifier(db)(row, playerId);
}
