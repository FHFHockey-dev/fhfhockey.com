import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderAsync } from "@react-email/render";
import { describe, expect, it } from "vitest";

import { CronAuditEmail } from "components/CronReportEmail/CronAuditEmail";

describe("CronAuditEmail", () => {
  it("renders independent team coverage without changing any other report content", () => {
    const props = { audits: [], sinceDate: "2026-11-01T13:00:00Z",
      summary: { auditRuns: 1, auditSuccesses: 1, auditFailures: 0, auditUnknown: 0,
        totalRowsUpserted: 0, totalFailedRows: 0 } };
    const before = renderToStaticMarkup(<CronAuditEmail {...props} />);
    const html = renderToStaticMarkup(<CronAuditEmail {...props}
      teamStatsWarning={{ lines: ["nst_team_all: newest complete played day 2026-10-20; 11 played days behind.", "nst_team_all frozen; newest stored day 2026-10-21.", "nst_team_pp: manual fill needed for 2026-10-01."], warning: true }} />);
    expect(html).toContain("2026-10-21");
    expect(html).toContain("manual fill needed");
    const inserted = html.match(/<div data-team-stats-warning="true"[^>]*>.*?<\/div><\/div>/)?.[0];
    expect(inserted).toBeDefined();
    expect(html.replace(inserted!, "")).toBe(before);
  });

  it("adds only the two skater alarm lines to existing report HTML", () => {
    const props = { audits: [], sinceDate: "2026-11-01T13:00:00Z",
      summary: { auditRuns: 0, auditSuccesses: 0, auditFailures: 0, auditUnknown: 0,
        totalRowsUpserted: 0, totalFailedRows: 0 } };
    const existing = renderToStaticMarkup(<CronAuditEmail {...props} />);
    const withAlarms = renderToStaticMarkup(<CronAuditEmail {...props} skaterAlarms={{
      gaps: "NST skater source gaps: 2026-10-04, 2026-10-05, 2026-10-06: 5v5 counts.",
      totals: "NHL skater season totals: couldn't be checked.", gapsRecentAlarm: false
    }} />);
    const additions = withAlarms.match(/<div data-skater-alarm="(?:gaps|totals)"[^>]*>[^<]*<\/div>/g);
    expect(additions).toHaveLength(2);
    expect(additions?.[0]).toContain("2026-10-04");
    expect(additions?.[1]).toContain("couldn&#x27;t be checked");
    expect(withAlarms.replace(/<div data-skater-alarm="(?:gaps|totals)"[^>]*>[^<]*<\/div>/g, "")).toBe(existing);
  });
  it("adds one compact Nightly data block, not the underlying coverage log, and leaves other email content unchanged",()=>{
    const props={audits:[],sinceDate:"2026-11-01T13:00:00Z",summary:{auditRuns:1,auditSuccesses:1,auditFailures:0,auditUnknown:0,totalRowsUpserted:0,totalFailedRows:0}};
    const alarms={gaps:"old gaps",totals:"old totals",gapsRecentAlarm:false};
    const before=renderToStaticMarkup(<CronAuditEmail {...props} skaterAlarms={alarms}/>);
    const after=renderToStaticMarkup(<CronAuditEmail {...props} skaterAlarms={{...alarms,coverage:{warning:true,lines:["underlying count only; not finality"],displayLines:["Nightly data: 16 of 17 tables complete through Thu, Dec 31; 1 needs attention.","Power-play timeframes (pp_timeframes): missing Thu, Dec 31."]}}}/>);
    expect(after).toContain("Nightly data");
    expect(after).toContain("Power-play timeframes (pp_timeframes): missing Thu, Dec 31.");
    expect(after).not.toContain("underlying count only");
    const start=after.indexOf('<div data-daily-source-coverage="true"');
    const end=after.indexOf("</div></div>",start);
    const added=start>=0&&end>=0?after.slice(start,end+"</div></div>".length):undefined;
    expect(added).toBeDefined();
    expect(added).toMatch(/color:/);
    expect(after.replace(added!,"")).toBe(before);
  });
  it("complete and neutral special-team summaries use one line without yellow",()=>{
    const props={audits:[],sinceDate:"2026-11-01T13:00:00Z",summary:{auditRuns:1,auditSuccesses:1,auditFailures:0,auditUnknown:0,totalRowsUpserted:0,totalFailedRows:0}};
    for(const message of ["Nightly data: all 17 tables complete through Thu, Dec 31.","Nightly data: 15 of 17 tables complete through Dec 31; 2 cannot be checked fully (nights without a power play)."]){
      const result=render(<CronAuditEmail {...props} skaterAlarms={{gaps:"old gaps",totals:"old totals",gapsRecentAlarm:false,coverage:{warning:false,lines:["raw details"],displayLines:[message]}}}/>);
      const block=result.container.querySelector("[data-daily-source-coverage]")!;
      expect(block.textContent).toBe(message);
      expect(block.getAttribute("style")).not.toContain("color:");
      result.unmount();
    }
  });
  it.each([true, false])("colors only the gap line, preserving the rest of the email (recent=%s)", recent => {
    const props = { audits: [], sinceDate: "2026-11-01T13:00:00Z",
      summary: { auditRuns: 0, auditSuccesses: 0, auditFailures: 0, auditUnknown: 0,
        totalRowsUpserted: 0, totalFailedRows: 0 } };
    const old = renderToStaticMarkup(<CronAuditEmail {...props} />);
    const html = renderToStaticMarkup(<CronAuditEmail {...props} skaterAlarms={{
      gaps: "NST gap", totals: "NHL totals", gapsRecentAlarm: recent
    }} />);
    const lines = html.match(/<div data-skater-alarm="(?:gaps|totals)"[^>]*>[^<]*<\/div>/g);
    expect(lines).toHaveLength(2);
    expect(lines?.[0].includes("color:#991B1B")).toBe(recent);
    expect(lines?.[1].includes("color:")).toBe(false);
    expect(html.replace(/<div data-skater-alarm="(?:gaps|totals)"[^>]*>[^<]*<\/div>/g, "")).toBe(old);
  });
  it("labels intentional skips separately without treating a later skip as recovery", () => {
    const base = { key: "", label: "forecast", jobName: "forecast", runTimeDisplay: "2026-11-13T12:00:00Z",
      method: "POST", route: "/forecast", routePath: "/forecast", targetTable: null,
      statusCode: 200, durationMs: 100, rowsUpserted: null, rowsAffected: null, failedRows: null,
      reason: null, lastKnownSuccessDisplay: "2026-11-12T12:00:00Z", failedRowSamples: [] };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-11-12T13:00:00Z"
      summary={{ auditRuns: 3, auditSuccesses: 0, auditFailures: 1, auditSkipped: 1, auditUnknown: 1,
        totalRowsUpserted: 0, totalFailedRows: 0 }}
      audits={[
        { ...base, key: "failed", status: "failure", reason: "write failed" },
        { ...base, key: "skip", status: "skipped", runTimeDisplay: "2026-11-13T12:05:00Z", reason: "no_production_model" },
        { ...base, key: "unknown", jobName: "unproven", status: "unknown",
          missingObservationWarnings: ["Operation was skipped or produced no output"] },
      ]} />);
    expect(html).toContain(">SKIPPED</strong>");
    expect(html).toContain(">UNKNOWN</strong>");
    expect(html).toContain("no_production_model");
    expect(html).toContain("1 skipped");
    expect(html).toContain("Failures need attention.");
    expect(html).not.toContain("Earlier failures have recovered.");
    expect(html).not.toContain("SKIPPED / NO OUTPUT");
  });

  it("shows missing HD coverage independently from execution health", () => {
    const html = renderToStaticMarkup(<CronAuditEmail audits={[]} sinceDate="2026-11-01T13:00:00Z"
      summary={{ auditRuns: 0, auditSuccesses: 0, auditFailures: 0, auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0 }}
      goalieFreshness={{ status: "critical", checkedAt: "2026-11-01T13:00:00Z", cutoffDate: "2026-10-31", expected: 60, matched: 59,
        missing: [{ season: "20262027", goalieId: 1, date: "2026-10-28", reason: "missing_hd" }], oldestGap: "2026-10-28",
        latestExpectedDate: "2026-10-31", latestCompleteDate: "2026-10-31", perDate: [], warnings: ["Writer audit is missing."], checkpoint: { status: "critical", pending: 2, held: 1, inFlight: 0, noProgressWindows: 2, lastCommitAt: null, datasets: [{ dataset: "ppRates", pending: 2, held: 1, inFlight: 0, complete: 0 }] } }} />);
    expect(html).toContain("NST goalie coverage: CRITICAL");
    expect(html).toContain("59 of 60 retained WGO goalie-games");
    expect(html).toContain("oldest gap 2026-10-28");
    expect(html).toContain("Writer audit is missing.");
    expect(html).toContain("Catch-up: critical; 2 pending, 1 held; no-progress windows: 2");
    expect(html).toContain("ppRates");
  });
  it("keeps a planned continuation visible as in progress", () => {
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-10-20T00:00:00Z"
      summary={{ auditRuns: 1, auditSuccesses: 0, auditFailures: 0, auditUnknown: 0, totalRowsUpserted: 1, totalFailedRows: 0 }}
      audits={[{ key: "continued", label: "rolling", jobName: "rolling-in-progress", status: "continued",
        runTimeDisplay: "UTC", method: "GET", route: "/rolling", routePath: "/rolling", targetTable: null,
        statusCode: 207, durationMs: 180000, rowsUpserted: 1, rowsAffected: 1, failedRows: 0,
        reason: "Resumes at the next cursor.", lastKnownSuccessDisplay: null, failedRowSamples: [] }]} />);
    expect(html).toContain("CONTINUED / IN PROGRESS");
    expect(html).toContain("rolling-in-progress");
    expect(html).not.toContain(">OK</strong>");
    expect(html).not.toContain(">FAIL</strong>");
  });

  it("groups exceptions into short sections, hides healthy rows, and keeps disabled and runtime warnings explicit", () => {
    const base = { key: "", label: "job", jobName: "", status: "success" as const,
      runTimeDisplay: "UTC / EDT", method: "GET", route: "/job", routePath: "/job", targetTable: null,
      statusCode: 200, durationMs: 1000, rowsUpserted: 0, rowsAffected: 0, failedRows: 0,
      reason: null, lastKnownSuccessDisplay: null, failedRowSamples: [] };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-03-19T12:10:00.000Z"
      successHistory={{ since: "2026-02-18T12:10:00.000Z", until: "2026-03-20T12:10:00.000Z", complete: false, error: "page budget exceeded" }}
      summary={{ auditRuns: 8, auditSuccesses: 4, auditFailures: 1, auditUnknown: 2, totalRowsUpserted: 0, totalFailedRows: 2 }}
      audits={[
        { ...base, key: "failed", jobName: "failed-job", status: "failure" },
        { ...base, key: "missing", jobName: "missing-job", status: "unknown", missingObservationWarnings: ["No cron or audit observation matched this scheduled slot."] },
        { ...base, key: "gap", jobName: "gap-job", status: "unknown" },
        { ...base, key: "disabled", jobName: "disabled-job", status: "disabled" },
        { ...base, key: "partial", jobName: "partial-job", failedRows: 2 },
        { ...base, key: "skipped", jobName: "skipped-job", status: "unknown", missingObservationWarnings: ["Operation was skipped or produced no output"] },
        { ...base, key: "near", jobName: "near-job", durationMs: 218000, repositoryLimitMs: 240000 },
        { ...base, key: "healthy", jobName: "healthy-job" },
      ]} />);
    expect(html.match(/<h2 /g)).toHaveLength(2);
    expect(html.indexOf("Needs attention")).toBeLessThan(html.indexOf("Worth a look"));
    expect(html.indexOf("missing-job")).toBeLessThan(html.indexOf("disabled-job"));
    for (const name of ["failed-job", "missing-job", "gap-job", "disabled-job", "partial-job", "skipped-job", "near-job"]) {
      expect(html.match(new RegExp(name, "g"))).toHaveLength(1);
    }
    expect(html).not.toContain("healthy-job");
    expect(html).toContain("DISABLED");
    expect(html).toContain("NEAR LIMIT");
    expect(html).toContain("1 healthy job;");
    expect(html).toContain("PARTIAL");
    expect(html).toContain("Last recorded success: Unknown;");
    expect(html).toContain("Success lookback 2026-02-18");
    expect(html).toContain("Lookup incomplete; latest success is unverified");
  });

  it("does not present an undated static benchmark as evidence about a current receipt", () => {
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-10-03T15:55:00Z"
      summary={{ auditRuns: 1, auditSuccesses: 0, auditFailures: 1, auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0 }}
      audits={[{ key: "season", label: "season", jobName: "update-season-stats-current-season", status: "failure",
        runTimeDisplay: "2026-10-04T10:20:03Z / 6:20 AM EDT", durationMs: 2000,
        method: "GET", route: "/api/v1/db/update-season-stats", routePath: "/api/v1/db/update-season-stats",
        targetTable: null, statusCode: 500, rowsUpserted: null, rowsAffected: null, failedRows: null,
        reason: "Actual upstream request failed", lastKnownSuccessDisplay: null, failedRowSamples: [],
        benchmarkAnnotations: [{ kind: "bottleneck", note: "Route still hangs past the 180s validation probe" }] }]} />);
    expect(html).toContain("Actual upstream request failed");
    expect(html).toContain("2s");
    expect(html).not.toContain("hangs past");
    expect(html).not.toContain("Benchmark:");
  });

  it("orders exceptions first, shows each job once, and emits a source warning once", () => {
    const base = { runTimeDisplay: "EDT", method: "GET", route: "/example", routePath: "/example", targetTable: null,
      statusCode: 200, durationMs: 499, rowsUpserted: null, rowsAffected: 800, failedRows: null,
      reason: null, lastKnownSuccessDisplay: null, failedRowSamples: [],
      missingObservationWarnings: ["Telemetry source unavailable: cron_job_report."] };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-10-03T00:00:00Z" totalsComplete={false}
      summary={{ scheduledJobs: 4, metricRowsKnown: 0, metricErrorsKnown: 0, auditRuns: 3, auditSuccesses: 2, auditFailures: 1, auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0 }}
      audits={[
        { ...base, key: "healthy", jobName: "healthy-job", label: "healthy", status: "success" },
        { ...base, key: "near", jobName: "near-job", label: "near", status: "success", durationMs: 218000, repositoryLimitMs: 240000 },
        { ...base, key: "failed", jobName: "failed-job", label: "failed", status: "failure", reason: "database timeout" },
        { ...base, key: "missing", jobName: "missing-job", label: "missing", status: "unknown", missingObservationWarnings: ["No cron or audit observation matched this scheduled slot."] },
      ]} />);
    expect(html.indexOf("failed-job")).toBeLessThan(html.indexOf("near-job"));
    expect(html).toContain("NEAR LIMIT");
    expect(html).not.toContain("healthy-job");
    expect(html.match(/Telemetry source unavailable: cron_job_report/g)).toHaveLength(1);
    expect(html).toContain("total unknown (0 confirmed observations)");
    expect(html).not.toContain(">800<");
    expect(html).not.toContain("<th");
    expect(html).toContain(">MISSING</strong>");
  });

  it("distinguishes unknown metrics, verified zero, non-writer N/A and failed operations", () => {
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-10-03T00:00:00Z"
      summary={{ auditRuns: 2, auditSuccesses: 1, auditFailures: 1, auditUnknown: 0, totalRowsUpserted: 741, totalFailedRows: 0 }}
      audits={[
        { key: "pbp", label: "PBP", jobName: "PBP", status: "failure", runTimeDisplay: "EDT", method: "GET", route: "/api/v1/db/update-PbP", routePath: "/api/v1/db/update-PbP", targetTable: null, statusCode: 500, durationMs: null, rowsUpserted: 741, rowsAffected: 741, failedRows: null, failedOperations: 1, reason: "Shift clock/duration mismatch", lastKnownSuccessDisplay: null, failedRowSamples: [] },
        { key: "report", label: "Report", jobName: "Report", status: "unknown", observedExecutionStatus: "success", runTimeDisplay: "EDT", method: "GET", route: "/api/v1/db/cron-report", routePath: "/api/v1/db/cron-report", targetTable: null, statusCode: 200, durationMs: 0, rowsUpserted: null, rowsAffected: null, failedRows: null, reason: null, lastKnownSuccessDisplay: null, failedRowSamples: [] },
      ]} />);
    expect(html).toContain("Upserted: 741 · Error rows: Unknown");
    expect(html).not.toContain("N/A");
    expect(html).toContain("1 failed operations; error-row count unknown.");
  });

  it("renders compact execution metrics and retains concise failure evidence", () => {
    render(<CronAuditEmail sinceDate="2026-03-20T03:00:00.000Z"
      summary={{ auditRuns: 1, auditSuccesses: 0, auditFailures: 1, auditUnknown: 0, totalRowsUpserted: 8, totalFailedRows: 2 }}
      audits={[{ key: "audit-1", label: "projection", jobName: "projection", status: "failure", runTimeDisplay: "EDT", method: "POST", route: "/projection", routePath: "/projection", targetTable: null, statusCode: 500, durationMs: 301000, repositoryLimitMs: 240000, rowsUpserted: 8, rowsAffected: 8, failedRows: 2, reason: "preflight gate failed", lastKnownSuccessDisplay: "yesterday", failedRowSamples: ["table: goalie_start_projections"] }]} />);
    expect(screen.getByText(/Elapsed: 5m 1s/)).toBeTruthy();
    expect(screen.getByText(/NEAR LIMIT/)).toBeTruthy();
    expect(screen.getByText("preflight gate failed")).toBeTruthy();
    expect(screen.getByText(/table: goalie_start_projections/)).toBeTruthy();
    expect(screen.queryByText(/deployed override unverified/)).toBeNull();
  });

  it("summarizes clean successful jobs without listing individual receipts", () => {
    render(
      <CronAuditEmail
        sinceDate="2026-03-20T03:00:00.000Z"
        summary={{
          auditRuns: 1,
          auditSuccesses: 1,
          auditFailures: 0,
          auditUnknown: 0,
          totalRowsUpserted: 12,
          totalFailedRows: 0
        }}
        audits={[
          {
            key: "audit-ok",
            label: "/api/v1/db/update-teams",
            jobName: "update-teams-job",
            status: "success",
            runTimeDisplay: "3/20/2026, 12:00:00 AM",
            method: "GET",
            route: "/api/v1/db/update-teams",
            routePath: "/api/v1/db/update-teams",
            targetTable: "teams",
            statusCode: 200,
            durationMs: 1000,
            rowsUpserted: 12,
            rowsAffected: 12,
            failedRows: 0,
            reason: null,
            lastKnownSuccessDisplay: "3/20/2026, 12:00:00 AM",
            failedRowSamples: []
          }
        ]}
      />
    );

    expect(screen.queryByText("update-teams-job")).toBeNull();
    expect(screen.getByText(/1 healthy job; not listed individually/)).toBeTruthy();
  });
  it("renders incomplete totals as unknown and retains observed failures", () => {
    const markup = renderToStaticMarkup(<CronAuditEmail
      sinceDate="2026-10-02T21:15:00.000Z" untilDate="2026-10-03T21:15:00.000Z"
      totalsComplete={false} fetchErrors={["statement timeout"]} audits={[]}
      summary={{ auditRuns: 0, auditSuccesses: 0, auditFailures: 0, auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0 }}
    />);
    expect(markup).toContain("Past 24 hours (observed counts only, totals unknown) — 0 failed audit receipts · failed scheduler receipt count unknown");
    expect(markup).toContain("EDT");
    expect(markup).not.toContain("No scheduled audit failures");
    expect(markup).toContain("statement timeout");
  });

  it("keeps ambiguous no-output warnings unknown without inferring an intentional skip", () => {
    const markup = renderToStaticMarkup(<CronAuditEmail
      sinceDate="2026-10-02T21:15:00.000Z"
      summary={{ auditRuns: 1, auditSuccesses: 0, auditFailures: 0, auditUnknown: 1, totalRowsUpserted: 0, totalFailedRows: 0 }}
      audits={[{ key: "skipped", label: "forecast", jobName: "forecast", status: "unknown", runTimeDisplay: "EDT",
        method: "GET", route: "/forecast", routePath: "/forecast", targetTable: "forecasts", statusCode: 200,
        durationMs: 100, rowsUpserted: 0, rowsAffected: 0, failedRows: 0, reason: "serving gate skipped", lastKnownSuccessDisplay: null,
        failedRowSamples: [], missingObservationWarnings: ["Operation was skipped or produced no output"] }]}
    />);
    expect(markup).toContain(">UNKNOWN</strong>");
    expect(markup).not.toContain(">SKIPPED</strong>");
    expect(markup).toContain("serving gate skipped");
  });

  it("never prints a green no-failures assertion when omitted failures exist", () => {
    const markup = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-03-20T12:00:00.000Z" audits={[]}
      summary={{ auditRuns: 3, auditSuccesses: 1, auditFailures: 1, auditUnknown: 1, omittedFailureObservations: 1, totalRowsUpserted: 1, totalFailedRows: 0 }} />);
    expect(markup).not.toContain("No scheduled audit failures");
    expect(markup).toContain("1 failed observation omitted from the job groups. Recovery status unknown.");
    expect(markup).toContain("not a transactional snapshot");
  });

  it("includes extra SQL failure receipts in the summary and suppresses a green no-failures assertion", () => {
    const markup = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-03-20T12:00:00.000Z" audits={[]}
      summary={{ auditRuns: 1, auditSuccesses: 1, auditFailures: 0, cronFailures: 1, auditUnknown: 0, totalRowsUpserted: 1, totalFailedRows: 0 }} />);
    expect(markup).not.toContain("No scheduled audit failures");
    expect(markup).toContain("0 failed audit receipts · 1 failed scheduler receipt");
  });

  it("drops per-row timing boilerplate, keeps readable failure metrics and unknown overall row totals", async () => {
    const element = <CronAuditEmail sinceDate="2026-10-03T13:00:48.447Z" totalsComplete={false}
      summary={{ scheduledJobs: 56, metricRowsKnown: 3, metricErrorsKnown: 7, auditRuns: 6247, auditSuccesses: 6028, auditFailures: 212, auditUnknown: 7, totalRowsUpserted: 741, totalFailedRows: 0 }}
      audits={[{ key: "teams", label: "teams", jobName: "teams", status: "failure", observedExecutionStatus: "success", runTimeDisplay: "EDT", method: "GET", route: "/api/v1/db/update-teams", routePath: "/api/v1/db/update-teams", targetTable: "teams", statusCode: 200, durationMs: 351, timingProvenance: "Route audit timing receipt", repositoryLimitMs: 240000, rowsUpserted: null, rowsAffected: null, failedRows: null, reason: null, lastKnownSuccessDisplay: null, failedRowSamples: [] }]} />;
    const html = renderToStaticMarkup(element);
    expect(html).not.toContain("Repo route limit");
    expect(html).not.toContain("Route audit timing receipt");
    expect(html).toContain("Error rows: total unknown (0 observed in 7/56 applicable job receipts)");
    expect(html).not.toContain("0 explicitly reported");
    const text = await renderAsync(element, { plainText: true });
    expect(text).toContain("Elapsed: <1s");
    expect(text).toContain("Upserted: Unknown");
    expect(text).toContain("Error rows: Unknown");
    expect(text).not.toContain("Execution<1sUpserted");
  });

  it("retains the full concise cause, provides a diagnostic link, and distinguishes operation budget from repository limit", () => {
    const cause = "NST prior-season date pages return404. " + "Evidence preserved. ".repeat(10) + "Use a current-season startDate; requested2026-04-03, season starts2026-09-29.";
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-10-03T13:00:48.447Z"
      summary={{ auditRuns: 1, auditSuccesses: 0, auditFailures: 1, auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0 }}
      audits={[{ key: "pipeline", label: "pipeline", jobName: "pipeline", status: "failure", runTimeDisplay: "UTC / EDT", method: "GET", route: "/pipeline", routePath: "/pipeline", targetTable: null, statusCode: 500, durationMs: 195000, repositoryLimitMs: 240000, runtimeBudgetMs: 210000, timingProvenance: "Route audit timing receipt", rowsUpserted: null, rowsAffected: null, failedRows: null, reason: cause, lastKnownSuccessDisplay: null, failedRowSamples: [] }]} />);
    expect(html).toContain("season starts2026-09-29");
    expect(html).toContain("NEAR BUDGET");
    expect(html).toContain("Reported operation budget: 3m 30s");
    expect(html).toContain('href="https://vercel.com/fhfhockeydevs-projects/fhfhockey/logs"');
  });

  it("collapses repeat failures per job and lists recovered jobs on one line", () => {
    const base = { label: "job", method: "GET", route: "/job", routePath: "/job", targetTable: null, statusCode: 500,
      durationMs: 1000, rowsUpserted: null, rowsAffected: null, failedRows: null, failedRowSamples: [] };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-10-21T13:00:00Z"
      summary={{ auditRuns: 4, auditSuccesses: 1, auditFailures: 3, auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0 }}
      audits={[
        { ...base, key: "odds-1", jobName: "espn-odds", status: "failure", runTimeDisplay: "2026-10-22T11:34:01Z / 7:34 AM EDT", reason: "ESPN odds request failed with 403", lastKnownSuccessDisplay: null },
        { ...base, key: "odds-2", jobName: "espn-odds", status: "failure", runTimeDisplay: "2026-10-21T21:10:18Z / 5:10 PM EDT", reason: "ESPN odds request failed with 403", lastKnownSuccessDisplay: null },
        { ...base, key: "rolling", jobName: "rolling", status: "failure", runTimeDisplay: "2026-10-21T14:14:24Z / 10:14 AM EDT", reason: "Unauthorized.", lastKnownSuccessDisplay: "2026-10-21T14:19:15Z / 10:19 AM EDT" },
      ]} />);
    expect(html.match(/espn-odds/g)).toHaveLength(1);
    expect(html).toContain("2 failures");
    expect(html.match(/ESPN odds request failed with 403/g)).toHaveLength(1);
    expect(html.indexOf("Needs attention")).toBeLessThan(html.indexOf("Recovered since failing"));
    expect(html).toContain("failed 10:14 AM EDT · OK 10:19 AM EDT");
    expect(html).toContain("Failures need attention.");
  });

  it("shows failed receipt counts per group, itemizes repeats exactly and never calls a later success a recovery", () => {
    const base = { label: "job", method: "POST", targetTable: null, statusCode: 500, durationMs: 1000,
      rowsUpserted: null, rowsAffected: null, failedRows: null, failedRowSamples: [], reason: "boom" };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-12-19T13:00:48.293Z"
      summary={{ auditRuns: 60, auditSuccesses: 10, auditFailures: 48, cronFailures: 2, omittedFailureObservations: 46,
        auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0,
        failedReceiptsByJob: [
          { jobName: "lines", failed: 32, firstAt: "2026-12-19T20:01:00.000Z", lastAt: "2026-12-19T23:22:00.000Z" },
          { jobName: "fantrax", failed: 13, firstAt: "2026-12-19T14:17:00.000Z", lastAt: "2026-12-20T12:17:00.000Z" },
        ],
        ungroupedFailures: [{ jobName: "player-forecasts-h1", failed: 3 }] }}
      audits={[
        { ...base, key: "fx", jobName: "fantrax", status: "failure", route: "/fantrax", routePath: "/fantrax", runTimeDisplay: "2026-12-20T12:17:00.000Z / 7:17 AM EST", lastKnownSuccessDisplay: "2026-12-19T19:17:00.000Z / 2:17 PM EST" },
        { ...base, key: "l1", jobName: "lines", status: "failure", route: "/lines?a=1", routePath: "/lines", runTimeDisplay: "2026-12-19T23:16:00.000Z / 6:16 PM EST", lastKnownSuccessDisplay: "2026-12-20T03:30:00.000Z / 10:30 PM EST" },
        { ...base, key: "l2", jobName: "lines", status: "failure", route: "/lines?a=2", routePath: "/lines", runTimeDisplay: "2026-12-19T23:22:00.000Z / 6:22 PM EST", lastKnownSuccessDisplay: null },
      ]} />);
    expect(html).toContain("13 failed receipts in 24 h (first 12/19/2026, 9:17:00 AM EST)");
    expect(html).toContain("32 failed receipts · last failed 12/19/2026, 6:22:00 PM EST · a later run succeeded 10:30 PM EST");
    expect(html).toContain("Repeat failures included above: lines 30, fantrax 12.");
    expect(html).toContain("3 failed receipts belong to jobs not shown above: player-forecasts-h1 3.");
    // 46 omitted = 42 repeats + 3 ungrouped + 1 scheduler receipt that no job group itemizes.
    expect(html).toContain("1 failed observation not itemized by job. Recovery status unknown.");
    expect(html).toContain("A later success does not show that the failed work was redone; queue-backed jobs may have dropped it.");
    expect(html).not.toContain("omitted from the job groups");
    const recoveredLine = html.slice(html.indexOf("<strong>lines</strong>"), html.indexOf("A later success"));
    expect(recoveredLine).not.toMatch(/recover/i);
    expect(recoveredLine).not.toContain("(2×)");
    expect(html).toContain("Failures need attention.");
  });

  it("keeps the failure headline when every group later succeeded but repeat receipts were itemized", () => {
    const base = { label: "job", method: "POST", targetTable: null, statusCode: 503, durationMs: 1000, rowsUpserted: null,
      rowsAffected: null, failedRows: null, failedRowSamples: [], reason: "boom" };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-12-19T13:00:48.293Z"
      summary={{ auditRuns: 50, auditSuccesses: 8, auditFailures: 42, cronFailures: 0, omittedFailureObservations: 40,
        auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0,
        failedReceiptsByJob: [
          { jobName: "starter-board", failed: 34, firstAt: "2026-12-19T16:56:00.000Z", lastAt: "2026-12-20T11:38:00.000Z" },
          { jobName: "lines-ccc", failed: 8, firstAt: "2026-12-20T02:40:00.000Z", lastAt: "2026-12-20T02:54:00.000Z" },
        ], ungroupedFailures: [] }}
      audits={[
        { ...base, key: "sb", jobName: "starter-board", status: "failure", route: "/sb", routePath: "/sb", runTimeDisplay: "2026-12-20T11:38:00.000Z / 6:38 AM EST", lastKnownSuccessDisplay: "2026-12-20T12:40:00.000Z / 7:40 AM EST" },
        { ...base, key: "ccc", jobName: "lines-ccc", status: "failure", route: "/ccc", routePath: "/ccc", runTimeDisplay: "2026-12-20T02:54:00.000Z / 9:54 PM EST", lastKnownSuccessDisplay: "2026-12-20T02:58:00.000Z / 9:58 PM EST" },
      ]} />);
    expect(html).not.toContain("Needs attention");
    expect(html).toContain("Repeat failures included above: starter-board 33, lines-ccc 7.");
    expect(html).toContain("Failures need attention.");
    expect(html).not.toContain("Earlier failures have recovered.");
  });

  describe("recovery headline and latest failure", () => {
    const failed = "2026-12-20T02:00:00.000Z";
    const succeeded = "2026-12-20T03:00:00.000Z";
    const verified = { gameId: 1, label: null, verdict: "verified" as const, at: succeeded };
    const unknown = { gameId: 2, label: null, verdict: "unverified" as const, at: null };
    const proof = { jobName: "stats", unrecordedFailures: 0, scopes: [verified] };

    function report(recoveryProofs: React.ComponentProps<typeof CronAuditEmail>["summary"]["recoveryProofs"],
      lastAt = failed, lastKnownSuccessDisplay = succeeded) {
      const capped = lastAt !== failed;
      return renderToStaticMarkup(<CronAuditEmail sinceDate="2026-12-19T13:00:00.000Z"
        summary={{ auditRuns: 3, auditSuccesses: 1, auditFailures: capped ? 2 : 1, auditUnknown: 0, cronFailures: 0,
          omittedFailureObservations: capped ? 1 : 0, totalRowsUpserted: 0, totalFailedRows: 0,
          failedReceiptsByJob: [{ jobName: "stats", failed: capped ? 2 : 1, firstAt: failed, lastAt }], recoveryProofs }}
        audits={[{ key: "s", label: "stats", jobName: "stats", status: "failure", method: "GET", route: "/stats",
          routePath: "/stats", reason: "fixture", runTimeDisplay: failed, lastKnownSuccessDisplay, targetTable: null,
          statusCode: 500, durationMs: 100, rowsUpserted: null, rowsAffected: null, failedRows: null, failedRowSamples: [] }]} />);
    }

    it.each([
      { reason: "one unverified game", proofs: [{ ...proof, scopes: [unknown] }] },
      { reason: "one of two games unverified", proofs: [{ ...proof, scopes: [verified, unknown] }] },
      { reason: "work without a game", proofs: [{ ...proof, unrecordedFailures: 1 }] },
      { reason: "no proof", proofs: undefined },
    ])("does not claim recovery for $reason", ({ proofs }) => {
      const html = report(proofs);
      expect(html).not.toContain("Earlier failures have recovered.");
      expect(html).toMatch(/<h1[^>]*>Later runs succeeded; recovery unverified\.<\/h1>/);
    });

    it("keeps the recovery headline when all failed work is proven complete", () => {
      const html = report([proof]);
      expect(html).toContain("Earlier failures have recovered.");
      expect(html).not.toContain("Later runs succeeded; recovery unverified.");
    });

    it("does not announce later successes when another run failed after the success", () => {
      const html = report([], "2026-12-20T03:01:00.000Z");
      expect(html).toContain("Failures need attention.");
      expect(html).not.toContain("Later runs succeeded; recovery unverified.");
    });

    it("never promotes an open failure with a simultaneous success", () => {
      expect(report([proof], failed, failed)).toContain("Failures need attention.");
    });

    it.each([
      ["2026-12-20T02:59:00.000Z", true, false],
      [succeeded, false, false],
      ["2026-12-20T03:01:00.000Z", false, true],
    ] as const)("compares the success strictly with the last capped receipt at %s", (lastAt, later, before) => {
      for (const proofs of [undefined, []]) {
        const html = report(proofs, lastAt);
        expect(html).toContain("Failures need attention.");
        expect(/later run succeeded/i.test(html)).toBe(later);
        expect(html.includes("(before that failure)")).toBe(before);
        expect(html).toContain(succeeded);
      }
    });
  });

  it("does not say a later run succeeded when a receipt outside the shown entries failed after the last success", () => {
    const base = { label: "job", method: "POST", targetTable: null, statusCode: 503, durationMs: 1000, rowsUpserted: null,
      rowsAffected: null, failedRows: null, failedRowSamples: [], reason: "boom", jobName: "lines", routePath: "/lines" };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-12-19T13:00:48.293Z"
      summary={{ auditRuns: 12, auditSuccesses: 1, auditFailures: 10, omittedFailureObservations: 9, auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0,
        failedReceiptsByJob: [{ jobName: "lines", failed: 10, firstAt: "2026-12-19T20:01:00.000Z", lastAt: "2026-12-20T05:00:00.000Z" }], ungroupedFailures: [] }}
      audits={[{ ...base, key: "l1", status: "failure", route: "/lines?a=1", runTimeDisplay: "2026-12-19T23:16:00.000Z / 6:16 PM EST",
        lastKnownSuccessDisplay: "2026-12-20T03:30:00.000Z / 10:30 PM EST" }]} />);
    // The recovery rule is unchanged: the shown entry is older than the success, so the group is still listed as recovered.
    expect(html).toContain("Recovered since failing");
    expect(html).toContain("10 failed receipts · last failed 12/20/2026, 12:00:00 AM EST · last success 10:30 PM EST (before that failure)");
    expect(html).not.toContain("a later run succeeded");
    expect(html).toContain("Failures need attention.");
  });

  it("words each recovery verdict exactly, falls back to the game id and keeps the cap-edge wording", () => {
    const base = { label: "job", method: "GET", targetTable: null, statusCode: 500, durationMs: 1000, rowsUpserted: null,
      rowsAffected: null, failedRows: null, failedRowSamples: [], reason: "boom" };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-12-20T13:00:00.000Z"
      summary={{ auditRuns: 9, auditSuccesses: 4, auditFailures: 5, cronFailures: 0, omittedFailureObservations: 2, auditUnknown: 0,
        totalRowsUpserted: 0, totalFailedRows: 0,
        failedReceiptsByJob: [
          { jobName: "stats", failed: 2, firstAt: "2026-12-21T02:00:02.833Z", lastAt: "2026-12-21T02:00:02.900Z" },
          { jobName: "underlying", failed: 1, firstAt: "2026-12-21T04:10:00.000Z", lastAt: "2026-12-21T04:10:00.000Z" },
          { jobName: "capped", failed: 2, firstAt: "2026-12-21T01:00:00.000Z", lastAt: "2026-12-21T06:00:00.000Z" },
        ], ungroupedFailures: [],
        recoveryProofs: [
          { jobName: "stats", unrecordedFailures: 0, scopes: [
            { gameId: 2026020579, label: "LA–BUF", verdict: "verified", at: "2026-12-21T02:20:01.094359+00:00" },
            { gameId: 2026020580, label: null, verdict: "receipt", at: "2026-12-21T02:20:02.100Z" },
            { gameId: 2026020581, label: null, verdict: "unverified", at: null }] },
          { jobName: "underlying", unrecordedFailures: 1, scopes: [
            { gameId: 2026020578, label: "TBL–DET", verdict: "batch", at: "2026-12-21T09:35:30.11+00:00" }] },
          { jobName: "capped", unrecordedFailures: 0, scopes: [{ gameId: 2026020582, label: null, verdict: "unverified", at: null }] },
        ] }}
      audits={[
        { ...base, key: "s", jobName: "stats", status: "failure", route: "/s", routePath: "/s", runTimeDisplay: "2026-12-21T02:00:02.900Z / 9:00 PM EST", lastKnownSuccessDisplay: "2026-12-21T02:20:02.100Z / 9:20 PM EST" },
        { ...base, key: "u", jobName: "underlying", status: "failure", route: "/u", routePath: "/u", runTimeDisplay: "2026-12-21T04:10:00.000Z / 11:10 PM EST", lastKnownSuccessDisplay: "2026-12-21T09:35:31.000Z / 4:35 AM EST" },
        { ...base, key: "c", jobName: "capped", status: "failure", route: "/c", routePath: "/c", runTimeDisplay: "2026-12-21T01:00:00.000Z / 8:00 PM EST", lastKnownSuccessDisplay: "2026-12-21T02:00:00.000Z / 9:00 PM EST" },
      ]} />);
    expect(html).toContain("2 failed receipts · last failed 12/20/2026, 9:00:02 PM EST · last success 9:20 PM EST · " +
      "LA–BUF (2026020579): Recovered at 12/20/2026, 9:20:01 PM EST (verified). " +
      "2026020580: Completion verified by the receipt at 12/20/2026, 9:20:02 PM EST; no recorded completion time. " +
      "2026020581: Later run succeeded; recovery unverified.");
    expect(html).toContain("TBL–DET (2026020578): Recovered at 12/21/2026, 4:35:30 AM EST (verified batch completion). " +
      "Failed work with no recorded game: Later run succeeded; recovery unverified.");
    // Cap edge: no later success after the last failed receipt, so C1's wording stays and no unverified sentence is added.
    expect(html).toContain("2 failed receipts · last failed 12/21/2026, 1:00:00 AM EST · last success 9:00 PM EST (before that failure)</span>");
    // Grouping and headline rules are unchanged by any verdict.
    expect(html).toContain("Recovered since failing");
    expect(html).toContain("Failures need attention.");
  });

  it("shows only the recovered game's line on a FAIL card that another game keeps failing, without promoting the job", () => {
    const base = { label: "job", method: "GET", targetTable: null, statusCode: 500, durationMs: 1000, rowsUpserted: null,
      rowsAffected: null, failedRows: null, failedRowSamples: [], reason: "boom", jobName: "stats", route: "/s", routePath: "/s" };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-12-20T13:00:00.000Z"
      summary={{ auditRuns: 4, auditSuccesses: 1, auditFailures: 3, cronFailures: 0, omittedFailureObservations: 2, auditUnknown: 0,
        totalRowsUpserted: 0, totalFailedRows: 0,
        failedReceiptsByJob: [{ jobName: "stats", failed: 3, firstAt: "2026-12-21T02:00:02.833Z", lastAt: "2026-12-21T06:00:02.000Z" }],
        ungroupedFailures: [],
        recoveryProofs: [{ jobName: "stats", unrecordedFailures: 0, scopes: [
          { gameId: 2026020579, label: "LA\u2013BUF", verdict: "verified", at: "2026-12-21T02:20:01.094359+00:00" },
          { gameId: 2026020583, label: "TBL\u2013DET", verdict: "batch", at: "2026-12-21T09:35:30.11+00:00" },
          { gameId: 2026020580, label: "NYR\u2013BOS", verdict: "unverified", at: null }] }] }}
      audits={[{ ...base, key: "s", status: "failure", runTimeDisplay: "2026-12-21T06:00:02.000Z / 1:00 AM EST",
        lastKnownSuccessDisplay: "2026-12-21T02:20:02.100Z / 9:20 PM EST" }]} />);
    const card = html.slice(html.indexOf("Needs attention"), html.indexOf("Inspect execution logs"));
    expect(card).toContain("FAIL");
    expect(card).toContain("LA\u2013BUF (2026020579): Recovered at 12/20/2026, 9:20:01 PM EST (verified). " +
      "TBL\u2013DET (2026020583): Recovered at 12/21/2026, 4:35:30 AM EST (verified batch completion).");
    // The still-failing game gets no line, and nothing says the job recovered.
    expect(card).not.toContain("2026020580");
    expect(card).not.toContain("Later run succeeded");
    expect(html).not.toContain("Recovered since failing");
    expect(html).toContain("Failures need attention.");
    expect(html).not.toContain("Earlier failures have recovered.");
  });

  it("marks a failing group with more than one route variant", () => {
    const base = { label: "job", method: "POST", targetTable: null, statusCode: 500, durationMs: 1000, routePath: "/lines",
      rowsUpserted: null, rowsAffected: null, failedRows: null, failedRowSamples: [], reason: "boom", lastKnownSuccessDisplay: null };
    const html = renderToStaticMarkup(<CronAuditEmail sinceDate="2026-12-19T13:00:48.293Z"
      summary={{ auditRuns: 5, auditSuccesses: 0, auditFailures: 5, omittedFailureObservations: 3, auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0,
        failedReceiptsByJob: [{ jobName: "lines", failed: 5, firstAt: "2026-12-19T20:01:00.000Z", lastAt: "2026-12-19T23:22:00.000Z" }], ungroupedFailures: [] }}
      audits={[
        { ...base, key: "l1", jobName: "lines", status: "failure", route: "/lines?a=1", runTimeDisplay: "2026-12-19T23:16:00.000Z / 6:16 PM EST" },
        { ...base, key: "l2", jobName: "lines", status: "failure", route: "/lines?a=2", runTimeDisplay: "2026-12-19T23:22:00.000Z / 6:22 PM EST" },
      ]} />);
    expect(html).toContain("5 failed receipts in 24 h (first 12/19/2026, 3:01:00 PM EST) · 2 routes");
    expect(html).not.toContain("2 failures");
    expect(html).toContain("Repeat failures included above: lines 3.");
    expect(html).not.toContain("not itemized");
  });

  it("renders the FORGE runtime proof failure and leads with it when nothing else failed", () => {
    const summary = { auditRuns: 0, auditSuccesses: 0, auditFailures: 0, auditUnknown: 0, totalRowsUpserted: 0, totalFailedRows: 0 };
    const servedRun = { runId: "1109-as-of-1113", createdAt: "2026-11-09T10:30:00Z", createdOn: "2026-11-09", status: "succeeded",
      gitSha: "a5816ce6d1eeeba4b7213d1f66c96025f0b5818e", closureSha256: "9b1821fff8b64983f5e28c572a054cdc7d49f2a320b8e2e18dec514e4ad4c219",
      fullSlate: true, servable: true, withheldReason: null };
    const withheld = { ...servedRun, runId: "1113-as-of-1113", createdAt: "2026-11-13T10:20:00Z", createdOn: "2026-11-13",
      gitSha: "e1ab46318ec9c6797deb94ac1aa23d68f5672f26", closureSha256: "f".repeat(64), servable: false,
      withheldReason: `producer closure ${"f".repeat(64)} is not in VERIFIED_FORGE_PRODUCER_CLOSURES` };
    const health = { status: "critical" as const, date: "2026-11-13", checkedAt: "2026-11-13T13:01:20Z", servedRun, todayRuns: [withheld],
      pipeline: { scopeKey: "daily_incremental:2026-11-13", state: "complete" as const, stage: null, detail: "done" },
      problems: [`Today's run 1113-as- (created 11-13 05:20 ET) is withheld from every reader: ${withheld.withheldReason}.`,
        "Readers fall back to run 1109-as-, created 11-09 05:30 ET (4 days old)."], notes: [] };
    const html = renderToStaticMarkup(<CronAuditEmail audits={[]} sinceDate="2026-11-12T13:00:00Z" summary={summary} forgeServing={health} />);
    expect(html).toContain("FORGE projections are not being served.");
    expect(html).toContain("FORGE projections for 2026-11-13: <span");
    expect(html).toContain(">NOT SERVED</span>");
    expect(html).toContain("Serving 1109-as- · created Nov 9, 5:30 AM EST · succeeded · a5816ce6d1 · closure 9b1821ff");
    expect(html).toContain("is not in VERIFIED_FORGE_PRODUCER_CLOSURES");
    expect(html).toContain("Readers fall back to run 1109-as-, created 11-09 05:30 ET (4 days old).");
    expect(html).toContain("Today: 1113-as- · created Nov 13, 5:20 AM EST · succeeded · e1ab46318e · closure ffffffff · withheld");

    const ok = renderToStaticMarkup(<CronAuditEmail audits={[]} sinceDate="2026-11-12T13:00:00Z" summary={summary}
      forgeServing={{ ...health, status: "ok", servedRun: { ...servedRun, createdOn: "2026-11-13" }, todayRuns: [], problems: [] }} />);
    expect(ok).toContain(">OK</span>");
    expect(ok).not.toContain("FORGE projections are not being served.");
    expect(renderToStaticMarkup(<CronAuditEmail audits={[]} sinceDate="2026-11-12T13:00:00Z" summary={summary} />))
      .not.toContain("FORGE projections for");
  });

});
