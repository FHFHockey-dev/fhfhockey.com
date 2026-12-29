import { reserveCodeOf, reserveParticipationUnknown } from "../rosterScheduleData/bridgeForecastWire";
import { weightedAssignment } from "../projections/weightedAssignment";
import { resolvePlanningContributions } from "../player-forecasts/planningContributions";
import { currentRsoUsePolicy } from "../player-forecasts/rsoUsePolicy";
import { summarizeContributionCoverage, type ResolvedContribution } from "../player-forecasts/contributions";
import { lineupPeriodAtDate, planningDay, planningDayEnd, planningDayStart, slateDay, undatedGameCutoff, zonedMidnight } from "./planningDates";
import { canEligibilityOccupySlot, normalizeEligibility } from "./eligibility";
import { expandActiveSlots } from "./slots";
import { lineupLockProblem } from "./lineupLocks";
import { acquisitionEffectiveAt, buildTimeline } from "./planningTimeline";
import { deferBenchDecisions, explainBenchDecisions, reserveBenchEvaluation, type BenchEvaluationBudget } from "./benchDecisions";
import { againstHold, comparablePointsDelta, gainIsConditional, partialNet, ratioCategoriesWorse, totalsComplete, type WithGoaliePoints } from "./pointsComparison";
import { missedSummary, gamesMissed, ruledOutGames } from "./ruledOut";
import { dropEligible, droppedOwnership, knownDropOrder, orderDropCandidates, providerListsOut, reservedPlayerIds, userMarkedDrop } from "./retention";
import { byProvenStarts, compareStarts, countStarts, goalieChoicesFor, goalieRanks, netGamesOf, netStarts, PLANNED_START_PROBABILITY, START_MASS_TOLERANCE, START_TOLERANCE, settledStarts, startChance, startChances, startValue, withStarts, type NetStarts, type WithStartCounts } from "./startCounts";
import { buildStreamingChains, chainFromPlan, type StreamingPlanWithAlternatives } from "./streamingChain";
import { keepOptions, planFacts, type KeepOption, type PlanFacts } from "./planFacts";
import type { ContributionPlanningSnapshot, ForecastExclusionReason, ForecastOpportunityExclusion, GameForecast, PlanEvaluation, PlanIntent, PlanStep, PlanningAssignment, PlanningGame, PlanningObjective, PlanningPlayer, PlanningResult, PlanningSnapshot, ScoringCategory, StatLine } from "./planningTypes";

export type PlanningSearchOptions = { maxEvaluations?: number; beamWidth?: number; maxCandidates?: number; maxSteps?: number; timeBudgetMs?: number; maxBenchEvaluations?: number;
  /** Hold and the best one-spot plan only: an early legal answer while the full search runs (blueprint B06). */
  firstAnswer?: boolean };
type Play = { player: PlanningPlayer; game: PlanningGame; forecast: GameForecast | null; gamesCount?: number; /** Weekly goalie: his known start chances summed; null when none is known. */ startChance?: number | null;
  /** Weekly points leagues: the points of his games that have a projection, when at least one of the week's does not. */
  supported?: number; /** His team's one confirmed starter is someone else: a known 0 (settledStarts). */ settled?: boolean };
const finite = (value: number | null | undefined): value is number => value !== null && value !== undefined && Number.isFinite(value);
type CoverageIssue = NonNullable<PlanEvaluation["recommendation"]>["unresolved"][number];
function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, stableValue(item)]));
  return value;
}
function conflictFingerprint(value: unknown): string {
  let hash = 0;
  for (const char of JSON.stringify(stableValue(value))) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
  return (hash >>> 0).toString(36);
}
export function sanitizeForecastInputs<T extends ContributionPlanningSnapshot>(snapshot: T): T {
  // A schedule has one row per side. Only identical rows repeat an opportunity.
  const seenGames = new Set<string>();
  const games = snapshot.games.filter(game => {
    const key = JSON.stringify([game.id, game.teamAbbreviation, game.date, game.startsAt, game.scheduleRevision,
      game.opponent, game.home, game.status]);
    if (seenGames.has(key)) return false;
    seenGames.add(key);
    return true;
  });
  if (games.length !== snapshot.games.length) snapshot = { ...snapshot, games };
  const groups = new Map<string, GameForecast[]>();
  for (const forecast of snapshot.forecasts) {
    const key = `${forecast.playerId}:${forecast.gameId}`;
    groups.set(key, [...(groups.get(key) ?? []), forecast]);
  }
  const forecasts: GameForecast[] = [];
  const conflicts = [...(snapshot.forecastInputExclusions ?? [])];
  for (const [, rows] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    if (rows.length > 1 && new Set(rows.map(row => JSON.stringify(stableValue(row)))).size > 1) {
      const row = rows[0];
      if (!conflicts.some(item => item.gameId === row.gameId && item.playerId === row.playerId
        && item.reasons.includes("conflicting_forecast"))) conflicts.push({ gameId: row.gameId,
        playerId: row.playerId, reasons: ["conflicting_forecast"] });
    } else forecasts.push(rows[0]);
  }
  if (forecasts.length === snapshot.forecasts.length && conflicts.length === (snapshot.forecastInputExclusions?.length ?? 0)) return snapshot;
  return { ...snapshot, forecasts, forecastInputExclusions: conflicts.sort((a, b) =>
    a.gameId.localeCompare(b.gameId) || (a.playerId ?? "").localeCompare(b.playerId ?? "")) };
}
const time = (value: string) => Date.parse(value);
const gameTime = (game: PlanningGame, zone: string) => game.startsAt ?? zonedMidnight(game.date, zone);
const eligibleGame = (game: PlanningGame, snapshot: PlanningSnapshot) => game.startsAt
  ? time(game.startsAt) > time(snapshot.context.asOf)
  : game.date > undatedGameCutoff(snapshot.context.asOf, snapshot.context.timeZone);
const preferredGoalieDate = (date: string, intent: PlanIntent) => {
  const weekday = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7 + 1;
  const early = weekday <= (intent.goalieSplit === "mon_wed" ? 3 : 4);
  return intent.goalieWindow === "any" || (intent.goalieWindow === "early" ? early : !early);
};

function categoryValue(stats: StatLine, category: ScoringCategory): number | null {
  const numerator = stats[category.numerator ?? category.key];
  if (!finite(numerator)) return null;
  if (!category.denominator) return numerator * (category.multiplier ?? 1);
  const denominator = stats[category.denominator];
  return finite(denominator) && denominator > 0 ? numerator / denominator * (category.multiplier ?? 1) : null;
}
/** False when a ratio's banked parts are missing or incomplete, so its season-to-date share is unknown rather than zero
 * (TJ #334). Nothing (or only zeros) banked is a real zero only until the matchup period's first rostered game. */
function ratioBankKnown(snapshot: PlanningSnapshot, category: ScoringCategory): boolean {
  if (!category.denominator) return true;
  const parts = [snapshot.realized[category.numerator ?? category.key], snapshot.realized[category.denominator]];
  if (parts.every(finite)) return true;
  if ([...parts, snapshot.realized[category.key]].some(value => finite(value) && value !== 0)) return false;
  const { startDate, asOf } = snapshot.context;
  const start = (snapshot.matchupWeeks ?? []).filter(week => week.startDate <= startDate && startDate <= week.endDate).map(week => week.startDate).sort()[0] ?? startDate;
  if (start < planningDay(asOf)) return false;
  const teams = new Set(snapshot.roster.flatMap(entry => snapshot.players.find(player => player.id === entry.playerId)?.teamAbbreviation ?? []));
  return !snapshot.games.some(game => game.date >= start && teams.has(game.teamAbbreviation)
    && (game.status === "live" || game.status === "final" || !!game.startsAt && time(game.startsAt) <= time(asOf)));
}
/** A native-unit partial order, never a cross-category utility or global rank. */
function categoryRelation(a: Array<number | null>, b: Array<number | null>, categories: ScoringCategory[]) {
  if (!categories.length || a.length !== categories.length || b.length !== categories.length
    || !a.every(finite) || !b.every(finite)) return "unknown";
  let better = false, worse = false;
  categories.forEach((category, index) => {
    if (a[index] === b[index]) return;
    if (category.direction === "higher" ? a[index]! > b[index]! : a[index]! < b[index]!) better = true;
    else worse = true;
  });
  return better && worse ? "tradeoff" : better ? "better" : worse ? "worse" : "equal";
}
function opponentStats(snapshot: PlanningSnapshot): StatLine | null {
  if (!snapshot.opponent || snapshot.opponent.remaining === null) return null;
  const { realized, remaining } = snapshot.opponent;
  // A component missing on either side is unknown, never banked-only (FR9-D1).
  const stats: StatLine = {};
  for (const key of new Set([...Object.keys(realized), ...Object.keys(remaining)])) {
    const banked = realized[key], rest = remaining[key];
    stats[key] = finite(banked) && finite(rest) ? banked + rest : null;
  }
  return stats;
}
type Applicability = Record<"skater" | "goalie", Set<string>> & { /** Per class, scored stats left out of its points (points leagues). */ unprojected?: Record<"skater" | "goalie", Set<string>> };
/** Scored stats no projection source models: FORGE has no regulation or overtime loss split, takeaways or giveaways, and a `YAHOO_STAT_` key is a
 * Yahoo stat we can't map. Any other gap is one player's or one read's and leaves his points unknown. */
const NEVER_PROJECTED = new Set(["LOSSES_GOALIE", "OTL_GOALIE", "TAKEAWAYS", "GIVEAWAYS"]);
const neverProjected = (key: string) => NEVER_PROJECTED.has(key) || key.startsWith("YAHOO_STAT_");
/** Floating-point slack for a team-game's summed start probabilities (unrounded since W2-8 D2). */
const GOALIE_STATS = new Set(["SAVES_GOALIE", "GOALS_AGAINST_GOALIE", "WINS_GOALIE", "LOSSES_GOALIE", "OTL_GOALIE", "SHUTOUTS_GOALIE", "SHOTS_AGAINST_GOALIE", "GAMES_STARTED", "GOALIE_MINUTES", "SAVES", "GOALSAGAINST", "SHOTSAGAINST", "WINS", "SHUTOUTS", "GAA", "SV%", "SAVE_PERCENTAGE"]);
function statApplicability(snapshot: PlanningSnapshot): Applicability {
  const playerClass = new Map(snapshot.players.map(player => [player.id, player.playerClass]));
  const result: Applicability = { skater: new Set(), goalie: new Set() };
  for (const forecast of snapshot.forecasts) {
    const kind = playerClass.get(forecast.playerId);
    if (kind) for (const [key, value] of Object.entries(forecast.stats)) if (finite(value)) result[kind].add(key);
  }
  const gaps = unprojectedStats(snapshot);
  if (!gaps.length) return result;
  // A class keeps a gap as a requirement when nothing else it scores is left: its points then stay unknown, never 0.
  const scored = Object.entries(snapshot.rules.scoring.weights).filter(([key, weight]) => weight !== 0 && !gaps.includes(key)).map(([key]) => key);
  const left = (kind: "skater" | "goalie") => new Set(scored.some(key => applies(key, kind, result)) ? gaps : []);
  return { ...result, unprojected: { skater: left("skater"), goalie: left("goalie") } };
}
/** Points leagues: the scored stats left out of every projected total because nothing projects them (TJ #331). The points shown
 * are the supported part, and each surface names these stats beside it. */
export function unprojectedStats(snapshot: Pick<PlanningSnapshot, "rules" | "forecasts">): string[] {
  const { mode, weights } = snapshot.rules.scoring;
  const gaps = mode === "points" ? Object.entries(weights).filter(([key, weight]) => weight !== 0 && neverProjected(key)).map(([key]) => key) : [];
  return gaps.filter(key => !snapshot.forecasts.some(forecast => finite(forecast.stats[key]))).sort();
}
function applies(key: string, kind: "skater" | "goalie", applicability: Applicability): boolean {
  if (applicability.unprojected?.[kind].has(key)) return false;
  if (GOALIE_STATS.has(key.toUpperCase())) return kind === "goalie";
  return applicability[kind].has(key) || !applicability.skater.has(key) && !applicability.goalie.has(key);
}
/** VORP S2 later-impact scenario (contract v1 §6). Rows marked with this use are in-memory scenario rates, never
 * native forecasts: they are refused everywhere except inside `evaluateScenarioPlan`, the only setter below. */
export const LATER_IMPACT_USE = "later_impact_informational";
let scenarioUse: typeof LATER_IMPACT_USE | null = null;
const scenarioMark = (forecast: GameForecast | null) => (forecast as { scenarioUse?: unknown } | null)?.scenarioUse;
export function forecastAllows(forecast: GameForecast | null, key: string, use: "assignment" | "totals" | "comparison" | "conditionalTieBreak"): boolean {
  if (use !== "conditionalTieBreak" && forecast?.conditioning !== "unconditional") return false;
  if (scenarioUse || scenarioMark(forecast) !== undefined) return scenarioUse !== null && scenarioMark(forecast) === scenarioUse && use !== "conditionalTieBreak";
  return (forecast?.contributions ? forecast.contributions[key]?.allowedUses[use] : (forecast?.targetAllowedUses?.[key] ?? forecast?.allowedUses)?.[use]) === true;
}
export function assignmentStats(forecast: GameForecast): StatLine {
  return forecast.assignmentStats ?? forecast.stats;
}
export type GameForecastPoints = { expected: number | null; ifStarts: number | null; ifDresses?: number };
/** Readback of an already admitted forecast. This does not resolve or approve sources. */
export function gameForecastPoints(snapshot: PlanningSnapshot, forecast: GameForecast, applicability = statApplicability(snapshot),
  player = snapshot.players.find(row => row.id === forecast.playerId)): GameForecastPoints {
  const unavailable: GameForecastPoints = { expected: null, ifStarts: null };
  if (!player || snapshot.rules.scoring.mode !== "points") return unavailable;
  const weights = Object.entries(snapshot.rules.scoring.weights)
    .filter(([key, weight]) => weight !== 0 && applies(key, player.playerClass, applicability));
  if (!weights.length || weights.some(([, weight]) => !finite(weight))) return unavailable;
  const sum = (valueFor: (key: string) => number | null | undefined): number | null => {
    let total = 0;
    for (const [key, weight] of weights) {
      const value = valueFor(key);
      if (!finite(value)) return null;
      total += value * weight;
    }
    return finite(total) ? total : null;
  };
  const totalsApproved = weights.every(([key]) => forecastAllows(forecast, key, "totals"));
  // An admitted FORGE reserve line can describe a player's game conditional on participation.
  // Rejected rows lose conditionalStats. A target review on a non-bridge row governs its own values.
  const reserve = !forecast.targetAllowedUses && !forecast.contributions && forecast.issuedContext
    && reserveParticipationUnknown(reserveCodeOf(forecast));
  const conditional = reserve ? sum(key => forecast.conditionalStats?.[key]) : null;
  const expected = totalsApproved ? sum(key => forecast.stats[key]) : null;
  if (player.playerClass === "skater") {
    return conditional === null ? { expected, ifStarts: null } : { expected, ifStarts: null, ifDresses: conditional };
  }
  if (reserve || !totalsApproved) return { expected, ifStarts: conditional };
  const ifStarts = sum(key => {
    const contribution = forecast.contributions?.[key];
    if (forecast.contributions) return contribution?.basis === "per_start" ? contribution.conditionalMean : null;
    return forecast.conditionalStats?.[key];
  });
  return { expected, ifStarts };
}
/** Read each displayed game from the admitted snapshot, including games outside the selected lineup. */
export function gameForecastPointsReader(snapshot: PlanningSnapshot): (playerId: string, gameId: string) => GameForecastPoints {
  const applicability = statApplicability(snapshot);
  const players = new Map(snapshot.players.map(player => [player.id, player]));
  const forecasts = new Map(snapshot.forecasts.filter(row => !row.expiresAt || time(row.expiresAt) > time(snapshot.context.asOf))
    .map(row => [`${row.playerId}:${row.gameId}`, row]));
  return (playerId, gameId) => {
    const forecast = forecasts.get(`${playerId}:${gameId}`);
    return forecast ? gameForecastPoints(snapshot, forecast, applicability, players.get(playerId)) : { expected: null, ifStarts: null };
  };
}

export type PlayerRangeProjection = {
  games: { game: PlanningGame; points: GameForecastPoints }[];
  knownGames: number;
  total: number | null;
};

/** A player's own remaining NHL games, independent of fantasy slots, availability and swap search limits. */
export function playerRangeProjections(snapshot: PlanningSnapshot, read = gameForecastPointsReader(snapshot)) {
  const projections = new Map<string, PlayerRangeProjection>();
  if (snapshot.rules.scoring.mode !== "points") return projections;
  const schedule = new Map<string, PlanningGame[]>();
  for (const game of snapshot.games) {
    if (game.status !== "scheduled" || game.date < snapshot.context.startDate || game.date > snapshot.context.endDate || !eligibleGame(game, snapshot)) continue;
    const games = schedule.get(game.teamAbbreviation) ?? [];
    games.push(game);
    schedule.set(game.teamAbbreviation, games);
  }
  for (const player of snapshot.players) {
    const games = (schedule.get(player.teamAbbreviation ?? "") ?? []).map(game => ({ game, points: read(player.id, game.id) }));
    const known = games.flatMap(({ points }) => points.expected === null ? [] : [points.expected]);
    const out = providerListsOut(player);
    projections.set(player.id, { games, knownGames: out ? games.length : known.length,
      total: out && games.length ? 0 : known.length ? known.reduce((sum, points) => sum + points, 0) : null });
  }
  return projections;
}
/** `gameForecastPoints(...).expected` for many player-games of one resolved snapshot (applicability read once). */
export function forecastPointsReader(snapshot: PlanningSnapshot): (playerId: string, gameId: string) => number | null {
  const players = new Map(snapshot.players.map(player => [player.id, player]));
  const forecasts = new Map(snapshot.forecasts.filter(row => !row.expiresAt || time(row.expiresAt) > time(snapshot.context.asOf))
    .map(row => [`${row.playerId}:${row.gameId}`, row]));
  const applicability = statApplicability(snapshot);
  return (playerId, gameId) => {
    const player = players.get(playerId), forecast = forecasts.get(`${playerId}:${gameId}`);
    if (!player || !forecast || snapshot.rules.scoring.mode !== "points") return null;
    const weights = Object.entries(snapshot.rules.scoring.weights).filter(([key, weight]) => weight !== 0 && applies(key, player.playerClass, applicability));
    if (!weights.length || weights.some(([key, weight]) => !finite(weight) || !forecastAllows(forecast, key, "totals") || !finite(forecast.stats[key]))) return null;
    return weights.reduce((sum, [key, weight]) => sum + forecast.stats[key]! * weight, 0);
  };
}
/** One game of a player the provider lists Out (IR, IR-LT, IR-NR, O), for display only (TJ, 2026-11-16): greyed and
 * tagged "not counted", never read by an assignment, total, comparison or pick. `line`: his own admitted forecast's
 * expected points, the value that counts again once the provider clears him. `if_dresses`: a FORGE reserve line's
 * conditional line ("if he dresses"; a goalie's "if he starts"), kept apart because his participation is unknown or
 * confirmed out. `none`: no projection for the game. */
export type InjuredOutValue = { points: number | null; basis: "line" | "if_dresses" | "none" };
/** Reads a resolved (display) snapshot; returns null for a player the provider does not list Out, and for everyone
 * outside points leagues (a category league has no single value to grey out). */
export function injuredOutPointsReader(snapshot: PlanningSnapshot): (playerId: string, gameId: string) => InjuredOutValue | null {
  const players = new Map(snapshot.players.map(player => [player.id, player]));
  const forecasts = new Map(snapshot.forecasts.filter(row => !row.expiresAt || time(row.expiresAt) > time(snapshot.context.asOf))
    .map(row => [`${row.playerId}:${row.gameId}`, row]));
  const applicability = statApplicability(snapshot);
  return (playerId, gameId) => {
    const player = players.get(playerId);
    if (!player || !providerListsOut(player) || snapshot.rules.scoring.mode !== "points") return null;
    const forecast = forecasts.get(`${playerId}:${gameId}`);
    const weights = Object.entries(snapshot.rules.scoring.weights).filter(([key, weight]) => weight !== 0 && applies(key, player.playerClass, applicability));
    if (!forecast || !weights.length || weights.some(([, weight]) => !finite(weight))) return { points: null, basis: "none" };
    // gameForecastPoints(...).expected, with applicability read once for the snapshot.
    const expected = weights.every(([key]) => forecastAllows(forecast, key, "totals") && finite(forecast.stats[key]))
      ? weights.reduce((sum, [key, weight]) => sum + forecast.stats[key]! * weight, 0) : null;
    // A confirmed-out reserve row counts a real 0 (appearance 0); its "if he dresses" line is the one to show.
    if (finite(expected) && forecast.appearanceProbability !== 0) return { points: expected, basis: "line" };
    const line = forecast.conditionalStats;
    if (!line || weights.some(([key]) => !finite(line[key]))) return { points: null, basis: "none" };
    return { points: weights.reduce((sum, [key, weight]) => sum + line[key]! * weight, 0), basis: "if_dresses" };
  };
}
/** An Out player's remaining games in the range (as the planner counts them) and their display-only total. */
export type InjuredOutWeek = { games: number; points: number | null; basis: InjuredOutValue["basis"] | "mixed" };
/** Null when the provider does not list him Out or the league is not scored in points. `points` is null unless every
 * game has a value. */
export function injuredOutWeek(snapshot: PlanningSnapshot, playerId: string, read = injuredOutPointsReader(snapshot)): InjuredOutWeek | null {
  const player = snapshot.players.find(row => row.id === playerId);
  if (!player || !providerListsOut(player) || snapshot.rules.scoring.mode !== "points") return null;
  const values = snapshot.games.filter(game => game.teamAbbreviation === player.teamAbbreviation && ["scheduled", "live"].includes(game.status)
    && game.date >= snapshot.context.startDate && game.date <= snapshot.context.endDate && eligibleGame(game, snapshot))
    .map(game => read(playerId, game.id)!);
  const bases = new Set(values.map(value => value.basis));
  return { games: values.length, points: values.length && values.every(value => finite(value.points)) ? values.reduce((sum, value) => sum + value.points!, 0) : null,
    basis: bases.size > 1 ? "mixed" : values[0]?.basis ?? "none" };
}
/** True when his team is known and has no playable game left in the range. His schedule math stays a known 0, but that
 * 0 is not his ability: no drop surface ranks or nominates him on it (Astra, 2026-11-23). An unknown team is not "no
 * games", and an unknown value stays unknown (`playerValueKnown`). */
