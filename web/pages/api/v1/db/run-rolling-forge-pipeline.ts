import { parseQueryBoolean } from "lib/api/queryParams";
import {
  buildEndpointScanSummary,
  type EndpointScanSummary
} from "lib/api/scanSummary";
import type { NextApiRequest, NextApiResponse } from "next";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { GATE_ENTERED_AT_KEY, withNhlOffSeasonSkip } from "lib/cron/nhlOffSeason";
import adminOnly from "utils/adminOnlyMiddleware";
import { FORGE_COMPATIBILITY_INVENTORY } from "lib/projections/compatibilityInventory";
import supabase from "lib/supabase/server";
import { formatDurationMsToMMSS } from "lib/formatDurationMmSs";
import {
  parseRollingExecutionProfile,
  ROLLING_FORGE_PIPELINE_BUDGETS_MS,
  type RollingForgePipelineMode
} from "lib/rollingPlayerOperationalPolicy";
import {
  getRollingForgeDependencyContract,
  getRollingForgePipelineSpec,
  getRollingForgeStagesForMode,
  type RollingForgePipelineStageId
} from "lib/rollingForgePipeline";
import {
  acquireRollingForgeStage,
  advanceRollingForgeStage,
  assessRollingForgeCarryForward,
  ROLLING_FORGE_CARRY_FORWARD_STAGE_IDS,
  type RollingForgeCarryForwardStatus,
  buildRollingForgeRunScopeKey,
  finishRollingForgeStage,
  isRollingForgeStageLeaseDead,
  isRollingForgeStageRetakeable,
  readRollingForgeRunState,
  readRollingForgeStageFailedAttempts,
  readRollingForgeStageKills,
  recordRollingForgeStageKill,
  NST_PERSISTENCE_UNCONFIRMED,
  AUDIT_PERSISTENCE_UNCONFIRMED,
  ROLLING_FORGE_REVIEW_HOLD_CODES,
  STAGE_HANDOFF_UNCONFIRMED,
  RollingForgeStageReviewRequiredError
} from "lib/rollingForgePipelineRunState";
import {
  checkWgoSkaterReadiness,
  compactWgoReadiness,
  WGO_READINESS_STEP_ID,
  type WgoReadiness
} from "lib/forgeWgoReadiness";

import updateGamesHandler from "./update-games";
import updateTeamsHandler from "./update-teams";
import updatePlayersHandler from "./update-players";
import updateNstGamelogHandler from "./update-nst-gamelog";
import updateWgoSkatersHandler from "./update-wgo-skaters";
import updateWgoTotalsHandler from "./update-wgo-totals";
import updateLineCombinationsHandler from "./update-line-combinations";
import updatePowerPlayCombinationsBatchHandler from "./update-power-play-combinations";
import updateRollingPlayerAveragesHandler from "./update-rolling-player-averages";
import ingestProjectionInputsHandler from "./ingest-projection-inputs";
import shiftChartsHandler from "./shift-charts";
import buildProjectionDerivedHandler from "./build-projection-derived-v2";
import updateGoalieProjectionsV2Handler from "./update-goalie-projections-v2";
import runProjectionV2Handler from "./run-projection-v2";
import runProjectionAccuracyHandler from "./run-projection-accuracy";

type StepStatus = "success" | "failed" | "skipped" | "partial";
// "pending" stages wait for the next invocation of a resumable run.
type StageStatus = StepStatus | "pending";

type StepResult = {
  id: string;
  route: string;
  status: StepStatus;
  statusCode: number;
  durationMs: number;
  summary: unknown;
  query: Record<string, string>;
  reason?: string;
  // Set when a source shortfall was downgraded so the stage still completes.
  degraded?: "nst_source_unavailable" | "projection_input_games_rejected" | "pp_context_deferred";
  requiresReview?: "nst_persistence_unconfirmed" | "audit_persistence_unconfirmed" | "stage_handoff_unconfirmed";
  // The child did not answer before the invocation's child-step deadline and
  // was abandoned; it may still be running.
  timedOut?: true;
};

type StageResult = {
  id: RollingForgePipelineStageId;
  label: string;
  status: StageStatus;
  blocking: boolean;
  durationMs: number;
  reason?: string;
  completedEarlier?: boolean;
  steps: StepResult[];
};

type TerminationReceipt = {
  state:
    | "not_started"
    | "completed"
    | "stopped_on_blocking_failure"
    | "continuation_required";
  resumeRequired: boolean;
  nextStartDate: string | null;
  // Set for the scheduled (resumable) run and for a partial one-shot stage.
  runKey?: string;
  stagesRun?: number;
  nextStageId?: RollingForgePipelineStageId | null;
  reason?:
    | "runtime_budget"
    | "stage_partial"
    | "stage_in_progress_elsewhere"
    | "state_error"
    | "retry_on_next_invocation"
    | "attempts_exhausted"
    | "manual_review_required"
    | "carry_forward";
  rollingResumeFrom?: number | null;
  detail?: string;
};

type ResponseBody = {
  success: boolean;
  mode: RollingForgePipelineMode;
  dateWindow: {
    startDate: string;
    endDate: string;
    date: string;
    rollingStartDate: string;
    rollingEndDate: string;
    sourceStartDate: string;
    sourceEndDate: string;
  };
  durationMs: string;
  runtimeBudget: {
    budgetMs: number;
    budgetLabel: string;
    durationMs: number;
    durationLabel: string;
    withinBudget: boolean;
  };
  executionControls: {
    includeDownstream: boolean;
    includeAccuracy: boolean;
    stopOnFailure: boolean;
    // The query value; the scheduled run forces stopOnFailure on.
    stopOnFailureRequested: boolean;
  };
  termination: TerminationReceipt;
  downstreamSummary: {
    stageId: "downstream_projection_consumers";
    includesLegacyStartChartMaterialization: boolean;
    legacyStartChartMaterializerRetired: boolean;
    includesAccuracyRefresh: boolean;
    canonicalSkaterReadPath: string;
    legacyMaterializerRoute: string | null;
    notes: string[];
  };
  dependencyContract: ReturnType<typeof getRollingForgeDependencyContract>;
  pipeline: ReturnType<typeof getRollingForgePipelineSpec>;
  compatibilityInventory: typeof FORGE_COMPATIBILITY_INVENTORY;
  scanSummary: EndpointScanSummary;
  stages: StageResult[];
  // Scheduled runs: the read-only check of standalone WGO skater data.
  wgoReadiness?: ReturnType<typeof compactWgoReadiness>;
  // Scheduled daily runs: the previous day's source stages (K1 E-R1b).
  carryForward?: CarryForwardReceipt;
  failureSummary?: {
    failedStepCount: number;
    // stepId is null when the run stopped on a stage it did not run (terminalStop).
    firstFailure: { stageId: string; stepId: string | null; route: string; statusCode: number;
      error: string | null; gameId: number | null; stage: string | null; reportedErrorCount: number;
      code: string | null; endpoint: string | null; attempts: number | null; classification: string | null } | null;
    // Set when the scheduled run stopped on a stage it will not take again.
    terminalStop: { code: TerminalStopCode; stageId: RollingForgePipelineStageId } | null;
    // Steps whose source shortfall was downgraded instead of failing the run.
    degradedSteps: Array<{ stageId: string; stepId: string; code: string; reason: string | null }>;
  };
};

type RouteHandler = (req: any, res: any) => Promise<void>;

type CarryForwardReceipt = {
  scopeKey: string;
  // cutoff: the previous day needed this invocation, but it started at or after the carry-forward cut-off.
  status: RollingForgeCarryForwardStatus | "cutoff";
  stageId: RollingForgePipelineStageId | null;
  detail: string;
  // Set when this invocation ran the previous day's stages.
  termination?: TerminationReceipt;
  stages?: Array<{ id: RollingForgePipelineStageId; status: StageStatus }>;
};

type TerminalStopCode = "attempts_exhausted" | "stage_killed" | "nst_persistence_unconfirmed" | "audit_persistence_unconfirmed" | "stage_handoff_unconfirmed";

function getParam(req: NextApiRequest, key: string): string | null {
  const value = req.query[key];
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function parseBooleanParam(value: string | null, fallback = false) {
  const parsed = parseQueryBoolean(value ?? undefined);
  return parsed ?? fallback;
}

function parseMode(value: string | null): RollingForgePipelineMode {
  return parseRollingExecutionProfile(value);
}

function isoDateOnly(input: Date | string) {
  const value = typeof input === "string" ? new Date(input) : input;
  return value.toISOString().slice(0, 10);
}

function todayEtDateOnly() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

/** RSO plans seven days ahead, so it needs an admitted h1 line for every team's games through the run date + 6. */
export const FORGE_PROJECTION_MAX_DAYS_AHEAD = 6;

/** How many days past the run date the scheduled projection stage projects (env FORGE_PROJECTION_DAYS_AHEAD, a TJ
 * decision). Unset or invalid keeps 1: the run date and tomorrow, as before. 6 covers the run date through six days
 * ahead. Each date is its own run; a later run of a date supersedes an earlier one for its games. */
export function forgeProjectionDaysAhead(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const raw = env.FORGE_PROJECTION_DAYS_AHEAD?.trim();
  if (!raw || !/^\d+$/.test(raw)) return 1;
  const days = Number(raw);
  return days <= FORGE_PROJECTION_MAX_DAYS_AHEAD ? days : 1;
}

function addDays(date: string, delta: number) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + delta);
  return isoDateOnly(value);
}

function parseDateWindow(req: NextApiRequest, implicitWindow: boolean) {
  const date = getParam(req, "date") ?? todayEtDateOnly();
  const startDate = getParam(req, "startDate") ?? date;
  const endDate = getParam(req, "endDate") ?? date;
  // The scheduled run fires before today's games, so its rolling step and the
  // source steps that read played games (NST and WGO skater ingestion,
  // power-play combinations) use the last completed day. Incremental NST from
  // today would not include yesterday. Explicit windows stay as requested.
  const completedDate = addDays(date, -1);
  return {
    date,
    startDate,
    endDate,
    rollingStartDate: implicitWindow ? completedDate : startDate,
    rollingEndDate: implicitWindow ? completedDate : endDate,
    sourceStartDate: implicitWindow ? completedDate : startDate,
    sourceEndDate: implicitWindow ? completedDate : endDate
  };
}

