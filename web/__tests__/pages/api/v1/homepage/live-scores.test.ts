// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { Fetch } = vi.hoisted(() => ({ Fetch: vi.fn() }));
vi.mock("lib/cors-fetch", () => ({ default: Fetch }));

let handler: (req: any, res: any) => Promise<unknown>;

const live = {
  id: 1, gameState: "LIVE", gameScheduleState: "OK", startTimeUTC: "2026-12-22T00:00:00Z",
  clock: { timeRemaining: "08:15", inIntermission: false }, periodDescriptor: { number: 2, periodType: "REG" },
  homeTeam: { score: 2, sog: 14 }, awayTeam: { score: 1, sog: 9 },
};
const call = async (query: Record<string, unknown> = { date: "2026-12-21" }, method = "GET") => {
  const res: any = { headers: {} as Record<string, string>, statusCode: 0, body: undefined };
  res.setHeader = (name: string, value: string) => { res.headers[name] = value; };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; return res; };
  await handler({ method, query } as any, res);
  return res;
};

describe("GET /api/v1/homepage/live-scores", () => {
  beforeEach(async () => {
    // The route keeps its last read, so each test starts with a new copy.
    vi.resetModules();
    handler = (await import("../../../../../pages/api/v1/homepage/live-scores")).default;
    vi.useFakeTimers({ now: new Date("2026-12-22T01:00:00Z"), toFake: ["Date"] });
    Fetch.mockReset();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("answers a whole slate from one NHL call, stamped when that call began, cached for the rest of that minute", async () => {
    Fetch.mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-12-22T01:00:07Z"));
      return { ok: true, json: async () => ({ games: [live, { ...live, id: 2 }] }) };
    });
    const res = await call();
    expect(Fetch).toHaveBeenCalledTimes(1);
    expect(Fetch.mock.calls[0][0]).toBe("https://api-web.nhle.com/v1/score/2026-12-21");
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("public, max-age=0, s-maxage=53");
    expect(res.body.updatedAt).toBe("2026-12-22T01:00:00.000Z");
    expect(res.body.games.map(({ id }: { id: number }) => id)).toEqual([1, 2]);
  });

  it.each([
    ["an NHL error", async () => ({ ok: false, status: 503 })],
    ["a network failure or timeout", async () => { throw new Error("timeout"); }],
    ["a body without a games list", async () => ({ ok: true, json: async () => ({}) })],
  ])("never caches %s", async (_, answer) => {
    Fetch.mockImplementation(answer);
    const res = await call();
    expect(res.statusCode).toBe(502);
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });

  it("does not cache an empty list", async () => {
    Fetch.mockResolvedValue({ ok: true, json: async () => ({ games: [] }) });
    const res = await call();
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });

  it.each([
    {}, { date: "now" }, { date: "2026-13-40" }, { date: ["2026-12-21", "2026-12-20"] },
    { date: "2026-12-19" }, { date: "2026-12-22" }, { date: "2025-12-21" }, { date: "2026-12-21", v: "2" },
  ])(
    "refuses %j without calling the NHL", async (query) => {
      const res = await call(query);
      expect(res.statusCode).toBe(400);
      expect(res.headers["Cache-Control"]).toBe("no-store");
      expect(Fetch).not.toHaveBeenCalled();
    });

  it("also serves the previous Eastern date, for games that run past midnight", async () => {
    Fetch.mockResolvedValue({ ok: true, json: async () => ({ games: [live] }) });
    expect((await call({ date: "2026-12-20" })).statusCode).toBe(200);
  });

  it("serves a West Coast game still live after midnight Eastern, under the date it began", async () => {
    vi.setSystemTime(new Date("2026-12-22T05:30:00Z"));
    Fetch.mockResolvedValue({ ok: true, json: async () => ({ games: [live] }) });
    expect((await call({ date: "2026-12-21" })).body.games[0].gameState).toBe("LIVE");
    expect((await call({ date: "2026-12-22" })).statusCode).toBe(200);
    expect((await call({ date: "2026-12-20" })).statusCode).toBe(400);
    expect(Fetch).toHaveBeenCalledTimes(2);
  });

  it("makes one NHL call, and no retry, when the reply is bad", async () => {
    Fetch.mockResolvedValue({ ok: false, status: 500 });
    await call();
    expect(Fetch).toHaveBeenCalledTimes(1);
  });

  it("leaves out a live game it cannot read and still answers for the rest", async () => {
    Fetch.mockResolvedValue({ ok: true, json: async () => ({ games: [{ ...live, homeTeam: {} }, { ...live, id: 2 }] }) });
    const res = await call();
    expect(res.statusCode).toBe(200);
    expect(res.body.games.map(({ id }: { id: number }) => id)).toEqual([2]);
  });

  it("refuses other methods", async () => {
    expect((await call({ date: "2026-12-21" }, "POST")).statusCode).toBe(405);
    expect(Fetch).not.toHaveBeenCalled();
  });
});
