import { compareCandidatePlans, type CandidateComparison, type CandidatePlan } from "./candidatePlanMetrics";
import { forecastAllows } from "./planning";
import type { GameForecast, PlanEvaluation, PlanningSnapshot, ScoringCategory, StatLine } from "./planningTypes";
import { providerListsOut } from "./retention";
import { ruledOutGames } from "./ruledOut";
import { netStarts, startChance, startCounts } from "./startCounts";

/** Category guidance (TJ #344). It reads the planner's own category values and projections: no weights, no blended score
 * and no chance to win. "Close" is one whole event or one of the manager's own projected starts, never a chosen percentage. */
export type CategoryState = "chase" | "defend" | "concede" | "close" | "unknown";
export type CategoryReason =
  | "opponent_missing" | "opponent_remaining_missing" | "opponent_part_missing" | "opponent_undefined"
  | "own_projection_missing" | "own_banked_missing" | "own_undefined" | "goalie_chance_unknown" | "goalie_minimum" | "hold_unusable"
  | "tied" | "one_event" | "one_start" | "ahead" | "plan_catches_up" | "best_case_short" | "behind_unproven"
  | "final" | "already_settled";
export type CategoryGuide = {
  key: string; direction: ScoringCategory["direction"]; ratio: boolean; multiplier: number;
  state: CategoryState; reason: CategoryReason;
  /** Set when nothing the manager can still do changes the leader. */
  decided: "won" | "lost" | "tied" | null;
  /** Banked plus projected, for the no-move lineup; null when unknown. */
  own: number | null; opponent: number | null;
  /** The score so far, never a projection. */
  ownBanked: number | null; opponentBanked: number | null;
  /** How far ahead (positive) or behind (negative), whichever direction is better. */
  lead: number | null;
  /** Checked legal swaps with a known total in this category, and how many catch up (when behind) or lose the lead (when ahead). */
  checked: number; changing: number;
  /** Compared legal swaps whose total here isn't known, or turns on an unknown goalie start chance. */
  unclear: number;
  /** A rostered player whose missing projection leaves the total unknown. */
  missingPlayerId: string | null;
  /** Goalies in the no-move lineup whose unknown start chance leaves the total unknown. */
  unknownGoalieIds: string[];
  /** For "one_start": whose start, added or removed, would change who leads. */
  swingPlayerId: string | null;
};
export type CategoryRank = { playerId: string; plan: CandidatePlan; delta: number | null };
type CategoryKeys = Pick<ScoringCategory, "key" | "numerator" | "denominator">;

type Parts = { n: number; d: number };
const EPSILON = 1e-9;
const finite = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const sign = (category: Pick<ScoringCategory, "direction">) => category.direction === "higher" ? 1 : -1;
const numeratorOf = (category: CategoryKeys) => category.numerator ?? category.key;
const keysOf = (category: CategoryKeys) => [numeratorOf(category), ...(category.denominator ? [category.denominator] : [])];
const valueOf = (category: ScoringCategory, { n, d }: Parts) => category.denominator
  ? d > 0 ? n / d * (category.multiplier ?? 1) : null : n * (category.multiplier ?? 1);
/** Plus/minus can fall; every other counted stat only rises. */
const onlyRises = (category: ScoringCategory) => !category.denominator && !/PLUS_?MINUS|^\+\/-$/i.test(numeratorOf(category));
const goalieCategory = (category: CategoryKeys) => keysOf(category).some(key =>
  /GOALIE/.test(key) || ["SAVES", "GOALSAGAINST", "SHOTSAGAINST", "WINS", "SHUTOUTS", "GAA", "GOALS_AGAINST_AVERAGE", "SV%", "SAVE_PERCENTAGE", "GAMES_STARTED"].includes(key));

/** Whether a swap's change in this category turns on a goalie start chance nobody has given. It is then never a proven gain,
 * loss or catch-up (TJ #434). Skater categories don't depend on one. In a count, a goalie the swap leaves alone adds the same to
 * both sides and cancels; in SV% or GAA his games still move the pooled ratio, so `holdUnknown` (one is in the no-move lineup) counts too. */
