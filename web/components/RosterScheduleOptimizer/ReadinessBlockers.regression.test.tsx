import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { openSetting, closeSettings } from "./openSetting.fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import { manualLineupConfirmation } from "lib/rosterScheduleOptimizer/inputReadiness";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { LeagueRules, PlanningPlayer, PlanningSnapshot, PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import { defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import RosterScheduleOptimizer, { chosenAddAllowanceDisplay, chosenAddInsufficientText } from "./RosterScheduleOptimizer";

const authFixture = vi.hoisted(() => ({ user: null as { id: string } | null, teams: [], isLoading: false }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => authFixture }));
vi.mock("lib/supabase/client", () => {
  const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { getSession: async () => ({ data: {
    session: authFixture.user ? { access_token: "synthetic-session", user: authFixture.user } : null
  } }) } } };
});
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({
  ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }),
}));
// jsdom lacks the native dialog API; mirror the existing SettingsPanel test shim only.
HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
HTMLElement.prototype.scrollIntoView = function () { /* layout is unavailable in jsdom */ };
afterEach(() => { cleanup(); authFixture.user = null; localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });
const now = "2026-10-19T12:00:00.000Z", revision = "forge-daily-bridge-v1:readiness-fixture";
const day = "2026-10-20", at = "2026-10-20T12:00:00.000Z";
const player = (id: string, name: string, rostered: boolean): PlanningPlayer => ({
  id, nhlId: 70 + Number(id), nhlTeamId: Number(id), rosterRevision: "r", name,
  teamAbbreviation: rostered ? "MIN" : "BOS", eligiblePositions: ["C"], playerClass: "skater",
  eligibilityVerified: true, availability: rostered ? "rostered" : "free_agent",
  ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [],
});
const next = () => within(screen.getByRole("group", { name: "Next step" }));

