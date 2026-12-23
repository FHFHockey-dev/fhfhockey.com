import { datesBetween } from "lib/rosterScheduleOptimizer/planningDates";
import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import { countStarts, netStarts, startChance } from "lib/rosterScheduleOptimizer/startCounts";
import { rosterImpact, type ImpactSide, type SideResult } from "./impact";
import { lineupEvaluator, type Lineup, type Rates } from "./lineup";
import { matchPlayers, type EnteredPlayer, type Picks, type Unclear } from "./match";
import { comparisonMetrics, metricApplies, primitive, ratioMetric } from "./metrics";
import type { ImpactRead } from "./read";
import type { ImpactPlayer, LineupLeague, ScoringRules } from "./types";
import { comparableDates, type SkippedDate } from "./window";

export type EnteredTeam = { id: string; players: EnteredPlayer[]; capacity: number | null; give: string[]; drop: string[]; priority?: string };
export type CompareInput = { read: ImpactRead; now: string; timeZone: string; rules: ScoringRules; slots: Record<string, number>;
  teams: [EnteredTeam, EnteredTeam]; listed: EnteredPlayer[]; picks: Picks };
/** RSO's own count (TJ #342): skater starts are whole, a goalie's go by the chance to start and are never added to those. A game
 * whose chance is unknown, or conflicts with a teammate's, is in `unknown` (`playerId:date|team`) and in neither figure. */
export type Starts = ReturnType<typeof countStarts>;
/** Projected goalie starts gained, and the goalies whose unknown chance is on one side only, by RSO's rule. */
export function goalieStartsChange(before: Starts, after: Starts) {
  const side = (starts: Starts) => ({ activeGames: 0, starts }), { goalieStarts, unknownPlayerIds } = netStarts(side(after), side(before));
  return { value: goalieStarts, partial: unknownPlayerIds.length > 0 };
}
/** One goalie's known starts in a lineup; `partial` when some of that goalie's games have no known chance. */
export function goalieStartsOf({ goalieGames, unknown }: Starts, playerId: string) {
  const own = (key: string) => key.startsWith(`${playerId}:`);
  return { value: Object.entries(goalieGames).reduce((sum, [key, chance]) => own(key) ? sum + chance : sum, 0), partial: unknown.some(own) };
}
export type TeamView = { id: string; name: (playerId: string) => string; unclear: Unclear[] } & (
  | { blockedByPlayers: true } | { blockedByPlayers: false; result: SideResult; starts: { before: Starts | null; after: Starts | null };
    /** `playerId|date` of every goalie game here whose start chance isn't known. */ noChance: Set<string> });
/** `asked` is every date in the visitor's window and `offDays` those without an NHL game; a result covers `dates` of the rest. `covered` is the dates FORGE has projections for
 * that nothing else rules out: more than half of those lost to a moving player's gaps means no result (TJ #437). */
