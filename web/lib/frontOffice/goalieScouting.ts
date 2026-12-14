import { z } from "zod";
import { parseSlotCounts } from "lib/rosterAutopsy/manual";
import { normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { officialTeamStarts, rollingStartShare } from "./creaseHistory";
import { matchesEnteredPlayer } from "./manualInput";
import type { GoalieGame, GoalieLog, OfficeContext, OfficePeriod, OfficePlayer } from "./types";
import { goalieLogSchema, validDay } from "./workspace";

const club = (team: string) => team.trim().toUpperCase();
const key = (name: string) => name.normalize("NFKC").trim().toLowerCase();
const playable = (p: OfficePlayer) => p.status === "active" || p.status === "bench";
export const isGoalie = (p: OfficePlayer) => {
  const e = normalizeEligibility(p.eligibility);
  return e.valid && e.playerClass === "goalie";
};

// Accept the saved input to buildCreaseShift, never its cumulative chart output.
// Same regular-season read limits as creaseShift.sources, without loading a source client.
const day = z.string().refine(validDay);
const id = z.number().int().positive();
const report = z.object({ team: z.string().regex(/^[A-Z]{2,3}$/), date: day, gameId: id });
const savedLedger = z.object({
  through: day,
  scheduled: z.array(z.object({ id, date: day, homeTeamId: id.nullable(), awayTeamId: id.nullable(),
    final: z.boolean() })).max(1400),
  reported: z.array(report).max(3000),
  appearances: z.array(report.extend({ goalieId: id, started: z.boolean().nullable(),
    name: z.string().trim().max(160).regex(/^[^|\t\r\n]+$/).nullable() })).max(3400),
});

export function readCreaseLedger(text: string, teams: string[], today: string) {
  const invalid = "Use a saved Crease Shift input with through, scheduled, reported and appearances.";
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error(invalid); }
  const result = savedLedger.safeParse(raw);
  if (!result.success) throw new Error(invalid);
  const { through, scheduled, reported, appearances } = result.data;
  if (through > today) throw new Error("Select a ledger through today or earlier.");
  const past = scheduled.filter(g => g.date <= through);
  const completed = [...new Set(teams.map(club))].flatMap(team =>
    officialTeamStarts(team, past, reported, appearances).map(game => {
      const starter = appearances.find(a => a.team === team && a.gameId === game.gameId &&
        a.date === game.date && a.goalieId === game.starter && a.started);
      return { team, date: game.date, starter: starter?.name ?? null };
    }).sort((a, b) => a.date.localeCompare(b.date)));
  if (!completed.length) throw new Error("No completed games match your roster or wire goalie teams.");
  const log = goalieLogSchema.safeParse({ asOf: through, completed, confirmed: [] });
  if (!log.success) throw new Error(log.error.issues[0].message);
  return log.data;
}

export function parseGoalieLog(completed: string, confirmed: string, asOf: string, today: string): GoalieLog {
  if (!validDay(asOf) || asOf > today) throw new Error("Choose a review date through today.");
  function parse(text: string, future: boolean) {
    return text.split(/\r?\n/).flatMap((line, i): GoalieGame[] => {
      if (!line.trim()) return [];
      const cells = line.split(/[|\t]/).map(cell => cell.trim());
      const [date, team, name] = cells;
      if (cells.length !== 3 || !validDay(date) || !/^[A-Za-z]{2,3}$/.test(team) || !name || (future && name === "?")) {
        throw new Error(`${future ? "Confirmation" : "Game"} line ${i + 1} needs a date, NHL team and starter.`);
      }
      return [{ date, team: club(team), starter: name === "?" ? null : name }];
    });
  }
  const parsed = goalieLogSchema.safeParse({ asOf, completed: parse(completed, false), confirmed: parse(confirmed, true) });
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  return parsed.data;
}

function onRoster(ctx: OfficeContext, player: OfficePlayer) {
  const matches = (other: OfficePlayer) => matchesEnteredPlayer(other, player);
  return ctx.own.players.some(matches) || ctx.peers.some(team => team.players.some(matches));
}

