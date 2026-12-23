import { describe, expect, it } from "vitest";
import { assignmentsFor } from "lib/player-forecasts/sourceObservations";
import { lineReportTimeScope } from "./lineReportTime";
import { completeEvenStrengthUnits, interpretTweetUnits, TWEET_INTERPRETATION_VERSION } from "./tweetInterpretation";

// An invented Jets post. Names outside this roster are the ones the reader cannot read.
const FORWARDS = "Connor Scheifele Vilardi Perfetti Lowry Iafallo Barron Namestnikov Niederreiter Toews Nyquist Pearson Kupari Koepke Barlow".split(" ");
const DEFENSE = "Morrissey DeMelo Samberg Pionk Stanley Schenn Miller Fleury".split(" ");
const person = (lastName: string, playerId: number, position: string) => ({ playerId, teamId: 52, fullName: `X ${lastName}`, lastName, position });
const roster = [...FORWARDS.map((name, i) => person(name, 100 + i, "C")), ...DEFENSE.map((name, i) => person(name, 200 + i, "D")),
  person("Hellebuyck", 300, "G"), person("Comrie", 301, "G"), person("Hughes", 400, "C"), { ...person("Hughes", 401, "C"), fullName: "Y Hughes" }] as any[];
const lines = [FORWARDS.slice(0, 3), FORWARDS.slice(3, 6), FORWARDS.slice(6, 9), FORWARDS.slice(9, 12)];
const pairs = [DEFENSE.slice(0, 2), DEFENSE.slice(2, 4), DEFENSE.slice(4, 6)];
const STYLES: Record<string, (row: string[]) => string> = {
  "spaced dashes": (row) => row.join(" - "), "tight dashes": (row) => row.join("-"), dots: (row) => `${row.join(". ")}.`, spaces: (row) => row.join(" "),
};
const read = (rows: Array<string[] | string>, join = STYLES.dots!, heading = "Jets warmup lines:") =>
  interpretTweetUnits([heading, ...rows.map((row) => typeof row === "string" ? row : join(row))].join("\n"), roster);
type Reading = ReturnType<typeof read>;
const places = (reading: Reading, situation: string) => reading.units.filter((unit) => unit.situation === situation && unit.complete)
  .map((unit) => `${unit.number}:${unit.players[0]!.name.slice(2)}`);
const unread = (reading: Reading) => (reading.unreadRows ?? []).map((row) => `${row.situation === "es_forward" ? "line" : "pair"} ${row.number}`);
const forgeRows = (reading: Reading) => assignmentsFor({ team_id: 52, metadata: { interpretation: { ...reading, context: "game" } } } as any)
  .filter((row) => row.unit_type === "forward_line" || row.unit_type === "defense_pair").length;

