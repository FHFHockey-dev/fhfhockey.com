import { AsyncLocalStorage } from "node:async_hooks";
import dotenv from "dotenv";
import { createAlignedCountSupportBuilder, readAlignedCountSupport } from "lib/rollingPlayerCountSupport";
import {
  buildRollingWindowCountSupport,
  WINDOW_COUNT_SUPPORT_WINDOWS,
  type AppearanceRef,
  type RatioComponentTuple,
  type RollingWindowCountSupport,
  type WindowCountSupportWindow
} from "lib/rollingPlayerWindowCountSupport";
import { classifyShootingGame, createShootingEvidenceBuilder } from "lib/rollingPlayerShootingEvidence";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { ROLLING_RATIO_METRIC_SPECS } from "./rollingRatioMetricSpecs";
import { teamsInfo } from "lib/teamsInfo";
import {
  createHistoricalAverageAccumulator,
  createHistoricalGpPctAccumulator,
  getHistoricalAverageSnapshot,
  getHistoricalGpPctSnapshot,
  getRollingGpPctSnapshot,
  updateHistoricalAverageAccumulator,
  updateHistoricalGpPctAccumulator
} from "./rollingHistoricalAverages";
import {
  createHistoricalRatioAccumulator,
  getHistoricalRatioComponentSnapshot,
  createRatioRollingAccumulator,
  getRatioRollingComponentSnapshot,
  getHistoricalRatioSnapshot,
  getRatioRollingSnapshot,
  normalizeRatioWindowEntry,
  updateHistoricalRatioAccumulator,
  updateRatioRollingAccumulator,
  type HistoricalRatioAccumulator,
  type RatioAggregationSpec,
  type RatioComponentTotals,
  type RatioComponents,
  type RatioRollingAccumulator
} from "./rollingMetricAggregation";
import {
  type IxgPer60ResolutionSource,
  resolveIxgValue,
  resolveIxgPer60Components,
  resolvePer60Components,
} from "./rollingPlayerMetricMath";
import {
  type RollingPlayerPpContextRow,
  resolvePlayerPpToiSeconds,
  toRollingPlayerPpContextRow,
  resolvePpShareComponents,
  resolveServedPpShareComponents
} from "./rollingPlayerPpShareContract";
import {
  ppClockKey,
  ppClockVerdict,
  ppShareServingEnabled,
  readPpTeamGameClocks,
  type PpShareVerdict,
  type PpTeamGameClock
} from "lib/ppShare/serving";
import {
  hasTrustedPpUnitContext,
  resolvePpUnitLabel
} from "./rollingPlayerPpUnitContract";
import { resolveTrustedLineAssignment } from "./rollingPlayerLineContextContract";
import {
  type RollingPlayerFallbackToiSource,
  type RollingPlayerToiSource,
  type RollingPlayerToiSuspiciousReason,
  type RollingPlayerToiTrustTier,
  type RollingPlayerWgoToiNormalization,
  normalizeWgoToiPerGame,
  resolveFallbackToiSeed,
  resolveRollingPlayerToiContext
} from "./rollingPlayerToiContract";
import {
  getAssistsValue,
  getBlocksValue,
  getGoalsValue,
  getHitsValue,
  getIxgValue,
  getPenaltiesDrawnValue,
  getPenaltiesTakenValue,
  getPointsValue,
  getPrimaryAssistsValue,
  getPpPointsValue,
  getSecondaryAssistsValue,
  getShotsValue
} from "./rollingPlayerSourceSelection";
import {
  ROLLING_PLAYER_AVAILABILITY_CONTRACT,
  type AvailabilitySemanticType
} from "./rollingPlayerAvailabilityContract";
import {
  ROLLING_PLAYER_SUPPORT_PAYLOAD_SCHEMA_VERSION,
  ROLLING_PLAYER_SUPPORT_PAYLOAD_TABLE,
  type RollingPlayerMetricSupportPayloadRow,
  type RollingPlayerSupportPayload,
  type RollingPlayerSupportScalar
} from "./rollingPlayerSupportPayload";
import { isRollingDroppedColumn } from "./rollingDroppedColumns";
import {
  summarizeCoverage,
  summarizeDerivedWindowDiagnostics,
  summarizeSourceTailFreshness,
  summarizeSuspiciousOutputs
} from "./rollingPlayerPipelineDiagnostics";
import { type RollingMetricWindowFamily } from "./rollingWindowContract";
import {
  CANONICAL_ROLLING_GAME_WINDOWS,
  type CanonicalRollingGameWindow
} from "lib/predictions/rollingWindows";
import { ROLLING_RANKING_SELECT_FIELDS } from "lib/rankings/rollingRankingSelectFields";
import { resolveRollingFullRefreshMode } from "lib/rollingPlayerOperationalPolicy";

export type StrengthState = "all" | "5v5" | "ev" | "pp" | "pk";
type FullRefreshMode = "rpc_truncate" | "overwrite_only" | "delete";
type PowerPlayCombinationRow = RollingPlayerPpContextRow;

type RollingWindow = CanonicalRollingGameWindow;

const ROLLING_WINDOWS: readonly RollingWindow[] = CANONICAL_ROLLING_GAME_WINDOWS;
const MAX_RETRIES = 5;
const RETRY_BASE_DELAY_MS = 1000;
const RETRY_MAX_DELAY_MS = 30000;
const TRANSIENT_GATEWAY_STATUSES = [502, 503, 504, 520, 522, 524];
const SLOW_OPERATION_WARNING_MS = 15000;
// Strengths whose three NST tables are read at once per player (6 statements
// in flight per player, 24 at player concurrency 4).
const NST_STRENGTH_READ_CONCURRENCY = 2;
type PipelinePhase = "bootstrap" | "fetch" | "merge" | "derive" | "upsert" | "summary";
type PipelinePhaseStatus = "start" | "complete" | "failed";

function getErrorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error);
}

function isTransientGatewayError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  if (
    message.includes("bad gateway") ||
    message.includes("gateway timeout") ||
    message.includes("service unavailable") ||
    message.includes("cloudflare") ||
    message.includes("<!doctype html>")
  ) {
    return true;
  }
  return TRANSIENT_GATEWAY_STATUSES.some((status) =>
    message.includes(` ${status}`) || message.includes(`code ${status}`)
  );
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function logPipelinePhase(args: {
  phase: PipelinePhase;
  status: PipelinePhaseStatus;
  durationMs?: number;
  details?: Record<string, unknown>;
}) {
  console.info(
    "[fetchRollingPlayerAverages] phase",
    JSON.stringify({
      phase: args.phase,
      status: args.status,
      ...(typeof args.durationMs === "number"
        ? {
            durationMs: args.durationMs,
            durationLabel: formatDuration(args.durationMs)
          }
        : {}),
      ...(args.details ?? {})
    })
  );
}

function createProgressLogger(options: {
  label: string;
  total?: number;
  width?: number;
  minIntervalMs?: number;
}) {
  const { label, total, width = 24, minIntervalMs = 1000 } = options;
  const startTime = Date.now();
  let lastLogTime = 0;
  let lastRenderedLength = 0;
  let finished = false;
  const isTty = Boolean(process.stdout?.isTTY);

  const render = (current: number, detail?: string) => {
    const elapsedMs = Date.now() - startTime;
    const baseDetail = detail ? ` ${detail}` : "";

    if (!total || total <= 0) {
      return `[${label}] ${current}${baseDetail} elapsed:${formatDuration(elapsedMs)}`;
    }

    const safeCurrent = Math.max(0, Math.min(current, total));
    const ratio = total > 0 ? safeCurrent / total : 0;
    const filled = Math.round(ratio * width);
    const bar = `${"#".repeat(filled)}${"-".repeat(Math.max(width - filled, 0))}`;
    const percent = (ratio * 100).toFixed(1).padStart(5, " ");
    const ratePerSec = elapsedMs > 0 ? safeCurrent / (elapsedMs / 1000) : 0;
    const remaining = Math.max(total - safeCurrent, 0);
    const etaMs =
      safeCurrent > 0 && ratePerSec > 0 ? (remaining / ratePerSec) * 1000 : 0;
    const etaLabel =
      safeCurrent > 0 && safeCurrent < total ? ` eta:${formatDuration(etaMs)}` : "";
    return `[${label}] [${bar}] ${percent}% (${safeCurrent}/${total})${baseDetail} elapsed:${formatDuration(elapsedMs)}${etaLabel}`;
  };

  const write = (line: string, force = false) => {
    const now = Date.now();
    if (!force && now - lastLogTime < minIntervalMs) return;
    lastLogTime = now;

    if (isTty) {
      const padded =
        line.length < lastRenderedLength
          ? line + " ".repeat(lastRenderedLength - line.length)
          : line;
      process.stdout.write(`\r${padded}`);
      lastRenderedLength = padded.length;
      return;
    }

    console.info(line);
  };

  return {
    update(current: number, detail?: string) {
      if (finished) return;
      write(render(current, detail));
    },
    finish(current: number, detail?: string) {
      if (finished) return;
      finished = true;
      const line = render(current, detail);
      if (isTty) {
        const padded =
          line.length < lastRenderedLength
            ? line + " ".repeat(lastRenderedLength - line.length)
            : line;
        process.stdout.write(`\r${padded}\n`);
        lastRenderedLength = 0;
      } else {
        console.info(line);
      }
    }
  };
}

function normalizeNumericFields<T extends Record<string, any>>(row: T): T {
  const normalized: Record<string, any> = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (
      typeof value === "string" &&
      value.trim() !== "" &&
      !Number.isNaN(Number(value))
    ) {
      normalized[key] = Number(value);
    } else {
      normalized[key] = value;
    }
  }
  return normalized as T;
}

interface StrengthConfig {
  state: StrengthState;
  countsTable: string;
  ratesTable: string;
  countsOiTable: string;
}

const STRENGTH_CONFIGS: StrengthConfig[] = [
  {
    state: "all",
    countsTable: "nst_gamelog_as_counts",
    ratesTable: "nst_gamelog_as_rates",
    countsOiTable: "nst_gamelog_as_counts_oi"
  },
  {
    state: "ev",
    countsTable: "nst_gamelog_es_counts",
    ratesTable: "nst_gamelog_es_rates",
    countsOiTable: "nst_gamelog_es_counts_oi"
  },
  {
    state: "5v5",
    countsTable: "nst_gamelog_5v5_counts",
    ratesTable: "nst_gamelog_5v5_rates",
    countsOiTable: "nst_gamelog_5v5_counts_oi"
  },
  {
    state: "pp",
    countsTable: "nst_gamelog_pp_counts",
    ratesTable: "nst_gamelog_pp_rates",
    countsOiTable: "nst_gamelog_pp_counts_oi"
  },
  {
    state: "pk",
    countsTable: "nst_gamelog_pk_counts",
    ratesTable: "nst_gamelog_pk_rates",
    countsOiTable: "nst_gamelog_pk_counts_oi"
  }
];
const VALID_STRENGTH_STATES = new Set<StrengthState>(
  STRENGTH_CONFIGS.map((config) => config.state)
);

export function normalizeStrengthStates(
  strengths: readonly string[] | undefined
): StrengthState[] | undefined {
  if (!strengths?.length) return undefined;
  const normalized = strengths
    .map((strength) => strength.trim().toLowerCase())
    .filter((strength): strength is StrengthState =>
      VALID_STRENGTH_STATES.has(strength as StrengthState)
    );
  return normalized.length ? Array.from(new Set(normalized)) : undefined;
}

function getStrengthConfigs(
  strengths: readonly StrengthState[] | undefined
): StrengthConfig[] {
  if (!strengths?.length) return STRENGTH_CONFIGS;
  const selected = new Set<StrengthState>(strengths);
  return STRENGTH_CONFIGS.filter((config) => selected.has(config.state));
}

// Try to load environment variables for local development. In Next.js these
// are usually already loaded, but this helps for direct Node runs. We attempt
// common locations relative to the app working directory.
dotenv.config({ path: ".env.local" });
dotenv.config({ path: "../.env.local" });
dotenv.config({ path: "../../.env.local" });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  const details = {
    hasUrl: Boolean(supabaseUrl),
    hasKey: Boolean(supabaseKey)
  };
  throw new Error(
    `Supabase credentials are missing. Details: ${JSON.stringify(details)}`
  );
}

const supabaseServiceUrl: string = supabaseUrl;
const supabaseServiceRoleKey: string = supabaseKey;
const supabase: SupabaseClient = createClient(
  supabaseServiceUrl,
  supabaseServiceRoleKey
);
const rollingPlayerMetricsRestUrl = `${supabaseServiceUrl.replace(/\/$/, "")}/rest/v1/rolling_player_game_metrics?on_conflict=player_id,game_date,strength_state`;
const rollingPlayerMetricSupportRestUrl = `${supabaseServiceUrl.replace(/\/$/, "")}/rest/v1/${ROLLING_PLAYER_SUPPORT_PAYLOAD_TABLE}?on_conflict=player_id,game_date,strength_state`;

export type RollingPlayerDryRunBatch = {
  playerId: number;
  batchNumber: number;
  totalBatches: number;
  rankingRows: ReadonlyArray<Record<string, unknown>>;
  supportRows: ReadonlyArray<RollingPlayerMetricSupportPayloadRow>;
};

/**
 * Who is writing rolling rows. Sent to PostgREST as `x-fhfh-rolling-writer`
 * (with `x-fhfh-run-id`) so the stamp-integrity triggers can tell receipt-bearing
 * writes (`daily`, `scoped_repair`), which always stamp, from the rest, which
 * keep the old stamp when a row's values are unchanged.
 */
export type RollingWriterTag = "daily" | "scoped_repair" | "maintenance" | "manual";

export interface RollingWriter {
  tag: RollingWriterTag;
  runId: string;
}

export function rollingWriterHeaders(writer: RollingWriter | undefined): Record<string, string> {
  const resolved = writer ?? { tag: "manual" as const, runId: "unspecified" };
  return { "x-fhfh-rolling-writer": resolved.tag, "x-fhfh-run-id": resolved.runId };
}

export interface FetchOptions {
  playerId?: number;
  season?: number;
  startDate?: string;
  endDate?: string;
  strengths?: StrengthState[];
  resumePlayerId?: number;
  maxPlayers?: number;
  forceFullRefresh?: boolean;
  fullRefreshMode?: FullRefreshMode;
  fullRefreshDeleteChunkSize?: number;
  playerConcurrency?: number;
  upsertBatchSize?: number;
  upsertConcurrency?: number;
  skipDiagnostics?: boolean;
  dryRunUpsert?: boolean;
  debugUpsertPayload?: boolean;
  dryRunBatchObserver?: (batch: RollingPlayerDryRunBatch) => void;
  /**
   * Epoch ms after which workers stop claiming new players. In-flight players
   * finish, so the processed set is always an id-ordered prefix and
   * `nextResumeFrom` resumes exactly after it.
   */
  stopClaimingPlayersAtMs?: number;
  /**
   * Epoch ms after which in-flight players are abandoned at their next phase
   * boundary (and retries stop sleeping), so a run answers before the function
   * is killed. Abandoned players are not counted as processed: `nextResumeFrom`
   * is the last player of the contiguous completed prefix, so they are redone.
   */
  abortInFlightAtMs?: number;
  /** Writer tag for the stamp-integrity triggers; absent means `manual`. */
  writer?: RollingWriter;
}

type RollingUpsertRow = Record<string, unknown>;

const ROLLING_STORAGE_ALWAYS_KEEP_FIELDS = new Set<string>([
  ...ROLLING_RANKING_SELECT_FIELDS,
  // The FORGE rolling reader selects these authoritative TOI averages directly.
  "toi_seconds_avg_last5",
  "toi_seconds_avg_all",
  "gp_semantic_type",
  "pp_share_of_team",
  "pp_unit_usage_index",
  "pp_unit_relative_toi",
  "pp_vs_unit_avg"
]);

function isPrunableRollingStorageField(key: string): boolean {
  if (ROLLING_STORAGE_ALWAYS_KEEP_FIELDS.has(key)) return false;
  return (
    key.endsWith("_all") ||
    key.includes("_last3") ||
    key.includes("_3ya") ||
    key.includes("_career") ||
    key.includes("_avg_") ||
    key.startsWith("three_year_") ||
    key.startsWith("career_")
  );
}

export function compactRollingUpsertRowForRankingStorage(
  row: RollingUpsertRow
): RollingUpsertRow {
  const compacted: RollingUpsertRow = { ...row };
  delete compacted.aligned_count_support;
  delete compacted.window_count_support;
  for (const key of Object.keys(compacted)) {
    if (isPrunableRollingStorageField(key)) {
      compacted[key] = null;
    }
  }
  return compacted;
}

function isSupportPayloadScalar(
  value: unknown
): value is RollingPlayerSupportScalar {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function appendSupportPayloadValue(
  payload: RollingPlayerSupportPayload,
  key: string,
  value: RollingPlayerSupportScalar
) {
  if (key.startsWith("gp_pct_")) {
    payload.deprecatedCompatibility ??= {};
    payload.deprecatedCompatibility[key] = value;
    return;
  }

  payload.historicalCompatibility ??= {};
  payload.historicalCompatibility[key] = value;
}

export function splitRollingUpsertRowForDurableStorage(row: RollingUpsertRow): {
  rankingRow: RollingUpsertRow;
  supportRow: RollingPlayerMetricSupportPayloadRow | null;
} {
  const rankingRow: RollingUpsertRow = { ...row };
  const supportPayload: RollingPlayerSupportPayload = {};
  let prunedFieldCount = 0;
  const hasAlignedCounts = Object.prototype.hasOwnProperty.call(row, "aligned_count_support");
  delete rankingRow.aligned_count_support;
  // Explicit window counts live only in the support payload (no wide columns).
  const windowCountSupport = row.window_count_support as
    | RollingWindowCountSupport
    | undefined;
  delete rankingRow.window_count_support;
  if (windowCountSupport) supportPayload.windowCountSupport = windowCountSupport;
  if (hasAlignedCounts) {
    const value = row.aligned_count_support;
    const validated = (row.strength_state === "ev" || row.strength_state === "pp")
      && typeof row.player_id === "number" && typeof row.game_id === "number"
      && typeof row.game_date === "string" && typeof row.season === "number"
      ? readAlignedCountSupport(value, {
          playerId: row.player_id,
          strengthState: row.strength_state,
          anchor: { gameId: row.game_id, gameDate: row.game_date, seasonId: row.season },
        }) : null;
    if (value !== null && !validated) throw new Error("Invalid aligned count storage anchor");
    supportPayload.alignedCountSupport = validated;
  }

  for (const key of Object.keys(rankingRow)) {
    const value = rankingRow[key];
    // Dropped columns no longer exist on the wide table, and their
    // historicalCompatibility copies are unread; gp_pct_* keys still go to
    // deprecatedCompatibility below.
    const dropped = isRollingDroppedColumn(key);
    if (dropped) delete rankingRow[key];
    if (!isPrunableRollingStorageField(key)) continue;
    if (dropped && !key.startsWith("gp_pct_")) continue;
    if (!dropped) rankingRow[key] = null;
    if (!isSupportPayloadScalar(value)) continue;
    prunedFieldCount += 1;
    // Readers treat an absent key exactly like a null one.
    if (value === null) continue;
    appendSupportPayloadValue(supportPayload, key, value);
  }

  if (prunedFieldCount === 0 && !hasAlignedCounts && !windowCountSupport) {
    return { rankingRow, supportRow: null };
  }

  const playerId = Number(row.player_id);
  const season = Number(row.season);
  const gameDate =
    typeof row.game_date === "string" ? row.game_date : String(row.game_date);
  const strengthState =
    typeof row.strength_state === "string"
      ? row.strength_state
      : String(row.strength_state);

  if (
    !Number.isFinite(playerId) ||
    !Number.isFinite(season) ||
    !gameDate ||
    !strengthState
  ) {
    return { rankingRow, supportRow: null };
  }

  supportPayload.diagnostics = {
    compactedFromWideRow: true,
    prunedFieldCount,
    source: "fetchRollingPlayerAverages"
  };

  return {
    rankingRow,
    supportRow: {
      player_id: playerId,
      game_date: gameDate,
      strength_state: strengthState,
      season,
      team_id:
        typeof row.team_id === "number" && Number.isFinite(row.team_id)
          ? row.team_id
          : null,
      game_id:
        typeof row.game_id === "number" && Number.isFinite(row.game_id)
          ? row.game_id
          : null,
      payload_schema_version: ROLLING_PLAYER_SUPPORT_PAYLOAD_SCHEMA_VERSION,
      support_payload: supportPayload
    }
  };
}

function splitRollingUpsertBatchForDurableStorage(batch: RollingUpsertRow[]) {
  const rankingRows: RollingUpsertRow[] = [];
  const supportRows: RollingPlayerMetricSupportPayloadRow[] = [];

  for (const row of batch) {
    const split = splitRollingUpsertRowForDurableStorage(row);
    rankingRows.push(split.rankingRow);
    if (split.supportRow) supportRows.push(split.supportRow);
  }

  return { rankingRows, supportRows };
}

interface RollingRestUpsertError extends Error {
  code?: string | null;
  details?: string | null;
  hint?: string | null;
  status?: number | null;
  statusCode?: number | null;
  responseText?: string | null;
}

function toSerializableError(error: unknown): Record<string, unknown> {
  if (!error || typeof error !== "object") {
    return {
      message: getErrorMessage(error)
    };
  }

  const record = error as Record<string, unknown>;
  const serialized: Record<string, unknown> = {
    message: getErrorMessage(error)
  };

  for (const key of Object.keys(record)) {
    const value = record[key];
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      serialized[key] = value;
      continue;
    }
    if (Array.isArray(value)) {
      serialized[key] = value.slice(0, 10);
      continue;
    }
    if (value && typeof value === "object") {
      serialized[key] = "[object]";
    }
  }

  serialized.ownKeys = Object.keys(record);
  return serialized;
}

