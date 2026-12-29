import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ season: vi.fn(), injuries: vi.fn(), bell: vi.fn(), news: vi.fn(), pulse: vi.fn(), accuracy: vi.fn(), bracket: vi.fn() }));
vi.mock("lib/NHL/server", () => ({ getCurrentSeason: mocks.season }));
vi.mock("lib/NHL/server/playoffBracket", () => ({ getPlayoffBracket: mocks.bracket }));
vi.mock("lib/newsFeed", () => ({ fetchNewsFeedItems: mocks.news }));
vi.mock("components/NewsFeed/NewsCard", () => ({ default: () => null }));
vi.mock("lib/homepagePulse", () => ({ fetchHomepagePulse: mocks.pulse, fetchHomepageAccuracyPoints: mocks.accuracy }));
vi.mock("lib/homepageGameAnalytics", () => ({ enrichHomepageGames: async ({ games }: any) => games }));
vi.mock("lib/sources/injuryStatusIngestion", () => ({
  fetchCurrentHomepagePlayerStatuses: mocks.injuries,
  fetchBellMediaInjuries: mocks.bell, buildTeamStatusDirectory: vi.fn(),
  mapPlayerStatusRowsToHomepageRows: vi.fn(() => []), normalizeBellMediaInjuryRows: vi.fn(() => []),
}));
vi.mock("lib/supabase/server", () => ({ default: { from: (table: string) => {
  const q: any = { select: () => q, gte: () => q, order: () => q, limit: () => q,
    maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve: any) => Promise.resolve({ data: [], count: table === "players" ? 10 : null, error: null }).then(resolve),
  }; return q;
} } }));
import Home, { getServerSideProps } from "../../pages/index";
import { isSerializableProps } from "next/dist/lib/is-serializable-props";
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
  mocks.season.mockResolvedValue({ seasonId: 20262027, regularSeasonStartDate: "2026-10-01", regularSeasonEndDate: "2027-04-15", seasonEndDate: "2027-06-30", lastRegularSeasonEndDate: "2026-04-15" });
  mocks.injuries.mockResolvedValue([{ date: "2026-11-10" }]);
  mocks.news.mockResolvedValue([]);
  mocks.pulse.mockResolvedValue([]);
  mocks.accuracy.mockResolvedValue([{ timestamp: "2026-11-09", value: 0.62 }]);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: true, text: async () => JSON.stringify(
    url.includes("standings") ? { standings: [] } : { gameWeek: [{ date: "2026-11-10", games: [{ id: 1 }] }] }
  ) })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const run = () => getServerSideProps({ req: {}, res: { setHeader: vi.fn() } });
