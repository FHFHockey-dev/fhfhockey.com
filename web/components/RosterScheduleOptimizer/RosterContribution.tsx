import type { ContributionDay, PlayerContribution } from "lib/rosterScheduleOptimizer/contributionLedger";
import styles from "./RosterScheduleOptimizer.module.scss";

const starts = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });
const count = (total: number | null, known: number) => total === null ? known ? `${known}+ known` : "unknown" : String(total);
// The page shows one banner when schedules are unconfirmed, so cells show the known count without "+" or "?".
const compactValue = (value: string) => value === "unknown" || value === "unavailable" ? "—"
  : value.endsWith("+ known") ? value.replace("+ known", "") : value;
// Plain day-by-day words (TJ 2026-12-06): what happens to him that day, and why he sits.
const reasons: Partial<Record<NonNullable<ContributionDay["reason"]>, string>> = {
  locked_bench: "Locked on the bench", locked_capacity: "His lineup spots are locked", weekly_lock: "Weekly lineup lock",
  lower_lineup_value: "Others score more that day", equal_lineup_value: "Tied with the starters",
  category_tradeoff: "Category tradeoff", minimum_priority: "Goalie minimum comes first", negative_value: "He would cost you points",
};
const labels: Record<ContributionDay["state"], string> = {
  active: "Starts", bench: "On the bench", reserve: "In a reserve slot", outside_roster: "Not on your roster that day",
  ineligible: "No open lineup spot", elapsed: "Played; start not confirmed", cancelled: "Postponed or cancelled",
  no_game: "No game", ruled_out: "Ruled out for this game, so he isn't counted", unknown: "Not known yet",
};

export default function RosterContribution({ name, contribution, nameOf, excluded }: {
  name: string; contribution?: PlayerContribution; nameOf: (id: string) => string;
  /** An Out player's week (TJ, 2026-11-16): the Pts cell shows zero and retains the projection in its tooltip. */
  excluded?: { points: number | null; text: string };
}) {
  const row = contribution;
  const metrics = [
    ["Remaining GP", row ? count(row.scheduledGames, row.knownScheduledGames) : "unknown"],
    // A goalie's lined-up games are projected starts, counted by his start chance, never whole AGP (TJ #342).
    row?.projectedStarts ? ["Proj. starts", row.projectedStarts.value === null ? row.projectedStarts.known ? `${starts(row.projectedStarts.known)}+ known` : "unknown" : starts(row.projectedStarts.value)]
      : ["AGP", row ? count(row.activeGames, row.knownActiveGames) : "unknown"],
    ["DUST/bench", row ? count(row.benchGames, row.knownBenchGames) : "unknown"],
    ["Active points", row?.projectedPoints == null ? "unavailable" : row.projectedPoints.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })],
  ];
  return <details className={styles.rosterContribution} aria-label={`${name} range contribution`}>
    <summary aria-label={`Show ${name}'s day-by-day lineup`}><span className={styles.contributionMetrics}>{metrics.map(([label, value]) =>
      label === "Active points" && excluded ? <span key={label} aria-label={`${label}: ${excluded.text}`} title={excluded.text}><span className={styles.contributionMetricLabel}>{label}</span><strong data-excluded="">0.0</strong></span>
        : <span key={label} aria-label={`${label}: ${value}`}><span className={styles.contributionMetricLabel} title={label === "DUST/bench" ? "Evaluated bench games" : undefined}>{label === "DUST/bench" ? "DUST" : label}</span><strong>{compactValue(value)}</strong></span>
    )}</span></summary>
    <p>GP: games left. {row?.projectedStarts ? "Proj. starts: our start chances for his games in your lineup, added up." : "AGP: games he starts in your lineup."} DUST: games he sits on your bench. None of these promise he plays.</p>
    <p>Projected points in your lineup: {row?.projectedPoints == null ? "not known" : row.projectedPoints.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}. Games already played aren&apos;t included.</p>
    {row ? <ul>{row.days.map(day => <li key={`${day.date}:${day.gameId ?? "none"}`}>
      <time dateTime={day.date}>{new Date(`${day.date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}</time>
      {` · ${labels[day.state]}${day.slotId ? ` at ${day.slotId.replace(/#\d+$/, "")}` : ""}`}
      {day.state === "ruled_out" && ` · Source: ${day.source}`}
      {day.state === "bench" && <> · {day.reason && reasons[day.reason] ? reasons[day.reason] : "Reason not known"}
        {day.competingPlayerIds.length > 0 && <span> · Starting in his spots: {day.competingPlayerIds.map(nameOf).join(", ")}</span>}</>}
    </li>)}</ul> : <p>Waiting for the schedule and your lineup.</p>}
  </details>;
}
