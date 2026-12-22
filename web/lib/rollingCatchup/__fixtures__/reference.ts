// PRD E-1: the reference is a rebuild from empty by the producer's own writer, compared by key set and content.
import type { Client, Pool } from "pg";
import { quietProducerLogs } from "./producer";

type Producer = typeof import("lib/supabase/Upserts/fetchRollingPlayerAverages");
export type PairSnapshot = Map<string, { metrics: string | null; support: string | null; metricsStamp: string | null; supportStamp: string | null }>;

export async function rebuildFromEmpty(producer: Producer, db: Client | Pool, season?: number): Promise<void> {
  await db.query("truncate public.rolling_player_game_metrics, public.rolling_player_metric_support_payloads");
  await runProducerWriter(producer, { season });
}

export async function runProducerWriter(producer: Producer, options: Parameters<Producer["main"]>[0]): Promise<void> {
  const restore = quietProducerLogs();
  try { await producer.main({ playerConcurrency: 6, upsertConcurrency: 4, skipDiagnostics: true, ...options }); } finally { restore(); }
}

/** Every stored pair: a content hash per table over every column except updated_at, and both stamps. */
export async function readPairs(db: Client | Pool, where = "true"): Promise<PairSnapshot> {
  const { rows } = await db.query(`
    select coalesce(m.player_id, s.player_id) || '|' || coalesce(m.game_date, s.game_date) || '|' || coalesce(m.strength_state, s.strength_state) as key,
      md5((to_jsonb(m) - 'updated_at')::text) as metrics, md5((to_jsonb(s) - 'updated_at')::text) as support,
      m.updated_at::text as "metricsStamp", s.updated_at::text as "supportStamp"
    from (select * from public.rolling_player_game_metrics where ${where}) m
    full join (select * from public.rolling_player_metric_support_payloads where ${where}) s using (player_id, game_date, strength_state)
    order by 1`);
  return new Map(rows.map(({ key, ...pair }) => [key, pair]));
}

export type PairDifference = { missing: string[]; extra: string[]; different: string[]; halfPairs: string[]; splitStamps: string[] };

/** What separates `actual` from `reference`: keys, content, half pairs and pairs whose two stamps differ. */
export function comparePairs(actual: PairSnapshot, reference: PairSnapshot): PairDifference {
  const result: PairDifference = { missing: [], extra: [], different: [], halfPairs: [], splitStamps: [] };
  for (const [key, pair] of reference) {
    const found = actual.get(key);
    if (!found) result.missing.push(key);
    else if (found.metrics !== pair.metrics || found.support !== pair.support) result.different.push(key);
  }
  for (const [key, pair] of actual) {
    if (!reference.has(key)) result.extra.push(key);
    if (pair.metrics === null || pair.support === null) result.halfPairs.push(key);
    else if (pair.metricsStamp !== pair.supportStamp) result.splitStamps.push(key);
  }
  return result;
}

export const NO_DIFFERENCE: PairDifference = { missing: [], extra: [], different: [], halfPairs: [], splitStamps: [] };

/** One stored pair with its payload fields merged, for field-level expectations. */
export async function readPair(db: Client | Pool, player: number, date: string, strength: string): Promise<Record<string, unknown>> {
  const { rows } = await db.query(`select to_jsonb(m) || coalesce(s.support_payload->'historicalCompatibility', '{}') || jsonb_build_object('windowCountSupport', s.support_payload->'windowCountSupport') as pair
    from public.rolling_player_game_metrics m join public.rolling_player_metric_support_payloads s using (player_id, game_date, strength_state)
    where player_id = $1 and game_date = $2 and strength_state = $3`, [player, date, strength]);
  if (!rows[0]) throw new Error(`No stored pair ${player} ${date} ${strength}`);
  const { updated_at: _stamp, ...pair } = rows[0].pair;
  return pair;
}
