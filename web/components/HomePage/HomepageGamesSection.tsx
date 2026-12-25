import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import Link from "next/link";
import moment from "moment";

import ClientOnly from "components/ClientOnly";
import {
  formatClock,
  formatMonthDayYear,
  parseMomentLike,
  zonedMidnight,
  zonedParts,
} from "./homepageTime";
import PanelStatus from "components/common/PanelStatus";
import OptimizedImage from "components/common/OptimizedImage";
import { buildHomepageModulePresentation } from "lib/dashboard/freshness";
import { notAhead } from "lib/homepageLiveScores";
import { type PlayoffBracketResponse } from "lib/NHL/server/playoffBracket";
import { fallbackNHLLogo, getTeamLogoSvg } from "lib/images";
import { HOME_SURFACE_LINKS } from "lib/navigation/siteSurfaceLinks";
import { teamsInfo } from "lib/teamsInfo";
import { viewerDay } from "lib/viewerDay";
import styles from "styles/Home.module.scss";
import HomepagePlayoffBracket from "./HomepagePlayoffBracket";
import HomepagePulse from "./HomepagePulse";
import type { HomepageAccuracyPoint, HomepagePulsePoint } from "lib/homepagePulse";
import {
  formatLocalStartTime,
  formatPeriodText,
  getDisplayGameState,
  getScheduleNote,
  isFinalGameState,
  isLiveGameState,
} from "./homepageGameFormatting";
import {
  compactHomepageMetric,
  formatHomepageEdge,
  getHomepageGamePresentation,
  getHomepagePredictionNotice,
  getHomepageSlateMode,
  HOMEPAGE_EDGE_LABEL,
  asPlacedForNotice,
  getHomepageGroupLabel,
  getHomepagePlace,
  getShownHomepageGames,
  placedMetricLine,
  type HomepageGamePlaces,
  type HomepageGameGroup,
  type HomepageSlateMode,
} from "./homepageGamePresentation";
import HomepageDesktopGameSlates from "./HomepageDesktopGameSlates";
import HomepagePredictionNotice from "./HomepagePredictionNotice";

type HomepageGamesSectionProps = {
  currentDate: string;
  games: any[];
  gamesHeaderText: string;
  onChangeDate: (days: number) => void;
  loading: boolean;
  error: string | null;
  lastUpdatedAt: string | null;
  /** The games shown are the last good list; the latest refresh failed. */
  notUpdated?: boolean;
  /** Where each card sits; without it, cards sit by their current state. */
  places?: HomepageGamePlaces;
  onRetry?: () => void;
  playoffsActive?: boolean;
  playoffBracket?: PlayoffBracketResponse | null;
  playoffSeasonYear?: number | null;
  playoffWeekGames?: any[];
  heroMetrics?: Array<{
    label: string;
    value: string;
    caption: string;
  }>;
  pulsePoints?: HomepagePulsePoint[];
  accuracyPoints?: HomepageAccuracyPoint[];
  openingNightDate?: string | null;
  openingNightStartTime?: string | null;
};

const COUNTDOWN_UNITS = [
  ["days", "Days"],
  ["hours", "Hours"],
  ["minutes", "Minutes"],
  ["seconds", "Seconds"],
] as const;

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type CalendarPosition = { top: number; left: number };
type SlateIconName =
  | "players"
  | "news"
  | "injuries"
  | "starter"
  | "grid"
  | "trends"
  | "stats";

const SLATE_METRIC_PRESENTATION: Record<
  string,
  // No descriptor line: "Up to date" / "Latest headlines" said nothing
  // the label didn't (TJ, 2026-11-15).
  { label: string; icon: SlateIconName }
> = {
  players: {
    label: "Players indexed",
    icon: "players",
  },
  news: {
    label: "News updates",
    icon: "news",
  },
  injuries: {
    label: "Injuries tracked",
    icon: "injuries",
  },
};

const SLATE_SIDE_ANGLE_DEGREES = 34;
const SLATE_SHAPE_WIDTH_RATIOS = [1, 1, 1, 1.62] as const;
const SLATE_SHAPE_HEIGHT_RATIOS = [1, 1, 1.1, 1.42] as const;
const SLATE_SHAPE_GAP_RATIO = 0.6;
const SLATE_SHAPE_BASE_WIDTH = 42;
const SLATE_SHAPE_BASE_HEIGHT = 76;
const SLATE_ARTWORK_PADDING = 4;

const slateSlantRatio = Math.tan(
  (SLATE_SIDE_ANGLE_DEGREES * Math.PI) / 180,
);
const slateArtworkBaseline =
  SLATE_ARTWORK_PADDING +
  SLATE_SHAPE_BASE_HEIGHT * Math.max(...SLATE_SHAPE_HEIGHT_RATIOS);

const SLATE_ARTWORK_SHAPES = SLATE_SHAPE_WIDTH_RATIOS.map(
  (widthRatio, index) => {
    const width = SLATE_SHAPE_BASE_WIDTH * widthRatio;
    const height = SLATE_SHAPE_BASE_HEIGHT * SLATE_SHAPE_HEIGHT_RATIOS[index];
    const slantOffset = height * slateSlantRatio;
    const x =
      SLATE_ARTWORK_PADDING +
      index *
        SLATE_SHAPE_BASE_WIDTH * (1 + SLATE_SHAPE_GAP_RATIO);
    const top = slateArtworkBaseline - height;

    return {
      index,
      rightEdge: x + width + slantOffset,
      points: [
        [x, slateArtworkBaseline],
        [x + width, slateArtworkBaseline],
        [x + width + slantOffset, top],
        [x + slantOffset, top],
      ]
        .map(([pointX, pointY]) => `${pointX.toFixed(2)},${pointY.toFixed(2)}`)
        .join(" "),
    };
  },
);

const slateArtworkLastShape =
  SLATE_ARTWORK_SHAPES[SLATE_ARTWORK_SHAPES.length - 1];
const SLATE_ARTWORK_VIEWBOX_WIDTH =
  slateArtworkLastShape.rightEdge + SLATE_ARTWORK_PADDING;
const SLATE_ARTWORK_VIEWBOX_HEIGHT =
  slateArtworkBaseline + SLATE_ARTWORK_PADDING;
const SLATE_HERO_STYLE = {
  "--slate-side-angle": `${SLATE_SIDE_ANGLE_DEGREES}deg`,
  "--slate-side-skew": `${-SLATE_SIDE_ANGLE_DEGREES}deg`,
} as CSSProperties;

