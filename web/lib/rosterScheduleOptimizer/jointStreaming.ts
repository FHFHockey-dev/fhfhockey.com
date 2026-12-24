/** Joint one- and two-spot streaming search (blueprint B05/B06, TJ #322). Both spots are planned together, day by day, so a
 * choice in one can change the best move in the other. For one pair of first drops, a state is who fills each spot at the
 * start of a day and how many adds are left; each day either spot may move, or both, or neither. A day is worth the best
 * lineup the roster and the two occupants can field, so a pickup who replaces a weaker starter counts too. The answer is
 * the best plan under that model; the plan evaluator still decides whether it is legal and what it is worth. */
export type JointPlayer = {
  id: string;
  /** Slot types he can fill, as bits over the caller's slot types. */
  types: number;
  /** Lineup weight per day while held; not positive or not finite when he can't help that day. */
  held: number[];
  /** The same on the day he is added, when his game may start before the add takes effect. */
  added: number[];
  /** Days an add of him can take effect. */
  canEnter: boolean[];
  /** Whether he may be dropped again. */
  droppable: boolean;
};
export type JointDay = {
  /** Slot type (bit index) of each open slot. */
  slots: number[];
  roster: Array<{ id: string; types: number; weight: number }>;
};
/** A spot's first drop (nobody for an open roster place) and the first day he may leave. */
export type JointDrop = { id: string | null; from: number };
export type JointLeg = { playerId: string; start: number; end: number };
export type JointPlan = { drops: JointDrop[]; spots: JointLeg[][]; value: number };
export type JointInputs = {
  days: JointDay[]; pool: JointPlayer[]; budget: number;
  /** Table cells the search may fill; a larger problem is left partly searched and says so. */
  maxWork?: number;
  /** True once the caller's time is up. */
  expired?: () => boolean;
};
/** Tables solved per pair when the best path needs one player twice. */
const REPEAT_SEARCHES = 12, MAX_WORK = 120_000_000;
/** Values one table may keep (64 MB): a season-long range or a no-limit league's huge budget is refused, not attempted. */
const MAX_CELLS = 8_000_000;
/** Each add must earn more than this, so an equal plan with fewer adds wins. */
const ADD_COST = 1e-6;
const NEVER = -Infinity;
type Ruled = { index: number; from: number; until: number };

/** Players no plan needs: at least `budget` others are as good on every day and in every slot, and a plan has at most
 * `budget` adds, so one of those is always free to take his place. */
function useful(pool: JointPlayer[], budget: number): JointPlayer[] {
  const usable = pool.map(player => ({ ...player, held: player.held.map(value => value > 0 ? value : NEVER),
    added: player.added.map((value, day) => player.canEnter[day] && value > 0 ? value : NEVER) }))
    .filter(player => player.canEnter.some((enter, day) => enter && (player.added[day] > 0 || player.held.some((value, later) => later > day && value > 0))));
  const covers = (a: JointPlayer, b: JointPlayer) => (a.types & b.types) === b.types && (a.droppable || !b.droppable)
    && b.held.every((value, day) => a.held[day] >= value && a.added[day] >= b.added[day] && (a.canEnter[day] || !b.canEnter[day]));
  return usable.filter((player, index) => {
    let better = 0;
    for (let other = 0; other < usable.length && better < budget; other++)
      if (other !== index && covers(usable[other], player) && (other < index || !covers(player, usable[other]))) better++;
    return better < budget;
  });
}

