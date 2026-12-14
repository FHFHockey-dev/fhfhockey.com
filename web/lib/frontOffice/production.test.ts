import { describe, expect, it } from "vitest";
import { emptyWorkspace } from "lib/rosterAutopsy/manual";
import { emptyOfficeData } from "./workspace";
import type { OfficeContext, OfficePlayer, OfficeSample } from "./types";
import { depthInsights, lineupCoverage, metricApplies, peerComparisons, positionPlayers, productionValue, recentChange, sampleValue, scenarioValue } from "./production";

const skater = (id: string, eligibility = "C"): OfficePlayer => ({ id, eligibility, name: id, team: "EDM", status: "active" });
const sample = (stats: OfficeSample["stats"], games = 10): OfficeSample => ({ from: "2026-10-01", through: "2026-12-01", source: "Manual box scores", games, stats });
function fixture(): OfficeContext {
  const base = emptyOfficeData();
  return { ...base, own: { id: "own", name: "Own", reviewed: true, asOf: "2026-12-01", players: [skater("s","C/LW"), skater("g","G")] },
    league: { ...base.league, scoring: "points", teamCount: 12, metrics: [{ key: "GOALS", weight: 4, direction: "higher" },
      { key: "GA", weight: -1, direction: "lower" }] },
    slots: { ...emptyWorkspace().slots, C: "1", LW: "1", G: "1" }, slotsReviewed: true, principalId: null,
    evidence: { s: { season: sample({ G: 3, SOG: 25 }) }, g: { season: sample({ GA: 4, SV: 80, SA: 84, MIN: 130 }, 3) } } };
}
describe("Front Office production", () => {
  it("applies actual signed class weights and divides by applicable appearances", () => {
    const ctx = fixture(), players = ctx.own.players;
    expect(productionValue(ctx, players, "season", "FP")).toBe(8);
    expect(productionValue(ctx, players, "season", "FP", "perGame")).toBeCloseTo(8 / 13);
    expect(productionValue(ctx, players, "season", "G", "perGame")).toBe(0.3);
    expect(metricApplies(ctx.league, players[1], "SOG")).toBe(false);
    expect(scenarioValue(players[0], ctx.evidence.s.season, 5, "FP", ctx.league)).toBe(6);
    ctx.league.metrics.push({ key: "PPP", weight: 2, direction: "higher" });
    expect(productionValue(ctx, players, "season", "FP")).toBeNull();
    ctx.evidence.s.season!.stats.PPP = 0;
    expect(productionValue(ctx, players, "season", "FP")).toBe(8);
    ctx.league.metrics.push({ key: "GAA", weight: 1, direction: "lower" });
    expect(productionValue(ctx, players, "season", "FP")).toBeNull();
  });
  it("pools ratio components, preserves zeros and rejects missing, incompatible or denominator-free samples", () => {
    const ctx = fixture(), other = skater("h","G");
    ctx.own.players.push(other);
    ctx.evidence.h = { season: sample({ SV: 0, SA: 10, GA: 10, MIN: 20 }, 1) };
    expect(productionValue(ctx, ctx.own.players, "season", "SV%")).toBeCloseTo(80 / 94);
    expect(productionValue(ctx, ctx.own.players, "season", "GAA", "perGame")).toBeCloseTo(14 * 60 / 150);
    expect(sampleValue(other, sample({ SV: 0, SA: 0 }), "SV%", ctx.league)).toBeNull();
    expect(sampleValue(other, sample({ "SV%": 0.99 }), "SV%", ctx.league)).toBeNull();
    ctx.evidence.h.season!.from = "2026-11-01";
    expect(productionValue(ctx, ctx.own.players, "season", "SV%")).toBeNull();
    expect(productionValue(ctx, ctx.own.players, "forecast", "G")).toBeNull();
    ctx.evidence.g.forecast = { ...sample({ GA: 1 }), source: "Forecast A" };
    ctx.evidence.h.forecast = { ...sample({ GA: 2 }), source: "Forecast B" };
    expect(productionValue(ctx, ctx.own.players, "forecast", "GA")).toBeNull();
    ctx.evidence.h.forecast.source = "Forecast A";
    expect(productionValue(ctx, ctx.own.players, "forecast", "GA")).toBe(3);
  });
  it("permits a recent rate delta only for a comparable trailing subperiod", () => {
    const ctx = fixture();
    ctx.evidence.s.recent = { ...sample({ G: 2 }, 2), from: "2026-11-28" };
    expect(recentChange(ctx, ctx.own.players, "G")).toBeCloseTo(.7);
    ctx.evidence.s.recent.through = "2026-12-02";
    expect(recentChange(ctx, ctx.own.players, "G")).toBeNull();
    expect(sampleValue(ctx.own.players[0], sample({ G: 0 }, 0), "G", ctx.league)).toBe(0);
    expect(sampleValue(ctx.own.players[0], sample({ G: 0 }, 0), "G", ctx.league, "perGame")).toBeNull();
  });
  it("credits dual eligibility for independent groups and seats a player only once", () => {
    const ctx = fixture();
    expect(positionPlayers(ctx.own, "C")).toEqual(positionPlayers(ctx.own, "LW"));
    expect(lineupCoverage(ctx)?.assignments).toHaveLength(2);
    expect(depthInsights(ctx)[0].title).toBe("1 open starting slot");
    ctx.own.players[0].status = "IR+";
    expect(lineupCoverage(ctx)?.assignments).toHaveLength(1);
    expect(productionValue(ctx, ctx.own.players, "season", "G")).toBe(3);
  });
  it("scopes category ranks to dated reviewed complete teams, respecting lower-is-better and ties", () => {
    const ctx = fixture();
    ctx.league.scoring = "categories";
    ctx.league.metrics = [{ key: "GAA", direction: "lower", weight: 1 }];
    ctx.peers = ["a","b","c","d"].map(id => ({ ...ctx.own, id, players: [skater(id,"G")] }));
    for (const { id } of ctx.peers) ctx.evidence[id] = { season: sample({ GA: 1, MIN: 60 }) };
    ctx.peers[2].reviewed = false; ctx.evidence.d.season!.through = "2026-11-30";
    const [comp] = peerComparisons(ctx);
    expect(comp.complete).toBe(false);
    expect(comp.ranked.map(x => [x.team.id, x.rank])).toEqual([["a",1],["b",1],["own",3]]);
    ctx.peers = ctx.peers.slice(0,2); ctx.league.teamCount = 3;
    expect(peerComparisons(ctx)[0].complete).toBe(true);
    ctx.own.reviewed = false;
    expect(peerComparisons(ctx)).toEqual([]);
  });
});

