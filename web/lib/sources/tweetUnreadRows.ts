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
/** A cell printed as initials or a single letter ("M", "M?", "M.M."). */
const INITIALS = /^\p{Lu}(?:\.?\p{Lu})?\.?\??$/u;
const PLACEHOLDER = /^(?:TBD|TBA|\?+)$/i;
const PARTICLE = /^(?:de|del|der|di|la|le|van|von)$/;

/** The names printed in a row, or null when the row is a heading, a note or prose. A name may be a jersey code or carry a footnote mark. */
function printedNames(text: string): { style: Style; names: string[]; numbers?: "spaced" | "tight" } | null {
  // A note after a name goes; a bracketed name keeps its cell as an unknown one.
  const row = text.replace(/([-–—]\s*)\([^)]*\)/g, "$1?").replace(/\([^)]*\)/g, "").trim().replace(/[.,]+$/, "");
  if (!row || row.length > 90 || !/^[\p{L}\p{M}\d\s.'’*†?/–—-]+$/u.test(row)) return null;
  const style: Style = /[-–—]/.test(row) ? "dash" : /\.\s/.test(row) ? "dot" : "space";
  const parts = style === "dash" ? row.split(/\s[-–—]\s/.test(row) ? /\s+[-–—]\s+/ : /[-–—]/) : row.split(style === "dot" ? /\.\s+/ : /\s+/);
  const names = parts.map((part) => part.replace(/[*†]+/g, "").trim());
  // Bare jersey numbers. Without spaces they may as well be a score, a date or a club's record.
  if (style === "dash" && names.every((name) => /^\d{1,2}$/.test(name))) return { style, names, numbers: /\s[-–—]\s/.test(row) ? "spaced" : "tight" };
  // Between dashes an initial is a cell of its own. In other styles "J.T. Miller" is one person, so every cell must be initials.
  if (names.every((name) => INITIALS.test(name))) return { style, names };
  // "D - Tyrel Bauer": one player and a position.
  if (names.length === 2 && names.some((name) => /^[FDGCLRW]$/.test(name)) && names.some((name) => /\s/.test(name))) return null;
  const nameLike = names.every((name) => (/\p{L}{2}/u.test(name) || /^\?+$/.test(name) || style === "dash" && INITIALS.test(name)) && !NOT_A_NAME.test(name) && name.split(/\s+/).length <= 3
    && name.split(/\s+/).every((word) => /^[\p{Lu}?]/u.test(word) || PARTICLE.test(word)));
  return nameLike ? { style, names } : null;
}
const roleFor = (count: number): Role | null => count === 3 ? "es_forward" : count === 2 ? "es_defense" : null;
const isPlaceholder = (text: string) => PLACEHOLDER.test(text.trim());
/** The text after a printed "Line 2:" is a row of names or a placeholder, not prose. */
export const isPrintedRow = (text: string) => isPlaceholder(text) || roleFor(printedNames(text)?.names.length ?? 0) != null;
/** How many rows each section holds: 11 forwards and 7 defensemen leave a two-name fourth line and a single fourth defenseman. */
export type RowLimits = { forwards: number; defense: number; formation: boolean };

/**
 * Unread rows that hold a printed place the reader did not count, or counted in the wrong section ("Middleton-Whitecloud" as a fifth
 * forward line). Extras rows are printed after the fourth line or name a forward in a two-name row, so they hold no place.
 * A null place means the row might be a pair or might be extras: nothing is renumbered, but the lineup is not known to be whole.
 */
export function heldPlaces(rows: ReadRow[], roleOf: (name: string) => string | null, limits: RowLimits): Map<number, { role: Role; place: boolean }> {
  const held = new Map<number, { role: Role; place: boolean }>();
  for (const group of new Set(rows.map((row) => row.group))) {
    const own = rows.filter((row) => row.group === group).map((row) => ({ ...row, printed: printedNames(row.text) }));
    const last = (role: Role) => own.reduce((found, row, index) => row.read === role ? index : found, -1);
    const count = (role: Role) => own.filter((row) => row.read === role).length;
    const styles = new Set(own.flatMap((row) => row.read && row.printed ? [row.printed.style] : []));
    const tight = own.some((row) => row.read && row.printed?.style === "dash" && !/\s[-–—]\s/.test(row.text));
    own.forEach((row, index) => {
      const placesAbove = (role: Role) => own.slice(0, index).filter((other) => other.read === role || held.get(other.start)?.role === role
        || other.counted === role && !held.has(other.start)).length;
      const pairsBegan = own.slice(0, index).some((other) => other.read === "es_defense" || held.get(other.start)?.role === "es_defense");
      const previous = own[index - 1], next = own[index + 1];
      const placeholder = !row.printed && isPlaceholder(row.text) || row.printed?.names.length === 1 && isPlaceholder(row.text);
      const names = row.printed?.names ?? [];
      // A placeholder says nothing about its size, and 11 forwards leave a two-name line: the rows around it decide.
      const role = placeholder ? row.section ?? placeholderRole(own.slice(index + 1).find((other) => other.read)?.read ?? null, pairsBegan, placesAbove, limits)
        : limits.formation && names.length === 2 && !pairsBegan && count("es_forward") === 3 && placesAbove("es_forward") === 3 ? "es_forward"
        : row.printed && roleFor(names.length);
      if (row.read || !role || row.counted === role || row.section && row.section !== role) return;
      if (row.printed?.numbers === "tight" && !tight) return;
      const known = placeholder ? [] : names.map(roleOf);
      if (known.includes("goalie") || known.some(Boolean) && (role === "es_defense" ? known.includes("es_forward") : !known.includes("es_forward"))) return;
      const recognised = known.some(Boolean);
      if (!placeholder) {
        const style = row.printed!.style;
        // Words that make up one player's full name are that player, not a row of names.
        if (style === "space" && names.some((name, at) => at > 0 && roleOf(`${names[at - 1]} ${name}`))) return;
        if (!styles.has(style)) {
          // A row written unlike the others is one of them only when it touches a row of its own kind, or opens the pairs.
          if (next?.read !== role && previous?.read !== role && !(previous && held.get(previous.start)?.role === role)) return;
          if (!recognised && CLUB_WORDS.some((club) => row.text.toLowerCase().includes(club))) return;
        } else if (!recognised && (CLUB_WORDS.some((club) => row.text.toLowerCase().includes(club))
          // With no name recognised, only the row's position can tell it from a club name, a goalie or a caption.
          || style !== "dash" && !(next?.read === role && next.printed?.style === style))) return;
      }
      const doubt = row.printed?.numbers === "tight";
      if (role === "es_forward") {
        if (index < last(role) || !pairsBegan && placesAbove(role) < limits.forwards) held.set(row.start, { role, place: !doubt });
        return;
      }
      if (index < last("es_forward") && !recognised) return;
      const missing = count(role) < limits.defense;
      if (index < last(role) || missing) held.set(row.start, { role, place: !doubt && (recognised || missing) });
    });
  }
  return held;
}

/** The section a "TBD" row stands in: that of the next row read, or the first section above it that still has room. */
function placeholderRole(next: Role | null, pairsBegan: boolean, placesAbove: (role: Role) => number, limits: RowLimits): Role | null {
  if (next === "es_forward") return next;
  const forwards = placesAbove("es_forward");
  if (!pairsBegan && forwards < limits.forwards) return forwards || next ? "es_forward" : null;
  return next === "es_defense" || pairsBegan && placesAbove("es_defense") < limits.defense ? "es_defense" : null;
}

/** Every line or pair place the reader counted but could not read, each with its own number. */
export function unreadPlaces(rows: ReadRow[], held: ReturnType<typeof heldPlaces>, limits: RowLimits): UnreadRow[] {
  return rows.flatMap((row): UnreadRow[] => {
    const doubt = held.get(row.start)?.place === false;
    const role = doubt ? held.get(row.start)!.role : row.counted;
    const names = printedNames(row.text)?.names.length;
    if (!role || row.read) return [];
    if (!held.has(row.start) && !isPlaceholder(row.text) && (!names || roleFor(names) !== role && !(limits.formation && role === "es_forward" && names === 2))) return [];
    const number = doubt ? null : row.number;
    if (!doubt && (number == null || number > (role === "es_forward" ? limits.forwards : limits.defense)
      || rows.some((other) => other.read === role && other.group === row.group && other.number === number))) return [];
    return [{ start: row.start, end: row.end, text: row.text, situation: role, number, group: row.group, ...(held.has(row.start) ? { held: true as const } : {}) }];
  });
}
