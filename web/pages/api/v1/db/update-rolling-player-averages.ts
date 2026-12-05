/**
 * Update Rolling Player Averages Endpoint
 *
 * This endpoint calculates and updates rolling averages for player statistics.
 * It supports various query parameters to control the scope and behavior of the update.
 *
 * Query Parameters:
 * 
 * Scope & Filtering:
 * - playerId (number, optional): Specific player ID to process. If omitted, processes all players (subject to other filters).
 * - season (number, optional): Filter games by season ID (e.g., 20232024).
 * - startDate (string, optional): Filter games starting from this date (YYYY-MM-DD).
 * - endDate (string, optional): Filter games up to this date (YYYY-MM-DD).
 * - strength / strengths (string, optional): Comma-separated rolling strengths to recompute. Supports all, 5v5, ev, pp, pk. Defaults to all strengths.
 * - resumeFrom (number, optional): Resume processing from a specific player ID (exclusive). Useful for continuing interrupted batch jobs.
 *   Implicit auto-resume is intentionally disabled; broad runs process the full player set unless `resumeFrom` is provided explicitly.
 * - maxPlayers (number, optional): Cap the number of players processed in a single run. Useful for bounded serverless invocations.
 * 
 * Refresh Strategy:
 * - fullRefresh (boolean, optional): If true, skips auto-resume and reprocesses everything. Defaults to false.
 * - fullRefreshMode (string, optional): Strategy for full refresh clear step.
 *   - "overwrite_only" (default): Skip pre-delete and rely on upsert overwrite. Good for targeted recalculation.
 *   - "rpc_truncate" (explicit opt-in): DB-side RPC truncates the whole table quickly. Best for complete wipes.
 *   - "delete" (explicit opt-in): Legacy chunked delete of the whole table by player_id range.
 *   The two table-clearing modes are refused (400) with dryRunUpsert or any scope flag
 *   (playerId, season, startDate, endDate, strength(s), resumeFrom, maxPlayers, autoResume).
 * 
 * Performance Tuning:
 * - deleteChunkSize (number, optional): Batch size for deleting rows during a full refresh (legacy delete mode). Defaults to 50000.
 * - playerConcurrency (number, optional): Number of players to process in parallel. Defaults to 1 (4 in full refresh mode).
 * - upsertBatchSize (number, optional): Batch size for upserts into rolling_player_game_metrics. Defaults to 500 (800 in full refresh mode).
 * - upsertConcurrency (number, optional): Number of concurrent upsert requests per batch. Defaults to 1.
 * - skipDiagnostics (boolean, optional): If true, skips coverage/source-tracking/suspicious-output diagnostics to reduce log volume and CPU overhead.
 * - dryRunUpsert (boolean, optional): If true, derives rows and logs per-batch payload summaries without writing to Supabase.
 * - debugUpsertPayload (boolean, optional): If true, logs per-batch payload summaries and structured upsert failure details.
 * - fastMode (boolean, optional): Applies speed-oriented defaults when explicit tuning params are omitted:
 *   playerConcurrency=4, upsertConcurrency=4, skipDiagnostics=true.
 * - autoResume (boolean, optional): If true, loops through bounded player batches using the emitted resume cursor.
 * - autoResumeMaxRuntimeMs (number, optional): Max auto-resume loop runtime before stopping between batches. Defaults to 220000.
 * - disableAutoResumeRuntimeBudget (boolean, optional): If true, removes the auto-resume loop runtime cap for manual backfills.
 *
 * Runtime Budget & Daily Resume:
 * - maxRuntimeMs (number, optional): Stop claiming new players this many ms after the request starts. In-flight players finish.
 *   Defaults to 180000 for the daily_incremental profile (the scheduled path), so the run answers inside the 240 s function cap.
 *   A run that stops at the budget returns 207 with `resume.request`, the exact parameters that continue it.
 * - disableRuntimeBudget (boolean, optional): If true, removes that default for manual runs without a function time limit.
 * - deadlineAt (number, optional): Epoch ms hard deadline. In-flight players are abandoned at their next phase boundary and
 *   retries stop waiting, so the run answers before the function is killed; abandoned players sit past `resume.nextResumeFrom`.
 *   Defaults to 220000 ms after the request starts for the daily_incremental profile; disableRuntimeBudget removes it.
 * - continueDailyWindow (boolean, optional): Implicit daily window only. Continues after today's newest `resumeCursor`
 *   recorded in cron_job_audit for the same window, or returns 200 without work when today's window is already complete.
 *
 * Example URLs:
 * - Process a single player: /api/v1/db/update-rolling-player-averages?playerId=8478402
 * - Process a specific season: /api/v1/db/update-rolling-player-averages?season=20232024
 * - Full refresh for all players (upsert overwrite): /api/v1/db/update-rolling-player-averages?fullRefresh=true
 * - Truncate, then rebuild every player: /api/v1/db/update-rolling-player-averages?fullRefresh=true&fullRefreshMode=rpc_truncate
 * - Full refresh with concurrency limit: /api/v1/db/update-rolling-player-averages?fullRefresh=true&playerConcurrency=2&upsertBatchSize=1000
 * - Resume from a player ID: /api/v1/db/update-rolling-player-averages?resumeFrom=8477000
 * - Date range: /api/v1/db/update-rolling-player-averages?startDate=2023-10-01&endDate=2023-11-01
 * - Faster current-season sweep: /api/v1/db/update-rolling-player-averages?season=20252026&fastMode=true
 * - True 5v5-only smoke check: /api/v1/db/update-rolling-player-averages?season=20252026&startDate=2026-03-01&endDate=2026-04-16&strength=5v5&fastMode=true&skipDiagnostics=true&maxPlayers=10
 * - Deliberate broad true 5v5 recompute: /api/v1/db/update-rolling-player-averages?season=20252026&startDate=2026-03-01&endDate=2026-04-16&strength=5v5&fastMode=true&skipDiagnostics=true&executionProfile=overnight
 *
 * Notes:
 * - Table-clearing full refresh modes operate on the entire table, so the route refuses them for scoped or dry-run requests.
 * - For targeted backfills or corrections, prefer `playerId`, `season`, or an explicit `resumeFrom` without `fullRefresh=true`.
 * - A bare GET/POST call with no scope params uses the `daily_incremental` profile plus an implicit recent lookback window for maintenance convenience; that default is not a one-day smoke test.
 * - For a true one-day operational probe, pass explicit `startDate` and `endDate` with the same YYYY-MM-DD value.
 * - Explicit multi-week date-window requests must be bounded by `playerId`, `resumeFrom`, or `maxPlayers`; use `executionProfile=overnight` or `confirmBroadRun=true` for intentional broad runs.
 */
