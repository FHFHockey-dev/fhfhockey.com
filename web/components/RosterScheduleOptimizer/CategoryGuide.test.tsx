import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CategoryGuide as Guide } from "lib/rosterScheduleOptimizer/categoryGuidance";
import type { PlanEvaluation } from "lib/rosterScheduleOptimizer/planningTypes";
import { CategoryGuide } from "./CategoryGains";

afterEach(cleanup);
const guide = (over: Partial<Guide>): Guide => ({ key: "SHOTS_ON_GOAL", direction: "higher", ratio: false, multiplier: 1, state: "defend", reason: "ahead", decided: null, own: 168, opponent: 150,
  ownBanked: 96, opponentBanked: 104, lead: 18, checked: 0, changing: 0, missingPlayerId: null, swingPlayerId: null, ...over });
const show = (guides: Guide[], over = {}) => { const onFocus = vi.fn();
  render(<CategoryGuide guides={guides} provider="yahoo" focus={null} onFocus={onFocus} nameOf={id => id === "k" ? "Keeper" : id} {...over} />); return onFocus; };
const row = (name: string) => screen.getByRole("article", { name: `${name} guide` });

it.each<[string, Partial<Guide>, string, RegExp]>([
  ["which start", { state: "close", reason: "one_start", lead: 2, swingPlayerId: "k" }, "Close", /Ahead by 2\. One Keeper start could change it\./],
  ["which event", { key: "SAVE_PERCENTAGE", ratio: true, own: 0.91, opponent: 0.912, state: "close", reason: "one_event", lead: -0.002 }, "Close", /Behind by 0\.2 pts\. One save could change it\./],
  ["a chase", { state: "chase", reason: "plan_catches_up", lead: -9, checked: 64, changing: 6 }, "Chase", /Behind by 9\. 6 of 64 swaps checked catch up\./],
  ["a concession", { state: "concede", reason: "best_case_short", lead: -90 }, "Concede", /generous best case.*falls short/],
  ["unproven", { state: "unknown", reason: "behind_unproven", lead: -30, checked: 5 }, "Not clear", /None of the 5 swaps checked catches up, but others might\./],
  ["an unknown start chance", { key: "SAVES_GOALIE", state: "unknown", reason: "goalie_chance_unknown", own: null, lead: null, missingPlayerId: "k" }, "Not clear", /Keeper's chance of starting isn't known, so your total isn't either\./],
  ["a decided category", { state: "defend", reason: "already_settled", decided: "won" }, "Won", /already past their total/],
])("says %s", (_, over, state, text) => {
  show([guide(over)]);
  const card = screen.getByRole("article");
  expect(within(card).getByText(state)).toBeTruthy();
  expect(card.textContent).toMatch(text);
  // Every category stays open to work on, conceded or decided ones included.
  expect(within(card).getByRole("button", { name: /^Rank swaps for / })).toBeTruthy();
});
it("explains a missing Yahoo projection once, shows the score so far, and still offers manual focus", () => {
  const missing = { state: "unknown" as const, reason: "opponent_remaining_missing" as const, opponent: null, lead: null };
  const onFocus = show([guide(missing), guide({ ...missing, key: "HITS" })]);
  expect(screen.getAllByText(/Yahoo doesn't give your opponent's rest-of-week projection/)).toHaveLength(1);
  expect(screen.queryByText("Not clear")).toBeNull();
  expect(row("SOG").textContent).toContain("So far 96 v 104");
  expect(row("SOG").textContent).toContain("Your projected total: 168.");
  fireEvent.click(within(row("HIT")).getByRole("button", { name: "Rank swaps for HIT" }));
  expect(onFocus).toHaveBeenCalledWith("HITS");
});
it("puts what to act on first and decided categories last, with the selected plan's change", () => {
  show([guide({ key: "GOALS", decided: "won" }), guide({ key: "HITS" }), guide({ state: "chase", reason: "plan_catches_up", lead: -9 })],
    { plan: { categoryResults: [{ key: "SHOTS_ON_GOAL", own: 179 }] } as unknown as PlanEvaluation });
  expect(screen.getAllByRole("article").map(card => card.getAttribute("aria-label"))).toEqual(["SOG guide", "HIT guide", "G guide"]);
  expect(row("SOG").textContent).toContain("With your plan: 179 (+11).");
});
