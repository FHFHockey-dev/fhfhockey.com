import { describe, expect, it } from "vitest";
import { forecastFreshnessNote } from "./forecastFreshness";

// TJ #197 (forge-gate-fix-20261219): one plain production line when today's FORGE update is held.
describe("forecastFreshnessNote", () => {
  const plan = { from: "2026-12-19", to: "2026-12-25" };
  const zone = "America/New_York";

  it("names the day of the last good edition when today's update is held", () => {
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "held", issuedAt: "2026-12-18T10:11:00.000Z", heldAt: "2026-12-19T10:05:00.000Z" },
      { date: "2026-12-20", state: "held", issuedAt: "2026-12-18T10:12:00.000Z", heldAt: "2026-12-19T10:06:00.000Z" }], plan, zone))
      .toBe("Forecasts from Dec 18; today's update is held.");
  });

  // Brief 2 (forge-held-edition): only an observed hold says held. The copy for every state, one line each.
  it("says held only for an observed hold, and gives each other state its own plain line", () => {
    const good = { issuedAt: "2026-12-18T10:11:00.000Z" };
    const note = (...editions: Parameters<typeof forecastFreshnessNote>[0] & object) => forecastFreshnessNote(editions, plan, zone);
    expect(note({ date: "2026-12-19", state: "failed", ...good, failedAt: "2026-12-19T10:05:00.000Z" })).toBe("Forecasts from Dec 18; today's update failed.");
    expect(note({ date: "2026-12-19", state: "last_good", ...good })).toBe("Forecasts from Dec 18; today's update has not arrived.");
    expect(note({ date: "2026-12-19", state: "unknown", ...good })).toBe("Forecasts from Dec 18; today's update could not be checked.");
    expect(note({ date: "2026-12-19", state: "pending", ...good })).toBeNull();
    expect(note({ date: "2026-12-19", state: "current", ...good })).toBeNull();
    expect(note({ date: "2026-12-19", state: "unavailable", issuedAt: null })).toBe("Some games have no current forecast.");
    expect(note({ date: "2026-12-19", state: "unavailable", issuedAt: null, heldAt: "2026-12-19T10:05:00.000Z" }))
      .toBe("Today's forecast update is held, so some games have no current forecast.");
    expect(note({ date: "2026-12-19", state: "unavailable", issuedAt: null, failedAt: "2026-12-19T10:05:00.000Z" }))
      .toBe("Today's forecast update failed, so some games have no current forecast.");
    // Several states: the strongest observed fact speaks (held, then failed, then not arrived, then unchecked), from the oldest day.
    expect(note({ date: "2026-12-19", state: "unknown", issuedAt: "2026-12-19T10:11:00.000Z" },
      { date: "2026-12-20", state: "held", issuedAt: "2026-12-18T10:11:00.000Z", heldAt: "2026-12-19T10:05:00.000Z" },
      { date: "2026-12-21", state: "failed", issuedAt: "2026-12-17T10:11:00.000Z", failedAt: "2026-12-19T10:06:00.000Z" },
      { date: "2026-12-22", state: "unavailable", issuedAt: null }))
      .toBe("Forecasts from Dec 17; today's update is held, and some games have no current forecast.");
  });

  it("adds that some games have no current forecast, or says only that when no good edition serves", () => {
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "last_good", issuedAt: "2026-12-17T10:11:00.000Z" },
      { date: "2026-12-22", state: "unavailable", issuedAt: null }], plan, zone))
      .toBe("Forecasts from Dec 17; today's update has not arrived, and some games have no current forecast.");
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "unavailable", issuedAt: null }], plan, zone))
      .toBe("Some games have no current forecast.");
  });

  it("says nothing for current editions, missing evidence, or dates outside the plan", () => {
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "current", issuedAt: "2026-12-19T10:11:00.000Z" }], plan, zone)).toBeNull();
    expect(forecastFreshnessNote(undefined, plan, zone)).toBeNull();
    expect(forecastFreshnessNote([{ date: "2026-12-26", state: "unavailable", issuedAt: null }], plan, zone)).toBeNull();
  });

  // forge-held-edition-20261220: an explicit hold reads like the 30 h rule, at once, on the plan's first and last dates.
  it("names a held date at once, from its last good edition, on the plan's first and last dates but not past them", () => {
    const held = (date: string) => ({ date, state: "held" as const, issuedAt: "2026-12-18T10:05:00.000Z", heldAt: "2026-12-19T10:05:00.000Z" });
    expect(forecastFreshnessNote([held("2026-12-19")], plan, zone)).toBe("Forecasts from Dec 18; today's update is held.");
    expect(forecastFreshnessNote([held("2026-12-25")], plan, zone)).toBe("Forecasts from Dec 18; today's update is held.");
    expect(forecastFreshnessNote([held("2026-12-26")], plan, zone)).toBeNull();
    // Held with no good edition: unavailable, and the held time does not invent a day.
    expect(forecastFreshnessNote([{ date: "2026-12-25", state: "unavailable", issuedAt: null, heldAt: "2026-12-19T10:12:00.000Z" }], plan, zone))
      .toBe("Today's forecast update is held, so some games have no current forecast.");
  });

  it("reads the edition's day in the league's time zone", () => {
    // 03:00Z on 12-18 is still 12-17 in Eastern time.
    expect(forecastFreshnessNote([{ date: "2026-12-19", state: "last_good", issuedAt: "2026-12-18T03:00:00.000Z" }], plan, zone))
      .toBe("Forecasts from Dec 17; today's update has not arrived.");
  });
});
