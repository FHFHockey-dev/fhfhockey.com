import React, { useMemo, useState } from "react";
import {
  format,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  startOfWeek,
  endOfWeek,
  getDay,
  addDays,
  startOfYear,
  endOfYear
} from "date-fns";
import styles from "./PlayerStats.module.scss";
import { contrast } from "lib/socialShare/teamNeon";
import { useMissedGames } from "hooks/useMissedGames";
import {
  PlayerPerformanceHeatmapProps,
  GameLogEntry,
  STAT_DISPLAY_NAMES,
  MissedGame
} from "./types";
import {
  formatPlayerStat,
  leagueDateKey,
  parseLocalDate,
  scopeLogToSeason,
  splitTeamSchedule,
  toDisplayUnits
} from "./playerStatsContract";

type PerformanceLevel =
  | "elite"
  | "excellent"
  | "good"
  | "average"
  | "below-average"
  | "poor"
  | "very-poor"
  | "no-data";

// Step score (5, 15, 35, 60, 85 or 95) from fixed FHFH cut-offs shared by
// all skater positions. The cut-off names (p90 ...) are heuristics, not
// percentiles of any measured cohort (decision 74).
const calculateStepScore = (value: number, stat: string): number => {
  // Fixed FHFH cut-offs
  const thresholds: {
    [key: string]: {
      p90: number;
      p75: number;
      p50: number;
      p25: number;
      p10: number;
      isInverted?: boolean;
    };
  } = {
    // Basic offensive stats
    points: { p90: 1.4, p75: 1.0, p50: 0.6, p25: 0.35, p10: 0.2 },
    goals: { p90: 0.7, p75: 0.5, p50: 0.3, p25: 0.2, p10: 0.1 },
    assists: { p90: 1.0, p75: 0.7, p50: 0.4, p25: 0.25, p10: 0.15 },

    // Shot metrics
    shots: { p90: 4.0, p75: 3.2, p50: 2.4, p25: 1.8, p10: 1.2 },
    shooting_percentage: { p90: 16, p75: 13, p50: 10, p25: 8, p10: 6 },

    // Advanced metrics
    cf_pct: { p90: 56, p75: 53, p50: 50, p25: 47, p10: 44 },
    xgf_pct: { p90: 56, p75: 53, p50: 50, p25: 47, p10: 44 },
    hdcf_pct: { p90: 56, p75: 53, p50: 50, p25: 47, p10: 44 },

    // Per-60 stats
    ixg_per_60: { p90: 2.8, p75: 2.2, p50: 1.5, p25: 1.0, p10: 0.6 },
    shots_per_60: { p90: 14, p75: 11, p50: 8, p25: 6, p10: 4 },
    goals_per_60: { p90: 2.2, p75: 1.7, p50: 1.0, p25: 0.6, p10: 0.3 },
    total_points_per_60: { p90: 4.5, p75: 3.5, p50: 2.2, p25: 1.4, p10: 0.8 },

    // Two-way play
    hits: { p90: 4.5, p75: 3.0, p50: 1.8, p25: 1.0, p10: 0.5 },
    blocked_shots: { p90: 2.5, p75: 1.8, p50: 1.1, p25: 0.7, p10: 0.3 },
    takeaways: { p90: 2.0, p75: 1.4, p50: 0.9, p25: 0.5, p10: 0.2 },
    giveaways: {
      p90: 0.8,
      p75: 1.2,
      p50: 1.8,
      p25: 2.5,
      p10: 3.5,
      isInverted: true
    },

    // Ice time
    toi_per_game: { p90: 22, p75: 19, p50: 16, p25: 13, p10: 10 },

    // Faceoffs
    fow_percentage: { p90: 58, p75: 54, p50: 50, p25: 46, p10: 42 }
  };

  const threshold = thresholds[stat];
  if (!threshold) return 50; // Neutral score when a stat has no cut-offs

  const { p90, p75, p50, p25, p10, isInverted = false } = threshold;

  if (isInverted) {
    // For stats where lower is better (like giveaways)
    if (value <= p90) return 95;
    if (value <= p75) return 85;
    if (value <= p50) return 60;
    if (value <= p25) return 35;
    if (value <= p10) return 15;
    return 5;
  } else {
    // For stats where higher is better
    if (value >= p90) return 95;
    if (value >= p75) return 85;
    if (value >= p50) return 60;
    if (value >= p25) return 35;
    if (value >= p10) return 15;
    return 5;
  }
};

const calculatePerformanceLevel = (
  game: GameLogEntry,
  selectedStats: string[]
): PerformanceLevel => {
  if (!game.games_played || game.games_played === 0) return "no-data";

  // Enhanced weighting system
  const weights = {
    points: 2.0,
    goals: 1.8,
    assists: 1.6,
    shots: 1.2,
    shooting_percentage: 1.4,
    toi_per_game: 1.6,
    hits: 1.0,
    blocked_shots: 1.1,
    takeaways: 1.3,
    giveaways: 1.5,
    fow_percentage: 1.4,
    cf_pct: 1.3,
    xgf_pct: 1.4,
    hdcf_pct: 1.3,
    ixg_per_60: 1.5,
    shots_per_60: 1.2,
    goals_per_60: 1.7,
    total_points_per_60: 1.8
  };

  let totalScore = 0;
  let totalWeight = 0;

  selectedStats.forEach((stat) => {
    const value = game[stat];
    if (value === null || value === undefined) return;

    const weight = weights[stat as keyof typeof weights] || 1;
    // Thresholds use percentage points and TOI minutes.
    const thresholdValue =
      stat === "toi_per_game"
        ? Number(value) / 60
        : (toDisplayUnits(value, stat) ?? 0);
    const stepScore = calculateStepScore(thresholdValue, stat);

    totalScore += stepScore * weight;
    totalWeight += weight;
  });

  if (totalWeight === 0) return "no-data";

  // Weighted 0-100 game score, not a percentile.
  const gameScore = totalScore / totalWeight;

  if (gameScore >= 90) return "elite";
  if (gameScore >= 75) return "excellent";
  if (gameScore >= 60) return "good";
  if (gameScore >= 40) return "average";
  if (gameScore >= 25) return "below-average";
  if (gameScore >= 10) return "poor";
  return "very-poor";
};

// Day numbers sit on the heat colour, so pick whichever ink reads best.
const inkOn = (background: string) =>
  contrast("#ffffff", background) >= contrast("#101214", background) ? "#ffffff" : "#101214";

