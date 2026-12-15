import { describe, expect, it } from "vitest";

import { applyFantraxRosterCsv, fantraxCsvDestinationBlock, parseFantraxRosterCsv } from "./fantraxRosterCsv";
import type { PlanningPlayer } from "./planningTypes";
import { defaultWorkspace } from "./workspace";

// SYNTHETIC players and values. The file layout and header rows copy the structure of a real Fantrax roster export
// (Chef #146: section lines, one header per section, totals rows); no real player, team or stat value is used.
const base: PlanningPlayer = { id: "", nhlId: null, name: "", teamAbbreviation: null, eligiblePositions: [], playerClass: "skater",
  availability: "rostered", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] };
const p = (id: string, name: string, team: string, positions: string[], goalie = false): PlanningPlayer =>
  ({ ...base, id, nhlId: Number(id), name, teamAbbreviation: team, eligiblePositions: positions, playerClass: goalie ? "goalie" : "skater", eligibilityVerified: true });
const catalog = [
  p("1001", "Avery Alpha", "AAA", ["D"]), p("1002", "Blake Bravo", "BBB", ["C"]), p("1003", "Casey Charlie", "CCC", ["G"], true),
  p("1004", "Sam Same", "AAA", ["LW"]), p("1005", "Sam Same", "AAA", ["RW"]), p("1006", "Dana Delta", "DDD", ["C"]),
  p("1007", "Eli Echo", "EEE", ["LW"]), p("1008", "Finn Foxtrot", "FFF", ["G"], true), p("1009", "Gale Golf", "GGG", ["RW"]),
];
const SKATERS = '"ID","Pos","Player","Team","Eligible","Status","Opponent","Fantasy Points","Average Fantasy Points per Game","GP","G","A","SOG","PPP","Hit","Blk"';
const GOALIES = '"ID","Pos","Player","Team","Eligible","Status","Opponent","Fantasy Points","Average Fantasy Points per Game","GP","W","GA","SV","SHO"';
const skater = (pos: string, player: string, team: string, eligible: string, status: string) =>
  `"*syn01*","${pos}","${player}","${team}","${eligible}","${status}","@ZZZ","12.5","1.25","10","3","4","20","2","5","6"`;
const goalie = (pos: string, player: string, team: string, status: string) =>
  `"*syn02*","${pos}","${player}","${team}","G","${status}","vs ZZZ","30","3","10","5","20","250","1"`;
const fileA = [
  '"","Skaters"', SKATERS,
  skater("Skt", "Avery Alpha", "AAA", "RW,D", "Act"), skater("C", "Blake Bravo", "BBB", "C", "Act"),
  skater("LW", "Gale Golf", "GGG", "LW,RW", "BN"), skater("C", "Prospect Nobody", "ZZZ", "C", "Min"),
  skater("LW", "Sam Same", "AAA", "LW", "BN"), skater("C", "Dana Delta", "XXX", "C", "IR"),
  '"","","","","","","","120.5","","90","","","","","",""', "",
  '"","Goalies"', GOALIES,
  goalie("G", "Casey Charlie", "CCC", "Act"), goalie("G", "Finn Foxtrot", "FFF", "BN"),
  '"","","","","","","","60","","20","","","",""', "", "",
].join("\n");
const fileB = ['"","Skaters"', SKATERS, skater("LW", "Eli Echo", "EEE", "LW", "Act")].join("\n");
const named = (league: string) => { const workspace = defaultWorkspace(); workspace.context = { ...workspace.context, leagueId: league }; return workspace; };
const ok = (content: string) => { const result = parseFantraxRosterCsv(content, catalog); if (!result.ok) throw new Error(result.error); return result; };

