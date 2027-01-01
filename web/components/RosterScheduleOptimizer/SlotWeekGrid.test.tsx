import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SlotWeekGrid from "./SlotWeekGrid";
import { partialNetText, type PlanGrid } from "./planGrid";
import type { ActiveSlotInstance } from "lib/rosterScheduleOptimizer/types";
import type { GameForecast, PlanningAssignment, PlanningGame, PlanningPlayer, RosterEntry } from "lib/rosterScheduleOptimizer/planningTypes";
import { providerStartNote } from "lib/rosterScheduleOptimizer/providerGoalieStarts";

afterEach(cleanup);
const p = (id: string, name: string, team: string, playerClass: "skater" | "goalie" = "skater"): PlanningPlayer => ({ id, nhlId: null, name, teamAbbreviation: team,
  eligiblePositions: [playerClass === "goalie" ? "G" : "C"], playerClass, availability: "rostered", ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] });
const players = [p("a", "Sidney Crosby", "PIT"), p("b", "Nick Suzuki", "MTL"), p("c", "Jack Hughes", "NJD"), p("g", "Tristan Jarry", "PIT", "goalie"), p("i", "Hurt Guy", "PIT")];
const roster: RosterEntry[] = [{ playerId: "a", position: "active" }, { playerId: "b", position: "active" }, { playerId: "c", position: "bench" },
  { playerId: "g", position: "active" }, { playerId: "i", position: "IR" }];
const slots: ActiveSlotInstance[] = [{ id: "C1", type: "C", index: 0 }, { id: "C2", type: "C", index: 1 }, { id: "G1", type: "G", index: 0 }];
const dates = ["2026-10-19", "2026-10-20", "2026-10-21"];
const g = (id: string, date: string, team: string, opponent: string, home: boolean): PlanningGame => ({ id, date, startsAt: null, teamAbbreviation: team, opponent, home, status: "scheduled" });
const games = [g("1", "2026-10-19", "PIT", "PHI", false), g("2", "2026-10-19", "MTL", "TOR", true), g("3", "2026-10-19", "NJD", "BOS", true),
  g("4", "2026-10-20", "MTL", "MTL", true)];
const assignments: PlanningAssignment[] = [
  { date: "2026-10-19", playerId: "a", gameId: "1", slotId: "C1", locked: true },
  { date: "2026-10-19", playerId: "b", gameId: "2", slotId: "C2", locked: false },
  { date: "2026-10-19", playerId: "g", gameId: "1", slotId: "G1", locked: false },
  { date: "2026-10-20", playerId: "b", gameId: "4", slotId: "C1", locked: false }];
const forecasts = [{ playerId: "g", gameId: "1", confirmedStart: true, startProbability: 1 } as GameForecast];

