import { visitorSource } from "./visitorSource";
import SkaterRoleObservation from "./SkaterRoleObservation";
import type {
  PlayerMatrixMetricCell,
  PlayerMatrixResponse,
  PlayerMatrixRow,
} from "lib/rankings/playerMatrix";
import {
  formatDeploymentLabel,
  formatSkaterPercentile,
  skaterPeerCaution,
  formatSampleConfidence,
  formatSampleMinimums,
  formatToiClock,
} from "lib/rankings/rankingFormatters";
import {
  DEFENSE_RATING_CONTRACT,
  MCM_SCORE_CONTRACT,
  OFFENSE_RATING_CONTRACT,
  RESULTS_LUCK_INDEX_CONTRACT,
  SKATER_COMPOSITE_SOURCE_TABLE,
} from "lib/rankings/skaterCompositeMethodology";

import { getScoreTileTone } from "./matrixScoreFormatting";
import { snapshotMetricRanks, snapshotRankBasis, type SkaterRankContext } from "./skaterRankBasis";

import styles from "styles/Rankings.module.scss";

type SnapshotRankMode = "overall" | "deployment";

type PlayerSnapshotPanelProps = {
  payload: PlayerMatrixResponse | null;
  selectedPlayerId: number | null;
  snapshotRow?: PlayerMatrixRow | null;
  label?: string;
  rankMode?: SnapshotRankMode;
  rankContext?: SkaterRankContext;
};

const SNAPSHOT_METRICS = [
  "goals_per_60",
  "points_per_60",
  "ixg_per_60",
  "sog_per_60",
  "shot_attempts_per_60",
  "xga_per_60",
  "on_ice_xgf_percentage",
  "hits_per_60",
  "blocks_per_60",
] as const;

const PLAYER_PLACEHOLDER_SRC = "/pictures/player-placeholder.jpg";
const TEAM_LOGO_FALLBACK_SRC = "/teamLogos/FHFH.png";

function selectedRow(
  payload: PlayerMatrixResponse | null,
  selectedPlayerId: number | null,
  snapshotRow: PlayerMatrixRow | null | undefined,
) {
  if (
    snapshotRow &&
    (selectedPlayerId == null || snapshotRow.entity.id === selectedPlayerId)
  ) {
    return snapshotRow;
  }
  if (!payload) return null;
  if (selectedPlayerId != null) {
    return payload.rows.find((row) => row.entity.id === selectedPlayerId) ?? null;
  }
  return payload.rows[0] ?? null;
}

type SnapshotMetricCell = {
  cell: PlayerMatrixMetricCell;
} & ReturnType<typeof snapshotMetricRanks>;
type RankedSnapshotMetricCell = SnapshotMetricCell & {
  scope: NonNullable<SnapshotMetricCell["scope"]>;
};

function scopeLabel(mode: SnapshotRankMode) {
  return mode === "deployment" ? "deployment" : "overall";
}

function unavailablePercentile(mode: SnapshotRankMode) {
  return mode === "deployment" ? "Deployment percentile unavailable" : "Overall percentile unavailable";
}

function displayMode(mode: SnapshotRankMode) {
  return mode === "deployment" ? "Deployment" : "Overall";
}

function metricEntries(row: PlayerMatrixRow, rankMode: SnapshotRankMode, context?: SkaterRankContext): SnapshotMetricCell[] {
  return Object.values(row.metrics).map((cell) => ({ cell, ...snapshotMetricRanks(row, cell, rankMode, context) }));
}

function rankedMetricCells(
  entries: SnapshotMetricCell[],
): RankedSnapshotMetricCell[] {
  return entries.filter((entry): entry is RankedSnapshotMetricCell => entry.scope != null)
    .sort((a, b) => b.scope.percentile - a.scope.percentile);
}

function availableMetricCells(entries: SnapshotMetricCell[]) {
  return rankedMetricCells(entries).filter(entry => entry.scope.qualifiedPeerCount >= 5);
}

function topStrengths(entries: SnapshotMetricCell[]) {
  const cells = availableMetricCells(entries);
  const elite = cells.filter((entry) => entry.scope.percentile >= 80).slice(0, 4);
  return elite.length > 0 ? elite : cells.slice(0, 3);
}

