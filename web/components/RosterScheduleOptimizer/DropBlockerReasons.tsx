import type { MissingValue } from "lib/rosterScheduleOptimizer/missingValues";
import { plainPlanNote } from "./PlanNotes";

type Blocker = { playerId: string | null; reason: string };

/** The planner's blocker reasons are engineer text (stat codes, pipeline flags, ISO dates). Fans see one plain line per
 * kind of gap with the players it covers; the raw reasons stay in development builds (superstyle rule 9). A failed
 * no-move lineup the planner can't check names its causes. The planner says "inputs are incomplete" for missing league or
 * roster details and keeps "fails a rule check" for a real break (RSO ticket 2d, TJ 2026-12-08). */
const NO_MOVE = /^(the no-move lineup fails a rule check|league or roster inputs are incomplete)(?: \(([\s\S]*)\))?$/;
/** `cause` is the player's own (missingValues.ts, TJ #331); without one the line only says there is no projection. */
const plainReasons = (reason: string, cause?: MissingValue | null): string[] => {
  const noMove = NO_MOVE.exec(reason);
  if (noMove) {
    const notes = (noMove[2] ?? "").split(/\.\s+/).filter(Boolean), lines = notes.map(plainPlanNote);
    return notes.length && lines.every(Boolean) ? [...new Set(lines as string[])].map(line => line.replace(/\.$/, ""))
      : [noMove[1] === "league or roster inputs are incomplete" ? "We need a few more league or roster details first" : "Your current lineup breaks a league rule"];
  }
  return [reason.startsWith("projected points are unknown") ? "Projected points are unknown"
    : reason.startsWith("in ") && reason.includes("eligibility") ? "In a reserve spot your league hasn't confirmed"
      : reason.includes("league positions not verified") ? "League positions not confirmed"
        : cause && cause.cause !== "no_projection" ? cause.short : "No projection yet"];
};

export function blockerLines(blockers: Blocker[], nameOf: (id: string) => string, causeOf?: (id: string) => MissingValue | null): string[] {
  const groups = new Map<string, string[]>();
  for (const blocker of blockers) for (const label of plainReasons(blocker.reason, blocker.playerId ? causeOf?.(blocker.playerId) : null)) {
    groups.set(label, [...(groups.get(label) ?? []), ...(blocker.playerId ? [nameOf(blocker.playerId)] : [])]);
  }
  return [...groups].map(([label, names]) => names.length ? `${label}: ${names.join(", ")}.` : `${label}.`);
}

export default function DropBlockerReasons({ blockers, nameOf, causeOf }: { blockers: Blocker[]; nameOf: (id: string) => string; causeOf?: (id: string) => MissingValue | null }) {
  const showDiagnostics = process.env.NODE_ENV !== "production";
  return <>
    {blockerLines(blockers, nameOf, causeOf).map(line => <p key={line}>{line}</p>)}
    {showDiagnostics && <p data-diagnostics="">{`${blockers.map(row => row.playerId ? `${nameOf(row.playerId)} ${row.reason}` : row.reason).join(" · ")}.`}</p>}
  </>;
}
