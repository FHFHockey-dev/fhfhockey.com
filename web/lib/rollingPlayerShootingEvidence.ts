/**
 * Season evidence for shooting rates: for every appearance, whether its unblocked attempts (iFF) are known.
 *
 * A stored count of 0 alone proves nothing, because the importer also stores the source's dash as 0 on the counts
 * page. Rates are trusted to distinguish dashes from printed zeros within the accepted cutoff for that season and
 * strength, so a game without attempts is known only when
 * the rates row of the same player, date and strength prints iFF per 60 as 0. With no attempts, ixG and goals are 0.
 */
export const SHOOTING_EVIDENCE_VERSION = "rolling-player-shooting-evidence-v1" as const;

/** Existing printed-zero cutoff for all strengths; accepted earlier proof is limited to 2026-27 5v5. */
const DASHES_KEPT_APART_FROM = "2026-11-13";
const DASHES_KEPT_APART_FROM_CURRENT_5V5 = "2026-09-29";
type ShootingScope = { season: number; strength: string };
const current5v5 = (scope: ShootingScope | undefined) => scope?.season === 20262027 && scope.strength === "5v5";

/**
 * How far a row's ice time may be from the NHL's, in seconds. The smallest of the limits compared (5 to 120) that holds
 * 99.9% of the 10,476 skater games at 5v5 from 2026-11-13 to 2026-12-23 (the original calibration sample).
 * Used for every strength.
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

export type Classified = { kind: "counted"; goals: number; ixg: number; iff: number } | { kind: "knownZero" } | { kind: "unknown" };

const UNKNOWN: Classified = { kind: "unknown" };

function isKnown(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Both source fields are printed to two decimals. The positive rate's lower rounding
 * bound must be compatible with a true count below 0.005: (rate - 0.005) * TOI < 18.
 * Compare exact decimal rationals before any floating calculation. The numeric inputs'
 * shortest decimal representations preserve their source precision; equality is refused.
 */
function recoverRoundedIxg(rate: number, toi: number): number | null {
  if (!isKnown(rate) || rate <= 0 || !isKnown(toi) || toi <= 0) return null;
  const tenPower = (n: number) => BigInt("1" + "0".repeat(n));
  const decimal = (value: number) => {
    const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(value.toString());
    if (!match) return null;
    const fraction = match[2] ?? "";
    const coefficient = BigInt(match[1] + fraction);
    const scale = fraction.length - Number(match[3] ?? 0);
    return scale >= 0
      ? { numerator: coefficient, denominator: tenPower(scale) }
      : { numerator: coefficient * tenPower(-scale), denominator: BigInt(1) };
  };
  const r = decimal(rate), t = decimal(toi);
  if (!r || !t) return null;
  // 0.005 = 1/200; multiply the inequality by positive denominators and 200.
  const strictlyBelow =
    (BigInt(200) * r.numerator - r.denominator) * t.numerator <
    BigInt(3600) * r.denominator * t.denominator;
  if (!strictlyBelow) return null;
  const derived = Math.min(rate * toi / 3600, 0.005);
  return derived > 0 && Number.isFinite(derived) ? derived : null;
}