describe("a row the reader cannot read keeps its printed place", () => {
  const unreadable: Record<string, [string[], string[]]> = {
    nicknames: [["Kap", "Goon", "Zed"], ["Moose", "Bear"]],
    "jersey codes": [["KC81", "MS55", "GV13"], ["JM44", "DD2"]],
    "one code among readable names": [["Connor", "MS55", "Vilardi"], ["Morrissey", "DD2"]],
    "a footnote mark": [["Connor", "Schief*", "Vilardi"], ["Morrissey", "Demmer*"]],
  };
  for (const [style, join] of Object.entries(STYLES)) for (const [why, [line, pair]] of Object.entries(unreadable)) {
    it(`${style}, ${why}`, () => {
      const reading = read([line, ...lines.slice(1), pair, ...pairs.slice(1)], join);
      expect(places(reading, "es_forward")).toEqual(["2:Perfetti", "3:Barron", "4:Toews"]);
      expect(places(reading, "es_defense")).toEqual(["2:Samberg", "3:Stanley"]);
      expect(unread(reading)).toEqual(["line 1", "pair 1"]);
    });
  }

  it("counts an unread row in the middle and at the end", () => {
    const middle = read([lines[0]!, ["Kap", "MS55", "Zed"], lines[2]!, lines[3]!, pairs[0]!, ["Moose", "DD2"], pairs[2]!]);
    expect(places(middle, "es_forward")).toEqual(["1:Connor", "3:Barron", "4:Toews"]);
    expect(places(middle, "es_defense")).toEqual(["1:Morrissey", "3:Stanley"]);
    expect(unread(middle)).toEqual(["line 2", "pair 2"]);
    const end = read([...lines.slice(0, 3), ["Kap", "MS55", "Pearson"], pairs[0]!, pairs[1]!, ["Moose", "Schenn"]]);
    expect(unread(end)).toEqual(["line 4", "pair 3"]);
  });

  it.each(["Connor-Scheifele-Vil* (*Lambert)", "Connor-Scheifele-(Lambert - maintenance)"])("reads past a bracketed note: %s", (row) => {
    const reading = read([row, ...lines.slice(1), ...pairs], STYLES["tight dashes"]!);
    expect(places(reading, "es_forward")).toEqual(["2:Perfetti", "3:Barron", "4:Toews"]);
    expect(unread(reading)).toEqual(["line 1"]);
  });

  it("does not count an unread pair as a fifth forward line", () => {
    const reading = read([...lines, ["Morrissey", "Hughes"], ...pairs.slice(1)], STYLES["tight dashes"]!);
    expect(places(reading, "es_forward")).toHaveLength(4);
    expect(places(reading, "es_defense")).toEqual(["2:Samberg", "3:Stanley"]);
    expect(unread(reading)).toEqual(["pair 1"]);
    // The row's own review record moves with it.
    expect(reading.unresolved.map(({ situation, number }) => ({ situation, number }))).toEqual([{ situation: "es_defense", number: 1 }]);
  });

  it("records a line held back because a defenseman is in it", () => {
    const reading = read([lines[0]!, lines[1]!, ["Barron", "Namestnikov", "Miller"], lines[3]!, ...pairs]);
    expect(places(reading, "es_forward")).toEqual(["1:Connor", "2:Perfetti", "4:Toews"]);
    expect(unread(reading)).toEqual(["line 3"]);
  });

  it("says which unread rows it had to hold a place for", () => {
    const held = (reading: Reading) => reading.unreadRows!.map((row) => row.held ?? false);
    expect(held(read([["Kap", "MS55", "Zed"], ...lines.slice(1), ...pairs]))).toEqual([true]);
    // Counted in its own place already: names joined by dashes in the forward block.
    expect(held(read([["Kap", "Goon", "Zed"], ...lines.slice(1), ...pairs], STYLES["tight dashes"]!))).toEqual([false]);
  });
  it("keeps the post's version, which goalie forecast rows store", () =>
    expect(read([["Kap", "MS55", "Zed"], ...lines.slice(1), ...pairs]).version).toBe(TWEET_INTERPRETATION_VERSION));
});

describe("rows that are not a line or a pair take no place", () => {
  const whole = (reading: Reading) => {
    expect(places(reading, "es_forward")).toEqual(["1:Connor", "2:Perfetti", "3:Barron", "4:Toews"]);
    expect(places(reading, "es_defense")).toEqual(["1:Morrissey", "2:Samberg", "3:Stanley"]);
    expect(reading.unreadRows).toBeUndefined();
    expect(completeEvenStrengthUnits(reading)).toHaveLength(7);
    expect(reading.version).toBe(TWEET_INTERPRETATION_VERSION);
  };
  for (const [style, join] of Object.entries(STYLES)) it(`every row read, ${style}`, () => whole(read([...lines, ...pairs], join)));
  it.each(["Steeves, Ivan", "(Kap - Goon)", "Kupari - Kotkaniemi", "Kupari-Kotkaniemi", "E: Engvall", "Ivan", "Out: Gudbranson, Garland, Lomberg."])("extras and notes between the lines and the pairs: %s", (row) =>
    whole(read([...lines, row, ...pairs], STYLES["tight dashes"]!)));
  it.each(["Swayman/DiPietro", "Hellebuyck (Starter)", "Jakub Skarek", "Chiarot wasn’t out there.", "Kap - Goon - Zed", "Same D. 2-15-44 rotating."])("rows after the last pair: %s", (row) =>
    whole(read([...lines, ...pairs, row], STYLES["tight dashes"]!)));
  it.each(["Winnipeg Jets", "Winnipeg Jets Lineup", "Jets Warmup", "Morning Skate Rushes", "Toronto Maple Leafs"])("a second heading: %s", (row) =>
    whole(read([row, ...lines, ...pairs], STYLES.spaces!)));
});

