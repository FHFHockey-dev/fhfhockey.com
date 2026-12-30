// Failure modes, fencing, gates, continuation, shadow, restore and replay, through real ticks. Run once per state of the
// unconfirmed stamp-integrity migration (G3).
import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { chunkByDate, ComputeDeadlineError, computePlayerRows } from "../compute";
import { recordInputs, replayInputs, unpackRecording } from "../inputRecorder";
import { createCatchupStore, type CatchupStore, type RpcClient } from "../store";
import { LAST_SERVED, LATER_DATES, PLAYERS, SEASON } from "./fixtureSeason";
import { hasLocalPostgres } from "./localDatabase";
import { quietProducerLogs } from "./producer";
import { NO_DIFFERENCE, type PairSnapshot } from "./reference";
import { CORRECTED, damageStartState, DELETED, EARLIER_SEASON, EARLIER_SEASON_CHANGE, INPUT_SCENARIOS, LINE_GAME, splitOnePair } from "./scenarios";
import { openLab, openWorld, prepareInstalled, prepareSettled, serve, type Lab, type World } from "./world";

const scenario = (id: number) => INPUT_SCENARIOS.find((item) => item.id === id)!;
const changedKeys = (before: PairSnapshot, after: PairSnapshot) => [...new Set([...before.keys(), ...after.keys()])]
  .filter((key) => JSON.stringify(before.get(key)) !== JSON.stringify(after.get(key))).sort();
const isCommit = (path: string) => path.endsWith("/rpc/rolling_catchup_commit");

