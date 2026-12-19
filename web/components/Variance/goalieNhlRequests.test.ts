import { parseISO } from "date-fns";
import { describe, expect, it } from "vitest";

import { buildGoalieGameSummaryUrl, buildGoalieWeeklySummaryUrl } from "./goalieNhlRequests";
import { buildGoalieSeasonWeekOptions, parseSeasonLastDay } from "./goalieSeasonWeeks";

// On 2026-12-19 NHL refused all 28 weekly requests /variance/goalies sends on load (proxy 502). They carried a timed
// lower bound ("2026-09-29 17:00:00") and no games-played fact filter. Probes get7 and get13 (2026-12-17, both 200)
// show the accepted date form: gameDate<="D 23:59:59" and gameDate>="D" and gameTypeId=2, with
// factCayenneExp=gamesPlayed>=1.
const WEEK_1_PAGE_0 =
  "https://api.nhle.com/stats/rest/en/goalie/summary?isAggregate=true&isGame=true" +
  "&sort=%5B%7B%22property%22%3A%22wins%22%2C%22direction%22%3A%22DESC%22%7D%2C%7B%22property%22%3A%22savePct%22%2C%22direction%22%3A%22DESC%22%7D%2C%7B%22property%22%3A%22playerId%22%2C%22direction%22%3A%22ASC%22%7D%5D" +
  "&start=0&limit=100&factCayenneExp=gamesPlayed%3E%3D1" +
  "&cayenneExp=gameDate%3C%3D%222026-10-04%2023%3A59%3A59%22%20and%20gameDate%3E%3D%222026-09-29%22%20and%20gameTypeId%3D2";

const SEASON_GAMES_PAGE_0 =
  "https://api.nhle.com/stats/rest/en/goalie/summary?isAggregate=false&isGame=true" +
  "&sort=%5B%7B%22property%22%3A%22gameDate%22%2C%22direction%22%3A%22DESC%22%7D%2C%7B%22property%22%3A%22playerId%22%2C%22direction%22%3A%22ASC%22%7D%5D" +
  "&start=0&limit=100&factCayenneExp=gamesPlayed%3E%3D1" +
  "&cayenneExp=gameDate%3C%3D%222027-04-10%2023%3A59%3A59%22%20and%20gameDate%3E%3D%222026-09-29%22%20and%20gameTypeId%3D2";

// The page builds its weeks from NHL's season row exactly like this (pages/goalies.js, fetchSeasonData).
const weeks = buildGoalieSeasonWeekOptions(
  parseISO("2026-09-29T17:00:00"),
  parseSeasonLastDay("2027-04-10T00:00:00")
).map((week) => week.value);

describe("/variance/goalies NHL requests", () => {
  it("asks for Week 1 page 0 in NHL's accepted date form, byte for byte", () => {
    expect(weeks).toHaveLength(28);
    expect(buildGoalieWeeklySummaryUrl(weeks[0], 0, 100)).toBe(WEEK_1_PAGE_0);
  });

  it("asks for the season's games page 0 in the same form, byte for byte", () => {
    expect(buildGoalieGameSummaryUrl(weeks[0].start, weeks[27].end, 0, 100)).toBe(SEASON_GAMES_PAGE_0);
  });

  it("gives every week a bare-date lower bound, a 23:59:59 upper bound, one game type and the fact filter", () => {
    const cayennes = weeks.map((week) => {
      const query = new URL(buildGoalieWeeklySummaryUrl(week, 100, 100)).searchParams;
      expect(query.get("factCayenneExp")).toBe("gamesPlayed>=1");
      expect(query.get("start")).toBe("100");
      return query.get("cayenneExp");
    });
    for (const cayenne of cayennes) {
      expect(cayenne).toMatch(/^gameDate<="\d{4}-\d{2}-\d{2} 23:59:59" and gameDate>="\d{4}-\d{2}-\d{2}" and gameTypeId=2$/);
    }
    expect(cayennes[1]).toBe('gameDate<="2026-10-11 23:59:59" and gameDate>="2026-10-05" and gameTypeId=2');
    expect(cayennes[27]).toBe('gameDate<="2027-04-10 23:59:59" and gameDate>="2027-04-05" and gameTypeId=2');
  });
});
