import { groupedAliasApi } from "lib/sources/aliasReview/api";
import { groupedAliasWritesReady } from "lib/sources/aliasReview/flags";
import { loadAliasSwitches } from "lib/sources/aliasReview/switches.server";
import { groupedAliasReviewEnabled, queuePage, validReviewId } from "lib/sources/aliasReview/service";
import { ReviewError, readReviewRows, reviewRpc } from "lib/sources/aliasReview/dependencies";
import { bindAliasOriginal } from "lib/sources/aliasReview/original";
import { fetchNhlPlayerIdentity, importNhlIdentity } from "lib/sources/nhlProspectIdentity";
import type { NextApiResponse } from "next";
import { timestampMicros } from "lib/projections/evidenceTime";
import { easternReportDate } from "lib/sources/projectedLineups";

import { fetchPlayerIdentityDirectory, fetchRegisteredPlayerIdentities, normalizeIdentityName, positionGroupSlotRole, positionSlotRole, rosterSeasonForDate, type PlayerPositionGroup } from "lib/sources/playerIdentity";
import { fetchRosterEntriesByTeam } from "lib/sources/lineSourceProcessing";
import { tweetPipelineFlags } from "lib/sources/tweetInterpretation";
import { normalizePlayerNameAlias } from "lib/sources/playerNameAliases";
import { verifyPlayerAliasReviewToken } from "lib/sources/playerAliasReviewToken";
import { aliasReviewNameCandidates, capturedAliasReviewPlayers, findAliasReviewOccurrences, getAliasReviewOccurrence, preferredAliasReviewCandidate } from "lib/sources/playerAliasReview";
import serviceRoleClient from "lib/supabase/server";
import adminOnly from "utils/adminOnlyMiddleware";

type PlayerOption = {
  id: number;
  fullName: string;
  lastName: string;
  position: string | null;
  team_id: number | null;
};

function parseLimit(value: string | string[] | undefined): number {
  const rawValue = Array.isArray(value) ? value[0] : value;
  const parsed = rawValue ? Number.parseInt(rawValue, 10) : 50;
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 200) : 50;
}

type SurnameAliasScope = { alias: string; lastName?: string; teamId: number | null; group: PlayerPositionGroup | null; candidateIds?: number[] };

function parsePositionGroup(value: unknown): PlayerPositionGroup | null | undefined {
  if (value == null || value === "") return null;
  return value === "F" || value === "D" || value === "G" ? value : undefined;
}

function groupContradictsPosition(group: PlayerPositionGroup | null, position: string | null | undefined) {
  const role = positionSlotRole(position);
  return Boolean(group && role && positionGroupSlotRole(group) !== role);
}

/**
 * A surname alias is safe when no other player shares the surname within its
 * scope: its team (league-wide when unscoped) and, when given, its F/D/G group.
 */
async function hasAmbiguousSurnameAlias(supabase: any, aliases: SurnameAliasScope[]) {
  const surnameAliases = aliases.filter((part) => part.lastName && normalizeIdentityName(part.alias) === normalizeIdentityName(part.lastName));
  if (!surnameAliases.length) return false;
  const directory = await fetchPlayerIdentityDirectory(supabase);
  return surnameAliases.some((part) => {
    const role = positionGroupSlotRole(part.group);
    const inScope = (identity: (typeof directory)[number]) => (part.teamId == null || identity.teamId === part.teamId)
      && (!role || positionSlotRole(identity.position) === role);
    const surname = normalizeIdentityName(part.alias);
    const namesakes = directory.filter((identity) => normalizeIdentityName(identity.lastName) === surname && inScope(identity));
    // Recorded candidates the directory cannot place still count against the alias.
    const candidates = (part.candidateIds ?? []).filter((id) => {
      const identity = directory.find((player) => player.playerId === id);
      return !identity || inScope(identity);
    });
    return namesakes.length > 1 || candidates.length > 1;
  });
}