export const defineTickSuite = (label: string, stampTriggers: boolean) => describe.skipIf(!hasLocalPostgres)(label, () => {
  vi.setConfig({ testTimeout: 120_000, hookTimeout: 400_000 });
  let lab: Lab, installed: string, settled: string, world: World;
  beforeAll(async () => {
    lab = await openLab();
    installed = await prepareInstalled(lab, stampTriggers);
    settled = await prepareSettled(lab, installed);
  }, 400_000);
  afterAll(async () => { await lab?.stop(); });
  beforeEach(async () => { world = await openWorld(lab, settled); });
  afterEach(async () => { await world.close(); });

  const unit = async (player: number, kind = "current") => (await world.sql("select unit_id::int as id, kind, state, generation, from_date::text as \"from\", progress_date::text as progress, lease_token::int as token, error_attempts as errors, planned_stops as stops, reasons, last_error, rows_written as written, rows_deleted as deleted from rolling_catchup.units where player_id = $1 and kind = $2 order by unit_id desc limit 1", [player, kind]))[0];
  const ledger = async () => stampTriggers ? (await world.sql("select count(*)::int as n from public.rolling_rewrite_ledger where writer = 'catchup'"))[0].n : 0;
  const forge = async () => (await world.sql("select md5(string_agg(r::text, '|' order by r::text)) as runs, (select md5(string_agg(p::text, '|' order by p::text)) from public.forge_player_projections p) as projections from public.forge_runs r"))[0];
  const correct = (hits = 5) => world.sql("update public.nst_gamelog_as_counts set hits = hits + $1 where player_id = $2 and date_scraped = $3", [hits, CORRECTED.player, CORRECTED.date]);

  it("an unchanged night writes nothing: no pair, stamp, ledger row, preimage or unit", async () => {
    const [before, count, units] = [await world.pairs("true"), await ledger(), await world.sql("select count(*)::int as n from rolling_catchup.preimages")];
    const tick = await world.tick();
    expect(tick.telemetry).toMatchObject({ rowsWritten: 0, rowsDeleted: 0, rowsNoop: 0, unitsClaimed: 0, sweepMismatched: 0, coverage: "complete" });
    expect(await world.pairs("true")).toEqual(before);
    expect(await ledger()).toBe(count);
    expect(await world.sql("select count(*)::int as n from rolling_catchup.preimages")).toEqual(units);
  });

  it("an identical re-import night writes nothing either", async () => {
    const before = await world.pairs("true");
    await world.sql("update public.wgo_skater_stats set hits = hits, shots = shots; ");
    await world.sql("update public.nst_gamelog_pp_counts set shots = shots");
    // The power-play writer replaces a game by delete and insert in one transaction.
    await world.sql(`do $$ declare kept jsonb; begin
      select jsonb_agg(to_jsonb(p)) into kept from public."powerPlayCombinations" p where "gameId" = ${LINE_GAME.id};
      delete from public."powerPlayCombinations" where "gameId" = ${LINE_GAME.id};
      insert into public."powerPlayCombinations" select * from jsonb_populate_recordset(null::public."powerPlayCombinations", kept); end $$`);
    const tick = await world.tick();
    expect(tick.telemetry.changesConsumed).toBeGreaterThan(5);
    expect(tick.telemetry).toMatchObject({ unitsEnqueued: 0, unitsClaimed: 0, rowsWritten: 0 });
    expect(await world.pairs("true")).toEqual(before);
  });

  it("the seed repairs a stale start state: wrong values, a missing pair, a half pair and an orphan (scenario 0)", async () => {
    await world.close();
    world = await openWorld(lab, installed);
    const damage = await damageStartState(world.db.owner);
    await world.seed();
    await world.setMode("write");
    const ticks = await world.drain();
    expect(ticks.at(-1)!.telemetry).toMatchObject({ coverage: "complete", unitErrors: 0 });
    expect((await world.pairs()).has(damage.orphan)).toBe(false);
    expect((await world.sql("select count(*)::int as n from rolling_catchup.preimages where action = 'delete'"))[0].n).toBe(1);
    expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
  });

  it("a corrected player is the only one rewritten, forward from the date, one stamp per pair, and FORGE history is untouched", async () => {
    const [before, history] = [await world.pairs("true"), await forge()];
    await correct();
    const [tick] = await world.drain();
    const changed = changedKeys(before, await world.pairs("true"));
    expect(changed.length).toBe(tick.telemetry.rowsWritten);
    expect(changed.length).toBeGreaterThan(10);
    expect(changed.every((key) => key.startsWith(`${CORRECTED.player}|`) && key.split("|")[1] >= CORRECTED.date && key.split("|")[1] <= LAST_SERVED && key.endsWith("|all"))).toBe(true);
    expect([...(await world.pairs("true")).values()].every((pair) => pair.metricsStamp === pair.supportStamp)).toBe(true);
    if (stampTriggers) expect(await world.sql("select count(*)::int as n from public.rolling_rewrite_ledger where writer = 'catchup' and not values_changed and source_table = 'metrics' and player_id <> $1", [CORRECTED.player])).toEqual([{ n: 0 }]);
    expect(await forge()).toEqual(history);
    // Shipped as a real unit with a reason.
    expect((await unit(CORRECTED.player)).reasons).toContain("nst_gamelog_as_counts");
  });

  it("repairs exactly the split pair although every value matches, and does not call it a no-op (scenario 10)", async () => {
    const key = await splitOnePair(world.db.owner);
    const before = await world.pairs("true");
    await world.sql("update public.players set team_id = 10 where id = $1", [PLAYERS.bostonRegular]);
    const [tick] = await world.drain();
    expect(tick.telemetry).toMatchObject({ rowsWritten: 1, unitErrors: 0 });
    const after = await world.pairs("true");
    expect(changedKeys(before, after)).toEqual([key]);
    expect(after.get(key)).toMatchObject({ metrics: before.get(key)!.metrics, support: before.get(key)!.support });
    expect(after.get(key)!.metricsStamp).toBe(after.get(key)!.supportStamp);
    expect((await world.sql("select action from rolling_catchup.preimages order by id desc limit 1"))[0].action).toBe("repair");
  });

  describe("earlier seasons (scenario 7)", () => {
    it("waits for approval and changes nothing", async () => {
      const before = await world.pairs("true");
      await EARLIER_SEASON_CHANGE.mutate(world.db.owner);
      const [tick] = await world.drain();
      expect(tick).toMatchObject({ outcome: "continued", telemetry: { needsApproval: 1, rowsWritten: 0, caughtUp: false } });
      expect(await world.pairs("true")).toEqual(before);
    });

    it("holds the player's ordinary work too, so this job never absorbs the change itself", async () => {
      await EARLIER_SEASON_CHANGE.mutate(world.db.owner);
      await world.sql("update public.nst_gamelog_as_counts set hits = hits + 1 where player_id = $1 and date_scraped > '2026-11-01'", [EARLIER_SEASON.player]);
      const before = await world.pairs("true");
      await world.drain();
      expect(await world.pairs("true")).toEqual(before);
      expect((await unit(EARLIER_SEASON.player)).state).toBe("pending");
    });

    it("becomes absorbed_without_approval when another writer recomputes the player, and stays unresolved", async () => {
      await EARLIER_SEASON_CHANGE.mutate(world.db.owner);
      await world.tick();
      const restore = quietProducerLogs();
      try { await lab.producer.main({ playerId: EARLIER_SEASON.player, season: SEASON, writer: { tag: "manual", runId: "other" }, skipDiagnostics: true }); } finally { restore(); }
      const tick = await world.tick();
      expect(tick.telemetry).toMatchObject({ absorbedWithoutApproval: 1, needsApproval: 0, caughtUp: false });
    });

    it("is applied after approval, for exactly that player", async () => {
      await EARLIER_SEASON_CHANGE.mutate(world.db.owner);
      await world.tick();
      await world.sql("select rolling_catchup.approve_unit($1, 'test')", [(await unit(EARLIER_SEASON.player, "approval")).id]);
      await world.drain();
      expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
    });

    it("an earlier-season schedule change landing between detection and claim is not absorbed either", async () => {
      await correct();
      let landed = false;
      lab.shim.before = async ({ path }) => {
        if (!path.endsWith("rolling_catchup_claim") || landed) return;
        landed = true;
        await world.sql("insert into public.games (id, date, \"homeTeamId\", \"awayTeamId\", \"seasonId\", type) values (2025020999, '2025-11-06', 8, 10, 20252026, 2)");
      };
      const before = await world.pairs("true");
      const [tick] = await world.drain();
      expect(tick.telemetry.needsApproval).toBeGreaterThan(0);
      expect(await world.pairs("true")).toEqual(before);
    });

    it("a truncated input waits for approval and deletes no rolling row", async () => {
      const before = await world.pairs("true");
      const admin = await world.db.connect("supabase_admin");
      await admin.query("truncate public.nst_gamelog_pk_counts, public.wgo_skater_stats");
      await admin.end();
      const [tick] = await world.drain();
      expect(tick.telemetry).toMatchObject({ needsApproval: 25, rowsDeleted: 0, rowsWritten: 0 });
      expect(await world.pairs("true")).toEqual(before);
    });
  });

  describe("interruption and concurrency", () => {
    it("refuses a commit when a correction lands between read and write, then applies both (scenario 11)", async () => {
      await correct();
      let landed = false;
      lab.shim.before = async ({ path }) => {
        if (!isCommit(path) || landed) return;
        landed = true;
        await world.sql("update public.nst_gamelog_as_counts set shots = shots + 4 where player_id = $1 and date_scraped = $2", [CORRECTED.player, CORRECTED.date]);
      };
      const [tick] = await world.drain();
      expect(tick.telemetry).toMatchObject({ driftRejections: 1, unitErrors: 0 });
      expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
    });

    it("sees a late change that only reaches the player through context: a line, a power play, a clock, a team game", async () => {
      const late = [
        `update public."lineCombinations" set forwards = forwards[2:] || forwards[1:1] where "gameId" = ${LINE_GAME.id} and "teamId" = 6`,
        `update public."powerPlayCombinations" set "PPTOI" = "PPTOI" + 5 where "gameId" = ${LINE_GAME.id} and "playerId" = ${PLAYERS.bostonRegular - 1}`,
        `update public.pp_team_game_clock set clock_seconds = 100 where game_id = ${LINE_GAME.id} and team_id = 6`,
        "insert into public.games (id, date, \"homeTeamId\", \"awayTeamId\", \"seasonId\", type) values (2026020950, '2026-11-03', 6, 3, 20262027, 2)",
      ];
      const player = (await world.sql<{ p: number }>(`select forwards[1]::int as p from public."lineCombinations" where "gameId" = $1 and "teamId" = 6`, [LINE_GAME.id]))[0].p;
      for (const [index, change] of late.entries()) {
        await world.sql("update public.nst_gamelog_as_counts set hits = hits + 1 where player_id = $1 and date_scraped = $2", [index === 1 ? PLAYERS.bostonRegular - 1 : player, LINE_GAME.date]);
        let landed = false;
        lab.shim.before = async ({ path }) => { if (isCommit(path) && !landed) { landed = true; await world.sql(change); } };
        const tick = await world.tick();
        expect(tick.telemetry.driftRejections, change).toBeGreaterThanOrEqual(1);
        expect(tick.telemetry.unitErrors).toBe(0);
      }
    });

    it("rejects a stale worker's late commit whole, after another tick has retaken the unit (scenario 12)", async () => {
      await correct();
      let release!: () => void, reached!: () => void;
      const blocked = new Promise<void>((resolve) => { release = resolve; });
      const arrived = new Promise<void>((resolve) => { reached = resolve; });
      let first = true;
      lab.shim.before = async ({ path }) => { if (isCommit(path) && first) { first = false; reached(); await blocked; } };
      const stale = world.tick();
      await arrived;
      await world.sql("update rolling_catchup.units set lease_expires_at = now() - interval '1 second' where state = 'claimed'");
      await world.sql("update rolling_catchup.runner set lease_expires_at = now() - interval '1 second'");
      const winner = await world.tick();
      const after = await world.pairs("true");
      const settledUnit = await unit(CORRECTED.player);
      release();
      const loser = await stale;
      expect(winner.telemetry.rowsWritten).toBeGreaterThan(0);
      expect(loser.telemetry).toMatchObject({ rowsWritten: 0, staleCommits: 1 });
      expect(await world.pairs("true")).toEqual(after);
      expect(await unit(CORRECTED.player)).toEqual(settledUnit);
    });

    it("runs one tick at a time", async () => {
      await correct();
      let second: Promise<Awaited<ReturnType<World["tick"]>>> | null = null;
      lab.shim.before = async ({ path }) => { if (isCommit(path) && !second) { second = world.tick(); await second; } };
      const winner = await world.tick();
      expect((await second!)).toMatchObject({ outcome: "skipped", telemetry: { stopReason: "runner_busy", rowsWritten: 0 } });
      expect(winner.telemetry.rowsWritten).toBeGreaterThan(0);
    });

    it("a kill after the commit and before its answer repeats nothing", async () => {
      await correct();
      lab.shim.after = async ({ path }) => (isCommit(path) ? { status: 502, body: { message: "Bad Gateway" } } : undefined);
      const tick = await world.tick();
      lab.shim.after = null;
      expect(tick.telemetry.unitErrors).toBeGreaterThan(0);
      await world.nextDay();
      const before = await world.pairs("true");
      const next = await world.tick();
      expect(next.telemetry.rowsWritten).toBe(0);
      expect(await world.pairs("true")).toEqual(before);
      expect((await unit(CORRECTED.player)).state).not.toBe("failed");
    });

    it.each([
      ["the support write", "before insert or update on public.rolling_player_metric_support_payloads"],
      ["the metrics write", "before insert or update on public.rolling_player_game_metrics"],
      ["the delete", "before delete on public.rolling_player_game_metrics"],
      ["the preimage", "before insert on rolling_catchup.preimages"],
      ["the retained inputs", "before insert on rolling_catchup.retained_inputs"],
      ["the fingerprint", "before insert on rolling_catchup.input_fingerprints"],
      ["the progress", "before update of progress_date on rolling_catchup.units"],
    ])("a failure inside %s undoes the whole commit; the next tick finishes it", async (_step, event) => {
      await scenario(3).mutate(world.db.owner);
      const before = await world.pairs("true");
      await world.sql(`create function public.kill() returns trigger language plpgsql as $$ begin raise exception 'killed'; end $$; create trigger zz_kill ${event} for each row ${/progress/.test(event) ? "when (old.state = 'claimed' and new.progress_date is distinct from old.progress_date) " : ""}execute function public.kill()`);
      const progress = async () => (await world.sql("select unit_id, progress_date::text from rolling_catchup.units where player_id = $1 and state not in ('done','skipped_noop')", [DELETED.player]));
      const waiting = await progress();
      const failed = await world.tick();
      expect(failed.telemetry).toMatchObject({ rowsWritten: 0, rowsDeleted: 0 });
      expect(failed.telemetry.unitErrors).toBeGreaterThan(0);
      expect(await world.pairs("true")).toEqual(before);
      expect((await progress()).every((row) => row.progress_date === null || row.progress_date < DELETED.date || waiting.length > 0)).toBe(true);
      expect((await world.sql("select count(*)::int as n from rolling_catchup.preimages p join rolling_catchup.ticks t using (run_id) where t.run_id = $1", [failed.telemetry.runId]))[0].n).toBe(0);
      await world.sql("drop function public.kill() cascade");
      await world.nextDay();
      const [recovered] = await world.drain();
      expect(recovered.telemetry).toMatchObject({ unitErrors: 0, rowsDeleted: 5 });
      expect([...(await world.pairs("true")).values()].every((pair) => pair.metrics && pair.support && pair.metricsStamp === pair.supportStamp)).toBe(true);
    });

    it("continues a long unit across budget stops without rewriting its committed dates", async () => {
      // A team-game insertion reaches many players from an early date; 10 pairs a commit forces several commits each.
      await scenario(8).mutate(world.db.owner);
      const starts: string[] = [];
      let commits = 0;
      lab.shim.before = async ({ path, body }) => { if (isCommit(path)) { commits += 1; starts.push(JSON.parse(body).p_metrics[0]?.game_date ?? "none"); } };
      let clock = 0;
      const ticks = [];
      for (let index = 0; index < 11; index += 1) {
        const offset = Date.now();
        clock = 0;
        // The clock jumps past the claim budget after three commits, and past the deadline after four.
        const base = commits;
        ticks.push(await world.tick({ maxPairs: 10, concurrency: 1, hardStopAt: offset + 10_000_000, now: () => { clock = commits - base >= 4 ? 300_000 : commits - base >= 3 ? 190_000 : 0; return Date.now() + clock; } }));
        const open = await world.sql("select count(*)::int as n from rolling_catchup.units where state = 'claimed'");
        expect(open).toEqual([{ n: 0 }]); // 6.3: nothing is left in flight, every player is in an explicit state
        if (ticks.at(-1)!.telemetry.runnableExhausted) break;
      }
      expect(ticks.length).toBeGreaterThan(3);
      expect(ticks[0]).toMatchObject({ outcome: "continued", telemetry: { stopReason: "budget", unitErrors: 0 } });
      expect(ticks[0].telemetry.playersRemaining).toBeGreaterThan(0);
      expect(ticks.some((tick) => tick.telemetry.playersAbandoned > 0)).toBe(true);
      await world.nextDay();
      await world.drain({}, 8);
      expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
      const { max } = (await world.sql("select max(n)::int as max from (select count(*) as n from rolling_catchup.preimages where action <> 'delete' and run_id in (select run_id from rolling_catchup.ticks where tick_day >= (now() at time zone 'UTC')::date - 1 and started_at > now() - interval '5 minutes') and written_at > (select max(updated_at) from public.forge_runs) and unit_id in (select unit_id from rolling_catchup.units where 'games' = any (reasons)) group by player_id, game_date, strength_state, unit_id) x"))[0];
      expect(max).toBe(1); // no committed pair was written twice
    });

    describe("checks admission and the 17:15Z stop by the database clock", () => {
      const iso = (ms: number) => new Date(ms).toISOString();
      const databaseNow = async () => Math.ceil((await world.sql<{ ms: number }>("select (extract(epoch from clock_timestamp()) * 1000)::float8 as ms"))[0].ms);
      const waitUntil = (ms: number) => `pg_catalog.pg_sleep(greatest(0, extract(epoch from timestamptz '${iso(ms)}' - pg_catalog.clock_timestamp())) + 0.002)`;
      // Deferred, so each row is timed while its transaction commits, deletions included. A refused batch leaves no line.
      const recordWrites = () => world.sql(`create table public.write_log (at timestamptz not null, player_id bigint not null, game_date date not null);
        create function public.log_write() returns trigger language plpgsql security definer set search_path = '' as $$ begin
          insert into public.write_log values (pg_catalog.clock_timestamp(), coalesce(new.player_id, old.player_id), coalesce(new.game_date, old.game_date)); return null; end $$;
        create constraint trigger zz_log_write after insert or update or delete on public.rolling_player_game_metrics deferrable initially deferred for each row execute function public.log_write();
        create constraint trigger zz_log_write after insert or update or delete on public.rolling_player_metric_support_payloads deferrable initially deferred for each row execute function public.log_write()`);
      const writes = async (limit: number) => (await world.sql<{ total: number; late: number }>("select count(*)::int as total, count(*) filter (where at >= $1::timestamptz)::int as late from public.write_log", [iso(limit)]))[0];
      const finishNextDay = async () => {
        await world.sql("truncate public.write_log");
        await world.nextDay();
        for (const tick of await world.drain()) expect(tick.telemetry.unitErrors).toBe(0);
        expect(await unit(CORRECTED.player)).toMatchObject({ state: expect.stringMatching(/^(done|deferred_k1)$/), errors: 0 });
        const [{ first }] = await world.sql<{ first: string | null }>("select min(game_date)::text as first from public.write_log");
        expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
        return first;
      };

      const directStore = (runId: string) => createCatchupStore({ rpc: async (_name, a) => ({
        data: (await world.sql("select public.rolling_catchup_commit($1,$2,$3,$4,$5,$6,$7,$8) as result",
          [a.p_run, a.p_unit, a.p_token, a.p_through, JSON.stringify(a.p_metrics), JSON.stringify(a.p_support), a.p_not_after, a.p_inputs]))[0].result,
        error: null,
      }) }, runId, SEASON);
      // A fresh copy of the settled database per case. Test only once across the two suites.
      if (stampTriggers) {
        const paths = ["rest", "direct"] as const;
        const delays = [1.5, 12, 20];
        const cases = paths.flatMap(path => ["save", "deferred"].flatMap(stage => delays.map(delay => ({path, stage, delay}))));
        cases.push({path: "rest", stage: "lock", delay: 12});
        it.each(cases)("admission: $path $stage $delay seconds", async ({path, stage, delay}) => {
          await correct();
          const before = await world.pairs("true");
          const runId = randomUUID();
          const store = createCatchupStore(createClient(lab.shim.url, "local-test-key", { auth: { persistSession: false } }) as unknown as RpcClient, runId, SEASON);
          if (stage !== "lock") {
            await world.sql(`create function public.pause_progress() returns trigger language plpgsql as $$ begin
              perform pg_sleep(${delay}); return new; end $$;
              create ${stage === "save" ? "trigger pause before" : "constraint trigger pause after"} update of progress_date
              on rolling_catchup.units ${stage === "save" ? "" : "deferrable initially deferred"}
              for each row when (old.state = 'claimed') execute function public.pause_progress()`);
          }
          let observed = "", elapsed = 0, visibleBy = 0;
          const commit: CatchupStore["commit"] = async args => {
            if (observed) throw Error("ROLLING_CATCHUP_HARD_STOP");
            const lock = stage === "lock" ? await world.db.connect() : null;
            if (lock) {
              await lock.query("begin");
              await lock.query("select 1 from rolling_catchup.units where unit_id=$1 for update", [args.unitId]);
            }
            const start = await databaseNow();
            const admission = start + 1000;
            try {
              const result = await (path === "rest" ? store : directStore(runId)).commit({ ...args, notAfterMs: admission });
              observed = result.outcome;
              return result;
            } catch (error) {
              observed = String(error);
              throw Error("ROLLING_CATCHUP_HARD_STOP"); // no retry of the injected stall
            } finally {
              if (lock) await lock.end();
              elapsed = await databaseNow() - start;
              visibleBy = elapsed - 16000;
            }
          };
          await world.tick({ runId, concurrency: 1, store: { ...store, commit } });
          console.info("admission", path, stage, delay, observed, elapsed, visibleBy);
          const stored = await world.pairs("true");
          if (path === "rest" && delay >= 12) {
            expect(observed).toMatch(/statement timeout/);
            expect(elapsed).toBeGreaterThanOrEqual(11900);
            expect(elapsed).toBeLessThan(16000);
            expect(stored).toEqual(before);
          } else if (delay === 20) {
            expect(observed).toMatch(/ROLLING_CATCHUP_HARD_STOP/);
            expect(stored).toEqual(before);
          } else {
            expect(observed).toBe("committed");
            expect(visibleBy).toBeLessThan(0);
            expect(stored).not.toEqual(before);
          }
        });
      }

      it("before the first batch: nothing is written, and the next day does the whole player", async () => {
        await correct();
        await recordWrites();
        const before = await world.pairs("true");
        let commits = 0, limit = Date.now() - 1;
        lab.shim.before = async ({ path }) => { if (isCommit(path)) { commits += 1; await world.sql(`select ${waitUntil(limit)}`); } };
        expect(await world.tick({ hardStopAt: limit })).toMatchObject({ outcome: "continued", telemetry: { stopReason: "hard_stop", rowsWritten: 0 } });
        expect(commits).toBe(0);
        // And inside the database, for a worker whose clock is ten minutes behind: its batch arrives after the limit.
        const behind = 600_000;
        limit = await databaseNow() + 250;
        const late = await world.tick({ hardStopAt: limit, now: () => Date.now() - behind,
          compute: (request) => computePlayerRows(lab.producer, { ...request, deadlineAt: request.deadlineAt + behind }) });
        expect(late.telemetry).toMatchObject({ stopReason: "hard_stop", playersProcessed: 0, rowsWritten: 0, rowsDeleted: 0, unitErrors: 0 });
        expect(commits).toBe(1);
        lab.shim.before = null;
        expect(await writes(limit)).toEqual({ total: 0, late: 0 });
        expect(await world.pairs("true")).toEqual(before);
        expect(await unit(CORRECTED.player)).toMatchObject({ state: "pending", errors: 0 });
        const first = await finishNextDay();
        expect(first !== null && first >= CORRECTED.date).toBe(true);
      });

      it.each([
        ["between two batches", false],
        ["inside the second batch, which is undone whole", true],
      ])("%s: the first batch stays, the player stays pending, and the next day goes on after it", async (_when, inside) => {
        await correct();
        await recordWrites();
        const before = await world.pairs("true");
        const runId = randomUUID(), hardStopAt = Date.now() + 3_600_000;
        const store = createCatchupStore(createClient(lab.shim.url, "local-test-key", { auth: { persistSession: false } }) as unknown as RpcClient, runId, SEASON);
        const asked: number[] = [], answers: string[] = [];
        // The limit is set once the first batch has been answered, so no machine is too slow or too fast for this test.
        let limit = hardStopAt - 15_000;
        const commit: CatchupStore["commit"] = async (args) => {
          asked.push(args.notAfterMs);
          if (answers.length === 1) {
            limit = await databaseNow() + (inside ? 2_000 : 0);
            // The progress is a batch's last write: holding it there until the limit leaves only the closing check.
            if (inside) await world.sql(`create function public.wait_for_limit() returns trigger language plpgsql as $$ begin perform ${waitUntil(limit + 15_000)}; return new; end $$;
              create trigger zz_wait_for_limit before update of progress_date on rolling_catchup.units for each row execute function public.wait_for_limit()`);
            else await world.sql(`select ${waitUntil(limit)}`);
          }
          try {
            // Exercise the final clock check directly. HTTP cuts the 17 s stall off at 12 s.
            const transport = inside && answers.length === 1 ? directStore(runId) : store;
            const result = await transport.commit({ ...args, notAfterMs: limit });
            answers.push(result.outcome === "gate_held" ? result.reason : result.outcome);
            return result;
          } catch (error) { answers.push(String(error)); throw error; }
        };
        const tick = await world.tick({ runId, hardStopAt, lastTick: true, maxPairs: 10, concurrency: 1, store: { ...store, commit } });
        expect(new Set(asked)).toEqual(new Set([hardStopAt - 15_000])); // the tick gives every batch its own limit
        expect(tick.outcome).toBe("continued");
        expect(inside ? answers[1].includes("ROLLING_CATCHUP_HARD_STOP") : answers[1] === "hard_stop").toBe(true);
        expect(answers[0]).toBe("committed");
        expect(answers).toHaveLength(2); // one refusal ends the tick, also when the worker's own clock is slow
        // A machine that stalls for two seconds may be refused at the opening check instead of the closing one.
        for (const answer of answers.slice(1)) expect(answer).toMatch(/hard_stop/i);
        expect(tick.telemetry).toMatchObject({ stopReason: "hard_stop", playersProcessed: 0, unitErrors: 0 });
        expect(tick.telemetry.rowsWritten).toBeGreaterThan(0);
        const { total, late } = await writes(limit);
        expect(total).toBeGreaterThan(0);
        expect(late).toBe(0);
        // Exactly the first batch is stored, in whole pairs, and the player waits behind it.
        const half = await unit(CORRECTED.player);
        expect(half).toMatchObject({ state: "pending", errors: 0, progress: expect.any(String) });
        expect(half.progress < LAST_SERVED).toBe(true);
        const stored = await world.pairs("true");
        const changed = changedKeys(before, stored);
        expect(changed.length).toBe(tick.telemetry.rowsWritten);
        expect(changed.every((key) => key.startsWith(`${CORRECTED.player}|`) && key.split("|")[1] <= half.progress)).toBe(true);
        expect([...stored.values()].every((pair) => pair.metrics && pair.support && pair.metricsStamp === pair.supportStamp)).toBe(true);
        await world.sql("drop function if exists public.wait_for_limit() cascade");
        const first = await finishNextDay();
        expect(first !== null && first > half.progress).toBe(true);
      });
    });
  });

  describe("errors", () => {
    it("uses the bounded retry path for inconsistent repeated reads", async () => {
      await correct();
      const broken = { compute: async () => { throw new Error("repeat_input_reordered"); } };
      const first = await world.tick(broken);
      expect(first.telemetry).toMatchObject({ reorderedReads: 2, changedReads: 0, rowsWritten: 0 });
      await world.nextDay();
      expect((await world.tick(broken)).telemetry).toMatchObject({ reorderedReads: 1, parkedReads: 1, unitsFailedState: 1 });
      expect(await unit(CORRECTED.player)).toMatchObject({ state: "failed", errors: 3 });
    });

    it("retries once more the same day, then the next day, and fails visibly after three", async () => {
      await correct();
      const broken = { compute: async () => { throw new Error("boom"); } };
      expect((await world.tick(broken)).telemetry.unitErrors).toBe(2); // two attempts, both today
      expect(await unit(CORRECTED.player)).toMatchObject({ state: "pending", errors: 2, last_error: "boom" });
      expect((await world.tick(broken)).telemetry.unitErrors).toBe(0);
      await world.nextDay();
      const last = await world.tick(broken);
      expect(last).toMatchObject({ outcome: "failure", error: null, telemetry: { stopReason: "failed_units:1", unitErrors: 1, unitsFailedState: 1, caughtUp: false } });
      expect(await unit(CORRECTED.player)).toMatchObject({ state: "failed", errors: 3 });
      // A failed unit is not dropped, and new input gives it another chance.
      await correct(1);
      await world.drain();
      expect((await unit(CORRECTED.player)).state).toMatch(/done|deferred_k1/);
    });

    it("planned stops never count as attempts", async () => {
      await correct();
      for (let index = 0; index < 5; index += 1) await world.tick({ claimMs: 400, compute: async () => { throw new ComputeDeadlineError("late"); } });
      expect(await unit(CORRECTED.player)).toMatchObject({ state: "pending", errors: 0 });
    });

    it("two tick errors in a row end the day; a coverage alert does not", async () => {
      lab.shim.before = async ({ path }) => (path.endsWith("rolling_catchup_claim") ? { status: 500, body: { message: "down" } } : undefined);
      expect((await world.tick()).outcome).toBe("failure");
      expect((await world.tick()).outcome).toBe("failure");
      lab.shim.before = null;
      expect(await world.tick()).toMatchObject({ outcome: "skipped", telemetry: { stopReason: "circuit_breaker" } });
      await world.nextDay();
      expect((await world.tick()).outcome).not.toBe("skipped");
    });

    it("starts at most 12 ticks a day", async () => {
      await world.sql("insert into rolling_catchup.ticks (run_id, tick_day, mode, outcome, finished_at) select gen_random_uuid(), (now() at time zone 'UTC')::date, 'write', 'continued', now() from generate_series(1, 12)");
      expect(await world.tick()).toMatchObject({ outcome: "skipped", telemetry: { stopReason: "tick_ceiling" } });
    });

    it("a skater listed as a goalie keeps every row and stays unresolved", async () => {
      const before = await world.pairs("true");
      await world.sql("update public.players set position = 'G' where id = $1", [CORRECTED.player]);
      await world.drain();
      expect(await world.pairs("true")).toEqual(before);
      expect((await unit(CORRECTED.player)).state).toBe("pending");
    });
  });

  describe("gates", () => {
    const chain = (change: string) => world.sql(`update public.projection_pipeline_state set ${change} where operation_key = 'rolling_player_recompute'`);
    const closed: [string, string, () => Promise<unknown>][] = [
      ["a daily stage that failed", "gate:daily_chain_open", () => chain("status = 'failed', last_error = 'x'")],
      ["a daily stage running with an expired lease", "gate:daily_chain_open", () => chain("status = 'running', lease_owner = 'x', lease_expires_at = now() - interval '1 hour'")],
      ["a blocking stage that never ran", "gate:daily_chain_open", () => world.sql("delete from public.projection_pipeline_state where operation_key = 'projection_execution'")],
      ["a running projection of any scope", "gate:forge", () => world.sql("insert into public.projection_pipeline_state (pipeline_key, scope_key, operation_key, status, lease_owner, lease_expires_at) values ('rolling_forge_pipeline', 'targeted_repair:2026-11-01', 'projection_execution', 'running', 'x', now() + interval '1 hour')")],
      ["a claimed Rankings dispatch", "gate:rankings", () => world.sql("insert into public.ranking_publication_dispatches (season_id, target_date, mode, status, stage) values (20262027, '2026-11-24', 'manual_pair', 'running', 'claim')")],
    ];
    it.each(closed)("%s holds the tick, and holds a commit already under way", async (_name, reason, close) => {
      await correct();
      const before = await world.pairs("true");
      let shut = false;
      lab.shim.before = async ({ path }) => { if (isCommit(path) && !shut) { shut = true; await close(); } };
      expect((await world.tick()).telemetry).toMatchObject({ stopReason: reason, rowsWritten: 0, unitErrors: 0 });
      expect(shut).toBe(true);
      const next = await world.tick();
      expect(next).toMatchObject({ outcome: "skipped", telemetry: { stopReason: reason, unitsClaimed: 0, caughtUp: false } });
      expect(await world.pairs("true")).toEqual(before);
      expect(await unit(CORRECTED.player)).toMatchObject({ state: "pending", errors: 0 });
    });

    it("does not wait for a Rankings claim in progress", async () => {
      await correct();
      const rankings = await world.db.connect("postgres");
      await rankings.query("begin; select pg_advisory_xact_lock(1481197138, 20261118)");
      const started = Date.now();
      expect((await world.tick()).telemetry).toMatchObject({ stopReason: "gate:rankings", rowsWritten: 0 });
      expect(Date.now() - started).toBeLessThan(5000);
      await rankings.query("rollback"); await rankings.end();
      expect((await world.tick()).telemetry.rowsWritten).toBeGreaterThan(0);
    });

    it("never touches a date after the last served one, and finishes it once that date is served (E-7)", async () => {
      const later = `game_date > '${LAST_SERVED}'`;
      const before = await world.pairs(later);
      await correct();
      await world.drain();
      expect(await world.pairs(later)).toEqual(before);
      expect(await unit(CORRECTED.player)).toMatchObject({ state: "deferred_k1", progress: LAST_SERVED });
      await serve(world.db, LATER_DATES[1]);
      await world.nextDay();
      const [tick] = await world.drain();
      expect(tick).toMatchObject({ outcome: "success", telemetry: { caughtUp: true, deferredK1: 0 } });
      expect(changedKeys(before, await world.pairs(later)).every((key) => key.startsWith(`${CORRECTED.player}|`))).toBe(true);
    });

    it("asks for the mode the operator set, and off means off", async () => {
      await correct();
      expect((await world.tick({ mode: "shadow" })).telemetry.stopReason).toBe("mode_not_enabled");
      await world.setMode("off");
      expect((await world.tick()).telemetry.stopReason).toBe("mode_off");
    });

    it("an empty or held tick reads no player and answers inside 5 seconds", async () => {
      await world.tick();
      lab.shim.requests.length = 0;
      const started = Date.now();
      await world.tick();
      expect(Date.now() - started).toBeLessThan(5000);
      expect(lab.shim.requests.filter((request) => request.method === "GET")).toEqual([]);
    });
  });

  describe("a change nobody could log (#303)", () => {
    const breakLog = (both: boolean) => world.sql((both ? ["change_log", "missed_work"] : ["change_log"]).map((table) => `alter table rolling_catchup.${table} add constraint broken check (false) not valid`).join(";"));
    const repair = () => world.sql("alter table rolling_catchup.change_log drop constraint if exists broken; alter table rolling_catchup.missed_work drop constraint if exists broken");
    /** The same input change reaching the tables without any trigger: only the source tables know. */
    const invisible: [string, (target: World) => Promise<unknown>][] = [
      ["an update", (target) => target.sql("update public.nst_gamelog_as_counts set hits = hits + 5 where player_id = $1 and date_scraped = $2", [CORRECTED.player, CORRECTED.date])],
      ["a deletion", (target) => scenario(3).mutate(target.db.owner)],
      ["a late insert", (target) => scenario(1).mutate(target.db.owner)],
      ["a changed line and power play", (target) => scenario(5).mutate(target.db.owner)],
      ["a team game nobody on the roster played", (target) => scenario(8).mutate(target.db.owner)],
    ];

    it.each(invisible)("log write fails: %s leaves a marker, coverage is degraded, the reconciliation finds it", async (_name, change) => {
      await breakLog(false);
      await change(world);
      await repair();
      expect((await world.status()).coverage.status).toBe("degraded");
      expect((await world.status()).caught_up).toBe(false);
      const ticks = await world.drain();
      expect(ticks.at(-1)!.telemetry).toMatchObject({ coverage: "complete", unitErrors: 0 });
      expect(ticks.reduce((sum, tick) => sum + tick.telemetry.sweepMismatched, 0)).toBeGreaterThan(0);
      expect(await world.sql("select count(*)::int as n from rolling_catchup.missed_work where resolved_at is null")).toEqual([{ n: 0 }]);
      expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
    });

    it.each(invisible)("log and marker both fail: %s makes coverage unknown, alerts, and is recovered from the source tables", async (_name, change) => {
      await breakLog(true);
      await change(world);
      // While the store is still broken the import result stands and no tick may report success.
      expect((await world.status()).coverage).toMatchObject({ status: "unknown", reasons: [expect.stringMatching(/^unrecorded_failures:/)] });
      const [alert] = [await world.tick({ claimMs: 0 })];
      expect(alert).toMatchObject({ outcome: "failure", error: null, telemetry: { stopReason: "coverage_unknown", caughtUp: false } });
      await repair();
      const ticks = await world.drain();
      expect(ticks.at(-1)!.telemetry).toMatchObject({ coverage: "complete", unitErrors: 0 });
      expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
    });

    it("does not accept a failure as reconciled while the import that caused it is still open", async () => {
      await breakLog(true);
      const importer = await world.db.connect("postgres");
      await importer.query("begin");
      await importer.query("update public.nst_gamelog_as_counts set hits = hits + 5 where player_id = $1 and date_scraped = $2", [CORRECTED.player, CORRECTED.date]);
      const during = await world.tick();
      expect(during).toMatchObject({ outcome: "failure", telemetry: { coverage: "unknown" } });
      expect(await world.sql("select phase from rolling_catchup.sweeps where kind = 'reconcile'")).toEqual([{ phase: "waiting" }]);
      await importer.query("commit"); await importer.end();
      await repair();
      const ticks = await world.drain();
      expect(ticks.at(-1)!.telemetry.coverage).toBe("complete");
      expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
    });

    it("an earlier-season change nobody logged still waits for approval, even inside another recompute", async () => {
      await breakLog(true);
      await EARLIER_SEASON_CHANGE.mutate(world.db.owner);
      await repair();
      await world.sql("update public.nst_gamelog_as_counts set hits = hits + 1 where player_id = $1 and date_scraped > '2026-11-10'", [EARLIER_SEASON.player]);
      const before = await world.pairs("true");
      await world.drain();
      expect(await world.pairs("true")).toEqual(before);
      expect((await unit(EARLIER_SEASON.player, "approval")).state).toBe("needs_approval");
    });

    it("a disabled trigger makes coverage unknown, and re-enabling it forces a full pass", async () => {
      await world.sql("alter table public.nst_gamelog_as_counts disable trigger rolling_catchup_capture_update");
      await correct();
      const blind = await world.tick();
      expect(blind).toMatchObject({ outcome: "failure", telemetry: { coverage: "unknown", rowsWritten: 0 } });
      expect(blind.telemetry.coverageReasons).toMatch(/nst_gamelog_as_counts:update:disabled/);
      await world.sql("alter table public.nst_gamelog_as_counts enable trigger rolling_catchup_capture_update");
      const ticks = await world.drain();
      expect(ticks.at(-1)!.telemetry).toMatchObject({ coverage: "complete" });
      expect(ticks.reduce((sum, tick) => sum + tick.telemetry.rowsWritten, 0)).toBeGreaterThan(0);
    });

    it("the daily seventh finds within a week a change that left no trace at all", async () => {
      const admin = await world.db.connect("supabase_admin");
      await admin.query("set session_replication_role = replica");
      await admin.query("delete from public.wgo_skater_stats where player_id = $1 and date = $2", [DELETED.player, DELETED.date]);
      await admin.end();
      let found = 0;
      for (let day = 0; day < 7 && !found; day += 1) {
        // Each daily sweep is keyed by its day; walk the day itself so all seven residues come up.
        const tick = await world.tick();
        found += tick.telemetry.sweepMismatched;
        await world.sql("update rolling_catchup.ticks set tick_day = tick_day - 1");
        await world.sql("delete from rolling_catchup.sweeps");
        await world.sql("insert into rolling_catchup.sweeps (kind, season, day, barrier, phase) select 'daily', $1, (now() at time zone 'UTC')::date + $2::int, '0', 'players'", [SEASON, day + 1]);
      }
      expect(found).toBe(1);
      expect((await unit(DELETED.player)).reasons.join()).toMatch(/daily_mismatch/);
      await world.drain();
      expect((await world.pairs()).has(`${DELETED.player}|${DELETED.date}|all`)).toBe(false);
    });
  });

  describe("shadow, restore and replay", () => {
    it("shadow writes nothing, records its diffs, and every shadow unit is replayed on the first write day", async () => {
      await world.setMode("shadow");
      const before = await world.pairs("true");
      await correct();
      await scenario(3).mutate(world.db.owner);
      const [tick] = await world.drain({ mode: "shadow" });
      expect(await world.pairs("true")).toEqual(before);
      const diffs = await world.sql("select action, count(*)::int as n, bool_or('hits_per_60_last5' = any (changed)) as hits from rolling_catchup.shadow_diffs group by 1 order by 1");
      expect(diffs.map((row) => row.action)).toEqual(["delete", "update"]);
      expect(tick.telemetry).toMatchObject({ rowsWritten: 0, rowsDeleted: 0 });
      expect(tick.telemetry.rowsWouldWrite + tick.telemetry.rowsWouldDelete).toBe(diffs.reduce((sum, row) => sum + row.n, 0));
      await world.nextDay();
      await serve(world.db, LATER_DATES[1]);
      await world.drain({ mode: "shadow" });
      expect((await unit(CORRECTED.player)).state).toBe("shadow_done");
      await world.setMode("write");
      expect((await world.status()).caught_up).toBe(false); // recorded in shadow is not done
      await world.nextDay();
      const [first] = await world.drain();
      expect(first).toMatchObject({ outcome: "success" });
      expect(await world.sql("select count(*)::int as n from rolling_catchup.units where state = 'shadow_done'")).toEqual([{ n: 0 }]);
      expect(await world.differenceFromRebuild()).toEqual(NO_DIFFERENCE);
    });

    it("restores exactly what a run changed, deletions included, and leaves newer work alone", async () => {
      const before = await world.pairs("true");
      await correct();
      await scenario(3).mutate(world.db.owner);
      const ticks = await world.drain();
      const runs = ticks.map((tick) => tick.telemetry.runId);
      const total = ticks.reduce((sum, tick) => sum + tick.telemetry.rowsWritten + tick.telemetry.rowsDeleted, 0);
      const [{ r }] = await world.sql("select rolling_catchup.restore_preimages($1, 'test', 5000) as r", [runs]);
      expect(r).toEqual({ restored: total, conflicts: 0, remaining: 0 });
      const content = (pairs: PairSnapshot) => [...pairs].map(([key, pair]) => [key, pair.metrics, pair.support]);
      expect(content(await world.pairs("true"))).toEqual(content(before));
      expect([...(await world.pairs("true")).values()].every((pair) => pair.metricsStamp === pair.supportStamp)).toBe(true);
      await expect(world.db.owner.query("select rolling_catchup.restore_preimages($1, '', 10)", [runs])).rejects.toThrow(/Invalid restore/);
    });

    it("refuses to restore over a row somebody rewrote since", async () => {
      await correct();
      const [tick] = await world.drain();
      await world.sql("update public.rolling_player_game_metrics set updated_at = now(), hits_per_60_last5 = 99 where player_id = $1 and game_date = $2 and strength_state = 'all'", [CORRECTED.player, CORRECTED.date]);
      const [{ r }] = await world.sql("select rolling_catchup.restore_preimages($1, 'test', 5000) as r", [[tick.telemetry.runId]]);
      expect(r).toEqual({ restored: tick.telemetry.rowsWritten - 1, conflicts: 1, remaining: 0 });
    });

    it("rebuilds a unit's exact output from its retained inputs alone (E-10)", async () => {
      await correct();
      let sent: { metrics: unknown[]; support: unknown[] } | null = null;
      lab.shim.before = async ({ path, body }) => { if (isCommit(path)) { const args = JSON.parse(body); sent = { metrics: args.p_metrics, support: args.p_support }; } };
      await world.drain({ maxPairs: 1000 });
      const [kept] = await world.sql("select r.sha256, r.body, r.shared from rolling_catchup.retained_inputs r join rolling_catchup.units u using (unit_id) where u.player_id = $1 order by r.created_at desc limit 1", [CORRECTED.player]);
      const shared = await world.sql("select sha256, body from rolling_catchup.retained_shared where sha256 = any ($1)", [kept.shared]);
      // Every live table is gone: only the retained bodies can answer.
      lab.shim.before = async () => ({ status: 503, body: { message: "no live reads" } });
      const restore = quietProducerLogs();
      try {
        const raw = await replayInputs(unpackRecording(kept, shared), () => computePlayerRows(lab.producer,
          { playerId: CORRECTED.player, season: SEASON, startDate: CORRECTED.date, endDate: LAST_SERVED, deadlineAt: Date.now() + 60_000 }));
        const [replayed] = chunkByDate(raw, LAST_SERVED, 1000);
        const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
        expect([replayed.metrics.length, hash(replayed.metrics), hash(replayed.support)]).toEqual([sent!.metrics.length, hash(sent!.metrics), hash(sent!.support)]);
      } finally { restore(); }
      expect(() => unpackRecording({ ...kept, body: Buffer.concat([kept.body, Buffer.from("x")]) }, shared)).toThrow(/hash/);
    });

    it("keeps the inputs of a no-op unit too, and commits nothing without them", async () => {
      await scenario(6).mutate(world.db.owner);
      await world.drain();
      const [kept] = await world.sql("select r.recorder, r.git_sha, r.closure_sha, r.read_snapshot is not null as snapshot, u.rows_written as written from rolling_catchup.retained_inputs r join rolling_catchup.units u using (unit_id) where u.player_id = $1 order by r.created_at desc limit 1", [PLAYERS.bostonRegular]);
      expect(kept).toEqual({ recorder: "rolling-catchup-input-recorder-v2", git_sha: "a".repeat(40), closure_sha: "b".repeat(64), snapshot: true, written: 0 });
      const before = await world.pairs("true");
      await correct();
      lab.shim.before = async ({ path }) => (path.endsWith("rolling_catchup_retain_shared") ? { status: 500, body: { message: "store down" } } : undefined);
      expect((await world.tick()).telemetry).toMatchObject({ rowsWritten: 0 });
      expect(await world.pairs("true")).toEqual(before);
    });

    it("computes byte-identical rows with and without the input recorder", async () => {
      const request = { playerId: CORRECTED.player, season: SEASON, startDate: CORRECTED.date, endDate: LAST_SERVED, deadlineAt: Date.now() + 100_000 };
      const answers = () => lab.shim.requests.map(({ path, sha }) => `${path} ${sha}`).sort();
      const restore = quietProducerLogs();
      try {
        lab.shim.requests.length = 0;
        const plain = await computePlayerRows(lab.producer, request);
        const plainAnswers = answers();
        lab.shim.requests.length = 0;
        const { value, recording } = await recordInputs({ shared: new Map(), signal: new AbortController().signal }, () => computePlayerRows(lab.producer, request));
        expect(JSON.stringify(value)).toBe(JSON.stringify(plain));
        expect(answers()).toEqual(plainAnswers);
        // What was kept is what was answered, byte for byte.
        const kept = [...recording.own, ...recording.shared].map(([key, text]) => `${key} ${createHash("sha256").update(text).digest("hex")}`).sort();
        expect(kept).toEqual([...new Set(plainAnswers)]);
      } finally { restore(); }
    });
  });

  describe("independent review, 12-22", () => {
    const finish = async () => { await serve(world.db, LATER_DATES[1]); await world.drain(); await world.nextDay(); };
    /** The claim under test: when the queue says caught up, the stored rows equal a rebuild from empty. */
    const expectHonest = async () => {
      expect(await world.status()).toMatchObject({ caught_up: true, unresolved: 0, coverage: { status: "complete" } });
      const difference = await world.differenceFromRebuild();
      expect({ ...difference, different: difference.different.length }).toEqual({ ...NO_DIFFERENCE, different: 0 });
    };

    it("1a: shadow progress on a unit that ends deferred is replayed in write mode", async () => {
      await world.setMode("shadow");
      await correct();
      await world.drain({ mode: "shadow" });
      expect((await unit(CORRECTED.player)).state).toBe("deferred_k1");
      await world.setMode("write");
      await world.nextDay();
      await finish();
      await world.drain();
      await expectHonest();
    });

    it("1b: a full seed in shadow over damaged rows is repaired once writes are on", async () => {
      await world.close();
      world = await openWorld(lab, installed);
      await world.sql("alter table public.rolling_player_game_metrics disable trigger user; update public.rolling_player_game_metrics set hits_per_60_last5 = 77; alter table public.rolling_player_game_metrics enable trigger user");
      await world.seed();
      await world.setMode("shadow");
      await world.drain({ mode: "shadow" });
      await world.setMode("write");
      await world.nextDay();
      await finish();
      await world.drain();
      await expectHonest();
    });

    it("1c: a later change consumed by a held shadow tick does not hide the earlier shadow work", async () => {
      await serve(world.db, LATER_DATES[1]);
      await world.setMode("shadow");
      await correct();
      await world.drain({ mode: "shadow" });
      await world.sql("update public.nst_gamelog_as_counts set hits = hits + 1 where player_id = $1 and date_scraped = (select max(date) from public.wgo_skater_stats where player_id = $1)", [CORRECTED.player]);
      await world.sql("update public.projection_pipeline_state set status = 'pending' where operation_key = 'core_entity_freshness'");
      await world.tick({ mode: "shadow" });
      await world.sql("update public.projection_pipeline_state set status = 'complete'");
      await world.nextDay();
      await world.setMode("write");
      await world.drain();
      await expectHonest();
    });

    it("2: a restore reopens the work it undid", async () => {
      await finish();
      await correct();
      const ticks = await world.drain();
      await world.sql("select rolling_catchup.restore_preimages($1, 'test', 5000)", [ticks.map((tick) => tick.telemetry.runId)]);
      expect(await world.status()).toMatchObject({ caught_up: false });
      expect((await unit(CORRECTED.player))).toMatchObject({ state: "pending", from: CORRECTED.date });
      await world.nextDay();
      await world.drain();
      await expectHonest();
    });

    it("3a: a dead FORGE lease from an old scope does not hold the job", async () => {
      await world.sql("insert into public.projection_pipeline_state (pipeline_key, scope_key, operation_key, status, lease_owner, lease_expires_at) values ('rolling_forge_pipeline', 'daily_incremental:2026-11-01', 'projection_execution', 'running', 'dead', now() - interval '40 days')");
      await correct();
      expect((await world.tick()).telemetry.rowsWritten).toBeGreaterThan(0);
    });

    it("3b: work held for a whole day is an alarm, not a quiet skip", async () => {
      await world.sql("insert into public.ranking_publication_dispatches (season_id, target_date, mode, status, stage, finished_at) values (20262027, '2026-11-24', 'manual_pair', 'ambiguous', 'publish', now())");
      await correct();
      expect(await world.tick()).toMatchObject({ outcome: "skipped", telemetry: { stopReason: "gate:rankings" } });
      await world.nextDay();
      const alarm = await world.tick();
      expect(alarm).toMatchObject({ outcome: "failure", error: null, telemetry: { stopReason: "held_all_day:gate:rankings", caughtUp: false } });
      // It is an alarm, not a tick error: the breaker stays out of it and the job resumes when the gate opens.
      expect((await world.tick()).outcome).toBe("failure");
      await world.sql("update public.ranking_publication_dispatches set status = 'complete'");
      expect((await world.tick()).telemetry.rowsWritten).toBeGreaterThan(0);
    });

    it.each([["a later", "now()"], ["an earlier", "timestamptz '2026-12-01'"]])("4: a stale overwrite by another writer with %s stamp is found and repaired", async (_when, stamp) => {
      await finish();
      await world.sql(`create table public.stale_m as select * from public.rolling_player_game_metrics where player_id = ${CORRECTED.player}; create table public.stale_s as select * from public.rolling_player_metric_support_payloads where player_id = ${CORRECTED.player}`);
      await correct();
      await world.drain();
      await world.sql(`delete from public.rolling_player_game_metrics where player_id = ${CORRECTED.player}; delete from public.rolling_player_metric_support_payloads where player_id = ${CORRECTED.player};
        update public.stale_m set updated_at = ${stamp}; update public.stale_s set updated_at = ${stamp};
        insert into public.rolling_player_metric_support_payloads select * from public.stale_s; insert into public.rolling_player_game_metrics select * from public.stale_m`);
      await world.drain();
      expect((await world.sql("select reasons from rolling_catchup.units where player_id = $1 order by unit_id desc limit 1", [CORRECTED.player]))[0].reasons.join()).toMatch(/other_writer/);
      await expectHonest();
    });

    it("4: another writer deleting a pair is found too, and our own writes never are", async () => {
      await finish();
      await correct();
      await world.drain();
      const quiet = await world.tick();
      expect(quiet.telemetry).toMatchObject({ unitsClaimed: 0, otherWriterPlayers: 0 });
      await world.sql("delete from public.rolling_player_game_metrics where player_id = $1 and game_date = $2; ".replace("$1", String(CORRECTED.player)).replace("$2", `'${CORRECTED.date}'`) + `delete from public.rolling_player_metric_support_payloads where player_id = ${CORRECTED.player} and game_date = '${CORRECTED.date}'`);
      expect((await world.tick()).telemetry).toMatchObject({ otherWriterPlayers: 1, rowsWritten: 5 });
      await expectHonest();
    });

    it("4: a support row rewritten alone, by a writer that died before its metrics row, is found at the next tick", async () => {
      await finish();
      await world.sql(`update public.rolling_player_metric_support_payloads set support_payload = support_payload || '{"diagnostics": {"source": "stale"}}', updated_at = now() where player_id = ${CORRECTED.player} and game_date = '${CORRECTED.date}' and strength_state = 'pp'`);
      expect((await world.tick()).telemetry).toMatchObject({ otherWriterPlayers: 1, rowsWritten: 1 });
      await expectHonest();
    });

    it("4: a tick that ran out of time before the other-writer check never reports success", async () => {
      await finish();
      await world.sql("alter table public.rolling_player_metric_support_payloads disable trigger user");
      await world.sql(`update public.rolling_player_metric_support_payloads set updated_at = '2026-12-01' where player_id = ${CORRECTED.player} and game_date = '${CORRECTED.date}'`);
      await world.sql("alter table public.rolling_player_metric_support_payloads enable trigger user");
      const rushed = await world.tick({ claimMs: 0 });
      expect(rushed).toMatchObject({ outcome: "continued", telemetry: { caughtUp: false, stopReason: "budget" } });
      expect((await world.sql("select caught_up from rolling_catchup.daily_summary order by tick_day desc limit 1"))[0].caught_up).toBe(false);
      await world.sql("update public.projection_pipeline_state set status = 'pending' where operation_key = 'core_entity_freshness'");
      expect((await world.tick()).outcome).not.toBe("success"); // held before the check: also not a success
      await world.sql("update public.projection_pipeline_state set status = 'complete'");
      expect(await world.tick()).toMatchObject({ outcome: "success", telemetry: { otherWriterPlayers: 1, caughtUp: true } });
    });

    it("5: restore gets past conflicts however small its limit", async () => {
      await finish();
      await correct();
      const runs = (await world.drain()).map((tick) => tick.telemetry.runId);
      const total = (await world.sql("select count(*)::int as n from rolling_catchup.preimages where run_id = any ($1)", [runs]))[0].n;
      await world.sql(`alter table public.rolling_player_game_metrics disable trigger user;
        update public.rolling_player_game_metrics m set updated_at = now() from (select * from rolling_catchup.preimages where run_id = any (array['${runs.join("','")}']::uuid[]) order by id desc limit 5) p where p.player_id = m.player_id and p.game_date = m.game_date and p.strength_state = m.strength_state;
        alter table public.rolling_player_game_metrics enable trigger user`);
      let restored = 0, conflicts = 0, remaining = 1, calls = 0;
      while (remaining > 0 && calls < 50) {
        const [{ r }] = await world.sql("select rolling_catchup.restore_preimages($1, 'test', 5) as r", [runs]);
        restored += r.restored; conflicts += r.conflicts; remaining = r.remaining; calls += 1;
      }
      expect({ restored, conflicts, remaining }).toEqual({ restored: total - 5, conflicts: 5, remaining: 0 });
    });

    it("8: a finished unit keeps no claim fingerprints, and old finished units are pruned", async () => {
      await finish();
      const held = "select count(*)::int as n from rolling_catchup.claim_fingerprints";
      expect(await world.sql(held)).toEqual([{ n: 0 }]);
      await world.sql("update rolling_catchup.units set completed_at = now() - interval '36 days' where state in ('done', 'skipped_noop')");
      await world.tick();
      expect(await world.sql("select count(*)::int as n from rolling_catchup.units where state in ('done', 'skipped_noop')")).toEqual([{ n: 0 }]);
    });

    it("9: killed ticks are recorded as failures, shown in the summary, and trip the breaker", async () => {
      const kill = async () => {
        const [{ r }] = await world.sql("select public.rolling_catchup_begin_tick(gen_random_uuid(), 'write', $1, 240, 'x', 'y') as r", [SEASON]);
        await world.sql("update rolling_catchup.runner set lease_expires_at = now() - interval '1 second'");
        return r;
      };
      expect((await kill()).started).toBe(true);
      expect((await kill()).started).toBe(true);
      expect(await kill()).toMatchObject({ started: false, reason: "circuit_breaker" });
      expect(await world.sql("select ticks::int, failed_ticks::int, killed_ticks::int, caught_up, coverage from rolling_catchup.daily_summary order by tick_day desc limit 1")).toEqual([{ ticks: 2, failed_ticks: 2, killed_ticks: 2, caught_up: false, coverage: "unknown" }]);
    });

    it("B: an import that lands while a tick finishes makes it continued, and the next tick runs at once", async () => {
      await finish();
      let landed = false;
      lab.shim.before = async ({ path }) => { if (path.endsWith("rolling_catchup_finish_tick") && !landed) { landed = true; await correct(); } };
      const tick = await world.tick();
      lab.shim.before = null;
      expect(tick).toMatchObject({ outcome: "continued", error: null, telemetry: { stopReason: "changed_while_finishing", caughtUp: false } });
      expect((await world.sql("select outcome, stop_reason, telemetry->>'stopReason' as told, (select run_id from rolling_catchup.runner) as runner from rolling_catchup.ticks where run_id = $1", [tick.telemetry.runId]))[0])
        .toEqual({ outcome: "continued", stop_reason: "changed_while_finishing", told: "changed_while_finishing", runner: null });
      expect(await world.tick()).toMatchObject({ outcome: "success", telemetry: { killedTicks: 0 } });
      await expectHonest();
    });

    it("B: a capture failure that lands there makes it a failure, not continued", async () => {
      await finish();
      let landed = false;
      lab.shim.before = async ({ path }) => { if (path.endsWith("rolling_catchup_finish_tick") && !landed) { landed = true; await world.sql("insert into rolling_catchup.missed_work (source, op) values ('games', 'update')"); } };
      expect(await world.tick()).toMatchObject({ outcome: "failure", error: null, telemetry: { stopReason: "coverage_degraded", coverage: "degraded" } });
      lab.shim.before = null;
      expect((await world.tick()).outcome).toBe("success");
    });

    it("C: a failed unit is an alarm every tick until somebody retries it", async () => {
      await finish();
      await correct();
      lab.shim.before = async ({ path }) => (isCommit(path) ? { status: 503, body: { message: "outage" } } : undefined);
      await world.tick();
      await world.nextDay();
      await world.tick();
      lab.shim.before = null;
      expect((await unit(CORRECTED.player)).state).toBe("failed");
      await world.nextDay();
      for (let index = 0; index < 2; index += 1) expect(await world.tick()).toMatchObject({ outcome: "failure", error: null, telemetry: { stopReason: "failed_units:1", unitsFailedState: 1, caughtUp: false } });
      const role = await world.db.connect("authenticator");
      await role.query("set role service_role");
      await expect(role.query("select public.rolling_catchup_retry_failed($1, ' ', null)", [SEASON])).rejects.toThrow(/operator/);
      expect((await role.query("select public.rolling_catchup_retry_failed($1, 'test', array[1]::bigint[]) as n", [SEASON])).rows[0].n).toBe(0);
      expect((await role.query("select public.rolling_catchup_retry_failed($1, 'test', null) as n", [SEASON])).rows[0].n).toBe(1);
      await role.end();
      expect(await unit(CORRECTED.player)).toMatchObject({ state: "pending", errors: 0, reasons: expect.arrayContaining(["retried:test"]) });
      expect((await world.tick()).outcome).toBe("success");
      await expectHonest();
    });

    it("E: a killed last tick of the day is an alarm at the next day's first tick, once", async () => {
      await finish();
      await world.sql("select public.rolling_catchup_begin_tick(gen_random_uuid(), 'write', $1, 240, 'x', 'y')", [SEASON]);
      await world.nextDay();
      await world.sql("update rolling_catchup.runner set lease_expires_at = now() - interval '1 second'");
      expect(await world.tick()).toMatchObject({ outcome: "failure", error: null, telemetry: { stopReason: "previous_tick_killed:1", killedTicks: 1, caughtUp: true } });
      expect(await world.tick()).toMatchObject({ outcome: "success", telemetry: { killedTicks: 0 } });
      expect(await world.sql("select killed_ticks::int as n from rolling_catchup.daily_summary order by tick_day desc")).toEqual(expect.arrayContaining([{ n: 1 }]));
    });

    it("E: a kill found by a tick that is itself refused still raises the alarm", async () => {
      const kill = async () => { await world.sql("select public.rolling_catchup_begin_tick(gen_random_uuid(), 'write', $1, 240, 'x', 'y')", [SEASON]); await world.sql("update rolling_catchup.runner set lease_expires_at = now() - interval '1 second'"); };
      await kill(); await kill();
      expect(await world.tick()).toMatchObject({ outcome: "failure", error: null, telemetry: { stopReason: "circuit_breaker:previous_tick_killed:1", unitsClaimed: 0 } });
      expect(await world.tick()).toMatchObject({ outcome: "skipped", telemetry: { stopReason: "circuit_breaker" } });
    });

    it("third 1: a tick already recorded as killed is told so when it finishes late, never success", async () => {
      await finish();
      let other: Awaited<ReturnType<World["tick"]>> | null = null;
      lab.shim.before = async ({ path }) => {
        if (!path.endsWith("rolling_catchup_finish_tick") || other) return;
        lab.shim.before = null;
        await world.sql("update rolling_catchup.runner set lease_expires_at = now() - interval '1 second'");
        other = await world.tick();
      };
      const late = await world.tick();
      expect(other!).toMatchObject({ outcome: "failure", telemetry: { stopReason: "previous_tick_killed:1" } });
      expect(late).toMatchObject({ outcome: "failure", telemetry: { stopReason: "killed", caughtUp: false } });
      expect((await world.sql("select outcome, stop_reason from rolling_catchup.ticks where run_id = $1", [late.telemetry.runId]))[0]).toEqual({ outcome: "failure", stop_reason: "killed" });
    });

    it("third 1: finishing twice gives the same answer, and an unknown run is not a success", async () => {
      await finish();
      const tick = await world.tick();
      const again = async (run: string) => (await world.sql("select public.rolling_catchup_finish_tick($1, $2, 'success', 'caught_up', null, '{}') as r", [run, SEASON]))[0].r;
      expect(await again(tick.telemetry.runId)).toMatchObject({ caught_up: true, recorded: { outcome: "success", stopReason: "caught_up" } });
      await correct();
      expect(await again(tick.telemetry.runId)).toMatchObject({ recorded: { outcome: "success", stopReason: "caught_up" } }); // what that tick was, not what is true now
      expect(await again(randomUUID())).toMatchObject({ caught_up: false, recorded: { outcome: "failure", stopReason: "unknown_run" } });
    });

    it("third 2: a killed tick stays in the reason beside a failed player, a coverage alarm or an error", async () => {
      await finish();
      const kill = async () => {
        await world.sql("select public.rolling_catchup_begin_tick(gen_random_uuid(), 'write', $1, 240, 'x', 'y')", [SEASON]);
        await world.sql("update rolling_catchup.runner set lease_expires_at = now() - interval '1 second'");
      };
      await correct();
      lab.shim.before = async ({ path }) => (isCommit(path) ? { status: 503, body: { message: "outage" } } : undefined);
      await world.tick();
      await world.nextDay();
      await world.tick();
      lab.shim.before = null;
      await world.nextDay();
      await kill();
      expect((await world.tick()).telemetry.stopReason).toBe("failed_units:1:previous_tick_killed:1");
      await kill();
      lab.shim.before = async ({ path }) => (path.endsWith("rolling_catchup_claim") ? { status: 500, body: { message: "down" } } : undefined);
      expect(await world.tick()).toMatchObject({ error: expect.stringContaining("down"), telemetry: { stopReason: "error:failed_units:1:previous_tick_killed:1" } });
      lab.shim.before = null;
      await world.nextDay();
      await kill();
      await world.sql("alter table public.games disable trigger rolling_catchup_capture_update");
      expect((await world.tick()).telemetry.stopReason).toBe("coverage_unknown:failed_units:1:previous_tick_killed:1");
    });

    it("12: triggers switched off and on again between ticks force a full reconciliation at the next tick", async () => {
      await finish();
      await world.sql("alter table public.nst_gamelog_as_counts disable trigger user");
      await correct();
      await world.sql("alter table public.nst_gamelog_as_counts enable trigger user");
      const [tick] = await world.drain();
      expect(tick).toMatchObject({ outcome: "success", telemetry: { sweepMismatched: 1 } }); // found and repaired in that tick
      await expectHonest();
    });
  });

  it("reads only tables and columns the triggers watch (FR-1 pin)", async () => {
    const enabled = process.env.PP_SHARE_SERVING_ENABLED;
    process.env.PP_SHARE_SERVING_ENABLED = "true";
    try {
      lab.shim.requests.length = 0;
      await correct();
      await world.drain();
    } finally { if (enabled === undefined) delete process.env.PP_SHARE_SERVING_ENABLED; else process.env.PP_SHARE_SERVING_ENABLED = enabled; }
    const watched = new Map((await world.sql<{ table_name: string; columns: string[] }>("select table_name, columns from rolling_catchup.watched_tables")).map((row) => [row.table_name, row.columns]));
    const read = new Set<string>();
    for (const request of lab.shim.requests.filter((item) => item.method === "GET")) {
      const url = new URL(request.path, "http://x");
      const table = decodeURIComponent(url.pathname.split("/").at(-1)!);
      read.add(table);
      expect(watched.has(table), `${table} is read but not captured`).toBe(true);
      for (const column of url.searchParams.get("select")!.split(",").map((item) => item.trim())) {
        // computed_at is selected for display only: ppClockVerdict never uses it, and every rebuild changes it.
        if (table === "pp_team_game_clock" && column === "computed_at") continue;
        expect(watched.get(table), `${table}.${column} is read but not watched`).toContain(column);
      }
    }
    // Everything watched is read, except players: the unit list replaces the producer's own player listing.
    expect([...watched.keys()].filter((table) => !read.has(table))).toEqual(["players"]);
  });

  it("gives service_role the tick functions and nothing else; anon and authenticated get nothing", async () => {
    const rows = await world.sql(`select r.role, p.pronamespace::regnamespace::text as schema, p.proname as name, has_function_privilege(r.role, p.oid, 'execute') as ok
      from (values ('anon'), ('authenticated'), ('service_role')) r(role) cross join pg_proc p where p.proname like 'rolling\\_catchup\\_%' and p.pronamespace = 'public'::regnamespace or p.pronamespace = 'rolling_catchup'::regnamespace`);
    expect(rows.filter((row) => row.ok && row.role !== "service_role")).toEqual([]);
    expect(rows.filter((row) => row.ok && row.schema === "rolling_catchup")).toEqual([]);
    expect(rows.filter((row) => row.ok).map((row) => row.name).sort()).toEqual(["begin_tick", "check_outputs", "claim", "commit", "consume_changes", "fail", "finish_tick", "prune", "release", "retain_shared", "retry_failed", "status", "sweep"].map((name) => `rolling_catchup_${name}`));
    const role = await world.db.connect("authenticator");
    await role.query("set role service_role");
    for (const statement of ["select * from rolling_catchup.units", "select rolling_catchup.set_mode('write', 'x')", "select nextval('rolling_catchup.capture_double_failure_seq')"]) await expect(role.query(statement)).rejects.toMatchObject({ code: "42501" });
    await role.end();
  });

  it("reports every telemetry field on every tick, never null", async () => {
    await correct();
    for (const tick of [await world.tick({ claimMs: 0 }), await world.tick(), await world.tick({ mode: "shadow" })]) {
      const [stored] = await world.sql("select telemetry, outcome from rolling_catchup.ticks where run_id = $1", [tick.telemetry.runId]);
      for (const [field, value] of Object.entries(tick.telemetry)) expect(value, field).not.toBeNull();
      expect(Object.values(tick.telemetry)).not.toContain(undefined);
      if (tick.outcome !== "skipped") expect(Object.keys(stored.telemetry).sort()).toEqual(Object.keys(tick.telemetry).sort());
    }
    const [day] = await world.sql("select ticks::int, caught_up, coverage from rolling_catchup.daily_summary order by tick_day desc limit 1");
    expect(day).toMatchObject({ coverage: "complete", caught_up: false });
  });

  it("answers a commit from a run that never began as stale", async () => {
    const [{ r }] = await world.sql("select public.rolling_catchup_commit($1, 1, 1, '2026-11-01', '[]', '[]', now() + interval '1 minute', null) as r", [randomUUID()]);
    expect(r).toEqual({ outcome: "stale_commit_rejected" });
  });
});
