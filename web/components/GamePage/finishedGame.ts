import { comparisonRows, type LiveBoxscore, type LiveLanding } from "./liveComparison";

/** The NHL sends a name as plain text or as { default: "..." }. Anything else is no name; an object must never reach the page. */
export function textOf(value: unknown): string | null {
  const text = value && typeof value === "object" ? (value as { default?: unknown }).default : value;
  return typeof text === "string" && text.trim() ? text : null;
}

/** The entries of a list the NHL may leave out, empty or send in another shape. */
export const listOf = <T = any>(value: unknown): NonNullable<T>[] =>
  Array.isArray(value) ? value.filter((entry) => entry && typeof entry === "object") : [];

/** What the page prints for one of the three stars. A goalie has no line: his numbers aren't shown here. */
export function starText(star: any): { name: string | null; line: string | null; role: string } {
  const counts = [star.goals, star.assists, star.points], complete = counts.every((count) => typeof count === "number");
  return {
    name: textOf(star.name),
    line: star.position !== "G" && complete ? `${star.goals}G, ${star.assists}A, ${star.points}P` : null,
    role: [star.sweaterNo, star.position].filter((part) => part != null && part !== "").join(" | "),
  };
}

const SHORT: Record<string, string> = { "Shots on goal": "SOG", Hits: "HIT", "Blocked shots": "BLK", "Penalty minutes": "PIM", "Faceoffs won": "FO%", "Power play": "PPG" };

/** The finished game's table, from the same rows as the live view: a row nobody can fill is left out, one missing side is a dash. */
export const finishedRows = (boxscore: LiveBoxscore, landing: LiveLanding) =>
  comparisonRows(boxscore, landing).map((row) => {
    const label = SHORT[row.label], rate = label === "FO%" || label === "PPG";
    const cell = (value: number | null) => (value === null ? "—" : rate ? `${(value * 100).toFixed(2)}%` : String(value));
    return { label, home: cell(row.home), away: cell(row.away) };
  });
