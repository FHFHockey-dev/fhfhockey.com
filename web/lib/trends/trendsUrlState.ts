import { TEAM_TREND_CATEGORIES, type TrendCategoryId } from "./teamMetricConfig";
import {
  SKATER_TREND_CATEGORIES,
  SKATER_WINDOW_OPTIONS,
  type SkaterTrendCategoryId,
  type SkaterPositionGroup,
  type SkaterWindowSize,
} from "./skaterMetricConfig";

type Query = Record<string, string | string[] | undefined>;
export type TrendsTab = "teams" | "skaters" | "goalies";
export type TrendsView =
  | { tab: "teams"; category: TrendCategoryId; entity: string | null }
  | { tab: "skaters"; category: SkaterTrendCategoryId; position: SkaterPositionGroup; window: SkaterWindowSize; entity: string | null }
  | { tab: "goalies" };
const keys = ["tab", "category", "position", "window", "entity"] as const;

export function hasTrendsView(query: Query): boolean {
  return keys.some((key) => query[key] !== undefined);
}

export function trendsViewQueryKey(query: Query): string {
  return JSON.stringify(keys.map((key) => query[key] ?? null));
}

export function readTrendsView(query: Query): TrendsView {
  if (query.tab === "goalies") return { tab: "goalies" };
  if (query.tab === "skaters") {
    const category = SKATER_TREND_CATEGORIES.find((item) => item.id === query.category)?.id ?? "shotsPer60";
    const position = query.position === "defense" || query.position === "all" ? query.position : "forward";
    const window = SKATER_WINDOW_OPTIONS.find((item) => String(item) === query.window) ?? 3;
    const entity = typeof query.entity === "string" && /^[1-9]\d*$/.test(query.entity) &&
      Number.isSafeInteger(Number(query.entity)) ? query.entity : null;
    return { tab: "skaters", category, position, window, entity };
  }
  const category = TEAM_TREND_CATEGORIES.find((item) => item.id === query.category)?.id ?? "offense";
  const entity = typeof query.entity === "string" && /^[A-Z]{3}$/.test(query.entity) ? query.entity : null;
  return { tab: "teams", category, entity };
}

/** Only the active movement view is shared. Other URL parameters (including date) remain intact. */
export function writeTrendsView(query: Query, view: TrendsView): Query {
  const next = { ...query };
  for (const key of keys) delete next[key];
  next.tab = view.tab;
  if (view.tab !== "goalies") {
    next.category = view.category;
    if (view.entity !== null) next.entity = view.entity;
  }
  if (view.tab === "skaters") {
    next.position = view.position;
    next.window = String(view.window);
  }
  return next;
}