async function buildAliasReviews(supabase: any, rows: any[], players: PlayerOption[]) {
  const keys = [...new Set(rows.filter(row => row.metadata?.occurrenceOnly !== true).map((row) => row.metadata?.captureKey).filter((key) => typeof key === "string"))].slice(0, 50);
  const snapshots = keys.length ? await supabase.from("line_source_snapshots")
    .select("capture_key, snapshot_date, tweet_posted_at, team_id, roster_revision:metadata->interpretation->>rosterRevision")
    .in("capture_key", keys).limit(keys.length) : { data: [], error: null };
  if (snapshots.error) throw snapshots.error;
  const contexts = rows.map((row) => {
    const snapshot = snapshots.data?.find((value: any) => value.capture_key === row.metadata?.captureKey && value.team_id === row.team_id);
    const occurrenceOnly = row.metadata?.occurrenceOnly === true;
    const sourceTime = occurrenceOnly ? row.metadata?.sourcePublishedAt : snapshot?.tweet_posted_at ?? row.metadata?.sourcePublishedAt ?? row.metadata?.captureKey?.match(/(?:^|:)(\d{4}-\d{2}-\d{2})(?=:|$)/)?.[1] ?? null;
    const validTime = typeof sourceTime === "string" && (occurrenceOnly ? timestampMicros(sourceTime) !== null : Number.isFinite(Date.parse(sourceTime))) ? sourceTime : null;
    const sourceDate = validTime ? (occurrenceOnly ? easternReportDate(validTime) : validTime.slice(0, 10)) : null;
    const captured = capturedAliasReviewPlayers(snapshot?.roster_revision);
    const occurrence = getAliasReviewOccurrence(row);
    const inferredIds = Array.isArray(row.metadata?.candidates) ? row.metadata.candidates : [];
    const names = occurrenceOnly ? players.filter(player => inferredIds.includes(player.id))
      : aliasReviewNameCandidates(occurrence?.text ?? row.raw_name, captured.length ? captured : players);
    return { row, sourceTime: validTime, sourceDate, seasonId: sourceDate ? rosterSeasonForDate(sourceDate) : null, names, captured: !occurrenceOnly && captured.length > 0, occurrence, occurrenceOnly };
  });
  const ids = [...new Set(contexts.flatMap((context) => context.names.map((player) => player.id)))];
  const seasons = [...new Set(contexts.map((context) => context.seasonId).filter(Boolean))];
  const queriedIds = ids.slice(0, 500);
  const inferredIds = new Set(contexts.filter(context => context.occurrenceOnly).flatMap(context => context.names.map(player => player.id)));
  const verifiedIds = queriedIds.filter(id => inferredIds.has(id));
  const membershipRows = ids.length && seasons.length ? await supabase.from("rosters")
    .select("playerId,teamId,seasonId,created_at,ended_at,is_current").in("playerId", queriedIds).in("seasonId", seasons).limit(1000) : { data: [], error: null };
  if (membershipRows.error) throw membershipRows.error;
  const verifiedRows = verifiedIds.length && seasons.length ? await supabase.from("tweet_player_memberships")
    .select("player_id,team_id,season_id,verified_at,expires_at,membership_kind").in("player_id", verifiedIds).in("season_id", seasons).limit(1000) : { data: [], error: null };
  if (verifiedRows.error) throw verifiedRows.error;
  const memberships = [
    ...(membershipRows.data ?? []).filter((row: any) => row.ended_at != null || row.is_current === true).map((row: any) => ({
      playerId: Number(row.playerId), teamId: Number(row.teamId), season: Number(row.seasonId),
      start: row.created_at, end: row.ended_at, roster: true, verified: false,
    })),
    ...(verifiedRows.data ?? []).map((row: any) => ({
      playerId: Number(row.player_id), teamId: Number(row.team_id), season: Number(row.season_id),
      start: row.verified_at, end: row.expires_at, roster: row.membership_kind === "roster", verified: true,
    })),
  ];
  return contexts.map((context) => {
    const parseTime = context.occurrenceOnly ? timestampMicros : Date.parse;
    const time = context.sourceTime ? parseTime(context.sourceTime) : null;
    const candidates = context.names.flatMap((player) => {
      if (time == null || membershipRows.data?.length === 1000 || (context.occurrenceOnly && (!context.occurrence || verifiedRows.data?.length === 1000))) return [];
      const active = memberships.filter(m => {
        if (m.playerId !== player.id || m.season !== context.seasonId || (m.verified && !context.occurrenceOnly)) return false;
        const start = parseTime(m.start);
        const end = m.end == null ? null : parseTime(m.end);
        return start != null && start <= time && (m.end == null || (end != null && time < end));
      });
      // Camp alone cannot establish NHL roster membership, but an overlapping team still contradicts it.
      if (!active.some(m => m.roster)) return [];
      const teams = new Set<number>(active.map(m => m.teamId));
      const [datedTeam] = teams;
      if (teams.size !== 1 || !Number.isSafeInteger(datedTeam) || datedTeam <= 0
        || (!(context.occurrenceOnly && context.row.team_id == null) && datedTeam !== context.row.team_id)
        || (context.captured && player.team_id !== datedTeam)) return [];
      return [{ ...player, team_id: datedTeam, position: context.captured ? player.position : null }];
    });
    const preference = context.occurrenceOnly ? { playerId: null, basis: "Choose a suggested player after checking the highlighted source text." }
      : preferredAliasReviewCandidate(context.row, candidates, context.occurrence);
    const effectiveName = context.occurrence?.text ?? context.row.raw_name;
    const surnameCandidates = aliasReviewNameCandidates(effectiveName, players);
    const ambiguousSurname = surnameCandidates.length > 1 && surnameCandidates.every((player) => normalizeIdentityName(player.lastName) === normalizeIdentityName(effectiveName));
    return { sourceDate: context.sourceDate, sourcePublishedAt: context.sourceTime, seasonId: context.seasonId, teamId: context.row.team_id, candidates,
      preferredPlayerId: preference.playerId, preferenceReason: preference.basis, ambiguousSurname,
      scopeMessage: candidates.length ? "Candidate memberships are supported at the source time." : "No dated roster support for this source scope. Current team labels do not establish historical membership." };
  });
}

