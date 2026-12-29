import { DAYS, type GameData } from "lib/NHL/types";
import { calcTotalOffNights, getRegularGamesPerDay } from "components/GameGrid/utils/helper";
import { getTeamScheduleSummary } from "components/GameGrid/utils/scheduleSummary";
import { formatWeekScore } from "components/GameGrid/utils/calcWeekScore";
import { useCanonicalSchedule, validContextDates, type CanonicalSchedule } from "./canonicalSchedule";
import styles from "./TeamScheduleContext.module.scss";
import InfoTooltip from "./InfoTooltip";
import Image from "next/image";
import { useState } from "react";
import { getLocalTeamLogoPath, fallbackTeamLogo } from "lib/images";
import { teamsInfo } from "lib/teamsInfo";
import { contrast } from "lib/socialShare/teamNeon";

type TeamContext = { abbreviation: string; games: Record<string, GameData>; teamId: number;
  summary: ReturnType<typeof getTeamScheduleSummary> };
const labelDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });

/** Game Grid's summary indexes by supplied keys; date keys avoid collisions in nonstandard matchups. */
export function teamScheduleContext(data: CanonicalSchedule | null, dates: string[]) {
  const unavailable = (reason: string) => ({ teams: [] as TeamContext[], days: [] as (typeof DAYS)[number][], counts: [] as number[], reason });
  if (!validContextDates(dates)) return unavailable("Choose a consecutive range of up to 28 days for team schedule context.");
  if (!data?.complete) return unavailable(data?.error ?? "Canonical NHL schedule coverage is unavailable.");
  const rows = new Map<number, Record<string, GameData>>();
  for (const game of data.games) {
    const date = game.gameDate;
    if (!date || !dates.includes(date)) continue;
    for (const id of [game.homeTeam.id, game.awayTeam.id]) {
      const row = rows.get(id) ?? {};
      if (row[date] && row[date].id !== game.id) return unavailable("Team schedule ranks are unavailable because one team has conflicting games on the same date.");
      row[date] = game; rows.set(id, row);
    }
  }
  // The shared functions use keys only for lookup, with no weekday parsing.
  const days = dates as (typeof DAYS)[number][];
  const counts = getRegularGamesPerDay([...rows.values()], days);
  if (counts.some(count => count > 16)) return unavailable("Team schedule ranks are unavailable because the league slate is inconsistent.");
  const teams = [...rows].map(([teamId, games]) => ({ abbreviation: data.teams.find(team => team.id === teamId)?.abbreviation ?? `Team ${teamId}`, games, teamId,
    summary: getTeamScheduleSummary({ ...games, teamId }, counts, [], days, days.map(() => true)) }))
    .sort((a, b) => b.summary.weekScore - a.summary.weekScore || a.abbreviation.localeCompare(b.abbreviation)).slice(0, 5);
  return { teams, days, counts, reason: teams.length ? null : "No regular-season games are scheduled in this range." };
}

