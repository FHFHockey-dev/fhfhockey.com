import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import { rosterImpact, type ImpactSide, type SideResult } from "./impact";
import type { Lineup } from "./lineup";
import { matchPlayers, type EnteredPlayer, type Picks, type Unclear } from "./match";
import { metricApplies, primitive } from "./metrics";
import type { ImpactRead } from "./read";
import type { ImpactPlayer, ScoringRules } from "./types";
import { comparableDates, type SkippedDate } from "./window";

export type EnteredTeam = { id: string; players: EnteredPlayer[]; capacity: number | null; give: string[]; drop: string[]; priority?: string };
export type CompareInput = { read: ImpactRead; now: string; timeZone: string; rules: ScoringRules; slots: Record<string, number>;
  teams: [EnteredTeam, EnteredTeam]; listed: EnteredPlayer[]; picks: Picks };
export type TeamView = { id: string; name: (playerId: string) => string; unclear: Unclear[] } & (
  | { blockedByPlayers: true } | { blockedByPlayers: false; result: SideResult; goalieStarts: { before: number | null; after: number | null } });
export type Comparison =
  | { status: "blocked"; reason: "mixed_editions" | "no_projections" | "no_dates" | "stats_unprojected"; skipped: SkippedDate[]; stats: string[] }
  | { status: "ready"; dates: string[]; skipped: SkippedDate[]; teams: [TeamView, TeamView]; listedUnclear: Unclear[];
    /** Scored stats FORGE never projects. Points show the supported part without them; a category among them has no result. */
    without: string[] };

/** FORGE has no goalie-loss projection. Like RSO, points leave it out and say so; any other gap stays unknown. */
const NEVER_PROJECTED = new Set(["L"]);

function projected(read: ImpactRead, key: string) {
  const parts = key === "SV%" ? ["SV", "SA"] : key === "GAA" ? ["GA", "MIN"] : key === "PTS" ? ["PTS"] : [key];
  return Object.values(read.perGame).some(days => Object.values(days).some(stats => {
    const sample = { from: read.from, through: read.through, games: 1, source: "FORGE", stats };
    return parts.every(part => primitive(sample, part) !== null) || key === "PTS" && primitive(sample, "G") !== null && primitive(sample, "A") !== null;
  }));
}

/** Everything both teams share is settled once here: the read, its edition, the dates, the scoring and the slots. */
export function compareOffer({ read, now, timeZone, rules, slots, teams, listed, picks }: CompareInput): Comparison {
  const blocked = (reason: Extract<Comparison, { status: "blocked" }>["reason"], skipped: SkippedDate[] = [], stats: string[] = []): Comparison => ({ status: "blocked", reason, skipped, stats });
  if (read.edition.status === "mixed") return blocked("mixed_editions");
  if (read.edition.status === "none") return blocked("no_projections");
  const matches = teams.map(team => matchPlayers(team.players, read.catalog, picks)), wire = matchPlayers(listed, read.catalog, picks);
  const known = [...matches.flatMap(match => [...match.matched.values()]), ...wire.matched.values()];
  const { dates, skipped } = comparableDates({ from: read.from, through: read.through, asOf: Date.parse(now) > Date.parse(read.asOf) ? now : read.asOf, timeZone,
    teams: new Set(known.map(player => player.team)), games: read.games, forecastDates: new Set(read.forecastDates) });
  if (!dates.length) return blocked("no_dates", skipped);

  const scored = rules.metrics.filter(metric => rules.scoring === "categories" || metric.weight !== 0), without = scored.filter(metric => !projected(read, metric.key)).map(metric => metric.key);
  if (rules.scoring === "points" && without.some(key => !NEVER_PROJECTED.has(key)) || without.length === scored.length) return blocked("stats_unprojected", skipped, without);
  const counted = { ...rules, metrics: scored.filter(metric => !without.includes(metric.key)) };

  const open = new Set(dates), side = (index: number): ImpactSide => {
    const team = teams[index], { matched } = matches[index], ids = (keys: string[]) => keys.map(key => matched.get(key)?.id ?? `unclear:${key}`);
    return { id: team.id, players: [...matched.values()], capacity: team.capacity, give: ids(team.give), drop: ids(team.drop), priority: team.priority };
  };
  const names = new Map(known.map(player => [player.id, player.name])), name = (id: string) => names.get(id) ?? id;
  const sides = [side(0), side(1)] as [ImpactSide, ImpactSide];
  const results = rosterImpact({ league: { rules: counted, slots: expandActiveSlots(slots).activeSlots,
    schedule: { teams: read.teams, games: read.games.filter(game => open.has(game.date) && game.status === "scheduled").map(({ date, team }) => ({ date, team })) } },
    rates: { source: "FORGE", from: read.from, through: read.through, perStart: {}, perGame: read.perGame, leaveOutMissing: true }, sides, listed: [...wire.matched.values()] });
  const goalies = new Set(known.filter(player => isGoalie(rules, player)).map(player => player.id));
  const chance = (lineup: Lineup) => lineup.days.reduce<number | null>((sum, day) => day.starters.reduce<number | null>((total, { playerId }) => {
    if (total === null || !goalies.has(playerId)) return total;
    const value = read.startChance[playerId]?.[day.date];
    return typeof value === "number" ? total + value : null;
  }, sum), 0);
  return { status: "ready", dates, skipped, without, listedUnclear: wire.unclear, teams: teams.map((team, index): TeamView => {
    const { unclear } = matches[index], other = matches[1 - index].unclear, traded = other.some(row => teams[1 - index].give.includes(row.key));
    // An unclear player on this roster, or coming to it, leaves this team without a result; the other team's bystanders don't.
    if (unclear.length || traded) return { id: team.id, name, unclear, blockedByPlayers: true };
    const result = results[index], impact = result.status === "available" ? result.value : null;
    return { id: team.id, name, unclear, blockedByPlayers: false, result, goalieStarts: impact ? { before: chance(impact.before), after: chance(impact.after) } : { before: null, after: null } };
  }) as [TeamView, TeamView] };
}
const isGoalie = (rules: ScoringRules, player: ImpactPlayer) => metricApplies(rules, player, "SV") === true;
