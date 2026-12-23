import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImpactRead } from "lib/tradeImpact/read";
import TradeAnalyzer from "./TradeAnalyzer";

const harness = vi.hoisted(() => ({ read: null as unknown as (from: string, through: string) => Promise<unknown>, calls: [] as unknown[][] }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: { id: "manager" }, isLoading: false }) }));
vi.mock("lib/tradeImpact/read", () => ({ readImpactData: (from: string, through: string, ...rest: unknown[]) => { harness.calls.push([from, through, ...rest]); return harness.read(from, through); } }));

const DAYS = ["2026-12-28", "2026-12-29"], NOW = "2026-12-28T14:00:00.000Z";
const people: [string, string, string, string[], Record<string, number>][] = [["1", "Star Center", "BOS", ["C"], { GOALS: 1, SHOTS_ON_GOAL: 4 }], ["2", "Back One", "BOS", ["D"], { GOALS: 0.1, SHOTS_ON_GOAL: 3 }],
  ["3", "Depth Center", "NYR", ["C"], { GOALS: 0.2, SHOTS_ON_GOAL: 2 }], ["4", "Useful Back", "NYR", ["D"], { GOALS: 0.4, SHOTS_ON_GOAL: 2 }], ["5", "Twin Name", "TOR", ["C"], { GOALS: 0.3, SHOTS_ON_GOAL: 2 }], ["6", "Twin Name", "EDM", ["C"], { GOALS: 0.3, SHOTS_ON_GOAL: 2 }]];
const data = (over: Partial<ImpactRead> = {}): ImpactRead => ({ asOf: NOW, from: DAYS[0], through: DAYS[1], edition: { status: "one", key: "a", from: "2026-12-28T10:16:00Z", to: "2026-12-28T10:37:00Z" },
  catalog: people.map(([id, name, team, positions]) => ({ id, name, team, positions, playerClass: "skater" })), teams: ["BOS", "EDM", "NYR", "TOR"], scheduleComplete: true,
  games: DAYS.flatMap(date => ["BOS", "NYR", "TOR", "EDM"].map(team => ({ date, team, startsAt: `${date}T23:00:00Z`, status: "scheduled" }))), forecastDates: DAYS,
  perGame: Object.fromEntries(people.map(([id, , , , stats]) => [id, Object.fromEntries(DAYS.map(date => [date, stats]))])), startChance: {}, ...over });