function summarizeUpsertBatch(batch: RollingUpsertRow[]) {
  const keyCounts = batch.map((row) => Object.keys(row).length);
  const firstRow = batch[0] ?? null;
  const firstRowKeys = firstRow ? Object.keys(firstRow).sort() : [];
  const firstRowKeySet = new Set(firstRowKeys);
  const unionKeys = new Set<string>();
  const keysOutsideFirstRow = new Set<string>();
  let rowsDifferingFromFirst = 0;

  for (const row of batch) {
    const rowKeys = Object.keys(row);
    let differsFromFirst = rowKeys.length !== firstRowKeys.length;
    for (const key of rowKeys) {
      unionKeys.add(key);
      if (!firstRowKeySet.has(key)) {
        keysOutsideFirstRow.add(key);
        differsFromFirst = true;
      }
    }
    if (!differsFromFirst) {
      for (const key of firstRowKeys) {
        if (!(key in row)) {
          differsFromFirst = true;
          break;
        }
      }
    }
    if (differsFromFirst) {
      rowsDifferingFromFirst += 1;
    }
  }

  return {
    rowCount: batch.length,
    keyCountMin: keyCounts.length ? Math.min(...keyCounts) : 0,
    keyCountMax: keyCounts.length ? Math.max(...keyCounts) : 0,
    firstRowKeyCount: firstRowKeys.length,
    unionKeyCount: unionKeys.size,
    rowsDifferingFromFirst,
    keysOutsideFirstRow: Array.from(keysOutsideFirstRow).sort(),
    firstRowIdentity: firstRow
      ? {
          player_id: firstRow.player_id ?? null,
          game_id: firstRow.game_id ?? null,
          game_date: firstRow.game_date ?? null,
          season: firstRow.season ?? null,
          strength_state: firstRow.strength_state ?? null
        }
      : null,
    sampleRowIdentities: batch.slice(0, 3).map((row) => ({
      player_id: row.player_id ?? null,
      game_id: row.game_id ?? null,
      game_date: row.game_date ?? null,
      season: row.season ?? null,
      strength_state: row.strength_state ?? null
    })),
    firstRowKeyPreview: firstRowKeys.slice(0, 40)
  };
}

