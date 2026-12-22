import type { NextApiRequest, NextApiResponse } from "next";

import Fetch from "lib/cors-fetch";
import { isLiveSlateDate, parseLiveScores, type LiveScore } from "lib/homepageLiveScores";

type Body = { updatedAt: string; games: LiveScore[] } | { error: string };

/**
 * Scores for one date, polled by every open homepage while games are live. One NHL
 * call covers the slate and the shared cache keeps it to about one a minute per
 * region. No stale-while-revalidate: an answer is never over a minute old. Only the
 * two dates that can hold a live game, and no other parameter, reach the NHL, so
 * varied URLs can't go round the cache.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse<Body>) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const { date } = req.query;
  if (typeof date !== "string" || Object.keys(req.query).length !== 1 || !isLiveSlateDate(date, Date.now())) {
    return res.status(400).json({ error: "Live scores cover today and yesterday (Eastern) only" });
  }

  try {
    const updatedAt = new Date().toISOString();
    const response = await Fetch(`https://api-web.nhle.com/v1/score/${date}`, {
      signal: AbortSignal.timeout(8_000),
    });
    const games = response.ok ? parseLiveScores(await response.json()) : null;
    if (!games) return res.status(502).json({ error: "Error fetching scores" });
    if (games.length > 0) res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60");
    return res.status(200).json({ updatedAt, games });
  } catch {
    return res.status(502).json({ error: "Error fetching scores" });
  }
}