function mount({ remaining, noGames = false, choose = false, otherPeriod = false, cost = 1, unlimited = false, noPeriod = false, yahoo = false, settingsAge = 0, checkAdds = false, firstUnlimited = false, otherRemaining = 1, weekly = false, weeklyWindows = false, irlt = false }: { remaining: number | null; noGames?: boolean; choose?: boolean; otherPeriod?: boolean; cost?: number | null; unlimited?: boolean; noPeriod?: boolean; yahoo?: boolean; settingsAge?: number; checkAdds?: boolean; firstUnlimited?: boolean; otherRemaining?: number | null; weekly?: boolean; weeklyWindows?: boolean; irlt?: boolean }) {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(now)); vi.stubGlobal("Worker", undefined);
  const players = [player("1", "Invented holder", true), player("2", "Invented pickup", false)];
  const games = noGames ? [] : players.map((p, i) => ({
    id: String(i + 10), date: day, startsAt: day + "T23:00:00Z", teamAbbreviation: p.teamAbbreviation!,
    opponent: "SEA", home: true, status: "scheduled" as const, scheduleRevision: "s",
  }));
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: [], runs: [[revision, revision, "forge-daily-bridge-v1:fixture", now, now]],
    rows: games.map((game, i) => [players[i].id, game.id, 0, game.startsAt, { GOALS: i + 1 }, null, false, null]) };
  const evidence = { source: "synthetic", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] };
  const data = { players, games, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: evidence, forecasts: evidence },
    forecastManifest: { version: "planning-forecasts-v1", id: "read", seasonId: 20262027, asOf: now, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [revision], baselineChecksum: null,
      requiredOpportunities: games.length, forecastedOpportunities: wire.rows.length, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } };
  const steps: PlanStep[] = choose ? [{ id: "selected", type: "add", playerId: "2", at, effectiveAt: at, conditional: true, dependsOn: [] }] : [];
  const workspace = defaultWorkspace(new Date(now));
  workspace.context = { provider: yahoo ? "yahoo" : "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: "2026-10-19", endDate: "2026-10-25", timeZone: "America/New_York", asOf: now };
  workspace.roster = [{ playerId: "1", position: "active" }]; workspace.manualPlayers = [players[0]];
  workspace.intent = { ...workspace.intent, objective: "agp", steps };
  workspace.rules = { ...workspace.rules, lineupMode: weekly ? "weekly" : "daily", rosterSlots: { C: 2, BN: 0, ...(irlt ? { "IR-LT": 2 } : {}) },
    ...(weeklyWindows ? { lineupPeriods: [{ id: "invented-week", start: "2026-10-19T04:00:00Z", end: "2026-10-26T04:00:00Z", lockAt: "2026-10-20T23:00:00Z" }] } : {}), acquisitionTiming: "same_day", acquisitionCost: cost,
    periods: noPeriod ? [] : [...(otherPeriod ? [{ id: "past-known", start: "2026-10-19T07:00:00Z", end: "2026-10-20T07:00:00Z", remaining: firstUnlimited ? null : otherRemaining, source: "manager" as const, ...(firstUnlimited ? { unlimited: true as const } : {}) }] : []),
      { id: yahoo ? "yahoo-week-1" : "chosen-period", start: otherPeriod ? "2026-10-20T07:00:00Z" : "2026-10-19T07:00:00Z", end: "2026-10-26T07:00:00Z", remaining, source: yahoo ? "provider" : "manager", ...(unlimited ? { unlimited: true as const } : {}) }],
    scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } };
  workspace.managerRuleOverrides = { ...(workspace.managerRuleOverrides ?? {}), confirmedRuleNotes: [manualLineupConfirmation(workspace), ...(yahoo ? ["rso-input:weekly-reset:America/New_York"] : [])] };
  if (yahoo) authFixture.user = { id: "invented-owner" };
  writeWorkspace(localStorage, workspace, [], yahoo ? "invented-owner" : undefined);
  const providerSnapshot: PlanningSnapshot = { id: "invented-connected-snapshot", context: workspace.context,
    players, roster: workspace.roster, games, forecasts: [], rules: workspace.rules, lockedAssignments: [], realized: {}, opponent: null,
    acquisitionEvidence: { source: "Yahoo team roster_adds and league current_week", fetchedAt: now, asOf: now,
      counter: { present: true, coverageType: "week", coverageWeek: 1, reportedValue: 0, used: 0 },
      limit: { present: true, reportedValue: unlimited ? 0 : 3, verified: !unlimited, unlimited },
      period: { week: 1, startDate: "2026-10-19", endDate: "2026-10-25", containsHorizon: true }, remaining, limitations: [] },
    evidence: { roster: { source: "Yahoo authorized current roster", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] },
      yahooLeagueRules: { source: "Yahoo league settings and owned team metadata", asOf: new Date(Date.parse(now) - settingsAge).toISOString(), seasonId: 20262027, completeness: "partial", limitations: [] },
      availability: { source: "synthetic", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] },
      schedule: { source: "synthetic", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] },
      forecasts: { source: "synthetic", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] } } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/access")) return { ok: true, json: async () => ({ data: { eligible: yahoo, capabilities: yahoo ? ["rso_sync"] : [] } }) } as Response;
    if (yahoo && url.endsWith("/provider")) return { ok: true, status: 200, json: async () => ({ success: true, snapshot: structuredClone(providerSnapshot), capabilities: { roster: true, availability: true, rules: true, matchup: true, acquisitions: true, limitations: checkAdds ? ["Verify weekly acquisitions; these are not inferred from season transaction totals."] : [] } }) } as Response;
    if (url.includes("/workspace?")) return { ok: true, json: async () => ({ data: null }) } as Response;
    if (!url.startsWith("/api/v1/roster-schedule-optimizer/data?")) throw new Error("Unexpected offline path: " + url);
    return { ok: true, json: async () => ({ success: true, data: structuredClone(data), bridgeForecasts: structuredClone(wire), read: { nonce: (init?.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now } }) } as Response;
  }));
  return render(<RosterScheduleOptimizer />);
}

