import { injuryAvailability } from "../sources/tweetPlayerEvents";
import { completeEvenStrengthUnits, tweetPipelineFlags, type TweetInterpretation } from "lib/sources/tweetInterpretation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { starterBoardFlags } from "lib/projections/starterBoardFlags";

import { PLAYER_FORECAST_DEBOUNCE_MS } from "./contracts";
import { buildNextTenGameScopes, parsePlayerForecastGameStart } from "./schedule";
import { readForecastSchedule } from "./scopeReads";

export type ForecastLineSourceRow = {
  capture_key: string;
  source_group: string;
  source_key: string;
  source_account: string | null;
  source_url: string | null;
  quoted_tweet_id?: string | null;
  quoted_tweet_url?: string | null;
  quoted_author_handle?: string | null;
  primary_text_source?: string | null;
  quoted_enriched_text?: string | null;
  quoted_raw_text?: string | null;
  raw_text: string | null;
  enriched_text: string | null;
  classification: string | null;
  game_id: number | null;
  team_id: number | null;
  status: string;
  nhl_filter_status: string;
  observed_at: string;
  tweet_posted_at: string | null;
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
  goalie_1_player_id: number | null;
  goalie_1_name: string | null;
  goalie_2_player_id: number | null;
  goalie_2_name: string | null;
  scratches_player_ids: Array<number | null> | null;
  scratches_player_names: string[] | null;
  injured_player_ids: Array<number | null> | null;
  injured_player_names: string[] | null;
  metadata?: Record<string, unknown> | null;
};

type CaptureSummary = CaptureSkips & {
  goalieObservations: number;
  lineupSnapshots: number;
  lineupAssignments: number;
  conflicts: number;
  jobsQueued: number;
};

function isDuplicate(error: { code?: string } | null): boolean {
  return error?.code === "23505";
}

// PostgREST returns plain errors. The processor persists Error.message, so keep the join keys there.
function throwCaptureWriteError(error: { code?: string; message?: string }, row: ForecastLineSourceRow,
  stage: "capture_starter_board_goalies" | "insert_goalie_observation" | "capture_starter_board_lineup" | "insert_lineup_snapshot",
  goalies?: Array<{ player_id: number | null; raw_player_name: string | null }>): never {
  const constraint = goalies ? "player_forecast_goalie_start_observatio_source_capture_key_fkey"
    : "player_forecast_lineup_snapshots_source_capture_key_fkey";
  if (error.code !== "23503" || !error.message?.includes(`foreign key constraint "${constraint}"`)) throw error;

  const baseKey = { source_capture_key: row.capture_key, team_id: row.team_id };
  const keys = goalies ? goalies.map(goalie => ({
    ...baseKey, player_id: goalie.player_id ?? 0, raw_player_name: goalie.raw_player_name ?? "",
  })) : [baseKey];
  const receipt = { stage, constraint, parent: { table: "line_source_snapshots", capture_key: row.capture_key },
    childTable: goalies ? "player_forecast_goalie_start_observations" : "player_forecast_lineup_snapshots",
    gameId: row.game_id, teamId: row.team_id,
    ...(keys.length === 1 ? { childKey: keys[0] } : { attemptedChildKeys: keys }),
  };
  throw Object.assign(new Error(`Forecast source capture FK 23503 ${JSON.stringify(receipt)}`), { code: error.code, constraint });
}

function validDate(value: string | null | undefined): string {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
}

const GOALIE_CAPTURE_STATUSES = ["confirmed", "likely", "projected", "unconfirmed", "ruled_out"];

/**
 * The capture status of a reading's goalie event. A warmup-only reading (the goalie led the team out, or the lead could
 * not be read) says nothing about who starts: its parser state, "observed" or "unknown", is outside the capture's status
 * set, so it is captured as unconfirmed and never as likely or confirmed (TJ #279). The parser state and its provenance
 * stay as read in the observation's metadata.interpretation.events; every other state passes through unchanged.
 */
