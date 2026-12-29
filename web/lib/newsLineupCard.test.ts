import { describe, expect, it } from "vitest";

import { parseLineupCardFromText } from "./newsLineupCard";
import { readNewsLineupPresentation } from "./newsLineupPresentation";

describe("newsLineupCard", () => {
  it("parses a 12F/6D/2G lineup from quoted tweet text", () => {
    const lineup = parseLineupCardFromText({
      category: "LINE COMBINATION",
      subcategory: "PRACTICE LINES",
      text: `Canadiens Game 7 warmup lines and pairings:
Caufield-Suzuki-Slafkovsky
Gallagher-Newhook-Demidov
Bolduc-Dach-Texier
Evans-Danault-Anderson
Matheson-Carrier
Guhle-Hutson
Struble-Dobson*
Dobes (starter)
Fowler`
    });

    expect(lineup).toEqual({
      forwards: [
        ["Caufield", "Suzuki", "Slafkovsky"],
        ["Gallagher", "Newhook", "Demidov"],
        ["Bolduc", "Dach", "Texier"],
        ["Evans", "Danault", "Anderson"]
      ],
      defensePairs: [
        ["Matheson", "Carrier"],
        ["Guhle", "Hutson"],
        ["Struble", "Dobson"]
      ],
      goalies: ["Dobes", "Fowler"],
      startingGoalie: "Dobes"
    });
  });

  const snapshot = (units: Array<Record<string, unknown>>, interpretation: Record<string, unknown> = {}, binding: Record<string, unknown> = {}) => {
    const roster = units.flatMap((unit) => (unit.players as Array<{ playerId: number; name: string }>).map((player) => `${player.playerId}:${player.name}:${player.name}:7:C`));
    return { newsLineup: { version: 1, binding: { teamId: 7, gameId: null, sourceTweetId: "1", ...binding },
      interpretation: { context: "practice", certainty: "reported", rosterRevision: roster.join("|"), unresolved: [], units, ...interpretation } } };
  };
  const unit = (situation: string, number: number | null, names: string[], extra: Record<string, unknown> = {}) =>
    ({ situation, number, complete: true, players: names.map((name, index) => ({ playerId: number! * 10 + index + 1 || index + 50, name })), ...extra });

  it("never renders public tiles from a stored lineupCard or unbound interpretation units", () => {
    const legacy = readNewsLineupPresentation({ subcategory: "PRACTICE LINES", teamId: 7, metadata: {
      lineupCard: { forwards: [["First", "Second", "Third"]], goalies: ["Goalie"] },
      interpretation: { context: "practice", units: [unit("es_forward", 1, ["Unbound", "Units", "Here"])], unresolved: [] },
    } });
    expect(legacy).toMatchObject({ rows: [], context: "Practice snapshot", notice: "Structured lineup unavailable for this report. See the source report." });
    // The internal review editor still previews the reviewer's own draft card.
    const draft = readNewsLineupPresentation({ reviewDraft: true, metadata: { lineupCard: { forwards: [[], ["First", null, "Third"]], goalies: ["Goalie"] } } });
    expect(draft.rows.map((row) => row.label)).toEqual(["F2", "G1"]);
    expect(draft.rows[0]).toMatchObject({ label: "F2", players: ["First", null, "Third"], partial: true });
    expect(draft.startingGoalie).toBeNull();
    expect(draft.notice).toContain("Partial snapshot");
    expect(readNewsLineupPresentation({ metadata: null })).toMatchObject({ rows: [], notice: "Structured lineup unavailable for this report. See the source report." });
  });

  it("keeps validated PP/PK units with their group, and drops incomplete or flagged units behind a partial notice", () => {
    const lineup = readNewsLineupPresentation({ teamId: 7, metadata: snapshot([
      unit("pp", 2, ["One", "Two", "Three", "Four", "Five"], { group: "A" }),
      unit("pk", 1, ["Six"], { complete: false }),
      unit("es_defense", 3, ["Seven", "Eight"]),
    ], { unresolved: [{ situation: "es_defense", number: 3, reason: "invalid_extraction" }] }) });
    expect(lineup.rows.map((row) => row.label)).toEqual(["PP2"]);
    expect(lineup.rows[0]).toMatchObject({ group: "A", partial: false });
    expect(lineup.notice).toMatch(/^Partial snapshot/);
  });

  it("keeps complete lines beside a listed extra pair, and marks the card partial", () => {
    const at = (start: number) => ({ evidence: [{ start, end: start + 5, text: "" }] });
    const lines = [unit("es_forward", 1, ["A", "B", "C"], at(0)), unit("es_forward", 2, ["D", "E", "F"], at(20)), unit("es_defense", 3, ["G", "H"], at(40))];
    const extras = [{ playerId: 91, name: "X" }, { playerId: 92, name: "Y" }];
    const card = (issue: Record<string, unknown> = {}, units: Array<Record<string, unknown>> = lines) => {
      const metadata = snapshot(units, { unresolved: [{ start: 60, end: 63, text: "X-Y", situation: "es_forward", number: null,
        reason: "invalid_extraction", candidates: [91, 92], ...issue }] });
      const interpretation = metadata.newsLineup.interpretation as Record<string, unknown>;
      interpretation.rosterRevision += "|" + extras.map((player) => `${player.playerId}:${player.name}:${player.name}:7:C`).join("|");
      return readNewsLineupPresentation({ subcategory: "PRACTICE LINES", teamId: 7, metadata });
    };
    const kinds = (result: ReturnType<typeof card>) => result.rows.map((row) => row.label);
    expect(kinds(card())).toEqual(["F1", "F2", "D3"]);
    expect(card().notice).toMatch(/^Partial snapshot/);
    // A pair of defensemen too many hides no pair either.
    expect(kinds(card({ situation: "es_defense", candidates: [91] }))).toEqual(["F1", "F2", "D3"]);
    // Still in doubt: a name nobody could read, a player who also stands in a line, one who isn't on the club, an unread row.
    for (const doubt of [{ reason: "missing_player", candidates: [] }, { reason: "ambiguous" }, { candidates: [91, 11] }, { candidates: [91, 999] },
      { candidates: [] }, { candidates: undefined }, { start: undefined }]) {
      expect(kinds(card(doubt))).toEqual(["D3"]);
    }
    // Printed before or between the lines it may be a line that lost a name, and the lines after it carry a number too low.
    for (const start of [10, 20]) expect(kinds(card({ start }))).toEqual(["D3"]);
    // Numbers the post itself prints can't shift.
    const printed = lines.map((line) => ({ ...line, explicitNumber: true }));
    expect(kinds(card({ start: 10 }, printed))).toEqual(["F1", "F2", "D3"]);
    // Older cards may not say where a line stood.
    expect(kinds(card({}, lines.map((line) => ({ ...line, evidence: undefined }))))).toEqual(["D3"]);
    // A note without a number on power plays keeps its old meaning.
    const pp = [unit("pp", 1, ["A", "B", "C", "D", "E"])];
    expect(card({ situation: "pp" }, pp).rows).toEqual([]);
  });

  it("reads a practice post by the same words as Lines, and never by another post's game", () => {
    const pp = [unit("pp", 1, ["A", "B", "C", "D", "E"])];
    const card = (interpretation: Record<string, unknown>, binding: Record<string, unknown> = {}) => readNewsLineupPresentation({
      subcategory: "POWER PLAY", teamId: 7, metadata: snapshot(pp, interpretation, binding) });
    // "Practiced", "practicing", "optional skate": practice for Lines, but no word of the older, shorter list.
    const practiced = { context: "unknown", lineContext: { context: "practice", phase: "pregame" } };
    expect(card(practiced)).toMatchObject({ context: "Practice snapshot", notice: null, rows: [{ label: "PP1" }] });
    // "Practiced the power play today": "today" alone made it a game post without a game.
    expect(card({ ...practiced, context: "game" })).toMatchObject({ context: "Practice snapshot", rows: [{ label: "PP1" }] });
    expect(card({ ...practiced, context: "game" }, { gameId: 2026020001 })).toMatchObject({ context: "Game snapshot", rows: [{ label: "PP1" }] });
    // Without a word for practice nothing changes.
    for (const context of [null, "projected", "warmup", "game"]) {
      expect(card({ context: "unknown", lineContext: { context } }).rows).toEqual([]);
      expect(card({ context: "game", lineContext: { context } }).rows).toEqual([]);
    }
  });

  it("requires the card's team, roster membership and, for game posts, the snapshot's NHL game", () => {
    const forwards = [unit("es_forward", 1, ["A", "B", "C"])];
    expect(readNewsLineupPresentation({ teamId: 7, metadata: snapshot(forwards) }).rows).toHaveLength(1);
    expect(readNewsLineupPresentation({ teamId: 8, metadata: snapshot(forwards) }).rows).toEqual([]);
    expect(readNewsLineupPresentation({ teamId: 7, metadata: snapshot(forwards, { context: "game" }) }).rows).toEqual([]);
    expect(readNewsLineupPresentation({ teamId: 7, metadata: snapshot(forwards, { context: "game" }, { gameId: 2026020001 }) }).rows).toHaveLength(1);
    expect(readNewsLineupPresentation({ teamId: 7, metadata: snapshot(forwards, { context: "unknown" }, { gameId: 2026020001 }) }).rows).toEqual([]);
    const offRoster = snapshot(forwards);
    (offRoster.newsLineup.interpretation as Record<string, unknown>).rosterRevision = "11:A:A:7:C|12:B:B:7:C|13:C:C:9:C";
    expect(readNewsLineupPresentation({ teamId: 7, metadata: offRoster }).rows).toEqual([]);
  });
});
