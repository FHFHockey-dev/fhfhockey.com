import { describe, expect, it } from "vitest";
import { comparisonRows, liveStatus } from "./liveComparison";

const skater = (hits?: number, blockedShots?: number) => ({ hits, blockedShots });
const side = (more = {}) => ({ sog: 20, ...more });
const box = (more: any = {}) => ({ homeTeam: side(), awayTeam: side({ sog: 18 }), ...more });
const players = (forwards: any[], defense: any[]) => ({ forwards, defense, goalies: [{ hits: 99, blockedShots: 99 }] });
const stat = (category: string, homeValue: unknown, awayValue: unknown) => ({ category, homeValue, awayValue });
const labels = (rows: { label: string }[]) => rows.map((row) => row.label);

describe("comparisonRows", () => {
  it("shows shots, hits and blocks from the boxscore alone, without goalies", () => {
    const rows = comparisonRows(box({ playerByGameStats: { homeTeam: players([skater(3, 1), skater(2, 0)], [skater(1, 4)]), awayTeam: players([skater(4, 0)], [skater(0, 2)]) } }), {});
    expect(rows).toEqual([
      { label: "Shots on goal", home: 20, away: 18, homeText: "20", awayText: "18" },
      { label: "Hits", home: 6, away: 4, homeText: "6", awayText: "4" },
      { label: "Blocked shots", home: 5, away: 2, homeText: "5", awayText: "2" },
    ]);
  });

  it("prefers the summary's own numbers and adds the ones only it has", () => {
    const rows = comparisonRows(box({ playerByGameStats: { homeTeam: players([skater(1, 1)], [skater(1, 1)]), awayTeam: players([skater(1, 1)], [skater(1, 1)]) } }),
      { summary: { teamGameStats: [stat("hits", 21, 25), stat("pim", 6, 0), stat("faceoffWinningPctg", 0.5375, 0.4625), stat("powerPlay", "1/3", "0/2"), stat("powerPlayPctg", 0.3333, 0)] } });
    expect(labels(rows)).toEqual(["Shots on goal", "Hits", "Blocked shots", "Penalty minutes", "Faceoffs won", "Power play"]);
    expect(rows[1]).toMatchObject({ home: 21, away: 25 });
    expect(rows[3]).toMatchObject({ homeText: "6", awayText: "0" });
    expect(rows[4]).toMatchObject({ homeText: "53.8%", awayText: "46.3%" });
    expect(rows[5]).toMatchObject({ homeText: "33.3%", awayText: "0.0%" });
  });

  it("never turns a missing number into 0", () => {
    expect(comparisonRows({ homeTeam: {}, awayTeam: {} }, null)).toEqual([]);
    expect(comparisonRows(null, undefined)).toEqual([]);
    expect(comparisonRows(box({ homeTeam: {} }), null)).toEqual([{ label: "Shots on goal", home: null, away: 18, homeText: "—", awayText: "18" }]);
    for (const bad of [null, "", "12", Number.NaN, -1]) expect(comparisonRows({ homeTeam: { sog: bad }, awayTeam: { sog: bad } }, null)).toEqual([]);
  });

  it("leaves hits out while a skater's number, or a whole group, is missing", () => {
    const full = players([skater(1, 1)], [skater(1, 1)]);
    for (const hole of [players([skater(undefined, 1)], [skater(1, 1)]), players([], []), players([skater(1, 1)], []), undefined]) {
      expect(comparisonRows(box({ playerByGameStats: { homeTeam: hole, awayTeam: full } }), null).find((row) => row.label === "Hits")).toMatchObject({ home: null, homeText: "—", away: 2 });
    }
  });

  it("keeps a real 0 at the opening faceoff", () => {
    expect(comparisonRows({ homeTeam: { sog: 0 }, awayTeam: { sog: 0 } }, null)).toEqual([{ label: "Shots on goal", home: 0, away: 0, homeText: "0", awayText: "0" }]);
  });

  it("doesn't call a rate 0% before there was anything to count", () => {
    const rows = comparisonRows(null, { summary: { teamGameStats: [stat("faceoffWinningPctg", 0, 0), stat("powerPlay", "0/0", "0/1"), stat("powerPlayPctg", 0, 0)] } });
    expect(rows).toEqual([{ label: "Power play", home: null, away: 0, homeText: "—", awayText: "0.0%" }]);
  });

  it.each([undefined, null, "", "0/0", "1", 2, "x/y"])("shows no power play rate without a count of power plays: %j", (count) => {
    const counts = count === undefined ? [] : [stat("powerPlay", count, count)];
    for (const rate of [0, 0.25]) expect(comparisonRows(null, { summary: { teamGameStats: [...counts, stat("powerPlayPctg", rate, rate)] } })).toEqual([]);
  });
});

describe("liveStatus", () => {
  const at = (number: number, periodType: string, timeRemaining?: string, inIntermission = false) => ({ periodDescriptor: { number, periodType }, clock: { timeRemaining, inIntermission } });
  it.each<[string, any, string]>([
    ["a period", at(2, "REG", "07:42"), "In progress · 2nd Period · 07:42 left"],
    ["an intermission", at(1, "REG", "12:00", true), "In progress · Intermission"],
    ["overtime", at(4, "OT", "03:10"), "In progress · Overtime · 03:10 left"],
    ["a shootout", at(5, "SO", "00:00"), "In progress · Shootout"],
    ["no period yet", {}, "In progress"],
  ])("says where the game is: %s", (_name, boxscore, words) => { expect(liveStatus(boxscore, null)).toBe(words); });
  it("takes the period from the other answer when the boxscore has none", () => { expect(liveStatus({}, at(3, "REG", "00:30"))).toBe("In progress · 3rd Period · 00:30 left"); });
  it("never mixes one answer's period with the other's clock", () => { expect(liveStatus({ periodDescriptor: { number: 2, periodType: "REG" } }, at(3, "REG", "00:30"))).toBe("In progress · 2nd Period"); });
});