// The scheduled (implicit-window) run is resumable. Vercel kills the function
// at 240 s (vercel.json maxDuration) from request arrival, so each invocation
// stops taking work well before that, stores its progress, and the next
// invocation continues. Every budget and deadline below counts from arrival
// (the off-season gate's GATE_ENTERED_AT_KEY stamp), so time spent in the gate
// is spent from it (2026-11-23 10:20Z: a 159 s gate stall pushed the child
// deadline past the kill).
const RESUMABLE_INVOCATION_BUDGET_MS = 180_000;
// A stage of unknown length starts after the first one only while it still
// has about 150 s before the kill.
const RESUMABLE_STAGE_START_CUTOFF_MS = 90_000;
// The rolling step bounds itself; start it only with this much claim time left.
const MIN_ROLLING_CLAIM_MS = 30_000;
// run-projection-v2 stops at its own deadline and resumes its run on the next
// call; give it at least this long.
const MIN_PROJECTION_RUNTIME_MS = 30_000;
// The upstream stage's WGO season-totals refresh starts only this early in an
// invocation (about 170 s before the 240 s kill). pg_cron job 14 refreshes the
// totals daily at 07:40 UTC and no later stage reads them, so on a slow morning
// skipping it is safe; starting it late let the kill land inside the step, which
// left the stage "running" and blocked every later slot that day (2026-11-10..12).
const WGO_TOTALS_START_CUTOFF_MS = 70_000;
// Outlives the 240 s kill, so a dead invocation's stage frees up before the
// next 5-minute call.
const RESUMABLE_STAGE_LEASE_MS = 270_000;
// A failing blocking stage is retried once, on the next invocation.
const MAX_BLOCKING_STAGE_ATTEMPTS = 2;
// An invocation that dies holding a replay-safe stage (its lease expires while
// `running`) is recorded; progress is durable, so the stage is taken again,
// but after this many dead invocations the run stops instead of looping.
const MAX_KILLED_STAGE_ATTEMPTS = 3;
// Every child step answers by this point of the invocation or is abandoned, so
// the coordinator still stores its stage handoff and its audit row before the
// 240 s kill. Later than the rolling route's 220 s in-flight deadline plus its
// own audit write; projection dates start only with time to answer before it.
const CHILD_STEP_HARD_DEADLINE_MS = 228_000;
// run-projection-v2 answers up to this long after its maxDurationMs.
const PROJECTION_ANSWER_RESERVE_MS = 15_000;
// Ingest checks its budget before each game; one game plus its audit write fits in this.
const INGEST_ANSWER_RESERVE_MS = 25_000;
// Companion state row (like `<stage id>:kills`) that is `complete` once the
// goalie step has succeeded in the run, so later invocations skip it.
const GOALIE_STEP_DONE_KEY = "projection_execution:goalie" as RollingForgePipelineStageId;
// The rolling route abandons in-flight players here, before the 240 s kill,
// so it always answers and the cursor it reports is real.
const ROLLING_IN_FLIGHT_DEADLINE_MS = 220_000;
// The rolling stage runs in chunks of players and stores the cursor after
// each one, so a dead invocation loses at most one chunk. The first chunk is
// a fixed size; later ones are sized from the measured time per player.
const ROLLING_FIRST_CHUNK_PLAYERS = 16;
const ROLLING_MIN_CHUNK_PLAYERS = 4;
const ROLLING_MAX_CHUNK_PLAYERS = 60;
// Share of the remaining claim budget a chunk may plan to use.
const ROLLING_CHUNK_BUDGET_SHARE = 0.75;
// A game whose start was this long ago is treated as completed for line and
// power-play context.
const GAME_COMPLETION_GRACE_MS = 3 * 60 * 60 * 1000;

function buildRuntimeBudgetSummary(
  mode: RollingForgePipelineMode,
  durationMs: number
) {
  const budgetMs = ROLLING_FORGE_PIPELINE_BUDGETS_MS[mode];
  return {
    budgetMs,
    budgetLabel: formatDurationMsToMMSS(budgetMs),
    durationMs,
    durationLabel: formatDurationMsToMMSS(durationMs),
    withinBudget: durationMs <= budgetMs
  };
}

function buildQueryString(query: Record<string, string>) {
  const params = new URLSearchParams(query);
  const rendered = params.toString();
  return rendered ? `?${rendered}` : "";
}

function readNumeric(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function buildPipelineScanSummary(args: {
  requestedDate: string;
  activeDataDate: string;
  success: boolean;
  stageResults: StageResult[];
}) {
  const failedStages = args.stageResults.filter(
    (stage) => stage.status === "failed"
  );
  const blockingFailures = failedStages.filter((stage) => stage.blocking);
  const stepSummaries = args.stageResults.flatMap((stage) => stage.steps);
  const rollingSummary = stepSummaries.find(
    (step) => step.id === "update-rolling-player-averages"
  )?.summary as Record<string, any> | undefined;
  const projectionSummary = stepSummaries.find(
    (step) => step.id === "run-projection-v2"
  )?.summary as Record<string, any> | undefined;
  const accuracySummary = stepSummaries.find(
    (step) => step.id === "run-projection-accuracy"
  )?.summary as Record<string, any> | undefined;

  const freshnessBlockers =
    readNumeric(rollingSummary?.freshnessGate?.blockerCount) ?? 0;
  const projectionPreflightFailures = Array.isArray(
    projectionSummary?.preflight?.gates
  )
    ? projectionSummary.preflight.gates.filter(
        (gate: any) => gate?.status === "FAIL"
      ).length
    : 0;
  const accuracyPreflightFailures = Array.isArray(
    accuracySummary?.preflight?.gates
  )
    ? accuracySummary.preflight.gates.filter(
        (gate: any) => gate?.status === "FAIL"
      ).length
    : 0;
  const blockingIssueCount =
    freshnessBlockers +
    projectionPreflightFailures +
    accuracyPreflightFailures +
    blockingFailures.length;

  return buildEndpointScanSummary({
    surface: "rolling_forge_pipeline_operator",
    requestedDate: args.requestedDate,
    activeDataDate: args.activeDataDate,
    fallbackApplied: false,
    status:
      blockingFailures.length > 0
        ? "blocked"
        : args.success
          ? "ready"
          : "partial",
    rowCounts: {
      rollingPlayerRowsUpserted: readNumeric(
        rollingSummary?.runSummary?.rowsUpserted
      ),
      projectionPlayerRowsUpserted: readNumeric(
        projectionSummary?.playerRowsUpserted
      ),
      projectionTeamRowsUpserted: readNumeric(
        projectionSummary?.teamRowsUpserted
      ),
      projectionGoalieRowsUpserted: readNumeric(
        projectionSummary?.goalieRowsUpserted
      ),
      accuracyRowsUpserted: readNumeric(accuracySummary?.rowsUpserted)
    },
    blockingIssueCount,
    notes: [
      ...blockingFailures.map(
        (stage) =>
          `${stage.label} failed${stage.reason ? `: ${stage.reason}` : "."}`
      ),
      freshnessBlockers > 0
        ? `Rolling freshness gate reported ${freshnessBlockers} blocker(s).`
        : null,
      projectionPreflightFailures > 0
        ? `Projection execution reported ${projectionPreflightFailures} failed preflight gate(s).`
        : null,
      accuracyPreflightFailures > 0
        ? `Accuracy refresh reported ${accuracyPreflightFailures} failed preflight gate(s).`
        : null
    ]
  });
}

function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string | string[]>,
    body: null as unknown,
    headersSent: false,
    setHeader(key: string, value: string | string[]) {
      this.headers[key] = value;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
    send(payload: unknown) {
      this.body = payload;
      this.headersSent = true;
      return this;
    }
  };
  return res;
}

// A budget stop from the rolling or projection route (207, operationStatus
// "partial", resume.required) is unfinished work, not a failure. The stage
// stays running, uses no failed attempt, and the next invocation resumes it.
function isPartialResume(statusCode: number, body: unknown) {
  if (statusCode !== 207 || !body || typeof body !== "object") return false;
  const record = body as Record<string, any>;
  return (
    record.operationStatus === "partial" && record.resume?.required === true
  );
}

/**
 * NST step resume: the consumer side of the pipeline <-> update-nst-gamelog
 * contract (tasks/artifacts/cross-platform/2026-10-21-claude-to-codex-pipeline-
 * nst-contract.md with its ~01:00Z amendment, accepted by Codex in
 * 2026-10-20-codex-to-claude-pipeline-nst-contract.md). The delivered producer
 * acknowledges progress before returning its continuation:
 * - 200 with success true finishes the step (operationStatus
 *   "skipped_no_completed_games" is the expected no-work skip); WGO follows.
 * - 207, operationStatus "continuation_required", resume.required true and
 *   resume.request.query: the stage pauses, and the next invocation re-calls
 *   NST with that query and a fresh deadlineAt. WGO waits.
 * - Anything else (>= 400, success false, a malformed continuation) fails the
 *   step and blocks the stage: nothing advances.
 * The query is stored in the stage's projection_pipeline_state row, which has
 * no JSON column: the replay query must be the query this pipeline sent plus
 * one `cursor`, a positive integer past the cursor sent, kept in the
 * forward-only cursor_game_id. Any other query is uncertain and fails the step.
 */
// Terminal audit headroom kept back from the NST step's deadline.
const NST_DEADLINE_HEADROOM_MS = 20_000;
// vercel.json maxDuration: an explicit run never gets longer than this.
const FUNCTION_MAX_DURATION_MS = 240_000;

type NstOutcome =
  | { kind: "finished"; skipped: boolean }
  | { kind: "continuation"; cursor: number }
  | { kind: "blocked"; reason: string };

function readNstOutcome(step: StepResult, sentCursor: number | null): NstOutcome {
  const body = step.summary as Record<string, any> | null;
  const record = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (step.statusCode === 200 && record?.success === true && !record.error && !record.resume?.required
    && (record.operationStatus == null || ["completed", "skipped_no_completed_games"].includes(record.operationStatus))) {
    return { kind: "finished", skipped: record?.operationStatus === "skipped_no_completed_games" };
  }
  if (step.statusCode !== 207 || record?.operationStatus !== "continuation_required") {
    return { kind: "blocked", reason: "NST did not finish or return a continuation; the stage stops here." };
  }
  if (record.error || record.success !== false || record.nstProgress?.auditPersistence !== "confirmed") {
    return { kind: "blocked", reason: "NST continuation has no confirmed progress acknowledgement." };
  }
  const query = record.resume?.required === true ? record.resume.request?.query : null;
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    return { kind: "blocked", reason: "NST continuation has no replayable resume.request.query." };
  }
  const { cursor: rawCursor, ...scope } = query as Record<string, unknown>;
  const { cursor: _sentCursor, ...sentScope } = step.query;
  const sameScope =
    Object.keys(scope).length === Object.keys(sentScope).length &&
    Object.entries(sentScope).every(([key, value]) => scope[key] === value);
  if (!sameScope) {
    return { kind: "blocked", reason: "NST continuation query does not replay the request this pipeline sent." };
  }
  const cursor = typeof rawCursor === "string" && /^[1-9]\d*$/.test(rawCursor) ? Number(rawCursor) : NaN;
  if (!Number.isSafeInteger(cursor) || cursor <= (sentCursor ?? 0)) {
    return { kind: "blocked", reason: "NST continuation cursor is not a positive integer past the cursor sent." };
  }
  return { kind: "continuation", cursor };
}

// The NST route answered, but the source left dates unresolved (NST down or
// returning 5xx; an HTTP 520-527 origin outage answers 503 "source_down").
// The run continues on WGO without that day's NST counts; route exceptions
// and other HTTP errors still fail the step.
function isNstSourceShortfall(step: StepResult): boolean {
  const record = step.summary && typeof step.summary === "object"
    ? step.summary as Record<string, any> : null;
  const unresolved = record?.nstProgress?.sourceOutcomes?.unresolvedCount;
  const answered = step.statusCode === 200 ||
    (step.statusCode === 503 && record?.operationStatus === "source_down");
  return answered && record?.success === false
    && !(typeof record.error === "string" && record.error.trim())
    && Number.isSafeInteger(unresolved) && unresolved > 0;
}

function readIngestErrors(step: StepResult): Array<Record<string, unknown>> | null {
  const body = step.summary && typeof step.summary === "object" && !Array.isArray(step.summary)
    ? step.summary as Record<string, unknown> : null;
  if (!body || !Array.isArray(body.errors)) return null;
  return body.errors.filter((error): error is Record<string, unknown> => !!error && typeof error === "object");
}

// ingest-projection-inputs answered 200 with `timedOut` and no error other
// than isolated source rejections: it stopped between games at its budget and
// its durable cursor holds the next game.
function isIngestBudgetStop(step: StepResult): boolean {
  if (step.status !== "failed" || step.statusCode !== 200 || step.requiresReview) return false;
  const body = step.summary as Record<string, unknown>;
  const errors = readIngestErrors(step);
  return body?.timedOut === true && errors != null && errors.every((error) => error.isolated === true);
}

