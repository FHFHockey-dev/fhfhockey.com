import { compatibleActiveSlotTypes } from "lib/rosterScheduleOptimizer/eligibility";
import type { ActiveSlotType } from "lib/rosterScheduleOptimizer/types";
import type { Result } from "lib/tradeValue/contracts";
import { unavailable, type EvaluateLineup, type Lineup } from "./lineup";
import { comparisonMetrics } from "./metrics";
import type { ImpactPlayer, LineupLeague } from "./types";

export type ReplacementLeague = LineupLeague & { schedule: { teams: string[] };
  wire: { player: ImpactPlayer; availability: "available" | "claim" | "unknown" }[] };
export type Benchmark = {
  metric: string;
  direction: "higher" | "lower";
  alternativeId: string;
  alternativeStarts: number;
  alternativeTotals: Lineup["totals"];
  playerMarginal: number;
  replacementMarginal: number;
  aboveReplacement: number;
};
export type Position = { slot: ActiveSlotType; available: number; benchmarks: Result<Benchmark[]> };
export type Replacements = { without: Lineup; outgoing: Position[]; incoming: Position[] };
export function replacementValues(league: ReplacementLeague, project: EvaluateLineup, priority: string, rest: ImpactPlayer[],
  outgoing: ImpactPlayer, incoming: ImpactPlayer, before: Lineup, after: Lineup): Result<Replacements> {
  const empty = project(rest, priority);
  if (empty.status === "unavailable") return empty;
  const without = empty.value;
  const slots = league.slots.map(s => s.type);
  const roles = (p: ImpactPlayer) => compatibleActiveSlotTypes(p.eligibility, slots);
  const wanted = new Set([...roles(outgoing), ...roles(incoming)]);
  const alternatives = league.wire.flatMap(({ player, availability }) => {
    if (availability !== "available") return [];
    const positions = roles(player).filter(slot => wanted.has(slot));
    if (!positions.length) return [];
    const result = league.schedule.teams.includes(player.team)
      ? project([...rest, player], priority) : unavailable("missing_alternative_schedule", player.id);
    return [{ id: player.id, positions, result }];
  });

  function atPosition(slot: ActiveSlotType, withPlayer: Lineup): Position {
    const candidates = alternatives.filter(c => c.positions.includes(slot));
    const available = candidates.length;
    if (!available) return { slot, available, benchmarks: unavailable("no_eligible_free_agent") };
    const complete: { id: string; lineup: Lineup }[] = [];
    for (const { id, result } of candidates) {
      if (result.status === "unavailable") return { slot, available, benchmarks: result };
      complete.push({ id, lineup: result.value });
    }
    // Each metric is a separate counterfactual. Never combine multiple winners into a fictional free agent.
    const benchmarks = comparisonMetrics(league.rules).map(({ key, direction }) => {
      const sign = direction === "higher" ? 1 : -1;
      const best = complete.reduce((a, b) => sign * (b.lineup.totals[key] - a.lineup.totals[key]) > 0 ? b : a);
      const marginal = (lineup: Lineup) => sign * (lineup.totals[key] - without.totals[key]);
      return {
        metric: key, direction, alternativeId: best.id, alternativeTotals: best.lineup.totals,
        alternativeStarts: best.lineup.days.filter(d => d.starters.some(s => s.playerId === best.id)).length,
        playerMarginal: marginal(withPlayer), replacementMarginal: marginal(best.lineup),
        aboveReplacement: sign * (withPlayer.totals[key] - best.lineup.totals[key]),
      };
    });
    return { slot, available, benchmarks: { status: "available", value: benchmarks } };
  }
  return { status: "available", value: { without,
    outgoing: roles(outgoing).map(slot => atPosition(slot, before)),
    incoming: roles(incoming).map(slot => atPosition(slot, after)),
  } };
}