describe("CW994 workspace readiness reasons and direct actions", () => {
  it("names a verified zero allowance and focuses the direct adds field", async () => {
    mount({ remaining: 0, choose: true });
    await waitFor(() => expect(next().getByText(/No adds left/)).toBeTruthy(), { timeout: 5000 });
    const action = next().getByRole("button", { name: "Check adds left" });
    fireEvent.click(action);
    await waitFor(() => expect(document.activeElement?.id).toBe("rso-adds-left-0"));
  });
  it("asks for unknown adds instead of treating them as zero, with a direct control", async () => {
    mount({ remaining: null, choose: true });
    const action = await waitFor(() => next().getByRole("button", { name: "More add rules" }), { timeout: 5000 });
    expect(next().getByText(/Enter how many adds you have left this week/)).toBeTruthy();
    expect(next().queryByText(/No adds left/)).toBeNull();
    fireEvent.click(action);
    await waitFor(() => expect(document.activeElement?.closest("#rso-acquisition-rules")).toBeTruthy());
  });
  it("explains no regular-season games and offers a direct date-range action", async () => {
    mount({ remaining: 2, noGames: true });
    await waitFor(() => expect(next().getByText(/No regular-season games were found/)).toBeTruthy(), { timeout: 5000 });
    const action = next().getByRole("button", { name: /date|range/i });
    action.focus();
    expect(document.activeElement).toBe(action);
    await userEvent.setup().keyboard("{Enter}");
    const field = await screen.findByLabelText("From", { selector: "input[type=date]" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.closest("[data-setting-body]")?.getAttribute("data-setting-body")).toBe("dates");
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(document.activeElement).toBe(action));
  });
  it("does not invite acting on a chosen pickup when its own period is unknown but another is known", async () => {
    mount({ remaining: null, choose: true, otherPeriod: true });
    fireEvent.click(screen.getByRole("button", { name: "By position" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Invented holder, C, 2026-10-20/ })).toBeTruthy(), { timeout: 5000 });
    expect(next().queryByText(/make your chosen move in/i)).toBeNull();
    expect(next().queryByText(/No adds left/)).toBeNull();
    expect(next().getByText(/Adds left for your chosen move are unknown/)).toBeTruthy();
    const action = next().getByRole("button", { name: "Check adds left" });
    action.focus();
    await userEvent.setup().keyboard(" ");
    await waitFor(() => expect(document.activeElement?.id).toBe("rso-adds-left-1"));
  });
  it("names a verified zero in the chosen period, not a known earlier period", async () => {
    mount({ remaining: 0, choose: true, otherPeriod: true });
    await waitFor(() => expect(next().getByText(/No adds left/)).toBeTruthy(), { timeout: 5000 });
    const action = next().getByRole("button", { name: "Check adds left" });
    fireEvent.click(action);
    await waitFor(() => expect(document.activeElement?.id).toBe("rso-adds-left-1"));
  });
  it("retains the move instruction for a known positive chosen period", async () => {
    mount({ remaining: 2, choose: true, otherPeriod: true });
    await waitFor(() => expect(next().getByText(/make your chosen move in/i)).toBeTruthy(), { timeout: 5000 });
    expect(next().queryByText(/No adds left/)).toBeNull();
  });
  it.each([2, 0])("retains known cost zero with %i adds remaining in the chosen period", async (remaining) => {
    mount({ remaining, choose: true, otherPeriod: true, cost: 0 });
    fireEvent.click(screen.getByRole("button", { name: "By position" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Invented holder, C, 2026-10-20/ })).toBeTruthy(), { timeout: 5000 });
    expect(next().getByText(/make your chosen move in/i)).toBeTruthy();
    expect(next().queryByText(/No adds left|are unknown/)).toBeNull();
  });
  it("asks for missing cost without treating known zero remaining as a charged pickup", async () => {
    mount({ remaining: 0, choose: true, otherPeriod: true, cost: null });
    await waitFor(() => expect(next().getByText(/Enter Adds used per pickup/)).toBeTruthy(), { timeout: 5000 });
    expect(next().getByLabelText("Adds used per pickup")).toBeTruthy();
    expect(next().queryByText(/No adds left|make your chosen move in/i)).toBeNull();
  });

  it("retains the move instruction for a known unlimited period with a finite planning allowance", async () => {
    mount({ remaining: 2, choose: true, unlimited: true });
    fireEvent.click(screen.getByRole("button", { name: "By position" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Invented holder, C, 2026-10-20/ })).toBeTruthy(), { timeout: 5000 });
    expect(next().getByText(/make your chosen move in/i)).toBeTruthy();
    expect(next().queryByText(/No adds left|are unknown/)).toBeNull();
  });
  it("does not call the chosen unlimited period's remaining allowance unknown", async () => {
    mount({ remaining: null, choose: true, unlimited: true, otherPeriod: true });
    fireEvent.click(screen.getByRole("button", { name: "By position" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Invented holder, C, 2026-10-20/ })).toBeTruthy(), { timeout: 5000 });
    expect(next().queryByText(/No adds left|are unknown|Enter how many adds|make your chosen move in/i)).toBeNull();
    expect(next().getByText("Your league has no add limit, but adds for these dates aren't confirmed yet.")).toBeTruthy();
    fireEvent.click(next().getByRole("button", { name: "Check add rules" }));
    await waitFor(() => expect(document.activeElement?.closest("#rso-acquisition-rules")).toBeTruthy());
  });

  it("keeps the budget blocker but states known unlimited for the sole null-allowance period", async () => {
    mount({ remaining: null, choose: true, unlimited: true });
    await waitFor(() => expect(next().getByText("Your league has no add limit, but adds for these dates aren't confirmed yet.")).toBeTruthy(), { timeout: 5000 });
    expect(next().queryByText(/make your chosen move in|are unknown|Enter how many adds/i)).toBeNull();
    expect(next().getByRole("button", { name: "Check add rules" })).toBeTruthy();
  });
  it("T21 leaves the known unlimited missing-period candidate choice held but replaces its numeric question", async () => {
    mount({ remaining: null, choose: true, unlimited: true });
    const panel = screen.getByRole("region", { name: "Candidates and detail" });
    await waitFor(() => expect(panel.querySelector("#rso-swap-reason")?.textContent)
      .toBe("Your league has no add limit, but adds for these dates aren't confirmed yet."), { timeout: 5000 });
    expect(next().queryByText(/make your chosen move in/i)).toBeNull();
    expect(panel.querySelector("#rso-swap-reason")).toBeTruthy();
    expect(within(panel).queryByText(/Enter how many adds you have left/i)).toBeNull();
  });
  it("T21 keeps the unknown league numeric question and does not clear its held choice", async () => {
    mount({ remaining: null, choose: true });
    const panel = screen.getByRole("region", { name: "Candidates and detail" });
    await waitFor(() => expect(panel.querySelector("#rso-swap-reason")?.textContent)
      .toBe("Enter how many adds you have left this week."), { timeout: 5000 });
    expect(next().queryByText(/make your chosen move in/i)).toBeNull();
  });
  it("states chosen allowance unknown with no covering period and no proven unlimited", async () => {
    mount({ remaining: null, choose: true, noPeriod: true });
    await waitFor(() => expect(next().getByText("Adds left for your chosen move are unknown.")).toBeTruthy(), { timeout: 5000 });
    expect(next().queryByText(/make your chosen move in|no add limit/i)).toBeNull();
    expect(next().getByRole("button", { name: "Check adds left" })).toBeTruthy();
  });
  it("preserves the cost question for unlimited with a missing cost", async () => {
    mount({ remaining: null, choose: true, unlimited: true, cost: null });
    await waitFor(() => expect(next().getByText("Enter Adds used per pickup.")).toBeTruthy(), { timeout: 5000 });
    expect(next().queryByText(/how many adds you have left/i)).toBeNull();
    expect(screen.getByRole("region", { name: "Candidates and detail" }).querySelector("#rso-swap-reason")?.textContent).toBe("Enter Adds used per pickup.");
    expect(next().getByLabelText("Adds used per pickup")).toBeTruthy();
    expect(next().queryByText(/make your chosen move in/i)).toBeNull();
  });
  it("T21 R2 keeps Next dates question and rule route, without a remaining number", async () => {
    mount({ remaining: null, unlimited: true });
    await waitFor(() => expect(next().getByText("Your league has no add limit, but adds for these dates aren't confirmed yet.")).toBeTruthy(), { timeout: 5000 });
    expect(next().queryByLabelText("Adds left this week")).toBeNull();
    const action = next().getByRole("button", { name: "More add rules" });
    fireEvent.click(action);
    await waitFor(() => expect(document.activeElement?.closest("#rso-acquisition-rules")).toBeTruthy());
  });
  it("T21 R2 asks only the missing cost in Next, never remaining adds for verified unlimited", async () => {
    mount({ remaining: null, unlimited: true, choose: true, cost: null });
    await waitFor(() => expect(next().getByText("Enter Adds used per pickup.")).toBeTruthy());
    expect(next().getByLabelText("Adds used per pickup")).toBeTruthy();
    expect(next().queryByLabelText("Adds left this week")).toBeNull();
    expect(next().getByRole("button", { name: "More add rules" })).toBeTruthy();
  });
  it("T21 R2 Settings has No limit with a direct rule link and no yellow answer flag or number", async () => {
    mount({ remaining: null, unlimited: true });
    await waitFor(() => expect(next().getByText("Your league has no add limit, but adds for these dates aren't confirmed yet.")).toBeTruthy());
    const body = openSetting("Adds left this week");
    const row = document.querySelector('[data-setting="adds-left"]')!;
    expect(row.textContent).toContain("No limit");
    expect(row.querySelector("[data-ask]")).toBeNull();
    expect(within(body).queryByLabelText("Adds left this week")).toBeNull();
    const action = within(body).getByRole("button", { name: "More add rules" });
    fireEvent.click(action);
    await waitFor(() => expect(document.activeElement?.closest("#rso-acquisition-rules")).toBeTruthy());
  });
  async function refreshInventedYahoo() {
    openSetting("League and team");
    const button = await waitFor(() => screen.getAllByRole("button", { name: /Refresh provider/ })[0] as HTMLButtonElement, { timeout: 5000 });
    await waitFor(() => expect(button.disabled).toBe(false), { timeout: 5000 });
    fireEvent.click(button);
    closeSettings();
  }
  it("T21 R2 verified unlimited provider without a period gets no Settings number and retains rule access", async () => {
    mount({ remaining: null, unlimited: true, noPeriod: true, yahoo: true });
    await refreshInventedYahoo();
    await waitFor(() => expect(next().getByText("Your league has no add limit, but adds for these dates aren't confirmed yet.")).toBeTruthy(), { timeout: 5000 });
    expect(next().queryByLabelText("Adds left this week")).toBeNull();
    const body = openSetting("Adds left this week");
    const row = document.querySelector('[data-setting="adds-left"]')!;
    expect(row.textContent).toContain("No limit");
    expect(row.querySelector("[data-ask]")).toBeNull();
    expect(within(body).queryByLabelText("Adds left this week")).toBeNull();
    expect(within(body).getByRole("button", { name: "More add rules" })).toBeTruthy();
  });
  it.each([true, false])("T21 R2 Check adds card keeps the rule route and a number only for a limited league (%s)", async (unlimited) => {
    mount({ remaining: 2, unlimited, yahoo: true, checkAdds: true });
    await refreshInventedYahoo();
    await waitFor(() => expect(next().getByText("Check weekly adds in League rules; Yahoo's season totals don't show them.")).toBeTruthy(), { timeout: 5000 });
    const more = next().queryByRole("button", { name: /^[0-9]+ more$/ });
    if (more && more.getAttribute("aria-expanded") === "false") fireEvent.click(more);
    expect(next().getByRole("button", { name: "More add rules" })).toBeTruthy();
    if (unlimited) expect(next().queryByLabelText("Adds left this week")).toBeNull();
    else expect(next().getByLabelText("Adds left this week")).toBeTruthy();
  });
  it("T21 R2 unknown retains the numeric Next and Settings questions and yellow Settings answer flag", async () => {
    mount({ remaining: null });
    await waitFor(() => expect(next().getByText("Enter how many adds you have left this week.")).toBeTruthy());
    expect(next().getByLabelText("Adds left this week")).toBeTruthy();
    const body = openSetting("Adds left this week");
    expect(document.querySelector('[data-setting="adds-left"] [data-ask]')).toBeTruthy();
    expect(within(body).getByLabelText("Adds left this week")).toBeTruthy();
  });
  it.each([false, true])("T21 R2 finite or mixed periods retain Settings number (mixed %s)", async (mixed) => {
    mount({ remaining: 2, otherPeriod: mixed, unlimited: mixed });
    await waitFor(() => expect(screen.getByRole("button", { name: /^Settings/ })).toBeTruthy());
    const body = openSetting("Adds left this week");
    expect(within(body).getByLabelText("Adds left this week")).toBeTruthy();
    expect(document.querySelector('[data-setting="adds-left"]')!.textContent).toContain(mixed ? "1 left" : "2 left");
  });
  it.each([true, false])("T21 R3 Settings mixed periods preserve the first-period rule (first unlimited %s)", async (firstUnlimited) => {
    mount({ remaining: firstUnlimited ? 3 : null, choose: true, otherPeriod: true, firstUnlimited, otherRemaining: 3, unlimited: !firstUnlimited });
    fireEvent.click(screen.getByRole("button", { name: "By position" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Invented holder, C, 2026-10-20/ })).toBeTruthy(), { timeout: 5000 });
    const nextText = next().getByText(firstUnlimited ? /make your chosen move in/i : /Your league has no add limit, but adds for these dates/).textContent;
    expect(nextText).toBeTruthy();
    const body = openSetting("Adds left this week");
    const row = document.querySelector('[data-setting="adds-left"]')!;
    const number = within(body).queryByLabelText("Adds left this week") as HTMLInputElement | null;
    const yellow = !!row.querySelector("[data-ask]");
    console.info("T21 R3 MIXED ACTUAL", JSON.stringify({ firstUnlimited, row: row.textContent, number: number?.value ?? null, yellow, nextText }));
    expect(yellow).toBe(false);
    if (firstUnlimited) {
      expect(row.textContent).toContain("No limit");
      expect(within(body).getByText("No limit in this period.")).toBeTruthy();
      expect(number).toBeNull();
      fireEvent.click(within(body).getByRole("button", { name: "More add rules" }));
      await waitFor(() => expect(document.activeElement?.closest("#rso-acquisition-rules")).toBeTruthy());
    } else {
      expect(row.textContent).toContain("3 left");
      expect(number?.value).toBe("3");
      expect(within(body).queryByRole("button", { name: "More add rules" })).toBeNull();
    }
  });
  it("names cost above a positive known remaining allowance", async () => {
    mount({ remaining: 1, choose: true, otherPeriod: true, cost: 2 });
    fireEvent.click(screen.getByRole("button", { name: "By position" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Invented holder, C, 2026-10-20/ })).toBeTruthy(), { timeout: 5000 });
    expect(next().queryByText(/make your chosen move in/i)).toBeNull();
    expect(next().getByText("Your chosen move needs 2 adds, but only 1 is left for this period.")).toBeTruthy();
  });
  it("retains guidance when cost equals the positive remaining allowance", async () => {
    mount({ remaining: 2, choose: true, otherPeriod: true, cost: 2 });
    await waitFor(() => expect(next().getByText(/make your chosen move in/i)).toBeTruthy(), { timeout: 5000 });
  });
  it("keeps a mounted Yahoo read blocker ahead of an unaffordable move", async () => {
    mount({ remaining: 1, choose: true, cost: 2, yahoo: true });
    await waitFor(() => expect(screen.getByRole("button", { name: /^Settings/ })).toBeTruthy());
    openSetting("League and team");
    await waitFor(() => expect(screen.queryAllByRole("button", { name: /Refresh provider/ }).length).toBeGreaterThan(0));
    const button = screen.getAllByRole("button", { name: /Refresh provider/ })[0] as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    closeSettings();
    await waitFor(() => expect(next().getByText("Current Yahoo read unavailable.")).toBeTruthy(), { timeout: 2000 });
    expect(next().queryByText(/make your chosen move in/i)).toBeNull();
  });
  it("retains known covered Yahoo unlimited on the mounted page as the identical snapshot ages", async () => {
    const view = mount({ remaining: 99, choose: true, unlimited: true, yahoo: true });
    await waitFor(() => expect(screen.getByRole("button", { name: /^Settings/ })).toBeTruthy());
    openSetting("League and team");
    await waitFor(() => expect(screen.queryAllByRole("button", { name: /Refresh provider/ }).length).toBeGreaterThan(0), { timeout: 2000 });
    const button = screen.getAllByRole("button", { name: /Refresh provider/ })[0] as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false), { timeout: 5000 });
    fireEvent.click(button);
    closeSettings();
    await waitFor(() => expect(next().getByText(/make your chosen move in/i)).toBeTruthy(), { timeout: 2000 });
    const sameReadCount = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/provider")).length;
    const before = sameReadCount();
    for (const minutes of [3, 30, 60, 60 * 12]) {
      await act(async () => { vi.setSystemTime(new Date(Date.parse(now) + minutes * 60000)); view.rerender(<RosterScheduleOptimizer />); });
      expect(sameReadCount()).toBe(before);
      expect(next().queryByText(/are unknown/)).toBeNull();
      expect(next().getByText(/make your chosen move in|out of date|forecast update|reload projections|recalculate|Current Yahoo read unavailable/i)).toBeTruthy();
      console.info("R4 SAME SNAPSHOT", minutes, next().queryByText(/make your chosen move in/i) ? "instruction retained" : "existing read notice");
    }
  });

});

