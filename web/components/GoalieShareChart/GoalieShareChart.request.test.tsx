import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("lib/cors-fetch", () => ({ default: mocks.fetch }));
vi.mock("react-chartjs-2", () => ({ Doughnut: () => <pre data-testid="chart" /> }));

import GoalieShareChart from "./index";

// NHL refused the chart's old league-wide request on 2026-12-19 with 400 "Unsupported request (SEASON)"
// (cayenneExp seasonId=20262027 and gameTypeId=2). Probe get11 (2026-12-17, 200) shows the accepted form:
// gameTypeId first, then the season as a <= / >= range, the games-played fact filter, this sort and this
// parameter order. The league-wide page-0 URL is get11's URL without its franchiseId clause.
const PAGE_0_20262027 =
  "https://api.nhle.com/stats/rest/en/goalie/summary?isAggregate=false&isGame=true" +
  "&sort=%5B%7B%22property%22%3A%22gameDate%22%2C%22direction%22%3A%22ASC%22%7D%2C%7B%22property%22%3A%22playerId%22%2C%22direction%22%3A%22ASC%22%7D%5D" +
  "&start=0&limit=100&factCayenneExp=gamesPlayed%3E%3D1" +
  "&cayenneExp=gameTypeId%3D2%20and%20seasonId%3C%3D20262027%20and%20seasonId%3E%3D20262027";

const response = (data: unknown) => ({ ok: true, status: 200, json: async () => data });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("GoalieShareChart NHL request", () => {
  it("asks for the league-wide 2026-27 page 0 in NHL's canonical form, byte for byte", async () => {
    mocks.fetch.mockImplementation(async (url: string) =>
      new URL(url).pathname.endsWith("/season")
        ? response({ data: [{ id: 20262027 }] })
        : response({ total: 0, data: [] }));
    render(<GoalieShareChart />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });

    const goalieUrls = mocks.fetch.mock.calls.map(([url]) => url as string).filter((url) => url.includes("/goalie/summary"));
    expect(goalieUrls).toEqual([PAGE_0_20262027]);
  });

  it("keeps the filter order, season bounds, fact filter and sort on every later page", async () => {
    const total = 250;
    mocks.fetch.mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/season")) return response({ data: [{ id: 20262027 }] });
      const start = Number(parsed.searchParams.get("start"));
      return response({ total, data: Array.from({ length: Math.min(100, total - start) }, (_, index) => ({
        gameId: start + index + 1, gameDate: "2026-10-01", teamAbbrev: "PHI", playerId: start + index + 1,
        goalieFullName: "G", gamesPlayed: 1, wins: 0, losses: 0, otLosses: 0, saves: 0, shotsAgainst: 0, goalsAgainst: 0, timeOnIce: 0
      })) });
    });
    render(<GoalieShareChart />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });

    const goalieUrls = mocks.fetch.mock.calls.map(([url]) => url as string).filter((url) => url.includes("/goalie/summary"));
    expect(goalieUrls).toEqual([0, 100, 200].map((start) => PAGE_0_20262027.replace("&start=0&", `&start=${start}&`)));
    for (const url of goalieUrls) {
      const query = new URL(url).searchParams;
      expect(query.get("cayenneExp")).toBe("gameTypeId=2 and seasonId<=20262027 and seasonId>=20262027");
      expect(query.get("factCayenneExp")).toBe("gamesPlayed>=1");
      expect(url).not.toMatch(/seasonId%3D|seasonId=20262027|\+/);
    }
  });
});
