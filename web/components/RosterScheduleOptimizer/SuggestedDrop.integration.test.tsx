import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { manualLineupConfirmation } from "lib/rosterScheduleOptimizer/inputReadiness";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningPlayer, PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import { defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";

const auth = vi.hoisted(() => ({ user: null as { id: string } | null, teams: [] }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => auth }));
// Every table read answers empty: a signed-in manager here has no saved account, league or preference.
vi.mock("lib/supabase/client", () => { const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { getSession: async () => ({ data: { session: null } }) } } }; });
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
afterEach(() => { cleanup(); auth.user = null; localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const now = "2026-10-19T12:00:00.000Z", days = [19, 20, 21, 22, 23, 24, 25].map(day => `2026-10-${day}`), revision = "forge-daily-bridge-v1:drop-fixture";
/** name, on the roster, game days, points a game (null: no projection), ownership. Every game starts at 7 p.m. ET. */
type Row = [name: string, own: boolean, on: number[], goals: number | null, share?: number];
// Weakest over the week: Weak Holder, 4 points. The best plan lets Early Star play Monday, then drops that player: no game is lost.
const CLASH: Row[] = [["Weak Holder", true, [3, 4], 2], ["Early Star", true, [0], 6], ["Useful Pickup", false, [1, 2, 5], 3]];

function mount(rows: Row[], { adds = 1, slots = 1, open = 0, objective = "outcome" as "outcome" | "agp", steps = [] as PlanStep[] } = {}) {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(now)); vi.stubGlobal("Worker", undefined);
  const players = rows.map(([name, own, , , share = 5], i): PlanningPlayer => ({ id: String(i + 1), nhlId: 70 + i, nhlTeamId: i + 1, rosterRevision: "r", name, teamAbbreviation: ["MIN", "BOS", "TOR", "MTL", "NYR"][i],
    eligiblePositions: ["C"], playerClass: "skater", eligibilityVerified: true, availability: own ? "rostered" : "free_agent", ownership: share, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const games = rows.flatMap(([, , on], i) => on.map(day => ({ id: `${i + 1}${day}`, date: days[day], startsAt: `${days[day]}T23:00:00Z`, teamAbbreviation: players[i].teamAbbreviation!, opponent: "SEA", home: true, status: "scheduled" as const, scheduleRevision: "s" })));
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: [], runs: [[revision, revision, "forge-daily-bridge-v1:fixture", now, now]],
    rows: rows.flatMap(([, , on, goals], i) => goals === null ? [] : on.map(day => [String(i + 1), `${i + 1}${day}`, 0, `${days[day]}T23:00:00Z`, { GOALS: goals }, null, false, null])) };
  const evidence = { source: "synthetic", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] };
  const data = { players, games, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: evidence, forecasts: evidence },
    forecastManifest: { version: "planning-forecasts-v1", id: "read", seasonId: 20262027, asOf: now, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [revision], baselineChecksum: null,
      requiredOpportunities: games.length, forecastedOpportunities: wire.rows.length, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } };
  const workspace = defaultWorkspace(new Date(now)), roster = players.filter(player => player.availability === "rostered");
  workspace.context = { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: days[0], endDate: days[6], timeZone: "America/New_York", asOf: now };
  workspace.roster = roster.map(player => ({ playerId: player.id, position: "active" })); workspace.manualPlayers = roster;
  workspace.intent = { ...workspace.intent, objective, steps };
  workspace.rules = { ...workspace.rules, lineupMode: "daily", rosterSlots: { C: slots, BN: roster.length - slots + open }, acquisitionTiming: "same_day", acquisitionCost: 1,
    periods: [{ id: "p", start: "2026-10-19T07:00:00Z", end: "2026-10-26T07:00:00Z", remaining: adds, source: "manager" }], scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } };
  workspace.managerRuleOverrides = { ...(workspace.managerRuleOverrides ?? {}), confirmedRuleNotes: [manualLineupConfirmation(workspace)] };
  writeWorkspace(localStorage, workspace);
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => ({ ok: true, json: async () => url.endsWith("/access") ? { data: { eligible: false, capabilities: [] } } : !url.includes("/data?") ? { data: null }
    : { success: true, data: structuredClone(data), bridgeForecasts: structuredClone(wire), read: { nonce: (init?.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: new Date().toISOString() } } }) as Response);
  vi.stubGlobal("fetch", fetcher); const view = render(<RosterScheduleOptimizer />);
  fireEvent.click(screen.getAllByRole("button", { name: "Plan" })[0]);
  return Object.assign(fetcher, { view });
}
const plan = () => screen.getByRole("region", { name: "Suggested plan" });
const roster = () => within(screen.getByRole("region", { name: "Roster and setup" }));
const line = () => screen.queryByText(/^(Selected|Suggested) drop$/)?.closest("p")?.textContent ?? null;
const metric = () => within(screen.getAllByRole("region", { name: "Plan summary" })[0]).getByText("LVRP").closest("article")!.querySelector("strong")!.textContent;
const tagged = () => roster().queryAllByText("DROP").map(tag => tag.closest("button")!.title);
const plans = (text: string) => waitFor(() => expect(plan().textContent).toContain(text), { timeout: 5000 });
const tick = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name: `Drop ${name}` }));

