import { ProviderSyncAccessError, requireProviderSyncAccess } from "lib/integrations/providerSyncAccessServer";
import { runFantraxScheduledSync, refreshFantrax } from "./server";
import { FantraxApiError } from "./client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getFantraxLeagues: vi.fn(),
  getFantraxLeagueInfo: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("./client", () => ({
  FantraxApiError: class FantraxApiError extends Error {
    constructor(message?: string, public code = "", public statusCode = 0, public retryAfterSeconds: number | null = null,
      public schemaIssue: unknown = null) { super(message); }
  },
  getFantraxLeagues: mocks.getFantraxLeagues,
  getFantraxLeagueInfo: mocks.getFantraxLeagueInfo,
}));
vi.mock("lib/supabase/server", () => ({
  default: { rpc: mocks.rpc },
}));

import {
  discoverFantraxLeagues,
  linkFantraxAccount,
} from "./server";

const discovery = {
  "league-1": {
    name: "Fixture League",
    sport: "NHL",
    teamId: "team-1",
    teamName: "Fixture Team",
  },
};

const unsupportedLeagueInfo = {
  leagueName: "Fixture League",
  sport: "MLB",
  teamCount: 2,
  rosterInfo: {
    positionConstraints: { C: 2, G: 2 },
  },
  scoringSystem: {
    type: "HEAD_TO_HEAD_POINTS",
    scoringCategorySettings: [
      {
        group: "SKATER",
        configs: [
          {
            position: "SKATER",
            scoringCategory: { code: "G", name: "Goals" },
            points: 3,
          },
        ],
      },
    ],
  },
  teamInfo: {
    "team-1": { id: "team-1", name: "Fixture Team" },
    "team-2": { id: "team-2", name: "Other Team" },
  },
  draftSettings: { draftType: "SNAKE" },
};

