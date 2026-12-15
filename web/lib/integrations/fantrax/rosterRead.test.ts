import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("lib/supabase/server", () => ({ default: {} }));
vi.mock("lib/integrations/providerSyncAccessServer", () => ({
  ProviderSyncAccessError: class extends Error {}, requireProviderSyncAccess: vi.fn(),
}));

import {
  FANTRAX_CHOSEN_TEAM_NOTE, consumeFantraxQuickRead, fantraxLeagueSlotsAndEligibility, listFantraxLeagueTeams, loadFantraxChosenTeamRoster,
  loadFantraxTeamRoster, normalizeFantraxTeamRoster, parseFantraxLeagueId, resetFantraxQuickReadLimitForTests, selectFantraxRosterPeriod,
} from "./rosterRead";

// SYNTHETIC values in the shapes a keyless probe of a real draft-only league returned (2026-12-15, redacted receipt):
// timestamped daily rosterPeriods, positionConstraints slots incl. Skt, playerInfo.eligiblePos incl. Skt, ACTIVE/RESERVE.
// No value here came from a real league, account or player.
const DAILY = [
  { number: 1, startDate: "2026-11-09T17:00:00.0-0500", endDate: "2026-11-10T18:59:59.0-0500" },
  { number: 2, startDate: "2026-11-10T19:00:00.0-0500", endDate: "2026-11-11T18:59:59.0-0500" },
  { number: 3, startDate: "2026-11-11T19:00:00.0-0500", endDate: "2026-11-12T18:59:59.0-0500" },
];
const SLOTS = { C: { maxActive: 2 }, D: { maxActive: 4 }, RW: { maxActive: 2 }, G: { maxActive: 2 }, LW: { maxActive: 2 }, Skt: { maxActive: 1 } };
const PLAYER_INFO = { "fx-a1": { eligiblePos: "RW,D,Skt", status: "T" }, "fx-a2": { eligiblePos: "G", status: "T" }, "fx-a3": { eligiblePos: "LW,RW,Skt", status: "T" },
  "fx-b1": { eligiblePos: "C,Skt", status: "T" }, "fx-b2": { eligiblePos: "D,Skt", status: "T" }, "fx-b3": { eligiblePos: "D,Skt", status: "T" }, "fx-free": { eligiblePos: "C,Skt", status: "FA" } };
type Row = Record<string, unknown>;
const KEY = "synthetic-key";

function fakeDb(tables: Record<string, Row[]>, tokens: Record<string, string>) {
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    const result = () => ({ data: (tables[table] ?? []).filter((row) => filters.every((filter) => filter(row))), error: null });
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
      is: (column: string, value: unknown) => { filters.push((row) => (row[column] ?? null) === value); return builder; },
      maybeSingle: async () => ({ data: result().data[0] ?? null, error: null }),
      then: (resolve: (value: ReturnType<typeof result>) => unknown) => resolve(result()),
    };
    return builder;
  };
  const rpc = vi.fn(async (_name: string, args: { p_connected_account_id: string }) => ({
    data: tokens[args.p_connected_account_id] ? [{ access_token: tokens[args.p_connected_account_id], token_type: "fantrax_user_secret_id" }] : [],
    error: null,
  }));
  return { from, rpc } as never;
}