// Keep existing color and label functions (they work well)
const getPerformanceColor = (level: PerformanceLevel): string => {
  const colorMap = {
    // Diverging scale: warm below a neutral average, blue above. Mirrors the
    // $perf-* tokens in PlayerStats.module.scss.
    elite: "#5598e7",
    excellent: "#256abf",
    good: "#184f95",
    average: "#4b4f55",
    "below-average": "#8a3b2b",
    poor: "#c2502f",
    "very-poor": "#ef7a5a",
    "no-data": "#2a2a2a"
  };
  return colorMap[level];
};

export const getPerformanceLevelLabel = (level: PerformanceLevel): string => {
  const labelMap = {
    elite: "Elite (score 90-100)",
    excellent: "Excellent (score 75-89)",
    good: "Good (score 60-74)",
    average: "Average (score 40-59)",
    "below-average": "Below Average (score 25-39)",
    poor: "Poor (score 10-24)",
    "very-poor": "Very Poor (score 0-9)",
    "no-data": "No Game Data"
  };
  return labelMap[level];
};

// Stylesheet class for each performance level (the module uses camelCase).
const PERFORMANCE_CLASS: Record<PerformanceLevel, string> = {
  elite: "elite",
  excellent: "excellent",
  good: "good",
  average: "average",
  "below-average": "belowAverage",
  poor: "poor",
  "very-poor": "veryPoor",
  "no-data": "noData"
};

// Readable day state for titles, screen readers and keyboard focus, so state
// never depends on colour alone.
const describeDay = (
  date: Date,
  game: GameLogEntry | null,
  missedGame: unknown,
  futureGame: unknown,
  isPlayoff: boolean,
  level: PerformanceLevel
): string => {
  const state = missedGame
    ? "Missed game"
    : futureGame
      ? "Upcoming game"
      : game
        ? `Played: ${getPerformanceLevelLabel(level)}`
        : "No game";
  return `${format(date, "EEE, MMM d, yyyy")}: ${state}${isPlayoff && (game || missedGame || futureGame) ? " (playoff)" : ""}`;
};

type DayEvent = React.MouseEvent<HTMLElement> | React.FocusEvent<HTMLElement>;

// GitHub-style Contribution Graph Component
interface ContributionGraphProps {
  gameLog: GameLogEntry[];
  playoffGameLog: GameLogEntry[];
  missedGames: any[];
  futureGames: any[];
  selectedStats: string[];
  onDayHover: (
    game: GameLogEntry | null,
    missedGame: any | null,
    futureGame: any | null,
    event: DayEvent
  ) => void;
  onDayLeave: () => void;
}

