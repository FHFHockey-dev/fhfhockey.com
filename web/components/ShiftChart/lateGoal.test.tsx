// The box clock can end before the last goal. Made-up skaters, no network.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeGame, statsAt, UnavailableGameError } from "./model";
import Replay from "./Replay";
import { gameFixture } from "./testFixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const REFUSED = "A goal is listed after the game clock's end, and NHL's final score doesn't match the goals.";
const goal = (eventId: number, period: number, timeInPeriod: string, team: number, scorer: number) => ({
  eventId, typeDescKey: "goal", timeInPeriod,
  periodDescriptor: { number: period, periodType: period > 3 ? "OT" : "REG" },
  details: { eventOwnerTeamId: team, scoringPlayerId: scorer },
});

/** Home wins 2–1 at 1:10 of overtime period `period`, with `left` seconds on the box clock. */
function overtime(left: number, period = 4) {
  const f = gameFixture();
  if (period > 4) f.box.gameType = 3;
  f.box.periodDescriptor = { number: period, periodType: "OT" };
  f.box.clock.secondsRemaining = left;
  [f.box.homeTeam.score, f.box.awayTeam.score] = [2, 1];
  f.shifts.data.push({ ...f.shifts.data[0], id: 90001, period, startTime: "00:00", endTime: "01:10" });
  f.pbp.plays.push(goal(10, 2, "05:00", 21, 201), goal(11, period, "01:10", 68, 101));
  return f;
}
function replayed(f: ReturnType<typeof gameFixture>) {
  const game = normalizeGame(f.box, f.shifts, f.pbp);
  const { teams } = statsAt(game, game.duration);
  return { game, end: game.duration, score: [teams[68].goals, teams[21].goals] };
}

describe("a goal after the box clock's end", () => {
  it.each([300, 235, 231, 230])("is the overtime winner at 3,670 s with %i s on the clock", (left) => {
    const { game, end, score } = replayed(overtime(left));
    expect({ end, score }).toEqual({ end: 3670, score: [2, 1] });
    // The winner's shift and power play are not cut short of the goal.
    expect(game.players.find((p) => p.id === 101)!.shifts.at(-1)).toEqual({ start: 3600, end: 3670 });
  });
  it.each([229, 200, 0])("leaves a clock that ends later as it is (%i s left)", (left) => {
    const { end, score } = replayed(overtime(left));
    expect({ end, score }).toEqual({ end: 3900 - left, score: [2, 1] });
  });
  it("compares ice time after the end is corrected, so the winner is not called incomplete", () => {
    const f = overtime(300);
    Object.assign(f.box.playerByGameStats.homeTeam.forwards[0], { toi: "02:40" }); // 1:30 earlier and 1:10 in overtime
    const { game } = replayed(f);
    expect(game.players.find((p) => p.id === 101)).not.toHaveProperty("iceTime");
  });
  it("ends a second playoff overtime on its winner, and leaves it alone when the clock fits", () => {
    expect(replayed(overtime(1200, 5))).toMatchObject({ end: 4870, score: [2, 1] });
    expect(replayed(overtime(1130, 5))).toMatchObject({ end: 4870, score: [2, 1] });
  });
  it("refuses the replay when the goals don't add up to the final score", () => {
    const f = overtime(300);
    f.box.homeTeam.score = 1;
    expect(() => replayed(f)).toThrow(UnavailableGameError);
    expect(() => replayed(f)).toThrow(REFUSED);
  });
  it("leaves a game whose goals don't add up alone when no goal is after the end", () => {
    const f = overtime(230);
    f.box.homeTeam.score = 1;
    expect(replayed(f)).toMatchObject({ end: 3670, score: [2, 1] });
  });
  it("leaves a shootout as it is", () => {
    const f = gameFixture();
    f.box.periodDescriptor = { number: 5, periodType: "SO" };
    [f.box.homeTeam.score, f.box.awayTeam.score] = [2, 1];
    f.pbp.plays.push(goal(10, 2, "05:00", 21, 201),
      { ...goal(11, 5, "00:00", 68, 101), periodDescriptor: { number: 5, periodType: "SO" } });
    expect(replayed(f)).toMatchObject({ end: 3900, score: [1, 1] });
  });
  it("moves the slider's end to the winner and counts it there", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ servingEnabled: false, clocks: [] }) })));
    render(<Replay game={replayed(overtime(300)).game} mode="line-combination" onModeChanged={() => {}}
      selection={<div />} />);
    const slider = screen.getByRole("slider", { name: "Replay time" }) as HTMLInputElement;
    expect(slider.max).toBe("3670");
    fireEvent.change(slider, { target: { value: "3670" } });
    expect(screen.getByTestId("score-68").textContent).toBe("2");
  });
});
