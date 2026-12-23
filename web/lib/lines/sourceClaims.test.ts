import { describe, expect, it } from "vitest";
import { claimsFromReport } from "./sourceClaims";
import { activeLineClaims, reconcileEntry } from "./reconcile";
import { LINE_SELECTOR_VERSION } from "./types";
import { TWEET_INTERPRETATION_VERSION } from "lib/sources/tweetInterpretation";
import { fixtureDecisionEvidence, fixtureGame, fixtureNow, fixtureUnit } from "./testFixtures";
import type { LineEvidenceContext } from "./sourceClaims";
import type { ProjectionReport } from "lib/sources/projectedLineups";

const report: ProjectionReport = { key: "fixture-report", teamId: 14, teamAbbreviation: "TBL", gameId: fixtureGame.id, session: null, date: fixtureGame.date,
  publishedAt: "2026-10-01T22:35:00Z", originalPublishedAt: "2026-10-01T22:34:00Z", receivedAt: "2026-10-01T22:36:00Z", interpretedAt: "2026-10-01T22:37:00Z", originalUrl: "https://x.com/fixture/status/123", text: "Warmup lines: Mikheyev-Point-Kucherv",
  interpretation: { version: "fixture", units: [fixtureUnit()], unresolved: [], context: "game", certainty: "confirmed" } };