export const categoryUncertain = (plan: Pick<CandidatePlan, "starts">, category: CategoryKeys, holdUnknown: boolean) => goalieCategory(category)
  && (Boolean(plan.starts?.unknownPlayerIds.length || plan.starts?.range) || !!category.denominator && holdUnknown);
const goalieIds = (evaluation: PlanEvaluation) => [...new Set(startCounts(evaluation).unknown.map(key => key.slice(0, key.lastIndexOf(":"))))].sort();
/** Goalies in a lineup whose unknown start chance its total in this category turns on. */
export const unknownGoaliesIn = (evaluation: PlanEvaluation, key: string) => goalieCategory({ key }) ? goalieIds(evaluation) : [];
/** The goalies whose unknown start chance the difference between two lineups turns on in this category: the same rule by name. */
export function unknownGoaliesBetween(plan: PlanEvaluation, baseline: PlanEvaluation, category: CategoryKeys): string[] {
  if (!goalieCategory(category)) return [];
  const net = netStarts(plan, baseline), all = [...new Set([...goalieIds(plan), ...goalieIds(baseline)])].sort();
  return category.denominator || net.range ? all : net.unknownPlayerIds;
}

function forecastParts(category: ScoringCategory, forecast: GameForecast | null): Parts | null {
  if (!forecast || forecast.conditioning !== "unconditional") return null;
  const [n, d] = keysOf(category).map(key => forecastAllows(forecast, key, "totals") && forecastAllows(forecast, key, "comparison")
    && finite(forecast.stats[key]) ? forecast.stats[key]! : null);
  return finite(n) && (!category.denominator || finite(d)) ? { n, d: category.denominator ? d! : 0 } : null;
}
/** The score so far: pooled parts, or the ratio itself when the provider sends only that. */
function banked(category: ScoringCategory, stats: StatLine | undefined): number | null {
  if (!stats) return null;
  const [n, d] = keysOf(category).map(key => stats[key]);
  const pooled = finite(n) && (!category.denominator || finite(d)) ? valueOf(category, { n, d: d ?? 0 }) : null;
  return pooled ?? (category.denominator && finite(stats[category.key]) && !(finite(d) && d === 0) ? stats[category.key]! : null);
}

type Pool = { rosterGames: Array<{ playerId: string; forecast: GameForecast | null; goalie: boolean }>;
  available: Map<string, { goalie: boolean; forecasts: Array<GameForecast | null> }>; adds: number };
/** Every remaining game on the roster and every unowned player's, with slots, locks and timing ignored on purpose:
 * a best case that is too generous can prove a category lost, never the reverse. The page's display snapshot is already
 * admitted by the current read; approving it again outside that read would deny every projection. */
function remainingPool(snapshot: PlanningSnapshot): Pool {
  const { asOf, startDate, endDate } = snapshot.context;
  const forecasts = new Map(snapshot.forecasts.map(row => [`${row.playerId}:${row.gameId}`, row]));
  const owned = new Set(snapshot.roster.map(row => row.playerId));
  const games = snapshot.games.filter(game => game.status === "scheduled" && game.date >= startDate && game.date <= endDate
    && (!game.startsAt || Date.parse(game.startsAt) > Date.parse(asOf)));
  const out = ruledOutGames(snapshot), rosterGames: Pool["rosterGames"] = [], available: Pool["available"] = new Map();
  for (const player of snapshot.players) {
    // Listed out by the provider: the planner never counts his games either.
    if (!owned.has(player.id) && player.availability === "rostered" || providerListsOut(player)) continue;
    for (const game of games) {
      if (game.teamAbbreviation !== player.teamAbbreviation || out.has(`${player.id}:${game.id}`)) continue;
      const forecast = forecasts.get(`${player.id}:${game.id}`) ?? null;
      if (owned.has(player.id)) rosterGames.push({ playerId: player.id, forecast, goalie: player.playerClass === "goalie" });
      // A goalie with a game and no projection has an unknown chance, not none.
      else if (forecast || player.playerClass === "goalie") available.set(player.id, { goalie: player.playerClass === "goalie", forecasts: [...available.get(player.id)?.forecasts ?? [], forecast] });
    }
  }
  // Unknown or unlimited adds stay unbounded, so they can only make "concede" harder to reach.
  const cost = snapshot.rules.acquisitionCost, periods = snapshot.rules.periods;
  const adds = finite(cost) && cost > 0 && periods.length > 0 && periods.every(row => row.source !== "unknown" && !row.unlimited && finite(row.remaining))
    ? periods.reduce((sum, row) => sum + Math.max(0, Math.floor(row.remaining! / cost)), 0) : Infinity;
  return { rosterGames, available, adds };
}
/** Whether any choice of remaining starts could reach `target`, or come within the one event that would make it close. Null when a
 * rostered player's projection is missing, or a useful goalie's start chance is: he could start more than his projection counts. */
