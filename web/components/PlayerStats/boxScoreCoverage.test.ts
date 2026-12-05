import { describe, expect, it, vi } from "vitest";

import {
  COVERAGE_DATE_CHUNK,
  fetchTeamBoxScoreIds
} from "./boxScoreCoverage";

type Call = { table: string; filters: Array<[string, ...unknown[]]> };

function fakeClient(
  respond: (call: Call) => { data: Array<{ date: string; game_id: number }> | null; error: unknown }
) {
  const calls: Call[] = [];
  const client = {
    from: vi.fn((table: string) => {
      const call: Call = { table, filters: [] };
      calls.push(call);
      const builder: any = {};
      for (const method of ["select", "eq", "gt", "in", "limit"]) {
        builder[method] = (...args: unknown[]) => {
          call.filters.push([method, ...args]);
          return builder;
        };
      }
      builder.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve(respond(call)).then(resolve);
      return builder;
    })
  };
  return { client, calls };
}

const datesOf = (call: Call) =>
  call.filters.find(([method]) => method === "in")?.[2] as string[];

describe("fetchTeamBoxScoreIds", () => {
  it("reads a season of dates in small, team-scoped, bounded chunks", async () => {
    const dates = Array.from({ length: 20 }, (_, i) =>
      `2018-10-${String(i + 1).padStart(2, "0")}`
    );
    const { client, calls } = fakeClient((call) => ({
      data: datesOf(call)
        .filter((date) => date !== "2018-10-05")
        .map((date) => ({ date, game_id: Number(date.slice(-2)) })),
      error: null
    }));

    const covered = await fetchTeamBoxScoreIds(
      client,
      "wgo_skater_stats",
      "team_abbrev",
      "MIN",
      [...dates, dates[0]].map(date => ({ date, gameId: Number(date.slice(-2)) }))
    );

    expect(calls).toHaveLength(Math.ceil(20 / COVERAGE_DATE_CHUNK));
    for (const call of calls) {
      expect(call.table).toBe("wgo_skater_stats");
      expect(call.filters).toContainEqual(["eq", "team_abbrev", "MIN"]);
      expect(datesOf(call).length).toBeLessThanOrEqual(COVERAGE_DATE_CHUNK);
      const limit = call.filters.find(([method]) => method === "limit")?.[1];
      expect(limit).toBe(datesOf(call).length * 40);
    }
    expect(calls.flatMap(datesOf)).toEqual(dates);
    expect(covered?.size).toBe(19);
    expect(covered?.has(5)).toBe(false);
  });

  it("stops at the first failed chunk and reports unknown coverage", async () => {
    const dates = Array.from({ length: 24 }, (_, i) =>
      `2026-01-${String(i + 1).padStart(2, "0")}`
    );
    const { client, calls } = fakeClient(() => ({
      data: null,
      error: { message: "canceling statement due to statement timeout" }
    }));

    await expect(
      fetchTeamBoxScoreIds(client, "wgo_skater_stats", "team_abbrev", "TBL", dates.map((date, i) => ({ date, gameId: i + 1 })))
    ).resolves.toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("skips the read without a team or dates", async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }));
    await expect(
      fetchTeamBoxScoreIds(client, "wgo_skater_stats", "team_abbrev", undefined, [{ date: "2026-01-01", gameId: 1 }])
    ).resolves.toBeNull();
    await expect(
      fetchTeamBoxScoreIds(client, "wgo_skater_stats", "team_abbrev", "TBL", [])
    ).resolves.toEqual(new Set());
    expect(calls).toHaveLength(0);
  });
});