// ingest-projection-inputs finished (no budget stop) and its only errors are
// isolated games: source-rejected games skipped so the rest of the slate ran.
function isIngestSourceRejectionOnly(step: StepResult): boolean {
  if (step.status !== "failed" || step.statusCode !== 200 || step.requiresReview) return false;
  const body = step.summary as Record<string, unknown>;
  const errors = readIngestErrors(step);
  return body?.timedOut !== true && errors != null && errors.length > 0 &&
    errors.every((error) => error.isolated === true);
}

function requiresAuditReview(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const receipt = (body as Record<string, any>).finalAudit;
  return receipt != null && (typeof receipt !== "object" || Array.isArray(receipt) ||
    receipt.status !== "persisted" || receipt.retrySafe === false || receipt.requiresReview === true);
}

function classifyStepStatus(statusCode: number, body: unknown): StepStatus {
  if (requiresAuditReview(body)) return "failed";
  if (isPartialResume(statusCode, body)) return "partial";
  if (statusCode >= 400) return "failed";
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (record.success === false) return "failed";
    if (typeof record.error === "string" && record.error.trim()) return "failed";
  }
  return "success";
}

function readRollingNextResumeFrom(stage: StageResult): number | null {
  if (stage.id === "upstream_skater_sources") {
    const nst = stage.steps.find((step) => step.id === "update-nst-gamelog");
    const outcome = nst?.status === "partial" ? readNstOutcome(nst, null) : null;
    return outcome?.kind === "continuation" ? outcome.cursor : null;
  }
  // The rolling stage runs in chunks; the newest chunk carries the cursor.
  for (const step of [...stage.steps].reverse()) {
    if (step.id !== "update-rolling-player-averages") continue;
    const value = readRollingStepNextResumeFrom(step);
    if (value != null) return value;
  }
  return null;
}

