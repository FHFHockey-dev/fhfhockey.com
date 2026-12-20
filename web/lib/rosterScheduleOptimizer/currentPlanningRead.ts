import { decodePlanningDataTransport } from "../rosterScheduleData/planningDataTransport";
import { expandBridgeForecasts, jsonUtf8Bytes, PLANNING_STREAM_BYTE_LIMIT } from "../rosterScheduleData/bridgeForecastWire";
import type { GameForecast, PlanningData, PlanningSnapshot, StatLine } from "./planningTypes";
import type { YahooEligibilityReceipt } from "./yahooEligibility";
import { readPrivatePlanning } from "./privatePlanningRead";

export type CurrentPlanningOptions = { allowRead?: boolean; manualScheduleOnly?: boolean; publicContext?: boolean; refreshKey?: string;
  yahooEligibility?: YahooEligibilityReceipt | null; yahooPrincipalId?: string | null; yahooReusePrincipalId?: string | null };
/** Shared public and private delivery/decoding budget, including streamed envelopes. */
export const PLANNING_READ_TIMEOUT_MS = 60_000;
type BridgeScope = { rows: ReadonlyMap<StatLine, { row: GameForecast; fingerprint: string }>;
  policyRevision: string; expiresAt: number };
let activeBridgeScope: BridgeScope | null = null;
let activeClock: (() => number) | null = null;
let activePrivateDeadline: number | null = null;
export const currentPrivatePlanningDeadline = () => activePrivateDeadline;
/** Comparable across a window and its workers, unaffected by wall-clock edits. */
export const planningMonotonicNow = () => performance.timeOrigin + performance.now();
/** Only a validated current read establishes the runtime server clock. */
export const currentPlanningTime = () => activeClock?.() ?? Date.now();
const fingerprint = (row: GameForecast) => JSON.stringify(row, (key, value) => key === "powerPlayRole" ? undefined
  : value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);

/** A synchronous, realm-local read capability. Saved/request JSON cannot mint
 * it. Copies must retain the immutable current stats object and lineage. */
export function currentBridgeIsAuthorized(row: GameForecast, policyRevision: string): boolean {
  if (activeBridgeScope === null || activeBridgeScope.policyRevision !== policyRevision
    || !(currentPlanningTime() < activeBridgeScope.expiresAt)) return false;
  const admitted = activeBridgeScope.rows.get(row.stats);
  // Only the original deep-frozen row can skip the lineage check on copies.
  return !!admitted && (admitted.row === row || admitted.fingerprint === fingerprint(row));
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
}

export function capacityPlanningSnapshot(snapshot: PlanningSnapshot, reason = "Current forecast permissions are unavailable; schedule planning remains available."): PlanningSnapshot {
  const evidence = { ...snapshot.evidence };
  for (const key of ["forecasts", "baselines", "participation"]) evidence[key] = {
    source: "Current forecast read unavailable", asOf: null, seasonId: snapshot.context.seasonId,
    completeness: "unknown", limitations: [reason],
  };
  return { ...snapshot, forecasts: [], baselineSources: [], participationSources: [],
    forecastManifest: undefined, forecastInputExclusions: undefined, evidence };
}

export function forecastInputExpiry(snapshot: Pick<PlanningSnapshot, "forecasts" | "baselineSources" | "participationSources">): number | null {
  const values = [...snapshot.forecasts.map(row => row.expiresAt),
    ...(snapshot.baselineSources ?? []).flatMap(row => [row.expiresAt, row.catalogExpiresAt]),
    ...(snapshot.participationSources ?? []).map(row => row.expiresAt)]
    .map(value => Date.parse(value ?? "")).filter(Number.isFinite);
  return values.length ? Math.min(...values) : null;
}

type AdmittedRead = { data: PlanningData; clock: () => number; evaluatedAt: number; privateDeadline: number | null; principalId: string | null };
export type CurrentPlanningReadSession = { close(): void };
const sessions = new WeakMap<CurrentPlanningReadSession, { controller: AbortController; key?: string; pending?: Promise<AdmittedRead> }>();

/** Owns one read in this JavaScript realm for the lifetime of the selected scope. */
export function createCurrentPlanningReadSession(): CurrentPlanningReadSession {
  const controller = new AbortController();
  const session = { close: () => { controller.abort(); sessions.delete(session); } };
  sessions.set(session, { controller });
  return session;
}

