import { describe, expect, it } from "vitest";
import { buildTeamCategoryTotals, type TeamCategoryInputs } from "./teamCategoryTotals";

// Made-up data only. Expected numbers are worked by hand.
const now = new Date("2026-12-29T15:00:00Z");
const RUN = "run-own", OTHER = "run-other";
const BASE = { GOALS: 0.16, ASSISTS: 0.26, SHOTS_ON_GOAL: 1.6, PP_POINTS: 0.1, HITS: 1.2, BLOCKED_SHOTS: 0.8,
  PENALTY_MINUTES: 0.5, TIME_ON_ICE_PER_GAME: 16.6667 };
const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const player = (n: number, extra: Record<string, unknown> = {}) => ({ id: `p${n}`, nhlId: 1000 + n, nhlTeamId: 10, name: `Skater ${n}`,
  teamAbbreviation: "TOR", playerClass: "skater", eligiblePositions: ["C"], ...extra });
const game = (id: string, date: string, startsAt: string, extra: Record<string, unknown> = {}) => ({ id, date, startsAt,
  teamAbbreviation: "TOR", opponent: "MTL", home: true, status: "scheduled", ...extra });
const line = (n: number, gameId = "1", run = RUN, stats: Record<string, number | null> = {}, extra: Record<string, unknown> = {}) => ({
  playerId: `p${n}`, gameId, stats: { ...BASE, ...stats }, conditioning: "unconditional",
  allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false },
  revisionId: `forge-daily-bridge-v1:${run}`, issuedAt: "2026-12-29T10:00:00.000Z", issuedContext: { teamId: 10 }, ...extra });
const row = (n: number, gameId = 1, run = RUN, state: string | null = "projected_lineup", team = 10) => ({ run_id: run, game_id: gameId,
  player_id: 1000 + n, team_id: team, availability_state: state, availability_game_id: state ? String(gameId) : null });

/** The cases edit their made-up rows in place. */
type Editable<T> = { -readonly [K in keyof T]: T[K] extends readonly (infer Item)[] ? Item[] : T[K] };
function inputs(n = 18, change: Partial<Record<keyof TeamCategoryInputs, unknown>> = {}): Editable<TeamCategoryInputs> {
  return { now, players: ids(n).map(i => player(i)), games: [game("1", "2026-12-29", "2026-12-30T00:00:00Z")],
    forecasts: ids(n).map(i => line(i)), runRows: ids(n).map(i => row(i)),
    editions: [{ date: "2026-12-29", state: "current", issuedAt: "2026-12-29T10:00:00.000Z" }], ...change } as Editable<TeamCategoryInputs>;
}
const only = (input: TeamCategoryInputs) => buildTeamCategoryTotals(input).games[0];
const show = (result: ReturnType<typeof only>) => Object.fromEntries(Object.entries(result.categories)
  .map(([key, c]) => [key, [c.value, c.status, c.counted, c.expected]]));
