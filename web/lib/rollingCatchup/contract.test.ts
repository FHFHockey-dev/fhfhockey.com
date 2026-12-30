// @vitest-environment node
import { createCatchupStore } from "./store";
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
