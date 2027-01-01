import * as React from "react";

import { formatExecutionDuration, isNearRepositoryLimit } from "lib/cron/reportMetrics";
import { formatReportTime } from "lib/cron/reportSource";
import { FANTRAX_REGULAR_ACCESS_PAUSE_REASON } from "lib/integrations/fantrax/config";
import type { GoalieFreshness } from "lib/nst/goalieFreshness";
import type { CatchupDay } from "lib/cron/rollingCatchupReport";
import { allVercelRunsSilent, type VercelRunEvidence, type VercelRunState } from "lib/cron/vercelRunEvidence";
import type { PollerHealth } from "lib/cron/xPollerHealth";
import type { TweetBacklog } from "lib/cron/tweetReviewBacklog";
import type { ForgeServingHealth } from "lib/cron/forgeServingHealth";
import { ForgeServingSection } from "./ForgeServingSection";
import { PollerHealthSection } from "./PollerHealthSection";
import { TweetBacklogSection } from "./TweetBacklogSection";

type BenchmarkAnnotation = { kind: string; note: string };

interface AuditEntry {
  key: string;
  label: string;
  jobName: string;
  status: "success" | "failure" | "unknown" | "disabled" | "continued" | "skipped";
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
  failedOperations?: number | null;
  repositoryLimitMs?: number | null;
  runtimeBudgetMs?: number | null;
  timingProvenance?: string;
  observedExecutionStatus?: "success" | "failure" | "unknown" | "missing" | "disabled" | "skipped";
  observationKind?: "scheduled" | "extra";
  reason: string | null;
  lastKnownSuccessDisplay: string | null;
  lastNormalSkip?: { display: string; reason: string | null };
  failedRowSamples: string[];
  optimizationDenotation?: string | null;
  benchmarkAnnotations?: BenchmarkAnnotation[];
  missingObservationWarnings?: string[];
}

interface CronAuditEmailProps {
  teamStatsWarning?: { lines: string[]; warning: boolean };
  skaterAlarms?: { gaps: string; totals: string; gapsRecentAlarm: boolean; coverage?: { warning: boolean; lines: string[]; displayLines?: string[] } };
  goalieFreshness?: GoalieFreshness;
  pollerHealth?: PollerHealth;
  tweetBacklog?: TweetBacklog;
  forgeServing?: ForgeServingHealth;
  rollingCatchup?: CatchupDay[];
  audits: AuditEntry[];
  configuredVercelSchedules?: Array<{ route: string; schedule: string; activation: "unverified"; evidence?: VercelRunEvidence; receiptCount?: number; latestReceiptStatus?: string; latestReceiptAt?: string | null; latestReceiptKey?: string | null }>;
  edgeFunctionDispatches?: Array<{ jobName: string; route: string | null; queued: number; failed: number; latestAt: string | null }>;
  sinceDate: string;
  untilDate?: string;
  totalsComplete?: boolean;
  fetchErrors?: string[];
  successHistory?: { since: string; until: string; complete: boolean; error: string | null };
  summary: {
    scheduledJobs?: number;
    jobsOkLast?: number;
    jobsFailingLast?: number;
    jobsMissingLast?: number;
    jobsUnknownLast?: number;
    jobsSkippedLast?: number;
    childObservations?: number;
    metricRowsKnown?: number;
    metricErrorsKnown?: number;
    auditRuns: number;
    auditSuccesses: number;
    auditFailures: number;
    cronFailures?: number;
    omittedFailureObservations?: number;
    // Failed audit receipts per failure group, and those whose job has no group here; together they sum to auditFailures.
    failedReceiptsByJob?: Array<{ jobName: string; failed: number; firstAt: string; lastAt: string }>;
    ungroupedFailures?: Array<{ jobName: string; failed: number }>;
    // Per failed game, whether durable evidence shows the same work completed after its latest failure.
    recoveryProofs?: Array<{ jobName: string; unrecordedFailures: number;
      scopes: Array<{ gameId: number; label: string | null; verdict: "verified" | "batch" | "receipt" | "unverified"; at: string | null }> }>;
    recoveryLookups?: number;
    auditUnknown: number;
    auditSkipped?: number;
    auditDisabled?: number;
    slowJobDenotation?: string;
    slowMsThreshold?: number | null;
    annotatedJobCount?: number;
    slowRuns?: number;
    missingObservationRuns?: number;
    totalRowsUpserted: number;
    totalFailedRows: number;
  };
}