async function postPostgrestUpsert(
  url: string,
  batch: Array<Record<string, unknown>>,
  writer?: RollingWriter
): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      apikey: supabaseServiceRoleKey,
      Authorization: `Bearer ${supabaseServiceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
      ...rollingWriterHeaders(writer)
    },
    body: JSON.stringify(batch)
  });

  if (response.ok) {
    return;
  }

  const responseText = await response.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = responseText
      ? (JSON.parse(responseText) as Record<string, unknown>)
      : null;
  } catch {
    parsed = null;
  }

  const message =
    typeof parsed?.message === "string" && parsed.message.trim().length > 0
      ? parsed.message
      : `PostgREST upsert failed with ${response.status} ${response.statusText}`;
  const error = new Error(message) as RollingRestUpsertError;
  error.code = typeof parsed?.code === "string" ? parsed.code : null;
  error.details = typeof parsed?.details === "string" ? parsed.details : null;
  error.hint = typeof parsed?.hint === "string" ? parsed.hint : null;
  error.status = response.status;
  error.statusCode = response.status;
  error.responseText = responseText || null;
  throw error;
}

function isStatementTimeoutError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  const code =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : null;
  return (
    code === "57014" ||
    message.includes("canceling statement due to statement timeout") ||
    message.includes("statement timeout")
  );
}

async function postPostgrestUpsertWithAdaptiveSplit(
  url: string,
  batch: Array<Record<string, unknown>>,
  label: string,
  writer?: RollingWriter
): Promise<void> {
  if (batch.length === 0) return;

  try {
    await postPostgrestUpsert(url, batch, writer);
    return;
  } catch (error) {
    if (!isStatementTimeoutError(error) || batch.length === 1) {
      throw error;
    }

    const midpoint = Math.ceil(batch.length / 2);
    const firstHalf = batch.slice(0, midpoint);
    const secondHalf = batch.slice(midpoint);
    console.warn(
      "[fetchRollingPlayerAverages] splitting timed-out upsert batch",
      JSON.stringify({
        label,
        rows: batch.length,
        firstHalfRows: firstHalf.length,
        secondHalfRows: secondHalf.length,
        error: getErrorMessage(error)
      })
    );
    await postPostgrestUpsertWithAdaptiveSplit(url, firstHalf, label, writer);
    await postPostgrestUpsertWithAdaptiveSplit(url, secondHalf, label, writer);
  }
}

async function upsertRollingPlayerMetricsBatch(
  batch: RollingUpsertRow[],
  writer?: RollingWriter
): Promise<void> {
  const { rankingRows, supportRows } =
    splitRollingUpsertBatchForDurableStorage(batch);
  // Support is stored first. A shared revision distinguishes a complete
  // pair from a support write whose matching rolling write did not commit.
  const updatedAt = new Date().toISOString();

  if (supportRows.length > 0) {
    await postPostgrestUpsertWithAdaptiveSplit(
      rollingPlayerMetricSupportRestUrl,
      supportRows.map((row) => ({ ...row, updated_at: updatedAt })),
      "rolling_player_metric_support_payloads",
      writer
    );
  }

  await postPostgrestUpsertWithAdaptiveSplit(
    rollingPlayerMetricsRestUrl,
    rankingRows.map((row) => ({ ...row, updated_at: updatedAt })),
    "rolling_player_game_metrics",
    writer
  );
}

function createConcurrencyLimiter(concurrency: number) {
  let active = 0;
  const queue: Array<() => void> = [];

  const acquire = async () => {
    if (active < concurrency) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => queue.push(resolve));
    active += 1;
  };

  const release = () => {
    active = Math.max(active - 1, 0);
    const next = queue.shift();
    if (next) next();
  };

  return async function limit<T>(fn: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

export interface WgoSkaterRow {
  player_id: number;
  game_id: number | null;
  date: string;
  season_id: number | null;
  team_abbrev: string | null;
  current_team_abbreviation: string | null;
  goals: number | null;
  assists: number | null;
  total_primary_assists: number | null;
  total_secondary_assists: number | null;
  shots: number | null;
  shooting_percentage: number | null;
  hits: number | null;
  blocked_shots: number | null;
  points: number | null;
  pp_points: number | null;
  pp_goals: number | null;
  pp_toi: number | null;
  pp_toi_pct_per_game: number | null;
  toi_per_game: number | null;
  es_toi_per_game?: number | null;
  pp_toi_per_game?: number | null;
  sh_toi_per_game?: number | null;
  toi_per_game_5v5?: number | null;
}

export interface NstCountsRow {
  id?: number;
  player_id?: number;
  date_scraped: string;
  season: number;
  toi: number | null;
  goals: number | null;
  total_assists: number | null;
  first_assists: number | null;
  second_assists: number | null;
  total_points: number | null;
  shots: number | null;
  icf: number | null;
  /** Unblocked individual attempts (Fenwick), the xSH% denominator. */
  iff?: number | null;
  sh_percentage: number | null;
  ixg: number | null;
  iscfs: number | null;
  hdcf: number | null;
  ipp: number | null;
  penalties_drawn: number | null;
  total_penalties: number | null;
  hits: number | null;
  shots_blocked: number | null;
}

export interface NstRatesRow {
  date_scraped: string;
  season: number;
  shots_per_60: number | null;
  ixg_per_60: number | null;
  /** Null when the source printed a dash, 0 only when it printed 0 (from September 29 for 2026-27 5v5, November 13 otherwise). */
  iff_per_60?: number | null;
  icf_per_60?: number | null;
  toi_per_gp: number | null;
}

export interface NstCountsOiRow {
  date_scraped: string;
  season: number;
  toi: number | null;
  gf: number | null;
  ga: number | null;
  xgf: number | null;
  xga: number | null;
  sf: number | null;
  sa: number | null;
  off_zone_starts: number | null;
  def_zone_starts: number | null;
  neu_zone_starts: number | null;
  off_zone_start_pct: number | null;
  on_ice_sh_pct: number | null;
  on_ice_sv_pct: number | null;
  pdo: number | null;
  cf: number | null;
  ca: number | null;
  cf_pct: number | null;
  ff: number | null;
  fa: number | null;
  ff_pct: number | null;
}

export interface GameRow {
  id: number;
  date: string;
  homeTeamId: number;
  awayTeamId: number;
  seasonId: number;
  /** NHL game type: 1 preseason, 2 regular season, 3 playoffs. */
  type?: number | null;
}

/** Availability counts regular-season games only (decision 16, BA D5). */
function isRegularSeasonGame(game: Pick<GameRow, "type">): boolean {
  // Production rows carry a type; a row without one is kept as regular.
  return game.type == null || game.type === 2;
}

export interface LineCombinationRow {
  gameId: number;
  teamId: number;
  forwards: number[];
  defensemen: number[];
  goalies: number[];
}

type ToiSource = RollingPlayerToiSource;

export type SourceTrackingSummary = {
  missingSources: {
    counts: number;
    rates: number;
    countsOi: number;
    pp: number;
    ppUnit: number;
    line: number;
    lineAssignment: number;
    knownGameId: number;
  };
  wgoFallbacks: {
    goals: number;
    assists: number;
    primary_assists: number;
    secondary_assists: number;
    shots: number;
    hits: number;
    blocks: number;
    points: number;
    ixg: number;
  };
  rateReconstructions: {
    sog_per_60: number;
    ixg_per_60: number;
  };
  ixgPer60Sources: Record<IxgPer60ResolutionSource, number>;
  toiSources: Record<ToiSource, number>;
  toiFallbackSeeds: Record<PlayerGameSourceContext["fallbackToiSource"], number>;
  toiTrustTiers: Record<PlayerGameSourceContext["toiTrustTier"], number>;
  toiWgoNormalizations: Record<PlayerGameSourceContext["wgoToiNormalization"], number>;
  toiSuspiciousReasons: Record<RollingPlayerToiSuspiciousReason, number>;
};

interface PlayerProcessingDiagnostics {
  coverageWarningCount: number;
  suspiciousOutputCount: number;
  unknownGameIdCount: number;
  freshnessBlockerCount: number;
  sourceTracking: SourceTrackingSummary;
}

export interface ProcessPlayerResult {
  rows: any[];
  diagnostics: PlayerProcessingDiagnostics;
}

export type RollingPlayerValidationSourceData = {
  games: GameRow[];
  knownGameIds: number[];
  wgoRows: WgoSkaterRow[];
  ppRows: PowerPlayCombinationRow[];
  lineRows: LineCombinationRow[];
  byStrength: Record<
    StrengthState,
    {
      countsRows: NstCountsRow[];
      ratesRows: NstRatesRow[];
      countsOiRows: NstCountsOiRow[];
      mergedGames: PlayerGameData[];
      coverageSummary: ReturnType<typeof summarizeCoverage>;
      sourceTailFreshness: ReturnType<typeof summarizeSourceTailFreshness>;
    }
  >;
};

export type RollingPlayerRunSummary = {
  rowsUpserted: number;
  processedPlayers: number;
  playersWithRows: number;
  coverageWarnings: number;
  suspiciousOutputWarnings: number;
  unknownGameIds: number;
  freshnessBlockers: number;
  sourceTracking: SourceTrackingSummary;
  lastProcessedPlayerId?: number | null;
  nextResumeFrom?: number | null;
  totalPlayersAfterResumeFilter?: number;
  remainingPlayerCount?: number;
  stoppedReason?: "complete" | "max_players" | "runtime_budget";
  // Players abandoned at the in-flight deadline; they sit past nextResumeFrom.
  abandonedPlayerCount?: number;
  // Players refused because a real appearance has no known game id (nothing of theirs was written).
  identityRefusals?: Array<{ playerId: number; gameDate: string; wgoGameId: number | null; reason: RollingGameIdentityReason }>;
};


function getPowerPlayCacheKey(playerId: number, gameId: number): string {
  return `${playerId}:${gameId}`;
}

type PlayerGameSourceContext = {
  rowSpine: "wgo";
  originalGameId: number | null;
  hasKnownGameId: boolean;
  teamAbbrev: string | null;
  seasonSource: "wgo" | "wgo_date" | "counts" | "rates" | "missing";
  countsSourcePresent: boolean;
  ratesSourcePresent: boolean;
  countsOiSourcePresent: boolean;
  ppSourcePresent: boolean;
  ppUnitSourcePresent: boolean;
  lineSourcePresent: boolean;
  lineAssignmentSourcePresent: boolean;
  fallbackToiSource: RollingPlayerFallbackToiSource;
  resolvedToiSource: ToiSource;
  toiTrustTier: RollingPlayerToiTrustTier;
  wgoToiNormalization: RollingPlayerWgoToiNormalization;
};

export interface PlayerGameData {
  playerId: number;
  gameId: number | null;
  gameDate: string;
  season: number;
  teamId: number | null;
  strength: StrengthState;
  counts?: NstCountsRow;
  rates?: NstRatesRow;
  countsOi?: NstCountsOiRow;
  wgo?: WgoSkaterRow;
  ppCombination?: PowerPlayCombinationRow | null;
  /** Decision 152: the stored team-game clock verdict, set only while PP share is served. */
  ppServedClock?: PpShareVerdict;
  lineCombo?: {
    slot: number | null;
    positionGroup: "forward" | "defense" | "goalie" | null;
  };
  fallbackToiSeconds?: number | null;
  sourceContext: PlayerGameSourceContext;
}

interface SimpleMetricDefinition {
  key: string;
  aggregation: "simple";
  windowFamily: RollingMetricWindowFamily;
  getValue: (game: PlayerGameData) => number | null;
}

interface RatioMetricDefinition {
  key: string;
  aggregation: "ratio";
  windowFamily: RollingMetricWindowFamily;
  ratioSpec: RatioAggregationSpec;
  getComponents: (game: PlayerGameData) => RatioComponents | null;
}

type MetricDefinition = SimpleMetricDefinition | RatioMetricDefinition;

type SupportMetricDefinition = {
  key: string;
  getValue: (game: PlayerGameData) => number | null;
};

interface RollingAccumulator {
  sumAll: number;
  countAll: number;
  windows: Record<
    RollingWindow,
    { values: number[]; sum: number; count: number }
  >;
}

// Source precedence contract for rolling player metrics:
// 1. WGO is the appearance/date spine. Every per-game rolling row starts from a
//    WGO skater row, even when NST coverage is missing for that date.
// 2. NST counts tables are authoritative for player event totals whenever raw
//    values exist. WGO only fills all-strength gaps for a narrow set of surface
//    stats when NST counts are absent.
// 3. NST on-ice counts tables are authoritative for territorial and on-ice
//    context metrics, and they are the secondary TOI source after NST counts.
// 4. NST rates tables are supplementary only. They may backfill `toi_per_gp`
//    and reconstruct raw numerators for certain `/60` families, but they should
//    not override directly observed raw totals.
// 5. Power-play combination rows provide preferred PP context when available.
//    `pp_share_pct` means player share of total team PP TOI only. Builder-derived
//    `pp_share_of_team` is authoritative, and WGO PPTOI/share reconstruction is
//    fallback-only when builder coverage is missing. Unit-relative fields such
//    as `percentageOfPP` are intentionally excluded from this metric contract.
// 6. Line-combination rows are contextual labels only. They affect role fields
//    such as `line_combo_slot` and `line_combo_group`, not metric math.
function getPoints(game: PlayerGameData): number | null {
  return getPointsValue(game);
}

function getShots(game: PlayerGameData): number | null {
  return getShotsValue(game);
}

function getGoals(game: PlayerGameData): number | null {
  return getGoalsValue(game);
}

function getAssists(game: PlayerGameData): number | null {
  return getAssistsValue(game);
}

function getPrimaryAssists(game: PlayerGameData): number | null {
  return getPrimaryAssistsValue(game);
}

function getSecondaryAssists(game: PlayerGameData): number | null {
  return getSecondaryAssistsValue(game);
}

function getPenaltiesDrawn(game: PlayerGameData): number | null {
  return getPenaltiesDrawnValue(game);
}

function getPenaltiesTaken(game: PlayerGameData): number | null {
  return getPenaltiesTakenValue(game);
}

function getHits(game: PlayerGameData): number | null {
  return getHitsValue(game);
}

function getBlocks(game: PlayerGameData): number | null {
  return getBlocksValue(game);
}

function getPpShareComponents(game: PlayerGameData): RatioComponents | null {
  if (game.strength !== "all" && game.strength !== "pp") return null;
  if (game.ppServedClock) {
    return resolveServedPpShareComponents({
      clock: game.ppServedClock,
      storedPlayerPpToi: game.ppCombination?.PPTOI ?? null
    });
  }
  return resolvePpShareComponents({
    builderPlayerPpToi: game.ppCombination?.PPTOI ?? null,
    builderTeamShare: game.ppCombination?.pp_share_of_team ?? null,
    wgoPlayerPpToi: game.wgo?.pp_toi ?? null,
    wgoTeamShare: game.wgo?.pp_toi_pct_per_game ?? null,
    // No qualified team PP clock exists yet (decision 71, L8). Until one is
    // wired here, games with no player PP time cannot add team PP seconds.
    teamPpClock: null
  });
}

function getPpToiSeconds(game: PlayerGameData): number | null {
  return resolvePlayerPpToiSeconds({
    strength: game.strength,
    builderPlayerPpToi: game.ppCombination?.PPTOI ?? null,
    wgoPlayerPpToi: game.wgo?.pp_toi ?? null
  });
}

function getGoalsPer60ToiSeconds(game: PlayerGameData): number | null {
  if (game.strength !== "pp") {
    return getToiSeconds(game);
  }

  return (
    game.counts?.toi ??
    game.countsOi?.toi ??
    game.rates?.toi_per_gp ??
    getPpToiSeconds(game)
  );
}

function getOptionalPpContextOutputs(game: PlayerGameData): Record<
  "pp_share_of_team" | "pp_unit_usage_index" | "pp_unit_relative_toi" | "pp_vs_unit_avg",
  number | null
> {
  return {
    pp_share_of_team: game.ppCombination?.pp_share_of_team ?? null,
    pp_unit_usage_index: game.ppCombination?.pp_unit_usage_index ?? null,
    pp_unit_relative_toi: game.ppCombination?.pp_unit_relative_toi ?? null,
    pp_vs_unit_avg: game.ppCombination?.pp_vs_unit_avg ?? null
  };
}

const METRICS: MetricDefinition[] = [
  {
    key: "sog_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.sog_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: getShots(game),
        toiSeconds: getToiSeconds(game),
        per60Rate: game.rates?.shots_per_60 ?? null
      })
  },
  {
    key: "ixg_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.ixg_per_60,
    getComponents: (game) =>
      resolveIxgPer60Components({
        strength: game.strength,
        countsIxg: game.counts?.ixg ?? null,
        wgoIxg: getWgoNumber(game, "ixg"),
        toiSeconds: getToiSeconds(game),
        per60Rate: game.rates?.ixg_per_60 ?? null
      }).components
  },
  {
    key: "shot_attempts_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.shot_attempts_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: game.counts?.icf ?? null,
        toiSeconds: getToiSeconds(game)
      })
  },
  {
    key: "goals_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.goals_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: getGoals(game),
        toiSeconds: getGoalsPer60ToiSeconds(game)
      })
  },
  {
    key: "assists_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.assists_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: game.counts?.total_assists ?? null,
        toiSeconds: getToiSeconds(game)
      })
  },
  {
    key: "penalties_drawn_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.penalties_drawn_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: getPenaltiesDrawn(game),
        toiSeconds: getToiSeconds(game)
      })
  },
  {
    key: "penalties_taken_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.penalties_taken_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: getPenaltiesTaken(game),
        toiSeconds: getToiSeconds(game)
      })
  },
  {
    key: "primary_assists",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getPrimaryAssists(game)
  },
  {
    key: "secondary_assists",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getSecondaryAssists(game)
  },
  {
    key: "primary_assists_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.primary_assists_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: game.counts?.first_assists ?? null,
        toiSeconds: getToiSeconds(game)
      })
  },
  {
    key: "secondary_assists_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.secondary_assists_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: game.counts?.second_assists ?? null,
        toiSeconds: getToiSeconds(game)
      })
  },
  {
    key: "shooting_pct",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.shooting_pct,
    getComponents: (game) => ({
      numerator: getGoals(game),
      denominator: getShots(game)
    })
  },
  {
    key: "ixg",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getIxgValue(game)
  },
  {
    key: "penalties_drawn",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getPenaltiesDrawn(game)
  },
  {
    key: "penalties_taken",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getPenaltiesTaken(game)
  },
  {
    key: "primary_points_pct",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.primary_points_pct,
    getComponents: ({ counts }) => {
      if (!counts) return null;
      // An unknown goal or first-assist count is unknown, never zero.
      if (counts.goals == null || counts.first_assists == null) {
        return { numerator: null, denominator: counts.total_points ?? null };
      }
      return {
        numerator: counts.goals + counts.first_assists,
        denominator: counts.total_points ?? null
      };
    }
  },
  {
    key: "expected_sh_pct",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.expected_sh_pct,
    getComponents: (game) => {
      const ixg = resolveIxgValue({
        strength: game.strength,
        countsIxg: game.counts?.ixg ?? null,
        wgoIxg: getWgoNumber(game, "ixg")
      });
      // Decision 17: xSH% = ixG ÷ unblocked attempts (Fenwick). WGO supplies
      // neither xG nor unblocked attempts, so a game without an NST row keeps
      // its appearance slot without components instead of counting as zero.
      if (ixg == null) return null;
      return { numerator: ixg, denominator: game.counts?.iff ?? null };
    }
  },
  {
    key: "ipp",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.ipp,
    getComponents: (game) => ({
      numerator: getPoints(game),
      denominator: game.countsOi?.gf ?? null
    })
  },
  {
    key: "iscf",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ counts }) => counts?.iscfs ?? null
  },
  {
    key: "ihdcf",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ counts }) => counts?.hdcf ?? null
  },
  {
    key: "oz_starts",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.off_zone_starts ?? null
  },
  {
    key: "dz_starts",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.def_zone_starts ?? null
  },
  {
    key: "nz_starts",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.neu_zone_starts ?? null
  },
  {
    key: "oi_gf",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.gf ?? null
  },
  {
    key: "oi_ga",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.ga ?? null
  },
  {
    key: "oi_xgf",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.xgf ?? null
  },
  {
    key: "oi_xga",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.xga ?? null
  },
  {
    key: "oi_sf",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.sf ?? null
  },
  {
    key: "oi_sa",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.sa ?? null
  },
  {
    key: "toi_seconds",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getToiSeconds(game)
  },
  {
    key: "pp_toi_seconds",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getPpToiSeconds(game)
  },
  {
    key: "hits_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.hits_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: getHits(game),
        toiSeconds: getToiSeconds(game)
      })
  },
  {
    key: "blocks_per_60",
    aggregation: "ratio",
    windowFamily: "weighted_rate_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.blocks_per_60,
    getComponents: (game) =>
      resolvePer60Components({
        rawValue: getBlocks(game),
        toiSeconds: getToiSeconds(game)
      })
  },
  {
    key: "oz_start_pct",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.oz_start_pct,
    // Rule 5: an unknown side makes the pair unknown (OZ with no DZ is not 100%).
    getComponents: ({ countsOi }) => {
      const off = countsOi?.off_zone_starts ?? null;
      const def = countsOi?.def_zone_starts ?? null;
      if (off == null || def == null) {
        return { numerator: null, denominator: null };
      }
      return { numerator: off, denominator: off + def };
    }
  },
  {
    key: "pp_share_pct",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.pp_share_pct,
    getComponents: (game) => getPpShareComponents(game)
  },
  {
    key: "on_ice_sh_pct",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.on_ice_sh_pct,
    getComponents: ({ countsOi }) => ({
      numerator: countsOi?.gf ?? null,
      denominator: countsOi?.sf ?? null
    })
  },
  {
    key: "on_ice_sv_pct",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.on_ice_sv_pct,
    getComponents: ({ countsOi }) => ({
      numerator:
        countsOi?.sa != null && countsOi?.ga != null
          ? countsOi.sa - countsOi.ga
          : null,
      denominator: countsOi?.sa ?? null
    })
  },
  {
    key: "pdo",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.pdo,
    getComponents: ({ countsOi }) => ({
      numerator: countsOi?.gf ?? null,
      denominator: countsOi?.sf ?? null,
      secondaryNumerator:
        countsOi?.sa != null && countsOi?.ga != null
          ? countsOi.sa - countsOi.ga
          : null,
      secondaryDenominator: countsOi?.sa ?? null
    })
  },
  {
    key: "cf",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.cf ?? null
  },
  {
    key: "ca",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.ca ?? null
  },
  {
    key: "cf_pct",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.cf_pct,
    getComponents: ({ countsOi }) => {
      const forCount = countsOi?.cf ?? null;
      const againstCount = countsOi?.ca ?? null;
      // Both sides are needed; a missing side is unknown, never zero.
      if (forCount == null || againstCount == null) return null;
      return { numerator: forCount, denominator: forCount + againstCount };
    }
  },
  {
    key: "ff",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.ff ?? null
  },
  {
    key: "fa",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: ({ countsOi }) => countsOi?.fa ?? null
  },
  {
    key: "ff_pct",
    aggregation: "ratio",
    windowFamily: "ratio_performance",
    ratioSpec: ROLLING_RATIO_METRIC_SPECS.ff_pct,
    getComponents: ({ countsOi }) => {
      const forCount = countsOi?.ff ?? null;
      const againstCount = countsOi?.fa ?? null;
      // Both sides are needed; a missing side is unknown, never zero.
      if (forCount == null || againstCount == null) return null;
      return { numerator: forCount, denominator: forCount + againstCount };
    }
  },
  {
    key: "goals",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getGoals(game)
  },
  {
    key: "assists",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getAssists(game)
  },
  {
    key: "shots",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getShots(game)
  },
  {
    key: "hits",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getHits(game)
  },
  {
    key: "blocks",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getBlocks(game)
  },
  {
    key: "pp_points",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getPpPointsValue(game)
  },
  {
    key: "points",
    aggregation: "simple",
    windowFamily: "additive_performance",
    getValue: (game) => getPoints(game)
  }
];

const SUPPORT_METRICS: SupportMetricDefinition[] = [
  {
    key: "oz_start_neutral_zone_starts",
    getValue: ({ countsOi }) => countsOi?.neu_zone_starts ?? null
  },
  {
    key: "primary_assists_per_60_primary_assists",
    getValue: ({ counts }) => counts?.first_assists ?? null
  },
  {
    key: "secondary_assists_per_60_secondary_assists",
    getValue: ({ counts }) => counts?.second_assists ?? null
  },
  {
    key: "shot_attempts_per_60_shot_attempts",
    getValue: ({ counts }) => counts?.icf ?? null
  }
];

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The run's in-flight deadline (options.abortInFlightAtMs), scoped to the
// async context of one main() call so concurrent runs in one process never
// see each other's; the phase checks and the retry helper read it.
const runDeadline = new AsyncLocalStorage<number>();

export class RollingInFlightDeadlineError extends Error {
  constructor(where: string) {
    super(`Rolling in-flight deadline reached during ${where}`);
    this.name = "RollingInFlightDeadlineError";
  }
}

export type RollingGameIdentityReason = "wgo_game_id_missing" | "game_not_in_games";

/**
 * A WGO appearance whose game cannot be identified: the WGO row has no game_id,
 * or its game_id is not in public.games. Such a row is never written with a NULL
 * game_id (FORGE's readers reject it, 2026-11-20 live failure): the player is
 * refused for this run with this exact reason, nothing of theirs is written, and
 * the run continues with the other players.
 */
export class RollingGameIdentityError extends Error {
  constructor(
    readonly playerId: number,
    readonly gameDate: string,
    readonly wgoGameId: number | null,
    readonly reason: RollingGameIdentityReason
  ) {
    super(
      `rolling_game_identity_missing:${reason}:player ${playerId} date ${gameDate}` +
        (wgoGameId === null ? "" : ` wgo game ${wgoGameId}`)
    );
    this.name = "RollingGameIdentityError";
  }
}

/**
 * FORGE reads rolling rows back FORGE_LONG_ABSENCE_LOOKBACK_DAYS (1,095) days and rejects any row in that window without
 * a game id (2026-11-20). Rows older than that before today can never enter a reader's window again, so the guard
 * covers only rows this run WRITES whose date is inside it; history keeps feeding every rolling window as before.
 */
export const ROLLING_IDENTITY_GUARD_DAYS = 1095;

export function rollingIdentityFloor(nowMs: number = Date.now()): string {
  return new Date(nowMs - ROLLING_IDENTITY_GUARD_DAYS * 86_400_000).toISOString().slice(0, 10);
}

/** A real appearance: WGO time on ice, or any NST source row that date. */
function wasRealAppearance(game: PlayerGameData): boolean {
  const toi = Number(game.wgo?.toi_per_game ?? 0);
  return (Number.isFinite(toi) && toi > 0) || Boolean(game.counts) || Boolean(game.rates) || Boolean(game.countsOi);
}

/**
 * For a row about to be written: "write" when it names a known game or is older than the reader window (unchanged
 * behaviour), "skip" for a record without a known game that is not an appearance (it still counted in the windows,
 * as before; only its own row is not written), and a thrown RollingGameIdentityError for a real appearance without one,
 * before anything of the player is written.
 */
function rollingIdentityDecision(game: PlayerGameData, floor: string): "write" | "skip" {
  if (typeof game.gameId === "number" && game.gameId > 0) return "write";
  if (game.gameDate <= floor) return "write";
  if (!wasRealAppearance(game)) return "skip";
  const wgoGameId = game.sourceContext.originalGameId;
  throw new RollingGameIdentityError(
    game.playerId,
    game.gameDate,
    typeof wgoGameId === "number" ? wgoGameId : null,
    typeof wgoGameId === "number" ? "game_not_in_games" : "wgo_game_id_missing"
  );
}

function runAbortAtMs(): number | undefined {
  return runDeadline.getStore();
}

function isPastRunDeadline(now = Date.now()): boolean {
  const abortAt = runAbortAtMs();
  return abortAt !== undefined && now >= abortAt;
}

function assertBeforeRunDeadline(where: string) {
  if (isPastRunDeadline()) throw new RollingInFlightDeadlineError(where);
}

async function executeWithRetry<T>(
  label: string,
  fn: () => Promise<T>
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error: any) {
      attempt += 1;
      // Past the deadline nothing is worth another attempt: fail now so the
      // player is abandoned and resumed by the next invocation.
      const isLastAttempt = attempt >= MAX_RETRIES || isPastRunDeadline();
      const rawMessage = getErrorMessage(error);
      const message =
        rawMessage.length > 800
          ? `${rawMessage.slice(0, 800)}... [truncated ${rawMessage.length - 800} chars]`
          : rawMessage;
      const isGatewayTransient = isTransientGatewayError(error);
      console.warn(
        `[fetchRollingPlayerAverages] ${label} failed (attempt ${attempt}/${MAX_RETRIES})${isGatewayTransient ? " [transient-gateway]" : ""}: ${message}`
      );
      if (isLastAttempt) {
        throw error;
      }
      const baseDelay = isGatewayTransient
        ? RETRY_BASE_DELAY_MS * 5
        : RETRY_BASE_DELAY_MS;
      const exponential = baseDelay * Math.pow(2, attempt - 1);
      const jitter = Math.floor(Math.random() * Math.min(baseDelay, 2000));
      const waitMs = Math.min(exponential + jitter, RETRY_MAX_DELAY_MS);
      const abortAt = runAbortAtMs();
      if (abortAt !== undefined && Date.now() + waitMs >= abortAt) {
        throw error;
      }
      console.info(
        `[fetchRollingPlayerAverages] ${label} retrying in ${waitMs}ms`
      );
      await delay(waitMs);
    }
  }
}

async function executeWithSlowLog<T>(
  label: string,
  fn: () => Promise<T>,
  warnAfterMs = SLOW_OPERATION_WARNING_MS
): Promise<T> {
  const startedAt = Date.now();
  let slowWarningEmitted = false;
  const timer = setTimeout(() => {
    slowWarningEmitted = true;
    console.warn(
      `[fetchRollingPlayerAverages] Slow operation still running after ${formatDuration(warnAfterMs)}: ${label}`
    );
  }, warnAfterMs);

  try {
    return await fn();
  } finally {
    clearTimeout(timer);
    const durationMs = Date.now() - startedAt;
    if (slowWarningEmitted || durationMs >= warnAfterMs) {
      console.info(
        `[fetchRollingPlayerAverages] Slow operation completed in ${formatDuration(durationMs)}: ${label}`
      );
    }
  }
}

function getWgoToiForStrength(
  wgo: WgoSkaterRow | undefined,
  strength: StrengthState
): number | null {
  if (!wgo) return null;
  switch (strength) {
    case "all":
      return wgo.toi_per_game ?? null;
    case "ev":
      return wgo.es_toi_per_game ?? null;
    case "pp":
      return wgo.pp_toi ?? wgo.pp_toi_per_game ?? null;
    case "pk":
      return wgo.sh_toi_per_game ?? null;
    case "5v5":
      return wgo.toi_per_game_5v5 ?? null;
  }
}

function resolveToiContext(args: {
  strength: StrengthState;
  counts?: NstCountsRow;
  countsOi?: NstCountsOiRow;
  rates?: NstRatesRow;
  fallbackToiSeconds?: number | null;
  wgo?: WgoSkaterRow;
}): {
  seconds: number | null;
  source: ToiSource;
  trustTier: RollingPlayerToiTrustTier;
  rejectedCandidates: {
    source: Exclude<RollingPlayerToiSource, "none">;
    reason: RollingPlayerToiSuspiciousReason;
  }[];
  wgoNormalization: RollingPlayerWgoToiNormalization;
} {
  return resolveRollingPlayerToiContext({
    countsToi: args.counts?.toi ?? null,
    countsOiToi: args.countsOi?.toi ?? null,
    ratesToiPerGp: args.rates?.toi_per_gp ?? null,
    fallbackToiSeconds: args.fallbackToiSeconds,
    wgoToiPerGame: getWgoToiForStrength(args.wgo, args.strength),
    strengthSpecific: args.strength !== "all"
  });
}

function getToiContext(game: PlayerGameData): {
  seconds: number | null;
  source: ToiSource;
  trustTier: RollingPlayerToiTrustTier;
  rejectedCandidates: {
    source: Exclude<RollingPlayerToiSource, "none">;
    reason: RollingPlayerToiSuspiciousReason;
  }[];
  wgoNormalization: RollingPlayerWgoToiNormalization;
} {
  return resolveToiContext({
    strength: game.strength,
    counts: game.counts,
    countsOi: game.countsOi,
    rates: game.rates,
    fallbackToiSeconds: game.fallbackToiSeconds,
    wgo: game.wgo
  });
}

function getToiSeconds(game: PlayerGameData): number | null {
  return getToiContext(game).seconds;
}

function getWgoNumber(game: PlayerGameData, key: string): number | null {
  const source = game.wgo as Record<string, unknown> | undefined;
  if (!source) return null;
  const raw = source[key];
  if (raw === null || raw === undefined) return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

const abbrevToTeamId = Object.entries(teamsInfo).reduce<Record<string, number>>(
  (acc, [abbr, info]) => {
    acc[abbr] = info.id;
    return acc;
  },
  {}
);

type TeamGameLedger = Record<
  string,
  {
    date: string;
    cumulative: number;
  }[]
>;

function buildTeamGameLedger(games: GameRow[]): TeamGameLedger {
  const ledger: TeamGameLedger = {};
  const pushGame = (teamId: number, seasonId: number, date: string) => {
    const key = `${teamId}:${seasonId}`;
    if (!ledger[key]) {
      ledger[key] = [];
    }
    ledger[key].push({ date, cumulative: 0 });
  };

  games.forEach((game) => {
    if (!isRegularSeasonGame(game)) return;
    pushGame(game.homeTeamId, game.seasonId, game.date);
    pushGame(game.awayTeamId, game.seasonId, game.date);
  });

  for (const key of Object.keys(ledger)) {
    const entries = ledger[key];
    entries.sort((a, b) => a.date.localeCompare(b.date));
    let running = 0;
    for (const entry of entries) {
      running += 1;
      entry.cumulative = running;
    }
  }

  return ledger;
}

function getTeamScheduleDates(
  ledger: TeamGameLedger,
  teamId: number | null,
  seasonId: number
): string[] | null {
  if (!teamId) return null;
  const entries = ledger[`${teamId}:${seasonId}`];
  return entries ? entries.map((entry) => entry.date) : null;
}

function initAccumulator(): RollingAccumulator {
  const windows: RollingAccumulator["windows"] = {
    3: { values: [], sum: 0, count: 0 },
    5: { values: [], sum: 0, count: 0 },
    10: { values: [], sum: 0, count: 0 },
    20: { values: [], sum: 0, count: 0 }
  };
  return { sumAll: 0, countAll: 0, windows };
}

function getSeasonWindowKey(season: number): number {
  if (!Number.isFinite(season)) return season;
  return season >= 10000000 ? Math.floor(season / 10000) : season;
}

function toStoredTotal(sum: number, count: number): number | null {
  if (count <= 0) return null;
  return Number(sum.toFixed(6));
}

function getRollingSimpleTotalSnapshot(acc: RollingAccumulator): {
  all: number | null;
  windows: Record<RollingWindow, number | null>;
} {
  return {
    all: toStoredTotal(acc.sumAll, acc.countAll),
    windows: ROLLING_WINDOWS.reduce<Record<RollingWindow, number | null>>(
      (result, size) => {
        result[size] = toStoredTotal(acc.windows[size].sum, acc.windows[size].count);
        return result;
      },
      {} as Record<RollingWindow, number | null>
    )
  };
}

function getHistoricalSimpleTotalSnapshot(
  acc: ReturnType<typeof createHistoricalAverageAccumulator>,
  currentSeason: number
): {
  season: number | null;
  threeYear: number | null;
  career: number | null;
} {
  const currentSeasonKey = getSeasonWindowKey(currentSeason);
  const seasonBucket = acc.bySeason.get(currentSeason);
  let threeYearSum = 0;
  let threeYearCount = 0;

  for (const [season, bucket] of acc.bySeason.entries()) {
    const seasonKey = getSeasonWindowKey(season);
    if (seasonKey < currentSeasonKey - 2 || seasonKey > currentSeasonKey) {
      continue;
    }
    threeYearSum += bucket.sum;
    threeYearCount += bucket.count;
  }

  return {
    season: seasonBucket ? toStoredTotal(seasonBucket.sum, seasonBucket.count) : null,
    threeYear: toStoredTotal(threeYearSum, threeYearCount),
    career: toStoredTotal(acc.careerSum, acc.careerCount)
  };
}

function applyCanonicalScopedSnapshotOutputs(
  output: Record<string, number | null>,
  metricKey: string,
  rollingSnapshot: {
    all: number | null;
    windows: Record<RollingWindow, number | null>;
  },
  historicalSnapshot: {
    season: number | null;
    threeYear: number | null;
    career: number | null;
  }
): void {
  output[`${metricKey}_all`] = rollingSnapshot.all;
  output[`${metricKey}_season`] = historicalSnapshot.season;
  output[`${metricKey}_3ya`] = historicalSnapshot.threeYear;
  output[`${metricKey}_career`] = historicalSnapshot.career;

  ROLLING_WINDOWS.forEach((size) => {
    output[`${metricKey}_last${size}`] = rollingSnapshot.windows[size];
  });
}

function getSupportAccumulatorTotal(
  acc: Record<string, RollingAccumulator>,
  key: string,
  size?: RollingWindow
): number | null {
  const target = acc[key];
  if (!target) return null;
  if (size) {
    return toStoredTotal(target.windows[size].sum, target.windows[size].count);
  }
  return toStoredTotal(target.sumAll, target.countAll);
}

function getHistoricalSupportAccumulatorTotal(
  acc: Record<string, ReturnType<typeof createHistoricalAverageAccumulator>>,
  key: string,
  currentSeason: number,
  scope: "season" | "threeYear" | "career"
): number | null {
  const target = acc[key];
  if (!target) return null;
  const snapshot = getHistoricalSimpleTotalSnapshot(target, currentSeason);
  if (scope === "season") return snapshot.season;
  if (scope === "threeYear") return snapshot.threeYear;
  return snapshot.career;
}

function getDerivedGoalsAgainstValue(totals: RatioComponentTotals): number | null {
  if (totals.count <= 0 || totals.secondaryDenominator <= 0) return null;
  return Number((totals.secondaryDenominator - totals.secondaryNumerator).toFixed(6));
}

function getRatioComponentValue(
  totals: RatioComponentTotals,
  key: keyof RatioComponentTotals
): number | null {
  if (totals.count <= 0) return null;
  return Number(totals[key].toFixed(6));
}

function applyRatioSupportOutputs(
  output: Record<string, number | null>,
  metricKey: string,
  rollingComponents: {
    all: RatioComponentTotals;
    windows: Record<RollingWindow, RatioComponentTotals>;
  },
  historicalComponents: {
    season: RatioComponentTotals;
    threeYear: RatioComponentTotals;
    career: RatioComponentTotals;
  },
  historicalSimpleMetricsState: Record<
    string,
    ReturnType<typeof createHistoricalAverageAccumulator>
  >,
  supportMetricsState: Record<string, RollingAccumulator>,
  historicalSupportMetricsState: Record<
    string,
    ReturnType<typeof createHistoricalAverageAccumulator>
  >,
  currentSeason: number
): void {
  const setWindowPair = (
    firstPrefix: string,
    secondPrefix: string,
    firstKey: keyof RatioComponentTotals,
    secondKey: keyof RatioComponentTotals
  ) => {
    output[`${firstPrefix}_all`] = getRatioComponentValue(
      rollingComponents.all,
      firstKey
    );
    output[`${secondPrefix}_all`] = getRatioComponentValue(
      rollingComponents.all,
      secondKey
    );

    ROLLING_WINDOWS.forEach((size) => {
      output[`${
        firstPrefix
      }_last${size}`] = getRatioComponentValue(rollingComponents.windows[size], firstKey);
      output[`${
        secondPrefix
      }_last${size}`] = getRatioComponentValue(
        rollingComponents.windows[size],
        secondKey
      );
    });

    output[`${firstPrefix}_season`] = getRatioComponentValue(
      historicalComponents.season,
      firstKey
    );
    output[`${secondPrefix}_season`] = getRatioComponentValue(
      historicalComponents.season,
      secondKey
    );
    output[`${firstPrefix}_3ya`] = getRatioComponentValue(
      historicalComponents.threeYear,
      firstKey
    );
    output[`${secondPrefix}_3ya`] = getRatioComponentValue(
      historicalComponents.threeYear,
      secondKey
    );
    output[`${firstPrefix}_career`] = getRatioComponentValue(
      historicalComponents.career,
      firstKey
    );
    output[`${secondPrefix}_career`] = getRatioComponentValue(
      historicalComponents.career,
      secondKey
    );
  };

  switch (metricKey) {
    case "primary_points_pct":
      setWindowPair(
        "primary_points_pct_primary_points",
        "primary_points_pct_points",
        "numerator",
        "denominator"
      );
      return;
    case "ipp":
      setWindowPair("ipp_points", "ipp_on_ice_goals_for", "numerator", "denominator");
      return;
    case "on_ice_sh_pct":
      setWindowPair(
        "on_ice_sh_pct_goals_for",
        "on_ice_sh_pct_shots_for",
        "numerator",
        "denominator"
      );
      return;
    case "pp_share_pct":
      setWindowPair(
        "pp_share_pct_player_pp_toi",
        "pp_share_pct_team_pp_toi",
        "numerator",
        "denominator"
      );
      return;
    case "pdo":
      output.pdo_goals_for_all = getRatioComponentValue(
        rollingComponents.all,
        "numerator"
      );
      output.pdo_shots_for_all = getRatioComponentValue(
        rollingComponents.all,
        "denominator"
      );
      output.pdo_shots_against_all = getRatioComponentValue(
        rollingComponents.all,
        "secondaryDenominator"
      );
      output.pdo_goals_against_all = getDerivedGoalsAgainstValue(rollingComponents.all);
      ROLLING_WINDOWS.forEach((size) => {
        output[`pdo_goals_for_last${size}`] = getRatioComponentValue(
          rollingComponents.windows[size],
          "numerator"
        );
        output[`pdo_shots_for_last${size}`] = getRatioComponentValue(
          rollingComponents.windows[size],
          "denominator"
        );
        output[`pdo_shots_against_last${size}`] = getRatioComponentValue(
          rollingComponents.windows[size],
          "secondaryDenominator"
        );
        output[`pdo_goals_against_last${size}`] = getDerivedGoalsAgainstValue(
          rollingComponents.windows[size]
        );
      });
      output.pdo_goals_for_season = getRatioComponentValue(
        historicalComponents.season,
        "numerator"
      );
      output.pdo_shots_for_season = getRatioComponentValue(
        historicalComponents.season,
        "denominator"
      );
      output.pdo_shots_against_season = getRatioComponentValue(
        historicalComponents.season,
        "secondaryDenominator"
      );
      output.pdo_goals_against_season = getDerivedGoalsAgainstValue(
        historicalComponents.season
      );
      output.pdo_goals_for_3ya = getRatioComponentValue(
        historicalComponents.threeYear,
        "numerator"
      );
      output.pdo_shots_for_3ya = getRatioComponentValue(
        historicalComponents.threeYear,
        "denominator"
      );
      output.pdo_shots_against_3ya = getRatioComponentValue(
        historicalComponents.threeYear,
        "secondaryDenominator"
      );
      output.pdo_goals_against_3ya = getDerivedGoalsAgainstValue(
        historicalComponents.threeYear
      );
      output.pdo_goals_for_career = getRatioComponentValue(
        historicalComponents.career,
        "numerator"
      );
      output.pdo_shots_for_career = getRatioComponentValue(
        historicalComponents.career,
        "denominator"
      );
      output.pdo_shots_against_career = getRatioComponentValue(
        historicalComponents.career,
        "secondaryDenominator"
      );
      output.pdo_goals_against_career = getDerivedGoalsAgainstValue(
        historicalComponents.career
      );
      return;
    case "oz_start_pct":
      output.oz_start_pct_off_zone_starts_all = getRatioComponentValue(
        rollingComponents.all,
        "numerator"
      );
      output.oz_start_pct_def_zone_starts_all =
        rollingComponents.all.denominator > 0
          ? Number(
              (rollingComponents.all.denominator - rollingComponents.all.numerator).toFixed(
                6
              )
            )
          : null;
      output.oz_start_pct_neutral_zone_starts_all = getSupportAccumulatorTotal(
        supportMetricsState,
        "oz_start_neutral_zone_starts"
      );
      ROLLING_WINDOWS.forEach((size) => {
        const components = rollingComponents.windows[size];
        output[`oz_start_pct_off_zone_starts_last${size}`] = getRatioComponentValue(
          components,
          "numerator"
        );
        output[`oz_start_pct_def_zone_starts_last${size}`] =
          components.denominator > 0
            ? Number((components.denominator - components.numerator).toFixed(6))
            : null;
        output[`oz_start_pct_neutral_zone_starts_last${size}`] =
          getSupportAccumulatorTotal(
            supportMetricsState,
            "oz_start_neutral_zone_starts",
            size
          );
      });
      output.oz_start_pct_off_zone_starts_season = getRatioComponentValue(
        historicalComponents.season,
        "numerator"
      );
      output.oz_start_pct_def_zone_starts_season =
        historicalComponents.season.denominator > 0
          ? Number(
              (
                historicalComponents.season.denominator -
                historicalComponents.season.numerator
              ).toFixed(6)
            )
          : null;
      output.oz_start_pct_neutral_zone_starts_season =
        getHistoricalSupportAccumulatorTotal(
          historicalSupportMetricsState,
          "oz_start_neutral_zone_starts",
          currentSeason,
          "season"
        );
      output.oz_start_pct_off_zone_starts_3ya = getRatioComponentValue(
        historicalComponents.threeYear,
        "numerator"
      );
      output.oz_start_pct_def_zone_starts_3ya =
        historicalComponents.threeYear.denominator > 0
          ? Number(
              (
                historicalComponents.threeYear.denominator -
                historicalComponents.threeYear.numerator
              ).toFixed(6)
            )
          : null;
      output.oz_start_pct_neutral_zone_starts_3ya =
        getHistoricalSupportAccumulatorTotal(
          historicalSupportMetricsState,
          "oz_start_neutral_zone_starts",
          currentSeason,
          "threeYear"
        );
      output.oz_start_pct_off_zone_starts_career = getRatioComponentValue(
        historicalComponents.career,
        "numerator"
      );
      output.oz_start_pct_def_zone_starts_career =
        historicalComponents.career.denominator > 0
          ? Number(
              (
                historicalComponents.career.denominator -
                historicalComponents.career.numerator
              ).toFixed(6)
            )
          : null;
      output.oz_start_pct_neutral_zone_starts_career =
        getHistoricalSupportAccumulatorTotal(
          historicalSupportMetricsState,
          "oz_start_neutral_zone_starts",
          currentSeason,
          "career"
        );
      return;
    case "shooting_pct":
    case "cf_pct":
    case "ff_pct":
    case "sog_per_60":
    case "ixg_per_60":
    case "shot_attempts_per_60":
    case "goals_per_60":
    case "assists_per_60":
    case "penalties_drawn_per_60":
    case "penalties_taken_per_60":
    case "primary_assists_per_60":
    case "secondary_assists_per_60":
    case "hits_per_60":
    case "blocks_per_60":
      break;
    default:
      return;
  }

  const simpleSupportPairs: Record<
    string,
    {
      numeratorPrefix: string;
      denominatorPrefix: string;
      /** The stored second field is denominator − numerator (CA = (CF+CA) − CF). */
      denominatorIsComplement?: boolean;
    }
  > = {
    shooting_pct: {
      numeratorPrefix: "shooting_pct_goals",
      denominatorPrefix: "shooting_pct_shots"
    },
    cf_pct: {
      numeratorPrefix: "cf_pct_cf",
      denominatorPrefix: "cf_pct_ca",
      denominatorIsComplement: true
    },
    ff_pct: {
      numeratorPrefix: "ff_pct_ff",
      denominatorPrefix: "ff_pct_fa",
      denominatorIsComplement: true
    },
    sog_per_60: {
      numeratorPrefix: "sog_per_60_shots",
      denominatorPrefix: "sog_per_60_toi_seconds"
    },
    ixg_per_60: {
      numeratorPrefix: "ixg_per_60_ixg",
      denominatorPrefix: "ixg_per_60_toi_seconds"
    },
    shot_attempts_per_60: {
      numeratorPrefix: "shot_attempts_per_60_shot_attempts",
      denominatorPrefix: "shot_attempts_per_60_toi_seconds"
    },
    goals_per_60: {
      numeratorPrefix: "goals_per_60_goals",
      denominatorPrefix: "goals_per_60_toi_seconds"
    },
    assists_per_60: {
      numeratorPrefix: "assists_per_60_assists",
      denominatorPrefix: "assists_per_60_toi_seconds"
    },
    penalties_drawn_per_60: {
      numeratorPrefix: "penalties_drawn_per_60_penalties_drawn",
      denominatorPrefix: "penalties_drawn_per_60_toi_seconds"
    },
    penalties_taken_per_60: {
      numeratorPrefix: "penalties_taken_per_60_penalties_taken",
      denominatorPrefix: "penalties_taken_per_60_toi_seconds"
    },
    primary_assists_per_60: {
      numeratorPrefix: "primary_assists_per_60_primary_assists",
      denominatorPrefix: "primary_assists_per_60_toi_seconds"
    },
    secondary_assists_per_60: {
      numeratorPrefix: "secondary_assists_per_60_secondary_assists",
      denominatorPrefix: "secondary_assists_per_60_toi_seconds"
    },
    hits_per_60: {
      numeratorPrefix: "hits_per_60_hits",
      denominatorPrefix: "hits_per_60_toi_seconds"
    },
    blocks_per_60: {
      numeratorPrefix: "blocks_per_60_blocks",
      denominatorPrefix: "blocks_per_60_toi_seconds"
    }
  };

  const pair = simpleSupportPairs[metricKey];
  if (!pair) return;

  // Rule 13: the season/3ya/career pair comes from the ratio's own paired
  // components, accumulated from the same observations as the published
  // ratio, not from independent count and TOI accumulators.
  const pairComponent = (
    totals: RatioComponentTotals,
    side: "numerator" | "denominator"
  ): number | null => {
    const numerator = getRatioComponentValue(totals, "numerator");
    if (side === "numerator") return numerator;
    const denominator = getRatioComponentValue(totals, "denominator");
    if (!pair.denominatorIsComplement) return denominator;
    return numerator == null || denominator == null
      ? null
      : Number((denominator - numerator).toFixed(6));
  };

  for (const [suffix, totals] of [
    ["season", historicalComponents.season],
    ["3ya", historicalComponents.threeYear],
    ["career", historicalComponents.career]
  ] as const) {
    output[`${pair.numeratorPrefix}_${suffix}`] = pairComponent(totals, "numerator");
    output[`${pair.denominatorPrefix}_${suffix}`] = pairComponent(
      totals,
      "denominator"
    );
  }
}

function createEmptySourceTrackingSummary(): SourceTrackingSummary {
  return {
    missingSources: {
      counts: 0,
      rates: 0,
      countsOi: 0,
      pp: 0,
      ppUnit: 0,
      line: 0,
      lineAssignment: 0,
      knownGameId: 0
    },
    wgoFallbacks: {
      goals: 0,
      assists: 0,
      primary_assists: 0,
      secondary_assists: 0,
      shots: 0,
      hits: 0,
      blocks: 0,
      points: 0,
      ixg: 0
    },
    rateReconstructions: {
      sog_per_60: 0,
      ixg_per_60: 0
    },
    ixgPer60Sources: {
      counts_raw: 0,
      wgo_raw: 0,
      rate_reconstruction: 0,
      unavailable: 0
    },
    toiSources: {
      counts: 0,
      counts_oi: 0,
      rates: 0,
      fallback: 0,
      wgo: 0,
      none: 0
    },
    toiFallbackSeeds: {
      counts: 0,
      counts_oi: 0,
      wgo: 0,
      none: 0
    },
    toiTrustTiers: {
      authoritative: 0,
      supplementary: 0,
      fallback: 0,
      none: 0
    },
    toiWgoNormalizations: {
      minutes_to_seconds: 0,
      already_seconds: 0,
      missing: 0,
      invalid: 0
    },
    toiSuspiciousReasons: {
      non_finite: 0,
      non_positive: 0,
      above_max_seconds: 0
    }
  };
}

function mergeSourceTrackingSummary(
  target: SourceTrackingSummary,
  incoming: SourceTrackingSummary
): void {
  for (const key of Object.keys(
    target.missingSources
  ) as (keyof SourceTrackingSummary["missingSources"])[]) {
    target.missingSources[key] += incoming.missingSources[key];
  }
  for (const key of Object.keys(
    target.wgoFallbacks
  ) as (keyof SourceTrackingSummary["wgoFallbacks"])[]) {
    target.wgoFallbacks[key] += incoming.wgoFallbacks[key];
  }
  for (const key of Object.keys(
    target.rateReconstructions
  ) as (keyof SourceTrackingSummary["rateReconstructions"])[]) {
    target.rateReconstructions[key] += incoming.rateReconstructions[key];
  }
  for (const key of Object.keys(
    target.ixgPer60Sources
  ) as IxgPer60ResolutionSource[]) {
    target.ixgPer60Sources[key] += incoming.ixgPer60Sources[key];
  }
  for (const key of Object.keys(target.toiSources) as ToiSource[]) {
    target.toiSources[key] += incoming.toiSources[key];
  }
  for (const key of Object.keys(
    target.toiFallbackSeeds
  ) as PlayerGameSourceContext["fallbackToiSource"][]) {
    target.toiFallbackSeeds[key] += incoming.toiFallbackSeeds[key];
  }
  for (const key of Object.keys(
    target.toiTrustTiers
  ) as PlayerGameSourceContext["toiTrustTier"][]) {
    target.toiTrustTiers[key] += incoming.toiTrustTiers[key];
  }
  for (const key of Object.keys(
    target.toiWgoNormalizations
  ) as PlayerGameSourceContext["wgoToiNormalization"][]) {
    target.toiWgoNormalizations[key] += incoming.toiWgoNormalizations[key];
  }
  for (const key of Object.keys(
    target.toiSuspiciousReasons
  ) as RollingPlayerToiSuspiciousReason[]) {
    target.toiSuspiciousReasons[key] += incoming.toiSuspiciousReasons[key];
  }
}

function updateAccumulator(
  acc: RollingAccumulator,
  value: number | null
): void {
  if (value === null || Number.isNaN(value)) {
    return;
  }
  acc.sumAll += value;
  acc.countAll += 1;
  ROLLING_WINDOWS.forEach((size) => {
    const window = acc.windows[size];
    window.values.push(value);
    window.sum += value;
    window.count += 1;
    if (window.values.length > size) {
      const removed = window.values.shift();
      if (removed !== undefined) {
        window.sum -= removed;
        window.count -= 1;
      }
    }
  });
}

function buildRunSummary(args: RollingPlayerRunSummary): RollingPlayerRunSummary {
  return {
    rowsUpserted: args.rowsUpserted,
    processedPlayers: args.processedPlayers,
    playersWithRows: args.playersWithRows,
    coverageWarnings: args.coverageWarnings,
    suspiciousOutputWarnings: args.suspiciousOutputWarnings,
    unknownGameIds: args.unknownGameIds,
    freshnessBlockers: args.freshnessBlockers,
    sourceTracking: args.sourceTracking,
    lastProcessedPlayerId: args.lastProcessedPlayerId ?? null,
    nextResumeFrom: args.nextResumeFrom ?? null,
    abandonedPlayerCount: args.abandonedPlayerCount ?? 0,
    identityRefusals: args.identityRefusals ?? [],
    totalPlayersAfterResumeFilter: args.totalPlayersAfterResumeFilter ?? 0,
    remainingPlayerCount: args.remainingPlayerCount ?? 0,
    stoppedReason: args.stoppedReason
  };
}

function countFreshnessBlockers(
  blockers: ReturnType<typeof summarizeSourceTailFreshness>["blockers"]
): number {
  return Object.values(blockers).filter((value) => value > 0).length;
}

function didPlayerCountAsAppearance(
  strength: StrengthState,
  game: PlayerGameData
): boolean {
  if (strength === "all") {
    return true;
  }

  const toiSeconds = getToiSeconds(game);
  return toiSeconds != null && toiSeconds > 0;
}

type GpOutputCompatibilityMode = {
  semanticType: AvailabilitySemanticType;
  emitAvailabilityAliases: boolean;
  legacyGpFieldMode:
    | "derived_aliases_from_canonical_availability"
    | "legacy_gp_fields_only_until_participation_schema";
};

// Compatibility inventory:
// - `gp_pct_*` and `gp_pct_avg_*` remain compatibility aliases while
//   availability fields migrate to the canonical participation/availability
//   contract.
// - Split-strength rows still use legacy GP-family storage because those rows
//   represent positive-TOI participation, not ordinary games played.
// - Remove these aliases only after the participation schema task replaces the
//   remaining GP-family consumers.

function getGpOutputCompatibilityMode(
  strength: StrengthState
): GpOutputCompatibilityMode {
  if (strength === "all") {
    return {
      semanticType:
        ROLLING_PLAYER_AVAILABILITY_CONTRACT.intendedReplacement.allStrength
          .semanticType,
      emitAvailabilityAliases: true,
      legacyGpFieldMode: "derived_aliases_from_canonical_availability"
    };
  }

  return {
    semanticType:
      ROLLING_PLAYER_AVAILABILITY_CONTRACT.intendedReplacement.splitStrength
        .semanticType,
    emitAvailabilityAliases: false,
    legacyGpFieldMode: "legacy_gp_fields_only_until_participation_schema"
  };
}

function applyLegacyGpAliases(
  output: Record<string, number | null>,
  historicalGpPctSnapshot: ReturnType<typeof getHistoricalGpPctSnapshot>,
  rollingGpPctSnapshot: ReturnType<typeof getRollingGpPctSnapshot>,
  mode: GpOutputCompatibilityMode
): void {
  if (mode.legacyGpFieldMode === "derived_aliases_from_canonical_availability") {
    // These legacy columns are transitional aliases only. `gp_pct_avg_*` does
    // not describe a distinct averaging pass; it mirrors the canonical
    // availability fields until schema cleanup removes the duplicate surface.
    output.gp_pct_total_all = output.season_availability_pct;
    output.gp_pct_avg_all = output.gp_pct_total_all;
    output.gp_pct_avg_season = output.season_availability_pct;
    output.gp_pct_avg_3ya = output.three_year_availability_pct;
    output.gp_pct_avg_career = output.career_availability_pct;

    ROLLING_WINDOWS.forEach((size) => {
      output[`gp_pct_total_last${size}`] =
        output[`availability_pct_last${size}_team_games`];
      output[`gp_pct_avg_last${size}`] = output[`gp_pct_total_last${size}`];
    });
    return;
  }

  output.gp_pct_total_all = historicalGpPctSnapshot.season;
  output.gp_pct_avg_all = output.gp_pct_total_all;
  output.gp_pct_avg_season = historicalGpPctSnapshot.season;
  output.gp_pct_avg_3ya = historicalGpPctSnapshot.threeYear;
  output.gp_pct_avg_career = historicalGpPctSnapshot.career;

  ROLLING_WINDOWS.forEach((size) => {
    const window = rollingGpPctSnapshot.windows[size];
    output[`gp_pct_total_last${size}`] = window.ratio;
    output[`gp_pct_avg_last${size}`] = output[`gp_pct_total_last${size}`];
  });
}

function applyGpOutputs(
  output: Record<string, number | null>,
  historicalGpPctSnapshot: ReturnType<typeof getHistoricalGpPctSnapshot>,
  rollingGpPctSnapshot: ReturnType<typeof getRollingGpPctSnapshot>,
  strength: StrengthState
): void {
  const mode = getGpOutputCompatibilityMode(strength);

  output.games_played = historicalGpPctSnapshot.seasonPlayerGames;
  output.team_games_played = historicalGpPctSnapshot.seasonTeamGames;
  // Raw numerator / denominator support fields stay populated for every
  // strength state so traded-player scope, missed games, and split-strength
  // participation windows can be audited directly from stored rows.
  output.season_games_played = historicalGpPctSnapshot.seasonPlayerGames;
  output.season_team_games_available = historicalGpPctSnapshot.seasonTeamGames;
  output.three_year_games_played = historicalGpPctSnapshot.threeYearPlayerGames;
  output.three_year_team_games_available =
    historicalGpPctSnapshot.threeYearTeamGames;
  output.career_games_played = historicalGpPctSnapshot.careerPlayerGames;
  output.career_team_games_available = historicalGpPctSnapshot.careerTeamGames;

  if (mode.emitAvailabilityAliases) {
    // All-strength rows use the replacement availability aliases directly.
    output.season_availability_pct = historicalGpPctSnapshot.season;
    output.three_year_availability_pct = historicalGpPctSnapshot.threeYear;
    output.career_availability_pct = historicalGpPctSnapshot.career;
  } else {
    // Split strengths are still stored through legacy GP fields during the
    // transition. Their ratios mean state participation with positive TOI, not
    // ordinary games played, so suppress the availability-named aliases until
    // the participation schema lands in a later migration task.
    output.season_availability_pct = null;
    output.three_year_availability_pct = null;
    output.career_availability_pct = null;
  }

  output.season_participation_games = mode.emitAvailabilityAliases
    ? null
    : historicalGpPctSnapshot.seasonPlayerGames;
  output.three_year_participation_games = mode.emitAvailabilityAliases
    ? null
    : historicalGpPctSnapshot.threeYearPlayerGames;
  output.career_participation_games = mode.emitAvailabilityAliases
    ? null
    : historicalGpPctSnapshot.careerPlayerGames;
  output.season_participation_pct = mode.emitAvailabilityAliases
    ? null
    : historicalGpPctSnapshot.season;
  output.three_year_participation_pct = mode.emitAvailabilityAliases
    ? null
    : historicalGpPctSnapshot.threeYear;
  output.career_participation_pct = mode.emitAvailabilityAliases
    ? null
    : historicalGpPctSnapshot.career;

  ROLLING_WINDOWS.forEach((size) => {
    const window = rollingGpPctSnapshot.windows[size];
    output[`games_played_last${size}_team_games`] = window.playerGames;
    output[`team_games_available_last${size}`] = window.teamGames;
    output[`participation_games_last${size}_team_games`] = mode.emitAvailabilityAliases
      ? null
      : window.playerGames;
    output[`availability_pct_last${size}_team_games`] = mode.emitAvailabilityAliases
      ? window.ratio
      : null;
    output[`participation_pct_last${size}_team_games`] = mode.emitAvailabilityAliases
      ? null
      : window.ratio;
  });

  applyLegacyGpAliases(output, historicalGpPctSnapshot, rollingGpPctSnapshot, mode);
}

function deriveOutputs(
  simpleMetricsState: Record<string, RollingAccumulator>,
  ratioMetricsState: Record<string, RatioRollingAccumulator>,
  supportMetricsState: Record<string, RollingAccumulator>,
  historicalSimpleMetricsState: Record<
    string,
    ReturnType<typeof createHistoricalAverageAccumulator>
  >,
  historicalSupportMetricsState: Record<
    string,
    ReturnType<typeof createHistoricalAverageAccumulator>
  >,
  historicalRatioMetricsState: Record<string, HistoricalRatioAccumulator>,
  historicalGpPctSnapshot: ReturnType<typeof getHistoricalGpPctSnapshot>,
  rollingGpPctSnapshot: ReturnType<typeof getRollingGpPctSnapshot>,
  currentSeason: number,
  strength: StrengthState
) {
  const output: Record<string, number | null> = {};
  // Availability outputs are being migrated away from the legacy `gp_pct_*`
  // family. The canonical replacement contract is shared in
  // `rollingPlayerAvailabilityContract.ts`; legacy `gp_pct_*` fields remain as
  // compatibility aliases until later schema tasks complete the transition.
  // Split-strength rows intentionally suppress availability-named aliases here
  // because those rows represent positive-TOI participation, not ordinary
  // player availability.
  for (const metric of METRICS) {
    if (metric.aggregation === "ratio") {
      const acc = ratioMetricsState[metric.key];
      if (!acc) continue;
      const snapshot = getRatioRollingSnapshot(acc, metric.ratioSpec);
      const componentSnapshot = getRatioRollingComponentSnapshot(acc);
      output[`${metric.key}_total_all`] = snapshot.all;
      output[`${metric.key}_avg_all`] = snapshot.all;

      const historical = historicalRatioMetricsState[metric.key];
      const historicalSnapshot = getHistoricalRatioSnapshot(
        historical,
        currentSeason,
        metric.ratioSpec
      );
      const historicalComponentSnapshot = getHistoricalRatioComponentSnapshot(
        historical,
        currentSeason
      );
      output[`${metric.key}_avg_season`] = historicalSnapshot.season;
      output[`${metric.key}_avg_3ya`] = historicalSnapshot.threeYear;
      output[`${metric.key}_avg_career`] = historicalSnapshot.career;

      ROLLING_WINDOWS.forEach((size) => {
        output[`${metric.key}_total_last${size}`] = snapshot.windows[size];
        output[`${metric.key}_avg_last${size}`] = snapshot.windows[size];
      });
      applyCanonicalScopedSnapshotOutputs(
        output,
        metric.key,
        snapshot,
        historicalSnapshot
      );
      applyRatioSupportOutputs(
        output,
        metric.key,
        componentSnapshot,
        historicalComponentSnapshot,
        historicalSimpleMetricsState,
        supportMetricsState,
        historicalSupportMetricsState,
        currentSeason
      );
      continue;
    }

    const acc = simpleMetricsState[metric.key];
    if (!acc) continue;
    const totalAll = Number(acc.sumAll) || 0;
    output[`${metric.key}_total_all`] =
      acc.countAll > 0 ? Number(totalAll.toFixed(6)) : null;
    output[`${metric.key}_avg_all`] =
      acc.countAll > 0 ? Number((totalAll / acc.countAll).toFixed(6)) : null;
    const historical = historicalSimpleMetricsState[metric.key];
    const historicalSnapshot = getHistoricalAverageSnapshot(historical, currentSeason);
    output[`${metric.key}_avg_season`] = historicalSnapshot.season;
    output[`${metric.key}_avg_3ya`] = historicalSnapshot.threeYear;
    output[`${metric.key}_avg_career`] = historicalSnapshot.career;
    ROLLING_WINDOWS.forEach((size) => {
      const window = acc.windows[size];
      const windowSum = Number(window.sum) || 0;
      output[`${metric.key}_total_last${size}`] =
        window.count > 0 ? Number(windowSum.toFixed(6)) : null;
      output[`${metric.key}_avg_last${size}`] =
        window.count > 0 ? Number((windowSum / window.count).toFixed(6)) : null;
    });
  }
  // Season availability is intentionally player-season scoped across all team
  // stints represented in the accumulator. It should not collapse to the
  // current team only after a trade.
  applyGpOutputs(output, historicalGpPctSnapshot, rollingGpPctSnapshot, strength);
  return output;
}

async function fetchGames(): Promise<GameRow[]> {
  const rows: GameRow[] = [];
  const pageSize = 1000;
  let from = 0;
  while (true) {
    const chunk = await executeWithRetry<GameRow[]>(
      `games chunk offset:${from}`,
      async () => {
        const { data, error } = await supabase
          .from("games")
          .select("id, date, homeTeamId, awayTeamId, seasonId, type")
          .order("date", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        return (data ?? []) as GameRow[];
      }
    );
    if (!chunk.length) break;
    rows.push(...chunk);
    if (chunk.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

async function fetchWgoRowsForPlayer(
  playerId: number,
  options: FetchOptions
): Promise<WgoSkaterRow[]> {
  const rows: WgoSkaterRow[] = [];
  const pageSize = 1000;
  let from = 0;

  while (true) {
    let query = supabase
      .from("wgo_skater_stats")
      .select(
        "player_id, game_id, date, season_id, team_abbrev, current_team_abbreviation, goals, assists, total_primary_assists, total_secondary_assists, shots, shooting_percentage, hits, blocked_shots, points, pp_points, pp_goals, pp_toi, pp_toi_pct_per_game, toi_per_game, es_toi_per_game, pp_toi_per_game, sh_toi_per_game, toi_per_game_5v5"
      )
      .eq("player_id", playerId)
      .order("date", { ascending: true })
      .order("game_id", { ascending: true, nullsFirst: true })
      .range(from, from + pageSize - 1);

    if (options.season) {
      query = query.eq("season_id", options.season);
    }
    if (options.startDate) {
      query = query.gte("date", options.startDate);
    }
    if (options.endDate) {
      query = query.lte("date", options.endDate);
    }

    const data = await executeWithRetry<WgoSkaterRow[]>(
      `wgo player:${playerId} offset:${from}`,
      async () => {
        const { data, error } = await query;
        if (error) throw error;
        return ((data ?? []) as WgoSkaterRow[]).map((row) =>
          normalizeNumericFields(row)
        );
      }
    );
    if (!data.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }

  return rows;
}

async function fetchPlayerIds(options: FetchOptions): Promise<number[]> {
  if (options.playerId) return [options.playerId];
  if (shouldUseDateScopedPlayerSelection(options)) {
    return fetchDateScopedPlayerIds(options);
  }
  const ids: number[] = [];
  const pageSize = 1000;
  let from = 0;

  while (true) {
    const data = await executeWithRetry<{ id: number }[]>(
      `players offset:${from}`,
      async () => {
        const { data, error } = await supabase
          .from("players")
          .select("id")
          .neq("position", "G")
          .order("id", { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        return (data ?? []) as { id: number }[];
      }
    );
    if (!data.length) break;
    ids.push(
      ...data.map((row) => row.id).filter((id) => typeof id === "number")
    );
    if (data.length < pageSize) break;
    from += pageSize;
  }

  return normalizePlayerIdList(ids);
}

function shouldUseDateScopedPlayerSelection(options: FetchOptions): boolean {
  return (
    options.playerId === undefined &&
    !options.forceFullRefresh &&
    (options.startDate !== undefined || options.endDate !== undefined)
  );
}

// `season` and `startDate` bound which games get rows written, never the
// history read: `_all`, `_3ya`, `_career` and GP% need every earlier game.
function buildPlayerHistoryReadOptions(options: FetchOptions): FetchOptions {
  const historyOptions = { ...options };
  delete historyOptions.season;
  delete historyOptions.startDate;
  return historyOptions;
}

function isWithinRequestedWriteWindow(
  gameDate: string,
  gameSeason: number,
  options: FetchOptions
): boolean {
  if (options.season && gameSeason !== options.season) return false;
  if (options.startDate && gameDate < options.startDate) return false;
  if (options.endDate && gameDate > options.endDate) return false;
  return true;
}

function normalizePlayerIdList(ids: number[]): number[] {
  return Array.from(new Set(ids)).sort((a, b) => a - b);
}

async function fetchDateScopedPlayerIds(options: FetchOptions): Promise<number[]> {
  const wgoPlayerIds: number[] = [];
  const pageSize = 1000;
  let from = 0;

  while (true) {
    const data = await executeWithRetry<{ player_id: number | null }[]>(
      `wgo-player-ids offset:${from}`,
      async () => {
        let query = supabase
          .from("wgo_skater_stats")
          .select("player_id")
          .order("player_id", { ascending: true })
          .order("date", { ascending: true })
          .range(from, from + pageSize - 1);

        if (options.season) {
          query = query.eq("season_id", options.season);
        }
        if (options.startDate) {
          query = query.gte("date", options.startDate);
        }
        if (options.endDate) {
          query = query.lte("date", options.endDate);
        }

        const { data, error } = await query;
        if (error) throw error;
        return (data ?? []) as { player_id: number | null }[];
      }
    );

    if (!data.length) break;
    wgoPlayerIds.push(
      ...data
        .map((row) => row.player_id)
        .filter((playerId): playerId is number => typeof playerId === "number")
    );
    if (data.length < pageSize) break;
    from += pageSize;
  }

  const uniqueWgoPlayerIds = normalizePlayerIdList(wgoPlayerIds);
  if (!uniqueWgoPlayerIds.length) {
    return [];
  }

  const nonGoalieIds: number[] = [];
  const chunkSize = 500;
  for (let index = 0; index < uniqueWgoPlayerIds.length; index += chunkSize) {
    const chunk = uniqueWgoPlayerIds.slice(index, index + chunkSize);
    const data = await executeWithRetry<{ id: number }[]>(
      `players-by-id chunk:${Math.floor(index / chunkSize) + 1}`,
      async () => {
        const { data, error } = await supabase
          .from("players")
          .select("id")
          .in("id", chunk)
          .neq("position", "G")
          .order("id", { ascending: true });
        if (error) throw error;
        return (data ?? []) as { id: number }[];
      }
    );
    nonGoalieIds.push(
      ...data.map((row) => row.id).filter((id) => typeof id === "number")
    );
  }

  return normalizePlayerIdList(nonGoalieIds);
}

function shouldWarnAboutDisabledImplicitAutoResume(options: FetchOptions): boolean {
  return (
    options.resumePlayerId === undefined &&
    !options.forceFullRefresh &&
    options.playerId === undefined &&
    options.season === undefined &&
    options.startDate === undefined &&
    options.endDate === undefined
  );
}

function filterPlayerIdsForResume(
  playerIds: number[],
  resumePlayerId?: number
): number[] {
  return resumePlayerId !== undefined
    ? playerIds.filter((id) => id > resumePlayerId)
    : playerIds;
}

async function fetchCounts(
  tableName: string,
  playerId: number,
  startDate: string,
  endDate: string,
  db = supabase
): Promise<NstCountsRow[]> {
  const rows: NstCountsRow[] = [];
  const pageSize = 1000;
  let from = 0;
  while (true) {
    const data = await executeWithRetry<NstCountsRow[]>(
      `${tableName} player:${playerId} offset:${from}`,
      async () => {
        const { data, error } = await db
          .from(tableName as any)
          .select(
            "id, player_id, date_scraped, season, toi, goals, total_assists, first_assists, second_assists, total_points, shots, icf, iff, ixg, iscfs, hdcf, ipp, penalties_drawn, total_penalties, hits, shots_blocked"
          )
          .eq("player_id", playerId)
          .gte("date_scraped", startDate)
          .lte("date_scraped", endDate)
          .order("date_scraped", { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        return ((data ?? []) as NstCountsRow[]).map((row) =>
          normalizeNumericFields(row)
        );
      }
    );
    if (!data.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

async function fetchRates(
  tableName: string,
  playerId: number,
  startDate: string,
  endDate: string
): Promise<NstRatesRow[]> {
  const rows: NstRatesRow[] = [];
  const pageSize = 1000;
  let from = 0;
  while (true) {
    const data = await executeWithRetry<NstRatesRow[]>(
      `${tableName} player:${playerId} offset:${from}`,
      async () => {
        const { data, error } = await supabase
          .from(tableName as any)
          .select("date_scraped, season, shots_per_60, ixg_per_60, iff_per_60, icf_per_60, toi_per_gp")
          .eq("player_id", playerId)
          .gte("date_scraped", startDate)
          .lte("date_scraped", endDate)
          .order("date_scraped", { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        return ((data ?? []) as NstRatesRow[]).map((row) =>
          normalizeNumericFields(row)
        );
      }
    );
    if (!data.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

async function fetchCountsOi(
  tableName: string,
  playerId: number,
  startDate: string,
  endDate: string
): Promise<NstCountsOiRow[]> {
  const rows: NstCountsOiRow[] = [];
  const pageSize = 1000;
  let from = 0;
  while (true) {
    const data = await executeWithRetry<NstCountsOiRow[]>(
      `${tableName} player:${playerId} offset:${from}`,
      async () => {
        const { data, error } = await supabase
          .from(tableName as any)
          .select(
            "date_scraped, season, toi, gf, ga, xgf, xga, sf, sa, off_zone_starts, def_zone_starts, neu_zone_starts, off_zone_start_pct, on_ice_sh_pct, on_ice_sv_pct, pdo, cf, ca, cf_pct, ff, fa, ff_pct"
          )
          .eq("player_id", playerId)
          .gte("date_scraped", startDate)
          .lte("date_scraped", endDate)
          .order("date_scraped", { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        return ((data ?? []) as NstCountsOiRow[]).map((row) =>
          normalizeNumericFields(row)
        );
      }
    );
    if (!data.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

async function fetchPowerPlayCombinations(
  playerId: number,
  gameIds: number[]
): Promise<PowerPlayCombinationRow[]> {
  if (gameIds.length === 0) return [];
  const rows: PowerPlayCombinationRow[] = [];
  const chunkSize = 100;
  const cachedPowerPlayCombos = new Map<string, PowerPlayCombinationRow>();
  const missing = [...new Set(gameIds)];
  for (let i = 0; i < missing.length; i += chunkSize) {
    const chunk = missing.slice(i, i + chunkSize);
    const data = await executeWithRetry<PowerPlayCombinationRow[]>(
      `powerPlayCombinations player:${playerId} chunk:${i / chunkSize}`,
      async () => {
        const { data, error } = await supabase
          .from("powerPlayCombinations")
          .select(
            "gameId, playerId, PPTOI, unit, pp_share_of_team, pp_unit_usage_index, pp_unit_relative_toi, pp_vs_unit_avg"
          )
          .eq("playerId", playerId)
          .in("gameId", chunk);
        if (error) throw error;
        return ((data ?? []) as RollingPlayerPpContextRow[]).map((row) =>
          toRollingPlayerPpContextRow(normalizeNumericFields(row))
        );
      }
    );
    for (const row of data) {
      cachedPowerPlayCombos.set(
        getPowerPlayCacheKey(playerId, row.gameId),
        row
      );
    }
  }
  for (const gameId of gameIds) {
    const cached = cachedPowerPlayCombos.get(
      getPowerPlayCacheKey(playerId, gameId)
    );
    if (cached) rows.push(cached);
  }
  return rows;
}

/** Decision 152: the stored team-game clocks, only while PP share is served; null keeps today's behaviour. */
async function fetchServedPpClocks(gameIds: number[]): Promise<Map<string, PpTeamGameClock> | null> {
  if (!ppShareServingEnabled()) return null;
  const clocks = await readPpTeamGameClocks(supabase, gameIds);
  return new Map(clocks.map((clock) => [ppClockKey(clock.gameId, clock.teamId), clock]));
}

async function fetchLineCombinations(
  gameIds: number[],
  cachedLineCombosByGame = new Map<number, LineCombinationRow[]>()
): Promise<LineCombinationRow[]> {
  if (gameIds.length === 0) return [];
  const rows: LineCombinationRow[] = [];
  const chunkSize = 100;
  const missing = gameIds.filter((id) => !cachedLineCombosByGame.has(id));
  for (let i = 0; i < missing.length; i += chunkSize) {
    const chunk = missing.slice(i, i + chunkSize);
    const data = await executeWithRetry<any[]>(
      `lineCombinations chunk:${i / chunkSize}`,
      async () => {
        const { data, error } = await supabase
          .from("lineCombinations")
          .select("gameId, teamId, forwards, defensemen, goalies")
          .in("gameId", chunk);
        if (error) throw error;
        return data ?? [];
      }
    );
    const grouped = new Map<number, LineCombinationRow[]>();
    for (const row of data) {
      const normalized: LineCombinationRow = {
        gameId: row.gameId,
        teamId: row.teamId,
        forwards: (row.forwards ?? []).map(Number),
        defensemen: (row.defensemen ?? []).map(Number),
        goalies: (row.goalies ?? []).map(Number)
      };
      const bucket = grouped.get(normalized.gameId) ?? [];
      bucket.push(normalized);
      grouped.set(normalized.gameId, bucket);
    }
    for (const gameId of chunk) {
      cachedLineCombosByGame.set(gameId, grouped.get(gameId) ?? []);
    }
  }

  for (const gameId of gameIds) {
    const cached = cachedLineCombosByGame.get(gameId);
    if (cached?.length) rows.push(...cached);
  }
  return rows;
}

function groupByDate<T extends { date_scraped: string }>(
  rows: T[]
): Record<string, T> {
  return rows.reduce<Record<string, T>>((acc, row) => {
    acc[row.date_scraped] = row;
    return acc;
  }, {});
}

// Seasons run September through August, so the game date fixes the season.
function getSeasonIdForGameDate(gameDate: string): number | null {
  const year = Number(gameDate.slice(0, 4));
  const month = Number(gameDate.slice(5, 7));
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return null;
  }
  const startYear = month >= 9 ? year : year - 1;
  return startYear * 10001 + 1;
}

function resolveSeasonValue(
  wgo: WgoSkaterRow,
  counts?: NstCountsRow,
  rates?: NstRatesRow
): { season: number; source: PlayerGameSourceContext["seasonSource"] } {
  if (wgo.season_id != null) {
    // Stored WGO rows dated 2010-12-20..2017-01-16 carry season_id 20242025.
    // Trusting that label leaks those games into current three-season totals.
    const datedSeason = getSeasonIdForGameDate(wgo.date);
    if (datedSeason != null && datedSeason !== wgo.season_id) {
      return { season: datedSeason, source: "wgo_date" };
    }
    return { season: wgo.season_id, source: "wgo" };
  }
  if (counts?.season != null) {
    return { season: counts.season, source: "counts" };
  }
  if (rates?.season != null) {
    return { season: rates.season, source: "rates" };
  }
  return { season: 0, source: "missing" };
}

function resolveLineCombo(
  lineRows: LineCombinationRow[],
  gameId: number | null,
  teamId: number | null,
  playerId: number
): {
  lineCombo: PlayerGameData["lineCombo"];
  hasSourceRow: boolean;
  hasTrustedAssignment: boolean;
} {
  if (gameId === null || !teamId) {
    return {
      lineCombo: { slot: null, positionGroup: null },
      hasSourceRow: false,
      hasTrustedAssignment: false
    };
  }
  const match = lineRows.find(
    (row) => row.gameId === gameId && row.teamId === teamId
  );
  return resolveTrustedLineAssignment({
    row: match ?? null,
    playerId
  });
}

function resolveFallbackToiContext(
  wgo: WgoSkaterRow,
  strength: StrengthState,
  counts?: NstCountsRow,
  countsOi?: NstCountsOiRow
): {
  fallbackToiSeconds: number | null;
  source: PlayerGameSourceContext["fallbackToiSource"];
  wgoNormalization: RollingPlayerWgoToiNormalization;
} {
  const seed = resolveFallbackToiSeed({
    countsToi: counts?.toi ?? null,
    countsOiToi: countsOi?.toi ?? null,
    wgoToiPerGame: getWgoToiForStrength(wgo, strength),
    strengthSpecific: strength !== "all"
  });
  return {
    fallbackToiSeconds: seed.fallbackToiSeconds,
    source: seed.source,
    wgoNormalization: seed.wgoNormalization
  };
}

function summarizeSourceTracking(
  games: PlayerGameData[],
  strength: StrengthState
): SourceTrackingSummary {
  const summary = createEmptySourceTrackingSummary();

  for (const game of games) {
    if (!game.sourceContext.countsSourcePresent) summary.missingSources.counts += 1;
    if (!game.sourceContext.ratesSourcePresent) summary.missingSources.rates += 1;
    if (!game.sourceContext.countsOiSourcePresent) {
      summary.missingSources.countsOi += 1;
    }
    if (!game.sourceContext.hasKnownGameId) {
      summary.missingSources.knownGameId += 1;
    }

    if ((strength === "all" || strength === "pp") && !game.sourceContext.ppSourcePresent) {
      const wgoPpToi = Number(game.wgo?.pp_toi ?? 0);
      if (Number.isFinite(wgoPpToi) && wgoPpToi > 0) {
        summary.missingSources.pp += 1;
      }
    }
    if (
      (strength === "all" || strength === "pp") &&
      !game.sourceContext.ppUnitSourcePresent
    ) {
      const wgoPpToi = Number(game.wgo?.pp_toi ?? 0);
      if (Number.isFinite(wgoPpToi) && wgoPpToi > 0) {
        summary.missingSources.ppUnit += 1;
      }
    }

    if (game.gameId != null && game.teamId != null && !game.sourceContext.lineSourcePresent) {
      summary.missingSources.line += 1;
    }
    if (
      game.gameId != null &&
      game.teamId != null &&
      game.sourceContext.lineSourcePresent &&
      !game.sourceContext.lineAssignmentSourcePresent
    ) {
      summary.missingSources.lineAssignment += 1;
    }

    if (strength === "all") {
      if (game.counts?.goals == null && game.wgo?.goals != null) {
        summary.wgoFallbacks.goals += 1;
      }
      if (game.counts?.total_assists == null && game.wgo?.assists != null) {
        summary.wgoFallbacks.assists += 1;
      }
      if (
        game.counts?.first_assists == null &&
        game.wgo?.total_primary_assists != null
      ) {
        summary.wgoFallbacks.primary_assists += 1;
      }
      if (
        game.counts?.second_assists == null &&
        game.wgo?.total_secondary_assists != null
      ) {
        summary.wgoFallbacks.secondary_assists += 1;
      }
      if (game.counts?.shots == null && game.wgo?.shots != null) {
        summary.wgoFallbacks.shots += 1;
      }
      if (game.counts?.hits == null && game.wgo?.hits != null) {
        summary.wgoFallbacks.hits += 1;
      }
      if (game.counts?.shots_blocked == null && game.wgo?.blocked_shots != null) {
        summary.wgoFallbacks.blocks += 1;
      }
      if (game.counts?.total_points == null && game.wgo?.points != null) {
        summary.wgoFallbacks.points += 1;
      }
      if (game.counts?.ixg == null && getWgoNumber(game, "ixg") != null) {
        summary.wgoFallbacks.ixg += 1;
      }
    }

    const toiContext = getToiContext(game);
    summary.toiSources[game.sourceContext.resolvedToiSource] += 1;
    summary.toiTrustTiers[game.sourceContext.toiTrustTier] += 1;
    summary.toiWgoNormalizations[game.sourceContext.wgoToiNormalization] += 1;
    if (game.sourceContext.resolvedToiSource === "fallback") {
      summary.toiFallbackSeeds[game.sourceContext.fallbackToiSource] += 1;
    }
    for (const rejection of toiContext.rejectedCandidates) {
      summary.toiSuspiciousReasons[rejection.reason] += 1;
    }

    const shotsValue = getShots(game);
    if (
      toiContext.seconds != null &&
      shotsValue == null &&
      game.rates?.shots_per_60 != null
    ) {
      summary.rateReconstructions.sog_per_60 += 1;
    }

    const ixgPer60Resolution = resolveIxgPer60Components({
      strength: game.strength,
      countsIxg: game.counts?.ixg ?? null,
      wgoIxg: getWgoNumber(game, "ixg"),
      toiSeconds: toiContext.seconds,
      per60Rate: game.rates?.ixg_per_60 ?? null
    });
    summary.ixgPer60Sources[ixgPer60Resolution.source] += 1;
    if (ixgPer60Resolution.source === "rate_reconstruction") {
      summary.rateReconstructions.ixg_per_60 += 1;
    }
  }

  return summary;
}

function buildGameRecords(
  wgoRows: WgoSkaterRow[],
  countsByDate: Record<string, NstCountsRow>,
  ratesByDate: Record<string, NstRatesRow>,
  countsOiByDate: Record<string, NstCountsOiRow>,
  lineRows: LineCombinationRow[],
  ppRows: PowerPlayCombinationRow[],
  strength: StrengthState,
  knownGameIds: Set<number>,
  ppClocks: Map<string, PpTeamGameClock> | null = null
): PlayerGameData[] {
  const ppByGameId = ppRows.reduce<Record<number, PowerPlayCombinationRow>>(
    (acc, row) => {
      acc[row.gameId] = toRollingPlayerPpContextRow(row);
      return acc;
    },
    {}
  );

  return wgoRows.map((wgo) => {
    // Row assembly intentionally starts from WGO because it is the per-game
    // appearance spine. NST sources enrich the row when coverage exists, but
    // they do not decide whether the rolling row exists for that date.
    const teamAbbrev = wgo.team_abbrev ?? wgo.current_team_abbreviation ?? "";
    const teamId = abbrevToTeamId[teamAbbrev] ?? null;
    const counts = countsByDate[wgo.date];
    const rates = ratesByDate[wgo.date];
    const countsOi = countsOiByDate[wgo.date];
    const originalGameId = wgo.game_id;
    const hasKnownGameId =
      typeof originalGameId === "number" && knownGameIds.has(originalGameId);
    const ppCombination =
      originalGameId && ppByGameId[originalGameId]
        ? ppByGameId[originalGameId]
        : undefined;
    const {
      lineCombo,
      hasSourceRow: hasLineSourceRow,
      hasTrustedAssignment: hasTrustedLineAssignment
    } = resolveLineCombo(
      lineRows,
      originalGameId,
      teamId,
      wgo.player_id
    );
    const { season, source: seasonSource } = resolveSeasonValue(
      wgo,
      counts,
      rates
    );
    const {
      fallbackToiSeconds,
      source: fallbackToiSource,
      wgoNormalization: fallbackWgoToiNormalization
    } =
      resolveFallbackToiContext(wgo, strength, counts, countsOi);
    const toiContext = resolveToiContext({
      strength,
      counts,
      countsOi,
      rates,
      fallbackToiSeconds,
      wgo
    });
    return {
      playerId: wgo.player_id,
      gameId: hasKnownGameId ? originalGameId : null,
      gameDate: wgo.date,
      season,
      teamId,
      strength,
      counts,
      rates,
      countsOi,
      wgo,
      ppCombination: ppCombination ?? null,
      ...(ppClocks
        ? {
            ppServedClock: ppClockVerdict(
              hasKnownGameId && typeof originalGameId === "number" && teamId != null
                ? ppClocks.get(ppClockKey(originalGameId, teamId))
                : null
            )
          }
        : {}),
      lineCombo,
      fallbackToiSeconds,
      sourceContext: {
        rowSpine: "wgo",
        originalGameId: originalGameId ?? null,
        hasKnownGameId,
        teamAbbrev: teamAbbrev || null,
        seasonSource,
        countsSourcePresent: Boolean(counts),
        ratesSourcePresent: Boolean(rates),
        countsOiSourcePresent: Boolean(countsOi),
        ppSourcePresent: Boolean(ppCombination),
        ppUnitSourcePresent: hasTrustedPpUnitContext({
          originalGameId,
          unit: ppCombination?.unit ?? null
        }),
        lineSourcePresent: hasLineSourceRow,
        lineAssignmentSourcePresent: hasTrustedLineAssignment,
        fallbackToiSource,
        resolvedToiSource: toiContext.source,
        toiTrustTier: toiContext.trustTier,
        wgoToiNormalization:
          toiContext.wgoNormalization === "missing"
            ? fallbackWgoToiNormalization
            : toiContext.wgoNormalization
      }
    };
  });
}

async function processPlayer(
  playerId: number,
  ledger: TeamGameLedger,
  knownGameIds: Set<number>,
  canonicalGames: GameRow[],
  options: FetchOptions,
  lineCache?: Map<number, LineCombinationRow[]>
): Promise<ProcessPlayerResult> {
  const historyReadOptions = buildPlayerHistoryReadOptions(options);
  const canonicalGameById = new Map(canonicalGames.map((game) => [game.id, game]));
  // Rows written inside the readers' 1,095-day window must name their game (rollingIdentityDecision).
  const identityFloor = rollingIdentityFloor();
  assertBeforeRunDeadline(`player ${playerId} history read`);
  const wgoRows = await fetchWgoRowsForPlayer(playerId, historyReadOptions);
  if (wgoRows.length === 0) {
    return {
      rows: [],
      diagnostics: {
        coverageWarningCount: 0,
        suspiciousOutputCount: 0,
        unknownGameIdCount: 0,
        freshnessBlockerCount: 0,
        sourceTracking: createEmptySourceTrackingSummary()
      }
    };
  }
  const startDate = wgoRows[0].date;
  const endDate = wgoRows[wgoRows.length - 1].date;
  const gameIds = wgoRows
    .map((row) => row.game_id)
    .filter((id): id is number => typeof id === "number");
  const ppRows = await fetchPowerPlayCombinations(playerId, gameIds);
  const ppClocks = await fetchServedPpClocks(gameIds);
  const lineRows = await fetchLineCombinations(gameIds, lineCache);

  const outputs: any[] = [];
  const diagnostics: PlayerProcessingDiagnostics = {
    coverageWarningCount: 0,
    suspiciousOutputCount: 0,
    unknownGameIdCount: 0,
    freshnessBlockerCount: 0,
    sourceTracking: createEmptySourceTrackingSummary()
  };
  // Every strength's NST reads are independent of the others, so they go out
  // a few at a time (a daily run is bound by these round trips, not by the
  // merge) while keeping the in-flight statements per player bounded against
  // the database's statement timeout.
  assertBeforeRunDeadline(`player ${playerId} NST reads`);
  const strengthConfigs = getStrengthConfigs(options.strengths);
  const strengthSources: Array<{
    config: (typeof strengthConfigs)[number];
    countsRows: NstCountsRow[];
    ratesRows: NstRatesRow[];
    countsOiRows: NstCountsOiRow[];
  }> = [];
  for (let index = 0; index < strengthConfigs.length; index += NST_STRENGTH_READ_CONCURRENCY) {
    strengthSources.push(...(await Promise.all(
    strengthConfigs.slice(index, index + NST_STRENGTH_READ_CONCURRENCY).map(async (config) => {
      const fetchPhaseStartedAt = Date.now();
      logPipelinePhase({
        phase: "fetch",
        status: "start",
        details: {
          playerId,
          strength: config.state,
          startDate,
          endDate,
          wgoRows: wgoRows.length,
          candidateGameIds: gameIds.length
        }
      });
      let countsRows: NstCountsRow[];
      let ratesRows: NstRatesRow[];
      let countsOiRows: NstCountsOiRow[];
      try {
        [countsRows, ratesRows, countsOiRows] = await Promise.all([
          fetchCounts(config.countsTable, playerId, startDate, endDate),
          fetchRates(config.ratesTable, playerId, startDate, endDate),
          fetchCountsOi(config.countsOiTable, playerId, startDate, endDate)
        ]);
      } catch (error) {
        logPipelinePhase({
          phase: "fetch",
          status: "failed",
          durationMs: Date.now() - fetchPhaseStartedAt,
          details: {
            playerId,
            strength: config.state,
            error: getErrorMessage(error)
          }
        });
        throw error;
      }
      logPipelinePhase({
        phase: "fetch",
        status: "complete",
        durationMs: Date.now() - fetchPhaseStartedAt,
        details: {
          playerId,
          strength: config.state,
          countsRows: countsRows.length,
          ratesRows: ratesRows.length,
          countsOiRows: countsOiRows.length,
          ppRows: ppRows.length,
          lineRows: lineRows.length
        }
      });
      return { config, countsRows, ratesRows, countsOiRows };
    })
    )));
  }
  for (const { config, countsRows, ratesRows, countsOiRows } of strengthSources) {
    const strengthLabel = `[fetchRollingPlayerAverages] player:${playerId} strength:${config.state}`;
    console.time(strengthLabel);
    try {
      assertBeforeRunDeadline(`player ${playerId} strength ${config.state} merge`);
      const countsByDate = groupByDate(countsRows);
      const ratesByDate = groupByDate(ratesRows);
      const countsOiByDate = groupByDate(countsOiRows);

      if (!countsRows.length) {
        console.debug(
          `[fetchRollingPlayerAverages] No NST counts for player ${playerId} strength ${config.state}; relying on fallbacks where possible.`
        );
      }
      if (!ratesRows.length) {
        console.debug(
          `[fetchRollingPlayerAverages] No NST rates for player ${playerId} strength ${config.state}; relying on fallbacks where possible.`
        );
      }
      if (!countsOiRows.length) {
        console.debug(
          `[fetchRollingPlayerAverages] No NST on-ice counts for player ${playerId} strength ${config.state}; metrics may remain null.`
        );
      }

        const sourceTailSummary = summarizeSourceTailFreshness({
          playerId,
          strength: config.state,
          wgoRows,
          countsRows,
          ratesRows,
          countsOiRows,
          ppRows,
          lineRows
        });
        diagnostics.freshnessBlockerCount += countFreshnessBlockers(
          sourceTailSummary.blockers
        );
        sourceTailSummary.warnings.forEach((warning) => console.warn(warning));
        if (!options.skipDiagnostics) {
        const coverageSummary = summarizeCoverage({
          playerId,
          strength: config.state,
          wgoRows,
          countsRows,
          ratesRows,
          countsOiRows,
          ppRows,
          knownGameIds
        });
        diagnostics.coverageWarningCount += coverageSummary.warnings.length;
        diagnostics.unknownGameIdCount += coverageSummary.counts.unknownGameIds;
        coverageSummary.warnings.forEach((warning) => console.warn(warning));
        }
      

      const mergePhaseStartedAt = Date.now();
      logPipelinePhase({
        phase: "merge",
        status: "start",
        details: {
          playerId,
          strength: config.state,
          wgoRows: wgoRows.length,
          ppRows: ppRows.length,
          lineRows: lineRows.length
        }
      });
      let games: PlayerGameData[];
      try {
        games = buildGameRecords(
          wgoRows,
          countsByDate,
          ratesByDate,
          countsOiByDate,
          lineRows,
          ppRows,
          config.state,
          knownGameIds,
          ppClocks
        );
      } catch (error) {
        logPipelinePhase({
          phase: "merge",
          status: "failed",
          durationMs: Date.now() - mergePhaseStartedAt,
          details: {
            playerId,
            strength: config.state,
            error: getErrorMessage(error)
          }
        });
        throw error;
      }
      logPipelinePhase({
        phase: "merge",
        status: "complete",
        durationMs: Date.now() - mergePhaseStartedAt,
        details: {
          playerId,
          strength: config.state,
          mergedRows: games.length
        }
      });
      let strengthSourceTracking = createEmptySourceTrackingSummary();
      if (!options.skipDiagnostics) {
        strengthSourceTracking = summarizeSourceTracking(games, config.state);
        mergeSourceTrackingSummary(diagnostics.sourceTracking, strengthSourceTracking);
        console.info(
          "[fetchRollingPlayerAverages] sourceTracking",
          JSON.stringify({
            playerId,
            strength: config.state,
            ...strengthSourceTracking
          })
        );
      }

      const simpleMetricsState: Record<string, RollingAccumulator> = {};
      const ratioMetricsState: Record<string, RatioRollingAccumulator> = {};
      const supportMetricsState: Record<string, RollingAccumulator> = {};
      const historicalSimpleMetricsState: Record<
        string,
        ReturnType<typeof createHistoricalAverageAccumulator>
      > = {};
      const historicalSupportMetricsState: Record<
        string,
        ReturnType<typeof createHistoricalAverageAccumulator>
      > = {};
      const historicalRatioMetricsState: Record<string, HistoricalRatioAccumulator> =
        {};
      METRICS.forEach((metric) => {
        if (metric.aggregation === "ratio") {
          ratioMetricsState[metric.key] = createRatioRollingAccumulator();
          historicalRatioMetricsState[metric.key] =
            createHistoricalRatioAccumulator();
          return;
        }
        simpleMetricsState[metric.key] = initAccumulator();
        historicalSimpleMetricsState[metric.key] =
          createHistoricalAverageAccumulator();
      });
      SUPPORT_METRICS.forEach((metric) => {
        supportMetricsState[metric.key] = initAccumulator();
        historicalSupportMetricsState[metric.key] =
          createHistoricalAverageAccumulator();
      });
      const alignedCounts = config.state === "ev" || config.state === "pp"
        ? createAlignedCountSupportBuilder({
            playerId, strengthState: config.state, sourceTable: config.countsTable,
            startDate, canonicalGames, countsRows,
          }) : null;
      const strengthOutputs: any[] = [];
      const appearanceRefs: AppearanceRef[] = [];
      const historicalGpPctState = createHistoricalGpPctAccumulator();
      const shootingEvidence = createShootingEvidenceBuilder(config.state);
      const shortShootingUncertainDates: string[] = [];
      const shootingDateMultiplicity = new Map<string, number>();
      const shootingIdMultiplicity = new Map<number, number>();
      if (config.state === "5v5") {
        for (const game of games) {
          shootingDateMultiplicity.set(game.gameDate, (shootingDateMultiplicity.get(game.gameDate) ?? 0) + 1);
          if (game.gameId != null) shootingIdMultiplicity.set(game.gameId, (shootingIdMultiplicity.get(game.gameId) ?? 0) + 1);
        }
      }
      const derivePhaseStartedAt = Date.now();
      logPipelinePhase({
        phase: "derive",
        status: "start",
        details: {
          playerId,
          strength: config.state,
          mergedRows: games.length
        }
      });
      try {
        for (const game of games) {
        const playedThisGame = didPlayerCountAsAppearance(config.state, game);
        const gameRatio: Record<string, RatioComponentTuple | null> = {};
        if (playedThisGame) {
          appearanceRefs.push({
            gameId: game.gameId ?? null,
            gameDate: game.gameDate,
            season: game.season,
            ratio: gameRatio
          });
        }
        const gameAdditive: Record<string, number | null> = {};

        METRICS.forEach((metric) => {
          if (metric.aggregation === "ratio") {
            const components = metric.getComponents(game);
            const normalized = normalizeRatioWindowEntry(
              components,
              metric.windowFamily
            ).aggregatedComponents;
            gameRatio[metric.key] = normalized
              ? [
                  normalized.numerator,
                  normalized.denominator,
                  normalized.secondaryNumerator,
                  normalized.secondaryDenominator
                ]
              : null;
            updateRatioRollingAccumulator(
              ratioMetricsState[metric.key],
              components,
              {
                windowFamily: metric.windowFamily,
                anchor: playedThisGame
              }
            );
            updateHistoricalRatioAccumulator(
              historicalRatioMetricsState[metric.key],
              game.season,
              components
            );
            return;
          }

          const value = metric.getValue(game);
          gameAdditive[metric.key] =
            value == null || !Number.isFinite(Number(value)) ? null : Number(value);
          updateAccumulator(simpleMetricsState[metric.key], value);
          updateHistoricalAverageAccumulator(
            historicalSimpleMetricsState[metric.key],
            game.season,
            value
          );
        });
        SUPPORT_METRICS.forEach((metric) => {
          const value = metric.getValue(game);
          updateAccumulator(supportMetricsState[metric.key], value);
          updateHistoricalAverageAccumulator(
            historicalSupportMetricsState[metric.key],
            game.season,
            value
          );
        });

        const canonicalGame =
          game.gameId != null ? canonicalGameById.get(game.gameId) : undefined;
        updateHistoricalGpPctAccumulator(historicalGpPctState, {
          season: game.season,
          teamId: game.teamId ?? null,
          date: game.gameDate,
          playedThisGame,
          teamScheduleDates: getTeamScheduleDates(
            ledger,
            game.teamId ?? null,
            game.season
          ),
          regularSeason: canonicalGame ? isRegularSeasonGame(canonicalGame) : true
        });
        const nhlToiSeconds = normalizeWgoToiPerGame({
          toiPerGame: getWgoToiForStrength(game.wgo, config.state),
          strengthSpecific: config.state !== "all"
        }).seconds;
        if (config.state === "5v5") {
          if (playedThisGame) {
            const member = appearanceRefs[appearanceRefs.length - 1];
            member.shooting = game.gameId == null || (canonicalGame && !isRegularSeasonGame(canonicalGame)) ||
              (shootingDateMultiplicity.get(game.gameDate) ?? 0) !== 1 || (shootingIdMultiplicity.get(game.gameId) ?? 0) !== 1
              ? { kind: "unknown" }
              : classifyShootingGame({ gameDate: game.gameDate, counts: game.counts, rates: game.rates, nhlToiSeconds }, { season: game.season, strength: config.state });
          } else if ((nhlToiSeconds ?? 0) > 0 && (!canonicalGame || isRegularSeasonGame(canonicalGame))) {
            shortShootingUncertainDates.push(game.gameDate);
          }
        }
        // The same games as the season's games played above, plus any the NHL shows ice time for and that count misses:
        // those make the evidence disagree with the games played, so a reader leaves the rate blank.
        if (
          (playedThisGame || (nhlToiSeconds ?? 0) > 0) &&
          (!canonicalGame || isRegularSeasonGame(canonicalGame))
        ) {
          shootingEvidence.push(game.season, {
            gameDate: game.gameDate,
            counts: game.counts,
            rates: game.rates,
            nhlToiSeconds
          });
        }

        // The aligned-count builder is stateful, so it advances on every game.
        const alignedCountSupport =
          alignedCounts && game.wgo ? alignedCounts.push(game.wgo) : null;
        // Earlier history only feeds the accumulators above. Building output
        // rows for it would be discarded, and that work grows with career
        // length for every strength.
        if (!isWithinRequestedWriteWindow(game.gameDate, game.season, options)) continue;
        if (rollingIdentityDecision(game, identityFloor) === "skip") continue;

        const historicalGpPctSnapshot = getHistoricalGpPctSnapshot(
          historicalGpPctState,
          game.season
        );
        const rollingGpPctSnapshot = getRollingGpPctSnapshot(
          historicalGpPctState,
          { currentSeason: game.season }
        );

        const metricOutputs = deriveOutputs(
          simpleMetricsState,
          ratioMetricsState,
          supportMetricsState,
          historicalSimpleMetricsState,
          historicalSupportMetricsState,
          historicalRatioMetricsState,
          historicalGpPctSnapshot,
          rollingGpPctSnapshot,
          game.season,
          config.state
        );

        if (config.state !== "all" && config.state !== "pp") {
          Object.keys(metricOutputs).forEach((key) => {
            if (key.startsWith("pp_share_pct")) {
              metricOutputs[key] = null;
            }
          });
        }

        const output = {
          // The semantic type is intentionally sourced from the shared
          // availability contract so later GP% remediation tasks can update one
          // contract definition instead of re-deriving this meaning at call
          // sites.
          player_id: game.playerId,
          game_id: game.gameId,
          game_date: game.gameDate,
          season: game.season,
          team_id: game.teamId,
          strength_state: config.state,
          line_combo_slot: game.lineCombo?.slot ?? null,
          line_combo_group: game.lineCombo?.positionGroup ?? null,
          pp_unit: resolvePpUnitLabel({
            originalGameId: game.sourceContext.originalGameId,
            unit: game.ppCombination?.unit ?? null
          }),
          ...getOptionalPpContextOutputs(game),
          gp_semantic_type: getGpOutputCompatibilityMode(config.state).semanticType,
          ...metricOutputs,
          ...(alignedCounts ? { aligned_count_support: alignedCountSupport } : {}),
          window_count_support: buildRollingWindowCountSupport({
            strengthState: config.state,
            anchor: {
              gameId: game.gameId ?? null,
              gameDate: game.gameDate,
              season: game.season
            },
            appeared: playedThisGame,
            gameRatio,
            gameAdditive,
            appearances: appearanceRefs,
            windowComponents: Object.fromEntries(
              Object.entries(ratioMetricsState).map(([key, acc]) => [
                key,
                getRatioRollingComponentSnapshot(acc, [
                  ...WINDOW_COUNT_SUPPORT_WINDOWS
                ]).windows as Record<WindowCountSupportWindow, RatioComponentTotals>
              ])
            ),
            seasonComponents: Object.fromEntries(
              Object.entries(historicalRatioMetricsState).map(([key, acc]) => [
                key,
                acc.bySeason.get(game.season) ?? null
              ])
            ),
            shootingEvidence: shootingEvidence.snapshot(game.season),
            ...(config.state === "5v5" && game.season === 20262027 ? { shortShootingUncertainDates } : {})
          }),
        };
        outputs.push(output);
        strengthOutputs.push(output);
        }
      } catch (error) {
        logPipelinePhase({
          phase: "derive",
          status: "failed",
          durationMs: Date.now() - derivePhaseStartedAt,
          details: {
            playerId,
            strength: config.state,
            error: getErrorMessage(error)
          }
        });
        throw error;
      }
      logPipelinePhase({
        phase: "derive",
        status: "complete",
        durationMs: Date.now() - derivePhaseStartedAt,
        details: {
          playerId,
          strength: config.state,
          derivedRows: strengthOutputs.length
        }
      });

      if (!options.skipDiagnostics) {
        const suspiciousSummary = summarizeSuspiciousOutputs({
          playerId,
          strength: config.state,
          rows: strengthOutputs
        });
        diagnostics.suspiciousOutputCount += suspiciousSummary.issueCount;
        suspiciousSummary.warnings.forEach((warning) => console.warn(warning));
        console.info(
          "[fetchRollingPlayerAverages] diagnosticDetail",
          JSON.stringify({
            playerId,
            strength: config.state,
            ...summarizeDerivedWindowDiagnostics({ rows: strengthOutputs }),
            toiSources: strengthSourceTracking.toiSources,
            toiFallbackSeeds: strengthSourceTracking.toiFallbackSeeds,
            toiTrustTiers: strengthSourceTracking.toiTrustTiers,
            rateReconstructions: strengthSourceTracking.rateReconstructions,
            ixgPer60Sources: strengthSourceTracking.ixgPer60Sources
          })
        );
      }
    } finally {
      console.timeEnd(strengthLabel);
    }
  }

  return { rows: outputs, diagnostics };
}

export async function recomputePlayerRowsForValidation(options: {
  playerId: number;
  season?: number;
  startDate?: string;
  endDate?: string;
  strengths?: StrengthState[];
  skipDiagnostics?: boolean;
}): Promise<ProcessPlayerResult> {
  const games = await fetchGames();
  const ledger = buildTeamGameLedger(games);
  const knownGameIds = new Set(games.map((game) => game.id));

  return processPlayer(options.playerId, ledger, knownGameIds, games, {
    playerId: options.playerId,
    season: options.season,
    startDate: options.startDate,
    endDate: options.endDate,
    strengths: options.strengths,
    skipDiagnostics: options.skipDiagnostics
  });
}

export async function fetchPlayerValidationSourceData(options: {
  playerId: number;
  season?: number;
  startDate?: string;
  endDate?: string;
}): Promise<RollingPlayerValidationSourceData> {
  const games = await fetchGames();
  const knownGameIds = new Set(games.map((game) => game.id));
  const wgoRows = await fetchWgoRowsForPlayer(options.playerId, {
    playerId: options.playerId,
    season: options.season,
    startDate: options.startDate,
    endDate: options.endDate
  });

  const emptyByStrength = STRENGTH_CONFIGS.reduce<
    RollingPlayerValidationSourceData["byStrength"]
  >((acc, config) => {
    acc[config.state] = {
      countsRows: [],
      ratesRows: [],
      countsOiRows: [],
      mergedGames: [],
      coverageSummary: summarizeCoverage({
        playerId: options.playerId,
        strength: config.state,
        wgoRows: [],
        countsRows: [],
        ratesRows: [],
        countsOiRows: [],
        ppRows: [],
        knownGameIds
      }),
      sourceTailFreshness: summarizeSourceTailFreshness({
        playerId: options.playerId,
        strength: config.state,
        wgoRows: [],
        countsRows: [],
        ratesRows: [],
        countsOiRows: [],
        ppRows: [],
        lineRows: []
      })
    };
    return acc;
  }, {} as RollingPlayerValidationSourceData["byStrength"]);

  if (wgoRows.length === 0) {
    return {
      games,
      knownGameIds: Array.from(knownGameIds).sort((a, b) => a - b),
      wgoRows,
      ppRows: [],
      lineRows: [],
      byStrength: emptyByStrength
    };
  }

  const firstDate = wgoRows[0]?.date;
  const lastDate = wgoRows[wgoRows.length - 1]?.date;
  const startDate = options.startDate ?? firstDate;
  const endDate = options.endDate ?? lastDate;
  const gameIds = wgoRows
    .map((row) => row.game_id)
    .filter((gameId): gameId is number => typeof gameId === "number");
  const ppRows = await fetchPowerPlayCombinations(options.playerId, gameIds);
  const ppClocks = await fetchServedPpClocks(gameIds);
  const lineRows = await fetchLineCombinations(gameIds);

  const byStrength = {} as RollingPlayerValidationSourceData["byStrength"];
  for (const config of STRENGTH_CONFIGS) {
    const [countsRows, ratesRows, countsOiRows] = await Promise.all([
      fetchCounts(config.countsTable, options.playerId, startDate, endDate),
      fetchRates(config.ratesTable, options.playerId, startDate, endDate),
      fetchCountsOi(config.countsOiTable, options.playerId, startDate, endDate)
    ]);
    const mergedGames = buildGameRecords(
      wgoRows,
      groupByDate(countsRows),
      groupByDate(ratesRows),
      groupByDate(countsOiRows),
      lineRows,
      ppRows,
      config.state,
      knownGameIds,
      ppClocks
    );
    byStrength[config.state] = {
      countsRows,
      ratesRows,
      countsOiRows,
      mergedGames,
      coverageSummary: summarizeCoverage({
        playerId: options.playerId,
        strength: config.state,
        wgoRows,
        countsRows,
        ratesRows,
        countsOiRows,
        ppRows,
        knownGameIds
      }),
      sourceTailFreshness: summarizeSourceTailFreshness({
        playerId: options.playerId,
        strength: config.state,
        wgoRows,
        countsRows,
        ratesRows,
        countsOiRows,
        ppRows,
        lineRows
      })
    };
  }

  return {
    games,
    knownGameIds: Array.from(knownGameIds).sort((a, b) => a - b),
    wgoRows,
    ppRows,
    lineRows,
    byStrength
  };
}

export async function main(
  options: FetchOptions = {}
): Promise<RollingPlayerRunSummary> {
  // Undefined clears any inherited deadline: a run without one has none.
  return options.abortInFlightAtMs === undefined
    ? runDeadline.exit(() => runMain(options))
    : runDeadline.run(options.abortInFlightAtMs, () => runMain(options));
}

async function runMain(
  options: FetchOptions
): Promise<RollingPlayerRunSummary> {
  console.info(
    "[fetchRollingPlayerAverages] Starting run",
    JSON.stringify(options)
  );
  const fullRefresh = options.forceFullRefresh
    ? resolveRollingFullRefreshMode(options)
    : null;
  if (fullRefresh?.refusal) {
    throw new Error(fullRefresh.refusal);
  }
  try {
    const urlHost = (() => {
      try {
        return new URL(supabaseUrl as string).host;
      } catch {
        return "<invalid-url>";
      }
    })();
    console.info(
      "[fetchRollingPlayerAverages] Supabase host",
      urlHost,
      "keyLen",
      (supabaseKey as string).length
    );
    const { error: preflightErr } = await supabase
      .from("games")
      .select("id")
      .limit(1);
    if (preflightErr) {
      console.error(
        "[fetchRollingPlayerAverages] Preflight failed against 'games' table:",
        preflightErr
      );
    }
  } catch (e) {
    console.warn("[fetchRollingPlayerAverages] Preflight probe threw:", e);
  }
  const bootstrapPhaseStartedAt = Date.now();
  logPipelinePhase({
    phase: "bootstrap",
    status: "start",
    details: {
      playerId: options.playerId ?? null,
      season: options.season ?? null,
      startDate: options.startDate ?? null,
      endDate: options.endDate ?? null,
      strengths: options.strengths ?? null,
      resumePlayerId: options.resumePlayerId ?? null,
      forceFullRefresh: Boolean(options.forceFullRefresh)
    }
  });
  let games: GameRow[];
  let playerIds: number[];
  try {
    games = await fetchGames();
    playerIds = await fetchPlayerIds(options);
  } catch (error) {
    logPipelinePhase({
      phase: "bootstrap",
      status: "failed",
      durationMs: Date.now() - bootstrapPhaseStartedAt,
      details: {
        error: getErrorMessage(error)
      }
    });
    throw error;
  }
  const ledger = buildTeamGameLedger(games);
  const knownGameIds = new Set(games.map((game) => game.id));
  logPipelinePhase({
    phase: "bootstrap",
    status: "complete",
    durationMs: Date.now() - bootstrapPhaseStartedAt,
    details: {
      games: games.length,
      players: playerIds.length,
      knownGameIds: knownGameIds.size
    }
  });
  let resumePlayerId = options.resumePlayerId;

  if (fullRefresh) {
    const requestedMode: FullRefreshMode = fullRefresh.mode;
    console.info(
      `[fetchRollingPlayerAverages] Full refresh requested: mode=${requestedMode}; skipping auto-resume.`
    );
    let mode = requestedMode;

    if (mode === "rpc_truncate") {
      try {
        await executeWithRetry("truncate rpc", async () => {
          const { error } = await supabase.rpc(
            "truncate_rolling_player_game_metrics"
          );
          if (error) throw error;
        });
        console.info(
          "[fetchRollingPlayerAverages] RPC truncate completed for rolling_player_game_metrics."
        );
      } catch (err: any) {
        console.warn(
          "[fetchRollingPlayerAverages] RPC truncate failed; falling back to overwrite-only for this run.",
          err?.message ?? err
        );
        mode = "overwrite_only";
      }
    }

    if (mode === "delete") {
      try {
        const chunkSize =
          options.fullRefreshDeleteChunkSize &&
          options.fullRefreshDeleteChunkSize > 0
            ? options.fullRefreshDeleteChunkSize
            : 50000;
        let deleteProgressTotal: number | undefined;
        try {
          const { count, error: countError } = await supabase
            .from("rolling_player_game_metrics")
            .select("player_id", { count: "exact", head: true });
          if (countError) throw countError;
          deleteProgressTotal =
            typeof count === "number" && count >= 0 ? count : undefined;
        } catch (countErr: any) {
          console.warn(
            "[fetchRollingPlayerAverages] Could not fetch row count for delete progress:",
            countErr?.message ?? countErr
          );
        }
        const deleteProgress = createProgressLogger({
          label: "rolling_player_game_metrics delete",
          total: deleteProgressTotal,
          minIntervalMs: 500
        });
        let deletedRows = 0;

        while (true) {
          const { data: firstRow, error: firstErr } = await supabase
            .from("rolling_player_game_metrics")
            .select("player_id")
            .order("player_id", { ascending: true })
            .limit(1)
            .maybeSingle();
          if (firstErr) throw firstErr;
          if (!firstRow?.player_id) break;
          const lower = Number(firstRow.player_id);
          const upper = lower + chunkSize - 1;
          const { error, count } = await supabase
            .from("rolling_player_game_metrics")
            .delete({ count: "exact" })
            .gte("player_id", lower)
            .lte("player_id", upper);
          if (error) throw error;
          deletedRows += typeof count === "number" ? count : 0;
          deleteProgress.update(
            deletedRows,
            `lastRange:${lower}-${upper} lastRows:${count ?? "?"}`
          );
          console.info(
            `[fetchRollingPlayerAverages] Cleared chunk player_id ${lower}-${upper}, rows:${count}`
          );
          // small pause to reduce lock contention
          await delay(20);
        }
        deleteProgress.finish(deletedRows, "delete phase complete");
      } catch (err: any) {
        console.warn(
          "[fetchRollingPlayerAverages] Legacy delete mode failed; proceeding with overwrite-only for this run.",
          err?.message ?? err
        );
      }
    }

    if (mode === "overwrite_only") {
      console.info(
        "[fetchRollingPlayerAverages] Overwrite-only mode: skipping pre-delete; existing rows will be updated via upsert."
      );
    }
  } else if (shouldWarnAboutDisabledImplicitAutoResume(options)) {
    console.info(
      "[fetchRollingPlayerAverages] Implicit auto-resume is disabled because max-player-id inference can skip missed lower player_ids. Processed the full player set unless resumePlayerId/resumeFrom was provided explicitly."
    );
  }

  if (resumePlayerId !== undefined) {
    console.info(
      "[fetchRollingPlayerAverages] Resuming processing for player_id values >",
      resumePlayerId
    );
  }

  const filteredPlayerIds = filterPlayerIdsForResume(playerIds, resumePlayerId);
  const boundedPlayerIds =
    options.maxPlayers && options.maxPlayers > 0
      ? filteredPlayerIds.slice(0, options.maxPlayers)
      : filteredPlayerIds;

  if (!boundedPlayerIds.length) {
    console.info(
      "[fetchRollingPlayerAverages] No players to process after applying resume filter."
    );
    return buildRunSummary({
      rowsUpserted: 0,
      processedPlayers: 0,
      playersWithRows: 0,
      coverageWarnings: 0,
      suspiciousOutputWarnings: 0,
      unknownGameIds: 0,
      freshnessBlockers: 0,
      sourceTracking: createEmptySourceTrackingSummary(),
      lastProcessedPlayerId: null,
      nextResumeFrom: null,
      totalPlayersAfterResumeFilter: filteredPlayerIds.length,
      remainingPlayerCount: 0,
      stoppedReason: "complete"
    });
  }

  console.info(
    "[fetchRollingPlayerAverages] Players to process",
    boundedPlayerIds.length
  );
  if (
    options.maxPlayers &&
    options.maxPlayers > 0 &&
    filteredPlayerIds.length > boundedPlayerIds.length
  ) {
    console.info(
      "[fetchRollingPlayerAverages] Applied player limit",
      JSON.stringify({
        requestedMaxPlayers: options.maxPlayers,
        totalPlayersAfterResumeFilter: filteredPlayerIds.length,
        boundedPlayers: boundedPlayerIds.length
      })
    );
  }

  const defaultConcurrency = options.forceFullRefresh ? 4 : 1;
  const playerConcurrency = Math.min(
    Math.max(options.playerConcurrency ?? defaultConcurrency, 1),
    16
  );
  const upsertConcurrency = Math.min(
    Math.max(options.upsertConcurrency ?? 1, 1),
    4
  );
  const batchSize = Math.min(
    Math.max(options.upsertBatchSize ?? (options.forceFullRefresh ? 400 : 500), 1),
    5000
  );
  const upsertLimit = createConcurrencyLimiter(upsertConcurrency);
  console.info(
    "[fetchRollingPlayerAverages] Execution settings",
    JSON.stringify({ playerConcurrency, upsertConcurrency, batchSize })
  );

  let rowsUpserted = 0;
  let processedPlayers = 0;
  let playersWithRows = 0;
  let coverageWarnings = 0;
  let suspiciousOutputWarnings = 0;
  let unknownGameIds = 0;
  let freshnessBlockers = 0;
  const sourceTracking = createEmptySourceTrackingSummary();
  const playerProgress = createProgressLogger({
    label: "players",
    total: boundedPlayerIds.length,
    minIntervalMs: 1000
  });
  let nextPlayerIndex = 0;
  let stoppedForRuntimeBudget = false;
  let abandonedPlayerCount = 0;
  const identityRefusals: NonNullable<RollingPlayerRunSummary["identityRefusals"]> = [];
  const completedIndexes = new Set<number>();
  const runPlayerWorker = async () => {
    while (true) {
      const currentIndex = nextPlayerIndex;
      if (currentIndex >= boundedPlayerIds.length) return;
      if (
        (options.stopClaimingPlayersAtMs !== undefined &&
          Date.now() >= options.stopClaimingPlayersAtMs) ||
        isPastRunDeadline()
      ) {
        stoppedForRuntimeBudget = true;
        return;
      }
      nextPlayerIndex += 1;
      const playerId = boundedPlayerIds[currentIndex];

      const playerLabel = `[fetchRollingPlayerAverages] player:${playerId}`;
      console.time(playerLabel);
      try {
        await processClaimedPlayer(playerId);
        completedIndexes.add(currentIndex);
      } catch (error) {
        // A real appearance without a known game id: this player writes nothing in this run, the exact reason is
        // reported, and the run continues (the player counts as handled, so resume does not loop on it).
        if (error instanceof RollingGameIdentityError) {
          identityRefusals.push({ playerId: error.playerId, gameDate: error.gameDate, wgoGameId: error.wgoGameId,
            reason: error.reason });
          completedIndexes.add(currentIndex);
          console.error("[fetchRollingPlayerAverages] Refused player: game identity missing", error.message);
          continue;
        }
        // Past the deadline every error ends the player the same way: it is
        // left unfinished for the next invocation and this worker stops.
        if (!(error instanceof RollingInFlightDeadlineError) && !isPastRunDeadline()) {
          throw error;
        }
        abandonedPlayerCount += 1;
        stoppedForRuntimeBudget = true;
        console.warn(
          "[fetchRollingPlayerAverages] In-flight deadline reached; abandoned player",
          JSON.stringify({ playerId, detail: getErrorMessage(error) })
        );
        return;
      } finally {
        console.timeEnd(playerLabel);
      }
    }
  };
  // Runs one claimed player to completion. Throws RollingInFlightDeadlineError
  // (from a phase check or a retry that ran out of time) to abandon it.
  // Players in one recompute share game reads. The next run sees corrections and late rows.
  const lineCache = new Map<number, LineCombinationRow[]>();
  const processClaimedPlayer = async (playerId: number) => {
        const { rows, diagnostics } = await processPlayer(
          playerId,
          ledger,
          knownGameIds,
          games,
          options,
          lineCache
        );
        coverageWarnings += diagnostics.coverageWarningCount;
        suspiciousOutputWarnings += diagnostics.suspiciousOutputCount;
        unknownGameIds += diagnostics.unknownGameIdCount;
        freshnessBlockers += diagnostics.freshnessBlockerCount;
        mergeSourceTrackingSummary(sourceTracking, diagnostics.sourceTracking);
        if (!rows.length) {
          processedPlayers += 1;
          playerProgress.update(
            processedPlayers,
            `player:${playerId} rowsUpserted:${rowsUpserted} coverageWarn:${coverageWarnings} suspicious:${suspiciousOutputWarnings} freshness:${freshnessBlockers}`
          );
          return;
        }
        assertBeforeRunDeadline(`player ${playerId} upsert`);
        playersWithRows += 1;
        const totalBatches = Math.ceil(rows.length / batchSize);
        const upsertPhaseStartedAt = Date.now();
        logPipelinePhase({
          phase: "upsert",
          status: "start",
          details: {
            playerId,
            rows: rows.length,
            totalBatches,
            batchSize
          }
        });
        playerProgress.update(
          processedPlayers,
          `player:${playerId} preparedRows:${rows.length} batches:${totalBatches} rowsUpserted:${rowsUpserted} coverageWarn:${coverageWarnings} suspicious:${suspiciousOutputWarnings} freshness:${freshnessBlockers}`
        );
        try {
          for (let i = 0; i < rows.length; i += batchSize) {
            const batch = rows.slice(i, i + batchSize);
            const batchNumber = Math.floor(i / batchSize) + 1;
            const batchSummary = summarizeUpsertBatch(batch as RollingUpsertRow[]);
            if (options.debugUpsertPayload || options.dryRunUpsert) {
              console.info(
                "[fetchRollingPlayerAverages] upsertBatchSummary",
                JSON.stringify({
                  playerId,
                  batchNumber,
                  totalBatches,
                  dryRunUpsert: Boolean(options.dryRunUpsert),
                  ...batchSummary
                })
              );
            }
            if (options.dryRunUpsert) {
              if (options.dryRunBatchObserver) {
                const { rankingRows, supportRows } =
                  splitRollingUpsertBatchForDurableStorage(
                    batch as RollingUpsertRow[]
                  );
                options.dryRunBatchObserver({
                  playerId,
                  batchNumber,
                  totalBatches,
                  rankingRows,
                  supportRows
                });
              }
              playerProgress.update(
                processedPlayers,
                `player:${playerId} validatedBatch:${batchNumber}/${totalBatches} rowsPrepared:${rows.length} coverageWarn:${coverageWarnings} suspicious:${suspiciousOutputWarnings} freshness:${freshnessBlockers}`
              );
              continue;
            }
            await upsertLimit(async () => {
              assertBeforeRunDeadline(`player ${playerId} upsert batch ${batchNumber}`);
              return executeWithSlowLog(
                `upsert player:${playerId} batch:${batchNumber}/${totalBatches} rows:${batch.length}`,
                () =>
                  executeWithRetry(
                    `upsert player:${playerId} batch:${batchNumber}/${totalBatches}`,
                    async () => {
                      await upsertRollingPlayerMetricsBatch(
                        batch as RollingUpsertRow[],
                        options.writer
                      );
                    }
                  )
              );
            });
            rowsUpserted += batch.length;
            playerProgress.update(
              processedPlayers,
              `player:${playerId} upsertedBatch:${batchNumber}/${totalBatches} rowsUpserted:${rowsUpserted} coverageWarn:${coverageWarnings} suspicious:${suspiciousOutputWarnings} freshness:${freshnessBlockers}`
            );
          }
        } catch (error) {
          const errorSummary = toSerializableError(error);
          logPipelinePhase({
            phase: "upsert",
            status: "failed",
            durationMs: Date.now() - upsertPhaseStartedAt,
            details: {
              playerId,
              rows: rows.length,
              totalBatches,
              rowsUpsertedSoFar: rowsUpserted,
              error: getErrorMessage(error)
            }
          });
          // A retry that ran out of deadline abandons the player, like a
          // phase check does; the next invocation redoes its rows.
          if (isPastRunDeadline() && !(error instanceof RollingInFlightDeadlineError)) {
            throw new RollingInFlightDeadlineError(
              `player ${playerId} upsert retry: ${getErrorMessage(error)}`
            );
          }
          if (options.debugUpsertPayload || !options.skipDiagnostics) {
            console.error(
              "[fetchRollingPlayerAverages] upsertFailureDetail",
              JSON.stringify({
                playerId,
                rows: rows.length,
                totalBatches,
                rowsUpsertedSoFar: rowsUpserted,
                error: errorSummary
              })
            );
          }
          throw error;
        }
        logPipelinePhase({
          phase: "upsert",
          status: "complete",
          durationMs: Date.now() - upsertPhaseStartedAt,
          details: {
            playerId,
            rows: rows.length,
            totalBatches,
            rowsUpsertedSoFar: rowsUpserted
          }
        });
        // Keep a tiny pause between players to reduce lock contention spikes.
        await delay(20);
        processedPlayers += 1;
        playerProgress.update(
          processedPlayers,
          `player:${playerId} rowsUpserted:${rowsUpserted} coverageWarn:${coverageWarnings} suspicious:${suspiciousOutputWarnings} freshness:${freshnessBlockers}`
        );
  };

  const workerCount = Math.min(playerConcurrency, boundedPlayerIds.length);
  await Promise.all(
    Array.from({ length: workerCount }, () => runPlayerWorker())
  );

  playerProgress.finish(
    processedPlayers,
    `rowsUpserted:${rowsUpserted} playersWithRows:${playersWithRows} coverageWarn:${coverageWarnings} suspicious:${suspiciousOutputWarnings} freshness:${freshnessBlockers}`
  );

  // Players are claimed in id order and a non-deadline failure throws above,
  // so the resume point is the end of the contiguous completed prefix. A
  // player abandoned at the deadline (and any later one a sibling worker
  // finished) sits past it and is redone by the next invocation.
  let claimedPlayerCount = 0;
  while (completedIndexes.has(claimedPlayerCount)) claimedPlayerCount += 1;
  const lastClaimedPlayerId =
    claimedPlayerCount > 0 ? boundedPlayerIds[claimedPlayerCount - 1] : null;
  const remainingPlayerCount = filteredPlayerIds.length - claimedPlayerCount;
  const stoppedReason: NonNullable<RollingPlayerRunSummary["stoppedReason"]> =
    remainingPlayerCount === 0
      ? "complete"
      : stoppedForRuntimeBudget
        ? "runtime_budget"
        : "max_players";
  if (stoppedForRuntimeBudget) {
    console.warn(
      "[fetchRollingPlayerAverages] Runtime budget reached; stopped claiming players",
      JSON.stringify({
        abandonedPlayerCount,
        claimedPlayerCount,
        remainingPlayerCount,
        lastClaimedPlayerId
      })
    );
  }

  logPipelinePhase({
    phase: "summary",
    status: "start",
    details: {
      processedPlayers,
      playersWithRows,
      rowsUpserted
    }
  });
  const runSummary = buildRunSummary({
    rowsUpserted,
    processedPlayers,
    playersWithRows,
    coverageWarnings,
    suspiciousOutputWarnings,
    unknownGameIds,
    freshnessBlockers,
    sourceTracking,
    lastProcessedPlayerId: lastClaimedPlayerId,
    nextResumeFrom:
      remainingPlayerCount > 0
        ? (lastClaimedPlayerId ?? resumePlayerId ?? null)
        : null,
    totalPlayersAfterResumeFilter: filteredPlayerIds.length,
    remainingPlayerCount,
    stoppedReason,
    abandonedPlayerCount,
    identityRefusals
  });
  console.info(
    "[fetchRollingPlayerAverages] Completed run",
    JSON.stringify(runSummary)
  );
  logPipelinePhase({
    phase: "summary",
    status: "complete",
    details: {
      processedPlayers,
      playersWithRows,
      rowsUpserted,
      coverageWarnings,
      suspiciousOutputWarnings,
      unknownGameIds,
      freshnessBlockers
    }
  });
  return runSummary;
}

export const __testables = {
  fetchLineCombinations,
  fetchPowerPlayCombinations,
  rollingIdentityDecision,
  fetchCounts,
  fetchGames,
  buildGameRecords,
  buildRunSummary,
  summarizeSourceTracking,
  getGoalsPer60ToiSeconds,
  getToiSeconds,
  normalizeNumericFields,
  didPlayerCountAsAppearance,
  applyGpOutputs,
  getGpOutputCompatibilityMode,
  deriveOutputs,
  getOptionalPpContextOutputs,
  getPpShareComponents,
  initAccumulator,
  normalizeStrengthStates,
  normalizePlayerIdList,
  shouldUseDateScopedPlayerSelection,
  buildPlayerHistoryReadOptions,
  isWithinRequestedWriteWindow,
  shouldWarnAboutDisabledImplicitAutoResume,
  filterPlayerIdsForResume,
  splitRollingUpsertRowForDurableStorage,
  upsertRollingPlayerMetricsBatch
};

const fetchRollingPlayerAveragesModule = { main };

export default fetchRollingPlayerAveragesModule;
