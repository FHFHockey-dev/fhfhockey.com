import type {
  OpportunitySignal,
  TrendingMetricSummary,
  TrendingResponse,
  TrendingRow,
} from "lib/rankings/trending";
import {
  formatDeploymentLabel,
  formatToiClock,
} from "lib/rankings/rankingFormatters";

import ScrollRegion from "./ScrollRegion";

import styles from "styles/Rankings.module.scss";

type TrendingPanelProps = {
  payload: TrendingResponse | null;
  isLoading: boolean;
  errorMessage?: string;
};

function formatDelta(value: number | null, suffix = "") {
  if (value == null || !Number.isFinite(value)) return "-";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}${suffix}`;
}

function formatScore(value: number | null) {
  if (value == null || !Number.isFinite(value)) return "-";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}`;
}

function formatMetricValue(metric: TrendingMetricSummary, window: "last5" | "last20") {
  return metric[window]?.formattedValue ?? "-";
}

function primaryMetric(row: TrendingRow) {
  return row.metrics.find((metric) => metric.metricKey === row.primaryMetricKey) ??
    row.metrics[0] ??
    null;
}

// Green for gains, red for losses, muted when there is no value yet.
function deltaClass(value: number | null) {
  if (value == null) return styles.deltaNone;
  return value >= 0 ? styles.deltaPositive : styles.deltaNegative;
}

const FALLING_SIGNALS = new Set<OpportunitySignal["type"]>([
  "usage_drop",
  "goalie_starter_share_falling",
  "pp2_to_pp1_threat",
]);

function peerCountKnown(metric: TrendingMetricSummary, window: "last5" | "last20") {
  const count = metric[window]?.qualifiedPeerCount;
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
}

function enoughPeers(metric: TrendingMetricSummary) {
  return (["last5", "last20"] as const).every(window =>
    peerCountKnown(metric, window) && metric[window]!.qualifiedPeerCount! >= 5);
}

function opportunityEvidence(row: TrendingRow, signal: OpportunitySignal, skater: boolean) {
  if (!skater || signal.type !== "shot_volume_spike") return signal.evidence;
  const shot = row.metrics.find(metric => metric.metricKey === "shot_attempts_per_60") ??
    row.metrics.find(metric => metric.metricKey === "sog_per_60");
  // Cached pre-peer-count payloads may still contain the old numerical
  // evidence. Do not show that text or its hover before we know the counts.
  return shot && peerCountKnown(shot, "last5") && peerCountKnown(shot, "last20") ? signal.evidence : "–";
}

