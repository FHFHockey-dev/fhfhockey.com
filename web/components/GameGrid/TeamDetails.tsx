import { addDays, endOfWeek, format, isValid, parseISO } from "date-fns";
import { DAYS, EXTENDED_DAYS, EXTENDED_DAY_ABBREVIATION, GameData, WeekData } from "lib/NHL/types";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import { useTeam } from "./contexts/GameGridContext";
import { isRegularScheduleGame } from "./utils/helper";
import type { TeamGameTotals } from "lib/gameGridForecasts/teamCategoryTotals";
import TeamGameForecast, { readSentence } from "./TeamGameForecast";
import type { TeamForecasts } from "./utils/useTeamForecasts";
import styles from "./TeamDetails.module.scss";

export type TeamDetailsProps = {
  teamId: number;
  schedule: WeekData;
  startDate: string;
  excludedDays?: readonly EXTENDED_DAY_ABBREVIATION[];
  extended?: boolean;
  leagueSlateCounts?: readonly (number | null)[];
  coveredDates?: readonly string[];
  scheduleCoverage?: { known: number; expected: number };
  scheduleObservedAt?: string | null;
  scheduleRetrievedAtByDate?: Readonly<Record<string, string>>;
  onRetryForecasts?: () => void;
  /** The forecast eligibility check time, never a source freshness timestamp. */
  asOf?: string;
  /** The page's one shared read of upcoming team totals; opening a team never reads or generates forecasts. */
  forecasts?: TeamForecasts;
};

type PreviewGame = GameData & {
  startTimeUTC?: string;
  venue?: string | { default?: string };
};

function validDate(value?: string) {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) && isValid(parseISO(value)) ? value : null;
}

function gameStateLabel(game: PreviewGame) {
  const states = [game.gameScheduleState, game.gameState].map((state) => state?.toUpperCase());
  if (states.some((state) => state === "PPD" || state === "POSTPONED")) return "Postponed";
  if (states.some((state) => ["CNCL", "CANCELLED", "CANCELED"].includes(state ?? ""))) return "Cancelled";
  if (["FINAL", "OFF", "OVER"].includes(game.gameState?.toUpperCase() ?? "")) return "Completed";
  if (["LIVE", "CRIT", "IN_PROGRESS"].includes(game.gameState?.toUpperCase() ?? "")) return "In progress";
  if (game.gameState?.toUpperCase() === "PRE") return "Pregame";
  if (["FUT", "SCHEDULED"].includes(game.gameState?.toUpperCase() ?? "")) return "Scheduled";
  return "Game state unavailable";
}

