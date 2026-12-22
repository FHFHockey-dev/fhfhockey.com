import { validDay } from "lib/calendarDay";
import { normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import type { ImpactPlayer, ImpactSample, ScoringRules } from "./types";

/** League scoring shared by Front Office and Trade Analyzer: one set of stat names, point weights and pooled ratios. */
const aliases: Record<string, string[]> = {
  G: ["GOALS"], A: ["ASSISTS"], PTS: ["POINTS"], "+/-": ["PLUS_MINUS"], PIM: ["PENALTY_MINUTES"],
  PPP: ["PP_POINTS", "POWER_PLAY_POINTS"], PPG: ["PP_GOALS"], PPA: ["PP_ASSISTS"],
  SHG: ["SH_GOALS"], SHA: ["SH_ASSISTS"], SHP: ["SH_POINTS"], GWG: ["GAME_WINNING_GOALS"],
  SOG: ["SHOTS_ON_GOAL", "SHOTS"], HIT: ["HITS"], BLK: ["BLOCKED_SHOTS", "BLOCKS"],
  FOW: ["FACEOFFS_WON"], FOL: ["FACEOFFS_LOST"], W: ["WINS_GOALIE", "WINS"], L: ["LOSSES_GOALIE", "LOSSES"],
  SV: ["SAVES_GOALIE", "SAVES"], SA: ["SHOTS_AGAINST_GOALIE", "SHOTS_AGAINST"], GA: ["GOALS_AGAINST_GOALIE", "GOALS_AGAINST"],
  MIN: ["GOALIE_MINUTES", "MINUTES"], SO: ["SHUTOUTS_GOALIE", "SHUTOUTS"], GS: ["GAMES_STARTED"],
  "SV%": ["SAVE_PERCENTAGE"], GAA: ["GOALS_AGAINST_AVERAGE"],
};
export const METRIC_KEYS = Object.keys(aliases);
const names = new Map(METRIC_KEYS.flatMap(key => [key, ...aliases[key]].map(alias => [alias, key] as const)));
export const canonicalMetric = (key: string) => names.get(key.trim().toUpperCase()) ?? null;
const goalieKeys = new Set(["W", "L", "SV", "SA", "GA", "MIN", "SO", "GS", "SV%", "GAA"]);
export const ratioMetric = (key: string) => ["SV%", "GAA"].includes(canonicalMetric(key) ?? "");
export type Unit = "total" | "perGame";

export function validSample(sample?: ImpactSample): sample is ImpactSample {
  return !!sample && !!sample.source.trim() && validDay(sample.from) && validDay(sample.through)
    && sample.from <= sample.through && Number.isInteger(sample.games) && sample.games >= 0;
}
export function primitive(sample: ImpactSample, key: string): number | null {
  const matching = Object.entries(sample.stats).filter(([name]) => canonicalMetric(name) === key);
  if (!matching.length) return null;
  const value = matching[0][1];
  return value !== null && Number.isFinite(value) && (key === "+/-" || value >= 0)
    && matching.every(([, n]) => n === value) && (sample.games > 0 || value === 0) ? value : null;
}
function stat(sample: ImpactSample, key: string): number | null {
  if (key === "PTS" && !Object.keys(sample.stats).some(name => canonicalMetric(name) === key)) {
    const goals = primitive(sample, "G"), assists = primitive(sample, "A");
    return goals === null || assists === null ? null : goals + assists;
  }
  return primitive(sample, key);
}
export function weightedMetrics(league: ScoringRules) {
  if (league.scoring !== "points" || league.metrics.some(metric => !Number.isFinite(metric.weight))) return null;
  const metrics = league.metrics.filter(metric => metric.weight !== 0).map(metric => ({ ...metric, key: canonicalMetric(metric.key) }));
  if (!metrics.length || metrics.some(metric => !metric.key || ratioMetric(metric.key))
    || new Set(metrics.map(metric => metric.key)).size !== metrics.length) return null;
  return metrics as { key: string; weight: number }[];
}
export function applicable(player: ImpactPlayer, key: string) {
  const eligibility = normalizeEligibility(player.eligibility);
  return eligibility.valid && (eligibility.playerClass === "goalie") === goalieKeys.has(key);
}

/** False identifies an inapplicable class; null means the rule or eligibility is unresolved. */
export function metricApplies(league: ScoringRules, player: ImpactPlayer, metric: string): boolean | null {
  if (!normalizeEligibility(player.eligibility).valid) return null;
  const key = canonicalMetric(metric);
  if (metric !== "FP") return key ? applicable(player, key) : null;
  const rules = weightedMetrics(league);
  return rules ? rules.some(rule => applicable(player, rule.key)) : null;
}

export type SampleRow = { player: ImpactPlayer; sample: ImpactSample };
export function summarize(rows: SampleRow[], metric: string, league: ScoringRules, unit: Unit) {
  const key = canonicalMetric(metric);
  const metrics = metric === "FP" ? weightedMetrics(league) : key ? [{ key, weight: 1 }] : null;
  if (!metrics || !rows.length) return null;
  let total = 0, games = 0, numerator = 0, denominator = 0, contributors = 0;
  for (const { player, sample } of rows) {
    if (!normalizeEligibility(player.eligibility).valid) return null;
    const relevant = metrics.filter(rule => applicable(player, rule.key));
    if (!relevant.length) continue;
    if (!validSample(sample)) return null;
    contributors++;
    games += sample.games;
    if (key && ratioMetric(key)) {
      const a = primitive(sample, key === "SV%" ? "SV" : "GA");
      const b = primitive(sample, key === "SV%" ? "SA" : "MIN");
      if (a === null || b === null || (key === "SV%" && a > b)) return null;
      numerator += a;
      denominator += b;
    } else {
      for (const rule of relevant) {
        const value = stat(sample, rule.key);
        if (value === null) return null;
        total += value * rule.weight;
      }
    }
  }
  if (!contributors) return null;
  if (key && ratioMetric(key)) return denominator > 0 ? numerator / denominator * (key === "GAA" ? 60 : 1) : null;
  return unit === "total" ? total : games > 0 ? total / games : null;
}

/** A sample stores totals. Per-game divides additive values by appearances; ratios always use pooled primitives. */
export function sampleValue(player: ImpactPlayer, sample: ImpactSample | undefined, metric: string, league: ScoringRules, unit: Unit = "total") {
  return sample ? summarize([{ player, sample }], metric, league, unit) : null;
}

export function comparisonMetrics(league: ScoringRules) {
  if (league.scoring === "points") return weightedMetrics(league) ? [{ key: "FP", direction: "higher" as const }] : [];
  if (league.scoring !== "categories") return [];
  return league.metrics.flatMap(rule => {
    const key = canonicalMetric(rule.key);
    return key ? [{ key, direction: rule.direction }] : [];
  }).filter((metric, i, list) => list.findIndex(other => other.key === metric.key) === i);
}
