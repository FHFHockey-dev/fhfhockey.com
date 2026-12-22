import { expect, it } from "vitest";
import { openStartingSlots } from "./lineupUtilization";

const WEEK = ["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24", "2026-10-25"];
const range = (asOf: string) => ({ startDate: WEEK[0], endDate: WEEK[6], asOf, today: asOf.slice(0, 10) });
const games = (asOf: string) => WEEK.map((date, index) => ({ id: `g${index}`, date, startsAt: `${date}T23:00:00Z`, status: `${date}T23:00:00Z` < asOf ? "final" as const : "scheduled" as const }));
const row = (date: string, gameId: string, slotId: string) => ({ date, gameId, slotId, playerId: `${slotId}-${date}`, locked: false });

it("reads a full lineup as 100% on every day of the week (blueprint A04)", () => {
  for (const [day, date] of WEEK.entries()) {
    const asOf = `${date}T12:00:00Z`, full = WEEK.slice(day).flatMap((left, index) => ["C#1", "C#2"].map(slot => row(left, `g${day + index}`, slot)));
    expect(full.length / openStartingSlots(games(asOf), full, 2, range(asOf))).toBe(1);
  }
});
it("leaves out slots held by games under way, dates outside the range and dates with no game left", () => {
  const asOf = "2026-10-22T23:30:00Z", late = { id: "late", date: WEEK[3], startsAt: "2026-10-23T02:00:00Z", status: "scheduled" as const };
  const slate = [...games(asOf).map(game => game.id === "g3" ? { ...game, status: "live" as const } : game), { ...late, id: "next", date: "2026-10-26", startsAt: "2026-10-26T23:00:00Z" }, { ...late, id: "off", date: WEEK[4], status: "postponed" as const }];
  // Three later days of two slots; Thursday is over for the lineup until a late game still has a slot to fill.
  expect(openStartingSlots(slate, [row(WEEK[3], "g3", "C#1")], 2, range(asOf))).toBe(6);
  expect(openStartingSlots([...slate, late], [row(WEEK[3], "g3", "C#1")], 2, range(asOf))).toBe(7);
  expect(openStartingSlots([], [], 2, range(asOf))).toBe(0);
});
