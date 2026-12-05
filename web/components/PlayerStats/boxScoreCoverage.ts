import { teamsInfo } from "lib/teamsInfo";
import { leagueDateKey } from "./playerStatsContract";

export const COVERAGE_DATE_CHUNK = 8;
const MAX_TEAM_ROWS_PER_DATE = 40;

type CoverageGame = { date: string; gameId: number };
export type CoverageClient = { from: (table: string) => any };

/** Use the indexed date filter in small chunks, but certify the exact team/game. */
export async function fetchTeamBoxScoreIds(
  client: CoverageClient,
  table: string,
  teamColumn: string,
  teamAbbrev: string | undefined,
  games: CoverageGame[]
): Promise<Set<number> | null> {
  if (!teamAbbrev) return null;
  const dates = Array.from(new Set(games.map(game => game.date))).sort();
  const gameDates = new Map(games.map(game => [game.gameId, game.date]));
  const covered = new Set<number>();
  for (let i = 0; i < dates.length; i += COVERAGE_DATE_CHUNK) {
    const chunk = dates.slice(i, i + COVERAGE_DATE_CHUNK);
    const { data, error } = await client.from(table)
      .select("date,game_id")
      .eq(teamColumn, teamAbbrev)
      .gt("games_played", 0)
      .in("date", chunk)
      .limit(chunk.length * MAX_TEAM_ROWS_PER_DATE);
    if (error) return null;
    for (const row of data ?? []) {
      const id = Number(row.game_id);
      if (row.date && gameDates.get(id) === row.date) covered.add(id);
    }
  }
  return covered;
}

export type Appearance = { date: string; gameId: number | null; teamId: number | null; type: number };
type ScheduledGame = { id: number; date: string; type: number | null; homeTeamId: number; awayTeamId: number };
type RosterPeriod = { teamId: number; created_at: string; ended_at: string | null };

export function appearanceFromRow(row: Record<string, any>, type: number): Appearance {
  const club = row.team_abbrev ?? row.team_abbreviation;
  return {
    date: row.date,
    gameId: row.game_id == null ? null : Number(row.game_id),
    teamId: teamsInfo[club]?.id ?? null,
    type
  };
}

/** Consecutive appearances for one club bound a stint. A gap between clubs
 * needs separate dated roster evidence. The first game in a new jersey does
 * not establish the trade date, and a return to a former club is a new stint. */
export function resolveTeamSchedule(
  appearances: Appearance[],
  schedule: ScheduledGame[],
  currentTeam: number | null,
  completedSeason: boolean,
  roster: RosterPeriod[]
) {
  const played = new Set<number>();
  const stints: { team: number; first: string; last: string }[] = [];
  const ordered = [...appearances].sort((a, b) => a.date.localeCompare(b.date));
  for (const row of ordered) {
    if (!row.teamId) return null;
    // Older rows may lack a provider ID. Only a unique schedule match for
    // this club, date and competition identifies the appearance.
    const matches = schedule.filter(g =>
      g.date === row.date && g.type === row.type &&
      (g.homeTeamId === row.teamId || g.awayTeamId === row.teamId) &&
      (row.gameId === null || row.gameId === g.id)
    );
    if (matches.length !== 1 || played.has(matches[0].id)) return null;
    played.add(matches[0].id);
    const prev = stints[stints.length - 1];
    if (prev?.team === row.teamId) prev.last = row.date;
    else {
      if (prev?.last === row.date) return null;
      stints.push({ team: row.teamId, first: row.date, last: row.date });
    }
  }
  const last = stints[stints.length - 1];
  // Roster import clocks can be late or stale. Only use uncontested periods
  // consistent with every dated appearance, and exclude the boundary day.
  const rosterDate = (value: string) =>
    value.length === 10 ? value : leagueDateKey(new Date(value));
  const periods = roster.map(row => ({
    team: row.teamId,
    start: rosterDate(row.created_at),
    end: row.ended_at ? rosterDate(row.ended_at) : null
  })).filter(p =>
    (p.end || completedSeason || p.team === currentTeam) &&
    !ordered.some(a => a.teamId !== p.team && a.date > p.start && (!p.end || a.date < p.end))
  );
  function elapsedTeam(date: string): number | null {
    if (!last || periods.some(p => p.start === date || p.end === date)) return null;
    const clubs = new Set(periods.filter(p =>
      date > p.start && (!p.end || date < p.end)
    ).map(p => p.team));
    if (clubs.size > 1) return null;
    if (clubs.size === 1) return Array.from(clubs)[0];

    const stint = stints.find(s => s.first <= date && date <= s.last);
    if (stint) return stint.team;
    if (periods.length) return null;
    if (stints.length === 1 && (completedSeason || last.team === currentTeam)) return last.team;
    if (date > last.last && last.team === currentTeam && !completedSeason) return currentTeam;
    return null;
  }
  return { played, elapsedTeam };
}
