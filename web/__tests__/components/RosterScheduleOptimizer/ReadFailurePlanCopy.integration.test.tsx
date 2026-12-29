import { openSetting } from "components/RosterScheduleOptimizer/openSetting.fixture";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PlanIntent, PlanningData, PlanningSnapshot, PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";
import { executeRosterPlanning } from "lib/rosterScheduleOptimizer/executionAdapter";
import { createCurrentPlanningReadSession } from "lib/rosterScheduleOptimizer/currentPlanningRead";
import { defaultIntent, defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { forecastCalendarPolicy } from "lib/player-forecasts/contributions";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import { buildForgeDailyBridgeForecasts } from "lib/rosterScheduleData/forgeDailyBridge";
import { compactBridgeForecasts } from "lib/rosterScheduleData/bridgeForecastWire";
import { league, now as weekNow, seasonId as weekSeasonId } from "lib/rosterScheduleData/forgeReservePayload.fixture";

// TJ #257: when the current read fails (or cannot be decoded), or today's FORGE update failed or could not be checked, the
// setup checklist does not say the plan is ready, and plan game counts (day headers included) read unknown instead of 0. A good
// read keeps today's copy and real zeros: the fixture's Monday 2026-10-26 genuinely has no NHL games.
// Real worker body, decoder and component (the AcquisitionRules.integration harness) over the forgeReservePayload league.
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("lib/supabase/client", () => ({ default: {
  auth: { getSession: async () => ({ data: { session: null } }) }, from: () => ({ select: () => ({ eq: async () => ({ data: [] }) }) }) } }));
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({
  ...await original<typeof import("components/RosterScheduleOptimizer/canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Synthetic calendar only" }) }));
import RosterScheduleOptimizer from "components/RosterScheduleOptimizer/RosterScheduleOptimizer";

type Packet = { snapshot: PlanningSnapshot; intent: PlanIntent; options?: Parameters<typeof executeRosterPlanning>[2];
  candidateOptions?: Parameters<typeof executeRosterPlanning>[3]; requestId?: number };
class LocalPlanningWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null; onerror: (() => void) | null = null; stopped = false;
  private session = createCurrentPlanningReadSession(); private running = new Map<number, AbortController>();
  constructor(private url: URL) {}
  postMessage(message: Packet | { cancelId: number }) {
    if ("cancelId" in message) { const c = this.running.get(message.cancelId); if (c) { c.abort(); this.onmessage?.({ data: { requestId: message.cancelId, cancelled: true } }); } return; }
    const copied = structuredClone(message), { requestId } = copied, controller = new AbortController();
    if (requestId !== undefined) this.running.set(requestId, controller);
    const reply = (data: unknown) => { if (!this.stopped && !controller.signal.aborted) this.onmessage?.({ data: structuredClone(data) }); };
    void executeRosterPlanning(copied.snapshot, copied.intent, copied.options, copied.candidateOptions, controller.signal, undefined,
      requestId === undefined ? undefined : this.session)
      .then(result => reply(requestId === undefined ? result : { ...result, requestId }), error => reply({ requestId, error: error instanceof Error ? error.message : "Planning failed." }))
      .finally(() => { if (requestId !== undefined) this.running.delete(requestId); });
  }
  terminate() { this.stopped = true; this.session.close(); }
}

