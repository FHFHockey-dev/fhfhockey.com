// @ts-nocheck
// PATH: web/pages/game/[gameId].tsx
import type { GetServerSideProps } from "next";
import { useRouter } from "next/router";
import { useEffect, useState, useMemo } from "react";
import Fetch from "lib/cors-fetch";
import { listOf, shown, starText, textOf } from "components/GamePage/finishedGame";
import { gameStartText } from "components/GamePage/gameStart";
import { teamsInfo } from "lib/teamsInfo";
import PoissonDistributionChart from "components/PoissonDistributionChart";
import Image from "next/image";
import styles from "./GamePage.module.scss";
import Link from "next/link";
import GamePreview from "components/GamePreview/GamePreview";
import LiveGameComparison from "components/GamePage/LiveGameComparison";
import { getScheduleNote, isFinalGameState } from "components/HomePage/homepageGameFormatting";

function deriveSeasonIdFromGameDate(gameDateLike) {
  const parsedDate = gameDateLike ? new Date(gameDateLike) : new Date();
  const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
  const year = safeDate.getUTCFullYear();
  const month = safeDate.getUTCMonth();
  const seasonStartYear = month >= 8 ? year : year - 1;
  return `${seasonStartYear}${seasonStartYear + 1}`;
}

function formatGoalieSavePct(value) {
  if (value == null || Number.isNaN(Number(value))) return "-";
  return Number(value).toFixed(3).replace(/^0+/, "");
}

export default function Page() {
  const router = useRouter();
  const gameId =
    typeof router.query.gameId === "string" ? router.query.gameId : undefined;
  return <GamePage key={gameId} gameId={gameId} />;
}

type RequestStatus = "loading" | "ready" | "empty" | "error";

