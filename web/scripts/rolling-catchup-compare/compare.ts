/**
 * PRD 8.1a on the offline fixture: the catch-up, a job 278 replay and a rebuild from empty, on the same inputs.
 * The job 278 replay is its R5 behaviour: the bare 14-day window, players in id order, a runtime budget, no cursor
 * consumed. The fixture's budget is a number of players, because 25 fixture players finish long before 180 s.
 * Local only. What cannot be measured here is printed as "unknown".
 *   npx vite-node --config vitest.config.mts scripts/rolling-catchup-compare/compare.ts <receipt.json>
 */
import { writeFileSync } from "node:fs";
import { LAST_SERVED, SEASON } from "../../lib/rollingCatchup/__fixtures__/fixtureSeason";
import { quietProducerLogs } from "../../lib/rollingCatchup/__fixtures__/producer";
import { comparePairs, readPairs, rebuildFromEmpty, type PairSnapshot } from "../../lib/rollingCatchup/__fixtures__/reference";
import { INPUT_SCENARIOS } from "../../lib/rollingCatchup/__fixtures__/scenarios";
import { openLab, openWorld, prepareInstalled, prepareSettled, SERVED, type World } from "../../lib/rollingCatchup/__fixtures__/world";

const FOURTEEN_DAYS_BACK = new Date(Date.parse(`${LAST_SERVED}T00:00:00Z`) - 14 * 86_400_000).toISOString().slice(0, 10);

async function main() {
  const lab = await openLab();
  try {
    const settled = await prepareSettled(lab, await prepareInstalled(lab, true));
    const quiet = async <T,>(work: () => Promise<T>) => { const restore = quietProducerLogs(); try { return await work(); } finally { restore(); } };
    const measure = async (name: string, work: (world: World) => Promise<Record<string, unknown>>) => {
      const world = await openWorld(lab, settled);
      for (const scenario of INPUT_SCENARIOS) await scenario.mutate(world.db.owner);
      const before = await world.pairs();
      const statistics = async () => (await world.sql("select sum(seq_tup_read + coalesce(idx_tup_fetch, 0))::bigint as read, sum(n_tup_ins + n_tup_upd + n_tup_del)::bigint as written from pg_stat_user_tables where schemaname in ('public', 'rolling_catchup')"))[0];
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const first = await statistics();
      lab.shim.requests.length = 0;
      const started = performance.now();
      const extra = await work(world);
      const runtimeMs = Math.round(performance.now() - started);
      const requests = [...lab.shim.requests];
      await new Promise((resolve) => setTimeout(resolve, 1500)); // backends flush their counters within a second
      const rows = await statistics();
      const after = await world.pairs();
      return { name, before, after, world, row: { name, runtimeMs, requests: requests.length, responseBytes: requests.reduce((sum, item) => sum + item.bytes, 0),
        databaseMsThroughShim: Math.round(requests.reduce((sum, item) => sum + item.ms, 0)), tableRowsRead: Number(rows.read) - Number(first.read), tableRowsWritten: Number(rows.written) - Number(first.written),
        slowestCommitMs: Math.round(Math.max(0, ...requests.filter((item) => item.path.endsWith("rolling_catchup_commit")).map((item) => item.ms))), ...extra } };
    };
    const rewritten = (before: PairSnapshot, after: PairSnapshot) => {
      let changed = 0, restamped = 0;
      for (const [key, pair] of after) {
        const old = before.get(key);
        if (!old || old.metrics !== pair.metrics || old.support !== pair.support) changed += 1;
        else if (old.metricsStamp !== pair.metricsStamp) restamped += 1;
      }
      return { pairsChangedInValue: changed, pairsRestampedUnchanged: restamped, pairsDeleted: [...before.keys()].filter((key) => !after.has(key)).length };
    };
    const catchup = await measure("catch-up, all ticks", async (world) => {
      const ticks = await world.drain();
      const sum = (field: "rowsNoop" | "playersProcessed") => ticks.reduce((total, tick) => total + tick.telemetry[field], 0);
      return { ticks: ticks.length, pairsNoop: sum("rowsNoop"), playersProcessed: sum("playersProcessed"), playersRemainingRunnable: 0 };
    });
    const replay = (maxPlayers?: number) => measure(maxPlayers ? `job 278 replay, stopped after ${maxPlayers} players` : "job 278 replay, never stopped by its budget", async () => {
      const summary = await quiet(() => lab.producer.main({ startDate: FOURTEEN_DAYS_BACK, endDate: LAST_SERVED, maxPlayers, skipDiagnostics: true, playerConcurrency: 4, writer: { tag: "maintenance", runId: "278" } }));
      return { ticks: 1, pairsNoop: "unknown", playersProcessed: summary.processedPlayers, playersRemainingRunnable: summary.remainingPlayerCount };
    });
    const runs = [catchup, await replay(), await replay(12), await measure("rebuild from empty", async (world) => { await quiet(() => rebuildFromEmpty(lab.producer, world.db.owner, SEASON)); return { ticks: 1, pairsNoop: 0, playersProcessed: 25, playersRemainingRunnable: 0 }; })];
    const reference = runs.at(-1)!.after;
    const report = runs.map((run) => {
      const difference = comparePairs(run.after, reference);
      const wrong = new Set([...difference.missing, ...difference.different, ...difference.extra]);
      return { ...run.row, pairsCorrect: reference.size - difference.missing.length - difference.different.length, pairsInReference: reference.size, keysLeftStaleOrOrphaned: wrong.size, ...rewritten(run.before, run.after) };
    });
    // FR-29 cost: what one unit's retained inputs weigh.
    const retained = await catchup.world.sql("select count(*)::int as units, round(avg(length(body)))::int as mean_bytes, max(length(body)) as max_bytes, (select round(avg(n))::int from (select count(*) as n from public.wgo_skater_stats group by player_id) g) as career_games, (select count(*)::int from rolling_catchup.retained_shared) as shared_parts, (select round(avg(length(body)))::int from rolling_catchup.retained_shared) as shared_mean_bytes from rolling_catchup.retained_inputs");
    const log = await catchup.world.sql("select count(*)::int as rows, pg_total_relation_size('rolling_catchup.change_log')::bigint as bytes from rolling_catchup.change_log");
    console.table(report.map(({ name, pairsCorrect, pairsInReference, keysLeftStaleOrOrphaned, pairsChangedInValue, pairsRestampedUnchanged, pairsDeleted, requests, runtimeMs }) => ({ name, correct: `${pairsCorrect}/${pairsInReference}`, stale: keysLeftStaleOrOrphaned, changed: pairsChangedInValue, restamped: pairsRestampedUnchanged, deleted: pairsDeleted, requests, runtimeMs })));
    const receipt = { fixture: "25 skaters, scenarios 1-6, 8, 9 together, stamp triggers applied", window278: [FOURTEEN_DAYS_BACK, LAST_SERVED], servedRows: SERVED, report, retained: retained[0], changeLog: log[0], unknown: ["hosted database time", "function CPU", "hosted latency", "job 278 no-op count"] };
    if (process.argv.at(-1)?.endsWith(".json")) writeFileSync(process.argv.at(-1)!, `${JSON.stringify(receipt, null, 2)}\n`);
    console.log(JSON.stringify(receipt.retained), JSON.stringify(receipt.changeLog));
  } finally { await lab.stop(); }
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
