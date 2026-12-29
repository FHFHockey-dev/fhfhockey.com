import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MoveCheck } from "lib/rosterScheduleOptimizer/planCheck";
import type { NextDrop } from "lib/rosterScheduleOptimizer/nextDrop";
import type { PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import TrySwap, { trialGrid } from "./TrySwap";

afterEach(cleanup);
const step = (id: string, playerId: string, dropPlayerId: string | undefined, day: string): PlanStep => ({ id, type: "add", playerId, dropPlayerId, at: `${day}T15:00:00Z`, effectiveAt: `${day}T15:00:00Z`, conditional: true, dependsOn: [] });
const dates = ["2026-10-05", "2026-10-06", "2026-10-07"], day = (date: string) => ({ date, netGames: 0, netPoints: 0, benched: [], displaced: [], partial: [], totalGames: 0, totalPoints: 0, totalPartial: [] });
const facts = { days: dates.map(day), drops: {}, assignments: [], partial: [], hold: {}, plan: {} } as unknown as NonNullable<MoveCheck["facts"]>;
const next: NextDrop = { playerId: "m", pointsLeft: 4.2, source: "fewest" };
const good: MoveCheck = { usable: true, reason: null, netGames: 2, netPoints: 3.5, meetsGoalieMinimum: true, facts, next };
const names: Record<string, string> = { n: "New Center", o: "Old Center", m: "Mid Wing" };
const swap = { steps: [step("s", "n", "o", "2026-10-06")], canUse: true };
const week = { dates, timeZone: "America/New_York", pointsLeague: true, partialText: () => null, limitAt: () => 4, claims: () => false };
const ask = { weekPlan: [step("w", "x", "o", "2026-10-06")], chosen: [] };
const show = (over: Partial<Parameters<typeof TrySwap>[0]> = {}) => { const props = { ...week, trial: swap, ask, objective: "outcome" as const, check: vi.fn(async () => good as MoveCheck | null), nameOf: (id: string) => names[id], chosen: 0, unavailable: null, onUse: vi.fn(), onStop: vi.fn(), onNext: vi.fn(), grid: vi.fn(() => <p>week grid</p>), ...over };
  render(<TrySwap {...props} />); return props; };
const settle = () => act(async () => { await Promise.resolve(); });
const use = () => screen.queryByRole("button", { name: /^Choose this move/ }) as HTMLButtonElement | null;
const says = () => screen.getByRole("region", { name: "Preview" }).textContent!;
const result = (over: Partial<MoveCheck>) => ({ check: vi.fn(async () => ({ ...good, ...over }) as MoveCheck | null) });

it("shows the swap in the week against holding and chooses nothing by itself", async () => {
  const props = show(); expect(screen.queryByText("week grid")).toBeNull(); expect(says()).toContain("PREVIEW, not saved"); expect(says()).toContain("Working out the week with this move…"); await settle();
  expect(props.check).toHaveBeenCalledWith({ steps: swap.steps, objective: "outcome", preview: ask });
  expect(screen.getByRole("status").textContent).toBe("New Center in from Tue, Oct 6, Old Center out. The other days are worked out again. Your plan hasn't changed.");
  expect(says()).toContain("What changes: +3.5 pts, +2 starts, compared with making no moves.");
  expect(screen.getByText("week grid")).toBeTruthy(); expect(props.onUse).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Go back" })); expect(props.onStop).toHaveBeenCalledOnce(); expect(props.onUse).not.toHaveBeenCalled();
  fireEvent.click(use()!); expect(props.onUse).toHaveBeenCalledOnce();
});
it("says that using it replaces the moves already chosen", async () => {
  show({ chosen: 1 }); await settle();
  expect(screen.getByText("Choosing it replaces the move you chose earlier. Undo brings it back.")).toBeTruthy();
  cleanup();
  show({ chosen: 2 }); await settle();
  expect(screen.getByText("Choosing it replaces the 2 moves you chose earlier. Undo brings them back.")).toBeTruthy();
});
it("shows a swap its card won't let you choose, with the button off and a reason", async () => {
  show({ trial: { ...swap, canUse: false } }); await settle(); expect(screen.getByText("week grid")).toBeTruthy(); expect(use()!.disabled).toBe(true); expect(screen.getByText(/Its card in Best Fit says why/)).toBeTruthy();
  cleanup(); show({ unavailable: "Adds left are unknown." }); await settle(); expect(use()!.disabled).toBe(true); expect(screen.getByText("Adds left are unknown.")).toBeTruthy();
});
it.each([["can't be checked", null, /can't be checked right now/], ["breaks a rule", { ...good, usable: false, facts: undefined }, /breaks a league rule/]] as const)("offers nothing when it %s", async (_name, result, text) => {
  const props = show({ check: vi.fn(async () => result as MoveCheck | null) }); await settle(); expect(screen.getByText(text)).toBeTruthy(); expect(use()).toBeNull(); expect(props.grid).not.toHaveBeenCalled(); expect(says()).not.toContain("Next drop");
});
it("never leaves the week empty: the plain one stands until the move is worked out, and stays when it can't be shown", async () => {
  const plain = <p>plain week</p>; show({ plain }); expect(screen.getByText("plain week")).toBeTruthy(); await settle(); expect(screen.queryByText("plain week")).toBeNull(); expect(screen.getByText("week grid")).toBeTruthy();
  for (const answer of [null, { ...good, usable: false, facts: undefined }]) { cleanup(); show({ plain, check: vi.fn(async () => answer as MoveCheck | null) }); await settle(); expect(screen.getByText("plain week")).toBeTruthy(); }
});
it("brings the added player into view beside the box, but doesn't move a page whose box took the keyboard", async () => {
  const seen = vi.fn(), grid = () => <p data-move="" ref={node => { if (node) node.scrollIntoView = seen; }}>added player</p>;
  show({ grid }); expect(seen).not.toHaveBeenCalled(); await settle(); expect(seen).toHaveBeenCalledExactlyOnceWith({ block: "nearest" }); cleanup(); seen.mockClear(); show({ grid, focusBox: true }); await settle(); expect(seen).not.toHaveBeenCalled();
});
it("draws each pickup from the day he counts until a later move drops him", () => {
  const grid = trialGrid([step("s", "n", "o", "2026-10-05"), step("t", "x", "n", "2026-10-07")], facts, week);
  expect(dates.map(date => [...grid.streamers.get(date)!.keys()])).toEqual([["n"], ["n"], ["x"]]); expect(grid.moves.get("2026-10-07")![0]).toMatchObject({ playerId: "x", dropPlayerId: "n", number: 2, limit: 4 });
});

it("blames the missing answer, not a league rule, when one is missing", async () => {
  show({ ...result({ usable: false, facts: undefined, next: undefined }), unavailable: "Say when adds count." }); await settle(); expect(says()).toContain("This move can't be shown yet. Say when adds count."); expect(says()).not.toContain("breaks a league rule");
});
it("shows the week while the adds left are unknown, but the move can't be used", async () => {
  show(result({ usable: false, budgetUnknown: true })); await settle(); expect(screen.getByText("week grid")).toBeTruthy(); expect(use()!.disabled).toBe(true); expect(says()).toContain("Adds left for these dates are unknown."); expect(says()).toContain("Next drop after that: Mid Wing");
});
it("a move for a later day in Today is only shown: Full Week is where it's chosen", async () => {
  show({ trial: { ...swap, canUse: false, later: true } }); await settle(); expect(screen.getByText("week grid")).toBeTruthy(); expect(use()).toBeNull(); expect(says()).toContain("To choose it, press Full Week in Best Fit."); expect(says()).not.toContain("Its card in Best Fit says why");
});
it("names every part of a move", async () => {
  const at = "2026-10-07T15:00:00Z", base = { at, effectiveAt: at, conditional: true, dependsOn: [] };
  show({ trial: { canUse: true, steps: [{ ...base, id: "r", type: "reserve", playerId: "m", reservePosition: "IR" }, { ...base, id: "a", type: "add", playerId: "n" }, { ...base, id: "d", type: "drop", playerId: "o" }] } }); await settle();
  expect(screen.getByRole("status").textContent).toContain("Mid Wing to IR; New Center in from Wed, Oct 7, nobody out; Old Center out from Wed, Oct 7. The other days");
});
it("colours a loss as a loss, keeps the goalie minimum's words and leaves points out of a category league", async () => {
  show(result({ netPoints: -0.6, netGames: -1, facts: { ...facts, conditional: true } })); await settle(); expect(says()).toContain("−0.6 pts if you reach your goalie minimum, −1 start"); expect(within(screen.getByRole("region", { name: "Preview" })).getByText("−0.6 pts").dataset.sign).toBe("down");
  cleanup(); show({ pointsLeague: false }); await settle(); expect(says()).toContain("What changes: +2 starts, compared"); expect(says()).not.toContain("pts,");
  cleanup(); show(result({ netPoints: null })); await settle(); expect(says()).toContain("What changes: points unknown, +2 starts");
});

it.each<[string, NextDrop | undefined, string]>([
  ["the week plan's next one", { playerId: "m", pointsLeft: 5.4, source: "plan" }, "Next drop after that: Mid Wing, 5.4 pts left, as in the suggested week plan."],
  ["the fewest points", next, "Next drop after that: Mid Wing, 4.2 pts left, the fewest on your roster by then."],
  ["the fewest starts, without points", { ...next, pointsLeft: null }, "Next drop after that: Mid Wing, the fewest starts left on your roster by then."],
  ["who is protected", { ...next, spared: { playerId: "n", pointsLeft: 3.6, until: { gameId: "g", date: "2026-10-07" } } }, "New Center would have fewer, 3.6, but is protected until the first game for you, on Wed, Oct 7."],
  ["who is protected without a first start yet", { ...next, spared: { playerId: "n", pointsLeft: null, until: null } }, "New Center would have fewer, but is protected while a game is left to play."],
  ["a pickup out of every game", { playerId: "n", pointsLeft: 0, source: "fewest", because: "out_of_every_game" }, "Next drop after that: New Center, just added, but confirmed out of every game left this week."],
  ["the only one who may go", { playerId: "n", pointsLeft: 3.6, source: "only_one", until: { gameId: "g", date: "2026-10-07" } }, "Next drop after that: New Center, 3.6 pts left. Just added, but nobody else may be dropped."],
  ["no adds left", { playerId: null, reason: "no_adds" }, "Next drop: none, this move uses your last add."],
  ["nobody", { playerId: null, reason: "nobody" }, "Next drop: none, nobody on your roster may be dropped by then."],
])("names the next drop: %s", async (_name, drop, text) => { const props = show(result({ next: drop })); await settle(); expect(says()).toContain(text); expect(props.onNext).toHaveBeenLastCalledWith(drop); });
it("takes the next drop back when it goes, or when another move is shown", async () => {
  const props = { ...week, ask, objective: "outcome" as const, check: vi.fn(async () => good as MoveCheck | null), nameOf: (id: string) => names[id], chosen: 0, unavailable: null, onUse: vi.fn(), onStop: vi.fn(), onNext: vi.fn(), grid: () => null };
  const { rerender, unmount } = render(<TrySwap {...props} trial={swap} />); await settle(); expect(props.onNext).toHaveBeenLastCalledWith(next); rerender(<TrySwap {...props} trial={{ ...swap }} />); expect(props.onNext).toHaveBeenLastCalledWith(undefined); await settle(); unmount(); expect(props.onNext).toHaveBeenLastCalledWith(undefined);
});
it("stands where the page puts it, and takes the keyboard there when asked", async () => {
  const slot = document.body.appendChild(document.createElement("div")); show({ slot, focusBox: true }); await settle(); const box = within(slot).getByRole("region", { name: "Preview" }); expect(document.activeElement).toBe(box); expect(slot.textContent).not.toContain("week grid"); expect(screen.getByText("week grid")).toBeTruthy(); cleanup(); slot.remove();
  show({ slot: null }); await settle(); expect(document.activeElement).toBe(document.body);
});
