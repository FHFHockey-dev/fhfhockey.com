// What is chosen, over every view of the week (AC and RC, December 29, 2026): in each view, one total, and "saved" after a reload only if it is.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { mount, savedIntent } from "./pointsPage.fixture";

vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: null, teams: [] }) }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(), useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
const width = window.innerWidth; beforeEach(() => { Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true }); });
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); Object.defineProperty(window, "innerWidth", { value: width, configurable: true }); });

const NONE = "No moves chosen yet. Suggested moves aren't saved until you choose one.", settled = (test: () => void) => waitFor(test, { timeout: 4000 });
const strips = () => screen.queryAllByRole("region", { name: "Chosen moves" }).map(node => node.textContent!), browser = () => screen.getByRole("region", { name: "Candidate browser", hidden: true });
const view = (name: string) => fireEvent.click(within(screen.getByRole("group", { name: "Schedule view" })).getByRole("button", { name }));
const VIEWS = ["Streaming itinerary", "Show lineup by player", "Plan", "By position"];
const page = () => mount({ stats: { GOALS: 2, ASSISTS: 0 }, ownership: 10, benchStats: { GOALS: 1, ASSISTS: 0 }, pickup: "full roster" });
async function choose() {
  fireEvent.click((await screen.findAllByRole("button", { name: /^Confirm/ }))[0]); const button = () => within(browser()).getAllByRole("button", { name: /^Choose this move: Useful pickup in/, hidden: true })[0] as HTMLButtonElement;
  await settled(() => expect(button().disabled).toBe(false)); fireEvent.click(button()); await settled(() => expect(savedIntent().steps).toHaveLength(1));
}

it("stands once over every view of the week, before and after choosing, and never during Preview", async () => {
  await page(); await settled(() => expect(strips()).toEqual([NONE]));
  for (const name of VIEWS) {
    view(name);
    expect([name, strips()]).toEqual([name, [name === "Plan" ? "Not saved yet" : NONE]]);
    if (name === "Plan") expect(screen.getByRole("button", { name: `Not saved yet. ${NONE}` })).toBeTruthy();
  }
  fireEvent.click(within(browser()).getAllByRole("button", { name: /^Preview this move: Useful pickup in/ })[0]); await screen.findByRole("region", { name: "Preview" }); expect(strips()).toEqual([]); fireEvent.click(screen.getByRole("button", { name: "Go back" }));
  await choose(); for (const name of VIEWS) { view(name); await settled(() => { expect(strips()).toHaveLength(1); expect(strips()[0], name).toMatch(/^CHOSEN, saved on this deviceAdd Useful pickup, drop /); }); }
  fireEvent.click(screen.getByRole("button", { name: "Take it back" })); await settled(() => expect(strips()).toEqual([NONE]));
});
it("on a phone it stands in the view that opens first", async () => {
  Object.defineProperty(window, "innerWidth", { value: 390, configurable: true }); await page(); cleanup(); render(<RosterScheduleOptimizer />); expect(screen.getByRole("button", { name: "Streaming itinerary" }).getAttribute("aria-pressed")).toBe("true"); await settled(() => expect(strips()).toEqual([NONE]));
});
it("once a move is chosen, the week's own totals of the plan without moves are out, and back after taking it back", async () => {
  await page(); expect(await screen.findByLabelText("Lineup comparison")).toBeTruthy(); await choose(); await settled(() => expect(screen.queryByLabelText("Lineup comparison")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Take it back" })); expect(await screen.findByLabelText("Lineup comparison")).toBeTruthy();
});
it("after a reload says saved again, because the move is in storage as it is on the page", async () => {
  await page(); await choose(); const before = JSON.stringify(savedIntent()); cleanup(); render(<RosterScheduleOptimizer />);
  await settled(() => expect(strips()[0]).toMatch(/^CHOSEN, saved on this deviceAdd Useful pickup/)); expect(JSON.stringify(savedIntent())).toBe(before);
});
it("after a reload claims nothing when storage can't be read back", async () => {
  await page(); await choose(); cleanup(); const own = Object.keys(localStorage).filter(key => key.includes(":context:") && !key.endsWith(":undo") && JSON.parse(localStorage.getItem(key)!).intent.steps.length); expect(own).toHaveLength(1);
  // The page opens from the last-opened copy; the week's own record can't be read, and nothing can be written.
  const get = Storage.prototype.getItem; vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) { return key === own[0] ? null : get.call(this, key); }); vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  render(<RosterScheduleOptimizer />); await settled(() => expect(strips()[0]).toMatch(/^CHOSEN/)); await new Promise(resolve => setTimeout(resolve, 600)); expect(strips()[0]).not.toContain("saved on this device");
});