/** Uses the selected schedule snapshot; opening a team never starts a data read. */
export default function TeamDetails({
  teamId, schedule, startDate, excludedDays = [], extended = false,
  leagueSlateCounts = [], coveredDates, scheduleCoverage, scheduleObservedAt,
  scheduleRetrievedAtByDate, onRetryForecasts,
  asOf = new Date().toISOString(), forecasts,
}: TeamDetailsProps) {
  const team = useTeam(teamId);
  const selectedStart = parseISO(startDate);
  const weekEnd = isValid(selectedStart)
    ? format(endOfWeek(selectedStart, { weekStartsOn: 1 }), "yyyy-MM-dd") : startDate;
  const checkedAt = parseISO(asOf);
  const checkValid = isValid(checkedAt);
  const today = checkValid ? planningDay(checkedAt.toISOString()) : null;
  const historical = today !== null && weekEnd < today;
  const coverageComplete = !!scheduleCoverage && scheduleCoverage.expected > 0 &&
    scheduleCoverage.known === scheduleCoverage.expected;
  const sourceDate = scheduleObservedAt ? parseISO(scheduleObservedAt) : null;
  const days = extended ? EXTENDED_DAYS : DAYS;
  const byId = new Map<number, {
    game: PreviewGame; date: string; inferred: boolean; day: EXTENDED_DAY_ABBREVIATION; index: number;
  }>();
  days.forEach((day, index) => {
    const game = schedule[day] as PreviewGame | undefined;
    if (!game || !isValid(selectedStart)) return;
    const date = validDate(game.gameDate);
    byId.set(game.id, { game, date: date ?? format(addDays(selectedStart, index), "yyyy-MM-dd"), inferred: !date, day, index });
  });
  const previews = [...byId.values()].sort((a, b) =>
    a.date.localeCompare(b.date) || (a.game.startTimeUTC ?? "").localeCompare(b.game.startTimeUTC ?? "") || a.game.id - b.game.id);
  const selectedEnd = isValid(selectedStart) ? format(addDays(selectedStart, days.length - 1), "yyyy-MM-dd") : startDate;
  const remaining = previews.filter(({ game, date, day, inferred }) => {
    const state = gameStateLabel(game);
    if (inferred || !today || date < startDate || date > weekEnd || date < today || excludedDays.includes(day) ||
        !isRegularScheduleGame(game) || !["Scheduled", "Pregame"].includes(state)) return false;
    const start = game.startTimeUTC ? parseISO(game.startTimeUTC) : null;
    return start && isValid(start) ? start.getTime() > checkedAt.getTime() : state === "Scheduled" && date > today;
  });
  const uncertainRemaining = previews.some(({ game, date, day, inferred, index }) => {
    const state = gameStateLabel(game);
    if (inferred) return !historical && index < 7 && !excludedDays.includes(day) && isRegularScheduleGame(game) &&
      ["Scheduled", "Pregame", "Game state unavailable"].includes(state);
    if (!today || date < startDate || date > weekEnd || date < today || excludedDays.includes(day) ||
        !isRegularScheduleGame(game)) return false;
    return state === "Game state unavailable" || ((state === "Pregame" || state === "Scheduled" && date === today) &&
      (!game.startTimeUTC || !isValid(parseISO(game.startTimeUTC))));
  });
  const gameIds = remaining.map(({ game }) => game.id);
  // Source and pipeline texts are for development. A visitor hears of the schedule only when its copy is over a day old.
  const dev = process.env.NODE_ENV !== "production";
  const oldestLoad = Math.min(...previews.map(({ date }) => Date.parse(scheduleRetrievedAtByDate?.[date] ?? ""))
    .filter(at => Number.isFinite(at)));
  const oldSchedule = checkValid && checkedAt.getTime() - oldestLoad > 86_400_000 ? new Intl.DateTimeFormat("en-US",
    { timeZone: "America/New_York", month: "short", day: "numeric" }).format(oldestLoad) : null;
  // A forecast belongs only to a game still ahead on this schedule; the reply holds one row per team and game.
  const gameForecasts = new Map<number, TeamGameTotals | null>();
  if (forecasts?.status === "ready") {
    for (const { game, date, inferred } of previews) {
      const start = Date.parse(game.startTimeUTC ?? "");
      const ahead = Number.isFinite(start) ? start > checkedAt.getTime() : today !== null && date > today;
      if (inferred || !ahead || !["Scheduled", "Pregame"].includes(gameStateLabel(game))) continue;
      gameForecasts.set(game.id, forecasts.games.find(item => item.gameId === game.id &&
        (item.teamId === teamId || item.team === team?.abbreviation)) ?? null);
    }
  }
  const forecast = gameIds.filter(id => Object.values(gameForecasts.get(id)?.categories ?? {}).some(item => item.value !== null)).length;
  const readAt = forecasts?.status === "ready" ? forecasts.readAt : null;
  const readLongAgo = readAt !== null && checkValid && checkedAt.getTime() - Date.parse(readAt) >= 3_600_000;
  const headingId = `game-grid-team-heading-${teamId}`;

  return (
    <section className={styles.details} aria-labelledby={headingId}>
      <h2 id={headingId}>{team?.name ?? `Team ${teamId}`} game previews</h2>
      <p className={styles.horizon}>
        Remaining calendar week: {startDate} through {weekEnd} (Sunday), Eastern time.
        {historical && " Historical selection — no live remaining forecasts."}
      </p>
      <p className={styles.metadata}>
        {scheduleCoverage ? `Schedule coverage: ${scheduleCoverage.known} of ${scheduleCoverage.expected} calendar dates. ` : "Schedule coverage unavailable. "}
        {dev && (sourceDate && isValid(sourceDate) ? `Schedule source observed: ${scheduleObservedAt}.` : "Schedule source freshness unavailable.")}
      </p>
      {oldSchedule && <p className={styles.metadata}>This schedule was last loaded on {oldSchedule}, so a late change may be missing.</p>}
      <div role="group" aria-labelledby={`${headingId}-forecasts`}>
        <h3 id={`${headingId}-forecasts`}>Team forecasts</h3>
        <p className={styles.metadata}>
          {gameIds.length} confirmed upcoming regular-season {gameIds.length === 1 ? "game" : "games"} in the included dates.
          {uncertainRemaining && " Remaining eligibility is unavailable for games without a current state, actual date or start time."}
          {!coverageComplete && " Incomplete schedule coverage may omit games."}
        </p>
        {readAt && <p className={styles.metadata}>
          {readSentence(readAt)}{readLongAgo && " Refresh for an updated forecast."}
        </p>}
        {forecasts?.status === "ready" ? <>
          <p className={styles.metadata}>Sum of skaters from FORGE&apos;s forecast, if this expected lineup plays. Not checked against team results.</p>
          {gameIds.length > 0 && <p className={styles.metadata}>Forecast for {forecast} of {gameIds.length} upcoming {gameIds.length === 1 ? "game" : "games"}. No weekly total is shown.</p>}
        </> : <p className={styles.metadata} role="status">
          {forecasts?.status === "loading" ? "Loading team forecasts…" : "Team forecasts are unavailable right now. The schedule here is not affected."}
        </p>}
        {onRetryForecasts && <button type="button" className={styles.closeButton}
          aria-disabled={forecasts?.status === "loading" || undefined} aria-busy={forecasts?.status === "loading" || undefined}
          onClick={() => { if (forecasts?.status !== "loading") onRetryForecasts(); }}>Refresh team forecasts</button>}
      </div>
      <h3>{extended ? "Selected 10-day game previews" : "Selected game previews"}</h3>
      {previews.length === 0 ? (
        <p>{coverageComplete ? "No upcoming games in this selection." : "Schedule unavailable for this selection. Retry the schedule read."}</p>
      ) : (
        <ol className={styles.previews}>
          {previews.map(({ game, date, inferred, day, index }) => {
            const home = game.homeTeam.id === teamId;
            const opponent = home ? game.awayTeam : game.homeTeam;
            const start = game.startTimeUTC ? parseISO(game.startTimeUTC) : null;
            const time = start && isValid(start) ? new Intl.DateTimeFormat("en-US", {
              timeZone: "America/New_York", hour: "numeric", minute: "2-digit", timeZoneName: "short",
            }).format(start) : "Start time unavailable";
            const slateCount = leagueSlateCounts[index];
            const covered = coveredDates ? coveredDates.includes(date) : coverageComplete && date <= weekEnd;
            const eligible = gameIds.includes(game.id);
            const totals = gameForecasts.get(game.id);
            const venue = typeof game.venue === "string" ? game.venue : game.venue?.default;
            return (
              <li key={game.id} className={styles.preview}>
                <TeamGameHeading opponentId={opponent.id} home={home} />
                <p>{format(parseISO(date), "EEE, MMM d, yyyy")} · {time} · {gameStateLabel(game)}</p>
                <p className={styles.metadata}>
                  {home ? "Home" : "Away"}{venue ? ` · ${venue}` : dev ? " · Venue unavailable" : ""}
                  {covered && typeof slateCount === "number" && Number.isFinite(slateCount) ? ` · Regular-season slate: ${slateCount} games`
                    : dev ? " · Regular-season slate: unavailable" : ""}.
                </p>
                <p className={styles.metadata}>
                  {date > weekEnd ? "Next calendar week — outside the remaining week. " : ""}
                  {excludedDays.includes(day) ? "Excluded date — outside the remaining week. " : ""}
                  {!eligible && date <= weekEnd && !excludedDays.includes(day) ? "Not a confirmed upcoming game. " : ""}
                  {inferred ? "Date inferred from selected column. " : ""}
                  {!covered ? "Schedule coverage unavailable for this date. " : ""}
                </p>
                {dev && scheduleRetrievedAtByDate?.[date] && <p className={styles.metadata}>
                  Schedule retrieved: {scheduleRetrievedAtByDate[date]}. Provider source freshness unavailable.
                </p>}
                {totals !== undefined && forecasts &&
                  <TeamGameForecast gameId={game.id} totals={totals} readAt={forecasts.readAt} checkedAt={checkedAt} />}
              </li>
            );
          })}
        </ol>
      )}
      <p className={styles.limitations}>
        Forecasts cover full games (regulation and overtime) that have not started. Week Score and BPA are not category forecasts.
      </p>
    </section>
  );
}

function TeamGameHeading({ opponentId, home }: { opponentId: number; home: boolean }) {
  const opponent = useTeam(opponentId);
  return <h4>{home ? "vs" : "at"} {opponent?.name ?? `Team ${opponentId}`}</h4>;
}
