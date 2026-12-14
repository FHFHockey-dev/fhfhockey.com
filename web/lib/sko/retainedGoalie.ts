import { getTeamAttackingSide, OFFENSIVE_NET_X } from "../supabase/Upserts/nhlCoordinates";
import { vuduSaveGap } from "./gap";

type GoalieLine = {
  side: string; playerId: number; name: { default: string }; starter: boolean; toi: string;
  saves: number; shotsAgainst: number; goalsAgainst: number;
  shotExpectation?: ShotExpectations;
};
type Shot = {
  eventId: number; typeDescKey: string; periodType: string; situationCode: string;
  eventOwnerTeamId: number; goalieInNetId?: number; homeTeamDefendingSide?: string;
  xCoord?: number; yCoord?: number; shotType?: string | null;
};
export type RetainedGoalieGame = {
  gameId: number; gameDate: string; homeTeamId: number; awayTeamId: number;
  goalies: GoalieLine[]; events: Shot[] | null;
};
export type ShotExpectations = {
  gameId: number; goalieId: number; modelVersion: string; population: string;
  shots: { eventId: number; saveProbability: number }[];
};

// The retained projection includes every on-target play from both teams, including empty-net goals.
function guardedShots(game: RetainedGoalieGame, line: GoalieLine) {
  const shots: Shot[] = [];
  const emptyNetIds: number[] = [];
  if (game.events === null) return { shots, emptyNetIds, reason: "Missing retained play-by-play." };
  const opponent = line.side === "homeTeam" ? game.awayTeamId : game.homeTeamId;
  const seen = new Set<number>();
  for (const shot of game.events) {
    if (shot.periodType === "SO" || !["shot-on-goal", "goal"].includes(shot.typeDescKey)) continue;
    if (shot.eventOwnerTeamId !== opponent) continue;
    if (seen.has(shot.eventId) || !/^[01][0-6][0-6][01]$/.test(shot.situationCode)) {
      return { shots, emptyNetIds, reason: "Duplicate event ID or unknown net occupancy." };
    }
    seen.add(shot.eventId);
    const guarded = shot.situationCode[line.side === "homeTeam" ? 3 : 0] === "1";
    if (guarded !== (shot.goalieInNetId != null)) {
      return { shots, emptyNetIds, reason: "Goalie identity and net occupancy disagree." };
    }
    if (!guarded) emptyNetIds.push(shot.eventId);
    else if (shot.goalieInNetId === line.playerId) shots.push(shot);
  }
  const saves = shots.filter(s => s.typeDescKey === "shot-on-goal").length;
  const reconciled = shots.length === line.shotsAgainst && saves === line.saves && shots.length - saves === line.goalsAgainst;
  return { shots, emptyNetIds, reason: reconciled ? null : "Guarded shot, save or goal counts disagree with the box score." };
}

function matchExpectation(gameId: number, goalieId: number, shots: Shot[], input?: ShotExpectations) {
  const missing = "Missing per-event save probabilities for the same guarded, on-target shots.";
  if (!input) return { expectedSaves: null, reason: missing };
  if (input.gameId !== gameId || input.goalieId !== goalieId || !input.modelVersion.trim() ||
      input.population !== "guarded_on_target") {
    return { expectedSaves: null, reason: "Expectation game, goalie, model version or shot population does not match." };
  }
  const byId = new Map(input.shots.map(s => [s.eventId, s.saveProbability]));
  const probabilities = shots.map(s => byId.get(s.eventId));
  if (input.shots.length !== shots.length || byId.size !== shots.length ||
      !probabilities.every((p): p is number => p !== undefined && Number.isFinite(p) && p >= 0 && p <= 1)) {
    return { expectedSaves: null, reason: "Expected probabilities must cover every guarded event ID exactly once." };
  }
  return { expectedSaves: probabilities.reduce((sum, p) => sum + p, 0), reason: null };
}

export function observeRetainedGoalie(game: RetainedGoalieGame, line: GoalieLine, input = line.shotExpectation) {
  const { shots, emptyNetIds, reason } = guardedShots(game, line);
  const [minutes, seconds] = line.toi.split(":").map(Number);
  const toiSeconds = minutes * 60 + seconds;
  const role = line.starter ? "Starter" : toiSeconds > 0 ? "Relief" : "No appearance";
  const shootingSide = line.side === "homeTeam" ? "away" : "home";
  const locations = shots.map(shot => {
    const side = getTeamAttackingSide(shot.homeTeamDefendingSide, shootingSide);
    const netX = side === "left" ? -OFFENSIVE_NET_X : OFFENSIVE_NET_X;
    return side && Number.isFinite(shot.xCoord) && Number.isFinite(shot.yCoord)
      ? Math.hypot(shot.xCoord! - netX, shot.yCoord!) : null;
  });
  const shotTypes: Record<string, number> = {};
  if (!reason) {
    for (const shot of shots) {
      const type = shot.shotType ?? "unrecorded";
      shotTypes[type] = (shotTypes[type] ?? 0) + 1;
    }
  }
  const totalDistance = !reason && locations.length > 0 && locations.every((d): d is number => d !== null)
    ? locations.reduce((sum, d) => sum + d, 0) : null;
  const shotReason = reason ?? (shots.length ? null : "No guarded shots faced.");
  const { expectedSaves, reason: gapReason } = shotReason
    ? { expectedSaves: null, reason: shotReason }
    : matchExpectation(game.gameId, line.playerId, shots, input);
  const gap = vuduSaveGap({
    expectedShotPopulation: "on_net_shots", expectedSaveProb: expectedSaves === null ? null : expectedSaves / shots.length,
    recentShotsOnNet: line.shotsAgainst, recentSaves: line.saves,
  });
  return {
    gameId: game.gameId, date: game.gameDate, line, role, toiSeconds, shots, emptyNetIds, totalDistance, shotTypes,
    meanDistance: totalDistance === null ? null : totalDistance / shots.length,
    dangerReason: shotReason ?? (totalDistance === null ? "Missing shot coordinates or defending side." : null),
    observedRate: line.shotsAgainst > 0 ? line.saves / line.shotsAgainst : null,
    expectedSaves, gap, gapReason,
  };
}
