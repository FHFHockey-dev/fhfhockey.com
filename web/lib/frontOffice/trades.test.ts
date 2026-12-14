import { describe, expect, it } from "vitest";
import { emptyWorkspace } from "lib/rosterAutopsy/manual";
import { emptyOfficeData } from "./workspace";
import { evaluateTrade, tradeInsights, tradeLeads } from "./trades";
import { consumeTradeHandoff, makeTradeHandoff, stageTradeHandoff } from "./tradeHandoff";
import type { OfficeContext, OfficePlayer, OfficeSample } from "./types";

const player = (id: string, eligibility: string, team: string): OfficePlayer => ({ id, name: id, eligibility, team, status: "active" });
const season = (G: number, BLK: number): OfficeSample => ({ games: 10, from: "2026-11-01", through: "2026-12-01", source: "Entered box scores", stats: { G, BLK } });
function fixture(): OfficeContext {
  const base = emptyOfficeData(), asOf = "2026-12-02";
  const players = [player("Blocker", "D", "AAA"), player("Depth D", "D", "AAA"), player("Reserve", "G", "AAA")];
  players[2].status = "IR";
  return { ...base, own: { id: "own", name: "Mine", players, reviewed: true, asOf }, rosterAsOf: asOf,
    peers: [{ id: "peer", name: "The peer", players: [player("Shooter", "C", "BBB"), player("Depth C", "C", "BBB")], reviewed: true, asOf }],
    wire: [player("Wire D", "D", "AAA"), player("Wire C", "C", "BBB")], wireAsOf: asOf, wireComplete: false,
    evidence: { Blocker: { season: season(1, 20) }, "Depth D": { season: season(3, 9) }, Shooter: { season: season(12, 2) },
      "Depth C": { season: season(9, 4) }, "Wire D": { season: season(1, 20) }, "Wire C": { season: season(2, 3) } },
    slots: { ...emptyWorkspace().slots, C: "1", D: "1" }, slotsReviewed: true, principalId: null,
    league: { ...base.league, scoring: "categories", lineupMode: "daily", metrics: [{ key: "G", weight: 1, direction: "higher" }, { key: "BLK", weight: 1, direction: "higher" }] },
    market: { source: "Manager-entered ranks", asOf, scale: "rank", values: { Blocker: 120, Shooter: 20 }, higherIsBetter: false },
    outlook: { id: "ordinary", name: "Next matchup", start: "2026-12-04", end: "2026-12-04" },
    schedule: { asOf, from: "2026-12-01", through: "2026-12-05", teams: ["AAA", "BBB"], games: [{ date: "2026-12-04", team: "AAA" }, { date: "2026-12-04", team: "BBB" }] } };
}
const evaluate = (ctx: OfficeContext) => evaluateTrade(ctx, ctx.peers[0], ctx.own.players[0], ctx.peers[0].players[0], ctx.outlook);

