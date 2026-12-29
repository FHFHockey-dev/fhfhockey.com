// A skater's shift rows against the official ice time in the box score. Made-up skaters, no network.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { matrixData, normalizeGame, toiAt } from "./model";
import Replay from "./Replay";
import { fullRosterFixture, gameFixture } from "./testFixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Row = [period: number, start: string, end: string];
const threePeriods: Row[] = [[1, "00:00", "20:00"], [2, "00:00", "20:00"], [3, "00:00", "20:00"]];
const twoPeriods = threePeriods.slice(0, 2);

/** gameFixture with one player's shift rows and official ice time replaced. */
function withRows(playerId: number, rows: Row[], official: string | undefined) {
  const f = gameFixture();
  const template = f.shifts.data.find((row) => row.playerId === playerId)!;
  f.shifts.data = [
    ...f.shifts.data.filter((row) => row.playerId !== playerId),
    ...rows.map(([period, startTime, endTime], i) => ({ ...template, id: 90000 + i, period, startTime, endTime })),
  ];
  const stats = f.box.playerByGameStats;
  for (const side of [stats.homeTeam, stats.awayTeam]) {
    for (const player of [...side.forwards, ...side.defense, ...side.goalies] as { playerId: number; toi?: string }[]) {
      if (player.playerId === playerId) player.toi = official;
    }
  }
  return f;
}
function subject(rows: Row[], official: string | undefined, playerId = 102) {
  const f = withRows(playerId, rows, official);
  const game = normalizeGame(f.box, f.shifts, f.pbp);
  const player = game.players.find((p) => p.id === playerId)!;
  return { game, player, total: toiAt(player, game.duration) };
}

// No tolerance on the short side: the box score and the shift rows agree to the second in the stored real game, and
// the import already requires it (lib/supabase/Upserts/nhlShiftCorroboration.mjs:353).
describe("official ice time", () => {
  it("marks a skater with a missing row, and leaves the others alone", () => {
    const { game, player, total } = subject(twoPeriods, "60:00");
    expect(total).toBe(2400);
    expect(player.iceTime).toEqual({ recorded: 2400, official: 3600 });
    expect(game.players.filter((p) => p.iceTime)).toEqual([player]);
    expect(game.iceTimeUnchecked).toBeUndefined();
  });
  it("marks the skater's name, and so every cell, in the linemate table", () => {
    const table = matrixData(subject(twoPeriods, "60:00").game, "line-combination");
    const marked = { name: "Second Forward*", fullName: "Test Player (shifts incomplete)" };
    expect(table.rosters[68].find((p) => p.id === 102)).toMatchObject(marked);
    expect(table.toi[68].filter((c) => c.p1.id === 102 || c.p2.id === 102)
      .every((c) => [c.p1, c.p2].find((p) => p.id === 102)!.name === marked.name)).toBe(true);
    expect(table.rosters[68].filter((p) => p.name.endsWith("*"))).toHaveLength(1);
  });
  it("marks one second short", () => {
    expect(subject([...twoPeriods, [3, "00:00", "19:59"]], "60:00").player.iceTime)
      .toEqual({ recorded: 3599, official: 3600 });
  });
  it("does not let doubled rows hide a gap", () => {
    const { player } = subject([...twoPeriods, ...twoPeriods, [1, "05:00", "10:00"]], "60:00");
    expect(player.iceTime).toEqual({ recorded: 2400, official: 3600 });
  });
  it.each<[string, Row[], string | undefined, number]>([
    ["the same two rows with 40:00 official", twoPeriods, "40:00", 2400],
    ["doubled and overlapping rows", [...threePeriods, threePeriods[0], [2, "01:00", "05:00"]], "60:00", 3600],
    ["rows 8 seconds longer than official", threePeriods, "59:52", 3600],
    ["no rows and 00:00 official", [], "00:00", 0],
    ["no official time", twoPeriods, undefined, 2400],
    ["an unreadable official time", twoPeriods, "12:75", 2400],
  ])("does not mark %s", (_name, rows, official, seconds) => {
    const { player, total } = subject(rows, official);
    expect(total).toBe(seconds);
    expect(player.iceTime).toBeUndefined();
  });
  it("marks official time without any row", () => {
    expect(subject([], "12:00").player.iceTime).toEqual({ recorded: 0, official: 720 });
  });
  it("leaves goalies as they are, however short their rows are", () => {
    const { game, total } = subject([[1, "00:00", "10:00"]], "60:00", 104);
    expect(total).toBe(600);
    expect(game.players.filter((p) => p.iceTime)).toEqual([]);
  });
  // The rows are compared as NHL sent them, before the replay cuts them at the end of the game.
  it.each([0, 1, 2])("does not mark skaters whose rows and ice time both run %i s past the last goal", (over) => {
    const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    const seconds = (t: string) => t.split(":").reduce((total, part) => total * 60 + Number(part), 0);
    const f = fullRosterFixture(2026010054, true);
    f.pbp.plays.find((p) => p.eventId === 4)!.timeInPeriod = "01:10";
    f.box.clock.secondsRemaining = 230; // The replay ends on the goal, `over` seconds before the rows do.
    f.shifts.data = f.shifts.data
      .filter((row) => row.period < 4 || seconds(row.startTime) < 70)
      .map((row) => row.period === 4 && seconds(row.endTime) > 70 ? { ...row, endTime: clock(70 + over) } : row);
    for (const side of [f.box.playerByGameStats.homeTeam, f.box.playerByGameStats.awayTeam]) {
      for (const player of [...side.forwards, ...side.defense] as { playerId: number; toi?: string }[]) {
        player.toi = clock(f.shifts.data.filter((row) => row.playerId === player.playerId)
          .reduce((total, row) => total + seconds(row.endTime) - seconds(row.startTime), 0));
      }
    }
    const game = normalizeGame(f.box, f.shifts, f.pbp);
    expect(game.duration).toBe(3670);
    expect(Math.max(...game.players.flatMap((p) => p.shifts.map((s) => s.end)))).toBe(3670);
    expect(game.players.filter((p) => p.iceTime)).toEqual([]);
  });
});

