import { canonicalMetric, ratioMetric } from "./metrics";
import type { ScoringRules } from "./types";

/** Reads the visitor's own scoring, one stat per line: "G 3" for points, "G" or "GAA lower" for categories. Nothing is assumed. */
export function parseScoring(mode: "points" | "categories", text: string): { rules: ScoringRules; problems: string[] } {
  const metrics: ScoringRules["metrics"] = [], problems: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [, name, rest = ""] = line.match(/^(\S+)\s*(.*)$/)!, key = canonicalMetric(name);
    if (!key) { problems.push(`${name} isn't supported here.`); continue; }
    if (metrics.some(metric => metric.key === key)) { problems.push(`${key} is entered twice.`); continue; }
    if (mode === "points") {
      if (ratioMetric(key)) { problems.push(`${key} can't be scored in points here.`); continue; }
      const weight = Number(rest.replace("−", "-"));
      if (!rest || !Number.isFinite(weight)) { problems.push(`Add a point value for ${key}, like "${key} 2".`); continue; }
      metrics.push({ key, weight, direction: "higher" });
    } else {
      const word = rest.toLowerCase();
      if (!word && ["GA", "GAA", "L"].includes(key)) { problems.push(`Say which way ${key} counts: "${key} lower" or "${key} higher".`); continue; }
      if (word && word !== "lower" && word !== "higher") { problems.push(`After ${key}, write "lower" or "higher", or nothing.`); continue; }
      metrics.push({ key, weight: 1, direction: word === "lower" ? "lower" : "higher" });
    }
  }
  if (!problems.length && !metrics.some(metric => mode === "categories" || metric.weight !== 0)) problems.push(mode === "points" ? "Enter your league's point values." : "Enter your league's categories.");
  return { rules: { scoring: mode, metrics }, problems };
}
