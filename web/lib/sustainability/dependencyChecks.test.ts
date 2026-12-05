import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertScorePrerequisites,
  assertWindowZPrerequisites,
  isSustainabilityDependencyError
} from "./dependencyChecks";

const fetchMock = vi.hoisted(() => vi.fn<typeof fetch>());

vi.mock("lib/supabase/server", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return {
    default: createClient("https://sustainability.invalid", "test-key", {
      global: { fetch: fetchMock },
      auth: { autoRefreshToken: false, persistSession: false },
    }),
  };
});

const timeout = { code: "57014", message: "canceling statement due to statement timeout" };
const found = (row: Record<string, unknown>) => async () => Response.json([row]);
const none = async () => Response.json([]);
const timedOut = async () => Response.json(timeout, { status: 500 });

function request(index: number) {
  const [input, init] = fetchMock.mock.calls[index];
  const url = new URL(String(input));
  return {
    table: url.pathname.replace("/rest/v1/", ""),
    params: Object.fromEntries(url.searchParams),
    method: init?.method,
    prefer: new Headers(init?.headers).get("prefer"),
  };
}

describe("assertScorePrerequisites", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("checks baseline, priors and Window Z with one-row reads, the same filters and no exact count", async () => {
    fetchMock
      .mockImplementationOnce(found({ player_id: 8470613 }))
      .mockImplementationOnce(found({ season_id: 20262027 }))
      .mockImplementationOnce(found({ player_id: 8470613 }));

    const timings = await assertScorePrerequisites(20262027, "2026-11-27");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect([0, 1, 2].map(request)).toEqual([
      { table: "player_baselines", method: "GET", prefer: null,
        params: { select: "player_id", snapshot_date: "eq.2026-11-27", limit: "1" } },
      { table: "sustainability_priors", method: "GET", prefer: null,
        params: { select: "season_id", season_id: "eq.20262027", limit: "1" } },
      { table: "sustainability_window_z", method: "GET", prefer: null,
        params: { select: "player_id", season_id: "eq.20262027", snapshot_date: "eq.2026-11-27", limit: "1" } },
    ]);
    expect(Object.keys(timings)).toEqual(["player_baselines", "sustainability_priors", "sustainability_window_z"]);
    expect(Object.values(timings).every(ms => Number.isInteger(ms) && ms >= 0)).toBe(true);
  });

  it.each([
    ["player_baselines", "missing_player_baselines_snapshot", [none], 1],
    ["sustainability_priors", "missing_sustainability_priors", [found({ player_id: 1 }), none], 2],
    ["sustainability_window_z", "missing_sustainability_window_z", [found({ player_id: 1 }), found({ season_id: 1 }), none], 3],
  ] as const)("keeps the structured 424 when %s has no matching row", async (read, code, responses, calls) => {
    for (const response of responses) fetchMock.mockImplementationOnce(response);

    const failure = await assertScorePrerequisites(20262027, "2026-11-27").catch(error => error);

    expect(isSustainabilityDependencyError(failure)).toBe(true);
    expect(failure).toMatchObject({ statusCode: 424, issue: { code }, prerequisite_read: read });
    expect(Object.keys(failure.prerequisite_timings_ms)).toContain(read);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it.each([
    ["player_baselines", [timedOut], 1],
    ["sustainability_priors", [found({ player_id: 1 }), timedOut], 2],
    ["sustainability_window_z", [found({ player_id: 1 }), found({ season_id: 1 }), timedOut], 3],
  ] as const)("propagates a %s statement timeout with the database error intact and named", async (read, responses, calls) => {
    for (const response of responses) fetchMock.mockImplementationOnce(response);

    const failure = await assertScorePrerequisites(20262027, "2026-11-27").catch(error => error);

    expect(isSustainabilityDependencyError(failure)).toBe(false);
    expect(failure).toMatchObject({ ...timeout, prerequisite_read: read });
    expect(Object.keys(failure.prerequisite_timings_ms)).toEqual(
      ["player_baselines", "sustainability_priors", "sustainability_window_z"].slice(0, calls)
    );
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it("names a read that fails before any response arrives", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

    const failure = await assertScorePrerequisites(20262027, "2026-11-27").catch(error => error);

    expect(failure).toMatchObject({ prerequisite_read: "player_baselines" });
    expect(failure.message).toMatch(/fetch failed/);
  });
});

describe("assertWindowZPrerequisites (rebuild-window-z caller)", () => {
  beforeEach(() => fetchMock.mockReset());

  it("reads only baseline and priors and still resolves for its caller", async () => {
    fetchMock
      .mockImplementationOnce(found({ player_id: 1 }))
      .mockImplementationOnce(found({ season_id: 1 }));

    await expect(assertWindowZPrerequisites(20262027, "2026-11-27")).resolves.toEqual({
      player_baselines: expect.any(Number),
      sustainability_priors: expect.any(Number),
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
