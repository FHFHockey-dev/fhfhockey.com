import type { NextApiRequest, NextApiResponse } from "next";
import { invokedByCron } from "utils/adminOnlyMiddleware";
import { runRebaselineRankingPairCatchUp } from "lib/rankings/dailyPublicationDispatch";

// K1 one-time re-baseline, step A-R5: one manual Rankings pair for the cutoff
// recorded in ranking_readiness_rebaseline. Not scheduled. Each invocation
// needs its own approval; the recorded row and the served date make a second
// publish impossible.
const RUN_BUDGET_MS = 230_000; // under the 240 s function cap

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!invokedByCron(req.headers.authorization ?? "")) {
    return res.status(401).json({ error: "Unauthorized." });
  }
  const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
  const keys = [...Object.keys(req.query), ...Object.keys(body)];
  const date = body.date ?? req.query.date;
  if (keys.some(key => key !== "date") || keys.length !== 1 || typeof date !== "string") {
    return res.status(400).json({ error: "The re-baseline pair takes exactly one date." });
  }
  try {
    const result = await runRebaselineRankingPairCatchUp({ date, deadline: Date.now() + RUN_BUDGET_MS });
    const failed = result.status === "ambiguous" || result.status === "failed";
    return res.status(failed ? 503 : 200).json(result);
  } catch {
    // A missing terminal receipt can mean the RPC committed without a response.
    // The durable manual_pair claim prevents an automatic replay of the writes.
    return res.status(503).json({ error: "Rankings re-baseline dispatch unavailable. Check the durable run receipt." });
  }
}