describe("Fantrax settings service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("FANTRAX_API_ENABLED", "true");
    mocks.getFantraxLeagues.mockResolvedValue(discovery);
    mocks.getFantraxLeagueInfo.mockResolvedValue(unsupportedLeagueInfo);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("previews unsupported mappings transiently but fails closed before persistence", async () => {
    const preview = await discoverFantraxLeagues({
      userId: "user-1",
      secretId: "secret",
      selectedLeagueKeys: ["league-1"],
    });
    expect(preview.previews[0].diagnostics.status).toBe("unsupported");

    await expect(
      linkFantraxAccount({
        userId: "user-1",
        secretId: "secret",
        accountLabel: "Fixture",
        selectedLeagueKeys: ["league-1"],
        consentVersion: "fantrax-settings-v1",
      }),
    ).rejects.toMatchObject({
      code: "FANTRAX_SETTINGS_UNSUPPORTED",
      statusCode: 422,
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a selected league key that was not returned by discovery", async () => {
    await expect(
      linkFantraxAccount({
        userId: "user-1",
        secretId: "secret",
        accountLabel: "Fixture",
        selectedLeagueKeys: ["tampered-league"],
        consentVersion: "fantrax-settings-v1",
      }),
    ).rejects.toMatchObject({
      code: "FANTRAX_SELECTION_INVALID",
      statusCode: 400,
    });
    expect(mocks.getFantraxLeagueInfo).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

vi.mock("lib/integrations/providerSyncAccessServer", async (importOriginal) => ({ ...await importOriginal<typeof import("lib/integrations/providerSyncAccessServer")>(), requireProviderSyncAccess: vi.fn().mockResolvedValue({ eligible: true }) }));

function storedClient(rows: Record<string, unknown[]>) {
  const filters: unknown[] = [];
  const ranges: number[][] = [];
  const updates: unknown[] = [];
  const rpc = vi.fn();
  const from = vi.fn((table: string) => {
    let first = 0, last = Infinity, head = false;
    const query: any = { select: (_columns?: string, options?: { head?: boolean }) => { head = options?.head === true; return query; }, eq: (key: string, value: unknown) => { filters.push([table, key, value]); return query; }, in: () => query, contains: () => query, or: () => query, order: () => query, limit: (size: number) => { last = size - 1; return query; },
      range: (from: number, to: number) => { first = from; last = to; ranges.push([from, to]); return query; },
      update: (value: unknown) => { updates.push([table, value]); return query; },
      insert: () => query, single: () => Promise.resolve({ data: { id: `${table}-run` }, error: null }),
      maybeSingle: () => Promise.resolve({ data: rows[table]?.[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: head ? null : (rows[table] ?? []).slice(first, last + 1), count: (rows[table] ?? []).length, error: null }).then(resolve) };
    return query;
  });
  return { from, rpc, filters, ranges, updates };
}
it("scheduled sync reaches a paid league behind six expired leagues without making denied data fresh", async () => {
  vi.clearAllMocks(); vi.stubEnv("FANTRAX_API_ENABLED", "true");
  const leagues = Array.from({ length: 7 }, (_, i) => ({ id: `league-${i}`, external_league_key: `league-${i}`, connected_account_id: `account-${i}`, user_id: `user-${i}`, imported_at: null, league_metadata: { api_sync_enabled: true } }));
  const client = storedClient({ external_leagues: leagues, connected_accounts: leagues.map(l => ({ id: l.connected_account_id, user_id: l.user_id })), provider_sync_runs: [{ cooldown_until: "2026-10-22T12:00Z" }] });
  client.rpc.mockResolvedValue({ data: { access_token: "paid-fixture", token_type: "fantrax_user_secret_id" }, error: null });
  vi.mocked(requireProviderSyncAccess).mockImplementation(async userId => { if (userId !== "user-6") throw new ProviderSyncAccessError(403, "expired", "Expired"); return { eligible: true } as never; });
  mocks.getFantraxLeagues.mockResolvedValue({});
  try {
    for (let i = 0; i < 2; i++) await runFantraxScheduledSync({ client: client as any, now: new Date("2026-10-21T12:00Z") });
    expect(mocks.getFantraxLeagues).toHaveBeenCalledTimes(2);
    expect(client.rpc.mock.calls.every(([, args]) => args.p_user_id === "user-6")).toBe(true);
    expect(client.updates).toEqual([]); expect(leagues.every(l => l.imported_at === null)).toBe(true);
  } finally { vi.mocked(requireProviderSyncAccess).mockResolvedValue({ eligible: true } as never); vi.unstubAllEnvs(); }
});
it("rotates a bounded eligibility window hourly so a larger denied backlog cannot starve paid users", async () => {
  vi.clearAllMocks(); vi.stubEnv("FANTRAX_API_ENABLED", "true");
  const leagues = Array.from({ length: 66 }, (_, i) => ({ id: `league-${i}`, external_league_key: `league-${i}`, connected_account_id: `account-${i}`, user_id: `user-${i}`, imported_at: null, league_metadata: { api_sync_enabled: true } }));
  const client = storedClient({ external_leagues: leagues, connected_accounts: leagues.map(l => ({ id: l.connected_account_id, user_id: l.user_id })), provider_sync_runs: [{ cooldown_until: "2026-10-22T12:00Z" }] });
  client.rpc.mockResolvedValue({ data: { access_token: "paid-fixture", token_type: "fantrax_user_secret_id" }, error: null });
  vi.mocked(requireProviderSyncAccess).mockImplementation(async userId => { if (userId !== "user-65") throw new ProviderSyncAccessError(403, "expired", "Expired"); return { eligible: true } as never; });
  mocks.getFantraxLeagues.mockResolvedValue({});
  try {
    await runFantraxScheduledSync({ client: client as any, now: new Date("2026-10-21T12:00Z") });
    expect(requireProviderSyncAccess).toHaveBeenCalledTimes(60); expect(mocks.getFantraxLeagues).not.toHaveBeenCalled();
    await runFantraxScheduledSync({ client: client as any, now: new Date("2026-10-21T13:00Z") });
    expect(client.ranges).toEqual([[0, 59], [60, 119]]); expect(mocks.getFantraxLeagues).toHaveBeenCalledTimes(1);
    expect(client.rpc.mock.calls.every(([, args]) => args.p_user_id === "user-65")).toBe(true); expect(client.updates).toEqual([]);
  } finally { vi.mocked(requireProviderSyncAccess).mockResolvedValue({ eligible: true } as never); vi.unstubAllEnvs(); }
});
it("stops the eligibility scan and provider work when the existing runtime budget is exhausted", async () => {
  vi.clearAllMocks(); vi.stubEnv("FANTRAX_API_ENABLED", "true");
  let clock = 0; const timer = vi.spyOn(Date, "now").mockImplementation(() => clock);
  const client = storedClient({ external_leagues: [{ id: "league", connected_account_id: "account", user_id: "owner", league_metadata: { api_sync_enabled: true } }], connected_accounts: [{ id: "account", user_id: "owner" }] });
  vi.mocked(requireProviderSyncAccess).mockImplementation(async () => { clock = 165_000; return { eligible: true } as never; });
  try {
    expect(await runFantraxScheduledSync({ client: client as any, now: new Date("2026-10-21T12:00Z") })).toEqual({ processed: 0, changed: 0, failed: 0 });
    expect(requireProviderSyncAccess).toHaveBeenCalledTimes(1); expect(client.rpc).not.toHaveBeenCalled(); expect(mocks.getFantraxLeagues).not.toHaveBeenCalled();
  } finally { timer.mockRestore(); vi.mocked(requireProviderSyncAccess).mockResolvedValue({ eligible: true } as never); vi.unstubAllEnvs(); }
});
it.each([403, 503])("scheduled Fantrax rechecks each account before credentials and provider calls (%s)", async (status) => {
  vi.clearAllMocks(); vi.stubEnv("FANTRAX_API_ENABLED", "true");
  vi.mocked(requireProviderSyncAccess).mockRejectedValueOnce(new ProviderSyncAccessError(status, "fixture-denial", "Access denied"));
  const client = storedClient({ external_leagues: [{ id: "league", connected_account_id: "account", user_id: "owner", league_metadata: { api_sync_enabled: true } }], connected_accounts: [{ id: "account", user_id: "owner" }] });
  expect(await runFantraxScheduledSync({ client: client as any })).toEqual(status === 503
    ? { processed: 0, changed: 0, failed: 1, firstFailure: "access:fixture-denial" } : { processed: 0, changed: 0, failed: 0 });
  expect(requireProviderSyncAccess).toHaveBeenCalledWith("owner");
  expect(client.rpc).not.toHaveBeenCalled(); expect(mocks.getFantraxLeagues).not.toHaveBeenCalled(); expect(mocks.getFantraxLeagueInfo).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});
it("records a league schema mismatch's endpoint and schema path, never payload values, and names it as the first failure", async () => {
  vi.clearAllMocks(); vi.stubEnv("FANTRAX_API_ENABLED", "true");
  const client = storedClient({ external_leagues: [{ id: "league", external_league_key: "league-key", connected_account_id: "account", user_id: "owner", imported_at: null, league_metadata: { api_sync_enabled: true } }], connected_accounts: [{ id: "account", user_id: "owner" }] });
  client.rpc.mockResolvedValue({ data: { access_token: "paid-fixture", token_type: "fantrax_user_secret_id" }, error: null });
  mocks.getFantraxLeagues.mockResolvedValue({});
  mocks.getFantraxLeagueInfo.mockRejectedValue(new FantraxApiError("Fantrax returned an unsupported response shape.", "FANTRAX_SCHEMA_MISMATCH", 502, null,
    { endpoint: "getLeagueInfo", issuePath: "rosterInfo.positionConstraints", issueCode: "invalid_union" }));
  try {
    expect(await runFantraxScheduledSync({ client: client as any, now: new Date("2026-10-21T12:00Z") })).toEqual({ processed: 0, changed: 0, failed: 1,
      firstFailure: "league:FANTRAX_SCHEMA_MISMATCH getLeagueInfo rosterInfo.positionConstraints (invalid_union)" });
    expect(client.updates).toContainEqual(["provider_sync_runs", expect.objectContaining({ status: "failed", error_details: {
      code: "FANTRAX_SCHEMA_MISMATCH", statusCode: 502, endpoint: "getLeagueInfo", issuePath: "rosterInfo.positionConstraints", issueCode: "invalid_union" } })]);
    expect(JSON.stringify(client.updates)).not.toContain("paid-fixture");
  } finally { vi.unstubAllEnvs(); }
});
it("records a refused league request as FANTRAX_PROVIDER_REFUSED with a cooldown, never provider text", async () => {
  vi.clearAllMocks(); vi.stubEnv("FANTRAX_API_ENABLED", "true");
  const client = storedClient({ external_leagues: [{ id: "league", external_league_key: "league-key", connected_account_id: "account", user_id: "owner", imported_at: null, league_metadata: { api_sync_enabled: true } }], connected_accounts: [{ id: "account", user_id: "owner" }] });
  client.rpc.mockResolvedValue({ data: { access_token: "paid-fixture", token_type: "fantrax_user_secret_id" }, error: null });
  mocks.getFantraxLeagues.mockResolvedValue({});
  mocks.getFantraxLeagueInfo.mockRejectedValue(new FantraxApiError("Fantrax refused the league request.", "FANTRAX_PROVIDER_REFUSED", 502, null,
    { endpoint: "getLeagueInfo", issuePath: "(envelope)", issueCode: "provider_refused" }));
  const now = new Date("2026-10-21T12:00Z");
  vi.useFakeTimers({ now, toFake: ["Date"] });
  try {
    expect(await runFantraxScheduledSync({ client: client as any, now })).toEqual({ processed: 0, changed: 0, failed: 1,
      firstFailure: "league:FANTRAX_PROVIDER_REFUSED getLeagueInfo (envelope) (provider_refused)" });
    expect(client.updates).toContainEqual(["provider_sync_runs", expect.objectContaining({ status: "failed",
      cooldown_until: "2026-10-21T13:00:00.000Z",
      error_details: { code: "FANTRAX_PROVIDER_REFUSED", statusCode: 502, endpoint: "getLeagueInfo", issuePath: "(envelope)", issueCode: "provider_refused" } })]);
    expect(JSON.stringify(client.updates)).not.toContain("paid-fixture");
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); }
});
it("reports a run where every due league is still cooling down as a cooldown skip, not a sync", async () => {
  vi.clearAllMocks(); vi.stubEnv("FANTRAX_API_ENABLED", "true");
  const leagues = [0, 1].map(i => ({ id: `league-${i}`, external_league_key: `league-${i}`, connected_account_id: "account", user_id: "owner", imported_at: null, league_metadata: { api_sync_enabled: true } }));
  const client = storedClient({ external_leagues: leagues, connected_accounts: [{ id: "account", user_id: "owner" }], provider_sync_runs: [{ cooldown_until: "2026-10-21T12:30Z" }] });
  client.rpc.mockResolvedValue({ data: { access_token: "paid-fixture", token_type: "fantrax_user_secret_id" }, error: null });
  mocks.getFantraxLeagues.mockResolvedValue({});
  try {
    expect(await runFantraxScheduledSync({ client: client as any, now: new Date("2026-10-21T12:00Z") }))
      .toEqual({ processed: 0, changed: 0, failed: 0, cooldown: 2, skipped: true, reason: "cooldown" });
    expect(mocks.getFantraxLeagueInfo).not.toHaveBeenCalled(); expect(client.updates).toEqual([]);
  } finally { vi.unstubAllEnvs(); }
});
it("rejects a paid account's attempt to refresh another account before credentials", async () => {
  vi.clearAllMocks(); vi.stubEnv("FANTRAX_API_ENABLED", "true");
  const client = storedClient({});
  await expect(refreshFantrax({ userId: "owner", accountId: "foreign", client: client as any })).rejects.toMatchObject({ statusCode: 404 });
  expect(client.filters).toContainEqual(["connected_accounts", "user_id", "owner"]);
  expect(client.filters).toContainEqual(["connected_accounts", "id", "foreign"]);
  expect(client.rpc).not.toHaveBeenCalled(); expect(mocks.getFantraxLeagues).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});
