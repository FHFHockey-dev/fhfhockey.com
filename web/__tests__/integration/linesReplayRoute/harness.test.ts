// @vitest-environment node
// Unit tests for the Lines BATCH-1 route harness itself: no database, no PostgREST, no network.
import { createHmac } from "node:crypto";
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  BATCH1_ITEMS, PINNED_POSTGREST_SHA256, ROUTE_INPUTS_FILE, checkRequirements, createNetworkDeniedFetch, diffCounts,
  loadRouteInputs, loadRowsSql, refusal, replayRequest, routeStubs, signJwt, startRestProxy,
} from "./harness";

const SYNTHETIC = path.join(__dirname, "fixtures", "synthetic-route-inputs");
const scratch = mkdtempSync(path.join(os.tmpdir(), "lines-route-harness-"));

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
    for (const item of BATCH1_ITEMS) expect(error).toContain(`item ${item.id}`);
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
    expect(calls.map((c) => c.stub)).toEqual(["oembed", "nhl-gamecenter", "conflict-review"]);
    expect(refused).toHaveLength(2);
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
      "https://fhfhockey.com/api/v1/db/update-lines-ccc?limit=1&reprocess=true&tweetId=2129447422820761944&sourceKey=cccmiddleton&sourceGroup=ccc&date=2026-12-06",
      { Authorization: "Bearer local", "Content-Type": "application/json" });
    expect(route).toBe("update-lines-ccc");
    expect(req.query).toEqual({ limit: "1", reprocess: "true", tweetId: "2129447422820761944", sourceKey: "cccmiddleton", sourceGroup: "ccc", date: "2026-12-06" });
    expect(req.headers.authorization).toBe("Bearer local");
    expect(diffCounts({ tweet_projection_reports: 2 }, { tweet_projection_reports: 3 }).tweet_projection_reports).toBe(1);
  });
});
