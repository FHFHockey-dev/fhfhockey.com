import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { GoalieGameBoard } from "components/GameGrid/utils/goalieGameView";
import { readGoalieCandidatesContract } from "./goalieCandidates";
import { loadExternalInputProof } from "../externalInputProof";
import { excludeOffReleaseRuns, restrictRunsToHorizon } from "../releasedRunFence";
import { timestampMicros } from "../evidenceTime";
import { loadDailyBoardEvidence, type DailyBoardEvidence } from "../dailyBoardEvidence";
import { FORGE_BRIDGE_OPTIONAL_READ_MS, forgeEditionStates, forgeNewerRuns, goalieStartChances, readForgeFailedRuns } from "lib/rosterScheduleData/forgeDailyBridge";
import { abortableReads, withinDeadline } from "lib/rosterScheduleData/planningInputs";
import type { ForecastEditionState } from "lib/rosterScheduleOptimizer/planningTypes";

const id = z.number().int().positive(), time = z.string().datetime({ offset: true });
const contractSchema = z.object({
  population: z.literal("candidate_goalie_game"), game_id: id, team_id: id,
  issuance: z.object({ run_id: z.string().uuid(), as_of_date: z.string(), issued_at: time, information_cutoff_at: time.nullable() }),
  rows: z.array(z.object({ goalie_id: id, rank: id, start_probability: z.number(), start_probability_status: z.enum(["override", "confirmed_evidence", "uncalibrated_model"]),
    confirmation_evidence_ids: z.array(z.string().min(1)).max(100) })).min(1).max(100),
});
export type GridScheduledGame = { id: number; seasonId: number; date: string; startTime: string; homeTeamId: number; awayTeamId: number };
export type GridGoalieRow = { run_id: string; as_of_date: string; game_id: number; team_id: number; opponent_team_id: number; goalie_id: number; uncertainty: unknown };

/** Accepted late goalie news, and each named goalie's one current team (absent when he has none or several). */
export type GridGoalieNews = { evidence: DailyBoardEvidence; teamByGoalie: Map<number, number> };

/** Identity only: model numbers are deliberately not promoted into qualified probabilities. FORGE's stored selection stands
 * unless accepted news, by Rosters & Schedule's rule, names a goalie or rules that one out; then the likeliest left is named. */
