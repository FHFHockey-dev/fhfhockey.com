// @vitest-environment node
// The tick's time limits with a made-up clock and store: when it may ask for players, and that it stops once time is up.
import { describe, expect, it, vi } from "vitest";
import type { ClaimedUnit, QueueCounts } from "./contract";
import type { CatchupStore } from "./store";
import { runCatchupTick } from "./tick";

// The made-up players read nothing, and the real recorder refuses a recompute without reads. It has its own tests.
vi.mock("./inputRecorder", () => ({
  recordInputs: async (_options: unknown, work: () => Promise<unknown>) => ({ value: await work(), recording: {} }),
  packRecording: () => ({ inputs: {}, shared: [] }),
}));

const counts: QueueCounts = { mode: "write", by_state: {}, unresolved: 1, runnable: 1, unconsumed_changes: 0, runnable_exhausted: false, caught_up: false,
  progressed_today: false, held_yesterday: false, killed_ticks: 0, coverage: { status: "complete", reasons: [] } };
const unit = (id: number): ClaimedUnit => ({ unitId: id, playerId: 8470000 + id, token: 1, start: "2026-12-01", reasons: [] });

/** Consume number i ends at consumeEnds[i]; every one but the last says there is more. Each claim hands out the same players. */
async function run(consumeEnds: number[], options: { advanceAfterCommit?: number; release?: CatchupStore["release"]; finished?: () => void; lastTick?: boolean; players?: number; hardStopAt?: number; computeMs?: number; commit?: CatchupStore["commit"] } = {}) {
  let clock = 0, consumes = 0, prunes = 0;
  const claims: { at: number; limit: number; lease: number }[] = [], computed: number[] = [], released: number[] = [];
  const store: CatchupStore = {
    begin: async () => ({ started: true, reason: null, day: "2026-12-24", highWater: "0", killedFound: 0, counts }),
    consume: async () => {
      clock = Math.max(clock, consumeEnds[Math.min(consumes, consumeEnds.length - 1)]);
      consumes += 1;
      return { consumed: 0, enqueued: 0, more: consumes < consumeEnds.length } as Awaited<ReturnType<CatchupStore["consume"]>>;
    },
    claim: async (limit, lease) => {
      claims.push({ at: clock, limit, lease });
      if (claims.length > 5) throw new Error("claimed again and again");
      if (!options.players) return { held: "gate:test", units: [] };
      return { held: null, cutoff: "2026-12-20", taken: options.players, units: Array.from({ length: options.players }, (_, index) => unit(index + 1)) };
    },
    keepShared: async () => true, retainShared: async () => true,
    commit: options.commit ? async args => { const saved = await options.commit!(args); clock += options.advanceAfterCommit ?? 0; return saved; } : (async () => ({ outcome: "committed", written: 1, noop: 0, deleted: 0, state: "done" })),
    release: options.release ?? (async (unitId) => { released.push(unitId); return true; }),
    fail: async (_unit, _token, error) => { throw new Error(`counted as an error: ${error}`); },
    checkOutputs: async () => ({ otherWriter: 0, unverified: 0 }), sweep: async () => ({ phase: "done" }) as Awaited<ReturnType<CatchupStore["sweep"]>>,
    prune: async () => { prunes += 1; return 0; }, status: async () => counts,
    finish: async ({ outcome, stopReason }) => { options.finished?.(); return { ...counts, recorded: { outcome, stopReason } }; },
  };
  const result = await runCatchupTick({ lastTick: options.lastTick, runId: "run", mode: "write", season: 20262027, gitSha: "a", closureSha256: "b", hardStopAt: options.hardStopAt ?? 600_000, store, now: () => clock,
    compute: async ({ playerId }) => { computed.push(playerId); clock += options.computeMs ?? 0; return { metrics: [], support: [] }; } });
  return { result, claims, computed, released, prunes };
}

describe("when the tick may ask for players", () => {
  it.each([[179_999, 1], [180_000, 0], [180_001, 0], [185_000, 0], [236_000, 0]])("a consume that ends at %i ms leads to %i claims", async (end, expected) => {
    for (const ends of [[end], [179_000, end]]) {
      const { result, claims } = await run(ends);
      expect(claims).toHaveLength(expected);
      if (!expected) expect(result).toMatchObject({ outcome: "continued", error: null, telemetry: { stopReason: "budget", unitsClaimed: 0 } });
    }
  });

  it("claims nothing when the hard stop passes during a consume", async () => {
    const { result, claims } = await run([125_000], { hardStopAt: 120_000, players: 8 });
    expect(claims).toEqual([]);
    expect(result).toMatchObject({ outcome: "continued", telemetry: { stopReason: "hard_stop" } });
  });
});

