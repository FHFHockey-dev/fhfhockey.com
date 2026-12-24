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
/** The least of a convex function on [0, top]. */
function least(top: number, of: (value: number) => number): number {
  let low = 0, high = top;
  for (let step = 0; step < 60 && high - low > 1e-12; step++) { const a = low + (high - low) / 3, b = high - (high - low) / 3; if (of(a) <= of(b)) high = b; else low = a; }
  return Math.min(of(0), of(top), of((low + high) / 2));
}
/** Evaluations one comparison may spend. Past it a coarser bound answers, which never claims a gain that isn't proven: in
 * practice "uncertain". It is a count, not a clock, so the same rosters always get the same answer (Astra D10). */
const MAX_EVALUATIONS = 200_000, EVALUATIONS_PER_SPLIT = 125;
/** The least `own` can gain over `other`. Against each lineup of `other`, the gain falls as that lineup's unknown chances rise and
 * as the rest fall, so the worst case sets them there; unknown teammates in it split what their team-game leaves. */
function leastGain(own: Lineup[], other: Lineup[]): number {
  // Only games `own` has as unknown too: one it knows is already in its own sum, and must not count a second time.
  const keys = own.map(lineup => new Set(lineup.filter(game => game.chance === null).map(game => game.key))); let spent = 0;
  return Math.min(...other.map(held => {
    // A key is worth the same to every lineup of `own` that has it, so what counts is only which lineups those are. Games whose
    // teammates sit in the same lineups are one split of their shared total, however many games there are.
    const games = new Map<string, GoalieGame[]>(), splits = new Map<string, { uses: string[]; most: number }>();
    for (const game of held) if (game.chance === null) games.set(game.teamGame, [...games.get(game.teamGame) ?? [], game]);
    let free = 0;
    for (const mates of games.values()) {
      const uses = [...new Set(mates.map(game => keys.flatMap((has, index) => has.has(game.key) ? [index] : []).join()))].sort(), key = uses.join("|"), most = mates[0].most;
      splits.set(key, { uses, most: (splits.get(key)?.most ?? 0) + most }); free += most;
    }
    const known = held.reduce((sum, game) => sum + (game.chance ?? 0), 0) + free, base = own.map(lineup => lineup.reduce((sum, game) => sum + (game.chance ?? 0), 0));
    const groups = [...splits.values()].map(({ uses, most }) => ({ most, uses: uses.map(list => list ? list.split(",").map(Number) : []) }));
    spent += groups.reduce((total, { uses }) => total * EVALUATIONS_PER_SPLIT ** (uses.length - 1), 1) * own.length;
    // Every unknown chance only adds to `own`, so its known part alone is a safe floor.
    if (spent > MAX_EVALUATIONS) return Math.max(...base) - known;
    const settle = (group: number, member: number, left: number, at: number[]): number => {
      if (group === groups.length) return Math.max(...at) - known;
      const { uses } = groups[group], next = (value: number) => { const given = at.slice(); for (const index of uses[member]) given[index] += value;
        return member === uses.length - 1 ? settle(group + 1, 0, groups[group + 1]?.most ?? 0, given) : settle(group, member + 1, left - value, given); };
      return member === uses.length - 1 ? next(left) : least(left, next);
    };
    return settle(0, 0, groups[0]?.most ?? 0, base);
  }));
}
/** The same goalies with the same games on both sides: whatever the chances are, neither side gains (Astra D10). */
const sameGoalies = (a: GoalieChoice, b: GoalieChoice, evaluated: boolean) => {
  const read = ({ slots, goalies }: GoalieChoice) => JSON.stringify([slots, goalies.map(({ id, forced, games }) => [id, forced, games.map(game => [game.key, game.chance, game.most, evaluated && game.active]).sort()]).sort()]);
  return read(a) === read(b);
};
/** The least and most goalie starts `plan` can gain over `base`; null when every chance that matters is known. `evaluated` keeps
 * both lineups as they are: under Best projected points, projected points choose them. */
export function goalieStartBounds(plan: readonly GoalieChoice[] = [], base: readonly GoalieChoice[] = [], evaluated: boolean): [number, number] | null {
  const scopes = [...new Set([...plan, ...base].map(choice => choice.scope))], find = (rows: readonly GoalieChoice[], scope: string) => rows.find(choice => choice.scope === scope) ?? NONE(scope);
  let low = 0, high = 0, unknown = false;
  for (const scope of scopes) {
    const a = find(plan, scope), b = find(base, scope), open = [a, b].some(choice => choice.goalies.some(goalie => goalie.games.some(game => game.chance === null)));
    if (open && sameGoalies(a, b, evaluated)) { unknown = true; continue; }
    const own = lineups(a, evaluated || !open), held = lineups(b, evaluated || !open);
    unknown ||= open; low += leastGain(own, held); high -= leastGain(held, own);
  }
  return unknown ? [low, high] : null;
}
