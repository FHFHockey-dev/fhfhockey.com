// web/components/GoaliePage/GoalieTable.tsx

import React, { FC } from "react";
import { showFocusedHeading } from "./showFocusedHeading";
import styles from "styles/Goalies.module.scss";
import type {
  NumericGoalieStatKey,
  StatColumn,
  GoalieBaseStats, // Represents a single game/week stat line
  GoalieAverages, // Represents averages for the displayed data
  Ranking
} from "components/GoaliePage/goalieTypes";
// Import shared statMap
import { statMap } from "./goalieCalculations"; // Adjust path if needed
import type { SortConfig } from "components/GoaliePage/goalieTypes";

// Type for the data rows this table displays (can be ranked games or ranked weeks)
type DisplayGoalie = GoalieBaseStats & {
  playerId: number;
  goalieFullName: string;
  team?: string;
  percentage?: number | null; // Optional: Comparison percentage; null = unclassified week
  ranking?: Ranking | null; // Optional: Ranking string ('Elite', etc.); null = unclassified week
  // Add gameDate if displaying games
  gameDate?: Date | string;
  // Add derived stats if calculated upstream
  savesPer60?: number;
  shotsAgainstPer60?: number;
};

interface Props {
  goalies: DisplayGoalie[]; // Receives sorted goalies
  averages: GoalieAverages;
  selectedStats: NumericGoalieStatKey[];
  statColumns: StatColumn[];
  // setView: React.Dispatch<React.SetStateAction<"leaderboard" | "week">>; // Keep if needed
  startDate: string;
  endDate: string;
  isSingleWeek: boolean;
  onBackToLeaderboard?: () => void;
  showBackButton?: boolean;
  tableTitle?: string;
  averagesLabel?: string;
  // *** NEW: Add sort props ***
  requestSort: (key: keyof DisplayGoalie) => void;
  sortConfig: SortConfig<DisplayGoalie>;
}

