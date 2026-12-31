import { timingSafeEqual } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";

import { describeFantraxFailure, runFantraxScheduledSync } from "lib/integrations/fantrax/server";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { FANTRAX_REGULAR_ACCESS_PAUSE_REASON } from "lib/integrations/fantrax/config";

function bearerToken(req: NextApiRequest) {
  const authorization = req.headers.authorization;
  return typeof authorization === "string" && authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";
}

function secretsMatch(received: string, expected: string) {
  const receivedBytes = Buffer.from(received);
  const expectedBytes = Buffer.from(expected);
  return (
    receivedBytes.length === expectedBytes.length &&
    timingSafeEqual(
      Uint8Array.from(receivedBytes),
      Uint8Array.from(expectedBytes),
    )
  );
}

const auditedSync = withCronJobAudit(async (_req: NextApiRequest, res: NextApiResponse) => {
  try {
    // Explicit operator switch only, after authentication and within the ordinary audit.
    // Not the account/API entitlement switch: manual features and retained records are untouched.
    if (process.env.FANTRAX_SCHEDULED_SYNC_PAUSED?.trim().toLowerCase() === "true") {
      return res.status(200).json({ processed: 0, changed: 0, failed: 0, success: true,
        skipped: true, disabled: true, reason: FANTRAX_REGULAR_ACCESS_PAUSE_REASON });
    }
    const result = await runFantraxScheduledSync({});
    const success = Number.isFinite(result.failed) && result.failed === 0;
    // A short, fixed error (count, first stage:code, endpoint and schema path) so the cron report can name the failure.
    const error = success ? null : `${result.failed} Fantrax sync(s) failed; first ${("firstFailure" in result && result.firstFailure) || "unknown"}`;
    return res.status(200).json({ ...result, success, ...(error ? { error } : {}) });
  } catch (error) {
    return res.status(500).json({ error: `Fantrax sync failed: ${describeFantraxFailure("run", error)}` });
  }
}, { jobName: "/api/internal/fantrax-sync", recordRowMetrics: false,
  responsePreviewKeys: ["success", "processed", "changed", "failed", "disabled", "cooldown", "skipped", "reason", "error"] });

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method Not Allowed" });
  }
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return res.status(503).json({ error: "CRON_SECRET is not configured" });
  }
  if (!secretsMatch(bearerToken(req), secret)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  return auditedSync(req, res);
}
