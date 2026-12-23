import { datesBetween, planningDay, undatedGameCutoff } from "lib/rosterScheduleOptimizer/planningDates";

export type WindowGame = { date: string; team: string; startsAt: string | null; status: string };
export type SkippedDate = { date: string; reason: "started" | "start_unknown" | "no_forecast" | "schedule_unconfirmed" }
  /** A traded or dropped player plays that day without a projection for this scoring. */
  | { date: string; reason: "player_unprojected"; players: string[];
    /** Those of them who are goalies with no known start chance; FORGE sends such a goalie without a projection. */ noChance?: string[] };

/** The dates both teams are compared on. RSO's rule decides what has started (a game at or before `asOf`, or an undated game not
 * clearly in the future). This page can't see who was already in either lineup, so a date with a started game is left out for both
 * teams, before and after alike, instead of guessing at the locked spots.
 * An off-day has no NHL game that isn't postponed or cancelled. It is neither compared nor left out: there is nothing to project. */
export function comparableDates({ from, through, asOf, timeZone, teams, games, forecastDates, scheduleComplete }: {
  from: string; through: string; asOf: string; timeZone: string; teams: Set<string>; games: WindowGame[]; forecastDates: Set<string>; scheduleComplete: boolean }) {
  const now = Date.parse(asOf), undated = undatedGameCutoff(asOf, timeZone), today = planningDay(asOf);
  const dates: string[] = [], offDays: string[] = [], skipped: SkippedDate[] = [];
  for (const date of datesBetween(from, through)) {
    const onDate = games.filter(game => game.date === date && !["postponed", "cancelled"].includes(game.status)), playing = onDate.filter(game => teams.has(game.team));
    if (!onDate.length) { if (scheduleComplete) offDays.push(date); else skipped.push({ date, reason: "schedule_unconfirmed" }); }
    else if (date < today || playing.some(game => game.status !== "scheduled" || game.startsAt !== null && !(Date.parse(game.startsAt) > now))) skipped.push({ date, reason: "started" });
    else if (playing.some(game => game.startsAt === null && !(game.date > undated))) skipped.push({ date, reason: "start_unknown" });
    // Any NHL game counts here, not only these teams': a date FORGE hasn't reached must never look covered.
    else if (!forecastDates.has(date)) skipped.push({ date, reason: "no_forecast" });
    else dates.push(date);
  }
  return { dates, offDays, skipped };
}

export type EditionRow = { date: string; issuedAt: string; modelVersion: string | null; revisionId: string };
export type Edition = { status: "one"; key: string; from: string; to: string } | { status: "mixed"; from: string; to: string } | { status: "none" };
/** FORGE's morning update writes one run per date, minutes apart, on one model version. That is one edition; two update days or two
 * model versions are not. `key` changes when any run does. */
export function forecastEdition(rows: EditionRow[]): Edition {
  if (!rows.length) return { status: "none" };
  const issued = rows.map(row => row.issuedAt).sort((a, b) => Date.parse(a) - Date.parse(b)), from = issued[0], to = issued[issued.length - 1];
  const versions = new Set(rows.map(row => row.modelVersion ?? "")), days = new Set(issued.map(planningDay));
  if (versions.size !== 1 || versions.has("") || days.size !== 1) return { status: "mixed", from, to };
  return { status: "one", from, to, key: JSON.stringify([...versions, ...new Set(rows.map(row => `${row.date}|${row.revisionId}`))].sort()) };
}
