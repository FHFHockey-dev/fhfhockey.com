// Drives one post through the real path: poller mapping and store, processor route, review sync and News job, page readers.
import { vi } from "vitest";
import * as fx from "../../../../supabase/functions/x-timeline-poll/fxtwitter";
import { storeAndEnqueue } from "../../../../supabase/functions/_shared/xTimelineStore";
import { arrivesAt, fxStatus, world, type Post } from "./world";

export type Handlers = { process: any; news: any; projected: any; fetchNews: (args: any) => Promise<any[]>; use: (db: any) => void; captured: () => any[]; remainsOutSince: (value: string) => void };
const response = () => { const res: any = { statusCode: 200, body: null, headersSent: false, setHeader: () => res, status: (code: number) => { res.statusCode = code; return res; },
  json: (body: unknown) => { res.body = body; return res; }, end: () => res }; return res; };

/** Poller mapping, store and queue. `switchedAt` null leaves the post in the store alone. */
export async function receive(item: Post, db: any, switchedAt: string | null = "2026-12-06T12:00:00.000Z") {
  const at = arrivesAt(item);
  vi.setSystemTime(new Date(at));
  const account = fx.POLLED_ACCOUNTS.find(entry => entry.handle === item.account)!;
  const rows = fx.mapFxProfileFeed(account, { code: 200, results: [fxStatus(item)] });
  // The two clocks the database sets itself.
  const stamping = { rpc: db.rpc, from: (table: string) => { const q = db.from(table), upsert = q.upsert;
    q.upsert = (values: any[], options: any) => upsert(values.map(row => ({ ...(table === "x_timeline_shadow_posts" ? { first_seen_at: at } : { received_at: at }), ...row })), options); return q; } };
  const stored = await storeAndEnqueue(stamping as any, fx as any, account, rows, switchedAt);
  if (!stored.ok || (switchedAt && stored.enqueued !== 1)) throw new Error(`not queued: ${JSON.stringify(stored)}`);
  return account;
}
export async function processQueue(h: Handlers, account: { sourceKey: string; sourceGroup: string }, date = "2026-12-28") {
  const res = response();
  await h.process({ method: "POST", headers: {}, query: { sourceKey: account.sourceKey, sourceGroup: account.sourceGroup, date, limit: "5", currentDayOnly: "true" } }, res);
  if (res.statusCode !== 200) throw new Error(`processor: ${JSON.stringify(res.body)}`);
}

export async function drive(items: Post[], h: Handlers, db = world()) {
  h.use(db);
  for (const item of items) await processQueue(h, await receive(item, db));
  vi.setSystemTime(new Date(Date.now() + 10 * 60_000));
  const res = response();
  await h.news({ method: "GET", headers: { host: "fhfhockey.com" }, query: { limit: "300", daysBack: "14", perSourceLimit: "500", dryRun: "false" } }, res);
  if (res.statusCode !== 200) throw new Error(`news: ${JSON.stringify(res.body)}`);
  const cards = await h.fetchNews({ supabase: db, status: "published", limit: 150 });
  const of = (item: Post) => ({
    event: db.tables.line_source_ifttt_events!.find(row => row.tweet_id === item.originalId),
    snapshot: db.tables.line_source_snapshots!.find(row => row.tweet_id === item.originalId),
    report: (db.tables.tweet_projection_reports ?? []).find(row => row.payload.text.includes(item.body.slice(0, 40)))?.payload,
    stored: (db.tables.news_feed_items ?? []).find(row => row.source_tweet_id === item.originalId),
    card: cards.find(card => card.blurb.includes(item.body.replace(/\s+/g, " ").slice(0, 25))),
  });
  return { db, cards, of };
}
export async function linesPage(h: Handlers, teamId: number) {
  const res = response();
  await h.projected({ method: "GET", headers: {}, query: { teamId: String(teamId) } }, res);
  return res;
}
