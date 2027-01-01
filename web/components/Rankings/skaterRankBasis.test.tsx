// @vitest-environment jsdom
import { cleanup, render, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ContextualRankingComparisonResponse } from "lib/rankings/comparison";
import { getDefaultMatrixMetricColumns, getMatrixMetricColumn, MATRIX_METRIC_GROUPS } from "lib/rankings/matrixMetricRegistry";
import type { PlayerMatrixMetricCell, PlayerMatrixResponse, PlayerMatrixRow } from "lib/rankings/playerMatrix";

import ComparisonSummaryPanel from "./ComparisonSummaryPanel";
import PlayerMatrixTable from "./PlayerMatrixTable";
import PlayerSnapshotPanel from "./PlayerSnapshotPanel";
import { snapshotRankBasis, matrixRankBasis, comparisonRankBasis } from "./skaterRankBasis";

const metric = "points_per_60";
const column = getMatrixMetricColumn(metric)!;
const date = "2091-01-14";
const groupText = {
  ev: "Each skater is ranked against all skaters in the league in the same spot in their last game, such as first line or second pair",
  pp: "Each skater is ranked against his power-play unit",
  pk: "Each skater is ranked against his penalty-kill group",
  all: "Each skater is ranked against all skaters",
  forward: "Each skater is ranked against forwards",
  defense: "Each skater is ranked against defensemen",
  unknown: "Ranking group unavailable",
  mixed: "Each skater is ranked against his own group; it can differ by column",
  snapshotMixed: "Ranked with his own group; it can differ by column",
  comparisonMixed: "Ranking groups can differ by skater or column",
};

const partialGroup = "; for some values the group isn't known";
const shortLine = "Ranked league-wide with first lines of the last game";

function skater(key: string, id = 701): PlayerMatrixRow {
  const isDefense = key === "P2" || key === "defense" || key === "D";
  const scope = { rank: 3, percentile: 75, qualifiedPeerCount: 9, peerGroupKey: key };
  const cell: PlayerMatrixMetricCell = {
    ...column, metricKey: metric, rawValue: 2.5, formattedValue: "2.50", rank: 3,
    percentile: 75, qualifiedPeerCount: 9, availabilityState: "available",
    availabilityReason: null, sampleConfidence: "high", sourceQualityFlags: [], warnings: [], snapshotDate: date,
    rankScopes: { overall: scope, deployment: scope },
  };
  return {
    entity: { id, name: id === 701 ? "Ivo Alder" : "Kit Wren", position: isDefense ? "D" : "C",
      positionGroup: isDefense ? "defense" : "forward", imageUrl: null },
    team: { id: 8100, name: "Harbor Lanterns", abbreviation: "HLN" },
    deployment: { ev: isDefense ? "P2" : "L1", pp: "PP1", pk: "PK1", confidence: "medium" },
    peerGroup: { key, type: key.startsWith("all") ? "all_skaters" : ["F","D","forward","defense"].includes(key) ? "position" : "deployment" },
    sample: { gamesPlayed: 10, toiSeconds: 8000, toiPerGameSeconds: 800, minimumSampleMet: true, confidence: "high" },
    sort: { metricKey: metric, rank: 3, percentile: 75, rankScopes: cell.rankScopes },
    composite: null, metrics: { [metric]: cell }, tags: [], warnings: [],
  };
}

function matrix(rows: PlayerMatrixRow[]): PlayerMatrixResponse {
  return {
    success: true, rows, selectedPlayerId: 701,
    request: { entity: "skaters", season: 20902091, asOfDate: date, window: "last10",
      position: "F", deployment: "L1", strength: "5v5", minGp: 3, minToiSeconds: 300,
      teamId: null, search: null, peerGroupType: "deployment", sortMetric: metric,
      sortDirection: "desc", sampleConfidence: "all", page: 1, pageSize: 10,
      selectedPlayerId: 701, rankingSourcePreference: "entity_metric_rankings" },
    meta: { generatedAt: date, rowCount: rows.length, totalRankedRows: rows.length, page: 1, pageSize: 10,
      pageCount: 1, sortMetric: metric, sortDirection: "desc", metricGroups: MATRIX_METRIC_GROUPS,
      metricColumns: [column], plannedMetrics: [], unavailableMetrics: [], colorScaleBands: [],
      activePeerGroupDescription: "L1", snapshotDate: date, latestAvailableSnapshotDate: date,
      snapshotUpdatedAt: date, snapshotSelectionReason: null, sourceTable: "entity_metric_rankings", message: null },
  };
}

function readerViews(rows: PlayerMatrixRow[], mode: "overall" | "deployment", payload = matrix(rows)) {
  const comparison: ContextualRankingComparisonResponse = {
    success: true, version: "contextual_ranking_comparison_v1", status: "available",
    request: { entity: "skaters", season: 20902091, window: "last10", metric, subjectCount: rows.length },
    metricColumns: [{metricKey: metric, label: "Points/60", lowerIsBetter: false, source: "invented"}], source: null,
    subjects: rows.map(row => ({key: String(row.entity.id), label: row.entity.name!, row,
      status: "available", reason: null, caveats: []})), caveats: [],
  };
  return [
    <PlayerMatrixTable key="matrix" payload={payload} selectedPlayerId={701} isLoading={false}
      rankMode={mode} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} onSelectPlayer={vi.fn()} onSortMetric={vi.fn()} />,
    <PlayerSnapshotPanel key="snapshot" payload={payload} selectedPlayerId={701} rankMode={mode} rankContext={payload.request} />,
    <ComparisonSummaryPanel key="comparison" payload={comparison} isLoading={false} rankContext={payload.request} />,
  ];
}