const verified = { verification_status: "verified", merged_into_id: null };
const tables = {
  external_teams: [
    { id: "t-a", user_id: "u1", provider: "fantrax", external_league_id: "l-a", connected_account_id: "acct-1", external_team_key: "ta", team_name: "Alpha Skaters" },
    { id: "t-b", user_id: "u1", provider: "fantrax", external_league_id: "l-b", connected_account_id: "acct-1", external_team_key: "tb", team_name: "Beta Blades" },
    // A team the user imported from a file and marked owned himself; Fantrax does not list it as his.
    { id: "t-x", user_id: "u1", provider: "fantrax", external_league_id: "l-a", connected_account_id: "acct-1", external_team_key: "tx", team_name: "Not Mine", team_metadata: { is_owned: true } },
    { id: "t-m", user_id: "u1", provider: "fantrax", external_league_id: "l-m", connected_account_id: "acct-manual", external_team_key: "tm", team_name: "Manual Only" },
    { id: "t-other", user_id: "u2", provider: "fantrax", external_league_id: "l-a", connected_account_id: "acct-2", external_team_key: "ta", team_name: "Alpha Skaters" },
  ],
  external_leagues: [
    { id: "l-a", user_id: "u1", provider: "fantrax", connected_account_id: "acct-1", external_league_key: "LA", league_name: "League A" },
    { id: "l-b", user_id: "u1", provider: "fantrax", connected_account_id: "acct-1", external_league_key: "LB", league_name: "League B" },
    { id: "l-m", user_id: "u1", provider: "fantrax", connected_account_id: "acct-manual", external_league_key: "LM", league_name: "League M" },
  ],
  fhfh_player_external_identities: [
    { provider: "fantrax", context_key: "nhl", external_player_id: "fx-a1", fhfh_player_id: 1, verification_status: "verified" },
    { provider: "fantrax", context_key: "nhl", external_player_id: "fx-a2", fhfh_player_id: 2, verification_status: "verified" },
    { provider: "fantrax", context_key: "nhl", external_player_id: "fx-b1", fhfh_player_id: 3, verification_status: "verified" },
    // Two Fantrax ids claim one NHL player: both are ambiguous, neither is guessed.
    { provider: "fantrax", context_key: "nhl", external_player_id: "fx-b2", fhfh_player_id: 4, verification_status: "verified" },
    { provider: "fantrax", context_key: "nhl", external_player_id: "fx-b3", fhfh_player_id: 5, verification_status: "verified" },
  ],
  fhfh_player_identities: [
    { id: 1, nhl_player_id: 8470001, ...verified }, { id: 2, nhl_player_id: 8470002, ...verified },
    { id: 3, nhl_player_id: 8470003, ...verified }, { id: 4, nhl_player_id: 8470004, ...verified }, { id: 5, nhl_player_id: 8470004, ...verified },
    // Not mapped yet: matched read-only from Fantrax's player list by name, team and position.
    { id: 6, nhl_player_id: 8470006, canonical_name: "Casey Charlie", canonical_position: "L", current_nhl_team_id: 60, ...verified },
  ],
  teams: [{ id: 60, abbreviation: "CCC" }],
  fhfh_player_identity_aliases: [],
};
const CATALOG = { "fx-a3": { name: "Charlie, Casey", fantraxId: "fx-a3", team: "CCC", position: "LW" },
  "fx-b2": { name: "Dee, Dana", fantraxId: "fx-b2", team: "CCC", position: "D" } };

const TEAM_INFO: Record<string, Row> = {
  LA: { ta: { id: "ta", name: "Alpha Skaters" }, tx: { id: "tx", name: "Not Mine" } },
  LB: { tb: { id: "tb", name: "Beta Blades" } },
};
// League ids as a user would paste them (the short LA/LB keys above are too short for the pasted-ID format).
const PASTED: Record<string, string> = { leagueA01: "LA", leagueB01: "LB" };
const rosters: Record<string, Row> = {
  LA: {
    // A dual RW/D player in the flexible Skt slot: the slot never becomes his eligibility.
    ta: { teamName: "Alpha Skaters", rosterItems: [
      { id: "fx-a1", position: "Skt", status: "ACTIVE" }, { id: "fx-a2", position: "G", status: "RESERVE" }, { id: "fx-a3", position: "LW", status: "ACTIVE" }] },
    tx: { teamName: "Not Mine", rosterItems: [{ id: "fx-x1", position: "C", status: "ACTIVE" }] },
  },
  LB: {
    tb: { teamName: "Beta Blades", rosterItems: [
      { id: "fx-b1", position: "C", status: "RESERVE" }, { id: "fx-b2", position: "D", status: "ACTIVE" }, { id: "fx-b3", position: "D", status: "ACTIVE" }] },
  },
};

