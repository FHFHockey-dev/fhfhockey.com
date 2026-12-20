import type { ContributionAllowedUses, ContributionExclusion, ContributionParticipation, ContributionSource, AnyForecastCalendarPolicy, ResolvedContribution } from "../player-forecasts/contributions";
import type { RsoTargetUseBinding, RsoUsePolicyManifest } from "../player-forecasts/rsoUseResolver";
import type { GameExpectationPowerPlayRole } from "../player-forecasts/gameExpectations";
export type ForecastExclusionReason = ContributionExclusion | "canary_excluded" | "discovery_timeout"
  | "discovery_failed" | "incomplete_refresh" | "eligibility_unverified" | "game_mismatch"
  | "invalid_cutoff" | "no_usable_target" | "conflicting_forecast";
export type ForecastDiscoveryExclusion = { gameId: string; playerId?: string; targetKey?: string; reasons: ForecastExclusionReason[] };
export type ForecastOpportunityExclusion = { gameId: string; playerId: string; targetKey: string; reasons: ForecastExclusionReason[] };
/** Provider-neutral, serializable in-season planning contracts. No access-tier inputs. */
export type PlanningContext = {
  provider: "manual" | "yahoo" | "fantrax";
  seasonId: number;
  leagueId: string;
  teamId: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  asOf: string;
};
export type SourceEvidence = {
  source: string;
  asOf: string | null;
  completeness: "complete" | "partial" | "unknown";
  seasonId: number | null;
  limitations: string[];
  /** Forecasts only, from the interim FORGE bridge: which edition serves each scheduled date (forge-gate-fix-20261219). */
  editions?: ForecastEditionState[];
};
/** current: issued on today's slate date; pending: yesterday's edition, today's run has not run for the date yet;
 * last_good: an older good edition serves the date and today's update has not arrived; held / failed: today's update was
 * held or failed, so the last good edition (issuedAt) serves the date; unknown: whether today's update was held or failed
 * could not be read; unavailable: no good edition. heldAt / failedAt: when that update started (also on unavailable dates). */
export type ForecastEditionState = { date: string; state: "current" | "pending" | "last_good" | "held" | "failed" | "unknown" | "unavailable";
  issuedAt: string | null; heldAt?: string; failedAt?: string };