function weakSpots(entries: SnapshotMetricCell[]) {
  return availableMetricCells(entries)
    .sort((a, b) => a.scope.percentile - b.scope.percentile)
    .filter((entry) => entry.scope.percentile <= 39)
    .slice(0, 4);
}

// These scores (and the unranked tier / optional luck index) are not
// ordinary statistic scopes. Their own cards disclose availability.
const SNAPSHOT_COMPOSITE_METRICS = new Set([
  "offense_rating", "defense_rating", "mcm_score", "beast_tier",
  "shoot_first_score", "pass_first_score", "play_driver_score", "results_luck_index",
]);

function missingScope(entries: SnapshotMetricCell[], displayedMetrics: SnapshotMetricCell[], mode: SnapshotRankMode) {
  const ordinary = entries.filter((entry) => !SNAPSHOT_COMPOSITE_METRICS.has(entry.cell.metricKey));
  const missing = ordinary.filter((entry) => entry.scope == null || entry.scope.qualifiedPeerCount < 5);
  const names = missing.slice(0, 3).map((entry) => entry.cell.shortLabel).join(", ");
  const detail = missing.length ? `No ${displayMode(mode)} value: ${names}${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}.` : "";
  const uncertain = missing.length * 2 > ordinary.length ||
    displayedMetrics.some((entry) => missing.includes(entry));
  return { missing: !entries.length || missing.length > 0, detail, uncertain, allOrdinaryMissing: ordinary.length > 0 && missing.length === ordinary.length };
}

function caveats(row: PlayerMatrixRow) {
  const notes = new Set<string>();
  if (row.sample.confidence === "low" || !row.sample.minimumSampleMet) {
    notes.add("Low sample: treat percentiles as directional.");
  }
  if (row.warnings.includes("small_peer_group")) {
    notes.add("Small peer group: rankings can move sharply with narrow filters.");
  }
  Object.values(row.metrics).forEach((cell) => {
    if (cell.availabilityState === "planned") {
      notes.add(`${cell.shortLabel}: planned metric is not live.`);
    }
    if (cell.availabilityState === "unavailable" && cell.availabilityReason) {
      notes.add(`${cell.shortLabel}: ${cell.availabilityReason}`);
    }
    if (cell.sourceQualityFlags.length > 0) {
      notes.add(`${cell.shortLabel}: source caveat applies.`);
    }
  });
  return Array.from(notes).slice(0, 5);
}

function profileSummary(entries: SnapshotMetricCell[], rankMode: SnapshotRankMode, gaps: ReturnType<typeof missingScope>) {
  const strengths = topStrengths(entries);
  const weak = weakSpots(entries);
  const detail = gaps.detail + (gaps.uncertain && !weak.length ? " Weak spots cannot be ruled out." : "");
  if (!strengths.length) {
    return detail || (gaps.missing ? `None of these stats have a ${displayMode(rankMode)} value.`
      : "No live strengths are available for this filter set.");
  }

  const leader = strengths[0];
  const describe = ({cell,scope}: RankedSnapshotMetricCell) => {
    const caution = skaterPeerCaution(scope.qualifiedPeerCount);
    return `${cell.fullLabel} (${formatSkaterPercentile(scope.percentile, scope.qualifiedPeerCount)} ${scopeLabel(rankMode)})${caution ? " · " + caution : ""}`;
  };
  const strengthText = describe(leader);
  if (!weak.length) {
    return gaps.missing
      ? `Best live signal is ${strengthText}.${detail ? " " + detail : ""}`
      : `Best live signal is ${strengthText}; no major weak spot appears in the visible metric set.`;
  }
  return `Best live signal is ${strengthText}; weakest visible area is ${describe(weak[0])}.${detail ? " " + detail : ""}`;
}

function sourceState(cell: PlayerMatrixMetricCell) {
  if (cell.availabilityState === "planned") return "planned";
  if (cell.availabilityState === "unavailable") return "source pending";
  if (cell.sourceQualityFlags.length > 0) return "source caveat";
  return "available";
}

