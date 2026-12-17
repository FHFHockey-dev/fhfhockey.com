import { describe, expect, it, vi } from "vitest";
import {
  canonicalDateCayenne,
  canonicalSeasonCayenne,
  gameTypeIdForDate,
  nhlErrorBodySnippet,
} from "./canonicalStatsCayenne";

vi.mock("lib/supabase/server", () => ({ default: {} }));

// URLs NHL's stats API accepted on 2026-12-17 (TJ #176; forge-rso/f46-goalie-400
// get12-get14, each answered 200). A route that builds anything else is a regression.
const PROBED = {
  job8WgoGoaliesDate: "https://api.nhle.com/stats/rest/en/goalie/summary?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22wins%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22savePct%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=0&limit=100&factCayenneExp=gamesPlayed%3E=0&cayenneExp=gameDate%3C%3D%222026-12-16%2023%3A59%3A59%22%20and%20gameDate%3E%3D%222026-12-16%22%20and%20gameTypeId%3D2",
  job44WgoTeamDate: "https://api.nhle.com/stats/rest/en/team/summary?isAggregate=true&isGame=true&sort=[{\"property\":\"points\",\"direction\":\"DESC\"},{\"property\":\"wins\",\"direction\":\"DESC\"},{\"property\":\"franchiseId\",\"direction\":\"ASC\"}]&start=0&limit=50&factCayenneExp=gamesPlayed>=1&cayenneExp=gameDate%3C%3D%222026-12-16%2023%3A59%3A59%22%20and%20gameDate%3E%3D%222026-12-16%22%20and%20gameTypeId%3D2",
  job14WgoSkaterTotals: "https://api.nhle.com/stats/rest/en/skater/summary?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22points%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22goals%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22assists%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=0&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameTypeId%3D2%20and%20seasonId%3C%3D20262027%20and%20seasonId%3E%3D20262027",
};
// get15 sent this URL with factCayenneExp=gamesPlayed>0 and NHL refused only the
// fact filter (FACT_FILTER); the fix sends gamesPlayed>=1 (NHL's own form). Not probed.
const JOB76_EXPECTED = "https://api.nhle.com/stats/rest/en/goalie/summary?cayenneExp=gameTypeId%3D2+and+seasonId%3C%3D20262027+and+seasonId%3E%3D20262027&isAggregate=true&isGame=false&limit=100&sort=%5B%7B%22property%22%3A%22playerId%22%2C%22direction%22%3A%22ASC%22%7D%5D&start=0&factCayenneExp=gamesPlayed%3E%3D1";

describe("canonical NHL stats filters", () => {
  it("writes a day as gameDate<= end of day, gameDate>= day, then one game type", () => {
    expect(canonicalDateCayenne("2026-12-16", 2)).toBe('gameDate<="2026-12-16 23:59:59" and gameDate>="2026-12-16" and gameTypeId=2');
  });
  it("writes a season as one game type, then the seasonId range", () => {
    expect(canonicalSeasonCayenne("20262027", 3)).toBe("gameTypeId=3 and seasonId<=20262027 and seasonId>=20262027");
    expect(canonicalSeasonCayenne(20262027, 2)).toBe("gameTypeId=2 and seasonId<=20262027 and seasonId>=20262027");
  });
  it.each(["2026-12-1", "today", ""])("rejects the date %s", date => {
    expect(() => canonicalDateCayenne(date, 2)).toThrow();
  });
  it.each(["2026", "2026202", "x"])("rejects the season %s", season => {
    expect(() => canonicalSeasonCayenne(season, 2)).toThrow();
  });
  it.each([
    ["2027-04-10", "2027-04-10T00:00:00", 2],
    ["2027-04-11", "2027-04-10T00:00:00", 3],
    ["2026-12-16", "2027-04-10", 2],
    ["2027-05-01", null, 2],
  ] as const)("gives %s (regular season ends %s) game type %s", (date, end, type) => {
    expect(gameTypeIdForDate(date, end)).toBe(type);
  });
  it("keeps the first 300 characters of a refusal body and never throws", async () => {
    expect(await nhlErrorBodySnippet({ text: async () => '{"message":"Unsupported request (SEASON)"}' })).toBe('{"message":"Unsupported request (SEASON)"}');
    expect(await nhlErrorBodySnippet({ text: async () => "x".repeat(400) })).toHaveLength(300);
    expect(await nhlErrorBodySnippet({ text: async () => { throw new Error("gone"); } })).toBe("");
    expect(await nhlErrorBodySnippet({})).toBe("");
  });
});

describe("WGO routes build the URLs NHL accepted", () => {
  it("job 8 update-wgo-goalies: one game type per date (get12)", async () => {
    const { buildWgoGoalieDateUrls } = await import("pages/api/v1/db/update-wgo-goalies");
    const urls = buildWgoGoalieDateUrls("2026-12-16", 2, 0, 100);
    expect(urls.goalieStatsUrl).toBe(PROBED.job8WgoGoaliesDate);
    for (const url of Object.values(urls)) {
      expect(decodeURIComponent(url)).toContain('cayenneExp=gameDate<="2026-12-16 23:59:59" and gameDate>="2026-12-16" and gameTypeId=2');
      expect(url).not.toContain("%20or%20");
    }
    expect(decodeURIComponent(buildWgoGoalieDateUrls("2027-04-20", 3, 0, 100).daysRestUrl)).toContain("gameTypeId=3");
  });
  it("job 44 run-fetch-wgo-data: every team report uses the canonical day filter (get13)", async () => {
    const { buildWgoTeamDateUrls } = await import("lib/supabase/Upserts/fetchWGOdata.js");
    const urls = buildWgoTeamDateUrls("2026-12-16", 2);
    expect(urls).toHaveLength(11);
    expect(urls[0]).toBe(PROBED.job44WgoTeamDate);
    for (const url of urls) {
      expect(url.endsWith("cayenneExp=gameDate%3C%3D%222026-12-16%2023%3A59%3A59%22%20and%20gameDate%3E%3D%222026-12-16%22%20and%20gameTypeId%3D2")).toBe(true);
    }
  });
  it("job 14 update-wgo-totals: season range after the game type (get14)", async () => {
    const { buildWgoSkaterTotalsSummaryUrl } = await import("pages/api/v1/db/update-wgo-totals");
    expect(buildWgoSkaterTotalsSummaryUrl("20262027", 2, 0)).toBe(PROBED.job14WgoSkaterTotals);
    expect(buildWgoSkaterTotalsSummaryUrl("20262027", 3, 100)).toContain("start=100&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameTypeId%3D3%20and%20seasonId");
  });
  it("job 76 update-wgo-goalie-totals: canonical season filter and gamesPlayed>=1 (get15 refused only gamesPlayed>0)", async () => {
    const { buildWgoGoalieTotalsUrl } = await import("pages/api/v1/db/update-wgo-goalie-totals");
    expect(buildWgoGoalieTotalsUrl("summary", "20262027", 0, 100)).toBe(JOB76_EXPECTED);
    expect(buildWgoGoalieTotalsUrl("bios", "20262027", 0, 100, false)).not.toContain("factCayenneExp");
  });
});
