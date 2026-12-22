import { compatibleActiveSlotTypes } from "lib/rosterScheduleOptimizer/eligibility";
import type { Result } from "lib/tradeValue/contracts";
import { lineupEvaluator, playable, unavailable, type EvaluateLineup, type Lineup, type Rates } from "./lineup";
import { comparisonMetrics, ratioMetric } from "./metrics";
import { replacementValues, type Position } from "./replacement";
import type { ImpactPlayer, LineupLeague } from "./types";

/** Both teams' best legal lineups before and after an entered offer of any size, on one league, calendar and rate card. */
export type ImpactSide = {
  id: string; players: ImpactPlayer[];
  /** Most players the roster may hold, reserves included. Null is unknown. */
  capacity: number | null;
  give: string[]; drop: string[];
  /** Category leagues: which counted category picks between lineups with the same number of starts. */
  priority?: string;
};
export type ImpactInput = {
  league: LineupLeague & { schedule: { teams: string[] } }; rates: Rates; sides: [ImpactSide, ImpactSide];
  /** Free agents the visitor listed. Listing one never says he is available. */
  listed: ImpactPlayer[];
};
export type ImpactIssue =
  | { code: "limit_unknown" } | { code: "over_limit_before"; count: number } | { code: "drops_needed"; count: number; after: number; limit: number }
  | { code: "bad_offer" } | { code: "priority_needed" } | { code: "missing_projection"; playerId: string; date: string } | { code: "lineup"; detail: string };
export type Meter = { metric: string; direction: "higher" | "lower"; ratio: boolean; before: number | null; after: number | null; delta: number | null };
export type StartChange = { playerId: string; before: number; after: number; why: "traded_in" | "traded_away" | "dropped" | "moved" };
export type OpenSpot = { best: { playerId: string; metric: string; delta: number; starts: number } | null; skipped: { playerId: string; reason: "on_a_roster" | "no_projection" | "no_slot" }[] };
export type TeamImpact = {
  before: Lineup; after: Lineup; meters: Meter[]; starts: { before: number; after: number }; changes: StartChange[];
  space: { limit: number; before: number; after: number; open: number };
  /** The best listed free agent added to an open spot. Shown apart, never part of `after`. */
  openSpot: OpenSpot | null;
  /** Each traded player against the best listed free agent in that player's own empty spot, per slot and metric. */
  replacement: { playerId: string; incoming: boolean; positions: Result<Position[]> }[];
  /** Players with no projection on some dates, left out before and after alike. */
  leftOut: { playerId: string; date: string }[];
};
export type SideResult = { id: string; before: Lineup | null } & (
  | { status: "available"; value: TeamImpact } | { status: "unavailable"; issues: ImpactIssue[] });

const startsOf = (lineup: Lineup) => {
  const starts = new Map<string, number>();
  for (const day of lineup.days) for (const { playerId } of day.starters) starts.set(playerId, (starts.get(playerId) ?? 0) + 1);
  return starts;
};

