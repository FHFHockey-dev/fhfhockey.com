// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replayFrame } from "lib/frontOffice/valuation/yahooRehearsal.fixture";
import type { QualificationProof } from "lib/frontOffice/valuation/yahooQualification";
import { createQualificationHarness, type MockAuthorization, type MockBody, type MockTransport } from "./yahoo-qualification";

const date = "2026-12-12";
const at = (time: string) => date + "T" + time + ":00.000Z";
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const hang = () => new Promise<never>(() => {});
const stopped = { status: "stop", lineups: false, slotDepth: false, replacement: false };
const limited = { status: "partial", lineups: true, slotDepth: false, replacement: false };
const passed = { status: "pass", reason: "selected-pair", lineups: true, slotDepth: true, replacement: true };
const network = vi.fn(() => { throw new Error("Unexpected network access"); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  vi.setSystemTime(at("12:01"));
  vi.stubGlobal("fetch", network);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(network).not.toHaveBeenCalled();
});

// The only additional evidence is synthetic. Source clocks remain independent
// from the fake transport clock. The rehearsal's one-hour policy is test-only.
function fixture(count = 4) {
  const frame = replayFrame("league-a", "complete", 0);
  const { snapshot } = frame.read;
  const { context, players } = snapshot;
  const { leagueId, teamId, seasonId, startDate, endDate, timeZone } = context;
  const peerId = "league-a-peer", leagueKey = "453.l.7", teamKey = "453.l.7.t.1", peerKey = "453.l.7.t.2";
  const confirmed = { principal: "PRIVATE_PRINCIPAL", account: "PRIVATE_ACCOUNT", generation: "PRIVATE_GENERATION",
    gameKey: "453", leagueKey, teamKey, peerKey,
    selection: { authorized: true, leagueId, teamId, seasonId, startDate, endDate, timeZone, peerId } };
  const authorization: MockAuthorization = { kind: "mock-read-only", binding: structuredClone(confirmed),
    expiresAt: at("12:03"), entitled: true, owned: true, activeDraftedNHL: true, canRefresh: false, canWrite: false };
  const row = (playerId: string, positions: string, position = "active") =>
    ({ key: "453.p.1" + playerId, playerId, position, eligiblePositions: positions.split("/") });
  const owner = { id: teamId, key: teamKey, date, roster: { asOf: at("11:59"), openForModel: true, declared: 3,
    rows: [row("11", "LW"), row("12", "LW/D"), row("13", "D", "bench")] } };
  const peer = { id: peerId, key: peerKey, date, roster: { asOf: at("11:58"), openForModel: true, declared: 3,
    rows: [row("21", "D", "bench"), row("22", "LW/D"), row("23", "D")] } };
  type Page = QualificationProof["pages"][number];
  const rows: Page["rows"] = ["31", "32", "33", "34"].map(playerId => ({
    key: "453.p.1" + playerId, playerId, ownership: playerId === "34" ? "waivers" : "freeagents",
  }));
  const extra = players.find(p => p.id === "33")!;
  while (rows.length < count) {
    const id = String(1000 + rows.length), key = "453.p." + id;
    players.push({ ...extra, name: "Synthetic " + id, providerId: key, nhlId: Number(id), id });
    frame.review!.scan!.providerIds.push(key);
    rows.push({ key, playerId: id, ownership: "freeagents" });
  }
  const page = (start: number): Page => ({ leagueId, seasonId, start, observedAt: at("11:50"), population: count,
    declared: Math.min(25, Math.max(0, count - start)), rows: rows.slice(start, start + 25) });
  const first = page(0), second = page(25);
  const settings = { asOf: at("11:30"), zone: timeZone, rules: structuredClone(snapshot.rules), teams: 2 };
  const scoreboard = [{ owner: teamKey, peer: peerKey, start: startDate, end: endDate }];
  const responseScope = { leagueKey, seasonId };
  const bodies: MockBody[] = [
    { ...responseScope, resource: "settings", data: settings },
    { ...responseScope, resource: "owner", data: { ...structuredClone(owner), owned: true } },
    { ...responseScope, resource: "scoreboard", data: scoreboard },
    { ...responseScope, resource: "rosters", data: { declared: 2, teams: [owner, peer] } },
    { ...responseScope, resource: "wire-0", data: first },
    { ...responseScope, resource: "wire-25", data: second },
  ];
  const responses = bodies.map(body => ({
    status: 200, redirected: false, url: "", headers: new Headers(), headerMs: 5, bodyMs: 15,
    before: () => {}, decode: vi.fn<() => Promise<MockBody>>(async () => body),
  }));
  const effects = { write: vi.fn(forbidden), refresh: vi.fn(forbidden), lookup: vi.fn(forbidden) };
  function forbidden(): never { throw new Error("PRIVATE_SIDE_EFFECT"); }
  const requests: Parameters<MockTransport>[0][] = [];
  let reading = false;
  const transport: MockTransport = async request => {
    const response = responses[requests.length];
    requests.push(request);
    if (reading || !response) throw Error("Unexpected dispatch");
    reading = true;
    response.before();
    await wait(response.headerMs);
    const headers = new Headers(response.headers);
    if (!headers.has("date")) headers.set("date", new Date().toUTCString());
    return { status: response.status, redirected: response.redirected, url: response.url || request.url, headers,
      async json() {
        await wait(response.bodyMs);
        const result = await response.decode();
        reading = false;
        return result;
      } };
  };
  const input = { confirmed, frame, pair: { giveId: "11", playerId: "21" } };
  const make = (auth: MockAuthorization | null = authorization) => createQualificationHarness(input, auth, transport);
  const harness = make();
  async function run(using = harness) {
    const pending = using.run();
    await vi.runAllTimersAsync();
    const receipt = await pending;
    // Outside the error-redaction boundary. Even a caught write/refresh exception must fail the test.
    for (const [name, fn] of Object.entries(effects)) if (fn.mock.calls.length) throw Error("Forbidden mock " + name);
    expect(receipt.attempts).toHaveLength(requests.length);
    expect(JSON.stringify(receipt)).not.toMatch(/PRIVATE|453\.|team-a|league-a|https?:|Bearer|Authorization:/);
    expect(vi.getTimerCount()).toBe(0);
    return receipt;
  }
  return { input, authorization, make, harness, run, responses, requests, bodies, effects,
    first, second, settings, scoreboard, owner, peer };
}