export type PlayerAvailability = "free_agent" | "waivers" | "rostered" | "manager_available" | "unknown";
export type PlanningPlayer = {
  nhlTeamId?: number;
  rosterRevision?: string;
  id: string;
  nhlId: number | null;
  providerId?: string | null;
  /** A provider roster player with no unique canonical identity (RSO ticket 2a): he keeps his roster spot, has no team
   * and so no counted games, and is never an automatic drop. Planning proceeds around him as a named gap. */
  identityGap?: true;
  name: string;
  teamAbbreviation: string | null;
  eligiblePositions: string[];
  eligibilityVerified?: boolean;
  playerClass: "skater" | "goalie";
  availability: PlayerAvailability;
  ownership: number | null;
  /** Ownership provenance (R7/W2). `ownership` stays the fresh value only; this also carries a stale last-known observation. */
  ownershipEvidence?: { value: number | null; observedOn: string | null; provider: "yahoo" | null; status: "fresh" | "stale" | "unknown" };
  canDrop: boolean | null;
  holdValue: number | null;
  reserveEligibility: Array<"IR" | "IR+" | "NA">;
  waiverClearsAt?: string | null;
  form?: { label: string; games: number; points: number; includedInForecast: boolean | null };
  /** Box-score sums over the last (up to 10) played games, keyed by scoring stat; league weights apply client-side.
   * A hint only. A mapped key absent from `stats` summed to 0; null means a game was missing it. */
  recentTotals?: { games: number; stats: StatLine };
  /** The same sums over the last (up to 5) played games, for the candidate card's box score; same zero/null rules. */
  lastFive?: { games: number; stats: StatLine };
  /** Line (L1–L4) or defence pair (D1–D3) and power-play unit (PP1/PP2) in the player's team's newest charted game; absent when
   * the player was not in that lineup. `stale` when that game is over a week old or older than his last played game. */
  deployment?: { line: string | null; powerPlayUnit: number | null; asOf: string; stale: boolean };
  /** Provider injury designation (e.g. Yahoo IR, IR-LT, O, DTD); absent when healthy or unknown. */
  injury?: { status: string; label: string; note: string | null } | null;
  /** Yahoo's daily goalie designation from today's roster read; null when Yahoo has not set one, absent when unread. */
  startingStatus?: ProviderStartingStatus | null;
};
/** Yahoo's "Starting" / "Not Starting" mark for one date, and when the roster carrying it was read. */
export type ProviderStartingStatus = { source: "yahoo"; date: string; isStarting: boolean; observedAt: string };
export type RosterEntry = {
  playerId: string;
  position: "active" | "bench" | "IR" | "IR+" | "NA";
};
export type PlanningGame = {
  scheduleRevision?: string;
  id: string;
  date: string;
  startsAt: string | null;
  teamAbbreviation: string;
  opponent: string;
  home: boolean;
  status: "scheduled" | "live" | "final" | "postponed" | "cancelled";
};
export type StatLine = Record<string, number | null>;
/** Public whitelist of the immutable schedule and roster identity used when FORGE issued a row. */
export type PlanningIssuedContext = {
  version: "forge-issued-context-v1";
  playerId: string;
  gameId: string;
  nhlPlayerId: number;
  seasonId: number;
  teamId: number;
  scheduledAt: string;
  scheduleRevision: string;
  rosterRevision: string;
  observedAt: string;
  scheduleSourceUpdatedAt: string | null;
  scheduleFetchedAt: string | null;
  identityUpdatedAt: string | null;
  membershipCreatedAt: string[];
};
export type GameForecast = {
  issuedContext?: PlanningIssuedContext;
  /** Opaque fingerprint of retained source reads; not a substitute for their cutoff timestamps. */
  sourceWatermark?: string;
  allowedUses?: ContributionAllowedUses;
  targetAllowedUses?: Record<string, ContributionAllowedUses>;
  rsoTargetBindings?: Record<string, RsoTargetUseBinding>;
  /** The stable producer identity RSO reviews bind: the row's validated FORGE model identity `codeVersion`, the verified
   * producer closure (TJ D3 as amended 2026-11-21). Unlike `modelVersion` (the deploy SHA), it survives deploys that leave
   * the producer unchanged. Absent on rows issued before the fix, which are never reviewable. */
  producerCodeVersion?: string;
  assignmentStats?: StatLine;
  sourceKind?: "detailed" | "baseline" | "blended";
  conditionalStats?: StatLine;
  tieBreakStats?: StatLine;
  appearanceProbability?: number | null;
  /** Explicit unknown deployment; PPP production does not establish a PP unit. Optional for older snapshots. */
  powerPlayRole?: GameExpectationPowerPlayRole;
  /** Separately admitted modeled start metadata; never weights appearance-conditioned means. */
  startParticipation?: ContributionParticipation;
  contributions?: Record<string, ResolvedContribution>;
  cutoffAt?: string;
  expiresAt?: string;
  playerId: string;
  gameId: string;
  stats: StatLine;
  /** Stats are unconditional expected contributions; never multiply them twice. */
  conditioning: "unconditional";
  startProbability: number | null;
  confirmedStart: boolean;
  revisionId: string;
  issuedAt: string;
  modelVersion: string | null;
  limitations: string[];
};
export type AcquisitionPeriod = {
  id: string;
  start: string;
  end: string;
  remaining: number | null;
  source: "provider" | "manager" | "unknown";
  /** Optional display/edit zone; start/end remain exact instants used by the planner. */
  timeZone?: string;
  /** Weekly lineup lock, independently specified from acquisition resets. */
  lineupLockAt?: string | null;
  /** The provider sets no weekly add limit; `remaining` is then a non-binding planning bound, shown as "No limit". */
  unlimited?: true;
};
export type ScoringCategory = {
  key: string;
  direction: "higher" | "lower";
  numerator?: string;
  denominator?: string;
  multiplier?: number;
};
export type LeagueRules = {
  lineupMode: "daily" | "weekly" | "unsupported";
  rosterSlots: Record<string, number>;
  /** Independent lineup windows; acquisition resets do not establish lineup locks. */
  lineupPeriods?: Array<{ id: string; start: string; end: string; lockAt: string | null }>;
  acquisitionTiming: "same_day" | "next_day" | "unknown";
  acquisitionCost: number | null;
  waivers?: { mode: "priority" | "budget" | "unknown"; remainingBudget: number | null };
  periods: AcquisitionPeriod[];
  scoring: { mode: "points" | "categories"; weights: Record<string, number>; categories: ScoringCategory[] };
  goalieMinimum: {
    required: number | null;
    credited: number | null;
    /** Period for which required and credited are authoritative; end is exclusive. */
    periodStart?: string | null;
    periodEnd?: string | null;
    counts: "starts" | "appearances" | "unknown";
    penalty: "lose_goalie_categories" | "lose_goalie_points" | "none" | "unknown";
  };
  unsupported: string[];
};
export type LockedAssignment = {
  date: string; playerId: string; slotId: string | null;
  /** Untagged provider snapshot rows retain their legacy authority; manager rows are simulation intent. */
  source?: "provider" | "manager";
};
/** The provider's recorded lineup for an elapsed day: display only, never a planner input or lock. */
export type PastLineup = {
  date: string; source: "yahoo";
  /** `position` is the provider's selected position (BN, IR+ ...); `slotId` is the active slot it maps to. `points` is the
   * player's actual fantasy points that night (points leagues; null when unknown, absent when not computed). */
  entries: Array<{ playerId: string | null; name: string; position: string; slotId: string | null; points?: number | null }>;
};
export type AcquisitionEvidence = {
  source: string;
  fetchedAt: string;
  asOf: string | null;
  counter: { present: boolean; coverageType: string | null; coverageWeek: number | null;
    reportedValue: string | number | boolean | null; used: number | null };
  limit: { present: boolean; reportedValue: string | number | boolean | null; verified: boolean; unlimited?: boolean };
  period: { week: number | null; startDate: string | null; endDate: string | null; containsHorizon: boolean };
  remaining: number | null;
  limitations: string[];
};
export type PlanningSnapshot = {
  acquisitionEvidence?: AcquisitionEvidence;
  matchupWeeks?: PlanningData["matchupWeeks"];
  baselineSources?: ContributionSource[];
  participationSources?: ContributionParticipation[];
  forecastManifest?: ForecastManifest;
  /** Internal duplicate-input diagnostics, kept with the evaluated snapshot only. */
  forecastInputExclusions?: ForecastDiscoveryExclusion[];
  id: string;
  context: PlanningContext;
  players: PlanningPlayer[];
  roster: RosterEntry[];
  games: PlanningGame[];
  forecasts: GameForecast[];
  rules: LeagueRules;
  lockedAssignments: LockedAssignment[];
  pastLineups?: PastLineup[];
  realized: StatLine;
  /** teamName/points/projectedPoints come from Yahoo's matchup scoreboard; null when Yahoo did not report them. */
  opponent: { roster: RosterEntry[]; realized: StatLine; remaining: StatLine | null;
    teamName?: string | null; points?: number | null; projectedPoints?: number | null } | null;
  evidence: Record<string, SourceEvidence>;
};
/** Statistical resolution also serves diagnostics without inventing league rules. */
export type ContributionPlanningSnapshot = Pick<PlanningSnapshot,
  "players" | "games" | "forecasts" | "baselineSources" | "participationSources" | "forecastManifest" | "forecastInputExclusions"> & {
  context: Pick<PlanningContext, "seasonId" | "asOf" | "startDate" | "endDate">;
};
export type PlanStep = {
  id: string;
  type: "add" | "drop" | "reserve";
  playerId: string;
  dropPlayerId?: string;
  reservePosition?: "IR" | "IR+" | "NA";
  at: string;
  effectiveAt: string;
  conditional: boolean;
  waiverSpend?: number | null;
  dependsOn: string[];
};
export type PlanIntent = {
  revision: number;
  steps: PlanStep[];
  protectedPlayerIds: string[];
  excludedPlayerIds: string[];
  goalieCoverage: "accept_risk" | "cover";
  goalieWindow: "early" | "late" | "any";
  goalieSplit: "mon_thu" | "mon_wed";
  alternativeCount: 5 | 10 | 20;
  /** Manager's lineup goal: most starts, best projected points, or "auto" (default: points when projections qualify). */
  objective?: "auto" | "agp" | "outcome";
};
export type PlanningObjective = "agp" | "outcome";
export type PlanningAssignment = {
  date: string;
  playerId: string;
  gameId: string;
  slotId: string;
  locked: boolean;
};
export type BenchDecision = {
  date: string;
  playerId: string;
  gameId: string;
  reason: "locked_bench" | "locked_capacity" | "weekly_lock" | "ineligible" | "unresolved_quality" | "negative_value"
    | "whole_lineup_scoring" | "schedule_capacity" | "lower_lineup_value" | "equal_lineup_value"
    | "category_tradeoff" | "minimum_priority" | "decision_unresolved" | "explanation_incomplete";
  value: number | null;
  competingPlayerIds: string[];
  evidence?: {
    startDate: string;
    endDate: string;
    lineupMode: "daily" | "weekly" | "unsupported";
    scoreBasis: "points_assignment" | "category_outcomes" | "category_assignment";
    selectedScore: number;
    withPlayerScore: number;
    manifestId: string;
    slotChanges: Array<{ date: string; slotId: string; selectedPlayerId: string | null; withPlayerId: string | null }>;
    categories: Array<{ key: string; selected: number | null; withPlayer: number | null;
      opponent: number | null; selectedResult: string; withPlayerResult: string }>;
    goalie?: { counts: "starts" | "appearances" | "unknown"; credited: number | null; required: number | null;
      selectedProjected: number | null; withPlayerProjected: number | null };
    sources: Array<{ playerId: string; kinds: string[]; revisionIds: string[];
      participation?: Array<{ gameId: string; basis: "start" | "appearance"; probability: number | null; confirmed: boolean }> }>;
  };
};
export type PlanEvaluation = {
  /** Internal lineup score; not approved projected totals or an acquisition comparison. */
  assignmentValue?: number | null;
  comparisonEligible?: boolean;
  /** Points leagues (W1 P0 #27, TJ 2026-11-12): the lineup's known part and the active player-games whose value is
   * unknown (`playerId:gameId`, sorted). Two plans compare on the known part only when their unknown active plays are
   * identical and the unknown-valued roster players (`unknownPlayerIds`, active or not) are the same, so the same
   * unknown contribution cancels; read it through `comparablePointsDelta`. Null when even the
   * known part can't be priced. */
  knownComparison?: { knownValue: number; unknownActive: string[]; unknownPlayerIds: string[] } | null;
  /** The per-player evidence gate (decisions 3, 47): roster players with a remaining game in range whose value is
   * unknown (any play lacking a priced, comparison-approved forecast), sorted. Never automatic drops. */
  valueUnknownPlayerIds?: string[];
  /** Exact sanitized resolved inputs used for these assignments. */
  forecastInputs?: GameForecast[];
  forecastManifestId?: string;
  recommendation?: {
    eligible: boolean;
    mode: "quality" | "schedule_capacity";
    reasons: string[];
    exclusions?: BenchDecision[];
    unresolved: Array<{ date: string; playerId: string; gameId: string; missingTargets: string[]; reasons?: ForecastExclusionReason[] }>;
    coverage?: { requiredCount: number; assignmentEligibleCount: number; totalsEligibleCount: number;
      comparisonEligibleCount: number; exclusions: ForecastOpportunityExclusion[] };
    explanationStatus?: "complete" | "partial";
  };
  /** How the lineup was chosen: quality values under assignment permission, or schedule capacity without them. */
  selectionMethod?: "quality" | "schedule_capacity";
  objective: PlanningObjective;
  steps: PlanStep[];
  legal: boolean;
  budgetVerified: boolean;
  assignments: PlanningAssignment[];
  scheduledGames: number;
  activeGames: number;
  benchGames: number;
  projectedValue: number | null;
  projectedStats: StatLine;
  categoryResults: Array<{ key: string; own: number | null; opponent: number | null; result: "win" | "tie" | "loss" | "unknown" }>;
  goalie: { minimumSatisfied?: boolean | null; credited: number | null; confirmed: number; projected: number | null;
    /** Expected starts from this plan's active goalie assignments; null when a start probability is missing. */
    expectedStarts?: number | null; required: number | null; risk: boolean };
  acquisitions: Record<string, number>;
  limitations: string[];
};
/** One ranked player for a streaming leg's day window. `points` is projected fantasy points over the games he would
 * start in it; options rank by that projection alone (decisions 2, 48). `recentPointsPerGame` (league-scored FPts/G over the
 * last 10 played) is context only and never orders options. */