function draw(rows: PlayerMatrixRow[], mode: "overall" | "deployment" = "deployment", payload = matrix(rows)) {
  return readerViews(rows, mode, payload).map(view => renderToStaticMarkup(view));
}

function expectLabels(markup: string[], words: string[]) {
  markup.forEach((html, i) => {
    const expected = words[i].endsWith(".") ? words[i] : words[i] + ".";
    expect(html.replaceAll("&#x27;", "\'").split(">" + expected + "<").length - 1).toBe(1);
    expect(html).not.toMatch(/Last \d+ team games:| · mixed| · steady/);
  });
}

describe("skater rank basis on the existing three readers", () => {
  it.each([
    ["L1", groupText.ev, "Ranked league-wide with first lines of the last game"],
    ["P2", groupText.ev, "Ranked league-wide with second pairs of the last game"],
    ["PP1", groupText.pp, "Ranked with his power-play unit"],
    ["PK1", groupText.pk, "Ranked with his penalty-kill group"],
    ["all", groupText.all, "Ranked with all skaters"],
    ["all_skaters", groupText.all, "Ranked with all skaters"],
    ["forward", groupText.forward, "Ranked with forwards"],
    ["D", groupText.defense, "Ranked with defensemen"],
    ["unknown", groupText.unknown, groupText.unknown],
  ])("names returned group %s even if a control suggests another scope", (key, long, short) => {
    expectLabels(draw([skater(key)]), [long, short, long]);
  });

  it("combines lines and pairs once across two skaters", () => {
    expectLabels(draw([skater("L1"), skater("P2",702)]),
      [groupText.ev, "Ranked league-wide with first lines of the last game", groupText.ev]);
  });

  it("keeps the Snapshot sentence inside its existing fact without nesting another fact card", () => {
    const [, snapshot] = draw([skater("L1")]);
    expect(snapshot).not.toMatch(/<dd>[^<]*<div[^>]*>Ranked with/);
  });

  it("explains different known groups across two subjects", () => {
    expectLabels(draw([skater("all"), skater("PP1",702)]),
      [groupText.mixed, "Ranked with all skaters", groupText.comparisonMixed]);
  });

  it("follows the actual scoped numbers and Comparison's separate raw number", () => {
    const row = skater("forward");
    const scopes = {overall: {rank: 8, percentile: 60, qualifiedPeerCount: 18, peerGroupKey: "all"},
      deployment: {rank: 1, percentile: 100, qualifiedPeerCount: 4, peerGroupKey: "L1"}};
    row.sort.rankScopes = row.metrics[metric].rankScopes = scopes;
    const before = JSON.stringify(row);
    expectLabels(draw([row]), [groupText.ev, "Ranked league-wide with first lines of the last game", groupText.forward]);
    const html = draw([row],"overall");
    expectLabels(html, [groupText.all,"Ranked with all skaters",groupText.forward]);
    expect(html[0]).toContain("Overall Rank 8");
    expect(html[2]).toContain("rank 3 of 9");
    expect(JSON.stringify(row)).toBe(before);
  });

  it("uses the raw position pool for absent scopes, even in deployment mode", () => {
    const row = skater("defense");
    delete row.sort.rankScopes;
    delete row.metrics[metric].rankScopes;
    expectLabels(draw([row]), [groupText.defense,"Ranked with defensemen",groupText.defense]);
  });

  it("identifies mixed groups in Matrix but never pairs a rank and percentile from two pools in Snapshot", () => {
    const row = skater("all");
    const partial = {rank: 1, percentile: null, peerGroupKey: "L1", qualifiedPeerCount: 7};
    row.sort.rankScopes = row.metrics[metric].rankScopes = {overall: null, deployment: partial};
    const html = draw([row]);
    expectLabels(html, [groupText.mixed,"Ranked with all skaters",groupText.all]);
    expect(html[1]).toContain("No Deployment value · 75% among all skaters");
    expect(html[1]).not.toContain("75% deployment percentile");
  });

  it("treats an unlabelled scoped value as unknown, without matching by number", () => {
    const row = skater("L1");
    row.metrics[metric].rankScopes!.deployment!.peerGroupKey = null;
    const html = draw([row]);
    expectLabels(html, [groupText.unknown,shortLine,groupText.ev]);
    expect(html[1]).toContain("No Deployment value · 75% among first lines across the league");
    expect(html[1]).not.toContain("75% deployment percentile");
  });

  it("does not invent a last-game role from a conflicting EV badge", () => {
    const row = skater("L1"); row.deployment.ev = "L3";
    expectLabels(draw([row]), [groupText.unknown,groupText.unknown,groupText.unknown]);
  });

  it("makes no group claim for a skater without any ranked value", () => {
    const row = skater("L1");
    row.sort = {...row.sort, rank: null, percentile: null, rankScopes: undefined};
    row.metrics[metric] = {...row.metrics[metric], rank: null, percentile: null, rankScopes: undefined};
    expectLabels(draw([row]), ["No ranked values to show.",groupText.unknown,"No ranked values to show."]);
  });

  it("checks the other visible metric groups, independent of the selected sort", () => {
    const row = skater("L1");
    row.metrics.goals_per_60 = {...row.metrics[metric], metricKey: "goals_per_60",
      rankScopes: {overall: null, deployment: {rank: 2, percentile: 70, qualifiedPeerCount: 8, peerGroupKey: "all"}}};
    const actual = draw([row]);
    expectLabels(actual, [groupText.ev, shortLine, groupText.ev]);
    expect(actual[1]).toContain("No Deployment value");
    expect(actual[1]).not.toContain("70% deployment percentile");
    const page = matrix([row]);
    page.meta.metricColumns.push(getMatrixMetricColumn("goals_per_60")!);
    const html = renderToStaticMarkup(<PlayerMatrixTable payload={page} selectedPlayerId={701} isLoading={false}
      rankMode="deployment" onPageChange={vi.fn()} onPageSizeChange={vi.fn()} onSelectPlayer={vi.fn()} onSortMetric={vi.fn()} />);
    expect(html).toContain(">" + groupText.mixed + ".<");
  });

  it("keeps an earlier metric fallback from borrowing the current game's line", () => {
    const row = skater("L1");
    row.metrics.goals_per_60 = {...row.metrics[metric], metricKey: "goals_per_60",
      rankScopes: undefined, snapshotDate: "2091-01-11"};
    expectLabels(draw([row]), [groupText.ev, shortLine+partialGroup, groupText.ev]);
  });
  it("retains a common basis with one unknown skater in ten", () => {
    const rows = Array.from({length: 10}, (_, i) => skater(i === 9 ? "unknown" : "L1", 701+i));
    expectLabels(draw(rows), [groupText.ev+partialGroup, shortLine, groupText.ev+partialGroup]);
  });

  it.each(["PP1", "PK1"] as const)("names the actual even-strength pool under the %s deployment filter", unit => {
    const row = skater(unit);
    const isDefense = unit === "PK1";
    if (isDefense) {
      row.entity.positionGroup = "defense";
      row.entity.position = "D";
      row.deployment.ev = "P2";
    }
    const scopes = {overall: null, deployment: {rank: 1, percentile: 100, qualifiedPeerCount: 4, peerGroupKey: row.deployment.ev}};
    row.sort.rankScopes = row.metrics[metric].rankScopes = scopes;
    const page = matrix([row]);
    page.request.deployment = unit;
    expectLabels(draw([row], "deployment", page), [
      "Each skater is ranked against the same even-strength line or pair as in his last game",
      isDefense ? "Ranked with the even-strength pair of his last game" : "Ranked with the even-strength line of his last game",
      isDefense ? groupText.pk : groupText.pp,
    ]);
  });

  it.each(["pp", "pk"] as const)("uses the raw EV group in Comparison under %s strength", strength => {
    const row = skater("L1");
    const unit = strength === "pp" ? "PP1" : "PK1";
    const scopes = {overall: null, deployment: {rank: 2, percentile: 60, qualifiedPeerCount: 4, peerGroupKey: unit}};
    row.sort.rankScopes = row.metrics[metric].rankScopes = scopes;
    const page = matrix([row]);
    page.request.deployment = "all";
    page.request.strength = strength;
    expectLabels(draw([row], "deployment", page), [
      strength === "pp" ? groupText.pp : groupText.pk,
      strength === "pp" ? "Ranked with his power-play unit" : "Ranked with his penalty-kill group",
      "Each skater is ranked against the same even-strength line or pair as in his last game",
    ]);
  });

  it("retains the common basis when one of twelve visible metric dates is older", () => {
    const row = skater("L1");
    const page = matrix([row]);
    const columns = getDefaultMatrixMetricColumns({strength: "5v5"}).filter(c => c.groupKey !== "overall_context").slice(0,12);
    expect(columns).toHaveLength(12);
    expect(columns.some(c => c.metricKey === metric)).toBe(true);
    const older = columns.find(c => c.metricKey !== metric)!.metricKey;
    for (const c of columns) {
      row.metrics[c.metricKey] = {...row.metrics[metric], metricKey: c.metricKey, groupKey: c.groupKey,
        snapshotDate: c.metricKey === older ? "2091-01-11" : date};
    }
    page.meta.metricColumns = columns;
    expect(Object.values(row.metrics).filter(c => c.snapshotDate !== date)).toHaveLength(1);
    expectLabels(draw([row], "deployment", page), [groupText.ev+partialGroup, shortLine+partialGroup, groupText.ev]);
  });

  it("keeps the mixed wording when one other skater has an unknown group", () => {
    expectLabels(draw([skater("all"), skater("PP1",702), skater("unknown",703)]),
      [groupText.mixed, "Ranked with all skaters", groupText.comparisonMixed]);
  });

  it("keeps the original sentence for all known rows and the unavailable sentence for none", () => {
    const keys = ["L1", "unknown"];
    for (const key of keys) {
      const rows = Array.from({length: 10}, (_, i) => skater(key, 701+i));
      expectLabels(draw(rows), key === "L1" ? [groupText.ev, shortLine, groupText.ev] : Array(3).fill(groupText.unknown));
    }
  });

  it("replaces a known label on a filter switch in all three mounted readers", () => {
    const known = [skater("L1")], next = [skater("unknown")];
    const after = matrix(next);
    after.request = {...after.request, position: "D", deployment: "all", peerGroupType: "position"};
    const updated = readerViews(next, "deployment", after);
    const mounts = readerViews(known, "deployment").map(view => render(view));
    try {
      mounts.forEach((mount, index) => {
        const ui = within(mount.container);
        const previous = (index === 1 ? shortLine : groupText.ev) + ".";
        expect(ui.getByText(previous)).toBeTruthy();
        mount.rerender(updated[index]);
        expect(ui.queryByText(previous)).toBeNull();
        expect(ui.getByText(groupText.unknown + ".")).toBeTruthy();
      });
    } finally {
      cleanup();
    }
  });

});

