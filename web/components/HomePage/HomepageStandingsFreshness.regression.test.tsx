import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import HomepageStandingsInjuriesSection from "./HomepageStandingsInjuriesSection";

vi.mock("components/common/OptimizedImage", () => ({
  default: ({ alt }: { alt: string }) => <img alt={alt} />,
}));
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("CW5538 standings source age independent of homepage age", () => {
  const now = "2026-12-31T15:00:00.000Z";
  const row = (date: string) => ({
    teamName: "Invented Boston", teamAbbreviation: "BOS", leagueSequence: 1,
    gamesPlayed: 5, wins: 3, losses: 2, otLosses: 0, points: 6, pointPercentage: .6,
    streak: "W1", date,
  });
  function mount(date: string) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(now));
    render(<HomepageStandingsInjuriesSection standings={[row(date)]} injuries={[]}
      snapshotGeneratedAt={now} standingsError={null} injuriesError={null} />);
    expect(screen.getByRole("table", { name: "NHL League Standings" })).toBeTruthy();
  }
  it("does not warn for an invented current standings row on a fresh page", () => {
    mount("2026-12-31");
    expect(screen.queryByText("Standings may be out of date.")).toBeNull();
  });
  it("warns about an older dated standings row despite the fresh page timestamp", () => {
    // The page was rebuilt now, but a successful response can contain older standings.
    mount("2026-12-20");
    expect(screen.getByText("Standings may be out of date.")).toBeTruthy();
  });
});
