import Image from "next/image";
import { useState, type ReactNode } from "react";
import { teamsInfo } from "lib/teamsInfo";
import { forecastShades, QUARTERS } from "./utils/forecastShades";
import { addDays, endOfWeek, format, isValid, parseISO } from "date-fns";
import { DAYS, EXTENDED_DAYS, EXTENDED_DAY_ABBREVIATION, GameData, WeekData } from "lib/NHL/types";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import { useTeam } from "./contexts/GameGridContext";
import { isRegularScheduleGame } from "./utils/helper";
import TeamGameForecast, { issueTime, readSentence } from "./TeamGameForecast";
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
  children?: ReactNode;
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
  children, coveredDates, scheduleCoverage, scheduleObservedAt,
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
  // A postponement belongs to its original selection, even after the old start has passed.
  const postponed = previews.filter(({ game, date }) => game.gameType === 2 && date >= startDate &&
    date <= selectedEnd && gameStateLabel(game) === "Postponed");
  const upcoming = previews.filter(({ game, date }) => {
    if (!today || date < startDate || date > selectedEnd || date < today || !isRegularScheduleGame(game)) return false;
    if (!["Scheduled", "Pregame", "Game state unavailable"].includes(gameStateLabel(game))) return false;
    const start = Date.parse(game.startTimeUTC ?? "");
    return !Number.isFinite(start) || start > checkedAt.getTime();
  });
  const cards = upcoming.map(({ game, date, day, inferred }) => {
    const start = Date.parse(game.startTimeUTC ?? "");
    const state = gameStateLabel(game);
    const uncertain = inferred || state === "Game state unavailable" || !Number.isFinite(start);
    const home = game.homeTeam.id === teamId;
    const opponentId = home ? game.awayTeam.id : game.homeTeam.id;
    // A reschedule can keep the game ID. Both readers must agree on the date and future start.
    const totals = uncertain || forecasts?.status !== "ready" ? undefined : forecasts.games.find(item =>
      item.gameId === game.id && item.date === date && Date.parse(item.startsAt) === start &&
      (item.teamId === teamId || item.team === team?.abbreviation)) ?? null;
    const confirmed = !uncertain || (!inferred && state === "Scheduled" && today && date > today);
    return { game, date, day, start, home, opponentId, uncertain, totals, confirmed };
  });
  const selected = cards.filter(card => card.date <= weekEnd && !excludedDays.includes(card.day));
  const remaining = selected.filter(card => card.confirmed).length;
  const issued = new Set(cards.flatMap(({ totals }) => totals?.edition ? [totals.edition.issuedAt] : []));
  const singleIssue = issued.size === 1 ? [...issued][0] : null;
  const shades = forecastShades(forecasts?.status === "ready" ? forecasts.games : [], checkedAt.getTime());
  const showKey = cards.some(({ totals }) => totals && shades.has(totals));
  const readAt = forecasts?.status === "ready" ? forecasts.readAt : null;
  const readLongAgo = readAt && checkedAt.getTime() - Date.parse(readAt) >= 3_600_000;
  const loads = Object.values(scheduleRetrievedAtByDate ?? {}).filter(at => Number.isFinite(Date.parse(at))).sort();
  const oldSchedule = loads.length && checkedAt.getTime() - Date.parse(loads[0]) > 86_400_000
    ? new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" }).format(Date.parse(loads[0])) : null;
  const headingId = `game-grid-team-heading-${teamId}`;
  const [infoOpen, setInfoOpen] = useState(false);
  const endLabel = isValid(selectedStart) ? format(parseISO(weekEnd), "EEE, MMM d") : weekEnd;
  const windowStart = extended && isValid(selectedStart) ? selectedStart : null;
  const uncovered = (card: { date: string }) => coveredDates && !coveredDates.includes(card.date);
  // The warning covers all selected dates. The games-left count still ends on Sunday.
  const missing = !coverageComplete || cards.some(uncovered) || (extended && (coveredDates?.length ?? 0) < days.length);
  const incomplete = !coverageComplete || !today || remaining < selected.length || selected.some(uncovered);
  const countLabel = incomplete && !remaining ? "Games left unknown"
    : `${incomplete ? "At least " : ""}${remaining} ${remaining === 1 ? "game" : "games"} left`;

  return (
    <section className={styles.details} aria-labelledby={headingId}>
      <div role="group" aria-label="Team forecasts">
        <div className={styles.heading}>
          <h2 id={headingId}>
            {team?.logo && <Image src={team.logo} unoptimized alt="" width={32} height={32} />}
            {team?.name ?? `Team ${teamId}`}<span className={styles.srOnly}> game previews</span>
          </h2>
          <span>{countLabel} through {endLabel}</span>
          <div className={styles.actions}>
            {singleIssue && <span>{issueTime(singleIssue, checkedAt)}</span>}
            <button type="button" aria-label="About team forecasts" title="About team forecasts"
              aria-expanded={infoOpen} aria-controls={headingId + "-info"} onClick={() => setInfoOpen(value => !value)}>ⓘ</button>
            {onRetryForecasts && <button type="button" className={styles.refresh} aria-label="Refresh team forecasts"
              aria-disabled={forecasts?.status === "loading" || undefined} aria-busy={forecasts?.status === "loading" || undefined}
              onClick={() => { if (forecasts?.status !== "loading") onRetryForecasts(); }}>Refresh</button>}
          </div>
        </div>
        <div id={headingId + "-info"} className={styles.info} hidden={!infoOpen}>
          {infoOpen && <>
            {readAt && <p>{readSentence(readAt)}</p>}
            <p>All times Eastern. Games left counts selected regular-season games through Sunday. Each card sums skater forecasts for one full game, including overtime. No weekly total is shown.</p>
            {extended && <p>GP and ON include games already played in the selected ten days. Excluded dates do not count.</p>}
            <p>Shots are shots on goal. PPP means power-play points and PIM means penalty minutes. Partial counts show how many skaters contributed. A dash means no forecast. N/A means conflicting forecasts or ice time that does not fit a game.</p>
            {showKey && <p>Each category compares complete totals from at least 12 upcoming team games. Higher numbers are greener, including penalty minutes. Tied values share a band. Gray means no comparison.</p>}
            {process.env.NODE_ENV !== "production" && <>
              {loads[0] && <p>Schedule retrieved: {loads[0]}. Provider source freshness unavailable.</p>}
              <p>{sourceDate && isValid(sourceDate) ? `Schedule source observed: ${scheduleObservedAt}.` : "Schedule source freshness unavailable."}</p>
            </>}
            {children}
          </>}
        </div>
        {(windowStart || postponed.length > 0) && <div className={styles.scheduleNotes}>
          {windowStart && <TenDayWindow start={windowStart} end={parseISO(selectedEnd)} excludedDays={excludedDays} />}
          {postponed.map(({ game, date }) => <PostponedGame key={game.id} game={game} date={date} teamId={teamId} />)}
        </div>}
        {historical && <p className={styles.warning}>Historical selection — no live remaining forecasts.</p>}
        {oldSchedule && <p className={styles.warning}>This schedule was last loaded on {oldSchedule}, so a late change may be missing.</p>}
        {missing && <p className={styles.warning}>{!cards.length && !coverageComplete ? "Schedule unavailable for this selection. Retry the schedule read." : "Some schedule dates are missing."}</p>}
        {cards.some(card => card.uncertain) && <p className={styles.warning}>Start time unclear for one or more games. Forecasts withheld for those games.</p>}
        {readLongAgo && <p className={styles.warning}>Refresh for an updated forecast.</p>}
        {forecasts?.status !== "ready" && <p className={styles.warning} role="status">
          {forecasts?.status === "loading" ? "Loading team forecasts…" : "Team forecasts are unavailable right now. The schedule here is not affected."}
        </p>}
      </div>
      {cards.length > 0 ? (
        <ol className={styles.previews}>
          {cards.map(({ game, date, day, start, home, opponentId, totals }) => (
            <li key={game.id} className={styles.preview}>
              <TeamGameHeading opponentId={opponentId} home={home} date={date} start={start} />
              {date > weekEnd ? <p className={styles.note}>Next week</p>
                : excludedDays.includes(day) && <p className={styles.note}>Excluded date</p>}
              {totals !== undefined && <TeamGameForecast gameId={game.id} totals={totals} ownClock={!singleIssue}
                shades={totals ? shades.get(totals) : undefined} checkedAt={checkedAt} />}
            </li>
          ))}
        </ol>
      ) : !missing && !postponed.length && <p className={styles.warning}>No upcoming games in this selection.</p>}
      {showKey && <div className={styles.key}>
        Compared with all teams’ upcoming games
        {Object.entries(QUARTERS).map(([key, label]) => <span key={key} data-band={key}>{label}</span>)}
      </div>}
      <p className={styles.limitations}>If FORGE’s expected lineup plays. Later news is not included. Not checked against team results. * early estimate † season average</p>
    </section>
  );
}

