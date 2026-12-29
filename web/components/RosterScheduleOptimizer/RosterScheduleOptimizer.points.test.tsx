import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import type { PlanningData, PlanningPlayer, StatLine } from "lib/rosterScheduleOptimizer/planningTypes";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import RosterScheduleOptimizer, { opponentNeedNote } from "./RosterScheduleOptimizer";

vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: null, teams: [] }) }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({
  ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }),
}));

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

const DAY_BEFORE = "2026-10-22T12:00:00.000Z", GAME_DAY = "2026-10-23T12:00:00.000Z";
let now = DAY_BEFORE;
beforeEach(() => { now = DAY_BEFORE; });
type Scenario = { weights?: Record<string, number>; goalie?: boolean; stats: StatLine; conditional?: StatLine; probability?: number | null; native?: boolean; reserve?: boolean; benchStats?: StatLine; /** More rostered centers, each with a slot; null has no projection. */ others?: Array<StatLine | null>; freeAgents?: boolean; pickup?: "open spot" | "full roster"; ownership?: number; ownershipEvidence?: PlanningPlayer["ownershipEvidence"] };
async function mount(scenario: Scenario) {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(now)); vi.stubGlobal("Worker", undefined);
  const workspace = defaultWorkspace(new Date(now));
  const revision = scenario.native ? "unreviewed-native:fixture" : "forge-daily-bridge-v1:display-fixture";
  const player: PlanningPlayer = { id: "7", nhlId: 77, nhlTeamId: 1, rosterRevision: "roster-a", name: "Synthetic player",
    teamAbbreviation: "MIN", eligiblePositions: [scenario.goalie ? "G" : "C"], playerClass: scenario.goalie ? "goalie" : "skater",
    eligibilityVerified: true, availability: "rostered", ownership: scenario.ownership ?? null, ownershipEvidence: scenario.ownershipEvidence,
    canDrop: true, holdValue: null, reserveEligibility: [] };
  const game = { id: "30", date: "2026-10-23", startsAt: "2026-10-23T20:00:00Z", teamAbbreviation: "MIN",
    opponent: "TOR", home: true, status: "scheduled" as const, scheduleRevision: "schedule-a" };
  const data: PlanningData = { players: [player], games: [game], forecasts: [], baselineSources: [], participationSources: [],
    evidence: { schedule: { source: "synthetic complete schedule", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] },
      forecasts: { source: "synthetic forecast", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] } },
    forecastManifest: { version: "planning-forecasts-v1", id: "display-read", seasonId: 20262027, asOf: now,
      scheduleRevision: "schedule-a", rosterRevision: "roster-a", issuedRevisionIds: [revision], baselineChecksum: null,
      requiredOpportunities: 1, forecastedOpportunities: 1, exclusionCounts: {},
      rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: scenario.native ? [] : [revision] } } };
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Synthetic display fixture"],
    runs: [[revision, revision, scenario.native ? "unreviewed-native" : "forge-daily-bridge-v1:fixture", now, now]],
    rows: [["7", "30", 0, "2026-10-24T00:00:00Z", scenario.stats, scenario.probability ?? null, false, scenario.conditional ?? null, ...(scenario.reserve ? ["skater:no_lineup_evidence"] : [])]] };
  workspace.context = { provider: "manual", seasonId: 20262027, leagueId: "fixture-league", teamId: "fixture-team",
    startDate: game.date, endDate: game.date, timeZone: "UTC", asOf: now };
  workspace.roster = [{ playerId: player.id, position: "active" }]; workspace.manualPlayers = [player];
  workspace.rules = { ...workspace.rules, lineupMode: "daily", rosterSlots: scenario.goalie ? { G: 1 } : { C: 1 },
    acquisitionTiming: "same_day", acquisitionCost: 1,
    periods: [{ id: "p", start: now, end: "2026-10-25T00:00:00Z", remaining: 2, source: "manager" }],
    scoring: { mode: "points", weights: scenario.weights ?? (scenario.goalie ? { SAVES_GOALIE: 0.2 } : { GOALS: 3, ASSISTS: 2 }), categories: [] } };
  workspace.lockedAssignments = [{ date: game.date, playerId: player.id, slotId: scenario.goalie ? "G#1" : "C#1", source: "manager" }];
  if (scenario.benchStats) {
    const bench = { ...player, id: "8", nhlId: 88, name: "Benched player" };
    data.players.push(bench);
    wire.rows.push([bench.id, game.id, 0, "2026-10-24T00:00:00Z", scenario.benchStats, null, false, null]);
    data.forecastManifest!.requiredOpportunities = data.forecastManifest!.forecastedOpportunities = 2;
    workspace.manualPlayers.push(bench);
    workspace.roster.push({ playerId: bench.id, position: "bench" });
    workspace.rules.rosterSlots.BN = 1;
  }
  if (scenario.others) {
    for (const [index, stats] of scenario.others.entries()) {
      const other = { ...player, id: String(50 + index), nhlId: 500 + index, name: `Other center ${index}` };
      data.players.push(other); workspace.manualPlayers.push(other); workspace.roster.push({ playerId: other.id, position: "active" });
      if (stats) wire.rows.push([other.id, game.id, 0, "2026-10-24T00:00:00Z", stats, null, false, null]);
    }
    workspace.rules.rosterSlots.C = data.players.length; workspace.lockedAssignments = [];
    data.forecastManifest!.requiredOpportunities = data.players.length; data.forecastManifest!.forecastedOpportunities = wire.rows.length;
  }
  if (scenario.freeAgents) {
    for (let i = 0; i < 25; i++) {
      const candidate = { ...player, id: String(100 + i), nhlId: 1000 + i, name: `Free agent ${i}`,
        availability: "free_agent" as const, eligibilityVerified: false };
      data.players.push(candidate);
      wire.rows.push([candidate.id, game.id, 0, "2026-10-24T00:00:00Z", { GOALS: i, ASSISTS: 0 }, null, false, null]);
    }
    data.forecastManifest!.requiredOpportunities = data.forecastManifest!.forecastedOpportunities = wire.rows.length;
  }
  if (scenario.pickup) {
    const pickup = { ...player, id: "9", nhlId: 99, name: "Useful pickup", availability: "free_agent" as const, ownership: 5 };
    data.players.push(pickup);
    wire.rows.push([pickup.id, game.id, 0, "2026-10-24T00:00:00Z", { GOALS: 4, ASSISTS: 0 }, null, false, null]);
    data.forecastManifest!.requiredOpportunities = data.forecastManifest!.forecastedOpportunities = wire.rows.length;
    if (scenario.pickup === "open spot") workspace.rules.rosterSlots.C = 2;
    workspace.lockedAssignments = [];
  }
  writeWorkspace(localStorage, workspace);
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/access")) return { ok: true, json: async () => ({ data: { eligible: false, capabilities: [] } }) } as Response;
    if (url.includes("/workspace?")) return { ok: true, json: async () => ({ data: null }) } as Response;
    if (!url.startsWith("/api/v1/roster-schedule-optimizer/data?")) throw new Error(`Unexpected offline fixture path: ${url}`);
    return { ok: true, json: async () => ({ success: true, data: structuredClone(data), bridgeForecasts: structuredClone(wire),
      read: { nonce: (init?.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now } }) } as Response;
  });
  vi.stubGlobal("fetch", fetcher);
  render(<RosterScheduleOptimizer />);
  fireEvent.click(screen.getByRole("button", { name: "By position" }));
  const cell = await screen.findByRole("button", { name: `Synthetic player, ${scenario.goalie ? "G" : "C"}, ${game.date}` });
  await waitFor(() => expect(within(cell).getByLabelText(/Expected fantasy points:|Fantasy points if dressed:/)).toBeTruthy());
  return { cell: within(cell), fetcher };
}

