import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PlanCheck } from "lib/rosterScheduleOptimizer/planning";
import type { PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import TrySwap, { trialGrid } from "./TrySwap";

afterEach(cleanup);
const step = (id: string, playerId: string, dropPlayerId: string | undefined, day: string): PlanStep => ({ id, type: "add", playerId, dropPlayerId, at: `${day}T15:00:00Z`, effectiveAt: `${day}T15:00:00Z`, conditional: true, dependsOn: [] });
const dates = ["2026-10-05", "2026-10-06", "2026-10-07"], day = (date: string) => ({ date, netGames: 0, netPoints: 0, benched: [], displaced: [], partial: [], totalGames: 0, totalPoints: 0, totalPartial: [] });
const facts = { days: dates.map(day), drops: {}, assignments: [], partial: [], hold: {}, plan: {} } as unknown as NonNullable<PlanCheck["facts"]>;
const good: PlanCheck = { usable: true, reason: null, netGames: 2, netPoints: 3.5, meetsGoalieMinimum: true, facts };
const names: Record<string, string> = { n: "New Center", o: "Old Center" };
const swap = { steps: [step("s", "n", "o", "2026-10-06")], canUse: true };
const week = { dates, timeZone: "America/New_York", pointsLeague: true, partialText: () => null, limitAt: () => 4, claims: () => false };
const show = (over: Partial<Parameters<typeof TrySwap>[0]> = {}) => { const props = { ...week, trial: swap, objective: "outcome" as const, check: vi.fn(async () => good as PlanCheck | null), nameOf: (id: string) => names[id], chosen: 0, unavailable: null, onUse: vi.fn(), onStop: vi.fn(), grid: vi.fn(() => <p>week grid</p>), ...over };
  render(<TrySwap {...props} />); return props; };
const settle = () => act(async () => { await Promise.resolve(); });
const use = () => screen.queryByRole("button", { name: "Use this swap" }) as HTMLButtonElement | null;

it("shows the swap in the week against holding and chooses nothing by itself", async () => {
  const props = show(); expect(screen.queryByText("week grid")).toBeNull(); await settle();
  expect(props.check).toHaveBeenCalledWith({ steps: swap.steps, objective: "outcome" });
  expect(screen.getByRole("status").textContent).toBe("Trying: add New Center, drop Old Center. Against holding your roster: +2 AGP, +3.5 FPts. Your plan hasn't changed.");
  expect(screen.getByText("week grid")).toBeTruthy(); expect(props.onUse).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Stop trying" })); expect(props.onStop).toHaveBeenCalledOnce(); expect(props.onUse).not.toHaveBeenCalled();
  fireEvent.click(use()!); expect(props.onUse).toHaveBeenCalledOnce();
});
it("says that using it replaces the moves already chosen", async () => { show({ chosen: 2 }); await settle(); expect(screen.getByText(/replaces the 2 moves you chose earlier\. Undo brings them back/)).toBeTruthy(); });
it("shows a swap its card won't let you choose, with the button off and a reason", async () => {
  show({ trial: { ...swap, canUse: false } }); await settle(); expect(screen.getByText("week grid")).toBeTruthy(); expect(use()!.disabled).toBe(true); expect(screen.getByText(/Its card in Best Fit says why/)).toBeTruthy();
  cleanup(); show({ unavailable: "Adds left are unknown." }); await settle(); expect(use()!.disabled).toBe(true); expect(screen.getByText("Adds left are unknown.")).toBeTruthy();
});
it.each([["can't be checked", null, /can't be checked right now/], ["breaks a rule", { ...good, usable: false, facts: undefined }, /breaks a league rule/]] as const)("offers nothing when it %s", async (_name, result, text) => {
  const props = show({ check: vi.fn(async () => result as PlanCheck | null) }); await settle(); expect(screen.getByText(text)).toBeTruthy(); expect(use()).toBeNull(); expect(props.grid).not.toHaveBeenCalled();
});
it("draws each pickup from the day he counts until a later move drops him", () => {
  const grid = trialGrid([step("s", "n", "o", "2026-10-05"), step("t", "x", "n", "2026-10-07")], facts, week);
  expect(dates.map(date => [...grid.streamers.get(date)!.keys()])).toEqual([["n"], ["n"], ["x"]]); expect(grid.moves.get("2026-10-07")![0]).toMatchObject({ playerId: "x", dropPlayerId: "n", number: 2, limit: 4 });
});
