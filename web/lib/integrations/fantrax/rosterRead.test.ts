import { describe, expect, it, vi } from "vitest";

vi.mock("lib/supabase/server", () => ({ default: {} }));
vi.mock("lib/integrations/providerSyncAccessServer", () => ({
  ProviderSyncAccessError: class extends Error {}, requireProviderSyncAccess: vi.fn(),
}));

import { loadFantraxTeamRoster, normalizeFantraxTeamRoster, selectFantraxRosterPeriod } from "./rosterRead";

// SYNTHETIC fixtures. Fantrax v1.8 does not document getTeamRosters' fields; these follow the assumed shape in
// rosterRead.ts and prove FHFH's handling only. No value here came from a real league, account or player feed.
const PERIODS = [
  { number: 6, startDate: "2026-11-09", endDate: "2026-11-15" },
  { number: 7, startDate: "2026-11-16", endDate: "2026-11-22" },
];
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
    { id: 1, nhl_player_id: 8470001, verification_status: "verified", merged_into_id: null },
    { id: 2, nhl_player_id: 8470002, verification_status: "verified", merged_into_id: null },
    { id: 3, nhl_player_id: 8470003, verification_status: "verified", merged_into_id: null },
    { id: 4, nhl_player_id: 8470004, verification_status: "verified", merged_into_id: null },
    { id: 5, nhl_player_id: 8470004, verification_status: "verified", merged_into_id: null },
  ],
};

const rosters: Record<string, Row> = {
  LA: {
    ta: { teamName: "Alpha Skaters", rosterItems: [
      // A dual RW/D player in a flexible SKT slot: the slot never becomes his eligibility.
      { id: "fx-a1", position: "SKT", status: "ACTIVE", eligiblePos: "RW,D", salary: 9_999_999, contract: { years: 3 } },
      { id: "fx-a2", position: "G", status: "INJURED_RESERVE", eligiblePos: "G" },
      { id: "fx-a3", position: "C", status: "MINORS" },
    ] },
    tx: { teamName: "Not Mine", rosterItems: [{ id: "fx-x1", position: "C", status: "ACTIVE", salary: 1 }] },
  },
  LB: {
    tb: { teamName: "Beta Blades", rosterItems: [
      { id: "fx-b1", position: "C", status: "RESERVE", eligiblePos: "C,LW" },
      { id: "fx-b2", position: "D", status: "ACTIVE", eligiblePos: "D" },
      { id: "fx-b3", position: "D", status: "ACTIVE", eligiblePos: "D" },
    ] },
  },
};

function fantrax(overrides: { rosters?: (league: string, period: number) => unknown } = {}) {
  const calls: Array<{ endpoint: string; body: Row }> = [];
  const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const endpoint = String(url).split("/").pop()!;
    const body = JSON.parse(String(init?.body)) as Row;
    calls.push({ endpoint, body });
    const payload = endpoint === "getLeagues"
      ? body.userSecretId === "secret-1" ? [{ id: "LA", name: "League A", sport: "NHL", teams: [{ id: "ta", name: "Alpha Skaters" }] },
        { id: "LB", name: "League B", sport: "NHL", teams: [{ id: "tb", name: "Beta Blades" }] }] : []
      : endpoint === "getLeagueInfo"
        ? { leagueName: String(body.leagueId), rosterInfo: { positionConstraints: {} }, scoringSystem: { type: "POINTS_BASED", scoringCategorySettings: [] }, teamInfo: {}, rosterPeriods: PERIODS }
        : overrides.rosters ? overrides.rosters(String(body.leagueId), Number(body.period))
          : { period: Number(body.period), rosters: rosters[String(body.leagueId)] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  });
  return { calls, fetchOptions: { fetchImpl: fetchImpl as unknown as typeof fetch, apiKey: KEY, maxAttempts: 1 } };
}

const db = () => fakeDb(tables, { "acct-1": "secret-1" });
const read = (teamId: string, date: string, provider = fantrax(), userId = "u1") =>
  loadFantraxTeamRoster({ db: db(), userId, teamId, date, now: new Date("2026-11-15T12:00:00Z"), fetchOptions: provider.fetchOptions });