function goalieCaptureStatus(event: { state?: string; observation?: string } | undefined, fallback: string): string {
  if (!event?.state) return fallback;
  if (event.observation === "warmup" && (event.state === "observed" || event.state === "unknown")) return "unconfirmed";
  return event.state;
}

/**
 * capture_starter_board_goalies rejects a whole capture with one message. Name which of its checks the inputs fail,
 * so a failed event says why without its text. Only `watermark_in_future` can clear on a retry of identical inputs; it
 * is judged on this server's clock, while the RPC uses the database clock.
 */
function goalieCaptureRejection(error: { code?: string; message?: string }, captureKey: string | null, observations: Array<{
  game_id: number | null; team_id: number | null; player_id: number | null; raw_player_name: string | null; observation_status: string;
  source_capture_key: string | null; source_account: string | null; source_key: string | null; observed_at: string; available_at: string;
  accepted: boolean;
}>) {
  const first = observations[0]!;
  const reasons = new Set<string>();
  for (const item of observations) {
    if (item.game_id !== first.game_id || item.team_id !== first.team_id || item.source_capture_key !== first.source_capture_key
      || item.available_at !== first.available_at || item.observed_at !== first.observed_at
      || item.source_account !== first.source_account || item.source_key !== first.source_key) reasons.add("mixed_members");
    if (item.accepted !== true) reasons.add("not_accepted");
    const available = Date.parse(item.available_at), observed = Date.parse(item.observed_at);
    if (!Number.isFinite(available) || !Number.isFinite(observed)) reasons.add("missing_timestamps");
    else {
      if (available < observed) reasons.add("watermark_before_observed");
      if (available > Date.now()) reasons.add("watermark_in_future");
    }
    if (!GOALIE_CAPTURE_STATUSES.includes(item.observation_status)) {
      reasons.add(`observation_status_invalid:${/^[a-z_]{1,32}$/.test(String(item.observation_status)) ? item.observation_status : "other"}`);
    }
    if (item.player_id == null && !item.raw_player_name?.trim()) reasons.add("missing_goalie_identity");
  }
  const reason = reasons.size ? [...reasons].join(",") : "unclassified";
  return Object.assign(new Error(`Goalie capture rejected (${reason}) for ${captureKey}: Invalid or mixed goalie capture`), {
    code: error.code, reason, retryable: reason === "watermark_in_future" });
}

function availableAt(row: ForecastLineSourceRow): string {
  const observed = validDate(row.observed_at);
  const posted = row.tweet_posted_at ? validDate(row.tweet_posted_at) : observed;
  return Date.parse(observed) >= Date.parse(posted) ? observed : posted;
}

function sourceTiming(row: ForecastLineSourceRow) {
  const known = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  const usesQuote = row.primary_text_source === "quoted_oembed";
  const sourceUrl = usesQuote ? row.quoted_tweet_url : row.source_url;
  const tweetId = (usesQuote ? row.quoted_tweet_id : null) ?? sourceUrl?.match(/\/status(?:es)?\/(\d+)/i)?.[1];
  return { sourcePublishedAt: known(row.tweet_posted_at), receivedAt: known(row.observed_at),
    sourceReference: tweetId ? `tweet:${tweetId}` : sourceUrl || null };
}

function primaryReportText(row: ForecastLineSourceRow): string | null {
  return row.primary_text_source === "quoted_oembed"
    ? row.quoted_enriched_text ?? row.quoted_raw_text ?? null
    : row.enriched_text ?? row.raw_text;
}

export function goalieObservationStatus(
  text: string | null | undefined,
): "confirmed" | "likely" | "projected" | "unconfirmed" | "ruled_out" {
  const normalized = String(text ?? "").toLowerCase();
  if (/\b(could|might|may|if|not confirmed|didn.t confirm|not ruled out)\b/.test(normalized)) return "projected";
  if (/\b(ruled out|will not start|not starting)\b/.test(normalized)) return "ruled_out";
  if (/\b(confirmed|will start|gets the start|starting tonight|starts tonight)\b/.test(normalized)) {
    return "confirmed";
  }
  if (/\b(likely|probable)\b/.test(normalized)) return "likely";
  if (/\b(projected|expected)\b/.test(normalized)) return "projected";
  return "unconfirmed";
}