function Row({ row, skater }: { row: TrendingRow; skater: boolean }) {
  const primary = primaryMetric(row);
  const primaryHidden = skater && (!primary || !enoughPeers(primary));
  const noEligibleScore = skater && !row.metrics.some(metric =>
    enoughPeers(metric) && metric.deltaLast5VsLast20 != null && Number.isFinite(metric.deltaLast5VsLast20));
  const mixedScore = skater && !noEligibleScore && row.metrics.some(metric =>
    metric.deltaLast5VsLast20 != null && Number.isFinite(metric.deltaLast5VsLast20) && !enoughPeers(metric));
  const supportingMetrics = row.metrics
    .filter((metric) => metric.metricKey !== row.primaryMetricKey)
    .slice(0, 3);

  return (
    <tr>
      <td className={styles.trendingPlayerCell}>
        <strong>{row.entity.name ?? `Player ${row.entity.id}`}</strong>
        <span>
          {row.entity.position ?? "-"} · {row.team.name ?? row.team.abbreviation ?? "Team unavailable"}
        </span>
      </td>
      <td>{row.team.abbreviation ?? "-"}</td>
      <td>{formatDeploymentLabel(row.deployment)}</td>
      <td>
        <strong className={deltaClass(noEligibleScore ? null : row.trendScore)}>
          {noEligibleScore ? "–" : formatScore(row.trendScore)}
        </strong>
        {mixedScore ? <small style={{display: "block"}}> includes small groups</small> : null}
      </td>
      <td>{primary?.label ?? row.primaryMetricKey}</td>
      <td>{primary ? formatMetricValue(primary, "last5") : "-"}</td>
      <td>{primary ? formatMetricValue(primary, "last20") : "-"}</td>
      <td>
        <strong className={deltaClass(primaryHidden ? null : row.primaryDeltaLast5VsLast20)}>
          {primaryHidden ? "–" : formatDelta(row.primaryDeltaLast5VsLast20, " pct")}
        </strong>
      </td>
      <td>{formatToiClock(row.toiTrend.last5Seconds)}</td>
      <td>{formatDelta(row.toiTrend.deltaLast5VsLast20Seconds, "s")}</td>
      <td>
        <div className={styles.opportunitySignals}>
          {row.opportunitySignals.length ? (
            row.opportunitySignals.slice(0, 3).map((signal) => (
              <span
                key={signal.type}
                className={`${styles.opportunitySignal} ${
                  FALLING_SIGNALS.has(signal.type) ? styles.opportunitySignalFalling : ""
                }`}
                title={opportunityEvidence(row, signal, skater)}
              >
                {signal.label}
                <span className={styles.opportunityEvidence}>{opportunityEvidence(row, signal, skater)}</span>
              </span>
            ))
          ) : (
            <span className={styles.opportunityEmpty}>-</span>
          )}
        </div>
      </td>
      <td>
        <div className={styles.trendingMiniMetrics}>
          {supportingMetrics.map((metric) => (
            <span key={metric.metricKey}>
              {metric.shortLabel}: {skater && !enoughPeers(metric) ? "–" : formatDelta(metric.deltaLast5VsLast20, " pct")}
            </span>
          ))}
        </div>
      </td>
    </tr>
  );
}

function StateBody({ message }: { message: string }) {
  return (
    <tbody>
      <tr>
        <td className={styles.tableStateCell} colSpan={12}>
          {message}
        </td>
      </tr>
    </tbody>
  );
}

export default function TrendingPanel({
  payload,
  isLoading,
  errorMessage,
}: TrendingPanelProps) {
  return (
    <section className={styles.trendingPanel} aria-label="Trending players">
      <div className={styles.panelHeading}>
        <div>
          <h2>Trending Players</h2>
          <p>
            Last 5 games against up to the last 20; the last 5 are part of them.
          </p>
        </div>
      </div>
      <ScrollRegion className={styles.tableWrap} label="Trending players table">
        <table className={styles.trendingTable}>
          <thead>
            <tr>
              <th scope="col">Player</th>
              <th scope="col">Team</th>
              <th scope="col">Deployment</th>
              <th scope="col">Trend</th>
              <th scope="col">Primary</th>
              <th scope="col">Last 5</th>
              <th scope="col">Last 20</th>
              <th scope="col">Delta</th>
              <th scope="col">TOI/G</th>
              <th scope="col">TOI Delta</th>
              <th scope="col">Opportunity</th>
              <th scope="col">Metric Deltas</th>
            </tr>
          </thead>
          {isLoading ? <StateBody message="Loading trends..." /> : null}
          {!isLoading && errorMessage ? (
            <StateBody message={errorMessage} />
          ) : null}
          {!isLoading && !errorMessage && payload && payload.rows.length === 0 ? (
            <StateBody message={payload.meta.message ?? "No trending rows matched these filters."} />
          ) : null}
          {!isLoading && !errorMessage && payload && payload.rows.length > 0 ? (
            <tbody>
              {payload.rows.map((row) => (
                <Row key={row.entity.id} row={row} skater={payload.request.entity === "skaters"} />
              ))}
            </tbody>
          ) : null}
        </table>
      </ScrollRegion>
      {payload?.meta.opportunitySignalContracts.length ? (
        <div className={styles.inlineNotice}>
          Opportunity contracts:{" "}
          {payload.meta.opportunitySignalContracts
            .filter((contract) => contract.sourceState === "source_pending")
            .map((contract) => contract.label)
            .join(", ") || "all configured signals live"}
        </div>
      ) : null}
    </section>
  );
}
