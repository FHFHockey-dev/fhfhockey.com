import type { Season } from "lib/NHL/types";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function validDay(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_ONLY.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function easternDay(asOf: Date): string | null {
  if (!Number.isFinite(asOf.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(asOf);
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  const day = `${get("year")}-${get("month")}-${get("day")}`;
  return validDay(day) ? day : null;
}

/** The same page stamp fixes the request day and the later source comparison.
 * Season bounds are calendar days, not instants at UTC midnight. */
export function homepageStandingsRequestDay(
  builtAt: string, season: { startDate?: unknown; endDate?: unknown } | null,
): { day: string; today: string; validBounds: boolean } | null {
  const today = easternDay(new Date(builtAt));
  if (!today) return null;
  const start = season?.startDate;
  const end = season?.endDate;
  if (!validDay(start) || !validDay(end) || end < start) {
    return { day: today, today, validBounds: false };
  }
  // Only cap to a completed season; never request a future date, including
  // the evening before the season end or a not-yet-started season.
  return { day: end < today ? end : today, today, validBounds: true };
}

function previousDay(day: string): string {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** The existing selected season's regular-season end is the latest standings day
 * that must be present after regular-season play ends, including playoffs. */
export function homepageStandingsRegularSeasonEnd(
  season: Season, selectedStart: string,
): string | null {
  const end = selectedStart === season.regularSeasonStartDate
    ? season.regularSeasonEndDate
    : selectedStart === season.lastRegularSeasonStartDate
      ? season.lastRegularSeasonEndDate : null;
  return validDay(selectedStart) && validDay(end) && end >= selectedStart ? end : null;
}

/** Preserve the existing request/fallback behavior. Requested URL and response
 * arrival time are NOT evidence of the day the NHL standings describe. */
export async function readHomepageStandingsResponse(
  fetchJson: (url: string) => Promise<any>, requestedDay: string,
) {
  let response = await fetchJson(`https://api-web.nhle.com/v1/standings/${requestedDay}`);
  if (!Array.isArray(response?.standings) || response.standings.length === 0) {
    response = await fetchJson("https://api-web.nhle.com/v1/standings/now");
  }
  return response;
}

/** Carry each actual source row date without filling it from the request or top
 * level standingsDateTimeUtc. Values, defaults and rank order otherwise unchanged. */
export function mapHomepageStandingsRows(raw: any[]) {
  return raw.map((team: any) => ({
    leagueSequence: team.leagueSequence ?? 99,
    teamName: team.teamName?.default ?? "Unknown Team",
    teamAbbreviation: team.teamAbbrev?.default ?? "NHL",
    gamesPlayed: team.gamesPlayed ?? 0,
    wins: team.wins ?? 0,
    losses: team.losses ?? 0,
    otLosses: team.otLosses ?? 0,
    points: team.points ?? 0,
    pointPercentage: team.pointPctg ?? 0,
    streak: team.streakCode ?? "—",
    conference: team.conferenceName ?? null,
    division: team.divisionName ?? null,
    teamLogo: team.teamLogo ??
      `https://assets.nhle.com/logos/nhl/svg/${team.teamAbbrev?.default ?? "NHL"}_light.svg`,
    date: typeof team.date === "string" ? team.date : null,
  })).sort((a, b) => a.leagueSequence - b.leagueSequence);
}

export function homepageStandingsSource(
  rows: readonly { date?: unknown }[], asOf: Date, regularSeasonEnd?: string | null,
): { day: string | null; status: "current" | "old" | "unknown"; label: string | null } {
  const today = easternDay(asOf);
  const first = rows[0]?.date;
  if (!today || !validDay(first) || first > today ||
      !rows.every((row) => validDay(row?.date) && row.date === first)) {
    return { day: null, status: "unknown", label: null };
  }
  const label = "Standings of " + new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC", month: "long", day: "numeric",
  }).format(new Date(first + "T00:00:00Z"));
  const yesterday = previousDay(today);
  // Undefined is compatible with callers without a season context. An explicit
  // null/malformed bound from the homepage selection means freshness unknown.
  if (regularSeasonEnd !== undefined && !validDay(regularSeasonEnd)) {
    return { day: first, status: "unknown", label };
  }
  const threshold = validDay(regularSeasonEnd) && regularSeasonEnd < yesterday
    ? regularSeasonEnd : yesterday;
  return { day: first, label, status: first < threshold ? "old" : "current" };
}
