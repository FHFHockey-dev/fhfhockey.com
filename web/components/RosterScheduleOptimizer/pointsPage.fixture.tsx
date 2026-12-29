// The page with one made-up game day, for tests of what it names and stores. The mocks stand in the test file that uses it.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, vi } from "vitest";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningData, PlanningPlayer, StatLine } from "lib/rosterScheduleOptimizer/planningTypes";
import { defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";

const NOW = "2026-10-22T12:00:00.000Z";
export const savedIntent = () => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!).intent;
type Scenario = { /** The league won't let him go. */ undroppable?: boolean; weights?: Record<string, number>; goalie?: boolean; stats: StatLine; conditional?: StatLine; probability?: number | null; native?: boolean; reserve?: boolean; benchStats?: StatLine; /** More rostered centers, each with a slot; null has no projection. */ others?: Array<StatLine | null>; freeAgents?: boolean; pickup?: "open spot" | "full roster"; ownership?: number; ownershipEvidence?: PlanningPlayer["ownershipEvidence"] };
export async function mount(scenario: Scenario) {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(NOW)); vi.stubGlobal("Worker", undefined);
  const workspace = defaultWorkspace(new Date(NOW));
  const revision = scenario.native ? "unreviewed-native:fixture" : "forge-daily-bridge-v1:display-fixture";
  const player: PlanningPlayer = { id: "7", nhlId: 77, nhlTeamId: 1, rosterRevision: "roster-a", name: "Synthetic player",
    teamAbbreviation: "MIN", eligiblePositions: [scenario.goalie ? "G" : "C"], playerClass: scenario.goalie ? "goalie" : "skater",
    eligibilityVerified: true, availability: "rostered", ownership: scenario.ownership ?? null, ownershipEvidence: scenario.ownershipEvidence,
    canDrop: !scenario.undroppable, holdValue: null, reserveEligibility: [] };
  const game = { id: "30", date: "2026-10-23", startsAt: "2026-10-23T20:00:00Z", teamAbbreviation: "MIN",
    opponent: "TOR", home: true, status: "scheduled" as const, scheduleRevision: "schedule-a" };
  const data: PlanningData = { players: [player], games: [game], forecasts: [], baselineSources: [], participationSources: [],
    evidence: { schedule: { source: "synthetic complete schedule", asOf: NOW, seasonId: 20262027, completeness: "complete", limitations: [] },
      forecasts: { source: "synthetic forecast", asOf: NOW, seasonId: 20262027, completeness: "complete", limitations: [] } },
    forecastManifest: { version: "planning-forecasts-v1", id: "display-read", seasonId: 20262027, asOf: NOW,
      scheduleRevision: "schedule-a", rosterRevision: "roster-a", issuedRevisionIds: [revision], baselineChecksum: null,
      requiredOpportunities: 1, forecastedOpportunities: 1, exclusionCounts: {},
      rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: scenario.native ? [] : [revision] } } };
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: ["Synthetic display fixture"],
    runs: [[revision, revision, scenario.native ? "unreviewed-native" : "forge-daily-bridge-v1:fixture", NOW, NOW]],
    rows: [["7", "30", 0, "2026-10-24T00:00:00Z", scenario.stats, scenario.probability ?? null, false, scenario.conditional ?? null, ...(scenario.reserve ? ["skater:no_lineup_evidence"] : [])]] };
  workspace.context = { provider: "manual", seasonId: 20262027, leagueId: "fixture-league", teamId: "fixture-team",
    startDate: game.date, endDate: game.date, timeZone: "UTC", asOf: NOW };
  workspace.roster = [{ playerId: player.id, position: "active" }]; workspace.manualPlayers = [player];
  workspace.rules = { ...workspace.rules, lineupMode: "daily", rosterSlots: scenario.goalie ? { G: 1 } : { C: 1 },
    acquisitionTiming: "same_day", acquisitionCost: 1,
    periods: [{ id: "p", start: NOW, end: "2026-10-25T00:00:00Z", remaining: 2, source: "manager" }],
    scoring: { mode: "points", weights: scenario.weights ?? (scenario.goalie ? { SAVES_GOALIE: 0.2 } : { GOALS: 3, ASSISTS: 2 }), categories: [] } };
  workspace.lockedAssignments = [{ date: game.date, playerId: player.id, slotId: scenario.goalie ? "G#1" : "C#1", source: "manager" }];
  if (scenario.benchStats) {
    const bench = { ...player, id: "8", canDrop: true, nhlId: 88, name: "Benched player" };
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
    const pickup = { ...player, id: "9", canDrop: true, nhlId: 99, name: "Useful pickup", availability: "free_agent" as const, ownership: 5 };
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
      read: { nonce: (init?.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: NOW } }) } as Response;
  });
  vi.stubGlobal("fetch", fetcher);
  render(<RosterScheduleOptimizer />);
  fireEvent.click(screen.getByRole("button", { name: "By position" }));
  const cell = await screen.findByRole("button", { name: `Synthetic player, ${scenario.goalie ? "G" : "C"}, ${game.date}` });
  await waitFor(() => expect(within(cell).getByLabelText(/Expected fantasy points:|Fantasy points if dressed:/)).toBeTruthy());
  return { cell: within(cell), fetcher };
}
