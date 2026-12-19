import { describe, expect, it } from "vitest";
import { forecastFreshnessNote } from "./forecastFreshness";

// TJ #197 (forge-gate-fix-20261219): one plain production line when today's FORGE update is held.
describe("forecastFreshnessNote", () => {
  const plan = { from: "2026-12-19", to: "2026-12-25" };
  const zone = "America/New_York";

  it("names the day of the last good edition when today's update is held", () => {
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "last_good", issuedAt: "2026-12-18T10:11:00.000Z" },
      { date: "2026-12-20", state: "last_good", issuedAt: "2026-12-18T10:12:00.000Z" }], plan, zone))
      .toBe("Forecasts from Dec 18; today's update is held.");
  });

  it("adds that some games have no current forecast, or says only that when no good edition serves", () => {
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "last_good", issuedAt: "2026-12-17T10:11:00.000Z" },
      { date: "2026-12-22", state: "unavailable", issuedAt: null }], plan, zone))
      .toBe("Forecasts from Dec 17; today's update is held, and some games have no current forecast.");
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "unavailable", issuedAt: null }], plan, zone))
      .toBe("Today's forecast update is held, so some games have no current forecast.");
  });

  it("says nothing for current editions, missing evidence, or dates outside the plan", () => {
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "current", issuedAt: "2026-12-19T10:11:00.000Z" }], plan, zone)).toBeNull();
    expect(forecastFreshnessNote(undefined, plan, zone)).toBeNull();
    expect(forecastFreshnessNote([{ date: "2026-12-26", state: "unavailable", issuedAt: null }], plan, zone)).toBeNull();
  });

  it("reads the edition's day in the league's time zone", () => {
    // 03:00Z on 12-18 is still 12-17 in Eastern time.
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "last_good", issuedAt: "2026-12-18T03:00:00.000Z" }], plan, zone))
      .toBe("Forecasts from Dec 17; today's update is held.");
  });
});