describe("chosen add allowance, exact Yahoo producer-shaped synthetic receipts", () => {
  const context = { provider: "yahoo" as const, seasonId: 20262027, leagueId: "invented-league",
    teamId: "invented-team", startDate: "2026-10-19", endDate: "2026-11-01", timeZone: "America/New_York", asOf: now };
  const current = new Date(now);
  const limit = { present: true, reportedValue: 0, verified: false, unlimited: true };
  const period: LeagueRules["periods"][number] = { id: "yahoo-week-1", start: "2026-10-19T07:00:00Z",
    end: "2026-10-26T07:00:00Z", remaining: 99, unlimited: true, source: "provider" };
  function receipt(): PlanningSnapshot {
    const workspace = defaultWorkspace(current);
    return { id: "invented-yahoo-snapshot", context: { ...context }, rules: workspace.rules,
      roster: [], players: [], games: [], forecasts: [], lockedAssignments: [], realized: {}, opponent: null,
      acquisitionEvidence: { source: "Yahoo team roster_adds and league current_week", fetchedAt: now, asOf: now,
        counter: { present: true, coverageType: "week", coverageWeek: 1, reportedValue: 0, used: null },
        limit: { ...limit }, period: { week: 1, startDate: "2026-10-19", endDate: "2026-10-25", containsHorizon: false },
        remaining: null, limitations: [] },
      evidence: { roster: { source: "Yahoo authorized current roster", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] },
        yahooLeagueRules: { source: "Yahoo league settings and owned team metadata", asOf: now, seasonId: 20262027, completeness: "partial", limitations: [] } } };
  }
  const display = (allowance: LeagueRules["periods"][number] | undefined, snapshot: PlanningSnapshot | null, cost: number | null = 1) =>
    chosenAddAllowanceDisplay(allowance, cost, false, snapshot, context, current);
  it("knows a fresh same-team unlimited league, yet requires confirmation without a covering period", () => {
    expect(display(undefined, receipt())).toBe("unlimited_unconfirmed");
  });
  it("knows a covering unlimited period with allowance and retains non-imperative status if null", () => {
    expect(display(period, receipt())).toBe("known");
    expect(display({ ...period, remaining: null }, receipt())).toBe("unlimited_unconfirmed");
  });
  it("does not infer unlimited from a limited or absent receipt", () => {
    const limited = receipt();
    limited.acquisitionEvidence!.limit = { present: true, reportedValue: 4, verified: true, unlimited: false };
    expect(display(undefined, limited)).toBe("unknown");
    expect(display(undefined, null)).toBe("unknown");
  });
  it.each(["teamId", "leagueId"] as const)("refuses foreign %s evidence", (key) => {
    const foreign = receipt(); foreign.context[key] = "other";
    expect(display(undefined, foreign)).toBe("unknown");
  });
  it.each(["acquisition", "settings", "roster"] as const)("refuses old %s evidence", (kind) => {
    const stale = receipt(), old = "2026-10-19T04:00:00.000Z";
    if (kind === "acquisition") stale.acquisitionEvidence!.asOf = old;
    else stale.evidence[kind === "settings" ? "yahooLeagueRules" : "roster"].asOf = old;
    expect(display(undefined, stale)).toBe("unknown");
    expect(display({ ...period, remaining: null }, stale)).toBe("unlimited_unconfirmed");
  });
  it("refuses missing-cost evidence even when unlimited is proven", () => {
    expect(display(undefined, receipt(), null)).toBe("unknown");
  });
  it("does not infer Fantrax/manual unlimited absent an explicitly trusted period", () => {
    const explicit = { ...period, remaining: null, source: "manager" as const };
    for (const provider of ["manual", "fantrax"] as const) {
      const local = { ...context, provider };
      expect(chosenAddAllowanceDisplay(undefined, 1, false, receipt(), local, current)).toBe("unknown");
      expect(chosenAddAllowanceDisplay(explicit, 1, false, null, local, current)).toBe("unlimited_unconfirmed");
    }
  });
});