async function handleGet(req: any, res: NextApiResponse) {
  if (req.query.nhlId != null) {
    if (!tweetPipelineFlags().interpretation) return res.status(409).json({ success: false, message: "NHL lookup requires the new identity pipeline." });
    const identity = await fetchNhlPlayerIdentity(Number(req.query.nhlId), true);
    return res.json({ success: true, lookup: identity });
  }
  const limit = parseLimit(req.query.limit);
  const unresolvedId = Array.isArray(req.query.unresolvedId)
    ? req.query.unresolvedId[0]
    : req.query.unresolvedId;
  let unresolvedQuery = req.supabase
    .from("lineup_unresolved_player_names" as any)
    .select(
      "id, raw_name, normalized_name, team_id, team_abbreviation, source, source_url, tweet_id, context_text, status, metadata, resolved_player_id, resolved_alias_id, created_at, updated_at"
    );

  if (typeof unresolvedId === "string" && unresolvedId.trim()) {
    unresolvedQuery = unresolvedQuery.eq("id", unresolvedId.trim());
    if (!req.hasValidReviewToken) {
      unresolvedQuery = unresolvedQuery.eq("status", "pending");
    }
  } else {
    unresolvedQuery = unresolvedQuery.eq("status", "pending");
  }

  const { data: unresolvedRows, error: unresolvedError } = await unresolvedQuery
    .order("created_at", { ascending: false })
    .limit(limit);
  if (unresolvedError) throw unresolvedError;

  const registered = tweetPipelineFlags().interpretation ? await fetchRegisteredPlayerIdentities(req.supabase) : [];
  const directory = await fetchPlayerIdentityDirectory(req.supabase, registered);
  const players: PlayerOption[] = directory.map((player) => ({
    id: player.playerId, fullName: player.fullName, lastName: player.lastName,
    position: player.position ?? null, team_id: player.teamId ?? null,
  })).sort((a, b) => a.fullName.localeCompare(b.fullName));
  const reviews = await buildAliasReviews(req.supabase, unresolvedRows ?? [], players);

  return res.json({
    success: true,
    unlinkedProspects: req.hasValidReviewToken ? [] : registered.filter((identity) => !identity.nhl_player_id),
    unresolvedNames: (unresolvedRows ?? []).map((row: any, index: number) => ({ ...row, review: reviews[index] })),
    membershipReviewEnabled: tweetPipelineFlags().interpretation,
    players: req.hasValidReviewToken ? players.filter(player => reviews.some(review => review.candidates.some((candidate: any) => candidate.id === player.id))) : players
  });
}

