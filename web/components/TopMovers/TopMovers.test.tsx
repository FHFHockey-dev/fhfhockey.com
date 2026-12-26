import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import TopMovers from "./TopMovers";

afterEach(cleanup);

const mover = (id: string, delta: number) => ({ id, name: id, delta });
const barWidths = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('[style*="width"]')).map((bar) => parseFloat(bar.style.width));

describe("TopMovers", () => {
  it("shows percentages over five games, on a bar out of 100, unless told otherwise", () => {
    const { container } = render(
      <TopMovers improved={[mover("CAR", 4)]} degraded={[mover("ANA", -120.5)]} />
    );

    expect(screen.getByText("Most Improved (last 5 GP)")).toBeTruthy();
    expect(screen.getByText("Most Degraded (last 5 GP)")).toBeTruthy();
    expect(screen.getByText("▲4.0%")).toBeTruthy();
    expect(screen.getByText("▼120.5%")).toBeTruthy();
    // The second bar passes 100% and starts a second lap.
    expect(barWidths(container)).toEqual([4, 100, 20.5]);
    expect(screen.queryByText(/spot/)).toBeNull();
  });

  it("shows rank moves as spots since the last game", () => {
    render(
      <TopMovers
        rankMoves
        improved={[mover("CAR", 4), mover("BOS", 1)]}
        degraded={[mover("ANA", -4), mover("SJS", -1)]}
      />
    );

    expect(screen.getByText("Most Improved (since the last game)")).toBeTruthy();
    expect(screen.getByText("Most Degraded (since the last game)")).toBeTruthy();
    for (const text of ["▲4 spots", "▲1 spot", "▼4 spots", "▼1 spot"]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.queryByText(/%|last 5 GP/)).toBeNull();
  });

  it("fills the rank-move bar at 31 spots, without a second lap", () => {
    const { container } = render(
      <TopMovers rankMoves improved={[mover("CAR", 31)]} degraded={[mover("ANA", -31)]} />
    );

    expect(barWidths(container)).toEqual([100, 100]);
  });
});