const ratings = ["offense_rating", "defense_rating", "mcm_score"] as const;
const ratingClause = ". Off, Def and MCM are ranked against all skaters.";
const teamSpot = "Each skater is ranked against his teammates in the same spot in their last game, such as first line or second pair";

function seasonPage(rows: PlayerMatrixRow[], ratingKeys: readonly typeof ratings[number][] = []) {
  const page = matrix(rows);
  page.request = {...page.request, window: "season", deployment: "all", position: "all", peerGroupType: "all_skaters"};
  for (const key of ratingKeys) {
    const definition = getMatrixMetricColumn(key)!;
    page.meta.metricColumns.push(definition);
    for (const row of rows) {
      row.metrics[key] = {...row.metrics[metric], ...definition, sourceQualityFlags: [...definition.sourceQualityFlags], rankScopes: {overall: null, deployment: null}};
    }
  }
  return page;
}

function withSpot(rawKey: string, id = 701) {
  const row = skater(rawKey, id);
  const spot = {rank: 1, percentile: 100, qualifiedPeerCount: 24, peerGroupKey: row.deployment.ev};
  row.sort.rankScopes = row.metrics[metric].rankScopes = {...row.sort.rankScopes!, deployment: spot};
  return row;
}

describe("league and team pools of the displayed skater numbers", () => {
  it("ends each single sentence with one period when a rating has two different groups", () => {
    const row = withSpot("all");
    const page = seasonPage([row], ["offense_rating"]);
    row.metrics.offense_rating.rankScopes!.deployment = {
      rank: 1, percentile: null, peerGroupKey: "forward", qualifiedPeerCount: 7,
    };
    const actual = draw([row], "deployment", page);
    expectLabels(actual, [
      "Each skater is ranked against his own group; it can differ by column.",
      shortLine + ". Off is ranked against all skaters.",
      "Each skater is ranked against all skaters.",
    ]);
    expect(actual[1]).toContain("75% among all skaters · Small peer group: 9 qualified peers · no Deployment value");
  });

  it.each([["F", "forwards"], ["D", "defensemen"]] as const)("names both team and %s in all three readers", (position, noun) => {
    const row = skater("8100");
    row.entity.positionGroup = position === "D" ? "defense" : "forward";
    const page = seasonPage([row]); Object.assign(page.request, {teamId: 8100, position, peerGroupType: "team"});
    const long = "Each skater is ranked against his team's "+noun;
    expectLabels(draw([row], "overall", page), [long, "Ranked with his team's "+noun, long]);
  });

  it("separates the team's full Overall stats from ratings and raw Comparison restricted to its first line", () => {
    const row = withSpot("8100");
    row.metrics[metric].rankScopes!.overall!.qualifiedPeerCount = 20;
    const page = seasonPage([row], ratings);
    Object.assign(page.request, {teamId: 8100, deployment: "L1", peerGroupType: "team"});
    const clause = ". Off, Def and MCM are ranked against his team's first line.";
    expectLabels(draw([row], "overall", page), [
      "Each skater is ranked against his teammates"+clause,
      "Ranked with his teammates"+clause,
      "Each skater is ranked against his team's first line",
    ]);
    expectLabels(draw([row], "deployment", page), [teamSpot,
      "Ranked with his team's first line of the last game", "Each skater is ranked against his team's first line"]);
  });

  it("uses TJ's exact season sentence and the ratings actually visible", () => {
    const row = withSpot("all"); const page = seasonPage([row], ratings);
    expectLabels(draw([row], "deployment", page), [groupText.ev+ratingClause, shortLine+ratingClause, groupText.all]);
    page.meta.metricColumns = page.meta.metricColumns.filter(c => c.metricKey === metric || c.metricKey === "offense_rating");
    expectLabels(draw([row], "deployment", page), [groupText.ev+". Off is ranked against all skaters.", shortLine+ratingClause, groupText.all]);
    page.meta.metricColumns = [column];
    expectLabels(draw([row], "deployment", page), [groupText.ev, shortLine+ratingClause, groupText.all]);
  });

  it("omits the ratings clause for unpublished last-ten ratings", () => {
    const row = withSpot("all"); const page = seasonPage([row], ratings);
    page.request.window = "last10";
    for (const k of ratings) Object.assign(row.metrics[k], {availabilityState:"unavailable", rawValue:null, rank:null, percentile:null});
    expectLabels(draw([row], "deployment", page), [groupText.ev, shortLine, groupText.all]);
  });

  it("names a missing spot only when the displayed statistic really falls back", () => {
    const unplaced = skater("all",702); unplaced.deployment.ev = null;
    unplaced.sort.rankScopes = unplaced.metrics[metric].rankScopes = {overall:null, deployment:null};
    const placed = withSpot("all"); const rows=[placed,unplaced]; const page=seasonPage(rows,ratings);
    const before=JSON.stringify(rows);
    expectLabels(draw(rows,"deployment",page), ["Each skater is ranked against all skaters in the league in the same spot in their last game, such as first line or second pair. Off, Def, MCM and skaters without a spot are ranked against all skaters.",
      shortLine+ratingClause, groupText.all]);
    expect(JSON.stringify(rows)).toBe(before);
    const one = seasonPage([{...unplaced, metrics: {[metric]: unplaced.metrics[metric]}}]);
    one.selectedPlayerId = unplaced.entity.id;
    const only = renderToStaticMarkup(<PlayerSnapshotPanel payload={one} selectedPlayerId={unplaced.entity.id} rankMode="deployment" />);
    expect(only).toContain(">No last-game spot. Ranked with all skaters.<");
    unplaced.peerGroup.key="unknown";
    expectLabels(draw(rows,"deployment",page), [groupText.ev+". Off, Def and MCM are ranked against all skaters"+partialGroup+".", shortLine+ratingClause, groupText.all+partialGroup]);
  });

  it("uses the team's actual pool when no deployment spot exists", () => {
    const placed=withSpot("8100"), missing=skater("8100",702);
    missing.deployment.ev=null; missing.sort.rankScopes=missing.metrics[metric].rankScopes={overall:null,deployment:null};
    const page=seasonPage([placed,missing],ratings); Object.assign(page.request,{teamId:8100,position:"F",peerGroupType:"team"});
    const clause=". Off, Def and MCM are ranked against his team's forwards.";
    expectLabels(draw([placed,missing],"deployment",page), [teamSpot+". Off, Def, MCM and skaters without a spot are ranked against his team's forwards.",
      "Ranked with his team's first line of the last game"+clause,"Each skater is ranked against his team's forwards"]);
  });

  it.each([
    [[], "Skaters without a spot are ranked against all skaters."],
    [["defense_rating"], "Def and skaters without a spot are ranked against all skaters."],
    [["mcm_score"], "MCM and skaters without a spot are ranked against all skaters."],
    [["offense_rating", "mcm_score"], "Off, MCM and skaters without a spot are ranked against all skaters."],
  ] as [Array<typeof ratings[number]>, string][])("names just the displayed exceptions for %j", (visible, ending) => {
    const unplaced = skater("all", 702);
    unplaced.deployment.ev = null;
    unplaced.sort.rankScopes = unplaced.metrics[metric].rankScopes = {overall: null, deployment: null};
    const rows = [withSpot("all"), unplaced];
    const page = seasonPage(rows, ratings);
    page.meta.metricColumns = page.meta.metricColumns.filter(c => c.metricKey === metric || visible.some(k => k === c.metricKey));
    expectLabels(draw(rows, "deployment", page), [groupText.ev + ". " + ending, shortLine + ratingClause, groupText.all]);
  });

  it("keeps a visible sort rating and omits other hidden ratings", () => {
    const row = withSpot("all");
    const page = seasonPage([row], ratings);
    row.sort = {...row.sort, metricKey: "defense_rating", rankScopes: {overall:null, deployment:null}};
    page.request.sortMetric = "defense_rating";
    page.meta.metricColumns = [column];
    expectLabels(draw([row], "deployment", page), [groupText.ev + ". Def is ranked against all skaters.", shortLine + ratingClause, groupText.all]);
  });

  it("combines the selected card's shared fallback and names two genuinely different team groups separately", () => {
    const missing = skater("all", 702);
    missing.deployment.ev = null;
    missing.sort.rankScopes = missing.metrics[metric].rankScopes = {overall:null, deployment:null};
    const page = seasonPage([missing], ratings);
    page.selectedPlayerId = missing.entity.id;
    const card = () => renderToStaticMarkup(<PlayerSnapshotPanel payload={page} selectedPlayerId={missing.entity.id} rankMode="deployment" />).replaceAll("&#x27;", "'");
    expect(card()).toContain(">No last-game spot. Ranked with all skaters for stats, Off, Def and MCM.<");
    missing.peerGroup.key = "forward";
    const placed = withSpot("8100");
    const teamPage = seasonPage([placed, missing], ratings);
    teamPage.request.teamId = 8100;
    teamPage.request.peerGroupType = "team";
    expectLabels(draw([placed, missing], "deployment", teamPage), [
      teamSpot + ". Off, Def and MCM are ranked against all his teammates. Skaters without a spot are ranked against his team's forwards.",
      "Ranked with his team's first line of the last game. Off, Def and MCM are ranked against all his teammates.",
      groupText.comparisonMixed,
    ]);
    const teamCard = renderToStaticMarkup(<PlayerSnapshotPanel payload={teamPage} selectedPlayerId={missing.entity.id} rankMode="deployment" />).replaceAll("&#x27;", "'");
    expect(teamCard).toContain(">No last-game spot. Ranked with his team's forwards. Off, Def and MCM are ranked against all his teammates.<");
  });

  it.each([
    ["F", false, "all forwards"], ["D", false, "all defensemen"], ["all", true, "all his teammates"],
    ["F", true, "his team's forwards"], ["D", true, "his team's defensemen"],
  ] as const)("names the evidenced %s pool with team filter %s", (position, team, group) => {
    const raw = team ? "8100" : position;
    const placed = withSpot(raw);
    const missing = skater(raw, 702);
    if (position === "D") {
      placed.entity.positionGroup = missing.entity.positionGroup = "defense";
      placed.deployment.ev = "P2";
      placed.sort.rankScopes!.deployment!.peerGroupKey = "P2";
    }
    missing.deployment.ev = null;
    missing.sort.rankScopes = missing.metrics[metric].rankScopes = {overall:null, deployment:null};
    const rows = [placed, missing];
    const page = seasonPage(rows, ratings);
    Object.assign(page.request, {position, teamId:team ? 8100 : null, peerGroupType:team ? "team" : "position"});
    const matrixWords = (team ? teamSpot : groupText.ev) + ". Off, Def, MCM and skaters without a spot are ranked against " + group + ".";
    expect(draw(rows, "deployment", page)[0].replaceAll("&#x27;", "'")).toContain(">" + matrixWords + "<");
    page.meta.metricColumns = [column];
    const hiddenWords = (team ? teamSpot : groupText.ev) + ". Skaters without a spot are ranked against " + group + ".";
    expect(draw(rows, "deployment", page)[0].replaceAll("&#x27;", "'")).toContain(">" + hiddenWords + "<");
  });

  it.each(["L1","P2"] as const)("omits the rating sentence when the selected %s is the actual pool for both", spot => {
    const row = skater(spot);
    const page = seasonPage([row], ratings);
    page.request.deployment = spot;
    page.request.peerGroupType = "deployment";
    const card = spot === "P2" ? "Ranked league-wide with second pairs of the last game" : shortLine;
    expectLabels(draw([row], "deployment", page), [groupText.ev, card, groupText.ev]);
  });

  it("keeps the narrower raw group when the Overall scope is genuinely missing", () => {
    const row=skater("8100"); row.metrics[metric].rankScopes=row.sort.rankScopes={overall:null,deployment:null};
    const page=seasonPage([row]); Object.assign(page.request,{teamId:8100,position:"F",deployment:"L1",peerGroupType:"team"});
    const str="Each skater is ranked against his team's first line";
    expectLabels(draw([row],"overall",page),[str,"Ranked with his team's first line",str]);
  });
});

