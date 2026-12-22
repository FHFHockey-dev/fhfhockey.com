import type { ActiveSlotInstance } from "lib/rosterScheduleOptimizer/types";

/** Structural inputs only. No saved workspace, account, route or Front Office type may enter this folder. */
export type ImpactPlayer = { id: string; name: string; team: string; eligibility: string; status: "active" | "bench" | "IR" | "IR+" | "NA" };
export type ImpactMetric = { key: string; weight: number; direction: "higher" | "lower" };
export type ScoringRules = { scoring: "unknown" | "points" | "categories"; metrics: ImpactMetric[] };
export type ImpactSample = { from: string; through: string; games: number; stats: Record<string, number | null>; source: string };
/** What the lineup solver needs from a league: rules, starting slots and dated team games. */
export type LineupLeague = { rules: ScoringRules; slots: readonly ActiveSlotInstance[]; schedule: { games: { date: string; team: string }[] } };