export function goalieBoardsFromRows(rows: readonly GridGoalieRow[], games: readonly GridScheduledGame[], names: ReadonlyMap<number, string>, observedAt: string,
  news: GridGoalieNews | null = null): GoalieGameBoard[] {
  const now = timestampMicros(observedAt), boards: GoalieGameBoard[] = [];
  if (now === null) return boards;
  for (const row of rows) {
    // Duplicate stored selections are ambiguous, never last-row-wins.
    if (rows.filter(other => other.game_id === row.game_id && other.team_id === row.team_id).length !== 1) continue;
    const game = games.find(g => g.id === row.game_id);
    if (!game || ![game.homeTeamId, game.awayTeamId].includes(row.team_id)
      || row.opponent_team_id !== (row.team_id === game.homeTeamId ? game.awayTeamId : game.homeTeamId)) continue;
    const parsed = contractSchema.safeParse(readGoalieCandidatesContract(row.uncertainty));
    if (!parsed.success) continue;
    const contract = parsed.data, issuance = contract.issuance;
    const issued = timestampMicros(issuance.issued_at), start = timestampMicros(game.startTime);
    const cutoff = issuance.information_cutoff_at === null ? null : timestampMicros(issuance.information_cutoff_at);
    if (contract.game_id !== game.id || contract.team_id !== row.team_id || issuance.run_id !== row.run_id
      || issuance.as_of_date !== row.as_of_date || row.as_of_date !== game.date || issued === null || start === null
      || issued > now || issued >= start || start <= now
      || issuance.information_cutoff_at !== null && (cutoff === null || cutoff > issued)) continue;
    const rostered = [...news?.teamByGoalie ?? []].filter(([, teamId]) => teamId === row.team_id).map(([goalieId]) => goalieId);
    const { probability, outcome, signal } = goalieStartChances(contract.rows, rostered, news?.evidence, game.id, row.team_id);
    const applied = outcome === "disputed" || outcome === null ? null : signal;
    // Named by news: he starts, or is likeliest to, whatever FORGE's own evidence said when it ran.
    const named = applied && outcome !== "ruledOut" ? applied : null;
    const candidates = contract.rows.filter(c => !applied || c.goalie_id !== named?.playerId && probability.get(c.goalie_id)! > 0);
    const pick = named ? named.playerId : (candidates.find(c => c.goalie_id === row.goalie_id)
      ?? (applied ? [...candidates].sort((a, b) => b.start_probability - a.start_probability)[0] : undefined))?.goalie_id;
    const confirmations = named ? [] : candidates.filter(c => c.start_probability_status === "confirmed_evidence" && c.confirmation_evidence_ids.length > 0);
    const conflict = confirmations.length > 1 || confirmations.length === 1 && confirmations[0].goalie_id !== pick;
    const revision = `${row.run_id}:${game.id}:${row.team_id}:${issuance.issued_at}${applied ? `:${applied.evidenceId}` : ""}`;
    const newsName = named && names.get(named.playerId)?.trim();
    boards.push({ gameId: game.id, seasonId: game.seasonId, teamId: row.team_id, opponentId: row.opponent_team_id,
      startsAt: game.startTime, selectionRevision: revision,
      selectedPlayerId: pick !== undefined && names.has(pick) && !conflict ? pick : null,
      // This producer declares probability mass, not a complete eligible roster.
      candidateCoverage: "unknown",
      candidates: [...named && newsName ? [{ playerId: named.playerId, name: newsName, surname: newsName.split(/\s+/).at(-1)!,
        status: named.confirmed ? "confirmed" as const : "projected" as const,
        source: { source: "Accepted goalie news", artifactId: named.evidenceId, revision, basis: "starter_observation" as const,
          observedAt: timestampMicros(named.publishedAt)! <= timestampMicros(named.receivedAt)! ? named.publishedAt : named.receivedAt,
          availableAt: named.receivedAt, cutoffAt: named.receivedAt, issuedAt: named.receivedAt, expiresAt: game.startTime,
          freshnessBasis: "Accepted goalie news applied on top of FORGE's forecast; the same rule Rosters & Schedule uses. Not a calibrated probability." },
        start: null, winIfStarting: null }] : [], ...candidates.flatMap(candidate => {
        const name = names.get(candidate.goalie_id)?.trim();
        if (!name) return [];
        return [{ playerId: candidate.goalie_id, name, surname: name.split(/\s+/).at(-1)!,
          status: conflict ? "conflicting" as const : !named && candidate.start_probability_status === "confirmed_evidence"
            && candidate.confirmation_evidence_ids.length > 0 && issuance.information_cutoff_at !== null ? "confirmed" as const : "projected" as const,
          source: { source: "FORGE per-candidate selection (as issued)", artifactId: row.run_id, revision,
            basis: "model_issuance" as const, observedAt: null, availableAt: null,
            cutoffAt: issuance.information_cutoff_at, issuedAt: issuance.issued_at, expiresAt: game.startTime,
            freshnessBasis: "Latest admitted run with output for this game and date; selection expires at scheduled start. Observation clocks and a frozen puck-drop receipt are unavailable. Confirmation is as of issuance, not a calibrated probability." },
          start: null, winIfStarting: null }];
      })] });
  }
  return boards;
}

export type GoalieGridRead = { boards: GoalieGameBoard[];
  /** Per date with a game still to start: which FORGE edition serves it, by Rosters & Schedule's own rule. */
  editions: ForecastEditionState[] };

/** Optional: when it cannot be read in time FORGE's own selections stand, as on Rosters & Schedule. */
async function readGoalieNews(client: SupabaseClient<any>, games: readonly GridScheduledGame[], observedAt: string, deadline: number): Promise<GridGoalieNews | null> {
  try {
    return await withinDeadline(deadline, async signal => {
      const db = abortableReads(client, signal);
      const evidence = await loadDailyBoardEvidence(games.map(game => game.id), observedAt, db as never);
      const ids = [...new Set(evidence.assertions.filter(row => row.dimension === "goalie").map(row => row.playerId))];
      const teamByGoalie = new Map<number, number>();
      if (!ids.length) return { evidence, teamByGoalie };
      const { data, error } = await db.from("rosters").select("playerId,teamId").in("playerId", ids).eq("seasonId", games[0].seasonId).eq("is_current", true);
      if (error) throw error;
      for (const id of ids) {
        const teams = new Set((data ?? []).filter(row => row.playerId === id).map(row => row.teamId as number));
        if (teams.size === 1) teamByGoalie.set(id, [...teams][0]);
      }
      return { evidence, teamByGoalie };
    });
  } catch { return null; }
}