it("withholds contradictory team and position evidence, including a cached card", () => {
  const row=skater("8100");
  const page=seasonPage([row]);
  Object.assign(page.request,{teamId:8100,position:"D",peerGroupType:"team"});
  expectLabels(draw([row],"overall",page),Array(3).fill(groupText.unknown));
});

it("keeps the position restriction for a proven special-teams unit on the selected team", () => {
  const row=skater("PP1"); const page=seasonPage([row]);
  Object.assign(page.request,{teamId:8100,position:"F",deployment:"PP1"});
  const pool="forwards in his team's first power-play unit";
  expectLabels(draw([row],"deployment",page),["Each skater is ranked against "+pool,"Ranked with "+pool,"Each skater is ranked against "+pool]);
});

it("withholds an indistinguishable team Overall fallback while naming the raw first-line pool", () => {
  const row = skater("8100");
  const page = seasonPage([row]);
  Object.assign(page.request, {teamId: 8100, deployment: "L1", peerGroupType: "team"});
  const html = draw([row], "overall", page);
  expectLabels(html, [
    groupText.unknown, "Ranked with his team's first line", "Each skater is ranked against his team's first line",
  ]);
  expect(html[1].replaceAll("&#x27;", "'")).toContain("No Overall value · 75% among his team's first line");
  expect(html[1]).not.toContain("75% overall percentile");
});

