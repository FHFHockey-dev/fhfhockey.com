import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_RANKINGS_FILTERS,
  FANTASY_RANKINGS_PRESET,
  type RankingsFilterState,
} from "lib/rankings/rankingUrlState";

import RankingsFilters from "./RankingsFilters";

afterEach(() => {
  cleanup();
});

const groups = [
  { key: "offense", label: "Offense", description: "Offense" },
  {
    key: "defense_on_ice",
    label: "Defense / On-Ice",
    description: "Defense",
  },
] as const;

const columns = [
  {
    metricKey: "points_per_60",
    groupKey: "offense",
    shortLabel: "P/60",
    fullLabel: "Points/60",
    tooltip: "Points",
    defaultVisible: true,
    playerTypes: ["skater"],
    definition: undefined,
    availabilityState: "available",
    lowerIsBetter: false,
    sourceQualityFlags: [],
    denominatorKey: "toi_seconds",
    denominatorDescription: "TOI seconds",
    methodologyVersion: "contextual_rankings_v1",
  },
  {
    metricKey: "xga_per_60",
    groupKey: "defense_on_ice",
    shortLabel: "xGA/60",
    fullLabel: "xGA/60",
    tooltip: "xGA",
    defaultVisible: true,
    playerTypes: ["skater"],
    definition: undefined,
    availabilityState: "available",
    lowerIsBetter: true,
    sourceQualityFlags: ["context_influenced_unadjusted_on_ice"],
    denominatorKey: "toi_seconds",
    denominatorDescription: "TOI seconds",
    methodologyVersion: "contextual_rankings_v1",
  },
] as const;

function renderFilters(
  onChange = vi.fn(),
  value: RankingsFilterState = DEFAULT_RANKINGS_FILTERS,
) {
  render(
    <RankingsFilters
      value={value}
      onChange={onChange}
      showMetric={false}
      matrixMetricGroups={groups}
      matrixMetricColumns={columns}
    />,
  );
  return onChange;
}