const publication = { originalPublishedAt: report.originalPublishedAt!, relayPublishedAt: report.publishedAt, originalIdentity: report.originalUrl!, originalAuthor: "fixture", evidence: ["fixture:primary-original-provider-clock"] };
const context: LineEvidenceContext = { publication, gameId: fixtureGame.id, phase: "pregame", kind: "entry", identityStatus: "resolved_at_event", identityEvidence: ["roster"], decisionEvidence: fixtureDecisionEvidence(report.text) };
describe("capture interpretation boundary", () => {
  it("does not trust the legacy game assignment, current roster or blanket certainty", () => {
    const claim = claimsFromReport(report, [fixtureGame])[0]!;
    expect(claim.binding.status).toBe("unresolved"); expect(claim.identityStatus).toBe("unresolved");
    expect(claim.confirmationEvidence).toHaveLength(0); expect(claim.text).toContain("Kucherv");
  });
  it("stores source, relay, ingestion, interpretation and effective clocks independently", () => {
    const claim = claimsFromReport(report, [fixtureGame], { ...context, effectiveAt: "2026-10-01T22:30:00Z" })[0]!;
    expect(claim.time.originalPublishedAt).not.toBe(claim.time.relayPublishedAt);
    expect(claim.time.effectiveAt).toBe("2026-10-01T22:30:00Z"); expect(claim.reviewReasons).toHaveLength(0);
  });
  it("a displayed screenshot time never becomes an offset-aware instant", () => {
    const claim = claimsFromReport({ ...report, originalPublishedAt: null, publishedAt: null }, [fixtureGame], { rawDisplay: "6:34 PM Oct 1 2026", gameId: fixtureGame.id })[0]!;
    expect(claim.time.precision).toBe("display"); expect(claim.time.originalPublishedAt).toBeNull(); expect(claim.binding.status).toBe("unresolved");
  });
  it("preserves only the explicit relationship and does not reconstruct other trios", () => {
    const claim = claimsFromReport({ ...report, text: "Kucherov with Hagel/Cirelli. Holmberg/Point/Guentzel together.", interpretation: { ...report.interpretation, units: [], relationships: [{ kind: "continuity", playerIds: [3, 4, 5], situation: null, number: null, certainty: "reported", evidence: { start: 0, end: 26, text: "Kucherov with Hagel/Cirelli" }, reviewReason: "unresolved_reference" }] } }, [fixtureGame], { gameId: fixtureGame.id, phase: "in_game" })[0]!;
    expect(claim.kind).toBe("iga"); expect(claim.unit).toBeNull(); expect(claim.relationship?.playerIds).toEqual([3, 4, 5]);
    expect(claim.text).not.toContain("Mikheyev");
  });
  it("classifies mixed posts per claim, without a missing ES player hiding valid PP evidence", () => {
    const mixed = { ...report, interpretation: { ...report.interpretation, units: [fixtureUnit(), fixtureUnit(["A", "B", "C", "D", "E"], "pp", 1)], unresolved: [{ start: 0, end: 7, text: "Kucherv", situation: "es_forward" as const, number: 1, reason: "missing_player" as const }] } };
    const claims = claimsFromReport(mixed, [fixtureGame], { publication, identityStatus: "resolved_at_event", claimEvidence: {
      "es_forward:1:main": { gameId: fixtureGame.id, phase: "pregame", kind: "entry", decisionEvidence: fixtureDecisionEvidence(mixed.text) },
      "pp:1:main": { gameId: fixtureGame.id, phase: "in_game", kind: "pp", decisionEvidence: fixtureDecisionEvidence(mixed.text) },
    } });
    expect(claims[0]!.phase).toBe("pregame"); expect(claims[0]!.reviewReasons).toContain("extraction:missing_player:Kucherv");
    expect(claims[1]!.phase).toBe("in_game"); expect(claims[1]!.reviewReasons).toHaveLength(0);
  });
  it("does not promote missing mixed-post keys through common phase, binding or confirmation", () => {
    const mixed = { ...report, interpretation: { ...report.interpretation, units: [fixtureUnit(), fixtureUnit(["A", "B", "C", "D", "E"], "pp", 1)] } };
    const claims = claimsFromReport(mixed, [fixtureGame], { ...context, certainty: "confirmed", confirmationEvidence: ["whole-post assertion"], claimEvidence: { "es_forward:1:main": { ...context } } });
    expect(claims[0]!.phase).toBe("pregame");
    expect(claims[1]!.phase).toBe("unknown"); expect(claims[1]!.binding.status).toBe("unresolved");
    expect(claims[1]!.confirmationEvidence).toHaveLength(0); expect(claims[1]!.reviewReasons).toContain("claim_phase_unresolved");
  });
  it("requires auditable decisions, a verified primary-original clock and claim-specific confirmation", () => {
    const missingAudit = claimsFromReport(report, [fixtureGame], { ...context, decisionEvidence: undefined })[0]!;
    expect(missingAudit.explicit).toBe(false); expect(missingAudit.reviewReasons).toContain("binding_decision_unverified");
    const wrongOriginal = claimsFromReport(report, [fixtureGame], { ...context, publication: { ...publication, originalIdentity: "a-different-original" } })[0]!;
    expect(wrongOriginal.time.originalPublishedAt).toBeNull(); expect(wrongOriginal.reviewReasons).toContain("original_provenance_unverified");
    const unsupported = claimsFromReport(report, [fixtureGame], { ...context, certainty: "confirmed", confirmationEvidence: [] })[0]!;
    expect(unsupported.reviewReasons).toContain("claim_confirmation_unresolved");
  });
  it("replaces a full reading of the same primary text even when the old parser finishes last", () => {
    const f2 = fixtureUnit(["A", "B", "C"], "es_forward", 2);
    const legacy = { ...report, key: "fixture-fingerprint:14:2026-11-06.1", interpretedAt: "2026-11-15T21:01:00Z",
      interpretation: { ...report.interpretation, version: "2026-11-06.1", units: [fixtureUnit(), f2] } };
    const current = { ...report, key: `fixture-fingerprint:14:${TWEET_INTERPRETATION_VERSION}`, interpretedAt: "2026-11-15T21:00:00Z",
      interpretation: { ...report.interpretation, version: TWEET_INTERPRETATION_VERSION } };
    const [old, oldF2] = claimsFromReport(legacy, [fixtureGame], { ...context, claimEvidence: { "es_forward:1:main": context, "es_forward:2:main": context } });
    const [fresh] = claimsFromReport(current, [fixtureGame], context);
    expect(old!.version).toBe(`2026-11-06.1:${LINE_SELECTOR_VERSION}`);
    expect(fresh!.version).toBe(`${TWEET_INTERPRETATION_VERSION}:${LINE_SELECTOR_VERSION}`);
    expect(old!.id).not.toBe(fresh!.id);
    const history = [old!, oldF2!, fresh!];
    expect(activeLineClaims(history).map(claim => claim.id)).toEqual([fresh!.id]);
    expect(activeLineClaims([...history].reverse()).map(claim => claim.id)).toEqual([fresh!.id]);
    expect(history.map(claim => claim.unit!.number)).toEqual([1, 2, 1]);
    // A partial relay with different text and a separate original retain their F2 evidence.
    const partial = { ...oldF2!, text: "F2: A-B-C", id: "partial" };
    const separate = { ...oldF2!, originalIdentity: "https://x.com/another/status/234", id: "separate" };
    expect(activeLineClaims([...history, partial, separate]).map(claim => claim.id).sort()).toEqual([fresh!.id, "partial", "separate"].sort());
    // Reprocessing under the same parser alone cannot withdraw an omitted slot.
    expect(activeLineClaims([old!, oldF2!, { ...fresh!, version: old!.version }]).some(claim => claim.id === oldF2!.id)).toBe(true);
  });

  describe("an unread row that kept its place", () => {
    const row = (situation: "es_forward" | "es_defense", number: number | null) => ({ start: 0, end: 7, text: "A - B*", situation, number, group: null });
    const units = [fixtureUnit(["A", "B", "C"], "es_forward", 2), fixtureUnit(["D", "E"], "es_defense", 1), fixtureUnit(["G"], "goalie", 1)];
    const evidence = (keys: string[]) => ({ ...context, claimEvidence: Object.fromEntries(keys.map((key) => [key, context])) });
    const keys = ["es_forward:2:main", "es_defense:1:main", "goalie:1:main"];
    it("travels with the lines and pairs of the same post, never with its goalies", () => {
      const read = { ...report, interpretation: { ...report.interpretation, units } };
      const unread = { ...read, interpretation: { ...read.interpretation, unreadRows: [row("es_forward", 1), row("es_defense", null)] } };
      const claims = claimsFromReport(unread, [fixtureGame], evidence(keys));
      for (const claim of claims.slice(0, 2)) expect(claim.unreadUnits).toEqual([{ situation: "es_forward", number: 1 }, { situation: "es_defense", number: null }]);
      const without = claimsFromReport(read, [fixtureGame], evidence(keys));
      expect(JSON.stringify(claims[2])).toBe(JSON.stringify(without[2]));
      expect(without.some((claim) => "unreadUnits" in claim)).toBe(false);
      // The line that was read is still accepted.
      expect(claims[0]!.reviewReasons).toEqual([]);
    });
    const at = (minute: string, units: ReturnType<typeof fixtureUnit>[], unreadRows?: ReturnType<typeof row>[]) => claimsFromReport({ ...report, interpretedAt: `2026-10-01T22:${minute}:00Z`,
      interpretation: { ...report.interpretation, version: TWEET_INTERPRETATION_VERSION, units, ...(unreadRows ? { unreadRows } : {}) } }, [fixtureGame], evidence(units.map((unit) => `${unit.situation}:${unit.number}:main`)));
    const line = (number: number, first = 10) => ({ ...fixtureUnit(["A", "B", "C"], "es_forward", number), players: [0, 1, 2].map((i) => ({ playerId: first + i, name: `P${first + i}` })) });
    const pair = { ...fixtureUnit(["D", "E"], "es_defense", 1), players: [90, 91].map((playerId) => ({ playerId, name: `P${playerId}` })) };
    const goalie = fixtureUnit(["G"], "goalie", 1);
    const scheduled: typeof fixtureGame = { ...fixtureGame, phase: "scheduled", actualStart: null }, now = "2026-10-01T22:55:00Z";
    // Storage ignores a claim id it already holds.
    const stored = (...readings: ReturnType<typeof at>[]) => [...new Map(readings.flat().reverse().map((claim) => [claim.id, claim])).values()];
    const shown = (claims: ReturnType<typeof at>, previous: Parameters<typeof reconcileEntry>[0]["previous"] = null, game = scheduled) => reconcileEntry({ game, teamId: 14, claims, previous, now: game === scheduled ? now : fixtureNow });
    const list = (entry: ReturnType<typeof shown>) => [entry.units.map(({ unit }) => `${unit.situation}:${unit.number}:${unit.players[0]!.playerId}`), entry.conflicts];
    it("a corrected reading of the same post replaces the shifted numbers, and only those", () => {
      const shifted = at("37", [line(1, 20), line(2, 30), line(3, 40), pair, goalie]), fixed = at("40", [line(2, 20), line(3, 30), pair, goalie], [row("es_forward", 1), row("es_forward", 4)]);
      for (const claims of [stored(shifted, fixed), stored(fixed, shifted)]) expect(list(shown(claims))).toEqual([["es_defense:1:90", "es_forward:2:20", "es_forward:3:30", "goalie:1:1"], []]);
      // Goalie and unchanged claims keep their ids and versions.
      expect(fixed.slice(2).map(({ id, version }) => ({ id, version }))).toEqual(shifted.slice(3).map(({ id, version }) => ({ id, version })));
    });
    it("a later reading that lost a row never removes it from the lineup", () => {
      const full = at("37", [line(1, 10), line(2, 20), pair, goalie]), partial = at("40", [line(2, 20), pair, goalie], [row("es_forward", 1)]);
      expect(list(shown(stored(full, partial)))).toEqual([["es_defense:1:90", "es_forward:1:10", "es_forward:2:20", "goalie:1:1"], []]);
    });
    it("leaves a frozen lineup alone", () => {
      const shifted = at("37", [line(1, 20)]), fixed = at("40", [line(2, 20)], [row("es_forward", 1)]);
      const frozen = shown(shifted, null, fixtureGame);
      expect(frozen.status).toBe("frozen");
      expect(shown(stored(shifted, fixed), frozen, fixtureGame)).toBe(frozen);
    });
  });
});
