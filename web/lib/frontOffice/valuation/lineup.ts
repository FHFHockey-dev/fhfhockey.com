import type { Rates } from "lib/tradeImpact/lineup";
import type { Scope } from "./league";

export { lineupEvaluator, playable, unavailable } from "lib/tradeImpact/lineup";
export type { EvaluateLineup, Lineup } from "lib/tradeImpact/lineup";
/** Conditional production if started. Never infer these rates from ownership or recent box scores. */
export type Scenario = Scope & Rates & { asOf: string };
