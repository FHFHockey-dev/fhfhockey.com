import { normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import type { Observation } from "lib/tradeValue/contracts";
import { selectObservationEvidence } from "lib/tradeValue/observationEvidence";
import type { OfficePlayer } from "../types";
import { validDay } from "../workspace";
import { instant, leagueDay, type League } from "./league";
import { playable, unavailable, type Scenario } from "./lineup";

export type EvidencePolicy = {
  decisionAt: string;
  maxAgeMs: number;
  marketMaxAgeMs: number;
};
export type MarketInput = { gameKey: string; sample: Observation["sample"]; records: readonly Observation[] };

function fresh(date: string | null, at: string, age: number) {
  const elapsed = instant(at) - instant(date);
  return Number.isFinite(age) && age >= 0 && elapsed >= 0 && elapsed <= age;
}

export function covered(receipt: League["rulesEvidence"], league: League, policy: EvidencePolicy) {
  return receipt.completeness === "complete" && receipt.source.trim() && receipt.seasonId === league.seasonId
    && instant(receipt.asOf) <= instant(league.asOf) && fresh(receipt.asOf, policy.decisionAt, policy.maxAgeMs);
}

function uniquePlayers(players: OfficePlayer[]) {
  const ids = new Set<string>(), names = new Set<string>();
  for (const { id, name, team } of players) {
    // Use the same conservative identity check as manual entry for different IDs on one NHL team.
    const key = JSON.stringify([name.normalize("NFKC").trim().toLowerCase(), team]);
    if (!id.trim() || id.trim() !== id || !name || !team || ids.has(id) || names.has(key)) return false;
    ids.add(id);
    names.add(key);
  }
  return true;
}

function completeTeam(team: League["teams"][number], league: League, policy: EvidencePolicy) {
  const capacity = league.rules.capacity;
  return team.id.trim() && covered(team.evidence, league, policy) && team.players.length > 0
    && (capacity === null || (Number.isSafeInteger(capacity) && team.players.length <= capacity))
    && team.players.every(p => !playable(p) || normalizeEligibility(p.eligibility).valid);
}

/** Both participants are required. A missing third team affects the wire independently. */
export function comparisonIssue(league: League, participants: League["teams"], scenario: Scenario, policy: EvidencePolicy) {
  const { schedule, rules } = league;
  const today = leagueDay(policy.decisionAt, rules.timeZone);
  if (!league.leagueId.trim() || !Number.isSafeInteger(league.seasonId) || league.seasonId <= 0
    || !fresh(league.asOf, policy.decisionAt, policy.maxAgeMs)) return "invalid_or_stale_snapshot";
  if (!covered(league.rulesEvidence, league, policy)) return "unverified_or_stale_rules";
  if (participants.length !== 2 || participants[0].id === participants[1].id
    || !participants.every(team => completeTeam(team, league, policy))
    || !uniquePlayers(participants.flatMap(team => team.players))) return "unverified_or_stale_rosters";
  const owned = new Set(participants.flatMap(t => t.players.map(p => p.id)));
  if (league.teams.some(t => !participants.includes(t) && t.players.some(p => owned.has(p.id)))) {
    return "conflicting_roster_ownership";
  }
  if (!today || !validDay(schedule.from) || !validDay(schedule.through)
    || schedule.from <= today || schedule.through < schedule.from || !covered(schedule.evidence, league, policy)
    || schedule.games.some(g => !validDay(g.date) || g.date < schedule.from || g.date > schedule.through
      || !g.team || !schedule.teams.includes(g.team))
    || new Set(schedule.games.map(g => g.date + "/" + g.team)).size !== schedule.games.length
    || participants.some(t => t.players.some(p => playable(p) && !schedule.teams.includes(p.team)))) {
    return "unverified_or_stale_schedule";
  }
  if (!scenario.source.trim() || !fresh(scenario.asOf, policy.decisionAt, policy.maxAgeMs)
    || scenario.leagueId !== league.leagueId || scenario.seasonId !== league.seasonId
    || scenario.from !== schedule.from || scenario.through !== schedule.through) return "unmatched_or_stale_scenario";
  return null;
}

export function wireIssue(league: League, policy: EvidencePolicy) {
  const { teams, wire } = league;
  if (league.rules.teamCount !== teams.length || new Set(teams.map(t => t.id)).size !== teams.length
    || !teams.every(t => completeTeam(t, league, policy))) return "incomplete_league_rosters";
  if (!covered(league.wireEvidence, league, policy)) return "incomplete_or_stale_wire";
  if (!uniquePlayers([...teams.flatMap(t => t.players), ...wire.map(w => w.player)])) return "conflicting_wire_or_roster_identity";
  if (wire.some(w => w.availability === "unknown" || (w.availability === "available"
    && (!playable(w.player) || !normalizeEligibility(w.player.eligibility).valid)))) return "unknown_availability_or_eligibility";
  return null;
}

/** Exact, dated, one-for-one sightings only. Preserve provenance and distinguish sightings from events. */
export function marketEvidence(input: MarketInput | undefined, policy: EvidencePolicy, seasonId: number, give: string, take: string) {
  if (!input || !give.trim() || !take.trim() || give === take) return unavailable("no_matched_market_evidence");
  const selected = selectObservationEvidence(input.records, { asOf: policy.decisionAt, sample: input.sample });
  if (selected.status === "unavailable") return selected;
  const records = selected.value.records.filter(row => {
    if (row.scope.gameKey !== input.gameKey || row.scope.seasonId !== String(seasonId) || row.sides.length !== 2
      || !fresh(row.tradedAt, policy.decisionAt, policy.marketMaxAgeMs)
      || !fresh(row.observedAt, policy.decisionAt, policy.marketMaxAgeMs)) return false;
    const identities = row.sides.map(({ assets }) => {
      const asset = assets[0];
      if (assets.length !== 1 || asset.kind !== "player" || asset.identity.status !== "available") return null;
      const id = asset.identity.value;
      return id.scope.gameKey === row.scope.gameKey && id.scope.seasonId === row.scope.seasonId && id.receipt.trim()
        && Number.isSafeInteger(id.nhlPlayerId) && id.nhlPlayerId > 0 ? id : null;
    });
    const [a, b] = identities;
    return a && b && a.nhlPlayerId !== b.nhlPlayerId && (
      (a.fhfhPlayerId === give && b.fhfhPlayerId === take) || (a.fhfhPlayerId === take && b.fhfhPlayerId === give));
  });
  if (!records.length) return unavailable("no_matched_market_evidence");
  return selectObservationEvidence(records, { asOf: policy.decisionAt, sample: input.sample });
}