describe("Fantrax roster period", () => {
  it("chooses the one period containing the date, at both boundaries", () => {
    const info = { rosterPeriods: PERIODS };
    expect(selectFantraxRosterPeriod(info, "2026-11-15").number).toBe(6);
    expect(selectFantraxRosterPeriod(info, "2026-11-16").number).toBe(7);
  });
  it("refuses dates outside or across overlapping periods, malformed calendars and bad dates", () => {
    expect(() => selectFantraxRosterPeriod({ rosterPeriods: PERIODS }, "2026-12-01")).toThrow(expect.objectContaining({ code: "FANTRAX_PERIOD_UNRESOLVED" }));
    expect(() => selectFantraxRosterPeriod({ rosterPeriods: [...PERIODS, { number: 8, startDate: "2026-11-15", endDate: "2026-11-15" }] }, "2026-11-15"))
      .toThrow(expect.objectContaining({ code: "FANTRAX_PERIOD_UNRESOLVED" }));
    expect(() => selectFantraxRosterPeriod({ rosterPeriods: [{ number: 6, startDate: "Nov 9", endDate: "Nov 15" }] }, "2026-11-10"))
      .toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    expect(() => selectFantraxRosterPeriod({ rosterPeriods: [{ number: 6, startDate: "2026-11-09T05:00:00Z", endDate: "2026-11-16T04:59:59Z" }] }, "2026-11-10"))
      .toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    expect(() => selectFantraxRosterPeriod({}, "2026-11-10")).toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    expect(() => selectFantraxRosterPeriod({ rosterPeriods: PERIODS }, "11/10/2026")).toThrow(expect.objectContaining({ code: "FANTRAX_DATE_INVALID" }));
  });
});

describe("Fantrax roster normalization", () => {
  it("keeps the SKT slot apart from RW/D eligibility and never infers eligibility", () => {
    expect(normalizeFantraxTeamRoster({ period: 6, rosters: rosters.LA }, "ta", 6)).toEqual([
      { fantraxPlayerId: "fx-a1", status: "active", slot: "SKT", eligiblePositions: ["RW", "D"] },
      { fantraxPlayerId: "fx-a2", status: "IR", slot: "G", eligiblePositions: ["G"] },
      { fantraxPlayerId: "fx-a3", status: "minors", slot: "C", eligiblePositions: null },
    ]);
  });
  it("fails visibly on unknown statuses, unknown eligibility, empty or missing rosters and the wrong period", () => {
    const one = (item: Row) => ({ period: 6, rosters: { ta: { rosterItems: [item] } } });
    expect(() => normalizeFantraxTeamRoster(one({ id: "p", position: "C", status: "WAIVERS" }), "ta", 6)).toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    expect(() => normalizeFantraxTeamRoster(one({ id: "p", position: "SKT", status: "ACTIVE", eligiblePos: "SKT" }), "ta", 6)).toThrow(expect.objectContaining({ code: "FANTRAX_SCHEMA_MISMATCH" }));
    expect(() => normalizeFantraxTeamRoster({ period: 6, rosters: { ta: { rosterItems: [] } } }, "ta", 6)).toThrow(expect.objectContaining({ code: "FANTRAX_ROSTER_EMPTY" }));
    expect(() => normalizeFantraxTeamRoster({ period: 6, rosters: {} }, "ta", 6)).toThrow(expect.objectContaining({ code: "FANTRAX_TEAM_ROSTER_MISSING" }));
    expect(() => normalizeFantraxTeamRoster({ period: 7, rosters: rosters.LA }, "ta", 6)).toThrow(expect.objectContaining({ code: "FANTRAX_PERIOD_MISMATCH" }));
  });
});