function metricBullet(
  entry: RankedSnapshotMetricCell,
  mode: "strength" | "weakness",
  rankMode: SnapshotRankMode,
) {
  const { cell, scope } = entry;
  const rank =
    scope.rank == null
      ? "unranked"
      : `rank ${scope.rank} of ${scope.qualifiedPeerCount || "unknown"}`;
  const raw = cell.formattedValue == null ? "" : ` · value ${cell.formattedValue}`;
  const peer = scope.peerGroupKey ? ` · peer group ${scope.peerGroupKey}` : "";
  const sample = ` · ${formatSampleConfidence(cell.sampleConfidence)}`;
  const source = ` · source ${sourceState(cell)}`;
  const caution = skaterPeerCaution(scope.qualifiedPeerCount);
  const qualifier = cell.lowerIsBetter
    ? mode === "strength"
      ? "suppression"
      : "higher-against raw value"
    : mode === "strength"
      ? "production"
      : "lower peer output";
  return `${cell.fullLabel}: ${formatSkaterPercentile(scope.percentile, scope.qualifiedPeerCount)} ${scopeLabel(rankMode)} percentile, ${rank}${peer}${raw}${sample}${source} (${qualifier})${caution ? " · " + caution : ""}.`;
}

function MetricList({
  title,
  cells,
  emptyText,
  mode,
  rankMode,
}: {
  title: string;
  cells: RankedSnapshotMetricCell[];
  emptyText: string;
  mode: "strength" | "weakness";
  rankMode: SnapshotRankMode;
}) {
  return (
    <section className={styles.snapshotBullets}>
      <h3>{title}</h3>
      {cells.length > 0 ? (
        <ul>
          {cells.map((entry) => (
            <li key={entry.cell.metricKey}>
              {metricBullet(entry, mode, rankMode)}
            </li>
          ))}
        </ul>
      ) : (
        <p>{emptyText}</p>
      )}
    </section>
  );
}

function snapshotMetricCells(entries: SnapshotMetricCell[]): SnapshotMetricCell[] {
  const preferred = SNAPSHOT_METRICS.flatMap((metricKey) => {
    const entry = entries.find(({ cell }) => cell.metricKey === metricKey);
    return entry ? [entry] : [];
  });
  if (preferred.length > 0) return preferred;
  return [...rankedMetricCells(entries), ...entries.filter((entry) => !entry.scope)].slice(0, 8);
}

function cohortLabel(cohort: NonNullable<SnapshotMetricCell["cohort"]>) {
  return `${formatSkaterPercentile(cohort.percentile, cohort.qualifiedPeerCount)} among ${cohort.against}${skaterPeerCaution(cohort.qualifiedPeerCount) ? " · " + skaterPeerCaution(cohort.qualifiedPeerCount) : ""}`;
}

function statusLabel(value: number | string | null | undefined) {
  return value == null || value === "" ? "Source pending" : String(value);
}

