import { FORGE_DAILY_BRIDGE_VERSION } from "lib/rosterScheduleData/bridgeForecastWire";
import type { ForecastEditionState, GameForecast, PlanningGame, PlanningPlayer } from "lib/rosterScheduleOptimizer/planningTypes";

/** Game Grid team totals: sums of the planner's own skater lines, game by game, from a forecast made for that game.
 * The reply is built field by field. Nothing from the planner's reply is copied through, and no goalie value is read. */
export const TEAM_CATEGORY_KEYS = { G: "GOALS", A: "ASSISTS", SOG: "SHOTS_ON_GOAL", PPP: "PP_POINTS", HIT: "HITS",
  BLK: "BLOCKED_SHOTS", PIM: "PENALTY_MINUTES" } as const;
export type TeamCategory = keyof typeof TEAM_CATEGORY_KEYS;
/** A total needs this many counted skaters and this much of their ice time together (minutes, inclusive). */
const FULL_LINEUP = 18, MIN_MINUTES = 290, MAX_MINUTES = 310, MINUTE_TOLERANCE = 0.01;

export type LineupRow = { run_id: string; game_id: number; player_id: number; team_id: number;
  availability_state: string | null; availability_game_id: string | null };
export type TeamCategoryInputs = {
  now: Date;
  players: readonly PlanningPlayer[];
  games: readonly PlanningGame[];
  forecasts: readonly GameForecast[];
  /** The cited runs' skater rows for the upcoming games. */
  runRows: readonly LineupRow[];
  editions: readonly ForecastEditionState[];
};
export type CategoryTotal = { value: number | null; status: "total" | "partial" | "unavailable" | "no_forecast";
  counted: number; expected: number; missing: number; duplicates: number; reason?: "conflicting_lines" };
export type TeamGameTotals = { gameId: number; date: string; startsAt: string; teamId: number | null; team: string; opponent: string;
  edition: { date: string; issuedAt: string; state: ForecastEditionState["state"] } | null;
  ruledOut: Array<{ name: string; when: "at_forecast" }>;
  categories: Record<TeamCategory, CategoryTotal> };
export type TeamCategoryReply = { status: "ok" | "unavailable"; generatedAt: string; games: TeamGameTotals[] };

const usable = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const runOf = (line: GameForecast) => line.revisionId.slice(FORGE_DAILY_BRIDGE_VERSION.length + 1);
/** A line that could be summed: an unconditional expectation of a skater who is not ruled out. */
const playable = (line: GameForecast) => line.conditioning === "unconditional" && line.appearanceProbability !== 0
  && Object.values(TEAM_CATEGORY_KEYS).some(key => line.stats[key] != null);

/** THE OWN-FORECAST RULE, strict (TJ, 2026-12-28: "game-specific"): a team-game counts only lines from the run that
 * projected that game, never a player's latest line reused from another one. That run is named by a playable line whose
 * player has a row in it for this game. Whether later games may reuse lines is TJ's choice; change it here. */
function fromThisGamesForecast(lines: readonly GameForecast[], rows: readonly LineupRow[], nhlId: (line: GameForecast) => number) {
  const rowKeys = new Set(rows.map(row => `${row.run_id}:${row.player_id}`));
  const matched = lines.filter(line => rowKeys.has(`${runOf(line)}:${nhlId(line)}`));
  const serving = new Set(matched.filter(playable).map(runOf));
  return { serving, own: matched.filter(line => serving.has(runOf(line))), servingRows: rows.filter(row => serving.has(row.run_id)) };
}

/** THE LINEUP RULE: what the counted skaters and their ice time together make of a sum. Change it here. */
function lineupVerdict(counted: number, expected: number, minutes: number): "total" | "partial" | "unavailable" {
  if (minutes > MAX_MINUTES + MINUTE_TOLERANCE) return "unavailable";
  return counted === expected && counted >= FULL_LINEUP && minutes >= MIN_MINUTES - MINUTE_TOLERANCE ? "total" : "partial";
}

/** Everything of a line that a sum uses, to tell a repeated line from a second, different one. */
const summed = (line: GameForecast) => JSON.stringify([...[...Object.values(TEAM_CATEGORY_KEYS), "TIME_ON_ICE_PER_GAME"]
  .map(key => line.stats[key] ?? null), line.conditioning, line.appearanceProbability ?? null]);

