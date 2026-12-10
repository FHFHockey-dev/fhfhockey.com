// @vitest-environment node
// Unit tests for the Lines BATCH-1 route harness itself: no database, no PostgREST, no network.
import { createHash, createHmac } from "node:crypto";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  PINNED_POSTGREST_SHA256, ROUTE_FLAG_NAMES, ROUTE_INPUTS_FILE, checkRequirements, unsettledFlags, createNetworkDeniedFetch, diffCounts, loadBatch1Items,
  columnFlags, loadRouteInputs, loadRowsSql, postgrestSettings, refusal, replayRequest, routeStubs, scopeFlags, selectColumns, selftestInputs, signJwt, startRestProxy,
  streamFromRows, type Batch1Item, type RestRequest,
  itemReach,
} from "./harness";

const SYNTHETIC = path.join(__dirname, "fixtures", "synthetic-route-inputs");
const scratch = mkdtempSync(path.join(os.tmpdir(), "lines-route-harness-"));
/** Made-up items in PICK.json's shape (the real ones live only in the sealed packet). */
const ITEMS: Batch1Item[] = [1, 2, 3, 4, 5].map((n) => ({ tbl: n % 2 ? "lines_ccc_ifttt_events" : "line_source_ifttt_events",
  id: `00000000-0000-4000-8000-00000000010${n}`, tweetId: `100000000000000010${n}`, src: n % 2 ? "cccmiddleton" : "selftestsrc",
  team: 900 + n, reportDate: "2026-12-06", gameId: n === 2 ? 2026099902 : null, receivedAt: `2026-12-06T0${n}:00:00+00:00` }));

function writeInputs(dir: string, mutate: (inputs: any) => void) {
  mkdirSync(dir, { recursive: true });
  const inputs = loadRouteInputs(SYNTHETIC, { allowSynthetic: true }) as any;
  const copy = JSON.parse(JSON.stringify(inputs));
  mutate(copy);
  writeFileSync(path.join(dir, ROUTE_INPUTS_FILE), JSON.stringify(copy));
  return dir;
}

describe("route inputs", () => {
  it("accepts the synthetic fixture only in selftest mode", () => {
    expect(loadRouteInputs(SYNTHETIC, { allowSynthetic: true }).synthetic).toBe(true);
    expect(() => loadRouteInputs(SYNTHETIC)).toThrow(/synthetic inputs are only accepted in selftest mode/);
  });

  it("refuses a missing file, a row count that disagrees with part_rows, and a part at its cap", () => {
    expect(() => loadRouteInputs(path.join(scratch, "absent"))).toThrow(/route inputs missing/);
    const mismatch = writeInputs(path.join(scratch, "mismatch"), (x) => { x.part_rows.teams = 5; });
    expect(() => loadRouteInputs(mismatch, { allowSynthetic: true })).toThrow(/teams: 2 rows but part_rows.teams = 5/);
    const capped = writeInputs(path.join(scratch, "capped"), (x) => { x.caps.teams = 2; });
    expect(() => loadRouteInputs(capped, { allowSynthetic: true })).toThrow(/teams: 2 rows reached its cap/);
  });

  it("refuses production-shaped inputs from another commit or without the five items", () => {
    const other = writeInputs(path.join(scratch, "other"), (x) => { delete x.synthetic; x.commit = "deadbeef"; });
    const error = (() => { try { loadRouteInputs(other); return ""; } catch (e: any) { return e.message; } })();
    expect(error).toMatch(/commit deadbeef is not 40e8ce1d9/);
    expect(error).toMatch(/production inputs must be the L-36 parts/);
    expect(error).toMatch(/the five items are unknown/);
    const withItems = (() => { try { loadRouteInputs(other, { items: ITEMS }); return ""; } catch (e: any) { return e.message; } })();
    for (const item of ITEMS) expect(withItems).toContain(`item ${item.id}`);
  });

  it("accepts the connector's row shape [{ route_inputs }]", () => {
    const dir = path.join(scratch, "wrapped");
    mkdirSync(dir, { recursive: true });
    const inputs = loadRouteInputs(SYNTHETIC, { allowSynthetic: true });
    writeFileSync(path.join(dir, ROUTE_INPUTS_FILE), JSON.stringify([{ route_inputs: inputs }]));
    expect(loadRouteInputs(dir, { allowSynthetic: true }).frozen_now).toBe(inputs.frozen_now);
  });
});