function bestCaseReaches(category: ScoringCategory, base: Parts, target: number, pool: Pool): boolean | null {
  const direction = sign(category), multiplier = category.multiplier ?? 1;
  // Reaching a ratio is linear in its parts: sum(n * multiplier - target * d) crosses zero.
  const worth = ({ n, d }: Parts) => direction * (n * multiplier - (category.denominator ? target * d : 0));
  let score = worth(base) - (category.denominator ? 0 : direction * target);
  const goalies = goalieCategory(category);
  for (const { forecast, goalie } of pool.rosterGames) {
    if (goalie !== goalies) continue;
    const parts = forecastParts(category, forecast);
    if (!parts || goalie && startChance(forecast) === null) return null;
    score += Math.max(0, worth(parts));
  }
  if (goalies && pool.adds > 0 && [...pool.available.values()].some(row => row.goalie && row.forecasts.some(forecast => {
    const parts = startChance(forecast) === null ? forecastParts(category, forecast) : undefined;
    return parts === null || parts !== undefined && worth(parts) >= 0;
  }))) return null;
  const pickups = [...pool.available.values()].map(row => row.forecasts.reduce((sum, forecast) => {
    const parts = forecastParts(category, forecast);
    return sum + (parts ? Math.max(0, worth(parts)) : 0);
  }, 0)).sort((a, b) => b - a);
  score += pickups.slice(0, pool.adds).reduce((sum, value) => sum + value, 0);
  return score + Math.abs(multiplier) >= -EPSILON;
}

const planKey = (plan: CandidatePlan) => plan.steps.map(step => [step.type, step.playerId, step.dropPlayerId, step.effectiveAt].join(":")).join("|");
const plansOf = (comparison: CandidateComparison) => [...comparison.plans, ...comparison.alternatives ?? []];
const breakdownRow = (plan: CandidatePlan, key: string) => plan.budgetVerified === false ? undefined
  : plan.categoryBreakdown?.find(row => row.key === key && row.coverage === "known");

