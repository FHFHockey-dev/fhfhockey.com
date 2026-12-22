import type { NextApiRequest, NextApiResponse } from "next";

import Fetch from "lib/cors-fetch";
import { parseLiveScores, type LiveScore } from "lib/homepageLiveScores";

type Body = { updatedAt: string; games: LiveScore[] } | { error: string };

const isDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(`${value}T00:00:00Z`).toJSON()?.startsWith(value) === true;

/**
 * Scores for one date, polled by every open homepage while games are live. One NHL
 * call covers the slate and the shared cache keeps it to about one a minute per
 * region. No stale-while-revalidate: an answer is never over a minute old.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse<Body>) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const { date } = req.query;
  if (!isDate(date)) return res.status(400).json({ error: "A date like 2026-12-21 is required" });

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
