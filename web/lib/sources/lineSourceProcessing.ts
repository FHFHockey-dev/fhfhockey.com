import { goalieDateRevision, reportedGoalieStarts, verifiedGoaliePostTime } from "./tweetGoalieStartDate";
import { tweetClaimAttribution } from "./tweetSourceDirectory";
import moment from "moment-timezone";
import { getPrimaryTextForSource, type ParsedLinesCccSource, type RowGoalieState } from "./linesCccIngestion";
import { fetchRegisteredPlayerIdentities } from "./playerIdentity";
import { readTweetNewsRosterEvidence } from "./tweetNewsRosterEvidence";
import { tweetPipelineFlags, type TweetInterpretation } from "./tweetInterpretation";
import { injuryExitConflict, lineReportTimeScope } from "./lineReportTime";
import { fetchAllSupabasePages } from "lib/supabase/pagination";
import type { RosterNameEntry } from "lib/sources/lineupSourceIngestion";
import { findAliasReviewOccurrences, getAliasReviewOccurrence } from "./playerAliasReview";
import {
  buildUnresolvedPlayerNameDedupeKey,
  mergePlayerNameAliasesIntoRoster,
  normalizePlayerNameAlias,
  type PlayerNameAliasRow,
} from "lib/sources/playerNameAliases";

export type ScheduledGameRow = {
  id: number;
  date: string;
  homeTeamId: number;
  awayTeamId: number;
};

export type LineSourceRowForUnresolvedNameReview = {
  metadata?: Record<string, unknown>;
  primary_text_source?: string | null;
  quoted_tweet_url?: string | null;
  capture_key: string;
  source: string;
  source_group?: string | null;
  source_key?: string | null;
  source_account?: string | null;
  source_url: string | null;
  tweet_id: string | null;
  quoted_tweet_id: string | null;
  team_id: number | null;
  team_abbreviation: string | null;
  status: string;
  nhl_filter_status: string;
  classification: string | null;
  raw_text: string | null;
  enriched_text: string | null;
  quoted_raw_text: string | null;
  quoted_enriched_text: string | null;
  unmatched_names: string[] | null;
  line_1_player_ids: Array<number | null> | null;
  line_1_player_names: string[] | null;
  line_2_player_ids: Array<number | null> | null;
  line_2_player_names: string[] | null;
  line_3_player_ids: Array<number | null> | null;
  line_3_player_names: string[] | null;
  line_4_player_ids: Array<number | null> | null;
  line_4_player_names: string[] | null;
  pair_1_player_ids: Array<number | null> | null;
  pair_1_player_names: string[] | null;
  pair_2_player_ids: Array<number | null> | null;
  pair_2_player_names: string[] | null;
  pair_3_player_ids: Array<number | null> | null;
  pair_3_player_names: string[] | null;
  scratches_player_ids: Array<number | null> | null;
  scratches_player_names: string[] | null;
  injured_player_ids: Array<number | null> | null;
  injured_player_names: string[] | null;
  goalie_1_player_id: number | null;
  goalie_1_name: string | null;
  goalie_2_player_id: number | null;
  goalie_2_name: string | null;
};

export type PlayerAliasReviewEmailResult =
  | {
      skipped: true;
      reason:
        | "no_unresolved_names"
        | "test_environment"
        | "missing_cron_secret";
    }
  | {
      skipped: false;
      success: boolean;
      status: number | null;
      message?: string;
    };

function getRequestHeaderValue(
  value: string | string[] | undefined,
): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function resolveRequestBaseUrl(req: {
  headers?: Record<string, string | string[] | undefined>;
}) {
  const configuredUrl =
    process.env.NEXT_PUBLIC_SITE_URL ?? process.env.SITE_URL ?? null;
  if (configuredUrl) return configuredUrl.replace(/\/$/, "");

  const host = getRequestHeaderValue(req.headers?.host);
  const forwardedProto =
    getRequestHeaderValue(req.headers?.["x-forwarded-proto"]) ?? "https";
  if (host) return `${forwardedProto}://${host}`;

  return "http://localhost:3000";
}