describe("same snapshot time and authorized cache bounds", () => {
  // covered and absent-period examples use the real component's helper; mounted same-read test above checks UI.
  const context = { provider: "yahoo" as const, seasonId: 20262027, leagueId: "l", teamId: "t", startDate: "2026-10-19", endDate: "2026-11-01", timeZone: "America/New_York", asOf: now };
  const period: LeagueRules["periods"][number] = { id: "yahoo-week-1", start: "2026-10-19T07:00:00Z", end: "2026-10-26T07:00:00Z", remaining: 99, unlimited: true, source: "provider" };
  function receipt(settingsAge = 0, teamAge = 0): PlanningSnapshot {
    return { id: "invented", context, rules: defaultWorkspace(new Date(now)).rules, roster: [], players: [], games: [], forecasts: [], lockedAssignments: [], realized: {}, opponent: null,
      acquisitionEvidence: { source: "Yahoo team roster_adds and league current_week", fetchedAt: now, asOf: new Date(Date.parse(now) - teamAge).toISOString(),
        counter: { present: true, coverageType: "week", coverageWeek: 1, reportedValue: 0, used: null }, limit: { present: true, reportedValue: 0, verified: false, unlimited: true },
        period: { week: 1, startDate: "2026-10-19", endDate: "2026-10-25", containsHorizon: false }, remaining: null, limitations: [] },
      evidence: { roster: { source: "Yahoo authorized current roster", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] },
        yahooLeagueRules: { source: "Yahoo league settings and owned team metadata", asOf: new Date(Date.parse(now) - settingsAge).toISOString(), seasonId: 20262027, completeness: "partial", limitations: [] } } };
  }
  it.each([3, 30, 60, 720])("does not age an accepted period or no-period evidence on render at %i minutes", (minutes) => {
    const snapshot = receipt(), renderTime = new Date(Date.parse(now) + minutes * 60000);
    expect(chosenAddAllowanceDisplay(period, 1, false, snapshot, context, renderTime)).toBe("known");
    expect(chosenAddAllowanceDisplay(undefined, 1, false, snapshot, context, renderTime)).toBe("unlimited_unconfirmed");
  });
  it("names exact weekly versus nonweekly insufficient allowance using the same display function", () => {
    const snapshot = receipt();
    snapshot.acquisitionEvidence!.counter.used = 1;
    snapshot.acquisitionEvidence!.period.containsHorizon = true;
    const limited = { ...period, remaining: 1, unlimited: undefined };
    expect(chosenAddAllowanceDisplay(limited, 2, false, snapshot, context, new Date(now))).toBe("insufficient");
    expect(chosenAddInsufficientText(limited, 2, snapshot, context, new Date(now))).toBe("Your chosen move needs 2 adds, but only 1 is left this week.");
    expect(chosenAddInsufficientText({ ...limited, source: "manager" }, 2, null, context, new Date(now))).toBe("Your chosen move needs 2 adds, but only 1 is left for this period.");
    expect(chosenAddAllowanceDisplay({ ...limited, remaining: 2 }, 2, false, snapshot, context, new Date(now))).toBe("known");
  });
  it("accepts the producer's cached settings and team facts relative to its own roster read", () => {
    expect(chosenAddAllowanceDisplay(undefined, 1, false, receipt(2 * 3600000, 20 * 60000), context, new Date(now))).toBe("unlimited_unconfirmed");
  });
  it("respects strict existing cache expiry and refuses a future settings read-time", () => {
    expect(chosenAddAllowanceDisplay(undefined, 1, false, receipt(6 * 3600000 - 1, 32 * 60000 - 1), context, new Date(now))).toBe("unlimited_unconfirmed");
    expect(chosenAddAllowanceDisplay(undefined, 1, false, receipt(6 * 3600000, 0), context, new Date(now))).toBe("unknown");
    expect(chosenAddAllowanceDisplay(undefined, 1, false, receipt(0, 32 * 60000), context, new Date(now))).toBe("unknown");
    expect(chosenAddAllowanceDisplay(undefined, 1, false, receipt(-1, 0), context, new Date(now))).toBe("unknown");
  });
});


