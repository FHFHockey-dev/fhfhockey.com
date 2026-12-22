import React from "react";
import { addDays, format, parseISO } from "date-fns";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAYS, EXTENDED_DAYS, GameData, WeekData } from "lib/NHL/types";
import DesktopMasterTable from "./DesktopMasterTable";
import Header from "./Header";
import TransposedGrid from "./TransposedGrid";
import { getPastDays } from "./utils/date-func";

// One team plays a different opponent on the 1st, 4th and last date. useSchedule stores games by position from the first date.
const teams = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, { id: i + 1, name: `Team ${i + 1}`, abbreviation: `T${i + 1}`, logo: `/${i + 1}.svg` }]));
vi.mock("hooks/useTeams", () => ({ useTeamsMap: () => teams }));
vi.mock("./contexts/GameGridContext", () => ({ useTeam: (id: number) => teams[id],
  useGoaliePresentation: () => ({ enabled: false, requested: false, snapshot: null, contextKey: "", asOf: "2026-11-01T12:00:00Z", status: "unavailable" }) }));
vi.mock("./GoalieMatchupCell", () => ({ default: ({ game }: { game: GameData }) => <span data-testid="game" data-date={game.gameDate} /> }));
vi.mock("next/image", () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }));
vi.mock("next/legacy/image", () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }));
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const STARTS = Array.from({ length: 7 }, (_, i) => format(addDays(parseISO("2026-11-16"), i), "yyyy-MM-dd"));
const dateAt = (start: string, index: number) => addDays(parseISO(start), index);
const keysFor = (extended: boolean) => (extended ? EXTENDED_DAYS : DAYS);
const labelAt = (start: string, index: number) =>
  `${index >= 7 ? "NEXT " : ""}${format(dateAt(start, index), "EEE").toUpperCase()}`;
function buildRow(start: string, extended: boolean) {
  const row: WeekData & { teamId: number } = { teamId: 1 };
  [0, 3, keysFor(extended).length - 1].forEach((index, n) => {
    row[keysFor(extended)[index]] = { id: 100 + n, season: 20262027, gameType: 2, gameDate: format(dateAt(start, index), "yyyy-MM-dd"),
      homeTeam: { id: 1 }, awayTeam: { id: n + 2 } } as GameData;
  });
  return { ...row, totalGamesPlayed: 3, totalOffNights: 0, weekScore: 0 };
}
const cases = STARTS.flatMap((start) => [false, true].map((extended) => [format(parseISO(start), "EEE"), extended ? 10 : 7, start, extended] as const));

describe.each(cases)("a grid opened on %s for %i days", (_name, count, start, extended) => {
  const expectSwitches = (setExcludedDays: ReturnType<typeof vi.fn>) => {
    const switches = screen.getAllByRole("switch", { name: /^Include .+ games$/ });
    expect(switches.map((s) => s.getAttribute("aria-label"))).toEqual(Array.from({ length: count }, (_, i) => `Include ${labelAt(start, i)} games`));
    switches.forEach((s, i) => {
      fireEvent.click(s);
      const next = setExcludedDays.mock.calls.at(-1)![0];
      // The switch must exclude the date it sits on: the same slot the totals read.
      expect(typeof next === "function" ? next([]) : next).toEqual([keysFor(extended)[i]]);
    });
  };

  it("desktop table: every game sits under its own date", () => {
    const setExcludedDays = vi.fn();
    render(<DesktopMasterTable start={start} extended={extended} scheduleRows={[buildRow(start, extended)]} gamesPerDay={Array(count).fill(1)}
      excludedDays={[]} setExcludedDays={setExcludedDays} opponentMetricsByTeamId={{}} opponentMetricColumns={[]}
      opponentLeagueAverages={{ avgXgf: null, avgXga: null, avgSf: null, avgSa: null, avgGoalFor: null, avgGoalAgainst: null, avgWinPct: null }}
      opponentMetricsLoading={false} opponentMetricsError={null} fourWeekSummaryByTeamId={{}}
      fourWeekAverages={{ gamesPlayed: null, offNights: null, avgOpponentPointPct: null, score: null }} />);
    const totals = within(screen.getByText("GP/Day").closest("tr")!).getAllByRole("cell");
    const first = totals.findIndex((cell) => cell.textContent?.startsWith("GP/Day")) + 1;
    const cells = within(screen.getByRole("link", { name: "Open Team 1 Team HQ" }).closest("tr")!).getAllByRole("cell").slice(first, first + count);
    const shown = cells.map((cell) => cell.querySelector("[data-testid=game]")?.getAttribute("data-date") ?? null);
    expect(shown).toEqual(Array.from({ length: count }, (_, i) => [0, 3, count - 1].includes(i) ? format(dateAt(start, i), "yyyy-MM-dd") : null));
    expectSwitches(setExcludedDays);
  });

  it("phone header: each switch excludes the date it sits on", () => {
    const setExcludedDays = vi.fn();
    render(<table><Header start={start} end={start} extended={extended} setSortKeys={vi.fn()} excludedDays={[]} setExcludedDays={setExcludedDays}
      gamesPerDay={Array(count).fill(1)} {...({} as any)} /></table>);
    expectSwitches(setExcludedDays);
  });

  it("vertical grid: weekday and date agree", () => {
    const setExcludedDays = vi.fn();
    render(<TransposedGrid start={start} mode={extended ? "10-Day-Forecast" : "7-Day"} extended={extended} sortedTeams={[buildRow(start, extended)]}
      games={Array(count).fill(1)} excludedDays={[]} setExcludedDays={setExcludedDays} />);
    expect(screen.getAllByText((_, el) => el?.tagName === "TH" && /\d+\/\d+$/.test(el.textContent ?? "")).map((el) => el.textContent))
      .toEqual(Array.from({ length: count }, (_, i) => `${labelAt(start, i)} ${format(dateAt(start, i), "M/d")}`));
    expectSwitches(setExcludedDays);
  });
});

describe("days already past", () => {
  it.each(STARTS)("counts from the grid's first date, not from Monday (%s)", (start) => {
    for (let today = 0; today < 7; today++)
      expect(getPastDays(parseISO(start), dateAt(start, today), DAYS)).toEqual(DAYS.slice(0, today));
  });
  it("matches the previous rule for every day of a Monday week", () => {
    STARTS.forEach((today) => expect(getPastDays(parseISO(STARTS[0]), parseISO(today), DAYS))
      .toEqual(DAYS.slice(0, (parseISO(today).getDay() + 6) % 7)));
  });
});
