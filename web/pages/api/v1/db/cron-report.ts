import { reconcileTeamReportCoverage } from "lib/cron/teamReportCoverage";
import { compactDates } from "lib/cron/dailySourceCoverage";
import type { NextApiRequest, NextApiResponse } from "next";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import vercelConfiguration from "../../../../vercel.json";

import { CronAuditEmail } from "components/CronReportEmail/CronAuditEmail";
import { readTeamRepairCoverage, TEAM_REPAIR_TABLES } from "lib/nst/teamRepairCoverage.server";
import { readGoalieFreshness } from "lib/nst/goalieFreshness.server";
import { lateGoalieAuditWarnings } from "lib/nst/goalieLateCoverage.server";
import { assessCatchupDays, isRollingCatchup } from "lib/cron/rollingCatchupReport";
import { vercelRunEvidence } from "lib/cron/vercelRunEvidence";
import { readPollerHealth } from "lib/cron/xPollerHealth.server";
import { readTweetBacklog } from "lib/cron/tweetReviewBacklog.server";
import { readForgeServingHealth } from "lib/cron/forgeServingHealth.server";
import { withForgeServingSubject } from "lib/cron/forgeServingHealth";
import {
  getBenchmarkAnnotations,
  hasBenchmarkAnnotationKind,
  type BenchmarkAnnotation,
} from "lib/cron/benchmarkNotes";
import { withCronJobAudit, cronClassificationFromAuditDetails } from "lib/cron/withCronJobAudit";
import { ROLLING_FORGE_ROUTE, rollingForgeReport } from "lib/cron/rollingForgeReport";
import {
  buildSlowJobWarning,
  SLOW_JOB_DENOTATION,
  type SlowJobWarning,
} from "lib/cron/cronReportFlags";
import { type CronJobTimingRecord } from "lib/cron/timingContract";
import { buildRecoveryProofs } from "lib/cron/recoveryProofs";
import { CUT_PREVIEW_NOTE, isCleanSuccessWithCutPreview, ownReceiptNote } from "lib/cron/receiptEvidence";
import { rosterSyncRefusal } from "lib/cron/rosterSyncReceipt";
import { readReportSource, reportRowIdentity, formatReportTime, describeSourceError, REPORT_PAGE_SIZE } from "lib/cron/reportSource";
import { resolveScheduledHttpUrl } from "lib/cron/scheduledHttpUrl";
import { extractAuditTimingRecord } from "lib/cron/cronReportTiming";
import { readReportMetrics, repositoryExecutionLimitMs, isNearRepositoryLimit, reportedRuntimeBudgetMs } from "lib/cron/reportMetrics";
import { buildSqlCronTimingObservation } from "lib/cron/sqlTiming";
import { readCronScheduleMarkdown } from "lib/cron/cronInventory";
import { loadNhlSeasonWindow, NHL_SEASONAL_GAME_DATA, type NhlSeasonWindow } from "lib/cron/nhlOffSeason";
import { readSkaterReportAlarms } from "lib/cron/skaterReportAlarms.server";
import { unavailableSkaterAlarms } from "lib/cron/skaterReportAlarms";
import adminOnly from "utils/adminOnlyMiddleware";
import {
  assessYahooLifecycleHealth,
  type YahooLifecycleWarning,
} from "lib/integrations/yahoo/lifecycleHealth";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const resend = new Resend(process.env.RESEND_API_KEY!);

const REPORT_WINDOW_MS = 24 * 60 * 60 * 1000;
const SUCCESS_HISTORY_WINDOW_MS = 30 * REPORT_WINDOW_MS;
const SUCCESS_HISTORY_MAX_PAGES = 8;
const SUCCESS_HISTORY_BUDGET_MS = 15_000;
const SUCCESS_HISTORY_MAX_JOBS = 60;
// Repository policy, not proof of a deployed override. Leave time after reads
// for assembly/rendering, email acceptance and the outer audit/response.
// These are reserved headroom, not independently enforced phase timeouts.
const REPORT_PHASE_RESERVES_MS = {
  assemblyAndRender: 20_000,
  emailDelivery: 20_000,
  auditAndResponse: 20_000,
};
const REPORT_REQUEST_TIMEOUT_MS = 15_000;
const SELF_AUDIT_WRITE_GRACE_MS = 5 * 60 * 1000;
const MATCH_WINDOW_MS = 30 * 60 * 1000;
const RECURRING_SLOT_GRACE_MS = 5 * 60 * 1000;
const BLSH_NATIVE_CAPTURE_ROUTE = "/api/v1/db/blsh-native-capture";
const FORECAST_ROUTES = new Map([
  ["player-forecasts-daily-seed", "/api/v1/player-forecasts/jobs/daily"],
  ["player-forecasts-settlement", "/api/v1/player-forecasts/jobs/settle"],
  ["player-forecasts-queue-drain", "/api/v1/player-forecasts/jobs/drain?dryRun=true"],
]);
const FORECAST_PATHS = new Set(Array.from(FORECAST_ROUTES.values(), (route) => route.split("?")[0]));
type DispatchStatus = "queued" | "failed" | "unknown";
const FANTRAX_ROUTE = "/api/internal/fantrax-sync";
const MAX_UNSCHEDULED_ALERTS = 8;
const ROUTE_AUDIT_MISSING_WARNING =
  "Cron submission was recorded, but no route audit payload was recorded; route execution is unverified.";
// A function killed at Vercel's limit never reaches its audit wrapper, so the
// only trace of it is an absent audit row.
const KILLED_AT_LIMIT_WARNING =
  "No audit row was written for this slot; the function may have been killed at the 240 s limit before its audit wrapper could record it.";
const EXPECTED_WORK_WARNING =
  "In-season game-data run reported 0 rows affected; it may be silently writing nothing.";

// Frozen pre-classification compatibility snapshot (2026-10-20). Do not add new
// routes here: current routes derive eligibility from canonical audit metadata.
// Retain old zero-output coverage until pre-classification receipts age out.
const PRE_CLASSIFICATION_GAME_DATA_ROUTES = new Set([
  "/api/Teams/nst-team-stats",
  "/api/v1/db/build-projection-derived-v2",
  "/api/v1/db/calculate-wigo-stats",
  "/api/v1/db/ingest-projection-inputs",
  "/api/v1/db/powerPlayTimeFrame",
  "/api/v1/db/run-fetch-wgo-data",
  "/api/v1/db/run-projection-accuracy",
  "/api/v1/db/run-projection-v2",
  "/api/v1/db/run-rolling-forge-pipeline",
  "/api/v1/db/sustainability/rebuild-baselines",
  "/api/v1/db/update-PbP",
  "/api/v1/db/update-game-goal-projections",
  "/api/v1/db/update-goalie-projections-v2",
  "/api/v1/db/update-line-combinations",
  "/api/v1/db/update-lineup-deployment-tallies",
  "/api/v1/db/update-nhl-edge-stats",
  "/api/v1/db/update-nst-current-season",
  "/api/v1/db/update-nst-gamelog",
  "/api/v1/db/update-nst-goalies",
  "/api/v1/db/update-nst-team-daily",
  "/api/v1/db/update-player-trend-metrics",
  "/api/v1/db/update-player-underlying-stats",
  "/api/v1/db/update-power-play-combinations",
  "/api/v1/db/update-rolling-player-averages",
  "/api/v1/db/update-season-stats",
  "/api/v1/db/update-shifts",
  "/api/v1/db/update-sko-stats",
  "/api/v1/db/update-standings-details",
  "/api/v1/db/update-team-ctpi-daily",
  "/api/v1/db/update-team-power-ratings",
  "/api/v1/db/update-team-sos",
  "/api/v1/db/update-team-yearly-summary",
  "/api/v1/db/update-wgo-averages",
  "/api/v1/db/update-wgo-goalie-totals",
  "/api/v1/db/update-wgo-goalies",
  "/api/v1/db/update-wgo-skaters",
  "/api/v1/db/update-wgo-totals",
  "/api/v1/game-predictions/forecast",
  "/api/v1/game-predictions/ingest-espn-odds",
  "/api/v1/game-predictions/score",
  "/api/v1/ml/update-predictions-sko",
  "/api/v1/sustainability/rebuild-priors",
  "/api/v1/sustainability/rebuild-score",
  "/api/v1/sustainability/rebuild-trend-bands",
  "/api/v1/sustainability/rebuild-window-z",
]);

const SCHEDULE_ALIAS_MAP: Record<string, string[]> = {
  "update-all-wgo-skaters": [
    "update-wgo-skaters",
    "/api/v1/db/update-wgo-skaters",
  ],
  "update-all-wgo-goalies": ["/api/v1/db/update-wgo-goalies"],
  "update-all-wgo-skater-totals": [
    "update-skater-totals",
    "/api/v1/db/update-wgo-totals",
  ],
  "update-shift-charts": [
    "/api/v1/db/shift-charts",
    "/api/v1/db/update-shifts",
  ],
  "update-yahoo-matchup-dates": ["/api/v1/db/update-yahoo-weeks"],
  "refresh-roster-optimizer-schedule": ["/api/v1/db/refresh-roster-optimizer-schedule"],
  "update-roster-optimizer-schedule": [
    "/api/v1/db/update-roster-optimizer-schedule",
  ],
  "update-line-combinations-all": ["/api/v1/db/update-line-combinations"],
  "update-lineup-deployment-tallies": [
    "/api/v1/db/update-lineup-deployment-tallies",
  ],
  "update-wgo-teams": ["run-fetch-wgo-data", "/api/v1/db/run-fetch-wgo-data"],
  "update-wigo-table-stats": [
    "calculate-wigo-stats",
    "/api/v1/db/calculate-wigo-stats",
  ],
  "update-nst-tables-all": ["/api/Teams/nst-team-stats"],
  "sync-yahoo-players-to-sheet": ["/api/internal/sync-yahoo-players-to-sheet"],
  "update-predictions-sko": ["/api/v1/ml/update-predictions-sko"],
  "update-nhl-xg-shot-features": ["/api/v1/db/update-nhl-xg-shot-features"],
  "update-nhl-xg-shot-predictions": [
    "/api/v1/db/update-nhl-xg-shot-predictions",
  ],
};

const ROUTE_TARGET_TABLE_MAP: Record<string, string> = {
  "/api/v1/db/refresh-roster-optimizer-schedule": "roster_optimizer_team_games",
  "/api/v1/db/update-teams": "teams",
  "/api/v1/db/update-seasons": "seasons",
  "/api/v1/db/update-players": "players, rosters",
  "/api/v1/db/update-games": "games",
  "/api/v1/db/update-roster-optimizer-schedule": "roster_optimizer_team_games",
  "/api/v1/db/update-yahoo-weeks": "yahoo_weeks",
  "/api/v1/db/update-nst-gamelog": "nst_* game logs",
  "/api/v1/db/update-wgo-skaters": "wgo_skater_stats",
  "/api/v1/db/update-wgo-goalies": "wgo_goalie_stats",
  "/api/v1/db/update-wgo-totals": "wgo_skater_stats_totals",
  "/api/v1/db/update-power-play-combinations": "powerPlayCombinations",
  "/api/v1/db/update-lineup-deployment-tallies":
    "player_lineup_deployment_tallies",
  "/api/v1/db/powerPlayTimeFrame": "powerPlayTimeFrame",
  "/api/v1/db/update-line-combinations": "lineCombinations",
  "/api/v1/db/update-team-yearly-summary": "team_yearly_summary",
  "/api/v1/db/update-standings-details": "standings_details",
  "/api/v1/db/update-wgo-goalie-totals": "wgo_goalie_stats_totals",
  "/api/v1/db/update-rolling-player-averages": "rolling_player_averages",
  "/api/v1/db/update-game-goal-projections": "expected_goals",
  "/api/v1/db/update-yahoo-players": "yahoo_players",
  "/api/Teams/nst-team-stats": "nst_team_stats",
  "/api/v1/db/update-nst-goalies": "nst_goalie_stats",
  "/api/v1/db/calculate-wigo-stats": "wigo_table_stats",
  "/api/internal/sync-yahoo-players-to-sheet": "external sheet sync",
  "/api/v1/db/update-team-ctpi-daily": "team_ctpi_daily",
  "/api/v1/db/update-team-sos": "team_sos",
  "/api/v1/db/update-team-power-ratings": "team_power_ratings_daily",
  "/api/v1/db/update-team-power-ratings-new": "team_power_ratings_daily",
  "/api/v1/db/run-fetch-wgo-data": "wgo_team_stats",
  "/api/v1/db/update-nhl-edge-stats": "nhl_edge_*",
  "/api/v1/db/update-goalie-projections-v2": "goalie_projections",
  "/api/v1/db/update-player-underlying-stats": "player_underlying_*",
  "/api/v1/db/update-player-trend-metrics": "player_trend_metrics",
  "/api/v1/db/ingest-projection-inputs": "projection_inputs",
  "/api/v1/db/build-projection-derived-v2": "projection_derived_*",
  "/api/v1/db/update-nst-team-daily": "nst_team_daily",
  "/api/v1/db/run-projection-v2": "projection_execution",
  "/api/v1/db/update-season-stats": "season_stats",
  "/api/v1/db/update-rolling-games": "rolling_games",
  "/api/v1/db/update-sko-stats": "sko_skater_stats",
  "/api/v1/db/update-wgo-averages": "wgo_averages",
  "/api/v1/db/sustainability/rebuild-baselines": "sustainability_baselines",
  "/api/v1/sustainability/rebuild-priors": "sustainability_priors",
  "/api/v1/sustainability/rebuild-window-z": "sustainability_window_z",
  "/api/v1/sustainability/rebuild-score": "sustainability_scores",
  "/api/v1/sustainability/rebuild-trend-bands": "sustainability_trend_bands",
  "/api/v1/ml/update-predictions-sko": "sko_predictions",
  "/api/v1/db/update-power-rankings": "legacy disabled",
  "/api/v1/db/run-projection-accuracy": "projection_accuracy",
  "/api/v1/game-predictions/forecast": "game_prediction_forecasts",
  "/api/v1/game-predictions/score": "game_prediction_scores",
  "/api/v1/db/update-PbP": "play_by_play",
};

type NormalizedStatus = "success" | "failure" | "unknown" | "skipped";
type ReportStatus = NormalizedStatus | "disabled";
// "continued": the latest call stopped at its runtime budget on purpose and the
// UTC day has not ended, so a later call can still complete it.
type ObservedJobStatus = ReportStatus | "missing";
type ReportJobStatus = ObservedJobStatus | "continued";
type ScheduleMethod = "GET" | "POST" | "SQL" | "UNKNOWN";

type ScheduledCronJob = {
  jobid: number | null;
  key: string;
  name: string;
  displayName: string;
  cronExpression: string;
  scheduleTimeDisplay: string;
  method: ScheduleMethod;
  url: string | null;
  route: string | null;
  routePath: string | null;
  sqlText: string | null;
  expectedRunAt: string | null;
  sortOrder: number;
  aliases: string[];
};

type CronScheduleJsonEntry = {
  command?: string;
  jobid?: number;
  jobname?: string;
  schedule?: string;
  run_time_utc?: string;
  active?: boolean;
  method?: ScheduleMethod;
  route?: string | null;
  url?: string | null;
};

type ParsedAuditDetails = {
  responseIncomplete: boolean;
  timing: CronJobTimingRecord | null;
  durationMs: number | null;
  statusCode: number | null;
  url: string | null;
  route: string | null;
  routePath: string | null;
  method: string | null;
  error: string | null;
  response: unknown;
  responseOutcome: Record<string, unknown> | null;
  failureStage?: string;
  responseMessage: string | null;
  goalieRowsProcessed: number | null;
  skaterRowsProcessed: number | null;
  skaterFreshnessFailureCount: number;
  dataQualityWarningCount: number;
  rowsUpserted: number | null;
  failedRows: number | null;
  failedOperations: number | null;
  failedRowSamples: string[];
};

type AuditRow = {
  id: string;
  jobName: string;
  time: string;
  rowsAffected: number | null;
  rawStatus: unknown;
  status: NormalizedStatus;
  continued: boolean;
  details: unknown;
  detailsMessage: string | null;
  parsed: ParsedAuditDetails;
  expectedWorkWarning: string | null;
};

type RunRow = {
  runid: number | null;
  jobid: number | null;
  id: string;
  jobName: string;
  time: string;
  rawStatus: unknown;
  status: NormalizedStatus;
  returnMessage: string | null;
  sqlText: string | null;
  endTime: string | null;
  rowsAffected: number | null;
  timing: CronJobTimingRecord | null;
  durationMs: number | null;
  method: ScheduleMethod;
  url: string | null;
  route: string | null;
  routePath: string | null;
};

type JobSummary = {
  dispatchStatus?: DispatchStatus;
  jobKey: string;
  jobName: string;
  displayName: string;
  lastStatus: ReportJobStatus;
  observedExecutionStatus: ObservedJobStatus;
  lastStatusSource: "audit" | "cron" | "missing" | "unknown";
  scheduleTimeDisplay: string;
  expectedRunDisplay: string;
  lastRunDisplay: string;
  method: ScheduleMethod;
  route: string | null;
  routePath: string | null;
  targetTable: string | null;
  statusCode: number | null;
  message: string | null;
  why: string | null;
  note: string | null;
  runsCount: number;
  auditRunsCount: number;
  okCount24h: number;
  skippedCount24h: number;
  failCount24h: number;
  rowsUpsertedLast: number | null;
  rowsAffectedLast: number | null;
  failedRowsLast: number | null;
  failureStage?: string;
  failedOperations: number | null;
  repositoryLimitMs: number | null;
  timingProvenance: string;
  runtimeBudgetMs: number | null;
  failedRowSamples: string[];
  lastDurationMs: number | null;
  avgDurationMs: number | null;
  lastKnownSuccessDisplay: string | null;
  optimizationDenotation: typeof SLOW_JOB_DENOTATION | null;
  benchmarkAnnotations: BenchmarkAnnotation[];
  missingObservationWarnings: string[];
};

