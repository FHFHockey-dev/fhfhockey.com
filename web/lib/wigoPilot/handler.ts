import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { AuditReadError, readPilotDay, type AuditIdentity, type AuditServerStop } from "./auditRead";
import { beginSlot, finishSlot } from "./control";
import { validateHistory } from "./continuity.mjs";

export type PilotDispatch = { dispatchId: string; dayNumber: number; scheduledAt: string };
type Read = Omit<Awaited<ReturnType<typeof readPilotDay>>, "identity">;
type PilotCost = Pick<Read["cost"], "selectsAttempted" | "providerRequests" | "latencyMs" | "returnedBytes"> & {
  outcome: "received" | "skipped" | "failed";
};
type Deployment = { id: string | null; commit: string | null };
export type PilotEnvelope = { status: "ok" | "skipped" | "failed"; read?: Omit<Read, "cost"> & { cost: PilotCost }; cost?: PilotCost;
  reason?: string; serverStop?: AuditServerStop; identity?: AuditIdentity; deployment?: Deployment };
// W-4 delta c: no compiled-in window. Slots come from the ledger (begin_slot), pinned by the approved manifest hash.
const wholeMinute = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/;
// W-4 delta e: which deployment wrote the receipt.
const deployment = (): Deployment => ({
  id: /^[A-Za-z0-9_-]{1,64}$/.test(process.env.VERCEL_DEPLOYMENT_ID ?? "") ? process.env.VERCEL_DEPLOYMENT_ID! : null,
  commit: /^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA ?? "") ? process.env.VERCEL_GIT_COMMIT_SHA! : null,
});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const noRead = { outcome: "failed", selectsAttempted: 0, providerRequests: 0, latencyMs: 0, returnedBytes: 0 } as const;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ids = (a: unknown, b: number[]) => Array.isArray(a) && a.length === b.length && a.every((id, i) => id === b[i]);

function parseDispatch(v: unknown): PilotDispatch | null {
  if (!record(v) || Object.keys(v).sort().join(",") !== "dayNumber,dispatchId,scheduledAt" ||
      typeof v.dispatchId !== "string" || v.dispatchId.length !== 36 || !uuid.test(v.dispatchId) ||
      typeof v.dayNumber !== "number" || !Number.isInteger(v.dayNumber) || v.dayNumber < 1 || v.dayNumber > 7 ||
      typeof v.scheduledAt !== "string" || !wholeMinute.test(v.scheduledAt) ||
      new Date(Date.parse(v.scheduledAt)).toISOString() !== v.scheduledAt) return null;
  return { dispatchId: v.dispatchId, dayNumber: v.dayNumber, scheduledAt: v.scheduledAt };
}

function inSlot(body: PilotDispatch) {
  const elapsed = Date.now() - Date.parse(body.scheduledAt);
  return elapsed >= 0 && elapsed <= 60_000;
}

function correlation(row: Record<string, unknown>) {
  const values: Record<string, string> = {};
  for (const field of ["jobId", "cronRunId", "requestId"]) {
    const id = row[field];
    if (typeof id === "string" && id.length <= 19 && /^[1-9]\d*$/.test(id) && id.trim() === id) values[field] = id;
  }
  return values;
}

type Manifest = { schedule: string[]; limits: number[]; witness: boolean; enrollLimit: number };

// W-4 deltas c and d: the claim carries the whole ledger manifest; it must hash to the approved, pinned value.
function manifestOf(claim: Record<string, unknown>, body: PilotDispatch): Manifest | null {
  const { schedule, limits, witness, enrollLimit, manifestSha256 } = claim;
  const pinned = process.env.WIGO_PILOT_MANIFEST_SHA256;
  if (!pinned || !/^[0-9a-f]{64}$/.test(pinned) || manifestSha256 !== pinned) return null;
  if (!Array.isArray(schedule) || schedule.length < 1 || schedule.length > 7 ||
      !schedule.every((slot) => typeof slot === "string" && wholeMinute.test(slot)) || schedule[body.dayNumber - 1] !== body.scheduledAt ||
      !Array.isArray(limits) || limits.length !== schedule.length ||
      !limits.every((limit) => Number.isInteger(limit) && limit >= 0 && limit <= 2) ||
      typeof witness !== "boolean" || enrollLimit !== limits[body.dayNumber - 1] || (witness && enrollLimit !== 0)) return null;
  return { schedule: schedule as string[], limits: limits as number[], witness, enrollLimit: enrollLimit as number };
}

