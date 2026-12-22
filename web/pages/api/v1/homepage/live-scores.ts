import type { NextApiRequest, NextApiResponse } from "next";

import Fetch from "lib/cors-fetch";
import { isLiveSlateDate, parseLiveScores, type LiveScore } from "lib/homepageLiveScores";

type Scores = { updatedAt: string; games: LiveScore[] };

const FRESH_MS = 60_000;
/**
 * One NHL read per date at a time, kept for a minute. This covers requests that reach
 * the same running copy of the function; other copies and regions make their own.
 * Failures and empty answers are shared while in flight but never kept.
 */
const reads = new Map<string, { startedAt: number; scores: Promise<Scores | null> }>();

async function readScores(date: string, startedAt: number): Promise<Scores | null> {
  try {
    const response = await Fetch(`https://api-web.nhle.com/v1/score/${date}`, {
      signal: AbortSignal.timeout(8_000),
    });
    const games = response.ok ? parseLiveScores(await response.json()) : null;
    return games && { updatedAt: new Date(startedAt).toISOString(), games };
  } catch {
    return null;
  }
}

function sharedScores(date: string, now: number) {
  for (const [key, held] of reads) {
    if (now - held.startedAt >= FRESH_MS || now < held.startedAt) reads.delete(key);
  }
  let read = reads.get(date);
  if (!read) {
    const started = { startedAt: now, scores: readScores(date, now) };
    read = started;
    reads.set(date, started);
    void started.scores.then((scores) => {
      if (!scores?.games.length && reads.get(date) === started) reads.delete(date);
    });
  }
  return read;
}

/**
 * Scores for one date, polled by every open homepage while games are live. One NHL
 * call covers the slate, and the shared cache holds it until a minute after that call.
 * No stale-while-revalidate: an answer is never over a minute old. Only the two dates
 * that can hold a live game, and no other parameter, reach the NHL, so varied URLs
 * can't go round the cache.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse<Scores | { error: string }>) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const { date } = req.query;
  const now = Date.now();
  if (typeof date !== "string" || Object.keys(req.query).length !== 1 || !isLiveSlateDate(date, now)) {
    return res.status(400).json({ error: "Live scores cover today and yesterday (Eastern) only" });
  }

  const read = sharedScores(date, now);
  const scores = await read.scores;
  if (!scores) return res.status(502).json({ error: "Error fetching scores" });
  const secondsLeft = Math.floor((read.startedAt + FRESH_MS - Date.now()) / 1000);
  if (scores.games.length > 0 && secondsLeft > 0) {
    res.setHeader("Cache-Control", `public, max-age=0, s-maxage=${secondsLeft}`);
  }
  return res.status(200).json(scores);
}