function renderFixture(f: ReturnType<typeof gameFixture>) {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ servingEnabled: false, clocks: [] }) })));
  const game = normalizeGame(f.box, f.shifts, f.pbp);
  return render(<Replay game={game} mode="line-combination" onModeChanged={() => {}} selection={<div />} />);
}
const timeline = () => screen.getByRole("region", { name: "Shift timeline" });
const matrices = () => screen.getByRole("complementary", { name: "Linemate matrices" });

describe("what the visitor reads", () => {
  it("shows a star by the name and says once above the timeline how much is recorded", () => {
    renderFixture(withRows(102, twoPeriods, "60:00"));
    expect(timeline().textContent).toContain("* Second Forward: 40:00 of 60:00 recorded, shifts incomplete.");
    expect(timeline().textContent!.match(/40:00 of 60:00/g)).toHaveLength(1);
    const name = document.querySelector('tr[data-player-id="102"] th')!;
    // Before the name, where a long name can't push it out of the cell.
    expect(name.textContent).toBe("*Second Forward");
    expect(name.getAttribute("title")).toBe("Test Player: 40:00 of 60:00 recorded, shifts incomplete");
    expect(matrices().textContent).toContain("* Shared ice time is incomplete for Second Forward.");
    expect(matrices().textContent).toContain("Second Forward*");
  });
  it("says in one sentence that no skater's ice time could be checked", () => {
    const f = gameFixture();
    const stats = f.box.playerByGameStats;
    for (const side of [stats.homeTeam, stats.awayTeam]) {
      for (const player of [...side.forwards, ...side.defense] as { toi?: string }[]) delete player.toi;
    }
    renderFixture(f);
    expect(timeline().textContent!.match(/Ice time not checked for this game\./g)).toHaveLength(1);
    expect(document.querySelector("tbody")!.textContent).not.toContain("*");
  });
  it("adds nothing to a right game", () => {
    const f = gameFixture();
    const stats = f.box.playerByGameStats;
    for (const side of [stats.homeTeam, stats.awayTeam]) {
      for (const player of [...side.forwards, ...side.defense] as { playerId: number; toi?: string }[]) {
        const game = normalizeGame(f.box, f.shifts, f.pbp);
        const total = toiAt(game.players.find((p) => p.id === player.playerId)!, game.duration);
        player.toi = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
      }
    }
    const { container } = renderFixture(f);
    expect(container.textContent).not.toMatch(/recorded|not checked|\*/);
  });
});
