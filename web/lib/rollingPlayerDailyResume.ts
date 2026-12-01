import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "lib/supabase/database-generated.types";

/**
 * Resume cursor for the implicit daily rolling recompute.
 *
 * Prefer the structured audit outcome. Older audit rows carry their cursor
 * in the response preview. An overlapping failed or truncated write with
 * no readable cursor holds continuation for inspection.
 */
export type RollingDailyResumeCursor = {
  v: 1;
  windowStartDate: string;
  windowEndDate: string;
  strengths: string;
  status: "partial" | "complete" | "blocked";
  nextResumeFrom: number | null;
};

export type RollingDailyResumeState =
  | { state: "start" }
  | { state: "resume"; resumeFrom: number }
  | { state: "complete" }
  | { state: "blocked" };

const CURSOR_PATTERN = /"resumeCursor":(\{[^{}]*\})/;
const AUDIT_ROWS_TO_SCAN = 20;

export function formatRollingDailyStrengthKey(
  strengths: readonly string[] | undefined
): string {
  return strengths?.length ? [...strengths].sort().join(",") : "default";
}

export function parseRollingDailyResumeCursor(
  responsePreview: unknown
): RollingDailyResumeCursor | null {
  try {
    const match = typeof responsePreview === "string" ? CURSOR_PATTERN.exec(responsePreview) : null;
    const cursor = (match ? JSON.parse(match[1]) : responsePreview) as Partial<RollingDailyResumeCursor>;
    if (!cursor || typeof cursor !== "object") return null;
    if (
      cursor.v !== 1 ||
      typeof cursor.windowStartDate !== "string" ||
      typeof cursor.windowEndDate !== "string" ||
      typeof cursor.strengths !== "string" ||
      (cursor.status !== "partial" && cursor.status !== "complete" && cursor.status !== "blocked") ||
      (cursor.nextResumeFrom !== null &&
        (!Number.isSafeInteger(cursor.nextResumeFrom) || Number(cursor.nextResumeFrom) <= 0))
    ) {
      return null;
    }
    return cursor as RollingDailyResumeCursor;
  } catch {
    return null;
  }
}

export async function readRollingDailyResumeState(args: {
  client: SupabaseClient<Database>;
  jobName: string;
  windowStartDate: string;
  windowEndDate: string;
  strengths: string;
}): Promise<RollingDailyResumeState> {
  const { data, error } = await args.client
    .from("cron_job_audit")
    .select("run_time, status, details")
    .eq("job_name", args.jobName)
    .gte("run_time", `${args.windowEndDate}T00:00:00.000Z`)
    .order("run_time", { ascending: false })
    .limit(AUDIT_ROWS_TO_SCAN);
  if (error) {
    throw new Error(
      `Could not read the daily rolling resume cursor: ${error.message}`
    );
  }

  for (const row of data ?? []) {
    const details = row.details as {
      method?: string; url?: string; statusCode?: number; response?: unknown; responseTruncated?: boolean;
      responseOutcome?: { resumeCursor?: unknown; dryRunUpsert?: boolean; executionScope?: { startDate?: string; endDate?: string } };
    } | null;
    if (details?.responseOutcome?.dryRunUpsert === true) continue;
    const cursor = parseRollingDailyResumeCursor(details?.responseOutcome?.resumeCursor ?? details?.response);
    if (!cursor && (row.status === "failure" || details?.responseTruncated === true) &&
        details?.method !== "HEAD" && ![401, 403].includes(details?.statusCode ?? 0)) {
      const params = new URLSearchParams(details?.url?.split("?")[1]);
      const scope = details?.responseOutcome?.executionScope;
      const from = scope?.startDate ?? params.get("startDate");
      const to = scope?.endDate ?? params.get("endDate");
      const disjoint = (from && from > args.windowEndDate) || (to && to < args.windowStartDate);
      if (!disjoint) return { state: "blocked" };
    }
    if (
      !cursor ||
      cursor.windowStartDate !== args.windowStartDate ||
      cursor.windowEndDate !== args.windowEndDate ||
      cursor.strengths !== args.strengths
    ) {
      continue;
    }
    if (cursor.status === "blocked" || row.status === "failure") return { state: "blocked" };
    if (cursor.status === "complete") return { state: "complete" };
    return cursor.nextResumeFrom == null
      ? { state: "start" }
      : { state: "resume", resumeFrom: cursor.nextResumeFrom };
  }
  return { state: "start" };
}
