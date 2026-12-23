import { teamsInfo } from "lib/teamsInfo";

type Role = "es_forward" | "es_defense";
/** What the reader made of one printed row outside the power play, penalty kill, scratch and injury lists. */
export type ReadRow = {
  start: number; end: number; text: string; group: string | null;
  /** The section the row was counted in, and its number there. */
  counted: Role | null; number: number | null;
  /** The section heading above the row ("Defense:"), when there is one. */
  section: Role | null;
  /** The row gave a complete line or pair. */
  read: Role | null;
};
export type UnreadRow = { start: number; end: number; text: string; situation: Role; number: number | null; group: string | null;
  /** The reader could not count the row itself; its place was worked out from the rows around it. */
  held?: true;
};

type Style = "dash" | "dot" | "space";
const NOT_A_NAME = /\b(?:lines?|line-?ups?|pairs?|pairings?|warm-?ups?|rushes|skate|practice|morning|game|defen[cs]e|forwards?|goal\w*|start\w*|scratch\w*|extras?|injur\w*|out|in|vs|today|tonight|update\w*|projected|expected|period|new)\b/i;
const CLUB_WORDS = [...new Set(Object.values(teamsInfo).flatMap((team) => [team.name, team.shortName, team.location ?? team.name]).map((name) => name.toLowerCase()))];
const PARTICLE = /^(?:de|del|der|di|la|le|van|von)$/;

/** The names printed in a row, or null when the row is a heading, a note or prose. A name may be a jersey code or carry a footnote mark. */
function printedNames(text: string): { style: Style; names: string[] } | null {
  // A note after a name goes; a bracketed name keeps its cell as an unknown one.
  const row = text.replace(/([-–—]\s*)\([^)]*\)/g, "$1?").replace(/\([^)]*\)/g, "").trim().replace(/[.,]+$/, "");
  if (!row || row.length > 90 || !/^[\p{L}\p{M}\d\s.'’*†?/–—-]+$/u.test(row)) return null;
  const style: Style = /[-–—]/.test(row) ? "dash" : /\.\s/.test(row) ? "dot" : "space";
  const parts = style === "dash" ? row.split(/\s[-–—]\s/.test(row) ? /\s+[-–—]\s+/ : /[-–—]/) : row.split(style === "dot" ? /\.\s+/ : /\s+/);
  const names = parts.map((part) => part.replace(/[*†]+/g, "").trim());
  const nameLike = names.every((name) => (/\p{L}{2}/u.test(name) || /^\?+$/.test(name)) && !NOT_A_NAME.test(name) && name.split(/\s+/).length <= 3
    && name.split(/\s+/).every((word) => /^[\p{Lu}?]/u.test(word) || PARTICLE.test(word)));
  return nameLike ? { style, names } : null;
}
const roleFor = (count: number): Role | null => count === 3 ? "es_forward" : count === 2 ? "es_defense" : null;

/**
 * Unread rows that hold a printed place the reader did not count, or counted in the wrong section ("Middleton-Whitecloud" as a fifth
 * forward line). Extras rows are printed after the fourth line or name a forward in a two-name row, so they hold no place.
 * A null place means the row might be a pair or might be extras: nothing is renumbered, but the lineup is not known to be whole.
 */
export function heldPlaces(rows: ReadRow[], roleOf: (name: string) => string | null): Map<number, { role: Role; place: boolean }> {
  const held = new Map<number, { role: Role; place: boolean }>();
  for (const group of new Set(rows.map((row) => row.group))) {
    const own = rows.filter((row) => row.group === group).map((row) => ({ ...row, printed: printedNames(row.text) }));
    const last = (role: Role) => own.reduce((found, row, index) => row.read === role ? index : found, -1);
    const count = (role: Role) => own.filter((row) => row.read === role).length;
    const styles = new Set(own.flatMap((row) => row.read && row.printed ? [row.printed.style] : []));
    own.forEach((row, index) => {
      const role = row.printed && roleFor(row.printed.names.length);
      if (row.read || !role || row.counted === role || row.section && row.section !== role || !styles.has(row.printed!.style)) return;
      const known = row.printed!.names.map(roleOf);
      if (known.includes("goalie") || known.some(Boolean) && (role === "es_defense" ? known.includes("es_forward") : !known.includes("es_forward"))) return;
      const recognised = known.some(Boolean), next = own[index + 1];
      // With no name recognised, only the row's position can tell it from a club name, a goalie or a caption.
      if (!recognised && (CLUB_WORDS.some((club) => row.text.toLowerCase().includes(club))
        || row.printed!.style !== "dash" && !(next?.read === role && next.printed?.style === row.printed!.style))) return;
      const pairsBegan = own.slice(0, index).some((other) => other.read === "es_defense" || held.get(other.start)?.role === "es_defense");
      if (role === "es_forward") {
        const above = own.slice(0, index).filter((other) => other.read === role || other.counted === role || held.get(other.start)?.role === role).length;
        if (index < last(role) || !pairsBegan && above < 4) held.set(row.start, { role, place: true });
        return;
      }
      if (index < last("es_forward") && !recognised) return;
      if (index < last(role) || count(role) < 3) held.set(row.start, { role, place: recognised || count(role) < 3 });
    });
  }
  return held;
}

/** Every line or pair place the reader counted but could not read, each with its own number. */
export function unreadPlaces(rows: ReadRow[], held: ReturnType<typeof heldPlaces>, limits: { forwards: number; defense: number }): UnreadRow[] {
  return rows.flatMap((row): UnreadRow[] => {
    const doubt = held.get(row.start)?.place === false;
    const role = doubt ? held.get(row.start)!.role : row.counted;
    const names = printedNames(row.text)?.names.length;
    if (!role || row.read || !names || roleFor(names) !== role) return [];
    const number = doubt ? null : row.number;
    if (!doubt && (number == null || number > (role === "es_forward" ? limits.forwards : limits.defense)
      || rows.some((other) => other.read === role && other.group === row.group && other.number === number))) return [];
    return [{ start: row.start, end: row.end, text: row.text, situation: role, number, group: row.group, ...(held.has(row.start) ? { held: true as const } : {}) }];
  });
}
