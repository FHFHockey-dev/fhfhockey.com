import { previewField } from "lib/cron/recoveryProofs";

/**
 * Two cases where the Daily Cron Report would otherwise call a run's outcome unknown for a reason that has nothing to do
 * with the run (TJ #353). Both establish what the route reported, never what its tables hold.
 */

/** Routes reviewed for `isCleanSuccessWithCutPreview`: the outcome fields below carry every fault they can report with HTTP 200. */
const REVIEWED_CUT_PREVIEW_ROUTES = new Set([
  "/api/v1/db/run-projection-accuracy",
  "/api/v1/db/forge-served-forecast-snapshot",
  "/api/v1/db/auto-news-feed-items",
]);

/** Scheduled routes that write no cron_job_audit row, and the table that holds their receipt instead. Same routes as CRON_AUDIT_EXEMPTIONS. */
export const OWN_RECEIPT_ROUTES: ReadonlyMap<string, string> = new Map([
  ["/api/internal/rankings-daily-publication", "ranking_publication_dispatches"],
]);

export const CUT_PREVIEW_NOTE =
  "The route reported success for its whole response. Only the stored preview was cut at 4,000 characters.";

export function ownReceiptNote(routePath: string | null): string | null {
  const table = OWN_RECEIPT_ROUTES.get(routePath ?? "");
  return table ? `This route writes no cron audit row by design. Its receipt is in ${table}, which this report does not read.` : null;
}

/**
 * withCronJobAudit judges success, failed rows and the outcome fields from the whole response, then stores at most 4,000
 * characters of it. When that cut is the only fault, the stored verdict stands.
 */
export function isCleanSuccessWithCutPreview(routePath: string | null, details: unknown): boolean {
  if (!REVIEWED_CUT_PREVIEW_ROUTES.has(routePath ?? "") || !details || typeof details !== "object") return false;
  const { statusCode, response, responseTruncated, responseOutcome, failedRows, error } = details as Record<string, any>;
  if (statusCode !== 200 || responseTruncated !== true || responseOutcome?.success !== true ||
      responseOutcome.error || error || (failedRows ?? 0) !== 0) return false;
  // A dry run writes no cards, and the outcome fields do not carry the flag.
  const start = routePath === "/api/v1/db/auto-news-feed-items" ? '{"success":true,"dryRun":false,' : '{"success":true,';
  if (typeof response !== "string" || !response.startsWith(start) || !response.endsWith("…")) return false;
  if (routePath !== "/api/v1/db/forge-served-forecast-snapshot") return true;
  // It also answers 200 when it recorded only the naive controls, which is no FORGE snapshot.
  const counts = previewField(response, "countsBySource") as Record<string, unknown> | undefined;
  return ["bridge_exact", "bridge_reaimed", "native"].some((source) => Number(counts?.[source]) > 0);
}
