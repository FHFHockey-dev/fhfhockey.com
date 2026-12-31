/** For how many of the season's games a shooting rate's inputs are known. */
export type GamesKnown = { known: number; games: number; scope?: "window" };

const NOTE = /^Shot data known for (\d+) of (\d+) games (this season|in this window)\.$/;

export function gamesKnownNote({ known, games, scope }: GamesKnown) {
  return `Shot data known for ${known} of ${games} games ${scope === "window" ? "in this window" : "this season"}.`;
}

/** Reads the count back from a published row's explanation items; null when the row has none. */
export function readGamesKnown(items: unknown): GamesKnown | null {
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    const match = typeof item === "string" ? NOTE.exec(item) : null;
    if (match) return { known: Number(match[1]), games: Number(match[2]), ...(match[3] === "in this window" ? { scope: "window" as const } : {}) };
  }
  return null;
}
