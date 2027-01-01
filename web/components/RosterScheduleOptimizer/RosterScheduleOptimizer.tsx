import { categoryLabel } from "lib/rosterScheduleOptimizer/categoryFormat";
import Link from "next/link";
import { forecastFreshnessNote } from "lib/rosterScheduleOptimizer/forecastFreshness";
import { PROVIDER_SYNC_UPSELL } from "lib/integrations/providerSyncAccess";
import { expandBridgeForecasts, packPlanningSnapshots, unpackPlanningSnapshots } from "lib/rosterScheduleData/bridgeForecastWire";
import { Fragment, type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fromZonedTime } from "date-fns-tz";
import { useAuth } from "contexts/AuthProviderContext";
import { useRosterPlanning, useRosterPlanningSession, type RosterPlanningOptions } from "hooks/useRosterPlanning";
import { useYahooEligibility, YAHOO_ELIGIBILITY_READ_LIMIT } from "hooks/useYahooEligibility";
import { cachedYahooPlayer } from "lib/rosterScheduleOptimizer/yahooEligibility";
import { comparePlanSensitivity } from "lib/player-forecasts/planComparison";
import { capacityPlanningSnapshot } from "lib/rosterScheduleOptimizer/currentPlanningRead";
import { contributionLedger, startsLeft } from "lib/rosterScheduleOptimizer/contributionLedger";
import { deviceStorage, storageAdvice, tabStorage, weekStorage } from "lib/rosterScheduleOptimizer/deviceStorage";
import { goalieNet, goalieStartsShort, goalieStartsText, netStarts, startChance, startCounts } from "lib/rosterScheduleOptimizer/startCounts";
import { gameForecastPointsReader, hasKnownPointsComparison, injuredOutPointsReader, injuredOutWeek, latestEquivalentActionAt, playerRangeProjections } from "lib/rosterScheduleOptimizer/planning";
import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import { currentLineupLocks } from "lib/rosterScheduleOptimizer/lineupLocks";
import { datesBetween, inDisputedAddReset, planningDay, planningDayEnd, planningDayStart, undatedGameCutoff } from "lib/rosterScheduleOptimizer/planningDates";
import { dayTurnText } from "lib/rosterScheduleOptimizer/turnTimes";
import { acquisitionEffectiveAt } from "lib/rosterScheduleOptimizer/planningTimeline";
import { reconcileIntent } from "lib/rosterScheduleOptimizer/reconciliation";
import { supplementProviderRules, withoutSupersededWeekEntries, type SupersededKey } from "lib/rosterScheduleOptimizer/providerRules";
import { planningInputIssues, rememberInputConfirmation, verifiedUnlimitedAcquisitions, type PlanningInputIssue } from "lib/rosterScheduleOptimizer/inputReadiness";
import { forgetLeagueConfirmation, leagueConfirmationItems } from "lib/rosterScheduleOptimizer/leagueConfirmations";
import { useLeagueSettings } from "lib/rosterScheduleOptimizer/leagueSettingsAccount";
import { IF_MINIMUM_REACHED, comparablePointsDelta, gainIsConditional, partialNet } from "lib/rosterScheduleOptimizer/pointsComparison";
import type { LeagueRules, LockedAssignment, ManagerRuleOverrides, PlanEvaluation, PlanIntent, PlanStep, PlanningAssignment, PlanningData, PlanningGame, PlanningPlayer, PlanningSnapshot, PlanningWorkspace, ProviderCapabilities, RevisionProposal } from "lib/rosterScheduleOptimizer/planningTypes";
import { acquirePreservationWriter, alignAccountResets, assertPreservedKeys, capturePreservation, contextStorageKey, datesText, preservationChecksum, preservationJson, preservationKeys, readPreservedKeys, restorePreservedKeys, validatePreservation, withWorkspaceWriter, WorkspaceWriterBusy, WORKSPACE_PRESERVATION_JOURNAL, type PreservedKey, type PreservationProvider, type WorkspacePreservation, currentPlanningRange, currentProviderPeriod, planningRangeEnded, moveToPlanningRange, stampManualEdit, clearedWeekNotice, anonymousWorkspace, defaultWorkspace, migrateLegacyWorkspace, readWorkspace, readWorkspaceHistory, resolveImportedNames, retainedScheduleSnapshot, retainProviderInputs, workspaceContextKey, writeWorkspace, WORKSPACE_HISTORY_LIMIT, prepareAccountWorkspaceSave, SHARED_FORECAST_SAVE_NOTE } from "lib/rosterScheduleOptimizer/workspace";
import supabase from "lib/supabase/client";
import styles from "./RosterScheduleOptimizer.module.scss";
import ForecastEvidence, { forecastSummary } from "./ForecastEvidence";
import BenchDecisions from "./BenchDecisions";
import CandidateBrowser from "./CandidateBrowser";
import OptimizeLineup from "./OptimizeLineup";
import TonightLineup from "./TonightLineup";
import { clearShownLineups, confirmAssumed, readShownLineups, recordShownLineup, shownLineupsKey, startedLineup } from "lib/rosterScheduleOptimizer/shownLineups";
import BenchDays from "./BenchDays";
import SlotWeekGrid, { lastName } from "./SlotWeekGrid";
import PlanDayCards from "./PlanDayCards";
import { moveName, partialNetText, startsNet } from "./planGrid";
import { dayText } from "./TodayMoves";
import { lineupGapReport } from "lib/rosterScheduleOptimizer/lineupGaps";
import { dtdReserves, withoutHealthyReserves } from "lib/rosterScheduleOptimizer/healthyReserves";
import { dropEligible, HIGH_DEMAND_OWNERSHIP_PCT, highDemandOwnershipLabel, knownOwnership, ownershipLabel, providerListsOut, reservedPlayerIds, retentionCaution, userMarkedDrop } from "lib/rosterScheduleOptimizer/retention";
import AcquisitionPeriodTimes from "./AcquisitionPeriodTimes";
import CategoryGains, { CategoryGuide } from "./CategoryGains";
import { categoryGuidance, categoryShortlist } from "lib/rosterScheduleOptimizer/categoryGuidance";
import type { CandidateComparison } from "lib/rosterScheduleOptimizer/candidatePlanMetrics";
import CompactSchedule, { defaultScheduleDate, scheduleWeek } from "./CompactSchedule";
import RosterContribution from "./RosterContribution";
import RosterPlayerRow from "./RosterPlayerRow";
import { carryDropMarks, choosePlan, chosenDrops, dropMarked } from "./dropMarks";
import { carryKeep, keptPlayers, tickDrop, tickKeep, withKeep } from "./keepMarks";
import HealthyReserveAlert from "./HealthyReserveAlert";
import { openStartingSlots } from "lib/rosterScheduleOptimizer/lineupUtilization";
import Lvrp from "./Lvrp";
import PlanSearchStatus from "./PlanSearchStatus";
import MatchupContinues from "./MatchupContinues";
import NewerCopy from "./NewerCopy";
import { keepPlan, keptPlan, newerCopy } from "lib/rosterScheduleOptimizer/newerCopy";
import { accountSaveId, accountSlot, keepLastOpened, mayLeaveCopies, newerStoredPlan, nothingEntered, offeredAccountSave, parkedPlan, parkPlan, planDifferences, planIsStored, plansInOtherZones, replacedBySave, samePlan, seeCopies, seeOtherZone, seePlan, settledSaves, settlePutAside, storedApart, type AccountSave, type SeenPlans } from "lib/rosterScheduleOptimizer/newerPlan";
import NewerPlan from "./NewerPlan";
import DateField from "./DateField";
import SettingsPanel, { type SettingRow } from "./SettingsPanel";
import TrySwap, { type SwapTrial } from "./TrySwap";
import { chosenFor, nextWithin } from "lib/rosterScheduleOptimizer/movePreview";
import ChosenMoves, { SUGGESTED_NOT_SAVED } from "./ChosenMoves";
import type { NextDrop } from "lib/rosterScheduleOptimizer/nextDrop";
import type { PlanGrid } from "./planGrid";
import { SignInChanged } from "./signInChanged";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { savedMatchup } from "lib/rosterScheduleOptimizer/workspace";
import { canCorrectWeek, correctFinishedWeek, weekCorrectedAt } from "lib/rosterScheduleOptimizer/weekCorrection";
import { continueMatchup, dismissMatchupTurn, holdsMatchup, keepMatchupBeforeTurn, markMatchupContinued, matchupBeforeContinuing, matchupToContinue, planIsKept, reopenMatchupTurn, withInputsOf, type MatchupChoice, type MatchupPart } from "lib/rosterScheduleOptimizer/matchupTurn";
import StreamingItinerary, { firstDayDrops } from "./StreamingItinerary";
import InfoTooltip from "./InfoTooltip";
import NextStepLine from "./NextStepLine";
import { nextStep, type Note, type Waiting } from "./nextStep";
import { FANTRAX_ROSTER_LOAD_UI, FantraxRosterLoader, type FantraxRequest } from "./FantraxRosterLoader";
import { applyFantraxRosterCsv, fantraxCsvDestinationBlock, FANTRAX_ROSTER_CSV_MAX_BYTES, parseFantraxRosterCsv, type FantraxCsvResult } from "lib/rosterScheduleOptimizer/fantraxRosterCsv";
import UnpricedStarts from "./UnpricedStarts";
import { missingValueReader, playerMissingValue, unpricedStarts, unprojectedSentence, unprojectedStatText } from "lib/rosterScheduleOptimizer/missingValues";
import DropBlockerReasons, { blockerLines } from "./DropBlockerReasons";
import PlanNotes from "./PlanNotes";
import { useCrowdedBar } from "./crowdedBar";
import TeamScheduleContext, { teamScheduleContext } from "./TeamScheduleContext";
import { conflictSummary, hasSettingConflicts, supersededSummary, withoutConflicts } from "./providerConflicts";
import PlanFromSlider, { type PlanFrom } from "./PlanFromSlider";
import { useCanonicalSchedule } from "./canonicalSchedule";

type Access = { eligible: boolean; capabilities: string[]; expiresAt?: string | null; grantingSources?: string[] };
type RequestFeedback = NonNullable<PreservationProvider["refresh"]>;
const PROVIDER_REFRESH_INTERVAL = 5 * 60_000;
const ACCESS_CHECK_TIMEOUT = 15_000;
const OFFLINE_TEXT = "You are offline. Reconnect to refresh provider inputs; your selected plan is preserved.";
// Fantrax links in Account settings, but its in-season roster feed is not qualified: the provider route answers 409.
// Until it is, RSO offers no sync for Fantrax and points to the Manual roster instead.
const FANTRAX_SYNC_UNAVAILABLE = "Fantrax roster sync isn't available yet. Your Account link is unchanged. Load your roster under Source: Manual, then Add roster.";
/** A request that never reached the server. Browsers can misreport navigator.onLine, so only this means offline. */
class NetworkFailure extends Error { constructor() { super(OFFLINE_TEXT); this.name = "NetworkFailure"; } }
type ProviderRefreshSchedule = NonNullable<PreservationProvider["schedule"]>;
type AccountRecord = { workspace: PlanningWorkspace; snapshot: PlanningSnapshot | null; version: number; updatedAt: string };
type Tab = "itinerary" | "roster" | "candidates" | "matchup";
/** Planner Setup tabs (TJ 2026-12-19 layout brief), in reading order. */
const SETTING_GROUPS = [["week", "This week"], ["league", "League rules, set once"], ["data", "Data"]] as const;
/** Links from before the settings panel name one of the old tabs. */
const SETTING_LINKS: Record<string, string> = { workspace: "team", league: "scoring", acquisitions: "adds", locks: "locks", filters: "dates" };
type OwnTeam = { id: string; external_league_id: string; team_name: string; provider: string; team_metadata: unknown; external_leagues?: { league_name: string | null } | null };
/** Where one part of the planner stands, and the way on. */
type SetupStep = { id: string; label: string; done: boolean; status: string; action?: { label: string; href?: string; onSelect?: () => void; disabled?: boolean } };
const message = (error: unknown) => error instanceof Error ? error.message : "Request failed.";
export function requestErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string" && error.message.trim()) return error.message;
  return fallback;
}
/** About two seconds of waiting for another tab to finish storing. */
const WRITER_RETRIES = 40;
const STILL_SAVING = "Another RSO tab is saving, so this plan stayed open. Try again in a moment.";
/** Sign-in headers only while the browser's session is still the person this page shows: another tab can change it first. */
async function accountHeaders(principalId: string, nothing = "nothing was saved"): Promise<Record<string, string>> {
  const { data: { session }, error } = await supabase.auth.getSession();
  // A due refresh that can't reach the server also answers with no session; the sign-in is still stored.
  if (!session && isAuthRetryableFetchError(error)) throw new Error(`We couldn't confirm your sign-in, so ${nothing}. Check your connection.`);
  if (!session?.access_token) throw new SignInChanged(`Your session expired, so ${nothing}. Sign in again to continue.`);
  if (session.user?.id !== principalId) throw new SignInChanged(`You're signed in to a different account now, so ${nothing}. Refresh the page to continue.`);
  return { Authorization: `Bearer ${session.access_token}` };
}
const dateLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** League time zones by plain name (TJ 2026-12-06); the value stays the IANA id the planner uses. */
const LEAGUE_TIME_ZONES = [["Eastern", "America/New_York"], ["Central", "America/Chicago"], ["Mountain", "America/Denver"], ["Arizona", "America/Phoenix"],
  ["Pacific", "America/Los_Angeles"], ["Alaska", "America/Anchorage"], ["Hawaii", "Pacific/Honolulu"], ["Atlantic", "America/Halifax"], ["Newfoundland", "America/St_Johns"]] as const;
const zoneLabel = (zone: string) => LEAGUE_TIME_ZONES.find(([, id]) => id === zone)?.[0] ?? `${zone.split("/").pop()!.replace(/_/g, " ")} time`;
/** The zone as words in a sentence: "Eastern time", "Stockholm time". */
const zoneTime = (zone: string) => { const label = zoneLabel(zone); return label.endsWith(" time") ? label : `${label} time`; };
// 20262027 reads as "2026–27".
const weekdayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" });
/** The command bar's range: the week stepper beside it already names the week, so the weekdays are dropped. */
const shortDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
/** Every day of the selected dates has ended (3:00 a.m. New York), so the plan is locked. The one switch for that lock: the
 * controls, every edit, storing and the notice all ask here. */
const CURRENT_WEEK_AGAIN = "press Current week to try again";
/** Dates a plan can be stored under: in order, and at most 367 days. */
const namesRange = ({ startDate, endDate }: PlanningWorkspace["context"]) => datesBetween(startDate, endDate).length > 0 && Date.parse(endDate) - Date.parse(startDate) <= 366 * 86_400_000;
const weekFinished = (workspace: PlanningWorkspace) => planningRangeEnded(workspace.context, new Date());
const actionTime = (value: string, timeZone: string) => new Intl.DateTimeFormat(undefined, { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value));
const periodName = (value: string, rules: LeagueRules) => rules.periods.find((period) => Date.parse(value) >= Date.parse(period.start) && Date.parse(value) < Date.parse(period.end))?.id ?? "period unknown";
// Only name a limit when league evidence identifies the exact allowance charged by this pickup.
function chosenAddPeriod(rules: LeagueRules, step: PlanStep, player: PlanningPlayer | undefined,
  context: PlanningWorkspace["context"]) {
  const at = Date.parse(step.at);
  const index = rules.periods.findIndex(row => Date.parse(row.start) <= at && at < Date.parse(row.end));
  const period = rules.periods[index];
  if (!period || !player) return null;

  // Mirror the timeline's inclusive start, exclusive end and provider reset dispute.
  const start = Date.parse(period.start), end = Date.parse(period.end);
  if (rules.periods.some((row, i) => {
    const from = Date.parse(row.start), until = Date.parse(row.end);
    return !(from < until) || inDisputedAddReset(row, step.at)
      || (i !== index && (row.id === period.id || (from < end && start < until)));
  })) return null;
  if (player.availability === "waivers") {
    const clears = acquisitionEffectiveAt({ rules, context }, player, step.at);
    const effective = Date.parse(step.effectiveAt);
    if (!step.conditional || !clears || !(start <= effective && effective < end && Date.parse(clears) <= effective)) return null;
  } else if (!["free_agent", "manager_available"].includes(player.availability) || step.waiverSpend != null) return null;

  return { index, period };
}

function emptyAddPeriod(rules: LeagueRules, step: PlanStep, player: PlanningPlayer | undefined,
  context: PlanningWorkspace["context"], provider: PlanningSnapshot | null, now: Date) {
  const cost = rules.acquisitionCost;
  if (cost === null || !Number.isSafeInteger(cost) || cost <= 0) return null;
  const chosen = chosenAddPeriod(rules, step, player, context);
  if (!chosen) return null;
  const { index, period } = chosen;
  if (period.remaining !== 0 || period.unlimited || !["manager", "provider"].includes(period.source)) return null;
  const start = Date.parse(period.start), end = Date.parse(period.end);
  const evidence = period.source === "provider" ? provider?.acquisitionEvidence : undefined;
  if (evidence && (evidence.remaining !== 0 || evidence.limit.unlimited || !evidence.limit.verified)) return null;
  const week = evidence?.limit.present && evidence.counter.present && currentProviderPeriod(provider, context, now);
  const weekly = week && week.startDate && week.endDate && start === Date.parse(planningDayStart(week.startDate))
    && end === Date.parse(planningDayEnd(week.endDate));
  return { index, unit: weekly ? "week" : null };
}
// The Yahoo producer's numeric-limit verified flag is false for no-limit leagues.
// Their unlimited flag is a league-settings fact, on the same scope-checked snapshot as the roster.
function currentYahooUnlimited(provider: PlanningSnapshot | null, context: PlanningWorkspace["context"]): boolean {
  const acquisition = provider?.acquisitionEvidence, roster = provider?.evidence.roster, settings = provider?.evidence.yahooLeagueRules;
  const receivedAt = Date.parse(provider?.context.asOf ?? "");
  // The producer checks transport freshness at the read, not at render. It separately permits
  // settings from the six-hour cache and league/team facts from the thirty-minute cache.
  const freshAtRead = (stamp: string | null | undefined, oldestMs: number) => {
    const age = receivedAt - Date.parse(stamp ?? "");
    return Number.isFinite(age) && age >= -120000 && age <= oldestMs;
  };
  const settingsAge = receivedAt - Date.parse(settings?.asOf ?? "");
  const teamAge = receivedAt - Date.parse(acquisition?.asOf ?? "");
  return Boolean(provider && context.provider === "yahoo" && provider.context.provider === "yahoo"
    && provider.context.leagueId === context.leagueId && provider.context.teamId === context.teamId
    && provider.context.seasonId === context.seasonId
    && acquisition?.source === "Yahoo team roster_adds and league current_week" && acquisition.limit.unlimited === true
    && acquisition.fetchedAt === provider.context.asOf && freshAtRead(acquisition.fetchedAt, 120000)
    && Number.isFinite(teamAge) && teamAge >= -120000 && teamAge < 30 * 60_000 + 120000
    && roster?.source === "Yahoo authorized current roster" && roster.completeness === "complete"
    && roster.seasonId === context.seasonId && freshAtRead(roster.asOf, 120000)
    && settings?.source === "Yahoo league settings and owned team metadata" && settings.seasonId === context.seasonId
    && Number.isFinite(settingsAge) && settingsAge >= 0 && settingsAge < 6 * 60 * 60_000);
}
export function chosenAddAllowanceDisplay(chosenAllowance: LeagueRules["periods"][number] | undefined,
  chosenCost: LeagueRules["acquisitionCost"], noAdds: boolean, provider: PlanningSnapshot | null,
  context: PlanningWorkspace["context"], _renderTime: Date): "unknown" | "unlimited_unconfirmed" | "known" | "insufficient" {
  if (chosenCost === null || !Number.isSafeInteger(chosenCost) || chosenCost < 0) return "unknown";
  if (!chosenAllowance && currentYahooUnlimited(provider, context)) return "unlimited_unconfirmed";
  if (chosenAllowance?.unlimited) {
    // This period is already in the current rules used by the planner. Do not impose a second clock.
    if (chosenAllowance.source === "unknown") return "unknown";
    return chosenAllowance.remaining === null ? "unlimited_unconfirmed"
      : Number.isFinite(chosenAllowance.remaining) && chosenAllowance.remaining >= 0 ? "known" : "unknown";
  }
  const unknown = !chosenAllowance || chosenAllowance.source === "unknown" || chosenAllowance.remaining === null
    || !Number.isFinite(chosenAllowance.remaining) || chosenAllowance.remaining < 0
    || chosenCost === null || !Number.isSafeInteger(chosenCost) || chosenCost < 0
    || (chosenCost > 0 && chosenAllowance.remaining === 0 && !chosenAllowance.unlimited && !noAdds);
  if (unknown) return "unknown";
  return chosenAllowance && chosenAllowance.remaining !== null && chosenAllowance.remaining > 0 && chosenCost > chosenAllowance.remaining
    ? "insufficient" : "known";
}
export function chosenAddInsufficientText(chosenAllowance: LeagueRules["periods"][number], cost: number,
  provider: PlanningSnapshot | null, context: PlanningWorkspace["context"], now: Date): string {
  const week = currentProviderPeriod(provider, context, now);
  const weekly = chosenAllowance.source === "provider" && week?.startDate && week.endDate
    && Date.parse(chosenAllowance.start) === Date.parse(planningDayStart(week.startDate))
    && Date.parse(chosenAllowance.end) === Date.parse(planningDayEnd(week.endDate));
  return `Your chosen move needs ${cost} adds, but only ${chosenAllowance.remaining} ${chosenAllowance.remaining === 1 ? "is" : "are"} left ${weekly ? "this week" : "for this period"}.`;
}
function leagueDate(value: string, timeZone: string) { const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value)); const part = (name: string) => parts.find((item) => item.type === name)?.value ?? ""; return `${part("year")}-${part("month")}-${part("day")}`; }
function leagueDateTime(value: string, timeZone: string) { const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(value)); const part = (name: string) => parts.find((item) => item.type === name)?.value ?? ""; return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`; }
function goalieB2B(playerId: string, date: string, snapshot: PlanningSnapshot | null): boolean {
  const player = snapshot?.players.find(row => row.id === playerId);
  return player?.playerClass === "goalie" && !!snapshot?.games.some(game => game.teamAbbreviation === player.teamAbbreviation && game.status === "scheduled" && Math.abs(Date.parse(`${game.date}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) === 86400000);
}
/** A neutral note on what the opponent's schedule suggests; it is inferred, so it never reads as a warning. */
export function opponentNeedNote(position: string, date: string, playing: number, need: number) {
  return `Note: your opponent has ${playing} of ${need} ${position} spots filled with games on ${date}. Their lineup plans aren't known.`;
}
function opponentDemandHint(snapshot: PlanningSnapshot | null, player: PlanningPlayer | undefined) {
  if (!snapshot?.opponent?.roster.length || !player?.teamAbbreviation) return null;
  const position = player.eligiblePositions.find((slot) => (snapshot.rules.rosterSlots[slot] ?? 0) > 0);
  if (!position) return null;
  const need = snapshot.rules.rosterSlots[position];
  for (const game of snapshot.games.filter((row) => row.teamAbbreviation === player.teamAbbreviation && row.status === "scheduled")) {
    const playing = snapshot.opponent.roster.filter((entry) => entry.position !== "IR" && entry.position !== "IR+" && entry.position !== "NA").map((entry) => snapshot.players.find((row) => row.id === entry.playerId)).filter((row): row is PlanningPlayer => Boolean(row)).filter((row) => row.eligiblePositions.includes(position) && snapshot.games.some((scheduled) => scheduled.date === game.date && scheduled.teamAbbreviation === row.teamAbbreviation && scheduled.status === "scheduled"));
    if (playing.length < need) return opponentNeedNote(position, dateLabel(game.date), playing.length, need);
  }
  return null;
}
function instantFromLeagueTime(value: string, timeZone: string) { try { return fromZonedTime(value, timeZone).toISOString(); } catch { return null; } }
function leagueDayBoundary(date: string, timeZone: string, end = false) { const value = new Date(`${date}T12:00:00Z`); if (end) value.setUTCDate(value.getUTCDate() + 1); return fromZonedTime(`${value.toISOString().slice(0, 10)}T00:00:00`, timeZone).toISOString(); }
const number = (value: number | null | undefined) => value == null ? "—" : Number.isInteger(value) ? String(value) : value.toFixed(1);
/** Plain names for the planner's sensitivity runs (counting:<factor>); any other scenario keeps the planner's own label. */
const scenarioLabel = ({ id, label }: { id: string; label: string }) => {
  const factor = id.startsWith("counting:") ? Number(id.slice("counting:".length)) : NaN;
  return factor === 1 ? "As projected" : Number.isFinite(factor) ? `Projections ${Math.round(Math.abs(1 - factor) * 100)}% ${factor < 1 ? "lower" : "higher"}` : label;
};
export function scheduleFreshnessWarning(evidence: PlanningData["evidence"][string] | undefined,
  games: PlanningGame[], context: PlanningWorkspace["context"]): string | null {
  if (evidence?.source !== "roster_optimizer_team_games") return null;
  const evaluatedAt = Date.parse(context.asOf);
  const receivedAt = evidence.asOf ? Date.parse(evidence.asOf) : NaN;
  if (!Number.isFinite(evaluatedAt) || !Number.isFinite(receivedAt) || receivedAt > evaluatedAt) return "Schedule cache receipt age unknown.";
  const nearPuckDrop = games.some(game => {
    const untilStart = Date.parse(game.startsAt ?? "") - evaluatedAt;
    return game.status === "scheduled" && game.date >= context.startDate && game.date <= context.endDate
      && untilStart >= 0 && untilStart <= 120 * 60000;
  });
  const thresholdHours = nearPuckDrop ? 2 : 6;
  return evaluatedAt - receivedAt > thresholdHours * 3600000 ? `Provisional ${thresholdHours}-hour schedule warning.` : null;
}
export function acquisitionDetail(rules: LeagueRules, evidence?: PlanningSnapshot["acquisitionEvidence"]): string {
  // Plain allowance (TJ 2026-12-06): "4 adds left"; where the number came from shows only in development.
  const diagnostics = process.env.NODE_ENV !== "production";
  const allowance = rules.periods.length ? rules.periods.map(period => `${rules.periods.length > 1 ? `${period.id}: ` : ""}${period.unlimited ? "No add limit" : period.source === "unknown" || period.remaining === null ? "Adds left unknown"
    : `${period.remaining} add${period.remaining === 1 ? "" : "s"} left${diagnostics ? ` (${period.source})` : ""}`}`).join(" · ") : "Adds left unknown";
  return evidence?.counter.used != null && evidence.period.containsHorizon
    ? `${allowance} · ${evidence.counter.used} used in week ${evidence.period.week} (Yahoo)` : allowance;
}
/** What a planning snapshot's id covers: the workspace, except the protected list and intent revision, which only decide
 * drops, and a manual edit's `asOf` stamp, which the current read replaces. A protection-only edit keeps the same snapshot
 * identity, so its plan stays on screen while the quiet re-plan runs. */
const planningIdentity = (workspace: PlanningWorkspace) => ({ ...workspace, context: { ...workspace.context, asOf: "" },
  intent: { ...workspace.intent, revision: 0, protectedPlayerIds: [] } });
function fingerprint(value: unknown) { let hash = 0; for (const char of JSON.stringify(value)) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0; return (hash >>> 0).toString(36); }
export function grossAcquisitionGames(steps: PlanStep[], snapshot: PlanningSnapshot | null): number {
  if (!snapshot) return 0;
  let gross = 0;
  for (const add of steps.filter((step) => step.type === "add")) {
    const player = snapshot.players.find((row) => row.id === add.playerId);
    if (!player?.teamAbbreviation) continue;
    const start = Date.parse(add.effectiveAt);
    const end = Math.min(...steps.filter((step) => Date.parse(step.effectiveAt) >= start && ((step.type === "drop" && step.playerId === add.playerId) || (step.type === "add" && step.dropPlayerId === add.playerId))).map((step) => Date.parse(step.effectiveAt)), Infinity);
    gross += snapshot.games.filter((game) => game.teamAbbreviation === player.teamAbbreviation && game.status === "scheduled" && game.startsAt && Date.parse(game.startsAt) > Date.parse(snapshot.context.asOf) && Date.parse(game.startsAt) >= start && Date.parse(game.startsAt) < end).length;
  }
  return gross;
}
/** Alternates for each new toast message so its fade restarts without remounting the live region. */
function useToastRun(message: object | null) {
  const run = useRef<{ message: object | null; odd: boolean }>({ message: null, odd: false });
  if (message && message !== run.current.message) run.current = { message, odd: !run.current.odd };
  return run.current.odd;
}

/** Opt-in diagnostics for "the page reset" reports: localStorage.setItem("fhfh:rso:debug", "1"), then reload. */
let rsoMounts = 0;
function rsoDebug(...details: unknown[]) {
  try { if (window.localStorage.getItem("fhfh:rso:debug") === "1") console.info("[RSO]", new Date().toISOString(), ...details); } catch { /* storage unavailable */ }
}
export default function RosterScheduleOptimizer({ manualScenario }: { manualScenario?: { workspace: PlanningWorkspace; data: PlanningData } } = {}) {
  const auth = useAuth();
  const user = manualScenario ? null : auth.user;
  const authLoading = !manualScenario && auth.isLoading;
  useEffect(() => {
    const mount = ++rsoMounts;
    const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    rsoDebug("mount", { mount, navigation: navigation?.type ?? "unknown", wasDiscarded: (document as Document & { wasDiscarded?: boolean }).wasDiscarded ?? null, sinceLoadMs: Math.round(performance.now()) });
    const visibility = () => rsoDebug("visibility", document.visibilityState);
    const focus = () => rsoDebug("focus"), blur = () => rsoDebug("blur");
    const hide = (event: PageTransitionEvent) => rsoDebug("pagehide", { persisted: event.persisted });
    const show = (event: PageTransitionEvent) => rsoDebug("pageshow", { persisted: event.persisted });
    document.addEventListener("visibilitychange", visibility); window.addEventListener("focus", focus); window.addEventListener("blur", blur);
    window.addEventListener("pagehide", hide); window.addEventListener("pageshow", show);
    return () => {
      rsoDebug("unmount", { mount });
      document.removeEventListener("visibilitychange", visibility); window.removeEventListener("focus", focus); window.removeEventListener("blur", blur);
      window.removeEventListener("pagehide", hide); window.removeEventListener("pageshow", show);
    };
  }, []);
  useEffect(() => { rsoDebug("auth", { user: user?.id ?? null, loading: authLoading }); }, [user?.id, authLoading]);
  const [workspace, setWorkspace] = useState<PlanningWorkspace>(() => manualScenario?.workspace ?? defaultWorkspace());
  const dateRangeOrigin = useRef<"default" | "restored" | "custom" | "current">("default");
  // Set when the page opens a saved workspace; the first render after hydration moves it to the current week (TJ #171).
  const openOnCurrentWeek = useRef(false);
  // True until that move is done: it may wait for the lock, and nothing is read or stored for the week the page is about to leave.
  const [openingPlan, setOpening] = useState(false);
  /** A connected plan for another week that opened before access was known: it moves to this week once, when its inputs
   * unlock (TJ #611, F-004). Names the account and plan, so another plan on screen never moves for it. */
  const [movesOnAccess, setMovesOnAccess] = useState<string | null>(null);
  const [clearedWeek, setClearedWeek] = useState<string | null>(null);
  // A plan that couldn't be stored before its week was left: said first, and only while that plan is on screen.
  const [stayed, setStayed] = useState<{ key: string; text: string; dismissed?: true } | null>(null);
  // Changes when the question about last week's matchup is asked or answered; the answer itself is stored (matchupTurn).
  const [matchupTurn, setMatchupTurn] = useState(0);
  const [hydrated, setHydrated] = useState(!!manualScenario);
  const [benchDaysOpen, setBenchDaysOpen] = useState(false);
  // The principal whose local slot holds `workspace` (null: the anonymous manual slot); set with it.
  const [loadedScope, setLoadedScope] = useState<string | null | undefined>(manualScenario ? null : undefined);
  const loadedScopeRef = useRef(loadedScope);
  loadedScopeRef.current = loadedScope;
  const [loadedData, setLoadedData] = useState<{ contextKey: string; principalId: string | null; data: PlanningData } | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [checkingAccess, setCheckingAccess] = useState(true);
  const [accessCheckRevision, setAccessCheckRevision] = useState(0);
  const [connected, setConnected] = useState<PlanningSnapshot | null>(null);
  const [capabilities, setCapabilities] = useState<ProviderCapabilities | null>(null);
  const [storedAccount, setAccount] = useState<AccountRecord | null>(null);
  const [accountOwner, setAccountOwner] = useState<string | null>(null), [otherSave, setOtherSave] = useState<AccountRecord | null>(null), [accountRead, setAccountRead] = useState(0), [askedSlot, setAskedSlot] = useState<string | null>(null);
  // An account copy put on screen counts as settled only once it is stored here.
  const loadedSave = useRef<{ id: string; key: string; scope: string | null } | null>(null);
  const [settled, setSettled] = useState<string[]>([]), openedPlan = useRef<{ key: string; plan: PlanningWorkspace } | null>(null);
  const account = useMemo(() => storedAccount && alignAccountResets(storedAccount), [storedAccount]);
  const [viewingSaved, setViewingSaved] = useState(false);
  const [proposal, setProposal] = useState<RevisionProposal | null>(null);
  const [notice, setNoticeState] = useState<string | null>(null);
  const noticeRevision = useRef(0);
  const sharedReadNotice = useRef<{ contextKey: string; revision: number } | null>(null);
  const setNotice = useCallback((next: Parameters<typeof setNoticeState>[0]) => {
    noticeRevision.current++;
    setNoticeState(next);
  }, []);
  const [providerRefresh, setProviderRefresh] = useState<(RequestFeedback & { ownSteps?: boolean; pausedUntil?: number }) | null>(null);
  const [settledProviderRefresh, setSettledProviderRefresh] = useState(0);
  const [networkFailed, setNetworkFailed] = useState(false);
  const [accountSave, setAccountSave] = useState<(RequestFeedback & { ownSteps?: boolean }) | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ key: string; userId: string | undefined; text: string; intentRevision?: number; removedStepId?: string } | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [scheduleReadRevision, setScheduleReadRevision] = useState<{ contextKey: string; token: string } | null>(null);
  const [query, setQuery] = useState("");
  const [candidateSearch, setCandidateSearch] = useState("");
  const [paste, setPaste] = useState("");
  // A Fantrax roster file under review: parsed in the browser, never uploaded, added only on the explicit button.
  const [fantraxFile, setFantraxFile] = useState<FantraxCsvResult | null>(null);
  const [fantraxPositionsConfirmed, setFantraxPositionsConfirmed] = useState(false);
  const [selectedDate, setSelectedDate] = useState<{ context: string; date: string } | null>(null);
  const [selectedPlayer, setSelectedPlayer] = useState<string | null>(null);
  const [selectedStepDetail, setSelectedStepDetail] = useState<{ key: string; stepId: string; from: Tab } | null>(null);
  // Deep links (TJ 2026-12-19, superstyle pass 9): ?view=, ?setup= and ?week= reopen the same view on refresh, Back or a
  // shared link. Read once at mount; written with replaceState so they add no history entries or route changes.
  const urlParam = (key: string) => typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get(key);
  const [tab, setTab] = useState<Tab>(() => { const view = urlParam("view"); return view === "roster" || view === "candidates" || view === "matchup" ? view : "itinerary"; });
  // On desktop Planner Setup and the Top 5 rest as title-bar buttons, so the lineup gets the height (TJ #522); narrower,
  // both are one-line headers. What the reader opens stays open until they fold it.
  const [topFiveOpen, setTopFiveOpen] = useState(false);
  // Settings (TJ, December 28, 2026, layout A): one panel over the page, opened by its button or by a link to one of its rows.
  const [shownSetting, setShownSetting] = useState<string | null>(() => SETTING_LINKS[urlParam("setup") ?? ""] ?? urlParam("setup")), [settingsOpen, setSettingsOpen] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null), settingsOpener = useRef<HTMLElement | null>(null);
  const openSettings = (row: string | null, from?: HTMLElement) => { const pressed = from ?? document.activeElement; settingsOpener.current = pressed instanceof HTMLElement && pressed !== document.body && !pressed.closest("dialog") ? pressed : settingsButton.current; if (row) setShownSetting(row); setSettingsOpen(true); };
  const [desktop, setDesktop] = useState(() => typeof window !== "undefined" && window.innerWidth > 1100);
  // The steps fit beside the status and actions from 1600px; narrower, they lead the Workspace tab (TJ 2026-12-19, #218).
  const titleBar = useRef<HTMLElement>(null); useCrowdedBar(titleBar, desktop);
  // The button pressed goes away as its panel opens or folds, so the one that takes its place takes the focus. A link into
  // the panel leaves this alone and keeps its own target.
  const nextFocus = useRef<string | null>(null);
  const pressBand = (body: "rso-team-schedules", open: boolean) => { nextFocus.current = body; setTopFiveOpen(open); };
  useEffect(() => {
    const body = nextFocus.current; nextFocus.current = null;
    if (body) [...document.querySelectorAll<HTMLElement>(`button[aria-controls="${body}"]`)].find(button => !button.closest("[hidden]"))?.focus({ preventScroll: true });
  }, [topFiveOpen]);
  // Phones (≤640px) carry the account save in ☰ (TJ 2026-12-06), so the title gets the bar's first row.
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && window.innerWidth <= 640);
  // Phones: Best Fit's sort tabs and filter glyph render into its panel head (TJ 2026-12-06).
  const [candidateHeadSlot, setCandidateHeadSlot] = useState<HTMLDivElement | null>(null);
  const [detailMetricsSlot, setDetailMetricsSlot] = useState<HTMLDivElement | null>(null);
  const [showLineup, setShowLineup] = useState(desktop);
  const [optimizeOpen, setOptimizeOpen] = useState(false);
  const [lineupView, setLineupView] = useState<"position" | "player">("position");
  // Each Optimize click replays the by-position animation; the plan itself is already computed.
  const [optimizeRuns, setOptimizeRuns] = useState(0);
  // Plan details is its own view next to By position / By player / Streaming.
  const [planTab, setPlanTab] = useState(false);
  const [suggestedAsked, setSuggestedAsked] = useState(0);
  /** A Best Fit swap shown in the week without being chosen (TJ #497). Never stored; any change to the plan ends it. */
  const [swapTrial, setSwapTrial] = useState<{ key: string; revision: number; trial: SwapTrial; from: Tab } | null>(null);
  /** Preview: where its box stands, and who would be dropped next while one is on show. */
  const [previewSlot, setPreviewSlot] = useState<HTMLElement | null>(null), [previewNext, setPreviewNext] = useState<NextDrop>();
  const [benchOpen, setBenchOpen] = useState(true);
  useEffect(() => {
    const resize = () => { setDesktop(window.innerWidth > 1100); setPhone(window.innerWidth <= 640); };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [ownTeams, setOwnTeams] = useState<OwnTeam[]>([]);
  /** Each provider's default team from Account settings (user_provider_preferences), preselected when that provider is chosen. */
  const [defaultTeams, setDefaultTeams] = useState<Record<string, string>>({});
  const [savedJournal] = useState(() => {
    let raw: string | null = null;
    try { if (!manualScenario && typeof window !== "undefined") raw = tabStorage().getItem(WORKSPACE_PRESERVATION_JOURNAL); } catch { /* a browser that refuses storage holds no journal */ }
    try { return { raw, value: raw ? unpackPlanningSnapshots(JSON.parse(raw)) as { backup: WorkspacePreservation; expected: PreservedKey[]; exported: boolean; restored: boolean } : null };
    } catch { return { raw: "unreadable", value: null }; }
  });
  const journalRaw = useRef(savedJournal.raw);
  const localWrites = useRef<Promise<void>>(Promise.resolve());
  const [preservation, setPreservation] = useState<{ phase: "idle" | "preparing" | "held" | "testing" | "restoring" | "invalid"; text: string }>({ phase: savedJournal.raw !== null ? "invalid" : "idle", text: savedJournal.raw !== null ? "Saved preservation session found. Normal writers are paused; restore with the original account and context." : "" });
  const preservationRef = useRef({ phase: preservation.phase, backup: savedJournal.value?.backup ?? null as WorkspacePreservation | null,
    expected: savedJournal.value?.expected ?? [] as PreservedKey[], lease: null as { release: () => void } | null, exported: savedJournal.value?.exported ?? false, restored: savedJournal.value?.restored ?? false });
  const preservationPhaseRef = useRef(preservation.phase);
  preservationPhaseRef.current = preservation.phase;
  /** Picking one of two copies is allowed on a finished week too: the pick is stored, and Undo takes back that pick only. */
  const [pickedCopy, setPickedCopy] = useState<{ over: PlanningWorkspace; finished: boolean } | null>(null);
  /** The plan exactly as it was opened: looking at it stores nothing. */
  const asOpened = useRef<PlanningWorkspace | null>(null);
  const skipRestoredPersist = useRef<PlanningWorkspace | null>(null);
  const [otherWritersExcluded, setOtherWritersExcluded] = useState(false);
  const pendingRequests = useRef(new Set<Promise<Response>>());
  const accountOperations = useRef(new Set<Promise<void>>());
  const uncertainRequest = useRef(false);
  const [suspended, setNetworkSuspended] = useState(savedJournal.raw !== null);
  const networkSuspended = !!manualScenario || suspended;
  const planHeld = preservation.phase !== "idle" && preservation.phase !== "testing";
  const trackedFetch = useCallback((url: string, options?: RequestInit) => {
    if (preservationRef.current.phase !== "idle" && preservationRef.current.phase !== "testing") return Promise.reject(new Error("Preservation has suspended application requests."));
    const request = fetch(url, options);
    pendingRequests.current.add(request);
    void request.then(() => { pendingRequests.current.delete(request); setNetworkFailed(false); }, () => {
      pendingRequests.current.delete(request);
      if (options?.method === "PUT" || url.endsWith("/access") || url.endsWith("/provider")) uncertainRequest.current = true;
    });
    // fetch rejects with a TypeError only when the request could not be made at all.
    return request.catch((error: unknown) => {
      if (error instanceof TypeError) { setNetworkFailed(true); throw new NetworkFailure(); }
      throw error;
    });
  }, []);
  // Read-only Fantrax loads: held while preservation suspends requests, but kept out of trackedFetch so a read the
  // manager abandons (a new choice aborts it) is never counted as a write with an uncertain outcome.
  const fantraxRequest = useCallback<FantraxRequest>(async (body, signal) => {
    if (preservationRef.current.phase !== "idle" && preservationRef.current.phase !== "testing") throw new Error("Preservation has suspended application requests.");
    const { userId } = providerRef.current, headers = userId ? await accountHeaders(userId, "nothing was loaded") : {};
    const response = await fetch("/api/v1/roster-schedule-optimizer/provider", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    const answer = await response.json().catch(() => null);
    if (userId) await accountHeaders(userId, "nothing was loaded");
    return { status: response.status, body: answer };
  }, []);
  const history = useRef<PlanningWorkspace[]>([]);
  const seenPlans = useRef<SeenPlans>(new Map());
  const workspaceElement = useRef<HTMLDivElement>(null);
  const providerAbort = useRef<AbortController | null>(null);
  const providerPending = useRef<{ key: string; userId: string; promise: Promise<boolean> } | null>(null);
  const yahooSelection = useRef<{ key: string; userId: string; attempted: boolean; settled?: boolean } | null>(null);
  const providerSchedule = useRef<ProviderRefreshSchedule | null>(null);
  const scheduleFor = useCallback((key: string, userId: string | undefined) => {
    if (providerSchedule.current?.key !== key || providerSchedule.current.userId !== userId) providerSchedule.current = { key, userId, nextAutoAt: 0, cooldownUntil: 0, delay: PROVIDER_REFRESH_INTERVAL, blocked: false };
    return providerSchedule.current;
  }, []);
  const accountSaveRequest = useRef<{ key: string; userId: string } | null>(null);
  const reachInput = (view: Tab, selector: string) => {
    // A field in the settings unfolds its row and opens the panel first (closed rows stay mounted, so the selector still finds it).
    const row = workspaceElement.current?.querySelector<HTMLElement>(selector)?.closest<HTMLElement>("[data-setting-body]");
    if (row) openSettings(row.dataset.settingBody!); else { setSettingsOpen(false); setTab(view); }
    requestAnimationFrame(() => {
      const control = workspaceElement.current?.querySelector<HTMLElement>(selector);
      const disclosure = control?.closest("details");
      if (disclosure) disclosure.open = true;
      control?.focus();
      control?.scrollIntoView({ block: "nearest" });
    });
  };
  const canSync = Boolean(access?.capabilities.includes("rso_sync"));
  const canAutoUpkeep = Boolean(access?.capabilities.includes("rso_auto_upkeep"));
  const inputsLocked = planHeld || viewingSaved || (workspace.context.provider !== "manual" && !canSync && Boolean(account?.snapshot || workspace.roster.length));
  const openedKey = `${loadedScope ?? ""}:${workspaceContextKey(workspace.context)}`;
  // While that move waits for the store, nothing is read or saved for the week being left, as when the page opens.
  const movesNow = movesOnAccess === openedKey && !inputsLocked, opening = openingPlan || movesNow;
  // Pending, failed or missing provider access is the only lock. The lineup goal is a local planning choice, so it
  // stays changeable; every other control keeps the lock. A goal changed under that lock replans from the public
  // read (no private Yahoo read) until access returns; an untouched page reads exactly as before.
  // TJ #497: a finished week is a record. Its plan can't change; stepping to another week still works.
  const pastWeek = !manualScenario && weekFinished(workspace);
  const readOnlySaved = inputsLocked || pastWeek, readOnlyText = pastWeek ? "This week is over, so its plan can't be changed." : "Saved inputs are read-only.";
  // A page left open locks as its week ends, without waiting for a click.
  const [, setWeekEnded] = useState(false);
  useEffect(() => {
    const ends = Date.parse(planningDayEnd(workspace.context.endDate));
    if (manualScenario || !Number.isFinite(ends) || ends <= Date.now()) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => { clearTimeout(timer); if (Date.now() >= ends) setWeekEnded(ended => !ended); else timer = setTimeout(check, Math.min(ends - Date.now(), 30_000)); };
    check(); document.addEventListener("visibilitychange", check);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", check); };
  }, [manualScenario, workspace.context.endDate]);
  const correctable = pastWeek && !inputsLocked && canCorrectWeek(workspace), correctedAt = pastWeek ? weekCorrectedAt(workspace) : null;
  const accessOnlyLock = inputsLocked && !planHeld && !viewingSaved && !pastWeek;
  const readOnlyInert = readOnlySaved ? { inert: "true" as unknown as boolean } : {};

  useEffect(() => {
    if (manualScenario || savedJournal.raw !== null || authLoading) return;
    const scope = user?.id ?? null;
    if (loadedScopeRef.current === scope) return;
    // Show only this principal's own workspace (or an empty one), never another principal's.
    migrateLegacyWorkspace(deviceStorage());
    // A plan this tab was still holding for a choice comes back first, with the choice open.
    const waiting = parkedPlan(tabStorage(), null, scope);
    // The copy under its own dates is written first, so it holds the later edit when only part of a save fit.
    const last = readWorkspace(deviceStorage(), undefined, scope), dated = last && readWorkspace(deviceStorage(), last.context, scope);
    const stored = waiting?.workspace ?? (last && dated && dated.intent.revision > last.intent.revision ? dated : last);
    // Signed out, only the manual slot exists: provider data never reaches an anonymous visitor.
    const saved = stored && !scope ? anonymousWorkspace(stored) : stored;
    const switched = loadedScopeRef.current !== undefined;
    history.current = waiting ? waiting.history : saved ? saved === stored ? readWorkspaceHistory(deviceStorage(), saved, scope) : [] : switched ? [] : history.current;
    const shown = last && waiting && workspaceContextKey(last.context) === workspaceContextKey(waiting.workspace.context) ? dated && dated.intent.revision > last.intent.revision ? dated : last : waiting ? null : saved;
    if (shown) {
      // A plan still held from before a reload keeps asking about two copies only if there are two.
      const seen: SeenPlans = new Map();
      seePlan(seen, deviceStorage(), shown.context, scope); seeCopies(seen, deviceStorage(), shown, scope);
      for (const [slot, entry] of seen) if (!waiting || entry.copies) seenPlans.current.set(slot, entry);
    }
    asOpened.current = waiting ? null : saved;
    if (saved) { dateRangeOrigin.current = "restored"; openOnCurrentWeek.current = !waiting; setWorkspace(saved); }
    else {
      // Edits made while auth was resolving belong to this visitor; only an account change starts empty.
      const empty = switched ? defaultWorkspace() : workspaceRef.current;
      if (switched) { dateRangeOrigin.current = "default"; setWorkspace(empty); }
      // An empty plan RSO opened by itself holds nothing of the manager's, also where storage can't take it.
      if (!history.current.length && nothingEntered(empty)) leftByRso.current.set(contextStorageKey(empty.context, scope), empty);
    }
    if (switched) setViewingSaved(false);
    setOpening(Boolean(saved) && !waiting);
    rsoDebug("hydrate", { scope: scope ? "principal" : "anonymous", switched, restored: Boolean(saved) });
    setSettled(settledSaves(deviceStorage(), scope)); setAskedSlot(null);
    setLoadedScope(scope);
    setHydrated(true);
  }, [manualScenario, savedJournal, user?.id, authLoading]);
  useEffect(() => {
    if (savedJournal.raw === null || !user?.id) return;
    let cancelled = false;
    void (async () => {
      const journal = savedJournal.value;
      if (!journal?.backup) throw new Error("The original browser journal is unreadable. Keep the downloaded backup; recovery remains held.");
      await validatePreservation(journal.backup, user.id, journal.backup.contextKey);
      if (!Array.isArray(journal.expected) || journal.expected.length !== journal.backup.local.length
        || journal.expected.some((entry, index) => entry.key !== journal.backup.local[index].key || entry.value !== null && typeof entry.value !== "string")) throw new Error("The original browser journal has an invalid storage scope.");
      if (sessionStorage.getItem(WORKSPACE_PRESERVATION_JOURNAL) !== savedJournal.raw) throw new Error("Preservation journal changed outside this writer.");
      assertPreservedKeys(localStorage, journal.expected);
      if (cancelled) return;
      // Show the validated original backup while recovery is held; never adopt fresh storage as this writer's state.
      history.current = journal.backup.history;
      dateRangeOrigin.current = "restored";
      setWorkspace(journal.backup.workspace); setLoadedScope(user.id);
      setSelectedDate(journal.backup.view.selectedDate); setSelectedPlayer(journal.backup.view.selectedPlayer); setTab(journal.backup.view.tab as Tab);
      setHydrated(true);
      setPreservation({ phase: "invalid", text: "Saved preservation session found. Original backup shown; normal writers are paused. Restore with the original account and context." });
    })().catch(error => { if (!cancelled) setPreservation({ phase: "invalid", text: message(error) }); });
    return () => { cancelled = true; };
  }, [savedJournal, user?.id]);
  const persistJournal = () => {
    const held = preservationRef.current;
    if (!held.backup) throw new Error("The original preservation backup is missing.");
    if (sessionStorage.getItem(WORKSPACE_PRESERVATION_JOURNAL) !== journalRaw.current) throw new Error("Preservation journal changed outside this writer.");
    const raw = JSON.stringify(packPlanningSnapshots({ backup: held.backup, expected: held.expected, exported: held.exported, restored: held.restored }));
    sessionStorage.setItem(WORKSPACE_PRESERVATION_JOURNAL, raw); journalRaw.current = raw;
  };
  /** `busy`: what to say instead when another tab keeps the lock. */
  const persistLocal = useCallback((write: () => string | null | void, busy?: string) => {
    if (manualScenario) return Promise.resolve();
    if (preservationRef.current.phase === "idle" && !navigator.locks) {
      try { setNotice(write() ?? null); } catch (error) { setNotice(message(error)); }
      return Promise.resolve();
    }
    const operation = localWrites.current.then(async () => {
      const held = preservationRef.current;
      if (held.phase !== "idle" && held.phase !== "testing") return;
      const run = async () => {
        if (held.phase !== "idle" && held.phase !== "testing") return;
        const previous = held.expected;
        let previousHash = "";
        if (held.phase === "testing") {
          if (!held.lease || !held.backup || held.backup.principalId !== providerRef.current.userId || held.backup.contextKey !== workspaceContextKey(providerRef.current.context)) throw new Error("Preservation identity changed. Restore before continuing.");
          assertPreservedKeys(localStorage, previous); previousHash = await preservationChecksum(previous);
          if (held.phase !== "testing") return;
        }
        const error = write();
        if (held.phase === "testing") {
          held.expected = readPreservedKeys(localStorage, previous.map(entry => entry.key));
          try { persistJournal(); } catch (journalError) { restorePreservedKeys(localStorage, previous, held.expected); held.expected = previous; throw journalError; }
          const nextHash = await preservationChecksum(held.expected);
          if (nextHash !== previousHash) await preservationRequest("local_ack", held.backup!, { checksum: held.backup!.checksum, previousLocalHash: previousHash, localHash: nextHash });
        }
        if (error) throw new Error(error);
        setNotice(current => current === STILL_SAVING ? null : current);
      };
      if (held.phase === "testing") { await run(); return; }
      // Another tab's save takes an instant: wait it out, or this one would stay unsaved until the next edit.
      for (let tries = 0; ; tries++) {
        try { await withWorkspaceWriter(navigator.locks, run); return; }
        catch (error) { if (!(error instanceof WorkspaceWriterBusy)) throw error; if (tries >= WRITER_RETRIES) throw busy ? new Error(busy) : error; }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    });
    localWrites.current = operation.catch(error => {
      setNotice(message(error)); const held = preservationRef.current;
      if (held.phase !== "idle") { held.phase = "invalid"; setPreservation({ phase: "invalid", text: message(error) }); }
    });
    return localWrites.current;
  }, [manualScenario]);
  // Two tabs on one plan: the last save used to replace the other's without a word. A plan stored since this tab last
  // looked, and different from the one on screen, now holds the save until the manager picks one.
  const [newerPlan, setNewerPlan] = useState<{ slot: string; unsaved: boolean; differs?: string; zone?: string } | null>(null);
  const pressing = useRef(false);
  const heldByNewerPlan = useCallback(() => {
    const scope = loadedScopeRef.current;
    if (manualScenario || scope === undefined || preservationRef.current.phase !== "idle") return false;
    const mine = workspaceRef.current, newer = newerStoredPlan(seenPlans.current, deviceStorage(), mine, scope), slot = contextStorageKey(mine.context, scope);
    if (newer) parkPlan(tabStorage(), mine, newer.unsaved ? history.current : null, scope);
    // The notice would move the page under a finger or mouse button that is still down; the save is held either way.
    const differs = newer?.copies && planDifferences(mine, newer.plan);
    if (!pressing.current || !newer) setNewerPlan(current => !newer ? null : current?.slot === slot && current.unsaved === newer.unsaved && current.differs === differs ? current : { slot, unsaved: newer.unsaved, differs, zone: newer.zone });
    return newer !== null;
  }, [manualScenario]);
  /** Plans on this page that were found under another time zone, by the slot they would be stored in. */
  const foundElsewhere = useRef(new Map<string, { zone: string; id: string }>());
  /** The zone changes under the plan on screen, which goes on under the new one. Its record under the old zone, if it is this
   * very plan, is where it came from and no second version, so it is never asked about. */
  const zoneChanges = useCallback((to: string) => {
    const mine = workspaceRef.current, scope = loadedScopeRef.current ?? null, zone = mine.context.timeZone;
    const same = plansInOtherZones(deviceStorage(), { ...mine.context, timeZone: to }, scope).find(other => other.zone === zone && samePlan(other.plan, mine));
    if (same) settledSaves(deviceStorage(), scope, same.id);
  }, []);
  /** Whether the plan on screen is on this device, by its revision: nothing is claimed for one not stored or refused yet. */
  const [kept, setKept] = useState<{ key: string; revision: number; stored: boolean } | null>(null);
  const storePlan = useCallback((mine = workspaceRef.current) => {
    const scope = loadedScopeRef.current ?? null;
    if (!keepLastOpened(deviceStorage(), mine, scope)) return { stored: false, problem: `This browser is out of storage, so RSO couldn't save this plan without losing a version of the last one. ${storageAdvice("change something here to save it")}` };
    const problem = writeWorkspace(deviceStorage(), mine, history.current, scope), stored = planIsStored(deviceStorage(), mine, scope);
    setKept({ key: contextStorageKey(mine.context, scope), revision: mine.intent.revision, stored });
    if (stored) {
      const found = foundElsewhere.current.get(contextStorageKey(mine.context, scope));
      if (found) { settledSaves(deviceStorage(), scope, found.id); foundElsewhere.current.delete(contextStorageKey(mine.context, scope)); }
      if (mine === workspaceRef.current && namesRange(mine.context)) setStayed(null); // the warning has done its work
      seePlan(seenPlans.current, deviceStorage(), mine.context, scope); parkPlan(tabStorage(), mine, null, scope); settlePutAside(deviceStorage(), mine, problem === null ? history.current : [], scope);
      const loaded = loadedSave.current; loadedSave.current = null;
      if (loaded && loaded.scope === scope && loaded.key === workspaceContextKey(mine.context)) setSettled(settledSaves(deviceStorage(), scope, loaded.id));
    }
    return { stored, problem };
  }, []);
  // A finished week is never stored over, nor is a new record made of one by stepping back to it. A refresh may still show
  // its late stats on the page. The one exception is a score the manager corrected by hand (TJ #508).
  const keepsFinishedWeek = useCallback((plan: PlanningWorkspace) => !manualScenario && weekFinished(plan) && !weekCorrectedAt(plan)
    && (dateRangeOrigin.current !== "restored" || readWorkspace(deviceStorage(), plan.context, loadedScopeRef.current ?? null) !== null), [manualScenario]);
  useEffect(() => {
    if (workspace === skipRestoredPersist.current) { skipRestoredPersist.current = null; setKept({ key: contextStorageKey(workspace.context, loadedScope ?? null), revision: workspace.intent.revision, stored: planIsStored(deviceStorage(), workspace, loadedScope ?? null) }); seePlan(seenPlans.current, deviceStorage(), workspace.context, loadedScope ?? null); return; }
    // A plan found under another time zone is only looked at until the manager changes it.
    const slot = contextStorageKey(workspace.context, loadedScope ?? null), left = foundElsewhere.current.has(slot) ? leftByRso.current.get(slot) : undefined;
    if (left && left.intent.revision === workspace.intent.revision && samePlan(left, workspace)) { void persistLocal(() => { if (workspaceRef.current === workspace) heldByNewerPlan(); return null; }); return; }
    // The week the page is about to leave stays stored exactly as it was: its own copy can hold more than the last plan opened.
    if (hydrated && !opening && loadedScope !== undefined) void persistLocal(() => {
      if (workspaceRef.current !== workspace || heldByNewerPlan()) return null;
      if (workspace !== asOpened.current && !keepsFinishedWeek(workspace)) return storePlan().problem;
      // Opened as it is stored, so nothing is written and nothing said about it yet.
      try { if (planIsKept(deviceStorage(), workspace, loadedScope ?? null)) setKept({ key: slot, revision: workspace.intent.revision, stored: true }); } catch { /* blocked storage proves nothing */ }
      return null;
    });
  }, [hydrated, opening, workspace, loadedScope, persistLocal, heldByNewerPlan, storePlan, keepsFinishedWeek]);
  useEffect(() => {
    if (!hydrated || manualScenario) return;
    const check = () => void heldByNewerPlan();
    const stored = (event: StorageEvent) => { if (!event.key || event.key === contextStorageKey(workspaceRef.current.context, loadedScopeRef.current ?? null)) check(); };
    // A sleeping tab can miss the event, so it also looks when it comes back.
    const back = () => { if (document.visibilityState === "visible") check(); };
    const down = () => { pressing.current = true; };
    // After the click or drag has done its own work.
    const up = () => { if (!pressing.current) return; pressing.current = false; setTimeout(check, 0); };
    window.addEventListener("storage", stored); document.addEventListener("visibilitychange", back); window.addEventListener("pageshow", back); window.addEventListener("focus", back);
    window.addEventListener("pointerdown", down, true); for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, up, true);
    return () => {
      window.removeEventListener("storage", stored); document.removeEventListener("visibilitychange", back); window.removeEventListener("pageshow", back); window.removeEventListener("focus", back);
      window.removeEventListener("pointerdown", down, true); for (const type of ["pointerup", "pointercancel", "blur"]) window.removeEventListener(type, up, true);
    };
  }, [hydrated, manualScenario, heldByNewerPlan]);
  const planChoice = newerPlan && !viewingSaved && !planHeld && loadedScope !== undefined && newerPlan.slot === contextStorageKey(workspace.context, loadedScope) ? newerPlan : null;
  const unsavedChoice = planChoice?.unsaved === true;
  useEffect(() => {
    if (!unsavedChoice) return;
    const leaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", leaving);
    return () => window.removeEventListener("beforeunload", leaving);
  }, [unsavedChoice]);
  /** Read again under the writer lock: the other tab may have saved once more since the notice appeared. */
  const settlePlanChoice = (choice: "mine" | "newer") => void persistLocal(() => {
    const mine = workspaceRef.current, scope = loadedScopeRef.current ?? null, newer = newerStoredPlan(seenPlans.current, deviceStorage(), mine, scope);
    if (!newer) { setNewerPlan(null); return storePlan().problem; }
    const slot = contextStorageKey(mine.context, scope), seen = seenPlans.current.get(slot), steps = history.current, answered = () => { if (newer.id) settledSaves(deviceStorage(), scope, newer.id); };
    const undoTo = (entries: PlanningWorkspace[], plan: PlanningWorkspace) => [...entries, plan].slice(-WORKSPACE_HISTORY_LIMIT);
    // A finished week keeps the inputs saved with it (TJ #497): the provider's latest roster and rules are only shown.
    const finished = weekFinished(mine), saved = seen?.copies?.shown ?? seen?.plan;
    const own = !finished || mine.context.provider === "manual" || !saved ? mine : saved.intent.revision === mine.intent.revision && samePlan(saved, mine) ? saved : withInputsOf(mine, saved);
    seePlan(seenPlans.current, deviceStorage(), mine.context, scope);
    const store = (plan: PlanningWorkspace) => {
      const result = storePlan(plan);
      if (!result.stored) { history.current = steps; if (seen) seenPlans.current.set(slot, seen); else seenPlans.current.delete(slot); }
      return result;
    };
    if (choice === "mine") {
      history.current = undoTo(steps, newer.plan);
      const { stored, problem } = store(own);
      if (stored) { answered(); setNewerPlan(null); if (newer.copies) setPickedCopy({ over: newer.plan, finished }); }
      return problem;
    }
    const authority = connectedRef.current;
    history.current = undoTo(readWorkspaceHistory(deviceStorage(), newer.plan, scope), own);
    // Nothing stores a finished week later, so its pick is stored here.
    const { stored, problem } = finished && newer.copies ? store(newer.plan) : { stored: true, problem: null };
    if (!stored) return problem;
    answered(); foundElsewhere.current.delete(slot); setNewerPlan(null); if (newer.copies) setPickedCopy({ over: own, finished });
    setWorkspace(authority && mine.context.provider !== "manual" && workspaceContextKey(authority.context) === workspaceContextKey(mine.context) ? retainProviderInputs(newer.plan, authority) : newer.plan);
    return problem;
  });
  useEffect(() => {
    const held = preservationRef.current;
    // Development effect replay retires this same ref before setting it up again.
    if (preservationPhaseRef.current === "idle" && savedJournal.raw === null && !held.backup) held.phase = "idle";
    return () => { held.phase = "invalid"; held.lease?.release(); held.lease = null; };
  }, [savedJournal]);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      const held = preservationRef.current;
      if (held.phase !== "idle" && (!event.key || held.expected.some(entry => entry.key === event.key))) {
        held.phase = "invalid"; setPreservation({ phase: "invalid", text: "Another storage writer changed this workspace. Nothing may be overwritten; keep the backup." });
      }
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  /** Dates that were already over when the manager stepped to them: they hold no matchup of their own (R06). */
  const steppedBack = useRef(new Set<string>());
  /** For typed dates that name no range: the week they were typed over. */
  const cameFrom = useRef(new Map<string, Pick<PlanningWorkspace["context"], "startDate" | "endDate" | "timeZone">>());
  const slotOf = (plan: PlanningWorkspace) => contextStorageKey(plan.context, loadedScopeRef.current ?? null);
  /** Plans as RSO itself last left them, by their dates: dates only stepped to from a plan that was stored whole, and what RSO
   * wrote into a stored one since (a provider's answer, league answers, moves of the past). */
  const leftByRso = useRef(new Map<string, PlanningWorkspace>());
  /** The one place that decides whether a plan holds something of the manager's that isn't stored. Blocked storage proves nothing. */
  const managerChanged = (plan: PlanningWorkspace) => {
    const scope = loadedScopeRef.current ?? null, same = (other: PlanningWorkspace | null | undefined) => Boolean(other) && other!.intent.revision === plan.intent.revision && samePlan(other!, plan);
    // A stored week that is over can only be looked at, so what this tab last saw of it is enough, also when storage can't be read.
    if (same(leftByRso.current.get(slotOf(plan))) || weekFinished(plan) && same(seenPlans.current.get(slotOf(plan))?.plan)) return false;
    try { return !planIsKept(deviceStorage(), plan, scope); } catch { return true; }
  };
  /** Every change RSO makes by itself goes through here. Beside an unsaved change of the manager's it proves nothing. */
  const byRso = (current: PlanningWorkspace, next: PlanningWorkspace) => { if (next !== current && !managerChanged(current)) leftByRso.current.set(slotOf(next), next); return next; };
  const matchupOver = (plan: PlanningWorkspace, today: string) => { const matchup = savedMatchup(plan); return matchup !== null && matchup.endDate < today && !steppedBack.current.has(workspaceContextKey(plan.context)); };
  const edit = useCallback((change: (current: PlanningWorkspace) => PlanningWorkspace, rangeOrigin: "custom" | "current" = "custom", leavesNothing = false) => setWorkspace((current) => {
    if (inputsLocked) return current;
    let next = change(current);
    if (!manualScenario && weekFinished(current) && workspaceContextKey(next.context) === workspaceContextKey(current.context)) {
      next = correctFinishedWeek(current, next, new Date()); // the results of a manual league, and nothing else (TJ #508)
      if (next === current) return current;
    }
    if (next.context.timeZone !== current.context.timeZone && next.context.startDate === current.context.startDate
      && next.context.endDate === current.context.endDate && ["default", "current"].includes(dateRangeOrigin.current)) {
      const range = currentPlanningRange(new Date(), next.context.timeZone);
      next = { ...next, context: { ...next.context, startDate: range.startDate, endDate: range.endDate } };
      rangeOrigin = "current";
    }
    const held = preservationRef.current;
    if (held.phase === "testing" && workspaceContextKey(next.context) !== held.backup?.contextKey) {
      held.phase = "invalid"; setPreservation({ phase: "invalid", text: "Context changes are held during preservation. Restore the original first." }); return current;
    }
    const changedContext = workspaceContextKey(next.context) !== workspaceContextKey(current.context);
    let restoredContext = false, waiting: ReturnType<typeof parkedPlan> = null, elsewhere: ReturnType<typeof plansInOtherZones>[number] | undefined;
    const scope = loadedScopeRef.current ?? null;
    if (manualScenario && changedContext) return current;
    if (changedContext) {
      waiting = parkedPlan(tabStorage(), next.context, scope);
      const own = waiting?.workspace ?? readWorkspace(deviceStorage(), next.context, scope);
      // Other dates may have been stored before the league's time zone was known (R-TZ). A zone changed by hand looks for nothing.
      if (!own && next.context.timeZone === current.context.timeZone) elsewhere = plansInOtherZones(deviceStorage(), next.context, scope)[0];
      const stored = own ?? elsewhere?.plan;
      if (!waiting) { seePlan(seenPlans.current, deviceStorage(), next.context, scope); if (stored) { seeCopies(seenPlans.current, deviceStorage(), stored, scope); seeOtherZone(seenPlans.current, deviceStorage(), stored, settledSaves(deviceStorage(), scope), scope); } }
      const saved = stored && !scope && stored.context.provider !== "manual" ? null : stored;
      if (saved) { next = saved; restoredContext = true; dateRangeOrigin.current = "restored"; }
      // Selected moves and protections belong to their league context, like its roster and locks.
      else if (next.context.provider !== current.context.provider || next.context.leagueId !== current.context.leagueId || next.context.teamId !== current.context.teamId || next.context.seasonId !== current.context.seasonId) next = { ...next, managerRuleOverrides: {}, intent: { ...next.intent, steps: [], protectedPlayerIds: [], excludedPlayerIds: [] }, ...(next.context.provider !== "manual" ? { roster: [], manualPlayers: [], lockedAssignments: [] } : {}) };
    }
    // The Drop ticks follow a manual roster change: newcomers stay unticked, and a ticked player leaving takes his tick.
    if (!changedContext && next.context.provider === "manual") {
      const protectedPlayerIds = carryDropMarks(current.roster.map((entry) => entry.playerId), next.roster.map((entry) => entry.playerId), next.intent.protectedPlayerIds,
        (id) => next.manualPlayers.find((player) => player.id === id)?.canDrop !== false);
      if (protectedPlayerIds !== next.intent.protectedPlayerIds) next = { ...next, intent: { ...next.intent, protectedPlayerIds: [...protectedPlayerIds] } };
      const intent = carryKeep(next.intent, next.roster.map(entry => entry.playerId)); // a kept player who leaves takes his tick with him
      if (intent !== next.intent) next = { ...next, intent };
    }
    if (next !== current) {
      if (!restoredContext) {
        if (next.context.startDate !== current.context.startDate || next.context.endDate !== current.context.endDate || next.context.timeZone !== current.context.timeZone)
          dateRangeOrigin.current = rangeOrigin;
      }
      // Changing the dates of a matchup that is over doesn't make its values belong to another week.
      if (changedContext) steppedBack.current[!restoredContext && weekFinished(next) && !matchupOver(current, planningDay(new Date().toISOString())) ? "add" : "delete"](workspaceContextKey(next.context));
      history.current = changedContext ? waiting?.history ?? readWorkspaceHistory(deviceStorage(), next, scope) : [...history.current.slice(-(WORKSPACE_HISTORY_LIMIT - 1)), current];
      if (!manualScenario) {
        // `leavesNothing`: the plan being left has just been proven stored, or holds nothing of the manager's.
        if (leavesNothing ? !restoredContext : changedContext && !restoredContext && !managerChanged(current)) leftByRso.current.set(slotOf(next), next);
        else if (changedContext || !samePlan(current, next)) leftByRso.current.delete(slotOf(next));
        if (elsewhere) { leftByRso.current.set(slotOf(next), next); foundElsewhere.current.set(slotOf(next), elsewhere); }
        else if (changedContext) foundElsewhere.current.delete(slotOf(next));
      }
      if (!manualScenario && changedContext) {
        const { startDate, endDate, timeZone } = current.context, from = namesRange(current.context) ? { startDate, endDate, timeZone } : cameFrom.current.get(slotOf(current));
        if (from && !namesRange(next.context)) cameFrom.current.set(slotOf(next), from); }
      if (!manualScenario) next = stampManualEdit(next, new Date(), restoredContext ? "restored" : rangeOrigin === "current" ? "week_move" : "edit");
    }
    return next;
  }), [inputsLocked, manualScenario]);
  const editIntent = useCallback((change: (intent: PlanIntent) => PlanIntent) => edit((current) => ({ ...current, intent: { ...change(current.intent), revision: current.intent.revision + 1 } })), [edit]);
  const continuedMatchup = useMemo(() => hydrated && !manualScenario && workspace.context.provider === "manual" && matchupBeforeContinuing(deviceStorage(), workspace.context, loadedScope ?? null) !== null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the stored answer changes only with these
    [hydrated, manualScenario, workspaceContextKey(workspace.context), loadedScope, matchupTurn]);
  const undoesPick = pastWeek && !inputsLocked && loadedScope !== undefined && pickedCopy !== null && history.current.at(-1) === pickedCopy.over;
  const stepBack = (previous: PlanningWorkspace) => setWorkspace(current => {
    const keys = ["provider", "seasonId", "leagueId", "teamId", "startDate", "endDate", "timeZone"] as const;
    const sameContext = keys.every(key => previous.context[key] === current.context[key]);
    const authority = connectedRef.current;
    const currentAuthority = sameContext && current.context.provider !== "manual" && authority
      && keys.every(key => authority.context[key] === current.context[key]);
    const next = currentAuthority ? retainProviderInputs(previous, authority)
      : sameContext ? { ...previous, context: { ...previous.context, asOf: current.context.asOf } } : previous;
    return { ...next, intent: { ...next.intent, revision: current.intent.revision + 1 } };
  });
  const announceUndo = (plan: PlanningWorkspace, revision: number) => setActionFeedback({ key: workspaceContextKey(plan.context), userId: user?.id, intentRevision: revision, text: "Last change undone." });
  const undo = () => {
    if (undoesPick) return void persistLocal(() => {
      const steps = history.current, scope = loadedScopeRef.current ?? null, { over, finished } = pickedCopy;
      if (steps.at(-1) !== over) return null;
      // A connected week that was still live at the pick may have been refreshed since: its last saved inputs stay.
      const saved = finished || over.context.provider === "manual" ? null : readWorkspace(deviceStorage(), over.context, scope), plan = saved ? withInputsOf(over, saved) : over;
      history.current = steps.slice(0, -1);
      const { stored, problem } = storePlan({ ...plan, intent: { ...plan.intent, revision: workspaceRef.current.intent.revision + 1 } });
      if (stored) { setPickedCopy(null); announceUndo(plan, workspaceRef.current.intent.revision + 1); stepBack(plan); } else history.current = steps;
      return problem;
    });
    if (readOnlySaved) return;
    history.current = history.current.filter(entry => workspaceContextKey(entry.context) === workspaceContextKey(workspace.context));
    const previous = history.current.pop();
    if (!previous) {
      // The step before a continued matchup is this week as it was, with the question open again.
      const before = continuedMatchup && matchupBeforeContinuing(deviceStorage(), workspace.context, loadedScope ?? null);
      if (!before) return;
      reopenMatchupTurn(deviceStorage(), before.context, loadedScope ?? null); setMatchupTurn(value => value + 1);
      history.current = readWorkspaceHistory(deviceStorage(), before, loadedScope ?? null); dateRangeOrigin.current = "current"; seePlan(seenPlans.current, deviceStorage(), before.context, loadedScope ?? null); setWorkspace(before);
      return;
    }
    announceUndo(previous, workspace.intent.revision + 1); stepBack(previous);
  };
  const contextKey = `${workspace.context.seasonId}:${workspace.context.startDate}:${workspace.context.endDate}:${workspace.context.timeZone}`;
  const accountKey = workspaceContextKey(workspace.context);
  const principalId = user?.id ?? null;
  const workspaceReady = hydrated && loadedScope === principalId;
  // An account save is measured against the plan as it was opened, so an edit made while it loads doesn't hide it.
  if (workspaceReady && openedPlan.current?.key !== `${loadedScope}:${accountKey}`) openedPlan.current = { key: `${loadedScope}:${accountKey}`, plan: workspace };
  // F-25 + account save (TJ 2026-12-06): league answers and goalie setup carry into each range of the same league team,
  // kept in this browser and, for a signed-in manager, on the account automatically (no button, no paid capability).
  const setByRso = useCallback((change: Parameters<typeof setWorkspace>[0]) => setWorkspace(current => byRso(current, typeof change === "function" ? change(current) : change)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads refs only
    []);
  const league = useLeagueSettings({ principalId, workspace, setWorkspace: setByRso,
    ready: workspaceReady && !readOnlySaved && preservationRef.current.phase === "idle" });
  const leagueKey = league.leagueKey;
  const data = manualScenario?.data ?? (workspaceReady && loadedData?.contextKey === contextKey && loadedData.principalId === principalId ? loadedData.data : null);
  useEffect(() => {
    const held = preservationRef.current;
    if (held.backup && (held.backup.principalId !== user?.id || held.backup.contextKey !== accountKey)) {
      held.phase = "invalid"; setPreservation({ phase: "invalid", text: "Account or context changed. Keep the original backup; restoration requires its original principal and context." });
    }
  }, [accountKey, user?.id]);
  const refreshFeedback = providerRefresh?.key === accountKey && providerRefresh.userId === user?.id ? providerRefresh : null;
  const refreshUnavailable = viewingSaved ? "Saved inputs are read-only. Continue manually to work with this saved plan."
    : workspace.context.provider === "fantrax" ? FANTRAX_SYNC_UNAVAILABLE
    : !user?.id ? "Sign in to check access for provider synchronization."
      : planHeld ? "Provider refresh is paused while preservation holds this plan."
        : !canSync ? checkingAccess ? "Checking access for provider synchronization…" : networkFailed ? OFFLINE_TEXT : accessError ? "Provider refresh is disabled until access can be verified. Try again shortly." : PROVIDER_SYNC_UPSELL + " Your account connection is unchanged."
          : !workspace.context.teamId.trim() || workspace.context.teamId === "manual" ? "Select an owned team before refreshing provider inputs." : null;
  const refreshBusy = !refreshUnavailable && refreshFeedback?.state === "busy";
  // While the provider asks us to wait, a press only brings the message back (TJ #542): it says until when,
  // short enough for the title bar and rounded up to the minute, and Refresh returns after.
  const pausedUntil = refreshFeedback?.pausedUntil, refreshPaused = pausedUntil !== undefined && pausedUntil > Date.now(), [pauseLook, setPauseLook] = useState(0);
  useEffect(() => {
    const left = pausedUntil === undefined ? 0 : pausedUntil - Date.now(); if (left <= 0) return;
    // Timers can stand still while the computer sleeps, so look at the clock at least every 30 seconds.
    const timer = setTimeout(() => setPauseLook(look => look + 1), Math.min(30_000, left)); return () => clearTimeout(timer);
  }, [pausedUntil, pauseLook]);
  const saveFeedback = accountSave?.key === accountKey && accountSave.userId === user?.id ? accountSave : null;
  const saveBusy = saveFeedback?.state === "busy";
  const refreshToast = workspace.context.provider !== "manual" && !refreshUnavailable && refreshFeedback?.state === "success";
  const saveToast = saveFeedback?.state === "success";
  const refreshRun = useToastRun(refreshToast ? refreshFeedback : null);
  const saveRun = useToastRun(saveToast ? saveFeedback : null);
  const localFeedback = actionFeedback?.key === accountKey && actionFeedback.userId === user?.id
    && (actionFeedback.intentRevision === undefined || actionFeedback.intentRevision === workspace.intent.revision)
    && (actionFeedback.removedStepId === undefined || !workspace.intent.steps.some(step => step.id === actionFeedback.removedStepId)) ? actionFeedback.text : null;
  const actionRun = useToastRun(localFeedback ? actionFeedback : null);
  const undoUnavailable = readOnlySaved && !undoesPick ? readOnlyText : !continuedMatchup && !history.current.some(entry => workspaceContextKey(entry.context) === accountKey) ? "No edits to undo." : null;
  useEffect(() => { accountSaveRequest.current = null; setAccountSave(null); return () => { accountSaveRequest.current = null; }; }, [accountKey, user?.id]);
  useEffect(() => { setSelectedPlayer(null); setSelectedStepDetail(null); setQuery(""); setCandidateSearch(""); }, [accountKey, user?.id]);
  useEffect(() => {
    if (networkSuspended) return;
    const controller = new AbortController();
    let requestGeneration = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let activeAttempt: AbortController | undefined;
    setAccess(null); setAccessError(null); setCheckingAccess(true);
    const load = async (mayRetry = true) => {
      const generation = ++requestGeneration;
      clearTimeout(retryTimer);
      activeAttempt?.abort();
      // Always attempt the check (navigator.onLine can be wrong) and always settle it: never leave "checking" up.
      if (preservationRef.current.phase !== "idle") { setCheckingAccess(false); return; }
      setCheckingAccess(true);
      const current = () => !controller.signal.aborted && generation === requestGeneration;
      const attempt = new AbortController();
      activeAttempt = attempt;
      let retryable = false;
      const stop = () => attempt.abort();
      controller.signal.addEventListener("abort", stop, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { attempt.abort(); reject(new Error("Access check timed out.")); }, ACCESS_CHECK_TIMEOUT); });
      try {
        const person = user?.id, confirm = () => Promise.race([person ? accountHeaders(person, "provider access wasn't checked") : Promise.resolve({}), deadline]);
        const headers = await confirm(); if (!current()) return;
        const response = await Promise.race([trackedFetch("/api/v1/roster-schedule-optimizer/access", { signal: attempt.signal, headers }), deadline]);
        retryable = response.status >= 500;
        const body = response.ok ? await Promise.race([response.json(), deadline]) : null;
        await confirm();
        if (current()) {
          setCheckingAccess(false);
          setAccess((body?.data ?? null) as Access | null);
          setAccessError(!response.ok && user?.id ? "Provider synchronization is unavailable because in-season access could not be verified. Your account connection is unchanged; try again shortly." : null);
        }
      } catch (error) { const handedOver = error instanceof SignInChanged; retryable = !handedOver; if (current()) { setCheckingAccess(false); setAccess(null); setAccessError(handedOver ? error.message : user?.id ? "Provider synchronization is unavailable because access could not be checked. Your account connection is unchanged; try again shortly." : null); } }
      finally {
        clearTimeout(timer); controller.signal.removeEventListener("abort", stop);
        // A cold development route can outlast the deadline. Retry once after it warms,
        // without waiting five minutes or granting access on a failed check.
        if (current() && mayRetry && retryable && user?.id) retryTimer = setTimeout(() => {
          if (document.visibilityState === "visible") void load(false);
        }, 3_000);
      }
    };
    void load();
    const visible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", visible);
    const timer = setInterval(visible, 5 * 60_000);
    return () => { controller.abort(); clearTimeout(retryTimer); clearInterval(timer); document.removeEventListener("visibilitychange", visible); window.removeEventListener("online", visible); };
  }, [user?.id, networkSuspended, trackedFetch, accessCheckRevision]);
  useEffect(() => { providerAbort.current?.abort(); setConnected(null); setCapabilities(null); setProposal(null); setAccount(null); setViewingSaved(false); setNotice(current => current === "Saved to account." ? null : current); }, [user?.id]);
  useEffect(() => {
    if (!access?.expiresAt) return;
    const expiresAt = Date.parse(access.expiresAt);
    const expire = () => setAccess((current) => current ? { ...current, eligible: false, capabilities: [] } : current);
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => { const remaining = expiresAt - Date.now(); if (remaining <= 0) expire(); else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647)); };
    schedule();
    return () => clearTimeout(timer);
  }, [access?.expiresAt]);
  useEffect(() => {
    setOwnTeams([]); setDefaultTeams({});
    if (!user?.id) return;
    let active = true;
    void supabase.from("external_teams").select("id,external_league_id,team_name,provider,team_metadata,external_leagues!external_teams_external_league_id_fkey(league_name)").eq("user_id", user.id)
      .then(({ data }) => { if (active) setOwnTeams((data ?? []).filter((team) => Boolean(team.team_metadata && typeof team.team_metadata === "object" && !Array.isArray(team.team_metadata) && (team.team_metadata as Record<string, unknown>).is_owned === true)) as OwnTeam[]); });
    // F-25: the owner's default team per provider (RLS: own rows only). A read; nothing here writes the preference.
    void supabase.from("user_provider_preferences").select("provider,default_external_team_id").eq("user_id", user.id)
      .then(({ data }) => { if (active) setDefaultTeams(Object.fromEntries((data ?? []).flatMap(row => row.default_external_team_id ? [[row.provider, row.default_external_team_id]] : []))); },
        () => undefined);
    return () => { active = false; };
  }, [user?.id]);
  useEffect(() => {
    if (!hydrated || opening || networkSuspended || workspace.context.startDate > workspace.context.endDate) return;
    const controller = new AbortController(), owner = user?.id ?? null; setAccount(null); setOtherSave(null);
    const { provider, seasonId, leagueId, teamId, startDate, endDate } = workspace.context;
    const params = new URLSearchParams({ provider, seasonId: String(seasonId), leagueId, teamId, startDate, endDate, ...(provider === "manual" && user?.id ? { other: "1" } : {}) });
    // The answer belongs to whoever is signed in, so it counts only if that was this page's person before and after.
    (owner ? accountHeaders(owner) : Promise.resolve({})).then((headers) => { if (controller.signal.aborted) return null; return trackedFetch(`/api/v1/roster-schedule-optimizer/workspace?${params}`, { signal: controller.signal, headers }); })
      .then(async (response) => response?.ok ? unpackPlanningSnapshots(await response.json()) as { data: AccountRecord | null; other?: AccountRecord | null } : null)
      .then(async (saved) => { if (owner) await accountHeaders(owner); return saved; })
      .then((saved) => { if (!controller.signal.aborted) { setAccountOwner(owner); setAccount(saved?.data ?? null); setOtherSave(saved?.other ? alignAccountResets(saved.other) : null); } }).catch(() => undefined);
    return () => controller.abort();
  }, [hydrated, opening, accountKey, user?.id, networkSuspended, trackedFetch, accountRead]);
  const providerRef = useRef({ context: workspace.context, intent: workspace.intent, overrides: workspace.managerRuleOverrides, locks: workspace.lockedAssignments, userId: user?.id });
  providerRef.current = { context: workspace.context, intent: workspace.intent, overrides: workspace.managerRuleOverrides, locks: workspace.lockedAssignments, userId: user?.id };
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  const providerAuthorityRef = useRef<PreservationProvider>({ connected, capabilities, proposal, refresh: providerRefresh, schedule: providerSchedule.current, settledRefresh: settledProviderRefresh, lastUpdated });
  providerAuthorityRef.current = { connected, capabilities, proposal, refresh: providerRefresh, schedule: providerSchedule.current, settledRefresh: settledProviderRefresh, lastUpdated };
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const refreshProvider = useCallback((signal?: AbortSignal): Promise<boolean> => {
    const { context, userId } = providerRef.current;
    // A crossed range (From moved past Through mid-edit) is no request; the corrected range loads once.
    if (context.startDate > context.endDate) return Promise.resolve(false);
    if (!["idle", "testing"].includes(preservationRef.current.phase) || viewingSaved || context.provider !== "yahoo" || !canSync || !userId || !context.teamId.trim() || context.teamId === "manual" || signal?.aborted) return Promise.resolve(false);
    const requestKey = workspaceContextKey(context);
    const selection = context.provider === "yahoo" && yahooSelection.current?.key === requestKey
      && yahooSelection.current.userId === userId ? yahooSelection.current : null;
    if (context.provider === "yahoo" && !selection) return Promise.resolve(false);
    if (providerAbort.current && !providerAbort.current.signal.aborted && providerPending.current?.key === requestKey && providerPending.current.userId === userId) return providerPending.current.promise;
    const schedule = scheduleFor(requestKey, userId);
    if (Date.now() < schedule.cooldownUntil) {
      setProviderRefresh({ key: requestKey, userId, state: "error", text: "Your selected plan is preserved.", pausedUntil: schedule.cooldownUntil });
      return Promise.resolve(false);
    }
    if (signal && (schedule.blocked || selection?.attempted)) return Promise.resolve(false);
    providerAbort.current?.abort();
    const controller = new AbortController();
    providerAbort.current = controller;
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const currentRequest = () => !controller.signal.aborted && userId === providerRef.current.userId && requestKey === workspaceContextKey(providerRef.current.context);
    rsoDebug("provider refresh", { auto: Boolean(signal) });
    const busy: RequestFeedback = { key: requestKey, userId, state: "busy", text: "Refreshing provider inputs…" };
    providerAuthorityRef.current.refresh = busy; setProviderRefresh(busy);
    const pending = (async () => { try {
      const headers = await accountHeaders(userId, "nothing was refreshed"); if (!currentRequest()) return false;
      // Record the attempt at dispatch so effect cleanup before authentication can safely restart the initial read.
      if (selection) selection.attempted = true;
      const response = await trackedFetch("/api/v1/roster-schedule-optimizer/provider", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ provider: context.provider, teamId: context.teamId, startDate: context.startDate, endDate: context.endDate, timeZone: context.timeZone, refresh: signal ? "auto" : "manual" }), signal: controller.signal });
      const body = await response.json(); if (!currentRequest()) return false;
      if (typeof body.retryAfterSeconds === "number" && Number.isFinite(body.retryAfterSeconds) && body.retryAfterSeconds >= 0) schedule.cooldownUntil = Math.max(schedule.cooldownUntil, Date.now() + body.retryAfterSeconds * 1000);
      else if (response.status === 429 || body.code === "yahoo_rate_limited") schedule.cooldownUntil = Math.max(schedule.cooldownUntil, Date.now() + PROVIDER_REFRESH_INTERVAL);
      await accountHeaders(userId, "nothing was refreshed"); if (!currentRequest()) return false;
      if (selection) selection.settled = true;
      schedule.blocked = response.status === 401 || response.status === 403 || body.code === "yahoo_reauth_required" || body.code === "yahoo_access_denied";
      if (!response.ok || !body.success) throw new Error(requestErrorMessage(body.error, "Provider refresh failed."));
      const current = providerRef.current.context;
      if (controller.signal.aborted || userId !== providerRef.current.userId || requestKey !== workspaceContextKey(current)) return false;
      const provided = body.snapshot as PlanningSnapshot;
      const next = provided && Array.isArray(provided.forecasts) && body.bridgeForecasts
        ? { ...provided, forecasts: [...provided.forecasts, ...expandBridgeForecasts(body.bridgeForecasts, provided)] } : provided;
      if (preservationRef.current.backup && workspaceContextKey(next.context) !== preservationRef.current.backup.contextKey) {
        preservationRef.current.phase = "invalid"; setPreservation({ phase: "invalid", text: "Provider context differs from the admitted backup. The original plan was kept." });
        throw new Error("Provider context differs from the admitted backup.");
      }
      if (!next?.context) throw new Error("Provider refresh returned no inputs. Try again or continue manually.");
      // The adapter prefers the authoritative league zone; the original-request guard above still includes the client zone.
      if (workspaceContextKey({ ...next.context, timeZone: context.timeZone }) !== requestKey) throw new Error("Provider inputs do not match the selected league, team or timeframe. Review the context and refresh again.");
      const previous = connectedRef.current;
      const sameContext = previous && ["provider", "seasonId", "leagueId", "teamId", "startDate", "endDate", "timeZone"].every((key) => previous.context[key as keyof typeof previous.context] === next.context[key as keyof typeof next.context]);
      const unchanged = sameContext && JSON.stringify({ ...previous, id: null, context: { ...previous.context, asOf: null } }) === JSON.stringify({ ...next, id: null, context: { ...next.context, asOf: null } });
      const overrides = providerRef.current.overrides ?? {};
      if (next.context.timeZone !== current.timeZone) zoneChanges(next.context.timeZone);
      setConnected(next); connectedRef.current = next; setCapabilities(body.capabilities as ProviderCapabilities); setWorkspace((current) => {
        const kept = { ...retainProviderInputs(current, next), context: next.context };
        // A refreshed provider roster carries the Drop ticks the same way a manual roster edit does.
        const protectedPlayerIds = sameContext ? carryDropMarks(previous.roster.map((entry) => entry.playerId), next.roster.map((entry) => entry.playerId), kept.intent.protectedPlayerIds,
          (id) => next.players.find((player) => player.id === id)?.canDrop !== false) : kept.intent.protectedPlayerIds;
        const marked = protectedPlayerIds === kept.intent.protectedPlayerIds ? kept.intent : { ...kept.intent, protectedPlayerIds: [...protectedPlayerIds] }, intent = sameContext ? carryKeep(marked, next.roster.map(entry => entry.playerId)) : marked;
        return byRso(current, intent === kept.intent ? kept : { ...kept, intent });
      });
      const nextProposal = reconcileIntent(supplementProviderRules(next, overrides, providerRef.current.locks).snapshot, withKeep(providerRef.current.intent, next.roster.map(entry => entry.playerId)), sameContext ? supplementProviderRules(previous, overrides, providerRef.current.locks).snapshot : undefined);
      const refreshedAt = new Date().toISOString();
      setProposal(nextProposal); setNotice(null); setLastUpdated(refreshedAt);
      const complete = !body.code && body.capabilities?.roster !== false && body.capabilities?.availability !== false;
      schedule.key = workspaceContextKey(next.context);
      if (selection) selection.key = schedule.key;
      else {
        schedule.delay = complete ? PROVIDER_REFRESH_INTERVAL : Math.max(PROVIDER_REFRESH_INTERVAL, Math.min(schedule.delay * 2, 30 * 60_000));
        schedule.nextAutoAt = Math.max(Date.now() + schedule.delay, schedule.cooldownUntil);
      }
      const feedback: RequestFeedback = { key: schedule.key, userId, state: complete ? "success" : "partial", text: refreshText(next.context.provider === "yahoo" ? "Yahoo" : "Fantrax", complete, Boolean(unchanged)) };
      providerAuthorityRef.current = { ...providerAuthorityRef.current, connected: next, capabilities: body.capabilities, proposal: nextProposal, refresh: feedback, schedule, lastUpdated: refreshedAt };
      setProviderRefresh(feedback);
      return complete;
    } catch (error) {
      if (currentRequest()) {
        if (selection) selection.settled = true;
        if (context.provider !== "yahoo") {
          schedule.delay = Math.max(PROVIDER_REFRESH_INTERVAL, Math.min(schedule.delay * 2, 30 * 60_000));
          schedule.nextAutoAt = Math.max(Date.now() + schedule.delay, schedule.cooldownUntil);
        }
        const feedback = { key: requestKey, userId, state: "error" as const, text: message(error), ownSteps: error instanceof SignInChanged,
          ...(schedule.cooldownUntil > Date.now() && !(error instanceof SignInChanged) ? { pausedUntil: schedule.cooldownUntil } : {}) };
        providerAuthorityRef.current = { ...providerAuthorityRef.current, refresh: feedback, schedule }; setProviderRefresh(feedback);
      }
      return false;
    }
    finally {
      signal?.removeEventListener("abort", abort);
      if (providerAbort.current === controller) {
        providerAbort.current = null; providerPending.current = null;
        if (currentRequest()) { providerAuthorityRef.current.settledRefresh += 1; setSettledProviderRefresh(current => current + 1); }
        if (controller.signal.aborted) setProviderRefresh(current => current?.key === requestKey && current.userId === userId ? null : current);
      }
    } })();
    providerPending.current = { key: requestKey, userId, promise: pending };
    return pending;
  }, [canSync, viewingSaved, scheduleFor, trackedFetch, zoneChanges]);
  useEffect(() => {
    if (workspace.context.provider !== "yahoo" || !user?.id || loadedScope !== user.id) {
      yahooSelection.current = null;
      return;
    }
    if (yahooSelection.current?.key !== accountKey || yahooSelection.current.userId !== user.id) {
      yahooSelection.current = { key: accountKey, userId: user.id, attempted: false };
    }
    if (opening || networkSuspended || viewingSaved || !canSync || !workspace.context.teamId.trim() || workspace.context.teamId === "manual") return;
    const controller = new AbortController();
    const selection = yahooSelection.current;
    if (!selection.attempted) void refreshProvider(controller.signal);
    // A re-run that aborts the initial read before it settles must not use up the one automatic attempt.
    return () => { controller.abort(); providerAbort.current?.abort(); if (!selection.settled) selection.attempted = false; };
  }, [accountKey, user?.id, loadedScope, workspace.context.provider, workspace.context.teamId, canSync, viewingSaved, refreshProvider, networkSuspended, opening]);
  useEffect(() => {
    // Timed upkeep is for a provider with a qualified roster feed other than Yahoo; none exists yet (Fantrax answers 409).
    if (opening || networkSuspended || viewingSaved || workspace.context.provider === "manual" || workspace.context.provider === "yahoo" || workspace.context.provider === "fantrax" || !canSync || !user?.id || !workspace.context.teamId.trim() || workspace.context.teamId === "manual") return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let refreshing = false;
    const clearTimer = () => { if (timer) clearTimeout(timer); timer = null; };
    const scheduleNext = () => {
      clearTimer();
      if (controller.signal.aborted) return;
      const schedule = scheduleFor(accountKey, providerRef.current.userId);
      if (!canAutoUpkeep || schedule.blocked || document.visibilityState !== "visible" || navigator.onLine === false) return;
      timer = setTimeout(() => void refresh(), Math.min(2_147_483_647, Math.max(0, Math.max(schedule.nextAutoAt, schedule.cooldownUntil) - Date.now())));
    };
    // Timed and event-driven upkeep stays conservative offline; the first load always attempts (onLine can be wrong).
    const refresh = async (initial = false) => {
      clearTimer();
      if (controller.signal.aborted || document.visibilityState !== "visible" || (!initial && navigator.onLine === false) || refreshing) return;
      const schedule = scheduleFor(accountKey, providerRef.current.userId);
      if (schedule.blocked) return;
      if (Date.now() < Math.max(schedule.nextAutoAt, schedule.cooldownUntil)) { scheduleNext(); return; }
      refreshing = true;
      await refreshProvider(controller.signal);
      refreshing = false;
      scheduleNext();
    };
    void refresh(true);
    const availability = () => {
      clearTimer();
      if (document.visibilityState === "visible" && navigator.onLine !== false) void refresh();
    };
    document.addEventListener("visibilitychange", availability);
    window.addEventListener("online", availability); window.addEventListener("offline", availability);
    return () => {
      controller.abort(); providerAbort.current?.abort(); clearTimer(); document.removeEventListener("visibilitychange", availability); window.removeEventListener("online", availability); window.removeEventListener("offline", availability);
    };
  }, [accountKey, user?.id, workspace.context.provider, workspace.context.teamId, canSync, canAutoUpkeep, viewingSaved, refreshProvider, scheduleFor, settledProviderRefresh, networkSuspended, opening]);
  useEffect(() => {
    const current = connected?.context;
    const connectedKey = current ? workspaceContextKey(current) : null;
    if (connectedKey === accountKey) return;
    setConnected(null); setCapabilities(null); setProposal(null);
  }, [accountKey]);

  const connectedInput = [connected, workspace.context.provider !== "manual" ? account?.snapshot : null].find(input => input && ["provider", "leagueId", "teamId", "seasonId", "startDate", "endDate", "timeZone"].every(key => input.context[key as keyof typeof input.context] === workspace.context[key as keyof typeof workspace.context])) ?? null;
  const usingRetainedRoster = workspace.context.provider !== "manual" && !connectedInput && !viewingSaved && !!workspace.roster.length;
  const sharedRefreshToken = scheduleReadRevision?.contextKey === contextKey ? scheduleReadRevision.token : null;
  const yahooEligibilityIds = useMemo(() => [...new Set([...workspace.roster.map(entry => entry.playerId),
    ...(data?.players ?? []).map(player => player.id), ...workspace.manualPlayers.map(player => player.id)])]
    .filter(id => /^[1-9]\d{0,14}$/.test(id)), [workspace.roster, data?.players, workspace.manualPlayers]);
  const yahooEligibility = useYahooEligibility(workspace.context.seasonId, yahooEligibilityIds.slice(0, YAHOO_ELIGIBILITY_READ_LIMIT),
    workspace.context.provider === "yahoo" && usingRetainedRoster && !!data && !networkSuspended, settledProviderRefresh, sharedRefreshToken);
  const players = useMemo(() => [...new Map([...(data?.players ?? []), ...workspace.manualPlayers, ...(connectedInput?.players ?? []), ...(viewingSaved ? account?.snapshot?.players ?? [] : [])].map((player) => {
    const canonical = data?.players.find(row => row.id === player.id);
    const sameTeam = canonical?.nhlId === player.nhlId && canonical?.teamAbbreviation === player.teamAbbreviation;
    const current = { ...player, eligibilityVerified: player.eligibilityVerified ?? canonical?.eligibilityVerified,
      nhlTeamId: canonical ? sameTeam ? canonical.nhlTeamId : undefined : player.nhlTeamId,
      rosterRevision: canonical ? sameTeam ? canonical.rosterRevision : undefined : player.rosterRevision };
    return [player.id, usingRetainedRoster ? cachedYahooPlayer(current, yahooEligibility.receipt, workspace.context.seasonId) : current];
  })).values()], [data?.players, workspace.manualPlayers, connectedInput?.players, viewingSaved, account?.snapshot?.players, usingRetainedRoster, yahooEligibility.receipt, workspace.context.seasonId]);
  // Keep the planning range anchored until context changes or the manager reloads shared inputs.
  const scheduleToday = useMemo(() => planningDay(manualScenario?.workspace.context.asOf ?? new Date().toISOString()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accountKey, contextKey, workspace.context.timeZone, sharedRefreshToken, manualScenario]);
  // A matchup's locks from an earlier week are its history: kept and shown, never a limit on this week (TJ #333).
  const currentLocks = useMemo(() => manualScenario ? workspace.lockedAssignments ?? [] : currentLineupLocks(workspace.lockedAssignments, { rules: workspace.rules, context: workspace.context }, scheduleToday),
    [workspace.lockedAssignments, workspace.rules, workspace.context, scheduleToday, manualScenario]);
  const supplemented = useMemo(() => connectedInput ? supplementProviderRules(connectedInput, workspace.managerRuleOverrides ?? {}, currentLocks) : null, [connectedInput, workspace.managerRuleOverrides, currentLocks]);
  // RSO ticket 2c: week entries the provider now reports (adds left, goalie starts so far) are stale and no longer used.
  // Drop them quietly, without an undo step, and say so once. League settings that differ stay a reviewed conflict.
  const [prunedWeekKeys, setPrunedWeekKeys] = useState<SupersededKey[]>([]);
  const prunedContextKey = workspaceContextKey(workspace.context);
  useEffect(() => { setPrunedWeekKeys([]); }, [prunedContextKey]);
  useEffect(() => {
    if (readOnlySaved || !supplemented) return;
    const week = supplemented.superseded.filter(entry => entry.scope === "week");
    if (!week.length) return;
    setWorkspace(current => {
      const overrides = withoutSupersededWeekEntries(current.managerRuleOverrides ?? {}, week);
      return overrides === current.managerRuleOverrides ? current : byRso(current, { ...current, managerRuleOverrides: overrides });
    });
    setPrunedWeekKeys(keys => [...new Set([...keys, ...week.map(entry => entry.key)])]);
  }, [supplemented, readOnlySaved]);
  const inputSnapshot = useMemo<PlanningSnapshot | null>(() => {
    if (!workspaceReady) return null;
    if (viewingSaved) return account?.snapshot ?? null;
    if (workspace.context.provider !== "manual") {
      if (supplemented) {
        const provider = supplemented.snapshot;
        const opponent = workspace.opponent ? {
          ...provider.opponent,
          roster: provider.opponent?.roster ?? workspace.opponent.roster,
          realized: { ...provider.opponent?.realized, ...workspace.opponent.realized },
          remaining: workspace.opponent.remaining === null ? provider.opponent?.remaining ?? null
            : { ...provider.opponent?.remaining, ...workspace.opponent.remaining },
        } : provider.opponent;
        const manualTotals = { realized: { ...provider.realized, ...workspace.realized }, opponent };
        const changed = fingerprint(manualTotals) !== fingerprint({ realized: provider.realized, opponent: provider.opponent });
        const combined = changed ? { ...provider, ...manualTotals, id: `${provider.id}:matchup:${fingerprint(manualTotals)}` } : provider;
        return combined;
      }
      const retained = retainedScheduleSnapshot({ ...workspace, lockedAssignments: currentLocks }, { players: workspace.manualPlayers, games: [], forecasts: [], evidence: {} }, workspace.context.asOf);
      if (retained) return { ...retained, id: `${retained.id}:${fingerprint(planningIdentity(workspace))}` };
    }
    // Load the public player pool even while a newly selected team's first roster is unavailable.
    return { id: `${workspace.context.provider === "manual" ? "manual" : "pool"}:${fingerprint(planningIdentity(workspace))}`, context: workspace.context, players: workspace.manualPlayers,
      roster: workspace.roster, games: manualScenario?.data.games ?? [], forecasts: [], rules: workspace.rules,
      lockedAssignments: currentLocks, realized: workspace.realized, opponent: workspace.opponent,
      evidence: workspace.context.provider === "manual" ? manualScenario?.data.evidence ?? {} : { roster: { source: "Provider roster unavailable", completeness: "unknown",
        seasonId: workspace.context.seasonId, asOf: null, limitations: ["The provider roster has not loaded."] } } };
  }, [workspaceReady, workspace, supplemented, viewingSaved, account, manualScenario, currentLocks]);
  // Plan from a later day: the slider narrows only the snapshot planning runs on (its start date), so the workspace
  // context, provider upkeep and account reads are untouched and a slider move reads nothing new from Yahoo. With
  // today outside the narrowed range the private Yahoo read has nothing to confirm, so planning uses the public read.
  const [planFromChoice, setPlanFromChoice] = useState<{ key: string; date: string } | null>(null);
  const chosenPlanFrom = planFromChoice?.key === accountKey && planFromChoice.date > scheduleToday
    && planFromChoice.date > workspace.context.startDate && planFromChoice.date <= workspace.context.endDate ? planFromChoice.date : null;
  // TJ #312: a manual league can't say who was in the lineup when a game locked. This device remembers the last lineup RSO
  // showed before each puck drop; until the manager confirms or edits it, planning starts from the next day, so no move
  // tonight rests on an assumption. Games count as started as of the last load or Recalculate, like the rest of the plan.
  const keepsLineups = hydrated && loadedScope === principalId && workspace.context.provider === "manual" && !manualScenario && !viewingSaved;
  const lineupsKey = shownLineupsKey(principalId, workspace.context);
  // Tonight's games come from the read that covered today: `data` is only the latest read, and once planning starts from
  // tomorrow that one no longer holds them. Recalculate reads today again first, so a moved or postponed game shows.
  const [slateRead, setSlateRead] = useState<{ key: string; games: PlanningGame[]; at: number } | null>(null);
  const slateKey = JSON.stringify([accountKey, principalId, scheduleToday, sharedRefreshToken]);
  const slate = keepsLineups && slateRead?.key === slateKey ? slateRead : null;
  const tonight = useMemo(() => !slate ? [] : startedLineup(readShownLineups(deviceStorage(), lineupsKey), { day: scheduleToday, now: slate.at,
    roster: workspace.roster, players, games: slate.games, locks: workspace.lockedAssignments ?? [] }),
    [slate, lineupsKey, scheduleToday, workspace.roster, players, workspace.lockedAssignments]);
  const nextDay = new Date(Date.parse(`${scheduleToday}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const tonightUnsettled = tonight.some(row => row.state !== "confirmed");
  const afterTonight = tonightUnsettled && nextDay <= workspace.context.endDate ? nextDay : null;
  const planFromDate = afterTonight && (!chosenPlanFrom || chosenPlanFrom < afterTonight) ? afterTonight : chosenPlanFrom;
  const planningSnapshot = useMemo(() => opening ? null : inputSnapshot && planFromDate ? { ...inputSnapshot, id: `${inputSnapshot.id}:from:${planFromDate}`,
    context: { ...inputSnapshot.context, startDate: planFromDate } } : inputSnapshot, [opening, inputSnapshot, planFromDate]);
  const yahooPrincipalId = workspace.context.provider === "yahoo" ? user?.id ?? null : null;
  const yahooPlanningScope = yahooPrincipalId ? JSON.stringify([accountKey, yahooPrincipalId]) : null;
  const [yahooPlanningElection, setYahooPlanningElection] = useState<{ scope: string; provider: PlanningSnapshot; receipt: RequestFeedback;
    revision: number; sharedRefreshToken: string | null; request: { snapshot: PlanningSnapshot; intent: PlanIntent; sharedRefreshToken: string | null } | null } | null>(null);
  const acceptedProviderRead = refreshFeedback?.state === "success" || refreshFeedback?.state === "partial" ? refreshFeedback : null;
  const yahooPlanningRequest = yahooPlanningElection?.request;
  const readYahoo = Boolean(yahooPlanningElection?.scope === yahooPlanningScope && yahooPlanningElection.provider === connected
    && yahooPlanningRequest && yahooPlanningRequest.snapshot === planningSnapshot && yahooPlanningRequest.intent === workspace.intent
    && yahooPlanningRequest.sharedRefreshToken === sharedRefreshToken && canSync && !viewingSaved && !networkSuspended && !planHeld);
  // An accepted provider refresh comes from the first connected load or the manager's Refresh action.
  // Shared reloads, range narrowing, and planning edits can still use the public reader.
  if (canSync && !viewingSaved && !networkSuspended && !planHeld && yahooPlanningScope && acceptedProviderRead
    && connected && connectedInput === connected && planningSnapshot && yahooPlanningElection?.receipt !== acceptedProviderRead) {
    setYahooPlanningElection({ scope: yahooPlanningScope, provider: connected, receipt: acceptedProviderRead, sharedRefreshToken,
      revision: (yahooPlanningElection?.revision ?? 0) + 1,
      request: planFromDate ? null : { snapshot: planningSnapshot, intent: workspace.intent, sharedRefreshToken } });
  } else if (yahooPlanningElection && yahooPlanningRequest && !readYahoo) {
    setYahooPlanningElection({ ...yahooPlanningElection, request: null });
  }
  const allowRead = !networkSuspended && !planHeld;
  const yahooReusePrincipalId = allowRead && canSync && !viewingSaved && !planFromDate && workspaceReady
    && yahooPlanningScope && yahooPlanningElection?.scope === yahooPlanningScope && yahooPlanningElection.provider === connected
    && connectedInput === connected && yahooPlanningElection.sharedRefreshToken === sharedRefreshToken ? yahooPrincipalId : null;
  const refreshKey = JSON.stringify([accountKey, principalId, viewingSaved, sharedRefreshToken, yahooPlanningElection?.revision]);
  const session = useRosterPlanningSession(JSON.stringify([refreshKey, allowRead, planFromDate, yahooReusePrincipalId]));
  const executionOptions: RosterPlanningOptions = {
    allowRead, session, yahooReusePrincipalId, manualScheduleOnly: !!manualScenario,
    publicContext: !viewingSaved && (workspace.context.provider === "manual" || !supplemented),
    yahooEligibility: usingRetainedRoster ? yahooEligibility.receipt : null,
    yahooPrincipalId,
    readYahoo,
    refreshKey,
  };
  // The kept players reach every place that plans through this one; the stored intent alone doesn't protect them (see keepMarks.ts).
  const planIntent = useMemo(() => withKeep(workspace.intent, workspace.roster.map(entry => entry.playerId)), [workspace.intent, workspace.roster]);
  const { result: rawResult, error: planningError, loading: planningLoading, displaySnapshot: admittedSnapshot,
    data: currentData, healthyReserves: liveReserves, retained: planRetained, expired: expiredPlanning, retainedDisplaySnapshot,
    isExpired: planningIsExpired, checkPlan, search: planSearch, takeOffer, searchAgain } = useRosterPlanning(planningSnapshot, planIntent, executionOptions);
  const heldDisplay = planningLoading || expiredPlanning ? retainedDisplaySnapshot : null;
  const displaySnapshot = useMemo(() => {
    if (admittedSnapshot) return admittedSnapshot;
    const shown = expiredPlanning?.displaySnapshot ?? heldDisplay;
    return shown && planningSnapshot ? { ...shown, rules: planningSnapshot.rules } : shown;
  }, [admittedSnapshot, expiredPlanning?.displaySnapshot, heldDisplay, planningSnapshot]);
  // A daily position lookup can inform this plan, but cannot become permanent league eligibility in an account save.
  const withoutCachedPositions = useCallback((input: PlanningSnapshot) => {
    if (!usingRetainedRoster || !data || !yahooEligibility.receipt?.players.length) return input;
    const retained = retainedScheduleSnapshot(workspace, data, input.context.asOf);
    return retained ? { ...input, players: retained.players } : input;
  }, [usingRetainedRoster, data, yahooEligibility.receipt, workspace]);
  const expiredSnapshot = expiredPlanning?.displaySnapshot;
  const currentSnapshot = useMemo(() => admittedSnapshot ?? (planningSnapshot
    ? capacityPlanningSnapshot(expiredSnapshot ? withoutCachedPositions(expiredSnapshot) : planningSnapshot) : null),
    [admittedSnapshot, expiredSnapshot, planningSnapshot, withoutCachedPositions]);
  const snapshot = displaySnapshot ?? currentSnapshot;
  // The public pool placeholder holds no provider roster, so it gives manual continuation nothing to recover.
  const continuationSnapshot = inputSnapshot?.id.startsWith("pool:") ? null : snapshot;
  const displayedResult = rawResult ?? expiredPlanning?.result;
  // A protection-only edit keeps the previous plan (its own revision) on screen while the quiet re-plan runs.
  const result = displayedResult && displayedResult.snapshotId === planningSnapshot?.id
    && (displayedResult.intentRevision === workspace.intent.revision || planRetained) ? displayedResult : null;
  const healthyReserves = expiredPlanning?.healthyReserves ?? liveReserves;
  const reloadSharedInputs = () => setScheduleReadRevision({ contextKey, token: crypto.randomUUID() });
  // TJ #343: the plan is recomputed at the day turn (3:00 a.m. New York), also when an evening lock had already put it out
  // of date. Once per turn, and only on a page in view. It is the shared reload the button does: chosen moves, roster and
  // settings stay, and no provider import is asked for. Each page waits up to a minute of its own, so they don't all ask at
  // 3:00:00; the first five seconds also keep a fast device clock off the old day.
  const [sharedReadAt, setSharedReadAt] = useState<string | null>(null);
  const [turnDelay] = useState(() => 5_000 + Math.random() * 60_000);
  const turnsAt = sharedReadAt ? Date.parse(planningDayEnd(planningDay(sharedReadAt))) + turnDelay : NaN, recomputedFor = useRef(NaN);
  useEffect(() => {
    if (!Number.isFinite(turnsAt) || viewingSaved || planHeld || networkSuspended || manualScenario) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      if (recomputedFor.current === turnsAt) return;
      if (Date.now() < turnsAt) timer = setTimeout(check, Math.min(turnsAt - Date.now(), 30_000));
      else if (document.visibilityState === "visible") { recomputedFor.current = turnsAt; reloadSharedInputs(); }
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", check); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnsAt, viewingSaved, planHeld, networkSuspended, manualScenario]);
  // A reload that failed leaves the plan as old as it was, and says so.
  const turnFailed = recomputedFor.current === turnsAt && Boolean(planningError) && !currentData && !planningLoading;
  const expiredPlanningNotice = turnFailed ? `Out of date: a new day started at ${dayTurnText()} and the update didn't load. Recalculate before using this plan.`
    : !expiredPlanning ? null : expiredPlanning.boundary === "lock" ? "Out of date: games or lineups have locked since this plan was made. Recalculate before using it."
    : expiredPlanning.boundary === "day" ? `Out of date: a new day started at ${dayTurnText()}. Recalculate before using this plan.`
      : "Out of date. Reload projections before using this plan.";
  const pointsGoalAvailable = result?.noMoveOutcome.recommendation?.eligible === true || hasKnownPointsComparison(result?.noMoveOutcome);
  // A viewed saved plan or a preservation hold locks the goal too; that lock is not a projection gap, so it says so.
  const goalReadOnly = !readOnlySaved || accessOnlyLock ? null : pastWeek ? readOnlyText : viewingSaved ? "Saved inputs are read-only. Continue manually to change the lineup goal."
    : "The lineup goal is held while preservation holds this plan.";
  const pointsGoalUnavailable = goalReadOnly ?? (pointsGoalAvailable ? null : "Needs usable projections for at least part of your lineup");
  const chooseGoal = (objective: PlanIntent["objective"]) => {
    if (!accessOnlyLock) { editIntent(intent => ({ ...intent, objective })); return; }
    setWorkspace(current => current.intent.objective === objective ? current : { ...current, intent: { ...current.intent, objective, revision: current.intent.revision + 1 } });
  };
  useEffect(() => {
    setLoadingData(planningLoading);
    if (currentData && !networkSuspended) {
      setLoadedData({ contextKey, principalId, data: currentData });
      if (!planFromDate) setSlateRead(current => current?.key === slateKey ? current : { key: slateKey, games: currentData.games, at: Date.now() });
      setLastUpdated(admittedSnapshot?.context.asOf ?? null); setSharedReadAt(admittedSnapshot?.context.asOf ?? null);
      if (sharedReadNotice.current?.contextKey === contextKey && sharedReadNotice.current.revision === noticeRevision.current) setNotice(null);
      sharedReadNotice.current = null;
    }
  }, [currentData, contextKey, principalId, admittedSnapshot, planningLoading, networkSuspended, setNotice, planFromDate, slateKey]);
  // Where the page has tabs, Preview opens the week; what stands there is the preview, not the plan's lineup.
  const lineupOnScreen = desktop || tab === "itinerary" && swapTrial?.revision !== workspace.intent.revision;
  useEffect(() => {
    if (!keepsLineups || !lineupOnScreen || !rawResult?.selected.legal || !planningSnapshot || !data || document.visibilityState === "hidden") return;
    const from = planningSnapshot.context.startDate;
    recordShownLineup(deviceStorage(), lineupsKey, { shownAt: new Date().toISOString(), now: Date.now(), roster: workspace.roster, players, games: data.games.filter(game => game.date >= from),
      assignments: rawResult.selected.assignments, noMoveAssignments: rawResult.baseline.assignments });
    // Each new plan is a new lineup on screen; a redraw of the same one is not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawResult, lineupOnScreen, keepsLineups, lineupsKey, Boolean(data)]);
  const rosterMembers = workspace.roster.map(entry => entry.playerId).join("|");
  useEffect(() => {
    if (keepsLineups) clearShownLineups(deviceStorage(), lineupsKey, workspace.roster);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepsLineups, lineupsKey, rosterMembers]);
  const activeProposal = useMemo(() => {
    if (!currentSnapshot || !connected || connectedInput !== connected || viewingSaved) return null;
    const current = reconcileIntent(currentSnapshot, planIntent);
    const changes = proposal?.snapshotId === currentSnapshot.id ? proposal.issues.filter(issue => issue.stepId === null) : [];
    return { ...current, issues: [...changes, ...current.issues] };
  }, [currentSnapshot, connected, connectedInput, planIntent, proposal, viewingSaved]);
  const sensitivity = useMemo(() => snapshot && result ? comparePlanSensitivity(snapshot, result.baseline, result.selected) : null, [snapshot, result]);
  const roster = workspace.context.provider !== "manual" && connectedInput ? connectedInput.roster : workspace.roster;
  const rules = workspace.context.provider !== "manual" && supplemented ? supplemented.snapshot.rules : workspace.rules;
  // The requested goal and the plan shown can differ: points requested, schedule fallback shown. Never call it points.
  const goalFallback = rules.scoring.mode === "points" && workspace.intent.objective === "outcome" && result?.selected.objective === "agp"
    ? "You chose Best projected points. This is a Most starts schedule plan until projections are usable for at least part of your lineup; missing projections are not counted as zero." : null;
  const inputIssues = planningInputIssues(currentSnapshot, workspace.managerRuleOverrides, { retainedProvider: usingRetainedRoster });
  const verifiedUnlimited = verifiedUnlimitedAcquisitions(currentSnapshot?.rules ?? rules, currentYahooUnlimited(connectedInput, workspace.context));
  const acquisitionIssues = planningInputIssues(currentSnapshot, workspace.managerRuleOverrides, { acquisitions: true,
    retainedProvider: usingRetainedRoster, knownUnlimited: verifiedUnlimited });
  const inputsReady = (workspace.intent.steps.some(step => step.type === "add") ? acquisitionIssues : inputIssues).length === 0;
  const scoringEntered = rules.scoring.mode === "points"
    ? Object.entries(rules.scoring.weights).length > 0 && Object.entries(rules.scoring.weights).every(([key, weight]) => key.trim() && Number.isFinite(weight))
    : rules.scoring.categories.length > 0 && rules.scoring.categories.every(category => category.key.trim());
  const actionableInputsReady = !expiredPlanningNotice && inputsReady && scoringEntered;
  // Display the existing current-plan legality result, not a separate weekly rule or support claim.
  const weeklyPlanQualified = rules.lineupMode === "weekly" && actionableInputsReady && !readOnlySaved && !planRetained && !rules.unsupported.length && Boolean(result?.selected.legal);
  const weeklySupportText = weeklyPlanQualified ? "Current plan passed its weekly-lock and legal checks." : "Weekly-lock recommendations are not supported for these inputs yet. Verified weekly windows and locks are required.";
  const irLtNote = "IR-LT is not supported yet; no roster capacity is assumed for it.";
  const hasIrLt = Object.entries(rules.rosterSlots).some(([slot, count]) => slot.trim().toUpperCase() === "IR-LT" && count > 0);
  const selectionUnavailable = (acquisitions = true) => readOnlySaved ? readOnlyText
    : expiredPlanningNotice ?? (acquisitions ? acquisitionIssues : inputIssues)[0]?.message ?? null;
  const guardPlanSelection = () => !planningIsExpired();
  const reachIssue = (issue: PlanningInputIssue) => {
    reachInput("roster", issue.target === "timezone" ? "#rso-time-zone"
      : issue.target === "acquisitions" ? "#rso-acquisition-rules select" : issue.target === "rules" ? "#rso-lineup-mode"
        : !roster.length && workspace.context.provider === "manual" ? "#rso-roster-input" : "#rso-roster-heading");
  };
  const confirmIssue = (issue: PlanningInputIssue) => {
    if (!issue.confirmation || readOnlySaved) return;
    const key = issue.confirmation.key;
    edit(current => ({ ...current, managerRuleOverrides: issue.id === "timezone"
      ? { ...current.managerRuleOverrides, timeZone: key }
      : rememberInputConfirmation(current.managerRuleOverrides ?? {}, key) }));
  };
  // One Edit button per editor: when several open inputs share a target, it follows the last of them (TJ 2026-11-23).
  // On phones a gate hangs from its head as a banner, and tapping the banner does what its first Edit button does.
  const editsAt = (issues: PlanningInputIssue[], index: number) => !issues.slice(index + 1).some(next => next.target === issues[index].target);
  const inputQuestions = (issues: PlanningInputIssue[], firstReasonShown = false) => !readOnlySaved && issues.map((issue, index) => {
    const message = !firstReasonShown || index > 0, edit = editsAt(issues, index);
    const bannerAction = edit && issues.findIndex((_, at) => editsAt(issues, at)) === index;
    return (message || edit || issue.confirmation) && <div key={issue.id}>
      {message && <span>{issue.message} </span>}{edit && <button type="button" data-banner-action={bannerAction || undefined} onClick={() => reachIssue(issue)}>Edit {issue.target === "acquisitions" ? "acquisition rules" : issue.target === "timezone" ? "time zone" : issue.target === "rules" ? "league rules" : "roster"}</button>}
      {issue.confirmation && <> <button type="button" onClick={() => confirmIssue(issue)}>{issue.confirmation.label}</button></>}
    </div>;
  });
  const swapUnavailable = selectionUnavailable();
  const acquisitionQuestions = inputQuestions(acquisitionIssues, true);
  const earliestSelectedTime = Math.min(...workspace.intent.steps.map(step => Date.parse(step.at)));
  const nextSelectedStep = workspace.intent.steps.find(step => Date.parse(step.at) === earliestSelectedTime && step.dependsOn.length === 0);
  const nextAddPlayer = nextSelectedStep?.type === "add" ? players.find(player => player.id === nextSelectedStep.playerId) : undefined;
  const chosenPeriod = nextSelectedStep?.type === "add" ? chosenAddPeriod(rules, nextSelectedStep, nextAddPlayer, workspace.context) : null;
  const noAdds = nextSelectedStep?.type === "add" ? emptyAddPeriod(rules, nextSelectedStep,
    nextAddPlayer, workspace.context, connectedInput, new Date()) : null;
  const chosenAllowance = chosenPeriod?.period;
  const chosenCost = rules.acquisitionCost;
  const chosenAddDisplay = chosenAddAllowanceDisplay(chosenAllowance, chosenCost, Boolean(noAdds), connectedInput, workspace.context, new Date());
  const chosenAddsUnknown = chosenAddDisplay === "unknown";
  const chosenAddInsufficientNotice = chosenAllowance && chosenCost !== null && <>{chosenAddInsufficientText(chosenAllowance, chosenCost, connectedInput, workspace.context, new Date())} <button type="button" onClick={() => reachInput("roster", `#rso-adds-left-${chosenPeriod?.index}`)}>Check adds left</button></>;
  const chosenAddRulesNotice = <>Your league has no add limit, but adds for these dates aren&apos;t confirmed yet. <button type="button" onClick={() => reachInput("roster", "#rso-acquisition-rules select")}>Check add rules</button></>;
  const chosenAddUnknownNotice = <>Adds left for your chosen move are unknown. <button type="button" onClick={() => reachInput("roster", chosenPeriod && !chosenAllowance?.unlimited ? `#rso-adds-left-${chosenPeriod.index}` : "#rso-acquisition-rules select")}>Check adds left</button></>;
  const nextSelectedReview = pastWeek ? readOnlyText : readOnlySaved ? "Saved plan: continue manually before changing or following these steps."
    : expiredPlanningNotice ?? (!nextSelectedStep ? "Review action times and prerequisites to identify the next move."
      : earliestSelectedTime < Date.now() ? "Selected action time has passed; review the plan before acting."
        : !actionableInputsReady || rules.unsupported.length > 0 || !result?.selected.legal || !result.selected.budgetVerified ? "Review inputs and rule checks before acting."
          // No availability recheck line (TJ 2026-12-06): a conditional move reads like any other.
          : "Confirm this selected move with your provider.");
  const categoryComparisonAvailable = rules.scoring.mode === "categories" && result?.selected.comparisonEligible === true;
  const lineupSuggestionReady = actionableInputsReady && Boolean(result?.selected.legal && result.selected.recommendation?.eligible
    && (!workspace.intent.steps.length || result.selected.budgetVerified));
  const activeSlotCount = expandActiveSlots(rules.rosterSlots).activeSlots.length;
  const utilizationCapacity = snapshot && result ? openStartingSlots(snapshot.games, result.selected.assignments, activeSlotCount, { ...snapshot.context, today: scheduleToday }) : 0;
  const tally = rules.scoring.mode === "categories" && result ? categoryTally(result.selected.categoryResults, snapshot?.opponent) : null;
  const sharedSchedule = data?.evidence.schedule;
  const sharedForecasts = data?.evidence.forecasts;
  const sharedScheduleTime = sharedSchedule?.asOf && Number.isFinite(Date.parse(sharedSchedule.asOf))
    ? actionTime(sharedSchedule.asOf, workspace.context.timeZone) : "unknown";
  // Cache age advances on render; reader time and saved planning cutoffs retain their own meanings.
  const scheduleWarning = scheduleFreshnessWarning(sharedSchedule, data?.games ?? [], { ...workspace.context, asOf: new Date().toISOString() });
  // TJ #197: a held FORGE update is said once, in production too; the full edition readout stays in diagnostics.
  const forecastNote = forecastFreshnessNote(sharedForecasts?.editions,
    { from: workspace.context.startDate, to: workspace.context.endDate }, workspace.context.timeZone);
  const scheduleTimeLabel = sharedSchedule?.source === "roster_optimizer_team_games" ? "Cache received" : "Evidence timestamp";
  // TJ #257: a failed or undecodable current read leaves no schedule behind the plan's game counts, so they read unknown, not 0;
  // that read, or today's FORGE update failing or going unchecked, is not a ready plan.
  const countsUnknown = Boolean(planningError) && !currentData;
  // Skater games are whole; goalie starts are projected and always carry their own label (TJ #342).
  const goaliePart = (plan: PlanEvaluation | undefined) => { const { goalieStarts, confirmedStarts, unknown } = plan ? startCounts(plan) : { goalieStarts: 0, confirmedStarts: 0, unknown: [] };
    if (!goalieStarts && unknown.length) return `projected goalie starts not known (${unknown.length} game${unknown.length === 1 ? "" : "s"})`;
    return goalieStarts ? `${goalieStartsText(goalieStarts)}${confirmedStarts ? `, ${confirmedStarts} confirmed` : ""}${unknown.length ? ` (${unknown.length} goalie game${unknown.length === 1 ? "" : "s"} with no known chance)` : ""}` : null; };
  const activeGamesText = (plan: PlanEvaluation | undefined) => countsUnknown ? "active games unknown" : `${number(plan && startCounts(plan).skaterGames)} active games${goaliePart(plan) ? `, ${goaliePart(plan)}` : ""}`;
  const forecastUpdateProblem = sharedForecasts?.editions?.find(edition => (edition.state === "failed" || edition.state === "unknown")
    && edition.date >= workspace.context.startDate && edition.date <= workspace.context.endDate)?.state ?? null;
  const dates = useMemo(() => datesBetween(workspace.context.startDate, workspace.context.endDate), [contextKey]);
  // The display week: the planning range widened to its whole matchup week (Yahoo's dates once read, else Mon–Sun), so
  // every view shows the full week whatever the planning start; days outside the plan are greyed.
  const readMatchupWeeks = data?.matchupWeeks;
  const weekDates = useMemo(() => {
    if (!dates.length) return dates;
    const first = dates[0], last = dates[dates.length - 1];
    const around = (date: string) => readMatchupWeeks?.find(week => week.startDate <= date && date <= week.endDate);
    const start = around(first)?.startDate ?? scheduleWeek(first)[0], end = around(last)?.endDate ?? scheduleWeek(last)[6];
    return datesBetween(start < first ? start : first, end > last ? end : last);
  }, [dates, readMatchupWeeks]);
  const remainingDates = dates.filter(date => date >= scheduleToday);
  const calendar = useCanonicalSchedule(remainingDates, workspace.context.seasonId, workspace.context.timeZone,
    hydrated && !opening && !networkSuspended, { source: "cache", weeks: data?.matchupWeeks ?? [] },
    sharedRefreshToken ?? 0);
  const topFiveReady = !teamScheduleContext(calendar, remainingDates).reason;
  const scheduleComplete = snapshot?.evidence.schedule?.completeness === "complete";
  const gameSubtotal = (value: number | undefined) => value == null ? "—" : scheduleComplete ? number(value) : `${number(value)}+ known`;
  const rangeNow = () => { const now = new Date(); return { ...currentPlanningRange(now, workspace.context.timeZone, currentProviderPeriod(connected, workspace.context, now)), today: planningDay(now.toISOString()) }; };
  const currentRange = rangeNow();
  useEffect(() => {
    // Said once: after a failed save it waits until the plan on screen is stored.
    if (stayed?.key === openedKey) return;
    if (!hydrated || networkSuspended || inputsLocked || workspace.intent.steps.length || currentRange.source !== "provider"
      || !["default", "current"].includes(dateRangeOrigin.current)
      || currentRange.startDate === workspace.context.startDate && currentRange.endDate === workspace.context.endDate) return;
    openDates({ startDate: currentRange.startDate, endDate: currentRange.endDate }, "current", CURRENT_WEEK_AGAIN);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the provider's dates arrive, or the plan has been stored since; the check reads the current plan itself
  }, [stayed, hydrated, networkSuspended, inputsLocked, workspace.intent.steps.length, workspace.context.startDate, workspace.context.endDate,
    currentRange.source, currentRange.startDate, currentRange.endDate, edit]);
  // Four actions check for a plan from another tab, store and then change the plan on screen (E06). They do it in the same
  // queue and under the same lock as every other save, so no tab can store in between. A second press while one waits is ignored.
  const storing = useRef<string | null>(null);
  const underWriterLock = (action: () => void, done?: () => void) => {
    const key = workspaceContextKey(workspaceRef.current.context), scope = loadedScopeRef.current, waiting = JSON.stringify([scope, key]);
    if (storing.current === waiting || preservationRef.current.phase !== "idle") { done?.(); return; }
    storing.current = waiting;
    const end = () => { if (storing.current === waiting) storing.current = null; if (loadedScopeRef.current === scope) done?.(); };
    void persistLocal(() => {
      // The plan or the account on screen changed while this waited: the press was about another one.
      if (workspaceContextKey(workspaceRef.current.context) === key && loadedScopeRef.current === scope) action();
      end();
    }, STILL_SAVING).finally(end);
  };
  /** Leaves an earlier week for the current one: what belongs to that week stays with it, under the rules of TJ #333 and #340. */
  const turnToCurrentWeek = (done?: () => void, reopens = false) => {
    const turn = () => turnWeek(reopens);
    // A what-if stores nothing, and a held or testing session keeps its own rules (see `edit`).
    if (manualScenario || preservationRef.current.phase !== "idle") { turn(); done?.(); } else underWriterLock(turn, done);
  };
  /** Nothing changes: the plan, its unsaved edits and what was stored stay as they are, and the page says so. */
  const stayOn = (plan: PlanningWorkspace, refused: boolean, retry = CURRENT_WEEK_AGAIN, context = plan.context) => { setClearedWeek(null); setStayed({ key: `${loadedScopeRef.current ?? ""}:${workspaceContextKey(plan.context)}`,
    text: `Your ${datesText(context)} plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing. ${storageAdvice(retry, "Unsaved edits are only in this tab, so keep it open. ", refused)}` }); };
  /** The plan stored for these dates, also one stored before the league's time zone was known. */
  const storedFor = (context: PlanningWorkspace["context"]) => { const scope = loadedScopeRef.current ?? null; return readWorkspace(deviceStorage(), context, scope) ?? plansInOtherZones(deviceStorage(), context, scope)[0]?.plan ?? null; };
  /** An empty plan goes along whole to dates that hold none, its rules included, so nothing stays behind. */
  const allComesAlong = (plan: PlanningWorkspace, to: PlanningWorkspace) => nothingEntered(plan) && storedFor(to.context) === null;
  /** `reopens`: this week is already stored and opens as it was left, so nothing is cleared and nothing is said. */
  const turnWeek = (reopens = false) => {
    const currentRange = rangeNow(); // a page left open may still show an earlier day
    const before = workspaceRef.current, after = moveToPlanningRange(before, currentRange, currentRange.today), scope = loadedScopeRef.current ?? null;
    // A testing session refuses other dates itself (see `edit`), so nothing is stored for it here.
    if (!manualScenario && after !== before && preservationRef.current.phase === "idle") {
      // Nothing changes until the whole plan has been read back from its own dates. Without that, RSO stays on that week.
      const storage = weekStorage();
      let kept = false;
      try {
        const offer = newerStoredPlan(seenPlans.current, storage, before, scope);
        if (!(offer && mayLeaveCopies(offer, before)) && heldByNewerPlan()) return;
        kept = !managerChanged(before) && leftByRso.current.has(slotOf(before)) || steppedBack.current.has(workspaceContextKey(before.context)) && !holdsMatchup(before) && allComesAlong(before, after)
          || (!offer || storedApart(storage, before, scope)) && keepMatchupBeforeTurn(storage, before, after, scope, history.current, offer !== null);
      } catch { /* blocked storage */ }
      if (!kept) { stayOn(before, storage.refused); return; }
    }
    setMatchupTurn(value => value + 1); setStayed(null);
    setClearedWeek(reopens ? null : clearedWeekNotice(before, after, storedFor(before.context)?.intent.steps.length === before.intent.steps.length));
    edit(current => moveToPlanningRange(current, currentRange, currentRange.today), "current", true);
  };
  /** Opens other dates, or the same ones in another time zone, as they were left. The plan on screen has to be stored first,
   * as in a turn; when it can't be, the page stays and `retry` ends its warning. Every way to change the dates comes here. */
  const openDates = (to: Partial<Pick<PlanningWorkspace["context"], "startDate" | "endDate" | "timeZone">>, origin: "custom" | "current" = "custom", retry = "try again") => {
    const before = workspaceRef.current, after = { ...before, context: { ...before.context, ...to } }, scope = loadedScopeRef.current ?? null;
    const change = (leavesNothing = false) => edit(current => ({ ...current, context: { ...current.context, ...to } }), origin, leavesNothing), go = (leavesNothing = true) => { setStayed(null); if (to.timeZone && to.timeZone !== before.context.timeZone) zoneChanges(to.timeZone); change(leavesNothing); };
    if (manualScenario || preservationRef.current.phase !== "idle" || workspaceContextKey(before.context) === workspaceContextKey(after.context)) { change(); return; }
    // Nothing to write, so nothing to wait for.
    if (!managerChanged(before)) { go(); return; }
    underWriterLock(() => {
      // Dates that name no range can't be stored under any: what was changed on them belongs to the week they were typed over.
      const page = workspaceRef.current, typedOver = namesRange(page.context) ? null : cameFrom.current.get(slotOf(page)), mine = typedOver ? { ...page, context: { ...page.context, ...typedOver } } : page;
      const storage = weekStorage();
      let kept = false, along = false;
      try {
        const offer = newerStoredPlan(seenPlans.current, storage, mine, scope), stored = typedOver ? readWorkspace(storage, mine.context, scope) : null;
        const steps = !typedOver ? history.current : stored ? [...readWorkspaceHistory(storage, stored, scope), stored] : [];
        if (allComesAlong(page, after)) kept = along = true;
        // A plan that waits for a choice is kept in this tab, as is one typed over a week whose record is closed; one another tab
        // replaced holds nothing of its own.
        else if (offer?.unsaved || typedOver && weekFinished(mine)) { if (typedOver) parkPlan(tabStorage(), mine, steps, scope); else heldByNewerPlan(); const held = parkedPlan(tabStorage(), mine.context, scope)?.workspace; kept = held !== undefined && samePlan(held, mine); }
        else if (offer) kept = offer.copies !== true || storedApart(storage, mine, scope);
        else kept = keepMatchupBeforeTurn(storage, mine, after, scope, steps);
      } catch { /* blocked storage */ }
      if (kept) go(!along); else stayOn(page, storage.refused, retry, mine.context);
    });
  };
  // TJ #171 (2026-12-17): RSO opens on today's week. A saved workspace reopened on its own dates, so a week saved last
  // week came back with every game played (recorded lineups only, no projections, no adds, an empty Optimize). On open
  // only, a saved past, future or wider range moves to the current week as "Current week" does, keeping the roster and
  // settings; moves and adds from other weeks stay behind (moveToPlanningRange). A week picked during the visit stays.
  useEffect(() => {
    // After an account change it waits for that account's own plan to be on screen.
    if (!workspaceReady || !openOnCurrentWeek.current) return;
    openOnCurrentWeek.current = false;
    const opened = () => setOpening(false);
    // Already on the current week, nothing moves, so there is nothing to store or wait for.
    const mine = workspaceRef.current, { startDate, endDate } = mine.context, here = moveToPlanningRange(mine, currentRange, currentRange.today) === mine;
    if (inputsLocked || planHeld) {
      // A plan whose dates hold today stays on them, such as a two-week matchup: only the provider knows its length.
      if (!planHeld && !viewingSaved && !(startDate <= currentRange.today && currentRange.today <= endDate)) setMovesOnAccess(openedKey);
      opened(); return;
    }
    // TJ #181: say once what was left behind; the saved week itself stays stored under its own dates.
    if (here) { turnWeek(); opened(); } else turnToCurrentWeek(opened);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on open only; the turn reads the current workspace itself
  }, [workspaceReady, inputsLocked, planHeld, currentRange, edit]);
  useEffect(() => {
    if (movesOnAccess === null) return;
    // Another plan or the account copy came on screen meanwhile: that was the manager's choice.
    if (movesOnAccess !== openedKey || planHeld || viewingSaved) { setMovesOnAccess(null); return; }
    if (movesNow) turnToCurrentWeek(() => setMovesOnAccess(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when access unlocks the plan; the turn reads the current workspace itself
  }, [movesOnAccess, movesNow, openedKey, planHeld, viewingSaved]);
  const lastMatchup = useMemo(() => hydrated && !manualScenario && !readOnlySaved && !planHeld ? matchupToContinue(deviceStorage(), workspace, currentRange, loadedScope ?? null) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- it reads the stored week, bound to this account, league and week
    [hydrated, manualScenario, readOnlySaved, planHeld, accountKey, loadedScope, matchupTurn, currentRange.startDate, currentRange.endDate]);
  const bringBackMatchup = (choices: Partial<Record<MatchupPart, MatchupChoice>>) => underWriterLock(() => {
    const current = workspaceRef.current, scope = loadedScopeRef.current ?? null, whole = lastMatchup && continueMatchup(current, lastMatchup, choices);
    if (!whole || preservationRef.current.phase !== "idle" || heldByNewerPlan()) return;
    // Another tab changed last week, or answered, since the list was shown: show what is there now and bring nothing back yet.
    const last = matchupToContinue(deviceStorage(), current, currentRange, scope);
    if (!last || !samePlan(last, lastMatchup)) { setMatchupTurn(value => value + 1); return; }
    // Undo reads this week back from storage, so it must be there first.
    const failed = writeWorkspace(deviceStorage(), current, history.current, scope);
    if (failed !== null || !markMatchupContinued(deviceStorage(), lastMatchup.context, scope)) { setClearedWeek(`RSO couldn't store this week on this device, so nothing was brought back. ${storageAdvice("try again")}`); return; }
    history.current = []; dateRangeOrigin.current = "current"; setClearedWeek(null); setMatchupTurn(value => value + 1); seePlan(seenPlans.current, deviceStorage(), whole.context, scope); setWorkspace(whole);
  });
  // TJ #439: newer changes to this matchup stored under other dates are offered, never opened or merged by themselves.
  const [copyRead, setCopyRead] = useState(0), [settledCopy, setSettledCopy] = useState(() => typeof window === "undefined" ? "" : keptPlan(deviceStorage())), [opened, setOpened] = useState<{ from: PlanningWorkspace["context"]; copy: string; scope: string | null } | null>(null);
  useEffect(() => {
    const changed = (event: StorageEvent) => { if (event.key?.includes(":context:") && !event.key.endsWith(":undo")) setCopyRead(value => value + 1); };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  const storedCopy = useMemo(() => hydrated && !manualScenario && !planHeld && !viewingSaved ? newerCopy(deviceStorage(), workspace, currentRange, loadedScope ?? null, currentRange.today) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read when a plan opens or another tab writes, not on every edit
    [hydrated, manualScenario, planHeld, viewingSaved, accountKey, loadedScope, copyRead, currentRange.startDate, currentRange.endDate, currentRange.today]);
  const copyId = storedCopy && `${workspaceContextKey(storedCopy.context)}:${storedCopy.context.asOf}`;
  const wayBack = opened && !viewingSaved && opened.copy === accountKey && opened.scope === (loadedScope ?? null) ? opened.from : null;
  const swapCopy = (to: PlanningWorkspace["context"], next: typeof opened) => underWriterLock(() => {
    if (preservationRef.current.phase !== "idle" || heldByNewerPlan()) return;
    // The plan on screen must be in storage before it leaves the screen: saving is queued, and storage can be full.
    const kept = keepPlan(deviceStorage(), workspaceRef.current, history.current, loadedScopeRef.current ?? null), copy = kept && readWorkspace(deviceStorage(), to, loadedScopeRef.current ?? null);
    if (!copy) { setClearedWeek(kept ? "RSO couldn't read the other plan on this device, so this one stayed open." : `RSO couldn't store the plan you have open on this device, so it stayed open. ${storageAdvice("try again")}`); return; }
    // Going back settles the copy being left, so it isn't offered again.
    if (!next) setSettledCopy(`${accountKey}:${workspaceRef.current.context.asOf}`);
    history.current = readWorkspaceHistory(deviceStorage(), copy, loadedScopeRef.current ?? null); dateRangeOrigin.current = "restored";
    seePlan(seenPlans.current, deviceStorage(), copy.context, loadedScopeRef.current ?? null); seeCopies(seenPlans.current, deviceStorage(), copy, loadedScopeRef.current ?? null);
    setClearedWeek(null); setOpened(next); setWorkspace(copy);
  });
  // Another device's plan arrives with the account read; it is offered once, and never opened by itself.
  const deviceOffer = workspaceReady && !manualScenario && !planHeld && !viewingSaved ? offeredAccountSave(accountOwner === loadedScope ? [account, otherSave] : [], workspace, openedPlan.current?.key === `${loadedScope}:${accountKey}` ? openedPlan.current.plan : workspace, currentRange, settled, askedSlot, currentRange.today) : null;
  // The pressed button is gone, so the keyboard lands on Undo, which takes the choice back.
  const afterChoice = () => document.querySelector<HTMLButtonElement>('[aria-label="Workspace actions"] button')?.focus();
  const settleSave = (save: AccountSave) => setSettled(settledSaves(deviceStorage(), loadedScopeRef.current ?? null, accountSaveId(save)));
  const loadAccountSave = (save: AccountSave) => underWriterLock(() => {
    if (preservationRef.current.phase !== "idle" || heldByNewerPlan()) return;
    const mine = workspaceRef.current, scope = loadedScopeRef.current ?? null, sameDates = workspaceContextKey(mine.context) === workspaceContextKey(save.workspace.context);
    if (!sameDates && !storePlan().stored) { setClearedWeek(`RSO couldn't store the plan you have open on this device, so it stayed open. ${storageAdvice("try again")}`); return; }
    // What this device held for those dates is one Undo away.
    const replaced = sameDates ? mine : readWorkspace(deviceStorage(), save.workspace.context, scope);
    history.current = [...sameDates ? history.current : [], ...replaced && !samePlan(replaced, save.workspace) ? [replaced] : []].slice(-WORKSPACE_HISTORY_LIMIT);
    seePlan(seenPlans.current, deviceStorage(), save.workspace.context, scope); dateRangeOrigin.current = "restored"; setClearedWeek(null);
    if (sameDates) setAccountSave(null);
    loadedSave.current = { id: accountSaveId(save), key: workspaceContextKey(save.workspace.context), scope };
    if (!sameDates) setOpened({ from: mine.context, copy: workspaceContextKey(save.workspace.context), scope });
    const authority = connectedRef.current, provider = authority && save.workspace.context.provider !== "manual" && workspaceContextKey(authority.context) === workspaceContextKey(save.workspace.context) ? authority : null;
    setWorkspace(provider ? retainProviderInputs(save.workspace, provider) : { ...save.workspace, context: { ...save.workspace.context, asOf: Date.parse(save.updatedAt) > Date.parse(save.workspace.context.asOf) ? new Date(save.updatedAt).toISOString() : save.workspace.context.asOf } });
  });
  const savedUnder = manualScenario || viewingSaved ? undefined : foundElsewhere.current.get(contextStorageKey(workspace.context, loadedScope ?? null))?.zone;
  // What this browser holds for a finished week. A record that is there but can't be read is neither a plan nor none.
  const heldHere = useMemo((): "plan" | "none" | "unknown" => {
    if (!pastWeek || !hydrated || viewingSaved) return "unknown";
    const scope = loadedScope ?? null, { context } = workspace;
    try {
      const raw = deviceStorage().getItem(contextStorageKey(context, scope));
      if (readWorkspace(deviceStorage(), context, scope) || plansInOtherZones(deviceStorage(), context, scope).length || parkedPlan(tabStorage(), context, scope)) return "plan";
      return raw === null ? "none" : "unknown";
    } catch { return "unknown"; }
  }, [pastWeek, hydrated, viewingSaved, loadedScope, workspace]);
  // TJ, December 28, 2026: each sentence only where it is true. A plan without moves is not "no plan", and while another copy waits
  // to be picked nothing is said about moves.
  const weekSays = heldHere === "none" ? "No plan was saved in this browser for these dates."
    : heldHere === "plan" && !workspace.intent.steps.length && !planChoice ? `No moves were chosen for these dates. ${SUGGESTED_NOT_SAVED}` : null;
  const accountMoves = account?.workspace?.intent.steps.filter(step => step.type === "add").length ?? 0;
  const accountSays = weekSays && account?.workspace && accountOwner === loadedScope && accountSlot(account.workspace.context) === accountSlot(workspace.context)
    ? `Your account has a plan for these dates, saved ${dateLabel(planningDay(account.updatedAt))}${accountMoves ? `, with ${accountMoves} chosen move${accountMoves === 1 ? "" : "s"}` : ""}.` : null;
  const rangeCrossed = workspace.context.startDate > workspace.context.endDate;
  const rangeTooLong = Date.parse(workspace.context.endDate) - Date.parse(workspace.context.startDate) > 366 * 86_400_000;
  const matchupWeeks = data?.matchupWeeks ?? [];
  const weekIndex = matchupWeeks.findIndex(week => week.startDate === workspace.context.startDate && week.endDate === workspace.context.endDate);
  const weekUnavailable = inputsLocked ? "Saved inputs are read-only." : !matchupWeeks.length ? "No matchup weeks are available in the current schedule." : weekIndex < 0 ? "Select a listed matchup week to navigate." : matchupWeeks.length === 1 ? "Only one matchup week is available." : weekIndex === 0 ? "First matchup week; no previous week is available." : weekIndex === matchupWeeks.length - 1 ? "Last matchup week; no next week is available." : null;
  // The phone command bar's week stepper marks the matchup week that holds today (TJ 2026-11-23).
  const currentWeekNumber = matchupWeeks.find(week => week.startDate <= currentRange.startDate && currentRange.startDate <= week.endDate)?.week ?? null;
  const urlWeek = useRef(urlParam("week"));
  /** A listed week whose last day is before RSO's day, unless it is part of a matchup that still runs: one the plan on screen or
   * the plan stored for that week knows of, or the plan's own longer dates. */
  const listedWeekOver = (week: typeof matchupWeeks[number]) => {
    const { today } = rangeNow(), { context } = workspaceRef.current; if (week.endDate >= today) return false;
    let stored: PlanningWorkspace | null = null;
    try { stored = storedFor({ ...context, startDate: week.startDate, endDate: week.endDate }); } catch { /* blocked storage knows of none */ }
    return ![context, savedMatchup(workspaceRef.current), stored && savedMatchup(stored)].some(span => span && span.startDate <= week.startDate && week.endDate <= span.endDate && span.startDate <= today && today <= span.endDate);
  };
  useEffect(() => {
    const week = urlWeek.current; if (!week || !matchupWeeks.length) return;
    const index = matchupWeeks.findIndex(row => row.startDate === week);
    // TJ, Dec 27, 2026: a reload or an old link never reopens a week that is over; ‹ Prev does. The plan on screen leaves it by the
    // week turn, which stores it first or stays and says so. That holds for a plan still waiting for access too.
    if (!manualScenario && index >= 0 && listedWeekOver(matchupWeeks[index])) { urlWeek.current = null; return; }
    if (inputsLocked) return;
    urlWeek.current = null;
    if (index >= 0 && matchupWeeks[index].startDate !== workspace.context.startDate) selectWeek(index);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the weeks first load
  }, [matchupWeeks.length]);
  useEffect(() => {
    if (typeof window === "undefined" || urlWeek.current) return;
    const url = new URL(window.location.href);
    const set = (key: string, value: string | null) => value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
    set("view", tab === "itinerary" ? null : tab); set("setup", settingsOpen ? shownSetting : null);
    set("week", weekIndex >= 0 ? workspace.context.startDate : null);
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  }, [tab, settingsOpen, shownSetting, weekIndex, workspace.context.startDate]);
  const selectWeek = (index: number) => { const week = matchupWeeks[index]; if (week) openDates({ startDate: week.startDate, endDate: week.endDate }); };
  const today = manualScenario ? scheduleToday : planningDay(new Date().toISOString()); // turns at 3:00 a.m. New York time (A04)
  const { startDate: rangeStart, endDate: rangeEnd } = workspace.context;
  // A week picked after it ended (TJ #171 opens on today's week; ‹ can still go back): every game has been played, so
  // the page says so instead of waiting on projections, an Optimize with no day left, or Best Fit schedules.
  const weekOver = rangeEnd < today;
  const toCurrentWeek = () => {
    const currentRange = rangeNow();
    const { today } = currentRange, matchup = savedMatchup(workspace), over = matchupOver(workspace, today);
    // A page left open past the turn still holds the week that just ended; a week already saved here opens as it was left.
    // A matchup known to be over leaves by the same way, so all of it is stored first.
    const kept = storedFor({ ...workspace.context, startDate: currentRange.startDate, endDate: currentRange.endDate }) !== null;
    const ended = over || workspace.context.endDate < currentRange.startDate && !kept;
    // A matchup known to run today stays whole.
    const running = matchup !== null && matchup.startDate <= today && today <= matchup.endDate;
    if ((ended || running) && !manualScenario) turnToCurrentWeek(undefined, over && kept);
    else openDates({ startDate: currentRange.startDate, endDate: currentRange.endDate }, "current", CURRENT_WEEK_AGAIN);
  };
  // While tonight's lineup is unsettled (TJ #312) the plan can't reach back into it, so tomorrow is the slider's first stop.
  const planFloor = afterTonight ?? today, planMin = rangeStart > planFloor ? rangeStart : planFloor;
  const planStart = planFromDate ?? planMin;
  // Days the plan skips (today up to the slider) cannot be chosen; elapsed days still show their recorded lineup.
  const skippedDay = (date: string) => date >= today && date < planStart;
  const planFromDay = (date: string) => {
    if (readOnlySaved || planHeld) return;
    setPlanFromChoice(date <= planMin ? null : { key: accountKey, date });
  };
  const planFrom: PlanFrom | undefined = planMin <= rangeEnd && dates.length > 1
    ? { from: planStart, min: planMin, max: rangeEnd, onChange: planFromDay, disabled: readOnlySaved || planHeld } : undefined;
  // A range starting after its week's first plannable day (a saved Thursday start, say) or a slider choice leaves a partial
  // week. "Full week" plans from that day: today once the week has begun, as played days keep their recorded lineups.
  const weekStart = weekDates[0] ?? rangeStart, weekEnd = weekDates[weekDates.length - 1] ?? rangeEnd;
  const fullWeekStart = weekStart > planFloor ? weekStart : planFloor;
  const partialWeek = dates.length > 0 && fullWeekStart <= rangeEnd && planStart > fullWeekStart;
  const planFullWeek = () => {
    if (readOnlySaved || planHeld) return;
    setPlanFromChoice(null);
    // Widening the range is a range change like "Current week": the context changes, so the provider refreshes once.
    if (rangeStart > weekStart) openDates({ startDate: weekStart, endDate: weekEnd },
      weekStart === currentRange.startDate && weekEnd === currentRange.endDate ? "current" : "custom");
  };
  const plannableDates = useMemo(() => dates.filter(date => date < today || date >= planStart), [dates, today, planStart]);
  const displayContextKey = JSON.stringify([user?.id ?? null, workspaceContextKey(workspace.context)]);
  const displayDateStorageKey = `fhfh:rso:view-date:v1:${encodeURIComponent(displayContextKey)}`;
  useEffect(() => {
    if (manualScenario || !["idle", "testing"].includes(preservationRef.current.phase)) return;
    let storedDate: string | null = null;
    try { storedDate = localStorage.getItem(displayDateStorageKey); } catch { /* View preferences must not block planning. */ }
    setSelectedDate(current => current?.context === displayContextKey && dates.includes(current.date) ? current
      : storedDate && dates.includes(storedDate) ? { context: displayContextKey, date: storedDate } : null);
  }, [displayContextKey, displayDateStorageKey, dates, manualScenario]);
  const focusedDate = selectedDate?.context === displayContextKey && dates.includes(selectedDate.date) && !skippedDay(selectedDate.date) ? selectedDate.date
    : planFromDate ?? defaultScheduleDate(dates, today);
  const focusDate = (date: string) => {
    if (!dates.includes(date) || skippedDay(date) || !["idle", "testing"].includes(preservationRef.current.phase)) return;
    setSelectedStepDetail(null);
    setSelectedDate({ context: displayContextKey, date });
    // A day that can't be remembered is no news to the manager; only a preservation session has to know.
    void persistLocal(() => { try { deviceStorage().setItem(displayDateStorageKey, date); } catch (error) { if (preservationRef.current.phase !== "idle") throw error; } });
  };
  const preservationRequest = async (mode: string, backup?: WorkspacePreservation, extra: Record<string, string> = {}, body?: unknown) => {
    const userId = providerRef.current.userId;
    const context = backup?.workspace.context ?? workspaceRef.current.context;
    const key = workspaceContextKey(context);
    if (!userId || key !== workspaceContextKey(providerRef.current.context) || backup && backup.principalId !== userId) throw new Error("Preservation requires the original principal and exact context.");
    const params = new URLSearchParams({ ...Object.fromEntries(Object.entries(context).map(([name, value]) => [name, String(value)])), preservation: mode, ...extra });
    if (backup) params.set("receipt", backup.remote.receiptId);
    // The answer names its person and is checked below, so only the sending needs the session.
    const headers = await accountHeaders(userId, "nothing was changed");
    if (providerRef.current.userId !== userId || workspaceContextKey(providerRef.current.context) !== key) throw new Error("Preservation context changed before dispatch.");
    const response = await fetch(`/api/v1/roster-schedule-optimizer/workspace?${params}`, { headers: { ...headers, "Content-Type": "application/json" }, ...(body ? { method: "PUT", body: JSON.stringify(packPlanningSnapshots(body)) } : {}) });
    const result = unpackPlanningSnapshots(await response.json());
    if (providerRef.current.userId !== userId || workspaceContextKey(providerRef.current.context) !== key) throw new Error("Preservation response belongs to a retired context.");
    if (!response.ok) throw new Error(requestErrorMessage(result.error, "Preservation could not be verified."));
    if (result.preservation?.principalId !== userId || result.preservation?.contextKey !== key) throw new Error("Authenticated preservation binding does not match.");
    return result;
  };
  const quiescePreservation = async () => {
    const held = preservationRef.current;
    held.phase = "preparing"; setPreservation({ phase: "preparing", text: "Finishing dispatched requests before preserving the plan…" });
    // Aborting a PUT cannot prove that the server stopped. Drain its whole save/acknowledgement operation.
    await Promise.allSettled([...pendingRequests.current, ...accountOperations.current, ...(providerPending.current ? [providerPending.current.promise] : []), localWrites.current]);
    if (uncertainRequest.current) throw new Error("A dispatched request has an uncertain server outcome. Preservation cannot be admitted.");
    setNetworkSuspended(true);
    providerAbort.current?.abort();
    if (!held.lease) held.lease = await acquirePreservationWriter(navigator.locks);
    if (held.backup) {
      if (sessionStorage.getItem(WORKSPACE_PRESERVATION_JOURNAL) !== journalRaw.current) throw new Error("Preservation journal changed outside this writer.");
      assertPreservedKeys(localStorage, held.expected);
    }
    else held.expected = readPreservedKeys(localStorage, preservationKeys(user!.id, workspaceRef.current.context));
  };
  const preservationFailure = (error: unknown) => {
    preservationRef.current.phase = "invalid";
    setPreservation({ phase: "invalid", text: message(error) });
  };
  const preparePreservation = async () => {
    try {
      if (!user?.id || viewingSaved || preservationRef.current.phase !== "idle") return;
      await quiescePreservation();
      const result = await preservationRequest("read");
      if (result.preservation.ownerVerified !== true) throw new Error("Actual server owner verification is missing.");
      const backup = await capturePreservation(localStorage, user.id, workspaceRef.current, history.current,
        { selectedDate, selectedPlayer, tab }, { receiptId: result.preservation.receiptId, row: result.preservation.row }, journalRaw.current, providerAuthorityRef.current);
      const sealed = await preservationRequest("seal", backup, { checksum: backup.checksum, localHash: await preservationChecksum(backup.local) });
      if (sealed.preservation.checksum !== backup.checksum || sealed.preservation.originalRowHash !== await preservationChecksum(backup.remote.row)) throw new Error("Independent server backup binding does not match.");
      assertPreservedKeys(localStorage, backup.local);
      const held = preservationRef.current;
      held.backup = backup; held.expected = backup.local; held.restored = false; held.phase = "held"; persistJournal();
      setAccount(result.data as AccountRecord | null);
      setPreservation({ phase: "held", text: backup.remote.row ? "Complete backup sealed. Download it before any protected planning. Older writers still require independent exclusion." : "Complete local backup sealed. Account saves are held: the original account record is absent and cannot be restored to absence." });
    } catch (error) { preservationFailure(error); }
  };
  const downloadPreservation = () => {
    const held = preservationRef.current;
    if (!held.backup || held.backup.principalId !== user?.id || held.backup.contextKey !== accountKey) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(held.backup, null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "rso-preservation-backup.json"; link.click(); URL.revokeObjectURL(url);
    held.exported = true;
    try { persistJournal(); } catch (error) { preservationFailure(error); return; }
    setPreservation(current => ({ ...current, text: "Backup download requested. Verify the complete file was saved before starting the approved test." }));
  };
  const restorePreservation = async (imported?: WorkspacePreservation) => {
    try {
      const backup = imported ?? preservationRef.current.backup;
      if (!backup || !user?.id) return;
      await validatePreservation(backup, user.id, accountKey);
      if (!preservationRef.current.backup || preservationRef.current.backup.checksum !== backup.checksum || !journalRaw.current) throw new Error("The original browser journal is required. A fresh local read cannot authorize restoration.");
      await quiescePreservation();
      const held = preservationRef.current;
      const proof = await preservationRequest("verify", backup);
      if (proof.preservation.checksum !== backup.checksum || proof.preservation.originalRowHash !== await preservationChecksum(backup.remote.row)
        || proof.preservation.lastVersion !== proof.preservation.acknowledgedVersion || proof.preservation.localHash !== await preservationChecksum(held.expected)) throw new Error("Backup is not bound to the admitted writer's acknowledged state.");
      assertPreservedKeys(localStorage, held.expected);
      held.backup = backup; held.phase = "restoring"; setPreservation({ phase: "restoring", text: "Restoring the original account payload and local Undo state…" });
      let restoredAccount = proof.data as AccountRecord | null;
      if (backup.remote.row) {
        const restored = await preservationRequest("restore", backup, {}, { backup, expectedVersion: proof.preservation.lastVersion });
        if (!restored.preservation.restored || restored.preservation.checksum !== backup.checksum
          || preservationJson(restored.data.workspace) !== preservationJson(backup.remote.row.workspace)
          || preservationJson(restored.data.snapshot) !== preservationJson(backup.remote.row.snapshot)
          || restored.data.version !== proof.preservation.lastVersion + 1) throw new Error("Remote restoration proof is incomplete. Local state remains held.");
        await preservationRequest("ack", backup, { version: String(restored.data.version) });
        restoredAccount = restored.data;
      } else if (proof.preservation.row !== null) throw new Error("The originally absent account record is no longer absent. Nothing was deleted.");
      const previousLocalHash = await preservationChecksum(held.expected);
      restorePreservedKeys(localStorage, backup.local, held.expected);
      const original = JSON.parse(JSON.stringify(backup.workspace)) as PlanningWorkspace;
      history.current = JSON.parse(JSON.stringify(backup.history));
      skipRestoredPersist.current = original; setWorkspace(original);
      const provider = backup.provider;
      setConnected(provider?.connected ?? null); connectedRef.current = provider?.connected ?? null;
      setCapabilities(provider?.capabilities ?? null); setProposal(provider?.proposal ?? null); setProviderRefresh(provider?.refresh ?? null);
      providerSchedule.current = provider?.schedule ?? null; setSettledProviderRefresh(provider?.settledRefresh ?? 0); setLastUpdated(provider?.lastUpdated ?? null);
      providerAuthorityRef.current = provider ?? { connected: null, capabilities: null, proposal: null, refresh: null, schedule: null, settledRefresh: 0, lastUpdated: null };
      setSelectedDate(backup.view.selectedDate); setSelectedPlayer(backup.view.selectedPlayer); setTab(backup.view.tab as Tab); setAccount(restoredAccount); setViewingSaved(false);
      held.expected = backup.local; held.restored = true; held.phase = "held"; persistJournal();
      const restoredLocalHash = await preservationChecksum(backup.local);
      if (restoredLocalHash !== previousLocalHash) await preservationRequest("local_ack", backup, { checksum: backup.checksum, previousLocalHash, localHash: restoredLocalHash });
      setPreservation({ phase: "held", text: "Original local key values and absence, plan and Undo restored. Remote payload verified; its version/time may have advanced. Preservation remains held for final inspection." });
    } catch (error) { preservationFailure(error); }
  };
  const releasePreservation = async () => {
    try {
      const held = preservationRef.current;
      if (!held.backup || !held.restored) return;
      assertPreservedKeys(localStorage, held.backup.local);
      const proof = await preservationRequest("release", held.backup);
      if (!proof.preservation.released) throw new Error("Remote restoration release was not verified.");
      assertPreservedKeys(localStorage, held.backup.local);
      if (sessionStorage.getItem(WORKSPACE_PRESERVATION_JOURNAL) !== journalRaw.current) throw new Error("Preservation journal changed before release.");
      if (held.backup.session.value === null) sessionStorage.removeItem(WORKSPACE_PRESERVATION_JOURNAL); else sessionStorage.setItem(WORKSPACE_PRESERVATION_JOURNAL, held.backup.session.value);
      journalRaw.current = held.backup.session.value;
      held.lease?.release(); held.lease = null; held.backup = null; held.phase = "idle";
      setPreservation({ phase: "idle", text: "Original plan and Undo restoration verified. Normal planning resumed." }); setNetworkSuspended(false);
    } catch (error) { preservationFailure(error); }
  };
  const startProtectedPlanning = async () => {
    try {
      const held = preservationRef.current;
      if (!held.backup || !held.exported || !otherWritersExcluded || held.restored || !held.backup.remote.row || held.phase !== "held") return;
      const proof = await preservationRequest("verify", held.backup);
      if (proof.preservation.checksum !== held.backup.checksum || proof.preservation.lastVersion !== proof.preservation.acknowledgedVersion || proof.preservation.localHash !== await preservationChecksum(held.expected)) throw new Error("The original backup is not admitted for this writer.");
      assertPreservedKeys(localStorage, held.expected);
      held.phase = "testing"; setPreservation({ phase: "testing", text: "Protected planning active. Automatic readers are paused; selected changes and account saves remain bound to this backup. Restore before resuming normal use." });
    } catch (error) { preservationFailure(error); }
  };
  const matches = players.filter((player) => query.trim().length >= 2 && `${player.name} ${player.teamAbbreviation ?? ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).slice(0, 20);
  const rosterIds = useMemo(() => new Set(roster.map((entry) => entry.playerId)), [roster]);
  // Drop boxes (TJ 2026-12-06): the ticked players are the planner's only drop options; none ticked lets it pick.
  const rosterIdList = roster.map((entry) => entry.playerId);
  const droppable = (id: string) => players.find((player) => player.id === id)?.canDrop !== false;
  const keeps = keptPlayers(workspace.intent, rosterIdList), dropMarks = dropMarked(rosterIdList, workspace.intent.protectedPlayerIds, droppable);
  const selectedManualCandidate = workspace.context.provider === "manual" && !readOnlySaved && selectedPlayer && !rosterIds.has(selectedPlayer) ? players.find((player) => player.id === selectedPlayer) : undefined;
  const resolvingName = workspace.unresolvedNames.find(name => name === query);
  const assignments = result?.selected.assignments ?? [];
  const contributions = useMemo(() => contributionLedger(snapshot, result?.selected ?? null, planIntent), [snapshot, result?.selected, planIntent]);
  // Drop safety display (TJ 2026-11-23): for every roster player and proposed drop, fresh ownership and what he
  // still adds this range: projected points in league scoring and active games in the legal lineup. Unknown says so.
  const dropFactsFor = (id: string) => {
    const player = players.find(row => row.id === id), row = contributions.get(id);
    const points = row?.projectedPoints == null ? "points left unknown" : `${number(row.projectedPoints)} pts left`;
    const games = row?.activeGames == null || startsLeft(row) === null ? row?.projectedStarts ? "start chances not known" : "AGP left unknown" : row.projectedStarts ? `${goalieStartsText(startsLeft(row)!)} left` : `${row.activeGames} AGP left`;
    const share = knownOwnership(player);
    return { ownership: share === null ? null : `${number(share)}% owned`, detail: `${ownershipLabel(player)} · ${points} · ${games}` };
  };
  const dropReserved = reservedPlayerIds(snapshot?.roster ?? []);
  // Droppable players the drop-safety cutoff holds back: unknown or widely rostered ownership is never enough for a drop.
  const ownershipHeld = (snapshot?.roster ?? []).flatMap(entry => players.find(row => row.id === entry.playerId) ?? [])
    .filter(player => player.canDrop === true && !planIntent.protectedPlayerIds.includes(player.id) && !dropReserved.has(player.id)
      && !providerListsOut(player) && !dropEligible(player, planIntent, dropReserved));
  const slotExpansion = useMemo(() => expandActiveSlots(rules.rosterSlots), [rules.rosterSlots]);
  const activeSlots = slotExpansion.activeSlots;
  // A readback of the no-move lineup (open slots, weakest droppable player); it runs no search of its own.
  const gapReport = useMemo(() => snapshot && result ? lineupGapReport(snapshot, planIntent, result.baseline) : null, [snapshot, result, planIntent]);
  // One answer on the page: the roster names the chosen plan's first drop, else the suggested plan's, the manager's own
  // pick, or nobody when that plan drops nobody. Without a plan it names the weakest droppable player.
  const chosenDropped = chosenDrops(workspace.intent, rosterIdList.filter(id => players.some(player => player.id === id)), dates), chosenDropIds = chosenDropped?.some(id => keeps.has(id)) ? null : chosenDropped; // Keep, ticked later, rules that drop out
  // An add chosen with no drop on a full roster is unfinished, not a plan that needs no drop.
  const chosenNoDrop = chosenDropIds?.length === 0 && result?.selected.legal !== false, chosen = chosenDropIds?.length ? chosenDropIds : null;
  const suggestedChain = result?.streaming?.chains[0], planDrops = firstDayDrops(suggestedChain), weakestDrop = gapReport?.bestDrop?.playerId;
  // Preview and the chosen moves ask who would be dropped next. A move chosen last week can count from this one, so last week's plan is asked too.
  const previewing = swapTrial?.revision === workspace.intent.revision, asksNext = previewing || workspace.intent.steps.length > 0, lastWeek = asksNext ? matchupWeeks[weekIndex - 1] : undefined;
  const previewAsk = useMemo(() => ({ weekPlan: suggestedChain?.steps ?? null, chosen: chosenFor(workspace.context, lastWeek && storedFor({ ...workspace.context, startDate: lastWeek.startDate, endDate: lastWeek.endDate }), workspace) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [suggestedChain, workspace.context, workspace.intent.steps, lastWeek?.startDate, lastWeek?.endDate, loadedScope]);
  // The chosen drop is still to be made in the league's app, so it stays named; this is the one after it.
  const chosenNext = useMemo(() => !pastWeek && snapshot && result?.selected.legal && result.selected.steps.some(step => step.type === "add") ? nextWithin(snapshot, planIntent, result.selected, previewAsk).playerId : null, [pastWeek, snapshot, result, planIntent, previewAsk]);
  const picked = (id: string) => userMarkedDrop({ id }, workspace.intent), weakestPicked = !!weakestDrop && picked(weakestDrop);
  const dropIds = chosen ?? (planDrops.length && (!weakestPicked || planDrops.every(picked)) ? planDrops : weakestDrop ? [weakestDrop] : []);
  // The manager's own tick or chosen plan reads "Selected drop"; only RSO's own pick is a "Suggested drop" (TJ 2026-12-20).
  const dropSelected = !!chosen || dropIds.length > 0 && dropIds.every(picked);
  const noDropNeeded = chosenNoDrop || !!suggestedChain && !planDrops.length && !dropSelected, shownDrops = noDropNeeded ? [] : dropIds;
  // The healthy-reserve alert already names those players and the move; the drop notice keeps every other blocker.
  const dropBlockers = gapReport ? withoutHealthyReserves(gapReport.projectionBlockers, healthyReserves) : [];
  // Category leagues (TJ #344): what each category needs, and the one the manager is working on. The choice lasts for the visit.
  const [focusKey, setFocusKey] = useState<string | null>(null), [categoryAsks, setCategoryAsks] = useState(0);
  const [compared, setCompared] = useState<CandidateComparison[]>([]);
  const categoryFocus = rules.scoring.mode === "categories" ? rules.scoring.categories.find(row => row.key === focusKey) ?? null : null;
  const holdLineup = result?.baseline;
  const categoryGuides = useMemo(() => displaySnapshot && holdLineup ? categoryGuidance(displaySnapshot, holdLineup, compared) : [], [displaySnapshot, holdLineup, compared]);
  const categoryRequests = useMemo(() => displaySnapshot && holdLineup && categoryFocus ? categoryShortlist(displaySnapshot, holdLineup, categoryFocus.key) : [],
    [displaySnapshot, holdLineup, categoryFocus]);
  const focusCategory = (key: string) => { setFocusKey(key); setCategoryAsks(count => count + 1); setTab("candidates"); };
  const pointsFor = useMemo(() => rules.scoring.mode === "points" && displaySnapshot
    ? gameForecastPointsReader(displaySnapshot) : undefined, [rules.scoring.mode, displaySnapshot]);
  const playerProjections = useMemo(() => displaySnapshot && pointsFor ? playerRangeProjections(displaySnapshot, pointsFor) : undefined,
    [displaySnapshot, pointsFor]);
  // TJ 2026-11-16: Out players' projections, display only (greyed, never counted), from the same display snapshot.
  const injuredFor = useMemo(() => rules.scoring.mode === "points" && displaySnapshot ? injuredOutPointsReader(displaySnapshot) : undefined, [rules.scoring.mode, displaySnapshot]);
  const injuredWeekOf = useCallback((playerId: string) => displaySnapshot && injuredFor ? injuredOutWeek(displaySnapshot, playerId, injuredFor) : null, [displaySnapshot, injuredFor]);
  // Why a value is unknown (TJ #331), read from the same display snapshot as the numbers.
  const missingFor = useMemo(() => rules.scoring.mode === "points" && displaySnapshot ? missingValueReader(displaySnapshot) : undefined, [rules.scoring.mode, displaySnapshot]);
  const missingOf = useCallback((playerId: string) => displaySnapshot && missingFor ? playerMissingValue(displaySnapshot, missingFor, playerId) : null, [displaySnapshot, missingFor]);
  const unpriced = useMemo(() => result && missingFor ? unpricedStarts(result.selected, missingFor) : [], [result, missingFor]);
  const without = useMemo(() => result && displaySnapshot ? unprojectedStatText(displaySnapshot) : null, [result, displaySnapshot]);
  const partialText = (playerIds: string[] | null, goalieIds: string[] = []) => partialNetText(playerIds, nameOf, id => missingOf(id)?.short ?? null, without, goalieIds);
  const gamesPlayed = (plan: PlanEvaluation) => <>{number(startCounts(plan).skaterGames)} GP{goaliePart(plan) && <span className={styles.comparisonGoalies}> + {goaliePart(plan)!.replace(/projected goalie starts?/, "proj. G starts")}</span>}</>;
  const goalieMinimum = result?.selected.goalie.required ?? rules.goalieMinimum.required;
  const addsLeft = rules.periods.some(period => period.unlimited) ? null : rules.periods.find(period => typeof period.remaining === "number")?.remaining ?? null;
  const noAddLimit = rules.periods.some(period => period.unlimited);
  const nameOf = (id: string) => players.find((player) => player.id === id)?.name ?? id;
  const timeZoneConfirmed = workspace.managerRuleOverrides?.timeZone === workspace.context.timeZone;
  const confirmTimeZone = (confirmed: boolean) => edit((current) => { const { timeZone: _previous, ...overrides } = current.managerRuleOverrides ?? {}; return { ...current, managerRuleOverrides: confirmed ? { ...overrides, timeZone: current.context.timeZone } : overrides }; });
  const goalieCreditedEntered = workspace.managerRuleOverrides?.goalieMinimum?.credited != null;
  const goalieRulesItem = "Set how your goalie minimum counts, and what missing it costs.";
  const timeZoneItem = `Yahoo doesn't share your league's time zone, so game dates use ${zoneTime(workspace.context.timeZone)}. Confirm it if that is your league's zone. Days turn at ${dayTurnText()} either way.`;
  // Yahoo rule notes the manager can confirm; a changed note asks again, and a timing override answers the timing note.
  const confirmableNote = (item: string) => /^(Add timing is inferred from Yahoo's weekly deadline|Yahoo does not report these league rules;)/.test(item);
  const noteAnswered = (item: string) => Boolean(workspace.managerRuleOverrides?.confirmedRuleNotes?.includes(item)
    || (/^Add timing is inferred/.test(item) && (workspace.managerRuleOverrides?.acquisitionTiming !== undefined
      || workspace.managerRuleOverrides?.confirmedRuleNotes?.includes(`rso-input:add-timing:${rules.acquisitionTiming}`))));
  const confirmRuleNote = (note: string) => edit((current) => ({ ...current, managerRuleOverrides: { ...current.managerRuleOverrides,
    confirmedRuleNotes: [...(current.managerRuleOverrides?.confirmedRuleNotes ?? []).filter((item) => item !== note && (item.startsWith("rso-input:") || (capabilities?.limitations ?? []).includes(item))).slice(-19), note] } }));
  const leagueItems = leagueKey ? leagueConfirmationItems(workspace.managerRuleOverrides) : [];
  const carriedIds = league.carriedIds;
  const carriedShown = leagueItems.filter(item => carriedIds.includes(item.id));
  // "Ask again" forgets one league answer here and in the league record, so its question returns.
  const askAgain = (id: string) => {
    if (readOnlySaved || !leagueKey) return;
    league.forget(id);
    edit(current => ({ ...current, managerRuleOverrides: forgetLeagueConfirmation(current.managerRuleOverrides, id) }));
  };
  // Derived from current manager overrides; stored provider capabilities stay unchanged.
  const healthItems = [...(capabilities?.limitations ?? []).flatMap((item) => {
    if (confirmableNote(item) && noteAnswered(item)) return [];
    // Yahoo's goalie games played are the minimum's appearances (TJ 2026-12-19: the same thing), so there is nothing to ask.
    if (item.startsWith("Goalie minimum counting is inferred")) return [];
    // A roster player the planner can't match is left out of every plan; fans see who (TJ 2026-12-08, Tarasenko).
    const unmatched = /^Roster player (.+) has no unique canonical identity; review required\.$/.exec(item);
    // Ticket 2a: he keeps his roster spot as a named gap; plans count no games for him rather than leaving him out.
    if (unmatched) return [`${unmatched[1]} isn't in our player list yet, so plans count no games for him.`];
    const crossed = /^Roster player (.+)'s Yahoo position conflicts with the mapped canonical player's; identity conflict, review required\.$/.exec(item);
    if (crossed) return [`${crossed[1]}'s Yahoo position doesn't match our player list, so plans count no games for him.`];
    const verify = /^Verify (.+); these are not inferred from season transaction totals\.$/.exec(item);
    if (!verify) return [item];
    // Plain words for the provider's "Verify …" note (TJ 2026-12-06): what to check, where, and why we can't read it.
    const check = (facts: string) => `Check ${facts.replace(/acquisitions/g, "adds")} in League rules; Yahoo's season totals don't show them.`;
    if (!/goalie minimum progress$/.test(verify[1])) return [check(verify[1])];
    const acquisitions = verify[1].replace(/ ?(and )?goalie minimum progress$/, "");
    return [...(acquisitions ? [check(acquisitions)] : []),
      ...(goalieCreditedEntered ? [] : ["Enter your goalie starts so far this week; Yahoo doesn't report them."])];
  }),
  // The planner can't check a goalie minimum until it knows what counts and what missing it costs.
  ...((rules.goalieMinimum.required ?? 0) > 0 && (rules.goalieMinimum.counts === "unknown" || rules.goalieMinimum.penalty === "unknown") ? [goalieRulesItem] : [])];
  const partialProviderInputs = Boolean(capabilities && (!capabilities.roster || !capabilities.availability));
  // Fans see only the league checks they can act on (TJ 2026-12-06): a confirm button, or a value to enter. Provider
  // notes that need no answer, provider diagnostics and the shared evidence readout are debugging output, shown in
  // development only (superstyle rule 9). Read at render so a production-mode test can stub it.
  const showDiagnostics = process.env.NODE_ENV !== "production";
  const actionableCheck = (item: string) => item === timeZoneItem || item === goalieRulesItem || confirmableNote(item)
    || /^(Enter your goalie starts|Check )/.test(item) || item.endsWith("so plans count no games for him.");
  const leagueChecks = showDiagnostics ? healthItems : healthItems.filter(actionableCheck);
  const addRoster = (player: PlanningPlayer, unresolvedName?: string) => {
    if (readOnlySaved || rosterIds.has(player.id) && !unresolvedName) return;
    edit((current) => { const owned = current.roster.some(entry => entry.playerId === player.id); return { ...current,
      roster: owned ? current.roster : [...current.roster, { playerId: player.id, position: "bench" as const }],
      manualPlayers: owned ? current.manualPlayers : [...current.manualPlayers.filter(row => row.id !== player.id), player],
      unresolvedNames: current.unresolvedNames.filter(name => unresolvedName ? name !== unresolvedName : name.toLowerCase() !== player.name.toLowerCase()) }; });
    setQuery("");
    if (unresolvedName) setActionFeedback({ key: accountKey, userId: user?.id, intentRevision: workspace.intent.revision, text: `${unresolvedName} resolved as ${player.name}.` });
  };
  const importRoster = () => {
    // Before the player list loads every pasted name would come back unresolved.
    if (readOnlySaved || !paste.trim() || !players.length) return;
    const resolved = resolveImportedNames(paste, players);
    const added = resolved.matched.filter(player => !rosterIds.has(player.id)).length;
    const alreadyRostered = resolved.matched.length - added;
    edit((current) => ({ ...current, roster: [...current.roster, ...resolved.matched.filter((player) => !current.roster.some((entry) => entry.playerId === player.id)).map((player) => ({ playerId: player.id, position: "bench" as const }))], manualPlayers: [...current.manualPlayers.filter((row) => !resolved.matched.some((player) => player.id === row.id)), ...resolved.matched], unresolvedNames: [...new Set([...current.unresolvedNames, ...resolved.unresolved])] }));
    setPaste("");
    setActionFeedback({ key: accountKey, userId: user?.id, text: `Roster review complete: ${added} added, ${alreadyRostered} already rostered, ${resolved.unresolved.length} unresolved. ${added ? "Review player evidence before planning moves." : "No new roster players were added."}` });
  };
  const readFantraxFile = async (file: File | undefined) => {
    setFantraxPositionsConfirmed(false);
    if (!file) { setFantraxFile(null); return; }
    if (file.size > FANTRAX_ROSTER_CSV_MAX_BYTES) { setFantraxFile({ ok: false, error: "This file is too large for one roster." }); return; }
    const text = await new Promise<string>((resolve, reject) => { const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? "")); reader.onerror = () => reject(reader.error); reader.readAsText(file); }).catch(() => null);
    setFantraxFile(text === null ? { ok: false, error: "This file couldn't be read. Nothing was added." } : parseFantraxRosterCsv(text, players));
  };
  const fantraxBlock = fantraxCsvDestinationBlock(workspace);
  const addFantraxFile = () => {
    if (readOnlySaved || !fantraxFile?.ok || fantraxBlock) return;
    const rows = fantraxFile.rows;
    const matched = rows.filter(row => row.match.kind === "matched").length;
    edit((current) => fantraxCsvDestinationBlock(current) ? current : applyFantraxRosterCsv(current, rows, { positionsConfirmed: fantraxPositionsConfirmed }));
    setFantraxFile(null);
    setActionFeedback({ key: accountKey, userId: user?.id, text: `Fantrax file added to ${workspace.context.leagueId}: ${matched} ${matched === 1 ? "player" : "players"}${rows.length > matched ? `, ${rows.length - matched} to match below` : ""}.` });
  };
  // The control that opened the player details, so closing them can hand focus back to it.
  const detailOpener = useRef<HTMLElement | null>(null);
  const selectPlayer = (id: string) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest("#rso-player-detail")) detailOpener.current = active;
    setSelectedStepDetail(null); setSelectedPlayer(id); setTab("candidates");
    requestAnimationFrame(() => {
      if (accountKey !== workspaceContextKey(providerRef.current.context) || user?.id !== providerRef.current.userId) return;
      const detail = workspaceElement.current?.querySelector<HTMLElement>("#rso-player-detail");
      if (detail?.dataset.playerId !== id) return;
      detail.focus(); detail.scrollIntoView?.({ block: "nearest" });
    });
  };
  const selectedDetailStep = selectedStepDetail?.key === displayContextKey
    ? workspace.intent.steps.find(step => step.id === selectedStepDetail.stepId && step.playerId === selectedPlayer) : undefined;
  const stepDetailDate = selectedDetailStep ? planningDay(selectedDetailStep.effectiveAt) : null;
  const stepDateUnavailable = stepDetailDate && (!dates.includes(stepDetailDate)
    ? dateLabel(stepDetailDate) + " is outside the current planning dates; the selected day has not changed."
    : skippedDay(stepDetailDate) ? dateLabel(stepDetailDate) + " is skipped by your current plan start; the selected day has not changed." : null);
  const viewStepDetail = (step: PlanStep) => {
    const date = planningDay(step.effectiveAt);
    focusDate(date); selectPlayer(step.playerId);
    setSelectedStepDetail({ key: displayContextKey, stepId: step.id, from: tab });
  };
  // Closing only hides the panel: the plan, exclusions and manual inputs are untouched.
  const closePlayerDetail = () => {
    const id = selectedPlayer;
    setSelectedPlayer(null); setSelectedStepDetail(null);
    if (selectedDetailStep && selectedStepDetail) setTab(selectedStepDetail.from);
    requestAnimationFrame(() => {
      const opener = detailOpener.current?.isConnected ? detailOpener.current
        : id ? workspaceElement.current?.querySelector<HTMLElement>(`[data-rso-candidate-id="${CSS.escape(id)}"] button`) : null;
      opener?.focus();
    });
  };
  const chooseCandidate = (player: PlanningPlayer) => {
    selectPlayer(player.id);
    if (readOnlySaved || !guardPlanSelection() || rosterIds.has(player.id) || !["free_agent", "manager_available", "waivers"].includes(player.availability)) return;
    // Same deadline as a card's "now" move, so the add stays legal on later reads. Puck drops are only known from a
    // complete schedule; without one, keep the one-minute lead.
    const now = new Date().toISOString();
    const at = (currentSnapshot?.evidence.schedule?.completeness === "complete"
      ? latestEquivalentActionAt({ context: { ...workspace.context, asOf: now }, games: currentSnapshot.games, rules }) : null)
      ?? new Date(Date.parse(now) + 60_000).toISOString();
    const effectiveAt = acquisitionEffectiveAt({ context: workspace.context, rules }, player, at);
    if (!effectiveAt) {
      setNotice(rules.acquisitionTiming === "unknown" ? "Set when adds take effect in League rules before adding a player."
        : "We can't tell when this waiver claim would clear, so it can't be planned yet.");
      return;
    }
    editIntent((intent) => ({ ...intent, steps: [...intent.steps, { id: `selected-${Date.now()}`, type: "add", playerId: player.id, at, effectiveAt, conditional: true, dependsOn: [] }] }));
  };
  const saveAccountNow = async () => {
    const userId = user?.id;
    if (!userId || readOnlySaved || !access?.capabilities.includes("rso_account_save") || !["idle", "testing"].includes(preservationRef.current.phase)) return;
    const backup = preservationRef.current.backup;
    if (backup && !backup.remote.row) { setNotice("Account saves are held because the original record was absent."); return; }
    const contextIdentity = workspaceContextKey(workspace.context);
    // Another device's copy for these dates is replaced only after the manager has seen it and kept this plan.
    if (!backup && accountOwner === userId && replacedBySave(account, workspace, settled)) {
      setAskedSlot(accountSlot(workspace.context)); setAccountSave({ key: contextIdentity, userId, state: "error", ownSteps: true, text: "Choose which plan to keep first. Your account has a different one." }); return;
    }
    if (accountSaveRequest.current?.key === contextIdentity && accountSaveRequest.current.userId === userId) return;
    const request = { key: contextIdentity, userId }; accountSaveRequest.current = request;
    const sameContext = () => accountSaveRequest.current === request && userId === providerRef.current.userId && contextIdentity === workspaceContextKey(providerRef.current.context);
    setAccountSave({ ...request, state: "busy", text: "Saving to account…" });
    try {
      if (currentSnapshot && workspaceContextKey(currentSnapshot.context) !== contextIdentity) throw new Error("Provider context changed. Refresh this workspace before saving.");
      const headers = await accountHeaders(userId);
      if (!sameContext()) return;
      const originalPositions = currentSnapshot && withoutCachedPositions(currentSnapshot);
      const snapshotToSave = originalPositions && planningIsExpired() ? capacityPlanningSnapshot(originalPositions) : originalPositions;
      // A statistical reload advances evaluation time, not workspace identity or provider observation clocks.
      const submittedWorkspace = snapshotToSave ? { ...workspace, context: { ...workspace.context, asOf: snapshotToSave.context.asOf } } : workspace;
      const suffix = backup ? `?preservation=write&receipt=${encodeURIComponent(backup.remote.receiptId)}` : "";
      const input = { workspace: submittedWorkspace, snapshot: snapshotToSave, expectedVersion: account?.version ?? null };
      const serialized = backup ? { body: JSON.stringify(packPlanningSnapshots(input)), reloadsSharedForecasts: false } : prepareAccountWorkspaceSave(input);
      const response = await trackedFetch(`/api/v1/roster-schedule-optimizer/workspace${suffix}`, { method: "PUT", headers: { ...headers, "Content-Type": "application/json" }, body: serialized.body });
      const body = unpackPlanningSnapshots(await response.json()); if (!sameContext()) return;
      // The save went to this person's account; the answer is used only while the browser is still theirs.
      // A connection that dropped meanwhile changes nothing about whose answer this is.
      if (await accountHeaders(userId).then(() => false, error => error instanceof SignInChanged)) throw new SignInChanged(`${response.ok ? "This plan was saved, but your" : "Your"} sign-in changed while it was saving. Refresh the page to continue.`);
      if (!sameContext()) return;
      // Read the other version now, so it can be offered beside this message.
      if (response.status === 409) { setAskedSlot(accountSlot(workspace.context)); setAccountRead(value => value + 1); }
      if (response.status === 409) throw new Error("Another device saved this workspace. Your local plan is intact; review the other version before saving again.");
      if (!response.ok) throw new Error(requestErrorMessage(body.error, "Account save failed."));
      if (backup) {
        if (body.preservation?.checksum !== backup.checksum || body.preservation?.receiptId !== backup.remote.receiptId
          || body.data?.version !== (account?.version ?? 0) + 1) { uncertainRequest.current = true; throw new Error("Protected save acknowledgement does not match the admitted writer."); }
        await preservationRequest("ack", backup, { version: String(body.data.version) });
      }
      const savedMessage = JSON.stringify(workspaceRef.current) === JSON.stringify(workspace) ? "Saved to account." : "Submitted inputs saved to account. Newer local changes still need saving.";
      if (body.data?.workspace) setSettled(settledSaves(deviceStorage(), userId, accountSaveId(alignAccountResets(body.data as AccountRecord))));
      setAccountOwner(userId); setAccount(body.data as AccountRecord); setAccountSave({ ...request, state: "success",
        text: serialized.reloadsSharedForecasts ? `${savedMessage} ${SHARED_FORECAST_SAVE_NOTE}` : savedMessage });
    } catch (error) { if (sameContext()) { setAccountSave({ ...request, state: "error", ownSteps: error instanceof SignInChanged, text: message(error) }); if (backup) preservationFailure(error); } }
    finally { if (accountSaveRequest.current === request) accountSaveRequest.current = null; }
  };
  const saveAccount = () => {
    const protectedSave = preservationRef.current.phase === "testing";
    if (protectedSave && accountOperations.current.size) return Promise.resolve();
    if (protectedSave) setAccountSave({ key: workspaceContextKey(workspace.context), userId: user?.id, state: "busy", text: "Saving to account…" });
    // Share the local persistence queue through PUT and acknowledgement; local_ack must not cross an unacknowledged PUT.
    const operation = protectedSave ? localWrites.current.then(() => saveAccountNow()) : saveAccountNow();
    if (protectedSave) localWrites.current = operation;
    accountOperations.current.add(operation);
    void operation.then(() => accountOperations.current.delete(operation), () => accountOperations.current.delete(operation));
    return operation;
  };
  const updateRules = (change: (rules: LeagueRules) => LeagueRules) => edit((current) => {
    const base = current.context.provider === "manual" ? current.rules : (connected ? supplementProviderRules(connected, current.managerRuleOverrides ?? {}).snapshot.rules : current.rules);
    const rules = change(base);
    const overrides: ManagerRuleOverrides = { ...current.managerRuleOverrides };
    for (const key of ["lineupMode", "acquisitionTiming", "acquisitionCost", "periods", "lineupPeriods", "waivers"] as const) {
      if (JSON.stringify(base[key]) !== JSON.stringify(rules[key])) (overrides as Record<string, unknown>)[key] = rules[key];
    }
    const slots = { ...overrides.rosterSlots };
    for (const [slot, count] of Object.entries(rules.rosterSlots)) if (base.rosterSlots[slot] !== count) slots[slot] = count;
    if (Object.keys(slots).length) overrides.rosterSlots = slots;
    const scoring = { ...overrides.scoring };
    if (base.scoring.mode !== rules.scoring.mode) scoring.mode = rules.scoring.mode;
    if (JSON.stringify(base.scoring.weights) !== JSON.stringify(rules.scoring.weights)) scoring.weights = rules.scoring.weights;
    if (JSON.stringify(base.scoring.categories) !== JSON.stringify(rules.scoring.categories)) scoring.categories = rules.scoring.categories;
    if (Object.keys(scoring).length) overrides.scoring = scoring;
    const goalie = { ...overrides.goalieMinimum };
    for (const key of ["required", "credited", "counts", "penalty", "periodStart", "periodEnd"] as const) if (base.goalieMinimum[key] !== rules.goalieMinimum[key]) (goalie as Record<string, unknown>)[key] = rules.goalieMinimum[key];
    if (Object.keys(goalie).length) overrides.goalieMinimum = goalie;
    return { ...current, rules, managerRuleOverrides: overrides };
  });

  // One list for the command bar's step row and the Setup checklist, so the two never disagree (TJ 2026-12-06).
  const providerName = workspace.context.provider === "yahoo" ? "Yahoo" : "Fantrax";
  const providerTeams = ownTeams.filter(team => team.provider === workspace.context.provider);
  const chosenTeam = providerTeams.find(team => team.id === workspace.context.teamId);
  const manualLeague = workspace.context.leagueId.trim() && workspace.context.leagueId !== "manual" ? workspace.context.leagueId.trim() : "";
  const openSetup = { label: "Change setup", onSelect: () => openSettings("team") };
  const toAccount = { label: "Open Account settings", href: "/account" };
  // Fantrax → Manual names an empty manual roster after the chosen team so two leagues stay apart. A roster that already
  // holds players keeps its name: relabelling it would file another league's players under this team.
  const useManualRoster = () => {
    const team = chosenTeam;
    edit((current) => ({ ...current, context: { ...current.context, provider: "manual", teamId: "manual",
      leagueId: team && !current.roster.length ? `${team.external_leagues?.league_name ?? team.external_league_id} · ${team.team_name}` : current.context.leagueId } }));
    setConnected(null); reachInput("roster", "#rso-roster-input");
  };
  const leagueStep: SetupStep = workspace.context.provider === "manual"
    ? { id: "league", label: "League", done: true, status: `Manual roster${manualLeague ? ` for ${manualLeague}` : ""}. Change the source or dates in setup.`, action: openSetup }
    : workspace.context.provider === "fantrax" && !connectedInput ? { id: "league", label: "League", done: false,
      status: `Fantrax roster sync isn't available yet. Use a Manual roster${chosenTeam ? ` named for ${chosenTeam.team_name}` : ""}: Add roster, then ${FANTRAX_ROSTER_LOAD_UI ? "Load from Fantrax, or " : ""}find or paste your players.${roster.length ? ` It already holds ${roster.length} ${roster.length === 1 ? "player" : "players"} and keeps its name; check they are this team's before you add more.` : ""}`,
      action: { label: "Use Manual roster", onSelect: useManualRoster, disabled: readOnlySaved || Boolean(manualScenario) } }
    : connectedInput ? { id: "league", label: "League", done: true, status: `Synced with ${providerName}${noAddLimit ? ": no weekly add limit" : addsLeft !== null ? `: ${addsLeft} ${addsLeft === 1 ? "add" : "adds"} left this week` : ""}.`, action: openSetup }
    : !user ? { id: "league", label: "League", done: false, status: `Sign in, then connect your ${providerName} league in Account settings.`, action: toAccount }
    : !providerTeams.length ? { id: "league", label: "League", done: false, status: `Connect your ${providerName} league in Account settings.`, action: toAccount }
    : !chosenTeam ? { id: "league", label: "League", done: false, status: "Pick your team in setup.", action: { label: "Pick your team", onSelect: () => openSettings("team") } }
    : { id: "league", label: "League", done: false, status: `Sync ${chosenTeam.team_name} from ${providerName} to load its roster.`,
      action: { label: "Sync now", onSelect: () => void refreshProvider(), disabled: readOnlySaved || Boolean(refreshUnavailable) || refreshBusy } };
  const rulesFit = roster.length > 0 && workspace.intent.steps.length > 0 && Boolean(result?.selected.legal && result.selected.budgetVerified) && scoringEntered;
  const projectionsReady = categoryComparisonAvailable || Boolean(result?.selected.recommendation?.eligible);
  const availableCandidates = players.filter(player => !rosterIds.has(player.id)
    && ["free_agent", "manager_available", "waivers"].includes(player.availability)).length;
  // The retained display may intentionally survive a failed or expired read; it is not current evidence.
  const readinessLoading = loadingData || planningLoading || planRetained;
  const readinessCurrent = Boolean(currentData && admittedSnapshot && !readinessLoading && !expiredPlanningNotice && !planningError);
  const providerAvailabilityCurrent = !viewingSaved && refreshFeedback?.state !== "busy" && refreshFeedback?.state !== "error"
    && capabilities?.availability === true;
  const availabilityCurrent = readinessCurrent && !usingRetainedRoster
    && (workspace.context.provider === "manual" || providerAvailabilityCurrent);
  // The availability receipt belongs to the provider snapshot. The shared planning read can overwrite lastUpdated.
  const providerAvailabilityAt = workspace.context.provider !== "manual" && availabilityCurrent ? connectedInput?.evidence.availability?.asOf : null;
  const providerAvailabilityDate = providerAvailabilityAt && Number.isFinite(Date.parse(providerAvailabilityAt)) ? new Date(providerAvailabilityAt) : null;
  const providerAvailabilityTime = providerAvailabilityDate
    ? (providerAvailabilityDate.toDateString() === new Date().toDateString() ? "" : providerAvailabilityDate.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) + ", ")
      + providerAvailabilityDate.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
  const currentScheduleComplete = readinessCurrent && currentData?.evidence.schedule?.completeness === "complete";
  const availabilityStep: SetupStep = { id: "availability", label: "Availability",
    done: availabilityCurrent && availableCandidates > 0,
    status: readinessLoading ? "Checking current league availability." : !availabilityCurrent ? "League availability is not confirmed by the current read."
      : availableCandidates > 0 ? availableCandidates + (availableCandidates === 1 ? " candidate marked available" : " candidates marked available") + ". Other players may still be unknown; only checked players can be used." + (providerAvailabilityTime ? " Last " + providerName + " update " + providerAvailabilityTime + "." : "")
      : workspace.context.provider === "manual" ? "No candidates are marked available in your league. Use the existing player cards to mark available players."
        : "No available players came back from your league. Review the candidates without assuming availability.",
    action: { label: "Review availability", onSelect: () => reachInput("candidates", "#rso-candidate-heading") } };
  const setupSteps: SetupStep[] = [leagueStep,
    { id: "roster", label: "Roster", done: roster.length > 0, status: roster.length ? `${roster.length} players. Check any unmatched names or positions.` : "Add your players to start.",
      action: { label: "Review roster", onSelect: () => reachInput("roster", workspace.context.provider === "manual" ? "#rso-roster-input" : "#rso-roster-heading") } },
    { id: "rules", label: "League rules", done: roster.length > 0 && actionableInputsReady && (workspace.intent.steps.length === 0 || rulesFit),
      status: roster.length > 0 && workspace.intent.steps.length === 0 && actionableInputsReady ? "Your league rules are in. Pick a swap to check it against them." : rulesFit ? actionableInputsReady ? "Your chosen moves fit your league rules." : "Fill in the missing league rules before using a swap." : "Some league rules are missing: add timing, adds left, lineup slots, locks or scoring.",
      action: { label: "Review rules", onSelect: () => reachInput("roster", "#rso-rule-settings") } },
    availabilityStep,
    { id: "schedule", label: "Schedule analysis", done: !weekOver && currentScheduleComplete,
      status: readinessLoading ? "Checking the current schedule." : !readinessCurrent ? "Current schedule coverage is unknown." : !currentScheduleComplete ? "Some team schedules are unconfirmed; schedule counts may be partial." : !currentData?.games.length ? "No games on these dates." : "The shared schedule is complete for these dates; this does not verify acquisition legality.",
      action: { label: "View schedule", onSelect: () => reachInput("itinerary", "#rso-itinerary-heading") } },
    { id: "projections", label: "Projections", done: !weekOver && !loadingData && Boolean(snapshot?.games.length) && roster.length > 0 && projectionsReady,
      status: weekOver ? "This week is over. Projections cover games still to play." : loadingData ? "Loading the schedule." : !snapshot ? "The schedule couldn't be loaded." : !snapshot.games.length ? "No games on these dates." : !roster.length ? "Add players to see projections for your lineup." : categoryComparisonAvailable ? "Category comparisons are ready; you choose the tradeoffs." : result?.selected.recommendation?.eligible ? "Projections are ready for your lineup." : "Plans count games only; projections aren't ready yet.",
      action: { label: "See matchup", onSelect: () => reachInput("matchup", "#rso-matchup-heading") } },
    { id: "plan", label: "Plan", done: Boolean(result && roster.length) && !countsUnknown && !forecastUpdateProblem, status: result && roster.length
      ? countsUnknown ? "The current read failed. Reload the page before you make moves."
        : forecastUpdateProblem ? `Today's forecast update ${forecastUpdateProblem === "failed" ? "failed" : "couldn't be checked"}. Check the plan before you make moves.`
          : "Your plan is ready. Make the moves in your league's app." : !roster.length ? "Add your roster to get a plan." : "Waiting for the schedule.",
      action: { label: "View plan", onSelect: () => reachInput("itinerary", "#rso-itinerary-heading") } }];

  // The first unfinished setup step is the next thing to do wherever the page says it can't do something yet.
  const nextSetupStep = setupSteps.find(step => !step.done);
  const addDropNotes = result?.search.limitations.filter(limit => /Add\/drop plans|Safe drop recommendations/.test(limit)) ?? [];
  const healthStrip = <div className={styles.healthStrip}>
    {showDiagnostics && data && (sharedSchedule || sharedForecasts) && <details className={styles.dataHealth}>
      <summary><strong>Shared schedule: {sharedSchedule?.completeness ?? "unknown"}</strong><span>{scheduleWarning ? " · Recheck game status" : ""} · Forecasts {sharedForecasts?.completeness ?? "unknown"}</span></summary>
      <ul><li>{scheduleTimeLabel} {sharedScheduleTime}. {scheduleWarning} {sharedSchedule?.limitations[0]} {sharedForecasts?.limitations[0] ?? `Forecast coverage: ${sharedForecasts?.completeness ?? "unknown"}.`}</li>{Object.entries(data.evidence).map(([source, evidence]) => <li key={source}>{source}: {evidence.completeness} · {source === "schedule" && evidence.source === "roster_optimizer_team_games" ? "Cache received" : "Evidence timestamp"} {evidence.asOf ?? "unknown"}{evidence.limitations.length ? ` · ${evidence.limitations.join(" ")}` : ""}</li>)}{scheduleWarning && <li>Schedule cache receipt time is separate from upstream publication and model-fit time. Six hours, or two hours within 0–120 minutes before a covered scheduled game, are provisional warning thresholds, not forecast rejection limits. Recheck material news and game status before issuing a forecast.</li>}</ul>
    </details>}
    {!showDiagnostics && sharedSchedule?.source === "roster_optimizer_team_games" && <p>{scheduleWarning === "Schedule cache receipt age unknown." ? "Schedule last received: unknown." : "Schedule last received " + sharedScheduleTime + "."}</p>}
    </div>;

  // Best Fit keeps a one-line, plain reason with one link to the setting that fixes it (the full banner moved to its tab).
  // Rendered once: in the bar's actions, or (phones) at the top of ☰.
  // Wherever Planner Setup collapses (1100px and below) the week stepper stays in the title bar (TJ 2026-12-19, #218 decision 5,
  // phones; tablets follow, since setup collapses there too). Desktop shows it in the Workspace tab, which is always open.
  const addPeriodAt = (instant: string) => { const period = (snapshot?.rules ?? rules).periods.find(row => Date.parse(row.start) <= Date.parse(instant) && Date.parse(instant) < Date.parse(row.end));
    return period ? { id: period.id, limit: period.unlimited || typeof period.remaining !== "number" ? null : Math.floor(period.remaining / (rules.acquisitionCost || 1)) } : null; };
  /** A plan laid over the week: day cards on phones, the week grid elsewhere. */
  const plainWeek = <SlotWeekGrid fit={desktop} dates={weekDates} planFrom={planFrom} slots={activeSlots} assignments={assignments} games={snapshot?.games ?? []} players={players} roster={roster} forecasts={displaySnapshot?.forecasts} pointsFor={pointsFor} injuredFor={injuredFor} missingFor={missingFor} focusedDate={focusedDate} onSelectPlayer={selectPlayer} animationToken={optimizeRuns} today={today} benchCapacity={slotExpansion.benchCapacity} pastLineups={snapshot?.pastLineups} />;
  const planWeek = (plan: PlanGrid, previewed = false) => phone ? <PlanDayCards dates={weekDates} plan={plan} players={players} games={snapshot?.games ?? []} pointsFor={pointsFor} />
    : Array.from({ length: Math.ceil(weekDates.length / 7) }, (_, week) => weekDates.slice(week * 7, week * 7 + 7)).map(days => <SlotWeekGrid key={days[0]} dates={days} plan={plan} planFrom={previewed ? planFrom : undefined} slots={activeSlots} assignments={plan.facts.assignments} games={snapshot?.games ?? []} players={players} roster={roster}
      forecasts={displaySnapshot?.forecasts} pointsFor={pointsFor} injuredFor={injuredFor} missingFor={missingFor} onSelectPlayer={selectPlayer} today={today} benchCapacity={slotExpansion.benchCapacity} pastLineups={snapshot?.pastLineups} />);
  const selectSwap = (steps: PlanStep[]) => { if (!guardPlanSelection()) return; setSwapTrial(null); editIntent(intent => choosePlan(intent, steps, rosterIdList, droppable)); setActionFeedback({ key: accountKey, userId: user?.id, intentRevision: workspace.intent.revision + 1, text: "Compared plan selected. Confirm roster changes with your provider." }); };
  const trial = swapTrial && swapTrial.key === accountKey && swapTrial.revision === workspace.intent.revision && result && !readOnlySaved ? swapTrial.trial : null;
  const showChosen = !trial && result && roster.length > 0 && (workspace.intent.steps.length > 0 || !weekOver) && !planChoice;
  const inlineStatus = showChosen && planTab && !workspace.intent.steps.length && Boolean(result?.streaming?.chains.length);
  const notSaved = `No moves chosen yet. ${SUGGESTED_NOT_SAVED}`;
  const stopTrial = () => { if (!desktop && swapTrial) setTab(swapTrial.from); setSwapTrial(null); };
  const rosterDrops = trial && previewNext ? previewNext.playerId ? [previewNext.playerId] : [] : shownDrops;
  const trySwap = (steps: PlanStep[], canUse: boolean, later = false) => {
    if (trial?.steps === steps) { setSwapTrial(null); return; }
    setSwapTrial({ key: accountKey, revision: workspace.intent.revision, trial: { steps, canUse, later }, from: trial ? swapTrial!.from : tab }); setPlanTab(false); setShowLineup(true); setLineupView("position"); if (phone || !desktop) setTab("itinerary");
  };
  const weekStepper = <div className={styles.navStepper} role="group" aria-label="Matchup week"><button aria-label="Previous matchup week" aria-describedby={weekUnavailable ? "rso-matchup-week-reason" : undefined} disabled={inputsLocked || weekIndex <= 0} onClick={() => selectWeek(weekIndex - 1)}><span aria-hidden="true">‹</span><span className={styles.stepperWord}> Prev</span></button><span className={styles.stepperWeek}><select aria-label={matchupWeeks[weekIndex]?.week === currentWeekNumber ? "Week, current week" : "Week"} value={weekIndex} disabled={Boolean(inputsLocked) || !matchupWeeks.length} onChange={event => selectWeek(Number(event.target.value))}>{weekIndex < 0 && <option value={-1}>Custom</option>}{matchupWeeks.map((week, index) => <option key={`${week.gameKey}:${week.week}`} value={index}>Week {week.week}</option>)}</select>{matchupWeeks[weekIndex]?.week === currentWeekNumber && <span className={styles.nowDot} aria-hidden="true" title="Current week" />}<small className={styles.stepperRange}>{shortDate(workspace.context.startDate)} – {shortDate(workspace.context.endDate)}</small></span><button aria-label="Next matchup week" aria-describedby={weekUnavailable ? "rso-matchup-week-reason" : undefined} disabled={inputsLocked || weekIndex < 0 || weekIndex >= matchupWeeks.length - 1} onClick={() => selectWeek(weekIndex + 1)}><span className={styles.stepperWord}>Next </span><span aria-hidden="true">›</span></button>{weekUnavailable && <small id="rso-matchup-week-reason" className={styles.scheduleSrOnly}>{weekUnavailable}</small>}</div>;
  const accountActions = <>{account?.snapshot && !planChoice && <button disabled={planHeld} onClick={() => { settleSave(account); dateRangeOrigin.current = "restored"; setWorkspace(account.workspace); setViewingSaved(true); }}>View account save</button>}{access?.capabilities.includes("rso_account_save") && !readOnlySaved && <button className={styles.primaryAction} onClick={() => void saveAccount()} disabled={saveBusy} aria-busy={saveBusy} aria-describedby="rso-account-save-status">Save to account{saveBusy && <span aria-hidden="true"> · Saving…</span>}</button>}</>;
  // The one control that answers each league check, shown right under it in the League checks panel.
  const addsLeftField = verifiedUnlimited ? null : <label>Adds left this week<CommitNumber disabled={readOnlySaved} value={rules.periods[0]?.remaining ?? null} onCommit={(raw) => { const remaining = raw ? Number(raw) : null; updateRules((current) => ({ ...current, periods: current.periods.length
        ? current.periods.map((period, index) => index === 0 ? { ...period, remaining } : period)
        : [{ id: "Period 1", start: planningDayStart(workspace.context.startDate), end: planningDayEnd(workspace.context.endDate), remaining, source: "manager" }] })); }} /></label>;
  const checkFix = (item: string) => {
    if (item === timeZoneItem) return <div className={styles.checkFix}><label>Your league&apos;s time zone<select disabled={readOnlySaved} value={workspace.context.timeZone} onChange={(event) => { const zone = event.target.value; openDates({ timeZone: zone }); }}>
      {!LEAGUE_TIME_ZONES.some(([, zone]) => zone === workspace.context.timeZone) && <option value={workspace.context.timeZone}>{zoneLabel(workspace.context.timeZone)}</option>}
      {LEAGUE_TIME_ZONES.map(([label, zone]) => <option key={zone} value={zone}>{label}</option>)}</select></label><button type="button" disabled={readOnlySaved} onClick={() => confirmTimeZone(true)}>That&apos;s right</button></div>;
    if (/^Enter your goalie starts/.test(item)) return <div className={styles.checkFix}><label>Goalie starts so far this week<CommitNumber disabled={readOnlySaved} value={rules.goalieMinimum.credited ?? null} onCommit={(raw) => updateRules((rules) => ({ ...rules, goalieMinimum: { ...rules.goalieMinimum, credited: raw ? Number(raw) : null } }))} /></label></div>;
    if (item === goalieRulesItem) return <div className={styles.checkFix}><label>What counts toward the minimum<select disabled={readOnlySaved} value={rules.goalieMinimum.counts} onChange={(event) => updateRules((current) => ({ ...current, goalieMinimum: { ...current.goalieMinimum, counts: event.target.value as LeagueRules["goalieMinimum"]["counts"] } }))}><option value="unknown">Choose…</option><option value="starts">Starts</option><option value="appearances">Appearances</option></select></label>
      <label>If you miss it<select disabled={readOnlySaved} value={rules.goalieMinimum.penalty} onChange={(event) => updateRules((current) => ({ ...current, goalieMinimum: { ...current.goalieMinimum, penalty: event.target.value as LeagueRules["goalieMinimum"]["penalty"] } }))}><option value="unknown">Choose…</option><option value="lose_goalie_categories">Lose goalie categories</option><option value="lose_goalie_points">Lose all goalie points</option><option value="none">No penalty</option></select></label></div>;
    if (item.startsWith("Goalie minimum penalty is inferred")) return <div className={styles.checkFix}><label>If you miss the goalie minimum<select disabled={readOnlySaved} value={rules.goalieMinimum.penalty} onChange={(event) => updateRules((current) => ({ ...current, goalieMinimum: { ...current.goalieMinimum, penalty: event.target.value as LeagueRules["goalieMinimum"]["penalty"] } }))}><option value="unknown">Choose…</option><option value="lose_goalie_categories">Lose goalie categories</option><option value="lose_goalie_points">Lose all goalie points</option><option value="none">No penalty</option></select></label></div>;
    if (/^Check .*adds/.test(item)) return <div className={styles.checkFix}>{workspace.context.provider !== "yahoo" && <label>Adds used per pickup<CommitNumber disabled={readOnlySaved} value={rules.acquisitionCost ?? null} onCommit={(raw) => updateRules((current) => ({ ...current, acquisitionCost: raw ? Number(raw) : null }))} /></label>}
      {addsLeftField}
      <button type="button" onClick={() => { reachInput("roster", "#rso-acquisition-rules"); }}>More add rules</button></div>;
    if (confirmableNote(item)) return <div className={styles.checkFix}><button type="button" disabled={readOnlySaved} onClick={() => confirmRuleNote(item)} aria-label={`Confirm: ${item}`}>That&apos;s right</button></div>;
    if (/^Check /.test(item)) return <div className={styles.checkFix}><button type="button" onClick={() => { reachInput("roster", "#rso-acquisition-rules"); }}>Show me where</button></div>;
    return null;
  };
  // Plan summary pieces (superstyle 2026-12-19): on desktop the numbers ride in the title bar and the goal comparison sits
  // beside the Points/Starts toggle it explains, so the three panels get the height; narrower screens keep the summary row.
  const planMetrics = <section className={styles.metrics} aria-label="Plan summary">{trial && <b className={styles.withoutMove}>Without this move</b>}<Metric label="Active games" extra={!countsUnknown && result && goaliePart(result.selected) ? startCounts(result.selected).goalieStarts ? `+ ${goalieStartsShort(startCounts(result.selected).goalieStarts)}` : "+ G starts ?" : undefined} value={countsUnknown ? "Unknown" : result ? goaliePart(result.selected) ? number(startCounts(result.selected).skaterGames) : `${number(result.selected.activeGames)}${utilizationCapacity ? ` / ${utilizationCapacity}` : ""}` : "—"} detail={result && utilizationCapacity && !countsUnknown ? goaliePart(result.selected) ? `+ ${goaliePart(result.selected)}` : `${Math.round(100 * result.selected.activeGames / utilizationCapacity)}% of slots used` : "Starts in active slots"} /><Metric label="Bench games" value={countsUnknown ? "Unknown" : number(result?.selected.benchGames)} detail={!countsUnknown && result?.selected.scheduledGames ? `${Math.round(100 * result.selected.benchGames / result.selected.scheduledGames)}% on bench` : "Games on bench"} /><Metric label={rules.scoring.mode === "categories" ? "Category outcomes" : "Projected points"} value={tally?.value ?? projectedTotal(result?.selected)} detail={unknownDropDetail(result?.selected, result?.baseline, nameOf) ?? tally?.detail ?? incompleteTotalDetail(result?.selected, without) ?? (result?.selected.projectedValue == null ? "No projections" : "Active games only")} />{trial ? null : shownDrops.length ? <Metric label={<Lvrp />} value={shownDrops.map(nameOf).join(" + ")} detail={shownDrops.map(id => dropFactsFor(id).detail).join(" + ")} /> : noDropNeeded ? <Metric label={<Lvrp />} value="None needed" detail={`The ${chosenNoDrop ? "chosen" : "suggested"} plan drops nobody`} /> : <Metric label={<Lvrp />} value="—" detail={roster.length ? "None suggested" : "Add your roster"} />}<Metric label="Opponent" value={snapshot?.opponent?.teamName ?? "—"} detail={!snapshot?.opponent ? "No matchup data yet" : snapshot.opponent.points != null ? `${number(snapshot.opponent.points)}${rules.scoring.mode === "categories" ? " categories won" : " pts"}${snapshot.opponent.projectedPoints != null ? ` · ${number(snapshot.opponent.projectedPoints)} projected` : ""}` : "Totals not available yet"} /></section>;
  const askStarts = rules.goalieMinimum.credited === null ? <p className={styles.askStarts} role="note">Your goalie starts so far aren&apos;t entered, so these gains count only {IF_MINIMUM_REACHED}. <button type="button" onClick={() => reachInput("roster", "#rso-goalie-played")}>Enter starts so far</button></p> : undefined;
  const goalieChip = goalieMinimum ? <button className={styles.goalieChip} onClick={() => reachInput("roster", "#rso-goalie-played")} title="Goalie starts so far this week / league minimum"><span className={styles.metricLabel}>Goalie starts</span> <strong>{result?.selected.goalie.credited ?? "?"}/{goalieMinimum}</strong></button> : null;
  // The week's own totals are those without any move, so they would contradict a previewed or chosen one.
  const plansShown = !trial && !workspace.intent.steps.length;
  const comparisonBox = result && rules.scoring.mode !== "categories" && <div className={styles.comparison} aria-label="Lineup comparison"><span>Compare</span><p data-selected={result.selected.objective === "agp"} title={goaliePart(result.noMoveAgp) ? `Plus ${goaliePart(result.noMoveAgp)}` : undefined}><span className={styles.headLong}>Most starts</span><span className={styles.headShort} data-short="Starts" aria-hidden="true" /> <b>{countsUnknown ? "GP unknown" : gamesPlayed(result.noMoveAgp)} · {comparisonPoints(result.noMoveAgp, without)}</b></p><p data-selected={result.selected.objective === "outcome"} title={goaliePart(result.noMoveOutcome) ? `Plus ${goaliePart(result.noMoveOutcome)}` : undefined}><span className={styles.headLong}>Best projected points</span><span className={styles.headShort} data-short="Points" aria-hidden="true" /> <b>{countsUnknown ? "GP unknown" : gamesPlayed(result.noMoveOutcome)} · {comparisonPoints(result.noMoveOutcome, without)}</b></p></div>;
  const stayWarning = stayed?.key === openedKey && !stayed.dismissed && <>{stayed.text} {/* The button the sentence names stands beside it; the other one is in the settings. */}{stayed.text.includes(CURRENT_WEEK_AGAIN) && <button type="button" disabled={inputsLocked} onClick={toCurrentWeek}>Current week</button>} <button type="button" onClick={() => setStayed({ ...stayed, dismissed: true })}>Dismiss</button></>;
  // The Refresh button is out of sight in the settings, so a failed refresh brings one along.
  const refreshInMessage = desktop && !settingsOpen && workspace.context.provider === "yahoo" && !refreshUnavailable && refreshFeedback?.state === "error" && !refreshFeedback.ownSteps && !refreshPaused;
  // All settings, one row each, in the panel over the page (TJ, December 28, 2026, layout A). Every field is the one the Planner
  // Setup tabs held; only its place is new. Rows stay mounted while the panel is closed, so links into them always find their field.
  const period = rules.periods[0], asks = (test: (item: string) => boolean) => !readOnlySaved && leagueChecks.some(test), asksFor = (target: PlanningInputIssue["target"]) => !readOnlySaved && [...inputIssues, ...acquisitionIssues].some(issue => issue.target === target);
  const settingRows: SettingRow[] = [
    { id: "dates", group: "week", name: "Week and dates", words: "from through matchup range custom current full", value: `${shortDate(workspace.context.startDate)} – ${shortDate(workspace.context.endDate)}`, body: <><div className={styles.navWeek}><span className={styles.rangeText}>{shortDate(workspace.context.startDate)} – {shortDate(workspace.context.endDate)}</span><button className={styles.currentWeekButton} disabled={inputsLocked} aria-describedby="rso-current-week-range" onClick={toCurrentWeek}>Current week</button><small id="rso-current-week-range"><span className={styles.scheduleSrOnly}>{dateRangeOrigin.current === "restored" ? "Showing your saved dates. " : dateRangeOrigin.current === "custom" ? "Showing your own dates. " : ""}Current week: {dateLabel(currentRange.startDate)} – {dateLabel(currentRange.endDate)} ({currentRange.source === "provider" ? "your Yahoo matchup" : "Monday to Sunday; check your league's matchup dates"}).</span></small></div>
      <fieldset className={styles.setupFields} disabled={readOnlySaved || !!manualScenario}><span id="rso-custom-dates" className={styles.customDates}><DateField label="From" value={workspace.context.startDate} pick={startDate => openDates({ startDate })} />
        <DateField label="Through" value={workspace.context.endDate} pick={endDate => openDates({ endDate })} /></span></fieldset>
      {/* Said where the dates are typed, too. */}{rangeCrossed && <p className={styles.warning} role="alert">Start date must be on or before end date.</p>}{rangeTooLong && <p className={styles.warning} role="alert">Planning range must be at most 367 days.</p>}</> },
    { id: "adds-left", group: "week", name: "Adds left this week", words: "pickups moves limit acquisitions", ask: !(period?.unlimited || verifiedUnlimited) && (asks(item => /^Check .*adds/.test(item)) || !readOnlySaved && !!roster.length && typeof period?.remaining !== "number"), value: (period?.unlimited || verifiedUnlimited) ? "No limit" : typeof period?.remaining === "number" ? `${period.remaining} left` : "Not entered", body: <div {...readOnlyInert}>{(period?.unlimited || verifiedUnlimited) ? <><p>{verifiedUnlimited ? "Your league has no add limit." : "No limit in this period."}</p><button type="button" onClick={() => reachInput("roster", "#rso-acquisition-rules select")}>More add rules</button></> : addsLeftField}</div> },
    { id: "goalie-played", group: "week", name: "Goalie starts so far", words: "credited played minimum", ask: asks(item => /^Enter your goalie starts/.test(item)), value: rules.goalieMinimum.required ? `${rules.goalieMinimum.credited ?? "?"} of ${rules.goalieMinimum.required}` : rules.goalieMinimum.credited ?? "Not entered", body: <div {...readOnlyInert}><label>Played so far<input id="rso-goalie-played" type="number" min="0" value={rules.goalieMinimum.credited ?? ""} onChange={(event) => updateRules((rules) => ({ ...rules, goalieMinimum: { ...rules.goalieMinimum, credited: event.target.value ? Number(event.target.value) : null } }))} /></label><p>Only starts already played count.</p></div> },
    { id: "goalie-plan", group: "week", name: "Plan for goalies", words: "minimum reach early late cover risk", value: workspace.intent.goalieCoverage === "cover" ? "Reach the minimum" : "Minimum is not a priority", body: <fieldset id="rso-goalie-plan" className={styles.setupFields} aria-label="Goalie plan" disabled={readOnlySaved || !!manualScenario}><legend>Goalie plan</legend>
        <label>Plan for the minimum<select id="rso-goalie-coverage" value={workspace.intent.goalieCoverage} onChange={(event) => editIntent((intent) => ({ ...intent, goalieCoverage: event.target.value as PlanIntent["goalieCoverage"] }))}><option value="accept_risk">Not a priority</option><option value="cover">Make sure I reach it</option></select></label>
        {/* Timing only steers the plan while it covers the minimum. The early week also splits the Matchup panel's goalie windows, so it always shows. */}
        {workspace.intent.goalieCoverage === "cover" && <label>Goalie starts<select value={workspace.intent.goalieWindow} onChange={(event) => editIntent((intent) => ({ ...intent, goalieWindow: event.target.value as PlanIntent["goalieWindow"] }))}><option value="any">Any day</option><option value="early">Early in the week</option><option value="late">Late in the week</option></select></label>}
        <label>Early week<select value={workspace.intent.goalieSplit} onChange={(event) => editIntent((intent) => ({ ...intent, goalieSplit: event.target.value as PlanIntent["goalieSplit"] }))}><option value="mon_thu">Mon–Thu</option><option value="mon_wed">Mon–Wed</option></select></label>
          </fieldset> },
    { id: "locks", group: "week", name: "Locked lineup spots", words: "lock bench spot lineup", value: workspace.lockedAssignments?.length ? String(workspace.lockedAssignments.length) : "None", body: <div {...readOnlyInert}>{workspace.context.provider === "manual" ? <ManualLocks workspace={workspace} players={players} edit={edit} /> : <p>{providerName} says which spots are locked. For a league kept by hand you can add them here.</p>}</div> },
    { id: "totals", group: "week", name: "Score and opponent totals", words: "matchup statistic correct points", value: "In Matchup", body: <button type="button" onClick={() => { setSettingsOpen(false); setTab("matchup"); }}>Open Matchup</button> },
    { id: "team", group: "league", name: "League and team", words: "source yahoo fantrax manual refresh sync connect provider roster", ask: !readOnlySaved && !manualScenario && !leagueStep.done, value: workspace.context.provider === "manual" ? manualLeague ? `By hand: ${manualLeague}` : "By hand" : `${providerName}${chosenTeam ? `: ${chosenTeam.team_name}` : ""}`, body: <>{!leagueStep.done && <p>{leagueStep.status}</p>}<div className={styles.providerRow}><div className={styles.providerControl} data-provider={workspace.context.provider}><span className={styles.providerMark} aria-hidden="true">{workspace.context.provider === "yahoo" ? "Y!" : workspace.context.provider === "manual" ? "M" : "F"}</span><span className={styles.providerText}><strong>{workspace.context.provider === "manual" ? "Manual roster" : workspace.context.provider === "yahoo" ? "Connected to Yahoo" : "Fantrax linked"}</strong><small>{workspace.context.provider === "fantrax" && !viewingSaved && !connectedInput ? "Roster sync unavailable · use Manual" : usingRetainedRoster ? "Saved roster · refresh to sync" : viewingSaved ? "Saved plan" : connectedInput ? `Synced${addsLeft !== null ? ` · ${addsLeft} ${addsLeft === 1 ? "add" : "adds"} left this week` : ""}` : workspace.context.provider === "manual" ? (workspace.context.leagueId.trim() && workspace.context.leagueId !== "manual" ? workspace.context.leagueId : "Change setup")
        : ownTeams.find(team => team.id === workspace.context.teamId)?.team_name ? `${ownTeams.find(team => team.id === workspace.context.teamId)!.team_name} · not synced yet` : "Pick your team"}</small></span></div>
      {workspace.context.provider === "yahoo" && <button className={styles.refreshButton} onClick={() => void refreshProvider()} disabled={inputsLocked || Boolean(refreshUnavailable) || refreshBusy} aria-label="Refresh provider" aria-busy={refreshBusy} aria-describedby="rso-provider-refresh-status"><span aria-hidden="true" className={styles.refreshIcon}>↻</span><span className={styles.refreshWord}>{refreshBusy ? "Refreshing…" : "Refresh"}</span></button>}</div><fieldset id="rso-planning-setup" className={styles.setupFields} aria-label="Planning setup" disabled={readOnlySaved || !!manualScenario}><label>Source<select value={workspace.context.provider} onChange={(event) => { const provider = event.target.value as PlanningWorkspace["context"]["provider"];
          // F-25: choosing a provider preselects its default team from Account settings when it is still one of your owned teams.
          const team = ownTeams.find(row => row.provider === provider && row.id === defaultTeams[provider]);
          edit((current) => ({ ...current, context: { ...current.context, provider, ...(team ? { teamId: team.id, leagueId: team.external_league_id } : {}) } })); setConnected(null); }}><option value="manual">Manual</option><option value="yahoo">Yahoo{!access?.capabilities.includes("rso_sync") ? " saved view" : ""}</option><option value="fantrax">Fantrax{!access?.capabilities.includes("rso_sync") ? " saved view" : ""}</option></select></label>
      {workspace.context.provider !== "manual" && <>{ownTeams.some((team) => team.provider === workspace.context.provider) ? <label>My team<select value={workspace.context.teamId} onChange={(event) => { const team = ownTeams.find((row) => row.id === event.target.value); if (team) edit((current) => ({ ...current, context: { ...current.context, teamId: team.id, leagueId: team.external_league_id } })); }}><option value="manual">Select an owned team</option>{ownTeams.filter((team) => team.provider === workspace.context.provider).map((team) => <option key={team.id} value={team.id}>{team.team_name} — {team.external_leagues?.league_name ?? team.external_league_id}</option>)}</select></label> : <p className={styles.setupNote}>No {workspace.context.provider === "yahoo" ? "Yahoo" : "Fantrax"} team yet. <Link href="/account">Connect your league in Account settings ›</Link></p>}</>}
      {workspace.context.provider === "manual" && <label>League name<input value={workspace.context.leagueId === "manual" ? "" : workspace.context.leagueId} placeholder="My league" onChange={(event) => edit((current) => ({ ...current, context: { ...current.context, leagueId: event.target.value.trim() ? event.target.value : "manual" } }))} /></label>}</fieldset>{workspace.context.provider === "manual" && roster.length > 0 && <button onClick={() => reachInput("roster", "#rso-roster-input")}><strong>Add players</strong><small>Search or paste names</small></button>}</> },
    { id: "scoring", group: "league", name: "Points per stat", words: "scoring points goals assists weight categories hits shots blocks saves wins shutouts rules", value: rules.scoring.mode === "categories" ? `${rules.scoring.categories.length} categories` : Object.entries(rules.scoring.weights).slice(0, 3).map(([stat, weight]) => `${categoryLabel(stat)} ${weight}`).join(", "), body: <div id="rso-rule-settings" className={styles.setupRules} tabIndex={-1} {...readOnlyInert}><div className={styles.settingsGrid}><label>Scoring<select value={rules.scoring.mode} onChange={(event) => updateRules((rules) => ({ ...rules, scoring: { ...rules.scoring, mode: event.target.value as LeagueRules["scoring"]["mode"] } }))}><option value="points">Points</option><option value="categories">Categories</option></select></label></div>
      <ExtraRules rules={rules} startDate={workspace.context.startDate} endDate={workspace.context.endDate} timeZone={workspace.context.timeZone} updateRules={updateRules} part="scoring" /></div> },
    { id: "spots", group: "league", name: "Roster spots", words: "slots lineup positions bench ir util", value: Object.entries(rules.rosterSlots).filter(([, count]) => count > 0).map(([slot, count]) => `${count} ${slot}`).join(", "), body: <><div className={styles.settingsGrid} {...readOnlyInert}>{Object.entries(rules.rosterSlots).map(([slot, count]) => <label key={slot}>{slot}<input type="number" min="0" value={count} onChange={(event) => updateRules((rules) => ({ ...rules, rosterSlots: { ...rules.rosterSlots, [slot]: Number(event.target.value) } }))} /></label>)}</div><p>{irLtNote}</p></> },
    { id: "goalie-minimum", group: "league", name: "Goalie minimum", words: "games needed counts penalty miss appearances starts period", ask: asks(item => item === goalieRulesItem || item.startsWith("Goalie minimum penalty is inferred")), value: rules.goalieMinimum.required ? `${rules.goalieMinimum.required} ${rules.goalieMinimum.counts === "unknown" ? "games" : rules.goalieMinimum.counts}` : "None", body: <div className={styles.goalieGroup} {...readOnlyInert}><label>Goalie games needed<input type="number" min="0" value={rules.goalieMinimum.required ?? ""} onChange={(event) => updateRules((rules) => ({ ...rules, goalieMinimum: { ...rules.goalieMinimum, required: event.target.value ? Number(event.target.value) : null } }))} /></label>
      <ExtraRules rules={rules} startDate={workspace.context.startDate} endDate={workspace.context.endDate} timeZone={workspace.context.timeZone} updateRules={updateRules} part="goalie" /></div> },
    { id: "adds", group: "league", name: "Adds and waivers", words: "acquisitions timing same day next day cost waiver priority budget reset period limit exact times", ask: asksFor("acquisitions"), value: `${{ same_day: "Same day", next_day: "Next day", unknown: "Timing not entered" }[rules.acquisitionTiming]}${rules.acquisitionCost === null ? "" : `, ${rules.acquisitionCost} per pickup`}`, body: <><div className={styles.setupQuestions} {...readOnlyInert}>{inputQuestions(acquisitionIssues.filter(issue => issue.target === "acquisitions"))}</div>
      <div className={styles.setupRules} {...readOnlyInert}><AcquisitionRules rules={rules} startDate={workspace.context.startDate} endDate={workspace.context.endDate} timeZone={workspace.context.timeZone} updateRules={updateRules} /></div></> },
    { id: "lineup", group: "league", name: "Lineup changes", words: "daily weekly lock windows mode", ask: asksFor("rules"), value: { daily: "Every day", weekly: `Once a week · ${weeklyPlanQualified ? "Current plan qualified" : "Not supported yet"}`, unsupported: "Not known" }[rules.lineupMode], body: <><div className={styles.setupQuestions} {...readOnlyInert}>{inputQuestions(inputIssues.filter(issue => issue.target !== "timezone"))}</div><div {...readOnlyInert}><label>Lineup mode<select id="rso-lineup-mode" value={rules.lineupMode} onChange={(event) => updateRules((rules) => ({ ...rules, lineupMode: event.target.value as LeagueRules["lineupMode"] }))}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="unsupported">Other / unknown</option></select></label>
      {rules.lineupMode === "weekly" ? <p>{weeklySupportText}</p> : null}
      <ExtraRules rules={rules} startDate={workspace.context.startDate} endDate={workspace.context.endDate} timeZone={workspace.context.timeZone} updateRules={updateRules} part="windows" /></div></> },
    { id: "zone", group: "league", name: "Time zone", words: "eastern central pacific mountain", ask: asksFor("timezone"), value: zoneTime(workspace.context.timeZone), body: <><div className={styles.setupQuestions} {...readOnlyInert}>{inputQuestions(inputIssues.filter(issue => issue.target === "timezone"))}</div>
      <label>League time zone<select id="rso-time-zone" disabled={readOnlySaved || !!manualScenario} value={workspace.context.timeZone} onChange={(event) => { const zone = event.target.value; openDates({ timeZone: zone }); }}>
          {!LEAGUE_TIME_ZONES.some(([, zone]) => zone === workspace.context.timeZone) && <option value={workspace.context.timeZone}>{zoneLabel(workspace.context.timeZone)}</option>}
          {LEAGUE_TIME_ZONES.map(([label, zone]) => <option key={zone} value={zone}>{label}</option>)}</select></label></> },
    { id: "confirmed", group: "league", name: "Answers and checks", words: "confirmed ask again league checks questions", value: leagueChecks.length ? `${leagueChecks.length} to answer` : leagueItems.length ? `${leagueItems.length} confirmed` : "None yet", body: <>{leagueChecks.length || (showDiagnostics && capabilities?.diagnostics?.length) ? <section id="rso-league-checks" className={styles.setupChecks} tabIndex={-1} aria-labelledby="rso-league-checks-title"><h3 id="rso-league-checks-title">League checks</h3><p>{leagueChecks.length ? `${leagueChecks.length} ${leagueChecks.length === 1 ? "item" : "items"} to review` : "No items to review"}{showDiagnostics && ` · ${partialProviderInputs ? "Planning uses partial provider inputs" : "Provider inputs complete"}`}</p><ul>{leagueChecks.map((limitation, index) => <li key={index}>{limitation}{limitation === timeZoneItem && <> <button type="button" onClick={() => confirmTimeZone(true)}>Confirm {zoneTime(workspace.context.timeZone)}</button></>}{confirmableNote(limitation) && <> <button type="button" onClick={() => confirmRuleNote(limitation)}>Confirm</button></>}</li>)}</ul>{showDiagnostics && capabilities?.diagnostics?.length ? <details><summary>Provider diagnostics</summary><ul>{capabilities.diagnostics.map((line, index) => <li key={index}>{line}</li>)}</ul></details> : null}</section> : null}<div {...readOnlyInert}>{leagueItems.length > 0 && <div id="rso-league-confirmations" aria-label="Confirmed for this league"><h3>Confirmed for this league</h3><p>Reused for every week of this team until the setting changes. Ask again to answer one afresh.</p><ul>{leagueItems.map(item => <li key={item.id}>{item.label}{carriedIds.includes(item.id) ? " · confirmed in an earlier week" : ""} <button type="button" disabled={readOnlySaved} aria-label={`Ask again: ${item.label}`} onClick={() => askAgain(item.id)}>Ask again</button></li>)}</ul></div>}</div>{!leagueChecks.length && !leagueItems.length && <p>Nothing to answer, and nothing confirmed yet.</p>}</> },
    { id: "data", group: "data", name: "Schedule and forecasts", words: "reload refresh download backup preservation updated saved plans", value: lastUpdated ? `Updated ${new Date(lastUpdated).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "", body: <><small id="rso-updated-at" className={styles.updatedAt}>{viewingSaved && inputSnapshot ? `Saved ${actionTime(inputSnapshot.context.asOf, inputSnapshot.context.timeZone)}` : lastUpdated ? `Updated ${new Date(lastUpdated).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}</small>{!viewingSaved && <button type="button" disabled={!hydrated || loadingData || networkSuspended} onClick={reloadSharedInputs}>{workspace.context.provider === "manual" || usingRetainedRoster ? "Reload schedule data" : "Reload shared forecasts"}</button>}<p>Downloads and plan backups are under More tools at the end of the page.</p></> }];
  // What the page needs from the manager and what is good to know, each once (TJ, December 28, 2026, layout A). nextStep.ts orders it, the line
  // on top shows the first; the rest waits behind "N more". The sentences are the page's own, only their place is new.
  const issueShown = (id: string) => acquisitionIssues.some(issue => issue.id === id), storageNotice = Boolean(notice && kept && !kept.stored), ask = !readOnlySaved && !weekOver;
  // A league check that repeats a question already asked waits until that one is answered.
  const repeats = (item: string) => /^Check .*adds/.test(item) ? issueShown("budget") : confirmableNote(item) && (issueShown("inferred-timing") || issueShown("weekly-reset"));
  const toKnow = (item: string) => item === timeZoneItem || item.endsWith("so plans count no games for him.");
  const firstMove = suggestedChain?.steps.find(step => step.type === "add"), moveWords = (step: PlanStep) => <>add <b>{nameOf(step.playerId)}</b>{step.dropPlayerId && <>, drop <b>{nameOf(step.dropPlayerId)}</b></>}</>;
  const rulesStep = setupSteps.find(step => step.id === "rules");
  const setupPrompt = (step: SetupStep, text = step.status) => <><span>{text}</span>
    {step.action?.onSelect && <button type="button" disabled={step.action.disabled} onClick={step.action.onSelect}>{step.action.label}</button>}</>;
  const waitingSteps: Waiting[] = [
    ...stayWarning ? [{ id: "kept", kind: "storage" as const, content: <div id="rso-week-kept">{stayWarning}</div> }] : [],
    ...storageNotice ? [{ id: "storage", kind: "storage" as const, content: notice }] : [],
    ...(weekOver) ? [{ id: "week-over", kind: "week_over" as const, content: <span id="rso-week-over">This week is over. Every game has been played, so {pastWeek ? "its plan can't be changed" : "there is nothing left to plan or add"}; the days show the lineups as they were. {correctable && "A late score can still be corrected under Matchup totals. "}{correctedAt && <strong>Score corrected by hand on {dateLabel(planningDay(correctedAt))}. </strong>}<button type="button" disabled={inputsLocked} onClick={toCurrentWeek}>Go to current week</button></span> }] : [],
    ...(tonightUnsettled) ? [{ id: "tonight", kind: "tonight" as const, content: <TonightLineup evidence={tonight} players={players} slots={activeSlots} readOnly={readOnlySaved || planHeld} planFrom={planFromDate}
      confirmAll={() => edit(current => ({ ...current, lockedAssignments: confirmAssumed(tonight, current.lockedAssignments ?? []) }))}
      setSpot={(row, slotId) => edit(current => ({ ...current, lockedAssignments: [...(current.lockedAssignments ?? []).filter(lock => lock.playerId !== row.playerId || lock.date !== row.date),
        { date: row.date, playerId: row.playerId, slotId, source: "manager" }] }))} /> }] : [],
    ...accessError || (viewingSaved || (workspace.context.provider !== "manual" && !canSync)) ? [{ id: "access", kind: "access" as const, alert: Boolean(accessError), content: <>{accessError && <>{accessError} <button type="button" disabled={checkingAccess || networkSuspended || planHeld} onClick={() => setAccessCheckRevision(value => value + 1)}>{checkingAccess ? "Checking access…" : "Retry access check"}</button></>} {((viewingSaved || (workspace.context.provider !== "manual" && !canSync))) && <>{readOnlySaved || workspace.roster.length ? "Saved inputs are read-only and may be stale." : accessError ? "Provider refresh is disabled until access can be verified." : checkingAccess && user?.id ? "Checking access for provider synchronization…" : user?.id ? PROVIDER_SYNC_UPSELL + " Your account connection is unchanged." : "Sign in to check access for provider synchronization."} <button aria-describedby={!continuationSnapshot && !workspace.roster.length ? "rso-manual-continuation-reason" : undefined} disabled={!continuationSnapshot && !workspace.roster.length} onClick={() => { history.current = []; setViewingSaved(false); setWorkspace((current) => { const recovered = continuationSnapshot ? retainProviderInputs(current, continuationSnapshot) : current; return { ...recovered, managerRuleOverrides: {}, rules: { ...recovered.rules, periods: recovered.rules.periods.map((period) => period.source === "provider" ? { ...period, remaining: null, source: "unknown" as const } : period), goalieMinimum: { ...recovered.rules.goalieMinimum, credited: null } }, context: { ...recovered.context, provider: "manual", leagueId: "manual", teamId: "manual", asOf: new Date().toISOString() } }; }); }}>Continue manually</button>{!continuationSnapshot && !workspace.roster.length && <small id="rso-manual-continuation-reason"> No snapshot or roster inputs to continue from. Select Manual to start a plan.</small>}</>}</> }] : [],
    ...(usingRetainedRoster) ? [{ id: "retained", kind: "access" as const, content: <>Retained roster · roster, locks &amp; availability unverified.</> }] : [],
    ...(usingRetainedRoster && workspace.context.provider === "yahoo" && !yahooEligibility.loading && (yahooEligibility.error || yahooEligibility.receipt?.status === "error")) ? [{ id: "positions", kind: "access" as const, content: <>Saved Yahoo positions could not be read; refresh Yahoo to update them.</> }] : [],
    ...planningError && !storageNotice && !expiredPlanningNotice ? [{ id: "read", kind: "access" as const, content: planningError }] : [],
    ...(data && !loadingData && !data.games.length) ? [{ id: "no-games", kind: "access" as const, content: <>No regular-season games were found in the shared schedule for these dates. <button type="button" disabled={readOnlySaved || !!manualScenario} onClick={() => reachInput("roster", "#rso-custom-dates input")}>Change dates</button></> }] : [],
    ...(rangeCrossed) ? [{ id: "crossed", kind: "question" as const, content: <>Start date must be on or before end date.</> }] : [],
    ...(rangeTooLong) ? [{ id: "too-long", kind: "question" as const, content: <>Planning range must be at most 367 days.</> }] : [],
    ...(activeProposal?.issues.length) ? [{ id: "repair", kind: "question" as const, content: <>Provider refresh found {activeProposal.issues.length} item(s) to review. Selected moves were kept. {activeProposal.issues.map((issue, index) => <span key={`${issue.stepId}-${index}`}>{issue.message} </span>)}{activeProposal.suggestedSteps && <button disabled={readOnlySaved || !!expiredPlanning} onClick={() => { const steps = activeProposal.suggestedSteps; if (!steps || !guardPlanSelection()) return; editIntent((intent) => ({ ...intent, steps })); setProposal(null); }}>Accept suggested repair</button>}</> }] : [],
    ...(supplemented?.conflicts.length) ? [{ id: "conflicts", kind: "question" as const, content: <>{conflictSummary(supplemented.conflicts, providerName)}{!readOnlySaved && hasSettingConflicts(supplemented.conflicts) && <> <button type="button" onClick={() => edit(current => ({ ...current, managerRuleOverrides: withoutConflicts(current.managerRuleOverrides ?? {}, supplemented.conflicts) }))}>Clear what I entered</button></>}</> }] : [],
    ...ask && !leagueStep.done && leagueStep.action ? [{ id: "league", kind: "question" as const, content: <>{leagueStep.status} {leagueStep.action.href ? <Link href={leagueStep.action.href}>{leagueStep.action.label}</Link> : <button type="button" disabled={leagueStep.action.disabled} onClick={leagueStep.action.onSelect}>{leagueStep.action.label}</button>}</> }] : [],
    ...ask ? acquisitionIssues.filter(issue => issue.id !== "load" && issue.id !== "provider").map(issue => ({ id: `issue-${issue.id}`, kind: "question" as const, content: issue.id === "budget" && nextSelectedStep?.type === "add" && chosenCost !== null && Number.isSafeInteger(chosenCost) && chosenCost >= 0 && chosenAddDisplay === "unlimited_unconfirmed" ? chosenAddRulesNotice
      : issue.id === "budget" && nextSelectedStep?.type === "add" && nextAddPlayer && chosenCost !== null && Number.isSafeInteger(chosenCost) && chosenCost >= 0 && !chosenPeriod && chosenAddsUnknown ? chosenAddUnknownNotice
      : issue.id === "budget" ? <div className={styles.checkFix}><span>{issue.message}</span>{workspace.context.provider !== "yahoo" && rules.acquisitionCost === null && <label>Adds used per pickup<CommitNumber value={null} onCommit={raw => updateRules(current => ({ ...current, acquisitionCost: raw ? Number(raw) : null }))} /></label>}{addsLeftField}<button type="button" onClick={() => reachIssue(issue)}>More add rules</button></div>
      : issue.id === "scoring" && rulesStep ? setupPrompt(rulesStep, issue.message) : inputQuestions([issue]) })) : [],
    ...ask ? leagueChecks.filter(item => actionableCheck(item) && !toKnow(item) && !repeats(item)).map(item => ({ id: `check-${item}`, kind: "question" as const, content: <><span>{item}</span>{checkFix(item)}</> })) : [],
    ...(expiredPlanningNotice) ? [{ id: "expired", kind: "out_of_date" as const, content: <>{expiredPlanningNotice}{/* Why nothing newer came stands with it. */}{planningError && !turnFailed && !currentData && ` ${planningError}`}{!viewingSaved && <button type="button" disabled={loadingData || networkSuspended || planHeld} onClick={reloadSharedInputs}>{turnFailed || expiredPlanning?.boundary ? "Recalculate" : "Reload projections"}</button>}</> }] : [],
    ...ask && forecastUpdateProblem && result && roster.length ? [{ id: "forecasts", kind: "out_of_date" as const, content: <>Today&apos;s forecast update {forecastUpdateProblem === "failed" ? "failed" : "couldn't be checked"}. Check the plan before you make moves.</> }] : [],
    ...ask && nextSelectedStep && !roster.some(entry => entry.playerId === nextSelectedStep.playerId) && nextSelectedStep.type === "add" ? [{ id: "chosen", kind: "chosen_move" as const, content: earliestSelectedTime < Date.now() ? <>The time of a chosen move has passed. Review it before acting. <button type="button" onClick={() => { setTab("itinerary"); setPlanTab(true); }}>Open Plan</button></>
      : noAdds ? <><span>No adds left {noAdds.unit ? "this week" : "for this period"}, so your chosen move can&apos;t be made.</span> <button type="button" onClick={() => reachInput("roster", `#rso-adds-left-${noAdds.index}`)}>Check adds left</button></>
      : chosenAddDisplay === "unlimited_unconfirmed" ? chosenAddRulesNotice
      : chosenAddDisplay === "insufficient" ? chosenAddInsufficientNotice
      : chosenAddsUnknown ? chosenAddUnknownNotice
      : <>make your chosen move in {workspace.context.provider === "manual" ? "your league's app" : providerName} by {actionTime(nextSelectedStep.at, workspace.context.timeZone)}: {moveWords(nextSelectedStep)}.</> }] : [],
    ...ask && firstMove && !workspace.intent.steps.length && !trial && !planChoice ? [{ id: "suggested", kind: "suggested_move" as const, content: <>look at the week plan&apos;s first move: {moveWords(firstMove)}, from {dayText(planningDay(firstMove.effectiveAt))}. <button type="button" aria-label={moveName("Preview", [nameOf(firstMove.playerId)], firstMove.dropPlayerId ? [nameOf(firstMove.dropPlayerId)] : [])} onClick={() => trySwap([firstMove], !swapUnavailable)}>Preview</button></> }] : []];
  // A plan that counts games only says so, also when nothing else waits.
  const projections = setupSteps.find(step => step.id === "projections"), notReady = ask && !!roster.length && !!snapshot?.games.length && !loadingData && !planningLoading && projections && !projections.done && projections.status;
  // Keep a way into rules when no specific question is open.
  const rulesOpen = ask && !!roster.length && !waitingSteps.some(step => step.kind === "question") && rulesStep && !rulesStep.done && rulesStep.status;
  const goodToKnow: Note[] = [
    ...scheduleWarning && !showDiagnostics ? [{ id: "schedule", content: "The game schedule may be out of date. Check game status before you set your lineup." }] : [],
    ...(snapshot && result && !scheduleComplete) ? [{ id: "schedule-part", content: <>Some team schedules for these dates aren&apos;t confirmed yet, so a few game counts are estimates.</> }] : [],
    ...forecastNote ? [{ id: "forecast", content: forecastNote }] : [],
    ...rulesOpen ? [{ id: "rules", content: setupPrompt(rulesStep) }] : [],
    ...notReady ? [{ id: "projections", content: setupPrompt(projections) }] : [],
    ...leagueChecks.filter(toKnow).map(item => ({ id: item, content: <><span>{item}</span>{ask && checkFix(item)}</> })),
    ...(carriedShown.length > 0) ? [{ id: "carried", content: <>Already confirmed for this league in an earlier week: {carriedShown.map(item => item.label).join("; ")}. <button type="button" onClick={() => reachInput("roster", "#rso-rule-settings")}>Change in League rules</button></> }] : [],
    ...(supersededSummary(prunedWeekKeys, providerName)) ? [{ id: "superseded", content: <>{supersededSummary(prunedWeekKeys, providerName)}</> }] : [],
  ];
  const initialWaits = nextStep(waitingSteps, goodToKnow);
  const waits = ask && roster.length > 0 && !initialWaits.more
    ? nextStep(waitingSteps, [...goodToKnow, { id: "readiness", content: "Review the roster, rules, availability, schedule and projections under Where things stand." }]) : initialWaits;
  const questions = waitingSteps.filter(step => step.kind === "question").length;
  const standing = !weekOver && roster.length > 0 && <><h3>Where things stand</h3><ul>{setupSteps.filter(step => step.id !== "plan").map(step => { const done = step.done && (step.id !== "rules" || !questions); return <li key={step.id} aria-label={step.id === "availability" ? "Availability readiness" : undefined}><b>{step.label}</b> <span>{done ? "Ready" : "Waiting"}</span> <span>{step.id === "rules" && questions ? `${questions} ${questions === 1 ? "answer is" : "answers are"} missing.` : step.id === "league" && !done ? "" : step.status}</span>{step.id === "availability" && step.action?.onSelect && <button type="button" onClick={step.action.onSelect}>{step.action.label}</button>}</li>; })}</ul></>; // the line itself says what the league needs
  return <div ref={workspaceElement} className={styles.workspace} data-rso-tab={tab}>
    {/* The first screen: title bar, the line with the next step, team schedules, summary and the three panels fill the viewport. */}
    <div className={styles.firstScreen}>
    <header ref={titleBar} className={styles.navBar} role="group" aria-label="Planning command bar">
      <h1 className={styles.navTitle}>Roster Schedule Optimizer</h1>
      {desktop && <div className={styles.navSummary} data-bar="figures" aria-label="Week summary">{planMetrics}{roster.length > 0 && goalieChip}</div>}
      {/* Page-wide status and actions only (TJ 2026-12-19); settings live in the panel over the page. */}
      <div className={styles.navStatus} data-bar="status"><div className={styles.statusRail} tabIndex={0} role="group" aria-label="Status messages">
    
    {/* Success messages leave the rail as a toast that fades (the live region stays put); errors and reasons stay in the rail. */}
    {workspace.context.provider !== "manual" && (refreshToast
      ? <div id="rso-provider-refresh-status" className={`${styles.toastSlot} ${refreshRun ? styles.toastAgain : ""}`} role="status" style={{ "--toast-row": 0 } as CSSProperties}>{refreshFeedback?.text}</div>
      : <div id="rso-provider-refresh-status" className={`${styles.notice} ${refreshFeedback?.state === "error" && !refreshUnavailable ? styles.noticeError : ""}`} hidden={!refreshUnavailable && !refreshFeedback} role={refreshFeedback?.state === "error" && !refreshUnavailable ? "alert" : "status"}>{refreshInMessage && <button type="button" className={styles.noticeAction} aria-label="Refresh provider" disabled={inputsLocked} onClick={event => { event.currentTarget.closest<HTMLElement>("[role=group]")?.focus(); void refreshProvider(); }}>Refresh</button>}{refreshUnavailable || <>{pausedUntil !== undefined && (refreshPaused ? `Refresh paused until ${new Date(Math.ceil(pausedUntil / 60_000) * 60_000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. ` : "The refresh pause is over. ")}{refreshFeedback?.text}</>}{!refreshUnavailable && refreshFeedback?.state === "error" && !refreshFeedback.ownSteps && !refreshPaused && !refreshInMessage && <span> Try Refresh provider again.</span>}</div>)}
    {saveToast
      ? <div id="rso-account-save-status" className={`${styles.toastSlot} ${saveRun ? styles.toastAgain : ""}`} role="status" style={{ "--toast-row": Number(refreshToast) } as CSSProperties}>{saveFeedback?.text}</div>
      : <div id="rso-account-save-status" className={`${styles.notice} ${saveFeedback?.state === "error" ? styles.noticeError : ""}`} hidden={!saveFeedback} role={saveFeedback?.state === "error" ? "alert" : "status"}>{saveFeedback?.text}{saveFeedback?.state === "error" && !saveFeedback.ownSteps && <span> Review the reason and try Save to account again.</span>}</div>}
    <div id="rso-action-status" className={`${styles.toastSlot} ${actionRun ? styles.toastAgain : ""}`} role="status" hidden={!localFeedback} style={{ "--toast-row": Number(refreshToast) + Number(saveToast) } as CSSProperties}>{localFeedback}</div>
    
    
    
    
    
    {clearedWeek && <div className={styles.notice} role="status">{clearedWeek} <button type="button" onClick={() => setClearedWeek(null)}>Dismiss</button></div>}{notice && !storageNotice && <div className={styles.notice} role="status">{notice}</div>}{loadingData && <div className={styles.notice} role="status">Loading schedule and projections…</div>}
    
    
    
    
    
    
    </div></div>
      {desktop && <div className={styles.barWeek}>{weekStepper}</div>}
      {desktop && topFiveReady && !topFiveOpen && <button type="button" className={styles.setupBarToggle} aria-expanded={false} aria-controls="rso-team-schedules" onClick={() => pressBand("rso-team-schedules", true)}>
        <span>Top 5<span className={styles.scheduleSrOnly}> team schedules</span></span><span className={styles.bandChevron} aria-hidden="true" /></button>}
      
      {!desktop && <div className={`${styles.navContext} ${styles.phoneWeek}`}>{weekStepper}</div>}

      <div className={styles.commandActions} data-bar="actions" role="group" aria-label="Workspace actions"><button className={styles.undoButton} onClick={undo} disabled={Boolean(undoUnavailable)} aria-describedby={undoUnavailable ? "rso-undo-reason" : undefined}><svg className={styles.undoGlyph} aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg><span className={styles.undoWord}>Undo</span></button>{undoUnavailable && <small id="rso-undo-reason" className={styles.scheduleSrOnly}>{undoUnavailable}</small>}<button className={styles.matchupToggle} disabled={planHeld} onClick={() => setTab(tab === "matchup" ? "candidates" : "matchup")}>{tab === "matchup" ? "Candidates" : "Matchup"}</button>{accountActions}<button ref={settingsButton} type="button" className={styles.settingsButton} aria-haspopup="dialog" onClick={event => openSettings(null, event.currentTarget)}>Settings{settingRows.some(row => row.ask) && <><span className={styles.scheduleSrOnly}>, needs an answer</span><span className={styles.attentionBadge} aria-hidden="true">!</span></>}</button></div>
    </header>
    <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} opener={settingsOpener} rows={settingRows} groups={SETTING_GROUPS} shown={shownSetting} onShow={setShownSetting}
      notice={(stayWarning || notice || planChoice) && <div role="alert" className={`${styles.notice} ${styles.noticeError}`}>{stayWarning || notice || "Another version of this plan waits for your pick. Close the settings to see it."}</div>} />
    {lastMatchup && <MatchupContinues last={lastMatchup} current={workspace} onContinue={bringBackMatchup}
      onDismiss={() => { dismissMatchupTurn(deviceStorage(), workspace.context, loadedScope ?? null); setMatchupTurn(value => value + 1); }} />}
    {planChoice ? <NewerPlan from={planChoice.differs ? "copies" : "tab"} differs={planChoice.differs} zone={planChoice.zone && zoneTime(planChoice.zone)} unsaved={planChoice.unsaved} onSettled={afterChoice} onKeep={() => settlePlanChoice("mine")} onLoad={() => settlePlanChoice("newer")} />
      : deviceOffer && <NewerPlan from="account" newer={deviceOffer.newer} dates={accountSlot(deviceOffer.save.workspace.context) === accountSlot(workspace.context) ? undefined : deviceOffer.save.workspace.context} onSettled={afterChoice} onKeep={() => { settleSave(deviceOffer.save); setAccountSave(current => current?.state === "error" && accountSlot(deviceOffer.save.workspace.context) === accountSlot(workspace.context) ? { ...current, state: "success", text: "Kept yours. Save to account to finish." } : current); }} onLoad={() => loadAccountSave(deviceOffer.save)} />}
    <NewerCopy current={workspace.context} from={planChoice || deviceOffer ? null : wayBack} copy={storedCopy && !planChoice && !deviceOffer && copyId !== settledCopy ? storedCopy.context : null}
      onOpen={() => { if (storedCopy) swapCopy(storedCopy.context, { from: workspace.context, copy: workspaceContextKey(storedCopy.context), scope: loadedScope ?? null }); }}
      onBack={() => { if (wayBack) swapCopy(wayBack, null); }}
      onDismiss={() => { if (!wayBack && copyId) { keptPlan(deviceStorage(), copyId); setSettledCopy(copyId); } setOpened(null); }} />
    <NextStepLine {...waits} stand={standing} />
    <div className={styles.upperBand} data-long={remainingDates.length > 7 || undefined}>
      <TeamScheduleContext calendar={calendar} open={desktop ? topFiveOpen : undefined} onFold={() => pressBand("rso-team-schedules", false)} dates={remainingDates} seasonId={workspace.context.seasonId} timeZone={workspace.context.timeZone} enabled={hydrated && !opening && !networkSuspended} />
    </div>
    
    
    {!desktop && <div className={styles.summaryBar} aria-label="Week summary">{planMetrics}<div className={styles.summaryFoot} hidden={roster.length === 0}>{goalieChip}{plansShown && comparisonBox}</div></div>}
    <div ref={setPreviewSlot} className={styles.previewSlot} />
    <nav className={styles.mobileTabs} aria-label="Workspace views">{(["itinerary", "roster", "candidates", "matchup"] as Tab[]).map((name) => <button key={name} className={tab === name ? styles.activeTab : ""} onClick={() => setTab(name)} aria-current={tab === name ? "page" : undefined}>{name === "itinerary" ? "Week" : name[0].toUpperCase() + name.slice(1)}</button>)}</nav>
    <div className={styles.panels}>
      <section className={`${styles.panel} ${styles.rosterPanel} ${tab === "roster" ? styles.mobileActive : ""}`} aria-label="Roster and setup"><div className={styles.panelHead}><h2 id="rso-roster-heading" tabIndex={-1}>My Roster</h2><div className={`${styles.objectiveSwitch} ${styles.rosterViewSwitch} ${styles.tabRow}`} role="group" aria-label="My Roster views"><button type="button" aria-pressed={!benchDaysOpen} aria-label="Roster list" onClick={() => setBenchDaysOpen(false)}>Roster</button><button type="button" aria-pressed={benchDaysOpen} aria-controls={benchDaysOpen ? "rso-bench-days" : undefined} onClick={() => setBenchDaysOpen(true)}>Active/Bench</button><span className={styles.scheduleSrOnly}>{roster.length} {roster.length === 1 ? "player" : "players"}</span></div>{phone && workspace.context.provider === "manual" && <button type="button" className={styles.addRosterIcon} aria-label="Add roster" onClick={() => reachInput("roster", "#rso-roster-input")}><span aria-hidden="true">+</span></button>}<InfoTooltip label="About the roster numbers and Drop boxes"><dl><dt>GP</dt><dd>games left</dd><dt>AGP</dt><dd>games he starts in your lineup</dd><dt>DUST</dt><dd>games he sits on your bench</dd><dt>?</dt><dd>not known yet</dd><dt>—</dt><dd>not available (not zero)</dd><dt>+</dt><dd>at least that many</dd><dt>Drop</dt><dd>tick players the planner may drop; with none ticked, it picks</dd><dt>⋯</dt><dd>roster spot and details</dd></dl><p>Points count only games still to play. Select a number to see it day by day.</p></InfoTooltip></div><div id="rso-roster-edit" {...readOnlyInert} className={styles.panelBody}>
        {/* Warnings lead the panel body: above the column labels, hanging from the head on phones (TJ 2026-12-06). */}
        <div className={styles.panelWarnings}>
        {(() => {
          // One notice, one reason per line (TJ 2026-12-07): the reasons used to stack as separate "No drop suggested" banners.
          const reasons: ReactNode[] = [];
          if (roster.length > 0 && gapReport && !dropIds.length && !chosenNoDrop && dropBlockers.length > 0) {
            const list = <DropBlockerReasons blockers={dropBlockers} nameOf={nameOf} causeOf={missingOf} />;
            // A long per-player list would push the roster rows off screen (FR18); keep it one click away.
            // So would one long reason, so long text folds too (UI pass step 9).
            // A failed rule check (no player named) lists its causes in full: the fold's "unknown points" summary would mislabel them.
            reasons.push(dropBlockers.every(blocker => blocker.playerId === null) ? <DropBlockerReasons key="unknown" blockers={dropBlockers} nameOf={nameOf} causeOf={missingOf} />
              : dropBlockers.length > 2
              ? <details key="unknown"><summary>Projected points are unknown for {dropBlockers.length} players</summary>{list}</details>
              : blockerLines(dropBlockers, nameOf, missingOf).join(" ").length > 90
                ? <details key="unknown"><summary>Projected points are unknown</summary>{list}</details>
                : <DropBlockerReasons key="unknown" blockers={dropBlockers} nameOf={nameOf} causeOf={missingOf} />);
          }
          if (roster.length > 0 && gapReport && !dropIds.length && !chosenNoDrop && ownershipHeld.length > 0) reasons.push(<p key="owned">We only suggest dropping players under {HIGH_DEMAND_OWNERSHIP_PCT}% owned{ownershipHeld.every(player => knownOwnership(player) === null)
            ? `, and ownership isn't known yet for ${ownershipHeld.length === 1 ? nameOf(ownershipHeld[0].id) : `${ownershipHeld.length} players`}.`
            : `; ${ownershipHeld.length === 1 ? `${nameOf(ownershipHeld[0].id)} isn't` : `${ownershipHeld.length} of your players aren't`}.`}</p>);
          if (gapReport && !dropIds.length && !chosenNoDrop && !gapReport.projectionBlockers.length && gapReport.unprojectedDrops.length > 0) reasons.push(<p key="unprojected">{gapReport.unprojectedDrops.length} {gapReport.unprojectedDrops.length === 1 ? "player has" : "players have"} no projection ({gapReport.unprojectedDrops.map(nameOf).join(", ")}).</p>);
          return reasons.length > 0 && <div className={styles.dropNotice} role="status"><strong>No drop suggested</strong>{reasons}</div>;
        })()}
        </div>
        {workspace.context.provider === "manual" && <details className={styles.rosterEntryTools} data-has-roster={roster.length > 0} open={roster.length === 0 || workspace.unresolvedNames.length > 0}><summary><span className={styles.addGlyph} aria-hidden="true">+</span>Add roster</summary><label className={styles.field}>Find a player<input id="rso-roster-input" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name or team" /></label>{query.length >= 2 && <ul className={styles.searchResults}>{matches.map((player) => <li key={player.id}><span>{player.name} · {player.teamAbbreviation ?? "—"} · {player.eligiblePositions.join("/")}</span><button onClick={() => addRoster(player, resolvingName)} disabled={rosterIds.has(player.id) && !resolvingName} aria-describedby={rosterIds.has(player.id) ? `rso-roster-add-${player.id}` : undefined}>{resolvingName ? "Resolve" : "Add"}</button>{rosterIds.has(player.id) && <small id={`rso-roster-add-${player.id}`}>Already in your roster.</small>}</li>)}</ul>}<label className={styles.field}>Paste roster names<textarea value={paste} onChange={(event) => setPaste(event.target.value)} placeholder="One name per line" /></label><button onClick={importRoster} disabled={!paste.trim() || !players.length} aria-describedby={!paste.trim() || !players.length ? "rso-paste-reason" : "rso-action-status"}>Review pasted names</button>{!paste.trim() ? <small id="rso-paste-reason">Paste at least one roster name to review.</small> : !players.length && <small id="rso-paste-reason">Player names are still loading.</small>}<label className={styles.field}>Fantrax roster file (CSV)<input type="file" accept=".csv,text/csv" disabled={!players.length} onChange={(event) => { void readFantraxFile(event.target.files?.[0]); event.target.value = ""; }} /></label>
          {fantraxFile && !fantraxFile.ok && <p className={styles.limitation} role="alert">{fantraxFile.error}</p>}
          {fantraxFile?.ok && <div aria-label="Fantrax file review" role="group"><p>{fantraxFile.rows.length} players: {fantraxFile.rows.filter(row => row.match.kind === "matched").length} matched, {fantraxFile.rows.filter(row => row.match.kind === "ambiguous").length} need a match, {fantraxFile.rows.filter(row => row.match.kind === "unmatched").length} not found. Slots are this period&apos;s lineup spots, not positions.</p>
            {(fantraxFile.skippedLines.length > 0 || fantraxFile.ignoredColumns.length > 0) && <p>{fantraxFile.skippedLines.length > 0 && `Skipped line${fantraxFile.skippedLines.length === 1 ? "" : "s"} ${fantraxFile.skippedLines.join(", ")} (blank or no player status). `}{fantraxFile.ignoredColumns.length > 0 && `Not used: ${fantraxFile.ignoredColumns.join(", ")}.`}</p>}
            <ul>{fantraxFile.rows.map(row => <li key={row.line}>{row.name} · {row.team ?? "—"} · slot {row.slot} · eligible {row.eligiblePositions.join("/")} · {row.status === "active" ? "active" : row.status === "bench" ? "bench" : row.status === "NA" ? "minors (NA)" : row.status}{row.match.kind === "ambiguous" ? ` — needs a match: ${row.match.reason}` : row.match.kind === "unmatched" ? " — not found" : ""}</li>)}</ul>
            <label><input type="checkbox" checked={fantraxPositionsConfirmed} onChange={(event) => setFantraxPositionsConfirmed(event.target.checked)} />Positions in this file match my league</label>
            <button onClick={addFantraxFile} disabled={readOnlySaved || Boolean(fantraxBlock)} aria-describedby={fantraxBlock ? "rso-fantrax-file-reason" : "rso-action-status"}>Add to {workspace.context.leagueId.trim() && workspace.context.leagueId !== "manual" ? workspace.context.leagueId : "this roster"}</button>
            {fantraxBlock && <small id="rso-fantrax-file-reason">{fantraxBlock}</small>}
            <button onClick={() => setFantraxFile(null)}>Discard file</button></div>}
          {FANTRAX_ROSTER_LOAD_UI && <FantraxRosterLoader workspace={workspace} edit={edit} catalog={players} principalId={principalId} readOnly={readOnlySaved} today={today} request={fantraxRequest}
            linkedTeams={ownTeams.filter((team) => team.provider === "fantrax").map((team) => ({ id: team.id, teamName: team.team_name, leagueName: team.external_leagues?.league_name ?? team.external_league_id }))}
            onLoaded={(text) => setActionFeedback({ key: accountKey, userId: user?.id, text })} />}
          {workspace.unresolvedNames.length > 0 && <div className={styles.unresolved}><strong>Unresolved — excluded from analysis</strong>{workspace.unresolvedNames.map((name) => <div key={name}>{name}<button onClick={() => setQuery(name)}>Find match</button><button onClick={() => edit((current) => ({ ...current, unresolvedNames: current.unresolvedNames.filter((item) => item !== name) }))}>Dismiss</button></div>)}</div>}</details>}

        {hasIrLt ? <p className={styles.setupNote}>{irLtNote}</p> : null}
        {result && <HealthyReserveAlert reserves={healthyReserves} dtd={snapshot ? dtdReserves(snapshot) : []} nameOf={nameOf} onSelect={selectPlayer} />}
        {benchDaysOpen ? <div id="rso-bench-days"><BenchDays roster={roster} players={players} contributions={contributions} today={today} onSelect={selectPlayer} /></div> : <>
        {rosterDrops.length > 0 && <p className={styles.suggestedDrop} role="status">
          <span>{trial && previewNext ? "Next drop after this move" : dropSelected ? "Selected drop" : "Suggested drop"}</span>{" "}
          <span className={styles.dropPlayer}>{rosterDrops.map((id, index) => { const share = highDemandOwnershipLabel(retentionCaution(players.find(player => player.id === id)));
            return <Fragment key={id}>{index > 0 && " + "}<strong>{nameOf(id)}</strong>{share && <>{" "}<span className={styles.dropOwnership}>{share}</span></>}</Fragment>; })}</span>
        </p>}
        {chosenNext && !trial && <p className={styles.suggestedDrop}><span>Next drop after that</span> <strong>{nameOf(chosenNext)}</strong></p>}
        <div className={styles.rosterColumns} aria-hidden="true"><span>Player · range</span><div><span>GP</span><span>AGP</span><span>DUST</span><span>Pts</span></div><span>Keep</span><span>Drop</span><span>More</span></div>
        {roster.map((entry) => { const player = players.find((item) => item.id === entry.playerId); if (!player) return <div key={entry.playerId} className={styles.rosterRow}>Unmatched ID {entry.playerId}<RosterContribution name={entry.playerId} contribution={contributions.get(entry.playerId)} nameOf={nameOf} /></div>; return <RosterPlayerRow key={player.id}
          player={player} entry={entry} contribution={contributions.get(player.id)} nameOf={nameOf}
          slot={assignments.find(row => row.date === focusedDate && row.playerId === player.id)?.slotId}
          dropCandidate={rosterDrops.includes(player.id)} weakestDrop={weakestDrop === player.id} dropFacts={snapshot ? dropFactsFor(player.id) : null} unprojected={gapReport?.unprojectedDrops.includes(player.id) ?? false} unprojectedReason={gapReport?.projectionBlockers.find(row => row.playerId === player.id)?.reason} missing={missingOf(player.id)} injuredWeek={injuredWeekOf(player.id)}
          dropMarked={dropMarks.has(player.id)} manual={workspace.context.provider === "manual"} select={() => selectPlayer(player.id)}
          toggleDrop={() => editIntent((intent) => tickDrop(intent, rosterIdList, player.id, droppable))} kept={keeps.has(player.id)} toggleKeep={() => editIntent((intent) => tickKeep(intent, rosterIdList, player.id, droppable))}
          position={position => edit((current) => ({ ...current, roster: current.roster.map((row) => row.playerId === player.id ? { ...row, position } : row) }))}
          remove={() => edit((current) => ({ ...current, roster: current.roster.filter((row) => row.playerId !== player.id) }))}>
          {workspace.context.provider === "manual" && <ManualPlayerInputs player={player} edit={edit} />}
        </RosterPlayerRow>; })}
        </>}

      </div></section>
      <section className={`${styles.panel} ${styles.itineraryPanel} ${tab === "itinerary" ? styles.mobileActive : ""}`} aria-label="Week"><div className={styles.panelHead}><h2 id="rso-itinerary-heading" tabIndex={-1}>Optimized Week</h2><span className={styles.panelSub}>{planningLoading ? "Updating…" : !result ? "Waiting for roster and schedule" : rules.scoring.mode === "categories" ? "Category lineup · tradeoffs need your call" : "Best lineup for each day"}</span>{rules.scoring.mode === "points" && <div className={`${styles.objectiveSwitch} ${styles.tabRow}`} role="group" aria-label="Lineup goal"><button aria-pressed={result?.selected.objective === "outcome"} disabled={(readOnlySaved && !accessOnlyLock) || !pointsGoalAvailable} title={pointsGoalUnavailable ?? undefined} aria-describedby={pointsGoalUnavailable ? "rso-goal-reason" : undefined} onClick={() => chooseGoal("outcome")}><span className={styles.headLong}>Best projected points</span><span className={styles.headShort} aria-hidden="true">Points</span></button><button aria-pressed={result?.selected.objective === "agp"} disabled={(readOnlySaved && !accessOnlyLock) || !result} title={goalReadOnly ?? undefined} aria-describedby={goalReadOnly ? "rso-goal-reason" : undefined} onClick={() => chooseGoal("agp")}><span className={styles.headLong}>Most starts</span><span className={styles.headShort} aria-hidden="true">Starts</span></button>{pointsGoalUnavailable && <small id="rso-goal-reason" className={styles.scheduleSrOnly}>{pointsGoalUnavailable}</small>}</div>}{desktop && plansShown && comparisonBox}{goalFallback && <p className={styles.planFromNote} role="status">{goalFallback}</p>}<button className={styles.optimizeButton} aria-pressed={optimizeOpen} disabled={weekOver} aria-describedby={weekOver ? "rso-week-over" : undefined} onClick={() => { setTab("itinerary"); setPlanTab(false); setShowLineup(true); setLineupView("position"); setOptimizeOpen(true); setOptimizeRuns(count => count + 1); }}><span className={styles.headLong}>Optimize lineup</span><span className={styles.headShort} aria-hidden="true">Optimize</span></button>{phone && workspace.context.provider === "manual" && <button type="button" className={styles.addRosterIcon} aria-label="Add roster" onClick={() => reachInput("roster", "#rso-roster-input")}><span aria-hidden="true">+</span></button>}<div className={`${styles.viewSwitch} ${styles.tabRow}`} role="group" aria-label="Schedule view"><button aria-pressed={!planTab && showLineup && lineupView === "position"} onClick={() => { setPlanTab(false); setShowLineup(true); setLineupView("position"); }}><ViewLabel icon="position" full="By position" short="Position" tiny="Pos" /></button><button aria-pressed={!planTab && showLineup && lineupView === "player"} aria-label={categoryComparisonAvailable ? "Show category lineup comparison" : "Show lineup by player"} onClick={() => { setPlanTab(false); setShowLineup(true); setLineupView("player"); }}><ViewLabel icon="player" full="By player" short="Player" tiny="Player" /></button><button aria-pressed={!planTab && !showLineup} aria-label="Streaming itinerary" onClick={() => { setPlanTab(false); setShowLineup(false); }}><ViewLabel icon="streaming" full="Streaming" short="Streaming" tiny="Stream" /></button><button aria-pressed={planTab} onClick={() => setPlanTab(true)}><ViewLabel icon="details" full="Plan" short="Plan" tiny="Plan" /></button></div></div>{optimizeOpen && rules.acquisitionTiming === "unknown" && <OptimizeLineup readOnly={readOnlySaved} setTiming={(timing) => updateRules((rules) => ({ ...rules, acquisitionTiming: timing }))} />}<PlanSearchStatus search={planSearch} goal={(result?.selected.objective ?? workspace.intent.objective) === "agp" ? "games" : "points"} loaded={Boolean(result)} hasPlan={Boolean(result?.streaming?.chains.length)} hasSelectedPlan={workspace.intent.steps.length > 0} takeOffer={() => { setSuggestedAsked(count => count + 1); takeOffer?.(); setPlanTab(true); }} searchAgain={searchAgain} /><div className={`${styles.panelBody} ${showLineup && !planTab ? styles.lineupBody : ""}`}>{/* Over every view of the week; a previewed move has its own box. */}{showChosen && !inlineStatus && <ChosenMoves steps={workspace.intent.steps} nameOf={nameOf} over={weekOver || pastWeek || readOnlySaved} stored={kept?.revision === workspace.intent.revision && kept.key === contextStorageKey(workspace.context, loadedScope ?? null) ? kept.stored : null} takeBack={() => editIntent(intent => ({ ...intent, steps: [] }))} />}{savedUnder && !planChoice && <p className={styles.planFromNote} role="status">This plan was saved under {zoneTime(savedUnder)}.</p>}{!planTab && <>{weekSays && <p className={styles.planFromNote} role="status">{weekSays}{accountSays && ` ${accountSays}`}</p>}{partialWeek && <p className={styles.planFromNote} role="status">Planning from {dateLabel(planStart)}; earlier days are greyed and left out. <button type="button" disabled={readOnlySaved || planHeld} aria-describedby="rso-full-week-detail" onClick={planFullWeek}>Full week</button><small id="rso-full-week-detail">{fullWeekStart === today ? `Full week plans from today (${dateLabel(today)}): days already played keep their recorded lineups and can't be re-planned.` : `Full week plans from ${dateLabel(fullWeekStart)}, the week's first day.`}</small></p>}<UnpricedStarts starts={unpriced} nameOf={nameOf} without={result && displaySnapshot ? unprojectedSentence(displaySnapshot) : null} />{!showLineup && <div className={styles.dateStrip} role="group" aria-label="Choose a date">{plannableDates.map((date) => <button key={date} className={focusedDate === date ? styles.selectedDate : ""} aria-pressed={focusedDate === date} data-plan-start={date === planStart || undefined} data-before-plan={date < planStart || undefined} onClick={() => focusDate(date)}><span className={styles.headLong}>{dateLabel(date)}</span>{date === planStart && <span className={styles.scheduleSrOnly}> · plan starts</span>}<span className={styles.headShort} aria-hidden="true"><span>{weekdayLabel(date)}</span> <span>{Number(date.slice(8))}</span></span></button>)}</div>}{!showLineup && <div className={styles.dateSummary}><strong>{focusedDate ? dateLabel(focusedDate) : "Choose valid dates"}</strong><span>{countsUnknown ? "Planned starts unknown · NHL games unknown" : `${assignments.filter((assignment) => assignment.date === focusedDate).length} planned starts · ${new Set(snapshot?.games.filter((game) => game.date === focusedDate && game.status !== "cancelled" && game.status !== "postponed").map((game) => game.id) ?? []).size} NHL games`}</span></div>}{!showLineup && <StreamingGrid dates={weekDates} planFrom={planFrom} assignments={assignments} games={snapshot?.games ?? []} players={players} steps={workspace.intent.steps} timeZone={workspace.context.timeZone} />}{trial && showLineup && lineupView === "position" && <TrySwap trial={trial} ask={previewAsk} slot={previewSlot} focusBox={!desktop} onNext={setPreviewNext} objective={result!.selected.objective} check={checkPlan} dates={weekDates} nameOf={nameOf} timeZone={workspace.context.timeZone} pointsLeague={rules.scoring.mode !== "categories"} partialText={partialText}
        limitAt={instant => addPeriodAt(instant)?.limit ?? null} claims={id => players.find(player => player.id === id)?.availability === "waivers"} chosen={workspace.intent.steps.filter(step => step.type === "add").length} unavailable={swapUnavailable} onUse={() => selectSwap(trial.steps)} onStop={stopTrial} grid={plan => planWeek(plan, true)} plain={plainWeek} />}{!trial && showLineup && lineupView === "position" && plainWeek}{showLineup && lineupView === "player" && focusedDate && <CompactSchedule admittedSnapshot={displaySnapshot} key={contextKey} snapshot={snapshot} roster={roster} rules={rules} players={players} assignments={assignments} intent={planIntent} dates={plannableDates} date={focusedDate} today={today} ready={Boolean(result)} selectDate={focusDate} selectPlayer={selectPlayer} benchOpen={benchOpen} onBenchChange={setBenchOpen} contributions={contributions} planFrom={planFrom} />}</>}<section id="rso-plan-details" className={styles.planView} hidden={!planTab} aria-label="Plan details"><StreamingItinerary askStarts={askStarts} noAddLimit={noAddLimit} title="Suggested plan" collapsible={false} timeZone={workspace.context.timeZone} chosen={workspace.intent.steps} pointsLeague={rules.scoring.mode !== "categories"}
        emptyStatus={inlineStatus && <section aria-label="Chosen moves"><InfoTooltip text="Not saved yet" label={`Not saved yet. ${notSaved}`}>{notSaved}</InfoTooltip></section>}
        addPeriodAt={addPeriodAt} grid={plan => planWeek(plan)} partialText={partialText} suggestedAsked={suggestedAsked} goalieRuleConfirmed={Boolean(workspace.managerRuleOverrides?.confirmedRuleNotes?.some(note => /^Yahoo does not report these league rules;.*(goalie minimum counting|how the goalie minimum counts)/.test(note)))} check={checkPlan} dropFacts={id => dropFactsFor(id).detail} onReviewRules={() => reachInput("roster", "#rso-acquisition-rules")} plan={result?.streaming} dates={weekDates} from={planStart} through={rangeEnd} today={today} nameOf={nameOf} teamOf={(id) => players.find((player) => player.id === id)?.teamAbbreviation ?? null} selectDisabled={selectionUnavailable()} confirm={acquisitionQuestions} onSelect={(steps) => { if (!guardPlanSelection()) return; editIntent((intent) => choosePlan(intent, steps, rosterIdList, droppable)); setActionFeedback({ key: accountKey, userId: user?.id, intentRevision: workspace.intent.revision + 1, text: "Streaming plan selected. Confirm roster changes with your provider." }); }} /><div className={styles.itineraryLegs}><h3>Chosen plan</h3><p aria-label="Planned adds">Planned adds: {workspace.intent.steps.filter((step) => step.type === "add").length} · {acquisitionDetail(rules, snapshot?.acquisitionEvidence)}</p>{workspace.intent.steps.length > 0 && <p className={styles.limitation}>{nextSelectedStep && <><strong>Next selected action: {nextSelectedStep.type.toUpperCase()} {nameOf(nextSelectedStep.playerId)}</strong> · {actionTime(nextSelectedStep.at, workspace.context.timeZone)}. </>}{nextSelectedReview}</p>}{workspace.intent.steps.length ? workspace.intent.steps.map((step) => <SelectedStep key={step.id} step={step} viewDetails={() => viewStepDetail(step)} name={nameOf(step.playerId)} dropName={step.dropPlayerId ? nameOf(step.dropPlayerId) : null} prerequisites={step.dependsOn.map(id => { const prior = workspace.intent.steps.find(item => item.id === id); return prior ? `${prior.type.toUpperCase()} ${nameOf(prior.playerId)}` : "Unresolved prerequisite"; })} timeZone={workspace.context.timeZone} rules={rules} readOnly={readOnlySaved} continuation={(() => { const left = result?.noClaimContinuations?.find((row) => row.claimStepId === step.id); return left && activeGamesText(left.evaluation); })()} update={(patch) => editIntent((intent) => ({ ...intent, steps: intent.steps.map((item) => item.id === step.id ? { ...item, ...patch } : item) }))} remove={() => { if (readOnlySaved || !workspace.intent.steps.some(item => item.id === step.id)) return; editIntent((intent) => ({ ...intent, steps: intent.steps.filter((item) => item.id !== step.id) })); setActionFeedback({ key: accountKey, userId: user?.id, intentRevision: workspace.intent.revision + 1, removedStepId: step.id, text: "Step removed." }); }} setNotice={setNotice} />) : <p>{pastWeek ? weekSays ?? "No moves are on this page for these dates." : `No moves chosen yet. ${SUGGESTED_NOT_SAVED} Pick a swap to compare it with making no moves.`}</p>}</div>{showDiagnostics && <ForecastEvidence forecasts={result?.selected.forecastInputs} scoring={rules.scoring} nameOf={nameOf} timeZone={workspace.context.timeZone} label="Selected lineup" />}<CategoryGains baseline={result?.baseline} plan={result?.selected} scoring={rules.scoring} label="Selected plan" reviewed={actionableInputsReady} snapshot={snapshot} />{<BenchDecisions decisions={result?.selected.recommendation?.exclusions} nameOf={nameOf} date={focusedDate} />}<PlanNotes notes={result?.selected.limitations.filter(limit => /conditional ability|baseline estimates/i.test(limit)) ?? []} className={styles.limitation} />{showDiagnostics && result?.search.limitations.length ? <p className={styles.limitation} data-diagnostics="">{result.search.limitations.join(" ")}</p> : null}</section></div></section>
      <section {...(planHeld ? readOnlyInert : {})} className={`${styles.panel} ${styles.candidatePanel} ${tab === "matchup" ? styles.desktopHidden : ""} ${tab === "candidates" ? styles.mobileActive : ""}`} aria-label="Candidates and detail"><div className={styles.panelHead}><h2 id="rso-candidate-heading" tabIndex={-1}>Best Fit Available</h2>{phone && <div ref={setCandidateHeadSlot} className={styles.candidateHeadSlot} />}</div><div className={styles.panelBody}><p className={styles.limitation} aria-label="Alternatives context">Selected day: {focusedDate ? dateLabel(focusedDate) : "none"}{selectedPlayer && <> · Player: {nameOf(selectedPlayer)}</>}{selectedDetailStep && <> · Step: {selectedDetailStep.type.toUpperCase()} {nameOf(selectedDetailStep.playerId)} · effective {actionTime(selectedDetailStep.effectiveAt, workspace.context.timeZone)}</>}. {stepDateUnavailable && <>{stepDateUnavailable} </>}Alternatives still cover the whole plan.</p>{swapUnavailable && <div className={styles.swapCue} role="note"><span id="rso-swap-reason">{swapUnavailable}</span></div>}{selectedPlayer && <div id="rso-player-detail" className={styles.detail} role="region" aria-label={`Player details for ${nameOf(selectedPlayer)}`} data-player-id={selectedPlayer} tabIndex={-1}
        onKeyDown={(event) => { if (event.key !== "Escape" || event.defaultPrevented) return; event.preventDefault(); event.stopPropagation(); closePlayerDetail(); }}><div className={styles.detailHead}><span className={styles.detailLabel}>Player details</span><button type="button" className={styles.detailClose} aria-label="Close player details" title="Close" onClick={closePlayerDetail}><span aria-hidden="true">×</span></button></div><strong>{nameOf(selectedPlayer)}</strong><span>{players.find((player) => player.id === selectedPlayer)?.availability.replaceAll("_", " ") ?? "Unknown"}</span><div ref={setDetailMetricsSlot} className={styles.detailMetricsSlot} /><label className={styles.check}><input type="checkbox" checked={workspace.intent.excludedPlayerIds.includes(selectedPlayer)} disabled={readOnlySaved} title={pastWeek ? readOnlyText : readOnlySaved ? "Saved inputs are read-only. Continue manually to change exclusions." : undefined} onChange={(event) => { const excluded = event.currentTarget.checked; editIntent((intent) => ({ ...intent, excludedPlayerIds: excluded ? [...intent.excludedPlayerIds.filter(id => id !== selectedPlayer), selectedPlayer] : intent.excludedPlayerIds.filter(id => id !== selectedPlayer) })); }} />Exclude from suggestions</label>{workspace.intent.excludedPlayerIds.includes(selectedPlayer) && <span>Excluded from suggestions</span>}<span>{ownershipLabel(players.find((player) => player.id === selectedPlayer))}</span>{players.find((player) => player.id === selectedPlayer)?.form && <span className={styles.detailNote}>{players.find((player) => player.id === selectedPlayer)!.form!.label} · {players.find((player) => player.id === selectedPlayer)!.form!.points} points / {players.find((player) => player.id === selectedPlayer)!.form!.games} games · forecast inclusion unknown</span>}{opponentDemandHint(snapshot, players.find((player) => player.id === selectedPlayer)) && <span className={styles.detailNote}>{opponentDemandHint(snapshot, players.find((player) => player.id === selectedPlayer))}</span>}{selectedManualCandidate && <ManualPlayerInputs key={`${user?.id ?? "guest"}:${accountKey}:${selectedManualCandidate.id}`} player={selectedManualCandidate} edit={edit} />}</div>}<CandidateBrowser categoryFocus={categoryFocus} onCategoryFocus={setFocusKey} categoryRequests={categoryRequests} categoryAsks={categoryAsks} onCompared={setCompared} toolbarSlot={phone ? candidateHeadSlot : null} filtersInSight={desktop} showCount={<label>Show<select disabled={readOnlySaved} value={workspace.intent.alternativeCount} onChange={(event) => editIntent((intent) => ({ ...intent, alternativeCount: Number(event.target.value) as PlanIntent["alternativeCount"] }))}><option value="5">5</option><option value="10">10</option><option value="20">20</option></select></label>} detailSlot={detailMetricsSlot} selectedId={selectedPlayer} readOnly={readOnlySaved} emptyRoster={roster.length === 0} preferredSort={result?.selected.objective === "agp" ? "schedule" : "points"} searchQuery={candidateSearch} changeSearch={setCandidateSearch} calendar={calendar} key={`${user?.id ?? "guest"}:${accountKey}`} players={players} rosterIds={rosterIds} alternativeCount={workspace.intent.alternativeCount} onAlternativeCount={(count) => editIntent((intent) => ({ ...intent, alternativeCount: count }))} projections={playerProjections} projectionsLoaded={Boolean(displaySnapshot?.forecasts.length)} snapshot={planningSnapshot} scheduleGames={slateRead?.key === slateKey ? slateRead.games : data?.games} injuredWeekOf={injuredWeekOf} executionOptions={executionOptions} intent={planIntent} weekOver={weekOver} askStarts={askStarts} fits={result?.scheduleFits} manual={workspace.context.provider === "manual"} select={selectPlayer} add={chooseCandidate} canSelectPlan={!swapUnavailable} planningExpired={!!expiredPlanningNotice} selectPlanReasonId={swapUnavailable ? "rso-swap-reason" : undefined} selectPlan={selectSwap} tryPlan={result ? trySwap : undefined} triedSteps={trial?.steps} chosenSteps={workspace.intent.steps} markAvailable={player => edit(current => ({ ...current, manualPlayers: [...current.manualPlayers.filter(row => row.id !== player.id), { ...player, availability: "manager_available" }] }))} /><details className={styles.settings}><summary>Plan alternatives ({result?.alternatives.length ?? 0})</summary>{result?.alternatives.slice(0, workspace.intent.alternativeCount).map((alternative, index) => { const first = alternative.steps[0]; const planUnavailable = readOnlySaved ? readOnlyText : !first ? "No moves in this plan." : selectionUnavailable(alternative.steps.some(step => step.type === "add")) ? selectionUnavailable(alternative.steps.some(step => step.type === "add")) : !alternative.legal ? `This plan breaks a league rule.${showDiagnostics ? ` ${alternative.limitations.join(" ")}` : ""}` : !alternative.budgetVerified ? "Adds left are unknown. Set them in League rules to use this plan." : null;
            // Plain plan facts (TJ 2026-12-06); gross and displaced game counts stay for development only.
            const netActive = netStarts(alternative, result?.baseline ?? { activeGames: 0 }), addCount = alternative.steps.filter((step) => step.type === "add").length;
            const relatedDate = focusedDate && alternative.steps.some(step => planningDay(step.effectiveAt) === focusedDate);
            const relatedPlayer = selectedPlayer && alternative.steps.some(step => step.playerId === selectedPlayer || step.dropPlayerId === selectedPlayer);
            const pointsDelta = result ? comparablePointsDelta(alternative, result.baseline) : null, pointsPart = result && rules.scoring.mode === "points" && pointsDelta !== null ? partialNet(alternative, result.baseline) : null, leftOut = partialText(pointsPart, netActive.unknownPlayerIds); return <div className={styles.alternative} key={index}><div><strong>{first ? alternative.steps.map((step) => `${step.type.toUpperCase()} ${nameOf(step.playerId)}${step.dropPlayerId ? ` · DROP ${nameOf(step.dropPlayerId)}` : ""}`).join(" → ") : "No moves"}</strong>{(relatedDate || relatedPlayer) && <small>{relatedDate ? "Move effective on selected day" : ""}{relatedDate && relatedPlayer ? " · " : ""}{relatedPlayer ? "Includes selected player" : ""}</small>}<small>{alternative.objective === "agp" ? "Most starts" : rules.scoring.mode === "categories" ? "Category outcomes" : "Best projected points"} · {countsUnknown ? "active games unknown" : <>{startsNet(netActive.value, goalieNet(netActive), "long")}</>} · {addCount} add{addCount === 1 ? "" : "s"}{showDiagnostics && (countsUnknown ? " · Gross games unknown · displaced unknown" : ` · Gross games ${grossAcquisitionGames(alternative.steps, snapshot)} · displaced ${result?.baseline.assignments.filter((assignment) => !alternative.assignments.some((next) => next.date === assignment.date && next.playerId === assignment.playerId && next.gameId === assignment.gameId)).length ?? 0}`)}</small><small>{rules.scoring.mode === "points" && <>{pointsDelta != null ? `${pointsDelta > 0 ? "+" : ""}${number(pointsDelta)} projected points${result && gainIsConditional(alternative, result.baseline) ? ` ${IF_MINIMUM_REACHED}` : ""}` : "Points unknown"}{pointsPart && partialText(pointsPart) && " (partial)"} · </>}{actionableInputsReady && alternative.legal && alternative.budgetVerified ? "Fits your league rules" : "Check league rules first"}</small>{leftOut && <small>{leftOut}.</small>}{unknownDropDetail(alternative, result?.baseline, nameOf) && <small>{unknownDropDetail(alternative, result?.baseline, nameOf)}</small>}{alternative.recommendation?.mode === "schedule_capacity" && !alternative.recommendation.eligible && alternative.steps.some(step => step.dropPlayerId || step.type === "drop") && <small>Games only: this swap&apos;s points aren&apos;t known, so more games may not mean a better roster.</small>}<CategoryGains baseline={result?.baseline} plan={alternative} scoring={rules.scoring} label={`Alternative ${index + 1}`} reviewed={actionableInputsReady} snapshot={snapshot} />{planUnavailable && <small id={`rso-plan-reason-${index}`}>{planUnavailable}</small>}</div><button disabled={Boolean(planUnavailable)} aria-describedby={planUnavailable ? `rso-plan-reason-${index}` : "rso-action-status"} onClick={() => { if (!guardPlanSelection()) return; editIntent((intent) => choosePlan(intent, alternative.steps, rosterIdList, droppable)); setActionFeedback({ key: accountKey, userId: user?.id, intentRevision: workspace.intent.revision + 1, text: `Alternative ${index + 1} selected. Confirm roster changes with your provider.` }); }}>Select plan</button></div>; })}</details></div></section>
      <section className={`${styles.panel} ${styles.matchupPanel} ${tab === "matchup" ? `${styles.desktopMatchup} ${styles.mobileActive}` : ""}`} aria-label="Matchup"><div className={styles.panelHead}><h2 id="rso-matchup-heading" tabIndex={-1}>Matchup</h2><span>{rules.scoring.mode}</span></div><div className={styles.panelBody}>{!categoryGuides.length && <p>{snapshot?.opponent ? "Opponent totals added. Category and goalie results are below." : "Add your opponent's totals under Matchup totals to compare the matchup. Schedule planning still works."}</p>}<div className={styles.compare}><strong>No moves</strong><span>{activeGamesText(result?.baseline)}{rules.scoring.mode === "points" && ` · ${number(result?.baseline.projectedValue)} projected`}</span><strong>Selected plan</strong><span>{activeGamesText(result?.selected)}{rules.scoring.mode === "points" && ` · ${number(result?.selected.projectedValue)} projected`}</span></div>{rules.scoring.mode !== "categories" && result?.selected.categoryResults.map((category) => <div key={category.key} className={styles.categoryRow}><strong>{category.key}</strong><span>{number(category.own)} vs {number(category.opponent)}</span><span>{{ win: "winning", loss: "losing", tie: "tied", unknown: "not known" }[category.result]}</span></div>)}<CategoryGuide guides={categoryGuides} plan={result?.selected.steps.length ? result.selected : undefined} provider={workspace.context.provider} focus={categoryFocus?.key ?? null} onFocus={focusCategory} nameOf={nameOf} /><div className={styles.sensitivity}><h3>If projections are off</h3>{sensitivity?.direction !== "unavailable" && sensitivity?.scenarios.map((scenario) => <div key={scenario.id}><span>{scenarioLabel(scenario)}</span><span>No moves {number(scenario.baseline)} → with plan {number(scenario.candidate)}{scenario.difference === null ? "" : ` (${scenario.difference > 0 ? "+" : ""}${number(scenario.difference)})`}</span></div>)}{/* Rows and the "not chances" note only show with a tested plan; without one there is just the reason. */}<p>{!sensitivity ? "Can't test this yet: there's no current plan." : sensitivity.direction === "unavailable" ? categoryComparisonAvailable ? "Category trade-offs are yours to weigh." : "Can't test this yet: some projections or opponent stats are missing."
            : `${sensitivity.direction === "sensitive" ? "Which plan is better changes if projections are off." : "Same lineups, with every projection 20% lower or higher."} These are not chances to win.`}</p>{(!sensitivity || (sensitivity.direction === "unavailable" && !categoryComparisonAvailable)) && nextSetupStep && <p>{nextSetupStep.status}</p>}</div>{showDiagnostics && <ForecastEvidence forecasts={result?.baseline.forecastInputs} scoring={rules.scoring} nameOf={nameOf} timeZone={workspace.context.timeZone} label={rules.scoring.mode === "categories" ? "No-move category lineup" : "Optimized no-move plan"} />}{showDiagnostics && <ForecastEvidence forecasts={result?.selected.forecastInputs} scoring={rules.scoring} nameOf={nameOf} timeZone={workspace.context.timeZone} label="Selected lineup" />}<ForecastCoverage coverage={result?.selected.recommendation?.coverage} nameOf={nameOf} /><div {...(correctable ? {} : readOnlyInert)}><MatchupSetup workspace={workspace} edit={edit} finished={correctable} /></div><h3>Goalie starts</h3><p>Only starts already played count toward your goalie minimum.</p><GoalieEvidence snapshot={snapshot} admittedSnapshot={displaySnapshot} goalieSplit={workspace.intent.goalieSplit}
              currentEvidence={viewingSaved ? undefined : currentData?.evidence} currentForecasts={viewingSaved ? undefined : currentData?.forecasts} /><p>Counted so far: {number(result?.selected.goalie.credited)} · Confirmed upcoming: {number(result?.selected.goalie.confirmed)} · Projected: {number(result?.selected.goalie.projected)}</p>{showDiagnostics && Object.entries(snapshot?.evidence ?? {}).map(([source, evidence]) => !source.startsWith("goalieList:") && <p key={source} className={styles.evidence}>{source}: {evidence.completeness}{evidence.limitations.length ? ` · ${evidence.limitations.join(" ")}` : ""}</p>)}{showDiagnostics && result?.selected.limitations.map((limit, index) => <p key={index} className={styles.limitation}>{limit}</p>)}</div></section>
    </div>
    <footer className={styles.workspaceFooter}><details className={styles.moreTools}><summary>More tools</summary>{healthStrip}{addDropNotes.length > 0 && <details className={styles.settings}><summary>Why add/drop plans may be unavailable</summary><PlanNotes notes={addDropNotes} /></details>}
    <details className={styles.settings}><summary>Download planning data</summary>
      <p>Download the schedule, projections and settings loaded now, with their timestamps. It may include private league details. It doesn&apos;t refresh or save your plan, and it can&apos;t be restored.</p>
      <button disabled={!snapshot} onClick={() => {
        if (!snapshot) return;
        const payload = { version: "rso-planning-evidence-v1", exportedAt: new Date().toISOString(),
          snapshot, providerSnapshot: connectedInput, providerCapabilities: capabilities,
          managerInputs: { rules: workspace.managerRuleOverrides ?? {}, realized: workspace.realized, opponent: workspace.opponent },
          intent: workspace.intent, readerCheckedAt: lastUpdated };
        try {
          const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
          const link = document.createElement("a"); link.href = url; link.download = "rso-planning-evidence.json";
          try { link.click(); } finally { URL.revokeObjectURL(url); }
          setNotice("Download started. Check that the file saved.");
        } catch { setNotice("Couldn't download the data. Your plan wasn't changed."); }
      }}>Download data</button>
    </details>
    {(access?.grantingSources?.includes("owner_testing") || preservation.phase !== "idle") && <details className={styles.settings} open={preservation.phase !== "idle"}><summary>Owner plan preservation</summary>
      <p role={preservation.phase === "invalid" ? "alert" : "status"}>{preservation.text || "Preserve this exact working context before a separately approved test."}</p>
      <button disabled={!hydrated || preservation.phase !== "idle"} onClick={() => void preparePreservation()}>Prepare plan backup</button>
      <button disabled={!preservationRef.current.backup || preservationRef.current.backup.principalId !== user?.id} onClick={downloadPreservation}>Download complete backup</button>
      <label><input type="checkbox" checked={otherWritersExcluded} onChange={event => setOtherWritersExcluded(event.target.checked)} /> Backup saved and other writers independently excluded</label>
      <button disabled={preservation.phase !== "held" || !preservationRef.current.exported || !otherWritersExcluded || !preservationRef.current.backup?.remote.row || preservationRef.current.restored} onClick={() => void startProtectedPlanning()}>Use backup for approved test</button>
      <button disabled={!preservationRef.current.backup || ["preparing", "restoring"].includes(preservation.phase)} onClick={() => void restorePreservation()}>Restore original plan and Undo</button>
      <label>Restore downloaded backup<input type="file" accept="application/json" onChange={event => { const file = event.target.files?.[0]; if (file) void file.text().then(text => restorePreservation(JSON.parse(text) as WorkspacePreservation)).catch(preservationFailure); event.target.value = ""; }} /></label>
      <button disabled={!preservationRef.current.restored || preservation.phase !== "held"} onClick={() => void releasePreservation()}>Resume normal planning</button>
      <p>This lock coordinates updated RSO writers. Older tabs need independent exclusion. Backups are bound to the running server receipt; a server restart holds recovery for review. Account saves remain blocked when the original remote record was absent.</p>
    </details>}
    </details></footer>
    </div>
  </div>;
}
/** Refresh feedback in plain words (TJ 2026-12-08); "partly" sends the fan to League checks for what's missing. */
function refreshText(provider: string, complete: boolean, unchanged: boolean): string {
  return !complete ? `Updated from ${provider}, but some league details are still missing. See League checks.`
    : unchanged ? `${provider} has no changes. Your selected moves are kept.` : `Updated from ${provider}. Your selected moves are kept.`;
}
/** Decisions 49, 50, 67: a plan that drops a player whose value is unknown is incomplete and needs review; it is never
 * auto-recommended, never ranked above complete plans and its net is withheld (the evaluator's comparison is null). */
function unknownDropDetail(plan: PlanEvaluation | undefined, baseline: PlanEvaluation | undefined, nameOf: (id: string) => string): string | null {
  const unknown = new Set(baseline?.valueUnknownPlayerIds ?? []);
  const dropped = [...new Set((plan?.steps ?? []).flatMap(step => step.type === "drop" ? [step.playerId] : step.dropPlayerId ? [step.dropPlayerId] : []))]
    .filter(id => unknown.has(id));
  // Plain detail (TJ 2026-12-06): the plan drops someone with no projection, so it shows no gain and is never recommended.
  return dropped.length ? `No projection for dropped ${dropped.map(nameOf).join(", ")}` : null;
}
/** Decisions 3 and 47: a lineup with unknown players shows its known part, marked incomplete with the unknown count. */
/** Whether any active game is in the known points: its forecast is there and it isn't one of the unpriced starts. */
function anyonePriced(plan: PlanEvaluation): boolean {
  const unpriced = new Set(plan.knownComparison?.unknownActive);
  return (plan.forecastInputs ?? []).some(row => !unpriced.has(`${row.playerId}:${row.gameId}`));
}
/** The plan's projected points. Without a full projection, a known subtotal of 0 is a real 0 when someone is priced (TJ
 * #520); when nobody is (players unknown, or no roster) it reads "—", never a misleading 0 (superstyle pass 7). */
function projectedTotal(plan: PlanEvaluation | undefined): string {
  if (plan?.projectedValue != null) return number(plan.projectedValue);
  const known = plan?.knownComparison;
  return known && (known.knownValue !== 0 || anyonePriced(plan!)) ? number(known.knownValue) : "—";
}
/** The goal comparison's points: the full total, the known part marked partial, or a dash when nothing is known (TJ #331). */
function comparisonPoints(plan: PlanEvaluation, without: string | null) {
  const total = projectedTotal(plan);
  return <>{total} pts{total !== "—" && incompleteTotalDetail(plan, without) && <small className={styles.comparisonPartial}> partial</small>}</>;
}
/** `without` names a scored stat nothing projects; it applies to every total. */
function incompleteTotalDetail(plan: PlanEvaluation | undefined, without: string | null = null): string | null {
  const known = plan?.projectedValue == null ? plan?.knownComparison : null;
  if (!known || !known.unknownPlayerIds.length) return plan?.projectedValue != null && without ? `Partial: ${without}` : null;
  const count = known.unknownPlayerIds.length;
  return known.knownValue === 0 && !anyonePriced(plan!) ? `No projection for ${count} player${count === 1 ? "" : "s"}`
    : `Partial: ${count} player${count === 1 ? " has" : "s have"} no projection${without ? `; ${without}` : ""}`;
}
/** Category leagues: count won, lost, tied and unknown categories; never a blended score (no fixed category blend). */
function categoryTally(results: PlanEvaluation["categoryResults"], opponent: PlanningSnapshot["opponent"] | undefined) {
  const count = (kind: PlanEvaluation["categoryResults"][number]["result"]) => results.filter(row => row.result === kind).length;
  const unknown = count("unknown");
  if (!results.length || unknown === results.length) {
    const remaining = opponent?.remaining;
    return { value: "Unknown", detail: !opponent ? "Add opponent totals under Matchup totals to compare categories."
      : !remaining || !Object.keys(remaining).length || Object.values(remaining).some(value => value === null)
        ? "Opponent's rest-of-week totals are missing; enter 0 where nothing is left."
        : "Projections don't yet cover these categories." };
  }
  return { value: [`${count("win")} W`, `${count("loss")} L`, `${count("tie")} T`, ...(unknown ? [`${unknown} unknown`] : [])].join(" · "),
    detail: "Categories projected won · lost · tied (a count, not a score)" };
}
/** "N. Kucherov": the stream table's compact name, telling same-surname players apart (TJ 2026-11-23). */
function initialSurname(name: string) { const surname = lastName(name), first = name.trim().split(/\s+/)[0]; return surname === name.trim() || !first ? surname : `${first[0]}. ${surname}`; }
/** Week view switch label (TJ 2026-11-23): the full words are the accessible name; desktop shows a short word, phones an icon
 * over a tiny word. */
const VIEW_ICONS = {
  position: <><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></>,
  player: <><circle cx="8" cy="5" r="3" /><path d="M2.5 14.5c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5" /></>,
  streaming: <><path d="M2 5h10l-2.5-2.5M14 11H4l2.5 2.5" /></>,
  details: <><path d="M3 4h10M3 8h10M3 12h7" /></>,
};
function ViewLabel({ icon, full, short, tiny }: { icon: keyof typeof VIEW_ICONS; full: string; short: string; tiny: string }) {
  return <><span className={styles.headLong}>{full}</span><span className={styles.headShort} aria-hidden="true">{short}</span>
    <span className={styles.viewTiny} aria-hidden="true"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{VIEW_ICONS[icon]}</svg>{tiny}</span></>;
}
function Metric({ label, value, detail, extra }: { label: ReactNode; value: string; detail: string; /** Shown beside the value where the detail is hidden. */ extra?: string }) { return <article><div className={styles.metricLabel}><span>{label}</span></div><strong title={value}>{value}{extra && <span className={styles.metricExtra} aria-hidden="true"> {extra}</span>}</strong><small title={detail}>{detail}</small></article>; }
function SelectedStep({ step, name, dropName, prerequisites, timeZone, rules, readOnly, continuation, update, remove, setNotice, viewDetails }: { step: PlanStep; name: string; dropName: string | null; prerequisites: string[]; timeZone: string; rules: LeagueRules; readOnly: boolean; continuation?: string; viewDetails: () => void; update: (patch: Partial<PlanStep>) => void; remove: () => void; setNotice: (message: string) => void }) {
  const changeTime = (key: "at" | "effectiveAt", value: string) => { const instant = instantFromLeagueTime(value, timeZone); if (instant) update({ [key]: instant }); else setNotice("Enter a valid time in the league time zone."); };
  return <div className={styles.selectedStep}><strong>{step.type.toUpperCase()} {name}</strong><button type="button" onClick={viewDetails} aria-label={"View details for " + step.type.toUpperCase() + " " + name}>View details</button><span>{actionTime(step.at, timeZone)} · effective {actionTime(step.effectiveAt, timeZone)} · {periodName(step.at, rules)} · {step.conditional ? "Conditional" : "Selected, not executed"}</span>{step.type === "add" && <small>Adds used: {rules.acquisitionCost ?? "unknown"} · Drop: {dropName ?? "none selected"}</small>}{prerequisites.length > 0 && <small>Requires: {prerequisites.join(" → ")}</small>}<div className={styles.stepControls}><label>Action (league time)<input type="datetime-local" disabled={readOnly} value={leagueDateTime(step.at, timeZone)} onChange={(event) => changeTime("at", event.target.value)} /></label><label>Effective<input type="datetime-local" disabled={readOnly} value={leagueDateTime(step.effectiveAt, timeZone)} onChange={(event) => changeTime("effectiveAt", event.target.value)} /></label>{step.conditional && rules.waivers?.mode === "budget" && <label>Waiver spend (manager input)<input type="number" min="0" disabled={readOnly} value={step.waiverSpend ?? ""} onChange={(event) => update({ waiverSpend: event.target.value === "" ? null : Number(event.target.value) })} /></label>}<button disabled={readOnly} onClick={remove}>Remove</button></div>{continuation !== undefined && <small>If claim fails: {continuation}; prior legal steps remain.</small>}</div>;
}

function StreamingGrid({ dates, assignments, games, players, steps, timeZone, planFrom }: { dates: string[]; assignments: PlanningAssignment[]; games: PlanningGame[]; players: PlanningPlayer[]; steps: PlanStep[]; timeZone: string; planFrom?: PlanFrom }) {
  const slots = [...new Set(assignments.map((assignment) => assignment.slotId))].sort();
  const orderedSteps = [...steps].sort((a, b) => Date.parse(a.effectiveAt) - Date.parse(b.effectiveAt));
  const greyed = (date: string) => Boolean(planFrom && (date < planFrom.from || date > planFrom.max));
  // Fixed columns put each slider stop over its day; greyed days (left of it, or past the range) show no plan.
  const slider = planFrom && <tr className={styles.planFromRow}><th scope="col"><span className={styles.scheduleSrOnly}>Plan from</span></th><td colSpan={dates.length}><PlanFromSlider days={dates} {...planFrom} /></td></tr>;
  const columns = planFrom && <colgroup><col className={styles.planFromSlotColumn} />{dates.map(date => <col key={date} />)}</colgroup>;
  if (!slots.length) return <>{planFrom && <div className={styles.streamingGrid}><table className={`${styles.planFromTable} ${styles.planFromOnly}`}>{columns}<thead>{slider}</thead></table></div>}<p className={styles.limitation}>No lineup spots filled yet. Check your roster spots, the schedule and your league rules.</p></>;
  return <div className={styles.streamingGrid}><table className={planFrom ? styles.planFromTable : undefined}>{columns}<thead>{slider}<tr><th scope="col">Stream slot</th>{dates.map((date) => <th scope="col" key={date} className={greyed(date) ? styles.greyedDay : undefined}>{dateLabel(date)}</th>)}</tr></thead><tbody>{slots.map((slot) => <tr key={slot}><th scope="row">{slot}</th>{dates.map((date) => {
    if (greyed(date)) return <td key={date} className={styles.greyedDay} aria-label={`${dateLabel(date)}: ${date < planFrom!.from ? "before the plan start" : "after the planning range"}`}>—</td>;
    const assignment = assignments.find((row) => row.slotId === slot && row.date === date);
    if (!assignment) {
      const prior = assignments.filter((row) => row.slotId === slot && row.date < date).sort((a, b) => b.date.localeCompare(a.date))[0];
      let heldId: string | null = prior?.playerId ?? null;
      let conditional = false;
      for (const step of orderedSteps) {
        const effectiveDate = planningDay(step.effectiveAt);
        if (!prior || effectiveDate <= prior.date || effectiveDate > date) continue;
        if (step.type === "drop" && step.playerId === heldId) heldId = null;
        if (step.type === "add" && step.dropPlayerId === heldId) { heldId = step.playerId; conditional = step.conditional; }
      }
      const held = players.find((player) => player.id === heldId);
      return <td key={date} className={styles.emptyStream}>{held ? <><strong title={held.name}>{initialSurname(held.name)}</strong><small title={`${conditional ? "Conditional hold" : "Planned hold"} · no active game`}>{conditional ? "Conditional" : "Held"} · no game</small></> : "Open / bench"}</td>;
    }
    const player = players.find((row) => row.id === assignment.playerId);
    const game = games.find((row) => row.id === assignment.gameId && row.teamAbbreviation === player?.teamAbbreviation);
    const move = steps.find((step) => step.type === "add" && step.playerId === assignment.playerId && planningDay(step.effectiveAt) === date);
    return <td key={date} className={styles.startCell}><strong title={player?.name}>{player ? initialSurname(player.name) : assignment.playerId}</strong><small>{move ? `${move.conditional ? "Conditional add" : "Add"} · ` : "Hold · "}{game ? `${game.home ? "vs" : "@"}${game.opponent}` : "game"}</small></td>;
  })}</tr>)}</tbody></table></div>;
}

type EditWorkspace = (change: (workspace: PlanningWorkspace) => PlanningWorkspace) => void;
function ManualPlayerInputs({ player, edit }: { player: PlanningPlayer; edit: EditWorkspace }) {
  const update = (patch: Partial<PlanningPlayer>) => edit((current) => ({ ...current, manualPlayers: [...current.manualPlayers.filter((row) => row.id !== player.id), { ...player, ...patch }] }));
  return <details className={styles.playerEvidence}><summary>Edit player details</summary><label>Can be dropped<select value={player.canDrop === null ? "unknown" : player.canDrop ? "yes" : "no"} onChange={(event) => update({ canDrop: event.target.value === "unknown" ? null : event.target.value === "yes" })}><option value="unknown">Unknown</option><option value="yes">Yes</option><option value="no">No</option></select></label><label>Team<input value={player.teamAbbreviation ?? ""} onChange={(event) => update({ teamAbbreviation: event.target.value.trim().toUpperCase() || null, nhlTeamId: undefined, rosterRevision: undefined, eligibilityVerified: false })} /></label><label>Eligible positions<input defaultValue={player.eligiblePositions.join(", ")} onBlur={(event) => update({ eligiblePositions: event.target.value.split(",").map((value) => value.trim().toUpperCase()).filter(Boolean), eligibilityVerified: true })} /></label><label><input type="checkbox" checked={player.eligibilityVerified === true} onChange={event => update({ eligibilityVerified: event.target.checked })} />Positions match my league</label><div className={styles.reserveChoices}>Reserve eligibility{(["IR", "IR+", "NA"] as const).map((position) => <label key={position}><input type="checkbox" checked={player.reserveEligibility.includes(position)} onChange={(event) => update({ reserveEligibility: event.target.checked ? [...player.reserveEligibility, position] : player.reserveEligibility.filter((item) => item !== position) })} />{position}</label>)}</div></details>;
}
function ManualLocks({ workspace, players, edit }: { workspace: PlanningWorkspace; players: PlanningPlayer[]; edit: EditWorkspace }) {
  const locks = workspace.lockedAssignments ?? [];
  const slots = expandActiveSlots(workspace.rules.rosterSlots).activeSlots;
  const update = (index: number, patch: Partial<LockedAssignment>) => edit((current) => ({ ...current, lockedAssignments: (current.lockedAssignments ?? []).map((row, i) => i === index ? { ...row, ...patch } : row) }));
  return <section className={styles.setupSection} aria-labelledby="rso-locked-spots-title"><h3 id="rso-locked-spots-title">Locked lineup spots</h3><p>Add spots your league has already locked. Choose Bench when a player can&apos;t start that day.</p>{locks.map((lock, index) => <div className={styles.ruleRow} key={index}><label>Date<input type="date" value={lock.date} onChange={(event) => update(index, { date: event.target.value })} /></label><label>Player<select value={lock.playerId} onChange={(event) => update(index, { playerId: event.target.value })}>{workspace.roster.map((entry) => <option key={entry.playerId} value={entry.playerId}>{players.find((player) => player.id === entry.playerId)?.name ?? entry.playerId}</option>)}</select></label><label>Locked slot<select value={lock.slotId ?? "bench"} onChange={(event) => update(index, { slotId: event.target.value === "bench" ? null : event.target.value })}><option value="bench">Bench</option>{slots.map((slot) => <option key={slot.id} value={slot.id}>{slot.id}</option>)}</select></label><button aria-label={`Remove lock ${index + 1}`} onClick={() => edit((current) => ({ ...current, lockedAssignments: (current.lockedAssignments ?? []).filter((_, i) => i !== index) }))}>×</button></div>)}<button disabled={!workspace.roster.length} aria-describedby={!workspace.roster.length ? "rso-lock-reason" : undefined} onClick={() => edit((current) => ({ ...current, lockedAssignments: [...(current.lockedAssignments ?? []), { date: current.context.startDate, playerId: current.roster[0].playerId, slotId: null }] }))}>Add confirmed lock</button>{!workspace.roster.length && <small id="rso-lock-reason">Add a roster player before entering a confirmed lock.</small>}</section>;
}
function StatEditor({ label, stats, update }: { label: string; stats: Record<string, number | null>; update: (stats: Record<string, number | null>) => void }) {
  return <div className={styles.statEditor}><h4>{label}</h4>{Object.entries(stats).map(([key, value]) => <div className={styles.ruleRow} key={key}><label>Statistic<input aria-label={`${label} statistic ${key}`} defaultValue={key} onBlur={(event) => { const renamed = event.target.value.trim(); if (!renamed || renamed === key) return; const next = { ...stats }; delete next[key]; next[renamed] = value; update(next); }} /></label><label>Total<input aria-label={`${label} ${key} total`} type="number" value={value ?? ""} onChange={(event) => update({ ...stats, [key]: event.target.value === "" ? null : Number(event.target.value) })} /></label><button aria-label={`Remove ${label} ${key}`} onClick={() => { const next = { ...stats }; delete next[key]; update(next); }}>×</button></div>)}<button onClick={() => { let key = "STAT"; let i = 2; while (key in stats) key = `STAT${i++}`; update({ ...stats, [key]: 0 }); }}>Add statistic</button></div>;
}
function MatchupSetup({ workspace, edit, finished = false }: { workspace: PlanningWorkspace; edit: EditWorkspace; /** Only the final score can be corrected. */ finished?: boolean }) {
  const opponent = workspace.opponent;
  return <details className={styles.settings}><summary>Matchup totals</summary><p>For ratio stats, enter the parts, such as saves and shots against. Totals so far stay separate from projections.</p><StatEditor label="Your totals so far" stats={workspace.realized} update={(realized) => edit((current) => ({ ...current, realized }))} />{!opponent ? <button onClick={() => edit((current) => ({ ...current, opponent: { roster: [], realized: {}, remaining: {} } }))}>Add opponent totals</button> : <><StatEditor label="Opponent totals so far" stats={opponent.realized} update={(realized) => edit((current) => ({ ...current, opponent: { ...current.opponent!, realized } }))} />{!finished && <><StatEditor label="Opponent rest of week" stats={opponent.remaining ?? {}} update={(remaining) => edit((current) => ({ ...current, opponent: { ...current.opponent!, remaining } }))} />
    <p id="rso-opponent-remaining-hint">Enter every opponent remaining total, using 0 when nothing remains. A missing remaining total leaves that category unknown.</p>
    <button aria-describedby="rso-opponent-remaining-hint" onClick={() => edit((current) => {
      const opponentNow = current.opponent!;
      // Explicit zeros for every component the league or the entered totals name: no remaining games, not unknown.
      const keys = new Set([...Object.keys(opponentNow.realized), ...Object.keys(opponentNow.remaining ?? {}),
        ...current.rules.scoring.categories.flatMap(category => category.numerator ? [category.numerator, ...(category.denominator ? [category.denominator] : [])] : [category.key])]);
      return { ...current, opponent: { ...opponentNow, remaining: Object.fromEntries([...keys].map(key => [key, 0])) } };
    })}>No games remaining</button></>}</>}</details>;
}
function ForecastCoverage({ coverage, nameOf }: {
  coverage: NonNullable<NonNullable<PlanEvaluation["recommendation"]>["coverage"]> | undefined;
  nameOf: (playerId: string) => string;
}) {
  if (!coverage?.requiredCount) return null;
  return <details className={styles.settings}><summary>Forecast coverage · {coverage.assignmentEligibleCount}/{coverage.requiredCount} assignment targets</summary>
    <p>{coverage.totalsEligibleCount}/{coverage.requiredCount} totals targets · {coverage.comparisonEligibleCount}/{coverage.requiredCount} comparison targets. Counts include eligible competing bench opportunities.</p>
    {coverage.exclusions.slice(0, 100).map(row => <p key={`${row.gameId}:${row.playerId}:${row.targetKey}`}>
      {nameOf(row.playerId)} · game {row.gameId} · {row.targetKey}: {row.reasons.map(reason => reason.replaceAll("_", " ")).join(", ")}
    </p>)}
    {coverage.exclusions.length > 100 && <p>{coverage.exclusions.length - 100} more uncovered targets are omitted from this view.</p>}
  </details>;
}
export function GoalieEvidence({ snapshot, admittedSnapshot, goalieSplit = "mon_thu", currentEvidence, currentForecasts }: { snapshot: PlanningSnapshot | null;
  admittedSnapshot?: PlanningSnapshot | null; goalieSplit?: PlanIntent["goalieSplit"]; currentEvidence?: PlanningData["evidence"];
  currentForecasts?: PlanningData["forecasts"] }) {
  const resolved = admittedSnapshot?.id === snapshot?.id ? admittedSnapshot : snapshot ? capacityPlanningSnapshot(snapshot) : null;
  if (!snapshot || !resolved) return <p>Goalie starts show once the schedule loads.</p>;
  const undatedCutoff = undatedGameCutoff(snapshot.context.asOf, snapshot.context.timeZone);
  const remainingGames = [...new Map(snapshot.games.filter(game => game.status === "scheduled"
    && game.date >= snapshot.context.startDate && game.date <= snapshot.context.endDate
    && (Number.isFinite(Date.parse(game.startsAt ?? "")) ? Date.parse(game.startsAt!) > Date.parse(snapshot.context.asOf) : game.date >= undatedCutoff))
    .map(game => [`${game.id}:${game.teamAbbreviation}`, game])).values()];
  const knownOption = (player: PlanningPlayer) => snapshot.roster.some(entry => entry.playerId === player.id)
    || ["free_agent", "manager_available", "waivers"].includes(player.availability);
  const evidence = (games: PlanningGame[]) => {
    const teams = new Set(games.map(game => game.teamAbbreviation));
    const members = snapshot.players.filter(player => player.playerClass === "goalie" && player.teamAbbreviation !== null && teams.has(player.teamAbbreviation));
    const goalies = members.filter(knownOption);
    const unknown = new Set(members.filter(player => !knownOption(player) && player.availability === "unknown").map(player => player.id)).size;
    const forecasts = resolved.forecasts.filter(forecast => goalies.some(goalie => goalie.id === forecast.playerId)
      && games.some(game => game.id === forecast.gameId));
    const forGame = (game: PlanningGame) => forecasts.filter(forecast => forecast.gameId === game.id
      && goalies.some(goalie => goalie.id === forecast.playerId && goalie.teamAbbreviation === game.teamAbbreviation));
    const startEvidence = (game: PlanningGame) => forGame(game).filter(forecast => startChance(forecast) !== null);
    const known = games.filter(game => startEvidence(game).length > 0);
    const partial = known.filter(game => goalies.some(goalie => goalie.teamAbbreviation === game.teamAbbreviation
      && !startEvidence(game).some(forecast => forecast.playerId === goalie.id))).length;
    const projected = known.reduce((total, game) => total + startEvidence(game).reduce((sum, forecast) => sum + startChance(forecast)!, 0), 0);
    const conflict = resolved.forecastInputExclusions?.some(row => games.some(game => game.id === row.gameId)
      && row.reasons.includes("unsupported_conditioning") && goalies.some(goalie => goalie.id === row.playerId));
    const unknownTimes = games.filter(game => !Number.isFinite(Date.parse(game.startsAt ?? ""))).length;
    const options = new Set(goalies.map(goalie => goalie.id)).size;
    // Plain summary for fans (TJ 2026-12-19); the full breakdown stays in development builds (superstyle rule 9).
    const confirmed = forecasts.filter(forecast => forecast.confirmedStart).length;
    const plain = `${options} goalie${options === 1 ? "" : "s"} · ${known.length ? `${goalieStartsText(projected)} left` : "start chances not known yet"} · ${confirmed ? `${confirmed} confirmed` : "none confirmed yet"}${known.length < games.length || partial > 0 || unknown > 0 ? " · some start chances not known yet" : ""}${conflict ? " · starter reports disagree, so those starts are left out" : ""}`;
    return <span>{plain}{process.env.NODE_ENV !== "production" && <span data-diagnostics=""> ({options} goalie option{options === 1 ? "" : "s"} · {forecasts.filter(forecast => forecast.confirmedStart).length} confirmed starts · {known.length ? `${number(projected)} projected${partial ? " (partial count)" : ""} in ${known.length} of ${games.length} game${games.length === 1 ? "" : "s"}` : "projected starts not known"}{partial > 0 ? ` · ${partial} game${partial === 1 ? "" : "s"} missing some goalies' start chances` : ""}{known.length < games.length ? " · other start chances not known" : ""}{unknown > 0 ? ` · ${unknown} goalie${unknown === 1 ? "" : "s"} with availability not known` : ""}{unknownTimes > 0 ? ` · ${unknownTimes} game${unknownTimes === 1 ? "" : "s"} with start time not confirmed` : ""}{conflict ? " · Starter reports conflict, so those starts are left out." : ""})</span>}</span>;
  };
  const pairs: Array<{ team: string; first: PlanningSnapshot["games"][number]; second: PlanningSnapshot["games"][number] }> = [];
  const teams = [...new Set(remainingGames.map((game) => game.teamAbbreviation))];
  for (const team of teams) {
    const games = remainingGames.filter(game => game.teamAbbreviation === team && Number.isFinite(Date.parse(game.startsAt ?? ""))).sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < games.length; i++) if ((Date.parse(`${games[i].date}T12:00:00Z`) - Date.parse(`${games[i - 1].date}T12:00:00Z`)) / 86_400_000 === 1) pairs.push({ team, first: games[i - 1], second: games[i] });
  }
  return <div className={styles.b2bList}>
    <p>Counts include your goalies and ones you can add. Waiver pickups still have to clear.</p>
    {remainingGames.map(game => {
      const key = `goalieList:${game.id}:${game.teamAbbreviation}`;
      const notice = currentEvidence?.[key]?.limitations[0];
      // The current issue must still have a usable start in the displayed team window.
      if (!notice || !resolved.forecasts.some(row => row.gameId === game.id && startChance(row) !== null
        && Date.parse(row.expiresAt ?? "") > Date.parse(snapshot.context.asOf)
        && snapshot.players.some(player => player.id === row.playerId && player.playerClass === "goalie"
          && player.teamAbbreviation === game.teamAbbreviation && knownOption(player))
        && currentForecasts?.some(source => source.gameId === game.id && source.playerId === row.playerId
          && source.revisionId === row.revisionId && startChance(source) !== null))) return null;
      return <div key={key} className={styles.b2bRow} role="note">
        <strong>{game.teamAbbreviation} · {dateLabel(game.date)} {game.home ? "vs" : "@"} {game.opponent}</strong>
        <span>{notice}</span>
      </div>;
    })}
    {[true, false].map(early => {
      const games = remainingGames.filter(game => ((new Date(`${game.date}T12:00:00Z`).getUTCDay() + 6) % 7 < (goalieSplit === "mon_wed" ? 3 : 4)) === early);
      return <div className={styles.b2bRow} role="group" aria-label={`${early ? "Early" : "Late"} goalie window`} key={String(early)}>
        <strong>{early ? `Early · ${goalieSplit === "mon_wed" ? "Mon–Wed" : "Mon–Thu"}` : `Late · ${goalieSplit === "mon_wed" ? "Thu–Sun" : "Fri–Sun"}`}</strong>
        {games.length ? <><span>{games.length} remaining team game{games.length === 1 ? "" : "s"}</span>{evidence(games)}</> : <span>No remaining scheduled games in this window.</span>}
      </div>;
    })}
    <div className={styles.b2bList} role="group" aria-label="Back-to-back goalie games">{pairs.length ? pairs.map(({ team, first, second }) =>
      <div className={styles.b2bRow} key={`${team}:${first.id}:${second.id}`}><strong>{team} · {dateLabel(first.date)} {first.home ? "vs" : "@"}{first.opponent} / {dateLabel(second.date)} {second.home ? "vs" : "@"}{second.opponent}</strong>{evidence([first, second])}</div>)
      : <p>No back-to-back team games in this range.</p>}</div>
  </div>;
}
/** A number field that saves on blur or Enter, not on each keystroke: answering a League check removes it from the list,
 * so saving mid-typing would unmount the field after the first digit (superstyle pass 9/10). */
function CommitNumber({ value, disabled, onCommit }: { value: number | null; disabled?: boolean; onCommit: (raw: string) => void }) {
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  useEffect(() => { setDraft(value === null ? "" : String(value)); }, [value]);
  const commit = () => { if (draft !== (value === null ? "" : String(value))) onCommit(draft); };
  return <input type="number" min="0" inputMode="numeric" autoComplete="off" disabled={disabled} value={draft}
    onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") commit(); }} />;
}

function AcquisitionRules({ rules, startDate, endDate, timeZone, updateRules }: { rules: LeagueRules; startDate: string; endDate: string; timeZone: string; updateRules: (change: (rules: LeagueRules) => LeagueRules) => void }) {
  const periods = rules.periods;
  const windowUnavailable = !startDate || !endDate ? "Select start and end dates before adding a period or lineup window." : startDate > endDate ? "Start date must be on or before end date." : null;
  return <fieldset id="rso-acquisition-rules"><legend>Adds and pickups</legend>
    <p>Plans update as you fill these in. Add-limit dates use {zoneTime(timeZone)}.</p>
    <div className={styles.ruleFields}>
    <label>When adds take effect<select value={rules.acquisitionTiming} onChange={(event) => updateRules((rules) => ({ ...rules, acquisitionTiming: event.target.value as LeagueRules["acquisitionTiming"] }))}><option value="unknown">Unknown</option><option value="same_day">Same day</option><option value="next_day">Next day</option></select></label>
    <label>Adds used per pickup<input type="number" min="0" value={rules.acquisitionCost ?? ""} onChange={(event) => updateRules((current) => ({ ...current, acquisitionCost: event.target.value ? Number(event.target.value) : null }))} /></label>
    {/* Waivers sit with the other add rules (TJ 2026-12-19, like with like); add limits start their own row. */}
    <ExtraRules rules={rules} startDate={startDate} endDate={endDate} timeZone={timeZone} updateRules={updateRules} part="waivers" /></div>
    <div className={styles.ruleFields}><div className={styles.ruleHead}><h3>Add limits</h3><button disabled={Boolean(windowUnavailable)} aria-describedby={windowUnavailable ? "rso-period-reason" : undefined} onClick={() => updateRules((current) => ({ ...current, periods: [...current.periods, { id: `Period ${current.periods.length + 1}`, start: planningDayStart(startDate), end: planningDayEnd(endDate), remaining: null, source: "manager" }] }))}>Add a period</button>{windowUnavailable && <small id="rso-period-reason">{windowUnavailable}</small>}</div>{periods.map((period, index) => <div className={styles.ruleRow} key={index}><label>Period<input value={period.id} onChange={(event) => updateRules((current) => ({ ...current, periods: current.periods.map((row, i) => i === index ? { ...row, id: event.target.value } : row) }))} /></label>{!period.timeZone && <><label>Start<input type="date" value={planningDay(period.start)} onChange={(event) => { if (event.target.value) updateRules((current) => ({ ...current, periods: current.periods.map((row, i) => i === index ? { ...row, start: planningDayStart(event.target.value) } : row) })); }} /></label><label>End<input type="date" value={planningDay(new Date(Date.parse(period.end) - 1).toISOString())} onChange={(event) => { if (event.target.value) updateRules((current) => ({ ...current, periods: current.periods.map((row, i) => i === index ? { ...row, end: planningDayEnd(event.target.value) } : row) })); }} /></label></>}<AcquisitionPeriodTimes key={`${period.start}:${period.end}:${period.timeZone ?? timeZone}`} period={period} leagueTimeZone={timeZone} onApply={period => updateRules(current => ({ ...current, periods: current.periods.map((row, i) => i === index ? period : row) }))} />{period.unlimited ? <span className={styles.noLimit}>No add limit</span> : <label>Adds left<input id={`rso-adds-left-${index}`} type="number" min="0" value={period.remaining ?? ""} onChange={(event) => updateRules((current) => ({ ...current, periods: current.periods.map((row, i) => i === index ? { ...row, remaining: event.target.value === "" ? null : Number(event.target.value), source: "manager" } : row) }))} /></label>}<button aria-label={`Remove period ${period.id}`} onClick={() => updateRules((current) => ({ ...current, periods: current.periods.filter((_, i) => i !== index) }))}>×</button></div>)}
    </div>
  </fieldset>;
}

/** League rule editors, split by the Planner Setup tab that holds them: waivers (Acquisitions), goalie and scoring (League & Scoring), lineup windows (Lineup Locks). */
function ExtraRules({ rules, startDate, endDate, timeZone, updateRules, part }: { rules: LeagueRules; startDate: string; endDate: string; timeZone: string; updateRules: (change: (rules: LeagueRules) => LeagueRules) => void; part: "waivers" | "goalie" | "scoring" | "windows" }) {
  const weights = rules.scoring.weights;
  const categories = rules.scoring.categories;
  const lineupPeriods = rules.lineupPeriods ?? [];
  const windowUnavailable = !startDate || !endDate ? "Select start and end dates before adding a period or lineup window." : startDate > endDate ? "Start date must be on or before end date." : null;
  return <div className={styles.ruleFields}>
    {part === "waivers" && <><label>Waiver mode<select value={rules.waivers?.mode ?? "unknown"} onChange={(event) => updateRules((current) => ({ ...current, waivers: { mode: event.target.value as NonNullable<LeagueRules["waivers"]>["mode"], remainingBudget: current.waivers?.remainingBudget ?? null } }))}><option value="unknown">Unknown</option><option value="priority">Priority</option><option value="budget">Budget</option></select></label>
    {rules.waivers?.mode === "budget" && <label>Waiver budget remaining<input type="number" min="0" value={rules.waivers.remainingBudget ?? ""} onChange={(event) => updateRules((current) => ({ ...current, waivers: { mode: "budget", remainingBudget: event.target.value === "" ? null : Number(event.target.value) } }))} /></label>}
    </>}{part === "goalie" && <><label>What counts<select value={rules.goalieMinimum.counts} onChange={(event) => updateRules((current) => ({ ...current, goalieMinimum: { ...current.goalieMinimum, counts: event.target.value as LeagueRules["goalieMinimum"]["counts"] } }))}><option value="unknown">Unknown</option><option value="starts">Starts</option><option value="appearances">Appearances</option></select></label>
    <label>If you miss it<select value={rules.goalieMinimum.penalty} onChange={(event) => updateRules((current) => ({ ...current, goalieMinimum: { ...current.goalieMinimum, penalty: event.target.value as LeagueRules["goalieMinimum"]["penalty"] } }))}><option value="unknown">Unknown</option><option value="lose_goalie_categories">Lose goalie categories</option><option value="lose_goalie_points">Lose all goalie points</option><option value="none">None</option></select></label>
    <label>Goalie period start<input type="date" value={rules.goalieMinimum.periodStart ?? ""} onChange={(event) => updateRules((current) => ({ ...current, goalieMinimum: { ...current.goalieMinimum, periodStart: event.target.value || null } }))} /></label>
    <label>Goalie period end<input type="date" value={rules.goalieMinimum.periodEnd ?? ""} onChange={(event) => updateRules((current) => ({ ...current, goalieMinimum: { ...current.goalieMinimum, periodEnd: event.target.value || null } }))} /></label>
    </>}{part === "scoring" && <>{/* Only the editor for the league's scoring mode (TJ 2026-12-19). */}{rules.scoring.mode === "points" && <><div className={styles.ruleHead}><h3>Points per stat</h3><button onClick={() => { let stat = "STAT"; let i = 2; while (stat in weights) stat = `STAT${i++}`; updateRules((current) => ({ ...current, scoring: { ...current.scoring, weights: { ...current.scoring.weights, [stat]: 1 } } })); }}>Add point weight</button></div>{Object.entries(weights).map(([stat, weight]) => <div className={styles.ruleRow} key={stat}><label>Statistic<input defaultValue={stat} onBlur={(event) => { const renamed = event.target.value.trim(); if (!renamed || renamed === stat) return; const next = { ...weights }; delete next[stat]; next[renamed] = weight; updateRules((current) => ({ ...current, scoring: { ...current.scoring, weights: next } })); }} /></label><label>Weight<input type="number" step="any" value={weight} onChange={(event) => updateRules((current) => ({ ...current, scoring: { ...current.scoring, weights: { ...current.scoring.weights, [stat]: Number(event.target.value) } } }))} /></label><button aria-label={`Remove ${stat} weight`} onClick={() => { const next = { ...weights }; delete next[stat]; updateRules((current) => ({ ...current, scoring: { ...current.scoring, weights: next } })); }}>×</button></div>)}
    </>}{rules.scoring.mode === "categories" && <><div className={styles.ruleHead}><h3>Categories</h3><button onClick={() => updateRules((current) => ({ ...current, scoring: { ...current.scoring, categories: [...current.scoring.categories, { key: "STAT", direction: "higher" }] } }))}>Add category</button></div>{categories.map((category, index) => <div className={styles.ruleRow} key={index}><label>Stat<input value={category.key} onChange={(event) => updateRules((current) => ({ ...current, scoring: { ...current.scoring, categories: current.scoring.categories.map((row, i) => i === index ? { ...row, key: event.target.value } : row) } }))} /></label><label>Direction<select value={category.direction} onChange={(event) => updateRules((current) => ({ ...current, scoring: { ...current.scoring, categories: current.scoring.categories.map((row, i) => i === index ? { ...row, direction: event.target.value as "higher" | "lower" } : row) } }))}><option value="higher">Higher</option><option value="lower">Lower</option></select></label><label>Numerator<input value={category.numerator ?? ""} onChange={(event) => updateRules((current) => ({ ...current, scoring: { ...current.scoring, categories: current.scoring.categories.map((row, i) => i === index ? { ...row, numerator: event.target.value || undefined } : row) } }))} /></label><label>Denominator<input value={category.denominator ?? ""} onChange={(event) => updateRules((current) => ({ ...current, scoring: { ...current.scoring, categories: current.scoring.categories.map((row, i) => i === index ? { ...row, denominator: event.target.value || undefined } : row) } }))} /></label><button aria-label={`Remove category ${category.key}`} onClick={() => updateRules((current) => ({ ...current, scoring: { ...current.scoring, categories: current.scoring.categories.filter((_, i) => i !== index) } }))}>×</button></div>)}
    </>}</>}{part === "windows" && <><div className={styles.ruleHead}><h3>Weekly lineup windows</h3><button disabled={Boolean(windowUnavailable)} aria-describedby={windowUnavailable ? "rso-window-reason" : undefined} onClick={() => updateRules((current) => ({ ...current, lineupPeriods: [...(current.lineupPeriods ?? []), { id: `Window ${(current.lineupPeriods ?? []).length + 1}`, start: leagueDayBoundary(startDate, timeZone), end: leagueDayBoundary(endDate, timeZone, true), lockAt: null }] }))}>Add lineup window</button>{windowUnavailable && <small id="rso-window-reason">{windowUnavailable}</small>}</div>{lineupPeriods.map((period, index) => <div className={styles.ruleRow} key={index}><label>Window<input value={period.id} onChange={(event) => updateRules((current) => ({ ...current, lineupPeriods: (current.lineupPeriods ?? []).map((row, i) => i === index ? { ...row, id: event.target.value } : row) }))} /></label><label>Start<input type="date" value={leagueDate(period.start, timeZone)} onChange={(event) => { if (event.target.value) updateRules((current) => ({ ...current, lineupPeriods: (current.lineupPeriods ?? []).map((row, i) => i === index ? { ...row, start: leagueDayBoundary(event.target.value, timeZone) } : row) })); }} /></label><label>End<input type="date" value={leagueDate(new Date(Date.parse(period.end) - 1).toISOString(), timeZone)} onChange={(event) => { if (event.target.value) updateRules((current) => ({ ...current, lineupPeriods: (current.lineupPeriods ?? []).map((row, i) => i === index ? { ...row, end: leagueDayBoundary(event.target.value, timeZone, true) } : row) })); }} /></label><label>Lock at<input type="datetime-local" value={period.lockAt ? leagueDateTime(period.lockAt, timeZone) : ""} onChange={(event) => updateRules((current) => ({ ...current, lineupPeriods: (current.lineupPeriods ?? []).map((row, i) => i === index ? { ...row, lockAt: event.target.value ? instantFromLeagueTime(event.target.value, timeZone) : null } : row) }))} /></label><button aria-label={`Remove window ${period.id}`} onClick={() => updateRules((current) => ({ ...current, lineupPeriods: (current.lineupPeriods ?? []).filter((_, i) => i !== index) }))}>×</button></div>)}
  </>}</div>;
}
