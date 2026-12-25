import { useProviderSyncAccess } from "hooks/useProviderSyncAccess";
import ProviderSyncNotice from "components/account/ProviderSyncNotice";
import ProjectionSourceSettings from "./ProjectionSourceSettings";
import controls from "styles/Controls.module.scss";
import { buildDashboardTiers } from "lib/draftDashboard/tierDashboardAdapter";
import { normalizeAvailabilitySpread } from "lib/draftDashboard/availability";
import { findSelectionHorizon } from "lib/draftDashboard/pickTrades";
// components/DraftDashboard/DraftDashboard.tsx

import React, {
  useState,
  useCallback,
  useMemo,
  useRef,
  useEffect,
} from "react";
import {
  useProcessedProjectionsData,
  ProcessedPlayer, // Add this import
} from "hooks/useProcessedProjectionsData";
import { getDefaultFantasyPointsConfig } from "lib/projectionsConfig/fantasyPointsConfig";
import { PROJECTION_SOURCES_CONFIG } from "lib/projectionsConfig/projectionSourcesConfig";
import { FANTASY_PROJECTION_SEASON_ID } from "lib/fantasy-projections/contracts";
import { useCurrentSeasonQuery } from "hooks/useCurrentSeason";
import { useDraftRanking } from "hooks/useDraftRanking";
import { useYahooDraftSync } from "hooks/useYahooDraftSync";
import { useEspnDraftSync } from "hooks/useEspnDraftSync";
import { useFantraxDraftSync } from "hooks/useFantraxDraftSync";
import { fantraxAccountRequest } from "hooks/useFantraxConnections";
import { applyFantraxPlayerSources, type FantraxPlayerRow } from "lib/draftDashboard/fantraxPlayerSources";
import { reconcileFantraxDraftState } from "lib/draftDashboard/fantraxLiveDraft";
import { applyFantraxDisplay, type FantraxDisplayPlayer } from "lib/draftDashboard/fantraxDisplay";
import supabase from "lib/supabase";
import { useAuth } from "contexts/AuthProviderContext";

import DraftSettings, { type DraftSettingsHandle } from "./DraftSettings";
import { validateDraftSettings, bookmarkImportError } from "lib/draftDashboard/settingsValidation";
import { aggregateTeamCategoryTotals, type AggregateQuality } from "lib/draftDashboard/categoryStandings";
import { projectCategoryStandings } from "lib/draftDashboard/projectedCategoryStandings";
import { categoryNeedPressures } from "lib/draftDashboard/categoryNeeds";
import { applyCategoryBoosts } from "lib/draftDashboard/categoryBoosts";
import { buildPositionWeightMultipliers, normalizePositionWeights, type PositionWeights } from "lib/draftDashboard/positionWeights";
import DraftBoard from "./DraftBoard";
import { DRAFT_DEVICE_KEY, DRAFT_FAVORITES_KEY, DRAFT_SNAPSHOT_KEY, draftKey, draftStore, type DraftOwner, type DraftStore } from "lib/draftDashboard/draftOwner";
import DraftWorkspaceHeader from "./DraftWorkspaceHeader";
import dynamic from "next/dynamic";
import type { MockFlags } from "lib/mockDraft/flags";
const MockDraftWorkspace = dynamic(() => import("./MockDraftWorkspace"), { ssr: false });
import DraftSettingsShell, { type SettingsSection } from "./DraftSettingsShell";
import DraftStatus from "./DraftStatus";
import LeagueStandings from "./LeagueStandings";
import MyRoster from "./MyRoster";
import GodView from "./GodView";
import { godViewRosterNeeds, godViewRosterProgress, selectGodViewQueue, selectMyPickWindows } from "lib/draftDashboard/godView";
import DustMatrix from "./DustMatrix";
import SavedDraftsWorkspace from "./SavedDraftsWorkspace";
import type { SavedDraftAnnotations } from "./SavedDraftsPanel";
import { adaptScenarioDashboard, type ScenarioSavedImportContext } from "lib/draft-pro/scenarioDashboardAdapter";
import { ScenarioComparisonWorkspace } from "./ScenarioComparisonWorkspace";
import { showScenarioWorkspace, type ScenarioWorkspaceState } from "lib/draftDashboard/scenarioWorkspaceState";
import { adaptReportDashboard, type OpenedReportDraft } from "lib/draft-pro/reportDashboardAdapter";
import { AnalyticalReportsPanel } from "./AnalyticalReportsPanel";
import ProjectionsTable from "./ProjectionsTable";
import { useVORPCalculations } from "hooks/useVORPCalculations";
import { buildRoundRankHistory } from "lib/draftDashboard/roundRankHistory";
import DraftSoundCues from "./DraftSoundCues";
import { useDraftProAccess } from "hooks/useDraftProAccess";
import { useDraftProDust } from "hooks/useDraftProDust";
import { buildDraftProDustNotices } from "lib/draftDashboard/draftProDustPresentation";
import { buildDraftProDustRequest } from "lib/draftDashboard/draftProDustRequest";
import { useDraftSchedule } from "hooks/useDraftSchedule";
import { normalizeScheduleSettings } from "lib/draftDashboard/scheduleMetrics";
import { useRosterScheduleOptimizer } from "hooks/useRosterScheduleOptimizer";
import SuggestedPicks from "./SuggestedPicks";
import DraftSummaryModal from "./DraftSummaryModal";
import ImportCsvModal from "./ImportCsvModal";
import ComparePlayersModal from "./ComparePlayersModal";
import YahooLiveDraftPanel, { YahooDraftOrderReminder } from "./YahooLiveDraftPanel";
import EspnLiveDraftPanel from "./EspnLiveDraftPanel";
import MobileDraftTabs, { useMobileDraftTab } from "./MobileDraftTabs";
import FantraxLeagueSettingsPanel, {
  type DraftFantraxSelection,
} from "./FantraxLeagueSettingsPanel";
import type { FantraxConnectionLeague, FantraxDraftState } from "lib/integrations/fantrax/contracts";
import EspnLeagueSettingsPanel, {
  type EspnLeagueSelection,
} from "components/integrations/EspnLeagueSettingsPanel";
import type { EspnConnectionLeague } from "lib/integrations/espn/contracts";
import { mapUserSettingsRowToLeagueSettings } from "lib/user-settings/mappers";
import {
  CUSTOM_CSV_SESSION_KEY,
  LEGACY_CUSTOM_CSV_SESSION_KEYS,
  createCustomCsvId,
  findDuplicateCustomCsvId,
  loadCustomCsvSessionResult,
  type SessionCsvEntry,
} from "lib/draftDashboard/csvImportSession";
import {
  LEGACY_DRAFT_TAB_KEY,
  clearDraftStorage,
  isLegacyDraftV4,
  normalizeLegacyDraftV4,
  persistRecoveredDraft,
  recoverCustomCsvEntries,
  toDraftTabCsvMetadata,
  type BookmarkImportResult,
  type DraftTabCsvMetadata,
} from "lib/draftDashboard/recovery";
import {
  createDefaultSourceControls,
  loadSourceControlPreferences,
  saveSourceControlPreferences,
  sanitizeControls,
} from "lib/draftDashboard/sourceControlPreferences";
import {
  parseBrowserSnapshot,
  restoreBrowserSnapshot,
  serializeSavedDraft,
  toNormalizedPrivateImports,
  type BrowserDraftSnapshot,
} from "lib/draft-pro/savedDrafts";
import {
  calculateSourceRankImpacts,
  rankProjectionPlayers,
  type SourceRankImpact,
} from "lib/draftDashboard/sourceRankImpact";
import { buildCustomProjectionSources } from "lib/draftDashboard/customProjectionSources";
import { requestDraftProExport } from "lib/draftDashboard/draftProExportRequest";
import {
  allocateGroupedRosterSlots,
  groupPlayerEligibility,
  getEffectiveRosterConfig,
  getRosterPositions,
  loadForwardGroupingPreference,
  normalizePlayerEligibility,
  saveForwardGroupingPreference,
} from "lib/draftDashboard/forwardGrouping";
import {
  getNextOpenPick,
  keeperUsesPick,
  materializeKeeperPicks,
  migrateKeeperEntries,
  parseKeeperImport,
  validateKeeperBatch,
  validateKeeperCandidate,
  type KeeperCandidate,
  type KeeperEntry,
} from "lib/draftDashboard/keepers";
import {
  findNextActionablePick,
  findPicksUntilTeamTurn,
  migratePickTrades,
  parsePickTradeImport,
  resolvePickOwner,
  tradeOwnerOverrides,
  upsertPickTrade,
  validatePickTradeBatch,
  type PickTradeEntry,
} from "lib/draftDashboard/pickTrades";
import {
  normalizeDraftOrderPattern,
  type DraftOrderMode,
  type DraftOrderPattern,
} from "lib/draftDashboard/draftOrder";
import {
  buildDraftConfigurationSummary,
  toCustomSourceMetadata,
} from "lib/draftDashboard/summaryConfiguration";
import { isGlobalShortcutBlockedTarget } from "lib/draftDashboard/keyboardShortcuts";
import { buildProjectionFreshnessNotices } from "lib/draftDashboard/projectionFreshness";
import { replaceManualDraftPick } from "lib/draftDashboard/quickFix";
import {
  continueManuallyFromYahoo,
  draftedPlayersWithoutProjection,
  listedPlayersNamedByUnlinkedPicks,
  deriveYahooDraftDashboardConfiguration,
  loadYahooDraftPersistence,
  reconcileYahooDraftState,
  yahooCompatibleKeepers,
  yahooDraftKeepers,
  yahooDraftPickTrades,
  saveYahooDraftPersistence,
  selectDraftedPlayersForMode,
  yahooSettingsRequireScoringConfirmation,
  yahooSettingsRequireDraftOrderConfirmation,
  yahooSettingsRequireGeneralConfirmation,
  yahooSettingsWarnings,
  type DraftDashboardMode,
  type YahooDraftDashboardConfiguration,
} from "lib/draftDashboard/yahooLiveDraft";
import {
  espnDraftDashboardConfiguration,
  reconcileEspnDraftState,
} from "lib/draftDashboard/espnLiveDraft";

import styles from "./DraftDashboard.module.scss";