describe("requirements and refusal", () => {
  it("names every missing precondition at once", () => {
    const text = refusal(checkRequirements({}));
    expect(text).toMatch(/refused/);
    for (const name of ["POSTGREST_BIN", "LINES_REPLAY_ROUTE_INPUTS", "LINES_REPLAY_DB_SOCKET", "LINES_REPLAY_BATCH1_DIR", "LINES_REPLAY_GRANT_DIR", "LINES_REPLAY_FLAGS"]) {
      expect(text).toContain(`- ${name}:`);
    }
  });

  it("refuses a PostgREST binary that is not the pinned one", () => {
    const fake = path.join(scratch, "postgrest");
    writeFileSync(fake, "#!/bin/sh\nexit 0\n");
    chmodSync(fake, 0o755);
    const bin = checkRequirements({ POSTGREST_BIN: fake }).find((r) => r.name === "POSTGREST_BIN")!;
    expect(bin.ok).toBe(false);
    expect(bin.detail).toContain(`is not the pinned ${PINNED_POSTGREST_SHA256}`);
  });
});

describe("flags and items", () => {
  const flagsFile = (body: unknown) => { const f = path.join(scratch, `flags-${Math.random()}.json`); writeFileSync(f, JSON.stringify(body)); return f; };
  const values = Object.fromEntries(ROUTE_FLAG_NAMES.map((n) => [n, null]));

  it("refuses unsettled flags for a real run but accepts them for the selftest", () => {
    const f = flagsFile({ status: "inferred", values });
    expect(checkRequirements({ LINES_REPLAY_FLAGS: f }).find((r) => r.name === "LINES_REPLAY_FLAGS")!.detail).toMatch(/has unsettled switches: TWEET_PIPELINE_INTERPRETATION_ENABLED/);
    expect(checkRequirements({ LINES_REPLAY_FLAGS: f }, { allowSynthetic: true }).find((r) => r.name === "LINES_REPLAY_FLAGS")!.ok).toBe(true);
    expect(checkRequirements({ LINES_REPLAY_FLAGS: flagsFile({ confirmed: true, values }) }).find((r) => r.name === "LINES_REPLAY_FLAGS")!.ok).toBe(true);
    // Per-switch classes (L-37): settled classes pass; "needs_tj" passes only with TJ's confirmation.
    const classes = Object.fromEntries(ROUTE_FLAG_NAMES.map((n) => [n, { class: "inert", evidence: "x" }]));
    const gate = (c: Record<string, unknown>) => checkRequirements({ LINES_REPLAY_FLAGS: flagsFile({ values, classes: c }) }).find((r) => r.name === "LINES_REPLAY_FLAGS")!;
    expect(gate(classes).ok).toBe(true);
    expect(gate({ ...classes, LINES_PP_CARRY_FORWARD_ENABLED: { class: "needs_tj" } }).detail).toMatch(/unsettled switches: LINES_PP_CARRY_FORWARD_ENABLED \(/);
    expect(gate({ ...classes, LINES_PP_CARRY_FORWARD_ENABLED: { class: "needs_tj", tj_confirmed: true } }).ok).toBe(true);
    expect(gate({ ...classes, TWEET_CLAIMS_MODE: { class: "probably" } }).detail).toMatch(/unsettled switches: TWEET_CLAIMS_MODE \(/);
    expect(unsettledFlags({ values })).toEqual([...ROUTE_FLAG_NAMES]);
    expect(unsettledFlags({ values, classes, postgrest_classes: { db_max_rows: { class: "needs_tj" }, db_schemas: { class: "inert" } } })).toEqual(["postgrest.db_max_rows"]);
    expect(unsettledFlags({ values, classes, postgrest_classes: { db_max_rows: { class: "needs_tj", tj_confirmed: true } } })).toEqual([]);
    const partial = flagsFile({ confirmed: true, values: { TWEET_CLAIMS_MODE: null } });
    expect(checkRequirements({ LINES_REPLAY_FLAGS: partial }).find((r) => r.name === "LINES_REPLAY_FLAGS")!.detail).toMatch(/lacks TWEET_PIPELINE_INTERPRETATION_ENABLED/);
  });

  it("uses Supabase's PostgREST defaults unless the flag file says otherwise", () => {
    expect(postgrestSettings({})).toEqual({ dbSchemas: "public", dbExtraSearchPath: "public, extensions", dbMaxRows: 1000 });
    expect(postgrestSettings({ postgrest: { db_max_rows: null } }).dbMaxRows).toBeNull();
  });

  it("reads the five items from the packet's PICK.json and refuses any other count", () => {
    const dir = path.join(scratch, "b1");
    mkdirSync(path.join(dir, "inputs"), { recursive: true });
    const pick = ITEMS.map((i) => ({ tbl: i.tbl, id: i.id, tweet_id: i.tweetId, src: i.src, team: i.team, report_date: i.reportDate, game_id: i.gameId, received_at: i.receivedAt }));
    writeFileSync(path.join(dir, "inputs", "PICK.json"), JSON.stringify({ chosen_in_send_order: pick }));
    expect(loadBatch1Items(dir)).toEqual(ITEMS);
    writeFileSync(path.join(dir, "inputs", "PICK.json"), JSON.stringify({ chosen_in_send_order: pick.slice(0, 4) }));
    expect(() => loadBatch1Items(dir)).toThrow(/4 items, not 5/);
  });

  it("gives each item the shape the install accepts in the selftest rows", () => {
    const rows = selftestInputs(loadRouteInputs(SYNTHETIC, { allowSynthetic: true }), ITEMS).rows as any;
    for (const item of ITEMS) {
      const events = item.tbl === "lines_ccc_ifttt_events" ? rows.lines_ccc_ifttt_events : rows.line_source_ifttt_events;
      expect(events.filter((e: any) => e.id === item.id && e.tweet_id === item.tweetId && e.processing_status === "failed")).toHaveLength(1);
      expect(rows.tweet_pipeline_jobs.find((j: any) => j.job_key === `ingest:${item.tbl}:${item.id}`)).toMatchObject({ status: "failed", attempts: 8, failure_stage: "projection_storage" });
      expect(rows.tweet_projection_reports.some((r: any) => r.team_id === item.team && r.report_date > item.reportDate)).toBe(true);
      expect(rows.teams.some((t: any) => t.id === item.team)).toBe(true);
    }
    expect(rows.games.some((g: any) => g.id === 2026099902)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/2129\d{15}/);
  });
});

describe("local JWTs", () => {
  it("signs HS256 tokens PostgREST can verify with the same secret", () => {
    const token = signJwt({ role: "service_role" }, "s3cret");
    const [head, body, sig] = token.split(".");
    const expected = createHmac("sha256", "s3cret").update(`${head}.${body}`).digest("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    expect(sig).toBe(expected);
    expect(JSON.parse(Buffer.from(body, "base64").toString())).toEqual({ role: "service_role" });
  });
});

describe("network-denied fetch", () => {
  const inputs = loadRouteInputs(SYNTHETIC, { allowSynthetic: true });

  it("lets only the allowed origin through, answers stubs, and throws on anything else", async () => {
    const { fetch: denied, calls, denied: refused } = createNetworkDeniedFetch("http://127.0.0.1:1", routeStubs(inputs));
    const oembed = await denied("https://publish.twitter.com/oembed?omit_script=true&url=https%3A%2F%2Ftwitter.com%2Fi%2Fweb%2Fstatus%2F1000000000000000001");
    expect(oembed.status).toBe(200);
    expect((await oembed.json()).html).toContain("SYNTHETIC lines text");
    const landing = await denied("https://api-web.nhle.com/v1/gamecenter/2026099901/landing");
    expect((await landing.json()).id).toBe(2026099901);
    const conflict = await denied("https://fhfhockey.com/api/v1/player-forecasts/send-conflict-review", { method: "POST" });
    expect((await conflict.json()).stubbed).toBe(true);
    await expect(denied("https://fyhftlxokyjtpndbkfse.supabase.co/rest/v1/teams")).rejects.toThrow(/network denied/);
    await expect(denied("https://api.nhle.com/stats/rest/en/season")).rejects.toThrow(/network denied/);
    const alias = await denied("https://fhfhockey.com/api/v1/db/send-player-name-alias-review", { method: "POST" });
    expect(alias.status).toBe(200);
    expect((await denied("https://api-web.nhle.com/v1/gamecenter/2026099901/play-by-play")).status).toBe(404);
    expect((await denied("https://www.nhl.com/scores/htmlreports/20262027/PL099901.HTM")).status).toBe(404);
    await expect(denied("https://t.co/abc123")).rejects.toThrow(/network denied/);
    expect(calls.map((c) => `${c.stub}:${c.status}`)).toEqual(["oembed:200", "nhl-landing:200", "conflict-review:200", "alias-review-email:200",
      "nhl-play-by-play:404", "nhl-htmlreport:404"]);
    expect(refused).toHaveLength(3);
  });

  it("serves public NHL files from <route inputs>/nhl/ when present", async () => {
    const dir = path.join(scratch, "nhl-fixtures");
    mkdirSync(path.join(dir, "nhl"), { recursive: true });
    writeFileSync(path.join(dir, "nhl", "2026099901-play-by-play.json"), JSON.stringify({ plays: [{ eventId: 1 }] }));
    writeFileSync(path.join(dir, "nhl", "PL099901.HTM"), "<html>report</html>");
    const { fetch: denied } = createNetworkDeniedFetch("http://127.0.0.1:1", routeStubs(inputs, dir));
    expect((await (await denied("https://api-web.nhle.com/v1/gamecenter/2026099901/play-by-play")).json()).plays).toHaveLength(1);
    expect(await (await denied("https://www.nhl.com/scores/htmlreports/20262027/PL099901.HTM")).text()).toBe("<html>report</html>");
  });
});

describe("rest proxy", () => {
  let upstream: http.Server;
  afterAll(() => upstream?.close());

  it("strips /rest/v1 and forwards to the upstream", async () => {
    upstream = http.createServer((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ path: req.url, auth: req.headers.authorization })); });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const proxy = await startRestProxy((upstream.address() as any).port);
    const response = await fetch(`${proxy.origin}/rest/v1/teams?select=id`, { headers: { authorization: "Bearer x" } });
    expect(await response.json()).toEqual({ path: "/teams?select=id", auth: "Bearer x" });
    expect((await fetch(`${proxy.origin}/auth/v1/user`)).status).toBe(404);
    await proxy.close();
  });
});