function fantrax(overrides: { rosters?: (league: string, period: number) => unknown; periods?: unknown; teamInfo?: unknown } = {}) {
  const calls: Array<{ endpoint: string; body: Row }> = [];
  const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const endpoint = String(url).split("/").pop()!;
    const body = JSON.parse(String(init?.body)) as Row;
    calls.push({ endpoint, body });
    const league = PASTED[String(body.leagueId)] ?? String(body.leagueId);
    const payload = endpoint === "getLeagues"
      ? body.userSecretId === "secret-1" ? [{ id: "LA", name: "League A", sport: "NHL", teams: [{ id: "ta", name: "Alpha Skaters" }] },
        { id: "LB", name: "League B", sport: "NHL", teams: [{ id: "tb", name: "Beta Blades" }] }] : []
      : endpoint === "getLeagueInfo"
        ? { leagueName: `Synthetic ${league}`, rosterInfo: { positionConstraints: SLOTS, maxTotalPlayers: 20 }, scoringSystem: { type: "POINTS_BASED", scoringCategorySettings: [] },
          teamInfo: overrides.teamInfo ?? TEAM_INFO[league] ?? {}, rosterPeriods: overrides.periods ?? DAILY, playerInfo: PLAYER_INFO }
        : endpoint === "getPlayerIds" ? CATALOG
          : overrides.rosters ? overrides.rosters(league, Number(body.period))
            : { period: Number(body.period), rosters: rosters[league] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "text/plain" } });
  });
  return { calls, fetchOptions: { fetchImpl: fetchImpl as unknown as typeof fetch, apiKey: KEY, maxAttempts: 1 } };
}

const db = () => fakeDb(tables, { "acct-1": "secret-1" });
const read = (teamId: string, date: string, provider = fantrax(), extra: { period?: number } = {}) =>
  loadFantraxTeamRoster({ db: db(), userId: "u1", teamId, date, now: new Date("2026-11-15T12:00:00Z"), fetchOptions: provider.fetchOptions, ...extra });
const slots = new Set(Object.keys(SLOTS));

describe("Fantrax roster period", () => {
  it("reads timestamped daily periods: the period that starts on the date wins, an explicit period must cover it", () => {
    const info = { rosterPeriods: DAILY };
    expect(selectFantraxRosterPeriod(info, "2026-11-09").number).toBe(1);
    expect(selectFantraxRosterPeriod(info, "2026-11-10")).toEqual(DAILY[1]);
    expect(selectFantraxRosterPeriod(info, "2026-11-10", 1).number).toBe(1);
    expect(() => selectFantraxRosterPeriod(info, "2026-11-10", 3)).toThrow(expect.objectContaining({ code: "FANTRAX_PERIOD_UNRESOLVED" }));
  });
  it("reads weekly date-only periods by containment", () => {
    const weekly = { rosterPeriods: [{ number: 5, startDate: "2026-11-09", endDate: "2026-11-15" }, { number: 6, startDate: "2026-11-16", endDate: "2026-11-22" }] };
    expect(selectFantraxRosterPeriod(weekly, "2026-11-12").number).toBe(5);
    expect(selectFantraxRosterPeriod(weekly, "2026-11-16").number).toBe(6);
  });
  it("refuses dates outside the calendar, unreadable calendars and bad dates", () => {
    expect(() => selectFantraxRosterPeriod({ rosterPeriods: DAILY }, "2026-12-01")).toThrow(expect.objectContaining({ code: "FANTRAX_PERIOD_UNRESOLVED" }));
    expect(() => selectFantraxRosterPeriod({ rosterPeriods: [{ number: 1, startDate: "Nov 9", endDate: "Nov 10" }] }, "2026-11-09"))
      .toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    expect(() => selectFantraxRosterPeriod({ rosterPeriods: [{ ...DAILY[0], endDate: "2026-11-08T00:00:00.0-0500" }] }, "2026-11-09"))
      .toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    expect(() => selectFantraxRosterPeriod({}, "2026-11-10")).toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    expect(() => selectFantraxRosterPeriod({ rosterPeriods: DAILY }, "11/10/2026")).toThrow(expect.objectContaining({ code: "FANTRAX_DATE_INVALID" }));
  });
});