export default function TeamScheduleContext({ dates, seasonId, timeZone, enabled = true, open: held, onFold, calendar }: { calendar?: CanonicalSchedule; dates: string[]; seasonId: number; timeZone: string; enabled?: boolean; open?: boolean; onFold?: () => void }) {
  const read = useCanonicalSchedule(dates, seasonId, timeZone, enabled && !calendar);
  const data = calendar ?? read;
  const context = teamScheduleContext(data, dates);
  // On desktop the page holds it open or folded and shows the title-bar button (TJ #522); narrower it folds itself.
  const [ownOpen, setOpen] = useState(false), desktop = held !== undefined, open = held ?? ownOpen;
  // Nothing to act on without a verified schedule; the strip simply stays hidden.
  if (context.reason) return null;
  const title = <>Top 5 <span className={styles.titleTeam}>team </span>schedules <span className={styles.titleDates}>{dates.length > 1 ? `${labelDate(dates[0])} – ${labelDate(dates.at(-1)!)}` : labelDate(dates[0])}</span></>;
  // Open on desktop, the title runs down a label strip on the left edge (TJ 2026-12-06) instead of taking a row of its
  // own; collapsed and on phones it is a one-line header. The toggle sits beside the info glyph.
  return <section className={styles.context} data-open={open} hidden={desktop && !open} aria-labelledby="rso-team-schedules-title">
    <h2 id="rso-team-schedules-title" className={styles.contextTitle}>{desktop
      ? <button type="button" className={styles.foldLabel} aria-expanded={open} aria-controls="rso-team-schedules" onClick={onFold}>{title}</button> : title}</h2>
    <div className={styles.contextToolbar}>
      {!desktop && <button type="button" className={styles.contextToggle} aria-expanded={open} aria-controls="rso-team-schedules" aria-labelledby="rso-team-schedules-title" onClick={() => setOpen(value => !value)}><span aria-hidden="true" /></button>}
      <InfoTooltip label="About team schedule scores">Week Score v4 ranks these schedules for the selected dates. The Game Grid now uses v5. Green days are off-nights: 8 or fewer NHL games that day, so more free agents are worth starting. OFF counts them; GP counts every game, including ones already played. Games without matchup odds score as average. This shows each team&apos;s schedule, not how a player fits your roster.</InfoTooltip>
    </div>
    {open && <p className={styles.phoneKey} aria-hidden="true"><i />Off-night: 8 or fewer NHL games that day</p>}
    <div id="rso-team-schedules" className={styles.cards} role="group" aria-label="Top team schedule cards" tabIndex={0} hidden={!open}>
      {/* Desktop rows share one weekday header; phone cards keep their own labels (each day cell names its date). */}
      <div className={styles.dayHeads} aria-hidden="true"><span className={styles.key}><i />Off-night</span><div style={{ gridTemplateColumns: `repeat(${dates.length}, minmax(0, 1fr))` }}>{dates.map(date => <small key={date}>{weekday(date)}</small>)}</div>
        {/* The metric names head their columns once (TJ 2026-12-19 superstyle); each row keeps them for screen readers. */}
        <span className={styles.metricHeads}><small>Score</small><small>GP</small><small>OFF</small></span></div>
      {context.teams.map(team => {
        const colors = teamsInfo[team.abbreviation];
        // Team band: primary colour with the abbreviation in the first team colour that reads on it (4.5:1), else
        // white or black. No jersey outline (TJ 2026-12-19 superstyle): the fill alone identifies the team.
        const ink = colors && ([colors.secondaryColor, colors.jersey, colors.accent, colors.alt].find(color => color && contrast(color, colors.primaryColor) >= 4.5)
          ?? (contrast("#ffffff", colors.primaryColor) >= contrast("#000000", colors.primaryColor) ? "#ffffff" : "#000000"));
        const band = colors ? { background: colors.primaryColor, color: ink } : undefined;
        return <article key={team.abbreviation} aria-label={`${team.abbreviation} team schedule`}>
        <div className={styles.teamBand} style={band} data-team-band={team.abbreviation}><strong>{team.abbreviation}</strong></div>
        <div className={styles.days} style={{ gridTemplateColumns: `repeat(${dates.length}, minmax(0, 1fr))` }}>{dates.map((date, index) => {
          const game = team.games[context.days[index]];
          const home = game?.homeTeam.id === team.teamId;
          const opponentId = game ? home ? game.awayTeam.id : game.homeTeam.id : null;
          const opponent = opponentId === null ? null : data?.teams.find(row => row.id === opponentId)?.abbreviation ?? null;
          const offNight = Boolean(game) && calcTotalOffNights(team.games, context.counts, context.days.filter((_, i) => i !== index), context.days) > 0;
          return <span key={date} className={styles.dayCell} aria-label={`${labelDate(date)}: ${game ? `${home ? "Home vs" : "Away at"} ${opponent ?? "unknown opponent"}` : "No game"}${offNight ? " · Off-night" : ""}`}>
            <small>{weekday(date)}</small>
            <b data-off-night={offNight} data-game={game ? home ? "home" : "away" : undefined}>{!game ? "—" : opponent
              ? <Image className={styles.opponentLogo} src={getLocalTeamLogoPath(opponent)} alt="" width={22} height={22} onError={event => { event.currentTarget.src = fallbackTeamLogo; }} />
              : home ? "H" : "A"}{game && opponent && <span className={styles.opponentAbbr} aria-hidden="true">{home ? "vs" : "@"} {opponent}</span>}</b>
          </span>;
        })}</div>
        <div className={styles.teamMetrics} aria-label={`GP ${team.summary.totalGamesPlayed} · OFF ${team.summary.totalOffNights} · Score ${formatWeekScore(team.summary.weekScore)}`}>
          <span className={styles.weekScore}><small>Score</small><b>{formatWeekScore(team.summary.weekScore)}</b></span>
          <span><small>GP</small><b>{team.summary.totalGamesPlayed}</b></span>
          <span><small>OFF</small><b>{team.summary.totalOffNights}</b></span>
        </div>
      </article>;
      })}</div>
  </section>;
}