// /api/v1/db/update-rolling-player-averages

// 8473548

import {
  parseQueryBoolean,
  parseQueryNumber,
  parseQueryPositiveInt,
  parseQueryString
} from "lib/api/queryParams";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { withNhlOffSeasonSkip } from "lib/cron/nhlOffSeason";
import {
  inferRollingExecutionProfile,
  isRollingExecutionProfile,
  resolveRollingFullRefreshMode,
  ROLLING_EXECUTION_PROFILE_BUDGETS_MS,
  ROLLING_EXECUTION_PROFILE_DEFAULTS,
  type RollingExecutionProfile
} from "lib/rollingPlayerOperationalPolicy";
import { getRollingForgeStageDependencyContract } from "lib/rollingForgePipeline";
import {
  formatRollingDailyStrengthKey,
  readRollingDailyResumeState,
  type RollingDailyResumeCursor
} from "lib/rollingPlayerDailyResume";
import supabaseServer from "lib/supabase/server";
import type {
  RollingPlayerRunSummary,
  RollingWriter,
  RollingWriterTag,
  StrengthState
} from "lib/supabase/Upserts/fetchRollingPlayerAverages";
import { randomUUID } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import adminOnly from "utils/adminOnlyMiddleware";

type ResponseBody = {
  resumeCursor?: RollingDailyResumeCursor;
  dryRunUpsert?: boolean;
  rollingWriter?: RollingWriter;
  message: string;
  success?: boolean;
  operationStatus?: "success" | "warning" | "blocked" | "partial";
  warning?: string | null;
  rankingSourceDate?: string;
  rankingSourceSeason?: number;
  executionProfile?: RollingExecutionProfile;
  executionScope?: {
    startDate: string | null;
    endDate: string | null;
    historyReadMode: "full_selected_scope_through_end_date";
    implicitDailyWindowApplied: boolean;
    windowDays: number | null;
    smokeTestComparable: boolean;
    smokeTestGuidance: string | null;
  };
  runtimeBudget?: {
    budgetMs: number;
    budgetLabel: string;
    durationMs: number;
    durationLabel: string;
    withinBudget: boolean;
  };
  progressGuidance?: {
    responseMode: "buffered";
    progressEndpoint: null;
    recommendedOperatorPath: string;
    resumeStrategy: string;
  };
  appliedPlayerLimit?: number;
  playerClaimBudgetMs?: number | null;
  inFlightDeadlineAt?: number | null;
  resume?: {
    required: true;
    nextResumeFrom: number | null;
    remainingPlayerCount: number;
    request: Record<string, string | number>;
    guidance: string;
  };
  dependencyContract?: ReturnType<typeof getRollingForgeStageDependencyContract>;
  runSummary?: RollingPlayerRunSummary;
  autoResume?: {
    enabled: boolean;
    batchesRun: number;
    maxBatches: number;
    maxRuntimeMs: number | null;
    runtimeBudgetDisabled: boolean;
    stoppedReason:
      | "complete"
      | "max_batches"
      | "runtime_budget"
      | "stalled";
    initialResumeFrom: number | null;
    nextResumeFrom: number | null;
    maxPlayersPerBatch: number | null;
    batches: Array<{
      batch: number;
      resumeFrom: number | null;
      lastProcessedPlayerId: number | null;
      nextResumeFrom: number | null;
      processedPlayers: number;
      rowsUpserted: number;
      remainingPlayerCount: number;
    }>;
  };
  freshnessGate?: {
    status: "PASS" | "FAIL";
    blockerCount: number;
    bypassed: boolean;
    action: string;
  };
};

type FullRefreshMode = "rpc_truncate" | "overwrite_only" | "delete";
type EndpointPhase = "request" | "execute" | "response";
const DEFAULT_INCREMENTAL_LOOKBACK_DAYS = 14;
const DAILY_INCREMENTAL_BROAD_WINDOW_LIMIT_DAYS =
  DEFAULT_INCREMENTAL_LOOKBACK_DAYS + 1;
const DEFAULT_AUTO_RESUME_MAX_PLAYERS = 25;
const DEFAULT_AUTO_RESUME_MAX_BATCHES = 20;
const DEFAULT_AUTO_RESUME_MAX_RUNTIME_MS = 220_000;
// Leaves about 60 s of the 240 s function cap for in-flight players, the
// response and the cron audit insert.
const DEFAULT_DAILY_PLAYER_CLAIM_BUDGET_MS = 180_000;
// In-flight players are abandoned here, 20 s before the function cap, so the
// response and the audit insert still go out.
const DEFAULT_DAILY_IN_FLIGHT_DEADLINE_MS = 220_000;
const VALID_STRENGTH_STATES = new Set<StrengthState>([
  "all",
  "5v5",
  "ev",
  "pp",
  "pk"
]);

function logEndpointPhase(args: {
  phase: EndpointPhase;
  status: "start" | "complete" | "failed";
  durationMs?: number;
  details?: Record<string, unknown>;
}) {
  console.info(
    "[update-rolling-player-averages] phase",
    JSON.stringify({
      phase: args.phase,
      status: args.status,
      ...(typeof args.durationMs === "number"
        ? { durationMs: args.durationMs }
        : {}),
      ...(args.details ?? {})
    })
  );
}

function parseFullRefreshMode(
  param: string | string[] | undefined
): FullRefreshMode | undefined {
  const value = parseQueryString(param);
  if (!value) return undefined;
  const normalized = value.toLowerCase();
  if (
    normalized === "rpc_truncate" ||
    normalized === "overwrite_only" ||
    normalized === "delete"
  ) {
    return normalized;
  }
  return undefined;
}