// 56B R2, REC's exact counts-only gap shape. All 16 ordinary values other
// than SAX remain valid; empty SAX says available and reason null, with scope
// records but neither displayed field. Ratings may independently be absent.
const emptySaxScope = { rank:null, percentile:null, qualifiedPeerCount:0, peerGroupKey:"all" };
function saxGapRow(id=701) {
  const row = skater("all",id);
  const template = row.metrics[metric];
  const columns = getDefaultMatrixMetricColumns({strength:"5v5"});
  expect(columns).toHaveLength(21);
  row.metrics = Object.fromEntries(columns.map(definition => {
    const k = definition.metricKey;
    const cell: PlayerMatrixMetricCell = {...template,...definition, metricKey:k, sourceQualityFlags:[], rankScopes:{
      overall:{rank:3,percentile:75,qualifiedPeerCount:9,peerGroupKey:"all"},
      deployment:{rank:3,percentile:75,qualifiedPeerCount:9,peerGroupKey:"L1"},
    }};
    if (["offense_rating","defense_rating","mcm_score","beast_tier"].includes(k)) {
      Object.assign(cell,{availabilityState:"unavailable",availabilityReason:"Synthetic missing input",rank:null,percentile:null,rankScopes:{overall:null,deployment:null}});
    }
    if (k==="sax_percentage") Object.assign(cell,{availabilityState:"available",availabilityReason:null,rawValue:null,formattedValue:null,
      rank:null,percentile:null,qualifiedPeerCount:0,rankScopes:{overall:{...emptySaxScope},deployment:{...emptySaxScope}}});
    return [k,cell];
  }));
  row.sort.rankScopes=row.metrics[metric].rankScopes;
  return row;
}
const cleanContext = { strength:"5v5", deployment:"all", position:"all", teamId:null } as const;

