import type { HomepageGameAnalytics } from "lib/homepageGameAnalytics";
import {
  displayedWinPair,
  type HomepageDisplayedWinPair,
} from "./homepageWinPair";
import {
  formatLocalClock,
  formatLocalStartTime,
  formatPeriodText,
  getDisplayGameState,
  getScheduleNote,
  isFinalGameState,
  isLiveGameState,
  UNCONFIRMED_GAME_STATE,
} from "./homepageGameFormatting";

export type HomepageSlateMode = "light" | "medium" | "heavy";
export type HomepageGameGroup = "live" | "scheduled" | "final";

type HomepageTeam = {
  abbrev: string;
  record?: string;
  score?: number;
};

export type HomepageGamePresentation = {
  game: any;
  homeTeam: HomepageTeam;
  awayTeam: HomepageTeam;
  group: HomepageGameGroup;
  /** The group the card sits in, and is laid out for; it can lag `group` until the viewer comes back. */
  place: HomepageGameGroup;
  /** What a card placed as scheduled showed before its game started, so its layout can stay the same. */
  pregame: { winPair: boolean; edge: boolean; projectedGoals: boolean };
  broadcast: string | null;
  stateLabel: string;
  /** "Postponed" or "Suspended"; null for a game going ahead. */
  scheduleNote: string | null;
  periodLabel: string | null;
  clock: string | null;
  analytics: HomepageGameAnalytics | null;
  /** The displayed win pair and pick (decision 43); null when not shown. */
  winPair: HomepageDisplayedWinPair | null;
  edgeAvailable: boolean;
  probabilitiesAvailable: boolean;
  /** "As of 7:44 PM" for a live game's last known values; "Not updated" when none are known. */
  staleLabel: string | null;
  /** Scheduled game with no qualified FHFH prediction (decision 42). */
  predictionUnavailable: boolean;
  projectedGoalsAvailable: boolean;
  xgAvailable: boolean;
  shotsAvailable: boolean;
  starterAvailable: boolean;
  matchupLabel: string;
};

export const getHomepageSlateMode = (
  gameCount: number,
): HomepageSlateMode => {
  if (gameCount <= 5) return "light";
  if (gameCount <= 11) return "medium";
  return "heavy";
};

export const getHomepageGameGroup = (
  gameState?: string,
): HomepageGameGroup => {
  if (isLiveGameState(gameState)) return "live";
  if (isFinalGameState(gameState)) return "final";
  return "scheduled";
};

/**
 * A game that has started, or should have, but has no known score yet: it keeps its
 * matchup, start time and starters, without pregame odds. Finals and games still to
 * come are unchanged.
 */
export const withholdUnconfirmedGames = (games: any[], now = Date.now()) =>
  games.map((game) => {
    const scheduledAhead = !isLiveGameState(game?.gameState) &&
      !(Date.parse(game?.startTimeUTC) <= now);
    if (isFinalGameState(game?.gameState) || scheduledAhead) return game;
    const { clock, period, periodType, periodDescriptor, timeRemaining, inIntermission, ...kept } = game;
    const { awayStarter, homeStarter } = game.analytics ?? {};
    return {
      ...kept,
      gameState: UNCONFIRMED_GAME_STATE,
      homeTeam: { ...game.homeTeam, score: undefined, sog: undefined },
      awayTeam: { ...game.awayTeam, score: undefined, sog: undefined },
      analytics: awayStarter || homeStarter ? { gameId: game.id, awayStarter, homeStarter } : null,
    };
  });

/** The list a game's card belongs in. A suspended game keeps its score but is not with the live ones. */
export const getHomepagePlace = (game: any): HomepageGameGroup => {
  const group = getHomepageGameGroup(game.gameState);
  return group === "live" && getScheduleNote(game) ? "scheduled" : group;
};

/** Where each game's card sits. Set when the viewer opens a slate; a background refresh never changes it. */
export type HomepageGamePlaces = Record<number, HomepageGameGroup>;

export const placeHomepageGames = (
  games: any[],
  held: HomepageGamePlaces = {},
): HomepageGamePlaces =>
  Object.fromEntries(games.map((game) => [game.id, held[game.id] ?? getHomepagePlace(game)]));

/**
 * The games to show, each with its place. After a refresh that failed or left a game
 * out (TJ #335), a live game keeps its last score, period and frozen clock under the
 * time they are from; one never seen live gets no score.
 */