function parseExecutionProfile(
  param: string | string[] | undefined
) : RollingExecutionProfile | undefined {
  const value = parseQueryString(param);
  if (isRollingExecutionProfile(value)) return value;
  return undefined;
}

function parseStrengthScope(
  strengthParam: string | string[] | undefined,
  strengthsParam: string | string[] | undefined
) : StrengthState[] | undefined {
  const values = [strengthParam, strengthsParam]
    .flatMap((param) => {
      if (param === undefined) return [];
      return Array.isArray(param) ? param : [param];
    })
    .flatMap((value) => value.split(","))
    .map((value) => value.trim().toLowerCase())
    .filter((value): value is StrengthState =>
      VALID_STRENGTH_STATES.has(value as StrengthState)
    );
  return values.length ? Array.from(new Set(values)) : undefined;
}

function getRequestParam(
  req: NextApiRequest,
  key: string
): string | string[] | undefined {
  const queryValue = req.query[key];
  if (queryValue !== undefined) {
    return queryValue;
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }

  const value = (body as Record<string, unknown>)[key];
  if (typeof value === "string") return value;
  if (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string")
  ) {
    return value as string[];
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function isoDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function resolveImplicitDailyWindow(): { startDate: string; endDate: string } {
  const end = new Date();
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - DEFAULT_INCREMENTAL_LOOKBACK_DAYS);
  return {
    startDate: isoDateOnly(start),
    endDate: isoDateOnly(end)
  };
}

function formatDurationLabel(durationMs: number) {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

function computeInclusiveWindowDays(
  startDate: string | undefined,
  endDate: string | undefined
): number | null {
  if (!startDate || !endDate) return null;
  const startMs = Date.parse(`${startDate}T00:00:00.000Z`);
  const endMs = Date.parse(`${endDate}T00:00:00.000Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return null;
  }
  return Math.floor((endMs - startMs) / 86400000) + 1;
}

function buildExecutionScopeSummary(args: {
  startDate: string | undefined;
  endDate: string | undefined;
  implicitDailyWindowApplied: boolean;
}) {
  const windowDays = computeInclusiveWindowDays(args.startDate, args.endDate);
  const smokeTestComparable = windowDays === 1;
  return {
    startDate: args.startDate ?? null,
    endDate: args.endDate ?? null,
    historyReadMode: "full_selected_scope_through_end_date" as const,
    implicitDailyWindowApplied: args.implicitDailyWindowApplied,
    windowDays,
    smokeTestComparable,
    smokeTestGuidance: smokeTestComparable
      ? null
      : "This run is not a one-day smoke test. Use explicit startDate=endDate for a true one-day operational probe."
  };
}

function buildRuntimeBudgetSummary(
  executionProfile: RollingExecutionProfile,
  durationMs: number
) {
  const budgetMs = ROLLING_EXECUTION_PROFILE_BUDGETS_MS[executionProfile];
  return {
    budgetMs,
    budgetLabel: formatDurationLabel(budgetMs),
    durationMs,
    durationLabel: formatDurationLabel(durationMs),
    withinBudget: durationMs <= budgetMs
  };
}

function buildBroadRunBlockerMessage(args: {
  windowDays: number;
  limitDays: number;
}) {
  return `Explicit rolling recomputes wider than ${args.limitDays} days must be bounded by playerId, resumeFrom, or maxPlayers. This request spans ${args.windowDays} days. Use maxPlayers for smoke checks, playerId for targeted repairs, or executionProfile=overnight/confirmBroadRun=true for deliberate broad recomputes.`;
}

function buildProgressGuidance(args: {
  executionProfile: RollingExecutionProfile | undefined;
  executionScope: ReturnType<typeof buildExecutionScopeSummary>;
  maxPlayers: number | undefined;
}): NonNullable<ResponseBody["progressGuidance"]> {
  const isBroad =
    (args.executionScope.windowDays ?? 0) >
    DAILY_INCREMENTAL_BROAD_WINDOW_LIMIT_DAYS;
  return {
    responseMode: "buffered",
    progressEndpoint: null,
    recommendedOperatorPath: isBroad
      ? "Use maxPlayers for chunked browser-triggered runs, playerId for targeted repairs, or executionProfile=overnight for deliberate broad recomputes. A future async job table should expose pollable progress before broad browser runs are treated as ergonomic."
      : "Use explicit same-day startDate/endDate requests for smoke checks; broader browser-triggered runs should be bounded with maxPlayers.",
    resumeStrategy:
      args.maxPlayers != null
        ? "When chunking manually with maxPlayers, resume with an explicit resumeFrom value chosen from the last successfully processed player in the response/logs."
        : args.executionProfile === "overnight"
          ? "Overnight runs are intentionally buffered today; check cron/audit logs for completion until an async progress table exists."
          : "A run that reaches its runtime budget returns 207 with resume.request. The implicit daily window can also continue with continueDailyWindow=true."
  };
}

function addNestedNumbers(target: Record<string, any>, incoming: Record<string, any>) {
  for (const [key, value] of Object.entries(incoming)) {
    if (typeof value === "number") {
      target[key] = (typeof target[key] === "number" ? target[key] : 0) + value;
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      target[key] = target[key] && typeof target[key] === "object" ? target[key] : {};
      addNestedNumbers(target[key], value as Record<string, any>);
    }
  }
}

function mergeRollingRunSummaries(
  aggregate: RollingPlayerRunSummary | null,
  current: RollingPlayerRunSummary
): RollingPlayerRunSummary {
  if (!aggregate) {
    return {
      ...current,
      sourceTracking: JSON.parse(JSON.stringify(current.sourceTracking))
    };
  }

  addNestedNumbers(
    aggregate.sourceTracking as unknown as Record<string, any>,
    current.sourceTracking as unknown as Record<string, any>
  );

  return {
    ...aggregate,
    rowsUpserted: aggregate.rowsUpserted + current.rowsUpserted,
    processedPlayers: aggregate.processedPlayers + current.processedPlayers,
    playersWithRows: aggregate.playersWithRows + current.playersWithRows,
    coverageWarnings: aggregate.coverageWarnings + current.coverageWarnings,
    suspiciousOutputWarnings:
      aggregate.suspiciousOutputWarnings + current.suspiciousOutputWarnings,
    unknownGameIds: aggregate.unknownGameIds + current.unknownGameIds,
    freshnessBlockers: aggregate.freshnessBlockers + current.freshnessBlockers,
    identityRefusals: [...(aggregate.identityRefusals ?? []), ...(current.identityRefusals ?? [])],
    lastProcessedPlayerId: current.lastProcessedPlayerId ?? null,
    nextResumeFrom: current.nextResumeFrom ?? null,
    totalPlayersAfterResumeFilter: current.totalPlayersAfterResumeFilter ?? 0,
    remainingPlayerCount: current.remainingPlayerCount ?? 0,
    stoppedReason: current.stoppedReason
  };
}

/**
 * Writer tag for the stamp-integrity triggers (migration 20261207100000).
 * Only the two receipt-bearing writers always stamp:
 * - `daily`: the rolling-forge pipeline's dated recompute stage, which marks
 *   its in-process request with `x-fhfh-rolling-writer: daily`;
 * - `scoped_repair`: a request shaped like the Rankings scoped-repair receipt
 *   (targeted_repair, one date, whole cohort, 5v5 only, no overrides).
 * A bare call (weekly job 278) is `maintenance`; anything else is `manual`.
 */
export function resolveRollingWriterTag(args: {
  pipelineWriterHeader: string | undefined;
  explicitExecutionProfile: RollingExecutionProfile | undefined;
  shouldApplyImplicitDailyWindow: boolean;
  requestedStartDate: string | undefined;
  requestedEndDate: string | undefined;
  season: number | undefined;
  playerId: number | undefined;
  strengths: StrengthState[] | undefined;
  fullRefresh: boolean | undefined;
  autoResume: boolean;
  bypassFreshnessBlockers: boolean | undefined;
  resumeFrom: number | undefined;
  maxPlayers: number | undefined;
}): RollingWriterTag {
  const dated = args.requestedStartDate != null && args.requestedEndDate != null;
  if (
    args.explicitExecutionProfile === "targeted_repair" &&
    dated && args.requestedStartDate === args.requestedEndDate &&
    args.season != null && args.playerId == null &&
    args.strengths?.length === 1 && args.strengths[0] === "5v5" &&
    !args.fullRefresh && !args.autoResume && !args.bypassFreshnessBlockers &&
    args.resumeFrom == null && args.maxPlayers == null
  ) {
    return "scoped_repair";
  }
  if (
    args.pipelineWriterHeader === "daily" && dated &&
    (args.explicitExecutionProfile === "daily_incremental" || args.explicitExecutionProfile === "overnight")
  ) {
    return "daily";
  }
  return args.shouldApplyImplicitDailyWindow ? "maintenance" : "manual";
}

function getAuditJobName(req: NextApiRequest): string {
  // Matches withCronJobAudit's default job name, so this route reads its own rows.
  return (req.url ?? "").split("?")[0]?.trim() || "unknown";
}

export async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ResponseBody>
) {
  const requestStartedAt = Date.now();
  const dependencyContract = getRollingForgeStageDependencyContract(
    "rolling_player_recompute"
  );
  let runSummary: RollingPlayerRunSummary | undefined;
  let failedWriteCursor: RollingDailyResumeCursor | undefined;
  logEndpointPhase({
    phase: "request",
    status: "start",
    details: {
      method: req.method ?? null
    }
  });
  if (req.method === "HEAD") {
    res.setHeader("Allow", "GET, POST, HEAD");
    logEndpointPhase({
      phase: "response",
      status: "complete",
      details: {
        method: req.method ?? null,
        statusCode: 200
      }
    });
    res.status(200).json({ message: "Rolling player averages endpoint OK." });
    return;
  }

  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, HEAD");
    logEndpointPhase({
      phase: "response",
      status: "complete",
      details: {
        method: req.method ?? null,
        statusCode: 405
      }
    });
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    const playerId = parseQueryNumber(getRequestParam(req, "playerId"));
    const season = parseQueryNumber(getRequestParam(req, "season"));
    const requestedStartDate = parseQueryString(getRequestParam(req, "startDate"));
    const requestedEndDate = parseQueryString(getRequestParam(req, "endDate"));
    const strengths = parseStrengthScope(
      getRequestParam(req, "strength"),
      getRequestParam(req, "strengths")
    );
    const resumeFrom = parseQueryNumber(getRequestParam(req, "resumeFrom"));
    const maxPlayers = parseQueryPositiveInt(getRequestParam(req, "maxPlayers"));
    const fullRefresh = parseQueryBoolean(getRequestParam(req, "fullRefresh"));
    const fullRefreshMode = parseFullRefreshMode(getRequestParam(req, "fullRefreshMode"));
    const deleteChunkSize = parseQueryPositiveInt(getRequestParam(req, "deleteChunkSize"));
    const playerConcurrency = parseQueryPositiveInt(getRequestParam(req, "playerConcurrency"));
    const upsertBatchSize = parseQueryPositiveInt(getRequestParam(req, "upsertBatchSize"));
    const upsertConcurrency = parseQueryPositiveInt(getRequestParam(req, "upsertConcurrency"));
    const skipDiagnostics = parseQueryBoolean(getRequestParam(req, "skipDiagnostics"));
    const dryRunUpsert = parseQueryBoolean(getRequestParam(req, "dryRunUpsert"));
    const debugUpsertPayload = parseQueryBoolean(getRequestParam(req, "debugUpsertPayload"));
    const fastMode = parseQueryBoolean(getRequestParam(req, "fastMode"));
    const autoResume = parseQueryBoolean(getRequestParam(req, "autoResume")) ?? false;
    const autoResumeMaxBatches =
      parseQueryPositiveInt(getRequestParam(req, "autoResumeMaxBatches")) ??
      DEFAULT_AUTO_RESUME_MAX_BATCHES;
    const disableAutoResumeRuntimeBudget =
      parseQueryBoolean(getRequestParam(req, "disableAutoResumeRuntimeBudget")) ??
      false;
    const autoResumeMaxRuntimeMs = disableAutoResumeRuntimeBudget
      ? null
      : parseQueryPositiveInt(getRequestParam(req, "autoResumeMaxRuntimeMs")) ??
        DEFAULT_AUTO_RESUME_MAX_RUNTIME_MS;
    const maxRuntimeMs = parseQueryPositiveInt(getRequestParam(req, "maxRuntimeMs"));
    const requestedDeadlineAt = parseQueryPositiveInt(getRequestParam(req, "deadlineAt"));
    const disableRuntimeBudget =
      parseQueryBoolean(getRequestParam(req, "disableRuntimeBudget")) ?? false;
    const continueDailyWindow =
      parseQueryBoolean(getRequestParam(req, "continueDailyWindow")) ?? false;
    const confirmBroadRun = parseQueryBoolean(getRequestParam(req, "confirmBroadRun"));
    const bypassFreshnessBlockers = parseQueryBoolean(
      getRequestParam(req, "bypassFreshnessBlockers")
    );
    const explicitExecutionProfile = parseExecutionProfile(
      getRequestParam(req, "executionProfile")
    );
    const shouldApplyImplicitDailyWindow =
      playerId === undefined &&
      season === undefined &&
      requestedStartDate === undefined &&
      requestedEndDate === undefined &&
      resumeFrom === undefined &&
      !fullRefresh &&
      explicitExecutionProfile == null;
    const implicitDailyWindow = shouldApplyImplicitDailyWindow
      ? resolveImplicitDailyWindow()
      : null;
    const startDate = requestedStartDate ?? implicitDailyWindow?.startDate;
    const endDate = requestedEndDate ?? implicitDailyWindow?.endDate;
    const executionProfile =
      explicitExecutionProfile ??
      (playerId === undefined &&
      season === undefined &&
      requestedStartDate === undefined &&
      requestedEndDate === undefined &&
      !fullRefresh
        ? "daily_incremental"
        : fastMode
          ? inferRollingExecutionProfile({
              playerId,
              season,
              startDate,
              endDate,
              fullRefresh
            })
          : undefined);
    const allowImplicitDailyFreshnessWarning =
      implicitDailyWindow != null &&
      executionProfile === "daily_incremental" &&
      !bypassFreshnessBlockers;
    const profileDefaults = executionProfile
      ? ROLLING_EXECUTION_PROFILE_DEFAULTS[executionProfile]
      : undefined;
    const pipelineWriterHeader = req.headers?.["x-fhfh-rolling-writer"];
    const rollingWriter: RollingWriter = {
      tag: resolveRollingWriterTag({
        pipelineWriterHeader: typeof pipelineWriterHeader === "string" ? pipelineWriterHeader : undefined,
        explicitExecutionProfile,
        shouldApplyImplicitDailyWindow,
        requestedStartDate,
        requestedEndDate,
        season,
        playerId,
        strengths,
        fullRefresh,
        autoResume,
        bypassFreshnessBlockers,
        resumeFrom,
        maxPlayers
      }),
      runId: randomUUID()
    };
    const effectiveMaxPlayers =
      autoResume && maxPlayers === undefined
        ? DEFAULT_AUTO_RESUME_MAX_PLAYERS
        : maxPlayers;
    const executionScope = buildExecutionScopeSummary({
      startDate,
      endDate,
      implicitDailyWindowApplied: implicitDailyWindow != null
    });
    const fullRefreshPlan = fullRefresh
      ? resolveRollingFullRefreshMode({
          fullRefreshMode,
          dryRunUpsert,
          playerId,
          season,
          startDate,
          endDate,
          strengths,
          resumePlayerId: resumeFrom,
          maxPlayers: effectiveMaxPlayers
        })
      : null;
    if (fullRefreshPlan?.refusal) {
      logEndpointPhase({
        phase: "response",
        status: "complete",
        details: {
          statusCode: 400,
          fullRefreshMode: fullRefreshPlan.mode,
          reason: "table_clearing_full_refresh_with_scope"
        }
      });
      return res.status(400).json({
        message: fullRefreshPlan.refusal,
        success: false,
        operationStatus: "blocked"
      });
    }

    const isUnboundedBroadDateWindowRun =
      executionProfile !== "overnight" &&
      implicitDailyWindow == null &&
      playerId === undefined &&
      resumeFrom === undefined &&
      effectiveMaxPlayers === undefined &&
      !fullRefresh &&
      (executionScope.windowDays ?? 0) >
        DAILY_INCREMENTAL_BROAD_WINDOW_LIMIT_DAYS &&
      !confirmBroadRun;

    if (isUnboundedBroadDateWindowRun && executionScope.windowDays != null) {
      const message = buildBroadRunBlockerMessage({
        windowDays: executionScope.windowDays,
        limitDays: DAILY_INCREMENTAL_BROAD_WINDOW_LIMIT_DAYS
      });
      logEndpointPhase({
        phase: "response",
        status: "complete",
        details: {
          statusCode: 422,
          executionProfile,
          executionScope,
          reason: "unbounded_broad_date_window_run"
        }
      });
      return res.status(422).json({
        message,
        success: false,
        operationStatus: "blocked",
        warning: message,
        executionProfile,
        executionScope,
        progressGuidance: buildProgressGuidance({
          executionProfile,
          executionScope,
          maxPlayers: effectiveMaxPlayers
        }),
        appliedPlayerLimit: effectiveMaxPlayers,
        dependencyContract
      });
    }

    if (continueDailyWindow && implicitDailyWindow == null) {
      return res.status(400).json({
        message:
          "continueDailyWindow applies only to the implicit daily window. Remove explicit scope params, or pass resumeFrom with explicit dates instead.",
        success: false,
        operationStatus: "blocked"
      });
    }
    const dailyStrengthKey = formatRollingDailyStrengthKey(strengths);
    const buildResumeCursor = (
      summary: RollingPlayerRunSummary | undefined,
      partial: boolean
    ): RollingDailyResumeCursor | undefined =>
      implicitDailyWindow
        ? {
            v: 1,
            windowStartDate: implicitDailyWindow.startDate,
            windowEndDate: implicitDailyWindow.endDate,
            strengths: dailyStrengthKey,
            status: partial ? "partial" : "complete",
            nextResumeFrom: partial ? (summary?.nextResumeFrom ?? null) : null
          }
        : undefined;
    let effectiveResumeFrom = resumeFrom;
    if (continueDailyWindow && implicitDailyWindow) {
      const dailyResumeState = await readRollingDailyResumeState({
        client: supabaseServer,
        jobName: getAuditJobName(req),
        windowStartDate: implicitDailyWindow.startDate,
        windowEndDate: implicitDailyWindow.endDate,
        strengths: dailyStrengthKey
      });
      if (dailyResumeState.state === "blocked") return res.status(409).json({
        success: false, operationStatus: "blocked", message: "The prior rolling write requires reconciliation before continuation."
      });
      if (dailyResumeState.state === "complete") {
        return res.status(200).json({
          resumeCursor: buildResumeCursor(undefined, false),
          message:
            "Today's implicit daily rolling window is already complete; nothing to continue.",
          success: true,
          operationStatus: "success",
          executionProfile,
          executionScope,
          dependencyContract
        });
      }
      if (dailyResumeState.state === "resume") {
        effectiveResumeFrom = dailyResumeState.resumeFrom;
      }
    }
    if (implicitDailyWindow && !dryRunUpsert) {
      failedWriteCursor = { v: 1, windowStartDate: implicitDailyWindow.startDate, windowEndDate: implicitDailyWindow.endDate,
        strengths: dailyStrengthKey, status: "blocked", nextResumeFrom: null };
    }
    const playerClaimBudgetMs = disableRuntimeBudget
      ? null
      : (maxRuntimeMs ??
        (executionProfile === "daily_incremental"
          ? DEFAULT_DAILY_PLAYER_CLAIM_BUDGET_MS
          : null));
    const stopClaimingPlayersAtMs =
      playerClaimBudgetMs != null
        ? requestStartedAt + playerClaimBudgetMs
        : undefined;
    const inFlightDeadlineAt = disableRuntimeBudget
      ? null
      : (requestedDeadlineAt ??
        (executionProfile === "daily_incremental"
          ? requestStartedAt + DEFAULT_DAILY_IN_FLIGHT_DEADLINE_MS
          : null));
    const abortInFlightAtMs = inFlightDeadlineAt ?? undefined;

    const resolvedPlayerConcurrency =
      playerConcurrency ??
      (autoResume ? 1 : undefined) ??
      profileDefaults?.playerConcurrency ??
      (fastMode ? 4 : undefined);
    const resolvedUpsertBatchSize =
      upsertBatchSize ?? (autoResume ? 50 : undefined) ?? profileDefaults?.upsertBatchSize;
    const resolvedUpsertConcurrency =
      upsertConcurrency ??
      (autoResume ? 1 : undefined) ??
      profileDefaults?.upsertConcurrency ??
      (fastMode ? 4 : undefined);
    const resolvedSkipDiagnostics =
      skipDiagnostics ??
      (autoResume ? true : undefined) ??
      profileDefaults?.skipDiagnostics ??
      (fastMode ? true : undefined);
    logEndpointPhase({
      phase: "request",
      status: "complete",
      details: {
        playerId,
        season,
        startDate,
        endDate,
        strengths,
        resumeFrom: effectiveResumeFrom,
        continueDailyWindow,
        playerClaimBudgetMs,
        inFlightDeadlineAt,
        maxPlayers: effectiveMaxPlayers,
        fullRefresh,
        fullRefreshMode,
        executionProfile,
        implicitDailyWindowApplied: implicitDailyWindow != null,
        implicitDailyWindow,
        executionScope,
        playerConcurrency: resolvedPlayerConcurrency,
        upsertBatchSize: resolvedUpsertBatchSize,
        upsertConcurrency: resolvedUpsertConcurrency,
        skipDiagnostics: resolvedSkipDiagnostics,
        dryRunUpsert,
        debugUpsertPayload,
        fastMode,
        autoResume,
        autoResumeMaxBatches,
        autoResumeMaxRuntimeMs,
        disableAutoResumeRuntimeBudget
      }
    });

    const { main } = await import(
      "lib/supabase/Upserts/fetchRollingPlayerAverages"
    );

    console.info(
      "[update-rolling-player-averages] Triggered",
      JSON.stringify({
        playerId,
        season,
        startDate,
        endDate,
        strengths,
        fullRefresh,
        fullRefreshMode,
        executionProfile,
        implicitDailyWindowApplied: implicitDailyWindow != null,
        implicitDailyWindow,
        executionScope,
        playerConcurrency: resolvedPlayerConcurrency,
        upsertBatchSize: resolvedUpsertBatchSize,
        upsertConcurrency: resolvedUpsertConcurrency,
        skipDiagnostics: resolvedSkipDiagnostics,
        dryRunUpsert,
        debugUpsertPayload,
        fastMode,
        autoResume,
        autoResumeMaxBatches,
        autoResumeMaxRuntimeMs,
        disableAutoResumeRuntimeBudget
      })
    );
    const timerLabel = `[update-rolling-player-averages] total ${Date.now()}`;
    console.time(timerLabel);
    const executeStartedAt = Date.now();
    logEndpointPhase({
      phase: "execute",
      status: "start",
      details: {
        playerId,
        season,
        strengths,
        fullRefresh,
        fastMode
      }
    });

    let runtimeBudget:
      | ResponseBody["runtimeBudget"]
      | undefined;
    let autoResumeSummary: ResponseBody["autoResume"] | undefined;
    try {
      if (autoResume) {
        let currentResumeFrom = effectiveResumeFrom;
        let aggregateSummary: RollingPlayerRunSummary | null = null;
        let stoppedReason: NonNullable<ResponseBody["autoResume"]>["stoppedReason"] =
          "complete";
        const batches: NonNullable<ResponseBody["autoResume"]>["batches"] = [];

        for (let batch = 1; batch <= autoResumeMaxBatches; batch += 1) {
          if (
            autoResumeMaxRuntimeMs != null &&
            Date.now() - executeStartedAt >= autoResumeMaxRuntimeMs
          ) {
            stoppedReason = "runtime_budget";
            break;
          }

          const batchSummary = await main({
            playerId,
            season,
            startDate,
            endDate,
            strengths,
            resumePlayerId: currentResumeFrom,
            maxPlayers: effectiveMaxPlayers,
            forceFullRefresh: fullRefresh,
            fullRefreshMode,
            fullRefreshDeleteChunkSize: deleteChunkSize,
            playerConcurrency: resolvedPlayerConcurrency,
            upsertBatchSize: resolvedUpsertBatchSize,
            upsertConcurrency: resolvedUpsertConcurrency,
            skipDiagnostics: resolvedSkipDiagnostics,
            dryRunUpsert,
            debugUpsertPayload,
            stopClaimingPlayersAtMs,
            abortInFlightAtMs,
            writer: rollingWriter
          });

          aggregateSummary = mergeRollingRunSummaries(
            aggregateSummary,
            batchSummary
          );
          batches.push({
            batch,
            resumeFrom: currentResumeFrom ?? null,
            lastProcessedPlayerId: batchSummary.lastProcessedPlayerId ?? null,
            nextResumeFrom: batchSummary.nextResumeFrom ?? null,
            processedPlayers: batchSummary.processedPlayers,
            rowsUpserted: batchSummary.rowsUpserted,
            remainingPlayerCount: batchSummary.remainingPlayerCount ?? 0
          });

          if (batchSummary.stoppedReason === "runtime_budget") {
            stoppedReason = "runtime_budget";
            break;
          }
          if (batchSummary.nextResumeFrom == null) {
            stoppedReason = "complete";
            break;
          }
          if (batchSummary.nextResumeFrom === currentResumeFrom) {
            stoppedReason = "stalled";
            break;
          }
          currentResumeFrom = batchSummary.nextResumeFrom;
          if (batch === autoResumeMaxBatches) {
            stoppedReason = "max_batches";
          }
        }

        runSummary = aggregateSummary ?? undefined;
        autoResumeSummary = {
          enabled: true,
          batchesRun: batches.length,
          maxBatches: autoResumeMaxBatches,
          maxRuntimeMs: autoResumeMaxRuntimeMs,
          runtimeBudgetDisabled: disableAutoResumeRuntimeBudget,
          stoppedReason,
          initialResumeFrom: effectiveResumeFrom ?? null,
          nextResumeFrom: runSummary?.nextResumeFrom ?? null,
          maxPlayersPerBatch: effectiveMaxPlayers ?? null,
          batches
        };
      } else {
        runSummary = await main({
          playerId,
          season,
          startDate,
          endDate,
          strengths,
          resumePlayerId: effectiveResumeFrom,
          maxPlayers: effectiveMaxPlayers,
          forceFullRefresh: fullRefresh,
          fullRefreshMode,
          fullRefreshDeleteChunkSize: deleteChunkSize,
          playerConcurrency: resolvedPlayerConcurrency,
          upsertBatchSize: resolvedUpsertBatchSize,
          upsertConcurrency: resolvedUpsertConcurrency,
          skipDiagnostics: resolvedSkipDiagnostics,
          dryRunUpsert,
          debugUpsertPayload,
          stopClaimingPlayersAtMs,
          abortInFlightAtMs,
          writer: rollingWriter
        });
      }
      const executeDurationMs = Date.now() - executeStartedAt;
      runtimeBudget = executionProfile
        ? buildRuntimeBudgetSummary(executionProfile, executeDurationMs)
        : undefined;
      logEndpointPhase({
        phase: "execute",
        status: "complete",
        durationMs: executeDurationMs,
        details: {
          playerId,
          season,
          fullRefresh,
          executionProfile,
          fastMode,
          runtimeBudget
        }
      });
    } finally {
      console.timeEnd(timerLabel);
    }

    const stoppedAtRuntimeBudget =
      runSummary?.stoppedReason === "runtime_budget" ||
      autoResumeSummary?.stoppedReason === "runtime_budget";
    const nextResumeFrom = runSummary?.nextResumeFrom ?? null;
    const resume: ResponseBody["resume"] = stoppedAtRuntimeBudget
      ? {
          required: true,
          nextResumeFrom,
          remainingPlayerCount: runSummary?.remainingPlayerCount ?? 0,
          request: {
            ...(startDate ? { startDate } : {}),
            ...(endDate ? { endDate } : {}),
            ...(season !== undefined ? { season } : {}),
            ...(playerId !== undefined ? { playerId } : {}),
            ...(strengths ? { strengths: strengths.join(",") } : {}),
            ...(effectiveMaxPlayers !== undefined
              ? { maxPlayers: effectiveMaxPlayers }
              : {}),
            ...(autoResume ? { autoResume: "true" } : {}),
            ...(executionProfile ? { executionProfile } : {}),
            ...(nextResumeFrom != null ? { resumeFrom: nextResumeFrom } : {})
          },
          guidance: implicitDailyWindow
            ? "Continue on the same UTC day with continueDailyWindow=true, or send resume.request. resume.request uses explicit dates, so upstream freshness blockers return 422 there unless bypassFreshnessBlockers=true."
            : "Send resume.request to continue after nextResumeFrom."
        }
      : undefined;
    const resumeCursor = dryRunUpsert ? undefined : buildResumeCursor(
      runSummary,
      stoppedAtRuntimeBudget || nextResumeFrom != null
    );
    // Players refused because an appearance has no known game id wrote nothing: the run is partial, never a success.
    const identityRefused = runSummary?.identityRefusals?.length ?? 0;
    if (resumeCursor && identityRefused > 0) {
      resumeCursor.status = "blocked";
      resumeCursor.nextResumeFrom = null;
    }
    const partial = stoppedAtRuntimeBudget || identityRefused > 0;
    const freshnessBlocked =
      (runSummary?.freshnessBlockers ?? 0) > 0 &&
      !bypassFreshnessBlockers &&
      !allowImplicitDailyFreshnessWarning;

    logEndpointPhase({
      phase: "response",
      status: "complete",
      details: {
        statusCode: freshnessBlocked ? 422 : partial ? 207 : 200,
        stoppedAtRuntimeBudget,
        identityRefused,
        nextResumeFrom,
        freshnessBlockers: runSummary?.freshnessBlockers ?? 0,
        bypassFreshnessBlockers: bypassFreshnessBlockers ?? false
      }
    });
    if ((runSummary?.freshnessBlockers ?? 0) > 0 && !bypassFreshnessBlockers) {
      if (allowImplicitDailyFreshnessWarning) {
        console.warn(
          "[update-rolling-player-averages] freshness blockers tolerated for implicit daily window",
          JSON.stringify({
            blockerCount: runSummary?.freshnessBlockers ?? 0,
            executionProfile: executionProfile ?? "daily_incremental",
            executionScope
          })
        );
      } else {
        return res.status(422).json({
          message:
            "Freshness dependency checks failed. Refresh stale upstream sources or use bypassFreshnessBlockers=true to override.",
          success: false,
          operationStatus: "blocked",
          warning:
            "Rolling player averages were blocked because required upstream freshness checks failed.",
          executionProfile,
          executionScope,
          runtimeBudget,
          progressGuidance: buildProgressGuidance({
            executionProfile,
            executionScope,
            maxPlayers: effectiveMaxPlayers
          }),
          appliedPlayerLimit: effectiveMaxPlayers,
          playerClaimBudgetMs,
          inFlightDeadlineAt,
          resume,
          dependencyContract,
          runSummary,
          autoResume: autoResumeSummary,
          freshnessGate: {
            status: "FAIL",
            blockerCount: runSummary?.freshnessBlockers ?? 0,
            bypassed: false,
            action:
              "Refresh stale upstream sources or use bypassFreshnessBlockers=true to override."
          }
        });
      }
    }
    const freshnessWarningOnly =
      (runSummary?.freshnessBlockers ?? 0) > 0 &&
      (Boolean(bypassFreshnessBlockers) || allowImplicitDailyFreshnessWarning);
    // A one-day, whole-cohort repair can replace the original daily rolling
    // run in the Rankings readiness check. Partial/operator samples cannot.
    const rankingSourceReady =
      executionProfile === "targeted_repair" &&
      requestedStartDate != null && requestedStartDate === requestedEndDate &&
      season != null && Number.isInteger(season) && playerId == null &&
      strengths?.length === 1 && strengths[0] === "5v5" &&
      !fullRefresh && !dryRunUpsert && !autoResume && !bypassFreshnessBlockers &&
      resumeFrom == null && maxPlayers == null && !stoppedAtRuntimeBudget &&
      runSummary?.stoppedReason === "complete" && runSummary.remainingPlayerCount === 0 &&
      runSummary.abandonedPlayerCount === 0 && runSummary.freshnessBlockers === 0 &&
      runSummary.rowsUpserted > 0;
    if (freshnessWarningOnly) {
      console.warn(
        "[update-rolling-player-averages] freshness blockers treated as warning",
        JSON.stringify({
          blockerCount: runSummary?.freshnessBlockers ?? 0,
          executionProfile,
          executionScope
        })
      );
    }
    if (stoppedAtRuntimeBudget) {
      console.warn(
        "[update-rolling-player-averages] stopped at the runtime budget; resume required",
        JSON.stringify({ playerClaimBudgetMs, resume })
      );
    }
    // The resume cursor goes first so the cron audit's response preview keeps it.
    res.status(partial ? 207 : 200).json({
      ...(resumeCursor ? { resumeCursor } : {}),
      dryRunUpsert,
      ...(identityRefused ? { identityRefusals: runSummary!.identityRefusals!.slice(0, 20) } : {}),
      message: stoppedAtRuntimeBudget
        ? "Rolling player averages stopped at the runtime budget before every player was processed; resume required."
        : identityRefused
          ? `Rolling player averages refused ${identityRefused} player(s) with an appearance whose game id is unknown; nothing of theirs was written.`
        : freshnessWarningOnly
          ? allowImplicitDailyFreshnessWarning
            ? "Rolling player averages processed with freshness warnings on the implicit daily window."
            : "Rolling player averages processed with freshness blockers bypassed."
          : "Rolling player averages processed successfully.",
      success: !partial,
      operationStatus: partial
        ? "partial"
        : freshnessWarningOnly
          ? "warning"
          : "success",
      ...(rankingSourceReady ? { rankingSourceDate: requestedStartDate, rankingSourceSeason: season } : {}),
      warning: freshnessWarningOnly
        ? allowImplicitDailyFreshnessWarning
          ? "Implicit daily maintenance tolerated upstream freshness blockers. Treat this recompute as degraded until stale sources are refreshed."
          : "Upstream freshness blockers were bypassed. Treat this recompute as degraded until stale sources are refreshed."
        : null,
      executionProfile,
      executionScope,
      runtimeBudget,
      progressGuidance: buildProgressGuidance({
        executionProfile,
        executionScope,
        maxPlayers: effectiveMaxPlayers
      }),
      appliedPlayerLimit: effectiveMaxPlayers,
      playerClaimBudgetMs,
      inFlightDeadlineAt,
      resume,
      dependencyContract,
      runSummary,
      autoResume: autoResumeSummary,
      rollingWriter,
      freshnessGate: {
        status:
          (runSummary?.freshnessBlockers ?? 0) > 0 ? "FAIL" : "PASS",
        blockerCount: runSummary?.freshnessBlockers ?? 0,
        bypassed:
          (bypassFreshnessBlockers ?? false) || allowImplicitDailyFreshnessWarning,
        action:
          (runSummary?.freshnessBlockers ?? 0) > 0
            ? "Refresh stale upstream sources or use bypassFreshnessBlockers=true to override."
            : "None."
      }
    });
  } catch (error: any) {
    logEndpointPhase({
      phase: "execute",
      status: "failed",
      details: {
        error: error?.message ?? String(error)
      }
    });
    console.error("Error updating rolling player averages:", error);
    logEndpointPhase({
      phase: "response",
      status: "complete",
      details: {
        statusCode: 500
      }
    });
    res.status(500).json({
      ...(failedWriteCursor ? { resumeCursor: failedWriteCursor } : {}),
      message:
        error?.message ?? "Unknown error updating rolling player averages.",
      dependencyContract,
      runSummary
    });
  }
}

export default withCronJobAudit(adminOnly(withNhlOffSeasonSkip(handler as any)), { includeFinalAuditReceipt: "after_authorization" });
