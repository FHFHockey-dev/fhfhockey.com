import { useEffect, useRef, useState } from "react";
import { matchupParts, type MatchupChoice, type MatchupPart } from "lib/rosterScheduleOptimizer/matchupTurn";
import type { PlanningWorkspace, StatLine } from "lib/rosterScheduleOptimizer/planningTypes";
import styles from "./MatchupContinues.module.scss";

const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const statName = (key: string) => key.replace(/_/g, " ").toLowerCase().replace(/^./, first => first.toUpperCase());
const totals = (stats: StatLine | undefined) => Object.entries(stats ?? {}).map(([key, value]) => `${statName(key)} ${value ?? "unknown"}`).join(", ");
const TITLES: Record<MatchupPart, string> = { realized: "Your totals so far", opponent: "Opponent", goalie: "Goalie starts credited" };
function describe(part: MatchupPart, workspace: PlanningWorkspace) {
  if (part === "realized") return totals(workspace.realized);
  if (part === "goalie") return String(workspace.rules.goalieMinimum.credited);
  return [workspace.opponent?.teamName, totals(workspace.opponent?.realized) || "no totals entered"].filter(Boolean).join(": ");
}

/** "This matchup continues" (TJ #340): offered once a manual league's week has turned and RSO can't tell whether the matchup
 * runs on. Two steps: the button, then a list of exactly what comes back. Nothing changes before the second. */
export default function MatchupContinues({ last, current, onContinue, onDismiss }: { last: PlanningWorkspace; current: PlanningWorkspace;
  onContinue: (choices: Partial<Record<MatchupPart, MatchupChoice>>) => void; onDismiss: () => void }) {
  const [asking, setAsking] = useState(false), [choices, setChoices] = useState<Partial<Record<MatchupPart, MatchupChoice>>>({});
  const heading = useRef<HTMLHeadingElement>(null), opener = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (asking) heading.current?.focus(); }, [asking]);
  const parts = matchupParts(last, current), undecided = parts.filter(row => row.last && row.current && !choices[row.part]);
  const range = `${day(last.context.startDate)}–${day(last.context.endDate)}`, locks = last.lockedAssignments?.length ?? 0;
  const held = parts.filter(row => row.last).map(row => ({ realized: "score", opponent: "opponent", goalie: "credited goalie starts" })[row.part]);
  const list = held.length > 1 ? `${held.slice(0, -1).join(", ")} and ${held.at(-1)}` : held[0];
  const adds = last.rules.periods.some(period => period.source === "manager");
  const close = () => { setAsking(false); setChoices({}); requestAnimationFrame(() => opener.current?.focus()); };
  if (!asking) return <section className={styles.offer} aria-label="Last week's matchup">
    <p role="status">A new week started, so last week&apos;s {list} ({range}) {held.length > 1 ? "were" : "was"} put away. RSO can&apos;t tell whether that matchup is still going.</p>
    <div><button ref={opener} type="button" onClick={() => setAsking(true)}>This matchup continues</button> <button type="button" className={styles.quiet} onClick={onDismiss}>No, it ended</button></div>
  </section>;
  return <section className={styles.offer} role="group" aria-labelledby="rso-matchup-continues-title" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); close(); } }}>
    <h2 id="rso-matchup-continues-title" ref={heading} tabIndex={-1}>Bring back last week&apos;s matchup?</h2>
    <p>The matchup will run {day(last.context.startDate)}–{day(current.context.endDate)}. This comes back:</p>
    <ul>
      {parts.filter(row => row.last).map(({ part, current: now }) => <li key={part}>{now
        ? <fieldset><legend>{TITLES[part]}: you entered a new value this week. Which one is right?</legend>
          {(["last", "this"] as const).map(choice => <label key={choice}><input type="radio" name={`rso-matchup-${part}`} checked={choices[part] === choice} onChange={() => setChoices({ ...choices, [part]: choice })} />
            <span>{choice === "last" ? "Last week" : "This week"}: <b>{describe(part, choice === "last" ? last : current)}</b></span></label>)}</fieldset>
        : <>{TITLES[part]}: <b>{describe(part, last)}</b></>}</li>)}
      {locks > 0 && <li>{locks} {locks === 1 ? "lineup lock" : "lineup locks"} from last week, as history only. {locks === 1 ? "It doesn't" : "They don't"} limit this week.</li>}
    </ul>
    <p className={styles.muted}>Not brought back: last week&apos;s moves and waiver budget{adds ? ", and Adds left. Last week's count could be a weekly limit or one for the whole matchup, so enter what you have left under Adds left this week, in Settings" : ""}.</p>
    <div><button type="button" disabled={undecided.length > 0} aria-describedby={undecided.length ? "rso-matchup-undecided" : undefined} onClick={() => onContinue(choices)}>Bring it back</button> <button type="button" className={styles.quiet} onClick={close}>Cancel</button>
      {undecided.length > 0 && <small id="rso-matchup-undecided">Choose a value for {undecided.map(row => TITLES[row.part].toLowerCase()).join(" and ")} first.</small>}</div>
  </section>;
}