/** A day's lineup without some drops: its value, and what one or two more starters of each kind push out of it. */
type Table = { base: number; one: Float64Array; two: Float64Array };
/** The heaviest lineup of each day, with some players removed and room made for one or two newcomers of given `kinds`. */
function lineupTables(days: JointDay[], kinds: number[]) {
  const masks = days.map(day => (types: number) => day.slots.reduce((mask, type, slot) => types & (1 << type) ? mask | (1 << slot) : mask, 0));
  const kindMasks = days.map((_, day) => kinds.map(types => masks[day](types)));
  // Heaviest first: adding players in this order while a full matching exists gives the heaviest lineup (a matroid).
  const rosters = days.map((day, index) => day.roster.filter(row => row.weight > 0).map(row => ({ ...row, mask: masks[index](row.types) }))
    .sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1)));
  const owner = new Int32Array(32), slotMask: number[] = [];
  const place = (row: number, seen: { mask: number }): boolean => {
    for (let open = slotMask[row] & ~seen.mask; open; open = slotMask[row] & ~seen.mask) {
      const slot = 31 - Math.clz32(open & -open);
      seen.mask |= 1 << slot;
      if (owner[slot] < 0 || place(owner[slot], seen)) { owner[slot] = row; return true; }
    }
    return false;
  };
  /** The heaviest lineup of the roster without `removed` when the `forced` players must play; NEVER when they can't. */
  const lineup = (day: number, removed: Array<string | null>, forced: number[]): number => {
    owner.fill(-1); slotMask.length = 0;
    for (const mask of forced) { slotMask.push(mask); if (!place(slotMask.length - 1, { mask: 0 })) return NEVER; }
    let total = 0;
    for (const row of rosters[day]) if (!removed.includes(row.id)) {
      slotMask.push(row.mask);
      if (place(slotMask.length - 1, { mask: 0 })) total += row.weight; else slotMask.pop();
    }
    return total;
  };
  const tables = new Map<string, Table>();
  const table = (day: number, removed: Array<string | null>): Table => {
    const gone = removed.filter(id => id !== null && rosters[day].some(row => row.id === id)).sort(), key = `${day}|${gone.join("|")}`;
    let entry = tables.get(key);
    if (!entry) {
      const base = lineup(day, gone, []), count = kinds.length, one = new Float64Array(count), two = new Float64Array(count * count);
      for (let a = 0; a < count; a++) {
        one[a] = base - lineup(day, gone, [kindMasks[day][a]]);
        for (let b = 0; b <= a; b++) two[a * count + b] = two[b * count + a] = base - lineup(day, gone, [kindMasks[day][a], kindMasks[day][b]]);
      }
      tables.set(key, entry = { base, one, two });
    }
    return entry;
  };
  return table;
}

