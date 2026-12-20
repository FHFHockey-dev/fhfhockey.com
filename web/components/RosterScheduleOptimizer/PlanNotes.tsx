/** The planner explains gaps in engineer text ("acquisition-effective timing", "conditional ability"). Fans see one plain
 * line per known note; the raw notes stay in development builds (superstyle rule 9). Unknown notes have no plain line. */
const PLAIN: [RegExp, string | ((match: RegExpExecArray) => string)][] = [
  [/acquisition-effective timing/, "Set when adds take effect in Acquisitions."],
  [/acquisition cost and remaining allowance/, "Set adds used per pickup and your add limits in Acquisitions."],
  [/^Streaming chains need a daily lineup league/, "Streaming plans need a league with daily lineups."],
  [/^Streaming chains need acquisition timing and cost/, "To plan pickups, set when adds take effect and adds used per pickup."],
  [/^Streaming chains need the period's remaining adds/, "To plan pickups, set how many adds you have left this week."],
  [/conditional ability/i, "Players with the same games are ordered by their per-game projections. That isn't a start or sit call."],
  [/baseline estimates/i, "Some projections are early estimates."],
  [/^Resolve missing roster identities/, "A player on your roster isn't in our player list yet, so plans leave him out."],
  [/^Goalie minimum semantics are incomplete/, "Set how your goalie minimum counts, and its penalty, in League rules."],
  [/^(.+) isn't matched to an NHL player yet, so this plan counts no games for him\.?$/, match => `${match[1]} isn't in our player list yet, so plans count no games for him.`],
  [/^Goalie appearances are projected from starts/, "Goalie appearances are counted from projected starts; relief appearances can only add more."],
  [/^Lineup mode is unsupported/, "Choose daily or weekly lineups in League rules."],
  [/^Weekly lineup window or lock time is unverified/, "Set your weekly lineup lock times in League rules."],
  // TJ 2026-12-19 plain-language pass: the lineup-gap check's "inputs are incomplete" notes.
  [/^Started games lack recorded lineup locks/, "Confirm who was in your lineup on the days already played."],
  [/^inferred positions are provisional/i, "Some positions are our best guess until your league confirms them."],
  [/^Confirm the active and bench assignments/, "Check who's active and who's on your bench."],
];

export const plainPlanNote = (note: string) => {
  for (const [pattern, line] of PLAIN) {
    const match = pattern.exec(note);
    if (match) return typeof line === "string" ? line : line(match);
  }
  return null;
};

export default function PlanNotes({ notes, className }: { notes: string[]; className?: string }) {
  const showDiagnostics = process.env.NODE_ENV !== "production";
  const lines = [...new Set(notes.map(plainPlanNote).filter((line): line is string => line !== null))];
  return <>
    {lines.map(line => <p key={line} className={className}>{line}</p>)}
    {showDiagnostics && notes.length > 0 && <p className={className} data-diagnostics="">{notes.join(" ")}</p>}
  </>;
}