const missing = (row: AuditEntry) => row.status === "unknown" && (row.missingObservationWarnings ?? []).some((warning) => warning.includes("No cron or audit observation matched"));
const nearLimit = (row: AuditEntry) => isNearRepositoryLimit(row.durationMs, row.repositoryLimitMs ?? null) || isNearRepositoryLimit(row.durationMs, row.runtimeBudgetMs ?? null);
const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const concise = (text: string, max = 220) => clean(text).length > max ? `${clean(text).slice(0, max - 1)}…` : clean(text);
// Display times are "ISO / local"; the email shows the local half and compares the ISO half.
const isoOf = (display: string | null) => { const time = Date.parse(display?.split(" / ")[0] ?? ""); return Number.isFinite(time) ? time : null; };
const localOf = (display: string) => display.split(" / ")[1] ?? display;
const label = (row: AuditEntry) => row.status === "failure" ? "FAIL" : row.status === "continued" ? "CONTINUED / IN PROGRESS" : row.status === "skipped" ? "SKIPPED" : missing(row) ? "MISSING"
  : row.status === "success" ? (row.failedRows ?? 0) > 0 || (row.failedOperations ?? 0) > 0 ? "PARTIAL" : nearLimit(row) ? isNearRepositoryLimit(row.durationMs, row.repositoryLimitMs ?? null) ? "NEAR LIMIT" : "NEAR BUDGET" : "OK" : row.status.toUpperCase();
const details = (row: AuditEntry) => Array.from(new Set([
  row.reason && !row.reason.includes("Telemetry source unavailable") ? row.reason : null,
  ...(row.missingObservationWarnings ?? []).filter((warning) => !warning.includes("Telemetry source unavailable") && !warning.includes("timing metadata") && !warning.includes("Operation was skipped")),
].filter((value): value is string => Boolean(value))));
const VERCEL_STATE: Record<VercelRunState, string> = { ran: "ran", skipped: "skipped on purpose", disabled: "switched off",
  not_due: "not due yet", no_evidence: "NO EVIDENCE", not_checked: "could not check" };
const FANTRAX_ROUTE = "/api/internal/fantrax-sync";
const isFantraxAccessPause = (entry: NonNullable<CronAuditEmailProps["configuredVercelSchedules"]>[number]) =>
  entry.route === FANTRAX_ROUTE && entry.latestReceiptStatus === "skipped" &&
  entry.evidence?.state === "disabled" && entry.evidence.reason === FANTRAX_REGULAR_ACCESS_PAUSE_REASON &&
  Boolean(entry.latestReceiptKey) && entry.latestReceiptKey === entry.evidence.lastDueReceiptKey;
const LABEL_ORDER = ["MISSING", "PARTIAL", "NEAR LIMIT", "NEAR BUDGET", "CONTINUED / IN PROGRESS", "SKIPPED", "UNKNOWN", "DISABLED"];

type FailureGroup = { jobName: string; rows: AuditEntry[]; latest: AuditEntry; lastSuccess: string | null; recovered: boolean };

