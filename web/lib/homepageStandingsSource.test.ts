import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Season } from "lib/NHL/types";
import HomepageStandingsInjuriesSection from "components/HomePage/HomepageStandingsInjuriesSection";
import {
  homepageStandingsRegularSeasonEnd, homepageStandingsRequestDay, homepageStandingsSource,
  mapHomepageStandingsRows, readHomepageStandingsResponse,
} from "./homepageStandingsSource";

vi.mock("components/common/OptimizedImage", () => ({ default: () => null }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const raw = (date: unknown, leagueSequence = 2) => ({
  date, leagueSequence, teamName: { default: "Invented club" }, teamAbbrev: { default: "ZZZ" },
  gamesPlayed: 8, wins: 4, losses: 3, otLosses: 1, points: 9, pointPctg: .5625,
  streakCode: "W1", conferenceName: "Invented conference", divisionName: "Invented division",
  teamLogo: "/invented.svg",
});
const now = "2026-12-31T22:00:00Z";
const end = "2027-04-20";
const source = (dates: unknown[], instant = now, seasonEnd: string | null = end) =>
  homepageStandingsSource(dates.map((date) => ({ date })), new Date(instant), seasonEnd);
function mount(standings: ReturnType<typeof mapHomepageStandingsRows>, instant = now, error: string | null = null, seasonEnd: string | null = end) {
  render(createElement(HomepageStandingsInjuriesSection, {
    standings, standingsRegularSeasonEnd: seasonEnd, injuries: [],
    snapshotGeneratedAt: instant, standingsError: error, injuriesError: null,
  }));
}
describe("Home standings source day (no provider reads)", () => {
  it("preserves every mapped field, rank ordering, and source-only date", () => {
    expect(mapHomepageStandingsRows([raw("2026-12-30", 2), raw("2026-12-30", 1)])).toEqual([1, 2].map(leagueSequence => ({
      date: "2026-12-30", leagueSequence, teamName: "Invented club", teamAbbreviation: "ZZZ",
      gamesPlayed: 8, wins: 4, losses: 3, otLosses: 1, points: 9, pointPercentage: .5625,
      streak: "W1", conference: "Invented conference", division: "Invented division", teamLogo: "/invented.svg",
    })));
    expect(mapHomepageStandingsRows([{}])).toEqual([{
      date: null, leagueSequence: 99, teamName: "Unknown Team", teamAbbreviation: "NHL",
      gamesPlayed: 0, wins: 0, losses: 0, otLosses: 0, points: 0, pointPercentage: 0,
      streak: "—", conference: null, division: null, teamLogo: "https://assets.nhle.com/logos/nhl/svg/NHL_light.svg",
    }]);
  });
  it("uses current dated response, not request URL or top-level response time", async () => {
    const fetchJson = vi.fn().mockResolvedValue({ standingsDateTimeUtc: now, standings: [raw("2026-12-29")] });
    const response = await readHomepageStandingsResponse(fetchJson, "2026-12-31");
    expect(fetchJson).toHaveBeenCalledExactlyOnceWith("https://api-web.nhle.com/v1/standings/2026-12-31");
    const rows = mapHomepageStandingsRows(response.standings);
    mount(rows);
    expect(screen.getByText(/Standings of December 29/)).toBeTruthy();
    expect(screen.getByText("Standings may be out of date.")).toBeTruthy();
    expect(screen.getByText("Invented club")).toBeTruthy();
  });
  it("uses fallback /now returned row date, not requested day or response timestamp", async () => {
    const fetchJson = vi.fn().mockResolvedValueOnce({ standings: [] })
      .mockResolvedValueOnce({ standingsDateTimeUtc: now, standings: [raw("2026-12-31")] });
    const response = await readHomepageStandingsResponse(fetchJson, "2026-12-30");
    expect(fetchJson.mock.calls).toEqual([["https://api-web.nhle.com/v1/standings/2026-12-30"], ["https://api-web.nhle.com/v1/standings/now"]]);
    mount(mapHomepageStandingsRows(response.standings));
    expect(screen.getByText(/Standings of December 31/)).toBeTruthy();
    expect(screen.queryByText("Standings may be out of date.")).toBeNull();
  });
  it("preserves fallback on malformed shape, empty and thrown first-read behavior", async () => {
    const malformed = vi.fn().mockResolvedValueOnce({ standings: null }).mockResolvedValueOnce({ standings: [] });
    expect(await readHomepageStandingsResponse(malformed, "2026-12-31")).toEqual({ standings: [] });
    expect(malformed).toHaveBeenCalledTimes(2);
    const failure = vi.fn().mockRejectedValue(new Error("invented provider failure"));
    await expect(readHomepageStandingsResponse(failure, "2026-12-31")).rejects.toThrow("invented provider failure");
    expect(failure).toHaveBeenCalledTimes(1);
  });
  const selectedSeason = { startDate: "2026-10-01", endDate: "2027-06-30" };
  it.each([
    ["2026-12-31T23:59:00Z", "2026-12-31"], // 6:59 pm ET
    ["2027-01-01T00:01:00Z", "2026-12-31"], // 7:01 pm ET
    ["2027-01-01T04:59:00Z", "2026-12-31"], // 11:59 pm ET
    ["2027-01-01T05:01:00Z", "2027-01-01"], // 12:01 am ET
    ["2027-05-02T23:59:00Z", "2027-05-02"], // 7:59 pm EDT
    ["2027-05-03T00:01:00Z", "2027-05-02"], // 8:01 pm EDT
    ["2027-05-03T03:59:00Z", "2027-05-02"],
    ["2027-05-03T04:01:00Z", "2027-05-03"],
  ])("requests stamped Eastern calendar day at %s, not next UTC day", async (stamp, day) => {
    const decision = homepageStandingsRequestDay(stamp, selectedSeason);
    expect(decision).toEqual({ day, today: day, validBounds: true });
    const fetchJson = vi.fn().mockResolvedValue({ standings: [raw(day)] });
    const response = await readHomepageStandingsResponse(fetchJson, decision!.day);
    expect(fetchJson).toHaveBeenCalledExactlyOnceWith(`https://api-web.nhle.com/v1/standings/${day}`);
    expect(homepageStandingsSource(mapHomepageStandingsRows(response.standings), new Date(stamp), end).status).toBe("current");
  });
  it("uses the exact page stamp when the request leaves after Eastern midnight", async () => {
    const stamp = "2027-01-01T04:59:59Z";
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2027-01-01T05:00:01Z"));
      const decision = homepageStandingsRequestDay(stamp, selectedSeason)!;
      const fetchJson = vi.fn().mockResolvedValue({ standings: [raw("2026-12-31")] });
      const response = await readHomepageStandingsResponse(fetchJson, decision.day);
      expect(fetchJson).toHaveBeenCalledExactlyOnceWith("https://api-web.nhle.com/v1/standings/2026-12-31");
      mount(mapHomepageStandingsRows(response.standings), stamp);
      expect(screen.getByText(/Standings of December 31/)).toBeTruthy();
      expect(screen.queryByText("Standings date unknown. They may be out of date.")).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it.each([
    ["2027-04-20T00:01:00Z", "2027-04-19", "2027-04-19"], // before last day, UTC already last day
    ["2027-04-21T00:01:00Z", "2027-04-20", "2027-04-20"], // evening of last day
    ["2027-04-21T04:01:00Z", "2027-04-21", "2027-04-20"], // next Eastern day; cap
    ["2027-05-25T22:00:00Z", "2027-05-25", "2027-04-20"],
  ])("caps only after completed season on Eastern day at %s", (stamp, today, day) => {
    expect(homepageStandingsRequestDay(stamp, { ...selectedSeason, endDate: end }))
      .toEqual({ day, today, validBounds: true });
  });
  it("retains the existing selected season end request cap separately from regular-season freshness", () => {
    expect(homepageStandingsRequestDay("2027-06-30T00:01:00Z", selectedSeason)?.day).toBe("2027-06-29");
    expect(homepageStandingsRequestDay("2027-07-01T00:01:00Z", selectedSeason)?.day).toBe("2027-06-30");
    expect(homepageStandingsRequestDay("2027-07-01T04:01:00Z", selectedSeason)?.day).toBe("2027-06-30");
    expect(homepageStandingsSource([raw(end)], new Date("2027-06-29T22:00:00Z"), end).status).toBe("current");
  });
  it("never requests future season end before start and refuses malformed stamp", () => {
    expect(homepageStandingsRequestDay("2026-09-01T22:00:00Z", selectedSeason))
      .toEqual({ day: "2026-09-01", today: "2026-09-01", validBounds: true });
    expect(homepageStandingsRequestDay(now, { startDate: "2026-10-01", endDate: "invalid" }))
      .toEqual({ day: "2026-12-31", today: "2026-12-31", validBounds: false });
    expect(homepageStandingsRequestDay("invalid", selectedSeason)).toBeNull();
  });
  it("classifies yesterday and today as current, before yesterday old", () => {
    expect(source(["2026-12-31", "2026-12-31"])).toEqual({ day: "2026-12-31", status: "current", label: "Standings of December 31" });
    expect(source(["2026-12-30"]).status).toBe("current");
    expect(source(["2026-12-29"]).status).toBe("old");
  });
  it("age warning is qualified even if no games hypothetically occurred", () => {
    mount(mapHomepageStandingsRows([raw("2026-12-22")]), "2026-12-25T22:00:00Z");
    expect(screen.getByText(/Standings of December 22/)).toBeTruthy();
    expect(screen.getByText("Standings may be out of date.")).toBeTruthy();
    expect(screen.queryByText(/missing results|missed update/i)).toBeNull();
  });
  it("UTC midnight is not Eastern midnight, including DST", () => {
    expect(source(["2026-12-29"], "2027-01-01T00:01:00Z").status).toBe("old");
    expect(source(["2026-12-30"], "2027-01-01T04:59:59Z").status).toBe("current");
    expect(source(["2026-12-30"], "2027-01-01T05:00:00Z").status).toBe("old");
    expect(source(["2027-01-01"], "2027-01-01T04:59:59Z").status).toBe("unknown");
    expect(source(["2027-01-01"], "2027-01-01T05:00:00Z").status).toBe("current");
    expect(source(["2027-03-14"], "2027-03-15T03:59:59Z").status).toBe("current");
    expect(source(["2027-03-15"], "2027-03-15T03:59:59Z").status).toBe("unknown");
    expect(source(["2027-03-15"], "2027-03-15T04:00:00Z").status).toBe("current");
  });
  it.each([
    [["2026-12-31", "2026-12-30"]], [["2026-12-31", undefined]],
    [["2027-01-01"]], [["2026-02-29"]], [["2026-12-31T00:00:00Z"]],
    [["2026-13-01"]], [["2026-12-31 "]], [[123]], [[]],
  ])("refuses invalid/mixed/missing/future rows %j", (dates) => {
    expect(source(dates)).toEqual({ day: null, status: "unknown", label: null });
  });
  it("renders unknown with existing rows and no fake label", () => {
    mount(mapHomepageStandingsRows([raw(undefined)]));
    expect(screen.getByText("Standings date unknown. They may be out of date.")).toBeTruthy();
    expect(screen.queryByText(/Standings of /)).toBeNull();
    expect(screen.getByText("Invented club")).toBeTruthy();
  });
  it("uses existing selected season's regular-season boundary and rejects missing end", () => {
    const season = { regularSeasonStartDate: "2026-10-01", regularSeasonEndDate: end,
      lastRegularSeasonStartDate: "2025-10-01", lastRegularSeasonEndDate: "2026-04-19",
    } as Season;
    expect(homepageStandingsRegularSeasonEnd(season, "2026-10-01")).toBe(end);
    expect(homepageStandingsRegularSeasonEnd(season, "2025-10-01")).toBe("2026-04-19");
    expect(homepageStandingsRegularSeasonEnd(season, "2024-10-01")).toBeNull();
    expect(homepageStandingsRegularSeasonEnd({ ...season, regularSeasonEndDate: "" }, "2026-10-01")).toBeNull();
    expect(source([end], "2027-04-20T22:00:00Z").status).toBe("current");
    expect(source([end], "2027-05-30T22:00:00Z").status).toBe("current");
    expect(source(["2027-04-19"], "2027-05-30T22:00:00Z").status).toBe("old");
    expect(source([end], "2027-07-10T22:00:00Z").status).toBe("current");
    expect(source([end], "2027-05-30T22:00:00Z", null)).toEqual({ day: end, status: "unknown", label: "Standings of April 20" });
  });
  it("keeps empty and failed response copy unchanged, without new date warning", () => {
    mount([]);
    expect(screen.getByText("Standings are unavailable right now.")).toBeTruthy();
    expect(screen.queryByText("Standings date unknown. They may be out of date.")).toBeNull();
    cleanup();
    mount([], now, "Standings could not be loaded.");
    expect(screen.getByText("Standings could not be loaded.")).toBeTruthy();
    expect(screen.queryByText(/Standings of /)).toBeNull();
  });
});
