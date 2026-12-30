import { describe, expect, it } from "vitest";
import { assessCatchupDays, type CatchupReceipt } from "./rollingCatchupReport";

const REPORT = new Date("2026-12-29T13:00:40Z");
const tick = (time: string, outcome: CatchupReceipt["outcome"], over: Record<string, unknown> = {}): CatchupReceipt => ({ time: `2026-12-28T${time}:09Z`, outcome,
  telemetry: { mode: "write", caughtUp: outcome === "success", coverage: "complete", playersRemaining: outcome === "success" ? 0 : 3, stopReason: outcome === "success" ? "caught_up" : "budget", ...over } });
const day = (ticks: CatchupReceipt[], now = REPORT) => assessCatchupDays(ticks, now)[0];

describe("assessCatchupDays", () => {
  it("is caught up only when the newest tick still found nothing left", () => {
    expect(day([tick("17:00", "success"), tick("14:15", "continued")])).toMatchObject({ day: "2026-12-28", result: "caught_up" });
    expect(day([tick("16:00", "success"), tick("17:00", "continued")]).result).toBe("carried");
    // A gate closed after the queue was already empty: nothing is left, and an earlier tick did finish its checks.
    expect(day([tick("16:00", "success"), tick("17:00", "skipped", { caughtUp: true, playersRemaining: 0, stopReason: "gate:forge" })]).result).toBe("caught_up");
  });

  it.each([
    ["switched off", [tick("17:00", "skipped", { caughtUp: true, playersRemaining: 0, stopReason: "mode_off" })]],
    ["held by a gate all day", [tick("14:15", "skipped"), tick("17:00", "skipped")]],
    ["incomplete coverage", [tick("16:00", "success"), tick("17:00", "skipped", { caughtUp: true, playersRemaining: 0, coverage: "degraded" })]],
    ["a remaining count that contradicts the flag", [tick("17:00", "success", { playersRemaining: 2 })]],
  ])("never calls a day caught up when it was %s", (_name, ticks) => {
    expect(day(ticks).result).toBe("carried");
  });

  it("says what is left and why it waits", () => {
    const { text } = day([tick("14:15", "skipped"), tick("17:00", "continued", { stopReason: "deferred_k1", playersRemaining: 5, deferredK1: 4, needsApproval: 1 })]);
    expect(text).toBe("Rolling catch-up 2026-12-28 (write): NOT caught up at 17:00Z, 5 left in the queue (4 waiting for the Rankings cutoff, 1 need approval), last stop: deferred_k1. The work carries to the next day. 2 tick(s) seen: 1 continued, 1 skipped. Non-200 successes across 2 observed receipts — rejected attempts unknown, newly parked units unknown.");
  });

  it("reports an alarm over everything else, and unreadable evidence as unknown", () => {
    expect(day([tick("16:45", "success"), tick("17:00", "failure", { caughtUp: true, playersRemaining: 0, stopReason: "previous_tick_killed:1" })]))
      .toMatchObject({ result: "alarm", text: expect.stringContaining("previous_tick_killed:1") });
    expect(day([tick("16:45", "success"), { ...tick("17:00", "continued"), telemetry: null }]).result).toBe("unknown");
    expect(day([{ ...tick("17:00", "success"), outcome: "unknown" }]).result).toBe("unknown");
  });

  it("is in progress only until today's slot closes", () => {
    const ticks = [tick("14:15", "continued")];
    expect(day(ticks, new Date("2026-12-28T15:00:00Z")).result).toBe("in_progress");
    expect(day(ticks, new Date("2026-12-28T17:15:00Z")).result).toBe("carried");
  });

  it("names shadow, keeps days apart, and says nothing without receipts", () => {
    const days = assessCatchupDays([tick("17:00", "success", { mode: "shadow" }), { ...tick("17:00", "continued"), time: "2026-12-27T17:00:09Z" }], REPORT);
    expect(days.map((entry) => [entry.day, entry.result])).toEqual([["2026-12-27", "carried"], ["2026-12-28", "caught_up"]]);
    expect(days[1].text).toContain("(shadow, no rolling row written)");
    expect(assessCatchupDays([], REPORT)).toEqual([]);
  });
});

it("does not use a shadow success to qualify write mode", () => {
  expect(day([tick("14:15", "success", { mode: "shadow" }), tick("17:00", "skipped", { caughtUp: true, playersRemaining: 0 })]).result).toBe("carried");
});

it("keeps a killed tick visible after recovery", () => {
  const result = day([tick("14:15", "failure", {stopReason:"previous_tick_killed:1"}), tick("17:00","success")]);
  expect(result.text).toContain("caught up");
  expect(result.text).toContain("ALARM");
  expect(result.result).toBe("alarm");
  expect(result.text).toContain("previous_tick_killed:1");
});

it("reports parked reads even if a later tick omits their count", () => {
  const d = day([tick("14:15","failure",{parkedReads:2}), tick("17:00","success")]);
  expect(d.text).toContain("2 parked after inconsistent reads");
});