describe("RankingsFilters", () => {
  it("applies the fantasy preset while leaving season selection to the existing URL state", () => {
    const onChange = renderFilters(vi.fn(), { ...DEFAULT_RANKINGS_FILTERS, season: "20262027", minGp: "10" });
    fireEvent.click(screen.getByRole("button", { name: "Fantasy preset" }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      entity: "skaters", tab: "rankings", strength: "5v5", window: "season",
      metric: "mcm_score", matrixSortMetric: "mcm_score", minGp: "1", minToi: "600", page: "1",
    }));
    expect(onChange.mock.calls[0][0]).not.toHaveProperty("season");
    expect(onChange.mock.calls[0][0].metricColumns.split(",")).toEqual(
      ["mcm_score", "goals_per_60", "assists_per_60", "points_per_60", "sog_per_60", "hits_per_60", "blocks_per_60"]);
    expect(screen.getByText(/^Skater fantasy categories and MCM at 5-on-5 for the selected season\. Power-play points are not included\./)).toBeTruthy();
    expect(screen.getByText(/eligibility rules, not reliability guarantees/)).toBeTruthy();
  });

  it("keeps the preset's limits in view while the preset is on, and only then", () => {
    const note = "Skater fantasy categories and MCM at 5-on-5 for the selected season. Power-play points are not included.";
    const on: RankingsFilterState = { ...DEFAULT_RANKINGS_FILTERS, ...FANTASY_RANKINGS_PRESET };
    const shown = (value: RankingsFilterState) => {
      renderFilters(vi.fn(), value);
      const found = screen.queryByText(note);
      // In the bar itself, not in a part that opens on a click.
      const visible = found !== null && found.closest("details") === null;
      cleanup();
      return visible;
    };
    expect(shown(on)).toBe(true);
    // Sorting, searching and paging inside the preset keep its categories and its strength.
    expect(shown({ ...on, matrixSortMetric: "hits_per_60", search: "Made Up", position: "D", page: "2" })).toBe(true);
    expect(shown(DEFAULT_RANKINGS_FILTERS)).toBe(false);
    expect(shown({ ...on, strength: "all" })).toBe(false);
    expect(shown({ ...on, window: "last10" })).toBe(false);
    expect(shown({ ...on, metricColumns: "" })).toBe(false);
    expect(shown({ ...on, entity: "teams" })).toBe(false);
    expect(shown({ ...on, tab: "trending" })).toBe(false);
  });

  it("opens More Filters and emits advanced filter patches", () => {
    const onChange = renderFilters();

    expect(screen.getByRole("group", { name: "Ranking entity" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "More Filters" }));
    const dialog = screen.getByRole("dialog", { name: "More ranking filters" });

    fireEvent.change(within(dialog).getByLabelText("Sample versus minimums"), {
      target: { value: "medium_plus" },
    });
    expect(onChange).toHaveBeenCalledWith({
      sampleConfidence: "medium_plus",
      page: "1",
    });

    fireEvent.change(within(dialog).getByLabelText("Source Quality"), {
      target: { value: "clean_only" },
    });
    expect(onChange).toHaveBeenCalledWith({ sourceQuality: "clean_only" });

    fireEvent.click(within(dialog).getByLabelText("Defense / On-Ice"));
    expect(onChange).toHaveBeenCalledWith({ metricGroups: "offense" });

    fireEvent.click(within(dialog).getByLabelText("xGA/60"));
    expect(onChange).toHaveBeenCalledWith({ metricColumns: "points_per_60" });
  });

  it("emits shareable display mode changes for matrix cells", () => {
    const onChange = renderFilters();
    const displaySelect = screen.getByLabelText("Display");

    expect(displaySelect.textContent).toContain("Metric Value");
    expect(displaySelect.textContent).not.toContain("Novel Score");

    fireEvent.change(displaySelect, {
      target: { value: "metric_value" },
    });

    expect(onChange).toHaveBeenCalledWith({ displayMode: "metric_value" });
  });

  it("uses goalie-specific filter labels without exposing skater-only advanced filters", () => {
    const onChange = renderFilters(vi.fn(), {
      ...DEFAULT_RANKINGS_FILTERS,
      entity: "goalies",
      deployment: "all",
      // Goalie floors are their own fields (decision 98), not skater Min GP/TOI.
      goalieMinStarts: "3",
      goalieMinShots: "150",
      team: "DAL",
    });

    const roleSelect = screen.getByLabelText("Role") as HTMLSelectElement;
    expect(roleSelect.textContent).toContain("All Goalie Roles");
    expect(roleSelect.textContent).toContain("G1 Workhorse");
    expect(roleSelect.disabled).toBe(false);
    fireEvent.change(roleSelect, { target: { value: "g1_workhorse" } });
    expect(onChange).toHaveBeenCalledWith({
      goalieRole: "g1_workhorse",
      selectedGoalieId: "",
      page: "1",
    });
    expect(
      (screen.getByLabelText("Min Starts") as HTMLInputElement).value,
    ).toBe("3");
    expect((screen.getByLabelText("Min Shots") as HTMLInputElement).value).toBe(
      "150",
    );
    fireEvent.change(screen.getByLabelText("Min Shots"), { target: { value: "50" } });
    expect(onChange).toHaveBeenCalledWith({ goalieMinShots: "50" });
    // Decision 104: one strength per goalie view.
    const strength = screen.getByLabelText("Strength") as HTMLSelectElement;
    expect(strength.value).toBe("5v5");
    fireEvent.change(strength, { target: { value: "all" } });
    expect(onChange).toHaveBeenCalledWith({ goalieStrength: "all", page: "1" });
    fireEvent.click(screen.getByRole("button", { name: "More Filters" }));
    const dialog = screen.getByRole("dialog", { name: "More ranking filters" });
    const teamInput = within(dialog).getByLabelText("Team") as HTMLInputElement;
    expect(teamInput.value).toBe("DAL");
    expect(teamInput.inputMode).toBe("text");
    expect(teamInput.placeholder).toBe("Team code or name");
    fireEvent.change(teamInput, { target: { value: "NYR" } });
    expect(onChange).toHaveBeenCalledWith({ team: "NYR", page: "1" });
    expect(screen.queryByLabelText("Min GP")).toBeNull();
  });

  it("keeps team rankings filters compact by hiding player-only controls", () => {
    const onChange = vi.fn();
    renderFilters(onChange, {
      ...DEFAULT_RANKINGS_FILTERS,
      entity: "teams",
    });

    expect(screen.queryByLabelText("Deployment")).toBeNull();
    expect(screen.queryByLabelText("Strength")).toBeNull();
    // Decision 98: teams get their own visible, user-lowerable sample floor.
    const minGp = screen.getByLabelText("Min GP") as HTMLInputElement;
    expect(minGp.value).toBe("5");
    fireEvent.change(minGp, { target: { value: "2" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ teamMinGp: "2" }));
    expect(screen.queryByLabelText("Team")).toBeNull();
    expect(screen.getByRole("button", { name: "More Filters" })).toBeTruthy();
  });

  it("disables Window for teams, says why, and leaves the link's window alone", () => {
    const onChange = renderFilters(vi.fn(), { ...DEFAULT_RANKINGS_FILTERS, entity: "teams", window: "last10" });
    const windowMenu = screen.getByLabelText("Window") as HTMLSelectElement;
    expect(windowMenu.disabled).toBe(true);
    expect(windowMenu.selectedOptions[0].textContent).toBe("By metric");
    const reason = screen.getByText(
      "Off, Def, Pace, Special, Trend, xGF/60 and xGA/60 favor recent games. Other columns use the season so far.",
    );
    expect(windowMenu.getAttribute("aria-describedby")).toBe(reason.id);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps Window working for skaters", () => {
    const onChange = renderFilters(vi.fn(), { ...DEFAULT_RANKINGS_FILTERS, window: "last10" });
    const windowMenu = screen.getByLabelText("Window") as HTMLSelectElement;
    expect(windowMenu.disabled).toBe(false);
    expect(windowMenu.value).toBe("last10");
    expect(windowMenu.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText(/favor recent games/)).toBeNull();
    expect(within(windowMenu).queryByText("By metric")).toBeNull();
    fireEvent.change(windowMenu, { target: { value: "last5" } });
    expect(onChange).toHaveBeenCalledWith({ window: "last5" });
  });

  it("offers the labelled cross-season scope only for skater last-N windows (decision 103)", () => {
    const onChange = renderFilters(vi.fn(), { ...DEFAULT_RANKINGS_FILTERS, window: "last20" });
    const scope = screen.getByLabelText("Games from") as HTMLSelectElement;
    expect(scope.value).toBe("current_season");
    fireEvent.change(scope, { target: { value: "cross_season" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ windowScope: "cross_season" }));
    cleanup();
    renderFilters(vi.fn(), { ...DEFAULT_RANKINGS_FILTERS, window: "season" });
    expect(screen.queryByLabelText("Games from")).toBeNull();
  });
});

it("T28 skater metric options visibly indicate direction without changing selected values", () => {
  const onChange = vi.fn();
  render(<RankingsFilters value={{...DEFAULT_RANKINGS_FILTERS, tab:"metric_explorer"}} onChange={onChange} showMetric />);
  fireEvent.click(screen.getByRole("button", {name:"More Filters"}));
  const field = screen.getByLabelText("Metric");
  expect(within(field).getByRole("option", {name:/Goals\/60.*Higher is better/i})).toBeTruthy();
  expect(within(field).getByRole("option", {name:/xGA\/60.*Lower raw value is better/i})).toBeTruthy();
  fireEvent.change(field,{target:{value:"xga_per_60"}});
  expect(onChange).toHaveBeenCalledWith({metric:"xga_per_60"});
});