describe("T58 R1 visitor qualification labels",()=>{
  it("distinguishes unqualified weekly locks from the lineup-frequency setting",async()=>{
    mount({remaining:2,weekly:true});
    await waitFor(()=>expect(screen.getByRole("button",{name:/^Settings/})).toBeTruthy());
    const body=openSetting("Lineup changes");
    expect(document.querySelector('[data-setting="lineup"]')?.textContent).toContain("Once a week · Not supported yet");
    expect(within(body).getByText("Weekly-lock recommendations are not supported for these inputs yet. Verified weekly windows and locks are required.")).toBeTruthy();
    expect(within(body).getByLabelText("Lineup mode")).toHaveProperty("value","weekly");
  });
  it("labels a qualified current weekly plan without claiming universal provider support",async()=>{
    mount({remaining:2,weekly:true,weeklyWindows:true});
    await waitFor(()=>expect(screen.getByRole("button",{name:/^Settings/})).toBeTruthy());
    const body=openSetting("Lineup changes");
    await waitFor(()=>expect(within(body).getByText("Current plan passed its weekly-lock and legal checks.")).toBeTruthy(),{timeout:5000});
    expect(document.querySelector('[data-setting="lineup"]')?.textContent).toContain("Once a week · Current plan qualified");
  });
  it("names IR-LT without inventing reserve capacity; supported controls remain",async()=>{
    mount({remaining:2,irlt:true});
    await waitFor(()=>expect(screen.getByRole("button",{name:/^Settings/})).toBeTruthy());
    const body=openSetting("Roster spots");
    expect(within(body).getByText("IR-LT is not supported yet; no roster capacity is assumed for it.")).toBeTruthy();
    expect(within(body).getByLabelText("IR-LT")).toHaveProperty("value","2");
    expect(within(body).getByLabelText("C")).toHaveProperty("value","2");
  });
  it("does not apply weekly qualification labels to daily lineups",async()=>{
    mount({remaining:2});
    await waitFor(()=>expect(screen.getByRole("button",{name:/^Settings/})).toBeTruthy());
    const body=openSetting("Lineup changes");
    expect(document.querySelector('[data-setting="lineup"]')?.textContent).toContain("Every day");
    expect(within(body).queryByText(/weekly-lock recommendations|passed its weekly-lock/i)).toBeNull();
  });
});