describe("56B R2 empty values are not unknown ranking groups", () => {
  it.each(["overall","deployment"] as const)("ignores exact live blank SAX in %s and keeps Matrix's known group", mode => {
    const row = saxGapRow();
    const frozen = JSON.stringify(row);
    const expectedMatrix = mode==="overall" ? groupText.all : groupText.ev;
    const expectedSnapshot = mode==="overall" ? "Ranked with all skaters" : shortLine;
    const columns = Object.keys(row.metrics);
    expect(matrixRankBasis([row],mode,columns,cleanContext)).toBe(expectedMatrix+".");
    expect(snapshotRankBasis(row,mode,cleanContext)).toBe(expectedSnapshot+".");
    expect(JSON.stringify(row)).toBe(frozen);
  });

  it.each(["overall","deployment"] as const)("preserves real rank-only and percentile-only unknown groups in %s", mode => {
    const expected = mode==="overall" ? "Ranked with all skaters" : shortLine;
    for (const field of ["rank","percentile"] as const) {
      const row = saxGapRow();
      const cell=row.metrics.sax_percentage;
      cell.rankScopes![mode]={...emptySaxScope,peerGroupKey:null,[field]:field==="rank"?3:75};
      expect(snapshotRankBasis(row,mode,cleanContext)).toBe(expected+partialGroup+".");
      cell.rankScopes![mode]={...emptySaxScope};
      row.peerGroup.key="unproved";
      cell[field]=field==="rank"?3:75;
      expect(snapshotRankBasis(row,mode,cleanContext)).toBe(expected+partialGroup+".");
    }
  });

  it.each(["overall","deployment"] as const)("keeps nothing-known fallback when all ordinary values are blank in %s", mode => {
    const row=saxGapRow();
    row.metrics={sax_percentage:row.metrics.sax_percentage};
    row.sort={metricKey:"sax_percentage",rank:null,percentile:null,rankScopes:row.metrics.sax_percentage.rankScopes};
    expect(snapshotRankBasis(row,mode,cleanContext)).toBe(groupText.unknown+".");
    expect(matrixRankBasis([row],mode,Object.keys(row.metrics),cleanContext)).toBe("No ranked values to show.");
    expect(comparisonRankBasis([row],"sax_percentage",cleanContext)).toBe("No ranked values to show.");
  });

  it("retains Comparison's exact proven and all-empty group controls", () => {
    const known=saxGapRow(702), blank=saxGapRow();
    Object.assign(known.metrics.sax_percentage,{rank:3,percentile:75,qualifiedPeerCount:9});
    expect(comparisonRankBasis([known],"sax_percentage",cleanContext)).toBe(groupText.all+".");
    expect(comparisonRankBasis([blank,blank],"sax_percentage",cleanContext)).toBe("No ranked values to show.");
    for (const field of ["rank","percentile"] as const) {
      const unknown=saxGapRow();
      unknown.peerGroup.key="unproved";
      unknown.metrics.sax_percentage[field]=field==="rank"?3:75;
      expect(comparisonRankBasis([known,unknown],"sax_percentage",cleanContext)).toBe(groupText.all+partialGroup+".");
    }
  });
});

