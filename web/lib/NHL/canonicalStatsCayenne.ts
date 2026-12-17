// NHL stats API (api.nhle.com/stats/rest) filters in the only form it accepts.
//
// Since 2026-12-17 the stats API refuses any cayenneExp that is not NHL.com's
// own canonical form (probes get2-get11, forge-rso/f46-goalie-400): it needs
// exactly one gameTypeId (an OR, or no game type, answers "GAME_TYPE"), a
// season as a seasonId<= / >= range after the game type ("SEASON",
// "CANONICAL_ORDER"), and a day as gameDate<="D 23:59:59" and gameDate>="D"
// before the game type ("GAME_DATE").

/** Regular season and playoffs; the API takes one per query. */
export type NhlStatsGameTypeId = 2 | 3;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** One day's games of one game type: `gameDate<="D 23:59:59" and gameDate>="D" and gameTypeId=T`. */
export function canonicalDateCayenne(date: string, gameTypeId: NhlStatsGameTypeId): string {
  if (!DATE.test(date)) throw new Error(`Invalid NHL stats date ${date}.`);
  return `gameDate<="${date} 23:59:59" and gameDate>="${date}" and gameTypeId=${gameTypeId}`;
}

/** One season of one game type: `gameTypeId=T and seasonId<=S and seasonId>=S`. */
export function canonicalSeasonCayenne(seasonId: number | string, gameTypeId: NhlStatsGameTypeId): string {
  const id = String(seasonId);
  if (!/^\d{8}$/.test(id)) throw new Error(`Invalid NHL season id ${id}.`);
  return `gameTypeId=${gameTypeId} and seasonId<=${id} and seasonId>=${id}`;
}

/** The game type of a date's games: playoffs (3) after the regular season's
 * last day, otherwise regular season (2). A day never mixes the two. */
export function gameTypeIdForDate(date: string, regularSeasonEndDate: string | null | undefined): NhlStatsGameTypeId {
  const regularEnd = typeof regularSeasonEndDate === "string" ? regularSeasonEndDate.slice(0, 10) : null;
  return regularEnd !== null && DATE.test(regularEnd) && date > regularEnd ? 3 : 2;
}

/** The first 300 characters of a refused response, so the log says why
 * (e.g. {"message":"Unsupported request (GAME_TYPE)"}). Never throws. */
export async function nhlErrorBodySnippet(response: { text?: () => Promise<string> }): Promise<string> {
  if (typeof response.text !== "function") return "";
  try {
    return (await response.text()).slice(0, 300);
  } catch {
    return "";
  }
}
