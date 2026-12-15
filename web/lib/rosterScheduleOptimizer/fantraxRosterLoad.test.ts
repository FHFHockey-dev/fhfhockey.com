import { describe, expect, it } from "vitest";

import type { FantraxRosterRead } from "lib/integrations/fantrax/rosterRead";

import { applyFantraxRosterRead, fantraxLoadBlock, fantraxRecordFor, fantraxReadAnswers, fantraxSyncStale, fantraxSyncStorageKey, readFantraxSync, writeFantraxSync,
  type FantraxLoadRequest } from "./fantraxRosterLoad";
import type { PlanningPlayer } from "./planningTypes";
import { defaultWorkspace } from "./workspace";

// SYNTHETIC players, leagues and teams; no real league, manager or player value.
const base: PlanningPlayer = { id: "", nhlId: null, name: "", teamAbbreviation: null, eligiblePositions: [], playerClass: "skater",
  availability: "rostered", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] };
const p = (nhlId: number, name: string, positions: string[]): PlanningPlayer => ({ ...base, id: String(nhlId), nhlId, name, teamAbbreviation: "AAA", eligiblePositions: positions, eligibilityVerified: true });
const catalog = [p(9001, "Avery Alpha", ["C"]), p(9002, "Blake Bravo", ["D"]), p(9003, "Casey Charlie", ["LW"]), p(9004, "Dana Delta", ["G"])];
type Row = FantraxRosterRead["players"][number];
const row = (id: string, nhlPlayerId: number | null, identity: Row["identity"], slot: string, status: Row["status"], eligible: string[] | null, extra: Partial<Row> = {}): Row =>
  ({ fantraxPlayerId: id, nhlPlayerId, identity, slot, status, eligiblePositions: eligible, eligibilityVerified: false, ...extra });
const read = (access: FantraxRosterRead["access"], leagueKey: string, teamKey: string, players: Row[], extra: { teamId?: string; sample?: boolean; endDate?: string } = {}): FantraxRosterRead => ({
  ...(access === "verified_owner"
    ? { access, league: { externalLeagueId: "l-1", externalLeagueKey: leagueKey, name: `League ${leagueKey}` }, team: { externalTeamId: extra.teamId ?? "t-1", externalTeamKey: teamKey, name: `Team ${teamKey}` } }
    : { access, accessNote: "Chosen by you, not verified: Fantrax was not asked whether this team is yours.", league: { externalLeagueId: null, externalLeagueKey: leagueKey, name: `League ${leagueKey}` }, team: { externalTeamId: null, externalTeamKey: teamKey, name: `Team ${teamKey}` } }),
  period: { number: 7, startDate: "2026-12-15", endDate: extra.endDate ?? "2026-12-15", selectedForDate: "2026-12-15" },
  players, gaps: { missingIds: [], ambiguousIds: [], noEligibilityIds: [] },
  provenance: { source: "fantrax_getTeamRosters", apiVersion: "v1.8 (Beta)", fetchedAt: "2026-12-15T17:00:00.000Z", shape: "probe-seen-one-league", fantraxRequests: 3, ...(extra.sample ? { sample: true as const } : {}) },
  capabilities: { roster: true, availability: false, rules: false, matchup: false, acquisitions: false, limitations: [] },
}) as FantraxRosterRead;
const named = (league: string) => { const workspace = defaultWorkspace(); workspace.context = { ...workspace.context, provider: "manual", leagueId: league }; return workspace; };
const chosenA: FantraxLoadRequest = { access: "chosen_by_user", leagueKey: "leagueA01", teamKey: "ta" };
const chosenB: FantraxLoadRequest = { access: "chosen_by_user", leagueKey: "leagueB01", teamKey: "tb" };
const rowsA = [
  // Skt is a lineup slot: he joins with his league eligibility (RW, D), never "Skt".
  row("fx-1", 9001, "verified", "Skt", "active", ["RW", "D"]),
  row("fx-2", 9002, "matched", "D", "bench", ["D"]),
  row("fx-3", null, "missing", "LW", "bench", ["LW"], { fantraxName: "Nora Nobody", fantraxTeam: "ZZZ" }),
  row("fx-4", null, "ambiguous", "C", "active", ["C"]),
  row("fx-5", 9005, "matched", "C", "active", ["C"]),
  row("fx-6", 9004, "verified", "G", "active", null),
];
const apply = (workspace = named("Mine"), source: FantraxLoadRequest = chosenA, players = rowsA, synced: ReturnType<typeof applyFantraxRosterRead>["record"] | null = null, answer?: FantraxRosterRead) =>
  applyFantraxRosterRead(workspace, answer ?? (source.access === "chosen_by_user" ? read(source.access, source.leagueKey, source.teamKey, players) : read("verified_owner", "LA", "ta", players, { teamId: source.teamId })),
    catalog, { requested: source, synced, syncedAt: "2026-12-15T17:00:00.000Z" });

