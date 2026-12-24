/** For how many of the season's games a shooting rate's inputs are known. */
export type GamesKnown = { known: number; games: number };

const NOTE = /^Shot data known for (\d+) of (\d+) games this season\.$/;

export function gamesKnownNote({ known, games }: GamesKnown) {
  return `Shot data known for ${known} of ${games} games this season.`;
}

/** Reads the count back from a published row's explanation items; null when the row has none. */
export function readGamesKnown(items: unknown): GamesKnown | null {
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    const match = typeof item === "string" ? NOTE.exec(item) : null;
    if (match) return { known: Number(match[1]), games: Number(match[2]) };
  }
  return null;
}
