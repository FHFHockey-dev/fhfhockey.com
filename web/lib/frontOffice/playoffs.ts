import { parseSlotCounts } from "lib/rosterAutopsy/manual";
import { canEligibilityOccupySlot, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { assignPlayersToActiveSlots } from "lib/rosterScheduleOptimizer/matching";
import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import type { DailyAssignment, OptimizerPlayer, PlayerAssignment } from "lib/rosterScheduleOptimizer/types";
import { isIsoDate } from "lib/rosterScheduleOptimizer/weeks";
import type { OfficeContext, OfficeInsight, OfficePeriod, OfficePlayer } from "./types";

export type ScheduleLock = { date: string; playerId: string; slotId: string | null };
export type OfficeScheduleResult = {
  scheduled: number | null; active: number | null; unused: number | null; starts: Record<string, number> | null;
  scheduledByPlayer: Record<string, number> | null; daily: readonly DailyAssignment[]; limitation: string | null;
};
export type PlayoffMove = { source: string; addId: string | null; dropId: string | null; effectiveDate: string; activateReserve?: boolean };
export type RoundComparison = { period: OfficePeriod; before: OfficeScheduleResult; after: OfficeScheduleResult };

const unavailable = (limitation: string): OfficeScheduleResult => ({
  scheduled: null, active: null, unused: null, starts: null, scheduledByPlayer: null, daily: [], limitation,
});
const available = (player: OfficePlayer) => player.status === "active" || player.status === "bench";
const teamKey = (team: string) => team.trim().toUpperCase();
const countIds = (players: readonly OfficePlayer[]): Record<string, number> =>
  Object.fromEntries(players.map(player => [player.id, 0]));

export function calculateSchedule(ctx: OfficeContext, players: OfficePlayer[], period: OfficePeriod,
  locks: readonly ScheduleLock[] = [], values?: ReadonlyMap<string, number>): OfficeScheduleResult {
  const schedule = ctx.schedule;
  if (!isIsoDate(period.start) || !isIsoDate(period.end) || period.end < period.start)
    return unavailable("Enter valid inclusive dates for this round.");
  if (!schedule || !isIsoDate(schedule.from) || !isIsoDate(schedule.through) || schedule.from > period.start || schedule.through < period.end)
    return unavailable("The entered schedule does not cover this entire round.");
  if (!ctx.own.reviewed) return unavailable("Review this roster before comparing its schedule.");
  if (new Set(players.map(p => p.id)).size !== players.length) return unavailable("Resolve duplicate roster identities.");
  const playable = players.filter(available);
  const covered = new Set(schedule.teams.map(teamKey));
  const missing = playable.filter(p => !p.team.trim() || !covered.has(teamKey(p.team)));
  if (missing.length) return unavailable(`Confirm full schedule coverage for ${missing.map(p => p.name).join(", ")}.`);

  const byTeam = new Map<string, OptimizerPlayer[]>();
  for (const player of playable) {
    const team = teamKey(player.team);
    if (!byTeam.has(team)) byTeam.set(team, []);
    byTeam.get(team)!.push({ id: player.id, name: player.name, teamAbbreviation: team,
      eligiblePositions: player.eligibility, value: values?.get(player.id) ?? 0 });
  }
  const scheduledByPlayer = countIds(players);
  const byDate = new Map<string, OptimizerPlayer[]>();
  const seen = new Set<string>();
  let scheduled = 0;
  for (const game of schedule.games) {
    if (game.date < period.start || game.date > period.end) continue;
    const team = teamKey(game.team);
    const roster = byTeam.get(team);
    if (!roster || seen.has(team + game.date)) continue;
    seen.add(team + game.date);
    if (!byDate.has(game.date)) byDate.set(game.date, []);
    byDate.get(game.date)!.push(...roster);
    scheduled += roster.length;
    for (const p of roster) scheduledByPlayer[p.id]++;
  }
  const scheduleOnly = (reason: string) => ({ ...unavailable(reason), scheduled, scheduledByPlayer });
  const counts = ctx.slotsReviewed && parseSlotCounts(ctx.slots);
  if (!counts) return scheduleOnly("Review valid starting slots to calculate active games.");
  if (ctx.league.lineupMode !== "daily") return scheduleOnly("Daily rules are required. Weekly or unknown lineup locks support schedule totals only.");
  if (ctx.league.capacity !== null && players.length > ctx.league.capacity) return scheduleOnly("The proposed roster exceeds total capacity. Select a drop.");
  const slots = expandActiveSlots(counts).activeSlots;
  const relevantLocks = locks.filter(lock => period.start <= lock.date && lock.date <= period.end);
  const dates = [...new Set([...byDate.keys(), ...relevantLocks.map(lock => lock.date)])].sort();
  const daily: DailyAssignment[] = [];
  const starts = countIds(players);
  let active = 0;
  for (const date of dates) {
    const scheduledPlayers = byDate.get(date) ?? [];
    const dayLocks = relevantLocks.filter(lock => lock.date === date);
    const lockedPlayers = new Set<string>();
    const lockedSlots = new Set<string>();
    const fixed: PlayerAssignment[] = [];
    const benched: string[] = [];
    for (const lock of dayLocks) {
      const member = playable.find(player => player.id === lock.playerId);
      if (!member || lockedPlayers.has(lock.playerId)) return scheduleOnly(`Review conflicting or missing lineup locks on ${date}.`);
      lockedPlayers.add(lock.playerId);
      const playing = scheduledPlayers.some(p => p.id === member.id);
      if (!lock.slotId) { if (playing) benched.push(member.id); continue; }
      const slot = slots.find(s => s.id === lock.slotId);
      if (!slot || lockedSlots.has(slot.id) || !canEligibilityOccupySlot(normalizeEligibility(member.eligibility), slot.type))
        return scheduleOnly(`Review the locked slot for ${member.name} on ${date}.`);
      lockedSlots.add(slot.id);
      if (playing) fixed.push({ playerId: member.id, playerName: member.name, slotId: slot.id, slotType: slot.type, value: 0 });
    }
    const matched = assignPlayersToActiveSlots(scheduledPlayers.filter(p => !lockedPlayers.has(p.id)), slots.filter(s => !lockedSlots.has(s.id)), date);
    const error = matched.diagnostics.find(issue => issue.severity === "error");
    if (error) return scheduleOnly(error.message);
    const assignments = [...fixed, ...matched.assignment.assignments];
    for (const row of assignments) starts[row.playerId]++;
    active += assignments.length;
    daily.push({ ...matched.assignment, scheduledPlayerIds: scheduledPlayers.map(p => p.id), assignments,
      benchedPlayerIds: [...benched, ...matched.assignment.benchedPlayerIds], scheduledGames: scheduledPlayers.length,
      startableGames: assignments.length, benchGames: scheduledPlayers.length - assignments.length });
  }
  const days = (Date.parse(period.end) - Date.parse(period.start)) / 86_400_000 + 1;
  return { scheduled, active, unused: days * slots.length - active, starts, scheduledByPlayer, daily, limitation: null };
}

export function playoffRoster(ctx: OfficeContext, move: PlayoffMove): OfficePlayer[] | string {
  if (!isIsoDate(move.effectiveDate)) return "Enter the first day the move takes effect.";
  if (move.dropId && !ctx.own.players.some(p => p.id === move.dropId)) return "Select an outgoing player from your roster.";
  if (move.source === "drop") {
    if (!move.dropId || move.addId !== null || move.activateReserve) return "Choose one outgoing player for a drop-only comparison.";
    return ctx.own.players.filter(p => p.id !== move.dropId);
  }
  const team = ctx.peers.find(peer => `peer:${peer.id}` === move.source);
  const pool = move.source === "wire" ? ctx.wire : team?.players;
  const candidate = pool?.find(p => p.id === move.addId);
  if (!candidate || ctx.own.players.some(p => p.id === move.addId)) return "Select a target outside your roster.";
  if (!move.dropId && move.source !== "wire") return "Choose the player you would give in this one-for-one trade.";
  if (!move.dropId && ctx.league.capacity === null) return "Confirm a vacancy with total roster capacity or select an outgoing player.";
  if (move.activateReserve && (available(candidate) || !ctx.slotsReviewed || !normalizeEligibility(candidate.eligibility).valid))
    return "Review the incoming reserve player’s league eligibility and starting slots before modeling activation.";
  const incoming = available(candidate) || move.activateReserve ? { ...candidate, status: "bench" as const } : candidate;
  const roster = [...ctx.own.players.filter(p => p.id !== move.dropId), incoming];
  if (ctx.league.capacity !== null && roster.length > ctx.league.capacity) return "A drop is required to fit the target under total roster capacity.";
  return roster;
}

function mergeResults(results: OfficeScheduleResult[]): OfficeScheduleResult {
  const sum = (field: "scheduled" | "active" | "unused") => results.every(r => r[field] !== null) ? results.reduce((n, r) => n + r[field]!, 0) : null;
  const addCounts = (field: "starts" | "scheduledByPlayer") => {
    if (results.some(r => r[field] === null)) return null;
    const counts: Record<string, number> = Object.create(null);
    for (const r of results) for (const [id, value] of Object.entries(r[field]!)) counts[id] = (counts[id] ?? 0) + value;
    return counts;
  };
  return { scheduled: sum("scheduled"), active: sum("active"), unused: sum("unused"), starts: addCounts("starts"), scheduledByPlayer: addCounts("scheduledByPlayer"),
    daily: results.flatMap(r => r.daily), limitation: results.find(r => r.limitation)?.limitation ?? null };
}

export function compareRound(ctx: OfficeContext, period: OfficePeriod, move?: PlayoffMove, locks: readonly ScheduleLock[] = []): RoundComparison {
  const before = calculateSchedule(ctx, ctx.own.players, period, locks);
  if (!move) return { period, before, after: before };
  const roster = playoffRoster(ctx, move);
  if (typeof roster === "string") return { period, before, after: unavailable(roster) };
  if (move.effectiveDate > period.end) return { period, before, after: before };
  if (move.effectiveDate <= period.start) return { period, before, after: calculateSchedule(ctx, roster, period, locks) };
  const prior = new Date(move.effectiveDate + "T12:00:00Z");
  prior.setUTCDate(prior.getUTCDate() - 1);
  const after = mergeResults([calculateSchedule(ctx, ctx.own.players, { ...period, end: prior.toISOString().slice(0, 10) }, locks),
    calculateSchedule(ctx, roster, { ...period, start: move.effectiveDate }, locks)]);
  return { period, before, after };
}

export function combinedRounds(rounds: RoundComparison[]): RoundComparison | null {
  const ordered = [...rounds].sort((a, b) => a.period.start.localeCompare(b.period.start));
  if (!ordered.length || ordered.some((row, i) => i > 0 && ordered[i - 1].period.end >= row.period.start)) return null;
  return { period: { id: "all", name: "All entered rounds", start: ordered[0].period.start, end: ordered[ordered.length - 1].period.end },
    before: mergeResults(ordered.map(r => r.before)), after: mergeResults(ordered.map(r => r.after)) };
}

export function playoffInsights(ctx: OfficeContext): OfficeInsight[] {
  const rounds = ctx.periods.map(period => compareRound(ctx, period));
  const crowded = rounds.filter(r => r.before.active !== null && r.before.scheduled! > r.before.active)
    .sort((a, b) => (b.before.scheduled! - b.before.active!) - (a.before.scheduled! - a.before.active!))[0];
  if (!crowded) return [];
  const { period, before } = crowded;
  return [{ id: "playoff-congestion", department: "playoffs", title: `Lineup congestion in ${period.name}`,
    detail: `${before.scheduled! - before.active!} of ${before.scheduled} scheduled player-games fall outside your starting lineup in the pre-lock scenario.`,
    priority: ctx.objective === "playoffs" ? "now" : "review", focus: { periodId: period.id } }];
}
