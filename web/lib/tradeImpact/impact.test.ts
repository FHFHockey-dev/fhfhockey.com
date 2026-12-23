// @vitest-environment node
import { describe, expect, it } from "vitest";
import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import { rosterImpact, type ImpactInput, type ImpactSide, type TeamImpact } from "./impact";
import { matchPlayers, type CatalogPlayer, type EnteredPlayer } from "./match";
import type { ImpactMetric, ImpactPlayer } from "./types";
import { comparableDates, forecastEdition } from "./window";

/** Synthetic: every team plays on both days unless a test says otherwise. Points: G 3, SOG 0.5, W 4, GA -1. */
const DAYS = ["2026-12-28", "2026-12-29"], TEAMS = ["BOS", "NYR", "TOR"];
const metric = (key: string, weight = 1, direction: "higher" | "lower" = "higher"): ImpactMetric => ({ key, weight, direction });
const POINTS = [metric("G", 3), metric("SOG", 0.5), metric("W", 4), metric("GA", -1)];
const skater = (id: string, eligibility = "C", team = "BOS", status: ImpactPlayer["status"] = "active"): ImpactPlayer => ({ id, name: id, team, eligibility, status });
const line = (g: number, sog: number) => ({ G: g, SOG: sog }), net = (w: number, ga: number, sv: number | null = 27, min = 60) => ({ W: w, GA: ga, SV: sv, SA: sv === null ? null : sv + ga, MIN: min });
type Lines = Record<string, Record<string, number | null> | null>;
function input(a: Partial<ImpactSide>, b: Partial<ImpactSide>, lines: Lines, { metrics = POINTS, scoring = "points" as "points" | "categories", slots = { C: 1, D: 1, G: 1 } as Record<string, number>, listed = [] as ImpactPlayer[], missing = [] as string[] } = {}): ImpactInput {
  const perGame = Object.fromEntries(Object.entries(lines).flatMap(([id, stats]) => stats ? [[id, Object.fromEntries(DAYS.filter(date => !missing.includes(`${id}|${date}`)).map(date => [date, stats]))]] : []));
  const side = (id: string, value: Partial<ImpactSide>): ImpactSide => ({ id, players: [], capacity: 20, give: [], drop: [], ...value });
  return { league: { rules: { scoring, metrics }, slots: expandActiveSlots(slots).activeSlots, schedule: { teams: TEAMS, games: DAYS.flatMap(date => TEAMS.map(team => ({ date, team }))) } },
    rates: { source: "FORGE", from: DAYS[0], through: DAYS[1], perStart: {}, perGame, leaveOutMissing: true }, sides: [side("a", a), side("b", b)], listed };
}
const value = (result: ReturnType<typeof rosterImpact>[number]): TeamImpact => { if (result.status !== "available") throw new Error(JSON.stringify(result.issues)); return result.value; };
const meter = (impact: TeamImpact, key: string) => impact.meters.find(row => row.metric === key)!;

