import { describe, expect, it } from "vitest";
import { emptyWorkspace, parseWorkspace } from "lib/rosterAutopsy/manual";
import { buildOfficeContext, emptyOfficeData, officeDataSchema } from "./workspace";
import { importStatLines, parsePlayerLines, parseRules } from "./manualInput";
import { realizableChange } from "./moveProduction";
import { waiverComparison, waiverInsights } from "./waivers";
import { teamsInfo } from "lib/teamsInfo";
import { officialTeamStarts, rollingStartShare } from "./creaseHistory";
import { goalieComparison, goalieScouting, parseGoalieLog, readCreaseLedger } from "./goalieScouting";
import type { OfficeContext, OfficePlayer, OfficeSample } from "./types";

const p = (id: string, team: string, eligibility = "D"): OfficePlayer => ({ id, name: id, team, eligibility, status: "active" });
const first = p("Starter", "AAA"), replacement = p("Waiver D", "BBB");
const days = ["2027-02-01", "2027-02-02"];
const period = { id: "next", name: "Next matchup", start: days[0], end: days[1] };
const line = (from: string, through: string, games: number, stats: OfficeSample["stats"], source = "Reviewed edition"): OfficeSample =>
  ({ from, through, games, stats, source });
function fixture(): OfficeContext {
  const manual = emptyWorkspace();
  manual.players = [{ ...first, recent: null }]; manual.rosterReviewed = true; manual.slotsReviewed = true; manual.slots.D = "1";
  const ctx = buildOfficeContext(manual, null);
  ctx.league = { ...ctx.league, scoring: "points", metrics: parseRules("G=2", "points"), lineupMode: "daily", capacity: 1 };
  ctx.own.asOf = ctx.wireAsOf = "2027-01-31";
  ctx.wire = [replacement]; ctx.outlook = period;
  ctx.schedule = { from: period.start, through: period.end, asOf: ctx.wireAsOf, teams: ["AAA", "BBB"],
    games: days.flatMap(date => ["AAA", "BBB"].map(team => ({ date, team }))) };
  ctx.evidence = Object.fromEntries([first, replacement].map((player, i) => [player.id, {
    recent: line("2027-01-17", "2027-01-30", 7, { G: i ? 5 : 2 }),
    forecast: line(period.start, period.end, 2, { G: i ? 2 : 1 }),
  }]));
  return ctx;
}