describe("the suggested drop is the suggested plan's drop", () => {
  it("names the plan's first drop, not the weakest player, in the line, the tag and Drop candidate, from one read", async () => {
    const fetcher = mount(CLASH);
    await plans("DROP Early Star");
    expect([line(), tagged(), metric()]).toEqual(["Suggested drop Early Star", ["Early Star"], "Early Star"]);
    expect(roster().getByText("DROP").title).not.toContain("Weakest");
    expect(fetcher.mock.calls.filter(([url]) => url.includes("/data?"))).toHaveLength(1);
  });
  it("lets the manager's own pick win, and names the one the plan uses when two are ticked", async () => {
    mount(CLASH); await plans("DROP Early Star");
    tick("Weak Holder"); await plans("DROP Weak Holder");
    expect([line(), tagged(), metric()]).toEqual(["Selected drop Weak Holder", ["Weak Holder"], "Weak Holder"]);
    tick("Early Star"); await plans("DROP Early Star");
    expect([line(), tagged(), metric()]).toEqual(["Selected drop Early Star", ["Early Star"], "Early Star"]);
  });
  it("shows the Yahoo share of the player it now names, from 50%", async () => {
    mount([CLASH[0], ["Early Star", true, [0], 6, 62], CLASH[2]]); await plans("DROP Weak Holder");
    expect(line()).toBe("Suggested drop Weak Holder");
    tick("Early Star"); await plans("DROP Early Star");
    expect(line()).toBe("Selected drop Early Star 62% rostered on Yahoo");
  });
  it("keeps the weakest droppable player when there is no plan", async () => {
    mount(CLASH.slice(0, 2)); await waitFor(() => expect(line()).toBe("Suggested drop Weak Holder"));
    expect([tagged(), metric()]).toEqual([["Weak Holder"], "Weak Holder"]);
    expect(roster().getByText("DROP").title).toContain("Weakest droppable player this week");
  });
  it("names both players a two-spot plan drops on its first move day, joined as the plan's own buttons join them", async () => {
    mount([["First Out", true, [0], 6], ["Second Out", true, [0], 5], ["Pickup One", false, [1, 2, 5], 3], ["Pickup Two", false, [1, 2, 5], 3]], { adds: 2, slots: 2 });
    await waitFor(() => expect(plan().textContent).toMatch(/DROP First Out.*DROP Second Out|DROP Second Out.*DROP First Out/), { timeout: 5000 });
    expect(line()).toMatch(/^Suggested drop (First Out \+ Second Out|Second Out \+ First Out)$/);
    expect(tagged().sort()).toEqual(["First Out", "Second Out"]);
  });
  it("does not say 'No drop suggested' beside a plan that drops a player with no games left", async () => {
    // The weakest-player pick skips anyone with no games left, and the other player is too widely rostered to suggest.
    mount([["Wide Star", true, [3, 4], 6, 80], ["Idle Holder", true, [], 0], CLASH[2]]);
    await plans("DROP Idle Holder");
    expect([line(), tagged(), metric()]).toEqual(["Suggested drop Idle Holder", ["Idle Holder"], "Idle Holder"]);
    expect(screen.queryByText("No drop suggested")).toBeNull();
  });
  it("stays with the suggested plan while the manager looks at an alternative", async () => {
    mount(CLASH); await plans("DROP Early Star");
    option(/drop Weak Holder/);
    expect(plan().textContent).toContain("not the suggested plan");
    expect(line()).toBe("Suggested drop Early Star");
  });
});

