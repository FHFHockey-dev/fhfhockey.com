import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import UnpricedStarts from "./UnpricedStarts";

afterEach(cleanup);
const missing = { cause: "not_in_lineup" as const, short: "Not in projected lineup", text: "Not in the team's projected lineup, so points aren't counted." };

it("names each player and date the projected points leave out, with the cause (TJ #331)", () => {
  render(<UnpricedStarts starts={[{ playerId: "a", dates: ["2026-11-23", "2026-11-25"], missing }, { playerId: "b", dates: ["2026-11-24"], missing: { ...missing, short: "No goalie losses" } }]} nameOf={id => ({ a: "Sidney Crosby", b: "Carey Price" })[id]!} />);
  expect(screen.getByText("Projected points leave out 2 players").tagName).toBe("SUMMARY");
  expect(screen.getAllByRole("listitem", { hidden: true }).map(row => row.textContent)).toEqual([
    "Sidney Crosby · Nov 23, Nov 25 · Not in projected lineup", "Carey Price · Nov 24 · No goalie losses"]);
  expect(screen.getByText("These starts still count as active games.")).toBeTruthy();
});
it("names a scored stat nothing projects, with or without missing starts", () => {
  const { rerender } = render(<UnpricedStarts starts={[]} nameOf={id => id} without="We don't project goalie losses, so projected points may be too high." />);
  expect(screen.getByText("We don't project goalie losses, so projected points may be too high.")).toBeTruthy();
  rerender(<UnpricedStarts starts={[{ playerId: "a", dates: ["2026-11-23"], missing }]} nameOf={id => id} without="We don't project goalie losses, so projected points may be too high." />);
  expect(screen.getByText(/These starts still count as active games\. We don't project goalie losses, so projected points may be too high\./)).toBeTruthy();
});
it("shows nothing when every start has a projection", () => {
  expect(render(<UnpricedStarts starts={[]} nameOf={id => id} />).container.innerHTML).toBe("");
});
