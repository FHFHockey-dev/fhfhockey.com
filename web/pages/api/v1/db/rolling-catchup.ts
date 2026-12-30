import { randomUUID } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";

import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { currentProducerClosureSha256 } from "lib/projections/forgeProducerIdentity";
import { computePlayerRows } from "lib/rollingCatchup/compute";
import { CATCHUP_JOB_NAME, seasonForDate, slotCheck, type CatchupMode, type TickResult, type TickTelemetry } from "lib/rollingCatchup/contract";
import { createCatchupStore, type RpcClient } from "lib/rollingCatchup/store";
import { runCatchupTick } from "lib/rollingCatchup/tick";
import supabase from "lib/supabase/server";
import { invokedByCron } from "utils/adminOnlyMiddleware";

/**
 * One tick of the daily changed-data-only rolling catch-up (PRD prd-job278-nightly-rolling-catchup).
 * POST ?mode=shadow|write with the cron secret, 14:15Z to 17:00Z. The database decides whether that mode is on, so a
 * deployed route with no operator action does nothing. It is not scheduled anywhere in this repository.
 */
const TELEMETRY_KEYS = ["runId", "mode", "gitSha", "closureSha256", "inputHighWater", "changesConsumed", "unitsEnqueued", "unitsClaimed",
  "playersProcessed", "playersRemaining", "playersAbandoned", "rowsWouldWrite", "rowsWouldDelete", "rowsWritten", "rowsNoop", "rowsDeleted", "unitErrors", "lateSaveAcks", "releaseOwnershipLost", "changedReads", "reorderedReads", "parkedReads", "non200Reads", "parkedNon200Reads", "staleCommits",
  "driftRejections", "sweepCompared", "sweepMismatched", "otherWriterPlayers", "killedTicks", "deferredK1", "needsApproval", "absorbedWithoutApproval", "unitsFailedState",
  "resumePosition", "coverage", "coverageReasons", "caughtUp", "runnableExhausted", "stopReason"] as const satisfies readonly (keyof TickTelemetry)[];

/** The audit wrapper reads these shapes: 207 with a requested continuation is `continued`, `skipped: true` is `skipped`. */
export function tickResponse(result: TickResult): { status: number; body: Record<string, unknown> } {
  const { outcome, telemetry } = result;
  const shadow = telemetry.mode === "shadow";
  const rowsWritten = shadow ? 0 : telemetry.rowsWritten;
  const base = { ...telemetry, rowsWritten, rowsDeleted: shadow ? 0 : telemetry.rowsDeleted,
    rowsUpserted: rowsWritten, success: outcome !== "failure" };
  if (outcome === "success") return { status: 200, body: { ...base, status: "success" } };
  if (outcome === "skipped") return { status: 200, body: { ...base, status: "skipped", skipped: true, reason: telemetry.stopReason } };
  if (outcome === "continued") return { status: 207, body: { ...base, status: "continued", termination: { state: "continuation_required" } } };
  // A coverage alert is an answered tick whose day may not be read as complete; an error is a failed one.
  return { status: result.error ? 500 : 200, body: { ...base, status: "failure", error: result.error ?? (telemetry.coverage === "complete" ? telemetry.stopReason : `${telemetry.stopReason}: ${telemetry.coverageReasons}`) } };
}

async function runTick(req: NextApiRequest, res: NextApiResponse) {
  const nowMs = Date.now();
  const { hardStopAt, lastTick } = slotCheck(nowMs);
  const mode = req.query.mode as CatchupMode;
  const season = seasonForDate(new Date(nowMs).toISOString().slice(0, 10));
  const runId = randomUUID();
  // Loaded here, not at the top: the producer builds its client at import, and a refused request never needs it.
  const producer = await import("lib/supabase/Upserts/fetchRollingPlayerAverages");
  const result = await runCatchupTick({
    runId, mode, season, hardStopAt, lastTick,
    gitSha: process.env.VERCEL_GIT_COMMIT_SHA ?? "unknown",
    closureSha256: currentProducerClosureSha256() ?? "unknown",
    store: createCatchupStore(supabase as unknown as RpcClient, runId, season),
    compute: (request) => computePlayerRows(producer, request),
  });
  if (result.telemetry.coverage !== "complete") {
    console.error("[rolling-catchup] capture coverage is not complete", JSON.stringify({ runId, coverage: result.telemetry.coverage, reasons: result.telemetry.coverageReasons }));
  }
  if (result.telemetry.stopReason.startsWith("held_all_day")) console.error("[rolling-catchup] a gate has held all work for a whole day", JSON.stringify({ runId, stopReason: result.telemetry.stopReason }));
  const { status, body } = tickResponse(result);
  return res.status(status).json(body);
}

// Its own job name (FR-15d): the daily resume scan reads audit rows by job name and must never see these.
const auditedTick = withCronJobAudit(runTick, {
  jobName: CATCHUP_JOB_NAME,
  responsePreviewKeys: [...TELEMETRY_KEYS, "rowsUpserted", "success", "status", "skipped", "reason", "error"],
});

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ success: false, message: "Method not allowed." });
  }
  if (!invokedByCron(req.headers.authorization ?? "")) return res.status(401).json({ success: false, message: "Unauthorized." });
  const keys = Object.keys(req.query);
  if (keys.length !== 1 || keys[0] !== "mode" || (req.query.mode !== "shadow" && req.query.mode !== "write")) {
    return res.status(400).json({ success: false, message: "Send exactly one parameter: mode=shadow or mode=write." });
  }
  const { refusal } = slotCheck(Date.now());
  if (refusal) return res.status(409).json({ success: false, message: `Outside the 14:15Z to 17:00Z slot: ${refusal}.` });
  return auditedTick(req, res);
}
