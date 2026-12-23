// @vitest-environment node
import { describe, expect, it } from "vitest";
import { compareOffer, type CompareInput, type Comparison } from "./compare";
import { countStarts } from "lib/rosterScheduleOptimizer/startCounts";
import type { ImpactRead } from "./read";

/** Seven synthetic days. Team A (BOS) gives Star for Team B's (NYR) Depth; every team plays every day. Points: G 3. */
const DAYS = [21, 22, 23, 24, 25, 26, 27].map(day => `2026-12-${day}`), NOW = "2026-12-21T14:00:00Z";
const people = [["1", "Star", "BOS", "C", 1], ["2", "Back", "BOS", "D", 0.1], ["3", "Depth", "NYR", "C", 0.2], ["4", "Useful", "NYR", "D", 0.4], ["5", "Free", "TOR", "C", 0.3]] as const;
type Setup = { missing?: Record<string, string[]>; started?: [string, string][]; forecastDates?: string[]; drop?: string[]; statuses?: Record<string, string>; listed?: boolean };
function input({ missing = {}, started = [], forecastDates = DAYS, drop = [], statuses = {}, listed = false }: Setup = {}): CompareInput {
  const read: ImpactRead = { asOf: NOW, from: DAYS[0], through: DAYS[6], edition: { status: "one", key: "a", from: NOW, to: NOW }, teams: ["BOS", "NYR", "TOR"], scheduleComplete: true, forecastDates, startChance: {},
    catalog: people.map(([id, name, team, position]) => ({ id, name, team, positions: [position], playerClass: "skater" })),
    games: DAYS.flatMap(date => ["BOS", "NYR", "TOR"].map(team => ({ date, team, status: "scheduled", startsAt: started.some(row => row[0] === date && row[1] === team) ? "2026-12-21T13:00:00Z" : `${date}T23:00:00Z` }))),
    perGame: Object.fromEntries(people.map(([id, name, , , goals]) => [id, Object.fromEntries(DAYS.filter(date => !missing[name]?.includes(date)).map(date => [date, { GOALS: goals }]))])) };
  const entered = (name: string) => ({ key: name, name, positions: people.find(row => row[1] === name)![3], status: statuses[name] ?? "active" });
  return { read, now: NOW, timeZone: "America/New_York", rules: { scoring: "points", metrics: [{ key: "G", weight: 3, direction: "higher" }] }, slots: { C: 1, D: 1 },
    teams: [{ id: "a", players: ["Star", "Back"].map(entered), capacity: 5, give: ["Star"], drop }, { id: "b", players: ["Depth", "Useful"].map(entered), capacity: 5, give: ["Depth"], drop: [] }],
    listed: listed ? [entered("Free")] : [], picks: {} };
}
const ready = (result: Comparison) => { if (result.status !== "ready") throw new Error(JSON.stringify(result)); return result; };
const impacts = (result: Comparison) => ready(result).teams.map(team => { if (team.blockedByPlayers || team.result.status !== "available") throw new Error(JSON.stringify(team)); return team.result.value; });
const lineupDates = (result: Comparison) => impacts(result).flatMap(impact => [impact.before, impact.after]).map(lineup => lineup.days.map(day => day.date));

describe("a traded player with no projection on a date", () => {
  it("leaves the date out for both teams, before and after, and names the date and player", () => {
    const result = compareOffer(input({ missing: { Star: [DAYS[2]], Depth: [DAYS[2], DAYS[4]] } })), kept = DAYS.filter((_, index) => index !== 2 && index !== 4);
    expect(ready(result)).toMatchObject({ asked: 7, dates: kept, skipped: [{ date: DAYS[2], reason: "player_unprojected", players: ["Star", "Depth"] }, { date: DAYS[4], reason: "player_unprojected", players: ["Depth"] }] });
    expect(lineupDates(result)).toEqual([kept, kept, kept, kept]);
    // Five dates of 3 × (0.2 − 1), and the mirror image: nothing from either left-out date.
    expect(impacts(result).map(impact => impact.meters[0].delta)).toEqual([expect.closeTo(-12), expect.closeTo(12)]);
    expect(impacts(result).flatMap(impact => impact.leftOut)).toEqual([]);
  });
  it("does the same for a player the visitor drops, so both teams keep one set of dates", () => {
    const setup = { missing: { Back: [DAYS[1]] } };
    expect(ready(compareOffer(input(setup))).dates).toEqual(DAYS);
    const result = compareOffer(input({ ...setup, drop: ["Back"] }));
    expect(ready(result).skipped).toEqual([{ date: DAYS[1], reason: "player_unprojected", players: ["Back"] }]);
    expect(new Set(lineupDates(result).map(String)).size).toBe(1);
  });
  it("keeps the date when that player couldn't have played: on reserve, or without a game", () => {
    expect(ready(compareOffer(input({ missing: { Star: [DAYS[1]] }, statuses: { Star: "IR" } }))).dates).toEqual(DAYS);
    const idle = input({ missing: { Star: [DAYS[1]] } });
    idle.read.games = idle.read.games.filter(game => !(game.team === "BOS" && game.date === DAYS[1]));
    expect(ready(compareOffer(idle)).dates).toEqual(DAYS);
  });
  it("keeps the date for a player who isn't in the trade, who is left out of both lineups by name", () => {
    const result = compareOffer(input({ missing: { Useful: [DAYS[1]] } }));
    expect(ready(result).dates).toEqual(DAYS);
    expect(impacts(result)[1].leftOut).toEqual([{ playerId: "4", date: DAYS[1] }]);
  });
  it("compares a listed free agent on the dates that are left", () => {
    const result = compareOffer(input({ missing: { Depth: [DAYS[1]], Free: [DAYS[1]] }, listed: true }));
    expect(impacts(result)[0].openSpot?.best).toMatchObject({ playerId: "5", starts: 6 });
  });
});

