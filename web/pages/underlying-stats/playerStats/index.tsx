import type { EntityRatingsOverlayStatus } from "lib/underlying-stats/entityRatingsOverlay";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useRouter } from "next/router";

import PlayerStatsExpandedRowChart from "components/underlying-stats/PlayerStatsExpandedRowChart";
import PlayerStatsFilters from "components/underlying-stats/PlayerStatsFilters";
import PlayerStatsTable from "components/underlying-stats/PlayerStatsTable";
import UlsStatusPanel from "components/underlying-stats/UlsStatusPanel";
import type { PlayerStatsColumnDefinition } from "components/underlying-stats/playerStatsColumns";
import {
  getPlayerStatsColumns,
  resolvePlayerStatsTableFamily,
} from "components/underlying-stats/playerStatsColumns";
import Spinner from "components/Spinner/Spinner";
import {
  applyPlayerStatsScopeChange,
  applyPlayerStatsModeChange,
  buildPlayerStatsSearchParams,
  buildPlayerStatsDetailHref,
  createDefaultLandingFilterState,
  getDefaultLandingSortState,
  parsePlayerStatsFilterStateFromQuery,
  serializePlayerStatsFilterStateToQuery,
  validatePlayerStatsFilterState,
} from "lib/underlying-stats/playerStatsFilters";
import {
  buildGoalieStatsLandingApiPath,
  buildGoalieStatsDetailHref,
  createDefaultGoalieLandingFilterState,
} from "lib/underlying-stats/goalieStatsQueries";
import {
  buildPlayerStatsLandingApiPath,
  type PlayerStatsLandingApiRow,
  type PlayerStatsLandingApiResponse,
} from "lib/underlying-stats/playerStatsQueries";
import {
  PLAYER_STATS_CLIENT_CACHE_TTL_MS,
  getPlayerStatsClientCachedResponse,
  isViewOnlyPlayerStatsRequestChange,
  setPlayerStatsClientCachedResponse,
} from "lib/underlying-stats/playerStatsClientCache";
import type { PlayerStatsLandingFilterState } from "lib/underlying-stats/playerStatsTypes";
import type { UlsRouteStatus } from "lib/underlying-stats/ulsRouteStatus";
import { teamsInfo } from "lib/teamsInfo";

import styles from "./playerStats.module.scss";
import UnderlyingStatsLandingShell from "components/underlying-stats/UnderlyingStatsLandingShell";

const LANDING_RESPONSE_CACHE_PREFIX = "player-stats-landing-response";
const INITIAL_LANDING_PLAYER_ROW_COUNT = 100;
type LandingPageVariant = "player" | "goalie";

type LandingPageShell = {
  title: string;
  description: string;
  breadcrumbLabel: string;
  heroTitle: string;
  heroLead: string;
  defaultSpanLabel: string;
  activeFamilyLabel: string;
  preparingFiltersMessage: string;
  emptyRowsMessage: string;
  placeholderMessage: string;
};

type LandingSummaryChip =
  | {
      key: string;
      label: string;
      progress?: undefined;
    }
  | {
      key: string;
      label: string;
      progress: {
        current: number;
        total: number;
      };
    };

function buildLandingPageRequestState(
  state: PlayerStatsLandingFilterState,
  pageSize = INITIAL_LANDING_PLAYER_ROW_COUNT,
): PlayerStatsLandingFilterState {
  return {
    ...state,
    view: {
      ...state.view,
      pagination: {
        page: 1,
        pageSize,
      },
    },
  };
}

function skaterRatingSortUnavailable(sortKey: string | null): boolean {
  return sortKey === "offensiveRating" || sortKey === "defensiveRating";
}

function normalizeLandingRatingSort(
  state: PlayerStatsLandingFilterState,
  variant: LandingPageVariant,
): PlayerStatsLandingFilterState {
  if (variant !== "player" || !skaterRatingSortUnavailable(state.view.sort.sortKey)) return state;
  return {
    ...state,
    view: {
      ...state.view,
      sort: getDefaultLandingSortState(state.primary.statMode, state.primary.displayMode),
    },
  };
}

async function fetchLandingApiResponse(
  requestPath: string,
  fallbackErrorMessage: string,
  signal: AbortSignal,
): Promise<PlayerStatsLandingApiResponse> {
  const response = await fetch(requestPath, { signal });
  const payload = (await response.json()) as
    | PlayerStatsLandingApiResponse
    | { error?: string; issues?: string[] };

  if (!response.ok) {
    const errorPayload = payload as { error?: string; issues?: string[] };
    throw new Error(errorPayload.error ?? fallbackErrorMessage);
  }

  return payload as PlayerStatsLandingApiResponse;
}

function buildLandingPageProgressLabel(args: {
  loadedRowCount: number;
  totalRowCount: number;
  variant: LandingPageVariant;
}) {
  const remainingRowCount = Math.max(
    args.totalRowCount - args.loadedRowCount,
    0,
  );
  const nextChunkSize = Math.min(
    INITIAL_LANDING_PLAYER_ROW_COUNT,
    remainingRowCount,
  );

  const rowLabel = args.variant === "goalie" ? "goalies" : "rows";

  return `Loading next ${nextChunkSize} ${rowLabel} (${args.loadedRowCount}/${args.totalRowCount})`;
}

function formatElapsedSeconds(elapsedMs: number) {
  return `${Math.max(1, Math.floor(elapsedMs / 1000))}s`;
}

