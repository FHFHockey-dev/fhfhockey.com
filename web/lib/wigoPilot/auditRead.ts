import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { pilotApi, pilotRpc } from "./connection";
import source from "./pinnedAuditSql.json";

export const AUDIT_SOURCE_SHA256 = "09acd4c2d6e77a7610d9a9b531e5a2de517286f91b9d8c4f7099d16345a9c064";
export const AUDIT_NATIVE_SHA256 = "a3e1b31ca40ac79395113a9d8002f4d90532898ebec66ae75aedc0717523eb2d";
const clientDeadlineMs = 8000;
const resultCap = 1_048_576;
const stopReasons = [
  "statement started outside the scheduled slot",
  "session, primary, bindings or server timeout guard failed",
  "projection cap exceeded",
  "exact-key or retained receipt integrity conflict",
  "1 MiB result cap exceeded",
] as const;
const projectionCounts = ["games", "pins", "source_lines", "stored_rows"] as const;

type AuditErrorCode = "binding" | "configuration" | "query_pin" | "connection" | "outside_slot" | "permit" | "deadline" |
  "query" | "response_size" | "response_invalid" | "audit_refused" | "server_stop";
export type AuditReadInput = { dispatchId: string; dayNumber: number; scheduledAt: string; pending: number[]; newLimit: number };
/** Identity the database reported when it consumed the permit (W-4 delta e). */
export type AuditIdentity = { systemIdentifier: string; timeline: number; sessionUser: string; role: string };
export type AuditReadCost = {
  selectsAttempted: 0 | 1; providerRequests: 0; latencyMs: number; returnedBytes: number; outcome: "received" | AuditErrorCode;
};
export type AuditReadEnvelope = Omit<AuditReadInput, "dispatchId"> & { payload: Record<string, unknown>; cost: AuditReadCost };
export type AuditServerStop = {
  reason: typeof stopReasons[number];
  statementStartedAt?: string;
  observedAt?: string;
  projectedBytes?: number;
} & Partial<Record<typeof projectionCounts[number], number>>;

export class AuditReadError extends Error {
  readonly code: AuditErrorCode;
  readonly cost: AuditReadCost;
  readonly executionUncertain: boolean;
  readonly serverStop?: AuditServerStop;

  constructor(code: AuditErrorCode, cost: AuditReadCost, executionUncertain: boolean, serverStop?: AuditServerStop) {
    super(`Pilot audit read stopped (${code})`);
    this.name = "AuditReadError";
    this.code = code;
    this.cost = cost;
    this.executionUncertain = executionUncertain;
    if (serverStop) this.serverStop = serverStop;
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// W-4 deltas c and d: any whole-minute UTC slot from the ledger, and the slot's own enrollment limit (0..2).
function validBindings({ dispatchId, dayNumber, scheduledAt, pending, newLimit }: AuditReadInput) {
  return typeof dispatchId === "string" && uuid.test(dispatchId) &&
    Number.isInteger(dayNumber) && dayNumber >= 1 && dayNumber <= 7 &&
    typeof scheduledAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(scheduledAt) &&
    Number.isFinite(Date.parse(scheduledAt)) && new Date(scheduledAt).toISOString() === scheduledAt &&
    Number.isInteger(newLimit) && newLimit >= 0 && newLimit <= 2 &&
    Array.isArray(pending) && pending.length + newLimit <= 6 && pending.length === new Set(pending).size &&
    pending.every((id) => Number.isSafeInteger(id) && id > 0 && Math.floor(id / 10000) % 100 === 2);
}

function utcClock(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(value)) return;
  const millis = Date.parse(value);
  if (Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 19) === value.slice(0, 19)) return value;
}

function boundedStop(payload: Record<string, unknown>): AuditServerStop | undefined {
  const reason = stopReasons.find((candidate) => candidate === payload.stop);
  if (!reason) return;
  const stop: AuditServerStop = { reason };
  if (reason === "1 MiB result cap exceeded") {
    const bytes = payload.projectedBytes;
    if (typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes >= resultCap && bytes <= 2_147_483_647) {
      stop.projectedBytes = bytes;
    }
    return stop;
  }
  const observedAt = utcClock(payload.observedAt);
  if (observedAt) stop.observedAt = observedAt;
  if (reason === "statement started outside the scheduled slot") {
    const started = utcClock(payload.statementStartedAt);
    if (started) stop.statementStartedAt = started;
  }
  if (reason === "projection cap exceeded" || reason === "exact-key or retained receipt integrity conflict") {
    for (const key of projectionCounts) {
      const value = payload[key];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) stop[key] = value;
    }
  }
  return stop;
}

function verifiedStatement() {
  const digest = (sql: string) => createHash("sha256").update(sql, "utf8").digest("hex");
  if (digest(source) !== AUDIT_SOURCE_SHA256) throw new Error("Source SELECT pin mismatch");
  const native = ["sample_at", "new_limit", "pending_ids"].reduce((sql, name, index) => {
    const parts = sql.split(`:'${name}'`);
    if (parts.length !== 2) throw new Error("SELECT parameter pin mismatch");
    return parts.join(`$${index + 1}`);
  }, source);
  if (digest(native) !== AUDIT_NATIVE_SHA256) throw new Error("Native SELECT pin mismatch");
  return native;
}