export const CronAuditEmail: React.FC<CronAuditEmailProps> = ({ audits, sinceDate, untilDate, totalsComplete = true, fetchErrors = [], successHistory, summary, configuredVercelSchedules = [], edgeFunctionDispatches = [], goalieFreshness, pollerHealth, tweetBacklog, forgeServing, rollingCatchup = [], skaterAlarms, teamStatsWarning }) => {
  const globalWarnings = Array.from(new Set([
    ...fetchErrors,
    ...audits.flatMap((row) => row.missingObservationWarnings ?? []).filter((warning) => warning.includes("Telemetry source unavailable")),
  ]));
  const muted: React.CSSProperties = { color: "#4B5563", fontSize: 12 };
  const red = "#991B1B";
  const amber = "#92400E";
  const number = (value: number | null) => value == null ? "Unknown" : value.toLocaleString("en-US");

  const metricJobs = summary.scheduledJobs == null ? null : summary.scheduledJobs - audits.filter((row) => row.observationKind !== "extra" && row.routePath === "/api/v1/db/cron-report").length;
  const errorTotalKnown = totalsComplete && metricJobs != null && summary.metricErrorsKnown != null && summary.metricErrorsKnown >= metricJobs;
  const writeTotalKnown = totalsComplete && metricJobs != null && summary.metricRowsKnown != null && summary.metricRowsKnown >= metricJobs;

  // One entry per failing job: repeated receipts collapse to a count, and a job
  // whose latest success is newer than its latest failure is listed as recovered.
  const failureGroups: FailureGroup[] = Array.from(audits.filter((row) => row.status === "failure").reduce((byJob, row) => {
    byJob.set(row.jobName, [...(byJob.get(row.jobName) ?? []), row]);
    return byJob;
  }, new Map<string, AuditEntry[]>())).map(([jobName, rows]) => {
    const latest = rows.reduce((best, row) => (isoOf(row.runTimeDisplay) ?? 0) > (isoOf(best.runTimeDisplay) ?? 0) ? row : best);
    const lastSuccess = rows.map((row) => row.lastKnownSuccessDisplay).filter((value): value is string => Boolean(value))
      .sort((a, b) => (isoOf(b) ?? 0) - (isoOf(a) ?? 0))[0] ?? null;
    const latestTime = isoOf(latest.runTimeDisplay);
    const successTime = isoOf(lastSuccess);
    return { jobName, rows, latest, lastSuccess, recovered: latestTime != null && successTime != null && successTime > latestTime };
  });
  // Receipt counts render only when the report supplies them; older callers keep the entry-count wording.
  const receiptCounts = summary.failedReceiptsByJob ? new Map(summary.failedReceiptsByJob.map((entry) => [entry.jobName, entry])) : null;
  const receiptsOf = (group: FailureGroup) => receiptCounts?.get(group.jobName) ?? null;
  // A job's latest-slot entry and an earlier failure can share one route; only distinct method + route variants count.
  const routeVariants = (group: FailureGroup) => new Set(group.rows.map((row) => `${row.method ?? ""} ${row.route ?? row.jobName}`)).size;
  const receipts = (count: number) => `${count.toLocaleString("en-US")} failed receipt${count === 1 ? "" : "s"}`;
  const reportLocal = (iso: string) => localOf(formatReportTime(iso));
  const recoveryByJob = summary.recoveryProofs ? new Map(summary.recoveryProofs.map((entry) => [entry.jobName, entry])) : null;
  const UNVERIFIED = "Later run succeeded; recovery unverified.";
  // Never a recovery claim without durable evidence for the same game and work; a shared batch stamp is labelled as one.
  const recoveryText = (group: FailureGroup, laterSuccess: boolean) => {
    const proof = recoveryByJob?.get(group.jobName);
    const parts = (proof?.scopes ?? []).flatMap((scope) => {
      const game = scope.label ? `${scope.label} (${scope.gameId})` : String(scope.gameId);
      if (scope.verdict === "verified" && scope.at) return [`${game}: Recovered at ${reportLocal(scope.at)} (verified).`];
      if (scope.verdict === "batch" && scope.at) return [`${game}: Recovered at ${reportLocal(scope.at)} (verified batch completion).`];
      if (scope.verdict === "receipt" && scope.at) return [`${game}: Completion verified by the receipt at ${reportLocal(scope.at)}; no recorded completion time.`];
      return laterSuccess ? [`${game}: ${UNVERIFIED}`] : [];
    });
    if (laterSuccess && (!proof || proof.scopes.length === 0 || proof.unrecordedFailures > 0)) {
      parts.push(proof && proof.scopes.length > 0 ? `Failed work with no recorded game: ${UNVERIFIED}` : UNVERIFIED);
    }
    return parts.length > 0 ? ` · ${parts.join(" ")}` : "";
  };
  const repeatFailures = failureGroups.map((group) => ({ jobName: group.jobName, repeats: Math.max(0, (receiptsOf(group)?.failed ?? 0) - group.rows.length) }))
    .filter((entry) => entry.repeats > 0).sort((a, b) => b.repeats - a.repeats || a.jobName.localeCompare(b.jobName));
  const ungroupedFailures = summary.ungroupedFailures ?? [];
  const ungroupedCount = ungroupedFailures.reduce((total, entry) => total + entry.failed, 0);
  // Failed scheduler receipts are not itemized per job; whatever the itemization does not cover stays an explicit remainder.
  const unitemizedFailures = Math.max(0, (summary.omittedFailureObservations ?? 0) - repeatFailures.reduce((total, entry) => total + entry.repeats, 0) - ungroupedCount);
  const openFailures = failureGroups.filter((group) => !group.recovered);
  const recovered = failureGroups.filter((group) => group.recovered);

  // Non-failure exceptions collapse to one line per (status, cause), naming every job that shares it.
  const fantraxAccessPauseKeys = new Set(configuredVercelSchedules.filter(isFantraxAccessPause).map(entry => entry.latestReceiptKey));
  // One plain line in the Vercel schedules below; never suppress any earlier real failure.
  const exceptionLines = Array.from(audits.filter((row) => row.status !== "failure" && label(row) !== "OK" &&
    !(fantraxAccessPauseKeys.has(row.key) && row.routePath === FANTRAX_ROUTE && row.status === "skipped" &&
      row.reason === FANTRAX_REGULAR_ACCESS_PAUSE_REASON)).reduce((byCause, row) => {
    const cause = details(row)[0] ?? (nearLimit(row) ? `${formatExecutionDuration(row.durationMs)} of ${formatExecutionDuration((isNearRepositoryLimit(row.durationMs, row.repositoryLimitMs ?? null) ? row.repositoryLimitMs : row.runtimeBudgetMs) ?? null)}` : "");
    const key = `${label(row)}|${cause}`;
    const entry = byCause.get(key) ?? { label: label(row), cause, jobs: [] as string[] };
    if (!entry.jobs.includes(row.jobName)) entry.jobs.push(row.jobName);
    byCause.set(key, entry);
    return byCause;
  }, new Map<string, { label: string; cause: string; jobs: string[] }>()).values())
    .sort((a, b) => LABEL_ORDER.indexOf(a.label) - LABEL_ORDER.indexOf(b.label));
  const silentVercelRuns = configuredVercelSchedules.filter((entry) => entry.evidence?.state === "no_evidence");
  const healthyCount = audits.filter((row) => row.status !== "failure" && label(row) === "OK").length;

  const renderFailure = (group: FailureGroup) => {
    const row = group.latest;
    const noWrites = row.routePath === "/api/v1/db/cron-report";
    const causes = Array.from(new Set(group.rows.flatMap(details)));
    const samples = Array.from(new Set(group.rows.flatMap((entry) => entry.failedRowSamples)));
    const metrics = [
      row.durationMs != null ? `Elapsed: ${formatExecutionDuration(row.durationMs)}` : null,
      noWrites ? null : `Upserted: ${number(row.rowsUpserted)}`,
      noWrites ? null : `Error rows: ${number(row.failedRows)}`,
    ].filter(Boolean).join(" · ");
    return <div key={group.jobName} style={{ padding: "12px 14px", marginBottom: 10, border: "1px solid #E1E3E0", borderLeft: `3px solid ${red}`, borderRadius: 8, backgroundColor: "#FFFFFF", overflowWrap: "anywhere" }}>
      <div><strong style={{ color: red, fontSize: 12, marginRight: 8 }}>FAIL</strong>{" "}<strong style={{ fontSize: 15 }}>{group.jobName}</strong>
        {receiptsOf(group) ? <span style={muted}> · {receipts(receiptsOf(group)!.failed)} in 24 h (first {reportLocal(receiptsOf(group)!.firstAt)}){routeVariants(group) > 1 ? ` · ${routeVariants(group)} routes` : ""}</span>
          : group.rows.length > 1 ? <span style={muted}> · {group.rows.length} failures</span> : null}
        {nearLimit(row) ? <strong style={{ color: amber, fontSize: 12 }}> · {isNearRepositoryLimit(row.durationMs, row.repositoryLimitMs ?? null) ? "NEAR LIMIT" : "NEAR BUDGET"}</strong> : null}</div>
      <div style={muted}>{localOf(row.runTimeDisplay)}{row.route && row.route !== row.jobName ? ` · ${row.method ?? ""} ${row.route}` : ""}</div>
      {causes.length > 0 ? causes.slice(0, 2).map((cause, index) => <div key={index} style={{ fontSize: 13, color: red, marginTop: 4 }}>{clean(cause)}</div>)
        : <div style={{ fontSize: 13, color: red, marginTop: 4 }}>No error message recorded; check the execution logs.</div>}
      {causes.length > 2 ? <div style={muted}>+{causes.length - 2} other error{causes.length === 3 ? "" : "s"}</div> : null}
      {samples.length > 0 ? <div style={{ ...muted, marginTop: 4 }}>Evidence: {samples.slice(0, 2).map((sample) => concise(sample)).join("; ")}</div> : null}
      {row.failedOperations != null && row.failedOperations > 0 ? <div style={{ color: red, fontSize: 13 }}>{row.failedOperations} failed operations; error-row count unknown.</div> : null}
      {metrics ? <div style={{ ...muted, marginTop: 4 }}>{metrics}{row.runtimeBudgetMs != null ? ` · Reported operation budget: ${formatExecutionDuration(row.runtimeBudgetMs)}` : ""}</div> : null}
      <div style={muted}>Last recorded success: {group.lastSuccess ? localOf(group.lastSuccess) : "Unknown; no matching success observed in the reported lookback."}</div>
      {row.lastNormalSkip ? <div style={muted}>Last normal skip: {localOf(row.lastNormalSkip.display)}{row.lastNormalSkip.reason ? ` (${row.lastNormalSkip.reason})` : ""}</div> : null}
      {/* Display only: a verified recovery never moves the card or changes the headline. */}
      {recoveryByJob && recoveryText(group, false) ? <div style={muted}>{recoveryText(group, false).slice(3)}</div> : null}
    </div>;
  };

  const sectionTitle = (title: string) => <h2 style={{ fontSize: 16, margin: "22px 0 10px" }}>{title}</h2>;
  const hasFailures = summary.auditFailures > 0 || (summary.cronFailures ?? 0) > 0;
  // The last receipt may be newer than the failure shown after the alert cap.
  const successGap = (group: FailureGroup) =>
    (isoOf(group.lastSuccess) ?? 0) - Date.parse(receiptsOf(group)?.lastAt ?? group.latest.runTimeDisplay.split(" / ")[0]);
  const allSucceededLater = hasFailures && openFailures.length === 0 && recovered.length > 0 &&
    !(summary.omittedFailureObservations ?? 0) && !(summary.cronFailures ?? 0) &&
    recovered.every((group) => successGap(group) > 0);
  const allRecovered = allSucceededLater && recovered.every((group) => {
    const proof = recoveryByJob?.get(group.jobName);
    return proof && proof.unrecordedFailures === 0 && proof.scopes.length > 0 &&
      proof.scopes.every((scope) => scope.verdict !== "unverified" && scope.at);
  });
  const recoveryHeadline = allRecovered ? "Earlier failures have recovered." : "Later runs succeeded; recovery unverified.";
  const goalieCoverageNeedsAttention = goalieFreshness && ["warning", "critical", "unknown"].includes(goalieFreshness.status);
  const headline = hasFailures && !allSucceededLater ? "Failures need attention." : forgeServing?.status === "critical" ? "FORGE projections are not being served." : goalieCoverageNeedsAttention ? "Goalie coverage needs attention." : pollerHealth?.status === "critical" ? "The X poller needs attention." : allSucceededLater ? recoveryHeadline : audits.length === 0 ? "Execution health is unknown." : !totalsComplete ? "Coverage needs attention." : exceptionLines.length > 0 ? "A few jobs need a look." : "Runs look healthy.";

  const recoveredLine = (group: FailureGroup) => {
    const receipt = receiptsOf(group);
    const success = localOf(group.lastSuccess!);
    if (!receipt) return ` · failed ${localOf(group.latest.runTimeDisplay)}${group.rows.length > 1 ? ` (${group.rows.length}×)` : ""} · OK ${success}`;
    const failed = ` · ${receipts(receipt.failed)} · last failed ${reportLocal(receipt.lastAt)}`;
    const gap = successGap(group);
    if (gap > 0 && !recoveryByJob) return `${failed} · a later run succeeded ${success}`;
    return `${failed} · last success ${success}${gap < 0 ? " (before that failure)" : ""}${recoveryText(group, gap > 0)}`;
  };

  return <div style={{ backgroundColor: "#F7F7F2", fontFamily: "Arial, sans-serif", fontSize: 14, lineHeight: 1.5, color: "#202020", maxWidth: 640, margin: "0 auto", padding: 20 }}>
    <div style={{ borderTop: "4px solid #B45309", paddingTop: 16 }}>
      <div style={{ fontSize: 12, letterSpacing: "0.08em", fontWeight: 700, color: "#555950" }}>FHFH <span style={{ color: "#73766E", fontWeight: 400 }}> / OPERATIONS</span></div>
      <div style={{ ...muted, marginTop: 20 }}>Daily Cron Briefing</div>
      <h1 style={{ fontSize: 26, lineHeight: 1.15, letterSpacing: "-0.02em", margin: "6px 0 10px" }}>{headline}</h1>
      <div style={muted}>{localOf(formatReportTime(sinceDate))}{untilDate ? ` through ${localOf(formatReportTime(untilDate))}` : ""}</div>
    </div>
    {summary.scheduledJobs != null ? <div style={{ margin: "14px 0", fontSize: 14 }}>
      <strong>{`Due pg_cron jobs at the required slot — ${summary.jobsFailingLast ?? 0} of ${summary.scheduledJobs} failed`}</strong>
      <span style={muted}>{` · ${summary.jobsMissingLast ?? 0} missing · ${summary.jobsUnknownLast ?? 0} unknown${summary.jobsSkippedLast ? ` · ${summary.jobsSkippedLast} skipped` : ""} · ${summary.jobsOkLast ?? 0} succeeded`}</span>
    </div> : null}
    <div>{totalsComplete ? "Past 24 hours" : "Past 24 hours (observed counts only, totals unknown)"} — {summary.auditFailures} failed audit receipt{summary.auditFailures === 1 ? "" : "s"}
      {summary.cronFailures == null ? " · failed scheduler receipt count unknown" : ` · ${summary.cronFailures} failed scheduler receipt${summary.cronFailures === 1 ? "" : "s"}`}</div>
    {globalWarnings.length > 0 || !totalsComplete ? <div style={{ margin: "16px 0", padding: "10px 14px", borderLeft: "3px solid #B45309", backgroundColor: "#FFF5DE", borderRadius: 6, color: "#783F10" }}>
      <strong style={{ fontSize: 13 }}>Telemetry coverage incomplete; totals unknown.</strong>
      {globalWarnings.map((warning, index) => <div key={index} style={{ fontSize: 12, marginTop: 4 }}>{concise(warning)}</div>)}
      <div style={{ fontSize: 12, marginTop: 4 }}>Missing receipts do not establish success.</div>
    </div> : null}

    {forgeServing ? <ForgeServingSection health={forgeServing} /> : null}

    {goalieFreshness ? <div style={{ margin: "16px 0", fontSize: 13 }}>
      <strong>NST goalie coverage: {goalieFreshness.status.replace("_", " ").toUpperCase()}</strong>
      <div>Through {goalieFreshness.cutoffDate}: {number(goalieFreshness.matched)} of {number(goalieFreshness.expected)} retained WGO goalie-games have HD data.</div>
      {goalieFreshness.missing.length > 0 ? <div style={{ color: red }}>{goalieFreshness.missing.length} missing or incomplete; oldest gap {goalieFreshness.oldestGap}.</div> : null}
      {goalieFreshness.checkpoint ? <div>
        <div>Catch-up: {goalieFreshness.checkpoint.status}; {number(goalieFreshness.checkpoint.pending)} pending, {number(goalieFreshness.checkpoint.held)} held; no-progress windows: {number(goalieFreshness.checkpoint.noProgressWindows)}.</div>
        {goalieFreshness.checkpoint.datasets.filter(dataset => dataset.pending + dataset.held + dataset.inFlight > 0).map(dataset =>
          <div key={dataset.dataset}>{dataset.dataset}: {dataset.pending} pending, {dataset.inFlight} in flight, {dataset.held} held.</div>)}
      </div> : null}
      {goalieFreshness.warnings.map((warning, index) => <div key={index} style={muted}>{warning}</div>)}
    </div> : null}

    {teamStatsWarning ? <div data-team-stats-warning="true" style={{ margin: "16px 0", fontSize: 13, color: teamStatsWarning.warning ? amber : undefined }}>
      <strong>NST team coverage</strong>
      {teamStatsWarning.lines.map((line, index) => <div key={index}>{line}</div>)}
    </div> : null}

    {rollingCatchup.map((entry) => <div key={entry.day} style={{ margin: "16px 0", fontSize: 13, color: entry.result === "alarm" ? red : undefined }}>{entry.text}</div>)}

    {skaterAlarms ? <>
      <div data-skater-alarm="gaps" style={{ margin: "16px 0", fontSize: 13, color: skaterAlarms.gapsRecentAlarm ? red : undefined }}>{skaterAlarms.gaps}</div>
      <div data-skater-alarm="totals" style={{ margin: "16px 0", fontSize: 13 }}>{skaterAlarms.totals}</div>
      {skaterAlarms.coverage ? <div data-daily-source-coverage="true" style={{ margin: "16px 0", fontSize: 13, color: skaterAlarms.coverage.warning ? amber : undefined }}>
        {(skaterAlarms.coverage.displayLines??["Nightly data: could not be checked."]).map((line,index)=><div key={index}>
          {index===0&&line.startsWith("Nightly data:")?<><strong>Nightly data:</strong>{line.slice("Nightly data:".length)}</>:line}
        </div>)}
      </div> : null}
    </> : null}

    {pollerHealth ? <PollerHealthSection health={pollerHealth} /> : null}
    {tweetBacklog ? <TweetBacklogSection backlog={tweetBacklog} /> : null}

    {openFailures.length > 0 ? <>
      {sectionTitle("Needs attention")}
      {openFailures.map(renderFailure)}
      <div style={muted}><a href="https://vercel.com/fhfhockeydevs-projects/fhfhockey/logs" style={{ color: "#1D4ED8" }}>Inspect execution logs (sign in)</a> · search by route and the time shown.</div>
    </> : null}
    {!receiptCounts && (summary.omittedFailureObservations ?? 0) > 0 ? <p style={{ color: red, fontSize: 13 }}>The 24-hour counts include {summary.omittedFailureObservations} failed observation{summary.omittedFailureObservations === 1 ? "" : "s"} omitted from the job groups. Recovery status unknown.</p> : null}

    {recovered.length > 0 ? <>
      {sectionTitle("Recovered since failing")}
      {recovered.map((group) => <div key={group.jobName} style={{ fontSize: 13, padding: "6px 0", borderBottom: "1px solid #E1E3E0", overflowWrap: "anywhere" }}>
        <strong>{group.jobName}</strong>
        <span style={muted}>{recoveredLine(group)}</span>
        {details(group.latest)[0] ? <div style={muted}>{concise(details(group.latest)[0], 140)}</div> : null}
      </div>)}
      {receiptCounts ? <div style={{ ...muted, marginTop: 6 }}>A later success does not show that the failed work was redone; queue-backed jobs may have dropped it.</div> : null}
    </> : null}
    {receiptCounts ? <>
      {repeatFailures.length > 0 ? <p style={{ ...muted, fontSize: 13 }}>Repeat failures included above: {repeatFailures.map((entry) => `${entry.jobName} ${entry.repeats.toLocaleString("en-US")}`).join(", ")}.</p> : null}
      {ungroupedCount > 0 ? <p style={{ color: red, fontSize: 13 }}>{receipts(ungroupedCount)} belong{ungroupedCount === 1 ? "s" : ""} to jobs not shown above: {ungroupedFailures.map((entry) => `${entry.jobName} ${entry.failed.toLocaleString("en-US")}`).join(", ")}.</p> : null}
      {unitemizedFailures > 0 ? <p style={{ color: red, fontSize: 13 }}>The 24-hour counts include {unitemizedFailures} failed observation{unitemizedFailures === 1 ? "" : "s"} not itemized by job. Recovery status unknown.</p> : null}
    </> : null}

    {exceptionLines.length > 0 ? <>
      {sectionTitle("Worth a look")}
      {exceptionLines.map((line) => <div key={`${line.label}|${line.cause}`} style={{ fontSize: 13, padding: "6px 0", borderBottom: "1px solid #E1E3E0", overflowWrap: "anywhere" }}>
        <strong style={{ color: amber, fontSize: 12, marginRight: 6 }}>{line.label}</strong>
        <strong>{line.jobs.join(", ")}</strong>
        {line.cause ? <div style={muted}>{concise(line.cause, 260)}</div> : null}
      </div>)}
    </> : null}

    {silentVercelRuns.length > 0 ? <div style={{ fontSize: 13, margin: "16px 0", padding: "10px 14px", borderLeft: `4px solid ${amber}`, borderRadius: "4px 6px 6px 4px", backgroundColor: "#FFF5DE", overflowWrap: "anywhere" }}>
      <strong style={{ color: amber }}>NO EVIDENCE</strong> that {silentVercelRuns.length === 1 ? "a due Vercel job" : `${silentVercelRuns.length} due Vercel jobs`} ran. This is a warning, not a failure: the job may have run without leaving a receipt.
      {allVercelRunsSilent(configuredVercelSchedules.flatMap((entry) => entry.evidence ?? []))
        ? <div style={{ marginTop: 4 }}>No receipt for the latest due run of any Vercel job. Check whether cron jobs are switched off for the whole project in Vercel.</div> : null}
      {silentVercelRuns.map((entry) => <div key={`${entry.route}|${entry.schedule}`} style={{ marginTop: 4 }}>{entry.route} · due {reportLocal(entry.evidence!.lastDueAt!)}{entry.evidence!.dueRuns > 1 ? ` · ${entry.evidence!.recordedRuns.toLocaleString("en-US")} of ${entry.evidence!.dueRuns.toLocaleString("en-US")} runs recorded in 24 h` : ""}</div>)}
    </div> : null}
    {configuredVercelSchedules.length > 0 ? <div style={{ ...muted, marginTop: 18 }}>
      <strong>{configuredVercelSchedules.length} configured Vercel schedules; activation unverified.</strong>
      <div>These callers are outside the pg_cron job denominator. A receipt near the due time shows a run was recorded, not that Vercel started it.</div>
      {configuredVercelSchedules.map((entry) => <div key={`${entry.route}|${entry.schedule}`} style={{ overflowWrap: "anywhere" }}>{isFantraxAccessPause(entry)
        ? <>Fantrax scheduled refresh paused: regular-league API access unavailable. Saved settings unchanged. · {entry.receiptCount ?? 0} matching receipts; scheduled execution unverified</>
        : <>{entry.route} · {entry.schedule} UTC · {entry.evidence ? `${VERCEL_STATE[entry.evidence.state]}${entry.evidence.reason ? ` (${entry.evidence.reason})` : ""} · ` : ""}{entry.receiptCount ?? 0} matching receipts; {entry.latestReceiptStatus ?? "unknown"} observed, scheduled execution unverified</>}</div>)}
    </div> : null}
    {edgeFunctionDispatches.length > 0 ? <div style={{ ...muted, marginTop: 18 }}>
      <strong>Supabase Edge Functions queued by pg_cron</strong>
      <div>pg_cron confirms each request was queued. These functions write no cron_job_audit row, so their results are not counted here.</div>
      {edgeFunctionDispatches.map((entry) => <div key={entry.jobName} style={{ overflowWrap: "anywhere", color: entry.failed > 0 ? red : undefined }}>
        {entry.jobName} · {entry.queued.toLocaleString("en-US")} queued{entry.failed > 0 ? ` · ${entry.failed} failed to queue` : ""}{entry.latestAt ? ` · latest ${localOf(formatReportTime(entry.latestAt))}` : ""}</div>)}
    </div> : null}
    <p style={{ ...muted, marginTop: 18 }}>{healthyCount} healthy job{healthyCount === 1 ? "" : "s"}; not listed individually.</p>
    {audits.length === 0 ? <p>No job observations available.</p> : null}

    <div style={{ ...muted, borderTop: "1px solid #D9DDD4", paddingTop: 14, marginTop: 16 }}>
      <div>{summary.auditRuns} audit runs · {summary.auditSuccesses} successful
        {` · ${summary.auditSkipped ?? 0} skipped`}
        {` · Upserts: ${summary.metricRowsKnown === 0 ? "total unknown (0 confirmed observations)" : `${summary.totalRowsUpserted.toLocaleString("en-US")}${writeTotalKnown ? "" : " observed; total unknown"}`}`}
        {` · Error rows: ${errorTotalKnown ? `${summary.totalFailedRows.toLocaleString("en-US")} explicitly reported` : `total unknown (${summary.totalFailedRows.toLocaleString("en-US")} observed in ${summary.metricErrorsKnown ?? 0}/${metricJobs ?? "unknown"} applicable job receipts)`}`}
      </div>
      {successHistory ? <div style={{ marginTop: 4 }}>Success lookback {successHistory.since} – {successHistory.until}. {successHistory.complete ? "No match means unknown, not never succeeded." : "Lookup incomplete; latest success is unverified."}{successHistory.error ? ` Reason: ${concise(successHistory.error)}.` : ""}</div> : null}
      <div style={{ marginTop: 4 }}>UTC window {sinceDate}{untilDate ? ` – ${untilDate}` : ""}. Counts are observations, not a transactional snapshot.</div>
    </div>
  </div>;
};
