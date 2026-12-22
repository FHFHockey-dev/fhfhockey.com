// Synthetic weeks for the lineup-goal and Today tests: made-up players, one team each, every game priced in "GOALS".
import type * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { planningDayStart } from "./planningDates";
import type { GameForecast, PlanningPlayer, PlanningSnapshot } from "./planningTypes";
import { defaultWorkspace } from "./workspace";

const scope = { component: "fictional-goals", modelMode: "synthetic", codeVersion: "f1".repeat(32), configurationHash: "a".repeat(64), artifactHash: "b".repeat(64),
  targetKey: "GOALS", horizonGames: 1, conditioning: "synthetic-unconditional", participationLineage: "synthetic-only" };
export const policy: rsoPolicy.RsoUsePolicy = { version: "rso-target-use-v1", revision: "fictional-goals", revokedReviewIds: [], reviews: [{ id: "fictional-GOALS", binding: scope,
  reviewedAt: "2026-09-01T00:00:00Z", expiresAt: "2100-01-01T00:00:00Z", inputCutoffFrom: "2026-09-01T00:00:00Z", inputCutoffUntil: "2100-01-01T00:00:00Z",
  allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, prospectiveEvidenceRef: "fictional-evidence", ownerApprovalRef: "fictional-approval" }] };

export const WEEK = Array.from({ length: 7 }, (_, day) => `2026-${day < 6 ? "10" : "11"}-${String(day < 6 ? 26 + day : 1).padStart(2, "0")}`), AS_OF = "2026-10-26T14:00:00Z";
export type Row = { id: string; on: number[]; value: number; own?: boolean; keep?: boolean; goalie?: boolean; /** A goalie's start chance (1 when left out); null when unknown. */ chance?: number | null;
  reserve?: PlanningPlayer["reserveEligibility"]; clearsAt?: string; form?: number; /** Hour of his games, UTC. */ hour?: number; unprojected?: boolean; /** Skater positions; center when left out. */ positions?: string[] };
type Options = { asOf?: string; rules?: Partial<PlanningSnapshot["rules"]> };
export type Slots = { C: number; G: number } & Record<string, number>;
export function week(rows: Row[], slots: Slots, bench: number, adds: number, { asOf = AS_OF, rules = {} }: Options = {}): PlanningSnapshot {
  const base = defaultWorkspace(new Date(asOf)), context = { ...base.context, startDate: WEEK[0], endDate: WEEK[6], timeZone: "America/New_York", asOf };
  const games = rows.flatMap(row => row.on.map(day => ({ id: `${row.id}-${day}`, date: WEEK[day], startsAt: `${WEEK[day]}T${row.hour ?? 23}:00:00Z`, scheduleRevision: `s-${row.id}`, teamAbbreviation: row.id.toUpperCase(), opponent: "OPP", home: true, status: "scheduled" as const })));
  const players: PlanningPlayer[] = rows.map((row, index) => ({ id: row.id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r-${row.id}`, name: `Synthetic ${row.id}`, teamAbbreviation: row.id.toUpperCase(), eligiblePositions: row.positions ?? [row.goalie ? "G" : "C"],
    eligibilityVerified: true, playerClass: row.goalie ? "goalie" : "skater", availability: row.own ? "rostered" : row.clearsAt ? "waivers" : "free_agent", canDrop: true, ownership: 5, holdValue: null, reserveEligibility: row.reserve ?? [],
    ...(row.clearsAt ? { waiverClearsAt: row.clearsAt } : {}), ...(row.form === undefined ? {} : { recentTotals: { games: 10, stats: { GOALS: row.form * 10 } } }) }));
  const forecasts = rows.flatMap((row, index) => row.unprojected ? [] : row.on.map(day => { const game = games.find(item => item.id === `${row.id}-${day}`)!;
    return { playerId: row.id, gameId: game.id, stats: { GOALS: row.value }, conditioning: "unconditional", sourceKind: "detailed", sourceWatermark: "fixture-only", cutoffAt: "2026-10-25T12:00:00Z", issuedAt: "2026-10-25T12:00:00Z", expiresAt: game.startsAt,
      revisionId: `rev-${game.id}`, modelVersion: "fixture", producerCodeVersion: "f1".repeat(32), startProbability: row.goalie ? row.chance === undefined ? 1 : row.chance : null, confirmedStart: false, allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, limitations: [],
      rsoTargetBindings: { GOALS: { ...scope, cutoffAt: "2026-10-25T12:00:00Z" } }, issuedContext: { version: "forge-issued-context-v1", playerId: row.id, gameId: game.id, nhlPlayerId: index + 1, teamId: index + 1, seasonId: context.seasonId, scheduledAt: game.startsAt,
        scheduleRevision: game.scheduleRevision, rosterRevision: `r-${row.id}`, observedAt: "2026-10-25T12:00:00Z", scheduleSourceUpdatedAt: "2026-10-25T12:00:00Z", scheduleFetchedAt: "2026-10-25T12:00:00Z", identityUpdatedAt: "2026-10-25T12:00:00Z", membershipCreatedAt: ["2026-09-01T00:00:00Z"] } } as unknown as GameForecast; }));
  return { id: "goals", context, players, games, forecasts, roster: rows.filter(row => row.own).map(row => ({ playerId: row.id, position: "active" as const })), lockedAssignments: [], realized: {}, opponent: null,
    rules: { ...base.rules, lineupMode: "daily", rosterSlots: { ...slots, BN: bench }, acquisitionTiming: "same_day", acquisitionCost: 1, scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] },
      periods: [{ id: "week", start: planningDayStart(WEEK[0]), end: planningDayStart("2026-11-02"), remaining: adds, source: "provider" }], ...rules },
    evidence: { schedule: { source: "fixture", asOf, seasonId: context.seasonId, completeness: "complete", limitations: [] } } };
}