describe("homepage loading", () => {
  it.each([
    { isOffseason: false, message: "Loading ownership movement" },
    { isOffseason: true, message: "Loading ADP movement" },
  ])("server-renders the standalone trends loader ($message) without fetching on render", async ({ isOffseason, message }) => {
    const { props } = await run();
    vi.mocked(fetch).mockClear();
    const pageProps = { ...props, isOffseason, draftRankerHomepageEnabled: false };
    const markup = renderToStaticMarkup(createElement(Home, pageProps));
    const document = new DOMParser().parseFromString(markup, "text/html");
    const panel = document.querySelector('section[aria-labelledby="trends-heading"]');
    expect(panel?.getAttribute("aria-busy")).toBe("true");
    expect(panel?.textContent).toContain(message);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the offseason draft switcher client-only", async () => {
    const { props } = await run();
    const pageProps = { ...props, isOffseason: true, draftRankerHomepageEnabled: true };
    const markup = renderToStaticMarkup(createElement(Home, pageProps));
    const document = new DOMParser().parseFromString(markup, "text/html");
    expect(document.querySelector('[aria-label="Homepage fantasy tools"]')).toBeNull();
    expect(document.getElementById("trends-heading")).toBeNull();
  });

  it("uses one direct season lookup and no server-to-self requests", async () => {
    const result = await run();
    expect(mocks.season).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls.every(([url]) => !String(url).includes("/api/v1/season"))).toBe(true);
    expect(result.props).toMatchObject({ isOffseason: false, homepagePlayerCount: 10, nextGameDate: "2026-11-10" });
    expect(result.props.homepageAccuracyPoints).toEqual([{ timestamp: "2026-11-09", value: 0.62 }]);
  });
  it.each([
    ["7:30 p.m.", "2026-11-11T00:30:00Z", "2026-11-10"],
    ["11:30 p.m.", "2026-11-11T04:30:00Z", "2026-11-10"],
    ["2:30 a.m., with last night's games still the slate", "2026-11-11T07:30:00Z", "2026-11-10"],
    ["3:00 a.m., when the day turns", "2026-11-11T08:00:00Z", "2026-11-11"],
  ])("serves the hockey day, not the server's own date, at %s New York time", async (_time, now, day) => {
    vi.setSystemTime(new Date(now));
    const { props } = await run();
    expect(props.nextGameDate).toBe(day);
    const asked = vi.mocked(fetch).mock.calls.flatMap(([url]) => /schedule\/([\d-]+)/.exec(decodeURIComponent(String(url)))?.[1] ?? []);
    expect(asked).toEqual([day]);
    expect(mocks.pulse).toHaveBeenCalledWith(expect.objectContaining({ currentDate: day }));
    const markup = renderToStaticMarkup(createElement(Home, { ...props, initialGames: [], draftRankerHomepageEnabled: false }));
    expect(markup).toContain(`No games on November ${day.slice(-2)}.`);
  });
  it("stamps the page with the moment it chose its day, however long the rest takes", async () => {
    vi.setSystemTime(new Date("2026-11-11T07:59:59Z"));
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (...args) => { vi.setSystemTime(new Date("2026-11-11T08:00:05Z")); return answer(...args); });
    const { props } = await run();
    expect(props).toMatchObject({ nextGameDate: "2026-11-10", homepageSnapshotGeneratedAt: "2026-11-11T07:59:59.000Z" });
    expect(renderToStaticMarkup(createElement(Home, { ...props, draftRankerHomepageEnabled: false }))).toContain("November 10");
  });
  it("tells a day without games from a day it could not read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const schedule = (today: () => unknown) => vi.mocked(fetch).mockImplementation(async (url: any) => {
      const day = /schedule\/([\d-]+)/.exec(decodeURIComponent(String(url)))?.[1];
      return { ok: true, text: async () => JSON.stringify(!day ? { standings: [] } : day === "2026-11-10" ? today() : { gameWeek: [{ date: day, games: [{ id: 2 }] }] }) } as any;
    });
    expect((await run()).props.noGamesToday).toBe(false);
    schedule(() => ({ gameWeek: [{ date: "2026-11-10", games: [] }] }));
    expect((await run()).props).toMatchObject({ noGamesToday: true, nextGameDate: "2026-11-11" });
    schedule(() => { throw new Error("NHL unavailable"); });
    expect((await run()).props).toMatchObject({ noGamesToday: false, nextGameDate: "2026-11-10", initialGames: [] });
    vi.restoreAllMocks();
  });
  it("does not refill a closed injury list from Bell, but still falls back for an empty feed", async () => {
    mocks.bell.mockResolvedValue([]);
    mocks.injuries.mockResolvedValueOnce([]).mockResolvedValueOnce(null);
    expect((await run()).props).toMatchObject({ initialInjuries: [], injuriesLoadError: null });
    expect(mocks.bell).not.toHaveBeenCalled();
    expect((await run()).props).toMatchObject({ initialInjuries: [], injuriesLoadError: null });
    expect(mocks.bell).toHaveBeenCalledTimes(1);
  });
  it("starts independent sections while injuries are still pending", async () => {
    let resolve!: (rows: any[]) => void;
    mocks.injuries.mockReturnValue(new Promise((done) => { resolve = done; }));
    const result = run();
    await vi.waitFor(() => { expect(mocks.news).toHaveBeenCalledTimes(2); expect(mocks.pulse).toHaveBeenCalledTimes(1); });
    resolve([{ date: "2026-11-10" }]);
    await result;
  });
  it("keeps injury news when the independent news feed fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.news.mockImplementation(async (args: any) => { if (!args.categories) throw new Error("unavailable"); return [{ id: "injury" }]; });
    const result = await run();
    expect(result.props.latestNews).toEqual([]);
    expect(result.props.recentInjuryNews).toEqual([{ id: "injury" }]);
    vi.restoreAllMocks();
  });
  it("serializes all SSR news lists and keeps real scratch reports", async () => {
    // fetchNewsFeedItems leaves reported_scratches off when empty (see news-serialization.test.ts).
    const scratches = [{ playerId: 123, playerName: "Test Player" }];
    mocks.news.mockResolvedValue([{ id: "absent", category: "TRADE" }, { id: "reported", category: "TRADE", reported_scratches: scratches }]);

    const { props } = await run();
    for (const key of ["latestNews", "recentTransactions", "recentInjuryNews"] as const) {
      expect(isSerializableProps("/", "getServerSideProps", { [key]: props[key] })).toBe(true);
      expect(props[key][0]).not.toHaveProperty("reported_scratches");
      expect(props[key][1]).toHaveProperty("reported_scratches", scratches);
    }
  });
  it("omits the unused weekly schedule from regular-season SSR data", async () => {
    const today = { id: 1, gameState: "FUT", homeTeam: { abbrev: "NJD" }, awayTeam: { abbrev: "PHI" } };
    const futureGames = Array.from({ length: 45 }, (_, i) => ({ id: i + 2, unusedProviderFields: "x".repeat(4096) }));
    vi.mocked(fetch).mockImplementation(async (url: any) => ({ ok: true, text: async () => JSON.stringify(
      String(url).includes("standings") ? { standings: [] }
        : { gameWeek: [{ date: "2026-11-10", games: [today] }, { date: "2026-11-11", games: futureGames }] }
    ) }) as any);
    const { props } = await run();
    expect(props.initialGames).toEqual([today]);
    expect(props.playoffWeekGames).toEqual([]);
    expect(Buffer.byteLength(JSON.stringify(props))).toBeLessThan(128 * 1024);
    expect(mocks.bracket).not.toHaveBeenCalled();
  });
  it("retains the weekly schedule when a playoff bracket is displayed", async () => {
    vi.setSystemTime(new Date("2027-05-01T12:00:00Z"));
    mocks.bracket.mockResolvedValue({ rounds: [] });
    const { props } = await run();
    expect(props.playoffsActive).toBe(true);
    expect(props.playoffWeekGames).toEqual([{ id: 1, scheduleDate: "2026-11-10" }]);
  });
  it("does not send unused weekly games when the playoff bracket is unavailable", async () => {
    vi.setSystemTime(new Date("2027-05-01T12:00:00Z"));
    mocks.bracket.mockResolvedValue(null);
    const { props } = await run();
    expect(props.playoffsActive).toBe(false);
    expect(props.playoffWeekGames).toEqual([]);
  });

});