export const getShownHomepageGames = (
  games: any[],
  { notUpdated = false, lastUpdatedAt = null, places = {} }: {
    notUpdated?: boolean;
    lastUpdatedAt?: string | null;
    places?: HomepageGamePlaces;
  } = {},
) =>
  games.map((game) => {
    const since = game?.scoreNotUpdatedSince ?? (notUpdated ? lastUpdatedAt ?? "" : undefined);
    const shown = since === undefined
      ? game
      : isLiveGameState(game.gameState)
        ? { ...game, scoreNotUpdatedSince: since }
        : withholdUnconfirmedGames([game])[0];
    const slatePlace = places[game.id];
    return slatePlace ? { ...shown, slatePlace, pregameAnalytics: game.analytics } : shown;
  });

export const isUnconfirmedGame = (game: any) =>
  game?.gameState === UNCONFIRMED_GAME_STATE;

export const compactHomepageMetric = (value: number) =>
  Number.isInteger(value) ? String(value) : value.toFixed(2);

export const formatHomepageEdge = (percentagePoints: number) =>
  `${percentagePoints > 0 ? "+" : ""}${percentagePoints.toFixed(1)}pp`;

/** The edge is the FHFH model's probability minus the de-vigged market's. */
export const HOMEPAGE_EDGE_LABEL = "Model vs market";

export const HOMEPAGE_PREDICTIONS_UNAVAILABLE_NOTICE =
  "Win odds return once the model is validated.";

/**
 * Decision 42 notice for a slate: the full notice when no scheduled game has
 * a qualified prediction, a count when only some lack one, otherwise null.
 */
export const getHomepagePredictionNotice = (
  presentations: Array<HomepageGamePresentation | null>,
): string | null => {
  const scheduled = presentations.filter(
    (presentation): presentation is HomepageGamePresentation =>
      presentation?.group === "scheduled" && !presentation.scheduleNote && !isUnconfirmedGame(presentation.game),
  );
  const unavailable = scheduled.filter(
    (presentation) => presentation.predictionUnavailable,
  ).length;
  if (unavailable === 0) return null;
  if (unavailable === scheduled.length) {
    return HOMEPAGE_PREDICTIONS_UNAVAILABLE_NOTICE;
  }
  return `FHFH predictions unavailable for ${unavailable} of ${scheduled.length} scheduled games.`;
};

const isFreshLiveMetric = (updatedAt?: string) => {
  if (!updatedAt) return false;
  const age = Date.now() - Date.parse(updatedAt);
  return Number.isFinite(age) && age >= -60_000 && age <= 15 * 60_000;
};

/** A heading that stays true while its cards hold their places through starts and ends. */
export const getHomepageGroupLabel = (place: HomepageGameGroup, games: any[]) => {
  const states = games.map((game) => getHomepageGameGroup(game.gameState));
  if (place === "final") return "Final";
  if (place === "scheduled") {
    return states.every((state) => state === "scheduled") ? "Scheduled" : "Scheduled and started";
  }
  if (states.includes("live") && !games.some((game) => getHomepagePlace(game) === "live")) {
    return states.includes("final") ? "Suspended and just finished" : "Suspended";
  }
  return states.every((state) => state === "final")
    ? "Just finished"
    : states.includes("final")
      ? "Live and just finished"
      : "Live now";
};

const pregameWinPair = (analytics: HomepageGameAnalytics | null) =>
  analytics && analytics.predictionFreshness !== "stale"
    ? displayedWinPair(analytics.awayWinProbability, analytics.homeWinProbability)
    : null;

const hasEdge = (analytics: HomepageGameAnalytics | null) =>
  Boolean(analytics?.edgeTeamAbbreviation && typeof analytics.edgePercentagePoints === "number");

const hasProjectedGoals = (analytics: HomepageGameAnalytics | null) =>
  Boolean(
    analytics &&
      analytics.projectedGoalsFreshness !== "stale" &&
      typeof analytics.awayProjectedGoals === "number" &&
      typeof analytics.homeProjectedGoals === "number",
  );

/** The pregame notice's view of a slate: games that started in place still count as they did before. */
export const asPlacedForNotice = (game: any) =>
  game.slatePlace === "scheduled" && game.gameState !== "FUT"
    ? { ...game, gameState: "FUT", analytics: game.pregameAnalytics }
    : game;

/**
 * Keeps a small-slate card's shots or projection line as it was placed, so a start or
 * an end never changes the card's height. "footer" means the card had no such line.
 */
export const placedMetricLine = (
  presentation: HomepageGamePresentation,
  hadPregameMetric: boolean,
): "own" | "always" | "footer" =>
  presentation.place === "live"
    ? "always"
    : presentation.place === "scheduled" && (presentation.group !== "scheduled" || presentation.staleLabel)
      ? hadPregameMetric ? "always" : "footer"
      : "own";

