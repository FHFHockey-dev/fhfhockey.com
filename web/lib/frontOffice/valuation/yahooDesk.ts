import { emptyWorkspace } from "lib/rosterAutopsy/manual";
import { comparisonMetrics, ratioMetric } from "../production";
import type { OfficeContext } from "../types";
import { emptyOfficeData } from "../workspace";
import { adaptYahooPlanningRead, type EvidencePolicy, type League, type Scenario, type YahooPlanningRead, type YahooPlanningReview } from ".";
import { comparisonIssue, covered, wireIssue } from "./evidence";
import { leagueDay } from "./league";
import { lineupEvaluator } from "./lineup";

export type YahooInput = {
  variant: string;
  read: YahooPlanningRead;
  review?: YahooPlanningReview;
  scenario?: Scenario;
  policy: EvidencePolicy;
  names: { name: string; home: string; peer: string };
};
export type YahooDesk = {
  key: string;
  league: League;
  scenario: Scenario;
  policy: EvidencePolicy;
  wireProblem: string | null;
};
export type DeskContext = OfficeContext & { yahoo?: YahooDesk };

const reasons = {
  invalid_or_stale_snapshot: "The planning snapshot is stale or undated.",
  unverified_or_stale_rules: "Scoring, slots and the league time zone need a matching settings review.",
  unverified_or_stale_rosters: "Both rosters need current, complete player matches and eligibility.",
  conflicting_roster_ownership: "A player appears on conflicting rosters.",
  unverified_or_stale_schedule: "A current schedule must cover both rosters for the entire future period.",
  unmatched_or_stale_scenario: "The projection date, period, league or season does not match this decision.",
};

export function prepareYahooDesk({ read, review, scenario, policy, names, variant }: YahooInput) {
  const adapted = adaptYahooPlanningRead(read, review);
  const { league } = adapted;
  const { evidence, rules, lockedAssignments } = read.snapshot;
  const home = league.teams.find(t => t.id === league.teamId)!;
  const peer = league.teams.find(t => t.id !== league.teamId);
  home.name = names.home;
  if (peer) peer.name = names.peer;
  league.rules = { ...league.rules, name: names.name, teamName: names.home };
  const problems: string[] = [];
  if (rules.lineupMode === "weekly") problems.push("Weekly locks are unsupported. Daily changes are required.");
  if (lockedAssignments.length || rules.periods.some(p => p.lineupLockAt) || rules.lineupPeriods?.some(p => p.lockAt)) {
    problems.push("Locked lineups are unsupported.");
  }
  if (rules.scoring.categories.some(c => c.numerator || c.denominator || ratioMetric(c.key))
    || league.rules.metrics.some(m => ratioMetric(m.key))) problems.push("Ratio scoring is unsupported. Only additive stats can be compared.");
  if (!problems.length && !covered(league.rulesEvidence, league, policy)) problems.push(reasons.unverified_or_stale_rules);
  if (!peer) problems.push("Opponent identity, roster date, statuses and eligibility are unverified.");
  if (!evidence.identities || !covered(evidence.identities, league, policy)) problems.push("The player identity catalog is incomplete or stale.");
  for (const team of league.teams) {
    if (!covered(team.evidence, league, policy)) problems.push(team.name + " roster is incomplete, stale or undated.");
    for (const p of team.players) if (!p.eligibility) problems.push("Check the player ID and eligibility for " + (p.name || p.id) + ".");
  }
  if (!scenario) problems.push("No dated projections were supplied for this matchup.");
  const wire = wireIssue(league, policy);
  const wireProblem = wire === "incomplete_league_rosters" ? "League roster coverage is incomplete or stale."
    : wire === "incomplete_or_stale_wire" ? "The waiver scan is incomplete, unverified or stale."
    : wire ? "Check player matches, eligibility and availability on the waiver list." : null;

  let context: DeskContext | null = null;
  if (!problems.length && peer && scenario) {
    const issue = comparisonIssue(league, league.teams, scenario, policy);
    if (issue) problems.push(reasons[issue]);
    else {
      const project = lineupEvaluator(league, scenario);
      for (const team of league.teams) {
        const hold = project(team.players, comparisonMetrics(league.rules)[0].key);
        if (hold.status === "unavailable") {
          const player = team.players.find(p => p.id === hold.reasons[1]);
          problems.push(hold.reasons[0] === "missing_per_start_stats"
            ? "Missing projection for " + (player?.name ?? team.name) + "."
            : "Check lineup eligibility for " + team.name + ".");
        }
      }
    }
    if (!problems.length) {
      // This is the picker view only. Every comparison uses the original adapted
      // league, source receipts and per-start scenario, never manual confirmation.
      const day = (at: string | null) => leagueDay(at ?? "", league.rules.timeZone) ?? "";
      const team = (t: typeof home) => ({ id: t.id, name: t.name, players: t.players, asOf: day(t.evidence.asOf), reviewed: true });
      const slots = emptyWorkspace().slots;
      for (const slot of league.slots) slots[slot.type] = String(Number(slots[slot.type]) + 1);
      const { from, through } = league.schedule;
      // Synthetic variants can share the original snapshot timestamp and player IDs.
      const key = JSON.stringify([variant, league.leagueId, league.seasonId, league.teamId, adapted.snapshotId]);
      context = { ...emptyOfficeData(), principalId: null, slots, slotsReviewed: true,
        league: league.rules, own: team(home), peers: [team(peer)], rosterAsOf: day(home.evidence.asOf),
        outlook: { id: from + "/" + through, name: "Matchup", start: from, end: through },
        yahoo: { key, league, scenario, policy, wireProblem } };
    }
  }
  return { ...adapted, home, peer, problems, wireProblem, context };
}