describe("too few dates left (TJ #437: half of the dates FORGE covers)", () => {
  it("still compares when a player's gaps take three of seven, and gives no result at four", () => {
    expect(ready(compareOffer(input({ missing: { Star: DAYS.slice(0, 3) } }))).dates).toHaveLength(4);
    expect(compareOffer(input({ missing: { Star: DAYS.slice(0, 4) } }))).toMatchObject({ status: "blocked", reason: "too_few_dates", asked: 7, covered: 7, skipped: DAYS.slice(0, 4).map(date => ({ date, players: ["Star"] })) });
  });
  it("never blocks for started games or dates beyond FORGE's range alone, and lists each", () => {
    const result = ready(compareOffer(input({ started: [[DAYS[0], "NYR"]], forecastDates: DAYS.slice(0, 2) })));
    expect(result).toMatchObject({ asked: 7, dates: [DAYS[1]], skipped: [{ date: DAYS[0], reason: "started" }, ...DAYS.slice(2).map(date => ({ date, reason: "no_forecast" }))] });
    expect(lineupDates(result)).toEqual(Array(4).fill([DAYS[1]]));
  });
  it("measures the half over the covered dates only: two gaps in four compare, three don't", () => {
    const setup = { started: [[DAYS[0], "NYR"]] as [string, string][], forecastDates: DAYS.slice(0, 5) };
    expect(ready(compareOffer(input({ ...setup, missing: { Star: [DAYS[0], DAYS[1], DAYS[2]] } }))).dates).toEqual([DAYS[3], DAYS[4]]);
    expect(compareOffer(input({ ...setup, missing: { Star: [DAYS[1], DAYS[2]], Depth: [DAYS[3]] } }))).toMatchObject({ status: "blocked", reason: "too_few_dates", asked: 7, covered: 4 });
  });
  it("counts a dropped player's gaps toward the half, for both teams (TJ #438)", () => {
    const missing = { Back: DAYS.slice(0, 4) };
    expect(ready(compareOffer(input({ missing }))).dates).toEqual(DAYS);
    expect(compareOffer(input({ missing, drop: ["Back"] }))).toMatchObject({ status: "blocked", reason: "too_few_dates", covered: 7 });
  });
  it("gives no result when every date drops out, or FORGE covers none of those left", () => {
    expect(compareOffer(input({ missing: { Star: DAYS } }))).toMatchObject({ status: "blocked", reason: "no_dates", skipped: DAYS.map(date => ({ date })) });
    expect(compareOffer(input({ started: [[DAYS[0], "BOS"]], forecastDates: [DAYS[0]] }))).toMatchObject({ status: "blocked", reason: "no_dates", covered: 0 });
    // The NHL is off on the last two dates; that leaves nothing projected to compare.
    const off = input({ started: [[DAYS[0], "BOS"]], forecastDates: [DAYS[0]] });
    off.read.games = off.read.games.filter(game => game.date < DAYS[5]);
    expect(compareOffer(off)).toMatchObject({ status: "blocked", reason: "no_dates", covered: 0 });
  });
  it("lists a date beyond FORGE's range even when neither roster plays", () => {
    const idle = input({ forecastDates: DAYS.slice(0, 5) });
    idle.read.games = idle.read.games.filter(game => game.date < DAYS[5] || game.team === "TOR");
    expect(ready(compareOffer(idle))).toMatchObject({ dates: DAYS.slice(0, 5), offDays: [], skipped: DAYS.slice(5).map(date => ({ date, reason: "no_forecast" })) });
  });
  it("sets NHL off-days apart from the game dates, postponed and cancelled games included (TJ, Dec 22)", () => {
    const week = input({ forecastDates: [DAYS[3]] });
    week.read.games = week.read.games.filter(game => game.date !== DAYS[0]).map(game => game.date === DAYS[1] ? { ...game, status: "postponed" } : game.date === DAYS[2] ? { ...game, status: "cancelled" } : game);
    const result = ready(compareOffer(week));
    expect(result).toMatchObject({ asked: 7, dates: [DAYS[3]], offDays: DAYS.slice(0, 3), skipped: DAYS.slice(4).map(date => ({ date, reason: "no_forecast" })) });
    expect(lineupDates(result)).toEqual(Array(4).fill([DAYS[3]]));
  });
  it("never calls a date an off-day on an incomplete schedule", () => {
    const week = input();
    week.read.scheduleComplete = false;
    week.read.games = week.read.games.filter(game => game.date !== DAYS[2]);
    expect(ready(compareOffer(week))).toMatchObject({ offDays: [], dates: DAYS.filter(date => date !== DAYS[2]), skipped: [{ date: DAYS[2], reason: "schedule_unconfirmed" }] });
  });
});