function readRollingStepNextResumeFrom(step: StepResult): number | null {
  const summary = step.summary as Record<string, any> | undefined;
  const value =
    summary?.resume?.nextResumeFrom ?? summary?.runSummary?.nextResumeFrom;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

async function invokeRouteStep(args: {
  id: string;
  route: string;
  handler: RouteHandler;
  method?: "GET" | "POST";
  query?: Record<string, string>;
  // Extra in-process request headers (never sent over the network).
  headers?: Record<string, string>;
  // Epoch ms: the step is abandoned if it has not answered by then, and not
  // started at all once it has passed.
  deadlineAtMs?: number;
}): Promise<StepResult> {
  const startedAt = Date.now();
  const query = args.query ?? {};
  if (args.deadlineAtMs != null && args.deadlineAtMs <= startedAt) {
    // Nothing ran: unfinished work for the next invocation, not a failure.
    return {
      id: args.id,
      route: args.route,
      status: "partial",
      statusCode: 0,
      durationMs: 0,
      summary: null,
      query,
      reason: "Not started: this invocation's child-step deadline has passed; the next invocation runs it."
    };
  }
  const req: any = {
    method: args.method ?? "GET",
    query,
    headers: {
      ...args.headers,
      authorization: `Bearer ${process.env.CRON_SECRET ?? ""}`
    },
    url: `${args.route}${buildQueryString(query)}`
  };
  const res = createMockRes();

  if (args.deadlineAtMs == null) {
    await args.handler(req, res);
  } else {
    const work = Promise.resolve(args.handler(req, res));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"deadline">((resolve) => {
      timer = setTimeout(() => resolve("deadline"), args.deadlineAtMs! - startedAt);
    });
    const outcome = await Promise.race([work.then(() => "answered" as const), deadline]).finally(() =>
      clearTimeout(timer)
    );
    if (outcome === "deadline") {
      // The abandoned call keeps running until it stops on its own; its late
      // answer or error goes nowhere.
      work.catch(() => undefined);
      return {
        id: args.id,
        route: args.route,
        status: "failed",
        statusCode: 504,
        durationMs: Date.now() - startedAt,
        summary: null,
        query,
        timedOut: true,
        reason: `Abandoned: no answer by the child-step deadline ${new Date(args.deadlineAtMs).toISOString()}; the call may still be running.`
      };
    }
  }

  return {
    id: args.id,
    route: args.route,
    status: classifyStepStatus(res.statusCode, res.body),
    statusCode: res.statusCode,
    durationMs: Date.now() - startedAt,
    summary: res.body,
    query,
    ...(requiresAuditReview(res.body) ? { requiresReview: AUDIT_PERSISTENCE_UNCONFIRMED,
      reason: "Audit persistence is not acknowledged; inspect operation results before replaying." } : {})
  };
}

type GameInRange = { id: number; startTime: string | null };

async function listGamesInRange(
  startDate: string,
  endDate: string
): Promise<GameInRange[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("games")
    .select("id, startTime")
    .gte("date", startDate)
    .lte("date", endDate)
    .order("date", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((row) => {
    const record = row as { id: number; startTime?: string | null };
    return {
      id: Number(record.id),
      startTime: typeof record.startTime === "string" ? record.startTime : null
    };
  });
}

async function listGameIdsInRange(startDate: string, endDate: string) {
  return (await listGamesInRange(startDate, endDate)).map((game) => game.id);
}

// Games that started long enough ago to be over. A game without a known
// start time counts as completed, which the builders tolerate.
function selectCompletedGameIds(games: GameInRange[], nowMs: number) {
  return games
    .filter((game) => {
      if (!game.startTime) return true;
      const startedAt = Date.parse(game.startTime);
      return !Number.isFinite(startedAt) || startedAt + GAME_COMPLETION_GRACE_MS <= nowMs;
    })
    .map((game) => game.id);
}

// Completed games of the source date that still lack a line row for both
// teams. Rolling reads this context per game, so a missing game degrades
// every skater who played in it.
async function listGamesMissingLineContext(gameIds: number[]) {
  if (!supabase || gameIds.length === 0) return [];
  const { data, error } = await supabase
    .from("lineCombinations")
    .select("gameId, teamId")
    .in("gameId", gameIds);
  if (error) throw error;
  const teamsByGame = new Map<number, Set<number>>();
  for (const row of (data ?? []) as Array<{ gameId: number; teamId: number }>) {
    const teams = teamsByGame.get(Number(row.gameId)) ?? new Set<number>();
    teams.add(Number(row.teamId));
    teamsByGame.set(Number(row.gameId), teams);
  }
  return gameIds.filter((gameId) => (teamsByGame.get(gameId)?.size ?? 0) < 2);
}

// Completed games with no powerPlayCombinations row at all. A game has about
// 10-30 player rows, so games are read in groups that stay well under the
// 1000-row response cap (a multi-day explicit window would otherwise truncate).
const PP_VERIFY_GAMES_PER_READ = 20;
async function listGamesMissingPowerPlayRows(gameIds: number[]) {
  if (!supabase || gameIds.length === 0) return [];
  const withRows = new Set<number>();
  for (let offset = 0; offset < gameIds.length; offset += PP_VERIFY_GAMES_PER_READ) {
    const { data, error } = await supabase
      .from("powerPlayCombinations")
      .select("gameId")
      .in("gameId", gameIds.slice(offset, offset + PP_VERIFY_GAMES_PER_READ));
    if (error) throw error;
    for (const row of data ?? []) withRows.add(Number((row as { gameId: number }).gameId));
  }
  return gameIds.filter((gameId) => !withRows.has(gameId));
}

async function runStage(args: {
  id: RollingForgePipelineStageId;
  mode: RollingForgePipelineMode;
  startDate: string;
  endDate: string;
  date: string;
  rollingStartDate: string;
  rollingEndDate: string;
  sourceStartDate: string;
  sourceEndDate: string;
  rollingResumeFrom?: number | null;
  nstResumeCursor?: number | null;
  sourceDeadlineAtMs?: number;
  // Epoch ms when this invocation started; gates the optional WGO totals refresh.
  invocationStartedAtMs?: number;
  // The scheduled run reads WGO skater data persisted by the standalone job
  // (pg_cron job 9) through a read-only readiness check instead of calling
  // update-wgo-skaters, and leaves season totals to pg_cron job 14.
  wgoFromStandaloneJob?: boolean;
  // Epoch ms: the rolling stage starts no chunk and the route claims no
  // player after this.
  rollingClaimUntilMs?: number;
  // Epoch ms: the rolling route abandons in-flight players after this.
  rollingDeadlineMs?: number;
  // Stores the rolling cursor after each chunk (the resumable run).
  persistRollingCursor?: (cursor: number) => Promise<void>;
  // Earlier failed attempts of the contextual stage in this run. Missing line
  // context fails the stage once so the next invocation retries it; set only
  // by the resumable run, a one-shot run just warns.
  contextualFailedAttempts?: number;
  projectionDeadlineMs?: number;
  // The scheduled run also projects the next days' games (forgeProjectionDaysAhead)
  // when budget remains, so every team has a line for its games ahead. The stage
  // cursor counts the dates finished; a re-entry skips them (a finished date
  // would otherwise start a new run).
  projectDaysAhead?: number;
  projectionDatesDone?: number;
  persistProjectionDatesDone?: (done: number) => Promise<void>;
  // The goalie step already succeeded in this run (stored by the resumable
  // run; a one-shot run always runs it).
  goalieStepDone?: boolean;
  persistGoalieStepDone?: () => Promise<void>;
  // Epoch ms: every child step answers by then or is abandoned (CHILD_STEP_HARD_DEADLINE_MS).
  childDeadlineMs?: number;
  includeDownstream: boolean;
  includeAccuracy: boolean;
  useDurableProjectionBacklog: boolean;
}): Promise<StageResult> {
  const startedAt = Date.now();
  const steps: StepResult[] = [];
  // An abandoned child of a review-only stage may still write, so the stage is
  // held for review; a replay-safe stage just fails this attempt.
  const invoke = async (step: Parameters<typeof invokeRouteStep>[0]) => {
    const result = await invokeRouteStep({ ...step, deadlineAtMs: args.childDeadlineMs });
    if (result.timedOut && !isRollingForgeStageRetakeable(args.id)) {
      result.requiresReview = STAGE_HANDOFF_UNCONFIRMED;
    }
    return result;
  };
  const stopStage = () => steps.some((step) => step.requiresReview || step.timedOut);
  // Set when a stage's loop stops with work left and no failure (rolling
  // chunks at the claim budget, the next projection date at the deadline).
  let stageUnfinished = false;
  const isSingleDateDailyIncremental =
    args.mode === "daily_incremental" && args.startDate === args.endDate;
  const projectionInputStartDate = isSingleDateDailyIncremental
    ? addDays(args.startDate, -14)
    : args.startDate;
  const projectionInputEndDate = args.endDate;
  const derivedBuildStartDate = isSingleDateDailyIncremental
    ? addDays(args.startDate, -7)
    : args.startDate;
  const derivedBuildEndDate = isSingleDateDailyIncremental
    ? addDays(args.endDate, -1)
    : args.endDate;

  const addStep = async (step: {
    id: string;
    route: string;
    handler: RouteHandler;
    method?: "GET" | "POST";
    query?: Record<string, string>;
  }) => {
    if (stopStage()) return;
    steps.push(await invoke(step));
  };

  switch (args.id) {
    case "core_entity_freshness":
      await addStep({
        id: "update-games",
        route: "/api/v1/db/update-games",
        handler: updateGamesHandler
      });
      await addStep({
        id: "update-teams",
        route: "/api/v1/db/update-teams",
        handler: updateTeamsHandler
      });
      await addStep({
        id: "update-players",
        route: "/api/v1/db/update-players",
        handler: updatePlayersHandler
      });
      break;
    case "upstream_skater_sources": {
      if (args.wgoFromStandaloneJob) {
        // Checked before NST, so a recheck never spends rate-limited NST requests.
        const checkStartedAt = Date.now();
        let readiness: WgoReadiness;
        try {
          if (!supabase) throw new Error("The Supabase server client is not configured");
          readiness = await checkWgoSkaterReadiness({ supabase, sourceDate: args.sourceStartDate, now: new Date() });
        } catch (error) {
          readiness = { ready: false, sourceDate: args.sourceStartDate, checkedAt: new Date().toISOString(),
            requiredGameIds: [], excludedGames: [], receipt: null, dataCutoff: null, coverage: [],
            gaps: [{ kind: "read_failed", detail: (error instanceof Error ? error.message : String(error)).slice(0, 300) }] };
        }
        steps.push({
          id: WGO_READINESS_STEP_ID,
          route: "/api/v1/db/update-wgo-skaters",
          status: readiness.ready ? "success" : "partial",
          statusCode: readiness.ready ? 200 : 0,
          durationMs: Date.now() - checkStartedAt,
          summary: readiness,
          query: { sourceDate: args.sourceStartDate },
          reason: readiness.ready
            ? `Read-only: standalone WGO skater rows cover ${readiness.requiredGameIds.length} final game(s) for ${args.sourceStartDate}${readiness.receipt ? ` (${readiness.receipt.jobName} at ${readiness.receipt.runTime})` : ""}; WGO was not called.`
            : `Standalone WGO skater data for ${args.sourceStartDate} is not ready (${readiness.gaps.length} gap(s): ${readiness.gaps.slice(0, 3).map(gap => gap.detail).join(" ")}); the next scheduled slot checks again. WGO was not called.`
        });
        if (!readiness.ready) break;
      }
      const nstCursor = args.nstResumeCursor ?? null;
      const nst = await invoke({
        id: "update-nst-gamelog",
        route: "/api/v1/db/update-nst-gamelog",
        handler: updateNstGamelogHandler,
        query: {
          runMode: "incremental",
          startDate: args.sourceStartDate,
          // Freeze the source aperture for scheduled and explicit requests.
          endDate: args.sourceEndDate,
          ...(nstCursor != null ? { cursor: String(nstCursor) } : {}),
          ...(args.sourceDeadlineAtMs != null
            ? { deadlineAt: String(args.sourceDeadlineAtMs - NST_DEADLINE_HEADROOM_MS) }
            : {})
        }
      });
      steps.push(nst);
      if (nst.requiresReview) break;
      const nstBody = nst.summary as Record<string, any> | null;
      if (nstBody?.auditPersistence === "not_confirmed" || nstBody?.writePersistence === "not_confirmed"
        || nstBody?.nstProgress?.auditPersistence === "not_confirmed") {
        nst.status = "failed";
        nst.requiresReview = NST_PERSISTENCE_UNCONFIRMED;
        nst.reason = "NST persistence is unconfirmed; inspect the source/audit receipt before retrying.";
        break;
      }
      if (nst.status === "failed" && isNstSourceShortfall(nst)) {
        const message = (nst.summary as Record<string, any>).message;
        nst.status = "skipped";
        nst.degraded = "nst_source_unavailable";
        nst.reason = `NST source unavailable; this run continues on WGO without the day's NST counts. Backfill the date once NST returns.${
          typeof message === "string" && message ? ` NST: ${message.slice(0, 200)}` : ""}`;
      }
      if (!nst.degraded) {
        const outcome = readNstOutcome(nst, nstCursor);
        if (outcome.kind === "continuation") {
          // WGO waits until NST finishes.
          nst.status = "partial";
          break;
        }
        if (outcome.kind === "blocked") {
          nst.status = "failed";
          nst.reason = outcome.reason;
          break;
        }
        if (outcome.skipped) {
          nst.status = "skipped";
          nst.reason = "NST reported no completed games for the date.";
        }
      }
      // WGO skater data and season totals come from their standalone jobs.
      if (args.wgoFromStandaloneJob) break;
      await addStep({
        id: "update-wgo-skaters",
        route: "/api/v1/db/update-wgo-skaters",
        handler: updateWgoSkatersHandler,
        query: {
          action: "all",
          startDate: args.sourceStartDate
        }
      });
      if (
        args.invocationStartedAtMs != null &&
        Date.now() - args.invocationStartedAtMs > WGO_TOTALS_START_CUTOFF_MS
      ) {
        steps.push({
          id: "update-wgo-totals",
          route: "/api/v1/db/update-wgo-totals",
          status: "skipped",
          statusCode: 200,
          durationMs: 0,
          summary: null,
          query: { season: "current" },
          reason:
            "Too little time left in this invocation; pg_cron job 14 refreshes WGO season totals daily at 07:40 UTC."
        });
      } else {
        await addStep({
          id: "update-wgo-totals",
          route: "/api/v1/db/update-wgo-totals",
          handler: updateWgoTotalsHandler,
          query: {
            season: "current"
          }
        });
      }
      break;
    }
    case "contextual_builders": {
      const sourceGames = await listGamesInRange(args.sourceStartDate, args.sourceEndDate);
      const gameIds = sourceGames.map((game) => game.id);
      const completedGameIds = selectCompletedGameIds(sourceGames, Date.now());
      // The completed games of the source date are named explicitly: the
      // recent-gap mode only repairs games whose team stats already landed,
      // which left late games without line rows until later in the morning.
      await addStep({
        id: "update-line-combinations",
        route: "/api/v1/db/update-line-combinations",
        handler: updateLineCombinationsHandler,
        query:
          completedGameIds.length > 0
            ? {
                repairMode: "historical_backfill",
                gameIds: completedGameIds.join(",")
              }
            : {
                count: args.mode === "overnight" ? "25" : "10"
              }
      });
      if (gameIds.length === 0) {
        steps.push({
          id: "update-power-play-combinations-batch",
          route: "/api/v1/db/update-power-play-combinations",
          status: "skipped",
          statusCode: 200,
          durationMs: 0,
          summary: null,
          query: {},
          reason: "No games found in the selected date range."
        });
      } else {
        await addStep({
          id: "update-power-play-combinations-batch",
          route: "/api/v1/db/update-power-play-combinations",
          handler: updatePowerPlayCombinationsBatchHandler,
          query: {
            startDate: args.sourceStartDate,
            endDate: args.sourceEndDate
          }
        });
      }
      const ppStep = steps.find((step) => step.id === "update-power-play-combinations-batch");
      const ppBody = ppStep?.summary && typeof ppStep.summary === "object" && !Array.isArray(ppStep.summary)
        ? ppStep.summary as Record<string, unknown> : null;
      if (ppStep?.status === "success" && ppBody?.skipped === true) {
        // An intentional skip (PP_STORED_CALCULATION_WRITES_ENABLED off) wrote nothing; say so.
        ppStep.status = "skipped";
        ppStep.reason = `The power-play route wrote nothing (${String(ppBody.reason ?? "skipped")}).`;
      }
      if (completedGameIds.length > 0 && !steps.some((step) => step.status === "failed")) {
        const verifyStartedAt = Date.now();
        const missing = await listGamesMissingLineContext(completedGameIds);
        const retry = missing.length > 0 && (args.contextualFailedAttempts ?? 1) === 0;
        steps.push({
          id: "verify-line-context",
          route: "lineCombinations",
          status: retry ? "failed" : "success",
          statusCode: 200,
          durationMs: Date.now() - verifyStartedAt,
          summary: { completedGames: completedGameIds.length, missingLineContextGameIds: missing },
          query: {},
          reason:
            missing.length === 0
              ? `Every completed game of ${args.sourceStartDate} has line rows for both teams.`
              : retry
                ? `Line rows are missing for ${missing.length} completed game(s) (${missing.join(", ")}); the next invocation retries the stage.`
                : `Line rows are still missing for ${missing.length} completed game(s) (${missing.join(", ")}); continuing with degraded line context.`
        });
        // Power-play rows are verified too, but never block: the official PP
        // time a clock needs can land after this stage (audit M4).
        if (ppStep?.status === "success") {
          const ppVerifyStartedAt = Date.now();
          let missingPp: number[] | null = null;
          let readError: string | null = null;
          try {
            missingPp = await listGamesMissingPowerPlayRows(completedGameIds);
          } catch (error) {
            readError = errorMessage(error);
          }
          steps.push({
            id: "verify-pp-context",
            route: "powerPlayCombinations",
            status: missingPp?.length === 0 ? "success" : "skipped",
            statusCode: 200,
            durationMs: Date.now() - ppVerifyStartedAt,
            summary: { completedGames: completedGameIds.length, missingPowerPlayGameIds: missingPp },
            query: {},
            ...(missingPp?.length ? { degraded: "pp_context_deferred" as const } : {}),
            reason: readError
              ? `Power-play rows could not be verified: ${readError}`
              : missingPp!.length === 0
                ? `Every completed game of ${args.sourceStartDate} has power-play rows.`
                : `Deferred: no power-play rows yet for ${missingPp!.length} completed game(s) (${missingPp!.join(", ")}): an input the clock needs (official PP time, shifts or roster) was not stored yet, or the game had no power play. A later power-play run fills them; until then those teams keep their previous power-play context.`
          });
        }
      }
      break;
    }
    case "rolling_player_recompute": {
      const baseQuery = {
        startDate: args.rollingStartDate,
        endDate: args.rollingEndDate,
        fastMode: "true",
        executionProfile:
          args.mode === "overnight"
            ? "overnight"
            : args.mode === "targeted_repair"
              ? "targeted_repair"
              : "daily_incremental",
        // The contextual stage has just refreshed line and power-play context
        // for the source date; a remaining source gap degrades the rows it
        // touches and is reported, instead of blocking the whole day.
        bypassFreshnessBlockers: "true"
      };
      const invokeRolling = (query: Record<string, string>) =>
        invoke({
          id: "update-rolling-player-averages",
          route: "/api/v1/db/update-rolling-player-averages",
          handler: updateRollingPlayerAveragesHandler,
          query: { ...baseQuery, ...query },
          // The dated daily/overnight recompute is the receipt-bearing writer
          // for the stamp-integrity triggers (migration 20261207100000).
          ...(args.mode === "targeted_repair" ? {} : { headers: { "x-fhfh-rolling-writer": "daily" } })
        });
      if (args.rollingClaimUntilMs == null) {
        steps.push(
          await invokeRolling({
            ...(args.rollingDeadlineMs != null
              ? { deadlineAt: String(args.rollingDeadlineMs) }
              : {}),
            ...(args.rollingResumeFrom != null
              ? { resumeFrom: String(args.rollingResumeFrom) }
              : {})
          })
        );
        break;
      }
      // Chunked: every chunk returns and stores its cursor, so an invocation
      // killed mid-stage loses at most one chunk of players.
      let cursor = args.rollingResumeFrom ?? null;
      let msPerPlayer: number | null = null;
      while (true) {
        const claimRemainingMs = args.rollingClaimUntilMs - Date.now();
        if (claimRemainingMs < MIN_ROLLING_CLAIM_MS) {
          stageUnfinished = true;
          break;
        }
        const chunkPlayers =
          msPerPlayer == null
            ? ROLLING_FIRST_CHUNK_PLAYERS
            : Math.min(
                ROLLING_MAX_CHUNK_PLAYERS,
                Math.max(
                  ROLLING_MIN_CHUNK_PLAYERS,
                  Math.floor((claimRemainingMs * ROLLING_CHUNK_BUDGET_SHARE) / msPerPlayer)
                )
              );
        const step = await invokeRolling({
          maxPlayers: String(chunkPlayers),
          maxRuntimeMs: String(claimRemainingMs),
          ...(args.rollingDeadlineMs != null
            ? { deadlineAt: String(args.rollingDeadlineMs) }
            : {}),
          ...(cursor != null ? { resumeFrom: String(cursor) } : {})
        });
        steps.push(step);
        const summary = (step.summary as Record<string, any> | null)?.runSummary as
          | Record<string, any>
          | undefined;
        // After dispatch, a missing result cannot distinguish a failed write from a lost reply.
        if (args.persistRollingCursor && step.statusCode !== 0 && !step.requiresReview) {
          const body = step.summary as Record<string, any> | null;
          const next = summary?.nextResumeFrom;
          const left = summary?.remainingPlayerCount;
          const finished = step.statusCode === 200 && body?.success === true &&
            summary?.stoppedReason === "complete" && left === 0 && next === null;
          const more = Number.isSafeInteger(left) && left > 0;
          const advanced = Number.isSafeInteger(next) && next > (cursor ?? 0);
          const chunk = step.statusCode === 200 && body?.success === true &&
            summary?.stoppedReason === "max_players" && more && advanced;
          const budget = step.status === "partial" && summary?.stoppedReason === "runtime_budget" &&
            more && body?.resume?.nextResumeFrom === next && (advanced || next === cursor);
          if (body?.finalAudit?.status !== "persisted" || !(finished || chunk || budget) ||
              body?.identityRefusals?.length || summary?.identityRefusals?.length) {
            step.status = "failed";
            step.requiresReview = STAGE_HANDOFF_UNCONFIRMED;
            step.reason = "The dispatched rolling chunk did not return a consistent completion or continuation. Inspect durable rows before retrying.";
          }
        }
        if (step.status === "failed") break;
        const processedPlayers = readNumeric(summary?.processedPlayers) ?? 0;
        if (processedPlayers > 0) {
          msPerPlayer = Math.max(1, step.durationMs / processedPlayers);
        }
        const next = readRollingStepNextResumeFrom(step);
        if (next != null && next !== cursor) {
          cursor = next;
          if (args.persistRollingCursor) {
            try {
              await args.persistRollingCursor(next);
            } catch (error) {
              step.status = "failed";
              step.requiresReview = STAGE_HANDOFF_UNCONFIRMED;
              step.reason = `Could not confirm rolling cursor ${next}: ${errorMessage(error)}`;
              break;
            }
          }
        }
        if (step.status !== "success") {
          // The route stopped at its own budget (partial, resume required).
          break;
        }
        const stoppedReason = summary?.stoppedReason;
        if (stoppedReason !== "max_players") break;
        if (processedPlayers === 0 || next == null) {
          // Nothing moved: do not spin on the same cursor.
          stageUnfinished = true;
          break;
        }
      }
      break;
    }
    case "projection_input_ingest": {
      // The route's own default budget (270 s) outlives the function; give it
      // the time left before the child-step deadline so it stops between games
      // and stores its cursor. maxDurationMs keeps the durable cursor mode.
      const ingestBudget: Record<string, string> =
        args.childDeadlineMs != null
          ? { maxDurationMs: String(Math.max(5_000, args.childDeadlineMs - Date.now() - INGEST_ANSWER_RESERVE_MS)) }
          : {};
      await addStep({
        id: "ingest-projection-inputs",
        route: "/api/v1/db/ingest-projection-inputs",
        handler: ingestProjectionInputsHandler,
        method: "POST",
        query: args.useDurableProjectionBacklog
          ? ingestBudget
          : {
              startDate: projectionInputStartDate,
              endDate: projectionInputEndDate,
              maxGames: args.mode === "overnight" ? "80" : "50",
              ...ingestBudget
            }
      });
      const ingest = steps.find((step) => step.id === "ingest-projection-inputs");
      if (ingest && isIngestBudgetStop(ingest)) {
        // Stopped between games at its budget: unfinished, not failed.
        ingest.status = "partial";
        ingest.reason = "Ingest stopped at its time budget; the next invocation resumes the slate.";
      } else if (ingest && isIngestSourceRejectionOnly(ingest)) {
        // 2026-11-14/15: one game's shift chart failed its precheck and the whole
        // day stopped. Every other game is ingested; the run continues degraded.
        const rejected = readIngestErrors(ingest)!;
        const games = rejected.filter((error) => Number(error.gameId) > 0);
        const parked = games.filter((error) => error.retryPending === true).map((error) => error.gameId);
        const final = games.filter((error) => error.retryPending !== true).map((error) => error.gameId);
        ingest.status = "success";
        ingest.degraded = "projection_input_games_rejected";
        ingest.reason = [
          `${games.length} game(s) skipped by the NHL source checks; the rest of the slate was ingested.`,
          parked.length ? `Parked for retry on later runs: ${parked.join(", ")}.` : null,
          final.length ? `Not retried again (past the retry window): ${final.join(", ")}.` : null,
          rejected.length > games.length ? "The parked-game list could not be read; see the step summary." : null
        ].filter(Boolean).join(" ");
      }
      break;
    }
    case "projection_relationship_build":
      await addStep({
        id: "build-projection-relationships",
        route: "/api/v1/db/shift-charts",
        handler: shiftChartsHandler,
        method: "POST",
        query: {
          gameId: "all"
        }
      });
      break;
    case "projection_derived_build":
      await addStep({
        id: "build-projection-derived-v2",
        route: "/api/v1/db/build-projection-derived-v2",
        handler: buildProjectionDerivedHandler,
        method: "POST",
        query: args.useDurableProjectionBacklog
          ? undefined
          : {
              startDate: derivedBuildStartDate,
              endDate: derivedBuildEndDate,
              maxDays: args.mode === "overnight" ? "30" : "14"
            }
      });
      break;
    case "projection_execution":
      // Goalie priors run once per run: the resumable run stores the step's
      // success, so a resumed invocation skips its external NHL fetches. A
      // failed step stays unmarked and runs again on the next invocation.
      // Set when this invocation's goalie step failed: the projections still run (their rows are kept for
      // diagnosis), but each edition is held as degraded and never promoted (lib/projections/publicationHolds).
      let goalieHold: { publicationHold: string } | Record<string, never> = {};
      if (!args.goalieStepDone) {
        const goalieStep = await invoke({
          id: "update-goalie-projections-v2",
          route: "/api/v1/db/update-goalie-projections-v2",
          handler: updateGoalieProjectionsV2Handler,
          query: {
            limit: args.mode === "overnight" ? "30" : "7",
            // The days-ahead projection gates need their goalie start priors
            // (the route accepts up to a week ahead; limit 7 covers them).
            ...(args.projectDaysAhead ? { endDate: addDays(args.date, args.projectDaysAhead) } : {})
          }
        });
        steps.push(goalieStep);
        if (goalieStep.status !== "success") goalieHold = { publicationHold: "goalie_step_failed" };
        if (goalieStep.status === "success" && args.persistGoalieStepDone) {
          try {
            await args.persistGoalieStepDone();
          } catch (error) {
            // The step ran; only the marker lags, so the next invocation repeats it.
            goalieStep.reason = `Completion not stored: ${errorMessage(error)}`;
          }
        }
      }
      if (stopStage()) break;
      if (args.startDate !== args.endDate) {
        await addStep({
          id: "run-projection-v2",
          route: "/api/v1/db/run-projection-v2",
          handler: runProjectionV2Handler,
          query: {
            startDate: args.startDate,
            endDate: args.endDate,
            ...goalieHold
          }
        });
        break;
      }
      {
        const dates = Array.from({ length: 1 + (args.projectDaysAhead ?? 0) }, (_, index) => addDays(args.date, index));
        const datesDone = args.projectionDatesDone ?? 0;
        // An invocation whose goalie step failed stores no progress at all: every date it projected (held,
        // failed, or a no-games date) is projected again once the step succeeds. A date held for its priors under
        // a successful goalie step is passed like any failed date ahead: re-running it today cannot refresh them.
        const goalieStepFailed = "publicationHold" in goalieHold;
        for (let index = datesDone; index < dates.length; index += 1) {
          // Measured after the goalie step, which runs first. The first date of
          // an invocation always gets its minimum; a later one waits for the
          // next invocation when less than that is left.
          const remainingMs =
            args.projectionDeadlineMs != null
              ? args.projectionDeadlineMs - Date.now()
              : null;
          if (index > datesDone && remainingMs != null && remainingMs < MIN_PROJECTION_RUNTIME_MS) {
            stageUnfinished = true;
            break;
          }
          // Every date, the first included, starts only if it can answer
          // (its runtime plus the route's finalization reserve) before the
          // child-step deadline; otherwise it waits for the next invocation.
          if (
            args.childDeadlineMs != null &&
            args.childDeadlineMs - Date.now() < MIN_PROJECTION_RUNTIME_MS + PROJECTION_ANSWER_RESERVE_MS
          ) {
            stageUnfinished = true;
            break;
          }
          const step = await invoke({
            id: "run-projection-v2",
            route: "/api/v1/db/run-projection-v2",
            handler: runProjectionV2Handler,
            query: {
              date: dates[index],
              ...(remainingMs != null
                ? { maxDurationMs: String(Math.max(MIN_PROJECTION_RUNTIME_MS, remainingMs)) }
                : {}),
              ...goalieHold
            }
          });
          steps.push(step);
          if (step.requiresReview || step.timedOut) break;
          // A held edition never advances the dates cursor: the next invocation, once its goalie step
          // succeeds, projects the date again and can promote it.
          if (step.status === "failed" && index > 0) {
            // A date ahead is best effort: its failure is recorded on the step,
            // never blocks the run date's downstream stages, and does not stop
            // the dates after it.
            step.status = "skipped";
            step.reason = `Days-ahead projection for ${dates[index]} failed (non-blocking): ${describeStepFailure(step)}`;
            if (args.persistProjectionDatesDone && !goalieStepFailed) {
              try {
                await args.persistProjectionDatesDone(index + 1);
              } catch (error) {
                step.reason += `; progress ${index + 1} not stored: ${errorMessage(error)}`;
              }
            }
            continue;
          }
          if (step.status !== "success") break;
          if (args.persistProjectionDatesDone && !goalieStepFailed) {
            try {
              await args.persistProjectionDatesDone(index + 1);
            } catch (error) {
              // The run is written; only the stored progress lags.
              step.reason = `Progress ${index + 1} not stored: ${errorMessage(error)}`;
            }
          }
        }
      }
      break;
    case "downstream_projection_consumers":
      if (!args.includeDownstream) {
        steps.push({
          id: "run-projection-accuracy",
          route: "/api/v1/db/run-projection-accuracy",
          status: "skipped",
          statusCode: 200,
          durationMs: 0,
          summary: null,
          query: {},
          reason:
            "Downstream accuracy refresh disabled by request."
        });
        break;
      }
      if (!args.includeAccuracy) {
        steps.push({
          id: "run-projection-accuracy",
          route: "/api/v1/db/run-projection-accuracy",
          status: "skipped",
          statusCode: 200,
          durationMs: 0,
          summary: null,
          query: {},
          reason: "Accuracy refresh disabled by request."
        });
      } else {
        await addStep({
          id: "run-projection-accuracy",
          route: "/api/v1/db/run-projection-accuracy",
          handler: runProjectionAccuracyHandler,
          query: {
            date: args.date,
            projectionOffsetDays: "0"
          }
        });
      }
      break;
    case "monitoring":
      steps.push({
        id: "cron-report",
        route: "/api/v1/db/cron-report",
        status: "skipped",
        statusCode: 200,
        durationMs: 0,
        summary: null,
        query: {},
        reason:
          "Monitoring remains a separate reporting surface and is not invoked recursively by the coordinator."
      });
      break;
  }

  const status = steps.some((step) => step.status === "failed")
    ? "failed"
    : stageUnfinished || steps.some((step) => step.status === "partial")
      ? "partial"
      : steps.some((step) => step.status === "success")
        ? "success"
        : "skipped";

  return {
    id: args.id,
    label:
      getRollingForgePipelineSpec().stages.find((stage) => stage.id === args.id)
        ?.label ?? args.id,
    status,
    blocking:
      getRollingForgePipelineSpec().stages.find((stage) => stage.id === args.id)
        ?.blocking ?? true,
    durationMs: Date.now() - startedAt,
    steps
  };
}

type StageSpec = ReturnType<typeof getRollingForgeStagesForMode>[number];
type StageArgs = Omit<Parameters<typeof runStage>[0], "id">;

function notRunStage(
  stage: StageSpec,
  status: StageStatus,
  reason: string,
  completedEarlier = false
): StageResult {
  return {
    id: stage.id,
    label: stage.label,
    status,
    blocking: stage.blocking,
    durationMs: 0,
    reason,
    ...(completedEarlier ? { completedEarlier: true } : {}),
    steps: []
  };
}

function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 512);
}

