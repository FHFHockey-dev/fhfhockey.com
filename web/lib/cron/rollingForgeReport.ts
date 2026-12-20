import { readReportMetrics } from "./reportMetrics";
import { rollingForgeFailureSummary } from "./withCronJobAudit";

export const ROLLING_FORGE_ROUTE = "/api/v1/db/run-rolling-forge-pipeline";

// Legacy failed audit only. Require a complete top-level member in the
// writer's exact bounded preview. Never repair the tail or recover writes.
function legacyFailure(preview: unknown) {
  if (typeof preview !== "string" || preview.length !== 4000 || !preview.endsWith("…")) return null;
  const member = preview.match(/^\{"success":false,"failureSummary":(\{.*?\}),"(?:carryForward|wgoReadiness|mode|termination)":/)?.[1];
  if (!member) return null;
  try {
    const failureSummary = JSON.parse(member);
    if (JSON.stringify(failureSummary) !== member) return null; // Reject duplicate fields.
    return rollingForgeFailureSummary({ success: false, failureSummary });
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function currentSuccess(item: Record<string, unknown>) {
  return item.status === "success" && !item.completedEarlier && !item.requiresReview &&
    !item.timedOut && !item.dryRun && !item.skipped && !item.error;
}

// An intact, current input receipt can describe its own verified work.
// The parent still failed and earns no writes or publication credit.
function verifiedInputWrites(response: unknown) {
  const { stages, dryRun } = record(response);
  if (dryRun || !Array.isArray(stages)) return null;
  const inputs = stages.map(record).filter(stage => stage.id === "projection_input_ingest");
  const [stage] = inputs;
  if (inputs.length !== 1 || !currentSuccess(stage) || !Array.isArray(stage.steps)) return null;
  const steps = stage.steps.map(record).filter(step => step.id === "ingest-projection-inputs");
  const [step] = steps;
  if (steps.length !== 1 || step.route !== "/api/v1/db/ingest-projection-inputs" || step.statusCode !== 200 ||
      !currentSuccess(step)) return null;
  const summary = record(step.summary);
  if (summary.success !== true || summary.dryRun || summary.skipped || summary.error ||
      (summary.errors != null && (!Array.isArray(summary.errors) || summary.errors.length)) ||
      record(summary.finalAudit).status !== "persisted") return null;
  const { rowsUpserted, failedOperations } = readReportMetrics(summary, step.route);
  if (summary.failedRows != null && failedOperations !== 0) return null;
  return rowsUpserted && rowsUpserted === summary.rowsVerified ? rowsUpserted : null;
}

export function rollingForgeReport(
  details: Record<string, unknown>, response: unknown, outcome: unknown, failedAudit: boolean
) {
  const is207 = details.statusCode === 207;
  const cut = details.responseTruncated === true;
  const summary = rollingForgeFailureSummary(is207 && cut ? details.responseOutcome : outcome ?? response)
    ?? (is207 && failedAudit && cut && details.responseOutcome == null ? legacyFailure(details.response) : null);
  if (!summary) return null;
  const { firstFailure: first, terminalStop: stop } = summary;
  const stage = is207 ? first ?? stop : stop ?? first;
  if (!stage) return null;
  const child = first?.stageId === stage.stageId ? first : null;
  const distinctStop = is207 && stop && (stop.stageId !== stage.stageId || (child?.code && child.code !== stop.code));
  const code = stage.code ?? child?.code ?? (!distinctStop ? stop?.code : null);
  const writes = is207 && failedAudit && !cut ? verifiedInputWrites(response) : null;
  const cause = [
    stage.stageId,
    child?.stepId ? `/${child.stepId}` : "",
    code ? ` (${code})` : "",
    child?.statusCode ? ` [HTTP ${child.statusCode}]` : "",
  ].join("");
  const terminal = distinctStop ? `Terminal stop at ${stop.stageId} (${stop.code})` : null;
  const partial = writes ? `Verified partial output from ingest-projection-inputs (${writes} upsert${writes === 1 ? "" : "s"})` : null;
  const message = [cause, terminal, partial].filter(Boolean).join(". ");
  return { message, failureStage: is207 ? stage.stageId : undefined };
}
