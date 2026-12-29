// The Today view's states and wording (blueprint D2, D3; TJ #334, #343).
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanningPlayer, PlanStep } from "lib/rosterScheduleOptimizer/planningTypes";
import type { TodayMove, TodayRankings } from "lib/rosterScheduleOptimizer/todayMoves";
import { todayWindow } from "lib/rosterScheduleOptimizer/todayWindow";
import TodayMoves, { gainText } from "./TodayMoves";

const zone = vi.hoisted(() => ({ name: "America/New_York" }));
vi.mock("lib/rosterScheduleOptimizer/turnTimes", async original => ({ ...await original<typeof import("lib/rosterScheduleOptimizer/turnTimes")>(), viewerZone: () => zone.name }));
beforeEach(() => { zone.name = "America/New_York"; }); afterEach(cleanup);

const names: Record<string, string> = { a: "Player A", b: "Player B", d: "Player D", weak: "Weak Holder", hurt: "Hurt Holder" };
const players = new Map(Object.entries(names).map(([id, name]) => [id, { id, name, teamAbbreviation: id.toUpperCase(), eligiblePositions: ["C"] } as unknown as PlanningPlayer]));
const move = (playerId: string, day: [number, number | null], matchup: [number, number | null], over: Partial<TodayMove> = {}): TodayMove => ({ playerId, steps: [{ id: playerId, type: "add", playerId, at: "", effectiveAt: "", conditional: true, dependsOn: [] }], dropPlayerId: null, reserve: null, effectiveAt: "",
  claim: false, budgetVerified: true, day: { games: day[0], points: day[1] }, matchup: { games: matchup[0], points: matchup[1] }, ...over });
const A = move("a", [1, 5], [1, 5]), B = move("b", [0, 0], [3, 12]), D = move("d", [1, 4], [2, 7], { dropPlayerId: "weak" });
const rankings: TodayRankings = { today: { day: "2026-12-22", goal: "points", matchup: [B, A], tonight: [A] }, next: { day: "2026-12-26", goal: "points", matchup: [D], tonight: [D] } };
const games = [["t1", "2026-12-22", "2026-12-23T00:00:00Z"], ["t2", "2026-12-22", "2026-12-23T03:00:00Z"], ["s1", "2026-12-26", "2026-12-26T18:00:00Z"]].map(([id, date, startsAt]) => ({ id, date, startsAt, status: "scheduled" as const }));
const rules = { lineupMode: "daily" as const, acquisitionTiming: "same_day" as const, acquisitionCost: 1, periods: [{ id: "p", start: "2026-12-21T08:00:00Z", end: "2026-12-28T08:00:00Z", remaining: 2, source: "provider" as const }] };
const onUse = vi.fn();
const show = (at: string, over: Partial<Parameters<typeof TodayMoves>[0]> = {}, ruled: Partial<typeof rules> | object = {}) => { cleanup(); onUse.mockClear(); const now = new Date(at);
  render(<TodayMoves window={todayWindow(games, { ...rules, ...ruled }, now)} rankings={rankings} loading={false} now={now} endDate="2026-12-27" categories={false} players={players} canUse onUse={onUse} select={vi.fn()} {...over} />); };
const state = () => screen.getAllByRole("status")[0].textContent, list = (name: string) => within(screen.getByRole("region", { name })).getAllByRole("listitem").map(row => row.textContent);
const uses = () => screen.queryAllByRole("button", { name: /^Use this swap/ });