describe("SlotWeekGrid", () => {
  it.each([19, 20, 21, 29])("CW748 R4 folded summaries do not count or cap based on their short heights (%i slots)", count => {
    vi.stubGlobal("innerWidth", 1440);
    const measured: number[] = [];
    const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const summary = this.tagName === "TR" && (this.querySelector('[aria-label="Show bench and reserves"]') || this.textContent?.includes("in reserve:"));
      const height = this.tagName === "TR" ? summary ? 22 : (this as HTMLTableRowElement).rowIndex % 2 ? 38 : 42 : this.tagName === "THEAD" ? 68 : 1000;
      if (this.tagName === "TR") measured.push(height);
      return { x: 0, y: 0, top: 0, left: 0, bottom: height, right: 100, width: 100, height, toJSON: () => ({}) };
    });
    try {
      const many: ActiveSlotInstance[] = Array.from({ length: count }, (_, index) => ({ id: "C" + (index + 1), type: "C", index }));
      render(<SlotWeekGrid dates={dates} slots={many} assignments={[]} games={games} players={players} roster={roster} benchCapacity={2} fit />);
      const scroll = screen.getByRole("region", { name: "Position schedule scroll area" });
      expect(scroll.querySelectorAll("tbody tr")).toHaveLength(count + 2);
      expect(scroll.style.maxHeight).toBe(count > 20 ? "828px" : "");
      expect(measured).toContain(38); expect(measured).toContain(42);
      fireEvent.click(screen.getByRole("button", { name: "Show bench and reserves" }));
      expect(scroll.querySelectorAll("tbody tr").length).toBeGreaterThan(count + 2);
      expect(scroll.style.maxHeight).toBe("828px");
      fireEvent.click(screen.getByRole("button", { name: "Fold bench and reserves" }));
      expect(scroll.style.maxHeight).toBe(count > 20 ? "828px" : "");
    } finally { geometry.mockRestore(); vi.unstubAllGlobals(); }
  });

  it.each([19, 20, 29])("CW748 caps the position viewport without deleting any of %i slot rows", count => {
    vi.stubGlobal("innerWidth", 1440);
    const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = this.tagName === "TR" ? 38 : this.tagName === "THEAD" ? 68 : 1000;
      return { x: 0, y: 0, top: 0, left: 0, bottom: height, right: 100, width: 100, height, toJSON: () => ({}) };
    });
    try {
      const many: ActiveSlotInstance[] = Array.from({ length: count }, (_, index) => ({ id: `C${index + 1}`, type: "C", index }));
      render(<SlotWeekGrid dates={dates} slots={many} assignments={[]} games={[]} players={[]} roster={[]} fit />);
      const scroll = screen.getByRole("region", { name: "Position schedule scroll area" });
      expect(scroll.querySelectorAll("tbody tr")).toHaveLength(count);
      expect(scroll.querySelectorAll("tbody tr td")).toHaveLength(count * dates.length);
      expect(scroll.style.maxHeight).toBe(count > 20 ? "828px" : "");
      expect(scroll.tabIndex).toBe(0);
    } finally { geometry.mockRestore(); vi.unstubAllGlobals(); }
  });

  it("shows an elapsed day as the recorded lineup with actual points", () => {
    // Today is 10-21: 10-19 is elapsed and recorded; the planner's 10-19 assignments are not shown for it.
    const pastLineups = [{ date: "2026-10-19", source: "yahoo" as const, entries: [
      { playerId: "c", name: "Jack Hughes", position: "C", slotId: "C1", points: 7.2 },
      { playerId: "g", name: "Tristan Jarry", position: "G", slotId: "G1", points: 0 },
      { playerId: "a", name: "Sidney Crosby", position: "BN", slotId: null, points: 3.4 },
      { playerId: null, name: "Gone Player", position: "BN", slotId: null, points: null }] }];
    render(<SlotWeekGrid dates={dates} slots={slots} assignments={assignments} games={games} players={players} roster={roster}
      forecasts={forecasts} pointsFor={() => ({ expected: 2.34, ifStarts: null })} today="2026-10-21" pastLineups={pastLineups} onSelectPlayer={vi.fn()} />);
    const day = (name: RegExp) => screen.getByRole("button", { name });
    expect(day(/Jack Hughes, C, 2026-10-19, recorded lineup, 7\.2 actual points/).textContent).toContain("7.2");
    expect(day(/Tristan Jarry, G, 2026-10-19, recorded lineup, 0\.0 actual points/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sidney Crosby, bench, has a game, 2026-10-19" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Nick Suzuki, C, 2026-10-19/ })).toBeNull();
    const footer = screen.getAllByRole("cell").filter(cell => cell.getAttribute("data-date") === "2026-10-19" && /\d\/3/.test(cell.textContent ?? ""));
    expect(footer.map(cell => cell.textContent)).toEqual(["2/3"]);
  });
  it("greys the days left of the plan-from slider: recorded elapsed days stay, skipped days show no plan", () => {
    // Today is 10-20 and the plan starts 10-21: 10-19 is elapsed (recorded), 10-20 is skipped.
    const pastLineups = [{ date: "2026-10-19", source: "yahoo" as const, entries: [
      { playerId: "c", name: "Jack Hughes", position: "C", slotId: "C1", points: 7.2 }] }];
    const onChange = vi.fn();
    render(<SlotWeekGrid dates={dates} slots={slots} assignments={assignments} games={games} players={players} roster={roster}
      today="2026-10-20" pastLineups={pastLineups} onSelectPlayer={vi.fn()}
      planFrom={{ from: "2026-10-21", min: "2026-10-20", max: "2026-10-21", onChange }} />);
    const slider = screen.getByRole("slider", { name: "Plan from day" }) as HTMLInputElement;
    expect(slider.value).toBe("2");
    expect(slider.closest("thead")).toBeTruthy();
    const greyed = (date: string) => screen.getAllByRole("columnheader").find(cell => cell.getAttribute("data-date") === date)!.hasAttribute("data-greyed");
    expect(dates.map(greyed)).toEqual([true, true, false]);
    // The skipped day's planner assignment (Suzuki in C1) and its bench are not shown; the elapsed day's record is.
    expect(screen.queryByRole("button", { name: /Nick Suzuki, C, 2026-10-20/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Jack Hughes, C, 2026-10-19, recorded lineup/ })).toBeTruthy();
    const skipped = screen.getAllByRole("cell").filter(cell => cell.getAttribute("data-date") === "2026-10-20");
    expect(skipped.every(cell => cell.hasAttribute("data-greyed") && !cell.querySelector("button"))).toBe(true);
    expect(skipped.map(cell => cell.textContent).filter(text => /\d\/3/.test(text ?? ""))).toEqual([]);
  });
  it("renders the position-first week", () => {
    const onSelectPlayer = vi.fn();
    render(<SlotWeekGrid dates={dates} slots={slots} assignments={assignments} games={games} players={players} roster={roster}
      forecasts={forecasts} pointsFor={() => ({ expected: 2.34, ifStarts: null })} onSelectPlayer={onSelectPlayer} />);
    expect(screen.getByRole("table", { name: "Lineup by position" })).toBeTruthy();
    expect(screen.getByText("C")).toBeTruthy();
    expect(screen.getByText("G")).toBeTruthy();
    expect(screen.getByText("Mon")).toBeTruthy();
    expect(screen.getByText("Oct 19")).toBeTruthy();
    expect(screen.getByText("3 NHL")).toBeTruthy();
    expect(screen.getByText("0 NHL")).toBeTruthy();
    expect(screen.getByText("Crosby")).toBeTruthy();
    expect(screen.getAllByText("@PHI")).toHaveLength(3);
    expect(screen.getAllByText("vsMTL")).toHaveLength(1);
    expect(screen.getAllByText("Empty")).toHaveLength(2);
    expect(screen.getAllByText("—").filter(node => !node.hasAttribute("aria-label"))).toHaveLength(3);
    expect(screen.getByLabelText("Fantasy points if starts: unavailable")).toBeTruthy();
    const benchRow = screen.getByText("BN").closest("tr")!;
    const cells = within(benchRow).getAllByRole("cell");
    expect(within(cells[0]).getByText("Hughes")).toBeTruthy();
    // Nobody plays for this roster on 10-20 except Suzuki (in the lineup): the idle trio folds into one chip.
    expect(cells[1].textContent).toBe("+3 off");
    expect(within(cells[0]).getByRole("button").getAttribute("data-bench")).toBe("playing");
    expect(screen.getByLabelText("Confirmed starter").textContent).toBe("✓");
    expect(screen.getAllByLabelText("Locked")).toHaveLength(1);
    expect(screen.getAllByText("2.3").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Hurt Guy, IR, has a game, 2026-10-19" })).toBeTruthy();
    expect(screen.getByText("3/3")).toBeTruthy();
    expect(screen.getByText("1/3")).toBeTruthy();
    // Point values carry a high/mid/low tier for the lineup that week.
    const benchPoints = within(cells[0]).getByLabelText("Expected fantasy points: 2.3");
    expect(benchPoints.hasAttribute("data-tier")).toBe(false);
    const reservePoints = within(screen.getByRole("rowgroup", { name: "Reserve slots" })).getByLabelText("Expected fantasy points: 2.3");
    expect(reservePoints.hasAttribute("data-tier")).toBe(false);
    expect(screen.getAllByText("2.3").filter(node => node !== benchPoints && node !== reservePoints)
      .every(node => ["high", "mid", "low"].includes(node.getAttribute("data-tier") ?? ""))).toBe(true);
    fireEvent.focus(screen.getByRole("button", { name: "About the lineup grid" }));
    expect(screen.getByText(/projected fantasy points for that game/)).toBeTruthy();
    expect(screen.getByText(/if-starts FP assumes a start/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Sidney Crosby/ }));
    expect(onSelectPlayer).toHaveBeenCalledWith("a");
  });

  it("ranks goalie cells by complete expected FP only, separately from if-starts FP", () => {
    const goalies = ["one", "two", "three", "missing"].map(id => p(id, `Goalie ${id}`, "PIT", "goalie"));
    const goalieSlots: ActiveSlotInstance[] = goalies.map((_, index) => ({ id: `G${index + 1}`, type: "G", index }));
    const values = new Map(goalies.map((player, index) => [player.id, { expected: index === 3 ? null : index + 1, ifStarts: 40 - 10 * index }]));
    render(<SlotWeekGrid dates={[dates[0]]} slots={goalieSlots} games={[games[0]]} players={goalies}
      roster={goalies.map(player => ({ playerId: player.id, position: "active" }))}
      assignments={goalies.map((player, index) => ({ date: dates[0], playerId: player.id, gameId: "1", slotId: goalieSlots[index].id, locked: false }))}
      pointsFor={playerId => values.get(playerId)!} onSelectPlayer={vi.fn()} />);
    for (const [index, expectedTier] of ["low", "mid", "high", null].entries()) {
      const cell = within(screen.getByRole("button", { name: `Goalie ${goalies[index].id}, G, ${dates[0]}` }));
      expect(cell.getByLabelText(/Expected fantasy points:/).getAttribute("data-tier")).toBe(expectedTier);
      expect(cell.getByLabelText(/Fantasy points if starts:/).getAttribute("data-tier")).toBeNull();
    }
  });

  it("marks Yahoo's Starting and Not Starting goalies for that date, in the lineup and on the bench", () => {
    const read = "2026-10-19T21:30:00.000Z";
    const status = (isStarting: boolean) => ({ source: "yahoo" as const, date: "2026-10-19", isStarting, observedAt: read });
    const starter = { ...p("g", "Tristan Jarry", "PIT", "goalie"), startingStatus: status(true) };
    const backup = { ...p("h", "Alex Nedeljkovic", "PIT", "goalie"), startingStatus: status(false) };
    const applied = (player: PlanningPlayer, probability: number) => ({ playerId: player.id, gameId: "1", confirmedStart: probability === 1,
      startProbability: probability, limitations: [providerStartNote(player.name, player.startingStatus!)] } as GameForecast);
    render(<SlotWeekGrid dates={dates} slots={[{ id: "G1", type: "G", index: 0 }]} games={games} players={[starter, backup]}
      roster={[{ playerId: "g", position: "active" }, { playerId: "h", position: "bench" }]}
      assignments={[{ date: "2026-10-19", playerId: "g", gameId: "1", slotId: "G1", locked: false }]}
      forecasts={[applied(starter, 1), applied(backup, 0)]} onSelectPlayer={vi.fn()} />);
    const on = within(screen.getByRole("button", { name: "Tristan Jarry, G, 2026-10-19" }));
    expect(on.getByLabelText(/^Starting \(Yahoo, read .+\); start chance 100% for this game$/).textContent).toBe("✓");
    const off = within(screen.getByRole("button", { name: "Alex Nedeljkovic, bench, has a game, 2026-10-19" }))
      .getByLabelText(/^Not starting \(Yahoo, read .+\); start chance 0% for this game$/);
    expect(off.textContent).toBe("✗");
    expect(off.hasAttribute("data-out")).toBe(true);
  });

  it("says when Yahoo's mark did not change FORGE's start chance", () => {
    const starter = { ...p("g", "Tristan Jarry", "PIT", "goalie"), startingStatus: { source: "yahoo" as const, date: "2026-10-19", isStarting: false, observedAt: "2026-10-19T21:30:00.000Z" } };
    render(<SlotWeekGrid dates={dates} slots={[{ id: "G1", type: "G", index: 0 }]} games={games} players={[starter]}
      roster={[{ playerId: "g", position: "active" }]} assignments={[{ date: "2026-10-19", playerId: "g", gameId: "1", slotId: "G1", locked: false }]}
      forecasts={[{ playerId: "g", gameId: "1", confirmedStart: true, startProbability: 1, limitations: [] } as unknown as GameForecast]} onSelectPlayer={vi.fn()} />);
    expect(within(screen.getByRole("button", { name: "Tristan Jarry, G, 2026-10-19" }))
      .getByLabelText(/^Not starting \(Yahoo, read .+\); FORGE's start chance unchanged$/)).toBeTruthy();
  });

  it("replays Optimize day by day: current lineup first, then the optimized one, pulsing each day", () => {
    vi.useFakeTimers();
    try {
      const props = { dates, slots, assignments, games, players, roster, today: "2026-10-19" };
      const view = render(<SlotWeekGrid {...props} animationToken={0} />);
      expect(screen.queryByText(/Optimizing/)).toBeNull();
      view.rerender(<SlotWeekGrid {...props} animationToken={1} />);
      expect(screen.getByText(/Optimizing Mon Oct 19/)).toBeTruthy();
      // Later days wait, dimmed, in the current lineup: Crosby (C) and Jarry (G) hold slots on a night PIT doesn't play,
      // and Hughes sits greyed on the bench with no game.
      expect(document.querySelector('td[data-date="2026-10-20"][data-pending]')).toBeTruthy();
      const activeOff = () => screen.queryAllByText("No game").filter(cell => !cell.closest('[aria-label="Reserve slots"]'));
      expect(activeOff()).toHaveLength(3);
      expect(document.querySelector('td[data-date="2026-10-20"] [data-bench="idle"]')).toBeTruthy();
      act(() => { vi.advanceTimersByTime(280); });
      expect(document.querySelector('td[data-date="2026-10-19"][data-pulse]')).toBeTruthy();
      act(() => { vi.advanceTimersByTime(620); });
      expect(screen.getByText(/Optimizing Tue Oct 20/)).toBeTruthy();
      act(() => { vi.advanceTimersByTime(280); });
      // 10-20 settles: Suzuki takes the C slot and the idle chip is gone.
      expect(activeOff()).toHaveLength(0);
      act(() => { vi.advanceTimersByTime(620); });
      expect(screen.queryByText(/Optimizing/)).toBeNull();
      expect(document.querySelector("[data-pending], [data-pulse]")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("shows each player's own opponent when both teams' rows share a game id", () => {
    // DET sorts before SEA, so a lookup by id alone returned SEA's row ("vsDET") for the Detroit player.
    const larkin = { ...p("d", "Dylan Larkin", "DET"), eligiblePositions: ["C"] };
    const sides = [g("149", "2026-10-19", "DET", "SEA", false), g("149", "2026-10-19", "SEA", "DET", true)];
    render(<SlotWeekGrid dates={["2026-10-19"]} slots={[slots[0]]} games={sides} players={[larkin]} roster={[{ playerId: "d", position: "active" }]}
      assignments={[{ date: "2026-10-19", playerId: "d", gameId: "149", slotId: "C1", locked: false }]} />);
    expect(screen.getByText("@SEA")).toBeTruthy();
    expect(screen.queryByText(/DET$/)).toBeNull();
  });

  it("flags injured players with the injury icon and a red chip", () => {
    const hurt = { ...players[0], injury: { status: "DTD", label: "Day-to-Day", note: "Lower Body" } };
    render(<SlotWeekGrid dates={dates} slots={slots} assignments={assignments} games={games} players={[hurt, ...players.slice(1)]} roster={roster} onSelectPlayer={vi.fn()} />);
    expect(screen.getAllByAltText("Day-to-Day · Lower Body").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Sidney Crosby, C, 2026-10-19/ }).hasAttribute("data-injured")).toBe(true);
    expect(screen.getByRole("button", { name: /Nick Suzuki, C, 2026-10-19/ }).hasAttribute("data-injured")).toBe(false);
  });

  it("counts zero on Out bench and IR games, keeps their underlying projections, and counts day-to-day players", () => {
    // TJ 2026-11-16. Hughes (O) sits on the bench with a game; Hurt Guy (IR) is in the IR slot; Crosby is day-to-day.
    const out = (status: string, label: string) => ({ injury: { status, label, note: null } });
    const cast = [{ ...players[0], ...out("DTD", "Day-to-Day") }, players[1], { ...players[2], ...out("O", "Out") }, players[3], { ...players[4], ...out("IR", "Injured Reserve") }];
    const counted: Record<string, number> = { "a:1": 3, "b:2": 1, "b:4": 2 };
    const pointsFor = (playerId: string, gameId: string) => ({ expected: counted[`${playerId}:${gameId}`] ?? null, ifStarts: null });
    const injuredFor = vi.fn((playerId: string) => playerId === "c" || playerId === "i" ? { points: 2.9, basis: "line" as const } : null);
    const { container } = render(<SlotWeekGrid dates={dates} slots={slots} assignments={assignments} games={games} players={cast} roster={roster}
      pointsFor={pointsFor} injuredFor={injuredFor} onSelectPlayer={vi.fn()} />);
    const hughes = screen.getByRole("button", { name: /Jack Hughes, bench, has a game, 2026-10-19, Injured · not counted while he's listed Out: 2\.9 projected points this game\. It counts again once he's cleared\./ });
    expect(hughes.getAttribute("data-injury")).toBe("out");
    const value = within(hughes).getByText("0.0");
    expect(value.title).toContain("2.9 projected points");
    expect(value.hasAttribute("data-excluded")).toBe(true);
    expect(value.hasAttribute("data-tier")).toBe(false);
    expect(within(hughes).queryByLabelText("Bench game")).toBeNull();
    // The counted lineup keeps its own tiers (3 / 1 / 2), untouched by the excluded value; day-to-day stays counted.
    const crosby = screen.getByRole("button", { name: /Sidney Crosby, C, 2026-10-19/ });
    expect(crosby.getAttribute("data-injury")).toBe("caution");
    expect(within(crosby).getByText("3.0").getAttribute("data-tier")).toBe("high");
    const reserve = screen.getByRole("button", { name: /Hurt Guy, IR, has a game, 2026-10-19/ });
    expect(within(reserve).getByText("0.0").title).toContain("2.9 projected points");
    expect(container.querySelectorAll("[data-excluded]")).toHaveLength(2);
  });

  it("keeps a start with no projection in its slot and says why the points are unknown (TJ #331)", () => {
    const missing = { cause: "not_in_lineup" as const, short: "Not in latest line chart", text: "No line or pair in the latest line chart we have for PIT." };
    render(<SlotWeekGrid dates={dates} slots={slots} assignments={assignments} games={games} players={players} roster={roster}
      pointsFor={playerId => ({ expected: playerId === "a" ? null : 0, ifStarts: null })} missingFor={playerId => playerId === "a" ? missing : null} onSelectPlayer={vi.fn()} />);
    expect(within(screen.getByRole("button", { name: /Sidney Crosby, C, 2026-10-19/ })).getByText("—").getAttribute("title")).toBe(missing.text);
    expect(within(screen.getByRole("button", { name: /Nick Suzuki, C, 2026-10-19/ })).getByText("0.0")).toBeTruthy();
  });
});

describe("a streaming move in the day's cell (TJ #355)", () => {
  const timed = games.map(game => ({ ...game, startsAt: `${game.date}T23:00:00Z` }));
  const held = { date: dates[0], netGames: 0, netPoints: 0, totalGames: 0, totalPoints: 0, benched: [], gained: [], displaced: [], roster: ["c", "g"], netGoalieStarts: 0, totalGoalieStarts: 0, partial: [] as string[], totalPartial: [] as string[] };
  const show = (effectiveAt: string, assignments: PlanningAssignment[], move = {}, points?: Parameters<typeof SlotWeekGrid>[0]["pointsFor"], day = held, planDates = [dates[0]]) => { const plan: PlanGrid = { facts: { days: [day], drops: {}, plan: { games: 0, goalieStarts: 0, unknownStarts: [], points: 0, unpriced: [] }, hold: { games: 0, goalieStarts: 0, unknownStarts: [], points: 0, unpriced: [] }, partial: day.partial, assignments }, days: new Map([[dates[0], day]]),
      moves: new Map([[dates[0], [{ stepId: "s", spot: 0, playerId: "c", dropPlayerId: "b", effectiveAt, number: 1, limit: 3, claim: false, recheck: false, addedHere: false, widelyRostered: null, ...move }]]]), streamers: new Map([[dates[0], new Map([["c", 0]])]]), spots: 1, timeZone: "America/New_York", pointsLeague: true, partialText: ids => partialNetText(ids, id => players.find(player => player.id === id)!.name) };
    render(<SlotWeekGrid dates={planDates} slots={slots} assignments={assignments} games={timed} players={players} roster={roster} plan={plan} pointsFor={points} />); return document.querySelector("[data-move]")!; };
  const starts: PlanningAssignment[] = [{ date: dates[0], playerId: "c", gameId: "3", slotId: "C1", locked: false }];
  it("reads as a diff: who comes in and the opponent, who goes out, and which add it is; no ADD, DROP or time in the lines", () => {
    const cell = show(`${dates[0]}T11:00:00Z`, starts);
    expect(cell.textContent).toMatch(/^ADD 1\/3\+HughesvsBOS−Suzuki$/); expect(cell.getAttribute("title")).toBe("Add Jack Hughes vs BOS, drop Nick Suzuki, effective 7 AM. Streaming spot: add 1 of 3.");
  });
  it("says no drop, shows the ownership warning as an icon, and leaves out an unknown add limit", () => {
    expect(show(`${dates[0]}T11:00:00Z`, starts, { dropPlayerId: null, limit: null }).textContent).toMatch(/^ADD 1\+HughesvsBOSno drop$/); cleanup();
    const cell = show(`${dates[0]}T11:00:00Z`, starts, { widelyRostered: 82 }); expect(cell.textContent).toContain("⚠"); expect(cell.getAttribute("title")).toContain("82% rostered on Yahoo");
  });
  it("shows when the add takes effect too late for that day's game", () => {
    const early: PlanningAssignment[] = [{ date: dates[0], playerId: "a", gameId: "1", slotId: "C1", locked: false }];
    const cell = show(`${dates[0]}T23:30:00Z`, early); expect(cell.textContent).toContain("+Hughestoo late");
  });
  it("rates the added player's points like any other cell and says whose they are", () => {
    const two = [...starts, { date: dates[0], playerId: "a", gameId: "1", slotId: "C2", locked: false }, { date: dates[0], playerId: "b", gameId: "2", slotId: "G1", locked: false }] as PlanningAssignment[];
    const cell = show(`${dates[0]}T11:00:00Z`, two, {}, id => ({ expected: id === "c" ? 2.4 : id === "a" ? 4 : 5, ifStarts: null })), pill = cell.querySelector("[data-diff-points]")!;
    expect(pill.textContent).toBe("2.4"); expect(pill.firstElementChild!.getAttribute("data-tier")).toBe("low"); expect(pill.getAttribute("title")).toBe("Jack Hughes's projected points: 2.4");
    expect(cell.getAttribute("title")).toContain("Jack Hughes's projected points: 2.4"); cleanup();
    expect(show(`${dates[0]}T11:00:00Z`, starts, {}, () => ({ expected: null, ifStarts: null })).querySelector("[data-diff-points]")!.getAttribute("title")).toBe("Jack Hughes's projected points: unknown. No projection for this game.");
  });
  it("keeps Plan dates short, marks the turn of the month and explains Day and All", () => {
    show(`${dates[0]}T11:00:00Z`, starts, {}, undefined, held, ["2026-12-31", "2027-01-01", "2027-01-02"]);
    const columns = screen.getAllByRole("columnheader").slice(1);
    expect(columns.map(column => column.title)).toEqual(["Thu Dec 31", "Fri Jan 1", "Sat Jan 2"]);
    expect(columns.map(column => column.getAttribute("aria-label"))).toEqual(columns.map(column => column.title));
    expect(columns.map(column => column.querySelector("span:last-child")!.textContent)).toEqual(["31", "1 Jan", "2"]);
    const title = screen.getByRole("rowheader", { name: /^Change that day, then total so far \(starts · pts\)/ });
    expect(within(title).getByText("Day")).toBeTruthy();
    expect(within(title).getByText("All")).toBeTruthy();
    fireEvent.focus(screen.getByRole("button", { name: "About the lineup grid" }));
    expect(screen.getByRole("tooltip").textContent).toContain("Change that day, then total so far (starts · pts)");
  });
  it("prints whole Plan nets without a decimal and keeps fractions, signs and three-digit totals", () => {
    for (const [netPoints, totalPoints, day, all] of [[10, 20.7, "+10", "+20.7"], [-10, 120.7, "−10", "+120.7"], [0, -100, "0", "−100"]] as const) {
      show(`${dates[0]}T11:00:00Z`, starts, {}, undefined, { ...held, netPoints, totalPoints });
      const cell = screen.getByRole("rowheader", { name: /^Change that day/ }).closest("tr")!.querySelector("td")!;
      expect(Array.from(cell.children, line => line.querySelector(":scope > span:last-of-type")!.firstChild!.textContent)).toEqual([day, all]);
      cleanup();
    }
  });
  it("marks a day's net that leaves out an unprojected player's start, and names that player", () => {
    show(`${dates[0]}T11:00:00Z`, starts, {}, undefined, { ...held, partial: ["b"], totalPartial: ["b"] });
    const row = screen.getByRole("rowheader", { name: /^Change that day/ }).closest("tr")!, text = "Partial: leaves out starts with no projected points: Nick Suzuki";
    expect(within(row).getAllByText("*")).toHaveLength(3); expect(row.querySelector("td")!.title).toBe(text); expect(row.textContent).toContain(text); cleanup();
    show(`${dates[0]}T11:00:00Z`, starts); expect(screen.queryByText("*")).toBeNull();
  });
});

describe("room for the lineup (TJ #497)", () => {
  const show = (fit: boolean) => render(<SlotWeekGrid dates={dates} slots={slots} assignments={assignments} games={games} players={players} roster={roster} forecasts={forecasts} onSelectPlayer={vi.fn()} fit={fit} />);
  it("puts the bench and reserves on one line each, names them, and unfolds on request", () => {
    show(true);
    expect(screen.getByRole("table").hasAttribute("data-fit")).toBe(true);
    expect(screen.queryByRole("button", { name: /^Jack Hughes, bench/ })).toBeNull();
    expect(screen.getByTitle(/On the bench with a game: Jack Hughes/).textContent).toContain("1 sits"); expect(screen.getByText("1 in reserve: Guy")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show bench and reserves" }));
    expect(screen.getByRole("button", { name: /^Jack Hughes, bench, has a game, 2026-10-19/ })).toBeTruthy();
  });
  it("changes nothing without it, as on phones", () => { show(false); expect(screen.getByRole("table").hasAttribute("data-fit")).toBe(false); expect(screen.getByRole("button", { name: "Jack Hughes, bench, has a game, 2026-10-19" })).toBeTruthy(); });
});

describe("a skater ruled out of one game (P5-12)", () => {
  const TONIGHT = "2026-10-19", LATER = "2026-10-21", more = [...games, g("5", LATER, "PIT", "NYR", true), g("6", LATER, "NJD", "NYI", true)];
  const line = (playerId: string, gameId: string, appearanceProbability: number | null) => ({ playerId, gameId, appearanceProbability, issuedAt: "2026-10-19T12:00:00Z", limitations: [],
    stats: { GOALS: 0 }, conditioning: "unconditional" }) as unknown as GameForecast;
  const show = (rows: GameForecast[]) => render(<SlotWeekGrid dates={dates} slots={slots} games={more} players={players} roster={roster} forecasts={rows} today={TONIGHT} benchCapacity={2} onSelectPlayer={vi.fn()}
    assignments={[...assignments.filter(row => row.playerId !== "c"), { date: LATER, playerId: "a", gameId: "5", slotId: "C1", locked: false }]} pointsFor={() => ({ expected: 6, ifStarts: null })} />);
  const cell = (name: RegExp) => screen.getByRole("button", { name });
  it("shows 0.0 with the reason and source that night, and a warning on his later games, which keep their points", () => {
    show([line("a", "1", 0), line("a", "5", null), line("c", "3", 0), line("c", "6", null)]);
    const held = cell(/Sidney Crosby, C, 2026-10-19, Ruled out for this game, so he isn't counted\. Source: FORGE's forecast, forecast of Oct 19/);
    expect(within(held).getByText("0.0").hasAttribute("data-excluded")).toBe(true);
    const later = cell(/Sidney Crosby, C, 2026-10-21, Ruled out Oct 19\. Check his status before this game\./);
    expect(within(later).getByRole("img", { name: "Ruled out Oct 19. Check his status before this game." })).toBeTruthy();
    expect(later.textContent).toContain("6.0");
    const bench = cell(/Jack Hughes, bench, .*2026-10-19, Ruled out for this game/);
    expect([bench.textContent?.includes("Ruled out"), bench.getAttribute("data-bench")]).toEqual([true, "idle"]);
  });
  it("shows no mark for an unknown status, or once the line is corrected", () => {
    show([line("a", "1", null), line("a", "5", null), line("c", "3", null)]);
    expect(document.body.innerHTML).not.toMatch(/Ruled out|⚠/);
  });
});