function ContributionGraph({
  gameLog,
  playoffGameLog,
  missedGames,
  futureGames,
  selectedStats,
  onDayHover,
  onDayLeave
}: ContributionGraphProps) {
  const contributionData = useMemo(() => {
    // Combine all games
    const allGames = [
      ...gameLog.map((game) => ({ ...game, isPlayoff: false })),
      ...playoffGameLog.map((game) => ({ ...game, isPlayoff: true }))
    ];

    if (allGames.length === 0) return null;

    // Helper function to safely parse date strings as local dates
    const parseLocalDate = (dateString: string): Date => {
      // Split the date string and create a date in local timezone
      const [year, month, day] = dateString.split("-").map(Number);
      return new Date(year, month - 1, day); // month is 0-indexed in JavaScript
    };

    // Create maps for efficient lookups using the exact date strings from database
    const gamesByDate = new Map<string, GameLogEntry>();
    const missedGamesByDate = new Map<string, any>();
    const futureGamesByDate = new Map<string, any>();

    allGames.forEach((game) => {
      // Use the date string directly as the key, no formatting needed
      gamesByDate.set(game.date, game);
    });

    missedGames.forEach((missedGame) => {
      // Use the date string directly as the key, no formatting needed
      missedGamesByDate.set(missedGame.date, missedGame);
    });

    futureGames.forEach((futureGame) => {
      // Use the date string directly as the key, no formatting needed
      futureGamesByDate.set(futureGame.date, futureGame);
    });

    // Calculate the season range using local date parsing
    const dates = allGames.map((game) => parseLocalDate(game.date));
    const minDate = new Date(Math.min(...dates.map((d) => d.getTime())));
    const maxDate = new Date(Math.max(...dates.map((d) => d.getTime())));

    // Use startOfWeek with Monday as the first day for proper alignment
    const startDate = startOfWeek(minDate, { weekStartsOn: 1 }); // 1 = Monday
    const endDate = endOfWeek(maxDate, { weekStartsOn: 1 }); // 1 = Monday

    // Generate all days in the range
    const allDays = eachDayOfInterval({ start: startDate, end: endDate });

    // Group days by weeks (Monday = start of week)
    const weeks: Array<{
      days: Array<{
        date: Date;
        game: GameLogEntry | null;
        missedGame: any | null;
        futureGame: any | null;
        performanceLevel: PerformanceLevel;
        isPlayoff: boolean;
        isMissedGame: boolean;
        isFutureGame: boolean;
        dayOfWeek: number; // 0 = Monday, 6 = Sunday
        isEmpty?: boolean;
      }>;
      monthName?: string;
      isFirstWeekOfMonth?: boolean;
    }> = [];

    // Process days into complete weeks (always 7 days each, Monday to Sunday)
    // Month labels: one per month, on the week where it starts. A label that
    // would sit within two weeks of the next one is dropped so they don't collide.
    let lastLabelledMonth: string | undefined;
    let lastLabelIndex = -1;
    for (let i = 0; i < allDays.length; i += 7) {
      const weekDays = allDays.slice(i, i + 7);

      // Always create exactly 7 days for each week (Monday = 0, Sunday = 6)
      const weekData = {
        days: weekDays.map((day, dayIndex) => {
          // Use the correct formatted date key for lookups
          const dateKey = format(day, "yyyy-MM-dd");
          const game = gamesByDate.get(dateKey) || null;
          const missedGame = missedGamesByDate.get(dateKey) || null;
          const futureGame = futureGamesByDate.get(dateKey) || null;

          const performanceLevel = game
            ? calculatePerformanceLevel(game, selectedStats)
            : "no-data";
          const isPlayoff = game
            ? Boolean(game.isPlayoff)
            : missedGame
              ? Boolean(missedGame.isPlayoff)
              : futureGame
                ? Boolean(futureGame.isPlayoff)
                : false;

          const dayOfWeek = dayIndex;

          return {
            date: day,
            game,
            missedGame,
            futureGame,
            performanceLevel,
            isPlayoff,
            isMissedGame: Boolean(missedGame),
            isFutureGame: Boolean(futureGame),
            dayOfWeek,
            isEmpty: false
          };
        }),
        monthName: undefined as string | undefined,
        isFirstWeekOfMonth: false
      };

      // Determine if this week should show a month name
      // Use the first day of the week (Monday) to determine the month
      const weekStartDay = weekDays[0];
      if (weekStartDay) {
        const monthName = format(weekStartDay, "MMM");

        if (monthName !== lastLabelledMonth) {
          if (lastLabelIndex >= 0 && weeks.length - lastLabelIndex < 3) {
            weeks[lastLabelIndex].monthName = undefined;
          }
          weekData.monthName = monthName;
          weekData.isFirstWeekOfMonth = true;
          lastLabelledMonth = monthName;
          lastLabelIndex = weeks.length;
        }
      }

      weeks.push(weekData);
    }

    // Calculate total number of weeks for dynamic sizing
    const totalWeeks = weeks.length;

    return { weeks, totalWeeks };
  }, [gameLog, playoffGameLog, missedGames, futureGames, selectedStats]);

  if (!contributionData) {
    return (
      <div className={styles.noContributionData}>
        No data available for contribution graph
      </div>
    );
  }

  // Calculate dynamic styles based on number of weeks
  const { weeks, totalWeeks } = contributionData;

  // Use a simpler approach that works with CSS custom properties
  // Each week gets an equal fraction of 100%, and we account for gaps in CSS
  const weekWidthPercentage = totalWeeks > 0 ? 100 / totalWeeks : 100;

  // Create CSS custom properties for dynamic sizing
  const dynamicStyles = {
    "--total-weeks": totalWeeks,
    "--week-width-percentage": `${weekWidthPercentage}%`,
    "--gap-size": "2px"
  } as React.CSSProperties;

  if (process.env.NODE_ENV === "development") console.log(`[ContributionGraph] Dynamic sizing calculation:`, {
    totalWeeks,
    weekWidthPercentage: `${weekWidthPercentage}%`
  });

  return (
    <div className={styles.contributionGrid} style={dynamicStyles}>
      {/* Day labels (Mon-Sun) */}
      <div className={styles.daysLabels}>
        <div className={styles.dayLabelContainer}></div>{" "}
        {/* Space for month headers */}
        {["Mon", "", "Wed", "", "Fri", "", "Sun"].map((day, index) => (
          <div
            key={index}
            className={`${styles.contributionDayLabel} ${day === "" ? styles.hidden : ""}`}
          >
            {day}
          </div>
        ))}
      </div>

      {/* Weeks container */}
      <div className={styles.weeksContainer}>
        {weeks.map((week, weekIndex) => (
          <div key={weekIndex} className={styles.weekColumn}>
            {/* Month header */}
            <div className={styles.monthHeader}>
              {week.monthName && (
                <span className={styles.monthName}>{week.monthName}</span>
              )}
            </div>

            {/* Render exactly 7 days for each week (Monday to Sunday) */}
            {week.days.map((dayData, dayIndex) => {
              const {
                date,
                game,
                missedGame,
                futureGame,
                performanceLevel,
                isPlayoff,
                isMissedGame,
                isFutureGame
              } = dayData;

              let dayClasses = [styles.contributionDay];

              if (isMissedGame) {
                dayClasses.push(styles.missed);
              } else if (isFutureGame) {
                dayClasses.push(styles.future);
              } else if (game) {
                dayClasses.push(styles[PERFORMANCE_CLASS[performanceLevel]]);
              } else {
                dayClasses.push(styles.noData);
              }

              if (isPlayoff) {
                dayClasses.push(styles.playoff);
              }

              const hasEvent = Boolean(game || missedGame || futureGame);
              const label = describeDay(
                date,
                game,
                missedGame,
                futureGame,
                isPlayoff,
                performanceLevel
              );
              return (
                <div
                  key={dayIndex}
                  className={dayClasses.join(" ")}
                  onMouseEnter={(e) =>
                    onDayHover(game, missedGame, futureGame, e)
                  }
                  onMouseLeave={onDayLeave}
                  onFocus={(e) => onDayHover(game, missedGame, futureGame, e)}
                  onBlur={onDayLeave}
                  tabIndex={hasEvent ? 0 : undefined}
                  role={hasEvent ? "img" : undefined}
                  aria-label={hasEvent ? label : undefined}
                  title={label}
                />
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export function PlayerPerformanceHeatmap({
  gameLog,
  playoffGameLog = [],
  selectedStats,
  playerId,
  playerTeamId,
  seasonId,
  missedGames, // Team schedule rows without an appearance (server-side)
  asOfDate,
  windowStartDate = null,
  availableSeasonsFormatted = [] // Add this prop
}: PlayerPerformanceHeatmapProps & {
  // null = schedule unknown; undefined = not supplied (fetched client-side).
  missedGames?: MissedGame[] | null;
  asOfDate?: string;
  windowStartDate?: string | null;
  availableSeasonsFormatted?: {
    value: string | number;
    label: string;
    displayName: string;
  }[]; // Add this
}) {
  const [showInfo, setShowInfo] = useState(false);
  const [hoveredGame, setHoveredGame] = useState<GameLogEntry | null>(null);
  const [hoveredMissedGame, setHoveredMissedGame] = useState<any>(null);
  const [hoveredFutureGame, setHoveredFutureGame] = useState<any>(null);
  const [tooltipPosition, setTooltipPosition] = useState({ x: 0, y: 0 });

  // Add season selection state
  const [selectedSeason, setSelectedSeason] = useState<string | number>(
    seasonId || "current"
  );

  const effectiveAsOfDate = asOfDate ?? leagueDateKey();

  // Extract available seasons from props instead of calculating from game log
  const availableSeasons = useMemo(() => {
    // Use the formatted seasons passed from server-side props if available
    if (availableSeasonsFormatted && availableSeasonsFormatted.length > 0) {
      if (process.env.NODE_ENV === "development") console.log(
        "[PlayerPerformanceHeatmap] Using seasons from props:",
        availableSeasonsFormatted
      );
      return availableSeasonsFormatted;
    }

    // Fallback: calculate from game log data (original logic)
    if (process.env.NODE_ENV === "development") console.log(
      "[PlayerPerformanceHeatmap] Calculating seasons from game log data"
    );
    const seasons = new Set<string>();

    // Add seasons from regular season games
    gameLog.forEach((game) => {
      if (game.date) {
        const gameDate = new Date(game.date);
        const year = gameDate.getFullYear();
        // Hockey season spans two calendar years (e.g., 2024-25 season)
        const seasonStart = gameDate.getMonth() >= 9 ? year : year - 1;
        const seasonKey = `${seasonStart}${seasonStart + 1}`;
        seasons.add(seasonKey);
      }
    });

    // Add seasons from playoff games
    playoffGameLog.forEach((game) => {
      if (game.date) {
        const gameDate = new Date(game.date);
        const year = gameDate.getFullYear();
        // Playoffs are typically in the spring, so the season would have started the previous year
        const seasonStart = gameDate.getMonth() >= 9 ? year : year - 1;
        const seasonKey = `${seasonStart}${seasonStart + 1}`;
        seasons.add(seasonKey);
      }
    });

    // Convert to array and sort, most recent first
    const sortedSeasons = Array.from(seasons).sort((a, b) =>
      b.localeCompare(a)
    );

    return sortedSeasons.map((season) => ({
      value: season,
      label: `${season.slice(0, 4)}-${season.slice(4, 6)}`,
      displayName: `${season.slice(0, 4)}-${season.slice(6, 8)} Season`
    }));
  }, [gameLog, playoffGameLog, availableSeasonsFormatted]);

  // Get the most recent season if no season is selected
  const currentSeason = useMemo(() => {
    if (selectedSeason === "current" || !selectedSeason) {
      return availableSeasons[0]?.value || null;
    }
    return selectedSeason;
  }, [selectedSeason, availableSeasons]);

  // The server scopes logs and schedule to the page season (seasonId); only a
  // different season selected here falls back to date-based scoping.
  const filteredGameLog = useMemo(
    () => scopeLogToSeason(gameLog, currentSeason, seasonId),
    [gameLog, currentSeason, seasonId]
  );

  const filteredPlayoffGameLog = useMemo(
    () => scopeLogToSeason(playoffGameLog, currentSeason, seasonId),
    [playoffGameLog, currentSeason, seasonId]
  );

  const filteredMissedGamesForSeason = useMemo(
    () =>
      missedGames ? scopeLogToSeason(missedGames, currentSeason, seasonId) : missedGames,
    [missedGames, currentSeason, seasonId]
  );

  // DEBUG: Enhanced logging
  if (process.env.NODE_ENV === "development") console.log("[PlayerPerformanceHeatmap] Enhanced Debug data:", {
    selectedSeason: currentSeason,
    availableSeasons: availableSeasons.map((s) => s.label),
    regularSeasonGames: filteredGameLog.length,
    playoffGames: filteredPlayoffGameLog.length,
    missedGamesFromProps: filteredMissedGamesForSeason?.length ?? null,
    playerId,
    playerTeamId,
    seasonId,
    firstRegularGame: filteredGameLog[0],
    firstPlayoffGame: filteredPlayoffGameLog[0]
  });

  // Use server-side missed games data instead of client-side hook
  // Still keep the hook for backward compatibility but prioritize props
  const {
    missedGames: hookMissedGames,
    isLoading: missedGamesLoading,
    error: missedGamesError
  } = useMissedGames(
    playerId,
    playerTeamId,
    missedGames === undefined ? seasonId : null,
    filteredGameLog,
    filteredPlayoffGameLog
  );

  // Server-supplied schedule wins (even when empty). Games on or after the
  // as-of date are upcoming, never missed.
  const { absences: filteredMissedGames, upcoming: futureScheduledGames } =
    useMemo(
      () =>
        splitTeamSchedule(
          missedGames === undefined
            ? hookMissedGames
            : filteredMissedGamesForSeason,
          effectiveAsOfDate,
          windowStartDate
        ),
      [
        missedGames,
        hookMissedGames,
        filteredMissedGamesForSeason,
        effectiveAsOfDate,
        windowStartDate
      ]
    );

  // Create calendar data combining regular season, playoff games, missed games, and future games
  const calendarData = useMemo(() => {
    if (filteredGameLog.length === 0 && filteredPlayoffGameLog.length === 0) {
      if (process.env.NODE_ENV === "development") console.log(
        "[PlayerPerformanceHeatmap] No game data available for selected season"
      );
      return [];
    }

    // Combine all games and mark playoff games properly
    const allGames = [
      ...filteredGameLog.map((game) => ({ ...game, isPlayoff: false })), // Mark regular season games
      ...filteredPlayoffGameLog.map((game) => ({ ...game, isPlayoff: true })) // Mark playoff games
    ];

    if (process.env.NODE_ENV === "development") console.log("[PlayerPerformanceHeatmap] Combined games for season:", {
      season: currentSeason,
      totalGames: allGames.length,
      regularSeason: filteredGameLog.length,
      playoffs: filteredPlayoffGameLog.length,
      futureScheduledCount: futureScheduledGames.length
    });

    // Create efficient maps for O(1) lookups
    const gamesByDate = new Map<string, GameLogEntry>();
    const missedGamesByDate = new Map<string, any>();
    const futureGamesByDate = new Map<string, any>();

    allGames.forEach((game) => {
      gamesByDate.set(game.date.slice(0, 10), game);
    });

    // Only include missed games that are not in the future
    filteredMissedGames.forEach((missedGame) => {
      const dateKey = missedGame.date.slice(0, 10);
      missedGamesByDate.set(dateKey, missedGame);
      if (process.env.NODE_ENV === "development") console.log(
        `[PlayerPerformanceHeatmap] Added missed game: ${dateKey} (${missedGame.isPlayoff ? "playoff" : "regular"})`
      );
    });

    // Add future scheduled games from the hook data (not the unused futureGames prop)
    futureScheduledGames.forEach((futureGame) => {
      const dateKey = futureGame.date.slice(0, 10);
      futureGamesByDate.set(dateKey, futureGame);
      if (process.env.NODE_ENV === "development") console.log(
        `[PlayerPerformanceHeatmap] Added future game: ${dateKey} (${futureGame.isPlayoff ? "playoff" : "regular"})`
      );
    });

    if (process.env.NODE_ENV === "development") console.log("[PlayerPerformanceHeatmap] Maps created:", {
      games: gamesByDate.size,
      missedGames: missedGamesByDate.size,
      futureGames: futureGamesByDate.size
    });

    // Optimized date range calculation
    const dates = allGames.map((game) => parseLocalDate(game.date));
    if (dates.length === 0) return [];

    const minDate = new Date(Math.min(...dates.map((d) => d.getTime())));
    const maxDate = new Date(Math.max(...dates.map((d) => d.getTime())));

    if (process.env.NODE_ENV === "development") console.log("[PlayerPerformanceHeatmap] Date range:", {
      minDate: format(minDate, "yyyy-MM-dd"),
      maxDate: format(maxDate, "yyyy-MM-dd")
    });

    // Hockey season boundaries (October to June)
    const seasonStartYear =
      minDate.getMonth() >= 6
        ? minDate.getFullYear()
        : minDate.getFullYear() - 1;
    // October 1st, or earlier when the season opened in September.
    const octoberFirst = new Date(seasonStartYear, 9, 1);
    const startDate = minDate < octoberFirst ? startOfMonth(minDate) : octoberFirst;

    const seasonEndYear =
      maxDate.getMonth() >= 6
        ? maxDate.getFullYear() + 1
        : maxDate.getFullYear();
    let endDate = new Date(seasonEndYear, 5, 30); // June 30th

    // Don't extend too far past actual data
    const oneMonthAfterLastGame = new Date(
      maxDate.getTime() + 30 * 24 * 60 * 60 * 1000
    );
    if (endDate > oneMonthAfterLastGame) {
      endDate = oneMonthAfterLastGame;
    }

    if (process.env.NODE_ENV === "development") console.log("[PlayerPerformanceHeatmap] Season boundaries:", {
      seasonStart: format(startDate, "yyyy-MM-dd"),
      seasonEnd: format(endDate, "yyyy-MM-dd")
    });

    // Generate calendar months efficiently
    const months = [];
    let currentMonth = startOfMonth(startDate);
    const lastMonth = endOfMonth(endDate);

    while (currentMonth <= lastMonth) {
      const monthStart = startOfMonth(currentMonth);
      const monthEnd = endOfMonth(currentMonth);

      // Create calendar grid starting from the actual first day of the month
      const calendarDays = eachDayOfInterval({
        start: monthStart,
        end: monthEnd
      });

      // Calculate the starting day of the week for this month (0 = Sunday, 6 = Saturday)
      const startDayOfWeek = monthStart.getDay();

      const days = calendarDays.map((day, index) => {
        const dateKey = format(day, "yyyy-MM-dd");
        const game = gamesByDate.get(dateKey) || null;
        const missedGame = missedGamesByDate.get(dateKey) || null;
        const futureGame = futureGamesByDate.get(dateKey) || null;
        const performanceLevel = game
          ? calculatePerformanceLevel(game, selectedStats)
          : "no-data";

        // Properly detect playoff games - use the isPlayoff property we set above
        const isPlayoff = game
          ? Boolean(game.isPlayoff)
          : missedGame
            ? Boolean(missedGame.isPlayoff)
            : futureGame
              ? Boolean(futureGame.isPlayoff)
              : false;

        const dayData = {
          date: day,
          game,
          missedGame,
          futureGame,
          performanceLevel,
          isPlayoff,
          isMissedGame: Boolean(missedGame),
          isFutureGame: Boolean(futureGame),
          isCurrentMonth: true,
          gridPosition: index === 0 ? startDayOfWeek + 1 : undefined // CSS grid position for first day
        };

        return dayData;
      });

      months.push({ date: currentMonth, days });
      currentMonth = new Date(
        currentMonth.getFullYear(),
        currentMonth.getMonth() + 1,
        1
      );
    }

    if (process.env.NODE_ENV === "development") console.log(
      "[PlayerPerformanceHeatmap] Generated calendar months:",
      months.length
    );
    if (process.env.NODE_ENV === "development") console.log(
      "[PlayerPerformanceHeatmap] Days with missed games:",
      months.reduce(
        (total, month) =>
          total + month.days.filter((day) => day.isMissedGame).length,
        0
      )
    );

    return months;
  }, [
    filteredGameLog,
    filteredPlayoffGameLog,
    selectedStats,
    filteredMissedGames,
    futureScheduledGames,
    currentSeason
  ]);

  // Month shown on phones: the latest month with a played game by default.
  const [monthIndexChoice, setMonthIndexChoice] = useState<number | null>(
    null
  );
  const defaultMonthIndex = useMemo(() => {
    for (let i = calendarData.length - 1; i >= 0; i--) {
      if (calendarData[i].days.some((day) => day.game)) return i;
    }
    return 0;
  }, [calendarData]);
  const activeMonthIndex = Math.min(
    Math.max(monthIndexChoice ?? defaultMonthIndex, 0),
    Math.max(calendarData.length - 1, 0)
  );
  // Wider screens show the active month and the one before it; the rest sit
  // behind a toggle so the calendar doesn't fill the page with upcoming weeks.
  const [showAllMonths, setShowAllMonths] = useState(false);

  // Calculate calendar stats
  const calendarStats = useMemo(() => {
    // Include BOTH regular season and playoff games in stats calculation
    const allGamesWithData = [
      ...filteredGameLog.filter(
        (game) => game.games_played !== null && game.games_played > 0
      ),
      ...filteredPlayoffGameLog.filter(
        (game) => game.games_played !== null && game.games_played > 0
      )
    ];

    if (allGamesWithData.length === 0) return null;

    const performanceLevels = allGamesWithData.map((game) =>
      calculatePerformanceLevel(game, selectedStats)
    );
    const levelCounts = performanceLevels.reduce(
      (acc, level) => {
        acc[level] = (acc[level] || 0) + 1;
        return acc;
      },
      {} as Record<PerformanceLevel, number>
    );

    const eliteGames = (levelCounts.elite || 0) + (levelCounts.excellent || 0);
    const goodOrBetterGames = eliteGames + (levelCounts.good || 0);
    const totalGames = allGamesWithData.length;
    const regularSeasonGames = filteredGameLog.filter(
      (game) => game.games_played !== null && game.games_played > 0
    ).length;
    const playoffGames = filteredPlayoffGameLog.filter(
      (game) => game.games_played !== null && game.games_played > 0
    ).length;

    return {
      totalGames,
      regularSeasonGames,
      playoffGames,
      eliteGames,
      goodOrBetterGames,
      elitePercentage: totalGames > 0 ? (eliteGames / totalGames) * 100 : 0,
      goodOrBetterPercentage:
        totalGames > 0 ? (goodOrBetterGames / totalGames) * 100 : 0,
      levelCounts
    };
  }, [filteredGameLog, filteredPlayoffGameLog, selectedStats]);

  // Event handlers
  const handleMouseEnter = (
    game: GameLogEntry | null,
    missedGame: any | null,
    futureGame: any | null,
    event: DayEvent
  ) => {
    if (game) {
      setHoveredGame(game);
      setHoveredMissedGame(null);
      setHoveredFutureGame(null);
    } else if (missedGame) {
      setHoveredMissedGame(missedGame);
      setHoveredGame(null);
      setHoveredFutureGame(null);
    } else if (futureGame) {
      setHoveredFutureGame(futureGame);
      setHoveredGame(null);
      setHoveredMissedGame(null);
    }
    // Keyboard focus has no pointer position: anchor to the day cell. Keep
    // the fixed-position tooltip inside the viewport.
    const anchor =
      "clientX" in event
        ? { x: event.clientX, y: event.clientY }
        : (() => {
            const rect = event.currentTarget.getBoundingClientRect();
            return { x: rect.right, y: rect.top };
          })();
    setTooltipPosition({
      x: Math.max(0, Math.min(anchor.x, window.innerWidth - 300)),
      y: Math.max(16, Math.min(anchor.y, window.innerHeight - 220))
    });
  };

  const handleMouseLeave = () => {
    setHoveredGame(null);
    setHoveredMissedGame(null);
    setHoveredFutureGame(null);
  };

  // Enhanced tooltip renderers using shared constants
  const renderInfoTooltip = () => (
    <div className={styles.infoTooltip}>
      <h4>Performance Calendar Explanation</h4>
      <p>
        This calendar shows daily performance levels based on a comprehensive
        scoring system that analyzes the selected statistics from each game.
      </p>

      <h5>Performance Levels:</h5>
      <ul>
        <li>
          <strong>Elite:</strong> score 90-100
        </li>
        <li>
          <strong>Excellent:</strong> score 75-89
        </li>
        <li>
          <strong>Good:</strong> score 60-74
        </li>
        <li>
          <strong>Average:</strong> score 40-59
        </li>
        <li>
          <strong>Below Average:</strong> score 25-39
        </li>
        <li>
          <strong>Poor:</strong> score 10-24
        </li>
        <li>
          <strong>Very Poor:</strong> score 0-9
        </li>
      </ul>

      <h5>Scoring System:</h5>
      <p>
        Each game gets a 0-100 score, not a percentile. Each selected stat
        earns a step score (5, 15, 35, 60, 85 or 95) from fixed FHFH cut-offs
        shared by forwards and defencemen, and the step scores are averaged
        with higher weights for points, goals and possession stats.
      </p>
    </div>
  );

  const renderGameTooltip = (game: GameLogEntry) => {
    const performanceLevel = calculatePerformanceLevel(game, selectedStats);
    const performanceLevelLabel = getPerformanceLevelLabel(performanceLevel);

    return (
      <div
        className={styles.gameTooltip}
        style={{
          position: "fixed",
          left: tooltipPosition.x + 10,
          top: tooltipPosition.y - 10,
          zIndex: 1000
        }}
      >
        <div className={styles.tooltipHeader}>
          <strong>{format(parseLocalDate(game.date), "MMM d, yyyy")}</strong>
          {game.isPlayoff && (
            <span className={styles.playoffLabel}>PLAYOFF GAME</span>
          )}
          <span className={styles.performanceLevel}>
            {performanceLevelLabel}
          </span>
        </div>

        <div className={styles.tooltipStats}>
          {selectedStats.slice(0, 6).map((stat) => {
            const value = game[stat];
            if (value === null || value === undefined) return null;

            return (
              <div key={stat} className={styles.tooltipStat}>
                <div className={styles.statHeader}>
                  <span className={styles.statName}>
                    {STAT_DISPLAY_NAMES[stat] || stat}
                  </span>
                  <span className={styles.statValue}>
                    {formatPlayerStat(value, stat)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        <div className={styles.tooltipFooter}>
          <em>Weighted 0-100 game score from fixed FHFH cut-offs</em>
        </div>
      </div>
    );
  };

  const renderMissedGameTooltip = (missedGame: any) => {
    return (
      <div
        className={styles.gameTooltip}
        style={{
          position: "fixed",
          left: tooltipPosition.x + 10,
          top: tooltipPosition.y - 10,
          zIndex: 1000
        }}
      >
        <div className={styles.tooltipHeader}>
          <strong>{format(parseLocalDate(missedGame.date), "MMM d, yyyy")}</strong>
          <span className={styles.missedGameLabel}>
            Missed Game{" "}
            {missedGame.isPlayoff ? "(Playoff)" : "(Regular Season)"}
          </span>
        </div>

        <div className={styles.tooltipStats}>
          <div className={styles.tooltipStat}>
            <span className={styles.statLabel}>Status:</span>
            <span className={styles.statValue}>Did not play</span>
          </div>
          <div className={styles.tooltipStat}>
            <span className={styles.statLabel}>Game ID:</span>
            <span className={styles.statValue}>{missedGame.gameId}</span>
          </div>
        </div>

        <div className={styles.tooltipFooter}>
          <em>Player was inactive - possible injury or healthy scratch</em>
        </div>
      </div>
    );
  };

  const renderFutureGameTooltip = (futureGame: any) => {
    return (
      <div
        className={styles.gameTooltip}
        style={{
          position: "fixed",
          left: tooltipPosition.x + 10,
          top: tooltipPosition.y - 10,
          zIndex: 1000
        }}
      >
        <div className={styles.tooltipHeader}>
          <strong>{format(parseLocalDate(futureGame.date), "MMM d, yyyy")}</strong>
          {futureGame.isPlayoff && (
            <span className={styles.playoffLabel}>PLAYOFF GAME</span>
          )}
          <span className={styles.performanceLevel}>Scheduled Game</span>
        </div>

        <div className={styles.tooltipStats}>
          <div className={styles.tooltipStat}>
            <span className={styles.statLabel}>Status:</span>
            <span className={styles.statValue}>Upcoming</span>
          </div>
          {futureGame.opponent && (
            <div className={styles.tooltipStat}>
              <span className={styles.statLabel}>Opponent:</span>
              <span className={styles.statValue}>{futureGame.opponent}</span>
            </div>
          )}
        </div>

        <div className={styles.tooltipFooter}>
          <em>Future scheduled game</em>
        </div>
      </div>
    );
  };

  const legendItems = [
    { level: "elite", label: "Elite", color: getPerformanceColor("elite") },
    {
      level: "excellent",
      label: "Excellent",
      color: getPerformanceColor("excellent")
    },
    { level: "good", label: "Good", color: getPerformanceColor("good") },
    {
      level: "average",
      label: "Average",
      color: getPerformanceColor("average")
    },
    {
      level: "below-average",
      label: "Below Avg",
      color: getPerformanceColor("below-average")
    },
    { level: "poor", label: "Poor", color: getPerformanceColor("poor") },
    {
      level: "very-poor",
      label: "Very Poor",
      color: getPerformanceColor("very-poor")
    },
    {
      level: "no-data",
      label: "No Game",
      color: getPerformanceColor("no-data")
    }
  ];

  // Handle season selection change
  const handleSeasonChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedSeason(event.target.value);
    setMonthIndexChoice(null);
  };

  if (filteredGameLog.length === 0 && filteredPlayoffGameLog.length === 0) {
    return (
      <div className={styles.performanceCalendar}>
        <div className={styles.calendarHeader}>
          <div className={styles.titleWithControls}>
            <h3>Performance Calendar</h3>
            {availableSeasons.length > 1 && (
              <div className={styles.seasonSelector}>
                <label htmlFor="season-select">Season:</label>
                <select
                  id="season-select"
                  value={selectedSeason}
                  onChange={handleSeasonChange}
                  className={styles.seasonDropdown}
                >
                  {availableSeasons.map((season) => (
                    <option key={season.value} value={season.value}>
                      {season.displayName}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>
        <div className={styles.noData}>
          No games available for the{" "}
          {availableSeasons.find((s) => s.value === currentSeason)
            ?.displayName || "selected season"}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.performanceCalendar}>
      <div className={styles.calendarHeader}>
        <div className={styles.titleWithControls}>
          <div className={styles.titleWithInfo}>
            <h3>Performance Calendar</h3>
            <button
              className={styles.infoButton}
              onMouseEnter={() => setShowInfo(true)}
              onMouseLeave={() => setShowInfo(false)}
            >
              ?
            </button>
            {showInfo && renderInfoTooltip()}
          </div>

          {availableSeasons.length > 1 && (
            <div className={styles.seasonSelector}>
              <label htmlFor="season-select">Season:</label>
              <select
                id="season-select"
                value={selectedSeason}
                onChange={handleSeasonChange}
                className={styles.seasonDropdown}
              >
                {availableSeasons.map((season) => (
                  <option key={season.value} value={season.value}>
                    {season.displayName}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* GitHub-style Contribution Graph */}
        <div className={styles.contributionGraph}>
          <div className={styles.contributionHeader}>
            <h4>
              Season Activity Overview
              <span className={styles.contributionSubtitle}>
                {availableSeasons.find((s) => s.value === currentSeason)
                  ?.displayName || "Current Season"}{" "}
              </span>
            </h4>
          </div>

          <ContributionGraph
            gameLog={filteredGameLog}
            playoffGameLog={filteredPlayoffGameLog}
            missedGames={filteredMissedGames}
            futureGames={futureScheduledGames}
            selectedStats={selectedStats}
            onDayHover={handleMouseEnter}
            onDayLeave={handleMouseLeave}
          />

          <div className={styles.contributionLegend}>
            <div className={styles.legendSection}>
              <span className={styles.legendLabel}>Worse</span>
              <div className={styles.legendScale}>
                {(["very-poor", "poor", "below-average", "average", "good", "excellent", "elite"] as const).map((level) => (
                  <div
                    key={level}
                    className={styles.scaleItem}
                    style={{ backgroundColor: getPerformanceColor(level) }}
                    title={getPerformanceLevelLabel(level)}
                  />
                ))}
              </div>
              <span className={styles.legendLabel}>Better</span>
            </div>

            <div className={styles.legendSpecial}>
              <div className={styles.specialItem}>
                <div
                  className={`${styles.specialIndicator} ${styles.missed}`}
                />
                <span>Missed</span>
              </div>
              <div className={styles.specialItem}>
                <div
                  className={`${styles.specialIndicator} ${styles.future}`}
                />
                <span>Upcoming</span>
              </div>
              <div className={styles.specialItem}>
                <div
                  className={`${styles.specialIndicator} ${styles.playoff}`}
                />
                <span>Playoff</span>
              </div>
            </div>
          </div>

          {calendarStats && (
            <div className={styles.contributionStats}>
              <div className={styles.statGroup}>
                <div className={styles.statValue}>
                  {calendarStats.totalGames}
                </div>
                <div className={styles.statLabel}>Games Played</div>
              </div>
              <div className={styles.statGroup}>
                <div className={styles.statValue}>
                  {calendarStats.eliteGames}
                </div>
                <div className={styles.statLabel}>Elite Performances</div>
              </div>
              <div className={styles.statGroup}>
                <div className={styles.statValue}>
                  {calendarStats.elitePercentage.toFixed(1)}%
                </div>
                <div className={styles.statLabel}>Elite Rate</div>
              </div>
              <div className={styles.statGroup}>
                <div className={styles.statValue}>
                  {filteredMissedGames.length}
                </div>
                <div className={styles.statLabel}>Missed Games</div>
              </div>
              <div className={styles.statGroup}>
                <div className={styles.statValue}>
                  {futureScheduledGames.length}
                </div>
                <div className={styles.statLabel}>Upcoming Games</div>
              </div>
            </div>
          )}
        </div>

        <div className={styles.calendarLegend}>
          <span className={styles.legendLabel}>Performance Level:</span>
          <div className={styles.legendItems}>
            {legendItems.map((item) => (
              <div key={item.level} className={styles.legendItem}>
                <div
                  className={styles.legendColor}
                  style={{ backgroundColor: item.color }}
                />
                <span>{item.label}</span>
              </div>
            ))}
            <div className={styles.legendItem}>
              <img
                src="/pictures/injured.png"
                alt="Missed Game"
                className={styles.injuredIcon}
                style={{ width: 12, height: 12 }}
              />
              <span>Missed Game</span>
            </div>
            <div className={styles.legendItem}>
              <div
                className={styles.legendColor}
                style={{
                  backgroundColor: "transparent",
                  border: "2px solid #14a2d2",
                  width: 12,
                  height: 12
                }}
              />
              <span>Future Game</span>
            </div>
            <div className={styles.legendItem}>
              <div
                className={styles.legendColor}
                style={{
                  backgroundColor: getPerformanceColor("good"),
                  border: "2px solid #eab308",
                  width: 12,
                  height: 12
                }}
              />
              <span>Playoff Game</span>
            </div>
          </div>
        </div>
      </div>

      {calendarData.length > 0 && (
        // Phones show one complete month at a time (CSS hides the others).
        <div className={styles.monthNav}>
          <button
            type="button"
            className={styles.monthNavButton}
            onClick={() => setMonthIndexChoice(activeMonthIndex - 1)}
            disabled={activeMonthIndex <= 0}
            aria-label="Previous month"
          >
            ‹ Prev
          </button>
          <span className={styles.monthNavLabel} aria-live="polite">
            {format(calendarData[activeMonthIndex].date, "MMMM yyyy")}
          </span>
          <button
            type="button"
            className={styles.monthNavButton}
            onClick={() => setMonthIndexChoice(activeMonthIndex + 1)}
            disabled={activeMonthIndex >= calendarData.length - 1}
            aria-label="Next month"
          >
            Next ›
          </button>
        </div>
      )}

      {calendarData.length > 2 && (
        <div className={styles.monthToggleRow}>
          <button
            type="button"
            className={styles.monthToggle}
            aria-expanded={showAllMonths}
            aria-controls="player-calendar-grid"
            onClick={() => setShowAllMonths((shown) => !shown)}
          >
            {showAllMonths
              ? "Show recent months"
              : `Show all ${calendarData.length} months`}
          </button>
        </div>
      )}

      <div
        id="player-calendar-grid"
        className={`${styles.calendarGrid} ${showAllMonths ? styles.showAllMonths : ""}`}
      >
        {calendarData.map((month, monthIndex) => (
          <div
            key={month.date.toISOString()}
            className={`${styles.calendarMonth} ${monthIndex === activeMonthIndex ? styles.activeMonth : ""} ${monthIndex === activeMonthIndex || monthIndex === activeMonthIndex - 1 ? styles.recentMonth : ""}`}
          >
            <div className={styles.monthHeader}>
              {format(month.date, "MMM yyyy")}
            </div>
            <div className={styles.daysGrid}>
              <div className={styles.dayLabels} aria-hidden="true">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(
                  (day) => (
                    <div key={day} className={styles.dayLabel}>
                      {day}
                    </div>
                  )
                )}
              </div>
              <div className={styles.daysContainer}>
                {month.days.map((day) => {
                  const hasEvent = Boolean(
                    day.game || day.missedGame || day.futureGame
                  );
                  const dayClasses = [
                    styles.dayCell,
                    !day.isCurrentMonth && styles.otherMonth,
                    day.isMissedGame && styles.missedGameDay,
                    day.isFutureGame && styles.futureGameDay,
                    day.isPlayoff && hasEvent && styles.playoffGame
                  ]
                    .filter(Boolean)
                    .join(" ");
                  const label = describeDay(
                    day.date,
                    day.game,
                    day.missedGame,
                    day.futureGame,
                    day.isPlayoff,
                    day.performanceLevel
                  );

                  return (
                    <div
                      key={day.date.toISOString()}
                      className={dayClasses}
                      style={{
                        backgroundColor: day.isMissedGame
                          ? "rgba(239, 68, 68, 0.15)"
                          : day.isFutureGame
                            ? "transparent"
                            : day.game && day.isCurrentMonth
                              ? getPerformanceColor(day.performanceLevel)
                              : "transparent",
                        opacity: day.isCurrentMonth ? 1 : 0.3,
                        gridColumnStart: day.gridPosition,
                        ...(day.game && day.isCurrentMonth && !day.isMissedGame && !day.isFutureGame
                          ? { "--day-ink": inkOn(getPerformanceColor(day.performanceLevel)) }
                          : {}),
                        // Upcoming games are dashed so they differ by shape,
                        // not only colour.
                        border: day.isMissedGame
                          ? "2px solid #ef4444"
                          : day.isFutureGame
                            ? "2px dashed #14a2d2" // Using the actual primary color value
                            : day.isPlayoff && (day.game || day.missedGame)
                              ? "2px solid #eab308"
                              : "1px solid #505050" // Using border-secondary color value
                      }}
                      onMouseEnter={(e) =>
                        handleMouseEnter(
                          day.game,
                          day.missedGame,
                          day.futureGame,
                          e
                        )
                      }
                      onMouseLeave={handleMouseLeave}
                      onFocus={(e) =>
                        handleMouseEnter(
                          day.game,
                          day.missedGame,
                          day.futureGame,
                          e
                        )
                      }
                      onBlur={handleMouseLeave}
                      tabIndex={hasEvent ? 0 : undefined}
                      aria-label={label}
                      title={label}
                    >
                      <span className={styles.dayNumber}>
                        {day.date.getDate()}
                      </span>
                      {day.isPlayoff && hasEvent && (
                        <span className={styles.playoffMarker} aria-hidden="true">
                          P
                        </span>
                      )}
                      {day.isMissedGame && day.isCurrentMonth && (
                        <div className={styles.missedGameIndicator}>
                          <img
                            src="/pictures/injured.png"
                            alt="Missed Game"
                            className={styles.injuredIcon}
                            style={{ width: 12, height: 12 }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ))}
      </div>

      {hoveredGame && renderGameTooltip(hoveredGame)}
      {hoveredMissedGame && renderMissedGameTooltip(hoveredMissedGame)}
      {hoveredFutureGame && renderFutureGameTooltip(hoveredFutureGame)}

      {calendarStats && (
        <div className={styles.calendarFooter}>
          <div className={styles.calendarStats}>
            <div className={styles.statItem}>
              <span className={styles.statLabel}>Total Games</span>
              <span className={styles.statValue}>
                {calendarStats.totalGames}
              </span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statLabel}>Regular Season</span>
              <span className={styles.statValue}>
                {calendarStats.regularSeasonGames}
              </span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statLabel}>Playoff Games</span>
              <span className={styles.statValue}>
                {calendarStats.playoffGames}
              </span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statLabel}>Elite+ Games</span>
              <span className={styles.statValue}>
                {calendarStats.eliteGames}
              </span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statLabel}>Elite+ Rate</span>
              <span className={styles.statValue}>
                {calendarStats.elitePercentage.toFixed(1)}%
              </span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statLabel}>Good+ Rate</span>
              <span className={styles.statValue}>
                {calendarStats.goodOrBetterPercentage.toFixed(1)}%
              </span>
            </div>
          </div>

          <div className={styles.calendarNote}>
            <p>
              Performance levels are bands of a weighted 0-100 game score
              built from fixed FHFH cut-offs, not percentiles. Yellow
              borders indicate playoff games.
            </p>
          </div>
        </div>
      )}

      {missedGamesError && (
        <div className={styles.errorMessage}>
          Error loading missed games: {missedGamesError}
        </div>
      )}
    </div>
  );
}