it("leads with the matchup and names tonight's best, both gains on every move, before the lock", () => {
  show("2026-12-22T20:00:00Z");
  expect(state()).toBe("Today, Tue, Dec 22. Closes at 7:00 PM, when the first game locks.");
  expect(screen.getAllByRole("heading").map(row => row.textContent)).toEqual(["Best for the rest of the matchup", "Best tonight"]);
  expect(list("Best for the rest of the matchup")).toEqual(["1ADDPlayer BB · CNo drop neededThrough Sun, Dec 27+3 starts, +12 ptsTonight0 starts, 0 ptsUse this swap", "2ADDPlayer AA · CNo drop neededThrough Sun, Dec 27+1 start, +5 ptsTonight+1 start, +5 ptsUse this swap"]);
  expect(list("Best tonight")).toEqual(["1ADDPlayer AA · CNo drop neededTonight+1 start, +5 ptsThrough Sun, Dec 27+1 start, +5 ptsUse this swap"]);
  expect(screen.getByText("Compared with making no moves. Through Sun, Dec 27 includes tonight and assumes you keep them and make no other move.")).toBeTruthy();
  fireEvent.click(uses()[0]);
  expect(onUse).toHaveBeenCalledExactlyOnceWith(B.steps);
});
it("previews every move without choosing it, and says which ones are for a later day (TJ 2026-12-28)", () => {
  const onPreview = vi.fn(), buttons = () => screen.getAllByRole("button", { name: /^Preview this swap/ });
  show("2026-12-22T20:00:00Z", { onPreview, previewed: B.steps }); expect(buttons()).toHaveLength(3); expect(buttons()[0].getAttribute("aria-pressed")).toBe("true"); expect(buttons()[1].getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(buttons()[0]); expect(onPreview).toHaveBeenLastCalledWith(B.steps, true, false); expect(onUse).not.toHaveBeenCalled(); expect(uses()).toHaveLength(3);
  show("2026-12-22T20:00:00Z", { onPreview, canUse: false }); fireEvent.click(buttons()[0]); expect(onPreview).toHaveBeenLastCalledWith(B.steps, false, false);
  // Today is closed: the moves of the next day are only shown, and nothing can be used from here.
  show("2026-12-23T01:00:00Z", { onPreview }); expect(uses()).toHaveLength(0); expect(buttons()[0].getAttribute("aria-label")).toBe("Preview this swap: add Player D, drop Weak Holder, for Sat, Dec 26"); fireEvent.click(buttons()[0]); expect(onPreview).toHaveBeenLastCalledWith(D.steps, false, true);
  show("2026-12-22T20:00:00Z", { onPreview, outOfDate: true }); expect((buttons()[0] as HTMLButtonElement).disabled).toBe(true);
});
it("says when the week plan skips tonight's best", () => {
  const plan = (id: string) => ({ steps: move(id, [0, 0], [0, 0]).steps, gain: { games: 4, points: 16 } });
  show("2026-12-22T20:00:00Z", { weekPlan: plan("b") }); expect(list("Best tonight")[0]).toContain("Not in the suggested week plan, which adds +4 starts, +16 pts.");
  show("2026-12-22T20:00:00Z", { weekPlan: plan("a") }); expect(list("Best tonight")[0]).not.toContain("Not in the suggested");
});
it("says why the week plan on screen drops someone else", () => {
  const swap = (planDrop?: TodayMove["planDrop"], over: Partial<TodayMove> = {}) => move("a", [1, 5], [1, 5], { dropPlayerId: "weak", planDrop, ...over });
  const add = (playerId: string, dropPlayerId: string | null, day: string) => ({ ...move(playerId, [0, 0], [0, 0]).steps[0], ...(dropPlayerId ? { dropPlayerId } : {}), effectiveAt: `${day}T08:00:00Z` });
  const row = (item: TodayMove, steps: PlanStep[], at = "2026-12-22T20:00:00Z") => { show(at, { weekPlan: { steps, gain: { games: 4, points: 16 } }, rankings: { today: { day: "2026-12-22", goal: "points", matchup: [item], tonight: [] }, next: { day: "2026-12-26", goal: "points", matchup: [item], tonight: [] } } }); return list("Best for the rest of the matchup")[0]; };
  const less = { dropPlayerId: "hurt", span: "matchup" as const, gain: { games: 0, points: 2 } }, today = [add("a", "hurt", "2026-12-22")], later = [add("a", "hurt", "2026-12-23")];
  expect(row(swap(less), today)).toContain("The week plan drops Hurt Holder instead; doing that today gives 0 starts, +2 pts through Sun, Dec 27.");
  expect(row(swap(less), later)).toContain("The week plan adds Player A on Wed, Dec 23 and drops Hurt Holder instead; doing that today gives 0 starts, +2 pts through Sun, Dec 27.");
  expect(row(swap({ ...less, span: "day", gain: { games: 0, points: null } }), today)).toContain("doing that today gives 0 starts, points unknown tonight.");
  // Too close to tell apart as shown: never the same numbers twice.
  expect(row(swap({ ...less, gain: { games: 1, points: 4.99 } }), today)).toContain("doing that today gives no more through Sun, Dec 27.");
  expect(row(swap(), [add("hurt", "d", "2026-12-22"), ...later])).toContain("The week plan adds Player A on Wed, Dec 23 and drops Hurt Holder instead, after picking them up first.");
  expect(row(swap(undefined, { dropPlayerId: null }), today)).toContain("The week plan drops Hurt Holder instead; this way nobody has to be dropped.");
  expect(row(swap({ ...less, dropPlayerId: null }), [add("a", null, "2026-12-22")])).toContain("The week plan drops nobody; doing that today gives 0 starts, +2 pts through Sun, Dec 27.");
  // A preview names its own day.
  expect(row(swap(less), today, "2026-12-23T17:00:00Z")).toContain("The week plan adds Player A on Tue, Dec 22 and drops Hurt Holder instead; doing that for Sat, Dec 26 gives 0 starts, +2 pts through Sun, Dec 27.");
  // While a better plan is offered, Today was ranked beside that one: the sentence is still about the plan on screen, without the other's numbers.
  expect(row(swap(less), [add("a", "d", "2026-12-22")])).toContain("The week plan drops Player D instead; that wasn't compared here.");
  expect(row(swap(), today)).toContain("The week plan drops Hurt Holder instead; that wasn't compared here.");
  for (const steps of [[add("a", "weak", "2026-12-24")], [add("b", "hurt", "2026-12-22")], []]) expect(row(swap(less), steps)).not.toContain("week plan");
});
it("closes at the lock: when it locked, when it reopens, later games in Full Week, and a dated preview nobody can use", () => {
  show("2026-12-23T00:00:00Z");
  expect(state()).toBe("Today is closed. The first game locked at 7:00 PM. Today reopens at 3:00 a.m. ET.Games later tonight still count in Full Week.Next games: Sat, Dec 26, from 1:00 PM.");
  const preview = screen.getByRole("region", { name: "Preview of Sat, Dec 26" });
  expect(within(preview).getByRole("heading", { name: "Preview: Sat, Dec 26 Not today" })).toBeTruthy();
  expect(list("Best on Sat, Dec 26")).toEqual(["1ADDPlayer DD · CDROPWeak HolderSat, Dec 26+1 start, +4 ptsThrough Sun, Dec 27+2 starts, +7 pts"]);
  expect(uses()).toEqual([]);
  expect(screen.queryByText(/Player B/)).toBeNull();
});
it("shows times in the browser's zone and still names 3 a.m. New York", () => {
  zone.name = "America/Chicago"; show("2026-12-23T00:30:00Z");
  expect(state()).toContain("The first game locked at 6:00 PM. Today reopens at 3:00 a.m. ET (2:00 AM your time).");
  zone.name = "Asia/Tokyo"; show("2026-12-23T00:30:00Z");
  expect(state()).toContain("The first game locked at 9:00 AM. Today reopens at 3:00 a.m. ET (5:00 PM your time).");
  show("2026-12-24T17:00:00Z", {}, { acquisitionTiming: "next_day" });
  expect(screen.getByRole("list", { name: "Before the next games" }).textContent).toBe("To use a pickup on Sat, Dec 26, add them by Sat, Dec 26, 5:00 PM your time (3:00 a.m. ET).");
});
it.each(["2026-12-23", "2026-12-24", "2026-12-25"])("explains the holiday break on %s", day => {
  show(`${day}T17:00:00Z`);
  expect(state()).toMatch(/^No games today \(\w{3}, Dec 2\d\)\.The next games are Sat, Dec 26, from 1:00 PM\.$/);
  expect(uses()).toEqual([]);
  expect(screen.queryByRole("list", { name: "Before the next games" })).toBeNull();
});
it("warns that adds run out before the next game", () => {
  show("2026-12-23T17:00:00Z", {}, { periods: [{ ...rules.periods[0], end: "2026-12-25T08:00:00Z" }] });
  expect(screen.getByRole("list", { name: "Before the next games" }).textContent).toBe("Your 2 adds left expire Fri, Dec 25, 3:00 AM ET, before the next game.");
  show("2026-12-23T17:00:00Z", {}, { periods: [{ ...rules.periods[0], end: "2026-12-25T08:00:00Z", remaining: 1 }] });
  expect(screen.getByRole("list", { name: "Before the next games" }).textContent).toContain("Your 1 add left expires");
});
it("gives the next day without a time, and no deadline before it, while one of its games has no start time", () => {
  const now = new Date("2026-12-24T17:00:00Z"), slate = [...games, { id: "s2", date: "2026-12-26", startsAt: null, status: "scheduled" as const }];
  show("2026-12-24T17:00:00Z", { window: todayWindow(slate, { ...rules, periods: [{ ...rules.periods[0], end: "2026-12-26T17:00:00Z" }] }, now, ["2026-12-26T17:00:00Z"]) });
  expect(state()).toBe("No games today (Thu, Dec 24).The next games are Sat, Dec 26.");
  expect(screen.queryByRole("list", { name: "Before the next games" })).toBeNull();
});
it("offers no move for tonight in a next-day league, with an unknown first lock, or with weekly lineups", () => {
  show("2026-12-22T20:00:00Z", {}, { acquisitionTiming: "next_day" });
  expect(state()).toContain("Adds in your league count from the next day, so no pickup can help tonight."); expect(uses()).toEqual([]);
  const now = new Date("2026-12-22T20:00:00Z");
  show("2026-12-22T20:00:00Z", { window: todayWindow([...games, { id: "x", date: "2026-12-22", startsAt: null, status: "scheduled" }], rules, now) });
  expect(state()).toContain("We can't tell when Today closes."); expect(uses()).toEqual([]);
  show("2026-12-22T20:00:00Z", {}, { lineupMode: "weekly" });
  expect(document.body.textContent).toBe("Your league sets lineups once a week, so there is no separate Today. Use Full Week.");
});
it("keeps yesterday's ranking a preview after the day turns, until the page has recomputed", () => {
  show("2026-12-26T09:00:00Z");
  expect(state()).toContain("Today, Sat, Dec 26."); expect(uses()).toEqual([]);
  expect(screen.getByRole("heading", { name: "Preview: Sat, Dec 26 Recalculate to use" })).toBeTruthy();
});
it("says holding is best, that nothing was compared, and what blocks a move, instead of an empty list", () => {
  show("2026-12-22T20:00:00Z", { rankings: { today: { ...rankings.today!, matchup: [], tonight: [] }, next: null } });
  expect(screen.getByText("No move we checked beats holding your roster tonight.")).toBeTruthy(); expect(screen.getByText("No move we checked beats holding your roster for the rest of the matchup.")).toBeTruthy();
  show("2026-12-22T20:00:00Z", { rankings: undefined, loading: true }); expect(screen.getByText("Comparing moves for today…")).toBeTruthy();
  show("2026-12-22T20:00:00Z", { rankings: undefined }); expect(screen.getByText("Today's moves weren't compared. Search again, or use Full Week.")).toBeTruthy();
  show("2026-12-22T20:00:00Z", { rankings: undefined, outOfDate: true }); expect(screen.getByText("This plan is out of date. Recalculate to compare moves.")).toBeTruthy();
  const blocked = move("b", [0, 0], [3, null], { budgetVerified: false, claim: true, reserve: { playerId: "hurt", position: "IR" } });
  show("2026-12-22T20:00:00Z", { rankings: { today: { ...rankings.today!, matchup: [blocked], tonight: [] }, next: null } });
  expect(list("Best for the rest of the matchup")[0]).toContain("Move Hurt Holder to IR first; no drop needed");
  expect(list("Best for the rest of the matchup")[0]).toContain("+3 starts, points unknown"); expect(list("Best for the rest of the matchup")[0]).toContain("Only if your waiver claim goes through.");
  expect((uses()[0] as HTMLButtonElement).disabled).toBe(true);
  show("2026-12-22T20:00:00Z", { canUse: false }); expect(uses().every(button => (button as HTMLButtonElement).disabled)).toBe(true);
});

describe("on another day than today, the one the plan starts from (F-042)", () => {
  const day = (planDay: string, over: Partial<Parameters<typeof TodayMoves>[0]> = {}, ruled: object = {}, slate: Parameters<typeof todayWindow>[0] = games) => { const at = "2026-12-22T20:00:00Z"; show(at, { window: todayWindow(slate, { ...rules, ...ruled }, new Date(at), [], planDay), ...over }); };
  const title = () => screen.getByRole("region", { name: /^(Today's games|Games on)/ });
  it("today keeps its state line and is called Today's games", () => { show("2026-12-22T20:00:00Z"); expect(within(title()).getByText("Today's games")).toBeTruthy(); expect(state()).toBe("Today, Tue, Dec 22. Closes at 7:00 PM, when the first game locks."); });
  it("names the day and its games, and its moves are only a preview", () => {
    day("2026-12-26"); expect(title().getAttribute("aria-label")).toBe("Games on 12/26"); expect(state()).toBe("Games on 12/26: 1 game, at 1:00 PM.");
    expect(screen.getByRole("heading", { name: "Preview: Sat, Dec 26 Not today" })).toBeTruthy(); expect(list("Best on Sat, Dec 26")).toHaveLength(1); expect(uses()).toEqual([]); expect(document.body.textContent).not.toMatch(/No games today|Today is closed|Closes at|Player B/);
    day("2026-12-26", {}, {}, [...games, { id: "s2", date: "2026-12-26", startsAt: "2026-12-27T00:00:00Z", status: "scheduled" }]); expect(state()).toBe("Games on 12/26: 2 games, the first at 1:00 PM."); expect(document.body.textContent!.match(/Games on 12\/26/g)).toHaveLength(1);
  });
  it("never shows another day's moves under it", () => {
    const other = { today: rankings.today, next: { ...rankings.next!, day: "2026-12-27" } };
    day("2026-12-26", { rankings: other }); expect(screen.queryByText(/^Player/)).toBeNull(); expect(screen.getByText("Moves for 12/26 weren't compared. Search again, or use Full Week.")).toBeTruthy();
    day("2026-12-26", { rankings: other, loading: true }); expect(screen.queryByText(/^Player/)).toBeNull(); expect(screen.getByText("Comparing moves for 12/26…")).toBeTruthy();
  });
  it("says a day without games, and previews the next day that has some", () => {
    day("2026-12-24"); expect(state()).toBe("No games on 12/24.The next games are Sat, Dec 26, from 1:00 PM."); expect(screen.getByRole("region", { name: "Preview of Sat, Dec 26" })).toBeTruthy(); expect(uses()).toEqual([]);
    day("2026-12-27", { rankings: { today: null, next: null } }); expect(state()).toBe("No games on 12/27.No games are left in these dates.");
  });
  it("offers nothing while one of its games has no start time", () => {
    day("2026-12-26", { rankings: { today: null, next: null } }, {}, [...games, { id: "s2", date: "2026-12-26", startsAt: null, status: "scheduled" }]);
    expect(state()).toBe("Games on 12/26: 2 games. At least one has no start time yet, so no move is offered for this day. Use Full Week."); expect(uses()).toEqual([]);
  });
  it("gives a next-day league the last moment to add for it, and a weekly one no day at all", () => {
    day("2026-12-26", {}, { acquisitionTiming: "next_day" }); expect(screen.getByRole("list", { name: "Before the next games" }).textContent).toBe("To use a pickup on Sat, Dec 26, add them by Sat, Dec 26, 3:00 AM ET."); expect(uses()).toEqual([]);
    day("2026-12-26", {}, { lineupMode: "weekly" }); expect(document.body.textContent).toBe("Your league sets lineups once a week, so there is no separate Today. Use Full Week.");
  });
});

it("keeps projected goalie starts apart from whole starts, and says an unknown chance (TJ #342)", () => {
  const starts = (skaterGames: number, goalieStarts: number, unknownPlayerIds: string[] = []) => ({ games: skaterGames + goalieStarts, points: 4, starts: { value: skaterGames + goalieStarts, skaterGames, goalieStarts, confirmedStarts: 0, unknownPlayerIds } });
  expect(gainText(starts(0, 0.95), false)).toBe("+0.95 proj. G starts, +4 pts");
  expect(gainText(starts(-1, 0.3), true)).toBe("-1 start, +0.3 proj. G starts");
  expect(gainText(starts(2, 0, ["g"]), false)).toBe("+2 starts, goalie start chance unknown, +4 pts");
  expect(gainText({ games: 1, points: 4 }, false)).toBe("+1 start, +4 pts");
});
