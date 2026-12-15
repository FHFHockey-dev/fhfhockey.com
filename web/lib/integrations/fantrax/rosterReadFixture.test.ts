import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("lib/supabase/server", () => ({ default: {} }));
vi.mock("lib/integrations/providerSyncAccessServer", () => ({
  ProviderSyncAccessError: class extends Error {}, requireProviderSyncAccess: vi.fn(),
}));

import { listFantraxLeagueTeams, loadFantraxChosenTeamRoster, resetFantraxQuickReadLimitForTests } from "./rosterRead";
import { fantraxRsoFixtureFetchOptions, isFantraxRsoFixtureEnabled, resetFantraxRsoFixtureForTests } from "./rosterReadFixture";

type Row = Record<string, unknown>;
// Only FHFH's own (public) identity tables are read; one identity is enough to show the real matcher at work.
const tables: Record<string, Row[]> = {
  fhfh_player_external_identities: [],
  fhfh_player_identities: [{ id: 1, nhl_player_id: 8478402, canonical_name: "Connor McDavid", canonical_position: "C", current_nhl_team_id: 22, verification_status: "verified", merged_into_id: null }],
  teams: [{ id: 22, abbreviation: "EDM" }],
  fhfh_player_identity_aliases: [],
};
const db = {
  from: (table: string) => {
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
  },
  rpc: vi.fn(),
} as never;
const DEV = { FANTRAX_RSO_ROSTER_FIXTURE: "true", NODE_ENV: "development" };
const NOW = new Date("2026-12-15T17:00:00Z");
const options = () => fantraxRsoFixtureFetchOptions(DEV, () => NOW)!;
const chosen = (leagueId: string, teamKey: string) =>
  loadFantraxChosenTeamRoster({ db, userId: "u1", leagueId, teamKey, date: "2026-12-15", now: NOW, fetchOptions: options() });

describe("Fantrax RSO local sample", () => {
  beforeEach(() => { resetFantraxQuickReadLimitForTests(); resetFantraxRsoFixtureForTests(); });

  it("is off unless asked for, and never in production or on any Vercel deployment", () => {
    expect(isFantraxRsoFixtureEnabled(DEV)).toBe(true);
    expect(isFantraxRsoFixtureEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(isFantraxRsoFixtureEnabled({ ...DEV, NODE_ENV: "production" })).toBe(false);
    expect(isFantraxRsoFixtureEnabled({ ...DEV, VERCEL_ENV: "preview" })).toBe(false);
    expect(isFantraxRsoFixtureEnabled({ ...DEV, FANTRAX_RSO_ROSTER_FIXTURE: "1" })).toBe(false);
    expect(fantraxRsoFixtureFetchOptions({ ...DEV, NODE_ENV: "production" })).toBeNull();
  });

  it("runs the real read: team list, period for today, slot vs eligibility, matched, unmatched and no-eligibility players", async () => {
    const league = await listFantraxLeagueTeams({ userId: "u1", leagueId: "fixtureleague1", now: NOW, fetchOptions: options() });
    expect(league.teams.map((team) => team.teamKey)).toEqual(["sample1", "sample2"]);
    const roster = await chosen("fixtureleague1", "sample1");
    expect(roster).toMatchObject({ access: "chosen_by_user", period: { number: 107, startDate: "2026-12-15" }, team: { name: "Sample Skaters" } });
    const byId = Object.fromEntries(roster.players.map((player) => [player.fantraxPlayerId, player]));
    expect(byId["fxs-mcdavid"]).toMatchObject({ identity: "matched", nhlPlayerId: 8478402, slot: "C", eligiblePositions: ["C"] });
    expect(byId["fxs-draisaitl"]).toMatchObject({ slot: "Skt", eligiblePositions: ["C", "LW"], fantraxName: "Leon Draisaitl" });
    expect(byId["fxs-matthews"]).toMatchObject({ eligiblePositions: null, status: "bench" });
    expect(byId["fxs-nobody"]).toMatchObject({ identity: "missing", fantraxName: "Nobody Sample", fantraxTeam: "EDM" });
  });

  it("shows a refused league as check-the-ID, and the flaky league loads once and then fails", async () => {
    await expect(chosen("fixtureprivate", "sample1")).rejects.toMatchObject({
      statusCode: 404,
      code: "FANTRAX_LEAGUE_TEAMS_UNAVAILABLE",
      message: expect.stringMatching(/Check the ID, or this league may be private: link your Fantrax account in Account settings, or add players in Manual\./)
    });
    await expect(chosen("nosuchleague", "sample1")).rejects.toMatchObject({ statusCode: 404, code: "FANTRAX_LEAGUE_TEAMS_UNAVAILABLE" });
    await expect(chosen("fixtureflaky1", "flaky")).resolves.toMatchObject({ team: { externalTeamKey: "flaky" } });
    await expect(chosen("fixtureflaky1", "flaky")).rejects.toMatchObject({ name: "FantraxIntegrationError", statusCode: 502 });
  });
});
