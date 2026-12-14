import { z } from "zod";
import { MAX_STARTING_SLOTS, parseSlotCounts } from "lib/rosterAutopsy/manual";
import { normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import type { ActiveSlotInstance } from "lib/rosterScheduleOptimizer/types";
import type {
  LeagueRules, PlanningGame, PlanningPlayer, PlanningSnapshot, RosterEntry, SourceEvidence,
} from "lib/rosterScheduleOptimizer/planningTypes";
import { canonicalMetric, ratioMetric } from "../production";
import type { OfficeContext, OfficeLeague, OfficePlayer } from "../types";

export type Scope = { leagueId: string; seasonId: number };
type Receipt = Pick<SourceEvidence, "asOf" | "completeness" | "source" | "seasonId">;
type Team = { id: string; name: string; players: OfficePlayer[]; evidence: Receipt };
type WireEntry = { player: OfficePlayer; availability: "available" | "claim" | "unknown" };

export type League = Scope & {
  source: "manual" | "yahoo";
  asOf: string;
  teamId: string;
  teams: Team[];
  rules: OfficeLeague;
  rulesEvidence: Receipt;
  slots: readonly ActiveSlotInstance[];
  schedule: { from: string; through: string; teams: string[]; games: { date: string; team: string }[]; evidence: Receipt };
  wire: WireEntry[];
  wireEvidence: Receipt;
};

export type ManualSnapshot = Scope & {
  asOf: string;
  office: OfficeContext;
  // A shortlist entry alone does not establish immediate availability.
  availability: Record<string, WireEntry["availability"]>;
};

type YahooPlayer = Pick<PlanningPlayer, "id" | "name" | "teamAbbreviation" | "eligiblePositions" |
  "eligibilityVerified" | "identityGap" | "playerClass" | "availability" | "ownership">;
type YahooTeam = { teamKey: string; name: string; roster: RosterEntry[]; evidence: Receipt };

/** Sanitized RSO read shape plus explicit coverage that the current owned-team response cannot establish. */
export type YahooSnapshot = {
  snapshot: Pick<PlanningSnapshot, "context" | "roster" | "lockedAssignments"> & {
    players: YahooPlayer[];
    rules: Pick<LeagueRules, "lineupMode" | "rosterSlots" | "scoring" | "unsupported">;
    games: Pick<PlanningGame, "teamAbbreviation" | "date" | "status">[];
    evidence: Record<"roster" | "availability" | "schedule" | "rules", Receipt>;
  };
  leagueName: string;
  teamName: string;
  teamCount: number | null;
  peers: YahooTeam[];
  scheduleTeams: string[];
  // IDs from the scoped scan, not every unowned player in the NHL catalog.
  wireIds: string[];
  scannedPlayers: number | null;
};

const timestamp = z.string().datetime({ offset: true });
export function instant(value: string | null) {
  return value && timestamp.safeParse(value).success ? Date.parse(value) : NaN;
}

export function leagueDay(at: string, timeZone: string) {
  if (!Number.isFinite(instant(at)) || !timeZone) return null;
  try {
    return new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
  } catch { return null; }
}

const sorted = <T extends { id: string }>(rows: T[]) => rows.sort((a, b) => a.id.localeCompare(b.id));
const teamCode = (team: string) => team.trim().toUpperCase();
const partial = (e: Receipt): Receipt => ({ ...e, completeness: "partial" });

function canonicalPlayer(player: OfficePlayer): OfficePlayer {
  const positions = normalizeEligibility(player.eligibility);
  return { id: player.id, name: player.name.trim(), team: teamCode(player.team), status: player.status,
    eligibility: positions.valid ? positions.positions.join("/") : "" };
}

function normalize(input: Omit<League, "slots">, counts: Record<string, number>): League {
  const metrics = input.rules.metrics
    .filter(m => input.rules.scoring !== "points" || m.weight !== 0)
    .map(m => ({ ...m, key: canonicalMetric(m.key) ?? "" }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const safeCounts = Object.values(counts).every(n => Number.isSafeInteger(n) && n >= 0 && n <= 100);
  const slots = expandActiveSlots(safeCounts ? counts : {});
  const invalidRules = !slots.activeSlots.length || slots.activeSlots.length > MAX_STARTING_SLOTS || slots.diagnostics.length
    || !metrics.length || metrics.some(m => !m.key || ratioMetric(m.key) || !Number.isFinite(m.weight))
    || new Set(metrics.map(m => m.key)).size !== metrics.length
    || input.rules.scoring === "unknown" || input.rules.lineupMode !== "daily";
  return {
    ...input, rules: { ...input.rules, metrics }, slots: slots.activeSlots,
    rulesEvidence: invalidRules ? partial(input.rulesEvidence) : input.rulesEvidence,
    teams: sorted(input.teams.map(t => {
      const regular = t.players.filter(p => p.status === "active" || p.status === "bench").length;
      const exceedsSlots = input.source === "yahoo" && (regular > slots.activeSlots.length + slots.benchCapacity
        || t.players.length - regular > slots.inactiveCapacity);
      return { ...t, players: sorted(t.players.map(canonicalPlayer)), evidence: exceedsSlots ? partial(t.evidence) : t.evidence };
    })),
    wire: input.wire.map(w => ({ ...w, player: canonicalPlayer(w.player) }))
      .sort((a, b) => a.player.id.localeCompare(b.player.id)),
    schedule: { ...input.schedule, teams: input.schedule.teams.map(teamCode).sort(),
      games: input.schedule.games.map(g => ({ date: g.date, team: teamCode(g.team) }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.team.localeCompare(b.team)) },
  };
}

/** The supplied time is the manager's review, not the time a saved workspace was reopened. */
export function normalizeManualLeague({ office, asOf, seasonId, leagueId, availability }: ManualSnapshot): League {
  const day = leagueDay(asOf, office.league.timeZone);
  const receipt = (ok: boolean): Receipt => ({ source: "manual", asOf, seasonId, completeness: ok ? "complete" : "partial" });
  const schedule = office.schedule;
  const wireIds = new Set(office.wire.map(p => p.id));
  return normalize({
    source: "manual", asOf, leagueId, seasonId, teamId: office.own.id, rules: office.league,
    rulesEvidence: receipt(office.slotsReviewed),
    teams: [office.own, ...office.peers].map(({ id, name, players, reviewed, asOf: date }) =>
      ({ id, name, players, evidence: receipt(reviewed && date === day) })),
    schedule: { from: schedule?.from ?? "", through: schedule?.through ?? "", teams: schedule?.teams ?? [],
      games: schedule?.games ?? [], evidence: receipt(schedule?.asOf === day) },
    wire: office.wire.map(player => ({ player, availability: availability[player.id] ?? "unknown" })),
    wireEvidence: receipt(office.wireComplete && office.wireAsOf === day && Object.keys(availability).every(id => wireIds.has(id))),
  }, parseSlotCounts(office.slots) ?? {});
}

export function normalizeYahooLeague(input: YahooSnapshot): League {
  const { context, rules, players, roster, evidence, games, lockedAssignments } = input.snapshot;
  const catalog = new Map(players.map(p => [p.id, p]));
  const idsUnique = catalog.size === players.length;
  const player = (id: string, status: OfficePlayer["status"]): OfficePlayer => {
    const p = catalog.get(id);
    const eligible = normalizeEligibility(p?.eligiblePositions ?? []);
    return { id, status, name: p?.name ?? "", team: p?.teamAbbreviation ?? "",
      eligibility: p?.eligibilityVerified && !p.identityGap && eligible.valid && eligible.playerClass === p.playerClass
        ? eligible.positions.join("/") : "" };
  };
  const teams = [{ teamKey: context.teamId, name: input.teamName, roster, evidence: evidence.roster }, ...input.peers];
  const scoring = rules.scoring;
  const metrics = scoring.mode === "points"
    ? Object.entries(scoring.weights).map(([key, weight]) => ({ key, weight, direction: "higher" as const }))
    : scoring.categories.map(({ key, direction }) => ({ key, weight: 1, direction }));
  const capacity = Object.values(rules.rosterSlots).reduce((n, count) => n + count, 0);
  const supported = context.provider === "yahoo" && idsUnique && !rules.unsupported.length && !lockedAssignments.length
    && (scoring.mode !== "categories" || scoring.categories.every(c => !c.numerator && !c.denominator
      && (c.multiplier === undefined || c.multiplier === 1)));
  const wireEvidence = { ...evidence.availability };
  if (wireEvidence.completeness === "complete" && input.scannedPlayers !== input.wireIds.length) {
    wireEvidence.completeness = input.scannedPlayers === null ? "unknown" : "partial";
  }
  return normalize({
    source: "yahoo", leagueId: context.leagueId, seasonId: context.seasonId, teamId: context.teamId, asOf: context.asOf,
    rules: { name: input.leagueName, teamName: input.teamName, teamCount: input.teamCount, capacity, timeZone: context.timeZone,
      lineupMode: rules.lineupMode === "daily" ? "daily" : "unknown", scoring: scoring.mode, metrics },
    rulesEvidence: supported ? evidence.rules : partial(evidence.rules),
    teams: teams.map(t => ({ id: t.teamKey, name: t.name, players: t.roster.map(r => player(r.playerId, r.position)),
      evidence: t.roster.every(r => catalog.get(r.playerId)?.availability === "rostered") ? t.evidence : partial(t.evidence) })),
    schedule: { from: context.startDate, through: context.endDate, teams: input.scheduleTeams,
      games: games.filter(g => g.status === "scheduled").map(g => ({ team: g.teamAbbreviation, date: g.date })),
      evidence: games.some(g => g.status === "live" || g.status === "final") ? partial(evidence.schedule) : evidence.schedule },
    wire: input.wireIds.map(id => {
      const status = catalog.get(id)?.availability;
      return { player: player(id, "bench"), availability: status === "free_agent" ? "available" : status === "waivers" ? "claim" : "unknown" };
    }),
    wireEvidence,
  }, rules.rosterSlots);
}
