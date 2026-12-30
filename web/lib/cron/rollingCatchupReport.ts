// What the daily report says about the rolling catch-up (PRD FR-27). The job runs up to 12 ticks inside one UTC day and
// carries leftover work to the next, so a planned `continued` stop is normal and only the day as a whole is caught up or not.
import { CATCHUP_JOB_NAME } from "lib/rollingCatchup/contract";

export const ROLLING_CATCHUP_ROUTE = "/api/v1/db/rolling-catchup";

export type CatchupReceipt = {
  time: string;
  outcome: "success" | "failure" | "continued" | "skipped" | "unknown";
  /** The audit row's stored telemetry, or null when it cannot be read. */
  telemetry: Record<string, unknown> | null;
};
export type CatchupDay = {
  day: string;
  /** `caught_up` needs a tick that succeeded and a newest tick that still found nothing left. Everything else is not. */
  result: "caught_up" | "in_progress" | "carried" | "alarm" | "unknown";
  text: string;
};

export const isRollingCatchup = (row: { jobName: string; routePath: string | null }) =>
  row.jobName === CATCHUP_JOB_NAME || row.routePath === ROLLING_CATCHUP_ROUTE;

/** The last tick may start until 17:05Z and runs for at most 4 minutes, and nothing is written after 17:15Z. */
const DAY_ENDS_MINUTE = 17 * 60 + 15;

export function assessCatchupDays(receipts: CatchupReceipt[], now: Date): CatchupDay[] {
  const days = new Map<string, CatchupReceipt[]>();
  for (const receipt of receipts) {
    const at = Date.parse(receipt.time);
    if (!Number.isFinite(at)) continue;
    const day = new Date(at).toISOString().slice(0, 10);
    days.set(day, [...(days.get(day) ?? []), receipt]);
  }
  const slotOpen = now.getUTCHours() * 60 + now.getUTCMinutes() < DAY_ENDS_MINUTE;
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, unsorted]) => {
    const ticks = [...unsorted].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    const last = ticks[ticks.length - 1];
    const told = last.telemetry ?? {};
    const number = (key: string) => (typeof told[key] === "number" ? told[key] as number : null);
    const reason = typeof told.stopReason === "string" ? told.stopReason : "no reason recorded";
    const left = number("playersRemaining");
    const complete = told.caughtUp === true && told.coverage === "complete" && left === 0;

    const result: CatchupDay["result"] = last.outcome === "failure" ? "alarm"
      : last.telemetry === null || last.outcome === "unknown" ? "unknown"
      : complete && last.outcome !== "continued" && (told.mode === "shadow" || told.mode === "write")
        && ticks.some((tick) => tick.outcome === "success" && tick.telemetry?.mode === told.mode) ? "caught_up"
      : day === now.toISOString().slice(0, 10) && slotOpen ? "in_progress" : "carried";

    const waiting = [["deferredK1", "waiting for the Rankings cutoff"], ["needsApproval", "need approval"],
      ["absorbedWithoutApproval", "absorbed without approval"], ["unitsFailedState", "failed"]]
      .flatMap(([key, label]) => (number(key) ? [`${number(key)} ${label}`] : []));
    const remaining = `${left ?? "an unknown number of"} left in the queue${waiting.length ? ` (${waiting.join(", ")})` : ""}`;
    const at = `${new Date(Date.parse(last.time)).toISOString().slice(11, 16)}Z`;
    const headline = {
      caught_up: `caught up at ${at}`,
      in_progress: `in progress at ${at}, ${remaining}, last stop: ${reason}`,
      carried: `NOT caught up at ${at}, ${remaining}, last stop: ${reason}. The work carries to the next day`,
      alarm: `ALARM at ${at}: ${reason}, ${remaining}. The day cannot be read as complete`,
      unknown: `the newest tick, at ${at}, left no readable result. Whether the day is caught up is unknown`,
    }[result];
    const counted = (["success", "continued", "skipped", "failure", "unknown"] as const).flatMap((outcome) => {
      const n = ticks.filter((tick) => tick.outcome === outcome).length;
      return n ? [`${n} ${outcome === "success" ? "caught up" : outcome === "failure" ? "failed" : outcome}`] : [];
    });
    const mode = told.mode === "shadow" ? " (shadow, no rolling row written)" : told.mode === "write" ? " (write)" : "";
    const shadow = ticks.filter(tick => tick.telemetry?.mode === "shadow");
    const hypothetical = shadow.length && shadow.every(t => typeof t.telemetry?.rowsWouldWrite === "number")
      ? ' Shadow ticks wrote 0 rows and would write ' + shadow.reduce((sum, t) => sum + Number(t.telemetry?.rowsWouldWrite), 0) + '.' : "";
    const peakParked = Math.max(0, ...ticks.map(t => typeof t.telemetry?.parkedReads === "number" ? t.telemetry.parkedReads : 0));
    const parked = peakParked ? " Peak: " + peakParked + " parked after inconsistent reads." : "";
    // A missing counter cannot establish zero. Sum events only within the receipts we saw.
    const observed = (key: "non200Reads" | "parkedNon200Reads") => {
      let total = 0, incomplete = false;
      for (const tick of ticks) {
        const count = tick.telemetry?.[key];
        if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) total += count;
        else incomplete = true;
      }
      if (!incomplete) return String(total);
      return total > 0 ? `at least ${total}` : "unknown";
    };
    const unsupported = ` Non-200 successes across ${ticks.length} observed receipt${ticks.length === 1 ? "" : "s"}` +
      ` — rejected attempts ${observed("non200Reads")}, newly parked units ${observed("parkedNon200Reads")}.`;
    const earlierFailures = ticks.slice(0, -1).filter(t => t.outcome === "failure");
    const alarm = earlierFailures.length ? " ALARM earlier today: " + earlierFailures.map(t =>
      new Date(t.time).toISOString().slice(11, 16) + "Z " + String(t.telemetry?.stopReason ?? "failed")).join(", ") + "." : "";
    return { day, result: earlierFailures.length ? "alarm" as const : result, text: `Rolling catch-up ${day}${mode}: ${headline}. ${ticks.length} tick(s) seen: ${counted.join(", ")}.${hypothetical}${parked}${unsupported}${alarm}` };
  });
}
