import type { ForecastEditionState } from "./planningTypes";

/**
 * The one plain production line RSO shows when FORGE's newest update for a planned date was not published (TJ #197,
 * 2026-12-19): a held, failed or unfinished morning run leaves the date on its last good edition, or on none. An explicit
 * hold says so at once (forge-held-edition-20261220); a failed or unfinished run, once its last good edition is 30 h old.
 * Dates outside the plan, and dates whose edition is current, say nothing.
 */
export function forecastFreshnessNote(editions: ForecastEditionState[] | undefined, planDates: { from: string; to: string },
  timeZone: string): string | null {
  const planned = (editions ?? []).filter(edition => edition.date >= planDates.from && edition.date <= planDates.to);
  const lastGood = planned.filter(edition => (edition.state === "last_good" || edition.state === "held") && edition.issuedAt)
    .sort((a, b) => a.issuedAt!.localeCompare(b.issuedAt!));
  const missing = planned.some(edition => edition.state === "unavailable");
  if (!lastGood.length && !missing) return null;
  if (!lastGood.length) return "Today's forecast update is held, so some games have no current forecast.";
  const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone }).format(new Date(lastGood[0].issuedAt!));
  return `Forecasts from ${day}; today's update is held${missing ? ", and some games have no current forecast" : ""}.`;
}