function checkedHistory(history: Read[], manifest: Manifest) {
  const state = validateHistory(history, manifest.schedule);
  // Continuity proves the returned game set. Check the historical call's explicit query bindings too.
  for (const read of history) {
    const payload = read.payload as { gameIds: number[]; enrollment: { game_id: number }[] };
    const added = new Set(payload.enrollment.map((entry) => entry.game_id));
    const existing = payload.gameIds.filter((id) => !added.has(id)).sort((a, b) => a - b);
    if (read.cost.outcome !== "received" || !ids(read.pending, existing) || read.newLimit !== manifest.limits[read.dayNumber - 1]) {
      throw new Error("invalid historical receipt");
    }
  }
  return state;
}

function compactCosts(cost: Read["cost"], outcome: PilotCost["outcome"]): PilotCost | undefined {
  if (!cost || (cost.selectsAttempted !== 0 && cost.selectsAttempted !== 1) || cost.providerRequests !== 0 ||
      !Number.isSafeInteger(cost.returnedBytes) || cost.returnedBytes < 0 ||
      !Number.isSafeInteger(cost.latencyMs) || cost.latencyMs < 0) return undefined;
  const { selectsAttempted, providerRequests, latencyMs, returnedBytes } = cost;
  return { selectsAttempted, providerRequests, latencyMs, returnedBytes, outcome };
}

function compactCounts(read: { payload: Read["payload"] }) {
  const counts = read.payload.counts as Record<string, number>;
  return { games: counts.games, pins: counts.pins, source_lines: counts.source_lines, stored_rows: counts.stored_rows };
}