function rpcObject(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Pilot RPC returned no object");
  return value as Record<string, unknown>;
}

/** consume_read, then enter_read, then audit_read: three Data API calls, each its own committed transaction.
 * The permit (consume) and the entered mark (enter) commit before the SELECT is issued, so a lost reply or a crash
 * leaves the day spent and the database refuses any second audit_read for this permit. */
export async function readPilotDay(input: AuditReadInput): Promise<AuditReadEnvelope & { identity: AuditIdentity }> {
  const begin = performance.now();
  const elapsed = () => performance.now() - begin;
  let phase: AuditErrorCode = "binding";
  let selectsAttempted: 0 | 1 = 0;
  let returnedBytes = 0;
  let resultReceived = false;
  let serverStop: AuditServerStop | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  const cost = (outcome: AuditReadCost["outcome"]): AuditReadCost =>
    ({ selectsAttempted, providerRequests: 0, latencyMs: Math.ceil(elapsed()), returnedBytes, outcome });

  try {
    if (!validBindings(input)) throw new Error("Invalid SELECT bindings");
    const { dispatchId, dayNumber, scheduledAt, newLimit } = input;
    const pending = [...input.pending];
    const scheduled = Date.parse(scheduledAt);
    const checkSlot = () => {
      const lag = Date.now() - scheduled;
      if (lag < 0 || lag > 60_000) {
        phase = "outside_slot";
        throw new Error("Outside the scheduled audit slot");
      }
    };
    checkSlot();
    phase = "query_pin";
    // The SELECT now lives in the database (READER-API.sql); keep the release pin check on the bundled copy.
    verifiedStatement();
    phase = "configuration";
    // Cluster identity pinned outside the database: a PITR, promotion or new-project restore changes it.
    const systemId = process.env.WIGO_PILOT_DB_SYSTEM_ID;
    const timeline = Number(process.env.WIGO_PILOT_DB_TIMELINE);
    if (!systemId || !/^[1-9]\d{0,19}$/.test(systemId) || !Number.isSafeInteger(timeline) || timeline < 1 || !pilotApi("reader")) {
      throw new Error("Pilot reader configuration is unavailable");
    }
    timer = setTimeout(() => controller.abort(), Math.max(0, clientDeadlineMs - elapsed()));
    const call = (fn: string, args: Record<string, unknown>) => pilotRpc("reader", fn, args, controller.signal);

    phase = "permit";
    const consumed = await call("consume_read", { p_dispatch: dispatchId, p_system_identifier: systemId, p_timeline: timeline });
    const permit = consumed.status === 200 ? rpcObject(consumed.raw) : {};
    const token = permit.token;
    if (permit.status !== "consumed" || typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) {
      throw new Error("Read permit refused");
    }
    const identity: AuditIdentity = {
      systemIdentifier: String(permit.systemIdentifier), timeline: Number(permit.timeline),
      sessionUser: String(permit.sessionUser), role: String(permit.role),
    };
    const entered = await call("enter_read", { p_dispatch: dispatchId, p_token: token });
    if (entered.status !== 200 || rpcObject(entered.raw).status !== "entered") throw new Error("Entered mark refused");
    if (controller.signal.aborted || elapsed() > clientDeadlineMs) throw new Error("Audit client deadline before SELECT");
    checkSlot();

    phase = "query";
    selectsAttempted = 1;
    const audited = await call("audit_read", {
      p_dispatch: dispatchId, p_token: token, p_sample_at: scheduledAt, p_new_limit: newLimit, p_pending: pending,
    });
    resultReceived = true;
    returnedBytes = audited.bytes;
    if (returnedBytes > resultCap) {
      phase = "response_size";
      throw new Error("Audit result exceeds its byte cap");
    }
    phase = "response_invalid";
    if (audited.status !== 200) throw new Error("Audit call failed");
    const payload = rpcObject(audited.raw);
    if (Object.hasOwn(payload, "stop")) {
      phase = "server_stop";
      serverStop = boundedStop(payload);
      throw new Error("Audit SQL stopped the read");
    }
    if (typeof payload.status === "string") {
      phase = "audit_refused";
      throw new Error("The database refused the audit after the entered mark");
    }
    const measured = cost("received");
    if (controller.signal.aborted || measured.latencyMs > clientDeadlineMs) throw new Error("Audit client deadline after SELECT");
    return { dayNumber, scheduledAt, pending, newLimit, cost: measured, payload, identity };
  } catch {
    const code = controller.signal.aborted || (timer !== undefined && elapsed() > clientDeadlineMs) ? "deadline" : phase;
    const measured = cost(code);
    throw new AuditReadError(code, measured, measured.selectsAttempted === 1 && !resultReceived, serverStop);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