function compositeCards(row: PlayerMatrixRow, fiveOnFive: boolean) {
  const source =
    row.composite == null
      ? "Source pending"
      : process.env.NODE_ENV === "development"
        ? `${SKATER_COMPOSITE_SOURCE_TABLE} · ${row.composite.methodologyVersion ?? "methodology pending"}`
        : visitorSource(SKATER_COMPOSITE_SOURCE_TABLE);
  const basis = row.composite?.peerGroupType === "all_skaters" ? "all skaters"
    : row.composite?.peerGroupType === "deployment" ? "skaters with similar on-ice roles"
    : row.composite?.peerGroupType === "position" ? "skaters in the same position group"
    : row.composite?.peerGroupType === "team" ? "skaters on the same team" : "an unverified comparison group";
  const snapshot = row.composite?.snapshotDate
    ? ` Snapshot ${row.composite.snapshotDate}.`
    : "";
  return [
    {
      title: "Offense Rating",
      metricKey: "offense_rating",
      value: row.composite?.offenseRating == null ? null : row.composite.offenseRating.toFixed(1),
      text: row.composite?.offenseRating == null
        ? row.composite
          ? "Insufficient data: a required input is missing, so no rating is shown"
          : "Unavailable until composite source is populated"
        : `${OFFENSE_RATING_CONTRACT.label}: 0–100 score based on percentiles compared with ${basis} (not a percentile itself), from ${source}.${snapshot}`,
    },
    {
      title: "Defensive Impact",
      metricKey: "defense_rating",
      value: row.composite?.defenseRating == null ? null : row.composite.defenseRating.toFixed(1),
      text: row.composite?.defenseRating == null
        ? row.composite
          ? "Insufficient data: a required input is missing, so no rating is shown"
          : "Unavailable until composite source is populated"
        : `${DEFENSE_RATING_CONTRACT.label}: context-influenced 0–100 defensive score (not a percentile) from ${source}.${snapshot}`,
    },
    {
      title: "MCM / BEAST",
      metricKey: "mcm_score",
      value: row.composite?.beastTier
        ? `${row.composite.beastTier} · ${row.composite.mcmScore?.toFixed(1) ?? "-"}`
        : row.composite?.mcmScore?.toFixed(1) ?? null,
      text: row.composite?.mcmScore == null
        ? "Source pending"
        : `${MCM_SCORE_CONTRACT.label}: fantasy multi-category composite from ${source}${fiveOnFive ? "." : "; PP points included when PP rows are available."}${snapshot}`,
    },
    {
      title: "Results Luck Index",
      metricKey: "results_luck_index",
      value: row.composite?.resultsLuckIndex == null
        ? null
        : row.composite.resultsLuckIndex.toFixed(1),
      text: row.composite?.resultsLuckIndex == null
        ? row.composite?.resultsLuckUnavailableReason ??
          "Source pending until selected-window-excluded baseline provenance is available"
        : `${RESULTS_LUCK_INDEX_CONTRACT.label}: 100-centered selected-window results context from ${source}.${snapshot}`,
    },
  ];
}

function teamLogoSrc(abbreviation: string | null) {
  return abbreviation ? `/teamLogos/${abbreviation}.png` : TEAM_LOGO_FALLBACK_SRC;
}