describe("Gaining the Crease", () => {
  const labels = "ABBCB" + "ABABB" + "AABAA";
  const gameDate = (n: number) => "2027-01-" + String(n + 1).padStart(2, "0");
  function ledger() {
    const scheduled = [...labels].map((_, i) => ({ id: 2000 + i, date: gameDate(i),
      homeTeamId: teamsInfo.NJD.id, awayTeamId: teamsInfo.PHI.id, final: true }));
    const reported = scheduled.map(g => ({ team: "NJD", gameId: g.id, date: g.date }));
    const appearances = reported.map((g, i) => ({ ...g, name: labels[i], goalieId: "ABC".indexOf(labels[i]) + 1,
      started: true, toiSeconds: 3600 }));
    return { scheduled, reported, appearances };
  }

  it("rolls ten inclusive team games, credits the early pull and ignores the longer relief appearance", () => {
    const { scheduled, reported, appearances } = ledger();
    appearances[14].toiSeconds = 72;
    appearances.push({ ...appearances[14], name: "B", goalieId: 2, started: false, toiSeconds: 3528 });
    scheduled.push({ ...scheduled[0], id: 3000, date: gameDate(15), final: false });
    const history = officialTeamStarts("NJD", scheduled.reverse(), reported, appearances.reverse());
    const a = rollingStartShare("NJD", 1, history);
    expect(a.points.map(point => point.percent)).toEqual([30, 30, 40, 40, 50, 60]);
    expect(a.points[0]).toMatchObject({ date: gameDate(9), starts: 3 });
    expect(a).toMatchObject({ current: 60, previous: 30, changePp: 30, games: 15 });
    expect(rollingStartShare("NJD", 2, history)).toMatchObject({ current: 40, changePp: -20 });
    expect(rollingStartShare("NJD", 3, history).current).toBe(0);
  });

  it.each(["missing report", "missing starter", "two starters", "misdated label", "relief only"])(
    "leaves gaps in every affected window without shortening the denominator for %s", problem => {
      const { scheduled, reported, appearances } = ledger();
      if (problem === "missing report") reported.splice(2, 1);
      if (problem === "missing starter") appearances.splice(2, 1);
      if (problem === "two starters") appearances.push({ ...appearances[2], goalieId: 1 });
      if (problem === "misdated label") appearances[2].date = gameDate(3);
      if (problem === "relief only") appearances[2].started = false;
      const result = rollingStartShare("NJD", 1, officialTeamStarts("NJD", scheduled, reported, appearances));
      expect(result.points.map(point => point.percent)).toEqual([null, null, null, 40, 50, 60]);
      expect(result.changePp).toBeNull();
    });

  it("previews saved Crease Shift rows by team, retaining final games without usable starter evidence", () => {
    const { scheduled, reported, appearances } = ledger();
    appearances.push({ ...appearances[14], name: "B", goalieId: 2, started: false, toiSeconds: 3500 });
    const snapshot = () => JSON.stringify({ through: gameDate(14), scheduled, reported, appearances });
    const read = () => readCreaseLedger(snapshot(), ["NJD", "NJD", "NYR"], gameDate(14));
    const input = read();
    expect(input.completed).toHaveLength(15);
    expect(input.asOf).toBe(gameDate(14));
    expect(rollingStartShare("NJD", "A", input.completed)).toMatchObject({ current: 60, changePp: 30 });
    reported.pop();
    expect(read().completed.at(-1)?.starter).toBeNull();
    expect(() => readCreaseLedger(snapshot(), ["BOS"], gameDate(14))).toThrow(/No completed games/);
    expect(() => readCreaseLedger(snapshot(), ["NJD"], gameDate(13))).toThrow(/through today/);
    expect(() => readCreaseLedger("{}", ["NJD"], gameDate(14))).toThrow(/saved Crease Shift/);
  });

  it("uses the new team's timeline after a trade and withholds short histories", () => {
    const { scheduled, reported, appearances } = ledger();
    const old = officialTeamStarts("NJD", scheduled, reported, appearances);
    const other = scheduled.map((g, i) => ({ ...g, id: g.id + 1000, homeTeamId: teamsInfo.BOS.id, date: gameDate(15 + i) }));
    const bos = other.map(g => ({ team: "BOS", gameId: g.id, date: g.date }));
    const both = [...old, ...officialTeamStarts("BOS", [...scheduled, ...other], [...reported, ...bos],
      [...appearances, ...bos.map((g, i) => ({ ...g, name: null, goalieId: i === 14 ? 1 : 4, started: true }))])];
    expect(rollingStartShare("BOS", 1, both.slice(0, 24))).toMatchObject({ current: null, changePp: null });
    expect(rollingStartShare("BOS", 1, both.slice(0, 25))).toMatchObject({ current: 0, changePp: null });
    expect(rollingStartShare("BOS", 1, both)).toMatchObject({ games: 15, current: 10, changePp: 10 });
  });

  function setup() {
    const ctx = fixture(), today = ctx.wireAsOf;
    const hold = p("Hold", "NYR", "G"), keep = p("Keep", "BOS", "G"), pickup = p("A", "NJD", "G");
    ctx.own.players = [hold, keep];
    ctx.wire = [p("B", "NJD", "G"), p("Short", "PHI", "G"), pickup, replacement];
    ctx.league.capacity = 2;
    ctx.slots.G = "1";
    ctx.schedule!.teams = ["BOS", "NYR", "NJD"];
    ctx.schedule!.games = [...days.map(date => ({ date, team: "NJD" })), { date: days[0], team: "BOS" }];
    ctx.goalieLog = parseGoalieLog([...labels].map((label, i) => gameDate(i) + " | NJD | " + label).join("\n"),
      days[0] + " | NJD | A", today, today);
    return { ctx, hold, pickup, today };
  }

  it("sorts only dated manual waiver goalies, keeps unknown gains last and excludes roster conflicts", () => {
    const { ctx, today } = setup();
    const options = () => goalieScouting(ctx, today, "gain");
    expect(options().options.map(item => item.history.changePp)).toEqual([30, -20, null]);
    expect(goalieScouting(ctx, today, "name").options.map(i => i.player.id)).toEqual(["A", "B", "Short"]);
    ctx.peers = [{ ...ctx.own, id: "peer", players: [p("A", "NJD", "G")] }];
    expect(options().unavailable).toEqual(["A"]);
    for (const date of ["", gameDate(1)]) {
      ctx.wireAsOf = date;
      expect(options().options).toEqual([]);
      expect(options().unknown).toEqual(["B", "Short"]);
    }
  });

  it("distinguishes gain from share and never compares a stale or unlisted pickup", () => {
    const { ctx, hold, pickup, today } = setup();
    const extra = p("Ace", "BOS", "G");
    expect(goalieComparison(ctx, hold, extra, period, today).pickup).toBeUndefined();
    ctx.wire.unshift(extra);
    const other = parseGoalieLog([..."AAAAAAAAXXAAAAX"].map((letter, i) =>
      gameDate(i) + " | BOS | " + (letter === "A" ? "Ace" : "Other")).join("\n"), "", today, today);
    ctx.goalieLog!.completed.push(...other.completed);
    expect(goalieScouting(ctx, today, "gain").options[0].player.name).toBe("A");
    expect(goalieScouting(ctx, today, "share").options[0].player.name).toBe("Ace");
    ctx.wireAsOf = gameDate(10);
    expect(goalieComparison(ctx, hold, pickup, period, today).pickup).toBeUndefined();
  });

  it("keeps old confirmations unknown and reserves only one G slot for a retained tandem", () => {
    const { ctx, hold, pickup, today } = setup();
    ctx.own.players.push(p("Backup", "BOS", "G"));
    ctx.league.capacity = 3;
    ctx.slots.G = "2";
    ctx.goalieLog!.asOf = gameDate(20);
    const side = goalieComparison(ctx, hold, pickup, period, today).pickup;
    expect(side?.days[0]).toEqual({ date: days[0], reserved: ["BOS"], fits: true, confirmed: null });
    expect(side?.fit).toBe(2);
  });

  it("protects other G games, separates a blocked confirmation from an open unconfirmed date and never swaps rosters", () => {
    const { ctx, hold, pickup, today } = setup();
    const before = structuredClone(ctx);
    const comparison = goalieComparison(ctx, hold, pickup, period, today);
    expect(comparison.pickup).toEqual({ fit: 1, confirmed: 1, unknown: 1, days: [
      { date: days[0], reserved: ["BOS"], fits: false, confirmed: true },
      { date: days[1], reserved: [], fits: true, confirmed: null },
    ] });
    expect(ctx).toEqual(before);
    ctx.league.lineupMode = "weekly";
    expect(goalieComparison(ctx, hold, pickup, period, today).pickup?.fit).toBeNull();
    ctx.league.lineupMode = "daily";
    ctx.schedule!.teams = ["NYR", "NJD"];
    expect(goalieComparison(ctx, hold, pickup, period, today).pickup?.fit).toBeNull();
  });

  it("persists reviewed logs locally and guards duplicate game dates, unknown starters and future rows", () => {
    const { ctx, today } = setup();
    const manual = emptyWorkspace();
    manual.frontOffice = { ...emptyOfficeData(), goalieLog: ctx.goalieLog };
    expect(parseWorkspace(JSON.stringify(manual))?.frontOffice?.goalieLog).toEqual(ctx.goalieLog);
    const unknown = gameDate(1) + " | NJD | ?";
    expect(parseGoalieLog(unknown, "", today, today).completed[0].starter).toBeNull();
    expect(() => parseGoalieLog(unknown + "\n" + unknown, "", today, today)).toThrow(/duplicate/);
    expect(() => parseGoalieLog(days[1] + " | NJD | B", "", today, today)).toThrow(/completed/);
  });
});

