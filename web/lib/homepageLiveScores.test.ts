import { describe, expect, it } from "vitest";

import {
  applyLiveScores,
  isLiveRefreshDue,
  isLiveSlateDate,
  nextLiveCheckAt,
  parseLiveScores,
} from "./homepageLiveScores";

const MIN = 60_000;
const T0 = Date.parse("2026-12-22T00:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * MIN).toISOString();
const game = (over: Record<string, unknown> = {}): any => ({
  id: 1, gameState: "FUT", gameScheduleState: "OK", startTimeUTC: at(0),
  homeTeam: { abbrev: "BOS", record: "1-1-1" }, awayTeam: { abbrev: "NYR", record: "2-2-2" }, ...over,
});
const liveRow = (over: Record<string, unknown> = {}) => ({
  id: 1, gameState: "LIVE", gameScheduleState: "OK", startTimeUTC: at(0),
  clock: { timeRemaining: "08:15", inIntermission: false }, periodDescriptor: { number: 2, periodType: "REG" },
  homeTeam: { score: 2, sog: 14 }, awayTeam: { score: 1, sog: 9 }, ...over,
});

describe("parseLiveScores", () => {
  it("keeps only the fields the homepage refreshes", () => {
    expect(parseLiveScores({ games: [{ ...liveRow(), goals: [1], homeTeam: { score: 2, sog: 14, logo: "x" } }] }))
      .toEqual([liveRow()]);
  });

  it("reads a bare period number when there is no period descriptor", () => {
    expect(parseLiveScores({ games: [liveRow({ periodDescriptor: undefined, period: 3 })] })?.[0].periodDescriptor)
      .toEqual({ number: 3, periodType: "REG" });
  });

  it.each([
    ["a score", { homeTeam: {} }],
    ["a period", { periodDescriptor: undefined }],
  ])("drops a live game without %s rather than guessing", (_, over) => {
    expect(parseLiveScores({ games: [liveRow(over), liveRow({ id: 2 })] })?.map(({ id }) => id)).toEqual([2]);
  });

  it("rejects a body that is not a score list", () => {
    expect(parseLiveScores({ error: "x" })).toBeNull();
    expect(parseLiveScores(null)).toBeNull();
  });
});

describe("applyLiveScores", () => {
  const stamp = at(30);

  it("updates score, clock, period and shots, and keeps the rest of the game", () => {
    const held = game({
      gameState: "LIVE", timeRemaining: "20:00", inIntermission: true, period: 1,
      analytics: { gameId: 1, homeStarter: { name: "A" }, homeShotsOnGoal: 3, awayShotsOnGoal: 2, shotsUpdatedAt: at(1) },
    });
    const [next] = applyLiveScores([held], [liveRow()], stamp, at(0)).games;
    expect(next).toMatchObject({
      gameState: "LIVE", clock: { timeRemaining: "08:15", inIntermission: false },
      periodDescriptor: { number: 2 },
      homeTeam: { abbrev: "BOS", record: "1-1-1", score: 2 }, awayTeam: { abbrev: "NYR", score: 1 },
      analytics: { homeStarter: { name: "A" }, homeShotsOnGoal: 14, awayShotsOnGoal: 9, shotsUpdatedAt: stamp },
    });
    expect(next.timeRemaining).toBeUndefined();
    expect(next.inIntermission).toBeUndefined();
    expect(next.period).toBeUndefined();
  });

  it("dates shots no later than the viewer's own clock, so a slow clock can't hide them", () => {
    const ahead = new Date(Date.now() + 5 * MIN).toISOString();
    const [next] = applyLiveScores([game({ gameState: "LIVE" })], [liveRow()], ahead, ahead).games;
    expect(Date.parse(next.analytics.shotsUpdatedAt)).toBeLessThanOrEqual(Date.now());
  });

  it("never pairs one new shot total with one old one", () => {
    const held = game({ gameState: "LIVE", analytics: { gameId: 1, homeShotsOnGoal: 3, awayShotsOnGoal: 2, shotsUpdatedAt: at(1) } });
    const [next] = applyLiveScores([held], [liveRow({ awayTeam: { score: 1 } })], stamp, at(0)).games;
    expect(next.analytics).toEqual(held.analytics);
  });

  it("does not leave part-game xG or shots on a game that has just finished", () => {
    const held = game({ gameState: "LIVE", analytics: { gameId: 1, homeXg: 1, awayXg: 1, xgUpdatedAt: at(20), homeShotsOnGoal: 3, awayShotsOnGoal: 2, shotsUpdatedAt: at(1) } });
    const [next] = applyLiveScores([held], [liveRow({ gameState: "FINAL", homeTeam: { score: 4 }, awayTeam: { score: 1 } })], stamp, at(0)).games;
    expect(next).toMatchObject({ gameState: "FINAL", homeTeam: { score: 4 } });
    expect(next.analytics).toEqual({ gameId: 1 });
  });

  it("leaves the stored totals of a game that was already final", () => {
    const held = game({ gameState: "OFF", analytics: { gameId: 1, homeXg: 1, awayXg: 1, homeShotsOnGoal: 30, awayShotsOnGoal: 20 } });
    expect(applyLiveScores([held], [liveRow({ gameState: "OFF" })], stamp, at(0)).games[0].analytics).toEqual(held.analytics);
  });

  it.each([
    ["live", game({ gameState: "LIVE", homeTeam: { abbrev: "BOS", score: 3 }, clock: { timeRemaining: "10:01" } })],
    ["past its start time", game({ startTimeUTC: at(20) })],
  ])("keeps a game the answer left out that is %s, marked with the time of its last values", (_, held) => {
    const result = applyLiveScores([held, game({ id: 2, gameState: "LIVE" })], [liveRow({ id: 2 })], stamp, at(29));
    expect(result.games[0]).toEqual({ ...held, scoreNotUpdatedSince: at(29) });
    expect(result.games[1].scoreNotUpdatedSince).toBeUndefined();
    expect(result.allMissing).toBe(false);
  });

  it("keeps every live game when all are left out, and still updates the others", () => {
    const held = [game({ gameState: "LIVE" }), game({ id: 2, gameState: "CRIT" }), game({ id: 3, startTimeUTC: at(90) })];
    const result = applyLiveScores(held, [liveRow({ id: 3, gameState: "FUT", startTimeUTC: at(120) })], stamp, at(29));
    expect(result.allMissing).toBe(true);
    expect(result.games.map((g: any) => [g.id, g.gameState, g.scoreNotUpdatedSince])).toEqual([
      [1, "LIVE", at(29)], [2, "CRIT", at(29)], [3, "FUT", undefined],
    ]);
    expect(result.games[2].startTimeUTC).toBe(at(120));
  });

  it("keeps the first mark's time while a game stays missing, and drops the mark when it returns", () => {
    const missing = applyLiveScores([game({ gameState: "LIVE" })], [], stamp, at(29)).games;
    expect(applyLiveScores(missing, [], at(31), at(30)).games[0].scoreNotUpdatedSince).toBe(at(29));
    expect(applyLiveScores(missing, [liveRow()], at(31), at(30)).games[0]).not.toHaveProperty("scoreNotUpdatedSince");
  });

  it("does not mark a final, postponed or later game that is left out", () => {
    const held = [game({ gameState: "LIVE" }), game({ id: 2, gameState: "OFF" }), game({ id: 3, gameScheduleState: "PPD" }), game({ id: 4, startTimeUTC: at(90) })];
    const result = applyLiveScores(held, [liveRow()], stamp, at(29));
    expect(result.games.slice(1)).toEqual(held.slice(1));
    expect(result.allMissing).toBe(false);
  });
});

describe("isLiveSlateDate", () => {
  it.each([
    ["2026-12-22T01:00:00Z", ["2026-12-20", "2026-12-21"]],
    ["2026-12-22T04:59:00Z", ["2026-12-20", "2026-12-21"]],
    ["2026-12-22T05:01:00Z", ["2026-12-21", "2026-12-22"]],
    ["2027-01-01T06:00:00Z", ["2026-12-31", "2027-01-01"]],
  ])("at %s accepts only the current and previous Eastern dates", (now, expected) => {
    const dates = ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-31", "2027-01-01", "2027-01-02"];
    expect(dates.filter((date) => isLiveSlateDate(date, Date.parse(now)))).toEqual(expected);
  });
});

describe("nextLiveCheckAt", () => {
  const next = (games: any[], last: number, failures = 0) => {
    const value = nextLiveCheckAt(games, T0 + last * MIN, failures);
    return value === null ? null : (value - T0) / MIN;
  };

  it("checks a live slate every minute and backs off to five", () => {
    const live = [game({ gameState: "CRIT" })];
    expect([0, 1, 2, 3, 4, 9].map((failures) => next(live, 10, failures))).toEqual([11, 11, 12, 14, 15, 15]);
  });

  it("checks a scheduled game every five minutes for thirty, then every fifteen up to four hours after its start", () => {
    expect([-600, 0, 5, 12, 25, 30, 44, 45, 90, 226, 240, 900].map((last) => next([game()], last))).toEqual([5, 5, 10, 15, 30, 45, 45, 60, 105, 240, null, null]);
  });

  it("checks 2, 5 and 10 minutes after a game was seen to end, then stops", () => {
    const over = applyLiveScores([game({ gameState: "LIVE" })], [liveRow({ gameState: "OVER" })], at(30), at(29), T0).games;
    expect([0, 1.5, 2, 4.5, 5, 10, 90].map((last) => next(over, last))).toEqual([2, 2.5, 5, 5.5, 10, null, null]);
    // The same end reported again, as FINAL, does not start the wait over; play resuming does away with it.
    const final = applyLiveScores(over, [liveRow({ gameState: "FINAL" })], at(30), at(29), T0 + 9 * MIN).games;
    expect(next(final, 9)).toBe(10);
    expect(next(applyLiveScores(over, [liveRow()], at(30), at(29), T0 + 2 * MIN).games, 2)).toBe(3);
    // A game that was already over when the page opened is not waited on.
    expect(next(applyLiveScores([game({ gameState: "OFF" })], [liveRow({ gameState: "OFF" })], at(30), at(29), T0).games, 0)).toBeNull();
  });

  it("uses one check for games that start together and moves on to the next start", () => {
    const slate = [game(), game({ id: 2 }), game({ id: 3, startTimeUTC: at(180) })];
    expect(next(slate, -10)).toBe(5);
    expect(next(slate, 175)).toBe(180);
    expect(next(slate, 180)).toBe(185);
  });

  it("never checks within a minute of the last request", () => {
    expect(next([game()], 4.5)).toBe(5.5);
  });

  it("has nothing to check on a finished, postponed, undated or empty slate", () => {
    expect(next([game({ gameState: "OFF" }), game({ gameScheduleState: "PPD" }), game({ gameScheduleState: "TBD" }), game({ startTimeUTC: undefined })], 0)).toBeNull();
    expect(next([], 0)).toBeNull();
  });
});

describe("isLiveRefreshDue", () => {
  const due = (games: any[], last: number, now: number) => isLiveRefreshDue(games, T0 + last * MIN, T0 + now * MIN);

  it("needs data over a minute old and a game that is live or should have started", () => {
    expect(due([game({ gameState: "LIVE" })], 10, 11)).toBe(false);
    expect(due([game({ gameState: "LIVE" })], 10, 11.1)).toBe(true);
    expect(due([game()], -10, -1)).toBe(false);
    expect(due([game()], -10, 1)).toBe(true);
    expect(due([game()], -10, 300)).toBe(true);
    expect(due([game({ gameScheduleState: "PPD" })], -10, 300)).toBe(false);
    expect(due([game({ gameState: "FINAL" })], -10, 300)).toBe(false);
  });
});
