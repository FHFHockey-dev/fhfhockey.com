// @vitest-environment node
import { PostgrestClient } from "@supabase/postgrest-js";
import type { QueueCounts } from "./contract";
import { runCatchupTick } from "./tick";
import { createCatchupStore, type CatchupStore } from "./store";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getRollingForgeStagesForMode } from "lib/rollingForgePipeline";
import { chunkByDate } from "./compute";
import { packRecording, recordInputs, replayInputs, unpackRecording } from "./inputRecorder";
import { MIGRATIONS, INPUT_TABLES } from "./__fixtures__/localDatabase";
import { BLOCKING_STAGES } from "./__fixtures__/world";

const queue = readFileSync(join(MIGRATIONS, "20261222110000_rolling_catchup_queue.sql"), "utf8");

describe("the catch-up contract", () => {
  it("waits for exactly the daily pipeline's blocking stages", () => {
    const blocking = getRollingForgeStagesForMode("daily_incremental").filter((stage) => stage.blocking).map((stage) => stage.id);
    const inSql = [.../blocking text\[\] := array\[([\s\S]*?)\]/.exec(queue)![1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
    expect(inSql).toEqual(blocking);
    expect(BLOCKING_STAGES).toEqual(blocking);
  });

  it("never names an NST endpoint, a FORGE output table, or the weekly job's route", () => {
    for (const file of ["compute.ts", "contract.ts", "inputRecorder.ts", "store.ts", "tick.ts"]) {
      expect(readFileSync(join(__dirname, file), "utf8"), file).not.toMatch(/naturalstattrick|forge_(runs|player|team|goalie|served)|from\(["']/i);
    }
    expect(queue).not.toMatch(/(insert into|update|delete from) public\.(?!rolling_player_)/);
    expect(INPUT_TABLES).toHaveLength(21);
  });

  it("splits a unit on whole dates and runs the last commit to the cutoff", () => {
    const rows = (dates: string[]) => dates.flatMap((date) => ["all", "pp"].map((strength) => ({ game_date: date, strength_state: strength })));
    const all = rows(["2026-10-01", "2026-10-03", "2026-10-05"]);
    const chunks = chunkByDate({ metrics: all, support: all }, "2026-10-09", 4);
    expect(chunks.map((chunk) => [chunk.through, chunk.metrics.length])).toEqual([["2026-10-03", 4], ["2026-10-09", 2]]);
    expect(chunkByDate({ metrics: [], support: [] }, "2026-10-09", 4)).toEqual([{ metrics: [], support: [], through: "2026-10-09" }]);
  });

  it("splits history from the current season without changing a byte, and history does not move from night to night", () => {
    const rows = (dates: string[]) => `[${dates.map((date) => `{"date_scraped" : "${date}","hits":1}`).join(", \n ")}]`;
    const night = (dates: string[], end: string) => ({ shared: [["/rest/v1/games?select=id", "[]"]] as [string, string][], own: [
      ["/rest/v1/lineCombinations?gameId=in.%282025020001%2C2025020002%29", '[{"gameId":2025020001}]'],
      ["/rest/v1/lineCombinations?gameId=in.%282025020003%2C2026020001%29", '[{"gameId":2025020003}]'],
      [`/rest/v1/nst_gamelog_as_counts?date_scraped=lte.${end}`, rows(dates)]] as [string, string][] });
    const first = night(["2025-11-01", "2025-11-03", "2026-10-07"], "2026-10-07");
    const second = night(["2025-11-01", "2025-11-03", "2026-10-07", "2026-10-09"], "2026-10-09");
    const packed = [first, second].map((recording) => packRecording(recording, "2026-09-01"));
    expect(packed[0].inputs.shared).toEqual(packed[1].inputs.shared);
    expect(packed[0].inputs.sha256).not.toBe(packed[1].inputs.sha256);
    const buffer = (part: { sha256: string; body: string }) => ({ sha256: part.sha256, body: Buffer.from(part.body, "base64") });
    for (const [index, recording] of [first, second].entries()) expect(unpackRecording(buffer(packed[index].inputs), packed[index].shared.map(buffer))).toEqual(recording);
    // A corrected earlier season is new history.
    expect(packRecording(night(["2025-11-01", "2025-11-04", "2026-10-07"], "2026-10-07"), "2026-09-01").inputs.shared[1]).not.toBe(packed[0].inputs.shared[1]);
  });

  it("records only inside its own scope, refuses writes there, and replays without a network", async () => {
    const sent: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string) => { sent.push(String(input)); return new Response(`"${sent.length}"`, { status: 200 }); }) as typeof fetch;
    const installed = Symbol.for("fhfh.rollingCatchup.inputRecorder");
    delete (globalThis as any)[installed];
    try {
      const shared = new Map();
      const signal = new AbortController().signal;
      const work = async () => [await (await fetch("http://db/rest/v1/games?select=id")).json(), await (await fetch("http://db/rest/v1/players?id=eq.1")).json()];
      const first = await recordInputs({ shared, signal }, work);
      const second = await recordInputs({ shared, signal }, work);
      expect(sent.filter((url) => url.includes("games"))).toHaveLength(1);
      expect([first.value[0], second.value[0]]).toEqual(["1", "1"]);
      await expect(recordInputs({ shared, signal }, () => fetch("http://db/rest/v1/games", { method: "POST" }))).rejects.toThrow(/tried to send POST/);
      const { inputs, shared: parts } = packRecording(first.recording, "2026-09-01");
      const buffer = (part: { sha256: string; body: string }) => ({ sha256: part.sha256, body: Buffer.from(part.body, "base64") });
      expect(inputs.recorder).toBe("rolling-catchup-input-recorder-v2");
      const back = unpackRecording(buffer(inputs), parts.map(buffer));
      expect(back).toEqual(first.recording);
      expect(() => packRecording({ own: [], shared: first.recording.shared }, "2026-09-01")).toThrow(/not recorded/);
      const count = sent.length;
      expect(await replayInputs(back, work)).toEqual(first.value);
      await expect(replayInputs(back, () => fetch("http://db/rest/v1/players?id=eq.2"))).rejects.toThrow(/Not in the retained inputs/);
      expect(sent).toHaveLength(count);
      await fetch("http://db/elsewhere", { method: "POST" }); // outside a scope the wrapper is transparent
      expect(sent).toHaveLength(count + 1);
    } finally { globalThis.fetch = original; delete (globalThis as any)[installed]; }
  });
});

it.each([["[2,1]", "reordered"], ["[1,3]", "changed"], ["[1,2]", "same"]])("repeated read %s is %s", async (second, kind) => {
  const original = global.fetch;
  try {
    const answers = ["[1,2]", second];
    global.fetch = async () => new Response(answers.shift());
    const task = recordInputs({ signal: new AbortController().signal, shared: new Map() }, async () => {
      for (let i = 0; i < 2; i++) await fetch("http://127.0.0.1:1/fixture").catch(() => undefined);
    });
    if (kind === "same") expect((await task).recording.own).toEqual([["/fixture", second]]);
    else await expect(task).rejects.toThrow("repeat_input_" + kind);
  } finally { global.fetch = original; }
});

describe("catch-up RPC answers", () => {
  const answer = (data: unknown) => createCatchupStore({ rpc: async () => ({ data, error: null }) }, "test", 20002001);
  const zero = { consumed: 0, net_zero: 0, enqueued: 0, absorbed: 0, more: false };
  it.each(["consumed", "net_zero", "enqueued", "absorbed"])("requires a nonnegative integer for %s", async key => {
    await expect(answer(zero).consume(1)).resolves.toEqual(zero);
    for (const bad of [undefined, null, -1, 1.2, "0"]) await expect(answer({ ...zero, [key]: bad }).consume(1)).rejects.toThrow("unexpected answer");
  });
  it("distinguishes held, filtered and malformed claims", async () => {
    const held = { held: "gate", units: [] };
    const unit = { unitId: 1, token: 1, playerId: 2, start: "2000-01-01", reasons: ["seed"] };
    const normal = { held: null, cutoff: "2000-01-02", taken: 2, units: [unit] };
    for (const ok of [held, normal]) await expect(answer(ok).claim(2, 60)).resolves.toEqual(ok);
    for (const bad of [{ units: [] }, { ...normal, taken: 0 }, { ...normal, units: [null] }, { ...normal, units: [unit, unit] },
      { ...held, units: [unit] }, { ...normal, units: [{ ...unit, token: -1 }] }]) await expect(answer(bad).claim(2, 60)).rejects.toThrow("unexpected answer");
  });
});

it("rejects omitted state counters rather than treating missing data as zero", async () => {
  const data = { by_state: {}, unresolved: 0, runnable: 0, unconsumed_changes: 0, killed_ticks: 0,
    coverage: {status: "complete", reasons: []}, caught_up: true, held_yesterday: false };
  const store = createCatchupStore({rpc: async () => ({data, error: null})}, "test", 20002001);
  await expect(store.status()).rejects.toThrow("unexpected answer");
});

it.each([
  [200, 206, "[2,3]", "input_non_200_success"],
  [206, 200, "[2,3]", "input_non_200_success"],
  [206, 206, "[2,3]", "input_non_200_success"],
  [200, 200, "[2,3]", "repeat_input_changed"],
  [200, 200, "[2,1]", "repeat_input_reordered"],
  [200, 200, "[1,2]", "equal"],
] as const)("paginated %i then %i returning %s: %s", async (first, second, answer, reason) => {
  const original = global.fetch;
  const errors: string[] = [];
  const events: string[] = [];
  const counts: QueueCounts = { mode: "write", by_state: {}, unresolved: 1, runnable: 1, unconsumed_changes: 0, runnable_exhausted: false,
    caught_up: false, progressed_today: false, held_yesterday: false, killed_ticks: 0, coverage: { status: "complete", reasons: [] } };
  let page = 0, remaining = reason === "equal" ? 1 : 2;
  const store: CatchupStore = {
    begin: async () => ({ started: true, reason: null, day: "2026-12-01", highWater: "1", killedFound: 0, counts }),
    consume: async () => { events.push("consume"); return { consumed: 0, net_zero: 0, enqueued: 0, absorbed: 0, more: false }; },
    claim: async () => remaining-- > 0 ? { held: null, cutoff: "2026-12-01", taken: 1,
      units: [{ unitId: 1, playerId: 1, token: 1, start: "2026-12-01", reasons: [] }] } : { held: "gate:test", units: [] },
    keepShared: async () => { events.push("retain"); return true; }, retainShared: async () => true,
    commit: async ({ inputs }) => { events.push("commit", inputs.recorder); return { outcome: "committed", written: 0, deleted: 0, noop: 0, state: "done" }; },
    fail: async (_, __, error) => errors.push(error) === 3 ? "failed" : "pending",
    release: async () => true, prune: async () => 0, status: async () => counts,
    checkOutputs: async () => ({ otherWriter: 0, unverified: 0 }), sweep: async () => { throw Error("unexpected sweep"); },
    finish: async ({ outcome, stopReason }) => ({ ...counts, recorded: { outcome, stopReason } }),
  };
  try {
    global.fetch = async input => {
      if (!String(input).includes("/page?")) return new Response("[]");
      return page++ % 2 ? new Response(answer, { status: second }) : new Response("[1,2]", { status: first });
    };
    const tick = () => runCatchupTick({ runId: "test", mode: "write", season: 20262027, gitSha: "a", closureSha256: "b",
      hardStopAt: Date.now() + 600_000, store, compute: async () => {
        events.push("compute");
        const client = new PostgrestClient("http://fixture/rest/v1");
        await client.from("games").select("id");
        await client.from("private").select("id");
        for (let i = 0; i < 2; i++) await client.from("page").select("id").range(0, 1);
        return { metrics: [], support: [] };
      } });
    const today = await tick();
    if (reason === "equal") {
      expect(events).toContain("rolling-catchup-input-recorder-v2");
      expect(errors).toEqual([]);
      expect(today.telemetry.playersProcessed).toBe(1);
      return;
    }
    remaining = 1;
    const tomorrow = await tick();
    expect(events[0]).toBe("consume");
    expect(events).not.toContain("commit");
    expect(events).not.toContain("retain");
    expect(page).toBe(6);
    expect(errors).toEqual(Array(3).fill(reason));
    const counter = reason === "repeat_input_changed" ? "changedReads" : reason === "repeat_input_reordered" ? "reorderedReads" : "non200Reads";
    expect(today.telemetry).toMatchObject({ [counter]: 2, parkedNon200Reads: 0, unitErrors: 2 });
    expect(tomorrow.telemetry).toMatchObject({ [counter]: 1, parkedNon200Reads: Number(counter === "non200Reads"), rowsWritten: 0 });
  } finally { global.fetch = original; }
});

it.each([201, 202, 204, 205, 206, 299])("latches HTTP %i for each shared waiter and permits a fresh retry", async status => {
  const original = global.fetch;
  let calls = 0;
  try {
    global.fetch = async () => ++calls === 1 ? new Response(null, { status }) : new Response("[]");
    const options = { shared: new Map(), signal: new AbortController().signal };
    const read = () => recordInputs(options, () => fetch("http://fixture/rest/v1/games?select=id").catch(() => undefined));
    const results = await Promise.allSettled([read(), read()]);
    expect(results.map(r => r.status === "rejected" && r.reason.message)).toEqual(Array(2).fill("input_non_200_success"));
    expect((await read()).recording.shared).toEqual([["/rest/v1/games?select=id", "[]"]]);
    expect(calls).toBe(2);
  } finally { global.fetch = original; }
});
