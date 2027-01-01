// components/WiGO/PerGameStatsTable.tsx
import React, { useMemo } from "react";
import useWigoPlayerTotals from "hooks/useWigoPlayerTotals";
import {
  SkaterTotalsData
} from "utils/fetchWigoPlayerStats";
import { formatWigoStatValue, formatWigoPerGameValue, type WigoStatLabel } from "./statMetadata";
import { formatSeasonRange } from "./tableUtils";
import WigoHelp from "./WigoHelp";
import { WIGO_ERROR_MESSAGES } from "./errorMessages";
import styles from "./PerGameStatsTable.module.scss";
import { useSeasonPendingMessage } from "hooks/useCurrentSeason";

type NumericSkaterTotalsKeys = {
  [K in keyof SkaterTotalsData]: SkaterTotalsData[K] extends number | null
    ? K
    : never;
}[keyof SkaterTotalsData];

interface PerGameStatsTableProps {
  playerId: number | null | undefined;
  seasonId?: number | null;
  desktop?: boolean;
}

// Interface for the calculated data rows
interface CalculatedStatRow {
  stat: string; // GP, G, A, PTS, SOG, PPP, HIT, BLK, PIM
  perGame: string;
  per84: string;
}

const PerGameStatsTable: React.FC<PerGameStatsTableProps> = ({
  playerId,
  seasonId,
  desktop = false
}) => {
  const {
    data: totalsData,
    isLoading,
    error
  } = useWigoPlayerTotals(playerId, seasonId);

  const seasonPending = useSeasonPendingMessage();
  const statRows = useMemo(() => {
    if (!totalsData?.games_played || totalsData.games_played <= 0) {
      return [];
    }

    const gp = totalsData.games_played;
    const statsToCalculate: Array<{
      key: NumericSkaterTotalsKeys;
      name: string;
      metric: WigoStatLabel;
    }> = [
      { key: "goals", name: "G", metric: "Goals" },
      { key: "assists", name: "A", metric: "Assists" },
      { key: "points", name: "PTS", metric: "Points" },
      { key: "shots", name: "SOG", metric: "SOG" },
      { key: "shooting_percentage", name: "S%", metric: "S%" },
      { key: "pp_points", name: "PPP", metric: "PPP" },
      { key: "hits", name: "HIT", metric: "HIT" },
      { key: "blocked_shots", name: "BLK", metric: "BLK" },
      { key: "penalty_minutes", name: "PIM", metric: "PIM" }
    ];

    const rows = statsToCalculate.map(({ key, name, metric }) => {
      const totalValue = totalsData[key] ?? null;

      if (key === "shooting_percentage") {
        const shootingPercentage = totalsData.goals != null && totalsData.shots != null && totalsData.shots > 0
          ? 100 * totalsData.goals / totalsData.shots
          : null;
        return {
          stat: name,
          perGame: formatWigoStatValue(metric, shootingPercentage),
          per84: "-"
        };
      }

      const perGameValue = totalValue == null ? null : totalValue / gp;
      const per84Value = perGameValue == null ? null : perGameValue * 84;

      return {
        stat: name,
        perGame: formatWigoPerGameValue(metric, perGameValue),
        per84: formatWigoStatValue(metric, per84Value)
      };
    });

    rows.unshift({
      stat: "GP",
      perGame: formatWigoStatValue("GP", gp),
      per84: "-"
    });

    return rows;
  }, [totalsData]);

  const errorMessage = useMemo(() => {
    if (!playerId) {
      return null;
    }

    if (error) {
      return WIGO_ERROR_MESSAGES.stats;
    }

    if (!isLoading && totalsData && (totalsData.games_played ?? 0) <= 0) {
      return "Player has 0 games played.";
    }

    if (!isLoading && !totalsData) {
      return "No stats data found for this player.";
    }

    return null;
  }, [error, isLoading, playerId, totalsData]);

  const productionSnapshot = useMemo(() => {
    if (!totalsData?.games_played) return [];

    const gp = totalsData.games_played;
    return [
      { label: "Points", value: totalsData.points, perGame: totalsData.points == null ? null : totalsData.points / gp },
      { label: "Goals", value: totalsData.goals, perGame: totalsData.goals == null ? null : totalsData.goals / gp },
      { label: "Assists", value: totalsData.assists, perGame: totalsData.assists == null ? null : totalsData.assists / gp },
      { label: "SOG", value: totalsData.shots, perGame: totalsData.shots == null ? null : totalsData.shots / gp }
    ];
  }, [totalsData]);

  const status = !playerId ? "Select a player" : !seasonId ? seasonPending : isLoading ? "Loading Stats..." : errorMessage;
  // The selected totals source supplies a season, but no update date or freshness marker.
  // Do not substitute a chart game date or the time this request was loaded.
  const requestedSeason = seasonId ? formatSeasonRange(seasonId) : null;
  const reportedSeason = totalsData?.season ? formatSeasonRange(totalsData.season) : null;
  const productionSeason = totalsData && requestedSeason && reportedSeason !== requestedSeason
    ? `Requested ${requestedSeason} · ${reportedSeason ? `Showing ${reportedSeason}` : "Source season unknown"}`
    : reportedSeason || requestedSeason || "Season unavailable";
  const visibleRows = statRows.length ? statRows : ["GP", "G", "A", "PTS", "SOG", "S%", "PPP", "HIT", "BLK", "PIM"].map(stat => ({ stat, perGame: "-", per84: "-" }));
  return (
    <div className={`${styles.perGameTableContainer} ${desktop ? styles.desktopSummary : ""}`}>
      <section className={styles.productionSnapshot} data-coverage="C04">
        <h3>Season production <span>{productionSeason}</span></h3>
        {totalsData && <p className={styles.summaryStatus}>Data date unknown; freshness unknown.</p>}
        {status ? <p className={styles.summaryStatus} role="status">{status}</p> : <div className={styles.productionGrid}>
          {productionSnapshot.map(stat => <div key={stat.label} className={styles.productionStat}>
            <span>{stat.label}</span><strong>{formatWigoStatValue(stat.label, stat.value)}</strong><small>{formatWigoPerGameValue(stat.label, stat.perGame)} / GP</small>
          </div>)}
        </div>}
      </section>
      <section className={styles.projectionTableSection} data-coverage="C05">
        <div className={styles.paceTitle}>
          <h3>Per-game / 84-game pace</h3>
          <WigoHelp label="How pace is calculated"><p>Observed counting rate × 84, rounded to a whole count. Constant-rate pace, not a remaining-game, availability or health prediction.</p></WigoHelp>
        </div>
        {/* The one-page dashboard shows the ten rows as two five-row halves side by side. */}
        <div className={styles.paceTables}>
          {(desktop ? [visibleRows.slice(0, 5), visibleRows.slice(5)] : [visibleRows]).map(rows => <table key={rows[0]?.stat} className={styles.verticalStatsTable}>
            <thead><tr><th className={styles.metricHeader}>Metric</th><th className={styles.valueHeader}>Per/GP</th><th className={styles.valueHeader}>Pace/84</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.stat}><th scope="row" className={styles.metricCell}>{row.stat}</th><td className={styles.valueCell}>{row.perGame}</td><td className={styles.valueCell}>{row.per84}</td></tr>)}</tbody>
          </table>)}
        </div>
      </section>
    </div>
  );
};

export default PerGameStatsTable;