export function injuryObservationStatus(text: string | null | undefined): "observed" | "confirmed" | "ruled_out" {
  const availability = injuryAvailability(String(text ?? ""));
  return availability === "out" ? "ruled_out" : availability === "available" ? "confirmed" : "observed";
}

export function assignmentsFor(row: ForecastLineSourceRow) {
  const result: Array<{
    player_id: number | null;
    raw_player_name: string | null;
    unit_type: string;
    unit_number: number | null;
    slot_number: number | null;
    assignment_status: string;
  }> = [];
  const addGroup = (
    ids: Array<number | null> | null,
    names: string[] | null,
    unitType: string,
    unitNumber: number | null,
    status = "observed",
  ) => {
    const length = Math.max(ids?.length ?? 0, names?.length ?? 0);
    for (let index = 0; index < length; index += 1) {
      const playerId = ids?.[index] ?? null;
      const rawName = names?.[index]?.trim() || null;
      if (playerId == null && !rawName) continue;
      result.push({
        player_id: Number.isFinite(playerId) ? Number(playerId) : null,
        raw_player_name: rawName,
        unit_type: unitType,
        unit_number: unitNumber,
        slot_number: index + 1,
        assignment_status: status,
      });
    }
  };

  const interpretation = row.metadata?.interpretation as TweetInterpretation | undefined;
  if (interpretation) {
    if (interpretation.context !== "game") return result;
    const complete = interpretation.units.filter((unit) => unit.complete && !unit.group);
    const es = completeEvenStrengthUnits(interpretation);
    if (es.length) {
      for (const unit of es) addGroup(unit.players.map((player) => player.playerId), unit.players.map((player) => player.name), unit.situation === "es_forward" ? "forward_line" : "defense_pair", unit.number);
    }
    for (const situation of ["pp", "pk"] as const) {
      const units = complete.filter((unit) => unit.situation === situation);
      if (units.length === 2 && units.some((unit) => unit.number === 1) && units.some((unit) => unit.number === 2)) {
        for (const unit of units) addGroup(unit.players.map((player) => player.playerId), unit.players.map((player) => player.name), situation === "pp" ? "power_play" : "penalty_kill", unit.number);
      }
    }
    for (const event of interpretation.events ?? []) {
      if (event.teamId != null && event.teamId !== row.team_id) continue;
      if (event.kind === "injury" && event.availability !== "available") addGroup([event.playerId], [event.playerName], "injury", null, event.availability === "out" ? "ruled_out" : "observed");
      if (event.kind === "goalie" && event.state !== "ruled_out") {
        addGroup([event.playerId], [event.playerName], "goalie_order", null, event.state === "confirmed" ? "confirmed" : "observed");
        result[result.length - 1]!.slot_number = event.goalieRole === "backup" ? 2 : 1;
      }
    }
    // Separate evidence spans can support the same assignment; retain those claims in interpretation.
    // Include status in the identity so conflicting claims are not silently resolved by deduplication.
    return [...new Map(result.map((assignment) => [JSON.stringify(assignment), assignment])).values()];
  }

  [1, 2, 3, 4].forEach((line) =>
    addGroup(
      row[`line_${line}_player_ids` as keyof ForecastLineSourceRow] as Array<number | null> | null,
      row[`line_${line}_player_names` as keyof ForecastLineSourceRow] as string[] | null,
      "forward_line",
      line,
    ),
  );
  [1, 2, 3].forEach((pair) =>
    addGroup(
      row[`pair_${pair}_player_ids` as keyof ForecastLineSourceRow] as Array<number | null> | null,
      row[`pair_${pair}_player_names` as keyof ForecastLineSourceRow] as string[] | null,
      "defense_pair",
      pair,
    ),
  );
  // The parser preserves PP units independently of forward lines/defense pairs.
  const ppIds = row.metadata?.powerPlayUnitPlayerIds;
  const ppNames = row.metadata?.powerPlayUnits;
  const ppLabels = row.metadata?.powerPlayUnitLabels;
  if (Array.isArray(ppIds) && Array.isArray(ppNames)) {
    ppIds.forEach((ids, index) => {
      const label = Array.isArray(ppLabels) ? ppLabels[index] : null;
      const unit = label === "pp1" ? 1 : label === "pp2" ? 2 : null;
      if (unit != null && Array.isArray(ids) && Array.isArray(ppNames[index])) {
        addGroup(ids, ppNames[index], "power_play", unit);
      }
    });
  }
  addGroup(
    [row.goalie_1_player_id, row.goalie_2_player_id],
    [row.goalie_1_name ?? "", row.goalie_2_name ?? ""],
    "goalie_order",
    null,
  );
  addGroup(row.scratches_player_ids, row.scratches_player_names, "scratch", null, "ruled_out");
  // Ambiguous multi-player reports cannot safely attach one sentence's status
  // to every mentioned player. Mere injury mentions are not exclusions.
  const injuryCount = Math.max(row.injured_player_ids?.length ?? 0, row.injured_player_names?.length ?? 0);
  addGroup(row.injured_player_ids, row.injured_player_names, "injury", null,
    injuryCount === 1 ? injuryObservationStatus(primaryReportText(row)) : "observed");
  return result;
}

