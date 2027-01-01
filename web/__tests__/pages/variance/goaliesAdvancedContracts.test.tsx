import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import GoalieAdvancedMetricsTable from "components/GoaliePage/GoalieAdvancedMetricsTable";
import { buildGoalieAdvancedMetricsRows } from "components/GoaliePage/goalieMetrics";

const row = {player_id:90101, player_name:"Invented Goalie", date:"2026-10-06", games_played:1, games_started:1, quality_start:true,
  nst_all_counts_toi:45, nst_all_counts_xg_against:3, nst_all_counts_shots_against:30, nst_all_counts_goals_against:2,
  nst_5v5_counts_toi:30, nst_5v5_counts_xg_against:1, nst_5v5_counts_shots_against:15, nst_5v5_counts_goals_against:1};
afterEach(cleanup);
describe("CW12674 actual goalie advanced table using built synthetic rows", () => {
  it("renders xGA/explanation and xGA per60 separately from shots at both strengths", () => {
    const rows = buildGoalieAdvancedMetricsRows([row]);
    const view = render(<GoalieAdvancedMetricsTable rows={rows} strength="all" />);
    const table = within(screen.getByRole("table"));
    const columns = table.getAllByRole("columnheader");
    const xga = table.getByRole("columnheader", {name:/^xGA[^/]*$/});
    const rate = table.getByRole("columnheader", {name:/^xGA\/60/});
    const shots = table.getByRole("columnheader", {name:/^SA\/60/});
    expect(within(xga).getByTitle("Expected goals against. This is workload/context, not a direct quality grade.")).toBeTruthy();
    expect(within(rate).getByTitle("Expected goals against per 60 minutes.")).toBeTruthy();
    const cells = () => within(table.getByRole("row", {name:/Invented Goalie/})).getAllByRole("cell");
    expect(cells()[columns.indexOf(xga)].textContent).toBe("3.00");
    expect(cells()[columns.indexOf(rate)].textContent).toBe("4.00");
    expect(cells()[columns.indexOf(shots)].textContent).toBe("40.00");
    view.rerender(<GoalieAdvancedMetricsTable rows={rows} strength="5v5" />);
    expect(cells()[columns.indexOf(xga)].textContent).toBe("1.00");
    expect(cells()[columns.indexOf(rate)].textContent).toBe("2.00");
    expect(cells()[columns.indexOf(shots)].textContent).toBe("30.00");
  });
});