const getSlateMetricPresentation = (label: string, caption: string) =>
  SLATE_METRIC_PRESENTATION[label.trim().toLowerCase()] ?? {
    label,
    descriptor: caption,
    icon: "stats" as const,
  };

const getSlateLinkIcon = (href: string): SlateIconName => {
  if (href === "/start-chart") return "starter";
  if (href.startsWith("/game-grid")) return "grid";
  if (href === "/trends") return "trends";
  return "stats";
};

function SlateIcon({
  name,
  className,
}: {
  name: SlateIconName;
  className: string;
}) {
  const paths: Record<SlateIconName, React.ReactNode> = {
    players: (
      <>
        <circle cx="9" cy="8" r="3" />
        <path d="M3.5 18c1-3.2 2.8-5 5.5-5s4.5 1.8 5.5 5" />
        <path d="M16 6.5a2.5 2.5 0 0 1 0 5M17 13c1.8.7 3 2.3 3.5 5" />
      </>
    ),
    news: (
      <>
        <path d="M7 3h12v15H7z" />
        <path d="M4 6h3v15h12v-3M10 7h6M10 11h6M10 15h4" />
      </>
    ),
    injuries: (
      <>
        <path d="M5 8h14a2 2 0 0 1 2 2v9H3v-9a2 2 0 0 1 2-2Z" />
        <path d="M9 8V5h6v3M12 11v5M9.5 13.5h5M3 12h18" />
      </>
    ),
    starter: (
      <>
        <circle cx="9" cy="8" r="3" />
        <path d="M3.5 18c1-3.2 2.8-5 5.5-5s4.5 1.8 5.5 5M16 6.5a2.5 2.5 0 0 1 0 5M17 13c1.8.7 3 2.3 3.5 5" />
      </>
    ),
    grid: (
      <>
        <path d="M3 4h5v4H3zM10 4h5v4h-5zM17 4h4v4h-4zM3 10h5v4H3zM10 10h5v4h-5zM17 10h4v4h-4zM3 16h5v4H3zM10 16h5v4h-5zM17 16h4v4h-4z" />
      </>
    ),
    trends: (
      <>
        <path d="M3 20h18M4 17l5-6 4 3 7-9" />
        <path d="M16 6h4v4" />
      </>
    ),
    stats: (
      <>
        <path d="M4 20V10h4v10M10 20V5h4v15M16 20v-7h4v7M3 20h18" />
      </>
    ),
  };

  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}

const getGameColorStyle = (
  homeTeamAbbreviation: string,
  awayTeamAbbreviation: string,
) => {
  const homeTeamInfo = teamsInfo[homeTeamAbbreviation];
  const awayTeamInfo = teamsInfo[awayTeamAbbreviation];

  return {
    "--home-primary-color": homeTeamInfo?.primaryColor ?? "#888888",
    "--home-secondary-color": homeTeamInfo?.secondaryColor ?? "#555555",
    "--home-jersey-color": homeTeamInfo?.jersey ?? "#cccccc",
    "--away-primary-color": awayTeamInfo?.primaryColor ?? "#888888",
    "--away-secondary-color": awayTeamInfo?.secondaryColor ?? "#555555",
    "--away-jersey-color": awayTeamInfo?.jersey ?? "#cccccc",
    "--home-primary-light-color": homeTeamInfo?.lightColor ?? "#aaaaaa",
    "--away-primary-light-color": awayTeamInfo?.lightColor ?? "#aaaaaa",
  } as CSSProperties;
};

type ProbabilityTone = "favored" | "underdog" | "even";

// The tone follows the displayed pick (decision 43), never the raw value.
const probabilityTone = (
  pick: "home" | "away" | "tie",
  side: "home" | "away",
): ProbabilityTone =>
  pick === "tie" ? "even" : pick === side ? "favored" : "underdog";

const probabilityClassName = (tone: ProbabilityTone) => {
  if (tone === "favored") return styles.probabilityFavored;
  if (tone === "underdog") return styles.probabilityUnderdog;
  return styles.probabilityEven;
};