export type StreamingOption = { playerId: string; games: number; gameDates: string[]; points: number | null;
  recentPointsPerGame: number | null; recentGames: number | null;
  /** A conditional waiver claim: the league date he clears waivers. Absent for free agents. */
  waiverClearsOn?: string };
/** One add in a stream spot: the streamer is effective from `startDate` and held through `endDate` (inclusive). */
export type StreamingLeg = { spot: number; step: PlanStep; actionDate: string; startDate: string; endDate: string;
  playerId: string; dropPlayerId: string; games: number; gameDates: string[]; points: number | null; options: StreamingOption[] };
/** A day-by-day add chain over one or two roster spots, certified by the plan evaluator. */
export type StreamingChain = { spots: 1 | 2; legs: StreamingLeg[]; steps: PlanStep[]; evaluation: PlanEvaluation;
  netGames: number; netPoints: number | null;
  /** Net projected FPts over the certified lineup's remaining assignments that ranks chains (no recent-form blend,
   * decisions 2, 48); null when any is unknown. */
  netScore?: number | null; addsUsed: number; addsAvailable: number };
/** The league's goalie-start minimum as the no-move plan stands: projected starts (credited plus expected) and whether it is met.
 * `cover` is the manager's goalie coverage choice: only then do chains that meet it rank first. */
