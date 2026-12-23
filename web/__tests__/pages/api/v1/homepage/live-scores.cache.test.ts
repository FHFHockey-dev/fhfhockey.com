// @vitest-environment node
/**
 * What the live-scores route guarantees when many tabs ask at once and around the
 * 60 s expiry. The CDN is simulated: `collapse` decides whether simultaneous misses
 * share one run, which `s-maxage` alone does not promise. `instances` is how many
 * separate copies of the function answer; code in one can't see another.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { Fetch } = vi.hoisted(() => ({ Fetch: vi.fn() }));
vi.mock("lib/cors-fetch", () => ({ default: Fetch }));

const T0 = Date.parse("2026-12-22T01:00:00Z");
const DATE = "2026-12-21";
const row = {
  id: 1, gameState: "LIVE", periodDescriptor: { number: 2, periodType: "REG" },
  clock: { timeRemaining: "08:15", inIntermission: false }, homeTeam: { score: 2, sog: 14 }, awayTeam: { score: 1, sog: 9 },
};
const at = (ms: number) => vi.setSystemTime(T0 + ms);

async function world({ instances = 1, shared = true, collapse = true } = {}) {
  const handlers: any[] = [];
  for (let i = 0; i < instances; i += 1) {
    vi.resetModules();
    handlers.push((await import("../../../../../pages/api/v1/homepage/live-scores")).default);
  }
  let runs = 0;
  let stored: { body: any; until: number } | null = null;
  let running: Promise<any> | null = null;
  const run = async () => {
    const handler = handlers[runs % instances];
    runs += 1;
    const res: any = { headers: {} };
    res.setHeader = (name: string, value: string) => { res.headers[name] = value; };
    res.status = (code: number) => { res.statusCode = code; return res; };
    res.json = (body: unknown) => { res.body = body; return res; };
    await handler({ method: "GET", query: { date: DATE } }, res);
    const age = /s-maxage=(\d+)/.exec(res.headers["Cache-Control"]);
    if (shared && age) stored = { body: res, until: Date.now() + Number(age[1]) * 1000 };
    return res;
  };
  return {
    runs: () => runs,
    ask: () => {
      if (stored && Date.now() < stored.until) return Promise.resolve(stored.body);
      if (!collapse) return run();
      running ??= run().finally(() => { running = null; });
      return running;
    },
  };
}
const age = (res: any) => Date.now() - Date.parse(res.body.updatedAt);

describe("live-scores under concurrent tabs", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: T0, toFake: ["Date"] });
    Fetch.mockReset().mockImplementation(async () => ({ ok: true, json: async () => ({ games: [row] }) }));
  });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    // The CDN collapses misses.
    [{ collapse: true }, 1, 1],
    // It does not: every tab runs the function, and one instance still makes one NHL call.
    [{ collapse: false }, 100, 1],
    [{ collapse: false, instances: 5 }, 100, 5],
    // Nothing shared at all: the code can't prevent one NHL call per tab.
    [{ collapse: false, instances: 100 }, 100, 100],
  ])("100 tabs on a cold cache with %j: %i runs, %i NHL calls", async (options, runs, calls) => {
    const cdn = await world(options);
    const answers = await Promise.all(Array.from({ length: 100 }, cdn.ask));
    expect([cdn.runs(), Fetch.mock.calls.length]).toEqual([runs, calls]);
    for (const res of answers) expect(res).toMatchObject({ statusCode: 200, body: { games: [{ id: 1 }] } });
  });

  it("serves the same answer until 60 s after the NHL was read, then reads once more", async () => {
    const cdn = await world({ collapse: false });
    await cdn.ask();
    at(59_999);
    await Promise.all([cdn.ask(), cdn.ask()]);
    expect([cdn.runs(), Fetch.mock.calls.length]).toEqual([1, 1]);
    at(60_000);
    await Promise.all([cdn.ask(), cdn.ask(), cdn.ask()]);
    expect([cdn.runs(), Fetch.mock.calls.length]).toEqual([4, 2]);
    at(60_001);
    expect(age(await cdn.ask())).toBe(1);
    expect(Fetch).toHaveBeenCalledTimes(2);
  });

  it("counts a slow NHL reply against the 60 s, and a second region gets only what is left", async () => {
    Fetch.mockImplementationOnce(async () => { at(5_000); return { ok: true, json: async () => ({ games: [row] }) }; });
    const cdn = await world({ shared: false, collapse: false });
    expect((await cdn.ask()).headers["Cache-Control"]).toBe("public, max-age=0, s-maxage=55");
    at(40_000);
    expect((await cdn.ask()).headers["Cache-Control"]).toBe("public, max-age=0, s-maxage=20");
    expect(Fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a shared cache", { collapse: false }, 60, 60],
    ["no shared cache, one instance", { shared: false, collapse: false }, 6000, 60],
    ["no shared cache, four instances", { shared: false, collapse: false, instances: 4 }, 6000, 240],
  ])("an hour of 100 staggered tabs with %s", async (_, options, runs, calls) => {
    const cdn = await world(options);
    let oldest = 0;
    for (let i = 0; i < 6000; i += 1) {
      at(i * 600);
      oldest = Math.max(oldest, age(await cdn.ask()));
    }
    expect([cdn.runs(), Fetch.mock.calls.length]).toEqual([runs, calls]);
    expect(oldest).toBeLessThan(60_000);
  });

  it.each([
    ["refuses", { ok: false, status: 429 }], ["fails", { ok: false, status: 503 }], ["sends an unreadable answer", { ok: true, json: async () => ({}) }],
    ["sends an empty list", { ok: true, json: async () => ({ games: [] }) }],
  ])("asks the NHL once in 30 s, not once per visitor, when it %s", async (_, reply) => {
    Fetch.mockResolvedValue(reply);
    const cdn = await world({ collapse: false });
    for (let second = 0; second < 30; second += 1) {
      at(second * 1000);
      expect((await cdn.ask()).headers["Cache-Control"]).toBe("no-store");
    }
    expect([cdn.runs(), Fetch.mock.calls.length]).toEqual([30, 1]);
    // Then it is asked again, and a good answer is served and cached as usual.
    Fetch.mockResolvedValue({ ok: true, json: async () => ({ games: [row] }) });
    at(30_000);
    expect(await cdn.ask()).toMatchObject({ statusCode: 200, headers: { "Cache-Control": "public, max-age=0, s-maxage=60" } });
    expect(Fetch).toHaveBeenCalledTimes(2);
  });

  it("counts the 30 s from when a slow read gave up, and one date's failure never blocks the other", async () => {
    vi.resetModules();
    const handler = (await import("../../../../../pages/api/v1/homepage/live-scores")).default;
    const ask = async (date: string) => { const res: any = { setHeader() {}, status: (code: number) => { res.code = code; return res; }, json: () => res }; await handler({ method: "GET", query: { date } } as any, res); return res.code; };
    Fetch.mockImplementationOnce(async () => { at(8_000); throw new Error("timeout"); });
    expect(await ask(DATE)).toBe(502);
    expect(await ask("2026-12-20")).toBe(200);
    at(37_999);
    expect(await ask(DATE)).toBe(502);
    expect(Fetch).toHaveBeenCalledTimes(2);
    at(38_000);
    expect(await ask(DATE)).toBe(200);
  });

  it("shares one failed call among simultaneous tabs", async () => {
    Fetch.mockResolvedValue({ ok: false, status: 503 });
    const cdn = await world({ collapse: false });
    const answers = await Promise.all(Array.from({ length: 100 }, cdn.ask));
    expect(Fetch).toHaveBeenCalledTimes(1);
    for (const res of answers) expect([res.statusCode, res.headers["Cache-Control"]]).toEqual([502, "no-store"]);
  });

  it("keeps the two allowed dates apart", async () => {
    vi.resetModules();
    const handler = (await import("../../../../../pages/api/v1/homepage/live-scores")).default;
    const res: any = { setHeader() {}, status: () => res, json: () => res };
    await Promise.all(["2026-12-21", "2026-12-20", "2026-12-21"].map((date) => handler({ method: "GET", query: { date } } as any, res)));
    expect(Fetch.mock.calls.map(([url]) => url.slice(-10)).sort()).toEqual(["2026-12-20", "2026-12-21"]);
  });
});