function MobileGameItem({
  game,
  mode,
}: {
  game: any;
  mode: HomepageSlateMode;
}) {
  const presentation = getHomepageGamePresentation(game);
  if (!presentation) return null;

  const {
    homeTeam,
    awayTeam,
    group,
    broadcast,
    periodLabel,
    clock,
    stateLabel,
    scheduleNote,
    staleLabel,
    place,
    pregame,
    analytics,
    winPair,
    edgeAvailable,
    projectedGoalsAvailable,
    xgAvailable,
    shotsAvailable,
    starterAvailable,
    matchupLabel,
  } = presentation;
  const metricLine = mode === "light" ? placedMetricLine(presentation, pregame.edge || pregame.projectedGoals) : "own";
  const pregameStarters = place !== "final" &&
    Boolean(game.pregameAnalytics?.awayStarter?.name || game.pregameAnalytics?.homeStarter?.name);
  const hasMetrics = edgeAvailable || projectedGoalsAvailable || xgAvailable || shotsAvailable;
  const awayTone = winPair ? probabilityTone(winPair.pick, "away") : null;
  const homeTone = winPair ? probabilityTone(winPair.pick, "home") : null;

  return (
    <Link
      href={`/game/${game.id}`}
      className={styles.mobileGameLink}
      data-game-state={group}
      data-slate-place={place}
      data-score-not-updated={Boolean(staleLabel) || undefined}
      data-has-probabilities={winPair || pregame.winPair ? "true" : "false"}
      data-has-starters={starterAvailable ? "true" : "false"}
      aria-label={matchupLabel}
      style={getGameColorStyle(homeTeam.abbrev, awayTeam.abbrev)}
    >
      {mode === "light" ? (
        <span className={styles.homepageGameArtwork} aria-hidden="true">
          <span
            className={styles.homepageGameLogo}
            data-side="away"
            data-team={awayTeam.abbrev}
          >
            <OptimizedImage
              src={getTeamLogoSvg(awayTeam.abbrev)}
              alt=""
              width={32}
              height={32}
              priority={false}
              fallbackSrc={fallbackNHLLogo}
            />
          </span>
          <span
            className={styles.homepageGameLogo}
            data-side="home"
            data-team={homeTeam.abbrev}
          >
            <OptimizedImage
              src={getTeamLogoSvg(homeTeam.abbrev)}
              alt=""
              width={32}
              height={32}
              priority={false}
              fallbackSrc={fallbackNHLLogo}
            />
          </span>
        </span>
      ) : null}
      <span className={styles.mobileGameState}>
        <i aria-hidden="true" />
        <span>{stateLabel}</span>
      </span>
      <span className={styles.mobileGameTime}>
        <ClientOnly>
          <span>
            {scheduleNote && mode !== "light"
              ? scheduleNote
              : group === "scheduled"
              ? mode === "light"
                ? formatLocalStartTime(game.startTimeUTC)
                : formatLocalStartTime(game.startTimeUTC).replace(
                    /\s[A-Z]{2,5}$/,
                    "",
                  )
              : group === "final" && place !== "final" && mode !== "light"
                ? "Final"
                : periodLabel}
            {clock && !(scheduleNote && mode !== "light") ? <> <small>{clock}</small></> : null}
          </span>
        </ClientOnly>
      </span>
      {winPair && awayTone ? (
        <span
          className={`${styles.mobileWinProbability} ${styles.mobileAwayProbability} ${probabilityClassName(
            awayTone,
          )}`}
          data-probability-tone={awayTone}
          title={`${awayTeam.abbrev} pregame win probability`}
        >
          {winPair.awayPercent}%
        </span>
      ) : null}
      <span
        className={`${styles.mobileTeam} ${styles.mobileAwayTeam}`}
        title={`AWAY ${awayTeam.abbrev} record: ${awayTeam?.record ?? "n/a"}`}
      >
        {mode !== "light" ? (
          <OptimizedImage
            src={getTeamLogoSvg(awayTeam.abbrev)}
            alt={`${awayTeam.abbrev} logo`}
            width={32}
            height={32}
            priority={false}
            fallbackSrc={fallbackNHLLogo}
          />
        ) : null}
        <strong>{awayTeam.abbrev}</strong>
        {awayTeam.score != null ? <b>{awayTeam.score}</b> : null}
      </span>
      <span className={styles.mobileMatchupDivider}>
        {group === "scheduled" ? "AT" : "–"}
      </span>
      <span
        className={`${styles.mobileTeam} ${styles.mobileHomeTeam}`}
        title={`HOME ${homeTeam.abbrev} record: ${homeTeam?.record ?? "n/a"}`}
      >
        {homeTeam.score != null ? <b>{homeTeam.score}</b> : null}
        <strong>{homeTeam.abbrev}</strong>
        {mode !== "light" ? (
          <OptimizedImage
            src={getTeamLogoSvg(homeTeam.abbrev)}
            alt={`${homeTeam.abbrev} logo`}
            width={32}
            height={32}
            priority={false}
            fallbackSrc={fallbackNHLLogo}
          />
        ) : null}
      </span>
      {winPair && homeTone ? (
        <span
          className={`${styles.mobileWinProbability} ${styles.mobileHomeProbability} ${probabilityClassName(
            homeTone,
          )}`}
          data-probability-tone={homeTone}
          title={`${homeTeam.abbrev} pregame win probability`}
        >
          {winPair.homePercent}%
        </span>
      ) : null}
      <span className={styles.mobileBroadcast}>{broadcast ?? ""}</span>
      {staleLabel && mode !== "light" ? (
        <span className={styles.mobileAnalytics} data-score-note="not-updated">
          <span>{staleLabel}</span>
        </span>
      ) : metricLine === "always" && !hasMetrics ? (
        <span className={styles.mobileAnalytics}>
          <span data-analytics-metric="shots">
            <small>SOG</small>–
          </span>
        </span>
      ) : hasMetrics && metricLine !== "footer" ? (
        <span className={styles.mobileAnalytics}>
          {projectedGoalsAvailable ? (
            <span data-analytics-metric="projected-goals">
              <small>Proj</small>
              {compactHomepageMetric(analytics!.awayProjectedGoals!)}–
              {compactHomepageMetric(analytics!.homeProjectedGoals!)}
            </span>
          ) : null}
          {edgeAvailable ? (
            <span data-analytics-metric="edge">
              <small>{HOMEPAGE_EDGE_LABEL}</small>
              {analytics!.edgeTeamAbbreviation}{" "}
              {formatHomepageEdge(analytics!.edgePercentagePoints!)}
            </span>
          ) : null}
          {xgAvailable ? (
            <span data-analytics-metric="xgf">
              <small>xGF</small>
              {compactHomepageMetric(analytics!.awayXg!)}–
              {compactHomepageMetric(analytics!.homeXg!)}
            </span>
          ) : null}
          {shotsAvailable ? (
            <span data-analytics-metric="shots">
              <small>SOG</small>
              {analytics!.awayShotsOnGoal}–{analytics!.homeShotsOnGoal}
            </span>
          ) : null}
        </span>
      ) : null}
      {starterAvailable ? (
        <span className={styles.mobileStarters}>
          <small>Starters</small>
          {analytics?.awayStarter?.name
            ? `${analytics.awayStarter.confirmed ? "✓ " : ""}${analytics.awayStarter.name} (${awayTeam.abbrev})`
            : ""}
          {analytics?.awayStarter?.name && analytics?.homeStarter?.name
            ? " vs "
            : ""}
          {analytics?.homeStarter?.name
            ? `${analytics.homeStarter.confirmed ? "✓ " : ""}${analytics.homeStarter.name} (${homeTeam.abbrev})`
            : ""}
        </span>
      ) : null}
      {mode === "light" && group === "final" && pregameStarters && !starterAvailable ? (
        // Holds the starters' line until the viewer comes back, so the card keeps its height.
        <span className={styles.mobileStarters} aria-hidden="true">&nbsp;</span>
      ) : null}
      {metricLine === "footer" && shotsAvailable ? (
        <span className={styles.mobileGameRecords}>
          SOG {analytics!.awayShotsOnGoal}–{analytics!.homeShotsOnGoal}
        </span>
      ) : awayTeam.record || homeTeam.record ? (
        <span className={styles.mobileGameRecords}>
          {awayTeam.record ? `${awayTeam.abbrev} ${awayTeam.record}` : ""}
          {awayTeam.record && homeTeam.record ? " · " : ""}
          {homeTeam.record ? `${homeTeam.abbrev} ${homeTeam.record}` : ""}
        </span>
      ) : null}
      <span className={styles.mobileGameChevron} aria-hidden="true">
        ›
      </span>
    </Link>
  );
}