// A short account of why a route step failed, from its status and body.
function describeStepFailure(step: StepResult) {
  const body = step.summary && typeof step.summary === "object" ? (step.summary as Record<string, unknown>) : {};
  const gates = Array.isArray((body.preflight as Record<string, unknown> | undefined)?.gates)
    ? ((body.preflight as Record<string, any>).gates as Array<Record<string, unknown>>)
        .filter((gate) => gate?.status === "FAIL")
        .map((gate) => String(gate.gate_key))
    : [];
  const message = [body.error, body.message].find((value) => typeof value === "string" && value.length > 0);
  return [`HTTP ${step.statusCode}`, gates.length ? `failed gates ${gates.join(", ")}` : null, typeof message === "string" ? message.slice(0, 200) : null]
    .filter(Boolean)
    .join("; ");
}

/**
 * Runs the scheduled pipeline as a sequence of short invocations. Each
 * invocation skips stages an earlier one finished, runs the rest in order
 * until its runtime budget is spent, and stores progress in
 * projection_pipeline_state (see lib/rollingForgePipelineRunState).
 */
async function runResumablePipeline(args: {
  startedAt: number;
  stageArgs: StageArgs;
  // Carry-forward: only these stages of the scope are considered.
  stageIds?: readonly RollingForgePipelineStageId[];
}): Promise<{
  stageResults: StageResult[];
  termination: TerminationReceipt;
  terminalStopCode: TerminalStopCode | null;
}> {
  if (!supabase) {
    throw new Error("The resumable pipeline requires the Supabase server client.");
  }
  const { mode, date } = args.stageArgs;
  const runKey = buildRollingForgeRunScopeKey(mode, date);
  // A slow pre-stage start (a database stall before or during this read) ends
  // the invocation with a retryable failure: no stage row is written, so no
  // lease is left to expire into a kill receipt and no failed attempt is spent.
  const deferredStart = (nextStageId: RollingForgePipelineStageId, detail: string): TerminationReceipt => ({
    state: "stopped_on_blocking_failure", resumeRequired: true, nextStartDate: null, runKey,
    nextStageId, reason: "retry_on_next_invocation", detail
  });
  // A stage starts only within its window from arrival: the rolling step while
  // it keeps MIN_ROLLING_CLAIM_MS of the budget, any other stage before the cutoff.
  const startWindowMs = (isRolling: boolean) =>
    isRolling ? RESUMABLE_INVOCATION_BUDGET_MS - MIN_ROLLING_CLAIM_MS : RESUMABLE_STAGE_START_CUTOFF_MS;
  const startWindowClosed = (isRolling: boolean, elapsedMs: number) => isRolling
    ? RESUMABLE_INVOCATION_BUDGET_MS - elapsedMs < MIN_ROLLING_CLAIM_MS
    : elapsedMs >= RESUMABLE_STAGE_START_CUTOFF_MS;
  const lateStartDetail = (where: string, isRolling: boolean, outcome = "so none was taken and no stage row was written") =>
    `${where} ${Math.round((Date.now() - args.startedAt) / 1000)} s after the request arrived, past the stage's ` +
    `${startWindowMs(isRolling) / 1000} s start window, ${outcome}. The next scheduled invocation retries.`;
  const stateRead = await settleBy(readRollingForgeRunState({ supabase, scopeKey: runKey }),
    args.startedAt + RESUMABLE_INVOCATION_BUDGET_MS);
  if (!stateRead) {
    const stages = getRollingForgeStagesForMode(mode);
    return {
      stageResults: stages.map(stage => notRunStage(stage, "pending", "Waiting for the next invocation of this run.")),
      termination: { ...deferredStart(stages[0].id, lateStartDetail("The run state was still unread", false)), stagesRun: 0 },
      terminalStopCode: null
    };
  }
  const states = stateRead.value;
  const stageResults: StageResult[] = [];
  let termination: TerminationReceipt | null = null;
  let terminalStopCode: TerminalStopCode | null = null;
  let stagesRun = 0;
  let startDeferred = false;
  const continuation = (
    reason: NonNullable<TerminationReceipt["reason"]>,
    nextStageId: RollingForgePipelineStageId,
    rollingResumeFrom: number | null,
    detail?: string
  ): TerminationReceipt => ({
    state: "continuation_required",
    resumeRequired: true,
    nextStartDate: null,
    runKey,
    nextStageId,
    reason,
    rollingResumeFrom,
    ...(detail ? { detail } : {})
  });

  const stages = getRollingForgeStagesForMode(mode)
    .filter(stage => !args.stageIds || args.stageIds.includes(stage.id));
  for (const stage of stages) {
    if (termination) {
      stageResults.push(
        termination.state === "stopped_on_blocking_failure" && !startDeferred
          ? notRunStage(stage, "skipped", "Skipped because an earlier blocking stage failed.")
          : notRunStage(stage, "pending", "Waiting for the next invocation of this run.")
      );
      continue;
    }

    const state = states.get(stage.id);
    if (state?.status === "complete") {
      stageResults.push(
        notRunStage(stage, "success", "Completed by an earlier invocation of this run.", true)
      );
      continue;
    }
    if (state?.status === "failed" && ROLLING_FORGE_REVIEW_HOLD_CODES.includes(state.lastError ?? "")) {
      stageResults.push(notRunStage(stage, "failed", state.lastError === STAGE_HANDOFF_UNCONFIRMED
        ? "A child step may have written without a confirmed handoff; manual review is required before retrying."
        : "Persistence is unconfirmed; manual review is required before retrying.", true));
      termination = {
        state: "stopped_on_blocking_failure", resumeRequired: false, nextStartDate: null,
        runKey, nextStageId: stage.id, reason: "manual_review_required"
      };
      terminalStopCode = state.lastError as TerminalStopCode;
      continue;
    }
    const failedAttempts = readRollingForgeStageFailedAttempts(state);
    if (
      state?.status === "failed" &&
      failedAttempts > 0 &&
      (!stage.blocking || failedAttempts >= MAX_BLOCKING_STAGE_ATTEMPTS)
    ) {
      stageResults.push(
        notRunStage(
          stage,
          "failed",
          `Failed ${failedAttempts} time(s) in earlier invocations of this run; not retried.`,
          true
        )
      );
      if (stage.blocking) {
        termination = {
          state: "stopped_on_blocking_failure",
          resumeRequired: false,
          nextStartDate: null,
          runKey,
          nextStageId: stage.id,
          reason: "attempts_exhausted"
        };
        terminalStopCode =
          readRollingForgeStageKills(states, stage.id) >= MAX_KILLED_STAGE_ATTEMPTS
            ? "stage_killed"
            : "attempts_exhausted";
      }
      continue;
    }

    const isRolling = stage.id === "rolling_player_recompute";
    const elapsedMs = Date.now() - args.startedAt;
    if (stagesRun === 0 && startWindowClosed(isRolling, elapsedMs)) {
      termination = deferredStart(stage.id, lateStartDetail("The first stage was reached", isRolling));
      startDeferred = true;
      stageResults.push(notRunStage(stage, "pending", "Waiting for the next invocation of this run."));
      continue;
    }
    if (stagesRun > 0 && startWindowClosed(isRolling, elapsedMs)) {
      termination = continuation(
        "runtime_budget",
        stage.id,
        state?.cursorGameId ?? null
      );
      stageResults.push(
        notRunStage(stage, "pending", "Deferred to the next invocation by the runtime budget.")
      );
      continue;
    }

    // An invocation died holding a replay-safe stage (2026-11-16: killed inside
    // projection_execution, every later slot stopped). Count the dead owner once,
    // then retake the stage from its stored cursor, up to the kill limit.
    let retakeNote: string | null = null;
    if (isRollingForgeStageRetakeable(stage.id) && isRollingForgeStageLeaseDead(state)) {
      let kills: number;
      try {
        kills = await recordRollingForgeStageKill({
          supabase,
          scopeKey: runKey,
          stageId: stage.id,
          runDate: date,
          expiredLeaseOwner: state?.leaseOwner ?? null
        });
      } catch (error) {
        termination = continuation("state_error", stage.id, state?.cursorGameId ?? null,
          `Could not record the invocation that died holding this stage: ${errorMessage(error)}`);
        stageResults.push(notRunStage(stage, "pending", "Could not take this stage; see termination.detail."));
        continue;
      }
      if (kills >= MAX_KILLED_STAGE_ATTEMPTS) {
        stageResults.push(notRunStage(stage, "failed",
          `${kills} invocations died holding this stage in this run; not retaken again.`, true));
        if (stage.blocking) {
          termination = { state: "stopped_on_blocking_failure", resumeRequired: false, nextStartDate: null,
            runKey, nextStageId: stage.id, reason: "attempts_exhausted" };
          terminalStopCode = "stage_killed";
        }
        continue;
      }
      retakeNote = `Retaken after ${kills} invocation(s) died holding it; the run stops at ${MAX_KILLED_STAGE_ATTEMPTS}.`;
    }

    // Acquire re-reads the exact CAS revision and refuses every unacknowledged
    // running takeover of a review-only stage. Expiry/checkpoints do not prove
    // the last child did not write; a failed review-hold store must not turn
    // into permission to replay one.
    let lease;
    try {
      lease = await acquireRollingForgeStage({
        supabase,
        scopeKey: runKey,
        stageId: stage.id,
        runDate: date,
        leaseExpiresAtMs: args.startedAt + RESUMABLE_STAGE_LEASE_MS
      });
    } catch (error) {
      const message = errorMessage(error);
      if (error instanceof RollingForgeStageReviewRequiredError) {
        stageResults.push(notRunStage(stage, "failed", message, true));
        termination = { state: "stopped_on_blocking_failure", resumeRequired: false,
          nextStartDate: null, runKey, nextStageId: stage.id,
          reason: "manual_review_required", detail: message };
        const freshStates = await readRollingForgeRunState({ supabase, scopeKey: runKey }).catch(() => states);
        terminalStopCode = freshStates.get(stage.id)?.lastError === AUDIT_PERSISTENCE_UNCONFIRMED
          ? AUDIT_PERSISTENCE_UNCONFIRMED : stage.id === "upstream_skater_sources"
            ? NST_PERSISTENCE_UNCONFIRMED : STAGE_HANDOFF_UNCONFIRMED;
        continue;
      }
      termination = continuation(
        /LEASE_HELD|REVISION_MISMATCH|CONCURRENT_CHANGE/.test(message)
          ? "stage_in_progress_elsewhere"
          : "state_error",
        stage.id,
        state?.cursorGameId ?? null,
        message
      );
      stageResults.push(
        notRunStage(stage, "pending", "Could not take this stage; see termination.detail.")
      );
      continue;
    }
    if (lease.status === "complete") {
      // Another invocation finished it between the read and the lease.
      stageResults.push(
        notRunStage(stage, "success", "Completed by an earlier invocation of this run.", true)
      );
      continue;
    }
    // The acquire (or the kill receipt before it) may itself have waited out a
    // stall. A stage taken this late could see its children abandoned at the
    // child-step deadline (a review hold on a review-only stage), so hand it
    // straight back with the zero-attempt resumable marker instead.
    if (startWindowClosed(isRolling, Date.now() - args.startedAt)) {
      try {
        await advanceRollingForgeStage({ supabase, lease, cursorGameId: lease.cursorGameId });
      } catch (error) {
        // The running row stays as the fence; no child was called.
        termination = { state: "stopped_on_blocking_failure", resumeRequired: isRollingForgeStageRetakeable(stage.id),
          nextStartDate: null, runKey, nextStageId: stage.id,
          reason: isRollingForgeStageRetakeable(stage.id) ? "retry_on_next_invocation" : "manual_review_required",
          detail: `The stage was taken too late to run and its handoff was not acknowledged: ${errorMessage(error)}. No child step was called.` };
        if (!isRollingForgeStageRetakeable(stage.id)) terminalStopCode = STAGE_HANDOFF_UNCONFIRMED;
        stageResults.push(notRunStage(stage, "pending", "Could not take this stage; see termination.detail."));
        continue;
      }
      termination = deferredStart(stage.id, lateStartDetail("The stage lease was acquired", isRolling, "so it was handed back unrun"));
      startDeferred = true;
      stageResults.push(notRunStage(stage, "pending", "Waiting for the next invocation of this run."));
      continue;
    }

    stagesRun += 1;
    let activeLease = lease;
    const result = await runStage({
      ...args.stageArgs,
      id: stage.id,
      childDeadlineMs: args.startedAt + CHILD_STEP_HARD_DEADLINE_MS,
      ...(stage.id === "upstream_skater_sources"
        ? {
            nstResumeCursor: lease.cursorGameId,
            sourceDeadlineAtMs: args.startedAt + RESUMABLE_INVOCATION_BUDGET_MS,
            invocationStartedAtMs: args.startedAt,
            wgoFromStandaloneJob: true
          }
        : {}),
      ...(stage.id === "contextual_builders"
        ? { contextualFailedAttempts: failedAttempts }
        : {}),
      ...(isRolling
        ? {
            rollingResumeFrom: lease.cursorGameId,
            rollingClaimUntilMs: args.startedAt + RESUMABLE_INVOCATION_BUDGET_MS,
            rollingDeadlineMs: args.startedAt + ROLLING_IN_FLIGHT_DEADLINE_MS,
            persistRollingCursor: async (cursor: number) => {
              // Keeps the long lease: this invocation still owns the stage.
              activeLease = await advanceRollingForgeStage({
                supabase,
                lease: activeLease,
                cursorGameId: cursor,
                leaseExpiresAtMs: args.startedAt + RESUMABLE_STAGE_LEASE_MS
              });
            }
          }
        : {}),
      ...(stage.id === "projection_execution"
        ? {
            projectionDeadlineMs:
              args.startedAt + RESUMABLE_INVOCATION_BUDGET_MS,
            projectDaysAhead: forgeProjectionDaysAhead(),
            projectionDatesDone: lease.cursorGameId ?? 0,
            goalieStepDone: states.get(GOALIE_STEP_DONE_KEY)?.status === "complete",
            persistGoalieStepDone: async () => {
              const marker = await acquireRollingForgeStage({
                supabase,
                scopeKey: runKey,
                stageId: GOALIE_STEP_DONE_KEY,
                runDate: date,
                leaseExpiresAtMs: Date.now() + 30_000
              });
              if (marker.status === "running") {
                await finishRollingForgeStage({ supabase, lease: marker, outcome: "complete" });
              }
            },
            persistProjectionDatesDone: async (done: number) => {
              activeLease = await advanceRollingForgeStage({
                supabase,
                lease: activeLease,
                cursorGameId: done,
                leaseExpiresAtMs: args.startedAt + RESUMABLE_STAGE_LEASE_MS
              });
            }
          }
        : {})
    });
    if (retakeNote) result.reason = retakeNote;
    stageResults.push(result);

    try {
      if (result.status === "partial") {
        const nextResumeFrom = readRollingNextResumeFrom(result);
        const advanced = await advanceRollingForgeStage({
          supabase,
          lease: activeLease,
          cursorGameId: nextResumeFrom
        });
        const waitingOnWgo = result.steps.find(step => step.id === WGO_READINESS_STEP_ID && step.status === "partial");
        termination = continuation(
          "stage_partial",
          stage.id,
          advanced.cursorGameId,
          waitingOnWgo?.reason
        );
      } else if (result.status === "failed") {
        const attempt = failedAttempts + 1;
        const reviewCode = result.steps.find(step => step.requiresReview)?.requiresReview;
        // The known uncertainty remains terminal even if saving its hold fails:
        // the already-acquired running row blocks a later takeover of a
        // review-only stage. A replay-safe stage is retaken once that row's
        // lease expires (see the catch below).
        if (reviewCode) {
          termination = { state: "stopped_on_blocking_failure", resumeRequired: false,
            nextStartDate: null, runKey, nextStageId: stage.id, reason: "manual_review_required" };
          terminalStopCode = reviewCode;
        }
        await finishRollingForgeStage({
          supabase,
          lease: activeLease,
          outcome: "failed",
          attempt,
          failureCode: reviewCode
        });
        if (stage.blocking) {
          const willRetry = !reviewCode && attempt < MAX_BLOCKING_STAGE_ATTEMPTS;
          termination = {
            state: "stopped_on_blocking_failure",
            resumeRequired: willRetry,
            nextStartDate: null,
            runKey,
            nextStageId: stage.id,
            reason: reviewCode ? "manual_review_required" : willRetry ? "retry_on_next_invocation" : "attempts_exhausted"
          };
          if (!willRetry) terminalStopCode = reviewCode ?? "attempts_exhausted";
        }
      } else {
        await finishRollingForgeStage({ supabase, lease: activeLease, outcome: "complete" });
      }
    } catch (error) {
      // The child may have committed even though its stage receipt did not.
      // Preserve the running row as the durable fence. A review-only stage is
      // never retried from it; a replay-safe stage is retaken by a later
      // invocation once the lease expires, counted as a dead invocation.
      const message = errorMessage(error);
      const reviewCode = result.steps.find(step => step.requiresReview)?.requiresReview;
      if (isRollingForgeStageRetakeable(stage.id)) {
        termination = { state: "stopped_on_blocking_failure", resumeRequired: true,
          nextStartDate: null, runKey, nextStageId: stage.id, reason: "retry_on_next_invocation",
          detail: `Stage handoff was not acknowledged: ${message}.${reviewCode ? ` A child also reported ${reviewCode}.` : ""} The stage is replay-safe; a later invocation retakes it once its lease expires.` };
        terminalStopCode = null;
      } else {
        termination = { state: "stopped_on_blocking_failure", resumeRequired: false,
          nextStartDate: null, runKey, nextStageId: stage.id, reason: "manual_review_required",
          detail: `Stage handoff was not acknowledged: ${message}. Reconcile child outputs and audit before operator-authorized resumption.` };
        terminalStopCode = reviewCode ?? STAGE_HANDOFF_UNCONFIRMED;
      }
    }
  }

  return {
    stageResults,
    termination: {
      ...(termination ?? {
        state: "completed",
        resumeRequired: false,
        nextStartDate: null,
        runKey,
        nextStageId: null
      }),
      stagesRun
    },
    terminalStopCode
  };
}