function TenDayWindow({ start, end, excludedDays }: { start: Date; end: Date; excludedDays: readonly EXTENDED_DAY_ABBREVIATION[] }) {
  const label = start.getFullYear() === end.getFullYear() ? "MMM d" : "MMM d, yyyy";
  const dates = EXTENDED_DAYS.map((_, i) => addDays(start, i));
  const nextWeek = dates[DAYS.length];
  const excluded = dates.filter((_, i) => excludedDays.includes(EXTENDED_DAYS[i]))
    .map((date, i, days) => format(date, date.getMonth() === days[i - 1]?.getMonth() ? "d" : "MMM d"));
  return <p>
    <strong>10-day window</strong> {format(start, label)}–{format(end, start.getMonth() === end.getMonth() ? "d" : label)}
    {nextWeek && <> · next week from {format(nextWeek, "EEE, MMM d")}</>}
    {excluded.length > 0 && <> · {new Intl.ListFormat("en-US").format(excluded)} excluded</>}
  </p>;
}

function PostponedGame({ game, date, teamId }: { game: PreviewGame; date: string; teamId: number }) {
  const home = game.homeTeam.id === teamId;
  const opponentId = home ? game.awayTeam.id : game.homeTeam.id;
  const opponent = useTeam(opponentId);
  return <p className={styles.postponed}>
    <strong>Postponed</strong> · <time dateTime={date}>{format(parseISO(date), "EEE, MMM d")}</time>{" "}
    {home ? "vs" : "at"} {opponent?.name ?? `Team ${opponentId}`}
  </p>;
}

