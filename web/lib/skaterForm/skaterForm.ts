/** Skater Form: a skater's last five games beside this season's earlier ones. It describes games already played and nothing else.
 * Pure: no I/O, clock or network. An unknown number stays null, never 0. */
import { ACTUAL_COLUMNS, LAST_FIVE_GAMES, lastFiveActual, type ActualStat, type LastFiveActual, type ReadReceipt } from "../buyLowSellHigh/lastFiveActual";
import type { QUARTERS } from "../../components/GameGrid/utils/forecastShades";

export const MIN_EARLIER_GAMES = 10;
/** In usual five-game swings of this skater. On invented seasons where nothing changed, 1.5 colors about one number in eight and 2.5 about two in a hundred. */
export const SHADE_FROM = 1.5, STRONG_FROM = 2.5;
export type Shade = keyof typeof QUARTERS;
export type Player = { id: number; name: string; position: string | null };
/** Rounded as shown, so earlier plus change is the recent number on the page too. `from`: earlier games with this number known. */
export type Change = { stat: ActualStat; earlier: number | null; recent: number | null; change: number | null; from: number; shade: Shade | null };
export type Comparison = { earlierGames: number; changes: Change[] };
export type SkaterForm =
  | { status: "available"; player: Player; team: string | null; lastFive: LastFiveActual; comparison: Comparison | null }
  | { status: "goalie"; player: Player }
  | { status: "unavailable"; player: Player | null };

type Row = Record<string, unknown>;
const known = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const shown = (stat: ActualStat, v: number) => stat === "seconds" ? Math.round(v) : Math.round(v * 10) / 10;

/** The change against how much a five-game average of this skater usually moves. A count's spread is never taken smaller than chance alone gives it. */
export function shadeOf(earlier: readonly number[], recentMean: number, stat: ActualStat): Shade | null {
  const m = mean(earlier), spread = earlier.reduce((a, b) => a + (b - m) ** 2, 0) / (earlier.length - 1);
  const swing = Math.sqrt((stat === "seconds" ? spread : m === 0 ? 0 : Math.max(spread, m)) * (1 / LAST_FIVE_GAMES + 1 / earlier.length));
  if (!(swing > 0)) return null;
  const size = (recentMean - m) / swing;
  return size >= STRONG_FROM ? "top" : size >= SHADE_FROM ? "above" : size <= -STRONG_FROM ? "bottom" : size <= -SHADE_FROM ? "below" : null;
}

export function skaterForm(player: Player, rows: readonly Row[], receipts: readonly ReadReceipt[], seasonId: number): SkaterForm {
  const lastFive = lastFiveActual(rows, receipts, seasonId);
  if (lastFive.status !== "available") return { status: "unavailable", player };
  const played = rows.filter(r => r.season_id === seasonId && Number(r.games_played) > 0).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const before = played.slice(LAST_FIVE_GAMES), team = typeof played[0]?.team_abbrev === "string" ? played[0].team_abbrev : null;
  const comparison = before.length < MIN_EARLIER_GAMES ? null : { earlierGames: before.length, changes: (Object.keys(ACTUAL_COLUMNS) as ActualStat[]).map((stat): Change => {
    const values = before.map(r => r[ACTUAL_COLUMNS[stat]]).filter(known), total = lastFive.totals[stat], recentMean = total === null ? null : total / LAST_FIVE_GAMES;
    const earlier = values.length < MIN_EARLIER_GAMES ? null : shown(stat, mean(values)), recent = recentMean === null ? null : shown(stat, recentMean);
    const change = earlier === null || recent === null ? null : shown(stat, recent - earlier) || 0;
    return { stat, earlier, recent, change, from: values.length, shade: change ? shadeOf(values, recentMean!, stat) : null };
  }) };
  return { status: "available", player, team, lastFive, comparison };
}