// 55: table sorting and showing only SAX, and comparison by SAX. Use the
// exact previously observed available-empty shape, no real data.
const saxColumn=getMatrixMetricColumn("sax_percentage")!;
function saxOnly(id=701, valid=false) {
  const row=saxGapRow(id);
  const cell=row.metrics.sax_percentage;
  if(valid) Object.assign(cell,{rawValue:2.4,formattedValue:"2.4",rank:3,percentile:75,qualifiedPeerCount:9,
    rankScopes:{overall:{rank:3,percentile:75,qualifiedPeerCount:9,peerGroupKey:"all"},
      deployment:{rank:3,percentile:75,qualifiedPeerCount:9,peerGroupKey:"L1"}}});
  row.metrics={sax_percentage:cell};
  row.sort={metricKey:"sax_percentage",rank:cell.rank,percentile:cell.percentile,rankScopes:cell.rankScopes};
  return row;
}
function saxReaders(rows: PlayerMatrixRow[], mode: "overall"|"deployment") {
  const page=matrix(rows);
  Object.assign(page.request,cleanContext,{sortMetric:"sax_percentage"});
  Object.assign(page.meta,{sortMetric:"sax_percentage",metricColumns:[saxColumn]});
  const comparison: ContextualRankingComparisonResponse={
    success:true,version:"contextual_ranking_comparison_v1",status:"available",
    request:{entity:"skaters",season:20902091,window:"last10",metric:"sax_percentage",subjectCount:rows.length},
    metricColumns:[{metricKey:"sax_percentage",label:"SAX%",lowerIsBetter:false,source:"invented"}],source:null,
    subjects:rows.map(row=>({key:String(row.entity.id),label:row.entity.name!,row,status:"available",reason:null,caveats:[]})),caveats:[],
  };
  return [
    renderToStaticMarkup(<PlayerMatrixTable payload={page} selectedPlayerId={701} isLoading={false}
      rankMode={mode} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} onSelectPlayer={vi.fn()} onSortMetric={vi.fn()}/>),
    renderToStaticMarkup(<ComparisonSummaryPanel payload={comparison} isLoading={false} rankContext={page.request}/>),
  ];
}