export function noGamesLeft(snapshot: PlanningSnapshot, player: PlanningPlayer): boolean {
  const out = ruledOutGames(snapshot);
  return !!player.teamAbbreviation && !snapshot.games.some(game => game.teamAbbreviation === player.teamAbbreviation && !out.has(`${player.id}:${game.id}`)
    && ["scheduled", "live"].includes(game.status) && game.date >= snapshot.context.startDate
    && game.date <= snapshot.context.endDate && eligibleGame(game, snapshot));
}
/** RSO ticket 2d: the league or roster inputs that are incomplete or unsupported, any of which leaves a lineup's
 * legality unconfirmed. Empty when the inputs are complete, so an illegal lineup then breaks a real rule (conflicting
 * locks, roster or slot limits). When inputs are missing, a real break may also exist but is reported only once they
 * are complete: legality can't be confirmed before then. */
export function incompleteLegalityInputs(snapshot: PlanningSnapshot, evaluation: Pick<PlanEvaluation, "limitations">): string[] {
  const inputs = new Set<string>(snapshot.rules.unsupported);
  if (snapshot.rules.lineupMode === "unsupported") inputs.add("Lineup mode is unsupported.");
  for (const diagnostic of expandActiveSlots(snapshot.rules.rosterSlots).diagnostics) if (diagnostic.severity === "error") inputs.add(diagnostic.message);
  for (const text of evaluation.limitations) {
    if (/^Weekly lineup window or lock time is unverified for |^Current weekly lineup lock lacks authoritative slot evidence\.$|^Roster player .+ is unresolved\.$|^Started games lack recorded lineup locks; /.test(text)) inputs.add(text);
  }
  return [...inputs];
}
/** Per-player evidence gate (decisions 3, 47, 49; W1 P0 #27), shared by the planner, Best Fit, streaming and the DROP
 * chip: read from an evaluation of the roster (`valueUnknownPlayerIds`). A player is known only when every remaining
 * game of his in the range has a resolved, unconditional forecast whose scored stats are finite and approved for totals
 * and comparison. An unconfirmed reserve or no-line row allows no use, so its player is unknown: never an automatic
 * drop, never ranked by games instead. A player with no game left in the range is known (0 in range). */
export function playerValueKnown(evaluation: Pick<PlanEvaluation, "valueUnknownPlayerIds">, playerId: string): boolean {
  return !!evaluation.valueUnknownPlayerIds && !evaluation.valueUnknownPlayerIds.includes(playerId);
}
/** Who a search may drop. RSO never picks a player whose value is unknown; under Most starts, one whose Drop box the manager
 * ticked is the manager's own pick, and his points stay unknown (TJ #331). */
export function dropAllowed(evaluation: Pick<PlanEvaluation, "valueUnknownPlayerIds">, player: PlanningPlayer, intent: Pick<PlanIntent, "protectedPlayerIds">, objective: PlanningObjective): boolean {
  return playerValueKnown(evaluation, player.id) || objective === "agp" && !!evaluation.valueUnknownPlayerIds && userMarkedDrop(player, intent);
}
/** Supported remaining points on a player's selected assignments, excluding banked results. Per player (the evidence
 * gate above), not a global null: another player's unknown game leaves this player's own known points known. */
export function playerAssignedPoints(snapshot: PlanningSnapshot, evaluation: PlanEvaluation, playerId: string): number | null {
  const player = snapshot.players.find(row => row.id === playerId);
  if (!player?.eligibilityVerified || !evaluation.legal || snapshot.rules.scoring.mode !== "points"
    || !(evaluation.comparisonEligible && finite(evaluation.projectedValue) || evaluation.knownComparison)
    || !playerValueKnown(evaluation, playerId)) return null;
  const forecasts = evaluation.forecastInputs ?? [];
  const applicability = statApplicability({ ...snapshot, forecasts });
  const weights = Object.entries(snapshot.rules.scoring.weights)
    .filter(([key, weight]) => weight !== 0 && applies(key, player.playerClass, applicability));
  if (!weights.length || weights.some(([, weight]) => !finite(weight))) return null;
  let total = 0;
  for (const assignment of evaluation.assignments.filter(row => row.playerId === playerId)) {
    const rows = forecasts.filter(row => row.playerId === playerId && row.gameId === assignment.gameId);
    if (rows.length !== 1) return null;
    for (const [key, weight] of weights) {
      const forecast = rows[0];
      if (!forecastAllows(forecast, key, "totals") || !forecastAllows(forecast, key, "comparison")
        || !finite(forecast.stats[key])) return null;
      total += forecast.stats[key]! * weight;
    }
  }
  return finite(total) ? total : null;
}
export type CategorySwapRow = {
  key: string; direction: ScoringCategory["direction"]; ratio: boolean; multiplier: number;
  /** The planner's own pooled category values for the no-move lineup and the plan (realized included). */
  before: number | null; after: number | null; delta: number | null;
  /** Counting categories: what added or newly started players contribute, and what dropped or displaced players no longer do. */
  gain: number | null; sacrifice: number | null;
  /** Ratio categories: net change in each pooled component. */
  components: { numerator: { key: string; net: number }; denominator: { key: string; net: number } } | null;
  opponent: number | null; coverage: "known" | "incomplete"; reason: string | null;
};
/** Whole-swap category explanation (R8). It re-reads the planner's admitted values and forecast inputs: no new projection,
 * no blended score, never a percentage added or subtracted. Null when the two plans can't be compared at all. */
export function swapCategoryBreakdown(snapshot: PlanningSnapshot, baseline: PlanEvaluation, plan: PlanEvaluation): CategorySwapRow[] | null {
  const forfeits = (evaluation: PlanEvaluation) => evaluation.goalie.risk && snapshot.rules.goalieMinimum.penalty === "lose_goalie_categories";
  if (snapshot.rules.scoring.mode !== "categories" || !baseline.legal || !plan.legal || !baseline.budgetVerified || !plan.budgetVerified
    || typeof baseline.comparisonEligible !== "boolean" || typeof plan.comparisonEligible !== "boolean"
    || !baseline.forecastManifestId || baseline.forecastManifestId !== plan.forecastManifestId
    || forfeits(baseline) || forfeits(plan) || scheduleAdmissionProblem(snapshot)) return null;
  const players = new Map(snapshot.players.map(player => [player.id, player]));
  const applicability = statApplicability({ ...snapshot, forecasts: [...baseline.forecastInputs ?? [], ...plan.forecastInputs ?? []] });
  const name = (id: string) => players.get(id)?.name ?? id;
  // Per-player assigned totals; a row with no forecast (a game under way, a locked player listed out) adds nothing, as in the planner.
  const totals = (evaluation: PlanEvaluation) => {
    const byPlayer = new Map<string, StatLine>(), problems = new Map<string, string>();
    for (const row of evaluation.assignments) {
      const forecast = evaluation.forecastInputs?.find(item => item.playerId === row.playerId && item.gameId === row.gameId);
      const player = players.get(row.playerId);
      if (!forecast || !player) continue;
      const stats = byPlayer.get(row.playerId) ?? {};
      for (const [key, value] of Object.entries(forecast.stats)) {
        if (!applies(key, player.playerClass, applicability)) continue;
        if (forecastAllows(forecast, key, "totals") && forecastAllows(forecast, key, "comparison") && finite(value)) stats[key] = (stats[key] ?? 0)! + value;
        else if (!problems.has(key)) problems.set(key, `comparison use not approved for ${name(row.playerId)} ${row.date}`);
      }
      byPlayer.set(row.playerId, stats);
    }
    return { byPlayer, problems };
  };
  const before = totals(baseline), after = totals(plan);
  const ids = [...new Set([...before.byPlayer.keys(), ...after.byPlayer.keys()])];
  const net = (key: string) => ids.map(id => (after.byPlayer.get(id)?.[key] ?? 0)! - (before.byPlayer.get(id)?.[key] ?? 0)!);
  const unresolvedReason = (keys: string[]) => {
    for (const evaluation of [plan, baseline]) for (const issue of evaluation.recommendation?.unresolved ?? []) {
      if (!issue.missingTargets.some(key => keys.includes(key))) continue;
      return issue.reasons?.includes("eligibility_unverified") ? `eligibility unverified for ${name(issue.playerId)} ${issue.date}`
        : `missing projection for ${name(issue.playerId)} ${issue.date}`;
    }
    return null;
  };
  return snapshot.rules.scoring.categories.map(category => {
    const numerator = category.numerator ?? category.key, keys = [numerator, ...(category.denominator ? [category.denominator] : [])];
    const own = (evaluation: PlanEvaluation) => evaluation.categoryResults.find(row => row.key === category.key);
    const first = own(baseline)?.own ?? null, second = own(plan)?.own ?? null;
    const reason = unresolvedReason(keys) ?? keys.map(key => after.problems.get(key) ?? before.problems.get(key)).find(Boolean) ?? null;
    const known = finite(first) && finite(second) && !reason;
    const multiplier = category.multiplier ?? 1;
    const counted = (sign: 1 | -1) => net(numerator).reduce((sum, value) => sum + Math.max(0, sign * value), 0) * multiplier;
    const sum = (key: string) => net(key).reduce((total, value) => total + value, 0);
    return { key: category.key, direction: category.direction, ratio: !!category.denominator, multiplier,
      before: known ? first : null, after: known ? second : null, delta: known ? second! - first! : null,
      gain: known && !category.denominator ? counted(1) : null, sacrifice: known && !category.denominator ? counted(-1) : null,
      components: known && category.denominator ? { numerator: { key: numerator, net: sum(numerator) }, denominator: { key: category.denominator, net: sum(category.denominator) } } : null,
      opponent: own(plan)?.opponent ?? null, coverage: known ? "known" : "incomplete", reason: known ? null : reason ?? "projection unavailable" };
  });
}
/** Candidate horizon totals are separate from incremental active-game capacity.
 * Use the same source validation, stat applicability and permissions as plans. */
export function candidateHorizonPoints(input: PlanningSnapshot): Map<string, number | null> {
  const snapshot = sanitizeForecastInputs(resolvePlanningContributions(sanitizeForecastInputs(input), { consumer: "rso", usePolicy: currentRsoUsePolicy() }));
  const applicability = statApplicability(snapshot);
  const forecasts = new Map(snapshot.forecasts.map(row => [`${row.playerId}:${row.gameId}`, row]));
  const points = new Map<string, number | null>(), out = ruledOutGames(snapshot);
  for (const player of snapshot.players) {
    const weights = Object.entries(snapshot.rules.scoring.weights).filter(([key, weight]) => weight !== 0 && applies(key, player.playerClass, applicability));
    // Out per the provider: his games are no lineup option, so they never rank him for Best Fit (TJ, 2026-11-16).
    if (providerListsOut(player)) { points.set(player.id, null); continue; }
    const games = snapshot.games.filter(game => game.teamAbbreviation === player.teamAbbreviation && game.status === "scheduled" && !out.has(`${player.id}:${game.id}`)
      && game.date >= snapshot.context.startDate && game.date <= snapshot.context.endDate && eligibleGame(game, snapshot));
    let value = 0;
    const eligibility = normalizeEligibility(player.eligiblePositions);
    let complete = snapshot.rules.scoring.mode === "points" && player.eligibilityVerified === true
      && eligibility.valid && eligibility.playerClass === player.playerClass && games.length > 0
      && weights.length > 0 && weights.every(([, weight]) => Number.isFinite(weight));
    for (const game of games) {
      const forecast = forecasts.get(`${player.id}:${game.id}`) ?? null;
      for (const [key, weight] of weights) {
        if (forecast?.conditioning !== "unconditional" || !forecastAllows(forecast, key, "totals")
          || !forecastAllows(forecast, key, "comparison") || !finite(forecast.stats[key])) { complete = false; continue; }
        value += forecast.stats[key]! * weight;
      }
    }
    points.set(player.id, complete && Number.isFinite(value) ? value : null);
  }
  return points;
}
/** A hypothetical extra roster place, not an executable acquisition or optimal plan.
 * Reuse the complete-plan objective so bench capacity and displaced points count. */