beforeEach(() => { harness.calls = []; harness.read = async () => data(); vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const change = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
function enter({ a = "Star Center | C | active\nBack One | D | active", b = "Depth Center | C | active\nUseful Back | D | active", limit = "2" } = {}) {
  render(<TradeAnalyzer />);
  change("Proposed effective date", DAYS[0]);
  for (const [team, roster] of [["Team A", a], ["Team B", b]]) {
    change(`${team} full before-roster`, roster); change(`${team} maximum total players`, limit);
    for (const type of ["C", "D"]) change(`${team} ${type} starting slots`, "1");
    for (const type of ["LW", "RW", "G", "F", "W", "UTIL"]) change(`${team} ${type} starting slots`, "0");
    for (const what of ["complete roster and ownership", "total-player limit", "starting slots"]) fireEvent.click(screen.getByLabelText(`I reviewed ${team}'s ${what}.`));
  }
  for (const name of ["Offer Star Center (C)", "Offer Depth Center (C)", "Offer Useful Back (D)"]) fireEvent.click(screen.getByLabelText(name));
  fireEvent.click(screen.getByRole("button", { name: "Preview offer" }));
  change("Point values, one per line", "G 3\nSOG 0.5"); change("Last date", DAYS[1]);
  fireEvent.click(screen.getByLabelText("Our league sets lineups daily."));
}
const compare = async (name = "Compare lineups") => { fireEvent.click(screen.getByRole("button", { name })); await waitFor(() => expect(screen.queryByText("Getting projections…")).toBeNull()); };
const team = (name: string) => screen.getByRole("region", { name: `${name} roster impact` });

describe("Trade Analyzer roster impact", () => {
  it("asks for projections only on Compare, with dates and nothing else", async () => {
    enter();
    expect(harness.calls).toEqual([]);
    await compare();
    expect(harness.calls).toHaveLength(1);
    expect(harness.calls[0].slice(0, 2)).toEqual(DAYS);
    expect(harness.calls[0]).toHaveLength(3);
    expect(harness.calls[0][2]).toBeInstanceOf(AbortSignal);
  });
  it("waits for a chosen drop on one team, shows the other, then updates without another request", async () => {
    enter();
    await compare();
    expect(within(team("Team A")).getByText(/Choose 1 more drop to see Team A's change\. The trade leaves 3 players and the limit is 2\. We never pick a drop for you\./)).toBeTruthy();
    expect(within(team("Team B")).getByText("+2.4 projected points")).toBeTruthy();
    expect(within(team("Team B")).getByText(/1 of 2 spots used after the trade, 1 open/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Drop Team A: Back One"));
    expect(within(team("Team A")).getByText("−6.0 projected points")).toBeTruthy();
    expect(within(team("Team A")).getByText("Back One: 2 → 0 (dropped)")).toBeTruthy();
    expect(harness.calls).toHaveLength(1);
  });
  it("shows the update's time and calls nothing a price", async () => {
    enter();
    await compare();
    expect(screen.getByText(/Projections: FORGE, updated Dec 28, 5:16 AM to 5:37 AM ET\./)).toBeTruthy();
    expect(screen.getByText(/This is the offer you entered, not a market price\./)).toBeTruthy();
  });
  it("stops on mixed editions", async () => {
    harness.read = async () => data({ edition: { status: "mixed", from: "2026-12-27T10:16:00Z", to: "2026-12-28T10:16:00Z" } });
    enter();
    await compare();
    expect(screen.getByText(/No comparison: these dates mix projections from different FORGE updates/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Team B roster impact" })).toBeNull();
  });
  it("hides the old result and says so when the projections changed between requests, until the visitor compares again", async () => {
    enter();
    await compare();
    harness.read = async () => data({ edition: { status: "one", key: "b", from: "2026-12-28T15:00:00Z", to: "2026-12-28T15:00:00Z" } });
    await compare();
    expect(screen.getByText(/The projections changed since your last comparison\. The new update is from Dec 28, 10:00 AM ET\./)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Team B roster impact" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compare with the new projections" }));
    expect(team("Team B")).toBeTruthy();
    expect(harness.calls).toHaveLength(2);
  });
  it("lets the visitor choose between two players with one name, and never adds a missing position itself", async () => {
    enter({ b: "Depth Center | C | active\nUseful Back | D | active\nTwin Name | C | active\nTwin Name |  | bench".replace("\nTwin Name |  | bench", ""), limit: "3" });
    await compare();
    const card = team("Team B");
    expect(within(card).getByText(/More than one player fits\. Choose one\./)).toBeTruthy();
    expect(within(card).queryByText(/projected points/)).toBeNull();
    // The unclear player is a bystander on Team B, so Team A still has a result.
    expect(within(team("Team A")).getByText(/projected points/)).toBeTruthy();
    fireEvent.change(within(card).getByLabelText("Which Twin Name?"), { target: { value: "6" } });
    expect(within(team("Team B")).getByText(/projected points/)).toBeTruthy();
    cleanup();
    enter({ b: "Depth Center | C | active\nUseful Back | D | active\nTwin Name |  | bench", limit: "3" });
    await compare();
    expect(within(team("Team B")).getByText(/Add this player's league positions\./)).toBeTruthy();
  });
  it("leaves out a date whose games have started, for both teams, and says why", async () => {
    harness.read = async () => data({ games: data().games.map(game => game.date === DAYS[0] && game.team === "NYR" ? { ...game, startsAt: "2026-12-28T13:00:00Z" } : game) });
    enter();
    await compare();
    expect(screen.getByText(/Not counted: Dec 28\. Games have started or finished, and this page can't see which lineup spots are locked\./)).toBeTruthy();
    expect(screen.getByText(/Comparing 1 of 2 NHL game dates, Dec 28 to Dec 29\./)).toBeTruthy();
    expect(within(team("Team B")).getByText("+1.2 projected points (partial)")).toBeTruthy();
    // Team A still needs a drop; its before-only total covers the same date and says so.
    expect(within(team("Team A")).getByText(/6\.8 projected points \(partial\), 2 skater starts\. Result covers 1 of 2 NHL game dates\./)).toBeTruthy();
  });
  it("shows categories without a total, unknown ratios as unknown, and weekly leagues as unsupported", async () => {
    enter();
    fireEvent.click(screen.getByLabelText("Our league sets lineups daily."));
    expect(screen.getByText(/Weekly lineups aren't supported yet\./)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Compare lineups" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Our league sets lineups daily."));
    change("Scoring", "categories"); change("Categories, one per line", "G\nSOG\nGAA");
    expect(screen.getByText('Say which way GAA counts: "GAA lower" or "GAA higher".')).toBeTruthy();
    change("Categories, one per line", "G\nSOG\nGAA lower");
    for (const name of ["Team A", "Team B"]) change(`Category that breaks ties for ${name}`, "G");
    await compare();
    const card = team("Team B");
    expect(within(card).getByRole("row", { name: "SOG 8.0 8.0 0.0" })).toBeTruthy();
    expect(within(card).getByText(/There is no overall score\./)).toBeTruthy();
    expect(within(card).getByText(/FORGE doesn't project GAA, so that category has no result\./)).toBeTruthy();
    expect(within(card).queryByText(/projected points/)).toBeNull();
  });
  it("shows the server's reason when projections can't be read", async () => {
    harness.read = async () => { throw new Error("FORGE projections are temporarily unavailable; try again shortly."); };
    enter();
    await compare();
    expect(screen.getByText(/temporarily unavailable; try again shortly/)).toBeTruthy();
    harness.read = async () => { throw new Error("Current read does not match this planning generation."); };
    await compare();
    expect(screen.getByText("Projections for these dates couldn't be loaded. Try again in a moment.")).toBeTruthy();
  });
  it("leaves a traded player's missing date out for both teams, names both, and marks every number partial", async () => {
    harness.read = async () => data({ perGame: { ...data().perGame, "3": { [DAYS[1]]: { GOALS: 0.2, SHOTS_ON_GOAL: 2 } } } });
    enter({ limit: "3" });
    await compare();
    expect(screen.getByText("Not counted: Dec 28. No projection for Depth Center. Left out for both teams, before and after.")).toBeTruthy();
    for (const [name, points] of [["Team A", "−3.0"], ["Team B", "+1.2"]]) {
      expect(within(team(name)).getByText("Result covers 1 of 2 NHL game dates.")).toBeTruthy();
      expect(within(team(name)).getByText(`${points} projected points (partial)`)).toBeTruthy();
    }
  });
  it("marks a before-only total partial when a rostered player or a scored stat has no projection, with every date covered", async () => {
    // Team A needs a drop, so only its before total shows. Back One isn't in the trade.
    const before = () => within(team("Team A")).getByText("Before the trade:").parentElement!.textContent;
    enter();
    await compare();
    expect(before()).toBe("Before the trade: 13.6 projected points, 4 skater starts.");
    cleanup();
    harness.read = async () => data({ perGame: { ...data().perGame, "2": { [DAYS[1]]: { GOALS: 0.1, SHOTS_ON_GOAL: 3 } } } });
    enter();
    await compare();
    expect(screen.getByText(/Comparing 2 NHL game dates, Dec 28 to Dec 29\./)).toBeTruthy();
    expect(before()).toBe("Before the trade: 11.8 projected points (partial), 3 skater starts.");
    expect(within(team("Team A")).getByText("No projection for Back One (Dec 28). Left out of both lineups, not counted as zero.")).toBeTruthy();
    change("Scoring", "categories"); change("Categories, one per line", "G\nSOG");
    for (const name of ["Team A", "Team B"]) change(`Category that breaks ties for ${name}`, "G");
    expect(before()).toBe("Before the trade: 3 skater starts (partial).");
    cleanup();
    harness.read = async () => data();
    enter();
    change("Point values, one per line", "G 3\nSOG 0.5\nL -1");
    await compare();
    expect(screen.getByText(/Comparing 2 NHL game dates, Dec 28 to Dec 29\./)).toBeTruthy();
    expect(before()).toBe("Before the trade: 13.6 projected points (partial), 4 skater starts.");
    expect(within(team("Team A")).getByText("FORGE doesn't project L, so points leave it out.")).toBeTruthy();
  });
  const week = (from: number, count: number) => Array.from({ length: count }, (_, index) => `2026-12-${from + index}`);
  /** Games on `playing`, projections on `projected`, for a window the visitor asks about. */
  const window = (days: string[], playing: string[], projected: string[], over: Partial<ImpactRead> = {}) => data({ from: days[0], through: days[days.length - 1], forecastDates: projected,
    games: playing.flatMap(date => data().games.slice(0, 4).map(game => ({ ...game, date, startsAt: `${date}T23:00:00Z` }))),
    perGame: Object.fromEntries(people.map(([id, , , , stats]) => [id, Object.fromEntries(projected.map(date => [date, stats]))])), ...over });
  async function compareWindow(days: string[], playing: string[], projected: string[], over: Partial<ImpactRead> = {}) {
    vi.setSystemTime(new Date(`${days[0]}T14:00:00Z`));
    harness.read = async () => window(days, playing, projected, { asOf: `${days[0]}T14:00:00.000Z`, ...over });
    enter({ limit: "3" });
    change("Proposed effective date", days[0]); change("Last date", days[days.length - 1]);
    await compare();
  }
  it("counts NHL game dates only, and names the off-days apart", async () => {
    const days = week(23, 7);
    await compareWindow(days, days.slice(3), days.slice(3, 5));
    expect(screen.getByText(/Comparing 2 of 4 NHL game dates, Dec 23 to Dec 29\./)).toBeTruthy();
    expect(screen.getByText("NHL off-days, not counted as game dates: Dec 23, Dec 24, and Dec 25.")).toBeTruthy();
    for (const name of ["Team A", "Team B"]) expect(within(team(name)).getByText("Result covers 2 of 4 NHL game dates; 2 are beyond FORGE's range; 3 off-days aren't counted.")).toBeTruthy();
  });
  it("isn't partial when every NHL game date is covered and the rest are off-days", async () => {
    const days = week(25, 4);
    await compareWindow(days, days.slice(1), days.slice(1));
    expect(within(team("Team B")).getByText("Result covers 3 of 3 NHL game dates; 1 off-day isn't counted.")).toBeTruthy();
    expect(within(team("Team B")).getByText("+3.6 projected points")).toBeTruthy();
    expect(screen.queryByText(/partial/)).toBeNull();
  });
  it("counts a date without games as a game date while the schedule isn't confirmed", async () => {
    const days = week(26, 3);
    await compareWindow(days, days.slice(1), days.slice(1), { scheduleComplete: false });
    expect(screen.getByText("Not counted: Dec 26. No NHL games are listed, but the schedule isn't confirmed.")).toBeTruthy();
    expect(within(team("Team B")).getByText("Result covers 2 of 3 NHL game dates.")).toBeTruthy();
    expect(within(team("Team B")).getByText("+2.4 projected points (partial)")).toBeTruthy();
  });
  const coloured = () => document.querySelectorAll("[data-change]").length;
  it("calls a result over fewer than half the game dates too early to judge, without colour and with every value kept (TJ, Dec 22)", async () => {
    const days = week(21, 7);
    // Three off-days leave four game dates. Half is enough; one is not.
    await compareWindow(days, days.slice(3), days.slice(3, 5));
    expect(coloured()).toBe(2);
    expect(screen.queryByText(/Too early/)).toBeNull();
    cleanup();
    await compareWindow(days, days.slice(3), days.slice(3, 4));
    for (const [name, points] of [["Team A", "−3.0"], ["Team B", "+1.2"]]) {
      expect(within(team(name)).getByText("Too early to judge: this covers 1 of 4 NHL game dates; 3 are beyond FORGE's range; 3 off-days aren't counted.")).toBeTruthy();
      expect(within(team(name)).getByText(`${points} projected points (partial)`)).toBeTruthy();
    }
    expect(coloured()).toBe(0);
    // Just under half of an odd number.
    cleanup();
    await compareWindow(days, days, days.slice(0, 3));
    expect(within(team("Team B")).getByText("Too early to judge: this covers 3 of 7 NHL game dates; 4 are beyond FORGE's range.")).toBeTruthy();
    expect(coloured()).toBe(0);
    change("Scoring", "categories"); change("Categories, one per line", "G\nSOG");
    for (const name of ["Team A", "Team B"]) change(`Category that breaks ties for ${name}`, "G");
    expect(within(team("Team B")).getByText(/^Too early to judge: this covers 3 of 7/)).toBeTruthy();
    expect(within(team("Team B")).getByRole("row", { name: "G 1.8 3.0 +1.2" })).toBeTruthy();
    expect(coloured()).toBe(0);
  });
  it("marks category changes partial too", async () => {
    harness.read = async () => data({ forecastDates: [DAYS[0]] });
    enter({ limit: "3" });
    change("Scoring", "categories"); change("Categories, one per line", "G\nSOG");
    for (const name of ["Team A", "Team B"]) change(`Category that breaks ties for ${name}`, "G");
    await compare();
    for (const name of ["Team A", "Team B"]) expect(within(team(name)).getByText("Category changes (partial)")).toBeTruthy();
    cleanup();
    harness.read = async () => data();
    enter({ limit: "3" });
    change("Scoring", "categories"); change("Categories, one per line", "G\nSOG");
    for (const name of ["Team A", "Team B"]) change(`Category that breaks ties for ${name}`, "G");
    await compare();
    expect(screen.queryByText(/partial/)).toBeNull();
  });
  it("shows skater starts and projected goalie starts apart, in the table, the changes and the before-only line", async () => {
    const goalie = { id: "7", name: "Net Minder", team: "BOS", positions: ["G"], playerClass: "goalie" } as const, base = data();
    const served = (second: number | null) => data({ catalog: [...base.catalog, { ...goalie, positions: ["G"] }], perGame: { ...base.perGame, "7": Object.fromEntries(DAYS.map(date => [date, { SAVES_GOALIE: 10 }])) }, startChance: { "7": { [DAYS[0]]: { confirmedStart: false, startProbability: 0.6 }, [DAYS[1]]: { confirmedStart: false, startProbability: second } } } });
    const roster = { a: "Star Center | C | active\nBack One | D | active\nNet Minder | G | active", limit: "4" };
    async function offerGoalie(second: number | null, limit = roster.limit) {
      harness.read = async () => served(second);
      enter({ ...roster, limit });
      for (const name of ["Team A", "Team B"]) change(`${name} G starting slots`, "1");
      for (const name of ["Team A", "Team B"]) fireEvent.click(screen.getByLabelText(`I reviewed ${name}'s starting slots.`));
      change("Point values, one per line", "G 3\nSOG 0.5\nSV 0.1");
    }
    await offerGoalie(0.3);
    fireEvent.click(screen.getByLabelText("Offer Net Minder (G)")); fireEvent.click(screen.getByRole("button", { name: "Preview offer" }));
    await compare();
    expect(within(team("Team A")).getByRole("row", { name: "Skater starts 4 4 0" })).toBeTruthy();
    expect(within(team("Team A")).getByRole("row", { name: "Projected goalie starts 0.9 0 −0.9" })).toBeTruthy();
    expect(within(team("Team A")).getByText("Net Minder: 0.9 → 0 projected goalie starts (traded away)")).toBeTruthy();
    expect(within(team("Team B")).getByRole("row", { name: "Projected goalie starts 0 0.9 +0.9" })).toBeTruthy();
    cleanup();
    await offerGoalie(null, "3");
    await compare();
    expect(within(team("Team A")).getByText("Before the trade:").parentElement!.textContent).toBe("Before the trade: 15.6 projected points, 4 skater starts and 0.6 projected goalie starts (partial).");
    expect(within(team("Team A")).getByText("Start chance not known for Net Minder (Dec 29). Left out of projected goalie starts.")).toBeTruthy();
    cleanup();
    await offerGoalie(null);
    fireEvent.click(screen.getByLabelText("Offer Net Minder (G)")); fireEvent.click(screen.getByRole("button", { name: "Preview offer" }));
    await compare();
    // RSO's reading: the known part, marked partial, and the goalie named.
    expect(within(team("Team A")).getByRole("row", { name: "Projected goalie starts 0.6 (partial) 0 −0.6 (partial)" })).toBeTruthy();
    expect(within(team("Team A")).getByText("Net Minder: 0.6 (partial) → 0 projected goalie starts (traded away)")).toBeTruthy();
    expect(within(team("Team B")).getByText("Start chance not known for Net Minder (Dec 29). Left out of projected goalie starts.")).toBeTruthy();
    cleanup();
    await offerGoalie(0.3, "3");
    await compare();
    expect(within(team("Team A")).getByText("Before the trade:").parentElement!.textContent).toBe("Before the trade: 15.6 projected points, 4 skater starts and 0.9 projected goalie starts.");
  });
  it("reads FORGE's blank goalie line as an unknown start chance, not a missing projection, on the row, the note and a skipped date (TJ #434)", async () => {
    const base = data(), blank = { SAVES_GOALIE: null }, chance = (startProbability: number | null) => ({ confirmedStart: false, startProbability });
    const goalieWeek = (days: (number | null)[]) => async () => data({ catalog: [...base.catalog, { id: "7", name: "Net Minder", team: "BOS", positions: ["G"], playerClass: "goalie" }],
      perGame: { ...base.perGame, "7": Object.fromEntries(DAYS.map((date, index) => [date, days[index] === null ? blank : { SAVES_GOALIE: 10 }])) }, startChance: { "7": Object.fromEntries(DAYS.map((date, index) => [date, chance(days[index])])) } });
    const open = async (days: (number | null)[], offered = false) => { cleanup(); harness.read = goalieWeek(days); enter({ a: "Star Center | C | active\nBack One | D | active\nNet Minder | G | active", limit: "4" });
      for (const name of ["Team A", "Team B"]) change(`${name} G starting slots`, "1");
      for (const name of ["Team A", "Team B"]) fireEvent.click(screen.getByLabelText(`I reviewed ${name}'s starting slots.`));
      change("Point values, one per line", "G 3\nSOG 0.5\nSV 0.1");
      if (offered) { fireEvent.click(screen.getByLabelText("Offer Net Minder (G)")); fireEvent.click(screen.getByRole("button", { name: "Preview offer" })); }
      await compare(); };
    await open([0.6, null]);
    expect(within(team("Team A")).getByRole("row", { name: "Projected goalie starts 0.6 (partial) 0.6 (partial) 0" })).toBeTruthy();
    expect(within(team("Team A")).getByText("Start chance not known for Net Minder (Dec 29), so there's no projection. Left out of both lineups and of projected goalie starts, not counted as zero.")).toBeTruthy();
    expect(screen.queryByText(/No projection for Net Minder/)).toBeNull();
    await open([0.6, null], true);
    expect(screen.getByText("Not counted: Dec 29. Start chance not known for Net Minder. Left out for both teams, before and after.")).toBeTruthy();
  });
  it("shows goalie starts to two decimals, and never a small chance as nothing", async () => {
    const base = data(), days = [0.95, 0.004];
    harness.read = async () => data({ catalog: [...base.catalog, { id: "7", name: "Net Minder", team: "BOS", positions: ["G"], playerClass: "goalie" }], perGame: { ...base.perGame, "7": Object.fromEntries(DAYS.map(date => [date, { SAVES_GOALIE: 10 }])) },
      startChance: { "7": { [DAYS[0]]: { confirmedStart: false, startProbability: days[0] } , [DAYS[1]]: { confirmedStart: false, startProbability: 0 } } } });
    const open = async () => { cleanup(); enter({ a: "Star Center | C | active\nBack One | D | active\nNet Minder | G | active", limit: "4" });
      for (const name of ["Team A", "Team B"]) change(`${name} G starting slots`, "1");
      for (const name of ["Team A", "Team B"]) fireEvent.click(screen.getByLabelText(`I reviewed ${name}'s starting slots.`));
      change("Point values, one per line", "G 3\nSOG 0.5\nSV 0.1"); fireEvent.click(screen.getByLabelText("Offer Net Minder (G)")); fireEvent.click(screen.getByRole("button", { name: "Preview offer" })); await compare(); };
    await open();
    expect(within(team("Team A")).getByRole("row", { name: "Projected goalie starts 0.95 0 −0.95" })).toBeTruthy();
    days[0] = 0.004;
    await open();
    expect(within(team("Team A")).getByRole("row", { name: "Projected goalie starts under 0.01 0 −<0.01" })).toBeTruthy();
  });
  it("gives no number when no date is left, and still names the dates and player", async () => {
    harness.read = async () => data({ perGame: { ...data().perGame, "3": {} } });
    enter();
    await compare();
    expect(screen.getByText("No result: none of these dates can be compared.")).toBeTruthy();
    expect(screen.getByText("Not counted: Dec 28 and Dec 29. No projection for Depth Center. Left out for both teams, before and after.")).toBeTruthy();
    expect(screen.queryByText(/projected points/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Team B roster impact" })).toBeNull();
  });
  it("says how many of all the dates a result covers and how many are beyond FORGE's range", async () => {
    const days = [...DAYS, "2026-12-30", "2026-12-31"];
    harness.read = async () => data({ through: days[3], games: days.flatMap(date => data().games.slice(0, 4).map(game => ({ ...game, date, startsAt: `${date}T23:00:00Z` }))),
      perGame: { ...data().perGame, "3": { [DAYS[1]]: { GOALS: 0.2, SHOTS_ON_GOAL: 2 } } } });
    enter({ limit: "3" });
    change("Last date", days[3]);
    await compare();
    expect(screen.getByText(/Comparing 1 of 4 NHL game dates, Dec 28 to Dec 31\./)).toBeTruthy();
    expect(screen.getByText("Not counted: Dec 30 and Dec 31. FORGE has no projections for those dates yet.")).toBeTruthy();
    for (const [name, points] of [["Team A", "−3.0"], ["Team B", "+1.2"]]) {
      expect(within(team(name)).getByText("Too early to judge: this covers 1 of 4 NHL game dates; 2 are beyond FORGE's range.")).toBeTruthy();
      expect(within(team(name)).getByText(`${points} projected points (partial)`)).toBeTruthy();
    }
  });
  it("gives no number when fewer than half the covered dates are left", async () => {
    const days = [...DAYS, "2026-12-30"], star = { GOALS: 1, SHOTS_ON_GOAL: 4 };
    harness.read = async () => data({ through: days[2], forecastDates: days, games: days.flatMap(date => data().games.slice(0, 4).map(game => ({ ...game, date, startsAt: `${date}T23:00:00Z` }))),
      perGame: { ...Object.fromEntries(people.map(([id, , , , stats]) => [id, Object.fromEntries(days.map(date => [date, stats]))])), "1": { [days[0]]: star } } });
    enter();
    change("Last date", days[2]);
    await compare();
    expect(screen.getByText("No result: a traded or dropped player has no projection on 2 of the 3 dates that could be compared. That's more than half.")).toBeTruthy();
    expect(screen.queryByText(/projected points/)).toBeNull();
  });
  it("lets no name, roster, limit, scoring or saved account value leave the tab through the real read", async () => {
    const { readImpactData } = await vi.importActual<typeof import("lib/tradeImpact/read")>("lib/tradeImpact/read"), sent: string[] = [];
    const record = (...args: unknown[]) => { sent.push(JSON.stringify(args, (_, value) => value instanceof Headers ? [...value] : value)); return Promise.reject(new Error("offline")); };
    vi.stubGlobal("fetch", vi.fn(record));
    vi.stubGlobal("XMLHttpRequest", vi.fn(() => { throw new Error("no other request is expected"); }));
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: vi.fn((...args: unknown[]) => { void record(...args).catch(() => {}); return true; }) });
    localStorage.setItem("fhfh:rso:workspace:v1:manager", JSON.stringify({ league: "465.l.12345", team: "Secret Squad" }));
    harness.read = (from, through) => readImpactData(from, through, new AbortController().signal);
    try {
      enter();
      change("Free agents to compare (optional)", "Listed Person | LW");
      await compare();
      const planning = sent.filter(row => row.includes("roster-schedule-optimizer"));
      expect(planning).toHaveLength(1);
      const url = new URL(JSON.parse(planning[0])[0], "https://example.test");
      expect(Object.fromEntries(url.searchParams)).toEqual({ seasonId: "20262027", startDate: DAYS[0], endDate: DAYS[1], timeZone: "America/New_York" });
      for (const row of sent) expect(decodeURIComponent(row)).not.toMatch(/Star Center|Back One|Depth Center|Useful Back|Listed Person|SOG|465\.l|Secret|manager/i);
    } finally { vi.unstubAllGlobals(); localStorage.clear(); Reflect.deleteProperty(navigator, "sendBeacon"); }
  });
  it("shows a change that matches the two rounded totals beside it", async () => {
    // Team B: 7.6 to 9.88 is 2.28, but 7.6 and 9.9 are on screen.
    harness.read = async () => data({ perGame: { ...data().perGame, "1": Object.fromEntries(DAYS.map(date => [date, { GOALS: 0.98, SHOTS_ON_GOAL: 4 }])) } });
    enter();
    await compare();
    expect(within(team("Team B")).getByText("7.6 before, 9.9 after")).toBeTruthy();
    expect(within(team("Team B")).getByText("+2.3 projected points")).toBeTruthy();
  });
  it("names the free agent the visitor listed for an open spot, outside the result", async () => {
    enter();
    change("Free agents to compare (optional)", "Twin Name | C\nBack One | D");
    await compare();
    const listed = screen.getByText("Free agents we couldn't match").parentElement!;
    fireEvent.change(within(listed).getByLabelText("Which Twin Name?"), { target: { value: "5" } });
    expect(within(team("Team B")).getByText(/Best free agent you listed for an open spot: Twin Name, 0\.0 projected points\. Not included above\./)).toBeTruthy();
    expect(within(team("Team B")).getByText("+2.4 projected points")).toBeTruthy();
  });
});
