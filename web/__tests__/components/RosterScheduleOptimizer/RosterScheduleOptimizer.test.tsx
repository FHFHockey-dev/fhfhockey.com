import { webcrypto } from "node:crypto";
import { closeSettings, openSetting } from "components/RosterScheduleOptimizer/openSetting.fixture";
import { Blob as NodeBlob } from "node:buffer";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BenchDecision, GameForecast, PlanEvaluation, PlanIntent, PlanStep, PlanningData, PlanningPlayer, PlanningResult, PlanningSnapshot, PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";
import { WORKSPACE_PRESERVATION_JOURNAL, workspaceStorageKey, writeWorkspace, defaultWorkspace, preservationChecksum, readWorkspaceHistory, type WorkspacePreservation } from "lib/rosterScheduleOptimizer/workspace";
import { continueMatchup, keepMatchupBeforeTurn, markMatchupContinued } from "lib/rosterScheduleOptimizer/matchupTurn";
import { moveToPlanningRange, currentPlanningRange } from "lib/rosterScheduleOptimizer/workspace";
import { dayTurnText } from "lib/rosterScheduleOptimizer/turnTimes";
import { planRoster, sanitizeForecastInputs } from "lib/rosterScheduleOptimizer/planning";
import { buildTimeline } from "lib/rosterScheduleOptimizer/planningTimeline";
import { reconcileIntent } from "lib/rosterScheduleOptimizer/reconciliation";
import { resolvePlanningContributions } from "lib/player-forecasts/planningContributions";
import { resolveContribution } from "lib/player-forecasts/contributions";
import { forecastFromContributions } from "lib/player-forecasts/resolvedPlanningForecast";
import { saveWorkspaceSchema } from "lib/in-season/workspaceSchema";
import { useCanonicalSchedule } from "components/RosterScheduleOptimizer/canonicalSchedule";
import { yahooPlanningReadBroker } from "hooks/yahooPlanningReadBroker";
import { INFERRED_ACQUISITION_TIMING_KEY, INFERRED_ACQUISITION_TIMING_SOURCE } from "lib/rosterScheduleOptimizer/providerRules";
import { leagueConfirmationsKey, readLeagueConfirmations, writeLeagueConfirmations } from "lib/rosterScheduleOptimizer/leagueConfirmations";

const { authState, planningState } = vi.hoisted(() => ({ authState: { user: null as { id: string } | null, teams: [] as unknown[], preferences: [] as unknown[], session: undefined as string | null | undefined, offline: false }, planningState: { evaluate: null as null | ((snapshot: PlanningSnapshot, intent: PlanIntent) => PlanningResult), metrics: undefined as unknown } }));
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async importOriginal => ({ ...await importOriginal<typeof import("components/RosterScheduleOptimizer/canonicalSchedule")>(), useCanonicalSchedule: vi.fn(() => ({ games: [], teams: [], complete: false, error: "Isolated canonical calendar fixture" })) }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => authState }));
// The Load from Fantrax panel is a build switch (default off); one test turns it on.
const fantraxUi = vi.hoisted(() => ({ on: false }));
vi.mock("components/RosterScheduleOptimizer/FantraxRosterLoader", async importOriginal => {
  const actual = await importOriginal<typeof import("components/RosterScheduleOptimizer/FantraxRosterLoader")>();
  return { ...actual, get FANTRAX_ROSTER_LOAD_UI() { return fantraxUi.on; } };
});
// Pass-through: counts the private Yahoo planning reads the page sets up.
vi.mock("hooks/yahooPlanningReadBroker", async importOriginal => {
  const actual = await importOriginal<typeof import("hooks/yahooPlanningReadBroker")>();
  return { yahooPlanningReadBroker: vi.fn(actual.yahooPlanningReadBroker) };
});
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: async () => { if (authState.offline) return { data: { session: null }, error: new AuthRetryableFetchError("Failed to fetch", 0) }; const id = authState.session === undefined ? authState.user?.id : authState.session; return { data: { session: id ? { access_token: `token-${id}`, user: { id } } : null } }; } }, from: (table: string) => ({ select: () => ({ eq: async () => ({ data: table === "user_provider_preferences" ? authState.preferences : authState.teams }) }) }) } }));
// Component tests stub the execution boundary, whose real GET/provenance/worker
// behavior is covered by executionAdapter.test.ts and the hook tests. Keep actual
// hook generation/coalescing behavior and existing UI/provider assertions.
// These presentation fixtures predate target reviews. The actual policy and
// provenance boundary have their own unmocked regression suite; retain the UI's
// original numerical/identity assertions using an explicitly admitted fixture.
// The mechanism lives in rsoUseResolver (inside the producer closure), which planningContributions imports.
vi.mock("lib/player-forecasts/rsoUseResolver", async importOriginal => ({
  ...await importOriginal<typeof import("lib/player-forecasts/rsoUseResolver")>(),
  restrictRsoForecast: (forecast: GameForecast) => forecast,
}));
vi.mock("lib/rosterScheduleOptimizer/executionAdapter", async () => {
  const { capacityPlanningSnapshot, forecastInputExpiry } = await import("lib/rosterScheduleOptimizer/currentPlanningRead");
  const { expandBridgeForecasts } = await import("lib/rosterScheduleData/bridgeForecastWire");
  const { decodePlanningDataTransport } = await import("lib/rosterScheduleData/planningDataTransport");
  const { cachedYahooPlayer } = await import("lib/rosterScheduleOptimizer/yahooEligibility");
  return { executeRosterPlanning: async (snapshot: PlanningSnapshot, intent: PlanIntent,
    options: import("lib/rosterScheduleOptimizer/currentPlanningRead").CurrentPlanningOptions, _candidates: unknown, signal: AbortSignal) => {
    let data: PlanningData | null = null, view = capacityPlanningSnapshot(snapshot), readError: string | null = null;
    try { if (options.allowRead !== false) {
      const { seasonId, startDate, endDate, timeZone } = snapshot.context;
      const params = new URLSearchParams({ seasonId: String(seasonId), startDate, endDate, timeZone });
      const response = await fetch(`/api/v1/roster-schedule-optimizer/data?${params}`, { signal, cache: "no-store" });
      const body = await response.json();
      if (response.ok && body.success) {
        const decoded = decodePlanningDataTransport(body.data);
        data = { ...decoded, forecasts: [...decoded.forecasts, ...expandBridgeForecasts(body.bridgeForecasts, decoded)] };
        view = { ...snapshot, ...(options.publicContext ? { players: [...new Map([...data.players, ...snapshot.players].map(row => [row.id, row])).values()],
          games: data.games, evidence: { ...data.evidence, ...snapshot.evidence } } : {}), forecasts: data.forecasts, baselineSources: data.baselineSources,
          participationSources: data.participationSources, forecastManifest: data.forecastManifest,
          context: { ...snapshot.context, asOf: new Date().toISOString() } };
        if (options.publicContext && snapshot.context.provider !== "manual") view.players = view.players.map(row =>
          cachedYahooPlayer({ ...row, availability: "unknown", canDrop: null, reserveEligibility: [] }, options.yahooEligibility ?? null, snapshot.context.seasonId));
      } else throw new Error(typeof body.error === "string" ? body.error : body.error?.message ?? "Current read unavailable.");
    } } catch (error) { readError = error instanceof Error ? error.message : "Current read unavailable."; }
    if (signal.aborted) throw new Error("obsolete fixture generation");
    const expiry = forecastInputExpiry(view);
    if (expiry !== null && expiry <= Date.now()) view = capacityPlanningSnapshot(view);
    return { result: planningState.evaluate?.(view, intent) ?? null, metrics: planningState.metrics, displaySnapshot: view, data, readError,
      expiresAt: expiry !== null && expiry > Date.now() ? expiry : null };
  } };
});
import { DROP_MARKS } from "components/RosterScheduleOptimizer/dropMarks";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import RosterScheduleOptimizer, { GoalieEvidence as AdmittedGoalieEvidence, grossAcquisitionGames, requestErrorMessage, acquisitionDetail, scheduleFreshnessWarning } from "components/RosterScheduleOptimizer/RosterScheduleOptimizer";
import ForecastEvidence, { forecastSummary } from "components/RosterScheduleOptimizer/ForecastEvidence";
import BenchDecisions from "components/RosterScheduleOptimizer/BenchDecisions";
import CandidateBrowser, { compareCandidateFits } from "components/RosterScheduleOptimizer/CandidateBrowser";
import AdmittedCompactSchedule, { compactGroups, defaultScheduleDate, scheduleWeek, summarizeCompactDay } from "components/RosterScheduleOptimizer/CompactSchedule";
import RosterContribution from "components/RosterScheduleOptimizer/RosterContribution";
import CategoryGains from "components/RosterScheduleOptimizer/CategoryGains";

// Explicitly admitted presentation fixtures retain the original identity/mass
// checks; raw saved inputs are separately tested against the real components.
function GoalieEvidence(props: React.ComponentProps<typeof AdmittedGoalieEvidence>) {
  const admitted = props.snapshot ? resolvePlanningContributions(sanitizeForecastInputs(props.snapshot)) : null;
  return <AdmittedGoalieEvidence {...props} admittedSnapshot={admitted} />;
}
function CompactSchedule(props: React.ComponentProps<typeof AdmittedCompactSchedule>) {
  const admitted = props.snapshot ? resolvePlanningContributions(sanitizeForecastInputs(props.snapshot)) : null;
  return <AdmittedCompactSchedule {...props} admittedSnapshot={admitted} />;
}

const player = { id: "fhfh:1", nhlId: 1, name: "Alpha Center", teamAbbreviation: "CAR", eligiblePositions: ["C"], playerClass: "skater" as const, availability: "unknown" as const, ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] };
const data: PlanningData = { players: [player], games: [], forecasts: [], evidence: {} };
const fetchMock = vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data }) }));
// A Wednesday that is mid-week in UTC and America/*, for fixtures whose period runs "from now to this week's end".
const MIDWEEK = new Date("2026-10-14T16:00:00Z");
const pinMidweek = () => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(MIDWEEK); };
// The local workspace slot of whoever is signed in (anonymous: the legacy device key).
const activeKey = () => workspaceStorageKey(authState.user?.id ?? null);
function planningTimeText(pattern: RegExp = /^(Updated|Saved) /) {
  const node = document.getElementById("rso-updated-at")!;
  expect(node.textContent).toMatch(pattern);
  return node;
}
function netPlan() {
  return Array.from(screen.getByLabelText("Net plan comparison").children)
    .map(cell => `${cell.querySelector("small")!.textContent} ${cell.querySelector("strong")!.textContent}`).join(" ");
}
function showByPlayer() {
  if (!screen.queryByText("Date controls")) fireEvent.click(screen.getByRole("button", { name: /Show (lineup by player|category lineup comparison)/ }));
}
function visibleScheduleSlider() {
  showByPlayer();
  const summary = screen.getByText("Date controls");
  if (!summary.closest("details")!.open) fireEvent.click(summary);
  return screen.getByRole("slider", { name: "Selected planning day" });
}
function visibleDaySummary() {
  showByPlayer();
  const summary = screen.getByText(/^Day capacity ·/);
  if (!summary.closest("details")!.open) fireEvent.click(summary);
  return screen.getByRole("region", { name: "Selected-day lineup summary" });
}
const benchReceipt: NonNullable<BenchDecision["evidence"]> = { startDate: "2026-10-05", endDate: "2026-10-06",
  lineupMode: "weekly", scoreBasis: "points_assignment", selectedScore: 27, withPlayerScore: 26, manifestId: "private-manifest-id",
  slotChanges: [{ date: "2026-10-05", slotId: "RW#1", selectedPlayerId: "knies", withPlayerId: "batherson" },
    { date: "2026-10-05", slotId: "UTIL#1", selectedPlayerId: "center", withPlayerId: "kaprizov" }], categories: [],
  sources: [{ playerId: "batherson", kinds: ["blended"], revisionIds: ["private-revision-id"],
    participation: [{ gameId: "game", basis: "appearance", probability: 0.5, confirmed: false }] }] };
/** Where the Planner Setup tabs led: the settings panel with one setting unfolded, Best Fit's own filters for "Filters" (TJ, December 28, 2026). Lookup only. */
const SETTING = { Workspace: "League and team", "League & Scoring": "Plan for goalies", Acquisitions: "Adds and waivers", "Lineup Locks": "Locked lineup spots" };
function openSetupTab(name: keyof typeof SETTING | "Filters") {
  if (name === "Filters") { for (const summary of screen.queryAllByText(/^(Find & filter|More)$/)) { const box = summary.closest("details"); if (box && !box.open) fireEvent.click(summary); } return; }
  openSetting(SETTING[name]);
}
/** The line on top with everything that waits behind "N more" unfolded (TJ, December 28, 2026). */
function nextSteps() {
  const more = within(screen.getByRole("group", { name: "Next step" })).queryByRole("button", { name: /^\d+ more$/ });
  if (more?.getAttribute("aria-expanded") === "false") fireEvent.click(more);
  return within(screen.getByRole("group", { name: "Next step" }));
}
/** Controls of the setting "League and team" (Refresh, Source, League name): it opens first, then the same role/name lookup. Lookup only. */
function workspaceControl(role: "button" | "combobox" | "textbox", name: string | RegExp) {
  openSetupTab("Workspace");
  return screen.getByRole(role, { name });
}
// The rules section's confirmation; an inline prompt may also offer one where selection is blocked.
const rulesConfirm = () => { return within(openSetting("Lineup changes")).getByRole("button", { name: "Confirm manual lineup settings" }); };
afterEach(() => { cleanup(); authState.session = undefined; authState.offline = false; window.history.replaceState(null, "", "/"); window.localStorage.clear(); window.sessionStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); fetchMock.mockClear(); authState.user = null; authState.teams = []; authState.preferences = []; planningState.evaluate = null; planningState.metrics = undefined; });
/** An owned Yahoo team as Supabase returns it, for the My team list (the League ID and Team ID boxes are gone, TJ 2026-12-06). */
const ownedTeam = (id: string, league: string) => ({ id, external_league_id: league, team_name: id, provider: "yahoo", team_metadata: { is_owned: true }, external_leagues: { league_name: league } });

describe("connected provider refresh lifecycle", () => {
  // Exercise both server cache configurations independently of the browser’s refresh policy.
  let dietBodies = false;
  beforeEach(() => { dietBodies = false; });
  const withDiet = async (response: Promise<unknown>) => {
    const value = await response as { json: () => Promise<Record<string, unknown>> };
    return dietBodies ? { ...value, json: async () => ({ ...await value.json(), yahooDiet: true }) } : value;
  };
  const success = (snapshot: PlanningSnapshot) => ({ ok: true, status: 200, json: async () => ({ success: true, snapshot,
    capabilities: { roster: true, availability: true, limitations: [] } }) });
  function setup(reply: (snapshot: PlanningSnapshot, read: number) => Promise<unknown> = async snapshot => success(snapshot), initiallyOnline = true, accountSnapshot = false, sharedData: (read: number) => PlanningData = () => data, accountSaves = false, manualOpponent: PlanningSnapshot["opponent"] = null, emptyIntent = false, now = new Date("2026-10-11T12:00:00Z")) {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(initiallyOnline);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    authState.user = { id: "fixture-refresh-manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", teamId: "fixture-team", leagueId: "fixture-league" };
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [player]; workspace.intent.protectedPlayerIds = [player.id];
    workspace.opponent = manualOpponent;
    workspace.intent.steps = emptyIntent ? [] : [{ id: "fixture-selected-add", type: "add", playerId: "fixture-candidate", at: `${workspace.context.startDate}T07:00:00Z`, effectiveAt: `${workspace.context.startDate}T07:00:00Z`, conditional: false, dependsOn: [] }];
    const snapshot: PlanningSnapshot = { id: "fixture-provider", context: workspace.context, players: [player], roster: workspace.roster,
      rules: workspace.rules, lockedAssignments: [], games: [], forecasts: [], realized: {}, opponent: null, evidence: {} };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    let reads = 0, sharedReads = 0;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/provider")) return withDiet(reply(snapshot, ++reads));
      if (url.endsWith("/workspace") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ data: { workspace: body.workspace, snapshot: body.snapshot, version: 1, updatedAt: body.snapshot.context.asOf } }) });
      }
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data: sharedData(++sharedReads) }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync", "rso_auto_upkeep", ...(accountSaves ? ["rso_account_save"] : [])] } }
          : { data: accountSnapshot ? { workspace, snapshot, version: 1, updatedAt: workspace.context.asOf } : null } });
    }));
    const view = render(<RosterScheduleOptimizer />);
    return { ...view, network, visibility, workspace, snapshot, reads: () => reads,
      saved: () => JSON.parse(window.localStorage.getItem(activeKey())!) };
  }
  const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const returned = async () => { fireEvent(document, new Event("visibilitychange")); await advance(); };

  describe("CW1161 R4 connected availability readiness", () => {
    const withAvailable = (snapshot: PlanningSnapshot, at: string | null = snapshot.context.asOf, available = true) => {
      snapshot.players = [...snapshot.players.filter(row => row.id !== "fhfh:77"), { ...player, id: "fhfh:77", nhlId: 77, name: "Fixture Free Agent", availability: "free_agent", eligibilityVerified: true }];
      snapshot.evidence.availability = { source: "Yahoo league ownership", asOf: at, seasonId: snapshot.context.seasonId, completeness: available ? "complete" : "partial", limitations: [] };
      return { ok: true, status: 200, json: async () => ({ success: true, snapshot, capabilities: { roster: true, availability: available, limitations: [] } }) };
    };
    const shared = (): PlanningData => ({ ...data, evidence: { schedule: { source: "fixture", asOf: "2026-10-11T12:00:00Z", seasonId: 20262027, completeness: "complete", limitations: [] } } });
    const availability = () => { nextSteps(); return screen.getByLabelText("Availability readiness"); };
    const schedule = () => screen.getByText("Schedule analysis", { exact: true }).closest("li")!;
    it.each([429, 503, 401])("does not call a failed Yahoo refresh %i Ready or change independent schedule readiness", async code => {
      const reason = code === 429 ? "Yahoo asked us to slow down." : code === 401 ? "Reconnect Yahoo." : "Yahoo snapshot temporarily unavailable.";
      const state = setup(async (snapshot, read) => read === 1 ? withAvailable(snapshot) : ({ ok: false, status: code,
        json: async () => ({ success: false, code: code === 429 ? "yahoo_rate_limited" : code === 401 ? "yahoo_reauth_required" : undefined, retryAfterSeconds: code === 429 ? 3600 : undefined, error: reason }) }), true, false, shared);
      await advance();
      expect(availability().textContent).toContain("Ready");
      await advance(5 * 60_000);
      fireEvent.click(workspaceControl("button", "Refresh provider")); await advance();
      expect(state.reads()).toBe(2);
      expect(availability().textContent).toContain("Waiting");
      expect(schedule().textContent).toContain("Ready");
    });
    it("does not call a pending refresh Ready and returns only on success", async () => {
      let release: undefined | (() => void);
      const state = setup(async (snapshot, read) => read === 1 ? withAvailable(snapshot) : new Promise(resolve => { release = () => resolve(withAvailable(snapshot)); }), true, false, shared);
      await advance(); expect(availability().textContent).toContain("Ready");
      await advance(5 * 60_000); fireEvent.click(workspaceControl("button", "Refresh provider")); await advance();
      expect(state.reads()).toBe(2); expect(availability().textContent).toContain("Waiting");
      expect(schedule().textContent).toContain("Ready");
      release!(); await advance(); expect(availability().textContent).toContain("Ready");
    });
    it("does not call an older viewed account save Ready", async () => {
      setup(async snapshot => withAvailable(snapshot), true, true, shared);
      await advance(); expect(availability().textContent).toContain("Ready");
      fireEvent.click(screen.getByRole("button", { name: "View account save" })); await advance();
      expect(availability().textContent).toContain("Waiting");
    });
    it("does not call partly loaded ownership Ready", async () => {
      setup(async snapshot => withAvailable(snapshot, snapshot.context.asOf, false), true, false, shared);
      await advance(); expect(availability().textContent).toContain("Waiting");
    });
    it.each([
      ["2026-10-11T12:00:00Z", /last Yahoo update 8:00 AM/i],
      ["2026-10-10T12:00:00Z", /last Yahoo update Oct 10, 2026, 8:00 AM/i],
      [null, null],
    ] as const)("shows only the already loaded availability timestamp (%s), no extra provider read or age limit", async (at, message) => {
      const state = setup(async snapshot => withAvailable(snapshot, at), true, false, shared);
      await advance(); expect(availability().textContent).toContain("Ready");
      if (message) expect(availability().textContent).toMatch(message);
      else expect(availability().textContent).not.toContain("last Yahoo update");
      await advance(8 * 60 * 60_000); expect(state.reads()).toBe(1);
      expect(availability().textContent).toContain("Ready");
      if (message) expect(availability().textContent).toMatch(message);
    });
  });

  describe("lineup goal in a persisted Yahoo points league", () => {
    const goalButtons = () => {
      const goal = screen.getByRole("group", { name: "Lineup goal" });
      return { starts: within(goal).getByRole("button", { name: "Most starts" }) as HTMLButtonElement,
        points: within(goal).getByRole("button", { name: "Best projected points" }) as HTMLButtonElement };
    };
    const storedObjective = () => JSON.parse(window.localStorage.getItem(activeKey())!).intent.objective;
    const realPlanner = async (dropForecasts = false) => {
      const { scenario, fixturePolicy } = await import("lib/rosterScheduleOptimizer/objectiveSwitchScenario.fixture");
      const rsoPolicy = await import("lib/player-forecasts/rsoUsePolicy");
      vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixturePolicy);
      planningState.evaluate = (snapshot, intent) => {
        const week = scenario();
        return planRoster({ ...week, id: snapshot.id, forecasts: dropForecasts ? [] : week.forecasts }, intent, { maxSteps: 0 });
      };
    };
    it("switches points -> starts -> points, and back to points after a reload", async () => {
      await realPlanner();
      const view = setup(undefined, true, false, () => data, false, null, true);
      await advance();
      expect(goalButtons().points.getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(goalButtons().starts);
      await advance();
      expect(storedObjective()).toBe("agp");
      expect(goalButtons().starts.getAttribute("aria-pressed")).toBe("true");
      expect(goalButtons().points.disabled).toBe(false);
      view.unmount();
      render(<RosterScheduleOptimizer />); // reload: the league comes back saved on Most starts
      await advance();
      expect(goalButtons().starts.getAttribute("aria-pressed")).toBe("true");
      expect(goalButtons().points.disabled).toBe(false);
      fireEvent.click(goalButtons().points);
      await advance();
      expect(storedObjective()).toBe("outcome");
      expect(goalButtons().points.getAttribute("aria-pressed")).toBe("true");
    });
    it("re-plans Most starts -> Best projected points -> Most starts from the projections, not just the pressed button", async () => {
      await realPlanner();
      const seen: Array<PlanIntent["objective"]> = [];
      const evaluate = planningState.evaluate!;
      planningState.evaluate = (snapshot, intent) => { seen.push(intent.objective); return evaluate(snapshot, intent); };
      const view = setup(undefined, true, false, () => data, false, null, true);
      await advance();
      const brokers = vi.mocked(yahooPlanningReadBroker).mock.calls.length;
      const compare = () => screen.getByLabelText("Lineup comparison");
      const selected = () => compare().querySelector("p[data-selected='true']")!.textContent;
      const matchup = () => screen.getByRole("region", { name: "Matchup" }).textContent ?? "";
      const expectPlan = (objective: "agp" | "outcome") => {
        expect(seen.at(-1)).toBe(objective);
        // Both rows are priced from the fixture's projections; the selected row follows the goal.
        expect(compare().textContent).toContain("Most starts 2 GP + 1.8 proj. G starts · -3 pts");
        expect(compare().textContent).toContain("Best projected points 2 GP · 3 pts");
        expect(selected()).toBe(objective === "agp" ? "Most starts 2 GP + 1.8 proj. G starts · -3 pts" : "Best projected points 2 GP · 3 pts");
        expect(matchup()).toContain(objective === "agp" ? "Selected plan2 active games, 1.8 projected goalie starts · -3 projected" : "Selected plan2 active games · 3 projected");
        expect(document.body.textContent).not.toContain("Lineup by schedule capacity");
      };
      for (const objective of ["agp", "outcome", "agp"] as const) {
        fireEvent.click(objective === "agp" ? goalButtons().starts : goalButtons().points);
        await advance();
        expect(storedObjective()).toBe(objective);
        expectPlan(objective);
      }
      expect(vi.mocked(yahooPlanningReadBroker).mock.calls).toHaveLength(brokers);
      view.unmount();
      render(<RosterScheduleOptimizer />); // reload: saved on Most starts, then the same round trip
      await advance();
      expectPlan("agp");
      for (const objective of ["outcome", "agp"] as const) {
        fireEvent.click(objective === "agp" ? goalButtons().starts : goalButtons().points);
        await advance();
        expectPlan(objective);
      }
    });
    it("keeps the switch working for an account-saved league across a reload and a Refresh provider", async () => {
      await realPlanner();
      const view = setup(undefined, true, true, () => data, true, null, true);
      await advance();
      fireEvent.click(goalButtons().starts);
      await advance();
      expect(storedObjective()).toBe("agp");
      view.unmount();
      render(<RosterScheduleOptimizer />); // reload with the account copy present
      await advance();
      expect(goalButtons().starts.getAttribute("aria-pressed")).toBe("true");
      expect(goalButtons().points.disabled).toBe(false);
      const reads = view.reads();
      fireEvent.click(workspaceControl("button", "Refresh provider"));
      await advance();
      expect(view.reads()).toBe(reads + 1);
      expect(storedObjective()).toBe("agp"); // a provider refresh keeps the saved goal
      expect(goalButtons().starts.getAttribute("aria-pressed")).toBe("true");
      expect(goalButtons().points.disabled).toBe(false);
      fireEvent.click(goalButtons().points);
      await advance();
      expect(storedObjective()).toBe("outcome");
      expect(goalButtons().points.getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(workspaceControl("button", "Refresh provider"));
      await advance();
      expect(storedObjective()).toBe("outcome");
      expect(goalButtons().points.getAttribute("aria-pressed")).toBe("true");
    });
    it("holds a viewed account save on its saved Most starts with the reason, and switches once the manager continues manually", async () => {
      await realPlanner();
      const view = setup(undefined, true, true, () => data, true, null, true);
      await advance();
      view.workspace.intent = { ...view.workspace.intent, objective: "agp" }; // the account copy holds Most starts
      view.unmount();
      render(<RosterScheduleOptimizer />);
      await advance();
      // A reload keeps the local goal; the account copy never replaces it silently.
      expect(goalButtons().points.getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "View account save" }));
      await advance();
      const reason = "Saved inputs are read-only. Continue manually to change the lineup goal.";
      expect(goalButtons().starts.getAttribute("aria-pressed")).toBe("true");
      for (const button of Object.values(goalButtons())) {
        expect(button.disabled).toBe(true);
        expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(reason);
      }
      fireEvent.click(screen.getByRole("button", { name: "Continue manually" }));
      await advance();
      expect([goalButtons().starts.disabled, goalButtons().points.disabled]).toEqual([false, false]);
      fireEvent.click(goalButtons().points);
      await advance();
      expect(storedObjective()).toBe("outcome");
      cleanup();
      render(<RosterScheduleOptimizer />);
      await advance();
      expect(goalButtons().points.getAttribute("aria-pressed")).toBe("true");
    });
    const lockAccess = (state: "access read fails" | "access read is pending" | "sync is not granted") => {
      const base = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation((url, init) => !String(url).endsWith("/access") ? base(url, init)
        : state === "access read fails" ? Promise.reject(new TypeError("Failed to fetch"))
          : state === "access read is pending" ? new Promise(() => undefined)
            : Promise.resolve({ ok: true, json: async () => ({ data: { eligible: false, capabilities: [] } }) } as Response));
      return () => vi.mocked(fetch).mockImplementation(base);
    };
    const sideEffects = () => ({ provider: vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/provider")).length,
      workspaceWrites: vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).endsWith("/workspace") && (init as RequestInit | undefined)?.method === "PUT").length,
      yahooReads: vi.mocked(yahooPlanningReadBroker).mock.calls.length });
    it.each(["access read fails", "access read is pending", "sync is not granted"] as const)(
      "when the %s, a league saved on Most starts still switches its goal locally, with no Yahoo read, and keeps everything else read-only", async state => {
      await realPlanner();
      const view = setup(undefined, true, false, () => data, false, null, true);
      await advance();
      fireEvent.click(goalButtons().starts);
      await advance();
      expect(storedObjective()).toBe("agp");
      view.unmount();
      const restore = lockAccess(state);
      render(<RosterScheduleOptimizer />);
      await advance();
      const before = sideEffects();
      expect(goalButtons().starts.getAttribute("aria-pressed")).toBe("true");
      expect([goalButtons().starts.disabled, goalButtons().points.disabled]).toEqual([false, false]);
      expect(goalButtons().points.hasAttribute("aria-describedby")).toBe(false);
      for (const objective of ["outcome", "agp", "outcome"] as const) {
        fireEvent.click(objective === "outcome" ? goalButtons().points : goalButtons().starts);
        await advance();
        expect(storedObjective()).toBe(objective);
        expect((objective === "outcome" ? goalButtons().points : goalButtons().starts).getAttribute("aria-pressed")).toBe("true");
      }
      expect(sideEffects()).toEqual(before); // no provider refresh, Yahoo planning read or account write
      expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
      expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(true);
      cleanup();
      render(<RosterScheduleOptimizer />); // reload, access still locked
      await advance();
      expect(goalButtons().points.getAttribute("aria-pressed")).toBe("true");
      cleanup();
      restore(); // provider access recovers
      render(<RosterScheduleOptimizer />);
      await advance();
      expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(false);
      expect(goalButtons().points.getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(goalButtons().starts);
      await advance();
      expect(storedObjective()).toBe("agp");
      fireEvent.click(goalButtons().points);
      await advance();
      expect(storedObjective()).toBe("outcome");
    });
    it("uses one authenticated planning read on reload and clears its election when access is lost", async () => {
      await realPlanner();
      const view = setup(undefined, true, false, () => data, false, null, true);
      await advance();
      view.unmount();
      const fetches = vi.mocked(fetch).mock.calls.length, brokers = vi.mocked(yahooPlanningReadBroker).mock.calls.length;
      render(<RosterScheduleOptimizer />);
      await advance();
      // The adapter fixture serves both modes from /data; the broker counts authenticated reads.
      expect(vi.mocked(fetch).mock.calls.slice(fetches).filter(([url]) => String(url).includes("/data?")).length).toBe(2);
      expect(vi.mocked(yahooPlanningReadBroker).mock.calls.length - brokers).toBe(1);
      const previousFetch = vi.mocked(fetch).getMockImplementation()!;
      let eligible = false;
      vi.mocked(fetch).mockImplementation((url, init) => String(url).endsWith("/access")
        ? Promise.resolve({ ok: true, json: async () => ({ data: { eligible, capabilities: eligible ? ["rso_sync"] : [] } }) } as Response)
        : previousFetch(url, init));
      const refresh = () => workspaceControl("button", "Refresh provider") as HTMLButtonElement;
      await returned();
      expect(refresh().disabled).toBe(true);
      eligible = true;
      await returned();
      expect(refresh().disabled).toBe(false);
      expect(vi.mocked(yahooPlanningReadBroker).mock.calls.length - brokers).toBe(1);
      fireEvent.click(refresh());
      await advance();
      expect(vi.mocked(yahooPlanningReadBroker).mock.calls.length - brokers).toBe(2);
    });
    it("with access locked and no usable projections, Most starts stays available and points stays blocked with the projection reason", async () => {
      await realPlanner(true);
      const view = setup(undefined, true, false, () => data, false, null, true);
      await advance();
      view.unmount();
      lockAccess("sync is not granted");
      render(<RosterScheduleOptimizer />);
      await advance();
      const { starts, points } = goalButtons();
      expect([starts.disabled, points.disabled]).toEqual([false, true]);
      expect(document.getElementById(points.getAttribute("aria-describedby")!)?.textContent).toBe("Needs usable projections for at least part of your lineup");
    });
    it("says when Best projected points was chosen but the plan shown is the Most starts schedule fallback", async () => {
      await realPlanner();
      const view = setup(undefined, true, false, () => data, false, null, true);
      await advance();
      fireEvent.click(goalButtons().points); // already the shown goal; makes the request explicit
      fireEvent.click(goalButtons().starts); await advance();
      fireEvent.click(goalButtons().points); await advance();
      expect(storedObjective()).toBe("outcome");
      expect(screen.queryByText(/This is a Most starts schedule plan/)).toBeNull();
      view.unmount();
      await realPlanner(true); // the retained inputs lose every usable projection
      render(<RosterScheduleOptimizer />);
      await advance();
      expect(storedObjective()).toBe("outcome");
      expect(goalButtons().starts.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByText(/^You chose Best projected points\. This is a Most starts schedule plan/).textContent).toContain("missing projections are not counted as zero");
      expect(within(screen.getByLabelText("Lineup comparison")).getByText(/Best projected points/).textContent).not.toMatch(/\d+(\.\d+)? pts/);
    });
    it("keeps Best projected points blocked, with the projection reason, when nothing in the lineup is priced", async () => {
      await realPlanner(true);
      setup(undefined, true, false, () => data, false, null, true);
      await advance();
      const { starts, points } = goalButtons();
      expect(starts.getAttribute("aria-pressed")).toBe("true");
      expect([starts.disabled, points.disabled]).toEqual([false, true]);
      expect(starts.hasAttribute("aria-describedby")).toBe(false);
      expect(points.title).toBe("Needs usable projections for at least part of your lineup");
      expect(document.getElementById(points.getAttribute("aria-describedby")!)?.textContent).toBe(points.title);
    });
  });

  it("moves the plan-from slider within the read week without any Yahoo read; a new end date still refreshes", async () => {
    const evaluated: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { evaluated.push(snapshot); return planRoster(snapshot, intent); };
    const view = setup(undefined, true, false, () => data, false, null, true, MIDWEEK); // Wednesday 10-14.
    await advance();
    expect(view.reads()).toBe(1);
    const calls = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    const before = calls().length, brokers = vi.mocked(yahooPlanningReadBroker).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "By position" }));
    const slider = () => screen.getByRole("slider", { name: "Plan from day" }) as HTMLInputElement;
    for (const index of ["3", "5"]) { // Thursday, then Saturday.
      fireEvent.pointerDown(slider()); fireEvent.change(slider(), { target: { value: index } }); fireEvent.pointerUp(slider());
      await advance(5000);
    }
    expect(evaluated.at(-1)?.context.startDate).toBe("2026-10-17");
    const moved = calls().slice(before);
    expect(moved.filter(url => url.endsWith("/provider") || url.includes("yahoo-current-data") || url.includes("/workspace"))).toEqual([]);
    expect(moved.filter(url => url.includes("/data?")).map(url => new URL(url, "http://localhost").searchParams.get("startDate")))
      .toEqual(["2026-10-15", "2026-10-17"]);
    // No private Yahoo planning read is set up for a slider-narrowed range.
    expect(vi.mocked(yahooPlanningReadBroker).mock.calls.slice(brokers)).toEqual([]);
    expect(view.reads()).toBe(1);
    fireEvent.change(screen.getByLabelText("Through"), { target: { value: "2026-10-17" } });
    await advance();
    expect(view.reads()).toBe(2);
  });

  it.each([["refused", 400, "Yahoo refused the date."], ["empty", 409, "Yahoo returned an empty roster for this team today."], ["for another day", 503, "Yahoo snapshot is temporarily unavailable."]])(
    "plans on no Yahoo locks, availability or drops when the first read is %s", async (_label, status, error) => {
    const seen: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { seen.push(snapshot); return planRoster(snapshot, intent); };
    const view = setup(async () => ({ ok: false, status, json: async () => ({ success: false, error }) }));
    await advance();
    expect(view.reads()).toBeGreaterThan(0);
    expect(screen.getAllByText(new RegExp(error.slice(0, 20))).length).toBeGreaterThan(0);
    const last = seen.at(-1)!;
    expect(last.lockedAssignments).toEqual([]);
    expect(last.players.every(row => row.availability === "unknown" && row.canDrop === null)).toBe(true);
    expect(last.evidence.roster?.completeness).not.toBe("complete");
    for (const button of screen.queryAllByRole("button", { name: "Select add" })) expect((button as HTMLButtonElement).disabled).toBe(true);
    // Nothing tried a second date behind the manager's back, and the saved scenario is still there.
    const asked = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/provider")).map(([, init]) => JSON.parse(String(init?.body)));
    expect(new Set(asked.map(body => `${body.startDate}..${body.endDate}`)).size).toBe(1);
    expect(view.saved().intent.steps).toHaveLength(1);
  });

  it("retains the displayed plan after catalog expiry until one explicit shared read", async () => {
    const evaluated: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => {
      evaluated.push(snapshot);
      const result = planRoster(snapshot, intent);
      return { ...result, selected: { ...result.selected, projectedValue: snapshot.baselineSources?.length ? 22 : null } };
    };
    const rate = { kind: "baseline" as const, sourceId: "original-rate", policyVersion: "fixture", released: true,
      playerId: 1, nhlPlayerId: 1, seasonId: 20262027, teamId: 1, targetKey: "GOALS", unit: "count" as const,
      basis: "per_appearance" as const, mean: 1, participationIntegrated: false, cutoffAt: "2026-10-11T10:00:00Z",
      issuedAt: "2026-10-11T11:00:00Z", expiresAt: "2026-10-11T13:00:00Z", catalogExpiresAt: "2026-10-11T12:00:01Z",
      sourceWatermark: "original", scheduleRevision: "original", rosterRevision: "original" };
    const view = setup(undefined, true, false, () => ({ ...data, baselineSources: [rate] }));
    await advance();
    const saved = window.localStorage.getItem(activeKey()), calls = vi.mocked(fetch).mock.calls.length;
    expect(evaluated.at(-1)?.baselineSources).toEqual([rate]);
    const summary = screen.getByRole("region", { name: "Plan summary" }).textContent;
    expect(summary).toContain("Projected points22");
    const brokers = vi.mocked(yahooPlanningReadBroker).mock.calls.length;
    await advance(1000);
    expect(evaluated.at(-1)?.baselineSources).toEqual([rate]);
    expect(screen.getByRole("region", { name: "Plan summary" }).textContent).toBe(summary);
    const reload = screen.getByRole("button", { name: "Reload projections" });
    expect(reload.closest('[role="status"]')?.textContent).toContain("Out of date. Reload projections before using this plan.");
    expect(vi.mocked(fetch).mock.calls).toHaveLength(calls);
    fireEvent.click(reload);
    await advance();
    expect(evaluated.at(-1)?.context.asOf).toBe("2026-10-11T12:00:01.000Z");
    expect(evaluated.at(-1)?.baselineSources).toEqual([]);
    expect(screen.getByRole("region", { name: "Plan summary" }).textContent).not.toContain("Projected points22");
    expect(screen.queryByText("Out of date. Reload projections before using this plan.")).toBeNull();
    expect(view.snapshot.context.asOf).toBe("2026-10-11T12:00:00.000Z");
    expect(window.localStorage.getItem(activeKey())).toBe(saved);
    expect(vi.mocked(fetch).mock.calls).toHaveLength(calls + 1);
    expect(vi.mocked(yahooPlanningReadBroker).mock.calls).toHaveLength(brokers);
    expect(view.reads()).toBe(1);
  });

  it.each([false, true])("recovers a held-open expired catalog after a failed shared reload without changing selected intent (newer notice: %s)", async newerNotice => {
    const evaluated: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { evaluated.push(snapshot); return planRoster(snapshot, intent); };
    const originalRate = { kind: "baseline" as const, sourceId: "synthetic-original-rate", policyVersion: "fixture",
      released: true, playerId: 1, nhlPlayerId: 1, seasonId: 20262027, teamId: 1, targetKey: "GOALS",
      unit: "count" as const, basis: "per_appearance" as const, mean: 1, participationIntegrated: false,
      cutoffAt: "2026-10-11T10:00:00Z", issuedAt: "2026-10-11T11:00:00Z", expiresAt: "2026-10-11T13:00:00Z",
      catalogExpiresAt: "2026-10-11T12:00:01Z", sourceWatermark: "original", scheduleRevision: "original", rosterRevision: "original" };
    const replacement = { ...originalRate, sourceId: "synthetic-replacement-rate", mean: 0,
      issuedAt: "2026-10-11T12:00:01Z", catalogExpiresAt: "2026-10-11T12:05:00Z", sourceWatermark: "replacement" };
    let sharedReads = 0, failRead = false;
    const state = setup(undefined, true, false, read => {
      sharedReads = read;
      if (failRead) throw new Error("Synthetic shared replacement unavailable");
      return { ...data, baselineSources: [Date.now() < Date.parse(replacement.issuedAt) ? originalRate : replacement], forecastManifest: {
        version: "planning-forecasts-v1", id: "synthetic-replacement-manifest", seasonId: 20262027,
        asOf: new Date().toISOString(), scheduleRevision: "synthetic", rosterRevision: "synthetic",
        issuedRevisionIds: [], baselineChecksum: "replacement", requiredOpportunities: 0,
        forecastedOpportunities: 0, exclusionCounts: {},
      } };
    });
    state.snapshot.baselineSources = [originalRate];
    const originalBytes = JSON.stringify(state.snapshot);
    await advance();
    const saved = JSON.stringify(state.saved()), originalReads = sharedReads;
    failRead = true;
    await advance(1000);
    expect(sharedReads).toBe(originalReads);
    fireEvent.click(screen.getByRole("button", { name: "Reload projections" }));
    await advance();
    expect(sharedReads).toBe(originalReads + 1);
    expect(evaluated.at(-1)?.baselineSources).toEqual([]);
    expect(evaluated.at(-1)?.forecasts).toEqual([]);
    expect(screen.getAllByText("Synthetic shared replacement unavailable").length).toBeGreaterThan(0);
    failRead = false;
    openSetting("Schedule and forecasts"); fireEvent.click(screen.getByRole("button", { name: "Reload shared forecasts" }));
    if (newerNotice) { fireEvent.click(screen.getByText("Download planning data")); fireEvent.click(screen.getByRole("button", { name: "Download data" })); }
    await advance();
    expect(sharedReads).toBe(originalReads + 2);
    expect(evaluated.at(-1)?.baselineSources).toEqual([replacement]);
    expect(evaluated.at(-1)?.forecastManifest?.id).toBe("synthetic-replacement-manifest");
    expect(screen.queryByText("Synthetic shared replacement unavailable")).toBeNull();
    if (newerNotice) expect(screen.getAllByText(/^(Download started|Couldn't download the data)/).length).toBeGreaterThan(0);
    const replacementId = evaluated.at(-1)?.id;
    await advance(1);
    expect(evaluated.at(-1)?.id).toBe(replacementId);
    expect(state.reads()).toBe(1);
    expect(JSON.stringify(state.saved())).toBe(saved);
    expect(JSON.stringify(state.snapshot)).toBe(originalBytes);
  });

  it("keeps remaining schedule scope fixed across an expiry render after midnight until explicit refresh", async () => {
    planningState.evaluate = (snapshot, intent) => planRoster(snapshot, intent);
    const state = setup();
    state.snapshot.baselineSources = [{ kind: "baseline", sourceId: "original-clock", policyVersion: "fixture",
      released: true, playerId: 1, nhlPlayerId: 1, seasonId: state.workspace.context.seasonId, teamId: 1,
      targetKey: "GOALS", unit: "count", basis: "per_appearance", mean: 1, participationIntegrated: false,
      cutoffAt: "2026-10-11T10:00:00Z", issuedAt: "2026-10-11T11:00:00Z",
      expiresAt: "2026-10-11T13:00:00Z", catalogExpiresAt: "2026-10-11T12:00:01Z",
      sourceWatermark: "original", scheduleRevision: "original", rosterRevision: "original" }];
    await advance();
    const latest = () => vi.mocked(useCanonicalSchedule).mock.calls.filter(call => call[4]?.source === "cache").at(-1)!;
    const originalDates = [...latest()[0]], originalSources = JSON.stringify(state.snapshot.baselineSources);
    expect(originalDates.length).toBeGreaterThan(0);
    expect(latest()[5]).toBe(0);
    const saved = window.localStorage.getItem(activeKey()), calls = vi.mocked(fetch).mock.calls.length;
    vi.setSystemTime(new Date("2026-10-12T12:00:00Z"));
    await advance(1000);
    expect(latest()[0]).toEqual(originalDates);
    expect(latest()[5]).toBe(0);
    expect(vi.mocked(fetch).mock.calls).toHaveLength(calls);
    expect(window.localStorage.getItem(activeKey())).toBe(saved);
    expect(JSON.stringify(state.snapshot.baselineSources)).toBe(originalSources);
    openSetting("Schedule and forecasts"); fireEvent.click(screen.getByRole("button", { name: "Reload shared forecasts" }));
    await advance();
    expect(latest()[0]).not.toEqual(originalDates);
    expect(latest()[5]).toEqual(expect.any(String));
    expect(state.reads()).toBe(1);
  });

  it("exports loaded provider evidence without requests or saved-plan changes", async () => {
    const view = setup(); await advance();
    vi.stubGlobal("Blob", NodeBlob);
    let exported: NodeBlob | null = null;
    const NativeURL = URL;
    const revoke = vi.fn();
    vi.stubGlobal("URL", class extends NativeURL {
      static createObjectURL(blob: Blob) { exported = blob as unknown as NodeBlob; return "blob:planning-evidence"; }
      static revokeObjectURL = revoke;
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const before = JSON.stringify(view.saved());
    const calls = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(screen.getByText("Download planning data"));
    fireEvent.click(screen.getByRole("button", { name: "Download data" }));
    const payload = JSON.parse(await exported!.text());
    expect(payload.version).toBe("rso-planning-evidence-v1");
    expect(payload.providerSnapshot).toEqual(view.snapshot);
    expect(payload.snapshot.context.asOf).toBe(view.snapshot.context.asOf);
    expect(payload.intent).toEqual(view.workspace.intent);
    expect(payload).not.toHaveProperty("access_token");
    expect(vi.mocked(fetch).mock.calls).toHaveLength(calls);
    expect(JSON.stringify(view.saved())).toBe(before);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:planning-evidence");
    expect(screen.getByText("Download started. Check that the file saved.")).toBeTruthy();
  });

  it.each([null, { GOALS: 3 }])("preserves provider remaining %j when manual opponent remaining has no override", async remaining => {
    const evaluated: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { evaluated.push(snapshot); return planRoster(snapshot, intent); };
    setup(async snapshot => {
      snapshot.opponent = { roster: [], realized: {}, remaining };
      return success(snapshot);
    }, true, false, () => data, false, { roster: [], realized: {}, remaining: null });
    await advance();
    expect(evaluated.at(-1)?.opponent?.remaining).toEqual(remaining);
  });

  it("applies actual GOALS inputs to connected category results without changing provider evidence", async () => {
    const evaluated: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { evaluated.push(snapshot); return planRoster(snapshot, intent); };
    const scheduleEvidence = { schedule: { source: "Synthetic complete fixture calendar", asOf: "2026-10-11T12:00:00Z",
      seasonId: 20262027, completeness: "complete" as const, limitations: [] } };
    const state = setup(async snapshot => {
      snapshot.rules.scoring = { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }] };
      const gameDate = snapshot.context.endDate, scheduledAt = `${gameDate}T20:00:00Z`;
      snapshot.players = [{ ...player, nhlTeamId: 1, rosterRevision: "fixture-roster", eligibilityVerified: true }];
      snapshot.games = [{ id: "category-game", date: gameDate, startsAt: scheduledAt,
        scheduleRevision: "fixture-schedule", teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }];
      snapshot.forecasts = [{ playerId: player.id, gameId: "category-game", stats: { GOALS: 1 },
        conditioning: "unconditional", sourceKind: "detailed", sourceWatermark: "synthetic-only",
        cutoffAt: snapshot.context.asOf, issuedAt: snapshot.context.asOf, expiresAt: scheduledAt,
        revisionId: "fixture-revision", modelVersion: "fixture", startProbability: null, confirmedStart: false,
        allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, limitations: [],
        issuedContext: { version: "forge-issued-context-v1", playerId: player.id, gameId: "category-game",
          nhlPlayerId: 1, teamId: 1, seasonId: 20262027, scheduledAt,
          scheduleRevision: "fixture-schedule", rosterRevision: "fixture-roster", observedAt: snapshot.context.asOf,
          scheduleSourceUpdatedAt: snapshot.context.asOf, scheduleFetchedAt: snapshot.context.asOf,
          identityUpdatedAt: snapshot.context.asOf, membershipCreatedAt: ["2026-09-01T00:00:00Z"] } }];
      snapshot.opponent = { roster: [{ playerId: "provider-opponent", position: "active" }], realized: { GOALS: 2 }, remaining: { GOALS: 3 } };
      snapshot.evidence = scheduleEvidence;
      return success(snapshot);
    }, true, false, () => ({ ...data, forecasts: state?.snapshot.forecasts ?? [], evidence: scheduleEvidence }), false, null, true);
    await advance();
    const beforeId = evaluated.at(-1)!.id;
    fireEvent.click(screen.getAllByRole("button", { name: "Matchup" })[0]);
    const matchup = screen.getByRole("region", { name: /^Matchup$/ });
    const guide = () => within(matchup).getByRole("article", { name: "G guide" }).textContent;
    // The provider sent the opponent's goals but not the manager's: missing, not zero.
    expect(guide()).toMatch(/^GNot clear— v 5Your total so far is missing/);
    fireEvent.click(screen.getByText("Matchup totals"));
    fireEvent.click(screen.getByRole("button", { name: "Add opponent totals" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Add statistic" })[0]);
    const ownKey = screen.getByLabelText("Your totals so far statistic STAT");
    fireEvent.change(ownKey, { target: { value: "GOALS" } }); fireEvent.blur(ownKey);
    await advance();
    fireEvent.change(screen.getByLabelText("Your totals so far GOALS total"), { target: { value: "8" } });
    await advance();
    expect(guide()).toMatch(/^GDefend9 v 5Ahead by 4\./);
    fireEvent.click(screen.getAllByRole("button", { name: "Add statistic" })[1]);
    const opponentKey = screen.getByLabelText("Opponent totals so far statistic STAT");
    fireEvent.change(opponentKey, { target: { value: "GOALS" } }); fireEvent.blur(opponentKey);
    await advance();
    fireEvent.change(screen.getByLabelText("Opponent totals so far GOALS total"), { target: { value: "9" } });
    await advance();
    expect(guide()).toMatch(/^GConcede9 v 12Behind by 3\./);
    expect(evaluated.at(-1)?.realized).toEqual({ GOALS: 8 });
    expect(evaluated.at(-1)?.opponent).toEqual({ roster: state.snapshot.opponent!.roster,
      realized: { GOALS: 9 }, remaining: { GOALS: 3 } });
    expect(evaluated.at(-1)?.id).not.toBe(beforeId);
    expect(state.snapshot.realized).toEqual({});
    expect(state.snapshot.opponent!.realized).toEqual({ GOALS: 2 });
    expect(state.snapshot.opponent!.remaining).toEqual({ GOALS: 3 });
  });

  it("reloads a connected roster's shared forecasts without refreshing provider authority or changing intent", async () => {
    const evaluated: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { evaluated.push(snapshot); return planRoster(snapshot, intent); };
    const fixtureForecast: GameForecast = { playerId: player.id, gameId: "fixture-game", conditioning: "unconditional",
      stats: { GOALS: 7 }, revisionId: "synthetic-revision", issuedAt: "2026-10-11T12:00:30Z", modelVersion: "synthetic",
      startProbability: null, confirmedStart: false, limitations: ["Synthetic fixture only"] };
    let sharedReads = 0, failRead = false;
    const state = setup(undefined, true, false, read => {
      sharedReads = read;
      if (failRead) throw new Error("Synthetic shared read failure");
      return { ...data, forecasts: read > 1 ? [fixtureForecast] : [], forecastManifest: {
        version: "planning-forecasts-v1", id: `synthetic-${read}`, seasonId: 20262027, asOf: new Date().toISOString(),
        scheduleRevision: "synthetic", rosterRevision: "synthetic", issuedRevisionIds: read > 1 ? [fixtureForecast.revisionId] : [],
        baselineChecksum: null, requiredOpportunities: 1, forecastedOpportunities: read > 1 ? 1 : 0, exclusionCounts: {},
      } };
    });
    await advance();
    expect(state.reads()).toBe(1);
    const original = state.saved(), initialReads = sharedReads;
    expect(vi.mocked(useCanonicalSchedule).mock.calls.filter(call => call[4]?.source === "cache").at(-1)?.[5]).toBe(0);
    await advance(60_000);
    expect(vi.mocked(useCanonicalSchedule).mock.calls.filter(call => call[4]?.source === "cache").at(-1)?.[5]).toBe(0);
    openSetting("Schedule and forecasts"); fireEvent.click(screen.getByRole("button", { name: "Reload shared forecasts" }));
    await advance();
    expect(vi.mocked(useCanonicalSchedule).mock.calls.filter(call => call[4]?.source === "cache").at(-1)?.[5]).toEqual(expect.any(String));
    expect(sharedReads).toBe(initialReads + 1);
    expect(evaluated.at(-1)?.forecastManifest?.id).toBe(`synthetic-${initialReads + 1}`);
    expect(evaluated.at(-1)?.forecasts).toEqual([fixtureForecast]);
    expect(evaluated.at(-1)?.roster).toEqual(state.snapshot.roster);
    expect(evaluated.at(-1)?.games).toEqual(state.snapshot.games);
    expect(evaluated.at(-1)?.evidence.roster).toBe(state.snapshot.evidence.roster);
    expect(state.reads()).toBe(1);
    expect(state.saved().intent).toEqual(original.intent);
    expect(state.saved().rules).toEqual(original.rules);
    expect(state.saved().lockedAssignments).toEqual(original.lockedAssignments);
    expect(screen.queryByRole("button", { name: "Reload schedule data" })).toBeNull();
    expect(screen.queryByRole("button", { name: "About reloading shared forecasts" })).toBeNull();
    failRead = true;
    openSetting("Schedule and forecasts"); fireEvent.click(screen.getByRole("button", { name: "Reload shared forecasts" }));
    await advance();
    expect(sharedReads).toBe(initialReads + 2);
    expect(evaluated.at(-1)?.forecastManifest).toBeUndefined();
    expect(evaluated.at(-1)?.forecasts).toEqual([]);
    expect(evaluated.at(-1)?.games).toEqual(state.snapshot.games);
    expect(state.reads()).toBe(1);
    expect(state.saved().intent).toEqual(original.intent);
  });

  it("passes the shared participation catalog through manual evaluation and save validation", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-15T12:00:00Z"));
    const workspace = defaultWorkspace(new Date("2026-10-15T12:00:00Z"));
    localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const catalog = [{ playerId: 1, nhlPlayerId: 1, seasonId: workspace.context.seasonId, gameId: 31, teamId: 6,
      basis: "appearance" as const, probability: 0.5, revisionId: "synthetic-participation", released: true,
      scheduleRevision: "synthetic-schedule", rosterRevision: "synthetic-roster", issuedAt: workspace.context.asOf,
      cutoffAt: workspace.context.asOf, expiresAt: "2026-10-20T00:00:00Z",
      allowedUses: { assignment: true, totals: false, comparison: false, conditionalTieBreak: true } }];
    const snapshots: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { snapshots.push(snapshot); return planRoster(snapshot, intent); };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes("/data?")
      ? { success: true, data: { ...data, participationSources: catalog } }
      : url.endsWith("/access") ? { data: { eligible: false, capabilities: [] } } : { data: null } })));
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(snapshots.at(-1)?.participationSources).toEqual(catalog));
    const parsed = saveWorkspaceSchema.safeParse({ workspace: { ...JSON.parse(localStorage.getItem(activeKey())!), context: snapshots.at(-1)!.context }, snapshot: snapshots.at(-1), expectedVersion: null });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.snapshot?.participationSources).toEqual(catalog);
      expect(parsed.data.snapshot?.participationSources?.[0].allowedUses?.totals).toBe(false);
    }
  });

  it("saves a shared-reloaded connected workspace with coherent evaluation time and unchanged manager/provider state", async () => {
    const state = setup(async snapshot => {
      snapshot.evidence.roster = { source: "Synthetic provider", asOf: snapshot.context.asOf,
        seasonId: snapshot.context.seasonId, completeness: "complete", limitations: [] };
      return success(snapshot);
    }, true, false, read => ({ ...data, forecastManifest: {
      version: "planning-forecasts-v1", id: `synthetic-${read}`, seasonId: 20262027, asOf: new Date().toISOString(),
      scheduleRevision: "synthetic", rosterRevision: "synthetic", issuedRevisionIds: [], baselineChecksum: null,
      requiredOpportunities: 0, forecastedOpportunities: 0, exclusionCounts: {},
    } }), true);
    await advance();
    const original = state.saved();
    await advance(60_000);
    openSetting("Schedule and forecasts"); fireEvent.click(screen.getByRole("button", { name: "Reload shared forecasts" }));
    await advance();
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    await advance();
    const saves = vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).endsWith("/workspace") && init?.method === "PUT");
    expect(saves).toHaveLength(1);
    const submitted = JSON.parse(String(saves[0][1]?.body));
    expect(submitted.workspace.context).toEqual(submitted.snapshot.context);
    expect(submitted.workspace.context.asOf).toBe("2026-10-11T12:01:00.000Z");
    expect(submitted.snapshot.forecastManifest.id).toBe(`synthetic-${vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/data?")).length}`);
    expect(submitted.workspace.intent).toEqual(original.intent);
    expect(submitted.workspace.rules).toEqual(original.rules);
    expect(submitted.workspace.lockedAssignments).toEqual(original.lockedAssignments);
    expect(submitted.snapshot.roster).toEqual(state.snapshot.roster);
    expect(submitted.snapshot.rules).toEqual(state.snapshot.rules);
    expect(submitted.snapshot.evidence).toMatchObject(state.snapshot.evidence);
    expect(submitted.snapshot.evidence.roster.asOf).toBe(state.snapshot.context.asOf);
    expect(submitted.snapshot.evidence.roster.asOf).not.toBe(submitted.snapshot.context.asOf);
    expect(state.saved()).toEqual(original);
    expect(state.reads()).toBe(1);
    expect(screen.getByText("Saved to account.")).toBeTruthy();
    expect(saveWorkspaceSchema.safeParse(submitted).success).toBe(true);
  });

  it("saves an oversized connected workspace without changing the live pool or private forecast evidence", async () => {
    const goalie = { ...player, id: "fhfh:2", nhlId: 2, name: "Fixture Goalie", playerClass: "goalie" as const,
      eligiblePositions: ["G"], providerId: "fixture-provider-key", startingStatus: {
        source: "yahoo" as const, date: "2026-10-11", isStarting: true, observedAt: "2026-10-11T12:00:00Z" } };
    const candidates = Array.from({ length: 24 }, (_, index) => ({ ...player, id: `fhfh:${10 + index}`, nhlId: 10 + index, name: `Fixture player ${index}` }));
    const players = [player, goalie, ...candidates];
    const game = { id: "1", date: "2026-10-11", startsAt: "2026-10-11T23:00:00Z", teamAbbreviation: "CAR",
      opponent: "NJD", home: true, status: "scheduled" as const };
    const sharedLine: GameForecast = { playerId: player.id, gameId: game.id, stats: { GOALS: 1 }, startProbability: null,
      confirmedStart: false, conditioning: "unconditional", revisionId: "shared-line", modelVersion: "fixture",
      issuedAt: "2026-10-11T12:00:00Z", expiresAt: game.startsAt, limitations: [] };
    const privateLine: GameForecast = { ...sharedLine, playerId: goalie.id, stats: { SAVES_GOALIE: 20 }, startProbability: 1,
      confirmedStart: true, limitations: ["Yahoo lists Fixture Goalie as starting on 2026-10-11 (read 12:00 UTC); start chances for that game follow it."] };
    const descriptions = Array.from({ length: 200 }, (_, index) => `${index} ${"forecast source detail ".repeat(40)}`);
    const forecasts = [sharedLine, privateLine, ...candidates.map(candidate => ({ ...sharedLine, playerId: candidate.id, limitations: descriptions }))];
    const evaluated: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { evaluated.push(snapshot); return planRoster({ ...snapshot, forecasts: [] }, intent); };
    const state = setup(async snapshot => {
      snapshot.players = players; snapshot.games = [game]; snapshot.realized = { GOALS: 2 };
      snapshot.evidence.roster = { source: "Yahoo fixture roster", asOf: snapshot.context.asOf,
        seasonId: snapshot.context.seasonId, completeness: "complete", limitations: ["Private roster evidence"] };
      return success(snapshot);
    }, true, false, () => ({ players, games: [game], forecasts, evidence: {}, forecastManifest: {
      version: "planning-forecasts-v1", id: "fixture-current-read", seasonId: 20262027, asOf: "2026-10-11T12:00:00Z",
      scheduleRevision: "fixture", rosterRevision: "fixture", issuedRevisionIds: [sharedLine.revisionId], baselineChecksum: null,
      requiredOpportunities: forecasts.length, forecastedOpportunities: forecasts.length, exclusionCounts: {},
    } }), true);
    await advance();
    const live = evaluated.at(-1)!;
    expect(live.forecasts).toEqual(forecasts);
    const local = state.saved();
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    await advance();
    const saves = vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).endsWith("/workspace") && init?.method === "PUT");
    expect(saves).toHaveLength(1);
    const saved = saveWorkspaceSchema.parse(JSON.parse(String(saves[0][1]?.body)));
    expect(saved.workspace.intent).toEqual(local.intent);
    expect(saved.snapshot).toMatchObject({ players, games: [game], roster: live.roster, realized: live.realized,
      forecasts: [privateLine], forecastManifest: live.forecastManifest, evidence: { roster: live.evidence.roster } });
    expect(saved.snapshot?.evidence.sharedForecastSave.limitations[0]).toMatch(/loaded separately when you reopen/);
    expect(screen.getByText(/Saved to account\. Current shared forecasts are loaded separately/)).toBeTruthy();
    expect(evaluated.at(-1)?.forecasts).toEqual(forecasts);
    expect(evaluated.at(-1)?.players).toEqual(players);
    expect(state.saved()).toEqual(local);
  });

  it("keeps connected and saved snapshot schedules outside the shared-cache reload action", async () => {
    const state = setup(undefined, false, true);
    await advance();
    expect(screen.queryByRole("button", { name: "Reload schedule data" })).toBeNull();
    const before = state.reads();
    fireEvent.click(screen.getByRole("button", { name: "View account save" }));
    await advance();
    expect(screen.queryByRole("button", { name: "Reload schedule data" })).toBeNull();
    expect(state.reads()).toBe(before);
    expect(state.saved().intent).toEqual(state.workspace.intent);
  });

  it.each([false, true])("loads Yahoo once, then waits for explicit refresh (diet: %s)", async diet => {
    dietBodies = diet;
    const state = setup(undefined, false); await advance(); expect(state.reads()).toBe(1);
    state.network.mockReturnValue(true); fireEvent(window, new Event("online")); await advance(); expect(state.reads()).toBe(1);
    await returned(); await returned(); expect(state.reads()).toBe(1);
    state.visibility.mockReturnValue("hidden"); await returned(); await advance(60 * 60_000); expect(state.reads()).toBe(1);
    state.visibility.mockReturnValue("visible"); await returned();
    fireEvent.focus(window); fireEvent.pointerDown(document.body); fireEvent.keyDown(window, { key: "Tab" }); fireEvent.wheel(window);
    await advance(2 * 60 * 60_000); expect(state.reads()).toBe(1);
    state.network.mockReturnValue(false); fireEvent(window, new Event("offline")); await advance(10 * 60_000); expect(state.reads()).toBe(1);
    // The flag alone neither claims offline nor blocks an explicit refresh.
    const refresh = workspaceControl("button", "Refresh provider") as HTMLButtonElement;
    expect(refresh.disabled).toBe(false);
    expect(screen.queryByText(/You are offline/)).toBeNull();
    fireEvent.click(refresh); await advance(); expect(state.reads()).toBe(2);
    state.network.mockReturnValue(true); fireEvent(window, new Event("online")); await advance(60 * 60_000);
    const kinds = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/provider")).map(([, init]) => JSON.parse(String(init?.body)).refresh);
    expect(kinds).toEqual(["auto", "manual"]); expect(state.saved().intent).toEqual(state.workspace.intent);
  });
  const sentAs = () => vi.mocked(fetch).mock.calls.map(([url, init]) => [String(url).split("?")[0].split("/").pop(), (init?.headers as Record<string, string> | undefined)?.Authorization] as const);
  it("checks access and refreshes Yahoo only as the page's person, never as another session", async () => {
    authState.session = "someone-else"; const state = setup(); await advance(); await advance(10_000);
    expect(sentAs().filter(([, token]) => token === "Bearer token-someone-else")).toEqual([]); expect(state.reads()).toBe(0); expect(document.body.textContent).toContain("You're signed in to a different account now, so provider access wasn't checked");
    authState.session = undefined; await returned(); await advance(); expect(state.reads()).toBe(1); expect(document.body.textContent).not.toContain("different account now");
  });
  it("grants nothing from an access answer that arrives after the session changed hands", async () => {
    const state = setup(); const answer = vi.mocked(fetch).getMockImplementation()!; vi.mocked(fetch).mockImplementation((url, init) => { if (String(url).endsWith("/access")) authState.session = "someone-else"; return answer(url, init); });
    await advance(); expect(state.reads()).toBe(0); expect(document.body.textContent).toContain("provider access wasn't checked");
  });
  it("checks access again once the connection is back, and never says the sign-in expired", async () => {
    authState.offline = true; const state = setup(); await advance(); expect(state.reads()).toBe(0); expect(document.body.textContent).not.toMatch(/session expired|Sign in again/);
    authState.offline = false; await advance(3_100); await advance(); expect(state.reads()).toBe(1); expect(document.body.textContent).not.toMatch(/could not be checked|confirm your sign-in/);
  });
  it("keeps Yahoo's wait time from an answer it couldn't use, and doesn't suggest refreshing against another session", async () => {
    const state = setup(async () => { authState.session = "someone-else"; return { ok: false, status: 429, json: async () => ({ success: false, code: "yahoo_rate_limited", retryAfterSeconds: 3600, error: "Yahoo asked us to slow down." }) }; }); await advance(); expect(state.reads()).toBe(1);
    const text = () => document.getElementById("rso-provider-refresh-status")!.textContent!; expect(text()).toContain("Refresh the page to continue."); expect(text()).not.toContain("Try Refresh provider again");
    authState.session = undefined; fireEvent.click(workspaceControl("button", "Refresh provider")); await advance(); expect(state.reads()).toBe(1); expect(text()).toContain("paused until");
  });
  it("puts no Yahoo roster on the page once the session changed hands during the read", async () => {
    const state = setup(async snapshot => { authState.session = "someone-else"; return success({ ...snapshot, roster: [] }); }); await advance(); expect(state.reads()).toBe(1);
    expect(state.saved().roster).toEqual(state.workspace.roster); expect(document.getElementById("rso-provider-refresh-status")!.textContent).toContain("You're signed in to a different account now, so nothing was refreshed");
  });
  it("sends no sign-in for a visitor the page shows as signed out", async () => {
    authState.session = "someone-else"; vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes("/data?") ? { success: true, data } : { data: null } }))); authState.user = null; render(<RosterScheduleOptimizer />); await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(sentAs().filter(([, token]) => token)).toEqual([]);
  });
  it("honors Retry-After for manual refresh without automatically retrying", async () => {
    const state = setup(async (snapshot, read) => read === 1 ? { ok: false, status: 429,
      json: async () => ({ success: false, code: "yahoo_rate_limited", retryAfterSeconds: 3600, error: "Yahoo asked us to slow down." }) } : success(snapshot));
    await advance(); expect(state.reads()).toBe(1);
    const refresh = workspaceControl("button", "Refresh provider");
    fireEvent.click(refresh); await advance();
    expect(screen.getByText(/Refresh paused until/)).toBeTruthy();
    await returned(); await advance(3_599_999); expect(state.reads()).toBe(1);
    await advance(1); expect(state.reads()).toBe(1);
    fireEvent.click(refresh); await advance(); expect(state.reads()).toBe(2);
    expect(state.saved().intent).toEqual(state.workspace.intent);
  });
  it.each([false, true])("keeps partial facts and checks a manual retry against the stated cooldown (throttled: %s)", async throttled => {
    const state = setup(async (snapshot, read) => read === 1 ? { ok: true, status: 200,
      json: async () => ({ success: true, snapshot, capabilities: { roster: true, availability: false, limitations: [] },
        ...(throttled ? { code: "yahoo_rate_limited", retryAfterSeconds: 1200 } : {}) }) } : success(snapshot));
    await advance(); expect(screen.getByText(/but some league details are still missing/)).toBeTruthy();
    expect(state.saved().intent).toEqual(state.workspace.intent);
    const refresh = workspaceControl("button", "Refresh provider");
    if (throttled) {
      fireEvent.click(refresh); await advance(); expect(state.reads()).toBe(1);
      await advance(20 * 60_000); await returned(); expect(state.reads()).toBe(1);
    }
    fireEvent.click(refresh); await advance(); expect(state.reads()).toBe(2);
  });
  it.each([
    { reason: "permission denial", reply: async () => ({ ok: false, status: 403,
      json: async () => ({ success: false, code: "yahoo_access_denied", error: "Reconnect Yahoo and verify league access." }) }) },
    { reason: "network failure", reply: async () => { throw new TypeError("Network error"); } },
  ])("requires explicit retry after an initial $reason", async ({ reply }) => {
    const state = setup(async (snapshot, read) => read === 1 ? reply() : success(snapshot));
    await advance(); expect(state.reads()).toBe(1);
    state.network.mockReturnValue(true); fireEvent(window, new Event("online")); await returned();
    await advance(60 * 60_000); expect(state.reads()).toBe(1);
    fireEvent.click(workspaceControl("button", "Refresh provider")); await advance(); expect(state.reads()).toBe(2);
    await advance(5 * 60_000); expect(state.reads()).toBe(2);
  });
  it("shares one in-flight request across return events and keeps deliberate Undo intent", async () => {
    let release!: (response: unknown) => void;
    const state = setup(async (snapshot, read) => read === 1 ? success(snapshot) : new Promise(resolve => { release = resolve; }));
    await advance(); openSetupTab("League & Scoring"); fireEvent.change(screen.getByRole("combobox", { name: "Plan for the minimum" }), { target: { value: "cover" } });
    const p2 = state.saved().intent;
    fireEvent.click(workspaceControl("button", "Refresh provider")); await advance();
    await returned(); await returned(); expect(state.reads()).toBe(2);
    await act(async () => release(success({ ...state.snapshot, context: { ...state.snapshot.context, asOf: "2026-10-11T12:01:00Z" } })));
    await advance(); expect(state.saved().intent).toEqual(p2);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(state.saved().intent.steps).toEqual(state.workspace.intent.steps);
    expect(state.saved().intent.goalieCoverage).toBe(state.workspace.intent.goalieCoverage);
    expect(state.saved().context.asOf).toBe("2026-10-11T12:01:00Z");
  });
  it("does not let an old account response impose a cooldown on the current account", async () => {
    let release!: (response: unknown) => void;
    const state = setup(async (snapshot, read) => read === 1 ? new Promise(resolve => { release = resolve; }) : success(snapshot));
    await advance(); expect(state.reads()).toBe(1);
    // The other manager has their own local workspace for the same team context.
    window.localStorage.setItem(workspaceStorageKey("fixture-other-manager"), window.localStorage.getItem(activeKey())!);
    authState.user = { id: "fixture-other-manager" }; state.rerender(<RosterScheduleOptimizer />); await advance();
    expect(state.reads()).toBe(2);
    await act(async () => release({ ok: false, status: 429, json: async () => ({ success: false, code: "yahoo_rate_limited", retryAfterSeconds: 3600, error: "Old account response." }) }));
    await advance(5 * 60_000); expect(state.reads()).toBe(2);
    fireEvent.click(workspaceControl("button", "Refresh provider")); await advance(); expect(state.reads()).toBe(3);
    expect(screen.queryByText("Old account response.")).toBeNull();
  });
  it("has no League ID or Team ID box without an owned team, only the link to connect one (TJ 2026-12-06)", async () => {
    setup(); await advance();
    expect(screen.queryByLabelText("League ID")).toBeNull();
    expect(screen.queryByLabelText("Team ID")).toBeNull();
    expect(screen.getByText(/Connect your league in Account settings/).closest("a")?.getAttribute("href")).toBe("/account");
  });
  it.each([
    { status: 429, code: "yahoo_rate_limited", retryAfterSeconds: 3600 },
    { status: 401, code: "yahoo_reauth_required", retryAfterSeconds: undefined },
    { status: 403, code: "yahoo_access_denied", retryAfterSeconds: undefined },
  ])("keeps the current context's $status block when a retired refresh settles", async ({ status, code, retryAfterSeconds }) => {
    let release!: (response: unknown) => void;
    authState.teams = [ownedTeam("fixture-team", "fixture-league"), ownedTeam("fixture-next-team", "fixture-league")];
    const state = setup(async (snapshot, read) => read === 1 ? new Promise(resolve => { release = resolve; })
      : read === 2 ? { ok: false, status, json: async () => ({ success: false, code, retryAfterSeconds, error: "Current context is paused." }) }
        : success({ ...snapshot, context: { ...snapshot.context, teamId: "fixture-next-team" } }));
    await advance(); expect(state.reads()).toBe(1);
    fireEvent.change(screen.getByLabelText("My team"), { target: { value: "fixture-next-team" } });
    await advance(); expect(state.reads()).toBe(2);
    await act(async () => release(success(state.snapshot))); await advance();
    await returned(); expect(state.reads()).toBe(2);
    const refresh = workspaceControl("button", "Refresh provider");
    if (status === 429) {
      fireEvent.click(refresh); await advance(); expect(state.reads()).toBe(2);
      expect(screen.getByText(/Refresh paused until/)).toBeTruthy();
    }
    await advance(60 * 60_000); await returned(); expect(state.reads()).toBe(2);
    fireEvent.click(refresh); await advance(); expect(state.reads()).toBe(3);
    expect(state.saved().context.teamId).toBe("fixture-next-team");
    expect(state.saved().intent).toEqual({ ...state.workspace.intent, steps: [], protectedPlayerIds: [], excludedPlayerIds: [] });
  });
  it("does not refresh an account snapshot opened read-only even when sync access is active", async () => {
    const state = setup(undefined, true, true); await advance(); expect(state.reads()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "View account save" })); await advance();
    const retained = state.saved();
    await advance(60 * 60_000); await returned(); expect(state.reads()).toBe(1);
    expect(state.saved()).toEqual(retained);
    expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("provisional schedule freshness warnings", () => {
  const context = { ...defaultWorkspace().context, startDate: "2026-10-10", endDate: "2026-10-10", asOf: "2026-10-10T15:00:00Z" };
  const evidence = (asOf: string | null) => ({ source: "roster_optimizer_team_games", asOf, seasonId: 20262027, completeness: "complete" as const, limitations: [] });
  const game = (startsAt: string, overrides: Partial<PlanningData["games"][number]> = {}) => ({ id: "freshness-game", date: "2026-10-10", startsAt, teamAbbreviation: "CAR", opponent: "NJD", home: true, status: "scheduled" as const, ...overrides });
  it.each([
    ["2026-10-10T09:00:00Z", [], null],
    ["2026-10-10T08:59:59Z", [], "Provisional 6-hour schedule warning."],
    ["2026-10-10T13:00:00Z", [game("2026-10-10T17:00:00Z")], null],
    ["2026-10-10T12:59:59Z", [game("2026-10-10T17:00:00Z")], "Provisional 2-hour schedule warning."],
    ["2026-10-10T12:59:59Z", [game("2026-10-10T15:00:00Z")], "Provisional 2-hour schedule warning."],
    ["2026-10-10T12:59:59Z", [game("2026-10-10T17:00:01Z")], null],
    ["2026-10-10T12:59:59Z", [game("2026-10-10T14:59:59Z")], null],
    ["2026-10-10T12:59:59Z", [game("2026-10-10T16:00:00Z", { status: "postponed" })], null],
    ["2026-10-10T12:59:59Z", [game("2026-10-10T16:00:00Z", { date: "2026-10-11" })], null],
    [null, [], "Schedule cache receipt age unknown."],
    ["invalid", [], "Schedule cache receipt age unknown."],
    ["2026-10-10T15:00:01Z", [], "Schedule cache receipt age unknown."],
  ])("keeps input-age and near-game boundaries explicit: %s", (asOf, games, warning) => {
    const input = evidence(asOf as string | null);
    expect(scheduleFreshnessWarning(input, games as PlanningData["games"], context)).toBe(warning);
    expect(input.completeness).toBe("complete");
    expect(input.limitations).toEqual([]);
  });
  it("does not infer receipt age from a different source or invalid evaluation time", () => {
    expect(scheduleFreshnessWarning({ ...evidence("2026-10-01T00:00:00Z"), source: "other-source" }, [], context)).toBeNull();
    expect(scheduleFreshnessWarning(undefined, [], context)).toBeNull();
    expect(scheduleFreshnessWarning(evidence("2026-10-10T12:00:00Z"), [], { ...context, asOf: "invalid" })).toBe("Schedule cache receipt age unknown.");
  });
});

describe("provisional similar projected points display", () => {
  const scoring = { mode: "points" as const, weights: { GOALS: 1 }, categories: [] };
  const evaluated = (value: number | null, overrides: Partial<PlanEvaluation> = {}) => ({
    legal: true, budgetVerified: true, comparisonEligible: true, forecastManifestId: "same-horizon",
    projectedValue: value, projectedStats: { GOALS: 9999 }, ...overrides,
  } as PlanEvaluation);
  it.each([
    [95, 100, true], [94, 100, false], [0, 0, true], [0, 1, false],
    [-100, -95, true], [-100, 100, false],
    [1e-300, 0.96e-300, true], [1e-300, 0.5e-300, false],
    [Number.MAX_VALUE, Number.MAX_VALUE * 0.97, true], [Number.MAX_VALUE, -Number.MAX_VALUE, false],
  ])("compares startable plan totals %s and %s safely", (before, after, similar) => {
    render(<CategoryGains baseline={evaluated(before as number)} plan={evaluated(after as number)}
      scoring={scoring} label="Selected plan" reviewed />);
    expect(Boolean(screen.queryByText("About the same (within 5%)"))).toBe(similar);
    expect(screen.getByText(/^No moves .+ → with plan /)).toBeTruthy();
    expect(screen.getByText(/larger absolute plan total/)).toBeTruthy();
    expect(screen.getByText(/not a confidence interval or an automatic decision/)).toBeTruthy();
    expect(screen.queryByText(/Infinity|NaN|9,999/)).toBeNull();
    if (before === 1e-300) expect(screen.getByText(/^No moves/).textContent).toMatch(/E-30[12]\)$/);
  });
  it("keeps the 5% method note out of production, with the plain comparison (TJ 2026-12-06)", () => {
    vi.stubEnv("NODE_ENV", "production");
    render(<CategoryGains baseline={evaluated(40.5)} plan={evaluated(44)} scoring={scoring} label="Selected plan" reviewed={false} />);
    expect(screen.getByText("Selected plan: points vs. no moves")).toBeTruthy();
    expect(screen.getByText("No moves 40.5 → with plan 44 (+3.5)")).toBeTruthy();
    expect(screen.getByText("Fill in the missing league rules before acting on this.")).toBeTruthy();
    expect(screen.queryByText(/larger absolute plan total|Actual startable plan totals/)).toBeNull();
  });
  it.each([
    [null, 0, {}], [NaN, 0, {}], [Infinity, 0, {}],
    [95, 100, { comparisonEligible: false }], [95, 100, { forecastManifestId: "different-horizon" }],
  ])("withholds unsupported or mismatched comparison %s / %s", (before, after, overrides) => {
    render(<CategoryGains baseline={evaluated(before as number | null)}
      plan={evaluated(after as number, overrides as Partial<PlanEvaluation>)} scoring={scoring} label="Selected plan" reviewed />);
    expect(screen.getByText("Can't compare points yet: some projections or league rules are missing.")).toBeTruthy();
    expect(screen.queryByText(/About the same|No moves/)).toBeNull();
  });
});

describe("RosterScheduleOptimizer workspace", () => {
  it.each(["blocked", "mismatched readback"] as const)("CW886 continued matchup Undo never announces unconfirmed success when marker storage is %s", async failure => {
    pinMidweek();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("innerWidth", 1440);
    const last = defaultWorkspace(MIDWEEK);
    last.context = { ...last.context, startDate: "2026-10-05", endDate: "2026-10-11", timeZone: "America/New_York" };
    last.realized = { GOALS: 9 };
    const week = currentPlanningRange(MIDWEEK, last.context.timeZone);
    const now = moveToPlanningRange(last, week, "2026-10-14");
    expect(writeWorkspace(localStorage, last)).toBeNull();
    expect(keepMatchupBeforeTurn(localStorage, last, now, null)).toBe(true);
    expect(writeWorkspace(localStorage, now)).toBeNull();
    const whole = continueMatchup(now, last)!;
    expect(whole.context.startDate).toBe("2026-10-05");
    expect(markMatchupContinued(localStorage, last.context, null)).toBe(true);
    expect(writeWorkspace(localStorage, whole)).toBeNull();
    const marker = Object.keys(localStorage).find(key => key.startsWith("fhfh:rso:matchup-turn:v1:"))!;
    const original = localStorage.getItem(marker);
    expect(JSON.parse(original!).state).toBe("continued");
    render(<RosterScheduleOptimizer />);
    const undo = await screen.findByRole("button", { name: "Undo" });
    await waitFor(() => expect((undo as HTMLButtonElement).disabled).toBe(false));
    const setItem = Storage.prototype.setItem;
    let refused = 0;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === marker && JSON.parse(value).state === "open") {
        refused += 1;
        if (failure === "blocked") throw new Error("QuotaExceededError");
        return;
      }
      return setItem.call(this, key, value);
    });
    expect(screen.queryByText("Last change undone.")).toBeNull();
    fireEvent.click(undo);
    await waitFor(() => expect(refused).toBe(1));
    expect(localStorage.getItem(marker)).toBe(original);
    expect(screen.queryByText("Last change undone.")).toBeNull();
  });

  it("loads planning data and settles access after development effect replay", async () => {
    authState.user = { id: "strict-mode-manager" };
    const requests = vi.fn((url: string) => Promise.resolve({ ok: true, json: async () => ({ success: true,
      data: url.includes("/data?") ? data : url.endsWith("/access") ? { eligible: true, capabilities: ["rso_sync"] } : null }) }));
    vi.stubGlobal("fetch", requests);
    render(<StrictMode><RosterScheduleOptimizer /></StrictMode>);
    await waitFor(() => expect(requests.mock.calls.some(([url]) => url.includes("/data?"))).toBe(true));
    await waitFor(() => expect(requests.mock.calls.some(([url]) => url.endsWith("/access"))).toBe(true));
    await waitFor(() => expect(screen.queryByText("Checking access for provider synchronization…")).toBeNull());
    expect(screen.queryByText("Preservation has suspended application requests.")).toBeNull();
  });
  it("keeps an existing preservation journal held during development effect replay", async () => {
    const original = JSON.stringify(defaultWorkspace());
    localStorage.setItem(activeKey(), original);
    sessionStorage.setItem(WORKSPACE_PRESERVATION_JOURNAL, "unreadable journal");
    const requests = vi.fn(); vi.stubGlobal("fetch", requests);
    render(<StrictMode><RosterScheduleOptimizer /></StrictMode>);
    await screen.findByText(/Saved preservation session found/);
    expect(requests).not.toHaveBeenCalled();
    expect(localStorage.getItem(activeKey())).toBe(original);
    expect(sessionStorage.getItem(WORKSPACE_PRESERVATION_JOURNAL)).toBe("unreadable journal");
  });
  const seedFutureDisplayWorkspace = () => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("innerWidth", 1440);
    vi.useFakeTimers({ toFake: ["Date"] });
    // The page opens on today's week (TJ #171), so today is the seeded week's Monday.
    vi.setSystemTime(new Date("2026-10-12T12:00:00Z"));
    authState.user = { id: "display-owner-a" };
    planningState.evaluate = planRoster;
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, leagueId: "display-league-a", teamId: "display-team-a", timeZone: "UTC", startDate: "2026-10-12", endDate: "2026-10-18" };
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.intent.protectedPlayerIds = [player.id];
    workspace.lockedAssignments = [{ date: "2026-10-15", playerId: player.id, slotId: "C#1" }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    return workspace;
  };
  // A different saved horizon no longer opens as itself: it opens on today's week (TJ #171), the same horizon as the plan.
  it.each(["owner", "league", "team", "timezone"] as const)("resumes a display day without aliasing a different %s or rewriting the plan", async scope => {
    const workspace = seedFutureDisplayWorkspace();
    let view = render(<RosterScheduleOptimizer />);
    const slider = () => visibleScheduleSlider();
    await waitFor(() => expect(slider().getAttribute("aria-valuetext")).toBe("Mon, Oct 12"));
    const storedPlan = window.localStorage.getItem(activeKey());
    fireEvent.click(screen.getByRole("button", { name: "Select Thu, Oct 15" }));
    expect(slider().getAttribute("aria-valuetext")).toBe("Thu, Oct 15");
    expect(window.localStorage.getItem(activeKey())).toBe(storedPlan);
    view.unmount();
    view = render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(slider().getAttribute("aria-valuetext")).toBe("Thu, Oct 15"));
    expect(window.localStorage.getItem(activeKey())).toBe(storedPlan);
    view.unmount();
    const other = structuredClone(workspace);
    if (scope === "owner") authState.user = { id: "display-owner-b" };
    if (scope === "league") other.context.leagueId = "display-league-b";
    if (scope === "team") other.context.teamId = "display-team-b";
    if (scope === "timezone") other.context.timeZone = "America/Los_Angeles";
    window.localStorage.setItem(activeKey(), JSON.stringify(other));
    view = render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(slider().getAttribute("aria-valuetext")).toBe("Mon, Oct 12"));
    fireEvent.click(screen.getByRole("button", { name: "Select Fri, Oct 16" }));
    view.unmount();
    authState.user = { id: "display-owner-a" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(slider().getAttribute("aria-valuetext")).toBe("Thu, Oct 15"));
  });
  it.each(["corrupt", "out-of-horizon", "read-failure", "write-failure"] as const)("keeps display-preference %s separate from the working plan", async failure => {
    seedFutureDisplayWorkspace();
    const view = render(<RosterScheduleOptimizer />);
    const slider = () => visibleScheduleSlider();
    await waitFor(() => expect(slider().getAttribute("aria-valuetext")).toBe("Mon, Oct 12"));
    const storedPlan = window.localStorage.getItem(activeKey());
    fireEvent.click(screen.getByRole("button", { name: "Select Thu, Oct 15" }));
    const key = Object.keys(window.localStorage).find(key => key.startsWith("fhfh:rso:view-date:v1:"))!;
    if (failure === "corrupt") window.localStorage.setItem(key, "not-a-date");
    if (failure === "out-of-horizon") window.localStorage.setItem(key, "2026-10-19");
    if (failure === "read-failure") {
      const getItem = Storage.prototype.getItem;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(name => {
        if (name === key) throw new Error("Preference unavailable");
        return getItem.call(window.localStorage, name);
      });
    }
    if (failure === "write-failure") {
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, "setItem").mockImplementation((name, value) => {
        if (name === key) throw new Error("Preference unavailable");
        setItem.call(window.localStorage, name, value);
      });
      fireEvent.click(screen.getByRole("button", { name: "Select Fri, Oct 16" }));
      expect(slider().getAttribute("aria-valuetext")).toBe("Fri, Oct 16");
    }
    expect(window.localStorage.getItem(activeKey())).toBe(storedPlan);
    view.unmount();
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(slider().getAttribute("aria-valuetext")).toBe(failure === "write-failure" ? "Thu, Oct 15" : "Mon, Oct 12"));
    expect(window.localStorage.getItem(activeKey())).toBe(storedPlan);
  });
  it("lets the manager pick the lineup goal and saves it with the plan", async () => {
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const schedule: PlanningData = { ...data, games: [{ id: "game", date: workspace.context.startDate, startsAt: null, teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }],
      evidence: { schedule: { source: "fixture", asOf: workspace.context.asOf, seasonId: workspace.context.seasonId, completeness: "complete", limitations: [] } } };
    planningState.evaluate = (snapshot, intent) => planRoster(snapshot, intent);
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: schedule }) })));
    render(<RosterScheduleOptimizer />);
    const goal = await screen.findByRole("group", { name: "Lineup goal" });
    const starts = within(goal).getByRole("button", { name: "Most starts" });
    const points = within(goal).getByRole("button", { name: "Best projected points" });
    await waitFor(() => expect(starts.hasAttribute("disabled")).toBe(false));
    fireEvent.click(starts);
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.objective).toBe("agp"));
    await waitFor(() => expect(starts.getAttribute("aria-pressed")).toBe("true"));
    expect(points.getAttribute("aria-pressed")).toBe("false");
    expect(points.hasAttribute("disabled")).toBe(false);
    fireEvent.click(points);
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.objective).toBe("outcome"));
    await waitFor(() => expect(points.getAttribute("aria-pressed")).toBe("true"));
  });
  it("says what is left if a claim fails in whole active games, with projected goalie starts apart (TJ #342)", async () => {
    const { scenario, fixturePolicy } = await import("lib/rosterScheduleOptimizer/objectiveSwitchScenario.fixture");
    vi.spyOn(await import("lib/player-forecasts/rsoUsePolicy"), "currentRsoUsePolicy").mockReturnValue(fixturePolicy);
    const workspace = defaultWorkspace(), at = `${workspace.context.startDate}T16:00:00Z`;
    workspace.roster = [{ playerId: player.id, position: "active" }]; workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    workspace.intent = { ...workspace.intent, objective: "agp", steps: [{ id: "claim", type: "add", playerId: player.id, at, effectiveAt: at, conditional: true, dependsOn: [] }] };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    // The real planner's own lineup for the synthetic week: 2 skater games and goalie games worth 1.8 projected starts.
    planningState.evaluate = (snapshot, intent) => { const result = planRoster({ ...scenario(), id: snapshot.id }, { ...intent, steps: [] }, { maxSteps: 0 }); return { ...result, noClaimContinuations: [{ claimStepId: "claim", evaluation: result.noMoveAgp }] }; };
    const schedule: PlanningData = { ...data, games: [{ id: "game", date: workspace.context.startDate, startsAt: null, teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }],
      evidence: { schedule: { source: "fixture", asOf: workspace.context.asOf, seasonId: workspace.context.seasonId, completeness: "complete", limitations: [] } } };
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: schedule }) })));
    render(<RosterScheduleOptimizer />);
    expect((await screen.findByText(/^If claim fails:/)).textContent).toBe("If claim fails: 2 active games, 1.8 projected goalie starts; prior legal steps remain.");
  });
  it("objective switch acceptance (SYNTHETIC): the chosen goal reaches the real planner and the Compare strip shows both plans", async () => {
    const { scenario, fixturePolicy } = await import("lib/rosterScheduleOptimizer/objectiveSwitchScenario.fixture");
    const rsoPolicy = await import("lib/player-forecasts/rsoUsePolicy");
    vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixturePolicy);
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const schedule: PlanningData = { ...data, games: [{ id: "game", date: workspace.context.startDate, startsAt: null, teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }],
      evidence: { schedule: { source: "fixture", asOf: workspace.context.asOf, seasonId: workspace.context.seasonId, completeness: "complete", limitations: [] } } };
    // Pass-through spy: the component's chosen objective goes into the REAL planner on the synthetic week.
    const seen: Array<PlanIntent["objective"]> = [];
    // The component admits a result only for its own snapshot id and intent revision, so the synthetic week carries that id.
    planningState.evaluate = (snapshot, intent) => { seen.push(intent.objective); return planRoster({ ...scenario(), id: snapshot.id }, intent, { maxSteps: 0 }); };
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: schedule }) })));
    render(<RosterScheduleOptimizer />);
    const goal = await screen.findByRole("group", { name: "Lineup goal" });
    const starts = within(goal).getByRole("button", { name: "Most starts" });
    const points = within(goal).getByRole("button", { name: "Best projected points" });
    await waitFor(() => expect(starts.hasAttribute("disabled")).toBe(false));
    expect(points.hasAttribute("disabled")).toBe(false);
    const compare = () => screen.getByLabelText("Lineup comparison");
    const matchup = () => screen.getByRole("region", { name: "Matchup" }).textContent ?? "";
    fireEvent.click(starts);
    await waitFor(() => expect(starts.getAttribute("aria-pressed")).toBe("true"));
    expect(seen.at(-1)).toBe("agp");
    expect(compare().textContent).toContain("Most starts 2 GP + 1.8 proj. G starts · -3 pts");
    expect(compare().textContent).toContain("Best projected points 2 GP · 3 pts");
    expect(within(compare()).getByText(/Most starts/).closest("p")!.getAttribute("data-selected")).toBe("true");
    expect(matchup()).toContain("Selected plan2 active games, 1.8 projected goalie starts · -3 projected");
    fireEvent.click(points);
    await waitFor(() => expect(points.getAttribute("aria-pressed")).toBe("true"));
    expect(seen.at(-1)).toBe("outcome");
    expect(within(compare()).getByText(/Best projected points/).closest("p")!.getAttribute("data-selected")).toBe("true");
    expect(matchup()).toContain("Selected plan2 active games · 3 projected");
    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    console.log("PLAN-DETAILS", screen.getByRole("region", { name: "Plan details" }).textContent);
    console.log("UI-OBJECTIVES", JSON.stringify(seen), "COMPARE", compare().textContent);
  });
  it("shows the known points marked partial in the goal comparison and names who is left out (TJ #331)", async () => {
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const game = { id: "late", date: workspace.context.endDate, startsAt: `${workspace.context.endDate}T23:00:00Z`, teamAbbreviation: player.teamAbbreviation!, opponent: "NYR", home: true, status: "scheduled" as const };
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent);
      const partial = { projectedValue: null, knownComparison: { knownValue: 4, unknownActive: [`${player.id}:late`], unknownPlayerIds: [player.id] } };
      result.noMoveOutcome = { ...result.noMoveOutcome, ...partial };
      result.noMoveAgp = { ...result.noMoveAgp, projectedValue: 6, knownComparison: null };
      result.selected = { ...result.selected, ...partial, assignments: [{ date: game.date, playerId: player.id, slotId: "C#1", gameId: "late", locked: false }] };
      return result;
    };
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, games: [game] } }) })));
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(screen.getByLabelText("Lineup comparison").textContent).toMatch(/Best projected points \d+ GP · 4 pts partial/));
    expect(screen.getByLabelText("Lineup comparison").textContent).toMatch(/Most starts \d+ GP · 6 pts(?! partial)/);
    const left = await screen.findByText("Projected points leave out 1 player");
    expect(left.closest("details")!.textContent).toContain(player.name);
  });
  it("can repeatedly return to best projected points with partial lineup forecasts", async () => {
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    // The engine's known-part comparison is available while full recommendation eligibility is false.
    // Its actual forecast behavior is covered by streamingChain.test.ts (decision 132.1).
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent);
      result.noMoveOutcome = { ...result.noMoveOutcome, recommendation: undefined,
        assignments: [{ date: snapshot.context.startDate, playerId: player.id, slotId: "C#1", gameId: "game", locked: false }],
        knownComparison: { knownValue: 4, unknownActive: [], unknownPlayerIds: ["unknown"] } };
      result.selected = { ...result.selected, objective: intent.objective === "agp" ? "agp" : "outcome" };
      return result;
    };
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const goal = await screen.findByRole("group", { name: "Lineup goal" });
    const starts = within(goal).getByRole("button", { name: "Most starts" });
    const points = within(goal).getByRole("button", { name: "Best projected points" });
    await waitFor(() => expect(points.getAttribute("aria-pressed")).toBe("true"));
    for (let repeat = 0; repeat < 2; repeat++) {
      fireEvent.click(starts);
      await waitFor(() => expect(starts.getAttribute("aria-pressed")).toBe("true"));
      expect(points.hasAttribute("disabled")).toBe(false);
      fireEvent.click(points);
      await waitFor(() => expect(points.getAttribute("aria-pressed")).toBe("true"));
      expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.objective).toBe("outcome");
    }
  });
  it("keeps Active/Bench (bench days) as its own My Roster tab, with the roster list shown by default", async () => {
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const tab = within(screen.getByRole("group", { name: "My Roster views" })).getByRole("button", { name: "Active/Bench" });
    const playersTab = within(screen.getByRole("group", { name: "My Roster views" })).getByRole("button", { name: "Roster list" });
    expect(tab.getAttribute("aria-pressed")).toBe("false");
    expect(playersTab.getAttribute("aria-pressed")).toBe("true");
    expect(document.getElementById("rso-bench-days")).toBeNull();
    const rows = document.querySelectorAll('[aria-label="Roster and setup"] [class*="rosterRow"]').length;
    expect(rows).toBeGreaterThan(0);
    fireEvent.click(tab);
    expect(tab.getAttribute("aria-pressed")).toBe("true");
    expect(document.getElementById("rso-bench-days")).not.toBeNull();
    // Bench days replaces the player rows instead of squeezing them.
    expect(document.querySelectorAll('[aria-label="Roster and setup"] [class*="rosterRow"]').length).toBe(0);
    fireEvent.click(playersTab);
    expect(document.getElementById("rso-bench-days")).toBeNull();
    expect(document.querySelectorAll('[aria-label="Roster and setup"] [class*="rosterRow"]').length).toBe(rows);
  });

  it("keeps the page mounted, its view and its plan when the tab is hidden, shown and refocused with the same user", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    workspace.intent.protectedPlayerIds = [player.id];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<RosterScheduleOptimizer />);
    await screen.findByLabelText("Plan summary");
    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    const bar = screen.getByRole("group", { name: "Planning command bar" });
    const details = screen.getByRole("button", { name: "Plan" });
    expect(details.getAttribute("aria-pressed")).toBe("true");
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden"); fireEvent(document, new Event("visibilitychange")); fireEvent(window, new Event("blur"));
    visibility.mockReturnValue("visible"); fireEvent(document, new Event("visibilitychange")); fireEvent(window, new Event("focus"));
    // A token refresh hands out a new user object for the same principal.
    authState.user = { id: "manager" }; view.rerender(<RosterScheduleOptimizer />);
    await act(async () => {});
    expect(screen.getByRole("group", { name: "Planning command bar" })).toBe(bar);
    expect(screen.getByRole("button", { name: "Plan" }).getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.protectedPlayerIds).toEqual([player.id]);
  });

  describe("category summary metric (C7 R46 C1) and opponent remaining hint (U1)", () => {
    const categoryWorkspace = (opponent: PlanningWorkspace["opponent"]) => {
      const workspace = defaultWorkspace();
      workspace.roster = [{ playerId: player.id, position: "active" }];
      workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
      workspace.rules.scoring = { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" },
        { key: "SV_PCT", direction: "higher", numerator: "SAVES", denominator: "SHOTS_AGAINST" }] };
      workspace.opponent = opponent;
      window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
      return workspace;
    };
    const card = async () => {
      const summary = screen.getByLabelText("Plan summary");
      return waitFor(() => { const article = within(summary).getByText("Category outcomes").closest("article")!; expect(article.querySelector("strong")!.textContent).not.toBe("—"); return article; });
    };
    const withResults = (results: PlanEvaluation["categoryResults"]) => {
      planningState.evaluate = (snapshot, intent) => {
        const result = planRoster(snapshot, intent);
        result.selected = { ...result.selected, projectedValue: null, categoryResults: results };
        return result;
      };
    };
    it("counts won, lost, tied and unknown categories instead of a blended score", async () => {
      categoryWorkspace({ roster: [], realized: { GOALS: 10 }, remaining: { GOALS: 5 } });
      withResults([
        { key: "GOALS", own: 12, opponent: 10, result: "win" }, { key: "ASSISTS", own: 8, opponent: 11, result: "loss" },
        { key: "HITS", own: 20, opponent: 20, result: "tie" }, { key: "SV_PCT", own: null, opponent: null, result: "unknown" },
        { key: "PIM", own: 4, opponent: 9, result: "loss" }]);
      vi.stubGlobal("fetch", fetchMock);
      render(<RosterScheduleOptimizer />);
      const article = await card();
      expect(article.querySelector("strong")!.textContent).toBe("1 W · 2 L · 1 T · 1 unknown");
      expect(article.querySelector("small")!.textContent).toBe("Categories projected won · lost · tied (a count, not a score)");
    });
    it.each([
      { opponent: null, reason: "Add opponent totals under Matchup totals to compare categories." },
      { opponent: { roster: [], realized: { GOALS: 10 }, remaining: {} }, reason: "Opponent's rest-of-week totals are missing; enter 0 where nothing is left." },
    ])("shows Unknown with the reason when every category is unknown ($reason)", async ({ opponent, reason }) => {
      categoryWorkspace(opponent);
      withResults([{ key: "GOALS", own: null, opponent: null, result: "unknown" }, { key: "SV_PCT", own: null, opponent: null, result: "unknown" }]);
      vi.stubGlobal("fetch", fetchMock);
      render(<RosterScheduleOptimizer />);
      const article = await card();
      expect(article.querySelector("strong")!.textContent).toBe("Unknown");
      expect(article.querySelector("small")!.textContent).toBe(reason);
    });
    it("keeps the points-mode metric exactly as before", async () => {
      const workspace = defaultWorkspace();
      workspace.roster = [{ playerId: player.id, position: "active" }];
      workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
      window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
      planningState.evaluate = (snapshot, intent) => { const result = planRoster(snapshot, intent); result.selected = { ...result.selected, projectedValue: 7.5, selectionMethod: "quality" }; return result; };
      vi.stubGlobal("fetch", fetchMock);
      render(<RosterScheduleOptimizer />);
      const summary = screen.getByLabelText("Plan summary");
      const article = await waitFor(() => { const found = within(summary).getByText("Projected points").closest("article")!; expect(found.querySelector("strong")!.textContent).toBe("7.5"); return found; });
      expect(article.querySelector("small")!.textContent).toBe("Active games only");
      expect(within(summary).queryByText("Category outcomes")).toBeNull();
    });
    it("explains that opponent remaining totals need values and fills explicit zeros for no games remaining", async () => {
      categoryWorkspace({ roster: [], realized: { GOALS: 10, ASSISTS: 14 }, remaining: { GOALS: 3 } });
      vi.stubGlobal("fetch", fetchMock);
      render(<RosterScheduleOptimizer />);
      fireEvent.click(screen.getByText("Matchup totals"));
      expect(screen.getByText("Enter every opponent remaining total, using 0 when nothing remains. A missing remaining total leaves that category unknown.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "No games remaining" }));
      await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).opponent.remaining)
        .toEqual({ GOALS: 0, ASSISTS: 0, SAVES: 0, SHOTS_AGAINST: 0 }));
      expect(JSON.parse(window.localStorage.getItem(activeKey())!).opponent.realized).toEqual({ GOALS: 10, ASSISTS: 14 });
    });
  });

  it.each([
    { method: "schedule_capacity" as const, projected: 12.5, drop: false, detail: "Active games only" },
    { method: "schedule_capacity" as const, projected: null, drop: false, detail: "No projections" },
    { method: "quality" as const, projected: 12.5, drop: false, detail: "Active games only" },
    { method: "quality" as const, projected: 12.5, drop: true, detail: `No projection for dropped ${player.name}` },
    // A known subtotal reads as the total with its gap named; a subtotal of 0 with players unknown is not a 0 (pass 7).
    { method: "quality" as const, projected: null, drop: false, known: 4, detail: "Partial: 2 players have no projection" },
    { method: "quality" as const, projected: null, drop: false, known: 0, detail: "No projection for 2 players" },
  ])("shows one plain detail under the plan totals, with no hidden note ($method, projected $projected, unknown drop $drop; TJ 2026-12-06)", async ({ method, projected, drop, detail, known }: { method: "quality" | "schedule_capacity"; projected: number | null; drop: boolean; detail: string; known?: number }) => {
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent);
      result.selected = { ...result.selected, selectionMethod: method, projectedValue: projected, ...(drop ? { steps: [{ id: "drop", type: "drop" as const, playerId: player.id, at: "2026-10-11T12:00:00Z", effectiveAt: "2026-10-11T12:00:00Z", conditional: false, dependsOn: [] }] } : {}) };
      if (drop) result.baseline = { ...result.baseline, valueUnknownPlayerIds: [player.id] };
      if (known !== undefined) result.selected = { ...result.selected, knownComparison: { knownValue: known, unknownActive: [], unknownPlayerIds: ["a", "b"] } };
      return result;
    };
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const summary = screen.getByLabelText("Plan summary");
    const points = await waitFor(() => { const card = within(summary).getByText("Projected points").closest("article")!; expect(card.querySelector("strong")!.textContent).toBe(known ? String(known) : projected === null ? "—" : "12.5"); return card; });
    expect(points.querySelector("small")!.textContent).toBe(detail);
    expect(points.querySelector("em")).toBeNull();
    expect(summary.textContent!.includes("schedule capacity")).toBe(false);
  });
  it.each(["partial", "complete"] as const)("qualifies plan aggregate counters and ratios under %s schedule coverage", async completeness => {
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const schedule: PlanningData = { ...data, games: [{ id: "game", date: workspace.context.startDate, startsAt: null, teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }], evidence: { schedule: { source: "fixture", asOf: workspace.context.asOf, seasonId: workspace.context.seasonId, completeness, limitations: [] } } };
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent);
      result.selected.activeGames = 42; delete (result.selected as { starts?: unknown }).starts; result.selected.benchGames = 6; result.selected.scheduledGames = 48;
      return result;
    };
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: schedule }) })));
    render(<RosterScheduleOptimizer />);
    const summary = screen.getByLabelText("Plan summary");
    const metric = (label: string) => within(summary).getByText(label).closest("article")!;
    await waitFor(() => expect(metric("Active games").querySelector("strong")!.textContent).toMatch(/^42( \/ \d+)?$/));
    expect(metric("Bench games").querySelector("strong")!.textContent).toBe("6");
    expect(metric("Bench games").querySelector("small")!.textContent).toBe("13% on bench");
    expect(summary.textContent).not.toContain("+ known");
    for (const removed of ["Planned adds", "Goalie minimum", "Team DUST", "Utilization", "Projected outcome"]) expect(within(summary).queryByText(removed)).toBeNull();
    // Only LVRP, whose definition opens on focus or tap (blueprint B01).
    expect([...summary.querySelectorAll("button")].map(button => button.textContent)).toEqual(["LVRP"]);
    expect(screen.queryByText(/Partial schedule · known subtotals/)).toBeNull();
    if (completeness === "partial") nextSteps();
    const estimate = screen.queryByText("Some team schedules for these dates aren't confirmed yet, so a few game counts are estimates.");
    if (completeness === "partial") expect(estimate).toBeTruthy();
    else expect(estimate).toBeNull();
  });
  it("shows upstream stale and disabled evidence in manual readiness independently of reader time", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"),
      json: async () => ({ success: true, data: { ...data, evidence: {
        schedule: { source: "schedule-cache", asOf: "2026-10-01T11:28:34Z", seasonId: 20262027,
          completeness: "partial", limitations: ["Schedule coverage may be stale or incomplete. Reloading does not update the upstream cache."] },
        forecasts: { source: "published", asOf: null, seasonId: 20262027, completeness: "partial",
          limitations: ["Shared game-forecast serving is not enabled; schedule planning remains available."] },
      } } }) })));
    render(<RosterScheduleOptimizer />);
    const summary = (await screen.findByText("Shared schedule: partial")).closest("summary")!;
    expect(summary.closest("details")!.textContent).toContain("Oct 1");
    expect(summary.closest("details")!.textContent).toContain("stale or incomplete");
    expect(summary.closest("details")!.textContent).toContain("serving is not enabled");
    expect(summary.closest("details")!.open).toBe(false);
    expect(planningTimeText()).toBeTruthy();
    const setup = screen.getByRole("button", { name: /^Settings/ });
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    fireEvent.click(setup);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
  });
  it("shows a provisional schedule warning without changing complete coverage or manager intent", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T15:00:00Z"));
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11" };
    workspace.intent.protectedPlayerIds = [player.id];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: {
      ...data, games: [{ id: "near-game", date: "2026-10-10", startsAt: "2026-10-10T16:00:00Z", teamAbbreviation: "CAR", opponent: "NJD", home: true, status: "scheduled" }],
      evidence: { schedule: { source: "roster_optimizer_team_games", asOf: "2026-10-10T12:00:00Z", seasonId: 20262027, completeness: "complete", limitations: [] } },
    } }) })));
    render(<RosterScheduleOptimizer />);
    const summary = (await screen.findByText("Shared schedule: complete")).closest("summary")!;
    expect(summary.closest("details")!.textContent).toContain("Cache received");
    expect(summary.closest("details")!.textContent).toContain("Provisional 2-hour schedule warning.");
    expect(summary.closest("details")!.textContent).not.toContain("Source updated");
    expect(screen.getByText(/provisional warning thresholds, not forecast rejection limits/).textContent).toContain("0–120 minutes");
    expect(screen.getByText(/Schedule cache receipt time is separate/).textContent).toContain("model-fit time");
    expect(summary.closest("details")!.open).toBe(false);
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent).toEqual(workspace.intent));
  });
  // Superstyle rule 9 (TJ 2026-12-06): the shared evidence readout is debugging output; production keeps one plain warning.
  it.each([
    ["2026-10-10T12:00:00Z", "Schedule last received Sat, Oct 10, 8:00 AM."],
    [null, "Schedule last received: unknown."],
    ["2026-10-10T16:00:00Z", "Schedule last received: unknown."],
  ] as const)("keeps the schedule evidence readout out of a production build and says the schedule may be out of date (%s)", async (asOf, receipt) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T15:00:00Z"));
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11", timeZone: "America/New_York" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: {
      ...data, games: [{ id: "near-game", date: "2026-10-10", startsAt: "2026-10-10T16:00:00Z", teamAbbreviation: "CAR", opponent: "NJD", home: true, status: "scheduled" }],
      evidence: { schedule: { source: "roster_optimizer_team_games", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } },
    } }) })));
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(nextSteps().getByText("The game schedule may be out of date. Check game status before you set your lineup.")).toBeTruthy());
    expect(screen.queryByText(/^Shared schedule:/)).toBeNull();
    expect(screen.queryByText(/Schedule cache receipt time is separate/)).toBeNull();
    expect(screen.queryByText(/^schedule: complete/)).toBeNull();
    fireEvent.click(screen.getByText("More tools"));
    const tools = screen.getByText("More tools").closest("details")!;
    expect(within(tools).getByText(receipt, { exact: true })).toBeTruthy();
    expect(within(tools).queryByText(/\b(cache|upstream|model-fit|provisional)\b/i)).toBeNull();
  });
  // TJ #197 (forge-gate-fix-20261219): a held FORGE update is said in production as one plain line.
  it("says in a production build when today's forecast update is held and which day's forecasts are shown", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T15:00:00Z"));
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11", timeZone: "America/New_York" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: {
      ...data,
      evidence: { ...data.evidence, forecasts: { source: "Interim FORGE daily projections", asOf: "2026-10-09T10:11:00Z", seasonId: 20262027,
        completeness: "partial", limitations: [], editions: [{ date: "2026-10-10", state: "held", issuedAt: "2026-10-09T10:11:00.000Z",
          heldAt: "2026-10-10T10:05:00.000Z" }] } },
    } }) })));
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(nextSteps().getByText("Forecasts from Oct 9; today's update is held.")).toBeTruthy());
    expect(screen.queryByText(/^Shared schedule:/)).toBeNull();
  });
  // The plan period RSO opens on and the note agree on both sides of Monday's 3:00 a.m. ET reset (A04), in any league zone.
  it.each(["America/New_York", "America/Los_Angeles"].flatMap(zone => [
    // At 00:30 ET Monday every league is still on Sunday's week, so Monday's hold is outside its plan.
    { zone, instant: "2026-12-21T05:30:00Z", range: ["2026-12-14", "2026-12-20"], note: null },
    { zone, instant: "2026-12-21T08:00:00Z", range: ["2026-12-21", "2026-12-27"], note: "Forecasts from Dec 19; today's update is held." },
  ]))("names a held Monday in a production build only once the plan has reached Monday ($zone at $instant)", async ({ zone, instant, range, note }) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(instant));
    const workspace = defaultWorkspace();
    // Stored on the week RSO computes at this instant (a restore across the week change is a separate path).
    workspace.context = { ...workspace.context, startDate: range[0], endDate: range[1], timeZone: zone };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: {
      ...data,
      evidence: { ...data.evidence, forecasts: { source: "Interim FORGE daily projections", asOf: "2026-12-19T10:11:00Z", seasonId: 20262027,
        completeness: "partial", limitations: [], editions: [{ date: "2026-12-21", state: "held", issuedAt: "2026-12-19T10:11:00.000Z",
          heldAt: "2026-12-20T10:05:00.000Z" }] } },
    } }) })));
    render(<RosterScheduleOptimizer />);
    await screen.findAllByText(/./);
    // RSO reads the plan period it computed at that instant.
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.map(call => String(call[0])))
      .toContainEqual(expect.stringContaining(`/data?seasonId=20262027&startDate=${range[0]}&endDate=${range[1]}&`)));
    if (note) await waitFor(() => expect(nextSteps().getByText(note)).toBeTruthy());
    else await waitFor(() => expect(screen.queryByText(/today's update/)).toBeNull());
  });
  it("says in a production build when today's forecast update could not be checked", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T15:00:00Z"));
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11", timeZone: "America/New_York" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: {
      ...data,
      evidence: { ...data.evidence, forecasts: { source: "Interim FORGE daily projections", asOf: "2026-10-10T10:11:00Z", seasonId: 20262027,
        completeness: "partial", limitations: [], editions: [{ date: "2026-10-10", state: "unknown", issuedAt: "2026-10-10T10:11:00.000Z" }] } },
    } }) })));
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(nextSteps().getByText("Forecasts from Oct 10; today's update could not be checked.")).toBeTruthy());
  });
  it("shows no forecast freshness line when every planned edition is current", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T15:00:00Z"));
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: {
      ...data,
      evidence: { ...data.evidence, forecasts: { source: "Interim FORGE daily projections", asOf: "2026-10-10T10:11:00Z", seasonId: 20262027,
        completeness: "partial", limitations: [], editions: [{ date: "2026-10-10", state: "current", issuedAt: "2026-10-10T10:11:00.000Z" }] } },
    } }) })));
    render(<RosterScheduleOptimizer />);
    await screen.findAllByText(/./);
    await waitFor(() => expect(screen.queryByText(/today's update is held/)).toBeNull());
  });
  it.each([
    { hours: 2, now: "2026-10-10T15:00:00Z", startsAt: "2026-10-10T16:00:00Z" },
    { hours: 6, now: "2026-10-10T19:00:00Z", startsAt: "2026-10-10T23:00:00Z" },
  ])("updates the provisional schedule $hours-hour warning after an edit without a new read", async ({ hours, now, startsAt }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T13:00:00Z"));
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11" };
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.intent.protectedPlayerIds = [player.id];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const currentData: PlanningData = { ...data,
      games: [{ id: "aging-game", date: "2026-10-10", startsAt, teamAbbreviation: "CAR", opponent: "NJD", home: true, status: "scheduled" }],
      evidence: { schedule: { source: "roster_optimizer_team_games", asOf: "2026-10-10T12:00:00Z", seasonId: 20262027, completeness: "complete", limitations: [] } },
    };
    const read = vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: currentData }) }));
    vi.stubGlobal("fetch", read);
    render(<RosterScheduleOptimizer />);
    const summary = (await screen.findByText("Shared schedule: complete")).closest("summary")!;
    const readerTime = planningTimeText().textContent;
    const calls = read.mock.calls.length;
    expect(summary.closest("details")!.textContent).not.toContain("schedule warning");
    vi.setSystemTime(new Date(now));
    fireEvent.change(screen.getByLabelText("Alpha Center roster position"), { target: { value: "bench" } });
    expect(summary.closest("details")!.textContent).toContain(`Provisional ${hours}-hour schedule warning.`);
    expect(planningTimeText().textContent).toBe(readerTime);
    expect(read.mock.calls).toHaveLength(calls);
    expect(currentData.evidence.schedule.asOf).toBe("2026-10-10T12:00:00Z");
    expect(currentData.evidence.schedule.completeness).toBe("complete");
    expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toMatchObject({
      context: { asOf: new Date(now).toISOString() }, intent: workspace.intent,
    });
  });
  it("shows confirmed Yahoo zero usage independently from unknown allowance and planned adds", () => {
    const evidence: NonNullable<PlanningSnapshot["acquisitionEvidence"]> = {
      source: "Yahoo team roster_adds", fetchedAt: "2026-10-01T12:00:00Z", asOf: "2026-10-01T12:00:00Z",
      counter: { present: true, coverageType: "week", coverageWeek: 1, reportedValue: "0", used: 0 },
      limit: { present: false, reportedValue: null, verified: false },
      period: { week: 1, startDate: "2026-09-29", endDate: "2026-10-04", containsHorizon: true }, remaining: null, limitations: [],
    };
    expect(acquisitionDetail(defaultWorkspace().rules, evidence)).toBe("Adds left unknown · 0 used in week 1 (Yahoo)");
    expect(acquisitionDetail(defaultWorkspace().rules, { ...evidence, counter: { ...evidence.counter, used: null } })).toBe("Adds left unknown");
    expect(acquisitionDetail(defaultWorkspace().rules, { ...evidence, period: { ...evidence.period, containsHorizon: false } })).toBe("Adds left unknown");
  });
  it("distinguishes projected fit from schedule-first order for unequal games and quality", () => {
    const low = { player: { ...player, id: "low", name: "Four low-value games" }, activeGames: 2, points: 4, activePoints: 2 };
    const high = { player: { ...player, id: "high", name: "Three high-value games" }, activeGames: 1, points: 30, activePoints: 26 };
    expect([low, high].sort((a, b) => compareCandidateFits(a, b, "points")).map(row => row.player.id)).toEqual(["high", "low"]);
    expect([low, high].sort((a, b) => compareCandidateFits(a, b, "schedule")).map(row => row.player.id)).toEqual(["low", "high"]);
  });
  it.each([{ remaining: 0, source: "manager" as const, detail: "0 adds left (manager)" },
    { remaining: null, source: "provider" as const, detail: "Adds left unknown" },
    { remaining: 0, source: "unknown" as const, detail: "Adds left unknown" }])("separates planned adds from allowance $detail", async ({ remaining, source, detail }) => {
    pinMidweek();
    const workspace = defaultWorkspace();
    workspace.rules.periods = [{ id: "Week", start: workspace.context.asOf, end: `${workspace.context.endDate}T23:59:59Z`, remaining, source }];
    workspace.intent.steps = [{ id: "add", type: "add", playerId: player.id, at: workspace.context.asOf, effectiveAt: workspace.context.asOf, conditional: true, dependsOn: [] }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const metric = await screen.findByLabelText("Planned adds");
    expect(metric.textContent).toBe(`Planned adds: 1 · ${detail}`);
    expect(metric.closest("#rso-plan-details")).toBeTruthy();
    expect(metric.textContent).not.toContain("Unlimited");
    expect(screen.queryByText("Selected moves are a plan. Confirm roster changes with your provider.")).toBeNull();
  });
  it("renders verified zero AGP separately from unavailable metrics", async () => {
    let worker: { onmessage?: (event: { data: unknown }) => void };
    vi.stubGlobal("Worker", class {
      onmessage?: (event: { data: unknown }) => void;
      constructor() { worker = this; }
      postMessage() {}
      terminate() {}
    });
    render(<CandidateBrowser players={[player]} rosterIds={new Set()} snapshot={{ id: "zero", evidence: {}, rules: defaultWorkspace().rules, games: [], players: [] } as unknown as PlanningSnapshot}
      intent={defaultWorkspace().intent} fits={[]} manual select={vi.fn()} add={vi.fn()} markAvailable={vi.fn()} />);
    expect(screen.getByText("Comparing free agents…")).toBeTruthy();
    await act(async () => { worker.onmessage?.({ data: { metrics: { candidates: [{ playerId: player.id, complete: false,
      plans: [{ objective: "outcome", steps: [], netAGP: 0, netPoints: 16, dropped: [], displacedPlayerIds: [] }] }] } } }); });
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    expect(netPlan()).toBe("Net Pts +16 Net AGP 0");
    expect(screen.queryByText(/Horizon points|Potential active points gain/)).toBeNull();
    expect(screen.queryByText("Comparing free agents…")).toBeNull();
  });

  it("reads and selects the exact compared timed swap, keeping AGP/points tradeoffs paired", async () => {
    vi.useFakeTimers();
    let worker: { onmessage?: (event: { data: unknown }) => void };
    const postMessage = vi.fn();
    vi.stubGlobal("Worker", class {
      onmessage?: (event: { data: unknown }) => void;
      constructor() { worker = this; }
      postMessage = postMessage;
      terminate() {}
    });
    const candidate = { ...player, availability: "free_agent" as const };
    const selectPlan = vi.fn();
    const step = { id: "points-plan", type: "add", playerId: candidate.id, dropPlayerId: "drop",
      at: "2026-10-05T12:00:00Z", effectiveAt: "2026-10-06T00:00:00Z", conditional: true, dependsOn: [] };
    const points = { objective: "outcome", steps: [step], netAGP: 0, netPoints: 5,
      dropped: [{ playerId: "drop", lostAGP: 1, lostPoints: 10 }], displacedPlayerIds: ["drop"] };
    const agp = { ...points, objective: "agp", steps: [{ ...step, id: "agp-plan" }], netAGP: 2, netPoints: -3 };
    render(<CandidateBrowser players={[candidate, { ...player, id: "drop", name: "Dropped Player" }]} rosterIds={new Set(["drop"])}
      snapshot={{ id: "compared-plan", context: { ...defaultWorkspace().context, timeZone: "UTC" }, evidence: {}, games: [], players: [], roster: [], forecasts: [], lockedAssignments: [], realized: {}, opponent: null, rules: { ...defaultWorkspace().rules, scoring: { mode: "points", weights: {}, categories: [] } } } as PlanningSnapshot}
      intent={defaultWorkspace().intent} fits={[]} manual select={vi.fn()} add={vi.fn()} markAvailable={vi.fn()} selectPlan={selectPlan} canSelectPlan />);
    await act(async () => { worker.onmessage?.({ data: { metrics: { candidates: [{ playerId: candidate.id, plans: [agp, points], complete: false }] }, expiresAt: Date.now() + 1000 } }); });
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    expect(netPlan()).toBe("Net Pts +5 Net AGP 0");
    expect(screen.getByRole("button", { name: "Choose this move: Alpha Center in, Dropped Player out" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Choose this move/ }));
    expect(selectPlan).toHaveBeenLastCalledWith([step]);
    fireEvent.click(screen.getByRole("button", { name: "By more starts" }));
    expect(netPlan()).toBe("Net Pts -3 Net AGP +2");
    expect(screen.getByLabelText("Net plan comparison").textContent).not.toContain("+5");
    fireEvent.click(screen.getByRole("button", { name: /^Choose this move/ }));
    expect(selectPlan).toHaveBeenLastCalledWith(agp.steps);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(netPlan()).toBe("Net Pts -3 Net AGP +2");
    expect(screen.getByRole("button", { name: /^Choose this move/ })).toHaveProperty("disabled", true);
    expect(postMessage).toHaveBeenCalledOnce();
  });

  it.each(["no gain", "missing points"])("keeps compared-drop selection disabled for %s", async mode => {
    let worker: { onmessage?: (event: { data: unknown }) => void };
    vi.stubGlobal("Worker", class {
      onmessage?: (event: { data: unknown }) => void;
      constructor() { worker = this; }
      postMessage() {}
      terminate() {}
    });
    render(<CandidateBrowser players={[{ ...player, availability: "free_agent" }]} rosterIds={new Set()}
      snapshot={{ id: "unavailable-drop", evidence: {}, rules: defaultWorkspace().rules, games: [], players: [] } as unknown as PlanningSnapshot} intent={defaultWorkspace().intent} fits={[]} manual
      select={vi.fn()} add={vi.fn()} markAvailable={vi.fn()} selectPlan={vi.fn()} canSelectPlan />);
    await act(async () => { worker.onmessage?.({ data: { metrics: { candidates: [{ playerId: player.id, complete: true, plans: [{
      objective: "agp", steps: [], netAGP: mode === "no gain" ? 0 : 1, netPoints: mode === "no gain" ? 0 : null,
      dropped: [{ playerId: "drop", lostAGP: 1, lostPoints: null }], displacedPlayerIds: [] }] }] } } }); });
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    expect(screen.getByRole("button", { name: /^Choose this move/ })).toHaveProperty("disabled", true);
  });

  it("uses schedule ordering and category-plan guidance instead of points claims in category leagues", () => {
    vi.stubGlobal("Worker", undefined);
    const candidate = { ...player, availability: "manager_available" as const };
    render(<CandidateBrowser players={[candidate]} rosterIds={new Set()} snapshot={{ id: "categories", evidence: {}, games: [], players: [],
      rules: { ...defaultWorkspace().rules, scoring: { mode: "categories", weights: {}, categories: [] } } } as unknown as PlanningSnapshot}
      intent={defaultWorkspace().intent} fits={[]} manual select={vi.fn()} add={vi.fn()} markAvailable={vi.fn()} />);
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    expect(screen.queryByText("Unranked players")).toBeNull();
    expect(screen.queryByRole("button", { name: "About best-fit comparisons" })).toBeNull();
    expect(screen.queryByText(/Horizon points|Potential active points gain|points unavailable/)).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Sort" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Sort recommendations" })).toBeNull();
    expect(screen.queryByLabelText("Net plan comparison")).toBeNull();
  });
  it("groups candidates by team without changing eligibility, filters and deduplicates All players", () => {
    const alpha = { ...player, eligibilityVerified: true };
    const bravo = { ...alpha, id: "bravo", name: "Bravo Center", eligiblePositions: ["C", "Util"], availability: "free_agent" as const };
    const delta = { ...alpha, id: "delta", name: "Delta Defender", teamAbbreviation: "NJD", eligiblePositions: ["D"] };
    const select = vi.fn(), add = vi.fn(), markAvailable = vi.fn();
    render(<CandidateBrowser players={[alpha, bravo, bravo, delta]} rosterIds={new Set()} snapshot={null} intent={defaultWorkspace().intent}
      fits={[{ teamAbbreviation: "CAR", positions: ["C"], playerIds: [alpha.id], addedGames: 2, dates: [] },
        { teamAbbreviation: "CAR", positions: ["C", "Util"], playerIds: [bravo.id], addedGames: 1, dates: [] }]}
      manual select={select} add={add} markAvailable={markAvailable} />);
    fireEvent.click(screen.getByRole("button", { name: "By Team" }));
    expect(screen.getAllByText("CAR · 2 players")).toHaveLength(1);
    fireEvent.click(screen.getByText("CAR · 2 players"));
    expect(screen.getByText(/CAR · C\/Util/)).toBeTruthy();
    expect(within(screen.getByRole("button", { name: /Alpha Center/ }).parentElement!).queryByRole("button", { name: "Select add" })).toBeNull();
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    expect(screen.getAllByRole("button", { name: /Bravo Center/ })).toHaveLength(1);
    fireEvent.change(screen.getByRole("combobox", { name: "Position" }), { target: { value: "UTIL" } });
    expect(screen.queryByRole("button", { name: /Alpha Center/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Bravo Center/ }));
    expect(select).toHaveBeenCalledWith("bravo");
    fireEvent.click(screen.getByRole("button", { name: "Select add" }));
    expect(add).toHaveBeenCalledWith(bravo);
    fireEvent.change(screen.getByRole("combobox", { name: "Team" }), { target: { value: "NJD" } });
    expect(screen.getByText("No candidates match these filters.")).toBeTruthy();
    expect(alpha.eligiblePositions).toEqual(["C"]);
    expect(alpha.availability).toBe("unknown");
  });
  it("reviews manual candidate positions explicitly without replacing selected moves or leaking another candidate's positions", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T12:00:00Z"));
    const candidate = { ...player, id: "9267", nhlId: 8477956, name: "David Pastrnak", teamAbbreviation: "BOS", eligiblePositions: ["RW"], eligibilityVerified: false };
    const other = { ...candidate, id: "other-wing", name: "Other Wing", eligiblePositions: ["LW"] };
    const workspace = defaultWorkspace();
    workspace.rules.acquisitionTiming = "same_day";
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    workspace.intent.protectedPlayerIds = [player.id];
    workspace.intent.excludedPlayerIds = [other.id];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, players: [player, candidate, other] } }) })));
    render(<RosterScheduleOptimizer />);
    openSetupTab("Filters"); fireEvent.click(await screen.findByRole("button", { name: "All players" }));
    const excludedRow = (await screen.findByRole("button", { name: /Other Wing.*LW/ })).closest<HTMLElement>("[data-rso-candidate-id]")!;
    expect(within(excludedRow).getByText("Excluded from suggestions")).toBeTruthy();
    expect(within(excludedRow).queryByText("unknown")).toBeNull();
    expect(within(excludedRow).getByRole("button", { name: "Mark available" })).toBeTruthy();
    const candidateButton = await screen.findByRole("button", { name: /David Pastrnak.*RW/ });
    fireEvent.click(within(candidateButton.closest("[data-rso-candidate-id]")!).getByRole("button", { name: "Mark available" }));
    const stored = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    await waitFor(() => expect(stored().manualPlayers.find((row: PlanningPlayer) => row.id === candidate.id)).toMatchObject({ availability: "manager_available", eligibilityVerified: false }));
    fireEvent.click(within(candidateButton.closest("[data-rso-candidate-id]")!).getByRole("button", { name: "Select add" }));
    await waitFor(() => expect(stored().intent.steps).toHaveLength(1));
    const selectedIntent = structuredClone(stored().intent);
    const panel = screen.getByRole("region", { name: "Candidates and detail" });
    expect(within(panel).getAllByText("Excluded from suggestions")).toHaveLength(1);
    fireEvent.click(within(panel).getByText("Edit player details", { exact: true }));
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Positions match my league" }));
    await waitFor(() => expect(stored().manualPlayers.find((row: PlanningPlayer) => row.id === candidate.id)).toMatchObject({ eligiblePositions: ["RW"], eligibilityVerified: true, ownership: null, canDrop: null }));
    expect(stored().intent).toEqual(selectedIntent);
    fireEvent.change(within(panel).getByLabelText("Eligible positions"), { target: { value: "RW, LW" } });
    fireEvent.blur(within(panel).getByLabelText("Eligible positions"));
    await waitFor(() => expect(stored().manualPlayers.find((row: PlanningPlayer) => row.id === candidate.id).eligiblePositions).toEqual(["RW", "LW"]));
    fireEvent.click(screen.getByRole("button", { name: /Other Wing.*LW/ }));
    expect(within(panel).getAllByText("Excluded from suggestions")).toHaveLength(2);
    fireEvent.click(within(panel).getByText("Edit player details", { exact: true }));
    expect((within(panel).getByLabelText("Eligible positions") as HTMLInputElement).value).toBe("LW");
    expect((within(panel).getByRole("checkbox", { name: "Positions match my league" }) as HTMLInputElement).checked).toBe(false);
    expect(stored().intent).toEqual(selectedIntent);
    expect(stored().manualPlayers.some((row: PlanningPlayer) => row.id === other.id)).toBe(false);
    const excludedChoice = within(panel).getByRole("checkbox", { name: "Exclude from suggestions" });
    expect((excludedChoice as HTMLInputElement).checked).toBe(true);
    fireEvent.click(excludedChoice);
    await waitFor(() => expect(stored().intent.excludedPlayerIds).toEqual([]));
    expect(stored().intent.steps).toEqual(selectedIntent.steps);
    expect(stored().intent.protectedPlayerIds).toEqual(selectedIntent.protectedPlayerIds);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(stored().intent).toEqual({ ...selectedIntent, revision: expect.any(Number) }));
    expect(stored().intent.revision).toBeGreaterThan(selectedIntent.revision);
    fireEvent.click(screen.getByRole("button", { name: /David Pastrnak.*RW/ }));
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Exclude from suggestions" }));
    await waitFor(() => expect(stored().intent.excludedPlayerIds).toEqual([other.id, candidate.id]));
    expect(stored().intent.steps).toEqual(selectedIntent.steps);
    expect(stored().intent.protectedPlayerIds).toEqual(selectedIntent.protectedPlayerIds);
    cleanup();
    render(<RosterScheduleOptimizer />);
    openSetupTab("Filters"); fireEvent.click(await screen.findByRole("button", { name: "All players" }));
    fireEvent.click(await screen.findByRole("button", { name: /David Pastrnak.*RW/ }));
    const reopenedPanel = screen.getByRole("region", { name: "Candidates and detail" });
    expect((within(reopenedPanel).getByRole("checkbox", { name: "Exclude from suggestions" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(stored().intent).toEqual({ ...selectedIntent, revision: expect.any(Number) }));
    expect(stored().intent.revision).toBeGreaterThan(selectedIntent.revision);
  });
  it("keeps the manager exclusion control read-only for retained connected inputs", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context.provider = "yahoo";
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player];
    workspace.intent.excludedPlayerIds = [player.id];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const rosterPanel = await screen.findByRole("region", { name: "Roster and setup" });
    fireEvent.click(await within(rosterPanel).findByRole("button", { name: /^Alpha Center/ }));
    const detail = screen.getByRole("region", { name: "Player details for Alpha Center" });
    const choice = within(detail).getByRole("checkbox", { name: "Exclude from suggestions" }) as HTMLInputElement;
    expect(choice.checked).toBe(true);
    expect(choice.disabled).toBe(true);
    fireEvent.click(choice);
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent).toEqual(workspace.intent));
  });
  it("preserves API warnings without converting structured errors to object text", () => {
    expect(requestErrorMessage({ code: "authentication_required", message: "Authentication required." }, "Request failed.")).toBe("Authentication required.");
    expect(requestErrorMessage("Provider unavailable.", "Request failed.")).toBe("Provider unavailable.");
    for (const error of [null, undefined, {}, { message: {} }, { message: " " }, ""]) {
      expect(requestErrorMessage(error, "Provider refresh failed.")).toBe("Provider refresh failed.");
    }
  });
  it("renders the structured planning-data failure as its actual warning", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: false,
      json: async () => ({ success: false, error: { code: "planning_unavailable", message: "Schedule evidence could not be loaded." } }) })));
    render(<RosterScheduleOptimizer />);
    expect((await screen.findAllByText("Schedule evidence could not be loaded.")).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain("[object Object]");
  });
  it("shows the actual bench tradeoff and public assumptions within the selected date", () => {
    const names: Record<string, string> = { batherson: "Drake Batherson", knies: "Matthew Knies", kaprizov: "Kirill Kaprizov", center: "Center" };
    const row: BenchDecision = { date: "2026-10-05", gameId: "game", playerId: "batherson", reason: "lower_lineup_value",
      value: 7, competingPlayerIds: ["knies"], evidence: benchReceipt };
    const other = { ...row, date: "2026-10-06", playerId: "center", evidence: { ...benchReceipt, selectedScore: 777 } };
    const props = { decisions: JSON.parse(JSON.stringify([row, other])), nameOf: (id: string) => names[id], date: "2026-10-05" };
    const view = render(<BenchDecisions {...props} />);
    expect(screen.getByText(/Weekly placement window: Oct 5–Oct 6/)).toBeTruthy();
    expect(screen.getByText(/Complete-plan start\/sit score: selected 27; with Drake Batherson 26/)).toBeTruthy();
    expect(screen.getByText(/RW#1: Matthew Knies → Drake Batherson/)).toBeTruthy();
    expect(screen.getByText(/UTIL#1: Center → Kirill Kaprizov/)).toBeTruthy();
    expect(screen.getByText(/Drake Batherson · blended detailed\/baseline estimate/)).toBeTruthy();
    expect(screen.getByText(/Appearance assumption: 50%/)).toBeTruthy();
    expect(screen.getByText(/not an approved projected total or acquisition comparison/)).toBeTruthy();
    expect(screen.queryByLabelText("Center bench decision")).toBeNull();
    expect(document.body.textContent).not.toContain("private-");
    view.rerender(<BenchDecisions {...props} date="2026-10-06" />);
    expect(screen.getByText(/selected 777/)).toBeTruthy();
    expect(screen.queryByLabelText("Drake Batherson bench decision")).toBeNull();
  });
  it.each(["test", "production"])("keeps bench scores, slots and source assumptions to development in %s", mode => {
    vi.stubEnv("NODE_ENV", mode);
    const row: BenchDecision = { date: "2026-10-05", gameId: "game", playerId: "batherson", reason: "lower_lineup_value",
      value: 7, competingPlayerIds: ["knies"], evidence: benchReceipt };
    render(<BenchDecisions decisions={[row]} nameOf={() => "Drake Batherson"} />);
    expect(screen.getByText("Why some players sit")).toBeTruthy();
    expect(screen.getByText(/Your lineup scores more with others starting/)).toBeTruthy();
    const dev = mode !== "production";
    expect(screen.queryAllByText(/Complete-plan start\/sit score|provisional means|placement window/)).toHaveLength(dev ? 3 : 0);
    expect(screen.queryByRole("list", { name: "Changed assignments" })).toBe(dev ? screen.getByRole("list", { name: "Changed assignments" }) : null);
  });
  it("keeps unsupported bench decisions unresolved and separates locks from scoring reasons", () => {
    const row: BenchDecision = { date: "2026-10-05", gameId: "game", playerId: "one", reason: "lower_lineup_value",
      value: 999, competingPlayerIds: ["two"] };
    const props = { decisions: [row], nameOf: (id: string) => id };
    const view = render(<BenchDecisions {...props} />);
    expect(screen.getByText(/Can't tell yet why he sits/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("999");
    for (const [reason, text] of [["unresolved_quality", /projections to compare him are missing/],
      ["locked_bench", /You locked him on the bench/], ["locked_capacity", /The lineup spots he can play are locked/],
      ["weekly_lock", /Not eligible when your weekly lineup locks/],
      ["explanation_incomplete", /the lineup check ran out of time/]] as const) {
      view.rerender(<BenchDecisions {...props} decisions={[{ ...row, reason }]} />);
      expect(screen.getByText(text)).toBeTruthy();
      expect(screen.queryByText(/Complete-plan start\/sit score/)).toBeNull();
    }
    view.rerender(<BenchDecisions {...props} decisions={[{ ...row, reason: "equal_lineup_value", evidence: { ...benchReceipt, withPlayerScore: 27 } }]} />);
    expect(screen.getByText(/either choice works/)).toBeTruthy();
    view.rerender(<BenchDecisions {...props} decisions={[{ ...row, reason: "negative_value", evidence: { ...benchReceipt, selectedScore: 0, withPlayerScore: -10 } }]} />);
    expect(screen.getByText(/Starting him would lower your score/)).toBeTruthy();
  });
  it("shows category results and projected goalie assumptions without claiming a satisfied minimum", () => {
    const row: BenchDecision = { date: "2026-10-05", gameId: "game", playerId: "goalie", reason: "category_tradeoff",
      value: 10, competingPlayerIds: [], evidence: { ...benchReceipt, scoreBasis: "category_outcomes", selectedScore: 2, withPlayerScore: 0,
        categories: [{ key: "SV%", selected: 0.9, withPlayer: 0.85, opponent: 0.8, selectedResult: "win", withPlayerResult: "win" },
          { key: "GA", selected: 0, withPlayer: 2, opponent: 1, selectedResult: "win", withPlayerResult: "loss" }],
        sources: [{ playerId: "goalie", kinds: ["baseline"], revisionIds: ["opaque"],
          participation: [{ gameId: "game", basis: "start", probability: 0.4, confirmed: false }] }] } };
    const props = { decisions: [row], nameOf: () => "Goalie" };
    const view = render(<BenchDecisions {...props} />);
    expect(screen.getByText(/Complete-plan category score: selected 2; with Goalie 0/)).toBeTruthy();
    expect(screen.getByText(/SV%: 0.9 \(win\) → 0.85 \(win\)/)).toBeTruthy();
    expect(screen.getByText(/GA: 0 \(win\) → 2 \(loss\)/)).toBeTruthy();
    expect(screen.getByText(/Start assumption: 40% · projected, not confirmed/)).toBeTruthy();
    view.rerender(<BenchDecisions {...props} decisions={[{ ...row, reason: "minimum_priority" }]} />);
    expect(screen.getByText(/Projected starts don't count until they're played/)).toBeTruthy();
    view.rerender(<BenchDecisions {...props} decisions={[{ ...row, reason: "decision_unresolved", evidence: {
      ...row.evidence!, goalie: { counts: "starts", credited: 0, required: 1, selectedProjected: 0.4, withPlayerProjected: 1 },
    } }]} />);
    expect(screen.getByText(/Recorded goalie minimum: 0 credited \/ 1 required starts/)).toBeTruthy();
    expect(screen.getByText(/Projected progress including credited results: selected 0.4; with Goalie 1/)).toBeTruthy();
    expect(screen.getByText(/Expected starts or appearances do not establish a satisfied minimum/)).toBeTruthy();
  });
  it.each([
    ["Review rules", "rso-rule-settings", "missing scoring"],
    ["Review rules", "rso-rule-settings", "no question"],
    ["See matchup", "rso-matchup-heading", "games only"],
  ])("links missing inputs to %s (%s, %s) within the one next step", async (label, targetId, state) => {
    pinMidweek();
    const workspace = defaultWorkspace();
    workspace.manualPlayers = [player];
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.rules = { ...workspace.rules, rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "Week", start: workspace.context.startDate + "T00:00:00Z", end: workspace.context.endDate + "T23:59:59Z", remaining: 2, source: "manager" }],
      scoring: { mode: "points", weights: {}, categories: [] } };
    if (state === "no question") {
      const add = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center", availability: "manager_available" as const };
      const at = new Date(Date.now() + 86_400_000).toISOString();
      workspace.manualPlayers.push(add);
      workspace.rules.scoring.weights = { GOALS: 1 };
      workspace.rules.periods[0].remaining = 0;
      workspace.intent.steps = [{ id: "add", type: "add", playerId: add.id, at, effectiveAt: at, conditional: true, dependsOn: [] }];
    }
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const games: PlanningData["games"] = [{ id: "missing-inputs", date: workspace.context.endDate,
      startsAt: workspace.context.endDate + "T23:00:00Z", teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }];
    planningState.evaluate = (snapshot, intent) => planRoster(snapshot, intent, { maxSteps: 0 });
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"),
      json: async () => ({ success: true, data: { ...data, games } }) })));
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: /^Settings/ });
    await waitFor(() => expect(nextSteps().getAllByText(/Plans count games only/).length).toBeGreaterThan(0));
    if (state === "no question") {
      fireEvent.click(nextSteps().getByRole("button", { name: "Confirm manual lineup settings" }));
      await waitFor(() => expect(nextSteps().getAllByText(/Some league rules are missing/).length).toBeGreaterThan(1));
    }
    const line = nextSteps();
    const button = line.getByRole("button", { name: label });
    const target = document.getElementById(targetId)!;
    target.scrollIntoView = vi.fn();
    fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(target));
  });
  it.each([
    ["weekly", true], ["matchup", true], ["season", true], ["second period", true],
    ["monthly", true], ["one day", true], ["editable ID", true], ["same period waiver", true],
    ["disputed reset", false], ["waiver crosses reset", false], ["overlap", false], ["missing charge", false],
    ["unknown", false], ["unverified", false], ["unlimited", false], ["no charge", false], ["available", false],
    ["already made", false], ["past", false], ["next reset", false],
  ] as const)("uses the selected pickup's actual add allowance in Next step: %s", async (state, blocked) => {
    pinMidweek();
    const workspace = defaultWorkspace();
    const add: PlanningPlayer = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center", availability: "manager_available" as const };
    if (state === "waiver crosses reset" || state === "same period waiver") {
      add.availability = "waivers";
      add.waiverClearsAt = state === "same period waiver" ? "2026-10-16T07:00:00Z" : "2026-10-19T07:00:00Z";
    }
    workspace.manualPlayers = [player, add];
    workspace.roster = [{ playerId: player.id, position: "active" }];
    if (state === "already made") workspace.roster.push({ playerId: add.id, position: "bench" });
    const at = state === "disputed reset" ? "2026-10-15T06:30:00Z" : state === "past" ? "2026-10-14T15:00:00Z" : "2026-10-15T16:00:00Z";
    const period: PlanningWorkspace["rules"]["periods"][number] = {
      id: state === "season" ? "Season" : state === "matchup" ? "Period 1" : "Week",
      start: "2026-10-12T07:00:00Z", timeZone: "America/New_York",
      end: state === "season" ? "2027-04-20T07:00:00Z" : state === "matchup" ? "2026-10-26T07:00:00Z" : "2026-10-19T07:00:00Z",
      remaining: state === "unknown" ? null : state === "available" ? 1 : 0,
      source: state === "unverified" ? "unknown" : "manager",
      ...(state === "unlimited" ? { unlimited: true } : {}),
    };
    if (state === "monthly") Object.assign(period, { id: "October", start: "2026-10-01T07:00:00Z", end: "2026-11-01T07:00:00Z" });
    if (state === "one day") Object.assign(period, { id: "Custom", start: "2026-10-15T07:00:00Z", end: "2026-10-16T07:00:00Z" });
    if (state === "editable ID") period.id = "Season week-matchup";
    if (state === "disputed reset") Object.assign(period, { start: "2026-10-15T06:00:00Z", source: "provider" });
    const split = state === "second period" || state === "next reset";
    workspace.rules = { ...workspace.rules, rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day",
      acquisitionCost: state === "no charge" ? 0 : state === "missing charge" ? null : 1, scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] },
      periods: split ? [{ ...period, end: at, remaining: state === "next reset" ? 0 : 2 },
        { ...period, id: "Matchup 2", start: at, remaining: state === "next reset" ? 2 : 0 }] : [period] };
    if (state === "overlap") workspace.rules.periods.push({ ...period, id: "Another", remaining: 2 });
    workspace.intent.steps = [{ id: "add", type: "add", playerId: add.id, at, effectiveAt: add.waiverClearsAt ?? at, conditional: true, dependsOn: [] }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    planningState.evaluate = (snapshot, intent) => planRoster(snapshot, intent, { maxSteps: 0 });
    const games: PlanningData["games"] = [{ id: "allowance", date: workspace.context.endDate,
      startsAt: workspace.context.endDate + "T23:00:00Z", teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }];
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"),
      json: async () => ({ success: true, data: { ...data, games } }) })));
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: /^Settings/ });
    const confirm = await waitFor(() => nextSteps().getByRole("button", { name: "Confirm manual lineup settings" }));
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm manual lineup settings" })).toBeNull());
    const line = nextSteps();
    const button = line.queryByRole("button", { name: "Check adds left" });
    if (["disputed reset", "waiver crosses reset", "overlap"].includes(state)) {
      expect(line.getByText("Adds left for your chosen move are unknown.")).toBeTruthy();
      expect(button).toBeTruthy();
      expect(line.queryByText(/^No adds left /)).toBeNull();
      expect(line.queryByText(/make your chosen move/)).toBeNull();
      return;
    }
    if (!blocked) {
      expect(button).toBeNull();
      expect(line.queryByText(/^No adds left /)).toBeNull();
      if (state === "already made") expect(line.queryByText(/make your chosen move/)).toBeNull();
      if (state === "past") expect(line.getByText(/time of a chosen move has passed/)).toBeTruthy();
      return;
    }
    expect(line.getByText("No adds left for this period, so your chosen move can't be made.")).toBeTruthy();
    expect(line.queryByText(/make your chosen move/)).toBeNull();
    const field = Array.from(document.querySelectorAll<HTMLInputElement>("#rso-acquisition-rules input"))
      .filter(input => input.labels?.[0]?.textContent === "Adds left")[split ? 1 : 0];
    field.scrollIntoView = vi.fn();
    fireEvent.click(button!);
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.value).toBe("0");
  });
  it("guides an empty manual workspace to existing inputs without implying acquisition readiness", async () => {
    const workspace = defaultWorkspace();
    const games: PlanningData["games"] = [{ id: "empty-roster-game", date: workspace.context.startDate,
      startsAt: `${workspace.context.startDate}T23:00:00Z`, teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }];
    planningState.evaluate = (snapshot, intent) => planRoster(snapshot, intent, { maxSteps: 0 });
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"),
      json: async () => ({ success: true, data: { ...data, games } }) })));
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("searchbox", { name: "Find a player" });
    screen.getByRole("searchbox", { name: "Find a player" }).scrollIntoView = vi.fn();
    // The checklist became the one next step on top (TJ, December 28, 2026).
    const line = within(screen.getByRole("group", { name: "Next step" }));
    expect(line.getByText(/Add roster players before selecting a plan\./)).toBeTruthy();
    expect(screen.queryByText(/Projections are ready for your lineup/)).toBeNull();
    fireEvent.click(line.getByRole("button", { name: "Edit roster" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Find a player" })));
    openSetting("Lineup changes"); expect(screen.getByLabelText("Lineup mode")).toBeTruthy();
  });
  // TJ 2026-12-06: with the rules in and no swap chosen, the checklist says so instead of "Some league rules are missing".
  it("tells a ready league with no chosen swap to pick one, not that rules are missing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-14T16:00:00Z"));
    const workspace = defaultWorkspace();
    workspace.manualPlayers = [player];
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.rules = { ...workspace.rules, rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "Week", start: `${workspace.context.startDate}T00:00:00Z`, end: `${workspace.context.endDate}T23:59:59Z`, remaining: 2, source: "manager" }],
      scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: /^Settings/ });
    const confirm = await waitFor(rulesConfirm);
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    fireEvent.click(confirm);
    // With the rules in, nothing about them waits any more.
    await waitFor(() => expect(screen.queryByText(/^Check your league/)).toBeNull());
    expect(screen.queryByText(/Some league rules are missing/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Review rules" })).toBeNull();
    expect(screen.queryByRole("button", { name: "See matchup" })).toBeNull();
  });
  it("remembers manual lineup confirmation through unrelated edits without certifying missing scoring or budgets", async () => {
    // Mid-week clock: "tomorrow" must stay inside the current Mon–Sun week (it does not on Sundays).
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-14T16:00:00Z"));
    const workspace = defaultWorkspace();
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    const members = [player, { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center", availability: "manager_available" as const }];
    workspace.manualPlayers = members;
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.rules = { ...workspace.rules, rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "Week", start: `${workspace.context.startDate}T00:00:00Z`, end: `${workspace.context.endDate}T23:59:59Z`, remaining: 2, source: "manager" }],
      scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } };
    workspace.intent.steps = [{ id: "add", type: "add", playerId: members[1].id, at: tomorrow,
      effectiveAt: tomorrow, conditional: true, dependsOn: [] }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent, { maxSteps: 0 });
      // Exercise proposal presentation with an evaluated plan, independently of candidate search.
      return { ...result, alternatives: [result.selected] };
    };
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: /^Settings/ });
    const confirm = await waitFor(rulesConfirm);
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    expect(screen.queryByText(/Your chosen moves fit your league rules/)).toBeNull();
    const select = () => screen.queryByRole("button", { name: "Select plan" });
    expect((select()?.hasAttribute("disabled") ?? true)).toBe(true);
    expect(screen.queryByText(/Fits your league rules/)).toBeNull();
    fireEvent.click(confirm);
    await waitFor(() => expect(select()).not.toBeNull());
    expect((select()?.hasAttribute("disabled") ?? true)).toBe(false);
    expect(screen.getByText(/Fits your league rules/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Weight"), { target: { value: "2" } });
    await waitFor(() => expect((select()?.hasAttribute("disabled") ?? true)).toBe(false));
    expect(screen.queryByRole("button", { name: "Confirm manual lineup settings" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Alpha Center roster position" }), { target: { value: "bench" } });
    await waitFor(() => expect((select()?.hasAttribute("disabled") ?? true)).toBe(false));
    expect(screen.queryByRole("button", { name: "Confirm manual lineup settings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove GOALS weight", hidden: true }));

    expect(screen.queryByText(/Your chosen moves fit your league rules/)).toBeNull();
    expect(nextSteps().getByText(/Enter league scoring before selecting a plan\./)).toBeTruthy();
    expect((select()?.hasAttribute("disabled") ?? true)).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).rules.scoring.weights).toEqual({});
    fireEvent.click(screen.getByText("Add point weight", { selector: "button" }));
    fireEvent.change(screen.getByLabelText("Adds used per pickup"), { target: { value: "" } });

    expect(nextSteps().getByText("Enter Adds used per pickup.")).toBeTruthy();
    expect((select()?.hasAttribute("disabled") ?? true)).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).rules.acquisitionCost).toBeNull();
  });
  it("shows the missing goalie share for its remaining team game only, independent of fantasy filters", () => {
    const workspace = defaultWorkspace(new Date("2026-10-01T12:00:00Z"));
    const game = { id: "30", date: "2026-10-02", startsAt: "2026-10-02T23:00:00Z", teamAbbreviation: "CAR",
      opponent: "NYR", scheduleRevision: "schedule", status: "scheduled" as const, home: true };
    const snapshot: PlanningSnapshot = { id: "fixture", context: { ...workspace.context, startDate: game.date, endDate: game.date },
      players: [], games: [game], forecasts: [], roster: [], rules: workspace.rules, realized: {}, opponent: null, evidence: {}, lockedAssignments: [] };
    const singular = "FORGE also gives a 12% chance to a goalie who isn't in our player list yet.";
    const plural = "FORGE also gives a 13% chance to goalies who aren't in our player list yet.";
    const note = { source: "FORGE goalie candidates", asOf: snapshot.context.asOf, seasonId: 20262027, completeness: "partial" as const, limitations: [singular] };
    const evidence = { "goalieList:30:CAR": note, "goalieList:30:NYR": note, "goalieList:31:CAR": note };
    const goalie: PlanningPlayer = { ...player, id: "7", nhlId: 7, nhlTeamId: 12, rosterRevision: "roster",
      playerClass: "goalie", eligiblePositions: ["G"], availability: "waivers", eligibilityVerified: false };
    const chance: GameForecast = { playerId: goalie.id, gameId: game.id, sourceKind: "detailed", sourceWatermark: "inputs",
      stats: { SAVES_GOALIE: 20 }, conditioning: "unconditional", startProbability: 0.88, confirmedStart: false,
      revisionId: "revision", modelVersion: "fixture", limitations: [], cutoffAt: "2026-10-01T10:00:00Z",
      issuedAt: "2026-10-01T11:00:00Z", expiresAt: game.startsAt,
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false },
      issuedContext: { version: "forge-issued-context-v1", playerId: goalie.id, gameId: game.id, nhlPlayerId: 7, seasonId: 20262027,
        teamId: 12, scheduledAt: game.startsAt, scheduleRevision: game.scheduleRevision, rosterRevision: "roster",
        observedAt: "2026-10-01T10:00:00Z", scheduleSourceUpdatedAt: null, scheduleFetchedAt: null,
        identityUpdatedAt: null, membershipCreatedAt: [] } };
    const shown = { ...snapshot, players: [goalie], forecasts: [chance] };
    const current = { currentEvidence: evidence, currentForecasts: [chance] };
    const view = render(<GoalieEvidence snapshot={shown} {...current} />);
    expect(screen.getByText(singular)).toBeTruthy();
    expect(screen.getByText(/0\.88 projected goalie starts left/)).toBeTruthy();
    view.rerender(<GoalieEvidence snapshot={shown} {...current}
      currentEvidence={{ "goalieList:30:CAR": { ...note, limitations: [plural] } }} />);
    expect(screen.getByText(plural)).toBeTruthy();
    view.rerender(<GoalieEvidence snapshot={{ ...shown, games: [{ ...game, status: "final" }] }} {...current} />);
    expect(screen.queryByText(/FORGE also gives/)).toBeNull();
    for (const forecasts of [[], [{ ...chance, startProbability: null }], [{ ...chance, revisionId: "forge:other" }],
      [{ ...chance, gameId: "31" }], [{ ...chance, playerId: "other" }], [{ ...chance, expiresAt: snapshot.context.asOf }]]) {
      view.rerender(<GoalieEvidence snapshot={{ ...shown, forecasts }} {...current} />);
      expect.soft(screen.queryByText(/FORGE also gives/)).toBeNull();
    }
    view.rerender(<AdmittedGoalieEvidence snapshot={shown} {...current} />);
    expect.soft(screen.queryByText(/FORGE also gives/)).toBeNull();
    view.rerender(<GoalieEvidence snapshot={shown} {...current} currentForecasts={[]} />);
    expect.soft(screen.queryByText(/FORGE also gives/)).toBeNull();
    view.rerender(<GoalieEvidence snapshot={{ ...shown, evidence }} />);
    expect(screen.queryByText(/FORGE also gives/)).toBeNull();
    for (const availability of ["waivers", "rostered", "unknown"] as const) {
      view.rerender(<GoalieEvidence snapshot={{ ...snapshot, evidence, players: [{ ...player, playerClass: "goalie", eligibilityVerified: false, availability }] }} />);
      expect(screen.queryByText(/FORGE also gives/)).toBeNull();
    }
  });
  it("uses eligible full-team evidence for goalie starts without capping conflicts or reviving legacy rows", () => {
    const workspace = defaultWorkspace(new Date("2026-10-01T12:00:00Z"));
    const goalies = [7, 8].map(id => ({ ...player, id: String(id), nhlId: id, nhlTeamId: 12,
      rosterRevision: "roster", playerClass: "goalie" as const, eligiblePositions: ["G"] }));
    const games: PlanningSnapshot["games"] = [2, 3].map((day, index) => ({ id: String(30 + index),
      date: `2026-10-0${day}`, startsAt: `2026-10-0${day}T23:00:00Z`, scheduleRevision: "schedule",
      teamAbbreviation: "CAR", opponent: "NYR", status: "scheduled", home: true }));
    const forecasts: GameForecast[] = goalies.map(goalie => ({ playerId: goalie.id, gameId: "30",
      sourceKind: "detailed", sourceWatermark: "inputs", stats: { SAVES_GOALIE: 20 }, conditioning: "unconditional",
      startProbability: 0.8, confirmedStart: false, revisionId: "revision", modelVersion: "fixture", limitations: [],
      cutoffAt: "2026-10-01T10:00:00Z", issuedAt: "2026-10-01T11:00:00Z", expiresAt: games[0].startsAt!,
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false },
      issuedContext: { version: "forge-issued-context-v1", playerId: goalie.id, gameId: "30", nhlPlayerId: goalie.nhlId,
        seasonId: 20262027, teamId: 12, scheduledAt: games[0].startsAt!, scheduleRevision: "schedule", rosterRevision: "roster",
        observedAt: "2026-10-01T10:00:00Z", scheduleSourceUpdatedAt: null, scheduleFetchedAt: null,
        identityUpdatedAt: null, membershipCreatedAt: [] } }));
    const snapshot: PlanningSnapshot = { id: "goalie-panel", context: { ...workspace.context, startDate: "2026-10-02", endDate: "2026-10-03" },
      players: goalies, games, forecasts, roster: [{ playerId: "7", position: "active" }], rules: workspace.rules,
      realized: {}, opponent: null, evidence: {}, lockedAssignments: [] };
    const raw = render(<><AdmittedGoalieEvidence snapshot={snapshot} />
      <AdmittedCompactSchedule snapshot={snapshot} roster={snapshot.roster} rules={snapshot.rules} players={goalies}
        assignments={[]} intent={workspace.intent} dates={games.map(game => game.date)} date={games[0].date}
        today={games[0].date} ready selectDate={vi.fn()} selectPlayer={vi.fn()} /></>);
    expect(screen.getAllByText(/projected starts not known/).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain("projected across");
    expect(screen.getAllByLabelText(/Starter unknown/).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/Projected goalie starter|Confirmed goalie starter/)).toBeNull();
    raw.unmount();
    const view = render(<GoalieEvidence snapshot={snapshot} />);
    const pairs = () => within(screen.getByRole("group", { name: "Back-to-back goalie games" }));
    expect(pairs().getByText(/Starter reports conflict/).textContent).toContain("projected starts not known");
    expect(pairs().getByText(/Starter reports conflict/).textContent).toContain("0 confirmed starts");
    const valid = forecasts.map(row => ({ ...row, startProbability: 0.4 }));
    view.rerender(<GoalieEvidence snapshot={{ ...snapshot, forecasts: valid }} />);
    expect(pairs().getByText(/0.4 projected in 1 of 2 games/)).toBeTruthy();
    expect(screen.queryByText(/Starter reports conflict/)).toBeNull();
    const late = within(screen.getByRole("group", { name: "Late goalie window" }));
    expect(late.getByText(/1 goalie option/)).toBeTruthy();
    expect(late.getByText(/0 confirmed starts/)).toBeTruthy();
    expect(late.getByText(/0.4 projected in 1 of 2 games/)).toBeTruthy();
    expect(late.getByText(/1 goalie with availability not known/)).toBeTruthy();
    view.rerender(<GoalieEvidence snapshot={{ ...snapshot, players: goalies.map(goalie => ({ ...goalie, availability: "free_agent" })),
      forecasts: valid.map(row => ({ ...row, startProbability: 0.5 })) }} />);
    expect(late.getByText(/2 goalie options/)).toBeTruthy();
    expect(late.getByText(/1 projected in 1 of 2 games/)).toBeTruthy();
    expect(late.getByText(/0 confirmed starts/)).toBeTruthy();
    for (const missing of [false, true]) {
      const partial = valid.map(row => ({ ...row, startProbability: row.playerId === "7" ? 0.4 : null }));
      view.rerender(<GoalieEvidence snapshot={{ ...snapshot, players: goalies.map(goalie => ({ ...goalie, availability: "free_agent" })),
        forecasts: missing ? partial.filter(row => row.playerId === "7") : partial }} />);
      expect(late.getByText(/0.4 projected \(partial count\)/)).toBeTruthy();
      expect(late.getByText(/1 game missing some goalies' start chances/)).toBeTruthy();
    }
    view.rerender(<GoalieEvidence snapshot={{ ...snapshot, forecasts: valid.map(row => ({ ...row,
      sourceKind: undefined, issuedContext: undefined, cutoffAt: undefined, expiresAt: undefined })) }} />);
    expect(pairs().getByText(/projected starts not known/)).toBeTruthy();
    expect(screen.queryByText(/projected across/)).toBeNull();
  });
  it("separates remaining goalie windows by the selected split without hiding unknown timing or availability", () => {
    const workspace = defaultWorkspace(new Date("2026-10-08T12:00:00Z"));
    const goalies = [1, 2, 3, 4].map(id => ({ ...player, id: String(id), nhlId: id, playerClass: "goalie" as const,
      eligiblePositions: ["G"], teamAbbreviation: id === 3 ? "NJD" : id === 4 ? "BOS" : "CAR",
      availability: id === 2 || id === 4 ? "free_agent" as const : "unknown" as const }));
    const games: PlanningSnapshot["games"] = [7, 8, 9, 10, 11, 12].map(day => ({ id: String(day), date: `2026-10-${String(day).padStart(2, "0")}`,
      startsAt: day === 10 ? null : `2026-10-${String(day).padStart(2, "0")}T23:00:00Z`,
      teamAbbreviation: day === 10 ? "NJD" : day >= 11 ? "BOS" : "CAR", opponent: "NYR", home: true,
      status: day === 11 ? "cancelled" : "scheduled" }));
    const snapshot: PlanningSnapshot = { id: "goalie-windows", context: { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11", timeZone: "UTC" },
      players: goalies, games, forecasts: [], roster: [{ playerId: "1", position: "active" }], rules: workspace.rules,
      realized: {}, opponent: null, evidence: {}, lockedAssignments: [] };
    const view = render(<GoalieEvidence snapshot={snapshot} />);
    const early = () => within(screen.getByRole("group", { name: "Early goalie window" }));
    const late = () => within(screen.getByRole("group", { name: "Late goalie window" }));
    expect(early().getByText("Early · Mon–Thu")).toBeTruthy();
    expect(early().getByText(/2 goalie options/)).toBeTruthy();
    expect(early().getByText(/1 remaining team game/)).toBeTruthy();
    expect(late().getByText(/2 remaining team games/)).toBeTruthy();
    expect(late().getByText(/1 game with start time not confirmed/)).toBeTruthy();
    expect(late().getByText(/1 goalie with availability not known/)).toBeTruthy();
    view.rerender(<GoalieEvidence snapshot={snapshot} goalieSplit="mon_wed" />);
    expect(early().getByText("Early · Mon–Wed")).toBeTruthy();
    expect(early().getByText("No remaining scheduled games in this window.")).toBeTruthy();
    expect(late().getByText("Late · Thu–Sun")).toBeTruthy();
    expect(late().getByText(/2 goalie options/)).toBeTruthy();
    expect(late().getByText(/3 remaining team games/)).toBeTruthy();
    expect(late().getByText(/projected starts not known/)).toBeTruthy();
    expect(snapshot.context).toEqual({ ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11", timeZone: "UTC" });
  });
  it.each(["test", "production"])("lists per-game estimate sources only outside production (%s build; TJ 2026-12-06)", async env => {
    vi.stubEnv("NODE_ENV", env);
    const forecast: GameForecast = { playerId: player.id, gameId: "30", conditioning: "unconditional",
      sourceKind: "baseline", stats: { GOALS: null }, tieBreakStats: { GOALS: 2 },
      allowedUses: { assignment: false, totals: false, comparison: false, conditionalTieBreak: true },
      startProbability: null, confirmedStart: false, revisionId: "rate", modelVersion: "rates-v1", limitations: [],
      cutoffAt: "2026-09-29T12:00:00Z", issuedAt: "2026-09-29T13:00:00Z", expiresAt: "2026-10-01T00:00:00Z" };
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }];
    workspace.rules = { ...workspace.rules, scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent);
      result.selected = { ...result.selected, forecastInputs: [forecast] };
      return result;
    };
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(within(screen.getByLabelText("Plan summary")).getByText("Projected points")).toBeTruthy());
    await waitFor(() => expect(screen.queryAllByText(/^Selected lineup · estimate sources$/).length > 0).toBe(env !== "production"));
  });
  it("labels the selected statistical source and its permitted uses without implying a total", () => {
    const scoring = { mode: "points" as const, weights: { GOALS: 1 }, categories: [] };
    const forecast: GameForecast = { playerId: "1", gameId: "30", conditioning: "unconditional",
      sourceKind: "baseline", stats: { GOALS: null }, tieBreakStats: { GOALS: 2 },
      allowedUses: { assignment: false, totals: false, comparison: false, conditionalTieBreak: true },
      startProbability: null, confirmedStart: false, revisionId: "rate", modelVersion: "rates-v1", limitations: [],
      cutoffAt: "2026-09-29T12:00:00Z", issuedAt: "2026-09-29T13:00:00Z", expiresAt: "2026-10-01T00:00:00Z" };
    const props = { forecasts: [forecast], scoring, nameOf: () => "Alpha", timeZone: "UTC", label: "Selected lineup" };
    const view = render(<ForecastEvidence {...props} />);
    expect(screen.getByText(/Baseline rate estimate/).textContent).toContain("Conditional ability only; assumes participation. No projected total.");
    expect(screen.getByText(/Game-estimate bundle bounds/).textContent).toContain("Sep 29");
    expect(forecastSummary([forecast], scoring)).toContain("Includes baseline estimates");
    view.rerender(<ForecastEvidence {...props} forecasts={[{ ...forecast, sourceKind: "blended", stats: { GOALS: 1 },
      allowedUses: { ...forecast.allowedUses!, totals: true, comparison: true } }]} />);
    expect(screen.getByText(/Blended detailed\/baseline estimate/).textContent).toContain("Projected total and comparison use");
    view.rerender(<ForecastEvidence {...props} forecasts={[{ ...forecast, sourceKind: "detailed", assignmentStats: { GOALS: 1 },
      allowedUses: { assignment: true, totals: false, comparison: false, conditionalTieBreak: false } }]} />);
    expect(screen.getByText(/Detailed game estimate/).textContent).toContain("Assignment use only; no projected total");
    const unavailable = { ...forecast, tieBreakStats: undefined,
      allowedUses: { assignment: false, totals: false, comparison: false, conditionalTieBreak: false } };
    view.rerender(<ForecastEvidence {...props} forecasts={[unavailable]} />);
    expect(screen.getByText(/Unavailable · Start\/sit decision unresolved/)).toBeTruthy();
    expect(forecastSummary([unavailable], scoring)).toBe("Forecast evidence unavailable");
  });
  it("shows only each target's selected source timestamps across mixed inputs and replay", () => {
    const game = { playerId: 1, nhlPlayerId: 1, seasonId: 20262027, gameId: 30, teamId: 12,
      scheduledAt: "2026-10-08T23:00:00Z", scheduleRevision: "schedule", rosterRevision: "roster" };
    const allowedUses = { assignment: true, totals: true, comparison: true, conditionalTieBreak: true };
    const detailed = { ...game, kind: "detailed" as const, sourceId: "private-detail", policyVersion: "detailed-v1",
      released: true, allowedUses, targetKey: "GOALS", unit: "count" as const, basis: "per_appearance" as const,
      mean: 8, participationIntegrated: false, cutoffAt: "2026-09-28T00:00:00Z",
      issuedAt: "2026-09-28T01:00:00Z", expiresAt: "2026-10-09T00:00:00Z", sourceWatermark: "private-watermark" };
    const baseline = { ...detailed, kind: "baseline" as const, sourceId: "private-rate", mean: 2,
      cutoffAt: "2026-09-26T00:00:00Z", issuedAt: "2026-09-27T01:00:00Z", expiresAt: "2026-10-10T00:00:00Z" };
    const participation = { ...game, basis: "appearance" as const, probability: 0.5, revisionId: "private-participation",
      released: true, allowedUses, cutoffAt: "2026-09-28T01:00:00Z", issuedAt: "2026-09-28T02:00:00Z",
      expiresAt: "2026-09-30T00:00:00Z" };
    const input = { game, now: "2026-09-29T12:00:00Z", targetKey: "GOALS", detailed, baseline, participation };
    const goals = resolveContribution(input);
    const assists = resolveContribution({ ...input, targetKey: "ASSISTS",
      detailed: { ...detailed, targetKey: "ASSISTS", released: false, issuedAt: "2026-09-29T11:00:00Z" },
      baseline: { ...baseline, targetKey: "ASSISTS", sourceId: "private-assists", cutoffAt: "2026-09-29T03:00:00Z",
        issuedAt: "2026-09-29T04:00:00Z", expiresAt: "2026-10-12T00:00:00Z" } });
    expect(goals.sourceKind).toBe("blended");
    expect(assists.sourceKind).toBe("baseline");
    const forecast = forecastFromContributions({ playerId: "1", gameId: "30", conditioning: "unconditional",
      stats: {}, startProbability: null, confirmedStart: false, revisionId: "original", modelVersion: "fixture",
      issuedAt: input.now, limitations: [] }, { GOALS: goals, ASSISTS: assists }, false);
    expect(forecast.issuedAt).toBe("2026-09-29T04:00:00Z");
    expect(forecast.expiresAt).toBe(participation.expiresAt);
    const props = { forecasts: JSON.parse(JSON.stringify([forecast])) as GameForecast[],
      scoring: { mode: "points" as const, weights: { GOALS: 1, ASSISTS: 1 }, categories: [] },
      nameOf: () => "Alpha", timeZone: "UTC", label: "Selected lineup" };
    const view = render(<ForecastEvidence {...props} />);
    const goalEvidence = screen.getByLabelText("Alpha game 30 GOALS evidence");
    expect(within(goalEvidence).getByText(/Detailed production input/).textContent).toContain("issued Sep 28, 1:00 AM UTC");
    expect(within(goalEvidence).getByText(/Baseline rate input/).textContent).toContain("issued Sep 27, 1:00 AM UTC");
    expect(within(goalEvidence).getByText(/Baseline rate input/).textContent).toContain("expires Oct 10");
    expect(within(goalEvidence).getByText(/Participation input/).textContent).toContain("issued Sep 28, 2:00 AM UTC");
    expect(goalEvidence.textContent).not.toContain("Sep 29");
    const assistEvidence = screen.getByLabelText("Alpha game 30 ASSISTS evidence");
    expect(within(assistEvidence).getByText(/Baseline rate input/).textContent).toContain("issued Sep 29, 4:00 AM UTC");
    expect(within(assistEvidence).getByText(/Baseline rate input/).textContent).toContain("expires Oct 12");
    expect(within(assistEvidence).queryByText(/Detailed production input/)).toBeNull();
    expect(assistEvidence.textContent).not.toContain("11:00 AM");
    expect(document.body.textContent).not.toContain("private-");
    view.rerender(<ForecastEvidence {...props} forecasts={[{ ...forecast, contributions: {
      ...forecast.contributions, GOALS: { ...goals, inputs: undefined } } }]} />);
    expect(within(screen.getByLabelText("Alpha game 30 GOALS evidence"))
      .getByText("Target source timestamps unavailable.")).toBeTruthy();
    const conditional = resolveContribution({ ...input, detailed: undefined, participation: undefined });
    expect(conditional.allowedUses.conditionalTieBreak).toBe(true);
    view.rerender(<ForecastEvidence {...props} scoring={{ ...props.scoring, weights: { GOALS: 1 } }}
      forecasts={[forecastFromContributions(forecast, { GOALS: conditional }, false)]} />);
    expect(screen.getByText(/Baseline rate input/)).toBeTruthy();
    expect(screen.queryByText(/Participation input/)).toBeNull();
    expect(screen.getByText(/Conditional ability only/)).toBeTruthy();
    const expired = resolveContribution({ ...input, now: "2026-10-11T00:00:00Z", detailed: undefined,
      participation: undefined });
    view.rerender(<ForecastEvidence {...props} scoring={{ ...props.scoring, weights: { GOALS: 1 } }}
      forecasts={[forecastFromContributions(forecast, { GOALS: expired }, false)]} />);
    expect(screen.getByText(/Unavailable · Start\/sit decision unresolved/)).toBeTruthy();
    expect(screen.getByText("Target source timestamps unavailable.")).toBeTruthy();
    expect(screen.queryByText(/Baseline rate input/)).toBeNull();
  });
  it("re-plans from a later day with the plan-from slider in every schedule view, then plans the full week again", async () => {
    pinMidweek(); // Wednesday 10-14 of the Mon 10-12 – Sun 10-18 week.
    const evaluated: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { evaluated.push(snapshot); return planRoster(snapshot, intent); };
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    fireEvent.click(await screen.findByRole("button", { name: "By position" }));
    const slider = () => screen.getByRole("slider", { name: "Plan from day" }) as HTMLInputElement;
    const range = () => [(screen.getByLabelText("From") as HTMLInputElement).value, (screen.getByLabelText("Through") as HTMLInputElement).value];
    expect(slider().value).toBe("2");
    expect(range()).toEqual(["2026-10-12", "2026-10-18"]);
    fireEvent.pointerDown(slider());
    fireEvent.change(slider(), { target: { value: "0" } }); // Days before today are not plannable.
    expect(slider().value).toBe("2");
    fireEvent.change(slider(), { target: { value: "4" } });
    fireEvent.pointerUp(slider());
    // Planning runs from Friday; the workspace range (and so its context) is unchanged.
    await waitFor(() => expect(evaluated.at(-1)?.context.startDate).toBe("2026-10-16"));
    expect(evaluated.at(-1)?.context.endDate).toBe("2026-10-18");
    expect(range()).toEqual(["2026-10-12", "2026-10-18"]);
    const grid = screen.getByRole("table", { name: "Lineup by position" });
    expect([...grid.querySelectorAll("th[data-date]")].map(cell => cell.getAttribute("data-date"))).toHaveLength(7);
    expect([...grid.querySelectorAll("th[data-greyed]")].map(cell => cell.getAttribute("data-date")))
      .toEqual(["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15"]);
    expect(screen.getByText(/^Planning from .*16.*; earlier days are greyed and left out\./)).toBeTruthy();
    expect(screen.getByText(/^Full week plans from today \(Wed, Oct 14\): days already played keep their recorded lineups/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show lineup by player" }));
    expect(slider().value).toBe("4");
    // Skipped days cannot be chosen; the focused day moves to the plan start.
    expect((screen.getByRole("button", { name: /^Select Wed, Oct 14/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: /^Select Fri, Oct 16/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Streaming itinerary" }));
    expect(slider().value).toBe("4");
    fireEvent.click(screen.getByRole("button", { name: "Full week" }));
    await waitFor(() => expect(evaluated.at(-1)?.context.startDate).toBe("2026-10-12"));
    expect(slider().value).toBe("2");
    expect(screen.queryByRole("button", { name: "Full week" })).toBeNull();
  });
  it("opens a saved Thursday start on the whole current week, planning from today (TJ #171)", async () => {
    pinMidweek(); // Wednesday 10-14 of the Mon 10-12 – Sun 10-18 week.
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-15" }; // Saved by the first slider, which moved the range.
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    planningState.evaluate = planRoster;
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const range = () => [(screen.getByLabelText("From") as HTMLInputElement).value, (screen.getByLabelText("Through") as HTMLInputElement).value];
    const slider = () => screen.getByRole("slider", { name: "Plan from day" }) as HTMLInputElement;
    const greyed = () => [...screen.getByRole("table", { name: "Lineup by position" }).querySelectorAll("th[data-greyed]")].map(cell => cell.getAttribute("data-date"));
    fireEvent.click(await screen.findByRole("button", { name: "By position" }));
    await waitFor(() => expect(range()).toEqual(["2026-10-12", "2026-10-18"]));
    // Every view shows Mon–Sun; planning starts today, and the played Monday and Tuesday stay greyed.
    expect([...screen.getByRole("table", { name: "Lineup by position" }).querySelectorAll("th[data-date]")].map(cell => cell.getAttribute("data-date")))
      .toEqual(["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"]);
    expect(greyed()).toEqual(["2026-10-12", "2026-10-13"]);
    expect(slider().max).toBe("6");
    expect(slider().value).toBe("2");
    expect(screen.queryByRole("button", { name: "Full week" })).toBeNull();
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).context.startDate).toBe("2026-10-12"));
  });
  it("labels unverified lineups as schedule capacity", async () => {
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const byPosition = await screen.findByRole("button", { name: "By position" });
    fireEvent.click(byPosition);
    expect(byPosition.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("table", { name: "Lineup by position" })).toBeTruthy();
    const button = screen.getByRole("button", { name: "Show lineup by player" });
    // Full label for everyone; the short "Player" is a desktop-only visual (aria-hidden) (TJ 2026-11-23).
    expect(button.firstElementChild?.textContent).toBe("By player");
    expect(button.lastElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(button.lastElementChild?.textContent).toBe("Player");
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Date controls")).toBeTruthy();
    expect(screen.queryByText("Capacity only · unverified")).toBeNull();
    expect(screen.queryByText(/This assignment shows legal schedule capacity/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show schedule-capacity assignment" })).toBeNull();
    expect(screen.queryByRole("button", { name: /suggested lineup/i })).toBeNull();
  });
  it.each([true, false])("distinguishes category comparison availability (%s) from a recommended winner", async (comparisonEligible) => {
    const workspace = defaultWorkspace();
    workspace.manualPlayers = [player];
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.rules.scoring = { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }] };
    workspace.realized = { GOALS: 0 };
    workspace.opponent = { roster: [], realized: { GOALS: 1 }, remaining: { GOALS: 0 } };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    // Exercise the comparison/certification presentation contract separately from forecast admission.
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent, { maxSteps: 0 });
      return { ...result, selected: { ...result.selected, comparisonEligible } };
    };
    const games: PlanningData["games"] = [{ id: "category-game", date: workspace.context.startDate,
      startsAt: `${workspace.context.startDate}T23:00:00Z`, teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }];
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"),
      json: async () => ({ success: true, data: { ...data, games } }) })));
    render(<RosterScheduleOptimizer />);
    const button = await screen.findByRole("button", { name: comparisonEligible ? "Show category lineup comparison" : "Show lineup by player" });
    await screen.findByText("Category outcomes");
    fireEvent.click(button);
    expect(screen.getByText("Category lineup · tradeoffs need your call")).toBeTruthy();
    expect(screen.queryByText(/Category alternatives ·/)).toBeNull();
    expect(screen.queryByText(/Best found ·/)).toBeNull();
    expect(screen.getAllByText("No moves").length).toBeGreaterThan(0);
    expect(screen.queryByText(/Optimized no(?: |-)?move/)).toBeNull();
    if (comparisonEligible) {
      expect(screen.queryByText(/Supported category values describe this lineup/)).toBeNull();
      expect(screen.getByText(/Category trade-offs are yours to weigh/)).toBeTruthy();
      expect(screen.queryByText(/Incomplete forecast, matchup or coverage evidence/)).toBeNull();
      expect(nextSteps().getByText(/Category comparisons are ready; you choose the tradeoffs/)).toBeTruthy();
    } else expect(screen.queryByText(/Incomplete forecast, matchup or coverage evidence leaves category comparisons unresolved/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show lineup analysis" })).toBeNull();
  });
  it("withholds category gains when the no-move lineup cannot satisfy a selected-player lock", () => {
    const baseline = { legal: false, budgetVerified: true, comparisonEligible: false, forecastManifestId: "same",
      limitations: ["Locked assignment for candidate on 2026-10-07 cannot be verified."],
      categoryResults: [{ key: "GOALS", own: 2, opponent: 2.5, result: "loss" }] } as PlanEvaluation;
    const selected = { ...baseline, legal: true, comparisonEligible: true, limitations: [],
      categoryResults: [{ key: "GOALS", own: 4, opponent: 2.5, result: "win" }] } as PlanEvaluation;
    render(<CategoryGains baseline={baseline} plan={selected} label="Selected plan" reviewed
      scoring={{ mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }] }} />);
    expect(screen.getByText(/your lineup locks don't work without moves/)).toBeTruthy();
    expect(screen.getByText("Not known yet")).toBeTruthy();
    expect(screen.queryByText(/No moves 2 → with plan 4/)).toBeNull();
  });
  it("distinguishes identically named Yahoo teams by league and selects the matching context", async () => {
    authState.user = { id: "owner" };
    authState.teams = ["Dummy League", "Drafted League"].map((league, index) => ({ id: `team-${index}`, external_league_id: `league-${index}`, team_name: "Same team", provider: "yahoo", team_metadata: { is_owned: true }, external_leagues: { league_name: league } }));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    fireEvent.change(workspaceControl("combobox", "Source"), { target: { value: "yahoo" } });
    expect(await screen.findByRole("option", { name: "Same team — Dummy League" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Same team — Drafted League" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "My team" }), { target: { value: "team-1" } });
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).context).toMatchObject({ teamId: "team-1", leagueId: "league-1" });
  });
  // F-25 (TJ 2026-12-06): choosing a provider preloads that provider's default team from Account settings.
  it.each([
    { label: "an owned default", yahoo: "team-1", expected: { yahoo: "team-1", fantrax: "fx-0" } },
    { label: "a default that is no longer an owned team", yahoo: "sold-team", expected: { yahoo: "manual", fantrax: "fx-0" } },
  ])("preselects each provider's default team when it is chosen, with $label", async ({ yahoo, expected }) => {
    authState.user = { id: "owner" };
    authState.teams = [...["Dummy League", "Drafted League"].map((league, index) => ({ id: `team-${index}`, external_league_id: `league-${index}`, team_name: "Same team", provider: "yahoo", team_metadata: { is_owned: true }, external_leagues: { league_name: league } })),
      { id: "fx-0", external_league_id: "fx-league", team_name: "Fantrax team", provider: "fantrax", team_metadata: { is_owned: true }, external_leagues: { league_name: "Fantrax League" } }];
    authState.preferences = [{ provider: "yahoo", default_external_team_id: yahoo }, { provider: "fantrax", default_external_team_id: "fx-0" }];
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    await act(async () => {});
    const team = () => (screen.getByRole("combobox", { name: "My team" }) as HTMLSelectElement).value;
    fireEvent.change(workspaceControl("combobox", "Source"), { target: { value: "yahoo" } });
    await waitFor(() => expect(team()).toBe(expected.yahoo));
    if (expected.yahoo !== "manual") expect(JSON.parse(window.localStorage.getItem(activeKey())!).context).toMatchObject({ teamId: "team-1", leagueId: "league-1" });
    fireEvent.change(workspaceControl("combobox", "Source"), { target: { value: "fantrax" } });
    await waitFor(() => expect(team()).toBe(expected.fantrax));
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).context).toMatchObject({ teamId: "fx-0", leagueId: "fx-league" });
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  // RSO Fantrax lane (TJ 2026-12-15): Fantrax links in Account, but its roster feed is unqualified (the route answers 409).
  // RSO must not offer Sync now, Refresh or timed upkeep for it, and must lead to a Manual roster named for the team.
  it("never syncs a linked Fantrax team and leads to a Manual roster named for it", async () => {
    authState.user = { id: "owner" };
    authState.teams = [{ id: "fx-0", external_league_id: "fx-league", team_name: "Fantrax team", provider: "fantrax", team_metadata: { is_owned: true }, external_leagues: { league_name: "Fantrax League" } }];
    const requests = vi.fn((url: string, init?: RequestInit) => { void init; return Promise.resolve({ ok: url.includes("/data?") || url.endsWith("/access"), json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync", "rso_auto_upkeep"] } } : { success: false } }); });
    vi.stubGlobal("fetch", requests);
    render(<RosterScheduleOptimizer />);
    fireEvent.change(workspaceControl("combobox", "Source"), { target: { value: "fantrax" } });
    fireEvent.change(await screen.findByRole("combobox", { name: "My team" }), { target: { value: "fx-0" } });
    expect(await screen.findByText("Roster sync unavailable · use Manual")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Refresh provider", hidden: true })).toBeNull();
    const step = nextSteps();
    expect(step.getByText(/Fantrax roster sync isn't available yet\. Use a Manual roster named for Fantrax team/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sync now" })).toBeNull();
    fireEvent.click(step.getByRole("button", { name: "Use Manual roster" }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).context).toMatchObject({ provider: "manual", teamId: "manual", leagueId: "Fantrax League · Fantrax team" }));
    expect((workspaceControl("textbox", "League name") as HTMLInputElement).value).toBe("Fantrax League · Fantrax team");
    expect(screen.getByRole("textbox", { name: "Paste roster names" })).toBeTruthy();
    expect(requests.mock.calls.some(([url]) => String(url).includes("/roster-schedule-optimizer/provider"))).toBe(false);
  });
  // Native Fantrax roster CSV (TJ 2026-12-15, via Chef): parsed in the browser, reviewed, and added only to an empty,
  // named Manual roster. Synthetic file; the header set is FHFH's documented contract.
  it("reviews a Fantrax roster file and adds it only to an empty, named Manual roster", async () => {
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "manual", leagueId: "League A", teamId: "manual" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const input = await screen.findByLabelText("Fantrax roster file (CSV)") as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    const file = (text: string) => new File([text], "roster.csv", { type: "text/csv" });
    const header = '"ID","Pos","Player","Team","Eligible","Status","Opponent","Fantasy Points","Average Fantasy Points per Game","GP","G","A","SOG","PPP","Hit","Blk"';
    const row = (pos: string, name: string, team: string, eligible: string, status: string) => `"*syn*","${pos}","${name}","${team}","${eligible}","${status}","@ZZZ","5000000","1","1","1","1","1","1","1","1"`;
    await act(async () => { fireEvent.change(input, { target: { files: [file(['"","Skaters"', header, row("C", "Alpha Center", "CAR", "C", "Taxi")].join("\n"))] } }); });
    expect((await screen.findByText(/status "Taxi", which FHFH doesn't read yet\. Nothing was added\./)).getAttribute("role")).toBe("alert");
    await act(async () => { fireEvent.change(input, { target: { files: [file(['"","Skaters"', header, row("Skt", "Alpha Center", "CAR", "C,LW", "Act"),
      row("C", "Prospect Nobody", "ZZZ", "C", "Min"), '"","","","","","","","9","","2","","","","","",""'].join("\n"))] } }); });
    const review = within(await screen.findByRole("group", { name: "Fantrax file review" }));
    expect(review.getByText("2 players: 1 matched, 0 need a match, 1 not found. Slots are this period's lineup spots, not positions.")).toBeTruthy();
    expect(review.getByText("Alpha Center · CAR · slot SKT · eligible C/LW · active")).toBeTruthy();
    expect(review.getByText(/Skipped line 5 \(blank or no player status\)\. Not used: ID, Opponent, Fantasy Points/)).toBeTruthy();
    fireEvent.click(review.getByRole("checkbox", { name: "Positions in this file match my league" }));
    fireEvent.click(review.getByRole("button", { name: "Add to League A" }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toMatchObject({
      roster: [{ playerId: "fhfh:1", position: "active" }], unresolvedNames: ["Prospect Nobody"] }));
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).manualPlayers[0]).toMatchObject({ eligiblePositions: ["C", "LW"], eligibilityVerified: true });
    expect(window.localStorage.getItem(activeKey())).not.toContain("5000000");
    await act(async () => { fireEvent.change(screen.getByLabelText("Fantrax roster file (CSV)"), { target: { files: [file(['"","Skaters"', header, row("C", "Alpha Center", "CAR", "C", "Act")].join("\n"))] } }); });
    const again = within(await screen.findByRole("group", { name: "Fantrax file review" }));
    expect((again.getByRole("button", { name: "Add to League A" }) as HTMLButtonElement).disabled).toBe(true);
    expect(again.getByText(/This roster already holds 1 player\. Remove them from My roster before importing a file; renaming the league keeps them\./)).toBeTruthy();
  });
  it("shows Load from Fantrax under Add roster only with the build switch on, and loads a chosen team through the provider route", async () => {
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "manual", leagueId: "League A", teamId: "manual" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    const off = render(<RosterScheduleOptimizer />);
    await screen.findByLabelText("Fantrax roster file (CSV)");
    expect(screen.queryByRole("group", { name: "Load from Fantrax" })).toBeNull();
    off.unmount();
    fantraxUi.on = true;
    try {
      const reads: unknown[] = [];
      vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
        if (!url.endsWith("/provider")) return fetchMock(url);
        const body = JSON.parse(String(init?.body));
        reads.push(body);
        const answer = body.read === "league-teams"
          ? { success: true, league: { access: "chosen_by_user", league: { externalLeagueKey: "leagueA01", name: "League A on Fantrax" }, teams: [{ teamKey: "ta", name: "Team A" }] } }
          : { success: true, roster: { access: "chosen_by_user", accessNote: "Chosen by you, not verified: Fantrax was not asked whether this team is yours.",
            league: { externalLeagueId: null, externalLeagueKey: "leagueA01", name: "League A on Fantrax" }, team: { externalTeamId: null, externalTeamKey: "ta", name: "Team A" },
            period: { number: 7, startDate: body.date, endDate: body.date, selectedForDate: body.date },
            players: [{ fantraxPlayerId: "fx-1", nhlPlayerId: 1, identity: "matched", status: "bench", slot: "Skt", eligiblePositions: ["C", "LW"], eligibilityVerified: false }],
            gaps: { missingIds: [], ambiguousIds: [], noEligibilityIds: [] },
            provenance: { source: "fantrax_getTeamRosters", apiVersion: "v1.8 (Beta)", fetchedAt: "2026-12-15T17:00:00.000Z", shape: "probe-seen-one-league", fantraxRequests: 3 },
            capabilities: { roster: true, availability: false, rules: false, matchup: false, acquisitions: false, limitations: [] } } };
        return Promise.resolve({ ok: true, status: 200, json: async () => answer });
      }));
      render(<RosterScheduleOptimizer />);
      const panel = within(await screen.findByRole("group", { name: "Load from Fantrax" }));
      fireEvent.click(panel.getByRole("button", { name: "League ID" }));
      fireEvent.change(panel.getByLabelText("Fantrax league ID or league page address"), { target: { value: "leagueA01" } });
      fireEvent.click(panel.getByRole("button", { name: "Find teams" }));
      await waitFor(() => expect((panel.getByRole("button", { name: "Load roster" }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(panel.getByRole("button", { name: "Load roster" }));
      // The planner's catalog carries NHL ids, so the matched player joins with his Fantrax status and eligibility.
      await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toMatchObject({ roster: [{ playerId: "fhfh:1", position: "bench" }] }));
      expect(JSON.parse(window.localStorage.getItem(activeKey())!).manualPlayers[0]).toMatchObject({ eligiblePositions: ["C", "LW"], eligibilityVerified: false });
      expect(reads).toEqual([{ provider: "fantrax", read: "league-teams", leagueId: "leagueA01" }, expect.objectContaining({ provider: "fantrax", read: "chosen-roster", leagueId: "leagueA01", teamKey: "ta" })]);
      expect(panel.getByRole("status", { name: "Fantrax sync" }).textContent).toContain("Chosen by you, not verified: Team A · League A on Fantrax");
    } finally { fantraxUi.on = false; }
  });
  it("keeps a non-empty roster's name when a Fantrax manager moves to Manual, so another league's players are never relabelled", async () => {
    authState.user = { id: "owner" };
    authState.teams = [{ id: "fx-0", external_league_id: "fx-league", team_name: "Fantrax team", provider: "fantrax", team_metadata: { is_owned: true }, external_leagues: { league_name: "Fantrax League" } }];
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "fantrax", leagueId: "fx-league", teamId: "fx-0" };
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: !url.endsWith("/provider"), json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } } : { data: null } })));
    render(<RosterScheduleOptimizer />);
    await act(async () => {});
    const step = nextSteps();
    expect(step.getByText(/It already holds 1 player and keeps its name; check they are this team's before you add more\./)).toBeTruthy();
    const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    try {
      fireEvent.click(step.getByRole("button", { name: "Use Manual roster" }));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const rosterInput = screen.getByRole("searchbox", { name: "Find a player" });
      expect(document.activeElement).toBe(rosterInput);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.contexts[0]).toBe(rosterInput);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      if (scrollDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scrollDescriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).context).toMatchObject({ provider: "manual", teamId: "manual", leagueId: "fx-league" }));
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).roster).toEqual(workspace.roster);
  });

  // F-25: a league's confirmations carry into a new week as already confirmed, in this browser only.
  it("carries a league's earlier confirmations into a new week, shows them as confirmed, and never saves them to the account itself", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team" };
    workspace.managerRuleOverrides = { goalieMinimum: { counts: "appearances" } };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const key = leagueConfirmationsKey("manager", workspace.context);
    writeLeagueConfirmations(window.localStorage, key, { version: 1, timeZone: workspace.context.timeZone, confirmedRuleNotes: ["rso-input:add-timing:same_day"] });
    const requests = vi.fn((url: string, init?: RequestInit) => { void init; return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: [] } } : { data: null } }); });
    vi.stubGlobal("fetch", requests);
    const saved = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(saved().managerRuleOverrides).toEqual({ goalieMinimum: { counts: "appearances" },
      timeZone: workspace.context.timeZone, confirmedRuleNotes: ["rso-input:add-timing:same_day"] }));
    const notice = await waitFor(() => nextSteps().getByText(/^Already confirmed for this league in an earlier week:/));
    expect(notice.textContent).toContain(`League time zone: ${workspace.context.timeZone}; Adds take effect same-day.`);
    expect(within(notice).getByRole("button", { name: "Change in League rules" })).toBeTruthy();
    // This week's own answer joins the league record.
    await waitFor(() => expect(readLeagueConfirmations(window.localStorage, key)).toMatchObject({ goalieCounts: "appearances", timeZone: workspace.context.timeZone }));
    openSetting("Answers and checks"); const list = within(document.getElementById("rso-league-confirmations")!);
    expect(list.getByText(/Goalie minimum counts appearances/).textContent).not.toContain("earlier week");
    expect(list.getByText(/League time zone:/).textContent).toContain("confirmed in an earlier week");
    fireEvent.click(list.getByRole("button", { name: `Ask again: League time zone: ${workspace.context.timeZone}` }));
    await waitFor(() => expect(saved().managerRuleOverrides.timeZone).toBeUndefined());
    expect(readLeagueConfirmations(window.localStorage, key)?.timeZone).toBeUndefined();
    expect(screen.getByText(/^Already confirmed for this league in an earlier week:/).textContent).not.toContain("League time zone");
    expect(requests.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("counts only acquired players' future games before their next drop", () => {
    const workspace = defaultWorkspace(new Date("2026-09-26T12:00:00Z"));
    const snapshot: PlanningSnapshot = { id: "gross", context: workspace.context, players: [player], roster: [], games: ["2026-09-27", "2026-09-29", "2026-10-01"].map((date, index) => ({ id: `g${index}`, date, startsAt: `${date}T23:00:00Z`, teamAbbreviation: "CAR", opponent: "NJD", home: true, status: "scheduled" })), forecasts: [], rules: workspace.rules, lockedAssignments: [], realized: {}, opponent: null, evidence: {} };
    const steps = [
      { id: "add", type: "add" as const, playerId: player.id, at: "2026-09-28T12:00:00Z", effectiveAt: "2026-09-28T12:00:00Z", conditional: true, dependsOn: [] },
      { id: "drop", type: "drop" as const, playerId: player.id, at: "2026-09-30T12:00:00Z", effectiveAt: "2026-09-30T12:00:00Z", conditional: false, dependsOn: ["add"] },
    ];
    expect(grossAcquisitionGames(steps, snapshot)).toBe(1);
  });
  it("keeps exact canonical selections and unresolved pasted names across remount", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<RosterScheduleOptimizer />);
    await screen.findByRole("searchbox", { name: "Find a player" });
    fireEvent.change(screen.getByRole("textbox", { name: "Paste roster names" }), { target: { value: "Alpha Center\nUnmatched Skater" } });
    fireEvent.click(screen.getByRole("button", { name: "Review pasted names" }));
    expect(screen.getByText("Roster review complete: 1 added, 0 already rostered, 1 unresolved. Review player evidence before planning moves.").getAttribute("role")).toBe("status");
    await waitFor(() => expect(screen.getByText("Unmatched Skater")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Remove Alpha Center" })).toBeTruthy();
    const saved = JSON.parse(window.localStorage.getItem(activeKey()) ?? "null");
    expect(saved.roster).toEqual([{ playerId: "fhfh:1", position: "bench" }]);
    expect(saved.manualPlayers).toEqual([player]);
    fireEvent.click(screen.getByLabelText("Positions match my league"));
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).manualPlayers[0].eligibilityVerified).toBe(true);
    view.unmount(); render(<RosterScheduleOptimizer />);
    expect(await screen.findByRole("button", { name: "Remove Alpha Center" })).toBeTruthy();
    expect((screen.getByLabelText("Positions match my league") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("Unmatched Skater")).toBeTruthy();
  });

  it("reports already-rostered pasted names without changing selected moves or unresolved names", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player];
    workspace.unresolvedNames = ["Unmatched Skater"];
    workspace.intent.protectedPlayerIds = [player.id];
    workspace.intent.steps = [{ id: "retained-add", type: "add", playerId: "fhfh:2", at: `${workspace.context.endDate}T12:00:00Z`, effectiveAt: `${workspace.context.endDate}T12:00:00Z`, conditional: true, dependsOn: [] }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: "Remove Alpha Center" });
    fireEvent.change(screen.getByRole("textbox", { name: "Paste roster names" }), { target: { value: "Alpha Center" } });
    fireEvent.click(screen.getByRole("button", { name: "Review pasted names" }));
    expect(screen.getByText("Roster review complete: 0 added, 1 already rostered, 0 unresolved. No new roster players were added.").getAttribute("role")).toBe("status");
    const saved = JSON.parse(window.localStorage.getItem(activeKey())!);
    expect(saved).toMatchObject({ roster: workspace.roster, intent: workspace.intent, unresolvedNames: workspace.unresolvedNames });
    expect(screen.getByRole("textbox", { name: "Paste roster names" })).toHaveProperty("value", "");
  });

  it.each([false, true])("resolves explicit unresolved-name choices without clobbering intent or existing inputs (rostered=%s)", async (rostered) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-11T12:00:00Z"));
    const reviewed = { ...player, eligiblePositions: ["C", "UTIL"], eligibilityVerified: true, canDrop: false };
    const other = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center" };
    const workspace = defaultWorkspace();
    workspace.roster = rostered ? [{ playerId: player.id, position: "bench" }] : [];
    workspace.manualPlayers = rostered ? [reviewed] : [];
    workspace.unresolvedNames = ["center", "Center", "Unmatched Skater"];
    workspace.intent.protectedPlayerIds = [player.id];
    workspace.intent.steps = [{ id: "retained-add", type: "add", playerId: other.id, at: `${workspace.context.endDate}T12:00:00Z`, effectiveAt: `${workspace.context.endDate}T12:00:00Z`, conditional: true, dependsOn: [] }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, players: [player, other] } }) })));
    const view = render(<RosterScheduleOptimizer />);
    const unresolved = await screen.findByText("Center", { exact: true });
    fireEvent.click(within(unresolved).getByRole("button", { name: "Find match" }));
    const choice = (await screen.findByText(/^Alpha Center · CAR ·/)).closest("li")!;
    fireEvent.click(within(choice).getByRole("button", { name: "Resolve" }));
    const stored = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    await waitFor(() => expect(stored().unresolvedNames).toEqual(["center", "Unmatched Skater"]));
    expect(stored().roster).toEqual([{ playerId: player.id, position: "bench" }]);
    expect(stored().manualPlayers).toEqual([rostered ? reviewed : player]);
    expect(stored().intent).toEqual(workspace.intent);
    expect(screen.getByText("Center resolved as Alpha Center.").getAttribute("role")).toBe("status");
    view.unmount();
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: "Remove Alpha Center" });
    expect(stored().unresolvedNames).toEqual(["center", "Unmatched Skater"]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(stored().unresolvedNames).toEqual(workspace.unresolvedNames));
    expect(stored().roster).toEqual(workspace.roster);
    expect(stored().manualPlayers).toEqual(workspace.manualPlayers);
    expect(stored().intent.steps).toEqual(workspace.intent.steps);
    expect(stored().intent.protectedPlayerIds).toEqual(workspace.intent.protectedPlayerIds);
  });

  it("CW474 links the currently selected date, step and player without modifying a plan or making another request", async () => {
    const workspace = seedFutureDisplayWorkspace();
    const candidate = { ...player, id: "fixture-candidate", name: "Bravo Center", availability: "manager_available" as const, eligibilityVerified: true };
    workspace.manualPlayers.push(candidate);
    workspace.intent.steps = [{ id: "fixture-step", type: "add", playerId: candidate.id,
      at: "2026-10-15T18:00:00Z", effectiveAt: "2026-10-15T18:00:00Z", conditional: false, dependsOn: [] }];
    localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const requests = vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, players: [player, candidate] } }) }));
    vi.stubGlobal("fetch", requests);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(planningTimeText()).toBeTruthy());
    await act(async () => {});
    const panel = screen.getByRole("region", { name: "Candidates and detail" });
    const prior = localStorage.getItem(activeKey());
    const calls = requests.mock.calls.length;
    const scope = () => within(panel).getByLabelText("Alternatives context");
    expect(scope().textContent).toContain("Mon, Oct 12");
    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    const step = within(screen.getByRole("region", { name: "Plan details" })).getByRole("button", { name: "View details for ADD Bravo Center" });
    step.focus(); fireEvent.click(step);
    act(() => frames.splice(0).forEach(frame => frame(0)));
    expect(scope().textContent).toContain("Thu, Oct 15");
    expect(scope().textContent).toContain("ADD Bravo Center");
    const detail = within(panel).getByRole("region", { name: "Player details for Bravo Center" });
    expect(document.activeElement).toBe(detail);
    fireEvent.click(within(detail).getByRole("button", { name: "Close player details" }));
    act(() => frames.splice(0).forEach(frame => frame(0)));
    expect(scope().textContent).not.toContain("ADD Bravo Center");
    expect(document.activeElement).toBe(step);
    expect(within(panel).queryByRole("region", { name: "Player details for Bravo Center" })).toBeNull();
    expect(localStorage.getItem(activeKey())).toBe(prior);
    expect(requests.mock.calls.length).toBe(calls);
  });

  it.each([
    ["outside", "2026-10-22T18:00:00Z", "Thu, Oct 22 is outside the current planning dates; the selected day has not changed."],
    ["skipped", "2026-10-15T18:00:00Z", "Thu, Oct 15 is skipped by your current plan start; the selected day has not changed."],
  ] as const)("CW474 R3 explains an unavailable step date (%s) without navigating or changing the plan", async (kind, effectiveAt, message) => {
    const workspace = seedFutureDisplayWorkspace();
    const candidate = { ...player, id: "fixture-candidate", name: "Bravo Center", availability: "manager_available" as const, eligibilityVerified: true };
    workspace.manualPlayers.push(candidate);
    workspace.intent.steps = [{ id: "fixture-step", type: "add", playerId: candidate.id, at: effectiveAt, effectiveAt, conditional: false, dependsOn: [] }];
    localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const evaluated: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { evaluated.push(snapshot); return planRoster(snapshot, intent); };
    const requests = vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, players: [player, candidate] } }) }));
    vi.stubGlobal("fetch", requests);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(planningTimeText()).toBeTruthy());
    if (kind === "skipped") {
      fireEvent.click(screen.getByRole("button", { name: "By position" }));
      const slider = screen.getByRole("slider", { name: "Plan from day" });
      fireEvent.pointerDown(slider); fireEvent.change(slider, { target: { value: "4" } }); fireEvent.pointerUp(slider);
      await waitFor(() => expect(evaluated.at(-1)?.context.startDate).toBe("2026-10-16"));
    }
    await act(async () => {});
    const panel = screen.getByRole("region", { name: "Candidates and detail" });
    const scope = () => within(panel).getByLabelText("Alternatives context");
    const visibleDay = kind === "skipped" ? "Fri, Oct 16" : "Mon, Oct 12";
    expect(scope().textContent).toContain("Selected day: " + visibleDay);
    const prior = localStorage.getItem(activeKey()), calls = requests.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    const step = within(screen.getByRole("region", { name: "Plan details" })).getByRole("button", { name: "View details for ADD Bravo Center" });
    step.focus(); fireEvent.click(step);
    const detail = within(panel).getByRole("region", { name: "Player details for Bravo Center" });
    const scroll = vi.fn(); detail.scrollIntoView = scroll;
    act(() => frames.splice(0).forEach(frame => frame(0)));
    expect(scope().textContent).toContain("Selected day: " + visibleDay);
    expect(scope().textContent).toContain("ADD Bravo Center");
    expect(scope().textContent).toContain(message);
    expect(document.activeElement).toBe(detail); expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    fireEvent.click(within(detail).getByRole("button", { name: "Close player details" }));
    act(() => frames.splice(0).forEach(frame => frame(0)));
    expect(scope().textContent).not.toContain(message);
    expect(document.activeElement).toBe(step);
    expect(localStorage.getItem(activeKey())).toBe(prior); expect(requests.mock.calls.length).toBe(calls);
  });

  it("CW1161 names availability separately and points a manual manager to existing candidate inputs without verifying league defaults", async () => {
    pinMidweek(); vi.stubGlobal("innerWidth", 1440);
    const candidate = { ...player, id: "unconfirmed-player", name: "Bravo Center", eligibilityVerified: true };
    const workspace = defaultWorkspace(MIDWEEK);
    workspace.manualPlayers = [player, candidate]; workspace.roster = [{ playerId: player.id, position: "bench" }];
    localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, players: [player, candidate] } }) })));
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(planningTimeText()).toBeTruthy());
    nextSteps();
    const status = () => screen.getByLabelText("Availability readiness");
    expect(status().textContent).toContain("No candidates are marked available");
    expect(status().textContent).not.toContain("Ready");
    const heading = screen.getByRole("heading", { name: "Best Fit Available" });
    const scroll = vi.fn(); heading.scrollIntoView = scroll;
    fireEvent.click(within(status()).getByRole("button", { name: "Review availability" }));
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: "nearest" }));
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("region", { name: "Candidates and detail" }).className).toContain("mobileActive");
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    const candidateButton = await screen.findByRole("button", { name: /^Bravo Center/ });
    fireEvent.click(within(candidateButton.closest("[data-rso-candidate-id]")!).getByRole("button", { name: "Mark available" }));
    await waitFor(() => expect(status().textContent).toContain("1 candidate marked available"));
    expect(screen.getAllByText("Confirm manual lineup settings", { exact: true }).length).toBeGreaterThan(0);
  });

  it.each(["expired", "recomputing", "failed refresh"] as const)("CW1161 R2 never calls retained complete schedule and manual availability current during %s", async state => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-14T16:00:00Z"));
    vi.stubGlobal("innerWidth", 1440);
    const candidate = { ...player, id: "readiness-candidate", name: "Bravo Center", availability: "manager_available" as const, eligibilityVerified: true };
    const workspace = defaultWorkspace();
    workspace.manualPlayers = [{ ...player, eligibilityVerified: true }, candidate]; workspace.roster = [{ playerId: player.id, position: "bench" }];
    writeWorkspace(localStorage, workspace, [], null);
    planningState.evaluate = planRoster;
    const initial = { kind: "baseline" as const, sourceId: "readiness-rate", policyVersion: "fixture", released: true,
      playerId: 1, nhlPlayerId: 1, seasonId: 20262027, teamId: 1, targetKey: "GOALS", unit: "count" as const,
      basis: "per_appearance" as const, mean: 1, participationIntegrated: false, cutoffAt: "2026-10-14T14:00:00Z",
      issuedAt: "2026-10-14T15:00:00Z", expiresAt: "2026-10-14T17:00:00Z", catalogExpiresAt: "2026-10-14T16:00:01Z",
      sourceWatermark: "original", scheduleRevision: "original", rosterRevision: "original" };
    const receipt: PlanningData = { ...data, players: [player, candidate], games: [{ id: "readiness-game", date: "2026-10-14", startsAt: null, teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }],
      evidence: { schedule: { source: "fixture", asOf: "2026-10-14T16:00:00Z", seasonId: 20262027, completeness: "complete", limitations: [] } }, baselineSources: [initial] };
    let mode: "initial" | "pending" | "failed" = "initial";
    let pendingCalled = 0; let release: undefined | (() => void);
    const requests = vi.fn((url: string) => {
      if (!url.includes("/data?")) return Promise.resolve({ ok: false, json: async () => ({}) });
      if (mode === "pending") { pendingCalled++; return new Promise<{ ok: boolean; json: () => Promise<unknown> }>(resolve => {
        release = () => resolve({ ok: false, json: async () => ({ success: false, error: "Synthetic readiness refresh failed" }) });
      }); }
      if (mode === "failed") return Promise.resolve({ ok: false, json: async () => ({ success: false, error: "Synthetic readiness refresh failed" }) });
      return Promise.resolve({ ok: true, json: async () => ({ success: true, data: receipt }) });
    });
    vi.stubGlobal("fetch", requests);
    render(<RosterScheduleOptimizer />);
    const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(); nextSteps();
    const availability = () => screen.getByLabelText("Availability readiness");
    const schedule = () => screen.getByText("Schedule analysis", { exact: true }).closest("li")!;
    expect(availability().textContent).toContain("Ready");
    expect(availability().textContent).toContain("1 candidate marked available");
    expect(schedule().textContent).toContain("Ready");
    const original = localStorage.getItem(activeKey());
    await advance(1000);
    expect(screen.getByRole("button", { name: "Reload projections" })).toBeTruthy();
    if (state !== "expired") {
      mode = state === "recomputing" ? "pending" : "failed";
      fireEvent.click(screen.getByRole("button", { name: "Reload projections" }));
      await advance();
      if (state === "recomputing") expect(pendingCalled).toBeGreaterThan(0);
      else expect(screen.getAllByText("Synthetic readiness refresh failed").length).toBeGreaterThan(0);
    }
    nextSteps();
    expect(availability().textContent).toContain("Waiting");
    expect(availability().textContent).not.toContain("1 candidate marked available");
    expect(schedule().textContent).toContain("Waiting");
    expect(schedule().textContent).not.toContain("The shared schedule is complete");
    expect(localStorage.getItem(activeKey())).toBe(original);
    if (release) { release(); await advance(); }
  });

  it.each([
    { source: "roster", width: 390 },
    { source: "compact", width: 1440 },
    { source: "candidate", width: 1440 },
  ])("reveals and focuses existing player detail from $source at $width without editing the plan", async ({ source, width }) => {
    vi.stubGlobal("innerWidth", width);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    const candidate = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center" };
    const workspace = defaultWorkspace();
    workspace.manualPlayers = [player, candidate];
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.intent.protectedPlayerIds = [player.id];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, players: [player, candidate] } }) })));
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: "Remove Alpha Center" });
    await waitFor(() => expect(planningTimeText()).toBeTruthy());
    await act(async () => {});
    const stored = window.localStorage.getItem(activeKey());
    if (source === "roster") {
      fireEvent.click(screen.getByRole("button", { name: "Roster" }));
      fireEvent.click(screen.getByRole("button", { name: /^Alpha Center/ }));
    } else if (source === "compact") {
      fireEvent.click(within(screen.getByRole("group", { name: "Workspace actions" })).getByRole("button", { name: "Matchup" }));
      showByPlayer();
      fireEvent.click(screen.getByRole("button", { name: /^Schedule details for Alpha Center/ }));
    } else {
      openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
      fireEvent.click(screen.getByRole("button", { name: /^Bravo Center/ }));
    }
    const detail = screen.getByRole("region", { name: `Player details for ${source === "candidate" ? candidate.name : player.name}` });
    const scroll = vi.fn(); detail.scrollIntoView = scroll;
    act(() => frames.splice(0).forEach(frame => frame(0)));
    expect(document.activeElement).toBe(detail);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    expect(screen.getByRole("region", { name: "Candidates and detail" }).className).toContain("mobileActive");
    expect(screen.getByRole("region", { name: "Candidates and detail" }).className).not.toContain("desktopHidden");
    expect(window.localStorage.getItem(activeKey())).toBe(stored);
  });

  it("CW910 rapid selected-player, date and context replacement keeps stored intent and never mutates network state", async () => {
    vi.stubGlobal("innerWidth", 1440);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-05T15:00:00Z"));
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    const bravo = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center" };
    const charlie = { ...player, id: "fhfh:3", nhlId: 3, name: "Charlie Center" };
    const workspace = defaultWorkspace();
    workspace.context.leagueId = "first";
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player, bravo, charlie];
    workspace.intent.protectedPlayerIds = [player.id];
    workspace.intent.steps = [{ id: "kept-add", type: "add", playerId: bravo.id, at: "2026-10-08T12:00:00Z", effectiveAt: "2026-10-08T12:00:00Z", conditional: true, dependsOn: [] }];
    workspace.lockedAssignments = [{ date: "2026-10-05", playerId: player.id, slotId: null }];
    localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const requests = vi.fn((url: string, _init?: RequestInit) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, players: [player, bravo, charlie] } }) }));
    vi.stubGlobal("fetch", requests);
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: "Remove Alpha Center" });
    await waitFor(() => expect(planningTimeText()).toBeTruthy());
    await act(async () => {});
    const stored = () => JSON.parse(localStorage.getItem(activeKey())!);
    const unchanged = { intent: stored().intent, lockedAssignments: stored().lockedAssignments, roster: stored().roster };
    expect(unchanged).toMatchObject({ intent: workspace.intent, lockedAssignments: workspace.lockedAssignments, roster: workspace.roster });

    fireEvent.click(within(screen.getByRole("group", { name: "Workspace actions" })).getByRole("button", { name: "Matchup" }));
    showByPlayer();
    const slider = visibleScheduleSlider();
    const initialReads = requests.mock.calls.length;
    fireEvent.change(slider, { target: { value: "2" } });
    fireEvent.change(slider, { target: { value: "3" } });
    expect(stored()).toMatchObject(unchanged);
    expect(requests.mock.calls).toHaveLength(initialReads);

    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    fireEvent.click(screen.getByRole("button", { name: /^Bravo Center/ }));
    const first = screen.getByRole("region", { name: "Player details for Bravo Center" });
    const firstScroll = vi.fn(); first.scrollIntoView = firstScroll;
    fireEvent.click(screen.getByRole("button", { name: /^Charlie Center/ }));
    const second = screen.getByRole("region", { name: "Player details for Charlie Center" });
    const secondScroll = vi.fn(); second.scrollIntoView = secondScroll;
    act(() => frames.splice(0).forEach(frame => frame(0)));
    expect(screen.queryByRole("region", { name: "Player details for Bravo Center" })).toBeNull();
    expect(firstScroll).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(second);
    expect(secondScroll).toHaveBeenCalledWith({ block: "nearest" });
    expect(stored()).toMatchObject(unchanged);

    fireEvent.click(screen.getByRole("button", { name: /^Bravo Center/ }));
    const stale = screen.getByRole("region", { name: "Player details for Bravo Center" });
    const staleScroll = vi.fn(); stale.scrollIntoView = staleScroll;
    fireEvent.change(workspaceControl("textbox", "League name"), { target: { value: "second" } });
    await waitFor(() => expect(stored().context.leagueId).toBe("second"));
    act(() => frames.splice(0).forEach(frame => frame(0)));
    expect(screen.queryByRole("region", { name: "Player details for Bravo Center" })).toBeNull();
    expect(staleScroll).not.toHaveBeenCalled();
    fireEvent.change(workspaceControl("textbox", "League name"), { target: { value: "first" } });
    await waitFor(() => expect(stored().context.leagueId).toBe("first"));
    expect(stored()).toMatchObject(unchanged);
    expect(requests.mock.calls.every(([, init]) => !init?.method || ["GET", "HEAD"].includes(init.method.toUpperCase()))).toBe(true);
  });

  it.each(["manual", "yahoo"] as const)("reloads shared schedule data for %s without changing the selected plan or refreshing a provider", async provider => {
    const workspace = seedFutureDisplayWorkspace();
    workspace.context.provider = provider;
    workspace.intent.steps = [{ id: "fixture-selected-add", type: "add", playerId: "fixture-candidate",
      at: "2026-10-15T18:00:00Z", effectiveAt: "2026-10-15T18:00:00Z", conditional: false, dependsOn: [] }];
    localStorage.setItem(activeKey(), JSON.stringify(workspace));
    // Each wait spans a fetch, a re-plan and React renders; the 1 s default expires on a loaded machine.
    const settle = { timeout: 15_000 };
    // The button is disabled while a read is in flight, and a click on a disabled button is silently dropped.
    const reload = async () => {
      const button = await waitFor(() => {
        openSetting("Schedule and forecasts"); const found = screen.getByRole("button", { name: "Reload schedule data" }) as HTMLButtonElement;
        expect(found.disabled).toBe(false);
        return found;
      }, settle);
      fireEvent.click(button);
    };
    const snapshots: PlanningSnapshot[] = [];
    planningState.evaluate = (snapshot, intent) => { snapshots.push(snapshot); return planRoster(snapshot, intent); };
    let reads = 0;
    const requests = vi.fn(async (url: string) => {
      const sharedRead = url.includes("/data?");
      if (sharedRead) reads++;
      return { ok: sharedRead, json: async () => ({ success: true,
      data: sharedRead ? { ...data, games: Array.from({ length: reads > 1 ? 2 : 1 }, (_, index) => ({
        id: `game-${index}`, date: "2026-10-15", startsAt: `2026-10-15T${index ? "23" : "20"}:00:00Z`,
        teamAbbreviation: "CAR", opponent: "OTT", home: true, status: "scheduled" as const,
      })) } : null }) };
    });
    vi.stubGlobal("fetch", requests);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(snapshots.at(-1)?.games.length).toBe(1), settle);
    await reload();
    await waitFor(() => expect(snapshots.at(-1)?.games.length).toBe(2), settle);
    expect(reads).toBe(2);
    const dataUrls = requests.mock.calls.map(([url]) => url).filter(url => url.includes("/data?"));
    const initialParams = new URL(dataUrls[0], "http://localhost").searchParams;
    const reloadParams = new URL(dataUrls[1], "http://localhost").searchParams;
    expect(initialParams.has("readToken")).toBe(false);
    expect(reloadParams.has("readToken")).toBe(false);
    expect(reloadParams.toString()).toBe(initialParams.toString());
    const saved = JSON.parse(localStorage.getItem(activeKey())!);
    expect(saved.roster).toEqual(workspace.roster);
    expect(saved.intent).toEqual(workspace.intent);
    expect(saved.rules).toEqual(workspace.rules);
    expect(saved.lockedAssignments).toEqual(workspace.lockedAssignments);
    expect(saved.context.startDate).toBe(workspace.context.startDate);
    expect(saved.context.endDate).toBe(workspace.context.endDate);
    expect(saved.context.timeZone).toBe(workspace.context.timeZone);
    expect(requests.mock.calls.some(([url]) => url.endsWith("/provider"))).toBe(false);
    await reload();
    await waitFor(() => expect(reads).toBe(3), settle);
    const repeatedUrl = requests.mock.calls.map(([url]) => url).filter(url => url.includes("/data?"))[2];
    expect(repeatedUrl).toBe(dataUrls[1]);
    if (provider === "manual") {
      fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-10-13" } });
      await waitFor(() => expect(reads).toBe(4), settle);
      const changedUrl = requests.mock.calls.map(([url]) => url).filter(url => url.includes("/data?"))[3];
      expect(new URL(changedUrl, "http://localhost").searchParams.has("readToken")).toBe(false);
    }
  }, 30_000);

  it("undoes local roster edits without changing the public snapshot", async () => {
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("searchbox", { name: "Find a player" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a player" }), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("button", { name: "Remove Alpha Center" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByRole("button", { name: "Remove Alpha Center" })).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url.includes("/data?")).length).toBe(1);
  });

  it("retains local undo when the workspace is reopened", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<RosterScheduleOptimizer />);
    fireEvent.change(await screen.findByRole("searchbox", { name: "Find a player" }), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    view.unmount();
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: "Remove Alpha Center" });
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByRole("button", { name: "Remove Alpha Center" })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).roster).toEqual([]);
  });

  it("resumes each league's local working plan when switching contexts and reopening", async () => {
    const workspace = defaultWorkspace();
    workspace.context.leagueId = "first";
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    const saved = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    const view = render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: "Remove Alpha Center" });
    fireEvent.change(workspaceControl("textbox", "League name"), { target: { value: "second" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove Alpha Center" }));
    expect(saved().roster).toEqual([]);
    fireEvent.change(workspaceControl("textbox", "League name"), { target: { value: "first" } });
    expect(saved().roster).toEqual(workspace.roster);
    view.unmount(); render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: "Remove Alpha Center" });
    fireEvent.change(workspaceControl("textbox", "League name"), { target: { value: "second" } });
    expect(saved().roster).toEqual([]);
    expect(screen.queryByRole("button", { name: "Remove Alpha Center" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(saved().context.leagueId).toBe("second");
    expect(saved().roster).toEqual(workspace.roster);
  });

  it("marks a future selected add conditional until the provider confirms it", async () => {
    const workspace = defaultWorkspace();
    workspace.rules.acquisitionTiming = "same_day";
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    openSetupTab("Filters"); await screen.findByRole("searchbox", { name: "Find candidate" });
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark available" }));
    fireEvent.click(screen.getByRole("button", { name: "Select add" }));
    const saved = JSON.parse(window.localStorage.getItem(activeKey()) ?? "null");
    expect(saved.intent.steps).toMatchObject([{ playerId: "fhfh:1", conditional: true }]);
  });

  it("times a same-day Select add at its real deadline so it stays legal on later reads", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T12:03:00Z"));
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11", timeZone: "America/New_York" };
    workspace.rules.acquisitionTiming = "same_day";
    workspace.rules.acquisitionCost = 1;
    workspace.rules.periods = [{ id: "week", start: "2026-10-06T04:00:00Z", end: "2026-10-13T04:00:00Z", remaining: 1, source: "manager" }];
    workspace.manualPlayers = [{ ...player, availability: "free_agent" }];
    const games = [{ id: "night-game", date: "2026-10-10", startsAt: "2026-10-10T23:00:00Z", teamAbbreviation: "CAR", opponent: "NJD", home: true, status: "scheduled" as const }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, games,
      evidence: { schedule: { source: "roster_optimizer_team_games", asOf: "2026-10-10T12:00:00Z", seasonId: 20262027, completeness: "complete", limitations: [] } } } }) })));
    render(<RosterScheduleOptimizer />);
    await screen.findByText("Shared schedule: complete");
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    fireEvent.click(screen.getByRole("button", { name: "Select add" }));
    const saved = JSON.parse(window.localStorage.getItem(activeKey())!);
    const intent: PlanIntent = saved.intent;
    // A minute before the 7 p.m. ET puck drop, not one minute after the click.
    expect(intent.steps).toMatchObject([{ playerId: player.id, at: "2026-10-10T22:59:00.000Z", effectiveAt: "2026-10-10T22:59:00.000Z", conditional: true }]);
    const read = (asOf: string): PlanningSnapshot => ({ id: `read:${asOf}`, context: { ...saved.context, asOf }, players: saved.manualPlayers, roster: saved.roster,
      rules: saved.rules, lockedAssignments: [], games, forecasts: [], realized: {}, opponent: null, evidence: {} });
    // The confirmation re-read and a manual Refresh provider with unchanged inputs keep the add.
    for (const asOf of ["2026-10-10T12:03:20Z", "2026-10-10T12:45:00Z"]) {
      const timeline = buildTimeline(read(asOf), intent, intent.steps);
      timeline.at("9999-12-31T23:59:59Z");
      expect(timeline.legal, timeline.limitations.join(" ")).toBe(true);
      expect(reconcileIntent(read(asOf), intent).issues).toEqual([]);
    }
    // Past-time detection still applies after the deadline.
    expect(reconcileIntent(read("2026-10-10T22:59:30Z"), intent).issues)
      .toContainEqual({ stepId: intent.steps[0].id, message: "Selected action time has passed; review this step." });
  });

  it.each([0, 2, null])("shows selected acquisition cost %s with its drop and sequence prerequisite", async (cost) => {
    const workspace = defaultWorkspace();
    const bravo = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center" };
    const charlie = { ...player, id: "fhfh:3", nhlId: 3, name: "Charlie Center" };
    workspace.manualPlayers = [player, bravo, charlie];
    workspace.rules.acquisitionCost = cost;
    workspace.intent.steps = [
      { id: "b", type: "add", playerId: bravo.id, dropPlayerId: player.id, at: workspace.context.asOf, effectiveAt: workspace.context.asOf, conditional: true, dependsOn: [] },
      { id: "c", type: "add", playerId: charlie.id, dropPlayerId: bravo.id, at: workspace.context.asOf, effectiveAt: workspace.context.asOf, conditional: true, dependsOn: ["b"] },
    ];
    workspace.intent.steps.reverse();
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const row = (await screen.findByText("ADD Charlie Center")).closest("div")!;
    expect(within(row).getByText(`Adds used: ${cost ?? "unknown"} · Drop: Bravo Center`)).toBeTruthy();
    expect(within(row).getByText("Requires: ADD Bravo Center")).toBeTruthy();
    expect(screen.getByText("Next selected action: ADD Bravo Center")).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent).toEqual(workspace.intent);
  });

  it.each([false, true])("identifies the next selected action without promoting an unresolved plan (mistimed prerequisite: %s)", async mistimedPrerequisite => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T12:00:00Z"));
    const workspace = defaultWorkspace();
    const bravo = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center" };
    workspace.manualPlayers = [player, bravo];
    workspace.intent.steps = [
      { id: "later", type: "drop", playerId: player.id, at: "2026-10-12T12:00:00Z", effectiveAt: "2026-10-12T12:00:00Z", conditional: false, dependsOn: [] },
      { id: "earlier", type: "add", playerId: bravo.id, at: "2026-10-11T12:00:00Z", effectiveAt: "2026-10-13T12:00:00Z", conditional: true, dependsOn: mistimedPrerequisite ? ["later"] : [] },
    ];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    if (mistimedPrerequisite) {
      expect(await screen.findByText("Review action times and prerequisites to identify the next move.")).toBeTruthy();
      expect(screen.queryByText(/Next selected action:/)).toBeNull();
      expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent).toEqual(workspace.intent);
      return;
    }
    const next = await screen.findByText("Next selected action: ADD Bravo Center");
    expect(next.parentElement?.textContent).toContain("Review inputs and rule checks before acting.");
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent).toEqual(workspace.intent);
    vi.setSystemTime(new Date("2026-10-11T13:00:00Z"));
    fireEvent.click(screen.getByRole("button", { name: /^Candidates$/ }));
    expect(next.parentElement?.textContent).toContain("Selected action time has passed; review the plan before acting.");
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent).toEqual(workspace.intent);
  });

  it("keeps the next selected action review-only after confirmation with unsupported rules", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T12:00:00Z"));
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-10", endDate: "2026-10-12", timeZone: "UTC" };
    const member = { ...player, canDrop: true, availability: "rostered" as const, eligibilityVerified: true };
    workspace.manualPlayers = [member];
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.rules = { ...workspace.rules, rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "week", start: "2026-10-10T00:00:00Z", end: "2026-10-13T00:00:00Z", remaining: 3, source: "manager" }],
      scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] },
      unsupported: ["Some league scoring or roster rules are unsupported."] };
    workspace.intent.steps = [{ id: "drop", type: "drop", playerId: player.id, at: "2026-10-11T12:00:00Z", effectiveAt: "2026-10-11T12:00:00Z", conditional: false, dependsOn: [] }];
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent);
      expect(result.selected.legal).toBe(true);
      expect(result.selected.budgetVerified).toBe(true);
      return result;
    };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, players: [member] } }) })));
    render(<RosterScheduleOptimizer />);
    const next = await screen.findByText("Next selected action: DROP Alpha Center");
    fireEvent.click(rulesConfirm());
    expect(next.parentElement?.textContent).toContain("Review inputs and rule checks before acting.");
    expect(next.parentElement?.textContent).not.toContain("Confirm this selected move with your provider.");
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent).toEqual(workspace.intent);
  });

  it.each([null, "C#1"].flatMap(slotId => [false, true].map(providerConflict => ({ slotId, providerConflict }))))("uses a saved manager $slotId lock through refresh, undo, save and reopen (provider conflict: $providerConflict)", async ({ slotId, providerConflict }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-08T12:00:00Z"));
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace(new Date("2026-10-08T12:00:00Z"));
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", startDate: "2026-10-09", endDate: "2026-10-10", timeZone: "UTC" };
    const members = [player, { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center", teamAbbreviation: "NJD" }].map(member => ({
      ...member, nhlTeamId: member.nhlId, rosterRevision: `roster-${member.id}`, eligibilityVerified: true, availability: "rostered" as const,
    }));
    workspace.manualPlayers = members;
    workspace.roster = members.map(member => ({ playerId: member.id, position: "active" as const }));
    workspace.rules = { ...workspace.rules, rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "week", start: workspace.context.asOf, end: "2026-10-11T00:00:00Z", remaining: 2, source: "provider" }],
      scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } };
    workspace.lockedAssignments = [{ date: workspace.context.endDate, playerId: members[slotId === null ? 0 : 1].id, slotId }];
    workspace.intent.protectedPlayerIds = [player.id];
    workspace.intent.excludedPlayerIds = ["fhfh:excluded"];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const games: PlanningSnapshot["games"] = [workspace.context.startDate, workspace.context.endDate].flatMap(date => members.map(member => ({
      id: `${member.id}:${date}`, date, startsAt: `${date}T23:00:00Z`, scheduleRevision: "schedule", teamAbbreviation: member.teamAbbreviation!, opponent: "NYR", home: true, status: "scheduled",
    })));
    const forecasts: GameForecast[] = games.map(game => {
      const member = members.find(member => member.teamAbbreviation === game.teamAbbreviation)!;
      return { playerId: member.id, gameId: game.id, stats: { GOALS: member.id === player.id ? 4 : 1 }, conditioning: "unconditional",
        sourceKind: "detailed", sourceWatermark: "fixture-inputs", startProbability: null, confirmedStart: false, revisionId: "fixture", modelVersion: "fixture", limitations: [],
        cutoffAt: workspace.context.asOf, issuedAt: workspace.context.asOf, expiresAt: game.startsAt!,
        allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false },
        issuedContext: { version: "forge-issued-context-v1", playerId: member.id, gameId: game.id, nhlPlayerId: member.nhlId!, seasonId: workspace.context.seasonId,
          teamId: member.nhlTeamId, scheduledAt: game.startsAt!, scheduleRevision: game.scheduleRevision!, rosterRevision: member.rosterRevision,
          observedAt: workspace.context.asOf, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] } };
    });
    const initial: PlanningSnapshot = { id: "connected-locks-old", context: workspace.context, players: members, roster: workspace.roster,
      games, forecasts, rules: workspace.rules, lockedAssignments: [], realized: {}, opponent: null, evidence: { schedule: { source: "synthetic complete schedule", asOf: workspace.context.asOf, seasonId: workspace.context.seasonId, completeness: "complete", limitations: [] } } };
    const refreshed: PlanningSnapshot = { ...initial, id: "connected-locks-new", context: { ...initial.context, asOf: "2026-10-08T13:00:00Z" },
      rules: { ...initial.rules, periods: [{ ...initial.rules.periods[0], remaining: 1 }] },
      lockedAssignments: [{ date: providerConflict ? workspace.context.endDate : workspace.context.startDate, playerId: player.id, slotId: "C#1" }] };
    let reads = 0;
    const evaluated: { snapshot: PlanningSnapshot; result: PlanningResult }[] = [];
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent, { maxSteps: 0 });
      if (snapshot.id.startsWith("connected-locks")) evaluated.push({ snapshot, result });
      return result;
    };
    let savedSnapshot: PlanningSnapshot | null = null;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => Promise.resolve({ ok: true, json: async () => {
      if (url.endsWith("/provider")) return { success: true, snapshot: ++reads === 1 ? initial : refreshed, capabilities: { limitations: [] } };
      if (url.endsWith("/access")) return { data: { eligible: true, capabilities: ["rso_sync", "rso_account_save"] } };
      if (url.endsWith("/workspace") && init?.method === "PUT") {
        const request = saveWorkspaceSchema.parse(JSON.parse(init.body as string));
        savedSnapshot = request.snapshot!;
        return { data: { ...request, version: 1, updatedAt: refreshed.context.asOf } };
      }
      return url.includes("/data?") ? { success: true, data: { ...data, players: members, games, forecasts } } : { data: null };
    } })));
    const latest = () => evaluated.at(-1)!;
    const assertCalculation = (currentAuthority = false) => {
      const conflict = providerConflict && currentAuthority;
      if (conflict) {
        expect(latest().snapshot.lockedAssignments).toEqual(refreshed.lockedAssignments);
        expect(nextSteps().getByText(/has its own lineup lock on .+, so your lock for .+ isn't used/)).toBeTruthy();
      } else expect(latest().snapshot.lockedAssignments).toContainEqual({ ...workspace.lockedAssignments![0], source: "manager" });
      expect(latest().result.selected).toMatchObject({ legal: true, activeGames: 2, projectedValue: conflict ? 8 : 5 });
      expect(latest().result.selected.assignments.find(row => row.date === workspace.context.endDate)?.playerId).toBe(members[conflict ? 0 : 1].id);
    };
    const view = render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(latest()?.snapshot.id).toMatch(/^connected-locks-old/));
    assertCalculation();
    openSetupTab("League & Scoring"); fireEvent.change(screen.getByRole("combobox", { name: "Plan for the minimum" }), { target: { value: "cover" } });
    vi.setSystemTime(new Date(refreshed.context.asOf));
    fireEvent.click(workspaceControl("button", "Refresh provider"));
    await waitFor(() => expect(Date.parse(latest().snapshot.context.asOf)).toBe(Date.parse(refreshed.context.asOf)));
    assertCalculation(true);
    expect(latest().snapshot.lockedAssignments).toContainEqual(refreshed.lockedAssignments[0]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    assertCalculation(true);
    expect(latest().snapshot.rules.periods[0].remaining).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    await screen.findByText("Saved to account.");
    expect(savedSnapshot).toMatchObject({ lockedAssignments: latest().snapshot.lockedAssignments });
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).lockedAssignments).toEqual(workspace.lockedAssignments);
    view.unmount(); render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(reads).toBe(3));
    assertCalculation(true);
    expect(Date.parse(latest().snapshot.context.asOf)).toBe(Date.parse(refreshed.context.asOf));
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.protectedPlayerIds).toEqual(workspace.intent.protectedPlayerIds);
  });

  it.each([
    { availability: "manager_available" as const, waiverClearsAt: null, effectiveAt: "2026-10-05T07:00:00.000Z" },
    { availability: "waivers" as const, waiverClearsAt: "2026-10-05T16:00:00Z", effectiveAt: "2026-10-05T16:00:00Z" },
  ])("selects an add using next-day rules and $availability clearance", async ({ availability, waiverClearsAt, effectiveAt }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-04T20:00:00Z"));
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-06", timeZone: "America/New_York" };
    workspace.rules.acquisitionTiming = "next_day";
    workspace.rules.acquisitionCost = 1;
    workspace.rules.periods = [{ id: "Sunday submission", start: "2026-10-04T04:00:00Z", end: "2026-10-05T04:00:00Z", remaining: 1, source: "manager" }];
    workspace.manualPlayers = [{ ...player, availability, waiverClearsAt }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    openSetupTab("Filters"); fireEvent.click(await screen.findByRole("button", { name: "All players" }));
    fireEvent.click(screen.getByRole("button", { name: "Select add" }));
    const saved = JSON.parse(window.localStorage.getItem(activeKey())!);
    expect(saved.intent.steps).toMatchObject([{ playerId: player.id, at: "2026-10-04T20:01:00.000Z", effectiveAt, conditional: true }]);
    expect(screen.getAllByText(/Sunday submission/).length).toBeGreaterThan(0);
  });

  it.each([
    { timing: "unknown" as const, availability: "manager_available" as const, warning: /Set when adds take effect in League rules before adding a player/ },
    { timing: "same_day" as const, availability: "waivers" as const, warning: /We can't tell when this waiver claim would clear/ },
  ])("leaves acquisition intent unresolved for $timing/$availability", async ({ timing, availability, warning }) => {
    const workspace = defaultWorkspace();
    workspace.rules.acquisitionTiming = timing;
    workspace.manualPlayers = [{ ...player, availability }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    openSetupTab("Filters"); fireEvent.click(await screen.findByRole("button", { name: "All players" }));
    fireEvent.click(screen.getByRole("button", { name: "Select add" }));
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.steps).toEqual([]);
    expect(screen.getByText(warning)).toBeTruthy();
  });

  // F-24 (TJ 2026-12-06): moving From past Through mid-edit sent a crossed range (workspace 400, provider 503).
  it("sends no workspace read or provider load while From is after Through, then loads the corrected range once", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", teamId: "team", leagueId: "league", startDate: "2026-10-12", endDate: "2026-10-18" };
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const ranges: string[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/provider")) {
        const body = JSON.parse(String(init?.body));
        ranges.push(`provider ${body.startDate}..${body.endDate}`);
        const snapshot: PlanningSnapshot = { id: `provider-${body.startDate}`, context: { ...workspace.context, startDate: body.startDate, endDate: body.endDate, asOf: "2026-10-12T12:00:00Z" },
          players: [player], roster: workspace.roster, rules: workspace.rules, lockedAssignments: [], games: [], forecasts: [], realized: {}, opponent: null, evidence: {} };
        return Promise.resolve({ ok: true, json: async () => ({ success: true, snapshot,
          capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: false, limitations: [] } }) });
      }
      if (url.includes("/workspace?")) { const query = new URL(url, "http://local").searchParams; ranges.push(`workspace ${query.get("startDate")}..${query.get("endDate")}`); }
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } } : { data: null } });
    }));
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(ranges).toContain("provider 2026-10-12..2026-10-18"));
    openSetting("Week and dates"); fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-10-19" } });
    const crossedAlert = () => screen.queryAllByRole("alert").some(alert => alert.textContent === "Start date must be on or before end date.");
    await waitFor(() => expect(crossedAlert()).toBe(true));
    await act(async () => {});
    expect(ranges.filter(range => range.endsWith("2026-10-19..2026-10-18"))).toEqual([]);
    fireEvent.change(screen.getByLabelText("Through"), { target: { value: "2026-10-25" } });
    await waitFor(() => expect(ranges).toContain("provider 2026-10-19..2026-10-25"));
    expect(ranges.filter(range => range === "provider 2026-10-19..2026-10-25")).toHaveLength(1);
    expect(ranges).toContain("workspace 2026-10-19..2026-10-25");
    expect(crossedAlert()).toBe(false);
  });

  // F-24 (TJ 2026-12-06): the one automatic Yahoo load must not be used up by a re-run that aborts it mid-request.
  it("retries the initial Yahoo load when an access re-check aborts it before it settles, and admits that load", async () => {
    authState.user = { id: "manager" };
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", teamId: "team", leagueId: "league" };
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player];
    const loaded: PlanningSnapshot = { id: "provider-retried", context: { ...workspace.context, asOf: "2026-10-08T12:34:00Z" },
      players: [player], roster: workspace.roster, rules: { ...workspace.rules, acquisitionCost: 1 }, lockedAssignments: [],
      games: [], forecasts: [], realized: {}, opponent: null, evidence: {} };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const signals: AbortSignal[] = [];
    let accessReads = 0;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/provider")) {
        signals.push(init!.signal!);
        // The first load hangs until the re-run aborts it; the retry answers.
        if (signals.length === 1) return new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
        return Promise.resolve({ ok: true, json: async () => ({ success: true, snapshot: loaded,
          capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: false, limitations: [] } }) });
      }
      if (url.endsWith("/access")) {
        // The second check fails (sync access drops), the third restores it.
        const ok = ++accessReads !== 2;
        return Promise.resolve({ ok, status: ok ? 200 : 503, json: async () => ({ data: { eligible: true, capabilities: ["rso_sync"] } }) });
      }
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data } : { data: null } });
    }));
    const saved = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(signals).toHaveLength(1));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(signals[0].aborted).toBe(true));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(signals).toHaveLength(2));
    await waitFor(() => expect(saved().context.asOf).toBe(loaded.context.asOf));
    expect(signals[1].aborted).toBe(false);
  });

  it("shows provider refresh feedback immediately, prevents duplicate requests and reports unchanged inputs", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", teamId: "team", leagueId: "league" };
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player];
    workspace.intent.protectedPlayerIds = [player.id];
    const initial: PlanningSnapshot = { id: "provider-initial", context: { ...workspace.context, asOf: "2026-10-08T12:00:00Z" },
      players: [player], roster: workspace.roster, rules: workspace.rules, lockedAssignments: [],
      games: [], forecasts: [], realized: {}, opponent: null, evidence: {} };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    let release!: (response: unknown) => void;
    let requestSignal: AbortSignal | null | undefined;
    let reads = 0;
    const response = (snapshot: PlanningSnapshot) => ({ ok: true, json: async () => ({ success: true, snapshot,
      capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: false, limitations: [] } }) });
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/provider")) {
        if (++reads === 1) return Promise.resolve(response(initial));
        requestSignal = init?.signal;
        return new Promise(resolve => { release = resolve; });
      }
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync", "rso_auto_upkeep"] } } : { data: null } });
    }));
    const saved = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(saved().context.asOf).toBe(initial.context.asOf));
    const refresh = workspaceControl("button", "Refresh provider") as HTMLButtonElement;
    fireEvent.click(refresh);
    expect(refresh.getAttribute("aria-busy")).toBe("true");
    expect(refresh.disabled).toBe(true);
    expect(screen.getByText("Refreshing provider inputs…").getAttribute("role")).toBe("status");
    expect(saved().intent).toEqual(workspace.intent);
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(refresh);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => {});
    expect(reads).toBe(2);
    expect(requestSignal?.aborted).toBe(false);
    const unchanged = { ...initial, id: "provider-checked", context: { ...initial.context, asOf: "2026-10-08T13:00:00Z" } };
    await act(async () => release(response(unchanged)));
    expect(screen.getByText("Yahoo has no changes. Your selected moves are kept.").getAttribute("role")).toBe("status");
    expect(refresh.disabled).toBe(false);
    expect(refresh.getAttribute("aria-busy")).toBe("false");
    expect(saved()).toMatchObject({ context: unchanged.context, roster: workspace.roster, intent: workspace.intent });
  });

  describe("access and reads when navigator.onLine is wrong", () => {
    const connected = () => {
      authState.user = { id: "manager" };
      const workspace = defaultWorkspace();
      workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team" };
      workspace.roster = [{ playerId: player.id, position: "active" }]; workspace.manualPlayers = [player];
      window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
      return workspace;
    };
    const reason = () => document.getElementById("rso-provider-refresh-status")?.textContent;
    it("loads access and planning data while the browser misreports offline", async () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      connected();
      const requests = vi.fn((url: string) => Promise.resolve({ ok: true, json: async () => url.endsWith("/access")
        ? { data: { eligible: true, capabilities: ["rso_sync"] } } : url.includes("/data?") ? { success: true, data } : { data: null } }));
      vi.stubGlobal("fetch", requests);
      render(<RosterScheduleOptimizer />);
      await waitFor(() => expect(requests.mock.calls.some(([url]) => url.endsWith("/access"))).toBe(true));
      await waitFor(() => expect(requests.mock.calls.some(([url]) => url.includes("/data?"))).toBe(true));
      await waitFor(() => expect(requests.mock.calls.some(([url]) => url.endsWith("/provider"))).toBe(true));
      expect(screen.queryByText("Checking access for provider synchronization…")).toBeNull();
      expect(screen.queryByText(/You are offline/)).toBeNull();
    });
    it("shows offline only after a request actually fails to reach the network", async () => {
      connected();
      vi.stubGlobal("fetch", vi.fn((url: string) => url.endsWith("/access") ? Promise.reject(new TypeError("Failed to fetch"))
        : Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data } : { data: null } })));
      render(<RosterScheduleOptimizer />);
      await waitFor(() => expect(reason()).toBe("You are offline. Reconnect to refresh provider inputs; your selected plan is preserved."));
      expect(screen.queryByText("Checking access for provider synchronization…")).toBeNull();
    });
    it("never leaves Checking access up when the check hangs", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      connected();
      const requests = vi.fn((url: string) => url.endsWith("/access") ? new Promise(() => undefined)
        : Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data } : { data: null } }));
      vi.stubGlobal("fetch", requests);
      const view = render(<RosterScheduleOptimizer />);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(reason()).toBe("Checking access for provider synchronization…");
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(reason()).toBe("Provider refresh is disabled until access can be verified. Try again shortly.");
      await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
      expect(requests.mock.calls.filter(([url]) => url.endsWith("/access"))).toHaveLength(2);
      expect(requests.mock.calls.some(([url]) => url.endsWith("/provider"))).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Retry access check" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(requests.mock.calls.filter(([url]) => url.endsWith("/access"))).toHaveLength(3);
      view.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(requests.mock.calls.filter(([url]) => url.endsWith("/access"))).toHaveLength(3);
    });

    it("recovers once after a cold access timeout without waiting five minutes or changing the selected plan", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      const workspace = connected();
      let accessReads = 0;
      let finishInitial!: (response: unknown) => void;
      const requests = vi.fn((url: string) => {
        if (url.endsWith("/access") && ++accessReads === 1) return new Promise(resolve => { finishInitial = resolve; });
        return Promise.resolve({ ok: true, json: async () => url.endsWith("/access")
          ? { data: { eligible: true, capabilities: ["rso_sync"] } }
          : url.includes("/data?") ? { success: true, data } : { data: null } });
      });
      vi.stubGlobal("fetch", requests);
      render(<RosterScheduleOptimizer />);
      await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
      expect(reason()).toBe("Provider refresh is disabled until access can be verified. Try again shortly.");
      expect(requests.mock.calls.some(([url]) => url.endsWith("/provider"))).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
      expect(accessReads).toBe(2);
      expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByRole("button", { name: "Retry access check" })).toBeNull();
      await act(async () => { finishInitial({ ok: true, json: async () => ({ data: { eligible: false, capabilities: [] } }) }); });
      expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(false);
      expect(JSON.parse(localStorage.getItem(activeKey())!)).toMatchObject({ roster: workspace.roster, intent: workspace.intent });
    });

    it.each([200, 403, 503])("retries only transient access responses, without granting sync after status %s", async status => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      connected();
      const requests = vi.fn((url: string) => Promise.resolve(url.endsWith("/access")
        ? { ok: status === 200, status, json: async () => ({ data: { eligible: false, capabilities: [] } }) }
        : { ok: true, json: async () => url.includes("/data?") ? { success: true, data } : { data: null } }));
      vi.stubGlobal("fetch", requests);
      render(<RosterScheduleOptimizer />);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(requests.mock.calls.filter(([url]) => url.endsWith("/access"))).toHaveLength(status === 503 ? 2 : 1);
      expect(requests.mock.calls.some(([url]) => url.endsWith("/provider"))).toBe(false);
      expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(true);
    });
  });

  it.each([
    { user: null, sync: false, teamId: "team", reason: "Sign in to check access for provider synchronization." },
    { user: { id: "manager" }, sync: false, teamId: "team", reason: "Yahoo and Fantrax sync require premium access: $4.99 monthly or a $24.99 season pass ending July 1, 2027. Your account connection is unchanged." },
    { user: { id: "manager" }, sync: true, teamId: "manual", reason: "Select an owned team before refreshing provider inputs." },
  ])("explains unavailable provider refresh for user $user, sync $sync and team '$teamId'", async ({ user, sync, teamId, reason }) => {
    authState.user = user;
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: teamId.trim() ? teamId : "manual" };
    // Signed out, only the anonymous manual slot exists; choose Yahoo in the session instead of restoring it.
    if (user) window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const requests = vi.fn((url: string) => Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: sync, capabilities: sync ? ["rso_sync"] : [] } } : { data: null } }));
    vi.stubGlobal("fetch", requests);
    render(<RosterScheduleOptimizer />);
    if (!user) fireEvent.change(screen.getByLabelText("Source"), { target: { value: "yahoo" } });
    const refresh = workspaceControl("button", "Refresh provider") as HTMLButtonElement;
    await waitFor(() => expect(document.getElementById(refresh.getAttribute("aria-describedby")!)?.textContent).toBe(reason));
    expect(refresh.disabled).toBe(true);
    fireEvent.click(refresh);
    await act(async () => {});
    expect(requests.mock.calls.some(([url]) => url.endsWith("/provider"))).toBe(false);
    if (user) expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toEqual({ ...workspace, context: { ...workspace.context, teamId } });
  });

  // The generic refresh error path, formerly driven through Fantrax, now through Yahoo's one automatic load.
  it.each([
    { ok: false, body: { success: false, error: "Connected refresh is unavailable for this provider. Use manual inputs." }, reason: "Connected refresh is unavailable for this provider. Use manual inputs." },
    { ok: true, body: { success: true }, reason: "Provider refresh returned no inputs. Try again or continue manually." },
  ])("explains unavailable Yahoo inputs without reporting success or replacing saved inputs: $reason", async ({ ok, body, reason }) => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.endsWith("/provider") ? ok : true, json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } }
        : url.endsWith("/provider") ? body : { data: null } })));
    render(<RosterScheduleOptimizer />);
    expect((await screen.findByRole("alert")).textContent).toContain(reason);
    expect(screen.queryByText(/Updated from Yahoo|Yahoo has no changes/)).toBeNull();
    expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toEqual(workspace);
  });

  // Fantrax was the only provider reaching timed upkeep and its error path; it now never requests provider inputs
  // (the route answers 409 until its roster feed is qualified), so it explains why and leaves saved inputs untouched.
  it("CW1161 R4 Fantrax saved roster never reports current availability or requests provider data", async () => {
    pinMidweek(); authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "fantrax", leagueId: "league", teamId: "team" };
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player, { ...player, id: "fixture-fantrax", availability: "manager_available" }];
    writeWorkspace(localStorage, workspace, [], authState.user.id);
    const requests = vi.fn((url: string) => Promise.resolve({ ok: !url.endsWith("/provider"), json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync", "rso_auto_upkeep"] } } : { data: null } }));
    vi.stubGlobal("fetch", requests);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(requests.mock.calls.some(([url]) => url.endsWith("/access"))).toBe(true));
    await waitFor(() => expect(nextSteps().getByLabelText("Availability readiness").textContent).toContain("Waiting"));
    expect(requests.mock.calls.some(([url]) => url.endsWith("/provider"))).toBe(false);
  });

  it("explains Fantrax's unavailable provider inputs without requesting them, reporting success or replacing saved inputs", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "fantrax", leagueId: "league", teamId: "team" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const requests = vi.fn((url: string) => Promise.resolve({ ok: !url.endsWith("/provider"), json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync", "rso_auto_upkeep"] } }
        : url.endsWith("/provider") ? { success: false, error: "Fantrax settings and identity imports remain available in account settings." } : { data: null } }));
    vi.stubGlobal("fetch", requests);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(requests.mock.calls.some(([url]) => url.endsWith("/access"))).toBe(true));
    await act(async () => {});
    expect(document.getElementById("rso-provider-refresh-status")?.textContent).toBe("Fantrax roster sync isn't available yet. Your Account link is unchanged. Load your roster under Source: Manual, then Add roster.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Updated from|has no changes/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh provider", hidden: true })).toBeNull();
    expect(requests.mock.calls.some(([url]) => url.endsWith("/provider"))).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toEqual(workspace);
  });

  it("renders an unknown range ledger without inventing zero contribution or a unique replacement", () => {
    const view = render(<RosterContribution name="Alpha" nameOf={id => id} />);
    expect(screen.getByLabelText("Alpha range contribution")).toHaveProperty("open", false);
    for (const label of ["Remaining GP: unknown", "AGP: unknown", "DUST/bench: unknown", "Active points: unavailable"])
      expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.getByText(/Projected points in your lineup: not known/)).toBeTruthy();
    view.rerender(<RosterContribution name="Alpha" nameOf={id => id} contribution={{ playerId: "a",
      scheduledGames: null, knownScheduledGames: 2, activeGames: null, knownActiveGames: 1,
      benchGames: null, knownBenchGames: 1, projectedPoints: null,
      days: [{ date: "2026-10-05", gameId: "g", state: "bench", reason: "unresolved_quality", competingPlayerIds: ["Bravo", "Charlie"] }] }} />);
    for (const label of ["Remaining GP: 2+ known", "AGP: 1+ known", "DUST/bench: 1+ known", "Active points: unavailable"])
      expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.getByText(/Starting in his spots: Bravo, Charlie$/)).toBeTruthy();
  });

  it("keeps supported active points visible in the collapsed metric row and reserve separate from bench", () => {
    const contribution = { playerId: "a", scheduledGames: 4, knownScheduledGames: 4, activeGames: 3, knownActiveGames: 3,
      benchGames: 1, knownBenchGames: 1, projectedPoints: 12.375,
      days: [{ date: "2026-10-05", gameId: "g", state: "reserve" as const, competingPlayerIds: [] }] };
    const view = render(<RosterContribution name="Alpha" nameOf={id => id} contribution={contribution} />);
    const details = screen.getByLabelText("Alpha range contribution");
    expect(details).toHaveProperty("open", false);
    const summary = within(details.querySelector("summary")!);
    for (const label of ["Remaining GP: 4", "AGP: 3", "DUST/bench: 1", "Active points: 12.4"])
      expect(summary.getByLabelText(label)).toBeTruthy();
    expect(within(details).getByText(/In a reserve slot/)).toBeTruthy();
    view.rerender(<RosterContribution name="Alpha" nameOf={id => id} contribution={{ ...contribution,
      activeGames: 0, knownActiveGames: 0, benchGames: 0, knownBenchGames: 0, projectedPoints: 0 }} />);
    expect(summary.getByLabelText("AGP: 0")).toBeTruthy();
    expect(summary.getByLabelText("DUST/bench: 0")).toBeTruthy();
    expect(summary.getByLabelText("Active points: 0.0")).toBeTruthy();
    expect(screen.queryByText(/DROP|low usable contribution/)).toBeNull();
  });

  it("keeps unmatched roster contributions explicitly unknown without changing persistence", async () => {
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: "unmatched", position: "bench" }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    planningState.evaluate = planRoster;
    render(<RosterScheduleOptimizer />);
    await screen.findByText("Unmatched ID unmatched");
    const ledger = screen.getByLabelText("unmatched range contribution");
    for (const label of ["Remaining GP: unknown", "AGP: unknown", "DUST/bench: unknown", "Active points: unavailable"])
      expect(within(ledger).getByLabelText(label)).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).roster).toEqual(workspace.roster);
  });

  it("reads back legal crowded-day assignments through nonzero plan refresh, Undo and reopen", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-08T12:00:00Z"));
    authState.user = { id: "local-acceptance-manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", teamId: "team", leagueId: "league",
      startDate: "2026-10-08", endDate: "2026-10-08", timeZone: "UTC" };
    const alpha = { ...player, eligibilityVerified: true, availability: "rostered" as const, canDrop: true };
    const bravo = { ...alpha, id: "fhfh:2", nhlId: 2, name: "Bravo Center" };
    const charlie = { ...alpha, id: "fhfh:3", nhlId: 3, name: "Charlie Center", teamAbbreviation: "BOS" };
    workspace.manualPlayers = [alpha, bravo, charlie];
    workspace.roster = workspace.manualPlayers.map(row => ({ playerId: row.id, position: "bench" }));
    workspace.rules = { ...workspace.rules, rosterSlots: { C: 1, BN: 2 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } };
    workspace.lockedAssignments = [{ date: workspace.context.startDate, playerId: alpha.id, slotId: "C#1", source: "manager" }];
    workspace.intent.protectedPlayerIds = [alpha.id];
    workspace.intent.excludedPlayerIds = [charlie.id];
    workspace.intent.steps = [{ id: "selected-drop", type: "drop", playerId: charlie.id,
      at: "2026-10-08T14:00:00Z", effectiveAt: "2026-10-08T14:00:00Z", conditional: false, dependsOn: [] }];
    const initial: PlanningSnapshot = { id: "local-provider-old", context: workspace.context,
      players: workspace.manualPlayers, roster: workspace.roster, rules: workspace.rules, lockedAssignments: workspace.lockedAssignments,
      games: [{ id: "local-game", date: workspace.context.startDate, startsAt: "2026-10-08T20:00:00Z",
        teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }],
      forecasts: [], realized: {}, opponent: null, evidence: { schedule: { source: "Local fixture", asOf: workspace.context.asOf,
        seasonId: workspace.context.seasonId, completeness: "complete", limitations: [] } } };
    const refreshed: PlanningSnapshot = { ...initial, id: "local-provider-new", context: { ...initial.context, asOf: "2026-10-08T13:00:00Z" },
      players: initial.players.map(row => row.id === bravo.id ? { ...row, eligiblePositions: ["C", "LW"] } : row),
      rules: { ...initial.rules, rosterSlots: { C: 1, LW: 1, BN: 1 } } };
    let providerReads = 0;
    const fetch = vi.fn((url: string) => Promise.resolve(url.endsWith("/provider")
      ? { ok: true, json: async () => ({ success: true, snapshot: ++providerReads === 1 ? initial : refreshed,
        capabilities: { roster: true, settings: true, availability: true, waivers: false, acquisitions: false, limitations: [] } }) }
      : { ok: true, json: async () => url.includes("/data?") ? { success: true, data: { ...data, games: initial.games, evidence: initial.evidence } }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } } : { data: null } }));
    vi.stubGlobal("fetch", fetch);
    let evaluated: { snapshot: PlanningSnapshot; result: PlanningResult };
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent);
      evaluated = { snapshot, result };
      return result;
    };
    const saved = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    const assertReadback = async (assignments: [string, string][]) => {
      expect(evaluated.result.selected).toMatchObject({ legal: true, activeGames: assignments.length,
        projectedValue: null, comparisonEligible: false, recommendation: { eligible: false, mode: "schedule_capacity" } });
      expect(evaluated.result.selected.assignments.map(row => [row.playerId, row.slotId]).sort()).toEqual(assignments);
      const groups = compactGroups({ snapshot: evaluated.snapshot, roster: evaluated.snapshot.roster, rules: evaluated.snapshot.rules,
        players: evaluated.snapshot.players, assignments: evaluated.result.selected.assignments, intent: saved().intent,
        date: workspace.context.startDate, ready: true });
      expect(groups.flatMap(group => group.rows).filter(row => row.assigned).map(row => [row.playerId, row.slot]).sort()).toEqual(assignments);
      await waitFor(() => expect(screen.getAllByRole("button", { name: /Schedule details for .*Fantasy assigned/ })).toHaveLength(assignments.length));
      expect(screen.getByRole("button", { name: "Show lineup by player" }).getAttribute("aria-pressed")).toBe("true");
      expect(saved().intent.steps).toEqual(workspace.intent.steps);
    };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const view = render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(providerReads).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Show lineup by player" }));
    await assertReadback([[alpha.id, "C#1"]]);
    expect(within(screen.getByLabelText("Alpha Center range contribution")).getByLabelText("AGP: 1")).toBeTruthy();
    expect(within(screen.getByLabelText("Bravo Center range contribution")).getByLabelText("DUST/bench: 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Schedule details for Bravo Center, BN/ }).getAttribute("aria-label")).toContain("Local Bench");
    openSetupTab("League & Scoring"); fireEvent.change(screen.getByRole("combobox", { name: "Plan for the minimum" }), { target: { value: "cover" } });
    fireEvent.click(workspaceControl("button", "Refresh provider"));
    await waitFor(() => expect(saved().context.asOf).toBe(refreshed.context.asOf));
    await assertReadback([[alpha.id, "C#1"], [bravo.id, "LW#1"]]);
    expect(within(screen.getByLabelText("Bravo Center range contribution")).getByLabelText("AGP: 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(saved().intent.goalieCoverage).toBe("accept_risk");
    expect(saved()).toMatchObject({ context: refreshed.context, rules: refreshed.rules, roster: refreshed.roster,
      lockedAssignments: workspace.lockedAssignments, intent: { protectedPlayerIds: [alpha.id], excludedPlayerIds: [charlie.id] } });
    await assertReadback([[alpha.id, "C#1"], [bravo.id, "LW#1"]]);
    view.unmount();
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(providerReads).toBe(3));
    fireEvent.click(screen.getByRole("button", { name: "Show lineup by player" }));
    await assertReadback([[alpha.id, "C#1"], [bravo.id, "LW#1"]]);
    expect(saved().intent.goalieCoverage).toBe("accept_risk");
    expect(fetch.mock.calls.every(([url]) => url.startsWith("/api/v1/roster-schedule-optimizer/"))).toBe(true);
  });

  it("keeps refreshed provider authority through undo and reopen without replacing selected moves", async () => {
    pinMidweek();
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", teamId: "team", leagueId: "league" };
    const candidate = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center", availability: "free_agent" as const };
    const newRosterPlayer = { ...player, id: "fhfh:3", nhlId: 3, name: "Charlie Center", availability: "rostered" as const };
    workspace.roster = [{ playerId: player.id, position: "active" }];
    workspace.manualPlayers = [player, candidate];
    workspace.lockedAssignments = [{ date: workspace.context.startDate, playerId: player.id, slotId: "C#1" }];
    workspace.intent.protectedPlayerIds = [player.id];
    workspace.intent.excludedPlayerIds = [newRosterPlayer.id];
    workspace.intent.steps = [{ id: "selected-add", type: "add", playerId: candidate.id,
      at: `${workspace.context.endDate}T12:00:00Z`, effectiveAt: `${workspace.context.endDate}T12:00:00Z`, conditional: true, dependsOn: [] }];
    workspace.rules.acquisitionTiming = "same_day";
    workspace.rules.periods = [{ id: "Week", start: workspace.context.asOf, end: `${workspace.context.endDate}T23:59:59Z`, remaining: 2, source: "provider" }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const initial: PlanningSnapshot = { id: "provider-old", context: { ...workspace.context, asOf: "2026-10-08T12:00:00Z" },
      players: [player, candidate], roster: workspace.roster, rules: workspace.rules, lockedAssignments: workspace.lockedAssignments,
      games: [], forecasts: [], realized: {}, opponent: null, evidence: {} };
    const refreshed: PlanningSnapshot = { ...initial, id: "provider-new", context: { ...initial.context, asOf: "2026-10-08T13:00:00Z" },
      players: [...initial.players.map(row => row.id === candidate.id ? { ...row, availability: "rostered" as const } : row), newRosterPlayer], roster: [...initial.roster, { playerId: newRosterPlayer.id, position: "bench" }],
      rules: { ...initial.rules, periods: [{ ...initial.rules.periods[0], remaining: 1 }] } };
    let providerReads = 0;
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/provider")) {
        const read = ++providerReads;
        return Promise.resolve(read === 3 ? { ok: false, json: async () => ({ success: false, error: "Provider temporarily unavailable." }) }
          : { ok: true, json: async () => ({ success: true, snapshot: read === 1 ? initial : refreshed,
            capabilities: { roster: true, settings: true, availability: true, waivers: false, acquisitions: false, limitations: [] } }) });
      }
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } } : { data: null } });
    }));
    const saved = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    const view = render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(saved().context.asOf).toBe(initial.context.asOf));
    openSetupTab("League & Scoring"); fireEvent.change(screen.getByRole("combobox", { name: "Plan for the minimum" }), { target: { value: "cover" } });
    fireEvent.click(workspaceControl("button", "Refresh provider"));
    await waitFor(() => expect(saved().context.asOf).toBe(refreshed.context.asOf));
    expect(screen.getByText("Updated from Yahoo. Your selected moves are kept.").getAttribute("role")).toBe("status");
    const beforeFailure = saved();
    fireEvent.click(workspaceControl("button", "Refresh provider"));
    expect(await screen.findByText("Provider temporarily unavailable.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Try Refresh provider again.");
    expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(false);
    expect(saved()).toEqual(beforeFailure);
    fireEvent.click(workspaceControl("button", "Refresh provider"));
    expect(await screen.findByText("Yahoo has no changes. Your selected moves are kept.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saved()).toEqual(beforeFailure);
    view.unmount();
    const reopened = render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(providerReads).toBe(5));
    await waitFor(() => expect(nextSteps().getByText("Bravo Center is no longer verified as available.")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(nextSteps().getByText("Bravo Center is no longer verified as available.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept suggested repair" })).toBeTruthy();
    expect(saved()).toMatchObject({ context: refreshed.context, rules: refreshed.rules, roster: refreshed.roster,
      lockedAssignments: workspace.lockedAssignments, intent: { goalieCoverage: "accept_risk", steps: workspace.intent.steps,
        protectedPlayerIds: workspace.intent.protectedPlayerIds, excludedPlayerIds: workspace.intent.excludedPlayerIds } });
    expect(saved().manualPlayers.some((row: { id: string }) => row.id === newRosterPlayer.id)).toBe(true);
    reopened.unmount(); render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(saved().context.asOf).toBe(refreshed.context.asOf));
    expect(saved().rules.periods[0].remaining).toBe(1);
    expect(saved().roster).toEqual(refreshed.roster);
    expect(saved().intent.steps).toEqual(workspace.intent.steps);
    expect(saved().lockedAssignments).toEqual(workspace.lockedAssignments);
  });

  it.each([
    { label: "My team", value: "second-team", field: "teamId" as const },
    { label: "Through", value: "2026-11-10", field: "endDate" as const },
    { label: "League time zone", value: "America/Chicago", field: "timeZone" as const },
  ])("refreshes the selected $field and ignores a late response for the previous scope", async ({ label, value: listed, field }) => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "first-league", teamId: "team", timeZone: "UTC" };
    authState.teams = [ownedTeam("team", "first-league"), ownedTeam("second-team", "second-league")];
    // The default range follows today's clock; a fixed Through date can fall before it, and a crossed range sends nothing (F-24).
    const value = field === "endDate" ? new Date(Date.parse(`${workspace.context.endDate}T12:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10) : listed;
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const pending: { init?: RequestInit; resolve: (response: unknown) => void }[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/provider")) return new Promise(resolve => pending.push({ init, resolve }));
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } } : { data: null } });
    }));
    const saved = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].init?.signal?.aborted).toBe(false);
    expect(await screen.findByText("Refreshing provider inputs…")).toBeTruthy();
    fireEvent.change(await screen.findByLabelText(label), { target: { value } });
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[0].init?.signal?.aborted).toBe(true);
    expect(saved().context[field]).toBe(value);
    const snapshot = (context: PlanningSnapshot["context"]): PlanningSnapshot => ({ id: `scope:${context.asOf}`, context,
      players: [player], roster: [{ playerId: player.id, position: "bench" }], rules: workspace.rules,
      lockedAssignments: [], games: [], forecasts: [], realized: {}, opponent: null, evidence: {} });
    const response = (context: PlanningSnapshot["context"]) => ({ ok: true, json: async () => ({ success: true, snapshot: snapshot(context),
      capabilities: { roster: true, settings: true, availability: true, waivers: false, acquisitions: false, limitations: [] } }) });
    const currentContext = { ...saved().context, asOf: "2026-10-08T13:00:00Z" };
    await act(async () => pending[1].resolve(response(currentContext)));
    expect(saved().context).toEqual(currentContext);
    expect(screen.getByText("Updated from Yahoo. Your selected moves are kept.")).toBeTruthy();
    await act(async () => pending[0].resolve(response({ ...workspace.context, asOf: "2026-10-08T12:00:00Z" })));
    expect(saved().context).toEqual(currentContext);
    expect(saved().roster).toEqual(snapshot(currentContext).roster);
    expect(screen.getByText("Updated from Yahoo. Your selected moves are kept.")).toBeTruthy();
    expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(false);
  });

  it("adopts Yahoo's league timezone without losing the selected team, horizon or intent", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", timeZone: "UTC" };
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    workspace.manualPlayers = [player];
    workspace.intent.protectedPlayerIds = [player.id];
    workspace.intent.excludedPlayerIds = ["fhfh:excluded"];
    const providerPlayer = { ...player, availability: "rostered" as const };
    const snapshot: PlanningSnapshot = { id: "provider-league-zone", context: { ...workspace.context, timeZone: "America/New_York" },
      players: [providerPlayer], roster: [{ playerId: player.id, position: "active" }], games: [], forecasts: [],
      rules: { ...workspace.rules, rosterSlots: { C: 1 } }, lockedAssignments: [], realized: {}, opponent: null, evidence: {} };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const requests = vi.fn((url: string, init?: RequestInit) => Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } }
        : url.endsWith("/provider") ? { success: true, snapshot,
          capabilities: { roster: true, settings: true, availability: true, waivers: false, acquisitions: false, limitations: [] } } : { data: null } }));
    vi.stubGlobal("fetch", requests);
    render(<RosterScheduleOptimizer />);
    const saved = () => JSON.parse(window.localStorage.getItem(activeKey())!);
    await waitFor(() => expect(saved().context).toEqual(snapshot.context));
    expect(saved()).toMatchObject({ roster: snapshot.roster, rules: snapshot.rules, intent: workspace.intent });
    expect(screen.queryByText(/Provider inputs do not match/)).toBeNull();
    expect(requests.mock.calls.filter(([url]) => url.endsWith("/provider"))).toHaveLength(1);
    expect(requests.mock.calls.some(([url, init]) => url.endsWith("/provider")
      && JSON.parse(init?.body as string).timeZone === "UTC")).toBe(true);
    expect(requests.mock.calls.some(([url]) => url.includes("/data?") && url.includes("timeZone=America%2FNew_York"))).toBe(true);
  });

  it("keeps the selected context when provider evidence belongs to another league", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "selected-league", teamId: "team" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } }
        : url.endsWith("/provider") ? { success: true, snapshot: { context: { ...workspace.context, leagueId: "other-league" } } } : { data: null } })));
    render(<RosterScheduleOptimizer />);
    expect(await screen.findByText("Provider inputs do not match the selected league, team or timeframe. Review the context and refresh again.")).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toMatchObject({ context: workspace.context, roster: [] });
  });

  it("never carries the way back from newer changes into another account's plan for the same dates (TJ #439)", async () => {
    const base = defaultWorkspace(), { startDate, endDate } = base.context, later = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const plan = (end: string, periodDays: number, minutesAgo: number, ticked: boolean) => ({ ...base, context: { ...base.context, endDate: end, asOf: new Date(Date.now() - minutesAgo * 60_000).toISOString() }, manualPlayers: [player], roster: [{ playerId: player.id, position: "bench" as const }],
      intent: { ...base.intent, protectedPlayerIds: ticked ? [] : [player.id] }, rules: { ...base.rules, periods: [{ id: "Matchup", start: `${startDate}T07:00:00Z`, end: `${later(startDate, periodDays)}T08:00:00Z`, remaining: 2, source: "manager" as const }] } });
    writeWorkspace(window.localStorage, plan(later(endDate, 7), 14, 20, false)); writeWorkspace(window.localStorage, plan(endDate, 14, 10, true));
    writeWorkspace(window.localStorage, plan(endDate, 7, 5, false), [], "first");
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes("/data?") ? { success: true, data } : url.endsWith("/access") ? { data: { eligible: false, capabilities: [] } } : { data: null } })));
    authState.user = null; const view = render(<RosterScheduleOptimizer />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open newer changes/ })); expect(await screen.findByRole("button", { name: /^Back to/ })).toBeTruthy();
    authState.user = { id: "first" }; view.rerender(<RosterScheduleOptimizer />);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Newer changes" })).toBeNull());
    expect(JSON.parse(window.localStorage.getItem(workspaceStorageKey("first"))!).context.endDate).toBe(endDate);
  });
  it("uses the signed-in session for access and account reads, then refreshes after account switch", async () => {
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", teamId: "first-team", leagueId: "first-league" };
    workspace.roster = [{ playerId: player.id, position: "bench" }];
    const candidate = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center" };
    workspace.manualPlayers = [player, candidate];
    workspace.lockedAssignments = [{ date: workspace.context.startDate, playerId: player.id, slotId: "C#1" }];
    workspace.intent.protectedPlayerIds = [player.id];
    workspace.intent.steps = [{ id: "selected-add", type: "add", playerId: candidate.id, dropPlayerId: player.id,
      at: `${workspace.context.startDate}T12:00:00Z`, effectiveAt: `${workspace.context.startDate}T12:00:00Z`, conditional: true, dependsOn: [] }];
    window.localStorage.setItem(workspaceStorageKey("first"), JSON.stringify(workspace));
    let releaseProvider!: (response: unknown) => void;
    let releaseSecondAccess!: (response: unknown) => void;
    const pendingProvider = new Promise(resolve => { releaseProvider = resolve; });
    const pendingSecondAccess = new Promise(resolve => { releaseSecondAccess = resolve; });
    const authenticatedFetch = vi.fn((url: string, init?: RequestInit) => {
      const token = (init?.headers as Record<string, string>)?.Authorization;
      if (url.endsWith("/provider")) return pendingProvider;
      if (url.endsWith("/access") && token === "Bearer token-second") return pendingSecondAccess;
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } } : { data: null } });
    });
    vi.stubGlobal("fetch", authenticatedFetch);
    authState.user = { id: "first" };
    const view = render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(authenticatedFetch.mock.calls.some(([url, init]) => url.endsWith("/access") && (init?.headers as Record<string, string>)?.Authorization === "Bearer token-first")).toBe(true));
    await waitFor(() => expect(authenticatedFetch.mock.calls.some(([url, init]) => url.includes("/workspace?") && (init?.headers as Record<string, string>)?.Authorization === "Bearer token-first")).toBe(true));
    await waitFor(() => expect(authenticatedFetch.mock.calls.some(([url]) => url.endsWith("/provider"))).toBe(true));
    const firstRequest = authenticatedFetch.mock.calls.find(([url]) => url.endsWith("/provider"))![1];
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "Bravo" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Team" }), { target: { value: "CAR" } });
    fireEvent.click(screen.getByRole("button", { name: /Bravo Center/ }));
    authState.user = { id: "second" }; view.rerender(<RosterScheduleOptimizer />);
    expect(screen.getByRole("searchbox", { name: "Find candidate" })).toHaveProperty("value", "");
    expect(screen.getByRole("combobox", { name: "Team" })).toHaveProperty("value", "");
    expect(screen.getByRole("button", { name: "All players" }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(authenticatedFetch.mock.calls.some(([url, init]) => url.endsWith("/access") && (init?.headers as Record<string, string>)?.Authorization === "Bearer token-second")).toBe(true));
    await waitFor(() => expect(authenticatedFetch.mock.calls.some(([url, init]) => url.includes("/workspace?") && (init?.headers as Record<string, string>)?.Authorization === "Bearer token-second")).toBe(true));
    expect(firstRequest?.signal?.aborted).toBe(true);
    // The second account has no local workspace of its own, so it starts empty rather than inheriting the first's.
    expect(screen.queryByRole("button", { name: "Refresh provider", hidden: true })).toBeNull();
    expect(screen.queryByText("Refreshing provider inputs…")).toBeNull();
    await act(async () => { releaseProvider({ ok: true, json: async () => ({ success: true, snapshot: {
      id: "late-first-account", context: workspace.context, players: [{ ...player, name: "First Account Player" }],
      roster: [{ playerId: player.id, position: "active" }], games: [], forecasts: [], rules: workspace.rules,
      lockedAssignments: [], realized: {}, opponent: null, evidence: {},
    }, capabilities: {} }) }); });
    expect(screen.queryByText("First Account Player")).toBeNull();
    const second = JSON.parse(window.localStorage.getItem(workspaceStorageKey("second"))!);
    expect(second.context.provider).toBe("manual");
    expect(second.intent.steps).toEqual([]); expect(second.intent.protectedPlayerIds).toEqual([]);
    expect(second.roster).toEqual([]); expect(second.manualPlayers).toEqual([]); expect(second.lockedAssignments).toEqual([]);
    await act(async () => { releaseSecondAccess({ ok: true, json: async () => ({ data: { eligible: false, capabilities: [] } }) }); });
    expect(screen.queryByText("Saved inputs are read-only and may be stale.")).toBeNull();
    expect(screen.queryByText(/ADD Bravo Center/)).toBeNull();
    const first = JSON.parse(window.localStorage.getItem(workspaceStorageKey("first"))!);
    expect(first.intent).toEqual(workspace.intent);
    expect(first.roster).toEqual(workspace.roster);
    expect(first.lockedAssignments).toEqual(workspace.lockedAssignments);
  });

  it.each([
    { name: "eligible", older: "eligible", newer: "revoked" },
    { name: "failed", older: "failed", newer: "eligible" },
    { name: "eligible after failed revalidation", older: "eligible", newer: "failed" },
  ])("ignores an older same-account $name access response after a newer refresh", async ({ older, newer }) => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    const pending: Array<{ resolve: (value: unknown) => void; reject: (reason: unknown) => void }> = [];
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/access")) return new Promise((resolve, reject) => pending.push({ resolve, reject }));
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data } : { data: null } });
    }));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(pending).toHaveLength(2));
    const settle = async (index: number, state: string) => act(async () => {
      if (state === "failed") pending[index].reject(new Error("Access unavailable"));
      else pending[index].resolve({ ok: true, json: async () => ({ data: { eligible: state === "eligible", capabilities: state === "eligible" ? ["rso_sync"] : [] } }) });
    });
    await settle(1, newer);
    const refresh = workspaceControl("button", "Refresh provider") as HTMLButtonElement;
    expect(refresh.disabled).toBe(newer !== "eligible");
    expect(Boolean(screen.queryByText(/access could not be checked/))).toBe(newer === "failed");
    await settle(0, older);
    expect(refresh.disabled).toBe(newer !== "eligible");
    expect(Boolean(screen.queryByText(/access could not be checked/))).toBe(newer === "failed");
  });

  it("explains access-service failures instead of silently disabling provider sync", async () => {
    authState.user = { id: "manager" };
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: !url.endsWith("/access"), status: url.endsWith("/access") ? 503 : 200, json: async () => url.includes("/data?") ? { success: true, data } : { data: null } })));
    render(<RosterScheduleOptimizer />);
    expect((await screen.findByRole("alert")).textContent).toContain("in-season access could not be verified");
    fireEvent.change(screen.getByLabelText("Source"), { target: { value: "yahoo" } });
    expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("Saved inputs are read-only and may be stale.")).toBeNull();
  });

  it("reports account-save failure, allows retry and preserves the submitted snapshot while local edits continue", async () => {
    authState.user = { id: "manager" };
    let release!: (response: unknown) => void;
    const saves: RequestInit[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/workspace") && init?.method === "PUT") {
        saves.push(init);
        return saves.length === 1 ? Promise.resolve({ ok: false, json: async () => ({ error: "Account save temporarily unavailable." }) })
          : new Promise(resolve => { release = resolve; });
      }
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_account_save"] } } : { data: null } });
    }));
    render(<RosterScheduleOptimizer />);
    fireEvent.click(await screen.findByRole("button", { name: "Save to account" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Account save temporarily unavailable.");
    expect(screen.getByRole("alert").textContent).toContain("try Save to account again");
    const retry = screen.getByRole("button", { name: "Save to account" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    const submitted = JSON.parse(window.localStorage.getItem(activeKey())!);
    fireEvent.click(retry);
    expect(retry.disabled).toBe(true);
    await waitFor(() => expect(saves).toHaveLength(2));
    fireEvent.click(retry);
    openSetupTab("League & Scoring"); fireEvent.change(screen.getByRole("combobox", { name: "Plan for the minimum" }), { target: { value: "cover" } });
    const payload = JSON.parse(saves[1].body as string);
    expect(payload.workspace).toEqual({ ...submitted, context: payload.snapshot.context });
    expect(payload.snapshot.context).toEqual({ ...submitted.context, asOf: payload.snapshot.context.asOf });
    expect(Date.parse(payload.snapshot.context.asOf)).toBeGreaterThanOrEqual(Date.parse(submitted.context.asOf));
    expect(payload.snapshot.roster).toEqual(submitted.roster);
    expect(payload.expectedVersion).toBeNull();
    await act(async () => release({ ok: true, json: async () => ({ data: { version: 4 } }) }));
    expect(screen.getByText("Submitted inputs saved to account. Newer local changes still need saving.").getAttribute("role")).toBe("status");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(retry.disabled).toBe(false);
    expect(saves).toHaveLength(2);
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.goalieCoverage).toBe("cover");
  });

  it("reports checking access before explaining a missing provider team", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace(); workspace.context.provider = "yahoo";
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    let release!: (response: unknown) => void;
    vi.stubGlobal("fetch", vi.fn((url: string) => url.endsWith("/access") ? new Promise(resolve => { release = resolve; })
      : Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data } : { data: null } })));
    render(<RosterScheduleOptimizer />);
    expect(document.getElementById("rso-provider-refresh-status")?.textContent).toBe("Checking access for provider synchronization…");
    await waitFor(() => expect(release).toBeTypeOf("function"));
    await act(async () => release({ ok: true, json: async () => ({ data: { eligible: true, capabilities: ["rso_sync"] } }) }));
    expect(document.getElementById("rso-provider-refresh-status")?.textContent).toBe("Select an owned team before refreshing provider inputs.");
    expect((workspaceControl("button", "Refresh provider") as HTMLButtonElement).disabled).toBe(true);
  });

  it("holds Review pasted names until the player list loads, so early pastes aren't all marked unresolved", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => url.includes("/data?") ? new Promise(() => undefined)
      : Promise.resolve({ ok: true, json: async () => ({ data: null }) })));
    render(<RosterScheduleOptimizer />);
    fireEvent.change(await screen.findByLabelText("Paste roster names"), { target: { value: "Alpha Center" } });
    const review = screen.getByRole("button", { name: "Review pasted names" }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    expect(document.getElementById(review.getAttribute("aria-describedby")!)?.textContent).toBe("Player names are still loading.");
  });

  it("explains disabled manual controls and invalid rule-window dates using visible descriptions", async () => {
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("searchbox", { name: "Find a player" });
    fireEvent.click(screen.getByRole("button", { name: "Roster" }));
    const reason = (name: string, text: string) => {
      const control = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(control.disabled).toBe(true);
      const description = document.getElementById(control.getAttribute("aria-describedby")!);
      expect(description?.textContent).toContain(text);
      expect(description?.hidden).toBe(false);
    };
    reason("Undo", "No edits to undo.");
    reason("Review pasted names", "Paste at least one roster name to review.");
    openSetupTab("League & Scoring");
    expect(screen.queryByRole("button", { name: "Confirm manual lineup settings" })).toBeNull();
    expect(nextSteps().getByText("Add roster players before selecting a plan.")).toBeTruthy();
    openSetupTab("Lineup Locks");
    reason("Add confirmed lock", "Add a roster player before entering a confirmed lock.");
    openSetting("Week and dates");
    reason("Previous matchup week", "No matchup weeks are available");
    reason("Next matchup week", "No matchup weeks are available");
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a player" }), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a player" }), { target: { value: "Alpha" } });
    reason("Add", "Already in your roster.");
    fireEvent.click(rulesConfirm());
    expect(screen.queryByRole("button", { name: "Confirm manual lineup settings" })).toBeNull();
    openSetupTab("Acquisitions");
    fireEvent.change(screen.getByLabelText("Through"), { target: { value: "2026-01-01" } });
    openSetupTab("Acquisitions"); reason("Add a period", "Start date must be on or before end date.");
    openSetting("Lineup changes"); reason("Add lineup window", "Start date must be on or before end date.");
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "" } });
    openSetupTab("Acquisitions"); reason("Add a period", "Select start and end dates");
    openSetting("Lineup changes"); reason("Add lineup window", "Select start and end dates");
  });

  it("explains empty manual continuation without enabling an unavailable action", async () => {
    authState.user = { id: "manager" };
    const workspace = defaultWorkspace(); workspace.context.provider = "yahoo";
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: true, json: async () => ({ success: true, data: null }) })));
    render(<RosterScheduleOptimizer />);
    const continuation = screen.getByRole("button", { name: "Continue manually" }) as HTMLButtonElement;
    expect(continuation.disabled).toBe(true);
    expect(document.getElementById(continuation.getAttribute("aria-describedby")!)?.textContent).toContain("No snapshot or roster inputs to continue from. Select Manual to start a plan.");
  });

  it("explains first, last and custom matchup-week navigation boundaries", async () => {
    const workspace = defaultWorkspace();
    const weeks = [{ gameKey: "season", week: 1, startDate: workspace.context.startDate, endDate: workspace.context.endDate },
      { gameKey: "season", week: 2, startDate: "2026-11-01", endDate: "2026-11-07" }];
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: url.includes("/data?"), json: async () => ({ success: true, data: { ...data, matchupWeeks: weeks } }) })));
    render(<RosterScheduleOptimizer />);
    await screen.findByText("First matchup week; no previous week is available.");
    const previous = workspaceControl("button", "Previous matchup week") as HTMLButtonElement;
    const next = workspaceControl("button", "Next matchup week") as HTMLButtonElement;
    expect(previous.disabled).toBe(true); expect(next.disabled).toBe(false);
    fireEvent.click(next);
    expect(await screen.findByText("Last matchup week; no next week is available.")).toBeTruthy();
    expect(previous.disabled).toBe(false); expect(next.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Through"), { target: { value: "2026-11-08" } });
    expect(await screen.findByText("Select a listed matchup week to navigate.")).toBeTruthy();
    expect(previous.disabled).toBe(true); expect(next.disabled).toBe(true);
  });

  it("opens the add rules from the streaming plan's review prompt (TJ 2026-12-19, #229)", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "bench" }]; workspace.manualPlayers = [player];
    planningState.evaluate = (snapshot, intent) => ({ ...planRoster(snapshot, intent), streaming: { policyVersion: "rso-stream-v1", recommended: null,
      limitations: ["Streaming chains need acquisition timing and cost. Review Acquisitions."], chains: [] } });
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    render(<RosterScheduleOptimizer />);
    fireEvent.click(await screen.findByRole("button", { name: "Plan" }));
    document.getElementById("rso-acquisition-rules")!.scrollIntoView = vi.fn();
    fireEvent.click(await screen.findByRole("button", { name: "Review add rules" }));
    await waitFor(() => expect(within(screen.getByRole("dialog", { name: "Settings" })).getByRole("button", { name: /^Adds and waivers/ }).getAttribute("aria-expanded")).toBe("true"));
  });

  it("asks only for missing manual lineup settings, preserves points, then explicitly selects a swap", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const workspace = defaultWorkspace(), day = workspace.context.endDate;
    const candidate = { ...player, id: "fhfh:2", nhlId: 2, name: "Beta Wing", availability: "free_agent" as const };
    workspace.roster = [{ playerId: player.id, position: "bench" }]; workspace.manualPlayers = [player, candidate];
    workspace.rules.scoring.weights = { GOALS: 1 };
    workspace.rules.acquisitionTiming = "same_day"; workspace.rules.acquisitionCost = 1;
    workspace.rules.periods = [{ id: "week", start: `${day}T00:00:00Z`, end: `${day}T23:59:59Z`, remaining: 2, source: "manager" }];
    const step: PlanStep = { id: "stream-swap", type: "add", playerId: candidate.id, dropPlayerId: player.id, at: `${day}T12:00:00Z`, effectiveAt: `${day}T12:00:00Z`, conditional: false, dependsOn: [] };
    const option = { playerId: candidate.id, games: 1, gameDates: [day], points: 2, recentPointsPerGame: null, recentGames: null };
    planningState.evaluate = (snapshot, intent) => ({ ...planRoster(snapshot, intent), streaming: { policyVersion: "rso-stream-v1", recommended: 1, limitations: [], chains: [{
      spots: 1, steps: [step], evaluation: {} as PlanEvaluation, netGames: 1, netPoints: 2, addsUsed: 1, addsAvailable: 1,
      legs: [{ spot: 0, step, actionDate: day, startDate: day, endDate: day, playerId: candidate.id, dropPlayerId: player.id, games: 1, gameDates: [day], points: 2, options: [option] }] }] } });
    planningState.metrics = { candidates: [{ playerId: candidate.id, complete: true,
      plans: [{ objective: "outcome", steps: [step], netAGP: 1, netPoints: 2, dropped: [], displacedPlayerIds: [] }] }] };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    render(<RosterScheduleOptimizer />);
    // The suggested streaming plan lives in the Plan tab (TJ 2026-12-06).
    fireEvent.click(await screen.findByRole("button", { name: "Plan" }));
    expect(screen.queryByRole("button", { name: "Streaming plan" })).toBeNull();
    const use = await screen.findByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement;
    openSetupTab("Filters"); fireEvent.click(screen.getByRole("button", { name: "All players" }));
    const swap = await screen.findByRole("button", { name: /^Choose this move: Beta Wing in/ }) as HTMLButtonElement;
    const described = (button: HTMLElement) => document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent;
    expect(use.disabled).toBe(true); expect(swap.disabled).toBe(true);
    expect(described(use)).toContain("Check your league:");
    expect(described(swap)).toBe(described(use));
    const prompts = () => screen.queryAllByRole("button", { name: "Confirm manual lineup settings" }).filter(button => !button.closest("#rso-rule-settings"));
    // Asked beside the plan and on the line on top, no longer over Best Fit too (TJ, December 28, 2026).
    await waitFor(() => { nextSteps(); expect(prompts()).toHaveLength(2); });
    const panel = screen.getByRole("region", { name: "Candidates and detail" });
    expect(prompts().filter(button => screen.getByRole("group", { name: "Next step" }).contains(button))).toHaveLength(1);
    // Confirmation enables selecting a move; it must not hide available projected points.
    const beforeConfirmation = within(panel).getByLabelText("Net plan comparison").textContent;
    expect(beforeConfirmation).toContain("+2");
    expect(beforeConfirmation).toContain("Net Pts");
    fireEvent.click(nextSteps().getByRole("button", { name: "Confirm manual lineup settings" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement).disabled).toBe(false));
    const selectedSwap = screen.getByRole("button", { name: /^Choose this move: Beta Wing in/ }) as HTMLButtonElement;
    expect(selectedSwap.disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Use this streaming plan" }).hasAttribute("aria-describedby")).toBe(false); expect(selectedSwap.hasAttribute("aria-describedby")).toBe(false);
    expect(prompts()).toHaveLength(0);
    expect(screen.queryByText(/Confirm manual lineup settings to enable/)).toBeNull();
    expect(within(panel).getByLabelText("Net plan comparison").textContent).toBe(beforeConfirmation);
    fireEvent.click(selectedSwap);
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.steps.map((row: PlanStep) => row.id)).toEqual(["stream-swap"]);
  });

  it("keeps other blockers' reasons and shows why confirming is unavailable instead of a button", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const workspace = defaultWorkspace();
    workspace.rules.scoring.weights = { GOALS: 1 };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    render(<RosterScheduleOptimizer />);
    const panel = screen.getByRole("region", { name: "Candidates and detail" });
    expect(await within(panel).findByText("Add roster players before selecting a plan.")).toBeTruthy();
    // No roster yet: confirming is unavailable, so the prompt gives that reason rather than a button.
    expect(within(panel).queryByRole("button", { name: "Confirm manual lineup settings" })).toBeNull();
  });

  it.each([
    { gate: "input", reason: "manual-lineup" },
    { gate: "scoring", reason: "Enter league scoring before selecting a plan." },
    { gate: "legal", reason: "This plan breaks a league rule. Selected player is protected." },
    { gate: "budget", reason: "Adds left are unknown. Set them in League rules to use this plan." },
    { gate: "hold", reason: "No moves in this plan." },
    { gate: "ready", reason: null },
  ])("explains the $gate Select plan gate and acknowledges selection when summaries match", async ({ gate, reason }) => {
    vi.stubGlobal("fetch", fetchMock);
    const workspace = defaultWorkspace();
    workspace.roster = [{ playerId: player.id, position: "bench" }]; workspace.manualPlayers = [player];
    workspace.rules.scoring.weights = gate === "scoring" ? {} : { GOALS: 1 };
    const step: PlanStep = { id: "old-step", type: "drop", playerId: player.id, at: `${workspace.context.endDate}T12:00:00Z`, effectiveAt: `${workspace.context.endDate}T12:00:00Z`, conditional: false, dependsOn: [] };
    workspace.intent.steps = [step];
    const alternativeSteps = gate === "hold" ? [] : [{ ...step, id: "alternative-step" }];
    planningState.evaluate = (snapshot, intent) => {
      const result = planRoster(snapshot, intent);
      return { ...result, alternatives: [{ ...result.selected, steps: alternativeSteps, legal: gate !== "legal", budgetVerified: gate !== "budget", recommendation: { ...result.selected.recommendation!, eligible: false, mode: "schedule_capacity" as const }, limitations: gate === "legal" ? ["Selected player is protected."] : [] }] };
    };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("button", { name: "Select plan" });
    const select = () => screen.getByRole("button", { name: "Select plan" }) as HTMLButtonElement;
    if (gate !== "hold") expect(screen.getByText("Games only: this swap's points aren't known, so more games may not mean a better roster.")).toBeTruthy();
    openSetupTab("League & Scoring");
    if (gate !== "input") fireEvent.click(rulesConfirm());
    await waitFor(() => expect(screen.queryByText("Loading schedule and projections…")).toBeNull());
    if (reason) {
      await waitFor(() => expect(select().disabled).toBe(true));
      const description = document.getElementById(select().getAttribute("aria-describedby")!)?.textContent;
      if (reason === "manual-lineup") expect(description).toContain("Check your league:");
      else expect(description).toBe(reason);
      fireEvent.click(select());
      expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent).toEqual(workspace.intent);
    } else {
      await waitFor(() => expect(select().disabled).toBe(false));
      const summary = screen.getByRole("region", { name: "Plan summary" }).textContent;
      fireEvent.click(select());
      await act(async () => {});
      expect(screen.getByText("Alternative 1 selected. Confirm roster changes with your provider.").getAttribute("role")).toBe("status");
      expect(screen.getByRole("region", { name: "Plan summary" }).textContent).toBe(summary);
      expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.steps).toEqual(alternativeSteps);
    }
  });

  it("keeps the local plan on a stale-version save and ignores a late save after account switching", async () => {
    authState.user = { id: "manager" };
    let releaseSave!: (response: unknown) => void;
    const pendingSave = new Promise(resolve => { releaseSave = resolve; });
    let saveCount = 0;
    const authenticatedFetch = vi.fn((url: string, init?: RequestInit) => url.endsWith("/workspace") && init?.method === "PUT"
      ? ++saveCount === 1 ? Promise.resolve({ ok: true, status: 200, json: async () => ({ data: { version: 1 } }) })
        : saveCount === 2 ? Promise.resolve({ ok: false, status: 409, json: async () => ({ data: { version: 2 } }) }) : pendingSave
      : Promise.resolve({ ok: true, status: 200, json: async () => url.includes("/data?") ? { success: true, data } : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_account_save"] } } : { data: null } }));
    vi.stubGlobal("fetch", authenticatedFetch);
    const view = render(<RosterScheduleOptimizer />);
    fireEvent.click(await screen.findByRole("button", { name: "Save to account" }));
    expect(await screen.findByText("Saved to account.")).toBeTruthy();
    openSetupTab("League & Scoring"); fireEvent.change(screen.getByRole("combobox", { name: "Plan for the minimum" }), { target: { value: "cover" } });
    const localPlan = JSON.parse(window.localStorage.getItem(activeKey())!);
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    expect(await screen.findByText("Another device saved this workspace. Your local plan is intact; review the other version before saving again.")).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toEqual(localPlan);
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    expect(screen.getByRole("button", { name: "Save to account" }).getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText("Saving to account…").getAttribute("role")).toBe("status");
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    await waitFor(() => expect(saveCount).toBe(3));
    await waitFor(() => expect(authenticatedFetch.mock.calls.some(([url, init]) => url.endsWith("/workspace") && init?.method === "PUT" && (init.headers as Record<string, string>).Authorization === "Bearer token-manager")).toBe(true));
    authState.user = { id: "second" }; view.rerender(<RosterScheduleOptimizer />);
    await waitFor(() => expect(authenticatedFetch.mock.calls.some(([url, init]) => url.includes("/workspace?") && (init?.headers as Record<string, string>)?.Authorization === "Bearer token-second")).toBe(true));
    await act(async () => { releaseSave({ ok: true, status: 200, json: async () => ({ data: { version: 1 } }) }); });
    expect(screen.queryByText("Saved to account.")).toBeNull();
  });

  it("does not attach an old account save to a newly selected timeframe", async () => {
    authState.user = { id: "manager" };
    let releaseSave!: (response: unknown) => void;
    const pendingSave = new Promise(resolve => { releaseSave = resolve; });
    const savingFetch = vi.fn((url: string, init?: RequestInit) => url.endsWith("/workspace") && init?.method === "PUT" ? pendingSave
      : Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_account_save"] } } : { data: null } }));
    vi.stubGlobal("fetch", savingFetch);
    render(<RosterScheduleOptimizer />);
    fireEvent.click(await screen.findByRole("button", { name: "Save to account" }));
    await waitFor(() => expect(savingFetch.mock.calls.some(([url, init]) => url.endsWith("/workspace") && init?.method === "PUT")).toBe(true));
    // Later than the clock-based default range: a crossed range sends no workspace read (F-24).
    const through = new Date(Date.parse(`${defaultWorkspace().context.endDate}T12:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
    fireEvent.change(screen.getByLabelText("Through"), { target: { value: through } });
    await waitFor(() => expect(savingFetch.mock.calls.some(([url]) => url.includes("/workspace?") && url.includes(`endDate=${through}`))).toBe(true));
    await act(async () => releaseSave({ ok: true, status: 200, json: async () => ({ data: { version: 7 } }) }));
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).context.endDate).toBe(through);
    expect(screen.queryByText("Saved to account.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    await waitFor(() => expect(savingFetch.mock.calls.filter(([url, init]) => url.endsWith("/workspace") && init?.method === "PUT")).toHaveLength(2));
    const saves = savingFetch.mock.calls.filter(([url, init]) => url.endsWith("/workspace") && init?.method === "PUT");
    expect(JSON.parse(saves[1][1]?.body as string).expectedVersion).toBeNull();
  });

  it("lists league time zones by plain name and keeps an unusual saved zone as an extra choice (TJ 2026-12-06)", async () => {
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, timeZone: "Europe/Stockholm" };
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    const zone = await screen.findByLabelText("League time zone") as HTMLSelectElement;
    expect([...zone.options].map(option => option.textContent)).toEqual(["Stockholm time", "Eastern", "Central", "Mountain", "Arizona", "Pacific", "Alaska", "Hawaii", "Atlantic", "Newfoundland"]);
    expect(zone.value).toBe("Europe/Stockholm");
    fireEvent.change(zone, { target: { value: "America/Chicago" } });
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).context.timeZone).toBe("America/Chicago");
    expect([...(screen.getByLabelText("League time zone") as HTMLSelectElement).options].map(option => option.textContent)[0]).toBe("Eastern");
  });

  it("keeps cleared period dates out of committed rules", async () => {
    vi.stubGlobal("fetch", fetchMock);
    render(<RosterScheduleOptimizer />);
    openSetupTab("Acquisitions");
    fireEvent.click(screen.getByRole("button", { name: "Add a period" }));
    const previous = JSON.parse(window.localStorage.getItem(activeKey()) ?? "null").rules.periods[0].start;
    fireEvent.change(screen.getByLabelText("Start"), { target: { value: "" } });
    expect(JSON.parse(window.localStorage.getItem(activeKey()) ?? "null").rules.periods[0].start).toBe(previous);
  });

  it("opens a saved manual snapshot read-only until the manager explicitly forks it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T13:00:00Z"));
    authState.user = { id: "manager" };
    const saved = defaultWorkspace();
    saved.context.asOf = "2026-09-01T12:00:00.000Z";
    saved.roster = [{ playerId: player.id, position: "bench" }];
    const candidate = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center" };
    saved.manualPlayers = [player, candidate];
    saved.lockedAssignments = [{ date: saved.context.startDate, playerId: player.id, slotId: "C#1" }];
    saved.intent = { ...saved.intent, revision: 2, protectedPlayerIds: [player.id], steps: [{
      id: "selected-add", type: "add", playerId: candidate.id, at: `${saved.context.startDate}T12:00:00Z`,
      effectiveAt: `${saved.context.startDate}T12:00:00Z`, conditional: true, dependsOn: [],
    }] };
    const snapshot = { id: "saved-1", context: saved.context, players: saved.manualPlayers, roster: saved.roster, games: [], forecasts: [{
      playerId: player.id, gameId: "old-game", conditioning: "unconditional" as const, stats: { GOALS: 1 },
      startProbability: null, confirmedStart: false, revisionId: "saved-original", limitations: [],
      issuedAt: saved.context.asOf, expiresAt: "2026-09-02T12:00:00Z",
    }], rules: saved.rules, lockedAssignments: saved.lockedAssignments, realized: {}, opponent: null, evidence: {} };
    const currentData: PlanningData = { ...data,
      games: [{ id: "current-game", date: "2026-10-10", startsAt: "2026-10-10T16:00:00Z", teamAbbreviation: "CAR", opponent: "NJD", home: true, status: "scheduled" }],
      evidence: { schedule: { source: "roster_optimizer_team_games", asOf: "2026-10-10T12:00:00Z", seasonId: 20262027, completeness: "complete", limitations: [] } },
    };
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data: currentData } : url.endsWith("/access") ? { data: { eligible: false, capabilities: [] } } : { data: { workspace: saved, snapshot, version: 1, updatedAt: saved.context.asOf } } })));
    render(<RosterScheduleOptimizer />);
    fireEvent.click(await screen.findByRole("button", { name: "View account save" }));
    expect(planningTimeText(/^Saved /).textContent).toContain("Sep 1");
    expect((screen.getByLabelText("Planning setup") as HTMLFieldSetElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Confirm manual lineup settings" })).toBeNull();
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toMatchObject({
      intent: saved.intent, lockedAssignments: saved.lockedAssignments,
    }));
    const summary = (await screen.findByText("Shared schedule: complete")).closest("summary")!;
    const savedTime = planningTimeText(/^Saved /).textContent;
    expect(summary.closest("details")!.textContent).not.toContain("schedule warning");
    vi.setSystemTime(new Date("2026-10-10T15:00:00Z"));
    fireEvent.click(screen.getByRole("button", { name: /^Candidates$/ }));
    expect(summary.closest("details")!.textContent).toContain("Provisional 2-hour schedule warning.");
    expect(planningTimeText(/^Saved /).textContent).toBe(savedTime);
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).context.asOf).toBe(saved.context.asOf);
    fireEvent.click(screen.getByRole("button", { name: "Continue manually" }));
    expect((screen.getByLabelText("Planning setup") as HTMLFieldSetElement).disabled).toBe(false);
    await waitFor(() => expect(rulesConfirm().hasAttribute("disabled")).toBe(false));
    expect(screen.getAllByText(/Check your league:/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Remove Alpha Center" })).toBeTruthy();
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!)).toMatchObject({
      intent: saved.intent, lockedAssignments: saved.lockedAssignments, roster: saved.roster,
    }));
  });
});

describe("compact RSO schedule", () => {
  it("defaults future horizons to their first valid day while retaining today and past-week behavior", () => {
    const week = scheduleWeek("2026-10-12");
    expect(defaultScheduleDate(week, "2026-10-07")).toBe("2026-10-12");
    expect(defaultScheduleDate(week, "2026-10-14")).toBe("2026-10-14");
    expect(defaultScheduleDate(week.slice(2), "2026-10-07")).toBe("2026-10-14");
    expect(defaultScheduleDate([...scheduleWeek("2026-10-05").slice(4), ...week], "2026-10-07")).toBe("2026-10-09");
    expect(defaultScheduleDate(scheduleWeek("2026-09-28"), "2026-10-07")).toBe("2026-09-30");
    expect(defaultScheduleDate(scheduleWeek("2026-09-28").slice(1, 4), "2026-10-07")).toBe("2026-09-29");
    expect(defaultScheduleDate(scheduleWeek("2026-09-28").slice(0, 5), "2026-10-07")).toBe("2026-09-28");
  });
  const displayFixture = (count = 20) => {
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11", asOf: "2026-10-05T00:00:00Z", timeZone: "UTC" };
    workspace.rules = { ...workspace.rules, rosterSlots: { C: 2, LW: 2, RW: 2, D: 4, UTIL: 2, G: 2, BN: count === 25 ? 9 : 6, IR: 1, "IR+": 1 } };
    const positions = ["C", "C", "LW", "LW", "RW", "RW", "D", "D", "D", "D", "C", "LW", "G", "G"];
    const players: PlanningPlayer[] = Array.from({ length: count === 19 ? 20 : count }, (_, index) => ({ ...player, id: `p${index}`, name: `Player Surname${index}`, eligibilityVerified: true,
      eligiblePositions: index === 0 ? ["C", "LW"] : [positions[index] ?? "C"], playerClass: positions[index] === "G" ? "goalie" as const : "skater" as const,
      reserveEligibility: ["IR", "IR+"] as Array<"IR" | "IR+"> }));
    workspace.roster = players.map((member, index) => ({ playerId: member.id, position: count === 25 && index >= 23 ? index === 23 ? "IR" : "IR+" : index < 14 ? "active" : "bench" }));
    if (count === 19) workspace.roster = workspace.roster.filter(row => row.playerId !== "p9");
    const snapshot: PlanningSnapshot = { id: "compact", context: workspace.context, rules: workspace.rules, players, roster: workspace.roster,
      games: [{ id: "game", date: "2026-10-05", startsAt: "2026-10-05T23:00:00Z", teamAbbreviation: "CAR", opponent: "NYR", home: true, status: "scheduled" }],
      forecasts: [], lockedAssignments: [], realized: {}, opponent: null, evidence: { schedule: { source: "fixture", asOf: workspace.context.asOf, seasonId: workspace.context.seasonId, completeness: "complete", limitations: [] } } };
    const slots = ["C#1", "C#2", "LW#1", "LW#2", "RW#1", "RW#2", "D#1", "D#2", "D#3", "D#4", "UTIL#1", "UTIL#2", "G#1", "G#2"];
    const assignments = slots.map((slotId, index) => ({ date: "2026-10-05", playerId: `p${index}`, gameId: "game", slotId, locked: false }))
      .filter(row => workspace.roster.some(member => member.playerId === row.playerId));
    return { snapshot, roster: workspace.roster, rules: workspace.rules, players, assignments, intent: workspace.intent, date: "2026-10-05", ready: true };
  };
  it("reads range metrics from the supplied contribution ledger rather than treating the displayed week as the horizon", () => {
    const input = displayFixture();
    const contribution = { playerId: "p0", scheduledGames: 4, knownScheduledGames: 4, activeGames: 3, knownActiveGames: 3,
      benchGames: 1, knownBenchGames: 1, projectedPoints: 12.375, days: [] };
    render(<CompactSchedule {...input} dates={[...scheduleWeek(input.date), ...scheduleWeek("2026-10-12")]}
      contributions={new Map([["p0", contribution]])} today={input.date} selectDate={vi.fn()} selectPlayer={vi.fn()} />);
    const row = screen.getByRole("button", { name: /Schedule details for Player Surname0,/ }).closest("tr")!;
    for (const label of ["Range GP: 4", "Range AGP: 3", "Range DUST/bench: 1", "Range active points: 12.4"])
      expect(within(row).getByRole("cell", { name: label })).toBeTruthy();
  });
  it.each([19, 20, 25])("accounts for %i players without duplicating dual eligibility and preserves configured vacancies", count => {
    const input = displayFixture(count);
    const before = JSON.stringify(input);
    const groups = compactGroups(input);
    expect(groups.map(group => group.position)).toEqual(count === 25 ? ["C", "LW", "RW", "D", "UTIL", "G", "BN", "IR", "IR+"] : ["C", "LW", "RW", "D", "UTIL", "G", "BN"]);
    const rows = groups.flatMap(group => group.rows);
    expect(rows.filter(row => row.playerId)).toHaveLength(count);
    expect(new Set(rows.flatMap(row => row.playerId ? [row.playerId] : [])).size).toBe(count);
    expect(rows.find(row => row.id === "C#1")?.player?.eligiblePositions).toEqual(["C", "LW"]);
    if (count === 19) expect(rows.find(row => row.id === "D#4")?.status).toBe("Open D");
    expect(JSON.stringify(input)).toBe(before);
    if (count === 20) {
      const { BN, ...rosterSlots } = input.rules.rosterSlots;
      input.rules.rosterSlots = { ...rosterSlots, bench: BN };
      expect(compactGroups(input).find(group => group.position === "BN")?.rows.map(row => row.playerId))
        .toEqual(groups.find(group => group.position === "BN")?.rows.map(row => row.playerId));
    }
  });
  it("retains a non-playing lock and weekly window occupant instead of inventing an open slot", () => {
    const input = displayFixture();
    input.snapshot.games = [];
    input.snapshot.lockedAssignments = [{ date: input.date, playerId: "p0", slotId: "C#1" }];
    input.assignments = [];
    let row = compactGroups(input).flatMap(group => group.rows).find(row => row.id === "C#1")!;
    expect(row.playerId).toBe("p0"); expect(row.status).toBe("Held · no active game"); expect(row.assigned).toBe(false);
    expect(compactGroups(input).find(group => group.position === "BN")?.rows.some(row => row.playerId === "p1")).toBe(true);
    input.rules.lineupMode = "weekly";
    input.rules.lineupPeriods = [{ id: "week", start: "2026-10-05T00:00:00Z", end: "2026-10-12T00:00:00Z", lockAt: "2026-10-05T00:00:00Z" }];
    input.date = "2026-10-07";
    row = compactGroups(input).flatMap(group => group.rows).find(row => row.id === "C#1")!;
    expect(row.playerId).toBe("p0"); expect(row.status).not.toContain("Open");
  });
  it("places all unstarted McDavid, Panarin and Batherson in local Bench after 13 filled slots", () => {
    const input = displayFixture();
    input.rules.rosterSlots.UTIL = 1;
    input.rules.rosterSlots.BN = 2;
    input.assignments = input.assignments.filter(row => row.slotId !== "UTIL#2");
    input.roster = input.roster.filter(row => !["p11", "p17", "p18", "p19"].includes(row.playerId));
    input.snapshot.roster = input.roster;
    for (const [index, name, positions] of [[14, "McDavid", ["C", "UTIL"]], [15, "Panarin", ["LW", "UTIL"]], [16, "Batherson", ["LW", "RW", "UTIL"]]] as const) {
      input.players[index].name = name;
      input.players[index].eligiblePositions = [...positions];
      input.roster.find(row => row.playerId === `p${index}`)!.position = "active";
    }
    const before = JSON.stringify(input);
    const groups = compactGroups(input);
    const rows = groups.flatMap(group => group.rows);
    expect(groups.some(group => ["Review", "UN"].includes(group.position))).toBe(false);
    expect(groups.find(group => group.position === "BN")?.rows.map(row => row.player?.name)).toEqual(["McDavid", "Panarin", "Batherson"]);
    expect(summarizeCompactDay(groups, input.snapshot, input.date)).toMatchObject({ capacity: 13, occupied: 13, unresolved: 0 });
    expect(new Set(rows.flatMap(row => row.playerId ? [row.playerId] : [])).size).toBe(16);
    render(<CompactSchedule {...input} dates={scheduleWeek(input.date)} today={input.date} selectDate={vi.fn()} selectPlayer={vi.fn()} />);
    const bench = screen.getByRole("button", { name: "Bench 3, collapse" });
    expect(document.getElementById(bench.getAttribute("aria-describedby")!)?.textContent).toContain("Local simulated Bench, not Yahoo placement. 3 players / 2 configured places · 1 over capacity; all retained.");
    for (const name of ["McDavid", "Panarin", "Batherson"]) {
      const row = screen.getByRole("button", { name: new RegExp(`Schedule details for ${name}, BN,`) }).closest("tr")!;
      expect(row.closest("tbody")?.getAttribute("data-position")).toBe("BENCH");
      expect(within(row).getByRole("cell", { name: /Has game · Not fantasy assigned/ })).toBeTruthy();
    }
    fireEvent.click(bench);
    expect(document.querySelectorAll('tr[data-compact-row][hidden]')).toHaveLength(3);
    fireEvent.click(bench);
    expect(screen.getByRole("button", { name: /Schedule details for Batherson,/ })).toBeTruthy();
    expect(JSON.stringify(input)).toBe(before);
  });
  it("keeps eligibility, team and source warnings on unstarted Bench rows", () => {
    const input = displayFixture();
    input.assignments = [];
    input.players[0].eligibilityVerified = false;
    input.players[0].teamAbbreviation = null;
    input.snapshot.evidence.schedule!.completeness = "partial";
    const groups = compactGroups(input);
    const row = groups.find(group => group.position === "BN")?.rows.find(row => row.playerId === "p0")!;
    expect(row.assigned).toBe(false);
    for (const warning of ["Eligibility unverified", "Team unknown", "Schedule unknown"]) expect(row.status).toContain(warning);
    expect(groups.find(group => group.position === "BN")?.rows).toHaveLength(20);
    render(<CompactSchedule {...input} dates={scheduleWeek(input.date)} today={input.date} selectDate={vi.fn()} selectPlayer={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Schedule details for Player Surname0, BN,/ }).getAttribute("aria-label")).toContain(row.status);
    const unavailable = compactGroups({ ...input, snapshot: null, ready: false }).find(group => group.position === "BN")!.rows;
    expect(unavailable).toHaveLength(20);
    expect(unavailable.every(row => !row.assigned && row.status.includes("Source unavailable"))).toBe(true);
  });
  it("preserves active and Bench locks while warning on unsupported and conflicting slot claims", () => {
    const input = displayFixture();
    input.snapshot.lockedAssignments = [{ date: input.date, playerId: "p0", slotId: null },
      { date: input.date, playerId: "p1", slotId: "C#2" }, { date: input.date, playerId: "p2", slotId: "X#1" },
      { date: input.date, playerId: "p3", slotId: "LW#2" }, { date: input.date, playerId: "p4", slotId: "LW#2" }];
    input.assignments = input.assignments.filter(row => !["p1", "p2", "p3", "p4"].includes(row.playerId));
    const before = JSON.stringify(input);
    const groups = compactGroups(input);
    const rows = groups.flatMap(group => group.rows);
    expect(rows.find(row => row.id === "C#2")).toMatchObject({ playerId: "p1", status: "Held · no active game", assigned: false });
    const bench = groups.find(group => group.position === "BN")!.rows;
    expect(bench.find(row => row.playerId === "p0")?.status).toContain("Bench locked");
    expect(bench.find(row => row.playerId === "p0")?.status).toContain("Assignment conflict");
    expect(bench.find(row => row.playerId === "p2")?.status).toContain("Unsupported active slot (X#1)");
    for (const id of ["p3", "p4"]) expect(bench.find(row => row.playerId === id)).toMatchObject({ assigned: false, status: expect.stringContaining("Assignment conflict") });
    expect(rows.find(row => row.id === "LW#2")?.playerId).toBeUndefined();
    expect(rows.filter(row => row.playerId)).toHaveLength(20);
    expect(new Set(rows.flatMap(row => row.playerId ? [row.playerId] : [])).size).toBe(20);
    expect(JSON.stringify(input)).toBe(before);
  });
  it.each([0, undefined, -1])("retains local Bench membership and collapse counts with configured capacity %s", capacity => {
    const input = displayFixture();
    input.roster.forEach(row => { row.position = "active"; });
    if (capacity === undefined) delete input.rules.rosterSlots.BN;
    else input.rules.rosterSlots.BN = capacity;
    const groups = compactGroups(input);
    expect(groups.find(group => group.position === "BN")?.rows).toHaveLength(6);
    expect(groups.some(group => group.position === "Review")).toBe(false);
    render(<CompactSchedule {...input} dates={scheduleWeek(input.date)} today={input.date} selectDate={vi.fn()} selectPlayer={vi.fn()} />);
    const bench = screen.getByRole("button", { name: "Bench 6, collapse" });
    const reason = document.getElementById(bench.getAttribute("aria-describedby")!)?.textContent;
    expect(reason).toContain(capacity === 0 ? "6 players / 0 configured places · 6 over capacity; all retained." : "Configured Bench capacity unknown; all unstarted players retained.");
    expect(document.querySelectorAll('tr[data-player-id]')).toHaveLength(20);
    fireEvent.click(bench);
    expect(document.querySelectorAll('tr[data-compact-row][hidden]')).toHaveLength(6);
    expect(screen.getByRole("button", { name: "Bench 6, expand" }).getAttribute("aria-expanded")).toBe("false");
  });
  it("keeps unclaimed slots pending when active membership or schedule coverage is unresolved", () => {
    const input = displayFixture();
    input.assignments = input.assignments.filter(row => row.playerId !== "p1");
    let groups = compactGroups(input);
    expect(groups.flatMap(group => group.rows).find(row => row.id === "C#2")?.status).toBe("Pending C");
    expect(groups.find(group => group.position === "BN")?.rows.some(row => row.playerId === "p1")).toBe(true);
    const vacancy = displayFixture(19);
    vacancy.snapshot.evidence.schedule!.completeness = "partial";
    groups = compactGroups(vacancy);
    expect(groups.flatMap(group => group.rows).find(row => row.id === "D#4")?.status).toBe("Pending D");
    vacancy.snapshot.evidence.schedule!.completeness = "complete";
    expect(compactGroups(vacancy).flatMap(group => group.rows).find(row => row.id === "D#4")?.status).toBe("Open D");
  });
  it("counts verified active capacity and distinct roster and NHL games for the selected day", () => {
    const input = displayFixture(19);
    const game = input.snapshot.games[0];
    input.snapshot.games.push({ ...game, teamAbbreviation: "NYR", opponent: "CAR", home: false },
      { ...game, id: "cancelled", status: "cancelled" }, { ...game, id: "postponed", status: "postponed" },
      { ...game, id: "later", date: "2026-10-06" });
    expect(summarizeCompactDay(compactGroups(input), input.snapshot, input.date)).toMatchObject({
      capacity: 14, occupied: 13, open: 1, unresolved: 0, rosterGames: 19, nhlGames: 1, scheduleComplete: true,
    });
    input.snapshot.lockedAssignments = [{ date: input.date, playerId: "p0", slotId: "C#1" }];
    input.assignments = input.assignments.filter(row => row.playerId !== "p0");
    input.players[0].teamAbbreviation = "BOS";
    expect(compactGroups(input).flatMap(group => group.rows).find(row => row.id === "C#1")?.status).toBe("Held · no active game");
    expect(summarizeCompactDay(compactGroups(input), input.snapshot, input.date)).toMatchObject({
      occupied: 13, open: 1, unresolved: 0, rosterGames: 18, nhlGames: 1,
    });
    input.players[0].eligibilityVerified = false;
    expect(summarizeCompactDay(compactGroups(input), input.snapshot, input.date).occupied).toBe(12);
    expect(summarizeCompactDay(compactGroups(input), input.snapshot, input.date).unresolved).toBeGreaterThan(0);
  });
  it("keeps unknown eligibility, unsupported reserves and conflicting locks honest", () => {
    const input = displayFixture(25);
    input.players[0].eligibilityVerified = false;
    input.snapshot.lockedAssignments = [{ date: input.date, playerId: "p0", slotId: "C#1" }, { date: input.date, playerId: "p1", slotId: "C#1" }];
    delete input.rules.rosterSlots["IR+"];
    const rows = compactGroups(input).flatMap(group => group.rows);
    expect(rows.find(row => row.id === "C#1")?.status).toBe("Assignment conflict");
    expect(rows.find(row => row.playerId === "p24")).toMatchObject({ slot: "BN", status: "Reserve unverified (IR+)" });
    for (const id of ["p0", "p1"]) expect(rows.find(row => row.playerId === id)).toMatchObject({ slot: "BN", assigned: false, status: expect.stringContaining("Assignment conflict") });
    expect(new Set(rows.flatMap(row => row.playerId ? [row.playerId] : [])).size).toBe(25);
  });
  it("changes view state and bench visibility without editing intent, and distinguishes unknown goalie starts", () => {
    const input = displayFixture();
    const before = JSON.stringify(input.intent);
    const selectDate = vi.fn();
    render(<CompactSchedule {...input} dates={scheduleWeek(input.date)} today={input.date} selectDate={selectDate} selectPlayer={vi.fn()} />);
    const playerButton = screen.getByRole("button", { name: /Schedule details for Player Surname0/ });
    expect(playerButton.getAttribute("aria-label")).toContain("C#1");
    expect(playerButton.closest("th")?.textContent).not.toContain("C#1");
    expect(playerButton.closest("th")?.getAttribute("title")).toContain("League positions: C/LW");
    expect(document.querySelector('tbody[data-position="LW"]')?.getAttribute("data-label")).toBe("LW");
    expect(screen.getAllByRole("cell", { name: /Starter unknown/ })).toHaveLength(2);
    fireEvent.change(visibleScheduleSlider(), { target: { value: "2" } });
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-07");
    fireEvent.click(screen.getByRole("button", { name: /Select Sun/ }));
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-11");
    const bench = screen.getByRole("button", { name: /Bench 6/ });
    expect(bench.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(bench);
    expect(bench.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelectorAll('tr[data-compact-row][hidden]')).toHaveLength(6);
    expect(JSON.stringify(input.intent)).toBe(before);
  });
  it("CW910 retains focus, selected steps and locks when collapsing Bench during rapid date replacement", () => {
    const input = displayFixture();
    input.intent.protectedPlayerIds = ["p14"];
    input.intent.steps = [{ id: "kept-bench-step", type: "drop", playerId: "p19", at: "2026-10-08T12:00:00Z", effectiveAt: "2026-10-08T12:00:00Z", conditional: true, dependsOn: [] }];
    input.snapshot.lockedAssignments = [{ date: input.date, playerId: "p14", slotId: null }];
    const before = JSON.stringify(input);
    const selectDate = vi.fn(), selectPlayer = vi.fn();
    const props = { ...input, dates: scheduleWeek(input.date), today: input.date, selectDate, selectPlayer };
    const view = render(<CompactSchedule {...props} />);
    const bench = screen.getByRole("button", { name: /Bench 6/ });
    bench.focus(); fireEvent.click(bench);
    expect(bench.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(bench);
    expect(document.querySelectorAll('tr[data-compact-row][hidden]')).toHaveLength(6);
    view.rerender(<CompactSchedule {...props} date="2026-10-06" />);
    view.rerender(<CompactSchedule {...props} date="2026-10-05" />);
    const returnedBench = screen.getByRole("button", { name: /Bench 6/ });
    expect(returnedBench.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(returnedBench);
    expect(document.querySelectorAll('tr[data-compact-row][hidden]')).toHaveLength(6);
    expect(JSON.stringify(input)).toBe(before);
    expect(selectDate).not.toHaveBeenCalled();
    expect(selectPlayer).not.toHaveBeenCalled();
  });
  it("bounds range keyboard navigation and synchronizes the selected header and day label", () => {
    const input = displayFixture();
    const selectDate = vi.fn();
    const props = { ...input, dates: scheduleWeek(input.date).slice(1, 4), date: "2026-10-06", today: input.date, selectDate, selectPlayer: vi.fn() };
    const view = render(<CompactSchedule {...props} />);
    expect((screen.getByRole("button", { name: "Previous schedule week", description: /No earlier week in selected range/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Next schedule week", description: /No later week in selected range/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Select Mon, Oct 5", description: /Disabled dates are outside selected range/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/No earlier week in selected range\./)).toBeTruthy();
    expect(screen.getByText(/No later week in selected range\./)).toBeTruthy();
    expect(screen.getByText(/Disabled dates are outside selected range\./)).toBeTruthy();
    const slider = visibleScheduleSlider();
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(selectDate).not.toHaveBeenCalledWith("2026-10-05");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-07");
    view.rerender(<CompactSchedule {...props} date="2026-10-07" />);
    expect(slider.getAttribute("aria-valuetext")).toBe("Wed, Oct 7");
    expect(screen.getByRole("button", { name: "Select Wed, Oct 7" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(slider, { key: "End" });
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-08");
    view.rerender(<CompactSchedule {...props} date="2026-10-08" />);
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(selectDate).not.toHaveBeenCalledWith("2026-10-09");
    fireEvent.keyDown(slider, { key: "Home" });
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-06");
  });
  it("preserves collapsed Bench membership as the selected day changes and honors controlled visibility", () => {
    const input = displayFixture();
    const onBenchChange = vi.fn();
    const props = { ...input, dates: scheduleWeek(input.date), today: input.date, selectDate: vi.fn(), selectPlayer: vi.fn(), benchOpen: false, onBenchChange };
    const view = render(<CompactSchedule {...props} />);
    const hiddenIds = () => Array.from(document.querySelectorAll('tbody[data-position="BENCH"] tr[data-compact-row][hidden]')).map(row => row.getAttribute("data-player-id"));
    expect(hiddenIds()).toEqual(["p14", "p15", "p16", "p17", "p18", "p19"]);
    view.rerender(<CompactSchedule {...props} date="2026-10-06" />);
    expect(hiddenIds()).toEqual(input.roster.map(row => row.playerId));
    const bench = screen.getByRole("button", { name: /Bench 20/ });
    expect(bench.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(bench);
    expect(onBenchChange).toHaveBeenLastCalledWith(true);
    view.rerender(<CompactSchedule {...props} date="2026-10-06" benchOpen={true} />);
    expect(hiddenIds()).toEqual([]);
    expect(bench.getAttribute("aria-expanded")).toBe("true");
  });
  it("labels partial positive game evidence as known and missing partial evidence as unknown", () => {
    const input = displayFixture();
    input.snapshot.evidence.schedule!.completeness = "partial";
    const props = { ...input, dates: scheduleWeek(input.date), today: input.date, selectDate: vi.fn(), selectPlayer: vi.fn() };
    const view = render(<CompactSchedule {...props} />);
    let summary = visibleDaySummary();
    expect(within(summary).getByText("Roster games").parentElement?.textContent).toContain("20 known");
    expect(within(summary).getByText("NHL games").parentElement?.textContent).toContain("1 known");
    view.rerender(<CompactSchedule {...props} date="2026-10-06" />);
    summary = visibleDaySummary();
    expect(within(summary).getByText("Roster games").parentElement?.textContent).toContain("Unknown");
    expect(within(summary).getByText("NHL games").parentElement?.textContent).toContain("Unknown");
  });
  it("marks an engine assignment conflicting with a held slot and an unknown weekly window as unresolved", () => {
    const input = displayFixture();
    input.snapshot.lockedAssignments = [{ date: input.date, playerId: "p0", slotId: "C#1" }];
    input.assignments = [{ ...input.assignments[0], playerId: "p1" }];
    const groups = compactGroups(input);
    expect(groups.flatMap(group => group.rows).find(row => row.id === "C#1")).toMatchObject({ status: "Assignment conflict", assigned: false });
    expect(groups.flatMap(group => group.rows).find(row => row.id === "C#1")?.playerId).toBeUndefined();
    for (const id of ["p0", "p1"]) expect(groups.find(group => group.position === "BN")?.rows.find(row => row.playerId === id)?.status).toContain("Assignment conflict");
    input.rules.lineupMode = "weekly";
    input.rules.lineupPeriods = [];
    input.assignments = [];
    const rows = compactGroups(input).flatMap(group => group.rows);
    expect(rows.find(row => row.id === "C#1")?.status).toBe("Weekly window unverified");
    expect(rows.some(row => row.assigned || row.status.startsWith("Open"))).toBe(false);
  });
  it("labels effective planned additions and reserve capacity conflicts without losing current roster players", () => {
    const input = displayFixture(25);
    input.rules.rosterSlots.IR = 0;
    const reserve = input.roster.find(row => row.position === "IR+")!;
    input.roster.find(row => row.position === "IR")!.position = "IR+";
    expect(compactGroups(input).flatMap(group => group.rows).find(row => row.playerId === reserve.playerId)?.status).toBe("Reserve capacity conflict");
    input.rules.rosterSlots.IR = 1;
    input.roster.find(row => row.playerId === "p23")!.position = "IR";
    input.rules.acquisitionTiming = "same_day";
    input.rules.acquisitionCost = 0;
    input.rules.periods = [{ id: "week", start: "2026-10-05T00:00:00Z", end: "2026-10-12T00:00:00Z", remaining: 1, source: "manager" }];
    input.players[19].canDrop = true;
    input.players.push({ ...input.players[19], id: "new", name: "Planned Addition", availability: "manager_available" });
    input.intent.steps = [{ id: "add", type: "add", playerId: "new", dropPlayerId: "p19", at: "2026-10-05T00:00:00Z", effectiveAt: "2026-10-05T00:00:00Z", conditional: false, dependsOn: [] }];
    const rows = compactGroups(input).flatMap(group => group.rows);
    expect(rows.find(row => row.playerId === "new")?.change).toMatch(/Planned addition · effective .*UTC/);
    expect(rows.find(row => row.playerId === "p19")?.status).toContain("Planned drop");
  });
  it.each([null, ""])("keeps missing team %s schedules unknown despite complete shared coverage", team => {
    const input = displayFixture();
    input.snapshot.games = [];
    input.assignments = [];
    input.players[0].teamAbbreviation = team;
    input.players[14].teamAbbreviation = team;
    input.snapshot.lockedAssignments = [{ date: input.date, playerId: "p0", slotId: "C#1" }];
    const before = JSON.stringify(input);
    const rows = compactGroups(input).flatMap(group => group.rows);
    expect(rows.find(row => row.id === "C#1")).toMatchObject({ status: "Team unknown", assigned: false });
    expect(rows.find(row => row.id === "C#1")?.playerId).toBeUndefined();
    expect(rows.find(row => row.playerId === "p0")).toMatchObject({ slot: "BN", status: expect.stringContaining("Team unknown"), assigned: false });
    expect(rows.find(row => row.playerId === "p14")).toMatchObject({ status: "Team unknown", assigned: false });
    expect(summarizeCompactDay(compactGroups(input), input.snapshot, input.date)).toMatchObject({
      rosterGames: 0, rosterComplete: false, nhlGames: 0, scheduleComplete: true,
    });
    const props = { ...input, dates: scheduleWeek(input.date), today: input.date, selectDate: vi.fn(), selectPlayer: vi.fn() };
    const view = render(<CompactSchedule {...props} />);
    const summary = visibleDaySummary();
    expect(within(summary).getByText("Roster games").parentElement?.textContent).toContain("Unknown");
    expect(within(summary).getByText("NHL games").parentElement?.textContent).toContain("0");
    for (const index of [0, 14]) {
      const row = screen.getByRole("button", { name: new RegExp(`Schedule details for Player Surname${index},`) }).closest("tr")!;
      expect(within(row).getAllByRole("cell", { name: /Team unknown/ })).toHaveLength(7);
      expect(within(row).queryByRole("cell", { name: /No game/ })).toBeNull();
      expect(within(row).getAllByRole("cell").map(cell => cell.textContent)).toEqual([...Array(10).fill("?"), "—"]);
    }
    const known = screen.getByRole("button", { name: /Schedule details for Player Surname1,/ }).closest("tr")!;
    expect(within(known).getAllByRole("cell", { name: /No game/ })).toHaveLength(7);
    expect(within(known).getAllByRole("cell").at(-1)?.textContent).toBe("—"); // No ledger was supplied; points stay unavailable.
    view.rerender(<CompactSchedule {...props} dates={props.dates.slice(0, 2)} />);
    const locked = screen.getByRole("button", { name: /Schedule details for Player Surname0,/ }).closest("tr")!;
    expect(within(locked).getAllByRole("cell", { name: /Outside selected range/ })).toHaveLength(5);
    expect(JSON.stringify(input)).toBe(before);
  });
  it("preserves the selected weekday during week navigation and falls back inside clipped weeks", () => {
    const input = displayFixture();
    const selectDate = vi.fn();
    const dates = [...scheduleWeek(input.date), ...scheduleWeek("2026-10-12")];
    const props = { ...input, date: "2026-10-08", dates, today: "2026-10-07", selectDate, selectPlayer: vi.fn() };
    const view = render(<CompactSchedule {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Next schedule week" }));
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-15");
    view.rerender(<CompactSchedule {...props} date="2026-10-15" />);
    fireEvent.click(screen.getByRole("button", { name: "Previous schedule week" }));
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-08");
    view.rerender(<CompactSchedule {...props} today="2026-10-09" />);
    fireEvent.click(screen.getByRole("button", { name: "Next schedule week" }));
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-15");
    const clipped = [...scheduleWeek(input.date).slice(2), ...scheduleWeek("2026-10-12").slice(0, 2)];
    view.rerender(<CompactSchedule {...props} dates={clipped} />);
    fireEvent.click(screen.getByRole("button", { name: "Next schedule week" }));
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-12");
    view.rerender(<CompactSchedule {...props} dates={clipped} date="2026-10-12" />);
    fireEvent.click(screen.getByRole("button", { name: "Previous schedule week" }));
    expect(selectDate).toHaveBeenLastCalledWith("2026-10-07");
  });
  it("labels a confirmed goalie only when eligible full-team evidence supports it", () => {
    const input = displayFixture();
    const game = input.snapshot.games[0];
    input.players[12].nhlTeamId = 12; input.players[13].nhlTeamId = 12;
    input.players[12].nhlId = 12; input.players[13].nhlId = 13;
    input.players[12].rosterRevision = "roster"; input.players[13].rosterRevision = "roster";
    input.snapshot.forecasts = input.players.slice(12, 14).map((goalie, index) => ({ playerId: goalie.id, gameId: game.id,
      sourceKind: "detailed", sourceWatermark: "inputs", stats: { SAVES_GOALIE: 20 }, conditioning: "unconditional",
      startProbability: index === 0 ? 1 : 0, confirmedStart: index === 0, revisionId: "revision", modelVersion: "fixture", limitations: [],
      cutoffAt: input.snapshot.context.asOf, issuedAt: input.snapshot.context.asOf, expiresAt: game.startsAt!,
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false },
      issuedContext: { version: "forge-issued-context-v1", playerId: goalie.id, gameId: game.id, nhlPlayerId: goalie.nhlId!,
        seasonId: input.snapshot.context.seasonId, teamId: 12, scheduledAt: game.startsAt!, scheduleRevision: "schedule", rosterRevision: "roster",
        observedAt: input.snapshot.context.asOf, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] } }));
    game.scheduleRevision = "schedule";
    render(<CompactSchedule {...input} dates={scheduleWeek(input.date)} today={input.date} selectDate={vi.fn()} selectPlayer={vi.fn()} />);
    expect(screen.getAllByRole("cell", { name: /Confirmed goalie starter/ })).toHaveLength(1);
    expect(screen.getAllByRole("cell", { name: /Projected goalie starter/ })).toHaveLength(1);
  });
});


describe("owner plan preservation", () => {
  async function setup(deferSave = false, absent = false, fixtureOptions: { initialProviderAbsent?: boolean; deferProtectedAck?: boolean } = {}) {
    // The saved plan is this week's: a finished week can't be changed or saved to the account (TJ #497).
    pinMidweek();
    vi.stubGlobal("crypto", webcrypto); vi.stubGlobal("Blob", NodeBlob);
    let occupied = false;
    const locks = { request: (_name: string, _options: unknown, callback: (lock: unknown) => unknown) => {
      if (occupied) return Promise.resolve(callback(null));
      occupied = true; return Promise.resolve(callback({ name: "writer" })).finally(() => { occupied = false; });
    } };
    Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
    const candidate = { ...player, id: "candidate", name: "Beta Candidate", availability: "free_agent" as const };
    const original = defaultWorkspace(new Date("2026-10-11T18:00:00Z"));
    original.context = { ...original.context, provider: "yahoo", seasonId: 20262027, leagueId: "league", teamId: "team", startDate: "2026-10-12", endDate: "2026-10-18", timeZone: "UTC" };
    original.roster = [{ playerId: player.id, position: "active" }]; original.manualPlayers = [player, candidate];
    original.intent.steps = [{ id: "nonzero", type: "add", playerId: candidate.id, at: "2026-10-12T10:00:00Z", effectiveAt: "2026-10-12T10:00:00Z", conditional: true, dependsOn: [] }];
    const prior = { ...original, intent: { ...original.intent, protectedPlayerIds: [candidate.id] } };
    authState.user = { id: "owner-a" };
    writeWorkspace(localStorage, original, [prior], authState.user.id);
    authState.teams = [{ id: "team", external_league_id: "league", team_name: "Owner Team", provider: "yahoo", team_metadata: { is_owned: true }, external_leagues: { league_name: "Owner League" } }];
    const originalRow = absent ? null : { id: "remote", user_id: "owner-a", provider: "yahoo", season_id: 20262027, league_id: "league", team_id: "team", start_date: original.context.startDate, end_date: original.context.endDate, workspace: original, snapshot: null, lock_version: 2, updated_at: original.context.asOf };
    let row = originalRow ? JSON.parse(JSON.stringify(originalRow)) : null;
    let pinnedRow = row;
    let checksum: string | null = null; let localHash: string | null = null; let acknowledgedVersion = row?.lock_version ?? null;
    let delayed: (() => void) | null = null; let exported: NodeBlob | null = null;
    let delayedAck: (() => void) | null = null; let changedProvider = false; let providerReads = 0; let rejectedLocalAcks = 0;
    const NativeURL = URL;
    vi.stubGlobal("URL", class extends NativeURL { static createObjectURL(blob: Blob | MediaSource) { exported = blob as unknown as NodeBlob; return "blob:preservation"; } static revokeObjectURL() {} });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const record = () => row ? { workspace: row.workspace, snapshot: row.snapshot, version: row.lock_version, updatedAt: row.updated_at } : null;
    const reply = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body });
    const requests: { url: string; method: string }[] = [];
    const network = vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ url, method: options?.method ?? "GET" }); const parsed = new NativeURL(url, "http://localhost"); const mode = parsed.searchParams.get("preservation");
      if (url.includes("/data?")) return reply({ success: true, data: { ...data, players: [player, candidate] } });
      if (url.endsWith("/access")) return reply({ data: { eligible: true, capabilities: ["rso_sync", "rso_account_save", "rso_auto_upkeep"], grantingSources: ["owner_testing"] } });
      if (url.endsWith("/provider")) {
        providerReads += 1;
        if (fixtureOptions.initialProviderAbsent && providerReads === 1) return reply({ success: false, error: "Initial provider unavailable" }, 503);
        return reply({ success: true, snapshot: { id: changedProvider ? "provider-changed" : "provider-original", context: original.context, players: [player, candidate], roster: changedProvider ? [{ playerId: candidate.id, position: "active" }] : original.roster, rules: changedProvider ? { ...original.rules, rosterSlots: { ...original.rules.rosterSlots, C: 4 } } : original.rules, lockedAssignments: [], realized: {}, opponent: null, games: [], forecasts: [], evidence: {} }, capabilities: { roster: true, availability: true, rules: true, matchup: true, acquisitions: true, limitations: [] } });
      }
      if (options?.method === "PUT") {
        const body = JSON.parse(options.body as string);
        const commit = () => {
          if (mode === "restore") row = { ...row, workspace: pinnedRow!.workspace, snapshot: pinnedRow!.snapshot, lock_version: row.lock_version + 1 };
          else row = { ...row, workspace: body.workspace, snapshot: body.snapshot, lock_version: row.lock_version + 1 };
          return reply({ data: record(), ...(mode ? { preservation: { principalId: "owner-a", contextKey: JSON.stringify(["yahoo", 20262027, "league", "team", original.context.startDate, original.context.endDate, "UTC"]), receiptId: "receipt", checksum, restored: mode === "restore", lastVersion: row.lock_version } } : {}) });
        };
        if (deferSave && !mode) return new Promise(resolve => { delayed = () => resolve(commit()); });
        return commit();
      }
      if (!mode) return reply({ data: record() });
      if (mode === "read") { pinnedRow = row ? JSON.parse(JSON.stringify(row)) : null; acknowledgedVersion = row?.lock_version ?? null; }
      if (mode === "seal") { checksum = parsed.searchParams.get("checksum"); localHash = parsed.searchParams.get("localHash"); }
      if (mode === "ack") {
        if (fixtureOptions.deferProtectedAck) await new Promise<void>(resolve => { delayedAck = resolve; });
        acknowledgedVersion = Number(parsed.searchParams.get("version"));
      }
      if (mode === "local_ack") {
        if (acknowledgedVersion !== row?.lock_version) { rejectedLocalAcks += 1; return reply({ error: "A dispatched write lacks its acknowledgement" }, 409); }
        if (parsed.searchParams.get("previousLocalHash") !== localHash) return reply({ error: "Local conflict" }, 409);
        localHash = parsed.searchParams.get("localHash");
      }
      return reply({ data: record(), preservation: { principalId: "owner-a", contextKey: JSON.stringify(["yahoo", 20262027, "league", "team", original.context.startDate, original.context.endDate, "UTC"]), ownerVerified: true, receiptId: "receipt", row, originalRowHash: await preservationChecksum(pinnedRow), checksum, localHash, lastVersion: row?.lock_version ?? null, acknowledgedVersion, released: mode === "release" } });
    });
    vi.stubGlobal("fetch", network);
    const mounted = render(<RosterScheduleOptimizer />);
    await waitFor(() => expect((screen.getByRole("button", { name: "Prepare plan backup" }) as HTMLButtonElement).disabled).toBe(false));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(activeKey())!).intent.steps).toHaveLength(1));
    const prepare = async () => { fireEvent.click(screen.getByRole("button", { name: "Prepare plan backup" })); await screen.findByText(/Complete (local )?backup sealed/); };
    const exportBackup = async () => { fireEvent.click(screen.getByRole("button", { name: "Download complete backup" })); return JSON.parse(await exported!.text()) as WorkspacePreservation; };
    return { original, mounted, requests, prepare, exportBackup, network, row: () => row, resolveSave: () => delayed!(), changeProvider: () => { changedProvider = true; }, resolveAck: () => { delayedAck!(); }, rejectedLocalAcks: () => rejectedLocalAcks };
  }
  afterEach(() => { Reflect.deleteProperty(navigator, "locks"); });
  it("drains a dispatched account save before capturing the actual remote state", async () => {
    const fixture = await setup(true);
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    await waitFor(() => expect(fixture.requests.some(request => request.method === "PUT")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Prepare plan backup" }));
    expect(screen.getByText(/Finishing dispatched requests/)).not.toBeNull();
    expect(fixture.requests.some(request => request.url.includes("preservation=read"))).toBe(false);
    fixture.resolveSave(); await screen.findByText(/Complete backup sealed/);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(document.getElementById("rso-provider-refresh-status")?.textContent).toBe("Provider refresh is paused while preservation holds this plan.");
    expect(screen.queryByText("Checking access for provider synchronization…")).toBeNull();
    const backup = await fixture.exportBackup(); expect(backup.remote.row!.lock_version).toBe(3); expect(backup.history).toHaveLength(1); expect(backup.workspace.intent.steps).toHaveLength(1);
    fireEvent.click(screen.getByRole("checkbox", { name: "Backup saved and other writers independently excluded" }));
    fireEvent.click(screen.getByRole("button", { name: "Use backup for approved test" }));
    await screen.findByText(/Protected planning active/);
  });
  it("prepares no backup with another person's session", async () => {
    const fixture = await setup(); authState.session = "someone-else"; fireEvent.click(screen.getByRole("button", { name: "Prepare plan backup" }));
    expect((await screen.findAllByText(/signed in to a different account now, so nothing was changed/)).length).toBeGreaterThan(0); expect(fixture.requests.some(request => request.url.includes("preservation="))).toBe(false);
  });
  it("keeps nonzero intent/Undo, restores after reopen, and verifies original local and remote payloads", async () => {
    const fixture = await setup(); await fixture.prepare(); const backup = await fixture.exportBackup();
    fireEvent.click(screen.getByRole("checkbox", { name: "Backup saved and other writers independently excluded" }));
    fireEvent.click(screen.getByRole("button", { name: "Use backup for approved test" })); await screen.findByText(/Protected planning active/);
    fireEvent.click(screen.getAllByRole("checkbox", { name: /^Drop / })[0]);
    await waitFor(() => expect(JSON.parse(localStorage.getItem(activeKey())!).intent.protectedPlayerIds).toEqual([DROP_MARKS]));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(activeKey())!).intent.protectedPlayerIds).toEqual([]));
    expect(JSON.parse(localStorage.getItem(activeKey())!).intent.steps).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Save to account" })); await screen.findByText("Saved to account.");
    fixture.mounted.unmount(); await Promise.resolve();
    render(<RosterScheduleOptimizer />);
    await screen.findByText(/Saved preservation session found/);
    expect(fixture.requests.filter(request => request.url.endsWith("/provider"))).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Restore downloaded backup"), { target: { files: [{ text: async () => JSON.stringify(backup) }] } });
    await screen.findByText(/Original local key values and absence, plan and Undo restored/);
    expect(backup.local.map(entry => localStorage.getItem(entry.key))).toEqual(backup.local.map(entry => entry.value));
    expect(readWorkspaceHistory(localStorage, backup.workspace, authState.user?.id ?? null)).toEqual(backup.history);
    expect(fixture.row().workspace).toEqual(fixture.original); expect(fixture.row().lock_version).toBe(4);
  });
  it.each([false, true])("restores original provider authority including absence without remount (absent=%s)", async initialProviderAbsent => {
    const fixture = await setup(false, false, { initialProviderAbsent }); await fixture.prepare(); const backup = await fixture.exportBackup();
    expect(backup.provider!.connected === null).toBe(initialProviderAbsent);
    fireEvent.click(screen.getByRole("checkbox", { name: "Backup saved and other writers independently excluded" }));
    fireEvent.click(screen.getByRole("button", { name: "Use backup for approved test" })); await screen.findByText(/Protected planning active/);
    fixture.changeProvider(); fireEvent.click(workspaceControl("button", "Refresh provider"));
    await waitFor(() => expect((screen.getByLabelText("C") as HTMLInputElement).value).toBe("4"));
    expect(screen.getAllByRole("checkbox", { name: /^Drop / })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Restore original plan and Undo" }));
    await screen.findByText(/Original local key values and absence, plan and Undo restored/);
    expect((screen.getByLabelText("C") as HTMLInputElement).value).toBe(String(fixture.original.rules.rosterSlots.C));
    const drop = screen.getAllByRole("checkbox", { name: /^Drop / });
    expect(drop[0].closest("label")!.parentElement!.textContent).toContain(player.name);
    expect(backup.local.map(entry => localStorage.getItem(entry.key))).toEqual(backup.local.map(entry => entry.value));
    const restored = await fixture.exportBackup(); expect(restored.provider).toEqual(backup.provider);
  });
  it("serializes a protected account acknowledgement before persisting and acknowledging a local edit", async () => {
    const fixture = await setup(false, false, { deferProtectedAck: true }); await fixture.prepare(); const backup = await fixture.exportBackup();
    fireEvent.click(screen.getByRole("checkbox", { name: "Backup saved and other writers independently excluded" }));
    fireEvent.click(screen.getByRole("button", { name: "Use backup for approved test" })); await screen.findByText(/Protected planning active/);
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    await waitFor(() => expect(fixture.requests.some(request => request.url.includes("preservation=ack"))).toBe(true));
    const beforeEdit = localStorage.getItem(activeKey());
    fireEvent.click(screen.getAllByRole("checkbox", { name: /^Drop / })[0]);
    expect((screen.getAllByRole("checkbox", { name: /^Drop / })[0] as HTMLInputElement).checked).toBe(true);
    expect(localStorage.getItem(activeKey())).toBe(beforeEdit);
    expect(fixture.requests.some(request => request.url.includes("preservation=local_ack"))).toBe(false);
    fixture.resolveAck();
    await waitFor(() => expect(JSON.parse(localStorage.getItem(activeKey())!).intent.protectedPlayerIds).toEqual([DROP_MARKS]));
    await waitFor(() => expect(fixture.requests.some(request => request.url.includes("preservation=local_ack"))).toBe(true));
    expect(fixture.rejectedLocalAcks()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Restore original plan and Undo" }));
    await waitFor(() => expect(fixture.requests.filter(request => request.url.includes("preservation=ack"))).toHaveLength(2)); fixture.resolveAck();
    await screen.findByText(/Original local key values and absence, plan and Undo restored/);
    expect(backup.local.map(entry => localStorage.getItem(entry.key))).toEqual(backup.local.map(entry => entry.value));
  });
  it("rejects a legacy storage writer instead of adopting its fresh values for restore", async () => {
    const fixture = await setup(); await fixture.prepare();
    localStorage.setItem(activeKey(), "legacy writer"); window.dispatchEvent(new StorageEvent("storage", { key: activeKey(), newValue: "legacy writer" }));
    await screen.findByText(/Another storage writer changed/);
    fireEvent.click(screen.getByRole("button", { name: "Restore original plan and Undo" }));
    await screen.findByText(/Workspace storage changed in another writer/);
    expect(localStorage.getItem(activeKey())).toBe("legacy writer"); expect(fixture.requests.some(request => request.url.includes("preservation=restore"))).toBe(false);
  });
  it("keeps rehydration and requests paused when another writer changed storage before reopen", async () => {
    const fixture = await setup(); await fixture.prepare();
    fixture.mounted.unmount(); await Promise.resolve();
    const foreign = JSON.stringify({ ...fixture.original, context: { ...fixture.original.context, teamId: "other-team" } });
    localStorage.setItem(activeKey(), foreign);
    const requestCount = fixture.requests.length;
    render(<RosterScheduleOptimizer />);
    await screen.findByText(/Workspace storage changed in another writer/);
    expect(localStorage.getItem(activeKey())).toBe(foreign);
    expect(fixture.requests).toHaveLength(requestCount);
    expect((screen.getByRole("button", { name: "Resume normal planning" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("rejects substituted journal expectations against the server's last-own local hash", async () => {
    const fixture = await setup(); await fixture.prepare();
    fixture.mounted.unmount(); await Promise.resolve();
    const journal = JSON.parse(sessionStorage.getItem(WORKSPACE_PRESERVATION_JOURNAL)!);
    const foreign = JSON.stringify({ ...fixture.original, unresolvedNames: ["Unowned edit"] });
    journal.expected.find((entry: { key: string }) => entry.key === activeKey()).value = foreign;
    localStorage.setItem(activeKey(), foreign);
    sessionStorage.setItem(WORKSPACE_PRESERVATION_JOURNAL, JSON.stringify(journal));
    const requestCount = fixture.requests.length;
    render(<RosterScheduleOptimizer />);
    await screen.findByText(/Original backup shown/);
    expect(fixture.requests).toHaveLength(requestCount);
    fireEvent.click(screen.getByRole("button", { name: "Restore original plan and Undo" }));
    await screen.findByText(/not bound to the admitted writer's acknowledged state/);
    expect(localStorage.getItem(activeKey())).toBe(foreign);
    expect(fixture.requests.some(request => request.url.includes("preservation=restore"))).toBe(false);
  });
  it("rejects an outside journal change before dispatching restoration", async () => {
    const fixture = await setup(); await fixture.prepare();
    sessionStorage.setItem(WORKSPACE_PRESERVATION_JOURNAL, "outside journal");
    const requestCount = fixture.requests.length;
    fireEvent.click(screen.getByRole("button", { name: "Restore original plan and Undo" }));
    await screen.findByText(/Preservation journal changed outside this writer/);
    expect(fixture.requests).toHaveLength(requestCount);
  });
  it("holds admission when a dispatched account write has an uncertain outcome", async () => {
    const fixture = await setup();
    const network = fixture.network.getMockImplementation()!;
    fixture.network.mockImplementation((url, options) => options?.method === "PUT" ? Promise.reject(new Error("Connection lost after dispatch")) : network(url, options));
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    await screen.findByText(/Connection lost after dispatch/);
    fireEvent.click(screen.getByRole("button", { name: "Prepare plan backup" }));
    await screen.findByText(/uncertain server outcome/);
    expect(fixture.requests.some(request => request.url.includes("preservation=read"))).toBe(false);
  });
  it("holds account-save testing for original absence and rejects rehashed backup substitution", async () => {
    const fixture = await setup(false, true); await fixture.prepare(); const backup = await fixture.exportBackup();
    fireEvent.click(screen.getByRole("checkbox", { name: "Backup saved and other writers independently excluded" }));
    expect((screen.getByRole("button", { name: "Use backup for approved test" }) as HTMLButtonElement).disabled).toBe(true);
    const changed = { ...backup, view: { ...backup.view, tab: "matchup" } }; const { checksum: _checksum, ...payload } = changed; changed.checksum = await preservationChecksum(payload);
    fireEvent.change(screen.getByLabelText("Restore downloaded backup"), { target: { files: [{ text: async () => JSON.stringify(changed) }] } });
    await screen.findByText(/original browser journal is required/i);
    expect(fixture.requests.some(request => request.method === "PUT")).toBe(false);
  });
});


describe("when the day turns, as the page says it (blueprint D1)", () => {
  const open = (at: string, change: (workspace: ReturnType<typeof defaultWorkspace>) => void = () => undefined) => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(at)); vi.stubGlobal("fetch", fetchMock);
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-12-14", endDate: "2026-12-20", timeZone: "America/New_York" };
    change(workspace); writeWorkspace(window.localStorage, workspace, [], null);
    render(<RosterScheduleOptimizer />);
  };
  it("names the 3:00 a.m. ET cutoff in the manual league check, never midnight or the league's zone", async () => {
    open("2026-12-16T17:00:00Z", workspace => { workspace.roster = [{ playerId: player.id, position: "active" }]; workspace.manualPlayers = [player]; });
    expect((await screen.findAllByText(new RegExp(`days turn at ${dayTurnText().replace(/[().]/g, "\\$&")}\\.`))).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/midnight|GMT[+-]/);
  });
  it.each([
    ["Saturday 11:59 p.m. ET", "2026-12-20T04:59:00Z", /^The next weekly lineup locks .*so add by .* to use a player in it\.$/],
    ["Sunday noon ET", "2026-12-20T17:00:00Z", /^Too late for the weekly lineup that locks .*The last time to add for it was /],
    ["Sunday 11:59 p.m. ET", "2026-12-21T04:59:00Z", /^Too late for the weekly lineup that locks .*The last time to add for it was /],
  ])("says beside Best Fit whether a next-day add can still make a Monday-midnight lock: %s", async (_label, at, text) => {
    open(at, workspace => { workspace.rules = { ...workspace.rules, lineupMode: "weekly", acquisitionTiming: "next_day",
      lineupPeriods: [{ id: "next", start: "2026-12-21T05:00:00Z", end: "2026-12-28T05:00:00Z", lockAt: "2026-12-21T05:00:00Z" }] }; });
    const panel = await screen.findByRole("region", { name: "Candidates and detail" });
    expect(within(panel).getByText(text)).toBeTruthy();
  });
});

describe("current-week date controls", () => {
  function setup(saved = false, zone?: string) {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-19T02:00:00Z"));
    vi.stubGlobal("fetch", fetchMock);
    if (zone) {
      const workspace = defaultWorkspace();
      workspace.context = { ...workspace.context, startDate: "2026-10-12", endDate: "2026-10-18", timeZone: zone };
      writeWorkspace(window.localStorage, workspace, [], authState.user?.id ?? null);
    }
    if (saved) {
      const workspace = defaultWorkspace();
      workspace.context = { ...workspace.context, startDate: "2026-10-09", endDate: "2026-10-22", timeZone: "America/New_York" };
      workspace.unresolvedNames = ["Retained manager input"];
      workspace.intent.protectedPlayerIds = [player.id];
      writeWorkspace(window.localStorage, workspace, [], authState.user?.id ?? null);
    }
    return render(<RosterScheduleOptimizer />);
  }
  const input = (name: string) => screen.getByLabelText(name, { exact: true }) as HTMLInputElement;
  it("resets the week at Monday 3:00 a.m. New York time, and a time-zone change never moves it (A04)", async () => {
    setup(); await waitFor(() => expect(planningTimeText()).toBeTruthy());
    // Each step uses a zone not used before: going back to one restores its own draft, which keeps its own dates.
    // 05:00Z is 1:00 a.m. Monday in New York, midnight in Chicago and 11 p.m. Sunday in Denver: all are on Sunday's week.
    vi.setSystemTime(new Date("2026-10-19T05:00:00Z"));
    for (const zone of ["America/Chicago", "America/Denver"]) {
      fireEvent.change(input("League time zone"), { target: { value: zone } });
      expect(input("From").value, zone).toBe("2026-10-12"); expect(input("Through").value, zone).toBe("2026-10-18");
    }
    // 07:00Z is 3:00 a.m. in New York, midnight in Los Angeles and 9 p.m. Sunday in Honolulu: all move together.
    vi.setSystemTime(new Date("2026-10-19T07:00:00Z"));
    for (const zone of ["America/Los_Angeles", "Pacific/Honolulu"]) {
      fireEvent.change(input("League time zone"), { target: { value: zone } });
      expect(input("From").value, zone).toBe("2026-10-19"); expect(input("Through").value, zone).toBe("2026-10-25");
    }
  });
  it.each([["2026-10-19T06:59:59Z", "2026-10-12", "2026-10-18", true], ["2026-10-19T07:00:00Z", "2026-10-19", "2026-10-25", false]] as const)(
    "restores last week's draft at %s on %s–%s, keeping its as-of either way (A04)", async (instant, from, through, sameWeek) => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(instant));
    vi.stubGlobal("fetch", fetchMock);
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-12", endDate: "2026-10-18", timeZone: "America/New_York", asOf: "2026-10-18T20:00:00.000Z" };
    // Sunday's late game: the move belongs to last week and stays with it until the reset.
    workspace.intent.steps = [{ id: "sunday", type: "add", playerId: "fhfh:2", at: "2026-10-18T21:00:00.000Z", effectiveAt: "2026-10-18T21:00:00.000Z", conditional: false, dependsOn: [] }];
    writeWorkspace(window.localStorage, workspace, [], null);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(input("From").value).toBe(from)); expect(input("Through").value).toBe(through);
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).context.startDate).toBe(from));
    const saved = JSON.parse(window.localStorage.getItem(activeKey())!);
    expect(saved.context.asOf).toBe("2026-10-18T20:00:00.000Z");
    expect(saved.intent.steps.map((step: PlanStep) => step.id)).toEqual(sameWeek ? ["sunday"] : []);
    if (sameWeek) { expect(screen.queryByText(/This week is over/)).toBeNull(); expect(screen.queryByText(/stay with that week|were cleared/)).toBeNull(); }
    else expect(await screen.findByText(/^Planned moves for Oct 12–18 stay with that week\./)).toBeTruthy();
  });
  it("opens a wider saved range on the current week and preserves manager intent (TJ #171)", async () => {
    setup(true);
    await waitFor(() => expect(input("From").value).toBe("2026-10-12")); expect(input("Through").value).toBe("2026-10-18");
    expect(screen.queryByText(/Showing your saved dates/)).toBeNull();
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.protectedPlayerIds).toEqual([player.id]));
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).unresolvedNames).toEqual(["Retained manager input"]);
  });
  it("opens a saved week that has ended on the current week, keeping protections and clearing its past moves", async () => {
    // RSO prod bug 2026-12-17: a week saved last week reopened as an elapsed range with nothing left to plan.
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-19T02:00:00Z"));
    vi.stubGlobal("fetch", fetchMock);
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-11", timeZone: "America/New_York" };
    workspace.intent.protectedPlayerIds = [player.id];
    // A move selected last week can no longer be made.
    workspace.intent.steps = [{ id: "add:fhfh:2:0:2026-10-08", type: "add", playerId: "fhfh:2", at: "2026-10-08T04:00:00.000Z",
      effectiveAt: "2026-10-08T04:00:00.000Z", conditional: false, dependsOn: [] }];
    writeWorkspace(window.localStorage, workspace, [], null);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(input("From").value).toBe("2026-10-12"));
    expect(input("Through").value).toBe("2026-10-18");
    expect(screen.queryByText(/Showing your saved dates/)).toBeNull();
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).context.startDate).toBe("2026-10-12"));
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.protectedPlayerIds).toEqual([player.id]);
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).intent.steps).toEqual([]);
    // TJ #181: one line says what was left behind, until dismissed.
    const cleared = await screen.findByText(/^Planned moves for Oct 5–11 stay with that week\./);
    fireEvent.click(within(cleared).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/stay with that week|were cleared/)).toBeNull();
    // A past week the manager picks in this session stays put.
    fireEvent.change(input("From"), { target: { value: "2026-10-05" } });
    fireEvent.change(input("Through"), { target: { value: "2026-10-11" } });
    // It is shown, not stored: stepping back makes no new record of a finished week (TJ #497).
    await waitFor(() => expect(input("Through").value).toBe("2026-10-11"));
    expect(input("From").value).toBe("2026-10-05"); expect(JSON.parse(window.localStorage.getItem(activeKey())!).context.endDate).not.toBe("2026-10-11");
  });
  it.each([
    ["a future saved week", "2026-10-19", "2026-10-25", [], "Planned moves for Oct 19–25 stay with that week."],
    ["the current saved week", "2026-10-12", "2026-10-18", ["now"], null],
  ] as const)("opens %s on the current week, keeping only the current week's moves", async (_label, startDate, endDate, kept, notice) => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-19T02:00:00Z"));
    vi.stubGlobal("fetch", fetchMock);
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, startDate, endDate, timeZone: "America/New_York" };
    workspace.intent.protectedPlayerIds = [player.id];
    const day = startDate === "2026-10-12" ? "2026-10-18" : "2026-10-20";
    workspace.intent.steps = [{ id: "now", type: "add", playerId: "fhfh:2", at: `${day}T16:00:00.000Z`, effectiveAt: `${day}T16:00:00.000Z`, conditional: false, dependsOn: [] }];
    writeWorkspace(window.localStorage, workspace, [], null);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(input("From").value).toBe("2026-10-12"));
    expect(input("Through").value).toBe("2026-10-18");
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).context.startDate).toBe("2026-10-12"));
    const saved = JSON.parse(window.localStorage.getItem(activeKey())!);
    expect(saved.intent.protectedPlayerIds).toEqual([player.id]);
    expect(saved.intent.steps.map((step: PlanStep) => step.id)).toEqual(kept);
    if (notice) expect(await screen.findByText(notice, { exact: false })).toBeTruthy();
    else expect(screen.queryByText(/stay with that week|were cleared/)).toBeNull();
  });
  it("says a past week picked by hand is over instead of loading, ranking or optimizing it, and goes back to the current week", async () => {
    // The league zone is the fixture's, never the machine's: this must read the same under TZ=UTC and New York.
    setup(false, "America/New_York"); await waitFor(() => expect(planningTimeText()).toBeTruthy());
    expect((screen.getByLabelText("League time zone") as HTMLSelectElement).value).toBe("America/New_York");
    expect(screen.queryByText(/This week is over/)).toBeNull();
    fireEvent.change(input("From"), { target: { value: "2026-10-05" } });
    fireEvent.change(input("Through"), { target: { value: "2026-10-11" } });
    const notice = await screen.findByText(/^This week is over\. Every game has been played/);
    await waitFor(() => expect(screen.queryByText("Loading schedule and projections…")).toBeNull());
    const optimize = screen.getByRole("button", { name: "Optimize lineup" }) as HTMLButtonElement;
    expect(optimize.disabled).toBe(true);
    expect(optimize.getAttribute("aria-describedby")).toBe(notice.id);
    expect(screen.getByText("This week is over, so no pickup can help it. Go to the current week to rank free agents.")).toBeTruthy();
    expect(screen.queryByText("Schedule not loaded yet")).toBeNull();
    fireEvent.click(within(notice).getByRole("button", { name: "Go to current week" }));
    expect(input("From").value).toBe("2026-10-12"); expect(input("Through").value).toBe("2026-10-18");
    await waitFor(() => expect(screen.queryByText(/This week is over/)).toBeNull());
    expect((screen.getByRole("button", { name: "Optimize lineup" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("retains a custom date range across timezone edits, and reopens on the current week", async () => {
    const view = setup(); await waitFor(() => expect(planningTimeText()).toBeTruthy());
    fireEvent.change(input("From"), { target: { value: "2026-10-09" } });
    fireEvent.change(input("Through"), { target: { value: "2026-10-22" } });
    fireEvent.change(input("League time zone"), { target: { value: "America/Chicago" } });
    expect(input("From").value).toBe("2026-10-09"); expect(input("Through").value).toBe("2026-10-22");
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(activeKey())!).context.endDate).toBe("2026-10-22"));
    // Reopening starts on today's week (TJ #171); the custom dates stay only for the visit that chose them.
    view.unmount(); render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(input("From").value).toBe("2026-10-12"));
    expect(input("Through").value).toBe("2026-10-18");
  });
});


describe("stored Yahoo eligibility while provider verification is pending", () => {
  // TJ 2026-12-06 / superstyle rule 9: a production build shows only the league checks a fan can act on.
  it.each(["test", "production"] as const)("merges known per-player facts from a partial provider snapshot without treating the whole catalogue as unknown (%s build)", async build => {
    if (build === "production") vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
    authState.user = { id: "partial-discovery-manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", timeZone: "UTC" };
    const owned = { ...player, id: "owned", name: "Owned Player", eligibilityVerified: false };
    const known = { ...player, id: "known", nhlId: 2, name: "Partial Page Player", eligibilityVerified: false };
    const unseen = { ...player, id: "unseen", nhlId: 3, name: "Unseen Player", eligibilityVerified: false };
    const publicData = { ...data, players: [owned, known, unseen] };
    workspace.roster = [{ playerId: owned.id, position: "bench" }]; workspace.manualPlayers = [owned];
    const partial: PlanningSnapshot = { id: "partial-provider", context: workspace.context, players: [
      { ...owned, eligibilityVerified: true, availability: "rostered" },
      { ...known, eligiblePositions: ["C", "LW"], eligibilityVerified: true, availability: "free_agent" }, unseen,
    ], roster: workspace.roster, rules: workspace.rules, lockedAssignments: [], games: [], forecasts: [], realized: {}, opponent: null,
    evidence: { availability: { source: "Synthetic first page", asOf: workspace.context.asOf, seasonId: 20262027, completeness: "partial", limitations: [] } } };
    const discoverySummary = [
      "Yahoo availability read: 1 pages attempted, 1 returned, 1 accepted; 25 accepted rows, 25 unique, 0 repeats. 8000 ms elapsed; 8000 ms between-page budget. Stopped: time budget.",
      "Yahoo availability matches: 1 unique catalog matches, 24 unmatched; 0 rostered/excluded, 1 candidate matches.",
      "Yahoo provider catalog before search: 2 candidates; 1 both known, 0 eligibility only, 0 availability only, 1 neither known. Eligibility means usable verified positions; availability means free agent or waivers. Discovery partial; unseen players remain unknown.",
    ];
    writeWorkspace(window.localStorage, workspace, [], authState.user?.id ?? null);
    const reply = (body: unknown) => ({ ok: true, json: async () => body });
    const fetch = vi.fn((url: string) => Promise.resolve(reply(url.includes("/data?") ? { success: true, data: publicData }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } }
        : url.endsWith("/provider") ? { success: true, snapshot: partial, capabilities: { roster: true, availability: false,
          rules: false, acquisitions: false, limitations: ["Availability discovery reached its time budget; remaining players are unknown.", "Verify goalie minimum progress; these are not inferred from season transaction totals."], diagnostics: discoverySummary } } : { data: null })));
    vi.stubGlobal("fetch", fetch);
    let evaluated: PlanningSnapshot | null = null;
    planningState.evaluate = (snapshot, intent) => { evaluated = snapshot; return planRoster(snapshot, intent); };
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(evaluated?.id).toBe(partial.id));
    expect(evaluated!.players.find(row => row.id === known.id)).toMatchObject({ eligibilityVerified: true, eligiblePositions: ["C", "LW"], availability: "free_agent" });
    expect(screen.getByText("1 player is missing league positions or availability, so it can't be ranked.")).toBeTruthy();
    expect(screen.queryByText("2 matching candidate(s) have unknown league availability.")).toBeNull();
    const knownCard = screen.getByRole("button", { name: "Partial Page Player, CAR, C/LW" }).closest("article")!;
    expect(within(knownCard).getByText("FA")).toBeTruthy();
    // Every open item waits behind "N more" on the line on top, each with the control that answers it (TJ, December 28, 2026).
    const steps = nextSteps();
    expect(steps.getByText(/Enter your goalie starts so far this week/)).toBeTruthy();
    expect(steps.getByLabelText("Goalie starts so far this week")).toBeTruthy();
    // The league time zone is never asked (TJ 2026-12-19): planning uses the browser's zone.
    expect(steps.queryByText(/time zone/)).toBeNull();
    const health = document.getElementById("rso-league-checks")!;
    const requestsBeforeOpening = fetch.mock.calls.length;
    openSetting("Answers and checks");
    if (build === "production") {
      // Provider notes that need no answer, the diagnostics and the shared evidence readout stay out of production.
      expect(within(health).queryByText("Provider diagnostics")).toBeNull();
      for (const line of discoverySummary) expect(screen.queryByText(line)).toBeNull();
      expect(within(health).queryByText(/Availability discovery reached its time budget/)).toBeNull();
      expect(within(health).getByText("1 item to review")).toBeTruthy();
    } else {
      // Diagnostics sit in a collapsed section and do not count as review items.
      const diagnostics = within(health).getByText("Provider diagnostics").closest("details")!;
      expect(diagnostics.open).toBe(false);
      for (const line of discoverySummary) expect(within(diagnostics).getByText(line)).toBeTruthy();
      expect(within(health).getByText("2 items to review · Planning uses partial provider inputs")).toBeTruthy();
    }
    expect(within(health).getByText(/Enter your goalie starts so far this week/)).toBeTruthy();
    expect(within(health).queryByText(/Verify goalie minimum progress/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Played so far"), { target: { value: "1" } });
    expect(screen.queryByText(/Enter your goalie starts so far this week/)).toBeNull();
    // Yahoo reports no league time zone; planning uses the browser's zone without asking (TJ 2026-12-19).
    expect(screen.queryByText(/Yahoo doesn't share your league's time zone/)).toBeNull();
    expect(screen.queryByLabelText("This is my league's time zone")).toBeNull();
    // With every check answered, production drops the box; development keeps the unanswerable provider note.
    if (build === "production") expect(screen.queryByText("League checks")).toBeNull();
    else expect(within(health).getByText("1 item to review · Planning uses partial provider inputs")).toBeTruthy();
    expect(fetch.mock.calls).toHaveLength(requestsBeforeOpening);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/provider"))).toHaveLength(1);
    expect(fetch.mock.calls.some(([, init]: any[]) => init?.method === "PUT")).toBe(false);
  });
  // TJ 2026-12-08: the warnings a connected fan saw (an unmatched roster player, an unset goalie minimum, Yahoo vs entered
  // add limits) read in plain words, show in production, and each says or offers the fix.
  it.each(["test", "production"] as const)("explains an unmatched roster player, the goalie minimum and an entered setting Yahoo overrides (%s build)", async build => {
    if (build === "production") vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
    authState.user = { id: "warnings-manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", timeZone: "UTC" };
    const owned = { ...player, id: "owned", name: "Owned Player", eligibilityVerified: true, availability: "rostered" as const };
    workspace.roster = [{ playerId: owned.id, position: "bench" }]; workspace.manualPlayers = [owned];
    const yahooWeek = { id: "yahoo-week-2", start: "2026-10-12T00:00:00Z", end: "2026-10-19T00:00:00Z", remaining: 3, source: "provider" as const };
    workspace.managerRuleOverrides = { periods: [{ ...yahooWeek, id: "week", remaining: 4, source: "manager" as const }], rosterSlots: { BN: 9 } };
    const rules = { ...workspace.rules, periods: [yahooWeek], goalieMinimum: { ...workspace.rules.goalieMinimum, required: 2, counts: "unknown" as const, penalty: "unknown" as const } };
    const snapshot: PlanningSnapshot = { id: "warnings-provider", context: workspace.context, players: [owned], roster: workspace.roster, rules,
      lockedAssignments: [], games: [], forecasts: [], realized: {}, opponent: null, evidence: {} };
    writeWorkspace(window.localStorage, workspace, [], authState.user?.id ?? null);
    const reply = (body: unknown) => ({ ok: true, json: async () => body });
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(reply(url.includes("/data?") ? { success: true, data: { ...data, players: [owned] } }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } }
        : url.endsWith("/provider") ? { success: true, snapshot, capabilities: { roster: false, availability: true, rules: true, acquisitions: true,
          limitations: ["Roster player Vladimir Tarasenko has no unique canonical identity; review required."] } } : { data: null }))));
    let evaluated: PlanningSnapshot | null = null;
    planningState.evaluate = (next, intent) => { evaluated = next; return planRoster(next, intent); };
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(evaluated?.id).toMatch(/^warnings-provider/));
    openSetting("Answers and checks"); const health = document.getElementById("rso-league-checks")!;
    expect(within(health).getByText("Vladimir Tarasenko isn't in our player list yet, so plans count no games for him.")).toBeTruthy();
    expect(screen.queryByText(/canonical identity/)).toBeNull();
    const goalieItem = "Set how your goalie minimum counts, and what missing it costs.";
    expect(within(health).getByText(goalieItem)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("What counts"), { target: { value: "starts" } });
    fireEvent.change(screen.getByLabelText("If you miss it"), { target: { value: "none" } });
    expect(within(health).queryByText(goalieItem)).toBeNull();
    // Ticket 2c: the week's add limits Yahoo now reports replace the stale entry by themselves, said once.
    expect(nextSteps().getByText("Yahoo now reports your weekly add limits, so your earlier entry was removed.")).toBeTruthy();
    expect(screen.queryByText(/weekly add limits differ/)).toBeNull();
    // A standing league setting that differs stays for review; one click clears the entry and the notice.
    const notice = screen.getByText("Yahoo's BN slots differ from what you entered, so planning uses Yahoo's.", { exact: false });
    expect(notice.textContent).not.toMatch(/manager input|provider setting/);
    fireEvent.click(within(notice).getByRole("button", { name: "Clear what I entered" }));
    expect(screen.queryByText(/BN slots differ/)).toBeNull();
  });
  it.each(["manager override", "saved answer"])("keeps complete Yahoo inputs and clears rule notes with a %s", async answer => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
    authState.user = { id: "rule-note-manager" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", timeZone: "UTC" };
    workspace.managerRuleOverrides = { timeZone: "UTC" };
    workspace.rules = { ...workspace.rules, acquisitionTiming: "same_day", goalieMinimum: { ...workspace.rules.goalieMinimum, required: 0 } };
    const owned = { ...player, id: "owned", name: "Owned Player", eligibilityVerified: true, availability: "rostered" as const };
    workspace.roster = [{ playerId: owned.id, position: "bench" }]; workspace.manualPlayers = [owned];
    const complete: PlanningSnapshot = { id: "complete-provider", context: workspace.context, players: [owned], roster: workspace.roster,
      rules: workspace.rules, lockedAssignments: [], games: [], forecasts: [], realized: {}, opponent: null, evidence: {
        [INFERRED_ACQUISITION_TIMING_KEY]: { source: INFERRED_ACQUISITION_TIMING_SOURCE, asOf: null, seasonId: workspace.context.seasonId, completeness: "partial", limitations: [] },
      } };
    const timingNote = "Add timing is inferred from Yahoo's weekly deadline (same-day); change it in League rules if your league differs.";
    const rulesNote = "Yahoo does not report these league rules; confirm them in League rules: whether the add timing inferred from Yahoo's weekly deadline is right; the exact weekly add reset time (league-local midnight is assumed).";
    writeWorkspace(window.localStorage, workspace, [], authState.user?.id ?? null);
    const reply = (body: unknown) => ({ ok: true, json: async () => body });
    const fetch = vi.fn((url: string) => Promise.resolve(reply(url.includes("/data?") ? { success: true, data: { ...data, players: [owned] } }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } }
        : url.endsWith("/provider") ? { success: true, snapshot: complete, capabilities: { roster: true, availability: true,
          rules: false, acquisitions: false, limitations: [timingNote, rulesNote], diagnostics: ["Yahoo availability read: complete."] } } : { data: null })));
    vi.stubGlobal("fetch", fetch);
    let evaluated: PlanningSnapshot | null = null;
    planningState.evaluate = (snapshot, intent) => { evaluated = snapshot; return planRoster(snapshot, intent); };
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(evaluated?.id).toBe(complete.id));
    openSetting("Answers and checks"); const health = document.getElementById("rso-league-checks")!;
    // Unconfirmed league rules are review items, not missing provider inputs.
    expect(within(health).getByText("2 items to review · Provider inputs complete")).toBeTruthy();
    fireEvent.click(within(within(health).getByText(rulesNote).closest("li")!).getByRole("button", { name: "Confirm" }));
    expect(within(health).queryByText(rulesNote)).toBeNull();
    expect(within(health).getByText("1 item to review · Provider inputs complete")).toBeTruthy();
    // A manager value or a specific saved answer resolves the same timing question.
    if (answer === "manager override") fireEvent.change(screen.getByLabelText("When adds take effect"), { target: { value: "next_day" } });
    else fireEvent.click(nextSteps().getByRole("button", { name: "Confirm same-day adds" }));
    expect(within(health).queryByText(timingNote)).toBeNull();
    expect(within(health).getByText("No items to review · Provider inputs complete")).toBeTruthy();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/provider"))).toHaveLength(1);
  });
  it("loads the shared player pool while a newly selected Yahoo team has no roster", async () => {
    authState.user = { id: "pending-yahoo-roster" };
    const workspace = defaultWorkspace();
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "pending-team" };
    writeWorkspace(localStorage, workspace, [], authState.user.id);
    const fetch = vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: false, capabilities: [] } } : { data: null } }));
    vi.stubGlobal("fetch", fetch);
    render(<RosterScheduleOptimizer />);
    await screen.findByRole("article", { name: `${player.name} compared acquisition` });
    expect(fetch.mock.calls.filter(([url]) => url.includes("/data?"))).toHaveLength(1);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/provider"))).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(activeKey())!).roster).toEqual([]);
  });
  it.each([1, 241])("requests stored positions for a %i-candidate catalogue and retained roster without promoting availability", async count => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
    authState.user = { id: "candidate-cache-manager" };
    const workspace = defaultWorkspace(); workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", timeZone: "UTC" };
    const owned = { ...player, id: "18157", nhlId: 8473512, nhlTeamId: 9, rosterRevision: "owned-membership", teamAbbreviation: "OTT", eligibilityVerified: false };
    const candidate = { ...owned, id: "19711", nhlId: 8480001, name: "Stored candidate", rosterRevision: "candidate-membership" };
    const candidates = [candidate, ...Array.from({ length: count - 1 }, (_, index) => ({ ...candidate, id: String(30000 + index), nhlId: 8500000 + index }))];
    workspace.roster = [{ playerId: owned.id, position: "bench" }]; workspace.manualPlayers = [owned];
    writeWorkspace(window.localStorage, workspace, [], authState.user?.id ?? null);
    const reply = (body: unknown) => ({ ok: true, json: async () => body });
    const fetch = vi.fn((url: string) => {
      if (url.endsWith("/provider")) return new Promise(() => {});
      if (url.includes("/eligibility?")) {
        const ids = new URL(url, "http://fixture.invalid").searchParams.get("playerIds")!.split(",");
        return Promise.resolve(reply({ success: true, receipt: { seasonId: 20262027, source: "yahoo_players", scope: "Yahoo default positions",
          status: "ready", expiresAt: "2026-10-14T08:40:00.000Z", limitations: [], players: ids.map(id => ({ playerId: id,
            nhlId: id === owned.id ? owned.nhlId : candidate.nhlId, providerId: `477.p.${id}`, positions: ["C", "LW"],
            playerClass: "skater", asOf: "2026-10-13T08:41:00.000Z" })) } }));
      }
      return Promise.resolve(reply(url.includes("/data?") ? { success: true, data: { ...data, players: [...candidates, owned] } }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync"] } } : { data: null }));
    });
    vi.stubGlobal("fetch", fetch);
    let evaluated: PlanningSnapshot | null = null;
    planningState.evaluate = (snapshot, intent) => { evaluated = snapshot; return planRoster(snapshot, intent); };
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(evaluated?.players.find(row => row.id === candidate.id)?.eligibilityVerified).toBe(true));
    expect(fetch.mock.calls.some(([url]) => url.includes("/eligibility?") && url.includes(candidate.id))).toBe(true);
    const requested = fetch.mock.calls.filter(([url]) => url.includes("/eligibility?")).flatMap(([url]) =>
      new URL(url, "http://fixture.invalid").searchParams.get("playerIds")!.split(","));
    expect(requested).toHaveLength(Math.min(count + 1, 240)); expect(requested).toContain(owned.id);
    if (count > 240) {
      expect(requested).not.toContain(candidates[count - 1].id);
      expect(evaluated!.players.find(row => row.id === candidates[count - 1].id)?.eligibilityVerified).toBe(false);
      expect(screen.queryByText(/2 remain unchecked/)).toBeNull();
    }
    expect(evaluated!.players.find(row => row.id === candidate.id)).toMatchObject({ eligiblePositions: ["C", "LW"], availability: "unknown", canDrop: null });
    expect(evaluated!.rules.acquisitionTiming).toBe("unknown");
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).manualPlayers).toEqual(workspace.manualPlayers);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/provider"))).toHaveLength(1);
  });
  it("recomputes provisional assignments from a fresh database receipt before Yahoo returns, then uses live league positions", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
    authState.user = { id: "cache-fixture-manager" };
    const workspace = defaultWorkspace(); workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", timeZone: "UTC", startDate: "2026-10-13", endDate: "2026-10-13" };
    const cachedPlayer = { ...player, id: "8157", nhlId: 8473512, nhlTeamId: 9, rosterRevision: "current-membership", teamAbbreviation: "OTT", eligibilityVerified: false };
    workspace.roster = [{ playerId: cachedPlayer.id, position: "bench" }]; workspace.manualPlayers = [cachedPlayer]; workspace.rules.rosterSlots = { C: 1, LW: 1, RW: 1, BN: 1 };
    const schedule = { source: "Fixture schedule", asOf: workspace.context.asOf, seasonId: 20262027, completeness: "complete" as const, limitations: [] };
    const inputs: PlanningData = { players: [cachedPlayer], games: [{ id: "game", date: workspace.context.startDate, startsAt: "2026-10-13T20:00:00Z", status: "scheduled", teamAbbreviation: "OTT", opponent: "STL", home: true }], forecasts: [], evidence: { schedule } };
    writeWorkspace(window.localStorage, workspace, [], authState.user?.id ?? null);
    let releaseCache!: (body: unknown) => void, releaseProvider!: (body: unknown) => void;
    let savedSnapshot: PlanningSnapshot | undefined;
    const response = (body: unknown) => ({ ok: true, json: async () => body });
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        savedSnapshot = JSON.parse(String(init.body)).snapshot;
        return Promise.resolve(response({ data: null }));
      }
      return url.endsWith("/provider") ? new Promise(resolve => { releaseProvider = resolve; })
      : url.includes("/eligibility?") ? new Promise(resolve => { releaseCache = resolve; })
        : Promise.resolve(response(url.includes("/data?") ? { success: true, data: inputs }
          : url.endsWith("/access") ? { data: { eligible: true, capabilities: ["rso_sync", "rso_account_save"] } } : { data: null }));
    });
    vi.stubGlobal("fetch", fetch);
    let evaluated: PlanningSnapshot | null = null;
    planningState.evaluate = (snapshot, intent) => { evaluated = snapshot; return planRoster(snapshot, intent); };
    render(<RosterScheduleOptimizer />);
    // The stored-eligibility read waits on the /data generation, so it can be issued after the provider request.
    await waitFor(() => { expect(releaseProvider).toBeTypeOf("function"); expect(releaseCache).toBeTypeOf("function"); });
    expect(screen.queryByText(/Reading stored Yahoo positions/)).toBeNull();
    await act(async () => releaseCache(response({ success: true, receipt: { seasonId: 20262027, source: "yahoo_players", scope: "Yahoo default positions", status: "ready", expiresAt: "2026-10-14T08:40:00.000Z", players: [{ playerId: "8157", nhlId: 8473512, providerId: "477.p.4002", positions: ["C", "LW", "RW"], playerClass: "skater", asOf: "2026-10-13T08:40:16.374Z" }], limitations: ["Current league roster, rules and locks are still unverified."] } })));
    await waitFor(() => expect(evaluated!.players[0].eligibilityVerified).toBe(true));
    expect(evaluated!.players[0].eligiblePositions).toEqual(["C", "LW", "RW"]);
    expect(evaluated!.evidence.roster?.completeness).toBe("partial");
    expect(evaluated!.players[0].availability).toBe("unknown"); expect(evaluated!.rules.acquisitionTiming).toBe("unknown");
    expect(screen.queryByText(/Yahoo default positions: 1\/1/)).toBeNull();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/provider"))).toHaveLength(1);
    expect(JSON.parse(window.localStorage.getItem(activeKey())!).manualPlayers[0].eligibilityVerified).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Save to account" }));
    await waitFor(() => expect(savedSnapshot?.players.find(row => row.id === cachedPlayer.id)).toMatchObject({
      eligiblePositions: cachedPlayer.eligiblePositions, eligibilityVerified: false,
    }));
    expect(savedSnapshot!.games).toEqual(inputs.games);
    const live = { ...evaluated!, id: "yahoo:live", players: [{ ...cachedPlayer, eligiblePositions: ["C"], eligibilityVerified: true, availability: "rostered" as const }], roster: workspace.roster };
    await act(async () => releaseProvider(response({ success: true, snapshot: live, capabilities: { roster: true, availability: true, limitations: [] } })));
    await waitFor(() => expect(evaluated!.id).toBe("yahoo:live"));
    expect(evaluated!.players[0].eligiblePositions).toEqual(["C"]);
    expect(screen.queryByText(/Yahoo default positions:/)).toBeNull();
  });
});

// Account-saved league settings (TJ 2026-12-06), scratch-copy check of the wiring.
describe("league settings saved to the account", () => {
  const yahooFresh = () => { const workspace = defaultWorkspace(); workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team" }; return workspace; };
  const goalie = () => (screen.getByRole("combobox", { name: "Plan for the minimum", hidden: true }) as HTMLSelectElement).value;
  const starts = () => (screen.getByRole("combobox", { name: "Goalie starts", hidden: true }) as HTMLSelectElement).value;

  it("fills an untouched plan's goalie setup from the league record on a real page", async () => {
    authState.user = { id: "manager" };
    const workspace = yahooFresh();
    window.localStorage.setItem(activeKey(), JSON.stringify(workspace));
    writeLeagueConfirmations(window.localStorage, leagueConfirmationsKey("manager", workspace.context), { version: 1, confirmedRuleNotes: [],
      setup: { goalieCoverage: "cover", goalieWindow: "late", goalieSplit: "mon_wed" } });
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
      : url.endsWith("/access") ? { data: { eligible: true, capabilities: [] } } : { data: null } })));
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(goalie()).toBe("cover"));
    expect(starts()).toBe("late");
  });

  it("reads the account record for a signed-in session and saves a setup change to it, with no paid capability", async () => {
    authState.user = { id: "manager" };
    const client = (await import("lib/supabase/client")).default as any;
    vi.spyOn(client.auth, "getSession").mockResolvedValue({ data: { session: { access_token: "token-manager", user: { id: "manager" } } } });
    window.localStorage.setItem(activeKey(), JSON.stringify(yahooFresh()));
    const server = { settings: { version: 1, confirmedRuleNotes: [], setup: { goalieCoverage: "cover", goalieWindow: "early", goalieSplit: "mon_thu" } }, version: 4 };
    const requests = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/league-settings")) {
        if (init?.method === "PUT") { const body = JSON.parse(String(init.body)); server.settings = body.settings; server.version += 1; }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ data: { settings: server.settings, version: server.version } }) });
      }
      return Promise.resolve({ ok: true, json: async () => url.includes("/data?") ? { success: true, data }
        : url.endsWith("/access") ? { data: { eligible: true, capabilities: [] } } : { data: null } });
    });
    vi.stubGlobal("fetch", requests);
    render(<RosterScheduleOptimizer />);
    await waitFor(() => expect(goalie()).toBe("cover"));
    openSetupTab("League & Scoring"); fireEvent.change(screen.getByRole("combobox", { name: "Goalie starts" }), { target: { value: "late" } });
    await waitFor(() => expect(server.settings.setup.goalieWindow).toBe("late"), { timeout: 4000 });
    const puts = requests.mock.calls.filter(([url, init]) => String(url).includes("/league-settings") && init?.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(JSON.parse(String(puts[0][1]!.body)).expectedVersion).toBe(4);
    // The paid account-save route is never written.
    expect(requests.mock.calls.some(([url, init]) => String(url).includes("/workspace") && init?.method === "PUT")).toBe(false);
  });
});
