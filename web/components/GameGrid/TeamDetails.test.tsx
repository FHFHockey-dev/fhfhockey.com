import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXTENDED_DAY_ABBREVIATION, GameData, Team, WeekData } from "lib/NHL/types";
import TeamDetails, { TeamDetailsProps } from "./TeamDetails";
import TeamRow from "./TeamRow";
import TransposedGrid from "./TransposedGrid";
import type { CategoryTotal, TeamGameTotals } from "lib/gameGridForecasts/teamCategoryTotals";

const teams: Record<number, Team> = {
  12: { id: 12, name: "Carolina Hurricanes", abbreviation: "CAR", logo: "/car.svg" },
  13: { id: 13, name: "Florida Panthers", abbreviation: "FLA", logo: "/fla.svg" },
};

vi.mock("./contexts/GameGridContext", () => ({ useTeam: (id: number) => teams[id],
  useGoaliePresentation: () => ({ enabled: false, requested: false, snapshot: null, contextKey: "", asOf: "2025-03-17T12:00:00Z", status: "unavailable" }) }));
vi.mock("hooks/useTeams", () => ({ useTeamsMap: () => teams }));
vi.mock("next/image", () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }));
vi.mock("next/legacy/image", () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }));
vi.mock("./PDHC/PoissonHeatMap", () => ({ default: () => null }));
vi.mock("./VerticalMatchupCell", () => ({ default: () => null }));

afterEach(cleanup);

type PreviewFixture = GameData & { startTimeUTC?: string; venue?: string };
const game = (id: number, gameDate: string, state = "FUT", extra: Partial<PreviewFixture> = {}): PreviewFixture => ({
  id, season: 20262027, gameType: 2, gameDate, gameState: state,
  homeTeam: { id: 12 }, awayTeam: { id: 13 }, ...extra,
});
const dates = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-10", "2026-10-11"];
const defaults: TeamDetailsProps = {
  teamId: 12, schedule: {}, startDate: dates[0], asOf: "2026-10-07T16:00:00Z",
  coveredDates: dates, scheduleCoverage: { known: 7, expected: 7 },
};

const KEYS = ["G", "A", "SOG", "PPP", "HIT", "BLK", "PIM"] as const;
const one = (value: number | null, status: CategoryTotal["status"] = "total", counted = 18, expected = 18, duplicates = 0): CategoryTotal =>
  ({ value, status, counted, expected, missing: expected - counted, duplicates });
const starts = ["2026-10-08T23:00:00Z", "2026-10-11T23:00:00Z"];
function totals(gameId: number, extra: Partial<TeamGameTotals> = {}, categories: Partial<Record<typeof KEYS[number], CategoryTotal>> = {}): TeamGameTotals {
  return { gameId, date: dates[gameId === 1 ? 3 : 6], startsAt: starts[gameId === 1 ? 0 : 1], teamId: 12, team: "CAR", opponent: "FLA",
    edition: { date: dates[3], issuedAt: "2026-10-07T14:00:00.000Z", state: "current" }, ruledOut: [],
    categories: { ...Object.fromEntries(KEYS.map(key => [key, one(2.4)])) as TeamGameTotals["categories"], ...categories }, ...extra };
}
const none = Object.fromEntries(KEYS.map(key => [key, one(null, "no_forecast", 0, 0)]));
const forecastSchedule = {
  THU: game(1, dates[3], "FUT", { startTimeUTC: starts[0] }),
  SUN: game(2, dates[6], "PRE", { startTimeUTC: starts[1] }),
};
const ready = (...games: TeamGameTotals[]): TeamDetailsProps["forecasts"] => ({ status: "ready", games, readAt: "2026-10-07T16:00:00.000Z" });
const section = () => screen.getByRole("group", { name: "Team forecasts" });
const forecastOf = (gameId: number) => within(screen.getByRole("group", { name: `Game ${gameId} team forecast` }));
const cell = (gameId: number, name: RegExp) => forecastOf(gameId).getByText(name).closest("div")!.textContent;

