import { describe, expect, it } from "vitest";

import { applyFantraxRosterCsv, fantraxCsvDestinationBlock, parseFantraxRosterCsv } from "./fantraxRosterCsv";
import type { PlanningPlayer } from "./planningTypes";
import { defaultWorkspace } from "./workspace";

// SYNTHETIC files and players only; the header set is FHFH's documented contract, not a verified Fantrax export.
const base: PlanningPlayer = { id: "", nhlId: null, name: "", teamAbbreviation: null, eligiblePositions: [], playerClass: "skater",
  availability: "rostered", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] };
const p = (id: string, name: string, team: string, positions: string[], goalie = false): PlanningPlayer =>
  ({ ...base, id, nhlId: Number(id), name, teamAbbreviation: team, eligiblePositions: positions, playerClass: goalie ? "goalie" : "skater", eligibilityVerified: true });
const catalog = [
  p("1001", "Avery Alpha", "AAA", ["D"]), p("1002", "Blake Bravo", "BBB", ["C"]), p("1003", "Casey Charlie", "CCC", ["G"], true),
  p("1004", "Sam Same", "AAA", ["LW"]), p("1005", "Sam Same", "AAA", ["RW"]), p("1006", "Dana Delta", "DDD", ["C"]),
  p("1007", "Eli Echo", "EEE", ["LW"]),
];
const fileA = ["Pos,Player,Team,Eligible,Salary,Contract",
  "SKT,\"Alpha, Avery\",AAA,\"RW,D\",9999999,3 years", "C,Blake Bravo,BBB,C,1,", "IR,Casey Charlie,CCC,G,1,",
  "Min,Prospect Nobody,ZZZ,C,1,", "Res,Sam Same,AAA,LW,1,", "C,Dana Delta,XXX,C,1,"].join("\n");
const fileB = ["Pos,Player,Team,Eligible", "LW,Eli Echo,EEE,LW"].join("\n");
const named = (league: string) => { const workspace = defaultWorkspace(); workspace.context = { ...workspace.context, leagueId: league }; return workspace; };

describe("Fantrax roster CSV", () => {
  it("keeps a flexible SKT slot apart from RW/D eligibility, maps reserve slots and drops salary", () => {
    const result = parseFantraxRosterCsv(fileA, catalog);
    if (!result.ok) throw new Error(result.error);
    expect(result.rows.map((row) => [row.name, row.slot, row.status, row.eligiblePositions.join("/"), row.match.kind])).toEqual([
      ["Avery Alpha", "SKT", "active", "RW/D", "matched"], ["Blake Bravo", "C", "active", "C", "matched"],
      ["Casey Charlie", "IR", "IR", "G", "matched"], ["Prospect Nobody", "Min", "NA", "C", "unmatched"],
      ["Sam Same", "Res", "bench", "LW", "ambiguous"], ["Dana Delta", "C", "active", "C", "ambiguous"]]);
    expect(JSON.stringify(result)).not.toMatch(/9999999|3 years/);
  });

  it.each([
    ["an unknown column", "Pos,Player,Team,Eligible,Status\nC,Blake Bravo,BBB,C,Act", /Unrecognized columns: Status/],
    ["a missing column", "Player,Team,Eligible\nBlake Bravo,BBB,C", /Missing: Pos/],
    ["a slot written as eligibility", "Pos,Player,Team,Eligible\nSKT,Blake Bravo,BBB,SKT", /positions FHFH can't read: "SKT"/],
    ["an unknown lineup slot", "Pos,Player,Team,Eligible\nTAXI,Blake Bravo,BBB,C", /lineup slot "TAXI", which FHFH doesn't read yet/],
    ["a ragged row", "Pos,Player,Team,Eligible\nC,Blake Bravo,BBB", /Line 2 has 3 cells/],
    ["a duplicate player", "Pos,Player,Team,Eligible\nC,Blake Bravo,BBB,C\nRes,\"Bravo, Blake\",BBB,C", /appears twice/],
    ["a name-per-line list", "Blake Bravo\nAvery Alpha", /isn't the Fantrax roster file/],
    ["no players", "Pos,Player,Team,Eligible\n", /no players/],
  ])("fails visibly on %s and adds nothing", (_label, content, message) => {
    const result = parseFantraxRosterCsv(content, catalog);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toMatch(message);
  });

  it("fills only an empty, named Manual roster, with file status, league eligibility and the unmatched kept visible", () => {
    const result = parseFantraxRosterCsv(fileA, catalog);
    if (!result.ok) throw new Error(result.error);
    const next = applyFantraxRosterCsv(named("League A"), result.rows, { positionsConfirmed: false });
    expect(next.roster).toEqual([{ playerId: "1001", position: "active" }, { playerId: "1002", position: "active" }, { playerId: "1003", position: "IR" }]);
    expect(next.manualPlayers.find((player) => player.id === "1001")).toMatchObject({ eligiblePositions: ["RW", "D"], eligibilityVerified: false });
    expect(next.manualPlayers.find((player) => player.id === "1003")).toMatchObject({ reserveEligibility: ["IR"] });
    expect(next.unresolvedNames).toEqual(["Prospect Nobody", "Sam Same", "Dana Delta"]);
    expect(applyFantraxRosterCsv(named("League A"), result.rows, { positionsConfirmed: true }).manualPlayers.every((player) => player.eligibilityVerified)).toBe(true);
  });

  it("keeps two leagues apart across A → B → A: a file never appends to or relabels a filled roster", () => {
    const a = parseFantraxRosterCsv(fileA, catalog), b = parseFantraxRosterCsv(fileB, catalog);
    if (!a.ok || !b.ok) throw new Error("fixture");
    const leagueA = applyFantraxRosterCsv(named("League A"), a.rows, { positionsConfirmed: true });
    expect(fantraxCsvDestinationBlock(leagueA)).toMatch(/already holds 3 players/);
    expect(() => applyFantraxRosterCsv(leagueA, b.rows, { positionsConfirmed: true })).toThrow(/already holds 3 players/);
    const leagueB = applyFantraxRosterCsv(named("League B"), b.rows, { positionsConfirmed: true });
    expect(leagueB.roster.map((entry) => entry.playerId)).toEqual(["1007"]);
    expect(() => applyFantraxRosterCsv(leagueB, a.rows, { positionsConfirmed: true })).toThrow(/already holds 1 player/);
    expect(leagueA.roster.map((entry) => entry.playerId)).toEqual(["1001", "1002", "1003"]);
    expect(fantraxCsvDestinationBlock(defaultWorkspace())).toMatch(/Name this roster's league/);
    const yahoo = named("League A"); yahoo.context = { ...yahoo.context, provider: "yahoo" };
    expect(fantraxCsvDestinationBlock(yahoo)).toMatch(/Switch Source to Manual/);
  });
});
