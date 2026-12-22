import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import HealthyReserveAlert from "./HealthyReserveAlert";

afterEach(cleanup);
const names: Record<string, string> = { d: "Back Healthy", e: "Hurt Wing", f: "Fresh Legs", g: "Third Man" };
const nameOf = (id: string) => names[id] ?? id;

describe("Healthy reserve alert", () => {
  it("names the healthy IR player, explains the add blockage and shows the gain from activating him", () => {
    const onSelect = vi.fn();
    render(<HealthyReserveAlert nameOf={nameOf} onSelect={onSelect} reserves={[{ playerId: "d", position: "IR", slotEligible: false,
      activation: { swapPlayerId: null, projectedPoints: 6.25, activeGames: 2 } }]} />);
    const alert = screen.getByRole("alert", { name: "Healthy players in IR" });
    expect(alert.textContent).toContain("Healthy player in IR");
    expect(alert.textContent).toContain("Back Healthy is in your IR spot, but Yahoo lists no injury.");
    expect(alert.textContent).toContain("Yahoo no longer lists him for IR, so additions are blocked until that reserve position is resolved. Your existing active lineup can still score.");
    expect(alert.textContent).toContain("Move him to an open bench or active spot.");
    expect(screen.getByText("+6.3 projected pts · +2 active games this week").dataset.known).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Back Healthy" }));
    expect(onSelect).toHaveBeenCalledWith("d");
  });

  it("suggests the swap, or a drop when no spot opens, and never invents a gain", () => {
    const { rerender } = render(<HealthyReserveAlert nameOf={nameOf} reserves={[{ playerId: "d", position: "IR+", slotEligible: true,
      activation: { swapPlayerId: "e", projectedPoints: null, activeGames: null } }]} />);
    expect(screen.getByRole("alert").textContent).toContain("Swap him with Hurt Wing (Yahoo lists Hurt Wing for IR+).");
    expect(screen.getByRole("alert").textContent).not.toContain("illegal");
    expect(screen.getByText("Gain unknown until the lineup passes the rule check").dataset.known).toBe("false");
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[{ playerId: "d", position: "IR", slotEligible: false,
      activation: { swapPlayerId: null, projectedPoints: null, activeGames: 0 } }]} />);
    expect(screen.getByText("No added active games this week").dataset.known).toBe("false");
    expect(screen.queryByText(/No projected gain/)).toBeNull();
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[{ playerId: "d", position: "IR", slotEligible: false, activation: null }]} />);
    expect(screen.getByRole("alert").textContent).toContain("No roster spot is open: drop a player or move an injured one to IR to activate him.");
    expect(screen.queryByText(/projected pts|Gain unknown|active games/)).toBeNull();
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[]} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // TJ 2026-10-25: rank competing healthy reserves by projected gain and say how many fit.
  it("says only the best can be activated when spots run out, and keeps unknown gains' own wording", () => {
    const f = { playerId: "f", position: "IR+" as const, slotEligible: false, activation: { swapPlayerId: null, projectedPoints: 10, activeGames: 2 } };
    const d = { playerId: "d", position: "IR" as const, slotEligible: false, activation: null };
    const { rerender } = render(<HealthyReserveAlert nameOf={nameOf} reserves={[f, d]} />);
    expect(screen.getByText("Only one can be activated: best is Fresh Legs (+10 pts).")).toBeTruthy();
    const g = { playerId: "g", position: "IR" as const, slotEligible: true, activation: { swapPlayerId: "e", projectedPoints: null, activeGames: null } };
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[f, g, d]} />);
    expect(screen.getByText("Can be activated: Fresh Legs (+10 pts alone) and Third Man.")).toBeTruthy();
    expect(screen.queryByText(/best/)).toBeNull();
    expect(screen.getByText("Gain unknown until the lineup passes the rule check")).toBeTruthy();
    // Each figure is that player's gain alone; the set's joint gain is its own total, not their sum (Astra PR4).
    const together = { projectedPoints: 12, activeGames: 3 };
    const h = { ...g, activation: { swapPlayerId: "e", projectedPoints: 4, activeGames: 1 }, together };
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[{ ...f, together }, h, d]} />);
    expect(screen.getByText("Only 2 can be activated: best are Fresh Legs (+10 pts alone) and Third Man (+4 pts alone); together +12 pts.")).toBeTruthy();
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[f, g]} />);
    expect(screen.queryByText(/can be activated/i)).toBeNull();
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[d]} />);
    expect(screen.queryByText(/can be activated/i)).toBeNull();
  });

  it("adds a soft note, never a warning, for a DTD player in IR+ whose team plays today", () => {
    const { rerender } = render(<HealthyReserveAlert nameOf={nameOf} reserves={[]} dtd={["e"]} />);
    expect(screen.getByRole("note").textContent).toBe("Hurt Wing: DTD in IR+ — may play; consider activating if you have a spot.");
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[{ playerId: "d", position: "IR", slotEligible: false, activation: null }]} dtd={["e"]} />);
    expect(screen.getByRole("alert").textContent).not.toContain("DTD");
    expect(screen.getByRole("note")).toBeTruthy();
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[]} dtd={[]} />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  // TJ 2026-10-25 policy 3: a locked weekly lineup shows no this-week gain.
  it("says a locked weekly lineup counts from next week instead of showing a this-week gain", () => {
    const { rerender } = render(<HealthyReserveAlert nameOf={nameOf} reserves={[{ playerId: "d", position: "IR", slotEligible: false,
      activation: { swapPlayerId: null, projectedPoints: 0, activeGames: 0, nextWindow: true } }]} />);
    expect(screen.getByText("Weekly lineup is locked — activating him counts from next week").dataset.known).toBe("false");
    expect(screen.queryByText(/this week/)).toBeNull();
    rerender(<HealthyReserveAlert nameOf={nameOf} reserves={[{ playerId: "d", position: "IR", slotEligible: false,
      activation: { swapPlayerId: null, projectedPoints: 3, activeGames: 1, nextWindow: true } }]} />);
    expect(screen.getByText("Weekly lineup is locked; from next week: +3 projected pts · +1 active game").dataset.known).toBe("true");
  });
});

it("shows a goalie's gain as projected starts, never active games (TJ #342)", () => {
  const starts = (goalieStarts: number, unknownPlayerIds: string[] = []) => ({ value: goalieStarts, skaterGames: 0, goalieStarts, confirmedStarts: 0, unknownPlayerIds });
  const text = (activation: object) => { cleanup(); render(<HealthyReserveAlert nameOf={nameOf} onSelect={vi.fn()} reserves={[{ playerId: "d", position: "IR", slotEligible: false, activation: { swapPlayerId: null, projectedPoints: null, activeGames: 0, ...activation } }]} />); return screen.getByRole("alert").textContent!; };
  expect(text({ projectedPoints: 1.5, activeGames: 0.3, starts: starts(0.3) })).toContain("+1.5 projected pts · +0.3 projected goalie starts this week");
  expect(text({ activeGames: 0.95, starts: starts(0.95) })).not.toMatch(/active game/);
  expect(text({ starts: starts(0, ["d"]) })).toContain("Gain unknown: a goalie's start chance isn't known");
});