describe("uneven trades", () => {
  const lines = { star: line(1, 4), depth: line(0.2, 2), wing: line(0.4, 2), back: line(0.1, 3), free: line(0.5, 2) };
  const a = { players: [skater("star"), skater("back", "D")], give: ["star"] }, b = { players: [skater("depth"), skater("wing", "D")], give: ["depth", "wing"] };
  it("compares both teams' whole lineups, with the starts each player gains and loses", () => {
    const [mine, theirs] = rosterImpact(input(a, b, lines)).map(value);
    // Before: star 5.0 + back 1.8 a day. After: depth 1.6 + wing 2.2 (bumps back from D).
    expect(meter(mine, "FP")).toMatchObject({ before: expect.closeTo(13.6), after: expect.closeTo(7.6), delta: expect.closeTo(-6) });
    expect(mine.changes).toEqual([{ playerId: "back", before: 2, after: 0, why: "moved" }, { playerId: "star", before: 2, after: 0, why: "traded_away" },
      { playerId: "depth", before: 0, after: 2, why: "traded_in" }, { playerId: "wing", before: 0, after: 2, why: "traded_in" }]);
    expect(theirs.starts).toEqual({ before: 4, after: 2 });
    expect(meter(theirs, "FP").delta).toBeCloseTo(10 - 7.6);
  });
  it("gives no result until the visitor picks every drop, names none, and still reads the other team", () => {
    const full = rosterImpact(input({ ...a, capacity: 2 }, { ...b, capacity: 2 }, lines));
    expect(full[0]).toMatchObject({ status: "unavailable", issues: [{ code: "drops_needed", count: 1, after: 3, limit: 2 }], before: { usable: 4 } });
    expect(JSON.stringify((full[0] as any).issues)).not.toMatch(/back|depth|wing/);
    expect(full[1].status).toBe("available");
    const [mine] = rosterImpact(input({ ...a, capacity: 2, drop: ["back"] }, { ...b, capacity: 2 }, lines));
    expect(value(mine).space).toEqual({ limit: 2, before: 2, after: 2, open: 0 });
  });
  it("shows an open spot and the best listed free agent for it, outside the result", () => {
    const side = { ...b, capacity: 2 }, without = value(rosterImpact(input(a, side, lines))[1]);
    const impact = value(rosterImpact(input(a, side, lines, { listed: [skater("free", "D"), skater("star"), skater("ghost", "D")] }))[1]);
    expect(impact.space.open).toBe(1);
    expect(impact.openSpot).toEqual({ best: { playerId: "free", metric: "FP", delta: expect.closeTo(5), starts: 2 }, skipped: [{ playerId: "star", reason: "on_a_roster" }, { playerId: "ghost", reason: "no_projection" }] });
    expect([impact.after, impact.meters]).toEqual([without.after, without.meters]);
    expect(without.openSpot).toBeNull();
  });
  it("asks for the roster limit and rejects an offer that doesn't fit the rosters", () => {
    expect(rosterImpact(input({ ...a, capacity: null }, b, lines))[0]).toMatchObject({ status: "unavailable", issues: [{ code: "limit_unknown" }] });
    for (const bad of [{ ...a, give: ["depth"] }, { ...a, drop: ["star"] }, { ...a, give: ["star", "star"] }]) expect(rosterImpact(input(bad, b, lines))[0]).toMatchObject({ issues: [{ code: "bad_offer" }] });
    expect(rosterImpact(input({ ...a, players: [...a.players, skater("depth")] }, b, lines))[1]).toMatchObject({ issues: [{ code: "bad_offer" }] });
  });
});

describe("goalie for skater", () => {
  const players = { a: [skater("center"), skater("goalie", "G")], b: [skater("other"), skater("otherGoalie", "G", "TOR")] };
  const lines = { center: line(1, 2), goalie: net(0.5, 1.5), other: line(0.5, 2), otherGoalie: net(0.6, 2) };
  it("leaves the crease empty on one side and seats only one goalie on the other", () => {
    const [mine, theirs] = rosterImpact(input({ players: players.a, give: ["goalie"] }, { players: players.b, give: ["other"] }, lines)).map(value);
    expect(mine.after.days.every(day => day.starters.every(start => start.playerId !== "goalie"))).toBe(true);
    expect(meter(mine, "FP").delta).toBeCloseTo(-1); // 0.5 a day in the net; the incoming center never beats the one kept
    expect(theirs.starts).toEqual({ before: 4, after: 2 });
  });
  it("pools ratios from their parts over the lineup's own starts, lower being better for GAA", () => {
    const metrics = [metric("G"), metric("SV%"), metric("GAA", 1, "lower")];
    const [mine] = rosterImpact(input({ players: players.a, give: ["goalie"], priority: "G" }, { players: players.b, give: ["otherGoalie"], priority: "G" }, { ...lines, goalie: net(0.5, 1, 14, 30) }, { scoring: "categories", metrics })).map(value);
    expect(meter(mine, "GAA")).toEqual({ metric: "GAA", direction: "lower", ratio: true, before: 2, after: 2, delta: 0 });
    expect(meter(mine, "SV%").before).toBeCloseTo(28 / 30);
    expect(meter(mine, "SV%").after).toBeCloseTo(54 / 58);
  });
  it("leaves a ratio without a value when there are no minutes or a part is missing, and keeps the rest", () => {
    const metrics = [metric("G"), metric("W"), metric("SV%"), metric("GAA", 1, "lower")], options = { scoring: "categories" as const, metrics };
    const a = { players: players.a, give: ["goalie"], priority: "G" }, b = { players: players.b, give: ["other"], priority: "G" };
    const [mine, theirs] = rosterImpact(input(a, b, { ...lines, otherGoalie: net(0.6, 2, null) }, options)).map(value);
    expect(meter(mine, "GAA")).toMatchObject({ before: 1.5, after: null, delta: null });
    expect(meter(theirs, "SV%")).toMatchObject({ before: null, delta: null });
    expect(meter(theirs, "GAA").before).toBe(2);
    expect(meter(theirs, "W").before).toBeCloseTo(1.2);
  });
  it("needs a counted category to choose between lineups, never a ratio", () => {
    const options = { scoring: "categories" as const, metrics: [metric("G"), metric("GAA", 1, "lower")] };
    for (const priority of [undefined, "GAA", "HIT"]) expect(rosterImpact(input({ players: players.a, give: ["center"], priority }, { players: players.b, give: ["other"], priority: "G" }, lines, options))[0]).toMatchObject({ issues: [{ code: "priority_needed" }] });
  });
});

