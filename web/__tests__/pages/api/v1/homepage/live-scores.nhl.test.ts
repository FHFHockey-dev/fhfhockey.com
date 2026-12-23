// @vitest-environment node
/** One real NHL answer, saved during live games, through the route and onto the homepage's cards. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import nhl from "../../../../../lib/__fixtures__/nhlScoreLive.json";
import { getHomepageGamePresentation, placeHomepageGames, getShownHomepageGames } from "components/HomePage/homepageGamePresentation";
import { applyLiveScores } from "lib/homepageLiveScores";

const { Fetch } = vi.hoisted(() => ({ Fetch: vi.fn() }));
vi.mock("lib/cors-fetch", () => ({ default: Fetch }));

const LIVE = ["LIVE", "CRIT"];
const DONE = ["OVER", "FINAL", "OFF"];
const { date, savedAt, games } = nhl as { date: string; savedAt: string; games: any[] };
const live = games.filter((game) => LIVE.includes(game.gameState));

const ask = async () => {
  vi.resetModules();
  const handler = (await import("../../../../../pages/api/v1/homepage/live-scores")).default;
  Fetch.mockResolvedValue({ ok: true, json: async () => ({ games }) });
  const res: any = { headers: {} };
  res.setHeader = (name: string, value: string) => { res.headers[name] = value; };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; return res; };
  await handler({ method: "GET", query: { date } } as any, res);
  return res;
};

describe("a real NHL score answer", () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date(savedAt), toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("was saved while a game was live", () => {
    expect(live.length).toBeGreaterThan(0);
  });

  it("loses no game in the route, and is cached", async () => {
    const res = await ask();
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toMatch(/^public, max-age=0, s-maxage=\d+$/);
    expect(res.body.games.map((game: any) => game.id)).toEqual(games.map((game) => game.id));
  });

  it("gives every live game its score, shots, period and clock", async () => {
    for (const game of (await ask()).body.games.filter((entry: any) => LIVE.includes(entry.gameState))) {
      const sent = games.find((entry) => entry.id === game.id);
      expect(game).toMatchObject({
        clock: { timeRemaining: expect.stringMatching(/^\d{1,2}:\d{2}$/), inIntermission: expect.any(Boolean) },
        periodDescriptor: { number: expect.any(Number), periodType: expect.stringMatching(/^(REG|OT|SO)$/) },
        homeTeam: { score: sent.homeTeam.score, sog: expect.any(Number) },
        awayTeam: { score: sent.awayTeam.score, sog: expect.any(Number) },
      });
    }
  });

  it("turns a slate opened before puck drop into the right cards, in place", async () => {
    const { body } = await ask();
    const before = games.map((game) => ({
      id: game.id, gameState: "FUT", gameScheduleState: "OK", startTimeUTC: game.startTimeUTC,
      homeTeam: { abbrev: game.homeTeam.abbrev }, awayTeam: { abbrev: game.awayTeam.abbrev },
    }));
    const { games: after, allMissing } = applyLiveScores(before, body.games, body.updatedAt, body.updatedAt);
    expect(allMissing).toBe(false);
    for (const [index, shown] of getShownHomepageGames(after, { places: placeHomepageGames(before) }).entries()) {
      const sent = games[index];
      const card = getHomepageGamePresentation(shown)!;
      const started = LIVE.includes(sent.gameState) || DONE.includes(sent.gameState);
      expect(card.place).toBe("scheduled");
      expect(card.staleLabel).toBeNull();
      expect(card.group).toBe(LIVE.includes(sent.gameState) ? "live" : DONE.includes(sent.gameState) ? "final" : "scheduled");
      expect([card.homeTeam.score, card.awayTeam.score]).toEqual(started ? [sent.homeTeam.score, sent.awayTeam.score] : [undefined, undefined]);
      if (card.group === "live") {
        expect(card.shotsAvailable).toBe(true);
        expect(card.periodLabel).toBeTruthy();
        expect(card.clock ?? card.periodLabel).toBe(sent.clock.inIntermission ? "Intermission" : sent.clock.timeRemaining);
      }
    }
  });
});
