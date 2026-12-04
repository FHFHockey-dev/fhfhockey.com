import { pilotRpc } from "./connection";
import type { PilotDispatch, PilotEnvelope } from "./handler";

// Each call is one Data API request, so one autocommitted control transaction as wigo_pilot_control (W-4 delta a).
// Never retry after an uncertain reply.
async function callControl(fn: "begin_slot" | "finish_slot", args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { status, raw, bytes } = await pilotRpc("control", fn, args, AbortSignal.timeout(5000));
  if (status !== 200 || bytes > 1048576) throw new Error("Invalid pilot control receipt");
  const receipt: unknown = JSON.parse(raw);
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || !("status" in receipt)) {
    throw new Error("Missing pilot control status");
  }
  return receipt as Record<string, unknown>;
}

export function beginSlot({ dispatchId, dayNumber, scheduledAt }: PilotDispatch) {
  return callControl("begin_slot", { p_dispatch: dispatchId, p_day: dayNumber, p_slot: scheduledAt });
}

export function finishSlot({ dispatchId, dayNumber }: PilotDispatch, envelope: PilotEnvelope) {
  return callControl("finish_slot", { p_dispatch: dispatchId, p_day: dayNumber, p_receipt: envelope });
}