export function rosterImpact({ league, rates, sides, listed }: ImpactInput): [SideResult, SideResult] {
  const project = lineupEvaluator(league, rates);
  const metrics = comparisonMetrics(league.rules);
  const counted = metrics.filter(metric => !ratioMetric(metric.key));
  const owned = new Set(sides.flatMap(side => side.players.map(player => player.id)));
  const unique = owned.size === sides[0].players.length + sides[1].players.length;
  // Replacement compares totals, so it reads the counted categories only.
  const benchmarkLeague = { ...league, rules: { ...league.rules, metrics: league.rules.metrics.filter(metric => !ratioMetric(metric.key)) },
    wire: listed.filter(player => !owned.has(player.id)).map(player => ({ player, availability: "available" as const })) };
  /** A listed free agent with a missing date is unknown, never the zero that leaving him out would show. */
  const listedIds = new Set(listed.map(player => player.id));
  const strict: EvaluateLineup = (roster, priority) => {
    const result = project(roster, priority);
    const gap = result.status === "available" && result.value.unprojected?.find(row => listedIds.has(row.playerId) && !owned.has(row.playerId));
    return gap ? unavailable("missing_per_start_stats", gap.playerId, gap.date) : result;
  };

  return sides.map((side, index): SideResult => {
    const other = sides[1 - index], fail = (issues: ImpactIssue[], before: Lineup | null = null): SideResult => ({ id: side.id, before, status: "unavailable", issues });
    const mine = new Set(side.players.map(player => player.id)), theirs = new Map(other.players.map(player => [player.id, player]));
    const ids = [...side.give, ...side.drop];
    if (!unique || !side.give.length && !other.give.length || new Set(ids).size !== ids.length || ids.some(id => !mine.has(id))
      || new Set(other.give).size !== other.give.length || other.give.some(id => !theirs.has(id))) return fail([{ code: "bad_offer" }]);
    const priority = league.rules.scoring === "points" ? "FP" : side.priority;
    if (!priority || !counted.some(metric => metric.key === priority)) return fail([{ code: "priority_needed" }]);

    const hold = project(side.players, priority);
    if (hold.status === "unavailable") return fail([{ code: "lineup", detail: hold.reasons.join(" ") }]);
    const before = hold.value;
    if (side.capacity === null) return fail([{ code: "limit_unknown" }], before);
    if (side.players.length > side.capacity) return fail([{ code: "over_limit_before", count: side.players.length - side.capacity }], before);
    const incoming = other.give.map(id => theirs.get(id)!);
    const roster = [...side.players.filter(player => !ids.includes(player.id)), ...incoming];
    // The visitor chooses every drop; none is suggested or assumed.
    if (roster.length > side.capacity) return fail([{ code: "drops_needed", count: roster.length - side.capacity, after: roster.length, limit: side.capacity }], before);
    const trade = project(roster, priority);
    if (trade.status === "unavailable") return fail([{ code: "lineup", detail: trade.reasons.join(" ") }], before);
    const after = trade.value;

    const leftOut = [...new Map([...before.unprojected ?? [], ...after.unprojected ?? []].map(row => [`${row.playerId}|${row.date}`, row])).values()]
      .sort((a, b) => a.date.localeCompare(b.date) || a.playerId.localeCompare(b.playerId));
    // The change is about these players, so a gap in one of their projections leaves nothing to compare.
    const moving = new Set([...ids, ...other.give]), gaps = leftOut.filter(row => moving.has(row.playerId));
    if (gaps.length) return fail(gaps.map(row => ({ code: "missing_projection", ...row })), before);

    const first = startsOf(before), second = startsOf(after);
    const why = (id: string): StartChange["why"] => side.give.includes(id) ? "traded_away" : side.drop.includes(id) ? "dropped" : other.give.includes(id) ? "traded_in" : "moved";
    const changes = [...new Set([...first.keys(), ...second.keys()])].map(playerId => ({ playerId, before: first.get(playerId) ?? 0, after: second.get(playerId) ?? 0, why: why(playerId) }))
      .filter(row => row.before !== row.after).sort((a, b) => a.after - a.before - (b.after - b.before) || a.playerId.localeCompare(b.playerId));
    const meters = metrics.map(({ key, direction }): Meter => {
      const ratio = ratioMetric(key), read = (lineup: Lineup) => ratio ? lineup.ratios?.[key]?.value ?? null : lineup.totals[key];
      const a = read(before), b = read(after);
      return { metric: key, direction, ratio, before: a, after: b, delta: a === null || b === null ? null : b - a };
    });
    const versus = (player: ImpactPlayer, isIncoming: boolean) => {
      if (!playable(player)) return { playerId: player.id, incoming: isIncoming, positions: unavailable("reserve_status") };
      if (!benchmarkLeague.wire.length) return { playerId: player.id, incoming: isIncoming, positions: unavailable("no_listed_free_agents") };
      const [all, lineup] = isIncoming ? [roster, after] as const : [side.players, before] as const;
      const result = replacementValues(benchmarkLeague, strict, priority, all.filter(row => row.id !== player.id), player, player, lineup, lineup);
      return { playerId: player.id, incoming: isIncoming, positions: result.status === "available" ? { status: "available" as const, value: result.value.incoming } : result };
    };
    const open = side.capacity - roster.length;
    return { id: side.id, before, status: "available", value: { before, after, meters, changes, leftOut,
      starts: { before: before.usable, after: after.usable }, space: { limit: side.capacity, before: side.players.length, after: roster.length, open },
      openSpot: open > 0 && listed.length ? bestForOpenSpot(league, strict, listed, owned, roster, after, priority, counted.find(metric => metric.key === priority)!.direction) : null,
      replacement: [...side.players.filter(player => side.give.includes(player.id)).map(player => versus(player, false)), ...incoming.map(player => versus(player, true))] } };
  }) as [SideResult, SideResult];
}

function bestForOpenSpot(league: ImpactInput["league"], project: EvaluateLineup, listed: ImpactPlayer[], owned: Set<string>, roster: ImpactPlayer[],
  after: Lineup, priority: string, direction: "higher" | "lower"): OpenSpot {
  const skipped: OpenSpot["skipped"] = [], slots = league.slots.map(slot => slot.type);
  let best: OpenSpot["best"] = null;
  for (const player of listed) {
    if (owned.has(player.id)) { skipped.push({ playerId: player.id, reason: "on_a_roster" }); continue; }
    if (!playable(player) || !compatibleActiveSlotTypes(player.eligibility, slots).length) { skipped.push({ playerId: player.id, reason: "no_slot" }); continue; }
    const added = project([...roster, player], priority);
    if (added.status === "unavailable") { skipped.push({ playerId: player.id, reason: "no_projection" }); continue; }
    const delta = added.value.totals[priority] - after.totals[priority], better = (value: number) => value * (direction === "higher" ? 1 : -1);
    if (!best || better(delta) > better(best.delta)) best = { playerId: player.id, metric: priority, delta, starts: startsOf(added.value).get(player.id) ?? 0 };
  }
  return { best, skipped };
}
