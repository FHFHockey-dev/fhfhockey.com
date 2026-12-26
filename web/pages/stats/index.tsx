// /pages/StatsPage.tsx

import React, { useState, useEffect, useRef, useMemo } from "react";
import styles from "styles/Stats.module.scss";
import LeaderboardCategory from "components/StatsPage/LeaderboardCategory";
import LeaderboardCategoryBSH from "components/StatsPage/LeaderboardCategoryBSH";
import LeaderboardCategoryGoalie from "components/StatsPage/LeaderboardCategoryGoalie";
import MobileTeamList from "components/StatsPage/MobileTeamList";
import MobileTabInterface from "components/StatsPage/MobileTabInterface";
import GoalieShareChart from "components/GoalieShareChart";
import { StatsProps, SkaterPosition } from "lib/NHL/statsPageTypes";
import {
  describeGoalieQualifier,
  fetchStatsData,
  GoalieQualifier
} from "lib/NHL/statsPageFetch";
import PlayerSearchBar from "components/StatsPage/PlayerSearchBar";
import OptimizedImage from "components/common/OptimizedImage";
import Link from "next/link";
import { NextSeo } from "next-seo";
import supabase from "lib/supabase";
import { fallbackTeamLogo } from "lib/images";
import { getCurrentSeason } from "lib/NHL/client";
import {
  getTeamAbbreviationById,
  getTeamInfoById,
  teamsInfo
} from "lib/teamsInfo";
import {
  getCurrentSeason as getServerCurrentSeason,
  getTeams
} from "lib/NHL/server";

interface TeamListItem {
  team_id: number;
  name: string;
  abbreviation: string;
}

type PositionFilter = "all" | SkaterPosition | "G";

interface QuickStat {
  label: string;
  value: string | number;
  subtitle?: string;
  category?: string;
}

interface TeamColors {
  primary: string;
  secondary: string;
  jersey: string;
  accent: string;
  alt: string;
}

interface ActiveGradient {
  id: string;
  colors: TeamColors;
  opacity: number;
  fadeState: "fadeIn" | "active" | "fadeOut";
  createdAt: number;
}

