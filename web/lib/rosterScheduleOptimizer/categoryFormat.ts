import type { CategorySwapRow } from "./planning";

const LABELS: Record<string, string> = { GOALS: "G", ASSISTS: "A", POINTS: "P", PLUS_MINUS: "+/−", PENALTY_MINUTES: "PIM", PP_GOALS: "PPG",
  PP_ASSISTS: "PPA", PP_POINTS: "PPP", SH_GOALS: "SHG", SH_ASSISTS: "SHA", SH_POINTS: "SHP", GAME_WINNING_GOALS: "GWG", SHOTS: "SOG", SHOTS_ON_GOAL: "SOG",
  SHOOTING_PERCENTAGE: "SH%", FACEOFFS_WON: "FW", FACEOFFS_LOST: "FL", HITS: "HIT", BLOCKED_SHOTS: "BLK", GAMES_STARTED: "GS", WINS_GOALIE: "W",
  LOSSES_GOALIE: "L", OTL_GOALIE: "OTL", GOALS_AGAINST_GOALIE: "GA", GOALS_AGAINST_AVERAGE: "GAA", SAVES_GOALIE: "SV", SHOTS_AGAINST_GOALIE: "SA",
  SAVE_PERCENTAGE: "SV%", SHUTOUTS_GOALIE: "SHO" };
/** The fan's short name for a scored category; a league's own unmapped key reads as entered. */
export const categoryLabel = (key: string) => LABELS[key] ?? key;
const EVENTS: Record<string, string> = { GOALS: "goal", ASSISTS: "assist", POINTS: "point", PLUS_MINUS: "plus or minus", PENALTY_MINUTES: "penalty minute", PP_GOALS: "power-play goal",
  PP_ASSISTS: "power-play assist", PP_POINTS: "power-play point", SHOTS: "shot", SHOTS_ON_GOAL: "shot", SHOOTING_PERCENTAGE: "goal", FACEOFFS_WON: "faceoff win", HITS: "hit",
  BLOCKED_SHOTS: "block", GAMES_STARTED: "goalie start", WINS_GOALIE: "win", LOSSES_GOALIE: "loss", GOALS_AGAINST_GOALIE: "goal against", GOALS_AGAINST_AVERAGE: "goal against",
  SAVES_GOALIE: "save", SHOTS_AGAINST_GOALIE: "shot against", SAVE_PERCENTAGE: "save", SHUTOUTS_GOALIE: "shutout" };
/** What one event is in a category; a ratio moves by its top part. */
export const categoryEvent = (key: string) => EVENTS[key] ?? categoryLabel(key);
/** Category display units, shared by the category gains panel and candidate cards. Percentage ratios (SH%, SV%, FO%, PP%)
 * read as one-decimal percentages with changes in percentage points; other ratios (rates such as GAA) use two decimals;
 * counting categories keep the caller's count format. Display only: values are never rounded before comparison. */
export function categoryFormatter(category: Pick<CategorySwapRow, "key" | "ratio" | "multiplier">, count: (value: number) => string) {
  const signed = (value: number, text: string) => `${value > 0 ? "+" : ""}${text}`;
  if (!category.ratio) return { value: count, delta: (value: number) => signed(value, count(value)) };
  if (/(%|PERCENTAGE)$/i.test(category.key.trim())) {
    // A league multiplier of 100 already expresses the ratio in percent.
    const scale = category.multiplier >= 100 ? 1 : 100;
    return { value: (value: number) => `${(value * scale).toFixed(1)}%`, delta: (value: number) => signed(value, `${(value * scale).toFixed(1)} pts`) };
  }
  return { value: (value: number) => value.toFixed(2), delta: (value: number) => signed(value, value.toFixed(2)) };
}
