// @vitest-environment node
// Unit tests for the Lines BATCH-1 route harness itself: no database, no PostgREST, no network.
import { createHmac } from "node:crypto";
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  PINNED_POSTGREST_SHA256, ROUTE_FLAG_NAMES, ROUTE_INPUTS_FILE, checkRequirements, createNetworkDeniedFetch, diffCounts, loadBatch1Items,
  loadRouteInputs, loadRowsSql, postgrestSettings, refusal, replayRequest, routeStubs, selftestInputs, signJwt, startRestProxy,
  type Batch1Item,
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

  it("refuses unconfirmed flags for a real run but accepts them for the selftest", () => {
    const f = flagsFile({ status: "inferred", values });
    expect(checkRequirements({ LINES_REPLAY_FLAGS: f }).find((r) => r.name === "LINES_REPLAY_FLAGS")!.detail).toMatch(/not confirmed/);
    expect(checkRequirements({ LINES_REPLAY_FLAGS: f }, { allowSynthetic: true }).find((r) => r.name === "LINES_REPLAY_FLAGS")!.ok).toBe(true);
    expect(checkRequirements({ LINES_REPLAY_FLAGS: flagsFile({ confirmed: true, values }) }).find((r) => r.name === "LINES_REPLAY_FLAGS")!.ok).toBe(true);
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
