import type { ForecastEditionState } from "./planningTypes";

/**
 * The one plain production line RSO shows when FORGE's newest update for a planned date was not published (TJ #197,
 * 2026-12-19): the date stays on its last good edition, or on none. Only an observed hold says held, and only an observed
 * failure says failed (forge-held-edition-20261220, brief 2); an edition past 30 h with neither says today's update has not
 * arrived, and one whose newer runs could not be read says so. Dates outside the plan, and current or pending dates (today's
 * run has not run for them yet), say nothing.
 */
export function forecastFreshnessNote(editions: ForecastEditionState[] | undefined, planDates: { from: string; to: string },
  timeZone: string): string | null {
  const planned = (editions ?? []).filter(edition => edition.date >= planDates.from && edition.date <= planDates.to);
  const served = planned.filter(edition => ["held", "failed", "last_good", "unknown"].includes(edition.state) && edition.issuedAt)
    .sort((a, b) => a.issuedAt!.localeCompare(b.issuedAt!));
  const missing = planned.some(edition => edition.state === "unavailable");
  if (!served.length && !missing) return null;
  const held = planned.some(edition => edition.state === "held" || edition.heldAt);
  const failed = planned.some(edition => edition.state === "failed" || edition.failedAt);
  if (!served.length) return held ? "Today's forecast update is held, so some games have no current forecast."
    : failed ? "Today's forecast update failed, so some games have no current forecast." : "Some games have no current forecast.";
  const reason = held ? "is held" : failed ? "failed" : served.some(edition => edition.state === "last_good") ? "has not arrived"
    : "could not be checked";
  const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone }).format(new Date(served[0].issuedAt!));
  return `Forecasts from ${day}; today's update ${reason}${missing ? ", and some games have no current forecast" : ""}.`;
}