const offNotes = (games: any[]) => games.flatMap((game) => getScheduleNote(game)?.toLowerCase() ?? []);
/** Such as "2 postponed, 1 canceled". */
const countNotes = (notes: string[]) =>
  [...new Set(notes)].map((kind) => `${notes.filter((note) => note === kind).length} ${kind}`).join(", ");

/** The headline when nothing on the slate is being played, such as "All 3 games are postponed."; otherwise null. */
const allOffSummary = (games: any[], noun: string): string | null => {
  const notes = offNotes(games);
  if (notes.length === 0 || notes.length < games.length) return null;
  if (notes.length === 1) return `The only ${noun} is ${notes[0]}.`;
  const all = notes.length === 2 ? "Both" : `All ${notes.length}`;
  return new Set(notes).size === 1
    ? `${all} ${noun}s are ${notes[0]}.`
    : `${all} ${noun}s are off: ${countNotes(notes)}.`;
};

export default function HomepageGamesSection({
  currentDate,
  games: loadedGames,
  gamesHeaderText,
  onChangeDate,
  loading,
  error,
  lastUpdatedAt,
  notUpdated = false,
  places,
  onRetry,
  playoffsActive = false,
  playoffBracket = null,
  playoffSeasonYear = null,
  playoffWeekGames = [],
  heroMetrics = [],
  pulsePoints = [],
  accuracyPoints = [],
  openingNightDate = null,
  openingNightStartTime = null,
}: HomepageGamesSectionProps) {
  const games = getShownHomepageGames(loadedGames, { notUpdated, lastUpdatedAt, places });
  const startedLive = games.filter((game) => isLiveGameState(game.gameState)).length;
  // Postponed, canceled and suspended games are neither live nor still to play.
  const liveGames = games.filter((game) => isLiveGameState(game.gameState) && !getScheduleNote(game)).length;
  const finalGames = games.filter((game) =>
    ["OVER", "FINAL", "OFF"].includes(game.gameState),
  ).length;
  const upcomingGames = Math.max(games.filter((game) => !getScheduleNote(game)).length - liveGames - finalGames, 0);
  const firstScheduledGame = games.find(
    (game) => typeof game.startTimeUTC === "string" && !getScheduleNote(game),
  );
  const [scheduleContext, setScheduleContext] = useState<string | null>(null);
  const [countdownNow, setCountdownNow] = useState<number | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarPosition, setCalendarPosition] =
    useState<CalendarPosition | null>(null);
  const [calendarMonth, setCalendarMonth] = useState(() =>
    moment(currentDate).startOf("month").format("YYYY-MM-DD"),
  );
  const dateSelectorRef = useRef<HTMLDivElement | null>(null);
  const dateButtonRef = useRef<HTMLButtonElement | null>(null);
  const calendarDialogRef = useRef<HTMLDivElement | null>(null);
  const gamesContainerRef = useRef<HTMLDivElement | null>(null);
  // How tall the games were when the visitor left their day, so the desktop page stays put until the next day's games.
  const [slateHeight, setSlateHeight] = useState(0);
  const updateCalendarPosition = useCallback(() => {
    const anchor = dateButtonRef.current;
    if (!anchor) return;

    const rect = anchor.getBoundingClientRect();
    const gamesPanel = anchor.closest<HTMLElement>(
      'section[aria-labelledby="games-strip-heading"]',
    );
    const gamesPanelRect = gamesPanel?.getBoundingClientRect();
    const calendarWidth = Math.min(310, window.innerWidth - 24);
    const desktop = window.innerWidth >= 1024;
    const preferredLeft =
      desktop ? rect.right + 12 : rect.right - calendarWidth;
    const left = Math.min(
      Math.max(12, preferredLeft),
      Math.max(12, window.innerWidth - calendarWidth - 12),
    );
    const preferredTop =
      desktop && gamesPanelRect
        ? Math.max(12, gamesPanelRect.bottom - 36)
        : rect.bottom + 6;
    const top = desktop
      ? Math.min(preferredTop, Math.max(12, window.innerHeight - 374 - 12))
      : preferredTop;
    setCalendarPosition({ top, left });
  }, []);
  const hasOfficialPuckDrop = Boolean(
    openingNightStartTime && moment(openingNightStartTime).isValid(),
  );
  const openingNightTarget = useMemo(() => {
    const date = openingNightDate?.slice(0, 10);
    if (!date) return null;

    // Official puck drop when known, otherwise midnight in New York.
    const instant =
      (openingNightStartTime ? parseMomentLike(openingNightStartTime) : null) ??
      zonedMidnight(date, "America/New_York");
    return instant
      ? { instant, parts: zonedParts(instant, "America/New_York") }
      : null;
  }, [openingNightDate, openingNightStartTime]);

  useEffect(() => {
    if (!firstScheduledGame?.startTimeUTC) {
      setScheduleContext(null);
      return;
    }

    setScheduleContext(formatLocalStartTime(firstScheduledGame.startTimeUTC));
  }, [firstScheduledGame?.startTimeUTC]);

  useEffect(() => {
    if (!openingNightTarget) {
      setCountdownNow(null);
      return;
    }

    const updateCountdown = () => setCountdownNow(Date.now());
    updateCountdown();
    const interval = window.setInterval(updateCountdown, 1_000);
    return () => window.clearInterval(interval);
  }, [openingNightTarget]);

  useEffect(() => {
    if (!calendarOpen) return;

    setCalendarMonth(
      moment(currentDate).startOf("month").format("YYYY-MM-DD"),
    );

    const focusSelectedDate = window.requestAnimationFrame(() => {
      calendarDialogRef.current
        ?.querySelector<HTMLButtonElement>(
          `[data-calendar-date="${currentDate}"]`,
        )
        ?.focus();
    });

    const closeCalendar = () => {
      setCalendarOpen(false);
      window.requestAnimationFrame(() => dateButtonRef.current?.focus());
    };
    const handlePointerDown = (event: MouseEvent) => {
      if (
        !dateSelectorRef.current?.contains(event.target as Node) &&
        !calendarDialogRef.current?.contains(event.target as Node)
      ) {
        closeCalendar();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeCalendar();
        return;
      }

      if (event.key !== "Tab" || !calendarDialogRef.current) return;
      const focusableElements = Array.from(
        calendarDialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      const firstElement = focusableElements[0];
      const lastElement = focusableElements.at(-1);

      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement?.focus();
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusSelectedDate);
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [calendarOpen, currentDate]);

  useEffect(() => {
    if (!calendarOpen) return;

    updateCalendarPosition();
    window.addEventListener("resize", updateCalendarPosition);
    window.addEventListener("scroll", updateCalendarPosition, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener("resize", updateCalendarPosition);
      window.removeEventListener("scroll", updateCalendarPosition, true);
    };
  }, [calendarOpen, updateCalendarPosition]);

  const openingNightCountdown = useMemo(() => {
    if (!openingNightTarget || countdownNow === null) return null;
    const remaining = Math.max(openingNightTarget.instant.getTime() - countdownNow, 0);

    return {
      days: Math.floor(remaining / 86_400_000),
      hours: Math.floor((remaining % 86_400_000) / 3_600_000),
      minutes: Math.floor((remaining % 3_600_000) / 60_000),
      seconds: Math.floor((remaining % 60_000) / 1_000),
      complete: remaining === 0,
    };
  }, [countdownNow, openingNightTarget]);
  const openingNightCountdownAvailable = Boolean(
    games.length === 0 &&
    openingNightTarget &&
    (!openingNightCountdown || !openingNightCountdown.complete),
  );
  const openingNightSeasonLabel = openingNightTarget
    ? `${openingNightTarget.parts.year}-${String(
        openingNightTarget.parts.year + 1,
      ).slice(-2)} season`
    : "Next season";
  const displayedCalendarMonth = useMemo(
    () => moment(calendarMonth, "YYYY-MM-DD", true),
    [calendarMonth],
  );
  const calendarWeeks = useMemo(() => {
    const firstVisibleDate = displayedCalendarMonth
      .clone()
      .startOf("month")
      .startOf("week");

    return Array.from({ length: 6 }, (_, weekIndex) =>
      Array.from({ length: 7 }, (_, dayIndex) =>
        firstVisibleDate.clone().add(weekIndex * 7 + dayIndex, "days"),
      ),
    );
  }, [displayedCalendarMonth]);
  const todayDate = viewerDay();
  const monday = moment(currentDate, "YYYY-MM-DD", true).startOf("isoWeek");
  const viewAllHref = monday.isValid()
    ? `/game-grid/7-Day-Forecast?startDate=${monday.format("YYYY-MM-DD")}&endDate=${monday.clone().add(6, "days").format("YYYY-MM-DD")}`
    : "/game-grid/7-Day-Forecast";
  const slateMode = getHomepageSlateMode(games.length);
  const placeOf = (game: any): HomepageGameGroup =>
    game.slatePlace ?? getHomepagePlace(game);
  const gameGroups: Array<{
    key: HomepageGameGroup;
    label: string;
    games: any[];
  }> = [
    {
      key: "live" as const,
      games: games.filter((game) => placeOf(game) === "live"),
    },
    {
      key: "scheduled" as const,
      games: games.filter((game) => placeOf(game) === "scheduled"),
    },
    {
      key: "final" as const,
      games: games.filter((game) => placeOf(game) === "final"),
    },
  ]
    .filter((group) => group.games.length > 0)
    .map((group) => ({ ...group, label: getHomepageGroupLabel(group.key, group.games) }));
  const orderedGames = gameGroups.flatMap((group) => group.games);
  const predictionNotice = getHomepagePredictionNotice(
    orderedGames.map(asPlacedForNotice).map(getHomepageGamePresentation),
  );

  const closeCalendar = (restoreFocus = true) => {
    setCalendarOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => dateButtonRef.current?.focus());
    }
  };
  const changeDate = (days: number) => {
    if (showAdaptiveGames || slateSettled) setSlateHeight(gamesContainerRef.current?.offsetHeight ?? 0);
    onChangeDate(days);
  };
  const selectDate = (selectedDate: string) => {
    const dayOffset = moment(selectedDate, "YYYY-MM-DD", true).diff(
      moment(currentDate, "YYYY-MM-DD", true),
      "days",
    );
    if (dayOffset !== 0) changeDate(dayOffset);
    closeCalendar();
  };
  const focusCalendarDate = (date: moment.Moment) => {
    const dateValue = date.format("YYYY-MM-DD");
    const focusDate = () =>
      calendarDialogRef.current
        ?.querySelector<HTMLButtonElement>(
          `[data-calendar-date="${dateValue}"]`,
        )
        ?.focus();

    if (
      !calendarDialogRef.current?.querySelector(
        `[data-calendar-date="${dateValue}"]`,
      )
    ) {
      setCalendarMonth(date.clone().startOf("month").format("YYYY-MM-DD"));
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(focusDate),
      );
      return;
    }
    focusDate();
  };
  const handleCalendarKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    date: moment.Moment,
  ) => {
    const keyOffsets: Partial<Record<string, number>> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    const dayOffset = keyOffsets[event.key];
    let nextDate: moment.Moment | null =
      dayOffset === undefined ? null : date.clone().add(dayOffset, "days");

    if (event.key === "Home") nextDate = date.clone().startOf("week");
    if (event.key === "End") nextDate = date.clone().endOf("week");
    if (event.key === "PageUp") nextDate = date.clone().subtract(1, "month");
    if (event.key === "PageDown") nextDate = date.clone().add(1, "month");
    if (!nextDate) return;

    event.preventDefault();
    focusCalendarDate(nextDate);
  };

  const plural = (count: number, noun: string) =>
    `${count} ${noun}${count === 1 ? "" : "s"}`;
  const heroDate = moment(currentDate).format("MMMM D");
  const upcomingSuffix = upcomingGames > 0 ? `; ${upcomingGames} upcoming` : "";
  const gameNoun = playoffsActive ? "playoff game" : "game";
  // Games that are off are not on the board; they are named after it: "2 games on the board, starting at ...; 1 postponed."
  const off = offNotes(games);
  const onTheBoard = `${plural(games.length - off.length, gameNoun)} on the board${scheduleContext ? `, starting at ${scheduleContext}` : ""}${off.length > 0 ? `; ${countNotes(off)}` : ""}.`;
  // Plain fan-facing summary: counts and start time, no product jargon.
  const heroDescription = loading && games.length === 0 ? `Loading games for ${heroDate}.` : allOffSummary(games, gameNoun) ?? (playoffsActive
    ? liveGames > 0
      ? `${liveGames} of ${plural(games.length, "playoff game")} live now${upcomingSuffix}.`
      : games.length > 0
        ? onTheBoard
        : `No playoff games on ${heroDate}. The bracket shows where every series stands.`
    : games.length > 0
      ? liveGames > 0
        ? `${liveGames} of ${plural(games.length, "game")} live now${upcomingSuffix}.`
        : onTheBoard
      : `No games on ${heroDate}.`);
  const modulePresentation = buildHomepageModulePresentation({
    source: "homepage-games",
    loading,
    error,
    isEmpty: games.length === 0 && !error,
    timestamp: lastUpdatedAt && notAhead(lastUpdatedAt),
    maxAgeHours: 8,
    loadingMessage: "Refreshing the slate...",
    emptyMessage: `No games scheduled for ${moment(currentDate).format("MM/DD/YYYY")}.`,
    staleMessage:
      "Slate data may be stale. Refresh before making lineup decisions.",
  });
  const hasBlockingPanelState =
    modulePresentation.panelState === "loading" ||
    modulePresentation.panelState === "error";
  const showPlayoffSnapshot = Boolean(
    !hasBlockingPanelState && playoffsActive && playoffBracket,
  );
  const showOpeningNightCountdown = Boolean(
    !hasBlockingPanelState &&
      !showPlayoffSnapshot &&
      openingNightCountdownAvailable,
  );
  const showAdaptiveGames = Boolean(
    !hasBlockingPanelState && games.length > 0 && !showPlayoffSnapshot,
  );
  // Loading, empty or failed, on a page that otherwise shows games.
  const showSlateMessage = Boolean(
    games.length === 0 && !showPlayoffSnapshot && !showOpeningNightCountdown,
  );
  // A day known to have no games takes its own height; loading and failed days keep the height before them.
  const slateSettled = showSlateMessage && modulePresentation.panelState === "empty";
  const heldHeight = showSlateMessage && !slateSettled ? slateHeight : 0;
  const countKnown = games.length > 0 || !hasBlockingPanelState;
  const calendar =
    calendarOpen && calendarPosition && typeof document !== "undefined"
      ? createPortal(
          <div
            id="homepage-games-calendar"
            ref={calendarDialogRef}
            className={styles.calendarPopover}
            role="dialog"
            aria-modal="true"
            aria-label="Choose game date"
            style={
              {
                "--calendar-top": `${calendarPosition.top}px`,
                "--calendar-left": `${calendarPosition.left}px`,
              } as CSSProperties
            }
          >
            <div className={styles.calendarHeader}>
              <button
                type="button"
                aria-label="Previous month"
                onClick={() =>
                  setCalendarMonth(
                    displayedCalendarMonth
                      .clone()
                      .subtract(1, "month")
                      .format("YYYY-MM-DD"),
                  )
                }
              >
                ‹
              </button>
              <strong aria-live="polite">
                {displayedCalendarMonth.format("MMMM YYYY")}
              </strong>
              <button
                type="button"
                aria-label="Next month"
                onClick={() =>
                  setCalendarMonth(
                    displayedCalendarMonth
                      .clone()
                      .add(1, "month")
                      .format("YYYY-MM-DD"),
                  )
                }
              >
                ›
              </button>
            </div>
            <div
              className={styles.calendarGrid}
              role="grid"
              aria-label={displayedCalendarMonth.format("MMMM YYYY")}
            >
              <div className={styles.calendarWeekdays} role="row">
                {WEEKDAY_LABELS.map((weekday) => (
                  <span key={weekday} role="columnheader" aria-label={weekday}>
                    {weekday.slice(0, 1)}
                  </span>
                ))}
              </div>
              {calendarWeeks.map((week) => (
                <div
                  className={styles.calendarWeek}
                  role="row"
                  key={week[0].format("YYYY-MM-DD")}
                >
                  {week.map((date) => {
                    const dateValue = date.format("YYYY-MM-DD");
                    const selected = dateValue === currentDate;
                    const today = dateValue === todayDate;
                    const outsideMonth =
                      date.month() !== displayedCalendarMonth.month();

                    return (
                      <button
                        type="button"
                        role="gridcell"
                        key={dateValue}
                        data-calendar-date={dateValue}
                        data-outside-month={outsideMonth || undefined}
                        aria-label={date.format("MMMM D, YYYY")}
                        aria-selected={selected}
                        aria-current={today ? "date" : undefined}
                        onClick={() => selectDate(dateValue)}
                        onKeyDown={(event) =>
                          handleCalendarKeyDown(event, date)
                        }
                      >
                        {date.date()}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className={styles.calendarFooter}>
              <button type="button" onClick={() => selectDate(todayDate)}>
                Today
              </button>
              <button type="button" onClick={() => closeCalendar()}>
                Close
              </button>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className={styles.gameCardsContainer}>
      <section
        className={styles.slateHero}
        aria-labelledby="slate-heading"
        data-slate-angle={SLATE_SIDE_ANGLE_DEGREES}
        style={SLATE_HERO_STYLE}
      >
        <div className={styles.slateHeroIntro}>
          <div className={styles.slateIdentityLockup}>
            <h1 id="slate-heading" className={styles.slateHeadline}>
              {playoffsActive ? "The Bracket" : "The Slate"}
            </h1>
            <p className={styles.slateDescription}>
              Real-time analytics. Built for fantasy.
            </p>
          </div>
          <div className={styles.slateAccent} aria-hidden="true">
            <i></i>
            <i></i>
            <i></i>
            <i></i>
          </div>
          <svg
            className={styles.slateAccentDesktop}
            viewBox={`0 0 ${SLATE_ARTWORK_VIEWBOX_WIDTH} ${SLATE_ARTWORK_VIEWBOX_HEIGHT}`}
            aria-hidden="true"
            focusable="false"
            data-slate-artwork="true"
          >
            <defs>
              <linearGradient id="slate-cyan-gradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#31cff7" />
                <stop offset="0.58" stopColor="#0caee0" />
                <stop offset="1" stopColor="#079aca" />
              </linearGradient>
              <linearGradient id="slate-white-gradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#f8fbff" />
                <stop offset="1" stopColor="#d9e2ea" />
              </linearGradient>
            </defs>
            {SLATE_ARTWORK_SHAPES.map((shape) => (
              <polygon
                key={shape.index}
                points={shape.points}
                fill={
                  shape.index === 2
                    ? "url(#slate-white-gradient)"
                    : "url(#slate-cyan-gradient)"
                }
                data-slate-shape={shape.index + 1}
              />
            ))}
          </svg>
        </div>

        <div className={styles.slateDashboard}>
          <div className={styles.slateSummaryRail}>
            {heroMetrics.map((metric) => {
              const presentation = getSlateMetricPresentation(
                metric.label,
                metric.caption,
              );

              return (
                <div
                  key={metric.label}
                  className={styles.slateSummaryCard}
                  data-slate-metric="true"
                >
                  <SlateIcon
                    name={presentation.icon}
                    className={styles.metricIcon}
                  />
                  <span className={styles.slateSummaryLabel}>
                    <span className={styles.slateMetricDefaultCopy}>
                      {metric.label}
                    </span>
                    <span className={styles.slateMetricDesktopCopy}>
                      {presentation.label}
                    </span>
                  </span>
                  <strong className={styles.slateSummaryValue}>
                    {metric.value}
                  </strong>
                  <small>
                    <span className={styles.slateMetricDefaultCopy}>
                      {metric.caption}
                    </span>
                  </small>
                </div>
              );
            })}
          </div>

          <div className={styles.edgePanel}>
            <HomepagePulse initialPoints={pulsePoints} accuracyPoints={accuracyPoints} />
            <div className={styles.edgeCopy}>
              <strong>
                Today&apos;s <span>Edge</span>
              </strong>
              <p>{heroDescription}</p>
            </div>
            {lastUpdatedAt ? (
              <ClientOnly>
                <div className={styles.dataUpdated}>
                  <span>Data updated</span>
                  <small>
                    <i aria-hidden="true"></i>
                    {moment(lastUpdatedAt).isSame(moment(), "day")
                      ? formatLocalStartTime(lastUpdatedAt)
                      : moment(lastUpdatedAt).fromNow()}
                  </small>
                </div>
              </ClientOnly>
            ) : null}
          </div>
        </div>

        <nav className={styles.slateActionRow} aria-label="Homepage tools">
          {HOME_SURFACE_LINKS.slice(0, 4).map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={styles.slateActionLink}
            >
              <SlateIcon
                name={getSlateLinkIcon(link.href)}
                className={styles.slateActionIcon}
              />
              <span>{link.label}</span>
            </Link>
          ))}
        </nav>
      </section>

      <section
        className={styles.gamesStrip}
        aria-labelledby="games-strip-heading"
        data-opening-night={showOpeningNightCountdown || undefined}
      >
        <div className={styles.gamesHeader}>
          <div className={styles.gamesHeaderTitle}>
            <h2 id="games-strip-heading">
              {gamesHeaderText} <span>Games</span>
            </h2>
          </div>
          <button
            type="button"
            onClick={() => changeDate(-1)}
            aria-label="Previous day"
          ></button>
          <div className={styles.dateSelector} ref={dateSelectorRef}>
            <button
              ref={dateButtonRef}
              type="button"
              className={styles.headerAndDate}
              aria-label={`Choose game date, currently ${moment(currentDate).format("MMMM D, YYYY")}`}
              aria-haspopup="dialog"
              aria-expanded={calendarOpen}
              aria-controls="homepage-games-calendar"
              onClick={() => {
                if (!calendarOpen) updateCalendarPosition();
                setCalendarOpen((open) => !open);
              }}
            >
              <span className={styles.dateDisplay}>
                {moment(currentDate).format("ddd, MMM D")}
              </span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => changeDate(1)}
            aria-label="Next day"
          ></button>
          <div
            className={styles.gamesSummary}
            aria-label="Slate summary"
            data-not-updated={notUpdated || undefined}
          >
            <span>
              <strong>{countKnown ? games.length : "—"}</strong>
              {games.length === 1 ? "Game" : "Games"}
              {countKnown ? null : (
                <span className={styles.visuallyHidden}>. Not known yet.</span>
              )}
            </span>
            {notUpdated ? (
              <span className={styles.gamesNotUpdated} role="status">
                <span>
                  Not updated since {lastUpdatedAt ? formatLocalStartTime(lastUpdatedAt) : "the page loaded"}
                </span>
                {onRetry ? (
                  <button type="button" onClick={onRetry} aria-label="Try updating games again">
                    Try again
                  </button>
                ) : null}
              </span>
            ) : (
              <span data-live={liveGames > 0 || undefined}>
                <strong>
                  {!countKnown ? "—" : liveGames > 0 ? liveGames : startedLive + finalGames}
                </strong>
                {liveGames > 0 ? "Live" : startedLive + finalGames === 1 ? "Game started" : "Games started"}
              </span>
            )}
          </div>
        </div>

        <div
          ref={gamesContainerRef}
          className={styles.gamesContainer}
          data-slate-message={showSlateMessage || undefined}
          style={
            heldHeight > 0
              ? ({ "--slate-held-height": `${heldHeight}px` } as CSSProperties)
              : undefined
          }
        >
          {modulePresentation.panelState &&
          !(
            (showOpeningNightCountdown || showPlayoffSnapshot) &&
            modulePresentation.panelState === "empty"
          ) ? (
            <PanelStatus
              state={modulePresentation.panelState}
              message={modulePresentation.message ?? ""}
              className={styles.moduleStatusPanel}
            />
          ) : null}
          {showSlateMessage && monday.isValid() ? (
            <Link
              href={viewAllHref}
              className={`${styles.desktopGamesViewAll} ${styles.desktopSlateWeekLink}`}
            >
              See the week of {monday.format("MMM D")}
              <span aria-hidden="true">›</span>
            </Link>
          ) : null}
          {showOpeningNightCountdown ? (
            <section
              className={styles.openingNightCountdown}
              aria-labelledby="opening-night-countdown-heading"
            >
              <div className={styles.openingNightIntro}>
                <span>{openingNightSeasonLabel}</span>
                <h3 id="opening-night-countdown-heading">
                  <span>Opening night</span>{" "}
                  <span>countdown</span>
                </h3>
                <p>
                  The season opens on{" "}
                  <time dateTime={openingNightTarget?.instant.toISOString()}>
                    {openingNightTarget &&
                      (hasOfficialPuckDrop
                        ? `${formatMonthDayYear(openingNightTarget.parts)} · ${formatClock(openingNightTarget.parts)} ${openingNightTarget.parts.zoneName}`
                        : formatMonthDayYear(openingNightTarget.parts))}.
                  </time>
                </p>
                <small>
                  {hasOfficialPuckDrop
                    ? "Puck-drop time from the official NHL schedule."
                    : "Official season date from the FHFH registry; puck-drop time updates when the NHL schedule is available."}
                </small>
              </div>
              <div
                className={styles.countdownGrid}
                aria-label="Time remaining until NHL opening night"
              >
                {COUNTDOWN_UNITS.map(([key, label]) => (
                  <span className={styles.countdownUnit} key={key}>
                    <strong>
                      {openingNightCountdown
                        ? String(openingNightCountdown[key]).padStart(2, "0")
                        : "--"}
                    </strong>
                    <small>{label}</small>
                  </span>
                ))}
              </div>
            </section>
          ) : null}
          {showPlayoffSnapshot && playoffBracket ? (
            <div
              className={
                games.length > 0 ? styles.playoffBracketWithGames : undefined
              }
            >
              <HomepagePlayoffBracket
                currentDate={currentDate}
                games={games}
                playoffBracket={playoffBracket}
                postseasonYear={playoffSeasonYear}
                playoffWeekGames={getShownHomepageGames(playoffWeekGames, { notUpdated, lastUpdatedAt })}
              />
            </div>
          ) : null}
          {showAdaptiveGames ? (
            <div className={styles.gamesGrid}>
              {games.map((game) => {
                const homeTeam = game.homeTeam;
                const awayTeam = game.awayTeam;

                if (!homeTeam?.abbrev || !awayTeam?.abbrev) return null;
                const broadcast = game?.tvBroadcasts?.[0]?.network ?? null;
                const presentation = getHomepageGamePresentation(game)!;

                return (
                  <Link
                    key={game.id}
                    href={`/game/${game.id}`}
                    className={styles.gameLink}
                  >
                    <div
                      className={styles.combinedGameCard}
                      data-score-not-updated={presentation.staleLabel ? true : undefined}
                      style={getGameColorStyle(
                        homeTeam.abbrev,
                        awayTeam.abbrev,
                      )}
                    >
                      <span className={styles.broadcastLabel}>
                        {presentation.staleLabel ??
                          presentation.scheduleNote ??
                          broadcast ?? getDisplayGameState(game.gameState)}
                      </span>
                      <div
                        className={styles.awayTeamLogo}
                        title={`AWAY ${awayTeam?.abbrev ?? ""} record: ${awayTeam?.record ?? "n/a"}`}
                      >
                        <OptimizedImage
                          src={getTeamLogoSvg(awayTeam.abbrev)}
                          className={styles.leftImage}
                          alt={`${awayTeam.abbrev} logo`}
                          width={52}
                          height={52}
                          priority={false}
                          fallbackSrc={fallbackNHLLogo}
                        />
                        <strong className={styles.teamAbbreviation}>
                          {awayTeam.abbrev}
                        </strong>
                        <span className={styles.teamRecord}>
                          {typeof awayTeam?.record === "string"
                            ? awayTeam.record
                            : ""}
                        </span>
                      </div>
                      <div className={styles.gameTimeInfo}>
                        <span className={styles.gameState}>
                          {isLiveGameState(game.gameState)
                            ? formatPeriodText(
                                game?.periodDescriptor?.number ?? game?.period,
                                game?.periodDescriptor?.periodType ??
                                  game?.periodType,
                                game?.clock &&
                                  game.clock.inIntermission !== undefined
                                  ? game.clock.inIntermission
                                  : game?.inIntermission,
                              )
                            : presentation.scheduleNote ?? getDisplayGameState(game.gameState)}
                        </span>
                        <ClientOnly>
                          <span className={styles.gameTimeText}>
                            {isLiveGameState(game.gameState)
                              ? !(game?.clock &&
                                game.clock.inIntermission !== undefined
                                  ? game.clock.inIntermission
                                  : game?.inIntermission)
                                ? game?.clock?.timeRemaining ||
                                  game?.timeRemaining ||
                                  "--:--"
                                : ""
                              : formatLocalStartTime(game.startTimeUTC)}
                          </span>
                        </ClientOnly>
                        <span className={styles.matchupDivider}>vs</span>
                      </div>
                      <div
                        className={styles.homeTeamLogo}
                        title={`HOME ${homeTeam?.abbrev ?? ""} record: ${homeTeam?.record ?? "n/a"}`}
                      >
                        <OptimizedImage
                          src={getTeamLogoSvg(homeTeam.abbrev)}
                          className={styles.rightImage}
                          alt={`${homeTeam.abbrev} logo`}
                          width={52}
                          height={52}
                          priority={false}
                          fallbackSrc={fallbackNHLLogo}
                        />
                        <strong className={styles.teamAbbreviation}>
                          {homeTeam.abbrev}
                        </strong>
                        <span className={styles.teamRecord}>
                          {typeof homeTeam?.record === "string"
                            ? homeTeam.record
                            : ""}
                        </span>
                      </div>
                      {homeTeam.score != null || awayTeam.score != null ? (
                        <span className={styles.gameScore}>
                          {awayTeam.score ?? "–"}–{homeTeam.score ?? "–"}
                        </span>
                      ) : null}
                    </div>
                  </Link>
                );
              })}
            </div>
          ) : null}
          {showAdaptiveGames ? (
            <HomepageDesktopGameSlates
              mode={slateMode}
              gameCount={games.length}
              viewAllHref={viewAllHref}
              groups={gameGroups}
              predictionNotice={predictionNotice}
              getGameColorStyle={getGameColorStyle}
            />
          ) : null}
          {showAdaptiveGames ? (
            <div
              className={styles.mobileGamesSlate}
              data-mobile-slate="true"
              data-slate-mode={slateMode}
              data-game-count={games.length}
              aria-label={`${slateMode} slate, ${plural(games.length, "game")}`}
            >
              {slateMode === "light" ? (
                <div className={styles.mobileGameGroup}>
                  {orderedGames.map((game) => (
                    <MobileGameItem
                      key={game.id}
                      game={game}
                      mode={slateMode}
                    />
                  ))}
                </div>
              ) : (
                gameGroups.map((group) => (
                  <section
                    className={styles.mobileGameGroup}
                    data-game-group={group.key}
                    aria-labelledby={`mobile-${group.key}-games`}
                    key={group.key}
                  >
                    <h3 id={`mobile-${group.key}-games`}>
                      {group.label} <span>({group.games.length})</span>
                    </h3>
                    {group.games.map((game) => (
                      <MobileGameItem
                        key={game.id}
                        game={game}
                        mode={slateMode}
                      />
                    ))}
                  </section>
                ))
              )}
              <HomepagePredictionNotice notice={predictionNotice} />
              <Link
                href={viewAllHref}
                className={styles.mobileGamesViewAll}
              >
                View all {plural(games.length, "game")}
                <span aria-hidden="true">›</span>
              </Link>
            </div>
          ) : null}
        </div>
      </section>
      {calendar}
    </div>
  );
}
