import { describe, expect, it } from "vitest";
import vercelConfiguration from "../../vercel.json";
import { allVercelRunsSilent, vercelRunEvidence, type VercelRunReceipt } from "./vercelRunEvidence";

const field = (expression: string, value: number) => expression.split(",").some((part) => {
  const [range, step] = part.split("/");
  return range === "*" ? value % Number(step ?? 1) === 0 : Number(range) === value;
});
const isSlot = (schedule: string, ms: number) => {
  const [minute, hour] = schedule.split(" "), date = new Date(ms);
  return field(minute!, date.getUTCMinutes()) && field(hour!, date.getUTCHours());
};
const now = new Date("2026-12-22T13:00:48Z"), since = new Date("2026-12-21T13:00:48Z");
const read = (schedule: string, receipts: VercelRunReceipt[], more: Partial<Parameters<typeof vercelRunEvidence>[0]> = {}) =>
  vercelRunEvidence({ routePath: "/api/x", schedule, maxDurationMs: 240_000, receipts, since, now, receiptsComplete: true, isSlot, ...more });
const at = (startedAt: string, response: VercelRunReceipt["response"] = { success: true }) => ({ startedAt, response });

describe("vercelRunEvidence", () => {
  it("warns about a due run with no receipt, and calls nothing a failure", () => {
    expect(read("0 11 * * *", [])).toEqual({ state: "no_evidence", dueRuns: 1, recordedRuns: 0, lastDueAt: "2026-12-22T11:00:00.000Z", reason: null });
    expect(read("0 11 * * *", [at("2026-12-22T11:00:04Z", { success: false, error: "x" })]).state).toBe("ran");
  });

  it("judges the latest due run, so an earlier receipt does not cover it", () => {
    expect(read("0 * * * *", [at("2026-12-22T11:00:09Z")])).toMatchObject({ state: "no_evidence", dueRuns: 23, recordedRuns: 1 });
    expect(read("0 * * * *", [at("2026-12-22T12:00:09Z")])).toMatchObject({ state: "ran", recordedRuns: 1 });
  });

  it("waits for the longest run plus two minutes before asking for a receipt", () => {
    expect(read("55 12 * * *", []).state).toBe("not_due");
    expect(read("54 12 * * *", []).state).toBe("no_evidence");
    expect(read("54 12 * * *", [], { maxDurationMs: 420_000 }).state).toBe("not_due");
    expect(read("0 13 * * *", []).state).toBe("not_due");
  });

  it("does not credit a run from another time of day, but allows a slow start", () => {
    expect(read("0 11 * * *", [at("2026-12-22T11:20:00Z")]).state).toBe("no_evidence");
    expect(read("0 11 * * *", [at("2026-12-22T11:03:00Z")]).state).toBe("ran");
    expect(read("0 11 * * *", [at("2026-12-22T10:59:58Z")]).state).toBe("ran");
  });

  it("separates a skip from a job that is switched off", () => {
    const one = (response: VercelRunReceipt["response"]) => read("0 11 * * *", [at("2026-12-22T11:00:04Z", response)]);
    expect(one({ success: true, skipped: true, reason: "no_games" })).toMatchObject({ state: "skipped", reason: "no_games" });
    expect(one({ success: true, skipped: true, reason: "Prospect writes are disabled." }).state).toBe("disabled");
    expect(one({ skipped: true, reason: "The grouped alias worker is off", verifiedClears: 0 }).state).toBe("disabled");
    expect(one({ disabled: true }).state).toBe("disabled");
    expect(one({ suspended: true, resumesAt: "x" })).toMatchObject({ state: "disabled", reason: "suspended" });
    expect(one(null).state).toBe("ran");
  });

  it("reads the once-a-day receipt of a route that is quiet while off, for that route only", () => {
    const receipts = [at("2026-12-22T12:00:01Z", { disabled: true })];
    expect(read("* * * * *", receipts, { routePath: "/api/internal/yahoo-live-draft" })).toMatchObject({ state: "disabled", recordedRuns: 1 });
    expect(read("* * * * *", receipts).state).toBe("no_evidence");
    expect(read("* * * * *", [at("2026-12-22T12:00:01Z")], { routePath: "/api/internal/yahoo-live-draft" }).state).toBe("no_evidence");
  });

  it("does not guess when receipts are incomplete", () => {
    expect(read("0 11 * * *", [], { receiptsComplete: false }).state).toBe("not_checked");
    expect(read("0 11 * * *", [at("2026-12-22T11:00:04Z")], { receiptsComplete: false }).state).toBe("ran");
  });

  it("counts UTC runs the same way on both New York clock changes", () => {
    for (const day of ["2027-03-14", "2026-11-01"]) {
      const range = { now: new Date(`${day}T13:00:48Z`), since: new Date(Date.parse(`${day}T13:00:48Z`) - 86_400_000) };
      expect(read("0 11 * * *", [at(`${day}T11:00:03Z`)], range)).toMatchObject({ state: "ran", dueRuns: 1 });
      expect(read("37 * * * *", [], range).dueRuns).toBe(24);
    }
  });

  it("tells one silent job from all of them", () => {
    const silent = read("0 11 * * *", []), ran = read("0 11 * * *", [at("2026-12-22T11:00:04Z")]), later = read("0 13 * * *", []);
    expect(allVercelRunsSilent([silent, silent, later])).toBe(true);
    expect(allVercelRunsSilent([silent, ran])).toBe(false);
    expect(allVercelRunsSilent([later])).toBe(false);
  });

  it("gives every configured schedule except the report's own a due run in a normal day", () => {
    const notDue = vercelConfiguration.crons.filter((cron) => read(cron.schedule, []).state === "not_due").map((cron) => cron.path);
    expect(notDue).toEqual(["/api/v1/db/cron-report"]);
  });
});