async function handlePost(req: any, res: NextApiResponse) {
  const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body ?? {};
  const unresolvedId = typeof body.unresolvedId === "string" ? body.unresolvedId : null;
  const action = typeof body.action === "string" ? body.action : "resolve";

  if (!unresolvedId) {
    return res.status(400).json({
      success: false,
      message: "Missing unresolvedId."
    });
  }

  const linkRevision = req.hasValidReviewToken ? body.expectedUpdatedAt : undefined;
  if (req.hasValidReviewToken && (typeof linkRevision !== "string" || timestampMicros(linkRevision) === null)) {
    return res.status(409).json({ success: false, message: "Reload the linked mention before reviewing it." });
  }

  if (action === "ignore") {
    let update = req.supabase
      .from("lineup_unresolved_player_names" as any)
      .update({
        status: "ignored",
        updated_at: new Date().toISOString()
      })
      .eq("id", unresolvedId);
    update = linkRevision ? update.eq("status", "pending").eq("updated_at", linkRevision)
      : update.or("metadata->>occurrenceOnly.is.null,metadata->>occurrenceOnly.neq.true,status.eq.pending");
    const { data, error } = await update.select("id").maybeSingle();
    if (error) throw error;
    if (!data) return res.status(409).json({ success: false, message: linkRevision ? "This mention changed or was already reviewed. Reload the linked mention." : "This occurrence has already been reviewed." });
    return res.json({ success: true, message: "Name ignored." });
  }

  if (action === "split") {
    const parts: Array<{ playerId: number; alias: string; group: PlayerPositionGroup | null | undefined }> = Array.isArray(body.parts)
      ? body.parts.map((part: any) => ({ playerId: Number(part?.playerId), alias: typeof part?.alias === "string" ? part.alias.trim() : "", group: parsePositionGroup(part?.positionGroup) }))
      : [];
    if (parts.length !== 2 || parts.some((part) => !Number.isSafeInteger(part.playerId) || part.playerId <= 0 || !normalizePlayerNameAlias(part.alias))) {
      return res.status(400).json({ success: false, message: "Choose two players and provide both aliases." });
    }
    if (parts.some((part) => part.group === undefined)) return res.status(400).json({ success: false, message: "Position group must be F, D or G." });
    if (parts[0].playerId === parts[1].playerId) {
      return res.status(400).json({ success: false, message: "Choose two different players." });
    }
    const { data: unresolved, error: unresolvedError } = await req.supabase.from("lineup_unresolved_player_names" as any)
      .select("id, raw_name, team_id, metadata").eq("id", unresolvedId).single();
    if (unresolvedError) throw unresolvedError;
    if (unresolved.metadata?.occurrenceOnly === true) return res.status(409).json({ success: false, message: "This suggestion can only be assigned to its recorded occurrence." });
    const playerIds = parts.map((part: any) => Number(part.playerId));
    const { data: players, error: playersError } = await req.supabase.from("players").select("id, fullName, lastName, position").in("id", playerIds);
    if (playersError) throw playersError;
    if (!players || players.length !== 2) return res.status(400).json({ success: false, message: "Both players must exist." });
    if (parts.some((part) => groupContradictsPosition(part.group ?? null, players.find((player: any) => Number(player.id) === part.playerId)?.position))) {
      return res.status(400).json({ success: false, message: "A position group must match the player's position." });
    }
    if (await hasAmbiguousSurnameAlias(req.supabase, parts.map((part) => ({ alias: part.alias, lastName: players.find((player: any) => Number(player.id) === part.playerId)?.lastName, teamId: unresolved.team_id ?? null, group: part.group ?? null })))) {
      return res.status(409).json({ success: false, message: "Use initials or full names for shared surnames; a split must not learn blanket surname aliases." });
    }
    let membershipConfirmed = true;
    if (tweetPipelineFlags().interpretation && unresolved.team_id) {
      const roster = await fetchRosterEntriesByTeam({ supabase: req.supabase, teamIds: [unresolved.team_id], seasonId: rosterSeasonForDate() });
      membershipConfirmed = playerIds.every((playerId) => (roster.get(unresolved.team_id) ?? []).some((entry) => entry.playerId === playerId));
    }
    const aliases = parts.map((part: any) => ({ alias: String(part.alias).trim(), normalized_alias: normalizePlayerNameAlias(String(part.alias)), player_id: Number(part.playerId), player_name: players.find((player: any) => Number(player.id) === Number(part.playerId))?.fullName, team_id: unresolved.team_id ?? null, position_group: part.group ?? null, source: "manual", updated_at: new Date().toISOString() }));
    const { error: aliasError } = await req.supabase.from("lineup_player_name_aliases" as any).upsert(aliases, { onConflict: "normalized_alias,player_id" });
    if (aliasError) throw aliasError;
    const { error: updateError } = await req.supabase.from("lineup_unresolved_player_names" as any).update({
      status: membershipConfirmed ? "resolved" : "pending",
      resolved_player_id: playerIds[0], resolved_alias_id: null,
      metadata: { ...unresolved.metadata, savedAlias: null, identityResolved: true, reviewKind: membershipConfirmed ? "invalid_extraction" : "missing_membership", splitPlayerIds: playerIds, splitAliases: aliases.map((alias: any) => alias.alias) },
      updated_at: new Date().toISOString(),
    }).eq("id", unresolvedId);
    if (updateError) throw updateError;
    return res.json({ success: true, message: `Saved separate aliases for ${aliases.map((alias: any) => alias.player_name).join(" and ")}.${membershipConfirmed ? "" : " Membership still needs review."} This does not confirm a lineup or defense pairing.` });
  }

  const playerId = Number(body.playerId);
  if (!Number.isSafeInteger(playerId) || playerId <= 0) {
    return res.status(400).json({
      success: false,
      message: "Missing playerId."
    });
  }

  const { data: unresolved, error: unresolvedError } = await req.supabase
    .from("lineup_unresolved_player_names" as any)
    .select("id, raw_name, normalized_name, team_id, context_text, status, metadata")
    .eq("id", unresolvedId)
    .single();
  if (unresolvedError) throw unresolvedError;

  const occurrenceOnly = unresolved.metadata?.occurrenceOnly === true;
  if (occurrenceOnly && (action !== "assign_occurrence" || unresolved.status !== "pending")) {
    return res.status(409).json({ success: false, message: "Only a pending suggestion can be assigned to its recorded occurrence." });
  }
  if (body.importNhlIdentity === true && action !== "assign_occurrence") {
    if (!tweetPipelineFlags().interpretation) return res.status(409).json({ success: false, message: "Prospect imports require the new identity pipeline." });
    // Re-fetch server-side; never trust a browser-supplied name or team association.
    const imported = await importNhlIdentity(req.supabase, await fetchNhlPlayerIdentity(playerId, true));
    if (imported.status === "review") return res.status(409).json({ success: false, message: `Identity needs review: ${imported.reason}` });
    if (!imported.availableToPipeline) return res.status(409).json({ success: false, message: "Identity recorded, but NHL profile details are incomplete. It remains pending for review." });
  }

  const { data: player, error: playerError } = await req.supabase
    .from("players")
    .select("id, fullName, lastName, position")
    .eq("id", playerId)
    .single();
  if (playerError) throw playerError;

  const alias = typeof body.alias === "string" && body.alias.trim() ? body.alias.trim() : unresolved.raw_name;
  const normalizedAlias = normalizePlayerNameAlias(alias);
  const positionGroup = parsePositionGroup(body.positionGroup);
  if (positionGroup === undefined) return res.status(400).json({ success: false, message: "Position group must be F, D or G." });
  if (groupContradictsPosition(positionGroup, player.position)) return res.status(400).json({ success: false, message: "A position group must match the player's position." });

  if (action === "assign_occurrence") {
    if (!getAliasReviewOccurrence(unresolved)) return res.status(409).json({ success: false, message: "The exact source occurrence is unavailable. Review the ambiguous context before assigning." });
    const directory = await fetchPlayerIdentityDirectory(req.supabase);
    const [review] = await buildAliasReviews(req.supabase, [unresolved], directory.map((identity) => ({ id: identity.playerId, fullName: identity.fullName, lastName: identity.lastName, position: identity.position ?? null, team_id: identity.teamId ?? null })));
    const candidate = review.candidates.find((candidate) => candidate.id === playerId);
    const supported = Boolean(candidate);
    if (occurrenceOnly && !supported) return res.status(409).json({ success: false, message: "This candidate lacks verified membership at the source time." });
    const metadata = { ...unresolved.metadata, ...(occurrenceOnly ? { reviewedTeamId: candidate?.team_id, reviewedSourcePublishedAt: review.sourcePublishedAt } : {}), resolutionScope: "occurrence", identityResolved: true, savedAlias: null, reviewKind: supported ? null : "missing_membership" };
    delete metadata.splitPlayerIds; delete metadata.splitAliases;
    const update = req.supabase.from("lineup_unresolved_player_names").update({ status: supported ? "resolved" : "pending", resolved_player_id: playerId, resolved_alias_id: null, metadata, updated_at: new Date().toISOString() }).eq("id", unresolvedId);
    if (occurrenceOnly || linkRevision) {
      const pending = update.eq("status", "pending");
      const guarded = linkRevision ? pending.eq("updated_at", linkRevision) : pending;
      const { data, error } = await guarded.select("id").maybeSingle();
      if (error) throw error;
      if (!data) return res.status(409).json({ success: false, message: linkRevision ? "This mention changed or was already reviewed. Reload the linked mention." : "This occurrence has already been reviewed." });
    } else {
      const { error } = await update;
      if (error) throw error;
    }
    return res.json({ success: true, message: `Assigned this occurrence to ${player.fullName}.${supported ? "" : " Dated membership still needs review."} No surname alias was learned.` });
  }

  if (player.lastName && normalizeIdentityName(alias) === normalizeIdentityName(player.lastName)) {
    const candidateIds = (unresolved.metadata?.candidates ?? []).map(Number).filter(Number.isSafeInteger);
    if (await hasAmbiguousSurnameAlias(req.supabase, [{ alias, lastName: player.lastName, teamId: unresolved.team_id ?? null, group: positionGroup, candidateIds }])) {
      return res.status(409).json({ success: false, message: "This surname has multiple identities on this team and position group. Assign this occurrence instead of learning a blanket alias." });
    }
  }

  let membershipConfirmed = true;
  if (tweetPipelineFlags().interpretation && unresolved.team_id) {
    const seasonId = rosterSeasonForDate();
    if (body.membershipSourceUrl) {
      let evidenceUrl: URL;
      try { evidenceUrl = new URL(body.membershipSourceUrl); } catch { return res.status(400).json({ success: false, message: "Enter a valid NHL roster or camp source URL." }); }
      if (evidenceUrl.protocol !== "https:" || evidenceUrl.username || evidenceUrl.password || !(evidenceUrl.hostname === "nhl.com" || evidenceUrl.hostname.endsWith(".nhl.com") || evidenceUrl.hostname === "api-web.nhle.com")) {
        return res.status(400).json({ success: false, message: "Camp membership needs an HTTPS NHL.com or NHL API source." });
      }
      const membership = await req.supabase.from("tweet_player_memberships").upsert({
        player_id: playerId, team_id: unresolved.team_id, season_id: seasonId, membership_kind: "camp",
        source_url: evidenceUrl.toString(), verified_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
      }, { onConflict: "player_id,team_id,season_id,membership_kind" });
      if (membership.error) throw membership.error;
    } else {
      const roster = await fetchRosterEntriesByTeam({ supabase: req.supabase, teamIds: [unresolved.team_id], seasonId });
      membershipConfirmed = (roster.get(unresolved.team_id) ?? []).some((entry) => entry.playerId === playerId);
    }
  }

  const { data: aliasRow, error: aliasError } = await req.supabase
    .from("lineup_player_name_aliases" as any)
    .upsert(
      {
        alias,
        normalized_alias: normalizedAlias,
        player_id: playerId,
        player_name: player.fullName,
        team_id: unresolved.team_id ?? null,
        position_group: positionGroup,
        source: "manual",
        updated_at: new Date().toISOString()
      },
      {
        onConflict: "normalized_alias,player_id"
      }
    )
    .select("id")
    .single();
  if (aliasError) throw aliasError;

  const reviewMetadata = { ...unresolved.metadata };
  delete reviewMetadata.splitPlayerIds;
  delete reviewMetadata.splitAliases;
  delete reviewMetadata.resolutionScope;
  const { error: updateError } = await req.supabase
    .from("lineup_unresolved_player_names" as any)
    .update({
      status: membershipConfirmed ? "resolved" : "pending",
      metadata: { ...reviewMetadata, reviewKind: membershipConfirmed ? null : "missing_membership", identityResolved: true, savedAlias: alias },
      resolved_player_id: playerId,
      resolved_alias_id: aliasRow?.id ?? null,
      updated_at: new Date().toISOString()
    })
    .eq("id", unresolvedId);
  if (updateError) throw updateError;

  if (tweetPipelineFlags().interpretation) {
    const { error } = await req.supabase.from("tweet_pipeline_jobs").upsert({
      job_key: `alias-replay:${unresolvedId}`, status: "pending", attempts: 0, lease_expires_at: null, next_attempt_at: new Date().toISOString(),
      payload: { normalizedName: unresolved.normalized_name, teamId: unresolved.team_id, playerId, alias, afterId: null },
      updated_at: new Date().toISOString(),
    }, { onConflict: "job_key" });
    if (error) throw error;
  }

  return res.json({
    success: true,
    message: membershipConfirmed ? `Saved alias "${alias}" for ${player.fullName}.` : `Identity saved for ${player.fullName}. This name remains pending until roster or camp membership is verified.`
  });
}