/** Saved parts as the connector returns them, from one made-up stream per group, cut into `pieces` bodies each. */
function writeParts(dir: string, opts: { pieces?: number; mutate?: (g: string, k: number, part: any) => void; at?: (g: string, k: number) => string } = {}) {
  mkdirSync(dir, { recursive: true });
  const md5 = (s: string) => createHash("md5").update(s, "utf8").digest("hex");
  for (const g of ["A", "B", "C", "D"]) {
    const doc = { group: g, commit: "40e8ce1d9", t0: "2026-12-09T20:00:00+00:00",
      scope: g === "A" ? { item_teams: [901], handles: ["beat_writer"], atw: { min_at: "2026-12-05T00:00:00+00:00", max_at: "2026-12-07T00:00:00+00:00" } } : g === "C" ? { item_players: [8470001] } : {},
      sets: [{ set: `set${g}`, table: g === "A" ? "lines_ccc_ifttt_events" : "teams", cols: g === "A" ? ["id", "tweet_id", "text", "raw_payload"] : ["id", "name", "abbreviation"],
        rows: g === "A" ? ITEMS.map((i) => [i.id, i.tweetId, `quote " backslash \\ newline \n emoji 🏒`, "__BIG__"]) : [[900 + g.charCodeAt(0), `Team ${g}`, `T${g}X`]] }] };
    // raw_payload carries 2^62 as a JSON number, which JS cannot hold exactly.
    const stream = JSON.stringify(doc).replaceAll('"__BIG__"', '{"n":4611686018427387904}');
    const n = opts.pieces ?? 3, size = Math.ceil(stream.length / n);
    const bodies = Array.from({ length: n }, (_, k) => stream.slice(k * size, (k + 1) * size));
    const common = { group: g, of: n, commit: "40e8ce1d9", t0: doc.t0, ro: "on", stream_chars: [...stream].length, stream_md5: md5(stream) };
    const write = (k: number, part: any) => { opts.mutate?.(g, k, part); writeFileSync(path.join(dir, `READ-ROUTE-INPUTS.${g}.part-${String(k).padStart(2, "0")}.json`), JSON.stringify([{ route_read: part }])); };
    write(0, { ...common, part: 0, at: opts.at?.(g, 0) ?? "2026-12-10T15:00:00+00:00", sets: doc.sets.map((s) => ({ set: s.set, rows: s.rows.length })) });
    bodies.forEach((body, i) => write(i + 1, { ...common, part: i + 1, at: opts.at?.(g, i + 1) ?? "2026-12-10T15:01:00+00:00", body, md5: md5(body) }));
  }
  return dir;
}