export const __testables = {
  listGameIdsInRange,
  invokeRouteStep,
  runStage
};

// Resolves with the work's value, or null once the deadline passes first.
async function settleBy<T>(work: Promise<T>, deadlineAtMs: number): Promise<{ value: T } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(value => ({ value })),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, deadlineAtMs - Date.now())); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// The previous day's state read must not eat today's start window.
const CARRY_FORWARD_READ_MS = 10_000;
// F-7 slot cap: carry-forward starts only in the first three daily slots (10:05, 10:10 and 10:15Z), so a
// long previous-day stage cannot spend the slots day D needs for its projection stage (10:05-10:55Z).
const CARRY_FORWARD_CUTOFF_UTC_MINUTE = 10 * 60 + 20;

/**
 * K1 E-R1b. The scheduled daily run first checks the previous day's scope
 * (`daily_incremental:<date - 1>`). If one of its source stages was handed off
 * or left resumable, this invocation runs that scope's source stages only
 * (no projections or downstream work for a past day), with the same lease,
 * cursor and attempt limits, and returns. Anything that needs an operator is
 * reported and left alone. Only one day back: a scope two days old is never
 * taken automatically.
 */
async function runCarryForward(args: { startedAt: number; date: string; stageArgs: StageArgs }): Promise<CarryForwardReceipt> {
  const priorDate = addDays(args.date, -1);
  const scopeKey = buildRollingForgeRunScopeKey("daily_incremental", priorDate);
  const read = supabase
    ? await settleBy(readRollingForgeRunState({ supabase, scopeKey }).catch(() => null), args.startedAt + CARRY_FORWARD_READ_MS)
    : null;
  const assessment = assessRollingForgeCarryForward(read?.value ?? null,
    { maxBlockingAttempts: MAX_BLOCKING_STAGE_ATTEMPTS, maxKills: MAX_KILLED_STAGE_ATTEMPTS });
  const receipt: CarryForwardReceipt = { scopeKey, ...assessment };
  if (assessment.status !== "resume") return receipt;
  const started = new Date(args.startedAt);
  if (started.getUTCHours() * 60 + started.getUTCMinutes() >= CARRY_FORWARD_CUTOFF_UTC_MINUTE) {
    return { ...receipt, status: "cutoff", detail: `${assessment.detail} Not resumed: carry-forward starts ` +
      `only before 10:20Z, so today's stages keep their slots. Backfill ${priorDate} explicitly if it stays incomplete.` };
  }
  const completedPriorDate = addDays(priorDate, -1);
  const prior = await runResumablePipeline({
    startedAt: args.startedAt,
    stageIds: ROLLING_FORGE_CARRY_FORWARD_STAGE_IDS,
    stageArgs: {
      ...args.stageArgs,
      date: priorDate,
      startDate: priorDate,
      endDate: priorDate,
      rollingStartDate: completedPriorDate,
      rollingEndDate: completedPriorDate,
      sourceStartDate: completedPriorDate,
      sourceEndDate: completedPriorDate,
      includeDownstream: false,
      includeAccuracy: false
    }
  });
  return { ...receipt, termination: prior.termination,
    stages: prior.stageResults.map(stage => ({ id: stage.id, status: stage.status })) };
}

