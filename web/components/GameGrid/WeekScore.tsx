import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { GridScore } from "./utils/scheduleSummary";
import gridStyles from "./GameGrid.module.scss";
import styles from "./WeekScore.module.scss";

export const SCORE_TITLE = "Week Score · Schedule guide";

export function ScoreMethod() {
  return <div className={styles.guide}>
    <div>
      <p>Ranks teams by</p>
      <ol>
        <li>most games</li>
        <li>most off-nights (8 or fewer NHL games)</li>
        <li>least busy game nights</li>
      </ol>
    </div>
    <p>One very busy night can outweigh a quiet one, so a team with a quieter average can still rank lower.</p>
    <p>This is a schedule guide, not a projection of player starts. Opponents and win odds don&apos;t count.</p>
    <p>
      <span aria-hidden="true">– = no games.</span>
      <span className={gridStyles.srOnly}>A dash means no games.</span> No rank while the schedule is incomplete.
    </p>
    <details>
      <summary>How it&apos;s calculated</summary>
      <strong>Week Score v5</strong>
      <p>Only selected regular-season dates count. Games contribute six points per game above or below the league average
        (league games divided by 16). Off-nights have eight or fewer league games, including this team’s game.</p>
      <p>For each game, take the number of other games that night, divide by 15 and square it. Subtract this penalty
        from one. Average those values, add the off-night count, multiply by five and divide by the team’s games plus one.</p>
      <p>Ranks use unrounded scores. Ties share a rank and sort by team name A–Z.</p>
      <p>Each extra game costs more on a busy night. A busier average can still win. In the week of November 23, 2026,
        Montréal (7, 13, 14) ranks ahead of Boston (2, 14, 15). Both have three games and one off-night.</p>
    </details>
  </div>;
}

export function ScoreBreakdown({ score, team, rank }: { score: GridScore; team: string; rank: number }) {
  const signed = (n: number) => (n > 0 ? "+" : "") + n.toFixed(3);
  return <div className={styles.detail} data-testid="week-score-breakdown">
    <strong>{team} · Week Score v5 · Rank {rank}</strong>
    <dl>
      <div><dt>Games · {score.nights.length} vs {score.league / 16} avg</dt><dd>{signed(score.games)}</dd></div>
      <div><dt>Off-nights · {score.offNights}</dt><dd>{signed(score.off)}</dd></div>
      <div><dt>Quiet slates</dt><dd>{signed(score.quiet)}</dd></div>
      <div><dt>Score · 5 decimals</dt><dd>{score.value?.toFixed(5)}</dd></div>
    </dl>
    <p>League games on each night played · {score.nights.join(" · ")}</p>
    <p>Full precision sets the order. Scores that look equal may differ. Exact ties share a rank.</p>
  </div>;
}

const scoreOpened = "game-grid:week-score-open";

type ScoreProps = { score: GridScore; team: string; rank?: number;
  inline?: { open: boolean; id: string; toggle: () => void } };

export function ScoreButton({ score, team, rank, inline }: ScoreProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(false);
  const [clipped, setClipped] = useState(false);
  const visible = show && !clipped;
  const open = inline?.open ?? show;

  // The last pointer or keyboard action owns the desktop tooltip. Never move focus to follow a hover.
  useLayoutEffect(() => {
    if (!show) return;
    const close = () => setShow(false);
    document.dispatchEvent(new Event(scoreOpened));
    document.addEventListener(scoreOpened, close);
    return () => document.removeEventListener(scoreOpened, close);
  }, [show]);

  useLayoutEffect(() => {
    if (!show) return;
    const button = trigger.current;
    if (!button) { setShow(false); return; }
    const scroller = button.closest("table")?.parentElement;
    const place = () => {
      const anchor = button.getBoundingClientRect();
      const bounds = scroller?.getBoundingClientRect();
      // A transposed score can scroll out of its own table while still inside the page viewport.
      const outside = (anchor.height > 0 && anchor.bottom <= 0) || (anchor.width > 0 && anchor.right <= 0) ||
        anchor.top >= window.innerHeight || anchor.left >= window.innerWidth ||
        !!(bounds?.width && (anchor.right <= bounds.left || anchor.left >= bounds.right)) ||
        !!(bounds?.height && (anchor.bottom <= bounds.top || anchor.top >= bounds.bottom));
      setClipped(outside);
      const box = panel.current;
      if (outside || !box) return;
      const { width, height } = box.getBoundingClientRect();
      const top = anchor.bottom + height <= window.innerHeight - 8 ? anchor.bottom : anchor.top - height;
      box.style.top = Math.max(8, top) + "px";
      box.style.left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8)) + "px";
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [show, score, clipped]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (inline) {
        inline.toggle();
        trigger.current?.focus({ preventScroll: true });
      } else setShow(false);
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [open, inline]);

  if (!rank || score.status !== "available") return <span aria-label={score.status === "unavailable"
    ? "Schedule incomplete" : score.status === "empty" ? "No dates selected" : "No games"}>{score.display}</span>;

  return <span className={styles.anchor}
    onMouseEnter={() => { if (!inline) setShow(true); }}
    onMouseLeave={() => { if (document.activeElement !== trigger.current) setShow(false); }}>
    <button type="button" className={styles.trigger} ref={trigger}
      aria-label={`${team} Week Score v5 ${score.display}, rank ${rank}, scoring breakdown`}
      aria-expanded={inline?.open} aria-controls={inline?.open ? inline.id : undefined}
      aria-describedby={!inline && visible ? id : undefined}
      onFocus={() => { if (!inline) setShow(true); }}
      onBlur={() => setShow(false)}
      onClick={() => inline ? inline.toggle() : setShow(true)}>
      {score.display}
    </button>
    {visible && !inline && createPortal(<div ref={panel} id={id} className={styles.popover} role="tooltip">
      <ScoreBreakdown team={team} score={score} rank={rank} />
    </div>, document.body)}
  </span>;
}