describe("Game Grid team previews", () => {
  it("shows only upcoming cards and moves the single read time to the info control", () => {
    const mixed = { ...forecastSchedule, MON: game(7, dates[0], "OFF", { venue: "Closed Rink" }) };
    const { container } = render(<TeamDetails {...defaults} schedule={mixed} forecasts={ready(totals(1), totals(2))} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("2 games left through Sun, Oct 11")).toBeTruthy();
    expect(container.textContent).not.toMatch(/Closed Rink|slate:|Schedule coverage:|Completed/);
    expect(screen.getAllByText(/Forecast issued/)).toHaveLength(1);
    expect(screen.queryByText(/Numbers read at/)).toBeNull();
    const info = screen.getByRole("button", { name: "About team forecasts" });
    fireEvent.click(info);
    expect(screen.getAllByText("Numbers read at Oct 7, 12:00 PM EDT.")).toHaveLength(1);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(info);
    expect(screen.queryByText(/Numbers read at/)).toBeNull();
  });

  it("puts different issue clocks and update warnings on the game they belong to", () => {
    const second = totals(2, { edition: { date: dates[6], issuedAt: "2026-10-07T13:00:00Z", state: "failed" } });
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(totals(1), second)} />);
    expect(forecastOf(1).getByText(/10:00 AM EDT \(2 hours ago\)/)).toBeTruthy();
    expect(forecastOf(2).getByText(/9:00 AM EDT \(3 hours ago\)/)).toBeTruthy();
    expect(forecastOf(2).getByText(/A newer update failed/)).toBeTruthy();
    expect(forecastOf(1).queryByText(/failed/)).toBeNull();
  });

  const groupOf = (n: number) => Array.from({ length: n }, (_, index) =>
    totals(index + 1, { teamId: 12 + index, team: index ? "X" + index : "CAR", opponent: "FLA" },
      Object.fromEntries(KEYS.map(key => [key, one(index)]))));
  const shade = (key: string) => document.querySelector(`[data-category="${key}"]`)?.getAttribute("data-quarter");
  const show = (games: TeamGameTotals[], asOf = defaults.asOf) =>
    <TeamDetails {...defaults} schedule={{ THU: forecastSchedule.THU }} asOf={asOf} forecasts={ready(...games)} />;

  it("compares each complete category with all teams in this reply, including PIM and zero", () => {
    const games = groupOf(12);
    const { rerender } = render(show(games));
    for (const [value, quarter, label] of [[0, "bottom", "bottom quarter"], [4, "below", "below middle"],
      [7, "above", "above middle"], [12, "top", "top quarter"]] as const) {
      games[0].categories.PIM = one(value);
      rerender(show(games));
      expect(shade("PIM")).toBe(quarter);
      expect(shade("G")).toBe("bottom");
      const cell = document.querySelector('[data-category="PIM"]')!;
      expect(cell.getAttribute("title")).toContain(label);
      expect(cell.textContent).toContain(label);
    }
    expect(screen.getByText(/Compared with all teams/)).toBeTruthy();
  });

  it("removes started games at puck drop and recolors the rest without reading again", () => {
    const games = groupOf(16);
    games[0].categories.G = one(4.5);
    for (const item of games.slice(1, 5)) item.startsAt = "2026-10-07T17:00:00Z";
    const { rerender } = render(show(games));
    expect(shade("G")).toBe("below");
    rerender(show(games, "2026-10-07T17:00:00Z"));
    expect(shade("G")).toBe("bottom");
    games[5].startsAt = "2026-10-07T17:00:00Z";
    rerender(show(games, "2026-10-07T17:00:01Z"));
    expect(shade("G")).toBeNull();
    expect(screen.queryByText(/Compared with all teams/)).toBeNull();
  });

  it("uses tie midpoints regardless of order and ignores opponent and invented start chances", () => {
    const games = groupOf(12);
    games[0].categories.G = one(3);
    const { rerender } = render(show(games));
    expect(shade("G")).toBe("bottom");
    const colors = () => KEYS.map(shade);
    const before = colors();
    rerender(show(games.map(item => ({ ...item, startChance: 0.001 }))));
    expect(colors()).toEqual(before);
    rerender(show(games.map(item => ({ ...item, startChance: 0.999 }))));
    expect(colors()).toEqual(before);
    rerender(show([...games].reverse().map(item => ({ ...item, opponent: "TEST" }))));
    expect(colors()).toEqual(before);
    const swapped = games.map((item, i) => i === 0 ? { ...item, teamId: 44, team: "Y", gameId: 99 }
      : i === 3 ? { ...games[0], categories: item.categories } : item);
    rerender(show(swapped));
    expect(shade("G")).toBe("bottom");
  });

  it("keeps partial, unavailable, missing and thin categories gray on both sides of the comparison", () => {
    const games = groupOf(12);
    games[0].categories.G = one(0, "partial", 17, 18);
    games[0].categories.A = one(null, "unavailable");
    games[0].categories.SOG = one(null, "no_forecast", 0, 0);
    games[0].categories.PPP = one(2, "total", 18, 19);
    games[1].categories.HIT = one(1, "partial", 17, 18);
    games[2].categories.BLK = one(null, "unavailable");
    const { rerender } = render(show(games));
    expect(shade("PIM")).toBe("bottom");
    for (const key of KEYS.slice(0, 6)) expect(shade(key)).toBeNull();
    rerender(show(games.slice(0, 11)));
    expect(document.querySelector("[data-quarter]")).toBeNull();
    expect(screen.queryByText(/Compared with all teams/)).toBeNull();
  });


  it.each([
    ["Monday 2:59 a.m., Sunday is still today", "2026-10-12T06:59:00Z", false],
    ["Monday 3:00 a.m.", "2026-10-12T07:00:00Z", true],
  ])("calls the week finished only when the grid's day turns: %s", (_label, asOf, finished) => {
    render(<TeamDetails {...defaults} asOf={asOf} schedule={{ SUN: game(2, dates[6]) }} />);
    expect(!!screen.queryByText(/Historical selection/)).toBe(finished);
  });
  it.each([
    ["12:30 a.m. Monday, the grid's today is still Sunday", "2026-10-05T04:30:00Z"],
    ["3:00 a.m. Monday", "2026-10-05T07:00:00Z"],
  ])("lists each game of a week linked from its first day once, and calls nothing finished: %s", (_label, asOf) => {
    render(<TeamDetails {...defaults} asOf={asOf} schedule={{ MON: game(1, dates[0], "FUT", { startTimeUTC: `${dates[0]}T23:00:00Z` }), SUN: game(2, dates[6], "FUT", { startTimeUTC: `${dates[6]}T23:00:00Z` }) }} />);
    expect(screen.queryByText(/Historical selection/)).toBeNull();
    expect(screen.getByText("2 games left through Sun, Oct 11")).toBeTruthy();
    expect(screen.getAllByText(/Mon 5 vs Florida|Sun 11 vs Florida/)).toHaveLength(2);
  });
  it("distinguishes a covered bye from unavailable schedule data", () => {
    const { rerender } = render(<TeamDetails {...defaults} />);
    expect(screen.getByText("No upcoming games in this selection.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Carolina Hurricanes game previews", level: 2 })).toBeTruthy();
    expect(section()).toBeTruthy();
    rerender(<TeamDetails {...defaults} scheduleCoverage={undefined} coveredDates={undefined} />);
    expect(screen.getByText("Schedule unavailable for this selection. Retry the schedule read.")).toBeTruthy();
    expect(screen.getByText("Games left unknown through Sun, Oct 11")).toBeTruthy();
    expect(screen.queryByText(/0 games left/)).toBeNull();
  });

  it("retains the refresh control and focus through loading, success and repeated failure", () => {
    const retry = vi.fn();
    const state = (status: "loading" | "ready" | "unavailable") => ({ status, games: [], readAt: null });
    const { rerender } = render(<TeamDetails {...defaults} onRetryForecasts={retry} forecasts={state("unavailable")} />);
    const button = screen.getByRole("button", { name: "Refresh team forecasts" });
    button.focus(); fireEvent.click(button);
    expect(retry).toHaveBeenCalledTimes(1);
    rerender(<TeamDetails {...defaults} onRetryForecasts={retry} forecasts={state("loading")} />);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledTimes(1);
    rerender(<TeamDetails {...defaults} onRetryForecasts={retry} forecasts={state("ready")} />);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBeNull();
    rerender(<TeamDetails {...defaults} onRetryForecasts={retry} forecasts={state("unavailable")} />);
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it("shows a postponed-only week without a forecast or a false bye", () => {
    const paused = { ...forecastSchedule.THU, gameScheduleState: "PPD" };
    render(<TeamDetails {...defaults} schedule={{ THU: paused }} forecasts={ready(totals(1))} />);
    const status = screen.getByText("Postponed").closest("p")!;
    expect(status.querySelector("time")?.dateTime).toBe(dates[3]);
    expect(status.textContent).toContain("vs Florida Panthers");
    expect(screen.getByText("0 games left through Sun, Oct 11")).toBeTruthy();
    expect(screen.queryByText(/No upcoming games|Start time unclear|Forecast issued/)).toBeNull();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.queryByRole("group", { name: /team forecast$/ })).toBeNull();
  });

  it("keeps a past original date and an away postponement visible once, until a reschedule qualifies", () => {
    const paused = game(1, dates[0], "POSTPONED", { homeTeam: { id: 13 }, awayTeam: { id: 12 } });
    const { rerender } = render(<TeamDetails {...defaults} schedule={{ MON: paused, TUE: paused, SUN: forecastSchedule.SUN }}
      forecasts={ready(totals(1), totals(2))} />);
    const status = screen.getByText("Postponed").closest("p")!;
    expect(status.textContent).toContain("at Florida Panthers");
    expect(status.querySelector("time")?.dateTime).toBe(dates[0]);
    expect(screen.getByText("1 game left through Sun, Oct 11")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByRole("group", { name: "Game 1 team forecast" })).toBeNull();
    rerender(<TeamDetails {...defaults} schedule={{ MON: paused, THU: forecastSchedule.THU }} forecasts={ready(totals(1))} />);
    expect(screen.queryByText("Postponed")).toBeNull();
    expect(screen.getByRole("group", { name: "Game 1 team forecast" })).toBeTruthy();
    expect(screen.getByText("1 game left through Sun, Oct 11")).toBeTruthy();
  });

  it("names the ten-day window, next week and separate exclusions even without a game", () => {
    const all = [...dates, "2026-10-12", "2026-10-13", "2026-10-14"];
    const { rerender } = render(<TeamDetails {...defaults} extended coveredDates={all}
      schedule={forecastSchedule} excludedDays={["THU", "nTUE"]} forecasts={ready(totals(1), totals(2))} />);
    expect(screen.getByText("10-day window").closest("p")!.textContent)
      .toBe("10-day window Oct 5–14 · next week from Mon, Oct 12 · Oct 8 and 13 excluded");
    expect(screen.getByText("1 game left through Sun, Oct 11")).toBeTruthy();
    rerender(<TeamDetails {...defaults} schedule={forecastSchedule} />);
    expect(screen.queryByText("10-day window")).toBeNull();
  });

  it("shortens consecutive dates and drops the exclusion clause when none are excluded", () => {
    const { rerender } = render(<TeamDetails {...defaults} extended excludedDays={["MON", "TUE"]} />);
    const line = () => screen.getByText("10-day window").closest("p")!.textContent;
    expect(line()).toBe("10-day window Oct 5–14 · next week from Mon, Oct 12 · Oct 5 and 6 excluded");
    rerender(<TeamDetails {...defaults} extended />);
    expect(line()).toBe("10-day window Oct 5–14 · next week from Mon, Oct 12");
  });

  it("keeps both months and labels exclusions on either side of the month boundary", () => {
    render(<TeamDetails {...defaults} startDate="2026-10-26" extended excludedDays={["MON", "WED", "nTUE"]} />);
    expect(screen.getByText("10-day window").closest("p")!.textContent)
      .toBe("10-day window Oct 26–Nov 4 · next week from Mon, Nov 2 · Oct 26, 28, and Nov 3 excluded");
  });

  it("shows the selected ten-day dates across New Year independently of coverage and game state", () => {
    render(<TeamDetails {...defaults} startDate="2028-12-25" asOf="2028-12-26T12:00:00Z" extended
      coveredDates={[]} scheduleCoverage={{ known: 0, expected: 7 }} />);
    expect(screen.getByText("10-day window").closest("p")!.textContent)
      .toBe("10-day window Dec 25, 2028–Jan 3, 2029 · next week from Mon, Jan 1");
    expect(screen.getByText(/Schedule unavailable.*Retry/)).toBeTruthy();
  });

  it("keeps selected game previews chronological and remaining totals within Sunday", () => {
    const schedule: WeekData = {
      MON: game(1, dates[0], "OFF"), WED: game(2, dates[2], "LIVE"),
      THU: game(3, dates[3], "FUT", { gameScheduleState: "PPD" }),
      FRI: game(4, dates[4]), SUN: game(5, dates[6], "FUT", { startTimeUTC: "2026-10-12T03:00:00Z", venue: "Test Arena" }),
      nMON: game(6, "2026-10-12"), nTUE: game(6, "2026-10-12"),
    };
    render(<TeamDetails {...defaults} schedule={schedule} extended excludedDays={["FRI"]}
      leagueSlateCounts={[1, 0, 6, null, 8, 0, 2, 4, 4, 0]} />);
    expect(screen.getByText("1 game left through Sun, Oct 11")).toBeTruthy();
    const previews = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(previews).toHaveLength(3);
    expect(previews.map(item => item.querySelector("time")?.dateTime)).toEqual([dates[4], dates[6], "2026-10-12"]);
    expect(previews[0].textContent).toContain("Excluded date");
    expect(previews[1].textContent).toContain("11:00 PM");
    expect(previews[2].textContent).toContain("Next week");
    expect(screen.getByText("Postponed").closest("p")?.querySelector("time")?.dateTime).toBe(dates[3]);
    expect(document.body.textContent).not.toMatch(/Completed|In progress|slate:|Test Arena/);
  });

  it("separates both dated untimed games and excludes next-week games in either mode", () => {
    const schedule: WeekData = {
      WED: game(1, dates[2]), SUN: game(2, dates[6]), nMON: game(3, "2026-10-12"),
    };
    const { rerender } = render(<TeamDetails {...defaults} schedule={schedule} />);
    expect(screen.getByText("0 games left through Sun, Oct 11, 2 more without a start time")).toBeTruthy();
    expect(screen.getByText(/Start time unclear/)).toBeTruthy();
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(2);
    rerender(<TeamDetails {...defaults} schedule={schedule} extended />);
    expect(screen.getByText("0 games left through Sun, Oct 11, 2 more without a start time")).toBeTruthy();
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(3);
    rerender(<TeamDetails {...defaults} schedule={schedule} />);
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(2);
  });

  it.each([
    { label: "before its verified start", startTimeUTC: "2026-10-07T21:00:00Z", expectedGames: 1, uncertain: false },
    { label: "without a start time", startTimeUTC: undefined, expectedGames: 0, uncertain: true },
    { label: "with an invalid start time", startTimeUTC: "unavailable", expectedGames: 0, uncertain: true },
    { label: "at its verified start", startTimeUTC: defaults.asOf, expectedGames: 0, uncertain: false },
    { label: "after its verified start", startTimeUTC: "2026-10-07T15:59:59Z", expectedGames: 0, uncertain: false },
  ])("handles a PRE game $label with dated untimed games separate", ({ startTimeUTC, expectedGames, uncertain }) => {
    render(<TeamDetails {...defaults} schedule={{ WED: game(1, dates[2], "PRE", { startTimeUTC }) }} />);
    expect(screen.getByText(uncertain ? "0 games left through Sun, Oct 11, 1 more without a start time"
      : new RegExp(`${expectedGames} games? left through`))).toBeTruthy();
    expect(screen.queryByText(/Start time unclear/) !== null).toBe(uncertain);
    expect(screen.queryAllByRole("listitem")).toHaveLength(uncertain ? 1 : expectedGames);
  });

  it("keeps a dated future-day PRE game without a start time in its separate group", () => {
    render(<TeamDetails {...defaults} schedule={{ THU: game(1, dates[3], "PRE") }} />);
    expect(screen.getByText("0 games left through Sun, Oct 11, 1 more without a start time")).toBeTruthy();
    expect(screen.getByText(/Start time unclear/)).toBeTruthy();
  });

  it("shows each game's own totals, a forecast zero as 0.0, and no total for the week", () => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(
      totals(1, {}, { A: one(0) }), totals(2, {}, Object.fromEntries(KEYS.map(key => [key, one(3.1)]))))} />);
    expect(cell(1, /^Goals$/)).toContain("2.4");
    expect(cell(1, /^Assists$/)).toContain("0.0");
    expect(cell(2, /^Goals$/)).toContain("3.1");
    expect(screen.queryByText("5.5")).toBeNull();
    expect(screen.getAllByRole("group", { name: /^Game \d+ team forecast$/ })).toHaveLength(2);
    expect(section().querySelector("dl")).toBeNull();
  });

  it("says what the figures are and labels the three weaker categories", () => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(totals(1))} />);
    expect(screen.getByText(/If FORGE’s expected lineup plays/).textContent).toContain("Later news is not included. Not checked against team results. * early estimate † season average");
    expect(cell(1, /^Hits\*$/)).toContain("18 of 18 skaters");
    expect(forecastOf(1).getByText("Blocks*")).toBeTruthy();
    expect(forecastOf(1).getByText("PIM†")).toBeTruthy();
  });

  it("marks partial, unavailable and missing categories apart, with their coverage", () => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(totals(1, {},
      { G: one(2.6, "partial", 17, 19, 1), A: one(null, "unavailable", 19, 19), SOG: one(null, "no_forecast", 0, 18) }))} />);
    expect(cell(1, /^Goals$/)).toContain("2.6, Partial: 17 of 19 skaters. Duplicate forecast lines: 1.");
    expect(cell(1, /^Assists$/)).toContain("Unavailable. 19 of 19 skaters, but their forecast ice time does not fit one game.");
    expect(cell(1, /^Shots$/)).toContain("—, No forecast yet");
    expect(cell(1, /^Shots$/)).not.toContain("0.0");
  });

  it("labels 18 of 19 skaters as partial even if an older reply calls the sum complete", () => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(totals(1, {},
      { HIT: one(18, "total", 18, 19), G: one(3, "total", 19, 19) }))} />);
    expect(cell(1, /^Hits/)).toContain("18.0, Partial: 18 of 19 skaters.");
    expect(cell(1, /^Goals$/)).toBe("Goals3.0, 19 of 19 skaters19/19");
  });

  it("shows the forecast's issue time, age and state, and the skaters ruled out", () => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(totals(1, {
      edition: { date: dates[3], issuedAt: "2026-10-07T14:00:00.000Z", state: "held" },
      ruledOut: [{ name: "A. Example", when: "at_forecast" }, { name: "B. Example", when: "at_forecast" }] }),
      totals(2))} />);
    expect(within(section()).getByText(/Forecast issued Oct 7, 10:00 AM EDT \(2 hours ago\)/)).toBeTruthy();
    expect(forecastOf(1).getByText("A newer update is being held back.")).toBeTruthy();
    expect(forecastOf(1).getByText("Ruled out by the forecast, not counted: A. Example, B. Example.")).toBeTruthy();
    expect(forecastOf(2).queryByText(/ruled out/i)).toBeNull();
  });

  it.each([["current", "Latest update."], ["last_good", "Last good forecast; a newer update has not arrived."],
    ["pending", "A newer update is on the way."], ["failed", "A newer update failed."], ["unknown", "Update status unknown."],
    ["unavailable", "Update status unknown."]] as const)("words the %s edition state", (state, words) => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(totals(1, {
      edition: { date: dates[3], issuedAt: "2026-10-07T15:59:00.000Z", state } }))} />);
    expect(within(section()).getByText(/Forecast issued Oct 7, 11:59 AM EDT \(1 minute ago\)/)).toBeTruthy();
    expect(forecastOf(1).getByText(words)).toBeTruthy();
  });

  it("states the forecast cutoff without claiming a news check", () => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={{ status: "ready", games: [totals(1)], readAt: "2026-10-07T16:00:00.000Z" }} />);
    expect(screen.getByText(/Later news is not included\./)).toBeTruthy();
    expect(screen.queryByText(/news read|news could not|scratch|nobody|marked out|ruled out/i)).toBeNull();
  });

  it("says a later game without its own forecast has none yet, on one line", () => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(totals(1), totals(2, { edition: null }, none))} />);
    expect(forecastOf(2).getByText("No forecast yet for this game.")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Game 2 team forecast" }).querySelector("dl")).toBeNull();
    expect(document.querySelectorAll("dl")).toHaveLength(1);
    expect(forecastOf(1).getByText("Goals")).toBeTruthy();
  });

  it.each([
    ["unavailable", "Team forecasts are unavailable right now. The schedule here is not affected."],
    ["loading", "Loading team forecasts…"],
  ] as const)("says %s in plain words and never as no forecast", (status, words) => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={{ status, games: [], readAt: null }} />);
    expect(within(section()).getByRole("status").textContent).toBe(words);
    expect(screen.queryByText(/No forecast yet|Forecast for \d/)).toBeNull();
    expect(screen.queryByRole("group", { name: /team forecast/ })).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("takes only this team's row for a game", () => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(totals(1, { teamId: 13, team: "FLA" }))} />);
    expect(forecastOf(1).getByText("No forecast yet for this game.")).toBeTruthy();
    expect(screen.queryByText("2.4")).toBeNull();
  });

  it("drops a game's forecast once it starts, finishes or is postponed", () => {
    const forecasts = ready(totals(1));
    const { rerender } = render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={forecasts} />);
    expect(screen.getByRole("group", { name: "Game 1 team forecast" })).toBeTruthy();
    for (const change of [{ gameState: "LIVE" }, { gameState: "OFF" }, { gameScheduleState: "PPD" }]) {
      rerender(<TeamDetails {...defaults} schedule={{ ...forecastSchedule, THU: { ...forecastSchedule.THU, ...change } }} forecasts={forecasts} />);
      expect(screen.queryByRole("group", { name: "Game 1 team forecast" })).toBeNull();
    }
    rerender(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={forecasts} asOf={starts[0]} />);
    expect(screen.queryByRole("group", { name: "Game 1 team forecast" })).toBeNull();
  });

  it.each([
    ["the forecast starts first", "22:00", "23:00", dates[3]],
    ["the schedule starts first", "23:00", "22:00", dates[3]],
    ["the day changed", "23:00", "23:00", dates[4]],
  ])("withholds stale numbers and coverage when %s", (_label, forecastTime, scheduleTime, scheduleDate) => {
    const forecasts = { ...ready(totals(1, { startsAt: dates[3] + "T" + forecastTime + ":00Z" }))!,
      readAt: "2026-10-08T21:58:00Z" };
    const schedule = { THU: game(1, scheduleDate, "FUT", { startTimeUTC: dates[3] + "T" + scheduleTime + ":00Z" }) };
    const view = (time: string) => <TeamDetails {...defaults} schedule={schedule} forecasts={forecasts} asOf={dates[3] + "T" + time + ":00Z"} />;
    const { rerender } = render(view("21:58"));
    for (const time of ["21:59", "22:00", "22:01"]) {
      rerender(view(time));
      expect.soft(screen.queryByText("Goals"), time).toBeNull();
      expect.soft(screen.queryByText(/Forecast issued/), time).toBeNull();
      expect.soft(document.querySelector("[data-category]"), time).toBeNull();
    }
  });

  it("matches the same future instant across timestamp formats and drops it at puck drop", () => {
    const props = { ...defaults, schedule: { THU: forecastSchedule.THU },
      forecasts: ready(totals(1, { startsAt: "2026-10-08T19:00:00-04:00" })) };
    const { rerender } = render(<TeamDetails {...props} asOf="2026-10-08T22:59:59Z" />);
    expect(cell(1, /^Goals$/)).toContain("2.4");
    expect(within(section()).getByText(/Forecast issued/)).toBeTruthy();
    rerender(<TeamDetails {...props} asOf={starts[0]} />);
    expect(screen.queryByText("Goals")).toBeNull();
    expect(within(section()).queryByText(/Forecast issued/)).toBeNull();
  });

  it("keeps the games of an excluded day and of next week, with their own forecasts", () => {
    render(<TeamDetails {...defaults} extended excludedDays={["THU"]} coveredDates={[...dates, "2026-10-12"]}
      schedule={{ ...forecastSchedule, nMON: game(3, "2026-10-12", "FUT", { startTimeUTC: "2026-10-12T23:00:00Z" }) }}
      forecasts={ready(totals(1), totals(3, { gameId: 3, date: "2026-10-12", startsAt: "2026-10-12T23:00:00Z" }))} />);
    expect(screen.getByRole("group", { name: "Game 1 team forecast" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Game 3 team forecast" })).toBeTruthy();
  });

  it("labels historical selections without live remaining predictions", () => {
    render(<TeamDetails {...defaults} asOf="2026-10-20T12:00:00Z" schedule={{ SUN: game(2, dates[6]) }} />);
    expect(screen.getByText(/Historical selection — no live remaining forecasts/)).toBeTruthy();
    expect(screen.getByText(/0 games left through Sun, Oct 11/)).toBeTruthy();
  });
});

function RowDisclosure({ extended = false }: { extended?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  return <table><tbody><TeamRow teamId={12} extended={extended} rank={1} totalGamesPlayed={0}
    totalOffNights={0} weekScore={-100} excludedDays={[]} games={[]}
    expanded={expanded} onToggle={() => setExpanded((value) => !value)}
    details={<TeamDetails {...defaults} />} /></tbody></table>;
}

function TransposedDisclosure() {
  const [expanded, setExpanded] = useState(new Set<number>());
  const [excludedDays, setExcludedDays] = useState<EXTENDED_DAY_ABBREVIATION[]>([]);
  return <TransposedGrid sortedTeams={[
    { teamId: 12, totalGamesPlayed: 1, totalOffNights: 1, weekScore: 1 },
    { teamId: 13, totalGamesPlayed: 2, totalOffNights: 1, weekScore: 2 },
  ]} games={[]} excludedDays={excludedDays} setExcludedDays={setExcludedDays}
    extended={false} start={dates[0]} mode="7-Day" expandedTeamIds={expanded}
    onToggleTeam={(id) => setExpanded((current) => { const next = new Set(current); next.has(id) ? next.delete(id) : next.add(id); return next; })}
    renderTeamDetails={(teamId) => <TeamDetails {...defaults} teamId={teamId} />} />;
}

describe("Game Grid team previews: what a visitor reads", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const visit = (extra: Partial<TeamDetailsProps> = {}) => {
    vi.stubEnv("NODE_ENV", "production");
    return render(<TeamDetails {...defaults} schedule={forecastSchedule} forecasts={ready(totals(1))} {...extra} />);
  };
  const retrieved = (at: string) => Object.fromEntries(dates.map(date => [date, at]));

  it("shows no source times, source notes, unknown venue or unknown slate", () => {
    const { container } = visit({ scheduleRetrievedAtByDate: retrieved("2026-10-07T15:59:00Z") });
    for (const text of ["Schedule retrieved", "source freshness", "Venue unavailable", "slate", "2026-10-07T"]) {
      expect(container.textContent).not.toContain(text);
    }
    expect(screen.queryByText(/may be missing/)).toBeNull();
  });

  it("keeps development schedule diagnostics in the info panel and omits the arena", () => {
    render(<TeamDetails {...defaults} schedule={forecastSchedule} scheduleRetrievedAtByDate={retrieved("2026-10-07T15:59:00Z")} />);
    expect(screen.queryByText(/Schedule retrieved/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About team forecasts" }));
    expect(screen.getByText(/Schedule retrieved: 2026-10-07T15:59:00Z/)).toBeTruthy();
    expect(screen.getByText(/Schedule source freshness unavailable/)).toBeTruthy();
    expect(screen.queryByText(/Venue unavailable/)).toBeNull();
  });

  it("says once, in one sentence, when the schedule is more than a day old", () => {
    visit({ scheduleRetrievedAtByDate: retrieved("2026-09-30T12:00:00Z") });
    expect(screen.getAllByText("This schedule was last loaded on Sep 30, so a late change may be missing.")).toHaveLength(1);
  });

  it.each([
    ["identical duplicates and excess minutes", one(null, "unavailable", 19, 19, 1), "19 of 19 skaters, but their forecast ice time does not fit one game."],
    ["two different lines", { ...one(null, "unavailable", 19, 19, 1), reason: "conflicting_lines" as const }, "19 of 19 skaters, but one has two different forecasts."],
    ["forecasts that disagree", one(null, "unavailable", 0, 19), "The forecasts for this game do not agree."],
  ])("gives the reason for an unavailable number: %s", (_label, category, reason) => {
    visit({ forecasts: ready(totals(1, {}, { A: category })) });
    expect(cell(1, /^Assists$/)).toBe(`AssistsN/A, Unavailable. ${reason}`);
  });
});

describe("Game Grid team previews: what was read when", () => {
  const read = "2026-10-07T16:00:00.000Z";
  const at = (asOf: string, extra: Partial<TeamGameTotals> = {}) => render(<TeamDetails {...defaults} asOf={asOf}
    schedule={forecastSchedule} forecasts={{ status: "ready", games: [totals(1, extra)], readAt: read }} />);

  it("never declares the lineup clear, even for an empty list of FORGE exclusions", () => {
    const { container } = at("2026-10-07T16:00:00Z");
    expect(container.textContent).not.toMatch(/ruled out|nobody|no skaters marked out|news read|latest news|late scratch/i);
    expect(screen.getByText(/Later news is not included\./)).toBeTruthy();
  });

  it("names only the skaters the forecast excluded", () => {
    at("2026-10-07T16:00:00Z", { ruledOut: [{ name: "A. Example", when: "at_forecast" }] });
    expect(forecastOf(1).getByText("Ruled out by the forecast, not counted: A. Example.")).toBeTruthy();
  });

  it("shows when the numbers were read, not the present time, and asks for a refresh after an hour", () => {
    const { container } = at("2026-10-08T00:00:00Z");
    expect(screen.getByText("Refresh for an updated forecast.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "About team forecasts" }));
    expect(screen.getAllByText("Numbers read at Oct 7, 12:00 PM EDT.")).toHaveLength(1);
    expect(container.textContent).not.toContain("Forecast check:");
    expect(container.textContent).not.toContain("8:00 PM");
  });

  it("asks for no refresh within the hour, and claims no news it did not read", () => {
    at("2026-10-07T16:59:00Z");
    fireEvent.click(screen.getByRole("button", { name: "About team forecasts" }));
    expect(within(section()).getByText("Numbers read at Oct 7, 12:00 PM EDT.")).toBeTruthy();
    expect(screen.queryByText(/Refresh for an updated forecast/)).toBeNull();
  });
});

describe("Game Grid team disclosures", () => {
  it.each([false, true])("associates the compact row with its sibling panel and restores focus (extended %s)", (extended) => {
    render(<RowDisclosure extended={extended} />);
    const trigger = screen.getByRole("button", { name: "Show Carolina Hurricanes upcoming category forecasts" });
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.closest("a")).toBeNull();
    expect(screen.getByRole("link", { name: "Open Carolina Hurricanes Team HQ" }).getAttribute("href")).toBe("/stats/team/CAR");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-label")).toBe("Hide Carolina Hurricanes upcoming category forecasts");
    const panel = document.getElementById(trigger.getAttribute("aria-controls")!);
    expect(panel?.closest("td")?.getAttribute("colspan")).toBe("11");
    const close = screen.getByRole("button", { name: "Close Carolina Hurricanes game previews" });
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("game-grid-team-details-12")).toBeNull();
  });

  it("keeps transposed panels anchored to team identity across sorting and independent closes", () => {
    render(<TransposedDisclosure />);
    const carolina = screen.getByRole("button", { name: "Show Carolina Hurricanes upcoming category forecasts" });
    const florida = screen.getByRole("button", { name: "Show Florida Panthers upcoming category forecasts" });
    fireEvent.click(carolina);
    fireEvent.click(florida);
    expect(document.getElementById("game-grid-team-details-12")?.querySelector("h2")?.textContent).toBe("Carolina Hurricanes game previews");
    expect(document.getElementById("game-grid-team-details-13")?.querySelector("h2")?.textContent).toBe("Florida Panthers game previews");
    expect(document.getElementById("game-grid-team-details-12")?.closest("table")).toBeNull();
    fireEvent.click(screen.getAllByRole("columnheader").find((cell) => cell.textContent === "Total GP" && cell.getAttribute("style"))!);
    expect(carolina.getAttribute("aria-expanded")).toBe("true");
    expect(florida.getAttribute("aria-expanded")).toBe("true");
    const close = screen.getByRole("button", { name: "Close Carolina Hurricanes game previews" });
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement).toBe(carolina);
    expect(document.getElementById("game-grid-team-details-12")).toBeNull();
    expect(document.getElementById("game-grid-team-details-13")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Florida Panthers Team HQ" }).getAttribute("href")).toBe("/stats/team/FLA");
  });
});

// P53 CW216: Dec 31 decision supersedes old untimed-Sunday count.
// These cases reproduced red on the unchanged base before the repair.
describe("P53 CW216 newer user rule", () => {
  const wed = game(8, dates[2], "FUT", { startTimeUTC: "2026-10-07T23:00:00Z" });
  const thu = forecastSchedule.THU;
  const sunUntimed = game(2, dates[6], "FUT");
  const sunTimed = forecastSchedule.SUN;
  const forecastRows = ready(totals(8, { date: dates[2], startsAt: "2026-10-07T23:00:00Z" }), totals(1), totals(2));
  const cardsOn = (date: string) => screen.queryAllByRole("listitem")
    .filter(item => item.querySelector("time")?.dateTime === date);
  it.each([false, true])("separates an untimed Sunday from two timed games, then counts it once (extended=%s)", extended => {
    const nextDates = [...dates, "2026-10-12", "2026-10-13", "2026-10-14"];
    const coveredDates = extended ? nextDates : dates;
    const view = (replacement: PreviewFixture) => <TeamDetails {...defaults}
      extended={extended} coveredDates={coveredDates} scheduleCoverage={{ known: coveredDates.length, expected: coveredDates.length }}
      schedule={{ WED: wed, THU: thu, SUN: replacement, nMON: game(9, "2026-10-12", "FUT") }} forecasts={forecastRows} />;
    const { rerender } = render(view(sunUntimed));
    expect.soft(section().textContent).toMatch(/2 games left.*1 more without a start time/);
    expect.soft(cardsOn(dates[6])).toHaveLength(1);
    expect.soft(screen.queryByRole("group", { name: "Game 2 team forecast" })).toBeNull();
    expect.soft(screen.queryAllByRole("group", { name: /^Game \d+ team forecast$/ })).toHaveLength(2);
    // Same dated replacement acquires a proven start. Never accumulate the prior unknown.
    rerender(view(sunTimed));
    expect.soft(screen.getByText("3 games left through Sun, Oct 11")).toBeTruthy();
    expect.soft(section().textContent).not.toMatch(/more without a start time/);
    expect.soft(cardsOn(dates[6])).toHaveLength(1);
    expect.soft(screen.queryAllByRole("group", { name: "Game 2 team forecast" })).toHaveLength(1);
  });

  const paused = game(2, dates[0], "POSTPONED", { gameScheduleState: "PPD" });
  it.each([false, true])("keeps original Monday postponement beside the untimed Sunday replacement, input reversed=%s", reverse => {
    const schedule = (replacement: PreviewFixture): WeekData => Object.fromEntries(reverse
      ? [["SUN", replacement], ["THU", thu], ["MON", paused]]
      : [["MON", paused], ["THU", thu], ["SUN", replacement]]);
    const { rerender } = render(<TeamDetails {...defaults} schedule={schedule(sunUntimed)} forecasts={forecastRows} />);
    const notices = screen.queryAllByText("Postponed");
    expect.soft(notices).toHaveLength(1);
    expect.soft(notices[0]?.closest("p")?.querySelector("time")?.dateTime).toBe(dates[0]);
    expect.soft(cardsOn(dates[6])).toHaveLength(1);
    expect.soft(screen.queryByRole("group", { name: "Game 2 team forecast" })).toBeNull();
    rerender(<TeamDetails {...defaults} schedule={schedule(sunTimed)} forecasts={forecastRows} />);
    expect.soft(screen.queryByText("Postponed")).toBeNull();
    expect.soft(cardsOn(dates[6])).toHaveLength(1);
    expect.soft(screen.queryAllByRole("group", { name: "Game 2 team forecast" })).toHaveLength(1);
    expect.soft(screen.getByText("2 games left through Sun, Oct 11")).toBeTruthy();
  });

  it("keeps an excluded untimed Sunday and next-week date out of the separate count", () => {
    const nextDates = [...dates, "2026-10-12", "2026-10-13", "2026-10-14"];
    render(<TeamDetails {...defaults} extended coveredDates={nextDates} scheduleCoverage={{ known: 10, expected: 10 }}
      excludedDays={["SUN"]} schedule={{ WED: wed, THU: thu, SUN: sunUntimed, nMON: game(9, "2026-10-12", "FUT") }}
      forecasts={forecastRows} />);
    expect(screen.getByText("2 games left through Sun, Oct 11")).toBeTruthy();
    expect(section().textContent).not.toMatch(/more without a start time/);
    expect(cardsOn(dates[6])[0].textContent).toContain("Excluded date");
    expect(cardsOn("2026-10-12")[0].textContent).toContain("Next week");
    expect(screen.queryByRole("group", { name: "Game 2 team forecast" })).toBeNull();
  });

  it("preserves covered bye, unavailable schedule and cancelled controls", () => {
    const { rerender } = render(<TeamDetails {...defaults} />);
    expect(screen.getByText("0 games left through Sun, Oct 11")).toBeTruthy();
    expect(screen.getByText("No upcoming games in this selection.")).toBeTruthy();
    rerender(<TeamDetails {...defaults} coveredDates={undefined} scheduleCoverage={undefined}/>);
    expect(screen.getByText("Games left unknown through Sun, Oct 11")).toBeTruthy();
    expect(screen.queryByText(/0 games left/)).toBeNull();
    rerender(<TeamDetails {...defaults} schedule={{ SUN: game(2, dates[6], "CNCL") }} forecasts={forecastRows} />);
    expect(screen.getByText("0 games left through Sun, Oct 11")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Game 2 team forecast" })).toBeNull();
    expect(screen.queryByRole("listitem")).toBeNull();
  });
});

describe("P53 CW216 guard controls", () => {
  it("keeps unknown schedule distinct from a dated untimed-only selection", () => {
    const untimed = game(2, dates[6], "FUT");
    const { rerender } = render(<TeamDetails {...defaults} schedule={{ SUN: untimed }} />);
    expect(screen.getByText("0 games left through Sun, Oct 11, 1 more without a start time")).toBeTruthy();
    rerender(<TeamDetails {...defaults} scheduleCoverage={undefined} coveredDates={undefined} schedule={{ SUN: untimed }} />);
    expect(screen.getByText("Games left unknown through Sun, Oct 11, 1 more without a start time")).toBeTruthy();
    rerender(<TeamDetails {...defaults} schedule={{ SUN: game(2, "", "FUT") }} />);
    expect(screen.getByText("Games left unknown through Sun, Oct 11")).toBeTruthy();
    rerender(<TeamDetails {...defaults} schedule={{ SUN: game(2, dates[6], "UNKNOWN") }} />);
    expect(screen.getByText("Games left unknown through Sun, Oct 11")).toBeTruthy();
  });
  it("keeps a postponement visible for conflicting timed copies and suppresses forecasts", () => {
    const paused = game(2, dates[0], "POSTPONED", { gameScheduleState: "PPD" });
    const conflict = game(2, dates[4], "FUT", { startTimeUTC: dates[4] + "T23:00:00Z" });
    render(<TeamDetails {...defaults} schedule={{ MON: paused, FRI: conflict, SUN: forecastSchedule.SUN }}
      forecasts={ready(totals(2))} />);
    expect(screen.getAllByText("Postponed")).toHaveLength(1);
    expect(screen.getByText("Games left unknown through Sun, Oct 11")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Game 2 team forecast" })).toBeNull();
  });
  it("resolves identical timed copies as one, and retains two distinct original postponed dates until timed", () => {
    const paused = game(2, dates[0], "POSTPONED", { gameScheduleState: "PPD" });
    const pausedAgain = game(2, dates[1], "POSTPONED", { gameScheduleState: "PPD" });
    const untimed = game(2, dates[6], "FUT");
    const { rerender } = render(<TeamDetails {...defaults} schedule={{ MON: paused, TUE: pausedAgain, SUN: untimed }} />);
    expect(screen.getAllByText("Postponed")).toHaveLength(2);
    rerender(<TeamDetails {...defaults} schedule={{ MON: paused, TUE: pausedAgain, SAT: forecastSchedule.SUN, SUN: forecastSchedule.SUN }}
      forecasts={ready(totals(2))} />);
    expect(screen.queryByText("Postponed")).toBeNull();
    expect(screen.getByText("1 game left through Sun, Oct 11")).toBeTruthy();
    expect(screen.getAllByRole("group", { name: "Game 2 team forecast" })).toHaveLength(1);
  });
});

it("P53 CW216 keeps date-only starts untimed and applies exclusions to the real dated duplicate", () => {
  const dateOnly = game(2, dates[6], "FUT", { startTimeUTC: dates[6] });
  const { rerender } = render(<TeamDetails {...defaults} schedule={{ SUN: dateOnly }} forecasts={ready(totals(2))} />);
  expect(screen.getByText("0 games left through Sun, Oct 11, 1 more without a start time")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Game 2 team forecast" })).toBeNull();
  rerender(<TeamDetails {...defaults} excludedDays={["SAT"]} schedule={{ SAT: forecastSchedule.SUN, SUN: forecastSchedule.SUN }} forecasts={ready(totals(2))} />);
  expect(screen.getByText("1 game left through Sun, Oct 11")).toBeTruthy();
  expect(screen.getAllByRole("group", { name: "Game 2 team forecast" })).toHaveLength(1);
  rerender(<TeamDetails {...defaults} excludedDays={["SUN"]} schedule={{ SAT: forecastSchedule.SUN, SUN: forecastSchedule.SUN }} forecasts={ready(totals(2))} />);
  expect(screen.getByText("0 games left through Sun, Oct 11")).toBeTruthy();
});

describe("P53 R2 stale timed copy is not the replacement", () => {
  it.each([[false,false],[false,true],[true,false],[true,true]])("keeps original and later untimed across window extended=%s, insertion reversed=%s", (extended, reverse) => {
    const paused = game(2, dates[0], "POSTPONED", { gameScheduleState: "PPD" });
    const stale = game(2, dates[1], "FUT", { startTimeUTC: dates[1] + "T23:00:00Z" });
    const untimed = game(2, dates[6], "FUT");
    const timed = forecastSchedule.SUN;
    const coveredDates = extended ? [...dates, "2026-10-12", "2026-10-13", "2026-10-14"] : dates;
    const schedule = (sun: PreviewFixture): WeekData => {
      const entries = [["MON", paused], ["TUE", stale], ["THU", forecastSchedule.THU], ["SUN", sun]] as const;
      return Object.fromEntries(reverse ? [...entries].reverse() : entries);
    };
    const view = (sun: PreviewFixture) => <TeamDetails {...defaults} extended={extended}
      coveredDates={coveredDates} scheduleCoverage={{ known: coveredDates.length, expected: coveredDates.length }}
      schedule={schedule(sun)} forecasts={ready(totals(1),totals(2),totals(2,{date:dates[1],startsAt:dates[1]+"T23:00:00Z"}))}/>;
    const { rerender } = render(view(untimed));
    expect.soft(screen.queryByText("1 game left through Sun, Oct 11, 1 more without a start time")).toBeTruthy();
    expect.soft(screen.queryByText("Postponed")?.closest("p")?.querySelector("time")?.dateTime).toBe(dates[0]);
    expect.soft(screen.queryAllByRole("listitem").map(el=>el.querySelector("time")?.dateTime)).toEqual([dates[3],dates[6]]);
    expect.soft(screen.queryByRole("group",{name:"Game 2 team forecast"})).toBeNull();
    rerender(view(timed));
    expect.soft(screen.queryByText("2 games left through Sun, Oct 11")).toBeTruthy();
    expect.soft(screen.queryByText("Postponed")).toBeNull();
    expect.soft(screen.queryAllByRole("listitem").map(el=>el.querySelector("time")?.dateTime)).toEqual([dates[3],dates[6]]);
    expect.soft(screen.queryAllByRole("group",{name:"Game 2 team forecast"})).toHaveLength(1);
  });
});

it("P53 R2 competing still-future older time remains unclear until it elapses", () => {
  const paused=game(2,dates[0],"POSTPONED",{gameScheduleState:"PPD"});
  const older=game(2,dates[3],"FUT",{startTimeUTC:dates[3]+"T23:00:00Z"});
  const untimed=game(2,dates[6],"FUT");
  const view=(sun:PreviewFixture,asOf=defaults.asOf)=> <TeamDetails {...defaults} asOf={asOf}
    schedule={{MON:paused,THU:older,SUN:sun}} forecasts={ready(totals(2))}/>;
  const {rerender}=render(view(untimed));
  expect(screen.getByText("Games left unknown through Sun, Oct 11")).toBeTruthy();
  expect(screen.getByText("Postponed")).toBeTruthy();
  expect(screen.queryByRole("group",{name:"Game 2 team forecast"})).toBeNull();
  rerender(view(forecastSchedule.SUN));
  expect(screen.getByText("Games left unknown through Sun, Oct 11")).toBeTruthy();
  expect(screen.getByText("Postponed")).toBeTruthy();
  rerender(view(forecastSchedule.SUN,"2026-10-09T16:00:00Z"));
  expect(screen.getByText("1 game left through Sun, Oct 11")).toBeTruthy();
  expect(screen.queryByText("Postponed")).toBeNull();
  expect(screen.getAllByRole("group",{name:"Game 2 team forecast"})).toHaveLength(1);
});

describe("P53 R3 NHL timing and inactive-copy controls", () => {
  it.each([undefined,"2026-10-11T23:00:00Z"])("TBD replacement with start %s is not a forecast or total", startTimeUTC => {
    const paused=game(2,dates[0],"POSTPONED",{gameScheduleState:"PPD"});
    const pending=game(2,dates[6],"FUT",{gameScheduleState:"TBD",startTimeUTC});
    const view=(sun:PreviewFixture)=><TeamDetails {...defaults} schedule={{MON:paused,THU:forecastSchedule.THU,SUN:sun}} forecasts={ready(totals(1),totals(2))}/>;
    const {rerender}=render(view(pending));
    expect.soft(screen.queryByText("1 game left through Sun, Oct 11, 1 more without a start time")).toBeTruthy();
    expect.soft(screen.queryByText("Postponed")).toBeTruthy();
    expect.soft(screen.queryByRole("group",{name:"Game 2 team forecast"})).toBeNull();
    expect.soft(screen.queryByText("TBD")).toBeTruthy();
    rerender(view({...forecastSchedule.SUN,gameScheduleState:"OK"}));
    expect.soft(screen.queryByText("2 games left through Sun, Oct 11")).toBeTruthy();
    expect.soft(screen.queryByText("Postponed")).toBeNull();
    expect.soft(screen.queryAllByRole("group",{name:"Game 2 team forecast"})).toHaveLength(1);
  });
  it.each([["PPD","POSTPONED",true],["CNCL","FUT",false]] as const)("later %s removes an elapsed old FUT copy", (gameScheduleState,gameState,postponed)=>{
    render(<TeamDetails {...defaults} schedule={{
      TUE:game(2,dates[1],"FUT",{startTimeUTC:dates[1]+"T23:00:00Z"}),
      SAT:game(2,dates[5],gameState,{gameScheduleState})
    }} forecasts={ready(totals(2,{date:dates[1],startsAt:dates[1]+"T23:00:00Z"}))}/>);
    expect.soft(screen.queryByText("0 games left through Sun, Oct 11")).toBeTruthy();
    expect.soft(!!screen.queryByText("Postponed")).toBe(postponed);
    expect.soft(screen.queryByRole("group",{name:"Game 2 team forecast"})).toBeNull();
  });
});

it.each(["PPD","CNCL"])("P53 R5 later inactive %s preserves an earlier open timed copy",state=>{
  const older=game(2,dates[3],"FUT",{startTimeUTC:dates[3]+"T23:00:00Z"});
  const newer=game(2,dates[5],"FUT",{gameScheduleState:state});
  render(<TeamDetails {...defaults} schedule={{THU:older,SAT:newer}} forecasts={ready(totals(2,{date:dates[3],startsAt:dates[3]+"T23:00:00Z"}))}/>);
  expect(screen.getByText("1 game left through Sun, Oct 11")).toBeTruthy();
  expect(screen.queryByText("Postponed")).toBeNull();
  expect(screen.getAllByRole("group",{name:"Game 2 team forecast"})).toHaveLength(1);
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
});

describe("P53 R4 same-date copies use the most cautious state",()=>{
  it.each(["TBD","PPD","CNCL"].flatMap(state=>[false,true].flatMap(reverse=>[false,true].map(extended=>[state,reverse,extended] as const))))(
    "same date %s overrides timed OK, slots reversed=%s, extended=%s",(state,reverse,extended)=>{
      const paused=game(2,dates[0],"POSTPONED",{gameScheduleState:"PPD"});
      const ok={...forecastSchedule.SUN,gameScheduleState:"OK"};
      const cautious={...ok,gameScheduleState:state};
      const coveredDates=extended?[...dates,"2026-10-12","2026-10-13","2026-10-14"]:dates;
      const view=(conflict:boolean)=><TeamDetails {...defaults} extended={extended} coveredDates={coveredDates}
        schedule={{MON:paused,THU:forecastSchedule.THU,SAT:reverse?ok:conflict?cautious:ok,SUN:reverse&&conflict?cautious:ok}}
        scheduleCoverage={{known:coveredDates.length,expected:coveredDates.length}}
        forecasts={ready(totals(1),totals(2))}/>;
      const {rerender}=render(view(true));
      expect.soft(screen.queryByText("1 game left through Sun, Oct 11"+(state==="TBD"?", 1 more without a start time":""))).toBeTruthy();
      expect.soft(screen.queryAllByText("Postponed").some(el=>el.closest("p")?.querySelector("time")?.dateTime===dates[0])).toBe(true);
      expect.soft(screen.queryByRole("group",{name:"Game 2 team forecast"})).toBeNull();
      expect.soft(screen.queryByText("TBD")!==null).toBe(state==="TBD");
      rerender(view(false));
      expect.soft(screen.queryByText("2 games left through Sun, Oct 11")).toBeTruthy();
      expect.soft(screen.queryByText("Postponed")).toBeNull();
      expect.soft(screen.queryAllByRole("group",{name:"Game 2 team forecast"})).toHaveLength(1);
    });
});

describe("P53 R5 moved up to a real earlier game",()=>{
  it.each([false,true].flatMap(played=>[false,true].map(reverse=>[played,reverse] as const)))(
    "Saturday to Thursday, played=%s, insertion reversed=%s",(played,reverse)=>{
      const moved=game(2,dates[3],played?"FINAL":"FUT",{gameScheduleState:"OK",startTimeUTC:dates[3]+"T23:00:00Z"});
      const old=game(2,dates[5],"POSTPONED",{gameScheduleState:"PPD"});
      const sun=game(3,dates[6],"FUT",{gameScheduleState:"OK",startTimeUTC:dates[6]+"T23:00:00Z"});
      const slots=[["THU",moved],["SAT",old],["SUN",sun]] as const;
      render(<TeamDetails {...defaults} asOf={played?"2026-10-09T16:00:00Z":defaults.asOf}
        schedule={Object.fromEntries(reverse?[...slots].reverse():slots)}
        forecasts={ready(totals(2,{date:dates[3],startsAt:dates[3]+"T23:00:00Z"}),totals(3,{date:dates[6],startsAt:dates[6]+"T23:00:00Z"}))}/>);
      expect.soft(screen.queryByText((played?"1 game":"2 games")+" left through Sun, Oct 11")).toBeTruthy();
      expect.soft(screen.queryByText("Postponed")).toBeNull();
      expect.soft(screen.queryAllByRole("group",{name:"Game 2 team forecast"})).toHaveLength(played?0:1);
      expect.soft(screen.queryAllByRole("group",{name:"Game 3 team forecast"})).toHaveLength(1);
    });
});