const use = async () => { const button = within(plan()).getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false)); fireEvent.click(button); };
const option = (name: RegExp) => { const picker = within(plan()).getByRole("combobox", { name: "Plan. 1 spot (2)" }) as HTMLSelectElement;
  fireEvent.change(picker, { target: { value: [...picker.options].find(item => name.test(item.text))!.value } }); };
const names = (value: string) => [`Selected drop ${value}`, [value], value];
const shown = () => [line(), tagged(), metric()];
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });

describe("the chosen plan's drop is the selected drop", () => {
  it("follows the plan the manager uses, from one plan to another, back through Undo, and hands back when it is cleared", async () => {
    mount(CLASH); await plans("DROP Early Star"); expect(line()).toBe("Suggested drop Early Star");
    await use(); expect(shown()).toEqual(names("Early Star"));
    await plans("DROP Early Star"); option(/drop Weak Holder/); expect(line()).toBe("Selected drop Early Star");
    await use(); expect(shown()).toEqual(names("Weak Holder"));
    await settle(); expect(shown()).toEqual(names("Weak Holder"));
    fireEvent.click(screen.getByRole("button", { name: "Undo" })); expect(shown()).toEqual(names("Early Star"));
    expect(screen.getByText("Last change undone.")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("region", { name: "Plan details" })).getByRole("button", { name: "Remove" }));
    await settle(); expect(shown()).toEqual(["Suggested drop Early Star", ["Early Star"], "Early Star"]);
  });
  it("CW886 confirms removal only once the selected step is removed", async () => {
    mount(CLASH); await plans("DROP Early Star"); await use();
    expect(shown()).toEqual(names("Early Star"));
    expect(screen.queryByText("Step removed.")).toBeNull();
    fireEvent.click(within(screen.getByRole("region", { name: "Plan details" })).getByRole("button", { name: "Remove" }));
    await settle();
    expect(shown()).toEqual(["Suggested drop Early Star", ["Early Star"], "Early Star"]);
    expect(screen.getByText("Step removed.")).toBeTruthy();
  });
  it("lets a Drop box ticked afterward win, and returns to the chosen plan when it is unticked", async () => {
    mount(CLASH); await plans("DROP Early Star"); await use();
    tick("Weak Holder"); await plans("DROP Weak Holder"); expect(shown()).toEqual(names("Weak Holder"));
    tick("Weak Holder"); await plans("DROP Early Star"); expect(shown()).toEqual(names("Early Star"));
  });
  it("names nobody and says None needed for a chosen plan that drops nobody, until a box is ticked", async () => {
    mount(CLASH, { open: 1 }); await plans("nobody dropped"); await use(); await settle();
    expect(shown()).toEqual([null, [], "None needed"]);
    expect(screen.getAllByText("The chosen plan drops nobody").length).toBeGreaterThan(0);
    tick("Weak Holder"); await settle(); expect(shown()).toEqual(names("Weak Holder"));
  });
  it("replaces an earlier tick when a plan is used, brings it back with Undo, and lets a later tick win", async () => {
    mount(CLASH, { open: 1 }); await plans("nobody dropped"); const box = (name: string) => (screen.getByRole("checkbox", { name: `Drop ${name}` }) as HTMLInputElement).checked;
    tick("Weak Holder"); await settle(); expect(shown()).toEqual(names("Weak Holder"));
    await plans("nobody dropped"); await use(); await settle();
    expect([shown(), box("Weak Holder")]).toEqual([[null, [], "None needed"], false]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" })); await settle();
    expect([shown(), box("Weak Holder")]).toEqual([names("Weak Holder"), true]);
    await plans("nobody dropped"); await use(); await settle(); tick("Early Star"); await settle();
    expect(shown()).toEqual(names("Early Star"));
  });
  it("does not call an unfinished add, with no drop on a full roster, a plan that needs none", async () => {
    const at = "2026-10-20T11:00:00.000Z";
    mount(CLASH, { steps: [{ id: "selected-1", type: "add", playerId: "3", at, effectiveAt: at, conditional: true, dependsOn: [] }] });
    await plans("DROP Early Star"); expect(shown()).toEqual(["Suggested drop Early Star", ["Early Star"], "Early Star"]);
  });
  it("keeps the name through the day turn's own recompute, and after a reload", async () => {
    mount(CLASH); await plans("DROP Early Star"); option(/drop Weak Holder/); await use(); await settle();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.setSystemTime(new Date("2026-10-20T07:01:06Z")); act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(shown()).toEqual(names("Weak Holder"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Recalculate" })).toBeNull()); await settle();
    expect(shown()).toEqual(names("Weak Holder"));
    cleanup(); render(<RosterScheduleOptimizer />); await waitFor(() => expect(shown()).toEqual(names("Weak Holder")), { timeout: 5000 });
  });
  it("belongs to its own week and its own account", async () => {
    const view = mount(CLASH).view; await plans("DROP Early Star"); option(/drop Weak Holder/); await use(); await settle();
    fireEvent.change(screen.getAllByLabelText("Through")[0], { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getAllByLabelText("From")[0], { target: { value: "2026-10-26" } }); await settle();
    expect(line() ?? "").not.toContain("Selected");
    fireEvent.click(screen.getByText("Current week", { selector: "button" })); await waitFor(() => expect(line()).toBe("Selected drop Weak Holder"));
    auth.user = { id: "someone-else" }; view.rerender(<RosterScheduleOptimizer />); await settle();
    expect(line()).toBeNull(); expect(tagged()).toEqual([]);
    auth.user = null; view.rerender(<RosterScheduleOptimizer />); await waitFor(() => expect(line()).toBe("Selected drop Weak Holder"));
  });
});

describe("the plan drawn on the week grid (TJ #322)", () => {
  const cells = () => within(plan()).getByRole("table", { name: "Lineup by position" });
  it("puts the empty Plan status by the choice, with the full explanation on focus", async () => {
    mount(CLASH); await plans("DROP Early Star");
    const note = within(plan()).getByRole("region", { name: "Chosen moves" });
    const full = "No moves chosen yet. Suggested moves aren't saved until you choose one.";
    const button = within(note).getByRole("button", { name: `Not saved yet. ${full}` });
    expect(button.textContent).toBe("Not saved yet");
    fireEvent.focus(button);
    expect(screen.getByRole("tooltip").textContent).toBe(full);
  });
  it("shows each move in the day's own cell, each day's net, and a running total that ends on the plan's", async () => {
    mount(CLASH); await plans("DROP Early Star");
    const add = within(cells()).getByRole("button", { name: /Useful Pickup, C, 2026-10-20\. Streaming spot: add 1 of 1, add Useful Pickup, drop Early Star, effective .* [AP]M/ });
    expect(add.textContent).toMatch(/^ADD 1\/1\+Pickup.*−Star.*3\.0$/); expect(add.title).toMatch(/^Add Useful Pickup vs SEA, drop Early Star, effective /);
    expect(within(cells()).getAllByRole("button", { name: /Useful Pickup, .*Streaming spot: held/ }).map(cell => cell.getAttribute("aria-label")!.match(/2026-10-\d\d/)![0])).toEqual(expect.arrayContaining(["2026-10-21", "2026-10-24"]));
    // Thursday and Friday his only slot is taken, so the folded bench names him.
    expect(within(cells()).getAllByText(/^Pickup (sits|off)$/)).toHaveLength(2);
    const last = [...within(cells()).getByRole("rowheader", { name: /then total so far/ }).closest("tr")!.querySelectorAll("td")].at(-1)!;
    expect(last.textContent).toContain(`Total so far ${within(plan()).getByRole("group", { name: "Plan against Hold" }).textContent!.match(/AGP \d+ → \d+ \((\+\d+)\)/)![1]} AGP`);
  });
  it("moves the grid, its drop and its totals together when another plan is picked, and opens on the chosen plan after a reload", async () => {
    mount(CLASH); await plans("DROP Early Star"); option(/drop Weak Holder/);
    expect(cells().textContent).toContain("−Holder"); expect(cells().textContent).not.toContain("−Star");
    await use(); await settle(); cleanup(); render(<RosterScheduleOptimizer />); fireEvent.click(screen.getAllByRole("button", { name: "Plan" })[0]);
    await plans("−Holder"); expect((within(plan()).getByRole("combobox", { name: "Plan. 1 spot (2)" }) as HTMLSelectElement).selectedOptions[0].text).toContain("selected");
  });
});
