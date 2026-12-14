import type { BenchDecision } from "lib/rosterScheduleOptimizer/planningTypes";
import styles from "./RosterScheduleOptimizer.module.scss";

// Plain words for fans (TJ 2026-12-06); the scores, slots and source assumptions behind them stay for development only.
const reasons: Record<BenchDecision["reason"], string> = {
  locked_bench: "You locked him on the bench.",
  locked_capacity: "The lineup spots he can play are locked.",
  weekly_lock: "Not eligible when your weekly lineup locks.",
  ineligible: "No open lineup spot he can play.",
  unresolved_quality: "Can't tell yet: projections to compare him are missing.",
  negative_value: "Starting him would lower your score.",
  whole_lineup_scoring: "Can't tell yet why he sits.",
  schedule_capacity: "Placed by games only; his projection isn't known yet.",
  lower_lineup_value: "Your lineup scores more with others starting.",
  equal_lineup_value: "Your lineup scores the same either way; either choice works.",
  category_tradeoff: "A category trade-off: starting him helps some categories and hurts others.",
  minimum_priority: "The lineup favors reaching your goalie minimum. Projected starts don't count until they're played.",
  decision_unresolved: "Needs a look: the lineup check doesn't back this choice.",
  explanation_incomplete: "Can't tell yet: the lineup check ran out of time.",
};
const scoringReasons = new Set<BenchDecision["reason"]>(["negative_value", "lower_lineup_value", "equal_lineup_value",
  "category_tradeoff", "minimum_priority", "decision_unresolved"]);
const dateLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
  month: "short", day: "numeric", timeZone: "UTC",
});
const number = (value: number | null) => value === null ? "unknown" : value.toLocaleString("en-US", { maximumFractionDigits: 3 });
const sourceName = (kind: string) => kind === "detailed" ? "detailed game estimate"
  : kind === "baseline" ? "baseline rate estimate" : kind === "blended" ? "blended detailed/baseline estimate" : "source unspecified";

export default function BenchDecisions({ decisions, nameOf, date }: {
  decisions?: BenchDecision[]; nameOf: (id: string) => string; date?: string;
}) {
  // The existing date control bounds rendered rows even for a long custom range.
  const visible = decisions?.filter(row => !date || row.date === date) ?? [];
  if (!visible.length) return null;
  const diagnostics = process.env.NODE_ENV !== "production";
  return <details className={styles.settings}>
    <summary>Why some players sit</summary>
    <p>Reasons come from projections, so close calls can go either way.</p>
    {diagnostics && <p>Scoring explanations use provisional means and checked legal placements. They do not establish a global optimum or calibrated confidence.</p>}
    {visible.map(row => {
      const evidence = row.evidence;
      const supported = !scoringReasons.has(row.reason) || !!evidence;
      return <article key={`${row.date}:${row.playerId}:${row.gameId}`} aria-label={`${nameOf(row.playerId)} bench decision`}>
        <p><strong>{dateLabel(row.date)} · {nameOf(row.playerId)}</strong><br />
          {supported ? reasons[row.reason] : reasons.whole_lineup_scoring}</p>
        {evidence && diagnostics ? <>
          <p>{evidence.lineupMode === "weekly" ? "Weekly" : "Daily"} placement window: {dateLabel(evidence.startDate)}
            {evidence.endDate !== evidence.startDate ? `–${dateLabel(evidence.endDate)}` : ""}.</p>
          <p>{evidence.scoreBasis === "category_outcomes" ? "Complete-plan category score"
            : evidence.scoreBasis === "category_assignment" ? "Complete-plan category assignment score" : "Complete-plan start/sit score"}
            {`: selected ${number(evidence.selectedScore)}; with ${nameOf(row.playerId)} ${number(evidence.withPlayerScore)}.`}</p>
          {evidence.scoreBasis !== "category_outcomes" ? <p>This assignment score is not an approved projected total or acquisition comparison.</p> : null}
          {evidence.slotChanges.length ? <ul aria-label="Changed assignments">{evidence.slotChanges.map(change => <li key={`${change.date}:${change.slotId}`}>
            {dateLabel(change.date)} · {change.slotId}: {change.selectedPlayerId ? nameOf(change.selectedPlayerId) : "Empty"}
            {" → "}{change.withPlayerId ? nameOf(change.withPlayerId) : "Empty"}
          </li>)}</ul> : null}
          {evidence.categories.length ? <ul aria-label="Category tradeoffs">{evidence.categories.map(category => <li key={category.key}>
            {category.key}: {number(category.selected)} ({category.selectedResult}) → {number(category.withPlayer)} ({category.withPlayerResult})
            {` · opponent ${number(category.opponent)}`}
          </li>)}</ul> : null}
          {evidence.goalie ? <p>Recorded goalie minimum: {number(evidence.goalie.credited)} credited / {number(evidence.goalie.required)} required {evidence.goalie.counts}.
            {` Projected progress including credited results: selected ${number(evidence.goalie.selectedProjected)}; with ${nameOf(row.playerId)} ${number(evidence.goalie.withPlayerProjected)}.`}
            {" Expected starts or appearances do not establish a satisfied minimum."}</p> : null}
          {evidence.sources.length ? <ul aria-label="Scoring source assumptions">{evidence.sources.map(source => <li key={source.playerId}>
            {nameOf(source.playerId)} · {source.kinds.map(sourceName).join(", ") || "source unspecified"}
            {source.participation?.map(input => <div key={input.gameId}>
              Game {input.gameId} · {input.basis === "start" ? "Start" : "Appearance"} assumption: {input.probability === null
                ? "separate probability unavailable; contribution already unconditional" : `${number(input.probability * 100)}%`}
              {input.basis === "start" ? input.confirmed ? " · confirmed starter evidence" : " · projected, not confirmed" : ""}.
            </div>)}
          </li>)}</ul> : <p>Source assumptions unavailable.</p>}
        </> : null}
      </article>;
    })}
  </details>;
}