async function recordGoalieConflict(args: {
  supabase: SupabaseClient<any>;
  row: ForecastLineSourceRow;
  currentObservationId: string;
  currentPlayerId: number | null;
  watermark: string;
}): Promise<boolean> {
  if (args.currentPlayerId == null) return false;
  const { data: observations, error } = await args.supabase
    .from("player_forecast_goalie_start_observations")
    .select("id,player_id,available_at,observed_at,source_account,source_key")
    .eq("game_id", args.row.game_id!)
    .eq("team_id", args.row.team_id!)
    .eq("accepted", true)
    .eq("observation_status", "confirmed")
    .neq("player_id", args.currentPlayerId)
    .order("available_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  // A reporter correcting their own earlier starter assertion is supersession,
  // not independent conflicting confirmation. Retain both immutable records.
  const reporter = args.row.source_account || args.row.source_key;
  const currentPublished = Date.parse(args.row.tweet_posted_at || args.watermark);
  const prior = observations?.find((item) => !(
    reporter && (item.source_account || item.source_key) === reporter &&
    Date.parse(item.observed_at) <= currentPublished
  ));
  if (!prior?.id || prior.player_id == null) return false;

  const conflictKey = `goalie:${args.row.game_id}:${args.row.team_id}`;
  const { data: latest, error: latestError } = await args.supabase
    .from("player_forecast_observation_conflicts")
    .select("conflict_version,source_high_watermark")
    .eq("conflict_key", conflictKey)
    .order("conflict_version", { ascending: false })
    .limit(1);
  if (latestError) throw latestError;
  if (latest?.[0]?.source_high_watermark === args.watermark) return false;

  const { data: conflict, error: conflictError } = await args.supabase
    .from("player_forecast_observation_conflicts")
    .insert({
      conflict_key: conflictKey,
      conflict_version: Number(latest?.[0]?.conflict_version ?? 0) + 1,
      conflict_type: "goalie_start",
      game_id: args.row.game_id,
      team_id: args.row.team_id,
      player_id: args.currentPlayerId,
      detected_at: new Date().toISOString(),
      source_high_watermark: args.watermark,
      summary: `Conflicting confirmed goalie observations for game ${args.row.game_id}, team ${args.row.team_id}.`,
      metadata: { needsReview: true },
    })
    .select("id")
    .single();
  if (conflictError) {
    if (isDuplicate(conflictError)) return false;
    throw conflictError;
  }
  const { error: memberError } = await args.supabase
    .from("player_forecast_conflict_members")
    .insert([
      {
        conflict_id: conflict.id,
        observation_type: "goalie_start",
        observation_id: prior.id,
        position: 1,
      },
      {
        conflict_id: conflict.id,
        observation_type: "goalie_start",
        observation_id: args.currentObservationId,
        position: 2,
      },
    ]);
  if (memberError) throw memberError;
  return true;
}

async function enqueueGameScope(args: {
  supabase: SupabaseClient<any>;
  row: ForecastLineSourceRow;
  watermark: string;
}): Promise<void> {
  const notBefore = new Date(Date.parse(args.watermark) + PLAYER_FORECAST_DEBOUNCE_MS).toISOString();
  const { error } = await args.supabase.rpc("enqueue_player_forecast_job", {
    p_scope_key: `game:${args.row.game_id}:team:${args.row.team_id}`,
    p_game_id: args.row.game_id,
    p_team_id: args.row.team_id,
    p_team_game_horizon: null,
    p_reason: `source:${args.row.source_key}:${args.row.classification ?? "other"}`,
    p_observed_at: args.watermark,
    p_not_before: notBefore,
    p_metadata: { sourceCaptureKey: args.row.capture_key },
  } as never);
  if (error) throw error;
}

async function enqueueTeamHorizon(args: {
  supabase: SupabaseClient<any>;
  row: ForecastLineSourceRow;
  watermark: string;
}): Promise<number> {
  const now = new Date(args.watermark);
  const games = await readForecastSchedule({ db: args.supabase, now, teamId: args.row.team_id!, mode: "next_ten_team_games" });
  const scopes = buildNextTenGameScopes({
    games,
    now,
    teamId: args.row.team_id!,
  });
  const notBefore = new Date(now.getTime() + PLAYER_FORECAST_DEBOUNCE_MS).toISOString();
  for (const scope of scopes) {
    const { error: queueError } = await args.supabase.rpc("enqueue_player_forecast_job", {
      p_scope_key: scope.scopeKey,
      p_game_id: scope.gameId,
      p_team_id: scope.teamId,
      p_team_game_horizon: scope.teamGameHorizon,
      p_reason: `source:${args.row.source_key}:injury`,
      p_observed_at: args.watermark,
      p_not_before: notBefore,
      p_metadata: { sourceCaptureKey: args.row.capture_key, teamWide: true },
    } as never);
    if (queueError) throw queueError;
  }
  return scopes.length;
}

/** Rows left out of the forecast evidence, by reason. */
export type CaptureSkips = { skippedAfterStart: number; skippedUnknownStart: number };

/**
 * Admits only rows that cannot pass for pregame evidence nobody had. A capture is dated by receipt (available_at), so a
 * row that reached us before the start but is only being stored after it is left out; so is one whose game has no
 * readable start, because nothing shows it is pregame. They are left out rather than labelled: metadata is part of the
 * capture RPC's identical-retry check, so a label would make a repeat of a stored capture fail. A report received at or
 * after the start says so itself. Ask right before each row's write: an earlier row's writes can run past the start.
 */
async function pregameGuard(supabase: SupabaseClient<any>, rows: ForecastLineSourceRow[], skips: CaptureSkips): Promise<(row: ForecastLineSourceRow) => boolean> {
  const gameIds = [...new Set(rows.map((row) => row.game_id!))];
  if (!gameIds.length) return () => true;
  const { data, error } = await supabase.from("games").select("id,date,startTime").in("id", gameIds);
  if (error) throw error;
  const starts = new Map((data ?? []).map((game: any) => [Number(game.id), Date.parse(parsePlayerForecastGameStart(game.startTime, game.date) ?? "")]));
  return (row) => {
    const start = starts.get(Number(row.game_id)) ?? NaN;
    const reason = !Number.isFinite(start) ? "skippedUnknownStart" as const
      : Date.now() >= start && Date.parse(availableAt(row)) < start ? "skippedAfterStart" as const : null;
    if (!reason) return true;
    skips[reason] += 1;
    console.warn("forecast capture skipped", JSON.stringify({ reason, gameId: row.game_id, teamId: row.team_id, captureKey: row.capture_key }));
    return false;
  };
}

export async function capturePlayerForecastSourceRows(args: {
  supabase: SupabaseClient<any>;
  rows: ForecastLineSourceRow[];
  parserVersion?: string;
}): Promise<CaptureSummary> {
  const summary: CaptureSummary = {
    goalieObservations: 0,
    lineupSnapshots: 0,
    lineupAssignments: 0,
    conflicts: 0,
    jobsQueued: 0,
    skippedAfterStart: 0,
    skippedUnknownStart: 0,
  };

  const eligible = args.rows.filter((row) => row.status === "observed" && row.nhl_filter_status === "accepted"
    && row.game_id != null && row.team_id != null);
  const admit = await pregameGuard(args.supabase, eligible, summary);
  for (const sourceRow of eligible) {
    if (!admit(sourceRow)) continue;
    const usesQuote = sourceRow.primary_text_source === "quoted_oembed";
    const quoteAuthor = sourceRow.quoted_author_handle?.replace(/^@/, "");
    const row = usesQuote ? { ...sourceRow,
      source_account: quoteAuthor && /^[A-Za-z0-9_]{1,15}$/.test(quoteAuthor) ? quoteAuthor.toLowerCase() : sourceRow.source_account,
      source_url: sourceRow.quoted_tweet_url ?? sourceRow.source_url,
      metadata: { ...sourceRow.metadata, relaySourceAccount: sourceRow.source_account, relaySourceUrl: sourceRow.source_url,
        originalAuthorKnown: Boolean(quoteAuthor && /^[A-Za-z0-9_]{1,15}$/.test(quoteAuthor)) },
    } : sourceRow;
    if (
      row.status !== "observed" ||
      row.nhl_filter_status !== "accepted" ||
      row.game_id == null ||
      row.team_id == null
    ) continue;

    const interpretation = row.metadata?.interpretation as TweetInterpretation | undefined;
    if (interpretation && !tweetPipelineFlags().publishing) continue;
    const parserVersion = args.parserVersion ?? interpretation?.version ?? "line-source-v2";
    const watermark = availableAt(row);
    const observedAt = row.tweet_posted_at ? validDate(row.tweet_posted_at) : watermark;
    const text = primaryReportText(row);

    if (row.classification === "goalie_start") {
      const parsedStatus = goalieObservationStatus(text);
      const goalies = [
        { playerId: row.goalie_1_player_id, name: row.goalie_1_name },
        { playerId: row.goalie_2_player_id, name: row.goalie_2_name },
      ].filter((goalie) => (goalie.playerId != null || goalie.name) && !interpretation?.events?.some((event) => event.kind === "goalie" && event.playerId === goalie.playerId && event.goalieRole === "backup"));
      // A sentence about one starter must not confirm every mentioned goalie.
      const status = goalies.length === 1 ? parsedStatus : "unconfirmed";
      const observations = goalies.map((goalie) => ({
        game_id: row.game_id,
        team_id: row.team_id,
        player_id: goalie.playerId,
        raw_player_name: goalie.name,
        observation_status: goalieCaptureStatus(interpretation?.events?.find((event) => event.kind === "goalie" && event.playerId === goalie.playerId), status),
        confidence: null,
        raw_status: text,
        source_group: row.source_group,
        source_key: row.source_key,
        source_account: row.source_account,
        source_capture_key: row.capture_key,
        source_url: row.source_url,
        observed_at: observedAt,
        available_at: watermark,
        expires_at: null,
        parser_version: parserVersion,
        accepted: true,
        metadata: { ...row.metadata, sourceTiming: sourceTiming(row) },
      }));
      if ((starterBoardFlags().capture || interpretation) && observations.length) {
        const { data: captured, error } = await args.supabase.rpc("capture_starter_board_goalies", { p_observations: observations });
        if (error) {
          if (error.message === "Invalid or mixed goalie capture") throw goalieCaptureRejection(error, row.capture_key, observations);
          throwCaptureWriteError(error, row, "capture_starter_board_goalies", observations);
        }
        summary.goalieObservations += captured.insertedObservations;
        summary.conflicts += captured.insertedConflicts;
      } else for (const observation of observations) {
        const { data, error } = await args.supabase
          .from("player_forecast_goalie_start_observations")
          .insert(observation)
          .select("id")
          .single();
        if (error) {
          if (isDuplicate(error)) continue;
          throwCaptureWriteError(error, row, "insert_goalie_observation", [observation]);
        }
        summary.goalieObservations += 1;
        if (
          status === "confirmed" &&
          await recordGoalieConflict({
            supabase: args.supabase,
            row,
            currentObservationId: data.id,
            currentPlayerId: observation.player_id,
            watermark,
          })
        ) summary.conflicts += 1;
      }
    }

    if (["lineup", "practice_lines", "power_play", "injury"].includes(row.classification ?? "")) {
      const assignments = assignmentsFor(row);
      if (interpretation && !assignments.length) continue;
      const denominator = row.classification === "injury" ? Math.max(1, assignments.length) : 20;
      const snapshot = {
        game_id: row.game_id,
        team_id: row.team_id,
        source_group: row.source_group,
        source_key: row.source_key,
        source_account: row.source_account,
        source_capture_key: row.capture_key,
        source_url: row.source_url,
        classification: row.classification,
        observed_at: observedAt,
        available_at: watermark,
        expires_at: null,
        completeness: Math.min(1, assignments.length / denominator),
        accepted: true,
        parser_version: parserVersion,
        metadata: { ...row.metadata, sourceTiming: sourceTiming(row) },
      };
      if (starterBoardFlags().capture || interpretation) {
        const { data: captured, error: captureError } = await args.supabase.rpc("capture_starter_board_lineup", {
          p_snapshot: snapshot, p_assignments: assignments,
        });
        if (captureError) throwCaptureWriteError(captureError, row, "capture_starter_board_lineup");
        summary.lineupSnapshots += captured.insertedSnapshot ? 1 : 0;
        summary.lineupAssignments += captured.insertedAssignments;
      } else {
        let snapshotId: string | null = null;
        const { data, error } = await args.supabase
          .from("player_forecast_lineup_snapshots")
          .insert(snapshot)
          .select("id")
          .single();
        if (error && !isDuplicate(error)) throwCaptureWriteError(error, row, "insert_lineup_snapshot");
        if (data?.id) {
          snapshotId = data.id;
          summary.lineupSnapshots += 1;
        } else {
          const { data: existing, error: existingError } = await args.supabase
            .from("player_forecast_lineup_snapshots")
            .select("id")
            .eq("source_capture_key", row.capture_key)
            .eq("team_id", row.team_id)
            .single();
          if (existingError) throw existingError;
          snapshotId = existing.id;
        }
        if (snapshotId && assignments.length > 0 && data?.id) {
          const { error: assignmentError } = await args.supabase
            .from("player_forecast_lineup_assignments")
            .insert(assignments.map((assignment) => ({ ...assignment, snapshot_id: snapshotId })));
          if (assignmentError && !isDuplicate(assignmentError)) throw assignmentError;
          if (!assignmentError) summary.lineupAssignments += assignments.length;
        }
      }
    }

    if (row.classification === "injury") {
      summary.jobsQueued += await enqueueTeamHorizon({
        supabase: args.supabase,
        row,
        watermark,
      });
    } else {
      await enqueueGameScope({ supabase: args.supabase, row, watermark });
      summary.jobsQueued += 1;
    }
  }

  return summary;
}