describe("Fantrax roster normalization", () => {
  it("keeps the Skt slot apart from RW/D eligibility, which drops Skt", () => {
    expect(normalizeFantraxTeamRoster({ period: 2, rosters: rosters.LA }, "ta", 2, slots)).toEqual([
      { fantraxPlayerId: "fx-a1", status: "active", slot: "Skt" }, { fantraxPlayerId: "fx-a2", status: "bench", slot: "G" },
      { fantraxPlayerId: "fx-a3", status: "active", slot: "LW" }]);
    const { eligibility } = fantraxLeagueSlotsAndEligibility({ rosterInfo: { positionConstraints: SLOTS }, playerInfo: PLAYER_INFO });
    expect([eligibility("fx-a1"), eligibility("fx-a2"), eligibility("fx-a3"), eligibility("unknown")]).toEqual([["RW", "D"], ["G"], ["LW", "RW"], null]);
  });
  it("fails visibly on unseen statuses, unknown slots or eligibility, empty or missing rosters and the wrong period", () => {
    const one = (item: Row) => ({ period: 2, rosters: { ta: { rosterItems: [item] } } });
    expect(() => normalizeFantraxTeamRoster(one({ id: "p", position: "C", status: "INJURED_RESERVE" }), "ta", 2, slots))
      .toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH", message: expect.stringContaining("player status INJURED_RESERVE") }));
    expect(() => normalizeFantraxTeamRoster(one({ id: "p", position: "F", status: "ACTIVE" }), "ta", 2, slots)).toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    const { eligibility } = fantraxLeagueSlotsAndEligibility({ rosterInfo: { positionConstraints: SLOTS }, playerInfo: { p: { eligiblePos: "C,UT" } } });
    expect(() => eligibility("p")).toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    expect(() => normalizeFantraxTeamRoster({ period: 2, rosters: { ta: { rosterItems: [] } } }, "ta", 2, slots)).toThrow(expect.objectContaining({ code: "FANTRAX_ROSTER_EMPTY" }));
    expect(() => normalizeFantraxTeamRoster({ period: 2, rosters: {} }, "ta", 2, slots)).toThrow(expect.objectContaining({ code: "FANTRAX_TEAM_ROSTER_MISSING" }));
    expect(() => normalizeFantraxTeamRoster({ period: 3, rosters: rosters.LA }, "ta", 2, slots)).toThrow(expect.objectContaining({ code: "FANTRAX_PERIOD_MISMATCH" }));
    expect(() => normalizeFantraxTeamRoster({ rosters: rosters.LA }, "ta", 2, slots)).toThrow(expect.objectContaining({ code: "FANTRAX_PERIOD_MISMATCH" }));
  });
});