export type StreamingGoalieMinimum = { required: number; baseline: number | null; met: boolean; cover: boolean };
export type StreamingPlan = { policyVersion: "rso-stream-v1"; recommended: 1 | 2 | null; chains: StreamingChain[]; limitations: string[];
  /** Present when the league has a goalie minimum with a penalty; with `cover`, chains that meet it rank first. */
  goalieMinimum?: StreamingGoalieMinimum };
export type PlanningResult = {
  /** Deterministic streaming chains (best one-spot, and the best two-spot split when it adds more). */
  streaming?: StreamingPlan;
  snapshotId: string;
  intentRevision: number;
  baseline: PlanEvaluation;
  noMoveAgp: PlanEvaluation;
  noMoveOutcome: PlanEvaluation;
  selected: PlanEvaluation;
  alternatives: PlanEvaluation[];
  scheduleFits?: Array<{ teamAbbreviation: string; positions: string[]; playerIds: string[]; addedGames: number; dates: string[] }>;
  /** Legal prefix plans if a selected conditional claim fails before later dependent legs. */
  noClaimContinuations?: Array<{ claimStepId: string; evaluation: PlanEvaluation }>;
  search: { policyVersion?: "rso-search-v2" | "rso-search-v3"; evaluated: number; candidates: number; maxDepthReached?: number; complete: boolean; elapsedMs: number; limitations: string[];
    benchEvidence?: { policyVersion: "rso-bench-v1"; evaluated: number; maxEvaluations: number;
      complete: boolean; workQuotaReached: boolean; timeLimitReached: boolean } };
};
export type RevisionProposal = {
  snapshotId: string;
  intentRevision: number;
  issues: Array<{ stepId: string | null; message: string }>;
  suggestedSteps: PlanStep[] | null;
};
export type ProviderCapabilities = {
  roster: boolean; availability: boolean; rules: boolean; matchup: boolean; acquisitions: boolean;
  limitations: string[];
  /** Always-on provider diagnostics; informational, not review items. Optional for older saved backups. */
  diagnostics?: string[];
};
export type PlanningData = {
  baselineSources?: ContributionSource[];
  participationSources?: ContributionParticipation[];
  forecastManifest?: ForecastManifest;
  matchupWeeks?: Array<{ gameKey: string; week: number; startDate: string; endDate: string }>;
  players: PlanningPlayer[];
  games: PlanningGame[];
  forecasts: GameForecast[];
  evidence: Record<string, SourceEvidence>;
};
export type ForecastManifest = {
  version: "planning-forecasts-v1";
  rsoUsePolicy?: RsoUsePolicyManifest;
  /** Omitted only for retained legacy snapshots. */
  calendarPolicy?: AnyForecastCalendarPolicy;
  /** Opaque accepted-event receipt hash; null means no verified receipt set. */
  acceptedNewsRevision?: string | null;
  id: string;
  seasonId: number;
  asOf: string;
  scheduleRevision: string;
  rosterRevision: string;
  issuedRevisionIds: string[];
  participationRevisionIds?: string[];
  participationChecksum?: string | null;
  baselineChecksum: string | null;
  requiredOpportunities: number;
  forecastedOpportunities: number;
  exclusionCounts: Record<string, number>;
  /** Bounded discovery failures; omitted player/target applies to that game. */
  exclusions?: ForecastDiscoveryExclusion[];
};
export type ManagerRuleOverrides = Omit<Partial<LeagueRules>, "scoring" | "goalieMinimum"> & {
  scoring?: Partial<LeagueRules["scoring"]>;
  goalieMinimum?: Partial<LeagueRules["goalieMinimum"]>;
  /** League time zone the manager confirmed; Yahoo does not report one. */
  timeZone?: string;
  /** Provider rule notes the manager confirmed, by exact text; a changed note asks again. */
  confirmedRuleNotes?: string[];
};
export type PlanningWorkspace = {
  version: 1;
  context: PlanningContext;
  rules: LeagueRules;
  /** Explicit manager-entered values; applied only where provider rules are unverified or missing. */
  managerRuleOverrides?: ManagerRuleOverrides;
  roster: RosterEntry[];
  /** Manager-entered assignments used when a current weekly lineup is locked. */
  lockedAssignments?: LockedAssignment[];
  intent: PlanIntent;
  manualPlayers: PlanningPlayer[];
  unresolvedNames: string[];
  realized: StatLine;
  opponent: PlanningSnapshot["opponent"];
};
