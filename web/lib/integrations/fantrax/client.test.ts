import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getFantraxAdp,
  getFantraxDraftResults,
  getFantraxLeagueInfo,
  getFantraxLeagues,
  getFantraxPlayerIds,
  getFantraxTeamRosters,
} from "./client";
import categoriesFixture from "./__fixtures__/nhl-categories.json";
import pointsFixture from "./__fixtures__/nhl-points.json";

function jsonResponse(payload: unknown, status = 200, headers?: HeadersInit) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("Fantrax FXEA client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads the officially documented numbered draft results with GET", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      draftState: "completed", draftType: "snake", draftOrder: ["team"], draftPicks: [],
    }));
    await getFantraxDraftResults("league-1", { fetchImpl, maxAttempts: 1 });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe("https://www.fantrax.com/fxea/general/getDraftResults?leagueId=league-1");
    expect(init?.method).toBe("GET");
    expect(String(url)).not.toContain("userSecretId");
  });

  // Fantrax API v1.8: every request needs a User-Agent; the key goes in a JSON POST body, never in the URL.
  it("identifies itself and keeps a configured API key out of the URL", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => jsonResponse({ rosters: {} }));
    await getFantraxTeamRosters("league-1", 7, { fetchImpl, maxAttempts: 1, apiKey: null });
    let [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe("https://www.fantrax.com/fxea/general/getTeamRosters?leagueId=league-1&period=7");
    expect(init?.method).toBe("GET");
    expect(new Headers(init?.headers).get("user-agent")).toMatch(/^FHFHockey\//);
    await getFantraxTeamRosters("league-1", 7, { fetchImpl, maxAttempts: 1, apiKey: "synthetic-key" });
    [url, init] = fetchImpl.mock.calls[1];
    expect(String(url)).toBe("https://www.fantrax.com/fxea/general/getTeamRosters");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ leagueId: "league-1", period: 7, apiKey: "synthetic-key" });
    expect(new Headers(init?.headers).get("user-agent")).toMatch(/^FHFHockey\//);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchImpl.mockResolvedValueOnce(jsonResponse({ teams: [] }));
    await expect(getFantraxTeamRosters("league-1", 7, { fetchImpl, maxAttempts: 1, apiKey: "synthetic-key" })).rejects.toMatchObject({ code: "FANTRAX_SCHEMA_MISMATCH" });
    expect(JSON.stringify([info.mock.calls, warn.mock.calls])).not.toContain("synthetic-key");
  });

  it("reads the official NHL player ID catalog without a user credential", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      "fx-1": { name: "Dobson, Noah", fantraxId: "fx-1", team: "MTL", position: "D" },
    }));
    await expect(getFantraxPlayerIds({ fetchImpl, maxAttempts: 1 })).resolves.toHaveProperty("fx-1.name", "Dobson, Noah");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe("https://www.fantrax.com/fxea/general/getPlayerIds?sport=NHL");
    expect(init?.method).toBe("GET");
  });

  it("reads the official NHL ADP feed and rejects changed response shapes", async () => {
    const player = { id: "fx-1", name: "MacKinnon, Nathan", pos: "C" };
    const ranked = { ...player, ADP: 1.51 };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse([ranked]));
    await expect(getFantraxAdp({ fetchImpl, maxAttempts: 1 })).resolves.toHaveLength(1);
    expect(String(fetchImpl.mock.calls[0][0])).toBe("https://www.fantrax.com/fxea/general/getAdp?sport=NHL&limit=1000");
    expect(fetchImpl.mock.calls[0][1]?.method).toBe("GET");
    fetchImpl.mockResolvedValueOnce(jsonResponse([ranked, { ...player, ADP: "unknown" }]));
    await expect(getFantraxAdp({ fetchImpl, maxAttempts: 1 })).rejects.toMatchObject({ code: "FANTRAX_SCHEMA_MISMATCH" });
    fetchImpl.mockResolvedValueOnce(jsonResponse([ranked, player]));
    await expect(getFantraxAdp({ fetchImpl, maxAttempts: 1 })).rejects.toMatchObject({ code: "FANTRAX_SCHEMA_MISMATCH" });
  });

  it("preserves explicit null and provider ordering for ADP rows", async () => {
    const a = { id: "fx-a", name: "Alpha, Avery", pos: "C" };
    const b = { id: "fx-b", name: "Beta, Blake", pos: "D" };
    const rows = [
      { ...a, ADP: 12.5 }, { ...a, ADP: null },
      { ...b, ADP: null }, { ...b, ADP: 42 },
      { id: "fx-c", name: "Gamma, Casey", pos: "LW", ADP: 70 },
      { id: "fx-zero", name: "Zero, Drew", pos: "G", ADP: 0 },
    ];
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(rows));

    await expect(getFantraxAdp({ fetchImpl, maxAttempts: 1 })).resolves.toEqual(rows);
  });

  it("retries 429 responses, respects Retry-After, and never logs credentials", async () => {
    const secretId = "fixture-secret-never-log";
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ error: `response ${secretId}` }, 429, {
          "retry-after": "2",
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ league: { name: "NHL", sport: "NHL" } }),
      );
    const sleep = vi.fn().mockResolvedValue(undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      getFantraxLeagues(secretId, { fetchImpl, sleep }),
    ).resolves.toEqual({ league: { name: "NHL", sport: "NHL" } });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls[0][0]).toBeGreaterThanOrEqual(2_000);
    expect(sleep.mock.calls[0][0]).toBeLessThan(2_200);
    const logs = [...info.mock.calls, ...warn.mock.calls].flat().join(" ");
    expect(logs).toContain("FANTRAX_RATE_LIMITED");
    expect(logs).not.toContain(secretId);
    expect(logs).not.toContain("userSecretId");
    expect(logs).not.toContain("response");
  });

  it("rejects league-info responses when required settings structures disappear", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ leagueName: "Broken League" }));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      getFantraxLeagueInfo("league-1", { fetchImpl, maxAttempts: 1 }),
    ).rejects.toMatchObject({
      code: "FANTRAX_SCHEMA_MISMATCH",
      statusCode: 502,
      schemaIssue: { endpoint: "getLeagueInfo", issuePath: "rosterInfo", issueCode: "invalid_type" },
    });
  });

  it("names a schema mismatch by field names only, never response keys or values", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const players = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      "private-player-key": { name: "Private Name", fantraxId: 77, position: "C" },
    }));
    const error = await getFantraxPlayerIds({ fetchImpl: players, maxAttempts: 1 }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "FANTRAX_SCHEMA_MISMATCH",
      schemaIssue: { endpoint: "getPlayerIds", issuePath: "*.fantraxId", issueCode: "invalid_type" } });
    expect(JSON.stringify((error as { schemaIssue: unknown }).schemaIssue)).not.toMatch(/private|77/i);

    const leagues = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse("not-a-league-list"));
    await expect(getFantraxLeagues("secret", { fetchImpl: leagues, maxAttempts: 1 })).rejects.toMatchObject({
      schemaIssue: { endpoint: "getLeagues", issuePath: "(root)", issueCode: "invalid_union" },
    });
  });

  it("accepts additive fields and present-but-empty optional collections", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({
          leagueName: "Valid League",
          additiveLeagueField: true,
          rosterInfo: {
            positionConstraints: {},
            additiveRosterField: "kept",
          },
          scoringSystem: {
            type: "HEAD_TO_HEAD_POINTS",
            scoringCategorySettings: [],
            additiveScoringField: 1,
          },
          teamInfo: {},
        }),
      );
    vi.spyOn(console, "info").mockImplementation(() => undefined);

    await expect(
      getFantraxLeagueInfo("league-1", { fetchImpl, maxAttempts: 1 }),
    ).resolves.toMatchObject({
      additiveLeagueField: true,
      rosterInfo: { additiveRosterField: "kept" },
      scoringSystem: { additiveScoringField: 1 },
    });
  });

  // Control tests for the getLeagueInfo schema (TJ #298): the current valid shapes still pass, and an auth/error
  // envelope fails closed with a named code, whatever compatibility fix follows the probe.
  it.each([["points", pointsFixture], ["categories", categoriesFixture]])("accepts the current valid %s league shape", async (_kind, fixture) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(fixture));
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    await expect(getFantraxLeagueInfo("league-1", { fetchImpl, maxAttempts: 1 })).resolves.toMatchObject({
      leagueName: fixture.leagueName, rosterInfo: expect.any(Object), scoringSystem: expect.any(Object), teamInfo: expect.any(Object),
    });
  });

  it.each([
    ["an error body", { error: "synthetic refusal", code: 401 }, "FANTRAX_PROVIDER_REFUSED", "(envelope)", "provider_refused"],
    ["an empty object", {}, "FANTRAX_SCHEMA_MISMATCH", "leagueName", "invalid_type"],
    ["a message-only body", { message: "synthetic refusal" }, "FANTRAX_SCHEMA_MISMATCH", "leagueName", "invalid_type"],
    ["the keyless refusal shape", { error: { onScreen: false, code: "SYNTHETIC_CODE", message: "synthetic refusal" } },
      "FANTRAX_PROVIDER_REFUSED", "(envelope)", "provider_refused"],
    ["league fields beside an error key", { error: "synthetic refusal", teamInfo: {} }, "FANTRAX_SCHEMA_MISMATCH", "leagueName", "invalid_type"],
    ["a bad league field beside stray message and status keys", { ...pointsFixture, message: "synthetic", status: "synthetic", teamInfo: "synthetic" },
      "FANTRAX_SCHEMA_MISMATCH", "teamInfo", "invalid_type"],
  ])("fails closed with a named code on %s", async (_kind, envelope, code, issuePath, issueCode) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(envelope));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = await getFantraxLeagueInfo("league-1", { fetchImpl, maxAttempts: 1 }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code, statusCode: 502, schemaIssue: { endpoint: "getLeagueInfo", issuePath, issueCode } });
    // No provider text reaches the error, its schema issue or the request log.
    expect(JSON.stringify([(error as Error).message, (error as { schemaIssue: unknown }).schemaIssue, warn.mock.calls]))
      .not.toMatch(/synthetic/i);
  });

  it("keeps a valid league with stray message and status keys on the strict schema", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ...pointsFixture, message: "ok", status: "OK" }));
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    await expect(getFantraxLeagueInfo("league-1", { fetchImpl, maxAttempts: 1 })).resolves.toMatchObject({
      leagueName: pointsFixture.leagueName, teamInfo: expect.any(Object),
    });
  });

  it("retries network failures at most three times", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError("network unavailable"));
    const sleep = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      getFantraxLeagues("secret", { fetchImpl, sleep }),
    ).rejects.toMatchObject({
      code: "FANTRAX_NETWORK_ERROR",
      statusCode: 502,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("surfaces a long Retry-After without retrying before it expires", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({}, 429, { "retry-after": "120" }),
      );
    const sleep = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      getFantraxLeagues("secret", { fetchImpl, sleep }),
    ).rejects.toMatchObject({
      code: "FANTRAX_RATE_LIMITED",
      statusCode: 429,
      retryAfterSeconds: 120,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