/** One guide per scored category, in the league's order. `snapshot` is the admitted display snapshot; `hold` is the no-move lineup the page shows. */
export function categoryGuidance(snapshot: PlanningSnapshot, hold: PlanEvaluation, comparisons: CandidateComparison[] = []): CategoryGuide[] {
  if (snapshot.rules.scoring.mode !== "categories") return [];
  const opponent = snapshot.opponent, players = new Map(snapshot.players.map(row => [row.id, row]));
  const checkedPlans = [...new Map(comparisons.flatMap(plansOf).map(plan => [planKey(plan), plan])).values()];
  let pool: Pool | null = null;
  const remaining = () => pool ??= remainingPool(snapshot);
  const starts = hold.assignments.flatMap(row => {
    const forecast = hold.forecastInputs?.find(item => item.playerId === row.playerId && item.gameId === row.gameId);
    return forecast ? [{ playerId: row.playerId, forecast, goalie: players.get(row.playerId)?.playerClass === "goalie" }] : [];
  });
  const unknownGoalies = goalieIds(hold);
  const forfeits = hold.goalie.risk && snapshot.rules.goalieMinimum.penalty === "lose_goalie_categories";
  return snapshot.rules.scoring.categories.map(category => {
    const direction = sign(category), keys = keysOf(category), result = hold.categoryResults.find(row => row.key === category.key);
    const own = hold.legal ? result?.own ?? null : null;
    const theirs = (key: string) => {
      const past = opponent?.realized[key], rest = opponent?.remaining?.[key];
      return finite(past) && finite(rest) ? past + rest : null;
    };
    const target = opponent?.remaining ? result?.opponent ?? null : null;
    const uncertain = goalieCategory(category) && unknownGoalies.length > 0;
    const guide = (state: CategoryState, reason: CategoryReason, extra: Partial<CategoryGuide> = {}): CategoryGuide => ({
      key: category.key, direction: category.direction, ratio: !!category.denominator, multiplier: category.multiplier ?? 1,
      state, reason, decided: null, own: uncertain ? null : own, opponent: target, ownBanked: banked(category, snapshot.realized), opponentBanked: banked(category, opponent?.realized),
      lead: !uncertain && finite(own) && finite(target) ? (own - target) * direction : null, checked: 0, changing: 0, unclear: 0, missingPlayerId: null, unknownGoalieIds: [], swingPlayerId: null, ...extra });
    if (!hold.legal) return guide("unknown", "hold_unusable");
    // A stat the opponent has banked but the manager's side doesn't list, or lists as null, is missing, not zero.
    const bankMissing = keys.some(key => snapshot.realized[key] === null)
      || keys.some(key => !finite(snapshot.realized[key])) && keys.some(key => finite(snapshot.realized[key]) || finite(opponent?.realized[key]) && opponent!.realized[key] !== 0);
    if (bankMissing) return guide("unknown", "own_banked_missing", { own: null, lead: null });
    const base: Parts = { n: snapshot.realized[keys[0]] ?? 0, d: category.denominator ? snapshot.realized[category.denominator] ?? 0 : 0 };
    const counted = starts.filter(row => row.goalie === goalieCategory(category)), lines = counted.map(row => forecastParts(category, row.forecast));
    const total = lines.reduce<Parts>((sum, row) => ({ n: sum.n + (row?.n ?? 0), d: sum.d + (row?.d ?? 0) }), base);
    const noneLeft = !!opponent?.remaining && finite(target) && keys.every(key => opponent.remaining![key] === 0);
    // A count that can only rise and is already past their final total.
    const settledByBank = () => {
      if (!noneLeft || !onlyRises(category) || !(base.n * (category.multiplier ?? 1) > target! + EPSILON)) return null;
      return direction > 0 ? guide("defend", "already_settled", { decided: "won" }) : guide("concede", "already_settled", { decided: "lost" });
    };
    // FORGE sends a goalie with no known start chance as a blank line, so this comes before a missing projection.
    if (uncertain) return forfeits ? guide("unknown", "goalie_minimum") : settledByBank() ?? guide("unknown", "goalie_chance_unknown", { unknownGoalieIds: unknownGoalies });
    if (!finite(own)) {
      const missing = hold.recommendation?.unresolved?.find(row => row.missingTargets.some(key => keys.includes(key)));
      return missing || lines.includes(null) ? guide("unknown", "own_projection_missing", { missingPlayerId: missing?.playerId ?? null })
        : category.denominator && total.d === 0 ? guide("unknown", "own_undefined")
          : guide("unknown", category.denominator ? "own_banked_missing" : "own_projection_missing");
    }
    // The start and event checks re-add the lineup; if they don't reproduce the planner's own total, claim nothing.
    if (Math.abs((valueOf(category, total) ?? Infinity) - own) > 1e-6) return guide("unknown", "hold_unusable");
    if (forfeits && goalieCategory(category)) return guide("unknown", "goalie_minimum");
    if (!opponent) return guide("unknown", "opponent_missing");
    if (!opponent.remaining) return guide("unknown", "opponent_remaining_missing");
    if (!finite(target)) return guide("unknown", category.denominator && theirs(category.denominator) === 0 ? "opponent_undefined" : "opponent_part_missing");

    const gap = (value: number) => (value - target) * direction, lead = gap(own);
    const outcome = lead > EPSILON ? "won" as const : lead < -EPSILON ? "lost" as const : "tied" as const;
    const settled = { won: "defend", lost: "concede", tied: "close" } as const;
    if (noneLeft) {
      const { rosterGames, available, adds } = remaining();
      if (!starts.length && !rosterGames.length && (adds === 0 || !available.size)) return guide(settled[outcome], "final", { decided: outcome });
      const decided = settledByBank();
      if (decided) return decided;
    }
    const after = checkedPlans.filter(plan => !categoryUncertain(plan, category, false)).flatMap(plan => { const value = breakdownRow(plan, category.key)?.after; return finite(value) ? [gap(value)] : []; });
    const checked = after.length, unclear = checkedPlans.filter(plan => plan.budgetVerified !== false).length - checked;
    if (outcome === "tied") return guide("close", "tied", { checked });
    const changes = (parts: Parts) => { const value = valueOf(category, parts); return value !== null && (outcome === "won" ? gap(value) <= EPSILON : gap(value) >= -EPSILON); };
    const changing = after.filter(value => outcome === "won" ? value <= EPSILON : value >= -EPSILON).length;
    if ([1, -1].some(step => changes({ n: total.n + step, d: total.d }))) return guide("close", "one_event", { checked, changing });
    const swing = lines.findIndex(row => row && [1, -1].some(step => changes({ n: total.n + step * row.n, d: total.d + step * row.d })));
    if (swing >= 0) return guide("close", "one_start", { checked, changing, swingPlayerId: counted[swing].playerId });
    if (outcome === "won") return guide("defend", "ahead", { checked, changing });
    if (changing) return guide("chase", "plan_catches_up", { checked, changing });
    return bestCaseReaches(category, base, target, remaining()) === false
      ? guide("concede", "best_case_short", { checked, unclear }) : guide("unknown", "behind_unproven", { checked, unclear });
  });
}

