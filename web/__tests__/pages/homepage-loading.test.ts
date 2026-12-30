import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ season: vi.fn(), injuries: vi.fn(), bell: vi.fn(), news: vi.fn(), pulse: vi.fn(), accuracy: vi.fn(), bracket: vi.fn() }));
vi.mock("lib/NHL/server", () => ({ getCurrentSeason: mocks.season }));
vi.mock("lib/NHL/server/playoffBracket", () => ({ getPlayoffBracket: mocks.bracket }));
vi.mock("lib/newsFeed", async original => ({
  ...await original<typeof import("lib/newsFeed")>(), fetchNewsFeedItems: mocks.news,
}));
vi.mock("components/NewsFeed/NewsCard", () => ({ default: () => null }));
vi.mock("lib/homepagePulse", () => ({ fetchHomepagePulse: mocks.pulse, fetchHomepageAccuracyPoints: mocks.accuracy }));
vi.mock("lib/homepageGameAnalytics", () => ({ enrichHomepageGames: async ({ games }: any) => games }));
vi.mock("lib/sources/injuryStatusIngestion", async original => ({
  ...await original<typeof import("lib/sources/injuryStatusIngestion")>(),
  fetchCurrentHomepagePlayerStatuses: mocks.injuries, fetchBellMediaInjuries: mocks.bell,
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
  mocks.bell.mockReset();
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
  const unavailable = "Injury updates aren't available right now";
  // Same shape as the public list. No position, start or result belongs in Home's injury data.
  const feed = (lists = 30) => Array.from({ length: 61 }, (_, i) => ({
    competitor: { shortName: "Ottawa" },
    ...(i < lists ? { playerInjuries: [{
      player: { displayName: i === 0 ? "River Moss" : `Roster ${i}`, position: "G", startChance: 88 },
      status: "Out", description: "Upper body", date: i === 1 ? "2026-11-08" : "2026-07-01",
    }] } : {}),
  }));

  async function newServer() {
    vi.resetModules();
    const page = await import("../../pages/index");
    return () => page.getServerSideProps({ req: {}, res: { setHeader: vi.fn() } });
  }

  function injuryCount(props: Awaited<ReturnType<typeof run>>["props"]) {
    const html = renderToStaticMarkup(createElement(Home, props));
    const doc = new DOMParser().parseFromString(html, "text/html");
    return Array.from(doc.querySelectorAll("[data-slate-metric]"))
      .find(card => card.textContent?.includes("Injuries"))?.querySelector("strong")?.textContent;
  }

  it("keeps days 0 to 2 from one UTC render day, discards invalid and future dates and never reselects", async () => {
    vi.setSystemTime(new Date("2026-11-10T23:59:59.999Z"));
    mocks.injuries.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2026-11-11T00:00:00Z"));
      return ["2026-11-08", "2026-11-07", "", "2026-11-11", "2026-11-10",
        "2026-11-09", "2026-11-31", "2026-11-9", null].map(date => ({ date }));
    });
    const { props } = await run();
    expect(props.initialInjuries.map(row => row.date)).toEqual(["2026-11-10", "2026-11-09", "2026-11-08"]);
    expect(injuryCount(props)).toBe("3");
    expect(mocks.injuries).toHaveBeenCalledTimes(1);
    expect(mocks.bell).not.toHaveBeenCalled();
  });

  it("keeps confirmed closures empty but treats an empty Bell response as unavailable", async () => {
    mocks.bell.mockResolvedValue([]);
    mocks.injuries.mockResolvedValueOnce([]).mockResolvedValueOnce(null);
    const { props } = await run();
    expect(props).toMatchObject({ initialInjuries: [], injuriesLoadError: null });
    expect(injuryCount(props)).toBe("0");
    expect(mocks.bell).not.toHaveBeenCalled();
    const failed = await run();
    expect(failed.props).toMatchObject({ initialInjuries: [], injuriesLoadError: unavailable });
    expect(injuryCount(failed.props)).toBe("—");
    expect(mocks.bell).toHaveBeenCalledTimes(1);
  });

  it("retains actual report dates and namesakes at exactly 20 lists and 90% usable, even across midnight", async () => {
    const request = await newServer();
    const answer = feed(20);
    answer[2].playerInjuries![0].date = "2026-02-29";
    answer[3].playerInjuries![0].player.displayName = "  ";
    answer[4].playerInjuries![0].player.displayName = "River Moss";
    vi.setSystemTime(new Date("2026-11-10T23:59:59Z"));
    mocks.injuries.mockResolvedValue([{ date: "2026-11-07" }]);
    mocks.bell.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2026-11-11T00:00:01Z"));
      return answer;
    });
    const { props } = await request();
    expect(mocks.bell).toHaveBeenCalledTimes(1);
    expect(props).toMatchObject({ injuriesLoadError: null, injuryListReadAt: "2026-11-11T00:00:01.000Z" });
    expect(props.initialInjuries).toHaveLength(19);
    expect(props.initialInjuries[0].date).toBe("2026-11-08");
    expect(props.initialInjuries[1]).toEqual({
      player: { id: null, displayName: "River Moss" }, team: "OTT", status: "Out",
      description: "Upper body", date: "2026-07-01", statusState: "injured",
    });
    expect(props.initialInjuries.filter(row => row.player.displayName === "River Moss")).toHaveLength(2);
    expect(props.initialInjuries.at(-1)?.date).toBe("");
    expect(injuryCount(props)).toBe("19");
  });

  it.each(["19 lists", "under 90%", "no usable rows", "not an array", "HTTP", "JSON"])(
    "rejects %s without stale data, retries or feed text in the log", async failure => {
      const request = await newServer();
      const answer = feed(failure === "19 lists" ? 19 : 30);
      if (failure === "under 90%") for (const item of answer.slice(0, 4)) item.playerInjuries![0].date = "";
      if (failure === "no usable rows") for (const item of answer) if (item.playerInjuries) item.playerInjuries = [];
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        mocks.injuries.mockResolvedValue(null);
        if (failure === "HTTP" || failure === "JSON") mocks.bell.mockRejectedValueOnce(new Error("private response body"));
        else mocks.bell.mockResolvedValueOnce(failure === "not an array" ? {} : answer);
        expect((await request()).props).toMatchObject({ initialInjuries: [], injuriesLoadError: unavailable });
        expect(mocks.bell).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(log.mock.calls)).not.toContain("private response body");
      } finally { log.mockRestore(); }
    },
  );

  it("shares a successful read across null, stale and concurrent visits for ten minutes", async () => {
    const request = await newServer();
    mocks.injuries.mockResolvedValueOnce(null).mockResolvedValue([{ date: "2026-11-07" }]);
    mocks.bell.mockResolvedValue(feed());
    const [first, second] = await Promise.all([request(), request()]);
    expect(first.props.initialInjuries).toHaveLength(30);
    expect(second.props.initialInjuries).toEqual(first.props.initialInjuries);
    vi.setSystemTime(new Date("2026-11-10T12:09:59.999Z"));
    expect((await request()).props).toMatchObject({ injuryListReadAt: "2026-11-10T12:00:00.000Z" });
    expect(mocks.bell).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-11-10T12:10:00Z"));
    await request();
    expect(mocks.bell).toHaveBeenCalledTimes(2);
  });

  it("stops waiting at five seconds, shares the failure and ignores a late response", async () => {
    const request = await newServer();
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
    mocks.injuries.mockResolvedValue(null);
    let finish!: (rows: ReturnType<typeof feed>) => void;
    mocks.bell.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(feed());
    const done = vi.fn();
    const pending = request().then(({ props }) => done(props.injuriesLoadError));
    await vi.advanceTimersByTimeAsync(4999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledWith(unavailable);
    finish(feed());
    await pending;
    await vi.advanceTimersByTimeAsync(119999);
    expect((await request()).props.injuriesLoadError).toBe(unavailable);
    expect(mocks.bell).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(480001);
    expect((await request()).props.initialInjuries).toHaveLength(30);
    expect(mocks.bell).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed history read unknown without contacting Bell", async () => {
    mocks.injuries.mockRejectedValueOnce(new Error("synthetic database error"));
    const { props } = await run();
    expect(props).toMatchObject({ initialInjuries: [], injuriesLoadError: unavailable });
    expect(mocks.bell).not.toHaveBeenCalled();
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
