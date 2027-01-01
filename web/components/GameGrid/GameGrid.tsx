// components/GameGrid/GameGrid.tsx

// TO-DO:
// Change Home/Away to use Home/Away Icons

import React, { forwardRef, startTransition, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/router";
import Link from "next/link";
import Image from "next/image";

import Header from "./Header";
import TeamRow from "./TeamRow";
import TeamDetails from "./TeamDetails";
import useTeamForecasts from "./utils/useTeamForecasts";
import useGoalieGameView, { type GoalieGridReader } from "./utils/useGoalieGameView";
import { goalieScheduleKey } from "./utils/goalieGameView";
import type { GameData, Team } from "lib/NHL/types";
import type { GoalieWorkloadSnapshot } from "./utils/goalieWorkloadView";
import type { GoalieWorkloadReader } from "./utils/readGoalieSources";
import TotalGamesPerDayRow from "./TotalGamesPerDayRow";
import FourWeekGrid from "./utils/FourWeekGrid";
import PlayerPickupTable from "components/PlayerPickupTable/PlayerPickupTable";

import { getPastDays, gridToday, parseDateStr, parseGameGridDateRange, startAndEndOfWeek } from "./utils/date-func";
import useGridDay from "./utils/useGridDay";
import { getRegularGamesPerDay } from "./utils/helper";
import { ScoreMethod, SCORE_TITLE } from "./WeekScore";
import scoreStyles from "./WeekScore.module.scss";
import { getSelectedOpponentIds, getGridScheduleSummary, getFourWeekAverages, compareWeekScores, rankWeekScores } from "./utils/scheduleSummary";

import useSchedule from "./utils/useSchedule";
import useOpportunityClock from "./utils/useOpportunityClock";
import { buildOpponentRatings, buildScheduleOpportunity, opportunityScale } from "./utils/scheduleOpportunity";
import useFourWeekSchedule from "./utils/useFourWeekSchedule"; // New import

import TransposedGrid from "./TransposedGrid";
import OpponentMetricsTable from "./OpponentMetricsTable";
import DesktopMasterTable from "./DesktopMasterTable";
import { LoadingRows } from "./LoadingCells";
import useOpponentMetricsData from "./utils/useOpponentMetricsData";

import styles from "./GameGrid.module.scss";
import Spinner from "components/Spinner";
import {
  nextMonday,
  nextSunday,
  previousSunday,
  previousMonday,
  format,
  isWithinInterval,
  endOfDay,
  addDays
} from "date-fns";
import {
  DAYS,
  EXTENDED_DAYS,
  EXTENDED_DAY_ABBREVIATION,
  WeekData
} from "lib/NHL/types";

import { useTeamsMap } from "hooks/useTeams"; // Import useTeamsMap
import { useCurrentSeasonQuery } from "hooks/useCurrentSeason";
import useTeamSummary from "hooks/useTeamSummary";
import useYahooCurrentMatchupWeek from "hooks/useYahooCurrentMatchupWeek";

import GameGridContext, { GoaliePresentationProvider } from "./contexts/GameGridContext";

type TeamRowProps = {
  teamId: number;
  totalGamesPlayed: number;
  totalOffNights: number;
  weekScore: number;
  extended: boolean;
  excludedDays: EXTENDED_DAY_ABBREVIATION[];
  rowHighlightClass?: string;
  games: number[];
  rank: number; // Add rank property here
};

type TeamWeekData = {
  teamAbbreviation: string;
  gamesPlayed: number;
  offNights: number;
  avgOpponentPointPct: number;
};

export type GameGridMode = "7-Day-Forecast" | "10-Day-Forecast";
export const GAME_GRID_DESKTOP_BREAKPOINT = 1024;

export function isGameGridDesktopViewport(viewportWidth: number) {
  return viewportWidth >= GAME_GRID_DESKTOP_BREAKPOINT;
}

export function getGameGridLayout(
  isDesktop: boolean,
  orientation: "horizontal" | "vertical",
) {
  if (!isDesktop) return "stacked";
  return orientation === "horizontal" ? "master" : "legacy-vertical";
}

/** Only recorded schedule rows are shown here; no estimated totals or scoring inputs. */
function KnownScheduleGrid({ rows, days, start, coveredDates, teams, excludedDays, hidePreseason, currentDayIndex }: {
  rows: ReadonlyArray<WeekData & { teamId: number }>;
  days: readonly EXTENDED_DAY_ABBREVIATION[];
  start: string;
  coveredDates: readonly string[];
  teams: Readonly<Record<number, Team>>;
  excludedDays: readonly EXTENDED_DAY_ABBREVIATION[];
  hidePreseason: boolean;
  currentDayIndex: number;
}) {
  const coverage = new Set(coveredDates);
  const dateKeys = days.map((_, i) => format(addDays(new Date(start), i), "yyyy-MM-dd"));
  const dateLabels = days.map((_, i) => format(addDays(new Date(start), i), "MMM d"));
  const gameAt = (row: WeekData, index: number) => {
    const game = row[days[index]];
    return game && game.gameDate === dateKeys[index] && !(hidePreseason && game.gameType === 1) ? game : undefined;
  };
  const teamName = (id: number) => teams[id]?.name ?? `Team ${id}`;
  const visible = rows.filter(row => days.some((_, i) => gameAt(row, i)))
    .sort((a, b) => teamName(a.teamId).localeCompare(teamName(b.teamId)) || a.teamId - b.teamId);

  return <section aria-label="Known schedule games" className={styles.knownSchedule}>
    <p className={`${styles.loadingStatus} ${styles.knownScheduleNote}`}>Known games only. Missing date coverage is unknown. Totals, Week Score and rankings are unavailable.</p>
    {visible.length ? <div className={styles.knownScheduleScroller}>
      <table className={`${styles.scheduleGrid} ${styles.knownScheduleTable}`} aria-label="Recorded matchups" data-schedule-state="partial"
        style={{ "--known-schedule-width": `${80 + days.length * 72}px` } as React.CSSProperties}>
        <colgroup><col style={{ width: 80 }} /><col span={days.length} /></colgroup>
        <thead><tr><th scope="col">Team</th>{days.map((day, i) =>
          <th key={day} scope="col" aria-current={i === currentDayIndex ? "date" : undefined} data-current-day={i === currentDayIndex || undefined} title={coverage.has(dateKeys[i]) ? "Date covered" : "Schedule coverage unknown"}>{dateLabels[i]}{coverage.has(dateKeys[i]) ? "" : " ?"}</th>)}</tr></thead>
        <tbody>{visible.map(row => <tr className={styles.teamRow} key={row.teamId}>
          <th scope="row" aria-label={teamName(row.teamId)}>
            <span className={styles.knownScheduleTeam}>
              {teams[row.teamId]?.logo && <Image src={teams[row.teamId].logo} alt="" width={24} height={24} className={styles.teamLogo24} />}
              {teams[row.teamId]?.abbreviation ?? String(row.teamId)}
            </span>
          </th>
          {days.map((day, i) => {
            const game = gameAt(row, i);
            const covered = coverage.has(dateKeys[i]);
            const excluded = excludedDays.includes(day);
            if (!game) return <td key={day} data-current-day={i === currentDayIndex || undefined} className={styles.cellInnerBorder}
              aria-label={`${dateLabels[i]}: ${covered ? "No recorded game" : "Schedule coverage unknown"}`}>{covered ? "–" : "?"}</td>;
            const home = game.homeTeam.id === row.teamId;
            const opponent = home ? game.awayTeam.id : game.homeTeam.id;
            const text = `${home ? "vs" : "at"} ${teams[opponent]?.abbreviation ?? teamName(opponent)}`;
            return <td key={day} data-current-day={i === currentDayIndex || undefined} className={styles.cellInnerBorder} data-game-id={game.id}
              aria-label={`${dateLabels[i]}: Recorded game ${text}${covered ? "" : ", coverage unknown"}${excluded ? ", excluded from selection" : ""}`}>
              {text}{excluded ? " (excluded)" : ""}
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div> : <p>No games were returned for the available schedule rows.</p>}
  </section>;
}

type GameGridProps = {
  mode: GameGridMode;
  setMode: (newMode: GameGridMode) => void;
  /** Only admitted sources may bind this reader; absent sources remain unavailable. */
  goalieReader?: GoalieGridReader;
  goalieWorkload?: GoalieWorkloadSnapshot;
  goalieWorkloadReader?: GoalieWorkloadReader;
};

type GameGridInternalProps = GameGridProps & {
  orientation: "horizontal" | "vertical";
  setOrientation: (newOrientation: "horizontal" | "vertical") => void;
};

// Mobile load bar. A tap starts it at once; it then follows `busy` and stays up at least 400ms.
const MobileNavProgress = forwardRef<{ start: () => void }, { busy: boolean; settleKey: string }>(
  function MobileNavProgress({ busy, settleKey }, ref) {
    const [pending, setPending] = useState(false);
    const [held, setHeld] = useState(false);
    const shownAt = useRef(0);
    useImperativeHandle(ref, () => ({ start: () => { shownAt.current = Date.now(); setPending(true); } }), []);
    // Layout effect so the bar never drops for a painted frame between `busy` ending and the hold starting.
    useLayoutEffect(() => {
      setPending(false);
      setHeld(false);
      if (busy) {
        if (!shownAt.current) shownAt.current = Date.now();
        return;
      }
      const remaining = 400 - (Date.now() - shownAt.current);
      shownAt.current = 0;
      if (remaining <= 0) return;
      setHeld(true);
      const timer = setTimeout(() => setHeld(false), remaining);
      return () => clearTimeout(timer);
    }, [busy, settleKey]);
    return pending || busy || held ? <span className={styles.mobileNavProgress} aria-hidden="true" /> : null;
  }
);

// Native radios: pick a length directly; arrow keys and screen readers get a real group.
// Holds the pick locally so the pill moves on tap while the grid re-renders in a transition.
function MobileModeSwitch({ mode, onChange }: { mode: GameGridMode; onChange: (mode: GameGridMode) => void }) {
  const [picked, setPicked] = useState(mode);
  useEffect(() => setPicked(mode), [mode]);
  return (
    <div className={styles.modeSwitch} role="radiogroup" aria-label="Forecast length">
      <span className={styles.modeTrack}>
        {(["7-Day-Forecast", "10-Day-Forecast"] as const).map((option) => (
          <label key={option} className={picked === option ? styles.modeOptionActive : styles.modeOption}>
            <input
              type="radio"
              name="game-grid-mode"
              checked={picked === option}
              onChange={() => {
                setPicked(option);
                onChange(option);
              }}
              aria-label={option === "7-Day-Forecast" ? "7 days" : "10 days"}
            />
            {option === "7-Day-Forecast" ? "7" : "10"}
          </label>
        ))}
      </span>
      <span aria-hidden="true">Days</span>
    </div>
  );
}

// Update the selected control in the urgent lane; schedule the large grid update separately.
function ForecastSpanButtons({ mode, setMode }: { mode: GameGridMode; setMode: (mode: GameGridMode) => void }) {
  const [picked, setPicked] = useState(mode);
  useEffect(() => setPicked(mode), [mode]);
  return (
    <div className={styles.modeToggle} role="group" aria-label="Forecast span">
      {(["7-Day-Forecast", "10-Day-Forecast"] as const).map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={picked === option}
          className={picked === option ? styles.modeButtonActive : styles.modeButton}
          onClick={() => {
            setPicked(option);
            startTransition(() => setMode(option));
          }}
        >
          {option === "7-Day-Forecast" ? "7-Day" : "10-Day"}
        </button>
      ))}
    </div>
  );
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    function handleResize() {
      setIsMobile(window.innerWidth < 480); // Adjust threshold if needed
    }
    handleResize(); // Check on mount
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  return isMobile;
}

function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    function handleResize() {
      setIsDesktop(isGameGridDesktopViewport(window.innerWidth));
    }

    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  return isDesktop;
}

function GameGridInternal({
  mode,
  setMode,
  goalieReader,
  goalieWorkload,
  goalieWorkloadReader,
  orientation,
  setOrientation
}: GameGridInternalProps) {
  const router = useRouter();
  const goalieView = router.query.view === "goalies";
  const viewControl = (
    <div className={styles.modeToggle} role="group" aria-label="Player view">
      {(["Skater", "Goalie"] as const).map((label) => <button key={label} type="button"
        aria-pressed={goalieView === (label === "Goalie")}
        className={goalieView === (label === "Goalie") ? styles.modeButtonActive : styles.modeButton}
        onClick={() => {
          const query = { ...router.query };
          if (label === "Goalie") query.view = "goalies"; else delete query.view;
          void router.replace({ pathname: router.pathname, query }, undefined, { shallow: true, scroll: false });
        }}>{label}</button>)}
    </div>
  );

  // [startDate, endDate]
  const [dates, setDates] = useState<[string, string]>(() =>
    parseGameGridDateRange(router.query.startDate, router.query.endDate) ?? startAndEndOfWeek()
  );

  const teams = useTeamsMap(); // Use the useTeamsMap hook

  // Existing useSchedule hook for current week
  const [currentSchedule, , currentLoading, selectedCalendar] = useSchedule(
    format(new Date(dates[0]), "yyyy-MM-dd"),
    mode === "10-Day-Forecast"
  );
  const scheduleDays = mode === "10-Day-Forecast" ? EXTENDED_DAYS : DAYS;
  const selectedScheduleReady = !currentLoading && !selectedCalendar.error &&
    selectedCalendar.coverage.known === selectedCalendar.coverage.expected;
  const [expandedTeamIds, setExpandedTeamIds] = useState<ReadonlySet<number>>(new Set());
  const selectedWeekStart = dates[0];
  useEffect(() => { setExpandedTeamIds(new Set()); }, [selectedWeekStart]);
  const toggleTeamDetails = (teamId: number) => setExpandedTeamIds((previous) => {
    const next = new Set(previous);
    if (next.has(teamId)) next.delete(teamId); else next.add(teamId);
    return next;
  });

  const { data: season, isPending: seasonLoading, isError: seasonError } = useCurrentSeasonQuery();
  const currentSeasonId = season?.seasonId ?? null;
  const currentSeasonYear = useMemo(() => {
    if (!currentSeasonId) return null;
    return currentSeasonId.toString().slice(0, 4);
  }, [currentSeasonId]);

  const { weekNumber: currentMatchupWeek } = useYahooCurrentMatchupWeek(
    currentSeasonYear,
    dates[0]
  );

  const {
    teamSummaries,
    loading: summaryLoading,
    error: summaryError
  } = useTeamSummary(currentSeasonId);

  const teamPointPctMap = useMemo(() => {
    const map: Record<number, number> = {};
    teamSummaries.forEach((summary) => {
      if (Number.isFinite(summary.gamesPlayed) && summary.gamesPlayed > 0 &&
          Number.isFinite(summary.pointPct) && summary.pointPct >= 0 && summary.pointPct <= 1) {
        map[summary.teamId] = summary.pointPct;
      }
    });
    return map;
  }, [teamSummaries]);

  // New useFourWeekSchedule hook for four weeks
  const [fourWeekSchedule, fourWeekNumGamesPerDay, fourWeekLoading, fourWeekCalendar] =
    useFourWeekSchedule(
      format(new Date(dates[0]), "yyyy-MM-dd")
    );

  const [excludedDays, setExcludedDays] = useState<EXTENDED_DAY_ABBREVIATION[]>([]);
  const [hidePreseason, setHidePreseason] = useState(false);
  const [sortKeys, setSortKeys] = useState<
    {
      key: "teamName" | "totalOffNights" | "totalGamesPlayed" | "weekScore";
      ascending: boolean;
    }[]
  >([]);

  // Process the current schedule for Game Grid display
  // Compute league-wide per-day counts including ONLY regular-season games for calculations
  const regularNumGamesPerDay = useMemo(() => {
    return getRegularGamesPerDay(currentSchedule, scheduleDays);
  }, [currentSchedule, scheduleDays]);

  const filteredColumns = useMemo(() => {
    if (!selectedScheduleReady) return [];
    const copy: (WeekData & { teamId: number } & ReturnType<typeof getGridScheduleSummary>)[] = [];
    // Helper to track seen teams and handle duplicates (e.g. UTA)
    // We key by abbreviation to catch cases where different teamIds map to the same team (e.g. moved franchises)
    const seenTeams = new Map<string, (typeof copy)[0]>();

    currentSchedule.forEach((row) => {
      const newRow = {
        ...row,
        ...getGridScheduleSummary(row, regularNumGamesPerDay, excludedDays, scheduleDays,
          scheduleDays.map((_, i) => selectedCalendar.coveredDates.includes(
            format(addDays(new Date(dates[0]), i), "yyyy-MM-dd"))))
      };

      const abbr = teams[newRow.teamId]?.abbreviation;

      if (abbr) {
        if (seenTeams.has(abbr)) {
          const existing = seenTeams.get(abbr)!;
          // If existing has no games but new one does, replace it.
          // Also prefer the one with a higher ID if both have games (often newer franchise ID)
          if (
            (existing.totalGamesPlayed === 0 && newRow.totalGamesPlayed > 0) ||
            (existing.totalGamesPlayed === newRow.totalGamesPlayed &&
              newRow.teamId > existing.teamId)
          ) {
            seenTeams.set(abbr, newRow);
          }
        } else {
          seenTeams.set(abbr, newRow);
        }
      } else {
        // Fallback if no abbreviation found (shouldn't happen)
        seenTeams.set(String(newRow.teamId), newRow);
      }
    });

    return Array.from(seenTeams.values());
  }, [
    excludedDays,
    currentSchedule,
    regularNumGamesPerDay,
    scheduleDays,
    teams,
    selectedScheduleReady,
    selectedCalendar.coveredDates,
    dates
  ]);

  const renderTeamDetails = (teamId: number) => {
    const summary = filteredColumns.find((row) => row.teamId === teamId);
    return <TeamDetails
      teamId={teamId}
      schedule={currentSchedule.find((row) => row.teamId === teamId) ?? {}}
      startDate={format(new Date(dates[0]), "yyyy-MM-dd")}
      excludedDays={excludedDays}
      extended={mode === "10-Day-Forecast"}
      leagueSlateCounts={regularNumGamesPerDay}
      coveredDates={selectedCalendar.coveredDates}
      scheduleRetrievedAtByDate={selectedCalendar.retrievedAtByDate}
      asOf={teamForecasts.checkedAt}
      forecasts={teamForecasts}
      onRetryForecasts={teamForecasts.retry}
      scheduleCoverage={{ known: selectedCalendar.coveredDates.filter((date) =>
        date >= format(new Date(dates[0]), "yyyy-MM-dd") && date <= format(new Date(dates[1]), "yyyy-MM-dd")).length, expected: 7 }}
    >
    {summary && summary.weekScore !== -100 && <p className={styles.sourceStatus}>
      Week Score v5 {summary.gridScore.display} · {summary.totalGamesPlayed} games · {summary.totalOffNights} off-nights.
      Select the score for the schedule breakdown.
    </p>}
    </TeamDetails>;
  };

  // Detect if this week contains any preseason games
  const hasPreseason = useMemo(() => {
    return currentSchedule.some((row) =>
      scheduleDays.some((d) => row[d]?.gameType === 1)
    );
  }, [currentSchedule, scheduleDays]);

  // Sort teams based on sortKeys
  const sortedTeams = useMemo(() => {
    const sorted = [...filteredColumns];
    if (sortKeys.length > 0) {
      // Apply sorting based on sortKeys (assumes first key has highest priority)
      sorted.sort((a, b) => {
        for (let sortKey of sortKeys) {
          const { key, ascending } = sortKey;
          if (key === "teamName") {
            const teamA = teams[a.teamId]?.name.toUpperCase() || "";
            const teamB = teams[b.teamId]?.name.toUpperCase() || "";
            if (teamA < teamB) return ascending ? -1 : 1;
            if (teamA > teamB) return ascending ? 1 : -1;
            continue;
          }

          if (key === "weekScore") {
            const order = compareWeekScores(a.weekScore, b.weekScore, ascending);
            if (order) return order;
            continue;
          }
          const valA = a[key];
          const valB = b[key];

          if (valA < valB) return ascending ? -1 : 1;
          if (valA > valB) return ascending ? 1 : -1;
          // If values are equal, continue to next sort key
        }
        // If all sort keys are equal, sort alphabetically by team name
        const teamA = teams[a.teamId]?.name.toUpperCase() || "";
        const teamB = teams[b.teamId]?.name.toUpperCase() || "";
        if (teamA < teamB) return -1;
        if (teamA > teamB) return 1;
        return 0;
      });
    } else {
      // Default sort: alphabetically
      sorted.sort((a, b) => {
        const teamA = teams[a.teamId]?.name.toUpperCase() || "";
        const teamB = teams[b.teamId]?.name.toUpperCase() || "";
        if (teamA < teamB) return -1;
        if (teamA > teamB) return 1;
        return 0;
      });
    }
    return sorted;
  }, [filteredColumns, teams, sortKeys]);

  const scoreRankMap = useMemo(() => rankWeekScores(filteredColumns), [filteredColumns]);
  const [openScore, setOpenScore] = useState<number | null>(null);
  useEffect(() => { setOpenScore(null); }, [mode, dates, excludedDays, sortKeys, orientation]);
  const scoreHighlight = (rank?: number) => !rank ? "" : rank <= 10 ? styles.rowBest10
    : rank > scoreRankMap.size - 10 ? styles.rowWorst10 : "";

  const handleOrientationToggle = () => {
    setOrientation(orientation === "horizontal" ? "vertical" : "horizontal");
  };
  const isDesktop = useIsDesktop();
  const gridLayout = getGameGridLayout(isDesktop, orientation);
  const goalieGames = currentSchedule.flatMap(row => Object.values(row).filter((value): value is GameData =>
    typeof value === "object" && value !== null && "id" in value));
  const goalieContextKey = goalieScheduleKey(goalieGames, JSON.stringify([dates, mode, selectedCalendar.retrievedAtByDate ?? {}]));
  const isMobile = useIsMobile();
  // Phones have no expanded rows, so they make no forecast read.
  // isMobile is false until the viewport has been read, so a phone must not start a read before that.
  const [viewportRead, setViewportRead] = useState(false);
  useEffect(() => setViewportRead(true), []);
  const teamForecasts = useTeamForecasts(viewportRead && !isMobile && !goalieView && !currentLoading);
  const goaliePresentation = useGoalieGameView(goalieGames, goalieContextKey,
    goalieView, selectedScheduleReady ? goalieReader : undefined);

  // Compact ten-day rows have no dedicated summary columns. Their scores live below the team logos.
  const nextScoreAscending = sortKeys[0]?.key === "weekScore" && !sortKeys[0].ascending;
  const compactSort = mode === "10-Day-Forecast" && <button type="button" className={scoreStyles.compactSort}
    aria-label={`Sort by week score ${nextScoreAscending ? "ascending" : "descending"}`}
    onClick={() => setSortKeys([{ key: "weekScore", ascending: nextScoreAscending }])}>
    Sort by score {nextScoreAscending ? "↑" : "↓"}
  </button>;

  // PREV, NEXT button click
  const navProgressRef = useRef<{ start: () => void }>(null);
  const handleClick = (action: string) => () => {
    navProgressRef.current?.start();
    const start = new Date(dates[0]);
    const end = new Date(dates[1]);

    const newStart =
      action === "PREV" ? previousMonday(start) : nextMonday(start);

    const newEndBase =
      action === "PREV" ? previousSunday(end) : nextSunday(end);
    // Ensure the end date includes the full Sunday to keep interval inclusive all day
    const newEnd = endOfDay(newEndBase);

    // Only show yyyy-MM-dd on URL; shallow, since the page's server props don't depend on the dates
    router.replace({
      query: {
        ...router.query,
        startDate: format(newStart, "yyyy-MM-dd"),
        endDate: format(newEnd, "yyyy-MM-dd")
      }
    }, undefined, { shallow: true });
    // A transition lets the browser paint the load bar before the heavy grid re-render.
    startTransition(() => {
      setDates([newStart.toISOString(), newEnd.toISOString()]);

      // check if today is within start and end
      const withinInterval = isWithinInterval(gridToday(), {
        start: newStart,
        end: newEnd
      });

      // reset toggles to default
      if (!withinInterval) {
        setExcludedDays([]);
      }
    });
  };

  // Sync dates with URL search params
  useEffect(() => {
    if (!router.isReady) return;
    const range = parseGameGridDateRange(router.query.startDate, router.query.endDate);
    if (range) setDates(previous => previous[0] === range[0] && previous[1] === range[1] ? previous : range);
    else if (router.query.startDate === undefined && router.query.endDate === undefined) {
      setDates(startAndEndOfWeek());
    }
  }, [router.isReady, router.query.startDate, router.query.endDate]);

  // Toggle days off depending on what day of the week the grid is accessed
  useEffect(() => {
    const [start, end] = dates;
    // Check if today is within start and end
    const withinInterval = isWithinInterval(gridToday(), {
      start: new Date(start),
      end: new Date(end)
    });

    if (withinInterval) {
      setExcludedDays(getPastDays(new Date(start), gridToday(), DAYS));
    } else {
      setExcludedDays([]);
    }
  }, [dates]);

  // A page left open past the day's turn: open the new week if the address names no dates, else switch off only the days
  // that ended meanwhile, so the visitor's own day choices stay.
  const gridDay = useGridDay();
  const currentDayIndex = scheduleDays.findIndex((_, index) => format(addDays(new Date(dates[0]), index), "yyyy-MM-dd") === gridDay);
  const lastGridDay = useRef(gridDay);
  useEffect(() => {
    const before = lastGridDay.current;
    if (before === gridDay) return;
    lastGridDay.current = gridDay;
    const today = parseDateStr(gridDay), start = new Date(dates[0]), week = startAndEndOfWeek(today);
    if (router.query.startDate === undefined && router.query.endDate === undefined && week[0] !== dates[0]) {
      setDates(week);
    } else if (!isWithinInterval(today, { start, end: new Date(dates[1]) })) {
      // Only a week that has just ended is shown whole again. On any other week the turn changes nothing.
      if (isWithinInterval(parseDateStr(before), { start, end: new Date(dates[1]) })) setExcludedDays([]);
    } else {
      const past = getPastDays(start, parseDateStr(before), DAYS);
      const ended = getPastDays(start, today, DAYS).filter((day) => !past.includes(day));
      setExcludedDays((previous) => [...previous, ...ended.filter((day) => !previous.includes(day))]);
    }
  }, [gridDay, dates, router.query.startDate, router.query.endDate]);

  // Weekly opponent/pickup context follows exactly the selected scoring period.
  // Four-week calendar totals remain independent of these day switches.
  const selectedPeriodTeamData = useMemo(() => filteredColumns.map((row) => {
    const opponents = getSelectedOpponentIds(row, excludedDays, scheduleDays)
      .map((teamId) => ({ abbreviation: teams[teamId]?.abbreviation ?? String(teamId), teamId }));
    const pointPcts = opponents.map((opponent) => teamPointPctMap[opponent.teamId])
      .filter((pct) => pct !== undefined);
    const totals = { opponents, gamesPlayed: row.totalGamesPlayed, offNights: row.totalOffNights, scheduleCoverage: selectedCalendar.coverage };
    return {
      teamId: row.teamId,
      teamAbbreviation: teams[row.teamId]?.abbreviation ?? String(row.teamId),
      weeks: [{ weekNumber: 1, ...totals }],
      totals,
      avgOpponentPointPct: pointPcts.length
        ? pointPcts.reduce((a, b) => a + b, 0) / pointPcts.length : 0,
      weekScore: row.pickupWeekScore
    };
  }), [filteredColumns, scheduleDays, excludedDays, teams, teamPointPctMap, selectedCalendar.coverage]);

  const playerPickupWeekData = useMemo(() => selectedPeriodTeamData.map((team) => ({
    teamAbbreviation: team.teamAbbreviation,
    gamesPlayed: team.totals.gamesPlayed,
    offNights: team.totals.offNights,
    avgOpponentPointPct: team.avgOpponentPointPct,
    weekScore: team.weekScore
  })), [selectedPeriodTeamData]);

  const opponentMetricsData = useOpponentMetricsData(selectedPeriodTeamData, currentSeasonId);
  const opponentLoading = seasonLoading || opponentMetricsData.statsLoading;
  const opponentRatings = useMemo(() => buildOpponentRatings(opponentMetricsData.entries, opponentMetricsData.statsByAbbreviation), [opponentMetricsData.entries, opponentMetricsData.statsByAbbreviation]);
  const calculatedAt = useOpportunityClock(fourWeekSchedule);
  const opportunityTeams = useMemo(() => {
    const ids = [...new Set([...currentSchedule, ...fourWeekSchedule].map((row) => row.teamId))];
    const byAbbreviation = new Map<string, { id: number; abbreviation: string }>();
    ids.forEach((id) => {
      const abbreviation = teams[id]?.abbreviation ?? String(id);
      if (!byAbbreviation.has(abbreviation) || byAbbreviation.get(abbreviation)!.id < id) byAbbreviation.set(abbreviation, { id, abbreviation });
    });
    return [...byAbbreviation.values()];
  }, [currentSchedule, fourWeekSchedule, teams]);
  const opportunityByTeamId = useMemo(() => buildScheduleOpportunity(fourWeekSchedule, opportunityTeams,
    format(new Date(dates[0]), "yyyy-MM-dd"), calculatedAt, opponentMetricsData.statsByAbbreviation, teamPointPctMap),
    [fourWeekSchedule, opportunityTeams, dates, calculatedAt, opponentMetricsData.statsByAbbreviation, teamPointPctMap]);
  const sharedOpportunityScale = useMemo(() => opportunityScale(opportunityByTeamId), [opportunityByTeamId]);
  const teamDataWithAverages = useMemo(() => Object.values(opportunityByTeamId).map((value) => value.teamData), [opportunityByTeamId]);
  const fourWeekAverages = useMemo(() => ({ ...getFourWeekAverages(teamDataWithAverages),
    score: (() => { const values = Object.values(opportunityByTeamId).flatMap((v) => v.opportunity == null ? [] : [v.opportunity]); return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null; })()
  }), [teamDataWithAverages, opportunityByTeamId]);
  const fourWeekSummaryByTeamId = useMemo(() => Object.fromEntries(Object.values(opportunityByTeamId).map((value) => {
    const team = value.teamData;
    return [team.teamId, { gamesPlayed: value.opportunity == null ? null : team.totals.gamesPlayed,
      offNights: value.opportunity == null ? null : team.totals.offNights, avgOpponentPointPct: team.avgOpponentPointPct,
      score: value.opportunity, scheduleCoverage: team.totals.scheduleCoverage, opponentCoverage: team.opponentCoverage }];
  })), [opportunityByTeamId]);

  // Selected schedule, or a secondary source after it, still loading: mobile announces it without moving the grid.
  const statusInBackground = !currentLoading && !selectedCalendar.error && selectedScheduleReady && (fourWeekLoading || opponentLoading
    || (summaryLoading && !fourWeekCalendar.error && !opponentMetricsData.statsError && !seasonError && (seasonLoading || !!season)));
  const loadingStatus = <div className={styles.loadingStatus} role="status" aria-live="polite" data-grid-loading-status data-background={currentLoading || statusInBackground || undefined}>
    {currentLoading ? "Loading selected schedule…" : selectedCalendar.error ? "Selected schedule unavailable."
      : !selectedScheduleReady ? `Selected schedule incomplete: ${selectedCalendar.coverage.known}/${selectedCalendar.coverage.expected} days covered. Totals and rankings are unavailable.`
      : fourWeekLoading ? "Schedule ready. Loading four-week value…"
      : opponentLoading ? "Schedule ready. Loading opponent ratings…"
      : fourWeekCalendar.error ? "Four-week schedule unavailable. Selected schedule remains available."
      : opponentMetricsData.statsError || seasonError || (!seasonLoading && !season) ? "Opponent ratings unavailable. Schedule remains available."
      : summaryLoading ? "Schedule ready. Loading standings…"
      : summaryError ? "Standings unavailable. Schedule remains available." : <span className={styles.srOnly}>Schedule ready.</span>}
    {!currentLoading && (selectedCalendar.error || !selectedScheduleReady || fourWeekCalendar.error || opponentMetricsData.statsError || seasonError || (!seasonLoading && !season) || summaryError) &&
      <button type="button" onClick={() => window.location.reload()}>Reload to retry</button>}
  </div>;

  const navBusy = currentLoading || fourWeekLoading || statusInBackground;

  const [showMobileTips, setShowMobileTips] = useState(false);
  const [showWeekScoreHelp, setShowWeekScoreHelp] = useState(false);
  const [isBottomDrawerOpen, setIsBottomDrawerOpen] = useState(false);
  const [isDateRangeOpen, setIsDateRangeOpen] = useState(false);
  const weekScoreHelpRef = useRef<HTMLDivElement | null>(null);
  const weekScoreHelpTriggerRef = useRef<HTMLButtonElement | null>(null);
  const weekScoreHelpContentRef = useRef<HTMLDivElement | null>(null);
  const [weekScoreHelpPosition, setWeekScoreHelpPosition] = useState<{ left: number; top: number } | null>(null);
  const [metricInfoTarget, setMetricInfoTarget] = useState<HTMLDivElement | null>(null);
  const [metricWarningTarget, setMetricWarningTarget] = useState<HTMLDivElement | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const controlsMenuRef = useRef<HTMLDivElement | null>(null);
  const controlsTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!controlsOpen) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!controlsMenuRef.current?.contains(event.target as Node)) setControlsOpen(false);
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setControlsOpen(false);
        controlsTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [controlsOpen]);
  const [dateRangeDraft, setDateRangeDraft] = useState(() => ({
    start: format(new Date(dates[0]), "yyyy-MM-dd"),
    end: format(new Date(dates[1]), "yyyy-MM-dd")
  }));
  const [dateRangeError, setDateRangeError] = useState<string | null>(null);

  // UX: Close legend on Escape and lock body scroll while open
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setShowMobileTips(false);
      }
    }
    if (showMobileTips) {
      document.addEventListener("keydown", onKeyDown);
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.removeEventListener("keydown", onKeyDown);
        document.body.style.overflow = prevOverflow;
      };
    }
  }, [showMobileTips]);

  // UX: Close bottom drawer on Escape and lock body scroll while open
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setIsBottomDrawerOpen(false);
      }
    }

    if (isBottomDrawerOpen) {
      document.addEventListener("keydown", onKeyDown);
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.removeEventListener("keydown", onKeyDown);
        document.body.style.overflow = prevOverflow;
      };
    }
  }, [isBottomDrawerOpen]);

  // UX: Close date range modal on Escape and lock body scroll while open
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setIsDateRangeOpen(false);
      }
    }

    if (isDateRangeOpen) {
      document.addEventListener("keydown", onKeyDown);
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.removeEventListener("keydown", onKeyDown);
        document.body.style.overflow = prevOverflow;
      };
    }
  }, [isDateRangeOpen]);

  useEffect(() => {
    if (!showWeekScoreHelp || isMobile) {
      if (isMobile) setShowWeekScoreHelp(false);
      setWeekScoreHelpPosition(null);
      return;
    }

    const containsHelp = (target: EventTarget | null) => target instanceof Node &&
      (weekScoreHelpRef.current?.contains(target) || weekScoreHelpContentRef.current?.contains(target));
    const place = () => {
      const trigger = weekScoreHelpTriggerRef.current;
      const content = weekScoreHelpContentRef.current;
      if (!trigger || !content) return;
      const anchor = trigger.getBoundingClientRect();
      // Keep the popover below the site navbar, above the table's sticky layer.
      const topEdge = Math.max(8, ...Array.from(document.querySelectorAll<HTMLElement>("[data-site-header]"))
        .map((header) => header.getBoundingClientRect())
        .filter((box) => box.top <= 0 && box.bottom > 0)
        .map((box) => box.bottom + 8));
      const drawer = document.getElementById("gg-bottom-drawer")?.getBoundingClientRect();
      const bottomEdge = drawer && drawer.height > 0
        ? Math.min(window.innerHeight - 8, drawer.top - 8) : window.innerHeight - 8;
      if (anchor.bottom <= topEdge || anchor.top >= bottomEdge ||
          anchor.right <= 0 || anchor.left >= window.innerWidth) {
        setShowWeekScoreHelp(false);
        return;
      }
      content.style.maxHeight = `${Math.max(0, bottomEdge - topEdge)}px`;
      const box = content.getBoundingClientRect();
      const left = Math.max(8, Math.min(anchor.right - box.width, window.innerWidth - box.width - 8));
      const preferredTop = anchor.bottom + 10 + box.height <= bottomEdge
        ? anchor.bottom + 10 : anchor.top - box.height - 10;
      const top = Math.max(topEdge, Math.min(preferredTop, bottomEdge - box.height));
      setWeekScoreHelpPosition({ left, top });
    };
    const dismissOutside = (event: PointerEvent | FocusEvent) => {
      if (!containsHelp(event.target)) setShowWeekScoreHelp(false);
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowWeekScoreHelp(false);
        weekScoreHelpTriggerRef.current?.focus();
      }
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    const observer = new ResizeObserver(place);
    if (weekScoreHelpContentRef.current) observer.observe(weekScoreHelpContentRef.current);
    document.querySelectorAll<HTMLElement>("[data-site-header], #gg-bottom-drawer").forEach((element) => observer.observe(element));
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
      observer.disconnect();
    };
  }, [showWeekScoreHelp, isMobile]);

  const weekScoreHelpPlaced = weekScoreHelpPosition !== null;
  useEffect(() => {
    if (showWeekScoreHelp && weekScoreHelpPlaced) {
      weekScoreHelpContentRef.current?.focus({ preventScroll: true });
    }
  }, [showWeekScoreHelp, weekScoreHelpPlaced]);

  const openDateRange = () => {
    setDateRangeError(null);
    setDateRangeDraft({
      start: format(new Date(dates[0]), "yyyy-MM-dd"),
      end: format(new Date(dates[1]), "yyyy-MM-dd")
    });
    setIsDateRangeOpen(true);
  };

  const submitDateRange = () => {
    const start = dateRangeDraft.start;
    const end = dateRangeDraft.end;
    if (!start || !end) {
      setDateRangeError("Please select both a start and end date.");
      return;
    }
    if (new Date(start) > new Date(end)) {
      setDateRangeError("Start date must be before end date.");
      return;
    }
    setIsDateRangeOpen(false);
    router.push({
      pathname: "/game-grid/dateRange",
      query: { start, end, ...(goalieView ? { view: "goalies" } : {}) }
    });
  };

  const legendBar = (
    <div className={styles.legendBar} role="group" aria-label="Game Grid legend">
      <div className={styles.legendMeta}>
        <ul>
          <li>
            <span
              className={styles.legendSwatch + " " + styles.legendOffNight}
            ></span>{" "}
            Light (≤6 GP)
          </li>
          <li>
            <span
              className={styles.legendSwatch + " " + styles.legendMid}
            ></span>{" "}
            Mid (7–8 GP)
          </li>
          <li>
            <span
              className={styles.legendSwatch + " " + styles.legendHeavy}
            ></span>{" "}
            Heavy (≥9 GP)
          </li>
          <li>
            <span
              className={styles.legendSwatch + " " + styles.legendBest}
            ></span>{" "}
            Top 10 score
          </li>
          <li>
            <span
              className={styles.legendSwatch + " " + styles.legendWorst}
            ></span>{" "}
            Bottom 10 score
          </li>
        </ul>
      </div>
      {gridLayout === "master" && (
        <div className={styles.legendMetricInfo} ref={setMetricInfoTarget} />
      )}
    </div>
  );

  const weekScoreHelp = (
      <div className={styles.legendBarEnd} ref={weekScoreHelpRef}>
        <button
          type="button"
          ref={weekScoreHelpTriggerRef}
          className={styles.weekScoreHelpPill}
          aria-expanded={showWeekScoreHelp}
          aria-controls="gg-week-score-help"
          onClick={() => setShowWeekScoreHelp((v) => !v)}
        >
          Week Score <span className={styles.weekScoreHelpIcon}>i</span>
        </button>
        {showWeekScoreHelp && createPortal(
          <div
            id="gg-week-score-help"
            ref={weekScoreHelpContentRef}
            className={styles.weekScoreHelpPopover}
            style={{ ...weekScoreHelpPosition, visibility: weekScoreHelpPosition ? "visible" : "hidden" }}
            tabIndex={-1}
            role="dialog"
            aria-label="How Week Score works"
          >
            <strong>{SCORE_TITLE}</strong>
            <ScoreMethod />
          </div>, document.body
        )}
      </div>
  );

  // e.g. "Nov 2 – 8", or "Oct 27 – Nov 2" across months
  const rangeStart = new Date(dates[0]);
  const rangeEnd = addDays(rangeStart, scheduleDays.length - 1);
  const scheduleRangeLabel = `${format(rangeStart, "MMM d")} – ${format(rangeEnd, rangeStart.getMonth() === rangeEnd.getMonth() ? "d" : "MMM d")}`;

  const goalieContext = { ...goaliePresentation, requested: goalieView,
    workload: { snapshot: goalieWorkload ?? null, reader: goalieWorkloadReader, seasonId: currentSeasonId,
      selectedFrom: format(new Date(dates[0]), "yyyy-MM-dd"),
      selectedThrough: format(addDays(new Date(dates[0]), mode === "10-Day-Forecast" ? 9 : 6), "yyyy-MM-dd") } };
  const partialSchedule = !goalieView && !currentLoading && !selectedCalendar.error && !selectedScheduleReady
    ? <KnownScheduleGrid rows={currentSchedule} days={scheduleDays} start={dates[0]}
        coveredDates={selectedCalendar.coveredDates} teams={teams} excludedDays={excludedDays}
        hidePreseason={hidePreseason} currentDayIndex={currentDayIndex} />
    : null;
  const goalieTableStyle = goalieView ? {
    "--goalie-table-width": `${(isMobile ? 72 : 104) + (scheduleDays.length + (isMobile && mode === "10-Day-Forecast" ? 0 : 3)) * 80}px`,
    "--goalie-team-width": `${isMobile ? 72 : 104}px`,
  } as React.CSSProperties : undefined;

  if (isMobile) {
    // *** MOBILE VIEW ***
    return (
      <GoaliePresentationProvider value={goalieContext}>
        {/* Outer container for the entire mobile game grid section */}
        <div className={styles.mobileGameGridAll}>
          {/* Title remains at the top */}
          <div className={styles.titleRow}>
            <div className={styles.titleBar}>
              <div className={styles.titleText}>
                <h1 className={styles.gameGridTitle}>
                  Game <span className={styles.spanColorBlue}>Grid</span>
                </h1>
                <p className={styles.titleRange}>{scheduleRangeLabel}</p>
              </div>
              <button
                className={styles.helperToggle}
                onClick={() => setShowMobileTips((v) => !v)}
                aria-expanded={showMobileTips}
                aria-controls="gg-legend-sheet"
              >
                {showMobileTips ? "Hide tips" : "Tips"}
              </button>
            </div>
          </div>
          {/* NEW: This div now ONLY wraps the Nav Buttons and the Schedule Grid */}
          <div className={styles.navAndGrid}>
            {viewControl}
            {/* Mobile Header Actions (Buttons) */}
            <div className={styles.mobileHeaderActions}>
              <div className={styles.navButtonRow}>
                <button
                  className={styles.dateButtonPrev}
                  onClick={handleClick("PREV")}
                  aria-label="PREV"
                >
                  PREV
                </button>
                <MobileModeSwitch
                  mode={mode}
                  onChange={(option) => {
                    navProgressRef.current?.start();
                    startTransition(() => setMode(option));
                  }}
                />
                <button
                  className={styles.orientationToggleButton}
                  onClick={openDateRange}
                >
                  DATE RANGE
                </button>
                <button
                  className={styles.dateButtonNext}
                  onClick={handleClick("NEXT")}
                  aria-label="NEXT"
                >
                  NEXT
                </button>
                <MobileNavProgress ref={navProgressRef} busy={navBusy} settleKey={`${dates[0]}|${mode}`} />
              </div>
              <div className={styles.controlsBarFooter} ref={setMetricWarningTarget} data-game-grid-warning-footer />
            </div>{" "}
            {/* End mobileHeaderActions */}
            {/* Schedule Grid section MOVED directly inside navAndGrid */}
            {/* Note: Removed the wrapping gameGridSection div as it might be redundant here */}
            <div className={styles.scheduleGridContainer}>
              {loadingStatus}
              <details className={scoreStyles.method}>
                <summary><span>{SCORE_TITLE}</span></summary>
                <ScoreMethod />
              </details>
              {compactSort}
              {partialSchedule ?? <div className={styles.tableScrollWrapper} tabIndex={goalieView ? 0 : undefined}
                role={goalieView ? "region" : undefined} aria-label={goalieView ? "Goalie schedule, horizontally scrollable" : undefined}>
                <table
                  className={`${styles.scheduleGrid} ${styles.mobileCompactTable} ${goalieView ? styles.goalieSchedule : ""}`}
                  style={goalieTableStyle}
                  data-extended={mode === "10-Day-Forecast" || undefined}
                  aria-busy={currentLoading}
                  data-schedule-state={currentLoading ? "loading" : selectedScheduleReady ? "ready" : "unavailable"}
                >
                  <colgroup>
                    <col className={styles.gridColFirst} />
                    <col span={scheduleDays.length} className={styles.gridColMiddle} />
                    {/* 10-day view has no GP / OFF / SCORE, so its days take the full width */}
                    {mode !== "10-Day-Forecast" && <><col span={2} className={styles.gridColEnd} /><col className={styles.scoreCol} /></>}
                  </colgroup>
                  <Header
                    currentDayIndex={currentDayIndex}
                    start={dates[0]}
                    end={dates[1]}
                    extended={mode === "10-Day-Forecast"}
                    sortKey={sortKeys[0]}
                    setSortKeys={setSortKeys}
                    excludedDays={excludedDays}
                    setExcludedDays={setExcludedDays}
                    weekData={teamDataWithAverages}
                    gamesPerDay={regularNumGamesPerDay}
                    hasPreseason={hasPreseason}
                    hidePreseason={hidePreseason}
                    setHidePreseason={setHidePreseason}
                  />
                  <tbody>
                    {!selectedScheduleReady ? <LoadingRows columns={1 + scheduleDays.length + 3} waiting={currentLoading} rowHeight={34} /> : <>
                    <TotalGamesPerDayRow
                      currentDayIndex={currentDayIndex}
                      games={regularNumGamesPerDay}
                      excludedDays={excludedDays}
                      extended={mode === "10-Day-Forecast"}
                      weekData={teamDataWithAverages}
                    />
                    {sortedTeams.map(({ teamId, ...rest }) => {
                      const rank = scoreRankMap.get(teamId);
                      const highlightClass = scoreHighlight(rank);
                      return (
                        <TeamRow
                          currentDayIndex={currentDayIndex}
                          key={teamId}
                          teamId={teamId}
                          rank={rank}
                          scoreOpen={openScore === teamId}
                          toggleScore={() => setOpenScore(current => current === teamId ? null : teamId)}
                          extended={mode === "10-Day-Forecast"}
                          excludedDays={excludedDays}
                          rowHighlightClass={highlightClass}
                          games={regularNumGamesPerDay}
                          hidePreseason={hidePreseason}
                          {...rest}
                        />
                      );
                    })}
                    </>}
                  </tbody>
                </table>
              </div>}
            </div>{" "}
          </div>{" "}
          {/* End navAndGrid */}
          {/* Container for the REST of the mobile content, now OUTSIDE navAndGrid */}
          <div className={styles.mobileContainer}>
            {/* OpponentMetricsTable section */}
            <div className={styles.opponentMetricsSection}>
              <OpponentMetricsTable
                teamData={selectedPeriodTeamData}
                metricsData={opponentMetricsData}
                scheduleLoading={currentLoading}
                sourceLoading={opponentLoading}
              />
            </div>

            {/* PlayerPickupTable section */}
            <div className={styles.playerPickupSection}>
              <PlayerPickupTable teamWeekData={playerPickupWeekData} />
            </div>

            {/* FourWeekGrid section */}
            <div className={styles.fourWeekSection}>
              <FourWeekGrid loading={fourWeekLoading} opportunityByTeamId={opportunityByTeamId} sharedScale={sharedOpportunityScale} teamDataArray={teamDataWithAverages} calendar={fourWeekCalendar} warningTarget={metricWarningTarget} />
            </div>
          </div>{" "}
          {/* End mobileContainer */}
        </div>{" "}
        {/* End mobileGameGridAll */}
        {/* Legend Bottom Sheet Overlay (mobile) */}
        {showMobileTips && (
          <div
            className={styles.legendOverlay}
            role="dialog"
            aria-modal="true"
            aria-labelledby="gg-legend-title"
            onClick={() => setShowMobileTips(false)}
          >
            <div
              id="gg-legend-sheet"
              className={styles.legendSheet}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={styles.legendGrabber} />
              <div className={styles.legendHeader}>
                <h2 id="gg-legend-title" className={styles.legendTitle}>
                  Game Grid Legend
                </h2>
                <button
                  className={styles.legendClose}
                  onClick={() => setShowMobileTips(false)}
                  aria-label="Close legend"
                >
                  Close
                </button>
              </div>
              {/* Describes the phone layout as it is today; keep in step with the grid when it changes. */}
              <div className={styles.legendContent}>
                <section>
                  <h3>Matchups</h3>
                  <ul>
                    {goalieView ? <>
                      <li>Each cell shows one goalie and the opponent&rsquo;s logo. Win % is this goalie&rsquo;s chance of receiving the credited win if they start; Start % is their chance of starting the game.</li>
                      <li>The name is green when the starter is confirmed and yellow when projected. A dash means unavailable.</li>
                      <li>Tap a cell for the full name, home or away, written status, other candidates and sources. Forecasts stop at game start.</li>
                    </> : <>
                      <li>
                        Each cell shows the opponent. The corner flag marks{" "}
                        <span className={`${styles.legendFlag} ${styles.legendFlagHome}`}>H</span> home or{" "}
                        <span className={`${styles.legendFlag} ${styles.legendFlagAway}`}>A</span> away.
                      </li>
                      <li>Tap a cell for that game&rsquo;s win odds and scoring heatmap.</li>
                    </>}
                    <li>Faded logos are on days you&rsquo;ve switched off.</li>
                  </ul>
                </section>
                <section>
                  <h3>Days</h3>
                  <ul className={styles.legendChips}>
                    <li>Switch a day off to leave its games out of GP, OFF and SCORE.</li>
                    <li>
                      <span className={styles.chip + " " + styles.offNight}></span>
                      6 or fewer NHL games: easiest to stream
                    </li>
                    <li>
                      <span className={styles.chip + " " + styles.mediumHeavy}></span>
                      7–8 NHL games
                    </li>
                    <li>
                      <span className={styles.chip + " " + styles.heavy}></span>
                      9+ NHL games
                    </li>
                    <li>Off-nights are days with 8 or fewer NHL games (green and yellow).</li>
                  </ul>
                </section>
                <section>
                  <h3>GP/Day row</h3>
                  <ul>
                    <li>The row under the dates counts NHL games each day, in the same colours.</li>
                  </ul>
                </section>
                <section>
                  <h3>Columns</h3>
                  <ul>
                    <li><strong>GP</strong>: games your team plays this week.</li>
                    <li><strong>OFF</strong>: how many of those fall on off-nights (8 or fewer NHL games).</li>
                    <li><strong>Score</strong> shows the schedule rank in colour. Tap a number for the Week Score v5 breakdown.</li>
                    <li>A green or red edge on a team logo marks a top-10 or bottom-10 week.</li>
                  </ul>
                </section>
                <section>
                  <h3>Controls</h3>
                  <ul>
                    <li><strong>PREV / NEXT</strong> change the week; <strong>7 / 10</strong> sets how many days to show; <strong>DATE RANGE</strong> picks any dates.</li>
                    <li>Tap a column header to sort. The lit arrow shows the active sort.</li>
                  </ul>
                </section>
              </div>
            </div>
          </div>
        )}
        {/* Loading and error overlays remain outside */}
        {isDateRangeOpen && (
          <div
            className={styles.dateRangeOverlay}
            role="dialog"
            aria-modal="true"
            aria-labelledby="gg-date-range-title"
            onClick={() => setIsDateRangeOpen(false)}
          >
            <div
              className={styles.dateRangeModal}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={styles.dateRangeHeader}>
                <h2 id="gg-date-range-title" className={styles.dateRangeTitle}>
                  Date Range
                </h2>
                <button
                  type="button"
                  className={styles.dateRangeClose}
                  onClick={() => setIsDateRangeOpen(false)}
                  aria-label="Close"
                >
                  Close
                </button>
              </div>
              <div className={styles.dateRangeBody}>
                <div className={styles.dateRangeField}>
                  <label
                    className={styles.dateRangeLabel}
                    htmlFor="gg-dr-start"
                  >
                    Start
                  </label>
                  <input
                    id="gg-dr-start"
                    type="date"
                    className={styles.dateRangeInput}
                    value={dateRangeDraft.start}
                    onChange={(e) =>
                      setDateRangeDraft((prev) => ({
                        ...prev,
                        start: e.target.value
                      }))
                    }
                  />
                </div>
                <div className={styles.dateRangeField}>
                  <label className={styles.dateRangeLabel} htmlFor="gg-dr-end">
                    End
                  </label>
                  <input
                    id="gg-dr-end"
                    type="date"
                    className={styles.dateRangeInput}
                    value={dateRangeDraft.end}
                    onChange={(e) =>
                      setDateRangeDraft((prev) => ({
                        ...prev,
                        end: e.target.value
                      }))
                    }
                  />
                </div>
                {dateRangeError && (
                  <div className={styles.dateRangeError} role="alert">
                    {dateRangeError}
                  </div>
                )}
              </div>
              <div className={styles.dateRangeActions}>
                <button
                  type="button"
                  className={styles.dateRangeCancel}
                  onClick={() => setIsDateRangeOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={styles.dateRangeSubmit}
                  onClick={submitDateRange}
                >
                  View
                </button>
              </div>
            </div>
          </div>
        )}
      </GoaliePresentationProvider>
    );
  }

  return (
    <GoaliePresentationProvider value={goalieContext}>
      <div className={styles.mainGridContainer}>
        <div className={styles.dashboardHeader}>
          <div className={styles.gameGridHeaderContent}>
            <div className={styles.titleBlock}>
              <h1 className={styles.gameGridTitle}>
                Game <span className={styles.spanColorBlue}>Grid</span>
              </h1>
              <p className={styles.subTitle}>
                Weekly NHL schedule, <span className={styles.noWrap}>off-nights</span> & matchup maximizer
              </p>
            </div>
          </div>
        </div>

        <div className={styles.controlsBar}>
          <div className={styles.leftControls} ref={controlsMenuRef}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setControlsOpen(false);
            }}
          >
            <button
              type="button"
              ref={controlsTriggerRef}
              className={styles.controlsMenuTrigger}
              aria-label={controlsOpen ? "Close grid controls" : "Open grid controls"}
              aria-expanded={controlsOpen}
              aria-controls="gg-controls-menu"
              onClick={() => setControlsOpen((open) => !open)}
            >
              <span className={styles.hamburgerIcon} aria-hidden="true"><span /><span /><span /></span>
            </button>
            <div id="gg-controls-menu" role="group" aria-label="Grid controls"
              className={styles.controlsMenu} data-open={controlsOpen}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest("button")) {
                  setControlsOpen(false);
                  controlsTriggerRef.current?.focus();
                }
              }}
            >
              <div className={styles.viewToggleWrapper}>
                <button
                  type="button"
                  className={styles.panelControlButton}
                  onClick={() => setIsBottomDrawerOpen((v) => !v)}
                  aria-pressed={isBottomDrawerOpen}
                  aria-controls="gg-bottom-drawer"
                >
                  Pickups
                </button>
              </div>
              <div className={styles.viewToggleWrapper}>
                <button
                  type="button"
                  className={styles.panelControlButton}
                  onClick={openDateRange}
                >
                  Date Range
                </button>
              </div>
              <div className={styles.viewToggleWrapper}>
                <button
                  type="button"
                  aria-label="Toggle orientation"
                  className={styles.orientationToggleButton}
                  onClick={handleOrientationToggle}
                >
                  {isDesktop
                    ? orientation === "horizontal"
                      ? "Legacy Vertical"
                      : "Master Table"
                    : orientation === "horizontal"
                      ? "Vertical"
                      : "Horizontal"}
                </button>
              </div>
            </div>
          </div>

          <div className={styles.badgeAndWeekNav}>
            {currentMatchupWeek != null && (
              <span
                className={styles.weekBadge}
                aria-label={`Yahoo matchup week ${currentMatchupWeek}`}
              >
                Week {currentMatchupWeek}
              </span>
            )}
            <div className={styles.dateCluster}>
              <div
                className={styles.dateNav}
                role="group"
                aria-label="Week navigation"
              >
                <button
                  type="button"
                  aria-label="Previous week"
                  className={styles.dateButtonPrev}
                  onClick={handleClick("PREV")}
                >
                  Prev
                </button>
                <span
                  className={styles.weekRange}
                  aria-live="polite"
                  aria-label="Selected week range"
                >
                  <span className={styles.weekRangeStart}>
                    {format(new Date(dates[0]), "MMM d")}
                  </span>
                  <span className={styles.weekRangeDash} aria-hidden="true">
                    –
                  </span>
                  <span className={styles.weekRangeEnd}>
                    {format(new Date(dates[1]), "MMM d")}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label="Next week"
                  className={styles.dateButtonNext}
                  onClick={handleClick("NEXT")}
                >
                  Next
                </button>
                {(currentLoading || fourWeekLoading) && (
                  <Spinner className={styles.navSpinner} />
                )}
              </div>
            </div>
            <p className={scoreStyles.version}>
              <span>{SCORE_TITLE}</span>
              {mode === "10-Day-Forecast" && <> · <span>Score window {scheduleRangeLabel}</span></>}
            </p>
            {gridLayout === "stacked" && orientation === "horizontal" && compactSort}
          </div>

          <div className={styles.rightControls}>
            <div className={styles.forecastControls}>
              {viewControl}
              <ForecastSpanButtons mode={mode} setMode={setMode} />
              {weekScoreHelp}
            </div>
            {legendBar}
          </div>
          <div className={styles.controlsBarFooter} ref={setMetricWarningTarget} data-game-grid-warning-footer />
        </div>

        {loadingStatus}
        {/* New 3-Column Dashboard Layout */}
        <div className={styles.dashboardLayout} data-grid-layout={gridLayout}>
          {gridLayout === "master" ? (
            <div className={styles.desktopMasterSection}>
              <div className={styles.scheduleGridContainer}>
                <DesktopMasterTable
                  currentDayIndex={currentDayIndex}
                  partialSchedule={partialSchedule}
                  scheduleReady={selectedScheduleReady}
                  scheduleLoading={currentLoading}
                  fourWeekLoading={fourWeekLoading}
                  metricInfoTarget={metricInfoTarget}
                  warningTarget={metricWarningTarget}
                  start={dates[0]}
                  extended={mode === "10-Day-Forecast"}
                  scheduleRows={filteredColumns}
                  gamesPerDay={regularNumGamesPerDay}
                  excludedDays={excludedDays}
                  setExcludedDays={setExcludedDays}
                  hidePreseason={hidePreseason}
                  opponentRatings={opponentRatings}
                  opportunityByTeamId={opportunityByTeamId}
                  sharedOpportunityScale={sharedOpportunityScale}
                  opponentMetricsByTeamId={opponentMetricsData.metricsByTeamId}
                  opponentMetricColumns={opponentMetricsData.metricColumns}
                  opponentLeagueAverages={opponentMetricsData.leagueAverages}
                  opponentMetricsLoading={opponentLoading}
                  opponentMetricsError={opponentMetricsData.statsError}
                  opponentCoverageByTeamId={opponentMetricsData.coverageByTeamId}
                  opponentLeagueCoverage={opponentMetricsData.leagueCoverage}
                  opponentSourceLabel={opponentMetricsData.sourceLabel}
                  fourWeekSummaryByTeamId={fourWeekSummaryByTeamId}
                  fourWeekCalendar={fourWeekCalendar}
                  fourWeekAverages={fourWeekAverages}
                  expandedTeamIds={expandedTeamIds}
                  onToggleTeam={goalieView ? undefined : toggleTeamDetails}
                  renderTeamDetails={goalieView ? undefined : renderTeamDetails}
                />
              </div>
            </div>
          ) : (
            <>
              {/* Left Rail: Opponent Metrics */}
              <div className={styles.leftRail}>
                <div className={styles.opponentMetricsContainer}>
                  <OpponentMetricsTable
                    teamData={selectedPeriodTeamData}
                    metricsData={opponentMetricsData}
                    scheduleLoading={currentLoading}
                    sourceLoading={opponentLoading}
                  />
                </div>
              </div>

              {/* Center: Main Game Grid */}
              <div className={styles.centerGrid}>
                <div className={styles.scheduleGridContainer}>
                    {orientation === "vertical" ? (
                    <TransposedGrid
                      currentDayIndex={currentDayIndex}
                      partialSchedule={partialSchedule}
                      scheduleReady={selectedScheduleReady}
                      scheduleLoading={currentLoading}
                      sortedTeams={sortedTeams}
                      games={regularNumGamesPerDay}
                      excludedDays={excludedDays}
                      setExcludedDays={setExcludedDays}
                      extended={mode === "10-Day-Forecast"}
                      start={dates[0]}
                      expandedTeamIds={expandedTeamIds}
                      onToggleTeam={goalieView ? undefined : toggleTeamDetails}
                      renderTeamDetails={goalieView ? undefined : renderTeamDetails}
                      mode={
                        mode === "10-Day-Forecast" ? "10-Day-Forecast" : "7-Day"
                      }
                    />
                  ) : partialSchedule ? partialSchedule : (
                    <div className={styles.gridScrollOuter} tabIndex={goalieView ? 0 : undefined}
                      role={goalieView ? "region" : undefined} aria-label={goalieView ? "Goalie schedule, horizontally scrollable" : undefined}>
                      <table
                        className={`${styles.scheduleGrid} ${styles.condensed} ${styles.teamPreviewGrid} ${goalieView ? styles.goalieSchedule : ""}`}
                        style={goalieTableStyle}
                        aria-busy={currentLoading}
                        aria-describedby="weekScoreDesc"
                      >
                        <colgroup>
                          <col className={styles.gridColFirst} />
                          <col span={scheduleDays.length} className={styles.gridColMiddle} />
                          <col span={3} className={styles.gridColEnd} />
                        </colgroup>
                        <Header
                          currentDayIndex={currentDayIndex}
                          start={dates[0]}
                          end={dates[1]}
                          extended={mode === "10-Day-Forecast"}
                          sortKey={sortKeys[0]}
                          setSortKeys={setSortKeys}
                          excludedDays={excludedDays}
                          setExcludedDays={setExcludedDays}
                          weekData={teamDataWithAverages}
                          gamesPerDay={regularNumGamesPerDay}
                          hasPreseason={hasPreseason}
                          hidePreseason={hidePreseason}
                          setHidePreseason={setHidePreseason}
                        />
                        <tbody
                          key={dates[0]}
                          className={styles.fadeEnterActive}
                        >
                          {!selectedScheduleReady ? <LoadingRows columns={1 + scheduleDays.length + 3} waiting={currentLoading} rowHeight={44} /> : <>
                          <TotalGamesPerDayRow
                            currentDayIndex={currentDayIndex}
                            games={regularNumGamesPerDay}
                            excludedDays={excludedDays}
                            extended={mode === "10-Day-Forecast"}
                            weekData={teamDataWithAverages}
                          />
                          {sortedTeams.map(({ teamId, ...rest }) => {
                            const rank = scoreRankMap.get(teamId);
                            const highlightClass = scoreHighlight(rank);
                            return (
                              <TeamRow
                                currentDayIndex={currentDayIndex}
                                key={teamId}
                                teamId={teamId}
                                expanded={!goalieView && expandedTeamIds.has(teamId)}
                                onToggle={goalieView ? undefined : () => toggleTeamDetails(teamId)}
                                details={!goalieView && renderTeamDetails(teamId)}
                                extended={mode === "10-Day-Forecast"}
                                excludedDays={excludedDays}
                                rowHighlightClass={highlightClass}
                                games={regularNumGamesPerDay}
                                hidePreseason={hidePreseason}
                                rank={rank}
                                {...rest}
                              />
                            );
                          })}
                          </>}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>

              {/* Right Rail: Four Week Grid */}
              <div className={styles.rightRail}>
                <div className={styles.fourWeekGridContainerAll}>
                  <FourWeekGrid loading={fourWeekLoading} opportunityByTeamId={opportunityByTeamId} sharedScale={sharedOpportunityScale} teamDataArray={teamDataWithAverages} calendar={fourWeekCalendar} warningTarget={metricWarningTarget} />
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <section
        id="gg-bottom-drawer"
        className={[
          styles.bottomDrawer,
          isBottomDrawerOpen ? styles.bottomDrawerOpen : ""
        ]
          .filter(Boolean)
          .join(" ")}
        aria-label="Best Players Available"
      >
        <button
          type="button"
          className={styles.bottomDrawerHandle}
          onClick={() => setIsBottomDrawerOpen((v) => !v)}
          aria-expanded={isBottomDrawerOpen}
          aria-controls="gg-bottom-drawer-content"
        >
          {/* B, P and A in blue (BPA is standard fantasy shorthand), the rest white */}
          <span className={styles.bottomDrawerTitle}>
            <span className={styles.bottomDrawerInitial}>B</span>est{" "}
            <span className={styles.bottomDrawerInitial}>P</span>layers{" "}
            <span className={styles.bottomDrawerInitial}>A</span>vailable
          </span>
          <span className={styles.bottomDrawerHint}>
            {isBottomDrawerOpen ? "Close" : "Open"}
          </span>
        </button>
        <div
          id="gg-bottom-drawer-content"
          className={styles.bottomDrawerContent}
          hidden={!isBottomDrawerOpen}
        >
          <PlayerPickupTable
            teamWeekData={playerPickupWeekData}
            layoutVariant="full"
          />
        </div>
      </section>

      {/* Loading and error states */}

      <p id="weekScoreDesc" className={styles.srOnly}>
        {SCORE_TITLE}. More games first, then more off-nights, then quieter slates.
        Select a score for the calculation. Ranks use full precision and ties share a rank.
      </p>

      {isDateRangeOpen && (
        <div
          className={styles.dateRangeOverlay}
          role="dialog"
          aria-modal="true"
          aria-labelledby="gg-date-range-title"
          onClick={() => setIsDateRangeOpen(false)}
        >
          <div
            className={styles.dateRangeModal}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.dateRangeHeader}>
              <h2 id="gg-date-range-title" className={styles.dateRangeTitle}>
                Date Range
              </h2>
              <button
                type="button"
                className={styles.dateRangeClose}
                onClick={() => setIsDateRangeOpen(false)}
                aria-label="Close"
              >
                Close
              </button>
            </div>
            <div className={styles.dateRangeBody}>
              <div className={styles.dateRangeField}>
                <label className={styles.dateRangeLabel} htmlFor="gg-dr-start">
                  Start
                </label>
                <input
                  id="gg-dr-start"
                  type="date"
                  className={styles.dateRangeInput}
                  value={dateRangeDraft.start}
                  onChange={(e) =>
                    setDateRangeDraft((prev) => ({
                      ...prev,
                      start: e.target.value
                    }))
                  }
                />
              </div>
              <div className={styles.dateRangeField}>
                <label className={styles.dateRangeLabel} htmlFor="gg-dr-end">
                  End
                </label>
                <input
                  id="gg-dr-end"
                  type="date"
                  className={styles.dateRangeInput}
                  value={dateRangeDraft.end}
                  onChange={(e) =>
                    setDateRangeDraft((prev) => ({
                      ...prev,
                      end: e.target.value
                    }))
                  }
                />
              </div>
              {dateRangeError && (
                <div className={styles.dateRangeError} role="alert">
                  {dateRangeError}
                </div>
              )}
            </div>
            <div className={styles.dateRangeActions}>
              <button
                type="button"
                className={styles.dateRangeCancel}
                onClick={() => setIsDateRangeOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.dateRangeSubmit}
                onClick={submitDateRange}
              >
                View
              </button>
            </div>
          </div>
        </div>
      )}
    </GoaliePresentationProvider>
  );
}

export default function GameGrid({ mode, setMode, goalieReader, goalieWorkload, goalieWorkloadReader }: GameGridProps) {
  const router = useRouter();
  const [orientation, setOrientation] = useState<"horizontal" | "vertical">(
    "horizontal"
  );

  if (router.isReady && (router.query.startDate !== undefined || router.query.endDate !== undefined) &&
      !parseGameGridDateRange(router.query.startDate, router.query.endDate)) {
    return <section aria-label="Game Grid date recovery" style={{ padding: 24 }}>
      <p role="alert">Invalid date range in URL. Choose valid start and end dates in order.</p>
      <Link href={`/game-grid/${mode}`}>Back to Game Grid</Link>
    </section>;
  }

  return (
    <GameGridContext>
      <GameGridInternal
        mode={mode}
        setMode={setMode}
        goalieReader={goalieReader}
        goalieWorkload={goalieWorkload}
        goalieWorkloadReader={goalieWorkloadReader}
        orientation={orientation}
        setOrientation={setOrientation}
      />
    </GameGridContext>
  );
}
