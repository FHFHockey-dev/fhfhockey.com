import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PpgLineChart from "./PpgLineChart";

const { fixtures, refs } = vi.hoisted(() => ({ refs: { data: undefined as any, options: undefined as any }, fixtures: {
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
    refs.data = data; refs.options = options;
    const [zoomed, setZoomed] = React.useState(false);
    React.useImperativeHandle(ref, () => ({ resetZoom: () => setZoomed(false) }));
    return <><button type="button" onClick={() => setZoomed(true)}>Zoom fixture</button>
      <output data-testid="viewport">{zoomed ? "zoomed" : "all games"}</output>
      <output data-testid="dataset">{JSON.stringify(data)}</output>
      <output data-testid="zoom-options">{JSON.stringify(options.plugins.zoom)}</output></>;
  }) };
});
afterEach(() => { cleanup(); fixtures.logs = Array.from({ length: 10 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, points: i < 9 ? 0 : 10 })); fixtures.totals = { points: 20, games_played: 10 }; });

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

  it("keeps stable chart inputs for the same plotted data, including a fresh equal array", () => {
    const { rerender } = render(<PpgLineChart playerId={1} seasonId={20252026} />);
    const originalData = refs.data;
    const originalOptions = refs.options;
    rerender(<PpgLineChart playerId={1} seasonId={20252026} />);
    expect(refs.data).toBe(originalData);
    expect(refs.options).toBe(originalOptions);
    fixtures.logs = fixtures.logs.map(row => ({ ...row }));
    rerender(<PpgLineChart playerId={1} seasonId={20252026} />);
    expect(refs.data).toBe(originalData);
    expect(refs.options).toBe(originalOptions);
    fixtures.logs = [...fixtures.logs, { date: "2026-01-11", points: 3 }];
    fixtures.totals = { points: 23, games_played: 11 };
    rerender(<PpgLineChart playerId={1} seasonId={20252026} />);
    expect(refs.data).not.toBe(originalData);
    expect(data().datasets.find((d: any) => d.label === "Points per Game").data.at(-1)).toBe(3);
    expect(data().datasets.find((d: any) => d.label === "Season Avg PPG").data.at(-1)).toBe(23 / 11);
    expect(refs.options).toBe(originalOptions);
    rerender(<PpgLineChart playerId={2} seasonId={20252026} />);
    expect(refs.options).not.toBe(originalOptions);
  });

  it("keeps chart data, Reset and controls on same-context repaint", () => {
    const { rerender } = render(<PpgLineChart playerId={1} seasonId={20252026} />);
    const before = data();
    zoom();
    rerender(<PpgLineChart playerId={1} seasonId={20252026} />);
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

it("distinguishes 5/10-game and season references without color, including surface rings and hover", () => {
  render(<PpgLineChart playerId={1} seasonId={20252026} />);
  const datasets = refs.data.datasets;
  const find = (label: string) => datasets.find((d: any) => d.label === label);
  const five = find("5-Game Rolling Avg");
  const ten = find("10-Game Rolling Avg");
  const season = find("Season Avg PPG");
  expect(five.borderDash ?? []).toEqual([]);
  expect(ten.borderDash).toEqual([8,4]);
  expect(find("10-Game Rolling Avg ring").borderDash).toEqual([8,4]);
  expect(season.borderDash).toEqual([3,3]);
  expect(screen.getByText("━ ━").parentElement?.textContent).toContain("10-GM");
  expect(refs.options.plugins.tooltip.filter({dataset:ten})).toBe(true);
  expect(refs.options.plugins.tooltip.callbacks.label({dataset:ten, parsed:{y:1}})).toBe("10-Game Rolling Avg: 1.00");
  expect(ten.data.slice(8)).toEqual([null,1]);
  expect(season.data).toEqual(Array(10).fill(2));
});