function GamePage({ gameId }: { gameId?: string }) {
  const [gameDetails, setGameDetails] = useState(null);
  const [gameLandingDetails, setGameLandingDetails] = useState(null); // Added state for game landing details
  const [gameDetailsStatus, setGameDetailsStatus] = useState<RequestStatus>("loading");
  const [gameLandingStatus, setGameLandingStatus] = useState<RequestStatus>("loading");
  const [retryCount, setRetryCount] = useState(0);
  // When each answer arrived. A game in progress shows the older of the two.
  const [loadedAt, setLoadedAt] = useState<{ boxscore?: string; landing?: string }>({});
  const [homeTeamStats, setHomeTeamStats] = useState({});
  const [awayTeamStats, setAwayTeamStats] = useState({});
  const [homeTeamPowerPlayStats, setHomeTeamPowerPlayStats] = useState({});
  const [awayTeamPowerPlayStats, setAwayTeamPowerPlayStats] = useState({});

  useEffect(() => {
    if (!gameId) return;
    let active = true;
    const isCurrent = () => active;
    setGameDetailsStatus("loading");
    setGameLandingStatus("loading");

    async function fetchGameDetails() {
      const endpointURL = `https://api-web.nhle.com/v1/gamecenter/${gameId}/boxscore`;
      try {
        const res = await Fetch(endpointURL);
        if (!res.ok) throw new Error(`Game details request failed (${res.status})`);
        const response = await res.json();
        if (!active) return;
        if (!response?.homeTeam?.abbrev || !response?.awayTeam?.abbrev) {
          setGameDetailsStatus("empty");
          return;
        }
        const seasonId =
          String(response?.season ?? response?.seasonId ?? "").trim() ||
          deriveSeasonIdFromGameDate(response?.gameDate);
        setGameDetails(response);
        setLoadedAt((times) => ({ ...times, boxscore: new Date().toISOString() }));
        setGameDetailsStatus("ready");
        fetchTeamStats(response.homeTeam.abbrev, "home", seasonId, isCurrent);
        fetchTeamStats(response.awayTeam.abbrev, "away", seasonId, isCurrent);
        fetchPowerPlayStats(response.homeTeam.abbrev, "home", seasonId, isCurrent);
        fetchPowerPlayStats(response.awayTeam.abbrev, "away", seasonId, isCurrent);
      } catch (error) {
        if (!active) return;
        setGameDetailsStatus("error");
        console.error("Error fetching game details:", error);
      }
    }

    async function fetchGameLandingDetails() {
      const landingURL = `https://api-web.nhle.com/v1/gamecenter/${gameId}/landing`;
      try {
        const res = await Fetch(landingURL);
        if (!res.ok) throw new Error(`Game landing request failed (${res.status})`);
        const landingResponse = await res.json();
        if (!active) return;
        if (
          typeof landingResponse?.gameState !== "string" ||
          !landingResponse.gameState.trim()
        ) {
          setGameLandingStatus("empty");
          return;
        }
        setGameLandingDetails(landingResponse); // Update state with fetched game landing details
        setLoadedAt((times) => ({ ...times, landing: new Date().toISOString() }));
        setGameLandingStatus("ready");
      } catch (error) {
        if (!active) return;
        setGameLandingStatus("error");
        console.error("Error fetching game landing details:", error);
      }
    }

    fetchGameDetails();
    fetchGameLandingDetails();
    return () => {
      active = false;
    };
  }, [gameId, retryCount]);

  async function fetchTeamStats(teamAbbreviation, teamType, seasonId, isCurrent) {
    const franchiseId = teamsInfo[teamAbbreviation]?.franchiseId;
    if (!franchiseId) return;

    const targetSeasonId = seasonId || deriveSeasonIdFromGameDate();
    const statsURL = `https://api.nhle.com/stats/rest/en/team/summary?isAggregate=false&isGame=false&sort=[{"property":"points","direction":"DESC"},{"property":"wins","direction":"DESC"},{"property":"teamId","direction":"ASC"}]&start=0&limit=50&factCayenneExp=gamesPlayed>=1&cayenneExp=franchiseId=${franchiseId} and gameTypeId=2 and seasonId<=${targetSeasonId} and seasonId>=${targetSeasonId}`;
    try {
      const response = await Fetch(statsURL).then((res) => res.json());
      if (!isCurrent()) return;
      const statsData = response.data[0] || {}; // Assuming the first object contains the relevant stats
      if (teamType === "home") {
        setHomeTeamStats(statsData);
      } else {
        setAwayTeamStats(statsData);
      }
    } catch (error) {
      if (!isCurrent()) return;
      console.error(`Error fetching ${teamType} team stats:`, error);
    }
  }

  async function fetchPowerPlayStats(teamAbbreviation, teamType, seasonId, isCurrent) {
    // Match the teamID from teamsInfo to fetch the correct stats
    const teamId = teamsInfo[teamAbbreviation]?.id;
    if (!teamId) return;

    const targetSeasonId = seasonId || deriveSeasonIdFromGameDate();
    const powerPlayStatsURL = `https://api.nhle.com/stats/rest/en/team/powerplay?isAggregate=false&isGame=false&sort=[{"property":"powerPlayPct","direction":"DESC"}]&start=0&limit=50&factCayenneExp=gamesPlayed>=1&cayenneExp=teamId=${teamId} and gameTypeId=2 and seasonId<=${targetSeasonId} and seasonId>=${targetSeasonId}`;
    try {
      const response = await Fetch(powerPlayStatsURL).then((res) => res.json());
      if (!isCurrent()) return;
      const powerPlayStats = response.data?.[0];
      if (!powerPlayStats) {
        console.error(`No power play stats found for teamId: ${teamId}`);
        return; // Early return if no stats found for the team
      }
      if (teamType === "home") {
        setHomeTeamPowerPlayStats(powerPlayStats);
      } else {
        setAwayTeamPowerPlayStats(powerPlayStats);
      }
    } catch (error) {
      if (!isCurrent()) return;
      console.error(`Error fetching ${teamType} team power play stats:`, error);
    }
  }

  const finishedTeamName = (team) => textOf(team.commonName) ?? textOf(team.abbrev);
  const homeTeamRecord = gameLandingDetails?.homeTeam?.record;
  const awayTeamRecord = gameLandingDetails?.awayTeam?.record;
  const summary = gameLandingDetails?.summary;
  const teamGameStats = listOf(summary?.teamGameStats);
  const threeStars = listOf(summary?.threeStars);
  const homeScratches = listOf(summary?.gameInfo?.homeTeam?.scratches);
  const awayScratches = listOf(summary?.gameInfo?.awayTeam?.scratches);
  const findTeamStat = (category) =>
    teamGameStats.find((stat) => stat.category === category);
  const hitsStat = findTeamStat("hits");
  const blockedShotsStat = findTeamStat("blockedShots");
  const penaltyMinutesStat = findTeamStat("pim");
  const faceoffStat = findTeamStat("faceoffWinningPctg");
  const powerPlayPctgStat = findTeamStat("powerPlayPctg");

  // Extract team abbreviations to access team colors
  const homeTeamAbbreviation = gameDetails?.homeTeam?.abbrev;
  const awayTeamAbbreviation = gameDetails?.awayTeam?.abbrev;

  // Access team colors using abbreviations
  const homeTeamColors = teamsInfo[homeTeamAbbreviation] || {};
  const awayTeamColors = teamsInfo[awayTeamAbbreviation] || {};

  const themeStyles = useMemo(() => {
    const fallbackPrimary = "var(--fhfh-primary-color)";
    const fallbackSecondary = "var(--fhfh-secondary-color)";
    const fallbackNeutral = "var(--fhfh-surface-base)";
    const fallbackAccent = "var(--fhfh-border-accent)";

    const safeColor = (value: string | undefined, fallback: string) =>
      typeof value === "string" && value.trim().length > 0 ? value : fallback;

    return {
      "--home-primary-color": safeColor(
        homeTeamColors.primaryColor,
        fallbackPrimary
      ),
      "--home-secondary-color": safeColor(
        homeTeamColors.secondaryColor,
        fallbackSecondary
      ),
      "--home-jersey-color": safeColor(
        homeTeamColors.jersey,
        fallbackNeutral
      ),
      "--home-accent-color": safeColor(
        homeTeamColors.accent,
        fallbackAccent
      ),
      "--home-alt-color": safeColor(homeTeamColors.alt, fallbackNeutral),
      "--away-primary-color": safeColor(
        awayTeamColors.primaryColor,
        fallbackPrimary
      ),
      "--away-secondary-color": safeColor(
        awayTeamColors.secondaryColor,
        fallbackSecondary
      ),
      "--away-jersey-color": safeColor(
        awayTeamColors.jersey,
        fallbackNeutral
      ),
      "--away-accent-color": safeColor(
        awayTeamColors.accent,
        fallbackAccent
      ),
      "--away-alt-color": safeColor(awayTeamColors.alt, fallbackNeutral)
    };
  }, [
    homeTeamColors.primaryColor,
    homeTeamColors.secondaryColor,
    homeTeamColors.jersey,
    homeTeamColors.accent,
    homeTeamColors.alt,
    awayTeamColors.primaryColor,
    awayTeamColors.secondaryColor,
    awayTeamColors.jersey,
    awayTeamColors.accent,
    awayTeamColors.alt
  ]);

  const homeTeam = gameDetails?.homeTeam;
  const awayTeam = gameDetails?.awayTeam;
  const normalizedState = (gameLandingDetails?.gameState || "")
    .toString()
    .toUpperCase();
  const isUpcoming = normalizedState === "FUT" || normalizedState === "PRE";
  // CRIT is the NHL's word for the closing minutes of a close game. A postponed, suspended or canceled game isn't live.
  const showLive =
    ["LIVE", "CRIT", "IN", "STARTED"].includes(normalizedState) &&
    !getScheduleNote(gameDetails) &&
    !getScheduleNote(gameLandingDetails);
  // The two answers are separate requests, so the game can end between them.
  const justEnded = showLive && isFinalGameState(gameDetails?.gameState);
  const isFinal =
    justEnded ||
    normalizedState === "FINAL" ||
    normalizedState === "OVER" ||
    normalizedState === "OFF" ||
    normalizedState === "F";
  const isLive =
    !justEnded &&
    (showLive ||
      normalizedState === "LIVE" ||
      normalizedState === "IN" ||
      normalizedState === "STARTED");
  const statusLabel =
    summary?.gameStatus?.detailedState ||
    (isFinal
      ? "Final"
      : isLive
        ? "In Progress"
        : isUpcoming
          ? "Scheduled"
          : normalizedState || "Game");

  const formattedStart = gameStartText(gameLandingDetails, gameDetails);

  const venueName =
    textOf(gameLandingDetails?.gameSchedule?.venue) ||
    textOf(summary?.gameInfo?.venue?.name) ||
    textOf(summary?.gameInfo?.venue) ||
    textOf(gameDetails?.venue) ||
    null;

  const broadcastInfo =
    listOf(gameLandingDetails?.gameSchedule?.tvBroadcasts)
      .map(
        (broadcast) =>
          textOf(broadcast.callLetters) || textOf(broadcast.network) || textOf(broadcast.source)
      )
      .filter(Boolean)
      .join(" • ") || null;

  const seriesSummary =
    summary?.gameStatus?.seriesStatusShort ||
    summary?.seriesSummary?.summary ||
    null;

  const attendanceValue = summary?.attendance;
  const attendanceDisplay =
    typeof attendanceValue === "number"
      ? `${attendanceValue.toLocaleString()} fans`
      : typeof attendanceValue === "string" && attendanceValue.trim().length > 0
        ? attendanceValue
        : null;

  const homeScore =
    typeof homeTeam?.score === "number" ? homeTeam.score : null;
  const awayScore =
    typeof awayTeam?.score === "number" ? awayTeam.score : null;
  const showScores =
    isFinal || isLive || (homeScore !== null || awayScore !== null);

  const renderGameHero = () => {
    const homeTeamName =
      textOf(homeTeam?.commonName) ||
      textOf(homeTeam?.teamName) ||
      textOf(homeTeam?.abbrev) ||
      "Home";
    const awayTeamName =
      textOf(awayTeam?.commonName) ||
      textOf(awayTeam?.teamName) ||
      textOf(awayTeam?.abbrev) ||
      "Away";
    const homeAbbrev = textOf(homeTeam?.abbrev) || "HOME";
    const awayAbbrev = textOf(awayTeam?.abbrev) || "AWAY";
    const homeScoreDisplay =
      showScores && homeScore !== null ? String(homeScore) : "—";
    const awayScoreDisplay =
      showScores && awayScore !== null ? String(awayScore) : "—";
    const heroMetaItems = [
      formattedStart,
      venueName,
      broadcastInfo
    ].filter(Boolean);
    const scoreboardMeta = showScores
      ? [textOf(statusLabel), textOf(seriesSummary), attendanceDisplay].filter(Boolean)
      : [
          formattedStart,
          textOf(statusLabel) || "Awaiting puck drop",
          textOf(seriesSummary),
          broadcastInfo
        ].filter(Boolean);

    const renderTeamCard = (side, teamName, abbrev, record, logo) => (
      <div
        className={`${styles["teamCard"]} ${side === "away" ? styles["teamCard--away"] : ""}`}
      >
        <div className={styles["teamCard__glow"]} />
        <div className={styles["teamCard__inner"]}>
          <div className={styles["teamCard__logoWrap"]}>
            {logo ? (
              <Image
                src={logo}
                alt={`${teamName} logo`}
                width={82}
                height={82}
                className={styles["teamCard__logo"]}
              />
            ) : (
              <span className={styles["teamCard__placeholder"]}>{abbrev}</span>
            )}
          </div>
          <div className={styles["teamCard__details"]}>
            <span className={styles["teamCard__abbr"]}>{abbrev}</span>
            <span className={styles["teamCard__name"]}>{teamName}</span>
            {textOf(record) ? (
              <span className={styles["teamCard__record"]}>{textOf(record)}</span>
            ) : null}
          </div>
        </div>
      </div>
    );

    return (
      <section className={styles["gameHero"]}>
        <div className={styles["gameHero__backdrop"]} />
        <header className={styles["gameHero__header"]}>
          <span
            className={`${styles.statusPill} ${
              isLive
                ? styles["is-live"]
                : isFinal
                  ? styles["is-final"]
                  : styles["is-scheduled"] || "is-scheduled"
            }`}
          >
            {textOf(statusLabel)}
          </span>
          {heroMetaItems.length ? (
            <div className={styles["gameHero__meta"]}>
              {heroMetaItems.map((item, index) => (
                <span
                  key={`${item}-${index}`}
                  className={styles["gameHero__metaItem"]}
                >
                  {item}
                </span>
              ))}
            </div>
          ) : null}
        </header>
        <div className={styles["gameHero__scoreboard"]}>
          {renderTeamCard(
            "home",
            homeTeamName,
            homeAbbrev,
            homeTeamRecord,
            textOf(homeTeam?.logo)
          )}
          <div
            className={`${styles["gameHero__score"]} ${
              showScores ? styles["gameHero__score--final"] : ""
            }`}
          >
            <div className={styles["gameHero__scoreGlyph"]}>
              {showScores ? (
                <>
                  <span className={styles["scoreValue"]}>
                    {homeScoreDisplay}
                  </span>
                  <span className={styles["scoreDivider"]}>:</span>
                  <span className={styles["scoreValue"]}>
                    {awayScoreDisplay}
                  </span>
                </>
              ) : (
                <span className={styles["scoreGlyph"]}>VS</span>
              )}
            </div>
            {scoreboardMeta.length ? (
              <div className={styles["gameHero__scoreMeta"]}>
                {scoreboardMeta.map((item, index) => (
                  <span
                    key={`${item}-${index}`}
                    className={styles["scoreMeta__item"]}
                  >
                    {item}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          {renderTeamCard(
            "away",
            awayTeamName,
            awayAbbrev,
            awayTeamRecord,
            textOf(awayTeam?.logo)
          )}
        </div>
      </section>
    );
  };

  const StatRow = ({
    statLabel,
    homeStat,
    awayStat,
    isLowerBetter = false
  }) => {
    const normalizeValue = (value) => {
      if (value === null || value === undefined) return 0;
      if (typeof value === "number") {
        return Number.isFinite(value) ? value : 0;
      }
      const parsed = parseFloat(String(value).replace(/[^\d.-]/g, ""));
      return Number.isFinite(parsed) ? parsed : 0;
    };

    const homeValue = normalizeValue(homeStat);
    const awayValue = normalizeValue(awayStat);

    let advantageTeam: "home" | "away" | "tie" = "tie";
    if (homeValue !== awayValue) {
      const isHomeAhead = isLowerBetter
        ? homeValue < awayValue
        : homeValue > awayValue;
      advantageTeam = isHomeAhead ? "home" : "away";
    }

    const { homePercentage } = calculatePercentage(homeValue, awayValue);
    const advantageClass =
      advantageTeam !== "tie" ? `is-${advantageTeam}` : "is-tie";

    return (
      <div className={`${styles.statRow} ${styles[advantageClass]}`}>
        <div className={styles["statRowHeader"]}>
          <span
            className={`${styles["statValue"]} ${styles["statValue--home"]}`}
          >
            {homeStat ?? "—"}
          </span>
          <span className={styles["statLabel"]}>{statLabel}</span>
          <span
            className={`${styles["statValue"]} ${styles["statValue--away"]}`}
          >
            {awayStat ?? "—"}
          </span>
        </div>
        <div
          className={styles["comparisonBar"]}
          style={{ "--home-share": `${homePercentage}` }}
          data-winner={advantageTeam}
        />
      </div>
    );
  };

  const calculatePercentage = (homeStat, awayStat) => {
    const safeHome = Number.isFinite(homeStat) ? homeStat : 0;
    const safeAway = Number.isFinite(awayStat) ? awayStat : 0;
    const total = safeHome + safeAway;
    if (total <= 0) {
      return { homePercentage: 50, awayPercentage: 50 };
    }
    const homePercentage = (safeHome / total) * 100;
    const awayPercentage = 100 - homePercentage;
    return { homePercentage, awayPercentage };
  };

  const formatRate = (
    numerator?: number | null,
    denominator?: number | null,
    multiplier = 1,
    digits = 1,
    suffix = ""
  ) => {
    const num =
      typeof numerator === "number" ? numerator : Number(numerator ?? 0);
    const den =
      typeof denominator === "number" ? denominator : Number(denominator ?? 0);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) {
      return "-";
    }
    const value = (num / den) * multiplier;
    return Number.isFinite(value) ? `${value.toFixed(digits)}${suffix}` : "-";
  };

  const formatSavePercentage = (
    goalsAgainst?: number | null,
    shotsAgainst?: number | null
  ) => {
    const shots =
      typeof shotsAgainst === "number" ? shotsAgainst : Number(shotsAgainst);
    const goals =
      typeof goalsAgainst === "number" ? goalsAgainst : Number(goalsAgainst);
    if (!Number.isFinite(shots) || !Number.isFinite(goals) || shots === 0) {
      return "-";
    }
    const pct = 1 - goals / shots;
    if (!Number.isFinite(pct)) {
      return "-";
    }
    return `${pct.toFixed(3).replace(/^0+/, "")}%`;
  };

  const formatNumber = (
    value?: number | null,
    digits = 1,
    suffix = ""
  ) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return "-";
    }
    return `${value.toFixed(digits)}${suffix}`;
  };

  const formatPercentValue = (
    value?: number | null,
    digits = 1
  ) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return "-";
    }
    return `${(value * 100).toFixed(digits)}%`;
  };

  ///////////////////////// CHART STUFF //////////////////////////////

  const chartData = useMemo(() => {
    // Ensure default values (like 0 or empty strings) are consistent
    const homeTeamAbbrev = gameDetails?.homeTeam?.abbrev || "";
    const awayTeamAbbrev = gameDetails?.awayTeam?.abbrev || "";
    const homeLogo = gameDetails?.homeTeam?.logo || "";
    const awayLogo = gameDetails?.awayTeam?.logo || "";

    // Use nullish coalescing (??) or || to provide defaults safely
    return [
      {
        team: homeTeamAbbrev,
        logo: homeLogo,
        // IMPORTANT: Use the correct fields for the Poisson calculation
        homeExpectedGoals: homeTeamStats?.goalsForPerGame ?? 0, // Assuming this is the intended value
        // Include other stats needed by the component, defaulting to 0 or appropriate value
        goalsForPerGame: homeTeamStats?.goalsForPerGame ?? 0,
        goalsAgainstPerGame: homeTeamStats?.goalsAgainstPerGame ?? 0,
        shotsForPerGame: homeTeamStats?.shotsForPerGame ?? 0,
        shotsAgainstPerGame: homeTeamStats?.shotsAgainstPerGame ?? 0,
        powerPlayPercentage: homeTeamPowerPlayStats?.powerPlayPct ?? 0,
        penaltyKillPercentage: homeTeamStats?.penaltyKillPct ?? 0,
        powerPlayGoalsPerGame: homeTeamPowerPlayStats?.ppGoalsPerGame ?? 0,
        powerPlayOpportunitesPerGame:
          homeTeamPowerPlayStats?.ppOpportunitiesPerGame ?? 0,
        shGoalsAgainstPerGame:
          homeTeamPowerPlayStats?.shGoalsAgainstPerGame ?? 0,
        seasonSeriesWins:
          gameLandingDetails?.matchup?.seasonSeriesWins?.homeTeamWins ?? 0
      },
      {
        team: awayTeamAbbrev,
        logo: awayLogo,
        // IMPORTANT: Use the correct fields for the Poisson calculation
        awayExpectedGoals: awayTeamStats?.goalsForPerGame ?? 0, // Assuming this is the intended value
        // Include other stats needed by the component, defaulting to 0 or appropriate value
        goalsForPerGame: awayTeamStats?.goalsForPerGame ?? 0,
        goalsAgainstPerGame: awayTeamStats?.goalsAgainstPerGame ?? 0,
        shotsForPerGame: awayTeamStats?.shotsForPerGame ?? 0,
        shotsAgainstPerGame: awayTeamStats?.shotsAgainstPerGame ?? 0,
        powerPlayPercentage: awayTeamPowerPlayStats?.powerPlayPct ?? 0,
        penaltyKillPercentage: awayTeamStats?.penaltyKillPct ?? 0,
        powerPlayGoalsPerGame: awayTeamPowerPlayStats?.ppGoalsPerGame ?? 0,
        powerPlayOpportunitesPerGame:
          awayTeamPowerPlayStats?.ppOpportunitiesPerGame ?? 0,
        shGoalsAgainstPerGame:
          awayTeamPowerPlayStats?.shGoalsAgainstPerGame ?? 0,
        seasonSeriesWins:
          gameLandingDetails?.matchup?.seasonSeriesWins?.awayTeamWins ?? 0
      }
    ];
  }, [
    // List ALL state variables used inside this useMemo block
    gameDetails,
    homeTeamStats,
    awayTeamStats,
    homeTeamPowerPlayStats,
    awayTeamPowerPlayStats,
    gameLandingDetails
  ]);


  const isDataLoaded = useMemo(
    () =>
      !!(
        gameDetails && // Check for truthiness
        homeTeamStats &&
        Object.keys(homeTeamStats).length > 0 && // Check if object is not empty
        awayTeamStats &&
        Object.keys(awayTeamStats).length > 0 &&
        homeTeamPowerPlayStats &&
        Object.keys(homeTeamPowerPlayStats).length > 0 &&
        awayTeamPowerPlayStats &&
        Object.keys(awayTeamPowerPlayStats).length > 0 &&
        // Ensure the specific data needed by chartData has non-default values if possible
        chartData[0]?.team &&
        chartData[1]?.team && // e.g., check if team names are loaded
        chartData[0]?.homeExpectedGoals !== 0 && // Check if key stats are loaded
        chartData[1]?.awayExpectedGoals !== 0
      ),
    [
      gameDetails,
      homeTeamStats,
      awayTeamStats,
      homeTeamPowerPlayStats,
      awayTeamPowerPlayStats,
      chartData
    ]
  ); // Recalculate when dependencies change

  const isLoading = gameDetailsStatus === "loading" || gameLandingStatus === "loading";
  const hasError = gameDetailsStatus === "error" || gameLandingStatus === "error";
  const hasEmptyResponse = gameDetailsStatus === "empty" || gameLandingStatus === "empty";
  const requestFeedback = (
    <>
      {isLoading ? <p role="status">Loading game details...</p> : null}
      {hasError ? (
        <p role="alert">
          {gameDetails
            ? "Some game details could not be loaded. Showing available details."
            : "Game details could not be loaded. Please try again."}
        </p>
      ) : !isLoading && hasEmptyResponse ? (
        <p role="status">
          {gameDetails
            ? "Some game details are not available. Showing available details."
            : "Game details are not available."}
        </p>
      ) : null}
      {hasError || hasEmptyResponse || (isLoading && retryCount > 0) ? (
        <button
          type="button"
          disabled={isLoading}
          onClick={() => setRetryCount((count) => count + 1)}
        >
          {isLoading && retryCount > 0 ? "Retrying..." : "Retry"}
        </button>
      ) : null}
    </>
  );

  if (
    gameLandingDetails?.gameState === "FUT" ||
    gameLandingDetails?.gameState === "PRE"
  ) {
    return (
      <div className={styles["game-page"]} style={themeStyles}>
        {requestFeedback}
        {gameDetails ? (
          <>
            {renderGameHero()}

            <section className={styles["gameContent"]}>
              <div className={styles["previewWorkspace"]}>
                <GamePreview
                  gameId={gameId as string}
                  gameContext={{
                    gameDate: gameDetails.gameDate,
                    awayTeam: gameDetails.awayTeam,
                    homeTeam: gameDetails.homeTeam
                  }}
                />
              </div>
            </section>
          </>
        ) : null}
      </div>
    );
  } else if (
    gameLandingDetails?.gameState === "OFF" ||
    gameLandingDetails?.gameState === "OVER" ||
    gameLandingDetails?.gameState === "FINAL"
  ) {
    return (
      <div className={styles["gameOverPage"]} style={themeStyles}>
        {requestFeedback}
        {gameDetails ? (
          <>
            {renderGameHero()}

            <section className={styles["gameContent"]}>
              <div className={styles["gameOverPageContainer"]}>
                <div className={styles["gameOverFlexContainer"]}>
                  <div className={styles["gameOverStatsContainer"]}>
                    <div className={styles["GOtable"]}>
                      <table>
                        <thead className={styles["gameOverHeader"]}>
                          <tr>
                            <th className={styles["GOTLHcell"]}>
                              {textOf(gameDetails.homeTeam.logo) ? (
                                <Image
                                  className={styles["GOteamLogoHome"]}
                                  src={textOf(gameDetails.homeTeam.logo)}
                                  alt={`${finishedTeamName(gameDetails.homeTeam)} logo`}
                                  width={75}
                                  height={75}
                                />
                              ) : null}
                            </th>
                            <th className={styles["GOgameDetailsCell"]}>
                              Game Details
                            </th>
                            <th className={styles["GOTLAcell"]}>
                              {textOf(gameDetails.awayTeam.logo) ? (
                                <Image
                                  className={styles["GOteamLogoAway"]}
                                  src={textOf(gameDetails.awayTeam.logo)}
                                  alt={`${finishedTeamName(gameDetails.awayTeam)} logo`}
                                  width={75}
                                  height={75}
                                />
                              ) : null}
                            </th>
                          </tr>
                        </thead>

                        <tbody>
                          <tr>
                            <td>{shown(gameDetails.homeTeam.sog)}</td>
                            <td>SOG</td>
                            <td>{shown(gameDetails.awayTeam.sog)}</td>
                          </tr>
                          <tr>
                            <td>{shown(hitsStat?.homeValue) ?? "N/A"}</td>
                            <td>HIT</td>
                            <td>{shown(hitsStat?.awayValue) ?? "N/A"}</td>
                          </tr>
                          <tr>
                            <td>{shown(blockedShotsStat?.homeValue) ?? "N/A"}</td>
                            <td>BLK</td>
                            <td>{shown(blockedShotsStat?.awayValue) ?? "N/A"}</td>
                          </tr>
                          <tr>
                            <td>{shown(penaltyMinutesStat?.homeValue) ?? "N/A"}</td>
                            <td>PIM</td>
                            <td>{shown(penaltyMinutesStat?.awayValue) ?? "N/A"}</td>
                          </tr>
                          <tr>
                            <td>
                              {faceoffStat?.homeValue != null
                                ? `${(faceoffStat.homeValue * 100).toFixed(2)}%`
                                : "N/A"}
                            </td>
                            <td>FO%</td>
                            <td>
                              {faceoffStat?.awayValue != null
                                ? `${(faceoffStat.awayValue * 100).toFixed(2)}%`
                                : "N/A"}
                            </td>
                          </tr>
                          <tr>
                            <td>
                              {powerPlayPctgStat?.homeValue != null
                                ? `${(powerPlayPctgStat.homeValue * 100).toFixed(2)}%`
                                : "N/A"}
                            </td>
                            <td>PPG</td>
                            <td>
                              {powerPlayPctgStat?.awayValue != null
                                ? `${(powerPlayPctgStat.awayValue * 100).toFixed(2)}%`
                                : "N/A"}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div className={styles["threeStarsContainer"]}>
                    <div className={styles["threeStarsHeader"]}>
                      <span>Three Stars of the Game</span>
                    </div>
                    {threeStars.map((star, index) => {
                      const { name, line, role } = starText(star), headshot = textOf(star.headshot);
                      return (
                        <div className={styles["starRow"]} key={index}>
                          {headshot ? (
                            <Image
                              src={headshot}
                              alt={name ? `${name}\'s headshot` : ""}
                              width={75}
                              height={75}
                            />
                          ) : null}
                          <div className={styles["starStats"]}>
                            {line ? <div>{line}</div> : null}
                            <div>{role}</div>
                          </div>
                          {name ? (
                            <span className={styles["starName"]}>{name}</span>
                          ) : null}{" "}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
              <div className={styles["gameOverScratchesContainer"]}>
                <div className={styles["GOscratches"]}>
                  <div className={styles["GOscratchHeader"]}>
                    <span>Scratches</span>
                  </div>
                  <div className={styles["GOscratchDetails"]}>
                    <div className={styles["GOhomeScratches"]}>
                      <div className={styles["GOscratchHomeHeader"]}>
                        <span>{finishedTeamName(gameDetails.homeTeam)}</span>
                      </div>
                      {homeScratches.map((player) => (
                        <span
                          className={styles["scratchesName"]}
                          key={player.id}
                        >
                          -{" "}
                          {[textOf(player.firstName), textOf(player.lastName)].filter(Boolean).join(" ")}
                          <br />
                        </span>
                      ))}
                    </div>

                    <div className={styles["GOawayScratches"]}>
                      <div className={styles["GOscratchAwayHeader"]}>
                        <span>{finishedTeamName(gameDetails.awayTeam)}</span>
                      </div>
                      {awayScratches.map((player) => (
                        <span
                          className={styles["scratchesName"]}
                          key={player.id}
                        >
                          -{" "}
                          {[textOf(player.firstName), textOf(player.lastName)].filter(Boolean).join(" ")}
                          <br />
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </>
        ) : null}
      </div>
    );
  } else if (showLive) {
    return (
      <div className={styles["game-page"]} style={themeStyles}>
        {requestFeedback}
        {gameDetails ? (
          <>
            {renderGameHero()}

            <section className={styles["gameContent"]}>
              <LiveGameComparison
                boxscore={gameDetails}
                landing={gameLandingDetails}
                homeName={homeTeam.commonName?.default || homeTeam.abbrev}
                awayName={awayTeam.commonName?.default || awayTeam.abbrev}
                loadedAt={[loadedAt.boxscore, loadedAt.landing].filter(Boolean).sort()[0] ?? null}
                justEnded={justEnded}
              />
            </section>
          </>
        ) : null}
      </div>
    );
  } else {
    return (
      <div className={styles["game-page"]} style={themeStyles}>
        {requestFeedback}
        {gameDetails ? renderGameHero() : null}
        {!isLoading && !hasError && !hasEmptyResponse ? (
          <p>Game details are not available.</p>
        ) : null}
      </div>
    );
  }
}

export const getServerSideProps: GetServerSideProps = async () => ({
  props: {}
});
