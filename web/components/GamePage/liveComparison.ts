import { formatPeriodText } from "components/HomePage/homepageGameFormatting";

type TeamStat = { category?: string; homeValue?: unknown; awayValue?: unknown };
type Skater = Record<string, unknown>;
type Side = { sog?: unknown };
type PlayerGroups = { forwards?: Skater[]; defense?: Skater[] };
type GameClock = {
  periodDescriptor?: { number?: number; periodType?: string } | null;
  clock?: { timeRemaining?: string; inIntermission?: boolean } | null;
};
/** The parts of the NHL's boxscore and landing answers a comparison can use. Any of them may be missing during a game. */
export type LiveBoxscore = GameClock & { homeTeam?: Side; awayTeam?: Side; playerByGameStats?: { homeTeam?: PlayerGroups; awayTeam?: PlayerGroups } };
export type LiveLanding = GameClock & { summary?: { teamGameStats?: TeamStat[] } | null };
export type ComparisonRow = { label: string; home: number | null; away: number | null; homeText: string; awayText: string };

const known = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

/** A team's total over its skaters, or null while any of them, or a whole group, lacks the number. */
function skaterTotal(groups: PlayerGroups | undefined, key: string): number | null {
  if (!Array.isArray(groups?.forwards) || !Array.isArray(groups.defense) || !groups.forwards.length || !groups.defense.length) return null;
  const values = [...groups.forwards, ...groups.defense].map((skater) => known(skater?.[key]));
  return values.some((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + value!, 0);
}

/** Rows for the numbers at least one side has. A missing number stays unknown; it is never counted as 0. */
export function comparisonRows(boxscore: LiveBoxscore | null | undefined, landing: LiveLanding | null | undefined): ComparisonRow[] {
  const sent = landing?.summary?.teamGameStats, stats = Array.isArray(sent) ? sent.filter(Boolean) : [];
  const stat = (category: string) => { const row = stats.find((item) => item.category === category); return { home: row?.homeValue, away: row?.awayValue }; };
  const counted = (category: string, key: string) => {
    const { home, away } = stat(category);
    return { home: known(home) ?? skaterTotal(boxscore?.playerByGameStats?.homeTeam, key), away: known(away) ?? skaterTotal(boxscore?.playerByGameStats?.awayTeam, key) };
  };
  // A rate of 0 says nothing until there was a faceoff or a power play to count.
  const faceoffs = stat("faceoffWinningPctg"), anyFaceoff = known(faceoffs.home) || known(faceoffs.away);
  const chances = stat("powerPlay"), powerPlay = stat("powerPlayPctg"), hadOne = (value: unknown) => /^\d+\/[1-9]\d*$/.test(String(value ?? "")); // "1/3": goals / power plays
  const count = (value: number) => String(value), percent = (value: number) => `${(value * 100).toFixed(1)}%`;
  const rows: [string, { home: unknown; away: unknown }, (value: number) => string][] = [
    ["Shots on goal", { home: boxscore?.homeTeam?.sog, away: boxscore?.awayTeam?.sog }, count],
    ["Hits", counted("hits", "hits"), count],
    ["Blocked shots", counted("blockedShots", "blockedShots"), count],
    ["Penalty minutes", stat("pim"), count],
    ["Faceoffs won", anyFaceoff ? faceoffs : { home: null, away: null }, percent],
    ["Power play", { home: hadOne(chances.home) ? powerPlay.home : null, away: hadOne(chances.away) ? powerPlay.away : null }, percent],
  ];
  return rows.flatMap(([label, values, format]) => {
    const home = known(values.home), away = known(values.away);
    return home === null && away === null ? [] : [{ label, home, away, homeText: home === null ? "—" : format(home), awayText: away === null ? "—" : format(away) }];
  });
}

/** Where the game stands, in words. Period and clock always come from the same answer. */
export function liveStatus(boxscore: GameClock | null | undefined, landing: GameClock | null | undefined): string {
  const source = [boxscore, landing].find((answer) => typeof answer?.periodDescriptor?.number === "number");
  if (!source) return "In progress";
  const { number, periodType = "REG" } = source.periodDescriptor!, paused = Boolean(source.clock?.inIntermission);
  const left = !paused && periodType !== "SO" && source.clock?.timeRemaining ? `${source.clock.timeRemaining} left` : null;
  return ["In progress", formatPeriodText(number!, periodType, paused), left].filter(Boolean).join(" · ");
}
