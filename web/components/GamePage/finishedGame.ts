/** The NHL sends a name as plain text or as { default: "..." }. Anything else is no name; an object must never reach the page. */
export function textOf(value: unknown): string | null {
  const text = value && typeof value === "object" ? (value as { default?: unknown }).default : value;
  return typeof text === "string" && text.trim() ? text : null;
}

/** A number as it is, a text as above; nothing else may be drawn. */
export const shown = (value: unknown) => (typeof value === "number" ? value : textOf(value));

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
