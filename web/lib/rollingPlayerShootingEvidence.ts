/**
 * Season evidence for shooting rates: for every appearance, whether its unblocked attempts (iFF) are known.
 *
 * A stored count of 0 alone proves nothing, because the importer also stores the source's dash as 0 on the counts
 * page. The rates page keeps them apart (dash = null, printed 0 = 0), so a game without attempts is known only when
 * the rates row of the same player, date and strength prints iFF per 60 as 0. With no attempts, ixG and goals are 0.
 */
export const SHOOTING_EVIDENCE_VERSION = "rolling-player-shooting-evidence-v1" as const;

/** The first game day whose rates pages were read only by an importer that keeps dashes apart. */
const DASHES_KEPT_APART_FROM = "2026-11-13";

/**
 * How far a row's ice time may be from the NHL's, in seconds. The smallest of the limits compared (5 to 120) that holds
 * 99.9% of the 10,476 skater games at 5v5 from 2026-11-13 to 2026-12-23. Used for every strength.
 */
export const ICE_TIME_TOLERANCE_SECONDS = 90;

export type ShootingEvidence = {
  version: typeof SHOOTING_EVIDENCE_VERSION;
  strength: string;
  season: number;
  /** Regular-season appearances so far; always counted + knownZero + unknown. */
  appearances: number;
  /** Games with attempts, all inputs known. The three sums below come from these games only. */
  counted: number;
  /** Games proven to have no attempts. */
  knownZero: number;
  unknown: number;
  goals: number;
  ixg: number;
  iff: number;
};

export type ShootingGame = {
  gameDate: string;
  counts: {
    toi: number | null; goals: number | null; ixg: number | null; iff?: number | null; icf: number | null; shots: number | null;
  } | null | undefined;
  rates: {
    toi_per_gp: number | null; ixg_per_60: number | null; iff_per_60?: number | null; icf_per_60?: number | null;
  } | null | undefined;
  /** The NHL's ice time in this strength, in seconds. */
  nhlToiSeconds: number | null;
};

type Classified = { kind: "counted"; goals: number; ixg: number; iff: number } | { kind: "knownZero" } | { kind: "unknown" };

const UNKNOWN: Classified = { kind: "unknown" };

function isKnown(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function classifyShootingGame({ gameDate, counts, rates, nhlToiSeconds }: ShootingGame): Classified {
  const iceTimeMatches = (seconds: unknown) =>
    isKnown(seconds) && seconds > 0 && isKnown(nhlToiSeconds) && Math.abs(seconds - nhlToiSeconds) <= ICE_TIME_TOLERANCE_SECONDS;
  if (!counts || !iceTimeMatches(counts.toi)) return UNKNOWN;

  const { iff, ixg, goals, icf, shots } = counts;
  if (!isKnown(iff) || !isKnown(ixg) || !isKnown(goals)) return UNKNOWN;

  const ratesUsable = gameDate >= DASHES_KEPT_APART_FROM && rates != null && iceTimeMatches(rates.toi_per_gp);
  const printedZero = (rate: number | null | undefined) => ratesUsable && rate === 0;

  // Contradictions. An iCF of 0 may have been a dash, so it only counts against iFF when it was printed.
  if (goals > iff || (isKnown(shots) && shots > iff)) return UNKNOWN;
  if (isKnown(icf) && iff > icf && (icf > 0 || printedZero(rates?.icf_per_60))) return UNKNOWN;

  if (iff > 0) {
    return ixg > 0 || printedZero(rates?.ixg_per_60) ? { kind: "counted", goals, ixg, iff } : UNKNOWN;
  }
  return ixg === 0 && printedZero(rates?.iff_per_60) ? { kind: "knownZero" } : UNKNOWN;
}

/** Collects one strength's appearances in date order and gives the season so far. */
export function createShootingEvidenceBuilder(strength: string) {
  let season: number | null = null;
  let games = new Map<string, Classified[]>();
  return {
    push(gameSeason: number, game: ShootingGame) {
      if (gameSeason !== season) {
        season = gameSeason;
        games = new Map();
      }
      games.set(game.gameDate, [...(games.get(game.gameDate) ?? []), classifyShootingGame(game)]);
    },
    snapshot(currentSeason: number): ShootingEvidence {
      const evidence: ShootingEvidence = {
        version: SHOOTING_EVIDENCE_VERSION, strength, season: currentSeason,
        appearances: 0, counted: 0, knownZero: 0, unknown: 0, goals: 0, ixg: 0, iff: 0,
      };
      if (currentSeason !== season) return evidence;
      for (const sameDate of games.values()) {
        for (const game of sameDate) {
          // Source rows are stored by player and date, so two appearances on one date can't both be backed by one.
          const result = sameDate.length > 1 ? UNKNOWN : game;
          evidence.appearances += 1;
          evidence[result.kind] += 1;
          if (result.kind !== "counted") continue;
          evidence.goals += result.goals;
          evidence.ixg += result.ixg;
          evidence.iff += result.iff;
        }
      }
      evidence.ixg = Number(evidence.ixg.toFixed(6));
      return evidence;
    },
  };
}

/** The stored block, only if it is this version, strength and season and its own numbers can be true together. */
export function readShootingEvidence(value: unknown, strength: string, season: number): ShootingEvidence | null {
  const block = value as Partial<ShootingEvidence> | null | undefined;
  if (!block || block.version !== SHOOTING_EVIDENCE_VERSION || block.strength !== strength || block.season !== season) return null;
  const { appearances, counted, knownZero, unknown, goals, iff, ixg } = block;
  const whole = (count: unknown): count is number => isKnown(count) && Number.isInteger(count);
  if (!whole(appearances) || !whole(counted) || !whole(knownZero) || !whole(unknown) || !whole(goals) || !whole(iff) || !isKnown(ixg)) return null;
  if (counted + knownZero + unknown !== appearances || goals > iff || ixg > iff || iff < counted) return null;
  return block as ShootingEvidence;
}