export type Comparison =
  | { status: "blocked"; reason: "mixed_editions" | "no_projections" | "no_dates" | "too_few_dates" | "stats_unprojected"; asked: number; offDays: string[]; covered: number; skipped: SkippedDate[]; stats: string[] }
  | { status: "ready"; asked: number; offDays: string[]; dates: string[]; skipped: SkippedDate[]; teams: [TeamView, TeamView]; listedUnclear: Unclear[];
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

/** The dates a traded or dropped player plays without a projection. The change is about these players, so such a date can't be compared. */
function unprojectedDates(league: LineupLeague, rates: Rates, moving: ImpactPlayer[], noChance: (player: ImpactPlayer, date: string) => boolean): SkippedDate[] {
  // Any counted metric will do: a missing projection doesn't depend on which one picks the lineup.
  const project = lineupEvaluator(league, rates), any = comparisonMetrics(league.rules).find(metric => !ratioMetric(metric.key))?.key ?? "";
  const names = new Map<string, string[]>(), unknown = new Map<string, string[]>();
  for (const player of moving) {
    const alone = project([player], any);
    for (const { date } of alone.status === "available" ? alone.value.unprojected ?? [] : []) {
      names.set(date, [...names.get(date) ?? [], player.name]);
      if (noChance(player, date)) unknown.set(date, [...unknown.get(date) ?? [], player.name]);
    }
  }
  return [...names].map(([date, players]) => ({ date, reason: "player_unprojected", players, ...(unknown.has(date) ? { noChance: unknown.get(date) } : {}) }));
}

/** Everything both teams share is settled once here: the read, its edition, the dates, the scoring and the slots. */
export function compareOffer({ read, now, timeZone, rules, slots, teams, listed, picks }: CompareInput): Comparison {
  const asked = datesBetween(read.from, read.through).length;
  let covered = 0, offDays: string[] = [];
  const blocked = (reason: Extract<Comparison, { status: "blocked" }>["reason"], skipped: SkippedDate[] = [], stats: string[] = []): Comparison => ({ status: "blocked", reason, asked, offDays, covered, skipped, stats });
  if (read.edition.status === "mixed") return blocked("mixed_editions");
  if (read.edition.status === "none") return blocked("no_projections");
  const matches = teams.map(team => matchPlayers(team.players, read.catalog, picks)), wire = matchPlayers(listed, read.catalog, picks);
  const known = [...matches.flatMap(match => [...match.matched.values()]), ...wire.matched.values()];
  const { dates: open, offDays: idle, skipped: closed } = comparableDates({ from: read.from, through: read.through, asOf: Date.parse(now) > Date.parse(read.asOf) ? now : read.asOf, timeZone,
    teams: new Set(known.map(player => player.team)), games: read.games, forecastDates: new Set(read.forecastDates), scheduleComplete: read.scheduleComplete });
  covered = open.length; offDays = idle;
  if (!covered) return blocked("no_dates", closed);

  const scored = rules.metrics.filter(metric => rules.scoring === "categories" || metric.weight !== 0), without = scored.filter(metric => !projected(read, metric.key)).map(metric => metric.key);
  if (rules.scoring === "points" && without.some(key => !NEVER_PROJECTED.has(key)) || without.length === scored.length) return blocked("stats_unprojected", closed, without);
  const counted = { ...rules, metrics: scored.filter(metric => !without.includes(metric.key)) };

  const rates: Rates = { source: "FORGE", from: read.from, through: read.through, perStart: {}, perGame: read.perGame, leaveOutMissing: true };
  const leagueOn = (days: string[]) => ({ rules: counted, slots: expandActiveSlots(slots).activeSlots,
    schedule: { teams: read.teams, games: read.games.filter(game => days.includes(game.date) && game.status === "scheduled").map(({ date, team }) => ({ date, team })) } });
  // One window for all four lineups: a gap in one moving player's projections takes the date from both teams, before and after.
  const moving = teams.flatMap((team, index) => [...team.give, ...team.drop].flatMap(key => matches[index].matched.get(key) ?? []));
  const chanceOf = (player: ImpactPlayer, date: string) => read.startChance[player.id]?.[date] ?? null;
  const noChance = (player: ImpactPlayer, date: string) => isGoalie(rules, player) && startChance(chanceOf(player, date)) === null;
  const gaps = unprojectedDates(leagueOn(open), rates, moving, noChance), gone = new Set(gaps.map(gap => gap.date));
  const dates = open.filter(date => !gone.has(date)), skipped = [...closed, ...gaps].sort((a, b) => a.date.localeCompare(b.date));
  if (!dates.length) return blocked("no_dates", skipped);
  if (gaps.length * 2 > covered) return blocked("too_few_dates", skipped);

  const side = (index: number): ImpactSide => {
    const team = teams[index], { matched } = matches[index], ids = (keys: string[]) => keys.map(key => matched.get(key)?.id ?? `unclear:${key}`);
    return { id: team.id, players: [...matched.values()], capacity: team.capacity, give: ids(team.give), drop: ids(team.drop), priority: team.priority };
  };
  const names = new Map(known.map(player => [player.id, player.name])), name = (id: string) => names.get(id) ?? id;
  const sides = [side(0), side(1)] as [ImpactSide, ImpactSide];
  const results = rosterImpact({ league: leagueOn(dates), rates, sides, listed: [...wire.matched.values()] });
  const players = new Map(known.map(player => [player.id, player]));
  const crease = leagueOn(dates).slots.filter(slot => slot.type === "G").length;
  /** Goalies FORGE left without a projection aren't in the lineup's totals, but one who would fill an open G slot still starts by
   * his own chance, as RSO counts him: a confirmed start counts, an unknown one stays unknown. With more of them than open slots,
   * they go in RSO's order: active before bench, then as the roster lists them. */
  const openCrease = (lineup: Lineup) => dates.flatMap(date => {
    const left = (lineup.unprojected ?? []).filter(row => row.date === date).map(row => players.get(row.playerId)!).filter(player => isGoalie(rules, player));
    const filled = lineup.days.find(day => day.date === date)?.starters.filter(row => isGoalie(rules, players.get(row.playerId)!)).length ?? 0;
    return left.sort((a, b) => Number(a.status !== "active") - Number(b.status !== "active")).slice(0, Math.max(0, crease - filled)).map(player => ({ date, playerId: player.id }));
  });
  const startsOf = (lineup: Lineup): Starts => countStarts([...lineup.days.flatMap(({ date, starters }) => starters.map(({ playerId }) => ({ date, playerId }))), ...openCrease(lineup)].map(({ date, playerId }) => {
    const player = players.get(playerId)!;
    return { player: { id: playerId, playerClass: isGoalie(rules, player) ? "goalie" as const : "skater" as const, teamAbbreviation: player.team }, game: { id: `${date}|${player.team}` }, forecast: chanceOf(player, date) };
  }));
  const unknownChances = (lineups: (Lineup | null)[]) => new Set(lineups.flatMap(lineup => lineup?.unprojected ?? []).filter(row => noChance(players.get(row.playerId)!, row.date)).map(row => `${row.playerId}|${row.date}`));
  return { status: "ready", asked, offDays, dates, skipped, without, listedUnclear: wire.unclear, teams: teams.map((team, index): TeamView => {
    const { unclear } = matches[index], other = matches[1 - index].unclear, traded = other.some(row => teams[1 - index].give.includes(row.key));
    // An unclear player on this roster, or coming to it, leaves this team without a result; the other team's bystanders don't.
    if (unclear.length || traded) return { id: team.id, name, unclear, blockedByPlayers: true };
    const result = results[index], after = result.status === "available" ? result.value.after : null;
    return { id: team.id, name, unclear, blockedByPlayers: false, result, starts: { before: result.before && startsOf(result.before), after: after && startsOf(after) }, noChance: unknownChances([result.before, after]) };
  }) as [TeamView, TeamView] };
}
const isGoalie = (rules: ScoringRules, player: ImpactPlayer) => metricApplies(rules, player, "SV") === true;