/** Specialist ranking: each player's best checked plan by its change in one category against no moves. A tie goes to more
 * added starts, then the existing order. Sure improvements rank; the rest are listed separately: a change that turns on an
 * unknown goalie start chance is uncertain, whatever its size, and unknown is never zero. */
export function rankForCategory(comparisons: CandidateComparison[], category: CategoryKeys & Pick<ScoringCategory, "direction">, holdUnknown: boolean) {
  const direction = sign(category);
  const change = (plan: CandidatePlan) => breakdownRow(plan, category.key)?.delta ?? null;
  const improves = (row: CategoryRank) => row.delta !== null && row.delta * direction > EPSILON;
  // A sure gain, then an uncertain one, then a known no gain, then an uncertain loss, then unknown.
  const standing = (row: CategoryRank) => row.delta === null ? 4 : categoryUncertain(row.plan, category, holdUnknown) ? improves(row) ? 1 : 3 : improves(row) ? 0 : 2;
  const order = (a: CategoryRank, b: CategoryRank) => standing(a) - standing(b)
    || (a.delta !== null && b.delta !== null && Math.abs(a.delta - b.delta) > EPSILON ? (b.delta - a.delta) * direction : 0)
    || compareCandidatePlans(a.plan, b.plan, "schedule");
  const rows = comparisons.flatMap(comparison => plansOf(comparison)
    .map(plan => ({ playerId: comparison.playerId, plan, delta: change(plan) })).sort(order).slice(0, 1)).sort(order);
  const [ranked, uncertain, noGain, unknown] = [[0], [1, 3], [2], [4]].map(at => rows.filter(row => at.includes(standing(row))));
  return { ranked, uncertain, noGain, unknown };
}

/** Players to compare first for a category. The planner's own shortlist for category leagues goes by games alone, which can
 * leave out a specialist with fewer games. Ratios are judged against the manager's current pooled value. */
export function categoryShortlist(snapshot: PlanningSnapshot, hold: PlanEvaluation, key: string, limit = 40): string[] {
  const category = snapshot.rules.scoring.categories.find(row => row.key === key);
  const own = hold.categoryResults.find(row => row.key === key)?.own ?? null;
  if (!category || category.denominator && !finite(own)) return [];
  const usable = new Set(snapshot.players.filter(player => player.eligibilityVerified === true && !providerListsOut(player)
    && ["free_agent", "manager_available", "waivers"].includes(player.availability)).map(player => player.id));
  return [...remainingPool(snapshot).available].filter(([id]) => usable.has(id)).map(([id, row]) => ({ id, worth: row.forecasts.reduce((sum, forecast) => {
    const parts = forecastParts(category, forecast);
    return sum + (parts ? sign(category) * (parts.n * (category.multiplier ?? 1) - (category.denominator ? own! * parts.d : 0)) : 0);
  }, 0) })).filter(row => row.worth > EPSILON).sort((a, b) => b.worth - a.worth || a.id.localeCompare(b.id)).slice(0, limit).map(row => row.id);
}