export function buildTeamCategoryTotals(input: TeamCategoryInputs): TeamCategoryReply {
  const byId = new Map(input.players.map(player => [player.id, player]));
  // Only a skater by class and by a stored skater position is ever named.
  const skaters = new Map(input.players.filter(player => player.playerClass === "skater" && player.nhlId !== null)
    .map(player => [player.nhlId!, player]));
  const goalies = new Set(input.players.filter(player => player.playerClass === "goalie").map(player => player.nhlId));
  const teamIds = new Map(input.players.filter(player => player.teamAbbreviation && player.nhlTeamId !== undefined)
    .map(player => [player.teamAbbreviation!, player.nhlTeamId!]));
  const bridge = input.forecasts.filter(line => line.revisionId.startsWith(`${FORGE_DAILY_BRIDGE_VERSION}:`));
  const upcoming = input.games.filter(game => game.status === "scheduled" && game.startsAt !== null
    && Date.parse(game.startsAt) > input.now.getTime());

  const games = upcoming.map((game): TeamGameTotals => {
    const gameId = Number(game.id), teamId = teamIds.get(game.teamAbbreviation) ?? null;
    const lines = bridge.filter(line => line.gameId === game.id && line.issuedContext?.teamId === teamId
      && byId.get(line.playerId)?.playerClass === "skater");
    const rows = input.runRows.filter(row => row.game_id === gameId && row.team_id === teamId && !goalies.has(row.player_id));
    const nhlId = (line: GameForecast) => byId.get(line.playerId)!.nhlId!;
    const { serving, own, servingRows } = fromThisGamesForecast(lines, rows, nhlId);
    const lineByPlayer = new Map(own.map(line => [nhlId(line), line]));
    const duplicates = own.length - lineByPlayer.size;

    // Lines for one skater that differ cannot be told apart, so nothing is summed over them.
    const conflicting = own.some(line => summed(line) !== summed(lineByPlayer.get(nhlId(line))!));
    const outAtRun = new Set(servingRows.filter(row => row.availability_state === "confirmed_out" && row.availability_game_id === game.id)
      .map(row => row.player_id));
    const lineup = new Set(servingRows.map(row => row.player_id).filter(id => !outAtRun.has(id)));
    const counted = [...lineByPlayer].filter(([id, line]) => lineup.has(id) && playable(line));
    const ruledOut = [...outAtRun].flatMap(id => {
      const player = skaters.get(id);
      return player && ["C", "L", "R", "D", "LW", "RW"].includes(player.eligiblePositions[0])
        ? [{ name: player.name, when: "at_forecast" as const }] : [];
    }).sort((a, b) => a.name.localeCompare(b.name));

    const total = (key: string): CategoryTotal => {
      // As the planner: a value counts only where the row allows it in totals.
      const values = counted.filter(([, line]) => usable(line.stats[key]) && (line.targetAllowedUses?.[key] ?? line.allowedUses)?.totals === true);
      const expected = lineup.size, count = serving.size > 1 ? 0 : values.length;
      const result = (value: number | null, status: CategoryTotal["status"]): CategoryTotal =>
        ({ value, status, counted: count, expected, missing: expected - count, duplicates });
      if (!bridge.length || serving.size > 1) return result(null, "unavailable");
      if (conflicting) return { ...result(null, "unavailable"), reason: "conflicting_lines" };
      if (!count) return result(null, "no_forecast");
      if (!values.every(([, line]) => usable(line.stats.TIME_ON_ICE_PER_GAME))) return result(null, "unavailable");
      const minutes = values.reduce((sum, [, line]) => sum + line.stats.TIME_ON_ICE_PER_GAME!, 0);
      const verdict = lineupVerdict(count, expected, minutes);
      if (verdict === "unavailable") return result(null, verdict);
      const value = Math.round(values.reduce((sum, [, line]) => sum + line.stats[key]!, 0) * 10 + 1e-6) / 10;
      return result(value, verdict);
    };
    const issuedAt = counted.map(([, line]) => line.issuedAt).sort().at(-1);
    // An edition's state is per date. After a rerun of one game it speaks for that game only.
    const newest = input.editions.find(item => item.date === game.date);
    const state = newest?.issuedAt && issuedAt && Date.parse(newest.issuedAt) === Date.parse(issuedAt) ? newest.state : "unknown";
    return { gameId, date: game.date, startsAt: game.startsAt!, teamId, team: game.teamAbbreviation, opponent: game.opponent,
      edition: serving.size === 1 && issuedAt ? { date: game.date, issuedAt, state } : null, ruledOut,
      categories: Object.fromEntries(Object.entries(TEAM_CATEGORY_KEYS).map(([category, key]) => [category, total(key)])) as TeamGameTotals["categories"] };
  }).sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.gameId - b.gameId || a.team.localeCompare(b.team));

  return { status: bridge.length ? "ok" : "unavailable", generatedAt: input.now.toISOString(), games };
}