describe("Load from Fantrax into a Manual roster", () => {
  it("adds players tied to one NHL id with Fantrax status and eligibility; lists the rest, never guessing", () => {
    const { workspace, record } = apply();
    expect(workspace.roster).toEqual([{ playerId: "9001", position: "active" }, { playerId: "9002", position: "bench" }]);
    expect(workspace.manualPlayers.find((player) => player.id === "9001")).toMatchObject({ eligiblePositions: ["RW", "D"], eligibilityVerified: false });
    expect(record.gaps).toEqual([
      { fantraxPlayerId: "fx-3", label: "Nora Nobody · ZZZ", reason: "needs_match" },
      { fantraxPlayerId: "fx-4", label: "Fantrax player fx-4", reason: "needs_match" },
      { fantraxPlayerId: "fx-5", label: "Fantrax player fx-5", reason: "not_in_player_list" },
      { fantraxPlayerId: "fx-6", label: "Dana Delta", reason: "no_eligibility" },
    ]);
    expect(workspace.unresolvedNames).toEqual(["Nora Nobody"]);
    expect(record).toMatchObject({ source: { ...chosenA, teamId: null }, leagueName: "League leagueA01", teamName: "Team ta", period: { number: 7 }, sample: false, playerIds: ["9001", "9002"] });
  });

  it("loads only into an empty, named Manual roster, or the roster the same Fantrax team filled before", () => {
    expect(fantraxLoadBlock({ ...named("Mine"), context: { ...named("Mine").context, provider: "yahoo" } }, null, chosenA)).toMatch(/Switch Source to Manual/);
    expect(fantraxLoadBlock(named("manual"), null, chosenA)).toMatch(/Name this roster's league/);
    const first = apply();
    expect(fantraxLoadBlock(first.workspace, null, chosenA)).toMatch(/already holds 2 players/);
    expect(fantraxLoadBlock(first.workspace, first.record, chosenA)).toBeNull();
    expect(fantraxLoadBlock(first.workspace, first.record, chosenB)).toMatch(/loaded from Team ta in League leagueA01/);
    // The same keys reached the other way (verified) are a different source: no silent switch between the two labels.
    expect(fantraxLoadBlock(first.workspace, first.record, { access: "verified_owner", teamId: "t-1" })).toMatch(/loaded from/);
    // A linked team is recognised by its FHFH id alone; the server re-checks ownership on every sync.
    const linked = apply(named("Linked"), { access: "verified_owner", teamId: "t-1" });
    expect(linked.record.source).toEqual({ access: "verified_owner", leagueKey: "LA", teamKey: "ta", teamId: "t-1" });
    expect(fantraxLoadBlock(linked.workspace, linked.record, { access: "verified_owner", teamId: "t-1" })).toBeNull();
    expect(fantraxLoadBlock(linked.workspace, linked.record, { access: "verified_owner", teamId: "t-2" })).toMatch(/loaded from/);
    expect(() => apply(first.workspace, chosenB, rowsA, first.record)).toThrow(/loaded from/);
  });

  it("stops speaking for a roster once every loaded player is gone and others stand in their place", () => {
    const first = apply();
    const handBuilt = { ...first.workspace, roster: [{ playerId: "9003", position: "active" as const }] };
    expect(fantraxRecordFor(handBuilt, first.record)).toBeNull();
    expect(fantraxLoadBlock(handBuilt, first.record, chosenA)).toMatch(/already holds 1 player\. Remove them/);
    const trimmed = { ...first.workspace, roster: [...first.workspace.roster.slice(0, 1), { playerId: "9003", position: "active" as const }] };
    expect(fantraxRecordFor(trimmed, first.record)).toBe(first.record);
    expect(fantraxRecordFor({ ...first.workspace, roster: [] }, first.record)).toBe(first.record);
  });

  it("syncs the same team by replacing its roster and its own match-list names, keeping the manager's others", () => {
    const start = { ...named("Mine"), unresolvedNames: ["Typed By Hand"] };
    const first = apply(start);
    const again = apply(first.workspace, chosenA, [row("fx-2", 9002, "matched", "D", "active", ["D"]), row("fx-3", 9003, "matched", "LW", "bench", ["LW"])], first.record);
    expect(again.workspace.roster).toEqual([{ playerId: "9002", position: "active" }, { playerId: "9003", position: "bench" }]);
    expect(again.workspace.unresolvedNames).toEqual(["Typed By Hand"]);
    expect(again.record.gaps).toEqual([]);
  });

  it("drops a reply for another team (A → B → A), and refuses to apply it", () => {
    expect(fantraxReadAnswers(read("chosen_by_user", "leagueA01", "ta", []), chosenA)).toBe(true);
    expect(fantraxReadAnswers(read("chosen_by_user", "leagueB01", "tb", []), chosenA)).toBe(false);
    expect(fantraxReadAnswers(read("verified_owner", "leagueA01", "ta", []), chosenA)).toBe(false);
    expect(fantraxReadAnswers(read("verified_owner", "LA", "ta", [], { teamId: "t-2" }), { access: "verified_owner", teamId: "t-1" })).toBe(false);
    expect(fantraxReadAnswers(read("chosen_by_user", "LA", "ta", []), { access: "verified_owner", teamId: "t-1" })).toBe(false);
    expect(() => applyFantraxRosterRead(named("Mine"), read("chosen_by_user", "leagueB01", "tb", rowsA), catalog, { requested: chosenA, synced: null, syncedAt: "x" }))
      .toThrow(/different team/);
  });

  it("keeps one sync record per account and Manual roster, ignores damaged ones, and calls a past period stale", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
    const { record } = apply();
    const key = fantraxSyncStorageKey("user-1", named("Mine").context);
    expect(fantraxSyncStorageKey("user-2", named("Mine").context)).not.toBe(key);
    expect(fantraxSyncStorageKey("user-1", named("Other").context)).not.toBe(key);
    expect(writeFantraxSync(storage, key, record)).toBe(true);
    expect(readFantraxSync(storage, key)).toEqual(record);
    store.set(key, JSON.stringify({ ...record, source: { ...record.source, access: "verified" } }));
    expect(readFantraxSync(storage, key)).toBeNull();
    expect(fantraxSyncStale(record, "2026-12-15")).toBe(false);
    expect(fantraxSyncStale(record, "2026-12-16")).toBe(true);
  });
});