type RunDigest = {
  dispatchStatus?: DispatchStatus;
  key: string;
  label: string;
  jobName: string;
  status: ReportStatus;
  runTime: string;
  runTimeDisplay: string;
  method: string | null;
  route: string | null;
  routePath: string | null;
  targetTable: string | null;
  statusCode: number | null;
  durationMs: number | null;
  rowsUpserted: number | null;
  rowsAffected: number | null;
  failedRows: number | null;
  failedOperations: number | null;
  repositoryLimitMs: number | null;
  timingProvenance: string;
  runtimeBudgetMs: number | null;
  observationKind?: "scheduled" | "extra";
  failureStage?: string;
  observedExecutionStatus?: ObservedJobStatus;
  reason: string | null;
  lastKnownSuccessDisplay: string | null;
  failedRowSamples: string[];
  optimizationDenotation: typeof SLOW_JOB_DENOTATION | null;
  benchmarkAnnotations: BenchmarkAnnotation[];
  missingObservationWarnings: string[];
};

type ReportCounts = {
  scheduledJobs: number;
  scheduledJobsWithActivity: number;
  auditRuns: number;
  auditSuccesses: number;
  auditFailures: number;
  cronFailures: number;
  omittedFailureObservations: number;
  auditUnknown: number;
  auditContinued: number;
  auditSkipped: number;
  auditDisabled: number;
  jobsOkLast: number;
  jobsFailingLast: number;
  jobsMissingLast: number;
  jobsUnknownLast: number;
  jobsContinuedLast: number;
  jobsSkippedLast: number;
  jobsDisabledLast: number;
  unscheduledRuns: number;
  totalRowsUpserted: number;
  totalFailedRows: number;
  warnSlow: number;
  warnPartialFailure: number;
  warnMissingAudit: number;
  warnExpectedWork: number;
};

type WarningSummary = {
  slowMsThreshold: null;
  nearLimitFraction: number;
  limitEvidence: string;
  slowJobDenotation: typeof SLOW_JOB_DENOTATION;
  slowJobs: SlowJobWarning[];
  partialFailureJobs: Array<{ displayName: string; failedRows: number }>;
  missingObservationJobs: Array<{ displayName: string; warnings: string[] }>;
  expectedWorkJobs: string[];
  seasonState: NhlSeasonWindow["state"];
  yahooLifecycle: YahooLifecycleWarning[];
};

type BenchmarkSummary = {
  scope: string;
  annotatedJobCount: number;
  bottleneckJobs: Array<{ displayName: string; notes: string[] }>;
  missingObservationJobs: Array<{ displayName: string; warnings: string[] }>;
};

function normalizeStatus(value: unknown): NormalizedStatus {
  const v = String(value ?? "")
    .toLowerCase()
    .trim();
  if (!v) return "unknown";
  if (["success", "succeeded", "ok", "passed"].includes(v)) return "success";
  if (["failure", "failed", "error", "errored"].includes(v)) return "failure";
  if (v === "skipped") return "skipped";
  return "unknown";
}

function utcDay(time: string): string | null {
  const ms = Date.parse(time);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/**
 * Planned continuations (withCronJobAudit status "continued") per UTC day.
 * A day whose newest call is a continuation has no completing run yet: it is
 * in progress today and incomplete once the day has ended.
 */
function assessContinuations(audits: AuditRow[], today: string) {
  const byDay = new Map<string, AuditRow[]>();
  for (const row of audits) {
    const day = utcDay(row.time);
    if (!day) continue;
    const rows = byDay.get(day);
    if (rows) rows.push(row);
    else byDay.set(day, [row]);
  }
  const incompleteDays: Array<{ day: string; calls: number }> = [];
  const callsByDay = new Map<string, number>();
  for (const [day, rows] of byDay) {
    const calls = rows.filter((row) => row.continued).length;
    if (calls === 0) continue;
    callsByDay.set(day, calls);
    const newest = rows.reduce((a, b) => (Date.parse(b.time) > Date.parse(a.time) ? b : a));
    if (newest.continued && day < today) incompleteDays.push({ day, calls });
  }
  return { incompleteDays: incompleteDays.sort((a, b) => a.day.localeCompare(b.day)), callsByDay };
}

function isQuarantinedLegacyRoute(routePath: string | null): boolean {
  return (
    routePath === "/api/v1/db/update-rolling-games" ||
    routePath === "/api/v1/db/update-power-rankings"
  );
}

function skippedOperationWarning(row: AuditRow): string | null {
  if (classifyIntentionalSkip(row) === "skipped") return null;
  const response = row.parsed.response;
  if (row.status === "success" && response && typeof response === "object" && !Array.isArray(response)) {
    const receipt = response as Record<string, unknown>;
    // Game-data jobs pause between NHL seasons by design (lib/cron/nhlOffSeason).
    if (receipt.reason === "nhl_off_season") return null;
    const result = receipt.result && typeof receipt.result === "object" ? receipt.result as Record<string, unknown> : receipt;
    if ((row.parsed.routePath === "/api/v1/db/cron/update-stats-cron" &&
          Array.isArray(receipt.attemptedGameIds) && receipt.attemptedGameIds.length === 0 &&
          Array.isArray(receipt.updatedGameIds) && receipt.updatedGameIds.length === 0) || receipt.outcome === "skipped" || receipt.skipped === true || receipt.disabled === true || receipt.suspended === true ||
        /^skipped|^no[_-]?op/.test(String(receipt.status ?? receipt.outcome ?? "")) ||
        (result.processedGames === 0 && typeof result.skippedGames === "number" && result.skippedGames >= 0) ||
        ((row.parsed.routePath === "/api/v1/db/shift-charts" || row.parsed.routePath === "/api/v1/db/update-shifts") &&
          Array.isArray(receipt.preseasonShiftSkips) && receipt.preseasonShiftSkips.length > 0 &&
          receipt.rowsAffected === 0 && receipt.rowsVerified === 0 && receipt.rowsPruned === 0 && receipt.idempotentGames === 0)) {
      return "Operation was skipped or produced no output; successful HTTP execution does not establish data refresh.";
    }
  }
  return null;
}

function expectedWorkWarning(
  row: Omit<AuditRow, "expectedWorkWarning">,
  seasonWindow: NhlSeasonWindow,
  gameDataRoutes: ReadonlySet<string>
): string | null {
  const classification = cronClassificationFromAuditDetails(row.details);
  const isGameData = classification === undefined
    ? gameDataRoutes.has(row.parsed.routePath ?? "") || PRE_CLASSIFICATION_GAME_DATA_ROUTES.has(row.parsed.routePath ?? "")
    : classification === NHL_SEASONAL_GAME_DATA;
  if (seasonWindow.state !== "in_season" || row.status !== "success" ||
      !isGameData) return null;
  if (classifyIntentionalSkip(row) === "skipped") return null;
  const response = row.parsed.response;
  if (response && typeof response === "object" && !Array.isArray(response) &&
      (response as Record<string, unknown>).reason === "nhl_off_season") return null;
  // rows_affected is null when the wrapper could not infer a count; fall back
  // to the receipt's own top-level write count.
  const rows = row.rowsAffected ??
    getDirectNumericField(response, ["rowsUpserted", "rows_upserted", "rowsAffected", "rows_affected"]);
  return rows === 0 ? EXPECTED_WORK_WARNING : null;
}

/** A complete profile refresh can still lack provider ownership values. Keep
 * this report-only exception narrow: other 207s remain failures. */
function yahooOwnershipOnlyWarning(row: AuditRow): string | null {
  const { response, responseIncomplete, statusCode, routePath, error, failedOperations } = row.parsed;
  if (row.status !== "failure" || routePath !== "/api/v1/db/update-yahoo-players" ||
      statusCode !== 207 || responseIncomplete || error || (failedOperations ?? 0) > 0 ||
      !response || typeof response !== "object" || Array.isArray(response)) return null;
  const receipt = response as Record<string, unknown>;
  const { sourceRows, ownershipOmitted, ownershipHistoryUpserted } = receipt;
  if (receipt.status !== "partial" || receipt.success !== false || receipt.completeSnapshot !== false ||
      receipt.failedRows !== 0 || receipt.providerOmitted !== 0 || receipt.deferredRows !== 0 ||
      receipt.errorCategory !== null ||
      typeof sourceRows !== "number" || !Number.isSafeInteger(sourceRows) || sourceRows <= 0 ||
      receipt.succeeded !== sourceRows || receipt.rowsUpserted !== sourceRows ||
      typeof ownershipOmitted !== "number" || !Number.isSafeInteger(ownershipOmitted) || ownershipOmitted <= 0 ||
      ownershipOmitted > sourceRows || receipt.omitted !== ownershipOmitted ||
      ownershipHistoryUpserted !== sourceRows - ownershipOmitted) return null;
  const diagnostics = receipt.ownershipDiagnostics as Record<string, unknown> | null | undefined;
  const shapes = diagnostics?.shapeCounts as Record<string, unknown> | null | undefined;
  const sheet = receipt.sheetExport as Record<string, unknown> | null | undefined;
  if (diagnostics?.observed !== ownershipHistoryUpserted || diagnostics?.unavailable !== ownershipOmitted ||
      shapes?.absent !== ownershipOmitted || shapes.invalid !== 0 || shapes.unrecognized !== 0 ||
      sheet?.attempted !== false || sheet.succeeded !== false || sheet.reason !== "incomplete_player_receipt") return null;

  const observed = sourceRows - ownershipOmitted;
  const count = (n: number) => n.toLocaleString("en-US");
  return `Player profiles refreshed (${count(sourceRows)}/${count(sourceRows)}). Yahoo ownership: ${count(observed)}/${count(sourceRows)} (${(100 * observed / sourceRows).toFixed(1)}%). Sheet not exported because ownership coverage was incomplete.`;
}

function incompleteYahooReceiptWarning(row: AuditRow): string | null {
  const ownershipOnly = yahooOwnershipOnlyWarning(row);
  if (ownershipOnly) return ownershipOnly;
  const response = row.parsed.response;
  if (row.status !== "success" || row.parsed.routePath !== "/api/v1/db/update-yahoo-players" ||
      !response || typeof response !== "object" || Array.isArray(response)) return null;
  const receipt = response as Record<string, unknown>;
  if (receipt.status !== "partial" && receipt.completeSnapshot !== false) return null;
  const notes = ["Yahoo coverage is partial; complete snapshot unverified."];
  if (typeof receipt.sourceRows === "number" && typeof receipt.succeeded === "number") {
    notes.push(`${receipt.succeeded}/${receipt.sourceRows} player rows succeeded.`);
  }
  if (typeof receipt.ownershipOmitted === "number") notes.push(`${receipt.ownershipOmitted} ownership rows omitted.`);
  if (typeof receipt.ownershipHistoryUpserted === "number") notes.push(`${receipt.ownershipHistoryUpserted} ownership history rows written.`);
  const sheetExport = receipt.sheetExport;
  if (sheetExport && typeof sheetExport === "object" && !Array.isArray(sheetExport)) {
    const exportReceipt = sheetExport as Record<string, unknown>;
    if (exportReceipt.attempted === false) {
      const reason = typeof exportReceipt.reason === "string" ? sanitizeErrorMessage(exportReceipt.reason, 120) : null;
      notes.push(`Sheet export was not attempted${reason ? ` (${reason})` : ""}.`);
    }
  }
  return notes.join(" ");
}

function isRollingForge207({ parsed, jobName }: Pick<AuditRow, "parsed" | "jobName">): boolean {
  return parsed.statusCode === 207 && (parsed.routePath === ROLLING_FORGE_ROUTE ||
    (!parsed.routePath && jobName === "run-rolling-forge-pipeline"));
}

const ROLLING_PLAYER_ROUTE = "/api/v1/db/update-rolling-player-averages";

/** The rolling player route's daily-window cursor: in the intact receipt, or in the structured outcome withCronJobAudit keeps for a cut preview. */
function rollingPlayerCursor({ parsed }: Pick<AuditRow, "parsed">) {
  if (parsed.routePath !== ROLLING_PLAYER_ROUTE) return null;
  const receipt = parsed.responseOutcome ?? (parsed.response && typeof parsed.response === "object" && !Array.isArray(parsed.response)
    ? parsed.response as Record<string, unknown> : null);
  const cursor = receipt?.resumeCursor;
  if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) return null;
  const { v, windowStartDate, windowEndDate, strengths, status } = cursor as Record<string, unknown>;
  if (v !== 1 || typeof windowStartDate !== "string" || typeof windowEndDate !== "string" || typeof strengths !== "string") return null;
  return { window: JSON.stringify([windowStartDate, windowEndDate, strengths]), windowStartDate, windowEndDate, status };
}

/** Without a cursor, a rolling call continues only the same requested dates (a pipeline's explicit-date call is another run). */
function rollingPlayerScope({ parsed }: Pick<AuditRow, "parsed">): string {
  const query = new URLSearchParams((parsed.route ?? "").split("?")[1] ?? "");
  return JSON.stringify([query.get("startDate"), query.get("endDate")]);
}

/** A writer-classified budget stop: continued, HTTP 207 and a partial cursor in the structured outcome. */
function isRollingPlayerBudgetStop(row: Pick<AuditRow, "continued" | "parsed">): boolean {
  return row.continued && row.parsed.statusCode === 207 && rollingPlayerCursor(row)?.status === "partial";
}

const isCatchupRow = (row: Pick<AuditRow, "jobName" | "parsed">) =>
  isRollingCatchup({ jobName: row.jobName, routePath: row.parsed.routePath });

function catchupTelemetry(row: AuditRow): Record<string, unknown> | null {
  const response = row.parsed.response;
  return !row.parsed.responseIncomplete && response && typeof response === "object" && !Array.isArray(response)
    ? response as Record<string, unknown> : null;
}

function incompleteAuditResponseWarning(row: AuditRow): string | null {
  if (classifyIntentionalSkip(row) === "skipped") return null;
  // The structured outcome carries the continuation; the cut preview is not needed to classify it.
  if (isRollingPlayerBudgetStop(row)) return null;
  if (isRollingForge207(row)) {
    if (row.continued) return null;
    if (row.status === "failure" && row.parsed.responseIncomplete) {
      return "The audit recorded a failure. The incomplete preview cannot verify durable output.";
    }
    if (row.status === "unknown" && !row.parsed.responseIncomplete) {
      return "HTTP 207 alone cannot confirm completion or durable output.";
    }
  }
  return row.parsed.responseIncomplete && !hasOnlyCutPreview(row) ? "Audit response is truncated or malformed; operation outcome and durable output are unverified." : null;
}

const hasOnlyCutPreview = (row: AuditRow) => row.status === "success" && isCleanSuccessWithCutPreview(row.parsed.routePath, row.details);

/** Only explicit receipts establish a skip; zero output and missing data do not. */
function classifyIntentionalSkip(row: Pick<AuditRow, "continued" | "status" | "parsed">): "skipped" | "failure" | null {
  if (row.status === "failure") return "failure";
  if (row.continued) return null;
  const response = row.parsed.response;
  const receipt = response && typeof response === "object" && !Array.isArray(response)
    ? response as Record<string, unknown> : row.parsed.responseOutcome;
  const explicit = receipt?.skipped === true || receipt?.outcome === "skipped";
  if (row.status !== "skipped" && (!explicit || receipt?.reason === "nhl_off_season")) return null;
  const errors = receipt?.errors;
  const errorCount = Array.isArray(errors) ? errors.length
    : errors && typeof errors === "object" ? toFiniteNumber((errors as Record<string, unknown>).count) : null;
  if (receipt?.success === false || normalizeStatus(receipt?.status) === "failure" ||
      (typeof receipt?.error === "string" && receipt.error.trim()) || row.parsed.error ||
      (row.parsed.statusCode != null && (row.parsed.statusCode >= 400 || row.parsed.statusCode === 207)) ||
      (row.parsed.failedRows ?? 0) > 0 || (row.parsed.failedOperations ?? 0) > 0 ||
      (toFiniteNumber(receipt?.failedRequests) ?? 0) > 0 || (errorCount ?? 0) > 0) return "failure";
  // A legacy success needs an intact receipt (or the bounded structured outcome).
  if (row.status !== "skipped" && row.parsed.responseIncomplete && !row.parsed.responseOutcome) return null;
  return "skipped";
}

function classifyAuditStatus(row: AuditRow): ReportStatus {
  // Missing provider ownership is a coverage warning, not a complete snapshot.
  if (yahooOwnershipOnlyWarning(row)) return "unknown";
  // The rosters are proven saved; only the player sync that follows them was skipped.
  if (row.status === "failure" && rosterSyncRefusal(row.parsed)?.rostersProven) return "unknown";
  // A known failure must survive skipped/partial/malformed response evidence.
  if (row.status === "failure") return row.parsed.statusCode === 410 &&
    isQuarantinedLegacyRoute(row.parsed.routePath) ? "disabled" : "failure";
  const skipStatus = classifyIntentionalSkip(row);
  if (skipStatus) return skipStatus;
  if (incompleteAuditResponseWarning(row) || skippedOperationWarning(row) || incompleteYahooReceiptWarning(row) || row.expectedWorkWarning) return "unknown";
  return row.status;
}

function classifyCronStatus(row: RunRow): ReportStatus {
  const message = row.returnMessage ?? "";
  return isQuarantinedLegacyRoute(row.routePath) &&
    /\b410\b|legacy[ -]+.*disabled|disabled.*legacy|gone/i.test(message)
    ? "disabled"
    : row.method !== "SQL" && row.status === "success" ? "unknown" : row.status;
}

function getQueryString(req: NextApiRequest, key: string): string | null {
  const value = req.query?.[key];
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === "string" ? value : null;
}