/** Opens a Planner Setup tab (layout brief, TJ 2026-12-19): below desktop widths the band header opens first. Lookup only. */
function openSetupTab(name: string) {
  const header = screen.queryByRole("button", { name: /^Planner setup/ });
  if (header?.getAttribute("aria-expanded") === "false") fireEvent.click(header);
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(`^${name}`) }));
}
describe("RSO live grid points callback", () => {
  it("shows individual projections across the entire free-agent pool before comparing or selecting anyone", async () => {
    const { fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 0 }, freeAgents: true });
    const browser = screen.getByRole("region", { name: "Candidate browser" });
    fireEvent.click(within(browser).getByRole("button", { name: /By projected points/ }));
    const top = await within(browser).findByRole("article", { name: "Free agent 24 compared acquisition" });
    expect(within(top).getByLabelText("Projected fantasy points for the range").textContent).toContain("72.0");
    expect(within(top).getByLabelText("Expected fantasy points: 72.0")).toBeTruthy();
    openSetupTab("Filters"); fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "Free agent 0" } });
    const last = within(browser).getByRole("article", { name: "Free agent 0 compared acquisition" });
    expect(within(last).getByLabelText("Expected fantasy points: 0.0")).toBeTruthy();
    expect(fetcher.mock.calls.filter(([url]) => url.includes("/data?"))).toHaveLength(1);
  });
  it.each([
    ["a player priced at 0 beside one with no projection", { GOALS: 0, ASSISTS: 0 }, [null], undefined, "0", "Partial: 1 player has no projection", "0 pts partial"],
    ["a plus and a minus that cancel beside one with no projection", { GOALS: 1, ASSISTS: 0 }, [{ GOALS: 0, ASSISTS: 1 }, null], { GOALS: 1, ASSISTS: -1 }, null, null, "0 pts partial"],
    ["a player priced above 0 beside one with no projection", { GOALS: 1, ASSISTS: 0 }, [null], undefined, "3", "Partial: 1 player has no projection", "3 pts partial"],
    ["everyone priced at 0", { GOALS: 0, ASSISTS: 0 }, [{ GOALS: 0, ASSISTS: 0 }], undefined, "0", "Active games only", "0 pts"],
    ["nobody priced", { GOALS: null, ASSISTS: null }, [null], undefined, "—", "No projection for 2 players", "— pts"],
  ] as Array<[string, StatLine, Array<StatLine | null>, Record<string, number> | undefined, string | null, string | null, string]>)("totals %s: a dash only when nobody is priced (TJ #520)", async (_, stats, others, weights, value, detail, mostStarts) => {
    await mount({ stats, others, weights });
    const compare = await screen.findByLabelText("Lineup comparison");
    await waitFor(() => expect(compare.querySelector("p b")!.textContent).toMatch(new RegExp(`· ${mostStarts}$`)));
    const metric = screen.getAllByText("Projected points")[0].closest("article")!;
    if (value !== null) expect([metric.querySelector("strong")!.textContent, metric.textContent]).toEqual([value, `Projected points${value}${detail}`]);
  });
  it("shows an admitted reserve projection after an injury clears, with participation still unknown", async () => {
    const { cell } = await mount({ stats: { GOALS: null, ASSISTS: null }, conditional: { GOALS: 1, ASSISTS: 2 },
      weights: { GOALS: 3, ASSISTS: 2 }, reserve: true });
    expect(cell.getByLabelText("Fantasy points if dressed: 7.0")).toBeTruthy();
    expect(cell.queryByLabelText("Expected fantasy points: 7.0")).toBeNull();
  });

  it("withholds a reserve estimate outside the admitted bridge", async () => {
    const { cell } = await mount({ stats: { GOALS: null }, conditional: { GOALS: 1 }, weights: { GOALS: 3 }, reserve: true, native: true });
    expect(cell.queryByLabelText(/Fantasy points if dressed/)).toBeNull();
  });

  it.each(["WINS_GOALIE", "LOSSES_GOALIE", "GOALS_AGAINST_GOALIE", "SHOTS_AGAINST_GOALIE", "SAVES_GOALIE", "SHUTOUTS_GOALIE", "GAMES_STARTED"])(
    "does not require goalie-only weighted %s to complete a skater game", async key => {
      const { cell } = await mount({ stats: { GOALS: 1, ASSISTS: 2 }, weights: { GOALS: 3, ASSISTS: 2, [key]: -2 } });
      expect(cell.getByLabelText("Expected fantasy points: 7.0")).toBeTruthy();
    });

  it("renders complete FP from the current admitted read", async () => {
    const { cell, fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 2 } });
    expect(cell.getByLabelText("Expected fantasy points: 7.0")).toBeTruthy();
    expect(fetcher.mock.calls.filter(([url]) => url.includes("/data?"))).toHaveLength(1);
  });

  it("displays an admitted bench game's own points alongside the selected starter", async () => {
    const { cell, fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 2 }, benchStats: { GOALS: 2, ASSISTS: 2 } });
    expect(cell.getByLabelText("Expected fantasy points: 7.0")).toBeTruthy();
    const bench = screen.getByRole("button", { name: "Benched player, bench, has a game, 2026-10-23" });
    expect(within(bench).getByLabelText("Expected fantasy points: 10.0")).toBeTruthy();
    expect(fetcher.mock.calls.filter(([url]) => url.includes("/data?"))).toHaveLength(1);
  });

  // The line is "Selected drop" for the manager's own ticked pick and "Suggested drop" for RSO's own suggestion (TJ #258).
  const dropLine = () => screen.getByText(/^(Selected|Suggested) drop$/).closest("p")!;

  it("keeps priced games visible when a Drop box is ticked and cleared, with no further projection read", async () => {
    const { cell, fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 2 }, ownership: 10, benchStats: { GOALS: 0, ASSISTS: 0 }, weights: { GOALS: 3, ASSISTS: 2 } });
    const drop = screen.getByRole("checkbox", { name: "Drop Synthetic player" });
    expect(dropLine().textContent).toMatch(/^Suggested drop\s*Benched player/);
    for (const checked of [true, false]) {
      fireEvent.click(drop);
      expect((drop as HTMLInputElement).checked).toBe(checked);
      expect(cell.getByLabelText("Expected fantasy points: 7.0")).toBeTruthy();
      expect(dropLine().textContent).toMatch(checked ? /^Selected drop\s*Synthetic player/ : /^Suggested drop\s*Benched player/);
      await waitFor(() => expect(screen.queryByText("Updating…")).toBeNull());
    }
    expect(fetcher.mock.calls.filter(([url]) => url.includes("/data?"))).toHaveLength(1);
  });

  it("calls RSO's own pick a suggestion and the manager's ticked pick a selection", async () => {
    await mount({ stats: { GOALS: 1, ASSISTS: 2 }, ownership: 10 });
    expect(dropLine().textContent).toMatch(/^Suggested drop\s*Synthetic player/);
    expect(screen.queryByText("Selected drop")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Drop Synthetic player" }));
    expect(dropLine().textContent).toMatch(/^Selected drop\s*Synthetic player/);
    expect(screen.queryByText("Suggested drop")).toBeNull();
  });

  it("suggests no drop beside a plan that fills an open spot and drops nobody, but always shows the manager's own pick", async () => {
    const { fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 2 }, ownership: 10, pickup: "open spot" });
    const plan = () => screen.getByRole("region", { name: "Suggested plan" }), roster = screen.getByRole("region", { name: "Roster and setup" });
    const metric = () => within(screen.getAllByRole("region", { name: "Plan summary" })[0]).getByText("LVRP").closest("article")!;
    fireEvent.click(screen.getAllByRole("button", { name: "Plan" })[0]);
    await waitFor(() => expect(plan().textContent).toContain("open roster spot, nobody dropped"));
    expect(screen.queryByText(/^(Selected|Suggested) drop$/)).toBeNull();
    expect(within(roster).queryByText("DROP")).toBeNull();
    expect(metric().textContent).toContain("None needed");
    fireEvent.click(screen.getByRole("checkbox", { name: "Drop Synthetic player" }));
    await waitFor(() => expect(dropLine().textContent).toMatch(/^Selected drop\s*Synthetic player/));
    expect(within(roster).getByText("DROP")).toBeTruthy();
    expect(metric().textContent).toContain("Synthetic player");
    fireEvent.click(screen.getByRole("checkbox", { name: "Drop Synthetic player" }));
    await waitFor(() => expect(metric().textContent).toContain("None needed"));
    expect(fetcher.mock.calls.filter(([url]) => url.includes("/data?"))).toHaveLength(1);
  });

  it("still names its drop when the suggested plan needs one", async () => {
    await mount({ stats: { GOALS: 1, ASSISTS: 2 }, ownership: 10, pickup: "full roster" });
    fireEvent.click(screen.getAllByRole("button", { name: "Plan" })[0]);
    await waitFor(() => expect(screen.getByRole("region", { name: "Suggested plan" }).textContent).toContain("DROP Synthetic player"));
    expect(dropLine().textContent).toMatch(/^Suggested drop\s*Synthetic player/);
    expect(screen.queryByText("None needed")).toBeNull();
  });

  it.each([
    { ownership: 50, expected: "50% rostered on Yahoo" },
    { ownership: 87.5, expected: "87.5% rostered on Yahoo" },
    { ownership: 49.9, expected: null },
    { ownershipEvidence: { provider: "yahoo", value: 95, observedOn: "2026-10-01", status: "stale" } as const, expected: null },
  ])("shows current high Yahoo ownership beside a selected drop the manager ticked", async ({ expected, ...ownership }) => {
    // RSO's own picks stop below the high-ownership cutoff (TJ 2026-12-15), so a high or unknown share only reaches the line through a ticked Drop box.
    await mount({ stats: { GOALS: 1, ASSISTS: 2 }, ...ownership });
    fireEvent.click(screen.getByRole("checkbox", { name: "Drop Synthetic player" }));
    const drop = within(dropLine());
    expect(drop.getByText("Selected drop")).toBeTruthy();
    expect(drop.getByText("Synthetic player")).toBeTruthy();
    expect(drop.queryByText(/rostered on Yahoo/)?.textContent ?? null).toBe(expected);
  });

  it("renders unknown FP, and says which stat is missing, instead of the known subtotal", async () => {
    const { cell } = await mount({ stats: { GOALS: 1 } });
    expect(cell.getByLabelText("Expected fantasy points: unknown. We don't project assists, which your league scores.").textContent).toBe("—");
    expect(cell.queryByText("3.0")).toBeNull();
  });

  it("renders goalie expected and if-starts FP with distinct semantics", async () => {
    const { cell } = await mount({ goalie: true, stats: { SAVES_GOALIE: 11.55 }, conditional: { SAVES_GOALIE: 21 }, probability: 0.55 });
    expect(cell.getByLabelText("Expected fantasy points: 2.3").textContent).toBe("2.3 exp");
    expect(cell.getByLabelText("Fantasy points if starts: 4.2").textContent).toBe("4.2 if GS");
  });

  it.each([0, null])("does not invent an if-starts estimate at start probability %s", async probability => {
    const { cell } = await mount({ goalie: true, stats: { SAVES_GOALIE: 0 }, probability });
    expect(cell.getByLabelText("Fantasy points if starts: unavailable").textContent).toBe("— if GS");
    expect(cell.queryByText(/NaN|Infinity/)).toBeNull();
  });

  it("does not admit numeric native forecasts without target review", async () => {
    const { cell } = await mount({ goalie: true, stats: { SAVES_GOALIE: 11.55 }, conditional: { SAVES_GOALIE: 21 }, probability: 0.55, native: true });
    expect(cell.getByLabelText("Expected fantasy points: unknown. No projection for this game.").textContent).toMatch(/^—/);
    expect(cell.getByLabelText("Fantasy points if starts: unavailable")).toBeTruthy();
    expect(cell.queryByText("2.3 exp")).toBeNull();
    expect(cell.queryByText("4.2 if GS")).toBeNull();
  });
});

