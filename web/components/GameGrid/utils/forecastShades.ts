import type { TeamCategory, TeamGameTotals } from "lib/gameGridForecasts/teamCategoryTotals";

export const QUARTERS = { top: "top quarter", above: "above middle", below: "below middle", bottom: "bottom quarter" };
export type Shades = Partial<Record<TeamCategory, keyof typeof QUARTERS>>;

/** Compare each team's own complete totals in this response. No history, opponent or external inputs. */
export function forecastShades(games: readonly TeamGameTotals[], now: number) {
  const result = new Map<TeamGameTotals, Shades>();
  if (typeof window === "undefined") return result;
  const future = games.filter(game => Date.parse(game.startsAt) > now);
  for (const key of ["G", "A", "SOG", "PPP", "HIT", "BLK", "PIM"] as const) {
    const rows = future.flatMap(game => {
      const item = game.categories[key];
      return item.status === "total" && item.counted >= 18 && item.counted === item.expected &&
        item.missing === 0 && item.value !== null && Number.isFinite(item.value)
        ? [{ game, value: item.value }] : [];
    });
    if (rows.length < 12) continue;
    rows.sort((a, b) => a.value - b.value);
    // A tie occupies one band at the midpoint of its positions, independent of response order.
    for (let i = 0; i < rows.length;) {
      let end = i + 1;
      while (end < rows.length && rows[end].value === rows[i].value) end++;
      const middle = (i + end) / (2 * rows.length);
      const quarter = middle <= .25 ? "bottom" : middle < .5 ? "below" : middle < .75 ? "above" : "top";
      for (; i < end; i++) {
        const shades = result.get(rows[i].game) ?? {};
        shades[key] = quarter;
        result.set(rows[i].game, shades);
      }
    }
  }
  return result;
}