async function readCurrentPlanning(snapshot: PlanningSnapshot, options: CurrentPlanningOptions, expectedPolicyRevision: string,
  signal: AbortSignal, privatePort?: MessagePort): Promise<AdmittedRead> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, PLANNING_READ_TIMEOUT_MS);
  try {
    const { seasonId, startDate, endDate, timeZone } = snapshot.context;
    const days = (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000;
    if (!Number.isSafeInteger(seasonId) || !Number.isInteger(days) || days < 0 || days > 366) throw new Error("Invalid planning range.");
    new Intl.DateTimeFormat("en", { timeZone });
    const params = new URLSearchParams({ seasonId: String(seasonId), startDate, endDate, timeZone });
    const nonce = crypto.randomUUID();
    const startedAt = planningMonotonicNow(), startedWall = Date.now();
    // A forward wall jump is conservatively elapsed time (including sleep on
    // platforms whose performance clock pauses). A backward jump cannot extend authority.
    let elapsedMs = 0;
    const elapsed = () => (elapsedMs = Math.max(elapsedMs, planningMonotonicNow() - startedAt, Date.now() - startedWall));
    const privateRead = snapshot.context.provider === "yahoo" && !!options.yahooPrincipalId;
    if (privateRead && !privatePort) throw new Error("Current Yahoo read requires its authenticated runtime channel.");
    const response = privateRead ? await readPrivatePlanning(privatePort!, nonce, controller.signal) : await (async () => {
      const fetched = await fetch(`/api/v1/roster-schedule-optimizer/data?${params}`, {
        method: "GET", cache: "no-store", credentials: "same-origin", signal: controller.signal,
        headers: { "X-RSO-Read-Nonce": nonce },
      });
      return { ok: fetched.ok, body: await fetched.json() };
    })();
    const body = response.body;
    if (controller.signal.aborted || jsonUtf8Bytes(body) > PLANNING_STREAM_BYTE_LIMIT) throw new Error("Current read unavailable.");
    if (!response.ok || body.success !== true) throw new Error(typeof body.error === "string" ? body.error
      : typeof body.error?.message === "string" ? body.error.message : "Current read unavailable.");
    const decoded = decodePlanningDataTransport(body.data);
    const manifest = decoded.forecastManifest, policy = manifest?.rsoUsePolicy;
    const observedAt = Date.parse(manifest?.asOf ?? ""), evaluatedAt = Date.parse(body.read?.evaluatedAt ?? "");
    if (!manifest || manifest.seasonId !== seasonId || !Number.isFinite(observedAt)
      || body.read?.nonce !== nonce || observedAt !== evaluatedAt || elapsed() > PLANNING_READ_TIMEOUT_MS
      || policy?.version !== "rso-target-use-v1" || policy.revision !== expectedPolicyRevision
      || decoded.games.some(game => game.date < startDate || game.date > endDate)) throw new Error("Current read does not match this planning generation.");
    // The full request round trip is a conservative upper bound on time since
    // server evaluation. Device/server clock offsets never enter the comparison.
    const clock = () => evaluatedAt + elapsed();
    let privateDeadline: number | null = null;
    if (privateRead) {
      const scope = { principalId: options.yahooPrincipalId, teamId: snapshot.context.teamId, leagueId: snapshot.context.leagueId,
        seasonId, startDate, endDate, timeZone };
      if (Object.entries(scope).some(([key, value]) => body.read?.[key] !== value)) throw new Error("Current Yahoo read scope changed.");
      if (body.read.expiresAt !== null) {
        privateDeadline = Date.parse(body.read.expiresAt ?? "");
        if (!Number.isFinite(privateDeadline) || privateDeadline <= clock() || privateDeadline > clock() + 120000)
          throw new Error("Current Yahoo confirmation expired.");
      }
    }
    const forecasts = [...decoded.forecasts, ...expandBridgeForecasts(body.bridgeForecasts, decoded)];
    // Saved/provider snapshots can carry Yahoo labels, but serialized marks are
    // not current server evidence and cannot change rows before authority is minted.
    const data = freeze({ ...decoded, forecasts });
    if (controller.signal.aborted || elapsed() > PLANNING_READ_TIMEOUT_MS) throw new Error("Current read took too long.");
    return { data, clock, evaluatedAt, privateDeadline, principalId: privateRead ? options.yahooPrincipalId! : null };
  } finally {
    clearTimeout(timer); signal.removeEventListener("abort", abort);
  }
}

