/** Bounds on the starts one plan gains over another while some goalie start chances are unknown (TJ #434). Each side is its best
 * legal lineup at the same chances, and the bounds are the worst and best cases over every chance that is possible, so what
 * both lineups can use cancels and a gain is proven only when the low bound is above zero. Goalies fill only G slots, so each
 * lineup window is settled by itself and skaters are not involved. */
export type GoalieGame = { key: string; teamGame: string; /** Null when unknown. */ chance: number | null;
  /** The most an unknown chance can be: what this team-game's known chances leave. Unknown teammates share it. */ most: number;
  /** In the evaluated lineup. */ active: boolean };
export type GoalieChoice = { /** A date, or a weekly lineup window. */ scope: string; /** G slots these goalies can fill. */ slots: number;
  goalies: Array<{ id: string; /** Locked into a G slot. */ forced: boolean; games: GoalieGame[] }> };
type Lineup = GoalieGame[];

const NONE = (scope: string): GoalieChoice => ({ scope, slots: 0, goalies: [] });
/** Every legal goalie lineup of a window, or only the evaluated one. */
function lineups({ slots, goalies }: GoalieChoice, evaluated: boolean): Lineup[] {
  if (evaluated) return [goalies.flatMap(goalie => goalie.games.filter(game => game.active))];
  let rows: Array<{ size: number; games: Lineup }> = [{ size: 0, games: [] }];
  for (const goalie of [...goalies].sort((a, b) => Number(b.forced) - Number(a.forced)))
    rows = rows.flatMap(row => [...(goalie.forced ? [] : [row]), ...(goalie.forced || row.size < slots ? [{ size: row.size + 1, games: [...row.games, ...goalie.games] }] : [])]);
  return rows.map(row => row.games);
}
const worth = (lineup: Lineup, at: ReadonlyMap<string, number>) => lineup.reduce((sum, game) => sum + (game.chance ?? at.get(game.key) ?? 0), 0);
/** The least of a convex function on [0, top]. */
function least(top: number, of: (value: number) => number): number {
  let low = 0, high = top;
  for (let step = 0; step < 60 && high - low > 1e-12; step++) { const a = low + (high - low) / 3, b = high - (high - low) / 3; if (of(a) <= of(b)) high = b; else low = a; }
  return Math.min(of(0), of(top), of((low + high) / 2));
}
/** The least `own` can gain over `other`. Against each lineup of `other`, the gain falls as that lineup's unknown chances rise and
 * as the rest fall, so the worst case sets them there; unknown teammates in it split what their team-game leaves. */
function leastGain(own: Lineup[], other: Lineup[]): number {
  return Math.min(...other.map(held => {
    const groups = new Map<string, GoalieGame[]>();
    for (const game of held) if (game.chance === null) groups.set(game.teamGame, [...groups.get(game.teamGame) ?? [], game]);
    const at = new Map<string, number>(), free = [...groups.values()];
    const settle = (group: number, member: number, left: number): number => {
      if (group === free.length) return Math.max(...own.map(lineup => worth(lineup, at))) - worth(held, at);
      const games = free[group], game = games[member], next = (value: number) => { at.set(game.key, value);
        return member === games.length - 1 ? settle(group + 1, 0, free[group + 1]?.[0].most ?? 0) : settle(group, member + 1, left - value); };
      return member === games.length - 1 ? next(left) : least(left, next);
    };
    return settle(0, 0, free[0]?.[0].most ?? 0);
  }));
}
/** The least and most goalie starts `plan` can gain over `base`; null when every chance that matters is known. `evaluated` keeps
 * both lineups as they are: under Best projected points, projected points choose them. */
export function goalieStartBounds(plan: readonly GoalieChoice[] = [], base: readonly GoalieChoice[] = [], evaluated: boolean): [number, number] | null {
  const scopes = [...new Set([...plan, ...base].map(choice => choice.scope))], find = (rows: readonly GoalieChoice[], scope: string) => rows.find(choice => choice.scope === scope) ?? NONE(scope);
  let low = 0, high = 0, unknown = false;
  for (const scope of scopes) {
    const a = find(plan, scope), b = find(base, scope), open = [a, b].some(choice => choice.goalies.some(goalie => goalie.games.some(game => game.chance === null)));
    const own = lineups(a, evaluated || !open), held = lineups(b, evaluated || !open);
    unknown ||= open; low += leastGain(own, held); high -= leastGain(held, own);
  }
  return unknown ? [low, high] : null;
}
