import { describe, expect, it } from "vitest";
import { emptyWorkspace, parseWorkspace } from "lib/rosterAutopsy/manual";
import { buildOfficeContext, emptyOfficeData, officeDataSchema } from "./workspace";
import { importStatLines, parsePlayerLines, parseRules } from "./manualInput";
import { realizableChange } from "./moveProduction";
import { waiverComparison, waiverInsights } from "./waivers";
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
    delete ctx.evidence[replacement.id].forecast;
    const historical = waiverComparison(ctx, replacement, first, period);
    expect(historical.label).toBe("Scouting lead");
    expect(historical.values[0].forecast).toBeNull();
    expect(historical.values[0].recent?.sources).toBe("Reviewed edition");
    expect(historical.values[0].conditional?.delta).toBeCloseTo(12 / 7);
    ctx.league.lineupMode = "unknown";
    expect(waiverComparison(ctx, replacement, first, period).startDelta).toBeNull();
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
