import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { GridScore } from "./utils/scheduleSummary";
import styles from "./WeekScore.module.scss";

export const SCORE_TITLE = "Week Score v5 · Schedule guide";

export function ScoreMethod() {
  return <>
    <p>Week Score ranks each team by games first, then off-nights, then how busy the schedule is on its game days.
      This schedule guide does not predict player starts.</p>
    <p>Only selected regular-season dates count. Games contribute six points per game above or below the league average
      (league games divided by 16). Off-nights have eight or fewer league games, including this team’s game.</p>
    <p>For each game, take the number of other games that night, divide by 15 and square it. Subtract this penalty
      from one. Average those values, add the off-night count, multiply by five and divide by the team’s games plus one.</p>
    <p>Each extra game costs more on a busy night. A busier average can still win. In the week of November 23, 2026,
      Montréal (7, 13, 14) ranks ahead of Boston (2, 14, 15). Both have three games and one off-night.</p>
    <p>Ranks use unrounded scores. Ties share a rank and sort by team name A–Z. A dash means no games.
      Incomplete schedules have no rank. Opponents and win odds play no part. Week Score is not a fantasy projection.</p>
  </>;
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

type ScoreProps = { score: GridScore; team: string; rank?: number;
  inline?: { open: boolean; id: string; toggle: () => void } };

export function ScoreButton({ score, team, rank, inline }: ScoreProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(false);
  const open = inline?.open ?? show;

  useLayoutEffect(() => {
    if (!show || !trigger.current || !panel.current) return;
    const button = trigger.current, box = panel.current;
    const place = () => {
      const anchor = button.getBoundingClientRect();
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
  }, [show, score]);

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
      aria-describedby={!inline && show ? id : undefined}
      onFocus={() => { if (!inline) setShow(true); }}
      onBlur={() => setShow(false)}
      onClick={() => inline ? inline.toggle() : setShow(true)}>
      {score.display}
    </button>
    {show && !inline && createPortal(<div ref={panel} id={id} className={styles.popover} role="tooltip">
      <ScoreBreakdown team={team} score={score} rank={rank} />
    </div>, document.body)}
  </span>;
}