describe("loadFantraxTeamRoster", () => {
  it("re-verifies ownership, sends an explicit period and returns only the owned team's roster", async () => {
    const provider = fantrax();
    const result = await read("t-a", "2026-11-10", provider);
    expect(provider.calls.map((call) => call.endpoint)).toEqual(["getLeagues", "getLeagueInfo", "getTeamRosters", "getPlayerIds"]);
    expect(provider.calls[1].body).toEqual({ leagueId: "LA", apiKey: KEY });
    expect(provider.calls[2].body).toMatchObject({ leagueId: "LA", period: 2 });
    expect(result).toMatchObject({ access: "verified_owner", league: { externalLeagueId: "l-a", externalLeagueKey: "LA", name: "League A" }, team: { externalTeamId: "t-a", name: "Alpha Skaters" },
      period: { ...DAILY[1], selectedForDate: "2026-11-10" },
      provenance: { source: "fantrax_getTeamRosters", shape: "probe-seen-one-league", fantraxRequests: 4, fetchedAt: "2026-11-15T12:00:00.000Z" },
      capabilities: { roster: true, availability: false, acquisitions: false, rules: false, matchup: false } });
    expect(result.players.map((player) => [player.fantraxPlayerId, player.nhlPlayerId, player.identity, player.slot, player.eligiblePositions?.join("/")])).toEqual([
      ["fx-a1", 8470001, "verified", "Skt", "RW/D"], ["fx-a2", 8470002, "verified", "G", "G"], ["fx-a3", 8470006, "matched", "LW", "LW/RW"]]);
    expect(result.gaps).toEqual({ missingIds: [], ambiguousIds: [], noEligibilityIds: [] });
    const wire = JSON.stringify(result);
    for (const leaked of ["fx-x1", "Not Mine", "fx-free", "secret-1", KEY]) expect(wire).not.toContain(leaked);
  });

  it("keeps two leagues apart across A → B → A, reading the player list only to name players left unmatched", async () => {
    const provider = fantrax();
    const a1 = await read("t-a", "2026-11-09", provider);
    const b = await read("t-b", "2026-11-11", provider);
    const a2 = await read("t-a", "2026-11-09", provider);
    expect(a1.players.map((player) => player.fantraxPlayerId)).toEqual(["fx-a1", "fx-a2", "fx-a3"]);
    expect(a2).toEqual(a1);
    expect(b).toMatchObject({ league: { name: "League B" }, team: { name: "Beta Blades" }, period: { number: 3 }, provenance: { fantraxRequests: 4 } });
    expect(b.players.map((player) => [player.fantraxPlayerId, player.status, player.identity, player.nhlPlayerId])).toEqual([
      ["fx-b1", "bench", "verified", 8470003], ["fx-b2", "active", "ambiguous", null], ["fx-b3", "active", "ambiguous", null]]);
    expect(b.gaps.ambiguousIds).toEqual(["fx-b2", "fx-b3"]);
    // Named from Fantrax's list so the manager can match them; a mapped player carries no Fantrax name.
    expect(b.players.map((player) => [player.fantraxName, player.fantraxTeam])).toEqual([[undefined, undefined], ["Dana Dee", "CCC"], [undefined, undefined]]);
    expect(provider.calls.filter((call) => call.endpoint === "getTeamRosters").map((call) => [call.body.leagueId, call.body.period])).toEqual([["LA", 1], ["LB", 3], ["LA", 1]]);
  });

  it("refuses a team Fantrax does not list as owned, even when stored metadata says owned", async () => {
    const provider = fantrax();
    await expect(read("t-x", "2026-11-10", provider)).rejects.toMatchObject({ statusCode: 403, code: "FANTRAX_TEAM_NOT_OWNED" });
    expect(provider.calls.map((call) => call.endpoint)).toEqual(["getLeagues"]);
  });

  it("refuses another user's team, a manual-import-only account and a missing API key before calling Fantrax", async () => {
    const provider = fantrax();
    await expect(loadFantraxTeamRoster({ db: db(), userId: "u2", teamId: "t-a", date: "2026-11-10", fetchOptions: provider.fetchOptions }))
      .rejects.toMatchObject({ statusCode: 404, code: "FANTRAX_TEAM_UNAVAILABLE" });
    await expect(read("t-m", "2026-11-10", provider)).rejects.toMatchObject({ statusCode: 409, code: "FANTRAX_RECONNECT_REQUIRED" });
    expect(provider.calls).toEqual([]);
    vi.stubEnv("FANTRAX_API_KEY", "");
    await expect(loadFantraxTeamRoster({ db: db(), userId: "u1", teamId: "t-a", date: "2026-11-10", fetchOptions: { fetchImpl: provider.fetchOptions.fetchImpl, maxAttempts: 1 } }))
      .rejects.toMatchObject({ statusCode: 409, code: "FANTRAX_API_KEY_MISSING" });
    vi.unstubAllEnvs();
    expect(provider.calls).toEqual([]);
  });

  it("keeps Fantrax's rate-limit and timeout codes so the route can say when to retry", async () => {
    const limited = vi.fn(async () => new Response("{}", { status: 429, headers: { "retry-after": "120" } }));
    await expect(loadFantraxTeamRoster({ db: db(), userId: "u1", teamId: "t-a", date: "2026-11-10",
      fetchOptions: { fetchImpl: limited as unknown as typeof fetch, apiKey: KEY, maxAttempts: 1 } }))
      .rejects.toMatchObject({ name: "FantraxIntegrationError", statusCode: 429, code: "FANTRAX_RATE_LIMITED", retryAfterSeconds: 120 });
    const hanging = vi.fn((_url: string | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) =>
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    await expect(loadFantraxTeamRoster({ db: db(), userId: "u1", teamId: "t-a", date: "2026-11-10",
      fetchOptions: { fetchImpl: hanging as unknown as typeof fetch, apiKey: KEY, maxAttempts: 1, timeoutMs: 5 } }))
      .rejects.toMatchObject({ name: "FantraxIntegrationError", statusCode: 502, code: "FANTRAX_TIMEOUT" });
  });

  it("fails instead of returning an empty or other-period roster, and honours an explicit period", async () => {
    await expect(read("t-a", "2026-11-10", fantrax({ rosters: (league, period) => ({ period, rosters: { ta: { rosterItems: [] } } }) })))
      .rejects.toMatchObject({ code: "FANTRAX_ROSTER_EMPTY" });
    await expect(read("t-a", "2026-11-10", fantrax({ rosters: () => ({ period: 3, rosters: rosters.LA }) })))
      .rejects.toMatchObject({ code: "FANTRAX_PERIOD_MISMATCH" });
    const provider = fantrax();
    await expect(read("t-a", "2026-11-10", provider, { period: 1 })).resolves.toMatchObject({ period: { number: 1 } });
    expect(provider.calls.find((call) => call.endpoint === "getTeamRosters")?.body.period).toBe(1);
  });
});

describe("Fantrax quick path: a pasted league ID and a team the user picks (chosen, never verified)", () => {
  const NOW = new Date("2026-11-15T12:00:00Z");
  const list = (leagueId: unknown, provider = fantrax(), userId = "u1") =>
    listFantraxLeagueTeams({ userId, leagueId, now: NOW, fetchOptions: provider.fetchOptions });
  const chosen = (leagueId: unknown, teamKey: unknown, provider = fantrax(), extra: { period?: number; userId?: string } = {}) =>
    loadFantraxChosenTeamRoster({ db: db(), userId: extra.userId ?? "u1", leagueId, teamKey, date: "2026-11-10", period: extra.period, now: NOW, fetchOptions: provider.fetchOptions });
  beforeEach(() => resetFantraxQuickReadLimitForTests());

  it("accepts a bare league ID or a fantrax.com league address and refuses anything else before any request", () => {
    expect(parseFantraxLeagueId(" leagueA01 ")).toBe("leagueA01");
    expect(parseFantraxLeagueId("https://www.fantrax.com/fantasy/league/leagueA01/team/roster")).toBe("leagueA01");
    for (const bad of ["", "abc", "league A01", "../leagueA01", "leagueA01;drop", "https://fantrax.com.example.net/league/leagueA01",
      "https://example.com/fantasy/league/leagueA01", "x".repeat(41), 12345678, null]) {
      expect(() => parseFantraxLeagueId(bad)).toThrow(expect.objectContaining({ statusCode: 400, code: "FANTRAX_LEAGUE_ID_INVALID" }));
    }
  });

  it("lists only team keys and names, labelled as chosen, after asking Fantrax to leave out player info", async () => {
    const provider = fantrax();
    const result = await list("leagueA01", provider);
    expect(result).toEqual({ access: "chosen_by_user", accessNote: FANTRAX_CHOSEN_TEAM_NOTE, league: { externalLeagueKey: "leagueA01", name: "Synthetic LA" },
      teams: [{ teamKey: "ta", name: "Alpha Skaters" }, { teamKey: "tx", name: "Not Mine" }], fantraxRequests: 1 });
    expect(JSON.stringify(result)).not.toMatch(/fx-|eligiblePos|rosterPeriods|scoring/);
    expect(provider.calls).toEqual([{ endpoint: "getLeagueInfo", body: { leagueId: "leagueA01", excludePlayerInfo: true, apiKey: KEY } }]);
  });

  it("says a league with no readable teams may be private or mistyped, and refuses a bad ID or a missing key without calling Fantrax", async () => {
    await expect(list("leagueA01", fantrax({ teamInfo: {} }))).rejects.toMatchObject({ statusCode: 404, code: "FANTRAX_LEAGUE_TEAMS_UNAVAILABLE" });
    // A refusal (4xx) or an error body in a 200 reads as "check the ID", not a generic upstream failure.
    for (const answer of [new Response("{}", { status: 403 }), new Response(JSON.stringify({ error: "private" }), { status: 200 })]) {
      const refusing = vi.fn(async () => answer);
      await expect(listFantraxLeagueTeams({ userId: "u1", leagueId: "leagueA01", fetchOptions: { fetchImpl: refusing as unknown as typeof fetch, apiKey: KEY, maxAttempts: 1 } }))
        .rejects.toMatchObject({ statusCode: 404, code: "FANTRAX_LEAGUE_TEAMS_UNAVAILABLE" });
    }
    // A team list in a shape FHFH has not seen is refused whole, not listed in part.
    await expect(list("leagueA01", fantrax({ teamInfo: { ta: { name: "Alpha Skaters" }, tz: { id: "tz" } } })))
      .rejects.toMatchObject({ statusCode: 502, code: "FANTRAX_SCHEMA_MISMATCH" });
    const provider = fantrax();
    await expect(list("not a league", provider)).rejects.toMatchObject({ statusCode: 400, code: "FANTRAX_LEAGUE_ID_INVALID" });
    vi.stubEnv("FANTRAX_API_KEY", "");
    await expect(listFantraxLeagueTeams({ userId: "u1", leagueId: "leagueA01", fetchOptions: { fetchImpl: provider.fetchOptions.fetchImpl, maxAttempts: 1 } }))
      .rejects.toMatchObject({ statusCode: 409, code: "FANTRAX_API_KEY_MISSING" });
    vi.unstubAllEnvs();
    expect(provider.calls).toEqual([]);
  });

  it("loads only the picked team, labelled chosen with no FHFH ids, through the same period, slot and id rules", async () => {
    const provider = fantrax();
    const result = await chosen("leagueA01", "ta", provider);
    expect(result).toMatchObject({
      access: "chosen_by_user", accessNote: FANTRAX_CHOSEN_TEAM_NOTE,
      league: { externalLeagueId: null, externalLeagueKey: "leagueA01", name: "Synthetic LA" },
      team: { externalTeamId: null, externalTeamKey: "ta", name: "Alpha Skaters" },
      period: { number: 2, selectedForDate: "2026-11-10" },
      provenance: { fantraxRequests: 3 },
    });
    expect(result.capabilities.limitations[0]).toBe(FANTRAX_CHOSEN_TEAM_NOTE);
    expect(result.players.map((player) => [player.fantraxPlayerId, player.slot, player.eligiblePositions, player.identity])).toEqual([
      ["fx-a1", "Skt", ["RW", "D"], "verified"], ["fx-a2", "G", ["G"], "verified"], ["fx-a3", "LW", ["LW", "RW"], "matched"]]);
    expect(JSON.stringify(result)).not.toContain("fx-x1");
    // No Secret ID, no getLeagues: nothing here claims the team is the user's.
    expect(provider.calls.map((call) => call.endpoint)).toEqual(["getLeagueInfo", "getTeamRosters", "getPlayerIds"]);
    expect(provider.calls[0].body).not.toHaveProperty("excludePlayerInfo");
  });

  it("keeps A→B→A choices isolated: each read returns only that league's team", async () => {
    const provider = fantrax();
    const reads = [await chosen("leagueA01", "ta", provider), await chosen("leagueB01", "tb", provider), await chosen("leagueA01", "ta", provider)];
    expect(reads.map((read) => [read.league.externalLeagueKey, read.team.externalTeamKey, read.players.map((player) => player.fantraxPlayerId)])).toEqual([
      ["leagueA01", "ta", ["fx-a1", "fx-a2", "fx-a3"]], ["leagueB01", "tb", ["fx-b1", "fx-b2", "fx-b3"]], ["leagueA01", "ta", ["fx-a1", "fx-a2", "fx-a3"]]]);
    expect(reads[1].gaps.ambiguousIds).toEqual(["fx-b2", "fx-b3"]);
  });

  it("re-checks the team against the league, refusing a team from another league, an inherited key or a malformed key", async () => {
    const provider = fantrax();
    await expect(chosen("leagueA01", "tb", provider)).rejects.toMatchObject({ statusCode: 404, code: "FANTRAX_TEAM_NOT_IN_LEAGUE" });
    await expect(chosen("leagueA01", "constructor", provider)).rejects.toMatchObject({ statusCode: 404, code: "FANTRAX_TEAM_NOT_IN_LEAGUE" });
    expect(provider.calls.map((call) => call.endpoint)).toEqual(["getLeagueInfo", "getLeagueInfo"]);
    for (const bad of ["", "t a", "../ta", "x".repeat(41), 7, null]) {
      await expect(chosen("leagueA01", bad, provider)).rejects.toMatchObject({ statusCode: 400, code: "FANTRAX_TEAM_KEY_INVALID" });
    }
    expect(() => normalizeFantraxTeamRoster({ period: 2, rosters: {} }, "constructor", 2, slots))
      .toThrow(expect.objectContaining({ code: "FANTRAX_TEAM_ROSTER_MISSING" }));
  });

  it("fails rather than return a stale-period or empty roster for a chosen team", async () => {
    await expect(chosen("leagueA01", "ta", fantrax({ rosters: () => ({ period: 3, rosters: rosters.LA }) })))
      .rejects.toMatchObject({ code: "FANTRAX_PERIOD_MISMATCH" });
    await expect(chosen("leagueA01", "ta", fantrax({ rosters: (league, period) => ({ period, rosters: { ta: { rosterItems: [] } } }) })))
      .rejects.toMatchObject({ code: "FANTRAX_ROSTER_EMPTY" });
    const provider = fantrax();
    await expect(chosen("leagueA01", "ta", provider, { period: 1 })).resolves.toMatchObject({ period: { number: 1 } });
    expect(provider.calls.find((call) => call.endpoint === "getTeamRosters")?.body.period).toBe(1);
  });

  it("limits each user to six quick reads per ten minutes, shared across both steps, before any Fantrax call", async () => {
    const provider = fantrax();
    for (let index = 0; index < 3; index += 1) await list("leagueA01", provider);
    for (let index = 0; index < 3; index += 1) await chosen("leagueA01", "ta", provider);
    const before = provider.calls.length;
    await expect(list("leagueA01", provider)).rejects.toMatchObject({ statusCode: 429, code: "FANTRAX_QUICK_READ_LIMITED", retryAfterSeconds: 600 });
    await expect(chosen("leagueA01", "ta", provider)).rejects.toMatchObject({ statusCode: 429, code: "FANTRAX_QUICK_READ_LIMITED" });
    expect(provider.calls.length).toBe(before);
    await expect(list("leagueA01", provider, "u2")).resolves.toMatchObject({ access: "chosen_by_user" });
    expect(() => consumeFantraxQuickRead("u1", NOW.getTime() + 10 * 60_000)).not.toThrow();
  });
});