async function playerNameAliasesHandler(req: any, res: NextApiResponse) {
  if (req.method === "POST" && groupedAliasReviewEnabled()) {
    const message = groupedAliasWritesReady()
      ? "Preview and confirm the current review revisions."
      : "Review is read-only until the scheduled replay handoff is ready.";
    return res.status(409).json({ success: false, message });
  }
  try {
    if (req.method === "GET") {
      return await handleGet(req, res);
    }
    if (req.method === "POST") {
      return await handlePost(req, res);
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({
      success: false,
      message: "Method not allowed."
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error instanceof Error ? error.message : "Player identity request failed." });
  }
}

const adminHandler = adminOnly(playerNameAliasesHandler, { requireUser: () => true });
const groupedAdmin = adminOnly(async (req, res) => {
  if (!req.adminUserId) return res.status(403).json({ success: false, message: "A signed-in admin is required." });
  return groupedAliasApi(req, res, { kind: "admin", id: req.adminUserId });
}, { requireUser: () => true });

const advancedAdmin = adminOnly(async (req: any, res: NextApiResponse) => {
  if (!req.adminUserId) return res.status(403).json({ success: false, message: "A signed-in admin is required." });
  if (!groupedAliasReviewEnabled()) return res.status(409).json({ success: false, message: "Advanced grouped review is disabled." });
  const reading = req.method === "GET";
  if (!reading && !groupedAliasWritesReady()) return res.status(409).json({ success: false, message: "Review is read-only until the scheduled replay handoff is ready." });
  const input = reading ? req.query : req.body;
  const { unresolvedId, expectedUpdatedAt } = input;
  if (!validReviewId(unresolvedId) || typeof expectedUpdatedAt !== "string" || timestampMicros(expectedUpdatedAt) === null || reading && input.advancedLookup !== "1") {
    return res.status(400).json({ success: false, message: "Choose one mention and its exact revision." });
  }
  try {
    const { items } = await queuePage(req.supabase, "mention", null, null, 0, 1, unresolvedId);
    const row = items[0];
    if (!row || row.status !== "pending" || row.outstanding || timestampMicros(row.updated_at) !== timestampMicros(expectedUpdatedAt)) {
      throw new ReviewError(409, "The selected mention changed. Refresh its evidence before continuing.");
    }
    const record = (operation: string, payload: Record<string, unknown>, guards: object[] = []) => reviewRpc<Record<string, unknown>>(req.supabase, "alias_review_record_advanced", {
      p_queue_id: unresolvedId, p_expected_updated_at: expectedUpdatedAt, p_actor: req.adminUserId,
      p_operation: operation, p_payload: payload, p_guards: guards,
    });

    if (input.action === "split") {
      const parts: Array<{ playerId: number; alias: string; group: PlayerPositionGroup | null | undefined }> = Array.isArray(input.parts)
        ? input.parts.map((part: { playerId?: unknown; alias?: unknown; positionGroup?: unknown } | null) => ({
        playerId: typeof part?.playerId === "number" ? part.playerId : Number.NaN,
        alias: typeof part?.alias === "string" ? part.alias.trim() : "", group: parsePositionGroup(part?.positionGroup) })) : [];
      if (parts.length !== 2 || parts.some(part => !Number.isSafeInteger(part.playerId) || part.playerId <= 0 || part.alias.length > 120 ||
        !normalizePlayerNameAlias(part.alias) || part.group === undefined) || parts[0].playerId === parts[1].playerId) {
        throw new ReviewError(400, "Choose two different players and provide both exact printed names.");
      }
      if (row.metadata?.occurrenceOnly || row.metadata?.groupedSplit || row.resolved_player_id || row.resolved_alias_id) {
        throw new ReviewError(409, "This mention already has a single bound identity or a recorded split.");
      }
      const [proof, players] = await Promise.all([
        bindAliasOriginal(req.supabase, row),
        readReviewRows(req.supabase, { table: "players", where: { id: parts.map(part => part.playerId) }, columns: ["id", "position"] }),
      ]);
      const original = proof.original;
      if (!original || proof.held) throw new ReviewError(409, proof.reason);
      if (players.rows.length !== 2 || parts.some(part => groupContradictsPosition(part.group ?? null, players.rows.find(player => Number(player.id) === part.playerId)?.position))) {
        throw new ReviewError(400, "Both players must exist, and any position group must match the selected player.");
      }
      const spans = parts.map(({ playerId, alias }) => {
        const matches = findAliasReviewOccurrences(alias, original.body).filter(hit => hit.start >= original.start && hit.end <= original.end &&
          normalizePlayerNameAlias(hit.text) === normalizePlayerNameAlias(alias));
        if (matches.length !== 1) throw new ReviewError(409, `“${alias}” does not identify one exact span in this mention.`);
        const { start, end, text } = matches[0];
        return { playerId, start, end, literal: text, normalizedName: normalizePlayerNameAlias(text),
          characterStart: Array.from(original.body.slice(0, start)).length, characterEnd: Array.from(original.body.slice(0, end)).length };
      }).sort((a, b) => a.start - b.start);
      if (spans[0].end > spans[1].start) throw new ReviewError(409, "The two selected spans overlap. Enter two separate printed names.");
      const receipt = await record("split", { original, parts: spans }, [...proof.guards, players.guard]);
      return res.json({ success: true, receipt, message: "Two exact spans are pending independent review. The original remains open." });
    }

    if (!tweetPipelineFlags().interpretation) throw new ReviewError(409, "Membership and identity imports require the identity pipeline.");
    const playerId = reading ? Number(input.nhlId) : input.playerId;
    if (!Number.isSafeInteger(playerId) || playerId < 1_000_000 || playerId > 9_999_999) throw new ReviewError(400, "Enter a seven-digit NHL player ID.");
    if (reading) return res.json({ success: true, lookup: await fetchNhlPlayerIdentity(playerId) });
    const seasonId = rosterSeasonForDate();
    const hasCamp = typeof input.membershipSourceUrl === "string" && Boolean(input.membershipSourceUrl.trim());
    if (input.importNhlIdentity === true && hasCamp) throw new ReviewError(400, "Record the NHL identity and camp evidence as separate actions.");
    if (input.importNhlIdentity === true) {
      const official = await fetchNhlPlayerIdentity(playerId);
      const receipt = await record("import", { seasonId, playerId, profile: official });
      return res.json({ success: true, receipt, message: "Official NHL identity recorded. This mention still requires review." });
    }
    if (!hasCamp || !row.team_id) throw new ReviewError(400, "Provide camp evidence for the recorded team or choose an NHL identity import.");
    let camp: URL;
    try { camp = new URL(input.membershipSourceUrl); } catch { throw new ReviewError(400, "Enter a valid NHL roster or camp source URL."); }
    if (camp.protocol !== "https:" || camp.username || camp.password || camp.port ||
      !(camp.hostname === "nhl.com" || camp.hostname.endsWith(".nhl.com") || camp.hostname === "api-web.nhle.com")) {
      throw new ReviewError(400, "Camp membership needs an HTTPS NHL.com or NHL API source.");
    }
    const receipt = await record("membership", { seasonId, playerId, campUrl: camp.toString() });
    return res.json({ success: true, receipt, message: "Camp membership recorded separately. This mention still requires review." });
  } catch (error) {
    const status = error instanceof ReviewError ? error.status : 503;
    return res.status(status).json({ success: false, message: error instanceof Error ? error.message : "Advanced alias review is unavailable." });
  }
}, { requireUser: () => true });

function getStringValue(value: unknown): string | null {
  if (Array.isArray(value)) return typeof value[0] === "string" ? value[0] : null;
  return typeof value === "string" ? value : null;
}

export default async function handler(req: any, res: NextApiResponse) {
  await loadAliasSwitches();
  let body;
  try { body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body ?? {}; }
  catch { return res.status(400).json({ success: false, message: "Invalid review request." }); }
  req.body = body;
  const grouped = req.method === "GET" ? typeof req.query.view === "string" :
    ["preview","continue_preview","confirm","retry","fill_history"].includes(body.action);
  const id = getStringValue(req.method === "GET" ? req.query.unresolvedId : body.unresolvedId ?? body.queueId);
  const token = getStringValue(req.method === "GET" ? req.query.reviewToken : body.reviewToken);
  if (grouped) {
    if (!req.headers?.authorization && id && verifyPlayerAliasReviewToken({ token, unresolvedId: id, exactRowOnly: true })) {
      req.supabase = serviceRoleClient;
      return groupedAliasApi(req, res, { kind: "link", id });
    }
    return groupedAdmin(req, res);
  }
  if (req.method === "POST" && (body.action === "advanced_membership" || body.action === "split" && groupedAliasReviewEnabled())
    || req.method === "GET" && groupedAliasReviewEnabled() && req.query.nhlId != null) {
    return advancedAdmin(req, res);
  }
  if (!req.headers?.authorization && token && id && verifyPlayerAliasReviewToken({ token, unresolvedId: id, exactRowOnly: true })) {
    // Legacy links keep their row. The grouped handler owns every new decision.
    if (groupedAliasReviewEnabled()) {
      if (req.method !== "GET") return res.status(409).json({ success: false, message: "Preview and confirm this mention before applying." });
      req.query.view = "mention";
      req.supabase = serviceRoleClient;
      return groupedAliasApi(req, res, { kind: "link", id });
    }
    if (req.method === "GET" || (req.method === "POST" && ["assign_occurrence", "ignore"].includes(body.action))) {
      if (req.method === "GET" && req.query.nhlId != null) return res.status(403).json({ success: false, message: "This link covers one mention." });
      req.supabase = serviceRoleClient;
      req.hasValidReviewToken = true;
      return playerNameAliasesHandler(req, res);
    }
    return res.status(403).json({ success: false, message: "Sign in for this action." });
  }
  return adminHandler(req, res);
}
