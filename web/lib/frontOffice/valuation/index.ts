import { replacementValues, type Replacements } from "lib/tradeImpact/replacement";
import type { Result } from "lib/tradeValue/contracts";
import { canonicalMetric, comparisonMetrics } from "../production";
import { comparisonIssue, marketEvidence, wireIssue, type EvidencePolicy, type MarketInput } from "./evidence";
import type { League } from "./league";
import { lineupEvaluator, playable, unavailable, type Lineup, type Scenario } from "./lineup";

export { normalizeManualLeague, normalizeYahooLeague } from "./league";
export type { League, ManualSnapshot, YahooSnapshot } from "./league";
export { adaptYahooPlanningRead } from "./yahooPlanningRead";
export type { YahooPlanningRead, YahooPlanningReview } from "./yahooPlanningRead";
export type { EvidencePolicy, MarketInput, Scenario };

export type TradeRequest = {
  peerTeamId: string;
  giveId: string;
  takeId: string;
  policy: EvidencePolicy;
  scenario: Scenario;
  categoryPriority?: { mine: string; theirs: string };
  market?: MarketInput;
};

/** Raw, signed after-minus-hold deltas. There is no calibrated 0–100 scale. */
export type Meter = {
  metric: string;
  unit: "league_points" | "category_total";
  direction: "higher" | "lower";
  before: number;
  after: number;
  delta: number;
};
export type Grade = { label: string; ruleVersion: string; evidenceAsOf: string };
export type Impact = {
  teamId: string;
  outgoing: string;
  incoming: string;
  priority: string;
  before: Lineup;
  after: Lineup;
  scheduledDelta: number;
  usableDelta: number;
  meters: Meter[];
  replacement: Result<Replacements>;
};

export type ValuationReport = {
  provenance: Pick<League, "source" | "asOf" | "leagueId" | "seasonId"> & {
    policy: EvidencePolicy;
    rules: League["rulesEvidence"];
    schedule: League["schedule"]["evidence"];
    wire: League["wireEvidence"];
    rosters: (League["teams"][number]["evidence"] & { teamId: string })[];
    scenario: Omit<Scenario, "perStart">;
  };
  scoring: { mode: League["rules"]["scoring"]; metrics: League["rules"]["metrics"] };
  mine: Result<Impact>;
  theirs: Result<Impact>;
  market: ReturnType<typeof marketEvidence>;
  grade: Result<Grade>;
};

/** A hypothetical exchange effective before the first game. Does not execute a transaction. */
export function evaluateTradeValuation(league: League, request: TradeRequest): ValuationReport {
  const { policy, scenario, giveId, takeId, peerTeamId } = request;
  const participants = league.teams.filter(t => t.id === league.teamId || t.id === peerTeamId);
  const issue = comparisonIssue(league, participants, scenario, policy);
  const wire = issue ?? wireIssue(league, policy);
  const project = lineupEvaluator(league, scenario);
  const points = league.rules.scoring === "points";

  function side(teamId: string, otherId: string, sent: string, received: string, preference?: string): Result<Impact> {
    if (issue) return unavailable(issue);
    const team = participants.find(t => t.id === teamId);
    const outgoing = team?.players.find(p => p.id === sent && playable(p));
    const incoming = participants.find(t => t.id === otherId)?.players.find(p => p.id === received && playable(p));
    if (!team || !outgoing || !incoming) return unavailable("invalid_trade_ownership_or_reserve");
    const priority = points ? "FP" : canonicalMetric(preference ?? "");
    if (!priority) return unavailable("category_priority_required");
    const rest = team.players.filter(p => p.id !== sent);
    const hold = project(team.players, priority);
    if (hold.status === "unavailable") return hold;
    const trade = project([...rest, incoming], priority);
    if (trade.status === "unavailable") return trade;
    const before = hold.value, after = trade.value;
    const meters: Meter[] = comparisonMetrics(league.rules).map(({ key, direction }) => ({
      metric: key, direction, unit: points ? "league_points" : "category_total",
      before: before.totals[key], after: after.totals[key], delta: after.totals[key] - before.totals[key],
    }));
    return { status: "available", value: {
      teamId, outgoing: sent, incoming: received, priority, before, after, meters,
      scheduledDelta: after.scheduled - before.scheduled, usableDelta: after.usable - before.usable,
      replacement: wire ? unavailable(wire) : replacementValues(league, project, priority, rest, outgoing, incoming, before, after),
    } };
  }

  return {
    provenance: {
      source: league.source, asOf: league.asOf, leagueId: league.leagueId, seasonId: league.seasonId,
      policy, rules: league.rulesEvidence, schedule: league.schedule.evidence, wire: league.wireEvidence,
      rosters: league.teams.map(t => ({ teamId: t.id, ...t.evidence })),
      scenario: { leagueId: scenario.leagueId, seasonId: scenario.seasonId, source: scenario.source,
        asOf: scenario.asOf, from: scenario.from, through: scenario.through },
    },
    scoring: { mode: league.rules.scoring, metrics: league.rules.metrics },
    mine: side(league.teamId, peerTeamId, giveId, takeId, request.categoryPriority?.mine),
    theirs: side(peerTeamId, league.teamId, takeId, giveId, request.categoryPriority?.theirs),
    market: marketEvidence(request.market, policy, league.seasonId, giveId, takeId),
    grade: unavailable("unvalidated_grading_rule"),
  };
}