describe("route read parts (L-36)", () => {
  it("joins the parts, checks every md5, and keeps the stream text for the loader", () => {
    const inputs = loadRouteInputs(writeParts(path.join(scratch, "parts-ok")), { items: ITEMS });
    expect(inputs.frozen_now).toBe("2026-12-09T20:00:00+00:00");
    expect(inputs.streams).toHaveLength(4);
    expect(inputs.rows.lines_ccc_ifttt_events).toHaveLength(5);
    expect(inputs.rows.teams).toHaveLength(3);
    expect(inputs.scope).toMatchObject({ item_teams: [901], item_players: [8470001] });
    // The emoji is one character to Postgres and two UTF-16 units to JS; the count follows Postgres.
    expect(inputs.streams![0].length).toBeGreaterThan([...inputs.streams![0]].length);
    // The number stays exact in the text Postgres parses, though JS rounds it.
    expect(inputs.streams![0]).toContain('{"n":4611686018427387904}');
    const sql = loadRowsSql(inputs);
    expect(sql).toContain('{"n":4611686018427387904}');
    expect(sql).toContain("jsonb_populate_recordset");
  });

  it("refuses a changed copy, a missing part, a part from another stream, and a read spread over hours", () => {
    const refusalOf = (dir: string) => { try { loadRouteInputs(dir, { items: ITEMS }); return ""; } catch (e: any) { return e.message; } };
    expect(refusalOf(writeParts(path.join(scratch, "parts-edit"), { mutate: (g, k, p) => { if (g === "B" && k === 2) p.body = (p.body[0] === "a" ? "b" : "a") + p.body.slice(1); } })))
      .toMatch(/B: part 2 md5\(body\) is not its md5/);
    const missing = writeParts(path.join(scratch, "parts-missing"));
    rmSync(path.join(missing, "READ-ROUTE-INPUTS.C.part-03.json"));
    expect(refusalOf(missing)).toMatch(/C: part 3 of 3 missing/);
    expect(refusalOf(writeParts(path.join(scratch, "parts-moved"), { mutate: (g, k, p) => { if (g === "D" && k === 1) p.stream_md5 = "0".repeat(32); } })))
      .toMatch(/D: part 1 stream_md5 .* differs from part 00's/);
    expect(refusalOf(writeParts(path.join(scratch, "parts-span"), { at: (g) => (g === "D" ? "2026-12-10T19:00:00+00:00" : "2026-12-10T15:00:00+00:00") })))
      .toMatch(/read over 240\.0 min, more than 120/);
    expect(refusalOf(writeParts(path.join(scratch, "parts-ro"), { mutate: (g, k, p) => { if (g === "A" && k === 0) p.ro = "off"; } })))
      .toMatch(/A: part 00 header wrong/);
  });

  it("flags handler reads outside what the read was scoped to", () => {
    const inputs = loadRouteInputs(writeParts(path.join(scratch, "parts-scope")), { items: ITEMS });
    const log: RestRequest[] = [
      { method: "GET", path: "/teams?select=id" },
      { method: "GET", path: "/tweet_player_events?select=availability&player_id=eq.8470001&published_at=lt.2026-12-06T01:00:00Z" },
      { method: "GET", path: "/tweet_player_events?select=availability&player_id=eq.8479999&published_at=lt.2026-12-06T01:00:00Z" },
      { method: "GET", path: "/player_status_history?select=status_state&player_id=eq.8470001&observed_at=lt.2026-12-01T00:00:00Z" },
      { method: "GET", path: "/line_source_snapshots?select=x&observed_at=lt.2026-12-06T01:00:00Z&or=(quoted_author_handle.ilike.beat_writer,quoted_author_handle.ilike.stranger)" },
      { method: "GET", path: "/line_claim_revisions?select=payload&team_id=in.(901,955)" },
      { method: "GET", path: "/expected_goals?select=*" },
      { method: "POST", path: "/tweet_player_events" },
      { method: "POST", path: "/rpc/claim_tweet_pipeline_job" },
    ];
    const flags = scopeFlags(log, inputs);
    expect(flags).toHaveLength(5);
    expect(flags.join("\n")).toMatch(/player 8479999 is not one of the items' players/);
    expect(flags.join("\n")).toMatch(/status_history.*post time outside the read's window/);
    expect(flags.join("\n")).toMatch(/author stranger is not in the read/);
    expect(flags.join("\n")).toMatch(/team 955 is not an item team/);
    expect(flags.join("\n")).toMatch(/reads expected_goals, which the read did not load/);
    expect(scopeFlags(log, { ...inputs, scope: undefined })).toEqual([]);
  });

  it("turns synthetic rows into one row set per table and key set, so absent keys keep their defaults", () => {
    const doc = JSON.parse(streamFromRows({ teams: [{ id: 1, name: "A", abbreviation: "AAA" }, { id: 2, name: "B", abbreviation: "BBB", created_at: "2026-01-01T00:00:00Z" }] } as any));
    expect(doc.sets.map((s: any) => [s.table, s.cols])).toEqual([["teams", ["abbreviation", "id", "name"]], ["teams", ["abbreviation", "created_at", "id", "name"]]]);
  });
});

/** L-38 parts: one stream per tier, part 00 sizing every tier, parts 01..N of the tier that was fetched. */
function writeTierParts(dir: string, opts: { tier?: number; pieces?: number; mutate?: (k: number, part: any) => void; dollar?: number } = {}) {
  mkdirSync(dir, { recursive: true });
  const md5 = (s: string) => createHash("md5").update(s, "utf8").digest("hex");
  const tier = opts.tier ?? 2;
  const docFor = (t: number) => JSON.stringify({ group: "R", tier: t, commit: "40e8ce1d9", t0: "2026-12-11T14:00:00+00:00",
    scope: { item_teams: [901], named_players: [8470001], carry_players: [8470002], near: [{ team: 901, game: 2026099950, date: "2026-12-11" }] },
    sets: [{ set: "ev_ccc", table: "lines_ccc_ifttt_events", cols: ["id", "tweet_id", "text"], rows: ITEMS.map((i) => [i.id, i.tweetId, "emoji 🏒"]) },
      { set: "players", table: "players", cols: ["id", "fullName"], rows: [[8470001, "A B"]] },
      { set: "_dict", table: "_dict", cols: ["k", "v"], rows: t > 1 ? [["a".repeat(32), { kind: "pp" }]] : [] },
      { set: "claims", table: "line_claim_revisions", cols: ["claim_id", "payload"], enc: "payload", rows: t > 1 ? [["c1", { $d: "a".repeat(32) }, "f".repeat(32)]] : [] }] });
  const heads = [1, 2, 3].map((t) => {
    const s = docFor(t), n = opts.pieces ?? 3;
    const doc = JSON.parse(s);
    return { tier: t, of: n, stream_chars: [...s].length, stream_md5: md5(s), s,
      sets: doc.sets.map((x: any) => ({ set: x.set, rows: x.rows.length })) };
  });
  const common = { group: "R", commit: "40e8ce1d9", t0: "2026-12-11T14:00:00+00:00", ro: "on" };
  const write = (k: number, part: any) => { opts.mutate?.(k, part); writeFileSync(path.join(dir, `READ-ROUTE-INPUTS.R.part-${String(k).padStart(2, "0")}.json`), JSON.stringify([{ route_read: part }])); };
  write(0, { ...common, part: 0, at: "2026-12-11T14:05:00+00:00", dollar_d_rows: opts.dollar ?? 0, tiers: heads.map(({ s, ...h }) => h) });
  const h = heads[tier - 1]!, size = Math.ceil(h.s.length / h.of);
  for (let k = 1; k <= h.of; k++) {
    const body = h.s.slice((k - 1) * size, k * size);
    write(k, { ...common, part: k, tier, of: h.of, stream_chars: h.stream_chars, stream_md5: h.stream_md5, at: "2026-12-11T14:06:00+00:00", body, md5: md5(body) });
  }
  return dir;
}

describe("route read parts (L-38 tiers)", () => {
  it("joins one tier's parts against part 00's head for that tier and loads the dictionary separately", () => {
    const inputs = loadRouteInputs(writeTierParts(path.join(scratch, "tier-ok")), { items: ITEMS });
    expect(inputs.tier).toBe(2);
    expect(inputs.frozen_now).toBe("2026-12-11T14:00:00+00:00");
    expect(inputs.streams).toHaveLength(1);
    expect(inputs.rows.lines_ccc_ifttt_events).toHaveLength(5);
    expect(inputs.rows.line_claim_revisions).toHaveLength(1);
    expect(inputs.rows._dict).toBeUndefined();
    expect(inputs.part_rows).toMatchObject({ _dict: 1, claims: 1 });
    const sql = loadRowsSql(inputs);
    expect(sql).toContain("create function pg_temp.route_undict(j jsonb)");
    expect(sql).toContain("where e.value->>'table' <> '_dict'");
    expect(sql).toMatch(/do not rebuild to their stored md5/);
  });

  it("refuses a part of another tier, a part beyond the tier, a changed copy, and payloads already holding \"$d\"", () => {
    const refusalOf = (dir: string) => { try { loadRouteInputs(dir, { items: ITEMS }); return ""; } catch (e: any) { return e.message; } };
    expect(refusalOf(writeTierParts(path.join(scratch, "tier-mixed"), { mutate: (k, p) => { if (k === 2) p.tier = 3; } })))
      .toMatch(/R: part 2 tier 3 differs from part 00's tier 2/);
    const extra = writeTierParts(path.join(scratch, "tier-extra"), { tier: 1 });
    writeFileSync(path.join(extra, "READ-ROUTE-INPUTS.R.part-04.json"), "[]");
    expect(refusalOf(extra)).toMatch(/R: a part beyond tier 1's 3 is present/);
    expect(refusalOf(writeTierParts(path.join(scratch, "tier-edit"), { mutate: (k, p) => { if (k === 1) p.body = "x" + p.body.slice(1); } })))
      .toMatch(/R: part 1 md5\(body\) is not its md5/);
    expect(refusalOf(writeTierParts(path.join(scratch, "tier-dollar"), { dollar: 2 }))).toMatch(/2 stored payloads already contain a "\$d" key/);
    expect(refusalOf(writeTierParts(path.join(scratch, "tier-none"), { mutate: (k, p) => { if (k === 0) p.tiers = []; } })))
      .toMatch(/R: part 01 names tier 2, which part 00 does not size/);
  });

  it("flags a handler read of a column the L-38 read did not load, including through \"*\" and embedded resources", () => {
    expect(selectColumns("rosters", "*,players!inner(fullName,lastName,position)")).toEqual([
      { table: "rosters", column: "*" }, { table: "players", column: "fullName" }, { table: "players", column: "lastName" }, { table: "players", column: "position" }]);
    expect(selectColumns("line_source_snapshots", "team_abbreviation,provenance:metadata->sourceProvenance,home:teams!games_homeTeamId_fkey(abbreviation),team_season!inner()"))
      .toEqual([{ table: "line_source_snapshots", column: "team_abbreviation" }, { table: "line_source_snapshots", column: "metadata" }, { table: "teams", column: "abbreviation" }]);
    const inputs = { set_cols: { players: [{ set: "players", cols: ["id", "fullName", "lastName"], star: false }],
      rosters: [{ set: "rosters", cols: ["playerId"], star: true }], line_source_snapshots: [{ set: "snap_ls", cols: ["x"], star: true }, { set: "prior_beat", cols: ["capture_key"], star: false }] } } as any;
    const flags = columnFlags([
      { method: "GET", path: "/rosters?select=*,players!inner(fullName,lastName,position)&seasonId=eq.20262027" },
      { method: "GET", path: "/line_source_snapshots?select=*" },
      { method: "GET", path: "/players?select=id,fullName" },
      { method: "GET", path: "/rosters?select=*&seasonId=eq.20262027" },
    ], { set_cols: { ...inputs.set_cols, rosters: [{ set: "rosters", cols: ["playerId", "seasonId"], star: true, rows: [{ playerId: 1, seasonId: 20262027 }] },
      { set: "rosters_hist", cols: ["playerId", "seasonId"], star: false, rows: [{ playerId: 1, seasonId: 20252026 }] }] } } as any);
    expect(flags).toHaveLength(2);
    expect(flags[0]).toMatch(/reads players\.position, which set players did not load/);
    expect(flags[1]).toMatch(/reads line_source_snapshots\.\*, which set prior_beat did not load/);
  });

  it("scopes the L-38 read's players: named players for history, carry players' other seasons only in tier 3", () => {
    const log: RestRequest[] = [
      { method: "GET", path: "/tweet_player_events?select=availability&player_id=eq.8470001&published_at=lt.2026-12-06T01:00:00Z" },
      { method: "GET", path: "/rosters?select=playerId,teamId,seasonId,created_at,ended_at&playerId=in.(8470001,8479999)" },
      { method: "GET", path: "/rosters?select=playerId,teamId,created_at,ended_at&playerId=in.(8470002)" },
      { method: "GET", path: "/line_game_state_observations?select=payload&game_id=eq.2026099950" },
      { method: "GET", path: "/players?select=id,fullName,lastName,position&id=in.(8470001,8470003)" },
    ];
    const at = (tier: number) => {
      const inputs = loadRouteInputs(writeTierParts(path.join(scratch, `tier-scope-${tier}`), { tier }), { items: ITEMS });
      return scopeFlags(log, { ...inputs, scope: { ...inputs.scope, atw: { min_at: "2026-12-05T00:00:00Z", max_at: "2026-12-07T00:00:00Z" } } });
    };
    const dir = (f: string[]) => f.filter((x) => /not in the read's directory/.test(x));
    expect(dir(at(3)).map((x) => x.match(/player (\d+)/)?.[1])).toEqual(["8479999", "8470002", "8470003"]);
    expect(at(3).filter((x) => !dir([x]).length)).toEqual([]);
    expect(at(2).filter((x) => !dir([x]).length)).toEqual([expect.stringMatching(/player 8470002's other seasons are not in the read/)]);
  });
});

describe("loader and request shaping", () => {
  it("loads only present columns, in foreign-key order, and reports per table", () => {
    const sql = loadRowsSql(loadRouteInputs(SYNTHETIC, { allowSynthetic: true }));
    expect(sql).toMatch(/^begin;\nset local session_replication_role = replica;/);
    expect(sql.indexOf("'seasons'")).toBeLessThan(sql.indexOf("'games'"));
    expect(sql.indexOf("'games'")).toBeLessThan(sql.indexOf("'lines_ccc_ifttt_events'"));
    expect(sql).toContain("overriding system value");
    expect(sql).toMatch(/load_report from _route_load_report;\ncommit;$/);
  });

  it("turns the tick's logged request into the replay request the handler receives", () => {
    const { route, req } = replayRequest(
      "https://fhfhockey.com/api/v1/db/update-lines-ccc?limit=1&reprocess=true&tweetId=1000000000000000101&sourceKey=cccmiddleton&sourceGroup=ccc&date=2026-12-06",
      { Authorization: "Bearer local", "Content-Type": "application/json" });
    expect(route).toBe("update-lines-ccc");
    expect(req.query).toEqual({ limit: "1", reprocess: "true", tweetId: "1000000000000000101", sourceKey: "cccmiddleton", sourceGroup: "ccc", date: "2026-12-06" });
    expect(req.headers.authorization).toBe("Bearer local");
    expect(diffCounts({ tweet_projection_reports: 2 }, { tweet_projection_reports: 3 }).tweet_projection_reports).toBe(1);
  });
});

describe("item reach (L-43)", () => {
  // A stand-in for the deployed reconcilers: the entry lists the game's own entry claims; PP unit 1 carries the newest
  // in-game PP claim from any earlier game, unit 2 is always empty.
  const mod = {
    reconcileEntry: ({ game, claims }: any) => ({ id: "e", revision: 2, status: "expected", units: claims.filter((c: any) => c.kind === "entry" && c.gameId === game.id).map((c: any) => c.id) }),
    reconcilePP: ({ game, claims }: any) => {
      const carried = claims.filter((c: any) => c.kind === "pp" && c.phase === "in_game" && c.gameId !== game.id).sort((a: any, b: any) => b.at - a.at)[0];
      return [{ id: "p1", decidedAt: "now", reason: carried ? "Carried" : "None", selection: carried ? { unit: { players: carried.players.map((playerId: number) => ({ playerId })) } } : null },
        { id: "p2", reason: "None", selection: null }];
    },
  };
  const games = [{ id: 5, date: "2026-11-30", homeTeamId: 1, awayTeamId: 2 }, { id: 10, date: "2026-12-09", homeTeamId: 1, awayTeamId: 3 }];
  const old = { id: "old", teamId: 1, gameId: 4, kind: "pp", phase: "in_game", at: 1, players: [1, 2, 3, 4, 5] };
  const lines = { id: "lines", teamId: 1, gameId: 5, kind: "entry", phase: "pregame", at: 2 };
  const pp = { id: "pp", teamId: 1, gameId: 5, kind: "pp", phase: "in_game", at: 3, players: [6, 7, 8, 9, 10] };
  const run = (claims: any[], targets = [{ teamId: 1, gameId: 10 }]) => itemReach({ mod, claims, itemClaimIds: new Set(["lines", "pp"]), games, targets,
    previous: { entry: new Map(), pp: new Map() }, now: "2026-12-09T13:05:00Z", carryForward: true });

  it("is empty when the items' claims change nothing in the reconciled game (lines bound to their own game)", () => {
    expect(run([old, lines])).toEqual([]);
  });

  it("names the game, table and unit an item claim reaches, with both outcomes", () => {
    expect(run([old, lines, pp])).toEqual([{ teamId: 1, gameId: 10, table: "line_pp_decisions", unit: 1,
      with: { reason: "Carried", status: null, endReason: null, players: [6, 7, 8, 9, 10], units: null },
      without: { reason: "Carried", status: null, endReason: null, players: [1, 2, 3, 4, 5], units: null } }]);
  });

  it("flags a reconciled game it cannot load instead of passing it", () => {
    expect(run([old], [{ teamId: 1, gameId: 99 }])).toEqual([{ teamId: 1, gameId: 99, table: "games", unit: null, why: "the reconciled game is not loaded" }]);
  });
});