describe("manual Front Office workspace and waiver decisions", () => {
  it("reads legacy data and round-trips the extension without treating undated RSO hints as observed season data", () => {
    const legacy = emptyWorkspace();
    legacy.scoring = { mode: "points", weights: { GOALS: 3 }, unsupported: [] };
    expect(buildOfficeContext(parseWorkspace(JSON.stringify(legacy))!, null).league.metrics[0]).toMatchObject({ key: "GOALS", weight: 3 });
    expect(buildOfficeContext(legacy, null).evidence).toEqual({});
    const data = emptyOfficeData(legacy);
    expect(parseWorkspace(JSON.stringify({ ...legacy, frontOffice: data }))?.frontOffice).toEqual(data);
    expect(officeDataSchema.safeParse({ ...data, periods: [{ ...period, end: "2027-02-31" }] }).success).toBe(false);
  });
  it("preserves player identity on re-entry, rejects ambiguous ownership and handles spreadsheet blanks as unknown", () => {
    expect(parsePlayerLines("Starter | D | AAA | bench", [first], [], 100)[0].id).toBe(first.id);
    expect(() => parsePlayerLines("Starter | D | AAA", [], [first], 100)).toThrow("ownership");
    const ctx = fixture();
    const imported = importStatLines(ctx, "Player\tGP\tG\tA\nStarter\t7\t0\t", "season",
      { from: "2027-01-02", through: "2027-01-31", source: "Reviewed totals" });
    expect(imported[first.id].season?.stats).toEqual({ G: 0, A: null });
    expect(imported[first.id].forecast).toEqual(ctx.evidence[first.id].forecast);
    const known = { ...replacement, id: "peer-copy", name: replacement.name.toLowerCase() };
    ctx.peers = [{ id: "peer", name: "Other club", reviewed: true, asOf: ctx.own.asOf, players: [known] }];
    expect(waiverComparison(ctx, replacement, first, period)).toMatchObject({ label: "More evidence needed", startDelta: null });
    known.team = "CCC";
    expect(waiverComparison(ctx, replacement, first, period).rosterIssue).toBe("");
  });
  it("requires an actual vacancy or an explicit drop and keeps an observed lead separate from a projected gain", () => {
    const ctx = fixture();
    expect(waiverComparison(ctx, replacement, null, period).rosterIssue).toMatch(/drop/i);
    expect(waiverComparison(ctx, replacement, first, period)).toMatchObject({ label: "Supported roster upgrade", startDelta: 0,
      values: [{ forecast: { before: 2, after: 4, delta: 2 } }] });
    const lead = waiverInsights(ctx).find(l => l.id === "waiver-comparison");
    expect(lead?.focus).toMatchObject({ playerId: replacement.id, dropId: first.id, periodId: period.id });
    expect(lead?.detail).toContain("Next matchup forecast vs. holding · +2 fantasy points · same usable starts");
    delete ctx.evidence[replacement.id].forecast;
    expect(waiverInsights(ctx)[0].detail).toContain("Scouting lead based on recent fantasy points per game");
    const historical = waiverComparison(ctx, replacement, first, period);
    expect(historical.label).toBe("Scouting lead");
    expect(historical.values[0].forecast).toBeNull();
    expect(historical.values[0].recent?.sources).toBe("Reviewed edition");
    expect(historical.values[0].conditional?.delta).toBeCloseTo(12 / 7);
    ctx.league.lineupMode = "unknown";
    expect(waiverComparison(ctx, replacement, first, period).startDelta).toBeNull();
  });
  it("shows the usable start change beside a supported forecast and withholds it without schedule coverage", () => {
    const ctx = fixture();
    ctx.schedule!.games = ctx.schedule!.games.filter(game => game.team !== first.team || game.date === days[0]);
    ctx.evidence[first.id].forecast!.games = 1;
    expect(waiverInsights(ctx)[0].detail).toContain("+2 fantasy points · +1 usable start.");
    ctx.schedule!.games = fixture().schedule!.games.filter(game => game.team !== replacement.team || game.date === days[0]);
    ctx.evidence[first.id].forecast!.games = 2;
    ctx.evidence[replacement.id].forecast!.games = 1;
    expect(waiverInsights(ctx)[0].detail).toContain("+2 fantasy points · -1 usable start.");
    ctx.schedule = null;
    const lead = waiverInsights(ctx)[0];
    expect(lead.detail).toContain("Scouting lead");
    expect(lead.detail).not.toContain("vs. holding");
  });
  it("skips a conflicting waiver listing and states whether a drop is needed only with a known limit", () => {
    const ctx = fixture();
    ctx.slots.D = "2";
    ctx.league.capacity = null;
    ctx.peers = [{ id: "peer", name: "Peer", reviewed: true, asOf: ctx.own.asOf, players: [{ ...replacement, id: "copy" }] }];
    const alternative = p("Free agent", "CCC");
    ctx.wire.push(alternative);
    const lead = () => waiverInsights(ctx).find(l => l.id === "wire-D");
    expect(lead()?.focus?.playerId).toBe(alternative.id);
    expect(lead()?.detail).toContain("Check your roster limit");
    ctx.league.capacity = 2;
    expect(lead()?.detail).toContain("No drop needed");
    ctx.league.capacity = 1;
    expect(lead()?.detail).toContain("Compare the cost of a drop");
    ctx.wire = [replacement];
    expect(lead()).toBeUndefined();
  });
  it("reallocates the whole lineup and never increases forecast participation above the covered projection", () => {
    const ctx = fixture(), better = p("Better defender", "AAA");
    ctx.own.players.push(better); ctx.league.capacity = 2;
    ctx.evidence[better.id] = { forecast: line(period.start, period.end, 2, { G: 10 }) };
    expect(realizableChange(ctx, ctx.own.players, [better, replacement], period, "forecast", "FP")).toMatchObject({ before: 20, after: 20, delta: 0 });
    ctx.evidence[replacement.id].forecast = line(period.start, period.end, 1, { G: 3 });
    expect(realizableChange(ctx, [first], [replacement], period, "forecast", "FP")?.after).toBe(6);
    ctx.evidence[replacement.id].forecast!.source = "Different model";
    expect(realizableChange(ctx, [first], [replacement], period, "forecast", "FP")).toBeNull();
    ctx.evidence[replacement.id].recent!.through = period.end;
    expect(realizableChange(ctx, [first], [replacement], period, "recent", "FP")).toBeNull();
  });
});