export default function StatsPage({
  skaterSeasonLabel = "Season",
  goalieSeasonLabel = "Season",
  pointsLeaders: allPointsLeaders,
  goalsLeaders: allGoalsLeaders,
  pppLeaders: allPppLeaders,
  bshLeaders: allBshLeaders,
  skaterLeadersByPosition = {},
  goalieLeadersWins: allGoalieLeadersWins,
  goalieLeadersSavePct: allGoalieLeadersSavePct,
  goalieLeadersGAA: allGoalieLeadersGAA,
  goalieLeadersQS: allGoalieLeadersQS,
  goalieQualifier,
  teams = []
}: StatsProps & { teams: TeamListItem[]; goalieQualifier?: GoalieQualifier }) {
  // Dev logging wrapper (suppressed in production)
  const debugLog = (...args: any[]) => {
    if (process.env.NODE_ENV !== "production") {
      console.log(...args);
    }
  };
  const [selectedFilter, setSelectedFilter] = useState<PositionFilter>("all");
  const showSkaters = selectedFilter !== "G";
  const showGoalies = selectedFilter === "all" || selectedFilter === "G";
  const { pointsLeaders, goalsLeaders, pppLeaders, bshLeaders } =
    selectedFilter === "all"
      ? {
          pointsLeaders: allPointsLeaders,
          goalsLeaders: allGoalsLeaders,
          pppLeaders: allPppLeaders,
          bshLeaders: allBshLeaders
        }
      : (selectedFilter !== "G" && skaterLeadersByPosition[selectedFilter]) || {
          pointsLeaders: [],
          goalsLeaders: [],
          pppLeaders: [],
          bshLeaders: []
        };
  const goalieLeadersWins = showGoalies ? allGoalieLeadersWins : [];
  const goalieLeadersSavePct = showGoalies ? allGoalieLeadersSavePct : [];
  const goalieLeadersGAA = showGoalies ? allGoalieLeadersGAA : [];
  const goalieLeadersQS = showGoalies ? allGoalieLeadersQS : [];
  const goalieQualifierNote = goalieQualifier
    ? describeGoalieQualifier(goalieQualifier)
    : undefined;
  const goalieRateEmptyMessage =
    goalieQualifier?.status === "unknown"
      ? "Withheld: qualifier unknown."
      : "No goalie data available.";
  const [activeTeamColors, setActiveTeamColors] = useState<TeamColors | null>(
    null
  );
  const [hoveredTeam, setHoveredTeam] = useState<string | null>(null);
  const [animationState, setAnimationState] = useState<
    "resting" | "triggered" | "triggeredAlt"
  >("resting");
  const [lastTriggeredTeam, setLastTriggeredTeam] = useState<string | null>(
    null
  );
  // New state for teams grid morphing
  const [teamsGridState, setTeamsGridState] = useState<
    "expanded" | "collapsed"
  >("expanded");
  // Mobile detection state
  const [isMobile, setIsMobile] = useState(false);

  const hoverTimeoutRef = useRef<NodeJS.Timeout>();
  const mouseLeaveTimeoutRef = useRef<NodeJS.Timeout>();
  // Removed scrollTimeoutRef: using localized timeout handles within effects to avoid lint warnings

  const handleTeamMouseEnter = (teamAbbreviation: string) => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
    }
    if (mouseLeaveTimeoutRef.current) {
      clearTimeout(mouseLeaveTimeoutRef.current);
    }

    setHoveredTeam(teamAbbreviation);

    hoverTimeoutRef.current = setTimeout(() => {
      const teamInfo = teamsInfo[teamAbbreviation];
      if (!teamInfo) return;

      if (
        teamAbbreviation !== lastTriggeredTeam ||
        animationState === "resting"
      ) {
        if (animationState === "resting" || animationState === "triggeredAlt") {
          setAnimationState("triggered");
        } else {
          setAnimationState("triggeredAlt");
        }
        setLastTriggeredTeam(teamAbbreviation);
      }

      setActiveTeamColors({
        primary: teamInfo.primaryColor,
        secondary: teamInfo.secondaryColor,
        jersey: teamInfo.jersey,
        accent: teamInfo.accent,
        alt: teamInfo.alt
      });
    }, 200);
  };

  const handleTeamMouseLeave = () => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
    }

    setHoveredTeam(null);

    mouseLeaveTimeoutRef.current = setTimeout(() => {
      setActiveTeamColors(null);
    }, 500);
  };

  useEffect(() => {
    // Cleanup on unmount: snapshot ref values once to satisfy exhaustive-deps guidance
    return () => {
      const hoverTimeout = hoverTimeoutRef.current;
      const leaveTimeout = mouseLeaveTimeoutRef.current;
      if (hoverTimeout) clearTimeout(hoverTimeout);
      if (leaveTimeout) clearTimeout(leaveTimeout);
    };
  }, []);

  const generateTeamColorStyles = (): React.CSSProperties => {
    if (!activeTeamColors) {
      return {};
    }

    return {
      "--team-primary": activeTeamColors.primary,
      "--team-secondary": activeTeamColors.secondary,
      "--team-jersey": activeTeamColors.jersey,
      "--team-accent": activeTeamColors.accent,
      "--team-alt": activeTeamColors.alt
    } as React.CSSProperties;
  };

  const quickStats: QuickStat[] = [
    {
      label: "Points Leader",
      value: pointsLeaders[0]?.points ?? "—",
      subtitle: pointsLeaders[0]?.fullName ?? "No leaders available",
      category: "scoring"
    },
    {
      label: "Goals Leader",
      value: goalsLeaders[0]?.goals ?? "—",
      subtitle: goalsLeaders[0]?.fullName ?? "No leaders available",
      category: "scoring"
    },
    {
      label: "Save Percentage",
      value: goalieLeadersSavePct[0]?.save_pct != null
        ? goalieLeadersSavePct[0].save_pct.toFixed(3).replace(/^0/, "")
        : "—",
      subtitle: goalieLeadersSavePct[0]?.fullName ?? "No leaders available",
      category: "goaltending"
    }
  ];

  // Accessible filter options definition
  const filterOptions = useMemo<Array<{ key: PositionFilter; label: string }>>(
    () => [
      { key: "all", label: "All Players" },
      { key: "C", label: "Center" },
      { key: "LW", label: "Left Wing" },
      { key: "RW", label: "Right Wing" },
      { key: "D", label: "Defense" },
      { key: "G", label: "Goalie" }
    ],
    []
  );

  const selectedFilterIndex = filterOptions.findIndex(
    (f) => f.key === selectedFilter
  );
  const selectedFilterLabel = filterOptions[selectedFilterIndex]?.label;
  const skaterEmptyMessage = showSkaters
    ? selectedFilter === "all"
      ? "No skater leaders available for this season."
      : `No ${selectedFilterLabel?.toLowerCase()} leaders available for this season.`
    : "Select All Players or a skater position to view skater leaders.";

  const onFilterKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(e.key))
      return;
    e.preventDefault();
    if (selectedFilterIndex === -1) return;
    const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      (selectedFilterIndex + dir + filterOptions.length) % filterOptions.length;
    setSelectedFilter(filterOptions[nextIndex].key);
    e.currentTarget
      .querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIndex]?.focus();
  };

  // Mobile shows the teams as one swipeable logo strip from the start. The old
  // scroll morph collapsed the grid, which shortened the page, pulled scrollY
  // back under the expand threshold and re-expanded it.
  useEffect(() => {
    // Back to the full grid when a phone is turned sideways or the window widens.
    setTeamsGridState(isMobile ? "collapsed" : "expanded");
  }, [isMobile]);

  // Mobile detection hook
  useEffect(() => {
    const checkIsMobile = () => {
      setIsMobile(window.innerWidth <= 480);
    };

    // Check on mount
    checkIsMobile();

    // Add resize listener
    window.addEventListener("resize", checkIsMobile);

    return () => {
      window.removeEventListener("resize", checkIsMobile);
    };
  }, []);

  return (
    <div className={styles.container}>
      <NextSeo
        title="NHL Player & Team Stats for Fantasy Hockey | FHFH"
        description="Explore NHL scoring and goalie leaderboards, player game logs, and team statistics to inform your fantasy hockey decisions."
      />
      {/* Skip link for keyboard users */}
      {/* Page title leads the page, above the team picker; named region so it sits in a landmark */}
      <section className={styles.pageHeader} aria-labelledby="stats-page-title">
        <a href="#main-content" className={styles.skipLink}>
          Skip to main content
        </a>
        <h1 id="stats-page-title" className={styles.pageTitle}>Player &amp; Team Stats</h1>
        <p className={styles.pageSubtitle}>
          NHL scoring leaders, goalie statistics, and team performance
        </p>
        {/* Desktop: search sits in the header. Phones keep the sticky bar below the logo strip. */}
        {!isMobile && (
          <div className={styles.headerSearch}>
            <PlayerSearchBar />
          </div>
        )}
      </section>
      {/* Conditional Teams Grid - Mobile vs Desktop */}
      {isMobile ? (
        <MobileTeamList
          teams={teams}
          hoveredTeam={hoveredTeam}
          teamsGridState={teamsGridState}
          activeTeamColors={activeTeamColors}
          animationState={animationState}
          onTeamMouseEnter={handleTeamMouseEnter}
          onTeamMouseLeave={handleTeamMouseLeave}
          generateTeamColorStyles={generateTeamColorStyles}
        />
      ) : (
        // Desktop Teams Grid (existing implementation)
        <div
          className={`${styles.teamSelectheader} ${styles[teamsGridState]}`}
          role="region"
          aria-label="Select an NHL team"
        >
          <div className={styles.teamsGridContainer}>
            <h2 className={styles.teamsTitle}>
              <span className={styles.titleAccent}>NHL Teams</span>
            </h2>

            <div
              className={`${styles.teamsSection} ${
                activeTeamColors ? styles.teamsSectionActive : ""
              } ${
                animationState === "triggered"
                  ? styles.teamsSectionTriggered
                  : animationState === "triggeredAlt"
                    ? styles.teamsSectionTriggeredAlt
                    : ""
              }`}
              style={generateTeamColorStyles()}
              onMouseLeave={handleTeamMouseLeave}
            >
              <div className={styles.teamNameHeader}>
                <span className={styles.teamNameText}>
                  {hoveredTeam
                    ? teams.find((team) => team.abbreviation === hoveredTeam)
                        ?.name || hoveredTeam
                    : ""}
                </span>
              </div>
              {/* Desktop team grid with containers and abbreviations */}
              <nav className={styles.teamList} aria-label="Teams">
                {teams.map((team) => (
                  <Link
                    // team_id is the canonical unique identifier; previously used non-existent team.id
                    key={team.team_id ?? team.abbreviation}
                    href={`/stats/team/${team.abbreviation}`}
                    className={`${styles.teamListItem} ${
                      hoveredTeam && hoveredTeam !== team.abbreviation
                        ? styles.teamListItemBlurred
                        : ""
                    }`}
                    title={team.name}
                    onMouseEnter={() => handleTeamMouseEnter(team.abbreviation)}
                  >
                    <div className={styles.teamLogoContainer}>
                      <OptimizedImage
                        src={
                          team.abbreviation
                            ? `/teamLogos/${team.abbreviation}.png`
                            : fallbackTeamLogo
                        }
                        alt={team.name}
                        className={styles.teamLogo}
                        width={45}
                        height={45}
                        loading="lazy"
                        decoding="async"
                        fallbackSrc={fallbackTeamLogo}
                      />
                    </div>
                    <span className={styles.teamAbbreviation}>
                      {team.abbreviation}
                    </span>
                  </Link>
                ))}
              </nav>
            </div>
          </div>
        </div>
      )}

      {/* Search Bar Section - Dynamic positioning based on teams grid state (phones) */}
      {isMobile && (
        <div
          className={`${styles.searchSection} ${teamsGridState === "collapsed" ? styles.teamsCollapsed : styles.teamsExpanded}`}
          role="search"
        >
          <div className={styles.searchBarWrapper}>
            <PlayerSearchBar />
          </div>
        </div>
      )}

      {/* Main Layout with Sidebars */}
      <div className={styles.mainLayout} id="main-content" role="main">
        {/* Left Sidebar - Skater Statistics */}
        <aside
          className={styles.leftSidebar}
          role="complementary"
          aria-labelledby="skater-stats-heading"
        >
          <header className={styles.leaderboardHeader}>
            <h2 id="skater-stats-heading" className={styles.title}>
              <span className={styles.titleAccent}>Skater Statistics</span>
            </h2>
            <div className={styles.seasonBadge}>{skaterSeasonLabel} Season</div>
          </header>
          <div className={styles.leaderboards}>
            {pointsLeaders.length === 0 ? (
              <p className={styles.leaderboardEmptyState}>{skaterEmptyMessage}</p>
            ) : (
              <>
                <LeaderboardCategory
                  title="Points"
                  leaders={pointsLeaders}
                  statKey="points"
                />
                <LeaderboardCategory
                  title="Goals"
                  leaders={goalsLeaders}
                  statKey="goals"
                />
                <LeaderboardCategory
                  title="Power Play Points"
                  leaders={pppLeaders}
                  statKey="pp_points"
                />
                <LeaderboardCategoryBSH title="BSH Index" leaders={bshLeaders} />
              </>
            )}
          </div>
        </aside>

        {/* Middle Content Section */}
        <div className={styles.middleContent}>
          <div className={styles.topRowHero}>
            {/* Hero Section - Clean and Minimal */}
            <section className={styles.heroSection}>
              {/* Quick Stats - Bento Box Layout */}
              <section className={styles.quickStatsSection}>
                <h2 className={styles.sectionTitle}>Key Metrics</h2>
                <div
                  className={styles.quickStatsGrid}
                  role="list"
                  aria-label="Key metrics"
                >
                  {quickStats.filter((stat) => (
                    stat.category === "scoring" ? showSkaters : showGoalies
                  )).map((stat, index) => (
                    <div
                      key={index}
                      role="listitem"
                      className={`${styles.quickStatCard} ${stat.category ? styles[stat.category] : ""}`}
                    >
                      <div className={styles.quickStatContent}>
                        <div
                          className={styles.quickStatValue}
                          aria-label={`${stat.label} value`}
                        >
                          {stat.value}
                        </div>
                        <div className={styles.quickStatLabel}>
                          {stat.label}
                        </div>
                        {stat.subtitle && (
                          <div className={styles.quickStatSubtitle}>
                            {stat.subtitle}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </section>
          </div>

          {/* Position Filter */}
          <section
            className={styles.filterSection}
            aria-labelledby="position-filter-heading"
          >
            <h2 id="position-filter-heading" className={styles.filterTitle}>
              Filter by position
            </h2>
            <div
              className={styles.filterButtons}
              role="radiogroup"
              aria-label="Player position filter"
              onKeyDown={onFilterKeyDown}
            >
              {filterOptions.map((filter) => {
                const isSelected = selectedFilter === filter.key;
                return (
                  <button
                    key={filter.key}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    tabIndex={isSelected ? 0 : -1}
                    className={`${styles.filterButton} ${
                      isSelected ? styles.filterButtonActive : ""
                    }`}
                    onClick={() => setSelectedFilter(filter.key)}
                  >
                    {filter.label}
                  </button>
                );
              })}
              {/* Live region announcing current filter */}
              <div aria-live="polite" className={styles.visuallyHidden}>
                Showing {selectedFilterLabel} in key metrics and leaderboards.
              </div>
            </div>
          </section>

          {/* Goalie Share Chart */}
          <section
            className={styles.goalieChartSection}
            aria-labelledby="goalie-share-heading"
          >
            <h2 id="goalie-share-heading" className={styles.sectionTitle}>
              Goalie Share Analysis
            </h2>
            <GoalieShareChart />
          </section>
        </div>

        {/* Right Sidebar - Goaltender Statistics */}
        <aside
          className={styles.rightSidebar}
          role="complementary"
          aria-labelledby="goalie-stats-heading"
        >
          <header className={styles.leaderboardHeader}>
            <h2 id="goalie-stats-heading" className={styles.title}>
              <span className={styles.titleAccent}>Goaltender Statistics</span>
            </h2>
            <div className={styles.seasonBadge}>{goalieSeasonLabel} Season</div>
          </header>
          <div className={styles.leaderboards}>
            {!showGoalies ? (
              <p className={styles.leaderboardEmptyState}>
                Select All Players or Goalie to view goaltender leaders.
              </p>
            ) : (
              <>
                {goalieQualifierNote ? (
                  <p className={styles.playerDetails}>{goalieQualifierNote}</p>
                ) : null}
                <LeaderboardCategoryGoalie
                  title="Wins"
                  leaders={goalieLeadersWins}
                  statKey="wins"
                />
                <LeaderboardCategoryGoalie
                  title="Save Percentage"
                  leaders={goalieLeadersSavePct}
                  statKey="save_pct"
                  emptyMessage={goalieRateEmptyMessage}
                />
                <LeaderboardCategoryGoalie
                  title="Goals Against Average"
                  leaders={goalieLeadersGAA}
                  statKey="goals_against_avg"
                  emptyMessage={goalieRateEmptyMessage}
                />
                <LeaderboardCategoryGoalie
                  title="Quality Start Percentage"
                  leaders={goalieLeadersQS}
                  statKey="quality_starts_pct"
                  emptyMessage={goalieRateEmptyMessage}
                />
              </>
            )}
          </div>
        </aside>
      </div>

      {/* Mobile Leaderboard Cards - Appear Below Main Content on Mobile */}
      <MobileTabInterface
        playerType={
          selectedFilter === "all" ? "all" : showSkaters ? "skaters" : "goalies"
        }
        skaterEmptyMessage={skaterEmptyMessage}
        pointsLeaders={pointsLeaders}
        goalsLeaders={goalsLeaders}
        pppLeaders={pppLeaders}
        bshLeaders={bshLeaders}
        goalieLeadersWins={goalieLeadersWins}
        goalieLeadersSavePct={goalieLeadersSavePct}
        goalieLeadersGAA={goalieLeadersGAA}
        goalieLeadersQS={goalieLeadersQS}
        goalieQualifierNote={goalieQualifierNote}
        goalieEmptyMessage={
          goalieQualifier?.status === "unknown"
            ? "Withheld: qualifier unknown."
            : undefined
        }
      />
    </div>
  );
}

export async function getServerSideProps() {
  // Resolve the season once, then load leaderboards and teams together.
  const season = await getServerCurrentSeason();
  const [data, teamsResult] = await Promise.all([
    fetchStatsData(season),
    getTeams(season.seasonId, { mode: "current-canonical" }).then(
      (teams) => ({ teams, error: null as unknown }),
      (error: unknown) => ({ teams: null, error })
    )
  ]);

  try {
    if (teamsResult.error) throw teamsResult.error;
    const teams = teamsResult.teams ?? [];
    const formattedTeams = teams.map((team) => ({
      team_id: team.id,
      name: team.name,
      abbreviation:
        team.abbreviation?.trim() ||
        getTeamAbbreviationById(team.id) ||
        team.name
    }));

    formattedTeams.sort((a, b) =>
      (a?.abbreviation ?? "").localeCompare(b?.abbreviation ?? "")
    );

    return { props: { ...data, teams: formattedTeams } };
  } catch (error) {
    console.error("Error fetching teams:", error);
    return { props: { ...data, teams: [] } };
  }
}
