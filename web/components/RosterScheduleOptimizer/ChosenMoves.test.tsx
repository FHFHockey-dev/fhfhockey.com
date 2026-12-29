import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import ChosenMoves, { isChosen, SUGGESTED_NOT_SAVED } from "./ChosenMoves";

afterEach(cleanup);
const add = (playerId: string, dropPlayerId?: string, day = "2026-10-15"): PlanStep => ({ id: `${playerId}-${day}`, type: "add", playerId, ...(dropPlayerId ? { dropPlayerId } : {}), at: `${day}T07:00:00Z`, effectiveAt: `${day}T07:00:00Z`, conditional: true, dependsOn: [] });
const show = (over: Partial<Parameters<typeof ChosenMoves>[0]> = {}) => { const takeBack = vi.fn(); render(<ChosenMoves steps={[]} nameOf={id => id.toUpperCase()} stored={null} over={false} takeBack={takeBack} {...over} />); return { takeBack, text: () => screen.getByRole("region", { name: "Chosen moves" }).textContent }; };

it("says that nothing is chosen, and that a suggestion isn't saved", () => { expect(show().text()).toBe(`No moves chosen yet. ${SUGGESTED_NOT_SAVED}`); expect(screen.queryByRole("button")).toBeNull(); });
it.each([[true, "CHOSEN, saved on this device"], [false, "CHOSEN, not saved"], [null, "CHOSEN"]])("tells a chosen move from a suggested one, and only says saved when it is (%s)", (stored, tag) => {
  const { takeBack, text } = show({ steps: [add("juhl", "whitcombe")], stored }); expect(text()).toBe(`${tag}Add JUHL, drop WHITCOMBE, from Thu, Oct 15.Take it back`); fireEvent.click(screen.getByRole("button", { name: "Take it back" })); expect(takeBack).toHaveBeenCalledOnce();
});
it("lists several moves in the order they take effect, each in full", () => {
  const { text } = show({ stored: true, steps: [add("late", undefined, "2026-10-17"), { ...add("hurt"), type: "reserve", reservePosition: "IR" }, { ...add("out"), type: "drop" }, add("juhl", "whitcombe")] });
  expect(text()).toBe("CHOSEN, saved on this deviceMove HURT to IR, from Thu, Oct 15.Drop OUT, from Thu, Oct 15.Add JUHL, drop WHITCOMBE, from Thu, Oct 15.Add LATE, from Sat, Oct 17.Take them back");
});
it("on a week that is over it still shows what was chosen, and nothing can be taken back", () => { const { text } = show({ steps: [add("juhl", "whitcombe")], stored: true, over: true }); expect(text()).toBe("CHOSEN, saved on this deviceAdd JUHL, drop WHITCOMBE, from Thu, Oct 15."); expect(screen.queryByRole("button")).toBeNull(); });
it("a card is the chosen move only with the same add and the same drop", () => {
  const chosen = [add("juhl", "whitcombe"), add("moen")]; expect(isChosen([add("juhl", "whitcombe", "2026-10-16")], chosen)).toBe(true); expect(isChosen([add("juhl", "farnholt")], chosen)).toBe(false); expect(isChosen([add("juhl")], chosen)).toBe(false); expect(isChosen([add("moen")], chosen)).toBe(true); expect(isChosen([], chosen)).toBe(false);
});