type Served = "current" | "held" | "pending" | "failed" | "unknown" | "undecodable";
const NOW = weekNow.toISOString(), START = "2026-10-26", END = "2026-11-01";
function build(size = 14, n = 6) {
  const days = 7, x = league(days, "typical");
  const built = buildForgeDailyBridgeForecasts(x.inputs, x.players, x.games, weekNow, weekSeasonId, forecastCalendarPolicy(days + 1));
  const group = x.players.filter(p => p.playerClass === "skater" && p.nhlTeamId && Number(p.nhlId) % 100 < 18);
  group.sort((a, b) => Number(a.nhlId) % 100 - Number(b.nhlId) % 100 || Number(a.nhlTeamId) - Number(b.nhlTeamId));
  const ppl = group.slice(0, size + n).map((p, i) => ({ ...p, eligibilityVerified: true, eligiblePositions: [["C"], ["LW"], ["RW"], ["D"], ["C", "LW"], ["D"]][i % 6],
    availability: i < size ? "rostered" as const : "free_agent" as const, canDrop: true, ownership: i < 12 ? 75 : 5 }));
  const set = new Set(ppl.map(p => p.id)), games = x.games.filter(g => g.date >= START && g.date <= END), gameIds = new Set(games.map(g => g.id));
  const forecasts = built.forecasts.filter(f => set.has(f.playerId) && gameIds.has(f.gameId));
  const revisions = [...new Set(forecasts.map(f => f.revisionId))].sort();
  const compacted = compactBridgeForecasts(forecasts, { players: ppl, games }, weekSeasonId, built.runProofs);
  // "undecodable" stands in for any response this client cannot decode (here an edition state it does not know).
  const data = (served: Served): PlanningData => ({ players: ppl, games, forecasts: compacted.forecasts, baselineSources: [], participationSources: [],
    evidence: { schedule: { source: "fixture", asOf: NOW, seasonId: weekSeasonId, completeness: "complete", limitations: [] },
      ...(served === "current" ? {} : { forecasts: { source: "Interim FORGE daily projections", asOf: "2026-10-25T10:11:00.000Z", seasonId: weekSeasonId,
        completeness: "partial", limitations: [], editions: [{ date: "2026-10-27", state: served === "undecodable" ? "paused" : served,
          issuedAt: "2026-10-25T10:11:00.000Z", ...(served === "failed" ? { failedAt: "2026-10-26T10:05:00.000Z" } : {}),
          ...(served === "held" ? { heldAt: "2026-10-26T10:05:00.000Z" } : {}) }] } }) },
    forecastManifest: { version: "planning-forecasts-v1", id: "simulated-read", calendarPolicy: forecastCalendarPolicy(days + 1), seasonId: weekSeasonId, asOf: NOW,
      scheduleRevision: "schedule", rosterRevision: "roster", issuedRevisionIds: revisions, baselineChecksum: null, requiredOpportunities: forecasts.length,
      forecastedOpportunities: forecasts.length, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: revisions } } } as PlanningData);
  const w = defaultWorkspace(weekNow), workspace: PlanningWorkspace = { ...w, context: { ...w.context, provider: "manual", seasonId: weekSeasonId, leagueId: "manual", teamId: "manual",
      startDate: START, endDate: END, timeZone: "UTC", asOf: NOW },
    manualPlayers: ppl, roster: ppl.slice(0, size).map(p => ({ playerId: p.id, position: "active" as const })),
    intent: { ...defaultIntent(), objective: "outcome", goalieCoverage: "accept_risk" },
    rules: { ...w.rules, lineupMode: "daily", rosterSlots: { C: 2, LW: 2, RW: 2, D: 4, UTIL: 2, BN: size - 12 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "period", start: "2026-10-26T00:00:00Z", end: "2026-11-02T00:00:00Z", remaining: 4, source: "provider" }],
      scoring: { mode: "points", weights: { GOALS: 3, ASSISTS: 2, SHOTS_ON_GOAL: 0.5 }, categories: [] }, unsupported: [] } };
  return { data, wire: compacted.wire, workspace };
}
const fx = build();
let served: Served = "current";
const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(NOW));
  vi.stubGlobal("Worker", LocalPlanningWorker);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  const response = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => structuredClone(body) });
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.includes("/data?")) return response({ success: true, data: fx.data(served), bridgeForecasts: fx.wire,
      read: { nonce: (init?.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: NOW } });
    if (url.endsWith("/access")) return response({ data: { eligible: false, capabilities: [] } });
    if (url.includes("/workspace?") && !init?.method) return response({ data: null });
    throw new Error(`Unexpected synthetic request ${url}`);
  }));
  writeWorkspace(window.localStorage, fx.workspace, [], null);
});
afterEach(() => {
  cleanup(); window.localStorage.clear(); window.sessionStorage.clear(); served = "current";
  if (scrollDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scrollDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

// A sound plan carries no warning; the line on top says it when something is wrong (TJ, December 28, 2026).
const WARNING = /Today's forecast update|Please reload|read failed/;
const RELOAD = "Invalid planning response. Please reload.";
const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const metric = (label: string) => within(screen.getByLabelText("Plan summary")).getByText(label).closest("article")!.querySelector("strong")!.textContent;
const dayHeader = () => document.querySelector("[class*=dateSummary] span")?.textContent;
/** The selected-day "Day capacity" summary under the lineup-by-player view. Lookup only. */
function daySummaryCount(label: string) {
  if (!screen.queryByText("Date controls")) fireEvent.click(screen.getByRole("button", { name: /Show (lineup by player|category lineup comparison)/ }));
  const summary = screen.getByText(/^Day capacity ·/);
  if (!(summary.closest("details") as HTMLDetailsElement).open) fireEvent.click(summary);
  return within(screen.getByRole("region", { name: "Selected-day lineup summary" })).getByText(label).parentElement!.querySelector("strong")!.textContent;
}
async function goodPlan() {
  render(<RosterScheduleOptimizer />);
  await waitFor(() => expect(text()).toMatch(/\d\.\dProjected FP/), { timeout: 20000 });
  openSetting("Schedule and forecasts"); const reload = screen.getByRole("button", { name: "Reload schedule data" }) as HTMLButtonElement;
  await waitFor(() => expect(reload.disabled).toBe(false), { timeout: 20000 });
  return reload;
}

it("keeps today's plan copy and real game counts on a good read", async () => {
  await goodPlan();
  expect(text()).not.toMatch(WARNING);
  expect(metric("Active games")).toMatch(/^\d+/);
  expect(text()).toMatch(/Most starts \d+ GP/);
  expect(text()).not.toMatch(/active games unknown|games unknown/i);
  // A genuine 0-game day stays 0 on a good read.
  expect(dayHeader()).toBe("0 planned starts · 0 NHL games");
  expect(daySummaryCount("NHL games")).toBe("0");
}, 60000);

it("after a re-read the client cannot decode: no ready plan, and plan game counts read unknown instead of 0", async () => {
  const reload = await goodPlan();
  served = "undecodable"; fireEvent.click(reload);
  await waitFor(() => expect(text()).toContain(RELOAD), { timeout: 20000 });
  await waitFor(() => expect(text()).not.toMatch(/\d\.\dProjected FP/), { timeout: 20000 });
  fireEvent.click(within(document.querySelector("[data-rso-candidate-id]") as HTMLElement).getByRole("button", { name: /Select add/ }));
  await waitFor(() => expect(text()).toContain("Next selected action: ADD"), { timeout: 20000 });
  const page = text();
  expect(page).toMatch(WARNING);
  expect(metric("Active games")).toBe("Unknown");
  expect(metric("Bench games")).toBe("Unknown");
  expect(page).not.toMatch(/\b0 active games\b|Gross games 0|\b0 GP\b|displaced 0/);
  expect(page).toContain("Most starts · active games unknown");
  expect(page).toContain("Gross games unknown · displaced unknown");
  expect(page).toContain("If claim fails: active games unknown; prior legal steps remain.");
  expect(page).toContain("No movesactive games unknown · — projected");
  expect(dayHeader()).toBe("Planned starts unknown · NHL games unknown");
  expect(daySummaryCount("NHL games")).toBe("Unknown");
  expect(daySummaryCount("Roster games")).toBe("Unknown");
}, 60000);

it.each(["held", "pending"] as const)("keeps the ready plan and real counts when today's FORGE update is %s", async state => {
  served = state;
  render(<RosterScheduleOptimizer />);
  await waitFor(() => expect(text()).toMatch(/Most starts \d+ GP/), { timeout: 20000 });
  expect(text()).not.toMatch(WARNING);
  expect(metric("Active games")).toMatch(/^\d+/);
  expect(dayHeader()).toBe("0 planned starts · 0 NHL games");
  expect(daySummaryCount("NHL games")).toBe("0");
  expect(text()).not.toMatch(/active games unknown|GP unknown|Planned starts unknown/);
}, 60000);

it.each(["failed", "unknown"] as const)("does not call the plan ready when today's FORGE update %s", async state => {
  served = state;
  render(<RosterScheduleOptimizer />);
  await waitFor(() => expect(text()).toMatch(WARNING), { timeout: 20000 });
  await waitFor(() => expect(text()).toMatch(/Most starts \d+ GP/), { timeout: 20000 });
  const page = text();
  expect(page).toContain(state === "failed"
    ? "Today's forecast update failed. Check the plan before you make moves."
    : "Today's forecast update couldn't be checked. Check the plan before you make moves.");
  // The schedule still loaded, so its counts stay real.
  expect(metric("Active games")).toMatch(/^\d+/);
  expect(dayHeader()).toBe("0 planned starts · 0 NHL games");
}, 60000);