describe("team category totals", () => {
  it("case 1: a full lineup from the game's own run gives all seven totals", () => {
    const result = only(inputs());
    expect(show(result)).toEqual({ G: [2.9, "total", 18, 18], A: [4.7, "total", 18, 18], SOG: [28.8, "total", 18, 18],
      PPP: [1.8, "total", 18, 18], HIT: [21.6, "total", 18, 18], BLK: [14.4, "total", 18, 18], PIM: [9, "total", 18, 18] });
    expect(result).toMatchObject({ gameId: 1, date: "2026-12-29", startsAt: "2026-12-30T00:00:00Z", teamId: 10, team: "TOR",
      opponent: "MTL", edition: { date: "2026-12-29", issuedAt: "2026-12-29T10:00:00.000Z", state: "current" }, ruledOut: [] });
  });

  it("case 2: one skater without a penalty-minute value makes only that category partial", () => {
    const data = inputs();
    data.forecasts[0].stats.PENALTY_MINUTES = null;
    expect(show(only(data))).toMatchObject({ PIM: [8.5, "partial", 17, 18], G: [2.9, "total", 18, 18] });
  });

  it("case 3: a lineup skater with no readable line is missing everywhere and keeps the total partial", () => {
    const data = inputs();
    data.forecasts.shift();
    expect(show(only(data))).toEqual({ G: [2.7, "partial", 17, 18], A: [4.4, "partial", 17, 18], SOG: [27.2, "partial", 17, 18],
      PPP: [1.7, "partial", 17, 18], HIT: [20.4, "partial", 17, 18], BLK: [13.6, "partial", 17, 18], PIM: [8.5, "partial", 17, 18] });
  });

  it("cases 4 and 5: a zero is a number, not a gap", () => {
    const data = inputs();
    data.forecasts[0].stats.PP_POINTS = 0;
    for (const item of data.forecasts) item.stats.HITS = 0;
    expect(show(only(data))).toMatchObject({ PPP: [1.7, "total", 18, 18], HIT: [0, "total", 18, 18] });
  });

  it("case 6: a category nobody has a value for is missing, never 0.0", () => {
    const data = inputs();
    for (const item of data.forecasts) item.stats.HITS = null;
    expect(show(only(data))).toMatchObject({ HIT: [null, "no_forecast", 0, 18] });
  });

  it("case 7: a skater out at run time is named, not summed and not expected", () => {
    const data = inputs();
    data.runRows[0].availability_state = "confirmed_out";
    data.forecasts[0] = line(1, "1", RUN, Object.fromEntries(Object.keys(BASE).map(key => [key, 0])), { appearanceProbability: 0 }) as never;
    const result = only(data);
    expect(show(result)).toMatchObject({ G: [2.7, "partial", 17, 17] });
    expect(result.ruledOut).toEqual([{ name: "Skater 1", when: "at_forecast" }]);
  });

  it("uses only a FORGE exclusion for the same run, team and game", () => {
    const data = inputs();
    data.runRows[0].availability_state = "confirmed_out";
    data.runRows[0].availability_game_id = "2";
    data.runRows.push(row(2, 1, OTHER, "confirmed_out"), row(3, 1, RUN, "confirmed_out", 11));
    const result = only(data);
    expect(show(result)).toMatchObject({ G: [2.9, "total", 18, 18] });
    expect(result.ruledOut).toEqual([]);
  });

  it("ignores reports even if supplied by a caller", () => {
    const data = inputs();
    const report = { gameId: 1, teamId: 10, playerId: 1001, dimension: "availability", value: "out", confirmed: true,
      evidenceId: "e", sourceKey: "s", sourceUrl: null, publishedAt: "2026-12-29T12:00:00Z", receivedAt: "2026-12-29T12:00:00Z" };
    const extra = { ...data, news: { assertions: [report], conflicts: [] } };
    expect(buildTeamCategoryTotals(extra)).toEqual(buildTeamCategoryTotals(data));
    expect(show(only(extra))).toMatchObject({ G: [2.9, "total", 18, 18], PIM: [9, "total", 18, 18] });
  });

  it("does not count a player without a matching projection row for this game", () => {
    const data = inputs();
    data.runRows.shift();
    const result = only(data);
    expect(show(result)).toMatchObject({ G: [2.7, "partial", 17, 17] });
    expect(result.ruledOut).toEqual([]);
  });

  it("case 11: an uncertain skater is expected but not summed", () => {
    const data = inputs();
    data.forecasts[0].stats = Object.fromEntries(Object.keys(BASE).map(key => [key, null])) as never;
    data.runRows[0].availability_state = "uncertain";
    expect(show(only(data))).toMatchObject({ G: [2.7, "partial", 17, 18] });
  });

  it("cases 12 and 13: an extra skater outside the lineup changes nothing; an injured one is named", () => {
    const data = inputs();
    data.players.push(player(19) as never);
    data.forecasts.push(line(19, "1", OTHER, Object.fromEntries(Object.keys(BASE).map(key => [key, null]))) as never);
    expect(show(only(data))).toMatchObject({ G: [2.9, "total", 18, 18] });
    data.forecasts[18] = line(19, "1", RUN, Object.fromEntries(Object.keys(BASE).map(key => [key, 0])), { appearanceProbability: 0 }) as never;
    data.runRows.push(row(19, 1, RUN, "confirmed_out"));
    const result = only(data);
    expect(show(result)).toMatchObject({ G: [2.9, "total", 18, 18] });
    expect(result.ruledOut).toEqual([{ name: "Skater 19", when: "at_forecast" }]);
  });

  it("case 14: 19 skaters sharing 300 minutes are a total", () => {
    const data = inputs(19);
    for (const item of data.forecasts) item.stats.TIME_ON_ICE_PER_GAME = 15.7895;
    expect(show(only(data))).toMatchObject({ G: [3, "total", 19, 19] });
  });

  it("cases 15 and 16: a line from another game is never used", () => {
    const data = inputs(18, { games: [game("1", "2026-12-29", "2026-12-30T00:00:00Z"), game("2", "2026-12-31", "2027-01-01T00:00:00Z")] });
    data.forecasts.push(...ids(18).map(i => line(i, "2")) as never[]);
    const later = buildTeamCategoryTotals(data).games[1];
    expect(later.edition).toBeNull();
    for (const category of Object.values(later.categories)) expect(category).toMatchObject({ value: null, status: "no_forecast", counted: 0, expected: 0 });
  });

  it("case 17: the edition's state is carried through", () => {
    const data = inputs(18, { editions: [{ date: "2026-12-29", state: "held", issuedAt: "2026-12-29T10:00:00.000Z" }] });
    expect(only(data).edition).toMatchObject({ state: "held", issuedAt: "2026-12-29T10:00:00.000Z" });
  });

  it("case 19: a one-game rerun replaces the lineup, so a skater it dropped is neither expected nor summed", () => {
    const data = inputs(18);
    // The older full-slate run still holds rows for the game; the rerun (RUN) dropped skater 18.
    data.runRows = [...ids(17).map(i => row(i)), ...ids(18).map(i => row(i, 1, OTHER))];
    data.forecasts[17] = line(18, "1", OTHER, Object.fromEntries(Object.keys(BASE).map(key => [key, null]))) as never;
    expect(show(only(data))).toMatchObject({ G: [2.7, "partial", 17, 17] });
  });

  it("case 19b: lines counted from two runs for one team-game read unavailable", () => {
    const data = inputs(18);
    data.forecasts[0] = line(1, "1", OTHER) as never;
    data.runRows.push(row(1, 1, OTHER));
    expect(show(only(data))).toMatchObject({ G: [null, "unavailable", 0, 18] });
  });

  it("case 21: started, finished and postponed games leave the reply", () => {
    const data = inputs(18, { games: [game("1", "2026-12-29", "2026-12-29T14:00:00Z"), game("2", "2026-12-29", "2026-12-30T00:00:00Z", { status: "postponed" }),
      game("3", "2026-12-28", "2026-12-30T00:00:00Z", { status: "final" })] });
    expect(buildTeamCategoryTotals(data).games).toEqual([]);
  });

  it("cases 22 and 23: a skater no longer matched is missing; a repeated line counts once and is reported", () => {
    const data = inputs();
    data.forecasts.shift();
    data.players.shift();
    expect(show(only(data))).toMatchObject({ G: [2.7, "partial", 17, 18] });
    const twice = inputs();
    twice.forecasts.push(line(1) as never);
    const result = only(twice);
    expect(show(result)).toMatchObject({ G: [2.9, "total", 18, 18] });
    expect(result.categories.G.duplicates).toBe(1);
  });

  it("case 24: a broken number is refused for its category only", () => {
    const data = inputs();
    data.forecasts[0].stats.GOALS = -1;
    data.forecasts[1].stats.ASSISTS = Number.NaN;
    expect(show(only(data))).toMatchObject({ G: [2.7, "partial", 17, 18], A: [4.4, "partial", 17, 18], SOG: [28.8, "total", 18, 18] });
  });

  it("case 27: rows that are not the interim source's make every category unavailable, schedule kept", () => {
    const data = inputs();
    for (const item of data.forecasts) item.revisionId = "issued-1";
    const reply = buildTeamCategoryTotals(data);
    expect(reply.status).toBe("unavailable");
    expect(reply.games).toHaveLength(1);
    for (const category of Object.values(reply.games[0].categories)) expect(category.status).toBe("unavailable");
  });

  it("cases 28 to 32: ice time decides between total, partial and unavailable", () => {
    const withMinutes = (n: number, minutes: number | null) => {
      const data = inputs(n);
      for (const item of data.forecasts) item.stats.TIME_ON_ICE_PER_GAME = minutes === null ? 16.6667 : minutes / n;
      if (minutes === null) data.forecasts[0].stats.TIME_ON_ICE_PER_GAME = null;
      return only(data).categories.G.status;
    };
    expect(withMinutes(18, 285)).toBe("partial");
    expect(withMinutes(19, 316.7)).toBe("unavailable");
    expect(withMinutes(18, null)).toBe("unavailable");
    expect(withMinutes(18, 290)).toBe("total");
    expect(withMinutes(18, 310)).toBe("total");
    expect(withMinutes(17, 300)).toBe("partial");
    const unavailable = inputs(19);
    expect(only(unavailable).categories.G).toMatchObject({ value: null, status: "unavailable" });
  });

  it("leaves out a value the planner does not allow in totals", () => {
    const data = inputs();
    data.forecasts[0].targetAllowedUses = { HITS: { assignment: false, totals: false, comparison: false, conditionalTieBreak: false } };
    expect(show(only(data))).toMatchObject({ HIT: [20.4, "partial", 17, 18], G: [2.9, "total", 18, 18] });
  });

  it("case 26: goalies are never summed, expected or named", () => {
    const data = inputs();
    data.players.push(player(90, { playerClass: "goalie", name: "MADE-UP GOALIE" }) as never);
    data.forecasts.push(line(90, "1", RUN, { GOALS: 5 }) as never);
    data.runRows.push(row(90, 1, RUN, "confirmed_out"));
    const result = only(data);
    expect(show(result)).toMatchObject({ G: [2.9, "total", 18, 18] });
    expect(JSON.stringify(result)).not.toContain("MADE-UP GOALIE");
    expect(result.ruledOut).toEqual([]);
  });
});