describe("once time is up, the tick hands its players back and ends", () => {
  it("when the database's clock says so and the worker's clock is slow: one round, no second claim", async () => {
    const { result, claims, computed, released, prunes } = await run([0], { players: 8, commit: async () => { throw new Error("commit: ROLLING_CATCHUP_HARD_STOP"); } });
    expect(claims).toHaveLength(1);
    expect(computed.length).toBeLessThanOrEqual(4); // those already under way, never the four still waiting
    expect(released.sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(result).toMatchObject({ outcome: "continued", error: null, telemetry: { stopReason: "hard_stop", unitErrors: 0, playersProcessed: 0, playersAbandoned: 8 } });
    expect(prunes).toBe(0); // no housekeeping after the limit either
  });

  it("also when the database refuses the save at its opening check", async () => {
    // The database has already handed back a player it refuses this way; the tick hands back those it never started.
    const { claims, computed, released, prunes } = await run([0], { players: 8, commit: async () => ({ outcome: "gate_held", reason: "hard_stop" }) });
    expect(claims).toHaveLength(1);
    expect(computed.length).toBeLessThanOrEqual(4);
    expect([...computed.map((player) => player - 8470000), ...released].sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(prunes).toBe(0);
  });

  it("but another gate does not stop the players already claimed", async () => {
    const { computed, prunes } = await run([0], { players: 8, commit: async () => ({ outcome: "gate_held", reason: "gate:rankings" }) });
    expect(computed).toHaveLength(8);
    expect(prunes).toBe(1);
  });

  it("when its own deadline passes during the work", async () => {
    const { result, claims, released } = await run([170_000], { players: 2, computeMs: 60_000 });
    expect(claims).toHaveLength(1);
    expect(released.sort()).toEqual([1, 2]);
    expect(result).toMatchObject({ outcome: "continued", telemetry: { stopReason: "budget", unitErrors: 0 } });
  });

  it("but goes on claiming while there is time", async () => {
    const { claims } = await run([0], { players: 1, computeMs: 50_000 });
    expect(claims.map((claim) => claim.at)).toEqual([0, 50_000, 100_000, 150_000]);
  });
});

it.each([true, false])("stops at opening and closing without a second release, last tick %s", async lastTick => {
  for (const opening of [true, false]) {
    const { result, released } = await run([0], { players: 1, lastTick, commit: async () => {
      if (opening) return { outcome: "gate_held", reason: "hard_stop" };
      throw Error("ROLLING_CATCHUP_HARD_STOP");
    } });
    expect(result).toMatchObject({ outcome: "continued", telemetry: { stopReason: "hard_stop" } });
    expect(released.length).toBe(opening ? 0 : 1);
  }
});

it("drains already-started workers but does not dequeue after a release error", async () => {
  const order: string[] = [];
  const { result, claims } = await run([0], { players: 8, finished: () => order.push("finish"),
    commit: async () => { throw Error("ROLLING_CATCHUP_HARD_STOP"); },
    release: async id => {
      if (id === 1) throw Error("release failed");
      await new Promise(resolve => setTimeout(resolve, 15));
      order.push(String(id));
      return true;
    } });
  expect(order).toEqual(["2", "3", "4", "finish"]);
  expect(claims).toHaveLength(1);
  expect(result).toMatchObject({outcome: "failure", error: "release failed"});
});

it("identifies lost release ownership separately", async () => {
  const {result} = await run([0], {players: 1, release: async () => false, commit: async () => { throw Error("ROLLING_CATCHUP_HARD_STOP"); }});
  expect(result.telemetry).toMatchObject({releaseOwnershipLost: 1});
});

it("sends the 15-second admission margin and records a late acknowledgement", async () => {
  let sent = 0;
  const { result } = await run([0], { players: 1, hardStopAt: 60_000, advanceAfterCommit: 61_000,
    commit: async args => {
      sent = args.notAfterMs;
      return { outcome: "committed", state: "done", written: 1, noop: 0, deleted: 0 };
    } });
  expect(sent).toBe(45_000);
  expect(result).toMatchObject({outcome:"failure", telemetry:{lateSaveAcks:1, stopReason:"late_save_ack:1"}});
});

it("flags a possibly late save even if the worker clock is slow", async () => {
  let elapsed = 0;
  const monotonic = vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  try {
    const { result } = await run([0], { players: 1, hardStopAt: 60_000, commit: async () => {
      elapsed += 17_000;
      return { outcome: "committed", state: "done", written: 1, noop: 0, deleted: 0, databaseStartedMs: 44_000 };
    } });
    expect(result.telemetry.lateSaveAcks).toBe(1);
  } finally { monotonic.mockRestore(); }
});
