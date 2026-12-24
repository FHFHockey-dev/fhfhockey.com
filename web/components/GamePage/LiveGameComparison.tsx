import type { CSSProperties } from "react";
import { formatLocalClock } from "components/HomePage/homepageGameFormatting";
import styles from "pages/game/GamePage.module.scss";
import own from "./LiveGameComparison.module.scss";
import { comparisonRows, liveStatus, type LiveBoxscore, type LiveLanding } from "./liveComparison";

/** The page sets each team's colour as a CSS variable. */
const teamMark = (side: "home" | "away") => <i className={own.mark} style={{ "--team": `var(--${side}-primary-color)` } as CSSProperties} />;

type Props = { boxscore: LiveBoxscore; landing: LiveLanding; homeName: string; awayName: string; loadedAt: string | null; justEnded: boolean };

/** "In progress · 2nd Period · 07:42 left" may only break after a dot, never inside a part. */
const breakBetweenParts = (status: string) => status.split(" · ").map((part) => part.replace(/ /g, "\u00a0")).join("\u00a0· ");

/** What the two answers the page already has say about a game in progress. It asks for nothing itself. */
export default function LiveGameComparison({ boxscore, landing, homeName, awayName, loadedAt, justEnded }: Props) {
  const rows = comparisonRows(boxscore, landing);
  return (
    <section className={styles.gamePageVsTable} aria-labelledby="live-comparison-title">
      <h2 id="live-comparison-title" className={styles.tableHeader}>Team comparison</h2>
      <div className={`${styles.statTableHeader} ${own.head}`}>
        <span className={styles.statTableLeft}>{homeName}</span>
        <strong className={`${styles.advantageHeaderText} ${own.status}`}>{justEnded ? "Final" : breakBetweenParts(liveStatus(boxscore, landing))}</strong>
        <span className={styles.statTableRight}>{awayName}</span>
      </div>
      <p>
        {justEnded
          ? "The game just ended. Reload the page for the summary."
          : `${loadedAt ? `Loaded at ${formatLocalClock(loadedAt)}. ` : ""}This page doesn't update by itself. Reload it for newer numbers.`}
      </p>
      {rows.length ? (
        <div className={styles.advantageRows} role="list">
          {rows.map(({ label, home, away, homeText, awayText }) => (
            <div key={label} className={styles.statRow} role="listitem">
              {/* Read as one sentence: most screen readers ignore a label on a list item, and "—" is often silent. */}
              <span className={own.srOnly}>{`${label}: ${homeName} ${home === null ? "not known" : homeText}, ${awayName} ${away === null ? "not known" : awayText}`}</span>
              <div className={styles.statRowHeader} aria-hidden="true">
                <span className={`${styles.statValue} ${styles["statValue--home"]} ${own.value}`}>{teamMark("home")}{homeText}</span>
                <span className={styles.statLabel}>{label}</span>
                <span className={`${styles.statValue} ${styles["statValue--away"]} ${own.value}`}>{awayText}{teamMark("away")}</span>
              </div>
              {home !== null && away !== null && home + away > 0 && (
                <div className={styles.comparisonBar} style={{ "--home-share": (home / (home + away)) * 100 } as CSSProperties} aria-hidden="true" />
              )}
            </div>
          ))}
        </div>
      ) : (
        <p>Live details aren&apos;t shown here yet.</p>
      )}
    </section>
  );
}