it("applies one lock rule to both teams: a started game on either roster leaves the date out of all four lineups", () => {
  const byA = compareOffer(input({ started: [[DAYS[0], "BOS"]] })), byB = compareOffer(input({ started: [[DAYS[0], "NYR"]] }));
  for (const result of [byA, byB]) {
    expect(ready(result).skipped).toEqual([{ date: DAYS[0], reason: "started" }]);
    expect(lineupDates(result)).toEqual(Array(4).fill(DAYS.slice(1)));
  }
  expect(impacts(byA)).toEqual(impacts(byB));
});

describe("starts, counted by RSO's own rule (TJ #342)", () => {
  type Chance = number | null | "confirmed";
  const chance = (value: Chance) => ({ confirmedStart: value === "confirmed", startProbability: value === "confirmed" ? 1 : value });
  /** Star's team also has these goalies, two dates each. */
  function withGoalies(goalies: Record<string, { team?: string; chances: [Chance, Chance] }>, slots = 1) {
    const week = input({ forecastDates: DAYS.slice(0, 2) });
    Object.entries(goalies).forEach(([name, { team = "BOS", chances }], index) => {
      const id = String(6 + index);
      week.read.catalog.push({ id, name, team, positions: ["G"], playerClass: "goalie" });
      week.read.perGame[id] = Object.fromEntries(chances.map((_, at) => [DAYS[at], { SAVES_GOALIE: 10 }]));
      week.read.startChance[id] = Object.fromEntries(chances.map((value, at) => [DAYS[at], chance(value)]));
      week.teams[0].players.push({ key: name, name, positions: "G", status: "active" });
    });
    week.slots = { C: 1, D: 1, G: slots };
    week.rules.metrics.push({ key: "SV", weight: 0.1, direction: "higher" });
    return week;
  }
  const before = (week: CompareInput) => { const [a] = ready(compareOffer(week)).teams; if (a.blockedByPlayers) throw new Error("blocked"); return a.starts.before!; };
  /** The same lineup through RSO's counter. */
  const rso = (goalies: Record<string, { team?: string; chances: [Chance, Chance] }>) => countStarts(Object.entries(goalies).flatMap(([name, { team = "BOS", chances }], index) => chances.map((value, at) =>
    ({ player: { id: String(6 + index), playerClass: "goalie" as const, teamAbbreviation: team }, game: { id: `${DAYS[at]}|${team}` }, forecast: chance(value) }))));
  it.each<[string, Record<string, { team?: string; chances: [Chance, Chance] }>, number, string[]]>([
    ["one goalie", { Tender: { chances: [0.6, 0.3] } }, 0.9, []],
    ["one goalie with an unknown chance keeps the part that is known", { Tender: { chances: [0.6, null] } }, 0.6, ["6"]],
    ["two teammates share one start", { Tender: { chances: [0.6, 0.3] }, Backup: { chances: [0.4, 0.7] } }, 2, []],
    ["two teammates adding up to more than one start conflict on that date", { Tender: { chances: [0.8, 0.5] }, Backup: { chances: [0.4, 0.5] } }, 1, ["6", "7"]],
    ["a confirmed starter leaves his teammate none", { Tender: { chances: ["confirmed", 0.5] }, Backup: { chances: [0.4, 0.5] } }, 2, []],
    ["goalies on two teams add up freely", { Tender: { chances: [0.8, 0.9] }, Other: { team: "NYR", chances: [0.9, 0.8] } }, 3.4, []],
  ])("%s", (_, goalies, known, unknown) => {
    const starts = before(withGoalies(goalies, 2)), expected = rso(goalies);
    // Summed in lineup order, so the total can differ in its last digit.
    expect(starts).toEqual({ ...expected, skaterGames: 4, goalieStarts: expect.closeTo(expected.goalieStarts, 9), confirmedStarts: expect.closeTo(expected.confirmedStarts, 9) });
    expect(starts.goalieStarts).toBeCloseTo(known);
    expect([...new Set(starts.unknown.map(key => key.split(":")[0]))]).toEqual(unknown);
  });
  it("keeps skater starts whole and splits a before-only lineup the same way", () => {
    const week = withGoalies({ Tender: { chances: [0.6, null] } });
    week.teams[0].capacity = null;
    const [a] = ready(compareOffer(week)).teams;
    expect(a.blockedByPlayers ? null : [a.starts.before!.skaterGames, a.starts.before!.goalieStarts, a.starts.after]).toEqual([4, 0.6, null]);
  });
});