export function parseRequestedDate(
  value: string | string[] | undefined,
): string {
  const rawValue = Array.isArray(value) ? value[0] : value;
  if (typeof rawValue === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawValue)) {
    return rawValue;
  }
  return new Date().toISOString().slice(0, 10);
}

export function parseBatchSize(value: string | string[] | undefined): number {
  const rawValue = Array.isArray(value) ? value[0] : value;
  const parsed = rawValue ? Number.parseInt(rawValue, 10) : 25;
  const maximum = tweetPipelineFlags().interpretation ? 5 : 100;
  return Math.min(Math.max(Number.isFinite(parsed) ? parsed : 25, 1), maximum);
}

export function parseBooleanFlag(
  value: string | string[] | undefined,
): boolean {
  const rawValue = Array.isArray(value) ? value[0] : value;
  return rawValue === "1" || rawValue === "true" || rawValue === "yes";
}

export function parseStringQueryValue(
  value: string | string[] | undefined,
): string | null {
  const rawValue = Array.isArray(value) ? value[0] : value;
  return typeof rawValue === "string" && rawValue.trim()
    ? rawValue.trim()
    : null;
}

export async function fetchScheduledGamesForDate(args: {
  supabase: any;
  date: string;
}): Promise<ScheduledGameRow[]> {
  const { data, error } = await args.supabase
    .from("games")
    .select("id, date, homeTeamId, awayTeamId")
    .eq("date", args.date)
    .order("id", { ascending: true });

  if (error) throw error;

  return ((data ?? []) as ScheduledGameRow[]).filter(
    (row) => Number.isFinite(row.homeTeamId) && Number.isFinite(row.awayTeamId),
  );
}

const OFFICIAL_REFRESH_WINDOW_MS = 12 * 60 * 60 * 1000;

export async function fetchRosterEntriesByTeam(args: {
  supabase: any;
  teamIds: number[];
  seasonId: number;
}): Promise<Map<number, RosterNameEntry[]>> {
  if (args.teamIds.length === 0) return new Map();

  const data = await fetchAllSupabasePages<any>(({ from, to }) => {
    let query = args.supabase.from("rosters")
      .select("*, players!inner(fullName, lastName, position)"); // "*": works before and after rosters.official_seen_at
    if (!tweetPipelineFlags().interpretation) query = query.in("teamId", args.teamIds);
    return query.eq("seasonId", args.seasonId).eq("is_current", true)
      .order("teamId", { ascending: true }).order("playerId", { ascending: true }).range(from, to);
  });

  // One nightly refresh stamps every listed membership within minutes; a stamp this far behind the
  // team's newest one comes from an earlier refresh (the player has since left the official roster).
  const latestOfficialSeen = new Map<number, number>();
  for (const row of data ?? []) {
    const seen = Date.parse((row as any).official_seen_at ?? "");
    const teamId = Number((row as any).teamId);
    if (Number.isFinite(seen)) latestOfficialSeen.set(teamId, Math.max(latestOfficialSeen.get(teamId) ?? seen, seen));
  }

  const result = new Map<number, RosterNameEntry[]>();
  for (const row of data ?? []) {
    const teamId = Number((row as any).teamId);
    if (!Number.isFinite(teamId) || !args.teamIds.includes(teamId)) continue;
    const seen = Date.parse((row as any).official_seen_at ?? "");
    const entry: RosterNameEntry = {
      playerId: Number((row as any).playerId),
      teamId,
      position: (row as any).players?.position ?? null,
      fullName: String((row as any).players?.fullName ?? ""),
      lastName: String((row as any).players?.lastName ?? ""),
      ...(Number.isFinite(seen) && seen >= latestOfficialSeen.get(teamId)! - OFFICIAL_REFRESH_WINDOW_MS ? { onOfficialRoster: true } : {}),
    };
    if (!result.has(teamId)) {
      result.set(teamId, []);
    }
    result.get(teamId)?.push(entry);
  }

  if (tweetPipelineFlags().interpretation) {
    const memberships = await fetchAllSupabasePages<any>(({ from, to }) => args.supabase
      .from("tweet_player_memberships").select("player_id, team_id, expires_at, players!inner(fullName, lastName, position)")
      .eq("season_id", args.seasonId)
      .order("team_id").order("player_id").order("membership_kind").range(from, to));
    const supportedTeams = new Map<number, Set<number>>();
    for (const row of [...data.map((entry) => ({ player_id: entry.playerId, team_id: entry.teamId, expires_at: null })), ...memberships]) {
      if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) continue;
      const teams = supportedTeams.get(Number(row.player_id)) ?? new Set<number>();
      teams.add(Number(row.team_id));
      supportedTeams.set(Number(row.player_id), teams);
    }
    for (const [teamId, entries] of result) result.set(teamId, entries.filter((entry) => supportedTeams.get(entry.playerId)?.size === 1));
    for (const row of memberships) {
      if (!args.teamIds.includes(Number(row.team_id)) || supportedTeams.get(Number(row.player_id))?.size !== 1) continue;
      if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) continue;
      const entries = result.get(Number(row.team_id)) ?? [];
      if (!entries.some((entry) => entry.playerId === Number(row.player_id))) entries.push({
        playerId: Number(row.player_id), teamId: Number(row.team_id), fullName: row.players.fullName,
        lastName: row.players.lastName, position: row.players.position,
      });
      result.set(Number(row.team_id), entries);
    }
  }

  if (tweetPipelineFlags().interpretation) {
    const registered = await fetchRegisteredPlayerIdentities(args.supabase);
    const byNhlId = new Map(registered.filter((row) => row.nhl_player_id).map((row) => [Number(row.nhl_player_id), row]));
    for (const entries of result.values()) for (const entry of entries) {
      const identity = byNhlId.get(entry.playerId);
      if (identity) entry.aliases = [...(entry.aliases ?? []), identity.canonical_name, ...identity.aliases];
    }
  }
  return result;
}