function buildColdLoadStatus(elapsedMs: number, variant: LandingPageVariant) {
  const isGoalie = variant === "goalie";

  if (elapsedMs >= 12000) {
    return {
      title: isGoalie
        ? `Still building goalie rows (${formatElapsedSeconds(elapsedMs)})`
        : `Still building landing rows (${formatElapsedSeconds(elapsedMs)})`,
      message: isGoalie
        ? "This first goalie season load is still running on the server. The page has not hung; it is rebuilding the current sorted goalie aggregate from persisted game summaries."
        : "This first season load is still running on the server. The page has not hung; it is rebuilding the current sorted landing aggregate from persisted game summaries.",
      chipLabel: `Cold load ${formatElapsedSeconds(elapsedMs)}`,
    };
  }

  if (elapsedMs >= 5000) {
    return {
      title: isGoalie
        ? `Warming goalie aggregate (${formatElapsedSeconds(elapsedMs)})`
        : `Warming landing aggregate (${formatElapsedSeconds(elapsedMs)})`,
      message: isGoalie
        ? "Cold goalie season loads can take around 10 to 20 seconds the first time while the table aggregate warms. Once it completes, repeat loads should be much faster."
        : "Cold season loads can take around 10 to 20 seconds the first time while the table aggregate warms. Once it completes, repeat loads should be much faster.",
      chipLabel: `Warming ${formatElapsedSeconds(elapsedMs)}`,
    };
  }

  return {
    title: isGoalie ? "Loading first 100 goalies" : "Loading first 100 rows",
    message: isGoalie
      ? "Building the initial sorted goalie rows for the current query. This can be slow on the first season request."
      : "Building the initial sorted landing rows for the current query. This can be slow on the first season request.",
    chipLabel: isGoalie
      ? "Loading first 100 goalies"
      : "Loading first 100 rows",
  };
}

function getLandingPageShell(variant: LandingPageVariant): LandingPageShell {
  if (variant === "goalie") {
    return {
      title: "Goalie Underlying Stats | FHFHockey",
      description:
        "Dedicated goalie underlying stats with goalie-first defaults, sortable tables, and staged loading.",
      breadcrumbLabel: "Goalie Stats",
      heroTitle: "Goalie Underlying Stats",
      heroLead:
        "Dedicated goalie landing state on top of the shared summary pipeline, with goalie-first defaults and dedicated route contracts.",
      defaultSpanLabel: "Default Goalie Span",
      activeFamilyLabel: "Active Goalie Table",
      preparingFiltersMessage: "Preparing goalie underlying stats filters...",
      emptyRowsMessage:
        "No goalies matched the current filter combination. Widen the scope or reset filters.",
      placeholderMessage:
        "The goalie landing page is using the dedicated route contract, but native aggregated goalie rows are still pending implementation.",
    };
  }

  return {
    title: "Player Underlying Stats | FHFHockey",
    description:
      "Compare skaters and goalies across shared underlying-stat views with sortable tables and drill-down player logs.",
    breadcrumbLabel: "Skater Stats",
    heroTitle: "Skater Underlying Stats",
    heroLead:
      "Sortable skater landing tables with shared season and team filters, staged loading, and optional ratings overlays once the daily skater products are populated.",
    defaultSpanLabel: "Default Skater Span",
    activeFamilyLabel: "Current Skater Table",
    preparingFiltersMessage: "Preparing player underlying stats filters...",
    emptyRowsMessage:
      "No players matched the current filter combination. Widen the scope or reset filters.",
    placeholderMessage:
      "The landing page is using the server query contract, but native aggregated player rows are still pending implementation.",
  };
}

function mergeLandingRows(
  currentRows: readonly PlayerStatsLandingApiRow[],
  incomingRows: readonly PlayerStatsLandingApiRow[],
) {
  const mergedRows = [...currentRows];
  const seenRowKeys = new Set(currentRows.map((row) => row.rowKey));

  for (const row of incomingRows) {
    if (seenRowKeys.has(row.rowKey)) {
      continue;
    }

    seenRowKeys.add(row.rowKey);
    mergedRows.push(row);
  }

  return mergedRows;
}

type PlayerUnderlyingStatsLandingPageProps = {
  variant?: LandingPageVariant;
};