/** Only the current same-origin read mints authority. `run` stays synchronous and realm-local. */
export async function withCurrentPlanningRead<T>(snapshot: PlanningSnapshot, options: CurrentPlanningOptions,
  expectedPolicyRevision: string, signal: AbortSignal,
  run: (input: PlanningSnapshot, data: PlanningData | null, readError: string | null, readExpired: boolean) => T,
  privatePort?: MessagePort, session?: CurrentPlanningReadSession): Promise<T> {
  let data: PlanningData | null = null;
  let readError: string | null = null;
  let input = capacityPlanningSnapshot(snapshot);
  let serverClock: (() => number) | null = null;
  let privateDeadline: number | null = null;
  let readExpired = false;
  try {
    if (signal.aborted || options.allowRead === false || options.manualScheduleOnly) throw new Error("Current read suspended.");
    const stored = session && sessions.get(session);
    if (session && !stored) throw new Error("Planning read scope ended.");
    const { seasonId, startDate, endDate, timeZone, provider, teamId, leagueId } = snapshot.context;
    const key = JSON.stringify([seasonId, startDate, endDate, timeZone, provider, teamId, leagueId, options.refreshKey, expectedPolicyRevision]);
    if (stored?.key !== undefined && stored.key !== key) throw new Error("Current read does not match this planning range.");
    const pending = stored?.pending ?? readCurrentPlanning(snapshot, options, expectedPolicyRevision, stored?.controller.signal ?? signal, privatePort);
    if (stored && !stored.pending) { stored.key = key; stored.pending = pending; }
    const admitted = await pending;
    if (signal.aborted || stored?.controller.signal.aborted) throw new DOMException("Obsolete planning generation", "AbortError");
    if ((admitted.principalId && admitted.principalId !== (options.yahooPrincipalId ?? options.yahooReusePrincipalId))
      || (provider === "yahoo" && options.yahooPrincipalId && options.yahooPrincipalId !== admitted.principalId))
      throw new Error("Current Yahoo read scope changed.");
    if (admitted.privateDeadline !== null && admitted.privateDeadline <= admitted.clock()) {
      readExpired = Boolean(session);
      throw new Error("Current Yahoo confirmation expired.");
    }
    const { evaluatedAt } = admitted;
    data = admitted.data; serverClock = admitted.clock; privateDeadline = admitted.privateDeadline;
    // Only a public bootstrap reconciles canonical identities with local planning inputs.
    const publicPlayers = new Map(data.players.map(row => [row.id, row]));
    const players = options.publicContext ? [...new Map([...data.players, ...snapshot.players].map(row => [row.id, row])).values()]
      .map(row => {
        const canonical = publicPlayers.get(row.id);
        const sameTeam = canonical?.nhlId === row.nhlId && canonical?.teamAbbreviation === row.teamAbbreviation;
        const current = { ...row, eligibilityVerified: row.eligibilityVerified ?? canonical?.eligibilityVerified,
          nhlTeamId: canonical ? sameTeam ? canonical.nhlTeamId : undefined : row.nhlTeamId,
          rosterRevision: canonical ? sameTeam ? canonical.rosterRevision : undefined : row.rosterRevision };
        return snapshot.context.provider === "manual"
          ? snapshot.roster.some(entry => entry.playerId === row.id) ? { ...current, availability: "rostered" as const } : current
          : { ...current, availability: "unknown" as const, canDrop: null, reserveEligibility: [] };
      }) : snapshot.players;
    input = { ...input, context: { ...snapshot.context, asOf: new Date(evaluatedAt).toISOString() },
      players, games: options.publicContext ? data.games : snapshot.games,
      forecasts: data.forecasts, baselineSources: data.baselineSources ?? [], participationSources: data.participationSources ?? [],
      forecastManifest: data.forecastManifest, forecastInputExclusions: undefined,
      evidence: { ...(options.publicContext ? { ...data.evidence, ...snapshot.evidence } : snapshot.evidence),
        forecasts: data.evidence.forecasts ?? input.evidence.forecasts,
        baselines: data.evidence.baselines ?? input.evidence.baselines,
        participation: data.evidence.participation ?? input.evidence.participation } };
  } catch (error) {
    const reason = options.manualScheduleOnly ? "This plan uses your entered schedule. Game-level projections are unavailable."
      : error instanceof Error ? error.message : "Current read unavailable.";
    readError = options.manualScheduleOnly ? null : reason;
    data = null; serverClock = null; privateDeadline = null; input = capacityPlanningSnapshot(snapshot, reason);
  }
  if (signal.aborted || (session && !sessions.has(session))) throw new DOMException("Obsolete planning generation", "AbortError");
  const previous = activeBridgeScope;
  const previousClock = activeClock;
  const previousDeadline = activePrivateDeadline;
  activeClock = serverClock;
  activePrivateDeadline = privateDeadline;
  const bridgeIds = new Set(data?.forecastManifest?.rsoUsePolicy?.bridgeRevisionIds ?? []);
  activeBridgeScope = data ? { policyRevision: expectedPolicyRevision,
    expiresAt: Math.min(forecastInputExpiry(input) ?? currentPlanningTime(), privateDeadline ?? Infinity),
    rows: new Map(data.forecasts.filter(row => !row.rsoTargetBindings && bridgeIds.has(row.revisionId))
      .map(row => [row.stats, { row, fingerprint: fingerprint(row) }])) } : null;
  try { return run(input, data, readError, readExpired); }
  finally { activeBridgeScope = previous; activeClock = previousClock; activePrivateDeadline = previousDeadline; }
}