export async function fetchPlayerNameAliases(args: {
  supabase: any;
  teamIds: number[];
}): Promise<PlayerNameAliasRow[]> {
  return fetchAllSupabasePages<PlayerNameAliasRow>(({ from, to }) => {
    let query = args.supabase.from("lineup_player_name_aliases").select("*"); // "*": works before and after the position_group migration
    query = args.teamIds.length > 0
      ? query.or(`team_id.is.null,team_id.in.(${args.teamIds.join(",")})`)
      : query.is("team_id", null);
    return query.order("normalized_alias").order("player_id").range(from, to);
  });
}

export function applyPlayerNameAliasesToRosterMap(args: {
  rosterByTeam: Map<number, RosterNameEntry[]>;
  aliases: PlayerNameAliasRow[];
}): Map<number, RosterNameEntry[]> {
  const result = new Map<number, RosterNameEntry[]>();
  for (const [teamId, rosterEntries] of args.rosterByTeam.entries()) {
    result.set(
      teamId,
      mergePlayerNameAliasesIntoRoster({
        rosterEntries,
        aliases: args.aliases,
        teamId,
      }),
    );
  }
  return result;
}

export function extractTweetId(value: string | null): string | null {
  if (!value) return null;
  return value.match(/\/status(?:es)?\/(\d+)/i)?.[1] ?? null;
}

export function normalizeTweetUrl(
  value: string | null,
  tweetId: string | null,
): string | null {
  if (value) {
    const id = extractTweetId(value);
    if (id) return `https://twitter.com/i/web/status/${id}`;
  }
  return tweetId ? `https://twitter.com/i/web/status/${tweetId}` : null;
}