describe("Fantrax roster CSV (real export structure, synthetic values)", () => {
  it("reads both sections; an Act row's Pos is its slot (Skt in any case), a reserve row's slot is its Status", () => {
    const result = ok(fileA);
    expect(result.rows.map((row) => [row.line, row.name, row.slot, row.status, row.eligiblePositions.join("/"), row.match.kind])).toEqual([
      [3, "Avery Alpha", "SKT", "active", "RW/D", "matched"], [4, "Blake Bravo", "C", "active", "C", "matched"],
      [5, "Gale Golf", "BN", "bench", "LW/RW", "matched"], [6, "Prospect Nobody", "MIN", "NA", "C", "unmatched"],
      [7, "Sam Same", "BN", "bench", "LW", "ambiguous"], [8, "Dana Delta", "IR", "IR", "C", "ambiguous"],
      [13, "Casey Charlie", "G", "active", "G", "matched"], [14, "Finn Foxtrot", "BN", "bench", "G", "matched"]]);
    // Totals rows (9, 15) and the blank line between sections (10) are listed; the trailing blank lines are not.
    expect(result.skippedLines).toEqual([9, 10, 15]);
    expect(result.ignoredColumns).toEqual(["ID", "Opponent", "Fantasy Points", "Average Fantasy Points per Game", "GP", "G", "A", "SOG", "PPP", "Hit", "Blk", "W", "GA", "SV", "SHO"]);
    expect(JSON.stringify(result.rows)).not.toMatch(/syn01|syn02|@ZZZ|120\.5/);
  });

  it.each([
    ["an unknown status", skater("C", "Blake Bravo", "BBB", "C", "Taxi"), /status "Taxi", which FHFH doesn't read yet/],
    ["an unknown active slot", skater("Flex", "Blake Bravo", "BBB", "C", "Act"), /lineup slot "Flex", which FHFH doesn't read yet/],
    ["a slot written as eligibility", skater("C", "Blake Bravo", "BBB", "Skt", "Act"), /positions FHFH can't read: "Skt"/],
    ["a ragged player row", '"*syn*","C","Blake Bravo","BBB","C","Act"', /Line 3 has 6 cells; its header has 16/],
    ["a duplicate player", `${skater("C", "Blake Bravo", "BBB", "C", "Act")}\n${skater("C", "Bravo, Blake", "BBB", "C", "BN")}`, /appears twice/],
    ["a goalie under Skaters", skater("G", "Casey Charlie", "CCC", "G", "Act"), /listed under Skaters with positions G/],
  ])("fails visibly on %s and adds nothing", (_label, row, message) => {
    const result = parseFantraxRosterCsv(['"","Skaters"', SKATERS, row].join("\n"), catalog);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toMatch(message);
  });

  it.each([
    ["a header without Status", '"","Skaters"\n"ID","Pos","Player","Team","Eligible"\n"x","C","Blake Bravo","BBB","C"', /missing Status/],
    ["an unknown section", '"","Taxi Squad"\n' + SKATERS, /section "Taxi Squad"/],
    ["a name-per-line list", "Blake Bravo\nAvery Alpha", /isn't the Fantrax roster file/],
    ["headers only", ['"","Skaters"', SKATERS, '"","Goalies"', GOALIES].join("\n"), /no players/],
  ])("rejects %s", (_label, content, message) => {
    const result = parseFantraxRosterCsv(content, catalog);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toMatch(message);
  });

  it("fills only an empty, named Manual roster, with file status, league eligibility and the unmatched kept visible", () => {
    const { rows } = ok(fileA);
    const next = applyFantraxRosterCsv(named("League A"), rows, { positionsConfirmed: false });
    expect(next.roster).toEqual([{ playerId: "1001", position: "active" }, { playerId: "1002", position: "active" },
      { playerId: "1009", position: "bench" }, { playerId: "1003", position: "active" }, { playerId: "1008", position: "bench" }]);
    expect(next.manualPlayers.find((player) => player.id === "1001")).toMatchObject({ eligiblePositions: ["RW", "D"], eligibilityVerified: false });
    expect(next.manualPlayers.find((player) => player.id === "1009")).toMatchObject({ eligiblePositions: ["LW", "RW"] });
    expect(next.unresolvedNames).toEqual(["Prospect Nobody", "Sam Same", "Dana Delta"]);
    expect(applyFantraxRosterCsv(named("League A"), rows, { positionsConfirmed: true }).manualPlayers.every((player) => player.eligibilityVerified)).toBe(true);
  });

  it("keeps two leagues apart across A → B → A: a file never appends to or relabels a filled roster", () => {
    const a = ok(fileA).rows, b = ok(fileB).rows;
    const leagueA = applyFantraxRosterCsv(named("League A"), a, { positionsConfirmed: true });
    expect(fantraxCsvDestinationBlock(leagueA)).toMatch(/already holds 5 players/);
    expect(() => applyFantraxRosterCsv(leagueA, b, { positionsConfirmed: true })).toThrow(/already holds 5 players/);
    const leagueB = applyFantraxRosterCsv(named("League B"), b, { positionsConfirmed: true });
    expect(leagueB.roster.map((entry) => entry.playerId)).toEqual(["1007"]);
    expect(() => applyFantraxRosterCsv(leagueB, a, { positionsConfirmed: true })).toThrow(/already holds 1 player/);
    expect(leagueA.roster.map((entry) => entry.playerId)).toEqual(["1001", "1002", "1009", "1003", "1008"]);
    expect(fantraxCsvDestinationBlock(defaultWorkspace())).toMatch(/Name this roster's league/);
    const yahoo = named("League A"); yahoo.context = { ...yahoo.context, provider: "yahoo" };
    expect(fantraxCsvDestinationBlock(yahoo)).toMatch(/Switch Source to Manual/);
  });
});