type Lab = ReturnType<typeof fixture>;
type Report = Awaited<ReturnType<Lab["run"]>>;
// Vitest metadata contains only the bounded receipt. No request URL or response is exported.
function record(meta: object, name: string, result: Report) {
  Object.assign(meta, { qualification: { name, ...result } });
}

describe("offline Yahoo transport", () => {
  it("runs six serial GETs into the existing verifier and refuses an explicit seventh", async ({ task }) => {
    const lab = fixture(26);
    const before = structuredClone(lab.input);
    const result = await lab.run();
    const expected = ["league/453.l.7/settings", "team/453.l.7.t.1/roster;date=2026-12-12",
      "league/453.l.7/scoreboard", "league/453.l.7/teams/roster/players",
      "league/453.l.7/players;status=A;sort=OR;start=0;count=25/ownership",
      "league/453.l.7/players;status=A;sort=OR;start=25;count=25/ownership"];
    expect(lab.requests.map(({ signal, ...request }) => ({ ...request, aborted: signal.aborted })))
      .toEqual(expected.map(path => ({ url: "https://fantasysports.yahooapis.com/fantasy/v2/" + path + "?format=json",
        method: "GET", redirect: "error", credentials: "omit", cache: "no-store", aborted: false })));
    expect(result).toEqual({ ...passed, mode: "offline-mock", attempts:
      ["settings", "owner", "scoreboard", "rosters", "wire-0", "wire-25"].map((resource, i) =>
        ({ resource, startMs: i * 20, endMs: (i + 1) * 20, status: 200 })) });
    expect(lab.input).toEqual(before);
    const seventh = await lab.harness.next();
    expect(seventh).toEqual({ ...result, ...stopped, reason: "request-cap" });
    expect(lab.requests).toHaveLength(6);
    record(task.meta, "verified success", result);
    Object.assign(task.meta, { seventh: seventh!.reason });
  });

  it("finishes on a verified short page and cannot reuse the grant", async () => {
    const lab = fixture();
    expect(await lab.run()).toMatchObject(passed);
    expect(await lab.make().run()).toMatchObject({ ...stopped, reason: "no-unused-grant", attempts: [] });
    expect(await lab.harness.next()).toMatchObject({ ...stopped, reason: "run-closed" });
    expect(lab.requests).toHaveLength(5);
  });

  it("refuses missing or expired authorization before the first dispatch", async ({ task }) => {
    const lab = fixture();
    expect(await lab.run(lab.make(null))).toMatchObject(stopped);
    lab.authorization.expiresAt = at("12:01");
    const result = await lab.run();
    expect(result).toMatchObject({ ...stopped, reason: "expired-authorization", attempts: [] });
    record(task.meta, "expired authorization", result);
  });

  it("binds one confirmed principal, owned team, active season and future opponent", async () => {
    const changes: ((lab: Lab) => void)[] = [
      l => l.authorization.owned = false, l => l.authorization.entitled = false, l => l.authorization.activeDraftedNHL = false,
      l => l.authorization.binding.principal = "other", l => l.authorization.binding.account = "other",
      l => l.authorization.binding.generation = "other", l => l.authorization.binding.selection.seasonId++,
      l => l.input.confirmed.selection.teamId = "other", l => l.input.confirmed.selection.peerId = "other",
      l => l.input.confirmed.selection.authorized = false, l => l.input.confirmed.selection.endDate = date,
      l => Object.assign(l.authorization, { canRefresh: true }), l => Object.assign(l.authorization, { canWrite: true }),
    ];
    for (const change of changes) {
      const lab = fixture();
      change(lab);
      expect(await lab.run()).toMatchObject({ ...stopped, attempts: [] });
    }
  });

  it("rejects a different bound league and mismatched or injected keys even on matching grants", async ({ task }) => {
    const lab = fixture();
    lab.authorization.binding.leagueKey = "453.l.8";
    const result = await lab.run();
    expect(result).toMatchObject({ ...stopped, reason: "scope-or-authorization", attempts: [] });
    record(task.meta, "wrong bound league", result);
    for (const change of [{ teamKey: "453.l.8.t.1" }, { leagueKey: "453.l.7/../../other" },
      { teamKey: "453.l.7.t.1?format=json&extra=true" }, { peerKey: "https://foreign.invalid" },
      { peerKey: "453.l.7.t.1" }, { gameKey: "999" }]) {
      const faulty = fixture();
      Object.assign(faulty.input.confirmed, change);
      Object.assign(faulty.authorization.binding, change);
      expect(await faulty.run()).toMatchObject({ ...stopped, attempts: [] });
    }
  });

  it("denies an in-progress matchup and missing local rates even before reading settings", async () => {
    const current = fixture();
    current.input.confirmed.selection.startDate = current.authorization.binding.selection.startDate = date;
    current.input.frame.read.snapshot.context.startDate = date;
    current.input.frame.read.snapshot.matchupWeeks![0].startDate = date;
    expect(await current.run()).toMatchObject({ ...stopped, reason: "unconfirmed-scope", attempts: [] });
    const incomplete = fixture();
    delete incomplete.input.frame.scenario!.perStart["21"];
    expect(await incomplete.run()).toMatchObject({ ...stopped, reason: "missing-local-evidence", attempts: [] });
  });

  it("stops at a wrong-league response without asking for the next resource", async ({ task }) => {
    const lab = fixture();
    lab.bodies[1].leagueKey = "453.l.8";
    const result = await lab.run();
    expect(result).toMatchObject({ ...stopped, reason: "response-scope" });
    expect(lab.requests).toHaveLength(2);
    record(task.meta, "wrong response league", result);
  });

  it("checks settings, ownership, matchup and both rosters before proceeding", async () => {
    const failures: [number, (lab: Lab) => void][] = [
      [1, l => l.settings.rules.lineupMode = "weekly"],
      [2, l => Object.assign(l.bodies[1].data, { owned: false })],
      [3, l => l.scoreboard[0].end = "2026-12-20"],
      [3, l => l.scoreboard.push(l.scoreboard[0])],
      [4, l => l.owner.roster.rows.pop()],
      [4, l => l.peer.roster.rows[1] = l.peer.roster.rows[0]],
      [4, l => l.peer.roster.openForModel = false],
      [4, l => l.peer.roster.asOf = at("09:00")],
    ];
    for (const [calls, change] of failures) {
      const lab = fixture();
      change(lab);
      expect(await lab.run()).toMatchObject(stopped);
      expect(lab.requests).toHaveLength(calls);
    }
  });

  it("refuses redirects including a followed redirect or changed final URL, without reading the body", async ({ task }) => {
    for (const kind of ["status", "location", "followed", "origin", "path"]) {
      const lab = fixture();
      const response = lab.responses[0];
      if (kind === "status") response.status = 302;
      if (kind === "location") response.headers.set("location", "https://foreign.invalid/PRIVATE");
      if (kind === "followed") response.redirected = true;
      if (kind === "origin") response.url = "https://fantasysports.yahooapis.com.invalid/PRIVATE";
      if (kind === "path") response.url = "https://fantasysports.yahooapis.com/fantasy/v2/users";
      const result = await lab.run();
      expect(result).toMatchObject({ ...stopped, reason: "redirect-or-url" });
      expect(lab.requests).toHaveLength(1);
      expect(response.decode).not.toHaveBeenCalled();
      if (kind === "status") record(task.meta, "redirect", result);
    }
  });

  it.each([401, 403, 429, 500])("ends on HTTP %s without retry, refresh or additional reads", async status => {
    const lab = fixture();
    lab.responses[2].status = status;
    expect(await lab.run()).toMatchObject({ ...stopped, reason: "http-or-retry" });
    expect(lab.requests).toHaveLength(3);
    expect(lab.responses[2].decode).not.toHaveBeenCalled();
  });

  it("rejects stale transport clocks, retry instructions, provider errors and authorization drift", async () => {
    const failures: ((l: Lab) => void)[] = [
      l => l.responses[1].headers.set("date", at("11:50")),
      l => l.responses[1].headers.set("age", "61"),
      l => l.responses[1].headers.set("retry-after", "0"),
      l => Object.assign(l.bodies[1], { error: "PRIVATE_ERROR" }),
      l => l.responses[1].before = () => { l.authorization.binding.generation = "changed"; },
    ];
    for (const change of failures) {
      const lab = fixture();
      change(lab);
      expect(await lab.run()).toMatchObject(stopped);
      expect(lab.requests).toHaveLength(2);
    }
  });

  it("aborts on expiry during a read without trying to renew it", async () => {
    const lab = fixture();
    lab.authorization.expiresAt = date + "T12:01:00.030Z";
    const result = await lab.run();
    expect(result).toMatchObject({ ...stopped, reason: "expired-authorization" });
    expect(result.attempts[1].endMs).toBe(30);
    expect(lab.requests[1].signal.aborted).toBe(true);
  });

  it("cancels an overlapping call and leaves no late read to advance the run", async () => {
    const lab = fixture();
    const pending = lab.harness.next();
    expect(await lab.harness.next()).toMatchObject({ ...stopped, reason: "overlap" });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject(stopped);
    expect(lab.requests).toHaveLength(1);
    expect(lab.requests[0].signal.aborted).toBe(true);
    expect(lab.responses[0].decode).not.toHaveBeenCalled();
  });

  it("counts a timed-out GET once and rejects late headers without decoding them", async ({ task }) => {
    const lab = fixture();
    lab.responses[0].headerMs = 10_001;
    const result = await lab.run();
    expect(result).toMatchObject({ ...stopped, reason: "request-timeout",
      attempts: [{ resource: "settings", startMs: 0, endMs: 10_000, status: 0 }] });
    expect(lab.requests[0].signal.aborted).toBe(true);
    expect(lab.responses[0].decode).not.toHaveBeenCalled();
    record(task.meta, "late headers", result);
  });

  it("times out an uncooperative response body even after a 200", async ({ task }) => {
    const lab = fixture();
    lab.responses[0].decode.mockImplementation(hang);
    const result = await lab.run();
    expect(result).toMatchObject({ ...stopped, reason: "request-timeout",
      attempts: [{ resource: "settings", endMs: 10_000, status: 200 }] });
    expect(lab.requests[0].signal.aborted).toBe(true);
    record(task.meta, "stalled body", result);
  });

  it("aborts at the 45-second whole-run deadline even inside the last body", async ({ task }) => {
    const lab = fixture(26);
    for (const response of lab.responses) response.bodyMs = 8_895;
    const result = await lab.run();
    expect(result).toMatchObject({ ...stopped, reason: "total-timeout" });
    expect(result.attempts[5]).toEqual({ resource: "wire-25", startMs: 44_500, endMs: 45_000, status: 200 });
    expect(lab.requests[5].signal.aborted).toBe(true);
    record(task.meta, "total deadline", result);
  });

  it("preserves only supported comparisons on a truncated first page and does not fetch the next one", async ({ task }) => {
    const lab = fixture(26);
    lab.first.rows.pop();
    const result = await lab.run();
    expect(result).toMatchObject({ ...limited, reason: "page-count" });
    expect(lab.requests).toHaveLength(5);
    record(task.meta, "truncated page", result);
  });

  it("checks raw identities and page limits before advancing, including the second page", async () => {
    const failures: [number, (lab: Lab) => void, string][] = [
      [5, l => l.first.rows.push(l.second.rows[0]), "page-limit"],
      [5, l => l.first.rows[1].playerId = null, "wire-identity"],
      [5, l => l.first.rows[1] = l.first.rows[0], "duplicate-wire-key"],
      [5, l => l.first.rows[3].ownership = "freeagents", "wire-status"],
      [5, l => l.first.population = 5, "population-count"],
      [6, l => l.second.start = 50, "wire-scope"],
      [6, l => l.second.rows.pop(), "page-count"],
      [6, l => l.second.rows[0] = l.first.rows[24], "duplicate-wire-key"],
    ];
    for (const [calls, change, reason] of failures) {
      const lab = fixture(26);
      change(lab);
      const result = await lab.run();
      expect(result.reason).toBe(reason);
      expect(result.replacement || result.slotDepth).toBe(false);
      expect(lab.requests).toHaveLength(calls);
    }
  });

  it("does not continue a full first page when its source is stale or contradicts the reviewed scan", async () => {
    const stale = fixture(26);
    stale.first.observedAt = stale.input.frame.read.snapshot.evidence.availability.asOf =
      stale.input.frame.review!.scan!.asOf = at("10:00");
    expect(await stale.run()).toMatchObject({ ...limited, reason: "incomplete_or_stale_wire" });
    expect(stale.requests).toHaveLength(5);
    const mismatch = fixture(26);
    mismatch.input.frame.review!.scan!.providerIds[0] = "453.p.9999";
    expect(await mismatch.run()).toMatchObject({ ...limited, reason: "scan-mismatch" });
    expect(mismatch.requests).toHaveLength(5);
  });

  it("rejects ambiguous matchup coverage at preflight", async () => {
    const lab = fixture();
    const weeks = lab.input.frame.read.snapshot.matchupWeeks!;
    weeks.push({ ...weeks[0], week: weeks[0].week + 1 });
    expect(await lab.run()).toMatchObject({ ...stopped, reason: "unconfirmed-scope", attempts: [] });
  });

  it("never certifies a full last page or a short page without independent exhaustion evidence", async () => {
    const full = fixture(50);
    expect(await full.run()).toMatchObject({ ...limited, reason: "no-terminal-page" });
    expect(full.requests).toHaveLength(6);
    const short = fixture();
    short.first.population = null;
    expect(await short.run()).toMatchObject({ ...limited, reason: "no-terminal-page" });
    expect(short.requests).toHaveLength(5);
    const empty = fixture(25);
    empty.first.population = empty.second.population = null;
    expect(await empty.run()).toMatchObject(passed);
  });

  it("exposes neither transport exceptions nor private body diagnostics", async () => {
    const lab = fixture();
    lab.responses[0].before = () => { throw Error("PRIVATE_ACCOUNT Bearer PRIVATE_VALUE"); };
    expect(await lab.run()).toEqual({ ...stopped, mode: "offline-mock", reason: "transport-error",
      attempts: [{ resource: "settings", startMs: 0, endMs: 0, status: 0 }] });
    const invalid = fixture();
    invalid.responses[1].decode.mockRejectedValue(Error("PRIVATE_BODY"));
    expect(await invalid.run()).toMatchObject({ ...stopped, reason: "invalid-response" });
    expect(invalid.requests).toHaveLength(2);
  });

  it.each(["write", "refresh", "lookup"] as const)("fails the test audit on a forbidden mock %s even if caught", async op => {
    const lab = fixture();
    lab.responses[0].before = lab.effects[op];
    await expect(lab.run()).rejects.toThrow("Forbidden mock " + op);
    expect(lab.requests).toHaveLength(1);
    expect(lab.effects[op]).toHaveBeenCalledOnce();
  });
});