describe("a lineup with an unread row never counts as full", () => {
  const extraLine = ["Kupari", "Koepke", "Barlow"], extraPair = ["Miller", "Fleury"];
  it("reads every row: 18 skaters enter FORGE", () => expect(forgeRows(read([...lines, ...pairs]))).toBe(18));
  for (const [style, join] of Object.entries(STYLES)) {
    it(`${style}: a skipped line plus an extra row of three forwards`, () => {
      const reading = read([["KC81", "MS55", "GV13"], ...lines.slice(1), extraLine, ...pairs], join);
      expect(places(reading, "es_forward")).toEqual(["2:Perfetti", "3:Barron", "4:Toews"]);
      expect(completeEvenStrengthUnits(reading)).toEqual([]);
      expect(forgeRows(reading)).toBe(0);
    });
    it(`${style}: a skipped pair plus an extra pair`, () => {
      const reading = read([...lines, ["Morrissey", "DD2"], ...pairs.slice(1), extraPair], join);
      expect(places(reading, "es_defense")).toEqual(["2:Samberg", "3:Stanley"]);
      expect(forgeRows(reading)).toBe(0);
    });
  }
  it("is full again once a reviewer's correction supplies the unread line", () => {
    const partial = read([["Kap", "MS55", "Zed"], ...lines.slice(1), ...pairs]), whole = read([...lines, ...pairs]);
    expect(completeEvenStrengthUnits(partial)).toEqual([]);
    expect(completeEvenStrengthUnits({ ...partial, units: [whole.units[0]!, ...partial.units] })).toHaveLength(7);
  });
  it("cannot tell an unread two-name row from extras when three pairs follow: numbers stay, but the lineup is not full", () => {
    const reading = read([...lines, ["Moose", "Bear"], ...pairs], STYLES["tight dashes"]!);
    expect(places(reading, "es_defense")).toEqual(["1:Morrissey", "2:Samberg", "3:Stanley"]);
    expect(unread(reading)).toEqual(["pair null"]);
    expect(forgeRows(reading)).toBe(0);
  });
});

describe("goalie rows are untouched", () => {
  const goalie = (reading: Reading) => JSON.stringify([reading.units.filter((unit) => unit.situation === "goalie"), reading.unresolved.filter((issue) => issue.situation === "goalie")]);
  it("a two-name pair once taken for a goalie name keeps that goalie record", () => {
    const reading = read([...lines, ["Morrissey", "Hughes"], ...pairs.slice(1), "Hellebuyck"], STYLES.spaces!, "Devils warmup");
    expect(places(reading, "es_defense")).toEqual(["2:Samberg", "3:Stanley"]);
    expect(goalie(reading)).toMatch(/"text":"Morrissey Hughes"/);
  });
});

it("drops an unread row that belongs to the last game's lines", () => {
  const text = ["Lines from last game:", STYLES.dots!(["Connor", "MS55", "Vilardi"]), "Tonight's lines:", ...lines.slice(1).map(STYLES.dots!)].join("\n");
  const reading = interpretTweetUnits(text, roster);
  expect(unread(reading)).toEqual(["line 1"]);
  expect(lineReportTimeScope(text)!.select(reading).unreadRows).toEqual([]);
});