export type GoalieOrder = "gain" | "share" | "name";
export function goalieScouting(ctx: OfficeContext, today: string, order: GoalieOrder) {
  const games = new Map<string, GoalieGame[]>();
  for (const game of ctx.goalieLog?.completed ?? []) {
    if (game.date > today) continue;
    const team = club(game.team);
    if (!games.has(team)) games.set(team, []);
    games.get(team)!.push({ ...game, team, starter: game.starter && key(game.starter) });
  }
  function profile(player: OfficePlayer) {
    const team = club(player.team);
    return { player, history: rollingStartShare(team, key(player.name), games.get(team) ?? []) };
  }
  const own = ctx.own.players.filter(p => isGoalie(p) && playable(p)).map(profile);
  const unknown: string[] = [], unavailable: string[] = [];
  const options = ctx.wire.filter(isGoalie).flatMap(p => {
    if (onRoster(ctx, p) || !playable(p)) unavailable.push(p.name);
    else if (!ctx.wireAsOf || ctx.wireAsOf !== today) unknown.push(p.name);
    else return [profile(p)];
    return [];
  });
  options.sort((a, b) => {
    const metric = order === "share" ? "current" : "changePp";
    const left = a.history[metric], right = b.history[metric];
    if (order !== "name" && left !== right) return left === null ? 1 : right === null ? -1 : right - left;
    return a.player.name.localeCompare(b.player.name);
  });
  return { own, options, unknown, unavailable };
}

export type GoalieDate = { date: string; fits: boolean | null; reserved: string[]; confirmed: boolean | null };

// Protect the games of goalies who remain on the roster. A tandem can occupy at
// most one G slot per NHL team game. No projected starts or appearances are assumed.
export function goalieComparison(ctx: OfficeContext, hold: OfficePlayer, pickup: OfficePlayer,
  period: OfficePeriod | undefined, today: string) {
  const listed = (list: OfficePlayer[], selected: OfficePlayer) => list.some(p => p.id === selected.id &&
    p.team === selected.team && p.name === selected.name && playable(p) && isGoalie(p));
  if (!listed(ctx.own.players, hold)) return { issue: "Choose a goalie from your active roster or bench." };
  if (!today || ctx.wireAsOf !== today || !listed(ctx.wire, pickup) || onRoster(ctx, pickup)) {
    return { issue: "Check today’s waiver list before comparing a pickup." };
  }
  const schedule = ctx.schedule;
  if (!period) return { issue: "Choose a comparison period to check upcoming games." };
  if (period.end <= today) return { issue: "Choose a period with games after today." };
  if (!schedule || schedule.asOf > today || schedule.from > period.start || schedule.through < period.end) {
    return { issue: "Enter a reviewed team schedule covering the comparison period." };
  }
  const covered = new Set(schedule.teams.map(club));
  if (![hold, pickup].every(p => covered.has(club(p.team)))) {
    return { issue: "Check schedule coverage for both goalies." };
  }
  const rest = ctx.own.players.filter(p => p.id !== hold.id && playable(p));
  const keep = rest.filter(isGoalie);
  const counts = ctx.slotsReviewed && parseSlotCounts(ctx.slots);
  const issue = !ctx.own.reviewed || rest.some(p => !normalizeEligibility(p.eligibility).valid)
    ? "Review your roster and eligibility to find open goalie slots."
    : ctx.league.lineupMode !== "daily" ? "Daily lineup rules are required to check open goalie slots."
    : !counts ? "Review your starting goalie slots."
    : keep.some(p => !covered.has(club(p.team))) ? "Check the schedule for every rostered goalie." : "";
  const games = new Map<string, Set<string>>();
  for (const { team, date } of schedule.games) {
    if (date <= today || date < period.start || date > period.end) continue;
    if (!games.has(date)) games.set(date, new Set());
    games.get(date)!.add(club(team));
  }
  const dates = [...games.keys()].sort();
  const confirmations = ctx.goalieLog?.asOf === today ? ctx.goalieLog.confirmed : [];
  function side(player: OfficePlayer) {
    const team = club(player.team);
    const days: GoalieDate[] = dates.filter(d => games.get(d)!.has(team)).map(date => {
      const reserved = [...new Set(keep.map(p => club(p.team)).filter(c => games.get(date)!.has(c)))];
      const starter = confirmations.find(g => g.date === date && club(g.team) === team)?.starter;
      return { date, reserved, confirmed: starter ? key(starter) === key(player.name) : null,
        fits: issue || !counts ? null : !reserved.includes(team) && reserved.length < counts.G };
    });
    return { days, fit: issue ? null : days.filter(d => d.fits).length,
      confirmed: days.filter(d => d.confirmed).length, unknown: days.filter(d => d.confirmed === null).length };
  }
  return { issue, hold: side(hold), pickup: side(pickup), slots: counts ? counts.G : null };
}