function parseBooleanQueryFlag(value: string | null): boolean {
  if (!value) return false;
  return ["1", "true", "yes"].includes(value.trim().toLowerCase());
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function truncateText(value: string, maxLen = 180): string {
  return value.length <= maxLen ? value : `${value.slice(0, maxLen - 1)}…`;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function sanitizeErrorMessage(value: unknown, maxLen = 240): string | null {
  if (value == null) return null;

  const raw = String(value).trim();
  if (!raw) return null;

  const normalized = normalizeWhitespace(raw);
  const isHtmlDocument =
    /<!doctype html/i.test(normalized) ||
    /<html[\s>]/i.test(normalized) ||
    /<head[\s>]/i.test(normalized) ||
    /<body[\s>]/i.test(normalized);

  if (!isHtmlDocument) {
    return truncateText(normalized, maxLen);
  }

  const title = raw.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() ?? null;
  const cloudflareCode =
    raw.match(/Error code\s*<\/span>\s*<span[^>]*>\s*(\d{3})/i)?.[1] ?? null;
  const titleCode =
    title?.match(/\|\s*(\d{3})\s*:\s*([^|]+)/)?.[1]?.trim() ?? null;
  const titleReason =
    title?.match(/\|\s*\d{3}\s*:\s*([^|]+)/)?.[1]?.trim() ?? null;
  const headingReason =
    raw
      .match(/<span class="inline-block">\s*([^<]+)\s*<\/span>/i)?.[1]
      ?.trim() ?? null;
  const host = title?.split("|")[0]?.trim() ?? null;
  const provider = /cloudflare/i.test(raw) ? "Cloudflare" : "upstream proxy";
  const code = cloudflareCode ?? titleCode;
  const reason = titleReason ?? headingReason ?? "HTML error response";

  return truncateText(
    [provider, code ? `${code}` : null, reason, host ? `from ${host}` : null]
      .filter((part): part is string => Boolean(part))
      .join(" "),
    maxLen
  );
}

function safeStringify(value: unknown, maxLen = 180): string | null {
  try {
    return truncateText(JSON.stringify(value), maxLen);
  } catch {
    return null;
  }
}

function parseJsonMaybe(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function extractPrimaryMessage(value: unknown, depth = 0): string | null {
  if (depth > 6) return null;
  if (typeof value === "string" && value.trim()) {
    const raw = value.trim();
    if (/^\{\s*"/.test(raw) || /^\[\s*(?:\{|"|\[)/.test(raw)) {
      const parsed = parseJsonMaybe(raw);
      if (typeof parsed !== "string") return extractPrimaryMessage(parsed, depth + 1);
      const state = raw.match(/"termination"\s*:\s*\{\s*"state"\s*:\s*"([a-z_]+)"/)?.[1];
      return `${state ? `Reported termination: ${state.replace(/_/g, " ")}. ` : ""}Audit response is truncated or malformed; root cause unavailable. Inspect execution logs.`;
    }
    return sanitizeErrorMessage(raw, 300);
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 10)) {
      const nested = extractPrimaryMessage(item, depth + 1);
      if (nested) return nested;
    }
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  // Prefer concrete failure containers over generic summaries. Do not scan
  // declarative pipeline/dependency metadata or successful stage messages.
  for (const key of ["error", "err", "cause", "errors", "failures", "failedRows", "failed_rows", "blockedReasons"]) {
    const nested = extractPrimaryMessage(obj[key], depth + 1);
    if (nested) return nested;
  }
  for (const key of ["results", "stages"]) {
    if (!Array.isArray(obj[key])) continue;
    for (const stage of obj[key].slice(0, 20)) {
      if (!stage || typeof stage !== "object") continue;
      if (stage.success !== false && !["failure", "failed", "blocked"].includes(stage.status) && !stage.error) continue;
      const nested = extractPrimaryMessage(stage, depth + 1);
      if (nested) return nested;
    }
  }
  for (const key of ["message", "reason", "detail", "details", "return_message", "returnMessage", "statusText", "response", "result", "preflight"]) {
    const nested = extractPrimaryMessage(obj[key], depth + 1);
    if (nested) return nested;
  }
  return null;
}

function extractDetailsMessage(details: unknown): string | null {
  const parsed = parseJsonMaybe(details);
  if (!parsed || typeof parsed !== "object") {
    return extractPrimaryMessage(parsed);
  }

  const obj = parsed as Record<string, unknown>;
  const fromResponse = extractPrimaryMessage(parseJsonMaybe(obj.response));
  return (
    extractPrimaryMessage(obj.error) ??
    extractPrimaryMessage(obj.message) ??
    fromResponse ??
    null
  );
}

function getDirectNumericField(
  value: unknown,
  keys: readonly string[]
): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  for (const key of keys) {
    const numeric = toFiniteNumber(obj[key]);
    if (numeric != null) return numeric;
  }
  return null;
}

function collectFailureEntries(value: unknown, limit = 10): unknown[] {
  const out: unknown[] = [];
  const failureKeys = new Set([
    "errors",
    "failures",
    "failedRows",
    "failed_rows",
    "rowFailures",
    "invalidRows",
    "invalid_rows",
  ]);

  const visit = (current: unknown) => {
    if (out.length >= limit || current == null) return;

    if (Array.isArray(current)) {
      for (const item of current) {
        if (out.length >= limit) break;
        if (item && typeof item === "object") {
          visit(item);
        }
      }
      return;
    }

    if (typeof current !== "object") return;
    const obj = current as Record<string, unknown>;
    for (const [key, nested] of Object.entries(obj)) {
      if (out.length >= limit) break;
      if (failureKeys.has(key) && Array.isArray(nested)) {
        for (const entry of nested) {
          out.push(entry);
          if (out.length >= limit) break;
        }
        continue;
      }
      if (nested && typeof nested === "object") {
        visit(nested);
      }
    }
  };

  visit(value);
  return out;
}

function formatFailureSample(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) {
    return sanitizeErrorMessage(value, 180);
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value == null ? null : sanitizeErrorMessage(value, 180);
  }

  const obj = value as Record<string, unknown>;
  const parts: string[] = [];

  const addPart = (label: string, keys: string[]) => {
    for (const key of keys) {
      const raw = obj[key];
      if (raw == null) continue;
      const rendered = String(raw).trim();
      if (!rendered) continue;
      parts.push(`${label}: ${truncateText(rendered, 48)}`);
      return;
    }
  };

  addPart("gate", ["gate_key"]);
  addPart("date", ["date", "gameDate", "game_date", "date_scraped"]);
  addPart("player", ["playerId", "player_id"]);
  addPart("game", ["gameId", "game_id"]);
  addPart("team", ["teamId", "team_id"]);
  addPart("id", ["id"]);
  addPart("table", ["table", "tableName", "table_name"]);
  addPart("name", ["name", "fullName", "goalieFullName", "skaterFullName"]);
  addPart("url", ["url"]);

  const message = extractPrimaryMessage(obj);
  if (message && !parts.some((part) => part.includes(message))) {
    parts.push(message);
  }

  return parts.length > 0
    ? truncateText(parts.join(" | "), 200)
    : safeStringify(value, 200);
}

function countWarningEntries(response: unknown): number {
  if (!response || typeof response !== "object") return 0;

  if (Array.isArray(response)) {
    return response.reduce((acc, item) => acc + countWarningEntries(item), 0);
  }

  const obj = response as Record<string, unknown>;
  let total = 0;

  for (const [key, value] of Object.entries(obj)) {
    if (key === "warnings" || key === "dataQualityWarnings") {
      total += Array.isArray(value) ? value.length : 0;
      continue;
    }
    if (value && typeof value === "object") {
      total += countWarningEntries(value);
    }
  }

  return total;
}

function parseUrlPieces(rawUrl: string | null): {
  route: string | null;
  routePath: string | null;
} {
  if (!rawUrl) {
    return { route: null, routePath: null };
  }

  try {
    const parsed = new URL(rawUrl);
    return {
      route: `${parsed.pathname}${parsed.search}`,
      routePath: parsed.pathname,
    };
  } catch {
    return {
      route: rawUrl,
      routePath: rawUrl.split("?")[0] ?? rawUrl,
    };
  }
}

function inferTargetTable(
  routePath: string | null,
  jobName: string
): string | null {
  if (routePath && ROUTE_TARGET_TABLE_MAP[routePath]) {
    return ROUTE_TARGET_TABLE_MAP[routePath];
  }

  const normalizedJob = jobName.toLowerCase();
  if (normalizedJob.includes("matview")) return "materialized view";
  if (normalizedJob.includes("sustainability")) return "sustainability_*";
  if (normalizedJob.includes("projection")) return "projection_*";
  if (normalizedJob.includes("prediction")) return "game_prediction_*";
  if (normalizedJob.includes("nst")) return "nst_*";
  if (normalizedJob.includes("wgo")) return "wgo_*";
  if (normalizedJob.includes("yahoo")) return "yahoo_*";

  return null;
}

function parseAuditDetails(details: unknown, failedAudit = false): ParsedAuditDetails {
  const empty: ParsedAuditDetails = {
    responseIncomplete: false,
    timing: null,
    durationMs: null,
    statusCode: null,
    url: null,
    route: null,
    routePath: null,
    method: null,
    error: null,
    response: null,
    responseOutcome: null,
    responseMessage: null,
    goalieRowsProcessed: null,
    skaterRowsProcessed: null,
    skaterFreshnessFailureCount: 0,
    dataQualityWarningCount: 0,
    rowsUpserted: null,
    failedRows: null,
    failedOperations: null,
    failedRowSamples: [],
  };

  if (!details) return empty;

  const parsedDetails = parseJsonMaybe(details);
  if (!parsedDetails || typeof parsedDetails !== "object" || Array.isArray(parsedDetails)) {
    return {
      ...empty,
      responseIncomplete: true,
      error: extractPrimaryMessage(parsedDetails),
      responseMessage: extractPrimaryMessage(parsedDetails),
    };
  }

  const obj = parsedDetails as Record<string, unknown>;
  const response = parseJsonMaybe(obj.response);
  // Legacy plain-text responses remain execution receipts, never write proof.
  // JSON-shaped strings must parse structurally, including arrays/primitives.
  let malformedResponse = false;
  if (typeof obj.response === "string" && /^[{[\"]/.test(obj.response.trim())) {
    try { JSON.parse(obj.response); } catch { malformedResponse = true; }
  }
  // The bounded outcome can establish an explicit skip, never write metrics.
  // Use it only when the full response is unavailable.
  const missingResponse = response == null || malformedResponse;
  const outcome = missingResponse && obj.responseOutcome &&
    typeof obj.responseOutcome === "object" && !Array.isArray(obj.responseOutcome)
    ? obj.responseOutcome as Record<string, any> : null;
  const outcomeSamples = [
    ...(Array.isArray(outcome?.errors?.sample) ? outcome.errors.sample.slice(0, 3) : []),
    ...(Array.isArray(outcome?.preflight?.failedGates) ? outcome.preflight.failedGates.slice(0, 3) : []),
  ];
  const timing = extractAuditTimingRecord(parsedDetails);
  const { route, routePath } = parseUrlPieces(
    typeof obj.url === "string" ? obj.url : null
  );
  const goalieRowsProcessed = getDirectNumericField(response, [
    "goalieRowsProcessed",
  ]);
  const skaterRowsProcessed = getDirectNumericField(response, [
    "skaterRowsProcessed",
  ]);
  const skaterFreshnessFailureCount =
    getDirectNumericField(response, ["skaterFreshnessFailureCount"]) ?? 0;
  const fullResponseFailures = collectFailureEntries(response);
  const failedRowSamples = (fullResponseFailures.length ? fullResponseFailures : outcomeSamples)
    .map((entry) => formatFailureSample(entry))
    .filter((entry): entry is string => Boolean(entry))
    .slice(0, 3);
  const forge = routePath === ROLLING_FORGE_ROUTE ? rollingForgeReport(obj, response, outcome, failedAudit) : null;
  const incomplete = obj.responseTruncated === true || malformedResponse;
  const unknownCause = routePath === ROLLING_FORGE_ROUTE && obj.statusCode === 207 && incomplete && !forge
    ? "Audit response is truncated or malformed. The root cause is unavailable." : null;

  const metrics = readReportMetrics(response, routePath);

  return {
    responseIncomplete: incomplete,
    timing,
    durationMs: timing?.durationMs ?? toFiniteNumber(obj.durationMs),
    statusCode: toFiniteNumber(obj.statusCode),
    url: typeof obj.url === "string" ? obj.url : null,
    route,
    routePath,
    method: typeof obj.method === "string" ? obj.method.toUpperCase() : null,
    error: (forge?.failureStage ? forge.message : null) ?? extractPrimaryMessage(obj.error),
    response,
    responseOutcome: outcome,
    failureStage: forge?.failureStage,
    responseMessage: forge?.message ?? (outcome ? extractPrimaryMessage({ ...outcome, errors: outcomeSamples }) : null)
      ?? unknownCause ?? extractPrimaryMessage(response),
    goalieRowsProcessed,
    skaterRowsProcessed,
    skaterFreshnessFailureCount,
    dataQualityWarningCount: countWarningEntries(response),
    ...metrics,
    failedRowSamples,
  };
}

function parseRowsAffectedFromReturnMessage(
  returnMessage: string | null
): number | null {
  if (!returnMessage) return null;

  const toNumber = (value: string) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const msg = String(returnMessage);
  const insertMatch = msg.match(/INSERT\s+\d+\s+(\d+)/i);
  if (insertMatch?.[1]) return toNumber(insertMatch[1]);

  const updateMatch = msg.match(/UPDATE\s+(\d+)/i);
  if (updateMatch?.[1]) return toNumber(updateMatch[1]);

  const deleteMatch = msg.match(/DELETE\s+(\d+)/i);
  if (deleteMatch?.[1]) return toNumber(deleteMatch[1]);

  const selectMatch = msg.match(/SELECT\s+(\d+)/i);
  if (selectMatch?.[1]) return toNumber(selectMatch[1]);

  const copyMatch = msg.match(/COPY\s+(\d+)/i);
  if (copyMatch?.[1]) return toNumber(copyMatch[1]);

  const rowWordMatch = msg.match(/(\d+)\s+row(s)?\b/i);
  if (rowWordMatch?.[1]) return toNumber(rowWordMatch[1]);

  return null;
}

function forecastCommandRoute(command: unknown): string | null {
  if (typeof command !== "string") return null;
  const path = command.trim().match(/^select\s+fhfh_internal\.invoke_player_forecast_endpoint\s*\(\s*'([^']+)'\s*\)\s*;?$/i)?.[1];
  return path && FORECAST_PATHS.has(path.split("?")[0]) ? path : null;
}

function parseCronInvocation(sqlText: string | null, scheduledAt?: string | null): {
  method: ScheduleMethod;
  url: string | null;
  route: string | null;
  routePath: string | null;
} {
  if (!sqlText) {
    return { method: "UNKNOWN", url: null, route: null, routePath: null };
  }

  const forecastRoute = forecastCommandRoute(sqlText);
  if (forecastRoute) return { method: "POST", url: forecastRoute, ...parseUrlPieces(forecastRoute) };

  const blshRoute = sqlText.trim().match(/^select\s+fhfh_internal\.invoke_blsh_endpoint\(\s*'([^']+)'\s*\)\s*;?$/i)?.[1];
  if (blshRoute === BLSH_NATIVE_CAPTURE_ROUTE) {
    return { method: "POST", url: blshRoute, ...parseUrlPieces(blshRoute) };
  }

  const methodMatch = sqlText.match(/net\.http_(get|post)\s*\(/i);
  const method = methodMatch
    ? methodMatch[1].toUpperCase() === "POST"
      ? "POST"
      : "GET"
    : "SQL";

  const urlMatch = sqlText.match(/url\s*:?=\s*'([^']+)'/i);
  const url = (scheduledAt ? resolveScheduledHttpUrl(sqlText, scheduledAt) : null) ?? urlMatch?.[1] ?? null;
  const { route, routePath } = parseUrlPieces(url);

  return {
    method,
    url,
    route,
    routePath,
  };
}

function formatScheduleTime(cronExpression: string): string {
  const parts = cronExpression.trim().split(/\s+/);
  if (parts.length < 2) return cronExpression;

  const minute = Number(parts[0]);
  const hour = Number(parts[1]);
  if (!Number.isInteger(minute) || !Number.isInteger(hour)) {
    return cronExpression;
  }

  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} UTC`;
}

function expectedRunAtWithinWindow(
  cronExpression: string,
  since: Date,
  now: Date
): string | null {
  const parts = cronExpression.trim().split(/\s+/);
  if (parts.length < 2) return null;

  const minute = Number(parts[0]);
  const hour = Number(parts[1]);
  if (!Number.isInteger(minute) || !Number.isInteger(hour)) return null;

  const candidate = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      hour,
      minute,
      0,
      0
    )
  );

  if (candidate.getTime() > now.getTime()) {
    candidate.setUTCDate(candidate.getUTCDate() - 1);
  }

  return candidate.getTime() >= since.getTime() && recurringSlotMatches({ cronExpression } as ScheduledCronJob, candidate.getTime())
    ? candidate.toISOString()
    : null;
}

function parseScheduleJsonEntries(markdown: string): CronScheduleJsonEntry[] {
  const codeFenceMatch = markdown.match(/```json\s*([\s\S]*?)\s*```/i);
  if (!codeFenceMatch?.[1]) {
    return [];
  }

  try {
    const parsed = JSON.parse(codeFenceMatch[1]);
    return Array.isArray(parsed) ? (parsed as CronScheduleJsonEntry[]) : [];
  } catch {
    return [];
  }
}

async function loadScheduledCronJobs(
  since: Date,
  now: Date
): Promise<ScheduledCronJob[]> {
  const markdown = await readCronScheduleMarkdown();
  const activeMarkdown =
    markdown.split(/^# NEED TO ADD:?$/m)[0] ??
    markdown.split(/^# STATIC CRON SNIPPETS TO ADD$/m)[0] ??
    markdown;
  const normalized = activeMarkdown
    .split("\n")
    .map((line) => line.replace(/^\s*--\s?/, ""))
    .join("\n");

  const matches = Array.from(
    normalized.matchAll(
      /SELECT\s+cron\.schedule\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*([\s\S]*?)\);\s*/gi
    )
  );

  const sqlDefinitions = matches.map((match, index) => {
    const name = match[1]?.trim() ?? "";
    const cronExpression = match[2]?.trim() ?? "";
    const body = match[3]?.trim() ?? "";
    const scheduleTimeDisplay = formatScheduleTime(cronExpression);
    const expectedRunAt = expectedRunAtWithinWindow(cronExpression, since, now);
    const literalRoute = parseCronInvocation(body).route;
    const invocation = parseCronInvocation(body, expectedRunAt);
    const sqlText =
      invocation.method === "SQL"
        ? truncateText(body.replace(/\s+/g, " ").trim(), 180)
        : null;

    return {
      jobid: null,
      key: `${name}__${cronExpression}__${invocation.method}__${index}`,
      name,
      cronExpression,
      scheduleTimeDisplay,
      method: invocation.method,
      url: invocation.url,
      route: invocation.route,
      routePath: invocation.routePath,
      literalRoute,
      command: body,
      sqlText,
      expectedRunAt,
      sortOrder: index,
    };
  });

  const jsonJobs = parseScheduleJsonEntries(markdown)
    .filter((entry) => entry.active)
    .map((entry, index) => {
      const name = String(entry.jobname ?? "").trim();
      const cronExpression = String(entry.schedule ?? "").trim();
      const forecast = FORECAST_ROUTES.get(name);
      const entryRoute = typeof entry.route === "string" ? entry.route : null;
      const entryUrl = forecast ?? (typeof entry.url === "string" ? entry.url : entryRoute);
      const literalInvocation = parseUrlPieces(entryUrl);
      const entryMethod =
        entry.method === "GET" ||
        entry.method === "POST" ||
        entry.method === "SQL"
          ? entry.method
          : null;
      const definition =
        sqlDefinitions.find(
          (candidate) =>
            candidate.name === name &&
            candidate.cronExpression === cronExpression
        ) ??
        sqlDefinitions.find((candidate) => candidate.name === name) ??
        null;
      const expectedRunAt = expectedRunAtWithinWindow(cronExpression, since, now);
      // JSON stores the first SQL literal for dynamic date URLs. Only replace
      // that exact prefix using the matching definition, never a different
      // inventory operation or an arbitrary query observed on the route.
      const resolvedUrl = definition && definition.literalRoute === literalInvocation.route
        ? parseCronInvocation(definition.command, expectedRunAt).url ?? entryUrl : entryUrl;
      const entryInvocation = parseUrlPieces(resolvedUrl);

      return {
        jobid: entry.jobid ?? null,
        key: definition?.key ?? `${name}__${cronExpression}__json__${index}`,
        name,
        cronExpression,
        scheduleTimeDisplay: formatScheduleTime(cronExpression),
        method: forecast ? "POST" as const : entryMethod ?? definition?.method ?? "UNKNOWN",
        url: resolvedUrl ?? definition?.url ?? null,
        route: entryInvocation.route ?? definition?.route ?? null,
        routePath: entryInvocation.routePath ?? definition?.routePath ?? null,
        sqlText: forecast ? entry.command ?? null : definition?.sqlText ?? null,
        expectedRunAt,
        sortOrder: index,
      };
    })
    .filter((job) => job.name && job.cronExpression);

  const rawJobs = /```json\s*/i.test(markdown) ? jsonJobs : sqlDefinitions;

  const dedupedJobs = rawJobs.filter((job, index, jobs) => {
    const signature = [
      job.name,
      job.cronExpression,
      job.method,
      job.route ?? "",
      job.url ?? "",
      job.sqlText ?? "",
    ].join("::");
    return (
      index ===
      jobs.findIndex(
        (candidate) =>
          [
            candidate.name,
            candidate.cronExpression,
            candidate.method,
            candidate.route ?? "",
            candidate.url ?? "",
            candidate.sqlText ?? "",
          ].join("::") === signature
      )
    );
  });

  const duplicateCounts = dedupedJobs.reduce(
    (acc, job) => acc.set(job.name, (acc.get(job.name) ?? 0) + 1),
    new Map<string, number>()
  );

  return dedupedJobs.map((job) => {
    const displayName =
      (duplicateCounts.get(job.name) ?? 0) > 1
        ? `${job.name} [${job.method} ${job.scheduleTimeDisplay}]`
        : job.name;

    return {
      ...job,
      displayName,
      aliases: Array.from(
        new Set(
          [
            job.name,
            job.route,
            job.routePath,
            job.url,
            ...(SCHEDULE_ALIAS_MAP[job.name] ?? []),
          ].filter((value): value is string => Boolean(value))
        )
      ),
    };
  });
}

function isBlshNativeCaptureSlot(job: ScheduledCronJob): boolean {
  return (job.jobid === 404 || job.jobid === 405) && job.method === "POST" && job.route === BLSH_NATIVE_CAPTURE_ROUTE;
}

function candidateMatchesSchedule(
  job: ScheduledCronJob,
  candidate: {
    jobid?: number | null;
    jobName: string;
    time: string;
    method: string | null;
    route: string | null;
    routePath: string | null;
  }
): boolean {
  // Only scheduler rows carry the registration ID. Keep the normal time bounds
  // for them, including late failures. Route audits cannot fill forecast slots.
  const forecast = FORECAST_ROUTES.has(job.name);
  if (forecast && (job.jobid == null || candidate.jobid !== job.jobid || candidate.jobName !== job.name)) return false;
  if (isBlshNativeCaptureSlot(job)) {
    // The shared route audit carries neither scheduler job ID. Match only a
    // scheduler receipt from the configured UTC minute for this job ID.
    if (candidate.jobid !== job.jobid || candidate.method !== "POST" ||
      candidate.route !== BLSH_NATIVE_CAPTURE_ROUTE || !job.expectedRunAt) return false;
    const delayMs = Date.parse(candidate.time) - Date.parse(job.expectedRunAt);
    return delayMs >= 0 && delayMs < 60_000;
  }

  const aliases = new Set(
    [candidate.jobName, candidate.route, candidate.routePath].filter(
      (value): value is string => Boolean(value)
    )
  );

  const aliasMatch = job.aliases.some((alias) => aliases.has(alias));
  if (!aliasMatch && !(candidate.jobid != null && candidate.jobid === job.jobid)) return false;

  // Query parameters identify operations sharing a path (forecast horizons,
  // recurring count-limited lines versus the daily all operation).
  // An exact pg_cron jobid identifies the job even if the inventory route has
  // drifted from the live command's query string.
  const sameJobId = candidate.jobid != null && candidate.jobid === job.jobid;
  if (!sameJobId && job.route && candidate.route && job.routePath === candidate.routePath &&
      canonicalRoute(job.route) !== canonicalRoute(candidate.route)) return false;

  const candidateMethod = candidate.method?.toUpperCase() ?? null;
  if (
    !forecast && job.method !== "SQL" &&
    candidateMethod &&
    candidateMethod !== "UNKNOWN" &&
    candidateMethod !== job.method &&
    // A legacy GET scheduler may be converted to POST by an audited route
    // wrapper. Preserve that one-way compatibility, but never let a GET
    // probe replace a scheduled POST writer result.
    !(job.method === "GET" && candidateMethod === "POST")
  ) {
    // A direct probe can reuse the scheduled job name while using a
    // different method (for example, an unauthorized GET against a POST
    // writer). The method contract remains authoritative even when the name
    // matches exactly; otherwise the probe would replace the real scheduled
    // result in the daily report.
    return false;
  }

  if (!job.expectedRunAt) return true;
  const candidateTime = Date.parse(candidate.time);
  const expectedTime = Date.parse(job.expectedRunAt);
  if (!Number.isFinite(candidateTime) || !Number.isFinite(expectedTime)) {
    return false;
  }

  return Math.abs(candidateTime - expectedTime) <= MATCH_WINDOW_MS;
}

function canonicalRoute(route: string): string {
  const url = new URL(route, "https://report.invalid");
  url.searchParams.sort();
  return `${url.pathname}${url.search}`;
}

function cronTimeFieldMatches(expression: string, value: number): boolean {
  return expression.split(",").some((part) => {
    const [range, stepText] = part.split("/");
    const step = stepText ? Number(stepText) : 1;
    const [start, end] = range === "*" ? [0, Infinity] : range.split("-").map(Number);
    return step > 0 && value >= start && value <= (end ?? start) && (value - start) % step === 0;
  });
}

function recurringSlotMatches(job: ScheduledCronJob, slot: number): boolean {
  const [minutes, hours, monthDay = "*", month = "*", weekDay = "*"] = job.cronExpression.split(/\s+/);
  const date = new Date(slot);
  const dayMatches = cronTimeFieldMatches(monthDay, date.getUTCDate());
  const weekMatches = cronTimeFieldMatches(weekDay, date.getUTCDay()) ||
    (date.getUTCDay() === 0 && cronTimeFieldMatches(weekDay, 7));
  const calendarMatches = monthDay === "*" || weekDay === "*" ? dayMatches && weekMatches : dayMatches || weekMatches;
  return cronTimeFieldMatches(minutes, date.getUTCMinutes()) && cronTimeFieldMatches(hours, date.getUTCHours()) &&
    cronTimeFieldMatches(month, date.getUTCMonth() + 1) && calendarMatches;
}

/** The function limit vercel.json sets for a Pages API route. */
function vercelMaxDurationMs(routePath: string): number {
  const limits: Record<string, { maxDuration: number }> = vercelConfiguration.functions;
  return (limits[`pages${routePath}.ts`] ?? limits["pages/api/**/*.ts"]!).maxDuration * 1000;
}

function latestRequiredRecurringSlot(job: ScheduledCronJob, since: Date, until: Date): string | null {
  // Slots have five minutes for route completion/audit insertion before they
  // become required observations. Historical successes cannot fill later slots.
  for (let slot = Math.floor((until.getTime() - RECURRING_SLOT_GRACE_MS) / 60_000) * 60_000;
       slot >= since.getTime(); slot -= 60_000) {
    if (recurringSlotMatches(job, slot)) return new Date(slot).toISOString();
  }
  return null;
}

function closestRecurringSlot(job: ScheduledCronJob, time: string, since: Date, until: Date, requireUnique = false): string | null {
  const timeMs = Date.parse(time);
  let closest: number | null = null;
  let tied = false;
  for (let minute = Math.ceil((timeMs - MATCH_WINDOW_MS) / 60_000); minute <= Math.floor((timeMs + MATCH_WINDOW_MS) / 60_000); minute++) {
    const slot = minute * 60_000;
    if (slot < since.getTime() || slot > until.getTime()) continue;
    if (!recurringSlotMatches(job, slot)) continue;
    if (closest == null || Math.abs(slot - timeMs) < Math.abs(closest - timeMs)) {
      closest = slot;
      tied = false;
    } else if (Math.abs(slot - timeMs) === Math.abs(closest - timeMs)) {
      tied = true;
    }
  }
  return closest == null || (requireUnique && tied) ? null : new Date(closest).toISOString();
}

function assignObservations(jobs: ScheduledCronJob[], rows: Array<{
  id: string; jobid?: number | null; jobName: string; time: string;
  method: string | null; route: string | null; routePath: string | null;
}>, since: Date, until: Date): Map<string, string> {
  const assignments = new Map<string, string>();
  const edges = rows.flatMap((row) => {
    const knownOwner = jobs.some((job) => job.name === row.jobName ||
      (row.jobid != null && job.jobid === row.jobid));
    return jobs.filter((job) => {
      if (row.jobid != null && job.jobid != null && row.jobid !== job.jobid) return false;
      if (knownOwner && job.name !== row.jobName && !(row.jobid != null && job.jobid === row.jobid)) return false;
      return candidateMatchesSchedule(job, row);
    }).flatMap((job) => {
      const slot = job.expectedRunAt ?? closestRecurringSlot(job, row.time, since, until);
      if (!slot) return [];
      return [{
        row, job, slot,
        rank: row.jobid != null && job.jobid === row.jobid ? 0
          : job.name === row.jobName ? 1
            : job.route && row.route && canonicalRoute(job.route) === canonicalRoute(row.route) ? 2 : 3,
        distance: Math.abs(Date.parse(row.time) - Date.parse(slot)),
      }];
    });
  }).sort((a, b) => a.rank - b.rank || a.distance - b.distance ||
    a.slot.localeCompare(b.slot) || a.job.key.localeCompare(b.job.key) || a.row.id.localeCompare(b.row.id));
  const occupiedSlots = new Set<string>();
  for (const edge of edges) {
    const slotKey = `${edge.job.key}:${edge.slot}`;
    // Retain competing forecast attempts in their own slot. A second run
    // prevents queue credit, and its failure must remain visible.
    if (assignments.has(edge.row.id) || (occupiedSlots.has(slotKey) && !FORECAST_ROUTES.has(edge.job.name))) continue;
    assignments.set(edge.row.id, edge.job.key);
    occupiedSlots.add(slotKey);
  }
  return assignments;
}

function forecastDispatchStatus(
  job: ScheduledCronJob, current: RunRow[], slot: string | null, complete: boolean, since: Date, now: Date
): DispatchStatus {
  if (current.some((row) => row.status === "failure")) return "failed";
  if (!complete || !slot || current.length !== 1) return "unknown";
  const [row] = current;
  const expected = FORECAST_ROUTES.get(job.name);
  // scheduled_time is the actual start. Do not credit an early, equidistant,
  // or competing observation, even if it matched for failure reporting.
  if (!expected || !Number.isSafeInteger(job.jobid) || (job.jobid ?? 0) <= 0 ||
      !Number.isSafeInteger(row.runid) || (row.runid ?? 0) <= 0 || row.status !== "success" ||
      !/^1 row$/i.test(row.returnMessage?.trim() ?? "") ||
      forecastCommandRoute(job.sqlText) !== expected || forecastCommandRoute(row.sqlText) !== expected ||
      Date.parse(row.time) < Date.parse(slot) ||
      (!job.expectedRunAt && closestRecurringSlot(job, row.time, since, now, true) !== slot)) return "unknown";
  return "queued";
}

function statusSortValue(status: ReportJobStatus): number {
  switch (status) {
    case "failure":
      return 0;
    case "missing":
      return 1;
    case "unknown":
      return 2;
    case "disabled":
      return 3;
    default:
      return 4;
  }
}

function auditTimingProvenance(parsed: ParsedAuditDetails): string {
  if (!parsed.timing) return parsed.durationMs == null ? "Unknown; no execution timing receipt" : "Legacy audit duration; measurement scope unverified";
  switch (parsed.timing.source) {
    case "response": return "Handler-reported timing receipt";
    case "audit": return "Route audit timing receipt";
    case "sql_runner": return "SQL execution timing receipt";
    case "benchmark_runner": return "Benchmark timing observation";
    default: return "Timing receipt; measurement scope unverified";
  }
}

function cronTimingProvenance(row: RunRow): string {
  if (row.method === "SQL") return row.timing ? "SQL execution timing receipt" : "Unknown; no SQL execution timing receipt";
  return row.method === "UNKNOWN" ? "Unknown; invocation measurement scope unverified" : "HTTP submission only; route completion unverified";
}

function buildRunDigestFromAudit(
  row: AuditRow,
  lastKnownSuccessDisplay: string | null = null
): RunDigest {
  const benchmarkAnnotations = getBenchmarkAnnotations(row.jobName);
  const optimizationDenotation = isNearRepositoryLimit(row.parsed.durationMs, repositoryExecutionLimitMs(row.parsed.routePath))
    ? SLOW_JOB_DENOTATION
    : null;
  const missingObservationWarnings =
    row.parsed.durationMs == null
      ? ["Observed audit run does not have reliable timing metadata yet."]
      : [];
  if (skippedOperationWarning(row)) missingObservationWarnings.push(skippedOperationWarning(row)!);
  if (incompleteAuditResponseWarning(row)) missingObservationWarnings.push(incompleteAuditResponseWarning(row)!);
  if (incompleteYahooReceiptWarning(row)) missingObservationWarnings.push(incompleteYahooReceiptWarning(row)!);
  if (row.expectedWorkWarning) missingObservationWarnings.push(row.expectedWorkWarning);

  return {
    key: row.id,
    label: row.parsed.route ?? row.jobName,
    jobName: row.jobName,
    status: classifyAuditStatus(row),
    runTime: row.time,
    runTimeDisplay: formatReportTime(row.time),
    method: row.parsed.method,
    route: row.parsed.route,
    routePath: row.parsed.routePath,
    targetTable: inferTargetTable(row.parsed.routePath, row.jobName),
    statusCode: row.parsed.statusCode,
    durationMs: row.parsed.durationMs,
    rowsUpserted: row.parsed.rowsUpserted,
    failureStage: row.parsed.failureStage,
    rowsAffected: row.rowsAffected,
    failedRows: row.parsed.failedRows,
    failedOperations: row.parsed.failedOperations,
    repositoryLimitMs: repositoryExecutionLimitMs(row.parsed.routePath),
    timingProvenance: auditTimingProvenance(row.parsed),
    runtimeBudgetMs: reportedRuntimeBudgetMs(row.parsed.response, row.parsed.routePath),
    observationKind: "extra",
    reason:
      row.parsed.error ??
      yahooOwnershipOnlyWarning(row) ??
      rosterSyncRefusal(row.parsed)?.note ??
      row.parsed.responseMessage ??
      row.detailsMessage ??
      null,
    lastKnownSuccessDisplay,
    failedRowSamples: row.parsed.failedRowSamples,
    optimizationDenotation,
    benchmarkAnnotations,
    missingObservationWarnings,
  };
}

// Supabase Edge Functions are invoked through pg_net and write no
// cron_job_audit row; their own health is reported separately.
function isEdgeFunctionRoute(routePath: string | null): boolean {
  return routePath?.startsWith("/functions/v1/") ?? false;
}

// pg_net's net.http_* returns one row (the queued request id), so pg_cron
// records "1 row". That proves the request was queued, not what it returned.
function describeCronReturnMessage(row: RunRow): string | null {
  const message = row.returnMessage ? sanitizeErrorMessage(row.returnMessage, 240) : null;
  if (!message || row.method === "SQL" || row.status !== "success" || !/^\d+ rows?$/i.test(message.trim())) return message;
  return isEdgeFunctionRoute(row.routePath)
    ? "pg_cron queued this Supabase Edge Function request; the function writes no cron_job_audit row, so its result is not in this report."
    : "pg_cron queued the HTTP request, but no cron_job_audit row from the route matched it, so the route's result is unknown.";
}

function buildRunDigestFromCron(
  row: RunRow,
  lastKnownSuccessDisplay: string | null = null
): RunDigest {
  const benchmarkAnnotations = getBenchmarkAnnotations(row.jobName);
  const optimizationDenotation = isNearRepositoryLimit(row.durationMs, repositoryExecutionLimitMs(row.routePath))
    ? SLOW_JOB_DENOTATION
    : null;
  const missingObservationWarnings =
    row.durationMs == null
      ? ["Observed cron run does not have reliable timing metadata yet."]
      : [];

  return {
    key: row.id,
    label: row.route ?? row.jobName,
    jobName: row.jobName,
    status: classifyCronStatus(row),
    runTime: row.time,
    runTimeDisplay: formatReportTime(row.time),
    method: row.method === "UNKNOWN" ? null : row.method,
    route: row.route,
    routePath: row.routePath,
    targetTable: inferTargetTable(row.routePath, row.jobName),
    statusCode: null,
    durationMs: row.durationMs,
    rowsUpserted: null,
    rowsAffected: row.rowsAffected,
    failedRows: null,
    failedOperations: null,
    repositoryLimitMs: repositoryExecutionLimitMs(row.routePath),
    timingProvenance: cronTimingProvenance(row),
    runtimeBudgetMs: null,
    observationKind: "extra",
    reason: describeCronReturnMessage(row),
    lastKnownSuccessDisplay,
    failedRowSamples: [],
    optimizationDenotation,
    benchmarkAnnotations,
    missingObservationWarnings,
  };
}

function auditSuccessKey(candidate: {
  jobName: string;
  method: string | null;
  routePath: string | null;
  route: string | null;
}): string {
  return `${candidate.method?.toUpperCase() ?? "UNKNOWN"}:${candidate.route ? `route:${canonicalRoute(candidate.route)}` : `name:${candidate.jobName}`}`;
}

function buildLastKnownSuccessMap(auditRows: AuditRow[], complete: boolean): Map<string, string> {
  const successes = auditRows
    .filter((row) => classifyAuditStatus(row) === "success")
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const result = new Map<string, string>();

  for (const row of successes) {
    const display = `${formatReportTime(row.time)}${complete ? "" : " (latest unverified; success-history lookup incomplete)"}`;
    const key = auditSuccessKey({ jobName: row.jobName, method: row.parsed.method, route: row.parsed.route, routePath: row.parsed.routePath });
    if (!result.has(key)) result.set(key, display);
  }

  return result;
}

/** The newest intentional skip per method and exact route. Display only: a skip is never a success. */
function buildLastNormalSkipMap(auditRows: AuditRow[]) {
  const result = new Map<string, { display: string; reason: string | null }>();
  for (const row of auditRows
    .filter((row) => classifyAuditStatus(row) === "skipped")
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))) {
    const key = auditSuccessKey({ jobName: row.jobName, method: row.parsed.method, route: row.parsed.route, routePath: row.parsed.routePath });
    if (result.has(key)) continue;
    const response = row.parsed.response as Record<string, unknown> | null;
    const reason = response && typeof response === "object" ? response.reason : row.parsed.responseOutcome?.reason;
    result.set(key, { display: formatReportTime(row.time),
      reason: typeof reason === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(reason) ? reason : null });
  }
  return result;
}

function findLastKnownSuccessDisplay(
  successMap: Map<string, string>,
  candidate: {
    jobName: string;
    method: string | null;
    route: string | null;
    routePath: string | null;
  }
): string | null {
  return successMap.get(auditSuccessKey(candidate)) ?? null;
}

function compactUnscheduledRuns(runs: RunDigest[]): RunDigest[] {
  const seen = new Set<string>();
  const alerts: RunDigest[] = [];

  const severity: Record<ReportStatus, number> = { failure: 0, disabled: 1, unknown: 2, skipped: 3, success: 4 };
  const ranked = [...runs].sort((a, b) => severity[a.status] - severity[b.status] ||
    Date.parse(b.runTime) - Date.parse(a.runTime) || a.key.localeCompare(b.key));
  for (const run of ranked) {
    if (run.status === "success") continue;
    // Keep distinct intentional Fantrax skip causes separate from failures and each other.
    // The email may collapse the exact access-pause receipt into its one plain line.
    const skipCause = run.routePath === FANTRAX_ROUTE && run.status === "skipped" ? `:skip:${run.reason ?? ""}` : "";
    const key = `${run.method ?? "UNKNOWN"}:${run.route ? canonicalRoute(run.route) : run.jobName}${skipCause}`;
    if (seen.has(key)) continue;
    seen.add(key);
    alerts.push(run);
    if (alerts.length >= MAX_UNSCHEDULED_ALERTS) break;
  }

  return alerts;
}

function collectMissingObservationWarnings(job: {
  jobName: string;
  routePath: string | null;
  schedulerOnly: boolean;
  lastStatus: ReportJobStatus;
  runsCount: number;
  auditRunsCount: number;
  method: ScheduleMethod;
  lastDurationMs: number | null;
  hasObservedSqlTiming: boolean;
  runDataAvailable: boolean;
  auditDataAvailable: boolean;
  latestRunTime: string | null;
  auditGapGraceStartedAt: string | null;
  observationTime: string;
}): string[] {
  if (job.schedulerOnly) {
    return job.lastStatus === "missing" ? ["No cron or audit observation matched this scheduled slot."] : [];
  }

  const warnings: string[] = [];
  const latestRunMs = job.latestRunTime ? Date.parse(job.latestRunTime) : null;
  const auditGapGraceMs = job.auditGapGraceStartedAt
    ? Date.parse(job.auditGapGraceStartedAt)
    : null;
  const awaitingPostGraceRun =
    latestRunMs != null &&
    auditGapGraceMs != null &&
    Number.isFinite(latestRunMs) &&
    Number.isFinite(auditGapGraceMs) &&
    latestRunMs < auditGapGraceMs;
  const observationMs = Date.parse(job.observationTime);
  const awaitingCurrentReportSelfAudit =
    job.jobName === "daily-cron-report" &&
    latestRunMs != null &&
    Number.isFinite(latestRunMs) &&
    Number.isFinite(observationMs) &&
    observationMs >= latestRunMs &&
    observationMs - latestRunMs <= SELF_AUDIT_WRITE_GRACE_MS;

  if (job.lastStatus === "missing") {
    warnings.push("No cron or audit observation matched this scheduled slot.");
    if (job.method !== "SQL" && !ownReceiptNote(job.routePath)) warnings.push(KILLED_AT_LIMIT_WARNING);
  }

  if (
    job.runsCount > 0 &&
    job.auditRunsCount === 0 &&
    job.method !== "SQL" &&
    job.auditDataAvailable &&
    !awaitingPostGraceRun &&
    !awaitingCurrentReportSelfAudit
  ) {
    const ownReceipt = ownReceiptNote(job.routePath);
    warnings.push(...(ownReceipt ? [ownReceipt] : [ROUTE_AUDIT_MISSING_WARNING, KILLED_AT_LIMIT_WARNING]));
  }

  if (job.lastStatus !== "missing" && job.lastDurationMs == null && !awaitingCurrentReportSelfAudit && !awaitingPostGraceRun) {
    const hasObservedRuns =
      job.runsCount > 0 || (job.method !== "SQL" && job.auditRunsCount > 0);
    if (hasObservedRuns) {
      warnings.push("Observed run does not have reliable timing metadata yet.");
    }
  }

  if (job.method === "SQL" && job.runsCount > 0 && !job.hasObservedSqlTiming) {
    warnings.push(
      "SQL observation is missing scheduled_time or end_time timing fields."
    );
  }

  if (job.method === "SQL" && !job.runDataAvailable) {
    warnings.push(
      "Cron run telemetry is unavailable for SQL schedule matching."
    );
  }

  if (
    job.method !== "SQL" &&
    (!job.runDataAvailable || !job.auditDataAvailable)
  ) {
    const unavailableSources = [
      !job.runDataAvailable ? "cron_job_report" : null,
      !job.auditDataAvailable ? "cron_job_audit" : null,
    ]
      .filter((source): source is string => Boolean(source))
      .join(" and ");
    warnings.push(`Telemetry source unavailable: ${unavailableSources}. Jobs that need it to confirm a run show as unknown.`);
  }

  return warnings;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  const now = new Date();
  const repositoryLimitMs = repositoryExecutionLimitMs("/api/v1/db/cron-report");
  const sourceBudgetMs = Math.max(0, (repositoryLimitMs ?? 0) -
    Object.values(REPORT_PHASE_RESERVES_MS).reduce((sum, reserve) => sum + reserve, 0));
  const sourceDeadlineAt = now.getTime() + sourceBudgetMs;
  const sourceOptions = { deadlineAt: sourceDeadlineAt, requestTimeoutMs: REPORT_REQUEST_TIMEOUT_MS, countMode: "per-pass" as const };
  const sinceDate = new Date(now.getTime() - REPORT_WINDOW_MS);
  const since = sinceDate.toISOString();
  // Read alongside the telemetry sources; a slow lookup degrades to "unknown",
  // which suppresses expected-work warnings rather than guessing.
  let seasonTimer: ReturnType<typeof setTimeout> | undefined;
  const seasonWindowPromise = Promise.race([
    loadNhlSeasonWindow(undefined, now),
    new Promise<NhlSeasonWindow>((resolve) => {
      seasonTimer = setTimeout(() => resolve({ state: "unknown", today: "", reason: "timeout" }), REPORT_REQUEST_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(seasonTimer));
  const until = now.toISOString();
  const emailRecipient = process.env.CRON_REPORT_EMAIL_RECIPIENT!;
  const previewMode = getQueryString(req, "preview") === "json";
  const dryRun =
    previewMode || parseBooleanQueryFlag(getQueryString(req, "dryRun"));
  // Independent of the cron telemetry, so read alongside it. Both readers turn missing tables (migration 20261106201221)
  // and failed reads into notes; neither throws. Only a real run stores the daily backlog snapshot.
  const pollerHealthPromise = readPollerHealth({ client: supabase, now, windowMs: REPORT_WINDOW_MS,
    deadlineAt: Math.min(sourceDeadlineAt, now.getTime() + REPORT_REQUEST_TIMEOUT_MS) });
  const tweetBacklogPromise = readTweetBacklog({ client: supabase, now, writeSnapshot: !dryRun });
  // Read-only and never throws: whether today's ET slate has a fresh FORGE run that readers serve (C1/H2 backstop).
  const forgeServingPromise = seasonWindowPromise.then((window) => window.state, () => "unknown" as const)
    .then((seasonState) => readForgeServingHealth({ client: supabase, now, seasonState,
      deadlineAt: Math.min(sourceDeadlineAt, Date.now() + REPORT_REQUEST_TIMEOUT_MS) }));

  let jobRunDetailsEmailResult: any = null;
  let auditEmailResult: any = null;
  const errors: string[] = [];

  // Start both core sources together so a slow run-history read cannot spend
  // the entire shared budget before route audit observations are attempted.
  const [runSource, auditSource] = await Promise.all([
    readReportSource<any>((from, to, signal, query) => supabase
    .from("cron_job_report")
    .select("jobid, runid, jobname, scheduled_time, status, return_message, end_time, sql_text", { count: query.count })
    .gte("scheduled_time", since).lte("scheduled_time", until)
    .order("scheduled_time", { ascending: true }).order("runid", { ascending: true })
    .range(from, to).abortSignal(signal),
    (row) => String(row.runid), REPORT_PAGE_SIZE, 40, sourceBudgetMs, sourceOptions),
    readReportSource<any>((from, to, signal, query) => supabase
    .from("cron_job_audit")
    .select("job_name, run_time, rows_affected, status, details", { count: query.count })
    .gte("run_time", since).lte("run_time", until)
    .order("run_time", { ascending: true }).order("job_name", { ascending: true })
    .order("status", { ascending: true }).order("rows_affected", { ascending: true })
    .order("details", { ascending: true }).range(from, to)
    .abortSignal(signal), reportRowIdentity, REPORT_PAGE_SIZE, 40, sourceBudgetMs, sourceOptions),
  ]);
  const runs = runSource.rows;
  const audits = auditSource.rows;
  const runErr = runSource.error;
  const auditErr = auditSource.error;
  for (const [name, source] of [["cron_job_report", runSource], ["cron_job_audit", auditSource]] as const) {
    if (!source.complete) errors.push(`Incomplete ${name}: ${describeSourceError(sanitizeErrorMessage(source.error)) ?? "Unknown source error"}. Read stopped after ${source.rows.length.toLocaleString("en-US")} rows; totals unknown.`);
  }

  let scheduledJobs: ScheduledCronJob[] = [];
  try {
    scheduledJobs = await loadScheduledCronJobs(sinceDate, now);
  } catch (error: any) {
    console.error("Error loading cron schedule:", error?.message ?? error);
    return res.status(500).json({
      success: false,
      code: "CRON_SCHEDULE_INVENTORY_UNAVAILABLE",
      message:
        "Cron schedule inventory is unavailable; report generation failed closed.",
    });
  }

  if (scheduledJobs.length === 0) {
    console.error("Cron schedule inventory contains zero active jobs.");
    return res.status(500).json({
      success: false,
      code: "CRON_SCHEDULE_INVENTORY_EMPTY",
      message:
        "Cron schedule inventory contains zero active jobs; report generation failed closed.",
    });
  }

  const notDueJobs = scheduledJobs.filter((job) =>
    !job.expectedRunAt && !latestRequiredRecurringSlot(job, sinceDate, now));
  scheduledJobs = scheduledJobs.filter((job) => !notDueJobs.includes(job));
  // Deployment activation is not established by a repository configuration file.
  // Expose every configured caller without adding it to the active pg_cron denominator.
  const seasonWindow = await seasonWindowPromise;
  const gameDataRoutes = new Set(audits.flatMap((row) => {
    if (cronClassificationFromAuditDetails(row.details) !== NHL_SEASONAL_GAME_DATA) return [];
    const route = parseAuditDetails(row.details).routePath;
    return route ? [route] : [];
  }));
  const toAuditRow = (row: any): AuditRow => {
    const status = normalizeStatus(row.status);
    const auditRow = {
      id: `audit:${reportRowIdentity(row)}`,
      jobName: String(row.job_name ?? ""),
      time: String(row.run_time ?? ""),
      rowsAffected: (row.rows_affected ?? null) as number | null,
      rawStatus: row.status,
      status,
      continued: String(row.status ?? "").trim().toLowerCase() === "continued",
      details: row.details,
      detailsMessage: extractDetailsMessage(row.details),
      parsed: parseAuditDetails(row.details, status === "failure"),
    };
    if (isRollingForge207(auditRow)) {
      // A multi-status receipt cannot establish parent success or aggregate child writes.
      auditRow.rowsAffected = null;
      auditRow.status = status === "failure" || auditRow.parsed.failureStage ? "failure" : "unknown";
      if (auditRow.status === "failure") auditRow.continued = false;
    }
    if (isRollingPlayerBudgetStop(auditRow)) {
      // Upserts reported before a budget stop are not a verified write.
      auditRow.rowsAffected = null;
      auditRow.parsed.rowsUpserted = null;
    }
    // A shadow tick counts the rows it would have written. It writes none.
    if (isCatchupRow(auditRow) && catchupTelemetry(auditRow as AuditRow)?.mode === "shadow") auditRow.rowsAffected = 0;
    // These handlers emit no trusted scheduler-to-application binding. Even
    // matching-looking IDs in audit details cannot certify a terminal result.
    if (FORECAST_ROUTES.has(auditRow.jobName) || FORECAST_PATHS.has(auditRow.parsed.routePath ?? "")) {
      auditRow.status = auditRow.status === "failure" || (auditRow.parsed.statusCode ?? 0) >= 400
        ? "failure" : "unknown";
      auditRow.rowsAffected = null;
      auditRow.parsed.rowsUpserted = null;
    }
    return { ...auditRow, expectedWorkWarning: expectedWorkWarning(auditRow, seasonWindow, gameDataRoutes) };
  };
  const auditRows = audits.map(toAuditRow);
  // Existing receipt feed only; no extra query to establish the two current
  // regular-season writers. A later failed/unknown/custom run removes proof.
  const currentSkaterReceipt = (path: string, exactRoute: string): AuditRow | null => {
    if (!auditSource.complete) return null;
    const latest = auditRows.filter(row => row.parsed.routePath === path)
      .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
    if (!latest || classifyAuditStatus(latest) !== "success" ||
      (latest.parsed.rowsUpserted ?? latest.rowsAffected ?? 0) <= 0 ||
      latest.parsed.responseIncomplete || !Number.isFinite(Date.parse(latest.time)) ||
      Date.parse(latest.time) > now.getTime() || latest.parsed.route !== exactRoute) return null;
    return latest;
  };
  const skaterAlarmsPromise = seasonWindow.state === "in_season"
    ? (() => {
        const daily = currentSkaterReceipt("/api/v1/db/update-wgo-skaters", "/api/v1/db/update-wgo-skaters?action=all");
        const totals = currentSkaterReceipt("/api/v1/db/update-wgo-totals", "/api/v1/db/update-wgo-totals?season=current");
        const dailyResponse = daily?.parsed.response as { datesProcessed?: unknown; failedDatesCount?: unknown } | null;
        const totalResponse = totals?.parsed.response as { season?: unknown; totalErrors?: unknown } | null;
        const processed = dailyResponse?.datesProcessed;
        const dailyCutoff = dailyResponse?.failedDatesCount === 0 && Array.isArray(processed) &&
          processed.length > 0 && processed.every(date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date))
          ? [...processed].sort().at(-1) ?? null : null;
        return readSkaterReportAlarms({
          seasonId: seasonWindow.seasonId, firstDate: seasonWindow.activeFrom,
          today: seasonWindow.today, nowIso: now.toISOString(), dailyCutoff,
          dailyReceipt: daily?.time ?? null,
          totalsReceipt: totalResponse?.totalErrors === 0 &&
            String(totalResponse.season) === String(seasonWindow.seasonId) ? totals?.time ?? null : null,
        }, sourceDeadlineAt);
      })()
    : Promise.resolve(unavailableSkaterAlarms());
  // Independent persisted coverage, not a claim about a writer's success or failure.
  const teamStatsWarningPromise = seasonWindow.state === "in_season" ? (async () => {
    try {
      const todayMs = Date.parse(`${seasonWindow.today}T00:00:00Z`);
      const yesterday = new Date(todayMs - 86_400_000).toISOString().slice(0, 10);
      if (yesterday < seasonWindow.activeFrom) return { warning: false, lines: ["No played dates in this season through yesterday."] };
      const coverage = await readTeamRepairCoverage(supabase, seasonWindow.seasonId,
        seasonWindow.activeFrom, yesterday, TEAM_REPAIR_TABLES, sourceDeadlineAt);
      if (coverage.days.some(day => TEAM_REPAIR_TABLES.some(table => typeof day.complete[table] !== "boolean")))
        throw new Error("Incomplete team coverage result");
      const alarms = await skaterAlarmsPromise;
      const unavailable = unavailableSkaterAlarms();
      // An unavailable additional cross-check must not erase the independent
      // existing four-table team report or its freeze. A present mismatching
      // calendar still marks only affected days unverified.
      const crossChecked = alarms.teamCalendar != null && alarms.gaps !== unavailable.gaps && alarms.totals !== unavailable.totals;
      const reconciled = crossChecked ? reconcileTeamReportCoverage(coverage, alarms.teamCalendar) : { days: coverage.days, unknownDates: [] };
      const days = reconciled.days;
      const lines: string[] = [];
      let warning = !crossChecked || reconciled.unknownDates.length > 0;
      if (reconciled.unknownDates.length) lines.push(`Unverified played team cohort: ${compactDates(reconciled.unknownDates)}.`);
      const age = (date: string) => (todayMs - Date.parse(`${date}T00:00:00Z`)) / 86_400_000;
      // Freeze comes from the team's own coverage reader, never the intersection
      // used for independent date-level report claims.
      const recentIncomplete = coverage.days.filter(day => day.complete.nst_team_all === false && age(day.date) >= 1 && age(day.date) <= 30);
      const recentUnknown = recentIncomplete.filter(day => day.unknown?.nst_team_all).length;
      const recentMissing = recentIncomplete.length - recentUnknown;
      const freezeLine = recentIncomplete.length > 10
        ? `nst_team_all frozen; ${recentMissing} missing played days${recentUnknown ? ` and ${recentUnknown} unknown played days` : ""} in the last 30 days; newest stored day ${coverage.newestStoredDate.nst_team_all ?? "none"}.`
        : null;
      if (!days.length) return { warning: true, lines: crossChecked
        ? [...lines, "No independently confirmed played team dates; coverage could not be checked.", ...(freezeLine ? [freezeLine] : [])]
        : ["No played dates reported by the existing team reader.", "NST team coverage: not cross-checked today."] };
      for (const table of TEAM_REPAIR_TABLES) {
        const newestComplete = days.findIndex(day => day.complete[table] === true);
        const behind = newestComplete < 0 ? days.length : newestComplete;
        const newest = newestComplete < 0 ? "none" : days[newestComplete]!.date;
        lines.push(`${table}: newest complete played day ${newest}; ${behind} played days behind.`);
        if (behind > 2) warning = true;
        const unknown = days.filter(day => day.unknown?.[table]);
        if (unknown.length) {
          warning = true;
          lines.push(`${table}: unknown stored coverage for ${unknown.map(day => day.date).join(", ")}.`);
        }
        const recentHoles = days.filter(day => !day.unknown?.[table] && day.complete[table] === false && age(day.date) >= 1 && age(day.date) <= 14);
        if (recentHoles.length) {
          warning = true;
          lines.push(`${table}: known incomplete recent played dates: ${compactDates(recentHoles.map(day => day.date))}.`);
        }
        const holes = days.filter(day => !day.unknown?.[table] && day.complete[table] === false && age(day.date) >= 15);
        if (holes.length) {
          warning = true;
          const dates = holes.map(day => day.date);
          let description = dates.join(", ");
          if (dates.length > 5) {
            // Compress only adjacent calendar dates actually known missing; never include a free, complete or unknown day.
            const ranges: { start: string; end: string }[] = [];
            for (const date of dates.slice().sort()) {
              const previous = ranges[ranges.length - 1];
              if (previous && Date.parse(date + "T00:00:00Z") - Date.parse(previous.end + "T00:00:00Z") === 86_400_000) {
                previous.end = date;
              } else {
                ranges.push({ start: date, end: date });
              }
            }
            description = `${dates.length} days: ${ranges.map(({ start, end }) => start === end ? start : `${start} to ${end}`).join(", ")}`;
          }
          lines.push(table === "nst_team_all"
            ? `${table}: older repair frozen on purpose, fill only with the study owner's conditions and TJ's yes; missing dates: ${description}.`
            : `${table}: manual fill needed for ${description}.`);
        }
        if (table === "nst_team_all" && freezeLine) {
          warning = true;
          lines.push(freezeLine);
        }
      }
      if (!crossChecked) lines.push("NST team coverage: not cross-checked today.");
      return { warning, lines };
    } catch {
      return { warning: true, lines: ["NST team coverage could not be checked."] };
    }
  })() : Promise.resolve(seasonWindow.state === "unknown"
    ? { warning: true, lines: ["NST team coverage could not be checked."] } : undefined);
  const catchupDays = assessCatchupDays(auditRows.filter(isCatchupRow).map((row) => {
    const status = classifyAuditStatus(row);
    return { time: row.time, outcome: row.continued ? "continued" as const : status === "disabled" ? "unknown" as const : status, telemetry: catchupTelemetry(row) };
  }), now);
  // Coverage is independent of writer audit success (or a missing audit).
  const goalieFreshnessPromise = readGoalieFreshness({ client: supabase, now,
    season: seasonWindow, sourceDeadlineAt,
    writerAuditPresent: auditRows.some(row => row.parsed.routePath === "/api/v1/db/update-nst-goalies") });
  const configuredVercelSchedules = Array.from(new Map(vercelConfiguration.crons.map((entry) => {
    const route = canonicalRoute(entry.path);
    const schedule = entry.schedule.trim().replace(/\s+/g, " ");
    const observations = auditRows.filter((row) => row.parsed.route &&
      canonicalRoute(row.parsed.route) === route && row.parsed.method === "GET")
      .sort((left, right) => Date.parse(right.time) - Date.parse(left.time));
    const latest = observations[0];
    const routePath = route.split("?")[0]!;
    const evidence = vercelRunEvidence({ routePath, schedule, maxDurationMs: vercelMaxDurationMs(routePath),
      since: sinceDate, now, receiptsComplete: auditSource.complete,
      isSlot: (cronExpression, slot) => recurringSlotMatches({ cronExpression } as ScheduledCronJob, slot),
      receipts: observations.map((row) => ({ startedAt: row.parsed.timing?.startedAt ?? row.time,
        ...(route === FANTRAX_ROUTE ? { receiptKey: row.id } : {}),
        response: row.parsed.response && typeof row.parsed.response === "object" && !Array.isArray(row.parsed.response)
          ? row.parsed.response as Record<string, unknown> : row.parsed.responseOutcome })) });
    return [`${route}::${schedule}`, { route, schedule, activation: "unverified" as const, evidence,
      receiptCount: observations.length, latestReceiptStatus: latest ? classifyAuditStatus(latest) : "unknown",
      latestReceiptAt: latest?.time ?? null,
      ...(route === FANTRAX_ROUTE ? { latestReceiptKey: latest?.id ?? null } : {}), invocationSource: "manual-or-scheduled-unverified" }];
  })).values());

  // Historical receipts explain failures only; never add them to recent health,
  // write counts, schedule assignments, or the 24-hour telemetry denominator.
  const needsSuccessHistory = auditRows.some((row) => classifyAuditStatus(row) === "failure") ||
    runs.some((row) => normalizeStatus(row.status) === "failure");
  // Only failing jobs without a success in this window need the 30-day
  // lookback. Reading every success instead pulled ~270k mostly empty-poll
  // rows and never completed within its page budget.
  const windowSuccesses = buildLastKnownSuccessMap(auditRows, true);
  const failedRunsNeedingHistory = runs
    .filter((row) => normalizeStatus(row.status) === "failure")
    .map((row) => ({
      jobName: String(row.jobname ?? ""),
      ...parseCronInvocation((row.sql_text ?? null) as string | null),
    }))
    .filter((run) => !windowSuccesses.has(auditSuccessKey(run)));
  const successHistoryJobNames = Array.from(new Set([
    ...auditRows.filter((row) => classifyAuditStatus(row) === "failure" && !windowSuccesses.has(auditSuccessKey({
      jobName: row.jobName, method: row.parsed.method, route: row.parsed.route, routePath: row.parsed.routePath })))
      // The wrapper's default job name is the route path, so try both.
      .flatMap((row) => [row.jobName, row.parsed.routePath].filter((value): value is string => Boolean(value))),
    ...failedRunsNeedingHistory.flatMap((run) =>
      [run.jobName, run.routePath].filter((value): value is string => Boolean(value))),
    // Forecast receipts use one writer name across horizons. Give the existing
    // job names priority under the cap; auditSuccessKey still matches the exact GET and query.
    ...(failedRunsNeedingHistory.some((run) => run.method === "GET" &&
      run.routePath === "/api/v1/game-predictions/forecast") ? ["game-predictions-forecast"] : []),
  ]));
  const successHistoryJobsTruncated = successHistoryJobNames.length > SUCCESS_HISTORY_MAX_JOBS;
  successHistoryJobNames.length = Math.min(successHistoryJobNames.length, SUCCESS_HISTORY_MAX_JOBS);
  const successHistorySince = needsSuccessHistory
    ? new Date(now.getTime() - SUCCESS_HISTORY_WINDOW_MS).toISOString() : since;
  const successHistorySource = successHistoryJobNames.length > 0 ? await readReportSource<any>((from, to, signal, query) => supabase
    .from("cron_job_audit")
    .select("job_name, run_time, rows_affected, status, details", { count: query.count })
    .gte("run_time", successHistorySince).lte("run_time", since)
    .in("job_name", successHistoryJobNames)
    .in("status", ["success", "succeeded", "ok", "passed"])
    .order("run_time", { ascending: false }).order("job_name", { ascending: true })
    .order("status", { ascending: true }).order("rows_affected", { ascending: true })
    .order("details", { ascending: true }).range(from, to)
    .abortSignal(signal), reportRowIdentity, REPORT_PAGE_SIZE,
    SUCCESS_HISTORY_MAX_PAGES, SUCCESS_HISTORY_BUDGET_MS, sourceOptions) : null;
  const successHistory = {
    since: successHistorySince, until,
    complete: auditSource.complete && !successHistoryJobsTruncated && (successHistorySource?.complete ?? true),
    error: describeSourceError(sanitizeErrorMessage(successHistorySource?.error ?? auditSource.error)) ??
      (successHistoryJobsTruncated ? `Lookback limited to ${SUCCESS_HISTORY_MAX_JOBS} failing jobs` : null),
  };
  const lastKnownSuccessMap = buildLastKnownSuccessMap([
    ...auditRows, ...(successHistorySource?.rows ?? []).map(toAuditRow),
  ], successHistory.complete);
  // A failing job with no known success may normally skip. One page, newest first; if it fails, the cards just omit it.
  const skipHistoryJobNames = Array.from(new Set(auditRows
    .filter((row) => classifyAuditStatus(row) === "failure" && !lastKnownSuccessMap.has(auditSuccessKey({
      jobName: row.jobName, method: row.parsed.method, route: row.parsed.route, routePath: row.parsed.routePath })))
    .map((row) => row.jobName))).slice(0, SUCCESS_HISTORY_MAX_JOBS);
  const skipHistorySource = skipHistoryJobNames.length > 0 ? await readReportSource<any>((from, to, signal) => supabase
    .from("cron_job_audit")
    .select("job_name, run_time, rows_affected, status, details")
    .gte("run_time", successHistorySince).lte("run_time", since)
    .in("job_name", skipHistoryJobNames)
    .in("status", ["skipped"])
    .order("run_time", { ascending: false }).range(from, to)
    .abortSignal(signal), undefined, REPORT_PAGE_SIZE, 1, REPORT_REQUEST_TIMEOUT_MS, sourceOptions) : null;
  const lastNormalSkipMap = buildLastNormalSkipMap([
    ...auditRows, ...(skipHistorySource?.rows ?? []).map(toAuditRow),
  ]);
  const withLastNormalSkip = <T extends { status: string; lastKnownSuccessDisplay: string | null; jobName: string;
    method: string | null; route: string | null; routePath: string | null }>(run: T) => {
    const lastNormalSkip = run.status === "failure" && !run.lastKnownSuccessDisplay
      ? lastNormalSkipMap.get(auditSuccessKey(run)) : undefined;
    return lastNormalSkip ? { ...run, lastNormalSkip } : run;
  };
  const teamStatsWarning = await teamStatsWarningPromise;
  const goalieFreshness = await goalieFreshnessPromise;
  // Separate uncertain late write/deferral receipts from the persisted
  // coverage assessment; a subsequent successful write cannot erase the event.
  for(const row of auditRows.filter(row=>row.parsed.routePath==="/api/v1/db/update-nst-goalies")){
    const details=parseJsonMaybe(row.details);
    if(!details||typeof details!=="object"||Array.isArray(details))continue;
    const warnings=lateGoalieAuditWarnings((details as Record<string,unknown>).response);
    goalieFreshness.warnings.push(...warnings);
    if(warnings.some(warning=>warning.includes("write outcome unknown"))&&goalieFreshness.status==="healthy")goalieFreshness.status="warning";
  }
  const [pollerHealth, tweetBacklog] = await Promise.all([pollerHealthPromise, tweetBacklogPromise]);
  const forgeServing = await forgeServingPromise;
  const { teamCalendar, ...skaterAlarms } = await skaterAlarmsPromise;
  // Digest is transient reconciliation evidence, never in email/JSON.
  void teamCalendar;
  const sourceElapsedMs = Date.now() - now.getTime();
  const auditGapGraceStartedAt =
    auditRows
      .filter((row) => row.jobName === "daily-cron-report")
      .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0]?.time ?? null;

  const runRows: RunRow[] = (runs ?? []).map((row: any) => {
    const invocation = parseCronInvocation(
      (row.sql_text ?? null) as string | null, row.scheduled_time
    );
    const forecast = FORECAST_ROUTES.has(row.jobname) || FORECAST_PATHS.has(invocation.routePath ?? "");
    const timing = !forecast && invocation.method === "SQL" ? buildSqlCronTimingObservation({
      jobname: (row.jobname ?? null) as string | null,
      scheduled_time: (row.scheduled_time ?? null) as string | null,
      end_time: (row.end_time ?? null) as string | null,
      status: row.status,
      return_message: (row.return_message ?? null) as string | null,
      sql_text: (row.sql_text ?? null) as string | null,
    }).timing : null;
    return {
      id: `run:${row.runid}`,
      jobid: row.jobid ?? null,
      runid: row.runid ?? null,
      jobName: String(row.jobname ?? ""),
      time: String(row.scheduled_time ?? ""),
      rawStatus: row.status,
      status: normalizeStatus(row.status),
      returnMessage: (row.return_message ?? null) as string | null,
      sqlText: (row.sql_text ?? null) as string | null,
      endTime: (row.end_time ?? null) as string | null,
      rowsAffected: forecast ? null : parseRowsAffectedFromReturnMessage(
        (row.return_message ?? null) as string | null
      ),
      timing,
      durationMs: timing?.durationMs ?? null,
      method: invocation.method,
      url: invocation.url,
      route: invocation.route,
      routePath: invocation.routePath,
    };
  });

  const matchedAuditIds = new Set<string>();
  const matchedRunIds = new Set<string>();
  const reportedAuditIds = new Set<string>();
  // The email names a job's latest-slot audit by the job's display name; every other audit digest keeps its own job name.
  const reportedAuditJobNames = new Map<string, string>();
  const reportedRunIds = new Set<string>();
  const runDataAvailable = runSource.complete;
  const auditDataAvailable = auditSource.complete;
  const auditAssignments = assignObservations(scheduledJobs, auditRows.map((row) => ({
    ...row, method: row.parsed.method, route: row.parsed.route, routePath: row.parsed.routePath,
    time: row.parsed.timing?.startedAt ?? row.time,
  })), sinceDate, now);
  const runAssignments = assignObservations(scheduledJobs, runRows, sinceDate, now);

  const today = now.toISOString().slice(0, 10);
  const jobSummaries: JobSummary[] = scheduledJobs
    .map((job) => {
      const forecast = FORECAST_ROUTES.has(job.name);
      const schedulerOnly = forecast || isBlshNativeCaptureSlot(job);
      const assignedAudits = auditRows.filter((row) => auditAssignments.get(row.id) === job.key);
      // A planned continuation is resumed by extra calls to the same route; keep
      // those calls, including the one that completes the run, with this job.
      const continuedDays = new Set(assignedAudits.filter((row) => row.continued).map((row) => utcDay(row.time)));
      // A cursor-bearing continuation links only calls for its own cursor window (not, say, a pipeline's explicit-date call).
      const continuedWindows = new Set(assignedAudits.filter((row) => row.continued)
        .map((row) => rollingPlayerCursor(row)?.window).filter(Boolean));
      const continuedScopes = new Set(assignedAudits.filter((row) => row.continued).map(rollingPlayerScope));
      const followUpAudits = continuedDays.size === 0 || !job.routePath ? [] : auditRows.filter((row) =>
        !auditAssignments.has(row.id) && row.parsed.routePath === job.routePath && continuedDays.has(utcDay(row.time)) &&
        (continuedWindows.size > 0 ? continuedWindows.has(rollingPlayerCursor(row)?.window)
          : job.routePath !== ROLLING_PLAYER_ROUTE || continuedScopes.has(rollingPlayerScope(row))));
      const matchingAudits = [...assignedAudits, ...followUpAudits]
        .sort((a, b) => Date.parse(b.time) - Date.parse(a.time) || a.id.localeCompare(b.id));
      const matchingRuns = runRows.filter((row) => runAssignments.get(row.id) === job.key)
        .sort((a, b) => Date.parse(b.time) - Date.parse(a.time) || a.id.localeCompare(b.id));

      matchingAudits.forEach((row) => matchedAuditIds.add(row.id));
      matchingRuns.forEach((row) => matchedRunIds.add(row.id));

      const requiredSlot = job.expectedRunAt ?? latestRequiredRecurringSlot(job, sinceDate, now);
      const currentAudits = job.expectedRunAt ? matchingAudits : matchingAudits.filter((row) =>
        closestRecurringSlot(job, row.parsed.timing?.startedAt ?? row.time, sinceDate, now) === requiredSlot);
      const currentRuns = job.expectedRunAt ? matchingRuns : matchingRuns.filter((row) =>
        closestRecurringSlot(job, row.time, sinceDate, now) === requiredSlot);
      const lastAudit = currentAudits[0] ?? null;
      const dispatchStatus = forecast
        ? forecastDispatchStatus(job, currentRuns, requiredSlot, runDataAvailable, sinceDate, now) : undefined;
      const failedDispatch = dispatchStatus === "failed" ? currentRuns.find((row) => row.status === "failure") : null;
      const lastRun = failedDispatch ?? currentRuns[0] ?? null;
      if (lastAudit) { reportedAuditIds.add(lastAudit.id); reportedAuditJobNames.set(lastAudit.id, job.displayName); }
      if (lastRun) reportedRunIds.add(lastRun.id);
      const lastAuditTs = lastAudit ? Date.parse(lastAudit.time) : -Infinity;
      const lastRunTs = lastRun ? Date.parse(lastRun.time) : -Infinity;
      const preferAudit = lastAuditTs >= lastRunTs;
      const schedulerSucceeded = schedulerOnly && lastRun?.status === "success";
      const hasFullCoverageForMissing =
        job.method === "SQL" || schedulerOnly
          ? runDataAvailable
          : runDataAvailable && auditDataAvailable;

      const rawLastStatus: NormalizedStatus | "missing" =
        !lastAudit && !lastRun
          ? hasFullCoverageForMissing
            ? "missing"
            : "unknown"
          : preferAudit
            ? (lastAudit?.status ?? "unknown")
            : (lastRun?.status ?? "unknown");
      const observedStatus: ObservedJobStatus =
        schedulerSucceeded ? "unknown"
          : lastAudit && preferAudit ? classifyAuditStatus(lastAudit)
          : lastRun ? classifyCronStatus(lastRun) : rawLastStatus;
      // A SQL HTTP receipt proves submission only; partial reads cannot prove
      // the latest success. Keep known failures/disabled receipts visible.
      const coveredStatus: ReportJobStatus =
        observedStatus === "failure" || observedStatus === "disabled" ? observedStatus
          : !hasFullCoverageForMissing || (!lastAudit && job.method !== "SQL" && lastRun)
            ? "unknown" : observedStatus;
      const continuations = assessContinuations(matchingAudits, today);
      const lastAuditDay = lastAudit ? utcDay(lastAudit.time) : null;
      // The catch-up's ticks span several schedule entries, and a day that ends with work left is a planned carry.
      // So its stops are judged by the whole day, not by this entry's last call or by whether the UTC day has ended.
      const catchupDay = lastAudit && isCatchupRow(lastAudit) ? catchupDays.find((entry) => entry.day === lastAuditDay) : undefined;
      const lastStatus: ReportJobStatus =
        coveredStatus === "unknown" && hasFullCoverageForMissing && preferAudit &&
          lastAudit?.continued && (lastAuditDay === today || catchupDay)
          ? catchupDay?.result === "caught_up" ? "success" : "continued"
          : coveredStatus;

      const lastStatusSource: JobSummary["lastStatusSource"] =
        !lastAudit && !lastRun
          ? hasFullCoverageForMissing
            ? "missing"
            : "unknown"
          : preferAudit
            ? "audit"
            : "cron";

      const durations = matchingAudits
        .map((row) => row.parsed.durationMs)
        .filter((value): value is number => typeof value === "number");
      const fallbackDurations = matchingRuns
        .map((row) => row.durationMs)
        .filter((value): value is number => typeof value === "number");
      const avgDurationMs =
        durations.length > 0
          ? Math.round(
              durations.reduce((acc, value) => acc + value, 0) /
                durations.length
            )
          : fallbackDurations.length > 0
            ? Math.round(
                fallbackDurations.reduce((acc, value) => acc + value, 0) /
                  fallbackDurations.length
              )
            : null;

      const okCount24h =
        schedulerOnly || matchingAudits.length > 0
          ? matchingAudits.filter((row) => classifyAuditStatus(row) === "success").length
          : matchingRuns.filter((row) => row.status === "success").length;
      const skippedCount24h = matchingAudits.filter((row) => classifyAuditStatus(row) === "skipped").length;
      const failCount24h =
        matchingAudits.length > 0
          ? matchingAudits.filter((row) => classifyAuditStatus(row) === "failure").length
          : matchingRuns.filter((row) => row.status === "failure").length;

      const rowsUpsertedLast = lastAudit?.parsed.rowsUpserted ?? null;
      const rowsAffectedLast =
        lastAudit?.rowsAffected ??
        (job.method === "SQL" ? lastRun?.rowsAffected : null) ??
        null;
      const failedRowsLast = lastAudit?.parsed.failedRows ?? null;
      const failedOperations = lastAudit?.parsed.failedOperations ?? null;
      const repositoryLimitMs = repositoryExecutionLimitMs(job.routePath);
      const runtimeBudgetMs = reportedRuntimeBudgetMs(lastAudit?.parsed.response, job.routePath);
      const timingProvenance = lastAudit ? auditTimingProvenance(lastAudit.parsed)
        : lastRun ? cronTimingProvenance(lastRun) : "Unknown; no execution timing receipt";
      const failedRowSamples = lastAudit?.parsed.failedRowSamples ?? [];
      const route = job.route ?? job.sqlText;
      const routePath = job.routePath;
      const lastKnownSuccessDisplay = schedulerOnly ? null : findLastKnownSuccessDisplay(
        lastKnownSuccessMap,
        {
          jobName: job.name,
          method: job.method,
          route: job.route,
          routePath,
        }
      );

      const message =
        lastAudit?.parsed.responseMessage ??
        lastAudit?.detailsMessage ??
        (lastRun ? describeCronReturnMessage(lastRun) : null) ??
        null;

      const syncRefusal = lastAudit?.status === "failure" ? rosterSyncRefusal(lastAudit.parsed) : null;
      const why =
        lastStatus === "failure"
          ? (lastAudit?.parsed.error ??
            syncRefusal?.note ??
            lastAudit?.parsed.responseMessage ??
            lastAudit?.detailsMessage ??
            (lastRun?.returnMessage
              ? sanitizeErrorMessage(lastRun.returnMessage, 240)
              : null) ??
            "Run failed")
          : null;

      const lastDurationMs =
        lastAudit?.parsed.durationMs ?? lastRun?.durationMs ?? null;
      const optimizationDenotation = isNearRepositoryLimit(lastDurationMs, repositoryLimitMs)
        ? SLOW_JOB_DENOTATION
        : null;
      const benchmarkAnnotations = getBenchmarkAnnotations(job.name);
      const missingObservationWarnings = collectMissingObservationWarnings({
        jobName: job.name,
        routePath: job.routePath,
        schedulerOnly,
        lastStatus,
        runsCount: currentRuns.length,
        auditRunsCount: currentAudits.length,
        method: job.method,
        lastDurationMs,
        hasObservedSqlTiming: currentRuns.some((row) => row.timing != null),
        runDataAvailable,
        auditDataAvailable,
        latestRunTime: lastRun?.time ?? null,
        auditGapGraceStartedAt,
        observationTime: now.toISOString(),
      });

      const notes: string[] = [];
      if (forecast) {
        if (job.route?.endsWith("?dryRun=true")) notes.push("Configured dry run (dryRun=true). No forecast publication established.");
        if (dispatchStatus === "queued") notes.push("POST queued. Application outcome unknown.");
        else if (lastStatus === "unknown") notes.push("Dispatch and application outcome unverified.");
      } else if (schedulerSucceeded) {
        notes.push("Scheduler succeeded; application outcome unverified.");
      }
      if (lastAudit && classifyAuditStatus(lastAudit) === "skipped") {
        notes.push(`Intentional skip${message ? `: ${message}` : ""}. No data refresh established.`);
      }
      if (!job.expectedRunAt && requiredSlot && !lastAudit && !lastRun) {
        notes.push(`Latest required recurring slot ${formatReportTime(requiredSlot)} has no observation after the five-minute completion grace.`);
      }
      const incompleteResponse = lastAudit ? incompleteAuditResponseWarning(lastAudit) : null;
      if (incompleteResponse) { notes.push(incompleteResponse); missingObservationWarnings.push(incompleteResponse); }
      if (lastAudit && hasOnlyCutPreview(lastAudit)) notes.push(CUT_PREVIEW_NOTE);
      const noOutputWarning = lastAudit ? skippedOperationWarning(lastAudit) : null;
      if (noOutputWarning) {
        notes.push(noOutputWarning);
        missingObservationWarnings.push(noOutputWarning);
      }
      if (lastAudit?.expectedWorkWarning) {
        notes.push(lastAudit.expectedWorkWarning);
        missingObservationWarnings.push(lastAudit.expectedWorkWarning);
      }
      const incompleteYahooWarning = lastAudit ? incompleteYahooReceiptWarning(lastAudit) : null;
      if (incompleteYahooWarning) {
        notes.push(incompleteYahooWarning);
        missingObservationWarnings.push(incompleteYahooWarning);
      }
      if (syncRefusal?.rostersProven) notes.push(syncRefusal.note);
      if (catchupDay) {
        notes.push(catchupDay.text);
      } else if (lastStatus === "continued") {
        notes.push(`In progress / continued: the latest call stopped at its runtime budget and will resume (${continuations.callsByDay.get(today) ?? 1} continued call(s) today). Flagged only if the UTC day ends without a completing run.`);
        const cursor = lastAudit && isRollingPlayerBudgetStop(lastAudit) ? rollingPlayerCursor(lastAudit) : null;
        if (cursor) notes.push(`Partial run: stopped at its runtime budget with a resume cursor for ${cursor.windowStartDate} to ${cursor.windowEndDate}. Completion and durable output are unverified; route-reported upserts are not credited.`);
      } else if (lastStatus === "success" && lastAuditDay && continuations.callsByDay.has(lastAuditDay)) {
        notes.push(`Completed after ${continuations.callsByDay.get(lastAuditDay)} continued call(s).`);
      }
      for (const { day, calls } of catchupDay ? [] : continuations.incompleteDays) {
        const warning = `Continuation incomplete: ${day} UTC ended after ${calls} continued call(s) without a completing run.`;
        notes.push(warning);
        missingObservationWarnings.push(warning);
      }
      if (lastStatus === "missing") {
        notes.push(schedulerOnly ? "No scheduler record matched this slot." : "No cron or audit entry matched this scheduled slot.");
        if (!schedulerOnly && job.method !== "SQL" && !ownReceiptNote(job.routePath)) notes.push(KILLED_AT_LIMIT_WARNING);
      }
      if (lastStatus === "disabled") {
        notes.push(
          "Quarantined legacy route returned HTTP 410; remove its stale scheduler reference before route retirement."
        );
      }
      if (
        matchingRuns.length > 0 &&
        matchingAudits.length === 0 &&
        job.method !== "SQL" &&
        auditDataAvailable &&
        missingObservationWarnings.includes(ROUTE_AUDIT_MISSING_WARNING)
      ) {
        notes.push(ROUTE_AUDIT_MISSING_WARNING, KILLED_AT_LIMIT_WARNING);
      }
      const ownReceipt = ownReceiptNote(job.routePath);
      if (ownReceipt && missingObservationWarnings.includes(ownReceipt)) notes.push(ownReceipt);
      if (!lastAudit && !lastRun && !hasFullCoverageForMissing) {
        notes.push(
          "No receipt was read for this slot, but telemetry is incomplete, so it may still have run."
        );
      }
      if (lastStatus === "success" && (failedRowsLast ?? 0) > 0) {
        notes.push(`Completed with ${failedRowsLast} row-level failures.`);
      }
      if ((lastAudit?.parsed.dataQualityWarningCount ?? 0) > 0) {
        notes.push(
          `Returned ${lastAudit?.parsed.dataQualityWarningCount} warning(s).`
        );
      }
      if ((lastAudit?.parsed.skaterFreshnessFailureCount ?? 0) > 0) {
        notes.push(
          `FORGE skater freshness has ${lastAudit?.parsed.skaterFreshnessFailureCount} blocking gate(s).`
        );
      }
      if (
        lastAudit?.parsed.routePath === "/api/v1/db/run-projection-v2" &&
        (lastAudit.parsed.skaterRowsProcessed ?? 0) === 0
      ) {
        notes.push("FORGE projection execution returned zero skater rows.");
      }
      if (optimizationDenotation) {
        notes.push(`${optimizationDenotation}: recorded elapsed reached 90% of the repository route limit (${repositoryLimitMs == null ? "unknown" : repositoryLimitMs / 1000 + "s"}); deployed override unverified.`);
      }
      if (
        job.method === "SQL" &&
        lastRun?.returnMessage &&
        lastStatus !== "failure"
      ) {
        const sanitizedReturnMessage = sanitizeErrorMessage(
          lastRun.returnMessage,
          140
        );
        if (sanitizedReturnMessage) {
          notes.push(sanitizedReturnMessage);
        }
      }

      return {
        jobKey: job.key,
        dispatchStatus,
        jobName: job.name,
        displayName: job.displayName,
        lastStatus,
        observedExecutionStatus: observedStatus,
        lastStatusSource,
        scheduleTimeDisplay: job.scheduleTimeDisplay,
        expectedRunDisplay: requiredSlot
          ? formatReportTime(requiredSlot)
          : job.scheduleTimeDisplay,
        lastRunDisplay:
          forecast ? (lastRun ? formatReportTime(lastRun.time) : "—") :
          matchingAudits[0]?.time || matchingRuns[0]?.time
            ? formatReportTime(matchingAudits[0]?.time ?? matchingRuns[0]?.time ?? "")
            : "—",
        method: job.method,
        route,
        routePath,
        targetTable: inferTargetTable(routePath, job.name),
        statusCode: lastAudit?.parsed.statusCode ?? null,
        message,
        why,
        note: notes.length > 0 ? notes.join(" ") : null,
        runsCount: matchingRuns.length,
        auditRunsCount: matchingAudits.length,
        okCount24h,
        skippedCount24h,
        failCount24h,
        rowsUpsertedLast,
        rowsAffectedLast,
        failedRowsLast,
        failureStage: lastAudit?.parsed.failureStage,
        failedOperations,
        repositoryLimitMs,
        timingProvenance,
        runtimeBudgetMs,
        failedRowSamples,
        lastDurationMs,
        avgDurationMs,
        lastKnownSuccessDisplay,
        optimizationDenotation,
        benchmarkAnnotations,
        missingObservationWarnings,
      };
    })
    .sort((a, b) => {
      const statusDiff =
        statusSortValue(a.lastStatus) - statusSortValue(b.lastStatus);
      if (statusDiff !== 0) return statusDiff;
      const scheduleA =
        scheduledJobs.find((job) => job.key === a.jobKey)?.sortOrder ?? 0;
      const scheduleB =
        scheduledJobs.find((job) => job.key === b.jobKey)?.sortOrder ?? 0;
      return scheduleA - scheduleB;
    });

  const failureHighlights = jobSummaries.filter(
    (job) => job.lastStatus === "failure"
  );
  const missingJobs = jobSummaries.filter(
    (job) => job.lastStatus === "missing"
  );

  const unmatchedAuditRuns = auditRows
    .filter((row) => !matchedAuditIds.has(row.id) && !row.continued)
    .map((row) =>
      buildRunDigestFromAudit(
        row,
        findLastKnownSuccessDisplay(lastKnownSuccessMap, {
          jobName: row.jobName,
          method: row.parsed.method,
          route: row.parsed.route,
          routePath: row.parsed.routePath,
        })
      )
    );
  const edgeFunctionDispatches = Array.from(runRows
    .filter((row) => !matchedRunIds.has(row.id) && isEdgeFunctionRoute(row.routePath))
    .reduce((byJob, row) => {
      const entry = byJob.get(row.jobName) ?? { jobName: row.jobName, route: row.route, queued: 0, failed: 0, latestAt: null as string | null };
      if (row.status === "success") entry.queued++;
      else if (row.status === "failure") entry.failed++;
      if (!entry.latestAt || Date.parse(row.time) > Date.parse(entry.latestAt)) entry.latestAt = row.time;
      return byJob.set(row.jobName, entry);
    }, new Map<string, { jobName: string; route: string | null; queued: number; failed: number; latestAt: string | null }>())
    .values());
  const unmatchedCronRuns = runRows
    // A queued Edge Function request is summarized above; failed dispatches stay alerts.
    .filter((row) => !matchedRunIds.has(row.id) && !(isEdgeFunctionRoute(row.routePath) && row.status === "success"))
    .map((row) =>
      buildRunDigestFromCron(
        row,
        findLastKnownSuccessDisplay(lastKnownSuccessMap, {
          jobName: row.jobName,
          method: row.method,
          route: row.route,
          routePath: row.routePath,
        })
      )
    );
  const unscheduledRuns = [...unmatchedAuditRuns, ...unmatchedCronRuns].sort(
    (a, b) => Date.parse(b.runTime) - Date.parse(a.runTime)
  );
  const historicalFailures = [
    ...auditRows.filter((row) => matchedAuditIds.has(row.id) && !reportedAuditIds.has(row.id) && classifyAuditStatus(row) === "failure")
      .map((row) => buildRunDigestFromAudit(row)),
    ...runRows.filter((row) => matchedRunIds.has(row.id) && !reportedRunIds.has(row.id) && classifyCronStatus(row) === "failure")
      .map((row) => buildRunDigestFromCron(row)),
  ];
  const notableUnscheduledRuns = compactUnscheduledRuns([...unscheduledRuns, ...historicalFailures]);

  const auditRunDigests = auditRows
    .map((row) =>
      buildRunDigestFromAudit(
        row,
        findLastKnownSuccessDisplay(lastKnownSuccessMap, {
          jobName: row.jobName,
          method: row.parsed.method,
          route: row.parsed.route,
          routePath: row.parsed.routePath,
        })
      )
    )
    .sort((a, b) => Date.parse(b.runTime) - Date.parse(a.runTime));
  const auditBriefings = jobSummaries.map(
    (job) =>
      ({
        key: job.jobKey,
        dispatchStatus: job.dispatchStatus,
        label: job.route ?? job.displayName,
        jobName: job.displayName,
        status: job.lastStatus === "missing" ? "unknown" : job.lastStatus,
        runTime: job.lastRunDisplay,
        runTimeDisplay: job.lastRunDisplay,
        method: job.method === "UNKNOWN" ? null : job.method,
        route: job.route,
        routePath: job.routePath,
        targetTable: job.targetTable,
        statusCode: job.statusCode,
        durationMs: job.lastDurationMs,
        rowsUpserted: job.rowsUpsertedLast,
        rowsAffected: job.rowsAffectedLast,
        failedRows: job.failedRowsLast,
        failureStage: job.failureStage,
        failedOperations: job.failedOperations,
        repositoryLimitMs: job.repositoryLimitMs,
        timingProvenance: job.timingProvenance,
        runtimeBudgetMs: job.runtimeBudgetMs,
        observationKind: "scheduled",
        observedExecutionStatus: job.observedExecutionStatus,
        reason: job.why ?? job.note,
        lastKnownSuccessDisplay: job.lastKnownSuccessDisplay,
        failedRowSamples: job.failedRowSamples,
        optimizationDenotation: job.optimizationDenotation,
        benchmarkAnnotations: job.benchmarkAnnotations,
        missingObservationWarnings: job.missingObservationWarnings,
      }) satisfies Omit<RunDigest, "status"> & { status: ReportStatus | "continued" }
  );

  // Failed audit receipts per email job group (same failure test as auditFailures, so the two lists sum to it).
  // A receipt whose job has no failure entry in the email (alert cap, or a scheduler-only job shown as unknown) is ungrouped.
  const failureEntryJobNames = new Set([...auditBriefings, ...notableUnscheduledRuns]
    .filter((row) => row.status === "failure").map((row) => row.jobName));
  const failedReceiptsByJobName = auditRows.filter((row) => classifyAuditStatus(row) === "failure")
    .reduce((byJob, row) => {
      const jobName = reportedAuditJobNames.get(row.id) ?? row.jobName;
      const entry = byJob.get(jobName) ?? { jobName, failed: 0, firstAt: row.time, lastAt: row.time };
      entry.failed++;
      if (Date.parse(row.time) < Date.parse(entry.firstAt)) entry.firstAt = row.time;
      if (Date.parse(row.time) > Date.parse(entry.lastAt)) entry.lastAt = row.time;
      return byJob.set(jobName, entry);
    }, new Map<string, { jobName: string; failed: number; firstAt: string; lastAt: string }>());
  const failedReceiptsByJob = Array.from(failedReceiptsByJobName.values())
    .filter((entry) => failureEntryJobNames.has(entry.jobName)).sort((a, b) => b.failed - a.failed || a.jobName.localeCompare(b.jobName));
  const ungroupedFailures = Array.from(failedReceiptsByJobName.values())
    .filter((entry) => !failureEntryJobNames.has(entry.jobName)).sort((a, b) => b.failed - a.failed || a.jobName.localeCompare(b.jobName))
    .map(({ jobName, failed }) => ({ jobName, failed }));
  // Per failed game: durable proof that the same work completed later (receipts first, then at most two batched lookups).
  const recovery = await buildRecoveryProofs({
    client: supabase,
    audits: auditRows.map((row) => {
      const raw = parseJsonMaybe(row.details) as { response?: unknown } | null;
      return { groupName: reportedAuditJobNames.get(row.id) ?? row.jobName, time: row.time,
        failed: classifyAuditStatus(row) === "failure", routePath: row.parsed.routePath, url: row.parsed.url,
        response: row.parsed.response, preview: typeof raw?.response === "string" ? raw.response : null };
    }),
    groupNames: new Set(failedReceiptsByJob.map((entry) => entry.jobName)),
    auditComplete: auditSource.complete,
    deadlineAt: sourceDeadlineAt,
  });

  const WARN_SLOW: SlowJobWarning[] = jobSummaries
    .filter((job) => isNearRepositoryLimit(job.lastDurationMs, job.repositoryLimitMs))
    .map((job) =>
      ({ ...buildSlowJobWarning(job.displayName, job.lastDurationMs ?? 0),
        repositoryLimitMs: job.repositoryLimitMs,
        timingProvenance: job.timingProvenance,
        runtimeBudgetMs: job.runtimeBudgetMs, thresholdMs: (job.repositoryLimitMs ?? 0) * 0.9 })
    );

  const WARN_PARTIAL_FAILURE = jobSummaries
    .filter(
      (job) => job.lastStatus === "success" && (job.failedRowsLast ?? 0) > 0
    )
    .map((job) => ({
      displayName: job.displayName,
      failedRows: job.failedRowsLast ?? 0,
    }));

  const WARN_MISSING_AUDIT = jobSummaries
    .filter(
      (job) =>
        job.lastStatus !== "missing" &&
        job.runsCount > 0 &&
        job.auditRunsCount === 0 &&
        job.method !== "SQL" &&
        auditDataAvailable &&
        job.missingObservationWarnings.includes(ROUTE_AUDIT_MISSING_WARNING)
    )
    .map((job) => job.displayName);

  const WARN_EXPECTED_WORK = jobSummaries
    .filter((job) => job.missingObservationWarnings.includes(EXPECTED_WORK_WARNING))
    .map((job) => job.displayName);

  const missingObservationJobs = jobSummaries
    .filter((job) => job.missingObservationWarnings.length > 0)
    .map((job) => ({
      displayName: job.displayName,
      warnings: job.missingObservationWarnings,
    }));
  const yahooLifecycle = assessYahooLifecycleHealth({
    observations: auditRows
      .filter(
        (row) =>
          row.parsed.routePath === "/api/v1/db/update-yahoo-players" ||
          row.jobName === "update-yahoo-players"
      )
      .map((row) => {
        const status = yahooOwnershipOnlyWarning(row) ? "unknown" : classifyIntentionalSkip(row) ?? row.status;
        return {
          time: row.time,
          // This health reader has a three-state contract. Retain a skip as a
          // non-success observation so it neither refreshes nor hides history.
          status: status === "skipped" ? "unknown" as const : status,
          response: row.parsed.response,
        };
      }),
    nowMs: now.getTime(),
  });

  const benchmarkSummary: BenchmarkSummary = {
    scope: "Historical static annotations; undated and not evidence of this window's execution status",
    annotatedJobCount: jobSummaries.filter(
      (job) => job.benchmarkAnnotations.length > 0
    ).length,
    bottleneckJobs: jobSummaries
      .filter((job) =>
        hasBenchmarkAnnotationKind(job.benchmarkAnnotations, "bottleneck")
      )
      .map((job) => ({
        displayName: job.displayName,
        notes: job.benchmarkAnnotations
          .filter((annotation) => annotation.kind === "bottleneck")
          .map((annotation) => annotation.note),
      })),
    missingObservationJobs,
  };

  const warningSummary: WarningSummary = {
    slowMsThreshold: null,
    nearLimitFraction: 0.9,
    limitEvidence: "Repository route policy; deployed overrides unverified",
    slowJobDenotation: SLOW_JOB_DENOTATION,
    slowJobs: WARN_SLOW,
    partialFailureJobs: WARN_PARTIAL_FAILURE,
    missingObservationJobs,
    expectedWorkJobs: WARN_EXPECTED_WORK,
    seasonState: seasonWindow.state,
    yahooLifecycle,
  };

  const counts: ReportCounts = {
    scheduledJobs: scheduledJobs.length,
    scheduledJobsWithActivity: jobSummaries.filter(
      (job) => job.runsCount > 0 || job.auditRunsCount > 0
    ).length,
    auditRuns: auditRows.length,
    auditSuccesses: auditRows.filter(
      (row) => classifyAuditStatus(row) === "success"
    ).length,
    auditFailures: auditRows.filter(
      (row) => classifyAuditStatus(row) === "failure"
    ).length,
    cronFailures: runRows.filter((row) => classifyCronStatus(row) === "failure").length,
    omittedFailureObservations: Math.max(0,
      auditRows.filter((row) => classifyAuditStatus(row) === "failure").length +
      runRows.filter((row) => classifyCronStatus(row) === "failure").length -
      [...auditBriefings, ...notableUnscheduledRuns].filter((row) => row.status === "failure").length),
    auditUnknown: auditRows.filter(
      (row) => !row.continued && classifyAuditStatus(row) === "unknown"
    ).length,
    auditContinued: auditRows.filter((row) => row.continued).length,
    auditSkipped: auditRows.filter((row) => classifyAuditStatus(row) === "skipped").length,
    auditDisabled: auditRows.filter(
      (row) => classifyAuditStatus(row) === "disabled"
    ).length,
    jobsOkLast: jobSummaries.filter((job) => job.lastStatus === "success")
      .length,
    jobsFailingLast: jobSummaries.filter((job) => job.lastStatus === "failure")
      .length,
    jobsMissingLast: jobSummaries.filter((job) => job.lastStatus === "missing")
      .length,
    jobsUnknownLast: jobSummaries.filter((job) => job.lastStatus === "unknown")
      .length,
    jobsContinuedLast: jobSummaries.filter((job) => job.lastStatus === "continued")
      .length,
    jobsSkippedLast: jobSummaries.filter((job) => job.lastStatus === "skipped").length,
    jobsDisabledLast: jobSummaries.filter(
      (job) => job.lastStatus === "disabled"
    ).length,
    unscheduledRuns: unscheduledRuns.length,
    totalRowsUpserted: jobSummaries.reduce(
      (acc, job) => acc + (job.rowsUpsertedLast ?? 0),
      0
    ),
    totalFailedRows: jobSummaries.reduce(
      (acc, job) => acc + (job.failedRowsLast ?? 0),
      0
    ),
    warnSlow: WARN_SLOW.length,
    warnPartialFailure: WARN_PARTIAL_FAILURE.length,
    warnMissingAudit: WARN_MISSING_AUDIT.length,
    warnExpectedWork: WARN_EXPECTED_WORK.length,
  };

  const shouldRenderCronReport =
    auditRows.length > 0 ||
    scheduledJobs.length > 0 ||
    runRows.length > 0 ||
    auditErr ||
    runErr;

  if (dryRun) {
    auditEmailResult = {
      success: true,
      dryRun: true,
      message: previewMode
        ? "Preview JSON generated without sending email."
        : "Dry run completed without sending email.",
    };
    jobRunDetailsEmailResult = {
      success: true,
      suppressed: true,
      dryRun: true,
      message:
        "Dedicated job-status email suppressed; the CEO briefing is the single daily cron report.",
    };
  } else if (shouldRenderCronReport) {
    try {
      const { data, error } = await resend.emails.send({
        from: "audit-report@fhfhockey.com",
        to: emailRecipient,
        subject: withForgeServingSubject(
          (auditErr || runErr)
            ? "⚠️ Daily Cron Report — incomplete telemetry; totals unknown"
            : counts.jobsFailingLast > 0 || counts.jobsMissingLast > 0
              ? `❌ Daily Cron Report — ${counts.jobsFailingLast} of ${counts.scheduledJobs} due pg_cron job${counts.scheduledJobs === 1 ? "" : "s"} failed at the required slot, ${counts.jobsMissingLast} missing`
              : counts.auditFailures + counts.cronFailures > 0
                ? `❌ Daily Cron Report — failed receipts in 24 hours (${counts.auditFailures} audit, ${counts.cronFailures} scheduler)`
              : counts.jobsUnknownLast > 0
                ? `⚠️ Daily Cron Report — ${counts.jobsUnknownLast} unknown`
                : counts.jobsDisabledLast > 0
                  ? `⚠️ Daily Cron Report — ${counts.jobsDisabledLast} quarantined`
                  : ["warning", "critical", "unknown"].includes(goalieFreshness.status)
                    ? `⚠️ Daily Cron Report — goalie coverage ${goalieFreshness.status}`
                    : pollerHealth.status === "critical"
                      ? "⚠️ Daily Cron Report — X poller problem"
                    // A planned continuation is not a completion, so it gets no check mark.
                    : counts.jobsContinuedLast > 0
                      ? `⏳ Daily Cron Report — ${counts.jobsContinuedLast} continued / partial, ${counts.jobsOkLast}/${counts.scheduledJobs} jobs ok`
                    : seasonWindow.state === "in_season" && (skaterAlarms.coverage?.warning || teamStatsWarning?.warning)
                      ? "⚠️ Daily Cron Report — source coverage needs attention"
                      : `✅ Daily Cron Report — ${counts.jobsOkLast}/${counts.scheduledJobs} jobs ok`,
          forgeServing),
        react: CronAuditEmail({
          skaterAlarms,
          teamStatsWarning,
          forgeServing,
          goalieFreshness,
          pollerHealth,
          tweetBacklog,
          rollingCatchup: catchupDays,
          configuredVercelSchedules,
          edgeFunctionDispatches,
          audits: [...auditBriefings, ...notableUnscheduledRuns].map(withLastNormalSkip),
          sinceDate: since,
          untilDate: until,
          totalsComplete: runSource.complete && auditSource.complete,
          fetchErrors: errors,
          successHistory,
          summary: {
            scheduledJobs: counts.scheduledJobs,
            jobsOkLast: counts.jobsOkLast,
            jobsFailingLast: counts.jobsFailingLast,
            jobsMissingLast: counts.jobsMissingLast,
            jobsUnknownLast: counts.jobsUnknownLast,
            jobsSkippedLast: counts.jobsSkippedLast,
            childObservations: unscheduledRuns.length,
            metricErrorsKnown: auditBriefings.filter((row) => row.failedRows != null).length,
            metricRowsKnown: auditBriefings.filter((row) => row.rowsUpserted != null).length,
            auditRuns: counts.auditRuns,
            auditSuccesses: counts.auditSuccesses,
            auditFailures: counts.auditFailures,
            cronFailures: counts.cronFailures,
            omittedFailureObservations: counts.omittedFailureObservations,
            failedReceiptsByJob,
            ungroupedFailures,
            recoveryProofs: recovery.proofs,
            recoveryLookups: recovery.lookups,
            auditUnknown: counts.auditUnknown,
            auditSkipped: counts.auditSkipped,
            auditDisabled: counts.auditDisabled,
            slowJobDenotation: SLOW_JOB_DENOTATION,
            slowMsThreshold: null,
            annotatedJobCount: auditRunDigests.filter(
              (audit) => audit.benchmarkAnnotations.length > 0
            ).length,
            slowRuns: auditRunDigests.filter(
              (audit) => audit.optimizationDenotation != null
            ).length,
            missingObservationRuns: auditBriefings.filter(
              (audit) => audit.missingObservationWarnings.length > 0
            ).length,
            totalRowsUpserted: auditBriefings.reduce(
              (acc, audit) =>
                acc + (audit.rowsUpserted ?? 0),
              0
            ),
            totalFailedRows: auditBriefings.reduce(
              (acc, audit) => acc + (audit.failedRows ?? 0),
              0
            ),
          },
        }),
      });

      if (error) {
        console.error("Resend error for audit email:", error.message);
        errors.push(`Audit email failed: ${error.message}`);
        auditEmailResult = { success: false, error: error.message };
      } else {
        auditEmailResult = { success: true, emailId: data?.id };
      }
    } catch (error: any) {
      console.error("Exception sending audit email:", error.message);
      errors.push(`Audit email exception: ${error.message}`);
      auditEmailResult = { success: false, error: error.message };
    }
    jobRunDetailsEmailResult = {
      success: true,
      suppressed: true,
      message:
        "Dedicated job-status email suppressed; the CEO briefing is the single daily cron report.",
    };
  } else {
    auditEmailResult = { success: true, message: "No cron data to send." };
    jobRunDetailsEmailResult = {
      success: true,
      suppressed: true,
      message:
        "Dedicated job-status email suppressed; the CEO briefing is the single daily cron report.",
    };
  }

  if (
    errors.length > 0 &&
    (!auditEmailResult?.success || !jobRunDetailsEmailResult?.success)
  ) {
    return res.status(500).json({
      message: "One or more operations failed.",
      errors,
      auditEmailResult,
      jobRunDetailsEmailResult,
    });
  }

  return res.status(200).json({
    success: true,
    dryRun,
    preview: previewMode ? "json" : null,
    auditEmailResult,
    jobRunDetailsEmailResult,
    window: { since, until },
    executionBudget: {
      repositoryLimitMs,
      sourceBudgetMs,
      sourceElapsedMs,
      sourceDeadlineAt: new Date(sourceDeadlineAt).toISOString(),
      requestTimeoutMs: REPORT_REQUEST_TIMEOUT_MS,
      phaseReservesMs: REPORT_PHASE_RESERVES_MS,
      scope: "Handler entry; deployed override and outer middleware waits unverified",
    },
    sources: {
      cron: { ...runSource, rows: undefined, error: sanitizeErrorMessage(runSource.error) },
      audit: { ...auditSource, rows: undefined, error: sanitizeErrorMessage(auditSource.error) },
      // Not in the email: a lookup that keeps failing would otherwise read as "unverified" forever.
      recovery: { lookups: recovery.lookups, errors: recovery.lookupErrors.map((error) => sanitizeErrorMessage(error)) },
      successHistory: successHistorySource ? { ...successHistorySource, rows: undefined, error: sanitizeErrorMessage(successHistorySource.error) } : null,
    },
    successHistory,
    totalsComplete: runSource.complete && auditSource.complete,
    goalieFreshness,
    pollerHealth,
    tweetBacklog,
    rollingCatchup: catchupDays,
    skaterAlarms,
    teamStatsWarning,
    forgeServing,
    countScope: "observed",
    scheduleInventory: { denominatorScope: "pg_cron entries enabled in repository inventory and due in this window; hosted activation separately reconciled",
      notDueJobs: notDueJobs.map((job) => ({ name: job.name, schedule: job.cronExpression })),
      configuredVercelSchedules, vercelActivationVerified: false, edgeFunctionDispatches,
      forecastDispatches: jobSummaries.filter((job) => job.dispatchStatus).map((job) => ({
        // Scheduler evidence alone cannot establish an application outcome.
        jobName: job.jobName, dispatchStatus: job.dispatchStatus, executionStatus: "unknown",
        // dryRun describes repository configuration. The actual execution mode is unverified.
        dryRun: job.route?.endsWith("?dryRun=true") ?? false,
      })) },
    rowMetricScope: "Confirmed writes in latest scheduled receipts; partial coverage, never generic affected/attempted counts",
    totals: {
      auditRuns: auditSource.complete ? counts.auditRuns : null,
      auditFailures: auditSource.complete ? counts.auditFailures : null,
      cronRuns: runSource.complete ? runRows.length : null,
      rowsUpserted: runSource.complete && auditSource.complete && auditBriefings.every((row) => row.rowsUpserted != null || row.routePath === "/api/v1/db/cron-report") ? counts.totalRowsUpserted : null,
      errorRows: runSource.complete && auditSource.complete && auditBriefings.every((row) => row.failedRows != null || row.routePath === "/api/v1/db/cron-report") ? counts.totalFailedRows : null,
    },
    counts,
    warnings: warningSummary,
    benchmark: benchmarkSummary,
  });
}

export default adminOnly(withCronJobAudit(handler, {
  jobName: "daily-cron-report",
  // The report is an observability response, not a row-producing writer.
  // Do not infer its nested warning counts as rows affected by the report
  // itself; that creates a self-reinforcing partial-failure entry.
  recordRowMetrics: false,
}) as any);