/** At most ten dates, thirty runs, 160 games, 9,600 scalar coverage rows and 320 full team-game rows. No producer execution. */
export async function readGoalieGridBoards(client: SupabaseClient<any>, from: string, through: string, observedAt: string): Promise<GoalieGridRead> {
  const { data: gameRows, error: gameError } = await client.from("games")
    .select("id,seasonId,date,startTime,homeTeamId,awayTeamId").gte("date", from).lte("date", through).limit(161);
  if (gameError) throw gameError;
  const games = (gameRows ?? []) as GridScheduledGame[];
  if (games.length > 160 || new Set(games.map(g => g.id)).size !== games.length) throw new Error("Goalie schedule coverage is ambiguous or exceeds its bound.");
  if (!games.length) return { boards: [], editions: [] };
  // One limit for both optional reads, so together they never outlast the page's own wait.
  const now = new Date(observedAt), optionalDeadline = Date.now() + FORGE_BRIDGE_OPTIONAL_READ_MS;
  const [{ data: runRows, error: runError }, failedRuns] = await Promise.all([restrictRunsToHorizon(excludeOffReleaseRuns(client.from("forge_runs")
    .select("run_id,as_of_date,created_at").eq("status", "succeeded").gte("as_of_date", from).lte("as_of_date", through)
    .lte("created_at", observedAt)), 1).order("created_at", { ascending: false }).limit(30),
  // Optional: unread held and failed runs leave the editions unknown and never cost the boards.
  readForgeFailedRuns(client, now, through, optionalDeadline).catch(() => null)]);
  if (runError) throw runError;
  const runs = (runRows ?? []) as { run_id: string; as_of_date: string; created_at: string }[];
  const proof = runs.length ? await loadExternalInputProof(client, runs.map(r => r.run_id)) : new Map();
  const admitted = runs.filter(run => proof.has(run.run_id));
  const editions = forgeEditionStates(admitted.flatMap(run => Number.isFinite(Date.parse(run.created_at))
    ? [{ runId: run.run_id, asOfDate: run.as_of_date, issuedAt: new Date(run.created_at).toISOString() }] : []),
    games.map(game => ({ date: game.date, status: Date.parse(game.startTime) > now.getTime() ? "scheduled" as const : "live" as const })),
    now, forgeNewerRuns(failedRuns, now)).map(({ date, state, issuedAt, heldAt, failedAt }): ForecastEditionState => ({ date, state, issuedAt,
    ...(heldAt ? { heldAt } : {}), ...(failedAt ? { failedAt } : {}) }));
  if (!admitted.length) return { boards: [], editions };
  // Discover which games each run actually issued before loading candidate payloads.
  // A one-game run must not replace the other games from an earlier slate run.
  const coverageLimit = admitted.length * games.length * 2;
  const { data: coverageRows, count: coverageCount, error: coverageError } = await client.from("forge_goalie_projections")
    .select("run_id,game_id", { count: "exact" }).in("run_id", admitted.map(run => run.run_id))
    .in("game_id", games.map(game => game.id)).eq("horizon_games", 1).limit(coverageLimit + 1);
  if (coverageError) throw coverageError;
  if ((coverageCount ?? 0) > coverageLimit || (coverageRows?.length ?? 0) > coverageLimit) throw new Error("Goalie run coverage exceeds its bound.");
  if (coverageCount === null || coverageCount !== (coverageRows?.length ?? 0)) throw new Error("Goalie run coverage is incomplete.");
  const issued = new Set((coverageRows ?? []).map(row => `${row.run_id}:${row.game_id}`));
  const chosen = new Map<number, string>();
  for (const run of admitted) for (const game of games) {
    if (!chosen.has(game.id) && run.as_of_date === game.date && issued.has(`${run.run_id}:${game.id}`)) chosen.set(game.id, run.run_id);
  }
  if (!chosen.size) return { boards: [], editions };
  const gamesByRun = new Map<string, number[]>();
  for (const [gameId, runId] of chosen) gamesByRun.set(runId, [...(gamesByRun.get(runId) ?? []), gameId]);
  // Keep both teams on one run; an invalid/missing team row does not resurrect an older selection.
  const [{ data: stored, error }, news] = await Promise.all([client.from("forge_goalie_projections")
    .select("run_id,as_of_date,game_id,team_id,opponent_team_id,goalie_id,uncertainty")
    .or([...gamesByRun].map(([runId, gameIds]) => `and(run_id.eq.${runId},game_id.in.(${gameIds.join(",")}))`).join(","))
    .eq("horizon_games", 1).limit(321), readGoalieNews(client, games.filter(game => chosen.has(game.id)), observedAt, optionalDeadline)]);
  if (error) throw error;
  const rows = (stored ?? []) as GridGoalieRow[];
  if (rows.length > 320) throw new Error("Goalie candidate read exceeds its bound.");
  const ids = [...new Set(rows.flatMap(row => readGoalieCandidatesContract(row.uncertainty)?.rows.map(c => c.goalie_id) ?? []).concat([...news?.teamByGoalie.keys() ?? []]))];
  if (ids.length > 400) throw new Error("Goalie identity read exceeds its bound.");
  if (!ids.length) return { boards: [], editions };
  const { data: players, error: nameError } = await client.from("players").select("id,fullName,position").in("id", ids).limit(401);
  if (nameError) throw nameError;
  for (const player of players ?? []) if (player.position !== "G") news?.teamByGoalie.delete(player.id);
  const names = new Map<number, string>((players ?? []).flatMap(p => typeof p.fullName === "string" ? [[p.id, p.fullName] as [number, string]] : []));
  return { boards: goalieBoardsFromRows(rows, games, names, observedAt, news), editions };
}