const EMPTY_PROJECTION_STYLES: Record<string, string> = {};
const NOOP_PROJECTION_TOGGLE = () => {};
const readStoredFavoriteIds = (store: DraftStore): string[] => {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(store.getItem(DRAFT_FAVORITES_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

// Data Models from PRD
export interface DraftSettings {
  playoffWeeks?: number[];
  scheduleScope?: "season" | "playoffs";
  teamCount: number;
  scoringCategories: Record<string, number>;
  leagueType?: "points" | "categories";
  categoryWeights?: Record<string, number>; // used in categories mode
  /** Draft Pro valuation-only boosts, expressed as percentages from 0 to 100. */
  categoryBoosts?: Record<string, number>;
  /** Draft Pro valuation multipliers, from 0 to 2; omitted positions use 1. */
  positionWeights?: PositionWeights;
  adpSource?: "yahoo" | "fantrax";
  positionSource?: "yahoo" | "fantrax";
  // Whether this is a keeper league. Controls visibility of Keepers & Traded Picks section.
  isKeeper?: boolean;
  // Custom source safeguards
  allowCustomNameFallback?: boolean;
  customSourceMinimumCoverage?: number; // percentage 0-100
  rosterConfig: {
    [position: string]: number;
    bench: number;
    utility: number;
  };
  draftOrder: string[];
  draftOrderMode?: DraftOrderMode;
  reversedRounds?: number[];
}

export function applyYahooPlayoffSchedule(current: DraftSettings, weeks?: number[]): DraftSettings {
  if (!weeks || JSON.stringify(current.playoffWeeks || []) === JSON.stringify(weeks)) return current;
  return { ...current, playoffWeeks: weeks, ...(weeks.length ? {} : { scheduleScope: "season" as const }) };
}

export function buildAppliedYahooDraftSettings(
  current: DraftSettings,
  configuration: YahooDraftDashboardConfiguration,
): DraftSettings {
  return {
    ...current,
    teamCount: configuration.draftOrder.length
      ? configuration.teamCount
      : current.teamCount,
    draftOrder: configuration.draftOrder.length
      ? configuration.draftOrder
      : current.draftOrder,
    ...(configuration.rosterConfig
      ? { rosterConfig: configuration.rosterConfig as DraftSettings["rosterConfig"] }
      : {}),
    ...(configuration.leagueType
      ? { leagueType: configuration.leagueType }
      : {}),
    ...(configuration.scoringCategories
      ? { scoringCategories: configuration.scoringCategories }
      : {}),
    ...(configuration.categoryWeights
      ? { categoryWeights: configuration.categoryWeights }
      : {}),
    draftOrderMode: configuration.draftOrderMode ??
      (configuration.isSnakeDraft === false ? "standard" : "snake"),
    reversedRounds: configuration.reversedRounds ?? [],
  };
}

export interface DraftedPlayer {
  playerId: string;
  teamId: string;
  pickNumber: number;
  round: number;
  pickInRound: number;
  isKeeper?: boolean;
  keeperVersion?: number;
  source?: "manual" | "yahoo" | "espn" | "fantrax";
  yahooSessionId?: string;
  yahooPlayerKey?: string;
  yahooPlayerId?: string;
  yahooDisplayName?: string;
  yahooPosition?: string;
  yahooMappingStatus?: "mapped" | "unresolved" | "review_required";
  espnSessionId?: string;
  espnPlayerId?: string;
  espnDisplayName?: string;
  espnMappingStatus?: "mapped" | "unresolved" | "review_required";
  fantraxPlayerId?: string;
  fantraxDisplayName?: string;
  fantraxMappingStatus?: "mapped" | "unresolved";
  auctionCost?: number | null;
}

type DraftHistoryEntry = {
  players: DraftedPlayer[];
  pickNumber: number;
  positionOverrides?: Record<string, string>;
};

export type RosterAssignment =
  | DraftedPlayer
  | {
      playerId: string;
      teamId: string;
      isKeeper: true;
      keeperCost: "none";
    };

export interface TeamDraftStats {
  teamId: string;
  teamName: string;
  owner: string;
  /** Sum of known projected fantasy points; see `unknownProjectionCount`. */
  projectedPoints: number;
  /** Drafted players whose projected points are unknown (total is incomplete). */
  unknownProjectionCount?: number;
  categoryTotals: Record<string, number | null>;
  categoryAggregateQuality?: Record<string, AggregateQuality>;
  /** Names of drafted players no switched-on source projects. Their numbers are unknown, never 0. */
  withoutProjection?: string[];
  /** Whether one of them is in a starting spot. */
  missingStarter?: boolean;
  /** Per category, the starters among them, and whether a known part is left. */
  starterMissing?: Record<string, { players: string[]; known: boolean }>;
  /** Starting-slot category totals (projected category standings, decision 114). */
  starterCategoryTotals?: Record<string, number | null>;
  /** Projected category-standings points; null when incomplete or a points league. */
  categoryStandingsPoints?: number | null;
  rosterSlots: {
    [position: string]: RosterAssignment[];
  };
  bench: RosterAssignment[];
  // Total team VORP (sum of known player VORP against the frozen reference)
  teamVorp?: number;
  /** Drafted players whose VORP is unknown (team VORP is incomplete). */
  unknownVorpCount?: number;
}

export interface VORPCalculation {
  playerId: string;
  playerName: string;
  position: string;
  projectedPoints: number;
  replacementPlayerPoints: number;
  vorp: number;
  positionalRank: number;
  overallRank: number;
}

const DEFAULT_DRAFT_SETTINGS: DraftSettings = {
  playoffWeeks: [],
  scheduleScope: "season",
  teamCount: 12,
  scoringCategories: getDefaultFantasyPointsConfig("skater"),
  leagueType: "points",
  isKeeper: false,
  allowCustomNameFallback: true,
  customSourceMinimumCoverage: 25,
  categoryWeights: {
    GOALS: 1,
    ASSISTS: 1,
    PP_POINTS: 1,
    SHOTS_ON_GOAL: 1,
    HITS: 1,
    BLOCKED_SHOTS: 1,
    WINS_GOALIE: 1,
    SAVES_GOALIE: 1,
    SAVE_PERCENTAGE: 1,
  },
  categoryBoosts: {},
  positionWeights: {},
  adpSource: "yahoo",
  positionSource: "yahoo",
  rosterConfig: {
    C: 2,
    LW: 2,
    RW: 2,
    D: 4,
    G: 2,
    bench: 4,
    utility: 1,
  },
  draftOrder: Array.from({ length: 12 }, (_, i) => `Team ${i + 1}`),
  draftOrderMode: "snake",
  reversedRounds: [],
};

function rosterRoundCount(rosterConfig: Record<string, number>) {
  return Object.values(rosterConfig).reduce(
    (sum, count) => sum + Number(count || 0),
    0,
  );
}

function normalizeDraftSettingsOrder(
  settings: DraftSettings,
  legacyIsSnakeDraft = true,
) {
  const pattern = normalizeDraftOrderPattern(
    {
      mode: settings.draftOrderMode,
      reversedRounds: settings.reversedRounds,
    },
    rosterRoundCount(settings.rosterConfig),
    legacyIsSnakeDraft,
  );
  return {
    ...settings,
    ...normalizeScheduleSettings(settings),
    positionWeights: normalizePositionWeights(settings.positionWeights),
    draftOrderMode: pattern.mode,
    reversedRounds: pattern.reversedRounds,
  };
}

function isDraftSettings(value: unknown): value is DraftSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.teamCount === "number" &&
    !!candidate.rosterConfig && typeof candidate.rosterConfig === "object" && !Array.isArray(candidate.rosterConfig) &&
    !!candidate.scoringCategories && typeof candidate.scoringCategories === "object" && !Array.isArray(candidate.scoringCategories) &&
    Array.isArray(candidate.draftOrder) && candidate.draftOrder.every((team) => typeof team === "string");
}

const isSnapshotRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function adaptSavedDraftRows(snapshot: { draftedPlayers: readonly unknown[]; customCsvList?: readonly unknown[] }) {
  const draftedPlayers = snapshot.draftedPlayers.map((value) => {
    if (!isSnapshotRecord(value) || typeof value.playerId !== "string" || typeof value.teamId !== "string" || !Number.isInteger(value.pickNumber) || !Number.isInteger(value.round) || !Number.isInteger(value.pickInRound)) throw new Error("Saved draft picks are invalid.");
    const optionalStrings = ["yahooSessionId", "yahooPlayerKey", "yahooPlayerId", "yahooDisplayName", "yahooPosition", "espnSessionId", "espnPlayerId", "espnDisplayName", "fantraxPlayerId", "fantraxDisplayName"] as const;
    if (optionalStrings.some((field) => value[field] !== undefined && typeof value[field] !== "string")) throw new Error("Saved draft pick metadata is invalid.");
    if (value.source !== undefined && !["manual", "yahoo", "espn", "fantrax"].includes(String(value.source))) throw new Error("Saved draft pick source is invalid.");
    if (value.yahooMappingStatus !== undefined && !["mapped", "unresolved", "review_required"].includes(String(value.yahooMappingStatus))) throw new Error("Saved Yahoo mapping status is invalid.");
    if (value.espnMappingStatus !== undefined && !["mapped", "unresolved", "review_required"].includes(String(value.espnMappingStatus))) throw new Error("Saved ESPN mapping status is invalid.");
    if (value.fantraxMappingStatus !== undefined && !["mapped", "unresolved"].includes(String(value.fantraxMappingStatus))) throw new Error("Saved Fantrax mapping status is invalid.");
    if (value.isKeeper !== undefined && typeof value.isKeeper !== "boolean" || value.keeperVersion !== undefined && !Number.isInteger(value.keeperVersion) || value.auctionCost !== undefined && value.auctionCost !== null && typeof value.auctionCost !== "number") throw new Error("Saved draft pick metadata is invalid.");
    const player: DraftedPlayer = { playerId: value.playerId, teamId: value.teamId, pickNumber: value.pickNumber as number, round: value.round as number, pickInRound: value.pickInRound as number };
    for (const field of optionalStrings) if (typeof value[field] === "string") Object.assign(player, { [field]: value[field] });
    if (value.source) player.source = value.source as DraftedPlayer["source"];
    if (value.yahooMappingStatus) player.yahooMappingStatus = value.yahooMappingStatus as DraftedPlayer["yahooMappingStatus"];
    if (value.espnMappingStatus) player.espnMappingStatus = value.espnMappingStatus as DraftedPlayer["espnMappingStatus"];
    if (value.fantraxMappingStatus) player.fantraxMappingStatus = value.fantraxMappingStatus as DraftedPlayer["fantraxMappingStatus"];
    if (typeof value.isKeeper === "boolean") player.isKeeper = value.isKeeper;
    if (typeof value.keeperVersion === "number") player.keeperVersion = value.keeperVersion;
    if (typeof value.auctionCost === "number" || value.auctionCost === null) player.auctionCost = value.auctionCost;
    return player;
  });
  if (new Set(draftedPlayers.map((player) => player.playerId)).size !== draftedPlayers.length || new Set(draftedPlayers.map((player) => player.pickNumber)).size !== draftedPlayers.length) throw new Error("Saved draft picks are duplicated.");
  const customCsvList: SessionCsvEntry[] = (snapshot.customCsvList ?? []).map((value) => {
    if (!isSnapshotRecord(value) || typeof value.id !== "string" || typeof value.label !== "string" || !Array.isArray(value.rows) || value.rows.some((row) => !isSnapshotRecord(row))) throw new Error("Saved private import data is invalid.");
    const headers = value.headers;
    if (headers !== undefined && (!Array.isArray(headers) || headers.some((header) => !isSnapshotRecord(header) || typeof header.original !== "string" || typeof header.standardized !== "string" || typeof header.selected !== "boolean"))) throw new Error("Saved private import mapping is invalid.");
    const entry: SessionCsvEntry = { id: value.id, label: value.label, rows: value.rows as Record<string, unknown>[] };
    if (value.playerType === "skater" || value.playerType === "goalie" || value.playerType === "both") entry.playerType = value.playerType;
    if (headers) entry.headers = headers.map((header) => ({ original: header.original as string, standardized: header.standardized as string, selected: header.selected as boolean }));
    const resolution = value.resolution;
    if (isSnapshotRecord(resolution) && Object.keys(resolution).length) {
      const requiredNumbers = ["totalRows", "idMatched", "nameMatched", "unresolved", "coverage", "lastUpdated"] as const;
      const optionalNumbers = ["fuzzyMatched", "manualOverrides", "invalidIds"] as const;
      if (requiredNumbers.some((field) => typeof resolution[field] !== "number" || !Number.isFinite(resolution[field])) || optionalNumbers.some((field) => resolution[field] !== undefined && (typeof resolution[field] !== "number" || !Number.isFinite(resolution[field]))) || !Array.isArray(resolution.unresolvedNames) || resolution.unresolvedNames.some((name) => typeof name !== "string")) throw new Error("Saved private import resolution is invalid.");
      entry.resolution = {
        totalRows: resolution.totalRows as number, idMatched: resolution.idMatched as number, nameMatched: resolution.nameMatched as number,
        unresolved: resolution.unresolved as number, coverage: resolution.coverage as number, lastUpdated: resolution.lastUpdated as number,
        unresolvedNames: resolution.unresolvedNames as string[],
        ...(typeof resolution.fuzzyMatched === "number" ? { fuzzyMatched: resolution.fuzzyMatched } : {}),
        ...(typeof resolution.manualOverrides === "number" ? { manualOverrides: resolution.manualOverrides } : {}),
        ...(typeof resolution.invalidIds === "number" ? { invalidIds: resolution.invalidIds } : {}),
      };
    } else if (resolution !== undefined && !isSnapshotRecord(resolution)) throw new Error("Saved private import resolution is invalid.");
    return entry;
  });
  if (new Set(customCsvList.map((entry) => entry.id)).size !== customCsvList.length) throw new Error("Saved private import source identities are duplicated.");
  return { draftedPlayers, customCsvList };
}

function resizeDraftOrder(order: string[], teamCount: number) {
  return Array.from(
    { length: teamCount },
    (_, index) => order[index] ?? `Team ${index + 1}`,
  );
}

function forwardGroupingForRoster(rosterConfig: Record<string, number>) {
  const hasGenericForwards = (rosterConfig.FWD ?? 0) > 0;
  const hasPositionForwards = ["C", "LW", "RW"].some(
    (position) => (rosterConfig[position] ?? 0) > 0,
  );
  if (hasGenericForwards && !hasPositionForwards) return "fwd" as const;
  if (hasPositionForwards) return "split" as const;
  return null;
}

type DraftSnapshotSource = "tab" | "device";
type HistoricalDraftSource = "tab" | "device" | "bookmark";

type DraftDashboardProps = {
  mockFlags?: MockFlags;
  /** Whose draft this is. It never changes while the dashboard is mounted: another person gets a new one (DraftOwnerGate). */
  owner?: DraftOwner;
  /** The draft was on this screen a moment ago, so open it without asking. */
  reopen?: boolean;
  /** A draft that couldn't be saved before it was hidden. It is newer than the stored one. */
  unsaved?: string | null;
  /** Reports the draft while it can't be saved, and null once it is. */
  onUnsaved?: (snapshot: string | null) => void;
  /** Turns true once this dashboard's draft was put back for somebody else: a file still importing then is dropped. */
  putBack?: { current: boolean };
};

const DraftDashboard: React.FC<DraftDashboardProps> = ({ mockFlags = { enabled: false, collection: false, board: false }, owner = null, reopen = false, unsaved = null, onUnsaved, putBack }) => {
  const [{ tabStore, deviceStore }] = useState(() => ({ tabStore: draftStore(owner, "tab"), deviceStore: draftStore(owner, "device") }));
  const unsavedRef = useRef(unsaved);
  const onUnsavedRef = useRef(onUnsaved);
  onUnsavedRef.current = onUnsaved;
  const reportUnsaved = useCallback((snapshot: string | null) => {
    if (snapshot === null && unsavedRef.current === null) return;
    unsavedRef.current = snapshot;
    onUnsavedRef.current?.(snapshot);
  }, []);
  /** A choice that can't be stored is only forgotten; a full browser must not stop the page. */
  const remember = useCallback((key: string, value: string, store: DraftStore = deviceStore) => { try { store.setItem(key, value); } catch { /* Not remembered. */ } }, [deviceStore]);
  const readDraftSnapshot = useCallback((source: DraftSnapshotSource) =>
    source === "tab" ? unsavedRef.current ?? tabStore.getItem(DRAFT_SNAPSHOT_KEY) : deviceStore.getItem(DRAFT_DEVICE_KEY), [tabStore, deviceStore]);
  const [mockOpen, setMockOpen] = useState(false);
  const { user, isLoading: authLoading } = useAuth();
  /** The account this page is showing. Its own requests are made for it or not at all. */
  const pageAccountId = user?.id ?? "";
  const draftRanking = useDraftRanking(user?.id || null);
  const providerSync = useProviderSyncAccess();
  const canProviderSync = providerSync.status === "ready" && Boolean(providerSync.access?.eligible);
  const yahooDraftSync = useYahooDraftSync(Boolean(user?.id), canProviderSync);
  const espnDraftSync = useEspnDraftSync(Boolean(user?.id), owner);
  const fantraxDraftSync = useFantraxDraftSync(Boolean(user?.id), authLoading, canProviderSync, owner);
  const {
    enabled: yahooFeatureEnabled,
    selectedLeagueId: yahooSelectedLeagueId,
    sessionId: yahooSessionId,
    requestState: yahooRequestState,
    terminalSessionMissing: yahooTerminalSessionMissing,
    resumeSession: resumeYahooSession,
    clearSession: clearYahooSession,
    start: startYahooSession,
    stop: stopYahooSession,
  } = yahooDraftSync;
  const { data: currentSeason, isLoading: seasonLoading } = useCurrentSeasonQuery();
  const currentSeasonId = currentSeason?.seasonId;

  // Draft State
  const [draftSettings, setDraftSettings] = useState<DraftSettings>(
    DEFAULT_DRAFT_SETTINGS,
  );
  // Track the 84-game proration toggle (shared via localStorage).
  const [prorate84, setProrate84] = React.useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const current = deviceStore.getItem("projections.prorate84");
    return current == null
      ? deviceStore.getItem("projections.prorate82") === "true"
      : current === "true";
  });
  const [availabilitySpread, setAvailabilitySpread] = useState(() => {
    try {
      const stored = typeof window === "undefined" ? null : deviceStore.getItem("projections.riskSd");
      if (stored !== null) return normalizeAvailabilitySpread(Number(stored));
    } catch {}
    return 12;
  });
  const [analysisPreferenceSaveErrors, setAnalysisPreferenceSaveErrors] = useState({ prorate84: false, riskSd: false });
  const [deviceSaveFailed, setDeviceSaveFailed] = useState(false);
  const [tabSaveFailed, setTabSaveFailed] = useState(false);
  const persistAnalysisPreference = useCallback((key: "prorate84" | "riskSd", value: boolean | number) => {
    let failed = false;
    try {
      deviceStore.setItem(`projections.${key}`, String(value));
    } catch {
      failed = true;
    }
    setAnalysisPreferenceSaveErrors((previous) => previous[key] === failed ? previous : { ...previous, [key]: failed });
  }, [deviceStore]);
  const updateProrate84 = useCallback((value: boolean) => {
    setProrate84(value);
    persistAnalysisPreference("prorate84", value);
    window.dispatchEvent(new CustomEvent("projections:prorate84", { detail: { value } }));
  }, [persistAnalysisPreference]);
  const [preserveExactCategoryWeights, setPreserveExactCategoryWeights] =
    useState(false);
  // Ensure baseline goalie categories appear in categories leagues if user has none.
  useEffect(() => {
    if (
      draftSettings.leagueType !== "categories" ||
      preserveExactCategoryWeights
    ) {
      return;
    }
    const cw = draftSettings.categoryWeights || {};
    const goalieKeys = ["WINS_GOALIE", "SAVES_GOALIE", "SAVE_PERCENTAGE"];
    if (!goalieKeys.some((k) => k in cw)) {
      setDraftSettings((prev) => ({
        ...prev,
        categoryWeights: {
          ...prev.categoryWeights,
          WINS_GOALIE: 1,
          SAVES_GOALIE: 1,
          SAVE_PERCENTAGE: 1,
        },
      }));
    }
  }, [
    draftSettings.leagueType,
    draftSettings.categoryWeights,
    preserveExactCategoryWeights,
  ]);
  const [manualDraftedPlayers, setManualDraftedPlayers] = useState<
    DraftedPlayer[]
  >([]);
  const [draftMode, setDraftMode] = useState<DraftDashboardMode>(() => {
    if (typeof window === "undefined") return "manual";
    const saved = loadYahooDraftPersistence(tabStore);
    return saved.mode === "yahoo" && saved.sessionId ? "yahoo" : "manual";
  });
  const espnLiveActive =
    espnDraftSync.draftState?.session.status === "predraft" ||
    espnDraftSync.draftState?.session.status === "active";
  const fantraxLiveActive = fantraxDraftSync.eligible && fantraxDraftSync.draftState?.session.status === "active";
  const displayedDraftMode = fantraxLiveActive ? "manual" : draftMode;
  const manualDraftingEnabled = draftMode === "manual" && !espnLiveActive && !fantraxLiveActive;
  const draftUnavailableReason = fantraxLiveActive
    ? "Fantrax live sync controls picks. Stop sync to draft manually."
    : espnLiveActive
      ? "ESPN live sync controls picks. Stop sync to draft manually."
      : draftMode === "yahoo"
        ? "Yahoo live sync controls picks. Stop sync to draft manually."
        : "Complete draft settings before adding players.";
  const restoredYahooPersistenceRef = useRef(
    typeof window === "undefined"
      ? null
      : loadYahooDraftPersistence(tabStore),
  );
  // Explicit per-player slot overrides (C/LW/RW/FWD/D/G/UTILITY)
  const [positionOverrides, setPositionOverrides] = useState<
    Record<string, string>
  >({});
  const [godViewOpen, setGodViewOpen] = useState(false);
  const [quickSettingsOpen, setQuickSettingsOpen] = useState(false);
  const [inspectedTeamId, setInspectedTeamId] = useState<string>("");
  const [rosterViewRequest, setRosterViewRequest] = useState<{ teamId: string }>();
  const [graphExpandRequest, setGraphExpandRequest] = useState(0);
  const [currentPick, setCurrentPick] = useState<number>(1);
  const [activeMobileTab, setActiveMobileTab] = useMobileDraftTab();
  const [mobileWorkspaceEnabled, setMobileWorkspaceEnabled] = useState(false);
  const draftOrderPattern = useMemo<DraftOrderPattern>(
    () =>
      normalizeDraftOrderPattern(
        {
          mode: draftSettings.draftOrderMode,
          reversedRounds: draftSettings.reversedRounds,
        },
        rosterRoundCount(draftSettings.rosterConfig),
      ),
    [
      draftSettings.draftOrderMode,
      draftSettings.reversedRounds,
      draftSettings.rosterConfig,
    ],
  );
  const isSnakeDraft = draftOrderPattern.mode === "snake";

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(max-width: 799px)");
    const update = () => setMobileWorkspaceEnabled(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  const [myTeamId, setMyTeamId] = useState<string>("Team 1");
  useEffect(() => {
    if (!manualDraftingEnabled) return;
    const firstTeam = draftSettings.draftOrder[0];
    if (firstTeam) setMyTeamId(current => draftSettings.draftOrder.includes(current) ? current : firstTeam);
  }, [manualDraftingEnabled, draftSettings.draftOrder]);

  // NEW: baseline mode for VORP replacement source (persisted)
  const [baselineMode, setBaselineMode] = useState<"remaining" | "full">(
    "remaining",
  );
  // NEW: need-weighting toggle for VBD adjustments (persisted)
  const [needWeightEnabled, setNeedWeightEnabled] = useState<boolean>(false);
  // NEW: alpha strength for need weighting (persisted)
  const [needAlpha, setNeedAlpha] = useState<number>(0.5);
  // Guard to ensure we don't overwrite saved session before offering resume
  const [sessionReady, setSessionReady] = React.useState(false);
  const recoveryBlockedRef = React.useRef<DraftSnapshotSource | "csv" | "legacy" | null>(null);
  const [recoveryFailure, setRecoveryFailure] = useState<{ source: DraftSnapshotSource | "csv" | "legacy"; message: string } | null>(null);
  const [csvRecoverySources, setCsvRecoverySources] = useState<DraftSnapshotSource[]>([]);
  const [deviceFallbackAvailable, setDeviceFallbackAvailable] = useState(false);
  const [legacyTabAvailable, setLegacyTabAvailable] = useState(false);
  const snapshotResumeAttemptedRef = React.useRef(false);
  const legacyResumeAttemptedRef = React.useRef(false);
  const snapshotWasPresentRef = React.useRef(false);
  const freshSessionRef = React.useRef(false);
  const restoredLeagueSettingsRef = React.useRef(false);
  const manualLeagueSettingsDirtyRef = React.useRef(false);
  const accountDefaultsAppliedForUserRef = React.useRef<string | null>(null);
  const espnAppliedConfigurationRef = React.useRef<string | null>(null);

  // NEW: Forward grouping mode (split C/LW/RW vs combined FWD)
  const [forwardGrouping, setForwardGrouping] = useState<"split" | "fwd">(
    () => {
      if (typeof window === "undefined") return "split";
      return loadForwardGroupingPreference(deviceStore);
    },
  );
  // NEW: personalized replacement toggle
  const [personalizeReplacement, setPersonalizeReplacement] = useState<boolean>(
    () => {
      if (typeof window === "undefined") return false;
      return (
        deviceStore.getItem(
          "draftDashboard.personalizeReplacement.v1",
        ) === "true"
      );
    },
  );
  const { access: draftProAccess } = useDraftProAccess();
  const draftProEligible = Boolean(draftProAccess?.eligible);
  const canUseProExport = Boolean(draftProAccess?.capabilities.includes("blended_csv"));
  const canUseProRecommendations = Boolean(
    draftProAccess?.capabilities.includes("recommendations"),
  );
  const canUseProScenarios = Boolean(draftProAccess?.capabilities.includes("scenarios"));
  const canUseProReports = Boolean(draftProAccess?.capabilities.includes("reports"));
  const canOpenScenarioHistory = Boolean(user);
  const canOpenReportHistory = Boolean(user);
  useEffect(() => {
    if (typeof window === "undefined") return;
    remember("draftDashboard.personalizeReplacement.v1", String(personalizeReplacement));
  }, [remember, personalizeReplacement]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    saveForwardGroupingPreference({ setItem: remember }, forwardGrouping);
  }, [remember, forwardGrouping]);

  // NEW: Traded pick ownership overrides and keeper entries
  const [pickTrades, setPickTrades] = useState<PickTradeEntry[]>([]);
  const pickOwnerOverrides = useMemo(
    () => tradeOwnerOverrides(pickTrades),
    [pickTrades],
  );
  const [keepers, setKeepers] = useState<KeeperEntry[]>([]);

  // Add custom team names state
  const [customTeamNames, setCustomTeamNames] = useState<
    Record<string, string>
  >(() => {
    // Initialize with default team names
    const initialNames: Record<string, string> = {};
    DEFAULT_DRAFT_SETTINGS.draftOrder.forEach((teamId, index) => {
      initialNames[teamId] = `Team ${index + 1}`;
    });
    return initialNames;
  });

  // Add draft history for undo functionality
  const [draftHistory, setDraftHistory] = useState<DraftHistoryEntry[]>([]);

  // Add summary modal state
  const [isSummaryOpen, setIsSummaryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("league");
  const [fullSettings, setFullSettings] = useState(false);
  const [settingsConfigured, setSettingsConfigured] = useState(false);
  const [settingsSaveError, setSettingsSaveError] = useState<string | null>(null);
  const settingsMismatchNoticeShownRef = useRef(false);
  const [accountSettingsKnown, setAccountSettingsKnown] = useState(false);
  const settingsEditorRef = useRef<DraftSettingsHandle>(null);
  const initialSetupChecked = useRef(false);
  const sessionResumedRef = useRef(false);
  const openSettings = useCallback((section: SettingsSection) => {
    setSettingsSection(section);
    setFullSettings(false);
    setSettingsOpen(true);
  }, []);
  useEffect(() => {
    if (mobileWorkspaceEnabled && activeMobileTab === "setup") {
      setActiveMobileTab("players");
    }
  }, [activeMobileTab, mobileWorkspaceEnabled, setActiveMobileTab]);
  const [suggestedCompareIds, setSuggestedCompareIds] = useState<string[]>([]);
  const [suggestedCompareOpen, setSuggestedCompareOpen] = useState(false);
  const [savedDraftsMounted, setSavedDraftsMounted] = useState(false);
  const [scenarioWorkspace, setScenarioWorkspace] = useState<ScenarioWorkspaceState>({ mounted: false, open: false, candidateIds: [] });
  const [reportsMounted, setReportsMounted] = useState(false);
  const [openedReportDraft, setOpenedReportDraft] = useState<OpenedReportDraft | null>(null);
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => readStoredFavoriteIds(deviceStore));
  const [scenarioSavedImportContext, setScenarioSavedImportContext] = useState<ScenarioSavedImportContext | null>(null);
  const [workspaceAnnotations, setWorkspaceAnnotations] = useState<SavedDraftAnnotations>({
    selectedPlayerId: null,
    notes: [],
    tiers: {},
  });

  // Import CSV modal state
  const [isImportCsvOpen, setIsImportCsvOpen] = useState(false);
  // New: Custom CSV source label (from session import)
  const [customCsvLabel, setCustomCsvLabel] = useState<string | undefined>(
    undefined,
  );
  // Multi-CSV rows live in memory with a versioned, tab-scoped fallback only.
  const [customCsvList, setCustomCsvList] = useState<SessionCsvEntry[]>([]);
  const csvSessionLoadedRef = useRef(false);
  const [customCsvSessionError, setCustomCsvSessionError] = useState<string | null>(null);
  const [reimportSourceId, setReimportSourceId] = useState<string | null>(null);
  const [exportCsvState, setExportCsvState] = useState<"idle" | "loading">("idle");
  const [exportCsvMessage, setExportCsvMessage] = useState<string | null>(null);
  const getCsvList = useCallback(() => customCsvList, [customCsvList]);
  const tabCsvMetadata = useMemo(() => toDraftTabCsvMetadata(customCsvList), [customCsvList]);
  type CsvUpdate = {
    rows: SessionCsvEntry[];
    skater: typeof sourceControls;
    goalie: typeof goalieSourceControls;
  };

  // Snapshot V2 will be defined after dependent state declarations

  // Projection Data Setup
  const sourceControlDefaults = useMemo(
    () => ({
      skater: createDefaultSourceControls(PROJECTION_SOURCES_CONFIG, "skater"),
      goalie: createDefaultSourceControls(PROJECTION_SOURCES_CONFIG, "goalie"),
    }),
    [],
  );
  const [sourceControls, setSourceControls] = useState(
    sourceControlDefaults.skater,
  );

  // NEW: Goalie projection source controls
  const [goalieSourceControls, setGoalieSourceControls] = useState(
    sourceControlDefaults.goalie,
  );
  const [sourcePreferencesReady, setSourcePreferencesReady] = useState(false);
  const sourcePreferencesLoadedRef = useRef(false);
  const sourceControlSignature = useMemo(
    () =>
      JSON.stringify({ skater: sourceControls, goalie: goalieSourceControls }),
    [goalieSourceControls, sourceControls],
  );
  const latestSourceControlSignatureRef = useRef(sourceControlSignature);
  latestSourceControlSignatureRef.current = sourceControlSignature;
  const previousSourceRanksRef = useRef<{
    signature: string;
    ranks: Record<string, number>;
  } | null>(null);
  const [sourceRankImpacts, setSourceRankImpacts] = useState<
    Record<string, SourceRankImpact>
  >({});

  useEffect(() => {
    if (typeof window === "undefined" || sourcePreferencesLoadedRef.current) return;
    sourcePreferencesLoadedRef.current = true;
    const saved = loadSourceControlPreferences(sourceControlDefaults, deviceStore);
    setSourceControls(saved.skater);
    setGoalieSourceControls(saved.goalie);
    setSourcePreferencesReady(true);
  }, [deviceStore, sourceControlDefaults]);

  useEffect(() => {
    if (typeof window === "undefined" || !sourcePreferencesReady) return;
    const timer = window.setTimeout(() => {
      try {
        saveSourceControlPreferences(
          { version: 4, skater: sourceControls, goalie: goalieSourceControls },
          sourceControlDefaults,
          deviceStore,
        );
      } catch {}
    }, 180);
    return () => window.clearTimeout(timer);
  }, [deviceStore,
    goalieSourceControls,
    sourceControlDefaults,
    sourceControls,
    sourcePreferencesReady,
  ]);

  // NEW: Goalie scoring values (editable via settings)
  const [goaliePointValues, setGoaliePointValues] = useState<
    Record<string, number>
  >(() => getDefaultFantasyPointsConfig("goalie"));
  const effectiveSkaterPointValues = useMemo(
    () => applyCategoryBoosts(
      draftSettings.scoringCategories,
      draftProEligible ? draftSettings.categoryBoosts : {},
    ),
    [draftProEligible, draftSettings.categoryBoosts, draftSettings.scoringCategories],
  );
  const effectiveGoaliePointValues = useMemo(
    () => applyCategoryBoosts(
      goaliePointValues,
      draftProEligible ? draftSettings.categoryBoosts : {},
    ),
    [draftProEligible, draftSettings.categoryBoosts, goaliePointValues],
  );
  const effectiveCategoryWeights = useMemo(
    () => applyCategoryBoosts(
      draftSettings.categoryWeights || {},
      draftProEligible ? draftSettings.categoryBoosts : {},
    ),
    [draftProEligible, draftSettings.categoryBoosts, draftSettings.categoryWeights],
  );
  const [fantraxLeagueOverride, setFantraxLeagueOverride] =
    useState<DraftFantraxSelection | null>(null);
  const [fantraxDisplayPlayers, setFantraxDisplayPlayers] = useState<FantraxDisplayPlayer[] | null>(null);
  const [fantraxDisplayLeagueId, setFantraxDisplayLeagueId] = useState<string | null>(null);
  const [fantraxDisplayError, setFantraxDisplayError] = useState<string | null>(null);
  const [fantraxEligibilityLoaded, setFantraxEligibilityLoaded] = useState(true);
  const selectedFantraxLeagueId = fantraxLeagueOverride?.externalLeagueId ?? null;
  const fantraxDisplayAuthenticated = Boolean(user) && canProviderSync;
  const activeFantraxDisplayPlayers = fantraxDisplayLeagueId === fantraxLeagueOverride?.externalLeagueId
    ? fantraxDisplayPlayers : null;
  useEffect(() => {
    if (!fantraxDisplayAuthenticated || !selectedFantraxLeagueId) {
      setFantraxDisplayPlayers(null);
      setFantraxDisplayLeagueId(null);
      setFantraxDisplayError(null);
      setFantraxEligibilityLoaded(true);
      return;
    }
    let active = true;
    void fantraxAccountRequest<{ players: FantraxDisplayPlayer[]; eligibilityLoaded: boolean }>(
      `/api/v1/account/fantrax/player-data?externalLeagueId=${encodeURIComponent(selectedFantraxLeagueId)}`,
      {},
      pageAccountId,
    )
      .then((result) => { if (active) { setFantraxDisplayPlayers(result.players); setFantraxDisplayLeagueId(selectedFantraxLeagueId); setFantraxEligibilityLoaded(result.eligibilityLoaded); setFantraxDisplayError(null); } })
      .catch(() => { if (active) setFantraxDisplayError("Fantrax player details are unavailable. Draft picks can still sync; ADP is hidden until Fantrax responds."); });
    return () => { active = false; };
  }, [pageAccountId, fantraxDisplayAuthenticated, selectedFantraxLeagueId]);
  const [espnLeagueOverride, setEspnLeagueOverride] =
    useState<EspnLeagueSelection | null>(null);

  // --- Snapshot V2: save & load full session (after state declarations) ---
  type DraftSnapshotV2 = {
    v: 2;
    ts: number;
    draftSettings: DraftSettings;
    draftedPlayers: DraftedPlayer[];
    keepers: KeeperEntry[];
    pickOwnerOverrides: Record<string, string>;
    pickTrades?: PickTradeEntry[];
    positionOverrides: Record<string, string>;
    customTeamNames: Record<string, string>;
    currentPick: number;
    isSnakeDraft: boolean;
    myTeamId: string;
    baselineMode: "remaining" | "full";
    needWeightEnabled: boolean;
    needAlpha: number;
    forwardGrouping: "split" | "fwd";
    personalizeReplacement: boolean;
    goaliePointValues: Record<string, number>;
    sourceControls: Record<string, { isSelected: boolean; weight: number }>;
    goalieSourceControls: Record<
      string,
      { isSelected: boolean; weight: number }
    >;
    customCsvList?: SessionCsvEntry[];
    customSourceMetadata?: DraftTabCsvMetadata[];
    tabCsvSidecar?: true;
    draftHistory?: unknown;
    prorate84?: boolean;
    riskSd?: number;
    favorites?: (string | number)[];
    notes?: readonly { readonly id: string; readonly text: string }[];
    tiers?: Record<string, string>;
    fantraxLeagueOverride?: DraftFantraxSelection | null;
    espnLeagueOverride?: EspnLeagueSelection | null;
    preserveExactCategoryWeights?: boolean;
    configured?: boolean;
  };
  type AdaptableBrowserSnapshot = ReturnType<typeof parseBrowserSnapshot> | ReturnType<typeof restoreBrowserSnapshot>;

  const adaptBrowserSnapshot = useCallback((snapshot: AdaptableBrowserSnapshot): DraftSnapshotV2 & { customCsvList: SessionCsvEntry[] } => {
    if (!isDraftSettings(snapshot.draftSettings)) throw new Error("Saved draft settings are invalid.");
    const isRecord = isSnapshotRecord;
    const { draftedPlayers, customCsvList } = adaptSavedDraftRows(snapshot);
    const stringRecord = (value: Record<string, unknown>, label: string) => {
      if (Object.values(value).some((entry) => typeof entry !== "string")) throw new Error(`Saved ${label} are invalid.`);
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, entry as string]));
    };
    const sourceControlRecord = (value: Record<string, unknown>, label: string) => Object.fromEntries(Object.entries(value).map(([id, control]) => {
      if (!isRecord(control) || typeof control.isSelected !== "boolean" || typeof control.weight !== "number" || !Number.isFinite(control.weight)) throw new Error(`Saved ${label} source controls are invalid.`);
      return [id, { isSelected: control.isSelected, weight: control.weight }];
    }));
    const fantrax = snapshot.fantraxLeagueOverride;
    if (fantrax !== undefined && fantrax !== null && (!isRecord(fantrax) || typeof fantrax.connectedAccountId !== "string" || typeof fantrax.externalLeagueId !== "string" || !(typeof fantrax.externalTeamId === "string" || fantrax.externalTeamId === null) || typeof fantrax.settingsHash !== "string")) throw new Error("Saved Fantrax league selection is invalid.");
    const espn = snapshot.espnLeagueOverride;
    if (espn !== undefined && espn !== null && (!isRecord(espn) || espn.provider !== "espn" || typeof espn.namespace !== "string" || typeof espn.connectedAccountId !== "string" || typeof espn.externalLeagueId !== "string" || !(typeof espn.externalTeamId === "string" || espn.externalTeamId === null) || typeof espn.settingsHash !== "string")) throw new Error("Saved ESPN league selection is invalid.");
    const roundCount = rosterRoundCount(snapshot.draftSettings.rosterConfig);
    return {
      v: 2, ts: Date.now(), draftSettings: snapshot.draftSettings, draftedPlayers,
      keepers: migrateKeeperEntries(snapshot.keepers, snapshot.draftSettings.teamCount),
      pickOwnerOverrides: snapshot.pickOwnerOverrides,
      pickTrades: migratePickTrades(snapshot.pickTrades ?? snapshot.pickOwnerOverrides, { draftOrder: snapshot.draftSettings.draftOrder, roundCount, orderPattern: normalizeDraftOrderPattern({ mode: snapshot.draftSettings.draftOrderMode, reversedRounds: snapshot.draftSettings.reversedRounds }, roundCount, snapshot.isSnakeDraft) }),
      positionOverrides: snapshot.positionOverrides, customTeamNames: snapshot.customTeamNames, currentPick: snapshot.currentPick,
      isSnakeDraft: snapshot.isSnakeDraft, myTeamId: snapshot.myTeamId, baselineMode: snapshot.baselineMode,
      needWeightEnabled: snapshot.needWeightEnabled, needAlpha: snapshot.needAlpha, forwardGrouping: snapshot.forwardGrouping,
      personalizeReplacement: snapshot.personalizeReplacement, goaliePointValues: snapshot.goaliePointValues,
      sourceControls: sourceControlRecord(snapshot.sourceControls, "skater"), goalieSourceControls: sourceControlRecord(snapshot.goalieSourceControls, "goalie"), customCsvList,
      favorites: snapshot.favorites, notes: snapshot.notes, tiers: isRecord(snapshot.tiers) ? stringRecord(snapshot.tiers, "tiers") : (() => { throw new Error("Saved tiers are invalid."); })(),
      fantraxLeagueOverride: fantrax as DraftFantraxSelection | null | undefined,
      espnLeagueOverride: espn as EspnLeagueSelection | null | undefined,
      preserveExactCategoryWeights: snapshot.preserveExactCategoryWeights, configured: snapshot.configured,
    };
  }, []);

  const saveSnapshot = useCallback((
    draftSettingsOverride?: DraftSettings,
    goaliePointValuesOverride?: Record<string, number>,
    csvUpdate?: CsvUpdate,
  ) => {
    if (recoveryBlockedRef.current) return false;
    if (
      typeof window === "undefined" ||
      (!manualDraftingEnabled && !draftSettingsOverride)
    ) return;
    const payload: DraftSnapshotV2 = {
      v: 2,
      ts: Date.now(),
      draftSettings: draftSettingsOverride || draftSettings,
      draftedPlayers: manualDraftedPlayers,
      keepers,
      pickOwnerOverrides,
      pickTrades,
      positionOverrides,
      customTeamNames,
      currentPick,
      isSnakeDraft: draftSettingsOverride
        ? draftSettingsOverride.draftOrderMode === "snake"
        : isSnakeDraft,
      myTeamId,
      baselineMode,
      needWeightEnabled,
      needAlpha,
      forwardGrouping,
      personalizeReplacement,
      goaliePointValues: goaliePointValuesOverride ?? goaliePointValues,
      sourceControls: csvUpdate?.skater ?? sourceControls,
      goalieSourceControls: csvUpdate?.goalie ?? goalieSourceControls,
      customSourceMetadata: csvUpdate ? toDraftTabCsvMetadata(csvUpdate.rows) : tabCsvMetadata,
      tabCsvSidecar: true,
      draftHistory,
      prorate84,
      riskSd: availabilitySpread,
      favorites: favoriteIds,
      notes: workspaceAnnotations.notes,
      tiers: workspaceAnnotations.tiers,
      fantraxLeagueOverride,
      espnLeagueOverride,
      preserveExactCategoryWeights,
      configured: settingsConfigured,
    };
    try {
      const snapshot = JSON.stringify(payload);
      if (csvUpdate) {
        const committed = persistRecoveredDraft(csvUpdate.rows, snapshot, tabStore, { writeEmptyCsvList: true });
        if (committed) reportUnsaved(null);
        setTabSaveFailed(!committed);
        return committed;
      }
      tabStore.setItem("draft.snapshot.v2", snapshot);
      reportUnsaved(null);
      setTabSaveFailed(false);
      return true;
    } catch {
      if (!csvUpdate) reportUnsaved(JSON.stringify(payload));
      setTabSaveFailed(true);
      return false;
    }
  }, [reportUnsaved, tabStore,
    draftSettings,
    manualDraftedPlayers,
    keepers,
    pickOwnerOverrides,
    pickTrades,
    positionOverrides,
    customTeamNames,
    currentPick,
    isSnakeDraft,
    myTeamId,
    baselineMode,
    needWeightEnabled,
    needAlpha,
    forwardGrouping,
    personalizeReplacement,
    goaliePointValues,
    sourceControls,
    goalieSourceControls,
    tabCsvMetadata,
    draftHistory,
    prorate84,
    availabilitySpread,
    settingsConfigured,
    manualDraftingEnabled,
    fantraxLeagueOverride,
    espnLeagueOverride,
    preserveExactCategoryWeights,
    workspaceAnnotations,
    favoriteIds,
  ]);

  const setCsvList = useCallback((update: CsvUpdate) => {
    if (typeof window === "undefined") return false;
    if (recoveryBlockedRef.current === "csv" || recoveryBlockedRef.current === "legacy") {
      setSettingsOpen(true);
      return false;
    }
    const duplicateId = findDuplicateCustomCsvId(update.rows);
    if (duplicateId) {
      setCustomCsvSessionError(`Duplicate projection CSV source ID "${duplicateId}". Remove the conflicting source or reimport its original CSV, then try again.`);
      setSettingsOpen(true);
      return false;
    }
    let saved = false;
    if (manualDraftingEnabled) {
      saved = saveSnapshot(undefined, undefined, update) === true;
    } else {
      try {
        const previous = JSON.parse(readDraftSnapshot("tab") ?? "null") as DraftSnapshotV2 | null;
        let backup: string | undefined;
        if (previous?.tabCsvSidecar) {
          // A live-mode CSV edit must leave the earlier manual draft recoverable.
          const { tabCsvSidecar: _sidecar, ...draft } = previous;
          backup = JSON.stringify({ ...draft, customCsvList: recoverCustomCsvEntries(previous, customCsvList) });
        }
        saved = persistRecoveredDraft(update.rows, backup, tabStore);
      } catch {}
    }
    if (!saved) {
      setCustomCsvSessionError("Could not save imported projections in this tab. The current draft has not changed.");
      return false;
    }
    setCustomCsvList(update.rows);
    setSourceControls(update.skater);
    setGoalieSourceControls(update.goalie);
    setCustomCsvSessionError(null);
    return true;
  }, [readDraftSnapshot, tabStore, manualDraftingEnabled, saveSnapshot]);
  const prepareSnapshot = useCallback((snap: DraftSnapshotV2, replaceDuplicateCsv = false, historicalSource?: HistoricalDraftSource) => {
    if (!isSnapshotRecord(snap) || snap.v !== 2) throw new Error("Unsupported draft snapshot.");
    if (!isSnapshotRecord(snap.draftSettings) || !isDraftSettings({ ...DEFAULT_DRAFT_SETTINGS, ...snap.draftSettings }) || !Number.isInteger(snap.draftSettings.teamCount) || snap.draftSettings.teamCount < 1) throw new Error("Saved draft settings are invalid.");
    const restoredDraftHistory: DraftHistoryEntry[] = [];
    if (snap.draftHistory !== undefined) {
      if (!Array.isArray(snap.draftHistory)) throw new Error("Saved draft undo history is invalid.");
      for (const state of snap.draftHistory as unknown[]) {
        if (!isSnapshotRecord(state) || !Array.isArray(state.players) ||
          typeof state.pickNumber !== "number" || !Number.isInteger(state.pickNumber) || state.pickNumber < 1
        ) throw new Error("Saved draft undo history is invalid.");
        const overrides = state.positionOverrides;
        if (overrides !== undefined &&
          (!isSnapshotRecord(overrides) || Object.values(overrides).some((value) => typeof value !== "string"))
        ) throw new Error("Saved draft undo history is invalid.");
        const { draftedPlayers: players } = adaptSavedDraftRows({ draftedPlayers: state.players });
        restoredDraftHistory.push({
          players,
          pickNumber: state.pickNumber,
          positionOverrides: overrides as Record<string, string> | undefined,
        });
      }
    }
    const restoredRows = adaptSavedDraftRows({ draftedPlayers: snap.draftedPlayers ?? [], customCsvList: snap.customCsvList });
      const restoredSettings = normalizeDraftSettingsOrder({
        ...DEFAULT_DRAFT_SETTINGS,
        ...snap.draftSettings,
        allowCustomNameFallback:
          snap.draftSettings?.allowCustomNameFallback ?? true,
        customSourceMinimumCoverage:
          typeof snap.draftSettings?.customSourceMinimumCoverage === "number"
            ? snap.draftSettings.customSourceMinimumCoverage
            : 25,
      }, snap.isSnakeDraft ?? true);
      const restoredTeamId = restoredSettings.draftOrder.includes(snap.myTeamId)
        ? snap.myTeamId
        : restoredSettings.draftOrder[0] || "Team 1";
      const restoredKeepers = migrateKeeperEntries(
        snap.keepers,
        snap.draftSettings?.teamCount || DEFAULT_DRAFT_SETTINGS.teamCount,
      );
      const restoredDraftedPlayers = materializeKeeperPicks(
        restoredRows.draftedPlayers, restoredKeepers,
      );
      const restoredPickTrades = migratePickTrades(
        snap.pickTrades ?? snap.pickOwnerOverrides, {
          draftOrder: restoredSettings.draftOrder,
          roundCount: rosterRoundCount(restoredSettings.rosterConfig),
          orderPattern: normalizeDraftOrderPattern(
            {
              mode: restoredSettings.draftOrderMode,
              reversedRounds: restoredSettings.reversedRounds,
            },
            rosterRoundCount(restoredSettings.rosterConfig),
            snap.isSnakeDraft ?? true,
          ),
        },
      );
      const csvSession = loadCustomCsvSessionResult(tabStore, !historicalSource);
      // Repeated IDs and an unreadable list alike: only an explicit replacement may go on, and never with those rows.
      const replacesDuplicateCsv = !("entries" in csvSession);
      if (replacesDuplicateCsv && !replaceDuplicateCsv) {
        throw new Error("Saved projection CSVs have a repeated source ID or could not be read.");
      }
      const useHistoricalSidecar = historicalSource === "tab" && !readDraftSnapshot("tab") && !readDraftSnapshot("device");
      const availableCsv = replacesDuplicateCsv || (historicalSource && !useHistoricalSidecar)
        ? []
        : useHistoricalSidecar
          ? csvSession.entries.filter((entry) => snap.customSourceMetadata?.some(
            (source) => source.id === entry.id && source.label === entry.label,
          ))
          : csvSession.entries;
      const customCsvList = recoverCustomCsvEntries(
        { ...snap, customCsvList: snap.customCsvList === undefined ? undefined : restoredRows.customCsvList },
        availableCsv
      );
      const customSourceIds = customCsvList.map((entry) => entry.id);
      const restoredSourceControls = sanitizeControls(sourceControlDefaults.skater, snap.sourceControls, customSourceIds);
      const restoredGoalieSourceControls = sanitizeControls(sourceControlDefaults.goalie, snap.goalieSourceControls, customSourceIds);
      const preserveExactCategoryWeights = snap.preserveExactCategoryWeights === true ||
          Boolean(
            (snap.fantraxLeagueOverride || snap.espnLeagueOverride) &&
              snap.draftSettings?.leagueType === "categories",
          );
      const nextFavorites = Array.isArray(snap.favorites) ? snap.favorites.map(String) : favoriteIds;
      const browser: BrowserDraftSnapshot = {
        v: 2,
        draftSettings: restoredSettings as unknown as Record<string, unknown>,
        draftedPlayers: restoredDraftedPlayers as BrowserDraftSnapshot["draftedPlayers"],
        keepers: restoredKeepers as BrowserDraftSnapshot["keepers"],
        pickOwnerOverrides: snap.pickOwnerOverrides || {},
        pickTrades: restoredPickTrades as BrowserDraftSnapshot["pickTrades"],
        positionOverrides: snap.positionOverrides || {}, customTeamNames: snap.customTeamNames || {},
        currentPick: snap.currentPick || 1, isSnakeDraft: snap.isSnakeDraft ?? true, myTeamId: restoredTeamId,
        baselineMode: snap.baselineMode || "remaining", needWeightEnabled: !!snap.needWeightEnabled,
        needAlpha: typeof snap.needAlpha === "number" ? snap.needAlpha : 0.5,
        forwardGrouping: snap.forwardGrouping || "split", personalizeReplacement: !!snap.personalizeReplacement,
        goaliePointValues: snap.goaliePointValues || getDefaultFantasyPointsConfig("goalie"),
        sourceControls: restoredSourceControls, goalieSourceControls: restoredGoalieSourceControls,
        customCsvList: customCsvList as BrowserDraftSnapshot["customCsvList"], favorites: nextFavorites,
        notes: [...(snap.notes ?? [])], tiers: snap.tiers ?? {}, fantraxLeagueOverride: snap.fantraxLeagueOverride ?? null,
        espnLeagueOverride: snap.espnLeagueOverride ?? null, preserveExactCategoryWeights, configured: snap.configured !== false,
      };
      return { browser, replacesDuplicateCsv, draftHistory: restoredDraftHistory, apply: () => {
        recoveryBlockedRef.current = null;
        setRecoveryFailure(null);
        setSettingsSaveError(null);
        setDraftSettings(restoredSettings); setSettingsConfigured(snap.configured !== false); setKeepers(restoredKeepers);
        setManualDraftedPlayers(restoredDraftedPlayers); setPickTrades(restoredPickTrades); setPositionOverrides(snap.positionOverrides || {});
        setCustomTeamNames(snap.customTeamNames || {}); setCurrentPick(snap.currentPick || 1); setMyTeamId(restoredTeamId);
        setBaselineMode(snap.baselineMode || "remaining"); setNeedWeightEnabled(!!snap.needWeightEnabled);
        setNeedAlpha(typeof snap.needAlpha === "number" ? snap.needAlpha : 0.5); setForwardGrouping(snap.forwardGrouping || "split");
        setPersonalizeReplacement(!!snap.personalizeReplacement); setGoaliePointValues(snap.goaliePointValues || getDefaultFantasyPointsConfig("goalie"));
        setSourceControls(restoredSourceControls); setGoalieSourceControls(restoredGoalieSourceControls);
        setFantraxLeagueOverride(snap.fantraxLeagueOverride ?? null); setEspnLeagueOverride(snap.espnLeagueOverride ?? null);
        setPreserveExactCategoryWeights(preserveExactCategoryWeights); setCustomCsvList(customCsvList);
        setDraftHistory(restoredDraftHistory);
        if (typeof snap.prorate84 === "boolean") {
          updateProrate84(snap.prorate84);
        }
        if (typeof snap.riskSd === "number") {
          const riskSd = normalizeAvailabilitySpread(snap.riskSd);
          setAvailabilitySpread(riskSd);
          persistAnalysisPreference("riskSd", riskSd);
        }
        freshSessionRef.current = false;
        try { tabStore.removeItem("draft.resume.declined"); } catch {}
        setCustomCsvSessionError(null);
        setWorkspaceAnnotations({ selectedPlayerId: null, notes: [...(snap.notes ?? [])], tiers: snap.tiers ?? {} });
        setFavoriteIds(nextFavorites);
        try { deviceStore.setItem("projections.favorites", JSON.stringify(nextFavorites)); } catch {}
        window.dispatchEvent(new CustomEvent("draft-saved-favorites-changed"));
        restoredLeagueSettingsRef.current = true; manualLeagueSettingsDirtyRef.current = true;
      } };
  }, [deviceStore, readDraftSnapshot, tabStore, favoriteIds, persistAnalysisPreference, sourceControlDefaults, updateProrate84]);

  const blockRecovery = useCallback((source: DraftSnapshotSource | "csv" | "legacy", message: string) => {
    // Mark the guard synchronously: later mount effects must not save defaults.
    recoveryBlockedRef.current = source;
    setRecoveryFailure({ source, message });
    if ((source === "csv" || source === "legacy") && !manualDraftingEnabled) return;
    restoredLeagueSettingsRef.current = true;
    setSettingsConfigured(false);
    setSettingsSection("league");
    setFullSettings(true);
    setSettingsOpen(true);
  }, [manualDraftingEnabled]);

  useEffect(() => {
    if (csvSessionLoadedRef.current) return;
    csvSessionLoadedRef.current = true;
    try {
      const hasLegacyTab = Boolean(tabStore.getItem(LEGACY_DRAFT_TAB_KEY));
      setLegacyTabAvailable(hasLegacyTab);
      const csvSession = loadCustomCsvSessionResult(tabStore, !hasLegacyTab);
      if (!("entries" in csvSession)) {
        setCsvRecoverySources((["tab", "device"] as const).filter((source) => {
          try { return Boolean(readDraftSnapshot(source)); }
          catch { return false; }
        }));
        blockRecovery("csv", `${"duplicateId" in csvSession ? `Duplicate projection CSV source ID "${csvSession.duplicateId}".` : "Your saved projections could not be read."} Your saved data is retained. Restore a saved draft if available, import a valid draft bookmark, or confirm Start New Draft and reimport your original CSVs.`);
        return;
      }
      setCustomCsvList(csvSession.entries);
      if (hasLegacyTab && !readDraftSnapshot("tab") && !readDraftSnapshot("device")) {
        blockRecovery("legacy", "An older saved tab draft is available. Restore it, import a bookmark, or confirm Start New Draft.");
      }
    } catch {
      blockRecovery("csv", "Could not access saved projection CSVs. Your saved draft is retained. Restore browser storage access and reload to retry.");
    }
  }, [readDraftSnapshot, tabStore, blockRecovery]);

  const importDraftRecord = useCallback((data: any, historicalSource?: HistoricalDraftSource) => {
    const importedCsv = data.customCsvList === undefined ? undefined : adaptSavedDraftRows({ draftedPlayers: [], customCsvList: data.customCsvList }).customCsvList;
    const importedSettings = normalizeDraftSettingsOrder({
      ...DEFAULT_DRAFT_SETTINGS,
      ...data.settings,
      positionWeights: normalizePositionWeights(data.settings?.positionWeights),
    }, data.isSnakeDraft ?? true);
    const prepared = prepareSnapshot({
      v: 2, ts: Date.now(), draftSettings: importedSettings,
      draftHistory: data.draftHistory,
      draftedPlayers: data.draftedPlayers, keepers: data.keepers ?? [],
      pickOwnerOverrides: data.pickOwnerOverrides ?? {}, pickTrades: data.pickTrades,
      positionOverrides: data.positionOverrides ?? {},
      customTeamNames: data.customTeamNames ?? Object.fromEntries(importedSettings.draftOrder.map((id, index) => [id, `Team ${index + 1}`])),
      currentPick: data.currentPick, isSnakeDraft: importedSettings.draftOrderMode === "snake",
      myTeamId: data.myTeamId ?? importedSettings.draftOrder[0],
      baselineMode: data.baselineMode ?? "remaining", needWeightEnabled: data.needWeightEnabled ?? false,
      needAlpha: data.needAlpha ?? 0.5, forwardGrouping: data.forwardGrouping ?? "split",
      personalizeReplacement: data.personalizeReplacement ?? false,
      goaliePointValues: data.goalieScoringCategories ?? getDefaultFantasyPointsConfig("goalie"),
      sourceControls: data.sourceControls ?? sourceControlDefaults.skater,
      goalieSourceControls: data.goalieSourceControls ?? sourceControlDefaults.goalie,
      customCsvList: importedCsv, customSourceMetadata: data.customSourceMetadata,
      fantraxLeagueOverride: data.fantraxLeagueOverride ?? null, espnLeagueOverride: data.espnLeagueOverride ?? null,
      preserveExactCategoryWeights: data.preserveExactCategoryWeights,
      prorate84: data.prorate84 ?? false, riskSd: data.riskSd ?? 12, configured: historicalSource ? data.configured : true,
    } as DraftSnapshotV2, true, historicalSource);
    const rows = prepared.browser.customCsvList as SessionCsvEntry[];
    const snapshot = JSON.stringify({
      ...prepared.browser,
      draftHistory: prepared.draftHistory,
      ts: Date.now(), prorate84: data.prorate84 ?? false, riskSd: data.riskSd ?? 12,
    });
    if (!persistRecoveredDraft(rows, snapshot, tabStore, {
      writeEmptyCsvList: Boolean(historicalSource) || prepared.replacesDuplicateCsv,
      onlyChangedRows: (historicalSource === "tab" || historicalSource === "device") && !prepared.replacesDuplicateCsv,
    })) return null;
    prepared.apply();
    return rows;
  }, [tabStore, prepareSnapshot, sourceControlDefaults]);

  const resumeSavedDraft = useCallback((source: DraftSnapshotSource, replacement?: "duplicate-csv" | "failed-tab") => {
    if (typeof window === "undefined") return false;
    const fail = (message: string) => {
      if (replacement) setSettingsSaveError(message);
      else blockRecovery(source, message);
      return false;
    };
    try {
      const raw = readDraftSnapshot(source);
      if (!raw) throw new Error("Saved draft unavailable.");
      const saved = JSON.parse(raw);
      if (!isSnapshotRecord(saved)) throw new Error("Saved draft is invalid.");
      if (source === "device" && isLegacyDraftV4(saved)) {
        const issue = bookmarkImportError(saved);
        if (issue) throw new Error(issue);
        if (!importDraftRecord(normalizeLegacyDraftV4(saved), "device")) {
          return fail("Could not save the recovered device draft in this tab. Your saved draft is retained.");
        }
        sessionResumedRef.current = true;
        return true;
      }
      if (source === "device" && typeof saved.v === "number" && ![1, 2].includes(saved.v)) {
        throw new Error("Unsupported saved device draft.");
      }
      const input = source === "tab" ? saved : {
        ...saved, v: 2,
        // A device record cannot identify projection rows belonging to the failed tab.
        ...(replacement === "failed-tab" ? { customCsvList: saved.customCsvList ?? [] } : {}),
      };
      const prepared = prepareSnapshot(input as DraftSnapshotV2, Boolean(replacement));
      const snapshot = replacement
        ? JSON.stringify({ ...saved, ...prepared.browser, ts: Date.now() })
        : undefined;
      // A normal compact restore must retain sidecar rows even if they no longer match.
      const needsSidecarWrite = source !== "tab" || saved.tabCsvSidecar !== true || Boolean(replacement);
      if (needsSidecarWrite && !persistRecoveredDraft(prepared.browser.customCsvList as SessionCsvEntry[], snapshot, tabStore, {
        writeEmptyCsvList: prepared.replacesDuplicateCsv,
        onlyChangedRows: !replacement,
      })) {
        return fail("Could not save imported projections in this tab. Your saved draft is retained and automatic saving is paused. Free browser storage, then retry recovery, import a valid bookmark, or confirm Start New Draft.");
      }
      prepared.apply();
      sessionResumedRef.current = true;
      return true;
    } catch {
      if (!replacement && source === "tab") {
        try { setDeviceFallbackAvailable(Boolean(readDraftSnapshot("device"))); }
        catch { setDeviceFallbackAvailable(false); }
      }
      return fail("Could not read the saved draft. Its original data is retained and automatic saving is paused. Retry recovery, import a valid bookmark, or confirm Start New Draft.");
    }
  }, [readDraftSnapshot, tabStore, blockRecovery, importDraftRecord, prepareSnapshot]);

  const confirmHistoricalReplacement = useCallback(() =>
    !(readDraftSnapshot("tab") || readDraftSnapshot("device") || settingsConfigured ||
      manualDraftedPlayers.length || keepers.length || pickTrades.length) ||
    window.confirm("Replace your current saved draft with this older draft? Export your current draft as a bookmark first to keep a copy."),
  [readDraftSnapshot, settingsConfigured, manualDraftedPlayers.length, keepers.length, pickTrades.length]);

  const restoreLegacyTab = useCallback(() => {
    if (!manualDraftingEnabled) return;
    try {
      const raw = JSON.parse(tabStore.getItem(LEGACY_DRAFT_TAB_KEY) ?? "null");
      if (!isLegacyDraftV4(raw) || bookmarkImportError(raw)) {
        setSettingsSaveError("Could not read the legacy saved draft. Its original data is retained.");
        return;
      }
      if (!confirmHistoricalReplacement()) return;
      if (!importDraftRecord(normalizeLegacyDraftV4(raw), "tab")) {
        setSettingsSaveError("Could not save the restored draft. Its original data is retained. Free browser storage and retry.");
        return;
      }
      sessionResumedRef.current = true;
      setDataRefreshKey((key) => key + 1);
    } catch {
      setSettingsSaveError("Could not read the legacy saved draft. Its original data is retained.");
    }
  }, [tabStore, confirmHistoricalReplacement, importDraftRecord, manualDraftingEnabled]);

  const getSavedBrowserSnapshot = useCallback((): BrowserDraftSnapshot => ({
    v: 2,
    draftSettings: draftSettings as unknown as Record<string, unknown>,
    draftedPlayers: manualDraftedPlayers as unknown as BrowserDraftSnapshot["draftedPlayers"],
    keepers: keepers as unknown as BrowserDraftSnapshot["keepers"],
    pickOwnerOverrides,
    pickTrades: pickTrades as unknown as BrowserDraftSnapshot["pickTrades"],
    positionOverrides,
    customTeamNames,
    currentPick,
    isSnakeDraft,
    myTeamId,
    baselineMode,
    needWeightEnabled,
    needAlpha,
    forwardGrouping,
    personalizeReplacement,
    goaliePointValues,
    sourceControls,
    goalieSourceControls,
    customCsvList: customCsvList as BrowserDraftSnapshot["customCsvList"],
    favorites: favoriteIds,
    notes: [...workspaceAnnotations.notes],
    tiers: workspaceAnnotations.tiers,
    fantraxLeagueOverride,
    espnLeagueOverride,
    preserveExactCategoryWeights,
    configured: settingsConfigured,
  }), [customCsvList, currentPick, draftSettings, espnLeagueOverride, fantraxLeagueOverride, favoriteIds, forwardGrouping, goaliePointValues, goalieSourceControls, isSnakeDraft, keepers, manualDraftedPlayers, myTeamId, needAlpha, needWeightEnabled, pickOwnerOverrides, pickTrades, positionOverrides, preserveExactCategoryWeights, sourceControls, customTeamNames, settingsConfigured, baselineMode, personalizeReplacement, workspaceAnnotations]);

  const applySavedBrowserSnapshot = useCallback((snapshot: BrowserDraftSnapshot) => {
    try {
      const validated = parseBrowserSnapshot(snapshot);
      // Validate the same canonical round trip used by cloud restores before
      // writing the session or touching live dashboard state.
      const serialized = serializeSavedDraft(validated);
      const incoming = adaptBrowserSnapshot(validated);
      const imports = toNormalizedPrivateImports(incoming.customCsvList);
      const restored = restoreBrowserSnapshot(serialized, imports);
      const prepared = prepareSnapshot(adaptBrowserSnapshot(restored), true);
      if (!persistRecoveredDraft(
        prepared.browser.customCsvList as SessionCsvEntry[],
        JSON.stringify({ ...prepared.browser, ts: Date.now() }),
        tabStore,
        { writeEmptyCsvList: prepared.replacesDuplicateCsv },
      )) return false;
      prepared.apply();
      return prepared.browser;
    } catch {
      return false;
    }
  }, [tabStore, adaptBrowserSnapshot, prepareSnapshot]);

  const startNewDraftSession = useCallback((discardLegacyTab = false) => {
    if (!manualDraftingEnabled) return false;
    try {
      clearDraftStorage([
        [deviceStore, [
          "draftDashboard.session.v1", "draft.sourceControls.v4", "draft.sourceControls.v3", "draft.sourceControls.v2",
          "draftDashboard.forwardGrouping.v1", "draftDashboard.personalizeReplacement.v1", "draftDashboard.baselineMode",
          "draftDashboard.needWeight.v1", "draftDashboard.needAlpha.v1", "projections.prorate84", "projections.prorate82",
          "projections.riskSd",
        ]],
        [tabStore, [
          "draft.snapshot.v2", "draft.resume.declined",
          ...(discardLegacyTab ? [LEGACY_DRAFT_TAB_KEY] : []),
          CUSTOM_CSV_SESSION_KEY, ...LEGACY_CUSTOM_CSV_SESSION_KEYS,
        ]],
      ]);
    } catch {
      setSettingsSaveError("Could not clear the saved draft in this browser. Restore browser storage access, then try again.");
      return false;
    }
    reportUnsaved(null);
    if (discardLegacyTab) setLegacyTabAvailable(false);
    freshSessionRef.current = true;
    restoredLeagueSettingsRef.current = true;
    manualLeagueSettingsDirtyRef.current = true;
    setDraftSettings(DEFAULT_DRAFT_SETTINGS);
    setSettingsConfigured(false);
    setManualDraftedPlayers([]);
    setKeepers([]);
    setPickTrades([]);
    setPositionOverrides({});
    setCurrentPick(1);
    setDraftHistory([]);
    setMyTeamId(DEFAULT_DRAFT_SETTINGS.draftOrder[0]);
    setCustomTeamNames(Object.fromEntries(DEFAULT_DRAFT_SETTINGS.draftOrder.map((id, index) => [id, `Team ${index + 1}`])));
    setForwardGrouping("split");
    setBaselineMode("remaining");
    setPersonalizeReplacement(false);
    setNeedWeightEnabled(false);
    setNeedAlpha(0.5);
    setProrate84(false);
    setAvailabilitySpread(12);
    setGoaliePointValues(getDefaultFantasyPointsConfig("goalie"));
    setFantraxLeagueOverride(null);
    setEspnLeagueOverride(null);
    setPreserveExactCategoryWeights(false);
    setSourceControls(sourceControlDefaults.skater);
    setGoalieSourceControls(sourceControlDefaults.goalie);
    setCustomCsvLabel(undefined);
    setCustomCsvList([]);
    setCustomCsvSessionError(null);
    setReimportSourceId(null);
    setIsImportCsvOpen(false);
    setIsSummaryOpen(false);
    setWorkspaceAnnotations({ selectedPlayerId: null, notes: [], tiers: {} });
    setScenarioSavedImportContext(null);
    setOpenedReportDraft(null);
    setSuggestedCompareIds([]);
    setSettingsSaveError(null);
    setSettingsSection("league");
    setFullSettings(true);
    setSettingsOpen(true);
    setDataRefreshKey((key) => key + 1);
    recoveryBlockedRef.current = null;
    setRecoveryFailure(null);
    setTabSaveFailed(false);
    setDeviceSaveFailed(false);
    setAnalysisPreferenceSaveErrors({ prorate84: false, riskSd: false });
    window.dispatchEvent(new CustomEvent("projections:prorate84", { detail: { value: false } }));
    return true;
  }, [deviceStore, reportUnsaved, tabStore, manualDraftingEnabled, sourceControlDefaults]);

  // On mount: offer to resume snapshot
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (snapshotResumeAttemptedRef.current) return;
    snapshotResumeAttemptedRef.current = true;
    try {
      const raw = readDraftSnapshot("tab");
      if (draftMode === "yahoo") {
        restoredLeagueSettingsRef.current = true;
        setSettingsConfigured(true);
        if (raw && recoveryBlockedRef.current !== "csv" && recoveryBlockedRef.current !== "legacy") resumeSavedDraft("tab");
        return;
      }
      if (recoveryBlockedRef.current === "csv" || recoveryBlockedRef.current === "legacy") return;
      if (raw) {
        snapshotWasPresentRef.current = true;
        const ok = reopen || window.confirm("Resume your last Draft Dashboard session?");
        if (ok) resumeSavedDraft("tab");
        else startNewDraftSession();
      }
    } catch {
      snapshotWasPresentRef.current = true;
      blockRecovery("tab", "Could not access the saved draft. Automatic saving is paused. Restore browser storage access, then retry recovery.");
    }
  }, [readDraftSnapshot, reopen, blockRecovery, draftMode, resumeSavedDraft, startNewDraftSession]);

  useEffect(() => {
    const userId = user?.id ?? null;
    if (!userId) {
      accountDefaultsAppliedForUserRef.current = null;
      return;
    }
    if (!sessionReady || recoveryBlockedRef.current || draftMode !== "manual") return;
    if (accountDefaultsAppliedForUserRef.current === userId) return;
    accountDefaultsAppliedForUserRef.current = userId;
    if (restoredLeagueSettingsRef.current) return;

    let active = true;
    void supabase
      .from("user_settings")
      .select(
        "league_type, scoring_categories, goalie_scoring_categories, category_weights, roster_config, team_count, draft_order_type, ui_preferences, active_context",
      )
      .eq("user_id", userId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        setAccountSettingsKnown(true);
        if (error || !data || manualLeagueSettingsDirtyRef.current) return;
        restoredLeagueSettingsRef.current = true;
        setSettingsConfigured(true);
        const defaults = mapUserSettingsRowToLeagueSettings(data);
        setDraftSettings((previous) => ({
          ...previous,
          teamCount: defaults.teamCount,
          draftOrder: resizeDraftOrder(previous.draftOrder, defaults.teamCount),
          leagueType: defaults.leagueType,
          scoringCategories: defaults.scoringCategories,
          categoryWeights: defaults.categoryWeights,
          rosterConfig: {
            ...defaults.rosterConfig,
            bench: defaults.rosterConfig.bench ?? 0,
            utility: defaults.rosterConfig.utility ?? 0,
          },
          draftOrderMode:
            defaults.draftOrderType === "snake" ? "snake" : "standard",
          reversedRounds: [],
        }));
        setGoaliePointValues(defaults.goalieScoringCategories);
        const accountForwardGrouping = forwardGroupingForRoster(
          defaults.rosterConfig,
        );
        if (accountForwardGrouping) setForwardGrouping(accountForwardGrouping);
        setPreserveExactCategoryWeights(
          defaults.leagueType === "categories" &&
            Boolean(defaults.activeContext.provider) &&
            Boolean(defaults.activeContext.applied_settings_hash),
        );
      });
    return () => {
      active = false;
    };
  }, [draftMode, sessionReady, user?.id]);

  useEffect(() => {
    if (authLoading || !sessionReady || initialSetupChecked.current || (user && !accountSettingsKnown && !restoredLeagueSettingsRef.current)) return;
    initialSetupChecked.current = true;
    if (manualDraftingEnabled && (!sessionResumedRef.current || !settingsConfigured || customCsvList.some((entry) => !entry.rows?.length))) {
      setSettingsConfigured(false);
      setFullSettings(true);
      setSettingsOpen(true);
      setSettingsSection("league");
    }
  }, [authLoading, sessionReady, user, accountSettingsKnown, settingsConfigured, manualDraftingEnabled, customCsvList]);

  // Persist snapshot as state changes
  useEffect(() => {
    if (!sessionReady) return;
    saveSnapshot();
  }, [sessionReady, saveSnapshot, recoveryFailure]);

  // Get player projections data (skaters)
  const [dataRefreshKey, setDataRefreshKey] = useState<number>(0);
  const customSkaterSources = useMemo(() => buildCustomProjectionSources(
    customCsvList,
    "skater",
    [
      ["Games_Played", "GAMES_PLAYED"], ["Goals", "GOALS"], ["Assists", "ASSISTS"], ["Points", "POINTS"],
      ["Plus_Minus", "PLUS_MINUS"], ["Shots_on_Goal", "SHOTS_ON_GOAL"], ["Hits", "HITS"], ["Blocked_Shots", "BLOCKED_SHOTS"],
      ["Penalty_Minutes", "PENALTY_MINUTES"], ["PP_Points", "PP_POINTS"], ["PP_Goals", "PP_GOALS"], ["PP_Assists", "PP_ASSISTS"],
      ["SH_Points", "SH_POINTS"], ["SH_Goals", "SH_GOALS"], ["Time_on_Ice_Per_Game", "TIME_ON_ICE_PER_GAME"],
      ["Faceoffs_Won", "FACEOFFS_WON"], ["Faceoffs_Lost", "FACEOFFS_LOST"],
    ].map(([dbColumnName, key]) => ({ key: key as any, dbColumnName })),
  ), [customCsvList]);
  const customGoalieSources = useMemo(() => buildCustomProjectionSources(
    customCsvList,
    "goalie",
    [
      ["Games_Played", "GAMES_PLAYED"], ["Wins_Goalie", "WINS_GOALIE"], ["Losses_Goalie", "LOSSES_GOALIE"],
      ["Otl", "OTL_GOALIE"], ["Saves_Goalie", "SAVES_GOALIE"], ["Sa", "SHOTS_AGAINST_GOALIE"],
      ["Ga", "GOALS_AGAINST_GOALIE"], ["Save_Percentage", "SAVE_PERCENTAGE"], ["Goals_Against_Average", "GOALS_AGAINST_AVERAGE"],
      ["Shutouts_Goalie", "SHUTOUTS_GOALIE"],
    ].map(([dbColumnName, key]) => ({ key: key as any, dbColumnName })),
  ), [customCsvList]);
  const skaterData = useProcessedProjectionsData({
    activePlayerType: "skater",
    sourceControls,
    yahooDraftMode: "ALL",
    fantasyPointSettings: effectiveSkaterPointValues,
    supabaseClient: supabase,
    currentSeasonId: currentSeasonId ? String(currentSeasonId) : undefined,
    styles: EMPTY_PROJECTION_STYLES,
    showPerGameFantasyPoints: false,
    togglePerGameFantasyPoints: NOOP_PROJECTION_TOGGLE,
    teamCountForRoundSummaries: draftSettings.teamCount,
    customAdditionalSources: customSkaterSources,
    refreshKey: dataRefreshKey,
    allowCustomNameFallback: draftSettings.allowCustomNameFallback ?? true,
  });

  // Get player projections data (goalies) - use editable goalie points config
  const goalieData = useProcessedProjectionsData({
    activePlayerType: "goalie",
    sourceControls: goalieSourceControls,
    yahooDraftMode: "ALL",
    fantasyPointSettings: effectiveGoaliePointValues,
    supabaseClient: supabase,
    currentSeasonId: currentSeasonId ? String(currentSeasonId) : undefined,
    styles: EMPTY_PROJECTION_STYLES,
    showPerGameFantasyPoints: false,
    togglePerGameFantasyPoints: NOOP_PROJECTION_TOGGLE,
    teamCountForRoundSummaries: draftSettings.teamCount,
    customAdditionalSources: customGoalieSources,
    refreshKey: dataRefreshKey,
    allowCustomNameFallback: draftSettings.allowCustomNameFallback ?? true,
  });

  const mergedCustomResolutions = useMemo(
    () => ({
      ...(skaterData.customSourceResolutions || {}),
      ...(goalieData.customSourceResolutions || {}),
    }),
    [skaterData.customSourceResolutions, goalieData.customSourceResolutions],
  );

  const skaterFallbackCount = skaterData.customFallbackUsage?.total ?? 0;
  const goalieFallbackCount = goalieData.customFallbackUsage?.total ?? 0;

  const onlyCustomSkater = useMemo(() => {
    const selected = Object.entries(sourceControls).filter(
      ([, ctrl]) => ctrl.isSelected,
    );
    return (
      selected.length > 0 &&
      selected.every(([id]) => id.startsWith("custom_csv"))
    );
  }, [sourceControls]);

  const onlyCustomGoalie = useMemo(() => {
    const selected = Object.entries(goalieSourceControls).filter(
      ([, ctrl]) => ctrl.isSelected,
    );
    return (
      selected.length > 0 &&
      selected.every(([id]) => id.startsWith("custom_csv"))
    );
  }, [goalieSourceControls]);

  const fallbackBannerMessages = useMemo(() => {
    const messages: string[] = [];
    if (onlyCustomSkater && skaterFallbackCount > 0) {
      messages.push(
        `${skaterFallbackCount} skater${skaterFallbackCount === 1 ? "" : "s"}`,
      );
    }
    if (onlyCustomGoalie && goalieFallbackCount > 0) {
      messages.push(
        `${goalieFallbackCount} goalie${goalieFallbackCount === 1 ? "" : "s"}`,
      );
    }
    return messages;
  }, [
    onlyCustomSkater,
    skaterFallbackCount,
    onlyCustomGoalie,
    goalieFallbackCount,
  ]);

  const showFallbackBanner =
    (draftSettings.allowCustomNameFallback ?? true) &&
    fallbackBannerMessages.length > 0;

  const coverageThreshold = draftSettings.customSourceMinimumCoverage ?? 25;
  const lowCoverageSources = useMemo(
    () =>
      Object.entries(mergedCustomResolutions).filter(
        ([, res]) => res && res.coverage * 100 < coverageThreshold,
      ),
    [mergedCustomResolutions, coverageThreshold],
  );

  // Restore persisted baselineMode
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = deviceStore.getItem("draftDashboard.baselineMode");
    if (saved === "remaining" || saved === "full") setBaselineMode(saved);
  }, [deviceStore]);
  // Persist baselineMode
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    remember("draftDashboard.baselineMode", baselineMode);
  }, [remember, baselineMode]);
  // Restore/persist needWeightEnabled
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = deviceStore.getItem("draftDashboard.needWeight.v1");
    if (saved === "true" || saved === "false")
      setNeedWeightEnabled(saved === "true");
    else {
      const legacy = deviceStore.getItem("suggested.rosterVorpEnabled");
      if (legacy === "true" || legacy === "false")
        setNeedWeightEnabled(legacy === "true");
    }
  }, [deviceStore]);
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    remember("draftDashboard.needWeight.v1", String(needWeightEnabled));
  }, [remember, needWeightEnabled]);
  // Restore/persist needAlpha
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = deviceStore.getItem("draftDashboard.needAlpha.v1");
    if (saved != null) {
      const v = parseFloat(saved);
      if (!Number.isNaN(v)) setNeedAlpha(Math.max(0, Math.min(1, v)));
    }
  }, [deviceStore]);
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    remember("draftDashboard.needAlpha.v1", String(needAlpha));
  }, [remember, needAlpha]);

  // Resume Draft: load saved session on mount (once)
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    if (legacyResumeAttemptedRef.current) return; // prevent double-run in StrictMode
    legacyResumeAttemptedRef.current = true;
    if (draftMode === "yahoo" || snapshotWasPresentRef.current || recoveryBlockedRef.current === "csv") {
      setSessionReady(true);
      return;
    }
    try {
      const raw = deviceStore.getItem("draftDashboard.session.v1");
      if (raw) {
        const ok = reopen || window.confirm("Resume draft from previous session?");
        if (ok) resumeSavedDraft("device");
        else startNewDraftSession();
      }
    } catch {
      blockRecovery("device", "Could not access the saved draft. Automatic saving is paused. Restore browser storage access, then retry recovery.");
    } finally {
      // The UI can open after the decision; failed recovery still blocks writes.
      setSessionReady(true);
    }
  }, [deviceStore, reopen, blockRecovery, draftMode, resumeSavedDraft, startNewDraftSession]);

  // Restore tab-scoped custom source controls without copying row payloads to localStorage.
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      tabStore.removeItem("draft.resume.declined");
      if (freshSessionRef.current) return;
      if (!customCsvList.length) return;
      setCustomCsvLabel(customCsvList.at(-1)?.label || "Custom CSV");
      setSourceControls((prev) => {
        const next = { ...prev };
        for (const entry of customCsvList) {
          if (entry.playerType === "goalie") delete next[entry.id];
          else next[entry.id] ||= { isSelected: true, weight: 1 };
        }
        return next;
      });
      setGoalieSourceControls((prev) => {
        const next = { ...prev };
        for (const entry of customCsvList) {
          if (entry.playerType === "skater") delete next[entry.id];
          else next[entry.id] ||= { isSelected: true, weight: 1 };
        }
        return next;
      });
    } catch {}
  }, [tabStore, customCsvList]);

  // Persist session on change (only after resume decision)
  React.useEffect(() => {
    if (!sessionReady || recoveryBlockedRef.current) return;
    if (!manualDraftingEnabled) return;
    if (typeof window === "undefined") return;
    const payload = {
      version: 1,
      configured: settingsConfigured,
      draftSettings,
      draftedPlayers: manualDraftedPlayers,
      currentPick,
      isSnakeDraft,
      myTeamId,
      customTeamNames,
      forwardGrouping,
      pickOwnerOverrides,
      pickTrades,
      keepers,
      fantraxLeagueOverride,
      espnLeagueOverride,
      preserveExactCategoryWeights,
      sourceControls,
      goalieSourceControls,
      customSourceMetadata: toCustomSourceMetadata(customCsvList),
      draftHistory,
      positionOverrides,
      baselineMode,
      needWeightEnabled,
      needAlpha,
      personalizeReplacement,
      goaliePointValues,
      prorate84,
      riskSd: availabilitySpread,
    };
    try {
      deviceStore.setItem(
        "draftDashboard.session.v1",
        JSON.stringify(payload),
      );
      setDeviceSaveFailed(false);
    } catch {
      setDeviceSaveFailed(true);
    }
  }, [deviceStore,
    sessionReady,
    recoveryFailure,
    customCsvList,
    sourceControls,
    goalieSourceControls,
    draftHistory,
    positionOverrides,
    baselineMode,
    needWeightEnabled,
    needAlpha,
    personalizeReplacement,
    goaliePointValues,
    prorate84,
    availabilitySpread,
    settingsConfigured,
    draftSettings,
    manualDraftedPlayers,
    currentPick,
    isSnakeDraft,
    myTeamId,
    customTeamNames,
    forwardGrouping,
    keepers,
    fantraxLeagueOverride,
    espnLeagueOverride,
    preserveExactCategoryWeights,
    pickOwnerOverrides,
    pickTrades,
    manualDraftingEnabled,
  ]);

  // Calculate current turn and team
  const manualCurrentTurn = useMemo(() => {
    const round = Math.ceil(currentPick / draftSettings.teamCount);
    const pickInRound = ((currentPick - 1) % draftSettings.teamCount) + 1;

    const teamId = resolvePickOwner({
      round,
      pickInRound,
      draftOrder: draftSettings.draftOrder,
      orderPattern: draftOrderPattern,
      trades: pickTrades,
      keepers,
    }).currentTeamId;

    return {
      round,
      pickInRound,
      teamId,
      isMyTurn: teamId === myTeamId,
    };
  }, [
    currentPick,
    draftSettings.teamCount,
    draftSettings.draftOrder,
    draftOrderPattern,
    myTeamId,
    pickTrades,
    keepers,
  ]);

  // Add team name update function
  const updateTeamName = useCallback((teamId: string, newName: string) => {
    if (!manualDraftingEnabled) return;
    setCustomTeamNames((prev) => ({
      ...prev,
      [teamId]: newName,
    }));
  }, [manualDraftingEnabled]);

  // Compute all players array from both skater and goalie data
  const skaterPlayers: ProcessedPlayer[] = useMemo(
    () =>
      skaterData.processedPlayers.filter(
        (p): p is ProcessedPlayer => !("type" in p),
      ),
    [skaterData.processedPlayers],
  );
  const goaliePlayers: ProcessedPlayer[] = useMemo(
    () =>
      goalieData.processedPlayers.filter(
        (p): p is ProcessedPlayer => !("type" in p),
      ),
    [goalieData.processedPlayers],
  );

  const rawPlayers: ProcessedPlayer[] = useMemo(
    () => (skaterData.isLoading && !skaterPlayers.length) ||
      (goalieData.isLoading && !goaliePlayers.length)
      ? []
      : [...skaterPlayers, ...goaliePlayers],
    [skaterPlayers, goaliePlayers, skaterData.isLoading, goalieData.isLoading],
  );
  const allPlayers: ProcessedPlayer[] = useMemo(
    () => fantraxLeagueOverride
      ? applyFantraxDisplay(rawPlayers, activeFantraxDisplayPlayers)
      : rawPlayers,
    [rawPlayers, fantraxLeagueOverride, activeFantraxDisplayPlayers],
  );
  const fantraxUnmatchedPlayers = fantraxLeagueOverride && activeFantraxDisplayPlayers
    ? allPlayers.filter((player) => !player.fantraxMetadataMatched)
    : [];

  const [fantraxPlayerData, setFantraxPlayerData] = useState<{ key: string; players: FantraxPlayerRow[]; hasLeagueEligibility: boolean } | null>(null);
  const [fantraxPlayerError, setFantraxPlayerError] = useState<{ key: string; message: string } | null>(null);
  const adpSource = draftProEligible ? draftSettings.adpSource ?? "yahoo" : "yahoo";
  const positionSource = draftProEligible ? draftSettings.positionSource ?? "yahoo" : "yahoo";
  const needsFantraxPlayerData = adpSource === "fantrax" || positionSource === "fantrax";
  const fantraxRequestKey = positionSource === "fantrax" ? `league:${fantraxLeagueOverride?.externalLeagueId ?? "default"}` : "public";
  useEffect(() => {
    if (!canProviderSync || !needsFantraxPlayerData || fantraxPlayerData?.key === fantraxRequestKey) return;
    let active = true;
    const query = positionSource === "fantrax"
      ? `?includeLeaguePositions=1${fantraxLeagueOverride?.externalLeagueId ? `&leagueId=${encodeURIComponent(fantraxLeagueOverride.externalLeagueId)}` : ""}`
      : "";
    void fantraxAccountRequest<{ players: FantraxPlayerRow[]; hasLeagueEligibility: boolean }>(`/api/v1/draft-pro/fantrax-player-data${query}`, {}, pageAccountId)
      .then((result) => { if (active) { setFantraxPlayerData({ ...result, key: fantraxRequestKey }); setFantraxPlayerError(null); } })
      .catch(() => { if (active) setFantraxPlayerError({ key: fantraxRequestKey, message: "Fantrax player data is unavailable; Yahoo data is shown." }); });
    return () => { active = false; };
  }, [pageAccountId, canProviderSync, needsFantraxPlayerData, fantraxPlayerData, fantraxRequestKey, positionSource, fantraxLeagueOverride?.externalLeagueId]);
  const currentFantraxPlayerData = fantraxPlayerData?.key === fantraxRequestKey ? fantraxPlayerData : null;
  const fantraxPlayerDataLoaded = Boolean(currentFantraxPlayerData);
  const fantraxLeagueEligibilityAvailable = Boolean(currentFantraxPlayerData?.hasLeagueEligibility);
  const tableAllPlayers = useMemo(() => currentFantraxPlayerData && needsFantraxPlayerData
    ? applyFantraxPlayerSources(rawPlayers, currentFantraxPlayerData.players, adpSource, positionSource)
    : rawPlayers,
  [rawPlayers, currentFantraxPlayerData, needsFantraxPlayerData, adpSource, positionSource]);
  const positionWeightMultipliers = useMemo(
    () => buildPositionWeightMultipliers(tableAllPlayers, draftSettings.positionWeights, draftProEligible),
    [tableAllPlayers, draftSettings.positionWeights, draftProEligible],
  );
  const fantraxSourceNotice = needsFantraxPlayerData && !currentFantraxPlayerData
    ? fantraxPlayerError?.key === fantraxRequestKey ? fantraxPlayerError.message : "Loading Fantrax player data; Yahoo values are shown until it is ready."
    : null;

  const effectivePickTrades = useMemo(() => fantraxLiveActive
    ? []
    : displayedDraftMode === "yahoo"
      ? yahooDraftPickTrades(yahooDraftSync.draftState, { ...draftSettings, trades: pickTrades })
      : pickTrades, [fantraxLiveActive, displayedDraftMode, yahooDraftSync.draftState, draftSettings, pickTrades]);

  const yahooReconciliation = useMemo(
    () => reconcileYahooDraftState(yahooDraftSync.draftState, allPlayers, {
      draftOrder: draftSettings.draftOrder,
      draftOrderMode: draftSettings.draftOrderMode,
      reversedRounds: draftSettings.reversedRounds,
      keepers,
      trades: pickTrades,
    }),
    [allPlayers, yahooDraftSync.draftState, draftSettings.draftOrder, draftSettings.draftOrderMode, draftSettings.reversedRounds, keepers, pickTrades],
  );
  const espnReconciliation = useMemo(
    () => reconcileEspnDraftState(espnDraftSync.draftState, allPlayers),
    [allPlayers, espnDraftSync.draftState],
  );
  const fantraxReconciliation = useMemo(
    () => reconcileFantraxDraftState(fantraxDraftSync.draftState, allPlayers, draftSettings.draftOrder),
    [allPlayers, draftSettings.draftOrder, fantraxDraftSync.draftState],
  );
  const fantraxPickOwners = useMemo(() => {
    const state = fantraxDraftSync.draftState;
    if (!state || !fantraxReconciliation.safe || !["active", "complete"].includes(state.session.status)) return undefined;
    const localByFantraxTeam = new Map(state.draftOrder.map((id, index) => [id, draftSettings.draftOrder[index]]));
    return Object.fromEntries(state.slots.flatMap((slot) => {
      const owner = localByFantraxTeam.get(slot.teamId);
      return owner ? [[slot.pickNumber, owner]] : [];
    }));
  }, [draftSettings.draftOrder, fantraxDraftSync.draftState, fantraxReconciliation.safe]);

  useEffect(() => {
    const state = fantraxDraftSync.draftState;
    if (!state || !fantraxDraftSync.eligible || !["active", "complete"].includes(state.session.status) || !fantraxReconciliation.safe) return;
    setManualDraftedPlayers((previous) => {
      const next = fantraxReconciliation.draftedPlayers;
      return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
    });
    setCurrentPick(fantraxReconciliation.currentPick);
    setDraftHistory([]);
  }, [fantraxDraftSync.draftState, fantraxDraftSync.eligible, fantraxReconciliation]);

  useEffect(() => {
    const state = espnDraftSync.draftState;
    if (!state) return;
    const configuration = espnDraftDashboardConfiguration(state);
    if (!configuration.draftOrder.length) return;
    const configurationKey = `${state.session.id}:${state.league.settings.sourceHash}`;
    if (espnAppliedConfigurationRef.current !== configurationKey) {
      espnAppliedConfigurationRef.current = configurationKey;
      setDraftSettings((previous) => ({
        ...previous,
        teamCount: configuration.teamCount,
        draftOrder: configuration.draftOrder,
        rosterConfig: {
          C: 0,
          LW: 0,
          RW: 0,
          D: 0,
          G: 0,
          bench: 0,
          utility: 0,
          ...configuration.rosterConfig,
        },
        leagueType: configuration.leagueType,
        scoringCategories: configuration.scoringCategories,
        categoryWeights: configuration.categoryWeights,
        draftOrderMode: configuration.isSnakeDraft ? "snake" : "standard",
        reversedRounds: [],
      }));
      setGoaliePointValues(configuration.goalieScoringCategories);
      setCustomTeamNames(configuration.customTeamNames);
      setMyTeamId(configuration.myTeamId);
      const importedForwardGrouping = forwardGroupingForRoster(
        configuration.rosterConfig,
      );
      if (importedForwardGrouping) setForwardGrouping(importedForwardGrouping);
      setPreserveExactCategoryWeights(configuration.leagueType === "categories");
      setFantraxLeagueOverride(null);
      setEspnLeagueOverride({
        provider: "espn",
        namespace: `espn:${state.league.id}`,
        connectedAccountId: state.league.connectedAccountId,
        externalLeagueId: state.league.id,
        externalTeamId: state.session.externalTeamId,
        settingsHash: state.league.settings.sourceHash,
      });
    }
    setManualDraftedPlayers((previous) => {
      const next = espnReconciliation.draftedPlayers;
      const unchanged =
        previous.length === next.length &&
        previous.every((pick, index) => {
          const candidate = next[index];
          return (
            candidate != null &&
            pick.pickNumber === candidate.pickNumber &&
            pick.playerId === candidate.playerId &&
            pick.teamId === candidate.teamId &&
            pick.espnMappingStatus === candidate.espnMappingStatus
          );
        });
      return unchanged ? previous : next;
    });
    setCurrentPick((previous) =>
      previous === espnReconciliation.currentPick
        ? previous
        : espnReconciliation.currentPick,
    );
    setDraftHistory([]);
    setPickTrades((previous) => (previous.length ? [] : previous));
    setKeepers((previous) => (previous.length ? [] : previous));
  }, [espnDraftSync.draftState, espnReconciliation]);
  const currentTurn = useMemo(() => {
    if (fantraxLiveActive) {
      const teamId = fantraxReconciliation.nextTeamId ?? "";
      return {
        ...manualCurrentTurn,
        round: fantraxReconciliation.nextRound ?? manualCurrentTurn.round,
        pickInRound: fantraxReconciliation.nextPickInRound ?? manualCurrentTurn.pickInRound,
        teamId,
        isMyTurn: teamId === myTeamId,
      };
    }
    if (displayedDraftMode === "manual") return manualCurrentTurn;
    const expected = yahooReconciliation.expectedNext;
    const teamId = expected.yahooTeamKey || manualCurrentTurn.teamId;
    return {
      round: expected.roundNumber,
      pickInRound: expected.pickInRound,
      teamId,
      isMyTurn: teamId === myTeamId,
    };
  }, [displayedDraftMode, fantraxLiveActive, fantraxReconciliation.nextPickInRound, fantraxReconciliation.nextRound, fantraxReconciliation.nextTeamId, manualCurrentTurn, myTeamId, yahooReconciliation.expectedNext]);
  const yahooDraftedPlayers = yahooReconciliation.draftedPlayers;
  const activeKeepers = useMemo(() => fantraxLiveActive
    ? []
    : displayedDraftMode === "yahoo"
      ? yahooCompatibleKeepers(yahooDraftKeepers(yahooDraftSync.draftState, allPlayers, keepers).keepers, yahooDraftedPlayers)
      : keepers,
  [fantraxLiveActive, displayedDraftMode, keepers, yahooDraftedPlayers, yahooDraftSync.draftState, allPlayers]);
  const draftedPlayers: DraftedPlayer[] = selectDraftedPlayersForMode(
    displayedDraftMode,
    manualDraftedPlayers,
    yahooDraftedPlayers,
  );
  // For showing rosters only. Lists of players to draft are always made from allPlayers.
  const rosterPlayers = useMemo(() => [...allPlayers, ...draftedPlayersWithoutProjection(allPlayers, draftedPlayers)], [allPlayers, draftedPlayers]);
  const draftPlayerNames = useMemo(() => {
    const names = new Map(allPlayers.map(player => [String(player.playerId), player.fullName]));
    for (const pick of draftedPlayers) {
      const name = pick.fantraxDisplayName || pick.espnDisplayName || pick.yahooDisplayName;
      if (name && !names.has(pick.playerId)) names.set(pick.playerId, name);
    }
    return names;
  }, [allPlayers, draftedPlayers]);
  const noPickKeeperAssignments = useMemo<RosterAssignment[]>(
    () =>
      activeKeepers
        .filter((keeper) => !keeperUsesPick(keeper) && !draftedPlayers.some((pick) => pick.playerId === keeper.playerId))
        .map((keeper) => ({
          playerId: keeper.playerId,
          teamId: keeper.teamId,
          isKeeper: true,
          keeperCost: "none" as const,
        })),
    [activeKeepers, draftedPlayers],
  );
  const rosterAssignments = useMemo<RosterAssignment[]>(
    () => [...draftedPlayers, ...noPickKeeperAssignments],
    [draftedPlayers, noPickKeeperAssignments],
  );
  const keeperPlayerIds = useMemo(
    () => new Set(rosterAssignments.filter((assignment) => assignment.isKeeper).map((assignment) => assignment.playerId)),
    [rosterAssignments],
  );
  const unavailablePlayerIds = useMemo(
    () => new Set([...rosterAssignments.map((assignment) => assignment.playerId), ...listedPlayersNamedByUnlinkedPicks(allPlayers, draftedPlayers)]),
    [allPlayers, draftedPlayers, rosterAssignments],
  );
  const teamRosterCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const assignment of rosterAssignments) {
      counts[assignment.teamId] = (counts[assignment.teamId] ?? 0) + 1;
    }
    return counts;
  }, [rosterAssignments]);
  const hasOrdinaryManualPick = manualDraftedPlayers.some(
    (player) => !player.isKeeper,
  );
  const hasNonFantraxDraftWork = manualDraftedPlayers.some((player) => player.source !== "fantrax");

  const personalRankByPlayerId = useMemo(() => {
    const rankByNhlPlayerId = new Map<number, number>();
    const rankByYahooPlayerId = new Map<number, number>();
    for (const entry of draftRanking.entries.data?.entries || []) {
      if (entry.nhlPlayerId != null) {
        rankByNhlPlayerId.set(Number(entry.nhlPlayerId), entry.rank);
      }
      if (entry.yahooPlayerId != null) {
        rankByYahooPlayerId.set(Number(entry.yahooPlayerId), entry.rank);
      }
    }
    const next: Record<string, number> = {};
    for (const player of allPlayers) {
      const byNhl = rankByNhlPlayerId.get(Number(player.playerId));
      const byYahoo =
        player.yahooPlayerId != null
          ? rankByYahooPlayerId.get(Number(player.yahooPlayerId))
          : undefined;
      const rank = byNhl ?? byYahoo;
      if (rank != null) next[String(player.playerId)] = rank;
    }
    return next;
  }, [allPlayers, draftRanking.entries.data?.entries]);

  useEffect(() => {
    if (displayedDraftMode === "yahoo") {
      setCurrentPick(yahooReconciliation.currentPick);
    }
  }, [displayedDraftMode, yahooReconciliation.currentPick]);

  useEffect(() => {
    if (!fantraxLiveActive || draftMode !== "yahoo") return;
    setDraftMode("manual");
    clearYahooSession();
  }, [clearYahooSession, draftMode, fantraxLiveActive]);

  useEffect(() => {
    const saved = restoredYahooPersistenceRef.current;
    if (!saved?.sessionId || !yahooFeatureEnabled) return;
    if (yahooSessionId === saved.sessionId) {
      restoredYahooPersistenceRef.current = null;
      return;
    }
    resumeYahooSession(saved.sessionId, saved.externalLeagueId);
    // Avoid scheduling a second resume while the first session GET is pending.
    restoredYahooPersistenceRef.current = null;
  }, [
    resumeYahooSession,
    yahooFeatureEnabled,
    yahooSessionId,
  ]);

  useEffect(() => {
    if (
      !yahooFeatureEnabled &&
      draftMode === "yahoo" &&
      yahooRequestState !== "idle" &&
      yahooRequestState !== "loading"
    ) {
      setDraftMode("manual");
      setCurrentPick(
        getNextOpenPick(1, Number.MAX_SAFE_INTEGER, manualDraftedPlayers),
      );
      clearYahooSession();
    }
  }, [
    draftMode,
    manualDraftedPlayers,
    clearYahooSession,
    yahooFeatureEnabled,
    yahooRequestState,
  ]);

  useEffect(() => {
    if (draftMode !== "yahoo" || !yahooTerminalSessionMissing) return;
    setDraftMode("manual");
    setCurrentPick(
      getNextOpenPick(1, Number.MAX_SAFE_INTEGER, manualDraftedPlayers),
    );
  }, [
    draftMode,
    manualDraftedPlayers,
    yahooTerminalSessionMissing,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (draftMode === "yahoo" && !yahooSessionId) return;
    saveYahooDraftPersistence({ ...tabStore, setItem: (key, value) => remember(key, value, tabStore) }, {
      mode: yahooFeatureEnabled ? draftMode : "manual",
      sessionId: yahooFeatureEnabled ? yahooSessionId : null,
      externalLeagueId: yahooFeatureEnabled
        ? yahooSelectedLeagueId || null
        : null,
    });
  }, [remember, tabStore,
    draftMode,
    yahooFeatureEnabled,
    yahooSelectedLeagueId,
    yahooSessionId,
  ]);

  // Yahoo team keys are the identity used by every pick. Synchronize these
  // structural fields as soon as Yahoo becomes authoritative; roster/scoring
  // remain an explicit Apply action below.
  useEffect(() => {
    if (displayedDraftMode !== "yahoo" || !yahooDraftSync.draftState) return;
    const configuration = deriveYahooDraftDashboardConfiguration(
      yahooDraftSync.draftState,
    );
    if (!configuration.draftOrder.length) return;
    const setupTeamIds = [...keepers.map((keeper) => keeper.teamId), ...pickTrades.flatMap((trade) => [trade.originalTeamId, trade.currentTeamId])];
    if (setupTeamIds.some((teamId) => !configuration.draftOrder.includes(teamId))) {
      setDraftMode("manual");
      setSettingsSaveError("Your keeper/trade setup uses different team identities than this Yahoo league. It has been preserved. Export a bookmark and check that you selected the same league before resuming sync.");
      return;
    }
    setDraftSettings((previous) => {
      const configuration = deriveYahooDraftDashboardConfiguration(yahooDraftSync.draftState!, previous);
      const sameDraftOrder =
        previous.draftOrder.length === configuration.draftOrder.length &&
        previous.draftOrder.every(
          (teamKey, index) => teamKey === configuration.draftOrder[index],
        );
      const nextOrderMode = configuration.draftOrderMode || "snake";
      if (
        previous.teamCount === configuration.teamCount &&
        sameDraftOrder &&
        previous.draftOrderMode === nextOrderMode &&
        JSON.stringify(previous.reversedRounds || []) === JSON.stringify(configuration.reversedRounds || [])
      ) {
        return previous;
      }
      return {
        ...previous,
        teamCount: configuration.teamCount,
        draftOrder: configuration.draftOrder,
        draftOrderMode: nextOrderMode,
        reversedRounds: configuration.reversedRounds || [],
      };
    });
    setCustomTeamNames((previous) => {
      const previousKeys = Object.keys(previous);
      const nextKeys = Object.keys(configuration.customTeamNames);
      if (
        previousKeys.length === nextKeys.length &&
        nextKeys.every(
          (teamKey) =>
            previous[teamKey] === configuration.customTeamNames[teamKey],
        )
      ) {
        return previous;
      }
      return configuration.customTeamNames;
    });
    setMyTeamId(
      configuration.myTeamId || configuration.draftOrder[0] || "Team 1",
    );
  }, [displayedDraftMode, yahooDraftSync.draftState, keepers, pickTrades]);

  // Schedule weeks come from the connected league without a separate Apply action.
  // Unknown provider data must never erase an existing manual selection.
  useEffect(() => {
    if (displayedDraftMode !== "yahoo" || !yahooDraftSync.draftState) return;
    const { playoffWeeks } = deriveYahooDraftDashboardConfiguration(yahooDraftSync.draftState);
    if (!playoffWeeks) return;
    setDraftSettings((previous) => applyYahooPlayoffSchedule(previous, playoffWeeks));
  }, [displayedDraftMode, yahooDraftSync.draftState]);

  const yahooSettingsConfiguration = useMemo(() => yahooDraftSync.draftState
    ? deriveYahooDraftDashboardConfiguration(yahooDraftSync.draftState, draftSettings)
    : null, [draftSettings, yahooDraftSync.draftState]);

  const applyYahooSettings = useCallback(() => {
    if (!yahooDraftSync.draftState || !yahooSettingsConfiguration) return;
    const configuration = yahooSettingsConfiguration;
    const scoringIncomplete = yahooSettingsRequireScoringConfirmation(
      yahooDraftSync.draftState,
    );
    const draftOrderInferred = yahooSettingsRequireDraftOrderConfirmation(
      yahooDraftSync.draftState,
    );
    const generalConfirmation = yahooSettingsRequireGeneralConfirmation(
      yahooDraftSync.draftState,
    );
    const settingsWarnings = yahooSettingsWarnings(yahooDraftSync.draftState);
    if (
      (scoringIncomplete || draftOrderInferred || generalConfirmation) &&
      typeof window !== "undefined" &&
      !window.confirm(
        [
          scoringIncomplete
            ? "Yahoo scoring is incomplete or includes unsupported stats; rankings will use only the supported Yahoo stats that were mapped."
            : "",
          draftOrderInferred
            ? "Yahoo's draft-order data is incomplete. Compare the team order and draft format with your Yahoo draft room. Your configured order and format are preserved where Yahoo has not supplied them."
            : "",
          settingsWarnings.length
            ? `Yahoo also reported: ${settingsWarnings.join(" ")}`
            : "",
          "Apply these Yahoo league settings?",
        ]
          .filter(Boolean)
          .join(" "),
      )
    ) {
      return;
    }
    const nextDraftSettings = buildAppliedYahooDraftSettings(
      draftSettings,
      configuration,
    );
    setDraftSettings(nextDraftSettings);
    if (configuration.goalieScoringCategories) {
      setGoaliePointValues(configuration.goalieScoringCategories);
    }
    setCustomTeamNames(configuration.customTeamNames);
    if (configuration.myTeamId) setMyTeamId(configuration.myTeamId);
    saveSnapshot(nextDraftSettings, configuration.goalieScoringCategories);
  }, [draftSettings, saveSnapshot, yahooDraftSync.draftState, yahooSettingsConfiguration]);

  useEffect(() => {
    if (skaterData.isLoading || goalieData.isLoading || !allPlayers.length)
      return;
    const ranks = rankProjectionPlayers(allPlayers);
    const previous = previousSourceRanksRef.current;
    const completedSignature = latestSourceControlSignatureRef.current;
    if (previous && previous.signature !== completedSignature) {
      setSourceRankImpacts(calculateSourceRankImpacts(previous.ranks, ranks));
    }
    previousSourceRanksRef.current = { signature: completedSignature, ranks };
  }, [allPlayers, goalieData.isLoading, skaterData.isLoading]);

  // NEW: derive available stat keys (skater vs goalie) from projections + custom CSV
  const { availableSkaterStatKeys, availableGoalieStatKeys } = useMemo(() => {
    const skaterKeys = new Set<string>();
    const goalieKeys = new Set<string>();
    allPlayers.forEach((p) => {
      const pos = (p.displayPosition || "").toUpperCase();
      const isGoalie = pos
        .split(",")
        .map((s) => s.trim())
        .includes("G");
      const target = isGoalie ? goalieKeys : skaterKeys;
      Object.keys(p.combinedStats || {}).forEach((k) => target.add(k));
    });
    return {
      availableSkaterStatKeys: Array.from(skaterKeys).sort(),
      availableGoalieStatKeys: Array.from(goalieKeys).sort(),
    };
  }, [allPlayers]);

  const availablePlayers = useMemo(() => {
    return allPlayers.filter(
      (player) => !unavailablePlayerIds.has(String(player.playerId)),
    );
  }, [allPlayers, unavailablePlayerIds]);
  const tableAvailablePlayers = useMemo(() => tableAllPlayers.filter(
    (player) => !unavailablePlayerIds.has(String(player.playerId)),
  ), [tableAllPlayers, unavailablePlayerIds]);

  React.useEffect(() => {
    const handler = (e: any) => {
      if (e?.detail && typeof e.detail.value === "boolean") {
        setProrate84(e.detail.value);
      } else {
        // fallback read
        setProrate84(
          deviceStore.getItem("projections.prorate84") === "true",
        );
      }
    };
    window.addEventListener("projections:prorate84", handler as any);
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === draftKey(owner, "projections.prorate84")) {
        setProrate84(ev.newValue === "true");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("projections:prorate84", handler as any);
      window.removeEventListener("storage", onStorage);
    };
  }, [deviceStore, owner]);

  // Build TeamRosterSelect options from current draft order and custom names
  const teamOptions = useMemo(
    () =>
      draftSettings.draftOrder.map((id) => ({
        id,
        label: customTeamNames[id] || id,
      })),
    [draftSettings.draftOrder, customTeamNames],
  );

  // Expected position runs use this strictly future selection distance.
  const picksUntilNext = useMemo(() => {
    const teamCount = draftSettings.teamCount;
    if (!draftSettings.draftOrder.includes(myTeamId) || teamCount <= 0) {
      return teamCount;
    }
    const rosterCapacity = rosterRoundCount(draftSettings.rosterConfig);
    return findPicksUntilTeamTurn({
      currentPick,
      teamId: myTeamId,
      draftOrder: draftSettings.draftOrder,
      orderPattern: draftOrderPattern,
      trades: effectivePickTrades,
      keepers: activeKeepers,
      completedPickNumbers: draftedPlayers.map((player) => player.pickNumber),
      teamRosterCounts,
      rosterCapacity,
      maxPickNumber: teamCount * rosterCapacity,
    }) ?? teamCount;
  }, [
    draftSettings.teamCount,
    draftSettings.draftOrder,
    draftSettings.rosterConfig,
    myTeamId,
    draftOrderPattern,
    currentPick,
    draftedPlayers,
    effectivePickTrades,
    activeKeepers,
    teamRosterCounts,
  ]);

  const teamRosterAllocations = useMemo(() => Object.fromEntries(
    [...new Set([...draftSettings.draftOrder, myTeamId])].map((teamId) => [
      teamId,
      allocateGroupedRosterSlots({
        players: rosterAssignments
          .filter((assignment) => assignment.teamId === teamId)
          .map((assignment) => {
            const player = rosterPlayers.find(
              (candidate) => String(candidate.playerId) === assignment.playerId,
            );
            return {
              id: assignment.playerId,
              eligibility: normalizePlayerEligibility(
                player?.displayPosition,
                player?.eligiblePositions,
              ),
            };
          }),
        rosterConfig: draftSettings.rosterConfig,
        grouping: forwardGrouping,
        overrides: positionOverrides,
      }),
    ]),
  ), [
    rosterPlayers,
    draftSettings.draftOrder,
    draftSettings.rosterConfig,
    rosterAssignments,
    forwardGrouping,
    myTeamId,
    positionOverrides,
  ]);
  const myFilledSlotsForVorp = teamRosterAllocations[myTeamId].counts;

  const updateAvailabilitySpread = useCallback((value: number) => {
    const normalized = normalizeAvailabilitySpread(value);
    setAvailabilitySpread(normalized);
    persistAnalysisPreference("riskSd", normalized);
  }, [persistAnalysisPreference]);
  const tierAnalysis = useMemo(() => {
    if (!canUseProRecommendations) return { positions: [], error: null };
    try {
      return { positions: buildDashboardTiers({
        players: tableAllPlayers, draftSettings,
        leagueType: draftSettings.leagueType || "points", categoryWeights: effectiveCategoryWeights,
        forwardGrouping, prorate84, fantasyPointSettings: effectiveSkaterPointValues, goaliePointValues: effectiveGoaliePointValues,
        positionWeightMultipliers,
      }), error: null };
    } catch {
      return { positions: [], error: "Tier analysis is unavailable. Ordinary Picks remain available." };
    }
  }, [canUseProRecommendations, tableAllPlayers, draftSettings, effectiveCategoryWeights, effectiveSkaterPointValues, effectiveGoaliePointValues, forwardGrouping, prorate84, positionWeightMultipliers]);

  // NEW: VORP metrics computed on full player pool (not just available)
  const {
    playerMetrics: vorpMetrics,
    replacementByPos,
    referenceLabel,
    expectedTakenByPos,
    expectedN,
  } = useVORPCalculations({
    players: allPlayers,
    availablePlayers,
    draftSettings,
    picksUntilNext,
    leagueType: draftSettings.leagueType || "points",
    baselineMode,
    categoryWeights: effectiveCategoryWeights,
    forwardGrouping,
    myFilledSlots: myFilledSlotsForVorp,
    personalizeReplacement: false,
    positionWeightMultipliers,
    prorate84,
    fantasyPointSettings: effectiveSkaterPointValues,
  });

  const { playerMetrics: personalizedVorpMetrics } = useVORPCalculations({
    players: allPlayers,
    availablePlayers,
    draftSettings,
    picksUntilNext,
    leagueType: draftSettings.leagueType || "points",
    baselineMode,
    categoryWeights: effectiveCategoryWeights,
    forwardGrouping,
    myFilledSlots: myFilledSlotsForVorp,
    personalizeReplacement: draftProEligible && personalizeReplacement,
    positionWeightMultipliers,
    prorate84,
    fantasyPointSettings: effectiveSkaterPointValues,
  });

  const scheduleSettings = useMemo(() => normalizeScheduleSettings(draftSettings), [draftSettings]);
  const draftSchedule = useDraftSchedule(allPlayers, scheduleSettings.playoffWeeks, scheduleSettings.scheduleScope);
  const rosterScheduleOptimizer = useRosterScheduleOptimizer({
    gameKey: "477",
    endWeek: 27,
    players: allPlayers,
    rosterAssignments,
    myTeamId,
    rosterConfig: draftSettings.rosterConfig,
    vorpMetrics,
    calculateCandidates: false,
  });
  const dustRoster = useMemo(
    () => rosterAssignments
      .filter((assignment) => assignment.teamId === myTeamId)
      .map((assignment) => {
        const player = rosterPlayers.find((candidate) => String(candidate.playerId) === assignment.playerId);
        const positions = groupPlayerEligibility(
          normalizePlayerEligibility(player?.displayPosition, player?.eligiblePositions),
          forwardGrouping,
        );
        const override = positionOverrides[assignment.playerId]?.toUpperCase();
        return {
          playerId: assignment.playerId,
          playerName: player?.fullName,
          position: override && positions.includes(override) ? override : positions[0] ?? "Unassigned",
        };
      }),
    [rosterPlayers, forwardGrouping, myTeamId, positionOverrides, rosterAssignments],
  );

  const effectiveRosterConfig = useMemo(
    () => getEffectiveRosterConfig(draftSettings.rosterConfig, forwardGrouping),
    [draftSettings.rosterConfig, forwardGrouping],
  );

  const canUseProDust = Boolean(draftProAccess?.capabilities.includes("dust"));
  const [dustSort, setDustSort] = useState<"ordinary" | "schedule_fit">("ordinary");
  const [dustLineupMode, setDustLineupMode] = useState<"daily" | "weekly">("daily");
  const dustInput = useMemo(() => buildDraftProDustRequest({
    season: currentSeasonId == null ? null : String(currentSeasonId),
    lineupMode: dustLineupMode,
    sort: dustSort,
    inputOrigin: customCsvList.length ? "private_import" : "draft",
    allPlayers,
    availablePlayers,
    rosterAssignments,
    myTeamId,
    forwardGrouping,
    vorpMetrics,
    rosterSlots: effectiveRosterConfig,
  }), [allPlayers, availablePlayers, currentSeasonId, customCsvList.length, dustLineupMode, dustSort, effectiveRosterConfig, forwardGrouping, myTeamId, rosterAssignments, vorpMetrics]);
  const dustCandidateScopeLimited = availablePlayers.length > 500;
  const dustRequestAllowed = Boolean(dustInput && !customCsvList.length);
  const draftProDust = useDraftProDust(dustInput, canUseProDust && dustRequestAllowed);
  const draftProDustInsights = useMemo(() => new Map(
    draftProDust.result?.insights.map((insight) => [insight.playerId, {
      marginalDustGames: insight.marginalBenchGames,
      candidateScheduledGames: insight.candidateScheduledGames,
      activeGamesAdded: insight.activeGamesAdded,
      dustRate: insight.dustRate,
      risk: insight.risk,
      alternative: insight.alternatives[0] ? {
        playerId: insight.alternatives[0].playerId,
        playerName: insight.alternatives[0].playerName ?? insight.alternatives[0].playerId,
        dustReduction: insight.alternatives[0].dustReduction,
        valueDifference: insight.alternatives[0].valueDifference,
      } : undefined,
    }]) ?? [],
  ), [draftProDust.result]);

  const activeScoringCategories = useMemo(() =>
    draftSettings.leagueType === "categories"
      ? draftSettings.categoryWeights || {}
      : { ...draftSettings.scoringCategories, ...goaliePointValues },
    [draftSettings.leagueType, draftSettings.categoryWeights, draftSettings.scoringCategories, goaliePointValues],
  );

  // Team stats calculations
  const roundRankHistory = useMemo(() => buildRoundRankHistory({
    teamIds: draftSettings.draftOrder,
    picks: draftedPlayers,
    keepers: activeKeepers,
    trades: effectivePickTrades,
    pattern: draftOrderPattern,
    rosterCapacity: rosterRoundCount(draftSettings.rosterConfig),
    currentPick,
    leagueType: draftSettings.leagueType || "points",
    values: new Map(allPlayers.flatMap((player) => {
      const value = draftSettings.leagueType === "categories"
        ? vorpMetrics.get(String(player.playerId))?.value : player.fantasyPoints.projected;
      return typeof value === "number" && Number.isFinite(value) ? [[String(player.playerId), value] as const] : [];
    })),
  }), [draftSettings.draftOrder, draftSettings.rosterConfig, draftSettings.leagueType, draftedPlayers, activeKeepers, effectivePickTrades, draftOrderPattern, currentPick, allPlayers, vorpMetrics]);

  // Until every switched-on source has loaded, a player who isn't listed may still have a projection.
  // The same holds while the person's own projections can't be read or came back without their rows.
  const projectionsComplete = allPlayers.length > 0 && !seasonLoading &&
    recoveryFailure?.source !== "csv" && customCsvList.every((entry) => entry.rows?.length) &&
    [skaterData, goalieData].every((data) => !data.isLoading && !data.error && !data.sourceWarnings?.length);
  const teamStats = useMemo((): TeamDraftStats[] => {
    const stats = draftSettings.draftOrder.map((teamId): TeamDraftStats => {
      const teamPlayers = rosterAssignments.filter((p) => p.teamId === teamId);

      // Projected points of known projections; unknowns are counted, never 0.
      let unknownProjectionCount = 0;
      const projectedPoints = teamPlayers.reduce((total, draftedPlayer) => {
        const player = allPlayers.find(
          (p) => String(p.playerId) === draftedPlayer.playerId,
        );
        const projected = player?.fantasyPoints.projected;
        if (typeof projected !== "number" || !Number.isFinite(projected)) {
          unknownProjectionCount += 1;
          return total;
        }
        return total + projected;
      }, 0);

      // Group players by position for roster slots with UTIL separate and BENCH rules
      const rosterSlots: { [position: string]: RosterAssignment[] } = {};
      Object.keys(effectiveRosterConfig).forEach((pos) => {
        if (pos !== "bench") {
          rosterSlots[pos.toUpperCase()] = [];
        }
      });

      const allocation = teamRosterAllocations[teamId];
      teamPlayers.forEach((draftedPlayer) => {
        const position = allocation.assignments[draftedPlayer.playerId] ?? "BENCH";
        (rosterSlots[position] ||= []).push(draftedPlayer);
      });

      const bench = rosterSlots["BENCH"] || [];
      delete rosterSlots["BENCH"]; // keep bench separate from rosterSlots

      // Sum of known player VORP (frozen reference); unknowns are counted.
      let unknownVorpCount = 0;
      const teamVorp = teamPlayers.reduce((sum, p) => {
        const vorp = vorpMetrics.get(p.playerId)?.vorp;
        if (typeof vorp !== "number" || !Number.isFinite(vorp)) {
          unknownVorpCount += 1;
          return sum;
        }
        return sum + vorp;
      }, 0);

      const listed = (pick: RosterAssignment) => allPlayers.find((player) => String(player.playerId) === pick.playerId);
      const unlisted = (pick: RosterAssignment) => rosterPlayers.find((player) => String(player.playerId) === pick.playerId)
        ?? { fullName: "pickNumber" in pick ? `Pick ${pick.pickNumber}` : `Player #${pick.playerId}` };
      const totalsOf = (drafted: RosterAssignment[]) => aggregateTeamCategoryTotals(
        drafted.flatMap((pick) => listed(pick) ?? []),
        Object.keys(activeScoringCategories),
        drafted.filter((pick) => !listed(pick)).map(unlisted),
      );
      const withoutProjection = projectionsComplete ? teamPlayers.filter((pick) => !listed(pick)).map((pick) => unlisted(pick).fullName) : [];
      const categoryAggregates = totalsOf(teamPlayers);
      const categoryTotals = Object.fromEntries(Object.entries(categoryAggregates).map(([key, aggregate]) => [key, aggregate.value]));
      const categoryAggregateQuality = Object.fromEntries(Object.entries(categoryAggregates).map(([key, aggregate]) => [key, aggregate.quality]));
      const starterAssignments = teamPlayers.filter(
        (drafted) => (allocation.assignments[drafted.playerId] ?? "BENCH") !== "BENCH",
      );
      const starterAggregates = Object.entries(totalsOf(starterAssignments));
      const starterCategoryTotals = Object.fromEntries(starterAggregates.map(([key, aggregate]) => [key, aggregate.value]));
      // A category that counts 0 decides nothing, so nobody is missing from it.
      const starterMissing = Object.fromEntries(starterAggregates.flatMap(([key, { missing, quality }]) =>
        missing && activeScoringCategories[key] ? [[key, { players: missing, known: quality === "partial" }]] : []));

      return {
        teamId,
        teamName: customTeamNames[teamId] || teamId,
        owner: teamId,
        projectedPoints,
        unknownProjectionCount,
        categoryTotals,
        categoryAggregateQuality,
        withoutProjection,
        missingStarter: starterAssignments.some((pick) => !listed(pick)),
        starterMissing,
        starterCategoryTotals,
        rosterSlots,
        bench,
        teamVorp,
        unknownVorpCount,
      };
    });
    if ((draftSettings.leagueType || "points") !== "categories") return stats;
    const standings = projectCategoryStandings(
      stats.map((team) => ({ teamId: team.teamId, starterTotals: team.starterCategoryTotals ?? {} })),
      activeScoringCategories,
    );
    const pointsById = new Map(standings.standings.map((team) => [team.teamId, team.points]));
    return stats.map((team) => ({ ...team, categoryStandingsPoints: pointsById.get(team.teamId) ?? null }));
  }, [
    draftSettings,
    rosterAssignments,
    allPlayers,
    rosterPlayers,
    customTeamNames,
    vorpMetrics,
    effectiveRosterConfig,
    teamRosterAllocations,
    activeScoringCategories,
    projectionsComplete,
  ]);

  // NEW: compute my team's positional needs normalized 0..1 (remaining slots / total slots)
  const myTeamStats = React.useMemo(
    () => teamStats.find((t) => t.teamId === myTeamId),
    [teamStats, myTeamId],
  );
  const posNeeds = React.useMemo(() => {
    const res: Record<string, number> = {};
    if (!myTeamStats) return res;
    const rc = effectiveRosterConfig;
    const rs = myTeamStats.rosterSlots || {};
    getRosterPositions(forwardGrouping, effectiveRosterConfig).forEach((pos) => {
      const total = Math.max(1, Number(rc[pos] || 0));
      const filled = (rs[pos]?.length || 0) as number;
      const remaining = Math.max(0, total - filled);
      res[pos] = Math.min(1, remaining / total);
    });
    return res;
  }, [effectiveRosterConfig, forwardGrouping, myTeamStats]);

  const scenarioSchedule = useMemo(() => {
    if (!draftSchedule.selectedWeeks.length) return null;
    const weeks = draftSchedule.selectedWeeks.map((week) => week.week);
    return {
      startWeek: Math.min(...weeks),
      endWeek: Math.max(...weeks),
      lineupMode: dustLineupMode,
      rosterSlots: effectiveRosterConfig,
    };
  }, [draftSchedule.selectedWeeks, dustLineupMode, effectiveRosterConfig]);
  const scenarioAdapter = useMemo(() => adaptScenarioDashboard({
    players: allPlayers,
    availablePlayers,
    rosterAssignments,
    myTeamId,
    candidateIds: scenarioWorkspace.candidateIds,
    vorpMetrics,
    leagueType: draftSettings.leagueType || "points",
    scoring: { ...draftSettings.scoringCategories, ...goaliePointValues },
    categoryWeights: draftSettings.categoryWeights,
    positionNeeds: posNeeds,
    season: currentSeasonId == null ? null : String(currentSeasonId),
    schedule: scenarioSchedule,
    sourceControls,
    goalieSourceControls,
    customCsvList,
    savedImportContext: scenarioSavedImportContext,
  }), [allPlayers, availablePlayers, currentSeasonId, customCsvList, draftSettings.categoryWeights, draftSettings.leagueType, draftSettings.scoringCategories, goaliePointValues, goalieSourceControls, myTeamId, posNeeds, rosterAssignments, scenarioWorkspace.candidateIds, scenarioSavedImportContext, scenarioSchedule, sourceControls, vorpMetrics]);
  const openRosterImpact = useCallback((candidateIds: readonly string[] = []) => {
    setScenarioWorkspace((current) => showScenarioWorkspace(current, candidateIds));
    setSettingsSection("roster-impact");
    setSettingsOpen(true);
  }, []);
  const currentReportComplete = useMemo(() => {
    const expectedPicks = draftSettings.teamCount * rosterRoundCount(draftSettings.rosterConfig);
    return new Set([...draftedPlayers, ...keepers].map((player) => player.playerId)).size >= expectedPicks;
  }, [draftSettings.rosterConfig, draftSettings.teamCount, draftedPlayers, keepers]);
  const currentReportSnapshot = useMemo(() => ({
    ...getSavedBrowserSnapshot(),
    draftedPlayers: draftedPlayers as unknown as BrowserDraftSnapshot["draftedPlayers"],
  }), [draftedPlayers, getSavedBrowserSnapshot]);
  const reportReference = useMemo(() => {
    if (!currentReportComplete) return null;
    const myRosterCount = rosterAssignments.filter((assignment) => assignment.teamId === myTeamId).length;
    const expectedRosterSize = rosterRoundCount(draftSettings.rosterConfig);
    const teamId = draftSettings.draftOrder.find((team) => team !== myTeamId && rosterAssignments.filter((assignment) => assignment.teamId === team).length >= expectedRosterSize && myRosterCount >= expectedRosterSize);
    return teamId ? { teamId, teamName: `${customTeamNames[teamId] || teamId} roster`, complete: true } : null;
  }, [currentReportComplete, customTeamNames, draftSettings.draftOrder, draftSettings.rosterConfig, myTeamId, rosterAssignments]);
  const reportAdapter = useMemo(() => adaptReportDashboard({
    players: allPlayers,
    rosterAssignments,
    myTeamId,
    vorpMetrics,
    leagueType: draftSettings.leagueType || "points",
    scoring: { ...draftSettings.scoringCategories, ...goaliePointValues },
    goaliePointValues,
    categoryWeights: draftSettings.categoryWeights,
    season: currentSeasonId == null ? null : String(currentSeasonId),
    schedule: scenarioSchedule,
    sourceControls,
    goalieSourceControls,
    customCsvList,
    current: openedReportDraft ? null : { snapshot: currentReportSnapshot, complete: currentReportComplete, savedImportContext: scenarioSavedImportContext },
    openedDraft: openedReportDraft,
    reference: reportReference,
  }), [allPlayers, currentReportComplete, currentReportSnapshot, currentSeasonId, customCsvList, draftSettings.categoryWeights, draftSettings.leagueType, draftSettings.scoringCategories, goaliePointValues, goalieSourceControls, myTeamId, openedReportDraft, reportReference, rosterAssignments, scenarioSavedImportContext, scenarioSchedule, sourceControls, vorpMetrics]);

  // Category needs for my team (categories mode): unitless, direction-aware
  // shortfalls against the league's teams (audit W2-5 D5).
  const catNeeds = React.useMemo(() => {
    if ((draftSettings.leagueType || "points") !== "categories")
      return undefined;
    return categoryNeedPressures(
      // Pick advice never leans on a partial total: it stays unknown here.
      teamStats.map((team) => ({ teamId: team.teamId, totals: Object.fromEntries(Object.entries(team.categoryTotals).map(([key, value]) =>
        [key, team.categoryAggregateQuality?.[key] === "partial" ? null : value])) })),
      myTeamId,
      activeScoringCategories,
    );
  }, [teamStats, myTeamId, draftSettings.leagueType, activeScoringCategories]);

  // NEW: roster progress for progress bar (C/LW/RW/D/UTIL/G)
  const rosterProgress = React.useMemo(() => {
    const rc = effectiveRosterConfig;
    const rs = myTeamStats?.rosterSlots || {};
    const items: { pos: string; filled: number; total: number }[] = [];
    const order = [
      ...getRosterPositions(forwardGrouping, effectiveRosterConfig),
      "UTIL",
    ];
    order.forEach((pos) => {
      const total =
        pos === "UTIL"
          ? Number(rc.utility || 0)
          : Number((rc as any)[pos] || 0);
      if (total > 0) {
        const filled =
          pos === "UTIL"
            ? Number(rs["UTILITY"]?.length || 0)
            : Number(rs[pos]?.length || 0);
        items.push({ pos, filled, total });
      }
    });
    return items;
  }, [effectiveRosterConfig, forwardGrouping, myTeamStats]);

  // Calculate total roster size (rounds) and total picks
  const totalRosterSize = useMemo(
    () =>
      Object.values(draftSettings.rosterConfig).reduce((sum, c) => sum + c, 0),
    [draftSettings.rosterConfig],
  );
  const totalPicks = useMemo(
    () => draftSettings.teamCount * totalRosterSize,
    [draftSettings.teamCount, totalRosterSize],
  );
  const myPickWindows = useMemo(() => selectMyPickWindows({
    startPick: currentPick, maxPickNumber: totalPicks, draftOrder: draftSettings.draftOrder,
    orderPattern: draftOrderPattern, trades: effectivePickTrades,
    keepers: activeKeepers, completedPickNumbers: draftedPlayers.map(p => p.pickNumber),
    teamRosterCounts, rosterCapacity: totalRosterSize,
  }, myTeamId), [currentPick, totalPicks, draftSettings.draftOrder, draftOrderPattern, effectivePickTrades, activeKeepers, draftedPlayers, teamRosterCounts, totalRosterSize, myTeamId]);
  const nextManualActionablePick = useMemo(
    () =>
      findNextActionablePick({
        startPick: currentPick,
        maxPickNumber: totalPicks,
        draftOrder: draftSettings.draftOrder,
        orderPattern: draftOrderPattern,
        trades: pickTrades,
        keepers,
        completedPickNumbers: draftedPlayers.map((player) => player.pickNumber),
        teamRosterCounts,
        rosterCapacity: totalRosterSize,
      }),
    [
      currentPick,
      draftOrderPattern,
      draftSettings.draftOrder,
      draftedPlayers,
      keepers,
      pickTrades,
      teamRosterCounts,
      totalPicks,
      totalRosterSize,
    ],
  );
  const draftComplete =
    draftMode === "manual"
      ? nextManualActionablePick > totalPicks
      : draftedPlayers.length >= totalPicks;
  const [scoreboardPaused, setScoreboardPaused] = useState(false);
  const scoreboardSections = useMemo(() => {
    const recentPicks = [...draftedPlayers]
      .filter((pick) => pick.pickNumber < currentPick)
      .sort((a, b) => b.pickNumber - a.pickNumber)
      .slice(0, 5)
      .map((pick) => {
        const player = allPlayers.find((entry) => String(entry.playerId) === pick.playerId);
        const name = player?.fullName || pick.fantraxDisplayName || pick.espnDisplayName || pick.yahooDisplayName || `Player #${pick.playerId}`;
        return `#${pick.pickNumber} ${name} — ${customTeamNames[pick.teamId] || pick.teamId}`;
      });
    return [
      draftComplete ? "Draft complete" : `On the clock: ${customTeamNames[currentTurn.teamId] || currentTurn.teamId}`,
      `Pick ${Math.min(currentPick, totalPicks)} of ${totalPicks}`,
      recentPicks.length ? `Last ${recentPicks.length} picks: ${recentPicks.join(" • ")}` : "Awaiting the first pick",
    ];
  }, [allPlayers, currentPick, currentTurn.teamId, customTeamNames, draftComplete, draftedPlayers, totalPicks]);
  const scoreboardText = scoreboardSections.join("   •   ");
  const startYahooDraftSync = useCallback(async () => {
    if (espnLiveActive || fantraxLiveActive) return;
    const started = await startYahooSession();
    if (!started) return;
    setDraftMode("yahoo");
    setDraftHistory([]);
  }, [espnLiveActive, fantraxLiveActive, startYahooSession]);

  const startEspnDraftSync = useCallback(async () => {
    if (draftMode !== "manual" || fantraxLiveActive) return;
    const started = await espnDraftSync.start();
    if (started) setDraftHistory([]);
  }, [draftMode, espnDraftSync, fantraxLiveActive]);

  const applyFantraxDraftTeams = useCallback((league: FantraxConnectionLeague, state: FantraxDraftState) => {
    const localOrder = resizeDraftOrder(draftSettings.draftOrder, state.draftOrder.length);
    const names = new Map(league.teams.map((team) => [team.externalTeamKey, team.name]));
    const nextNames = Object.fromEntries(state.draftOrder.map((externalId, index) => [
      localOrder[index], names.get(externalId) ?? `Fantrax team ${index + 1}`,
    ]));
    setDraftSettings((previous) => ({ ...previous, teamCount: localOrder.length, draftOrder: localOrder }));
    setCustomTeamNames(nextNames);
    const ownTeam = league.teams.find((team) => team.id === state.session.externalTeamId);
    const ownIndex = state.draftOrder.indexOf(ownTeam?.externalTeamKey ?? "");
    if (ownIndex >= 0) setMyTeamId(localOrder[ownIndex]);
  }, [draftSettings.draftOrder]);

  const startFantraxDraftSync = useCallback(async (league: FantraxConnectionLeague, teamId: string) => {
    if (!manualDraftingEnabled || hasNonFantraxDraftWork || keepers.length || pickTrades.length) return;
    if (!window.confirm("Start Fantrax live sync? Your team count and displayed team names will match Fantrax. Existing league scoring and roster settings will stay in place.")) return;
    const state = await fantraxDraftSync.start(league.id, teamId);
    if (state) {
      applyFantraxDraftTeams(league, state);
      espnDraftSync.clear();
      setDraftHistory([]);
    }
  }, [applyFantraxDraftTeams, espnDraftSync, fantraxDraftSync, hasNonFantraxDraftWork, keepers.length, manualDraftingEnabled, pickTrades.length]);

  const stopFantraxAndContinueManually = useCallback(async () => {
    await fantraxDraftSync.stop();
    setDraftHistory([]);
  }, [fantraxDraftSync]);

  const stopEspnAndContinueManually = useCallback(async () => {
    await espnDraftSync.stop();
    setDraftHistory([]);
  }, [espnDraftSync]);

  const stopYahooAndContinueManually = useCallback(async () => {
    let stoppedState = null;
    try {
      stoppedState = await stopYahooSession();
    } catch {
      // The provider token may already be disconnected or expired. We can
      // still release the local draft lock and continue from the last local
      // Yahoo snapshot.
    }
    const state = stoppedState || yahooDraftSync.draftState;
    if (!state) {
      setDraftMode("manual");
      setCurrentPick(getNextOpenPick(1, Number.MAX_SAFE_INTEGER, manualDraftedPlayers));
      clearYahooSession();
      return;
    }
    const stoppedReconciliation = reconcileYahooDraftState(
      state,
      allPlayers,
      { ...draftSettings, keepers, trades: pickTrades },
    );
    const continuation = continueManuallyFromYahoo(stoppedReconciliation);
    setManualDraftedPlayers(continuation.draftedPlayers);
    setPickTrades(yahooDraftPickTrades(state, { ...draftSettings, trades: pickTrades }));
    setKeepers(yahooCompatibleKeepers(yahooDraftKeepers(state, allPlayers, keepers).keepers, continuation.draftedPlayers));
    setCurrentPick(continuation.currentPick);
    setDraftHistory([]);
    setDraftMode("manual");
    clearYahooSession();
  }, [
    clearYahooSession,
    stopYahooSession,
    allPlayers,
    draftSettings,
    keepers,
    pickTrades,
    manualDraftedPlayers,
    yahooDraftSync.draftState,
  ]);

  // Auto-open summary when draft completes
  useEffect(() => {
    if (draftComplete) setIsSummaryOpen(true);
  }, [draftComplete]);

  const playerEligibility = useMemo(() => new Map(allPlayers.map(player => [String(player.playerId), normalizePlayerEligibility(player.displayPosition, player.eligiblePositions)])), [allPlayers]);
  const unavailableCustomSources = useMemo(() => customCsvList.filter((entry) => !entry.rows?.length), [customCsvList]);
  const settingsValidationInput = useMemo(() => ({ unavailableCustomSources, settings: draftSettings, myTeamId, goalieScoring: goaliePointValues, skaterSources: sourceControls, goalieSources: goalieSourceControls, draftedPlayers, keepers, trades: pickTrades, playerEligibility, forwardGrouping, positionOverrides }), [unavailableCustomSources, draftSettings, myTeamId, goaliePointValues, sourceControls, goalieSourceControls, draftedPlayers, keepers, pickTrades, playerEligibility, forwardGrouping, positionOverrides]);
  const settingsValidation = useMemo(() => validateDraftSettings(settingsValidationInput), [settingsValidationInput]);
  useEffect(() => {
    if (settingsValidation.valid) {
      settingsMismatchNoticeShownRef.current = false;
      return;
    }
    if (!manualDraftingEnabled || !settingsConfigured || settingsMismatchNoticeShownRef.current) return;
    settingsMismatchNoticeShownRef.current = true;
    const issues = settingsValidation.issues
      .map((issue) => issue.message)
      .filter(Boolean)
      .slice(0, 5)
      .join(" ");
    setSettingsSaveError(`Your saved league settings need attention before drafting. ${issues}`);
    setSettingsSection("league");
    setFullSettings(true);
    setSettingsOpen(true);
  }, [manualDraftingEnabled, settingsConfigured, settingsValidation]);
  const tierContextReady = settingsConfigured && settingsValidation.valid && draftSettings.draftOrder.includes(myTeamId);
  const selectionHorizon = useMemo(() => tierContextReady ? findSelectionHorizon({
    currentPick, teamId: myTeamId, onClock: currentTurn.isMyTurn,
    draftOrder: draftSettings.draftOrder, orderPattern: draftOrderPattern,
    trades: effectivePickTrades,
    keepers: activeKeepers,
    completedPickNumbers: draftedPlayers.map(player => player.pickNumber),
    teamRosterCounts, rosterCapacity: rosterRoundCount(draftSettings.rosterConfig),
    maxPickNumber: draftSettings.teamCount * rosterRoundCount(draftSettings.rosterConfig),
  }) : null, [tierContextReady, currentPick, myTeamId, currentTurn.isMyTurn, draftSettings.draftOrder, draftSettings.rosterConfig, draftSettings.teamCount, draftOrderPattern, effectivePickTrades, activeKeepers, draftedPlayers, teamRosterCounts]);

  const closeSettings = () => {
    if (!settingsValidation.valid) return false;
    if (manualDraftingEnabled && !saveSnapshot()) return false;
    setSettingsConfigured(true);
    setSettingsSaveError(null);
    setSettingsOpen(false);
    setFullSettings(false);
    return true;
  };

  const canMakeManualPick = manualDraftingEnabled && settingsConfigured &&
    settingsValidation.valid && recoveryFailure?.source !== "csv" && recoveryFailure?.source !== "legacy";

  // Draft a player - Updated to track history for undo and prevent drafting beyond completion
  const draftPlayer = useCallback(
    (playerId: string) => {
      if (!manualDraftingEnabled) return;
      if (recoveryBlockedRef.current === "csv" || recoveryBlockedRef.current === "legacy" || !settingsConfigured || !settingsValidation.valid) { openSettings("league"); return; }
      // Prevent drafting beyond completion; open summary instead
      if (draftComplete) {
        setIsSummaryOpen(true);
        return;
      }

      const newDraftedPlayer: DraftedPlayer = {
        playerId,
        teamId: currentTurn.teamId,
        pickNumber: currentPick,
        round: currentTurn.round,
        pickInRound: currentTurn.pickInRound,
      };

      // Save current state to history before making changes
      setDraftHistory((prev) => [
        ...prev,
        {
          players: [...draftedPlayers],
          pickNumber: currentPick,
          positionOverrides: { ...positionOverrides },
        },
      ]);

      setManualDraftedPlayers((prev) => [...prev, newDraftedPlayer]);
      setCurrentPick((prev) => prev + 1);
    },
    [
      currentTurn,
      currentPick,
      draftedPlayers,
      draftComplete,
      settingsConfigured,
      settingsValidation.valid,
      openSettings,
      manualDraftingEnabled,
      positionOverrides,
    ],
  );

  // Assign a drafted player to a specific eligible slot (C/LW/RW/FWD/D/G/UTILITY)
  const assignPlayerToSlot = useCallback((playerId: string, pos: string) => {
    if (!manualDraftingEnabled) return;
    setPositionOverrides((prev) => ({
      ...prev,
      [playerId]: pos.toUpperCase(),
    }));
  }, [manualDraftingEnabled]);

  // Skip reserved picks and picks owned by teams whose rosters are full.
  useEffect(() => {
    if (!manualDraftingEnabled) return;
    if (nextManualActionablePick !== currentPick) {
      setCurrentPick(nextManualActionablePick);
    }
  }, [currentPick, manualDraftingEnabled, nextManualActionablePick]);

  // Add undo functionality
  const undoLastPick = useCallback(() => {
    if (!manualDraftingEnabled) return;
    if (draftHistory.length > 0) {
      const lastState = draftHistory[draftHistory.length - 1];
      setManualDraftedPlayers(lastState.players);
      setCurrentPick(lastState.pickNumber);
      setPositionOverrides(lastState.positionOverrides ?? {});
      setDraftHistory((prev) => prev.slice(0, -1));
    }
  }, [draftHistory, manualDraftingEnabled]);

  const replaceDraftPick = useCallback(
    (pickNumber: number, replacementPlayerId: string) => {
      if (!manualDraftingEnabled) {
        return {
          ok: false as const,
          message: "Live sync controls completed picks.",
        };
      }
      const allPlayerIds = new Set(
        allPlayers.map((player) => String(player.playerId)),
      );
      const result = replaceManualDraftPick({
        draftedPlayers: manualDraftedPlayers,
        currentPick,
        targetPickNumber: pickNumber,
        replacementPlayerId,
        selectablePlayerIds: new Set(
          Array.from(allPlayerIds).filter(
            (playerId) => !unavailablePlayerIds.has(playerId),
          ),
        ),
      });
      if (!result.ok) return result;

      setDraftHistory((previous) => [
        ...previous,
        {
          players: [...manualDraftedPlayers],
          pickNumber: currentPick,
          positionOverrides: { ...positionOverrides },
        },
      ]);
      setManualDraftedPlayers(result.players);
      return { ok: true as const, message: "Draft pick replaced." };
    },
    [
      allPlayers,
      currentPick,
      manualDraftedPlayers,
      manualDraftingEnabled,
      unavailablePlayerIds,
      positionOverrides,
    ],
  );

  // Add reset draft functionality
  const resetDraft = useCallback(() => {
    if (!manualDraftingEnabled || (recoveryBlockedRef.current === "csv" || recoveryBlockedRef.current === "legacy")) return;
    setSettingsConfigured(false);
    setSettingsOpen(true);
    setFullSettings(true);
    setSettingsSection("league");
    setManualDraftedPlayers([]);
    setKeepers([]);
    setPickTrades([]);
    setPositionOverrides({});
    setCurrentPick(1);
    setDraftHistory([]);
    if (typeof window !== "undefined") {
      try {
        deviceStore.removeItem("draftDashboard.session.v1");
        tabStore.removeItem("draft.snapshot.v2");
        reportUnsaved(null);
      } catch {}
    }
  }, [deviceStore, reportUnsaved, tabStore, manualDraftingEnabled]);

  const updateDraftSettings = useCallback(
    (newSettings: Partial<DraftSettings>) => {
      if (Object.keys(newSettings).length === 1 && newSettings.positionWeights) {
        if (!draftProEligible) return;
        const next = { ...draftSettings, positionWeights: normalizePositionWeights(newSettings.positionWeights) };
        setDraftSettings(next);
        if (!manualDraftingEnabled) saveSnapshot(next);
        return;
      }
      if (Object.keys(newSettings).length === 1 && newSettings.categoryBoosts) {
        if (!draftProEligible) return;
        const next = { ...draftSettings, categoryBoosts: newSettings.categoryBoosts };
        setDraftSettings(next);
        if (!manualDraftingEnabled) saveSnapshot(next);
        return;
      }
      const keys = Object.keys(newSettings);
      if (keys.length && keys.every((key) => key === "adpSource" || key === "positionSource")) {
        if (!draftProEligible) return;
        const next = { ...draftSettings, ...newSettings };
        setDraftSettings(next);
        if (!manualDraftingEnabled) saveSnapshot(next);
        return;
      }
      if (!manualDraftingEnabled) return;
      const next = { ...draftSettings, ...newSettings };
      const structureChanged = next.teamCount !== draftSettings.teamCount || JSON.stringify(next.draftOrder) !== JSON.stringify(draftSettings.draftOrder) || next.draftOrderMode !== draftSettings.draftOrderMode || JSON.stringify(next.reversedRounds) !== JSON.stringify(draftSettings.reversedRounds);
      if (structureChanged && (draftedPlayers.length || keepers.length || pickTrades.length)) {
        setSettingsSaveError("Team count and draft order are locked while picks, keepers, or trades exist. Current picks are unchanged.");
        return;
      }
      if (newSettings.rosterConfig) {
        const conflict = validateDraftSettings({ ...settingsValidationInput, settings: next }).errors.find(issue => issue.domain === "roster");
        if (conflict) { setSettingsSaveError(conflict.message); return; }
      }
      manualLeagueSettingsDirtyRef.current = true;
      if (newSettings.categoryWeights) setPreserveExactCategoryWeights(true);
      setSettingsSaveError(null);
      setDraftSettings(normalizeDraftSettingsOrder(next, isSnakeDraft));
      if (!next.draftOrder.includes(myTeamId)) setMyTeamId(next.draftOrder[0] || "Team 1");
    },
    [draftProEligible, draftSettings, draftedPlayers.length, keepers.length, pickTrades.length, isSnakeDraft, manualDraftingEnabled, myTeamId, saveSnapshot, settingsValidationInput],
  );
  const resetSettings = () => {
    if (!manualDraftingEnabled) return;
    if (!window.confirm("Reset league, roster, scoring, and projection settings to defaults? Completed picks will be preserved. Incompatible changes will be blocked.")) return;
    const candidate = { ...DEFAULT_DRAFT_SETTINGS, ...(draftedPlayers.length || keepers.length || pickTrades.length ? { teamCount: draftSettings.teamCount, draftOrder: draftSettings.draftOrder, draftOrderMode: draftSettings.draftOrderMode, reversedRounds: draftSettings.reversedRounds, isKeeper: draftSettings.isKeeper } : {}) };
    const validation = validateDraftSettings({ ...settingsValidationInput, settings: candidate, myTeamId: candidate.draftOrder.includes(myTeamId) ? myTeamId : candidate.draftOrder[0], goalieScoring: getDefaultFantasyPointsConfig("goalie"), skaterSources: sourceControlDefaults.skater, goalieSources: sourceControlDefaults.goalie });
    if (!validation.valid) { setSettingsSaveError(validation.errors[0].message); return; }
    updateDraftSettings(candidate);
    setGoaliePointValues(getDefaultFantasyPointsConfig("goalie"));
    setSourceControls(sourceControlDefaults.skater);
    setGoalieSourceControls(sourceControlDefaults.goalie);
  };

  const applyFantraxLeagueSettings = useCallback(
    (
      league: FantraxConnectionLeague,
      _teamId: string | null,
      selection: DraftFantraxSelection,
    ) => {
      if (!manualDraftingEnabled) return;
      const imported = league.settings;
      setDraftSettings((previous) => {
        const teamCount = imported.teamCount ?? previous.teamCount;
        const mappedRoster = Object.keys(imported.rosterConfig).length
          ? {
              C: 0,
              LW: 0,
              RW: 0,
              D: 0,
              G: 0,
              bench: 0,
              utility: 0,
              ...imported.rosterConfig,
            }
          : previous.rosterConfig;
        return {
          ...previous,
          teamCount,
          draftOrder: resizeDraftOrder(previous.draftOrder, teamCount),
          leagueType: imported.leagueType,
          rosterConfig: mappedRoster,
          ...(imported.leagueType === "points"
            ? { scoringCategories: imported.skaterScoringCategories }
            : { categoryWeights: imported.categoryWeights }),
          ...(imported.draftOrderType !== "unknown"
            ? {
                draftOrderMode:
                  imported.draftOrderType === "snake" ? "snake" : "standard",
                reversedRounds: [],
              }
            : {}),
        };
      });
      if (imported.leagueType === "points") {
        setGoaliePointValues(imported.goalieScoringCategories);
      }
      setPreserveExactCategoryWeights(imported.leagueType === "categories");
      const importedForwardGrouping = forwardGroupingForRoster(
        imported.rosterConfig,
      );
      if (importedForwardGrouping) setForwardGrouping(importedForwardGrouping);
      setMyTeamId((current) =>
        resizeDraftOrder(draftSettings.draftOrder, imported.teamCount ?? draftSettings.teamCount).includes(
          current,
        )
          ? current
          : draftSettings.draftOrder[0] || "Team 1",
      );
      setFantraxLeagueOverride(selection);
      setEspnLeagueOverride(null);
      manualLeagueSettingsDirtyRef.current = false;
    },
    [draftSettings.draftOrder, draftSettings.teamCount, manualDraftingEnabled],
  );

  const confirmEspnLeagueSettings = useCallback(
    (league: EspnConnectionLeague, selection: EspnLeagueSelection) => {
      const replacesActiveWork =
        manualLeagueSettingsDirtyRef.current ||
        Boolean(fantraxLeagueOverride) ||
        (espnLeagueOverride != null &&
          espnLeagueOverride.externalLeagueId !== selection.externalLeagueId);
      return (
        !replacesActiveWork ||
        typeof window === "undefined" ||
        window.confirm(
          `Replace the active league settings with ${league.name} (${league.seasonKey})? Drafted players and manual work will remain.`,
        )
      );
    },
    [espnLeagueOverride, fantraxLeagueOverride],
  );

  const applyEspnLeagueSettings = useCallback(
    (
      league: EspnConnectionLeague,
      _teamId: string | null,
      selection: EspnLeagueSelection,
    ) => {
      if (!manualDraftingEnabled) return;
      const imported = league.settings;
      setDraftSettings((previous) => {
        const teamCount = imported.teamCount ?? previous.teamCount;
        const mappedRoster = Object.keys(imported.rosterConfig).length
          ? {
              C: 0,
              LW: 0,
              RW: 0,
              D: 0,
              G: 0,
              bench: 0,
              utility: 0,
              ...imported.rosterConfig,
            }
          : previous.rosterConfig;
        return {
          ...previous,
          teamCount,
          draftOrder: resizeDraftOrder(previous.draftOrder, teamCount),
          leagueType: imported.leagueType,
          rosterConfig: mappedRoster,
          ...(imported.leagueType === "points"
            ? { scoringCategories: imported.skaterScoringCategories }
            : { categoryWeights: imported.categoryWeights }),
          ...(imported.draftOrderType !== "unknown"
            ? {
                draftOrderMode:
                  imported.draftOrderType === "snake" ? "snake" : "standard",
                reversedRounds: [],
              }
            : {}),
        };
      });
      if (imported.leagueType === "points") {
        setGoaliePointValues(imported.goalieScoringCategories);
      }
      setPreserveExactCategoryWeights(imported.leagueType === "categories");
      const importedForwardGrouping = forwardGroupingForRoster(
        imported.rosterConfig,
      );
      if (importedForwardGrouping) setForwardGrouping(importedForwardGrouping);
      setMyTeamId((current) => {
        const order = resizeDraftOrder(
          draftSettings.draftOrder,
          imported.teamCount ?? draftSettings.teamCount,
        );
        return order.includes(current) ? current : order[0] || "Team 1";
      });
      setEspnLeagueOverride(selection);
      setFantraxLeagueOverride(null);
      manualLeagueSettingsDirtyRef.current = false;
    },
    [
      draftSettings.draftOrder,
      draftSettings.teamCount,
      manualDraftingEnabled,
    ],
  );

  // Handlers: traded picks and keepers
  const addTradedPick = useCallback(
    (round: number, pickInRound: number, newOwnerTeamId: string) => {
      if (!manualDraftingEnabled) {
        return { ok: false as const, message: "Yahoo live sync controls pick ownership." };
      }
      const result = upsertPickTrade(
        { round, pickInRound, currentTeamId: newOwnerTeamId },
        {
          draftOrder: draftSettings.draftOrder,
          roundCount: totalRosterSize,
          orderPattern: draftOrderPattern,
          trades: pickTrades,
          keepers,
          draftedPlayers,
        },
      );
      if (!result.ok) {
        return { ok: false as const, message: result.errors.join(" ") };
      }
      setPickTrades(result.trades);
      return {
        ok: true as const,
        message: ["Trade saved.", ...result.warnings].join(" "),
      };
    },
    [
      draftSettings.draftOrder,
      draftedPlayers,
      draftOrderPattern,
      keepers,
      pickTrades,
      totalRosterSize,
      manualDraftingEnabled,
    ],
  );
  const removeTradedPick = useCallback((round: number, pickInRound: number) => {
    if (!manualDraftingEnabled) return;
    const key = `${round}-${pickInRound}`;
    setPickTrades((previous) =>
      previous.filter((trade) => `${trade.round}-${trade.pickInRound}` !== key),
    );
  }, [manualDraftingEnabled]);
  const importTradedPicks = useCallback(
    (input: string) => {
      if (!manualDraftingEnabled) {
        return { ok: false as const, message: "Yahoo live sync controls pick ownership." };
      }
      const parsed = parsePickTradeImport(input);
      if (!parsed.ok) {
        return { ok: false as const, message: parsed.errors.join(" ") };
      }
      const result = validatePickTradeBatch(parsed.candidates, {
        draftOrder: draftSettings.draftOrder,
        roundCount: totalRosterSize,
        orderPattern: draftOrderPattern,
        trades: pickTrades,
        keepers,
        draftedPlayers,
      });
      if (!result.ok) {
        return { ok: false as const, message: result.errors.join("\n") };
      }
      setPickTrades(result.trades);
      return {
        ok: true as const,
        message: [
          `${parsed.candidates.length} trade${parsed.candidates.length === 1 ? "" : "s"} imported.`,
          ...result.warnings,
        ].join("\n"),
      };
    },
    [
      draftSettings.draftOrder,
      draftedPlayers,
      draftOrderPattern,
      keepers,
      pickTrades,
      totalRosterSize,
      manualDraftingEnabled,
    ],
  );
  const resetTradedPicks = useCallback(() => {
    if (manualDraftingEnabled) setPickTrades([]);
  }, [manualDraftingEnabled]);

  const assignImportedKeeperPick = (playerId: string, pickNumber: number) => {
    const keeper = activeKeepers.find((entry) => entry.playerId === playerId);
    if (draftMode !== "yahoo" || !keeper || !Number.isInteger(pickNumber)) return { ok: false, message: "Keeper assignment is unavailable." };
    if (draftedPlayers.some((pick) => pick.source === "yahoo" && (pick.playerId === playerId || pick.pickNumber === pickNumber))) {
      return { ok: false, message: "Yahoo has already supplied this player or pick. Use the updated keeper assignments." };
    }
    const round = Math.ceil(pickNumber / draftSettings.teamCount);
    const pickInRound = (pickNumber - 1) % draftSettings.teamCount + 1;
    const owner = resolvePickOwner({ draftOrder: draftSettings.draftOrder, round, pickInRound, trades: effectivePickTrades, orderPattern: draftOrderPattern }).currentTeamId;
    if (owner !== keeper.teamId) return { ok: false, message: "That pick belongs to another team." };
    const result = validateKeeperCandidate({ playerId, teamId: keeper.teamId, cost: "pick", round, pickInRound }, {
      teamCount: draftSettings.teamCount, roundCount: totalRosterSize,
      teamIds: draftSettings.draftOrder, playerIds: allPlayers.map((player) => String(player.playerId)),
      keepers: activeKeepers.filter((entry) => entry.playerId !== playerId), draftedPlayers,
    });
    if (!result.ok) return { ok: false, message: result.errors.join(" ") };
    setKeepers((previous) => [...previous.filter((entry) => entry.playerId !== playerId), result.keeper]);
    setDraftSettings((previous) => ({ ...previous, isKeeper: true }));
    return { ok: true, message: "Keeper pick assigned. Yahoo's reported selections take precedence when available." };
  };

  const addKeeper = useCallback(
    (candidate: KeeperCandidate) => {
      if (!manualDraftingEnabled) {
        return { ok: false as const, message: "Yahoo live sync controls keeper picks." };
      }
      if (candidate.cost === "none" && hasOrdinaryManualPick) {
        return {
          ok: false as const,
          message: "Keepers without assigned picks are locked after the first ordinary pick.",
        };
      }
      const result = validateKeeperCandidate(
        candidate,
        {
          teamCount: draftSettings.teamCount,
          roundCount: totalRosterSize,
          teamIds: draftSettings.draftOrder,
          playerIds: allPlayers.map((player) => String(player.playerId)),
          keepers,
          draftedPlayers,
          rosterCapacity: totalRosterSize,
          teamRosterCounts,
        },
      );
      if (!result.ok) {
        return { ok: false as const, message: result.errors.join(" ") };
      }
      const nextKeepers = [...keepers, result.keeper];
      setKeepers(nextKeepers);
      setManualDraftedPlayers(materializeKeeperPicks(draftedPlayers, nextKeepers));
      return { ok: true as const, message: "Keeper added." };
    },
    [
      allPlayers,
      draftSettings,
      draftedPlayers,
      hasOrdinaryManualPick,
      keepers,
      manualDraftingEnabled,
      teamRosterCounts,
      totalRosterSize,
    ],
  );
  const importKeepers = useCallback(
    (input: string) => {
      if (!manualDraftingEnabled) {
        return { ok: false as const, message: "Yahoo live sync controls keeper picks." };
      }
      const parsed = parseKeeperImport(input);
      if (!parsed.ok) {
        return { ok: false as const, message: parsed.errors.join(" ") };
      }
      if (
        hasOrdinaryManualPick &&
        parsed.candidates.some((candidate) => candidate.cost === "none")
      ) {
        return {
          ok: false as const,
          message: "Keepers without assigned picks are locked after the first ordinary pick.",
        };
      }
      const result = validateKeeperBatch(parsed.candidates, {
        teamCount: draftSettings.teamCount,
        roundCount: totalRosterSize,
        teamIds: draftSettings.draftOrder,
        playerIds: allPlayers.map((player) => String(player.playerId)),
        keepers,
        draftedPlayers,
        rosterCapacity: totalRosterSize,
        teamRosterCounts,
      });
      if (!result.ok) {
        return { ok: false as const, message: result.errors.join("\n") };
      }
      const nextKeepers = [...keepers, ...result.keepers];
      setKeepers(nextKeepers);
      setManualDraftedPlayers(materializeKeeperPicks(draftedPlayers, nextKeepers));
      return {
        ok: true as const,
        message: `${result.keepers.length} keeper${result.keepers.length === 1 ? "" : "s"} imported.`,
      };
    },
    [
      allPlayers,
      draftSettings,
      draftedPlayers,
      hasOrdinaryManualPick,
      keepers,
      manualDraftingEnabled,
      teamRosterCounts,
      totalRosterSize,
    ],
  );
  const removeKeeper = useCallback(
    (playerId: string) => {
      if (!manualDraftingEnabled) {
        return { ok: false as const, message: "Live sync controls keepers." };
      }
      const target = keepers.find((keeper) => keeper.playerId === playerId);
      if (!target) {
        return { ok: false as const, message: "Keeper was not found." };
      }
      if (!keeperUsesPick(target) && hasOrdinaryManualPick) {
        return {
          ok: false as const,
          message: "Keepers without assigned picks are locked after the first ordinary pick.",
        };
      }
      const nextKeepers = keepers.filter(
        (keeper) => keeper.playerId !== playerId,
      );
      setKeepers(nextKeepers);
      setManualDraftedPlayers(materializeKeeperPicks(draftedPlayers, nextKeepers));
      return { ok: true as const, message: "Keeper removed." };
    },
    [
      draftedPlayers,
      hasOrdinaryManualPick,
      keepers,
      manualDraftingEnabled,
    ],
  );

  // Add handy keyboard shortcuts for power users
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (mockOpen) return;
      // Avoid when focused inside inputs/textareas/contenteditable
      if (
        isGlobalShortcutBlockedTarget(e.target) ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;

      const key = e.key.toLowerCase();
      if (key === "u") {
        if (!manualDraftingEnabled) return;
        e.preventDefault();
        undoLastPick();
      } else if (key === "s") {
        e.preventDefault();
        setIsSummaryOpen(true);
      } else if (key === "n") {
        e.preventDefault();
        setNeedWeightEnabled((v) => !v);
      } else if (key === "b") {
        e.preventDefault();
        setBaselineMode((m) => (m === "remaining" ? "full" : "remaining"));
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [manualDraftingEnabled, undoLastPick, mockOpen]);

  const hasLoadedPlayers = allPlayers.length > 0;
  const isLoading =
    !hasLoadedPlayers && (seasonLoading || skaterData.isLoading || goalieData.isLoading);
  const combinedSourceErrors = [skaterData.error, goalieData.error].filter(
    (message): message is string => Boolean(message),
  );
  const sourcesRefreshing = seasonLoading || skaterData.isLoading || goalieData.isLoading;
  const sourcesUnavailable = Boolean(
    combinedSourceErrors.length ||
    skaterData.sourceWarnings?.length ||
    goalieData.sourceWarnings?.length,
  );
  const syncError = yahooDraftSync.error || espnDraftSync.error || fantraxDraftSync.error;
  const errorMessage =
    !seasonLoading && !hasLoadedPlayers && combinedSourceErrors.length > 0
      ? combinedSourceErrors.join(" ")
      : null;
  const skaterSourcesEnabled = Object.values(sourceControls).some(
    (control) => control.isSelected,
  );
  const goalieSourcesEnabled = Object.values(goalieSourceControls).some(
    (control) => control.isSelected,
  );
  const projectionDataNotices = useMemo(() => {
    const notices: string[] = [];
    if (hasLoadedPlayers && skaterData.isLoading) {
      notices.push(
        "Skater projections are refreshing; loaded players remain available.",
      );
    }
    if (hasLoadedPlayers && goalieData.isLoading) {
      notices.push(
        "Goalie projections are refreshing; loaded players remain available.",
      );
    }
    if (hasLoadedPlayers && skaterData.error) {
      notices.push(
        `Skater projection refresh failed; showing the healthy or previously loaded pool. ${skaterData.error}`,
      );
    }
    if (hasLoadedPlayers && goalieData.error) {
      notices.push(
        `Goalie projection refresh failed; showing the healthy or previously loaded pool. ${goalieData.error}`,
      );
    }
    for (const warning of skaterData.sourceWarnings ?? []) {
      notices.push(
        `Skater source ${warning.sourceName} is unavailable; remaining enabled sources are still included. ${warning.message}`,
      );
    }
    for (const warning of goalieData.sourceWarnings ?? []) {
      notices.push(
        `Goalie source ${warning.sourceName} is unavailable; remaining enabled sources are still included. ${warning.message}`,
      );
    }
    notices.push(
      ...buildProjectionFreshnessNotices({
        hasLoadedPlayers,
        hasOfficialSources: skaterSourcesEnabled || goalieSourcesEnabled,
        refreshFailed: Boolean(skaterData.error || goalieData.error),
        customSources: customCsvList,
      }),
    );
    return Array.from(new Set(notices));
  }, [
    customCsvList,
    goalieData.error,
    goalieData.isLoading,
    goalieData.sourceWarnings,
    hasLoadedPlayers,
    goalieSourcesEnabled,
    skaterData.error,
    skaterData.isLoading,
    skaterData.sourceWarnings,
    skaterSourcesEnabled,
  ]);
  const tableDataNotices = useMemo(() => {
    const notices = buildDraftProDustNotices({
      projectionDataNotices,
      canUseProDust,
      hasPrivateImport: Boolean(customCsvList.length),
      candidateScopeLimited: dustCandidateScopeLimited,
      dust: draftProDust,
    });
    if (canUseProDust && draftSchedule.scope === "playoffs") {
      notices.push("Draft Pro DUST badges use the full regular-season Week 1–30 schedule. The playoff selection applies to free schedule metrics and the weekly matrix.");
    }
    return notices;
  }, [canUseProDust, customCsvList.length, draftProDust, dustCandidateScopeLimited, draftSchedule.scope, projectionDataNotices]);
  const projectionEmptyStateMessage =
    !skaterSourcesEnabled && !goalieSourcesEnabled
      ? "No projection sources are enabled. Enable at least one skater or goalie source in Draft Settings."
      : !skaterSourcesEnabled
        ? "No skater sources are enabled, and no goalie players are available. Enable a skater source or review the goalie source status."
        : !goalieSourcesEnabled
          ? "No goalie sources are enabled, and no skater players are available. Enable a goalie source or review the skater source status."
          : "No players found matching your filters.";

  const nextPickByTeam = useMemo<Record<string, number | undefined>>(() => {
    if (fantraxLiveActive) return fantraxReconciliation.nextPickByTeam;
    const rosterCapacity = rosterRoundCount(draftSettings.rosterConfig);
    const context = {
      currentPick,
      onClock: false,
      draftOrder: draftSettings.draftOrder,
      orderPattern: draftOrderPattern,
      trades: effectivePickTrades,
      keepers: activeKeepers,
      completedPickNumbers: draftedPlayers.map((player) => player.pickNumber),
      teamRosterCounts,
      rosterCapacity,
      maxPickNumber: draftSettings.teamCount * rosterCapacity,
    };
    return Object.fromEntries(draftSettings.draftOrder.map((teamId) => [
      teamId, findSelectionHorizon({ ...context, teamId })?.targetPick,
    ]));
  }, [fantraxLiveActive, fantraxReconciliation.nextPickByTeam, currentPick, draftSettings.draftOrder, draftSettings.rosterConfig, draftSettings.teamCount, draftOrderPattern, effectivePickTrades, activeKeepers, draftedPlayers, teamRosterCounts]);
  const nextPickNumber = nextPickByTeam[myTeamId];

  // --- CSV Export: server-formatted blended projections ---
  const exportBlendedProjectionsCsv = useCallback(async () => {
    setExportCsvMessage(null);
    if (!allPlayers.length) {
      setExportCsvMessage("There are no projections available to export yet.");
      return;
    }
    setExportCsvState("loading");
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Sign in to export blended projections.");
      const statKeys = Array.from(new Set(allPlayers.flatMap((player) => Object.keys(player.combinedStats || {})))).sort().slice(0, 64);
      const rows = allPlayers.map((player) => ({
        playerId: player.playerId,
        fullName: player.fullName,
        team: player.displayTeam || "",
        positions: player.displayPosition || "",
        fantasyPointsProjected: player.fantasyPoints.projected,
        fantasyPointsPerGame: player.fantasyPoints.projectedPerGame,
        yahooAvgPick: player.yahooAvgPick ?? null,
        yahooAvgRound: player.yahooAvgRound ?? null,
        yahooPctDrafted: player.yahooPctDrafted ?? null,
        projectedRank: player.projectedRank ?? null,
        ...Object.fromEntries(statKeys.map((key) => [`${key}_proj`, player.combinedStats[key]?.projected ?? null])),
      }));
      const sourceWeights = Object.fromEntries([
        ...Object.entries(sourceControls || {}).filter(([, control]) => control.isSelected).map(([key, control]) => [key, control.weight]),
        ...Object.entries(goalieSourceControls || {}).filter(([, control]) => control.isSelected).map(([key, control]) => [key, control.weight]),
      ]);
      const exportRequest = await requestDraftProExport({
        hasPrivateImport: Boolean(customCsvList.length),
        canUseProExport,
        token,
        payload: {
          season: currentSeasonId == null ? "unknown" : String(currentSeasonId),
          leagueType: (draftSettings.leagueType || "points") as "points" | "categories",
          sourceWeights,
          scoring: draftSettings.leagueType === "categories" ? draftSettings.categoryWeights || {} : draftSettings.scoringCategories,
          goalieScoring: goaliePointValues,
          adjustments: { prorate84: deviceStore.getItem("projections.prorate84") === "true" },
          rows,
        },
      });
      if (exportRequest.message) {
        setExportCsvMessage(exportRequest.message);
        return;
      }
      const response = exportRequest.response!;
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error?.message || "Unable to create the CSV export.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "fhfhockey-blended-projections.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setExportCsvMessage("Blended projections CSV downloaded.");
    } catch (error) {
      setExportCsvMessage(error instanceof Error ? error.message : "Unable to create the CSV export.");
    } finally {
      setExportCsvState("idle");
    }
  }, [deviceStore, allPlayers, canUseProExport, currentSeasonId, customCsvList.length, draftSettings.categoryWeights, draftSettings.leagueType, draftSettings.scoringCategories, goaliePointValues, goalieSourceControls, sourceControls]);

  const handleForwardGroupingChange = (mode: "split" | "fwd") => {
    const conflict = validateDraftSettings({ ...settingsValidationInput, forwardGrouping: mode }).errors.find(issue => issue.domain === "roster");
    if (conflict) { setSettingsSaveError(conflict.message); return; }
    setSettingsSaveError(null);
    setForwardGrouping(mode);
  };
  const toggleSuggestedComparison = useCallback((playerId: string) => {
    setSuggestedCompareIds((previous) => {
      if (previous.includes(playerId)) {
        return previous.filter((id) => id !== playerId);
      }
      const next =
        previous.length >= 2
          ? [previous[1], playerId]
          : [...previous, playerId];
      if (next.length === 2) setSuggestedCompareOpen(true);
      return next;
    });
  }, []);
  const customSourceMetadata = useMemo(
    () => toCustomSourceMetadata(customCsvList),
    [customCsvList],
  );
  const draftConfigurationSummary = useMemo(
    () =>
      buildDraftConfigurationSummary({
        projectionSources: PROJECTION_SOURCES_CONFIG,
        sourceControls,
        goalieSourceControls,
        customCsvEntries: customCsvList,
        forwardGrouping,
        baselineMode,
        personalizeReplacement,
        needWeightEnabled,
        needAlpha,
      }),
    [
      baselineMode,
      customCsvList,
      forwardGrouping,
      goalieSourceControls,
      needAlpha,
      needWeightEnabled,
      personalizeReplacement,
      sourceControls,
    ],
  );

  // Keep table rendering independent of settings navigation and visibility.
  const projectionsTable = useMemo(() => (
    <ProjectionsTable
            owner={owner}
            draftProrate84={prorate84}
            onDraftProrate84Change={updateProrate84}
            draftUnavailableReason={draftUnavailableReason}
            picksBeforeTurn={myPickWindows[0]?.offset}
            onRefresh={() => setDataRefreshKey((k) => k + 1)}
            projectionSeasonId={FANTASY_PROJECTION_SEASON_ID}
            players={tableAllPlayers}
            allPlayers={tableAllPlayers}
            keeperPlayerIds={keeperPlayerIds}
            draftedPlayers={draftedPlayers}
            unavailablePlayerIds={unavailablePlayerIds}
            isLoading={isLoading}
            error={errorMessage}
            onDraftPlayer={draftPlayer}
            canDraft={canMakeManualPick}
            draftProEligible={draftProEligible}
            adpSource={adpSource}
            positionSource={positionSource}
            fantraxLeagueEligibilityAvailable={fantraxLeagueEligibilityAvailable}
            fantraxPlayerDataLoaded={fantraxPlayerDataLoaded}
            personalRankByPlayerId={personalRankByPlayerId}
            vorpMetrics={vorpMetrics}
            replacementByPos={replacementByPos}
            referenceLabel={referenceLabel}
            baselineMode={baselineMode}
            onBaselineModeChange={setBaselineMode}
            expectedRuns={
              expectedTakenByPos && typeof expectedN === "number"
                ? { byPos: expectedTakenByPos, N: expectedN }
                : undefined
            }
            selectionHorizon={selectionHorizon}
            riskSd={availabilitySpread}
            onRiskSdChange={updateAvailabilitySpread}
            nextPickNumber={nextPickNumber}
            leagueType={draftSettings.leagueType || "points"}
            forwardGrouping={forwardGrouping}
            enabledSkaterStatKeys={
              draftSettings.leagueType === "categories"
                ? Object.keys(draftSettings.categoryWeights || {}).filter(
                    (k) => !availableGoalieStatKeys.includes(k),
                  )
                : Object.keys(draftSettings.scoringCategories || {})
            }
            enabledGoalieStatKeys={
              draftSettings.leagueType === "categories"
                ? Object.keys(draftSettings.categoryWeights || {}).filter((k) =>
                    availableGoalieStatKeys.includes(k),
                  )
                : Object.keys(goaliePointValues || {})
            }
            yahooMappingDiagnostics={fantraxLeagueOverride ? undefined : {
              skater: skaterData.yahooMappingDiagnostics,
              goalie: goalieData.yahooMappingDiagnostics,
            }}
            sourceRankImpacts={sourceRankImpacts}
            inclusionDiagnostics={{
              skater: skaterData.inclusionDiagnostics,
              goalie: goalieData.inclusionDiagnostics,
            }}
            dataNotices={fantraxSourceNotice ? [...tableDataNotices, fantraxSourceNotice] : tableDataNotices}
            scheduleMetrics={draftSchedule.playerMetrics}
            dustInsights={canUseProDust ? draftProDustInsights : undefined}
            emptyStateMessage={projectionEmptyStateMessage}
            onFavoriteIdsChange={setFavoriteIds}
            onOpenRosterImpact={canUseProScenarios ? openRosterImpact : undefined}
          />
  ), [owner,
    myPickWindows, currentSeasonId, tableAllPlayers, keeperPlayerIds, draftedPlayers,
    unavailablePlayerIds, isLoading, errorMessage, draftPlayer,
    manualDraftingEnabled, canMakeManualPick, draftProEligible, adpSource, positionSource, fantraxLeagueEligibilityAvailable, fantraxPlayerDataLoaded,
    personalRankByPlayerId, vorpMetrics, replacementByPos, referenceLabel, referenceLabel, baselineMode,
    expectedTakenByPos, expectedN, needWeightEnabled, posNeeds, needAlpha,
    selectionHorizon, availabilitySpread, updateAvailabilitySpread, prorate84, updateProrate84, nextPickNumber, draftSettings.leagueType, draftSettings.categoryWeights,
    draftSettings.scoringCategories, forwardGrouping, availableGoalieStatKeys,
    goaliePointValues, fantraxLeagueOverride, draftUnavailableReason, skaterData.yahooMappingDiagnostics,
    goalieData.yahooMappingDiagnostics, sourceRankImpacts,
    skaterData.inclusionDiagnostics, goalieData.inclusionDiagnostics,
    draftSchedule.playerMetrics, tableDataNotices, fantraxSourceNotice, canUseProDust, draftProDustInsights, projectionEmptyStateMessage, setFavoriteIds, canUseProScenarios, openRosterImpact,
  ]);

  const retrySnapshotSource = recoveryFailure?.source;
  const persistenceWarnings = [
    tabSaveFailed && "Could not save this draft in this tab. Export a bookmark, free browser storage, then try Done again.",
    deviceSaveFailed && "Could not save this draft on this device. Export a bookmark to keep a recovery copy.",
    (analysisPreferenceSaveErrors.prorate84 || analysisPreferenceSaveErrors.riskSd) &&
      "Analysis preferences could not be saved on this device. Export a bookmark to retain your settings.",
  ].filter(Boolean).join(" ");

  const draftStatus = (
    <DraftStatus
      compact={mobileWorkspaceEnabled}
      round={currentTurn.round}
      rounds={rosterRoundCount(draftSettings.rosterConfig)}
      currentPick={currentPick}
      totalPicks={draftSettings.teamCount * rosterRoundCount(draftSettings.rosterConfig)}
      teamName={customTeamNames[currentTurn.teamId] || currentTurn.teamId}
      nextPick={nextPickNumber}
      picksUntilNext={nextPickNumber == null ? undefined : nextPickNumber - currentPick}
    />
  );

  return (
    <main
      className={styles.dashboardContainer}
      data-god-view-open={godViewOpen || quickSettingsOpen}
      data-settings-open={settingsOpen}
      data-full-settings={fullSettings}
      data-mobile-tab={activeMobileTab}
    >
      {mockOpen && <MockDraftWorkspace flags={mockFlags} players={allPlayers} prorate84={prorate84} league={{ season: String(FANTASY_PROJECTION_SEASON_ID), teamCount: draftSettings.teamCount, leagueType: draftSettings.leagueType ?? "points", scoring: draftSettings.leagueType === "categories" ? draftSettings.categoryWeights ?? {} : draftSettings.scoringCategories, goalieScoring: goaliePointValues, roster: effectiveRosterConfig, grouping: forwardGrouping }} onExit={() => setMockOpen(false)} />}
      <MobileDraftTabs
        activeTab={activeMobileTab}
        onChange={(tab) => {
          if (tab === "setup") {
            openSettings("league");
            return;
          }
          if (settingsOpen && !closeSettings()) return;
          setActiveMobileTab(tab);
        }}
      />

      {mobileWorkspaceEnabled && !settingsOpen && activeMobileTab !== "setup" && draftStatus}

      <YahooDraftOrderReminder
        state={draftMode === "yahoo" ? yahooDraftSync.draftState : null}
        league={yahooDraftSync.leagues.find((league) => league.externalLeagueId === yahooDraftSync.selectedLeagueId)}
        enabled={canProviderSync && yahooDraftSync.enabled && !espnLiveActive}
        onReview={() => { openSettings("integrations"); void yahooDraftSync.refreshAccount(); }}
      />
      {!settingsOpen && recoveryFailure?.source === "csv" && (
        <p role="status" className={styles.warningBanner}>{recoveryFailure.message}</p>
      )}
      {!settingsOpen && persistenceWarnings && <p role="status" className={styles.warningBanner}>{persistenceWarnings}</p>}
      <DraftSettingsShell
        settings={draftSettings}
        sourceControls={sourceControls}
        goalieSourceControls={goalieSourceControls}
        open={settingsOpen && !isImportCsvOpen}
        full={fullSettings}
        configured={settingsConfigured}
        draftProEligible={draftProEligible}
        validation={settingsValidation}
        saveError={[recoveryFailure?.message, settingsSaveError, customCsvSessionError, persistenceWarnings].filter(Boolean).join(" ") || null}
        onToggle={() => { setSettingsOpen(false); setFullSettings(false); setIsSummaryOpen(true); }}
        onClose={() => { setSettingsOpen(false); setFullSettings(false); }}
        onFullSetup={() => setFullSettings(true)}
        onDone={closeSettings}
        onResetSettings={resetSettings}
        onImport={() => { setSettingsSection("league"); settingsEditorRef.current?.importBookmark(); }}
        onExport={() => settingsEditorRef.current?.exportBookmark()}
        section={settingsSection}
        onSectionChange={(section) => {
          setSettingsSection(section);
          if (section === "saved-drafts") setSavedDraftsMounted(true);
          if (section === "roster-impact") setScenarioWorkspace((current) => ({ ...current, mounted: true, open: true }));
          if (section === "reports") setReportsMounted(true);
        }}
      >
      {(retrySnapshotSource === "tab" || retrySnapshotSource === "device") && (
        <button type="button" disabled={!manualDraftingEnabled} onClick={() => resumeSavedDraft(retrySnapshotSource)}>
          Retry saved draft recovery
        </button>
      )}
      {retrySnapshotSource === "tab" && deviceFallbackAvailable && manualDraftingEnabled && (
        <button type="button" onClick={() => {
          if (window.confirm("Replace the unreadable tab draft with the draft saved on this device?")) {
            resumeSavedDraft("device", "failed-tab");
          }
        }}>Restore saved device draft</button>
      )}
      {legacyTabAvailable && manualDraftingEnabled && (
        <button type="button" onClick={restoreLegacyTab}>Restore legacy saved tab draft</button>
      )}
      {retrySnapshotSource === "csv" && manualDraftingEnabled && csvRecoverySources.map((source) => (
        <button type="button" key={source} onClick={() => resumeSavedDraft(source, "duplicate-csv")}>
          {source === "tab" ? "Restore saved tab draft" : "Restore saved device draft"}
        </button>
      ))}
      <div
        id="mobile-draft-panel-setup"
        className={styles.setupPanel}
        data-mobile-panel
        data-mobile-active={activeMobileTab === "setup"}
        role={mobileWorkspaceEnabled ? "tabpanel" : undefined}
        aria-labelledby={
          mobileWorkspaceEnabled ? "mobile-draft-tab-setup" : undefined
        }
      >
        <div className={styles.setupCore}>
          <div hidden={settingsSection === "integrations" || settingsSection === "saved-drafts" || settingsSection === "roster-impact" || settingsSection === "reports"}>
          <DraftSettings
        owner={owner}
        prorate84={prorate84}
        riskSd={availabilitySpread}
        draftProEligible={draftProEligible}
        fantraxLeagueEligibilityAvailable={fantraxLeagueEligibilityAvailable}
        matchupWeeks={draftSchedule.weeks}
        matchupWeeksError={draftSchedule.weeksError}
        scheduleLoading={draftSchedule.loading}
        scheduleError={draftSchedule.error}
        ref={settingsEditorRef}
        validation={settingsValidation}
        variant="inline"
        activeSection={settingsSection === "integrations" || settingsSection === "saved-drafts" || settingsSection === "roster-impact" || settingsSection === "reports" ? "league" : settingsSection}
        settings={draftSettings}
        onSettingsChange={updateDraftSettings}
        draftOrderPattern={draftOrderPattern}
        onDraftOrderPatternChange={(pattern) => updateDraftSettings({ draftOrderMode: pattern.mode, reversedRounds: pattern.reversedRounds })}
        myTeamId={myTeamId}
        onMyTeamIdChange={(value) => {
          if (manualDraftingEnabled) setMyTeamId(value);
        }}
        undoLastPick={undoLastPick}
        resetDraft={resetDraft}
        startNewDraft={() => startNewDraftSession(true)}
        draftHistory={draftHistory}
        draftedPlayers={draftedPlayers}
        currentPick={currentPick}
        customTeamNames={customTeamNames}
        onUpdateTeamName={updateTeamName}
        forwardGrouping={forwardGrouping}
        onForwardGroupingChange={(value) => {
          if (manualDraftingEnabled) {
            manualLeagueSettingsDirtyRef.current = true;
            handleForwardGroupingChange(value);
          }
        }}
        sourceControls={sourceControls}
        onSourceControlsChange={setSourceControls}
        goalieSourceControls={goalieSourceControls}
        onGoalieSourceControlsChange={setGoalieSourceControls}
        goalieScoringCategories={goaliePointValues}
        onGoalieScoringChange={(value) => {
          if (manualDraftingEnabled) {
            manualLeagueSettingsDirtyRef.current = true;
            setGoaliePointValues(value);
          }
        }}
        onOpenSummary={() => { setSettingsOpen(false); setFullSettings(false); setIsSummaryOpen(true); }}
        onOpenImportCsv={() => { setSettingsOpen(false); setFullSettings(false); setIsImportCsvOpen(true); }}
        customSourceLabel={customCsvLabel}
        customSourceMetadata={customSourceMetadata}
        positionOverrides={positionOverrides}
        onReimportCustomSource={(id) => { setReimportSourceId(id); setIsImportCsvOpen(true); }}
        customCsvEntries={customCsvList}
        availableSkaterStatKeys={availableSkaterStatKeys}
        availableGoalieStatKeys={availableGoalieStatKeys}
        onExportCsv={exportBlendedProjectionsCsv}
        exportCsvDisabled={exportCsvState === "loading"}
        exportCsvMessage={exportCsvMessage}
        exportCsvUpgradeHref="/account?section=draft-pro"
        onRemoveCustomSource={(id) => {
          // Remove from session list and controls
          const list = getCsvList();
          const next = list.filter((e) => e.id !== id);
          const { [id]: removedSkater, ...skater } = sourceControls;
          const { [id]: removedGoalie, ...goalie } = goalieSourceControls;
          if (!setCsvList({ rows: next, skater, goalie })) return;
          // Force data refresh
          setDataRefreshKey((k) => k + 1);
        }}
        pickOwnerOverrides={pickOwnerOverrides}
        pickTrades={pickTrades}
        onAddTradedPick={addTradedPick}
        onImportTradedPicks={importTradedPicks}
        onRemoveTradedPick={removeTradedPick}
        onResetTradedPicks={resetTradedPicks}
        keepers={keepers}
        onAddKeeper={addKeeper}
        onImportKeepers={importKeepers}
        onRemoveKeeper={removeKeeper}
        availablePlayersForQuickFix={availablePlayers.map((player) => ({
          id: String(player.playerId),
          fullName: player.fullName,
        }))}
        onReplaceDraftPick={replaceDraftPick}
        playersForKeeperAutocomplete={allPlayers.map((p) => ({
          id: Number(p.playerId),
          fullName: p.fullName,
        }))}
        draftLocked={!manualDraftingEnabled}
        structuralSettingsLocked={hasOrdinaryManualPick}
        draftLockReason={`${espnLiveActive ? "ESPN" : fantraxLiveActive ? "Fantrax" : "Yahoo"} live sync controls picks and league structure. Stop sync to edit manual draft settings.`}
        onBookmarkCreate={() => {}}
        onBookmarkImport={(raw): BookmarkImportResult => {
          if (!manualDraftingEnabled) return { status: "failed", message: "Live sync controls this draft. Stop sync before importing a bookmark." };
          const importError = bookmarkImportError(raw);
          if (importError) return { status: "failed", message: importError };
          try {
            const legacy = isLegacyDraftV4(raw);
            if (legacy && !confirmHistoricalReplacement()) {
              return { status: "failed", message: "Import cancelled. Your current draft is unchanged." };
            }
            const rows = importDraftRecord(legacy ? normalizeLegacyDraftV4(raw) : raw, legacy ? "bookmark" : undefined);
            if (!rows) return { status: "failed", message: "Could not save this bookmark in this tab. The current draft has not changed. Free browser storage, then retry." };
            setSettingsSaveError(null);
            setDataRefreshKey((key) => key + 1);
            return rows.some((entry) => !entry.rows?.length)
              ? { status: "missing_resources", message: "Draft bookmark imported. Missing projection CSVs must be reimported or removed before drafting." }
              : { status: "accepted", message: "Draft bookmark imported." };
          } catch {
            return { status: "failed", message: "Could not apply this bookmark. The current draft has not changed." };
          }
        }}
          />
          </div>

      <div hidden={settingsSection !== "integrations"}>
      {!user && <p className={styles.warningBanner}>Sign in to connect a Yahoo, ESPN, or Fantrax league and start Live Sync. Manual drafting is available now.</p>}
      {manualDraftingEnabled && (hasNonFantraxDraftWork || keepers.length > 0 || pickTrades.length > 0) && <p className={styles.warningBanner}>This draft has picks, keepers, or trades. Export a bookmark, then use Quick Settings → Reset Draft before replacing its league settings.</p>}
      <ProviderSyncNotice {...providerSync} />
      <FantraxLeagueSettingsPanel
        canSync={canProviderSync}
        enabled={Boolean(user?.id)}
        disabled={!manualDraftingEnabled || hasOrdinaryManualPick || keepers.length > 0 || pickTrades.length > 0}
        lockReason={fantraxLiveActive ? "fantrax" : espnLiveActive ? "espn" : draftMode === "yahoo" ? "yahoo" : hasNonFantraxDraftWork || keepers.length > 0 || pickTrades.length > 0 ? "draft-work" : hasOrdinaryManualPick ? "fantrax-picks" : null}
        playerData={fantraxLeagueOverride ? {
          error: fantraxDisplayError,
          isLoading: !activeFantraxDisplayPlayers,
          eligibilityLoaded: fantraxEligibilityLoaded,
          unmatchedPlayers: fantraxUnmatchedPlayers.map(({ playerId, fullName }) => ({ playerId, fullName })),
        } : undefined}
        onApply={applyFantraxLeagueSettings}
        onRestoreLiveSession={applyFantraxDraftTeams}
        liveSync={{
          enabled: fantraxDraftSync.enabled,
          eligible: canProviderSync && fantraxDraftSync.eligible,
          state: fantraxDraftSync.draftState,
          error: fantraxDraftSync.error,
          isLoading: fantraxDraftSync.isLoading,
          isPolling: fantraxDraftSync.isPolling,
          blocked: !manualDraftingEnabled || hasNonFantraxDraftWork || keepers.length > 0 || pickTrades.length > 0,
          unresolvedCount: fantraxReconciliation.unresolved.length,
          unresolvedPicks: fantraxReconciliation.unresolved,
          orderMatches: fantraxReconciliation.safe,
          nextPickNumber: fantraxReconciliation.currentPick,
          nextTeamLabel: fantraxReconciliation.nextTeamId
            ? customTeamNames[fantraxReconciliation.nextTeamId] ?? fantraxReconciliation.nextTeamId
            : null,
          onStart: (league, teamId) => { void startFantraxDraftSync(league, teamId); },
          onStop: () => { void stopFantraxAndContinueManually(); },
          onPoll: () => { void fantraxDraftSync.poll(); },
        }}
      />

      <EspnLeagueSettingsPanel
        enabled={Boolean(user?.id)}
        disabled={!manualDraftingEnabled || hasOrdinaryManualPick || keepers.length > 0 || pickTrades.length > 0}
        contextLabel="draft session"
        onApply={applyEspnLeagueSettings}
        onConfirmApply={confirmEspnLeagueSettings}
      />

      {showFallbackBanner && (
        <div className={styles.warningBanner}>
          {`Name-fallback used for ${fallbackBannerMessages.join(" and ")}.`}
          {lowCoverageSources.length > 0 &&
            ` Coverage remains below ${coverageThreshold.toFixed(0)}%.`}
        </div>
      )}

      <YahooLiveDraftPanel
        settingsNeedApplying={Boolean(yahooSettingsConfiguration && (
          JSON.stringify(draftSettings) !== JSON.stringify(buildAppliedYahooDraftSettings(draftSettings, yahooSettingsConfiguration)) ||
          (yahooSettingsConfiguration.goalieScoringCategories && JSON.stringify(goaliePointValues) !== JSON.stringify(yahooSettingsConfiguration.goalieScoringCategories))
        ))}
          mode={displayedDraftMode}
          authenticated={Boolean(user?.id)}
          draftProEligible={canProviderSync}
          syncAccessStatus={providerSync.status}
          liveSyncEnabled={yahooDraftSync.enabled}
          requestState={yahooDraftSync.requestState}
          leagues={yahooDraftSync.leagues}
          selectedLeagueId={yahooDraftSync.selectedLeagueId}
          draftState={yahooDraftSync.draftState}
          reconciliation={yahooReconciliation}
          isLoading={yahooDraftSync.requestState === "loading"}
          isPolling={yahooDraftSync.isPolling}
          error={yahooDraftSync.error}
          externalDraftLock={espnLiveActive || fantraxLiveActive}
          hasPersonalRanking={Boolean(
            draftRanking.bootstrap.data?.ranking?.id || yahooDraftSync.ranking?.id,
          )}
          onLeagueChange={yahooDraftSync.setSelectedLeagueId}
          onConnect={() => void yahooDraftSync.connect()}
          onRefreshAccount={() => void yahooDraftSync.refreshAccount()}
          onRefreshDraft={() => void yahooDraftSync.refreshDraft()}
          onStart={() => void startYahooDraftSync()}
          onApplySettings={() => {
            if (manualDraftingEnabled && (hasOrdinaryManualPick || keepers.length || pickTrades.length)) {
              setSettingsSaveError("League imports are locked while manual picks, keepers, or trades exist.");
              return;
            }
            applyYahooSettings();
          }}
          onStopAndContinueManually={() =>
            void stopYahooAndContinueManually()
          }
        />

      <EspnLiveDraftPanel
        enabled={espnDraftSync.enabled}
        leagues={espnDraftSync.leagues}
        selectedLeagueId={espnDraftSync.selectedLeagueId}
        state={espnDraftSync.draftState}
        reconciliation={espnReconciliation}
        active={espnLiveActive}
        blocked={draftMode === "yahoo" || fantraxLiveActive}
        isLoading={espnDraftSync.isLoading}
        isPolling={espnDraftSync.isPolling}
        error={espnDraftSync.error}
        onLeagueChange={espnDraftSync.setSelectedLeagueId}
        onReload={() => void espnDraftSync.reload()}
        onStart={() => void startEspnDraftSync()}
        onPoll={() => void espnDraftSync.refresh()}
        onStop={() => void stopEspnAndContinueManually()}
        onClear={espnDraftSync.clear}
      />
      </div>
      {savedDraftsMounted ? <div className={styles.workspacePanel} hidden={settingsSection !== "saved-drafts"}>
        <SavedDraftsWorkspace
          getBrowserSnapshot={getSavedBrowserSnapshot}
          applyBrowserSnapshot={applySavedBrowserSnapshot}
          players={allPlayers.map((player) => ({ id: String(player.playerId), name: player.fullName }))}
          annotations={workspaceAnnotations}
          onAnnotationsChange={setWorkspaceAnnotations}
          onSavedImportContextChange={setScenarioSavedImportContext}
          onOpenedReportDraftChange={setOpenedReportDraft}
        />
      </div> : null}
      {scenarioWorkspace.mounted ? <div className={styles.workspacePanel} hidden={settingsSection !== "roster-impact"}>
        {scenarioAdapter.unavailableReason ? <p role="status">{scenarioAdapter.unavailableReason}</p> : null}
        <ScenarioComparisonWorkspace eligible={canUseProScenarios} input={scenarioAdapter.input} draftId={scenarioAdapter.draftId} />
      </div> : null}
      {reportsMounted ? <div className={styles.workspacePanel} hidden={settingsSection !== "reports"}>
        {reportAdapter.unavailableReason ? <p role="status">{reportAdapter.unavailableReason}</p> : null}
        <AnalyticalReportsPanel
          eligible={canUseProReports}
          input={reportAdapter.input}
          snapshot={reportAdapter.snapshot}
          draftId={reportAdapter.draftId}
          privateImportDraftId={reportAdapter.privateImportDraftId}
        />
      </div> : null}
        </div>
      </div>
      </DraftSettingsShell>

      <GodView
        toolbar={<DraftWorkspaceHeader
          onMock={mockFlags.enabled ? () => setMockOpen(true) : undefined}
          soundControl={sessionReady && !isLoading && (draftMode !== "yahoo" || yahooDraftSync.draftState) ? <DraftSoundCues
            key={`${draftMode}:${yahooDraftSync.draftState?.session.id || "local"}:${myTeamId}`}
            currentPickNumber={currentPick}
            nextPickNumber={myPickWindows[0]?.pickNumber ?? null}
            isMyTurn={currentTurn.isMyTurn}
            isNextUp={!currentTurn.isMyTurn && myPickWindows[0]?.offset === 1}
            draftComplete={currentPick > totalPicks}
          /> : null}
        health={sourcesRefreshing ? "loading" : sourcesUnavailable || syncError || !hasLoadedPlayers ? "warning" : "healthy"}
        healthLabel={
          sourcesRefreshing ? "Loading draft sources"
            : errorMessage ? "Draft source error"
            : sourcesUnavailable ? "Some sources unavailable"
            : syncError ? "Sync needs attention"
            : !hasLoadedPlayers ? "No projection data"
            : fantraxLiveActive && fantraxReconciliation.unresolved.length ? `${fantraxReconciliation.unresolved.length} Fantrax picks need review`
            : !manualDraftingEnabled ? `${espnLiveActive ? "ESPN" : fantraxLiveActive ? "Fantrax" : "Yahoo"} live sync`
            : "Draft sources ready"
        }
        draftProEligible={draftProEligible}
        onSettings={() => setQuickSettingsOpen(value => !value)}
        onFullSettings={() => { setQuickSettingsOpen(false); openSettings("league"); }}
        settingsExpanded={quickSettingsOpen}
        onHealth={() => openSettings("integrations")}
      />}
        settingsOpen={quickSettingsOpen}
        onShowGodView={() => setQuickSettingsOpen(false)}
        quickSettings={<div className={`${styles.quickSettings} ${controls.scope}`}>
          <section className={styles.quickSection} aria-label="Draft actions">
            <h3>Draft actions</h3>
            <div className={styles.quickActions}>
              <button type="button" data-control-variant="primary" onClick={undoLastPick} disabled={!manualDraftingEnabled || !draftHistory.length}>Undo Last Pick</button>
              <button type="button" data-control-variant="primary" disabled={!manualDraftingEnabled || !draftedPlayers.some(player => !player.isKeeper)} onClick={() => { openSettings("league"); settingsEditorRef.current?.openPickCorrection(); }}>Pick Correction</button>
              <button type="button" data-control-variant="primary" onClick={() => setIsImportCsvOpen(true)}>Import CSV</button>
              <button type="button" data-control-variant="primary" disabled={!manualDraftingEnabled || (!draftedPlayers.length && !keepers.length && !pickTrades.length)} onClick={() => { if (window.confirm("Reset this draft? All picks, keepers, trades, and pick history will be cleared. Export a bookmark first if you want to keep a copy.")) { setQuickSettingsOpen(false); resetDraft(); } }}>Reset Draft</button>
            </div>
          </section>
          <section className={styles.quickSection} aria-label="Projection weights">
            <h3>Projection weights</h3>
            <ProjectionSourceSettings compact onManageSources={() => openSettings("projections")} skaters={sourceControls} goalies={goalieSourceControls} onSkatersChange={setSourceControls} onGoaliesChange={setGoalieSourceControls} customSources={customSourceMetadata} hasPicks={draftedPlayers.length > 0} />
          </section>
          <section className={styles.quickSection} aria-label="Team and sync">
            <h3>Team &amp; sync</h3>
            <label>My team <select disabled={!manualDraftingEnabled} value={myTeamId} onChange={event => setMyTeamId(event.target.value)}>{teamStats.map(team => <option key={team.teamId} value={team.teamId}>{team.teamName}</option>)}</select></label>
            <label><input type="checkbox" checked={needWeightEnabled && canUseProRecommendations} disabled={!canUseProRecommendations} onChange={event => setNeedWeightEnabled(event.target.checked)} /> Prioritize my roster needs · Pro</label>
            <button type="button" data-control-variant="primary" onClick={() => openSettings("integrations")}>Yahoo Sync</button>
            <span>{draftSettings.teamCount} teams · {totalRosterSize} roster spots · {draftSettings.leagueType || "points"}</span>
          </section>
        </div>}
        queue={selectGodViewQueue({ startPick: currentPick, maxPickNumber: totalPicks,
          draftOrder: draftSettings.draftOrder, orderPattern: draftOrderPattern,
          trades: effectivePickTrades, keepers: activeKeepers,
          completedPickNumbers: draftedPlayers.map((player) => player.pickNumber), draftedPlayers, teamRosterCounts, rosterCapacity: totalRosterSize })}
        categories={activeScoringCategories} leagueType={draftSettings.leagueType || "points"}
        playerNames={draftPlayerNames}
        teams={teamStats} rosterConfig={effectiveRosterConfig} myTeamId={myTeamId} selectedTeamId={inspectedTeamId || myTeamId}
        round={currentTurn.round} currentPick={currentPick} totalPicks={totalPicks} format={draftOrderPattern.mode} access={draftProAccess}
        onSelectTeam={(teamId) => { setRosterViewRequest({ teamId }); if (mobileWorkspaceEnabled) setActiveMobileTab("roster"); }}
        onExpandGraph={() => setGraphExpandRequest((value) => value + 1)}
        onSummary={() => setIsSummaryOpen(true)} onOpenChange={setGodViewOpen}
      />
      <div className={styles.mainContent} style={{ "--board-track": `${draftSettings.teamCount + 4}fr`, "--standings-track": `${draftSettings.teamCount + 6}fr` } as React.CSSProperties}>
      {/* Recommendations and roster progress share the left workspace track. */}
      <section
        id="mobile-draft-panel-suggested"
        className={styles.suggestedSection}
        data-mobile-panel
        data-mobile-active={activeMobileTab === "suggested"}
        role={mobileWorkspaceEnabled ? "tabpanel" : undefined}
        aria-labelledby={
          mobileWorkspaceEnabled ? "mobile-draft-tab-suggested" : undefined
        }
        hidden={mobileWorkspaceEnabled && activeMobileTab !== "suggested"}
      >
        <SuggestedPicks
          adpSource={adpSource === "fantrax" ? "Fantrax" : "Yahoo"}
          draftUnavailableReason={draftUnavailableReason}
          pickWindows={myPickWindows}
          compact={false}
          onReturnToDraft={closeSettings}
          players={tableAvailablePlayers}
          isLoading={isLoading}
          error={errorMessage}
          dustInsights={canUseProDust ? draftProDustInsights : undefined}
          vorpMetrics={vorpMetrics}
          personalizedVorpMetrics={personalizedVorpMetrics}
          draftProEligible={canUseProRecommendations}
          tierPositions={tierAnalysis.positions}
          tierError={tierAnalysis.error}
          tierContextReady={tierContextReady}
          selectionHorizon={selectionHorizon}
          availabilitySpread={availabilitySpread}
          onClock={currentTurn.isMyTurn}
          categoryWeights={effectiveCategoryWeights}
          recommendationDataOrigin={customCsvList.length ? "local_csv" : "server"}
          onNeedWeightEnabledChange={setNeedWeightEnabled}
          dustSort={dustSort}
          onDustSortChange={setDustSort}
          canUseProDust={canUseProDust && dustRequestAllowed}
          dustLineupMode={dustLineupMode}
          onDustLineupModeChange={setDustLineupMode}
          needWeightEnabled={needWeightEnabled}
          needAlpha={needAlpha}
          posNeeds={posNeeds}
          currentPick={currentPick}
          teamCount={draftSettings.teamCount}
          baselineMode={baselineMode}
          nextPickNumber={nextPickNumber}
          onDraftPlayer={(id) => draftPlayer(id)}
          canDraft={canMakeManualPick}
          personalRankByPlayerId={personalRankByPlayerId}
          leagueType={draftSettings.leagueType || "points"}
          catNeeds={catNeeds}
          rosterProgress={rosterProgress}
          personalizeReplacement={personalizeReplacement}
          onPersonalizeReplacementChange={setPersonalizeReplacement}
          forwardGrouping={forwardGrouping}
          onComparePlayer={toggleSuggestedComparison}
          compareSelectedIds={suggestedCompareIds}
        />
        <div
          className={styles.scoreboard}
          role="region"
          aria-label={`Draft scoreboard. ${scoreboardText}`}
          data-paused={scoreboardPaused}
          style={{ "--scoreboard-duration": `${Math.max(30, scoreboardText.length * 0.15)}s` } as React.CSSProperties}
        >
          <div className={styles.scoreboardViewport}>
            <div className={styles.scoreboardTrack} aria-hidden="true">
              {[0, 1].map((copy) => (
                <div key={copy} className={styles.scoreboardCycle}>
                  {scoreboardSections.map((section, index) => <span key={index}>{section}</span>)}
                </div>
              ))}
            </div>
          </div>
          <button
            type="button"
            className={styles.scoreboardPause}
            onClick={() => setScoreboardPaused((paused) => !paused)}
            aria-label={scoreboardPaused ? "Resume draft scoreboard" : "Pause draft scoreboard"}
            aria-pressed={scoreboardPaused}
          >
            {scoreboardPaused ? "▶" : "Ⅱ"}
          </button>
        </div>
      </section>

        <section
          id="mobile-draft-panel-board"
          className={styles.leftPanel}
          data-mobile-panel
          data-mobile-active={activeMobileTab === "board"}
          role={mobileWorkspaceEnabled ? "tabpanel" : undefined}
          aria-labelledby={
            mobileWorkspaceEnabled ? "mobile-draft-tab-board" : undefined
          }
          hidden={mobileWorkspaceEnabled && activeMobileTab !== "board"}
        >
          {!mobileWorkspaceEnabled && draftStatus}
          <DraftBoard
            rankHistory={roundRankHistory}
            expandedMetrics={<>
              <LeagueStandings scheduleMetrics={draftSchedule.playerMetrics} schedulePeriod={draftSchedule.periodLabel} teams={teamStats} categories={activeScoringCategories} leagueType={draftSettings.leagueType || "points"} myTeamId={myTeamId} vorpMetrics={vorpMetrics} onUpdateTeamName={updateTeamName} canEdit={manualDraftingEnabled} isLoading={isLoading} error={errorMessage} />
              {draftProAccess?.eligible && draftProAccess.capabilities.includes("god_view") && <section className={styles.graphRosterMetrics} aria-label="Team roster progress"><h2>Roster Progress · Pro</h2><div>{teamStats.map((team) => <div key={team.teamId}><strong title={team.teamName}>{team.teamName}</strong><span>{Object.values(team.rosterSlots).reduce((sum, slots) => sum + slots.length, team.bench.length)} / {totalRosterSize}</span><span>Needs: {godViewRosterNeeds(godViewRosterProgress(effectiveRosterConfig, team)).map((slot) => slot.label).join(" · ") || "Filled"}</span></div>)}</div></section>}
            </>}
            expandRequest={graphExpandRequest}
            myTeamId={myTeamId}
            draftSettings={draftSettings}
            draftedPlayers={draftedPlayers}
            currentTurn={currentTurn}
            teamStats={teamStats}
            draftOrderPattern={draftOrderPattern}
            allPlayers={rosterPlayers}
            onUpdateTeamName={updateTeamName}
            canEditTeamNames={manualDraftingEnabled}
            pickTrades={effectivePickTrades}
            providerPickOwnerByNumber={fantraxPickOwners}
            keepers={activeKeepers}
            onAssignKeeperPick={draftMode === "yahoo" ? assignImportedKeeperPick : undefined}
            vorpMetrics={vorpMetrics}
          />
        </section>

        <LeagueStandings scheduleMetrics={draftSchedule.playerMetrics} schedulePeriod={draftSchedule.periodLabel} teams={teamStats} categories={activeScoringCategories} leagueType={draftSettings.leagueType || "points"} myTeamId={myTeamId} vorpMetrics={vorpMetrics} onUpdateTeamName={updateTeamName} canEdit={manualDraftingEnabled} isLoading={isLoading} error={errorMessage} />

        <section
          id="mobile-draft-panel-roster"
          className={styles.centerPanel}
          data-mobile-panel
          data-mobile-active={activeMobileTab === "roster"}
          role={mobileWorkspaceEnabled ? "tabpanel" : undefined}
          aria-labelledby={
            mobileWorkspaceEnabled ? "mobile-draft-tab-roster" : undefined
          }
          hidden={mobileWorkspaceEnabled && activeMobileTab !== "roster"}
        >
          <MyRoster
            schedulePeriod={draftSchedule.periodLabel}
            draftUnavailableReason={draftUnavailableReason}
            onSelectedTeamChange={setInspectedTeamId}
            viewRequest={rosterViewRequest}
            nextPickByTeam={nextPickByTeam}
            scheduleState={rosterScheduleOptimizer}
            myTeamId={myTeamId}
            teamStatsList={teamStats}
            draftSettings={draftSettings}
            availablePlayers={availablePlayers}
            allPlayers={rosterPlayers}
            onDraftPlayer={(id) => draftPlayer(id)}
            onMovePlayer={assignPlayerToSlot}
            canDraft={canMakeManualPick}
            currentPick={currentPick}
            currentTurn={currentTurn}
            teamOptions={teamOptions}
            vorpMetrics={vorpMetrics}
            needWeightEnabled={needWeightEnabled}
            needAlpha={needAlpha}
            posNeeds={posNeeds}
            catNeeds={catNeeds}
            categoryWeights={effectiveCategoryWeights}
            forwardGrouping={forwardGrouping}
            scheduleOverview={<DustMatrix
              state={rosterScheduleOptimizer}
              weeks={draftSchedule.weeks}
              roster={dustRoster}
              selectedWeeks={draftSchedule.selectedWeeks}
              period={draftSchedule.periodLabel}
              error={draftSchedule.weeksError}
            />}
          />
        </section>

        <section
          id="mobile-draft-panel-players"
          className={styles.rightPanel}
          data-mobile-panel
          data-mobile-active={activeMobileTab === "players"}
          role={mobileWorkspaceEnabled ? "tabpanel" : undefined}
          aria-labelledby={
            mobileWorkspaceEnabled ? "mobile-draft-tab-players" : undefined
          }
          hidden={mobileWorkspaceEnabled && activeMobileTab !== "players"}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 0,
            }}
          >
            <div style={{ color: "#9aa4af", fontSize: 12 }}>
              {skaterData.isLoading || goalieData.isLoading
                ? "Refreshing…"
                : ""}
            </div>
          </div>
          {projectionsTable}

        </section>
      </div>

      <DraftSummaryModal
        rankHistory={roundRankHistory}
        myTeamId={myTeamId}
        isOpen={isSummaryOpen}
        onClose={() => setIsSummaryOpen(false)}
        draftSettings={draftSettings}
        draftedPlayers={draftedPlayers}
        teamStats={teamStats}
        allPlayers={rosterPlayers}
        vorpMetrics={vorpMetrics}
        forwardGrouping={forwardGrouping}
        pickTrades={effectivePickTrades}
        keepers={activeKeepers}
        configurationSummary={draftConfigurationSummary}
      />

      <ImportCsvModal
        open={isImportCsvOpen}
        onClose={() => { setIsImportCsvOpen(false); setReimportSourceId(null); }}
        minimumCoveragePercent={draftSettings.customSourceMinimumCoverage ?? 25}
        allowNameFallback={draftSettings.allowCustomNameFallback ?? true}
        onFallbackSettingsChange={({
          allowCustomNameFallback,
          minimumCoveragePercent,
        }) => {
          setDraftSettings((prev) => ({
            ...prev,
            allowCustomNameFallback,
            customSourceMinimumCoverage: minimumCoveragePercent,
          }));
        }}
        onImported={({ headers, rows, playerType, label, resolution }) => {
          if (putBack?.current) return;
          const list = getCsvList();
          const id = reimportSourceId ?? createCustomCsvId(list);
          const next = [
            ...list.filter((entry) => entry.id !== id),
            {
              id,
              label,
              playerType,
              headers,
              rows,
              resolution: {
                ...resolution,
                lastUpdated: resolution.lastUpdated || Date.now(),
              },
            },
          ];
          // Enable the imported source only for the chosen player groups.
          const skater = playerType === "goalie" ? sourceControls : {
            ...sourceControls, [id]: sourceControls[id] || { isSelected: true, weight: 1 },
          };
          const goalie = playerType === "skater" ? goalieSourceControls : {
            ...goalieSourceControls, [id]: goalieSourceControls[id] || { isSelected: true, weight: 1 },
          };
          if (!setCsvList({ rows: next, skater, goalie })) return;
          setReimportSourceId(null);
          setCustomCsvLabel(label);
        }}
      />

      <ComparePlayersModal
        open={suggestedCompareOpen}
        onClose={() => setSuggestedCompareOpen(false)}
        selectedIds={suggestedCompareIds}
        allPlayers={allPlayers}
        leagueType={draftSettings.leagueType || "points"}
      />
    </main>
  );
};

export default DraftDashboard;
