import type { Scenario, YahooPlanningRead, YahooPlanningReview } from ".";
import type { YahooInput } from "./yahooDesk";
import { yahooPlanningFixture } from "./yahooPlanningRead.fixture";

export const fixtureLeagues = {
  "league-a": { name: "Harbor League", home: "North Stars", peer: "Lake Owls" },
  "league-b": { name: "Summit League", home: "Summit Ice", peer: "Valley Hawks" },
};
export type FixtureLeague = keyof typeof fixtureLeagues;
export const replayCases = {
  complete: "Complete matchup",
  partial: "Partial waiver scan",
  stale: "Stale roster",
  missing: "Missing projection",
  unmatched: "Unmatched roster ID",
  weekly: "Weekly lineup locks",
  locked: "Locked assignment",
  ratio: "Ratio scoring",
  raw: "Saved read alone",
};
export type ReplayCase = keyof typeof replayCases;

// These are fixture times, not Date.now(). A refresh does not re-date cached inputs.
const at = (minute: number) => new Date(Date.UTC(2026, 11, 12, 12, minute)).toISOString();
export const failedAttemptAt = (step: number) => at(step * 5 + 3);
export function replayFrame(id: FixtureLeague, variant: ReplayCase, step: number): YahooInput {
  const read: YahooPlanningRead = structuredClone(yahooPlanningFixture);
  const { snapshot } = read;
  const { context, evidence, players, rules } = snapshot;
  const minute = step * 5;
  const policy = { decisionAt: at(minute + 1), maxAgeMs: 3_600_000, marketMaxAgeMs: 0 };
  const names = fixtureLeagues[id];
  if (id === "league-b") {
    context.leagueId = id;
    context.teamId = "team-b";
    rules.scoring.weights.GOALS = 2;
  }
  context.asOf = at(minute);
  snapshot.id = "yahoo:" + context.teamId + ":" + context.asOf;
  if (variant === "raw") return { read, policy, names, variant };

  // Synthetic matchup variation. A third, higher-producing D blocks Defender
  // on the other roster. No lookup from a manual workspace or example offer.
  const player = (key: string) => players.find(p => p.id === key)!;
  players.push({ ...player("21"), id: "23", nhlId: 9000023, name: "Shield" });
  snapshot.opponent!.roster.push({ playerId: "23", position: "active" });
  player("34").name = "Quay";
  const changed = step >= 2;
  if (step) {
    evidence.roster.asOf = at(minute - 1);
    evidence.availability.asOf = at(minute - 2);
    player("34").availability = "free_agent";
  }
  if (changed) {
    snapshot.roster = snapshot.roster.map(p => p.playerId === "11" ? { ...p, playerId: "32" } : p);
    player("11").availability = "waivers";
    player("32").availability = "rostered";
  }

  if (variant === "partial") {
    read.capabilities.availability = false;
    evidence.availability.completeness = "partial";
    player("33").availability = "unknown";
    delete player("33").providerId;
  }
  if (variant === "stale") evidence.roster.asOf = at(-120);
  if (variant === "unmatched") {
    player("12").nhlId = null;
    player("12").identityGap = true;
  }
  if (variant === "weekly") rules.lineupMode = "weekly";
  if (variant === "locked") snapshot.lockedAssignments = [{ date: context.startDate, playerId: "12", slotId: null }];
  if (variant === "ratio") rules.scoring = { mode: "categories", weights: {}, categories: [
    { key: "GAA", direction: "lower", numerator: "GA", denominator: "TOI", multiplier: 60 },
  ] };
  // Do not reuse the original diagnostic text for modified provider rows.
  read.capabilities.diagnostics = [];
  read.capabilities.limitations = ["Synthetic rehearsal based on the saved planning read."];
  evidence.roster.limitations = [];
  const scope = { leagueId: id, seasonId: context.seasonId };
  const review: YahooPlanningReview = {
    ...scope, teamId: context.teamId, snapshotId: snapshot.id, teamCount: 2,
    confirmedSettingsAsOf: at(-30),
    opponent: { teamId: id + "-peer", asOf: at(minute - 2), roster: [
      { playerId: "21", position: "bench", eligiblePositions: ["D"] },
      { playerId: "22", position: "active", eligiblePositions: ["LW", "D"] },
      { playerId: "23", position: "active", eligiblePositions: ["D"] },
    ] },
    scan: variant === "partial" ? undefined : {
      asOf: step ? at(minute - 2) : at(-10),
      providerIds: ["453.p.131", changed ? "453.p.111" : "453.p.132", "453.p.133", "453.p.134"],
    },
  };
  // Independent dated, per-start projections, explicitly keyed to this scenario.
  const scenario: Scenario = { ...scope, from: "2026-12-14", through: "2026-12-15", asOf: at(-3),
    source: "Synthetic matchup projections", perStart: {
      "11": { G: 1, BLK: 0 }, "12": { G: 1, BLK: 1 }, "13": { G: 0, BLK: 6 },
      "21": { G: 1, BLK: 2 }, "22": { G: 0, BLK: 1 }, "23": { G: 0, BLK: 6 },
      "31": { G: 0, BLK: 2 }, "32": { G: 0, BLK: 1 }, "33": { G: 0, BLK: 2 }, "34": { G: 1, BLK: 2 },
    } };
  if (variant === "missing") delete scenario.perStart["21"];
  return { read, review, policy, scenario, names, variant };
}