export function candidateActivePoints(input: PlanningSnapshot, intent: PlanIntent,
  horizonPoints = candidateHorizonPoints(input)): Map<string, number | null> {
  const points = new Map(input.players.map(player => [player.id, null as number | null]));
  if (input.rules.scoring.mode !== "points") return points;
  const prepared = prepareEvaluation(input);
  const baseline = evaluatePreparedPlan(prepared, intent, "outcome", [], false);
  if (!baseline.legal || !(baseline.comparisonEligible && baseline.projectedValue !== null || baseline.knownComparison)) return points;
  const owned = new Set(input.roster.map(row => row.playerId));
  for (const player of input.players) {
    if (owned.has(player.id) || player.availability === "rostered" || intent.excludedPlayerIds.includes(player.id)
      || horizonPoints.get(player.id) == null) continue;
    const hypothetical = { ...prepared.snapshot, roster: [...input.roster, { playerId: player.id, position: "bench" as const }],
      rules: { ...input.rules, rosterSlots: { ...input.rules.rosterSlots, BN: (input.rules.rosterSlots.BN ?? 0) + 1 } } };
    const evaluation = evaluatePreparedPlan({ ...prepared, snapshot: hypothetical }, intent, "outcome", [], false);
    // Difference-based (TJ, 2026-11-12): an unknown rostered player's unchanged games cancel.
    if (evaluation.legal) points.set(player.id, comparablePointsDelta(evaluation, baseline));
  }
  return points;
}
function playValue(play: Play, snapshot: PlanningSnapshot, opponent: StatLine | null, applicability: Applicability): number | null {
  if (play.player.eligibilityVerified !== true || !play.forecast || play.forecast.conditioning !== "unconditional") return null;
  const stats = assignmentStats(play.forecast);
  if (snapshot.rules.scoring.mode === "points") {
    const weights = Object.entries(snapshot.rules.scoring.weights).filter(([key, weight]) => weight !== 0 && applies(key, play.player.playerClass, applicability));
    if (!Object.keys(snapshot.rules.scoring.weights).length || weights.some(([key]) => !forecastAllows(play.forecast, key, "assignment") || !finite(stats[key]))) return null;
    return weights.reduce((sum, [key, weight]) => sum + stats[key]! * weight, 0);
  }
  if (!opponent) return null;
  for (const category of snapshot.rules.scoring.categories) {
    if (!applies(category.numerator ?? category.key, play.player.playerClass, applicability)) continue;
    const target = categoryValue(opponent, category);
    const numerator = stats[category.numerator ?? category.key];
    const denominator = category.denominator ? stats[category.denominator] : 1;
    if (!forecastAllows(play.forecast, category.numerator ?? category.key, "assignment")
      || category.denominator && !forecastAllows(play.forecast, category.denominator, "assignment")
      || !finite(target) || !finite(numerator) || !finite(denominator)) return null;
  }
  // Category forecasts establish supported inputs, not an additive utility.
  // Assignment starts from neutral capacity; complete lineups compare below.
  return 0;
}
function scoringTargets(snapshot: PlanningSnapshot, play: Play, applicability: Applicability): string[] {
  const keys = snapshot.rules.scoring.mode === "points"
    ? Object.entries(snapshot.rules.scoring.weights).filter(([, weight]) => weight !== 0).map(([key]) => key)
    : snapshot.rules.scoring.categories.flatMap(category => [category.numerator ?? category.key, ...(category.denominator ? [category.denominator] : [])]);
  return [...new Set(keys)].filter(key => applies(key, play.player.playerClass, applicability));
}
function competitorCoverage(snapshot: PlanningSnapshot, playsByDate: Map<string, Play[]>, applicability: Applicability) {
  const slots = expandActiveSlots(snapshot.rules.rosterSlots).activeSlots;
  const plays = [...playsByDate.entries()].flatMap(([date, daily]) => {
    const locks = snapshot.lockedAssignments.filter(lock => lock.date === date);
    const openSlots = slots.filter(slot => !locks.some(lock => lock.slotId === slot.id));
    return daily.filter(play => !locks.some(lock => lock.playerId === play.player.id && lock.slotId === null)
      && (locks.some(lock => lock.playerId === play.player.id && lock.slotId !== null)
        || openSlots.some(slot => canEligibilityOccupySlot(normalizeEligibility(play.player.eligiblePositions), slot.type))));
  });
  const resolved = new Map<string, ResolvedContribution>();
  const resolvedConflicts = new Set<string>();
  for (const play of plays) for (const target of scoringTargets(snapshot, play, applicability)) {
    const contribution = play.forecast?.contributions?.[target];
    if (!contribution) continue;
    const key = `${contribution.game.seasonId}:${contribution.game.gameId}:${contribution.game.playerId}:${target}`;
    const previous = resolved.get(key);
    if (previous && JSON.stringify(stableValue(previous)) !== JSON.stringify(stableValue(contribution))) {
      resolvedConflicts.add(key);
      resolved.delete(key);
    } else if (!resolvedConflicts.has(key)) resolved.set(key, contribution);
  }
  const sourceCoverage = summarizeContributionCoverage([...resolved.values()].map(row => ({ game: row.game, targetKey: row.targetKey })), [...resolved.values()]);
  const sourceExclusions = new Map(sourceCoverage.exclusions.map(row =>
    [`${row.gameId}:${row.playerId}:${row.targetKey}`, row.reasons]));
  const manifest = [...(snapshot.forecastManifest?.exclusions ?? []), ...(snapshot.forecastInputExclusions ?? [])];
  const exclusions: ForecastOpportunityExclusion[] = [];
  let requiredCount = 0, assignmentEligibleCount = 0, totalsEligibleCount = 0, comparisonEligibleCount = 0;
  const seen = new Set<string>();
  for (const play of plays) for (const targetKey of scoringTargets(snapshot, play, applicability)) {
    const identity = `${play.player.id}:${play.game.id}:${targetKey}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    requiredCount++;
    const forecast = play.forecast;
    const contribution = forecast?.contributions?.[targetKey];
    const conflict = contribution ? resolvedConflicts.has(`${contribution.game.seasonId}:${contribution.game.gameId}:${contribution.game.playerId}:${targetKey}`) : false;
    const assignment = !conflict && play.player.eligibilityVerified === true && forecastAllows(forecast, targetKey, "assignment")
      && !!forecast && finite(assignmentStats(forecast)[targetKey]);
    const totals = !conflict && forecastAllows(forecast, targetKey, "totals") && !!forecast && finite(forecast.stats[targetKey]);
    const comparison = totals && forecastAllows(forecast, targetKey, "comparison");
    if (assignment) assignmentEligibleCount++;
    if (totals) totalsEligibleCount++;
    if (comparison) comparisonEligibleCount++;
    if (assignment && totals && comparison) continue;
    const reasons = new Set<ForecastExclusionReason>();
    if (conflict) reasons.add("conflicting_forecast");
    if (play.player.eligibilityVerified !== true) reasons.add("eligibility_unverified");
    for (const row of manifest) if (row.gameId === play.game.id && (!row.playerId || row.playerId === play.player.id)
      && (!row.targetKey || row.targetKey === targetKey)) row.reasons.forEach(reason => reasons.add(reason));
    if (forecast?.contributions?.[targetKey]) {
      const contribution = forecast.contributions[targetKey];
      contribution.exclusionReasons.forEach(reason => reasons.add(reason));
      sourceExclusions.get(`${contribution.game.gameId}:${contribution.game.playerId}:${targetKey}`)?.forEach(reason => reasons.add(reason));
    }
    if (!forecast) {
      if (snapshot.forecasts.some(row => row.playerId === play.player.id && row.gameId === play.game.id
        && ((row.expiresAt && Date.parse(row.expiresAt) <= Date.parse(snapshot.context.asOf))
          || row.limitations.some(limit => limit.includes("Forecast source is stale"))))) reasons.add("stale_source");
      if (!reasons.size) reasons.add("no_issued_revision");
    } else {
      if (forecast.limitations.some(limit => limit.includes("Forecast source is stale"))) reasons.add("stale_source");
      if (forecast.conditioning !== "unconditional") reasons.add("unsupported_conditioning");
      if (!finite(forecast.stats[targetKey]) && !finite(assignmentStats(forecast)[targetKey])) reasons.add("missing_target");
      if (!forecastAllows(forecast, targetKey, "assignment") || !forecastAllows(forecast, targetKey, "totals")
        || !forecastAllows(forecast, targetKey, "comparison")) reasons.add("use_not_approved");
    }
    if (!reasons.size) reasons.add("missing_target");
    exclusions.push({ playerId: play.player.id, gameId: play.game.id, targetKey, reasons: [...reasons].sort() });
  }
  return { requiredCount, assignmentEligibleCount, totalsEligibleCount, comparisonEligibleCount, exclusions };
}
function assign(snapshot: PlanningSnapshot, intent: PlanIntent, objective: PlanningObjective, plays: Play[], date: string, locked: Array<{ playerId: string; slotId: string | null }>, limitations: Set<string>, applicability: Applicability, unresolved: CoverageIssue[], weeklyReservations?: Map<string, string>, forcePlayerId?: string): PlanningAssignment[] {
  const expanded = expandActiveSlots(snapshot.rules.rosterSlots).activeSlots;
  const slots = [...expanded];
  const output: PlanningAssignment[] = [];
  const benchLocked = new Set(locked.filter(lock => lock.slotId === null).map(lock => lock.playerId));
  for (const lock of locked) {
    if (lock.slotId === null || benchLocked.has(lock.playerId) || output.some(row => row.playerId === lock.playerId)) continue;
    const play = plays.find(item => item.player.id === lock.playerId);
    const slotIndex = slots.findIndex(slot => slot.id === lock.slotId);
    const slotType = expanded.find(slot => slot.id === lock.slotId)?.type;
    const player = play?.player ?? snapshot.players.find(item => item.id === lock.playerId);
    // A named identity gap (ticket 2a) has no known games, but a slot Yahoo locked for him stays his: no one else takes it.
    if ((!play && snapshot.rules.lineupMode !== "weekly" && !player?.identityGap) || slotIndex < 0 || !slotType || !player || !canEligibilityOccupySlot(normalizeEligibility(player.eligiblePositions), slotType)) { limitations.add(`Locked assignment for ${lock.playerId} on ${date} cannot be verified.`); continue; }
    const [slot] = slots.splice(slotIndex, 1);
    if (play) output.push({ date, playerId: play.player.id, gameId: play.game.id, slotId: slot.id, locked: true });
    else {
      // Only a validated no-game lock reserves a weekly slot without an assignment.
      benchLocked.add(player.id);
      weeklyReservations?.set(slot.id, player.id);
    }
  }
  const fixed = new Set(output.map(row => row.playerId));
  const candidate = plays.filter(play => !fixed.has(play.player.id) && !benchLocked.has(play.player.id))
    .sort((a, b) => a.player.id.localeCompare(b.player.id) || a.game.id.localeCompare(b.game.id));
  if (!slots.length || !candidate.length) return output;
  const opponent = opponentStats(snapshot);
  const values = new Map(candidate.map(play => {
    const value = playValue(play, snapshot, opponent, applicability);
    if (play.player.eligibilityVerified !== true) limitations.add("League positional eligibility is unverified; review player evidence before using a quality recommendation.");
    if (value === null) limitations.add("Some scheduled games lack unconditional scoring forecasts; projected outcome is incomplete.");
    return [play, value] as const;
  }));
  // Points leagues choose the whole legal lineup by the values that exist (TJ #334, #336). Category leagues have no scalar
  // value: there, unknown quality still contaminates the competing slot component, which keeps legal schedule capacity.
  const pointsLineup = snapshot.rules.scoring.mode === "points";
  const compatible = new Map(candidate.map(play => [play, slots.filter(slot => canEligibilityOccupySlot(normalizeEligibility(play.player.eligiblePositions), slot.type)).map(slot => slot.id)]));
  const unknown = new Set(candidate.filter(play => compatible.get(play)!.length && values.get(play) === null));
  for (const play of unknown) unresolved.push({ date, playerId: play.player.id, gameId: play.game.id,
    missingTargets: scoringTargets(snapshot, play, applicability).filter(key => play.player.eligibilityVerified !== true || play.forecast?.conditioning !== "unconditional" || !forecastAllows(play.forecast, key, "assignment") || !finite(play.forecast && assignmentStats(play.forecast)[key])) });
  const affectedSlots = new Set([...unknown].flatMap(play => compatible.get(play)!));
  let changed = !pointsLineup;
  while (changed) {
    changed = false;
    for (const play of candidate) if (!unknown.has(play) && compatible.get(play)!.some(id => affectedSlots.has(id))) {
      unknown.add(play);
      for (const id of compatible.get(play)!) affectedSlots.add(id);
      changed = true;
    }
  }
  const conditionalTies = new Map<Play, number>();
  const pending = new Set(unknown);
  while (pending.size) {
    const component = new Set<Play>([pending.values().next().value!]);
    const componentSlots = new Set([...component].flatMap(play => compatible.get(play)!));
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const play of pending) if (!component.has(play) && compatible.get(play)!.some(id => componentSlots.has(id))) {
        component.add(play); compatible.get(play)!.forEach(id => componentSlots.add(id)); expanded = true;
      }
    }
    for (const play of component) pending.delete(play);
    if (snapshot.rules.scoring.mode !== "points") continue;
    const conditional = [...component].map(play => {
      const stats = play.forecast?.tieBreakStats ?? play.forecast?.conditionalStats;
      const targets = scoringTargets(snapshot, play, applicability);
      return play.player.eligibilityVerified === true && play.player.playerClass === "skater" && stats && targets.length && targets.every(key => forecastAllows(play.forecast, key, "conditionalTieBreak") && finite(stats[key]))
        ? targets.reduce((sum, key) => sum + stats[key]! * snapshot.rules.scoring.weights[key], 0) : null;
    });
    if (conditional.some(value => value === null)) continue;
    const scale = 1 + conditional.reduce<number>((sum, value) => sum + Math.abs(value!), 0);
    [...component].forEach((play, index) => conditionalTies.set(play, conditional[index]! / scale * 0.5));
    limitations.add("Comparable conditional ability breaks schedule-capacity ties assuming participation; it does not establish projected totals or a start/sit recommendation.");
  }
  const supported = (play: Play) => values.get(play) ?? play.supported ?? null;
  // A goalie's game is worth his start chance, not a whole start (TJ #342). `null` is unknown.
  const chanceOf = startChances(plays), startsOf = (play: Play) => play.player.playerClass !== "goalie" ? play.gamesCount ?? 1
    : play.startChance !== undefined ? play.startChance : chanceOf(play);
  const byStarts = objective === "agp" || snapshot.rules.scoring.mode === "categories";
  const agpBonus = 1 + candidate.reduce((sum, play) => sum + (finite(supported(play)) ? Math.abs(supported(play)!) : 0), 0);
  const eligible = (weight: (play: Play) => number | null) => weightedAssignment(slots, candidate, (slot, play) =>
    canEligibilityOccupySlot(normalizeEligibility(play.player.eligiblePositions), slot.type) ? weight(play) : null);
  // These add no known start or points. They fill what the known players leave open, and never take a slot from one. By
  // starts, a goalie with a known chance above zero is never one of them, whatever is known of his points (Astra D07).
  const startsGoalie = (play: Play) => byStarts && play.player.playerClass === "goalie";
  const filler = (play: Play) => startsGoalie(play) ? !((startsOf(play) ?? 0) > 0) : pointsLineup && supported(play) === null;
  const ranks = goalieRanks(candidate.filter(play => startsGoalie(play) && !filler(play)), play => startsOf(play)!, play => pointsLineup ? supported(play) : unknown.has(play) ? conditionalTies.get(play) ?? 0 : values.get(play) ?? null);
  const forced = (play: Play) => play.player.id === forcePlayerId ? startsGoalie(play) ? agpBonus * (ranks.size + 1) : agpBonus : 0;
  let matched = eligible(play => {
    const value = pointsLineup ? supported(play) : unknown.has(play) ? conditionalTies.get(play) ?? 0 : values.get(play) ?? null;
    if (startsGoalie(play)) return filler(play) ? forced(play) || null : ranks.get(play)! * agpBonus + forced(play);
    if (byStarts) return (play.gamesCount ?? 1) * agpBonus + (value ?? 0) + forced(play);
    return value === null ? forced(play) || null : value + forced(play);
  });
  // A player without a projection has no supported points: he can't take a slot from the points-best known lineup, and he
  // keeps his legal start wherever that lineup (or, under Most starts, the most legal starts) leaves him one. Which of
  // several such players starts follows the roster, the same in Hold and in every plan, never an assumed value.
  if (candidate.some(filler)) {
    const starting = new Set(matched.flatMap(row => row.playerIndex === null ? [] : [candidate[row.playerIndex]]));
    const rosterOrder = new Map(snapshot.roster.map((entry, index) => [entry.playerId, index + (entry.position === "active" ? 0 : snapshot.roster.length)]));
    const missing = candidate.filter(filler).sort((a, b) => (supported(b) ?? -Infinity) - (supported(a) ?? -Infinity) || (conditionalTies.get(b) ?? 0) - (conditionalTies.get(a) ?? 0)
      || (rosterOrder.get(a.player.id) ?? Infinity) - (rosterOrder.get(b.player.id) ?? Infinity) || a.player.id.localeCompare(b.player.id));
    const share = new Map(missing.map((play, index) => [play, (play.gamesCount ?? 1) + (missing.length - index) / (missing.length * (missing.length + 1))]));
    const held = 1 + [...share.values()].reduce((sum, value) => sum + value, 0);
    matched = eligible(play => share.has(play) ? share.get(play)! + (forced(play) ? held : 0) : starting.has(play) ? held : null);
  }
  for (const row of matched) {
    if (row.playerIndex === null) continue;
    const play = candidate[row.playerIndex];
    output.push({ date, playerId: play.player.id, gameId: play.game.id, slotId: slots[row.slotIndex].id, locked: false });
  }
  return output;
}

/** Starts count toward a starts minimum, and are a floor for an appearances one: every start is an appearance (TJ 2026-12-09). */
const countsStartsFloor = (counts: PlanningSnapshot["rules"]["goalieMinimum"]["counts"]) => counts === "starts" || counts === "appearances";
function goalieMinimumWindowVerified(snapshot: PlanningSnapshot): boolean {
  const minimum = snapshot.rules.goalieMinimum;
  const lastDate = minimum.periodEnd && Number.isFinite(time(minimum.periodEnd))
    ? new Date(time(minimum.periodEnd) - 1).toISOString().slice(0, 10) : null;
  return !!minimum.periodStart && !!minimum.periodEnd && !!lastDate && snapshot.context.startDate >= minimum.periodStart.slice(0, 10)
    && snapshot.context.endDate >= lastDate && snapshot.context.endDate < minimum.periodEnd.slice(0, 10);
}
/** Realized goalie-only stats (Yahoo marks them with a _GOALIE suffix). A goalie's share of a shared stat, such as an
 * assist, can't be separated from the team's realized line and stays with the skaters. */
function realizedGoalieStats(realized: StatLine): StatLine {
  return Object.fromEntries(Object.entries(realized).filter(([key]) => GOALIE_STATS.has(key.toUpperCase()) || key.toUpperCase().endsWith("_GOALIE")));
}
/** Fantasy points from goalie stats alone; a stat the goalies did not record adds nothing. */
function goaliePoints(goalieStats: StatLine, weights: Record<string, number>): number {
  return Object.entries(weights).reduce((sum, [key, weight]) => sum + (finite(goalieStats[key]) ? goalieStats[key]! * weight : 0), 0);
}
/** The minimum a points league forfeits every goalie point for missing (TJ 2026-12-19), when its progress is known. */
export function pointsForfeitTarget(snapshot: PlanningSnapshot): number | null {
  const minimum = snapshot.rules.goalieMinimum;
  return snapshot.rules.scoring.mode === "points" && minimum.penalty === "lose_goalie_points"
    && countsStartsFloor(minimum.counts) && finite(minimum.required) && finite(minimum.credited)
    && minimum.credited < minimum.required && goalieMinimumWindowVerified(snapshot) ? minimum.required : null;
}
function pointsGoalieCoverageTarget(snapshot: PlanningSnapshot, intent: PlanIntent): number | null {
  const minimum = snapshot.rules.goalieMinimum;
  return snapshot.rules.scoring.mode === "points" && intent.goalieCoverage === "cover"
    && countsStartsFloor(minimum.counts) && finite(minimum.required) && finite(minimum.credited)
    && minimum.credited < minimum.required && goalieMinimumWindowVerified(snapshot) ? minimum.required : null;
}
function categoryGoalieCoverageTarget(snapshot: PlanningSnapshot, intent: PlanIntent): number | null {
  const minimum = snapshot.rules.goalieMinimum;
  return snapshot.rules.scoring.mode === "categories" && intent.goalieCoverage === "cover"
    && countsStartsFloor(minimum.counts) && finite(minimum.required) && finite(minimum.credited)
    && minimum.credited < minimum.required && goalieMinimumWindowVerified(snapshot) ? minimum.required : null;
}

/** Compare complete category or points-goalie lineups; local moves remain bounded. */
function refineOutcomeLineup(
  snapshot: PlanningSnapshot, intent: PlanIntent, seed: PlanningAssignment[],
  playsByDate: Map<string, Play[]>, windowByDate: Map<string, string>, weeklyCandidates: Map<string, Play[]>,
  forecasts: Map<string, GameForecast>, opponent: StatLine | null, applicability: Applicability, limitations: Set<string>,
  pointsCoverageTarget: number | null, objective: PlanningObjective, rankCoverage = true,
): PlanningAssignment[] {
  const points = snapshot.rules.scoring.mode === "points";
  const slots = expandActiveSlots(snapshot.rules.rosterSlots).activeSlots.filter(slot => !points || slot.type === "G");
  const playByKey = new Map([...playsByDate.values()].flat().map(play => [`${play.player.id}:${play.game.id}`, play]));
  const needed = new Set(points ? Object.entries(snapshot.rules.scoring.weights).filter(([, weight]) => weight !== 0).map(([key]) => key)
    : snapshot.rules.scoring.categories.flatMap(category => [category.numerator ?? category.key, ...(category.denominator ? [category.denominator] : [])]));
  const categoryCoverageTarget = categoryGoalieCoverageTarget(snapshot, intent);
  const invalid = { value: -Infinity, coverage: -Infinity, capacity: -Infinity, filled: -Infinity, categories: null as Array<number | null> | null };
  // What one player-game adds to each needed stat, read once; null when its projection can't support a lineup choice.
  const playValues = new Map<Play, Array<[string, number]> | null>();
  const valuesOf = (play: Play, forecast: GameForecast) => {
    let values = playValues.get(play);
    if (values !== undefined) return values;
    values = [];
    for (const key of needed) {
      if (!applies(key, play.player.playerClass, applicability)) continue;
      const value = assignmentStats(forecast)[key];
      if (!forecastAllows(forecast, key, "assignment") || !finite(value)) { values = null; break; }
      values.push([key, value]);
    }
    playValues.set(play, values);
    return values;
  };
  // Neighbouring lineups share all but one or two rows, so each row's game and projection are looked up once.
  const looked = new Map<PlanningAssignment, { play: Play | undefined; forecast: GameForecast | undefined }>();
  const lookup = (row: PlanningAssignment) => {
    let found = looked.get(row);
    if (!found) looked.set(row, found = { play: playByKey.get(`${row.playerId}:${row.gameId}`), forecast: forecasts.get(`${row.playerId}:${row.gameId}`) });
    return found;
  };
  // The same for every lineup compared here.
  const bankedGoalieStats = realizedGoalieStats(snapshot.realized), banked = snapshot.rules.scoring.categories.map(category => ratioBankKnown(snapshot, category));
  const opponentKnown = points || snapshot.rules.scoring.categories.every(category => finite(categoryValue(opponent!, category)));
  const score = (rows: PlanningAssignment[]) => {
    const stats: StatLine = { ...snapshot.realized };
    const goalieStats: StatLine = { ...bankedGoalieStats };
    const goalieGroups = new Map<string, number>(), plannedStarts = new Set<string>();
    for (const row of rows) {
      const { play, forecast } = lookup(row);
      // A locked row with no plannable play (a game already under way, or a locked player listed out) holds its slot but adds nothing.
      if (!play && row.locked) continue;
      // A skater without a full projection adds the same nothing to every goalie choice compared here.
      if (points && play?.player.playerClass === "skater" && playValue(play, snapshot, null, applicability) === null) continue;
      if (!play || play.player.eligibilityVerified !== true || !forecast || forecast.conditioning !== "unconditional") return invalid;
      const values = valuesOf(play, forecast);
      if (!values) return invalid;
      for (const [key, value] of values) {
        stats[key] = (stats[key] ?? 0)! + value;
        if (play.player.playerClass === "goalie") goalieStats[key] = (goalieStats[key] ?? 0)! + value;
      }
      if (play.player.playerClass === "goalie" && (points ? pointsCoverageTarget : categoryCoverageTarget) !== null) {
        const probability = play.settled ? 0 : startChance(forecast);
        if (!finite(probability)) return invalid;
        const key = `${play.game.id}:${play.player.teamAbbreviation}`;
        // A team-game's start chances above 1 are inconsistent evidence: rejected, never capped (W2-8 D2).
        const mass = (goalieGroups.get(key) ?? 0) + probability;
        if (mass > 1 + START_MASS_TOLERANCE) return invalid;
        goalieGroups.set(key, mass);
        if (forecast.confirmedStart || probability > PLANNED_START_PROBABILITY) plannedStarts.add(key);
      }
    }
    const credited = snapshot.rules.goalieMinimum.credited;
    const projected = finite(credited) ? credited + [...goalieGroups.values()].reduce((sum, value) => sum + value, 0) : null;
    if (points) {
      const coverage = Math.min(pointsCoverageTarget!, projected!);
      // As in the evaluation: the minimum is met by lined-up planned starts or by projected starts.
      const forfeited = snapshot.rules.goalieMinimum.penalty === "lose_goalie_points" && coverage < pointsCoverageTarget!
        && credited! + plannedStarts.size < pointsCoverageTarget! ? goaliePoints(goalieStats, snapshot.rules.scoring.weights) : 0;
      return { value: [...needed].reduce((sum, key) => sum + (stats[key] ?? 0)! * snapshot.rules.scoring.weights[key], 0) - forfeited,
        coverage, capacity: rows.length, filled: rows.length, categories: null };
    }
    const categories = snapshot.rules.scoring.categories.map((category, index) => banked[index] ? categoryValue(stats, category) : null);
    if (!categories.length || !categories.every(finite) || !opponentKnown) return invalid;
    return { value: 0, coverage: categoryCoverageTarget === null ? 0 : Math.min(categoryCoverageTarget, projected!),
      capacity: ((starts) => starts.skaterGames + starts.goalieStarts)(countStarts(rows.flatMap(row => playByKey.get(`${row.playerId}:${row.gameId}`) ?? []))), filled: rows.length, categories };
  };
  const compare = (a: ReturnType<typeof score>, b: ReturnType<typeof score>) => {
    if (points) return rankCoverage && a.coverage !== b.coverage ? a.coverage > b.coverage ? 1 : -1 : a.value === b.value ? 0 : a.value > b.value ? 1 : -1;
    if (!a.categories || !b.categories) return 0;
    if (a.coverage !== b.coverage) return a.coverage > b.coverage ? 1 : -1;
    if (objective === "agp" && Math.abs(a.capacity - b.capacity) > START_TOLERANCE) return a.capacity > b.capacity ? 1 : -1;
    if (objective === "agp" && a.filled !== b.filled) return a.filled > b.filled ? 1 : -1;
    const relation = categoryRelation(a.categories, b.categories, snapshot.rules.scoring.categories);
    return relation === "better" ? 1 : relation === "worse" ? -1 : 0;
  };
  // Neighbouring lineups share all but one or two rows, so each row's text is built once.
  const rowKeys = new Map<PlanningAssignment, string>();
  const rowKey = (row: PlanningAssignment) => {
    if (!rowKeys.has(row)) rowKeys.set(row, `${row.date}:${row.slotId}:${row.playerId}`);
    return rowKeys.get(row)!;
  };
  const key = (rows: PlanningAssignment[]) => rows.map(rowKey).sort().join("|");
  // A lock can reserve a slot even when its player or its date has no remaining games.
  const weeklyLocks = snapshot.rules.lineupMode === "weekly" ? snapshot.lockedAssignments.map(lock => ({
    ...lock, window: lineupPeriodAtDate(lock.date, snapshot.rules.lineupPeriods, snapshot.context.timeZone)?.id,
  })) : [];
  function* neighbors(rows: PlanningAssignment[]): Generator<PlanningAssignment[]> {
    if (snapshot.rules.lineupMode === "weekly") {
      for (const [window, candidates] of weeklyCandidates) {
        const dates = [...windowByDate].filter(([, id]) => id === window).map(([date]) => date);
        for (const slot of slots) {
          if (weeklyLocks.some(lock => lock.window === window && lock.slotId === slot.id)) continue;
          const current = rows.find(row => dates.includes(row.date) && row.slotId === slot.id)?.playerId;
          for (const player of [null, ...candidates]) {
            if (player?.player.id === current) continue;
            if (player && !canEligibilityOccupySlot(normalizeEligibility(player.player.eligiblePositions), slot.type)) continue;
            if (player && weeklyLocks.some(lock => lock.window === window && lock.playerId === player.player.id && lock.slotId === null)) continue;
            const retained = rows.filter(row => !(dates.includes(row.date) && row.slotId === slot.id));
            if (!player) { yield retained; continue; }
            const replacement = dates.flatMap(date => playsByDate.get(date)?.filter(play => play.player.id === player.player.id).map(play =>
              ({ date, playerId: play.player.id, gameId: play.game.id, slotId: slot.id, locked: true })) ?? []);
            if (replacement.some(row => retained.some(other => other.date === row.date && other.playerId === row.playerId))) continue;
            yield [...retained, ...replacement];
          }
        }
      }
    } else {
      for (const [date, plays] of playsByDate) for (const slot of slots) {
        const current = rows.find(row => row.date === date && row.slotId === slot.id);
        if (current?.locked || snapshot.lockedAssignments.some(lock => lock.date === date && lock.slotId === slot.id)) continue;
        const retained = rows.filter(row => !(row.date === date && row.slotId === slot.id));
        if (current) yield retained;
        for (const play of plays) {
          if (current?.playerId === play.player.id || !canEligibilityOccupySlot(normalizeEligibility(play.player.eligiblePositions), slot.type)) continue;
          if (retained.some(row => row.date === date && row.playerId === play.player.id)) continue;
          if (snapshot.lockedAssignments.some(lock => lock.date === date && lock.playerId === play.player.id)) continue;
          yield [...retained, { date, playerId: play.player.id, gameId: play.game.id, slotId: slot.id, locked: false }];
        }
      }
    }
  }
  const seen = new Set([key(seed)]);
  let best = seed, bestScore = score(seed), frontier = [seed], evaluated = 1;
  for (let depth = 0; depth < 3 && evaluated < 100; depth++) {
    const next: Array<{ rows: PlanningAssignment[]; value: ReturnType<typeof score>; identity: string }> = [];
    for (const rows of frontier) {
      if (evaluated >= 100) break;
      for (const candidate of neighbors(rows)) {
        const identity = key(candidate);
        if (seen.has(identity)) continue;
        seen.add(identity);
        const value = score(candidate);
        evaluated++;
        if (compare(value, bestScore) > 0) { best = candidate; bestScore = value; }
        if (Number.isFinite(value.value)) next.push({ rows: candidate, value, identity });
        if (evaluated >= 100) break;
      }
    }
    if (!next.length) break;
    if (points) next.sort((a, b) => compare(b.value, a.value));
    const retained = points ? next : next.filter(candidate => !next.some(other => compare(other.value, candidate.value) > 0))
      .sort((a, b) => a.identity.localeCompare(b.identity));
    frontier = retained.slice(0, 6).map(item => item.rows);
  }
  if (seen.size > 1) limitations.add(points
    ? "Projected goalie coverage uses expected starts and bounded lineup alternatives; it is not a satisfied minimum or proven optimum."
    : "Category lineup analysis is bounded and incomplete; incomparable tradeoffs are not globally ranked.");
  if (!points && categoryCoverageTarget !== null) limitations.add("Cover choice prioritizes supported projected goalie starts before category outcomes; it is a coverage preference, not category dominance or credited progress.");
  return best;
}

/** The schedule reader's coverage witness lasts 36 hours from its oldest fetch (planningInputs, canonicalSchedule). */
const SCHEDULE_WITNESS_TTL_MS = 36 * 3600000;
/** Schedule admission reads the schedule's own observation clock, never the forecast/planning clock it is checked against.
 * Only an observation that expired by planning time blocks. Legacy evidence without an observation time keeps the
 * completeness-only behavior (the caller notes it), and a witness newer than the planning clock cannot have expired. */
export function scheduleAdmissionProblem(snapshot: PlanningSnapshot): string | null {
  const schedule = snapshot.evidence.schedule;
  if (schedule?.completeness !== "complete") return "Planning schedule coverage is incomplete or unknown.";
  const observed = time(schedule.asOf ?? ""), planning = time(snapshot.context.asOf);
  if (observed > planning) return "Schedule evidence was observed after the planning time; reload inputs for this decision.";
  if (!Number.isFinite(observed) || !Number.isFinite(planning) || planning - observed < SCHEDULE_WITNESS_TTL_MS) return null;
  const iso = (value: number) => new Date(value).toISOString();
  return `Schedule evidence observed ${iso(observed)} expired ${iso(observed + SCHEDULE_WITNESS_TTL_MS)}; planning time is ${iso(planning)}. Reload the schedule; a forecast refresh does not renew it.`;
}
type PreparedEvaluation = { snapshot: PlanningSnapshot; players: Map<string, PlanningPlayer>; forecasts: Map<string, GameForecast>;
  applicability: Applicability; games: PlanningGame[]; /** Goalie games settled at 0, kept apart from every row. */ settled: ReadonlySet<string> };
let preparedEvaluations: WeakMap<PlanningSnapshot, Map<string, PreparedEvaluation>> | null = null;
/** Every plan evaluated inside one synchronous `run` shares its snapshot's admitted forecasts, instead of admitting the whole
 * catalog again for each trial lineup. The scope ends with `run`, so nothing outlives its read's authority; the caller
 * still checks the read's expiry before it publishes. */
export function withPreparedEvaluations<T>(run: () => T): T {
  if (preparedEvaluations) return run();
  preparedEvaluations = new WeakMap();
  try { return run(); } finally { preparedEvaluations = null; }
}
function prepareEvaluation(snapshot: PlanningSnapshot, playerIds?: ReadonlySet<string>): PreparedEvaluation {
  if (!preparedEvaluations || scenarioUse) return prepareEvaluationInputs(snapshot, playerIds);
  // Only rebuilt baseline rates depend on which players were asked for; without them one admission serves every plan.
  const perPlayer = !!snapshot.baselineSources?.length || snapshot.forecasts.some(row => row.contributions);
  const key = perPlayer && playerIds ? [...playerIds].sort().join("|") : "", rows = preparedEvaluations.get(snapshot) ?? new Map<string, PreparedEvaluation>();
  preparedEvaluations.set(snapshot, rows);
  if (!rows.has(key)) rows.set(key, prepareEvaluationInputs(snapshot, playerIds));
  return rows.get(key)!;
}
function prepareEvaluationInputs(snapshot: PlanningSnapshot, playerIds?: ReadonlySet<string>): PreparedEvaluation {
  // Scenario rows never reach the native contribution resolver or its serving policy.
  snapshot = scenarioUse ? sanitizeForecastInputs(snapshot) : resolvePlanningContributions(sanitizeForecastInputs(snapshot), { consumer: "rso", playerIds, usePolicy: currentRsoUsePolicy() });
  const players = new Map(snapshot.players.map(player => [player.id, player]));
  const forecasts = new Map(snapshot.forecasts.filter(forecast => !forecast.expiresAt || Date.parse(forecast.expiresAt) > time(snapshot.context.asOf)).map(forecast => [`${forecast.playerId}:${forecast.gameId}`, forecast]));
  const applicability = statApplicability({ ...snapshot, forecasts: [...forecasts.values()] });
  const games = snapshot.games.filter(game => ["scheduled", "live"].includes(game.status) && game.date >= snapshot.context.startDate && game.date <= snapshot.context.endDate && eligibleGame(game, snapshot)).sort((a, b) => time(gameTime(a, snapshot.context.timeZone)) - time(gameTime(b, snapshot.context.timeZone)) || a.id.localeCompare(b.id));
  return { snapshot, players, forecasts, applicability, games, settled: scenarioUse ? new Set() : settledStarts(snapshot.players, forecasts) };
}
export function evaluatePlan(snapshot: PlanningSnapshot, intent: PlanIntent, objective: PlanningObjective, steps: PlanStep[] = intent.steps,
  includeBenchEvidence = true, benchBudget?: BenchEvaluationBudget): PlanEvaluation {
  return evaluatePreparedPlan(prepareEvaluation(snapshot, new Set([...snapshot.roster.map(row => row.playerId), ...steps.flatMap(step => [step.playerId, ...(step.dropPlayerId ? [step.dropPlayerId] : [])])])), intent, objective, steps, includeBenchEvidence, benchBudget);
}
/** The only entry that sets the scenario use: a frozen roster (no steps) over a derived snapshot whose every forecast is a
 * marked scenario row. Weekly callers never reach it. The result carries no forecast objects. */
export function evaluateScenarioPlan(snapshot: PlanningSnapshot, intent: PlanIntent, objective: PlanningObjective, use: typeof LATER_IMPACT_USE): PlanEvaluation {
  if (use !== LATER_IMPACT_USE || scenarioUse) throw new Error("Scenario evaluation needs the later-impact use and cannot nest.");
  if (snapshot.forecasts.some(forecast => scenarioMark(forecast) !== use) || snapshot.baselineSources?.length || snapshot.participationSources?.length)
    throw new Error("Scenario evaluation accepts only marked scenario rows.");
  scenarioUse = use;
  try { return { ...evaluatePlan(snapshot, { ...intent, steps: [] }, objective, [], false), forecastInputs: [] }; } finally { scenarioUse = null; }
}
function evaluatePreparedPlan(prepared: ReturnType<typeof prepareEvaluation>, intent: PlanIntent, objective: PlanningObjective,
  steps: PlanStep[], includeBenchEvidence: boolean, benchBudget?: BenchEvaluationBudget): PlanEvaluation {
  const { snapshot, players, forecasts, applicability, games, settled } = prepared;
  const limitations = new Set<string>(snapshot.rules.unsupported);
  // Missing roster members must remain in the coverage basis even when no
  // team/game join can create an opportunity (including a proposed drop).
  const requiredPlayers = new Set([...snapshot.roster.map(row => row.playerId),
    ...steps.flatMap(step => [step.playerId, ...(step.dropPlayerId ? [step.dropPlayerId] : [])])]);
  // An identity gap (ticket 2a) has a known empty schedule here: he plays no counted games until he is matched.
  const unknownTeams = [...requiredPlayers].filter(id => !players.get(id)?.teamAbbreviation && !players.get(id)?.identityGap);
  const scheduleProblem = scheduleAdmissionProblem(snapshot);
  const opportunitiesComplete = !scheduleProblem && !unknownTeams.length;
  if (scheduleProblem) limitations.add(scheduleProblem);
  else if (!Number.isFinite(time(snapshot.evidence.schedule?.asOf ?? ""))) limitations.add("Schedule evidence has no observation time, so its freshness was not rechecked at planning time. Reload the schedule to confirm it.");
  for (const id of unknownTeams) limitations.add(`Player ${id} has unknown current NHL team membership; remaining opportunities and net gains are indeterminate.`);
  for (const id of requiredPlayers) if (players.get(id)?.identityGap) limitations.add(`${players.get(id)!.name} isn't matched to an NHL player yet, so this plan counts no games for him.`);
  const unresolved: CoverageIssue[] = [];
  const timeline = buildTimeline(snapshot, intent, steps);
  const slotDiagnostics = expandActiveSlots(snapshot.rules.rosterSlots).diagnostics;
  for (const diagnostic of slotDiagnostics) limitations.add(diagnostic.message);
  if (snapshot.rules.lineupMode === "unsupported") limitations.add("Lineup mode is unsupported.");
  const dates = [...new Set(games.map(game => game.date))];
  const assignments: PlanningAssignment[] = [];
  const chosen = new Map<string, Play>();
  const playsByDate = new Map<string, Play[]>();
  const windowByDate = new Map<string, string>();
  const weeklyCandidates = new Map<string, Play[]>();
  const lockProblem = lineupLockProblem(snapshot, players);
  let invalidLocks = false;
  let weeklyEvidenceMissing = false;
  let scheduledGames = 0, forecastedOpportunities = 0;
  const weekly = new Map<string, Map<string, string>>();
  const lineupPeriodForDate = (date: string) => lineupPeriodAtDate(date, snapshot.rules.lineupPeriods, snapshot.context.timeZone);
  // Daily providers lock each player at his game time for the rest of the day. Players whose game today has
  // started keep the slot the provider locked, else the slot today's lineup gave them before puck drop, so a
  // later game cannot take it. These rows are shown but never planned, valued or counted as remaining games.
  // "Today" is RSO's day, which lasts until 3:00 a.m. New York time (A04); its games keep the league's own date, which in a
  // zone ahead of New York can be the next one. A start instant alone decides whether a game has started.
  const today = planningDay(snapshot.context.asOf);
  const slotLocked = (playerId: string, date: string) => snapshot.lockedAssignments.some(lock => lock.date === date && lock.playerId === playerId && lock.slotId !== null);
  const startedPlays: Play[] = [], startedRows: PlanningAssignment[] = [];
  const ruledOut = ruledOutGames(snapshot), absent = new Set<string>();
  const slateGames = lockProblem || snapshot.rules.lineupMode !== "daily" ? [] : snapshot.games.filter(game => ["scheduled", "live", "final"].includes(game.status)
    && game.date >= snapshot.context.startDate && game.date <= snapshot.context.endDate && slateDay(game) === today);
  for (const slateDate of new Set(slateGames.map(game => game.date))) {
    const todayGames = slateGames.filter(game => game.date === slateDate), startedToday: Play[] = [];
    const started = (game: PlanningGame) => game.startsAt ? time(game.startsAt) <= time(snapshot.context.asOf) : game.status !== "scheduled";
    if (todayGames.some(started)) {
      const allForecasts = new Map(snapshot.forecasts.map(forecast => [`${forecast.playerId}:${forecast.gameId}`, forecast]));
      const preStart: Play[] = [];
      for (const entry of snapshot.roster) {
        const player = players.get(entry.playerId);
        if (!player || ["IR", "IR+", "NA"].includes(entry.position)) continue;
        for (const game of todayGames.filter(game => game.teamAbbreviation === player.teamAbbreviation)) {
          const gameStarted = started(game);
          // Current injury status does not establish where a player was locked at puck drop.
          if (!gameStarted && (providerListsOut(player) || ruledOut.has(`${player.id}:${game.id}`)) && !slotLocked(player.id, slateDate)) continue;
          const play = { player, game, forecast: allForecasts.get(`${player.id}:${game.id}`) ?? null };
          preStart.push(play);
          if (gameStarted) startedToday.push(play);
        }
      }
      const locks = snapshot.lockedAssignments.filter(lock => lock.date === slateDate);
      const unlocked = startedToday.some(play => !locks.some(lock => lock.playerId === play.player.id));
      if (unlocked) {
        invalidLocks = true;
        limitations.add("Started games lack recorded lineup locks; inferred positions are provisional. Confirm the active and bench assignments before acting.");
      }
      const beforeStart = unlocked ? assign(snapshot, intent, objective, preStart, slateDate, locks, new Set(), applicability, []) : [];
      startedPlays.push(...startedToday);
      for (const play of startedToday) {
        const lock = locks.find(item => item.playerId === play.player.id);
        const slotId = lock ? lock.slotId : beforeStart.find(row => row.playerId === play.player.id)?.slotId ?? null;
        if (slotId) startedRows.push({ date: slateDate, playerId: play.player.id, gameId: play.game.id, slotId, locked: true });
      }
    }
  }
  const startedOn = (date: string) => startedPlays.filter(play => play.game.date === date);
  const injuredOut = new Set<string>();
  // An out player the provider has locked into a daily slot still occupies it: held rows add no value or remaining game.
  const heldByDate = new Map<string, Play[]>(), heldKeys = new Set<string>();
  for (const date of dates) {
    const dayGames = games.filter(game => game.date === date);
    const plays: Play[] = [];
    for (const game of dayGames) for (const [id, member] of timeline.at(gameTime(game, snapshot.context.timeZone))) {
      const player = players.get(id);
      if (!player || player.teamAbbreviation !== game.teamAbbreviation || ["IR", "IR+", "NA"].includes(member.position) || time(member.since) >= time(gameTime(game, snapshot.context.timeZone))) continue;
      if (!game.startsAt && time(member.since) >= time(zonedMidnight(game.date, snapshot.context.timeZone))) continue;
      // Out per the provider (IR/O): not a lineup option, so his missing projection can't block the totals.
      // The same for a skater ruled out of this one game; his other games are judged by their own lines.
      const misses = ruledOut.has(`${id}:${game.id}`);
      if (providerListsOut(player) || misses) {
        if (providerListsOut(player)) injuredOut.add(player.name); else absent.add(id);
        if (snapshot.rules.lineupMode === "daily" && slotLocked(id, date)) {
          heldByDate.set(date, [...heldByDate.get(date) ?? [], { player, game, forecast: null }]);
          heldKeys.add(`${id}:${game.id}`);
        }
        continue;
      }
      const forecast = forecasts.get(`${id}:${game.id}`) ?? null;
      if (forecast?.conditioning === "unconditional") forecastedOpportunities++;
      plays.push({ player, game, forecast, ...(settled.has(`${id}:${game.id}`) ? { settled: true } : {}) });
    }
    if (dayGames.some(game => !game.startsAt)) limitations.add("Some game start times are unknown; same-day acquisitions cannot claim those starts.");
    playsByDate.set(date, plays);
    scheduledGames += plays.length;
  }
  if (injuredOut.size) limitations.add(`Not lined up while injured (provider IR/out): ${[...injuredOut].sort().join(", ")}.`);
  if (absent.size) limitations.add(`Not lined up for games they are ruled out of: ${[...absent].map(id => players.get(id)!).sort((a, b) => a.name.localeCompare(b.name))
    .map(player => `${player.name} (${missedSummary(gamesMissed(snapshot, player))!.replace("Ruled out ", "")})`).join("; ")}.`);
  if (lockProblem) {
    // Keep the schedule and transaction diagnostics, but never score a partial or inferred lineup.
    timeline.at("9999-12-31T23:59:59Z");
    const reasons = [lockProblem, ...limitations, ...timeline.limitations];
    const { credited, required } = snapshot.rules.goalieMinimum;
    return {
      objective, steps, legal: false, budgetVerified: timeline.budgetVerified, acquisitions: { ...timeline.acquisitions },
      assignments: [], scheduledGames, activeGames: 0, benchGames: scheduledGames, projectedStats: { ...snapshot.realized },
      projectedValue: null, assignmentValue: null, comparisonEligible: false, knownComparison: null, categoryResults: [],
      forecastInputs: [], forecastManifestId: snapshot.forecastManifest?.id ?? snapshot.id,
      recommendation: { eligible: false, mode: "schedule_capacity", reasons, unresolved: [] }, limitations: reasons,
      goalie: { credited, required, confirmed: 0, projected: null, expectedStarts: null,
        risk: required !== null && required > 0 && (credited === null || credited < required) },
    };
  }
  // Record game-time ownership before choosing a weekly lineup. The mutable
  // timeline cannot answer an earlier lock-time query after a later transaction.
  for (const date of dates) {
    const plays = playsByDate.get(date)!;
    let rows: PlanningAssignment[];
    if (snapshot.rules.lineupMode === "weekly") {
      const period = lineupPeriodForDate(date);
      const window = period?.id ?? `unsupported:${date}`;
      windowByDate.set(date, window);
      const lockAt = period?.lockAt;
      if (!period || !lockAt) limitations.add(`Weekly lineup window or lock time is unverified for ${date}.`);
      let locked = weekly.get(window);
      if (!locked) {
        const weekPlays = dates.filter(candidateDate => {
          const candidate = lineupPeriodForDate(candidateDate);
          return candidate?.id === window;
        }).flatMap(candidateDate => playsByDate.get(candidateDate) ?? []);
        const rosterAtWindow = buildTimeline(snapshot, intent, steps).at(lockAt ?? snapshot.context.asOf);
        const aggregate: Play[] = [];
        for (const [id, member] of rosterAtWindow) {
          const player = players.get(id);
          if (!player || ["IR", "IR+", "NA"].includes(member.position) || !lockAt || time(member.since) > time(lockAt)) continue;
          const playerGames = weekPlays.filter(play => play.player.id === id).map(play => play.game);
          if (!playerGames.length) continue;
          const stats: StatLine = {};
          let missing = false;
          for (const game of playerGames) {
            const forecast = forecasts.get(`${id}:${game.id}`);
            if (!forecast || forecast.conditioning !== "unconditional") { missing = true; break; }
            const required = scoringTargets(snapshot, { player, game, forecast }, applicability);
            if (required.some(key => !forecastAllows(forecast, key, "assignment") || !finite(assignmentStats(forecast)[key]))) missing = true;
            for (const [key, value] of Object.entries(assignmentStats(forecast))) if (forecastAllows(forecast, key, "assignment") && finite(value)) stats[key] = (stats[key] ?? 0)! + value;
          }
          const priced = missing && snapshot.rules.scoring.mode === "points" ? playerGames.map(game => playValue({ player, game, forecast: forecasts.get(`${id}:${game.id}`) ?? null }, snapshot, null, applicability)).filter(finite) : [];
          const chances = player.playerClass === "goalie" ? playerGames.map(game => startChances(playsByDate.get(game.date) ?? [])({ player, game, forecast: forecasts.get(`${id}:${game.id}`) ?? null, settled: settled.has(`${id}:${game.id}`) })).filter(finite) : null;
          aggregate.push({ player, game: playerGames[0], gamesCount: playerGames.length, ...(chances ? { startChance: chances.length ? chances.reduce((sum, value) => sum + value, 0) : null } : {}), ...(priced.length ? { supported: priced.reduce((sum, value) => sum + value, 0) } : {}), forecast: missing ? null : { ...forecasts.get(`${id}:${playerGames[0].id}`)!, stats, assignmentStats: stats, contributions: undefined, allowedUses: { assignment: true, totals: false, comparison: false, conditionalTieBreak: false } } });
        }
        const locks = snapshot.lockedAssignments.filter(item => lineupPeriodForDate(item.date)?.id === window);
        const uniqueLocks = [...new Map(locks.map(lock => [lock.playerId, lock])).values()].filter(lock => {
          const member = rosterAtWindow.get(lock.playerId);
          if (member && (lock.slotId === null || !["IR", "IR+", "NA"].includes(member.position))) return true;
          limitations.add(`Locked weekly player ${lock.playerId} is not rostered in ${window}.`);
          invalidLocks = true;
          return false;
        });
        weeklyCandidates.set(window, aggregate);
        locked = new Map();
        const seed = assign(snapshot, intent, objective, aggregate, date, uniqueLocks, limitations, applicability, unresolved, locked);
        for (const row of seed) locked.set(row.slotId, row.playerId);
        weekly.set(window, locked);
        if (lockAt && time(snapshot.context.asOf) > time(lockAt) && locks.length === 0) {
          limitations.add("Current weekly lineup lock lacks authoritative slot evidence.");
          weeklyEvidenceMissing = true;
        }
      }
      rows = [];
      for (const [slotId, id] of locked) {
        const play = plays.find(item => item.player.id === id);
        if (play) rows.push({ date, playerId: id, gameId: play.game.id, slotId, locked: true });
      }
      for (const lock of snapshot.lockedAssignments.filter(item => item.date === date)) {
        const inactiveLock = lock.slotId !== null && !plays.some(play => play.player.id === lock.playerId) && locked.get(lock.slotId) === lock.playerId;
        if (lock.slotId === null ? rows.some(row => row.playerId === lock.playerId) : !inactiveLock && !rows.some(row => row.playerId === lock.playerId && row.slotId === lock.slotId))
          limitations.add(`Locked assignment for ${lock.playerId} on ${date} conflicts with weekly lineup.`);
      }
    } else rows = startedOn(date).length
      ? assign(snapshot, intent, objective, [...plays, ...startedOn(date), ...heldByDate.get(date) ?? []], date, [
        ...snapshot.lockedAssignments.filter(item => item.date === date && !startedOn(date).some(play => play.player.id === item.playerId)),
        ...startedOn(date).map(play => ({ playerId: play.player.id, slotId: startedRows.find(row => row.date === date && row.playerId === play.player.id)?.slotId ?? null })),
      ], limitations, applicability, unresolved)
      : assign(snapshot, intent, objective, [...plays, ...heldByDate.get(date) ?? []], date, snapshot.lockedAssignments.filter(item => item.date === date), limitations, applicability, unresolved);
    for (const lock of snapshot.lockedAssignments.filter(item => item.date === date)) {
      const inactiveLock = snapshot.rules.lineupMode === "weekly" && lock.slotId !== null && !plays.some(play => play.player.id === lock.playerId) && weekly.get(windowByDate.get(date) ?? "")?.get(lock.slotId) === lock.playerId;
      const heldByGap = lock.slotId !== null && players.get(lock.playerId)?.identityGap === true && !rows.some(row => row.slotId === lock.slotId);
      if (heldByGap) continue;
      if (lock.slotId === null ? rows.some(row => row.playerId === lock.playerId) : !inactiveLock && !rows.some(row => row.playerId === lock.playerId && row.slotId === lock.slotId)) invalidLocks = true;
    }
    for (const row of rows) {
      assignments.push(row);
      const play = plays.find(item => item.player.id === row.playerId && item.game.id === row.gameId);
      if (play) chosen.set(`${row.playerId}:${row.gameId}`, play);
    }
  }
  assignments.push(...startedRows.filter(row => !dates.includes(row.date)));
  const scopeForDate = (date: string) => {
    const window = windowByDate.get(date);
    return { dates: snapshot.rules.lineupMode === "weekly" ? dates.filter(item => windowByDate.get(item) === window) : [date],
      locks: snapshot.lockedAssignments.filter(lock => snapshot.rules.lineupMode === "weekly"
        ? lineupPeriodForDate(lock.date)?.id === window : lock.date === date) };
  };
  const pointsCoverageTarget = pointsGoalieCoverageTarget(snapshot, intent);
  const categoryCoverageTarget = categoryGoalieCoverageTarget(snapshot, intent);
  const coverageTarget = snapshot.rules.scoring.mode === "categories" ? categoryCoverageTarget : pointsCoverageTarget;
  const requestedMinimum = snapshot.rules.goalieMinimum;
  const categoryCoverageRequested = snapshot.rules.scoring.mode === "categories" && intent.goalieCoverage === "cover"
    && finite(requestedMinimum.required) && requestedMinimum.required > 0 && !(finite(requestedMinimum.credited) && requestedMinimum.credited >= requestedMinimum.required);
  const categoryCoverageSupported = !categoryCoverageRequested || categoryCoverageTarget !== null;
  const goalieSlots = expandActiveSlots(snapshot.rules.rosterSlots).activeSlots.filter(slot => slot.type === "G");
  const goalieStartsKnown = [...playsByDate].flatMap(([date, plays]) => {
    const { locks } = scopeForDate(date);
    return plays.filter(play => play.player.playerClass === "goalie" && !locks.some(lock => lock.playerId === play.player.id && lock.slotId === null)
      && goalieSlots.some(slot => canEligibilityOccupySlot(normalizeEligibility(play.player.eligiblePositions), slot.type)
        && !locks.some(lock => lock.slotId === slot.id && lock.playerId !== play.player.id)));
  })
    .every(play => play.settled || startChance(play.forecast) !== null);
  const coverageKnown = categoryCoverageSupported && (coverageTarget === null || goalieStartsKnown);
  // Without "cover", a points league that forfeits goalie points still compares goalie lineups on points after the forfeit.
  const forfeitTarget = pointsCoverageTarget === null && goalieStartsKnown ? pointsForfeitTarget(snapshot) : null;
  if (!coverageKnown) limitations.add("Missing starter probabilities leave requested projected goalie coverage unresolved.");
  // Points refinement moves goalies only, so a skater without a projection doesn't stop it: his part is the same in every choice.
  const goaliesPriced = snapshot.rules.scoring.mode === "points" && unresolved.every(issue => players.get(issue.playerId)?.playerClass === "skater");
  if ((!unresolved.length || goaliesPriced) && coverageKnown && (snapshot.rules.scoring.mode === "categories" || objective === "outcome" && (pointsCoverageTarget ?? forfeitTarget) !== null)) {
    const opponent = opponentStats(snapshot);
    if (opponent || snapshot.rules.scoring.mode === "points") {
      const refined = refineOutcomeLineup(snapshot, intent, assignments, playsByDate, windowByDate, weeklyCandidates, forecasts,
        opponent, applicability, limitations, pointsCoverageTarget ?? forfeitTarget, objective, pointsCoverageTarget !== null);
      assignments.splice(0, assignments.length, ...refined);
      chosen.clear();
      for (const row of assignments) {
        const play = playsByDate.get(row.date)?.find(item => item.player.id === row.playerId && item.game.id === row.gameId);
        if (play) chosen.set(`${row.playerId}:${row.gameId}`, play);
      }
    }
  }
  timeline.at("9999-12-31T23:59:59Z");
  for (const limitation of timeline.limitations) limitations.add(limitation);
  const coverage = competitorCoverage(snapshot, playsByDate, applicability);
  const conflictingTargets = new Set(coverage.exclusions.filter(row => row.reasons.includes("conflicting_forecast"))
    .map(row => row.targetKey));
  for (const row of coverage.exclusions.filter(item => item.reasons.includes("conflicting_forecast"))) {
    const date = games.find(game => game.id === row.gameId)?.date ?? snapshot.context.startDate;
    unresolved.push({ date, playerId: row.playerId, gameId: row.gameId,
      missingTargets: [row.targetKey], reasons: ["conflicting_forecast"] });
  }
  if (conflictingTargets.size) limitations.add("Conflicting forecast evidence prevents a player-quality recommendation.");
  const stats: StatLine = { ...snapshot.realized };
  // Goalie points alone (realized goalie-only stats plus lined-up goalies' forecasts), which a points league forfeits
  // when the goalie minimum is missed (TJ 2026-12-19).
  const goalieStats: StatLine = realizedGoalieStats(snapshot.realized);
  const missing = new Set<string>();
  let missingSelectedForecast = false;
  for (const play of chosen.values()) {
    const required = scoringTargets(snapshot, play, applicability);
    const assignmentMissing = required.filter(key => play.player.eligibilityVerified !== true
      || !play.forecast || !forecastAllows(play.forecast, key, "assignment")
      || !finite(assignmentStats(play.forecast)[key]));
    if (assignmentMissing.length || play.player.eligibilityVerified !== true || !play.forecast) {
      unresolved.push({ date: play.game.date, playerId: play.player.id, gameId: play.game.id, missingTargets: assignmentMissing });
    }
    const missingTargets = required.filter(key => !play.forecast || !forecastAllows(play.forecast, key, "totals") || !finite(play.forecast.stats[key]));
    if (!play.forecast || missingTargets.length) {
      limitations.add("An active game lacks a complete approved unconditional totals forecast.");
      missingSelectedForecast = true;
      missingTargets.forEach(key => missing.add(key));
    }
    if (!play.forecast) continue;
    for (const [key, value] of Object.entries(play.forecast.stats)) {
      if (!applies(key, play.player.playerClass, applicability)) continue;
      if (forecastAllows(play.forecast, key, "totals") && finite(value)) {
        stats[key] = (stats[key] ?? 0)! + value;
        if (play.player.playerClass === "goalie") goalieStats[key] = (goalieStats[key] ?? 0)! + value;
      } else missing.add(key);
    }
  }
  for (const key of [...missing, ...conflictingTargets]) stats[key] = null;
  if (unresolved.length) limitations.add(snapshot.rules.scoring.mode === "points" && [...chosen.values()].some(play => finite(playValue(play, snapshot, null, applicability)))
    ? "Players without a projection add no supported points: this lineup is chosen on the projections that exist, and its total is partial."
    : "Start/sit quality is unresolved because competing eligible players lack comparable scoring forecasts. This is a schedule-capacity assignment.");
  // Assignment permission chooses slots; totals and comparison permissions only price a lineup. An opportunity whose
  // only gap is assignment permission leaves the capacity-chosen lineup's approved totals known and comparable.
  const playFor = new Map([...playsByDate.values()].flat().map(play => [`${play.player.id}:${play.game.id}`, play]));
  const pricedOnly = (issue: CoverageIssue) => {
    const play = playFor.get(`${issue.playerId}:${issue.gameId}`);
    return !!play?.forecast && play.player.eligibilityVerified === true && play.forecast.conditioning === "unconditional"
      && !issue.reasons?.includes("conflicting_forecast") && scoringTargets(snapshot, play, applicability).every(key =>
        forecastAllows(play.forecast, key, "totals") && forecastAllows(play.forecast, key, "comparison") && finite(play.forecast!.stats[key]));
  };
  const totalsUnresolved = unresolved.filter(issue => !pricedOnly(issue));
  const capacitySelected = unresolved.length > 0 && !totalsUnresolved.length;
  if (capacitySelected) limitations.add("Lineup chosen by schedule capacity: approved totals and comparisons are computed on it, but no projection chose slots or broke ties.");
  if (scheduledGames > 0 && forecastedOpportunities === 0) limitations.add("No remaining opportunities have usable forecasts; projected outcome is unavailable.");
  // A stat nothing projects adds only what is already banked.
  const leftOut = (key: string) => !!applicability.unprojected && (applicability.unprojected.skater.has(key) || applicability.unprojected.goalie.has(key)) && !finite(stats[key]);
  if (applicability.unprojected) for (const key of new Set([...applicability.unprojected.skater, ...applicability.unprojected.goalie])) limitations.add(`Projected points leave out ${key}: no projection carries it.`);
  const needed = snapshot.rules.scoring.mode === "points" ? Object.entries(snapshot.rules.scoring.weights).filter(([key, weight]) => weight !== 0 && !leftOut(key)).map(([key]) => key) : snapshot.rules.scoring.categories.flatMap(category => [category.numerator ?? category.key, ...(category.denominator ? [category.denominator] : [])]);
  for (const key of needed) if (!finite(stats[key])) limitations.add(`Projected ${key} is incomplete.`);
  const opponent = opponentStats(snapshot);
  const categoryResults = snapshot.rules.scoring.categories.map(category => {
    const bankKnown = ratioBankKnown(snapshot, category);
    if (!bankKnown) limitations.add(`Banked ${category.numerator ?? category.key} and ${category.denominator} are incomplete, so ${category.key} is unknown, never counted from zero.`);
    const own = !bankKnown || totalsUnresolved.some(issue => issue.missingTargets.includes(category.numerator ?? category.key) || !!category.denominator && issue.missingTargets.includes(category.denominator)) ? null : categoryValue(stats, category), other = opponent ? categoryValue(opponent, category) : null;
    const result = own === null || other === null ? "unknown" : own === other ? "tie" : ((own - other) * (category.direction === "higher" ? 1 : -1) > 0 ? "win" : "loss");
    return { key: category.key, own, opponent: other, result } as const;
  });
  let projectedValue: number | null = null;
  // Category mode reports no scalar score (no fixed category blend, FR9-D2); only whether every matchup result is known.
  let matchupKnown = false;
  if (snapshot.rules.scoring.mode === "points") projectedValue = !missingSelectedForecast && (scheduledGames === 0 || forecastedOpportunities > 0) && needed.length && needed.every(key => finite(stats[key])) ? Object.entries(snapshot.rules.scoring.weights).filter(([key, weight]) => weight !== 0 && !leftOut(key)).reduce((sum, [key, weight]) => sum + stats[key]! * weight, 0) : null;
  else {
    limitations.add("Category outcomes use provisional means; calibrated joint probabilities are unavailable.");
    if (!opponent) limitations.add("Opponent projection is unavailable; matchup strategy is unverified.");
    matchupKnown = !missingSelectedForecast && (scheduledGames === 0 || forecastedOpportunities > 0) && categoryResults.every(row => row.result !== "unknown") && categoryResults.length > 0;
  }
  const minimum = snapshot.rules.goalieMinimum;
  // A zero requirement means the league has no goalie minimum, so its checks are bypassed.
  const hasMinimum = finite(minimum.required) && minimum.required > 0;
  const minimumWindowVerified = goalieMinimumWindowVerified(snapshot);
  if (hasMinimum && !minimumWindowVerified) limitations.add("Goalie minimum progress applies to an unverified or narrower period; coverage cannot be confirmed for this range.");
  let projected = minimum.credited, confirmed = 0, startsKnown = true, partialStarts = false;
  const minimumAlreadyMet = minimum.required === 0 || minimum.required !== null && finite(minimum.credited) && minimum.credited >= minimum.required;
  const goalieByTeamGame = new Map<string, number>();
  for (const play of chosen.values()) if (play.player.playerClass === "goalie") {
    if (play.forecast?.confirmedStart) confirmed++;
    const probability = play.settled ? 0 : startChance(play.forecast);
    const key = `${play.game.id}:${play.player.teamAbbreviation}`;
    const mass = finite(probability) ? (goalieByTeamGame.get(key) ?? 0) + probability : null;
    // Above 1 is inconsistent evidence: the team-game's starts are unknown, never capped at 1 (W2-8 D2).
    if (mass !== null && mass <= 1 + START_MASS_TOLERANCE) goalieByTeamGame.set(key, mass);
    else {
      if (mass !== null) limitations.add("Goalie start chances for one team-game sum above 1; its expected starts are unknown.");
      startsKnown = false; if (!minimumAlreadyMet) projected = null;
    }
  }
  const expectedStarts = startsKnown ? [...goalieByTeamGame.values()].reduce((sum, value) => sum + value, 0) : null;
  if (hasMinimum && minimum.counts === "unknown" && !minimumAlreadyMet) projected = null;
  else if (finite(projected)) {
    projected += [...goalieByTeamGame.values()].reduce((sum, value) => sum + value, 0); partialStarts = !startsKnown;
    // Every start is an appearance, so projected starts are a floor for appearances; relief appearances can only add.
    if (hasMinimum && minimum.counts === "appearances" && !minimumAlreadyMet) limitations.add("Goalie appearances are projected from starts, a floor: relief appearances can add more.");
  }
  if (!minimumWindowVerified && hasMinimum) projected = null;
  // TJ 2026-12-09: the minimum is not at risk when the plan's lined-up starts meet it (one per team-game, confirmed or the
  // likelier starter) or when projected starts put the team on pace to meet it.
  const plannedStartGames = new Set([...chosen.values()].filter(play => play.player.playerClass === "goalie"
    && (startChance(play.forecast) ?? 0) > PLANNED_START_PROBABILITY)
    .map(play => `${play.game.id}:${play.player.teamAbbreviation}`));
  const plannedMeets = hasMinimum && minimumWindowVerified && countsStartsFloor(minimum.counts) && finite(minimum.credited)
    && minimum.credited + plannedStartGames.size >= (minimum.required ?? 0);
  const risk = hasMinimum && !minimumAlreadyMet && !plannedMeets && (projected === null || projected < (minimum.required ?? 0));
  const shortfallKnown = risk && projected !== null && !partialStarts;
  // A met minimum is not at risk, but an unknown upcoming start keeps the projected readout unknown, never a partial sum.
  if (partialStarts) projected = null;
  if (risk && intent.goalieCoverage === "cover") limitations.add("Goalie minimum coverage is not verified.");
  if (hasMinimum && intent.goalieCoverage === "cover" && intent.goalieWindow !== "any") {
    const available = games.some(game => preferredGoalieDate(game.date, intent) && snapshot.players.some(player => player.playerClass === "goalie" && player.teamAbbreviation === game.teamAbbreviation &&
      (snapshot.roster.some(entry => entry.playerId === player.id) || ["free_agent", "manager_available", "waivers"].includes(player.availability)) &&
      (startChance(forecasts.get(`${player.id}:${game.id}`)) ?? 0) > 0));
    if (!available) limitations.add("Preferred goalie coverage window has no verified usable start; coverage is infeasible with current evidence.");
    else if (![...chosen.values()].some(play => play.player.playerClass === "goalie" && preferredGoalieDate(play.game.date, intent))) limitations.add("This plan does not cover the preferred goalie window.");
  }
  if (hasMinimum && (minimum.counts === "unknown" || minimum.penalty === "unknown")) limitations.add("Goalie minimum semantics are incomplete.");
  if (risk && minimum.penalty === "lose_goalie_categories" && snapshot.rules.scoring.mode === "categories") { matchupKnown = false; limitations.add("Goalie-category forfeiture risk makes the matchup projection incomplete."); }
  if (risk && minimum.penalty === "lose_goalie_points" && snapshot.rules.scoring.mode === "points") {
    // Only a known shortfall forfeits; unknown progress keeps the goalie points and says so.
    if (!shortfallKnown) limitations.add("Goalie minimum progress is unknown, so projected points still count goalie points that a missed minimum would wipe out.");
    else if (projectedValue !== null) {
      projectedValue -= goaliePoints(goalieStats, snapshot.rules.scoring.weights);
      limitations.add("This plan misses the goalie minimum, so projected points leave out every goalie point, plus and minus: the league wipes them out.");
    }
  }
  // Read by every comparison of two plans (`pointsComparison`). With no goalie points at all there is nothing to lose, and starts
  // still to come that reach the minimum by themselves reach it whatever was played so far. Covering the minimum puts projected
  // starts before points, so there only those prove it, and any goalie left could still be started (V-09).
  const goaliePlays = [...playsByDate.values()].flat().filter(play => play.player.playerClass === "goalie").map(play => ({ playerId: play.player.id, gameId: play.game.id, date: play.game.date })), cover = intent.goalieCoverage === "cover";
  const reachedAnyway = hasMinimum && minimumWindowVerified && countsStartsFloor(minimum.counts) && !finite(minimum.credited) && Math.max(cover ? 0 : plannedStartGames.size, expectedStarts ?? 0) >= minimum.required!;
  const bankedGoaliePoints = goaliePoints(realizedGoalieStats(snapshot.realized), snapshot.rules.scoring.weights);
  const goaliePointsState: WithGoaliePoints["goaliePoints"] = !hasMinimum || minimum.penalty !== "lose_goalie_points" || snapshot.rules.scoring.mode !== "points" ? undefined
    : { state: !risk || reachedAnyway || !bankedGoaliePoints && !(cover ? goaliePlays.length : [...chosen.values()].some(play => play.player.playerClass === "goalie")) ? "kept" : shortfallKnown ? "lost" : "unknown", banked: bankedGoaliePoints, plays: goaliePlays };
  if (totalsUnresolved.length || !opportunitiesComplete) { projectedValue = null; matchupKnown = false; }
  const legal = timeline.legal && !invalidLocks && !weeklyEvidenceMissing && !snapshot.rules.unsupported.length && snapshot.rules.lineupMode !== "unsupported" && (snapshot.rules.lineupMode !== "weekly" || dates.every(date => !!lineupPeriodForDate(date)?.lockAt)) && !slotDiagnostics.some(item => item.severity === "error");
  if ([...chosen.values()].some(play => ["baseline", "blended"].includes(play.forecast?.sourceKind ?? ""))) limitations.add("Includes provisional baseline estimates; no calibrated uncertainty.");
  if (conflictingTargets.size) { projectedValue = null; matchupKnown = false; }
  const assignmentValue = unresolved.length || (scheduledGames > 0 && forecastedOpportunities === 0) ? null
    : [...chosen.values()].reduce<number | null>((sum, play) => { const value = playValue(play, snapshot, opponent, applicability); return sum === null || value === null ? null : sum + value; }, 0);
  const inputEligible = legal && opportunitiesComplete && !unresolved.length && coverageKnown && assignmentValue !== null && !invalidLocks && !weeklyEvidenceMissing && !snapshot.rules.unsupported.length;
  const categoryMode = snapshot.rules.scoring.mode === "categories";
  if (categoryMode) limitations.add("Schedule-capacity estimate (not category-optimized): category assignments use schedule capacity and supported componentwise changes. Incomparable tradeoffs have no approved overall utility; start/sit and acquisition recommendations need manager choice.");
  // Complete per-category facts remain comparable without certifying a scalar
  // winner. This also bypasses scalar category bench-counterfactual certification.
  const recommendationEligible = inputEligible && !categoryMode;
  const unresolvedWithReasons = [...new Map(unresolved.map(issue => [`${issue.date}:${issue.playerId}:${issue.gameId}`, issue])).values()]
    .map(issue => ({ ...issue, reasons: [...new Set(coverage.exclusions.filter(row => row.playerId === issue.playerId
      && row.gameId === issue.gameId && (!issue.missingTargets.length || issue.missingTargets.includes(row.targetKey)))
      .flatMap(row => row.reasons))].sort() }));
  const activeSlots = expandActiveSlots(snapshot.rules.rosterSlots).activeSlots;
  const exclusions: NonNullable<PlanEvaluation["recommendation"]>["exclusions"] = [...playsByDate.entries()].flatMap(([date, plays]) => plays.filter(play => !chosen.has(`${play.player.id}:${play.game.id}`)).map(play => {
    const eligibleSlots = activeSlots.filter(slot => canEligibilityOccupySlot(normalizeEligibility(play.player.eligiblePositions), slot.type));
    const competing = assignments.filter(row => row.date === date && eligibleSlots.some(slot => slot.id === row.slotId));
    // Fixed weekly assignments are not necessarily explicit user/provider locks.
    const locks = snapshot.lockedAssignments.filter(lock => snapshot.rules.lineupMode === "weekly"
      ? lineupPeriodForDate(lock.date)?.id === windowByDate.get(date) : lock.date === date);
    const weeklyPeriod = snapshot.rules.lineupMode === "weekly" ? lineupPeriodForDate(date) : null;
    const weeklyLockedOut = !!weeklyPeriod?.lockAt && Number.isFinite(time(weeklyPeriod.lockAt))
      && !weeklyCandidates.get(weeklyPeriod.id)?.some(candidate => candidate.player.id === play.player.id);
    const value = playValue(play, snapshot, opponent, applicability);
    const reason = locks.some(lock => lock.playerId === play.player.id && lock.slotId === null) ? "locked_bench"
      : !eligibleSlots.length ? "ineligible"
        : weeklyLockedOut ? "weekly_lock"
          : eligibleSlots.every(slot => locks.some(lock => lock.slotId === slot.id)) ? "locked_capacity"
            : !recommendationEligible ? "unresolved_quality"
              : objective === "agp" ? "schedule_capacity"
                : value !== null && value < 0 && competing.length < eligibleSlots.length ? "negative_value" : "whole_lineup_scoring";
    return { date, playerId: play.player.id, gameId: play.game.id, reason, value, competingPlayerIds: competing.map(row => row.playerId) };
  }));
  // A capacity-chosen lineup is comparable on approved totals; it is never a quality recommendation.
  const comparisonInputs = legal && opportunitiesComplete && !totalsUnresolved.length && coverageKnown && (assignmentValue !== null || capacitySelected)
    && !invalidLocks && !weeklyEvidenceMissing && !snapshot.rules.unsupported.length;
  const outcomeKnown = snapshot.rules.scoring.mode === "points" ? projectedValue !== null : matchupKnown;
  const comparisonEligible = comparisonInputs && outcomeKnown && [...playsByDate.values()].flat()
    .filter(play => !snapshot.lockedAssignments.some(lock => lock.date === play.game.date && lock.playerId === play.player.id && lock.slotId === null))
    .every(play => scoringTargets(snapshot, play, applicability).every(key => forecastAllows(play.forecast, key, "comparison")));
  // The per-player evidence gate (see `playerValueKnown`): every play of his, active or benched, must be priced.
  const valueUnknownPlayerIds = [...new Set([...playsByDate.values()].flat().filter(play => play.player.eligibilityVerified !== true
    || !play.forecast || scoringTargets(snapshot, play, applicability).some(key => !forecastAllows(play.forecast, key, "totals")
      || !forecastAllows(play.forecast, key, "comparison") || !finite(play.forecast!.stats[key])))
    .map(play => play.player.id)), ...snapshot.roster.flatMap(entry => snapshot.players.find(player => player.id === entry.playerId)?.teamAbbreviation ? [] : [entry.playerId])]
    .sort().filter((id, index, ids) => ids.indexOf(id) === index);
  // Difference-based comparison (W1 P0 #27, TJ 2026-11-12): price the known part and list the active plays whose
  // value is unknown. Admitted only when every other comparison input holds and each unresolved issue is a plain
  // unknown value (an eligibility-verified player, no conflicting evidence); a benched unknown play scores 0.
  let knownComparison: PlanEvaluation["knownComparison"] = null;
  if (snapshot.rules.scoring.mode === "points" && legal && opportunitiesComplete && coverageKnown && !conflictingTargets.size
    && !invalidLocks && !weeklyEvidenceMissing && !snapshot.rules.unsupported.length
    && unresolved.every(issue => playFor.get(`${issue.playerId}:${issue.gameId}`)?.player.eligibilityVerified === true
      && !issue.reasons?.includes("conflicting_forecast"))) {
    const weights = Object.entries(snapshot.rules.scoring.weights).filter(([, weight]) => weight !== 0);
    const known: StatLine = { ...snapshot.realized }, knownGoalies: StatLine = realizedGoalieStats(snapshot.realized);
    const unknownActive: string[] = [], unknownPlayers = new Set<string>();
    let priced = weights.every(([, weight]) => finite(weight));
    for (const play of chosen.values()) {
      const required = scoringTargets(snapshot, play, applicability);
      const usable = !!play.forecast && play.player.eligibilityVerified === true && required.every(key =>
        forecastAllows(play.forecast, key, "totals") && forecastAllows(play.forecast, key, "comparison") && finite(play.forecast!.stats[key]));
      if (!usable) { unknownActive.push(`${play.player.id}:${play.game.id}`); unknownPlayers.add(play.player.id); continue; }
      for (const key of required) {
        known[key] = (known[key] ?? 0)! + play.forecast!.stats[key]!;
        if (play.player.playerClass === "goalie") knownGoalies[key] = (knownGoalies[key] ?? 0)! + play.forecast!.stats[key]!;
      }
    }
    // A benched play with a value must still be approved for comparison, as the full comparison requires. One with no value
    // has nothing to approve: a benched player without a projection leaves the known part known.
    priced &&= [...playsByDate.values()].flat().every(play => unknownPlayers.has(play.player.id) || !play.forecast
      || scoringTargets(snapshot, play, applicability).some(key => !finite(play.forecast!.stats[key]))
      || scoringTargets(snapshot, play, applicability).every(key => forecastAllows(play.forecast, key, "comparison")));
    const knownValue = weights.reduce((sum, [key, weight]) => sum + (known[key] ?? 0)! * weight, 0) - (goaliePointsState?.state === "lost" ? goaliePoints(knownGoalies, snapshot.rules.scoring.weights) : 0);
    // Every unknown-valued roster player is listed, active or not: an added or dropped unknown player changes the set,
    // so that plan never compares (an unknown candidate is unknown for rankings, decision 47).
    if (priced && finite(knownValue)) knownComparison = { knownValue, unknownActive: unknownActive.sort(),
      unknownPlayerIds: [...new Set([...unknownPlayers, ...valueUnknownPlayerIds])].sort() };
  }
  const plannedRows = assignments.filter(row => !heldKeys.has(`${row.playerId}:${row.gameId}`)
    && !startedRows.some(started => started.playerId === row.playerId && started.gameId === row.gameId)).length;
  const goalieChoices = goalieChoicesFor([...new Set(dates.map(date => snapshot.rules.lineupMode === "weekly" ? windowByDate.get(date)! : date))].map(scope => {
    const days = dates.filter(date => (snapshot.rules.lineupMode === "weekly" ? windowByDate.get(date) : date) === scope), { locks } = scopeForDate(days[0]);
    const seated = snapshot.rules.lineupMode === "weekly" ? new Set((weeklyCandidates.get(scope) ?? []).map(play => play.player.id)) : null;
    const plays = days.flatMap(date => playsByDate.get(date) ?? []).filter(play => play.player.playerClass === "goalie" && (!seated || seated.has(play.player.id))
      && canEligibilityOccupySlot(normalizeEligibility(play.player.eligiblePositions), "G") && !locks.some(lock => lock.playerId === play.player.id && lock.slotId === null));
    const taken = new Set([...locks.filter(lock => !plays.some(play => play.player.id === lock.playerId)).map(lock => lock.slotId), ...startedRows.filter(row => days.includes(row.date)).map(row => row.slotId)]);
    return { scope, slots: goalieSlots.filter(slot => !taken.has(slot.id)).length, plays, forced: (id: string) => locks.some(lock => lock.playerId === id && lock.slotId !== null) };
  }), snapshot.players, forecasts, chosen);
  const evaluation: PlanEvaluation & WithStartCounts & WithGoaliePoints = { ...withStarts(chosen.values()), ...(goalieChoices.length ? { goalieChoices } : {}), assignmentValue, comparisonEligible, knownComparison, ...(goaliePointsState ? { goaliePoints: goaliePointsState } : {}), valueUnknownPlayerIds,
    forecastManifestId: conflictingTargets.size
      ? `${snapshot.forecastManifest?.id ?? snapshot.id}:conflict:${conflictFingerprint(coverage.exclusions
        .filter(row => row.reasons.includes("conflicting_forecast")))}` : snapshot.forecastManifest?.id ?? snapshot.id,
    forecastInputs: [...chosen.values()].flatMap(play => play.forecast ? [{ ...play.forecast, stats: { ...play.forecast.stats } }] : []),
    recommendation: { eligible: recommendationEligible, mode: recommendationEligible ? "quality" : "schedule_capacity",
    reasons: recommendationEligible ? [] : [...limitations], exclusions, unresolved: unresolvedWithReasons, coverage },
    selectionMethod: unresolved.length ? "schedule_capacity" : "quality", objective, steps, legal, budgetVerified: timeline.budgetVerified,
    assignments, scheduledGames, activeGames: plannedRows, benchGames: Math.max(0, scheduledGames - plannedRows), projectedValue, projectedStats: stats,
    categoryResults, goalie: { credited: minimum.credited, confirmed, projected, expectedStarts, required: minimum.required, risk, minimumSatisfied: minimum.required === null ? null : minimumAlreadyMet }, acquisitions: { ...timeline.acquisitions }, limitations: [...limitations] };
  if (!includeBenchEvidence) return evaluation;
  const playByKey = new Map([...playsByDate.values()].flat().map(play => [`${play.player.id}:${play.game.id}`, play]));
  const rowValue = (row: PlanningAssignment) => {
    const play = playByKey.get(`${row.playerId}:${row.gameId}`);
    return play ? playValue(play, snapshot, opponent, applicability) : null;
  };
  const budget = benchBudget ?? { maxEvaluations: defaultWorkQuotas(snapshot).benchEvaluations, evaluated: 0,
    deadline: Infinity, workQuotaReached: false, timeLimitReached: false };
  return explainBenchDecisions({ snapshot, intent, evaluation, budget, pointsCoverageTarget: coverageKnown ? pointsCoverageTarget : null,
    scopeForDate, evaluateForced: lock => {
      const player = snapshot.players.find(item => item.id === lock.playerId)!;
      if (snapshot.rules.scoring.mode !== "points" || player.playerClass === "goalie") {
        return evaluatePlan({ ...snapshot, lockedAssignments: [...snapshot.lockedAssignments, { ...lock, slotId: lock.slotId! }] }, intent, objective, steps, false);
      }
      // Additive skater scores need only the affected matching window. Preserve
      // every goalie assignment/minimum input and reuse already resolved plays.
      const scope = scopeForDate(lock.date), window = windowByDate.get(lock.date);
      const candidates = snapshot.rules.lineupMode === "weekly" ? weeklyCandidates.get(window!) ?? [] : playsByDate.get(lock.date) ?? [];
      const placed = assign(snapshot, intent, objective, candidates, lock.date, scope.locks,
        new Set<string>(), applicability, [], undefined, lock.playerId)
        .filter(row => snapshot.players.find(item => item.id === row.playerId)?.playerClass === "skater");
      const replacement = scope.dates.flatMap(date => placed.flatMap(row => {
        const play = playsByDate.get(date)?.find(item => item.player.id === row.playerId);
        return play ? [{ ...row, date, gameId: play.game.id }] : [];
      }));
      const removed = assignments.filter(row => scope.dates.includes(row.date)
        && snapshot.players.find(item => item.id === row.playerId)?.playerClass === "skater");
      const forced = [...assignments.filter(row => !removed.includes(row)), ...replacement];
      const oldValues = removed.map(rowValue), newValues = replacement.map(rowValue);
      const delta = oldValues.every(finite) && newValues.every(finite)
        ? newValues.reduce((sum, value) => sum + value, 0) - oldValues.reduce((sum, value) => sum + value, 0) : null;
      return { legal, budgetVerified: timeline.budgetVerified, assignments: forced,
        assignmentValue: delta === null || assignmentValue === null ? null : assignmentValue + delta,
        projectedValue: delta === null || projectedValue === null ? null : projectedValue + delta,
        goalie: evaluation.goalie, categoryResults: [],
        forecastInputs: forced.flatMap(row => { const play = playByKey.get(`${row.playerId}:${row.gameId}`); return play?.forecast ? [play.forecast] : []; }) };
    } });
}

function compareCategoryEvaluations(snapshot: PlanningSnapshot, a: PlanEvaluation, b: PlanEvaluation, target: number | null) {
  if (!a.comparisonEligible || !b.comparisonEligible || !a.legal || !b.legal || !a.budgetVerified || !b.budgetVerified
    || !a.forecastManifestId || a.forecastManifestId !== b.forecastManifestId) return "unknown";
  const categories = snapshot.rules.scoring.categories;
  const rows = categories.map(category => [a.categoryResults.find(row => row.key === category.key), b.categoryResults.find(row => row.key === category.key)]);
  if (rows.some(([left, right]) => !left || !right || !finite(left.opponent) || left.opponent !== right.opponent)) return "unknown";
  let relation = categoryRelation(rows.map(([left]) => left?.own ?? null), rows.map(([, right]) => right?.own ?? null), categories);
  if (relation === "unknown") return relation;
  let coveragePreferred = false;
  if (target !== null) {
    if (!finite(a.goalie.projected) || !finite(b.goalie.projected)) return "unknown";
    const left = Math.min(target, a.goalie.projected), right = Math.min(target, b.goalie.projected);
    if (left !== right) {
      relation = left > right ? "better" : "worse";
      coveragePreferred = true;
    }
  } else if (a.goalie.required !== null && !a.goalie.minimumSatisfied
    && (a.goalie.projected !== b.goalie.projected || a.goalie.risk !== b.goalie.risk)) {
    // Accepting risk does not assign a utility to different coverage scenarios.
    return "tradeoff";
  }
  // Decision 51: more starts never outranks a worse ratio (no materiality threshold): the plan with more games is only
  // "better" when none of its ratio categories (GAA, SV%, SH%…) is worse; otherwise it is a tradeoff for the manager.
  if (a.objective === b.objective && a.objective === "agp" && compareStarts(a, b) && !coveragePreferred) {
    const [more, fewer] = compareStarts(a, b) > 0 ? [a, b] : [b, a];
    relation = ratioCategoriesWorse(snapshot, more, fewer).length ? "tradeoff" : compareStarts(a, b) > 0 ? "better" : "worse";
  }
  let lowerCost = false, higherCost = false;
  for (const period of new Set([...Object.keys(a.acquisitions), ...Object.keys(b.acquisitions)])) {
    const left = a.acquisitions[period] ?? 0, right = b.acquisitions[period] ?? 0;
    if (!finite(left) || !finite(right)) return "unknown";
    lowerCost ||= left < right;
    higherCost ||= left > right;
  }
  const adds = (plan: PlanEvaluation) => plan.steps.filter(step => step.type === "add").length;
  lowerCost ||= adds(a) < adds(b);
  higherCost ||= adds(a) > adds(b);
  if (lowerCost && higherCost || relation === "better" && higherCost || relation === "worse" && lowerCost) return "tradeoff";
  if (relation === "equal" && (lowerCost || higherCost)) {
    // Equality is exact in retained native-unit values (zero computational
    // tolerance), including relevant minimum/coverage facts. No significance
    // floor, category weighting or five-percent tie rule is applied.
    if (a.goalie.required !== b.goalie.required || a.goalie.credited !== b.goalie.credited
      || a.goalie.confirmed !== b.goalie.confirmed || a.goalie.projected !== b.goalie.projected
      || a.goalie.risk !== b.goalie.risk || a.goalie.minimumSatisfied !== b.goalie.minimumSatisfied) return "tradeoff";
    return lowerCost ? "better" : "worse";
  }
  return relation;
}
const startGains = new WeakMap<PlanEvaluation, { reference: PlanEvaluation; net: NetStarts }>();
/** A plan's starts over one reference, kept while plans are sorted against it. */
function gainedStarts(evaluation: PlanEvaluation, reference: PlanEvaluation): NetStarts {
  const held = startGains.get(evaluation);
  if (held?.reference === reference) return held.net;
  const net = netStarts(evaluation, reference); startGains.set(evaluation, { reference, net }); return net;
}
function compareEvaluations(a: PlanEvaluation, b: PlanEvaluation, intent: PlanIntent, preferred: PlanningObjective, pointsCoverageTarget: number | null, categoryMode: boolean,
  outcomeReference?: PlanEvaluation, startsReference?: PlanEvaluation): number {
  // Against holding on the same goal: what each plan surely gains, then its known starts (TJ #434).
  const reference = a.objective === "agp" ? startsReference : outcomeReference;
  const starts = reference ? byProvenStarts(gainedStarts(a, reference), gainedStarts(b, reference)) : compareStarts(b, a);
  if (a.objective !== b.objective) return a.objective === preferred ? -1 : 1;
  // Category presentation orders only the declared starts objective. Partial
  // dominance is handled by frontier filtering, never used as a global sort.
  if (categoryMode) {
    if (pointsCoverageTarget !== null && a.comparisonEligible && b.comparisonEligible
      && a.forecastManifestId === b.forecastManifestId && finite(a.goalie.projected) && finite(b.goalie.projected)) {
      const difference = Math.min(pointsCoverageTarget, b.goalie.projected) - Math.min(pointsCoverageTarget, a.goalie.projected);
      if (difference) return difference;
    }
    return a.objective === "agp" ? starts : 0;
  }
  if (intent.goalieCoverage === "cover" && a.goalie.risk !== b.goalie.risk) return a.goalie.risk ? 1 : -1;
  if (a.objective === "outcome" && pointsCoverageTarget !== null && finite(a.goalie.projected) && finite(b.goalie.projected)) {
    const difference = Math.min(pointsCoverageTarget, b.goalie.projected) - Math.min(pointsCoverageTarget, a.goalie.projected);
    if (difference) return difference;
  }
  if (a.objective === "agp" && starts) return starts;
  // Points outcome against the no-move plan (TJ, 2026-11-12, decision 132.1): the difference-based net, so an unknown
  // player's unchanged games cancel; a plan whose net is unknown ranks after every known one. With a fully priced
  // reference this orders exactly as the totals do.
  if (a.objective === "outcome" && outcomeReference) {
    const left = comparablePointsDelta(a, outcomeReference) ?? -Infinity, right = comparablePointsDelta(b, outcomeReference) ?? -Infinity;
    if (left !== right) return right - left;
  } else if ((a.projectedValue ?? a.assignmentValue ?? -Infinity) !== (b.projectedValue ?? b.assignmentValue ?? -Infinity)) return (b.projectedValue ?? b.assignmentValue ?? -Infinity) - (a.projectedValue ?? a.assignmentValue ?? -Infinity);
  if (starts) return starts;
  if (intent.goalieCoverage === "cover" && intent.goalieWindow !== "any") {
    const preferredCount = (evaluation: PlanEvaluation) => evaluation.assignments.filter(row => row.slotId.startsWith("G#") && preferredGoalieDate(row.date, intent)).length;
    return preferredCount(b) - preferredCount(a);
  }
  return 0;
}
function safeAlternative(snapshot: PlanningSnapshot, baseline: PlanEvaluation, evaluation: PlanEvaluation,
  pointsCoverageTarget: number | null): boolean {
  if (snapshot.rules.scoring.mode === "categories") {
    const relation = compareCategoryEvaluations(snapshot, evaluation, baseline, pointsCoverageTarget);
    return relation === "better" || relation === "tradeoff";
  }
  const hasDrop = evaluation.steps.some(step => !!step.dropPlayerId || step.type === "drop");
  if (evaluation.objective === "agp" && compareStarts(evaluation, baseline) > 0 &&
    (baseline.projectedValue === null || evaluation.projectedValue === null || evaluation.projectedValue >= baseline.projectedValue)) {
    if (!hasDrop) return true;
    // A schedule comparison needs a complete opportunity basis, but missing
    // quality forecasts do not make a legal capacity comparison unavailable.
    const required = new Set([...snapshot.roster.map(row => row.playerId),
      ...evaluation.steps.flatMap(step => [step.playerId, ...(step.dropPlayerId ? [step.dropPlayerId] : [])])]);
    if (!scheduleAdmissionProblem(snapshot)
      && [...required].every(id => { const player = snapshot.players.find(row => row.id === id); return !!player?.teamAbbreviation || !!player?.identityGap; })) return true;
  }
  const coverageImproves = evaluation.objective === "outcome" && pointsCoverageTarget !== null
    && finite(baseline.goalie.projected) && finite(evaluation.goalie.projected)
    && Math.min(pointsCoverageTarget, evaluation.goalie.projected) > Math.min(pointsCoverageTarget, baseline.goalie.projected);
  // Difference-based (decision 132.1): an unknown net is never a supported alternative (decision 49).
  const delta = comparablePointsDelta(evaluation, baseline);
  if (delta === null || delta < 0 && !coverageImproves) return false;
  if (delta === 0 && compareStarts(evaluation, baseline) <= 0 && !coverageImproves && !(baseline.goalie.risk && !evaluation.goalie.risk)) return false;
  for (const step of evaluation.steps) if (step.dropPlayerId) {
    const added = snapshot.players.find(player => player.id === step.playerId);
    const dropped = snapshot.players.find(player => player.id === step.dropPlayerId);
    if (!added || !dropped) return false;
  }
  return true;
}
/** TJ #308: a points-league plan that loses to holding on the selected goal is never offered as a plan alternative, whichever
 * objective found it. Reaching more of a goalie minimum the manager chose to cover stays the explicit exception; category
 * leagues keep their own partial order (compareCategoryEvaluations), where a tradeoff is the manager's call. */
function losesToHold(baseline: PlanEvaluation, evaluation: PlanEvaluation, pointsCoverageTarget: number | null): boolean {
  if (pointsCoverageTarget !== null && finite(baseline.goalie.projected) && finite(evaluation.goalie.projected)
    && Math.min(pointsCoverageTarget, evaluation.goalie.projected) > Math.min(pointsCoverageTarget, baseline.goalie.projected)) return false;
  return againstHold(baseline.objective === "outcome" ? "points" : "games", netStarts(evaluation, baseline),
    comparablePointsDelta(evaluation, baseline), totalsComplete(evaluation, baseline)) === "worse";
}
/** An edited plan (options swapped in a suggested chain) re-checked whole by the evaluator, against the no-move plan it was
 * suggested beside (TJ #308). `usable` is the evaluator's own legality and add-budget verdict: the same player twice, a
 * dropped player added back, locks, waivers and allowances are all its rules, never restated here. */
export type PlanCheck = { usable: boolean; reason: string | null; netGames: number; starts?: NetStarts; netPoints: number | null; meetsGoalieMinimum: boolean;
  /** A projection is missing from this plan's points total or Hold's (TJ #336). */ pointsIncomplete?: true;
  /** `netPoints` holds only if the goalie minimum is reached (V-08). */ conditional?: true;
  /** The edited plan's own day-by-day facts and keep-him options; absent when it can't be used. */
  facts?: PlanFacts; keep?: Record<string, KeepOption>;
  /** Only for a preview: the move is legal, but whether an add is left for it isn't known. Its facts are there, and it can't be used yet. */ budgetUnknown?: true };
export function checkPlanSteps(snapshot: PlanningSnapshot, intent: PlanIntent, baseline: PlanEvaluation, steps: PlanStep[], preview = false): PlanCheck {
  const verdict = (tried: PlanStep[]) => {
    const evaluation = evaluatePlan(snapshot, intent, baseline.objective, tried, false), usable = evaluation.legal && evaluation.budgetVerified;
    return { evaluation, usable, ...netGamesOf(evaluation, baseline), netPoints: comparablePointsDelta(evaluation, baseline), partial: partialNet(evaluation, baseline), ...(gainIsConditional(evaluation, baseline) ? { conditional: true as const } : {}), ...(totalsComplete(evaluation, baseline) ? {} : { pointsIncomplete: true as const }) };
  };
  const { evaluation, usable, netGames, netPoints, starts } = verdict(steps);
  const check: PlanCheck = { usable, reason: usable ? null : evaluation.limitations[0] ?? null, netGames, ...(starts ? { starts } : {}), netPoints, meetsGoalieMinimum: !evaluation.goalie.risk, ...(netPoints !== null && gainIsConditional(evaluation, baseline) ? { conditional: true as const } : {}), ...(totalsComplete(evaluation, baseline) ? {} : { pointsIncomplete: true as const }) };
  if (!usable && !(preview && evaluation.legal)) return check;
  const ids = new Set([...snapshot.roster.map(row => row.playerId), ...steps.flatMap(step => [step.playerId, ...(step.dropPlayerId ? [step.dropPlayerId] : [])])]);
  const facts = planFacts(snapshot, baseline, evaluation, steps, forecastPointsReader(resolvePlanningContributions(snapshot, { playerIds: ids, consumer: "rso", usePolicy: currentRsoUsePolicy() })));
  return usable ? { ...check, facts, keep: keepOptions(steps, facts, verdict) } : { ...check, facts, budgetUnknown: true };
}
/** Marginal lineup capacity only: one hypothetical extra roster place, no acquisition/drop claim. */
function defaultWorkQuotas(snapshot: PlanningSnapshot) {
  const startDay = Date.parse(`${snapshot.context.startDate}T00:00:00Z`);
  const endDay = Date.parse(`${snapshot.context.endDate}T00:00:00Z`);
  const days = Number.isFinite(startDay) && Number.isFinite(endDay)
    ? Math.max(1, Math.floor((endDay - startDay) / 86_400_000) + 1) : 1;
  const available = snapshot.players.filter(player => ["free_agent", "manager_available", "waivers"].includes(player.availability)).length;
  // More dates and candidates make each evaluation costlier. These are work
  // bounds, not wall-clock guesses, so identical inputs visit the same frontier.
  const rangeScale = Math.sqrt(Math.ceil(days / 14));
  const scale = Math.sqrt(Math.ceil(days / 14) * Math.ceil(Math.max(1, available) / 25));
  // Bench checks operate on the returned roster, independent of catalog size.
  return { evaluations: Math.max(12, Math.floor(250 / scale)), fitGroups: Math.max(4, Math.floor(80 / scale)),
    benchEvaluations: Math.max(12, Math.floor(250 / rangeScale)) };
}

export function scheduleFits(snapshot: PlanningSnapshot, intent: PlanIntent, baseline: PlanEvaluation, budgetMs = Infinity, maxGroups = defaultWorkQuotas(snapshot).fitGroups, includeZero = false) {
  const started = Date.now();
  const owned = new Set(snapshot.roster.map(entry => entry.playerId));
  const groups = new Map<string, PlanningPlayer[]>();
  const teams = new Set(snapshot.games.filter(game => game.status === "scheduled" && eligibleGame(game, snapshot)).map(game => game.teamAbbreviation));
  for (const player of snapshot.players) {
    if (owned.has(player.id) || intent.excludedPlayerIds.includes(player.id) || !player.teamAbbreviation || !teams.has(player.teamAbbreviation) || player.availability === "rostered" || !player.eligiblePositions.length) continue;
    // An Out player adds no games, so he never stands in for his group's fit (TJ, 2026-11-16).
    if (providerListsOut(player)) continue;
    if (includeZero && (!player.eligibilityVerified || !normalizeEligibility(player.eligiblePositions).valid
      || normalizeEligibility(player.eligiblePositions).playerClass !== player.playerClass)) continue;
    // Teammates in goal share a schedule but not a start chance, so each goalie is his own group.
    // So is a skater who misses a game his teammates play.
    const key = `${player.teamAbbreviation}:${[...player.eligiblePositions].sort().join(",")}${player.playerClass === "goalie" || gamesMissed(snapshot, player).length ? `:${player.id}` : ""}`;
    groups.set(key, [...(groups.get(key) ?? []), player]);
  }
  const ordered = [...groups].sort(([a], [b]) => a.localeCompare(b));
  // Resolve forecasts once for the roster and every group's stand-in, not once per group: each resolution walks the
  // whole catalog (~3,300 rows), which made this loop most of a plan's time. Only these players' rows are read below.
  const prepared = prepareEvaluation(snapshot, includeZero ? undefined : new Set([...owned,
    ...ordered.slice(0, maxGroups).map(([, group]) => [...group].sort((a, b) => a.id.localeCompare(b.id))[0].id)]));
  const fits: NonNullable<PlanningResult["scheduleFits"]> = [];
  let complete = true, timeLimitReached = false, workQuotaReached = false, groupsEvaluated = 0;
  for (const [, group] of ordered) {
    if (groupsEvaluated >= maxGroups) { complete = false; workQuotaReached = true; break; }
    if (budgetMs !== Infinity && Date.now() - started >= budgetMs) { complete = false; timeLimitReached = true; break; }
    groupsEvaluated++;
    const candidates = [...group].sort((a, b) => a.id.localeCompare(b.id));
    const player = candidates[0];
    const hypothetical = { ...snapshot, roster: [...snapshot.roster, { playerId: player.id, position: "bench" as const }],
      rules: { ...snapshot.rules, rosterSlots: { ...snapshot.rules.rosterSlots, BN: (snapshot.rules.rosterSlots.BN ?? 0) + 1 } } };
    const evaluation = evaluatePreparedPlan({ ...prepared, snapshot: { ...prepared.snapshot, roster: hypothetical.roster, rules: hypothetical.rules } },
      { ...intent, goalieCoverage: "accept_risk" }, "agp", [], false);
    const addedGames = netStarts(evaluation, baseline).value;
    if (addedGames < -START_TOLERANCE || addedGames <= START_TOLERANCE && !includeZero) continue;
    const dates = [...new Set(evaluation.assignments.map(row => row.date))].filter(date => evaluation.assignments.filter(row => row.date === date).length > baseline.assignments.filter(row => row.date === date).length);
    fits.push({ teamAbbreviation: player.teamAbbreviation!, positions: [...player.eligiblePositions], playerIds: candidates.map(row => row.id), addedGames, dates });
  }
  fits.sort((a, b) => b.addedGames - a.addedGames || a.teamAbbreviation.localeCompare(b.teamAbbreviation) || a.positions.join(",").localeCompare(b.positions.join(",")));
  return { fits, complete, groupsEvaluated, workQuotaReached, timeLimitReached };
}

/** The free agents the sequence search may add. Most starts: added games first. Best projected points: `points` first, never
 * added games (TJ #336); an unknown projection comes last. */
export function shortlist(snapshot: PlanningSnapshot, intent: PlanIntent, limit: number, fits: NonNullable<PlanningResult["scheduleFits"]>, points?: ReadonlyMap<string, number | null>): PlanningPlayer[] {
  const owned = new Set(snapshot.roster.map(entry => entry.playerId));
  const games = snapshot.games.filter(game => game.status === "scheduled" && game.date >= snapshot.context.startDate && game.date <= snapshot.context.endDate && eligibleGame(game, snapshot));
  const out = ruledOutGames(snapshot), forecasted = new Set(snapshot.forecasts.map(item => `${item.playerId}:${item.gameId}`));
  // Out players are never a planner candidate, so they never take a slot from a healthy one (TJ, 2026-11-16).
  const candidates = snapshot.players.filter(player => !owned.has(player.id) && !intent.excludedPlayerIds.includes(player.id) && ["free_agent", "manager_available", "waivers"].includes(player.availability)
    && !providerListsOut(player));
  const fitScores = new Map(fits.flatMap(fit => fit.playerIds.map(id => [id, fit.addedGames] as const)));
  const sorted = candidates.map(player => ({ player, coverage: games.filter(game => game.teamAbbreviation === player.teamAbbreviation && forecasted.has(`${player.id}:${game.id}`)).length }))
    .sort((a, b) => (points ? (points.get(b.player.id) ?? -1e9) - (points.get(a.player.id) ?? -1e9) : (fitScores.get(b.player.id) ?? 0) - (fitScores.get(a.player.id) ?? 0)) || b.coverage - a.coverage || a.player.id.localeCompare(b.player.id));
  const selected: PlanningPlayer[] = [], used = new Set<string>();
  for (const label of ["G", "C", "LW", "RW", "D", ...new Set(games.map(game => game.date).sort())]) {
    const item = sorted.find(({ player }) => !used.has(player.id) && (label.match(/^\d{4}-/) ? games.some(game => game.date === label && game.teamAbbreviation === player.teamAbbreviation && !out.has(`${player.id}:${game.id}`)) : player.eligiblePositions.includes(label)));
    if (item && selected.length < limit) { selected.push(item.player); used.add(item.player.id); }
  }
  for (const item of sorted) if (selected.length < limit && !used.has(item.player.id)) { selected.push(item.player); used.add(item.player.id); }
  return selected;
}
/** A move due "now" cannot be timed at the read's `asOf`: the next read (or the wall clock) is already later, so
 * it would be stale at once. Time it at the latest instant with the same outcome instead: a minute before the next
 * puck drop, 3:00 a.m. New York time (the next planning day), acquisition period or lineup boundary. Until then it stays a legal future
 * (conditional) move on every newer read. Null when no such instant is after `asOf`. */
export function latestEquivalentActionAt(snapshot: Pick<PlanningSnapshot, "context" | "games" | "rules">): string | null {
  const asOf = time(snapshot.context.asOf);
  const boundaries = [
    ...snapshot.games.map(game => game.startsAt ?? ""),
    planningDayEnd(planningDay(snapshot.context.asOf)),
    ...snapshot.rules.periods.flatMap(period => [period.start, period.end]),
    ...(snapshot.rules.lineupPeriods ?? []).flatMap(period => [period.start, period.end, period.lockAt ?? ""]),
  ].map(time).filter(value => Number.isFinite(value) && value >= asOf);
  const latest = Math.min(...boundaries) - 60_000;
  return Number.isFinite(asOf) && Number.isFinite(latest) && latest > asOf ? new Date(latest).toISOString() : null;
}
function* extensions(snapshot: PlanningSnapshot, intent: PlanIntent, prior: PlanStep[], candidates: PlanningPlayer[], dropOrder?: ReadonlyMap<string, number>): Generator<PlanStep[]> {
  const owned = new Set(snapshot.roster.map(entry => entry.playerId));
  for (const step of prior) {
    if (step.dropPlayerId) owned.delete(step.dropPlayerId);
    if (step.type === "add") owned.add(step.playerId);
    if (step.type === "drop") owned.delete(step.playerId);
  }
  const dates = [...new Set(snapshot.games.filter(game => game.status === "scheduled" && game.date >= snapshot.context.startDate && game.date <= snapshot.context.endDate && eligibleGame(game, snapshot)).map(game => game.date))].sort();
  // Shared retention policy: no reserve-held (frees no spot), out-injured or protected players. A roster player is
  // proposed only when the caller ranked him by a known contribution (`knownDropOrder`), in that order: a player
  // with no known value is never an automatic drop (TJ, 2026-10-21). Players added by earlier steps of this plan
  // have no no-move contribution yet; they follow the ranked ones in the policy's ownership/holdValue/id order.
  const reserved = reservedPlayerIds(snapshot.roster, prior);
  const onRoster = new Set(snapshot.roster.map(entry => entry.playerId));
  const drops = orderDropCandidates(snapshot.players.filter(player => owned.has(player.id) && dropEligible(player, intent, reserved)
    && (dropOrder?.has(player.id) || !onRoster.has(player.id))), () => null)
    .sort((a, b) => (dropOrder?.get(a.id) ?? Infinity) - (dropOrder?.get(b.id) ?? Infinity));
  const proposals: Array<{ player: PlanningPlayer; date: string; step: PlanStep }> = [];
  const dueNow = latestEquivalentActionAt(snapshot), out = ruledOutGames(snapshot);
  const useful = candidates.map(player => ({ player, dates: owned.has(player.id) ? [] : dates.filter(date => snapshot.games.some(game => game.date === date && game.teamAbbreviation === player.teamAbbreviation && !out.has(`${player.id}:${game.id}`))) }));
  const maxDates = Math.max(0, ...useful.map(item => item.dates.length));
  for (let dateIndex = 0; dateIndex < maxDates; dateIndex++) for (const { player, dates: playerDates } of useful) {
    const date = playerDates[dateIndex];
    if (!date) continue;
    const actionDate = snapshot.rules.acquisitionTiming === "next_day"
      ? new Date(Date.parse(`${date}T12:00:00Z`) - 86400000).toISOString().slice(0, 10) : date;
    let at = planningDayStart(actionDate);
    // A weekly lineup can lock between league midnight and 3:00 a.m.: an add timed at the day's start would miss that week.
    const lockAt = snapshot.rules.lineupMode === "weekly" ? lineupPeriodAtDate(date, snapshot.rules.lineupPeriods, snapshot.context.timeZone)?.lockAt : null;
    if (lockAt && time(lockAt) < time(planningDayStart(date)) && time(lockAt) >= time(zonedMidnight(date, snapshot.context.timeZone)))
      at = snapshot.rules.acquisitionTiming === "next_day" ? planningDayStart(planningDay(new Date(time(at) - 43200000).toISOString())) : new Date(time(lockAt) - 60_000).toISOString();
    if (time(at) < time(snapshot.context.asOf)) at = dueNow ?? snapshot.context.asOf;
    if (prior.length && time(at) < time(prior[prior.length - 1].effectiveAt)) continue;
    if (snapshot.rules.acquisitionTiming === "next_day" && planningDay(at) >= date) continue;
    const effectiveAt = acquisitionEffectiveAt(snapshot, player, at);
    if (!effectiveAt) continue;
    const step: PlanStep = { id: `add:${player.id}:${prior.length}:${date}`, type: "add", playerId: player.id, at, effectiveAt,
      conditional: player.availability === "waivers" || time(at) > time(snapshot.context.asOf), dependsOn: prior.length ? [prior[prior.length - 1].id] : [] };
    proposals.push({ player, date, step });
  }
  const reserveUsed = (position: string) => snapshot.roster.filter(entry => entry.position === position && owned.has(entry.playerId)).length
    + prior.filter(step => step.type === "reserve" && step.reservePosition === position).length;
  // Give every candidate/date a chance before expanding the long tail of drop choices.
  for (const { player, date, step } of proposals) {
    yield [step];
    for (const entry of [...snapshot.roster].sort((a, b) => a.playerId.localeCompare(b.playerId))) {
      const reservePlayer = snapshot.players.find(item => item.id === entry.playerId);
      if (!reservePlayer || !owned.has(entry.playerId) || ["IR", "IR+", "NA"].includes(entry.position)) continue;
      // Only a reserve slot with room: a full IR+ would make every such proposal illegal and spend the budget.
      for (const position of [...reservePlayer.reserveEligibility].sort()) if ((snapshot.rules.rosterSlots[position] ?? 0) > reserveUsed(position)) {
        const prerequisite: PlanStep = { id: `reserve:${entry.playerId}:${prior.length}:${date}`, type: "reserve", playerId: entry.playerId, reservePosition: position, at: step.at, effectiveAt: step.at, conditional: false, dependsOn: step.dependsOn };
        yield [prerequisite, { ...step, dependsOn: [prerequisite.id] }];
      }
    }
    for (const drop of drops.slice(0, 2)) if (drop.id !== player.id) yield [{ ...step, id: `${step.id}:drop:${drop.id}`, dropPlayerId: drop.id }];
  }
  for (const { player, step } of proposals) for (const drop of drops.slice(2)) if (drop.id !== player.id)
    yield [{ ...step, id: `${step.id}:drop:${drop.id}`, dropPlayerId: drop.id }];
}

/** The no-move drop ranking (`knownDropOrder`): projected points first in points leagues, then active games. */
export function noMoveDropOrder(snapshot: PlanningSnapshot, intent: PlanIntent): Map<string, number> {
  const outcome = evaluatePlan(snapshot, intent, "outcome", [], false), agp = evaluatePlan(snapshot, intent, "agp", [], false);
  // The evidence gate: an unknown player is in no tier (never ranked by games instead), so never an automatic drop.
  return knownDropOrder(snapshot.roster.flatMap(entry => snapshot.players.find(player => player.id === entry.playerId) ?? [])
    .filter(player => dropAllowed(outcome, player, intent, intent.objective === "agp" ? "agp" : "outcome")),
    player => snapshot.rules.scoring.mode === "points" ? playerAssignedPoints(snapshot, outcome, player.id) : null,
    player => agp.assignments.filter(row => row.playerId === player.id).length);
}

/** A partial lineup can use points only when at least one assigned game has a priced projection. */
export function hasKnownPointsComparison(evaluation: PlanEvaluation | null | undefined): boolean {
  return Boolean(evaluation && (evaluation.knownComparison?.unknownPlayerIds.length ?? 0) > 0
    && evaluation.assignments.length > (evaluation.knownComparison?.unknownActive.length ?? 0));
}

/** Reuse the same timed acquisition/reserve/drop proposals for bounded candidate comparisons. */
export function candidateAcquisitionSteps(snapshot: PlanningSnapshot, intent: PlanIntent, player: PlanningPlayer,
  dropOrder: ReadonlyMap<string, number> = noMoveDropOrder(snapshot, intent)) {
  return extensions(snapshot, intent, [], [player], dropOrder);
}

/** VORP S1 bounds: pruned states with an unkept drop extended per depth and objective, and alternative places that go
 * first to a dropped-player set not yet shown. */
const BEAM_RESERVE = 2, DISTINCT_DROP_SLOTS = 2;
/** Synchronous and serializable; terminate the owning Worker to cancel a running search. */
export function planRoster(snapshot: PlanningSnapshot, intent: PlanIntent, options: PlanningSearchOptions = {}): PlanningResult {
  return withPreparedEvaluations(() => searchRoster(snapshot, intent, options));
}
function searchRoster(snapshot: PlanningSnapshot, intent: PlanIntent, options: PlanningSearchOptions): PlanningResult {
  const start = Date.now();
  snapshot = sanitizeForecastInputs(snapshot);
  const sourceSnapshot = snapshot;
  const relevantPlayerIds = new Set([...snapshot.roster.map(row => row.playerId), ...intent.steps.flatMap(step => [step.playerId, ...(step.dropPlayerId ? [step.dropPlayerId] : [])])]);
  snapshot = resolvePlanningContributions(snapshot, { playerIds: relevantPlayerIds, consumer: "rso", usePolicy: currentRsoUsePolicy() });
  const maxEvaluations = Math.max(3, options.maxEvaluations ?? defaultWorkQuotas(snapshot).evaluations);
  const beamWidth = Math.max(2, options.beamWidth ?? 8);
  const maxCandidates = Math.max(1, options.maxCandidates ?? 40);
  const maxSteps = options.firstAnswer ? 0 : Math.max(0, options.maxSteps ?? 4);
  // Work quotas produce the same search frontier for the same snapshot. An explicit
  // wall-clock limit may stop at a completed phase checkpoint for responsiveness.
  const timeBudgetMs = options.timeBudgetMs == null ? Infinity : Math.max(1, options.timeBudgetMs);
  const benchBudget: BenchEvaluationBudget = {
    maxEvaluations: Number.isSafeInteger(options.maxBenchEvaluations) && options.maxBenchEvaluations! >= 0
      ? options.maxBenchEvaluations! : defaultWorkQuotas(snapshot).benchEvaluations,
    evaluated: 0, deadline: start + timeBudgetMs, workQuotaReached: false, timeLimitReached: false,
  };
  const noMoveAgp = evaluatePlan(snapshot, intent, "agp", [], false);
  const pointsCoverageTarget = pointsGoalieCoverageTarget(snapshot, intent);
  const categoryMode = snapshot.rules.scoring.mode === "categories";
  const coverageTarget = categoryMode ? categoryGoalieCoverageTarget(snapshot, intent) : pointsCoverageTarget;
  const noMoveOutcome = evaluatePlan(snapshot, intent, "outcome", [], false);
  // The manager can ask for most starts or best projected points. Points need projections that qualify for the
  // whole lineup, so until then a points request (or "auto") plans for most starts.
  const outcomeEligible = noMoveOutcome.recommendation?.eligible === true;
  // Unknown players in the lineup (decision 132.1): "Best projected points" stays the objective, compared on the known
  // part; it falls back to most starts only when even the known part can't be priced.
  const unknownPlayers = noMoveOutcome.knownComparison?.unknownPlayerIds ?? [];
  // Needs a known part to compare: at least one active game with a priced projection.
  const differenceOutcome = !categoryMode && !outcomeEligible && hasKnownPointsComparison(noMoveOutcome);
  const objective: PlanningObjective = intent.objective !== "agp" && (outcomeEligible || differenceOutcome) ? "outcome" : "agp";
  const baseline = objective === "outcome" ? noMoveOutcome : noMoveAgp;
  const selected = evaluatePlan(snapshot, intent, objective, intent.steps, false);
  const noClaimContinuations = intent.steps.flatMap((step, index) => {
    if (step.type !== "add" || !step.conditional) return [];
    const prefix = intent.steps.slice(0, index);
    const evaluation = evaluatePlan(snapshot, intent, objective, prefix, false);
    return evaluation.legal && evaluation.budgetVerified ? [{ claimStepId: step.id, evaluation }] : [];
  });
  const fitResult = scheduleFits(snapshot, intent, noMoveAgp, timeBudgetMs === Infinity ? Infinity : Math.min(2_000, timeBudgetMs / 3), options.firstAnswer ? 0 : undefined);
  const candidates = shortlist(snapshot, intent, maxCandidates, fitResult.fits, objective === "outcome" && !categoryMode ? candidateHorizonPoints(sourceSnapshot) : undefined);
  // The same drop order as Best Fit: lowest known no-move points first (points leagues), then lowest active games
  // for players whose points are unknown (the schedule-only plans), ownership only on exact ties. A player with
  // neither is never proposed; the DROP chip itself stays points-only.
  // The evidence gate (decisions 3, 47): a player whose value is unknown is in no tier, so never an automatic drop.
  const dropOrder = knownDropOrder(snapshot.roster.flatMap(entry => snapshot.players.find(player => player.id === entry.playerId) ?? [])
    .filter(player => dropAllowed(noMoveOutcome, player, intent, objective)),
    player => snapshot.rules.scoring.mode === "points" ? playerAssignedPoints(snapshot, noMoveOutcome, player.id) : null,
    // No-move starts counted so far, a known lower bound even while the lineup is not yet legal.
    player => noMoveAgp.assignments.filter(row => row.playerId === player.id).length);
  candidates.forEach(player => relevantPlayerIds.add(player.id));
  snapshot = resolvePlanningContributions(sourceSnapshot, { playerIds: relevantPlayerIds, consumer: "rso", usePolicy: currentRsoUsePolicy() });
  const limitations = new Set<string>();
  if (intent.objective !== "agp" && differenceOutcome) limitations.add(`Best projected points compares plans on their known part: ${unknownPlayers.length} player${unknownPlayers.length === 1 ? " has" : "s have"} unknown projections, so totals are incomplete, and a plan that changes their games is not ranked or recommended.`);
  else if (intent.objective === "outcome" && !outcomeEligible) limitations.add("Best projected points needs projections for your whole lineup; planning for most starts until then.");
  if (fitResult.timeLimitReached) limitations.add("Schedule-fit analysis reached its time budget; additional team/position targets remain unevaluated.");
  if (fitResult.workQuotaReached) limitations.add("Schedule-fit analysis reached its work quota; additional team/position targets remain unevaluated.");
  if (snapshot.rules.acquisitionTiming === "unknown") limitations.add("Add/drop plans need acquisition-effective timing. Review Acquisitions.");
  if (snapshot.rules.acquisitionCost === null || !snapshot.rules.periods.length || snapshot.rules.periods.some(period => period.remaining === null)) limitations.add("Add/drop plans need acquisition cost and remaining allowance for every affected period. Review Scoring, budgets, and lock windows.");
  if (categoryMode ? !baseline.comparisonEligible : baseline.projectedValue === null) limitations.add("Fantasy-point drop recommendations need game-level contribution forecasts. Legal hypothetical schedule comparisons may still be returned with net points and drop cost unknown; schedule-fit targets alone are not verified add/drop plans.");
  const availableCount = snapshot.players.filter(player => ["free_agent", "manager_available", "waivers"].includes(player.availability)).length;
  const coverageComplete = candidates.length >= availableCount;
  if (!coverageComplete) limitations.add(`Candidate shortlist contains ${candidates.length} of ${availableCount} available players.`);
  type State = { steps: PlanStep[]; evaluation: PlanEvaluation };
  const playersById = new Map(snapshot.players.map(player => [player.id, player]));
  const orderStates = (states: State[], preferred: PlanningObjective) => {
    const stableOrder = (a: State, b: State) => a.steps.map(step => step.id).join("|").localeCompare(b.steps.map(step => step.id).join("|"));
    const adds = (state: State) => state.steps.filter(step => step.type === "add").length;
    const drops = (state: State) => state.steps.filter(step => step.type === "drop" || step.dropPlayerId).length;
    // Decision 51: a category plan with a worse ratio than the no-move lineup is a tradeoff, listed after the rest and
    // never ordered by its extra starts (deterministic id order among tradeoffs).
    const tradeoff = (state: State) => categoryMode && state.steps.length > 0 && ratioCategoriesWorse(snapshot, state.evaluation, noMoveAgp).length > 0;
    states.sort((a, b) => Number(tradeoff(a)) - Number(tradeoff(b))
      || (tradeoff(a) && tradeoff(b) ? 0 : compareEvaluations(a.evaluation, b.evaluation, intent, preferred, coverageTarget, categoryMode, noMoveOutcome, noMoveAgp))
      || stableOrder(a, b));
    // Reorder only exact supported equivalents in their existing positions.
    // Pairwise category tradeoffs are not a transitive global sort relation.
    const groups = new Map<string, number[]>();
    states.forEach((state, index) => {
      const plan = state.evaluation;
      if (!plan.comparisonEligible || !plan.forecastManifestId
        || (categoryMode ? !plan.categoryResults.length || plan.categoryResults.some(row => !finite(row.own)) : !finite(plan.projectedValue))) return;
      const key = JSON.stringify(stableValue({ objective: plan.objective, manifest: plan.forecastManifestId,
        activeGames: startValue(plan), outcome: categoryMode ? plan.categoryResults : plan.projectedValue, goalie: plan.goalie,
        preferredGoalieStarts: intent.goalieCoverage === "cover" && intent.goalieWindow !== "any"
          ? plan.assignments.filter(row => row.slotId.startsWith("G#") && preferredGoalieDate(row.date, intent)).length : null,
        // Category acquisition-period tradeoffs retain the existing partial order.
        categoryCost: categoryMode ? { acquisitions: plan.acquisitions, adds: adds(state) } : null }));
      const group = groups.get(key) ?? [];
      group.push(index); groups.set(key, group);
    });
    for (const indices of groups.values()) {
      // Ownership (R7) orders an exact-equivalent group only when every dropped player's ownership is known: the
      // less-rostered drop leads. One unknown leaves the group in its id order, so the order stays transitive.
      const byOwnership = indices.every(index => !drops(states[index]) || droppedOwnership(states[index].steps, playersById) !== null);
      const ownership = (state: State) => byOwnership ? droppedOwnership(state.steps, playersById) ?? -1 : 0;
      const equivalent = indices.map(index => states[index]).sort((a, b) => adds(a) - adds(b) || drops(a) - drops(b)
        || ownership(a) - ownership(b) || stableOrder(a, b));
      indices.forEach((index, offset) => { states[index] = equivalent[offset]; });
    }
  };
  const noMoves: Record<PlanningObjective, State> = { agp: { steps: [], evaluation: noMoveAgp }, outcome: { steps: [], evaluation: noMoveOutcome } };
  const frontiers: Record<PlanningObjective, State[]> = { agp: [noMoves.agp], outcome: [noMoves.outcome] };
  // The sequence search may use half of a time limit; the rest is kept for the joint streaming search after it.
  const sequenceBudgetMs = timeBudgetMs / 2;
  let evaluated = 3, generated = 0, maxDepthReached = 0, complete = true, beamPruned = false, phasePruned = false, timedOut = false;
  const phaseBudget = maxSteps ? Math.max(1, Math.floor((maxEvaluations - evaluated) / (maxSteps * 2))) : 0;
  const all: State[] = [], seen = new Set(["agp:", "outcome:"]);
  // Beam reserve (VORP S1): the best pruned states whose dropped players no kept state drops get one more move after the
  // search, as alternatives only, so the primary plan and the search budget are untouched.
  const droppedKey = (state: State) => state.steps.flatMap(step => step.dropPlayerId ? [step.dropPlayerId] : step.type === "drop" ? [step.playerId] : []).sort().join("|");
  const reserved: Array<{ objective: PlanningObjective; state: State }> = [];
  for (let depth = 0; depth < maxSteps; depth++) {
    let anyNext = false;
    for (const searchObjective of ["agp", "outcome"] as const) {
      const next: State[] = [];
      const completedCheckpoint = all.length;
      let phaseEvaluated = 0;
      for (const state of frontiers[searchObjective]) {
        if (depth > 0 && state.steps.length === 0) continue;
        for (const addition of extensions(snapshot, intent, state.steps, candidates, dropOrder)) {
          generated++;
          const steps = [...state.steps, ...addition];
          const key = `${searchObjective}:` + steps.map(step => `${step.type}:${step.playerId}:${step.dropPlayerId ?? ""}:${step.reservePosition ?? ""}:${step.effectiveAt}`).join("|");
          if (seen.has(key)) continue;
          seen.add(key);
          const evaluation = evaluatePlan(snapshot, intent, searchObjective, steps, false);
          evaluated++;
          phaseEvaluated++;
          if (evaluation.legal && evaluation.budgetVerified) {
            const candidate = { steps, evaluation }; next.push(candidate); all.push(candidate);
            maxDepthReached = Math.max(maxDepthReached, steps.filter(step => step.type === "add").length);
          }
          if (evaluated >= maxEvaluations) { complete = false; break; }
          if (timeBudgetMs !== Infinity && Date.now() - start >= sequenceBudgetMs) {
            timedOut = true;
            complete = false;
            all.length = completedCheckpoint;
            maxDepthReached = all.reduce((max, state) => Math.max(max,
              state.steps.filter(step => step.type === "add").length), 0);
            break;
          }
          if (phaseEvaluated >= phaseBudget) { phasePruned = true; break; }
        }
        if (!complete || phaseEvaluated >= phaseBudget) break;
      }
      if (!complete) break;
      // Different acquisition prefixes may have different future extensions.
      // Keep them until the existing disclosed beam bound; current category
      // dominance alone cannot prove their extension paths interchangeable.
      const retained = next;
      orderStates(retained, searchObjective);
      if (retained.length) anyNext = true;
      if (retained.length > beamWidth - 1) beamPruned = true;
      frontiers[searchObjective] = [noMoves[searchObjective], ...retained.slice(0, beamWidth - 1)];
      if (depth + 1 < maxSteps) {
        const kept = new Set(frontiers[searchObjective].map(droppedKey)), before = reserved.length;
        for (const state of retained.slice(beamWidth - 1)) if (reserved.length - before < BEAM_RESERVE && !kept.has(droppedKey(state))) {
          kept.add(droppedKey(state)); reserved.push({ objective: searchObjective, state });
        }
      }
    }
    if (!complete || !anyNext) break;
  }
  if (!complete) limitations.add(timedOut
    ? "Search time limit interrupted a phase; plans use the last completed search checkpoint."
    : "Search work quota exhausted; plans are best found in the evaluated search, not proven optimal.");
  if (phasePruned) limitations.add("Per-depth sampling left candidate transitions unexplored.");
  if (beamPruned) limitations.add("Beam width pruned feasible plans; search is incomplete.");
  // The reserve pass spends at most one phase's budget, and only after a search that finished within its own bounds.
  const reserveAll: State[] = [];
  let reserveEvaluated = 0, reserveSkipped = complete ? 0 : reserved.length;
  if (complete) for (const [index, { objective: searchObjective, state }] of reserved.entries()) {
    if (reserveEvaluated >= phaseBudget || timeBudgetMs !== Infinity && Date.now() - start >= sequenceBudgetMs) { reserveSkipped = reserved.length - index; break; }
    for (const addition of extensions(snapshot, intent, state.steps, candidates, dropOrder)) {
      const steps = [...state.steps, ...addition];
      const key = `${searchObjective}:` + steps.map(step => `${step.type}:${step.playerId}:${step.dropPlayerId ?? ""}:${step.reservePosition ?? ""}:${step.effectiveAt}`).join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      const evaluation = evaluatePlan(snapshot, intent, searchObjective, steps, false);
      reserveEvaluated++;
      if (evaluation.legal && evaluation.budgetVerified) reserveAll.push({ steps, evaluation });
      if (reserveEvaluated >= phaseBudget) break;
    }
  }
  if (reserved.length) limitations.add(`Beam reserve: ${reserved.length - reserveSkipped} of ${reserved.length} pruned plans with a different drop were offered one more move as alternatives only (${reserveEvaluated} new evaluations); deeper sequences for them are unexplored.`);
  const depthPruned = maxSteps === 0 ? candidates.length > 0 : (["agp", "outcome"] as const).some(searchObjective => frontiers[searchObjective].slice(1).some(state => !extensions(snapshot, intent, state.steps, candidates, dropOrder).next().done));
  if (depthPruned) limitations.add("Acquisition depth limit left additional sequences unexplored.");
  if (categoryMode) limitations.add("Category alternatives use projected means without calibrated joint scenarios and are not globally ranked. Presentation order is deterministic; incomparable supported tradeoffs remain available within search bounds.");
  orderStates(all, objective);
  const offered = (state: State) => safeAlternative(snapshot, state.evaluation.objective === "agp" ? noMoveAgp : noMoveOutcome, state.evaluation, coverageTarget)
    && (categoryMode || !losesToHold(baseline, state.evaluation, coverageTarget));
  const supported = all.filter(state => state.steps.length && offered(state));
  const retained = categoryMode ? supported.filter(candidate => !supported.some(other => other.evaluation.objective === candidate.evaluation.objective
    && compareCategoryEvaluations(snapshot, other.evaluation, candidate.evaluation, coverageTarget) === "better")) : supported;
  // The streaming chain is its own deterministic pass over every available player, not bounded by the search above.
  const streamingPool = new Set([...relevantPlayerIds, ...sourceSnapshot.players
    .filter(player => ["free_agent", "manager_available", "waivers"].includes(player.availability)).map(player => player.id)]);
  const streamingPoints = forecastPointsReader(resolvePlanningContributions(sourceSnapshot, { playerIds: streamingPool, consumer: "rso", usePolicy: currentRsoUsePolicy() }));
  const evaluateStreaming = (steps: PlanStep[]) => evaluatePlan(sourceSnapshot, intent, objective, steps, false);
  const streaming: StreamingPlanWithAlternatives = timeBudgetMs !== Infinity && Date.now() - start >= timeBudgetMs
    ? { policyVersion: "rso-stream-v1", recommended: null, chains: [], limitations: ["Search time limit reached before streaming chains were built."], stopped: true }
    : buildStreamingChains({ snapshot: sourceSnapshot, intent, baseline, dropOrder, dueNow: latestEquivalentActionAt(sourceSnapshot),
      deadline: start + timeBudgetMs, evaluate: evaluateStreaming, points: streamingPoints, firstAnswer: options.firstAnswer });
  // One full-week answer (TJ #309): the strongest legal plan on the goal is the Suggested plan, whichever search found it,
  // and it leads the plan alternatives. Holding wins ties. Category plans keep their own partial order.
  const moves = (steps: PlanStep[]) => steps.map(step => `${step.type}:${step.playerId}:${step.dropPlayerId ?? ""}:${step.reservePosition ?? ""}:${planningDay(step.effectiveAt)}`).sort().join("|");
  let suggested: PlanEvaluation | null = streaming.chains[0]?.evaluation ?? null;
  if (!categoryMode) {
    const goal = baseline.objective === "outcome" ? "points" as const : "games" as const;
    const chainState = suggested && { steps: suggested.steps, evaluation: suggested };
    // More starts settles a level points total only when neither total is missing a projection (TJ #336).
    const gains = (evaluation: PlanEvaluation) => { const points = comparablePointsDelta(evaluation, baseline), complete = totalsComplete(evaluation, baseline);
      return againstHold(goal, netStarts(evaluation, baseline), points, complete) === "better"; };
    const contenders = [...(chainState ? [chainState] : []), ...supported.filter(({ evaluation }) => evaluation.objective === objective && evaluation.steps.some(step => step.type === "add") && gains(evaluation))];
    orderStates(contenders, objective);
    // An exact tie goes to fewer adds, then fewer players dropped from the roster, then the less-rostered drop when both
    // are known; beyond that the chain stays, since it carries each day's options.
    const onRoster = new Set(sourceSnapshot.roster.map(entry => entry.playerId));
    const cost = (state: State) => [state.steps.filter(step => step.type === "add").length, state.steps.filter(step => onRoster.has(step.dropPlayerId ?? (step.type === "drop" ? step.playerId : ""))).length];
    const winsTie = (state: State, chain: State) => {
      const [left, right] = [cost(state), cost(chain)], share = droppedOwnership(state.steps, playersById), chainShare = droppedOwnership(chain.steps, playersById);
      return left[0] !== right[0] ? left[0] < right[0] : left[1] !== right[1] ? left[1] < right[1] : share !== null && chainShare !== null && share < chainShare;
    };
    const top = contenders[0], margin = top && chainState ? compareEvaluations(top.evaluation, chainState.evaluation, intent, objective, coverageTarget, false, noMoveOutcome, noMoveAgp) : -1;
    const strongest = top && top !== chainState && (margin < 0 || margin === 0 && winsTie(top, chainState!)) ? top.evaluation : null;
    if (strongest) {
      const perAdd = sourceSnapshot.rules.acquisitionCost ?? 1, asOf = time(sourceSnapshot.context.asOf);
      const left = sourceSnapshot.rules.periods.find(period => time(period.start) <= asOf && asOf < time(period.end))?.remaining;
      const chain = chainFromPlan(sourceSnapshot, baseline, strongest, streaming.chains[0]?.addsAvailable ?? Math.max(strongest.steps.filter(step => step.type === "add").length, Math.floor((left ?? 0) / perAdd)),
        streamingPoints, evaluateStreaming);
      streaming.chains.unshift(chain);
      streaming.recommended = chain.spots;
      suggested = strongest;
    }
  }
  // An alternative must also pass the planner's own evidence gate; a chain that doesn't stays in the itinerary only.
  const lead = suggested && !categoryMode && offered({ steps: suggested.steps, evaluation: suggested }) ? suggested : null;
  // The Suggested plan takes a place of its own when the search below doesn't already list it.
  const leads = lead && !supported.some(state => state.evaluation.objective === lead.objective && moves(state.steps) === moves(lead.steps)) ? 1 : 0;
  // The best plan leads as before. Up to DISTINCT_DROP_SLOTS of the remaining places go first to the best plan of each
  // dropped-player set not yet shown (including reserve-pass plans, never above the best plan); the rest keep score order.
  const extended = retained.length ? reserveAll.filter(offered) : [];
  if (categoryMode) extended.splice(0, extended.length, ...extended.filter(candidate => ![...supported, ...extended].some(other => other.evaluation.objective === candidate.evaluation.objective
    && compareCategoryEvaluations(snapshot, other.evaluation, candidate.evaluation, coverageTarget) === "better")));
  const rest = [...retained.slice(1), ...extended];
  orderStates(rest, objective);
  const places = Math.max(0, intent.alternativeCount - 2 - leads), shown = new Set<State>(retained.slice(0, 1)), shownDrops = new Set([...shown].map(droppedKey));
  for (const state of rest) if (shown.size && shown.size - 1 < Math.min(places, DISTINCT_DROP_SLOTS) && !shownDrops.has(droppedKey(state))) {
    shown.add(state); shownDrops.add(droppedKey(state));
  }
  for (const state of retained) if (shown.size < intent.alternativeCount - 1 - leads) shown.add(state);
  const listed = [...retained.slice(0, 1), ...rest.filter(state => shown.has(state))];
  // Decision 51: say which ratio categories a category tradeoff worsens; it is a choice for the manager, not a ranking.
  const labelled = (evaluation: PlanEvaluation) => {
    const worse = categoryMode && evaluation.steps.length ? ratioCategoriesWorse(snapshot, evaluation, noMoveAgp) : [];
    return worse.length ? { ...evaluation, limitations: [...evaluation.limitations,
      `Tradeoff: more starts with a worse or unknown ${worse.join(", ")} than holding; shown as a choice, not ranked above plans that keep every ratio.`] } : evaluation;
  };
  const rowsAfterHold = listed.map(state => labelled(state.evaluation)).filter(evaluation => !lead || evaluation.objective !== lead.objective || moves(evaluation.steps) !== moves(lead.steps));
  const alternatives = [baseline, ...(lead ? [labelled(lead)] : []), ...rowsAfterHold].slice(0, intent.alternativeCount);
  const categoryLineupBounded = categoryMode && [noMoveAgp, noMoveOutcome, selected, ...alternatives]
    .some(plan => plan.limitations.some(text => text.startsWith("Category lineup analysis is bounded and incomplete")));
  // Only returned plans receive bench evidence. Counterfactuals never recursively
  // explain themselves, and identical objective/intent inputs reuse one result.
  const explained = new Map<string, PlanEvaluation>();
  const explain = (evaluation: PlanEvaluation) => {
    const key = `${evaluation.objective}:${JSON.stringify(evaluation.steps)}`;
    if (!explained.has(key)) {
      const needsEvidence = evaluation.objective === "outcome" && evaluation.recommendation?.eligible
        && evaluation.recommendation.exclusions?.some(row => !["locked_bench", "locked_capacity", "weekly_lock", "ineligible"].includes(row.reason));
      explained.set(key, !needsEvidence ? evaluation : evaluation === lead && leads && !listed.some(state => state.evaluation === lead) ? deferBenchDecisions(evaluation) : reserveBenchEvaluation(benchBudget)
        ? evaluatePlan(snapshot, intent, evaluation.objective, evaluation.steps, true, benchBudget)
        : deferBenchDecisions(evaluation));
    }
    return explained.get(key)!;
  };
  // Prioritize the user's selected plan; repeated baseline/selected plans share a receipt.
  const selectedExplained = explain(selected), baselineExplained = explain(baseline);
  const noMoveAgpExplained = explain(noMoveAgp), noMoveOutcomeExplained = explain(noMoveOutcome);
  const alternativesExplained = alternatives.map(explain).map(evaluation => {
    if (evaluation.objective !== "agp" || !evaluation.steps.some(step => step.dropPlayerId || step.type === "drop")
      || evaluation.comparisonEligible && noMoveAgp.comparisonEligible || !evaluation.recommendation) return evaluation;
    const retainedGames = new Set(evaluation.assignments.map(row => `${row.playerId}:${row.gameId}:${row.date}`));
    const dropped = new Set(evaluation.steps.flatMap(step => step.dropPlayerId ? [step.dropPlayerId] : step.type === "drop" ? [step.playerId] : []));
    const reasons = ["Hypothetical schedule comparison using supplied availability and drop permissions; net fantasy points and drop cost are unknown.",
      ...[...dropped].map(id => {
        const lost = noMoveAgp.assignments.filter(row => row.playerId === id && !retainedGames.has(`${row.playerId}:${row.gameId}:${row.date}`)).length;
        return `Dropping ${snapshot.players.find(player => player.id === id)?.name ?? id}: ${lost} scheduled active games from the no-move lineup are absent in this plan; fantasy-point cost is unknown.`;
      })];
    return { ...evaluation, recommendation: { ...evaluation.recommendation, eligible: false, mode: "schedule_capacity" as const,
      reasons: [...evaluation.recommendation.reasons, ...reasons] }, limitations: [...evaluation.limitations, ...reasons] };
  });
  const continuationsExplained = noClaimContinuations.map(row => ({ ...row, evaluation: explain(row.evaluation) }));
  const benchComplete = !benchBudget.workQuotaReached && !benchBudget.timeLimitReached;
  if (!benchComplete) limitations.add(benchBudget.timeLimitReached
    ? "Bench explanations reached the response time limit; unchecked scoring decisions remain unresolved."
    : "Bench explanations reached their work quota; unchecked scoring decisions remain unresolved.");
  if (!complete || phasePruned || !coverageComplete || beamPruned || depthPruned) streaming.bestFound = true;
  if (timedOut || fitResult.timeLimitReached) streaming.stopped = true;
  return { streaming, snapshotId: snapshot.id, intentRevision: intent.revision, baseline: baselineExplained,
    noMoveAgp: noMoveAgpExplained, noMoveOutcome: noMoveOutcomeExplained, selected: selectedExplained,
    alternatives: alternativesExplained, noClaimContinuations: continuationsExplained, scheduleFits: fitResult.fits,
    search: { policyVersion: "rso-search-v3", evaluated, candidates: generated, maxDepthReached,
      complete: complete && fitResult.complete && !phasePruned && coverageComplete && !beamPruned && !depthPruned && benchComplete && !categoryLineupBounded,
      elapsedMs: Date.now() - start, limitations: [...limitations], benchEvidence: { policyVersion: "rso-bench-v1",
        evaluated: benchBudget.evaluated, maxEvaluations: benchBudget.maxEvaluations, complete: benchComplete,
        workQuotaReached: benchBudget.workQuotaReached, timeLimitReached: benchBudget.timeLimitReached } } };
}

/** Full candidate metrics; run off the UI thread. Missing rows remain unknown. */
export function candidateMetrics(snapshot: PlanningSnapshot, intent: PlanIntent) {
  const points = candidateHorizonPoints(snapshot);
  const activePoints = candidateActivePoints(snapshot, intent, points);
  const baseline = evaluatePlan(snapshot, { ...intent, goalieCoverage: "accept_risk" }, "agp", [], false);
  const fits = scheduleFits(snapshot, intent, baseline, Infinity, Infinity, true).fits;
  return { points: [...points], activePoints: [...activePoints],
    activeGames: fits.flatMap(fit => fit.playerIds.map(id => [id, fit.addedGames] as [string, number])) };
}
