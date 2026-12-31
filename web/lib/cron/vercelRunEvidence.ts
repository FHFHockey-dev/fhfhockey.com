/**
 * What the last 24 hours of receipts say about each schedule in vercel.json.
 *
 * Vercel keeps no run history this report can read, and does not promise that every run happens. So a due run with no
 * receipt is `no_evidence`: a warning to look, never a failure. A receipt can come from a run started by hand near the
 * same minute, so `ran` means a run was recorded at that time, not that Vercel started it.
 */
export type VercelRunState = "ran" | "skipped" | "disabled" | "not_due" | "no_evidence" | "not_checked";

export type VercelRunEvidence = {
  state: VercelRunState;
  /** Due runs in the window, and how many of them left a receipt. */
  dueRuns: number;
  recordedRuns: number;
  lastDueAt: string | null;
  reason: string | null;
  /** Identity of the actual latest-due receipt, if supplied by the caller. */
  lastDueReceiptKey?: string;
};

export type VercelRunReceipt = { startedAt: string; receiptKey?: string; response: Record<string, unknown> | null };

/** These write no receipt for an ordinary minute while switched off, only one a day. Their last receipt says so. */
const QUIET_WHILE_OFF = new Set(["/api/internal/yahoo-live-draft"]);
/** Vercel starts a run within its minute; the rest allows a slow cold start. A later run belongs to no slot. */
const START_WINDOW_MS = 5 * 60_000;
/** After the longest a function may run, time to store its receipt. */
const RECEIPT_MARGIN_MS = 2 * 60_000;
const MINUTE_MS = 60_000;

/** Read only from what the route itself said. A failed run still ran; its failure is reported elsewhere. */
function stateOfReceipt(response: Record<string, unknown> | null): Pick<VercelRunEvidence, "state" | "reason"> {
  const reason = typeof response?.reason === "string" && response.reason.trim() ? response.reason.trim().slice(0, 120) : null;
  if (response?.disabled === true || response?.suspended === true) return { state: "disabled", reason: reason ?? (response.suspended === true ? "suspended" : null) };
  if (response?.skipped === true || response?.outcome === "skipped") {
    return { state: reason && /\b(?:disabled|is off)\b/i.test(reason) ? "disabled" : "skipped", reason };
  }
  return { state: "ran", reason: null };
}

export function vercelRunEvidence(args: {
  routePath: string;
  schedule: string;
  maxDurationMs: number;
  receipts: readonly VercelRunReceipt[];
  since: Date;
  now: Date;
  /** False when the receipts could not all be read: then an absent one proves nothing. */
  receiptsComplete: boolean;
  isSlot: (schedule: string, slotMs: number) => boolean;
}): VercelRunEvidence {
  const lastJudged = args.now.getTime() - args.maxDurationMs - RECEIPT_MARGIN_MS;
  const slots: number[] = [];
  for (let slot = Math.ceil(args.since.getTime() / MINUTE_MS) * MINUTE_MS; slot <= args.now.getTime(); slot += MINUTE_MS) {
    if (args.isSlot(args.schedule, slot)) slots.push(slot);
  }
  const due = slots.filter((slot) => slot <= lastJudged);
  if (due.length === 0) return { state: "not_due", dueRuns: 0, recordedRuns: 0, lastDueAt: null, reason: null };

  const bySlot = new Map<number, VercelRunReceipt>();
  const receipts = [...args.receipts].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  for (const receipt of receipts) {
    // Clocks may differ by a moment, so a start just before its minute still counts.
    const start = Date.parse(receipt.startedAt) + 5_000;
    const slot = slots.findLast((candidate) => candidate <= start);
    if (slot != null && start - slot <= START_WINDOW_MS) bySlot.set(slot, receipt);
  }
  const lastDue = due[due.length - 1]!;
  const base = { dueRuns: due.length, recordedRuns: due.filter((slot) => bySlot.has(slot)).length, lastDueAt: new Date(lastDue).toISOString() };
  const receipt = bySlot.get(lastDue);
  if (receipt) return { ...base, ...stateOfReceipt(receipt.response),
    ...(receipt.receiptKey ? { lastDueReceiptKey: receipt.receiptKey } : {}) };
  if (QUIET_WHILE_OFF.has(args.routePath) && receipts.length > 0) {
    const last = stateOfReceipt(receipts[receipts.length - 1]!.response);
    if (last.state === "disabled") return { ...base, ...last };
  }
  return { ...base, state: args.receiptsComplete ? "no_evidence" : "not_checked", reason: null };
}

/** Every due schedule silent at once points at Vercel's project-wide switch, not at one job. */
export function allVercelRunsSilent(evidence: readonly VercelRunEvidence[]): boolean {
  const due = evidence.filter((entry) => entry.state !== "not_due" && entry.state !== "not_checked");
  return due.length > 1 && due.every((entry) => entry.state === "no_evidence");
}