export default function PlayerUnderlyingStatsLandingPage({
  variant = "player",
}: PlayerUnderlyingStatsLandingPageProps) {
  const router = useRouter();
  const pageShell = useMemo(() => getLandingPageShell(variant), [variant]);
  const defaultLandingState = useMemo(() => {
    if (variant === "goalie") {
      return createDefaultGoalieLandingFilterState({
        pageSize: INITIAL_LANDING_PLAYER_ROW_COUNT,
      });
    }

    return createDefaultLandingFilterState({
      pageSize: INITIAL_LANDING_PLAYER_ROW_COUNT,
    });
  }, [variant]);
  const [filterState, setFilterState] = useState(defaultLandingState);
  const [landingData, setLandingData] =
    useState<PlayerStatsLandingApiResponse | null>(null);
  const [routeStatus, setRouteStatus] = useState<UlsRouteStatus | null>(null);
  const [landingDataRequestPath, setLandingDataRequestPath] = useState<
    string | null
  >(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingRemainingRows, setIsLoadingRemainingRows] = useState(false);
  const [loadingElapsedMs, setLoadingElapsedMs] = useState(0);
  const [tableError, setTableError] = useState<string | null>(null);
  const [backgroundLoadError, setBackgroundLoadError] = useState<string | null>(
    null,
  );
  const [expandedRowKey, setExpandedRowKey] = useState<string | null>(null);
  const [expandedMetricByRowKey, setExpandedMetricByRowKey] = useState<
    Record<string, string>
  >({});
  const hasHydratedFromQueryRef = useRef(false);
  const isApplyingHydratedQueryRef = useRef(false);
  const lastAppliedQueryStringRef = useRef<string | null>(null);
  const landingResponseCacheRef = useRef(
    new Map<
      string,
      {
        cachedAt: number;
        payload: PlayerStatsLandingApiResponse;
      }
    >(),
  );

  useEffect(() => {
    if (!router.isReady) {
      return;
    }

    const parsedState = buildLandingPageRequestState(
      normalizeLandingRatingSort(
        parsePlayerStatsFilterStateFromQuery(router.query, defaultLandingState),
        variant,
      ),
    );
    const normalizedQueryString =
      buildPlayerStatsSearchParams(parsedState).toString();

    if (
      hasHydratedFromQueryRef.current &&
      lastAppliedQueryStringRef.current === normalizedQueryString
    ) {
      return;
    }

    const currentQueryString =
      buildPlayerStatsSearchParams(filterState).toString();
    isApplyingHydratedQueryRef.current =
      currentQueryString !== normalizedQueryString;
    hasHydratedFromQueryRef.current = true;
    lastAppliedQueryStringRef.current = normalizedQueryString;
    setFilterState(parsedState);
  }, [defaultLandingState, filterState, router.isReady, router.query, variant]);

  useEffect(() => {
    const controller = new AbortController();

    void fetch("/api/v1/underlying-stats/route-status", {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error("Unable to load route status.");
        }

        return (await response.json()) as {
          success: boolean;
          status?: UlsRouteStatus;
        };
      })
      .then((payload) => {
        if (payload.success && payload.status) {
          setRouteStatus(payload.status);
        }
      })
      .catch(() => {});

    return () => {
      controller.abort();
    };
  }, []);

  const landingRequestPath = useMemo(() => {
    const requestState = buildLandingPageRequestState(filterState);

    return variant === "goalie"
      ? buildGoalieStatsLandingApiPath(requestState)
      : buildPlayerStatsLandingApiPath(requestState);
  }, [filterState, variant]);
  const validation = useMemo(
    () => validatePlayerStatsFilterState(filterState),
    [filterState],
  );
  const defaultLandingQueryString = useMemo(
    () =>
      buildPlayerStatsSearchParams(
        buildLandingPageRequestState(defaultLandingState),
      ).toString(),
    [defaultLandingState],
  );
  const activeLandingQueryString = useMemo(
    () =>
      buildPlayerStatsSearchParams(
        buildLandingPageRequestState(filterState),
      ).toString(),
    [filterState],
  );
  const canResetFilters =
    activeLandingQueryString !== defaultLandingQueryString;

  useEffect(() => {
    if (
      isApplyingHydratedQueryRef.current &&
      activeLandingQueryString === lastAppliedQueryStringRef.current
    ) {
      isApplyingHydratedQueryRef.current = false;
    }
  }, [activeLandingQueryString]);

  useEffect(() => {
    if (
      !router.isReady ||
      !hasHydratedFromQueryRef.current ||
      isApplyingHydratedQueryRef.current
    ) {
      return;
    }

    const nextQueryString = buildPlayerStatsSearchParams(
      buildLandingPageRequestState(filterState),
    ).toString();
    if (lastAppliedQueryStringRef.current === nextQueryString) {
      return;
    }

    lastAppliedQueryStringRef.current = nextQueryString;

    void router.replace(
      {
        pathname: router.pathname,
        query: serializePlayerStatsFilterStateToQuery(
          buildLandingPageRequestState(filterState),
        ),
      },
      undefined,
      { shallow: true },
    );
  }, [filterState, router]);

  useEffect(() => {
    if (
      !router.isReady ||
      !hasHydratedFromQueryRef.current ||
      isApplyingHydratedQueryRef.current
    ) {
      return;
    }

    if (lastAppliedQueryStringRef.current !== activeLandingQueryString) {
      return;
    }

    if (!validation.isValid) {
      setIsLoading(false);
      setIsLoadingRemainingRows(false);
      setLandingData(null);
      setLandingDataRequestPath(null);
      setTableError(null);
      setBackgroundLoadError(null);
      return;
    }

    const controller = new AbortController();

    const cachedResponse = getPlayerStatsClientCachedResponse({
      requestPath: landingRequestPath,
      storagePrefix: LANDING_RESPONSE_CACHE_PREFIX,
      memoryCache: landingResponseCacheRef.current,
      ttlMs: PLAYER_STATS_CLIENT_CACHE_TTL_MS,
    });
    if (cachedResponse) {
      setLandingData(cachedResponse.payload);
      setLandingDataRequestPath(landingRequestPath);
      setTableError(null);
      setBackgroundLoadError(null);
    }

    setIsLoading(true);
    setIsLoadingRemainingRows(false);
    setTableError(null);
    setBackgroundLoadError(null);

    void fetchLandingApiResponse(
      landingRequestPath,
      variant === "goalie"
        ? "Unable to load goalie underlying stats from the server."
        : "Unable to load player underlying stats from the server.",
      controller.signal,
    )
      .then((nextPayload) => {
        setPlayerStatsClientCachedResponse({
          requestPath: landingRequestPath,
          storagePrefix: LANDING_RESPONSE_CACHE_PREFIX,
          memoryCache: landingResponseCacheRef.current,
          payload: nextPayload,
        });
        setLandingData(nextPayload);
        setLandingDataRequestPath(landingRequestPath);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }

        setTableError(
          error instanceof Error
            ? error.message
            : variant === "goalie"
              ? "Unable to load goalie underlying stats from the server."
              : "Unable to load player underlying stats from the server.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => controller.abort();
  }, [
    activeLandingQueryString,
    landingRequestPath,
    router.isReady,
    validation.isValid,
    variant,
  ]);

  const handleLoadMore = async () => {
    if (
      landingData == null ||
      isLoadingRemainingRows ||
      landingData.rows.length >= landingData.pagination.totalRows
    ) {
      return;
    }

    const nextPage =
      Math.floor(landingData.rows.length / INITIAL_LANDING_PLAYER_ROW_COUNT) +
      1;
    const nextPageState = {
      ...buildLandingPageRequestState(filterState),
      view: {
        ...filterState.view,
        pagination: {
          page: nextPage,
          pageSize: INITIAL_LANDING_PLAYER_ROW_COUNT,
        },
      },
    };
    const nextRequestPath =
      variant === "goalie"
        ? buildGoalieStatsLandingApiPath(nextPageState)
        : buildPlayerStatsLandingApiPath(nextPageState);
    const controller = new AbortController();

    setIsLoadingRemainingRows(true);
    setBackgroundLoadError(null);

    try {
      const cachedPageCandidate = getPlayerStatsClientCachedResponse({
        requestPath: nextRequestPath,
        storagePrefix: LANDING_RESPONSE_CACHE_PREFIX,
        memoryCache: landingResponseCacheRef.current,
        ttlMs: PLAYER_STATS_CLIENT_CACHE_TTL_MS,
      });
      const cachedPageResponse =
        cachedPageCandidate?.payload.pagination.page === nextPage
          ? cachedPageCandidate
          : null;
      const nextPayload = cachedPageResponse
        ? cachedPageResponse.payload
        : await fetchLandingApiResponse(
            nextRequestPath,
            variant === "goalie"
              ? "Unable to load more goalie underlying stats."
              : "Unable to load more player underlying stats.",
            controller.signal,
          );

      if (!cachedPageResponse) {
        setPlayerStatsClientCachedResponse({
          requestPath: nextRequestPath,
          storagePrefix: LANDING_RESPONSE_CACHE_PREFIX,
          memoryCache: landingResponseCacheRef.current,
          payload: nextPayload,
        });
      }

      const nextRows = mergeLandingRows(landingData.rows, nextPayload.rows);
      setLandingData({
        ...landingData,
        rows: nextRows,
        pagination: {
          ...landingData.pagination,
          page: 1,
          pageSize: nextRows.length,
        },
      });
    } catch (error: unknown) {
      setBackgroundLoadError(
        error instanceof Error
          ? error.message
          : variant === "goalie"
            ? "Unable to load more goalie rows."
            : "Unable to load more player rows.",
      );
    } finally {
      setIsLoadingRemainingRows(false);
    }
  };

  const canRenderStaleLandingData =
    landingData?.rows.length != null &&
    landingData.rows.length > 0 &&
    isLoading &&
    isViewOnlyPlayerStatsRequestChange(
      landingDataRequestPath,
      landingRequestPath,
    );
  const loadedRowCount = landingData?.rows.length ?? 0;
  const totalRowCount = landingData?.pagination.totalRows ?? loadedRowCount;
  const isProgressivelyHydratingRows =
    isLoadingRemainingRows && totalRowCount > loadedRowCount;
  const rowLoadProgress =
    totalRowCount > 0 ? Math.min(loadedRowCount / totalRowCount, 1) : 0;
  const coldLoadStatus = useMemo(
    () => buildColdLoadStatus(loadingElapsedMs, variant),
    [loadingElapsedMs, variant],
  );

  useEffect(() => {
    if (!isLoading || canRenderStaleLandingData) {
      setLoadingElapsedMs(0);
      return;
    }

    const startedAt = Date.now();
    setLoadingElapsedMs(0);

    const intervalId = window.setInterval(() => {
      setLoadingElapsedMs(Date.now() - startedAt);
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [canRenderStaleLandingData, isLoading, landingRequestPath]);

  const seasonOptions = useMemo(
    () =>
      buildSeasonOptions(
        filterState.primary.seasonRange.throughSeasonId ??
          defaultLandingState.primary.seasonRange.throughSeasonId,
      ),
    [
      defaultLandingState.primary.seasonRange.throughSeasonId,
      filterState.primary.seasonRange.throughSeasonId,
    ],
  );
  const teamOptions = useMemo(() => buildTeamOptions(), []);

  const tableFamily = resolvePlayerStatsTableFamily(
    filterState.primary.statMode,
    filterState.primary.displayMode,
  );
  const timeframeColumns = useMemo<PlayerStatsColumnDefinition[]>(
    () =>
      filterState.expandable.scope.kind === "none"
        ? []
        : [
            {
              key: "windowStartDate",
              label: "From",
              sortKey: "windowStartDate",
              format: "date",
              align: "center",
              isIdentity: true,
            },
            {
              key: "windowEndDate",
              label: "Through",
              sortKey: "windowEndDate",
              format: "date",
              align: "center",
              isIdentity: true,
            },
          ],
    [filterState.expandable.scope.kind],
  );
  // Ratings are today's snapshot: shown only for the current season and an
  // open-ended window, labelled with their snapshot dates (decision 91).
  const ratingsOverlay = (
    landingData as
      | (PlayerStatsLandingApiResponse & {
          ratingsOverlay?: EntityRatingsOverlayStatus;
        })
      | null
  )?.ratingsOverlay;
  const ratingColumns = useMemo<PlayerStatsColumnDefinition[]>(() => {
    if (ratingsOverlay?.status !== "current") {
      return [];
    }

    const withDate = (label: string, date: string | null) =>
      date ? `${label} (as of ${formatRatingSnapshotDate(date)})` : label;

    return variant === "goalie"
      ? [
          {
            key: "goalieRating",
            label: withDate("Goalie Rating", ratingsOverlay.goalieSnapshotDate),
            sortKey: "goalieRating",
            format: "decimal",
            align: "right",
          },
          {
            key: "goalieRatingRank",
            label: withDate("Goalie Rank", ratingsOverlay.goalieSnapshotDate),
            sortKey: "goalieRatingRank",
            format: "integer",
            align: "right",
          },
        ]
      : [
          {
            key: "offensiveRating",
            label: withDate("Off Rating", ratingsOverlay.offensiveSnapshotDate),
            sortKey: "offensiveRating",
            sortable: false,
            format: "decimal",
            align: "right",
          },
          {
            key: "defensiveRating",
            label: withDate("Def Rating", ratingsOverlay.defensiveSnapshotDate),
            sortKey: "defensiveRating",
            sortable: false,
            format: "decimal",
            align: "right",
          },
        ];
  }, [ratingsOverlay, variant]);
  const activeTableFamily = landingData?.family ?? tableFamily;
  const chartMetricColumns = useMemo(
    () =>
      getPlayerStatsColumns(activeTableFamily).filter(
        (column) =>
          column.key !== "playerName" &&
          column.key !== "teamLabel" &&
          column.key !== "positionCode",
      ),
    [activeTableFamily],
  );
  const defaultExpandedMetricKey = useMemo(
    () =>
      resolveDefaultExpandedMetricKey(
        chartMetricColumns,
        landingData?.sort.sortKey ?? filterState.view.sort.sortKey,
      ),
    [
      chartMetricColumns,
      filterState.view.sort.sortKey,
      landingData?.sort.sortKey,
    ],
  );

  const summaryChips: LandingSummaryChip[] = [
    {
      key: "seasonRange",
      label: formatSeasonRange(
        filterState.primary.seasonRange.fromSeasonId,
        filterState.primary.seasonRange.throughSeasonId,
      ),
    },
    {
      key: "seasonType",
      label: formatSeasonType(filterState.primary.seasonType),
    },
    { key: "strength", label: formatStrength(filterState.primary.strength) },
    {
      key: "scoreState",
      label: formatScoreState(filterState.primary.scoreState),
    },
    {
      key: "mode",
      label: formatMode(
        filterState.primary.statMode,
        filterState.primary.displayMode,
      ),
    },
    { key: "scope", label: formatActiveScope(filterState.expandable.scope) },
    {
      key: "tradeMode",
      label: formatTradeMode(filterState.expandable.tradeMode, variant),
    },
    {
      key: "rows",
      label: isLoading
        ? coldLoadStatus.chipLabel
        : isProgressivelyHydratingRows
          ? variant === "goalie"
            ? `Loading remaining goalies (${loadedRowCount}/${totalRowCount})`
            : `Loading remaining rows (${loadedRowCount}/${totalRowCount})`
          : `Rows ready (${loadedRowCount}/${totalRowCount})`,
      progress: {
        current: loadedRowCount,
        total: totalRowCount,
      },
    },
  ];

  // Decision 111: stale (pre-fix) goalie summaries are never served; while
  // they are rebuilt the page says so instead of showing an unexplained table.
  const recalculatingStatus = landingData?.summaryStatus;
  const recalculatingMessage = recalculatingStatus
    ? `${variant === "goalie" ? "Goalie" : "Player"} stats are being recalculated with corrected formulas: ${recalculatingStatus.pendingGameCount} of ${recalculatingStatus.totalGameCount} games are pending. The table fills in once the rebuild finishes.`
    : null;
  const recalculatingTitle =
    variant === "goalie" ? "Recalculating goalie stats" : "Recalculating player stats";
  const tableState =
    !router.isReady || !hasHydratedFromQueryRef.current
      ? {
          kind: "loading" as const,
          message: pageShell.preparingFiltersMessage,
        }
      : !validation.isValid
        ? {
            kind: "warning" as const,
            title: "Invalid filter combination",
            message: formatLandingValidationMessage(validation.issues),
          }
        : isLoading && !canRenderStaleLandingData
          ? {
              kind: "loading" as const,
              message: coldLoadStatus.message,
            }
          : tableError && !landingData?.rows.length
            ? {
                kind: "error" as const,
                message: tableError,
              }
            : landingData?.rows.length
              ? null
              : {
                  kind: "empty" as const,
                  message:
                    recalculatingMessage ??
                    (landingData?.placeholder
                      ? pageShell.placeholderMessage
                      : pageShell.emptyRowsMessage),
                };

  const pageStatusBanner = tableState
    ? {
        title:
          tableState.kind === "loading"
            ? coldLoadStatus.title
            : tableState.kind === "warning"
              ? (tableState.title ?? "Invalid filter combination")
              : tableState.kind === "error"
                ? "Query error"
                : tableState.kind === "empty"
                  ? recalculatingMessage
                    ? recalculatingTitle
                    : variant === "goalie"
                      ? "No goalie rows"
                      : "No landing rows"
                  : variant === "goalie"
                    ? "Loading goalie rows"
                    : "Loading landing rows",
        message: tableState.message,
        tone: tableState.kind,
      }
    : tableError && landingData?.rows.length
      ? {
          title:
            variant === "goalie"
              ? "Using cached goalie rows"
              : "Using cached landing rows",
          message: `${tableError} Showing the last successful result while the refresh failed.`,
          tone: "warning" as const,
        }
      : recalculatingMessage
        ? {
            title: recalculatingTitle,
            message: recalculatingMessage,
            tone: "warning" as const,
          }
      : canRenderStaleLandingData
        ? {
            title:
              variant === "goalie"
                ? "Refreshing goalie rows"
                : "Refreshing landing rows",
            message:
              "Updating the current table in the background while preserving the last loaded result.",
            tone: "loading" as const,
          }
        : null;

  function handleResetFilters() {
    setLandingData(null);
    setLandingDataRequestPath(null);
    setTableError(null);
    setBackgroundLoadError(null);
    setIsLoadingRemainingRows(false);
    setExpandedRowKey(null);
    setExpandedMetricByRowKey({});
    setFilterState(defaultLandingState);
  }

  useEffect(() => {
    if (expandedRowKey == null) {
      return;
    }

    const visibleRows = landingData?.rows ?? [];
    if (!visibleRows.some((row) => row.rowKey === expandedRowKey)) {
      setExpandedRowKey(null);
    }
  }, [expandedRowKey, landingData]);

  function handleExpandedRowToggle(
    row: PlayerStatsLandingApiRow,
    preferredMetricKey?: string,
  ) {
    const nextRowKey = row.rowKey;

    if (expandedRowKey === nextRowKey) {
      setExpandedRowKey(null);
      return;
    }

    const nextMetricKey =
      preferredMetricKey ??
      expandedMetricByRowKey[nextRowKey] ??
      defaultExpandedMetricKey;

    if (nextMetricKey) {
      setExpandedMetricByRowKey((current) => ({
        ...current,
        [nextRowKey]: nextMetricKey,
      }));
    }

    setExpandedRowKey(nextRowKey);
  }

  return (
    <UnderlyingStatsLandingShell
      title={pageShell.title}
      description={pageShell.description}
      breadcrumbLabel={pageShell.breadcrumbLabel}
      heroTitle={
        variant === "goalie" ? (
          pageShell.heroTitle
        ) : (
          <>
            <span className={styles.accent}> Underlying </span>Stats
          </>
        )
      }
      heroLead={pageShell.heroLead}
      defaultSpanLabel={pageShell.defaultSpanLabel}
      defaultSpanValue={formatSeasonRange(
        defaultLandingState.primary.seasonRange.fromSeasonId,
        defaultLandingState.primary.seasonRange.throughSeasonId,
      )}
      activeFamilyLabel={pageShell.activeFamilyLabel}
      activeFamilyValue={formatTableFamily(tableFamily)}
      sectionAriaLabel={variant === "goalie" ? "Goalie table" : "Player table"}
      utilityLinkHref="/underlying-stats"
      utilityLinkLabel="Return to team intelligence landing"
      sectionHeader={
        <>
          <div className={styles.chipRow} aria-label="Current landing defaults">
            {summaryChips.map((chip) => (
              <span
                key={chip.key}
                className={styles.chip}
                data-progress={chip.progress ? "true" : "false"}
                style={
                  chip.progress
                    ? ({
                        "--chip-progress": `${
                          Math.round(
                            (chip.progress.total > 0
                              ? chip.progress.current / chip.progress.total
                              : rowLoadProgress) * 10000,
                          ) / 100
                        }%`,
                      } as CSSProperties)
                    : undefined
                }
              >
                {chip.progress ? (
                  <span
                    className={styles.chipProgressFill}
                    aria-hidden="true"
                  />
                ) : null}
                <span className={styles.chipLabel}>{chip.label}</span>
              </span>
            ))}
          </div>
          <UlsStatusPanel
            status={routeStatus}
            variant={variant === "goalie" ? "goalie" : "skater"}
          />
        </>
      }
    >
      <div className={styles.tableFrame}>
        {pageStatusBanner ? (
          <div
            className={styles.stateBanner}
            data-tone={pageStatusBanner.tone}
            role={pageStatusBanner.tone === "error" ? "alert" : "status"}
            aria-live={
              pageStatusBanner.tone === "loading" ? "polite" : undefined
            }
          >
            <div className={styles.stateBannerLead}>
              {pageStatusBanner.tone === "loading" ? (
                <Spinner className={styles.stateBannerSpinner} size="small" />
              ) : null}
              <div className={styles.stateBannerCopy}>
                <p className={styles.stateBannerTitle}>
                  {pageStatusBanner.title}
                </p>
                <p className={styles.stateBannerMessage}>
                  {pageStatusBanner.message}
                </p>
              </div>
            </div>
            {canResetFilters &&
            (pageStatusBanner.tone === "warning" ||
              pageStatusBanner.tone === "error" ||
              pageStatusBanner.tone === "empty") ? (
              <button
                type="button"
                className={styles.resetButton}
                onClick={handleResetFilters}
              >
                Reset landing filters
              </button>
            ) : null}
          </div>
        ) : null}
        <PlayerStatsFilters
          state={filterState}
          seasonOptions={seasonOptions}
          teamOptions={teamOptions}
          surfaceLabel={variant === "goalie" ? "Goalie stats" : "Player stats"}
          hideModeControl={variant === "goalie"}
          hidePositionGroupControl={variant === "goalie"}
          hideTradeModeControl={variant === "goalie"}
          headerHintOverride={
            variant === "goalie"
              ? "Goalie controls drive the canonical goalie landing query."
              : undefined
          }
          gameRangeLabel={variant === "goalie" ? "# of Goalie GP" : undefined}
          gameRangePlaceholder={
            variant === "goalie" ? "Last X goalie appearances" : undefined
          }
          minimumToiLabel={
            variant === "goalie" ? "Minimum TOI (seconds)" : undefined
          }
          onSeasonRangeChange={(nextRange) =>
            setFilterState((current) => ({
              ...current,
              primary: {
                ...current.primary,
                seasonRange: nextRange,
              },
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onSeasonTypeChange={(seasonType) =>
            setFilterState((current) => ({
              ...current,
              primary: {
                ...current.primary,
                seasonType,
              },
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onStrengthChange={(strength) =>
            setFilterState((current) => ({
              ...current,
              primary: {
                ...current.primary,
                strength,
              },
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onScoreStateChange={(scoreState) =>
            setFilterState((current) => ({
              ...current,
              primary: {
                ...current.primary,
                scoreState,
              },
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onModeChange={(mode) => {
            let normalizationResult:
              | ReturnType<
                  typeof applyPlayerStatsModeChange<PlayerStatsLandingFilterState>
                >
              | undefined;

            setFilterState((current) => {
              normalizationResult =
                applyPlayerStatsModeChange<PlayerStatsLandingFilterState>(
                  current,
                  mode,
                );
              const nextState = normalizationResult.state;

              return {
                ...nextState,
                view: {
                  ...nextState.view,
                  sort: getDefaultLandingSortState(
                    nextState.primary.statMode,
                    nextState.primary.displayMode,
                  ),
                  pagination: {
                    ...nextState.view.pagination,
                    page: 1,
                  },
                },
              };
            });

            return normalizationResult!;
          }}
          onDisplayModeChange={(displayMode) =>
            setFilterState((current) => ({
              ...current,
              primary: {
                ...current.primary,
                displayMode,
              },
              view: {
                ...current.view,
                sort: getDefaultLandingSortState(
                  current.primary.statMode,
                  displayMode,
                ),
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onAdvancedOpenChange={(advancedOpen) =>
            setFilterState((current) => ({
              ...current,
              expandable: {
                ...current.expandable,
                advancedOpen,
              },
            }))
          }
          onTeamContextFilterChange={(teamId) =>
            setFilterState((current) => ({
              ...current,
              expandable: {
                ...current.expandable,
                teamId,
              },
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onPositionGroupChange={(positionGroup) =>
            setFilterState((current) => ({
              ...current,
              expandable: {
                ...current.expandable,
                positionGroup,
              },
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onVenueChange={(venue) =>
            setFilterState((current) => ({
              ...current,
              expandable: {
                ...current.expandable,
                venue,
              },
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onMinimumToiChange={(minimumToiSeconds) =>
            setFilterState((current) => ({
              ...current,
              expandable: {
                ...current.expandable,
                minimumToiSeconds,
              },
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onScopeChange={(scope) =>
            setFilterState((current) => ({
              ...applyPlayerStatsScopeChange(current, scope),
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
          onTradeModeChange={(tradeMode) =>
            setFilterState((current) => ({
              ...current,
              expandable: {
                ...current.expandable,
                tradeMode,
              },
              view: {
                ...current.view,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }))
          }
        />
        <PlayerStatsTable
          family={activeTableFamily}
          rows={landingData?.rows ?? []}
          sortState={landingData?.sort ?? filterState.view.sort}
          state={tableState}
          isSplitActive={
            filterState.primary.strength !== "allStrengths" ||
            filterState.primary.scoreState !== "allScores"
          }
          pagination={landingData?.pagination ?? null}
          renderingStrategy="load-more"
          showRankColumn
          extraColumns={[...ratingColumns, ...timeframeColumns]}
          className={styles.tableShell}
          expandedRowKey={expandedRowKey}
          loadingMoreIndicator={
            isProgressivelyHydratingRows ? (
              <div
                className={styles.progressIndicator}
                aria-live="polite"
                role="status"
              >
                <Spinner className={styles.progressSpinner} size="small" />
                <span>
                  {buildLandingPageProgressLabel({
                    loadedRowCount,
                    totalRowCount,
                    variant,
                  })}
                </span>
              </div>
            ) : null
          }
          hasMoreRows={loadedRowCount < totalRowCount}
          isLoadingMore={isLoadingRemainingRows}
          onLoadMore={handleLoadMore}
          onSortChange={(nextSort) =>
            setFilterState((current) => normalizeLandingRatingSort({
              ...current,
              view: {
                ...current.view,
                sort: nextSort,
                pagination: {
                  ...current.view.pagination,
                  page: 1,
                },
              },
            }, variant))
          }
          renderCell={({ row, columnKey, formattedValue }) => {
            if (columnKey !== "playerName") {
              return formattedValue;
            }

            const playerId = Number(row.playerId);
            const canExpand = Number.isFinite(playerId) && playerId > 0;
            const isExpanded = expandedRowKey === row.rowKey;

            return (
              <div className={styles.playerCellContent}>
                <button
                  type="button"
                  className={styles.expandToggle}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    handleExpandedRowToggle(row);
                  }}
                  aria-expanded={isExpanded}
                  aria-label={
                    canExpand
                      ? isExpanded
                        ? `Collapse ${variant === "goalie" ? "goalie" : "player"} trend chart for ${formattedValue}`
                        : `Expand ${variant === "goalie" ? "goalie" : "player"} trend chart for ${formattedValue}`
                      : `No ${variant === "goalie" ? "goalie" : "player"} chart available for ${formattedValue}`
                  }
                  title={
                    isExpanded
                      ? `Collapse ${variant === "goalie" ? "goalie" : "player"} trend`
                      : `Expand ${variant === "goalie" ? "goalie" : "player"} trend`
                  }
                  disabled={!canExpand}
                >
                  {isExpanded ? "−" : "+"}
                </button>
                {canExpand ? (
                  <Link
                    href={
                      variant === "goalie"
                        ? buildGoalieStatsDetailHref(playerId, filterState)
                        : buildPlayerStatsDetailHref(playerId, filterState)
                    }
                    className={styles.playerLink}
                  >
                    {formattedValue}
                  </Link>
                ) : (
                  <span className={styles.playerText}>{formattedValue}</span>
                )}
              </div>
            );
          }}
          renderExpandedRow={({ row, viewportWidth }) => {
            const playerId = Number(row.playerId);
            if (!Number.isFinite(playerId) || playerId <= 0) {
              return (
                <div className={styles.expandedFallback}>
                  {variant === "goalie"
                    ? "No goalie chart is available for this row."
                    : "No player chart is available for this row."}
                </div>
              );
            }

            const selectedMetricKey =
              expandedMetricByRowKey[row.rowKey] ?? defaultExpandedMetricKey;
            if (!selectedMetricKey || chartMetricColumns.length === 0) {
              return (
                <div className={styles.expandedFallback}>
                  No chartable metrics are available for this table family.
                </div>
              );
            }

            return (
              <PlayerStatsExpandedRowChart
                playerId={playerId}
                splitTeamId={typeof row.teamId === "number" ? row.teamId : null}
                viewportWidth={viewportWidth}
                state={filterState}
                variant={variant}
                metricColumns={chartMetricColumns}
                selectedMetricKey={selectedMetricKey}
                onMetricChange={(metricKey) =>
                  setExpandedMetricByRowKey((current) => ({
                    ...current,
                    [row.rowKey]: metricKey,
                  }))
                }
              />
            );
          }}
        />

        {isProgressivelyHydratingRows ? (
          <p className={styles.footnote}>
            Loading the next batch after the first {loadedRowCount} of{" "}
            {totalRowCount}
            rows.
          </p>
        ) : null}
        {backgroundLoadError ? (
          <p className={styles.footnote}>
            The next batch did not load. The current sorted top {loadedRowCount}
            rows are still available; retry with Load more.
          </p>
        ) : null}
      </div>
    </UnderlyingStatsLandingShell>
  );
}

function buildSeasonOptions(anchorSeasonId: number | null): Array<{
  value: number;
  label: string;
}> {
  const fallbackAnchor =
    createDefaultLandingFilterState().primary.seasonRange.throughSeasonId;
  const resolvedAnchor = anchorSeasonId ?? fallbackAnchor ?? 20252026;

  return Array.from({ length: 8 }, (_, index) => {
    const startYear = Number(String(resolvedAnchor).slice(0, 4)) - index;
    const seasonId = Number(`${startYear}${startYear + 1}`);
    return {
      value: seasonId,
      label: formatSeason(seasonId),
    };
  });
}

function buildTeamOptions(): Array<{ value: number; label: string }> {
  return Object.values(teamsInfo)
    .map((team) => ({
      value: team.id,
      label: `${team.abbrev} · ${team.name}`,
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

function formatSeasonRange(
  fromSeasonId: number | null,
  throughSeasonId: number | null,
): string {
  if (!fromSeasonId || !throughSeasonId) {
    return "Season pending";
  }

  if (fromSeasonId === throughSeasonId) {
    return formatSeason(fromSeasonId);
  }

  return `${formatSeason(fromSeasonId)} to ${formatSeason(throughSeasonId)}`;
}

function formatRatingSnapshotDate(value: string): string {
  const parsed = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(parsed.getTime())
    ? value
    : new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }).format(parsed);
}

function formatSeason(seasonId: number): string {
  const seasonString = String(seasonId);
  if (!/^\d{8}$/.test(seasonString)) {
    return seasonString;
  }

  return `${seasonString.slice(0, 4)}-${seasonString.slice(6, 8)}`;
}

function formatSeasonType(seasonType: string): string {
  switch (seasonType) {
    case "regularSeason":
      return "Regular season";
    case "playoffs":
      return "Playoffs";
    case "preSeason":
      return "Pre-season";
    default:
      return seasonType;
  }
}

function formatStrength(strength: string): string {
  switch (strength) {
    case "fiveOnFive":
      return "5v5";
    case "allStrengths":
      return "All strengths";
    case "evenStrength":
      return "Even strength";
    case "penaltyKill":
      return "Penalty kill";
    case "powerPlay":
      return "Power play";
    case "fiveOnFourPP":
      return "5 on 4 PP";
    case "fourOnFivePK":
      return "4 on 5 PK";
    case "threeOnThree":
      return "3 on 3";
    case "withEmptyNet":
      return "With empty net";
    case "againstEmptyNet":
      return "Against empty net";
    default:
      return strength;
  }
}

function formatScoreState(scoreState: string): string {
  switch (scoreState) {
    case "allScores":
      return "All scores";
    case "withinOne":
      return "Within 1";
    case "upOne":
      return "Up 1";
    case "downOne":
      return "Down 1";
    default:
      return scoreState.charAt(0).toUpperCase() + scoreState.slice(1);
  }
}

function formatMode(statMode: string, displayMode: string): string {
  const statModeLabel =
    statMode === "onIce"
      ? "On-ice"
      : statMode === "goalies"
        ? "Goalies"
        : "Individual";
  const displayLabel = displayMode === "counts" ? "counts" : "rates";

  return `${statModeLabel} ${displayLabel}`;
}

function formatTableFamily(family: string): string {
  switch (family) {
    case "individualCounts":
      return "Individual counts";
    case "individualRates":
      return "Individual rates";
    case "onIceCounts":
      return "On-ice counts";
    case "onIceRates":
      return "On-ice rates";
    case "goalieCounts":
      return "Goalie counts";
    case "goalieRates":
      return "Goalie rates";
    default:
      return family;
  }
}

function resolveDefaultExpandedMetricKey(
  metricColumns: readonly PlayerStatsColumnDefinition[],
  activeSortKey: string | null,
): string | null {
  if (metricColumns.length === 0) {
    return null;
  }

  if (activeSortKey) {
    const matchingMetric = metricColumns.find(
      (column) =>
        column.sortKey === activeSortKey || column.key === activeSortKey,
    );
    if (matchingMetric) {
      return matchingMetric.key;
    }
  }

  return metricColumns[0]?.key ?? null;
}

function formatTradeMode(
  tradeMode: string,
  variant: LandingPageVariant = "player",
): string {
  if (variant === "goalie") {
    return tradeMode === "split" ? "Split team rows" : "Combined rows";
  }

  return tradeMode === "split"
    ? "Split traded-player rows"
    : "Combined traded-player rows";
}

function formatActiveScope(scope: {
  kind: "none" | "dateRange" | "gameRange" | "byTeamGames";
}): string {
  switch (scope.kind) {
    case "dateRange":
      return "Scope: Date Range";
    case "gameRange":
      return "Scope: Game Range";
    case "byTeamGames":
      return "Scope: By Team Games";
    default:
      return "Scope: None";
  }
}

function formatLandingValidationMessage(issues: readonly string[]): string {
  if (!issues.length) {
    return "The selected landing filters are invalid.";
  }

  return issues
    .map((issue) => {
      switch (issue) {
        case "seasonRangeMissing":
          return "Choose both a from-season and a through-season.";
        case "seasonRangeOrder":
          return "The from-season cannot be later than the through-season.";
        case "dateRangeMissingStart":
          return "Date Range requires a start date.";
        case "dateRangeMissingEnd":
          return "Date Range requires an end date.";
        case "dateRangeOrder":
          return "The start date cannot be later than the end date.";
        case "dateRangeOutsideSeasonSpan":
          return "The selected dates must stay inside the active season span.";
        default:
          return "The selected landing filters are invalid.";
      }
    })
    .join(" ");
}