describe("one-for-one trade planning", () => {
  it("separates mutual lineup gains from attainable category replacement and a dated market gap", () => {
    const ctx = fixture(), r = evaluate(ctx);
    const goals = r.rows.find(x => x.key === "G")!, blocks = r.rows.find(x => x.key === "BLK")!;
    expect([goals.own.before.active, goals.own.after.active]).toEqual([3, 15]);
    expect([blocks.peer.before.active, blocks.peer.after.active]).toEqual([4, 24]);
    expect(goals.own.alternative).toMatchObject({ player: { name: "Wire C" }, beforeEdge: -2, afterEdge: 10 });
    expect(blocks.peer.alternative).toMatchObject({ player: { name: "Wire D" }, afterEdge: 0 });
    expect(blocks.own.before.players).not.toContain("Reserve");
    expect(r.market).toContain("Shooter leads by 100");
    const lead = tradeInsights(ctx)[0];
    expect(lead.detail).toMatch(/short at C/);
    expect(lead.detail).toContain("Wire D on the entered wire matched or beat Blocker’s season BLK rate");
    expect(lead.detail).toContain("Shooter leads by 100");
    expect(lead.detail).toContain("Willingness to trade is unknown");
    expect(lead.detail).not.toMatch(/fair offer|likely to accept/i);
    expect(tradeLeads(ctx)[0].reason).toContain("entered wire");
    expect(r.periodRows[0].own?.after).toBeCloseTo(1.5);
  });

  it("shows a partner to investigate when only one team has a need, then a comparison when both do", () => {
    const ctx = fixture();
    ctx.evidence = {};
    delete ctx.market;
    ctx.slots.C = "2";
    const peerOnly = tradeInsights(ctx)[0];
    expect(peerOnly).toMatchObject({ title: "Check the fit with The peer", priority: "review", focus: { peerId: "peer" } });
    expect(peerOnly.detail).toContain("benefit for your roster");
    ctx.slots.C = "1";
    ctx.slots.D = "2";
    expect(tradeInsights(ctx)[0].detail).toContain("benefit for The peer");
    ctx.slots.D = "1";
    const both = tradeInsights(ctx)[0];
    expect(both).toMatchObject({ title: "Compare Blocker for Shooter", priority: "opportunity" });
    expect(both.detail).toContain("Market value and willingness to trade are unknown");
  });

  it("reveals different replacement costs for equal raw league points and preserves an unknown market", () => {
    const ctx = fixture();
    delete ctx.market;
    ctx.league = { ...ctx.league, scoring: "points", metrics: [{ key: "G", weight: 2, direction: "higher" }] };
    ctx.evidence.Blocker.season!.stats.G = 12;
    ctx.evidence["Wire D"].season!.stats.G = 12;
    const r = evaluate(ctx), fp = r.rows[0];
    expect([fp.give, fp.take, fp.key]).toEqual([24, 24, "FP"]);
    expect(fp.own.alternative!.afterEdge).toBeGreaterThan(0);
    expect(fp.peer.alternative!.afterEdge).toBe(0);
    expect(r.market).toBeNull();
  });

  it("withholds incomplete roster outcomes while retaining supported named-player historical context", () => {
    const ctx = fixture();
    ctx.peers[0].asOf = "2026-12-01";
    const incomplete = evaluate(ctx);
    expect(incomplete.issue).toMatch(/same date/);
    expect(incomplete.rows).toEqual([]);
    expect(incomplete.raw[0]).toMatchObject({ key: "G", window: "season", give: 1, take: 12 });
    expect(tradeLeads(ctx)).toEqual([]);
    ctx.peers[0].asOf = ctx.own.asOf;
    ctx.wireAsOf = "2026-12-01";
    ctx.evidence["Depth D"].season!.stats.G = null;
    const limited = evaluate(ctx);
    expect(limited.missing).toContain("G");
    expect(limited.rows[0].own.alternative).toBeNull();
  });

  it("checks forecast coverage and dates before using a rate scenario", () => {
    const ctx = fixture();
    for (const item of Object.values(ctx.evidence)) item.forecast = { ...item.season!, from: "2026-12-03", through: "2026-12-05" };
    expect(evaluate(ctx).rows[0].window).toBe("season");
    for (const item of Object.values(ctx.evidence)) item.forecast = { ...item.forecast!, from: ctx.outlook!.start, through: ctx.outlook!.end };
    expect(evaluate(ctx).rows[0].window).toBe("forecast");
    for (const item of Object.values(ctx.evidence)) { delete item.forecast; item.season!.through = ctx.outlook!.start; }
    expect(evaluate(ctx).periodRows[0].own).toBeNull();
  });

  it("uses recent evidence for discovery and keeps forecast replacements on the same source", () => {
    const ctx = fixture();
    for (const item of Object.values(ctx.evidence)) {
      item.recent = item.season;
      item.forecast = { ...item.season!, source: "Source A", from: ctx.outlook!.start, through: ctx.outlook!.end, games: 1 };
      delete item.season;
    }
    ctx.evidence["Wire C"].forecast!.source = "Source B";
    expect(tradeLeads(ctx, null)[0].reason).toContain("(recent)");
    expect(tradeLeads(ctx, ctx.outlook)[0].reason).toContain("(forecast)");
    const goals = evaluate(ctx).rows.find(r => r.key === "G")!;
    expect(goals.window).toBe("forecast");
    expect(goals.own.alternative?.player.name).toBe("Wire D");
  });

  it("classifies mutual forecast gains, one-sided gains and category tradeoffs independently of the market reference", () => {
    const ctx = fixture();
    const forecast = () => {
      for (const item of Object.values(ctx.evidence)) item.forecast = { ...item.season!, source: "Common model", games: 1,
        from: ctx.outlook!.start, through: ctx.outlook!.end };
    };
    ctx.league.capacity = 4;
    ctx.league.scoring = "points";
    ctx.league.metrics = [{ key: "G", weight: 1, direction: "higher" }];
    ctx.evidence.Blocker.season!.stats.G = 7;
    ctx.evidence["Depth D"].season!.stats.G = 6;
    ctx.evidence.Shooter.season!.stats.G = 8;
    ctx.evidence["Depth C"].season!.stats.G = 6;
    forecast();
    const both = evaluate(ctx);
    expect(both.verdict).toMatchObject({ status: "mutual", own: { fit: "gain" }, peer: { fit: "gain" } });
    expect(both.market).toContain("Shooter leads by 100");
    ctx.own.players = ctx.own.players.slice(0, 1);
    ctx.peers[0].players = ctx.peers[0].players.slice(0, 1);
    expect(evaluate(ctx).verdict).toMatchObject({ status: "one-sided", own: { fit: "gain" }, peer: { fit: "cost" } });
    ctx.league.scoring = "categories"; ctx.league.metrics.push({ key: "BLK", direction: "higher", weight: 1 });
    const mixed = evaluate(ctx).verdict;
    expect(mixed).toMatchObject({ status: "tradeoff", own: { fit: "tradeoff" }, peer: { fit: "tradeoff" } });
    expect(mixed.own.text).toContain("gives up BLK");
    expect(mixed.alternatives.join(" ")).toContain("match or improve BLK by adding Wire D");
    ctx.slots.G = "1"; ctx.league.metrics.push({ key: "W", direction: "higher", weight: 1 });
    for (const team of [ctx.own, ctx.peers[0]]) {
      const goalie = player("Goalie " + team.id, "G", "AAA");
      team.players.push(goalie);
      ctx.evidence[goalie.id] = { forecast: { ...ctx.evidence.Shooter.forecast!, stats: { W: 1 }, source: "Separate goalie source" } };
    }
    expect(evaluate(ctx).verdict.status).toBe("conditional");
    for (const team of [ctx.own, ctx.peers[0]]) ctx.evidence["Goalie " + team.id].forecast!.source = "Common model";
    expect(evaluate(ctx).verdict.status).toBe("tradeoff");
    ctx.league.capacity = null;
    expect(evaluate(ctx).verdict.status).toBe("conditional");
    ctx.evidence = {};
    expect(evaluate(ctx).verdict.status).toBe("unknown");
  });

  it("counts complete position-specific replacement coverage and withholds a population claim for partial or incomplete evidence", () => {
    const ctx = fixture(); ctx.wireComplete = true;
    ctx.wire.push(player("Another C", "C", "BBB"));
    ctx.evidence["Another C"] = { season: season(12, 1) };
    const scarcity = () => evaluate(ctx).rows.find(r => r.key === "G")!.own.scarcity[0];
    expect(scarcity()).toEqual({ role: "C", matches: ["Another C"], eligible: 2, complete: true });
    ctx.wireComplete = false;
    expect(scarcity()).toMatchObject({ matches: ["Another C"], complete: false });
    ctx.wireComplete = true;
    delete ctx.evidence["Wire C"];
    expect(scarcity()).toMatchObject({ matches: ["Another C"], complete: false });
  });

  it("validates both sender rosters and consumes the session draft once for the same principal", () => {
    const ctx = fixture();
    const build = () => makeTradeHandoff(ctx, ctx.peers[0], "Blocker", "Shooter", ctx.outlook, ["Consider the named waiver alternative."]);
    Object.assign(ctx.own.players[0], { recent: null });
    const draft = build();
    if (!draft.success) throw new Error("Expected transferable manual source");
    stageTradeHandoff("A", draft.data);
    expect(consumeTradeHandoff("B")).toBeNull();
    expect(consumeTradeHandoff("A")).toBeNull();
    stageTradeHandoff(null, draft.data);
    expect(consumeTradeHandoff(null)?.teams[0].players).toHaveLength(3);
    expect(consumeTradeHandoff(null)).toBeNull();
    ctx.peers[0].players[0].name = "Blocker";
    expect(build().success).toBe(false);
  });
});