describe("RSO Best Fit player details", () => {
  // The live workspace record (per-context copies and undo history are kept under longer keys).
  const savedIntent = () => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!).intent;
  async function openDetails() {
    await mount({ stats: { GOALS: 1, ASSISTS: 0 }, freeAgents: true });
    const browser = screen.getByRole("region", { name: "Candidate browser" });
    const card = await within(browser).findByRole("article", { name: "Free agent 24 compared acquisition" });
    const link = within(card).getByRole("button", { name: /^Free agent 24, MIN/ });
    link.focus();
    fireEvent.click(link);
    const panel = await screen.findByRole("region", { name: "Player details for Free agent 24" });
    return { link, panel: within(panel) };
  }

  it("reads as neutral player details, not a warning", async () => {
    const { panel } = await openDetails();
    expect(panel.getByText("Player details")).toBeTruthy();
    expect(panel.getByRole("checkbox", { name: "Exclude from suggestions" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Player details for Free agent 24" }).getAttribute("role")).toBe("region");
  });

  it("closes with the labelled × button and returns focus to the player link", async () => {
    const { link, panel } = await openDetails();
    fireEvent.click(panel.getByRole("button", { name: "Close player details" }));
    expect(screen.queryByRole("region", { name: "Player details for Free agent 24" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(link));
  });

  it("closes on Escape from inside the panel and returns focus", async () => {
    const { link, panel } = await openDetails();
    const exclude = panel.getByRole("checkbox", { name: "Exclude from suggestions" });
    exclude.focus();
    fireEvent.keyDown(exclude, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Player details for Free agent 24" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(link));
  });

  it("reopens with the same click after closing", async () => {
    const { link, panel } = await openDetails();
    fireEvent.click(panel.getByRole("button", { name: "Close player details" }));
    expect(screen.queryByRole("region", { name: "Player details for Free agent 24" })).toBeNull();
    fireEvent.click(link);
    expect(await screen.findByRole("region", { name: "Player details for Free agent 24" })).toBeTruthy();
  });

  it("keeps an exclusion and the plan unchanged after closing", async () => {
    const { link, panel } = await openDetails();
    fireEvent.click(panel.getByRole("checkbox", { name: "Exclude from suggestions" }));
    await waitFor(() => expect(savedIntent().excludedPlayerIds).toContain("124"));
    const before = savedIntent();
    const summary = screen.getByRole("region", { name: "Plan summary" }).textContent;
    fireEvent.click(panel.getByRole("button", { name: "Close player details" }));
    expect(savedIntent()).toEqual(before);
    expect(screen.getByRole("region", { name: "Plan summary" }).textContent).toBe(summary);
    fireEvent.click(link);
    const reopened = within(await screen.findByRole("region", { name: "Player details for Free agent 24" }));
    expect((reopened.getByRole("checkbox", { name: "Exclude from suggestions" }) as HTMLInputElement).checked).toBe(true);
  });

  it("marks a plan left open past a lock out of date, keeps it readable, and recalculates only when asked (TJ #309)", async () => {
    now = GAME_DAY; // Made that morning, so the evening's puck drop ends it before 3:00 a.m. does.
    const { fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 0 }, freeAgents: true });
    const reads = () => fetcher.mock.calls.filter(([url]) => url.includes("/data?")).length;
    const before = reads();
    vi.stubGlobal("CSS", { escape: (value: string) => value }); // jsdom has none; closing the details panel uses it to return focus
    const scenario = JSON.stringify(savedIntent());
    vi.setSystemTime(new Date("2026-10-23T20:05:00.000Z")); // five minutes after puck drop
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    const reload = await screen.findByRole("button", { name: "Recalculate" });
    expect(reload.closest("[role=status]")?.textContent).toMatch(/^Out of date: games or lineups have locked since this plan was made\. Recalculate before using it\./);
    const browser = screen.getByRole("region", { name: "Candidate browser" });
    const link = within(await within(browser).findByRole("article", { name: "Free agent 24 compared acquisition" })).getByRole("button", { name: /^Free agent 24, MIN/ });
    link.focus(); fireEvent.click(link);
    const panel = within(await screen.findByRole("region", { name: "Player details for Free agent 24" }));
    fireEvent.click(panel.getByRole("button", { name: "Close player details" }));
    expect(screen.getByRole("button", { name: "Recalculate" })).toBe(reload);
    // Every way to use the old plan is refused, and nothing was re-read or replaced behind the manager's back.
    const apply = within(browser).getAllByRole("button").filter(button => /swap|use this|select/i.test(button.textContent ?? ""));
    expect(apply.length).toBeGreaterThan(0);
    for (const use of apply) expect((use as HTMLButtonElement).disabled, use.textContent ?? "").toBe(true);
    expect(reads()).toBe(before);
    expect(JSON.stringify(savedIntent()), "the manager's own scenario is untouched").toBe(scenario);
    fireEvent.click(reload);
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it("keeps the manager's chosen move on screen past a lock, offers one way to recalculate, and never replaces the choice (TJ #309)", async () => {
    now = GAME_DAY;
    const { fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 0 }, freeAgents: true });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const browser = screen.getByRole("region", { name: "Candidate browser" });
    fireEvent.click((await within(browser).findAllByRole("button", { name: "Select add" }))[0]);
    await waitFor(() => expect(savedIntent().steps).toHaveLength(1));
    const chosen = savedIntent().steps, name = `Free agent ${Number(chosen[0].playerId) - 100}`;
    const listed = () => screen.queryAllByText(new RegExp(`^ADD ${name}$`)).length;
    await waitFor(() => expect(listed()).toBeGreaterThan(0));
    const reads = () => fetcher.mock.calls.filter(([url]) => url.includes("/data?")).length;
    vi.setSystemTime(new Date("2026-10-23T20:05:00.000Z")); // five minutes after puck drop
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findAllByRole("button", { name: "Recalculate" })).toHaveLength(1);
    expect(listed()).toBeGreaterThan(0);
    expect(savedIntent().steps).toEqual(chosen);
    const before = reads();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(reads()).toBe(before + 1));
    await waitFor(() => expect(savedIntent().steps, "recalculating keeps the choice").toEqual(chosen));
    expect(listed()).toBeGreaterThan(0);
  });

  it("recomputes once by itself at the day turn when the page is in view, and keeps the manager's chosen move (TJ #343)", async () => {
    // Made the day before, so 3:00 a.m. New York ends it. This page's own wait is 5 + 30 seconds.
    vi.spyOn(Math, "random").mockReturnValue(.5);
    const { fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 0 }, freeAgents: true }), browser = screen.getByRole("region", { name: "Candidate browser" });
    fireEvent.click((await within(browser).findAllByRole("button", { name: "Select add" }))[0]);
    await waitFor(() => expect(savedIntent().steps).toHaveLength(1));
    const chosen = savedIntent().steps, name = `Free agent ${Number(chosen[0].playerId) - 100}`, listed = () => screen.queryAllByText(new RegExp(`^ADD ${name}$`)).length;
    await waitFor(() => expect(listed()).toBeGreaterThan(0));
    const reads = () => fetcher.mock.calls.filter(([url]) => url.includes("/data?")).length, before = reads(), view = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    vi.setSystemTime(new Date("2026-10-23T07:00:06.000Z"));
    // Out of view it reads nothing until someone looks.
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(reads()).toBe(before);
    view.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await screen.findByRole("button", { name: "Recalculate" });
    expect(reads(), "waits its own delay after 3:00").toBe(before);
    vi.setSystemTime(new Date("2026-10-23T07:00:36.000Z"));
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(reads()).toBe(before + 1));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Recalculate" })).toBeNull());
    for (let look = 0; look < 3; look++) document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(listed()).toBeGreaterThan(0));
    expect([reads(), savedIntent().steps]).toEqual([before + 1, chosen]);
  });

  it("previews a Best Fit swap in the week without touching the chosen plan, then uses it (TJ #497)", async () => {
    const { fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 0 }, pickup: "open spot" });
    const browser = screen.getByRole("region", { name: "Candidate browser" }), before = JSON.stringify(savedIntent());
    const tabs = within(screen.getByRole("navigation", { name: "Workspace views" })), tab = () => tabs.getAllByRole("button").find(button => button.getAttribute("aria-current"))!.textContent; fireEvent.click(tabs.getByRole("button", { name: "Candidates" }));
    const tryIt = await within(browser).findByRole("button", { name: /^Preview this move: Useful pickup/ }), summary = screen.getByLabelText("Plan summary"), totals = summary.textContent!, lvrp = [...summary.querySelectorAll("article")].find(row => row.textContent!.startsWith("LVRP"))!.textContent!;
    const stored = () => JSON.stringify(Object.entries(localStorage).sort());
    // The page may still be remembering the lineup it shows, preview or not: compare from the moment the storage is quiet.
    for (let last = "", quiet = 0; quiet < 5; last = stored()) { await new Promise(resolve => setTimeout(resolve, 50)); quiet = stored() === last ? quiet + 1 : 0; } const kept = stored(), calls = fetcher.mock.calls.length;
    fireEvent.click(tryIt);
    const trial = await screen.findByRole("region", { name: "Preview" });
    await waitFor(() => expect(trial.textContent).toContain("What changes: +12.0 pts, +1 start, compared with making no moves.")); expect(within(trial).getByRole("status").textContent).toBe("Useful pickup in from Fri, Oct 23, nobody out. The other days are worked out again. Your plan hasn't changed.");
    expect(within(screen.getByRole("region", { name: "Week" })).getByRole("button", { name: /^Useful pickup, C, 2026-10-23/ })).toBeTruthy();
    // P5: the totals on top stay those of the plan, and say so. P6: nothing is stored and nobody is asked.
    expect(summary.textContent).toBe(`Without this move${totals.replace(lvrp, "")}`); // the box and My Roster name the next drop expect(tryIt.getAttribute("aria-pressed")).toBe("true");
    await new Promise(resolve => setTimeout(resolve, 100)); expect(JSON.stringify(savedIntent())).toBe(before); expect(stored()).toBe(kept);
    expect([tab(), document.activeElement === trial]).toEqual(["Week", true]);
    fireEvent.click(within(trial).getByRole("button", { name: "Go back" })); expect(screen.queryByRole("region", { name: "Preview" })).toBeNull(); expect(tab()).toBe("Candidates"); expect(JSON.stringify(savedIntent())).toBe(before); expect(stored()).toBe(kept); expect(fetcher.mock.calls.length).toBe(calls); expect(summary.textContent).toBe(totals);
    fireEvent.click(within(browser).getByRole("button", { name: /^Preview this move: Useful pickup/ })); const again = await screen.findByRole("region", { name: "Preview" });
    // The page's own league check still comes first, here as on the card.
    const use = () => within(screen.getByRole("region", { name: "Preview" })).getByRole("button", { name: /^Choose this move/ }) as HTMLButtonElement;
    await within(again).findByRole("button", { name: /^Choose this move/ }); expect(use().disabled).toBe(true); expect(within(again).getByText(/^Check your league/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: /^Confirm/ })[0]); await waitFor(() => expect(use().disabled).toBe(false)); fireEvent.click(use());
    await waitFor(() => expect(savedIntent().steps.map((step: { playerId: string }) => step.playerId)).toEqual(["9"])); expect(screen.queryByRole("region", { name: "Preview" })).toBeNull();
  });
  it("tells a chosen move from a suggested one, says that it is saved, and takes it back (TJ 2026-12-28)", async () => {
    await mount({ stats: { GOALS: 2, ASSISTS: 0 }, ownership: 10, benchStats: { GOALS: 1, ASSISTS: 0 }, pickup: "full roster" });
    const browser = screen.getByRole("region", { name: "Candidate browser" }), strip = () => screen.getByRole("region", { name: "Chosen moves" }).textContent!, none = "No moves chosen yet. Suggested moves aren't saved until you choose one."; await waitFor(() => expect(strip()).toBe(none));
    fireEvent.click(await within(browser).findByRole("button", { name: /^Preview this move: Useful pickup in/ })); const box = await screen.findByRole("region", { name: "Preview" }); expect(screen.queryByRole("region", { name: "Chosen moves" })).toBeNull(); await within(box).findByRole("button", { name: /^Choose this move/ });
    fireEvent.click(screen.getAllByRole("button", { name: /^Confirm/ })[0]); const choose = () => within(browser).getByRole("button", { name: /^Choose this move: Useful pickup in/ }) as HTMLButtonElement; await waitFor(() => expect(choose().disabled).toBe(false)); const out = choose().getAttribute("aria-label")!.match(/, (.*) out$/)![1]; fireEvent.click(choose());
    await waitFor(() => expect(strip()).toBe(`CHOSEN, saved on this deviceAdd Useful pickup, drop ${out}, from Fri, Oct 23.Take it back`)); expect(savedIntent().steps).toHaveLength(1); await waitFor(() => expect(within(browser).getByText("Chosen")).toBeTruthy());
    const drops = await screen.findByText(/^(Selected|Suggested) drop$/); expect(drops.closest("p")!.textContent).toContain(out); expect((await screen.findByText("Next drop after that")).closest("p")!.textContent).not.toContain(out);
    fireEvent.click(screen.getByRole("button", { name: "Take it back" })); await waitFor(() => expect(strip()).toBe(none)); expect(savedIntent().steps).toEqual([]);
  });
  it("My Roster names the same next drop as the preview, and its own again afterwards (TJ 2026-12-28)", async () => {
    await mount({ stats: { GOALS: 2, ASSISTS: 0 }, ownership: 10, benchStats: { GOALS: 1, ASSISTS: 0 }, pickup: "full roster" });
    const browser = screen.getByRole("region", { name: "Candidate browser" }), line = () => screen.getByText(/^(Selected|Suggested) drop$|^Next drop after this move$/).closest("p")!.textContent;
    const preview = await within(browser).findByRole("button", { name: "Preview this move: Useful pickup in, Synthetic player out" }), own = line(); expect(own).toMatch(/^Suggested drop/); fireEvent.click(preview); const box = await screen.findByRole("region", { name: "Preview" });
    await waitFor(() => expect(box.textContent).toContain("Next drop after that: Benched player, ")); expect(line()).toMatch(/^Next drop after this move\s*Benched player/);
    fireEvent.click(within(box).getByRole("button", { name: "Go back" })); expect(line()).toBe(own);
  });

  it("keeps saying Out of date when the day turn's reload fails, refuses the old plan, and doesn't retry by itself (TJ #343)", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 0 }, freeAgents: true }), reads = () => fetcher.mock.calls.filter(([url]) => url.includes("/data?")).length, before = reads();
    const answer = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => url.includes("/data?") ? { ok: false, json: async () => ({ success: false, error: "offline" }) } as Response : answer(url, init));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.setSystemTime(new Date("2026-10-23T07:00:06.000Z")); document.dispatchEvent(new Event("visibilitychange"));
    expect((await screen.findAllByText(/^Out of date: a new day started at 3:00 a\.m\. ET.* and the update didn't load\./))[0].textContent).toContain("Recalculate before using this plan.");
    expect(reads()).toBe(before + 1);
    for (let look = 0; look < 3; look++) document.dispatchEvent(new Event("visibilitychange"));
    for (const use of within(screen.getByRole("region", { name: "Candidate browser" })).queryAllByRole("button", { name: /^Choose this move/ })) expect((use as HTMLButtonElement).disabled).toBe(true);
    expect(reads()).toBe(before + 1);
    fetcher.mockImplementation(answer);
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(screen.queryAllByText(/^Out of date/)).toEqual([]));
  });

  it("reads again at Monday's turn but never moves the week or the chosen move by itself (TJ #340, #343)", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { fetcher } = await mount({ stats: { GOALS: 1, ASSISTS: 0 }, freeAgents: true }), browser = screen.getByRole("region", { name: "Candidate browser" });
    fireEvent.click((await within(browser).findAllByRole("button", { name: "Select add" }))[0]);
    await waitFor(() => expect(savedIntent().steps).toHaveLength(1));
    const reads = () => fetcher.mock.calls.filter(([url]) => url.includes("/data?")), before = reads().length, chosen = savedIntent().steps, dates = (url: string) => { const query = new URL(url, "http://local").searchParams; return [query.get("startDate"), query.get("endDate")]; }, week = dates(reads()[0][0]);
    expect(week.every(Boolean)).toBe(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.setSystemTime(new Date("2026-10-26T07:00:06.000Z")); document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(reads()).toHaveLength(before + 1));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(reads()).toHaveLength(before + 1);
    expect(dates(reads().at(-1)![0])).toEqual(week);
    expect(savedIntent().steps).toEqual(chosen);
  });

  it("words an inferred opponent need as a neutral note", () => {
    expect(opponentNeedNote("C", "Oct 23", 1, 2)).toBe("Note: your opponent has 1 of 2 C spots filled with games on Oct 23. Their lineup plans aren't known.");
    expect(opponentNeedNote("C", "Oct 23", 1, 2)).not.toMatch(/shortage|warning/i);
  });
});