async function sample(body: PilotDispatch, claim: Record<string, unknown>): Promise<PilotEnvelope> {
  const failed = (reason: string, cost?: PilotCost): PilotEnvelope => ({ status: "failed", reason, ...(cost ? { cost } : {}) });
  const prior = body.dayNumber - 1;
  if (body.dispatchId !== claim.dispatchId || body.dayNumber !== claim.dayNumber || body.scheduledAt !== claim.scheduledAt ||
      Object.keys(correlation(claim)).length !== 3 || claim.completedDays !== prior || !Array.isArray(claim.history) ||
      claim.history.length > prior || claim.history.length < Math.min(3, prior)) return failed("invalid_claim_custody", noRead);
  const manifest = manifestOf(claim, body);
  if (!manifest) return failed("manifest_mismatch", noRead);
  const history = claim.history as Read[];
  let pending: number[];
  try { pending = checkedHistory(history, manifest).pending; }
  catch { return failed("invalid_prior_history", noRead); }
  if (history.length < prior && pending.length) return failed("missing_prior_read", noRead);
  if (!inSlot(body)) return failed("slot_expired_after_claim", noRead);
  const newLimit = manifest.enrollLimit;
  // A witness slot (qualification) reads with zero enrollment and no pending games: zero game data.
  if (!newLimit && !pending.length && !manifest.witness) {
    return { status: "skipped", cost: { ...noRead, outcome: "skipped" }, reason: "cohort_closed" };
  }

  let read: Read;
  let identity: AuditIdentity;
  try {
    const { identity: reported, ...rest } = await readPilotDay({ dispatchId: body.dispatchId, dayNumber: body.dayNumber,
      scheduledAt: body.scheduledAt, pending, newLimit });
    read = rest;
    identity = reported;
  }
  catch (error) {
    if (!(error instanceof AuditReadError)) return failed("audit_unconfirmed_cost_unknown");
    const envelope = failed(`audit_${error.code}${error.executionUncertain ? "_execution_uncertain" : ""}`, compactCosts(error.cost, "failed"));
    if (error.serverStop) envelope.serverStop = error.serverStop;
    return envelope;
  }
  try {
    if (read.dayNumber !== body.dayNumber || read.scheduledAt !== body.scheduledAt || read.newLimit !== newLimit || !ids(read.pending, pending)) {
      throw new Error("invalid read binding");
    }
    const cost = compactCosts(read.cost, "received");
    if (!cost) throw new Error("invalid read cost");
    checkedHistory([...history, read], manifest);
    return { status: "ok", read: { ...read, cost }, cost, identity };
  } catch { return failed("invalid_audit_receipt", read?.cost && compactCosts(read.cost, "failed")); }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ status: "method_not_allowed" });
  }
  if (Object.keys(req.query).length) return res.status(400).json({ status: "invalid_query" });
  if (process.env.WIGO_PILOT_ENABLED !== "true") return res.status(503).json({ status: "disabled" });
  const secret = process.env.WIGO_PILOT_DISPATCH_SECRET;
  if (!secret || !/^[!-~]{32,}$/.test(secret) || secret.trim() !== secret) return res.status(503).json({ status: "dispatch_key_unavailable" });
  const body = parseDispatch(req.body);
  if (!body) return res.status(400).json({ status: "invalid_dispatch" });
  const signature = req.headers["x-wigo-pilot-signature"];
  const message = `wigo-pilot-v1\n${body.dispatchId}\n${body.dayNumber}\n${body.scheduledAt}`;
  const expected = createHmac("sha256", secret).update(message).digest();
  if (typeof signature !== "string" || signature.length !== 64 || !/^[0-9a-f]{64}$/.test(signature) ||
      !timingSafeEqual(Uint8Array.from(expected), Uint8Array.from(Buffer.from(signature, "hex")))) {
    return res.status(401).json({ status: "invalid_signature" });
  }
  const arrivalDelay = Date.now() - Date.parse(body.scheduledAt);
  // The control transaction can stop an authenticated late dispatch, including on the final day.
  // Before the fixed slot, no legitimate dispatch has been scheduled yet.
  if (arrivalDelay < 0) return res.status(409).json({ ...body, status: "outside_slot" });

  let claim: unknown;
  try { claim = await beginSlot(body); }
  catch { return res.status(503).json({ ...body, status: "claim_unconfirmed" }); }
  if (!record(claim)) return res.status(503).json({ ...body, status: "claim_unconfirmed" });
  const context = { ...body, ...correlation(claim) };
  if (claim.status !== "claimed") {
    const known = ["duplicate", "disabled", "expired", "stopped", "inactive", "binding_mismatch", "outside_slot", "incomplete_predecessor", "history_cap"];
    const status = typeof claim.status === "string" && known.includes(claim.status) ? claim.status : "claim_refused";
    return res.status(409).json({ ...context, status });
  }
  const envelope: PilotEnvelope = arrivalDelay <= 60_000 ? await sample(body, claim)
    : { status: "failed", reason: "delivery_outside_slot", cost: noRead };
  const summary = { ...context, ...(envelope.reason ? { reason: envelope.reason } : {}),
    ...(envelope.cost ? { cost: envelope.cost } : {}), ...(envelope.read ? { counts: compactCounts(envelope.read) } : {}) };
  envelope.deployment = deployment();
  try {
    const result = await finishSlot(body, envelope);
    if (record(result) && result.status === "stopped_cost_recorded") {
      return res.status(409).json({ ...context, status: result.status, cost: envelope.cost });
    }
    if (!record(result) || result.status !== "finished") throw new Error("unconfirmed");
  } catch { return res.status(503).json({ ...summary, status: "finish_unconfirmed", applicationStatus: envelope.status }); }
  return res.status(envelope.status === "failed" ? 503 : 200).json({ ...summary, status: envelope.status });
}