export default function PlayerSnapshotPanel({
  payload,
  selectedPlayerId,
  snapshotRow,
  label = "Player snapshot",
  rankMode = "overall",
  rankContext,
}: PlayerSnapshotPanelProps) {
  const row = selectedRow(payload, selectedPlayerId, snapshotRow);

  if (!row) {
    return (
      <aside className={styles.snapshotPanel} aria-label={label}>
        <h2>Player Snapshot</h2>
        <p className={styles.snapshotMuted}>Select a row to inspect player context.</p>
      </aside>
    );
  }

  const context = rankContext ?? payload?.request;
  const entries = metricEntries(row, rankMode, context);
  const strengths = topStrengths(entries);
  const weaknesses = weakSpots(entries);
  const caveatItems = caveats(row);
  const metricCells = snapshotMetricCells(entries);
  const gaps = missingScope(entries, metricCells, rankMode);
  const cards = compositeCards(row, context?.strength === "5v5");

  return (
    <aside className={styles.snapshotPanel} aria-label={label}>
      <header className={styles.snapshotHeader}>
        <div className={styles.snapshotAvatar}>
          <img
            src={row.entity.imageUrl ?? PLAYER_PLACEHOLDER_SRC}
            alt={`${row.entity.name ?? `Player ${row.entity.id}`} headshot`}
            onError={(event) => {
              event.currentTarget.src = PLAYER_PLACEHOLDER_SRC;
            }}
          />
          <img
            className={styles.snapshotTeamLogo}
            src={teamLogoSrc(row.team.abbreviation)}
            alt={`${row.team.name ?? row.team.abbreviation ?? "Team"} logo`}
            onError={(event) => {
              event.currentTarget.src = TEAM_LOGO_FALLBACK_SRC;
            }}
          />
        </div>
        <div>
          <h2>{row.entity.name ?? `Player ${row.entity.id}`}</h2>
          <p>
            {row.entity.position ?? "-"} · {row.team.name ?? row.team.abbreviation ?? "-"}
          </p>
        </div>
      </header>

      <dl className={styles.snapshotFacts}>
        <div>
          <dt>Deployment</dt>
          <dd>
            {formatDeploymentLabel(row.deployment)}
            <p className={styles.snapshotMuted}>{snapshotRankBasis(row, rankMode, context)}</p>
          </dd>
          <SkaterRoleObservation row={row} fact />
        </div>
        <div>
          <dt>GP</dt>
          <dd>{row.sample.gamesPlayed ?? "-"}</dd>
        </div>
        <div>
          <dt>TOI/G</dt>
          <dd>{formatToiClock(row.sample.toiPerGameSeconds)}</dd>
        </div>
        <div>
          <dt>Sample</dt>
          <dd>{formatSampleMinimums(row.sample)}</dd>
        </div>
      </dl>

      <section className={styles.snapshotProfile}>
        <h3>Profile Read</h3>
        <p>{profileSummary(entries, rankMode, gaps)}</p>
      </section>

      <MetricList
        title="Live Strengths"
        cells={strengths}
        emptyText={gaps.missing ? `${unavailablePercentile(rankMode)} for the visible metric set.` : "No live strengths are available for this filter set."}
        mode="strength"
        rankMode={rankMode}
      />

      <MetricList
        title="Weak Spots"
        cells={weaknesses}
        emptyText={gaps.missing
          ? `${gaps.allOrdinaryMissing ? gaps.detail : "No sub-40th percentile weak spot among the stats with a value." + (gaps.detail ? " " + gaps.detail : "")}${gaps.uncertain ? " Weak spots cannot be ruled out." : ""}`
          : "No sub-40th percentile weak spot appears in the visible metric set."}
        mode="weakness"
        rankMode={rankMode}
      />

      <section className={styles.snapshotCaveats}>
        <h3>Sample & Source Notes</h3>
        {caveatItems.length > 0 ? (
          <ul>
            {caveatItems.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          <p>No live caveats beyond normal contextual ranking variance.</p>
        )}
      </section>

      <section className={styles.snapshotMetricBars} aria-label="Key advanced metrics">
        <h3>Key Metric Percentiles</h3>
        {metricCells.map(({ cell, scope, cohort }) => (
          <div
            key={cell.metricKey}
            className={`${styles.snapshotMetricBar} ${scope && scope.qualifiedPeerCount >= 5 ? getScoreTileTone(scope.percentile) : styles.scoreToneMuted}`}
          >
            <span>{cell.shortLabel}</span>
            <div>
              <i style={{ width: `${scope && scope.qualifiedPeerCount >= 5 ? scope.percentile : 0}%` }} />
            </div>
            <strong>{scope ? formatSkaterPercentile(scope.percentile, scope.qualifiedPeerCount) : "–"}</strong>
            {scope && skaterPeerCaution(scope.qualifiedPeerCount) ? <small className={styles.snapshotMetricContext}>{skaterPeerCaution(scope.qualifiedPeerCount)}</small> : null}
            {!scope && (
              <small className={styles.snapshotMetricContext}>
                {`No ${displayMode(rankMode)} value${cohort ? " · " + cohortLabel(cohort) : ""}`}
              </small>
            )}
          </div>
        ))}
      </section>

      <section className={styles.snapshotScores} aria-label="Composite status">
        <h3>Composite Status</h3>
        <div>
          {cards.map((card) => {
            const entry = entries.find(({ cell }) => cell.metricKey === card.metricKey);
            return (
              <article key={card.title} className={styles.snapshotScoreCard}>
                <span>{card.title}</span>
                <strong>{statusLabel(card.value)}</strong>
                <small>{card.text}{card.metricKey === "mcm_score" && context?.strength === "5v5" ? " At 5-on-5, power-play points don't count, so a skater needs four of six categories instead of four of seven." : ""}</small>
                {entry?.cohort && (
                  <small>
                    {cohortLabel(entry.cohort)}
                    {!entry.scope && ` · no ${displayMode(rankMode)} value`}
                  </small>
                )}
                {(entry || card.value != null) && !entry?.scope && !entry?.cohort && (
                  <small>{`No ${displayMode(rankMode)} value`}</small>
                )}
              </article>
            );
          })}
        </div>
      </section>
    </aside>
  );
}