const GoalieTable: FC<Props> = ({
  goalies,
  averages,
  selectedStats,
  statColumns,
  // setView,
  startDate,
  endDate,
  isSingleWeek,
  onBackToLeaderboard,
  showBackButton = true,
  tableTitle,
  averagesLabel,
  // *** Destructure sort props ***
  requestSort,
  sortConfig
}) => {
  // Helper to determine CSS class based on comparison percentage (if available)
  const getPercentageClass = (percentage: number | null | undefined): string => {
    // ... (keep existing logic)
    const p = percentage ?? 0;
    if (p >= 75) return styles.percentHigh;
    if (p >= 50) return styles.percentMedium;
    return styles.percentLow;
  };

  // Helper to determine CSS class for stat cells based on comparison to average
  const getStatComparisonClass = (
    goalieValue: number | undefined | string,
    avgValueStr: string | undefined,
    statKey: NumericGoalieStatKey,
    isStatSelected: boolean
  ): string => {
    // Don't highlight if stat not selected or data missing/invalid
    if (
      !isStatSelected ||
      goalieValue === undefined ||
      goalieValue === null ||
      avgValueStr === undefined
    ) {
      return "";
    }

    const numericGoalieValue =
      typeof goalieValue === "string" ? parseFloat(goalieValue) : goalieValue;
    const avgValue = parseFloat(avgValueStr);

    if (isNaN(numericGoalieValue) || isNaN(avgValue)) {
      return ""; // Cannot compare
    }

    // Use imported statMap
    const comparisonType = statMap[statKey];
    if (!comparisonType) return ""; // Stat not in map?

    // Apply classes based on comparison
    if (comparisonType === "larger" && numericGoalieValue >= avgValue)
      return styles.better;
    if (comparisonType === "smaller" && numericGoalieValue <= avgValue)
      return styles.better;

    return styles.worse;
  };

  // Helper to format stat values for display
  const formatStatValue = (
    value: any,
    statKey: NumericGoalieStatKey
  ): string | number => {
    if (value === null || value === undefined || value === "") return "N/A";

    if (typeof value === "number") {
      if (statKey === "savePct") return value.toFixed(3);
      if (
        statKey === "goalsAgainstAverage" ||
        statKey === "savesPer60" ||
        statKey === "shotsAgainstPer60"
      )
        return value.toFixed(2);
      if (Number.isInteger(value)) return value; // Display integers directly
      // Default for other numbers (e.g., TOI if it had decimals)
      return value.toFixed(1);
    }
    // If it's already a string or something else, return as is
    return String(value);
  };

  // *** NEW: Helper function for sort indicators ***
  const getSortIndicator = (key: keyof DisplayGoalie): string => {
    if (!sortConfig || sortConfig.key !== key) return ""; // Check if sortConfig exists
    return sortConfig.direction === "ascending" ? " ▲" : " ▼";
  };
  const getAriaSort = (key: keyof DisplayGoalie) =>
    sortConfig?.key === key ? sortConfig.direction : undefined;

  return (
    <>
      {/* Conditionally show Back button */}
      {/* CHANGE className for the button */}
      {showBackButton &&
        isSingleWeek &&
        onBackToLeaderboard && ( // Check if handler exists
          <button
            className={styles.backButton} // Use the new button class
            onClick={onBackToLeaderboard}
          >
            Back to Leaderboard
          </button>
        )}

      {/* Use standard h2, remove specific class */}
      {/* Removed className={styles.tableHeader} */}
      <h2>
        {tableTitle ??
          (isSingleWeek
            ? "Weekly Game Stats"
            : "Goalie Leaderboard Details")}{" "}
        from {startDate} to {endDate}
      </h2>

      <div className={styles.phoneTableScroll} onFocus={showFocusedHeading}>
      {/* CHANGE table class name */}
      <table className={styles.dataTable}>
        <thead>
          {/* Averages Row - uses .averageHeader, .averageCell which should exist */}
          <tr>
            <td colSpan={isSingleWeek ? 2 : 2} className={styles.averageHeader}>
              {averagesLabel ??
                (isSingleWeek ? "Weekly Game Averages:" : "Range Averages:")}
            </td>
            {statColumns.map((statCol) => (
              <td key={`avg-${statCol.value}`} className={styles.averageCell}>
                {averages[statCol.value] ?? "N/A"}
              </td>
            ))}
            {/* Spacers for optional columns */}
            {goalies[0]?.percentage !== undefined && (
              <td className={styles.averageHeader}></td>
            )}
            {goalies[0]?.ranking !== undefined && (
              <td className={styles.averageHeader}></td>
            )}
          </tr>
          {/* Header Row */}
          <tr>
            <th
              className={`${styles.sortableHeader} ${isSingleWeek ? "" : styles.nameColumn}`}
              aria-sort={getAriaSort(
                isSingleWeek ? "gameDate" : "goalieFullName"
              )}
            >
              <button
                className={styles.sortButton}
                type="button"
                onClick={() =>
                  requestSort(isSingleWeek ? "gameDate" : "goalieFullName")
                }
              >
                {isSingleWeek ? "Date" : "Name"}
                {getSortIndicator(isSingleWeek ? "gameDate" : "goalieFullName")}
              </button>
            </th>
            <th
              className={`${styles.sortableHeader} ${isSingleWeek ? styles.nameColumn : ""}`}
              aria-sort={getAriaSort(
                isSingleWeek ? "goalieFullName" : "team"
              )}
            >
              <button
                className={styles.sortButton}
                type="button"
                onClick={() =>
                  requestSort(isSingleWeek ? "goalieFullName" : "team")
                }
              >
                {isSingleWeek ? "Goalie" : "Team"}
                {getSortIndicator(isSingleWeek ? "goalieFullName" : "team")}
              </button>
            </th>
            {statColumns.map((stat) => (
              // Use value for key, label for display
              <th
                key={`th-${stat.value}`}
                className={styles.sortableHeader}
                aria-sort={getAriaSort(stat.value)}
              >
                <button
                  className={styles.sortButton}
                  type="button"
                  onClick={() => requestSort(stat.value)}
                >
                  {stat.label}
                  {getSortIndicator(stat.value)}
                </button>
              </th>
            ))}
            {/* Conditionally show Percentage/Ranking headers (add sorting if needed) */}
            {goalies[0]?.percentage !== undefined && (
              <th
                className={styles.sortableHeader}
                aria-sort={getAriaSort("percentage")}
              >
                <button
                  className={styles.sortButton}
                  type="button"
                  onClick={() => requestSort("percentage")}
                >
                  % vs Starter AVG
                  {getSortIndicator("percentage")}
                </button>
              </th>
            )}
            {goalies[0]?.ranking !== undefined && <th>Rank</th>}
          </tr>
        </thead>
        <tbody>
          {goalies.map(
            (
              goalie,
              index // Use index for key if gameDate+playerId isn't unique enough
            ) => (
              <tr
                key={`${goalie.playerId}-${
                  isSingleWeek ? goalie.gameDate?.toString() : ""
                }-${index}`}
              >
                <td className={isSingleWeek ? undefined : styles.nameColumn}>
                  {isSingleWeek
                    ? goalie.gameDate
                      ? new Date(goalie.gameDate).toLocaleDateString()
                      : "N/A"
                    : (goalie.goalieFullName ?? "N/A")}
                </td>
                <td className={isSingleWeek ? styles.nameColumn : undefined}>
                  {isSingleWeek
                    ? (goalie.goalieFullName ?? "N/A")
                    : (goalie.team ?? "N/A")}
                </td>
                {/* Map through defined stat columns to render cells */}
                {statColumns.map((statCol) => {
                  // Access the stat value dynamically using the key
                  const goalieStatValue =
                    goalie[statCol.value as keyof DisplayGoalie];
                  const isSelected = selectedStats.includes(statCol.value);

                  // Get comparison class
                  const cellClass = getStatComparisonClass(
                    goalieStatValue as number | string | undefined,
                    averages[statCol.value],
                    statCol.value,
                    isSelected
                  );
                  const combinedClassName = `${cellClass}`; // Add base td class if needed

                  return (
                    <td
                      key={`${goalie.playerId}-${statCol.value}-${index}`}
                      className={combinedClassName || undefined} // Apply class only if not empty
                    >
                      {formatStatValue(goalieStatValue, statCol.value)}
                    </td>
                  );
                })}
                {/* Optional Percentage/Ranking cells */}
                {goalie.percentage !== undefined && (
                  <td className={getPercentageClass(goalie.percentage)}>
                    {goalie.percentage != null
                      ? `${goalie.percentage.toFixed(1)}%`
                      : "Unclassified"}
                  </td>
                )}
                {goalie.ranking !== undefined && (
                  <td>{goalie.ranking ?? "Unclassified"}</td>
                )}
              </tr>
            )
          )}
        </tbody>
      </table>
      </div>
    </>
  );
};

export default GoalieTable;