export function createJointSearch({ days, pool: all, budget, maxWork = MAX_WORK, expired = () => false }: JointInputs) {
  const n = days.length, pool = useful(all, budget), size = pool.length + 1;
  const kinds = [...new Set(pool.map(player => player.types))], kindOf = [0, ...pool.map(player => kinds.indexOf(player.types))];
  const table = lineupTables(days, kinds);
  const held = Array.from({ length: n }, (_, day) => Float64Array.from([NEVER, ...pool.map(player => player.held[day])]));
  const added = Array.from({ length: n }, (_, day) => Float64Array.from([NEVER, ...pool.map(player => player.added[day])]));
  let work = 0, complete = true;
  /** One buffer serves every table in turn. */
  let buffer = new Float64Array(0);

  /** The best plan for these first drops with at most `budget` adds; null when no add is worth making. */
  const solve = (drops: JointDrop[], ruled: Ruled[]): { value: number; hold: number; spots: Array<Array<{ index: number; start: number; end: number }>> } | null => {
    const second = drops.length > 1, width = second ? size : 1, cells = size * width;
    const enter = Array.from({ length: n }, (_, day) => Uint8Array.from([0, ...pool.map((player, index) =>
      player.canEnter[day] && !ruled.some(rule => rule.index === index + 1 && rule.from <= day && day < rule.until) ? 1 : 0)]));
    const leaves = (spot: number, occupant: number, day: number) => occupant === 0 ? day >= drops[spot].from : pool[occupant - 1].droppable;
    const worth = (day: number, a: number, b: number, newA: boolean, newB: boolean): number => {
      if (a && a === b) return NEVER;
      const { base, one, two } = dayTables[day][(a ? 1 : 0) + (b ? 2 : 0)];
      const left = (newA ? added : held)[day][a], right = second ? (newB ? added : held)[day][b] : NEVER;
      let gain = 0;
      if (left > 0) gain = Math.max(gain, left - one[kindOf[a]]);
      if (right > 0) gain = Math.max(gain, right - one[kindOf[b]]);
      if (left > 0 && right > 0) gain = Math.max(gain, left + right - two[kindOf[a] * kinds.length + kindOf[b]]);
      return base + gain;
    };
    const dayTables = days.map((_, day) => [table(day, []), table(day, [drops[0].id]), ...(second ? [table(day, [drops[1].id]), table(day, [drops[0].id, drops[1].id])] : [])]);
    const count = kinds.length;
    /** `worth` for every pair of occupants; NEVER where a new one can't enter that day. */
    const fill = (cells: Float64Array, day: number, newA: boolean, newB: boolean, entering: Uint8Array) => {
      const lefts = (newA ? added : held)[day], rights = (newB ? added : held)[day], shared = dayTables[day][3];
      for (let a = 0, cell = 0; a < size; a++) {
        if (newA && !entering[a]) { cells.fill(NEVER, cell, cell += width); continue; }
        cells[cell++] = newB ? NEVER : worth(day, a, 0, newA, false);
        if (!second) continue;
        if (!a) { for (let b = 1; b < width; b++) cells[cell++] = newB && !entering[b] ? NEVER : worth(day, 0, b, false, newB); continue; }
        const left = lefts[a], kind = kindOf[a] * count, leftGain = Math.max(0, left - shared.one[kindOf[a]]), { base, one, two } = shared;
        for (let b = 1; b < width; b++, cell++) {
          if (a === b || newB && !entering[b]) { cells[cell] = NEVER; continue; }
          const right = rights[b];
          let gain = leftGain;
          if (right > 0) {
            const alone = right - one[kindOf[b]];
            if (alone > gain) gain = alone;
            if (left > 0) { const paired = left + right - two[kind + kindOf[b]]; if (paired > gain) gain = paired; }
          }
          cells[cell] = base + gain;
        }
      }
    };
    // best[day][left]: the most from `day` on, by occupants at its start, with `left` adds to spend.
    const total = (n + 1) * (budget + 1) * cells;
    if (buffer.length < total) buffer = new Float64Array(total); else buffer.fill(0, 0, total);
    const best = Array.from({ length: n + 1 }, (_, day) => Array.from({ length: budget + 1 }, (_, left) => { const at = (day * (budget + 1) + left) * cells; return buffer.subarray(at, at + cells); }));
    const stay = new Float64Array(cells), newFirst = new Float64Array(cells), newSecond = new Float64Array(cells), newBoth = new Float64Array(cells);
    for (let day = n - 1; day >= 0; day--) {
      if (expired()) { complete = false; return null; }
      work += cells * (budget + 4);
      const entering = enter[day], moves = entering.some(Boolean);
      fill(stay, day, false, false, entering);
      if (moves) { fill(newFirst, day, true, false, entering); if (second) { fill(newSecond, day, false, true, entering); fill(newBoth, day, true, true, entering); } }
      const leavesB = Uint8Array.from({ length: width }, (_, b) => second && moves && leaves(1, b, day) ? 1 : 0);
      // Per adds left after the move: the best new first occupant beside each second one, the reverse, and the best new pair.
      const firsts: Float64Array[] = [], seconds: Float64Array[] = [], both: number[] = [];
      for (let left = 0; left <= budget; left++) {
        const next = best[day + 1][left], first = new Float64Array(width).fill(NEVER), other = new Float64Array(size).fill(NEVER);
        let pair = NEVER;
        if (moves) for (let a = 0, cell = 0; a < size; a++) for (let b = 0; b < width; b++, cell++) {
          const rest = next[cell], viaFirst = newFirst[cell] + rest;
          if (viaFirst > first[b]) first[b] = viaFirst;
          if (second) {
            const viaSecond = newSecond[cell] + rest, viaBoth = newBoth[cell] + rest;
            if (viaSecond > other[a]) other[a] = viaSecond;
            if (viaBoth > pair) pair = viaBoth;
          }
        }
        firsts.push(first); seconds.push(other); both.push(pair);
        const row = best[day][left];
        for (let a = 0; a < size; a++) {
          const leaveA = moves && left > 0 && leaves(0, a, day), viaSecond = second && left > 0 ? seconds[left - 1][a] - ADD_COST : NEVER;
          const viaFirst = left > 0 ? firsts[left - 1] : null, viaBoth = left > 1 ? both[left - 2] - 2 * ADD_COST : NEVER;
          for (let b = 0, cell = a * width; b < width; b++, cell++) {
            let value = stay[cell] + next[cell];
            if (leaveA && viaFirst![b] - ADD_COST > value) value = viaFirst![b] - ADD_COST;
            if (second && leavesB[b]) {
              if (viaSecond > value) value = viaSecond;
              if (leaveA && viaBoth > value) value = viaBoth;
            }
            row[cell] = value;
          }
        }
      }
    }
    // Read the plan back from the tables.
    const spots: Array<Array<{ index: number; start: number; end: number }>> = second ? [[], []] : [[]];
    let a = 0, b = 0, left = budget;
    const close = (target: number, value: number) => Math.abs(target - value) < 1e-13 * Math.max(1, Math.abs(target));
    const move = (spot: number, index: number, day: number) => { const legs = spots[spot]; if (legs.length) legs[legs.length - 1].end = day; legs.push({ index, start: day, end: n }); };
    for (let day = 0; day < n; day++) {
      const target = best[day][left][a * width + b], after = (count: number, x: number, y: number) => best[day + 1][count][x * width + y];
      if (close(target, worth(day, a, b, false, false) + after(left, a, b))) continue;
      const leaveA = leaves(0, a, day), leaveB = second && leaves(1, b, day);
      let found: [number, number] | null = null;
      if (leaveA) for (let x = 1; x < size && !found; x++) if (enter[day][x] && close(target, worth(day, x, b, true, false) + after(left - 1, x, b) - ADD_COST)) found = [x, b];
      if (!found && leaveB) for (let y = 1; y < width && !found; y++) if (enter[day][y] && close(target, worth(day, a, y, false, true) + after(left - 1, a, y) - ADD_COST)) found = [a, y];
      if (!found && leaveA && leaveB && left > 1) for (let x = 1; x < size && !found; x++) if (enter[day][x]) for (let y = 1; y < width && !found; y++)
        if (enter[day][y] && close(target, worth(day, x, y, true, true) + after(left - 2, x, y) - 2 * ADD_COST)) found = [x, y];
      if (!found) { complete = false; return null; }
      if (found[0] !== a) { move(0, found[0], day); left--; }
      if (found[1] !== b) { move(1, found[1], day); left--; }
      [a, b] = found;
    }
    return { value: best[0][budget][0], hold: days.reduce((sum, _, day) => sum + dayTables[day][0].base, 0), spots };
  };

  /** The best plan that rotates one spot per given drop, no player added twice. Null when none beats holding. */
  const plan = (drops: JointDrop[]): JointPlan | null => {
    if (!n || budget < drops.length || !pool.length) return null;
    const cells = size * (drops.length > 1 ? size : 1), cost = n * (budget + 4) * cells;
    if (work + cost > maxWork || (n + 1) * (budget + 1) * cells > MAX_CELLS) { complete = false; return null; }
    // A path may want one player twice. Any legal plan leaves him out before the second time or from then on, so both
    // halves are searched; a half's own value caps every plan under it.
    let found: ReturnType<typeof solve> = null;
    const open: Ruled[][] = [[]];
    for (let solved = 0; open.length; solved++) {
      if (solved >= REPEAT_SEARCHES || work + cost > maxWork) { complete = false; break; }
      const ruled = open.shift()!, path = solve(drops, ruled);
      if (!path || path.value <= path.hold + 1e-9 || found && path.value <= found.value + 1e-9) continue;
      const legs = path.spots.flat().sort((x, y) => x.start - y.start);
      if (!legs.length) continue; // rounding alone: holding is best
      const again = legs.findIndex((leg, index) => legs.findIndex(other => other.index === leg.index) < index);
      if (again < 0) { found = path; continue; }
      const { index, start } = legs[again];
      if (start > 0) open.push([...ruled, { index, from: 0, until: start }]);
      open.push([...ruled, { index, from: start, until: n }]);
    }
    return found && { drops, value: found.value - found.hold,
      spots: found.spots.map(legs => legs.map(leg => ({ playerId: pool[leg.index - 1].id, start: leg.start, end: leg.end }))) };
  };
  return { plan, /** False once any part of the search was cut short. */ isComplete: () => complete, poolSize: pool.length, work: () => work };
}

export type SingleMove = { player: number; drop: number; /** Weight added on days in `first`, and over every day. */ first: number; total: number };
/** Every newcomer with every drop, made once and kept: what each adds to the daily lineups. `held` is each newcomer's weight
 * per day from when he can play; a drop leaves on day `from`. `isFirst` marks the days counted in `first`. */
export function scoreSingleMoves(days: JointDay[], pool: Array<Pick<JointPlayer, "types" | "held">>, drops: JointDrop[], isFirst: boolean[]): SingleMove[] {
  const kinds = [...new Set(pool.map(player => player.types))], table = lineupTables(days, kinds), hold = days.map((_, day) => table(day, []).base);
  return drops.flatMap((drop, dropIndex) => {
    const without = days.map((_, day) => table(day, day >= drop.from ? [drop.id] : []));
    return pool.map((player, index) => {
      const kind = kinds.indexOf(player.types);
      let first = 0, total = 0;
      for (let day = 0; day < days.length; day++) {
        const { base, one } = without[day], gain = base + Math.max(0, player.held[day] > 0 ? player.held[day] - one[kind] : 0) - hold[day];
        total += gain;
        if (isFirst[day]) first += gain;
      }
      return { player: index, drop: dropIndex, first, total };
    });
  });
}
