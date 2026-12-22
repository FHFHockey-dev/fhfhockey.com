import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DateRangeTeamGrid from "./DateRangeTeamGrid";
import DesktopMasterTable from "./DesktopMasterTable";
import { GoaliePresentationProvider } from "./contexts/GameGridContext";
import FourWeekGrid from "./utils/FourWeekGrid";
import useGoalieGameView, { type GoalieGridReader } from "./utils/useGoalieGameView";

// Stable objects, as the real hooks return.
const { teams, range } = vi.hoisted(() => ({ teams: {}, range: { dates: [], teamDateGames: {}, dateMetaByDate: {}, loading: false, error: null } }));
vi.mock("hooks/useTeams", () => ({ useTeamsMap: () => teams }));
vi.mock("./utils/useDateRangeTeamGrid", async original => ({ ...(await original<object>()),
  default: () => range }));
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Made-up editions only. 02:00Z on Oct 6 is still Oct 5 in Eastern time.
const held = { date: "2026-10-07", state: "held" as const, issuedAt: "2026-10-06T02:00:00.000Z", heldAt: "2026-10-07T10:05:00.000Z" };
const line = "Forecasts from Oct 5; today's update is held.";
const reader = (editions?: object[]): GoalieGridReader => async ({ contextKey }) => ({ version: "goalie-grid-v1", contextKey, boards: [],
  requestedRange: { from: "2026-10-07", through: "2026-10-09" }, ...(editions ? { editions } : {}) }) as any;
const noAverages = { gamesPlayed: null, offNights: null, avgOpponentPointPct: null, score: null };
function Surface({ surface, read, goalies = true }: { surface: "table" | "four-week"; read: GoalieGridReader; goalies?: boolean }) {
  const view = useGoalieGameView([], "scope", goalies, read);
  return <GoaliePresentationProvider value={{ ...view, requested: goalies }}><output>{view.status}</output>
    {surface === "four-week" ? <FourWeekGrid teamDataArray={[]} /> : <DesktopMasterTable start="2026-10-05" extended={false} scheduleRows={[]} gamesPerDay={Array(7).fill(0)}
      excludedDays={[]} setExcludedDays={vi.fn()} opponentMetricsByTeamId={{}} opponentMetricColumns={[]}
      opponentLeagueAverages={{ avgXgf: null, avgXga: null, avgSf: null, avgSa: null, avgGoalFor: null, avgGoalAgainst: null, avgWinPct: null }}
      opponentMetricsLoading={false} opponentMetricsError={null} fourWeekSummaryByTeamId={{}} fourWeekAverages={noAverages} />}
  </GoaliePresentationProvider>;
}

it.each(["table", "four-week"] as const)("the %s says once that an older forecast is showing after a held edition", async surface => {
  render(<Surface surface={surface} read={reader([held])} />);
  expect(await screen.findAllByText(line)).toHaveLength(1);
});
it("the date-range grid says it too", async () => {
  render(<DateRangeTeamGrid start="2026-10-07" end="2026-10-09" goalieView goalieReader={reader([held])} />);
  expect(await screen.findByText(line)).toBeTruthy();
});
it.each([
  ["a current edition", reader([{ date: "2026-10-07", state: "current", issuedAt: "2026-10-07T10:05:00.000Z" }])],
  ["an update still to come", reader([{ date: "2026-10-07", state: "pending", issuedAt: "2026-10-06T10:05:00.000Z" }])],
  ["a held date that is not shown", reader([{ ...held, date: "2026-10-10" }])],
  ["a reply saved before editions were sent", reader()],
])("says nothing for %s", async (_label, read) => {
  render(<Surface surface="table" read={read} />);
  await waitFor(() => expect(screen.getByText("ready")).toBeTruthy());
  expect(screen.queryByText(/update|current forecast/)).toBeNull();
});
it("says nothing in the skater view, which shows no goalie forecast", async () => {
  render(<Surface surface="table" read={reader([held])} goalies={false} />);
  expect(screen.queryByText(line)).toBeNull();
});