describe("partial evidence", () => {
  const a = { players: [skater("center"), skater("second", "C/D"), skater("back", "D")], give: ["center"] }, b = { players: [skater("other")], give: ["other"] };
  const lines = { center: line(1, 2), second: line(0.5, 2), back: line(0.1, 1), other: line(0.8, 2) };
  it("leaves an unprojected bystander out of both lineups and names the dates, never as zero", () => {
    const impact = value(rosterImpact(input(a, b, lines, { missing: ["back|2026-12-29"] }))[0]);
    expect(impact.leftOut).toEqual([{ playerId: "back", date: "2026-12-29" }]);
    for (const lineup of [impact.before, impact.after]) expect(lineup.days[1].starters.map(row => row.playerId)).not.toContain("back");
  });
  it("gives neither team a result when a traded player has no projection on a date, and names that date", () => {
    for (const result of rosterImpact(input(a, b, lines, { missing: ["other|2026-12-28"] }))) expect(result).toMatchObject({ status: "unavailable", issues: [{ code: "missing_projection", playerId: "other", date: "2026-12-28" }] });
  });
  it("blocks only the team whose dropped player has no projection", () => {
    const [mine, theirs] = rosterImpact(input({ ...a, drop: ["back"] }, b, lines, { missing: ["back|2026-12-28"] }));
    expect(mine).toMatchObject({ issues: [{ code: "missing_projection", playerId: "back", date: "2026-12-28" }] });
    expect(theirs.status).toBe("available");
  });
  it("measures replacement only against listed free agents, and withholds it for one without a full projection", () => {
    const run = (listed: ImpactPlayer[], missing: string[] = []) => value(rosterImpact(input(a, b, { ...lines, free: line(0.6, 2) }, { listed, missing }))[0]).replacement.find(row => row.incoming)!.positions;
    expect(run([])).toMatchObject({ status: "unavailable", reasons: ["no_listed_free_agents"] });
    expect(run([skater("free")])).toMatchObject({ status: "available", value: [{ slot: "C", available: 1, benchmarks: { status: "available", value: [{ alternativeId: "free", aboveReplacement: expect.closeTo(1.2) }] } }] });
    expect(run([skater("free")], ["free|2026-12-28"])).toMatchObject({ value: [{ benchmarks: { status: "unavailable", reasons: ["missing_per_start_stats", "free", "2026-12-28"] } }] });
  });
});

describe("dates and locks", () => {
  const game = (date: string, team: string, startsAt: string | null, status = "scheduled") => ({ date, team, startsAt, status });
  const run = (games: ReturnType<typeof game>[], asOf = "2026-12-28T20:00:00Z") => comparableDates({ from: "2026-12-28", through: "2026-12-30", asOf, timeZone: "America/New_York", teams: new Set(["BOS", "NYR"]), games,
    forecastDates: new Set(["2026-12-28", "2026-12-29"]), scheduleComplete: true });
  it("counts today until the first game of either roster starts, then leaves the date out for everyone", () => {
    const games = [game("2026-12-28", "BOS", "2026-12-28T20:00:00.001Z"), game("2026-12-28", "NYR", "2026-12-29T00:00:00Z")];
    expect(run(games)).toEqual({ dates: ["2026-12-28"], offDays: ["2026-12-29", "2026-12-30"], skipped: [] });
    expect(run(games, "2026-12-28T20:00:00.001Z").skipped).toEqual([{ date: "2026-12-28", reason: "started" }]);
    // A game neither roster is in locks nobody here.
    expect(run([game("2026-12-28", "TOR", "2026-12-28T18:00:00Z"), games[1]]).skipped).toEqual([]);
  });
  it("gives no result for a date whose start time it can't know, or that has no forecast", () => {
    expect(run([game("2026-12-28", "BOS", null), game("2026-12-29", "BOS", null), game("2026-12-30", "BOS", "2026-12-31T00:00:00Z")]).skipped)
      .toEqual([{ date: "2026-12-28", reason: "start_unknown" }, { date: "2026-12-30", reason: "no_forecast" }]);
  });
  it("ignores postponed games and leaves out past dates", () => {
    expect(run([game("2026-12-28", "BOS", "2026-12-28T18:00:00Z", "postponed")])).toEqual({ dates: [], offDays: ["2026-12-28", "2026-12-29", "2026-12-30"], skipped: [] });
    expect(run([game("2026-12-28", "TOR", null)], "2026-12-29T20:00:00Z").skipped).toEqual([{ date: "2026-12-28", reason: "started" }]);
  });
});

