import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextApiResponse } from "next";

import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import {
  buildSkaterCompositeRatingRows,
  publishSkaterCompositeRatingRows,
  RankingsNotCompleteError,
  type SkaterCompositeBuildRequest,
} from "lib/rankings/skaterCompositeWriter";
import { RankingDispatchConflict, withManualRankingDispatch } from "lib/rankings/publicationDispatchLedger";
import { RankingPublicationTableMissingError } from "lib/rankings/rankingPublications";
import type { ContextualRankingPeerGroupType } from "lib/rankings/rankingCalculator";
import type {
  ContextualRankingsDeploymentFilter,
  ContextualRankingsPositionFilter,
} from "lib/rankings/rankingTypes";
import type { Database } from "lib/supabase/database-generated.types";
import adminOnly from "utils/adminOnlyMiddleware";

const DEFAULT_LIMIT = 1000;
const MAX_LIMIT = 1000;

type RequestWithSupabase = {
  method?: string;
  query: Record<string, string | string[] | undefined>;
  supabase: SupabaseClient<Database>;
};

function first(value: string | string[] | undefined) {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function readInteger(
  value: string | string[] | undefined,
  fallback: number | null,
  options: { min?: number; max?: number } = {},
) {
  const raw = first(value);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) return fallback;
  if (options.min != null && parsed < options.min) return fallback;
  if (options.max != null && parsed > options.max) return fallback;
  return parsed;
}

function readBoolean(value: string | string[] | undefined, fallback: boolean) {
  const raw = first(value).toLowerCase();
  if (["1", "true", "yes"].includes(raw)) return true;
  if (["0", "false", "no"].includes(raw)) return false;
  return fallback;
}

function readDate(value: string | string[] | undefined) {
  const raw = first(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

function readEnum<T extends readonly string[]>(
  value: string | string[] | undefined,
  allowed: T,
  fallback: T[number],
): T[number] {
  const raw = first(value).toLowerCase();
  return allowed.find((entry) => entry.toLowerCase() === raw) ?? fallback;
}

function derivePeerGroupType(args: {
  teamId: number | null;
  deployment: ContextualRankingsDeploymentFilter;
  position: ContextualRankingsPositionFilter;
}): ContextualRankingPeerGroupType {
  if (args.teamId != null) return "team";
  if (args.deployment !== "all") return "deployment";
  if (args.position !== "all") return "position";
  return "all_skaters";
}

function parseRequest(query: RequestWithSupabase["query"]): SkaterCompositeBuildRequest {
  const season = readInteger(query.season, null, {
    min: 19000000,
    max: 21000000,
  });
  if (season == null) {
    throw new Error("A numeric season query parameter is required.");
  }
  const position = readEnum(query.position, ["all", "F", "D"] as const, "all");
  const deployment = readEnum(
    query.deployment,
    [
      "all",
      "L1",
      "L2",
      "L3",
      "L4",
      "P1",
      "P2",
      "P3",
      "PP1",
      "PP2",
      "PP3",
      "PK1",
      "PK2",
    ] as const,
    "all",
  );
  const teamId = readInteger(query.team, null, { min: 1 });

  return {
    season,
    asOfDate: readDate(query.as_of_date),
    window: readEnum(
      query.window,
      ["season", "last5", "last10", "last20"] as const,
      "season",
    ),
    position,
    deployment,
    strength: readEnum(
      query.strength,
      ["all", "5v5", "ev", "pp", "pk"] as const,
      "5v5",
    ),
    minGp: readInteger(query.min_gp, 1, { min: 0 }),
    minToiSeconds: readInteger(query.min_toi, 300, { min: 0 }),
    teamId,
    peerGroupType: derivePeerGroupType({ teamId, deployment, position }),
    limit:
      readInteger(query.limit, DEFAULT_LIMIT, { min: 1, max: MAX_LIMIT }) ??
      DEFAULT_LIMIT,
  };
}

async function handler(req: RequestWithSupabase, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({
      success: false,
      error: "Method not allowed",
    });
  }

  try {
    const request = parseRequest(req.query);
    const dryRun = readBoolean(req.query.dryRun, true);
    const built = await buildSkaterCompositeRatingRows(request);
    if (!dryRun && !built.publication.ready) {
      return res.status(409).json({
        success: false,
        dryRun,
        error: "Composite publication blocked by source/cohort integrity checks.",
        publication: built.publication,
        sourceCoverage: built.sourceCoverage,
        rowsUpserted: 0,
      });
    }
    const published = dryRun
      ? null
      : await withManualRankingDispatch(req.supabase, {
          mode: "manual_composites", season: request.season, strength: request.strength,
          touchesPublishedScope: request.peerGroupType === "all_skaters" && request.window === "season",
          touchesPairedScope: request.peerGroupType === "all_skaters" && request.window === "season",
          dates: [built.snapshotDate, ...built.rows.map(row => row.snapshot_date)],
          knownPrewriteFailure: error => error instanceof RankingsNotCompleteError,
        }, () => publishSkaterCompositeRatingRows(req.supabase, built));
    const incomplete = published?.marked === true && published.status !== "complete";
    const rowsUpserted = published?.rowsUpserted ?? 0;

    return res.status(incomplete ? 409 : 200).json({
      success: !incomplete,
      completion: published,
      dryRun,
      request,
      snapshotDate: built.snapshotDate,
      snapshotUpdatedAt: built.snapshotUpdatedAt,
      generatedRows: built.rows.length,
      publication: built.publication,
      sourceCoverage: built.sourceCoverage,
      rowsUpserted,
      sourceMetrics: built.sourceMetrics,
      sourceFreshness: built.sourceFreshness,
      unavailableMetrics: built.unavailableMetrics,
      sampleRows: built.rows.slice(0, 3),
    });
  } catch (error) {
    if (
      error instanceof RankingDispatchConflict ||
      error instanceof RankingsNotCompleteError ||
      error instanceof RankingPublicationTableMissingError
    ) {
      return res.status(409).json({ success: false, rowsUpserted: 0, error: error.message });
    }
    return res.status(400).json({
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to update skater composite ratings.",
    });
  }
}

export default adminOnly(withCronJobAudit(handler as any, {
  jobName: "update-skater-composite-ratings",
}));