export function classifyShootingGame({ gameDate, counts, rates, nhlToiSeconds }: ShootingGame, scope?: ShootingScope): Classified {
  const iceTimeMatches = (seconds: unknown) =>
    isKnown(seconds) && seconds > 0 && isKnown(nhlToiSeconds) && Math.abs(seconds - nhlToiSeconds) <= ICE_TIME_TOLERANCE_SECONDS;
  if (!counts || !iceTimeMatches(counts.toi)) return UNKNOWN;

  const { iff, ixg, goals, icf, shots } = counts;
  if (!isKnown(iff) || !isKnown(ixg) || !isKnown(goals)) return UNKNOWN;

  const ratesUsable = gameDate >= (current5v5(scope) ? DASHES_KEPT_APART_FROM_CURRENT_5V5 : DASHES_KEPT_APART_FROM) && rates != null && iceTimeMatches(rates.toi_per_gp);
  const printedZero = (rate: number | null | undefined) => ratesUsable && rate === 0;

  // Contradictions. An iCF of 0 may have been a dash, so it only counts against iFF when it was printed.
  if (goals > iff || (isKnown(shots) && shots > iff)) return UNKNOWN;
  if (isKnown(icf) && iff > icf && (icf > 0 || printedZero(rates?.icf_per_60))) return UNKNOWN;

  if (iff > 0) {
    if (ixg > 0 || printedZero(rates?.ixg_per_60)) return { kind: "counted", goals, ixg, iff };
    if (current5v5(scope) && ratesUsable && isKnown(rates?.ixg_per_60) && isKnown(rates?.toi_per_gp)) {
      const derived = recoverRoundedIxg(rates.ixg_per_60, rates.toi_per_gp);
      if (derived !== null) return { kind: "counted", goals, ixg: derived, iff };
    }
    return UNKNOWN;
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
      games.set(game.gameDate, [...(games.get(game.gameDate) ?? []), classifyShootingGame(game, { strength, season: gameSeason })]);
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

// Additive, only for the selected short 5v5 appearance windows. Existing season evidence and ratios are untouched.
export const SHORT_SHOOTING_EVIDENCE_VERSION = "rolling-player-short-shooting-evidence-v1" as const;
export type ShortShootingMember = { gameId: number | null; gameDate: string; shooting?: Classified };
export type ShortShootingEvidence = {
  version: typeof SHORT_SHOOTING_EVIDENCE_VERSION;
  strength: "5v5";
  gameIds: Array<number | null>;
  gameDates: string[];
  appearances: number; counted: number; knownZero: number; unknown: number;
  goals: number; ixg: number; iff: number;
};

export function shortShootingEvidence(members: readonly ShortShootingMember[], uncertainDates: readonly string[]): ShortShootingEvidence {
  const result: ShortShootingEvidence = {
    version: SHORT_SHOOTING_EVIDENCE_VERSION, strength: "5v5",
    gameIds: members.map(m => m.gameId), gameDates: members.map(m => m.gameDate),
    appearances: members.length, counted: 0, knownZero: 0, unknown: 0, goals: 0, ixg: 0, iff: 0,
  };
  // A played game missing from selected strength membership cannot be silently dropped.
  const ambiguous = members.length > 0 && uncertainDates.some(date => date >= members[0].gameDate);
  for (const m of members) {
    const observation = ambiguous || m.gameId == null || members.filter(other => other.gameDate === m.gameDate || other.gameId === m.gameId).length !== 1
      ? UNKNOWN : m.shooting ?? UNKNOWN;
    result[observation.kind] += 1;
    if (observation.kind === "counted") {
      result.goals += observation.goals;
      result.ixg += observation.ixg;
      result.iff += observation.iff;
    }
  }
  result.ixg = Number(result.ixg.toFixed(6));
  return result;
}

export function readShortShootingEvidence(value: unknown, window: { appearances: number; gameIds: Array<number | null>; gameDates: string[] }): ShortShootingEvidence | null {
  const b = value as Partial<ShortShootingEvidence> | null | undefined;
  if (!b || b.version !== SHORT_SHOOTING_EVIDENCE_VERSION || b.strength !== "5v5" ||
      !Array.isArray(b.gameIds) || !Array.isArray(b.gameDates) || !Array.isArray(window.gameIds) || !Array.isArray(window.gameDates) ||
      b.appearances !== window.appearances || b.gameIds.length !== b.appearances || b.gameDates.length !== b.appearances ||
      window.gameIds.length !== b.appearances || window.gameDates.length !== b.appearances ||
      !b.gameIds.every((id, i) => id === window.gameIds[i]) || !b.gameDates.every((date, i) => date === window.gameDates[i])) return null;
  const { appearances, counted, knownZero, unknown, goals, ixg, iff } = b;
  const whole = (v: unknown): v is number => isKnown(v) && Number.isInteger(v);
  if (!whole(appearances) || !whole(counted) || !whole(knownZero) || !whole(unknown) || !whole(goals) || !whole(iff) || !isKnown(ixg)) return null;
  if (counted + knownZero + unknown !== appearances || goals > iff || ixg > iff || iff < counted ||
      (counted === 0 && (goals !== 0 || ixg !== 0 || iff !== 0))) return null;
  if (unknown === 0 && (b.gameIds.some(id => !whole(id) || id === 0) ||
      b.gameDates.some(d => typeof d !== "string" || !/^\d{4}-\d\d-\d\d$/.test(d)) ||
      new Set(b.gameDates).size !== appearances || new Set(b.gameIds).size !== appearances)) return null;
  return b as ShortShootingEvidence;
}