describe("Depth Chart comparisons", () => {
  it("keeps player ranks scoped to complete comparable eligible groups, with a working department handoff", async () => {
    const { createElement } = await import("react");
    const { cleanup, render, screen, fireEvent } = await import("@testing-library/react/pure");
    const { default: DepthChart } = await import("components/FrontOffice/DepthChart");
    const { playerComparison } = await import("./production");
    const ctx = fixture();
    const p = skater("challenger","LW");
    ctx.peers = [{ ...ctx.own, id: "peer", name: "Challengers", players: [p] }];
    ctx.evidence.challenger = { season: sample({ G: 10 }) };
    expect(playerComparison(ctx, ctx.own.players[0], "FP")).toMatchObject({ rank: 2, total: 2, teamCount: 2 });
    const calls: unknown[][] = [];
    try {
      render(createElement(DepthChart, { context: ctx, navigate: (...args) => calls.push(args) }));
      expect(screen.getByText("2 of 3 starting slots can be filled at once.")).toBeTruthy();
      expect(screen.getByText(/2 of 2 comparable C\/LW players/)).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Comparison group"), { target: { value: "G" } });
      expect(screen.getByText("G peer comparison")).toBeTruthy();
      fireEvent.click(screen.getByText("Explore trade with Challengers"));
      expect(calls[0]).toEqual(["trade", { peerId: "peer" }]);
    } finally { cleanup(); }
    ctx.peers[0].players.push(skater("incomplete","C"));
    expect(playerComparison(ctx, ctx.own.players[0], "FP")).toBeNull();
  });
});

