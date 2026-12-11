import { z } from "zod";
import { parseSlotCounts, SLOT_TYPES } from "lib/rosterAutopsy/manual";
import { normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { nextLocalMidnight, zonedMidnight } from "lib/rosterScheduleOptimizer/planningDates";
import type { PlanningData, PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";
import { defaultWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { calculateSchedule, playoffRoster, type ScheduleLock, type PlayoffMove } from "./playoffs";
import { officeDataSchema, officeTeamSchema, validDay } from "./workspace";
import type { OfficeContext, OfficePlayer } from "./types";

const slot = z.string().max(3);
const packet = z.object({
  version: z.literal(1), principal: z.string().max(200).nullable(), data: officeDataSchema, own: officeTeamSchema,
  slots: z.object({ C: slot, LW: slot, RW: slot, D: slot, G: slot, F: slot, W: slot, UTIL: slot }).strict(),
  slotsReviewed: z.boolean(), periodId: z.string().max(160),
  move: z.object({ source: z.string().max(170), addId: z.string().min(1).max(160).nullable(), activateReserve: z.boolean().optional(), dropId: z.string().max(160).nullable(),
    effectiveDate: z.string().refine(validDay) }).strict().nullable(),
}).strict();
export const rsoHandoffRoute = "/roster-schedule-optimizer?from=front-office";
export const rsoHandoffKey = (principal: string | null) => "fhfh:rso:front-office:v1:" + (principal === null ? "guest" : "user:" + encodeURIComponent(principal));
const cleanPlayer = ({ id, name, team, eligibility, status }: OfficePlayer): OfficePlayer => ({ id, name, team, eligibility, status });

export type ReceivedScenario = { context: OfficeContext; move: PlayoffMove | null; periodId: string; proposed: OfficePlayer[] };

export function parseRsoHandoff(raw: string, principal: string | null): ReceivedScenario | null {
  try {
    if (raw.length > 2_000_000) return null;
    const result = packet.safeParse(JSON.parse(raw));
    if (!result.success || result.data.principal !== principal) return null;
    const { data, own, slots, slotsReviewed, move, periodId } = result.data;
    if (own.id !== "own" || new Set(own.players.map(p => p.id)).size !== own.players.length ||
      (slotsReviewed && !parseSlotCounts(slots)) || !data.periods.some(p => p.id === periodId)) return null;
    const ownIds = new Set(own.players.map(p => p.id));
    if ([...data.wire, ...data.peers.flatMap(p => p.players)].some(p => ownIds.has(p.id))) return null;
    const context = { ...data, principalId: principal, own, slots, slotsReviewed };
    const proposed = move ? playoffRoster(context, move) : own.players;
    return typeof proposed === "string" ? null : { context, move, periodId, proposed };
  } catch { return null; }
}

export function saveRsoHandoff(store: Pick<Storage, "setItem">, ctx: OfficeContext, periodId: string, move: PlayoffMove | null) {
  const peer = ctx.peers.find(p => move?.source === "peer:" + p.id);
  const traded = peer?.players.find(p => p.id === move?.addId);
  const players = [...ctx.own.players, ...ctx.wire, ...(traded ? [traded] : [])];
  const teams = new Set(players.map(p => p.team.trim().toUpperCase()));
  const schedule = ctx.schedule && { ...ctx.schedule, teams: ctx.schedule.teams.filter(team => teams.has(team.trim().toUpperCase())),
    games: ctx.schedule.games.filter(game => teams.has(game.team.trim().toUpperCase())) };
  const data = { league: ctx.league, objective: ctx.objective, rosterAsOf: ctx.rosterAsOf, periods: ctx.periods,
    evidence: Object.fromEntries(players.filter(p => ctx.evidence[p.id]).map(p => [p.id, ctx.evidence[p.id]])),
    schedule: schedule?.teams.length ? schedule : null, wire: ctx.wire.map(cleanPlayer), wireAsOf: ctx.wireAsOf, wireComplete: ctx.wireComplete,
    peers: peer && traded ? [{ ...peer, players: [cleanPlayer(traded)], reviewed: false }] : [] };
  const raw = JSON.stringify({ version: 1, principal: ctx.principalId, data, own: { ...ctx.own, players: ctx.own.players.map(cleanPlayer) },
    slots: Object.fromEntries(SLOT_TYPES.map(type => [type, ctx.slots[type]])), slotsReviewed: ctx.slotsReviewed, periodId, move });
  if (!parseRsoHandoff(raw, ctx.principalId)) throw new Error("Review the selected roster, transaction and round before opening RSO.");
  store.setItem(rsoHandoffKey(ctx.principalId), raw);
}

/** Native RSO models the selected move as a conditional acquisition. Approval, actual puck times,
 * verified adds remaining and game-level player forecasts are absent from the manual input. */
export function nativeRsoScenario(packet: ReceivedScenario, periodId: string, locks: ScheduleLock[] = []): { workspace: PlanningWorkspace; data: PlanningData } | string {
  const { context: ctx, move } = packet;
  const period = ctx.periods.find(p => p.id === periodId);
  if (!period || !ctx.schedule) return "A covered playoff round is required for the full planner.";
  const incoming = packet.proposed.find(p => p.id === move?.addId);
  if (incoming && incoming.status !== "active" && incoming.status !== "bench")
    return "This plan keeps the incoming player on reserve. Native RSO cannot simulate a direct-to-reserve acquisition.";
  const baseline = calculateSchedule(ctx, ctx.own.players, period);
  const proposed = calculateSchedule(ctx, packet.proposed, period);
  if (baseline.limitation || proposed.limitation) return baseline.limitation ?? proposed.limitation!;
  if ((Date.parse(period.end) - Date.parse(period.start)) / 86400000 >= 367) return "Select a round of 367 days or fewer for the native planner.";
  const zone = ctx.league.timeZone, first = zonedMidnight(period.start, zone);
  const beforeRound = new Date(Date.parse(first) - 1);
  const workspace = defaultWorkspace(beforeRound);
  const seasonYear = Number(period.start.slice(0, 4)) - (Number(period.start.slice(5, 7)) < 8 ? 1 : 0);
  workspace.context = { ...workspace.context, seasonId: seasonYear * 10000 + seasonYear + 1, leagueId: ctx.league.name || "Front Office", teamId: ctx.own.name,
    startDate: period.start, endDate: period.end, timeZone: zone, asOf: beforeRound.toISOString() };
  const counts = parseSlotCounts(ctx.slots)!;
  const reserves = ctx.own.players.filter(p => p.status !== "active" && p.status !== "bench");
  const total = ctx.league.capacity ?? Math.max(ctx.own.players.length, packet.proposed.length);
  const proposedActive = packet.proposed.filter(p => p.status === "active" || p.status === "bench").length;
  if (reserves.length && proposedActive > total - reserves.length) return "This move needs a reserve spot converted into an active roster spot. Enter that split in your regular RSO workspace before planning the transaction.";
  workspace.rules = { ...workspace.rules, rosterSlots: { ...counts, BN: Math.max(0, total - reserves.length - Object.values(counts).reduce((n, v) => n + v, 0)),
    ...Object.fromEntries(["IR", "IR+", "NA"].map(status => [status, reserves.filter(p => p.status === status).length])) },
    acquisitionTiming: "same_day", acquisitionCost: null,
    periods: [{ id: period.name, start: beforeRound.toISOString(), end: nextLocalMidnight(period.end, zone), source: "unknown", remaining: null }],
    scoring: { mode: ctx.league.scoring === "categories" ? "categories" : "points",
      weights: ctx.league.scoring === "points" ? Object.fromEntries(ctx.league.metrics.map(m => [m.key, m.weight])) : {},
      categories: ctx.league.scoring === "categories" ? ctx.league.metrics.map(m => ({ key: m.key, direction: m.direction })) : [] } };
  workspace.roster = ctx.own.players.map(p => ({ playerId: p.id, position: p.status }));
  const ownIds = new Set(ctx.own.players.map(p => p.id));
  const covered = new Set(ctx.schedule.teams.map(t => t.trim().toUpperCase()));
  const pool = [...ctx.own.players, ...packet.proposed, ...ctx.wire.filter(p => (p.status === "active" || p.status === "bench") && covered.has(p.team.trim().toUpperCase()))];
  workspace.manualPlayers = [...new Map(pool.map(p => [p.id, p])).values()].map(p => {
    const eligibility = normalizeEligibility(p.eligibility);
    return { id: p.id, nhlId: null, name: p.name, teamAbbreviation: p.team.trim().toUpperCase(), eligiblePositions: [...eligibility.positions],
      eligibilityVerified: eligibility.valid, playerClass: eligibility.playerClass ?? "skater",
      availability: ownIds.has(p.id) ? "rostered" : "manager_available", ownership: null, holdValue: null, canDrop: true,
      reserveEligibility: p.status === "IR" || p.status === "IR+" || p.status === "NA" ? [p.status] : [] };
  });
  workspace.lockedAssignments = locks.map(l => ({ ...l, source: "manager" }));
  workspace.intent.objective = "agp";
  workspace.intent.protectedPlayerIds = ctx.own.players.filter(p => p.id !== move?.dropId).map(p => p.id);
  if (move && move.effectiveDate <= period.end) {
    // The native date-only engine admits the whole day only when ownership precedes its local midnight.
    const midnight = zonedMidnight(move.effectiveDate < period.start ? period.start : move.effectiveDate, zone);
    const at = new Date(Date.parse(midnight) - 1).toISOString();
    const step = { id: "front-office-move", at, effectiveAt: at, conditional: true, dependsOn: [] };
    if (move.source === "drop" && move.dropId) {
      workspace.intent.steps = [{ ...step, type: "drop", playerId: move.dropId }];
    } else if (move.addId) {
      workspace.intent.steps = [{ ...step, type: "add", playerId: move.addId, ...(move.dropId ? { dropPlayerId: move.dropId } : {}) }];
    }
  }
  const games = ctx.schedule.games.filter(g => g.date >= period.start && g.date <= period.end).map(g => ({
    id: "manual:" + g.date + ":" + g.team, teamAbbreviation: g.team.trim().toUpperCase(), opponent: "Unknown", date: g.date,
    startsAt: null, status: "scheduled" as const, home: false }));
  const data: PlanningData = { games, players: workspace.manualPlayers, forecasts: [],
    evidence: { schedule: { source: "Front Office date-only schedule, entered " + ctx.schedule.asOf, asOf: null, completeness: "complete",
      seasonId: workspace.context.seasonId, limitations: ["Opponent, home/away and exact game time are unavailable."] } } };
  return { workspace, data };
}
