import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Chart as ChartJS } from "chart.js";
import { afterEach, expect, it, vi } from "vitest";
import GameScoreSection from "../GameScoreSection";

const { resetZoom, rendered, rpc } = vi.hoisted(() => ({
  resetZoom: vi.fn(), rendered: { props: null as any }, rpc: vi.fn()
}));
const dates = Array.from({ length: 10 }, (_, i) => `2026-01-${String(i + 1).padStart(2, "0")}`);
vi.mock("lib/supabase/client", () => ({ default: { rpc } }));
vi.mock("hooks/useCurrentSeason", () => ({ useSeasonPendingMessage: () => "Waiting" }));
vi.mock("hooks/useWigoGameLog", () => ({
  default: () => ({ data: dates.map(date => ({ date, points: 1 })), isLoading: false, error: null })
}));
vi.mock("react-chartjs-2", async () => {
  const React = await import("react");
  return { Chart: React.forwardRef(function ScoreCanvas(props: any, ref) {
    rendered.props = props;
    React.useImperativeHandle(ref, () => ({ resetZoom }));
    return <canvas aria-label={props["aria-label"]} />;
  }) };
});
afterEach(cleanup);

it("registers zoom without a sibling chart and preserves negative scores, complete rolling lines and Reset", async () => {
  expect(ChartJS.registry.getPlugin("zoom")?.id).toBe("zoom");
  rpc.mockReturnValue({ order: () => Promise.resolve({
    data: dates.map((game_date, i) => ({ game_date, game_score: i < 5 ? -2 : 1 })), error: null
  }) });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <GameScoreSection playerId={1} seasonId={20252026} />
  </QueryClientProvider>);
  const ds = (label: string) => rendered.props?.data.datasets.find((d: any) => d.label === label)?.data;
  await waitFor(() => expect(ds("FHFH Game Score (all-situation goals)")).toEqual([-2,-2,-2,-2,-2,1,1,1,1,1]));
  expect(ds("5-Game Rolling Avg")).toEqual([null,null,null,null,-2,-1.4,-.8,-.2,.4,1]);
  expect(ds("10-Game Rolling Avg")).toEqual([null,null,null,null,null,null,null,null,null,-.5]);
  expect(rendered.props.options.plugins.zoom).toMatchObject({
    pan: { enabled: true, mode: "x", modifierKey: "shift" },
    zoom: { wheel: { enabled: true }, pinch: { enabled: true }, drag: { enabled: true }, mode: "x" }
  });
  expect(rendered.props.options.scales.y.min).toBeUndefined();
  resetZoom.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(resetZoom).toHaveBeenCalledTimes(1);
});