async function handler(req: NextApiRequest, res: NextApiResponse<ResponseBody>) {
  // Request arrival: the off-season gate stamps it before its season lookup.
  const arrivedAt = (req as unknown as Record<symbol, unknown>)[GATE_ENTERED_AT_KEY];
  const startedAt = typeof arrivedAt === "number" ? arrivedAt : Date.now();
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({
      success: false,
      mode: "daily_incremental",
      dateWindow: {
        startDate: "",
        endDate: "",
        date: "",
        rollingStartDate: "",
        rollingEndDate: "",
        sourceStartDate: "",
        sourceEndDate: ""
      },
      durationMs: formatDurationMsToMMSS(0),
      runtimeBudget: buildRuntimeBudgetSummary("daily_incremental", 0),
      executionControls: {
        includeDownstream: false,
        includeAccuracy: false,
        stopOnFailure: true,
        stopOnFailureRequested: true
      },
      termination: {
        state: "not_started",
        resumeRequired: false,
        nextStartDate: null
      },
      downstreamSummary: {
        stageId: "downstream_projection_consumers",
        includesLegacyStartChartMaterialization: false,
        legacyStartChartMaterializerRetired: true,
        includesAccuracyRefresh: false,
        canonicalSkaterReadPath:
          "/api/v1/start-chart -> forge_player_projections",
        legacyMaterializerRoute: null,
        notes: []
      },
      dependencyContract: getRollingForgeDependencyContract(),
      pipeline: getRollingForgePipelineSpec(),
      compatibilityInventory: FORGE_COMPATIBILITY_INVENTORY,
      scanSummary: buildEndpointScanSummary({
        surface: "rolling_forge_pipeline_operator",
        requestedDate: "",
        activeDataDate: "",
        fallbackApplied: false,
        status: "blocked",
        rowCounts: {},
        blockingIssueCount: 1,
        notes: ["Method not allowed."]
      }),
      stages: []
    });
  }

  const mode = parseMode(getParam(req, "mode"));
  const useDurableProjectionBacklog =
    getParam(req, "date") == null &&
    getParam(req, "startDate") == null &&
    getParam(req, "endDate") == null;
  const {
    startDate,
    endDate,
    date,
    rollingStartDate,
    rollingEndDate,
    sourceStartDate,
    sourceEndDate
  } = parseDateWindow(req, useDurableProjectionBacklog);
  const includeDownstream = parseBooleanParam(
    getParam(req, "includeDownstream"),
    true
  );
  const includeAccuracy = parseBooleanParam(
    getParam(req, "includeAccuracy"),
    mode === "overnight"
  );
  const requestedStopOnFailure = parseBooleanParam(
    getParam(req, "stopOnFailure"),
    true
  );
  const stopOnFailure = useDurableProjectionBacklog
    ? true
    : requestedStopOnFailure;

  const stageArgs: StageArgs = {
    mode,
    startDate,
    endDate,
    date,
    rollingStartDate,
    rollingEndDate,
    sourceStartDate,
    sourceEndDate,
    includeDownstream,
    includeAccuracy,
    useDurableProjectionBacklog
  };
  let stageResults: StageResult[] = [];
  let termination: TerminationReceipt;
  let terminalStopCode: TerminalStopCode | null = null;

  let carryForward: CarryForwardReceipt | undefined;
  if (useDurableProjectionBacklog && mode === "daily_incremental") {
    carryForward = await runCarryForward({ startedAt, date, stageArgs });
  }

  if (carryForward?.termination) {
    // This invocation spent its budget on the previous day; today's scope
    // starts in a later slot.
    const todayKey = buildRollingForgeRunScopeKey(mode, date);
    const stages = getRollingForgeStagesForMode(mode);
    stageResults = stages.map(stage => notRunStage(stage, "pending",
      `Waiting: this invocation resumed ${carryForward!.scopeKey}'s source stages first.`));
    termination = { state: "continuation_required", resumeRequired: true, nextStartDate: null,
      runKey: todayKey, nextStageId: stages[0].id, reason: "carry_forward", stagesRun: 0,
      detail: `Resumed ${carryForward.scopeKey} (${carryForward.detail}); today's stages start in the next invocation.` };
  } else if (useDurableProjectionBacklog) {
    ({ stageResults, termination, terminalStopCode } = await runResumablePipeline({
      startedAt,
      stageArgs
    }));
  } else {
    let blocked = false;
    for (const stage of getRollingForgeStagesForMode(mode)) {
      if (blocked) {
        stageResults.push(
          notRunStage(
            stage,
            "skipped",
            "Skipped because an earlier blocking stage failed or stopped partway."
          )
        );
        continue;
      }

      const oneShotDeadlineMs =
        startedAt +
        Math.min(ROLLING_FORGE_PIPELINE_BUDGETS_MS[mode], FUNCTION_MAX_DURATION_MS);
      const result = await runStage({
        ...stageArgs,
        id: stage.id,
        childDeadlineMs: startedAt + CHILD_STEP_HARD_DEADLINE_MS,
        sourceDeadlineAtMs: oneShotDeadlineMs,
        invocationStartedAtMs: startedAt,
        // One-shot runs chunk the rolling step too, so a killed call still
        // reports the cursor of every finished chunk in its audit row.
        rollingClaimUntilMs: oneShotDeadlineMs - (FUNCTION_MAX_DURATION_MS - RESUMABLE_INVOCATION_BUDGET_MS),
        rollingDeadlineMs: oneShotDeadlineMs - (FUNCTION_MAX_DURATION_MS - ROLLING_IN_FLIGHT_DEADLINE_MS)
      });
      stageResults.push(result);

      if (
        result.steps.some(step => step.requiresReview) || (stopOnFailure &&
        stage.blocking &&
        (result.status === "failed" || result.status === "partial"))
      ) {
        blocked = true;
      }
    }

    const manualReviewStage = stageResults.find(stage => stage.steps.some(step => step.requiresReview));
    if (manualReviewStage) terminalStopCode = manualReviewStage.steps.find(step => step.requiresReview)!.requiresReview!;
    const failedBlocking = stageResults.some(
      (stage) => stage.blocking && stage.status === "failed"
    );
    const partialBlocking = stageResults.find(
      (stage) => stage.blocking && stage.status === "partial"
    );
    termination = manualReviewStage
      ? { state: "stopped_on_blocking_failure", resumeRequired: false, nextStartDate: null,
          nextStageId: manualReviewStage.id, reason: "manual_review_required" }
      : failedBlocking
      ? {
          state: "stopped_on_blocking_failure",
          resumeRequired: true,
          nextStartDate: null
        }
      : partialBlocking
        ? {
            state: "continuation_required",
            resumeRequired: true,
            nextStartDate: null,
            nextStageId: partialBlocking.id,
            reason: "stage_partial",
            rollingResumeFrom: readRollingNextResumeFrom(partialBlocking)
          }
        : { state: "completed", resumeRequired: false, nextStartDate: null };
  }

  const success = termination.state === "completed";

  const downstreamNotes = [
    "Stage 9 is an accuracy-only downstream validation stage, not a canonical skater projection writer.",
    "The Start Chart read layer resolves skaters from forge_player_projections.",
    "update-start-chart-projections has been retired; no live player_projections materializer remains in the rolling-to-FORGE pipeline."
  ];
  if (!includeDownstream) {
    downstreamNotes.push(
      "Downstream accuracy refresh was skipped by request."
    );
  } else if (!includeAccuracy) {
    downstreamNotes.push("Accuracy refresh was skipped by request.");
  }

  const durationMs = Date.now() - startedAt;
  const scanSummary = buildPipelineScanSummary({
    requestedDate: date,
    activeDataDate: endDate,
    success,
    stageResults
  });
  const failedSteps = stageResults.flatMap(stage => stage.steps
    .filter(step => step.status === "failed").map(step => ({ stageId: stage.id, step })));
  const firstFailed = failedSteps[0];
  const summary = firstFailed?.step.summary && typeof firstFailed.step.summary === "object"
    ? firstFailed.step.summary as Record<string, unknown> : {};
  const errors = Array.isArray(summary.errors) ? summary.errors : [];
  const firstError = errors[0] && typeof errors[0] === "object" ? errors[0] as Record<string, unknown> : {};
  const dependencyError = summary.dependencyError && typeof summary.dependencyError === "object"
    ? summary.dependencyError as Record<string, unknown> : {};
  const message = [firstError.message, summary.error, summary.message, firstFailed?.step.reason]
    .find(value => typeof value === "string" && value.length > 0);
  // Put bounded, observed failure facts before verbose graphs for the existing
  // 4000 character cron audit. Full child receipts remain unchanged in stages below.
  const terminalStop = terminalStopCode && termination.nextStageId
    ? { code: terminalStopCode, stageId: termination.nextStageId }
    : null;
  // A terminal stop names its code in firstFailure.code, so a report keys on one
  // field; with no step run this invocation the stage itself is the failure.
  const terminalStage = terminalStop && !firstFailed
    ? stageResults.find(stage => stage.id === terminalStop.stageId)
    : undefined;
  const failureSummary = {
    failedStepCount: failedSteps.length,
    firstFailure: firstFailed ? { stageId: firstFailed.stageId, stepId: firstFailed.step.id,
      route: firstFailed.step.route, statusCode: firstFailed.step.statusCode,
      error: typeof message === "string" ? message.slice(0, 512) : null,
      gameId: typeof firstError.gameId === "number" ? firstError.gameId : null,
      stage: typeof firstError.stage === "string" ? firstError.stage.slice(0, 128) : null,
      code: terminalStop?.code ?? (typeof firstError.code === "string" ? firstError.code.slice(0, 128) : null),
      endpoint: typeof firstError.endpoint === "string" ? firstError.endpoint.slice(0, 128) : null,
      attempts: Number.isSafeInteger(firstError.attempts) && Number(firstError.attempts) > 0 ? Number(firstError.attempts) : null,
      classification: typeof dependencyError.classification === "string" ? dependencyError.classification.slice(0, 128) : null,
      reportedErrorCount: errors.length }
      : terminalStop ? { stageId: terminalStop.stageId, stepId: null,
        route: "/api/v1/db/run-rolling-forge-pipeline", statusCode: 207,
        error: (termination.detail ?? terminalStage?.reason ?? null)?.slice(0, 512) ?? null,
        gameId: null, stage: null, code: terminalStop.code, endpoint: null, attempts: null,
        classification: null, reportedErrorCount: 0 }
      : null,
    terminalStop,
    degradedSteps: stageResults.flatMap(stage => stage.steps
      .filter(step => step.degraded)
      .map(step => ({ stageId: stage.id, stepId: step.id, code: step.degraded!, reason: step.reason ?? null }))),
  };
  // The scheduled run's WGO readiness (producer receipt, data cutoff, gaps),
  // kept beside failureSummary so the bounded audit preview holds it.
  const readinessStep = stageResults.flatMap(stage => stage.steps).find(step => step.id === WGO_READINESS_STEP_ID);
  const wgoReadiness = readinessStep ? compactWgoReadiness(readinessStep.summary as WgoReadiness) : null;
  return res.status(success ? 200 : 207).json({
    success,
    failureSummary,
    ...(carryForward ? { carryForward } : {}),
    ...(wgoReadiness ? { wgoReadiness } : {}),
    mode,
    dateWindow: {
      startDate,
      endDate,
      date,
      rollingStartDate,
      rollingEndDate,
      sourceStartDate,
      sourceEndDate
    },
    durationMs: formatDurationMsToMMSS(durationMs),
    runtimeBudget: buildRuntimeBudgetSummary(mode, durationMs),
    executionControls: {
      includeDownstream,
      includeAccuracy,
      stopOnFailure,
      stopOnFailureRequested: requestedStopOnFailure
    },
    termination,
    downstreamSummary: {
      stageId: "downstream_projection_consumers",
      includesLegacyStartChartMaterialization: false,
      legacyStartChartMaterializerRetired: true,
      includesAccuracyRefresh: includeDownstream && includeAccuracy,
      canonicalSkaterReadPath:
        "/api/v1/start-chart -> forge_player_projections",
      legacyMaterializerRoute: null,
      notes: downstreamNotes
    },
    dependencyContract: getRollingForgeDependencyContract(),
    pipeline: getRollingForgePipelineSpec(),
    compatibilityInventory: FORGE_COMPATIBILITY_INVENTORY,
    scanSummary,
    stages: stageResults
  });
}

export default adminOnly(withCronJobAudit(withNhlOffSeasonSkip(handler as any), {
  jobName: "run-rolling-forge-pipeline",
  includeFinalAuditReceipt: true
}));
