import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PpgLineChart from "./PpgLineChart";

const { fixtures } = vi.hoisted(() => ({ fixtures: {
  logs: Array.from({ length: 10 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, points: i < 9 ? 0 : 10 })),
  totals: { points: 20, games_played: 10 },
} }));
vi.mock("hooks/useWigoGameLog", () => ({ default: () => ({ data: fixtures.logs, isLoading: false, error: null }) }));
vi.mock("hooks/useWigoPlayerTotals", () => ({ default: () => ({ data: fixtures.totals, isLoading: false, error: null }) }));
vi.mock("hooks/useCurrentSeason", () => ({ useSeasonPendingMessage: () => "Season pending" }));
vi.mock("chartjs-plugin-zoom", () => ({ default: {} }));
vi.mock("react-chartjs-2", async () => {
  const React = await import("react");
  // A Chart.js viewport belongs to a mounted chart instance; a redraw retains it.
  // This synthetic adapter makes that lifecycle observable without a canvas.
  return { Chart: React.forwardRef(function FakeChart({ data, options }: any, ref) {
    const [zoomed, setZoomed] = React.useState(false);
    React.useImperativeHandle(ref, () => ({ resetZoom: () => setZoomed(false) }));
    return <><button type="button" onClick={() => setZoomed(true)}>Zoom fixture</button>
      <output data-testid="viewport">{zoomed ? "zoomed" : "all games"}</output>
      <output data-testid="dataset">{JSON.stringify(data)}</output>
      <output data-testid="zoom-options">{JSON.stringify(options.plugins.zoom)}</output></>;
  }) };
});
afterEach(cleanup);

describe("Points chart viewport", () => {
  const viewport = () => screen.getByTestId("viewport").textContent;
  const zoom = () => fireEvent.click(screen.getByRole("button", { name: "Zoom fixture" }));
  const data = () => JSON.parse(screen.getByTestId("dataset").textContent!);
  it("resets on a player switch even with identical cached dates and data", () => {
    const { rerender } = render(<PpgLineChart playerId={1} seasonId={20252026} />);
    zoom();
    expect(viewport()).toBe("zoomed");
    rerender(<PpgLineChart playerId={2} seasonId={20252026} />);
    expect(viewport()).toBe("all games");
    zoom();
    rerender(<PpgLineChart playerId={2} seasonId={20262027} />);
    expect(viewport()).toBe("all games");
  });

  it("retains the viewport on same-context repaint and preserves Reset and full-season datasets", () => {
    const { rerender } = render(<PpgLineChart playerId={1} seasonId={20252026} />);
    const before = data();
    zoom();
    rerender(<PpgLineChart playerId={1} seasonId={20252026} />);
    expect(viewport()).toBe("zoomed");
    expect(data()).toEqual(before);
    const line = (label: string) => before.datasets.find((dataset: any) => dataset.label === label).data;
    expect(line("5-Game Rolling Avg").slice(3, 5)).toEqual([null, 0]);
    expect(line("10-Game Rolling Avg").slice(8)).toEqual([null, 1]);
    expect(line("Season Avg PPG")).toEqual(Array(10).fill(2));
    const controls = JSON.parse(screen.getByTestId("zoom-options").textContent!);
    expect(controls.pan).toMatchObject({ modifierKey: "shift", enabled: true, mode: "x" });
    expect(controls.zoom).toMatchObject({ wheel: { enabled: true }, pinch: { enabled: true }, drag: { enabled: true }, mode: "x" });
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(viewport()).toBe("all games");
    expect(data()).toEqual(before);
  });
});