export const getHomepageGamePresentation = (
  game: any,
): HomepageGamePresentation | null => {
  const homeTeam = game?.homeTeam as HomepageTeam | undefined;
  const awayTeam = game?.awayTeam as HomepageTeam | undefined;
  if (!homeTeam?.abbrev || !awayTeam?.abbrev) return null;

  const group = getHomepageGameGroup(game.gameState);
  const broadcast = game?.tvBroadcasts?.[0]?.network ?? null;
  const inIntermission = Boolean(
    game?.clock && game.clock.inIntermission !== undefined
      ? game.clock.inIntermission
      : game?.inIntermission,
  );
  const periodLabel =
    group === "live"
      ? formatPeriodText(
          game?.periodDescriptor?.number ?? game?.period ?? 1,
          game?.periodDescriptor?.periodType ?? game?.periodType ?? "REG",
          inIntermission,
        ).replace(" Period", "")
      : null;
  const clock =
    group === "live" && !inIntermission && game?.periodDescriptor?.periodType !== "SO"
      ? game?.clock?.timeRemaining || game?.timeRemaining || "--:--"
      : null;
  const place: HomepageGameGroup = game.slatePlace ?? group;
  const staleAt = group === "live" ? game.scoreNotUpdatedSince : undefined;
  const staleLabel = isUnconfirmedGame(game) || staleAt === ""
    ? "Not updated"
    : staleAt
      ? `As of ${formatLocalClock(staleAt)}`
      : null;
  const scheduleNote = getScheduleNote(game);
  const stateLabel =
    group === "live"
      ? staleLabel ?? scheduleNote ?? "Live"
      : group === "final"
        ? "Final"
        : scheduleNote ?? getDisplayGameState(game.gameState);
  const analytics = (game.analytics ?? null) as HomepageGameAnalytics | null;
  // A game that is off has no odds to show, and is not missing any.
  const forecast = group === "scheduled" && !scheduleNote;
  const winPair = forecast ? pregameWinPair(analytics) : null;
  const probabilitiesAvailable = winPair != null;
  const edgeAvailable = probabilitiesAvailable && hasEdge(analytics);
  const predictionUnavailable = forecast && !probabilitiesAvailable && !isUnconfirmedGame(game);
  const projectedGoalsAvailable = forecast && hasProjectedGoals(analytics);
  // A suspended card keeps the lines it had, so a stop and a resume never change its height.
  const placedAnalytics = place === "scheduled" && (!scheduleNote || group === "live") ? (game.pregameAnalytics ?? analytics) : null;
  const placedWinPair = pregameWinPair(placedAnalytics) != null;
  const pregame = {
    winPair: placedWinPair,
    edge: placedWinPair && hasEdge(placedAnalytics),
    projectedGoals: hasProjectedGoals(placedAnalytics),
  };
  const xgAvailable = Boolean(
    group !== "scheduled" &&
      (group === "final" || isFreshLiveMetric(analytics?.xgUpdatedAt)) &&
      typeof analytics?.awayXg === "number" &&
      typeof analytics.homeXg === "number",
  );
  const shotsAvailable = Boolean(
    group !== "scheduled" &&
      (group === "final" || isFreshLiveMetric(analytics?.shotsUpdatedAt)) &&
      typeof analytics?.awayShotsOnGoal === "number" &&
      typeof analytics.homeShotsOnGoal === "number",
  );
  const starterAvailable = Boolean(
    group !== "final" &&
      (analytics?.awayStarter?.name || analytics?.homeStarter?.name),
  );
  const predictionLabel = winPair
    ? `, pregame win probability ${awayTeam.abbrev} ${winPair.awayPercent} percent, ${homeTeam.abbrev} ${winPair.homePercent} percent${
        winPair.pick === "tie" ? ", even" : ""
      }${
        edgeAvailable
          ? `, model vs market edge ${analytics!.edgeTeamAbbreviation} ${
              analytics!.edgePercentagePoints! > 0 ? "+" : ""
            }${analytics!.edgePercentagePoints!.toFixed(1)} percentage points`
          : ""
      }`
    : predictionUnavailable
      ? ", FHFH prediction unavailable"
      : "";
  const spokenState = staleAt
    ? `score not updated since ${formatLocalStartTime(staleAt)}`
    : stateLabel;
  const matchupLabel = `${awayTeam.abbrev} at ${homeTeam.abbrev}, ${spokenState}${predictionLabel}`;

  return {
    game,
    homeTeam,
    awayTeam,
    group,
    broadcast,
    stateLabel,
    scheduleNote,
    staleLabel,
    place,
    pregame,
    periodLabel,
    clock,
    analytics,
    winPair,
    edgeAvailable,
    probabilitiesAvailable,
    predictionUnavailable,
    projectedGoalsAvailable,
    xgAvailable,
    shotsAvailable,
    starterAvailable,
    matchupLabel,
  };
};
