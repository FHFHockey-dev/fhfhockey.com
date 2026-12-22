import { expect, it } from "vitest";
import { planOffer } from "./planSearch";

const plan = (skaterGames: number, playerId: string, goalieStarts = 1.4999999999999996) => ({ result: { streaming: { chains: [{ steps: [{ type: "add", playerId, effectiveAt: "2026-10-26T14:00:00Z" }], netGames: skaterGames + goalieStarts, netPoints: 1, addsUsed: 1,
  starts: { value: skaterGames + goalieStarts, skaterGames, goalieStarts, confirmedStarts: 0, unknownPlayerIds: [] } }] } } }) as never;
it("compares plans with the same goalie starts in whole active games, with no rounding noise (TJ #342)", () => {
  expect(planOffer(plan(3, "a"), plan(2, "b"))).toEqual({ games: -1, points: 0, adds: 0 });
  expect(planOffer(plan(3, "a"), plan(3, "b", 1.9999999999999996))).toEqual({ games: 0.5, points: 0, adds: 0, starts: { skaterGames: 0, goalieStarts: 0.5, unknownPlayerIds: [] } });
});
