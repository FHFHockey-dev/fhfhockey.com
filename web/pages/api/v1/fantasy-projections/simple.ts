import type { NextApiRequest, NextApiResponse } from "next";

import {
  PROJECTIONS_NOT_PUBLISHED_MESSAGE,
  PROJECTIONS_UNAVAILABLE_MESSAGE,
} from "lib/fantasy-projections/publicMessages";
import { loadSimpleMix } from "lib/fantasy-projections/simpleMixQueries";
import { playerForecastRuntimeBoundary } from "lib/player-forecasts/runtimeSafety";
import { getServiceRoleClient } from "lib/supabase/server";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ success: false, message: "Method not allowed." });
  }
  const boundary = playerForecastRuntimeBoundary();
  if (!boundary.allowed) {
    return res.status(503).json({ success: false, message: boundary.message });
  }
  try {
    const payload = await loadSimpleMix(getServiceRoleClient());
    if (!payload) {
      return res.status(404).json({ success: false, message: PROJECTIONS_NOT_PUBLISHED_MESSAGE });
    }
    if (payload.withoutTeam > 0) {
      console.warn(`fantasy-projections/simple: ${payload.withoutTeam} skaters left out without a clear team`);
    }
    if (payload.partlyRefreshed) {
      console.warn("fantasy-projections/simple: many skaters have older totals than the last refresh");
    }
    // The totals change once a night.
    res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=3600");
    return res.json({ success: true, ...payload });
  } catch (error) {
    console.error("fantasy-projections/simple failed", error);
    return res.status(500).json({ success: false, message: PROJECTIONS_UNAVAILABLE_MESSAGE });
  }
}
