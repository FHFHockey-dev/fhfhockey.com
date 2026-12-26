import React from "react";
import { fallbackTeamLogo } from "lib/images";
import styles from "./TopMovers.module.scss";

type Mover = {
  id: string;
  name: string;
  logo?: string;
  delta: number;
  current?: number;
};

// The most places a team can move in a ranking of 32.
const MAX_RANK_MOVE = 31;

// Bar = change out of 100% on a grey track (rank moves: out of 31 spots). Past 100% the fill loops back from the
// start in a brighter shade of the same colour (TJ, 2026-11-06).
function DeltaBar({
  delta,
  tone,
  rankMoves
}: {
  delta: number;
  tone: "positive" | "negative";
  rankMoves: boolean;
}) {
  const size = rankMoves ? (Math.abs(delta) / MAX_RANK_MOVE) * 100 : Math.abs(delta);
  const base = Math.min(size, 100);
  const lap = Math.min(Math.max(size - 100, 0), 100);
  return (
    <span className={styles.deltaTrack} aria-hidden>
      <span className={`${styles.deltaFill} ${styles[tone]}`} style={{ width: `${base}%` }} />
      {lap > 0 ? (
        <span
          className={`${styles.deltaFill} ${styles.deltaLap} ${styles[tone]}`}
          style={{ width: `${lap}%` }}
        />
      ) : null}
    </span>
  );
}

const formatDelta = (delta: number, rankMoves: boolean) => {
  const size = Math.abs(delta);
  return rankMoves ? `${size} ${size === 1 ? "spot" : "spots"}` : `${size.toFixed(1)}%`;
};

export default function TopMovers({
  improved,
  degraded,
  rankMoves = false
}: {
  improved: Mover[];
  degraded: Mover[];
  /** The deltas are spots moved in the ranking since the last game, not percentages over five games. */
  rankMoves?: boolean;
}) {
  const period = rankMoves ? "since the last game" : "last 5 GP";
  return (
    <section className={styles.panel} aria-label="Top movers">
      <div>
        <div className={styles.columnHeader}>Most Improved ({period})</div>
        {improved.length === 0 ? (
          <div className={styles.empty}>Not enough data</div>
        ) : (
          <ul className={styles.list}>
            {improved.map((m, i) => (
              <li key={m.id} className={styles.item}>
                <div className={styles.rank}>{i + 1}</div>
                {/* Mover sources may use the NHL CMS host outside the Next image allowlist. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={m.logo ?? fallbackTeamLogo}
                  alt={`${m.name} logo`}
                  width={28}
                  height={28}
                  className={styles.logo}
                  loading="lazy"
                  decoding="async"
                  onError={(event) => {
                    event.currentTarget.onerror = null;
                    event.currentTarget.src = fallbackTeamLogo;
                  }}
                />
                <div className={styles.name}>{m.name}</div>
                <div className={styles.deltaGroup}>
                  <DeltaBar delta={m.delta} tone="positive" rankMoves={rankMoves} />
                  <div className={`${styles.delta} ${styles.positive}`}>
                    ▲{formatDelta(m.delta, rankMoves)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <div className={styles.columnHeader}>Most Degraded ({period})</div>
        {degraded.length === 0 ? (
          <div className={styles.empty}>Not enough data</div>
        ) : (
          <ul className={styles.list}>
            {degraded.map((m, i) => (
              <li key={m.id} className={styles.item}>
                <div className={styles.rank}>{i + 1}</div>
                {/* Mover sources may use the NHL CMS host outside the Next image allowlist. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={m.logo ?? fallbackTeamLogo}
                  alt={`${m.name} logo`}
                  width={28}
                  height={28}
                  className={styles.logo}
                  loading="lazy"
                  decoding="async"
                  onError={(event) => {
                    event.currentTarget.onerror = null;
                    event.currentTarget.src = fallbackTeamLogo;
                  }}
                />
                <div className={styles.name}>{m.name}</div>
                <div className={styles.deltaGroup}>
                  <DeltaBar delta={m.delta} tone="negative" rankMoves={rankMoves} />
                  <div className={`${styles.delta} ${styles.negative}`}>
                    ▼{formatDelta(m.delta, rankMoves)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