describe("loadFantraxTeamRoster", () => {
  it("re-verifies ownership, sends an explicit period and returns only the owned team's roster", async () => {
    const provider = fantrax();
    const result = await read("t-a", "2026-11-15", provider);
    expect(provider.calls.map((call) => call.endpoint)).toEqual(["getLeagues", "getLeagueInfo", "getTeamRosters"]);
    expect(provider.calls[1].body).toMatchObject({ leagueId: "LA", excludePlayerInfo: true, apiKey: KEY });
    expect(provider.calls[2].body).toMatchObject({ leagueId: "LA", period: 6 });
    expect(result).toMatchObject({ league: { externalLeagueId: "l-a", name: "League A" }, team: { externalTeamId: "t-a", name: "Alpha Skaters" },
      period: { number: 6, startDate: "2026-11-09", endDate: "2026-11-15", selectedForDate: "2026-11-15" },
      provenance: { source: "fantrax_getTeamRosters", shape: "assumed-unqualified", fetchedAt: "2026-11-15T12:00:00.000Z" },
      capabilities: { roster: true, availability: false, acquisitions: false, rules: false, matchup: false } });
    expect(result.players.map((player) => [player.fantraxPlayerId, player.nhlPlayerId, player.identity])).toEqual([
      ["fx-a1", 8470001, "verified"], ["fx-a2", 8470002, "verified"], ["fx-a3", null, "missing"]]);
    expect(result.gaps).toEqual({ missingIds: ["fx-a3"], ambiguousIds: [] });
    const wire = JSON.stringify(result);
    for (const leaked of ["fx-x1", "Not Mine", "salary", "contract", "9999999", "secret-1", KEY]) expect(wire).not.toContain(leaked);
  });

  it("keeps two leagues apart across A → B → A", async () => {
    const provider = fantrax();
    const a1 = await read("t-a", "2026-11-12", provider);
    const b = await read("t-b", "2026-11-18", provider);
    const a2 = await read("t-a", "2026-11-12", provider);
    expect(a1.players.map((player) => player.fantraxPlayerId)).toEqual(["fx-a1", "fx-a2", "fx-a3"]);
    expect(a2).toEqual(a1);
    expect(b).toMatchObject({ league: { name: "League B" }, team: { name: "Beta Blades" }, period: { number: 7 } });
    expect(b.players.map((player) => [player.fantraxPlayerId, player.status, player.identity])).toEqual([
      ["fx-b1", "bench", "verified"], ["fx-b2", "active", "ambiguous"], ["fx-b3", "active", "ambiguous"]]);
    expect(b.gaps.ambiguousIds).toEqual(["fx-b2", "fx-b3"]);
    expect(provider.calls.filter((call) => call.endpoint === "getTeamRosters").map((call) => call.body.leagueId)).toEqual(["LA", "LB", "LA"]);
  });

  it("refuses a team Fantrax does not list as owned, even when stored metadata says owned", async () => {
    const provider = fantrax();
    await expect(read("t-x", "2026-11-12", provider)).rejects.toMatchObject({ statusCode: 403, code: "FANTRAX_TEAM_NOT_OWNED" });
    expect(provider.calls.map((call) => call.endpoint)).toEqual(["getLeagues"]);
  });

  it("refuses another user's team, a manual-import-only account and a missing API key before calling Fantrax", async () => {
    const provider = fantrax();
    await expect(read("t-other", "2026-11-12", provider)).rejects.toMatchObject({ statusCode: 404, code: "FANTRAX_TEAM_UNAVAILABLE" });
    await expect(read("t-m", "2026-11-12", provider)).rejects.toMatchObject({ statusCode: 409, code: "FANTRAX_RECONNECT_REQUIRED" });
    expect(provider.calls).toEqual([]);
    vi.stubEnv("FANTRAX_API_KEY", "");
    await expect(loadFantraxTeamRoster({ db: db(), userId: "u1", teamId: "t-a", date: "2026-11-12", fetchOptions: { fetchImpl: provider.fetchOptions.fetchImpl, maxAttempts: 1 } }))
      .rejects.toMatchObject({ statusCode: 409, code: "FANTRAX_API_KEY_MISSING" });
    vi.unstubAllEnvs();
    expect(provider.calls).toEqual([]);
  });

  it("keeps Fantrax's rate-limit and timeout codes so the route can say when to retry", async () => {
    const limited = vi.fn(async () => new Response("{}", { status: 429, headers: { "retry-after": "120" } }));
    await expect(loadFantraxTeamRoster({ db: db(), userId: "u1", teamId: "t-a", date: "2026-11-12",
      fetchOptions: { fetchImpl: limited as unknown as typeof fetch, apiKey: KEY, maxAttempts: 1 } }))
      .rejects.toMatchObject({ name: "FantraxIntegrationError", statusCode: 429, code: "FANTRAX_RATE_LIMITED", retryAfterSeconds: 120 });
    const hanging = vi.fn((_url: string | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) =>
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    await expect(loadFantraxTeamRoster({ db: db(), userId: "u1", teamId: "t-a", date: "2026-11-12",
      fetchOptions: { fetchImpl: hanging as unknown as typeof fetch, apiKey: KEY, maxAttempts: 1, timeoutMs: 5 } }))
      .rejects.toMatchObject({ name: "FantraxIntegrationError", statusCode: 502, code: "FANTRAX_TIMEOUT" });
  });

  it("fails instead of returning an empty or stale-period roster", async () => {
    await expect(read("t-a", "2026-11-12", fantrax({ rosters: (league, period) => ({ period, rosters: { ta: { rosterItems: [] } } }) })))
      .rejects.toMatchObject({ code: "FANTRAX_ROSTER_EMPTY" });
    await expect(read("t-a", "2026-11-12", fantrax({ rosters: () => ({ period: 7, rosters: rosters.LA }) })))
      .rejects.toMatchObject({ code: "FANTRAX_PERIOD_MISMATCH" });
  });
});