function isReviewablePlayerName(rawName: string | null | undefined) {
  const trimmed = rawName?.trim() ?? "";
  if (!trimmed) return false;
  if (trimmed.length > 36) return false;
  if (/https?:|www\.|t\.co|pic\.twitter\.com|@|#|…/.test(trimmed)) return false;
  if (/[:]/.test(trimmed)) return false;
  if (!/[A-Za-z]/.test(trimmed)) return false;
  if (/\d/.test(trimmed)) return false;
  if (!trimmed.includes(" ")) {
    const uppercaseCount = (trimmed.match(/[A-Z]/g) ?? []).length;
    if (uppercaseCount > 2) return false;
  }
  if (!/^[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ.' -]+$/.test(trimmed)) return false;
  if (
    /^(rt|per|confirmed|lineup|lines|starting|goalie|starter|news|gm|president|so not o|montreal|montréal|nashville|edmonton|colorado|los angeles|star|all|utah|vegas|toronto|islanders)$/i.test(trimmed)
  ) {
    return false;
  }
  return true;
}

function getReviewContextText(row: LineSourceRowForUnresolvedNameReview) {
  return (
    row.quoted_enriched_text ??
    row.quoted_raw_text ??
    row.enriched_text ??
    row.raw_text ??
    null
  );
}

function expandNameWithContextAliases(args: {
  rawName: string;
  contextText: string | null;
}) {
  const rawName = args.rawName.trim();
  if (!rawName || !args.contextText) {
    return [{ rawName, contextAlias: rawName }];
  }
  const matches = findAliasReviewOccurrences(rawName, args.contextText);
  if (matches.length === 0) {
    return [{ rawName, contextAlias: rawName }];
  }
  return matches.map((occurrence) => ({
    rawName: occurrence.text,
    contextAlias: occurrence.text,
    evidence: { start: occurrence.start, end: occurrence.end, text: occurrence.text, origin: "unique_token" as const },
  }));
}

export function collectUnresolvedNamesFromLineRows(
  rows: LineSourceRowForUnresolvedNameReview[],
) {
  const pending = new Map<string, Record<string, unknown>>();

  for (const row of rows) {
    const contextText = getReviewContextText(row);
    const usesQuote = row.primary_text_source === "quoted_oembed";
    const primaryText = (usesQuote
      ? row.quoted_enriched_text ?? row.quoted_raw_text : row.enriched_text ?? row.raw_text)?.trim();
    const inferredSpans = new Set<string>();
    const suggestions = row.metadata?.name_inference_review;
    if (primaryText && Array.isArray(suggestions) && row.nhl_filter_status !== "rejected_non_nhl") {
      for (const suggestion of suggestions) {
        if (!suggestion || typeof suggestion !== "object") continue;
        const { rawName, start, end, teamId, reason, candidatePlayerIds } = suggestion;
        if (typeof rawName !== "string" || !rawName.trim() || typeof reason !== "string" || !reason.trim()
          || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > primaryText.length
          || primaryText.slice(start, end) !== rawName || (teamId !== null && !(Number.isSafeInteger(teamId) && teamId > 0))
          || !Array.isArray(candidatePlayerIds) || !candidatePlayerIds.every(id => Number.isSafeInteger(id) && id > 0)) continue;
        const normalizedName = normalizePlayerNameAlias(rawName);
        if (!normalizedName) continue;
        const primaryTweetId = usesQuote ? row.quoted_tweet_id : row.tweet_id;
        const recordedTeam = row.status === "observed" && row.nhl_filter_status === "accepted" && row.team_id === teamId
          && reason !== "beat_only" && reason !== "conflicting_context" ? row.team_id : null;
        // The same original mention keeps its review receipt when a later pass changes the proposed team.
        const nameKey = buildUnresolvedPlayerNameDedupeKey({ source: row.source, tweetId: primaryTweetId ?? row.capture_key, teamId: null, normalizedName });
        const dedupeKey = `${nameKey}:name-inference:${start}:${end}`;
        inferredSpans.add(`${start}:${end}`);
        pending.set(dedupeKey, {
          dedupe_key: dedupeKey, source: row.source, source_url: usesQuote ? row.quoted_tweet_url ?? row.source_url : row.source_url, tweet_id: row.tweet_id,
          raw_name: rawName, normalized_name: normalizedName, team_id: recordedTeam, team_abbreviation: recordedTeam == null ? null : row.team_abbreviation,
          context_text: primaryText, status: "pending", updated_at: new Date().toISOString(),
          metadata: { occurrenceOnly: true, reason, reviewKind: reason, suggestedTeamId: teamId, evidence: { start, end, text: rawName, origin: "parser" },
            candidates: [...new Set(candidatePlayerIds)], sourcePublishedAt: row.metadata?.name_inference_published_at ?? null,
            captureKey: row.capture_key, quotedTweetId: row.quoted_tweet_id, primaryTweetId, sourceGroup: row.source_group ?? null,
            sourceKey: row.source_key ?? row.source, sourceAccount: row.source_account ?? null, classification: row.classification },
        });
      }
    }
    if (row.status !== "observed" || row.nhl_filter_status !== "accepted" || !row.team_id) continue;

    const addName = (
      rawName: string | null | undefined,
      reason: string,
      metadata: Record<string, unknown> = {},
    ) => {
      if (!isReviewablePlayerName(rawName) && !(metadata.evidence && /^[A-Z]{2,6}$/.test(rawName ?? ""))) return;
      const trimmedName = rawName?.trim();
      if (!trimmedName) return;
      const occurrence = getAliasReviewOccurrence({ raw_name: trimmedName, context_text: contextText, team_id: row.team_id, metadata: { reason, ...metadata } });
      const reviewName = occurrence?.text ?? trimmedName;
      const evidence = occurrence ? { start: occurrence.start, end: occurrence.end, text: occurrence.text, origin: occurrence.basis === "offset" ? "parser" : occurrence.basis } : metadata.evidence as { start: number; end: number; text?: string } | undefined;
      if (evidence && contextText?.trim() === primaryText) {
        const padding = contextText!.length - contextText!.trimStart().length;
        if (inferredSpans.has(`${evidence.start - padding}:${evidence.end - padding}`)) return;
      }
      const normalizedName = normalizePlayerNameAlias(reviewName);
      if (!normalizedName) return;
      const nameKey = buildUnresolvedPlayerNameDedupeKey({
        source: row.source,
        tweetId: row.tweet_id,
        teamId: row.team_id,
        normalizedName,
      });
      const dedupeKey = evidence && Number.isSafeInteger(evidence.start) && Number.isSafeInteger(evidence.end)
        ? `${nameKey}:occurrence:${evidence.start}:${evidence.end}` : nameKey;
      pending.set(dedupeKey, {
        dedupe_key: dedupeKey,
        source: row.source,
        source_url: row.source_url,
        tweet_id: row.tweet_id,
        raw_name: reviewName,
        normalized_name: normalizedName,
        team_id: row.team_id,
        team_abbreviation: row.team_abbreviation,
        context_text: contextText,
        status: "pending",
        metadata: {
          reason,
          parserReason: reason,
          captureKey: row.capture_key,
          classification: row.classification,
          quotedTweetId: row.quoted_tweet_id,
          sourceGroup: row.source_group ?? null,
          sourceKey: row.source_key ?? row.source,
          sourceAccount:
            row.source_account ??
            (row.source === "lines_ccc" ? "CcCMiddleton" : null),
          ...metadata,
          ...(evidence ? { evidence } : {}),
        },
        updated_at: new Date().toISOString(),
      });
    };

    const interpretation = row.metadata?.interpretation as TweetInterpretation | undefined;
    if (interpretation) {
      const proofs = row.metadata?.resolvedNameReviewFragments;
      const roster = Array.isArray(proofs) && proofs.length && interpretation.identityContext?.basis === "publication_roster"
        ? readTweetNewsRosterEvidence({ metadata: row.metadata ?? null, enriched_text: row.enriched_text, raw_text: row.raw_text,
          quoted_text: row.quoted_enriched_text ?? row.quoted_raw_text, parser_filter_status: row.nhl_filter_status }) : null;
      const verified = roster?.publishedAt && roster.source === (usesQuote ? "quoted" : "wrapper")
        && roster.publishedAt === interpretation.identityContext?.sourcePublishedAt && roster.text === primaryText && Array.isArray(proofs);
      for (const issue of interpretation.unresolved) {
        if (issue.situation === "goalie" && issue.goalieStarterHold === "conflict") continue;
        if (verified && issue.reason === "invalid_extraction" && issue.situation === "es_forward"
          && issue.candidates?.length === 2 && primaryText!.slice(issue.start, issue.end) === issue.text
          && proofs.some(proof => proof?.publishedAt === roster.publishedAt && proof?.teamId === row.team_id
            && proof.start === issue.start && proof.end === issue.end && proof.text === issue.text
            && Array.isArray(proof.playerIds) && proof.playerIds.length === 2
            && proof.playerIds[0] === issue.candidates?.[0] && proof.playerIds[1] === issue.candidates?.[1])) continue;
        if (verified && issue.reason === "invalid_extraction" && issue.situation === "es_defense"
          && issue.candidates?.length === 1 && primaryText!.slice(issue.start, issue.end) === issue.text
          && proofs.some(proof => proof?.situation === "es_defense" && proof.publishedAt === roster.publishedAt
            && proof.teamId === row.team_id && proof.start === issue.start && proof.end === issue.end && proof.text === issue.text
            && Array.isArray(proof.playerIds) && proof.playerIds.length === 1 && proof.playerIds[0] === issue.candidates?.[0]
            && roster.players.some(player => player.id === proof.playerIds[0] && player.team_id === row.team_id && player.position === "D"))) continue;
        if (verified && issue.reason === "missing_player" && issue.situation === "goalie" && !issue.candidates?.length
          && primaryText!.slice(issue.start, issue.end) === issue.text
          && proofs.some(proof => proof?.publishedAt === roster.publishedAt && proof?.teamId === row.team_id
            && proof.start === issue.start && proof.end === issue.end && proof.text === issue.text
            && Array.isArray(proof.playerIds) && proof.playerIds.length === 1
            && roster.players.some(player => player.id === proof.playerIds[0] && player.team_id === row.team_id && player.position === "G")
            && interpretation.events?.some(event => event.kind === "goalie" && event.state === "confirmed" && event.goalieRole === "starter"
              && event.modality === "affirmative" && !event.observation && !event.reviewReason
              && event.playerId === proof.playerIds[0] && event.teamId === row.team_id && event.times?.observation === roster.publishedAt
              && event.evidence.start === issue.start && event.evidence.end === issue.end && event.evidence.text === issue.text))) continue;
        addName(issue.text, issue.reason, { evidence: { start: issue.start, end: issue.end, text: issue.text }, sourcePublishedAt: interpretation.identityContext?.sourcePublishedAt ?? null, sourceOrdinal: issue.number ?? null, situation: issue.situation ?? null, candidates: issue.candidates ?? [], reviewKind: issue.reason === "ambiguous" ? "ambiguous_identity" : issue.reason === "invalid_extraction" ? "invalid_extraction" : "missing_membership" });
      }
      continue;
    }

    for (const rawName of row.unmatched_names ?? []) {
      for (const expanded of expandNameWithContextAliases({
        rawName,
        contextText,
      })) {
        addName(expanded.rawName, "unmatched_names", {
          contextAlias: expanded.contextAlias,
          ...("evidence" in expanded ? { evidence: expanded.evidence } : {}),
        });
      }
    }

    const groupedNames = [
      {
        names: row.line_1_player_names,
        ids: row.line_1_player_ids,
        reason: "line_1_null_id",
      },
      {
        names: row.line_2_player_names,
        ids: row.line_2_player_ids,
        reason: "line_2_null_id",
      },
      {
        names: row.line_3_player_names,
        ids: row.line_3_player_ids,
        reason: "line_3_null_id",
      },
      {
        names: row.line_4_player_names,
        ids: row.line_4_player_ids,
        reason: "line_4_null_id",
      },
      {
        names: row.pair_1_player_names,
        ids: row.pair_1_player_ids,
        reason: "pair_1_null_id",
      },
      {
        names: row.pair_2_player_names,
        ids: row.pair_2_player_ids,
        reason: "pair_2_null_id",
      },
      {
        names: row.pair_3_player_names,
        ids: row.pair_3_player_ids,
        reason: "pair_3_null_id",
      },
      {
        names: row.scratches_player_names,
        ids: row.scratches_player_ids,
        reason: "scratches_null_id",
      },
      {
        names: row.injured_player_names,
        ids: row.injured_player_ids,
        reason: "injuries_null_id",
      },
    ];

    for (const group of groupedNames) {
      group.names?.forEach((name, index) => {
        if (group.ids?.[index] == null) {
          addName(name, group.reason, {
            contextAlias: name,
          });
        }
      });
    }

    if (row.goalie_1_name && row.goalie_1_player_id == null) {
      addName(row.goalie_1_name, "goalie_1_null_id", {
        contextAlias: row.goalie_1_name,
      });
    }
    if (row.goalie_2_name && row.goalie_2_player_id == null) {
      addName(row.goalie_2_name, "goalie_2_null_id", {
        contextAlias: row.goalie_2_name,
      });
    }
  }

  return Array.from(pending.values());
}

export async function persistUnresolvedPlayerNames(args: {
  supabase: any;
  rows: LineSourceRowForUnresolvedNameReview[];
}): Promise<number> {
  const unresolvedRows = collectUnresolvedNamesFromLineRows(args.rows);
  if (unresolvedRows.length === 0) return 0;

  const { data, error } = await args.supabase
    .from("lineup_unresolved_player_names" as any)
    .upsert(unresolvedRows as any, {
      onConflict: "dedupe_key",
      ignoreDuplicates: true,
    }).select("id");

  if (error) throw error;
  return data?.length ?? 0;
}

export async function sendPlayerAliasReviewEmailForQueuedNames(args: {
  req: { headers?: Record<string, string | string[] | undefined> };
  unresolvedNamesQueued: number;
}): Promise<PlayerAliasReviewEmailResult> {
  if (args.unresolvedNamesQueued <= 0) {
    return {
      skipped: true,
      reason: "no_unresolved_names",
    };
  }
  if (process.env.NODE_ENV === "test") {
    return {
      skipped: true,
      reason: "test_environment",
    };
  }
  if (!process.env.CRON_SECRET) {
    return {
      skipped: true,
      reason: "missing_cron_secret",
    };
  }

  try {
    const response = await fetch(
      `${resolveRequestBaseUrl(args.req)}/api/v1/db/send-player-name-alias-review`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.CRON_SECRET}`,
        },
      },
    );
    let message: string | undefined;
    try {
      const body = await response.json();
      message =
        typeof body?.message === "string" ? body.message : response.statusText;
    } catch {
      message = await response.text();
    }

    return {
      skipped: false,
      success: response.ok,
      status: response.status,
      message,
    };
  } catch (error) {
    return {
      skipped: false,
      success: false,
      status: null,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Both processors must use publication time, never their requested date, as evidence. */
export function reviewTweetApplicability(candidates: ParsedLinesCccSource[], requestedDate: string, gameIdByTeamId?: Map<number, number>) {
  for (const candidate of candidates) {
    if (candidate.nhlFilterStatus !== "accepted") continue;
    const posted = moment(candidate.tweetPostedAt ?? "", moment.ISO_8601, true);
    const text = getPrimaryTextForSource(candidate);
    const gameTeams = candidate.gameId && gameIdByTeamId ? [...gameIdByTeamId].filter(([, id]) => id === candidate.gameId).map(([id]) => id) : undefined;
    const exit = candidate.team && injuryExitConflict(text, requestedDate, candidate.team.id, gameTeams);
    if (exit) {
      if (exit === "assigned_team_named_as_opponent") candidate.team = null;
      candidate.gameId = null;
      candidate.nhlFilterStatus = "rejected_ambiguous";
      candidate.nhlFilterReason = exit;
      continue;
    }
    const sourceDate = posted.tz("America/New_York").format("YYYY-MM-DD");
    const scope = lineReportTimeScope(text);
    const reason = !posted.isValid() ? "unknown_report_date"
      : sourceDate !== requestedDate ? "report_date_mismatch"
      : scope ? "relative_game_date_requires_review" : null;
    const interpretation = (candidate.metadata?.temporalReview as { interpretation?: TweetInterpretation } | undefined)?.interpretation
      ?? candidate.metadata?.interpretation as TweetInterpretation | undefined;
    let starts: ReturnType<typeof reportedGoalieStarts> = [];
    if (!scope?.historical && interpretation?.events?.some(event => event.kind === "goalie")) {
      const attribution = tweetClaimAttribution(candidate);
      starts = reportedGoalieStarts(text, interpretation, verifiedGoaliePostTime(attribution.originalUrl, attribution.originalPublishedAt), candidate.team?.id);
    }
    if (!scope && !reason && starts.length && interpretation) {
      candidate.metadata = { ...candidate.metadata, interpretation: { ...interpretation, version: goalieDateRevision(interpretation.version), reportedGoalieDates: starts } };
    }
    if (scope) {
      if (interpretation) {
        const selected = scope.select(interpretation);
        if (starts.length) {
          selected.version = goalieDateRevision(interpretation.version);
          selected.reportedGoalieDates = starts;
        }
        const { units, events = [], unresolved } = selected;
        if (scope.historical || units.length || events.length || starts.length) {
          // Keep a previously admitted starter only when that very claim survives date selection.
          const goalieStates: RowGoalieState[] = Array.isArray(candidate.metadata?.goalieStates) ? candidate.metadata.goalieStates : [];
          const starters = goalieStates.filter(state => state?.stored && state.source === "event" && state.role === "starter"
            && state.state === "confirmed" && !state.observation && candidate.team && candidate.gameId
            && events.some(event => event.kind === "goalie" && event.teamId === candidate.team?.id && event.playerId === state.playerId
              && event.state === "confirmed" && event.goalieRole === "starter" && !event.observation && !event.reviewReason)
            && !events.some(event => event.kind === "goalie" && event.playerId === state.playerId
              && (event.state === "ruled_out" || event.goalieRole === "backup")));
          const admitted = starters.length === 1 ? starters : [];
          candidate.metadata = { ...candidate.metadata,
            temporalReview: { reason, applicationDate: posted.format("YYYY-MM-DD"), interpretation },
            interpretation: selected,
            goalieStates: admitted,
            powerPlayUnits: units.filter((unit) => unit.situation === "pp" && unit.complete).map((unit) => unit.players.map((player) => player.name)),
            powerPlayUnitLabels: units.filter((unit) => unit.situation === "pp" && unit.complete).map((unit) => unit.explicitNumber && unit.number === 1 ? "pp1" : unit.explicitNumber && unit.number === 2 ? "pp2" : null),
          };
          const names = (situation: string) => units.filter((unit) => unit.situation === situation).map((unit) => unit.players.map((player) => player.name));
          const orderedNames = (situation: string) => {
            const rows: string[][] = [];
            for (const unit of units.filter((unit) => unit.situation === situation)) rows[(unit.number ?? rows.length + 1) - 1] = unit.players.map((player) => player.name);
            return rows;
          };
          candidate.forwards = orderedNames("es_forward");
          candidate.defensePairs = orderedNames("es_defense");
          // Ordered listings, including pipe pairs, are display evidence only on this mixed-date path.
          candidate.goalies = admitted.map(state => state.name);
          const assigned = [...units.flatMap(unit => unit.players), ...events.map(event => ({ playerId: event.playerId, name: event.playerName }))];
          candidate.matchedPlayerIds = [...new Set(assigned.map(player => player.playerId))];
          candidate.matchedNames = [...new Set(assigned.map(player => player.name))];
          candidate.unmatchedNames = unresolved.map(span => span.text);
          candidate.scratches = names("scratch").flat();
          candidate.injuries = names("injury").flat();
          if (reason === "relative_game_date_requires_review" && starts.length && !units.length && !events.length) {
            candidate.gameId = null;
            candidate.nhlFilterReason = "source_dated_goalie_report";
            continue;
          }
          if (reason === "relative_game_date_requires_review" && (units.length || events.length)) {
            candidate.nhlFilterReason = "independent_current_claims_with_temporal_review";
            continue;
          }
        }
      }
    }
    if (scope?.historical && !candidate.metadata?.interpretation) {
      // The legacy parser has no offsets to distinguish the two games.
      candidate.forwards = [];
      candidate.defensePairs = [];
      candidate.goalies = [];
      candidate.scratches = [];
      candidate.injuries = [];
      candidate.matchedPlayerIds = [];
      candidate.matchedNames = [];
      candidate.unmatchedNames = [];
      candidate.metadata = { ...candidate.metadata, powerPlayUnits: [], powerPlayUnitLabels: [], goalieStates: [] };
    }
    if (reason) {
      candidate.gameId = null;
      candidate.nhlFilterStatus = "rejected_ambiguous";
      candidate.nhlFilterReason = reason;
    }
  }
}