describe("one forecast edition", () => {
  const row = (date: string, issuedAt: string, modelVersion: string | null = "v1", revisionId = `run-${date}`) => ({ date, issuedAt, modelVersion, revisionId });
  const morning = [row("2026-12-28", "2026-12-28T10:16:00Z"), row("2026-12-29", "2026-12-28T10:37:00Z")];
  it("treats one morning's runs as one edition, with its first and last time", () => {
    expect(forecastEdition(morning)).toMatchObject({ status: "one", from: "2026-12-28T10:16:00Z", to: "2026-12-28T10:37:00Z" });
  });
  it("calls two update days, two model versions or an unknown version mixed", () => {
    for (const other of [row("2026-12-30", "2026-12-27T10:16:00Z"), row("2026-12-30", "2026-12-28T10:16:00Z", "v2"), row("2026-12-30", "2026-12-28T10:16:00Z", null)]) expect(forecastEdition([...morning, other]).status).toBe("mixed");
    expect(forecastEdition([]).status).toBe("none");
  });
  it("changes its key when any run changes, and not with row order", () => {
    const key = (rows: typeof morning) => { const edition = forecastEdition(rows); return edition.status === "one" ? edition.key : null; };
    expect(key([...morning].reverse())).toBe(key(morning));
    expect(key([morning[0], { ...morning[1], revisionId: "rerun" }])).not.toBe(key(morning));
  });
});

describe("matching names", () => {
  const known = (id: string, name: string, positions: string[], team: string | null = "BOS"): CatalogPlayer => ({ id, name, team, positions, playerClass: positions.includes("G") ? "goalie" : "skater" });
  const catalog = [known("1", "Sebastian Aho", ["C"], "CAR"), known("2", "Sebastian Aho", ["D"], "NYI"), known("3", "Matt Murray", ["G"], "TOR"), known("4", "Free Agent", ["C"], null), known("5", "Twin Name", ["C"]), known("6", "Twin Name", ["LW", "C"])];
  const entered = (name: string, positions: string, status = "active"): EnteredPlayer => ({ key: name + positions, name, positions, status });
  const one = (player: EnteredPlayer, picks = {}) => matchPlayers([player], catalog, picks);
  it("matches an exact name with an overlapping position, and keeps the entered league positions", () => {
    expect([...one(entered(" sebastian  AHO", "C/LW")).matched.values()]).toEqual([{ id: "1", name: "Sebastian Aho", team: "CAR", eligibility: "C/LW", status: "active" }]);
    expect([...one(entered("Sebastian Aho", "D")).matched.values()][0].id).toBe("2");
  });
  it.each([["Sebastian Aho", "", "active", "position_missing", 2], ["Sebastian Aho", "G", "active", "position_differs", 2], ["Seb Aho", "C", "active", "not_found", 0], ["Twin Name", "C", "active", "several", 2],
    ["Matt Murray", "Goal", "active", "position_invalid", 1], ["Matt Murray", "G", "", "status_unknown", 1], ["Free Agent", "C", "active", "no_team", 1]])("asks about %s (%s, %s): %s", (name, positions, status, reason, options) => {
    const { matched, unclear } = one(entered(name, positions, status));
    expect([matched.size, unclear[0].reason, unclear[0].options.length]).toEqual([0, reason, options]);
  });
  it("uses the visitor's own answers, and never one player twice", () => {
    const twin = entered("Twin Name", "C"), missing = entered("Sebastian Aho", "");
    expect([...one(twin, { [twin.key]: { playerId: "6" } }).matched.values()][0].id).toBe("6");
    expect([...one(missing, { [missing.key]: { positions: "D" } }).matched.values()][0]).toMatchObject({ id: "2", eligibility: "D" });
    expect(matchPlayers([entered("Sebastian Aho", "C"), { ...entered("Sebastian Aho", "C/RW") }], catalog).unclear).toMatchObject([{ reason: "same_player" }]);
  });
});
