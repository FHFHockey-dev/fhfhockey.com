import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ToiLineChart from "./ToiLineChart";

const { resetZoom, chart } = vi.hoisted(() => ({
  resetZoom: vi.fn(), chart: { props: null as any }
}));
vi.mock("hooks/useCurrentSeason", () => ({ useSeasonPendingMessage: () => "Waiting" }));
vi.mock("hooks/useWigoGameLog", () => ({
  default: () => ({ data: [
    { date: "2026-01-01", toi_per_game: 1200, pp_toi_per_game: 0, pp_toi_pct_per_game: 0 },
    { date: "2026-01-02", toi_per_game: 1500, pp_toi_per_game: 300, pp_toi_pct_per_game: .2 },
    { date: "2026-01-03", toi_per_game: null, pp_toi_per_game: null, pp_toi_pct_per_game: null }
  ], isLoading: false, error: null })
}));
vi.mock("hooks/useWigoPlayerTotals", () => ({
  default: () => ({ data: { toi_per_game: 1350, pp_toi_pct_per_game: 20 }, isLoading: false, error: null })
}));
vi.mock("chartjs-plugin-zoom", () => ({ default: { id: "zoom" } }));
vi.mock("react-chartjs-2", async () => {
  const React = await import("react");
  return { Line: React.forwardRef(function ToiCanvas(props: any, ref) {
    chart.props = props;
    React.useImperativeHandle(ref, () => ({ resetZoom }));
    return <canvas aria-label={props["aria-label"]} />;
  }) };
});
afterEach(cleanup);

it("preserves both TOI modes, real series and hover units, x-axis gestures and Reset wiring", () => {
  render(<ToiLineChart playerId={1} seasonId={20252026} />);
  const series = () => chart.props.data.datasets.map((x: any) => [x.label, x.data]);
  const zoom = () => chart.props.options.plugins.zoom;
  const hover = (label: string, y: number, yAxisID: string) =>
    chart.props.options.plugins.tooltip.callbacks.label({ dataset: { label, yAxisID }, parsed: { y } });
  const checkGestures = () => {
    expect(zoom().pan).toMatchObject({ enabled: true, mode: "x", modifierKey: "shift" });
    expect(zoom().zoom).toMatchObject({ wheel: { enabled: true }, pinch: { enabled: true }, drag: { enabled: true }, mode: "x" });
    expect(chart.props.options.plugins.tooltip).toMatchObject({ enabled: true, mode: "index", intersect: false });
  };
  expect(series()).toEqual([
    ["Total TOI", [1200, 1500, null]], ["PP TOI", [0, 300, null]], ["Season Avg Total TOI", [1350, 1350, 1350]]
  ]);
  expect(hover("Total TOI", 1500, "yTime")).toBe("Total TOI: 25:00");
  expect(hover("PP TOI", 0, "yTime")).toBe("PP TOI: 00:00");
  checkGestures();
  resetZoom.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(resetZoom).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "PP%" }));
  expect(series()).toEqual([["PP TOI % per Game", [0, 20, null]], ["Season Avg PP TOI %", [20, 20, 20]]]);
  expect(hover("PP TOI % per Game", 20, "yPercentage")).toBe("PP TOI % per Game: 20.0%");
  expect(chart.props.options.scales.yPercentage.display).toBe(true);
  expect(chart.props.options.scales.yTime.display).toBe(false);
  checkGestures();
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(resetZoom).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "TOI" }));
  expect(series()[0]).toEqual(["Total TOI", [1200, 1500, null]]);
});