describe("team totals: conflicting lines and FORGE exclusions", () => {
  it("is unavailable for two different lines for one skater, and counts two equal ones once (AC S3)", () => {
    const data = inputs();
    data.forecasts.push(line(3) as never);
    expect(only(data).categories.G).toMatchObject({ status: "total", value: 2.9, duplicates: 1 });
    data.forecasts.push(line(3, "1", RUN, { GOALS: 2 }) as never);
    expect(only(data).categories.G).toMatchObject({ status: "unavailable", value: null, reason: "conflicting_lines" });
  });

  it.each([["a goalie position", ["G"]], ["no stored position", []]])("never names a player with %s", (_label, eligiblePositions) => {
    const players = ids(18).map(i => player(i, i === 3 ? { eligiblePositions } : {}));
    const marked = only(inputs(18, { players, runRows: ids(18).map(i => row(i, 1, RUN, i === 3 ? "confirmed_out" : "projected_lineup")),
      forecasts: ids(18).filter(i => i !== 3).map(i => line(i)) }));
    expect(marked.ruledOut).toEqual([]);
  });

  it("does not blame identical duplicates for a team with too much ice time", () => {
    const data = inputs(19);
    data.forecasts.push(line(3) as never);
    const goals = only(data).categories.G;
    expect(goals).toMatchObject({ status: "unavailable", value: null, duplicates: 1, counted: 19 });
    expect(goals).not.toHaveProperty("reason", "conflicting_lines");
  });
});