// Darken the team color only as far as needed for white text at 4.5:1.
function headerColor(abbreviation?: string) {
  const info = abbreviation && teamsInfo[abbreviation];
  if (!info) return "#254657";
  // Prefer a distinctive club color to white or near-black trim.
  const palette = info.abbrev === "DAL" ? [info.jersey] : [info.secondaryColor, info.jersey, info.primaryColor];
  const color = palette.find(hex =>
    /^#[0-9a-f]{6}$/i.test(hex) && !/^#(000000|ffffff)$/i.test(hex)) ?? "#254657";
  let rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  for (;;) {
    const [r, g, b] = rgb.map(c => c <= 10 ? c / 3294.6 : ((c / 255 + .055) / 1.055) ** 2.4);
    if (1.05 / (.05 + .2126 * r + .7152 * g + .0722 * b) >= 4.5) return `rgb(${rgb.join(", ")})`;
    rgb = rgb.map(c => Math.floor(c * .9));
  }
}

function TeamGameHeading({ opponentId, home, date, start }: { opponentId: number; home: boolean; date: string; start: number }) {
  const opponent = useTeam(opponentId);
  const info = opponent && teamsInfo[opponent.abbreviation];
  const name = (info?.location === "New York" ? info.shortName : info?.location) || opponent?.name || `Team ${opponentId}`;
  const day = format(parseISO(date), date.endsWith("-01") ? "EEE d MMM" : "EEE d");
  return <h3 style={{ backgroundColor: headerColor(opponent?.abbreviation) }}>
    {opponent?.logo && <Image src={opponent.logo} unoptimized alt="" width={28} height={28} />}
    <time dateTime={date}>{day} {home ? "vs" : "at"} {name}</time>
    <span>{Number.isFinite(start) ? new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hour: "numeric", minute: "2-digit",
    }).format(start) : "TBD"}</span>
  </h3>;
}
