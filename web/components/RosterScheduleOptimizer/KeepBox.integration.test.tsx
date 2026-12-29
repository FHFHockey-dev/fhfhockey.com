// Keep on the page (TJ, December 28, 2026): a kept player is named as a drop nowhere, and an old plan keeps nobody.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, savedIntent } from "./pointsPage.fixture";

vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: null, teams: [] }) }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(), useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

const FULL = { stats: { GOALS: 2, ASSISTS: 0 }, ownership: 10, benchStats: { GOALS: 1, ASSISTS: 0 }, pickup: "full roster" as const };
const box = (kind: "Keep" | "Drop", name: string) => screen.getByRole("checkbox", { name: `${kind} ${name}` }) as HTMLInputElement;
const browser = () => screen.getByRole("region", { name: "Candidate browser" }), swaps = () => within(browser()).queryAllByRole("button", { name: /^Preview this move/ }).map(button => button.getAttribute("aria-label")!);
const line = () => screen.queryByText(/^(Selected|Suggested) drop$/)?.closest("p")!.textContent ?? "", settled = (test: () => void) => waitFor(test, { timeout: 4000 });

describe("the Keep box", () => {
  it("takes a player out of every suggestion: My Roster, Best Fit with its other drop, the week plan, the line on top and Preview", async () => {
    await mount(FULL); await settled(() => expect(swaps().length).toBeGreaterThan(0)); const first = swaps()[0].match(/, (.*) out$/)![1], other = first === "Synthetic player" ? "Benched player" : "Synthetic player"; expect(line()).not.toBe("");
    fireEvent.click(box("Keep", first)); expect(box("Keep", first).checked).toBe(true);
    await settled(() => { expect(swaps().length).toBeGreaterThan(0); expect(swaps().every(name => name.includes(`${other} out`))).toBe(true); expect(line()).toContain(other); });
    expect(line()).not.toContain(first); expect(browser().textContent).not.toContain(`drop ${first}`); expect(screen.queryByRole("group", { name: "Next step" })?.textContent ?? "").not.toContain(`drop ${first}`); fireEvent.click(screen.getByRole("button", { name: "Plan" })); expect(document.getElementById("rso-plan-details")!.textContent).not.toContain(`DROP ${first}`);
    fireEvent.click(within(browser()).getAllByRole("button", { name: /^Preview this move/ })[0]); const preview = await screen.findByRole("region", { name: "Preview" }); await settled(() => expect(preview.textContent).toContain("Next drop")); expect(preview.textContent).not.toContain(`Next drop after that: ${first}`);
  });
  it("with everybody kept no swap drops anybody, and unticking gives the old suggestion back", async () => {
    await mount(FULL); await settled(() => expect(swaps().length).toBeGreaterThan(0)); const before = swaps(); fireEvent.click(box("Keep", "Synthetic player")); fireEvent.click(box("Keep", "Benched player")); await settled(() => { expect(swaps()).toEqual([]); expect(line()).toBe(""); });
    fireEvent.click(box("Keep", "Synthetic player")); fireEvent.click(box("Keep", "Benched player")); await settled(() => expect(swaps()).toEqual(before));
  });
  it("is stored beside the players left out, says that it changes the plan, and excludes Drop", async () => {
    await mount(FULL); expect(box("Keep", "Synthetic player").closest("label")!.title).toMatch(/changes your plan/); fireEvent.click(box("Drop", "Synthetic player")); expect(box("Drop", "Synthetic player").checked).toBe(true); fireEvent.click(box("Keep", "Synthetic player"));
    expect([box("Keep", "Synthetic player").checked, box("Drop", "Synthetic player").checked]).toEqual([true, false]); await settled(() => expect(savedIntent()).toMatchObject({ excludedPlayerIds: ["rso:keep:7"], protectedPlayerIds: [] }));
    fireEvent.click(box("Drop", "Synthetic player")); expect([box("Keep", "Synthetic player").checked, box("Drop", "Synthetic player").checked]).toEqual([false, true]); await settled(() => expect(savedIntent().excludedPlayerIds).toEqual([]));
  });
  it("starts unticked for everyone, and has no box for a player the league won't let go", async () => { await mount({ ...FULL, undroppable: true }); expect(screen.queryByRole("checkbox", { name: "Keep Synthetic player" })).toBeNull(); expect(box("Keep", "Benched player").checked).toBe(false); });
});

it("every place that plans gets the kept players: none reads the stored intent", () => {
  const page = readFileSync(join(__dirname, "RosterScheduleOptimizer.tsx"), "utf8");
  for (const call of ["useRosterPlanning(planningSnapshot, ", "reconcileIntent(currentSnapshot, ", "contributionLedger(snapshot, result?.selected ?? null, ", "lineupGapReport(snapshot, ", "nextWithin(snapshot, ", "dropEligible(player, "]) { expect(page.split(call), call).toHaveLength(2); expect(page.split(call)[1].slice(0, 10), call).toBe("planIntent"); }
  for (const part of ["<CompactSchedule", "<CandidateBrowser"]) expect(page.slice(page.indexOf(part)).match(/ intent=\{(.*?)\}/)![1], part).toBe("planIntent");
  // What may still read the stored one: the boxes, the chosen moves, storing and comparing plans.
  expect([...page.matchAll(/workspace\.intent\.(protectedPlayerIds|excludedPlayerIds)/g)].length).toBeLessThanOrEqual(4);
});