describe.each(["overall","deployment"] as const)("55 empty displayed rankings in %s", mode=>{
  const expected=mode==="overall"?groupText.all:groupText.ev;
  it("ignores an available-empty SAX row beside a genuinely ranked row in actual table and Comparison",()=>{
    const rows=[saxOnly(701),saxOnly(702,true)];
    const frozen=JSON.stringify(rows);
    expectLabels(saxReaders(rows,mode),[expected,groupText.all]);
    expect(JSON.stringify(rows)).toBe(frozen);
  });
  it("does not claim a group exists or is unknown when all shown SAX ranks and percentiles are absent",()=>{
    expectLabels(saxReaders([saxOnly(701),saxOnly(702)],mode),["No ranked values to show.","No ranked values to show."]);
  });
  it("keeps actual unknown groups from rank-only or percentile-only evidence",()=>{
    const known=saxOnly(702,true);
    for(const field of ["rank","percentile"] as const){
      const unknown=saxOnly(701);
      unknown.peerGroup.key="unproved";
      const cell=unknown.metrics.sax_percentage;
      cell[field]=field==="rank"?3:0; // genuine zero percentile is evidence
      unknown.sort[field]=cell[field];
      expectLabels(saxReaders([known,unknown],mode),[expected+partialGroup,groupText.all+partialGroup]);
      expectLabels(saxReaders([unknown],mode),[groupText.unknown,groupText.unknown]);
    }
  });
  it("keeps missing cells and subjects careful while ignoring unavailable-empty evidence",()=>{
    const known=saxOnly(702,true), unavailable=saxOnly(701), absent=saxOnly(703);
    Object.assign(unavailable.metrics.sax_percentage,{availabilityState:"unavailable",availabilityReason:"source pending"});
    delete absent.metrics.sax_percentage;
    expectLabels(saxReaders([known,unavailable],mode),[expected,groupText.all]);
    expectLabels(saxReaders([unavailable],mode),["No ranked values to show.","No ranked values to show."]);
    expect(matrixRankBasis([absent],mode,["sax_percentage"],cleanContext)).toBe(groupText.unknown+".");
    expect(comparisonRankBasis([saxOnly(),null],"sax_percentage",cleanContext)).toBe(groupText.unknown+".");
    expect(matrixRankBasis([],mode,["sax_percentage"],cleanContext)).toBe(groupText.unknown+".");
    expect(comparisonRankBasis([],"sax_percentage",cleanContext)).toBe(groupText.unknown+".");
  });
  it("keeps a genuine hidden sort rank because its rank column is still shown",()=>{
    const row=saxGapRow();
    expect(matrixRankBasis([row],mode,["sax_percentage"],cleanContext)).toBe(expected+".");
  });
});

describe.each(["overall","deployment"] as const)("55 R2 unavailable empty values and real evidence in %s", mode=>{
  const expected=mode==="overall"?groupText.all:groupText.ev;
  it.each([
    ["available","unavailable reason"],
    ["unavailable",null],
    ["unavailable","missing inputs"],
  ] as const)("does not infer unknown group from %s with reason %s and no ranked fields",(availabilityState,availabilityReason)=>{
    const blank=saxOnly(), known=saxOnly(702,true);
    Object.assign(blank.metrics.sax_percentage,{availabilityState,availabilityReason});
    expectLabels(saxReaders([known,blank],mode),[expected,groupText.all]);
    expectLabels(saxReaders([blank],mode),["No ranked values to show.","No ranked values to show."]);
  });
  it("does not discard actual raw rank/zero percentile or opposite-scope evidence",()=>{
    const known=saxOnly(702,true);
    const opposite=mode==="overall"?"deployment":"overall";
    const unavailable=saxOnly();
    Object.assign(unavailable.metrics.sax_percentage,{availabilityState:"unavailable",availabilityReason:"missing inputs"});
    unavailable.metrics.sax_percentage.rankScopes![opposite]={...emptySaxScope,rank:3};
    unavailable.sort.rankScopes=unavailable.metrics.sax_percentage.rankScopes;
    expect(matrixRankBasis([known,unavailable],mode,["sax_percentage"],cleanContext)).toBe(expected+partialGroup+".");
    expect(comparisonRankBasis([known,unavailable],"sax_percentage",cleanContext)).toBe(groupText.all+partialGroup+".");
    for(const field of ["rank","percentile"] as const){
      const partial=saxOnly();
      partial.peerGroup.key="unproved";
      Object.assign(partial.metrics.sax_percentage,{availabilityState:"unavailable",availabilityReason:"missing inputs",[field]:field==="rank"?3:0});
      partial.sort[field]=partial.metrics.sax_percentage[field];
      expectLabels(saxReaders([known,partial],mode),[expected+partialGroup,groupText.all+partialGroup]);
    }
  });
});
