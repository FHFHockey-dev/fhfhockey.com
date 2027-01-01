import React, { useRef, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import Image from "next/legacy/image";
import Link from "next/link";
import styles from "./TransposedGrid.module.scss";
import gridStyles from "./GameGrid.module.scss";
import detailStyles from "./TeamDetails.module.scss";
import { DAYS, EXTENDED_DAY_ABBREVIATION, EXTENDED_DAYS } from "lib/NHL/types";
import { useTeamsMap } from "hooks/useTeams";
import VerticalMatchupCell from "./VerticalMatchupCell";
import GoalieMatchupCell from "./GoalieMatchupCell";
import { useGoaliePresentation } from "./contexts/GameGridContext";
import Toggle from "./Toggle";
import { ScoreButton } from "./WeekScore";
import { compareWeekScores, rankWeekScores, type GridScore } from "./utils/scheduleSummary";
import { getDayStr } from "./utils/date-func";
import { LoadingCell, LoadingRows } from "./LoadingCells";
import { calcTotalGP, calcTotalOffNights } from "./TotalGamesPerDayRow";

type TransposedGridProps = {
  partialSchedule?: React.ReactNode;
  scheduleReady?: boolean;
  scheduleLoading?: boolean;
  sortedTeams: Array<{
    teamId: number;
    totalGamesPlayed: number;
    totalOffNights: number;
    weekScore: number;
    gridScore?: GridScore;
    // Each day key holds game data or undefined.
    [day: string]: any;
  }>;
  games: number[];
  excludedDays: EXTENDED_DAY_ABBREVIATION[];
  setExcludedDays: React.Dispatch<React.SetStateAction<EXTENDED_DAY_ABBREVIATION[]>>;
  extended: boolean;
  currentDayIndex?: number;
  start: string;
  mode: "7-Day" | "10-Day-Forecast";
  expandedTeamIds?: ReadonlySet<number>;
  onToggleTeam?: (teamId: number) => void;
  renderTeamDetails?: (teamId: number) => React.ReactNode;
};

export default function TransposedGrid({
  partialSchedule,
  scheduleReady = true,
  scheduleLoading = false,
  sortedTeams,
  games,
  excludedDays,
  setExcludedDays,
  extended,
  start,
  currentDayIndex,
  expandedTeamIds = new Set<number>(),
  onToggleTeam,
  renderTeamDetails,
}: TransposedGridProps) {
  const daysToRender = extended ? EXTENDED_DAYS : DAYS;
  const teamsMap = useTeamsMap();
  const goalieView = useGoaliePresentation().requested;
  const triggerRefs = useRef(new Map<number, HTMLButtonElement>());

  const [teamSortKey, setTeamSortKey] = useState<
    "alphabetical" | "totalGamesPlayed" | "totalOffNights" | "weekScore"
  >("alphabetical");

  const [scoreAscending, setScoreAscending] = useState(false);
  const [hoveredColumn, setHoveredColumn] = useState<number | null>(null);

  // Sort teams based on the selected sort key.
  const sortedTeamColumns = React.useMemo(() => {
    if (teamSortKey === "weekScore") {
      return [...sortedTeams].sort((a, b) => compareWeekScores(a.weekScore, b.weekScore, scoreAscending)
        || (teamsMap[a.teamId]?.name ?? "").localeCompare(teamsMap[b.teamId]?.name ?? "") || a.teamId - b.teamId);
    }
    if (teamSortKey === "alphabetical") {
      return [...sortedTeams].sort((a, b) => {
        const nameA = teamsMap[a.teamId]?.name || "";
        const nameB = teamsMap[b.teamId]?.name || "";
        return nameA.localeCompare(nameB);
      });
    } else {
      return [...sortedTeams].sort((a, b) => b[teamSortKey] - a[teamSortKey]);
    }
  }, [sortedTeams, teamSortKey, teamsMap, scoreAscending]);

  const sortedDays = daysToRender;

  const toggleDay = (day: EXTENDED_DAY_ABBREVIATION) => {
    setExcludedDays((prev) => {
      const newSet = new Set(prev);
      newSet.has(day) ? newSet.delete(day) : newSet.add(day);
      return Array.from(newSet);
    });
  };

  const scoreRankings = React.useMemo(() => rankWeekScores(sortedTeams), [sortedTeams]);

  function getDailyTotalCellClass(numGames: number): string {
    return numGames <= 8 ? styles.greenBorder : styles.redBorder;
  }

  const totalWeekGames = calcTotalGP(games, excludedDays, daysToRender);
  const offDayCount = calcTotalOffNights(games, excludedDays, daysToRender);

  function getColorMapping(values: number[]): Record<number, string> {
    const unique = Array.from(new Set(values)).sort((a, b) => b - a);
    const mapping: Record<number, string> = {};
    if (unique.length === 1) {
      mapping[unique[0]] = "green";
    } else if (unique.length === 2) {
      mapping[unique[0]] = "green";
      mapping[unique[1]] = "red";
    } else if (unique.length === 3) {
      mapping[unique[0]] = "green";
      mapping[unique[1]] = "orange";
      mapping[unique[2]] = "red";
    } else if (unique.length === 4) {
      mapping[unique[0]] = "green";
      mapping[unique[1]] = "yellow";
      mapping[unique[2]] = "orange";
      mapping[unique[3]] = "red";
    } else {
      mapping[unique[0]] = "green";
      mapping[unique[unique.length - 1]] = "red";
      for (let i = 1; i < unique.length - 1; i++) {
        mapping[unique[i]] = "orange";
      }
    }
    return mapping;
  }

  const totalGPValues = sortedTeamColumns.map((team) => team.totalGamesPlayed);
  const totalOffValues = sortedTeamColumns.map((team) => team.totalOffNights);
  const totalGPColorMapping = getColorMapping(totalGPValues);
  const totalOffColorMapping = getColorMapping(totalOffValues);

  // For game-day cells, apply alternating backgrounds and, if ranked in top/bottom 10, use tinted versions.
  const getTeamCellClass = (teamId: number, index: number) => {
    let baseClass = "";
    const rank = scoreRankings.get(teamId);
    if (rank !== undefined) {
      if (rank <= 10) {
        baseClass =
          index % 2 === 0
            ? styles.altColumnGreenEven
            : styles.altColumnGreenOdd;
      } else if (rank > scoreRankings.size - 10) {
        baseClass =
          index % 2 === 0 ? styles.altColumnRedEven : styles.altColumnRedOdd;
      } else {
        baseClass = index % 2 === 0 ? styles.altColumn : styles.altColumnHover;
      }
    } else {
      baseClass = index % 2 === 0 ? styles.altColumn : styles.altColumnHover;
    }
    // Append hover class if this column is hovered.
    return hoveredColumn === index
      ? `${baseClass} ${styles.columnHovered}`
      : baseClass;
  };

  // For totals row cells, we use just the base alternating colors (no top/bottom tint).
  const getTotalsCellClass = (index: number) => {
    const baseClass =
      index % 2 === 0 ? styles.altColumn : styles.altColumnHover;
    return hoveredColumn === index
      ? `${baseClass} ${styles.columnHovered}`
      : baseClass;
  };

  if (!scheduleReady && partialSchedule) return <>{partialSchedule}</>;

  return (
    <div className={styles.gridWrapper}>
      <div className={styles.tableScroller} tabIndex={goalieView ? 0 : undefined}
        role={goalieView ? "region" : undefined} aria-label={goalieView ? "Transposed goalie schedule, horizontally scrollable" : undefined}>
      <table className={`${styles.transposedGrid} ${goalieView ? styles.goalieGrid : ""}`} aria-busy={scheduleLoading}
        style={goalieView ? { minWidth: ((scheduleReady ? sortedTeamColumns.length : 32) + 2) * 80 } : undefined}>
        <thead>
          <tr>
            <th className={styles.dayHeader}>
              <div className={styles.cellContent}>Day / Date</div>
            </th>
            <th>
              <div className={styles.cellContent}>Total GP</div>
            </th>
            {!scheduleReady ? Array.from({ length: 32 }, (_, index) => <th key={index} aria-hidden="true">{scheduleLoading ? <LoadingCell shape="team" /> : "—"}</th>) : sortedTeamColumns.map((team, index) => {
              const teamData = teamsMap[team.teamId];
              return (
                <th
                  key={team.teamId}
                  className={getTeamCellClass(team.teamId, index)}
                  onMouseEnter={() => setHoveredColumn(index)}
                  onMouseLeave={() => setHoveredColumn(null)}
                >
                  <div className={styles.cellContent}>
                    {teamData && onToggleTeam ? (
                      <div className={styles.teamHeaderIdentity}>
                        <button type="button"
                          id={`game-grid-transposed-trigger-${team.teamId}`}
                          ref={(element) => { if (element) triggerRefs.current.set(team.teamId, element); else triggerRefs.current.delete(team.teamId); }}
                          className={detailStyles.teamDisclosure}
                          aria-label={`${expandedTeamIds.has(team.teamId) ? "Hide" : "Show"} ${teamData.name} upcoming category forecasts`}
                          aria-expanded={expandedTeamIds.has(team.teamId)}
                          aria-controls={`game-grid-team-details-${team.teamId}`}
                          onClick={() => onToggleTeam(team.teamId)}>
                          <Image src={teamData.logo} alt="" width={30} height={30} objectFit="contain" />
                          <span aria-hidden="true">{expandedTeamIds.has(team.teamId) ? "−" : "+"}</span>
                        </button>
                        <Link href={`/stats/team/${teamData.abbreviation}`}
                          aria-label={`Open ${teamData.name} Team HQ`}
                          className={detailStyles.teamHqLink}>Team HQ</Link>
                      </div>
                    ) : teamData ? (
                      <Image
                        src={teamData.logo}
                        alt={teamData.name}
                        width={30}
                        height={30}
                        objectFit="contain"
                      />
                    ) : (
                      "Team " + team.teamId
                    )}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {!scheduleReady ? <LoadingRows columns={34} rows={daysToRender.length + 3} teamColumn={-1} rowHeight={40} waiting={scheduleLoading} /> : <>
          {sortedDays.map((day, dayIndex) => {
            const date = addDays(parseISO(start), dayIndex);
            const cellDate = format(date, "M/d");
            const dayLabel = getDayStr(parseISO(start), date).replace(/^n/, "NEXT ");
            const isDisabled = excludedDays.includes(day as EXTENDED_DAY_ABBREVIATION);
            return (
              <tr key={day} data-current-day={dayIndex === currentDayIndex || undefined} className={isDisabled ? styles.disabledRow : ""}>
                <th aria-current={dayIndex === currentDayIndex ? "date" : undefined} className={styles.dayHeader}>
                  <div className={styles.cellContent}>
                    {dayLabel} {cellDate}
                    <Toggle
                      checked={!isDisabled}
                      aria-label={`Include ${dayLabel} games`}
                      onChange={() => toggleDay(day as EXTENDED_DAY_ABBREVIATION)}
                    />
                  </div>
                </th>
                <td className={getDailyTotalCellClass(games[dayIndex] || 0)}>
                  <div className={styles.cellContent}>
                    {games[dayIndex] !== undefined ? games[dayIndex] : "-"}
                  </div>
                </td>
                {sortedTeamColumns.map((team, colIndex) => (
                  <td
                    key={team.teamId}
                    className={getTeamCellClass(team.teamId, colIndex)}
                    onMouseEnter={() => setHoveredColumn(colIndex)}
                    onMouseLeave={() => setHoveredColumn(null)}
                  >
                    <div className={styles.cellContent}>
                      {team[day] ? (
                        <GoalieMatchupCell game={team[day]} teamId={team.teamId} excluded={isDisabled} fallback={<VerticalMatchupCell
                          gameData={team[day]}
                          teamId={team.teamId}
                        />} />
                      ) : (
                        "-"
                      )}
                    </div>
                  </td>
                ))}
              </tr>
            );
          })}
          <tr className="totalsRow">
            <th
              className={styles.dayHeader}
              onClick={() => setTeamSortKey("totalGamesPlayed")}
              style={{ cursor: "pointer" }}
            >
              <div className={styles.cellContent}>Total GP</div>
            </th>
            <td className={getDailyTotalCellClass(totalWeekGames)}>
              <div className={styles.cellContent}>{totalWeekGames}</div>
            </td>
            {sortedTeamColumns.map((team, colIndex) => (
              <td
                key={team.teamId}
                className={`${getTotalsCellClass(colIndex)} ${
                  styles[`${totalGPColorMapping[team.totalGamesPlayed]}Border`]
                }`}
                onMouseEnter={() => setHoveredColumn(colIndex)}
                onMouseLeave={() => setHoveredColumn(null)}
              >
                <div className={styles.cellContent}>
                  {team.totalGamesPlayed}
                </div>
              </td>
            ))}
          </tr>
          <tr className="totalsRow">
            <th
              className={styles.dayHeader} // sticky for Off
              onClick={() => setTeamSortKey("totalOffNights")}
              style={{ cursor: "pointer" }}
            >
              <div className={styles.cellContent}>Off</div>
            </th>
            <td className={getDailyTotalCellClass(offDayCount)}>
              <div className={styles.cellContent}>{offDayCount}</div>
            </td>
            {sortedTeamColumns.map((team, colIndex) => (
              <td
                key={team.teamId}
                className={`${getTotalsCellClass(colIndex)} ${
                  styles[`${totalOffColorMapping[team.totalOffNights]}Border`]
                }`}
                onMouseEnter={() => setHoveredColumn(colIndex)}
                onMouseLeave={() => setHoveredColumn(null)}
              >
                <div className={styles.cellContent}>{team.totalOffNights}</div>
              </td>
            ))}
          </tr>

          <tr className="totalsRow">
            <th
              className={styles.dayHeader} // sticky for Score
              aria-sort={teamSortKey === "weekScore" ? scoreAscending ? "ascending" : "descending" : undefined}
            >
              <button type="button" className={styles.cellContent}
                aria-label={`Sort by week score ${teamSortKey === "weekScore" && !scoreAscending ? "ascending" : "descending"}`}
                onClick={() => { setScoreAscending(teamSortKey === "weekScore" && !scoreAscending); setTeamSortKey("weekScore"); }}>
                Score
              </button>
            </th>
            <td className={getDailyTotalCellClass(0)}>
              <div className={styles.cellContent}>-</div>
            </td>
            {sortedTeamColumns.map((team) => (
              <td
                key={team.teamId}
                data-rank={scoreRankings.get(team.teamId)}
                className={
                  team.weekScore !== -100
                    ? `${gridStyles.transposedScore} ${styles[`rank-color-${scoreRankings.get(team.teamId)}`]}`
                    : ""
                }
              >
                <div className={styles.cellContent}>
                  {team.gridScore ? <ScoreButton score={team.gridScore}
                    team={teamsMap[team.teamId]?.name ?? String(team.teamId)} rank={scoreRankings.get(team.teamId)} />
                    : team.weekScore === -100 ? "-" : team.weekScore.toFixed(1)}
                </div>
              </td>
            ))}
          </tr>
          </>}
        </tbody>
      </table>
      </div>
      {renderTeamDetails && sortedTeamColumns.filter((team) => expandedTeamIds.has(team.teamId)).map((team) => (
        <div key={team.teamId} id={`game-grid-team-details-${team.teamId}`} className={styles.teamDetailPanel}>
          <div className={detailStyles.detailControls}>
            <button type="button" className={detailStyles.closeButton}
              aria-label={`Close ${teamsMap[team.teamId]?.name ?? `Team ${team.teamId}`} game previews`}
              onClick={() => { triggerRefs.current.get(team.teamId)?.focus(); onToggleTeam?.(team.teamId); }}>
              Close preview
            </button>
          </div>
          {renderTeamDetails(team.teamId)}
        </div>
      ))}
    </div>
  );
}