describe("position assessment and peer cards", () => {
  it("shows category leads, ties and a whole-roster offset only for aligned peer evidence", async () => {
    const { createElement } = await import("react");
    const { cleanup, render, screen, within, fireEvent } = await import("@testing-library/react/pure");
    const { default: DepthChart } = await import("components/FrontOffice/DepthChart");
    const { peerComparisonReader, positionalRead } = await import("./production");
    const ctx = fixture();
    ctx.league.scoring = "categories";
    ctx.league.metrics = ["G","HIT","BLK","A"].map(key => ({ key, direction: "higher", weight: 1 }));
    const squads = ["own", "East", "West"].map((id,i) => {
      const d = skater(id + "-defense","D"), c = skater(id + "-center","C");
      ctx.evidence[d.id] = { season: sample({ G: [1,4,6][i], HIT: [40,20,30][i], BLK: [20,9,11][i], A: 5 }) };
      ctx.evidence[c.id] = { season: sample({ G: [14,10,10][i], HIT: 5, BLK: 2, A: 6 }) };
      return { ...ctx.own, id, name: id, players: [d,c] };
    });
    ctx.own = squads[0]; ctx.peers = squads.slice(1);
    const reader = peerComparisonReader(ctx);
    expect(positionalRead(reader, "own", "D").map(r => [r.key,r.positionRead?.standing,r.wholeRead?.standing]))
      .toEqual([["G","behind","level"],["HIT","ahead",undefined],["BLK","ahead",undefined],["A","level",undefined]]);
    try {
      render(createElement(DepthChart, { context: ctx, focus: { position: "D" }, navigate: () => {} }));
      const assessment = within(screen.getByRole("region", { name: "Position assessment" }));
      expect(assessment.getByText(/whole roster offsets the gap and matches/).textContent).toContain("15 vs 15");
      const peer = within(screen.getByRole("heading", { name: "East" }).closest("article")!);
      expect(peer.getByText("LW").nextElementSibling?.textContent).toBe("Unknown");
      expect(peer.getByText("D").nextElementSibling?.textContent).toContain("2 of 3");
      expect(peer.getByText("D").nextElementSibling?.textContent).not.toContain("comparable teams");
      const peers = within(screen.getByRole("region", { name: "League peers" }));
      expect(peers.getByText(/Season totals · 2026-10-01 – 2026-12-01/)).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Peer card measure"), { target: { value: "A" } });
      expect(peer.getByText("D").nextElementSibling?.textContent).toContain("Tied 1 of 3");
      // Every row shares the window and coverage, so the section states them once, above the cards, with what the rank counts.
      expect(peers.getByText("Season totals · 2026-10-01 – 2026-12-01 · 3/12 teams covered · rank among comparable teams").closest("article")).toBeNull();
      expect(peer.getByText("D").nextElementSibling?.textContent).not.toContain("teams covered");
    } finally { cleanup(); }
    // With your own roster unreviewed nothing can rank: one line says why and offers the review, with no "Unknown" rows.
    const { PeerCards } = await import("components/FrontOffice/DepthChart");
    let reviews = 0;
    try {
      render(createElement(PeerCards, { context: { ...ctx, own: { ...ctx.own, reviewed: false } }, navigate: () => {}, onReviewRoster: () => { reviews++; } }));
      const peers = within(screen.getByRole("region", { name: "League peers" }));
      expect(peers.queryByText("Unknown")).toBeNull();
      expect(peers.queryByLabelText("Peer card measure")).toBeNull();
      fireEvent.click(peers.getByRole("button", { name: "Review my roster" }));
      expect(reviews).toBe(1);
    } finally { cleanup(); }
    delete ctx.evidence["West-center"].season!.stats.G;
    expect(positionalRead(peerComparisonReader(ctx), "own", "D")[0].wholeRead).toBeNull();
    ctx.league.scoring = "points";
    ctx.league.metrics = [{ key: "G", weight: 3, direction: "higher" }];
    ctx.evidence["West-center"].season!.stats.G = 10;
    const [points] = positionalRead(peerComparisonReader(ctx), "own", "D");
    expect(points).toMatchObject({ key: "FP", positionRead: { value: 3, median: 15, standing:"behind" },
      wholeRead: { value: 45, median: 45, standing:"level" } });
  });
});
